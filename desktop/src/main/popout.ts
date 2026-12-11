import type { BrowserWindowConstructorOptions, Rectangle, Size } from "electron";

/** 화면이 바탕화면 밖 별도 창으로 여는 앱. 주소는 같은 서버의 `/?window=<앱>`이다.
 *  어떤 앱을 별도 창으로 띄울지는 화면(src/web/lib/popout.ts)이 정한다. 화면은 서버와 함께 새로워지지만 이 앱은 다시 설치해야 새로워지므로,
 *  여기에 앱 목록을 두면 나중에 생긴 앱이 옛 앱에서 브라우저로 열린다. */
export type PopoutApp = string;
const POPOUT_APP = /^[a-z][a-z0-9-]{0,31}$/;
export const isPopoutApp = (value: unknown): value is PopoutApp => typeof value === "string" && POPOUT_APP.test(value);
/** 창을 막 만들어 화면이 제목을 알려 주기 전까지 쓰는 이름. */
const TITLES: Record<PopoutApp, string | undefined> = { notes: "메모", chat: "채팅" };
/** 별도 창의 창 조작 버튼 높이. 화면의 창 상단바(52px, 맨 아래 1px은 경계선)에서 경계선만 빼 버튼이 막대 오른쪽 끝에 들어가고 선은 끝까지 이어진다. */
export const POPOUT_TITLEBAR_HEIGHT = 51;
const MIN_SIZE = { width: 420, height: 320 };
const DEFAULT_SIZE = { width: 1000, height: 720 };
/** 완전히 비치는 색. 유리 창에서는 운영체제가 그리는 뒤 배경이 이 너머로 보인다. */
export const CLEAR = "#00000000";

/** 창 뒤의 실제 배경을 흐려 비추는 재질(acrylic)을 쓸 수 있는지. Windows 11 22H2(빌드 22621)부터다. */
export function supportsGlass(platform: string, release: string): boolean {
  const [major = 0, , build = 0] = release.split(".").map(Number);
  return platform === "win32" && major >= 10 && build >= 22621;
}

/** url이 base 서버의 별도 창 주소면 그 앱. 다른 서버·다른 경로·값이 여럿이면 null이다. */
export function popoutAppOf(url: string, base: string): PopoutApp | null {
  try {
    const target = new URL(url);
    if (target.origin !== new URL(base).origin || target.pathname !== "/") return null;
    const values = target.searchParams.getAll("window");
    return values.length === 1 && isPopoutApp(values[0]) ? values[0] : null;
  } catch { return null; }
}

export const popoutUrl = (app: PopoutApp, base: string) => `${base}/?window=${app}`;

/** 작업 표시줄에서 Relay 본 창과 따로 묶이도록 앱마다 다른 Windows 앱 ID를 쓴다(그래서 앱 아이콘과 이름으로 따로 보인다). */
export const popoutAppId = (app: PopoutApp) => `dev.relay.desktop.${app}`;

/** 별도 창 모양. 본 창처럼 제목 표시줄을 숨기고, 화면의 상단바가 제목 표시줄을 대신한다(색은 화면이 알려 준다).
 *  icon은 그 앱의 아이콘을 받기 전에 쓸 아이콘(작업 표시줄·Alt+Tab에 보인다)이다. glass면 창 바탕과 창 조작 버튼 자리를 비워 뒤 배경이 흐리게 비친다. */
export function popoutOptions(app: PopoutApp, icon: string, preload: string, glass = false, min: Partial<Size> = {}): BrowserWindowConstructorOptions {
  return {
    ...(glass ? { backgroundMaterial: "acrylic" as const } : {}),
    title: TITLES[app] ?? "Relay", icon, minWidth: min.width ?? MIN_SIZE.width, minHeight: min.height ?? MIN_SIZE.height, backgroundColor: glass ? CLEAR : "#111318", autoHideMenuBar: true, show: true,
    titleBarStyle: "hidden", titleBarOverlay: { color: glass ? CLEAR : "#1e1e20", symbolColor: "#f5f5f7", height: POPOUT_TITLEBAR_HEIGHT },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload },
  };
}

/** 창을 둔 자리. maximized면 최대화해 두었고, 나머지는 되돌렸을 때의 자리다. */
export type Place = Rectangle & { maximized?: boolean };
/** 화면이 window.open에 넘긴 자리·크기·가장 작은 크기 */
export interface PopoutHint { bounds: Partial<Rectangle>; min: Partial<Size> }

/** `popup,width=1000,height=720,left=40,top=20,minWidth=480,minHeight=360`을 읽는다. */
export function popoutHint(features: string): PopoutHint {
  const values = new Map(features.split(",").map((part) => { const [name = "", value = ""] = part.split("="); return [name.trim().toLowerCase(), value.trim()] as const; }));
  const read = (name: string, low: number, high: number) => {
    const value = values.get(name);
    return value && Number.isFinite(Number(value)) ? Math.round(Math.min(high, Math.max(low, Number(value)))) : undefined;
  };
  const pick = <T extends Record<string, number | undefined>>(source: T) => Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: number };
  return {
    bounds: pick({ x: read("left", -32_000, 32_000), y: read("top", -32_000, 32_000), width: read("width", 200, 8000), height: read("height", 150, 8000) }),
    min: pick({ width: read("minwidth", 200, 1600), height: read("minheight", 150, 1200) }),
  };
}

/** 앱 창을 열 자리: 마지막에 둔 자리 → 화면이 넘긴 자리 → near(마우스가 있는 모니터) 가운데. 다른 앱 창(taken)과 똑같이 포개지면 조금 비껴 놓는다. */
export function popoutBounds({ saved, hint, areas, near, taken = [] }: { saved?: Rectangle; hint?: PopoutHint; areas: Rectangle[]; near: Rectangle; taken?: Rectangle[] }): Rectangle {
  const wanted: Partial<Rectangle> = saved ?? hint?.bounds ?? {};
  const width = Math.min(wanted.width ?? DEFAULT_SIZE.width, near.width), height = Math.min(wanted.height ?? DEFAULT_SIZE.height, near.height);
  const bounds = {
    x: wanted.x ?? Math.round(near.x + (near.width - width) / 2), y: wanted.y ?? Math.round(near.y + (near.height - height) / 2),
    width: wanted.width ?? width, height: wanted.height ?? height,
  };
  const place = visibleBounds(bounds, areas, near) ?? bounds;
  for (let step = 0; step < taken.length && taken.some((other) => other.x === place.x && other.y === place.y); step++) { place.x += 28; place.y += 28; }
  return { x: place.x, y: place.y, width: place.width, height: place.height };
}

/** 마지막에 둔 모니터가 빠졌으면 창이 화면 밖에 뜨므로, 어느 작업 영역과도 충분히 겹치지 않으면 fallback 영역 가운데로 옮긴다. 옮길 필요가 없으면 null. */
export function visibleBounds(bounds: Rectangle, areas: Rectangle[], fallback: Rectangle): Rectangle | null {
  const overlap = (area: Rectangle) => {
    const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const height = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    return width >= 120 && height >= 48;
  };
  // 제목 표시줄(위쪽)이 보여야 창을 잡아 옮길 수 있다.
  const titlebar = { ...bounds, height: Math.min(bounds.height, POPOUT_TITLEBAR_HEIGHT) };
  if (areas.some((area) => overlap(area) && titlebar.y >= area.y - 8 && titlebar.y < area.y + area.height - 24)) return null;
  const width = Math.min(Math.max(bounds.width, MIN_SIZE.width), fallback.width);
  const height = Math.min(Math.max(bounds.height, MIN_SIZE.height), fallback.height);
  return { x: Math.round(fallback.x + (fallback.width - width) / 2), y: Math.round(fallback.y + (fallback.height - height) / 2), width, height };
}
