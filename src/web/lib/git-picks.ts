import type { LineRange } from "@relay/core";

/* 비교 화면에서 커밋에 넣을 줄 고르기. 처음에는 모두 들어가므로 "뺀 줄"만 적는다. 화면과 시험이 함께 쓰는 순수 함수만 둔다.
   변경은 비교 엔진(compareTexts)의 결과를 DEFAULT 정책으로 받은 것이어야 한다. 공백을 무시한 결과로는 빠진 줄이 생긴다. */

/** 변경 하나의 줄 범위(0부터, 끝 제외). 1 = 커밋된 글(왼쪽), 2 = 작업 파일(오른쪽) */
export type Change = { startLine1: number; endLine1: number; startLine2: number; endLine2: number };
export type Side = 0 | 1;
/** 뺀 줄과, 줄마다 나눠 고르기로 한 변경의 번호 */
export type Picks = { off: readonly [ReadonlySet<number>, ReadonlySet<number>]; split: ReadonlySet<number> };
export type PickState = "on" | "off" | "mixed";

export const ALL_PICKED: Picks = { off: [new Set(), new Set()], split: new Set() };
/** 모든 변경을 뺀 것 */
export function nonePicked(changes: readonly Change[]): Picks {
  const lines = (side: Side) => new Set(changes.flatMap((change) => { const [start, end] = span(change, side); return Array.from({ length: end - start }, (_, i) => start + i); }));
  return { off: [lines(0), lines(1)], split: new Set() };
}
const span = (c: Change, side: Side): [start: number, end: number] => (side === 0 ? [c.startLine1, c.endLine1] : [c.startLine2, c.endLine2]);
export const changeAt = (changes: readonly Change[], side: Side, line: number) => changes.findIndex((c) => { const [start, end] = span(c, side); return line >= start && line < end; });
/** 뷰어가 보이는 변경이 든 변경의 번호. 강조를 잘게 나누면 뷰어의 변경은 여기의 변경보다 작다. 없으면 -1 */
export const changeOf = (changes: readonly Change[], part: Change) => changes.findIndex((c) => c.startLine1 <= part.startLine1 && part.endLine1 <= c.endLine1 && c.startLine2 <= part.startLine2 && part.endLine2 <= c.endLine2);

export function changeState(change: Change, picks: Picks): PickState {
  let on = 0, off = 0;
  for (const side of [0, 1] as const) { const [start, end] = span(change, side); for (let line = start; line < end; line++) if (picks.off[side].has(line)) off++; else on++; }
  return off === 0 ? "on" : on === 0 ? "off" : "mixed";
}
export function pickedState(changes: readonly Change[], picks: Picks): PickState {
  const states = changes.map((change) => changeState(change, picks));
  return states.every((state) => state === "on") ? "on" : states.every((state) => state === "off") ? "off" : "mixed";
}

/** 그 줄에 보일 상자. 나누지 않은 변경은 첫 줄에 하나만(좌우 보기는 오른쪽 우선), 나눈 변경은 줄마다 보인다. 상자가 없으면 null. */
export function boxAt(changes: readonly Change[], picks: Picks, side: Side, line: number, unified: boolean): PickState | null {
  const index = changeAt(changes, side, line);
  if (index < 0) return null;
  const change = changes[index]!;
  if (picks.split.has(index)) return picks.off[side].has(line) ? "off" : "on";
  const home: Side = unified ? (change.endLine1 > change.startLine1 ? 0 : 1) : (change.endLine2 > change.startLine2 ? 1 : 0);
  return side === home && line === span(change, side)[0] ? changeState(change, picks) : null;
}

const edit = (picks: Picks, run: (off: [Set<number>, Set<number>], split: Set<number>) => void): Picks => {
  const off: [Set<number>, Set<number>] = [new Set(picks.off[0]), new Set(picks.off[1])], split = new Set(picks.split);
  run(off, split);
  return { off, split };
};
/** 변경 하나를 통째로 넣거나 뺀다. 일부만 들어 있으면 모두 넣는다. */
export function toggleChange(changes: readonly Change[], picks: Picks, index: number): Picks {
  const change = changes[index];
  if (!change) return picks;
  const drop = changeState(change, picks) === "on";
  return edit(picks, (off) => { for (const side of [0, 1] as const) { const [start, end] = span(change, side); for (let line = start; line < end; line++) if (drop) off[side].add(line); else off[side].delete(line); } });
}
/** 상자를 눌렀을 때. 나눈 변경이면 그 줄만, 아니면 변경 전체를 바꾼다. */
export function toggleAt(changes: readonly Change[], picks: Picks, side: Side, line: number): Picks {
  const index = changeAt(changes, side, line);
  if (index < 0) return picks;
  if (!picks.split.has(index)) return toggleChange(changes, picks, index);
  return edit(picks, (off) => { if (!off[side].delete(line)) off[side].add(line); });
}
export const splitChange = (picks: Picks, index: number, on: boolean): Picks => edit(picks, (_, split) => { if (on) split.add(index); else split.delete(index); });

/** 넣기로 한 줄을 서버가 받는 구간으로 바꾼다. 이웃한 구간은 합친다. */
export function rangesOf(changes: readonly Change[], picks: Picks): LineRange[] {
  const out: LineRange[] = [];
  const push = (r: LineRange) => {
    const last = out.at(-1);
    if (last && last.from + last.fromCount === r.from && last.to + last.toCount === r.to) { last.fromCount += r.fromCount; last.toCount += r.toCount; } else out.push(r);
  };
  for (const c of changes) {
    for (let line = c.startLine1; line < c.endLine1; line++) if (!picks.off[0].has(line)) push({ from: line, fromCount: 1, to: c.startLine2, toCount: 0 });
    for (let line = c.startLine2; line < c.endLine2; line++) if (!picks.off[1].has(line)) push({ from: c.endLine1, fromCount: 0, to: line, toCount: 1 });
  }
  return out;
}
