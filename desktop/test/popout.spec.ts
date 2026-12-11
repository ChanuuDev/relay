import { test, expect, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import { supportsGlass } from "../src/main/popout";

// 「새 창으로 열기」가 브라우저가 아니라 앱 창으로 뜨는지 본다(메모 창의 자세한 동작은 wizard.spec.ts가 본다).
const root = path.resolve(__dirname, "../..");
let app: ElectronApplication | undefined;
let directory: string;

test.beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "relay-desktop-test-"));
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  writeFileSync(path.join(directory, "config.json"), JSON.stringify({ schemaVersion: 2, webPort: port, mode: "local", desktop: { autoLaunch: false, closeToTray: true } }));
  app = await electron.launch({ args: [path.join(root, "desktop"), `--user-data-dir=${path.join(directory, "electron")}`], env: { ...process.env,
    RELAY_USER_HOME: path.join(directory, "home"), CODEX_HOME: path.join(directory, "home/.codex"), GROK_HOME: path.join(directory, "home/.grok"),
    RELAY_DATA_DIR: directory, RELAY_DESKTOP_NO_INSTALL: "1", RELAY_DESKTOP_RELAY_EXE: path.join(root, "dist", "relay.exe"),
    ...Object.fromEntries(["CLAUDE", "CODEX", "ANTIGRAVITY", "GROK"].map((name) => [`RELAY_${name}_CLI`, path.join(directory, "없는-에이전트.exe")])) } });
  // 시험이 실제 브라우저를 띄우지 않게 바깥 링크 열기를 가로챈다.
  await app.evaluate(({ shell }) => {
    const scope = globalThis as unknown as { relayExternal: string[] };
    scope.relayExternal = [];
    shell.openExternal = async (url: string) => { scope.relayExternal.push(url); };
  });
});

test.afterEach(async () => {
  const child = app?.process();
  const closing = app?.close();
  if (child) await expect.poll(() => child.exitCode, { timeout: 10_000 }).not.toBeNull();
  await promisify(execFile)(path.join(root, "dist/relay.exe"), ["web", "--close", "--data-dir", directory], { windowsHide: true, timeout: 10_000 }).catch(() => {});
  await closing;
  if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith("relay-desktop-test-")) throw new Error("Unsafe cleanup target");
  rmSync(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
});

const external = () => app!.evaluate(() => (globalThis as unknown as { relayExternal: string[] }).relayExternal);
/** 떠 있는 앱 창의 `window` 값(본 창은 빈 글). */
const openWindows = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed())
  .map((window) => new URL(window.webContents.getURL()).searchParams.get("window") ?? "").sort());
const closeWindow = (name: string) => app!.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes(`window=${value}`))?.close(), name);
const popupFrom = async (page: Page, name: string) => {
  const opening = app!.waitForEvent("window");
  await page.evaluate((value) => { window.open(`/?window=${value}`, "_blank", "popup,width=700,height=500"); }, name);
  return opening;
};

test("채팅은 앱 창으로 뜨고, 그 창에서 연 메모도 앱 창으로 떠 채팅 창을 닫아도 남는다", async ({}, testInfo) => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await expect(main.locator("html")).toHaveAttribute("data-desktop-popout", "1");

  // Dock 아이콘의 오른쪽 메뉴로 띄운다.
  await main.locator('.dock-item[aria-label="채팅"]').click({ button: "right" });
  const opening = app!.waitForEvent("window");
  await main.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  const chat = await opening;
  await expect(chat.locator('.window[data-window="chat"]')).toHaveAttribute("data-popout", "");
  await expect(chat).toHaveTitle("채팅");
  // 메모 창처럼 화면의 상단바가 제목 표시줄을 대신하고, 주소창이 없다.
  await expect(chat.locator("html")).toHaveAttribute("data-titlebar", "overlay");
  expect(await chat.evaluate(() => window.outerHeight - window.innerHeight)).toBeLessThan(24);
  expect(await openWindows()).toEqual(["", "chat"]);
  // Windows 11이면 Relay 배경화면 대신 창 뒤의 실제 배경이 비치도록 화면 바탕을 비운다(투명 효과를 꺼 둔 PC는 빼고). 본 창은 그대로다.
  if (supportsGlass(process.platform, os.release())) {
    await expect(chat.locator("html")).toHaveAttribute("data-native-glass", "1");
    if (!await chat.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches)) {
      expect(await chat.evaluate(() => [document.documentElement, document.body].map((element) => getComputedStyle(element).backgroundColor))).toEqual(["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);
      await expect(chat.locator(".desktop > .wallpaper")).toBeHidden();
    }
    await expect(main.locator("html")).not.toHaveAttribute("data-native-glass", "1");
  }
  const native = await app!.evaluate(async ({ BrowserWindow, desktopCapturer }) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes("window=chat"))!;
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: window.getBounds() });
    return sources.find((source) => source.id === window.getMediaSourceId())?.thumbnail.toPNG().toString("base64");
  });
  if (native) {
    const target = testInfo.outputPath("chat-popout-window-native.png");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(native, "base64"));
  }

  // 채팅 창에서 메모를 열면(붙인 메모를 누름) 브라우저가 아니라 메모 앱 창이 뜬다.
  const notes = await popupFrom(chat, "notes");
  await expect(notes.locator('.window[data-window="notes"]')).toHaveAttribute("data-popout", "");
  expect(await openWindows()).toEqual(["", "chat", "notes"]);
  // 이미 떠 있으면 새로 만들지 않는다.
  await chat.evaluate(() => { window.open("/?window=notes", "_blank", "popup"); });
  await chat.evaluate(() => { window.open("https://example.com/docs", "_blank", "noopener"); });
  await expect.poll(external).toEqual(["https://example.com/docs"]);
  expect(await openWindows()).toEqual(["", "chat", "notes"]);

  // 채팅 창을 닫아도 거기서 연 메모 창은 남고, 메모 창의 바깥 링크는 기본 브라우저로 간다.
  await closeWindow("chat");
  await expect.poll(openWindows).toEqual(["", "notes"]);
  await notes.evaluate(() => { window.open("https://example.com/more", "_blank", "noopener"); });
  await expect.poll(external).toEqual(["https://example.com/docs", "https://example.com/more"]);
});

test("앱 창은 저마다 다른 프로세스에서 돌고, 제 아이콘을 달고, 닫은 자리에 다시 뜬다", async () => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await app!.evaluate(({ BrowserWindow }) => {
    const scope = globalThis as unknown as { relayIcons: number };
    scope.relayIcons = 0;
    const original = BrowserWindow.prototype.setIcon;
    BrowserWindow.prototype.setIcon = function (icon) { scope.relayIcons++; return original.call(this, icon); };
  });
  await popupFrom(main, "notes");
  const chat = await popupFrom(main, "chat");
  await expect(chat.locator('.window[data-window="chat"]')).toBeVisible();
  const processes = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.webContents.getOSProcessId()));
  expect(new Set(processes).size).toBe(3);
  await expect.poll(() => app!.evaluate(() => (globalThis as unknown as { relayIcons: number }).relayIcons)).toBe(2);

  const state = (name: string) => app!.evaluate(({ BrowserWindow }, value) => {
    const window = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes(`window=${value}`))!;
    return { ...window.getNormalBounds(), min: window.getMinimumSize(), maximized: window.isMaximized() };
  }, name);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("window=chat"))!.setBounds({ x: 60, y: 50, width: 640, height: 480 }));
  await closeWindow("chat");
  await expect.poll(openWindows).toEqual(["", "notes"]);
  await popupFrom(main, "chat");
  const back = await state("chat");
  for (const [key, value] of Object.entries({ x: 60, y: 50, width: 640, height: 480 })) expect(Math.abs(back[key as "x"] - value), key).toBeLessThanOrEqual(2);

  // 처음 여는 앱은 화면이 정한 크기와 가장 작은 크기를 따른다.
  const opening = app!.waitForEvent("window");
  await main.evaluate(() => { window.open("/?window=calculator", "_blank", "popup,width=500,height=520,left=80,top=60,minWidth=300,minHeight=460"); });
  await opening;
  const calculator = await state("calculator");
  expect(calculator.min).toEqual([300, 460]);
  expect(Math.abs(calculator.width - 500)).toBeLessThanOrEqual(2);
});

test("앱 창에서 메모를 열면 메모 앱 창이 그 메모를 띄우고, 이미 떠 있으면 다시 불러오지 않고 되살려 그 메모를 고른다", async () => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await main.evaluate(async () => {
    const at = Date.now(), headers = { "Content-Type": "application/json" };
    const note = (id: string, title: string) => ({ id, kind: "note", parentId: null, title, body: "본문", position: null, createdAt: at, updatedAt: at });
    await fetch("/api/v1/notes", { method: "POST", headers, body: JSON.stringify({ upserts: [note("note-a", "첫째 메모"), note("note-b", "둘째 메모")], deletes: [] }) });
    await fetch("/api/v1/tasks", { method: "POST", headers, body: JSON.stringify({ upserts: [{ id: "task-1", title: "메모 잇기", project: "", provider: null, status: "doing", notes: ["note-a", "note-b"], createdAt: at, updatedAt: at }], deletes: [] }) });
  });
  const tasks = await popupFrom(main, "tasks");
  await tasks.locator(".tasks-row", { hasText: "메모 잇기" }).click();
  const chip = (title: string) => tasks.locator(".planner-chip", { hasText: title }).locator(".planner-chip-open");
  const opening = app!.waitForEvent("window");
  await chip("첫째 메모").click();
  const notes = await opening;
  const chosen = notes.locator('[role=treeitem][aria-selected="true"]');
  await expect(chosen).toContainText("첫째 메모");
  expect(await openWindows()).toEqual(["", "notes", "tasks"]);

  const minimized = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("window=notes"))!.isMinimized());
  await notes.evaluate(() => { (window as unknown as { stillHere: boolean }).stillHere = true; });
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes("window=notes"))!.minimize());
  await expect.poll(minimized).toBe(true);
  await chip("둘째 메모").click();
  await expect.poll(minimized).toBe(false);
  await expect(chosen).toContainText("둘째 메모");
  expect(await notes.evaluate(() => (window as unknown as { stillHere?: boolean }).stillHere)).toBe(true);
  expect(await openWindows()).toEqual(["", "notes", "tasks"]);
});

test("저장하지 않은 변경이 있는 창은 닫을지 묻고, 취소하면 남는다", async () => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await app!.evaluate(({ dialog }) => {
    const scope = globalThis as unknown as { relayAsked: number; relayAnswer: number };
    scope.relayAsked = 0; scope.relayAnswer = 1;
    dialog.showMessageBoxSync = (() => { scope.relayAsked++; return scope.relayAnswer; }) as typeof dialog.showMessageBoxSync;
  });
  const asked = () => app!.evaluate(() => (globalThis as unknown as { relayAsked: number }).relayAsked);
  const notes = await popupFrom(main, "notes");
  // 듣는 쪽이 없으면 Playwright가 닫기 확인을 스스로 처리하려 들어 앱과 부딪힌다.
  notes.on("dialog", () => {});
  await notes.locator('.window[data-window="notes"]').click();
  await notes.evaluate(() => { window.addEventListener("beforeunload", (event) => event.preventDefault()); });
  await closeWindow("notes");
  await expect.poll(asked).toBe(1);
  expect(await openWindows()).toEqual(["", "notes"]);
  await app!.evaluate(() => { (globalThis as unknown as { relayAnswer: number }).relayAnswer = 0; });
  await closeWindow("notes");
  await expect.poll(openWindows).toEqual([""]);
  expect(await asked()).toBe(2);
});

test("앱이 만들어질 때 없던 앱도 브라우저가 아니라 앱 창으로 띄운다", async () => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await popupFrom(main, "later-app");
  expect(await openWindows()).toEqual(["", "later-app"]);
  expect(await external()).toEqual([]);
});
