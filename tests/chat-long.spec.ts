import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, finished, useFakeAgents } from "./chat-helpers";
import { appView, openMobile, openRight, phone, right } from "./mobile-helpers";
import { env, ready, shot } from "./web-helpers";

// 매우 긴 채팅은 최근 것부터 그리고, 앞의 대화는 위로 올라갈 때 이어 그린다(src/web/lib/chat-recent.ts).
useFakeAgents();

const answer = (n: number) => `${n}번째 답입니다. \`chat-stage.ts\`의 **배치**를 고쳤습니다.\n\n- 입력부의 높이를 다시 잽니다.\n- 위를 읽는 동안에는 자리를 지킵니다.\n\n| 항목 | 값 |\n|---|---|\n| 시험 | ${n}건 |\n\n마지막으로 화면을 확인했습니다.`;
const steps = (n: number, notes: number) => Array.from({ length: notes }, (_, i) => [
  { kind: "note", text: `${n}-${i} 단계: \`file-${i}.ts\`를 확인했습니다.` }, { kind: "tool", name: "Read", detail: `src/file-${i}.ts`, state: "done" }, { kind: "tool", name: "Bash", detail: "npm test", state: "done" }]).flat();

/** 실제 채팅 하나를 만들고, 그 내용만 긴 대화로 바꿔 돌려준다. */
async function longChat(page: Page, pairs: number, notes: number, pinned?: number) {
  const { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [env.dir] });
  let id = "";
  await expect(async () => { id = (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: "긴 대화" })).thread.id; }).toPass({ timeout: 20_000 });
  const real = await finished(page, id), [user, reply] = real.messages;
  const messages = Array.from({ length: pairs }, (_, n) => [
    { ...user, id: `u${n}`, seq: n * 2 + 1, text: `${n}번째 부탁입니다.` },
    { ...reply, id: `a${n}`, seq: n * 2 + 2, turnId: `t${n}`, text: answer(n), pinned: n === pinned, activity: { tools: notes * 2, notes: [], errors: [], steps: steps(n, notes) } },
  ]).flat();
  await page.route((url) => url.pathname === `/api/v1/chats/${id}`, (route) => route.fulfill({ json: { ...real, messages } }));
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  return messages.map((message) => message.id as string);
}
async function openDesktop(page: Page) {
  await ready(page);
  await page.locator('.dock-item[aria-label="채팅"]').click();
  return page.locator('.window[data-window="chat"] .chat-stage');
}
/** 이어 그리기가 멎을 때까지 기다린다. */
async function settled(stage: Locator) {
  let before = "";
  await expect.poll(async () => { const now = await stage.evaluate((el) => `${el.querySelectorAll(".chat-column *").length}:${el.querySelector(".chat-scroll")!.scrollHeight}`), same = now === before; before = now; return same; }, { intervals: [350] }).toBe(true);
}
const fromEnd = (stage: Locator) => stage.locator(".chat-scroll").evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));

/** 위쪽 가까이로 옮긴 순간 화면 가운데에 있던 글이, 앞을 이어 그린 뒤에도 같은 자리에 있는지 잰다. */
async function readUpward(stage: Locator) {
  await stage.locator(".chat-scroll").evaluate((el) => {
    el.scrollTop = 260;
    const middle = el.getBoundingClientRect().top + el.clientHeight * .4;
    const seen = Array.from(el.querySelectorAll(".chat-prose > *, .chat-bubble, .chat-tool-group")).find((item) => item.getBoundingClientRect().bottom > middle)!;
    Object.assign(window, { seen, seenTop: seen.getBoundingClientRect().top, drawnBefore: el.querySelectorAll(".chat-column *").length });
  });
  await settled(stage);
  return await stage.locator(".chat-scroll").evaluate((el) => {
    const { seen, seenTop, drawnBefore } = window as unknown as { seen: Element; seenTop: number; drawnBefore: number };
    return { moved: Math.abs(seen.getBoundingClientRect().top - seenTop), grew: el.querySelectorAll(".chat-column *").length > drawnBefore };
  });
}

test("매우 긴 채팅은 최근 대화부터 넉넉히 보이고, 위로 올라가면 읽던 자리를 지키며 처음까지 이어진다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const ids = await longChat(page, 90, 2);
  const stage = await openDesktop(page), drawn = stage.locator(".chat-msg");
  await expect(stage.locator('[data-message-id="a89"]')).toBeVisible();
  await settled(stage);
  // 기본으로 수십 개가 보이지만 전부는 아니고, 끝에 붙어 있다.
  const base = await drawn.count();
  expect(base).toBeGreaterThan(40);
  expect(base).toBeLessThan(ids.length);
  expect(await fromEnd(stage)).toBeLessThan(2);
  await shot(stage, "long-end");

  expect(await readUpward(stage)).toEqual({ moved: expect.closeTo(0, 0), grew: true });
  await shot(stage, "long-reading");
  // 계속 올라가면 처음까지 빠짐없이 순서대로 나온다.
  await expect(async () => {
    await stage.locator(".chat-scroll").evaluate((el) => { el.scrollTop = 0; });
    await expect(stage.locator(".chat-earlier")).toHaveCount(0, { timeout: 400 });
  }).toPass({ timeout: 40_000 });
  expect(await drawn.evaluateAll((items) => items.map((item) => item.getAttribute("data-message-id")))).toEqual(ids);
  await stage.getByRole("button", { name: "맨 아래로" }).click();
  await expect.poll(() => fromEnd(stage)).toBeLessThan(2);
  expect(errors).toEqual([]);
});

test("답 하나의 진행 과정이 아주 길면 그 중간부터 보이고, 위로 올라가면 이어진다", async ({ page }) => {
  await longChat(page, 1, 260);
  const stage = await openDesktop(page), notes = stage.locator('.chat-step[data-kind="note"]');
  await expect(stage.locator('[data-message-id="a0"] > .chat-reply')).toBeVisible();
  await settled(stage);
  const base = await notes.count();
  expect(base).toBeGreaterThan(60);
  expect(base).toBeLessThan(260);
  await expect(notes.last()).toContainText("0-259 단계");
  expect(await readUpward(stage)).toEqual({ moved: expect.closeTo(0, 0), grew: true });
  await expect(async () => {
    await stage.locator(".chat-scroll").evaluate((el) => { el.scrollTop = 0; });
    await expect(stage.locator(".chat-earlier")).toHaveCount(0, { timeout: 400 });
  }).toPass({ timeout: 40_000 });
  await expect(notes).toHaveCount(260);
  await expect(notes.first()).toContainText("0-0 단계");
  // 도구 묶음은 나뉘지 않는다.
  expect(new Set(await stage.locator(".chat-tool-group > summary").allTextContents())).toEqual(new Set(["도구 2회"]));
});

test("매우 긴 대화방도 최근 말부터 보이고, 위로 올라가면 읽던 자리를 지키며 처음까지 이어진다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [env.dir] });
  const id = `room_${crypto.randomUUID()}`, url = `/api/v1/chats/rooms/${id}`;
  await expect(async () => { await api("/api/v1/chats/rooms", { id, name: "긴 방", spaceId: null, hostBotId: bot.id, bots: [bot.id] }); }).toPass({ timeout: 20_000 });
  await api(`${url}/messages`, { text: "개발 봇, 인사해", requestId: `rsay_${crypto.randomUUID().replaceAll("-", "")}` });
  let real: { room: { state: string }; messages: Array<Record<string, unknown>> };
  await expect(async () => { real = await api(url); expect(real.room.state).not.toBe("working"); expect(real.messages.some((item) => item.role === "bot")).toBe(true); }).toPass({ timeout: 25_000 });
  const user = real!.messages.find((item) => item.role === "user")!, reply = real!.messages.find((item) => item.role === "bot")!, first = Number(user.createdAt);
  const messages = Array.from({ length: 200 }, (_, n) => {
    const at = { createdAt: first + n * 2_000, updatedAt: first + n * 2_000 };
    return [{ ...user, ...at, id: `u${n}`, seq: n * 2 + 1, text: `${n}번째 부탁입니다.` }, { ...reply, createdAt: at.createdAt + 1_000, updatedAt: at.updatedAt + 1_000, id: `b${n}`, seq: n * 2 + 2, text: answer(n), activity: null }];
  }).flat();
  await page.route((target) => target.pathname === url, (route) => route.request().method() === "GET" ? route.fulfill({ json: { ...real, messages } }) : route.continue());
  await page.addInitScript((room) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room })), id);
  await ready(page);
  await page.locator('.dock-item[aria-label="Messenger"]').click();
  const stage = page.locator('.window[data-window="messenger"] .chat-stage'), drawn = stage.locator(".chat-msg");
  await expect(stage.locator('[data-message-id="b199"], .chat-msg').last()).toBeVisible();
  await settled(stage);
  const base = await drawn.count();
  expect(base).toBeGreaterThan(80);
  expect(base).toBeLessThan(messages.length);
  expect(await fromEnd(stage)).toBeLessThan(2);
  await shot(stage, "long-room-end");
  expect(await readUpward(stage)).toEqual({ moved: expect.closeTo(0, 0), grew: true });
  await expect(async () => {
    await stage.locator(".chat-scroll").evaluate((el) => { el.scrollTop = 0; });
    await expect(stage.locator(".chat-earlier")).toHaveCount(0, { timeout: 400 });
  }).toPass({ timeout: 40_000 });
  await expect(drawn).toHaveCount(messages.length);
  await expect(drawn.first()).toContainText("0번째 부탁입니다.");
  expect(errors).toEqual([]);
});

test.describe("모바일", () => {
  test.use(phone());
  test("아직 그리지 않은 고정한 말도 대화 정보에서 찾아간다", async ({ page }) => {
    await longChat(page, 90, 2, 5);
    await openMobile(page);
    const chat = appView(page, "chat"), stage = chat.locator(".chat-stage");
    await expect(stage.locator('[data-message-id="a89"]')).toBeVisible();
    await settled(stage);
    await expect(stage.locator('[data-message-id="a5"]')).toHaveCount(0);
    await openRight(page);
    await right(page).getByRole("button", { name: /5번째 답입니다/ }).tap();
    await expect(stage.locator('[data-message-id="a5"] > .chat-reply')).toBeInViewport();
    await settled(stage);
    await expect(stage.locator('[data-message-id="a5"] > .chat-reply')).toBeInViewport();
    await shot(page, "long-mobile-pinned");
  });
});
