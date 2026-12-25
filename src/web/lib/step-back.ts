/* 보던 것이 없어져 화면이 저절로 한 걸음 물러나는 일: 커밋했거나 되돌린 파일의 비교, 꺼낸 스태시.
   휴대폰의 방문 기록(mobile/nav.ts)은 이것을 새로 간 곳으로 남기지 않는다. 남기면 뒤로 갈 때마다 없어진 자리로 들어갔다가 다시 물러나, 그 화면을 벗어나지 못한다. */
let stepping = false;
export const steppingBack = () => stepping;
export function stepBack(run: () => void) { stepping = true; try { run(); } finally { stepping = false; } }
