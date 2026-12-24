import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { GitRepo, GitState } from "@relay/core";
import { git, gitError, gitFail, gitText } from "./git";

/* 폴더가 속한 저장소와, 저장소 안의 경로 검사. 받은 폴더는 부르기 전에 files.service.ts의 localPath로 거른다(UNC·장치 경로·시험 환경). */

export interface Repo { /** 작업 폴더 */ root: string; /** 이 작업 폴더의 git 폴더(worktree면 .git/worktrees/이름) */ dir: string; index: string; /** 저장소의 설정 파일 */ config: string }
const native = (value: string) => path.normalize(value.trim());

export async function repoOf(folder: string, signal?: AbortSignal): Promise<Repo> {
  const reply = await git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-path", "index", "--git-path", "config"], { signal });
  if (reply.code !== 0) throw gitError(reply, "GIT_NOT_REPO");
  const [root, dir, index, config] = reply.out.toString("utf8").split("\n").map(native);
  if (!root || !dir || !index || !config) throw gitFail("GIT_NOT_REPO");
  return { root, dir, index, config };
}

/** 하다가 멈춘 일. 리베이스가 멈춘 동안에는 CHERRY_PICK_HEAD도 함께 있을 수 있어 리베이스를 먼저 본다. */
export function stateOf({ dir }: Repo): GitState | null {
  const has = (name: string) => existsSync(path.join(dir, name));
  return has("rebase-merge") || has("rebase-apply") ? "rebase" : has("MERGE_HEAD") ? "merge" : has("CHERRY_PICK_HEAD") ? "cherry-pick" : has("REVERT_HEAD") ? "revert" : null;
}
/** 리베이스 중에는 HEAD가 브랜치를 벗어나 있다. 하던 브랜치의 이름을 찾는다. */
export function rebasingBranch({ dir }: Repo): string | null {
  for (const folder of ["rebase-merge", "rebase-apply"]) { try { return readFileSync(path.join(dir, folder, "head-name"), "utf8").trim().replace(/^refs\/heads\//, ""); } catch { /* 다른 쪽을 본다 */ } }
  return null;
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
  const folder = (await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "hooks"])).trim();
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
