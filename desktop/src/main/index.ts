import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, screen, shell, Tray, type WindowOpenHandlerResponse } from "electron";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConnectionReport, DesktopConfig, MigrateResult, Mode, RelayConfig, RelayStatus, RemoteConfig } from "../shared/types";
import { dataDirectory, defaultDeviceName, normalizeUrl, readConfig, writeConfig } from "./config";
import { log, logFile } from "./log";
import { probe, RelayProcess } from "./relay";
import { testConnection } from "./remote";
import { ensureInstalled } from "./setup";
import { CLEAR, popoutAppId, popoutAppOf, popoutOptions, popoutUrl, supportsGlass, visibleBounds, type PopoutApp } from "./popout";

/**
 * Relay Windows 앱.
 *  - 처음 실행(설정에 mode 없음): 마법사 창에서 로컬/원격을 고르고 연결을 확인한 뒤 저장한다.
 *  - 그 뒤: relay.exe 웹 서버를 켜고 http://127.0.0.1:<포트> 화면을 창에 띄운다. 창을 닫으면 트레이로 내려간다.
 *  - 로그인 때 `--hidden`으로 조용히 시작해 트레이만 둔다(설정에서 끌 수 있음).
 */
const hiddenStart = process.argv.includes("--hidden");
let config: RelayConfig = readConfig();
let relay: RelayProcess | null = null;
let mainWindow: BrowserWindow | null = null;
/** 화면이 바탕화면 밖으로 띄운 앱 창(메모 등). 앱마다 하나만 두고, 다시 열면 그 창을 앞으로 가져온다. */
const popouts = new Map<PopoutApp, BrowserWindow>();
/** 별도 창의 유리 너머로 창 뒤의 실제 배경이 비치는지(Windows 11). 아니면 화면이 Relay 배경화면을 깐다. */
const glass = supportsGlass(process.platform, os.release());
const isGlass = (window: BrowserWindow) => glass && [...popouts.values()].includes(window);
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
else {
  app.on("second-instance", () => { void showMain(); });
  app.whenReady().then(boot).catch((error) => { log("error", `시작 실패: ${(error as Error).stack ?? error}`); dialog.showErrorBox("Relay", (error as Error).message); app.quit(); });
}

const resourcePath = (name: string) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.resolve(app.getAppPath(), "resources", name));
const iconPath = () => resourcePath("icon.png");
/** 별도 창 앱의 아이콘(예: 메모). 동봉하지 못했으면 Relay 아이콘을 쓴다. */
const popoutIconPath = (popout: PopoutApp) => { const file = resourcePath(`${popout}.png`); return existsSync(file) ? file : iconPath(); };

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
    if (!hiddenStart) await showMain();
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
    if (mainWindow && !mainWindow.isDestroyed() && (mainLoadFailed || !isOnRelayUrl(mainWindow, exited.url))) {
      await loadMainUrl(mainWindow, false);
    }
    return;
  }
  if (found.kind !== "none") return;
  log("warn", "로컬 서버가 종료되어 자동으로 다시 시작합니다.");
  try {
    await ensureRelayRunning();
    if (mainWindow && !mainWindow.isDestroyed() && relay && (mainLoadFailed || !isOnRelayUrl(mainWindow, relay.url))) {
      await loadMainUrl(mainWindow, false);
    }
    if (relay) await reloadFailedPopouts(relay.url);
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

async function reloadFailedPopouts(base: string) {
  await Promise.all([...popouts].map(([popout, child]) => (
    child.isDestroyed() || isOnRelayUrl(child, base) ? undefined : child.loadURL(popoutUrl(popout, base)).catch(() => {})
  )));
}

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

async function showMain() {
  if (!config.mode) { await openWizard(); return; }
  try {
    await ensureRelayRunning();
  } catch (error) {
    log("warn", `본 화면 열기 전 서버 복구 실패: ${(error as Error).message}`);
    await openWizard();
    if (wizardWindow && !wizardWindow.isDestroyed()) {
      void dialog.showMessageBox(wizardWindow, { type: "warning", message: "로컬 서버를 시작하지 못했습니다.", detail: (error as Error).message });
    }
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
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
    if (quitting || !(config.desktop?.closeToTray ?? true)) return;
    event.preventDefault();
    window.hide();
  });
  window.on("closed", () => { if (mainWindow === window) { mainWindow = null; mainLoadFailed = false; } if (!(config.desktop?.closeToTray ?? true)) app.quit(); });
  handleNewWindows(window);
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
/** 본 창과 별도 창이 새 창을 여는 방식. 별도 창에서도 다른 앱을 별도 창으로 띄운다(채팅 창에서 메모 열기). */
function handleNewWindows(window: BrowserWindow) {
  window.webContents.setWindowOpenHandler(({ url }) => openFromPage(url));
  window.webContents.on("did-create-window", (child, { url }) => adoptPopout(child, url));
}
/** 화면이 연 창: 같은 서버의 별도 창 주소면 앱 창으로 만들고(이미 있으면 앞으로 가져온다), 나머지는 바깥 링크로 연다.
 *  연 창을 닫아도 남는다(채팅 창에서 연 메모가 채팅 창과 함께 닫히지 않는다). */
function openFromPage(url: string): WindowOpenHandlerResponse {
  const popout = relay ? popoutAppOf(url, relay.url) : null;
  if (!popout) return openExternal(url);
  const existing = popouts.get(popout);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show(); existing.focus();
    return { action: "deny" };
  }
  return { action: "allow", outlivesOpener: true, overrideBrowserWindowOptions: popoutOptions(popout, popoutIconPath(popout), shellPreload(), glass) };
}
/** 새로 만든 별도 창을 맡는다. 마지막에 둔 모니터가 빠졌으면 본 창이 있는 모니터 가운데로 옮긴다. */
function adoptPopout(child: BrowserWindow, url: string) {
  const popout = relay ? popoutAppOf(url, relay.url) : null;
  if (!popout) { child.destroy(); return; }
  popouts.set(popout, child);
  // 화면이 연 창은 웹 화면이 먼저 만들어져 창의 바탕 설정이 닿지 않을 수 있다. 다시 정한다.
  if (glass) { child.setBackgroundColor(CLEAR); child.setBackgroundMaterial("acrylic"); }
  // 작업 표시줄에서 Relay 본 창 묶음과 떨어져 그 앱(메모) 아이콘·이름으로 따로 보인다.
  if (process.platform === "win32") child.setAppDetails({ appId: popoutAppId(popout) });
  const fallback = screen.getDisplayMatching(mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : child.getBounds()).workArea;
  const moved = visibleBounds(child.getBounds(), screen.getAllDisplays().map((display) => display.workArea), fallback);
  if (moved) child.setBounds(moved);
  handleNewWindows(child);
  child.on("closed", () => {
    if (popouts.get(popout) === child) popouts.delete(popout);
    // 창이 사라지는 도중에 테마를 바꾸면 Electron이 없어진 창의 제목 표시줄까지 다시 칠하려다 앱이 죽는다. 다 사라진 뒤에 되돌린다.
    if (glass) setImmediate(() => { if (!popouts.size && !quitting) nativeTheme.themeSource = "system"; });
  });
}
/** 서버 포트가 바뀌면 떠 있는 별도 창도 새 주소로 다시 연다. */
async function reloadPopouts(base: string) {
  await Promise.all([...popouts].map(([popout, child]) => (child.isDestroyed() ? undefined : child.loadURL(popoutUrl(popout, base)).catch(() => {}))));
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
    tray.on("double-click", () => void showMain());
  } catch (error) { log("warn", `트레이를 만들 수 없습니다: ${(error as Error).message}`); }
}

function refreshTrayMenu() {
  if (!tray) return;
  const modeLabel = config.mode === "remote" ? `원격 · ${config.remote?.url.replace(/^https?:\/\//, "") ?? ""}` : config.mode === "local" ? "로컬 (이 PC)" : "설정 전";
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Relay 열기", click: () => void showMain() },
    { label: `모드: ${modeLabel}`, enabled: false },
    { type: "separator" },
    { label: "설정…", click: () => void openWizard() },
    { label: "서버 다시 시작", click: () => void restartRelay() },
    { label: "outbox 전송", enabled: config.mode === "remote", click: () => { void runMaintenance(["outbox", "flush", "--json"]).then(result => {
      tray?.displayBalloon({ title: "Relay", content: result.ok ? "전송 대기열을 확인했습니다. 설정 창에서 남은 건수를 확인하세요." : "전송하지 못했습니다. 설정 창에서 연결을 확인하세요." });
    }); } },
    { label: "로그 폴더 열기", click: () => void shell.showItemInFolder(logFile()) },
    { type: "separator" },
    { label: "종료", click: () => { quitting = true; app.quit(); } },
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
  if (mainWindow && !mainWindow.isDestroyed() && (mainLoadFailed || !isOnRelayUrl(mainWindow, status.url))) {
    await loadMainUrl(mainWindow, false);
  }
  await reloadFailedPopouts(status.url);
  return status;
}

const startsWithPc = () => config.desktop?.autoLaunch ?? true;

/** 앱 설정을 저장하고, 열려 있는 화면들의 「PC를 켤 때 Relay 켜기」를 맞춘다. */
function saveDesktop(input: Partial<DesktopConfig>) {
  const desktop = { ...(config.desktop ?? { autoLaunch: true, closeToTray: true }), ...input };
  config = writeConfig({ ...config, desktop });
  applyAutoLaunch(desktop);
  for (const window of [mainWindow, ...popouts.values()]) if (window && !window.isDestroyed()) window.webContents.send("desktop:startup", startsWithPc());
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

function registerIpc() {
  // 화면이 제 창의 바탕을 비울지 묻는다.
  ipcMain.on("window:glass", (event) => {
    const asking = [...popouts.values()].find((window) => !window.isDestroyed() && event.sender === window.webContents);
    if (asking && isGlass(asking)) event.sender.send("window:glass");
  });
  ipcMain.on("window:appearance", (event, appearance: { color?: unknown; dark?: unknown; theme?: unknown } | null) => {
    // 본 창과 별도 창만 제 창 조작 버튼 색을 바꾼다.
    const target = [mainWindow, ...popouts.values()].find((window) => window && !window.isDestroyed()
      && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
    if (!target) return;
    if (!appearance || typeof appearance.color !== "string" || !/^#[\da-f]{6}$/i.test(appearance.color) || typeof appearance.dark !== "boolean") return;
    target.setTitleBarOverlay({ color: isGlass(target) ? CLEAR : appearance.color, symbolColor: appearance.dark ? "#f5f5f7" : "#1d1d1f" });
    // 유리의 밝기는 Windows가 앱의 테마를 보고 정한다. 화면에서 고른 테마를 따르게 한다.
    const { theme } = appearance;
    if (isGlass(target) && (theme === "dark" || theme === "light" || theme === "system") && nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
  });
  // 화면의 봇 설정이 「PC를 켤 때 Relay 켜기」를 읽고(값 없음) 바꾼다(참·거짓). 그 밖의 앱 설정은 본 화면에 열지 않는다.
  ipcMain.on("desktop:startup", (event, on?: unknown) => {
    const allowed = [mainWindow, ...popouts.values()].some((window) => window && !window.isDestroyed()
      && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
    if (!allowed) return;
    if (typeof on === "boolean") saveDesktop({ autoLaunch: on });
    else event.sender.send("desktop:startup", startsWithPc());
  });
  ipcMain.on("desktop:notify", (event, payload: { id?: unknown; title?: unknown; body?: unknown } | null) => {
    const allowed = [mainWindow, ...popouts.values()].some((window) => window && !window.isDestroyed()
      && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame);
    if (!allowed || !Notification.isSupported()) return;
    if (!payload || typeof payload.title !== "string" || !payload.title.trim()) return;
    const title = payload.title.trim().slice(0, 160);
    const body = typeof payload.body === "string" ? payload.body.trim().slice(0, 400) : "";
    const id = typeof payload.id === "string" ? payload.id.trim().slice(0, 120) : "";
    const note = new Notification({ title, body, icon: iconPath() });
    activeNotifications.add(note);
    note.on("close", () => { activeNotifications.delete(note); });
    note.on("click", () => {
      activeNotifications.delete(note);
      void showMain().then(() => {
        if (id && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:open-inbox", id);
      });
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
      await reloadPopouts(`http://127.0.0.1:${port}`);
      return config;
    } catch (error) {
      await (relay as RelayProcess | null)?.stop().catch(() => {});
      config = writeConfig(previous);
      relay = null;
      if (wasRunning) await startRelay().catch(() => {});
      if (mainWindow) await mainWindow.loadURL(`http://127.0.0.1:${previous.webPort}/`).catch(() => {});
      await reloadPopouts(`http://127.0.0.1:${previous.webPort}`);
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
  handle("window:open-main", async () => { await showMain(); wizardWindow?.close(); });
}

app.on("window-all-closed", () => { /* 트레이에 남는다 */ });
app.on("before-quit", () => { quitting = true; clearExitRecovery(); });
app.on("will-quit", (event) => {
  clearExitRecovery();
  if (!relay || relay.external || config.desktop?.keepServerRunning) return;
  event.preventDefault();
  relay.stop().finally(() => { relay = null; app.quit(); });
});
