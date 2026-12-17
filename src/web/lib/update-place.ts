/* 업데이트 알림을 놓을 자리. 화면 왼쪽 아래에서 16px를 띄우고, 독바·입력창·하단 막대와 겹치면 그 바로 위로 올린다. */

export interface Box { left: number; top: number; right: number; bottom: number }
export const EDGE = 16;
const GAP = 8;

/**
 * 창 아래쪽에서 띄울 거리(px). 겹치는 것이 없으면 base, 있으면 겹친 것 위로 올린다. 올려도 놓을 자리가 없으면 제자리(base)다.
 * 화면의 절반보다 큰 것(글 쓰는 칸이 창을 채운 경우)은 피할 수 없으므로 보지 않는다.
 */
export function noticeBottom(size: { width: number; height: number }, screen: { width: number; height: number }, obstacles: Box[], base: { left: number; bottom: number }): number {
  const small = obstacles.filter((box) => box.right > box.left && box.bottom > box.top && box.bottom - box.top < screen.height / 2);
  let bottom = base.bottom;
  for (let step = 0; step < 8; step++) {
    const mine: Box = { left: base.left, right: base.left + size.width, top: screen.height - bottom - size.height, bottom: screen.height - bottom };
    const hits = small.filter((box) => box.left < mine.right && box.right > mine.left && box.top < mine.bottom && box.bottom > mine.top);
    if (!hits.length) return bottom;
    const next = screen.height - Math.min(...hits.map((box) => box.top)) + GAP;
    if (next + size.height > screen.height - EDGE) return base.bottom;
    bottom = next;
  }
  return base.bottom;
}
