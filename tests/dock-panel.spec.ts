import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { env, root, shot, useRelayServer } from "./web-helpers";

// 「독바 설정」 창(/dock-settings)과 펼친 폴더(/dock-stack)의 화면. 창을 띄우는 일은 Windows 앱이 하므로 desktop/test/dock.spec.ts가 본다.
useRelayServer();

const PICTURE = readFileSync(path.join(root, "src/web/public/icons/mobile/app-192.png")).toString("base64");
const SETTINGS = { alwaysOnTop: true, autoHide: false, displayId: null, side: "bottom", align: "center", gap: 12, size: 48, magnify: 167, fill: 84, labels: true, dots: true, bounce: true, speed: "normal", stack: "grid", hidden: [] as string[] };
const DISPLAYS = [{ id: 11, name: "DELL U2720Q", width: 2560, height: 1440, primary: true }, { id: 22, name: "내장 디스플레이", width: 1920, height: 1080, primary: false }];
const PINS = [
  { id: "f1", kind: "file", name: "회의록.docx", icon: PICTURE }, { id: "d1", kind: "folder", name: "내 문서" },
  { id: "g1", kind: "group", name: "자주 쓰는 것", items: [{ id: "a1", kind: "app", app: "youtube" }, { id: "f2", kind: "file", name: "계산기", icon: PICTURE }] },
];
type Message = { type: string } & Record<string, unknown>;

async function open(page: Page, address: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    const told: unknown[] = [];
    (window as unknown as { told: unknown[] }).told = told;
    window.addEventListener("relay:panel", (event) => told.push((event as CustomEvent).detail));
  });
  await page.goto(`${env.url}${address}`);
  await expect.poll(() => told(page, "ready")).not.toEqual([]);
}
const told = (page: Page, type: string) => page.evaluate((name) => ((window as unknown as { told: Message[] }).told ?? []).filter((item) => item.type === name), type);
const last = async (page: Page, type: string) => (await told(page, type)).at(-1);
const say = (page: Page, message: Message) => page.evaluate((detail) => { window.dispatchEvent(new CustomEvent("relay:panel-state", { detail })); }, message);
const state = (page: Page, change: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => say(page, { type: "state", mode: "dock", settings: { ...SETTINGS, ...settings }, pins: PINS, displays: DISPLAYS, ...change });
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "독바 설정" }).getByRole("button", { name, exact: true }).click();

test("독바 설정: 긴 모니터 이름과 해상도, 가장자리 전체 호출", async ({ page }) => {
  await open(page, "/dock-settings", { width: 700, height: 500 });
  const displays = [2, 3].map((n) => ({ id: 100 + n, name: String.raw`\\.\DISPLAY` + n, width: 2560, height: 1440 }));
  await state(page, { displays }, { autoHide: true });
  await page.evaluate(() => document.documentElement.style.setProperty("--ui-scale", "1.4"));
  await page.locator("#dockset-display").click();
  const options = page.getByRole("option");
  await expect(options).toHaveCount(3);
  await shot(page, "dock-monitors");
  expect(await options.evaluateAll((items) => items.every((item) => {
    const row = item.getBoundingClientRect(), label = item.lastElementChild!.getBoundingClientRect();
    return label.top >= row.top && label.bottom <= row.bottom && item.scrollWidth <= item.clientWidth;
  }))).toBe(true);
  await options.last().click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { displayId: 103 } });
  await section(page, "보이기");
  const edge = page.locator("#dockset-full-edge");
  await expect(edge).not.toBeChecked();
  await page.locator('label[for="dockset-full-edge"]').click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { fullEdge: true } });
  await expect(edge).toBeChecked();
  await shot(page, "dock-full-edge");
});

test("독바 설정: 위치·보이기·모양을 바꾸면 앱에 알리고 그림으로 보인다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, "/dock-settings", { width: 860, height: 680 });
  expect(await last(page, "theme")).toMatchObject({ dark: true });
  await state(page);

  // 위치
  await expect(page.getByRole("heading", { name: "위치" })).toBeVisible();
  const spots = page.getByRole("radiogroup", { name: "독바 자리" });
  await expect(spots.getByRole("radio")).toHaveCount(12);
  await expect(spots.getByRole("radio", { name: "아래 가운데" })).toBeChecked();
  await page.waitForTimeout(400);
  await shot(page, "place-dark");
  // 작은 독바가 그림의 맨 아래 가운데에 있다.
  const screen = async () => (await page.locator(".dockset-stage .dockset-screen").boundingBox())!, mini = async () => (await page.locator(".dockset-stage .dockset-mini > span").boundingBox())!;
  let [frame, bar] = [await screen(), await mini()];
  expect(Math.abs(bar.x + bar.width / 2 - frame.x - frame.width / 2)).toBeLessThan(2);
  expect(bar.y).toBeGreaterThan(frame.y + frame.height * 0.75);
  await spots.getByRole("radio", { name: "왼쪽 위쪽" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { side: "left", align: "start" } });
  await expect(page.locator(".dockset-mini").first()).toHaveAttribute("data-side", "left");
  await page.waitForTimeout(400);
  [frame, bar] = [await screen(), await mini()];
  expect(bar.height).toBeGreaterThan(bar.width * 3);
  expect(bar.x - frame.x).toBeLessThan(20);
  expect(bar.y - frame.y).toBeLessThan(20);
  await shot(page, "place-left");
  await page.getByRole("radiogroup", { name: "가장자리" }).getByRole("radio", { name: "오른쪽" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { side: "right" } });
  // 세로 독바의 맞춤은 위쪽·가운데·아래쪽이다.
  await page.getByRole("radiogroup", { name: "맞춤" }).getByRole("radio", { name: "아래쪽" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { align: "end" } });
  await page.getByLabel("화면 끝과의 간격").fill("24");
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { gap: 24 } });
  await page.locator("#dockset-display").click();
  await page.getByRole("option", { name: "2. 내장 디스플레이 (1920×1080)" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { displayId: 22 } });

  // 보이기
  await section(page, "보이기");
  await expect(page.getByRole("radio", { name: /항상 보이기/ })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "올라오는 빠르기" })).toHaveCount(0);
  await page.getByRole("radio", { name: /자동 숨기기/ }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { autoHide: true } });
  await page.getByRole("radio", { name: "느리게" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { speed: "slow" } });
  await page.getByText("다른 창 위에 두기").click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { alwaysOnTop: false } });
  await state(page, {}, { autoHide: true });
  await shot(page, "show-dark");

  // 모양
  await section(page, "모양");
  await state(page);
  await shot(page, "look-dark");
  await page.getByLabel("아이콘 크기").fill("64");
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { size: 64 } });
  await page.getByLabel("포인터를 올리면 커지기").fill("100");
  await expect(page.locator('output[for="dockset-magnify"]')).toHaveText("끔");
  await page.getByLabel("바탕 진하기").fill("30");
  await page.getByText("열린 앱 표시").click();
  await expect.poll(async () => Object.assign({}, ...(await told(page, "set")).map(({ change }) => change))).toMatchObject({ size: 64, magnify: 100, fill: 30, dots: false });
  await page.waitForTimeout(300);
  await shot(page, "look-changed");
  const preview = (await page.locator(".dockset-preview").boundingBox())!, big = (await page.locator(".dockset-bar").boundingBox())!;
  expect(big.x).toBeGreaterThan(preview.x);
  expect(big.x + big.width).toBeLessThan(preview.x + preview.width);

  // 앱
  await section(page, "앱");
  const apps = page.locator(".dockset-apps").getByRole("switch");
  await expect(apps).toHaveCount(17);
  await page.getByRole("switch", { name: "메모", exact: true }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { hidden: ["notes"] } });
  await shot(page, "apps-dark");
  await page.getByRole("button", { name: "모두 놓기" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { hidden: [] } });

  await page.getByRole("button", { name: "기본값으로 되돌리기" }).click();
  expect(await told(page, "reset")).toHaveLength(1);
  await page.locator(".dockset-mode .planner-switch").click();
  expect(await last(page, "mode")).toEqual({ type: "mode", mode: "desktop" });
  await state(page, { mode: "desktop" });
  await page.getByRole("button", { name: "켜기" }).click();
  expect(await last(page, "mode")).toEqual({ type: "mode", mode: "dock" });
  await shot(page, "apps-desktop-mode");
  await page.keyboard.press("Escape");
  expect(await told(page, "close")).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("독바 설정: 바로 가기와 폴더를 더하고, 이름을 고치고, 빼고, 끌어다 놓는다", async ({ page }) => {
  await open(page, "/dock-settings", { width: 860, height: 680 });
  await state(page, { focus: { section: "items", id: "g1" } });
  await expect(page.getByRole("heading", { name: "바로 가기와 폴더" })).toBeVisible();
  const names = page.locator(".dockset-name");
  await expect(names).toHaveCount(3);
  // 막 만든 폴더의 이름 칸에 초점이 간다.
  await expect(names.nth(2)).toBeFocused();
  await page.keyboard.type("업무");
  await page.keyboard.press("Enter");
  expect(await last(page, "rename")).toEqual({ type: "rename", id: "g1", name: "업무" });
  await names.nth(0).fill("바뀔 이름");
  await page.keyboard.press("Escape");
  await expect(names.nth(0)).toHaveValue("회의록.docx");
  expect(await told(page, "rename")).toHaveLength(1);
  expect(await told(page, "close")).toHaveLength(0);
  await page.locator(".dockset-scroll").evaluate((element) => { element.scrollTop = 0; });
  await shot(page, "items-dark");

  await page.getByRole("button", { name: "앱·파일 고르기…" }).click();
  expect(await last(page, "pick")).toEqual({ type: "pick", kind: "file" });
  await page.getByRole("button", { name: "새 폴더" }).click();
  expect(await told(page, "group")).toHaveLength(1);
  await page.getByRole("button", { name: "회의록.docx 빼기" }).click();
  expect(await last(page, "remove")).toEqual({ type: "remove", id: "f1" });
  await page.getByRole("button", { name: "계산기 꺼내기" }).click();
  expect(await last(page, "put")).toEqual({ type: "put", id: "f2", into: null });
  await page.getByRole("combobox", { name: /앱 넣기/ }).click();
  await page.getByRole("option", { name: "캘린더" }).click();
  expect(await last(page, "app")).toEqual({ type: "app", app: "calendar", into: "g1" });
  await page.getByRole("radiogroup", { name: "폴더 펼치기" }).getByRole("radio", { name: "목록" }).click();
  await expect.poll(() => last(page, "set")).toEqual({ type: "set", change: { stack: "list" } });

  // 탐색기에서 끌어온 것을 놓을 곳을 <html>에 적는다(preload가 읽는다).
  const drag = (type: string, target: string) => page.evaluate(([name, selector]) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["a"], "a.txt"));
    document.querySelector(selector!)!.dispatchEvent(new DragEvent(name!, { bubbles: true, cancelable: true, dataTransfer }));
  }, [type, target]);
  const into = () => page.evaluate(() => document.documentElement.dataset.panelDrop);
  await drag("dragover", ".dockset-drop");
  expect(await into()).toBe("");
  await page.waitForTimeout(250);
  await shot(page, "items-drop");
  await drag("dragover", ".dockset-pins li:last-child .dockset-pin");
  expect(await into()).toBe("g1");
  await drag("drop", ".dockset-pins li:last-child .dockset-pin");
  await expect.poll(into).toBeUndefined();
});

test("독바 설정: 밝은 테마와 좁은 창에서도 글이 잘리지 않는다", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => localStorage.setItem("relay-theme", "light"));
  await open(page, "/dock-settings", { width: 680, height: 480 });
  await state(page, {}, { autoHide: true });
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  for (const name of ["위치", "보이기", "모양", "바로 가기와 폴더", "앱"]) {
    await section(page, name);
    await page.waitForTimeout(350);
    expect(await page.locator(".dockset-scroll").evaluate((element) => element.scrollWidth - element.clientWidth), name).toBeLessThanOrEqual(0);
    const cut = await page.locator(".dockset-main :is(label, span, strong, small, p, button)").evaluateAll((items) => items.filter((item) => item.scrollWidth > item.clientWidth + 1 && getComputedStyle(item).overflowX === "hidden").map((item) => item.textContent));
    expect(cut, name).toEqual([]);
    await shot(page, `light-${name}`);
  }
});

const FILES = ["결산 자료", "사진 모음", "2026 사업 계획서 최종본.pptx", "회의록.docx", "보고서.pdf", "메모.txt", "데이터.xlsx", "디자인.fig", "영상.mp4"].map((name, index) => ({ name, kind: index < 2 ? "folder" : "file" }));
const stack = (page: Page, change: Record<string, unknown> = {}) => say(page, { type: "stack", turn: 1, appear: true, side: "bottom", layout: "grid", title: "내 문서", group: false, back: false, anchor: { x: 200, y: 420 }, entries: FILES, more: 0, ...change });
const backdrop = (page: Page) => page.evaluate(() => { document.documentElement.style.background = "linear-gradient(100deg, #27406b, #7c5c9c 45%, #e0a06a)"; });

test("독바 폴더: 펼쳐 보이고, 열고, 들어갔다 나오고, 이름을 고치고, 접는다", async ({ page }) => {
  // desktop-tauri/src/pins/stack.rs의 stackSize(9, "grid"): 4열 3줄
  await open(page, "/dock-stack", { width: 4 * 98 + 24 + 32, height: 46 + 300 + 16 + 32 });
  await expect(page.locator(".dock-stack")).toHaveCount(0);
  await stack(page);
  await backdrop(page);
  await expect(page.getByRole("dialog", { name: "내 문서" })).toBeVisible();
  const items = page.locator(".stack-item");
  await expect(items).toHaveCount(9);
  await expect(page.locator(".dock-stack")).toBeFocused();
  // 네 줄짜리 격자에 맞아 스크롤이 생기지 않는다.
  expect(await items.evaluateAll((all) => new Set(all.map((item) => Math.round(item.getBoundingClientRect().x))).size)).toBe(4);
  expect(await page.locator(".stack-items").evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
  for (let index = 2; index < 9; index++) await say(page, { type: "icon", turn: 1, index, png: PICTURE });
  await say(page, { type: "icon", turn: 0, index: 0, png: PICTURE });
  await expect(page.locator(".stack-icon img")).toHaveCount(7);
  await shot(page, "stack-grid");

  await page.keyboard.press("ArrowRight");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(5)).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await last(page, "open")).toEqual({ type: "open", index: 5 });
  await items.nth(3).click({ button: "right" });
  expect(await last(page, "menu")).toEqual({ type: "menu", index: 3 });
  await page.getByRole("button", { name: "탐색기에서 열기" }).click();
  expect(await told(page, "explore")).toHaveLength(1);

  await stack(page, { turn: 2, appear: false, title: "결산 자료", back: true, entries: [] });
  await expect(page.getByText("비어 있는 폴더입니다.")).toBeVisible();
  await page.getByRole("button", { name: "뒤로" }).click();
  await page.keyboard.press("Backspace");
  expect(await told(page, "back")).toHaveLength(2);

  // 독바의 폴더는 이름을 눌러 고친다.
  await stack(page, { turn: 3, title: "자주 쓰는 것", group: true, entries: [{ name: "chat", kind: "app", app: "chat" }, { name: "계산기", kind: "file" }] });
  await expect(page.locator(".stack-name").first()).toHaveText("채팅");
  await page.getByLabel("폴더 이름").fill("업무");
  await page.keyboard.press("Enter");
  expect(await last(page, "rename")).toEqual({ type: "rename", name: "업무" });
  await shot(page, "stack-group");
  await page.keyboard.press("Escape");
  expect(await told(page, "fold")).toHaveLength(1);
  await say(page, { type: "fold" });
  await expect(page.locator(".dock-stack")).toHaveCount(0);

  // 목록 모양
  await page.setViewportSize({ width: 332, height: 46 + 9 * 36 + 14 + 32 });
  await stack(page, { turn: 4, layout: "list", side: "left" });
  for (let index = 2; index < 9; index++) await say(page, { type: "icon", turn: 4, index, png: PICTURE });
  expect(await page.locator(".stack-items").evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
  await shot(page, "stack-list");
});
