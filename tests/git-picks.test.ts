import { expect, test } from "bun:test";
import { applySelection, parseLineRanges } from "../packages/core/src/git-lines";
import { compareTexts } from "../src/vendor/ide-diff/core";
import { ALL_PICKED, boxAt, changeState, pickedState, rangesOf, splitChange, toggleAt, toggleChange, type Picks } from "../src/web/lib/git-picks";

const before = "하나\n둘\n셋\n넷\n다섯\n여섯\n일곱\n여덟\n아홉\n열\n", after = "하나\n둘!\n셋!\n넷\n다섯\n일곱\n여덟\n아홉\n새 줄\n또 새 줄\n열\n";
const changes = compareTexts(before, after, {});
const made = (picks: Picks) => applySelection(before, after, rangesOf(changes, picks));

test("모두 넣으면 작업 파일, 모두 빼면 HEAD와 같다", () => {
  expect(changes.length).toBe(3);
  expect(made(ALL_PICKED)).toBe(after);
  const none = changes.reduce((picks, _, index) => toggleChange(changes, picks, index), ALL_PICKED);
  expect(pickedState(changes, none)).toBe("off");
  expect(made(none)).toBe(before);
});
test("변경 하나를 빼고 다시 넣는다", () => {
  const picks = toggleChange(changes, ALL_PICKED, 1);
  expect(pickedState(changes, picks)).toBe("mixed");
  expect(made(picks)).toBe("하나\n둘!\n셋!\n넷\n다섯\n여섯\n일곱\n여덟\n아홉\n새 줄\n또 새 줄\n열\n");
  expect(made(toggleChange(changes, picks, 1))).toBe(after);
});
test("나눈 변경에서는 누른 줄만 바뀐다", () => {
  const split = splitChange(ALL_PICKED, 2, true), picks = toggleAt(changes, split, 1, 9);
  expect(changeState(changes[2]!, picks)).toBe("mixed");
  expect(made(picks)).toBe("하나\n둘!\n셋!\n넷\n다섯\n일곱\n여덟\n아홉\n새 줄\n열\n");
  expect(made(toggleChange(changes, picks, 2))).toBe(after);
});
test("상자는 나누지 않은 변경의 첫 줄에만 있다", () => {
  const boxes = (picks: Picks, unified: boolean) => ([0, 1] as const).map((side) => Array.from({ length: 12 }, (_, line) => boxAt(changes, picks, side, line, unified)).flatMap((box, line) => (box ? [`${line}:${box}`] : [])));
  expect(boxes(ALL_PICKED, false)).toEqual([["5:on"], ["1:on", "8:on"]]);
  expect(boxes(ALL_PICKED, true)).toEqual([["1:on", "5:on"], ["8:on"]]);
  expect(boxes(splitChange(ALL_PICKED, 0, true), false)).toEqual([["1:on", "2:on", "5:on"], ["1:on", "2:on", "8:on"]]);
});
test("틀린 구간은 받지 않는다", () => {
  expect(parseLineRanges([{ from: 0, fromCount: 1, to: 0, toCount: 1 }])).toEqual([{ from: 0, fromCount: 1, to: 0, toCount: 1 }]);
  for (const bad of [null, {}, [1], [{ from: -1, fromCount: 0, to: 0, toCount: 0 }], [{ from: 0.5, fromCount: 0, to: 0, toCount: 0 }]]) expect(parseLineRanges(bad)).toBeNull();
  expect(applySelection("a\nb", "a\nc", [{ from: 1, fromCount: 1, to: 1, toCount: 1 }, { from: 0, fromCount: 1, to: 0, toCount: 1 }])).toBeNull();
  expect(applySelection("a", "b", [{ from: 0, fromCount: 5, to: 0, toCount: 1 }])).toBeNull();
});
