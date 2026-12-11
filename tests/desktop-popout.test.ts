import { expect, test } from "bun:test";
import { CLEAR, popoutAppOf, popoutBounds, popoutHint, popoutOptions, supportsGlass } from "../desktop/src/main/popout";

const BASE = "http://127.0.0.1:7474";

test("the desktop app opens any app of its own server in an app window, including ones added after it was installed", () => {
  expect(popoutAppOf(`${BASE}/?window=notes`, BASE)).toBe("notes");
  expect(popoutAppOf(`${BASE}/?window=chat`, BASE)).toBe("chat");
  expect(popoutAppOf(`${BASE}/?window=some-new-app`, BASE)).toBe("some-new-app");
  expect(popoutOptions("some-new-app", "icon.png", "shell.js").title).toBe("Relay");
});

test("app windows show what is behind them through the glass on Windows 11 22H2 and later", () => {
  expect(supportsGlass("win32", "10.0.22621")).toBe(true);
  expect(supportsGlass("win32", "10.0.26300")).toBe(true);
  expect(supportsGlass("win32", "10.0.22000")).toBe(false);
  expect(supportsGlass("win32", "10.0.19045")).toBe(false);
  expect(supportsGlass("darwin", "25.0.0")).toBe(false);
  const glass = popoutOptions("chat", "icon.png", "shell.js", true);
  expect(glass).toMatchObject({ backgroundMaterial: "acrylic", backgroundColor: CLEAR, titleBarOverlay: { color: CLEAR } });
  const plain = popoutOptions("chat", "icon.png", "shell.js");
  expect(plain).not.toHaveProperty("backgroundMaterial");
  expect(plain.backgroundColor).not.toBe(CLEAR);
});

test("the size and place the page asked for are read from window.open, and odd values are dropped", () => {
  expect(popoutHint("popup,width=700,height=500,left=-80,top=60,minWidth=300,minHeight=460"))
    .toEqual({ bounds: { x: -80, y: 60, width: 700, height: 500 }, min: { width: 300, height: 460 } });
  expect(popoutHint("popup")).toEqual({ bounds: {}, min: {} });
  expect(popoutHint("width=abc,height=,left=1e9,minwidth=5")).toEqual({ bounds: { x: 32_000 }, min: { width: 200 } });
  expect(popoutOptions("calculator", "icon.png", "shell.js", false, { width: 300, height: 460 })).toMatchObject({ minWidth: 300, minHeight: 460 });
  expect(popoutOptions("notes", "icon.png", "shell.js")).toMatchObject({ minWidth: 420, minHeight: 320 });
});

test("an app window opens where it was left, then where the page asked, then in the middle of the screen in use", () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1040 }, second = { x: 1920, y: 0, width: 1280, height: 984 };
  const hint = popoutHint("popup,width=700,height=500,left=80,top=60");
  const saved = { x: 2000, y: 40, width: 900, height: 600 };
  expect(popoutBounds({ saved, hint, areas: [screen, second], near: screen })).toEqual(saved);
  expect(popoutBounds({ hint, areas: [screen], near: screen })).toEqual({ x: 80, y: 60, width: 700, height: 500 });
  expect(popoutBounds({ areas: [screen, second], near: second })).toEqual({ x: 2060, y: 132, width: 1000, height: 720 });
  // 두 번째 모니터를 뽑았으면 남은 모니터 가운데로 온다.
  expect(popoutBounds({ saved, hint, areas: [screen], near: screen })).toEqual({ x: 510, y: 220, width: 900, height: 600 });
  // 이미 그 자리에 다른 앱 창이 있으면 포개지 않는다.
  expect(popoutBounds({ areas: [screen], near: screen, taken: [{ x: 460, y: 160, width: 1000, height: 720 }] })).toMatchObject({ x: 488, y: 188 });
});

test("the desktop app leaves every other address to the browser", () => {
  for (const url of [
    "https://example.com/?window=chat", "http://127.0.0.1:7475/?window=chat", `${BASE}/api/v1/files/content?window=chat`, `${BASE}/`,
    `${BASE}/?window=`, `${BASE}/?window=notes&window=chat`, `${BASE}/?window=../icon`, `${BASE}/?window=Chat`, `${BASE}/?window=${"a".repeat(33)}`, "주소 아님",
  ]) expect(popoutAppOf(url, BASE)).toBeNull();
});
