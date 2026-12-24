import { create } from "zustand";
import { APPS, APP_IDS, WINDOW_IDS, DOCK_RESERVED, MAX_Z, MOBILE_DOCK_HEIGHT, MOBILE_MAX_WIDTH, type AppId, type Box } from "./app-config";
import { resetDesktopWindows } from "./desktop-shell";
import { DOCK_ORDER_KEY, readDockOrder, sameOrder, writeDockOrder } from "./dock-order";
import { takeReturn } from "./install";
import { captureFrame } from "./motion";
import { menuBarHeight } from "./pwa";
import { forgetBounds, popoutApp } from "./popout";
import { currentShell, type Shell } from "./view-mode";

export type Win = { open: boolean; minimized: boolean; maximized: boolean; x: number; y: number; w: number; h: number; z: number };
export type Windows = Record<AppId, Win>;

const STORE_KEY = "relay-desktop-v1";
/** 휴대폰에서 마지막에 보던 앱. 휴대폰 브라우저는 다른 앱을 쓰다 돌아오면 화면을 처음부터 다시 여는 일이 잦다. */
const MOBILE_APP_KEY = "relay-mobile-app";

export const isMobileWidth = (width: number) => width <= MOBILE_MAX_WIDTH;
export const reservedBottom = (mobile: boolean) => (mobile ? MOBILE_DOCK_HEIGHT : DOCK_RESERVED);

export function clampBox(box: Box, W: number, H: number, min: { w: number; h: number }): Box {
  const top = menuBarHeight();
  const w = Math.max(min.w, Math.min(box.w, Math.max(min.w, W)));
  const h = Math.max(min.h, Math.min(box.h, Math.max(min.h, H - top - DOCK_RESERVED)));
  const x = Math.min(Math.max(box.x, 0), Math.max(0, W - w));
  const y = Math.min(Math.max(box.y, top), Math.max(top, H - DOCK_RESERVED - h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function defaults(W: number, H: number): Windows {
  const make = (id: AppId, open: boolean, z: number): Win =>
    ({ ...clampBox(APPS[id].box(W, H), W, H, APPS[id].min), open, minimized: false, maximized: false, z });
  return { sessions: make("sessions", true, 1), activity: make("activity", false, 0), chat: make("chat", false, 0), messenger: make("messenger", false, 0), bots: make("bots", false, 0), inventory: make("inventory", false, 0), tasks: make("tasks", false, 0), board: make("board", false, 0), calendar: make("calendar", false, 0), office: make("office", false, 0), command: make("command", false, 0), notes: make("notes", false, 0), blueprint: make("blueprint", false, 0), files: make("files", false, 0), git: make("git", false, 0), viewer: make("viewer", false, 0), sketch: make("sketch", false, 0), calculator: make("calculator", false, 0), settings: make("settings", false, 0), youtube: make("youtube", false, 0) };
}

type Saved = Record<string, Partial<Win>>;
function loadSaved(): Saved | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { version?: number; windows?: Saved };
    if (parsed?.version !== 1 || !parsed.windows || typeof parsed.windows !== "object") return null;
    return parsed.windows;
  } catch { return null; }
}

const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

function readMobileApp(): AppId | null {
  try { return APP_IDS.find((id) => id === localStorage.getItem(MOBILE_APP_KEY)) ?? null; } catch { return null; }
}

/** 세션 주소(`/sessions/…`)를 열어 들어왔는지. 새로고침이면 주소는 보던 자리로 남아 있을 뿐이므로 아니다. */
function enteredSession(): boolean {
  if (!/^\/sessions\/[^/]+$/.test(location.pathname)) return false;
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return entry?.type !== "reload";
}

/** 마지막에 보던 배치. 닫거나 최소화해 둔 창은 그대로 둔다. */
function restore(W: number, H: number, mobile: boolean): Windows {
  const base = defaults(W, H);
  // 모바일은 창 배치가 없다. 세션 창 위에 마지막에 보던 앱을 연다. 처음 여는 화면도 세션 창이 열려 있다(defaults).
  if (mobile) {
    const last = enteredSession() ? null : readMobileApp();
    return last ? { ...base, [last]: { ...base[last], open: true, z: 2 } } : base;
  }
  const saved = loadSaved();
  if (!saved) return base;
  const windows = { ...base };
  for (const id of APP_IDS) {
    const entry = saved[id];
    const fallback = base[id];
    if (!entry || typeof entry !== "object") continue;
    const box = clampBox({ x: num(entry.x, fallback.x), y: num(entry.y, fallback.y), w: num(entry.w, fallback.w), h: num(entry.h, fallback.h) }, W, H, APPS[id].min);
    const open = bool(entry.open, false);
    // 최대화는 사용자가 직접 켠 상태일 때만 복원한다(닫힌 창은 항상 보통 크기로 돌아온다).
    windows[id] = { ...box, open, minimized: open && bool(entry.minimized, false), maximized: open && bool(entry.maximized, false), z: open ? num(entry.z, 0) : 0 };
  }
  // 세션 주소로 들어왔으면 그 세션이 보이게 세션 창을 맨 앞에 연다.
  if (enteredSession()) windows.sessions = { ...windows.sessions, open: true, minimized: false, z: Infinity };
  // 겹친 순서는 마지막에 보던 대로 두고 1부터 다시 매긴다.
  APP_IDS.filter((id) => windows[id].open).sort((a, b) => windows[a].z - windows[b].z).forEach((id, index) => { windows[id] = { ...windows[id], z: index + 1 }; });
  return windows;
}

const topmost = (windows: Windows, busy: Record<string, Partial<Record<AppId, boolean>>>, skip?: AppId): AppId | null => {
  const visible = WINDOW_IDS.filter((id) => id !== skip && !busy.closing[id] && !busy.minimizing[id] && windows[id].open && !windows[id].minimized);
  return visible.length ? visible.reduce((best, id) => (windows[id].z > windows[best].z ? id : best)) : null;
};

/** 종료·최소화 애니메이션이 끝날 때까지만 켜지는 과도 상태(§1, §3-A2·A3). */
export type Transient = Partial<Record<AppId, boolean>>;

interface DesktopState {
  windows: Windows;
  focused: AppId | null;
  nextZ: number;
  mobile: boolean;
  /** 지금 그리는 화면. 모바일 화면(src/web/mobile)에서 open은 「불러 둔 앱」, focused는 「보고 있는 앱」이고 창 배치는 읽지도 쓰지도 않는다. */
  shell: Shell;
  closing: Transient;
  minimizing: Transient;
  /** Dock 아이콘 순서. 모바일 탭바도 같은 순서를 쓴다. */
  dockOrder: AppId[];
  open: (id: AppId) => void;
  close: (id: AppId) => void;
  finalizeClose: (id: AppId) => void;
  focus: (id: AppId) => void;
  minimize: (id: AppId) => void;
  finalizeMinimize: (id: AppId) => void;
  toggleMaximize: (id: AppId) => void;
  move: (id: AppId, x: number, y: number) => void;
  resize: (id: AppId, w: number, h: number, x?: number, y?: number) => void;
  resetLayout: () => void;
  setMobile: (mobile: boolean) => void;
  setShell: (shell: Shell) => void;
  clampAll: (W: number, H: number) => void;
  setDockOrder: (order: AppId[]) => void;
}

const without = (map: Transient, id: AppId): Transient => {
  if (!map[id]) return map;
  const next = { ...map }; delete next[id]; return next;
};

function raise(state: DesktopState, id: AppId, patch: Partial<Win> = {}) {
  let nextZ = state.nextZ;
  let windows: Windows = { ...state.windows, [id]: { ...state.windows[id], open: true, minimized: false, ...patch, z: nextZ } };
  nextZ += 1;
  if (nextZ > MAX_Z) {
    const order = WINDOW_IDS.filter((app) => windows[app].open).sort((a, b) => windows[a].z - windows[b].z);
    windows = { ...windows };
    order.forEach((app, index) => { windows[app] = { ...windows[app], z: index + 1 }; });
    nextZ = order.length + 1;
  }
  // 닫는 중·줄이는 중에 다시 열면 과도 상태를 걷어 낸다(§4-3).
  return { windows, nextZ, focused: id, closing: without(state.closing, id), minimizing: without(state.minimizing, id) };
}

/** 일반 진입은 홈, 세션 링크는 해당 세션, 새로고침과 되돌아온 화면(뒤로 가기·설치 안내)은 보던 앱에서 시작한다. */
function firstMobileApp(): AppId | null {
  const returned = takeReturn();
  if (enteredSession()) return "sessions";
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (!returned && entry?.type !== "reload" && entry?.type !== "back_forward") return null;
  if (history.state?.relay === 1 && history.state.app === null) return null;
  return readMobileApp();
}
/** 채팅은 홈이나 다른 앱에서도 답을 받도록 불러 둔다. */
function mobileWindows(app: AppId | null): Windows {
  const windows = defaults(window.innerWidth, window.innerHeight);
  for (const id of APP_IDS) windows[id] = { ...windows[id], open: id === app || id === "chat", z: id === app ? 2 : id === "chat" ? 1 : 0 };
  return windows;
}

function initialState() {
  const W = window.innerWidth, H = window.innerHeight;
  const shell = currentShell();
  if (shell === "mobile") {
    const app = firstMobileApp();
    return { windows: mobileWindows(app), focused: app, nextZ: 3, mobile: true, shell, closing: {} as Transient, minimizing: {} as Transient, dockOrder: readDockOrder() };
  }
  // 별도 창은 그 앱 하나만 창 전체에 그린다. 바탕화면 배치는 읽지도 쓰지도 않고, 좁아져도 모바일 셸로 바꾸지 않는다(앱 안 레이아웃이 폭을 따른다).
  if (popoutApp) {
    const windows = defaults(W, H);
    for (const id of WINDOW_IDS) windows[id] = { ...windows[id], open: id === popoutApp, z: id === popoutApp ? 1 : 0 };
    return { windows, focused: popoutApp as AppId | null, nextZ: 2, mobile: false, shell, closing: {} as Transient, minimizing: {} as Transient, dockOrder: readDockOrder() };
  }
  const mobile = isMobileWidth(W);
  const windows = restore(W, H, mobile);
  const nextZ = Math.max(0, ...APP_IDS.map((id) => windows[id].z)) + 1;
  return { windows, focused: topmost(windows, { closing: {}, minimizing: {} }), nextZ, mobile, shell, closing: {} as Transient, minimizing: {} as Transient, dockOrder: readDockOrder() };
}

/** 닫기 전에 물어볼 창. guard가 true를 돌려주면 지금은 닫지 않고, 사용자가 동의하면 guard가 proceed를 불러 닫는다. */
const closeGuards = new Map<AppId, (proceed: () => void) => boolean>();
export function guardClose(id: AppId, guard: (proceed: () => void) => boolean) {
  closeGuards.set(id, guard);
  return () => { if (closeGuards.get(id) === guard) closeGuards.delete(id); };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

export const useDesktop = create<DesktopState>((set, get) => ({
  ...initialState(),
  open: (id) => set((state) => raise(state, id)),
  focus: (id) => set((state) => (state.focused === id && state.windows[id].open && !state.windows[id].minimized ? state : raise(state, id))),
  // 닫기·최소화는 과도 상태만 켜고, 종료 트윈이 끝나면 컴포넌트가 finalize*를 부른다(§3-A2·A3).
  close: (id) => {
    const closeNow = () => {
      // 앱 창은 운영체제 창이다. 안의 것만 닫으면 빈 창이 남는다.
      if (popoutApp === id) {
        if ("relayPreview" in window) window.dispatchEvent(new Event("relay:preview-closed"));
        else window.close();
        return;
      }
      // 모바일 화면에는 닫을 창이 없다. 보던 앱을 닫으면 바로 앞에 보던 앱으로 돌아간다.
      if (get().shell === "mobile") {
        set((state) => { const back = topmost(state.windows, { closing: {}, minimizing: {} }, id) ?? "chat"; return state.focused === id ? raise(state, back) : state; });
        return;
      }
      set((state) => (state.closing[id] || !state.windows[id].open ? state : {
        closing: { ...state.closing, [id]: true },
        focused: topmost(state.windows, { closing: state.closing, minimizing: state.minimizing }, id),
      }));
    };
    if (!closeGuards.get(id)?.(closeNow)) closeNow();
  },
  finalizeClose: (id) => set((state) => {
    if (!state.closing[id]) return state;
    const windows: Windows = { ...state.windows, [id]: { ...state.windows[id], open: false, minimized: false, z: 0 } };
    const closing = without(state.closing, id);
    return { windows, closing, focused: topmost(windows, { closing, minimizing: state.minimizing }) };
  }),
  minimize: (id) => set((state) => {
    const win = state.windows[id];
    if (!win.open || win.minimized || state.minimizing[id] || state.closing[id]) return state;
    return {
      minimizing: { ...state.minimizing, [id]: true },
      focused: topmost(state.windows, { closing: state.closing, minimizing: state.minimizing }, id),
    };
  }),
  finalizeMinimize: (id) => set((state) => {
    if (!state.minimizing[id]) return state;
    const windows: Windows = { ...state.windows, [id]: { ...state.windows[id], minimized: true } };
    const minimizing = without(state.minimizing, id);
    return { windows, minimizing, focused: topmost(windows, { closing: state.closing, minimizing }) };
  }),
  toggleMaximize: (id) => { captureFrame(id); set((state) => raise(state, id, { maximized: !state.windows[id].maximized })); },
  move: (id, x, y) => set((state) => ({ windows: { ...state.windows, [id]: { ...state.windows[id], x: Math.round(x), y: Math.round(y) } } })),
  resize: (id, w, h, x, y) => set((state) => ({ windows: { ...state.windows, [id]: {
    ...state.windows[id], w: Math.round(w), h: Math.round(h),
    ...(x === undefined ? {} : { x: Math.round(x) }), ...(y === undefined ? {} : { y: Math.round(y) }) } } })),
  resetLayout: () => {
    forgetBounds();
    resetDesktopWindows();
    try { localStorage.removeItem(STORE_KEY); } catch { /* 저장소가 없어도 기본 배치는 적용된다. */ }
    // 앱 창에는 되돌릴 배치가 없다. 바탕화면 창이 위에서 지운 것을 알아채 스스로 되돌린다(아래 storage).
    if (popoutApp) return;
    if (get().shell === "mobile") return;
    set({ windows: defaults(window.innerWidth, window.innerHeight), focused: "sessions", nextZ: 3, mobile: get().mobile, closing: {}, minimizing: {} });
  },
  setMobile: (mobile) => set((state) => (state.mobile === mobile || state.shell === "mobile" ? state : { mobile })),
  // 데스크톱 배치는 떠나기 전에 저장하고, 돌아올 때 저장된 대로 되살린다.
  setShell: (shell) => {
    const state = get();
    if (state.shell === shell) return;
    if (shell === "mobile") {
      if (saveTimer !== undefined) saveLayout();
      const app = (state.focused === "sketch" ? topmost(state.windows, { closing: state.closing, minimizing: state.minimizing }, "sketch") : state.focused) ?? readMobileApp() ?? "chat";
      set({ shell, mobile: true, windows: mobileWindows(app), focused: app, nextZ: 3, closing: {}, minimizing: {} });
      return;
    }
    const W = window.innerWidth, H = window.innerHeight, mobile = isMobileWidth(W), app = state.focused;
    const windows = restore(W, H, mobile);
    const nextZ = Math.max(0, ...APP_IDS.map((id) => windows[id].z)) + 1;
    set({ shell, mobile, windows, nextZ, focused: topmost(windows, { closing: {}, minimizing: {} }), closing: {}, minimizing: {} });
    // 모바일에서 보던 앱은 데스크톱에서도 맨 앞에 보인다.
    if (app) get().open(app);
  },
  clampAll: (W, H) => set((state) => {
    if (state.mobile) return state;
    const windows = { ...state.windows };
    for (const id of WINDOW_IDS) windows[id] = { ...windows[id], ...clampBox(windows[id], W, H, APPS[id].min) };
    return { windows };
  }),
  setDockOrder: (dockOrder) => set((state) => {
    if (sameOrder(state.dockOrder, dockOrder)) return state;
    writeDockOrder(dockOrder);
    return { dockOrder };
  }),
}));

function saveLayout() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const state = useDesktop.getState();
  const windows: Saved = {};
  for (const id of APP_IDS) {
    const { open, minimized, maximized, x, y, w, h, z } = state.windows[id];
    // 종료·최소화 트윈 중인 창은 최종 상태로 저장한다.
    windows[id] = { open: open && !state.closing[id], minimized: minimized || Boolean(state.minimizing[id]), maximized, x, y, w, h, z };
  }
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, windows })); } catch { /* 저장 실패는 화면 동작에 영향이 없다. */ }
}
useDesktop.subscribe((state, previous) => {
  if (popoutApp) return;
  if (state.mobile) {
    if (state.focused === previous.focused) return;
    try { if (state.focused && state.focused !== "sketch") localStorage.setItem(MOBILE_APP_KEY, state.focused); else if (state.shell === "mobile") localStorage.removeItem(MOBILE_APP_KEY); } catch { /* 기억하지 못하면 세션 창으로 시작한다. */ }
    return;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveLayout, 200);
});
// 앱 창(설정)에서 창 배치를 초기화하면 바탕화면도 기본 배치로 돌아간다.
window.addEventListener("storage", (event) => {
  if (!popoutApp && event.key === STORE_KEY && event.newValue === null) useDesktop.getState().resetLayout();
  if (event.key === DOCK_ORDER_KEY) useDesktop.getState().setDockOrder(readDockOrder());
});
// 창을 닫자마자 새로고침해도 닫은 채로 남는다.
window.addEventListener("pagehide", () => { if (saveTimer !== undefined) saveLayout(); });
