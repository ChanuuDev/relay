import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, shell, Tray, type IpcMainEvent, type MenuItemConstructorOptions, type WindowOpenHandlerResponse } from "electron";
import os from "node:os";
import path from "node:path";
import type { ConnectionReport, DesktopConfig, DockPin, DockSettings, MigrateResult, Mode, RelayConfig, RelayStatus, RemoteConfig } from "../shared/types";
import { assertModeChange, dataDirectory, defaultDeviceName, normalizeUrl, readConfig, writeConfig } from "./config";
import { DockWindow, type DockTarget } from "./dock";
import { holdDesktopLock } from "./desktop-lock";
import { dockApps } from "./dock-layout";
import { dockSettingsOf } from "./dock-look";
import { DockSettingsWindow, DockStack, type PanelHost, type StackTarget } from "./dock-panel";
import { DockShelf } from "./dock-shelf";
import { FileIcons } from "./icons";
import { log, logFile } from "./log";
import { probe, RelayProcess } from "./relay";
import { testConnection } from "./remote";
import { ensureInstalled } from "./setup";
import { ShellMode } from "./shell";
import { CLEAR, supportsGlass, type PopoutApp } from "./popout";
import { bringToFront, PopoutWindows } from "./windows";

/**
 * Relay Windows 앱.
 *  - 처음 실행(설정에 mode 없음): 마법사 창에서 로컬/원격을 고르고 연결을 확인한 뒤 저장한다.
 *  - 그 뒤: relay.exe 웹 서버를 켜고 http://127.0.0.1:<포트> 화면을 창에 띄운다. 창을 닫으면 트레이로 내려간다.
 *  - 독바 분리 모드면 본 창 대신 독바만 바탕화면에 띄우고 앱을 저마다의 창으로 연다(shell.ts·dock.ts). 독바 설정과 펼친 폴더는 dock-panel.ts가 맡는다.
 *  - 로그인 때 `--hidden`으로 조용히 시작해 트레이만 둔다(설정에서 끌 수 있음). 독바 분리 모드면 독바를 띄운다.
 */
const hiddenStart = process.argv.includes("--hidden");
let config: RelayConfig = readConfig();
let relay: RelayProcess | null = null;
let mainWindow: BrowserWindow | null = null;
/** 별도 창의 유리 너머로 창 뒤의 실제 배경이 비치는지(Windows 11). 아니면 화면이 Relay 배경화면을 깐다. */
const glass = supportsGlass(process.platform, os.release());
const isGlass = (window: BrowserWindow) => glass && popouts.all().includes(window);
let wizardWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let startingRelay: Promise<RelayStatus> | null = null;
let mainLoadFailed = false;
let recoveringMain: Promise<void> | null = null;
let exitRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
/** Windows 알림 클릭 핸들러가 GC로 조기 해제되지 않도록 닫힐 때까지 보관한다. */
const activeNotifications = new Set<Notification>();

if (!app.requestSingleInstanceLock()) { app.quit(); }
else if (!holdDesktopLock(dataDirectory())) {
  if (!hiddenStart) dialog.showErrorBox("Relay", "데이터 폴더를 잠글 수 없습니다. 다른 Relay 데스크톱 앱이 열려 있는지와 폴더 접근 권한을 확인하세요.");
  app.exit(3);
}
else {
  app.on("second-instance", () => { void showShell(); });
  app.whenReady().then(boot).catch((error) => { log("error", `시작 실패: ${(error as Error).stack ?? error}`); dialog.showErrorBox("Relay", (error as Error).message); app.quit(); });
}

const resourcePath = (name: string) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.resolve(app.getAppPath(), "resources", name));
const iconPath = () => resourcePath("icon.png");

/** 화면이 바탕화면 밖으로 띄운 앱 창(메모 등). */
const popouts = new PopoutWindows({
  base: () => relay?.url ?? null, preload: path.join(__dirname, "..", "preload", "shell.js"), icon: iconPath(), glass,
  placesFile: path.join(app.getPath("userData"), "windows.json"), quitting: () => quitting, openExternal, changed: () => dock.changed(),
  answered: (window, leave) => {
    shellMode.answered(window, leave);
    if (leave) return;
    // 앱을 끝내려다 만 것이면, 그사이 먼저 닫힌 독바를 다시 띄운다.
    if (quitting && shellMode.current === "dock") setImmediate(() => void shellMode.show());
    quitting = false;
  },
});
/** 사용자에게 한마디 알린다. */
const say = (text: string) => { log("warn", text); tray?.displayBalloon({ title: "Relay", content: text }); };
const icons = new FileIcons(path.join(app.getPath("userData"), "dock-icons"));
/** 독바에 올려 둔 바로 가기와 폴더. */
const shelf: DockShelf = new DockShelf({
  file: path.join(app.getPath("userData"), "dock.json"), links: path.join(app.getPath("userData"), "dock-links"), icons, say,
  changed: () => { dock.arranged(); stack.refresh(); dockSettingsWindow.tell(); },
});
/** 독바 분리 모드의 독바. */
const dock: DockWindow = new DockWindow({
  base: () => relay?.url ?? null, preload: path.join(__dirname, "..", "preload", "dock.js"), windows: popouts, settings: dockSettings, shelf, quitting: () => quitting,
  ready: refreshTrayMenu, failed: () => void shellMode.giveUp(),
  openMenu: (target, window, closed) => popUpMenu(target ? dockItemMenu(target) : dockMenu(), closed, window),
  openPin: (id, anchor) => {
    const pin = shelf.find(id);
    if (pin?.kind === "file") void shelf.open(pin.path, pin.name); else stack.toggle(id, anchor);
  },
  stack: () => stack.shown,
});
/** 독바에 딸린 창: 펼친 폴더와 「독바 설정」. */
const panelHost: PanelHost = {
  base: () => relay?.url ?? null, preload: path.join(__dirname, "..", "preload", "panel.js"), icon: iconPath(), glass, shelf, icons, settings: dockSettings, set: setDock,
  mode: () => shellMode.current, switchTo: (kind) => void shellMode.switchTo(kind), openApp: (name) => { popouts.open(name); },
  pick: (kind, into, window) => void pickForDock(kind, into, window), openMenu: (target, closed) => popUpMenu(stackMenu(target), closed),
  stackChanged: () => dock.changed(), alone: () => popouts.all().length === 0, say,
};
const stack: DockStack = new DockStack(panelHost);
const dockSettingsWindow: DockSettingsWindow = new DockSettingsWindow(panelHost);
const shellMode: ShellMode = new ShellMode({
  dock, mainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null), showMain, serverReady,
  save: (kind) => { saveDesktop({ shell: kind }); },
  changed: () => { if (shellMode.current === "desktop") stack.close(); refreshTrayMenu(); tellShell(); },
  say,
}, config.desktop?.shell ?? "desktop");
/** 지금 모드의 화면(본 창 또는 독바)을 보인다. */
const showShell = () => (config.mode ? shellMode.show() : openWizard());

function dockSettings(): Required<DockSettings> { return dockSettingsOf(config.desktop?.dock); }
/** 독바 설정을 바꾼다. null이면 모니터만 남기고 기본값으로 되돌린다. */
function setDock(change: DockSettings | null) {
  const { dock: before, ...desktop } = config.desktop ?? { autoLaunch: true, closeToTray: true };
  config = writeConfig({ ...config, desktop: { ...desktop, dock: change ? { ...before, ...change } : typeof before?.displayId === "number" ? { displayId: before.displayId } : {} } });
  dock.place();
  dock.changed();
  tellShell();
}
async function openDockSettings(focus?: { section: string; id?: string }) { if (await serverReady()) dockSettingsWindow.open(focus); }
/** 독바에 올릴 파일이나 폴더를 고르게 한다. */
async function pickForDock(kind: "file" | "folder", into: string | null = null, window?: BrowserWindow) {
  const options: Electron.OpenDialogOptions = { title: kind === "folder" ? "독바에 올릴 폴더" : "독바에 올릴 앱이나 파일", buttonLabel: "독바에 올리기", defaultPath: app.getPath("desktop"),
    properties: [kind === "folder" ? "openDirectory" : "openFile", "multiSelections", "dontAddToRecent"] };
  const { filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  if (filePaths.length) shelf.add({ paths: filePaths, into });
}
const shellState = () => ({ mode: shellMode.current, alwaysOnTop: dockSettings().alwaysOnTop, autoHide: dockSettings().autoHide });
/** 열려 있는 화면에 모드와 독바 설정을 알린다. */
function tellShell() {
  for (const window of relayWindows()) window.webContents.send("desktop:shell", shellState());
  dockSettingsWindow.tell();
}

/** 독바는 초점을 받지 않아, 제 창에 메뉴를 띄우면 바깥을 눌러도 닫히지 않는다. 트레이의 메뉴로 띄우면 닫힌다. */
function popUpMenu(items: MenuItemConstructorOptions[], closed: () => void, window?: BrowserWindow) {
  const menu = Menu.buildFromTemplate(items);
  menu.once("menu-will-close", closed);
  if (tray) tray.popUpContextMenu(menu); else menu.popup({ window });
}
/** 「폴더에 넣기」: 있는 폴더와 새 폴더 */
const groupMenu = (put: (group: string) => void, skip?: string): MenuItemConstructorOptions[] => {
  const groups = shelf.groups().filter(({ id }) => id !== skip);
  return [...groups.map(({ id, name }): MenuItemConstructorOptions => ({ label: name, click: () => put(id) })), ...(groups.length ? [{ type: "separator" } as const] : []), { label: "새 폴더", click: () => put(shelf.newGroup()) }];
};
/** 독바 아이콘의 오른쪽 메뉴. */
function dockItemMenu(target: DockTarget): MenuItemConstructorOptions[] {
  if ("app" in target) return dockAppMenu(target.app);
  const pin = shelf.find(target.pin);
  return pin ? pinMenu(pin) : dockMenu();
}
/** 독바에 올려 둔 것의 메뉴. */
function pinMenu(pin: DockPin): MenuItemConstructorOptions[] {
  const rename: MenuItemConstructorOptions = { label: "이름 바꾸기…", click: () => void openDockSettings({ section: "items", id: pin.id }) };
  const remove: MenuItemConstructorOptions = { label: "독바에서 빼기", click: () => shelf.remove(pin.id) };
  if (pin.kind === "app") return dockAppMenu(pin.app);
  if (pin.kind === "group") return [rename, { label: "폴더 풀기", enabled: pin.items.length > 0, click: () => shelf.ungroup(pin.id) }, { type: "separator" }, remove];
  return [
    { label: pin.kind === "folder" ? "탐색기에서 열기" : "열기", click: () => void shelf.open(pin.path, pin.name) },
    { label: "파일 위치 열기", click: () => shell.showItemInFolder(pin.path) },
    { type: "separator" },
    { label: "폴더에 넣기", submenu: groupMenu((group) => shelf.put(pin.id, group)) },
    rename, remove,
  ];
}
/** 펼친 폴더 안의 항목 메뉴. */
function stackMenu(target: StackTarget): MenuItemConstructorOptions[] {
  if ("path" in target) return [
    { label: "열기", click: () => void shelf.open(target.path) },
    { label: "파일 위치 열기", click: () => shell.showItemInFolder(target.path) },
    { type: "separator" },
    { label: "독바에 올리기", click: () => shelf.add({ paths: [target.path] }) },
  ];
  const { pin, group } = target;
  return [
    ...(pin.kind === "app" ? [{ label: "열기", click: () => { popouts.open(pin.app); } }] : [
      { label: "열기", click: () => void shelf.open(pin.path, pin.name) }, { label: "파일 위치 열기", click: () => shell.showItemInFolder(pin.path) }]),
    { type: "separator" },
    { label: "폴더에서 꺼내기", click: () => shelf.put(pin.id, null) },
    { label: "다른 폴더로 옮기기", submenu: groupMenu((to) => shelf.put(pin.id, to), group) },
    ...(pin.kind === "app" ? [] : [{ label: "독바에서 빼기", click: () => shelf.remove(pin.id) }]),
  ];
}

/** 독바 아이콘의 오른쪽 메뉴. */
function dockAppMenu(name: PopoutApp): MenuItemConstructorOptions[] {
  const window = popouts.get(name);
  return [
    { label: window ? "앞으로 가져오기" : "열기", enabled: !window || window.isMinimized() || !window.isFocused(), click: () => { popouts.open(name); } },
    { label: "최소화", enabled: Boolean(window && !window.isMinimized()), click: () => popouts.get(name)?.minimize() },
    { label: "닫기", enabled: Boolean(window), click: () => popouts.get(name)?.close() },
    { type: "separator" },
    { label: "창 자리 되돌리기", click: () => popouts.reset(name) },
    { type: "separator" },
    { label: "폴더에 넣기", submenu: groupMenu((group) => shelf.putApp(name, group)) },
    { label: "독바에서 빼기", click: () => setDock({ hidden: [...new Set([...dockSettings().hidden, name])] }) },
  ];
}
/** 독바의 Relay 단추와 빈 곳의 메뉴. */
function dockMenu(): MenuItemConstructorOptions[] {
  const { alwaysOnTop, autoHide, displayId, side } = dockSettings();
  const sides = [["bottom", "아래"], ["top", "위"], ["left", "왼쪽"], ["right", "오른쪽"]] as const;
  const displays = screen.getAllDisplays();
  const chosen = displays.find((display) => display.id === displayId)?.id ?? null;
  return [
    { label: "통합 화면으로 바꾸기", click: () => void shellMode.switchTo("desktop") },
    { label: "독바 설정…", click: () => void openDockSettings() },
    { type: "separator" },
    { label: "항상 위", type: "checkbox", checked: alwaysOnTop, click: () => setDock({ alwaysOnTop: !alwaysOnTop }) },
    { label: "자동 숨김", type: "checkbox", checked: autoHide, click: () => setDock({ autoHide: !autoHide }) },
    { label: "위치", submenu: sides.map(([value, label]): MenuItemConstructorOptions => ({ label, type: "radio", checked: side === value, click: () => setDock({ side: value }) })) },
    ...(displays.length > 1 ? [{ label: "모니터", submenu: [
      { label: "주 모니터", type: "radio", checked: chosen === null, click: () => setDock({ displayId: null }) },
      ...displays.map((display, index): MenuItemConstructorOptions => ({ label: `${index + 1}. ${display.label || "모니터"} (${display.size.width}×${display.size.height})`,
        type: "radio", checked: chosen === display.id, click: () => setDock({ displayId: display.id }) })),
    ] } satisfies MenuItemConstructorOptions] : []),
    { type: "separator" },
    { label: "바로 가기 추가…", click: () => void pickForDock("file") },
    { label: "PC 폴더 추가…", click: () => void pickForDock("folder") },
    { label: "새 폴더", click: () => { shelf.newGroup(); } },
    { type: "separator" },
    { label: "앱 창 모두 닫기", enabled: popouts.all().length > 0, click: () => { for (const window of popouts.all()) window.close(); } },
    { label: "설정…", click: () => { popouts.open("settings"); } },
    { label: "Relay 종료", click: quit },
  ];
}
function quit() { quitting = true; app.quit(); }
/** Relay 화면을 띄운 창: 본 창과 앱 창. */
const relayWindows = () => [mainWindow, ...popouts.all()].filter((window): window is BrowserWindow => Boolean(window && !window.isDestroyed()));
/** 이 요청을 보낸 Relay 창. 다른 창이나 창 안의 iframe이 보냈으면 없다. */
const senderWindow = (event: IpcMainEvent) => relayWindows().find((window) => event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);

async function boot() {
  app.setAppUserModelId("dev.relay.desktop");
  log("info", `Relay 앱 시작 (packaged=${app.isPackaged}, hidden=${hiddenStart}, data=${dataDirectory()})`);
  registerIpc();
  applyAutoLaunch(config.desktop ?? { autoLaunch: true, closeToTray: true });
  createTray();
  const setup = await ensureInstalled().catch((error) => { log("warn", `설치 건너뜀: ${(error as Error).message}`); return { exe: null, installed: false, output: "" }; });
  if (!setup.exe) { log("warn", "relay.exe를 찾지 못했습니다. 마법사에서 안내한다."); }
  if (!config.mode) { await openWizard(); return; }
  try {
    await startRelay();
    // 컴퓨터를 막 켰을 때는 화면이 늦게 뜬다.
    if (!hiddenStart || shellMode.current === "dock") await shellMode.show(30_000);
  } catch (error) {
    log("warn", "서버 시작 실패: 설정 창에서 포트를 확인하세요.");
    await openWizard();
    void dialog.showMessageBox(wizardWindow!, { type: "warning", message: "로컬 서버를 시작하지 못했습니다.", detail: (error as Error).message });
  }
}

function clearExitRecovery() {
  if (!exitRecoveryTimer) return;
  clearTimeout(exitRecoveryTimer);
  exitRecoveryTimer = null;
}

/** 창이 현재 로컬 Relay 주소에 정상적으로 올라가 있는지 본다(빈 창·chrome-error:// 등을 가린다). */
function isOnRelayUrl(window: BrowserWindow, baseUrl: string): boolean {
  const current = window.webContents.getURL();
  return Boolean(current) && (current === baseUrl || current.startsWith(`${baseUrl}/`) || current.startsWith(`${baseUrl}?`));
}

/** 앱이 띄운 relay.exe가 예기치 않게 종료되면 잠시 뒤(install-cli --reload와 겹치지 않게) 상태를 확인해 꺼져 있으면 자동 복구한다. */
function scheduleExitRecovery(exited: RelayProcess) {
  clearExitRecovery();
  if (quitting || !config.mode || relay !== exited) return;
  exitRecoveryTimer = setTimeout(() => { void recoverAfterExit(exited); }, 3000);
}

async function recoverAfterExit(exited: RelayProcess) {
  exitRecoveryTimer = null;
  if (quitting || !config.mode || relay !== exited) return;
  const found = await probe(exited.url);
  if (found.kind === "relay") {
    // CLI 설치 스크립트 등이 새 relay.exe로 교체해 띄워 둔 상태다.
    exited.external = true;
    log("info", `교체된 로컬 서버를 감지했습니다 (PID ${found.pid})`);
    broadcast(await currentStatus());
    await reconnectWindows(exited.url);
    return;
  }
  if (found.kind !== "none") return;
  log("warn", "로컬 서버가 종료되어 자동으로 다시 시작합니다.");
  try {
    await ensureRelayRunning();
    if (relay) await reconnectWindows(relay.url);
  } catch (error) {
    log("warn", `로컬 서버 자동 복구 실패: ${(error as Error).message}`);
  }
}

async function startRelay(): Promise<RelayStatus> {
  clearExitRecovery();
  const { installedExe } = await import("./relay");
  const exe = installedExe();
  if (!exe) throw new Error("설치된 relay.exe가 없습니다. 앱을 다시 설치하거나 npm run build 뒤 scripts/install-cli.ps1을 실행하세요.");
  const next = new RelayProcess(exe, dataDirectory(), config.webPort, () => scheduleExitRecovery(next));
  relay = next;
  await next.start();
  const status = await currentStatus();
  broadcast(status);
  return status;
}

/** 로컬 relay 서버가 실제로 듣고 있는지 확인하고, 꺼져 있으면 다시 띄운다. 동시 호출은 하나로 합친다. */
async function ensureRelayRunning(): Promise<RelayStatus> {
  if (startingRelay) return startingRelay;
  const run = (async () => {
    if (relay) {
      const found = await probe(relay.url);
      if (found.kind === "relay") return currentStatus();
      log("warn", `로컬 서버(${relay.url}) 응답 없음(${found.kind}) — 다시 시작합니다.`);
    }
    return startRelay();
  })();
  startingRelay = run;
  try { return await run; }
  finally { if (startingRelay === run) startingRelay = null; }
}

async function loadMainUrl(window: BrowserWindow, allowRecover = true): Promise<void> {
  if (!relay || window.isDestroyed()) return;
  const target = `${relay.url}/`;
  try {
    await window.loadURL(target);
    if (!window.isDestroyed() && isOnRelayUrl(window, relay.url)) mainLoadFailed = false;
  } catch (error) {
    const code = (error as { code?: string; errno?: number }).code;
    const errno = (error as { errno?: number }).errno;
    if (code === "ERR_ABORTED" || errno === -3) return;
    mainLoadFailed = true;
    log("warn", `본 화면 로드 실패: ${(error as Error).message}`);
    if (allowRecover && !window.isDestroyed()) await recoverMainWindow(window);
  }
}

/** 본 창 로드 실패 시 로컬 서버를 다시 확인·기동하고 1회 자동 재로드한다. */
async function recoverMainWindow(window: BrowserWindow): Promise<void> {
  if (recoveringMain) return recoveringMain;
  const run = (async () => {
    try {
      await ensureRelayRunning();
      if (!window.isDestroyed() && relay) {
        await loadMainUrl(window, false);
        if (!window.isDestroyed() && isOnRelayUrl(window, relay.url)) {
          mainLoadFailed = false;
          log("info", "본 화면 자동 복구 완료");
          return;
        }
      }
    } catch (error) {
      log("warn", `본 화면 자동 복구 실패: ${(error as Error).message}`);
      await openWizard();
      if (wizardWindow && !wizardWindow.isDestroyed()) {
        void dialog.showMessageBox(wizardWindow, { type: "warning", message: "로컬 서버에 연결하지 못했습니다.", detail: (error as Error).message });
      }
    }
  })();
  recoveringMain = run;
  try { return await run; }
  finally { if (recoveringMain === run) recoveringMain = null; }
}

/** 서버가 꺼진 사이 화면을 잃은 Relay 창(본 창·앱 창·독바)을 다시 잇는다. */
async function reconnectWindows(base: string) {
  const main = mainWindow && !mainWindow.isDestroyed() && (mainLoadFailed || !isOnRelayUrl(mainWindow, base)) ? loadMainUrl(mainWindow, false) : undefined;
  await Promise.all([main, popouts.reconnect(base, (window) => isOnRelayUrl(window, base)), dock.reconnect(base), stack.reconnect(base), dockSettingsWindow.reconnect(base)]);
}

/** 서버 주소가 바뀌었을 때 본 창 말고 모두 다시 잇는다. */
const reconnectAll = (base: string) => Promise.all([popouts.reconnect(base), dock.reconnect(base, true), stack.reconnect(base), dockSettingsWindow.reconnect(base)]);

async function currentStatus(): Promise<RelayStatus> {
  const url = `http://127.0.0.1:${config.webPort}`;
  const found = await probe(url);
  const { installedExe } = await import("./relay");
  return { dataDirectory: dataDirectory(), remote: found.remote ?? null, running: found.kind === "relay", external: relay?.external ?? false, url, pid: found.pid, mode: config.mode ?? null,
    remoteUrl: config.mode === "remote" ? config.remote?.url ?? null : null, appVersion: found.appVersion, build: found.build, exe: installedExe() };
}

function broadcast(status: RelayStatus) {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send("relay:status", status);
}

/** 서버가 듣고 있게 한다. 아직 설정하지 않았거나 켜지 못하면 설정 창을 띄우고 거짓을 돌려준다. */
async function serverReady(): Promise<boolean> {
  if (!config.mode) { await openWizard(); return false; }
  try {
    await ensureRelayRunning();
    return true;
  } catch (error) {
    log("warn", `화면 열기 전 서버 복구 실패: ${(error as Error).message}`);
    await openWizard();
    if (wizardWindow && !wizardWindow.isDestroyed()) {
      void dialog.showMessageBox(wizardWindow, { type: "warning", message: "로컬 서버를 시작하지 못했습니다.", detail: (error as Error).message });
    }
    return false;
  }
}

async function showMain() {
  if (!await serverReady()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    bringToFront(mainWindow);
    if (relay && (mainLoadFailed || !isOnRelayUrl(mainWindow, relay.url))) await loadMainUrl(mainWindow);
    return;
  }
  mainLoadFailed = false;
  const window = new BrowserWindow({
    width: 1280, height: 820, minWidth: 760, minHeight: 520, show: false, title: "Relay", icon: iconPath(), backgroundColor: "#111318",
    autoHideMenuBar: true,
    titleBarStyle: "hidden", titleBarOverlay: { color: "#1e1e20", symbolColor: "#f5f5f7", height: 32 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: shellPreload() },
  });
  mainWindow = window;
  window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
  window.on("close", (event) => {
    if (quitting || shellMode.switching || !(config.desktop?.closeToTray ?? true)) return;
    event.preventDefault();
    window.hide();
  });
  window.on("closed", () => { if (mainWindow === window) { mainWindow = null; mainLoadFailed = false; } if (!shellMode.switching && !(config.desktop?.closeToTray ?? true)) app.quit(); });
  popouts.handleNewWindows(window);
  popouts.askBeforeLeaving(window);
  window.webContents.on("did-finish-load", () => {
    if (relay && !window.isDestroyed() && isOnRelayUrl(window, relay.url)) mainLoadFailed = false;
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || quitting) return;
    mainLoadFailed = true;
    log("warn", `본 화면 로드 오류 (${errorCode} ${errorDescription}: ${validatedURL})`);
    if (!recoveringMain && !window.isDestroyed()) void recoverMainWindow(window);
  });
  await loadMainUrl(window);
}

const shellPreload = () => path.join(__dirname, "..", "preload", "shell.js");
/** 바깥 링크는 기본 브라우저로 열고 앱 안에 창을 만들지 않는다. */
function openExternal(url: string): WindowOpenHandlerResponse {
  if (/^https?:/.test(url)) void shell.openExternal(url);
  return { action: "deny" };
}

async function openWizard() {
  if (wizardWindow && !wizardWindow.isDestroyed()) { wizardWindow.show(); wizardWindow.focus(); return; }
  wizardWindow = new BrowserWindow({
    width: 760, height: 680, minWidth: 640, minHeight: 560, title: "Relay 설정", icon: iconPath(), backgroundColor: "#0f1115", autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "..", "preload", "index.js") },
  });
  wizardWindow.once("ready-to-show", () => wizardWindow?.show());
  wizardWindow.on("closed", () => { wizardWindow = null; if (!config.mode && !mainWindow) app.quit(); });
  await wizardWindow.loadFile(path.join(__dirname, "..", "renderer", "wizard.html"));
}

function createTray() {
  try {
    const image = nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 });
    tray = new Tray(image);
    tray.setToolTip("Relay");
    refreshTrayMenu();
    tray.on("double-click", () => void showShell());
  } catch (error) { log("warn", `트레이를 만들 수 없습니다: ${(error as Error).message}`); }
}

function refreshTrayMenu() {
  if (!tray) return;
  const modeLabel = config.mode === "remote" ? `원격 · ${config.remote?.url.replace(/^https?:\/\//, "") ?? ""}` : config.mode === "local" ? "로컬 (이 PC)" : "설정 전";
  const docked = shellMode.current === "dock";
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Relay 열기", click: () => void showShell() },
    // 독바에는 키보드로 초점을 둘 수 없으므로 여기서도 앱을 연다.
    ...(docked && dock.apps.length ? [{ label: "앱 열기", submenu: dock.apps.map(({ id, title }) => ({ label: title, click: () => { popouts.open(id); } })) }] : []),
    { label: docked ? "통합 화면으로 바꾸기" : "독바 분리 모드로 바꾸기", enabled: Boolean(config.mode), click: () => void shellMode.switchTo(docked ? "desktop" : "dock") },
    { label: "독바 설정…", enabled: Boolean(config.mode), click: () => void openDockSettings() },
    { label: `모드: ${modeLabel}`, enabled: false },
    { type: "separator" },
    { label: "설정…", click: () => void openWizard() },
    { label: "서버 다시 시작", click: () => void restartRelay() },
    { label: "outbox 전송", enabled: config.mode === "remote", click: () => { void runMaintenance(["outbox", "flush", "--json"]).then(result => {
      tray?.displayBalloon({ title: "Relay", content: result.ok ? "전송 대기열을 확인했습니다. 설정 창에서 남은 건수를 확인하세요." : "전송하지 못했습니다. 설정 창에서 연결을 확인하세요." });
    }); } },
    { label: "로그 폴더 열기", click: () => void shell.showItemInFolder(logFile()) },
    { type: "separator" },
    { label: "종료", click: quit },
  ]));
}

async function restartRelay(): Promise<RelayStatus> {
  clearExitRecovery();
  let status: RelayStatus;
  if (!relay) {
    status = await startRelay();
  } else {
    const found = await relay.reload();
    if (found.kind !== "relay") await startRelay();
    status = await currentStatus();
    broadcast(status);
  }
  await reconnectWindows(status.url);
  return status;
}

const startsWithPc = () => config.desktop?.autoLaunch ?? true;

/** 앱 설정을 저장하고, 열려 있는 화면들의 「PC를 켤 때 Relay 켜기」를 맞춘다. */
function saveDesktop(input: Partial<DesktopConfig>) {
  const desktop = { ...(config.desktop ?? { autoLaunch: true, closeToTray: true }), ...input };
  config = writeConfig({ ...config, desktop });
  applyAutoLaunch(desktop);
  for (const window of relayWindows()) window.webContents.send("desktop:startup", startsWithPc());
  return config;
}

function applyAutoLaunch(desktop: DesktopConfig) {
  if (!app.isPackaged || process.env.RELAY_DESKTOP_NO_INSTALL) return;
  app.setLoginItemSettings({ openAtLogin: desktop.autoLaunch, openAsHidden: true, args: ["--hidden"] });
}

async function runMaintenance(args: string[]): Promise<MigrateResult> {
  const { installedExe } = await import("./relay");
  const exe = installedExe();
  if (!exe) return { ok: false, output: "relay.exe를 찾지 못했습니다." };
  const runner = relay ?? new RelayProcess(exe, dataDirectory(), config.webPort);
  try { return { ok: true, output: (await runner.run(args)).trim() }; }
  catch (error) { return { ok: false, output: (error as Error).message }; }
}

/** 알림을 눌렀다. 통합 화면이면 본 창에서, 독바 분리 모드면 블루프린트 창에서 그 답을 연다. */
async function openInbox(id: string) {
  let target: BrowserWindow | null;
  if (shellMode.current === "dock") {
    target = await serverReady() ? popouts.open("blueprint") : null;
    if (target) await popouts.loaded(target);
  } else {
    await showMain();
    target = mainWindow;
  }
  if (id && target && !target.isDestroyed()) target.webContents.send("desktop:open-inbox", id);
}

function registerIpc() {
  // 화면이 제 창의 바탕을 비울지 묻는다.
  ipcMain.on("window:glass", (event) => {
    if (glass && popouts.all().some((window) => event.sender === window.webContents)) event.sender.send("window:glass");
  });
  ipcMain.on("window:appearance", (event, appearance: { color?: unknown; dark?: unknown; theme?: unknown } | null) => {
    // 본 창과 별도 창만 제 창 조작 버튼 색을 바꾼다.
    const target = senderWindow(event);
    if (!target) return;
    if (!appearance || typeof appearance.color !== "string" || !/^#[\da-f]{6}$/i.test(appearance.color) || typeof appearance.dark !== "boolean") return;
    target.setTitleBarOverlay({ color: isGlass(target) ? CLEAR : appearance.color, symbolColor: appearance.dark ? "#f5f5f7" : "#1d1d1f" });
    // 유리의 밝기는 Windows가 앱의 테마를 보고 정한다. 화면에서 고른 테마를 따르게 한다.
    const { theme } = appearance;
    if (isGlass(target) && (theme === "dark" || theme === "light" || theme === "system") && nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
  });
  // 화면의 봇 설정이 「PC를 켤 때 Relay 켜기」를 읽고(값 없음) 바꾼다(참·거짓). 그 밖의 앱 설정은 본 화면에 열지 않는다.
  ipcMain.on("desktop:startup", (event, on?: unknown) => {
    if (!senderWindow(event)) return;
    if (typeof on === "boolean") saveDesktop({ autoLaunch: on });
    else event.sender.send("desktop:startup", startsWithPc());
  });
  // 화면의 설정이 화면 모드와 독바 설정을 읽고(값 없음) 바꾼다.
  ipcMain.on("desktop:shell", (event, change?: { mode?: unknown; alwaysOnTop?: unknown; autoHide?: unknown; settings?: unknown } | null) => {
    if (!senderWindow(event)) return;
    if (!change || typeof change !== "object") { event.sender.send("desktop:shell", shellState()); return; }
    const { mode, alwaysOnTop, autoHide } = change;
    if (typeof alwaysOnTop === "boolean" || typeof autoHide === "boolean") {
      setDock({ ...(typeof alwaysOnTop === "boolean" ? { alwaysOnTop } : {}), ...(typeof autoHide === "boolean" ? { autoHide } : {}) });
    }
    if (mode === "desktop" || mode === "dock") void shellMode.switchTo(mode);
    if (change.settings === true) void openDockSettings();
  });
  // 화면의 「창 배치 초기화」. 함께 온 앱 목록의 크기로 되돌린다.
  ipcMain.on("desktop:reset-windows", (event, apps: unknown) => {
    if (!senderWindow(event)) return;
    popouts.learn(dockApps(apps));
    popouts.reset();
  });
  ipcMain.on("desktop:notify", (event, payload: { id?: unknown; title?: unknown; body?: unknown } | null) => {
    if ((!senderWindow(event) && !dock.sent(event)) || !Notification.isSupported()) return;
    if (!payload || typeof payload.title !== "string" || !payload.title.trim()) return;
    const title = payload.title.trim().slice(0, 160);
    const body = typeof payload.body === "string" ? payload.body.trim().slice(0, 400) : "";
    const id = typeof payload.id === "string" ? payload.id.trim().slice(0, 120) : "";
    const note = new Notification({ title, body, icon: iconPath() });
    activeNotifications.add(note);
    note.on("close", () => { activeNotifications.delete(note); });
    note.on("click", () => {
      activeNotifications.delete(note);
      void openInbox(id);
    });
    note.show();
  });
  const handle = (channel: string, listener: (...args: any[]) => unknown) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!wizardWindow || event.sender !== wizardWindow.webContents || event.senderFrame !== wizardWindow.webContents.mainFrame) throw new Error("설정 창에서만 사용할 수 있습니다.");
      return listener(event, ...args);
    });
  };
  handle("config:get", () => config);
  handle("folder:open", async (_event, kind: string) => {
    if (kind !== "data" && kind !== "logs") throw new Error("열 폴더를 확인하세요.");
    const error = await shell.openPath(kind === "data" ? dataDirectory() : path.dirname(logFile()));
    if (error) throw new Error(error);
  });
  handle("integration:install", (_event, kind: string) => {
    if (kind !== "hooks" && kind !== "skills") throw new Error("설치할 연동을 확인하세요.");
    return runMaintenance([kind === "hooks" ? "install-hooks" : "install-skills", "--json"]);
  });
  handle("outbox:flush", async () => {
    if (config.mode !== "remote") return { ok: false, output: "원격 모드에서만 전송 대기열을 사용합니다." };
    const result = await runMaintenance(["outbox", "flush", "--json"]);
    broadcast(await currentStatus());
    return result;
  });
  handle("config:set-port", async (_event, port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("포트는 1~65535 정수로 입력하세요.");
    if (port === config.webPort) return config;
    if ((await probe(`http://127.0.0.1:${port}`)).kind !== "none") throw new Error(`포트 ${port}는 이미 사용 중입니다. 다른 포트를 입력하세요.`);
    const previous = config;
    const wasRunning = (await probe(`http://127.0.0.1:${config.webPort}`)).kind === "relay";
    clearExitRecovery();
    relay?.markStopping();
    if (wasRunning && relay) await relay.run(["web", "--close", "--port", String(config.webPort)]);
    relay = null;
    try {
      config = writeConfig({ ...config, webPort: port });
      if (config.mode) await startRelay();
      if (mainWindow) await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
      await reconnectAll(`http://127.0.0.1:${port}`);
      return config;
    } catch (error) {
      await (relay as RelayProcess | null)?.stop().catch(() => {});
      config = writeConfig(previous);
      relay = null;
      if (wasRunning) await startRelay().catch(() => {});
      if (mainWindow) await mainWindow.loadURL(`http://127.0.0.1:${previous.webPort}/`).catch(() => {});
      await reconnectAll(`http://127.0.0.1:${previous.webPort}`);
      throw error;
    }
  });
  handle("device:default-name", () => defaultDeviceName());
  handle("remote:test", (_event, input: { url: string; token: string; deviceName: string }): Promise<ConnectionReport> => testConnection(input));
  handle("config:save-mode", async (_event, input: { mode: Mode; remote?: RemoteConfig }) => {
    if (input.mode !== "local" && input.mode !== "remote") throw new Error("저장 모드를 확인하세요.");
    if (input.mode === "remote") {
      if (!input.remote?.url || !input.remote.token) throw new Error("원격 서버 주소와 토큰이 필요합니다.");
      input.remote.url = normalizeUrl(input.remote.url);
    }
    assertModeChange(config, input.mode);
    config = writeConfig({ ...config, mode: input.mode, remote: input.mode === "remote" ? input.remote : undefined });
    log("info", `모드 저장: ${config.mode}`);
    refreshTrayMenu();
    if (relay) await restartRelay();
    else { const status = await startRelay(); if (status.external) await restartRelay(); }
    return config;
  });
  handle("config:set-desktop", (_event, input: Partial<DesktopConfig>) => {
    return saveDesktop(input);
  });
  handle("relay:status", () => currentStatus());
  handle("relay:restart", () => restartRelay());
  handle("migrate:run", async (_event, input: { dryRun: boolean }): Promise<MigrateResult> => {
    const { installedExe } = await import("./relay");
    const exe = installedExe();
    if (!exe) return { ok: false, output: "relay.exe를 찾지 못했습니다." };
    const runner = relay ?? new RelayProcess(exe, dataDirectory(), config.webPort);
    try {
      const output = await runner.run(["migrate", "--to-remote", ...(input.dryRun ? ["--dry-run"] : []), "--json"], 10 * 60_000);
      return { ok: true, output: output.trim() };
    } catch (error) { return { ok: false, output: (error as Error).message }; }
  });
  handle("window:open-main", async () => { await showShell(); wizardWindow?.close(); });
}

app.on("window-all-closed", () => { /* 트레이에 남는다 */ });
app.on("before-quit", () => { quitting = true; clearExitRecovery(); icons.close(); });
app.on("will-quit", (event) => {
  clearExitRecovery();
  if (!relay || relay.external || config.desktop?.keepServerRunning) return;
  event.preventDefault();
  relay.stop().finally(() => { relay = null; app.quit(); });
});
