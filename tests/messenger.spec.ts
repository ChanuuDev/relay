import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api, seedBotProfile, useFakeAgents } from "./chat-helpers";
import { binary, cli, env, ready, shot, spawnEnv } from "./web-helpers";

// Messenger: 매니저와 참여 봇이 한 방에서 안건을 처리한다. 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다.
useFakeAgents();

type Bot = { id: string; name: string };
type RoomView = { id: string; name: string; state: string; asking?: boolean; hostBotId: string | null; space: { id: string; name: string } | null; bots: Array<{ botId: string; name: string; host: boolean }>; openAgendas: number };
type RoomDetail = { room: RoomView; agendas: Array<{ id: string; number: number; title: string; state: string; result: string | null }>; messages: Array<{ role: string; text: string; botId?: string; chatId?: string; botName?: string; state?: string; steered?: boolean; to?: Array<{ name: string }>; notice?: { kind: string }; call?: { kind: string; state: string } }> };
const rooms = async () => (await api<{ items: RoomView[] }>("/api/v1/chats/rooms")).items;
const detailOf = (id: string) => api<RoomDetail>(`/api/v1/chats/rooms/${id}`);
/** 봇이 제 차례 안에서 부르는 `relay room`. 차례를 띄울 때 Relay가 넣는 환경 변수를 그대로 준다. */
function roomCli(args: string[], inside?: { botId: string; chatId: string }) {
  const result = spawnSync(binary, ["room", ...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 20_000,
    env: { ...spawnEnv, ...(inside ? { RELAY_BOT_ID: inside.botId, RELAY_CHAT_ID: inside.chatId, RELAY_RUN_ID: "run-test" } : {}) } });
  return { status: result.status, data: JSON.parse(result.stdout || result.stderr) };
}
const makeBot = async (name: string, description = "", extra: Record<string, unknown> = {}): Promise<Bot> => (await api("/api/v1/bots/native", { name, description, level: "work", projectPaths: [env.dir], ...extra })).bot;
/** 봇이 저장소에 등록될 때까지 기다렸다가 만든다. */
async function eventually<T>(page: Page, make: () => Promise<T>): Promise<T> {
  for (const deadline = Date.now() + 20_000; ; ) {
    try { return await make(); } catch (error) { if (Date.now() > deadline) throw error; await page.waitForTimeout(200); }
  }
}
const makeSpace = (page: Page, name: string, bots: Bot[], workDir: string | null = null) => {
  const id = `spc_${crypto.randomUUID()}`;
  return eventually(page, async () => (await api("/api/v1/chats/spaces", { id, name, workDir, workDirName: null, bots: bots.map((bot) => bot.id) })).space as { id: string; name: string });
};
const makeRoom = (page: Page, name: string, spaceId: string | null, host: Bot, bots: Bot[]) => {
  const id = `room_${crypto.randomUUID()}`;
  return eventually(page, async () => (await api<RoomDetail>("/api/v1/chats/rooms", { id, name, spaceId, hostBotId: host.id, bots: bots.map((bot) => bot.id) })).room);
};
/** 방의 봇이 모두 답을 끝낼 때까지 기다린다. */
async function settled(page: Page, id: string) {
  for (const deadline = Date.now() + 25_000; ; ) {
    const detail = await detailOf(id);
    if (detail.room.state !== "working") {
      // 화면도 끝난 것을 알 때까지 본다. 그 전에 쓰기 시작한 글은 쓰는 도중에 받을 봇이 바뀐 것이 되어 보내기가 잠긴다.
      await expect(page.locator('.window[data-window="messenger"] .msgr-stop')).toHaveCount(0);
      return detail;
    }
    if (Date.now() > deadline) throw new Error(`답이 끝나지 않았습니다: ${JSON.stringify(detail.messages.at(-1))}`);
    await page.waitForTimeout(80);
  }
}

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 확인 창(radix)은 뒤쪽 스크롤을 잠그는 <style>을 넣는데 CSP가 막는다. 화면은 본래 스크롤되지 않아 달라지는 것이 없다(chat-space.spec.ts와 같다).
  page.on("console", (message) => { if (message.type() === "error" && !/status of (400|409|410|422)/.test(message.text()) && !/Applying inline style violates the following Content Security Policy/.test(message.text())) errors.push(message.text()); });
  await ready(page);
  await page.locator('.dock-item[aria-label="Messenger"]').click();
  const app = page.locator('.window[data-window="messenger"]');
  await expect(app.locator(".msgr-sidebar")).toBeVisible();
  return { errors, app, input: app.getByLabel("방에 보낼 말"), send: app.getByRole("button", { name: "보내기", exact: true }), replies: app.locator('.chat-msg[data-role="assistant"]') };
}
const choose = async (page: Page, name: string, option: string | RegExp) => {
  await page.locator(".msgr-room-dialog").getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: option }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
};

async function pickManager(page: Page) {
  await page.locator(".msgr-to").click();
  await page.locator(".chat-bot-menu").getByRole("checkbox", { name: /· 매니저/ }).click();
  await page.keyboard.press("Escape");
}

test("자연어로 오푸스봇을 부르고 이어 말한 뒤 다 같이 대화하고 의결을 받는다", async ({ page }) => {
  const manager = await makeBot("기획 설계 봇"), opus = await makeBot("오푸스 봇"), review = await makeBot("검토 봇");
  const room = await makeRoom(page, "개발 논의", null, manager, [opus, review]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-to")).toHaveText("대기 봇 3명");
  for (const text of ["오푸스봇 인사해", "한 번 더 해 봐", "오푸스 봇, 의견은?", "오푸스야 안녕"]) {
    await input.fill(text);
    await expect(app.locator(".msgr-to")).toHaveText("오푸스 봇");
    await send.click();
    const result = await settled(page, room.id);
    expect(result.messages.findLast((item) => item.role === "user")?.to).toMatchObject([{ name: "오푸스 봇" }]);
  }
  await expect(replies.locator(".chat-msg-name")).toHaveText(Array(4).fill("오푸스 봇"));
  await input.fill("다들 의견을 들려줘");
  await expect(app.locator(".msgr-to")).toHaveText("대기 봇 3명");
  await send.click();
  await expect(replies).toHaveCount(7);
  const result = await settled(page, room.id);
  expect(result.messages.some((item) => item.role === "call")).toBe(false);
  const host = result.messages.find((item) => item.botId === manager.id)!;
  const poll = roomCli(["poll", "처리 속도와 안정성 중 무엇을 우선할까요?", "속도", "안정성"], { botId: manager.id, chatId: host.chatId! });
  expect(poll.status, JSON.stringify(poll.data)).toBe(0);
  const dialog = page.getByRole("dialog", { name: "어떻게 결정할까요?" });
  await expect(dialog).toContainText("주제 #1");
  await dialog.getByRole("button", { name: "나중에" }).click();
  await app.getByRole("button", { name: "의결 요청 보기" }).click();
  await dialog.getByRole("radio", { name: "안정성" }).check();
  await shot(page, "messenger-poll");
  await dialog.getByRole("button", { name: "답변 보내기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(replies).toHaveCount(8);
  const answered = await settled(page, room.id);
  expect(answered.messages.findLast((item) => item.role === "user")).toMatchObject({ text: expect.stringContaining("사용자 답변: 안정성"), to: [{ name: manager.name }] });
  await expect(app.getByRole("button", { name: "의결 요청 보기" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("스페이스를 고른 대화방을 만들어 매니저가 받고, 봇을 지목하고, 주제를 끝내고 새로 연다", async ({ page }) => {
  const work = path.join(env.dir, "checkout");
  mkdirSync(work, { recursive: true });
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다"), review = await makeBot("검토 봇", "읽고 따진다");
  await seedBotProfile(lead.id);
  await makeBot("디자인 봇", "화면을 그린다");
  await makeSpace(page, "쇼핑몰", [lead, dev, review], work);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-main")).toContainText("봇들과 한 방에서 일해 보세요");
  await shot(page, "messenger-01-empty");

  // 새 대화방: 이름, 스페이스, 매니저, 참여 봇. 스페이스를 고르면 그 스페이스에 배치된 봇만 고를 수 있다.
  await app.locator(".chat-sidebar-tools").getByRole("button", { name: "새 대화방" }).click();
  const form = page.locator('.msgr-room-dialog[data-state="open"]');
  await expect(form.getByRole("button", { name: "대화방 만들기" })).toBeDisabled();
  await form.getByLabel("대화방 이름").fill("결제 기능 검토");
  await expect(form).toContainText("스페이스를 지정하지 않으면 봇마다 제 기본 작업 환경에서 일합니다");
  await choose(page, "스페이스", "쇼핑몰");
  await expect(form.locator(".msgr-workdir")).toContainText("쇼핑몰 / checkout");
  await choose(page, "매니저", /기획 봇/);
  const picks = form.getByRole("list", { name: "참여 봇" });
  await expect(picks.getByRole("checkbox")).toHaveText(["개발 봇", "검토 봇"]);
  await picks.getByRole("checkbox", { name: "개발 봇" }).click();
  await picks.getByRole("checkbox", { name: "검토 봇" }).click();
  await shot(page, "messenger-02-new");
  await form.getByRole("button", { name: "대화방 만들기" }).click();
  await expect(form).toHaveCount(0);
  const [room] = await rooms();
  expect(room).toMatchObject({ name: "결제 기능 검토", hostBotId: lead.id, space: { name: "쇼핑몰" } });
  expect(room!.bots.map((bot) => [bot.name, bot.host])).toEqual([["기획 봇", true], ["개발 봇", false], ["검토 봇", false]]);

  // 방의 머리와 띠: 스페이스 이름, 매니저, 참여 봇.
  await expect(app.locator(".msgr-room")).toContainText("결제 기능 검토");
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("쇼핑몰 / checkout · 매니저 기획 봇 · 참여 봇 2");
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇", "검토 봇"]);
  await expect(app.locator(".msgr-member[data-host]")).toHaveText("기획 봇");
  await expect(app.locator(".msgr-member[data-host] img[data-profile]")).toBeVisible();
  await expect(app.locator(".msgr-agenda")).toContainText("열린 주제가 없습니다");
  await expect(app.locator(".msgr-welcome")).toContainText("첫 메시지는 대기 중인 봇들이 받습니다");
  await shot(page, "messenger-03-room");

  // 한 명에게 보내려면 직접 고를 수 있다.
  await expect(app.locator(".msgr-to")).toContainText("대기 봇 3명");
  await pickManager(page);
  await input.fill("결제 흐름을 정리해 줘");
  await send.click();
  await expect(replies).toHaveCount(1);
  await settled(page, room!.id);
  await expect(replies.first().locator(".chat-msg-name")).toHaveText("기획 봇");
  await expect(replies.first().locator("img[data-profile]")).toBeVisible();
  await expect(replies.first().locator('.msgr-tag[data-kind="host"]')).toHaveText("매니저");
  await expect(replies.first()).toContainText("결제 흐름을 정리해 줘");
  await expect(app.locator(".msgr-agenda")).toContainText("주제 #1");
  await expect(app.locator(".msgr-agenda-title")).toHaveText("결제 흐름을 정리해 줘");
  await expect(app.locator('.msgr-notice[data-kind="agenda-opened"]')).toContainText("주제 #1");

  // 글에 @이름을 적으면 그 봇이 받는다. `@`를 치면 방의 봇이 뜬다.
  await input.click();
  await page.keyboard.type("@개");
  const mention = app.locator(".msgr-mention");
  await expect(mention.getByRole("option")).toHaveText([/개발 봇/]);
  await page.keyboard.press("Enter");
  await expect(mention).toHaveCount(0);
  await page.keyboard.type("구현 범위는?");
  await expect(app.locator(".msgr-to")).toContainText("개발 봇");
  await shot(page, "messenger-04-mention");
  await send.click();
  await expect(replies).toHaveCount(2);
  await settled(page, room!.id);
  await expect(replies.nth(1).locator(".chat-msg-name")).toHaveText("개발 봇");
  await expect(replies.nth(1).locator("img[data-profile]")).toHaveCount(0);
  await expect(replies.nth(1).locator('.msgr-tag[data-kind="host"]')).toHaveCount(0);
  await expect(app.locator('.chat-msg[data-role="user"]').nth(1).locator(".msgr-sent-to")).toHaveText("개발 봇에게");

  // 받을 봇을 골라 여럿에게 한 번에 보낸다.
  await app.locator(".msgr-to").click();
  const menu = page.locator(".chat-bot-menu");
  await expect(menu).toContainText("이 말을 받을 봇");
  await menu.getByRole("checkbox", { name: /개발 봇/ }).click();
  await menu.getByRole("checkbox", { name: /검토 봇/ }).click();
  await page.keyboard.press("Escape");
  await expect(app.locator(".msgr-to")).toContainText("개발 봇 외 1");
  await input.fill("각자 의견을 주세요");
  await send.click();
  await expect(replies).toHaveCount(4);
  const said = await settled(page, room!.id);
  expect(said.messages.filter((message) => message.role === "bot").map((message) => message.botName)).toEqual(["기획 봇", "개발 봇", "개발 봇", "검토 봇"]);
  expect(said.messages.findLast((message) => message.role === "user")!.to!.map((bot) => bot.name)).toEqual(["개발 봇", "검토 봇"]);
  // 여럿에게 보낸 뒤에는 대기 중인 봇들에게 열린다.
  await expect(app.locator(".msgr-to")).toContainText("대기 봇 3명");
  await shot(page, "messenger-05-talk");

  // 안건 종료: 결과를 남기면 대화에 남는다. 방은 그대로다.
  await app.getByRole("button", { name: "주제 종료" }).click();
  const closing = page.locator('.msgr-dialog[data-state="open"]');
  await expect(closing).toContainText("「#1 결제 흐름을 정리해 줘」을 끝냅니다");
  await closing.getByLabel(/결과/).fill("카드 결제부터 구현한다");
  await shot(page, "messenger-06-close");
  await closing.getByRole("button", { name: "주제 종료" }).click();
  await expect(closing).toHaveCount(0);
  await expect(app.locator(".msgr-agenda")).toContainText("열린 주제가 없습니다");
  const closed = app.locator('.msgr-notice[data-kind="agenda-closed"]');
  await expect(closed).toContainText("주제 #1 종료");
  await expect(closed.locator(".msgr-notice-result")).toHaveText("카드 결제부터 구현한다");
  expect((await detailOf(room!.id)).agendas).toMatchObject([{ number: 1, state: "done", result: "카드 결제부터 구현한다" }]);

  // 안건 목록에서 지난 안건을 보고 새 안건을 연다.
  await app.getByRole("button", { name: /주제 목록/ }).click();
  const list = page.locator(".msgr-agenda-menu");
  await expect(list.locator("li[data-state='done']")).toContainText("#1 결제 흐름을 정리해 줘");
  await expect(list.locator(".msgr-agenda-result")).toHaveText("카드 결제부터 구현한다");
  await shot(page, "messenger-07-agendas");
  await list.getByRole("button", { name: "새 주제" }).click();
  const adding = page.locator('.msgr-dialog[data-state="open"]');
  await adding.getByLabel("주제").fill("디자인 검토");
  await adding.getByRole("button", { name: "주제 열기" }).click();
  await expect(adding).toHaveCount(0);
  await expect(app.locator(".msgr-agenda")).toContainText("주제 #2");
  await expect(app.locator(".msgr-agenda-title")).toHaveText("디자인 검토");
  await expect(app.locator(".msgr-room .msgr-count")).toHaveText("1");
  await shot(page, "messenger-08-agenda2");
  await app.getByRole("button", { name: /주제 목록/ }).click();
  await list.locator("li[data-state='done']").getByRole("button", { name: "주제만 보기" }).click();
  await expect(app.locator(".msgr-topic-filter")).toContainText("종료된 주제");
  await expect(app.locator(".msgr-agenda-close")).toHaveCount(0);
  await expect(app.locator(".msgr-composer")).toHaveCount(0);
  await expect(closed).toContainText("카드 결제부터 구현한다");
  await app.getByRole("button", { name: "전체 대화 보기" }).click();
  await expect(app.locator(".msgr-agenda-title")).toHaveText("디자인 검토");

  // 방의 실행 채팅은 채팅 앱의 목록에 보이지 않는다.
  expect((await api<{ items: unknown[] }>("/api/v1/chats")).items).toEqual([]);
  expect(errors).toEqual([]);
});

test("작성 도중 매니저가 바뀌면 초안을 보존하고 새 대상을 확인해야 보낸다", async ({ page }) => {
  const lead = await makeBot("기획 봇"), dev = await makeBot("개발 봇");
  const room = await makeRoom(page, "인계", null, lead, [dev]);
  const { app, input, send } = await open(page);
  await app.locator(`.msgr-room[data-room="${room.id}"]`).click();
  await input.fill("매니저, 범위를 검토해 주세요");
  await expect(send).toBeEnabled();
  await api(`/api/v1/chats/rooms/${room.id}`, { hostBotId: dev.id, bots: [lead.id, dev.id] });
  await expect(app.locator(".msgr-to")).toContainText("개발 봇");
  await expect(send).toBeDisabled();
  await expect(input).toHaveText("매니저, 범위를 검토해 주세요");
  await input.fill("매니저, 범위를 다시 검토해 주세요");
  await expect(send).toBeDisabled();
  await app.getByRole("button", { name: "현재 대상으로 변경" }).click();
  await send.click();
  await expect(app.locator('.chat-msg[data-role="user"]')).toHaveCount(1);
  const result = await settled(page, room.id);
  expect(result.messages.find((m) => m.role === "user")?.to).toMatchObject([{ name: "개발 봇" }]);
});

test("방을 왕복해도 초안의 주제와 수신자가 유지되고, 다섯 봇을 지목하면 전송하지 않는다", async ({ page }) => {
  const host = await makeBot("매니저"), dev = await makeBot("개발");
  const crew = [dev, await makeBot("검토"), await makeBot("분석"), await makeBot("기획")];
  const room = await makeRoom(page, "기존 방", null, host, crew);
  const other = await makeRoom(page, "다른 방", null, host, []);
  const { app, input, send } = await open(page);
  const pick = (id: string) => app.locator(`.msgr-room[data-room="${id}"]`).click();
  await pick(room.id);
  for (const name of ["첫 주제", "둘째 주제"]) {
    await app.getByRole("button", { name: /주제 목록/ }).click();
    await page.locator(".msgr-agenda-menu").getByRole("button", { name: "새 주제" }).click();
    const dialog = page.locator('.msgr-dialog[data-state="open"]');
    await dialog.getByLabel("주제").fill(name);
    await dialog.getByRole("button", { name: "주제 열기" }).click();
    await expect(dialog).toHaveCount(0);
  }
  await app.getByRole("button", { name: /주제 목록/ }).click();
  await page.getByRole("button", { name: "이 주제에 잇기" }).click();
  await app.locator(".msgr-to").click();
  await page.locator(".chat-bot-menu").getByRole("checkbox", { name: /개발/ }).click();
  await page.keyboard.press("Escape");
  await input.fill("첫 지시");
  await pick(other.id);
  await expect(input).toHaveText("");
  await pick(room.id);
  await expect(input).toHaveText("첫 지시");
  await expect(app.locator(".msgr-to")).toContainText("개발");
  await expect(app.locator(".msgr-agenda-title")).toHaveText("첫 주제");
  await send.click();
  await expect(app.locator('.chat-msg[data-role="user"]')).toHaveCount(1);
  const data = await settled(page, room.id);
  expect(data.messages.find((message) => message.role === "user")).toMatchObject({ agendaId: data.agendas[0]!.id, to: [{ name: "개발" }] });
  await app.getByRole("button", { name: /주제 목록/ }).click();
  await page.locator(".msgr-agenda-list li", { hasText: "둘째 주제" }).getByRole("button").click();
  await expect(app.locator(".msgr-agenda-title")).toHaveText("둘째 주제");
  await expect(app.locator('.chat-msg[data-role="user"]')).toHaveCount(0);
  await app.getByRole("button", { name: "전체 대화 보기" }).click();
  await expect(app.locator('.chat-msg[data-role="user"]')).toHaveCount(1);
  await input.fill("@매니저 @개발 @검토 @분석 @기획 다섯 명");
  await expect(app.getByRole("alert")).toContainText("한 번에 4개");
  await expect(send).toBeDisabled();
});

test("대화방 설정에서 스페이스를 바꾸면 빠지는 봇을 먼저 보이고, 방을 지운다", async ({ page }) => {
  const lead = await makeBot("기획 봇"), dev = await makeBot("개발 봇"), design = await makeBot("디자인 봇");
  const shop = await makeSpace(page, "쇼핑몰", [lead, dev]);
  await makeSpace(page, "디자인", [lead, design]);
  const room = await makeRoom(page, "결제 기능 검토", shop.id, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇"]);
  await pickManager(page);
  await input.fill("PAY 연동을 시작합니다");
  await send.click();
  await expect(replies).toHaveCount(1);
  await settled(page, room.id);

  // 스페이스를 바꾼다: 새 스페이스에 없는 봇이 빠진다고 먼저 알린다.
  await app.getByRole("button", { name: "대화방 설정" }).click();
  const form = page.locator('.msgr-room-dialog[data-state="open"]');
  await expect(form.getByLabel("대화방 이름")).toHaveValue("결제 기능 검토");
  await choose(page, "스페이스", "디자인");
  await expect(form).toContainText("「디자인」에 배치되지 않아 방에서 빠지는 봇: 개발 봇");
  await expect(form).toContainText("다음 말부터 봇마다 새 세션으로 시작합니다");
  await expect(form.getByRole("list", { name: "참여 봇" }).getByRole("checkbox")).toHaveText(["디자인 봇"]);
  await form.getByRole("checkbox", { name: "디자인 봇" }).click();
  await form.getByLabel("대화방 이름").fill("화면 검토");
  await shot(page, "messenger-09-settings");
  await form.getByRole("button", { name: "저장" }).click();
  await expect(form).toHaveCount(0);
  await expect(app.locator(".msgr-head .chat-title")).toHaveText("화면 검토");
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("디자인 · 매니저 기획 봇 · 참여 봇 1");
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "디자인 봇"]);
  await expect(app.locator('.msgr-notice[data-kind="space-changed"]')).toContainText("쇼핑몰 → 디자인");
  await expect(app.locator('.msgr-notice[data-kind="bots-changed"]')).toContainText("들어옴: 디자인 봇 · 나감: 개발 봇");
  // 앞의 대화는 방에 남는다.
  await expect(replies).toHaveCount(1);
  await shot(page, "messenger-10-moved");

  // 방을 지운다. 한 번 묻는다.
  await app.getByRole("button", { name: "대화방 설정" }).click();
  await form.getByRole("button", { name: "대화방 지우기" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("「화면 검토」의 대화와 주제를 Relay에서 지웁니다");
  await ask.getByRole("button", { name: "지우기" }).click();
  await expect(app.locator(".msgr-room")).toHaveCount(0);
  await expect(app.locator(".msgr-main")).toContainText("봇들과 한 방에서 일해 보세요");
  expect(await rooms()).toEqual([]);
  expect(errors).toEqual([]);
});

test("답하는 봇에게 말을 더하고, 오래 걸리는 답을 멈춘다", async ({ page }) => {
  const lead = await makeBot("기획 봇"), dev = await makeBot("개발 봇");
  const room = await makeRoom(page, "빠른 방", null, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("스페이스 미지정");

  // 답하는 중인 매니저에게 보내면 새 차례가 아니라 하던 일에 더해진다.
  await pickManager(page);
  await input.fill("#more 먼저 시작해 줘");
  await send.click();
  await expect(replies.first()).toHaveAttribute("data-state", "working");
  await expect(app.locator(".msgr-member[data-busy]")).toHaveText("기획 봇");
  const thinking = replies.first().locator(".chat-activity-toggle");
  await expect(thinking).toBeEnabled({ timeout: 15_000 });
  await expect(thinking).toHaveText("생각 중...");
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await expect(replies.first().locator(".chat-steps, .chat-pending-note")).toHaveCount(0);
  await shot(page, "messenger-thinking");
  await thinking.click();
  await expect(replies.first().locator(".chat-steps")).toContainText("살펴보겠습니다.");
  await expect(replies.first().locator(".chat-tool-group")).toBeVisible();
  await thinking.click();
  await input.fill("이것도 같이 봐 줘");
  await app.getByRole("button", { name: "말 더하기" }).click();
  await expect(app.locator('.chat-msg[data-role="user"]').nth(1).locator(".msgr-sent-to")).toHaveText("하던 일에 더함 · 기획 봇에게");
  const steered = await settled(page, room.id);
  expect(steered.messages.filter((message) => message.role === "bot")).toHaveLength(1);
  expect(steered.messages.filter((message) => message.role === "user").map((message) => Boolean(message.steered))).toEqual([false, true]);
  await expect(replies.first().locator(".chat-reply")).toContainText("이것도 같이 봐 줘");
  await expect(app.locator(".msgr-stage .chat-msg")).toHaveCount(4);
  expect(await app.locator(".msgr-stage .chat-msg").evaluateAll((items) => items.map((item) => item.getAttribute("data-role"))))
    .toEqual(["user", "progress", "user", "assistant"]);
  await expect(app.locator(".msgr-stage .chat-steps")).toHaveCount(0);
  await shot(page, "messenger-steer-order");

  // 오래 걸리는 답은 그 답의 「멈추기」로 멈춘다. 다른 봇은 그대로다.
  await input.fill("@개발 봇 #slow 오래 걸리는 일");
  await send.click();
  const slow = replies.nth(1);
  await expect(slow).toHaveAttribute("data-state", "working");
  await shot(page, "messenger-11-working");
  await slow.getByRole("button", { name: "멈추기" }).click();
  await expect(slow).toHaveAttribute("data-state", "failed");
  await expect(slow.locator(".chat-error")).toBeVisible();
  expect((await settled(page, room.id)).room.state).toBe("idle");
  await shot(page, "messenger-12-stopped");
  expect(errors).toEqual([]);
});

test("봇이 relay room으로 방을 보고, 주제에 자료를 잇고, 주제를 닫으면 방에 그대로 보인다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다");
  const room = await makeRoom(page, "결제 기능 검토", null, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await pickManager(page);
  await input.fill("결제 흐름을 정리해 줘");
  await send.click();
  await expect(replies).toHaveCount(1);
  const said = await settled(page, room.id);
  const reply = said.messages.find((message) => message.role === "bot")!;
  const inside = { botId: reply.botId!, chatId: reply.chatId! };
  expect(inside.botId).toBe(lead.id);

  // 차례 밖에서는 쓰지 못한다.
  const outside = roomCli([]);
  expect(outside.status).toBe(2);
  expect(outside.data.error).toMatchObject({ code: "FORBIDDEN" });

  // 방과 안건을 본다.
  const shown = roomCli([], inside);
  expect(shown.status).toBe(0);
  expect(shown.data.room).toMatchObject({ name: "결제 기능 검토", host: "기획 봇", space: null });
  expect(shown.data.room.bots).toEqual([{ name: "기획 봇", description: "일을 나누고 조율한다", host: true, self: true }, { name: "개발 봇", description: "구현을 맡는다", host: false, self: false }]);
  expect(shown.data.agenda).toMatchObject({ number: 1, title: "결제 흐름을 정리해 줘", state: "open" });
  const history = roomCli(["history", "--limit", "5"], inside);
  expect(history.data.messages.map((item: { from: string }) => item.from)).toEqual(["사용자", "기획 봇"]);

  // 자료를 이으면 안건 띠와 대화에 보인다. 제목은 그 자료에서 읽고, 없는 자료는 잇지 않는다.
  expect(roomCli(["link", "note", "note_pay"], inside).status).toBe(3);
  await api("/api/v1/notes", { upserts: [{ id: "note_pay", kind: "note", parentId: null, title: "결제 흐름 메모", body: "카드부터", position: null, createdAt: Date.now(), updatedAt: Date.now() }], deletes: [] });
  expect(roomCli(["link", "note", "note_pay"], inside).status).toBe(0);
  await expect(app.locator(".msgr-agenda .msgr-link")).toHaveText("결제 흐름 메모기획 봇");
  await expect(app.locator('.msgr-notice[data-kind="linked"]')).toContainText("결제 흐름 메모");
  await shot(page, "messenger-13-linked");

  // 봇이 안건을 닫는다. 다시 닫을 것은 없다.
  expect(roomCli(["agenda", "done", "--result", "카드 결제부터 구현합니다."], inside).status).toBe(0);
  const closed = app.locator('.msgr-notice[data-kind="agenda-closed"]');
  await expect(closed).toContainText("기획 봇이 끝냄");
  await expect(closed.locator(".msgr-notice-result")).toHaveText("카드 결제부터 구현합니다.");
  await expect(app.locator(".msgr-agenda")).toContainText("열린 주제가 없습니다");
  const again = roomCli(["agenda", "done"], inside);
  expect(again.status).not.toBe(0);
  expect((await detailOf(room.id)).agendas).toMatchObject([{ number: 1, state: "done", result: "카드 결제부터 구현합니다." }]);
  expect(errors).toEqual([]);
});

test("공통 지침과 결정사항을 적고 고치고 되돌리고, 스페이스를 바꾸면 넘긴 것만 봇이 본다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다");
  const before = await makeSpace(page, "결제 저장소", [lead, dev]), next = await makeSpace(page, "정산 저장소", [lead, dev]);
  const room = await makeRoom(page, "결제 기능 검토", before.id, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  const dialog = page.locator(".msgr-rules"), guide = dialog.locator('[data-kind="guide"]'), decision = dialog.locator('[data-kind="decision"]');
  await app.getByRole("button", { name: "공통 지침·결정사항" }).click();
  await expect(dialog).toContainText("아직 공통 지침이 없습니다");
  await shot(page, "messenger-rules-empty");
  await guide.getByRole("button", { name: "공통 지침 적기" }).click();
  await guide.getByLabel("새 공통 지침").fill("답은 한국어로 하고, 화면을 바꾸면 스크린샷으로 확인합니다");
  await shot(page, "messenger-rules-form");
  await guide.getByRole("button", { name: "저장" }).click();
  await expect(guide.locator(".msgr-rule-text")).toHaveText("답은 한국어로 하고, 화면을 바꾸면 스크린샷으로 확인합니다");
  // 고치면 앞의 글이 남고, 그 글로 되돌린다.
  await guide.getByRole("button", { name: "고치기" }).click();
  await guide.getByLabel("#1 고치기").fill("답은 영어로 합니다");
  await guide.getByLabel("#1 고치기").press("Control+Enter");
  await expect(guide.locator(".msgr-rule-text")).toHaveText("답은 영어로 합니다");
  await guide.getByRole("button", { name: /지난 글/ }).click();
  await shot(page, "messenger-rules-history");
  await guide.getByRole("button", { name: "이 글로 되돌리기" }).click();
  await expect(guide.locator(".msgr-rule-text")).toHaveText("답은 한국어로 하고, 화면을 바꾸면 스크린샷으로 확인합니다");
  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(app.locator('.msgr-notice[data-kind="rule"]').first()).toContainText("공통 지침 추가");

  // 봇은 다음 차례의 말 앞에서 받고, 제 차례에서 결정사항을 남긴다.
  await pickManager(page);
  await input.fill("결제 흐름을 정리해 줘");
  await send.click();
  await expect(replies).toHaveCount(1);
  const reply = (await settled(page, room.id)).messages.find((message) => message.role === "bot")!;
  expect(reply.text).toContain("답은 한국어로 하고");
  expect(roomCli(["decide", "결제 재시도는 세 번까지만 합니다"], { botId: lead.id, chatId: reply.chatId! }).status).toBe(0);
  await app.getByRole("button", { name: "공통 지침·결정사항 2개" }).click();
  await expect(decision.locator(".msgr-rule")).toContainText("기획 봇");
  await shot(page, "messenger-rules-list");
  await dialog.getByRole("button", { name: "닫기" }).click();

  // 스페이스를 바꾸면 봇에게 건네지 않고 앞 스페이스의 글로 남는다. 고른 것만 넘긴다.
  await api(`/api/v1/chats/rooms/${room.id}`, { spaceId: next.id, hostBotId: lead.id, bots: [lead.id, dev.id] });
  await app.getByRole("button", { name: /앞 스페이스에서 적은 글 2개/ }).click();
  const held = dialog.locator('[data-kind="held"]');
  await expect(held.locator(".msgr-rule")).toHaveCount(2);
  await shot(page, "messenger-rules-held");
  await held.locator(".msgr-rule", { hasText: "한국어" }).getByRole("button", { name: "이 스페이스에서도 쓰기" }).click();
  await expect(guide.locator(".msgr-rule")).toHaveCount(1);
  await held.getByRole("button", { name: "빼기" }).click();
  await page.locator(".confirm-dialog").getByRole("button", { name: "빼기" }).click();
  await expect(held).toHaveCount(0);
  await dialog.getByRole("button", { name: "닫기" }).click();
  await pickManager(page);
  await input.fill("이어서 해 줘");
  await send.click();
  await expect(replies).toHaveCount(2);
  const after = (await settled(page, room.id)).messages.findLast((message) => message.role === "bot")!;
  expect(after.text).toContain("답은 한국어로 하고"); expect(after.text).not.toContain("재시도는 세 번까지만");
  await shot(page, "messenger-rules-notices");

  // 봇이 이 방에서 쓰는 기억의 자리는 Bots의 기억 탭에서 스페이스마다 따로 보인다.
  const scopes = (await api(`/api/v1/bots/native/${lead.id}/memory/scopes`)).scopes as Array<{ id: string; kind: string; detail: string }>;
  expect(scopes.filter((item) => item.kind === "room").map((item) => item.detail).sort()).toEqual(["결제 저장소", "정산 저장소"]);
  const old = scopes.find((item) => item.detail === "결제 저장소")!;
  await api(`/api/v1/bots/native/${lead.id}/memory`, { name: "결제.md", text: "카드 결제가 먼저다", scope: old.id });
  await page.locator('.dock-item[aria-label="Bots"]').click();
  const bots = page.locator('.window[data-window="bots"]'), pane = bots.locator(".botset-pane");
  await bots.getByRole("button", { name: "기획 봇 설정" }).click();
  await pane.getByRole("tab", { name: "기억" }).click();
  await pane.getByRole("combobox", { name: "기억의 범위" }).click();
  await shot(page, "bots-memory-scopes");
  await page.getByRole("option", { name: /결제 저장소/ }).click();
  await expect(pane.getByLabel("결제.md 내용")).toHaveValue("카드 결제가 먼저다");
  await pane.getByRole("button", { name: "결제.md 다른 범위로 넘기기" }).click();
  await pane.getByRole("combobox", { name: "넘길 범위" }).click();
  await page.getByRole("option", { name: /정산 저장소/ }).click();
  await shot(page, "bots-memory-move");
  await pane.getByRole("button", { name: "넘기기", exact: true }).click();
  await expect(pane.locator(".botset-memory-moved")).toContainText("정산 저장소");
  await shot(page, "bots-memory-moved");
  await pane.getByRole("combobox", { name: "기억의 범위" }).click();
  await page.getByRole("option", { name: /정산 저장소/ }).click();
  await expect(pane.getByLabel("결제.md 내용")).toHaveValue("카드 결제가 먼저다");
  expect(errors).toEqual([]);
});

test("매니저가 일을 맡기고 봇이 검토를 요청하면 누가 누구에게 시켰는지 방에 보이고, 매니저가 봇을 들인다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다"), review = await makeBot("검토 봇", "읽고 따진다");
  await makeBot("디자인 봇", "화면을 그린다");
  const room = await makeRoom(page, "결제 기능 검토", null, lead, [dev, review]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await pickManager(page);
  await input.fill("결제 실패를 고쳐 줘");
  await send.click();
  await expect(replies).toHaveCount(1);
  const first = (await settled(page, room.id)).messages.find((message) => message.role === "bot")!;
  const host = { botId: lead.id, chatId: first.chatId! };

  // 매니저가 일을 맡긴다. 맡은 봇이 방의 차례로 받고, 끝나면 결과가 매니저에게 새 차례로 돌아온다.
  const assigned = roomCli(["assign", "개발 봇", "결제", "재시도", "로직을", "고쳐", "줘"], host);
  expect(assigned.status, JSON.stringify(assigned.data)).toBe(0);
  expect(assigned.data.call).toMatchObject({ kind: "assign", to: "개발 봇" });
  const task = app.locator('.msgr-call[data-kind="assign"]');
  await expect(task).toContainText("기획 봇");
  await expect(task).toContainText("개발 봇");
  await expect(task.locator(".msgr-tag").first()).toHaveText("일 맡김");
  await expect(task.locator(".msgr-call-text")).toHaveCount(0);
  await task.getByRole("button").click();
  await expect(task.locator(".msgr-call-text")).toHaveText("결제 재시도 로직을 고쳐 줘");
  await expect(app.locator('.msgr-notice[data-kind="report"]')).toContainText("개발 봇의 결과를 기획 봇에게 전달", { timeout: 20_000 });
  await expect(replies).toHaveCount(3, { timeout: 20_000 });
  const reported = await settled(page, room.id);
  expect(reported.messages.filter((message) => message.role !== "notice").map((message) => message.role === "call" ? `${message.call!.kind}:${message.call!.state}` : message.role === "bot" ? message.botName : "user"))
    .toEqual(["user", "기획 봇", "assign:done", "개발 봇", "report:done", "기획 봇"]);
  // 매니저는 돌아온 결과를 읽고 답한다.
  expect(reported.messages.at(-1)!.text).toContain("맡은 일을 끝냈습니다");
  const agents = page.getByRole("dialog", { name: /서브에이전트/ });
  await app.locator('.msgr-composer input[type="file"]').setInputFiles({ name: "검토.txt", mimeType: "text/plain", buffer: Buffer.from("재시도") });
  await expect(app.locator(".chat-composer-top .chat-chip")).toHaveText("검토.txt");
  await expect(app.locator(".chat-composer-top ~ .subagent-slot + .chat-input")).toBeVisible();
  await app.locator(".subagent-bar").click();
  await expect(agents.locator('.subagent-message[data-kind="request"]')).toContainText("결제 재시도 로직을 고쳐 줘");
  await expect(agents.locator('.subagent-message[data-kind="note"]').last()).toContainText(reported.messages.find(m => m.botId === dev.id && m.role === "bot")!.text);
  await shot(agents, "subagent-messenger");
  await page.keyboard.press("Escape");
  await expect(agents).toHaveCount(0);
  await app.getByRole("button", { name: "검토.txt 빼기" }).click();

  // 참여 봇은 일을 맡기지 못하고, 묻거나 검토를 요청한다. 답은 기다렸다가 그 자리에서 받는다.
  const work = reported.messages.find((message) => message.role === "bot" && message.botId === dev.id)!;
  const member = { botId: dev.id, chatId: work.chatId! };
  const refused = roomCli(["assign", "검토 봇", "이것도 해 줘"], member);
  expect(refused.status).not.toBe(0);
  expect(refused.data.error).toMatchObject({ code: "FORBIDDEN" });
  const asked = roomCli(["ask", "검토 봇", "이 변경을 검토해 줘"], member);
  expect(asked.status, JSON.stringify(asked.data)).toBe(0);
  expect(asked.data.call).toMatchObject({ kind: "ask", state: "done", to: "검토 봇" });
  expect(asked.data.call.reply).toContain("이 변경을 검토해 줘");
  const question = app.locator('.msgr-call[data-kind="ask"]');
  await expect(question.locator(".msgr-tag").first()).toHaveText("질문·검토 요청");
  await expect(question.getByRole("button")).toHaveAttribute("aria-expanded", "false");
  await expect(question.locator(".msgr-call-text")).toHaveCount(0);
  await question.getByRole("button").click();
  await expect(question.locator(".msgr-call-text")).toHaveText("이 변경을 검토해 줘");
  await question.locator(".subagent-history").click();
  await expect(agents).toContainText(asked.data.call.reply);
  await expect(agents.locator(".subagent-meta")).toContainText("검토 봇");
  await agents.getByRole("button", { name: "작업 기록 닫기" }).click();
  await expect(agents).toHaveCount(0);
  await question.locator(".msgr-call-head").click();
  await expect(question.locator(".msgr-call-text")).toHaveCount(0);
  await expect(replies).toHaveCount(4);
  // 기다려 받은 답은 새 차례를 만들지 않는다.
  const after = await settled(page, room.id);
  expect(after.messages.filter((message) => message.role === "call").map((message) => message.call!.kind)).toEqual(["assign", "report", "ask"]);
  expect(after.messages.filter((message) => message.role === "bot")).toHaveLength(4);
  await shot(page, "messenger-14-calls");
  await task.scrollIntoViewIfNeeded();
  await shot(page, "messenger-14a-assign");
  await question.scrollIntoViewIfNeeded();
  await shot(page, "messenger-14b-ask");

  // 매니저가 이미 있는 봇을 방에 들인다. 없는 봇을 만들지는 못한다.
  expect(roomCli(["invite", "없는 봇"], host).status).not.toBe(0);
  expect(roomCli(["invite", "디자인 봇"], member).data.error).toMatchObject({ code: "FORBIDDEN" });
  expect(roomCli(["invite", "디자인 봇"], host).status).toBe(0);
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇", "검토 봇", "디자인 봇"]);
  await expect(app.locator('.msgr-notice[data-kind="bots-changed"]')).toContainText("기획 봇이 들임");
  expect(errors).toEqual([]);
});

test("허락을 기다리는 봇은 확인 필요로 보이고, 대화방 예약은 방의 차례로 돌며 스페이스가 바뀌면 다시 확인한다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다", { ask: true }), dev = await makeBot("개발 봇", "구현을 맡는다");
  const room = await makeRoom(page, "운영 점검", null, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);

  // 허락을 기다리는 동안 방 목록과 봇 표식에 보인다. 허락하면 걷힌다.
  await pickManager(page);
  await input.fill("원격에 올려 줘 #ask");
  await send.click();
  const card = app.locator(".chat-ask");
  await expect(card).toContainText("허락이 필요합니다", { timeout: 20_000 });
  await expect(app.locator(".msgr-member[data-asking]")).toHaveText("기획 봇");
  await expect(app.locator(`.msgr-room[data-room="${room.id}"] .chat-bot-tag`)).toHaveText("확인 필요");
  await shot(page, "messenger-15-asking");
  await card.getByRole("button", { name: "허락", exact: true }).click();
  await expect(card).toHaveCount(0);
  expect((await settled(page, room.id)).room.asking).toBeUndefined();
  await expect(app.locator(".msgr-member[data-asking]")).toHaveCount(0);

  // 대화방 예약을 만든다: 받는 봇은 매니저가 기본이다.
  await app.locator(".msgr-head").getByRole("button", { name: "대화방 예약" }).click();
  const plans = page.locator(".msgr-schedules");
  await expect(plans).toContainText("아직 예약이 없습니다");
  await plans.getByRole("button", { name: "새 예약" }).click();
  await expect(plans.getByRole("combobox", { name: "받는 봇" })).toContainText("매니저 (기획 봇)");
  await plans.getByLabel("시킬 말").fill("밤사이 실패한 결제를 정리해 줘");
  await plans.getByLabel("이름").fill("아침 점검");
  await shot(page, "messenger-16-schedule-form");
  await plans.getByRole("button", { name: "예약 만들기" }).click();
  const plan = plans.locator(".botset-schedule");
  await expect(plan).toContainText("아침 점검");
  await expect(plan).toContainText("매니저 기획 봇에게");
  await shot(page, "messenger-17-schedules");

  // 지금 돌리면 방에 예약이 시킨 말과 매니저의 답이 남고, 안건이 예약의 이름으로 열린다.
  const before = await replies.count();
  await plan.getByRole("button", { name: "지금 실행" }).click();
  await page.keyboard.press("Escape");
  await expect(plans).toHaveCount(0);
  const ordered = app.locator('.msgr-call[data-kind="schedule"]');
  await expect(ordered).toContainText("예약 「아침 점검」", { timeout: 20_000 });
  await ordered.getByRole("button").click();
  await expect(ordered.locator(".msgr-call-text")).toHaveText("밤사이 실패한 결제를 정리해 줘");
  await expect(replies).toHaveCount(before + 1, { timeout: 20_000 });
  const ran = await settled(page, room.id);
  expect(ran.agendas.at(-1)).toMatchObject({ state: "open" });
  await expect(app.locator(".msgr-head").getByRole("button", { name: /^대화방 예약/ })).toHaveAttribute("data-count", "1");
  await shot(page, "messenger-18-scheduled");

  // 방의 스페이스를 바꾸면 예약은 새 위치를 확인하기 전에는 돌지 않는다.
  const work = path.join(env.dir, "ops");
  mkdirSync(work, { recursive: true });
  const space = await makeSpace(page, "운영", [lead, dev], work);
  await api(`/api/v1/chats/rooms/${room.id}`, { spaceId: space.id });
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("운영");
  await expect(app.locator(".msgr-head").getByRole("button", { name: /^대화방 예약/ })).toHaveAttribute("data-warn", "true");
  await app.locator(".msgr-head").getByRole("button", { name: /^대화방 예약/ }).click();
  await expect(plan.locator(".msgr-schedule-moved")).toContainText("확인하기 전에는 돌지 않습니다");
  await expect(plan.getByRole("button", { name: "지금 실행" })).toBeDisabled();
  await shot(page, "messenger-19-schedule-moved");
  await plan.getByRole("button", { name: "지금 위치로 확인" }).click();
  await expect(plan.locator(".msgr-schedule-moved")).toHaveCount(0);
  await expect(plan.getByRole("button", { name: "지금 실행" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(app.locator(".msgr-head").getByRole("button", { name: /^대화방 예약/ })).not.toHaveAttribute("data-warn", "true");
  expect(errors).toEqual([]);
});

test("일이 생기면 도는 예약: 주제가 끝나면 방의 매니저가, Task가 검토 칸에 오면 봇이 스스로 시작한다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다");
  const room = await makeRoom(page, "출시 준비", null, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app } = await open(page);

  // 대화방 예약: 안건은 이 방의 것이 먼저 골라져 있다. 하나도 고르지 않으면 만들 수 없다.
  await app.locator(".msgr-head").getByRole("button", { name: "대화방 예약" }).click();
  const plans = page.locator(".msgr-schedules");
  await plans.getByRole("button", { name: "새 예약" }).click();
  await plans.getByLabel("시킬 말").fill("끝난 주제를 회의록으로 정리해 줘");
  await plans.getByLabel("이름").fill("회의록");
  await plans.getByRole("radio", { name: "일이 생기면" }).click();
  const when = plans.locator(".botset-when"), make = plans.getByRole("button", { name: "예약 만들기" });
  await expect(when.getByRole("button", { name: "검토" })).toHaveAttribute("aria-pressed", "true");
  await when.getByRole("button", { name: "검토" }).click();
  await expect(when.locator(".botset-when-next")).toHaveText("칸을 하나 이상 골라 주세요."); await expect(make).toBeDisabled();
  await when.getByRole("combobox", { name: "어떤 일" }).click();
  await page.getByRole("option", { name: "주제가 열리거나 끝나면" }).click();
  await expect(when.getByRole("combobox", { name: "대화방" })).toContainText("출시 준비");
  await expect(when.locator(".botset-when-next")).toContainText("대화방 「출시 준비」의 주제가 끝나면");
  await shot(page, "messenger-events-01-form");
  await make.click();
  const plan = plans.locator(".botset-schedule");
  await expect(plan).toContainText("주제가 끝나면"); await expect(plan).toContainText("기다리는 중");
  await shot(page, "messenger-events-02-list");
  await page.keyboard.press("Escape");

  // 안건을 끝내면 아무것도 누르지 않아도 매니저가 일어난 일과 함께 시킨 말을 받는다.
  const { agendas } = await api<RoomDetail>(`/api/v1/chats/rooms/${room.id}/agendas`, { title: "출시 범위" });
  await api(`/api/v1/chats/rooms/${room.id}/agendas/${agendas.at(-1)!.id}/close`, { result: "로그인만 낸다" });
  const ordered = app.locator('.msgr-call[data-kind="schedule"]');
  await expect(ordered).toContainText("예약 「회의록」", { timeout: 40_000 });
  await ordered.getByRole("button").click();
  await expect(ordered.locator(".msgr-call-text")).toContainText("주제 #1 「출시 범위」: 끝났습니다");
  await settled(page, room.id);
  await shot(page, "messenger-events-03-ran");

  // 봇 설정의 예약: Task가 칸에 오면.
  await page.locator('.dock-item[aria-label="Bots"]').click();
  const pane = page.locator('.window[data-window="bots"] .botset-pane');
  await page.getByRole("button", { name: "개발 봇 설정" }).click();
  await pane.getByRole("tab", { name: "예약" }).click();
  await pane.getByRole("button", { name: "새 예약" }).click();
  await pane.getByLabel("시킬 말").fill("변경을 검토하고 결과를 적어 줘");
  await pane.getByRole("radio", { name: "일이 생기면" }).click();
  await pane.locator(".botset-when").getByRole("button", { name: "완료" }).click();
  await expect(pane.locator(".botset-when-next")).toContainText("Task가 검토·완료 칸으로 오면");
  await shot(page, "messenger-events-04-bot-form");
  await pane.locator(".botset-when").getByRole("combobox", { name: "어떤 일" }).click();
  await page.getByRole("option", { name: "일정이 다가오면" }).click();
  await expect(pane.locator(".botset-when-next")).toContainText("일정 10분 전");
  await shot(page, "messenger-events-05-calendar");
  await pane.getByRole("button", { name: "예약 만들기" }).click();
  await expect(pane.locator(".botset-schedule")).toContainText("기다리는 중");
  // 다시 열면 고른 것이 그대로다.
  await pane.locator(".botset-schedule").getByRole("button", { name: "고치기" }).click();
  await expect(pane.getByRole("radio", { name: "일이 생기면" })).toHaveAttribute("aria-checked", "true");
  await expect(pane.getByRole("combobox", { name: "얼마 전에" })).toContainText("10분 전");
  expect(errors).toEqual([]);
});

test("Task·메모·일정에서 관련 주제와 담당 봇을 보고, 주제에 잇고 담당을 바꾸고 푼다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다");
  const now = Date.now(), day = new Date(now - new Date(now).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  await api("/api/v1/tasks", { upserts: ["결제 재시도 넣기", "실패 기록 남기기"].map((title, index) => ({ id: `task-pay-${index}`, title, memo: "", status: "doing", project: "shop", provider: null, notes: [], createdAt: now - index, updatedAt: now, completedAt: null, board: true, order: index })), deletes: [] });
  await api("/api/v1/notes", { upserts: [{ id: "note_pay", kind: "note", parentId: null, title: "결제 설계", body: "카드부터", position: null, createdAt: now, updatedAt: now }], deletes: [] });
  await api("/api/v1/events", { upserts: [{ id: "event-pay", title: "결제 점검 회의", allDay: true, start: day, end: day, memo: "", color: "blue", attachments: [], createdAt: now, updatedAt: now }], deletes: [] });
  const room = await makeRoom(page, "결제 기능 검토", null, lead, [dev]), launch = await makeRoom(page, "출시 준비", null, lead, []);
  const fix = (await api<RoomDetail>(`/api/v1/chats/rooms/${room.id}/agendas`, { title: "결제 실패 고치기" })).agendas.at(-1)!;
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);

  // 봇이 자기 차례에서 Task 둘을 한 안건에 잇는다. 하나는 개발 봇이, 하나는 이은 매니저가 맡는다.
  await pickManager(page);
  await input.fill("할 일을 나눠 줘"); await send.click();
  await expect(replies).toHaveCount(1);
  const reply = (await settled(page, room.id)).messages.find((message) => message.role === "bot")!, inside = { botId: reply.botId!, chatId: reply.chatId! };
  expect(roomCli(["link", "task", "task-pay-0", "--bot", "개발 봇"], inside).data.done).toContain("담당 개발 봇");
  expect(roomCli(["link", "task", "task-pay-1"], inside).data.done).toContain("담당 기획 봇");
  expect(roomCli(["link", "task", "task-pay-1", "--bot", "없는 봇"], inside).status).toBe(3);
  await expect(app.locator(".msgr-agenda .msgr-link")).toHaveText(["결제 재시도 넣기개발 봇", "실패 기록 남기기기획 봇"]);
  await shot(page, "messenger-links-01-room");

  // Task 쪽: 목록에 담당 봇이, 편집기에 관련 안건이 보인다.
  await page.locator('.dock-item[aria-label="Tasks"]').click();
  const tasks = page.locator('.window[data-window="tasks"]');
  await expect(tasks.locator('.tasks-row[data-id="task-pay-0"] .agenda-mark')).toHaveText("개발 봇");
  await tasks.locator('.tasks-row[data-id="task-pay-0"]').click();
  const field = tasks.locator(".agenda-links"), rows = field.locator(".agenda-link");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`#${fix.number} 결제 실패 고치기`);
  await expect(field.getByRole("combobox", { name: /담당 봇/ })).toContainText("개발 봇");

  // 같은 Task를 다른 방의 새 안건에도 잇는다.
  await field.getByRole("button", { name: "주제에 잇기" }).click();
  const picker = page.locator('.planner-picker[data-state="open"]');
  await expect(picker.getByRole("option")).toHaveCount(2);
  await shot(page, "messenger-links-02-rooms");
  await picker.getByRole("option", { name: /출시 준비/ }).click();
  await picker.getByRole("combobox", { name: "담당 봇" }).click();
  await page.getByRole("option", { name: "기획 봇" }).click();
  await shot(page, "messenger-links-03-agendas");
  await picker.getByRole("option", { name: /새 주제를 열어 잇기/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(tasks.locator('.tasks-row[data-id="task-pay-0"] .agenda-mark')).toHaveText(/외 1$/);
  await shot(page, "messenger-links-04-task");
  expect((await detailOf(launch.id)).agendas).toMatchObject([{ title: "결제 재시도 넣기", links: [{ kind: "task", id: "task-pay-0", bot: { name: "기획 봇" } }] }]);
  const shown = cli(["task", "show", "task-pay-0"]);
  expect(shown.agendas.map((item: { room: { name: string }; link: { bot?: { name: string } } }) => [item.room.name, item.link.bot?.name])).toEqual([["출시 준비", "기획 봇"], ["결제 기능 검토", "개발 봇"]]);

  // 담당을 바꾸고, 한 안건에서 푼다. 다른 안건의 연결은 남는다.
  const here = rows.filter({ hasText: "결제 기능 검토" });
  await here.getByRole("combobox", { name: /담당 봇/ }).click();
  await page.getByRole("option", { name: "없음" }).click();
  await expect.poll(async () => (await detailOf(room.id) as any).agendas[0].links[0]).toEqual({ kind: "task", id: "task-pay-0", title: "결제 재시도 넣기" });
  await here.getByRole("button", { name: /에서 빼기$/ }).click();
  await expect(rows).toHaveCount(1);
  expect((await detailOf(room.id) as any).agendas[0].links.map((link: { id: string }) => link.id)).toEqual(["task-pay-1"]);

  // 업무 보드의 카드, 일정, 메모에서도 같다.
  await page.locator('.dock-item[aria-label="업무"]').click();
  await expect(page.locator('.board-card[data-id="task-pay-1"] .agenda-mark')).toHaveText("기획 봇");
  await shot(page, "messenger-links-05-board");
  await page.locator('.dock-item[aria-label="캘린더"]').click();
  await page.locator('.window[data-window="calendar"]').getByText("결제 점검 회의").first().click();
  const event = page.locator(".cal-dialog");
  await event.getByRole("button", { name: "주제에 잇기" }).click();
  await picker.getByRole("option", { name: /결제 기능 검토/ }).click();
  await picker.getByRole("option", { name: /결제 실패 고치기/ }).click();
  await expect(event.locator(".agenda-link")).toContainText("결제 실패 고치기");
  await shot(page, "messenger-links-06-event");
  await event.getByRole("button", { name: "닫기" }).first().click();
  await page.locator('.dock-item[aria-label="메모"]').click();
  const notes = page.locator('.window[data-window="notes"]');
  await notes.getByText("결제 설계").first().click();
  await notes.getByRole("button", { name: "관련 주제 0개" }).click();
  const dialog = page.locator('.agenda-dialog[data-state="open"]');
  await dialog.getByRole("button", { name: "주제에 잇기" }).click();
  await page.locator(".planner-picker:not(.agenda-dialog)").getByRole("option", { name: /결제 기능 검토/ }).click();
  await page.locator(".planner-picker:not(.agenda-dialog)").getByRole("option", { name: /결제 실패 고치기/ }).click();
  await expect(dialog.locator(".agenda-link")).toContainText("결제 실패 고치기");
  await shot(page, "messenger-links-07-note");
  // 줄을 누르면 그 대화방이 열리고, 안건에 이은 것이 모두 보인다.
  await dialog.locator(".agenda-link-open").click();
  await expect(app.locator(".msgr-agenda .msgr-link")).toHaveText(["실패 기록 남기기기획 봇", "결제 점검 회의", "결제 설계"]);
  await expect(app.locator('.msgr-notice[data-kind="unlinked"]')).toContainText("결제 재시도 넣기");
  await shot(page, "messenger-links-08-room");
  expect(errors).toEqual([]);
});
