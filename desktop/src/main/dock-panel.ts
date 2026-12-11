import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainEvent, type Rectangle } from "electron";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { DockGroup, DockLeaf, DockSettings, ShellKind } from "../shared/types";
import { cleanDock } from "./dock-look";
import { dockZoom, stackBounds } from "./dock-layout";
import type { DockShelf, ShownPin } from "./dock-shelf";
import type { FileIcons } from "./icons";
import { log } from "./log";
import { CLEAR } from "./popout";
import { bringToFront } from "./windows";

/**
 * 독바에 딸린 두 창: 「독바 설정」과, 독바의 폴더를 누르면 아이콘 옆에 펼쳐지는 창.
 * 그림은 화면(/dock-settings · /dock-stack, src/web/components/dock/)이 그린다. 화면과는 panel 하나로만 주고받는다(preload/panel.ts).
 */
export interface PanelHost {
  /** 로컬 서버 주소. 아직 없으면 null */
  base(): string | null;
  preload: string;
  icon: string;
  glass: boolean;
  shelf: DockShelf;
  icons: FileIcons;
  settings(): Required<DockSettings>;
  set(change: DockSettings | null): void;
  mode(): ShellKind;
  switchTo(kind: ShellKind): void;
  openApp(app: string): void;
  /** 올릴 파일이나 폴더를 고르게 한다. */
  pick(kind: "file" | "folder", into: string | null, window: BrowserWindow): void;
  /** 펼친 폴더 안의 항목에서 오른쪽 메뉴를 띄운다. */
  openMenu(target: StackTarget, closed: () => void): void;
  /** 펼친 폴더가 바뀌었다. */
  stackChanged(): void;
  /** 앱 창이 하나도 없는지 */
  alone(): boolean;
  say(text: string): void;
}
/** 펼친 폴더 안의 항목: 독바에 올려 둔 것(pin)이거나 PC의 파일(path) */
export type StackTarget = { pin: DockLeaf; group: string } | { path: string; folder: boolean };

type Message = Record<string, unknown> & { type: string };

abstract class Panel {
  protected window: BrowserWindow | null = null;
  protected zoom = 1;
  constructor(protected readonly host: PanelHost, protected readonly page: string) {
    ipcMain.on("panel", (event, message: unknown, zoom: unknown) => {
      if (!this.sent(event) || !message || typeof message !== "object" || typeof (message as Message).type !== "string") return;
      this.zoom = dockZoom(zoom);
      this.hear(message as Message);
    });
  }

  sent(event: IpcMainEvent) {
    const page = this.live()?.webContents;
    return Boolean(page && event.sender === page && event.senderFrame === page.mainFrame);
  }
  close() { const window = this.live(); this.window = null; window?.destroy(); }
  /** 서버 주소가 바뀌었거나 다시 떴을 때 다시 잇는다. */
  async reconnect(base: string) {
    const window = this.live();
    if (window && !window.webContents.getURL().startsWith(`${base}/`)) await this.load(window, base);
  }

  protected abstract hear(message: Message): void;
  protected live() { return this.window && !this.window.isDestroyed() ? this.window : null; }
  protected send(message: unknown) { this.live()?.webContents.send("panel", message); }
  /** 새 창도 다른 주소도 열지 않는다. 화면을 모르는 옛 서버면 창을 거둔다. */
  protected guard(window: BrowserWindow) {
    const { webContents } = window;
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", (event) => { if (new URL(event.url).pathname !== this.page) event.preventDefault(); });
    webContents.on("did-navigate", (_event, _url, status) => {
      if (status < 400) return;
      log("warn", `${this.page} 로드 실패: HTTP ${status}`);
      if (this.window === window) this.close();
      this.host.say("Relay 서버가 옛 버전이라 열 수 없습니다. Relay를 새 버전으로 설치한 뒤 다시 해 보세요.");
    });
    window.on("closed", () => { if (this.window === window) this.window = null; });
  }
  protected load(window: BrowserWindow, base: string) {
    return window.loadURL(`${base}${this.page}`).catch((error: Error) => log("warn", `${this.page} 로드 실패: ${error.message}`));
  }
}

/** 「독바 설정」 창 */
export class DockSettingsWindow extends Panel {
  /** 열자마자 보일 곳 */
  private focus: { section: string; id?: string } | null = null;

  constructor(host: PanelHost) { super(host, "/dock-settings"); }

  open(focus: { section: string; id?: string } | null = null) {
    this.focus = focus;
    const existing = this.live();
    if (existing) { bringToFront(existing); this.tell(); return; }
    const base = this.host.base();
    if (!base) return;
    const { glass } = this.host, area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(860, area.width), height = Math.min(680, area.height);
    const window = new BrowserWindow({
      ...(glass ? { backgroundMaterial: "acrylic" as const } : {}),
      title: "독바 설정", icon: this.host.icon, width, height, minWidth: Math.min(680, width), minHeight: Math.min(480, height),
      x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2),
      backgroundColor: glass ? CLEAR : "#1e1e20", autoHideMenuBar: true, show: false,
      titleBarStyle: "hidden", titleBarOverlay: { color: glass ? CLEAR : "#1e1e20", symbolColor: "#f5f5f7", height: 44 },
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: this.host.preload },
    });
    this.window = window;
    if (glass) { window.setBackgroundColor(CLEAR); window.setBackgroundMaterial("acrylic"); }
    window.setMenu(null);
    this.guard(window);
    window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
    window.on("closed", () => { if (glass) setImmediate(() => { if (this.host.alone() && !this.live()) nativeTheme.themeSource = "system"; }); });
    void this.load(window, base);
  }

  /** 지금 값을 화면에 알린다. */
  tell() {
    if (!this.live()) return;
    const displays = screen.getAllDisplays(), primary = screen.getPrimaryDisplay().id;
    this.send({ type: "state", mode: this.host.mode(), settings: this.host.settings(), pins: this.host.shelf.shown() satisfies ShownPin[],
      displays: displays.map((display, index) => ({ id: display.id, name: display.label || `모니터 ${index + 1}`, width: display.size.width, height: display.size.height, primary: display.id === primary })),
      ...(this.focus ? { focus: this.focus } : {}) });
    this.focus = null;
  }

  protected hear(message: Message) {
    const { shelf } = this.host, id = typeof message.id === "string" ? message.id : "";
    const into = typeof message.into === "string" ? message.into : null;
    switch (message.type) {
      case "ready": if (this.host.glass) this.send({ type: "glass" }); this.tell(); break;
      case "theme": this.paint(message); break;
      case "set": this.host.set(cleanDock(message.change)); break;
      case "reset": this.host.set(null); break;
      case "mode": if (message.mode === "desktop" || message.mode === "dock") this.host.switchTo(message.mode); break;
      case "pick": { const window = this.live(); if (window && (message.kind === "file" || message.kind === "folder")) this.host.pick(message.kind, into, window); break; }
      case "drop": shelf.add({ paths: strings(message.paths), links: strings(message.links), into }); break;
      case "group": { const created = shelf.newGroup(); this.focus = { section: "items", id: created }; this.tell(); break; }
      case "rename": shelf.rename(id, message.name); break;
      case "remove": shelf.remove(id); break;
      case "put": shelf.put(id, into, typeof message.index === "number" ? message.index : undefined); break;
      case "app": if (typeof message.app === "string" && into) shelf.putApp(message.app, into); break;
      case "ungroup": shelf.ungroup(id); break;
      case "close": this.live()?.close(); break;
    }
  }

  /** 창 조작 단추의 색과 유리의 밝기를 화면의 테마에 맞춘다. */
  private paint({ dark, theme }: Message) {
    const window = this.live();
    if (!window || typeof dark !== "boolean") return;
    const { glass } = this.host;
    window.setTitleBarOverlay({ color: glass ? CLEAR : dark ? "#1e1e20" : "#f5f5f7", symbolColor: dark ? "#f5f5f7" : "#1d1d1f" });
    if (glass && (theme === "dark" || theme === "light" || theme === "system") && nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
  }
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((part): part is string => typeof part === "string" && part.length > 0 && part.length < 4096) : []);

/** 펼친 창 둘레의 그림자 자리(src/web/styles.css의 .dock-stack) */
const MARGIN = 16;
const MAX_ENTRIES = 300;
type Entry = { name: string; kind: "app" | "file" | "folder"; target: StackTarget; app?: string };

/** 독바의 폴더를 펼친 창. 한 번에 하나만 펼치고, 다른 곳을 누르면 접힌다. */
export class DockStack extends Panel {
  /** 펼친 독바 항목의 id. 접혀 있으면 null */
  shown: string | null = null;
  private anchor: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  /** 들어온 PC 폴더들. 맨 뒤가 지금 보는 곳이다. 독바의 폴더(group)를 보는 중이면 비어 있다. */
  private trail: string[] = [];
  private entries: Entry[] = [];
  /** 보낸 내용의 번호. 늦게 온 아이콘을 가려낸다. */
  private turn = 0;
  private ready = false;
  /** 메뉴가 떠 있어 초점을 잃어도 접지 않는다. */
  private held = false;
  private closedAt = 0;
  private lastClosed: string | null = null;

  constructor(host: PanelHost) { super(host, "/dock-stack"); }

  /** 펼친다. 이미 펼친 것이면 접는다. anchor는 아이콘의 화면 자리다. */
  toggle(id: string, anchor: Rectangle) {
    if (this.shown === id) { this.fold(); return; }
    // 독바를 눌러 초점을 잃고 막 접힌 것을 다시 펼치지 않는다.
    if (this.lastClosed === id && Date.now() - this.closedAt < 250) return;
    const pin = this.host.shelf.find(id);
    if (!pin || (pin.kind !== "group" && pin.kind !== "folder")) return;
    this.shown = id;
    this.anchor = anchor;
    this.trail = pin.kind === "folder" ? [pin.path] : [];
    const window = this.live() ?? this.create();
    if (!window) { this.shown = null; return; }
    if (this.ready) this.render(true);
    this.host.stackChanged();
  }

  /** 접는다. 창은 다음에 바로 펼치도록 숨겨 둔다. */
  fold() {
    if (!this.shown) return;
    this.lastClosed = this.shown;
    this.closedAt = Date.now();
    this.shown = null;
    this.turn++;
    this.live()?.hide();
    this.send({ type: "fold" });
    this.host.stackChanged();
  }
  /** 독바에 올려 둔 것이 바뀌었다. */
  refresh() {
    if (!this.shown) return;
    if (!this.host.shelf.find(this.shown)) this.fold(); else if (!this.trail.at(-1)) this.render();
  }
  close() { this.shown = null; this.ready = false; super.close(); }

  private create() {
    const base = this.host.base();
    if (!base) return null;
    this.ready = false;
    const window = new BrowserWindow({
      frame: false, transparent: true, backgroundColor: CLEAR, hasShadow: false, show: false, skipTaskbar: true, alwaysOnTop: true, title: "독바 폴더",
      width: 320, height: 240, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: this.host.preload },
    });
    this.window = window;
    window.setAlwaysOnTop(true, "pop-up-menu");
    this.guard(window);
    window.on("blur", () => { if (!this.held) this.fold(); });
    window.on("closed", () => { this.ready = false; });
    void this.load(window, base);
    return window;
  }

  private group() { const pin = this.shown ? this.host.shelf.find(this.shown) : null; return pin?.kind === "group" ? pin : null; }

  private read(): Entry[] {
    const folder = this.trail.at(-1);
    if (!folder) {
      const group = this.group();
      // 앱의 이름과 그림은 화면이 안다.
      return (group?.items ?? []).map((pin) => ({ name: pin.kind === "app" ? pin.app : pin.name, kind: pin.kind, target: { pin, group: (group as DockGroup).id }, ...(pin.kind === "app" ? { app: pin.app } : {}) }));
    }
    try {
      const order = new Intl.Collator("ko", { numeric: true });
      return readdirSync(folder, { withFileTypes: true })
        .filter(({ name }) => !name.startsWith(".") && !name.startsWith("~$") && !/^(desktop\.ini|thumbs\.db)$/i.test(name))
        .map((item) => ({ name: item.name.replace(/\.(lnk|url)$/i, ""), kind: item.isDirectory() ? "folder" as const : "file" as const, target: { path: path.join(folder, item.name), folder: item.isDirectory() } }))
        .sort((a, b) => (a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1));
    } catch (error) { log("warn", `폴더를 읽지 못했습니다: ${(error as Error).message}`); return []; }
  }

  /** 지금 볼 것을 화면에 보내고 창의 크기와 자리를 맞춘다. appear면 새로 나타나는 것이다. */
  private render(appear = false) {
    const window = this.live(), pin = this.shown ? this.host.shelf.find(this.shown) : null;
    if (!window || !pin || pin.kind === "app" || pin.kind === "file") return;
    const { side, stack } = this.host.settings();
    const all = this.read();
    this.entries = all.slice(0, MAX_ENTRIES);
    const turn = ++this.turn, folder = this.trail.at(-1);
    const size = stackSize(this.entries.length, stack);
    const bounds = stackBounds(this.anchor, { width: Math.round((size.width + MARGIN * 2) * this.zoom), height: Math.round((size.height + MARGIN * 2) * this.zoom) },
      screen.getDisplayMatching(this.anchor).workArea, side, 8 - MARGIN);
    this.send({ type: "stack", turn, appear, side, layout: stack, title: folder && this.trail.length > 1 ? path.basename(folder) : pin.name, group: !folder, back: this.trail.length > 1,
      anchor: { x: (this.anchor.x + this.anchor.width / 2 - bounds.x) / this.zoom, y: (this.anchor.y + this.anchor.height / 2 - bounds.y) / this.zoom },
      entries: this.entries.map(({ name, kind, app }) => ({ name, kind, ...(app ? { app } : {}) })), more: all.length - this.entries.length });
    window.setBounds(bounds);
    if (!window.isVisible()) window.show();
    window.focus();
    void this.sendIcons(turn);
  }

  private async sendIcons(turn: number) {
    await Promise.all(this.entries.map(async ({ kind, target }, index) => {
      if (kind === "app") return;
      const file = "path" in target ? target.path : target.pin.kind === "app" ? "" : target.pin.path;
      const png = await this.host.icons.get(file, "path" in target ? { size: 96 } : { keep: true }).catch(() => null);
      if (png && this.turn === turn) this.send({ type: "icon", turn, index, png: png.toString("base64") });
    }));
  }

  protected hear(message: Message) {
    const entry = typeof message.index === "number" ? this.entries[message.index] : undefined;
    switch (message.type) {
      case "ready": this.ready = true; if (this.shown) this.render(true); break;
      case "fold": this.fold(); break;
      case "back": if (this.trail.length > 1) { this.trail.pop(); this.render(); } break;
      case "rename": if (this.shown) this.host.shelf.rename(this.shown, message.name); break;
      case "explore": { const folder = this.trail.at(-1); if (folder) { this.fold(); void this.host.shelf.open(folder); } break; }
      case "open": if (entry) this.enter(entry); break;
      case "menu": if (entry) { this.held = true; this.host.openMenu(entry.target, () => { this.held = false; const window = this.live(); if (this.shown && window) window.focus(); }); } break;
    }
  }

  private enter({ target }: Entry) {
    if ("path" in target) {
      if (target.folder) { this.trail.push(target.path); this.render(); return; }
      this.fold();
      void this.host.shelf.open(target.path);
      return;
    }
    const { pin } = target;
    if (pin.kind === "folder") { this.trail = ["", pin.path]; this.render(); return; }
    this.fold();
    if (pin.kind === "app") this.host.openApp(pin.app); else void this.host.shelf.open(pin.path, pin.name);
  }
}

/** 항목이 count개인 펼친 창의 크기(화면의 .dock-stack과 같은 셈). */
export function stackSize(count: number, layout: "grid" | "list") {
  const HEAD = 46;
  if (layout === "list") return { width: 300, height: HEAD + Math.max(1, Math.min(11, count)) * 36 + 14 + (count ? 0 : 60) };
  const columns = Math.max(3, Math.min(6, Math.ceil(Math.sqrt(count * 1.4)))), rows = Math.max(1, Math.ceil(count / columns));
  return { width: columns * 98 + 24, height: HEAD + (rows > 4 ? 4.4 : rows) * 100 + 16 };
}
