import { describe, expect, test } from "bun:test";
import type { GitFile } from "@relay/core";
import { rowsOf, stepFile } from "../src/web/lib/git-rows";
import { lineChanges } from "../src/vendor/ide-diff/viewer/common/util";

const file = (name: string, change: GitFile["change"] = "modified"): GitFile => ({ file: name, change, stamp: "1" });
const FILES = [file("README.md"), file("src/a.ts"), file("src/b.ts", "deleted"), file("src/lib/c.ts", "conflict"), file("새 글.txt", "untracked"), file("src/lib/d.ts", "untracked")];
const list = (rows: ReturnType<typeof rowsOf>) => rows.map((row) => (row.kind === "file" ? `${row.inside ? "  " : ""}${row.file.file}` : `${row.kind}:${row.kind === "group" ? row.label : row.folder}(${row.files.length})${row.open ? "" : " 접힘"}`));

describe("변경 목록의 줄", () => {
  test("충돌·변경·새 파일로 나누고, 없는 묶음은 두지 않는다", () => {
    expect(list(rowsOf(FILES, { folders: false, closed: new Set(), filter: "" }))).toEqual(["group:충돌(1)", "src/lib/c.ts", "group:변경(3)", "README.md", "src/a.ts", "src/b.ts", "group:새 파일(2)", "새 글.txt", "src/lib/d.ts"]);
    expect(list(rowsOf([file("a.ts")], { folders: false, closed: new Set(), filter: "" }))).toEqual(["group:변경(1)", "a.ts"]);
  });
  test("폴더로 묶고, 접은 묶음과 폴더는 머리만 남긴다", () => {
    expect(list(rowsOf(FILES, { folders: true, closed: new Set(["conflict", "changed:src"]), filter: "" }))).toEqual(["group:충돌(1) 접힘", "group:변경(3)", "folder:(1)", "  README.md", "folder:src(2) 접힘", "group:새 파일(2)", "folder:(1)", "  새 글.txt", "folder:src/lib(1)", "  src/lib/d.ts"]);
  });
  test("커밋의 파일은 묶음 머리 없이 한 목록으로 놓는다", () => {
    expect(list(rowsOf(FILES.slice(0, 3), { folders: false, closed: new Set(["changed"]), filter: "", groups: false }))).toEqual(["README.md", "src/a.ts", "src/b.ts"]);
    expect(list(rowsOf(FILES.slice(0, 3), { folders: true, closed: new Set(), filter: "", groups: false }))).toEqual(["folder:(1)", "  README.md", "folder:src(2)", "  src/a.ts", "  src/b.ts"]);
  });
  test("거르는 동안에는 접힌 묶음도 펴고, 띄어 쓴 낱말이 모두 든 파일만 남긴다", () => {
    expect(list(rowsOf(FILES, { folders: false, closed: new Set(["fresh"]), filter: "LIB d" }))).toEqual(["group:새 파일(1)", "src/lib/d.ts"]);
    expect(rowsOf(FILES, { folders: false, closed: new Set(), filter: "없음" })).toEqual([]);
  });
  test("다음·이전 파일은 보이는 차례를 따르고 끝에서 멈춘다", () => {
    const rows = rowsOf(FILES, { folders: false, closed: new Set(["changed"]), filter: "" });
    expect([stepFile(rows, "src/lib/c.ts", 1), stepFile(rows, "새 글.txt", -1), stepFile(rows, "src/lib/d.ts", 1), stepFile(rows, "src/lib/c.ts", -1)]).toEqual(["새 글.txt", "src/lib/c.ts", null, null]);
    // 고른 파일이 보이지 않으면 처음이나 끝에서 시작한다.
    expect([stepFile(rows, null, 1), stepFile(rows, "src/a.ts", -1)]).toEqual(["src/lib/c.ts", "src/lib/d.ts"]);
  });
});

describe("비교 화면의 글 바꾸기", () => {
  const apply = (text: string, edits: ReturnType<typeof lineChanges>) => { let out = "", at = 0; for (const { from, to, insert } of edits) { out += text.slice(at, from) + insert; at = to; } return out + text.slice(at); };
  test("떨어진 두 곳을 고치면 그 사이는 건드리지 않는다", () => {
    const before = Array.from({ length: 100 }, (_, i) => `줄 ${i}`).join("\n") + "\n", after = before.replace("줄 3\n", "줄 3\n끼운 줄\n").replace("줄 90\n", "");
    const edits = lineChanges(before, after);
    expect(edits.map(({ from, to, insert }) => [before.slice(from, to), insert])).toEqual([["", "끼운 줄\n"], ["줄 90\n", ""]]);
    expect(apply(before, edits)).toBe(after);
  });
  test("줄바꿈으로 끝나지 않는 글까지 늘 뒷글이 된다", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 400; round++) {
      const lines = () => Array.from({ length: random(9) }, () => "가나다".slice(0, random(4))), join = (all: string[]) => all.join("\n") + (random(2) ? "\n" : "");
      const base = lines(), before = join(base), after = join(random(4) ? base.flatMap((line) => (random(3) ? [line] : random(2) ? [] : [line, "새 줄"])) : lines());
      expect(apply(before, lineChanges(before, after))).toBe(after);
    }
  });
});
