import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Blueprint } from "@relay/core";
import { api, officeCrew, useFakeAgents } from "./chat-helpers";
import { appView, goApp, left, longPress, openLeft, openMobile, openRight, overflow, phone, right, seed, slide, watchErrors } from "./mobile-helpers";
import { cli, clipboardText, env, grantClipboard, shot } from "./web-helpers";

/* 앱마다의 나머지 기능 둘째 묶음: 파일·뷰어·계산기·YouTube·사무실·명령·블루프린트. 시험 이름의 머리말이 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

useFakeAgents();
test.use(phone());

const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const showLeft = async (page: Page) => { if ((await left(page).getAttribute("data-open")) === null) await openLeft(page); };
const showRight = async (page: Page) => { if ((await right(page).getAttribute("data-open")) === null) await openRight(page); };
const hide = async (page: Page) => { if (await page.locator(".m-panel[data-open]").count()) await page.keyboard.press("Escape"); await closed(page); };
const pick = async (page: Page, name: string | RegExp) => { await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).first().tap(); await expect(page.locator(".desktop-menu")).toHaveCount(0); };
const row = (scope: Locator, name: string | RegExp) => scope.getByRole("button", { name });
const fits = async (page: Page) => expect(await overflow(page)).toEqual({ page: 0, body: [] });
const title = (page: Page) => page.locator(".m-title h1");

/** 둘러볼 폴더를 만들고 경로를 넣어 연다. 시스템 클립보드는 건드리지 않는다. */
async function openFolder(page: Page) {
  await page.route("**/api/v1/files/clipboard", (route) => route.fulfill({ json: { schemaVersion: 1, copied: route.request().postDataJSON().paths.length } }));
  const disk = path.join(realpathSync(env.dir), "둘러보기");
  mkdirSync(path.join(disk, "하위 폴더"), { recursive: true });
  writeFileSync(path.join(disk, "보고서.txt"), "첫 줄 내용\n"); writeFileSync(path.join(disk, "가계부.txt"), "둘째 파일\n"); writeFileSync(path.join(disk, ".숨김"), "숨김\n");
  await openMobile(page); await goApp(page, "파일 탐색기", "files");
  const app = appView(page, "files");
  await app.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).tap();
  await app.getByRole("textbox", { name: "경로" }).fill(disk); await page.keyboard.press("Enter");
  const file = (name: string) => app.locator("[role=option]", { hasText: name });
  await expect(file("보고서.txt")).toBeVisible();
  return { disk, app, file };
}

test("files-more: 폴더를 만들고, 잘라 붙이고, 지우고, 즐겨찾고, 속성과 숨김 항목을 보고, 내려받는다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  const { disk, app, file } = await openFolder(page);
  const list = app.locator(".files-list"), here = right(page).getByRole("region", { name: "이 폴더" });
  await openRight(page); await row(here, "새 폴더").tap(); await closed(page);
  const name = app.locator("[role=option] input"); await name.fill("모아 둔 것"); await name.press("Enter");
  await expect(file("모아 둔 것")).toBeVisible(); expect(existsSync(path.join(disk, "모아 둔 것"))).toBe(true);
  // 잘라내 새 폴더에 붙이고, 복사해 지금 폴더에 붙인다.
  await longPress(page, file("가계부.txt")); await pick(page, "잘라내기");
  await longPress(page, file("모아 둔 것")); await pick(page, "붙여넣기");
  await expect.poll(() => existsSync(path.join(disk, "모아 둔 것", "가계부.txt"))).toBe(true); await expect(file("가계부.txt")).toHaveCount(0);
  await longPress(page, file("보고서.txt")); await pick(page, "복사");
  const blank = async () => ({ x: 60, y: (await list.boundingBox())!.height - 24 });
  await longPress(page, list, await blank()); await pick(page, "붙여넣기");
  await expect(app.locator("[role=option]", { hasText: "보고서" })).toHaveCount(2);
  // 지우기는 확인을 거친다.
  await longPress(page, file("복사본")); await pick(page, "삭제");
  const ask = page.getByRole("alertdialog"); await expect(ask).toBeVisible(); await fits(page); await ask.getByRole("button", { name: /휴지통으로 이동|삭제/ }).tap();
  await expect(app.locator("[role=option]", { hasText: "보고서" })).toHaveCount(1);
  // 즐겨찾기: 넣고 왼쪽에서 확인하고 뺀다.
  await longPress(page, file("모아 둔 것")); await pick(page, "즐겨찾기에 추가");
  await openLeft(page); const favorite = left(page).locator(".files-tree [role=treeitem][aria-label='모아 둔 것']").first(); await expect(favorite).toBeVisible();
  await longPress(page, favorite.locator(".tree-row").first()); await pick(page, "즐겨찾기에서 제거"); await expect(left(page).locator(".files-tree [role=group]").first().locator("[aria-label='모아 둔 것']")).toHaveCount(0);
  await hide(page);
  // 속성
  await longPress(page, file("보고서.txt")); await pick(page, "속성");
  const card = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "속성 닫기" }) }); await expect(card).toContainText("보고서.txt"); await fits(page); await shot(page, "files-properties");
  await card.getByRole("button", { name: "속성 닫기" }).tap(); await expect(card).toHaveCount(0);
  // 숨김 항목, 보기 방식, 경로 복사, 앞뒤 폴더
  await openRight(page); await row(here, "숨김 항목 보기").tap(); await expect(file(".숨김")).toBeVisible(); await hide(page);
  await longPress(page, list, await blank()); await pick(page, "아이콘 보기"); await expect(list).toHaveAttribute("data-view", "grid"); await fits(page); await shot(page, "files-grid");
  await longPress(page, list, await blank()); await pick(page, "목록 보기"); await expect(list).toHaveAttribute("data-view", "list");
  await longPress(page, file("보고서.txt")); await pick(page, "경로 복사"); await expect.poll(() => clipboardText(page)).toContain("보고서.txt");
  await app.getByRole("button", { name: "위로" }).tap(); await expect(title(page)).not.toHaveText("둘러보기");
  await openRight(page); await row(here, "앞서 보던 폴더").tap(); await expect(title(page)).toHaveText("둘러보기"); await hide(page);
  await openRight(page); await row(here, "다음 폴더").tap(); await expect(title(page)).not.toHaveText("둘러보기"); await hide(page);
  await openRight(page); await row(here, "앞서 보던 폴더").tap(); await expect(title(page)).toHaveText("둘러보기"); await hide(page);
  const saved = page.waitForEvent("download"); await longPress(page, file("보고서.txt")); await pick(page, "내려받기");
  expect(readFileSync((await (await saved).path())!, "utf8")).toBe("첫 줄 내용\n");
  await app.getByRole("searchbox").or(app.getByPlaceholder(/찾기/)).first().fill("보고서"); await expect(app.locator("[role=option]")).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("viewer-more: 앞뒤 파일로 넘기고, 내용과 경로를 복사하고, 채팅에 첨부한다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await api("/api/v1/bots/native", { name: "Relay", level: "work", projectPaths: [env.dir] });
  const { file } = await openFolder(page);
  await longPress(page, file("보고서.txt")); await pick(page, "뷰어로 열기");
  const app = appView(page, "viewer"); await expect(title(page)).toHaveText("보고서.txt");
  const before = app.getByRole("button", { name: "이전 파일" }), after = app.getByRole("button", { name: "다음 파일" });
  const other = (await before.isEnabled()) ? before : after; await other.tap(); await expect(title(page)).toHaveText("가계부.txt");
  await (other === before ? after : before).tap(); await expect(title(page)).toHaveText("보고서.txt");
  await openRight(page);
  await row(right(page), "내용 복사").tap(); await expect.poll(() => clipboardText(page)).toContain("첫 줄 내용");
  await row(right(page), "경로 복사").tap(); await expect.poll(() => clipboardText(page)).toContain("보고서.txt");
  await row(right(page), /^채팅에 첨부/).tap(); await expect(appView(page, "chat")).toBeVisible();
  await expect(appView(page, "chat").locator(".chat-composer")).toContainText("보고서.txt");
  expect(errors).toEqual([]);
});

test("calculator-more: 기록 하나를 지우고 모두 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page); await goApp(page, "계산기", "calculator");
  const app = appView(page, "calculator"), tap = async (...names: string[]) => { for (const name of names) await app.getByRole("button", { name, exact: true }).tap(); };
  await tap("8", "더하기", "1", "계산"); await tap("모두 지우기"); await tap("9", "빼기", "4", "계산");
  const count = async () => (await api<{ items: unknown[] }>("/api/v1/calculator/history")).items.length;
  await expect.poll(count).toBe(2);
  await openLeft(page); const log = left(page).locator(".calc-history");
  await longPress(page, log.getByText("8 + 1")); await pick(page, "삭제"); await expect.poll(count).toBe(1);
  await left(page).getByRole("button", { name: "기록 모두 지우기" }).tap();
  if (await page.getByRole("alertdialog").count()) await page.getByRole("alertdialog").getByRole("button", { name: /지우기/ }).tap();
  await expect.poll(count).toBe(0); await expect(log).not.toContainText("9");
  expect(errors).toEqual([]);
});

test("youtube-more: 앞뒤로 다니고, 새로 고치고, 본 항목을 하나씩 또는 모두 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.route(/https:\/\/(www\.)?(youtube(-nocookie)?\.com|i\.ytimg\.com)\//, (route) => {
    const url = route.request().url();
    if (url.includes("/oembed?")) return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ title: url.includes("aqz") ? "두 번째 영상" : "첫 번째 영상" }) });
    if (url.includes("i.ytimg.com")) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<!doctype html><title>player stub</title><body>player</body>" });
  });
  await openMobile(page); await goApp(page, "YouTube", "youtube");
  const app = appView(page, "youtube"), address = app.getByLabel("주소", { exact: true }), frame = app.locator(".browser-frame");
  await address.fill("youtu.be/dQw4w9WgXcQ"); await address.press("Enter"); await expect(frame).toHaveAttribute("src", /dQw4w9WgXcQ/);
  await address.fill("youtu.be/aqz-KE-bpKQ"); await address.press("Enter"); await expect(frame).toHaveAttribute("src", /aqz-KE-bpKQ/);
  await app.getByRole("button", { name: "뒤로", exact: true }).tap(); await expect(frame).toHaveAttribute("src", /dQw4w9WgXcQ/);
  await app.getByRole("button", { name: "앞으로", exact: true }).tap(); await expect(frame).toHaveAttribute("src", /aqz-KE-bpKQ/);
  await frame.evaluate((element) => { (element as HTMLElement & { mark?: boolean }).mark = true; });
  await openRight(page); await row(right(page), "새로 고침").tap(); await closed(page);
  await expect.poll(() => frame.evaluate((element) => (element as HTMLElement & { mark?: boolean }).mark ?? false)).toBe(false);
  const recent = left(page).getByRole("list", { name: "최근 본 항목" });
  await openRight(page); await row(right(page), "최근 본 항목에서 지우기").tap(); await hide(page);
  await openLeft(page); await expect(recent.getByRole("button", { name: /번째 영상/ })).toHaveCount(1);
  await row(recent, "모두 지우기").tap(); await showLeft(page); await expect(recent.getByRole("button", { name: /번째 영상/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("office-more: 사옥을 바꾸고, 봇이 일하는 대화방과 봇 설정으로 간다", async ({ page }) => {
  const errors = watchErrors(page);
  const crew = await officeCrew(page); await openMobile(page); await goApp(page, "사무실", "office");
  const app = appView(page, "office"); await expect(app.locator(".office-stage[data-ready]")).toBeVisible();
  // 아이콘만 보여도 이름은 남는다. 사무실을 민 직후의 첫 탭도 먹는다.
  const birch = app.getByRole("radio", { name: "자작나무 사옥" }); await slide(page, app.locator(".office-stage")); await birch.tap(); await expect(birch).toHaveAttribute("aria-checked", "true"); await fits(page); await shot(page, "office-birch");
  const choose = async () => { await openLeft(page); await left(page).getByRole("list", { name: "사무실의 봇" }).getByRole("button", { name: /개발 봇/ }).tap(); await closed(page); await openRight(page); };
  // 일하는 대화방의 줄을 누르면 Messenger가 그 방을 연다.
  await choose(); await right(page).locator(`.office-work[data-work="room:${crew.room.id}"]`).tap();
  await expect(appView(page, "messenger")).toBeVisible(); await expect(page.locator(".m-top h1")).toHaveText("운영 점검");
  // 봇 설정으로도 바로 간다.
  await goApp(page, "사무실", "office"); await choose(); await row(right(page).getByRole("region", { name: "할 수 있는 일" }), "봇 설정").tap();
  await expect(appView(page, "bots")).toBeVisible(); await expect(page.locator(".m-top h1")).toHaveText("개발 봇");
  await crew.rest();
  expect(errors).toEqual([]);
});

test("command-more: 세션 컨텍스트를 복사하고 세션 상세로 간다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await grantClipboard(page.context()); await openMobile(page); await goApp(page, "명령", "command");
  await openLeft(page); await left(page).getByRole("list", { name: "최근 세션" }).getByRole("button", { name: /시안 제작/ }).tap(); await closed(page);
  await openRight(page); const copies = right(page).getByRole("region", { name: "복사" });
  await copies.getByRole("button", { name: /컨텍스트/ }).first().tap(); await expect.poll(() => clipboardText(page)).toContain("11111111-aaaa-4aaa-8aaa-111111111111");
  await row(copies, "세션 상세 열기").tap(); await expect(appView(page, "sessions").getByRole("heading", { name: "시안 제작" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("activity-more: 앞 해로 가고 돌아온다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "잔디", "activity");
  const app = appView(page, "activity"), first = app.getByRole("gridcell").first(), before = await first.getAttribute("aria-label");
  await app.getByRole("button", { name: "이전 1년" }).tap(); await expect(first).not.toHaveAttribute("aria-label", before!);
  await app.getByRole("button", { name: "다음 1년" }).tap(); await expect(first).toHaveAttribute("aria-label", before!);
  expect(errors).toEqual([]);
});

const stored = async () => (await api<{ items: Blueprint[] }>("/api/v1/blueprints")).items.find((item) => item.id === "b-mobile")!;

test("blueprint-more: 그룹과 지시문을 더해 고치고, 정렬하고, 연결을 끊고, 노드를 지우고, 링크를 복사한다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await openMobile(page); await goApp(page, "블루프린트", "blueprint");
  const board = appView(page, "blueprint").locator(".bp-stage"), nodes = board.locator(".bp-node"), tools = page.getByRole("toolbar", { name: "캔버스 도구" });
  await expect(nodes).toHaveCount(5);
  await openLeft(page); await left(page).getByRole("region", { name: "노드 추가" }).getByRole("button", { name: "그룹" }).tap(); await closed(page); await expect(nodes).toHaveCount(6);
  await openLeft(page); await left(page).getByRole("region", { name: "노드 추가" }).getByRole("button", { name: "지시문" }).tap(); await closed(page); await expect(nodes).toHaveCount(7);
  // 새로 놓은 것은 다른 노드를 덮지 않는다.
  const clash = await nodes.evaluateAll((items) => { const boxes = items.map((item) => ({ id: (item as HTMLElement).dataset.nodeId, box: item.getBoundingClientRect() })); return boxes.slice(-2).flatMap((one) => boxes.filter((two) => two !== one && one.box.left < two.box.right && two.box.left < one.box.right && one.box.top < two.box.bottom && two.box.top < one.box.bottom).map((two) => [one.id, two.id])); });
  expect(clash).toEqual([]); await shot(page, "bp-added");
  // 새 지시문은 골라져 있으므로 오른쪽에서 바로 적는다.
  await openRight(page);
  await right(page).getByLabel(/지시 (내용|글|본문)|지시문 내용/).first().fill("표로 정리한다.");
  await expect.poll(async () => (await stored()).graph.nodes.some((item) => item.type === "prompt" && item.data.text === "표로 정리한다.")).toBe(true);
  await fits(page); await shot(page, "bp-prompt");
  await hide(page);
  // 고른 노드를 지운다.
  await longPress(page, board.locator(".bp-node[data-selected] .bp-node-head")); await pick(page, "블루프린트에서 삭제"); await expect(nodes).toHaveCount(6);
  await expect.poll(async () => (await stored()).graph.nodes.length).toBe(6);
  // 설계도 도구: 빈 자리를 누르면 설계도 정보가 나온다.
  const info = right(page).getByRole("region", { name: "설계도 도구" });
  await tools.getByRole("button", { name: "화면에 맞추기" }).tap(); await page.waitForTimeout(500);
  const box = (await board.boundingBox())!; await page.touchscreen.tap(box.x + 20, box.y + box.height - 160); await page.waitForTimeout(200);
  await openRight(page); await expect(info).toBeVisible();
  const places = async () => JSON.stringify((await stored()).graph.nodes.map((item) => [item.id, item.x, item.y])), was = await places();
  await row(info, /^자동 정렬/).tap(); await closed(page); await expect.poll(places).not.toBe(was);
  await openRight(page); await row(info, "실행 취소").tap(); await expect.poll(places).toBe(was);
  await row(info, "참조 링크 복사").tap(); await expect.poll(() => clipboardText(page)).toContain("mobile");
  await row(info, "CLI 명령 복사").tap(); await expect.poll(() => clipboardText(page)).toContain("relay blueprint");
  // 설계도의 이름과 프로젝트
  await right(page).getByPlaceholder("예: my-app").fill("relay-mobile"); await expect.poll(async () => (await stored()).project).toBe("relay-mobile");
  await hide(page);
  // 연결선을 눌러 끊는다.
  const middle = await board.locator(".bp-edge-group .bp-edge-line").first().evaluate((line: SVGPathElement) => {
    const point = line.getPointAtLength(line.getTotalLength() / 2), matrix = line.getScreenCTM()!;
    return { x: matrix.a * point.x + matrix.c * point.y + matrix.e, y: matrix.b * point.x + matrix.d * point.y + matrix.f };
  });
  await page.touchscreen.tap(middle.x, middle.y); await page.waitForTimeout(200); await openRight(page);
  await expect(right(page).getByRole("region", { name: "연결 출처" })).toContainText("화면 검토"); await shot(page, "bp-edge");
  await row(right(page), "연결 끊기").tap(); await expect.poll(async () => (await stored()).graph.edges.some((edge) => edge.id === "e1")).toBe(false);
  expect(errors).toEqual([]);
});

test("blueprint-bots: 봇을 고치고 지우고, 수신함의 응답을 읽음으로 바꾸고 지운다", async ({ page }) => {
  await seed();
  const { createServer } = await import("node:http");
  const server = createServer((request, response) => { request.resume(); request.on("end", () => { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ ok: true, id: "m-1" })); }); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`;
    await api("/api/v1/bots/profiles", { upsert: { adapterId: "webhook", name: "시험 봇", url, enabled: true } });
    const bots = async () => (await api<{ items: Array<{ id: string; adapterId: string; name: string }> }>("/api/v1/bots")).items;
    const bot = (await bots()).find((one) => one.name === "시험 봇")!;
    const { delivery } = await api<{ delivery: { id: string } }>("/api/v1/blueprints/b-mobile/deliver", { target: { adapterId: bot.adapterId, targetId: bot.id } });
    cli(["inbox", "reply", delivery.id, "--body", "다 했습니다."]);
    await openMobile(page); await goApp(page, "블루프린트", "blueprint"); await openLeft(page);
    await left(page).getByRole("tab", { name: /수신함/ }).tap();
    const inbox = async () => (await api<{ items: Array<{ readAt: number | null }> }>("/api/v1/inbox")).items;
    await expect(left(page).locator(".bp-inbox-row")).toHaveCount(1);
    await left(page).getByRole("button", { name: "모두 읽음 처리" }).tap(); await expect.poll(async () => (await inbox()).every((item) => item.readAt !== null)).toBe(true);
    await left(page).locator(".bp-inbox-row").first().tap(); await closed(page); await shot(page, "bp-reader");
    await appView(page, "blueprint").getByRole("button", { name: "수신함 메시지 삭제" }).tap();
    if (await page.getByRole("alertdialog").count()) await page.getByRole("alertdialog").getByRole("button", { name: /삭제|지우기/ }).tap();
    await expect.poll(async () => (await inbox()).length).toBe(0);
    await showLeft(page); await left(page).getByRole("tab", { name: /봇 목록/ }).tap(); await closed(page);
    const app = appView(page, "blueprint"), card = app.locator(".bp-bot-card", { hasText: "시험 봇" });
    await card.getByRole("button", { name: "수정" }).tap(); await app.getByLabel("봇 이름 *").fill("고친 봇"); await app.getByRole("button", { name: "변경 저장" }).tap();
    await expect.poll(async () => (await bots()).map((one) => one.name)).toContain("고친 봇");
    await fits(page); await shot(page, "bp-bots");
    await app.locator(".bp-bot-card", { hasText: "고친 봇" }).getByRole("button", { name: "삭제" }).tap();
    if (await page.getByRole("alertdialog").count()) await page.getByRole("alertdialog").getByRole("button", { name: /삭제|지우기/ }).tap();
    await expect.poll(async () => (await bots()).map((one) => one.name)).not.toContain("고친 봇");
    await showRight(page);
  } finally { server.close(); }
});
