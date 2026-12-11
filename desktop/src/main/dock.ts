import { BrowserWindow, ipcMain, net, powerMonitor, screen, type IpcMainEvent, type Rectangle } from "electron";
import type { DockSettings } from "../shared/types";
import { atDockEdge, dockApps, dockBounds, dockShape, dockZoom, type DockApp } from "./dock-layout";
import type { DockShelf } from "./dock-shelf";
import { log } from "./log";
import { CLEAR, isPopoutApp, type PopoutApp } from "./popout";
import { bringToFront, type PopoutWindows } from "./windows";

/**
 * 독바 분리 모드의 독바 창. 바탕화면 가장자리에 위젯처럼 떠서 앱 창을 열고 줄이며, 올려 둔 바로 가기와 폴더를 연다.
 * 그림은 화면(/dock, src/web/dock.tsx)이 그리고 여기서는 창과 앱 창을 다룬다. 화면과는 dock:* 로만 주고받는다(preload/dock.ts).
 *  - 초점을 받지 않는다(focusable: false). 눌러도 쓰던 창이 그대로 맨 앞이라, 맨 앞 앱을 다시 누르면 최소화할 수 있다.
 *  - 창은 커진 아이콘과 이름표까지 담을 만큼 크지만, 화면이 알린 자리(막대)만 포인터를 받고 나머지는 뒤 창으로 넘긴다(setShape).
 */
export interface DockHost {
  /** 로컬 서버 주소. 아직 없으면 null */
  base(): string | null;
  preload: string;
  windows: PopoutWindows;
  settings(): Required<DockSettings>;
  shelf: DockShelf;
  quitting(): boolean;
  /** 앱 목록을 받았을 때 */
  ready(): void;
  /** 오른쪽 메뉴를 띄운다. target이 null이면 Relay 단추나 빈 곳이다. 메뉴가 닫히면 closed를 부른다. */
  openMenu(target: DockTarget | null, window: BrowserWindow, closed: () => void): void;
  /** 독바에 올려 둔 것을 눌렀다. anchor는 아이콘의 화면 자리다. */
  openPin(id: string, anchor: Rectangle): void;
  /** 펼쳐 둔 폴더의 id */
  stack(): string | null;
  /** 떠 있던 독바를 더는 띄울 수 없을 때(화면이 거듭 죽거나 서버가 독바를 모름) */
  failed(): void;
}

/** 메뉴를 띄울 아이콘: 앱 또는 올려 둔 것 */
export type DockTarget = { app: PopoutApp } | { pin: string };

/** 화면이 알려 주기 전에 쓰는 앱 수 */
const USUAL_APPS = 13;
/** 전체 화면 앱이 떴는지 확인하는 사이 */
const LOOK_EVERY = 2000;
/** 자동으로 숨은 독바를 부르러 포인터가 화면 끝에 왔는지 보는 사이 */
const EDGE_EVERY = 90;
/** 막 연 앱을 이어서 또 누르면(두 번 누르기) 최소화하지 않는다. */
const DOUBLE_CLICK = 600;

async function fullScreen(base: string): Promise<boolean> {
  try {
    const response = await net.fetch(`${base}/api/local/full-screen`, { signal: AbortSignal.timeout(1500) });
    return response.ok && (await response.json() as { fullScreen?: unknown }).fullScreen === true;
  } catch { return false; }
}

export class DockWindow {
  /** 독바에 놓인 앱. 화면이 알려 주기 전에는 비어 있다. */
  apps: DockApp[] = [];
  private window: BrowserWindow | null = null;
  private opening: Promise<boolean> | null = null;
  /** 화면이 떴는지 기다리는 곳 */
  private answer: ((ready: boolean) => void) | null = null;
  private zoom = 1;
  /** 화면을 읽지 못해 다시 읽어야 하는지 */
  private lost = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private telling: ReturnType<typeof setTimeout> | null = null;
  private crashes: number[] = [];
  private readonly openedAt = new Map<PopoutApp, number>();
  private watching = false;
  /** 전체 화면 앱이 떠 있어 비켜 있는지 */
  private away = false;
  private looking: ReturnType<typeof setInterval> | null = null;
  /** 포인터가 화면 끝에 있는지 보는 중 */
  private edging: ReturnType<typeof setInterval> | null = null;
  private atEdge = false;

  constructor(private readonly host: DockHost) {
    const on = (what: string, listener: (value: unknown, zoom: unknown) => void) => ipcMain.on(`dock:${what}`, (event, value, zoom) => { if (this.sent(event)) listener(value, zoom); });
    on("ready", (value, zoom) => this.ready(value, zoom));
    on("shape", (value, zoom) => this.shape(value, zoom));
    on("activate", (value) => { const app = (value as { app?: unknown } | null)?.app; if (isPopoutApp(app)) this.activate(app); });
    on("menu", (value) => {
      const { app, pin } = (value ?? {}) as { app?: unknown; pin?: unknown };
      const target = isPopoutApp(app) ? { app } : typeof pin === "string" ? { pin } : app === null ? null : undefined;
      if (this.window && target !== undefined) this.host.openMenu(target, this.window, () => this.send("dock:menu-closed"));
    });
    const { shelf } = host;
    on("open", (value, zoom) => {
      const { id, rect } = (value ?? {}) as { id?: unknown; rect?: unknown };
      const window = this.live(), bounds = window?.getBounds();
      const at = bounds && dockShape([rect], bounds, dockZoom(zoom))[0];
      if (typeof id === "string" && bounds && at) this.host.openPin(id, { x: bounds.x + at.x, y: bounds.y + at.y, width: at.width, height: at.height });
    });
    on("arrange", (value) => shelf.order((value as { ids?: unknown } | null)?.ids));
    // 아이콘을 폴더 위에 놓았다.
    on("into", (value) => {
      const { app, pin, group } = (value ?? {}) as { app?: unknown; pin?: unknown; group?: unknown };
      if (typeof group !== "string") return;
      if (isPopoutApp(app)) shelf.putApp(app, group); else if (typeof pin === "string") shelf.put(pin, group);
    });
    // 탐색기나 브라우저에서 끌어다 놓았다. 화면이 아니라 preload가 보낸다.
    on("drop", (value) => {
      const { paths, links, into, index } = (value ?? {}) as { paths?: unknown; links?: unknown; into?: unknown; index?: unknown };
      const texts = (list: unknown) => (Array.isArray(list) ? list.filter((part): part is string => typeof part === "string" && part.length > 0) : []);
      shelf.add({ paths: texts(paths), links: texts(links), into: typeof into === "string" ? into : null, index: typeof index === "number" && Number.isInteger(index) ? index : null });
    });
  }

  /** 이 요청을 독바 화면이 보냈는지 */
  sent(event: IpcMainEvent): boolean {
    const page = this.live()?.webContents;
    return Boolean(page && event.sender === page && event.senderFrame === page.mainFrame);
  }

  /** 독바를 띄운다. wait 안에 화면이 뜨지 않으면(서버가 독바를 모르는 옛 판 등) 창을 거두고 거짓을 돌려준다. */
  open(wait = 10_000): Promise<boolean> {
    if (this.opening) return this.opening;
    const window = this.live();
    if (window) { this.reveal(window); return Promise.resolve(true); }
    const opening = this.create(wait).finally(() => { if (this.opening === opening) this.opening = null; });
    this.opening = opening;
    return opening;
  }

  close() {
    const window = this.live();
    this.window = null;
    this.answer?.(false);
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.looking) clearInterval(this.looking);
    this.looking = null;
    if (this.edging) clearInterval(this.edging);
    this.edging = null;
    this.atEdge = false;
    this.away = false;
    window?.destroy();
  }

  /** 앱 창이 열리고 닫히고 앞뒤가 바뀌었다고 화면에 알린다. 한꺼번에 여럿 바뀌므로 잠깐 모은다. */
  changed() {
    if (this.telling) return;
    this.telling = setTimeout(() => { this.telling = null; this.tell(); }, 50);
  }
  /** 지금 상태와 설정을 화면에 보낸다. */
  private tell() {
    const { autoHide, displayId: _display, alwaysOnTop: _top, ...look } = this.host.settings();
    this.send("dock:windows", { ...this.host.windows.states(), autoHide, stack: this.host.stack(), look });
  }
  /** 독바에 올려 둔 것이 바뀌었다. */
  arranged() {
    this.send("dock:items", { pins: this.host.shelf.shown() });
    this.place();
  }

  /** 독바가 있는 모니터. 정해 둔 모니터가 없으면 주 모니터다. */
  private display() {
    const { displayId } = this.host.settings();
    return screen.getAllDisplays().find((item) => item.id === displayId) ?? screen.getPrimaryDisplay();
  }

  /** 설정이나 모니터, 올려 둔 것이 바뀌었을 때 자리와 크기를 다시 정한다. */
  place() {
    const window = this.live();
    if (!window) return;
    const settings = this.host.settings(), { alwaysOnTop } = settings, { shelf } = this.host;
    // 앱 아이콘과 올려 둔 것. 올려 둔 것이 있으면 구분선이 하나 는다.
    const away = new Set([...settings.hidden, ...shelf.apps()]);
    const icons = (this.apps.length ? this.apps.filter(({ id }) => !away.has(id)).length : USUAL_APPS) + shelf.pins.length + (shelf.pins.length ? 0.25 : 0);
    const bounds = dockBounds(icons, this.display().workArea, this.zoom, settings);
    window.setBounds(bounds);
    this.watchEdge();
    // 배율이 다른 모니터로 옮기면 옛 배율로 셈한 크기가 들어간다. 옮긴 뒤 한 번 더 맞춘다.
    const now = window.getBounds();
    if (now.width !== bounds.width || now.height !== bounds.height || now.x !== bounds.x || now.y !== bounds.y) window.setBounds(bounds);
    window.setAlwaysOnTop(alwaysOnTop, "floating");
  }

  /** 서버 주소가 바뀌었거나 다시 떴을 때 다시 잇는다. force가 아니면 화면을 잃었을 때만 한다. */
  async reconnect(base: string, force = false) {
    const window = this.live();
    if (window && (force || this.lost || !window.webContents.getURL().startsWith(`${base}/`))) await this.load(window, base);
  }

  private live() { return this.window && !this.window.isDestroyed() ? this.window : null; }
  private send(channel: string, value?: unknown) { this.live()?.webContents.send(channel, value); }
  private reveal(window: BrowserWindow) { this.away = false; window.showInactive(); window.moveTop(); }

  /** 자동 숨김이면 포인터가 화면 끝에 왔는지 본다. 작업 표시줄이 그 끝에 있으면 독바 창은 그 안쪽에 있어 스스로 알 수 없다. */
  private watchEdge() {
    if (!this.host.settings().autoHide) {
      if (this.edging) clearInterval(this.edging);
      this.edging = null;
      if (this.atEdge) { this.atEdge = false; this.send("dock:edge", false); }
      return;
    }
    this.edging ??= setInterval(() => {
      const window = this.live();
      if (!window) return;
      const near = window.isVisible() && atDockEdge(screen.getCursorScreenPoint(), window.getBounds(), this.display().bounds, this.host.settings().side, this.atEdge);
      if (near === this.atEdge) return;
      this.atEdge = near;
      this.send("dock:edge", near);
    }, EDGE_EVERY);
  }

  /** 전체 화면 앱(영상·게임·발표) 위에 뜨지 않게 비킨다. 「항상 위」 창은 전체 화면 위에도 남기 때문이다. 떠 있는지는 서버가 안다(src/web/full-screen.ts). */
  private async stepAside() {
    const window = this.live(), base = this.host.base();
    if (!window || !base || this.lost) return;
    const { alwaysOnTop, autoHide } = this.host.settings();
    const away = (alwaysOnTop || autoHide) && await fullScreen(base);
    if (away === this.away || this.live() !== window) return;
    this.away = away;
    if (away) window.hide(); else window.showInactive();
  }

  private async create(wait: number): Promise<boolean> {
    const base = this.host.base();
    if (!base) return false;
    this.watch();
    const window = new BrowserWindow({
      // toolbar라야 Alt+Tab에서도 빠진다(skipTaskbar는 작업 표시줄에서만 뺀다).
      type: "toolbar", focusable: false, skipTaskbar: true, alwaysOnTop: true, title: "Relay 독바",
      frame: false, transparent: true, backgroundColor: CLEAR, hasShadow: false, show: false,
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      // 가려져 있어도 봇의 답을 제때 알린다.
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: this.host.preload, backgroundThrottling: false },
    });
    this.window = window;
    this.lost = false;
    this.place();
    const page = window.webContents;
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    // 파일을 끌어다 놓아도 그 파일로 넘어가지 않는다.
    page.on("will-navigate", (event) => { if (new URL(event.url).pathname !== "/dock") event.preventDefault(); });
    page.on("did-navigate", (_event, _url, status) => {
      if (status < 400 || this.window !== window) return;
      log("warn", `독바 화면 로드 실패: HTTP ${status}`);
      if (this.answer) this.answer(false); else this.host.failed();
    });
    page.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3 || this.window !== window || this.host.quitting()) return;
      log("warn", `독바 화면 로드 실패: ${code} ${description}`);
      if (this.answer) { this.answer(false); return; }
      this.lost = true;
      window.hide();
      this.reload(window, 3000);
    });
    page.on("render-process-gone", (_event, { reason }) => {
      if (this.window !== window || this.host.quitting()) return;
      log("warn", `독바 화면이 멈췄습니다: ${reason}`);
      const now = Date.now();
      this.crashes = [...this.crashes.filter((at) => now - at < 60_000), now];
      if (this.crashes.length > 3) { if (this.answer) this.answer(false); else this.host.failed(); return; }
      this.lost = true;
      this.reload(window, 1000);
    });
    window.on("close", (event) => { if (this.window === window && !this.host.quitting()) event.preventDefault(); });
    window.on("closed", () => { if (this.window === window) this.window = null; });

    const ready = new Promise<boolean>((resolve) => { this.answer = resolve; });
    const timer = setTimeout(() => this.answer?.(false), wait);
    void this.load(window, base);
    const ok = await ready;
    clearTimeout(timer);
    this.answer = null;
    if (!ok && this.window === window) this.close();
    return ok;
  }

  private load(window: BrowserWindow, base: string) {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    return window.loadURL(`${base}/dock`).catch(() => { /* did-fail-load가 맡는다. */ });
  }
  private reload(window: BrowserWindow, after: number) {
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => {
      const base = this.host.base();
      if (base && this.window === window && !window.isDestroyed()) void this.load(window, base);
    }, after);
  }

  /** 모니터가 바뀌거나 절전에서 깨어나면 자리를 다시 잡는다. */
  private watch() {
    if (this.watching) return;
    this.watching = true;
    for (const event of ["display-added", "display-removed", "display-metrics-changed"] as const) screen.on(event as "display-added", () => this.place());
    powerMonitor.on("resume", () => { this.place(); const window = this.live(); if (window?.isVisible()) window.moveTop(); });
  }

  /** 화면이 떴다(새로 고친 뒤에도 온다). */
  private ready(value: unknown, zoom: unknown) {
    const window = this.live(), apps = dockApps(value);
    if (!window || !apps.length) return;
    this.apps = apps;
    this.zoom = dockZoom(zoom);
    this.lost = false;
    this.host.windows.learn(apps);
    this.arranged();
    this.tell();
    if (!window.isVisible() && !this.away) window.showInactive();
    this.looking ??= setInterval(() => void this.stepAside(), LOOK_EVERY);
    this.answer?.(true);
    this.host.ready();
  }

  private shape(value: unknown, zoom: unknown) {
    const window = this.live();
    if (!window) return;
    if (dockZoom(zoom) !== this.zoom) { this.zoom = dockZoom(zoom); this.place(); }
    const shape = dockShape(value, window.getBounds(), this.zoom);
    if (shape.length) window.setShape(shape);
    // 초점을 받지 않는 창은 눌러도 앞으로 나오지 않는다. 「항상 위」를 껐으면 포인터가 들어올 때 앞으로 낸다.
    if (!this.host.settings().alwaysOnTop) window.moveTop();
  }

  /** 앱 아이콘을 눌렀다: 닫힘 → 열기, 최소화·뒤 → 앞으로, 맨 앞 → 최소화 */
  private activate(app: PopoutApp) {
    const window = this.host.windows.get(app);
    if (!window) { this.openedAt.set(app, Date.now()); this.host.windows.open(app); return; }
    if (Date.now() - (this.openedAt.get(app) ?? 0) < DOUBLE_CLICK) return;
    if (window.isFocused() && !window.isMinimized()) window.minimize(); else bringToFront(window);
  }
}
