import { test, expect, _electron as electron, type ElectronApplication } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createServer } from "node:net";

// 봇 설정의 「PC를 켤 때 Relay 켜기」가 앱 설정과 이어지는지 본다.
const root = path.resolve(__dirname, "../..");
let app: ElectronApplication | undefined;
let directory: string;

const settings = () => JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8")) as { desktop?: { autoLaunch?: boolean; closeToTray?: boolean } };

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
    // 봇 설정 창이 이 PC의 진짜 에이전트를 띄우지 않게 한다.
    ...Object.fromEntries(["CLAUDE", "CODEX", "ANTIGRAVITY", "GROK"].map((name) => [`RELAY_${name}_CLI`, path.join(directory, "없는-에이전트.exe")])) } });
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

test("봇 설정에서 PC를 켤 때 Relay가 켜지게 하고, 그 값이 앱 설정에 남는다", async () => {
  const main = await app!.firstWindow();
  await expect(main.locator("#connection-state")).toContainText("연결됨", { timeout: 30_000 });
  await expect(main.locator("html")).toHaveAttribute("data-desktop-startup", "0");

  await main.locator('.dock-item[aria-label="채팅"]').click();
  const chat = main.locator('.window[data-window="chat"]');
  await chat.getByRole("button", { name: "봇 만들기" }).first().click();
  const toggle = main.locator(".planner-dialog.botset").getByRole("switch", { name: "PC를 켤 때 Relay 켜기" });
  await expect(toggle).not.toBeChecked();
  await toggle.locator("..").click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => settings().desktop).toMatchObject({ autoLaunch: true, closeToTray: true });
  // 본 화면에는 여전히 앱 설정 API가 없다.
  expect(await main.evaluate(() => "relayDesktop" in window)).toBe(false);
  await toggle.locator("..").click();
  await expect.poll(() => settings().desktop?.autoLaunch).toBe(false);
});
