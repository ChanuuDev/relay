import { expect, test } from "bun:test";
import { CLEAR, popoutAppOf, popoutOptions, supportsGlass } from "../desktop/src/main/popout";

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

test("the desktop app leaves every other address to the browser", () => {
  for (const url of [
    "https://example.com/?window=chat", "http://127.0.0.1:7475/?window=chat", `${BASE}/api/v1/files/content?window=chat`, `${BASE}/`,
    `${BASE}/?window=`, `${BASE}/?window=notes&window=chat`, `${BASE}/?window=../icon`, `${BASE}/?window=Chat`, `${BASE}/?window=${"a".repeat(33)}`, "주소 아님",
  ]) expect(popoutAppOf(url, BASE)).toBeNull();
});
