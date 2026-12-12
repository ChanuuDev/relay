import { create } from "zustand";
import { applyFontSize, readFontSize, type FontSize } from "./font-size";
import { applyPalette, DEFAULT_PALETTE, readPalette, type Palette } from "./palette";
import { popoutApp, POPOUT_PARAM } from "./popout";
import { applyTheme, readTheme, type Theme } from "./theme";
import { readWallpaper, writeWallpaper, type WallpaperChoice } from "./wallpaper";

export type DetailTab = "overview" | "history" | "connections";
export type CustomImage = { id: string; url: string; name: string };
export type FilterDraft = { q: string; provider: string; agent: string; cwd: string; status: string; pinned: string; limit: string };
/** The filters the advanced row holds; any of them set means the row opens with the page. */
export const ADVANCED_KEYS = ["agent", "cwd", "status", "pinned"] as const;

/** 세션 목록의 주소. 앱 창의 주소에 붙는 `window=<앱>`은 목록의 조건이 아니므로 뺀다(그대로 조회하면 서버가 모르는 조건이라고 거절한다). */
export function listLocation() {
  if (location.pathname === "/") {
    if (!popoutApp) return location.pathname + location.search;
    const query = new URLSearchParams(location.search);
    query.delete(POPOUT_PARAM);
    return query.size ? `/?${query}` : "/";
  }
  const back = new URLSearchParams(location.search).get("back");
  return back === "/" || back?.startsWith("/?") ? back : "/";
}

export function readDraft(): FilterDraft {
  const query = new URL(listLocation(), location.origin).searchParams;
  return { q: query.get("q") ?? "", provider: query.get("provider") ?? "",
    agent: query.get("agent") ?? "", cwd: query.get("cwd") ?? "", status: query.get("status") ?? "", pinned: query.get("pinned") ?? "",
    limit: query.get("limit") ?? "50" };
}
export const advancedOpen = (draft: FilterDraft) => ADVANCED_KEYS.some((key) => Boolean(draft[key]));

interface UIState {
  location: string;
  draft: FilterDraft;
  advanced: boolean;
  tab: DetailTab;
  shell: "powershell" | "bash";
  theme: Theme;
  palette: Palette;
  fontSize: FontSize;
  wallpaper: WallpaperChoice;
  /** 내 사진 목록. url은 object URL이며, 브라우저 저장소에서 읽어 오기 전에는 비어 있다. */
  customImages: CustomImage[];
  setDraft: (patch: Partial<FilterDraft>) => void;
  setAdvanced: (open: boolean) => void;
  setTab: (tab: DetailTab) => void;
  setShell: (shell: "powershell" | "bash") => void;
  setTheme: (theme: Theme) => void;
  /** 주색·강조색 가운데 준 것만 바꾼다. 인자가 없으면 두 색을 기본값으로 되돌린다. */
  setPalette: (patch?: Partial<Palette>) => void;
  setFontSize: (fontSize: FontSize) => void;
  setWallpaper: (choice: WallpaperChoice) => void;
  setCustomImages: (images: CustomImage[]) => void;
  addCustomImage: (image: CustomImage) => void;
  removeCustomImage: (id: string) => void;
  syncLocation: () => void;
}

export const useUI = create<UIState>((set) => ({
  location: location.pathname + location.search,
  draft: readDraft(), advanced: advancedOpen(readDraft()), tab: "overview",
  shell: navigator.platform.startsWith("Win") ? "powershell" : "bash",
  theme: readTheme(), palette: readPalette(), fontSize: readFontSize(),
  wallpaper: readWallpaper(), customImages: [],
  setDraft: (patch) => set((state) => ({ draft: { ...state.draft, ...patch } })),
  setAdvanced: (advanced) => set({ advanced }), setTab: (tab) => set({ tab }), setShell: (shell) => set({ shell }),
  setTheme: (theme) => { applyTheme(theme); set({ theme }); },
  setPalette: (patch) => set((state) => { const palette = patch ? { ...state.palette, ...patch } : DEFAULT_PALETTE; applyPalette(palette); return { palette }; }),
  setFontSize: (fontSize) => { applyFontSize(fontSize); set({ fontSize }); },
  setWallpaper: (wallpaper) => { writeWallpaper(wallpaper); set({ wallpaper }); },
  setCustomImages: (images) => set((state) => {
    for (const old of state.customImages) if (!images.some((image) => image.url === old.url)) URL.revokeObjectURL(old.url);
    return { customImages: images };
  }),
  addCustomImage: (image) => set((state) => ({ customImages: [...state.customImages, image] })),
  removeCustomImage: (id) => set((state) => {
    const gone = state.customImages.find((image) => image.id === id);
    if (gone) URL.revokeObjectURL(gone.url);
    return { customImages: state.customImages.filter((image) => image.id !== id) };
  }),
  // 세션이 바뀌어도 탭은 그대로 둔다. 목록에서 다른 세션을 골라도 보던 탭(기록 이력·세션 연결)이 유지된다.
  syncLocation: () => set({ location: location.pathname + location.search, draft: readDraft() }),
}));

/** 이 화면의 주소를 바꾼다. 앱 창이면 어느 앱의 창인지를 주소에 남겨, 새로 고쳐도 그 앱이 뜨게 한다. */
export function navigate(href: string) {
  if (popoutApp) {
    const url = new URL(href, location.origin);
    url.searchParams.set(POPOUT_PARAM, popoutApp);
    href = url.pathname + url.search + url.hash;
  }
  // 모바일 화면에서 패널을 열고 고른 것이면, 패널이 쓰던 임시 자리를 목적지로 바꾼다(mobile/nav.ts).
  if ((history.state as { panel?: string } | null)?.panel) history.replaceState(history.state, "", href);
  else history.pushState({}, "", href);
  useUI.getState().syncLocation();
}

export function sessionUrl(id: string) {
  return `/sessions/${encodeURIComponent(id)}?${new URLSearchParams({ back: listLocation() })}`;
}

export function pageTo(key: string, offset: number) {
  const url = new URL(location.href);
  url.searchParams.set(key, String(offset));
  navigate(url.pathname + url.search);
}
