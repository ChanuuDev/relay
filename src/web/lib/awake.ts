/* 보이지 않는 동안 쉬는 일. Windows 앱은 창을 최소화하거나 트레이로 숨기면 화면의 document.hidden도 바꾼다(desktop-tauri/src/visibility.rs). */

/** 화면이 보이는 동안만 ms마다 되풀이한다. 숨으면 쉬고, 다시 보이면 곧바로 한 번 한다. 그만두는 함수를 돌려준다. */
export function whileShown(run: () => void, ms: number): () => void {
  const turn = () => { if (!document.hidden) run(); };
  const timer = window.setInterval(turn, ms);
  document.addEventListener("visibilitychange", turn);
  return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", turn); };
}
