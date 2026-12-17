import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { startFakeGoogle, type FakeGoogle } from "./fixtures/fake-google";
import { env, hostedStorage, ready, root, spawnEnv, useRelayServer } from "./web-helpers";

// 가짜 에이전트 CLI로 봇과 채팅을 준비하는 화면 테스트의 공용 도구.
const BUN = path.join(root, "node_modules", "bun", "bin", "bun.exe");
const fake = (file: string) => JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", file)]);
const FAKE: Record<string, string> = {
  RELAY_CLAUDE_CLI: BUN, RELAY_CLAUDE_CLI_ARGS: fake("fake-agent.ts"),
  RELAY_CODEX_CLI: BUN, RELAY_CODEX_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_ANTIGRAVITY_CLI: BUN, RELAY_ANTIGRAVITY_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_GROK_CLI: path.join(root, "없는-grok.exe"),
  FAKE_AGENT_DELAY: "60", FAKE_AGENT_PLAIN: "1", RELAY_NO_AGENT_USAGE: "0", RELAY_AGENT_ACCOUNT: "시험 계정",
};
const shared = spawnEnv as Record<string, string | undefined>;
const before: Record<string, string | undefined> = {};
/** 진짜 데이터 서비스(메모리 PGlite)와 가짜 에이전트로 채팅을 준비한다. 테스트 파일의 맨 위에서 한 번 부른다. */
export function useFakeAgents(options: { grok?: boolean; /** 서버를 띄우기 전에 더 준비할 것. 돌려준 함수는 시험이 끝난 뒤에 불린다. */ prepare?: () => Promise<() => Promise<void>> } = {}) {
  const agents = { ...FAKE, ...(options.grok ? { RELAY_GROK_CLI: BUN, RELAY_GROK_CLI_ARGS: fake("fake-engines.ts") } : {}) } as Record<string, string>;
  test.beforeEach(() => {
    agents.RELAY_USER_HOME = mkdtempSync(path.join(tmpdir(), "relay-switch-home-"));
    for (const [key, value] of Object.entries(agents)) { before[key] = shared[key]; shared[key] = value; }
  });
  test.afterEach(() => {
    for (const key of Object.keys(agents)) { if (before[key] === undefined) delete shared[key]; else shared[key] = before[key]; }
    rmSync(agents.RELAY_USER_HOME!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  useRelayServer(async () => {
    const more = await options.prepare?.(), close = await hostedStorage();
    return async () => { await close(); await more?.(); };
  });
}

/** 연결 계정 시험용 가짜 Google을 시험마다 띄우고 Relay가 그쪽을 보게 한다. useFakeAgents보다 먼저 부른다(서버가 뜨기 전에 환경을 넣어야 한다). */
export function useFakeGoogle(): () => FakeGoogle {
  let google: FakeGoogle | undefined, was: string | undefined;
  test.beforeEach(async () => { google = await startFakeGoogle(); was = shared.RELAY_CONNECTOR_GOOGLE_BASE; shared.RELAY_CONNECTOR_GOOGLE_BASE = google.url; });
  test.afterEach(async () => { if (was === undefined) delete shared.RELAY_CONNECTOR_GOOGLE_BASE; else shared.RELAY_CONNECTOR_GOOGLE_BASE = was; await google?.close(); google = undefined; });
  return () => google!;
}

/** 마우스를 올리지 않아도 시각과 복사 버튼이 보이고 다음 답과 겹치지 않는다. */
export async function sentCopyButton(message: Locator) {
  const time = message.locator("time.chat-msg-time");
  const copy = message.getByRole("button", { name: "보낸 말 복사" });
  await expect(time).toHaveText(/\d+:\d{2}/);
  await expect(time).toHaveCSS("opacity", "1");
  await expect(copy).toHaveCSS("opacity", "1");
  const layout = await message.evaluate((element) => {
    const bubble = element.querySelector(".chat-bubble")!.getBoundingClientRect();
    const button = element.querySelector(".chat-bubble-line .chat-copy")!.getBoundingClientRect();
    const meta = element.querySelector(".chat-sent-meta")!.getBoundingClientRect();
    const next = element.nextElementSibling!.getBoundingClientRect();
    return { leftOfBubble: button.right <= bubble.left + 1, below: meta.top >= bubble.bottom, aligned: Math.abs(meta.right - bubble.right) <= 5, clear: meta.bottom <= next.top };
  });
  expect(layout).toEqual({ leftOfBubble: true, below: true, aligned: true, clear: true });
  return copy;
}

/** 화면을 눈으로 볼 때만 켠다: RELAY_SHOTS=<폴더>. */
export async function shot(page: Page, name: string) {
  const folder = process.env.RELAY_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(folder, `${name}.png`) });
}
export async function api<T = any>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${env.url}${route}`, body === undefined ? {} : { method: "POST", headers: { Origin: env.url, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${route} ${response.status}: ${JSON.stringify(data)}`);
  return data as T;
}
export async function seedBotProfile(id: string) {
  const data = readFileSync(path.join(root, "src/web/public/icons/providers/openai.png"), "base64");
  await api(`/api/v1/bots/native/${id}/profile`, { base: null, data });
}

type CrewBot = { id: string; name: string };
/**
 * 사무실 시험의 봇들. 「개발 봇」은 대화방 「운영 점검」과 채팅에서 함께 일하고(한 캐릭터, 두 곳), 「기획 봇」은 그 방의 매니저이며
 * asking을 주면 채팅에서 허락을 기다린다. 「문서 봇」은 쉬고, off를 주면 꺼 둔 「야간 봇」이 하나 더 있다. 답은 1분쯤 이어진다(#slow).
 */
export async function officeCrew(page: Page, options: { asking?: boolean; off?: boolean } = {}) {
  const make = async (name: string, extra: Record<string, unknown> = {}): Promise<CrewBot> => (await api("/api/v1/bots/native", { name, level: "work", projectPaths: [env.dir], ...extra })).bot;
  const eventually = async <T,>(run: () => Promise<T>): Promise<T> => {
    for (const deadline = Date.now() + 20_000; ; ) { try { return await run(); } catch (error) { if (Date.now() > deadline) throw error; await page.waitForTimeout(200); } }
  };
  const start = (bot: CrewBot, text: string) => eventually(async () => (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text })).thread as { id: string });
  const lead = await make("기획 봇", { description: "일을 나누고 조율한다", ask: true }), dev = await make("개발 봇", { description: "구현을 맡는다" }), doc = await make("문서 봇");
  const off = options.off ? await make("야간 봇", { enabled: false }) : null;
  const room = (await eventually(() => api("/api/v1/chats/rooms", { id: `room_${crypto.randomUUID()}`, name: "운영 점검", spaceId: null, hostBotId: lead.id, bots: [dev.id] }))).room as { id: string };
  await api(`/api/v1/chats/rooms/${room.id}/messages`, { text: "@개발 봇 #slow 배포 절차를 점검해 줘", requestId: `rsay_${crypto.randomUUID().replaceAll("-", "")}` });
  const thread = await start(dev, "#slow 로그를 정리해 줘");
  const asking = options.asking ? await start(lead, "원격에 올려 줘 #ask") : null;
  /** 1분짜리 답을 멈춘다. 답하던 에이전트가 저장소 폴더를 쥐고 있으면 시험 뒤에 폴더를 지우지 못한다. */
  const rest = async () => {
    for (const bot of [lead, dev]) await api(`/api/v1/bots/native/${bot.id}`, { enabled: false });
    await eventually(async () => { if ((await api("/api/v1/bots/native")).items.some((bot: { running?: number }) => (bot.running ?? 0) > 0)) throw new Error("답이 멈추지 않았습니다."); });
  };
  return { lead, dev, doc, off, room, thread, asking, rest };
}

/** 봇 하나와, 그 봇과 나눈 대화 하나를 만들어 연다. */
export async function prepare(page: Page, bot: Record<string, unknown> = {}, texts = ["DB는 바꾸지 말고 설계만 해 줘"]) {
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
  // 창이 커지며 열리는 움직임이 끝난 뒤에 자리를 잰다.
  await expect.poll(() => chat.locator(".window-frame").evaluate((frame) => Math.abs(frame.getBoundingClientRect().width - (frame as HTMLElement).offsetWidth) < .01 && getComputedStyle(frame).opacity === "1")).toBe(true);
  return { errors, chat, id: thread.id as string, botId: made.id as string, input: chat.getByLabel("보낼 말"), agent: chat.locator(".chat-agent"), dialog: page.locator(".chat-handoff") };
}
export async function finished(page: Page, id: string) {
  for (const deadline = Date.now() + 25_000; ; ) {
    const detail = await api(`/api/v1/chats/${id}?sync=1`);
    if (detail.thread.state !== "working") return detail;
    if (Date.now() > deadline) throw new Error(`답이 끝나지 않았습니다: ${JSON.stringify(detail.messages.at(-1))}`);
    await page.waitForTimeout(80);
  }
}
export const pick = async (page: Page, agent: Locator, name: string) => { await agent.click(); await page.locator(".chat-agent-menu").getByRole("radio", { name }).click(); await expect(page.locator(".chat-agent-menu")).toHaveCount(0); };
