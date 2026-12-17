import { applyTheme, readTheme, THEME_KEY } from "./theme";
import { say } from "./feedback";

/* 주색과 강조색(설정 → 모양). 데스크톱 화면·앱 창·독바·모바일 화면이 같은 두 값을 쓴다.
   여기서는 <html>에 이름만 적고(data-primary·data-highlight), 모드별 명도와 전경색은 styles.css의 --tint-* 토큰이 정한다.
   그래서 밝게·어둡게를 바꿔도 고른 이름은 그대로이고, 모르는 값이 저장돼 있으면 그 색만 기본값으로 보인다. */
export const TINTS = [
  { id: "blue", label: "블루" }, { id: "cyan", label: "시안" }, { id: "rose", label: "로즈" },
  { id: "lilac", label: "라일락" }, { id: "mint", label: "민트" }, { id: "peach", label: "피치" },
] as const;
export type Tint = (typeof TINTS)[number]["id"];
/** primary는 전송·주요 동작·선택·진행률, highlight는 연결된 자료·출처·보조 표식에 쓴다. */
export type TintRole = "primary" | "highlight";
export type Palette = Record<TintRole, Tint>;

export const DEFAULT_PALETTE: Palette = { primary: "blue", highlight: "cyan" };
export const PALETTE_KEYS: Record<TintRole, string> = { primary: "relay-primary", highlight: "relay-highlight" };
export const TINT_ROLES: { role: TintRole; label: string }[] = [{ role: "primary", label: "주색" }, { role: "highlight", label: "강조색" }];

export const tintLabel = (id: Tint) => TINTS.find((tint) => tint.id === id)!.label;

const readTint = (role: TintRole): Tint => {
  try {
    const stored = localStorage.getItem(PALETTE_KEYS[role]);
    return TINTS.find((tint) => tint.id === stored)?.id ?? DEFAULT_PALETTE[role];
  } catch { return DEFAULT_PALETTE[role]; }
};
export const readPalette = (): Palette => ({ primary: readTint("primary"), highlight: readTint("highlight") });

export function applyPalette(palette: Palette, persist = true) {
  for (const { role } of TINT_ROLES) {
    document.documentElement.dataset[role] = palette[role];
    if (persist) try { localStorage.setItem(PALETTE_KEYS[role], palette[role]); } catch { say("색상을 저장하지 못했어요. 이번 화면에만 적용됩니다."); }
  }
}

/** 다른 창에서 바꾼 테마와 두 색을 이 창에도 입힌다. 이 일이면 true. 앱 화면의 저장소(store.ts)를 읽지 않는 독바 창도 쓴다. */
export function followLook(event: StorageEvent) {
  if (event.storageArea !== localStorage) return false;
  if (event.key === THEME_KEY) applyTheme(readTheme(), false);
  else if (event.key === PALETTE_KEYS.primary || event.key === PALETTE_KEYS.highlight) applyPalette(readPalette(), false);
  else return false;
  return true;
}
