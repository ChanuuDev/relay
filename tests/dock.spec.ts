import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { env, fakeBuild, ready, root, shot, useRelayServer } from "./web-helpers";

// 독바 창의 화면(/dock). 창을 띄우고 앱 창을 다루는 일은 Windows 앱이 하므로 desktop/test/dock.spec.ts가 본다.
useRelayServer();

const SIZE = { width: 1020, height: 148 };
type Told = { what: string; detail: unknown };
type Rect = { x: number; y: number; width: number; height: number };

/** 앱에 알린 것을 모으며 독바를 연다. */
async function openDock(page: Page, size = SIZE) {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    const told: { what: string; detail: unknown }[] = [];
    (window as unknown as { told: typeof told }).told = told;
    for (const what of ["ready", "shape", "activate", "menu", "open", "arrange", "into", "remove"]) window.addEventListener(`relay:dock-${what}`, (event) => told.push({ what, detail: (event as CustomEvent).detail }));
    window.addEventListener("relay:os-notify", (event) => { event.preventDefault(); told.push({ what: "notify", detail: (event as CustomEvent).detail }); });
  });
  await page.goto(`${env.url}/dock`);
  await expect(page.locator(".dock-item")).toHaveCount(18);
}
const told = (page: Page, what: string) => page.evaluate((name) => (window as unknown as { told: Told[] }).told.filter((item) => item.what === name).map((item) => item.detail), what);
const lastShape = async (page: Page) => ((await told(page, "shape")) as Rect[][]).at(-1);
const announce = (page: Page, what: string, detail?: unknown) => page.evaluate(([name, value]) => { window.dispatchEvent(new CustomEvent(`relay:dock-${name as string}`, { detail: value })); }, [what, detail]);
const icon = (page: Page, title: string) => page.locator(`.dock-item[aria-label="${title}"]`);
const labels = (page: Page) => page.locator(".dock-item").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
/** 바탕화면 위에 뜬 것처럼 찍는다. */
async function shotOver(page: Page, name: string) {
  if (!process.env.RELAY_SHOTS) return;
  await page.evaluate(() => { document.documentElement.style.background = "linear-gradient(100deg, #27406b, #7c5c9c 45%, #e0a06a)"; });
  await shot(page, name);
  await page.evaluate(() => { document.documentElement.style.background = ""; });
}

test("독바: 앱 17개와 Relay 단추를 놓고, 순서를 바꿔도 통합 화면에만 있는 앱은 자리를 지킨다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const before = await labels(page);
  expect(before).toHaveLength(19);
  const hidden = ["명령", "YouTube"].filter((label) => before.includes(label));
  expect(hidden).toHaveLength(2);

  await openDock(page);
  const shown = before.filter((label) => !hidden.includes(label));
  expect(await labels(page)).toEqual([...shown, "Relay 메뉴"]);
  // 포인터를 받을 자리를 먼저 알리고, 앱 목록을 알린다. 앱은 목록을 받아야 독바를 보인다.
  const order = await page.evaluate(() => (window as unknown as { told: Told[] }).told.map((item) => item.what));
  expect(order.indexOf("shape")).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("shape")).toBeLessThan(order.indexOf("ready"));
  const apps = (await told(page, "ready")).at(-1) as { id: string; title: string; width: number; minWidth: number }[];
  expect(apps.map(({ title }) => title)).toEqual(shown);
  for (const app of apps) expect(app.width, app.id).toBeGreaterThanOrEqual(app.minWidth);

  await icon(page, shown[0]!).focus();
  await page.keyboard.press("Alt+ArrowRight");
  const swapped = [shown[1], shown[0], ...shown.slice(2)];
  await expect.poll(() => labels(page)).toEqual([...swapped, "Relay 메뉴"]);
  await ready(page);
  const after = await labels(page);
  expect(after.filter((label) => !hidden.includes(label))).toEqual(swapped);
  for (const label of hidden) expect(after.indexOf(label)).toBe(before.indexOf(label));
  // 독바가 전체 화면 앱을 피하려고 묻는 곳
  expect(await (await page.request.get(`${env.url}/api/local/full-screen`)).json()).toEqual({ schemaVersion: 1, fullScreen: expect.any(Boolean) });
  expect(errors).toEqual([]);
});

test("독바: 막대만 포인터를 받다가 올려놓으면 넓어지고, 누르거나 오른쪽 단추를 누르면 앱에 알린다", async ({ page }) => {
  await openDock(page);
  const bar = (await page.locator(".dock-bar").boundingBox())!;
  // 막대는 아래에서 12px 떠 있고, 쉴 때는 그림자까지만 포인터를 받는다.
  expect(bar.y + bar.height).toBe(SIZE.height - 12);
  await expect.poll(() => lastShape(page)).toEqual([{ x: Math.floor(bar.x - 12), y: bar.y - 12, width: Math.ceil(bar.x + bar.width + 12) - Math.floor(bar.x - 12), height: bar.height + 24 }]);
  await shotOver(page, "dock-rest-dark");

  await icon(page, "채팅").hover();
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(0);
  await expect(page.locator(".dock-tip")).toHaveText("채팅");
  await page.waitForTimeout(500);
  // 커진 아이콘과 이름표가 창 밖으로 잘리지 않는다.
  for (const part of [icon(page, "채팅"), page.locator(".dock-tip"), page.locator(".dock-bar")]) {
    const box = (await part.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(SIZE.width);
  }
  const reach = (await lastShape(page))![0]!, grown = (await page.locator(".dock-bar").boundingBox())!;
  expect(grown.x).toBeGreaterThanOrEqual(reach.x);
  expect(grown.x + grown.width).toBeLessThanOrEqual(reach.x + reach.width);
  await announce(page, "windows", { open: ["chat", "notes", "tasks"], minimized: ["tasks"], focused: "chat" });
  await shotOver(page, "dock-hover-dark");

  await icon(page, "채팅").click();
  expect(await told(page, "activate")).toEqual([{ app: "chat" }]);
  await page.mouse.move(4, 4);
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(bar.y - 12);

  // 메뉴가 떠 있는 동안은 포인터가 떠나도 커진 채 멈춘다.
  await icon(page, "메모").click({ button: "right" });
  await page.mouse.move(4, 4);
  await page.waitForTimeout(300);
  expect((await lastShape(page))![0]!.y).toBe(0);
  await announce(page, "menu-closed");
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(bar.y - 12);
  await icon(page, "Relay 메뉴").click();
  await announce(page, "menu-closed");
  await page.locator(".dock-separator").click({ button: "right" });
  expect(await told(page, "menu")).toEqual([{ app: "notes" }, { app: null }, { app: null }]);
  // 메뉴가 닫혔다는 말을 듣지 못해도, 막대 위에서 포인터가 움직이면 풀린다.
  await page.waitForTimeout(500);
  await icon(page, "파일 탐색기").hover();
  await icon(page, "파일 탐색기").hover({ position: { x: 20, y: 20 } });
  await expect(page.locator(".dock-tip")).toHaveText("파일 탐색기");
  await page.mouse.move(4, 4);
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(bar.y - 12);
});

test("독바: 열린 앱과 맨 앞 앱을 점으로, 안 읽은 응답을 배지로 보이고, 새로 끝난 일을 알린다", async ({ page }) => {
  await openDock(page);
  await announce(page, "windows", { open: ["notes", "chat"], minimized: ["chat"], focused: "notes" });
  await expect(icon(page, "메모")).toHaveAttribute("data-active", "");
  await expect(icon(page, "채팅")).toHaveAttribute("data-open", "");
  await expect(icon(page, "채팅")).not.toHaveAttribute("data-active", "");
  const dot = (title: string) => icon(page, title).locator(".dock-dot").evaluate((element) => Math.round(element.getBoundingClientRect().width));
  expect(await dot("메모")).toBeGreaterThan(await dot("채팅"));
  await announce(page, "windows", { open: ["chat"], minimized: [], focused: null });
  await expect(icon(page, "메모")).not.toHaveAttribute("data-open", "");

  await page.waitForResponse((response) => response.url().includes("/api/v1/inbox?"));
  const response = await page.request.post(`${env.url}/api/v1/inbox`, { headers: { Origin: env.url }, data: { senderName: "점검 봇", subject: "점검을 마쳤습니다", body: "모두 **정상**입니다.", state: "finished" } });
  expect(response.ok()).toBe(true);
  await expect(page.locator(".dock-badge")).toHaveText("1", { timeout: 10_000 });
  expect(await told(page, "notify")).toEqual([expect.objectContaining({ title: "[Relay] 점검 봇 작업 완료", body: "점검을 마쳤습니다 — 모두 정상입니다." })]);
  await shotOver(page, "dock-badge-dark");
});

test("독바: 서버와 끊기면 Relay 단추에 표시하고, 서버가 새 빌드로 바뀌면 한 번만 새로 고치며, 테마를 따라간다", async ({ page, context }) => {
  await openDock(page);
  await expect(icon(page, "Relay 메뉴")).toBeVisible();
  await page.route("**/api/v1/health", (route) => route.abort());
  await expect(icon(page, "Relay 메뉴 (서버와 연결이 끊겼습니다)")).toBeVisible({ timeout: 10_000 });
  await shotOver(page, "dock-offline-dark");

  // 설정 앱 창에서 테마를 바꾼다.
  const settings = await context.newPage();
  await settings.goto(`${env.url}/?window=settings`);
  await settings.getByLabel("라이트").check();
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  await icon(page, "캘린더").hover();
  await shotOver(page, "dock-hover-light");
  await page.mouse.move(4, 4);

  let loads = 0;
  page.on("load", () => { loads++; });
  await page.unroute("**/api/v1/health");
  const server = await fakeBuild(page);
  // 사용자가 업데이트한 결과가 아니면 그대로 둔다.
  Object.assign(server, { build: "모르는-빌드", approved: false });
  await page.waitForTimeout(6000);
  expect(loads).toBe(0);
  Object.assign(server, { build: "새-빌드", approved: true });
  await expect.poll(() => loads, { timeout: 10_000 }).toBe(1);
  await expect(icon(page, "Relay 메뉴")).toBeVisible();
  await page.waitForTimeout(6000);
  expect(loads).toBe(1);
});

test("독바: 자동 숨김을 켜면 떠난 뒤 아래로 숨고, 아래 끝에 잠깐 머물면 나온다", async ({ page }) => {
  await openDock(page);
  const bar = (await page.locator(".dock-bar").boundingBox())!;
  const windows = { open: [], minimized: [], focused: null };
  const strip = { y: 146, height: 2 };
  await announce(page, "windows", { ...windows, autoHide: true });
  await expect(page.locator("nav.dock")).toHaveAttribute("data-tucked", "");
  await expect.poll(async () => (await lastShape(page))![0]).toMatchObject(strip);
  await page.waitForTimeout(200);
  expect((await page.locator(".dock-bar").boundingBox())!.y).toBeGreaterThanOrEqual(SIZE.height);

  // 스쳐 지나가면 나오지 않는다.
  const leave = () => page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await page.mouse.move(500, 147);
  await leave();
  await page.waitForTimeout(400);
  expect((await lastShape(page))![0]).toMatchObject(strip);
  // 머물면 나오고, 막대에 닿지 않아도 아래 끝에 있는 동안은 숨지 않는다.
  await page.mouse.move(501, 147);
  await expect(page.locator("nav.dock")).not.toHaveAttribute("data-tucked", "");
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(bar.y - 12);
  await page.waitForTimeout(1200);
  await expect(page.locator("nav.dock")).not.toHaveAttribute("data-tucked", "");
  expect((await page.locator(".dock-bar").boundingBox())!.y).toBe(bar.y);
  await leave();
  await expect.poll(async () => (await lastShape(page))![0]).toMatchObject(strip);

  // 끄면 나와 있는다.
  await announce(page, "windows", { ...windows, autoHide: false });
  await expect.poll(async () => (await lastShape(page))![0]!.y).toBe(bar.y - 12);
  await page.waitForTimeout(1000);
  await expect(page.locator("nav.dock")).not.toHaveAttribute("data-tucked", "");
});

const LOOK = { side: "bottom", align: "center", gap: 12, size: 48, magnify: 167, fill: 84, labels: true, dots: true, bounce: true, speed: "normal", stack: "grid", hidden: [] };
const NONE = { open: [], minimized: [], focused: null, autoHide: false, stack: null };
const setLook = (page: Page, look: Partial<Record<keyof typeof LOOK, unknown>>, more: object = {}) => announce(page, "windows", { ...NONE, ...more, look: { ...LOOK, ...look } });
const PICTURE = readFileSync(path.join(root, "src/web/public/icons/mobile/app-192.png")).toString("base64");
const PINS = [
  { id: "f1", kind: "file", name: "회의록", icon: PICTURE }, { id: "d1", kind: "folder", name: "내 문서" },
  { id: "g1", kind: "group", name: "자주 쓰는 것", items: [{ id: "a1", kind: "app", app: "youtube" }, { id: "f2", kind: "file", name: "계산기", icon: PICTURE }, { id: "a2", kind: "app", app: "calendar" }] },
];
const barOf = async (page: Page) => (await page.locator(".dock-bar").boundingBox())!;

test("독바: 정한 가장자리와 맞춤대로 붙고, 안쪽으로 커지며, 그쪽으로 숨는다", async ({ page }) => {
  for (const { side, size } of [{ side: "left", size: { width: 304, height: 1020 } }, { side: "right", size: { width: 304, height: 1020 } }, { side: "top", size: SIZE }]) {
    await openDock(page, size);
    const upright = side !== "top";
    await setLook(page, { side }, { open: ["chat", "notes"], focused: "chat" });
    await expect(page.locator("nav.dock")).toHaveAttribute("data-side", side);
    await expect.poll(async () => { const bar = await barOf(page); return upright ? bar.height > 700 && bar.width < 80 : bar.width > 700 && bar.height < 80; }).toBe(true);
    await expect.poll(async () => { const bar = await barOf(page); return side === "left" ? bar.x : side === "right" ? size.width - bar.x - bar.width : bar.y; }).toBe(12);
    const bar = await barOf(page);
    const middle = upright ? bar.y + bar.height / 2 - size.height / 2 : bar.x + bar.width / 2 - size.width / 2;
    expect(Math.abs(middle), side).toBeLessThanOrEqual(1);
    await expect.poll(async () => { const shape = (await lastShape(page))![0]!; return upright ? shape.width : shape.height; }).toBe((upright ? bar.width : bar.height) + 24);

    await icon(page, "채팅").hover();
    await expect(page.locator(".dock-tip")).toHaveText("채팅");
    await page.waitForTimeout(500);
    // 커진 아이콘은 붙은 쪽에 그대로 닿아 있고, 이름표는 그 안쪽에 뜬다.
    const grown = (await icon(page, "채팅").boundingBox())!, tip = (await page.locator(".dock-tip").boundingBox())!;
    // 앱이 많으면 아이콘을 줄여 화면에 맞추므로, 쉬고 있을 때의 크기(막대에서 양쪽 여백 8px을 뺀 것)와 견준다.
    expect(grown.width / ((upright ? bar.width : bar.height) - 16), side).toBeGreaterThan(1.5);
    if (side === "left") { expect(grown.x).toBeCloseTo(bar.x + 8, 0); expect(tip.x).toBeGreaterThan(grown.x + grown.width); }
    if (side === "right") { expect(grown.x + grown.width).toBeCloseTo(bar.x + bar.width - 8, 0); expect(tip.x + tip.width).toBeLessThan(grown.x); }
    if (side === "top") { expect(grown.y).toBeCloseTo(bar.y + 8, 0); expect(tip.y).toBeGreaterThan(grown.y + grown.height); }
    for (const box of [grown, tip, await barOf(page)]) {
      expect(box.x).toBeGreaterThanOrEqual(0); expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width); expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    }
    await shotOver(page, `dock-${side}-hover`);
    await page.mouse.move(size.width - 4, size.height - 4);
    await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
    await setLook(page, { side, align: "start" });
    await expect.poll(async () => { const box = await barOf(page); return Math.round(upright ? box.y : box.x); }).toBe(12);
    await setLook(page, { side, align: "end", gap: 0 });
    await expect.poll(async () => { const box = await barOf(page); return Math.round(upright ? size.height - box.y - box.height : size.width - box.x - box.width); }).toBe(8);
    expect(Math.round(side === "left" ? (await barOf(page)).x : side === "top" ? (await barOf(page)).y : size.width - (await barOf(page)).x - (await barOf(page)).width)).toBe(0);

    await setLook(page, { side }, { autoHide: true });
    await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
    await expect(page.locator("nav.dock")).toHaveAttribute("data-tucked", "");
    await expect.poll(async () => { const { x, y, width, height } = (await lastShape(page))![0]!; return side === "left" ? x === 0 && width === 2 : side === "right" ? x === size.width - 2 && width === 2 : y === 0 && height === 2; }).toBe(true);
    const hidden = await barOf(page);
    expect(side === "left" ? hidden.x + hidden.width <= 0 : side === "right" ? hidden.x >= size.width : hidden.y + hidden.height <= 0, side).toBe(true);
    // 작업 표시줄이 그 끝에 있으면 앱이 포인터가 닿았다고 알려 준다.
    await announce(page, "edge", true);
    await expect(page.locator("nav.dock")).not.toHaveAttribute("data-tucked", "");
    await announce(page, "edge", false);
    await expect(page.locator("nav.dock")).toHaveAttribute("data-tucked", "");
  }
});

test("독바: 모양 설정을 따르고 다음에 열 때도 그 모양으로 시작한다", async ({ page }) => {
  await openDock(page);
  await setLook(page, { size: 36, magnify: 100, fill: 40, labels: false, dots: false, hidden: ["files"] }, { open: ["chat"] });
  await expect(page.locator(".dock-item")).toHaveCount(17);
  await expect(icon(page, "파일 탐색기")).toHaveCount(0);
  await icon(page, "채팅").hover();
  await page.waitForTimeout(400);
  expect((await icon(page, "채팅").boundingBox())!.width).toBe(36);
  await expect(page.locator(".dock-tip")).toHaveCount(0);
  await expect(icon(page, "채팅").locator(".dock-dot")).toBeHidden();
  await shotOver(page, "dock-small-clear");
  // 앱 목록은 빼 둔 앱까지 알린다(트레이의 「앱 열기」에서 열 수 있게).
  expect(((await told(page, "ready")).at(-1) as unknown[]).length).toBe(17);
  await page.reload();
  await expect.poll(async () => Math.round((await icon(page, "채팅").boundingBox())!.width)).toBe(36);
});

test("독바: 얕은 겹침은 정렬, 중앙은 묶기, 완전 이탈은 빼기", async ({ page }) => {
  await openDock(page, { width: 1480, height: 230 });
  await setLook(page, { magnify: 100 });
  const nested = { id: "g2", kind: "group", name: "작업", items: [PINS[2]] };
  await announce(page, "items", { pins: [PINS[0], PINS[1], nested, { id: "g3", kind: "group", name: "문서", items: [] }] });
  await expect(icon(page, "캘린더")).toHaveCount(0);
  const point = async (name: string, f = .5) => {
    const r = (await icon(page, name).boundingBox())!;
    return { x: r.x + f * r.width, y: r.y + r.height / 2 };
  };
  const start = async (name: string) => {
    const p = await point(name);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    return p;
  };
  const drag = async (from: string, to: string, fraction = .5) => {
    await start(from);
    const p = await point(to, fraction);
    await page.mouse.move(p.x, p.y, { steps: 10 });
    if (fraction === .5) await expect(icon(page, to)).toHaveAttribute("data-into", "");
    await page.mouse.up();
    await page.waitForTimeout(350);
  };
  await drag("회의록", "내 문서", .12);
  expect(await told(page, "arrange")).toEqual([{ ids: ["d1", "f1", "g2", "g3"] }]);
  await drag("채팅", "메모");
  await drag("회의록", "채팅");
  await drag("내 문서", "회의록");
  await drag("문서", "작업");
  expect(await told(page, "into")).toEqual([
    { app: "chat", group: "new", target: { app: "notes" } },
    { pin: "f1", group: "new", target: { app: "chat" } },
    { pin: "d1", group: "new", target: { pin: "f1" } },
    { pin: "g3", group: "g2" },
  ]);
  for (const name of ["채팅", "회의록", "작업"]) {
    const p = await start(name);
    await page.mouse.move(p.x, 5, { steps: 5 });
    await expect(icon(page, name)).toHaveAttribute("data-removing", "");
    if (name === "작업") await page.keyboard.press("Escape");
    await page.mouse.up();
  }
  expect(await told(page, "remove")).toEqual([{ app: "chat" }, { pin: "f1" }]);
  expect(await told(page, "activate")).toEqual([]);
});

test("독바: 올려 둔 바로 가기와 폴더를 열고, 폴더에 담고, 끌어온 것을 놓을 자리를 알린다", async ({ page }) => {
  await openDock(page, { width: 1260, height: 148 });
  await announce(page, "items", { pins: PINS });
  await expect(page.locator(".dock-separator")).toHaveCount(2);
  // 폴더에 담긴 앱(캘린더)은 줄에서 빠진다.
  await expect(icon(page, "캘린더")).toHaveCount(0);
  const all = await labels(page);
  expect(all.slice(-4)).toEqual(["회의록", "내 문서", "자주 쓰는 것", "Relay 메뉴"]);
  await expect(icon(page, "자주 쓰는 것").locator(".dock-folder > *")).toHaveCount(3);
  await shotOver(page, "dock-pins");

  await icon(page, "회의록").click();
  await icon(page, "자주 쓰는 것").click();
  const opened = await told(page, "open") as { id: string; rect: { x: number; y: number; width: number; height: number } }[];
  expect(opened.map(({ id }) => id)).toEqual(["f1", "g1"]);
  expect(opened[1]!.rect.width).toBeGreaterThan(40);
  await setLook(page, {}, { stack: "g1" });
  await expect(icon(page, "자주 쓰는 것")).toHaveAttribute("aria-expanded", "true");
  await setLook(page, {});
  await icon(page, "내 문서").click({ button: "right" });
  expect(await told(page, "menu")).toEqual([{ pin: "d1" }]);
  await announce(page, "menu-closed");

  // 앱 아이콘을 폴더 위에 놓으면 담기고, 바로 가기도 담긴다.
  const centre = async (name: string) => { const box = (await icon(page, name).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
  const dragTo = async (from: string, to: string, name?: string) => {
    const start = await centre(from);
    await page.mouse.move(start.x, start.y);
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.move(start.x + 12, start.y, { steps: 3 });
    for (let turn = 0; turn < 24; turn++) { const target = await centre(to); await page.mouse.move(target.x, target.y, { steps: 2 }); await page.waitForTimeout(20); }
    if (name) await shotOver(page, name);
    await page.mouse.up();
  };
  await dragTo("설정", "자주 쓰는 것", "dock-into-folder");
  await expect.poll(() => told(page, "into")).toEqual([{ app: "settings", group: "g1" }]);
  await page.mouse.move(4, 4);
  await page.waitForTimeout(500);
  await dragTo("내 문서", "자주 쓰는 것");
  await expect.poll(() => told(page, "into")).toEqual([{ app: "settings", group: "g1" }, { pin: "d1", group: "g1" }]);
  await page.mouse.move(4, 4);
  await page.waitForTimeout(500);

  // 탐색기에서 끌어온 파일: 빈자리를 벌려 보이고 놓을 자리를 <html>에 적어 둔다(preload가 읽는다).
  const drag = (type: string, at: { x: number; y: number }) => page.evaluate(([name, x, y]) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["a"], "a.txt"));
    const element = document.elementFromPoint(x as number, y as number) ?? document.body;
    return !element.dispatchEvent(new DragEvent(name as string, { bubbles: true, cancelable: true, clientX: x as number, clientY: y as number, dataTransfer }));
  }, [type, at.x, at.y] as const);
  const spot = () => page.evaluate(() => document.documentElement.dataset.dockDrop);
  const first = await centre("회의록");
  expect(await drag("dragover", { x: first.x - 10, y: first.y })).toBe(true);
  await expect(page.locator(".dock-gap")).toBeVisible();
  expect(await spot()).toBe("|0");
  await page.waitForTimeout(300);
  await shotOver(page, "dock-drop");
  await drag("dragover", await centre("자주 쓰는 것"));
  await page.waitForTimeout(300);
  await drag("dragover", await centre("자주 쓰는 것"));
  expect(await spot()).toMatch(/^g1\|/);
  await expect(page.locator(".dock-gap")).toHaveCount(0);
  await expect(icon(page, "자주 쓰는 것")).toHaveAttribute("data-into", "");
  await drag("drop", await centre("자주 쓰는 것"));
  await expect.poll(spot).toBeUndefined();

  // 자판으로 순서를 바꾼다.
  await icon(page, "회의록").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(() => told(page, "arrange")).toEqual([{ ids: ["d1", "f1", "g1"] }]);
});

test("독바: 좁은 화면에서는 아이콘을 줄여 커져도 창 안에 들어간다", async ({ page }) => {
  for (const width of [800, 960]) {
    await openDock(page, { width, height: 148 });
    for (const title of ["세션", "설정"]) {
      await icon(page, title).hover();
      await page.waitForTimeout(500);
      const bar = (await page.locator(".dock-bar").boundingBox())!;
      expect(bar.x, `${width} ${title}`).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width, `${width} ${title}`).toBeLessThanOrEqual(width);
    }
    await shotOver(page, `dock-${width}`);
  }
});
