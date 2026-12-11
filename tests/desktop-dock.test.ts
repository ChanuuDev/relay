import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { InboxMessage } from "@relay/core";
import { dockApps, dockBounds, dockShape, dockZoom } from "../desktop/src/main/dock-layout";
import { readConfig, writeConfig } from "../desktop/src/main/config";
import { writeShown } from "../src/web/lib/dock-order";
import { finishedWatcher } from "../src/web/lib/inbox-notify";

test("the dock sits at the bottom middle of the work area and never grows past it", () => {
  expect(dockBounds(13, { x: 0, y: 0, width: 1920, height: 1032 })).toEqual({ x: 450, y: 884, width: 1020, height: 148 });
  // 왼쪽에 둔 모니터, 작업 표시줄이 위에 있는 모니터
  expect(dockBounds(13, { x: -2560, y: 48, width: 2560, height: 1392 })).toEqual({ x: -1790, y: 1292, width: 1020, height: 148 });
  expect(dockBounds(13, { x: 0, y: 0, width: 800, height: 560 })).toEqual({ x: 0, y: 412, width: 800, height: 148 });
  expect(dockBounds(13, { x: 0, y: 0, width: 1920, height: 1032 }, 1.25)).toEqual({ x: 323, y: 847, width: 1275, height: 185 });
});

test("the dock takes the pointer only inside the boxes its page names, cut to the window", () => {
  const size = { width: 1020, height: 148 };
  expect(dockShape([{ x: 60.4, y: 70.6, width: 800.2, height: 90 }], size)).toEqual([{ x: 60, y: 70, width: 801, height: 78 }]);
  expect(dockShape([{ x: -20, y: -20, width: 3000, height: 3000 }], size)).toEqual([{ x: 0, y: 0, width: 1020, height: 148 }]);
  expect(dockShape([{ x: 10, y: 10, width: 100, height: 20 }], { width: 1275, height: 185 }, 1.25)).toEqual([{ x: 12, y: 12, width: 126, height: 26 }]);
  // 이상한 값과 빈 네모는 버린다. 남는 것이 없으면 모양을 바꾸지 않도록 빈 목록을 준다.
  for (const odd of [null, "x", {}, [], [null], [{ x: 0, y: 0, width: NaN, height: 3 }], [{ x: 0, y: 0, width: 0, height: 3 }], [{ x: 4000, y: 0, width: 10, height: 10 }], [{ x: "1", y: 0, width: 1, height: 1 }]]) expect(dockShape(odd, size)).toEqual([]);
  expect(dockShape(Array(5).fill({ x: 0, y: 0, width: 5, height: 5 }), size)).toHaveLength(2);
  expect([1.25, 0.1, 9, NaN, "1", undefined].map(dockZoom)).toEqual([1.25, 1, 1, 1, 1, 1]);
});

test("the dock's app list is read from its page, and odd entries are dropped", () => {
  expect(dockApps([{ id: "notes", title: " 메모 ", width: 1000, height: 720, minWidth: 480, minHeight: 360 }, { id: "later-app" }, { id: "notes", title: "또" }, { id: "../icon" }, null, 3]))
    .toEqual([{ id: "notes", title: "메모", bounds: { width: 1000, height: 720 }, min: { width: 480, height: 360 } }, { id: "later-app", title: "later-app", bounds: {}, min: {} }]);
  expect(dockApps([{ id: "notes", width: 99_999, height: 1, minWidth: "x" }])).toEqual([{ id: "notes", title: "notes", bounds: { width: 8000, height: 150 }, min: {} }]);
  expect(dockApps("아님")).toEqual([]);
});

test("reordering the dock keeps the apps it hides where they were", () => {
  expect(writeShown(["sessions", "command", "notes", "youtube", "chat"], ["chat", "sessions", "notes"])).toEqual(["chat", "command", "sessions", "youtube", "notes"]);
});

test("only work that finished after the first look at the inbox is announced, and only once", () => {
  const message = (id: string, state: InboxMessage["state"], readAt: string | null = null) => ({ id, state, readAt }) as InboxMessage;
  const fresh = finishedWatcher();
  expect(fresh([message("old", "finished"), message("running", "running" as InboxMessage["state"])])).toEqual([]);
  expect(fresh([message("old", "finished"), message("running", "finished"), message("read", "finished", "2026-01-01")]).map(({ id }) => id)).toEqual(["running"]);
  expect(fresh([message("running", "finished")])).toEqual([]);
});

const before = process.env.RELAY_DATA_DIR;
let directory: string;
beforeAll(() => { directory = mkdtempSync(path.join(os.tmpdir(), "relay-dock-test-")); process.env.RELAY_DATA_DIR = directory; });
afterAll(() => {
  if (before === undefined) delete process.env.RELAY_DATA_DIR; else process.env.RELAY_DATA_DIR = before;
  rmSync(directory, { recursive: true, force: true });
});

test("the screen mode and dock settings survive the desktop app rewriting its settings", () => {
  const file = path.join(directory, "config.json");
  const desktop = { autoLaunch: false, closeToTray: true, shell: "dock", dock: { alwaysOnTop: false, autoHide: true, displayId: 7 } };
  writeFileSync(file, JSON.stringify({ schemaVersion: 2, webPort: 7474, mode: "local", desktop }));
  writeConfig(readConfig());
  expect(JSON.parse(readFileSync(file, "utf8")).desktop).toMatchObject(desktop);
  // 통합 화면은 적지 않는 것과 같고, 이상한 값은 버린다.
  writeFileSync(file, JSON.stringify({ schemaVersion: 2, desktop: { shell: "엉뚱", dock: { alwaysOnTop: "x", displayId: "y" } } }));
  expect(readConfig().desktop).toEqual({ keepServerRunning: false, autoLaunch: true, closeToTray: true, dock: {} });
});

test("settings are saved even while another process keeps reading them", async () => {
  const file = path.join(directory, "config.json");
  writeFileSync(file, JSON.stringify({ schemaVersion: 2 }));
  const reader = spawn(process.execPath, ["-e", `const fs = require("node:fs"); console.log("읽기"); for (;;) { try { fs.readFileSync(${JSON.stringify(file)}); } catch {} }`], { windowsHide: true });
  try {
    await new Promise((resolve) => reader.stdout.once("data", resolve));
    for (let turn = 1; turn <= 30; turn++) expect(writeConfig({ ...readConfig(), retentionDays: turn }).retentionDays).toBe(turn);
  } finally { reader.kill(); }
});
