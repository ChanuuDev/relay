import { useEffect } from "react";
import type { GitConflict } from "@relay/core";
import { pathKey, tornOf, type GitStatus } from "./git";
import { holdReload } from "./hold";
import type { MergeDraft, MergeTexts } from "./merge-model";

/* 풀다 만 충돌. 파일을 오가거나, 창을 닫거나, 새로 고쳐도 이어서 풀 수 있게 브라우저에 남긴다. 푼 파일을 다시 풀 때도 이어지도록, 하던 일(합치기 등)이 끝날 때까지 둔다. */

/** 줄마다 합칠 수 있으면 세 글. 한쪽이 지웠거나 글이 아니면 null이고, 어느 쪽을 쓸지만 고른다. */
export const mergeTexts = ({ base, mine, theirs }: GitConflict): MergeTexts | null =>
  (mine.kind === "text" && theirs.kind === "text" ? { mine: mine.text, base: base.kind === "text" ? base.text : "", theirs: theirs.text } : null);

/** key는 세 쪽의 내용을 가리키는 값(GitConflict.key)이다. 다르면 다른 충돌이므로 이어 쓰지 않는다. stamp는 초안을 남길 때 본 작업 파일이다. */
export type Kept = { key: string; stamp: string; draft: MergeDraft };
const KEY = "relay-git-merge-v1", EACH = 200_000, ALL = 1_000_000;
/** 커서 브라우저에 남기지 못한 것 */
const large = new Map<string, Kept>();
const placeOf = (repo: string, file: string) => `${pathKey(repo)}\n${file}`, sizeOf = (kept: Kept) => JSON.stringify(kept).length;
function readKept(): Record<string, Kept> {
  try { const found: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null"); return found && typeof found === "object" && !Array.isArray(found) ? found as Record<string, Kept> : {}; } catch { return {}; }
}
function writeKept(all: Record<string, Kept>): boolean {
  try { if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all)); else localStorage.removeItem(KEY); return true; } catch { return false; }
}
if (typeof window !== "undefined") holdReload(() => large.size > 0 && "풀다 만 충돌이 있습니다");

export function draftOf(repo: string, file: string, key: string): Kept | null {
  const at = placeOf(repo, file), found = large.get(at) ?? readKept()[at];
  return found?.key === key && typeof found.draft?.result === "string" && Array.isArray(found.draft.states) ? found : null;
}
export function keepDraft(repo: string, file: string, kept: Kept) {
  const at = placeOf(repo, file), { [at]: _, ...others } = readKept(), rest = Object.entries(others);
  large.delete(at);
  if (sizeOf(kept) <= EACH) {
    // 자리가 모자라면 오래된 것부터 버린다.
    for (let total = rest.reduce((sum, [, one]) => sum + sizeOf(one), sizeOf(kept)); total > ALL; ) total -= sizeOf(rest.shift()![1]);
    if (writeKept(Object.fromEntries([...rest, [at, kept]]))) return;
  } else writeKept(others);
  large.set(at, kept);
}
/** 하던 일이 끝났으면 그 저장소의 초안을 모두 지운다. 목록이 잘려 왔으면 충돌이 남았는지 알 수 없으므로 두고 본다. */
export function clearDrafts(repo: string, status: GitStatus) {
  if (status.repo.state || tornOf(status).length || status.files.length < status.total) return;
  const own = `${pathKey(repo)}\n`, all = readKept(), left = Object.entries(all).filter(([at]) => !at.startsWith(own));
  for (const at of large.keys()) if (at.startsWith(own)) large.delete(at);
  if (left.length < Object.keys(all).length) writeKept(Object.fromEntries(left));
}
/** 창을 열 때와 하던 일이 끝날 때 치운다. 스태시의 충돌처럼 하던 일이 없는 것은 다 푼 뒤에도 두어, 다시 풀 때 이어지게 한다. */
export const useDraftCare = (repo: string, status: GitStatus) => useEffect(() => clearDrafts(repo, status), [repo, status.repo.state]);
