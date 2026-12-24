import type { GitChange, GitFile } from "@relay/core";

/* 변경 목록에 그릴 줄. 화면(git-changes.tsx)은 이 줄을 높이가 같은 표로 그리고, 다음·이전 파일도 이 차례를 따른다. */

/** 상태 글자와 이름. 색만으로 구분하지 않는다. */
export const CHANGES: Record<GitChange, readonly [mark: string, name: string]> = {
  modified: ["M", "고침"], added: ["A", "새로 넣음"], deleted: ["D", "지움"], renamed: ["R", "이름 바꿈"], untracked: ["?", "아직 Git에 넣지 않은 새 파일"], conflict: ["!", "충돌"],
};

export type GroupId = "conflict" | "changed" | "fresh";
export type Row =
  | { kind: "group"; key: string; id: GroupId; label: string; files: readonly GitFile[]; open: boolean }
  | { kind: "folder"; key: string; folder: string; files: readonly GitFile[]; open: boolean }
  | { kind: "file"; key: string; file: GitFile; /** 폴더 아래에 놓였다 */ inside: boolean };

const GROUPS: readonly [id: GroupId, label: string, has: (change: GitChange) => boolean][] = [
  ["conflict", "충돌", (change) => change === "conflict"],
  ["changed", "변경", (change) => change !== "conflict" && change !== "untracked"],
  ["fresh", "새 파일", (change) => change === "untracked"],
];
const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

/** closed에는 접은 묶음과 폴더의 key가 들어 있다. 거르는 말은 띄어 쓴 낱말이 경로에 모두 들어 있어야 한다. */
export function rowsOf(files: readonly GitFile[], { folders, closed, filter, groups = true }: { folders: boolean; closed: ReadonlySet<string>; filter: string; /** 거짓이면 「변경」·「새 파일」로 묶지 않고 한 목록으로 둔다(커밋이 바꾼 파일) */ groups?: boolean }): Row[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean), rows: Row[] = [];
  const shown = words.length ? files.filter((file) => { const path = file.file.toLowerCase(); return words.every((word) => path.includes(word)); }) : files;
  for (const [id, label, has] of groups ? GROUPS : [["changed", "", () => true]] satisfies typeof GROUPS) {
    const found = shown.filter((file) => has(file.change));
    if (!found.length) continue;
    // 거르는 동안에는 찾은 것이 접힌 묶음에 가려지지 않게 모두 편다.
    const open = !groups || words.length > 0 || !closed.has(id);
    if (groups) rows.push({ kind: "group", key: id, id, label, files: found, open });
    if (!open) continue;
    if (!folders) { for (const file of found) rows.push({ kind: "file", key: file.file, file, inside: false }); continue; }
    const byFolder = Map.groupBy(found, (file) => folderOf(file.file));
    for (const folder of [...byFolder.keys()].sort((a, b) => (a < b ? -1 : 1))) {
      const inner = byFolder.get(folder)!, key = `${id}:${folder}`, spread = words.length > 0 || !closed.has(key);
      rows.push({ kind: "folder", key, folder, files: inner, open: spread });
      if (spread) for (const file of inner) rows.push({ kind: "file", key: file.file, file, inside: true });
    }
  }
  return rows;
}

/** 목록에 보이는 차례로 앞이나 뒤의 파일. 끝이면 null이다. */
export function stepFile(rows: readonly Row[], file: string | null, step: 1 | -1): string | null {
  const files = rows.flatMap((row) => (row.kind === "file" ? [row.file.file] : [])), at = file === null ? -1 : files.indexOf(file);
  if (at < 0) return files.at(step === 1 ? 0 : -1) ?? null;
  return files[at + step] ?? null;
}
