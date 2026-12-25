import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { GitDoing, GitRepo, GitState } from "@relay/core";
import { git, gitError, gitFail, gitText } from "./git";

/* 폴더가 속한 저장소와, 저장소 안의 경로 검사. 받은 폴더는 부르기 전에 files.service.ts의 localPath로 거른다(UNC·장치 경로·시험 환경). */

export interface Repo { /** 작업 폴더 */ root: string; /** 이 작업 폴더의 git 폴더(worktree면 .git/worktrees/이름) */ dir: string; index: string; /** 저장소의 설정 파일 */ config: string; /** 객체가 모인 폴더(worktree면 본래 저장소의 것) */ objects: string }
const native = (value: string) => path.normalize(value.trim());

export async function repoOf(folder: string, signal?: AbortSignal): Promise<Repo> {
  const reply = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-path", "index", "--git-path", "config", "--git-path", "objects"], { signal });
  if (reply.code !== 0) throw gitError(reply, "GIT_NOT_REPO");
  const [root, dir, index, config, objects] = reply.out.toString("utf8").split("\n").map(native);
  if (!root || !dir || !index || !config || !objects) throw gitFail("GIT_NOT_REPO");
  return { root, dir, index, config, objects };
}

/** git 폴더 안의 글. 이름을 여럿 주면 있는 것을 읽고, 하나도 없으면 빈 글이다. */
const note = ({ dir }: Repo, ...names: string[]) => { for (const name of names) { try { return readFileSync(path.join(dir, name), "utf8").trim(); } catch { /* 다음 것을 본다 */ } } return ""; };
/** 여러 커밋을 옮기던 차례의 첫 줄: 하는 일, 짧은 해시, 제목 */
const turnOf = (repo: Repo) => /^(pick|revert) \S+ (?:# )?(.*)/.exec(note(repo, "sequencer/todo"));
/** 하다가 멈춘 일을 이어 갈 git 명령. 리베이스가 멈춘 동안에는 CHERRY_PICK_HEAD도 함께 있을 수 있어 리베이스를 먼저 본다. */
export function toolOf(repo: Repo): GitState | "am" | null {
  const has = (name: string) => existsSync(path.join(repo.dir, name));
  // 패치를 적용하던 것(git am)은 리베이스와 같은 폴더를 쓴다.
  if (has("rebase-apply/applying")) return "am";
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  // 여러 커밋을 옮기다 멈춘 자리에서 사람이 직접 커밋하면 위의 표시가 사라지고 남은 차례만 있다.
  const turn = turnOf(repo)?.[1];
  return turn === "pick" ? "cherry-pick" : turn === "revert" ? "revert" : null;
}
/** 하다가 멈춘 일. 패치를 적용하던 것은 커밋을 가져오던 것과 같게 다룬다. */
export const stateOf = (repo: Repo): GitState | null => { const tool = toolOf(repo); return tool === "am" ? "cherry-pick" : tool; };
/** 리베이스 중에는 HEAD가 브랜치를 벗어나 있다. 하던 브랜치의 이름을 찾는다. */
export const rebasingBranch = (repo: Repo): string | null => /^refs\/heads\/(.+)/.exec(note(repo, "rebase-merge/head-name", "rebase-apply/head-name"))?.[1] ?? null;
/** 하던 일을 그만두면 돌아갈 커밋. 커밋 하나를 가져오거나 합치던 중이면 지금 커밋이다. */
export const startOf = (repo: Repo): string => note(repo, "rebase-merge/orig-head", "rebase-apply/orig-head", "sequencer/head") || "HEAD";
/** 이어 가면 다음에 옮길 커밋들. 커밋 여럿을 옮기던 중이 아니면 비어 있다. */
export async function restOf(repo: Repo): Promise<string[]> {
  const names = [...note(repo, "rebase-merge/git-rebase-todo", "sequencer/todo").matchAll(/^(?:p|pick|r|reword|e|edit|s|squash|f|fixup(?: -[cC])?|revert) ([0-9a-f]{4,64})\b/gm)].map((found) => found[1]!);
  const reply = names.length ? await git(repo.root, ["rev-list", "--no-walk=unsorted", "--stdin"], { input: `${names.join("\n")}\n` }) : null;
  return reply?.code === 0 ? reply.out.toString("utf8").split("\n").filter(Boolean) : [];
}
/** 하다가 멈춘 일의 두 쪽을 부르는 말 */
export async function doingOf(repo: Repo, signal?: AbortSignal): Promise<GitDoing | null> {
  const tool = toolOf(repo), ask = async (...args: string[]) => { const reply = await git(repo.root, args, { signal }); return reply.code === 0 ? reply.out.toString("utf8").trim() : ""; };
  if (!tool) return null;
  const subject = (commit: string) => ask("log", "-1", "--no-show-signature", "--format=%s", commit, "--");
  /** 그 커밋에 있는 브랜치. 내 브랜치를 먼저 보고, 없으면 짧은 해시로 부른다. */
  const placed = async (commit: string) => (await ask("for-each-ref", `--points-at=${commit}`, "--format=%(refname:short)", "refs/heads", "refs/remotes")).split("\n").find((name) => name && name !== rebasingBranch(repo)) ?? await ask("rev-parse", "--short", commit);
  if (tool === "rebase") {
    const steps = Number(note(repo, "rebase-merge/end", "rebase-apply/last"));
    return { mine: await subject("REBASE_HEAD"), theirs: await placed(note(repo, "rebase-merge/onto", "rebase-apply/onto")), ...(steps ? { step: Number(note(repo, "rebase-merge/msgnum", "rebase-apply/next")), steps } : {}) };
  }
  const theirs = tool === "am" ? note(repo, "rebase-apply/final-commit").split("\n", 1)[0]!
    : tool === "merge" ? /^Merge (?:remote-tracking )?(?:branch|tag|commit) '([^']+)'/.exec(note(repo, "MERGE_MSG"))?.[1] ?? await placed("MERGE_HEAD")
    : await subject(tool === "revert" ? "REVERT_HEAD" : "CHERRY_PICK_HEAD") || (turnOf(repo)?.[2] ?? "");
  return { mine: await branchOf(repo, signal) ?? "", theirs };
}
export const describe = (repo: Repo, head: string | null, branch: string | null): GitRepo => ({ path: repo.root, name: path.basename(repo.root) || repo.root, head, branch: branch ?? rebasingBranch(repo), state: stateOf(repo) });
/** 지금 브랜치의 이름. 브랜치를 벗어나 있으면 null이다. 첫 커밋 전에도 답한다. */
export const branchOf = async (repo: Repo, signal?: AbortSignal): Promise<string | null> => { const reply = await git(repo.root, ["symbolic-ref", "-q", "--short", "HEAD"], { signal }); return reply.code === 0 ? reply.out.toString("utf8").trim() : null; };
const remotes = new Map<string, { as: string; names: string[] }>();
/** 원격의 이름. 변경 목록을 읽을 때마다 필요하므로, 설정 파일이 그대로면 앞의 답을 쓴다. */
export async function remotesOf({ root, config }: Repo, signal?: AbortSignal): Promise<string[]> {
  const found = statSync(config, { throwIfNoEntry: false }), as = `${found?.mtimeMs}-${found?.size}`, known = remotes.get(config);
  if (known?.as === as) return known.names;
  const names = (await gitText(root, ["remote"], { signal })).split("\n").filter(Boolean);
  remotes.set(config, { as, names });
  return names;
}
/** 이 가운데 저장소에 있는 훅이 있는지. 실패한 까닭이 훅인지 가릴 때 본다. */
export async function hasHook({ root }: Repo, names: readonly string[]): Promise<boolean> {
  // 읽는 호출은 훅의 폴더를 바꿔 부르므로 long으로 묻는다.
  const folder = (await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"], { long: true })).trim();
  return names.some((name) => existsSync(path.join(folder, name)));
}
/** 저장소 하나의 모습. 변경 목록을 읽지 않아 가볍다(repos·repo 요청). */
export const repoInfo = async (repo: Repo, signal?: AbortSignal): Promise<GitRepo> => { const [head, branch] = await Promise.all([headOf(repo, signal), branchOf(repo, signal)]); return describe(repo, head, branch); };
export const headOf = async (repo: Repo, signal?: AbortSignal): Promise<string | null> => { const reply = await git(repo.root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"], { signal }); return reply.code === 0 ? reply.out.toString("utf8").trim() : null; };

/** 화면이 보낸 저장소 안의 경로. 상대 경로만 받고, 저장소 밖이나 .git 안은 거절한다. */
export function innerPath(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 4_096 || value.includes("\0") || value.includes("\\") || /^(?:\/|[a-z]:)/i.test(value)) return null;
  const parts = value.split("/");
  return parts.some((part) => part === "" || part === "." || part === ".." || /^\.git$/i.test(part) || (process.platform === "win32" && /[. ]$|:/.test(part))) ? null : value;
}
