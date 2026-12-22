import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  chatAnswerError, compileBlueprint, createDefaultGraph, nativeBotAsks, nativeBotCanAsk, parseChatAnswer,
  type Blueprint, type ChatAsk, type ChatDetailResponse, type NativeBot,
} from "@relay/core";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { NativeBotAdapter, nativeTargetId, runAsks, type NativeBotAdapterOptions } from "../src/bots/native.adapter";
import { answerLine, APPROVAL_MS, AskDesk, askQuestion, parseAnswerLine, QUESTION_MS, type AskReply } from "../src/bots/native/asks";
import { BotRunner, controlFile, type BotRunnerOptions, type RunPlan } from "../src/bots/native/runner";
import { killTree, readExit, readPids, type RunSpec } from "../src/bots/native/shim";
import { NativeBotStore, type BotRun } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { fixture, root } from "./helpers";

// 진짜 실행기·지킴이·어댑터·채팅 서비스를 잇고, 에이전트 CLI만 가짜로 바꿔 물음(허락과 질문)이 열리고 닫히는 길을 본다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const AGENT = path.join(root, "tests/fixtures/native-bot/fake-agent.ts");
const ENGINES = path.join(root, "tests/fixtures/native-bot/fake-engines.ts");
const SESSION = "11111111-1111-4111-8111-111111111111";

describe("물음의 답: 본문과 대조", () => {
  test("허락과 질문의 꼴을 가려 읽고, 두 꼴을 섞은 본문은 받지 않는다", () => {
    expect(parseChatAnswer({ ask: "a", answer: "allow" })).toEqual({ ask: "a", answer: "allow" });
    expect(parseChatAnswer({ ask: "a", kind: "approval", answer: "deny" })).toEqual({ ask: "a", answer: "deny" });
    expect(parseChatAnswer({ ask: "a", kind: "question", cancelled: true })).toEqual({ ask: "a", kind: "question", cancelled: true });
    expect(parseChatAnswer({ ask: "a", kind: "question", answers: { q1: { optionIds: ["o1", "o1"] } } })).toEqual({ ask: "a", kind: "question", answers: { q1: { optionIds: ["o1"] } } });
    expect(parseChatAnswer({ ask: "a", kind: "question", answers: { q1: { optionIds: [], other: "  보라색\n둘째 줄 " } } })).toEqual({ ask: "a", kind: "question", answers: { q1: { optionIds: [], other: "보라색\n둘째 줄" } } });
    for (const mixed of [
      { ask: "a", kind: "question", answer: "allow" },
      { ask: "a", kind: "question", cancelled: true, answers: { q1: { optionIds: ["o1"] } } },
      { ask: "a", kind: "question", cancelled: false },
      { ask: "a", kind: "question" },
      { ask: "a", answer: "allow", answers: { q1: { optionIds: ["o1"] } } },
      { ask: "a", answer: "allow", cancelled: true },
      { ask: "a", kind: "form", answer: "allow" },
      { ask: "a", kind: "question", answers: {} },
      { ask: "a", kind: "question", answers: { q1: { optionIds: ["o1"] }, q2: { optionIds: ["o1"] } } },
      { ask: "a", kind: "question", answers: { q1: { optionIds: ["o1"], other: "둘 다" } } },
      { ask: "a", kind: "question", answers: { q1: { optionIds: [], other: "  " } } },
      { ask: "a", kind: "question", answers: { q1: { optionIds: [], other: "제어\u0007글자" } } },
      { ask: "a", kind: "question", answers: { q1: { optionIds: ["o 1"] } } },
      { ask: "a", kind: "question", answers: { q1: { optionIds: ["o1"], note: "x" } } },
      { ask: "a", answer: "allow", note: "까닭" },
    ]) expect(() => parseChatAnswer(mixed)).toThrow();
  });

  test("열린 물음과 맞지 않는 답은 까닭과 함께 거절한다: 다른 종류, 지난 물음, 규칙 없는 늘 허락, 없는 선택지", () => {
    const approval: ChatAsk = { id: "a", tool: "Bash", at: 1_000, expiresAt: 2_000 };
    const question: ChatAsk = { id: "q", kind: "question", tool: "AskUserQuestion", at: 1_000, expiresAt: 2_000, questions: [{ id: "q1", question: "색?", options: [{ id: "o1", label: "파랑" }] }] };
    const free: ChatAsk = { ...question, questions: [{ ...question.questions![0]!, allowOther: true }] };
    const pick = (id: string) => ({ ask: "q", kind: "question" as const, answers: { q1: { optionIds: [id] } } });
    const write = { ask: "q", kind: "question" as const, answers: { q1: { optionIds: [], other: "보라" } } };
    expect(chatAnswerError(approval, { ask: "a", answer: "allow" }, 1_500)).toBeNull();
    expect(chatAnswerError(question, pick("o1"), 1_500)).toBeNull();
    expect(chatAnswerError(question, { ask: "q", kind: "question", cancelled: true }, 1_500)).toBeNull();
    expect(chatAnswerError(free, write, 1_500)).toBeNull();
    // 허락의 꼴로 질문을 닫지 못하고, 질문의 꼴로 허락을 닫지 못한다. kind가 없는 옛 물음은 허락이다.
    expect(chatAnswerError(question, { ask: "q", answer: "allow" }, 1_500)).toContain("그 꼴로 답할 수 없습니다");
    expect(chatAnswerError(approval, { ask: "a", kind: "question", cancelled: true }, 1_500)).toContain("그 꼴로 답할 수 없습니다");
    // 닫히는 시각에는 이미 늦었다. 바로 앞까지는 받는다.
    expect(chatAnswerError(question, pick("o1"), 1_999)).toBeNull();
    expect(chatAnswerError(question, pick("o1"), 2_000)).toBe("답할 시간이 지나 닫힌 물음입니다.");
    expect(chatAnswerError(approval, { ask: "a", answer: "always" }, 1_500)).toBe("이 물음은 한 번만 허락할 수 있습니다.");
    expect(chatAnswerError({ ...approval, rule: "Bash(git push *)" }, { ask: "a", answer: "always" }, 1_500)).toBeNull();
    expect(chatAnswerError(question, pick("o9"), 1_500)).toContain("없는 선택지");
    expect(chatAnswerError(question, write, 1_500)).toContain("선택지 가운데 하나");
    expect(chatAnswerError(question, { ask: "q", kind: "question", answers: { q2: { optionIds: ["o1"] } } }, 1_500)).toContain("문항마다");
    expect(chatAnswerError(question, { ask: "q", kind: "question", answers: { q1: { optionIds: [] } } }, 1_500)).toContain("하나를 고르거나");
  });

  test("물을 수 있는지는 한 판정을 쓴다: 전체 액세스에서도 질문은 받고, 예약은 아무것도 묻지 않으며, 전달은 허락만 묻는다", () => {
    const bot = (engine: NativeBot["engine"], level: NativeBot["level"], ask = true) => ({ engine, level, ask });
    expect(nativeBotAsks(bot("claude", "full"), "chat")).toEqual({ permission: false, question: true });
    expect(nativeBotAsks(bot("claude", "work"), "chat")).toEqual({ permission: true, question: true });
    expect(nativeBotAsks(bot("claude", "read"), "chat")).toEqual({ permission: true, question: true });
    expect(nativeBotAsks(bot("claude", "work", false), "chat")).toEqual({ permission: false, question: true });
    expect(nativeBotAsks(bot("claude", "work"), "schedule")).toEqual({ permission: false, question: false });
    expect(nativeBotAsks(bot("claude", "work"), "delivery")).toEqual({ permission: true, question: false });
    // Codex는 작업 수준의 일반 채팅에서만 승인을 묻는다. 플랜(읽기 전용)은 넓히지 않고, 전달은 새 승인을 열지 않는다.
    expect(nativeBotAsks(bot("codex", "work"), "chat").permission).toBe(true);
    expect(nativeBotAsks(bot("codex", "read"), "chat").permission).toBe(false);
    expect(nativeBotAsks(bot("codex", "full"), "chat").permission).toBe(false);
    expect(nativeBotAsks(bot("codex", "work"), "delivery")).toEqual({ permission: false, question: false });
    expect(nativeBotAsks(bot("codex", "work"), "schedule")).toEqual({ permission: false, question: false });
    expect([nativeBotCanAsk("codex", "work"), nativeBotCanAsk("codex", "read"), nativeBotCanAsk("claude", "read")]).toEqual([true, false, true]);
    for (const engine of ["antigravity", "grok"] as const) expect(nativeBotAsks(bot(engine, "work"), "chat")).toEqual({ permission: false, question: false });
    // 화면에 물을 것이 하나도 없는 차례는 옛 방식대로 돈다. 묻지 않는 허락은 전체 액세스만 받아들인다.
    expect(runAsks(bot("claude", "work"), { permission: false, question: false })).toBeUndefined();
    expect(runAsks(bot("claude", "full"), { permission: false, question: true })).toEqual({ permission: false, question: true, fallback: "allow", rules: false });
    expect(runAsks(bot("claude", "work"), { permission: true, question: true })).toEqual({ permission: true, question: true, fallback: "deny", rules: true });
    expect(runAsks(bot("codex", "work"), { permission: true, question: true })).toMatchObject({ fallback: "deny", rules: false });
  });

  test("줄 파일의 답 한 줄은 제 꼴로만 읽힌다. 옛 허락 줄과 사용자의 말은 답이 아니다", () => {
    const picked = { ask: "ask_1", kind: "question" as const, answers: { q1: { optionIds: ["o1"] } } };
    expect(parseAnswerLine(answerLine(picked))).toEqual(picked);
    expect(parseAnswerLine(answerLine({ ask: "ask_1", kind: "question", cancelled: true }))).toEqual({ ask: "ask_1", kind: "question", cancelled: true });
    expect(parseAnswerLine(answerLine({ ask: "ask_1", answer: "always" }))).toEqual({ ask: "ask_1", answer: "always" });
    expect(parseAnswerLine(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "ask_1", response: { behavior: "allow" } } }))).toBeNull();
    expect(parseAnswerLine(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "relay_answer" }] } }))).toBeNull();
    expect(parseAnswerLine(JSON.stringify({ type: "relay_answer", askId: "ask_1", kind: "question", answer: "allow" }))).toBeNull();
    expect(parseAnswerLine('{"type":"relay_answer",깨진 줄')).toBeNull();
  });

  test("문항은 선택지에 새 ID를 붙여 옮기고, 비었거나 한도를 넘는 문항은 열지 않는다", () => {
    expect(askQuestion({ header: " 색 ", question: "어느 색?", options: [{ label: "파랑", description: "차분" }, { label: "빨강" }], allowOther: true }))
      .toEqual({ id: "q1", header: "색", question: "어느 색?", options: [{ id: "o1", label: "파랑", description: "차분" }, { id: "o2", label: "빨강" }], allowOther: true });
    expect(askQuestion({ question: "", options: [], allowOther: true })).toBeNull();
    expect(askQuestion({ question: "고를 것이 없다", options: [], allowOther: false })).toBeNull();
    expect(askQuestion({ question: "이름 없는 선택지", options: [{ label: "" }], allowOther: true })).toBeNull();
    expect(askQuestion({ question: "너무 많다", options: Array.from({ length: 21 }, (_, index) => ({ label: `선택 ${index}` })), allowOther: true })).toBeNull();
    expect(askQuestion({ question: "가".repeat(2_001), options: [], allowOther: true })).toBeNull();
  });
});

describe("물음의 장부", () => {
  const desk = (extra: Partial<ConstructorParameters<typeof AskDesk>[0]> = {}) => {
    const events: Array<Record<string, unknown>> = [];
    let cleared = 0;
    const made = new AskDesk({ emit: (event) => events.push(event), approvalMs: 60_000, questionMs: 60_000, deadline: null, onClear: () => { cleared += 1; }, ...extra });
    return { desk: made, events, cleared: () => cleared };
  };
  const question = { kind: "question" as const, tool: "AskUserQuestion", questions: [{ id: "q1", question: "색?", options: [{ id: "o1", label: "파랑" }], allowOther: true }] };
  const closed = (events: Array<Record<string, unknown>>) => events.filter((event) => event.type === "relay.ask.closed");

  test("물음마다 새 ID를 짓고, 맞는 첫 답만 CLI에 한 번 전한 뒤 닫는다", () => {
    const { desk: d, events, cleared } = desk();
    const sent: AskReply[] = [];
    const id = d.ask({ kind: "approval", tool: "Bash", detail: "git push" }, (reply) => { sent.push(reply); return true; });
    const other = d.ask(question, (reply) => { sent.push(reply); return true; }, "t4");
    expect(id).toMatch(/^ask_[0-9a-f]{32}$/);
    expect(other).not.toBe(id);
    expect(events.map((event) => event.type)).toEqual(["relay.ask.open", "relay.ask.open"]);
    expect(d.size).toBe(2);
    // 없는 물음, 다른 종류의 답, 없는 선택지는 버린다. 물음은 그대로 열려 있다.
    expect(d.answer({ ask: "ask_none", answer: "allow" })).toBe(false);
    expect(d.answer({ ask: other, answer: "allow" })).toBe(false);
    expect(d.answer({ ask: id, kind: "question", cancelled: true })).toBe(false);
    expect(d.answer({ ask: other, kind: "question", answers: { q1: { optionIds: ["o9"] } } })).toBe(false);
    expect(d.answer({ ask: id, answer: "always" })).toBe(false);
    expect([d.size, sent.length]).toEqual([2, 0]);
    expect(d.answer({ ask: id, answer: "allow" })).toBe(true);
    expect(d.answer({ ask: id, answer: "deny" })).toBe(false);
    expect(cleared()).toBe(0);
    expect(d.answer({ ask: other, kind: "question", answers: { q1: { optionIds: [], other: "보라" } } })).toBe(true);
    expect(d.answer({ ask: other, kind: "question", cancelled: true })).toBe(false);
    expect(sent).toEqual([{ kind: "approval", decision: "allow" }, { kind: "question", answers: { q1: { optionIds: [], other: "보라" } } }]);
    // 닫힘 줄: 허락은 무엇으로 정했는지, 질문은 어느 도구 호출의 것이었는지 남긴다.
    expect(closed(events)).toEqual([
      { type: "relay.ask.closed", askId: id, outcome: "answered", decision: "allow" },
      { type: "relay.ask.closed", askId: other, outcome: "answered", toolUseId: "t4" },
    ]);
    expect([d.size, cleared()]).toEqual([0, 1]);
  });

  test("답할 시간이 지나면 허락은 거절로, 질문은 건너뛴 것으로 CLI에 알리고 닫는다. 총 시간 제한을 넘겨 열어 두지 않는다", async () => {
    const { desk: d, events } = desk({ approvalMs: 60, questionMs: 120 });
    const sent: AskReply[] = [];
    const push = (reply: AskReply) => { sent.push(reply); return true; };
    const approval = d.ask({ kind: "approval", tool: "Bash" }, push);
    const asked = d.ask(question, push);
    const opened = events.map((event) => event.ask as ChatAsk);
    expect(opened.map((ask) => ask.expiresAt! - ask.at)).toEqual([60, 120]);
    await Bun.sleep(260);
    expect(sent).toEqual([{ kind: "approval", decision: "deny", expired: true }, { kind: "question", cancelled: true, expired: true }]);
    expect(closed(events).map((event) => [event.askId, event.outcome])).toEqual([[approval, "expired"], [asked, "expired"]]);
    expect(d.answer({ ask: approval, answer: "allow" })).toBe(false);
    // 30분짜리 질문도 차례의 총 제한이 먼저 오면 그때 닫힌다.
    const capped = desk({ questionMs: QUESTION_MS, approvalMs: APPROVAL_MS, deadline: 5_000, now: () => 1_000 });
    capped.desk.ask(question, push);
    expect((capped.events[0]!.ask as ChatAsk).expiresAt).toBe(5_000);
    capped.desk.end();
    const free = desk({ questionMs: QUESTION_MS, approvalMs: APPROVAL_MS, now: () => 1_000 });
    free.desk.ask(question, push); free.desk.ask({ kind: "approval", tool: "Bash" }, push);
    expect(free.events.map((event) => (event.ask as ChatAsk).expiresAt! - 1_000)).toEqual([30 * 60_000, 5 * 60_000]);
    free.desk.end();
  });

  test("CLI가 거뒀거나 차례가 끝난 물음은 CLI에 아무것도 보내지 않고 닫는다. 전하지 못한 답은 전한 것으로 적지 않는다", () => {
    const { desk: d, events, cleared } = desk();
    let calls = 0;
    const count = () => { calls += 1; return true; };
    const first = d.ask(question, count, "t1"), second = d.ask({ kind: "approval", tool: "Bash" }, count, "t2"), third = d.ask(question, count, "t3");
    d.withdraw(first);
    d.withdrawTool("t2");
    d.withdraw("ask_none");
    expect(d.size).toBe(1);
    d.end();
    expect(calls).toBe(0);
    expect(closed(events).map((event) => [event.askId, event.outcome])).toEqual([[first, "cli_cancelled"], [second, "cli_cancelled"], [third, "ended"]]);
    expect(cleared()).toBe(1);
    expect(d.answer({ ask: third, kind: "question", cancelled: true })).toBe(false);
    // CLI가 이미 끝나 답을 쓰지 못했다.
    const broken = d.ask({ kind: "approval", tool: "Bash", rule: "Bash(git push *)" }, () => false);
    expect(d.answer({ ask: broken, answer: "always" })).toBe(false);
    expect(closed(events).at(-1)).toEqual({ type: "relay.ask.closed", askId: broken, outcome: "send_failed" });
    const thrown = d.ask({ kind: "approval", tool: "Bash" }, () => { throw new Error("닫힌 관"); });
    expect(d.answer({ ask: thrown, answer: "allow" })).toBe(false);
    expect(closed(events).at(-1)).toMatchObject({ askId: thrown, outcome: "send_failed" });
  });
});

let f: ReturnType<typeof fixture>;
let store: NativeBotStore;
let runner: BotRunner;
let adapter: NativeBotAdapter;
let chat: ChatService;
let chats: ChatStore;
let botsDirectory: string;
let env: Record<string, string | undefined>;
let bot: NativeBot;

function build(runnerOptions: Partial<BotRunnerOptions> = {}, adapterOptions: Partial<NativeBotAdapterOptions> = {}) {
  runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, env, ...runnerOptions });
  chats = new ChatStore(f.db);
  adapter = new NativeBotAdapter({
    store, runner, botsDirectory, chats,
    resolveCli: () => ({ path: process.execPath, prefix: [AGENT] }), readVersion: async () => "2.1.347",
    ...adapterOptions,
  });
  chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
}
/** 서버가 다시 뜬 것처럼 실행기와 채팅 서비스를 새로 만든다. 지킴이와 에이전트는 그대로 돈다. */
function rebuild(runnerOptions: Partial<BotRunnerOptions> = {}, adapterOptions: Partial<NativeBotAdapterOptions> = {}) {
  chat.close(); runner.close();
  build(runnerOptions, adapterOptions);
}
const codex = () => rebuild({}, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "0.177.4" });

const newBot = (extra: Partial<NativeBot> = {}) => store.create({
  name: "조수", description: "코드를 읽는다", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, ...extra,
});

async function until<T>(read: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("기다리던 상태가 오지 않았습니다.");
    await Bun.sleep(30);
  }
}

const runOf = (threadId: string) => store.latestForThread(threadId)!;
/** 차례가 끝나고 채팅이 그 결과를 받아 적을 때까지 기다린다(서버가 다시 뜬 뒤에는 화면이 물어야 받아 적는다). */
async function rested(id: string) {
  await until(() => !store.isLive(runOf(id)));
  await chat.detail(id, true).catch(() => null);
  return until(() => { const thread = chats.thread(id); return thread && thread.state !== "working" ? thread : null; });
}
const specOf = (threadId: string) => JSON.parse(readFileSync(path.join(runner.dir(runOf(threadId)), "run.json"), "utf8")) as RunSpec;
const journal = (run: BotRun) => readFileSync(path.join(runner.dir(run), "out.jsonl"), "utf8");
const reply = (threadId: string) => chats.messages(threadId).at(-1)!;
const asksOf = (detail: ChatDetailResponse) => detail.messages.at(-1)!.activity?.asks ?? [];
/** 말을 보내고 물음이 그만큼 열릴 때까지 기다린다. */
async function asked(text: string, count = 1, target = bot) {
  const started = await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(target.id) }, text, attachments: [] });
  await chat.settled();
  const id = started.thread.id;
  await until(() => (runOf(id).activity?.asks?.length ?? 0) >= count);
  return { id, asks: asksOf(await chat.detail(id, true)) };
}
/** 답을 받지 않고 끝나는 차례. */
async function ran(text: string, target = bot) {
  const started = await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(target.id) }, text, attachments: [] });
  await chat.settled();
  await rested(started.thread.id);
  return started.thread.id;
}
const pick = (ask: ChatAsk, optionId: string) => ({ ask: ask.id, kind: "question" as const, answers: { q1: { optionIds: [optionId] } } });
const skip = (ask: ChatAsk) => ({ ask: ask.id, kind: "question" as const, cancelled: true as const });
/** 일지에서 열린 물음마다 닫힘이 꼭 한 번 있는지 본다. 끝난 차례에 열린 채 남은 물음이 없어야 한다. */
function settledAsks(threadId: string) {
  const opened: string[] = [], closedIds: string[] = [], outcomes: string[] = [];
  for (const line of journal(runOf(threadId)).split("\n")) {
    if (!line.includes('"relay.ask.')) continue;
    const event = JSON.parse(line) as { type: string; ask?: { id: string }; askId?: string; outcome?: string };
    if (event.type === "relay.ask.open") opened.push(event.ask!.id);
    if (event.type === "relay.ask.closed") { closedIds.push(event.askId!); outcomes.push(event.outcome!); }
  }
  expect(closedIds.sort()).toEqual([...opened].sort());
  expect(reply(threadId).activity?.asks).toBeUndefined();
  return outcomes;
}

beforeEach(() => {
  f = fixture();
  store = new NativeBotStore(f.db);
  botsDirectory = path.join(f.dir, "bots");
  env = { ...process.env, FAKE_AGENT_SCENARIO: "ok", FAKE_AGENT_AFTER: "0" };
  bot = newBot();
  build();
});

afterEach(async () => {
  for (const run of store.liveRuns()) {
    const pids = readPids(path.join(botsDirectory, run.botId, "runs", run.id));
    for (const pid of [pids.child, pids.shim, run.pid]) if (pid) killTree(pid);
  }
  await chat.settled();
  chat.close();
  runner.close();
  await Bun.sleep(150);
  f.close();
});

describe("Claude: 에이전트의 질문", () => {
  test("전체 액세스에서도 질문이 화면에 열리고, 고른 선택지의 원문이 CLI에 한 번 닿는다", async () => {
    bot = store.update(bot.id, { level: "full" })!;
    env.FAKE_AGENT_AFTER = "300";
    const { id, asks } = await asked("색을 골라 줘 #question #count");
    const ask = asks[0]!;
    expect(asks).toHaveLength(1);
    expect(ask).toMatchObject({
      kind: "question", tool: "AskUserQuestion",
      questions: [{ id: "q1", header: "색", question: "어느 색으로 할까요?", allowOther: true, options: [{ id: "o1", label: "파랑", description: "차분한 색" }, { id: "o2", label: "빨강", description: "눈에 띄는 색" }] }],
    });
    // 화면의 ID는 지킴이가 새로 지은 것이다. CLI의 요청 번호와 입력 원문은 화면에도 일지에도 나가지 않는다.
    expect(ask.id).toMatch(/^ask_[0-9a-f]{32}$/);
    expect(ask.expiresAt! - ask.at).toBe(QUESTION_MS);
    expect(Object.keys(ask).sort()).toEqual(["at", "expiresAt", "id", "kind", "questions", "tool"]);
    expect(journal(runOf(id))).not.toContain("req_q");
    expect(journal(runOf(id))).not.toContain("control_request");
    expect((await chat.list()).items.find((item) => item.id === id)!.asking).toBe(true);
    const spec = specOf(id);
    expect(spec.attempts[0]!.args).toEqual(expect.arrayContaining(["bypassPermissions", "--permission-prompt-tool", "stdio"]));
    expect(spec).toMatchObject({ protocol: "claude", asks: { permission: false, question: true, fallback: "allow", rules: false, approvalMs: APPROVAL_MS, questionMs: QUESTION_MS } });

    const after = await chat.answer(id, pick(ask, "o1"));
    expect(asksOf(after)).toEqual([]);
    await expect(chat.answer(id, pick(ask, "o2"))).rejects.toThrow("이미 끝났거나");
    await rested(id);
    expect(reply(id).text).toContain("[답:파랑]");
    expect(reply(id).text).toContain("[응답:req_q×1]");
    expect(reply(id).activity?.denials).toBeUndefined();
    expect(settledAsks(id)).toEqual(["answered"]);
    expect((await chat.list()).items.find((item) => item.id === id)!.asking).toBeUndefined();
  }, 60_000);

  test("직접 적은 답은 그 글이 닿고, 건너뛰면 답 없이 이어 가며 거부된 것으로 세지 않는다", async () => {
    const written = await asked("색을 골라 줘 #question #count");
    await chat.answer(written.id, { ask: written.asks[0]!.id, kind: "question", answers: { q1: { optionIds: [], other: "보라색으로 해 주세요" } } });
    await rested(written.id);
    expect(reply(written.id).text).toContain("[답:보라색으로 해 주세요]");
    expect(settledAsks(written.id)).toEqual(["answered"]);
    // 작업 수준에서 허락을 묻지 않는 봇도 질문은 받는다.
    expect(specOf(written.id).asks).toMatchObject({ permission: false, question: true, fallback: "deny" });

    const skipped = await asked("색을 골라 줘 #question #count");
    const after = await chat.answer(skipped.id, skip(skipped.asks[0]!));
    expect(asksOf(after)).toEqual([]);
    await rested(skipped.id);
    expect(reply(skipped.id).text).toContain("[답:없음]");
    expect(reply(skipped.id).text).toContain("[응답:req_q×1]");
    // CLI는 건너뛴 질문을 거부 목록에 싣는다. 권한이 없어 막힌 일이 아니므로 「거부된 것」에 보이지 않는다.
    expect(reply(skipped.id).activity?.denials).toBeUndefined();
    expect(settledAsks(skipped.id)).toEqual(["cancelled"]);
  }, 60_000);

  test("앞 차례가 남긴 백그라운드 작업의 알림이 먼저 끝나도 입력을 닫지 않아 질문이 열리고 답이 닿는다", async () => {
    bot = store.update(bot.id, { level: "full" })!;
    const { id, asks } = await asked("색을 골라 줘 #question #notice");
    await chat.answer(id, pick(asks[0]!, "o1"));
    await rested(id);
    expect(reply(id).text).toContain("[답:파랑]");
    expect(reply(id).activity?.denials).toBeUndefined();
    expect(settledAsks(id)).toEqual(["answered"]);
  }, 60_000);

  test("다른 종류의 답과 없는 선택지는 거절하고 물음은 그대로 남는다. 옛 허락 줄로는 질문을 닫지 못한다", async () => {
    env.FAKE_AGENT_AFTER = "300";
    const { id, asks } = await asked("색을 골라 줘 #question #count");
    const ask = asks[0]!;
    await expect(chat.answer(id, { ask: ask.id, answer: "allow" })).rejects.toThrow("그 꼴로 답할 수 없습니다");
    await expect(chat.answer(id, { ask: ask.id, answer: "deny" })).rejects.toThrow("그 꼴로 답할 수 없습니다");
    await expect(chat.answer(id, pick(ask, "o9"))).rejects.toThrow("없는 선택지");
    await expect(chat.answer(id, { ask: ask.id, kind: "question", answers: { q9: { optionIds: ["o1"] } } })).rejects.toThrow("문항마다");
    // 옛 화면이나 다른 길로 줄 파일에 직접 적은 허락 줄. 지킴이는 넘기지 않는다(넘겼다면 CLI가 그 답을 썼을 것이다).
    const run = runOf(id);
    appendFileSync(controlFile(botsDirectory, run.id), `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: "req_q", response: { behavior: "allow", updatedInput: { questions: [], answers: { "어느 색으로 할까요?": "초록" } } } } })}\n`);
    appendFileSync(controlFile(botsDirectory, run.id), `${JSON.stringify({ type: "relay_answer", askId: ask.id, kind: "approval", decision: "allow" })}\n`);
    await Bun.sleep(700);
    expect(asksOf(await chat.detail(id, true)).map((item) => item.id)).toEqual([ask.id]);
    expect(store.run(run.id)!.state).toBe("running");
    await chat.answer(id, pick(ask, "o2"));
    await rested(id);
    expect(reply(id).text).toContain("[답:빨강]");
    expect(reply(id).text).toContain("[응답:req_q×1]");
    expect(settledAsks(id)).toEqual(["answered"]);
  }, 60_000);

  test("같은 물음에 답이 겹쳐 와도 CLI에는 한 번만 닿는다", async () => {
    env.FAKE_AGENT_AFTER = "500";
    const { id, asks } = await asked("색을 골라 줘 #question #count");
    const ask = asks[0]!;
    // 두 창에서 함께 누른 답. 하나만 받는다.
    const both = await Promise.allSettled([chat.answer(id, pick(ask, "o1")), chat.answer(id, pick(ask, "o2"))]);
    expect(both.map((item) => item.status).sort()).toEqual(["fulfilled", "rejected"]);
    // 서버가 다시 뜬 사이 줄 파일에 같은 답이 또 적혔다.
    appendFileSync(controlFile(botsDirectory, runOf(id).id), answerLine(pick(ask, "o2")) + answerLine(skip(ask)));
    await rested(id);
    expect(reply(id).text).toContain("[답:파랑]");
    expect(reply(id).text).toContain("[응답:req_q×1]");
    expect(settledAsks(id)).toEqual(["answered"]);
  }, 60_000);

  test("답이 없으면 지킴이가 질문을 닫고 차례를 잇는다. 닫힌 뒤의 답은 받지 않는다", async () => {
    rebuild({ questionMs: 600 });
    const { id, asks } = await asked("색을 골라 줘 #question #count");
    expect(asks[0]!.expiresAt! - asks[0]!.at).toBe(600);
    // 서버가 꺼져 있어도 지킴이가 스스로 닫는다.
    chat.close(); runner.close();
    await until(() => readExit(runner.dir(runOf(id))));
    build();
    runner.start();
    await rested(id);
    expect(reply(id).text).toContain("[답:없음]");
    expect(reply(id).text).toContain("[응답:req_q×1]");
    expect(settledAsks(id)).toEqual(["expired"]);
    await expect(chat.answer(id, pick(asks[0]!, "o1"))).rejects.toThrow("이미 끝났거나");
  }, 60_000);

  test("여럿을 고르는 질문은 열지 않고 CLI에 알린다. 예약으로 도는 차례에는 질문 도구를 주지 않는다", async () => {
    const id = await ran("여럿 골라 줘 #multi #count");
    expect(reply(id).text).toContain("[답:없음]");
    expect(reply(id).text).toContain("[응답:req_q×1]");
    expect(journal(runOf(id))).toContain('"relay.ask.unsupported"');
    expect(journal(runOf(id))).not.toContain('"relay.ask.open"');
    expect(reply(id).activity?.denials).toBeUndefined();
    expect(settledAsks(id)).toEqual([]);

    // 예약: 사람이 없는 차례다. 묻는 길을 열지 않고(표준 입력으로 묻지 않는다) 질문 도구를 막아, 기다리지 않고 끝난다.
    env.FAKE_AGENT_SCENARIO = "question";
    const schedule = store.createSchedule(bot.id, { title: "아침 정리", text: "밤새 온 것을 살펴 줘", rule: { kind: "daily", time: "09:00", days: [] }, keep: false, enabled: true });
    const started = await adapter.runSchedule(schedule);
    if ("error" in started) throw new Error(started.error);
    await rested(started.threadId);
    const spec = specOf(started.threadId);
    expect(spec.asks).toBeUndefined();
    expect(spec.attempts[0]!.args).not.toContain("--permission-prompt-tool");
    const settings = spec.attempts[0]!.args[spec.attempts[0]!.args.indexOf("--settings") + 1]!;
    expect((JSON.parse(readFileSync(settings, "utf8")) as { permissions: { deny: string[] } }).permissions.deny).toContain("AskUserQuestion");
    expect(journal(runOf(started.threadId))).not.toContain('"relay.ask.');
    expect(reply(started.threadId).text).toContain("[답:없음]");
  }, 60_000);
});

describe("Claude: 허락과 질문을 함께", () => {
  test("두 물음이 함께 열리고, 서버가 다시 뜬 뒤에는 아직 답하지 않은 물음만 남는다", async () => {
    bot = store.update(bot.id, { ask: true })!;
    env.FAKE_AGENT_AFTER = "400";
    const { id, asks } = await asked("올리고 색도 골라 줘 #both #count", 2);
    const question = asks.find((ask) => ask.kind === "question")!, approval = asks.find((ask) => ask.kind === "approval")!;
    expect(approval).toMatchObject({ tool: "Bash", detail: "git push origin main", reason: "원격에 올리기", rule: "Bash(git push *)" });
    expect(approval.expiresAt! - approval.at).toBe(APPROVAL_MS);
    expect(question.questions).toHaveLength(1);
    // 질문의 꼴로 허락을 닫지 못한다.
    await expect(chat.answer(id, { ask: approval.id, kind: "question", cancelled: true })).rejects.toThrow("그 꼴로 답할 수 없습니다");
    const after = await chat.answer(id, { ask: approval.id, answer: "always" });
    expect(asksOf(after).map((ask) => ask.id)).toEqual([question.id]);
    // 「늘 허락」은 답이 CLI에 닿은 것을 확인한 뒤에 봇 설정에 들어간다.
    expect(store.bot(bot.id)!.allowedTools).toEqual(["Bash(git push *)"]);

    rebuild();
    runner.start();
    await until(() => runOf(id).activity?.asks?.length);
    expect(asksOf(await chat.detail(id, true)).map((ask) => ask.id)).toEqual([question.id]);
    // 다시 뜨기 전에 답한 물음을 또 누른 답은 받지 않는다.
    await expect(chat.answer(id, { ask: approval.id, answer: "deny" })).rejects.toThrow("이미 끝났거나");
    await chat.answer(id, pick(question, "o2"));
    await rested(id);
    expect(reply(id).text).toContain("[답:빨강] [허락:예]");
    expect(reply(id).text).toContain("[응답:req_1×1,req_q×1]");
    expect(settledAsks(id).sort()).toEqual(["answered", "answered"]);
  }, 60_000);

  test("화면에서 허락받지 않는 봇은 질문만 열린다: 허락은 지킴이가 그 자리에서 거절하고, 전체 액세스는 그대로 받아들인다", async () => {
    const work = await asked("올리고 색도 골라 줘 #both #count");
    expect(work.asks.map((ask) => ask.kind)).toEqual(["question"]);
    await chat.answer(work.id, pick(work.asks[0]!, "o1"));
    await rested(work.id);
    expect(reply(work.id).text).toContain("[답:파랑] [허락:아니오]");
    expect(reply(work.id).text).toContain("[응답:req_1×1,req_q×1]");
    expect(reply(work.id).activity!.denials).toEqual([{ tool: "Bash", detail: "git push origin main", rule: "Bash(git push *)" }]);
    expect(settledAsks(work.id)).toEqual(["answered"]);

    const full = newBot({ name: "전부", level: "full" });
    const free = await asked("올리고 색도 골라 줘 #both #count", 1, full);
    expect(free.asks.map((ask) => ask.kind)).toEqual(["question"]);
    await chat.answer(free.id, skip(free.asks[0]!));
    await rested(free.id);
    expect(reply(free.id).text).toContain("[답:없음] [허락:예]");
    expect(reply(free.id).activity?.denials).toBeUndefined();
  }, 60_000);

  test("허락에 답이 없으면 지킴이가 거절로 닫는다. 멈춘 차례의 물음은 사라지고 뒤늦은 답은 받지 않는다", async () => {
    bot = store.update(bot.id, { ask: true })!;
    rebuild({ askMs: 600 });
    const expired = await asked("올려 줘 #ask");
    expect(expired.asks[0]!.id).toMatch(/^ask_/);
    await rested(expired.id);
    expect(reply(expired.id).activity!.denials).toHaveLength(1);
    expect(settledAsks(expired.id)).toEqual(["expired"]);
    expect(store.bot(bot.id)!.allowedTools).toEqual([]);

    rebuild();
    const stopped = await asked("색을 골라 줘 #question");
    await chat.stop(stopped.id);
    await rested(stopped.id);
    expect(reply(stopped.id).activity?.asks).toBeUndefined();
    await expect(chat.answer(stopped.id, pick(stopped.asks[0]!, "o1"))).rejects.toThrow("이미 끝났거나");
    expect((await chat.list()).items.find((item) => item.id === stopped.id)!.asking).toBeUndefined();
  }, 60_000);

  test("CLI가 물음을 거두면 화면에서도 사라지고, 그 뒤의 답은 전해지지 않는다", async () => {
    env.FAKE_AGENT_CANCEL = "1500";
    env.FAKE_AGENT_AFTER = "300";
    const { id, asks } = await asked("색을 골라 줘 #cancel #count");
    await until(() => !runOf(id).activity?.asks?.length);
    await expect(chat.answer(id, pick(asks[0]!, "o1"))).rejects.toThrow("이미 끝났거나");
    await rested(id);
    expect(reply(id).text).toContain("[답:거둠]");
    expect(reply(id).text).toContain("[응답:없음]");
    expect(settledAsks(id)).toEqual(["cli_cancelled"]);
  }, 60_000);
});

describe("블루프린트 전달: 허락만 묻는다", () => {
  test("전달로 도는 차례는 기존 허락은 묻되 질문은 열지 않는다", async () => {
    bot = store.update(bot.id, { ask: true })!;
    env.FAKE_AGENT_SCENARIO = "both";
    const deliveries = new BlueprintStore(f.db);
    const graph = createDefaultGraph();
    for (const node of graph.nodes) if (node.type === "prompt") node.data = { ...node.data, text: "배포 절차를 정리한다" };
    const blueprint = { id: "bp_deploy-1", slug: "deploy-plan", title: "배포 정리", description: "", project: "demo", graph, schemaVersion: 1, createdAt: 1, updatedAt: 2 } as Blueprint;
    deliveries.apply({ upserts: [blueprint], deletes: [] });
    const compiled = compileBlueprint(blueprint, { notes: [], sessions: [] }, { shortId: "bp_deploy" });
    const target = { adapterId: "native", targetId: nativeTargetId(bot.id), deviceId: "local", label: bot.name };
    const deliveryId = `dlv_${crypto.randomUUID()}`;
    deliveries.createDelivery({
      id: deliveryId, blueprintId: blueprint.id, blueprintTitle: blueprint.title, compiledHash: compiled.compiledHash, deliveryStyle: "hybrid", adapterId: "native",
      targetId: target.targetId, targetName: bot.name, deviceId: "local", subject: "배포 정리", extraNote: "", options: {}, state: "requested", externalRef: null, summary: null, error: null, replies: [],
    });
    const receipt = await new BotRegistry([adapter]).deliver({ deliveryId, blueprintId: blueprint.id, blueprintTitle: blueprint.title, target, subject: "배포 정리", extraNote: "", deliveryStyle: "hybrid", compiled, options: {} });
    const id = receipt.externalRef!.threadId as string;
    await until(() => runOf(id).activity?.asks?.length);
    const asks = asksOf(await chat.detail(id, true));
    expect(asks.map((ask) => ask.kind)).toEqual(["approval"]);
    expect(specOf(id).asks).toMatchObject({ permission: true, question: false, rules: true });
    await chat.answer(id, { ask: asks[0]!.id, answer: "allow" });
    await rested(id);
    expect(reply(id).text).toContain("[답:없음] [허락:예]");
    expect(journal(runOf(id))).toContain('"relay.ask.unsupported"');
    expect(reply(id).activity?.denials).toBeUndefined();
    expect(settledAsks(id)).toEqual(["answered"]);
  }, 60_000);
});

describe("옛 실행: 저장된 대로 끝까지 돈다", () => {
  const userLine = (text: string) => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`;
  const plan = (text: string, asks?: RunPlan["asks"]) => (): RunPlan => ({
    command: process.execPath, cwd: f.dir, live: true, ...(asks ? { asks } : {}),
    attempts: [{ args: [AGENT, "--session-id", SESSION, "--input-format", "stream-json", "--permission-prompt-tool", "stdio"], settings: { permissions: { allow: [], deny: [] } }, text: userLine(text), sessionId: SESSION }],
  });
  const done = (id: string) => until(() => { const run = store.run(id); return run && !store.isLive(run) ? run : null; });

  test("물음을 지킴이에 맡기지 않은 실행은 요청 번호 그대로 묻고, 실행기가 옛 허락 줄로 답한다. 질문의 꼴은 받지 않는다", async () => {
    const run = runner.enqueue({ bot, threadId: "cht_old", sessionId: SESSION, resume: false, plan: plan("올려 줘 #ask #count") });
    const spec = JSON.parse(readFileSync(path.join(runner.dir(run), "run.json"), "utf8")) as RunSpec;
    expect(spec.asks).toBeUndefined();
    expect(spec.protocol).toBeUndefined();
    await until(() => store.run(run.id)!.activity?.asks?.length);
    const ask = store.run(run.id)!.activity!.asks![0]!;
    expect(ask).toMatchObject({ id: "req_1", tool: "Bash", detail: "git push origin main" });
    expect(ask.expiresAt).toBeUndefined();
    expect(runner.answer(run.id, { ask: "req_1", kind: "question", cancelled: true })).toMatchObject({ error: expect.stringContaining("그 꼴로") });
    expect(runner.answer(run.id, { ask: "req_1", answer: "allow" })).toMatchObject({ confirm: false });
    expect(runner.answer(run.id, { ask: "req_1", answer: "deny" })).toBeNull();
    const ended = await done(run.id);
    expect(ended.state).toBe("done");
    expect(ended.reply).toContain("[응답:req_1×1]");
    expect(readFileSync(path.join(runner.dir(run), "out.jsonl"), "utf8")).not.toContain("relay.ask.");
  }, 40_000);

  test("백그라운드 작업의 알림이 먼저 끝나도 입력을 닫지 않는다", async () => {
    const run = runner.enqueue({ bot, threadId: "cht_notice", sessionId: SESSION, resume: false, plan: plan("올려 줘 #ask #notice") });
    await until(() => store.run(run.id)!.activity?.asks?.length);
    expect(runner.answer(run.id, { ask: "req_1", answer: "allow" })).toMatchObject({ confirm: false });
    const ended = await done(run.id);
    expect(ended.state).toBe("done");
    expect(ended.activity?.denials).toBeUndefined();
  }, 40_000);

  test("옛 실행의 물음은 실행기가 시간을 재어 거절한다", async () => {
    rebuild({ askMs: 400 });
    const run = runner.enqueue({ bot, threadId: "cht_old", sessionId: SESSION, resume: false, plan: plan("올려 줘 #ask") });
    const ended = await done(run.id);
    expect(ended.state).toBe("done");
    expect(ended.activity!.denials).toHaveLength(1);
  }, 40_000);

  test("물음이 열려 있는 동안에는 무응답 제한으로 끊지 않는다. 답한 뒤에는 다시 잰다", async () => {
    const run = runner.enqueue({ bot, threadId: "cht_new", sessionId: SESSION, resume: false, idleLimitMs: 1_000, plan: plan("색을 골라 줘 #question", { permission: false, question: true, fallback: "deny", rules: false }) });
    await until(() => store.run(run.id)!.activity?.asks?.length);
    // 무응답 제한(1초)의 두 배를 넘게 사람을 기다린다.
    await Bun.sleep(2_600);
    expect(store.run(run.id)!.state).toBe("running");
    const ask = store.run(run.id)!.activity!.asks![0]!;
    expect(runner.answer(run.id, { ask: ask.id, kind: "question", answers: { q1: { optionIds: ["o1"] } } })).toMatchObject({ confirm: true });
    const ended = await done(run.id);
    expect(ended).toMatchObject({ state: "done" });
    expect(ended.reply).toContain("[답:파랑]");
    expect(readExit(runner.dir(run))).toMatchObject({ reason: "exit" });
  }, 40_000);
});

describe("Codex: 명령 한 번 허락과 질문", () => {
  let owned: NativeBot;
  beforeEach(() => {
    codex();
    owned = newBot({ name: "코덱스", engine: "codex", ask: true });
  });

  test("샌드박스 밖에서 돌리려는 명령을 원문·실행 폴더·까닭과 함께 묻고, 한 번 허락하거나 거절한다", async () => {
    env.FAKE_AGENT_AFTER = "300";
    const allowed = await asked("올려 줘 #approve #count", 1, owned);
    const ask = allowed.asks[0]!;
    expect(ask).toMatchObject({ kind: "approval", tool: "Bash", reason: "샌드박스 밖에서 실행해야 합니다" });
    expect(ask.detail).toStartWith("git push origin main\n\n실행 폴더: ");
    expect(ask.rule).toBeUndefined();
    expect(ask.id).toMatch(/^ask_[0-9a-f]{32}$/);
    expect(ask.expiresAt! - ask.at).toBe(APPROVAL_MS);
    expect(specOf(allowed.id)).toMatchObject({ protocol: "codex", asks: { permission: true, question: true, fallback: "deny", rules: false } });
    expect(specOf(allowed.id).attempts[0]!.args).toEqual(expect.arrayContaining(['approval_policy="on-request"', 'approvals_reviewer="user"']));
    // 영구 규칙은 없다. 「늘 허락」과 질문의 꼴은 받지 않고 물음은 남는다.
    await expect(chat.answer(allowed.id, { ask: ask.id, answer: "always" })).rejects.toThrow("한 번만 허락");
    await expect(chat.answer(allowed.id, { ask: ask.id, kind: "question", cancelled: true })).rejects.toThrow("그 꼴로");
    await chat.answer(allowed.id, { ask: ask.id, answer: "allow" });
    await expect(chat.answer(allowed.id, { ask: ask.id, answer: "deny" })).rejects.toThrow("이미 끝났거나");
    await rested(allowed.id);
    expect(reply(allowed.id).text).toContain("[결정:accept]");
    expect(reply(allowed.id).text).toContain("[응답:0×1]");
    expect(store.bot(owned.id)!.allowedTools).toEqual([]);
    expect(settledAsks(allowed.id)).toEqual(["answered"]);

    const denied = await asked("올려 줘 #approve #count", 1, owned);
    await chat.answer(denied.id, { ask: denied.asks[0]!.id, answer: "deny" });
    await rested(denied.id);
    expect(reply(denied.id).text).toContain("[결정:decline]");
    expect(reply(denied.id).text).toContain("[응답:0×1]");
  }, 60_000);

  test("승인을 요청하게 띄우는 것은 화면에서 허락받는 작업 수준뿐이고, 묻지 않는 봇에 온 승인은 카드 없이 거절한다", async () => {
    expect(reply(await ran("정책 #policy", owned)).text).toContain("[정책:on-request/user]");
    const quiet = newBot({ name: "조용한 코덱스", engine: "codex" });
    expect(reply(await ran("정책 #policy", quiet)).text).toContain("[정책:never/]");
    const plan = newBot({ name: "플랜 코덱스", engine: "codex", level: "read", ask: true });
    expect(reply(await ran("정책 #policy", plan)).text).toContain("[정책:never/]");
    const id = await ran("올려 줘 #approve #count", quiet);
    expect(reply(id).text).toContain("[결정:decline]");
    expect(reply(id).text).toContain("[응답:0×1]");
    expect(journal(runOf(id))).not.toContain('"relay.ask.open"');
  }, 60_000);

  test("파일 변경·추가 권한·다른 차례의 승인은 카드 없이 거절하고, app-server가 거둔 물음은 사라진다", async () => {
    const patch = await ran("고쳐 줘 #patch #count", owned);
    expect(reply(patch).text).toContain("[결정:decline]");
    expect(reply(patch).text).toContain('[응답:"patch-1"×1]');
    const perms = await ran("권한 줘 #perms #count", owned);
    expect(reply(perms).text).toContain("[권한:{}/turn]");
    const stray = await ran("올려 줘 #stray #count", owned);
    expect(reply(stray).text).toContain("[결정:decline]");
    for (const id of [patch, perms, stray]) expect(journal(runOf(id))).not.toContain('"relay.ask.open"');

    env.FAKE_AGENT_CANCEL = "1500";
    const { id, asks } = await asked("올려 줘 #resolved #count", 1, owned);
    await until(() => !runOf(id).activity?.asks?.length);
    await expect(chat.answer(id, { ask: asks[0]!.id, answer: "allow" })).rejects.toThrow("이미 끝났거나");
    await rested(id);
    expect(reply(id).text).toContain("[결정:거둠]");
    expect(reply(id).text).toContain("[응답:없음]");
    expect(settledAsks(id)).toEqual(["cli_cancelled"]);
  }, 60_000);

  test("전체 액세스의 비동기 질문은 중복 없이 열리고 답을 같은 차례에 더한다", async () => {
    const bot = newBot({ name: "전체 코덱스", engine: "codex", level: "full" });
    const picked = await asked("색을 골라 줘 #asyncinput #steer", 1, bot);
    expect(picked.asks[0]).toMatchObject({ kind: "question", questions: [{ question: "어느 색으로 할까요?", allowOther: true }] });
    await chat.answer(picked.id, pick(picked.asks[0]!, "o2"));
    await rested(picked.id);
    expect(reply(picked.id).text).toContain("빨강");
    expect(settledAsks(picked.id)).toEqual(["answered"]);
  }, 45_000);

  test("app-server가 보낸 질문에 문항 ID로 답하고, 건너뛰면 빈 답을 보낸다. 비밀 값을 묻는 질문은 열지 않는다", async () => {
    env.FAKE_AGENT_AFTER = "300";
    const picked = await asked("색을 골라 줘 #input #count", 1, owned);
    expect(picked.asks[0]).toMatchObject({
      kind: "question", tool: "request_user_input",
      questions: [{ id: "q1", header: "색", question: "어느 색으로 할까요?", allowOther: true, options: [{ id: "o1", label: "파랑", description: "차분한 색" }, { id: "o2", label: "빨강", description: "눈에 띄는 색" }] }],
    });
    expect(picked.asks[0]!.expiresAt! - picked.asks[0]!.at).toBe(QUESTION_MS);
    expect(journal(runOf(picked.id))).not.toContain("ui-1");
    await chat.answer(picked.id, pick(picked.asks[0]!, "o2"));
    await rested(picked.id);
    expect(reply(picked.id).text).toContain("[답:빨강]");
    expect(reply(picked.id).text).toContain('[응답:"ui-1"×1]');
    expect(settledAsks(picked.id)).toEqual(["answered"]);

    const skipped = await asked("색을 골라 줘 #input", 1, owned);
    await chat.answer(skipped.id, skip(skipped.asks[0]!));
    await rested(skipped.id);
    expect(reply(skipped.id).text).toContain("[답:없음]");
    expect(settledAsks(skipped.id)).toEqual(["cancelled"]);

    const secret = await ran("암호를 물어 줘 #secret #count", owned);
    expect(reply(secret).text).toContain("[답:없음]");
    expect(reply(secret).text).toContain("(Relay 안내)");
    expect(journal(runOf(secret))).not.toContain('"relay.ask.open"');
    expect(reply(secret).activity?.missedSteers).toBeUndefined();
  }, 60_000);
});
