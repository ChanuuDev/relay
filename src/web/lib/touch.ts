/* 손가락으로 쓰는 화면(휴대폰·태블릿). 글 쓰는 칸에 초점이 가면 화면 키보드가 떠서 화면 절반을 가린다. */

/** 화면 키보드가 저절로 뜨지 않게 스스로 초점을 옮기지 않고, Enter는 줄을 바꾼다. */
export const touchScreen = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/** 이만큼 줄어들면 키보드가 뜬 것이다(주소 표시줄이 접히고 펴지는 것은 이보다 작다). */
const KEYBOARD_MIN = 140;
export type Viewport = { width: number; height: number; offsetTop: number; scale: number };

/**
 * 보이는 영역이 바뀐 것을 받아 화면 키보드를 알아낸다. 키보드가 떠 있으면 위아래로 가려진 높이(px), 아니면 null을 돌려준다.
 * Android는 키보드만큼 창을 줄여 주고(index.html의 interactive-widget) iOS는 창을 그대로 두고 덮으므로, 같은 폭에서 가장 컸던 높이와 견준다.
 */
export function keyboardWatcher() {
  let width = 0;
  let tallest = 0;
  return (view: Viewport, windowHeight: number, typing: boolean): { top: number; bottom: number } | null => {
    // 손가락으로 벌려 크게 보는 동안에는 보이는 영역이 줄어든 것이 키보드 때문이 아니다.
    if (view.scale > 1.01) return null;
    if (Math.abs(view.width - width) > 1) { width = view.width; tallest = 0; }
    tallest = Math.max(tallest, view.height);
    if (!typing || tallest - view.height < KEYBOARD_MIN) return null;
    const top = Math.max(0, Math.round(view.offsetTop));
    return { top, bottom: Math.max(0, Math.round(windowHeight - view.height) - top) };
  };
}

/**
 * 화면을 민 손가락을 떼면 브라우저는 관성 스크롤이 시작된 줄 알고, 다음 탭을 「관성을 멈추는 손가락」으로 여겨 click을 버린다.
 * 스크롤 없이 직접 옮기는 화면(element)에 걸어, mine이 참인 동안 움직이는 손가락은 이 화면의 것이라고 알린다. 돌려주는 함수를 부르면 그만둔다.
 */
export function keepNextTap(element: HTMLElement, mine: () => boolean = () => true) {
  const own = (event: TouchEvent) => { if (event.cancelable && mine()) event.preventDefault(); };
  element.addEventListener("touchmove", own, { passive: false });
  return () => element.removeEventListener("touchmove", own);
}

const typing = () => {
  const element = document.activeElement as HTMLElement | null;
  return Boolean(element && (element.isContentEditable || element.matches("input, textarea")));
};

/** 화면 키보드가 떠 있는 동안 `<html data-keyboard>`를 켜고 가려진 높이를 CSS에 알린다(styles.css). */
export function watchKeyboard() {
  const view = typeof window === "undefined" ? null : window.visualViewport;
  if (!touchScreen || !view) return;
  const root = document.documentElement;
  const keyboard = keyboardWatcher();
  const update = () => {
    const hidden = keyboard(view, window.innerHeight, typing());
    root.toggleAttribute("data-keyboard", hidden !== null);
    root.style.setProperty("--keyboard-top", `${hidden?.top ?? 0}px`);
    root.style.setProperty("--keyboard-bottom", `${hidden?.bottom ?? 0}px`);
  };
  view.addEventListener("resize", update);
  view.addEventListener("scroll", update);
  document.addEventListener("focusin", update);
  // 다른 칸으로 옮겨 가는 사이에 깜빡이지 않게 한 박자 뒤에 본다.
  document.addEventListener("focusout", () => setTimeout(update, 0));
  update();
}
