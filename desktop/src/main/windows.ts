import { BrowserWindow, dialog, nativeImage, nativeTheme, net, screen, type NativeImage, type Rectangle, type WindowOpenHandlerResponse } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { log } from "./log";
import { CLEAR, popoutAppId, popoutAppOf, popoutBounds, popoutHint, popoutOptions, popoutUrl, type Place, type PopoutApp, type PopoutHint } from "./popout";

/**
 * 앱 창(바탕화면 밖으로 띄운 메모·채팅 등). 앱마다 하나만 둔다.
 * 화면의 window.open으로 만들면 여는 창과 렌더러 하나를 나눠 써서, 한 창이 멈추거나 죽으면 모두 그렇게 된다.
 * 그래서 화면은 열어 달라고만 하고 창은 늘 여기서 만든다. 창마다 프로세스가 따로다.
 */
export interface PopoutHost {
  /** 로컬 서버 주소. 아직 없으면 null */
  base(): string | null;
  preload: string;
  /** 앱 아이콘을 받기 전이나 받지 못했을 때 쓰는 아이콘 */
  icon: string;
  /** 창의 유리 너머로 뒤 배경이 비치는지 */
  glass: boolean;
  /** 창을 둔 자리를 적는 파일 */
  placesFile: string;
  quitting(): boolean;
  /** 저장하지 않은 변경이 있는 창을 닫을지 물은 답. leave가 거짓이면 닫지 않는다. */
  answered(window: BrowserWindow, leave: boolean): void;
  /** 앱 창이 열리거나 닫히거나 앞뒤가 바뀌었을 때 */
  changed(): void;
  openExternal(url: string): WindowOpenHandlerResponse;
}

export function bringToFront(window: BrowserWindow) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

export class PopoutWindows {
  private readonly windows = new Map<PopoutApp, BrowserWindow>();
  private readonly icons = new Map<PopoutApp, NativeImage>();
  /** 앱마다 처음 여는 크기. 화면이 독바를 띄우거나 창 배치를 초기화할 때 알려 준다. */
  private readonly sizes = new Map<PopoutApp, PopoutHint>();
  /** 창마다 화면을 다 읽었는지 */
  private readonly loading = new WeakMap<BrowserWindow, Promise<void>>();
  private places: Record<PopoutApp, Place> | null = null;
  private saving: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: PopoutHost) {}

  all(): BrowserWindow[] { return [...this.windows.values()].filter((window) => !window.isDestroyed()); }
  get(app: PopoutApp): BrowserWindow | null {
    const window = this.windows.get(app);
    return window && !window.isDestroyed() ? window : null;
  }

  /** 떠 있는 앱 창: 열린 것, 그 가운데 최소화한 것, 맨 앞의 것. */
  states(): { open: PopoutApp[]; minimized: PopoutApp[]; focused: PopoutApp | null } {
    const alive = [...this.windows].filter(([, window]) => !window.isDestroyed());
    const named = (pick: (window: BrowserWindow) => boolean) => alive.filter(([, window]) => pick(window)).map(([app]) => app);
    return { open: named(() => true), minimized: named((window) => window.isMinimized()), focused: named((window) => window.isFocused() && !window.isMinimized())[0] ?? null };
  }
  /** 앱마다 처음 여는 크기를 적어 둔다. */
  learn(apps: (PopoutHint & { id: PopoutApp })[]) { for (const { id, bounds, min } of apps) this.sizes.set(id, { bounds: { width: bounds.width, height: bounds.height }, min }); }
  /** 그 창의 화면을 다 읽을 때까지 기다린다. */
  loaded(window: BrowserWindow): Promise<void> { return this.loading.get(window) ?? Promise.resolve(); }

  /** 적어 둔 자리를 지우고, 떠 있는 창은 처음 크기로 되돌린다. app을 주지 않으면 모든 앱이다. */
  reset(app?: PopoutApp) {
    const places = this.readPlaces();
    for (const id of app ? [app] : new Set([...Object.keys(places), ...this.windows.keys()])) {
      const window = this.get(id);
      if (window) {
        if (window.isMaximized()) window.unmaximize();
        window.setBounds(popoutBounds({ hint: this.sizes.get(id), areas: screen.getAllDisplays().map((display) => display.workArea),
          near: screen.getDisplayMatching(window.getNormalBounds()).workArea, taken: this.all().filter((other) => other !== window).map((other) => other.getNormalBounds()) }));
      }
      delete places[id];
    }
    this.savePlaces();
  }

  /** 앱 창을 연다. 이미 떠 있으면 앞으로 가져온다. */
  open(app: PopoutApp, hint: PopoutHint | undefined = this.sizes.get(app)): BrowserWindow | null {
    const existing = this.get(app);
    if (existing) { bringToFront(existing); return existing; }
    const base = this.host.base();
    if (!base) return null;
    const saved = this.readPlaces()[app];
    const { glass } = this.host;
    const window = new BrowserWindow({
      ...popoutOptions(app, this.host.icon, this.host.preload, glass, hint?.min),
      ...popoutBounds({ saved, hint, areas: screen.getAllDisplays().map((display) => display.workArea),
        near: screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, taken: this.all().map((other) => other.getBounds()) }),
    });
    this.windows.set(app, window);
    if (glass) { window.setBackgroundColor(CLEAR); window.setBackgroundMaterial("acrylic"); }
    // 작업 표시줄에서 Relay 본 창 묶음과 떨어져 그 앱(메모) 아이콘·이름으로 따로 보인다.
    if (process.platform === "win32") window.setAppDetails({ appId: popoutAppId(app) });
    if (saved?.maximized) window.maximize();
    this.handleNewWindows(window);
    this.askBeforeLeaving(window);
    for (const event of ["moved", "resized", "maximize", "unmaximize"] as const) window.on(event as "moved", () => this.remember(app, window));
    window.on("close", () => { this.remember(app, window); this.savePlaces(); });
    for (const event of ["focus", "blur", "minimize", "restore", "show", "hide"] as const) window.on(event as "focus", () => this.host.changed());
    window.on("closed", () => {
      if (this.windows.get(app) === window) this.windows.delete(app);
      this.host.changed();
      // 창이 사라지는 도중에 테마를 바꾸면 Electron이 없어진 창의 제목 표시줄까지 다시 칠하려다 앱이 죽는다. 다 사라진 뒤에 되돌린다.
      if (glass) setImmediate(() => { if (!this.windows.size && !this.host.quitting()) nativeTheme.themeSource = "system"; });
    });
    void this.load(window, app, base);
    void this.useAppIcon(window, app, base);
    this.host.changed();
    return window;
  }

  /** 본 창과 앱 창이 새 창을 여는 방식. 같은 서버의 앱 창 주소면 앱 창으로 띄우고, 나머지는 기본 브라우저로 연다. */
  handleNewWindows(window: BrowserWindow) {
    window.webContents.setWindowOpenHandler(({ url, features }) => {
      const base = this.host.base();
      const app = base ? popoutAppOf(url, base) : null;
      if (!app) return this.host.openExternal(url);
      // 화면에는 null이 돌아간다. 화면은 그것을 「앱이 맡았다」로 읽는다(src/web/lib/popout.ts).
      setImmediate(() => this.open(app, popoutHint(features)));
      return { action: "deny" };
    });
  }

  /** 저장하지 않은 변경이 있다고 화면이 막으면(beforeunload) 닫을지 묻는다. Electron은 묻지 않고 막기만 해서 창이 안 닫히는 것처럼 보인다. */
  askBeforeLeaving(window: BrowserWindow) {
    window.webContents.on("will-prevent-unload", (event) => {
      // 트레이에 숨은 창이면 무엇을 묻는지 보이게 먼저 띄운다.
      if (!window.isVisible()) window.show();
      const answer = dialog.showMessageBoxSync(window, { type: "question", title: "Relay", message: "저장하지 않은 변경이 있습니다.",
        detail: "지금 닫으면 고친 내용이 사라집니다.", buttons: ["저장하지 않고 닫기", "취소"], defaultId: 1, cancelId: 1, noLink: true });
      if (answer === 0) event.preventDefault();
      this.host.answered(window, answer === 0);
    });
  }

  /** 서버 주소가 바뀌었거나 다시 떴을 때 앱 창을 다시 잇는다. keep이 참이라고 하는 창은 그대로 둔다. */
  async reconnect(base: string, keep: (window: BrowserWindow) => boolean = () => false) {
    await Promise.all([...this.windows].map(([app, window]) => (window.isDestroyed() || keep(window) ? undefined : this.load(window, app, base))));
  }

  private load(window: BrowserWindow, app: PopoutApp, base: string) {
    const loading = window.loadURL(popoutUrl(app, base)).catch((error: Error) => log("warn", `앱 창(${app}) 로드 실패: ${error.message}`));
    this.loading.set(window, loading);
    return loading;
  }

  /** 작업 표시줄과 Alt+Tab에 보일 그 앱의 아이콘. 화면과 같은 그림을 서버에서 받는다. */
  private async useAppIcon(window: BrowserWindow, app: PopoutApp, base: string) {
    let icon = this.icons.get(app);
    if (!icon) {
      try {
        const response = await net.fetch(`${base}/icons/${app}.png`, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) return;
        icon = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()));
        if (icon.isEmpty()) return;
        this.icons.set(app, icon);
      } catch { return; }
    }
    if (!window.isDestroyed()) window.setIcon(icon);
  }

  private readPlaces(): Record<PopoutApp, Place> {
    if (this.places) return this.places;
    this.places = {};
    try {
      const stored = JSON.parse(readFileSync(this.host.placesFile, "utf8")) as Record<string, Partial<Record<keyof Place, unknown>> | null>;
      for (const [app, place] of Object.entries(stored)) {
        if (!place || ![place.x, place.y, place.width, place.height].every(Number.isFinite)) continue;
        const { x, y, width, height } = place as Rectangle;
        this.places[app] = { x, y, width, height, ...(place.maximized === true ? { maximized: true } : {}) };
      }
    } catch { /* 처음이거나 깨졌으면 기본 자리에 연다. */ }
    return this.places;
  }

  private remember(app: PopoutApp, window: BrowserWindow) {
    if (window.isDestroyed()) return;
    this.readPlaces()[app] = { ...window.getNormalBounds(), ...(window.isMaximized() ? { maximized: true } : {}) };
    if (this.saving) clearTimeout(this.saving);
    this.saving = setTimeout(() => this.savePlaces(), 500);
  }

  private savePlaces() {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    const file = this.host.placesFile;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(this.readPlaces(), null, 2));
      renameSync(`${file}.tmp`, file);
    } catch (error) { log("warn", `창 자리 저장 실패: ${(error as Error).message}`); }
  }
}
