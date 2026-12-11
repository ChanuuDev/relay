import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { InboxMessage } from "@relay/core";
import { findPin, groupedApps, orderPins, placeApp, placePin, readPins, renamePin, samePath, ungroup } from "../desktop/src/main/dock-items";
import { atDockEdge, dockApps, dockBounds, dockShape, dockZoom, stackBounds } from "../desktop/src/main/dock-layout";
import { cleanDock, DOCK_DEFAULTS, dockSettingsOf } from "../desktop/src/main/dock-look";
import type { DockPin } from "../desktop/src/shared/types";
import { readConfig, writeConfig } from "../desktop/src/main/config";
import { DEFAULT_LOOK, readLook } from "../src/web/lib/dock-look";
import { readPins as readShownPins } from "../src/web/lib/dock-pins";
import { writeShown } from "../src/web/lib/dock-order";
import { finishedWatcher } from "../src/web/lib/inbox-notify";

test("the dock sits at the bottom middle of the work area and never grows past it", () => {
  expect(dockBounds(13, { x: 0, y: 0, width: 1920, height: 1032 })).toEqual({ x: 450, y: 884, width: 1020, height: 148 });
  // 왼쪽에 둔 모니터, 작업 표시줄이 위에 있는 모니터
  expect(dockBounds(13, { x: -2560, y: 48, width: 2560, height: 1392 })).toEqual({ x: -1790, y: 1292, width: 1020, height: 148 });
  expect(dockBounds(13, { x: 0, y: 0, width: 800, height: 560 })).toEqual({ x: 0, y: 412, width: 800, height: 148 });
  expect(dockBounds(13, { x: 0, y: 0, width: 1920, height: 1032 }, 1.25)).toEqual({ x: 323, y: 847, width: 1275, height: 185 });
});

test("the dock moves to the chosen edge and end of the screen, and turns upright at the sides", () => {
  const area = { x: 0, y: 40, width: 1920, height: 1040 };
  const at = (change: object) => dockBounds(13, area, 1, { ...DOCK_DEFAULTS, ...change });
  expect(at({ side: "top" })).toEqual({ x: 450, y: 40, width: 1020, height: 148 });
  expect(at({ side: "left" })).toEqual({ x: 0, y: 50, width: 304, height: 1020 });
  expect(at({ side: "right", align: "end" })).toEqual({ x: 1616, y: 60, width: 304, height: 1020 });
  expect(at({ align: "start" })).toEqual({ x: 0, y: 932, width: 1020, height: 148 });
  expect(at({ side: "top", align: "end" }).x).toBe(900);
  // 작은 화면의 세로 독바는 작업 영역의 높이를 넘지 않는다.
  expect(dockBounds(20, { x: 0, y: 0, width: 1280, height: 680 }, 1, { ...DOCK_DEFAULTS, side: "left" })).toEqual({ x: 0, y: 0, width: 304, height: 680 });
  // 아이콘이 크거나 간격이 넓으면 그만큼 두꺼워진다.
  expect(at({ size: 64, magnify: 200, gap: 32 }).height).toBeGreaterThan(at({}).height + 50);
});

test("a hidden dock comes back when the pointer reaches its edge of the screen, even past the taskbar", () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 }, dock = { x: 450, y: 892, width: 1020, height: 148 };
  expect(atDockEdge({ x: 900, y: 1079 }, dock, display, "bottom")).toBe(true);
  expect(atDockEdge({ x: 900, y: 1060 }, dock, display, "bottom")).toBe(false);
  expect(atDockEdge({ x: 100, y: 1079 }, dock, display, "bottom")).toBe(false);
  // 나온 뒤에는 작업 표시줄을 지나 올라오는 동안에도 숨지 않는다.
  expect(atDockEdge({ x: 900, y: 1045 }, dock, display, "bottom", true)).toBe(true);
  expect(atDockEdge({ x: 900, y: 900 }, dock, display, "bottom", true)).toBe(false);
  const left = { x: 0, y: 10, width: 304, height: 1020 };
  expect(atDockEdge({ x: 0, y: 500 }, left, display, "left")).toBe(true);
  expect(atDockEdge({ x: 1919, y: 500 }, left, display, "left")).toBe(false);
  expect(atDockEdge({ x: 1919, y: 500 }, { ...left, x: 1616 }, display, "right")).toBe(true);
  expect(atDockEdge({ x: 900, y: 0 }, { ...dock, y: 0 }, display, "top")).toBe(true);
  // 옆 모니터의 끝이 아니다.
  expect(atDockEdge({ x: 1921, y: 500 }, { ...left, x: 1616 }, display, "right")).toBe(false);
});

test("an opened folder sits next to its icon, inside the work area", () => {
  const area = { x: 0, y: 0, width: 1920, height: 1032 }, size = { width: 400, height: 300 };
  expect(stackBounds({ x: 900, y: 960, width: 48, height: 48 }, size, area, "bottom")).toEqual({ x: 724, y: 652, width: 400, height: 300 });
  expect(stackBounds({ x: 20, y: 500, width: 48, height: 48 }, size, area, "left")).toEqual({ x: 76, y: 374, width: 400, height: 300 });
  expect(stackBounds({ x: 1850, y: 10, width: 48, height: 48 }, size, area, "right")).toEqual({ x: 1442, y: 0, width: 400, height: 300 });
  expect(stackBounds({ x: 10, y: 10, width: 48, height: 48 }, { width: 400, height: 4000 }, area, "top")).toEqual({ x: 0, y: 0, width: 400, height: 1032 });
});

test("dock settings keep only known keys and sane values", () => {
  expect(cleanDock({ side: "left", align: "middle", size: 500, magnify: 20, fill: 50.4, gap: NaN, labels: false, dots: "x", hidden: ["notes", "notes", 3, "../x"], displayId: null, evil: 1 }))
    .toEqual({ side: "left", size: 64, magnify: 100, fill: 50, labels: false, hidden: ["notes"], displayId: null });
  for (const odd of [null, "x", 3, []]) expect(cleanDock(odd)).toEqual({});
  expect(dockSettingsOf({ side: "top" })).toEqual({ ...DOCK_DEFAULTS, side: "top" });
  // 화면의 기본값은 앱의 기본값과 같다.
  expect(readLook(DOCK_DEFAULTS)).toEqual(DEFAULT_LOOK);
  const { alwaysOnTop: _top, autoHide: _hide, displayId: _display, ...look } = DOCK_DEFAULTS;
  expect(DEFAULT_LOOK as unknown).toEqual(look);
  expect(readLook({ side: "x", size: "big", hidden: 3 })).toEqual(DEFAULT_LOOK);
});

test("shortcuts and folders on the dock can be placed, put away, renamed and taken apart", () => {
  const file = (id: string): DockPin => ({ id, kind: "file", name: id, path: `C:/${id}.exe` });
  const group = (id: string, ...items: string[]): DockPin => ({ id, kind: "group", name: id, items: items.map(file) as never });
  const ids = (pins: DockPin[]) => pins.map((pin) => (pin.kind === "group" ? `${pin.id}(${pin.items.map(({ id }) => id).join(" ")})` : pin.id)).join(" ");
  let pins = placePin(placePin([], file("a")), file("b"));
  pins = placePin(pins, group("g"), { index: 1 });
  expect(ids(pins)).toBe("a g() b");
  pins = placePin(pins, file("b"), { into: "g" });
  expect(ids(pins)).toBe("a g(b)");
  expect(findPin(pins, "b")?.kind).toBe("file");
  // 앱은 폴더 안에서만 살고, 폴더를 옮겨 다니며, 꺼내면 사라진다(앱 줄로 돌아간다).
  pins = placeApp(pins, "notes", "n", "g");
  pins = placePin(pins, group("h"));
  pins = placeApp(pins, "notes", "other", "h");
  expect(ids(pins)).toBe("a g(b) h(n)");
  expect(groupedApps(pins)).toEqual(["notes"]);
  expect(ids(placePin(pins, findPin(pins, "n")!))).toBe("a g(b) h()");
  expect(ids(placeApp(pins, "../x", "x", "g"))).toBe("a g(b) h(n)");
  // 폴더 안에 폴더는 넣지 않는다.
  expect(ids(placePin(pins, pins[2]!, { into: "g" }))).toBe("a g(b) h(n)");
  // 자리를 옮긴다.
  expect(ids(placePin(pins, pins[0]!, { index: 3 }))).toBe("g(b) h(n) a");
  expect(ids(orderPins(pins, ["h", 3, "ghost", "a"]))).toBe("h(n) a g(b)");
  expect(renamePin(pins, "b", "  새   이름 ").flatMap((pin) => (pin.kind === "group" ? pin.items : [])).find(({ id }) => id === "b")).toMatchObject({ name: "새 이름" });
  expect(renamePin(pins, "a", "   ")[0]).toMatchObject({ name: "a" });
  expect(ids(ungroup(pins, "g"))).toBe("a b h(n)");
  expect(ids(ungroup(pins, "h"))).toBe("a g(b)");
  expect(samePath(pins, "c:/A.EXE")?.id).toBe("a");
  expect(samePath(pins, "c:/b.exe")).toBeNull();
  expect(samePath(pins, "c:/b.exe", "g")?.id).toBe("b");

  // 저장해 둔 것을 다시 읽는다. 깨진 것과 겹친 것은 버린다.
  expect(readPins(JSON.parse(JSON.stringify(pins)))).toEqual(pins);
  expect(readPins([file("a"), file("a"), { id: "x", kind: "app", app: "notes" }, { id: "y", kind: "file" }, { id: "../z", kind: "group", items: [] }, null, { id: "g", kind: "group", items: [{ id: "q", kind: "group", items: [] }, file("b")] }]) )
    .toEqual([file("a"), { id: "g", kind: "group", name: "폴더", items: [file("b")] }] as DockPin[]);
  expect(readPins("아님")).toEqual([]);
  expect(readShownPins([{ id: "a", kind: "file", name: "가", path: "C:/비밀" }, { id: "g", kind: "group", name: "나", items: [{ id: "n", kind: "app", app: "notes" }, { kind: "file" }] }, 3]))
    .toEqual([{ id: "a", kind: "file", name: "가" }, { id: "g", kind: "group", name: "나", items: [{ id: "n", kind: "app", app: "notes" }] }]);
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
