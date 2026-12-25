import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import type { Blueprint } from "@relay/core";
import { api, useFakeAgents } from "./chat-helpers";
import { cli } from "./web-helpers";
import { appView, fingers, goApp, left, openLeft, openMobile, openRight, phone, right, seed, watchErrors, type Point } from "./mobile-helpers";

/* 모바일 블루프린트(설계 4.1절). 데스크톱과 같은 캔버스를 손가락으로 다룬다: 보기를 옮기는 일은 그래프를 고치지 않고,
   고치는 일은 손을 뗄 때 한 번만 저장되는지를 본다. 시험 이름의 머리말은 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

useFakeAgents();
test.use(phone());

const stored = async () => (await api<{ items: Blueprint[] }>("/api/v1/blueprints")).items.find((item) => item.id === "b-mobile")!;
const board = (page: Page) => appView(page, "blueprint").locator(".bp-stage");
const node = (page: Page, id: string) => board(page).locator(`.bp-node[data-node-id="${id}"]`);
const tool = (page: Page, name: string | RegExp) => page.getByRole("toolbar", { name: "캔버스 도구" }).getByRole("button", { name });
const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);

/** 설계도를 고치는 요청만 센다. 보기를 옮기는 동안에는 하나도 없어야 한다. */
function watchWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/v1\/blueprints/.test(request.url())) writes.push(new URL(request.url()).pathname); });
  return writes;
}
/** 캔버스가 지금 보여 주는 자리: 화면 = 월드 × zoom + (x, y). */
const view = (page: Page) => board(page).evaluate(async (element) => {
  // 손가락 움직임은 다음 프레임에 한꺼번에 전해진다.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const box = element.getBoundingClientRect(), matrix = new DOMMatrix(getComputedStyle(element.querySelector(".bp-world")!).transform);
  return { x: matrix.e, y: matrix.f, zoom: matrix.a, left: box.left, top: box.top, width: box.width, height: box.height };
});
type View = Awaited<ReturnType<typeof view>>;
const worldUnder = (at: View, point: Point): Point => ({ x: (point.x - at.left - at.x) / at.zoom, y: (point.y - at.top - at.y) / at.zoom });
/** 누른 일로 화면이 움직였다가 멈출 때까지. 탭의 click은 손을 뗀 뒤 조금 있다가 온다. */
async function settled(page: Page) { await page.waitForTimeout(80); await expect(board(page)).not.toHaveAttribute("data-glide", ""); }

const centreOf = async (page: Page, selector: string): Promise<Point> => { const box = (await board(page).locator(selector).boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
const pin = (id: string, side: "in" | "out", port: string) => `[data-bp-pin][data-bp-node-id="${id}"][data-bp-pin-side="${side}"][data-bp-port-id="${port}"] .bp-pin-dot`;

async function open(page: Page) {
  await seed();
  await openMobile(page);
  await goApp(page, "블루프린트", "blueprint");
  await expect(board(page).locator(".bp-node")).toHaveCount(5);
}
/** 이 노드를 읽을 만한 크기로 가운데에 놓고 고른다. */
async function focus(page: Page, id: string) {
  await tool(page, "화면에 맞추기").tap(); await settled(page);
  const at = await centreOf(page, `.bp-node[data-node-id="${id}"]`);
  await page.touchscreen.tap(at.x, at.y);
  await expect(node(page, id)).toHaveAttribute("data-selected", "");
  await tool(page, "선택한 노드로 가기").tap(); await settled(page);
}

test("blueprint: 손가락으로 옮기고 확대해도 그래프는 그대로이고 저장 요청도 없다", async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  const before = await stored(), writes = watchWrites(page);
  await tool(page, "화면에 맞추기").tap(); await settled(page);
  const hand = await fingers(page), start = await view(page);
  // 전체 맞춤: 노드가 모두 화면 안에 들어온다.
  for (const one of await board(page).locator(".bp-node").all()) {
    const box = (await one.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(start.left); expect(box.x + box.width).toBeLessThanOrEqual(start.left + start.width);
  }
  const middle = { x: start.left + start.width / 2, y: start.top + start.height / 2 };
  // 시작 자리 다섯 가지마다 벌리기와 오므리기를 모두 한다.
  for (let round = 0; round < 10; round += 1) {
    const from = await view(page), sway = { x: middle.x + (round % 5) * 12 - 24, y: middle.y + (round % 7) * 14 - 42 };
    // 한 손가락: 손가락이 간 만큼 옮겨진다.
    await hand.down(1, sway); await hand.to({ 1: { x: sway.x + 40, y: sway.y - 30 } }, 4);
    const panned = await view(page);
    await hand.up(1);
    expect(panned.zoom).toBeCloseTo(from.zoom, 5);
    expect(panned.x - from.x).toBeGreaterThan(28); expect(panned.x - from.x).toBeLessThanOrEqual(41);
    // 두 손가락: 중점 아래의 같은 지점을 따라간다.
    const gap = round % 2 ? 150 : 70, next = round % 2 ? 70 : 150;
    await hand.down(1, { x: sway.x - gap / 2, y: sway.y }); await hand.down(2, { x: sway.x + gap / 2, y: sway.y });
    const held = worldUnder(await view(page), sway), drift = { x: sway.x + 22, y: sway.y + 16 };
    await hand.to({ 1: { x: drift.x - next / 2, y: drift.y }, 2: { x: drift.x + next / 2, y: drift.y } }, 5);
    const pinched = await view(page), now = worldUnder(pinched, drift);
    expect(Math.hypot(now.x - held.x, now.y - held.y) * pinched.zoom).toBeLessThanOrEqual(1);
    // 손가락 하나만 떼면 남은 손가락이 그 자리에서 이어 옮긴다. 튀지 않는다.
    await hand.up(2);
    const kept = await view(page);
    expect(Math.hypot(kept.x - pinched.x, kept.y - pinched.y)).toBeLessThanOrEqual(1);
    await hand.up(1);
  }
  await expect(board(page).locator(".bp-node[data-selected]")).toHaveCount(0);
  // 패널을 오가고 돌려 보고 다시 열어도 보던 가운데는 같다.
  const last = await view(page), centre = worldUnder(last, { x: last.left + last.width / 2, y: last.top + last.height / 2 });
  const same = async () => { const at = await view(page), here = worldUnder(at, { x: at.left + at.width / 2, y: at.top + at.height / 2 }); expect(at.zoom).toBeCloseTo(last.zoom, 2); expect(Math.hypot(here.x - centre.x, here.y - centre.y) * at.zoom).toBeLessThanOrEqual(2); };
  await openLeft(page); await page.keyboard.press("Escape"); await closed(page); await openRight(page); await page.keyboard.press("Escape"); await closed(page); await same();
  await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(200); await same();
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(200); await same();
  await goApp(page, "메모", "notes"); await goApp(page, "블루프린트", "blueprint"); await same();
  await page.reload(); await expect(board(page).locator(".bp-node")).toHaveCount(5); await same();
  expect(writes).toEqual([]);
  const after = await stored();
  expect(after.graph).toEqual(before.graph); expect(after.updatedAt).toBe(before.updatedAt);
  expect(errors).toEqual([]);
});

test("blueprint: 탭으로 고르고 두 번 탭으로 다가가 고치며, 길게 누르면 메뉴가 열린다", async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  const writes = watchWrites(page);
  await tool(page, "화면에 맞추기").tap(); await settled(page);
  const at = await centreOf(page, '.bp-node[data-node-id="p1"]');
  // 작게 보일 때의 탭은 안쪽 칸을 건드리지 않고 노드를 고른다.
  await page.touchscreen.tap(at.x, at.y);
  await expect(node(page, "p1")).toHaveAttribute("data-selected", "");
  expect(await page.evaluate(() => document.activeElement?.matches("input, textarea"))).toBe(false);
  await page.waitForTimeout(350);
  await page.touchscreen.tap(at.x, at.y); await page.touchscreen.tap(at.x, at.y); await settled(page);
  await expect.poll(async () => (await view(page)).zoom).toBeGreaterThan(0.8);
  expect(writes).toEqual([]);
  // 다가간 뒤에는 노드 안에서 바로 고친다.
  const text = node(page, "p1").locator(".bp-inline-textarea");
  await text.tap(); await expect(text).toBeFocused();
  await text.fill("패널과 입력을 손가락으로 확인해 줘.");
  await expect.poll(async () => (await stored()).graph.nodes.find((one) => one.id === "p1")?.data).toMatchObject({ text: "패널과 입력을 손가락으로 확인해 줘." });
  // 고치던 중에 두 손가락을 대면 화면만 확대되고 글은 그대로다.
  const hand = await fingers(page), box = (await node(page, "p1").boundingBox())!;
  await hand.down(1, { x: box.x + 60, y: box.y + box.height + 60 }); await hand.down(2, { x: box.x + 200, y: box.y + box.height + 60 });
  await hand.to({ 1: { x: box.x + 90, y: box.y + box.height + 60 }, 2: { x: box.x + 170, y: box.y + box.height + 60 } }, 3); await hand.up(2); await hand.up(1);
  await expect(text).toHaveValue("패널과 입력을 손가락으로 확인해 줘.");
  // 길게 누르기: 빈 곳은 추가 메뉴, 노드는 노드 메뉴. 움직인 손가락은 메뉴를 열지 않는다.
  const shown = await view(page), empty = { x: shown.left + 30, y: shown.top + 30 };
  await hand.down(1, empty); await page.waitForTimeout(700); await hand.up(1);
  await expect(page.getByRole("menuitem", { name: "지시문 추가" })).toBeVisible();
  await expect(page.locator(".desktop-menu")).toBeFocused();
  await page.keyboard.press("Escape"); await expect(page.getByRole("menu")).toHaveCount(0);
  await hand.down(1, empty); await hand.to({ 1: { x: empty.x + 30, y: empty.y } }, 2); await page.waitForTimeout(700); await hand.up(1);
  await expect(page.getByRole("menu")).toHaveCount(0);
  const more = page.getByRole("button", { name: "노드 더보기" });
  await more.tap();
  await page.getByRole("menuitem", { name: "블루프린트에서 삭제" }).tap();
  await expect(board(page).locator(".bp-node")).toHaveCount(4);
  await tool(page, "실행 취소").tap(); await expect(board(page).locator(".bp-node")).toHaveCount(5);
  expect(errors).toEqual([]);
});

test("blueprint: 이동 손잡이는 손을 뗄 때 한 번 저장하고 실행 취소도 한 번이다", async ({ page }) => {
  await open(page); await focus(page, "n3");
  const origin = (await stored()).graph.nodes.find((one) => one.id === "n3")!, writes = watchWrites(page), hand = await fingers(page);
  const grip = await centreOf(page, "[data-bp-grip]"), { zoom } = await view(page);
  // 두 번째 손가락이 닿으면 옮기던 것은 없던 일이 된다.
  await hand.down(1, grip); await hand.to({ 1: { x: grip.x + 50, y: grip.y + 40 } }, 4);
  await expect(node(page, "n3")).toHaveAttribute("data-moving", "");
  await hand.down(2, { x: grip.x - 80, y: grip.y + 150 }); await expect(node(page, "n3")).not.toHaveAttribute("data-moving", "");
  await hand.up(2); await hand.up(1); await page.waitForTimeout(600);
  expect(writes).toEqual([]); await expect(page.locator(".m-canvas-undo")).toHaveCount(0);
  // 브라우저가 손가락을 가져가도 마찬가지다.
  const again = await centreOf(page, "[data-bp-grip]");
  await hand.down(1, again); await hand.to({ 1: { x: again.x + 40, y: again.y } }, 3); await hand.cancel(); await page.waitForTimeout(600);
  expect(writes).toEqual([]);
  const from = await centreOf(page, "[data-bp-grip]"), scale = (await view(page)).zoom;
  expect(scale).toBeCloseTo(zoom, 1);
  await hand.down(1, from); await hand.to({ 1: { x: from.x - 48, y: from.y + 60 } }, 6); await page.waitForTimeout(500);
  expect(writes).toEqual([]);
  await hand.up(1);
  const moved = async () => (await stored()).graph.nodes.find((one) => one.id === "n3")!;
  await expect.poll(async () => Math.abs((await moved()).x - (origin.x - 48 / scale))).toBeLessThanOrEqual(2);
  expect(Math.abs((await moved()).y - (origin.y + 60 / scale))).toBeLessThanOrEqual(2);
  expect(writes).toHaveLength(1);
  await tool(page, "실행 취소").tap();
  await expect.poll(async () => { const { x, y } = await moved(); return { x, y }; }).toEqual({ x: origin.x, y: origin.y });
  await expect(page.locator(".m-canvas-undo")).toHaveCount(0);
  // 손가락이 없어도 화살표 키로 같은 일을 한다.
  await page.locator("[data-bp-grip]").focus(); await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await moved()).x).toBe(origin.x + 24);
});

test("blueprint: 포트는 차례로 누르거나 끌어서 잇고, 이을 수 없으면 까닭을 보인다", async ({ page }) => {
  await open(page); await focus(page, "p1");
  const edges = async () => (await stored()).graph.edges, before = await edges(), hand = await fingers(page);
  const start = await centreOf(page, pin("p1", "out", "out"));
  // 같은 노드의 입력으로는 이을 수 없다: 데스크톱과 같은 검증의 까닭이 나온다.
  await page.touchscreen.tap(start.x, start.y);
  await expect(page.locator(".bp-wire-hint")).toBeVisible();
  const own = await centreOf(page, pin("p1", "in", "in"));
  await page.touchscreen.tap(own.x, own.y);
  await expect(page.locator(".bp-wire-toast")).toContainText(/\S/);
  expect(await edges()).toEqual(before);
  await page.getByRole("button", { name: "알림 닫기" }).tap(); await expect(page.locator(".bp-wire-toast")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const stop = page.getByRole("button", { name: "연결 그만두기" });
  if (await stop.count()) await stop.tap();
  // 메모 → 지시문: 포트를 누르고, 화면을 옮겨서, 다른 포트를 누른다.
  await focus(page, "n3");
  await openRight(page);
  await right(page).getByRole("button", { name: /상위로 출력 포트에서 잇기/ }).tap(); await closed(page); await settled(page);
  await expect(page.locator(".bp-wire-hint")).toBeVisible();
  const around = await view(page), swipe = { x: around.left + around.width / 2, y: around.top + 90 };
  await hand.down(1, swipe); await hand.to({ 1: { x: swipe.x, y: swipe.y + 330 } }, 6); await hand.up(1);
  await expect(page.locator(".bp-wire-hint")).toBeVisible();
  const goal = await centreOf(page, pin("p1", "in", "in"));
  await page.touchscreen.tap(goal.x, goal.y);
  await expect(page.locator(".bp-wire-hint")).toHaveCount(0);
  await expect.poll(async () => (await edges()).some((edge) => edge.source === "n3" && edge.target === "p1")).toBe(true);
  // 끌어서 잇기: 끌던 것을 빈 곳에 놓으면 아무 일도 없다.
  const linked = await edges(), out = await centreOf(page, pin("p1", "out", "out"));
  await hand.down(1, out); await hand.to({ 1: { x: out.x - 60, y: out.y + 120 } }, 5); await expect(page.locator(".bp-edge-draft")).toHaveCount(1); await hand.up(1);
  await expect(page.locator(".bp-edge-draft")).toHaveCount(0);
  expect(await edges()).toEqual(linked);
  // 선을 누르면 사이에 끼우거나 끊는다. 빠르게 끈 바로 다음의 탭도 눌린다.
  await tool(page, "화면에 맞추기").tap(); await settled(page);
  const middle = await board(page).locator(".bp-edge-hit").first().evaluate((path: SVGPathElement) => { const at = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!); return { x: at.x, y: at.y }; });
  await page.touchscreen.tap(middle.x, middle.y);
  await board(page).getByRole("button", { name: "연결 끊기" }).tap();
  await expect.poll(async () => (await edges()).length).toBe(linked.length - 1);
});

test("blueprint: 노드를 더하고 설계도를 만들고, 원문과 포트를 오른쪽에서 본다", async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await openLeft(page);
  await left(page).getByRole("button", { name: "메모", exact: true }).last().tap(); await closed(page);
  await expect(board(page).locator(".bp-node")).toHaveCount(6);
  // 새 노드는 화면 안에 놓이고 골라져 있다.
  const fresh = board(page).locator(".bp-node[data-selected]"), shown = await view(page), box = (await fresh.boundingBox())!;
  expect(box.x + box.width / 2).toBeGreaterThan(shown.left); expect(box.x + box.width / 2).toBeLessThan(shown.left + shown.width);
  await tool(page, "실행 취소").tap(); await expect(board(page).locator(".bp-node")).toHaveCount(5);
  await focus(page, "n1"); await openRight(page);
  await expect(right(page).getByRole("region", { name: "원문" })).toContainText("화면의 중심은 지금 하는 일");
  await expect(right(page).getByRole("region", { name: "포트" })).toContainText("화면 검토");
  await right(page).getByRole("button", { name: "메모에서 열기" }).tap();
  await expect(appView(page, "notes")).toContainText("화면의 중심은 지금 하는 일");
  await page.goBack(); await expect(appView(page, "blueprint")).toBeVisible();
  await page.keyboard.press("Escape"); await closed(page);
  // 설계도 만들기 · 이름 바꾸기 · 지우기
  await openLeft(page); await left(page).getByRole("button", { name: "새 설계도" }).tap(); await closed(page);
  await openLeft(page); await left(page).getByRole("button", { name: /더보기/ }).first().tap();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).tap();
  await left(page).getByLabel("설계도 이름 변경").fill("손가락 설계도"); await page.keyboard.press("Enter");
  await expect.poll(async () => (await api<{ items: Blueprint[] }>("/api/v1/blueprints")).items.map((item) => item.title)).toContain("손가락 설계도");
  await left(page).getByRole("button", { name: "‘손가락 설계도’ 더보기" }).tap(); await page.getByRole("menuitem", { name: "설계도 지우기" }).tap();
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).tap();
  await expect.poll(async () => (await api<{ items: Blueprint[] }>("/api/v1/blueprints")).items.map((item) => item.title)).toEqual(["Relay Mobile"]);
  expect(errors).toEqual([]);
});

async function hook(): Promise<{ server: Server; url: string; got: Array<{ message?: string }> }> {
  const got: Array<{ message?: string }> = [];
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => { got.push(raw ? JSON.parse(raw) : {}); response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ ok: true, id: `m-${got.length}`, reply: "설계도를 잘 받았습니다." })); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, got };
}

test("blueprint-send: 미리보기는 아무것도 보내지 않고, 확인한 뒤 한 번만 전달한다", async ({ page }) => {
  const mock = await hook();
  try {
    await seed();
    await openMobile(page);
    await goApp(page, "블루프린트", "blueprint");
    // 봇은 봇 목록에서 등록한다.
    await openLeft(page); await left(page).getByRole("tab", { name: /봇 목록/ }).tap(); await closed(page);
    const bots = appView(page, "blueprint");
    await bots.getByRole("button", { name: "Webhook 봇 추가" }).tap();
    await bots.getByLabel("봇 이름 *").fill("시험 봇"); await bots.getByLabel("Webhook URL *").fill(mock.url); await bots.getByRole("button", { name: "Webhook 봇 등록" }).tap();
    const card = bots.locator(".bp-bot-card", { hasText: "시험 봇" });
    await card.getByRole("button", { name: "이 봇으로 전달" }).tap();
    await expect(board(page).locator(".bp-node")).toHaveCount(5); await closed(page);
    const sent = () => page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /\/deliver$/.test(entry.name)).length);
    // 미리보기: 봇이 받을 글 그대로이고 보낸 것은 없다.
    await tool(page, /출력 미리보기/).tap();
    const sheet = page.getByRole("dialog", { name: "출력 미리보기" });
    await expect(sheet.locator(".m-sheet-text")).toContainText("화면 검토");
    expect(await sent()).toBe(0); expect(mock.got).toHaveLength(0);
    await sheet.getByRole("button", { name: "봇에게 전달…" }).tap(); await expect(sheet).toHaveCount(0);
    await expect(right(page)).toHaveAttribute("data-open", "");
    await expect(right(page).getByLabel("전달할 대상 봇")).toContainText("시험 봇");
    const deliver = right(page).getByRole("button", { name: "시험 봇에게 전달" });
    // 그만두면 보내지 않는다.
    await deliver.tap(); const ask = page.getByRole("alertdialog"); await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "취소" }).tap(); await expect(ask).toHaveCount(0);
    expect(mock.got).toHaveLength(0);
    // 응답을 잃어도(보내기는 됐다) 실패로 알리지 않아 다시 보내지 않는다. 확인 단추를 거듭 눌러도 한 번이다.
    await page.route(/\/api\/v1\/blueprints\/[^/]+\/deliver$/, async (route) => { await route.fetch(); await route.abort("connectionreset"); }, { times: 1 });
    await deliver.tap(); await ask.getByRole("button", { name: "전달", exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect(right(page).locator(".bp-alert-ok")).toContainText("시험 봇에게 전달했습니다");
    expect(mock.got).toHaveLength(1); expect(mock.got[0]!.message).toContain("화면 검토");
    await expect(right(page).locator(".bp-delivery-card")).toHaveCount(1);
    // 같은 자리에서 짧게 회신한다.
    await right(page).getByPlaceholder("간단 회신…").fill("고맙습니다."); await right(page).getByRole("button", { name: "회신", exact: true }).tap();
    await expect(right(page).locator('.bp-thread-msg[data-from="user"]')).toContainText("고맙습니다.");
    expect(mock.got).toHaveLength(2);
  } finally { mock.server.close(); }
});

test("blueprint-inbox: 수신함에서 응답을 읽고 뒤로 가면 설계도로 돌아온다", async ({ page }) => {
  const mock = await hook();
  try {
    await seed();
    await api("/api/v1/bots/profiles", { upsert: { adapterId: "webhook", name: "시험 봇", url: mock.url, enabled: true } });
    const bot = (await api<{ items: Array<{ id: string; adapterId: string; name: string }> }>("/api/v1/bots")).items.find((one) => one.name === "시험 봇")!;
    const { delivery } = await api<{ delivery: { id: string } }>("/api/v1/blueprints/b-mobile/deliver", { target: { adapterId: bot.adapterId, targetId: bot.id } });
    cli(["inbox", "reply", delivery.id, "--body", "## 결과\n\n패널을 열고 닫아도 글이 남았습니다."]);
    await openMobile(page); await goApp(page, "블루프린트", "blueprint");
    await openLeft(page); await left(page).getByRole("tab", { name: /수신함/ }).tap();
    await expect(left(page)).toHaveAttribute("data-open", "");
    const row = left(page).locator(".bp-inbox-row").first();
    await expect(row).toContainText("Relay Mobile"); await row.tap(); await closed(page);
    await expect(appView(page, "blueprint").locator(".bp-inbox-reader")).toContainText("패널을 열고 닫아도 글이 남았습니다.");
    await page.goBack();
    await expect(board(page)).toBeVisible();
  } finally { mock.server.close(); }
});

test("blueprint-same: 데스크톱과 모바일이 같은 그래프를 같은 자리에 그리고 같은 글을 만든다", async ({ page, browser }) => {
  await open(page);
  const { env } = await import("./web-helpers");
  const read = (target: Page) => target.locator(".bp-world").evaluate((world) => ({
    nodes: Array.from(world.querySelectorAll<HTMLElement>(".bp-node")).map((one) => ({ id: one.dataset.nodeId, left: one.offsetLeft, top: one.offsetTop, width: one.offsetWidth, height: one.offsetHeight })),
    pins: Array.from(world.querySelectorAll<HTMLElement>("[data-bp-pin]")).map((one) => [one.dataset.bpNodeId, one.dataset.bpPinSide, one.dataset.bpPortId, one.offsetTop]),
    edges: Array.from(world.querySelectorAll(".bp-edge-line")).map((one) => one.getAttribute("d")),
  }));
  const mobile = await read(page);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), wide = await context.newPage();
  await wide.goto(env.url); await wide.locator('.dock-item[aria-label="블루프린트"]').click();
  await expect(wide.locator(".bp-node")).toHaveCount(5);
  expect(await read(wide)).toEqual(mobile);
  // 조립한 글도 같다.
  await wide.getByRole("tab", { name: "조립 · 봇 전달" }).click();
  const text = await wide.locator(".bp-preview-md").textContent();
  await tool(page, /출력 미리보기/).tap();
  expect(await page.locator(".m-sheet-text").textContent()).toBe(text);
  await context.close();
});
