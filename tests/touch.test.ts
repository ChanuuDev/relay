import { expect, test } from "bun:test";
import { keyboardWatcher } from "../src/web/lib/touch";

const view = (height: number, more: Partial<{ width: number; offsetTop: number; scale: number }> = {}) => ({ width: 390, height, offsetTop: 0, scale: 1, ...more });

test("글 쓰는 중에 보이는 높이가 크게 줄면 화면 키보드가 뜬 것이다", () => {
  const keyboard = keyboardWatcher();
  expect(keyboard(view(780), 780, false)).toBeNull();
  // 주소 표시줄이 펴진 만큼 줄어든 것은 키보드가 아니다.
  expect(keyboard(view(700), 700, true)).toBeNull();
  // Android: 창이 함께 줄어 가려진 곳이 없다.
  expect(keyboard(view(440), 440, true)).toEqual({ top: 0, bottom: 0 });
  // iOS: 창은 그대로이고 키보드가 덮는다. 화면이 밀려 올라간 만큼은 위로 친다.
  expect(keyboard(view(440), 780, true)).toEqual({ top: 0, bottom: 340 });
  expect(keyboard(view(440, { offsetTop: 120 }), 780, true)).toEqual({ top: 120, bottom: 220 });
  // 초점이 빠지면 키보드도 없다.
  expect(keyboard(view(440), 780, false)).toBeNull();
});

test("크게 보거나 화면을 돌린 것은 키보드로 보지 않는다", () => {
  const keyboard = keyboardWatcher();
  keyboard(view(780), 780, true);
  expect(keyboard(view(390, { scale: 2 }), 780, true)).toBeNull();
  expect(keyboard(view(390, { width: 780 }), 390, true)).toBeNull();
  expect(keyboard(view(200, { width: 780 }), 390, true)).toEqual({ top: 0, bottom: 190 });
});
