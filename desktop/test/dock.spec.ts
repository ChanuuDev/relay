import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createServer } from "node:net";

// 독바 분리 모드: 본 창 없이 독바만 뜨고 앱을 저마다의 창으로 연다. 독바의 그림은 tests/dock.spec.ts가 본다.
const root = path.resolve(__dirname, "../..");
const run = promisify(execFile);
let app: ElectronApplication | undefined;
let directory: string;

test.beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), "relay-desktop-test-")); });
test.afterEach(async () => {
  const child = app?.process();
  const closing = app?.close();
  if (child) await expect.poll(() => child.exitCode, { timeout: 10_000 }).not.toBeNull();
  await run(path.join(root, "dist/relay.exe"), ["web", "--close", "--data-dir", directory], { windowsHide: true, timeout: 10_000 }).catch(() => {});
  await closing;
  app = undefined;
  if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith("relay-desktop-test-")) throw new Error("Unsafe cleanup target");
  rmSync(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
});

type Scope = { relayMenu: Electron.Menu | null; relayBalloons: string[]; relayAsked: number; relayAnswer: number; relayFullScreen: boolean; relayNotes: Electron.Notification[]; relayTray: Electron.Menu | null };
async function launch(desktop: Record<string, unknown>) {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  writeFileSync(path.join(directory, "config.json"), JSON.stringify({ schemaVersion: 2, webPort: port, mode: "local", desktop: { autoLaunch: false, closeToTray: true, ...desktop } }));
  app = await electron.launch({ args: [path.join(root, "desktop"), `--user-data-dir=${path.join(directory, "electron")}`], env: { ...process.env,
    RELAY_USER_HOME: path.join(directory, "home"), CODEX_HOME: path.join(directory, "home/.codex"), GROK_HOME: path.join(directory, "home/.grok"),
    RELAY_DATA_DIR: directory, RELAY_DESKTOP_NO_INSTALL: "1", RELAY_DESKTOP_RELAY_EXE: path.join(root, "dist", "relay.exe"),
    ...Object.fromEntries(["CLAUDE", "CODEX", "ANTIGRAVITY", "GROK"].map((name) => [`RELAY_${name}_CLI`, path.join(directory, "없는-에이전트.exe")])) } });
  // 메뉴와 풍선, 묻는 창은 띄우지 않고 붙잡아 둔다. 전체 화면인지도 이 PC에 묻지 않고 정해 준다.
  await app.evaluate(({ Notification, Tray, dialog, net }) => {
    const scope = globalThis as unknown as Scope;
    Object.assign(scope, { relayMenu: null, relayBalloons: [], relayAsked: 0, relayAnswer: 1, relayFullScreen: false, relayNotes: [], relayTray: null });
    Notification.prototype.show = function () { scope.relayNotes.push(this); };
    const real = net.fetch;
    net.fetch = async (input, init) => (String(input).endsWith("/api/local/full-screen") ? Response.json({ fullScreen: scope.relayFullScreen }) : real.call(net, input, init));
    const setMenu = Tray.prototype.setContextMenu;
    Tray.prototype.setContextMenu = function (menu) { scope.relayTray = menu; return setMenu.call(this, menu); };
    Tray.prototype.popUpContextMenu = (menu) => { scope.relayMenu = menu ?? null; };
    Tray.prototype.displayBalloon = ({ content }) => { scope.relayBalloons.push(content); };
    dialog.showMessageBoxSync = (() => { scope.relayAsked++; return scope.relayAnswer; }) as typeof dialog.showMessageBoxSync;
  });
}

/** 떠 있는 창: 독바는 dock, 독바 설정은 dock-settings, 펼친 폴더는 dock-stack, 본 창은 main, 앱 창은 그 앱. */
const openWindows = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed() && window.webContents && !window.webContents.isDestroyed()).map((window) => {
  const url = new URL(window.webContents.getURL() || "about:blank");
  return /^\/dock(-settings|-stack)?$/.test(url.pathname) ? url.pathname.slice(1) : url.searchParams.get("window") ?? (url.pathname === "/" ? "main" : url.href);
}).sort());
const pageOf = async (match: (url: URL) => boolean): Promise<Page> => {
  let found: Page | undefined;
  await expect.poll(() => { found = app!.windows().find((page) => { try { return match(new URL(page.url())); } catch { return false; } }); return Boolean(found); }, { timeout: 30_000 }).toBe(true);
  return found!;
};
const dockPage = async () => {
  const page = await pageOf((url) => url.pathname === "/dock");
  await expect(page.locator(".dock-item")).toHaveCount(14);
  return page;
};
const mainPage = async () => {
  const page = await pageOf((url) => url.pathname === "/" && !url.searchParams.has("window"));
  await expect(page.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  return page;
};
const icon = (page: Page, title: string) => page.locator(`.dock-item[aria-label="${title}"]`);
/** 독바의 메뉴를 열고 항목을 고른다. */
async function choose(page: Page, title: string, label: string) {
  await app!.evaluate(() => { (globalThis as unknown as Scope).relayMenu = null; });
  await icon(page, title).click({ button: "right" });
  await expect.poll(() => app!.evaluate(() => Boolean((globalThis as unknown as Scope).relayMenu))).toBe(true);
  await app!.evaluate((_electron, name) => {
    const { relayMenu } = globalThis as unknown as Scope;
    const item = relayMenu!.items.find((entry) => entry.label === name);
    if (!item?.enabled) throw new Error(`고를 수 없는 항목: ${name} (${relayMenu!.items.map((entry) => entry.label).join(", ")})`);
    relayMenu!.emit("menu-will-close");
    item.click();
  }, label);
}
const saved = () => (JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8")) as { desktop: { shell?: string; dock?: unknown } }).desktop;
/** 앱 창의 상태. 보이지 않는 데스크톱에서는 초점을 얻지 못할 수 있어 초점은 흉내 낸다. */
const state = (name: string) => app!.evaluate(({ BrowserWindow }, value) => {
  const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes(`window=${value}`));
  return window ? (window.isMinimized() ? "최소화" : "보임") : "없음";
}, name);
const pretendFocused = (name: string, focused: boolean) => app!.evaluate(({ BrowserWindow }, [value, on]) => {
  const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes(`window=${value as string}`))!;
  window.isFocused = () => on as boolean;
  window.emit("focus");
}, [name, focused]);

test("독바 분리 모드로 켜면 독바만 뜨고, 아이콘으로 앱 창을 열고 줄이고 되살리고 닫는다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  expect(await openWindows()).toEqual(["dock"]);
  const look = await app!.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows()[0]!, area = screen.getPrimaryDisplay().workArea, bounds = window.getBounds();
    return { focusable: window.isFocusable(), top: window.isAlwaysOnTop(), visible: window.isVisible(), middle: Math.abs(bounds.x + bounds.width / 2 - area.x - area.width / 2), bottom: area.y + area.height - bounds.y - bounds.height, width: bounds.width, height: bounds.height };
  });
  expect(look).toMatchObject({ focusable: false, top: true, visible: true, bottom: 0, height: 148 });
  expect(look.middle).toBeLessThanOrEqual(1);
  await expect(dock.locator("html")).toHaveAttribute("data-desktop-notify", "1");

  // 닫힘 → 열기
  await icon(dock, "메모").click();
  const notes = await pageOf((url) => url.searchParams.get("window") === "notes");
  await expect(notes.locator('.window[data-window="notes"]')).toHaveAttribute("data-popout", "");
  await expect(icon(dock, "메모")).toHaveAttribute("data-open", "");
  await expect(notes.locator("html")).toHaveAttribute("data-desktop-shell", "dock");
  const size = await app!.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("window=notes"))!; return { min: window.getMinimumSize(), size: window.getSize() }; });
  expect(size.min[0]).toBeGreaterThan(420);

  // 맨 앞 → 최소화 → 되살리기. 막 연 앱을 두 번 눌러도 최소화되지 않는다.
  await pretendFocused("notes", true);
  await expect(icon(dock, "메모")).toHaveAttribute("data-active", "");
  await dock.waitForTimeout(700);
  await icon(dock, "메모").click();
  await expect.poll(() => state("notes")).toBe("최소화");
  await expect(icon(dock, "메모")).not.toHaveAttribute("data-active", "");
  await icon(dock, "메모").click();
  await expect.poll(() => state("notes")).toBe("보임");
  // 뒤에 있음 → 앞으로
  await pretendFocused("notes", false);
  await icon(dock, "메모").click();
  expect(await state("notes")).toBe("보임");

  // 오른쪽 메뉴: 창을 옮기고 줄였다가 처음 크기로 되돌리고 닫는다.
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("window=notes"))!.setBounds({ x: 20, y: 20, width: 600, height: 420 }));
  await choose(dock, "메모", "창 자리 되돌리기");
  await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("window=notes"))!.getSize())).toEqual(size.size);
  await choose(dock, "메모", "최소화");
  await expect.poll(() => state("notes")).toBe("최소화");
  await choose(dock, "메모", "닫기");
  await expect.poll(openWindows).toEqual(["dock"]);
  await expect(icon(dock, "메모")).not.toHaveAttribute("data-open", "");

  await icon(dock, "계산기").click();
  await icon(dock, "설정").click();
  await expect.poll(openWindows).toEqual(["calculator", "dock", "settings"]);
  await choose(dock, "Relay 메뉴", "앱 창 모두 닫기");
  await expect.poll(openWindows).toEqual(["dock"]);

  // 전체 화면 앱이 뜨면 비켜 있다가 돌아온다. 「항상 위」를 끄면 그 앱이 저절로 덮으므로 비키지 않는다.
  const visible = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible());
  const fullScreen = (on: boolean) => app!.evaluate((_electron, value) => { (globalThis as unknown as Scope).relayFullScreen = value; }, on);
  await fullScreen(true);
  await expect.poll(visible).toBe(false);
  await fullScreen(false);
  await expect.poll(visible).toBe(true);
  await choose(dock, "Relay 메뉴", "항상 위");
  await fullScreen(true);
  await dock.waitForTimeout(3000);
  expect(await visible()).toBe(true);
});

test("독바는 막대만 포인터를 받고 나머지 자리는 뒤 창으로 넘긴다", async ({}, testInfo) => {
  test.skip(process.platform !== "win32", "Windows에서만 본다.");
  await launch({ shell: "dock" });
  const dock = await dockPage();
  await icon(dock, "메모").click();
  await expect.poll(() => state("notes")).toBe("보임");
  await dock.mouse.move(4, 4);
  await dock.waitForTimeout(800);
  const bar = (await dock.locator(".dock-bar").boundingBox())!;
  const points = await app!.evaluate(({ BrowserWindow, screen }, box) => {
    const windows = BrowserWindow.getAllWindows(), dockWindow = windows.find((item) => new URL(item.webContents.getURL()).pathname === "/dock")!, notes = windows.find((item) => item !== dockWindow)!;
    const area = screen.getPrimaryDisplay().workArea, bounds = dockWindow.getBounds();
    notes.setBounds(area);
    const at = (x: number, y: number) => screen.dipToScreenPoint({ x: Math.round(bounds.x + x), y: Math.round(bounds.y + y) });
    const handle = (window: Electron.BrowserWindow) => window.getNativeWindowHandle().readUInt32LE(0);
    return { dock: handle(dockWindow), notes: handle(notes), on: at(box.x + box.width / 2, box.y + box.height / 2), above: at(box.x + box.width / 2, 20), beside: at(10, box.y + box.height / 2) };
  }, bar);
  const script = path.join(directory, "window-at.ps1");
  writeFileSync(script, `Add-Type @"
using System; using System.Runtime.InteropServices;
public static class At {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  public static long Root(int x, int y) { P p; p.X = x; p.Y = y; return GetAncestor(WindowFromPoint(p), 2).ToInt64() & 0xffffffffL; }
}
"@
[void][At]::SetProcessDPIAware()
foreach ($pair in $args) { $x, $y = $pair -split ','; [At]::Root([int]$x, [int]$y) }
`);
  // 시험과 같은 (보이지 않는) 데스크톱에서 돈다.
  const under = async () => {
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...[points.on, points.above, points.beside].map(({ x, y }) => `${x},${y}`)], { windowsHide: true, timeout: 60_000 });
    return stdout.trim().split(/\s+/).map((handle) => ({ [points.dock]: "독바", [points.notes]: "뒤 창" })[Number(handle)] ?? handle);
  };
  expect(await under()).toEqual(["독바", "뒤 창", "뒤 창"]);
  // 막대에 올려놓으면 커진 아이콘과 이름표가 솟는 위쪽까지 받는다.
  await icon(dock, "메모").hover();
  await dock.waitForTimeout(500);
  expect(await under()).toEqual(["독바", "독바", "뒤 창"]);
  const native = await app!.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
    const window = BrowserWindow.getAllWindows().find((item) => new URL(item.webContents.getURL()).pathname === "/dock")!;
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: window.getBounds() });
    return sources.find((source) => source.id === window.getMediaSourceId())?.thumbnail.toPNG().toString("base64");
  });
  if (native) {
    const target = testInfo.outputPath("dock-native.png");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(native, "base64"));
  }
});

test("독바와 통합 화면을 여러 번 오가도 하나만 남고, 트레이로 내려가지 않게 해 두어도 앱이 끝나지 않는다", async () => {
  test.setTimeout(120_000);
  await launch({ closeToTray: false });
  let main = await mainPage();
  await expect(main.locator("html")).toHaveAttribute("data-desktop-shell", "desktop");
  await main.evaluate(() => { window.open("/?window=calculator", "_blank", "popup"); });
  await expect.poll(openWindows).toEqual(["calculator", "main"]);
  for (let turn = 0; turn < 3; turn++) {
    await main.getByRole("button", { name: "Relay 메뉴" }).click();
    await main.getByRole("menuitem", { name: "독바 분리 모드로 바꾸기" }).click();
    // 열려 있던 앱 창은 그대로 남는다.
    await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["calculator", "dock"]);
    await expect.poll(() => saved().shell).toBe("dock");
    const dock = await dockPage();
    await choose(dock, "Relay 메뉴", "통합 화면으로 바꾸기");
    await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["calculator", "main"]);
    main = await mainPage();
    await expect.poll(() => saved().shell).toBe("desktop");
  }
  expect(app!.process().exitCode).toBeNull();
});

test("설정에서 독바를 바꾸고 통합 화면으로 되돌린다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  await icon(dock, "설정").click();
  const settings = await pageOf((url) => url.searchParams.get("window") === "settings");
  const top = settings.getByRole("switch", { name: "독바를 항상 위에" });
  await expect(top).toBeChecked();
  await settings.locator("label", { has: top }).click();
  const onTop = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((item) => new URL(item.webContents.getURL()).pathname === "/dock")!.isAlwaysOnTop());
  await expect.poll(onTop).toBe(false);
  await expect(top).not.toBeChecked();
  expect(saved().dock).toEqual({ alwaysOnTop: false });
  await settings.screenshot({ path: test.info().outputPath("dock-settings.png") });

  // 독바의 메뉴에서 바꿔도 설정 화면이 따라간다.
  await choose(dock, "Relay 메뉴", "자동 숨김");
  await expect(settings.getByRole("switch", { name: "독바 자동 숨김" })).toBeChecked();
  await dock.mouse.move(4, 4);
  await dock.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await expect(dock.locator("nav.dock")).toHaveAttribute("data-tucked", "");

  // 앱 창 자리를 지운다.
  await settings.getByRole("button", { name: "창 배치 초기화" }).click();
  const mode = settings.getByRole("switch", { name: "독바 분리 모드" });
  await settings.locator("label", { has: mode }).click();
  await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["main", "settings"]);
  await expect(mode).not.toBeChecked();
  await expect(top).toHaveCount(0);
});

const dockBounds = () => app!.evaluate(({ BrowserWindow, screen }) => {
  const { x, y, width, height } = BrowserWindow.getAllWindows().find((window) => new URL(window.webContents.getURL()).pathname === "/dock")!.getBounds(), area = screen.getPrimaryDisplay().workArea;
  return { x: x - area.x, y: y - area.y, right: area.x + area.width - x - width, bottom: area.y + area.height - y - height, width, height };
});

test("트레이의 「독바 설정」에서 자리·보이기·모양을 바꾸면 독바가 바로 따라간다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  const item = () => app!.evaluate(() => (globalThis as unknown as Scope).relayTray?.items.find(({ label }) => label === "독바 설정…")?.enabled ?? false);
  await expect.poll(item).toBe(true);
  await app!.evaluate(() => { (globalThis as unknown as Scope).relayTray!.items.find(({ label }) => label === "독바 설정…")!.click(); });
  const settings = await pageOf((url) => url.pathname === "/dock-settings");
  await expect(settings.getByRole("heading", { name: "위치" })).toBeVisible();
  // 다시 골라도 창은 하나다.
  await choose(dock, "Relay 메뉴", "독바 설정…");
  await expect.poll(openWindows).toEqual(["dock", "dock-settings"]);

  const spot = (name: string) => settings.getByRole("radiogroup", { name: "독바 자리" }).getByRole("radio", { name, exact: true });
  await expect(spot("아래 가운데")).toBeChecked();
  await spot("왼쪽 가운데").click();
  await expect.poll(dockBounds).toMatchObject({ x: 0, width: 304 });
  await expect(dock.locator("nav.dock")).toHaveAttribute("data-side", "left");
  expect(saved().dock).toEqual({ side: "left", align: "center" });
  await spot("위 오른쪽").click();
  await expect.poll(dockBounds).toMatchObject({ y: 0, right: 0, height: 148 });
  await expect(dock.locator("nav.dock")).toHaveAttribute("data-align", "end");
  await settings.getByRole("radiogroup", { name: "가장자리" }).getByRole("radio", { name: "오른쪽" }).click();
  await expect.poll(dockBounds).toMatchObject({ right: 0, width: 304 });
  await dock.waitForTimeout(300);
  await settings.screenshot({ path: test.info().outputPath("dock-settings-place.png") });
  // 아이콘은 세로로 늘어서서 모두 창 안에 있다.
  const icons = await dock.locator(".dock-item").evaluateAll((items) => items.map((element) => { const box = element.getBoundingClientRect(); return { top: box.top, bottom: innerHeight - box.bottom, right: innerWidth - box.right }; }));
  expect(icons).toHaveLength(14);
  for (const box of icons) { expect(box.top).toBeGreaterThan(0); expect(box.bottom).toBeGreaterThan(0); expect(Math.round(box.right)).toBe(20); }

  const section = (name: string) => settings.getByRole("navigation").getByRole("button", { name, exact: true }).click();
  await section("앱");
  await settings.getByRole("switch", { name: "계산기", exact: true }).click();
  await expect(dock.locator(".dock-item")).toHaveCount(13);
  await section("모양");
  await settings.getByLabel("아이콘 크기").fill("64");
  await expect.poll(async () => Math.round((await icon(dock, "메모").boundingBox())!.width)).toBeGreaterThan(48);
  await section("보이기");
  await settings.getByRole("radio", { name: /자동 숨기기/ }).click();
  await dock.mouse.move(4, 4);
  await dock.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await expect(dock.locator("nav.dock")).toHaveAttribute("data-tucked", "");
  // 포인터가 화면 끝에 닿으면 나온다(작업 표시줄이 그 끝에 있어도).
  await app!.evaluate(({ screen }) => { const { bounds } = screen.getPrimaryDisplay(); screen.getCursorScreenPoint = () => ({ x: bounds.x + bounds.width - 1, y: bounds.y + Math.round(bounds.height / 2) }); });
  await expect(dock.locator("nav.dock")).not.toHaveAttribute("data-tucked", "");
  await app!.evaluate(({ screen }) => { const { bounds } = screen.getPrimaryDisplay(); screen.getCursorScreenPoint = () => ({ x: bounds.x + 200, y: bounds.y + 200 }); });
  await expect(dock.locator("nav.dock")).toHaveAttribute("data-tucked", "");
  expect(saved().dock).toEqual({ side: "right", align: "end", hidden: ["calculator"], size: 64, autoHide: true });

  await settings.getByRole("button", { name: "기본값으로 되돌리기" }).click();
  await expect.poll(dockBounds).toMatchObject({ bottom: 0, width: 1020, height: 148 });
  await expect(dock.locator(".dock-item")).toHaveCount(14);
  expect(saved().dock).toEqual({});
  await settings.locator(".dockset-mode .planner-switch").click();
  await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["dock-settings", "main"]);
  await expect(settings.getByRole("button", { name: "켜기" })).toBeVisible();
  // 통합 화면의 설정 앱에서도 연다.
  await settings.keyboard.press("Escape").catch(() => { /* 누르자마자 창이 닫힌다. */ });
  const main = await mainPage();
  await expect.poll(openWindows).toEqual(["main"]);
  await main.getByRole("button", { name: "설정", exact: true }).first().click();
  await main.getByRole("button", { name: "독바 설정 열기…" }).click();
  await expect.poll(openWindows).toEqual(["dock-settings", "main"]);
});

test("독바에 바로 가기와 폴더를 올리고, 폴더를 펼쳐 보고, 담고, 빼도 다시 켤 때까지 남는다", async () => {
  test.setTimeout(120_000);
  const folder = path.join(directory, "자료"), file = path.join(directory, "회의록.txt");
  mkdirSync(path.join(folder, "안쪽"), { recursive: true });
  writeFileSync(path.join(folder, "하나.txt"), "1");
  writeFileSync(path.join(folder, "안쪽", "둘.txt"), "2");
  writeFileSync(file, "3");
  await launch({ shell: "dock" });
  const dock = await dockPage();
  // 탐색기에서 끌어다 놓는다(파일의 경로까지 진짜로 온다).
  const drop = async (page: Page, target: string, files: string[]) => {
    const devtools = await app!.context().newCDPSession(page), box = (await page.locator(target).first().boundingBox())!;
    for (const type of ["dragEnter", "dragOver", "dragOver", "drop"] as const) {
      await devtools.send("Input.dispatchDragEvent", { type, x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files, dragOperationsMask: 19 } });
      await page.waitForTimeout(80);
    }
    await devtools.detach();
  };
  const before = await dockBounds();
  await drop(dock, ".dock-bar", [file, folder]);
  await expect(dock.locator("[data-dock-pin]")).toHaveCount(2);
  expect(await dock.evaluate(() => document.documentElement.dataset.dockDrop)).toBeUndefined();
  await dock.mouse.move(4, 4);
  await expect(icon(dock, "회의록.txt")).toBeVisible();
  // 올려 둔 만큼 창이 넓어진다.
  await expect.poll(async () => (await dockBounds()).width).toBe(before.width + 135);
  // Windows가 그린 아이콘이 온다.
  await expect(icon(dock, "회의록.txt").locator("img")).toBeVisible({ timeout: 30_000 });
  await expect(icon(dock, "자료").locator("img")).toBeVisible({ timeout: 30_000 });
  expect(await icon(dock, "자료").locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThanOrEqual(48);

  // 폴더를 누르면 아이콘 위에 펼쳐진다.
  const stackWindow = () => app!.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find((item) => new URL(item.webContents.getURL() || "about:blank").pathname === "/dock-stack"), area = screen.getPrimaryDisplay().workArea;
    const bounds = window?.getBounds();
    return window && bounds ? { visible: window.isVisible(), inside: bounds.y >= area.y && bounds.y + bounds.height <= area.y + area.height } : null;
  });
  await icon(dock, "자료").click();
  const stack = await pageOf((url) => url.pathname === "/dock-stack");
  await expect(stack.getByRole("dialog", { name: "자료" })).toBeVisible();
  await expect(stack.locator(".stack-name")).toHaveText(["안쪽", "하나.txt"]);
  expect(await stackWindow()).toEqual({ visible: true, inside: true });
  await stack.waitForTimeout(400);
  await stack.screenshot({ path: test.info().outputPath("dock-stack.png"), omitBackground: true });
  await stack.locator(".stack-item").first().click();
  await expect(stack.locator(".stack-name")).toHaveText(["둘.txt"]);
  await stack.getByRole("button", { name: "뒤로" }).click();
  await expect(stack.locator(".stack-name")).toHaveText(["안쪽", "하나.txt"]);
  await stack.keyboard.press("Escape");
  await expect.poll(async () => (await stackWindow())?.visible).toBe(false);

  // 앱과 바로 가기를 폴더에 담는다.
  const chooseIn = async (title: string, labels: [string, string]) => {
    await app!.evaluate(() => { (globalThis as unknown as Scope).relayMenu = null; });
    await icon(dock, title).click({ button: "right" });
    await expect.poll(() => app!.evaluate(() => Boolean((globalThis as unknown as Scope).relayMenu))).toBe(true);
    await app!.evaluate((_electron, [outer, inner]) => {
      const { relayMenu } = globalThis as unknown as Scope;
      const found = relayMenu!.items.find(({ label }) => label === outer)!.submenu!.items.find(({ label }) => label === inner)!;
      relayMenu!.emit("menu-will-close");
      found.click();
    }, labels);
  };
  await chooseIn("회의록.txt", ["폴더에 넣기", "새 폴더"]);
  await expect(icon(dock, "새 폴더")).toBeVisible();
  await chooseIn("메모", ["폴더에 넣기", "새 폴더"]);
  await expect(icon(dock, "메모")).toHaveCount(0);
  await expect(icon(dock, "새 폴더").locator(".dock-folder > *")).toHaveCount(2);
  await dock.mouse.move(4, 4);
  await dock.waitForTimeout(400);
  await icon(dock, "새 폴더").click();
  await expect(stack.locator(".stack-name")).toHaveText(["회의록.txt", "메모"]);
  await stack.getByLabel("폴더 이름").fill("서류");
  await stack.keyboard.press("Enter");
  await expect(icon(dock, "서류")).toBeVisible();
  // 폴더에 담긴 앱을 누르면 앱 창이 열리고 폴더는 접힌다.
  await stack.locator(".stack-item", { hasText: "메모" }).click();
  await expect.poll(() => state("notes")).toBe("보임");
  await expect.poll(async () => (await stackWindow())?.visible).toBe(false);
  const stored = () => JSON.parse(readFileSync(path.join(directory, "electron", "dock.json"), "utf8")) as { pins: { kind: string; name: string; items?: { kind: string }[] }[] };
  expect(stored().pins.map(({ kind, name, items }) => [kind, name, items?.map((leaf) => leaf.kind)])).toEqual([["folder", "자료", undefined], ["group", "서류", ["file", "app"]]]);
  // 폴더를 풀면 앱은 제자리로 돌아간다.
  await choose(dock, "서류", "폴더 풀기");
  await expect(icon(dock, "메모")).toBeVisible();
  await choose(dock, "자료", "독바에서 빼기");
  await expect(dock.locator("[data-dock-pin]")).toHaveCount(1);
  // 독바 설정 창에 놓아도 올라간다.
  await choose(dock, "Relay 메뉴", "독바 설정…");
  const settings = await pageOf((url) => url.pathname === "/dock-settings");
  await settings.getByRole("navigation").getByRole("button", { name: "바로 가기와 폴더" }).click();
  await drop(settings, ".dockset-drop", [path.join(folder, "하나.txt")]);
  await expect(icon(dock, "하나.txt")).toBeVisible();
  await settings.getByRole("button", { name: "하나.txt 빼기" }).click();
  await expect(dock.locator("[data-dock-pin]")).toHaveCount(1);
  await dock.reload();
  await expect(icon(dock, "회의록.txt")).toBeVisible();
});

test("독바를 모르는 옛 서버면 통합 화면에 남고 까닭을 알린다", async () => {
  await launch({});
  const main = await mainPage();
  await app!.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://127.0.0.1/*"] }, ({ url }, respond) => {
      const target = new URL(url);
      respond(target.pathname === "/dock" ? { redirectURL: `${target.origin}/old-server-has-no-dock` } : {});
    });
  });
  await main.getByRole("button", { name: "Relay 메뉴" }).click();
  await main.getByRole("menuitem", { name: "독바 분리 모드로 바꾸기" }).click();
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as Scope).relayBalloons), { timeout: 15_000 }).toEqual([expect.stringContaining("독바를 띄우지 못했습니다")]);
  expect(await openWindows()).toEqual(["main"]);
  await expect(main.locator("html")).toHaveAttribute("data-desktop-shell", "desktop");
  expect(saved().shell).toBeUndefined();
});

test("저장하지 않은 변경이 있어 본 창을 닫지 않기로 하면 독바를 거두고 통합 화면에 남는다", async () => {
  await launch({});
  const main = await mainPage();
  main.on("dialog", () => {});
  await main.locator(".menubar").click({ position: { x: 400, y: 10 } });
  await main.evaluate(() => { window.addEventListener("beforeunload", (event) => event.preventDefault()); });
  const asked = () => app!.evaluate(() => (globalThis as unknown as Scope).relayAsked);
  const toDock = async () => {
    await main.getByRole("button", { name: "Relay 메뉴" }).click();
    await main.getByRole("menuitem", { name: "독바 분리 모드로 바꾸기" }).click();
  };
  await toDock();
  await expect.poll(asked, { timeout: 15_000 }).toBe(1);
  await expect.poll(openWindows).toEqual(["main"]);
  await expect(main.locator("html")).toHaveAttribute("data-desktop-shell", "desktop");
  expect(saved().shell).toBeUndefined();

  await app!.evaluate(() => { (globalThis as unknown as Scope).relayAnswer = 0; });
  await toDock();
  await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["dock"]);
  await expect.poll(() => saved().shell).toBe("dock");
});

test("독바를 다른 모니터로 옮기고, 그 모니터를 뽑으면 주 모니터로 돌아왔다가 다시 꽂으면 옮겨 간다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  const bounds = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  const home = await bounds();
  // 모니터가 한 대인 PC에서도 보도록 두 번째 모니터를 흉내 낸다.
  const plug = (on: boolean) => app!.evaluate(({ screen }, value) => {
    const scope = globalThis as unknown as { relayDisplays?: typeof screen.getAllDisplays };
    scope.relayDisplays ??= screen.getAllDisplays.bind(screen);
    const real = scope.relayDisplays();
    screen.getAllDisplays = () => (value ? [...real, { ...real[0]!, id: 77, label: "둘째", workArea: { x: 100, y: 50, width: 900, height: 500 } }] : real);
    screen.emit(value ? "display-added" : "display-removed");
  }, on);
  await plug(true);
  expect(await bounds()).toEqual(home);
  await app!.evaluate(() => { (globalThis as unknown as Scope).relayMenu = null; });
  await icon(dock, "Relay 메뉴").click({ button: "right" });
  await expect.poll(() => app!.evaluate(() => Boolean((globalThis as unknown as Scope).relayMenu))).toBe(true);
  const choices = await app!.evaluate(() => {
    const { items } = (globalThis as unknown as Scope).relayMenu!.items.find((entry) => entry.label === "모니터")!.submenu!;
    const labels = items.map((item) => `${item.checked ? "●" : "○"} ${item.label}`);
    items.at(-1)!.click();
    return labels;
  });
  expect(choices[0]).toBe("● 주 모니터");
  expect(choices.at(-1)).toMatch(/^○ \d+\. 둘째/);
  const second = { x: 100, y: 402, width: 900, height: 148 };
  await expect.poll(bounds).toEqual(second);
  expect(saved().dock).toEqual({ displayId: 77 });
  await plug(false);
  await expect.poll(bounds).toEqual(home);
  await plug(true);
  await expect.poll(bounds).toEqual(second);
});

test("독바 화면이 죽거나 서버가 꺼져도 스스로 돌아오고, 거듭 죽으면 통합 화면으로 연다", async () => {
  test.setTimeout(120_000);
  await launch({ shell: "dock" });
  await dockPage();
  const alive = () => app!.evaluate(async ({ BrowserWindow }) => {
    const page = BrowserWindow.getAllWindows().find((window) => new URL(window.webContents.getURL() || "about:blank").pathname === "/dock")?.webContents;
    if (!page || page.isCrashed() || page.isLoading()) return 0;
    return Promise.race([page.executeJavaScript("document.querySelectorAll('.dock-item').length") as Promise<number>, new Promise<number>((resolve) => setTimeout(() => resolve(0), 1000))]);
  });
  const crash = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => new URL(window.webContents.getURL()).pathname === "/dock")!.webContents.forcefullyCrashRenderer());

  // 서버가 꺼지면 앱이 되살리고, 독바는 떠 있던 그대로 이어진다.
  const server = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript("fetch('/api/v1/health').then((response) => response.headers.get('Relay-Pid'), () => null)") as Promise<string | null>);
  const first = await server();
  expect(first).toMatch(/^\d+$/);
  await run(path.join(root, "dist/relay.exe"), ["web", "--close", "--data-dir", directory], { windowsHide: true, timeout: 10_000 });
  await expect.poll(async () => { const now = await server(); return now !== null && now !== first; }, { timeout: 40_000 }).toBe(true);
  expect(await alive()).toBe(14);

  for (let turn = 0; turn < 3; turn++) {
    await crash();
    await expect.poll(alive, { timeout: 15_000 }).toBe(14);
  }
  expect(await openWindows()).toEqual(["dock"]);
  await crash();
  await expect.poll(openWindows, { timeout: 20_000 }).toEqual(["main"]);
  expect(await app!.evaluate(() => (globalThis as unknown as Scope).relayBalloons)).toEqual(["독바를 띄우지 못해 통합 화면으로 열었습니다."]);
  // 다음에 켤 때는 다시 독바로 해 본다.
  expect(saved().shell).toBe("dock");
});

test("독바 분리 모드에서 봇이 일을 마치면 알리고, 알림을 누르면 블루프린트 창이 그 답을 연다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  await dock.waitForResponse((response) => response.url().includes("/api/v1/inbox?"));
  await dock.evaluate(async () => { await fetch("/api/v1/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ senderName: "점검 봇", subject: "점검을 마쳤습니다", body: "모두 정상입니다.", state: "finished" }) }); });
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as Scope).relayNotes.map((note) => note.title)), { timeout: 15_000 }).toEqual(["[Relay] 점검 봇 작업 완료"]);
  await app!.evaluate(() => { (globalThis as unknown as Scope).relayNotes[0]!.emit("click"); });
  const canvas = await pageOf((url) => url.searchParams.get("window") === "blueprint");
  await expect(canvas.locator(".bp-inbox-reader h2").first()).toHaveText("점검을 마쳤습니다", { timeout: 15_000 });
  expect(await openWindows()).toEqual(["blueprint", "dock"]);
});

test("저장하지 않은 변경 때문에 앱을 끝내지 않으면 독바가 다시 뜬다", async () => {
  await launch({ shell: "dock" });
  const dock = await dockPage();
  await icon(dock, "메모").click();
  const notes = await pageOf((url) => url.searchParams.get("window") === "notes");
  notes.on("dialog", () => {});
  await notes.locator('.window[data-window="notes"]').click();
  await notes.evaluate(() => { window.addEventListener("beforeunload", (event) => event.preventDefault()); });
  await app!.evaluate(({ app: self }) => { self.quit(); });
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as Scope).relayAsked), { timeout: 15_000 }).toBe(1);
  await expect.poll(openWindows, { timeout: 15_000 }).toEqual(["dock", "notes"]);
  await dockPage();
  await app!.evaluate(() => { (globalThis as unknown as Scope).relayAnswer = 0; });
});
