import { RelayError, type GitAction, type GitReview, type GitReviewed, type GitRun } from "@relay/core";
import type { Job } from "./commit";
import { listOf } from "./discard";
import { git, gitFail, gitText, type GitCall } from "./git";
import { between, devices, ensureClear, ensureWritable, incoming, inTheWay, noted, warned } from "./guard";
import { readStashes } from "./history";
import { branchOf, hasHook, headOf, remotesOf, stateOf, type Repo } from "./repo";

/* 브랜치를 옮기고, 원격에서 가져오고 보내고, 하던 변경을 스태시에 넣고 꺼낸다. 강제 푸시와 변경을 버리며 옮기는 길은 없다.
   원격을 기다리는 동안에는 멈출 수 있지만, 작업 파일을 바꾸기 시작하면 멈추지 않는다. 도중에 끊으면 반쯤 바뀐 파일과 잠금 파일이 남는다.
   그래서 바꿀 파일이 잡혀 있거나 덮이면 안 되는지는 시작하기 전에 본다(guard.ts). */

export type SyncAction = Extract<GitAction, { do: "fetch" | "pull" | "push" | "switch" | "branch" | "branch-rename" | "branch-delete" | "stash" | "stash-apply" | "stash-drop" }>;
type Done = Pick<GitRun, "commit" | "count" | "note">;
type Run = (args: string[], call?: GitCall) => Promise<string>;

/** 원격을 기다리거나 파일을 많이 바꾸는 일에 주는 시간. 옮기는 동안 LFS가 파일을 내려받을 수도 있고, 시간이 다 되면 반쯤 바뀐 채 끊기므로 넉넉히 준다. */
const SLOW_MS = 60 * 60_000;

export async function sync(repo: Repo, action: SyncAction, { signal, say, ask }: Job): Promise<Done> {
  let told = "";
  const run: Run = (args, call = {}) => gitText(repo.root, args, { long: true, ms: SLOW_MS, onText: (text) => { told += text; say?.(text); }, ask, ...call });
  switch (action.do) {
    case "fetch": {
      if (!action.review) { await run(["fetch", "--all", ...(await prunable(repo) ? ["--prune"] : []), "--progress"], { signal }); return {}; }
      const { remote, ref } = await checkReview(repo, action.review, signal);
      await run(["fetch", "--progress", "--no-tags", "--", remote, ref], { signal });
      const commit = (await gitText(repo.root, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { signal })).trim();
      const count = Number(await gitText(repo.root, ["rev-list", "--count", `${action.review.head}..${commit}`], { signal }));
      return { commit, count };
    }
    case "pull": return { ...await pull(repo, action, run, signal), ...noted(warned(told)) };
    case "push": return action.reviewed ? pushReviewed(repo, action.reviewed, { signal, say, ask }) : push(repo, action, { signal, say, ask });
    case "switch": {
      // 원격 브랜치는 온전한 이름으로 가리킨다. 같은 이름의 내 브랜치(origin/이름)가 있어도 헷갈리지 않는다.
      const { branch, start, track } = action, was = await branchOf(repo), from = await headOf(repo), to = track ? `refs/remotes/${track}` : start ?? `refs/heads/${branch}`, notes: string[] = [];
      if (start || track) await ensureNew(repo, branch);
      await ensureClear(repo, await between(repo, from, to));
      try { await run(["switch", "-q", "--no-overwrite-ignore", ...(track ? ["--track", "-c", branch, to] : start ? ["--no-track", "-c", branch, to] : ["--no-guess", branch])]); } catch (error) {
        // 옮긴 뒤에 도는 훅이 실패하면(Git LFS를 쓰는 저장소인데 git-lfs가 없을 때 등) git은 옮겨 놓고도 실패로 끝난다.
        if (was === branch || await branchOf(repo) !== branch) throw error;
        notes.push(`${branch} 브랜치로 옮겼지만, 옮긴 뒤에 도는 저장소의 훅(post-checkout)이 실패했습니다. 실행 기록에서 까닭을 확인해 주세요.`);
      }
      const done = noted([...notes, ...warned(told)]);
      if (was !== null || from === null) return done;
      // 브랜치를 벗어나 만든 커밋은 떠나고 나면 이력에 보이지 않는다. 어느 브랜치에도 없으면 그 커밋을 알린다.
      const kept = await git(repo.root, ["for-each-ref", "--count=1", "--contains", from, "refs/heads", "refs/remotes", "refs/tags"]);
      return { ...done, ...(kept.code === 0 && kept.out.length === 0 ? { commit: from } : {}) };
    }
    case "branch": await ensureNew(repo, action.branch); await run(["branch", "--no-track", action.branch, action.start]); return {};
    case "branch-rename": await ensureNew(repo, action.name, action.branch); await run(["branch", "-m", action.branch, action.name]); return {};
    case "branch-delete": {
      const commit = await commitOf(repo, `refs/heads/${action.branch}`);
      await run(["branch", action.force ? "-D" : "-d", action.branch]);
      return commit ? { commit } : {};
    }
    case "stash": {
      // 합치던 중에 넣으면 하던 일이 말없이 없어진다.
      if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
      const named = async (...args: string[]) => { const { code, out } = await git(repo.root, args); return code ? [] : out.toString("utf8").split("\0").filter(Boolean); };
      const fresh = action.untracked ? await named("ls-files", "-z", "--others", "--exclude-standard") : [], unusable = devices(fresh), before = await commitOf(repo, "refs/stash");
      if (unusable.length) throw new RelayError("INVALID_ARGUMENT", `Windows에서 쓸 수 없는 이름이라 Git이 스태시에 넣지 못하는 새 파일이 있습니다: ${listOf(unusable)}. 그 파일을 지우거나, 새 파일을 빼고 넣어 주세요.`, 2, 400);
      await ensureWritable(repo, [...await named("diff", "-z", "--name-only", "--no-renames", "--ignore-submodules", "HEAD"), ...fresh]);
      let failure: unknown = null;
      try { await run(["stash", "push", ...(action.untracked ? ["--include-untracked"] : []), ...(action.message ? ["-m", action.message] : [])]); } catch (error) { failure = error; }
      const made = await commitOf(repo, "refs/stash");
      if (!made || made === before) throw failure ?? gitFail("GIT_NOTHING");
      // 넣은 뒤에 작업 폴더를 치우다 막히면 git은 실패로 끝나지만 스태시는 만들어졌다.
      return { commit: made, ...(failure ? { note: "변경을 스태시에 넣었지만 작업 폴더를 다 치우지는 못했습니다. 남아 있는 변경도 스태시에 들어 있습니다." } : {}) };
    }
    case "stash-apply": {
      if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
      // 새 파일이 이미 있으면 git은 고친 파일만 꺼내고 멈춘다. 반만 꺼내지 않도록 먼저 본다.
      const fresh = await between(repo, null, `${action.stash}^3`), taken = await inTheWay(repo.root, [...fresh.keys()]);
      if (taken.length) throw gitFail("GIT_DIRTY", { files: taken });
      await ensureClear(repo, new Map([...await between(repo, `${action.stash}^1`, action.stash), ...fresh]));
      await run(["stash", "apply", action.stash]);
      const notes = warned(told);
      if (!action.keep) try { await dropStash(repo, action.stash, run); } catch { notes.push("꺼냈지만 스태시의 목록에서 지우지 못했습니다. 남은 스태시는 직접 버려 주세요."); }
      return noted(notes);
    }
    case "stash-drop": await dropStash(repo, action.stash, run); return {};
  }
}

const commitOf = async (repo: Repo, name: string): Promise<string | null> => { const reply = await git(repo.root, ["rev-parse", "-q", "--verify", `${name}^{commit}`]); return reply.code === 0 ? reply.out.toString("utf8").trim() : null; };

/** 원격에서 지워진 브랜치를 정리해도 되는지. 받는 자리가 refs/remotes가 아니면(거울로 복제한 저장소) 정리하면서 아직 보내지 않은 내 브랜치와 스태시까지 지운다. */
async function prunable({ root }: Repo): Promise<boolean> {
  const rows = (await git(root, ["config", "-z", "--get-regexp", "^remote\\..*\\.fetch$"])).out.toString("utf8").split("\0");
  return rows.every((row) => { const to = row.slice(row.indexOf("\n") + 1).split(":")[1]; return !to || to.startsWith("refs/remotes/"); });
}
/** 대소문자만 다른 브랜치가 이미 있으면 만들지 않는다. Windows와 macOS에서는 두 이름이 같은 파일이라, 한쪽을 옮기면 다른 쪽이 가리키던 커밋을 잃는다. 빗금으로 나눈 앞부분도 폴더라 같다. */
async function ensureNew({ root }: Repo, name: string, old?: string): Promise<void> {
  if (process.platform === "linux") return;
  const parts = name.split("/"), clash = (one: string) => { const others = one.split("/"), at = parts.findIndex((part, i) => part !== others[i]); return at >= 0 && parts[at]!.toLowerCase() === others[at]?.toLowerCase(); };
  const found = (await gitText(root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"])).split("\n").find((one) => one !== old && clash(one));
  if (found) throw new RelayError("GIT_EXISTS", `대소문자만 다른 브랜치가 이미 있습니다: ${found}. 이 PC에서는 두 이름을 가리지 못하니 다른 이름을 써 주세요.`, 2, 409);
}

/** 리베이스는 원격 브랜치의 옛 자리를 짐작해 내 커밋을 빼는 일(fork-point)을 하지 않는다. 원격이 고쳐 쓰였으면 보냈던 내 커밋이 어느 브랜치에도 남지 않는다. */
/** 검토 대상은 지금 따라가는 원격으로 한정한다. 화면이나 봇이 준 이름을 명령의 인자로 쓰지 않는다. */
async function checkReview(repo: Repo, review: GitReview, signal?: AbortSignal) {
  if (stateOf(repo) || await branchOf(repo, signal) !== review.branch || await headOf(repo, signal) !== review.head) throw gitFail("GIT_CHANGED");
  const format = "%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)";
  const [name, remote, ref] = (await gitText(repo.root, ["for-each-ref", `--format=${format}`, `refs/heads/${review.branch}`], { signal })).trim().split("\0");
  if (name !== review.upstream || !remote || remote === "." || !ref?.startsWith("refs/heads/")) throw gitFail("GIT_CHANGED");
  return { remote, ref };
}

const HOW = { ff: ["merge", "--ff-only"], merge: ["merge", "--ff", "--no-edit"], rebase: ["rebase", "--no-fork-point"] };
/** git pull을 둘로 나눠 한다. 내려받는 동안에는 멈출 수 있고, 합치기 시작하면 끝까지 간다. */
async function pull(repo: Repo, { how, reviewed }: Extract<SyncAction, { do: "pull" }>, run: Run, signal?: AbortSignal): Promise<Done> {
  if (reviewed) await checkReview(repo, reviewed, signal);
  else await run(["fetch", "--progress"], { signal });
  const to = reviewed?.tip ?? "@{upstream}", from = await headOf(repo, signal), counts = (await gitText(repo.root, ["rev-list", "--count", ...(from ? ["--left-right", `HEAD...${to}`] : [to])], { signal })).trim().split("\t").map(Number), count = counts.at(-1)!;
  if (!count) return { count };
  // 갈라졌는데 앞으로 옮기기만 하려는 것이면 git이 거절하고, 화면이 합칠 방법을 묻는다.
  if (how !== "ff" || !from || !counts[0]) await ensureClear(repo, from && how !== "rebase" ? await incoming(repo, to) : await between(repo, from, to));
  // 검토하는 사이 다른 실행이 원격을 갱신했을 수 있다. 확인 뒤에도 이름 대신 검토한 해시로 합친다.
  if (reviewed) {
    if ((await gitText(repo.root, ["rev-parse", "--verify", "@{upstream}^{commit}"], { signal })).trim() !== to) throw gitFail("GIT_CHANGED");
    await run([...HOW.merge, "--no-autostash", "--no-overwrite-ignore", "-m", `Merge remote-tracking branch '${reviewed.upstream}'`, to]);
  } else {
    // 첫 커밋 전이면 합칠 것이 없어 그대로 받는다.
    await run([...HOW[from ? how : "ff"], to]);
  }
  return { count, commit: (await headOf(repo))! };
}

const ROUTE = ["%(upstream:remotename)", "%(upstream:remoteref)", "%(upstream:track,nobracket)", "%(push:remotename)", "%(push:remoteref)"].join("%00");
/** 지금 브랜치를 보낸다. 어디로 보낼지 저장소의 설정으로 정할 수 없으면 GIT_TARGET으로 거절하고, 화면이 물어 picked와 name을 준다. */
export async function push(repo: Repo, { remote: picked, branch: name }: { remote?: string; branch?: string }, { signal, say, ask }: Job): Promise<Done> {
  const branch = await branchOf(repo, signal), mine = `refs/heads/${branch}`;
  if (!branch) throw gitFail("GIT_FAILED", { detail: "브랜치를 벗어나 있어 푸시할 브랜치가 없습니다." });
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
  await runPush(repo, [...(join ? ["-u"] : []), to, `${mine}:${at}`], { signal, say, ask });
  return tracked && to === from ? { count: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0) } : {};
}

/** 검토한 원격 한 곳에만, 확인한 커밋까지 푸시한다. 검토 뒤의 새 커밋은 다음 검토에 남긴다. */
async function pushReviewed(repo: Repo, reviewed: GitReviewed, job: Job): Promise<Done> {
  const { signal, ask } = job, { head, tip } = reviewed;
  const { remote, ref } = await checkReview(repo, reviewed, signal);
  const read = async (...args: string[]) => (await gitText(repo.root, args, { signal })).trim();
  // 별도 pushurl이나 여러 푸시 목적지가 있으면 검토한 원격과 같다고 볼 수 없다.
  const url = await read("remote", "get-url", "--", remote);
  if (!url || url.includes("\n") || await read("remote", "get-url", "--push", "--all", "--", remote) !== url)
    throw gitFail("GIT_FAILED", { detail: "가져오기와 푸시 대상이 다릅니다. 원격 설정을 확인해 주세요." });
  const [behind, count] = (await read("rev-list", "--left-right", "--count", `${tip}...${head}`)).split("\t").map(Number);
  if (behind !== 0 || !count || await read("rev-parse", "--verify", "@{upstream}^{commit}") !== tip) throw gitFail("GIT_CHANGED");
  const now = await gitText(repo.root, ["ls-remote", "--refs", "--", remote, ref], { long: true, ms: SLOW_MS, signal, ask });
  if (now.trim() !== `${tip}\t${ref}`) throw gitFail("GIT_CHANGED");
  await checkReview(repo, reviewed, signal);
  await runPush(repo, ["--no-follow-tags", "--recurse-submodules=no", "--", remote, `${head}:${ref}`], job);
  return { count, commit: head };
}

async function runPush(repo: Repo, args: string[], { signal, say, ask }: Job) {
  try { await gitText(repo.root, ["push", "--progress", ...args], { long: true, ms: SLOW_MS, signal, ask, onText: say }); } catch (error) {
    // 훅이 막으면 git은 보내지 못했다고만 한다.
    const { code, details } = error as RelayError;
    throw code === "GIT_FAILED" && /^error: failed to push/.test(String(details?.detail)) && await hasHook(repo, ["pre-push"]) ? gitFail("GIT_HOOK", details) : error;
  }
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
