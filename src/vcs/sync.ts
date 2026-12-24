import { existsSync } from "node:fs";
import path from "node:path";
import { RelayError, type GitAction, type GitRun } from "@relay/core";
import type { Job } from "./commit";
import { git, gitFail, gitText, type GitCall } from "./git";
import { readStashes } from "./history";
import { branchOf, hasHook, headOf, remotesOf, type Repo } from "./repo";

/* 브랜치를 옮기고, 원격에서 가져오고 보내고, 하던 변경을 스태시에 넣고 꺼낸다. 강제 푸시와 변경을 버리며 옮기는 길은 없다.
   원격을 기다리는 동안에는 멈출 수 있지만, 작업 파일을 바꾸기 시작하면 멈추지 않는다. 도중에 끊으면 반쯤 바뀐 파일과 잠금 파일이 남는다. */

export type SyncAction = Extract<GitAction, { do: "fetch" | "pull" | "push" | "switch" | "branch" | "branch-rename" | "branch-delete" | "stash" | "stash-apply" | "stash-drop" }>;
type Done = Pick<GitRun, "commit" | "count" | "note">;
type Run = (args: string[], call?: GitCall) => Promise<string>;

/** 원격을 기다리거나 파일을 많이 바꾸는 일에 주는 시간. 옮기는 동안 LFS가 파일을 내려받을 수도 있다. */
const SLOW_MS = 10 * 60_000;

export async function sync(repo: Repo, action: SyncAction, { signal, say, ask }: Job): Promise<Done> {
  const run: Run = (args, call = {}) => gitText(repo.root, args, { long: true, ms: SLOW_MS, onText: say, ask, ...call });
  switch (action.do) {
    case "fetch": await run(["fetch", "--all", "--prune", "--progress"], { signal }); return {};
    case "pull": return pull(repo, action.how, run, signal);
    case "push": return push(repo, action, { signal, say, ask });
    case "switch": {
      const { branch, start, track } = action, left = await branchOf(repo) === null ? await headOf(repo) : null;
      // 원격 브랜치는 온전한 이름으로 가리킨다. 같은 이름의 내 브랜치(origin/이름)가 있어도 헷갈리지 않는다.
      await run(["switch", "-q", ...(track ? ["--track", "-c", branch, `refs/remotes/${track}`] : start ? ["--no-track", "-c", branch, start] : ["--no-guess", branch])]);
      if (left === null) return {};
      // 브랜치를 벗어나 만든 커밋은 떠나고 나면 이력에 보이지 않는다. 어느 브랜치에도 없으면 그 커밋을 알린다.
      const kept = await git(repo.root, ["for-each-ref", "--count=1", "--contains", left, "refs/heads", "refs/remotes", "refs/tags"]);
      return kept.code === 0 && kept.out.length === 0 ? { commit: left } : {};
    }
    case "branch": await run(["branch", "--no-track", action.branch, action.start]); return {};
    case "branch-rename": await run(["branch", "-m", action.branch, action.name]); return {};
    case "branch-delete": {
      const commit = await commitOf(repo, `refs/heads/${action.branch}`);
      await run(["branch", action.force ? "-D" : "-d", action.branch]);
      return commit ? { commit } : {};
    }
    case "stash": {
      const before = await commitOf(repo, "refs/stash");
      await run(["stash", "push", ...(action.untracked ? ["--include-untracked"] : []), ...(action.message ? ["-m", action.message] : [])]);
      const made = await commitOf(repo, "refs/stash");
      if (!made || made === before) throw gitFail("GIT_NOTHING");
      return { commit: made };
    }
    case "stash-apply": {
      // 새 파일이 이미 있으면 git은 고친 파일만 꺼내고 멈춘다. 반만 꺼내지 않도록 먼저 본다.
      const held = await git(repo.root, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", `${action.stash}^3`]);
      const files = held.code === 0 ? held.out.toString("utf8").split("\0").filter((file) => file && existsSync(path.join(repo.root, file))) : [];
      if (files.length) throw gitFail("GIT_DIRTY", { files: files.slice(0, 20) });
      await run(["stash", "apply", action.stash]);
      if (action.keep) return {};
      try { await dropStash(repo, action.stash, run); return {}; } catch { return { note: "꺼냈지만 스태시의 목록에서 지우지 못했습니다. 남은 스태시는 직접 버려 주세요." }; }
    }
    case "stash-drop": await dropStash(repo, action.stash, run); return {};
  }
}

const commitOf = async (repo: Repo, name: string): Promise<string | null> => { const reply = await git(repo.root, ["rev-parse", "-q", "--verify", `${name}^{commit}`]); return reply.code === 0 ? reply.out.toString("utf8").trim() : null; };

const HOW = { ff: ["merge", "--ff-only"], merge: ["merge", "--ff", "--no-edit"], rebase: ["rebase", "--fork-point"] };
/** git pull을 둘로 나눠 한다. 내려받는 동안에는 멈출 수 있고, 합치기 시작하면 끝까지 간다. */
async function pull(repo: Repo, how: keyof typeof HOW, run: Run, signal?: AbortSignal): Promise<Done> {
  await run(["fetch", "--progress"], { signal });
  const born = await headOf(repo, signal) !== null, count = Number(await gitText(repo.root, ["rev-list", "--count", `${born ? "HEAD.." : ""}@{upstream}`], { signal }));
  if (!count) return { count };
  // 첫 커밋 전이면 합칠 것이 없어 그대로 받는다.
  await run([...HOW[born ? how : "ff"], "@{upstream}"]);
  return { count, commit: (await headOf(repo))! };
}

const ROUTE = ["%(upstream:remotename)", "%(upstream:remoteref)", "%(upstream:track,nobracket)", "%(push:remotename)", "%(push:remoteref)"].join("%00");
/** 지금 브랜치를 보낸다. 어디로 보낼지 저장소의 설정으로 정할 수 없으면 GIT_TARGET으로 거절하고, 화면이 물어 picked와 name을 준다. */
export async function push(repo: Repo, { remote: picked, branch: name }: { remote?: string; branch?: string }, { signal, say, ask }: Job): Promise<Done> {
  const branch = await branchOf(repo, signal), mine = `refs/heads/${branch}`;
  if (!branch) throw gitFail("GIT_FAILED", { detail: "브랜치를 벗어나 있어 보낼 브랜치가 없습니다." });
  const [from = "", follows = "", track = "", usual = "", mapped = ""] = (await gitText(repo.root, ["for-each-ref", `--format=${ROUTE}`, mine], { signal })).trim().split("\0");
  // 내 다른 브랜치를 따라가거나(.) 원격에서 지워졌으면 아직 보내지 않은 브랜치로 본다.
  const tracked = from !== "" && from !== "." && track !== "gone";
  let to = picked ?? (usual === "." ? "" : usual), join = picked !== undefined, at = `refs/heads/${name ?? branch}`;
  if (!to) {
    const all = await remotesOf(repo, signal);
    to = all.length === 1 ? all[0]! : all.includes("origin") ? "origin" : "";
    if (!to) throw gitFail("GIT_TARGET");
  }
  if (!picked) {
    // 저장소가 보낼 이름을 따로 정해 두었으면(remote.<이름>.push) 그대로 따른다.
    if (mapped) at = mapped;
    // 이름이 다른 원격 브랜치를 따라가고 있다(터미널에서 origin/main으로 만든 브랜치가 그렇다). 묻지 않고 그리로 보내지 않는다.
    else if (tracked && to === from && follows !== mine) throw gitFail("GIT_TARGET");
    else join = !tracked;
  }
  try { await gitText(repo.root, ["push", "--progress", ...(join ? ["-u"] : []), to, `${mine}:${at}`], { long: true, ms: SLOW_MS, signal, ask, onText: say }); } catch (error) {
    // 훅이 막으면 git은 보내지 못했다고만 한다.
    const { code, details } = error as RelayError;
    throw code === "GIT_FAILED" && /^error: failed to push/.test(String(details?.detail)) && await hasHook(repo, ["pre-push"]) ? gitFail("GIT_HOOK", details) : error;
  }
  return tracked && to === from ? { count: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0) } : {};
}

/** 스태시를 해시로 찾아 버린다. git은 번호로만 버리는데, 찾은 뒤에 다른 곳에서 스태시를 더하면 번호가 밀린다. 버린 것이 다르면 도로 넣고 다시 찾는다. */
export async function dropStash(repo: Repo, id: string, run: Run): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const found = (await readStashes(repo)).find((stash) => stash.id === id);
    if (!found) throw gitFail("GIT_CHANGED");
    const gone = /\(([0-9a-f]{40,64})\)/.exec(await run(["stash", "drop", `stash@{${found.index}}`]))?.[1] ?? id;
    if (gone === id) return;
    await run(["stash", "store", "-m", (await gitText(repo.root, ["log", "-1", "--no-show-signature", "--format=%s", gone])).trim(), gone]);
  }
  throw gitFail("GIT_CHANGED");
}
