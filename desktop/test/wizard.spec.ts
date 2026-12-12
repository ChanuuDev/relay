import { test, expect, _electron as electron, type ElectronApplication } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import type { DesktopApi } from "../src/shared/types";

declare global { interface Window { relayDesktop: DesktopApi } }

let app: ElectronApplication | undefined;
let directory: string;
let remoteServer: ChildProcess | undefined;
const root = path.resolve(__dirname, "../..");
test.beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "relay-desktop-test-"));
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  await new Promise<void>(resolve => server.close(() => resolve()));
  writeFileSync(path.join(directory, "config.json"), JSON.stringify({ schemaVersion: 1, webPort: address.port }));
  app = await electron.launch({ args: [path.join(root, "desktop"), `--user-data-dir=${path.join(directory, "electron")}`], env: { ...process.env,
    RELAY_USER_HOME: path.join(directory, "home"), CODEX_HOME: path.join(directory, "home/.codex"), GROK_HOME: path.join(directory, "home/.grok"),
    RELAY_DATA_DIR: directory, RELAY_ALLOW_HTTP: "1", RELAY_DESKTOP_NO_INSTALL: "1", RELAY_DESKTOP_RELAY_EXE: path.join(root, "dist", "relay.exe") } });
});
test.afterEach(async () => {
  // 외부 relay가 Windows의 DevTools 파이프를 잠시 상속할 수 있으므로 실제 앱 종료를 먼저 확인하고 서버를 정리한다.
  const child = app?.process();
  const closing = app?.close();
  if (child) await expect.poll(() => child.exitCode, { timeout: 10_000 }).not.toBeNull();
  await promisify(execFile)(path.join(root, "dist/relay.exe"), ["web", "--close", "--data-dir", directory], { windowsHide: true, timeout: 10_000, env: { ...process.env, RELAY_ALLOW_HTTP: "1" } }).catch(() => {});
  await closing;
  if (remoteServer) {
    const child = remoteServer; remoteServer = undefined;
    if (child.exitCode === null) {
      const ended = new Promise<void>(resolve => child.once("exit", () => resolve()));
      child.stdin?.end();
      const kill = setTimeout(() => child.kill(), 5000);
      await ended; clearTimeout(kill);
    }
  }
  if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith("relay-desktop-test-")) throw new Error("Unsafe cleanup target");
  rmSync(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
});
test("첫 실행 → 로컬 저장 → Relay 화면, 본 화면에는 설정 토큰 IPC가 없다", async () => {
  const wizard = await app!.firstWindow();
  await expect(wizard.locator("#card-local")).toBeVisible();
  await wizard.locator("#card-local").click();
  await expect(wizard.locator("#done-lead")).toContainText("로컬 서버로 저장했습니다");
  const saved = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  expect(saved.mode).toBe("local"); expect(saved.schemaVersion).toBe(2);
  await wizard.locator("#advanced-settings summary").click();
  await expect(wizard.locator("#storage-directory")).toHaveText(directory);
  const before = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8")).webPort;
  const portServer = createServer(); await new Promise<void>(resolve => portServer.listen(0, "127.0.0.1", resolve));
  const port = (portServer.address() as { port: number }).port; await new Promise<void>(resolve => portServer.close(() => resolve()));
  await wizard.locator("#web-port").fill(String(port)); await wizard.locator("#save-port").click();
  await expect.poll(() => JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8")).webPort).toBe(port);
  await expect(wizard.locator("#facts")).toContainText(String(port));
  await expect(fetch(`http://127.0.0.1:${before}/api/v1/health`)).rejects.toThrow();
  await wizard.locator("#install-hooks").click();
  await expect(wizard.locator("#maintenance-output")).toContainText('"schemaVersion":1');
  expect(existsSync(path.join(directory, "home/.codex/hooks.json"))).toBe(true);
  await wizard.locator("#install-skills").click();
  await expect(wizard.locator("#maintenance-output")).toContainText('"skill":"relay-session"');
  expect(existsSync(path.join(directory, "home/.codex/skills/relay-session/SKILL.md"))).toBe(true);
  const mainPromise = app!.waitForEvent("window");
  await wizard.locator("#open-main").click();
  const main = await mainPromise;
  await expect(main).toHaveTitle(/Relay/);
  expect(await main.evaluate(() => "relayDesktop" in window)).toBe(false);
  expect(await app!.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false);
});
test("잘못된 원격 주소·연결 실패는 저장하지 않고 설정 화면에 표시한다", async () => {
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-remote").click();
  await wizard.locator("#url").fill("http://example.test");
  await wizard.locator("#token").fill("test-token");
  await wizard.locator("#test").click();
  await expect(wizard.locator("#report")).toContainText("https://");
  await expect(wizard.locator("#remote-next")).toBeHidden();
  const saved = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  expect(saved.mode).toBeUndefined(); expect(saved.remote).toBeUndefined();
});

test("다른 프로그램이 쓰는 포트로 바꾸면 기존 서버와 설정을 유지한다", async () => {
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-local").click();
  await expect(wizard.locator("#done-lead")).toContainText("로컬 서버로 저장했습니다");
  const before = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  const health = () => fetch(`http://127.0.0.1:${before.webPort}/api/v1/health`);
  const pid = (await health()).headers.get("relay-pid");
  const occupied = createHttpServer((_request, response) => { response.writeHead(200, { "Content-Type": "application/json" }); response.end('{"schemaVersion":1}'); });
  await new Promise<void>(resolve => occupied.listen(0, "127.0.0.1", resolve));
  try {
    const port = (occupied.address() as { port: number }).port;
    await wizard.locator("#advanced-settings summary").click();
    await wizard.locator("#web-port").fill(String(port));
    await wizard.locator("#save-port").click();
    await expect(wizard.locator("#error")).toBeVisible();
    expect(JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"))).toEqual(before);
    expect((await health()).headers.get("relay-pid")).toBe(pid);
    await expect(wizard.evaluate(() => window.relayDesktop.setPort(0))).rejects.toThrow("1~65535");
  } finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
});

test("원격 서버가 응답하지 않아도 로컬 화면 서버는 시작한다", async () => {
  const wizard = await app!.firstWindow();
  const unavailable = createHttpServer(() => {});
  await new Promise<void>(resolve => unavailable.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(unavailable.address() as { port: number }).port}`;
    await wizard.evaluate(url => window.relayDesktop.saveMode({ mode: "remote",
      remote: { url, token: "test-token", deviceId: null, deviceName: "offline-test" } }), url);
    const status = await wizard.evaluate(() => window.relayDesktop.getStatus());
    expect(status.running).toBe(true);
    expect(status.remote?.reachable).toBe(false);
  } finally { unavailable.closeAllConnections(); await new Promise<void>(resolve => unavailable.close(() => resolve())); }
});

test("첫 실행의 포트 충돌을 설정 화면에서 복구한다", async () => {
  const wizard = await app!.firstWindow();
  const { webPort } = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  const occupied = createHttpServer((_request, response) => { response.writeHead(200, { "Content-Type": "application/json" }); response.end('{"schemaVersion":1}'); });
  await new Promise<void>(resolve => occupied.listen(webPort, "127.0.0.1", resolve));
  try {
    await wizard.locator("#card-local").click();
    await expect(wizard.locator("#error")).toBeVisible();
    await wizard.locator("#advanced-settings summary").click();
    const available = createServer();
    await new Promise<void>(resolve => available.listen(0, "127.0.0.1", resolve));
    const port = (available.address() as { port: number }).port;
    await new Promise<void>(resolve => available.close(() => resolve()));
    await wizard.locator("#web-port").fill(String(port));
    await wizard.locator("#save-port").click();
    await expect(wizard.locator("#status-chip")).toContainText("서버 켜짐");
    const mainPromise = app!.waitForEvent("window");
    await wizard.locator("#card-local").click();
    await wizard.locator("#open-main").click();
    await expect(await mainPromise).toHaveTitle(/Relay/);
  } finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
});

test("원격 연결·기기 등록 → 이전 미리 보기 → 화면에서 서버 세션과 파일 확인", async () => {
  remoteServer = spawn(process.execPath, [path.join(root, "tests/support/remote-server.mjs"), directory], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    let text = "", errors = "";
    remoteServer!.stdout!.on("data", chunk => { text += chunk; if (text.includes("ready")) resolve(); });
    remoteServer!.stderr!.on("data", chunk => { errors += chunk; });
    remoteServer!.once("exit", code => { if (code !== 0) reject(new Error(errors || "fixture failed")); });
    remoteServer!.once("error", reject);
  });
  const remote = JSON.parse(readFileSync(path.join(directory, "fixture.json"), "utf8"));
  await promisify(execFile)(path.join(root, "dist/relay.exe"), ["web", "--headless", "--data-dir", directory], { windowsHide: true });
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-remote").click();
  await wizard.locator("#url").fill(remote.url);
  await wizard.locator("#token").fill(remote.token);
  await wizard.locator("#test").click();
  await expect(wizard.locator("#report")).toContainText("기기 등록");
  await expect(wizard.locator("#remote-next")).toBeVisible();
  await wizard.locator("#to-migrate").click();
  await expect(wizard.locator("#migrate-output")).toContainText('"dryRun":true');
  await wizard.locator("#skip-migrate").click();
  await expect(wizard.locator("#done-lead")).toContainText("원격 서버로 저장했습니다");
  await wizard.locator("#advanced-settings summary").click();
  await expect(wizard.locator("#remote-status")).toContainText("대기 0건");
  const outbox = path.join(directory, "outbox"); mkdirSync(outbox, { recursive: true });
  writeFileSync(path.join(outbox, "pending.json"), JSON.stringify({ key: randomUUID(),
    destination: createHash("sha256").update(remote.url + "\n" + remote.token).digest("hex"), route: "/api/v1/sessions",
    body: { provider: "openai", agent: "codex", sessionId: "queued-session", summary: "대기열에서 전송한 기록", cwd: "C:/fixture" }, createdAt: new Date().toISOString() }));
  await expect(wizard.locator("#remote-status")).toContainText("대기 1건");
  await wizard.locator("#flush-outbox").click();
  await expect(wizard.locator("#maintenance-output")).toContainText('"pending":[]');
  await expect(wizard.locator("#remote-status")).toContainText("대기 0건");
  const delivered = await fetch(remote.url + "/api/v1/sessions", { headers: { Authorization: `Bearer ${remote.token}` } });
  expect(await delivered.text()).toContain("대기열에서 전송한 기록");
  const opened = app!.waitForEvent("window");
  await wizard.locator("#open-main").click();
  const main = await opened;
  await expect(main.locator("body")).toContainText("다른 PC에서 남긴 기록");
  await expect(main.locator(".local-label")).toHaveText("원격 서버");
  await main.locator('.dock-item[aria-label="파일 탐색기"]').click();
  await main.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
  await main.getByRole("textbox", { name: "경로", exact: true }).fill("remote:/");
  await main.keyboard.press("Enter");
  await expect(main.locator('.files-row').filter({ hasText: "remote-note.txt" })).toBeVisible();
  await main.locator('.files-row').filter({ hasText: "remote-note.txt" }).click({ button: "right" });
  await expect(main.getByRole("menuitem", { name: "탐색기에서 보기", exact: true })).toHaveCount(0);
  await main.keyboard.press("Escape");
  await main.getByLabel("원격 서버에 파일 올리기").setInputFiles({ name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded") });
  await expect(main.locator('.files-row').filter({ hasText: "uploaded.txt" })).toBeVisible();
  expect(readFileSync(path.join(directory, "remote-files", "uploaded.txt"), "utf8")).toBe("uploaded");
});

test("메뉴바가 제목 표시줄을 대신하고 창 조작·테마·바탕화면 색을 유지한다", async ({}, testInfo) => {
  const capture = async (name: string) => {
    const nativeCapture = await app!.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 1280, height: 820 } });
      return sources.find(source => source.id === window.getMediaSourceId())?.thumbnail.toPNG().toString("base64");
    });
    expect(nativeCapture).toBeTruthy();
    const target = testInfo.outputPath(`${name}.png`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(nativeCapture!, "base64"));
  };
  await app!.evaluate(({ BrowserWindow }) => {
    const original = BrowserWindow.prototype.setTitleBarOverlay;
    BrowserWindow.prototype.setTitleBarOverlay = function (options) {
      (globalThis as unknown as { relayAppearance: typeof options }).relayAppearance = options;
      return original.call(this, options);
    };
  });
  const appearance = () => app!.evaluate(() => (globalThis as unknown as { relayAppearance?: { color?: string; symbolColor?: string } }).relayAppearance);
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-local").click();
  await expect(wizard.locator("#done-lead")).toContainText("로컬 서버로 저장했습니다");
  const opened = app!.waitForEvent("window");
  await wizard.locator("#open-main").click();
  const main = await opened;
  await expect(main.locator("html")).toHaveAttribute("data-titlebar", "overlay");
  const metrics = await main.evaluate(() => {
    const overlay = (navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
    return { visible: overlay.visible, area: overlay.getTitlebarAreaRect().toJSON(),
      bar: document.querySelector(".menubar")!.getBoundingClientRect().toJSON(),
      clock: document.querySelector(".menubar-clock")!.getBoundingClientRect().toJSON(),
      drag: getComputedStyle(document.querySelector(".menubar")!).getPropertyValue("-webkit-app-region"),
      click: getComputedStyle(document.querySelector(".menubar-mark")!).getPropertyValue("-webkit-app-region") };
  });
  expect(metrics.visible).toBe(true);
  expect(metrics.bar.y).toBe(0);
  expect(metrics.bar.height).toBeGreaterThanOrEqual(32);
  expect(metrics.clock.right).toBeLessThan(metrics.area.right);
  expect(metrics.drag).toBe("drag"); expect(metrics.click).toBe("no-drag");
  expect(await main.evaluate(() => "relayDesktop" in window)).toBe(false);
  await main.getByRole("button", { name: "Relay 메뉴", exact: true }).click();
  await expect(main.getByRole("menu")).toBeVisible(); await main.keyboard.press("Escape");
  await expect.poll(async () => (await appearance())?.symbolColor).toBe("#f5f5f7");
  const dark = await appearance();
  await main.locator('.dock-item[aria-label="설정"]').click();
  await main.getByRole("radiogroup", { name: "바탕화면" }).getByRole("radio", { name: "선셋" }).click();
  await expect.poll(async () => (await appearance())?.color).not.toBe(dark?.color);
  await main.screenshot({ path: testInfo.outputPath("titlebar-dark.png") });
  await capture("titlebar-window-dark");
  await main.getByRole("button", { name: "라이트 모드로 전환" }).click();
  await expect.poll(async () => (await appearance())?.symbolColor).toBe("#1d1d1f");
  await main.screenshot({ path: testInfo.outputPath("titlebar-light.png") });
  await capture("titlebar-window");
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 600));
  await expect.poll(() => main.evaluate(() => {
    const area = (navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay.getTitlebarAreaRect();
    return document.querySelector(".menubar-clock")!.getBoundingClientRect().right < area.right;
  })).toBe(true);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 820));
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.maximize());
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMaximized())).toBe(true);
  await app!.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]!; window.unmaximize(); window.minimize(); });
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized())).toBe(true);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(true);
});

test("메모를 별도 앱 창으로 띄우고, 다시 누르면 그 창을 앞으로 가져오며, 그 창의 바깥 링크는 기본 브라우저로 연다", async ({}, testInfo) => {
  type Overlay = { color?: string; symbolColor?: string; height?: number };
  await app!.evaluate(({ BrowserWindow, shell }) => {
    const scope = globalThis as unknown as { relayOverlays: Record<number, Overlay>; relayExternal: string[]; relayAppIds: Record<number, string | undefined> };
    scope.relayOverlays = {}; scope.relayExternal = []; scope.relayAppIds = {};
    const original = BrowserWindow.prototype.setTitleBarOverlay;
    BrowserWindow.prototype.setTitleBarOverlay = function (options) { scope.relayOverlays[this.id] = options; return original.call(this, options); };
    const details = BrowserWindow.prototype.setAppDetails;
    BrowserWindow.prototype.setAppDetails = function (options) { scope.relayAppIds[this.id] = options.appId; return details.call(this, options); };
    // 테스트가 실제 브라우저를 띄우지 않게 바깥 링크 열기를 가로챈다.
    shell.openExternal = async (url: string) => { scope.relayExternal.push(url); };
  });
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-local").click();
  await expect(wizard.locator("#done-lead")).toContainText("로컬 서버로 저장했습니다");
  const opened = app!.waitForEvent("window");
  await wizard.locator("#open-main").click();
  const main = await opened;
  const notes = main.locator('.window[data-window="notes"]');
  await main.locator('.dock-item[aria-label="메모"]').click();
  await expect(notes).toBeVisible();

  const popping = app!.waitForEvent("window");
  await notes.getByRole("button", { name: "새 창으로 열기" }).click();
  const popout = await popping;
  expect(new URL(popout.url()).search).toBe("?window=notes");
  await expect(notes).toBeHidden();
  const popped = popout.locator('.window[data-window="notes"]');
  await expect(popped).toHaveAttribute("data-popout", "");
  // 작업 표시줄에는 Relay 본 창과 따로 「메모」로 보인다(다른 앱 ID·메모 아이콘).
  await expect(popout).toHaveTitle("메모");
  expect(await popout.evaluate(() => "relayDesktop" in window)).toBe(false);
  const windows = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed())
    .map((window) => ({ id: window.id, url: window.webContents.getURL(), minimized: window.isMinimized(), visible: window.isVisible() })));
  const before = await windows();
  const child = before.find((window) => window.url.includes("window=notes"))!;
  expect(child).toBeTruthy();
  expect(await app!.evaluate((_electron, id) => (globalThis as unknown as { relayAppIds: Record<number, string | undefined> }).relayAppIds[id], child.id)).toBe("dev.relay.desktop.notes");
  expect(await app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.getTitle(), child.id)).toBe("메모");

  // 제목 표시줄을 숨긴 창: 메모 상단바가 제목 표시줄이 되고, 창 조작 버튼은 상단바 도구 오른쪽에 놓이며 상단바 아래 경계선은 덮지 않는다.
  await expect(popout.locator("html")).toHaveAttribute("data-titlebar", "overlay");
  const metrics = await popout.evaluate(() => {
    const overlay = (navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
    const bar = document.querySelector("[data-popout-titlebar]")!;
    return { visible: overlay.visible, area: overlay.getTitlebarAreaRect().toJSON(), bar: bar.getBoundingClientRect().toJSON(),
      tools: document.querySelector(".notes-tools")!.getBoundingClientRect().toJSON(),
      drag: getComputedStyle(bar).getPropertyValue("-webkit-app-region"),
      button: getComputedStyle(document.querySelector(".notes-tools button")!).getPropertyValue("-webkit-app-region") };
  });
  expect(metrics.visible).toBe(true);
  expect(metrics.area.height).toBe(51);
  expect(metrics.bar.y).toBe(0);
  expect(metrics.bar.height).toBe(52);
  expect(metrics.tools.right).toBeLessThanOrEqual(metrics.area.right);
  expect(metrics.drag).toBe("drag"); expect(metrics.button).toBe("no-drag");
  // 화면이 알린 상단바 색이 그 창의 조작 버튼에 쓰인다.
  await expect.poll(() => app!.evaluate((_electron, id) => (globalThis as unknown as { relayOverlays: Record<number, Overlay> }).relayOverlays[id]?.symbolColor, child.id)).toBeTruthy();
  await popout.screenshot({ path: testInfo.outputPath("notes-popout-window.png") });
  const nativeCapture = await app!.evaluate(async ({ BrowserWindow, desktopCapturer }, id) => {
    const window = BrowserWindow.fromId(id)!;
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: window.getBounds() });
    return sources.find((source) => source.id === window.getMediaSourceId())?.thumbnail.toPNG().toString("base64");
  }, child.id);
  if (nativeCapture) {
    const target = testInfo.outputPath("notes-popout-window-native.png");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(nativeCapture, "base64"));
  }

  // 다시 누르면 새 창을 만들지 않고 떠 있는 창을 앞으로 가져온다(최소화해 두었으면 되살린다).
  await app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.minimize(), child.id);
  await expect.poll(async () => (await windows()).find((window) => window.id === child.id)?.minimized).toBe(true);
  await main.locator('.dock-item[aria-label="메모"]').click();
  await expect(notes).toBeVisible();
  await notes.getByRole("button", { name: "새 창으로 열기" }).click();
  await expect(notes).toBeHidden();
  await expect.poll(async () => (await windows()).length).toBe(before.length);
  await expect.poll(async () => (await windows()).find((window) => window.id === child.id)).toMatchObject({ minimized: false, visible: true });

  // 별도 창에서 연 바깥 링크는 앱 안에 창을 만들지 않고 기본 브라우저로 넘긴다.
  await popout.evaluate(() => { window.open("https://example.com/docs", "_blank", "noopener"); });
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { relayExternal: string[] }).relayExternal)).toEqual(["https://example.com/docs"]);
  expect((await windows()).length).toBe(before.length);

  // 창을 닫으면 다음에는 새로 만든다.
  await app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), child.id);
  await expect.poll(async () => (await windows()).length).toBe(before.length - 1);
  await main.locator('.dock-item[aria-label="메모"]').click();
  const again = app!.waitForEvent("window");
  await notes.getByRole("button", { name: "새 창으로 열기" }).click();
  expect(new URL((await again).url()).search).toBe("?window=notes");

  // 채팅도 별도 창으로 뜬다: 작업 표시줄에 「채팅」으로 따로 보인다(다른 앱 ID·채팅 아이콘).
  const chat = main.locator('.window[data-window="chat"]');
  await main.locator('.dock-item[aria-label="채팅"]').click();
  await expect(chat).toBeVisible();
  const chatting = app!.waitForEvent("window");
  await chat.getByRole("button", { name: "새 창으로 열기" }).click();
  const chatPopout = await chatting;
  expect(new URL(chatPopout.url()).search).toBe("?window=chat");
  await expect(chat).toBeHidden();
  await expect(chatPopout.locator('.window[data-window="chat"]')).toHaveAttribute("data-popout", "");
  await expect(chatPopout).toHaveTitle("채팅");
  await expect(chatPopout.locator("html")).toHaveAttribute("data-titlebar", "overlay");
  const chatChild = (await windows()).find((window) => window.url.includes("window=chat"))!;
  expect(chatChild).toBeTruthy();
  expect(await app!.evaluate((_electron, id) => (globalThis as unknown as { relayAppIds: Record<number, string | undefined> }).relayAppIds[id], chatChild.id)).toBe("dev.relay.desktop.chat");
  expect(await app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.getTitle(), chatChild.id)).toBe("채팅");
});

test("로컬 서버가 외부에서 종료되거나 창이 빈 오류 페이지에 멈춰도 다시 열면 자동으로 서버를 살리고 화면을 복구한다", async () => {
  const wizard = await app!.firstWindow();
  await wizard.locator("#card-local").click();
  await expect(wizard.locator("#done-lead")).toContainText("로컬 서버로 저장했습니다");
  const { webPort } = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  const closeServer = () => promisify(execFile)(path.join(root, "dist/relay.exe"), ["web", "--close", "--port", String(webPort)], { windowsHide: true, timeout: 10_000 });

  // 1) 본 창을 열기 전에 로컬 서버가 외부에서 종료된 상황: showMain이 서버를 다시 띄우고 정상 화면을 연다.
  await closeServer();
  await expect(fetch(`http://127.0.0.1:${webPort}/api/v1/health`)).rejects.toThrow();
  const opened = app!.waitForEvent("window");
  await wizard.locator("#open-main").click();
  const main = await opened;
  await expect(main).toHaveTitle(/Relay/);
  await expect(main.locator("#connection-state")).toContainText("연결됨");

  // 2) 본 창이 이미 있지만 빈 페이지(로드 실패 상태)로 트레이에 숨겨지고 서버까지 죽은 상황: 다시 열면 서버와 화면을 함께 복구한다.
  await main.evaluate(() => { location.href = "about:blank"; });
  await expect.poll(() => main.url()).toBe("about:blank");
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
  await closeServer();
  await expect(fetch(`http://127.0.0.1:${webPort}/api/v1/health`)).rejects.toThrow();
  await app!.evaluate(({ app: electronApp }) => { electronApp.emit("second-instance", {} as Event, [], ""); });
  await expect.poll(() => main.url(), { timeout: 15_000 }).toContain(`http://127.0.0.1:${webPort}/`);
  await expect(main).toHaveTitle(/Relay/);
  await expect(main.locator("#connection-state")).toContainText("연결됨");
});
