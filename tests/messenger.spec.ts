import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api, shot, useFakeAgents } from "./chat-helpers";
import { binary, env, ready, spawnEnv } from "./web-helpers";

// Messenger: 방장과 참여 봇이 한 방에서 안건을 처리한다. 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다.
useFakeAgents();

type Bot = { id: string; name: string };
type RoomView = { id: string; name: string; state: string; hostBotId: string | null; space: { id: string; name: string } | null; bots: Array<{ botId: string; name: string; host: boolean }>; openAgendas: number };
type RoomDetail = { room: RoomView; agendas: Array<{ id: string; number: number; title: string; state: string; result: string | null }>; messages: Array<{ role: string; text: string; botId?: string; chatId?: string; botName?: string; state?: string; steered?: boolean; to?: Array<{ name: string }>; notice?: { kind: string } }> };
const rooms = async () => (await api<{ items: RoomView[] }>("/api/v1/chats/rooms")).items;
const detailOf = (id: string) => api<RoomDetail>(`/api/v1/chats/rooms/${id}`);
/** 봇이 제 차례 안에서 부르는 `relay room`. 차례를 띄울 때 Relay가 넣는 환경 변수를 그대로 준다. */
function roomCli(args: string[], inside?: { botId: string; chatId: string }) {
  const result = spawnSync(binary, ["room", ...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 20_000,
    env: { ...spawnEnv, ...(inside ? { RELAY_BOT_ID: inside.botId, RELAY_CHAT_ID: inside.chatId, RELAY_RUN_ID: "run-test" } : {}) } });
  return { status: result.status, data: JSON.parse(result.stdout || result.stderr) };
}
const makeBot = async (name: string, description = ""): Promise<Bot> => (await api("/api/v1/bots/native", { name, description, level: "work", projectPaths: [env.dir] })).bot;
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
    if (detail.room.state !== "working") return detail;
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

test("스페이스를 고른 대화방을 만들어 방장이 받고, 봇을 지목하고, 안건을 끝내고 새로 연다", async ({ page }) => {
  const work = path.join(env.dir, "checkout");
  mkdirSync(work, { recursive: true });
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다"), review = await makeBot("검토 봇", "읽고 따진다");
  await makeBot("디자인 봇", "화면을 그린다");
  await makeSpace(page, "쇼핑몰", [lead, dev, review], work);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-main")).toContainText("봇들과 한 방에서 일해 보세요");
  await shot(page, "messenger-01-empty");

  // 새 대화방: 이름, 스페이스, 방장, 참여 봇. 스페이스를 고르면 그 스페이스에 배치된 봇만 고를 수 있다.
  await app.locator(".chat-sidebar-tools").getByRole("button", { name: "새 대화방" }).click();
  const form = page.locator('.msgr-room-dialog[data-state="open"]');
  await expect(form.getByRole("button", { name: "대화방 만들기" })).toBeDisabled();
  await form.getByLabel("대화방 이름").fill("결제 기능 검토");
  await expect(form).toContainText("스페이스를 지정하지 않으면 봇마다 제 기본 작업 환경에서 일합니다");
  await choose(page, "스페이스", "쇼핑몰");
  await expect(form.locator(".msgr-workdir")).toContainText("쇼핑몰 / checkout");
  await choose(page, "방장", /기획 봇/);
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

  // 방의 머리와 띠: 스페이스 이름, 방장, 참여 봇.
  await expect(app.locator(".msgr-room")).toContainText("결제 기능 검토");
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("쇼핑몰 / checkout · 방장 기획 봇 · 참여 봇 2");
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇", "검토 봇"]);
  await expect(app.locator(".msgr-member[data-host]")).toHaveText("기획 봇");
  await expect(app.locator(".msgr-agenda")).toContainText("열린 안건이 없습니다");
  await expect(app.locator(".msgr-welcome")).toContainText("말을 보내면 방장 기획 봇이 받습니다");
  await shot(page, "messenger-03-room");

  // 지목이 없으면 방장이 받는다. 첫 말로 안건이 열린다.
  await expect(app.locator(".msgr-to")).toContainText("방장 · 기획 봇");
  await input.fill("결제 흐름을 정리해 줘");
  await send.click();
  await expect(replies).toHaveCount(1);
  await settled(page, room!.id);
  await expect(replies.first().locator(".chat-msg-name")).toHaveText("기획 봇");
  await expect(replies.first().locator('.msgr-tag[data-kind="host"]')).toHaveText("방장");
  await expect(replies.first()).toContainText("결제 흐름을 정리해 줘");
  await expect(app.locator(".msgr-agenda")).toContainText("안건 #1");
  await expect(app.locator(".msgr-agenda-title")).toHaveText("결제 흐름을 정리해 줘");
  await expect(app.locator('.msgr-notice[data-kind="agenda-opened"]')).toContainText("안건 #1");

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
  // 보낸 뒤에는 고른 것이 풀려 다시 방장이 받는다.
  await expect(app.locator(".msgr-to")).toContainText("방장 · 기획 봇");
  await shot(page, "messenger-05-talk");

  // 안건 종료: 결과를 남기면 대화에 남는다. 방은 그대로다.
  await app.getByRole("button", { name: "안건 종료" }).click();
  const closing = page.locator('.msgr-dialog[data-state="open"]');
  await expect(closing).toContainText("「#1 결제 흐름을 정리해 줘」을 끝냅니다");
  await closing.getByLabel(/결과/).fill("카드 결제부터 구현한다");
  await shot(page, "messenger-06-close");
  await closing.getByRole("button", { name: "안건 종료" }).click();
  await expect(closing).toHaveCount(0);
  await expect(app.locator(".msgr-agenda")).toContainText("열린 안건이 없습니다");
  const closed = app.locator('.msgr-notice[data-kind="agenda-closed"]');
  await expect(closed).toContainText("안건 #1 종료");
  await expect(closed.locator(".msgr-notice-result")).toHaveText("카드 결제부터 구현한다");
  expect((await detailOf(room!.id)).agendas).toMatchObject([{ number: 1, state: "done", result: "카드 결제부터 구현한다" }]);

  // 안건 목록에서 지난 안건을 보고 새 안건을 연다.
  await app.getByRole("button", { name: /안건 목록/ }).click();
  const list = page.locator(".msgr-agenda-menu");
  await expect(list.locator("li[data-state='done']")).toContainText("#1 결제 흐름을 정리해 줘");
  await expect(list.locator(".msgr-agenda-result")).toHaveText("카드 결제부터 구현한다");
  await shot(page, "messenger-07-agendas");
  await list.getByRole("button", { name: "새 안건" }).click();
  const adding = page.locator('.msgr-dialog[data-state="open"]');
  await adding.getByLabel("안건").fill("디자인 검토");
  await adding.getByRole("button", { name: "안건 열기" }).click();
  await expect(adding).toHaveCount(0);
  await expect(app.locator(".msgr-agenda")).toContainText("안건 #2");
  await expect(app.locator(".msgr-agenda-title")).toHaveText("디자인 검토");
  await expect(app.locator(".msgr-room .msgr-count")).toHaveText("1");
  await shot(page, "messenger-08-agenda2");

  // 방의 실행 채팅은 채팅 앱의 목록에 보이지 않는다.
  expect((await api<{ items: unknown[] }>("/api/v1/chats")).items).toEqual([]);
  expect(errors).toEqual([]);
});

test("대화방 설정에서 스페이스를 바꾸면 빠지는 봇을 먼저 보이고, 방을 지운다", async ({ page }) => {
  const lead = await makeBot("기획 봇"), dev = await makeBot("개발 봇"), design = await makeBot("디자인 봇");
  const shop = await makeSpace(page, "쇼핑몰", [lead, dev]);
  await makeSpace(page, "디자인", [lead, design]);
  const room = await makeRoom(page, "결제 기능 검토", shop.id, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
  await expect(app.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇"]);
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
  await expect(app.locator(".msgr-head .chat-subtitle")).toContainText("디자인 · 방장 기획 봇 · 참여 봇 1");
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
  await expect(ask).toContainText("「화면 검토」의 대화와 안건을 Relay에서 지웁니다");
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

  // 답하는 중인 방장에게 보내면 새 차례가 아니라 하던 일에 더해진다.
  await input.fill("#more 먼저 시작해 줘");
  await send.click();
  await expect(replies.first()).toHaveAttribute("data-state", "working");
  await expect(app.locator(".msgr-member[data-busy]")).toHaveText("기획 봇");
  await input.fill("이것도 같이 봐 줘");
  await app.getByRole("button", { name: "말 더하기" }).click();
  await expect(app.locator('.chat-msg[data-role="user"]').nth(1).locator(".msgr-sent-to")).toHaveText("하던 일에 더함 · 기획 봇에게");
  const steered = await settled(page, room.id);
  expect(steered.messages.filter((message) => message.role === "bot")).toHaveLength(1);
  expect(steered.messages.filter((message) => message.role === "user").map((message) => Boolean(message.steered))).toEqual([false, true]);
  await expect(replies.first()).toContainText("이것도 같이 봐 줘");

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

test("봇이 relay room으로 방을 보고, 안건에 자료를 잇고, 안건을 닫으면 방에 그대로 보인다", async ({ page }) => {
  const lead = await makeBot("기획 봇", "일을 나누고 조율한다"), dev = await makeBot("개발 봇", "구현을 맡는다");
  const room = await makeRoom(page, "결제 기능 검토", null, lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  const { errors, app, input, send, replies } = await open(page);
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

  // 자료를 이으면 안건 띠와 대화에 보인다.
  expect(roomCli(["link", "note", "note_pay", "--title", "결제 흐름 메모"], inside).status).toBe(0);
  await expect(app.locator(".msgr-agenda .msgr-link")).toHaveText("결제 흐름 메모");
  await expect(app.locator('.msgr-notice[data-kind="linked"]')).toContainText("결제 흐름 메모");
  await shot(page, "messenger-13-linked");

  // 봇이 안건을 닫는다. 다시 닫을 것은 없다.
  expect(roomCli(["agenda", "done", "--result", "카드 결제부터 구현합니다."], inside).status).toBe(0);
  const closed = app.locator('.msgr-notice[data-kind="agenda-closed"]');
  await expect(closed).toContainText("기획 봇이 끝냄");
  await expect(closed.locator(".msgr-notice-result")).toHaveText("카드 결제부터 구현합니다.");
  await expect(app.locator(".msgr-agenda")).toContainText("열린 안건이 없습니다");
  const again = roomCli(["agenda", "done"], inside);
  expect(again.status).not.toBe(0);
  expect((await detailOf(room.id)).agendas).toMatchObject([{ number: 1, state: "done", result: "카드 결제부터 구현합니다." }]);
  expect(errors).toEqual([]);
});
