import { create } from "zustand";
import { MOBILE_MAX_WIDTH } from "./app-config";
import { popoutApp } from "./popout";

/* 데스크톱 화면과 모바일 화면 가운데 무엇을 그릴지. 공통 진입점(client.tsx)이 이 값으로 둘 중 하나만 띄운다. */
export type ViewMode = "auto" | "mobile" | "desktop";
export type Shell = "desktop" | "mobile";
export const VIEW_MODES: { value: ViewMode; label: string }[] = [{ value: "auto", label: "자동" }, { value: "mobile", label: "모바일" }, { value: "desktop", label: "데스크톱" }];
export const VIEW_KEY = "relay-view";

/** 모바일 화면의 투명도 줄이기. 색상과 달리 모바일에서만 쓰고, 색상 기본값 복원으로 바뀌지 않는다. */
export const SOLID_KEY = "relay-solid";

const GLASS_KEY = "relay-mobile-glass";
export const DEFAULT_GLASS = { transparency: 50, background: 50, darkness: 35 };
type Glass = typeof DEFAULT_GLASS;

function readGlass(): Glass {
  try {
    const saved = JSON.parse(localStorage.getItem(GLASS_KEY) ?? "null");
    const valid = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100;
    if (valid(saved?.transparency) && valid(saved?.darkness)) {
      return {
        transparency: saved.transparency,
        background: valid(saved?.background) ? saved.background : DEFAULT_GLASS.background,
        darkness: saved.darkness,
      };
    }
  } catch { /* 저장소를 읽을 수 없으면 기본값 */ }
  return DEFAULT_GLASS;
}

/** 가로로 든 휴대폰의 짧은 변. 태블릿(짧은 변 744px부터)은 데스크톱 화면을 쓴다. */
const PHONE_SIDE = 540;

export function readViewMode(): ViewMode {
  try { return VIEW_MODES.find((mode) => mode.value === localStorage.getItem(VIEW_KEY))?.value ?? "auto"; } catch { return "auto"; }
}
export function readSolid() { try { return localStorage.getItem(SOLID_KEY) === "on"; } catch { return false; } }
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* 저장하지 못하면 이번에만 바뀐다. */ } };

/** 설정에서 고른 보기 방식과 투명도. 화면을 바꾸는 일은 공통 진입점이 이 값을 보고 한다. */
export const useViewMode = create<{ mode: ViewMode; solid: boolean; glass: Glass; setGlass(glass: Glass): void; setMode(mode: ViewMode): void; setSolid(solid: boolean): void }>((set) => ({
  mode: readViewMode(), solid: readSolid(), glass: readGlass(),
  setGlass: (glass) => { keep(GLASS_KEY, JSON.stringify(glass)); set({ glass }); },
  setMode: (mode) => { keep(VIEW_KEY, mode); set({ mode }); },
  setSolid: (solid) => { keep(SOLID_KEY, solid ? "on" : "off"); set({ solid }); },
}));
/** 다른 탭에서 바꾼 것을 따라간다. */
export function followViewMode(event: StorageEvent) {
  if (event.key === VIEW_KEY) useViewMode.setState({ mode: readViewMode() });
  else if (event.key === GLASS_KEY) useViewMode.setState({ glass: readGlass() });
  else if (event.key === SOLID_KEY) useViewMode.setState({ solid: readSolid() });
}

/** 자동은 폭 760px 이하이거나, 손가락으로 쓰는 기기의 짧은 변(side)이 휴대폰만 할 때 모바일이다(가로로 돌려도 편집하던 화면이 바뀌지 않는다).
 *  짧은 변은 창이 아니라 기기 화면에서 잰다. 창 높이로 재면 태블릿에서 키보드가 뜰 때 화면이 바뀐다. */
export function shellFor(mode: ViewMode, { width, side, coarse }: { width: number; side: number; coarse: boolean }): Shell {
  if (mode !== "auto") return mode;
  return width <= MOBILE_MAX_WIDTH || (coarse && side <= PHONE_SIDE) ? "mobile" : "desktop";
}

/** 지금 이 화면에 맞는 셸. 앱 하나만 띄운 별도 창은 늘 데스크톱이다. */
export function currentShell(mode = readViewMode()): Shell {
  if (popoutApp) return "desktop";
  return shellFor(mode, { width: window.innerWidth, side: Math.min(window.screen.width, window.screen.height), coarse: window.matchMedia("(pointer: coarse)").matches });
}
