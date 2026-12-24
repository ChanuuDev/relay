import { APPS, DOCK_RESERVED, MENU_BAR_HEIGHT, TRY_GIT, type AppId } from "./app-config";

/** 바탕화면 밖 별도 창으로 띄울 수 있는 앱. 주소 `/?window=<앱>`으로 열면 그 앱 하나만 창 전체에 그린다.
 *  별도 창은 운영체제 창이라 다른 모니터로 옮길 수 있고, 내용은 같은 Relay 저장소를 읽고 쓴다. */
export const POPOUT_APPS = ["sessions", "activity", "office", "notes", "blueprint", "chat", "messenger", "bots", "inventory", "tasks", "board", "calendar", "files", "viewer", "calculator", "settings"] as const satisfies readonly AppId[];
const ALL = [...POPOUT_APPS, "sketch", "git"] as const;
export type PopoutApp = (typeof ALL)[number];
export const POPOUT_WINDOWS: readonly PopoutApp[] = ALL.filter((app) => app !== "git" || TRY_GIT);
export const canPopOut = (app: AppId): app is PopoutApp => (POPOUT_APPS as readonly AppId[]).includes(app);

export const POPOUT_PARAM = "window";
/** 열어 둔 창의 자리와 크기를 기억한다(다음에 같은 모니터·같은 자리에 연다). */
const BOUNDS_KEY = (app: PopoutApp) => `relay-popout-${app}-v1`;
/** 처음 여는 크기. 바탕화면 안에서 처음 열 때와 같다(그때 메뉴바와 Dock에 비워 두는 높이는 여기서 필요 없다). */
function firstSize(app: PopoutApp) {
  const { min, box } = APPS[app];
  const { w, h } = box(screen.availWidth, screen.availHeight + MENU_BAR_HEIGHT + DOCK_RESERVED);
  return { width: Math.max(min.w, w), height: Math.max(min.h, h) };
}

/** Windows 앱에 알려 주는 앱 하나. 앱은 이 크기로 창을 열고 되돌린다(desktop-tauri/src/dock/layout.rs). */
export function popoutInfo(app: PopoutApp) {
  const { title, min } = APPS[app];
  return { id: app, title, ...firstSize(app), minWidth: min.w, minHeight: min.h };
}

export function popoutOf(search: string): PopoutApp | null {
  const params = new URLSearchParams(search);
  const value = params.getAll(POPOUT_PARAM);
  return value.length === 1 ? POPOUT_WINDOWS.find((app) => app === value[0]) ?? null : null;
}
/** 이 화면이 별도 창이면 그 앱, 바탕화면이면 null. 불러올 때 한 번 정하고 바뀌지 않는다. */
export const popoutApp: PopoutApp | null = popoutOf(location.search);
export const popoutPath = (app: PopoutApp) => `/?${POPOUT_PARAM}=${app}`;
/** 별도 창의 이름. 같은 이름의 창이 떠 있으면 브라우저가 그 창을 다시 쓴다. */
const popoutName = (app: PopoutApp) => `relay-${app}`;

type Bounds = { left: number; top: number; width: number; height: number };

function readBounds(app: PopoutApp): Bounds | null {
  try {
    const value = JSON.parse(localStorage.getItem(BOUNDS_KEY(app)) ?? "null") as Partial<Record<keyof Bounds, unknown>> | null;
    if (!value) return null;
    const [left, top, width, height] = [value.left, value.top, value.width, value.height];
    if (![left, top, width, height].every((part) => typeof part === "number" && Number.isFinite(part))) return null;
    const { min } = APPS[app];
    return { left: left as number, top: top as number, width: Math.max(min.w, width as number), height: Math.max(min.h, height as number) };
  } catch { return null; }
}

/** 기억해 둔 자리를 모두 지운다(창 배치 초기화). */
export function forgetBounds() {
  try { for (const app of POPOUT_WINDOWS) localStorage.removeItem(BOUNDS_KEY(app)); } catch { /* 저장소가 없으면 기억해 둔 것도 없다. */ }
}

/** 별도 창 안에서 부른다. 창을 닫거나 가리거나 크기를 바꿀 때 자리와 크기를 남긴다(브라우저는 창을 옮기는 사건을 따로 알리지 않는다). */
export function rememberBounds(app: PopoutApp) {
  const save = () => {
    if (window.innerWidth < APPS[app].min.w / 2 || window.innerHeight < APPS[app].min.h / 2) return;
    const bounds: Bounds = { left: window.screenX, top: window.screenY, width: window.innerWidth, height: window.innerHeight };
    try { localStorage.setItem(BOUNDS_KEY(app), JSON.stringify(bounds)); } catch { /* 기억하지 못하면 다음에는 기본 자리에 연다. */ }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener("resize", () => { clearTimeout(timer); timer = setTimeout(save, 300); });
  window.addEventListener("blur", save);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
}

/** 이 화면에서 연 별도 창. 다시 누르면 새로 열지 않고 앞으로 가져온다. */
const opened = new Map<PopoutApp, Window>();

const BLOCKED = "브라우저가 새 창을 막았습니다. 주소창의 팝업 차단 표시에서 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.";
const OUTDATED = "설치한 Relay 앱이 옛 버전이라 별도 창으로 띄우지 못합니다. 새 버전을 설치해 주세요.";

/** 열기 결과. blocked는 브라우저가 팝업을 막은 경우, outdated는 설치한 Windows 앱이 옛 버전이라 그 앱의 별도 창을 모르는 경우다. */
export type PopoutResult = "opened" | "focused" | "blocked" | "outdated" | "failed";
/** 열지 못했을 때 알릴 말. 열었으면 null이다. */
export const popoutNotice = (result: PopoutResult) => {
  if (result === "failed") return "별도 창을 열지 못했습니다. 잠시 후 다시 시도해 주세요.";
  return result === "blocked" ? BLOCKED : result === "outdated" ? OUTDATED : null;
};

/** app을 별도 창으로 연다. 처음에는 바탕화면 창 가까이, 그 뒤로는 마지막에 둔 자리(다른 모니터 포함)에 연다.
 *  Windows 앱에서는 Tauri가 기존 창의 복원과 포커스를 맡는다. */
export async function openPopout(app: PopoutApp): Promise<PopoutResult> {
  const preview = (window as Window & { relayPreview?: { version: number; open(app: string): Promise<unknown> } }).relayPreview;
  if (preview) {
    if (preview.version !== 1) return "outdated";
    try {
      const result = await preview.open(app);
      return result === "opened" || result === "focused" ? result : "failed";
    } catch { return "failed"; }
  }
  const current = opened.get(app);
  if (current && !current.closed) { current.focus(); return "focused"; }
  const saved = readBounds(app);
  const { width, height } = saved ?? firstSize(app);
  const { min } = APPS[app];
  const left = saved?.left ?? Math.round(window.screenX + Math.max(24, (window.outerWidth - width) / 2 + 48));
  const top = saved?.top ?? Math.round(window.screenY + Math.max(24, (window.outerHeight - height) / 2 + 36));
  const features = `popup,width=${Math.round(width)},height=${Math.round(height)},left=${left},top=${top},minWidth=${min.w},minHeight=${min.h}`;
  // 다른 창에서 연 그 앱의 창이 떠 있을 수 있다. 주소를 주면 그 창을 처음부터 다시 불러오므로, 주소 없이 불러 새 창(빈 창)일 때만 주소를 준다.
  const child = window.open("", popoutName(app), features);
  if (!child) return "blocked";
  if (isBlank(child)) child.location.replace(popoutPath(app));
  opened.set(app, child);
  child.focus();
  return "opened";
}

/** 아직 아무것도 열지 않은 창인가. 다른 사이트로 가 버려 볼 수 없는 창도 다시 쓴다. */
function isBlank(child: Window) { try { return child.location.href === "about:blank"; } catch { return true; } }
