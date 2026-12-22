import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import { say } from "./feedback";
import { MOBILE_MAX_WIDTH } from "./app-config";
import { nativeDesktop } from "./environment";
import { popoutApp } from "./popout";

/* 데스크톱 화면과 모바일 화면 가운데 무엇을 그릴지. 공통 진입점(client.tsx)이 이 값으로 둘 중 하나만 띄운다. */
export type ViewMode = "auto" | "mobile" | "desktop";
export type Shell = "desktop" | "mobile";
export const VIEW_MODES: { value: ViewMode; label: string }[] = [{ value: "auto", label: "자동" }, { value: "mobile", label: "모바일" }, { value: "desktop", label: "데스크톱" }];
export const VIEW_KEY = "relay-view";

const APP_GLASS = "relay-app-glass";
type AppGlass = "default" | "system" | "wallpaper";
function readAppGlass(): AppGlass {
  try {
    const value = localStorage.getItem(APP_GLASS);
    // 3.12.0의 '켬'은 이 PC의 실제 창 뒤가 비치는 호환 모드로 이어 간다.
    return value === "on" || value === "system" ? "system" : value === "wallpaper" ? "wallpaper" : "default";
  } catch { return "default"; }
}

export function useAppGlass() {
  const mode = useViewMode((state) => state.appGlass);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-app-glass", mode === "wallpaper");
    root.toggleAttribute("data-system-glass", mode === "system");
  }, [mode]);
  useEffect(() => { window.addEventListener("storage", followViewMode); return () => window.removeEventListener("storage", followViewMode); }, []);
}

const followDesktopGlass = (change: () => void) => { window.addEventListener("relay:desktop-glass", change); return () => window.removeEventListener("relay:desktop-glass", change); };
/** Windows가 창 뒤를 흐려 주지 않아 이 PC의 바탕화면을 대신 비추고 있는가(desktop-tauri/src/bridge.js). */
export const useDesktopGlass = () => useSyncExternalStore(followDesktopGlass, () => document.documentElement.hasAttribute("data-desktop-glass"));

/** 모바일 화면의 투명도 줄이기. 색상과 달리 모바일에서만 쓰고, 색상 기본값 복원으로 바뀌지 않는다. */
export const SOLID_KEY = "relay-solid";

const GLASS_KEY = "relay-mobile-glass";
/** 유리 표면 색상 프리셋. 기본은 자체 색상이 없는 무색 투명 유리("none")이다. */
export const GLASS_TINTS = [
  { id: "none", label: "없음", color: null },
  { id: "blue", label: "블루", color: "#3b82f6" },
  { id: "cyan", label: "시안", color: "#06b6d4" },
  { id: "rose", label: "로즈", color: "#f43f5e" },
  { id: "lilac", label: "라일락", color: "#a855f7" },
  { id: "mint", label: "민트", color: "#10b981" },
  { id: "peach", label: "피치", color: "#f59e0b" },
] as const;
export type GlassTintPreset = (typeof GLASS_TINTS)[number]["id"];
export type GlassTint = GlassTintPreset | `#${string}`;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
export const isGlassTint = (value: unknown): value is GlassTint =>
  typeof value === "string" && (GLASS_TINTS.some((item) => item.id === value) || HEX_COLOR.test(value));

export function glassTintColor(tint: GlassTint): string | null {
  if (tint === "none") return null;
  const preset = GLASS_TINTS.find((item) => item.id === tint);
  if (preset) return preset.color;
  return HEX_COLOR.test(tint) ? tint.toLowerCase() : null;
}

export function glassTintLabel(tint: GlassTint): string {
  const preset = GLASS_TINTS.find((item) => item.id === tint);
  return preset ? preset.label : tint.toUpperCase();
}

export const DEFAULT_GLASS: {
  transparency: number;
  blur: number;
  background: number;
  darkness: number;
  tint: GlassTint;
  tintStrength: number;
} = {
  transparency: 50,
  blur: 50,
  background: 50,
  darkness: 35,
  tint: "none",
  tintStrength: 35,
};
export type Glass = typeof DEFAULT_GLASS;

function readGlass(): Glass {
  try {
    const saved = JSON.parse(localStorage.getItem(GLASS_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return DEFAULT_GLASS;
    const valid = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100;
    const hasAny = valid(saved.transparency) || valid(saved.blur) || valid(saved.background) || valid(saved.darkness) || isGlassTint(saved.tint) || valid(saved.tintStrength);
    if (hasAny) {
      return {
        transparency: valid(saved.transparency) ? saved.transparency : DEFAULT_GLASS.transparency,
        blur: valid(saved.blur) ? saved.blur : DEFAULT_GLASS.blur,
        background: valid(saved.background) ? saved.background : DEFAULT_GLASS.background,
        darkness: valid(saved.darkness) ? saved.darkness : DEFAULT_GLASS.darkness,
        tint: isGlassTint(saved.tint) ? (HEX_COLOR.test(saved.tint) ? saved.tint.toLowerCase() as GlassTint : saved.tint) : DEFAULT_GLASS.tint,
        tintStrength: valid(saved.tintStrength) ? saved.tintStrength : DEFAULT_GLASS.tintStrength,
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
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { say("설정을 저장하지 못했어요. 이번 화면에만 적용됩니다."); } };

/** 설정에서 고른 보기 방식과 투명도. 화면을 바꾸는 일은 공통 진입점이 이 값을 보고 한다. */
export const useViewMode = create<{ appGlass: AppGlass; setAppGlass(value: AppGlass): void; mode: ViewMode; solid: boolean; glass: Glass; setGlass(glass: Glass): void; setMode(mode: ViewMode): void; setSolid(solid: boolean): void }>((set) => ({
  appGlass: readAppGlass(),
  setAppGlass: (appGlass) => { keep(APP_GLASS, appGlass); set({ appGlass }); },
  mode: readViewMode(), solid: readSolid(), glass: readGlass(),
  setGlass: (glass) => { keep(GLASS_KEY, JSON.stringify(glass)); set({ glass }); },
  setMode: (mode) => { keep(VIEW_KEY, mode); set({ mode }); },
  setSolid: (solid) => { keep(SOLID_KEY, solid ? "on" : "off"); set({ solid }); },
}));
/** 다른 탭에서 바꾼 것을 따라간다. */
export function followViewMode(event: StorageEvent) {
  if (event.key === APP_GLASS) useViewMode.setState({ appGlass: readAppGlass() });
  else if (event.key === VIEW_KEY) useViewMode.setState({ mode: readViewMode() });
  else if (event.key === GLASS_KEY) useViewMode.setState({ glass: readGlass() });
  else if (event.key === SOLID_KEY) useViewMode.setState({ solid: readSolid() });
}

/** 자동은 폭 760px 이하이거나, 손가락으로 쓰는 기기의 짧은 변(side)이 휴대폰만 할 때 모바일이다(가로로 돌려도 편집하던 화면이 바뀌지 않는다).
 *  짧은 변은 창이 아니라 기기 화면에서 잰다. 창 높이로 재면 태블릿에서 키보드가 뜰 때 화면이 바뀐다. */
export function shellFor(mode: ViewMode, { width, side, coarse }: { width: number; side: number; coarse: boolean }): Shell {
  if (mode !== "auto") return mode;
  return width <= MOBILE_MAX_WIDTH || (coarse && side <= PHONE_SIDE) ? "mobile" : "desktop";
}

/** Windows 앱은 창을 좁혀도 제목 표시줄을 유지한다. 사용자가 직접 고른 모바일 보기는 따른다. */
export function currentShell(mode = readViewMode()): Shell {
  if (popoutApp || (mode === "auto" && nativeDesktop())) return "desktop";
  return shellFor(mode, { width: window.innerWidth, side: Math.min(window.screen.width, window.screen.height), coarse: window.matchMedia("(pointer: coarse)").matches });
}
