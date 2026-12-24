import { existsSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { applySelection, type GitAction } from "@relay/core";
import { readContent, WORK } from "./content";
import { git, gitError, gitFail, gitText, LITERAL } from "./git";
import { hasHook, headOf, stateOf, type Repo } from "./repo";
import { stampOf } from "./status";

/*
 * 고른 파일과 고른 줄만 커밋한다. 지금 커밋(HEAD)에서 시작한 임시 색인에 고른 것만 올려 커밋하고, 끝난 뒤 진짜 색인에서 커밋한 경로만 맞춘다.
 * 그래서 고르지 않은 변경과 사용자가 미리 스테이징한 것이 그대로 남고, 훅은 고른 것만 본다. 도중에 멈추면 아무것도 바뀌지 않는다.
 */
/** 일을 하는 동안 쓰는 것. 실행(runs.ts)이 signal과 say를 주고, api.ts가 ask를 더한다. */
export interface Job { signal?: AbortSignal; /** 실행 기록에 남길 말과 git의 출력 */ say?: (text: string) => unknown; /** 이 PC 앞의 사람이 눌러, 로그인이나 서명의 암호를 창으로 물어도 된다 */ ask?: boolean }
const COMMIT_MS = 30 * 60_000, HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg"];

export async function commitPicks(repo: Repo, action: Extract<GitAction, { do: "commit" }>, { signal, say, ask }: Job = {}): Promise<{ commit: string; note?: string }> {
  if (stateOf(repo)) throw gitFail("GIT_CONFLICT");
  const before = await headOf(repo);
  if (before !== action.head || (action.amend && !before)) throw gitFail("GIT_CHANGED");
  const moved = (await Promise.all(action.files.map(async (pick) => ((await stampOf(repo, pick.file)) === pick.stamp ? [] : [pick.file])))).flat();
  if (moved.length) throw gitFail("GIT_CHANGED", { files: moved.slice(0, 20) });
  // 스태시를 꺼내다 난 충돌은 하던 일 없이 색인에만 남는다. 풀지 않은 파일은 충돌 표시째 커밋되므로 막는다.
  const torn = new Set((await gitText(repo.root, ["diff", "--name-only", "--diff-filter=U", "-z"], { env: LITERAL, signal })).split("\0")), stuck = action.files.map((pick) => pick.file).filter((file) => torn.has(file));
  if (stuck.length) throw gitFail("GIT_CONFLICT", { files: stuck.slice(0, 20) });

  const index = path.join(repo.dir, `relay-index-${crypto.randomUUID()}`), env = { GIT_INDEX_FILE: index };
  try {
    // 색인을 복사해 두면 파일마다 다시 읽지 않아도 된다. --reset은 풀지 않은 충돌이 남은 색인에서도 된다(스태시를 꺼내다 충돌한 때).
    if (existsSync(repo.index)) await copyFile(repo.index, index);
    await gitText(repo.root, before ? ["read-tree", "--reset", "HEAD"] : ["read-tree", "--empty"], { env, signal });
    const whole = action.files.filter((pick) => !pick.lines).flatMap((pick) => (pick.oldFile ? [pick.oldFile, pick.file] : [pick.file]));
    if (whole.length) await gitText(repo.root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { env: { ...LITERAL, ...env }, signal, long: true, ms: COMMIT_MS, input: whole.join("\0") });
    const rows: string[] = [];
    for (const pick of action.files) if (pick.lines) {
      const pair = await readContent(repo, { file: pick.file, oldFile: pick.oldFile, before: before!, after: WORK }, signal);
      const text = pair.whole === null && pair.digest === pick.lines.digest && pair.before.kind === "text" && pair.after.kind === "text" ? applySelection(pair.before.text, pair.after.text, pick.lines.ranges) : null;
      if (text === null) throw gitFail("GIT_CHANGED", { files: [pick.file] });
      // 저장소에 든 글의 줄바꿈으로 되돌려 필터 없이 넣는다. 작업 파일의 줄바꿈(CRLF)이 저장소에 섞이지 않는다.
      const eol = pair.before.kind === "text" && pair.before.eol === "crlf" ? "\r\n" : "\n";
      const blob = (await gitText(repo.root, ["hash-object", "-w", "--stdin", "--no-filters"], { signal, input: text.replaceAll("\n", eol) })).trim();
      if (pick.oldFile) rows.push(`0 ${"0".repeat(blob.length)}\t${pick.oldFile}\0`);
      rows.push(`${pair.mode ?? "100644"} ${blob}\t${pick.file}\0`);
    }
    if (rows.length) await gitText(repo.root, ["update-index", "-z", "--index-info"], { env, signal, input: rows.join("") });
    if (!action.amend && (await git(repo.root, ["diff", "--cached", "--quiet", "--no-ext-diff"], { env, signal })).code === 0) throw gitFail("GIT_NOTHING");

    await say?.("커밋을 만듭니다.\n");
    if (await headOf(repo) !== before) throw gitFail("GIT_CHANGED");
    const made = await git(repo.root, ["commit", "-q", "--cleanup=whitespace", "-F", "-", ...(action.amend ? ["--amend"] : [])], { env, signal, ask, long: true, ms: COMMIT_MS, input: action.message, onText: say });
    if (made.code !== 0) { const error = gitError(made); throw error.code === "GIT_FAILED" && await hasHook(repo, HOOKS) ? gitFail("GIT_HOOK", error.details) : error; }
    if (before && await yieldTo(repo, before, action.amend)) throw gitFail("GIT_CHANGED");
    const commit = (await headOf(repo))!, note = await settleIndex(repo, before, commit);
    return { commit, ...(note ? { note } : {}) };
  } finally { await rm(index, { force: true }); await rm(`${index}.lock`, { force: true }); }
}

/**
 * 마지막 확인과 커밋 사이의 짧은 틈에 다른 커밋이 끼어들었는지 본다. 끼어들었으면 우리 커밋은 그 전의 내용으로 만든 것이라 그 커밋을 없던 일로 만든다.
 * 이때는 HEAD를 끼어든 커밋으로 되돌리고 true를 돌려준다. 우리 커밋은 다시 만들면 된다.
 */
export async function yieldTo(repo: Repo, before: string, amend: boolean): Promise<boolean> {
  const parents = async (id: string) => (await gitText(repo.root, ["rev-list", "--parents", "-n", "1", id, "--"])).trim().split(" ").slice(1).join(" ");
  const ours = (await headOf(repo))!, found = await parents(ours);
  if (found === (amend ? await parents(before) : before)) return false;
  const other = amend ? (await gitText(repo.root, ["rev-parse", "--verify", "HEAD@{1}"])).trim() : found.split(" ")[0]!;
  await gitText(repo.root, ["update-ref", "-m", "relay: keep the commit made in between", "HEAD", other, ours]);
  return true;
}

/** 진짜 색인에서 커밋한 경로만 새 커밋에 맞춘다. 다른 git이 색인을 잡고 있으면 잠깐 기다린다. 끝내 못 맞춰도 커밋은 그대로다. */
async function settleIndex(repo: Repo, before: string | null, commit: string): Promise<string | undefined> {
  const paths = await gitText(repo.root, before ? ["diff-tree", "-r", "-z", "--name-only", "--no-renames", before, commit] : ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit]);
  for (let attempt = 0; paths && attempt < 6; attempt++) {
    const reply = await git(repo.root, ["reset", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { env: LITERAL, input: paths });
    if (reply.code === 0) return;
    if (gitError(reply).code !== "GIT_BUSY") break;
    await new Promise((go) => setTimeout(go, 250 * (attempt + 1)));
  }
  return paths ? "커밋은 됐지만 다른 Git 작업 때문에 스테이징 상태를 맞추지 못했습니다. 잠시 뒤 새로 고쳐 주세요." : undefined;
}
