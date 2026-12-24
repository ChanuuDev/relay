export type LauncherId = "sessions" | "activity" | "office" | "command" | "notes" | "blueprint" | "chat" | "messenger" | "bots" | "inventory" | "tasks" | "board" | "calendar" | "files" | "viewer" | "calculator" | "settings" | "youtube";

export type AppId = LauncherId | "sketch" | "git";

/** 만드는 중인 Git 앱. 이 브라우저에서 켠 때만 보인다(localStorage "relay-try-git" = "1"). 첫 출시 때 이 값과 쓰는 곳을 지운다. */
export const TRY_GIT = (() => { try { return localStorage.getItem("relay-try-git") === "1"; } catch { return false; } })();

export const MENU_BAR_HEIGHT = 28;
/** 창이 비워 두는 화면 아래 높이. Dock 아래 여백 12 + 막대 안쪽 여백 7 + 가장 커진 아이콘 80 = 99에 5px를 더해, 커진 아이콘이 창을 덮지 않는다. */
export const DOCK_RESERVED = 104;
export const MOBILE_DOCK_HEIGHT = 64;
export const MOBILE_MAX_WIDTH = 760;
export const CORNER_SIZE = 12;
export const EDGE_SIZE = 6;
export const MAX_Z = 50;

export type Box = { x: number; y: number; w: number; h: number };
export type AppDef = { id: AppId; title: string; min: { w: number; h: number }; box: (W: number, H: number) => Box };

export const APP_IDS: AppId[] = ["sessions", "activity", "office", "command", "notes", "blueprint", "chat", "messenger", "bots", "inventory", "tasks", "board", "calendar", "files", ...(TRY_GIT ? ["git" as const] : []), "viewer", "calculator", "settings", "youtube"];

/** 스케치는 열어 둔 동안에만 Dock과 창 목록에 나타난다. */
export const WINDOW_IDS: AppId[] = [...APP_IDS, "sketch"];

const free = (H: number) => H - MENU_BAR_HEIGHT - DOCK_RESERVED;

export const APPS: Record<AppId, AppDef> = {
  sessions: { id: "sessions", title: "세션", min: { w: 640, h: 440 },
    box: (W, H) => ({ x: 40, y: 44, w: Math.min(1000, W - 80), h: Math.min(720, free(H) - 24) }) },
  activity: { id: "activity", title: "잔디", min: { w: 560, h: 400 },
    box: (W, H) => { const w = Math.min(1000, W - 80); return { x: Math.round((W - w) / 2), y: 80, w, h: Math.min(600, free(H) - 40) }; } },
  office: { id: "office", title: "사무실", min: { w: 560, h: 380 },
    box: (W, H) => { const w = Math.min(1180, W - 80); return { x: Math.round((W - w) / 2), y: 56, w, h: Math.min(Math.round(w * 0.62) + 40, free(H) - 24) }; } },
  command: { id: "command", title: "명령", min: { w: 480, h: 240 },
    box: (W) => ({ x: Math.round((W - 720) / 2), y: 180, w: 720, h: 360 }) },
  notes: { id: "notes", title: "메모", min: { w: 480, h: 360 },
    box: (W, H) => { const w = Math.min(920, W - 80); return { x: Math.round((W - w) / 2), y: 72, w, h: Math.min(620, free(H) - 32) }; } },
  blueprint: { id: "blueprint", title: "블루프린트", min: { w: 720, h: 460 },
    box: (W, H) => { const w = Math.min(1240, W - 60); return { x: Math.round((W - w) / 2), y: 48, w, h: Math.min(760, free(H) - 16) }; } },
  chat: { id: "chat", title: "채팅", min: { w: 520, h: 420 },
    box: (W, H) => { const w = Math.min(1080, W - 80); return { x: Math.round((W - w) / 2), y: 56, w, h: Math.min(740, free(H) - 20) }; } },
  messenger: { id: "messenger", title: "Messenger", min: { w: 560, h: 440 },
    box: (W, H) => { const w = Math.min(1120, W - 80); return { x: Math.round((W - w) / 2) + 16, y: 60, w, h: Math.min(760, free(H) - 20) }; } },
  bots: { id: "bots", title: "Bots", min: { w: 560, h: 440 },
    box: (W, H) => { const w = Math.min(1360, W - 80); return { x: Math.round((W - w) / 2), y: 48, w, h: Math.min(920, free(H) - 20) }; } },
  inventory: { id: "inventory", title: "Inventory", min: { w: 480, h: 420 },
    box: (W, H) => { const w = Math.min(1140, W - 80); return { x: Math.round((W - w) / 2), y: 60, w, h: Math.min(800, free(H) - 36) }; } },
  tasks: { id: "tasks", title: "Tasks", min: { w: 560, h: 400 },
    box: (W, H) => { const w = Math.min(1000, W - 80); return { x: Math.round((W - w) / 2), y: 64, w, h: Math.min(660, free(H) - 24) }; } },
  board: { id: "board", title: "업무", min: { w: 680, h: 440 },
    box: (W, H) => { const w = Math.min(1220, W - 60); return { x: Math.round((W - w) / 2), y: 52, w, h: Math.min(720, free(H) - 20) }; } },
  calendar: { id: "calendar", title: "캘린더", min: { w: 640, h: 480 },
    box: (W, H) => { const w = Math.min(1120, W - 80); return { x: Math.round((W - w) / 2), y: 60, w, h: Math.min(740, free(H) - 20) }; } },
  files: { id: "files", title: "파일 탐색기", min: { w: 520, h: 360 },
    box: (W, H) => { const w = Math.min(1040, W - 80); return { x: Math.round((W - w) / 2), y: 64, w, h: Math.min(660, free(H) - 24) }; } },
  git: { id: "git", title: "Git", min: { w: 760, h: 480 },
    box: (W, H) => { const w = Math.min(1240, W - 60); return { x: Math.round((W - w) / 2), y: 52, w, h: Math.min(780, free(H) - 16) }; } },
  viewer: { id: "viewer", title: "뷰어", min: { w: 420, h: 320 },
    box: (W, H) => { const w = Math.min(960, W - 120); return { x: Math.round((W - w) / 2) + 24, y: 88, w, h: Math.min(680, free(H) - 40) }; } },
  sketch: { id: "sketch", title: "스케치", min: { w: 410, h: 340 },
    box: (W, H) => { const w = Math.min(1020, W - 96); return { x: Math.round((W - w) / 2) + 32, y: 64, w, h: Math.min(800, free(H) - 40) }; } },
  calculator: { id: "calculator", title: "계산기", min: { w: 300, h: 460 },
    box: (W, H) => { const w = Math.min(640, W - 80); return { x: Math.round((W - w) / 2), y: 96, w, h: Math.min(540, free(H) - 40) }; } },
  settings: { id: "settings", title: "설정", min: { w: 480, h: 400 },
    box: (W, H) => ({ x: Math.round((W - 560) / 2), y: 120, w: 560, h: Math.min(600, free(H)) }) },
  youtube: { id: "youtube", title: "YouTube", min: { w: 480, h: 360 },
    box: (W, H) => { const w = Math.min(960, W - 80); return { x: Math.round((W - w) / 2), y: 84, w, h: Math.min(640, free(H) - 40) }; } },
};

/** 아이콘 그림을 바꾸면 판 번호를 올린다. 아이콘은 하루 동안 브라우저 캐시에 남으므로 주소가 달라야 바로 바뀐다(서버는 query를 보지 않는다). */
export const appIcon = (id: AppId) => `/icons/${id}.png?v=4`;
