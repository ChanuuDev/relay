import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { env, hostedStorage, launch, ready, root, spawnEnv, stop, useRelayServer } from "./web-helpers";

// 채팅을 PostgreSQL에 둔 PC에서, 한 채팅 안에서 에이전트를 바꿔 이어 쓰는 화면. 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다.
const BUN = path.join(root, "node_modules", "bun", "bin", "bun.exe");
const fake = (file: string) => JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", file)]);
const FAKE: Record<string, string> = {
  RELAY_CLAUDE_CLI: BUN, RELAY_CLAUDE_CLI_ARGS: fake("fake-agent.ts"),
  RELAY_CODEX_CLI: BUN, RELAY_CODEX_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_ANTIGRAVITY_CLI: BUN, RELAY_ANTIGRAVITY_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_GROK_CLI: path.join(root, "없는-grok.exe"),
  FAKE_AGENT_DELAY: "60", RELAY_NO_AGENT_USAGE: "0", RELAY_AGENT_ACCOUNT: "시험 계정",
};
const shared = spawnEnv as Record<string, string | undefined>;
const before: Record<string, string | undefined> = {};
test.beforeEach(() => {
  FAKE.RELAY_USER_HOME = mkdtempSync(path.join(tmpdir(), "relay-switch-home-"));
  for (const [key, value] of Object.entries(FAKE)) { before[key] = shared[key]; shared[key] = value; }
});
test.afterEach(() => {
  for (const key of Object.keys(FAKE)) { if (before[key] === undefined) delete shared[key]; else shared[key] = before[key]; }
  rmSync(FAKE.RELAY_USER_HOME!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
useRelayServer(hostedStorage);

/** 화면을 눈으로 볼 때만 켠다: RELAY_SHOTS=<폴더>. */
async function shot(page: Page, name: string) {
  const folder = process.env.RELAY_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(folder, `${name}.png`) });
}
async function api<T = any>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${env.url}${route}`, body === undefined ? {} : { method: "POST", headers: { Origin: env.url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${route} ${response.status}: ${JSON.stringify(data)}`);
  return data as T;
}
/** 봇 하나와, 그 봇과 나눈 대화 하나를 만들어 연다. */
async function prepare(page: Page, bot: Record<string, unknown> = {}, texts = ["DB는 바꾸지 말고 설계만 해 줘"]) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/status of (409|410|422)/.test(message.text())) errors.push(message.text()); });
  const made = (await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [env.dir], ...bot })).bot;
  // 봇이 저장소에 등록되고 첫 채팅이 열릴 때까지 기다린다.
  let thread: any = null;
  for (const deadline = Date.now() + 20_000; !thread;) {
    try { thread = (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${made.id}` }, text: texts[0] })).thread; } catch (error) { if (Date.now() > deadline) throw error; await page.waitForTimeout(200); }
  }
  await finished(page, thread.id);
  for (const text of texts.slice(1)) { await api(`/api/v1/chats/${thread.id}/messages`, { text }); await finished(page, thread.id); }
  await page.addInitScript((id) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread: id })), thread.id);
  await ready(page);
  await page.locator('.dock-item[aria-label="채팅"]').click();
  const chat = page.locator('.window[data-window="chat"]');
  await expect(chat.locator('.chat-msg[data-role="assistant"]').first()).toBeVisible();
  return { errors, chat, id: thread.id as string, botId: made.id as string, input: chat.getByLabel("보낼 말"), agent: chat.locator(".chat-agent"), dialog: page.locator(".chat-handoff") };
}
async function finished(page: Page, id: string) {
  for (const deadline = Date.now() + 25_000; ; ) {
    const detail = await api(`/api/v1/chats/${id}?sync=1`);
    if (detail.thread.state !== "working") return detail;
    if (Date.now() > deadline) throw new Error(`답이 끝나지 않았습니다: ${JSON.stringify(detail.messages.at(-1))}`);
    await page.waitForTimeout(80);
  }
}
const pick = async (page: Page, agent: Locator, name: string) => { await agent.click(); await page.locator(".chat-agent-menu").getByRole("radio", { name }).click(); await expect(page.locator(".chat-agent-menu")).toHaveCount(0); };

test("고르기만 해서는 아무것도 바뀌지 않고, 확인하고 보내면 같은 채팅이 다른 에이전트로 이어진다", async ({ page }) => {
  const { errors, chat, id, input, agent, dialog } = await prepare(page);
  await expect(agent).toContainText("Claude Code");
  await expect(chat.locator(".chat-msg-name").first()).toHaveText("Claude Code");
  await expect(chat.locator(".chat-msg-model").first()).toHaveText("fake-model");
  await shot(page, "01-before");

  // 목록: 쓸 수 없는 에이전트도 까닭과 함께 보이고, 눌러도 골라지지 않는다.
  await agent.click();
  const menu = page.locator(".chat-agent-menu");
  await expect(menu.getByRole("radio")).toHaveCount(4);
  await expect(menu.getByRole("radio", { name: "Claude Code" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("radio", { name: "Claude Code" })).toBeFocused();
  const grok = menu.getByRole("radio", { name: "Grok" });
  await expect(grok).toHaveAttribute("aria-disabled", "true");
  await grok.click({ force: true });
  await expect(menu).toBeVisible();
  await shot(page, "02-menu");
  // 글쇠만으로 고르고, 초점은 입력 칸으로 돌아온다.
  await menu.getByRole("radio", { name: "Claude Code" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("radio", { name: "Codex" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(input).toBeFocused();
  const strip = chat.locator(".chat-route");
  await expect(strip).toContainText("다음 말은 Codex에게 보냅니다");
  expect((await api(`/api/v1/chats/${id}`)).thread).toMatchObject({ activeEngine: "claude", agent: "Claude Code" });
  await expect(chat.locator(".chat-subtitle")).toContainText("Claude Code");

  // 취소하면 되돌아오고, 쓰던 글은 그대로다.
  await input.fill("구현해 줘");
  await strip.getByRole("button", { name: "선택 취소" }).click();
  await expect(strip).toHaveCount(0);
  await expect(agent).toContainText("Claude Code");
  await expect(input).toHaveValue("구현해 줘");

  // 보내기 전에 무엇이 넘어가는지 보이고, Esc로 닫으면 아무것도 보내지 않는다.
  await pick(page, agent, "Codex");
  await shot(page, "03-strip");
  await input.press("Enter");
  await expect(dialog).toContainText("Codex에게 이어서 맡길까요?");
  await expect(dialog).toContainText(/이 채팅의 말 2개\([\d,]+자\)를 골라 Codex에게 넘깁니다/);
  await expect(dialog).toContainText("첨부 원본과 도구 출력");
  await shot(page, "04-dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue("구현해 줘");
  await expect(strip).toBeVisible();
  expect((await api(`/api/v1/chats/${id}`)).messages).toHaveLength(2);

  // 넘길 글을 읽어 보고 보낸다.
  await input.press("Enter");
  await dialog.getByRole("button", { name: /넘기는 글/ }).click();
  await expect(dialog.locator(".chat-handoff-excerpt")).toContainText("DB는 바꾸지 말고 설계만 해 줘");
  await shot(page, "05-excerpt");
  await page.waitForTimeout(320);
  await dialog.getByRole("button", { name: "보내기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue("");
  const last = chat.locator('.chat-msg[data-role="assistant"]').last();
  await expect(last).toContainText("코덱스가 받은 말", { timeout: 20_000 });
  await expect(last.locator(".chat-msg-name")).toHaveText("Codex");
  await expect(last.locator(".chat-msg-model")).toHaveText("기본 모델 · 확인 안 됨");
  await expect(chat.locator(".chat-subtitle")).toContainText("Codex");
  await expect(strip).toHaveCount(0);
  await expect(agent).toContainText("Codex");
  // 전환선은 새 에이전트에게 처음 한 말 앞에 한 번만 그린다. 앞의 답은 그때의 에이전트로 남는다.
  await expect(chat.locator(".chat-switch")).toHaveCount(1);
  expect(await chat.locator(".chat-column > *").evaluateAll((items) => items.map((item) => item.className.includes("chat-switch") ? "line" : (item as HTMLElement).dataset.role))).toEqual(["user", "assistant", "line", "user", "assistant"]);
  await expect(chat.locator(".chat-msg-name").first()).toHaveText("Claude Code");
  await chat.getByRole("button", { name: "전달 내역" }).click();
  await expect(page.locator(".chat-switch-note")).toContainText("앞 대화의 말 2개를 넘겼습니다");
  await shot(page, "06-switched");
  await page.keyboard.press("Escape");

  // 같은 에이전트에게는 확인 없이 이어서 보내고, 돌아올 때도 같은 조건으로 이미 동의했으면 다시 묻지 않는다.
  await input.fill("이어서 해 줘");
  await input.press("Enter");
  await finishedReplies(page, id, 3);
  await expect(chat.locator(".chat-switch")).toHaveCount(1);
  expect(errors).toEqual([]);
});
async function finishedReplies(_page: Page, id: string, count: number) {
  await expect.poll(async () => { const detail = await api(`/api/v1/chats/${id}?sync=1`); return detail.messages.filter((item: any) => item.role === "assistant" && item.state !== "working").length; }, { timeout: 25_000 }).toBe(count);
  return await api(`/api/v1/chats/${id}`);
}

test("넘길 범위를 바꾸면 내용이 새로 만들어지고, 넘기지 않기로 하면 앞 대화가 가지 않는다", async ({ page }) => {
  const { errors, chat, id, input, agent, dialog } = await prepare(page, {}, ["비밀 계획 하나", "둘째 이야기"]);
  await pick(page, agent, "Antigravity");
  await input.fill("새로 시작해 줘");
  await chat.locator(".chat-send").click();
  await expect(dialog).toContainText("말 4개");
  await dialog.getByRole("button", { name: /^앞 대화/ }).click();
  await shot(page, "07-scope");
  await dialog.getByRole("radio", { name: /고른 말부터/ }).click();
  await dialog.getByRole("radio", { name: "둘째 이야기" }).click();
  await expect(dialog).toContainText("말 2개");
  await shot(page, "08-scope-from");
  await dialog.getByRole("radio", { name: /넘기지 않음/ }).click();
  await expect(dialog).toContainText("앞 대화를 넘기지 않고 Antigravity에서 새로 시작합니다");
  await page.waitForTimeout(320);
  await dialog.getByRole("button", { name: "보내기" }).click();
  const detail = await finishedReplies(page, id, 3);
  expect(detail.messages.at(-1).text).toContain("새로 시작해 줘");
  expect(detail.messages.at(-1).text).not.toContain("비밀 계획");
  await chat.getByRole("button", { name: "전달 내역" }).click();
  await expect(page.locator(".chat-switch-note")).toContainText("앞 대화를 넘기지 않았습니다");
  expect(errors).toEqual([]);
});

test("받아들여지기 전에 실패하면 쓰던 에이전트 그대로이고, 다시 보내기는 고른 에이전트로 이어진다", async ({ page }) => {
  const { errors, chat, id, input, agent, dialog } = await prepare(page);
  await pick(page, agent, "Codex");
  await input.fill("구현해 줘 #refuse");
  await input.press("Enter");
  await page.waitForTimeout(500);
  await dialog.getByRole("button", { name: "보내기" }).click();
  const failed = chat.locator('.chat-msg[data-state="failed"]');
  await expect(failed).toBeVisible({ timeout: 20_000 });
  await expect(chat.locator(".chat-switch")).toHaveCount(0);
  await expect(chat.locator(".chat-subtitle")).toContainText("Claude Code");
  expect((await api(`/api/v1/chats/${id}`)).thread.activeEngine).toBe("claude");
  await expect(chat.locator(".chat-route")).toContainText("Codex");
  await shot(page, "09-refused");
  await failed.getByRole("button", { name: "다시 보내기" }).click();
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(320);
  await dialog.getByRole("button", { name: "보내기" }).click();
  const detail = await finishedReplies(page, id, 3);
  expect(detail.thread.activeEngine).toBe("codex");
  expect(detail.messages.filter((item: any) => item.role === "user")).toHaveLength(2);
  // 다시 보내다 바뀌었으면 전환선은 그 답 앞에 온다. 실패한 답은 남는다.
  await expect(chat.locator(".chat-switch")).toHaveCount(1);
  expect(await chat.locator(".chat-column > *").evaluateAll((items) => items.map((item) => item.className.includes("chat-switch") ? "line" : (item as HTMLElement).dataset.role))).toEqual(["user", "assistant", "user", "assistant", "line", "assistant"]);
  expect(errors).toEqual([]);
});

test("답하는 중에는 다음 에이전트를 골라 둘 수 있지만 보내기는 끝날 때까지 막힌다", async ({ page }) => {
  const { errors, chat, id, input, agent } = await prepare(page);
  await input.fill("오래 걸리는 일 #more");
  await input.press("Enter");
  await expect(chat.locator(".chat-pending")).toBeVisible();
  await expect(input).toHaveAttribute("placeholder", "하는 일에 말을 더할 수 있습니다");
  await pick(page, agent, "Codex");
  await input.fill("검토해 줘");
  await expect(chat.locator(".chat-route")).toContainText("답이 끝나면 Codex에게 보낼 수 있습니다");
  await expect(chat.getByRole("button", { name: "말 더하기" })).toHaveCount(0);
  await shot(page, "10-waiting");
  await input.press("Enter");
  await expect(input).toHaveValue("검토해 줘");
  // 쓰던 에이전트로 되돌리면 말을 더할 수 있다.
  await chat.getByRole("button", { name: "선택 취소" }).click();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const detail = await finishedReplies(page, id, 2);
  expect(detail.messages.at(-1).text).toContain("검토해 줘");
  expect(detail.messages.at(-1).engine).toBe("claude");
  expect(errors).toEqual([]);
});

test("두 화면이 함께 보내면 하나만 접수되고, 늦은 쪽의 글과 선택은 남는다", async ({ page, context }) => {
  const { chat, id, input, agent, dialog } = await prepare(page);
  await pick(page, agent, "Codex");
  await input.fill("늦은 말");
  await input.press("Enter");
  await expect(dialog).toBeVisible();
  // 확인하는 사이 다른 화면이 먼저 보냈다.
  await api(`/api/v1/chats/${id}/messages`, { text: "먼저 보낸 말" });
  await finished(page, id);
  await page.waitForTimeout(320);
  await dialog.getByRole("button", { name: "보내기" }).click();
  await expect(dialog.getByRole("alert")).toContainText("넘길 내용을 새로 만들었습니다");
  await expect(dialog).toContainText("말 4개");
  await shot(page, "11-stale");
  await dialog.getByRole("button", { name: "보내기" }).click();
  const detail = await finishedReplies(page, id, 3);
  expect(detail.messages.filter((item: any) => item.role === "user").map((item: any) => item.text)).toEqual(["DB는 바꾸지 말고 설계만 해 줘", "먼저 보낸 말", "늦은 말"]);
  await expect(chat.locator(".chat-switch")).toHaveCount(1);
  void context;
});

test("응답을 잃으면 같은 요청으로 다시 확인해 두 번 실행하지 않는다", async ({ page }) => {
  const { chat, id, input } = await prepare(page);
  let lost = 0;
  const ids: string[] = [];
  await page.route(`**/api/v1/chats/${id}/turns`, async (route) => {
    ids.push(route.request().postDataJSON().requestId);
    if (lost++ === 0) { await route.fetch(); await route.abort("connectionreset"); return; }
    await route.continue();
  });
  await input.fill("한 번만 해 줘");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const detail = await finishedReplies(page, id, 2);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(1);
  expect(detail.messages.filter((item: any) => item.text === "한 번만 해 줘")).toHaveLength(1);
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(2);
});

test("고정한 말과, 고른 에이전트에 없는 명령", async ({ page }) => {
  const { errors, chat, id, input, agent } = await prepare(page);
  const asked = chat.locator('.chat-msg[data-role="user"]').first();
  await asked.hover();
  await asked.getByRole("button", { name: "꼭 넘길 말로 고정" }).click();
  await expect(asked.getByRole("button", { name: "고정 풀기" })).toHaveAttribute("aria-pressed", "true");
  expect((await api(`/api/v1/chats/${id}`)).messages[0].pinned).toBe(true);
  await input.fill("/code-review 해 줘");
  await page.keyboard.press("Escape");
  await expect(chat.locator(".chat-field-tint .chat-token")).toHaveCount(1);
  await pick(page, agent, "Codex");
  await expect(chat.locator(".chat-route-warn")).toContainText("Codex에는 없는 명령입니다: /code-review");
  await shot(page, "12-warn");
  // `/` 목록도 고른 에이전트의 것이다.
  await input.fill("/");
  await expect(chat.locator(".chat-complete")).toContainText("imagegen");
  await expect(chat.locator(".chat-complete")).not.toContainText("회의록");
  expect(errors).toEqual([]);
});

test("어떻게 끝났는지 모르는 실행은 저절로 다시 돌리지 않고, 사람이 확인해야 이어 쓸 수 있다", async ({ page }) => {
  const { chat, id, input } = await prepare(page);
  await api(`/api/v1/chats/${id}/messages`, { text: "#slow 잃어버릴 일" });
  let pending: any = null;
  await expect.poll(async () => { pending = (await api(`/api/v1/chats/${id}`)).thread.pendingTurn; return pending?.state; }, { timeout: 20_000 }).toBe("accepted");
  // Relay가 꺼진 사이에 실행과 그 기록을 함께 잃는다.
  await stop();
  const local = path.join(env.dir, "local");
  try { process.kill(JSON.parse(readFileSync(path.join(local, "runs", `${pending.runId}.json`), "utf8")).pid); } catch { /* 이미 끝났다 */ }
  for (const file of [path.join("runs", `${pending.runId}.json`), path.join("execution", `${pending.runId}.json`)]) rmSync(path.join(local, file), { force: true, maxRetries: 20, retryDelay: 100 });
  await launch();
  const card = chat.locator(".chat-unsure");
  await expect(card).toContainText("결과를 확인해 주세요", { timeout: 30_000 });
  await expect(input).toHaveAttribute("placeholder", "먼저 위의 결과를 확인해 주세요");
  await expect(chat.getByRole("button", { name: "다시 보내기" })).toHaveCount(0);
  await shot(page, "13-unsure");
  // 다시 물어도 알 수 없으면 그대로 남는다.
  await card.getByRole("button", { name: "다시 확인" }).click();
  await expect(card.getByRole("button", { name: "확인했습니다" })).toBeEnabled();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "확인했습니다" }).click();
  await expect(card).toHaveCount(0);
  await input.fill("이어서 해 줘");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("이어서 해 줘", { timeout: 20_000 });
});

for (const [width, height, theme] of [[360, 800, "light"], [390, 844, "dark"], [768, 1024, "light"], [1440, 900, "dark"]] as const) {
  test.describe(`${width}×${height}`, () => {
  // 휴대폰 폭은 손가락으로 누르는 화면으로 본다(누르는 자리가 커진다).
  test.use({ viewport: { width, height }, hasTouch: width <= 640 });
  test(`화면 크기 ${width}×${height}(${theme}): 잘리거나 밀리는 것이 없다`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((value) => localStorage.setItem("relay-theme", value), theme);
    const { errors, chat, id, input, agent, dialog } = await prepare(page);
    const inside = async (target: Locator) => { const box = (await target.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5); expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5); };
    // 모델 이름은 좁은 화면에서도 다 보인다(Claude Code일 때와 다른 에이전트를 골랐을 때 모두).
    const modelShown = async () => expect(await chat.locator(".chat-model [data-slot=select-value]").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    await modelShown();
    await shot(page, `19-before-${width}`);
    await agent.click();
    if (width <= 640) {
      const sheet = page.locator(".chat-sheet");
      await expect(sheet).toBeVisible();
      await page.waitForTimeout(350);
      await inside(sheet);
      await sheet.getByRole("radio", { name: "Codex" }).click();
      await sheet.getByRole("radio", { name: /최근 대화 3번만/ }).click();
      await shot(page, `20-sheet-${width}`);
      await inside(sheet.getByRole("button", { name: "고르기" }));
      await sheet.getByRole("button", { name: "고르기" }).click();
    } else await page.locator(".chat-agent-menu").getByRole("radio", { name: "Codex" }).click();
    await input.fill("모바일에서도 이어서 구현해 줘");
    const send = chat.getByRole("button", { name: "보내기" });
    await inside(send);
    await inside(chat.locator(".chat-route"));
    await modelShown();
    await shot(page, `21-strip-${width}`);
    await send.click();
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(350);
    await inside(dialog);
    await inside(dialog.getByRole("button", { name: "보내기" }));
    await shot(page, `22-dialog-${width}`);
    await dialog.getByRole("button", { name: "보내기" }).click();
    await finishedReplies(page, id, 2);
    await expect(chat.locator(".chat-switch")).toHaveCount(1);
    await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("코덱스가 받은 말");
    await shot(page, `23-done-${width}`);
    expect(await chat.locator(".chat-scroll").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
  });
}

