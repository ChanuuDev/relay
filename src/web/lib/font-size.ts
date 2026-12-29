/** 설정과 단축키가 공유하는 기준 글자 크기(px). 여백·아이콘의 배율은 CSS 토큰에서 정한다. */
export const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32] as const;
export type FontSize = (typeof FONT_SIZES)[number];

export const DEFAULT_FONT_SIZE: FontSize = 13;
const FONT_SIZE_KEY = "relay-font-size";

export function readFontSize(): FontSize {
  try {
    const stored = Number(localStorage.getItem(FONT_SIZE_KEY));
    const size = FONT_SIZES.find((value) => value === stored);
    if (size) return size;
  } catch { /* 저장소를 못 읽으면 기본값을 쓴다. */ }
  return DEFAULT_FONT_SIZE;
}

let current: FontSize = DEFAULT_FONT_SIZE;

export function applyFontSize(size: FontSize, persist = true) {
  current = size;
  document.documentElement.style.setProperty("--font-scale", String(size / DEFAULT_FONT_SIZE));
  if (persist) try { localStorage.setItem(FONT_SIZE_KEY, String(size)); } catch { /* 저장 실패는 화면 동작에 영향이 없다. */ }
}

/** 각 화면 진입점에서 한 번만 설치한다. 입력기·편집기와 메뉴보다 먼저 받아 브라우저 확대와 겹치지 않게 한다. */
export function setupFontSize(sync?: (size: FontSize) => void) {
  const follow = () => {
    applyFontSize(readFontSize(), false);
    sync?.(current);
  };
  follow();
  window.addEventListener("storage", (event) => {
    if ((event.key === FONT_SIZE_KEY || event.key === null) && event.storageArea === localStorage) follow();
  });
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) return;
    const key = event.key;
    const step = key === "+" || key === "=" ? 1 : key === "-" ? -1 : key === "0" ? 0 : null;
    if (step === null) return;
    // 맨 끝에서도 브라우저나 편집기가 같은 키를 처리하지 않도록 막는다.
    event.preventDefault();
    event.stopPropagation();
    const next = step === 0 ? DEFAULT_FONT_SIZE : FONT_SIZES[FONT_SIZES.indexOf(current) + step];
    if (next === undefined || next === current) return;
    applyFontSize(next);
    sync?.(next);
  }, true);
}
