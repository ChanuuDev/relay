import { describe, expect, test } from "bun:test";
import type { GitCommit, GitLog, GitRef } from "@relay/core";
import { aboutRef, agoOf, labelsOf, matching, whenOf } from "../src/web/lib/git-log";
import { graphOf } from "../src/web/lib/git-graph";
import { graphPaintMetrics } from "../src/vendor/gitnut";

/* 이력의 표에 적는 글과 찾기, 그래프의 줄. */

const id = (n: number) => `${n}`.repeat(40);
const commit = (n: number, subject: string, parents: number[] = [], author = "김하나"): GitCommit => ({ id: id(n), parents: parents.map(id), time: 1_700_000_000 + n, author, subject });
const ref = (kind: GitRef["kind"], name: string, at: number, more: Partial<GitRef> = {}): GitRef => ({ kind, name, commit: id(at), ...more });
const shown = (log: Pick<GitLog, "refs" | "head">, at: number) => labelsOf(log).get(id(at))?.map((label) => `${label.kind}:${label.name}${label.current ? "*" : ""}${label.synced ? "=" : ""}`) ?? [];

describe("커밋의 이름표", () => {
  test("지금 브랜치부터 놓고, 같은 커밋에 있는 원격의 같은 브랜치는 하나로 합친다", () => {
    const log = { head: id(1), refs: [ref("tag", "v1", 1), ref("remote", "origin/main", 1), ref("remote", "origin/다른", 1), ref("branch", "곁", 1), ref("branch", "main", 1, { current: true }), ref("branch", "앞섬", 2), ref("remote", "origin/앞섬", 3)] };
    expect(shown(log, 1)).toEqual(["branch:main*=", "branch:곁", "remote:origin/다른", "tag:v1"]);
    expect(shown(log, 2)).toEqual(["branch:앞섬"]);
    expect(shown(log, 3)).toEqual(["remote:origin/앞섬"]);
    expect(labelsOf(log).get(id(1))![0]!.about).toContain("origin/main");
  });
  test("브랜치를 벗어나 있으면 지금 커밋에 HEAD를 붙인다", () => {
    expect(shown({ head: id(2), refs: [ref("branch", "main", 1)] }, 2)).toEqual(["head:HEAD"]);
    expect(shown({ head: null, refs: [] }, 1)).toEqual([]);
  });
  test("원격과 얼마나 다른지 풀어 쓴다", () => {
    expect(aboutRef(ref("branch", "main", 1))).toBe("원격과 이어지지 않은 브랜치");
    expect(aboutRef(ref("branch", "main", 1, { upstream: "origin/main", ahead: 2, behind: 1 }))).toBe("origin/main보다 1개 뒤, 2개 앞");
    expect(aboutRef(ref("branch", "main", 1, { upstream: "origin/main", gone: true, elsewhere: true }))).toBe("원격 브랜치(origin/main)가 지워졌습니다 · 다른 작업 폴더(worktree)에 열려 있습니다");
  });
});

test("찾기는 제목·쓴 사람·이름표에서 낱말을 모두 찾고, 해시는 앞부분만 본다", () => {
  const commits = [commit(1, "목록을 고침"), commit(2, "목록을 다듬음", [1], "이두리"), { ...commit(3, "문구 정리", [2]), id: `abcd${"0".repeat(36)}` }];
  const labels = labelsOf({ head: null, refs: [ref("tag", "v1.0", 1)] }), find = (text: string) => { const found = matching(commits, labels, text); return found && commits.filter((item) => found.has(item.id)).map((item) => item.subject); };
  expect(find("  ")).toBeNull();
  expect(find("목록")).toEqual(["목록을 고침", "목록을 다듬음"]);
  expect(find("이두리 목록")).toEqual(["목록을 다듬음"]);
  expect(find("V1.0")).toEqual(["목록을 고침"]);
  expect(find("ABCD0")).toEqual(["문구 정리"]);
  // 해시의 가운데나 세 글자로는 찾지 않는다.
  expect(find("0000")).toEqual([]);
  expect(find("abc")).toEqual([]);
});

test("때는 오늘이면 시각, 어제면 어제와 시각, 그 앞이면 날짜로 적는다", () => {
  const now = new Date(2026, 11, 24, 15, 0), at = (...given: [number, number, number, number, number]) => whenOf(new Date(...given).getTime() / 1000, now);
  expect(at(2026, 11, 24, 9, 5)).toBe("오전 9:05");
  expect(at(2026, 11, 23, 22, 10)).toBe("어제 오후 10:10");
  expect(at(2026, 11, 22, 22, 10)).toBe("12월 22일");
  expect(at(2025, 11, 24, 9, 5)).toBe("25. 12. 24.");
  // 시계가 앞선 PC에서 만든 커밋
  expect(at(2026, 11, 26, 9, 5)).toBe("12월 26일");
  // 커밋 하나를 볼 때는 날짜 옆에 얼마나 지났는지 적는다. 오래되면 날짜와 같은 말이라 적지 않는다.
  const days = (count: number) => agoOf(Date.now() / 1000 - count * 86_400);
  expect([days(3), days(8)]).toEqual(["3일 전", null]);
});

describe("그래프", () => {
  test("거른 뒤에도 줄은 고른 커밋만큼이고, 읽지 않은 부모는 줄이 되지 않는다", () => {
    const log = { head: id(4), refs: [ref("branch", "main", 4, { current: true })], commits: [commit(4, "합침", [3, 2]), commit(3, "본", [1]), commit(2, "곁", [1])] };
    expect(graphOf(log).rowCount).toBe(3);
    const some = graphOf(log, new Set([id(4), id(2)]));
    expect(Array.from({ length: some.rowCount }, (_, row) => log.commits[some.commitAt(row)]!.subject)).toEqual(["합침", "곁"]);
  });
  test("줄이 높고 점이 작아도 지금 커밋의 고리 안에 원이 남는다", () => {
    for (const dpr of [1, 1.25, 1.5, 2, 3]) for (const rowHeight of [22, 27, 44, 60, 78]) for (const nodeRadius of [undefined, 3.3, 3.9, 5]) {
      const sizes = graphPaintMetrics({ rowHeight, dpr, colors: () => "#fff", ...(nodeRadius ? { nodeRadius, laneWidth: 13 } : {}) });
      expect(sizes.outerCircleDiameter - 4 * sizes.headDelta).toBeGreaterThan(0);
    }
  });
});
