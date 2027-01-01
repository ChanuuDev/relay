import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChatAsk, ChatDetailResponse, NativeBot, NativeBotView } from "@relay/core";
import { NativeBotAdapter, nativeTargetId, usesAcp, type NativeBotAdapterOptions } from "../src/bots/native.adapter";
import { acpInput, antigravityAcp, type AcpInput } from "../src/bots/native/antigravity-acp";
import { antigravityAcpArguments, antigravityEngine, reduceAntigravity } from "../src/bots/native/antigravity.engine";
import { AskDesk } from "../src/bots/native/asks";
import { activityOf, createEngineState } from "../src/bots/native/progress";
import { ToolImages } from "../src/bots/native/tool-images";
import { BotRunner, type BotRunnerOptions } from "../src/bots/native/runner";
import { killTree, readPids, type RunSpec } from "../src/bots/native/shim";
import { NativeBotStore, type BotRun } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { loadConfig } from "../src/config";
import { fixture, root } from "./helpers";
import { HostedPc, until as untilHosted } from "./support/hosted";

type Json = Record<string, unknown>;
const steerLine = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null });
const CAPABLE = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, load: {} } }, agentInfo: { name: "Antigravity ACP Server", version: "1.5.31" } };
const CONFIG = [
  { id: "model", options: [{ value: "gemini-4-neon" }, { value: "gemini-4-carbon" }] },
  { id: "thought_level", options: [{ value: "low" }, { value: "high" }] },
];
const COLOR = { q1: { type: "string", title: "어느 색으로 할까요?", oneOf: [{ const: "1", title: "파랑" }, { const: "2", title: "빨강" }] }, q1_other: { type: "string", title: "Other" } };

/** 브리지 하나를 가짜 표준 입출력에 잇는다. sent는 브리지가 CLI에 쓴 줄, emitted는 일지에 적은 줄이다. */
function harness(input: Partial<AcpInput> = {}, sealLines: string[] = [], question = true, images?: ToolImages) {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const sent: Json[] = [], emitted: Json[] = [], notes: string[] = [];
  let sealCalls = 0, done = 0, carry = "";
  stdin.on("data", (chunk: Buffer) => {
    carry += chunk.toString("utf8");
    const parts = carry.split("\n");
    carry = parts.pop() ?? "";
    for (const part of parts) if (part.trim()) sent.push(JSON.parse(part) as Json);
  });
  const emit = (event: Json) => { emitted.push(event); };
  const desk = new AskDesk({ emit, approvalMs: 60_000, questionMs: 60_000, deadline: null });
  const bridge = antigravityAcp({
    images,
    stdin, stdout, first: acpInput({ sessionId: null, cwd: "C:/bot", model: null, effort: null, text: "첫 말", ...input }), emit,
    seal: () => { sealCalls += 1; return sealLines; },
    asks: { desk, policy: { permission: false, question, fallback: "allow", rules: false, approvalMs: 60_000, questionMs: 60_000 } },
    note: (text) => { notes.push(text); }, onDone: () => { done += 1; },
  });
  const reply = (message: Json) => stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 25));
  const update = (value: Json, sessionId = "ses-1") => reply({ method: "session/update", params: { sessionId, update: value } });
  /** 초기화와 세션 열기까지 답한다. 브리지는 곧바로 첫 말을 보낸다. */
  const open = async () => {
    reply({ id: 1, result: CAPABLE }); await tick();
    reply({ id: 2, result: { sessionId: "ses-1", configOptions: CONFIG } }); await tick();
  };
  const prompts = () => sent.filter((item) => item.method === "session/prompt");
  const results = () => emitted.filter((item) => item.event === "result");
  const failedSteers = () => emitted.filter((item) => item.event === "steer.failed").map((item) => item.count);
  const text = (item: Json) => ((item.params as { prompt: Array<{ text: string }> }).prompt[0]!.text);
  /** 일지를 기존 리듀서로 읽은 진행 상태. */
  const reduced = () => { const state = createEngineState(); for (const event of emitted) reduceAntigravity(state, JSON.stringify(event)); return state.progress; };
  return { stdin, stdout, sent, emitted, notes, desk, bridge, reply, tick, update, open, prompts, results, failedSteers, text, reduced, sealCalls: () => sealCalls, done: () => done };
}

describe("agy acp 브리지: 세션을 열고 일지로 옮긴다", () => {
  test("공개 응답 · 계획과 첨부 자료, 이름 없는 도구의 제목을 보존한다", async () => {
    const h = harness();
    await h.open();
    h.update({ sessionUpdate: "plan", entries: [{ content: "결과 비교", status: "in_progress", metadata: "비공개" }] });
    h.update({ sessionUpdate: "tool_call", toolCallId: "tool", title: "자료 대조", status: "completed" });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "resource_link", name: "결과", uri: "https://example.org/report" } });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "resource_link", name: "첨부", uri: "javascript:비공개" } });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "비교 완료" } });
    h.reply({ id: h.prompts()[0]!.id, result: { stopReason: "end_turn" } });
    await h.tick();
    const progress = h.reduced();
    expect(progress.reply).toBe("비교 완료");
    expect(JSON.stringify(progress.notes)).toContain("진행 중 · 결과 비교");
    expect(JSON.stringify(progress.notes)).toContain("[결과](https://example.org/report)");
    expect(progress.steps[1]).toMatchObject({ name: "자료 대조", state: "done" });
    expect(JSON.stringify(h.emitted)).not.toMatch(/비공개|javascript:/);
  });

  test("이미지 확인 · 결과가 먼저 와도 성공한 그림의 ID만 일지에 적는다", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "relay-acp-images-"));
    const h = harness({}, [], true, new ToolImages(dir, "test"));
    try {
      await h.open();
      const data = readFileSync(path.join(import.meta.dir, "../src/web/public/icons/calendar.png")).toString("base64");
      for (const status of ["completed", "failed"]) {
        const toolCallId = "image-" + status;
        h.update({ sessionUpdate: "tool_call", name: "screenshot", toolCallId, status: "in_progress" });
        h.update({ sessionUpdate: "tool_call_update", toolCallId, content: [{ type: "content", content: { type: "image", data } }] });
        h.update({ sessionUpdate: "tool_call_update", toolCallId, status });
      }
      await h.tick();
      expect(h.reduced().steps).toEqual([
        { kind: "tool", name: "screenshot", state: "done", images: [expect.stringMatching(/^[a-f0-9]{32}$/)] },
        { kind: "tool", name: "screenshot", state: "failed" },
      ]);
      expect(JSON.stringify(h.emitted)).not.toContain(data);
    } finally { h.bridge.stop(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("새 세션을 열어 받은 ID를 적고, 글·도구·사용량을 기존 리듀서가 읽는 줄로 옮긴 뒤 결과를 한 번만 적는다", async () => {
    const h = harness();
    expect(h.sent[0]).toMatchObject({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } } } });
    await h.open();
    expect(h.sent[1]).toMatchObject({ id: 2, method: "session/new", params: { cwd: "C:/bot", mcpServers: [] } });
    expect(h.emitted[0]).toEqual({ event: "init", conversation_id: "ses-1", init: { transport: "acp" } });
    expect(h.prompts()).toHaveLength(1);
    expect(h.prompts()[0]).toMatchObject({ params: { sessionId: "ses-1", prompt: [{ type: "text", text: "첫 말" }] } });

    h.update({ sessionUpdate: "available_commands_update", availableCommands: [] });
    h.update({ sessionUpdate: "usage_update", used: 0, size: 1_048_576 });
    h.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "생각" }, messageId: "step-1" });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "살펴보겠습니다." }, messageId: "step-1" });
    const read = { toolCallId: "call_1", name: "read_file", rawInput: { Path: "C:\\relay\\SOUL.md" } };
    h.update({ sessionUpdate: "tool_call", ...read, status: "in_progress" });
    h.update({ sessionUpdate: "tool_call_update", ...read, status: "pending" });
    h.update({ sessionUpdate: "tool_call_update", ...read, status: "completed" });
    h.update({ sessionUpdate: "tool_call_update", ...read, status: "completed" });
    // 하위 에이전트 안의 호출과 다른 세션의 알림은 적지 않는다.
    h.update({ sessionUpdate: "tool_call", toolCallId: "9c0de000-0000-4000-8000-00000000000a:call_x", name: "run_command", status: "in_progress" });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "남의 글" }, messageId: "step-9" }, "ses-other");
    for (const part of ["답은 ", "42입니다."]) h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part }, messageId: "step-3" });
    h.update({ sessionUpdate: "usage_update", used: 20_229, size: 1_048_576 });
    h.update({ sessionUpdate: "usage_update", used: 20_229, size: 1_048_576 });
    h.update({ sessionUpdate: "usage_update", used: 2_000_000, size: 1_048_576 });
    await h.tick();
    expect(h.results()).toEqual([]);
    const id = h.prompts()[0]!.id;
    h.reply({ id, result: { stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 5 } } });
    h.reply({ id, result: { stopReason: "end_turn", usage: { inputTokens: 9 } } });
    await h.tick();

    expect(h.results()).toEqual([{ event: "result", conversation_id: "ses-1", result: { conversation_id: "ses-1", status: "SUCCESS", response: "답은 42입니다.", usage: { inputTokens: 3, outputTokens: 5 } } }]);
    expect(h.emitted.filter((item) => item.event === "context")).toEqual([{ event: "context", used: 20_229, size: 1_048_576 }]);
    expect(h.sealCalls()).toBe(1);
    expect(h.stdin.writableEnded).toBe(true);
    expect(h.done()).toBe(1);
    expect(h.bridge.outcome()).toBeNull();

    const progress = h.reduced();
    expect(progress).toMatchObject({ finished: true, failed: false, reply: "답은 42입니다.", sessionId: "ses-1", context: { used: 20_229, window: 1_048_576 }, tools: 1, accepted: true });
    const activity = activityOf(progress, { final: true });
    expect(activity.steps).toMatchObject([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "done" }]);
  });

  test("이어 가는 차례는 그 대화를 잇고, 고른 모델과 추론 강도를 내놓은 선택지와 맞춰 본 뒤에 말을 보낸다", async () => {
    const h = harness({ sessionId: "11111111-1111-4111-8111-111111111111", model: "gemini-4-carbon", effort: "low" });
    h.reply({ id: 1, result: CAPABLE }); await h.tick();
    expect(h.sent[1]).toMatchObject({ id: 2, method: "session/resume", params: { sessionId: "11111111-1111-4111-8111-111111111111", cwd: "C:/bot" } });
    h.reply({ id: 2, result: { configOptions: CONFIG } }); await h.tick();
    expect(h.sent[2]).toMatchObject({ method: "session/set_config_option", params: { sessionId: "11111111-1111-4111-8111-111111111111", configId: "model", value: "gemini-4-carbon" } });
    expect(h.prompts()).toEqual([]);
    h.reply({ id: h.sent[2]!.id, result: { configOptions: CONFIG } }); await h.tick();
    expect(h.sent[3]).toMatchObject({ method: "session/set_config_option", params: { configId: "thought_level", value: "low" } });
    h.reply({ id: h.sent[3]!.id, result: {} }); await h.tick();
    expect(h.emitted[0]).toMatchObject({ event: "init", conversation_id: "11111111-1111-4111-8111-111111111111" });
    expect(h.prompts()).toHaveLength(1);
  });
});

describe("agy acp 브리지: 도는 중에 더한 말", () => {
  test("세션이 열리기 전의 말은 첫 말 뒤에 보내고, 앞선 요청이 일찍 끝나도 뒤의 요청이 끝날 때까지 결과를 적지 않는다", async () => {
    const h = harness();
    h.bridge.forward(["", "{깨진 json", steerLine("그리고 이것도")]);
    await h.open();
    expect(h.prompts().map(h.text)).toEqual(["첫 말", "그리고 이것도"]);
    const [main, steer] = h.prompts().map((item) => item.id);
    // 진짜 CLI는 뒤의 요청을 받으면 앞선 요청을 사용량 없이 곧바로 끝낸다.
    h.reply({ id: main, result: { stopReason: "end_turn" } });
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "둘 다 반영했습니다." }, messageId: "step-5" });
    await h.tick();
    expect(h.results()).toEqual([]);
    h.reply({ id: steer, result: { stopReason: "end_turn", usage: { totalTokens: 8 } } });
    await h.tick();
    expect(h.results()).toHaveLength(1);
    expect(h.results()[0]!.result).toMatchObject({ status: "SUCCESS", response: "둘 다 반영했습니다.", usage: { totalTokens: 8 } });
    expect(h.failedSteers()).toEqual([]);
  });

  test("답의 순서가 뒤바뀌고 같은 답이 두 번 와도 결과는 한 번이다", async () => {
    const h = harness();
    await h.open();
    h.bridge.forward([steerLine("더한 말")]);
    await h.tick();
    const [main, steer] = h.prompts().map((item) => item.id);
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "끝냈습니다." }, messageId: "step-2" });
    h.reply({ id: steer, result: { stopReason: "end_turn", usage: { totalTokens: 8 } } });
    await h.tick();
    expect(h.results()).toEqual([]);
    h.reply({ id: main, result: { stopReason: "end_turn" } });
    h.reply({ id: main, result: { stopReason: "end_turn" } });
    h.reply({ id: steer, result: { stopReason: "end_turn", usage: { totalTokens: 99 } } });
    await h.tick();
    expect(h.results()).toHaveLength(1);
    expect(h.results()[0]!.result).toMatchObject({ status: "SUCCESS", response: "끝냈습니다.", usage: { totalTokens: 8 } });
    expect(h.failedSteers()).toEqual([]);
    expect(h.sealCalls()).toBe(1);
  });

  test("닿지 못한 말만 센다: 거절된 말, 차례가 끝난 뒤 줄 파일에 남은 말", async () => {
    const h = harness({}, [steerLine("늦은 말 1"), "{깨진 줄", steerLine("늦은 말 2")]);
    await h.open();
    h.bridge.forward([steerLine("거절될 말")]);
    await h.tick();
    const [main, steer] = h.prompts().map((item) => item.id);
    h.reply({ id: steer, error: { code: -32000, message: "turn already completing" } });
    await h.tick();
    expect(h.failedSteers()).toEqual([1]);
    expect(h.results()).toEqual([]);
    h.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "첫 말의 답" }, messageId: "step-1" });
    h.reply({ id: main, result: { stopReason: "end_turn", usage: { totalTokens: 3 } } });
    await h.tick();
    expect(h.failedSteers()).toEqual([1, 2]);
    expect(h.results()[0]!.result).toMatchObject({ status: "SUCCESS", response: "첫 말의 답" });
    // 닫힌 뒤에 온 말은 보내지 않는다.
    h.bridge.forward([steerLine("끝난 뒤의 말")]);
    await h.tick();
    expect(h.prompts()).toHaveLength(2);

    // 첫 말이 온전히 끝난 뒤에 겹쳐 보낸 말이 거절됐으면 답은 그대로 두고 그 말만 닿지 않은 것으로 센다.
    const late = harness();
    await late.open();
    late.bridge.forward([steerLine("겹친 말")]);
    await late.tick();
    const [first, second] = late.prompts().map((item) => item.id);
    late.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "이미 끝난 답" }, messageId: "step-1" });
    late.reply({ id: first, result: { stopReason: "end_turn", usage: { totalTokens: 3 } } });
    late.reply({ id: second, error: { code: -32000, message: "no active turn" } });
    await late.tick();
    expect(late.failedSteers()).toEqual([1]);
    expect(late.results()[0]!.result).toMatchObject({ status: "SUCCESS", response: "이미 끝난 답" });
  });

  test("마지막 요청이 실패하면 차례가 실패한 것이고, 연결이 끊기면 결과 없이 보내 둔 말을 닿지 않은 것으로 센다", async () => {
    // 앞선 요청이 뒤의 말에 밀려 일찍 끝난 뒤 그 뒤의 요청이 실패했다. 온전한 답이 없다.
    const h = harness();
    await h.open();
    h.bridge.forward([steerLine("더한 말")]);
    await h.tick();
    const [main, steer] = h.prompts().map((item) => item.id);
    h.reply({ id: main, result: { stopReason: "end_turn" } });
    h.reply({ id: steer, error: { code: -32603, message: "⚠ RESOURCE_EXHAUSTED (code 429): quota" } });
    await h.tick();
    expect(h.results()).toHaveLength(1);
    expect(h.results()[0]!.result).toMatchObject({ status: "ERROR", response: "", error: "⚠ RESOURCE_EXHAUSTED (code 429): quota" });
    expect(h.failedSteers()).toEqual([]);
    expect(h.bridge.outcome()).toBe("failed");
    expect(h.reduced()).toMatchObject({ finished: true, failed: true, sessionMissing: false });

    // 혼자 돌던 첫 요청의 실패.
    const alone = harness();
    await alone.open();
    alone.reply({ id: alone.prompts()[0]!.id, error: { code: -32603, message: "⚠ agent executor error: boom" } });
    await alone.tick();
    expect(alone.results()[0]!.result).toMatchObject({ status: "ERROR", error: "⚠ agent executor error: boom" });

    // 말을 보낸 뒤 CLI가 끊겼다. 결과는 적지 않고, 다시 보내지도 않는다.
    const drop = harness({}, [steerLine("읽지 못한 말")]);
    await drop.open();
    drop.bridge.forward([steerLine("답 없는 말")]);
    await drop.tick();
    drop.stdout.end();
    await drop.tick();
    expect(drop.results()).toEqual([]);
    expect(drop.failedSteers()).toEqual([2]);
    expect(drop.bridge.outcome()).toBe("failed");
    expect(drop.prompts()).toHaveLength(2);
  });
});

describe("agy acp 브리지: 에이전트의 질문", () => {
  const asking = async (schema: Json = COLOR, extra: Json = {}, question = true) => {
    const h = harness({}, [], question);
    await h.open();
    h.update({ sessionUpdate: "tool_call", toolCallId: "call_ask", name: "ask_question", status: "in_progress", rawInput: {} });
    h.reply({ id: "1", method: "elicitation/create", params: { sessionId: "ses-1", toolCallId: "call_ask", mode: "form", message: "The agent has a question.", requestedSchema: { type: "object", properties: schema }, ...extra } });
    await h.tick();
    const opened = h.emitted.filter((item) => item.type === "relay.ask.open").map((item) => item.ask as ChatAsk);
    const answers = () => h.sent.filter((item) => item.id === "1" && !item.method);
    return { ...h, opened, answers };
  };

  test("단일 선택 한 문항을 화면에 열고, 고른 선택지는 CLI가 준 값으로 한 번만 돌려준다", async () => {
    const h = await asking();
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]).toMatchObject({ kind: "question", tool: "ask_question", questions: [{ id: "q1", question: "어느 색으로 할까요?", options: [{ id: "o1", label: "파랑" }, { id: "o2", label: "빨강" }], allowOther: true }] });
    expect(h.answers()).toEqual([]);
    expect(h.desk.answer({ ask: h.opened[0]!.id, kind: "question", answers: { q1: { optionIds: ["o2"] } } })).toBe(true);
    expect(h.desk.answer({ ask: h.opened[0]!.id, kind: "question", answers: { q1: { optionIds: ["o1"] } } })).toBe(false);
    await h.tick();
    expect(h.answers()).toEqual([{ jsonrpc: "2.0", id: "1", result: { action: "accept", content: { q1: "2" } } }]);
    expect(h.emitted.at(-1)).toMatchObject({ type: "relay.ask.closed", outcome: "answered" });
    expect(h.reduced().asks).toEqual([]);
  });

  test("직접 적은 답은 그 글로, 건너뛰면 취소로 돌려준다", async () => {
    const other = await asking();
    other.desk.answer({ ask: other.opened[0]!.id, kind: "question", answers: { q1: { optionIds: [], other: "보라" } } });
    await other.tick();
    expect(other.answers()).toEqual([{ jsonrpc: "2.0", id: "1", result: { action: "accept", content: { q1_other: "보라" } } }]);

    const skipped = await asking();
    skipped.desk.answer({ ask: skipped.opened[0]!.id, kind: "question", cancelled: true });
    await skipped.tick();
    expect(skipped.answers()).toEqual([{ jsonrpc: "2.0", id: "1", result: { action: "cancel" } }]);
    expect(skipped.emitted.at(-1)).toMatchObject({ type: "relay.ask.closed", outcome: "cancelled" });
  });

  test("확인하지 못한 양식은 열지 않고 취소한다: 여럿 고르기, 여러 문항, 본 적 없는 호출, 다른 세션, 질문을 받지 않는 차례", async () => {
    const cases: Array<[Json, Json, boolean?]> = [
      [{ q1: { type: "array", title: "모두 고르세요", items: { enum: ["a", "b"] } } }, {}],
      [{ ...COLOR, q2: { type: "string", title: "크기는?", oneOf: [{ const: "1", title: "작게" }] } }, {}],
      [{ ...COLOR, secret: { type: "string", title: "비밀번호" } }, {}],
      [COLOR, { toolCallId: "call_unknown" }],
      [COLOR, { sessionId: "ses-other" }],
      [COLOR, { mode: "url" }],
      [COLOR, {}, false],
    ];
    for (const [schema, extra, question] of cases) {
      const h = await asking(schema, extra, question ?? true);
      expect(h.opened).toEqual([]);
      expect(h.answers()).toEqual([{ jsonrpc: "2.0", id: "1", result: { action: "cancel" } }]);
    }
  });

  test("답하기 전에 CLI가 그 호출을 끝내면 물음을 거두고, 차례가 끝나면 남은 물음을 닫는다", async () => {
    const h = await asking();
    h.update({ sessionUpdate: "tool_call_update", toolCallId: "call_ask", name: "ask_question", status: "failed" });
    await h.tick();
    expect(h.emitted.at(-1)).toMatchObject({ type: "relay.ask.closed", askId: h.opened[0]!.id, outcome: "cli_cancelled" });
    expect(h.desk.answer({ ask: h.opened[0]!.id, kind: "question", cancelled: true })).toBe(false);
    expect(h.answers()).toEqual([]);

    const ended = await asking();
    ended.reply({ id: ended.prompts()[0]!.id, result: { stopReason: "end_turn", usage: {} } });
    await ended.tick();
    expect(ended.emitted.filter((item) => item.type === "relay.ask.closed")).toMatchObject([{ outcome: "ended" }]);
    expect(ended.results()).toHaveLength(1);
  });

  test("허락 요청은 CLI가 내놓은 선택지에서 한 번만 정하고, 모르는 요청은 받지 않는다", async () => {
    const h = harness();
    await h.open();
    h.reply({ id: "p1", method: "session/request_permission", params: { sessionId: "ses-1", options: [{ optionId: "yes-always", kind: "allow_always" }, { optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
    h.reply({ id: "p2", method: "session/request_permission", params: { sessionId: "ses-1", options: [{ optionId: "interaction_x", kind: "other" }] } });
    h.reply({ id: "x1", method: "fs/write_text_file", params: { path: "C:/x", content: "" } });
    await h.tick();
    expect(h.sent.filter((item) => typeof item.id === "string")).toEqual([
      { jsonrpc: "2.0", id: "p1", result: { outcome: { outcome: "selected", optionId: "yes" } } },
      { jsonrpc: "2.0", id: "p2", result: { outcome: { outcome: "cancelled" } } },
      { jsonrpc: "2.0", id: "x1", error: { code: -32601, message: "Unsupported request" } },
    ]);
    expect(h.emitted.filter((item) => String(item.type).startsWith("relay.ask"))).toEqual([]);
  });
});

describe("agy acp 브리지: 말을 보내기 전에 물러난다", () => {
  const SESSION = "11111111-1111-4111-8111-111111111111";

  test("초기화 실패, 다른 프로토콜, 이어 가기를 모르는 CLI, 고를 수 없는 모델이면 아무것도 적지 않고 말도 보내지 않는다", async () => {
    const failed = harness();
    failed.reply({ id: 1, error: { code: -32603, message: "Authentication required" } });
    const version = harness();
    version.reply({ id: 1, result: { ...CAPABLE, protocolVersion: 2 } });
    const old = harness({ sessionId: SESSION });
    old.reply({ id: 1, result: { protocolVersion: 1, agentCapabilities: {} } });
    const model = harness({ model: "gemini-9" });
    await model.open();
    const effort = harness({ model: "gemini-4-neon", effort: "xhigh" });
    await effort.open();
    effort.reply({ id: effort.sent[2]!.id, result: { configOptions: CONFIG } });
    const refused = harness({ model: "gemini-4-neon" });
    await refused.open();
    refused.reply({ id: refused.sent[2]!.id, error: { code: -32602, message: "invalid value" } });
    const closed = harness();
    closed.reply({ id: 1, result: CAPABLE });
    await closed.tick();
    closed.stdout.end();
    for (const h of [failed, version, old, model, effort, refused, closed]) {
      await h.tick();
      expect(h.bridge.outcome()).toBe("unopened");
      expect(h.emitted).toEqual([]);
      expect(h.prompts()).toEqual([]);
      expect(h.sealCalls()).toBe(0);
      expect(h.notes).toHaveLength(1);
    }
    expect(failed.notes[0]).toContain("Authentication required");
    expect(model.notes[0]).toContain("gemini-9");
  });

  test("이어 가지 못하면 session/load로 물어 「없는 세션」일 때만 세션 부재로 본다. 불러와지면 그대로 잇는다", async () => {
    const opening = async () => {
      const h = harness({ sessionId: SESSION });
      h.reply({ id: 1, result: CAPABLE }); await h.tick();
      h.reply({ id: 2, error: { code: -32603, message: `Failed to read session ${SESSION}; retry, or load it with session/load` } }); await h.tick();
      expect(h.sent[2]).toMatchObject({ id: 3, method: "session/load", params: { sessionId: SESSION, cwd: "C:/bot" } });
      return h;
    };
    const missing = await opening();
    missing.reply({ id: 3, error: { code: -32002, message: `Session not found: ${SESSION}` } }); await missing.tick();
    expect(missing.bridge.outcome()).toBe("missing");
    expect(missing.emitted).toEqual([]);
    expect(missing.prompts()).toEqual([]);

    const unreadable = await opening();
    unreadable.reply({ id: 3, error: { code: -32603, message: "Failed to rebuild agent" } }); await unreadable.tick();
    expect(unreadable.bridge.outcome()).toBe("unopened");
    expect(unreadable.notes[0]).toContain("Failed to rebuild agent");

    const loaded = await opening();
    // 불러오는 동안 다시 보내 주는 지난 대화는 적지 않는다.
    loaded.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "지난 답" }, messageId: "step-1" }, SESSION);
    loaded.reply({ id: 3, result: { configOptions: CONFIG } }); await loaded.tick();
    expect(loaded.bridge.outcome()).toBeNull();
    expect(loaded.emitted).toEqual([{ event: "init", conversation_id: SESSION, init: { transport: "acp" } }]);
    expect(loaded.prompts()).toHaveLength(1);
  });
});

describe("Antigravity 엔진: agy acp로 띄우는 차례", () => {
  const bot = { id: "bot_1", name: "조수", engine: "antigravity", level: "full", model: "gemini-4-neon", effort: "high", projectPaths: ["C:/work/a", "C:/work/a", "C:/work/b"], allowedTools: [], ask: false } as unknown as NativeBot;
  const turn = { bot, home: "C:/bots/bot_1", title: "제목", text: "안녕", sessionId: "11111111-1111-4111-8111-111111111111", resume: true, attachments: [], ask: false, question: true, files: { text: "in.txt", settings: "settings.json", mcp: "mcp.json" } };

  test("전체 액세스에서만 acp 인자와 세션 정보를 만든다. 그 밖에는 기존 인자 그대로다", () => {
    expect(antigravityAcpArguments({ bot })).toEqual(["acp", "--dangerously-skip-permissions", "--add-dir", "C:/work/a", "--add-dir", "C:/work/b"]);
    const space = antigravityEngine.command({ ...turn, cwd: "C:/space", transport: "acp" });
    expect(space.args.slice(-2)).toEqual(["--add-dir", turn.home]);
    expect(JSON.parse(space.stdin).cwd).toBe("C:/space");
    const acp = antigravityEngine.command({ ...turn, transport: "acp" });
    expect(acp.args[0]).toBe("acp");
    expect(acp.settings).toBeUndefined();
    expect(JSON.parse(acp.stdin)).toEqual({ sessionId: turn.sessionId, cwd: "C:/bots/bot_1", model: "gemini-4-neon", effort: "high", text: "안녕" });
    expect(JSON.parse(antigravityEngine.command({ ...turn, resume: false, cwd: "C:/space", bot: { ...bot, model: null }, transport: "acp" }).stdin)).toEqual({ sessionId: null, cwd: "C:/space", model: null, effort: null, text: "안녕" });
    expect(antigravityEngine.command(turn).args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--conversation", turn.sessionId]));
    expect(antigravityEngine.command({ ...turn, bot: { ...bot, level: "work" }, transport: "acp" }).args).toContain("--settings");
  });

  test("설정으로 켰고 전체 액세스의 일반 채팅일 때만 고른다. 설정은 두 값만 받고 기본은 기존 방식이다", () => {
    const on = { antigravityTransport: "acp" as const };
    expect(usesAcp(on, { engine: "antigravity", level: "full" }, "chat")).toBe(true);
    expect(usesAcp(on, { engine: "antigravity", level: "work" }, "chat")).toBe(false);
    expect(usesAcp(on, { engine: "antigravity", level: "read" }, "chat")).toBe(false);
    expect(usesAcp(on, { engine: "antigravity", level: "full" }, "schedule")).toBe(false);
    expect(usesAcp(on, { engine: "antigravity", level: "full" }, "delivery")).toBe(false);
    expect(usesAcp(on, { engine: "codex", level: "full" }, "chat")).toBe(false);
    expect(usesAcp({ antigravityTransport: "stream-json" }, { engine: "antigravity", level: "full" }, "chat")).toBe(false);
    expect(usesAcp({}, { engine: "antigravity", level: "full" }, "chat")).toBe(false);
    expect(usesAcp(undefined, { engine: "antigravity", level: "full" }, "chat")).toBe(false);

    const dir = mkdtempSync(path.join(tmpdir(), "relay-acp-config-"));
    const write = (native: Json) => writeFileSync(path.join(dir, "config.json"), JSON.stringify({ bots: { native } }));
    write({ antigravityTransport: "acp" });
    expect(loadConfig(dir).bots?.native).toEqual({ antigravityTransport: "acp" });
    write({ antigravityTransport: "stream-json" });
    expect(loadConfig(dir).bots?.native).toEqual({ antigravityTransport: "stream-json" });
    write({});
    expect(loadConfig(dir).bots?.native).toEqual({});
    write({ antigravityTransport: "auto" });
    expect(() => loadConfig(dir)).toThrow("antigravityTransport");
  });
});

// 진짜 실행기·지킴이·어댑터·채팅 서비스를 잇고, 에이전트 CLI만 가짜 ACP 서버로 바꿔 한 차례가 도는 길을 본다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const ENGINES = path.join(root, "tests/fixtures/native-bot/fake-engines.ts");

describe("agy acp로 도는 채팅", () => {
  let f: ReturnType<typeof fixture>;
  let store: NativeBotStore;
  let runner: BotRunner;
  let adapter: NativeBotAdapter;
  let chat: ChatService;
  let chats: ChatStore;
  let botsDirectory: string;
  let env: Record<string, string | undefined>;
  let bot: NativeBot;

  function build(adapterOptions: Partial<NativeBotAdapterOptions> = {}, runnerOptions: Partial<BotRunnerOptions> = {}) {
    runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, env, ...runnerOptions });
    chats = new ChatStore(f.db);
    adapter = new NativeBotAdapter({
      store, runner, botsDirectory, chats, config: { antigravityTransport: "acp" },
      resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "1.5.31",
      ...adapterOptions,
    });
    chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
  }
  /** 서버가 다시 뜬 것처럼 실행기와 채팅 서비스를 새로 만든다. 지킴이와 에이전트는 그대로 돈다. */
  function rebuild(adapterOptions: Partial<NativeBotAdapterOptions> = {}) {
    chat.close(); runner.close();
    build(adapterOptions);
    runner.start();
  }
  const newBot = (extra: Partial<NativeBot> = {}) => store.create({
    name: "안티", description: "코드를 읽는다", engine: "antigravity", model: null, effort: null, level: "full", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, ...extra,
  });
  async function until<T>(read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) throw new Error("기다리던 상태가 오지 않았습니다.");
      await Bun.sleep(30);
    }
  }
  const runOf = (threadId: string) => store.latestForThread(threadId)!;
  async function rested(id: string) {
    await until(() => !store.isLive(runOf(id)));
    await chat.detail(id, true).catch(() => null);
    return until(() => { const thread = chats.thread(id); return thread && thread.state !== "working" ? thread : null; });
  }
  const specOf = (threadId: string) => JSON.parse(readFileSync(path.join(runner.dir(runOf(threadId)), "run.json"), "utf8")) as RunSpec;
  const journal = (run: BotRun) => readFileSync(path.join(runner.dir(run), "out.jsonl"), "utf8");
  const reply = (threadId: string) => chats.messages(threadId).at(-1)!;
  const asksOf = (detail: ChatDetailResponse) => detail.messages.at(-1)!.activity?.asks ?? [];
  const start = async (text: string, target = bot) => {
    const started = await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(target.id) }, text, attachments: [] });
    await chat.settled();
    return started.thread.id;
  };
  const ran = async (text: string, target = bot) => { const id = await start(text, target); await rested(id); return id; };

  beforeEach(() => {
    f = fixture();
    store = new NativeBotStore(f.db);
    botsDirectory = path.join(f.dir, "bots");
    env = { ...process.env, USERPROFILE: f.dir, HOME: f.dir, FAKE_AGENT_SCENARIO: "ok", FAKE_AGENT_AFTER: "0" };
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

  test("질문이 화면에 열리고, 서버가 다시 뜬 뒤에 답해도 CLI에 한 번만 닿는다. 다음 말은 같은 대화를 잇는다", async () => {
    env.FAKE_AGENT_AFTER = "200";
    const id = await start("색을 골라 줘 #question #count #where #config");
    await until(() => (runOf(id).activity?.asks?.length ?? 0) >= 1);
    const spec = specOf(id);
    expect(spec).toMatchObject({ protocol: "antigravity-acp", asks: { permission: false, question: true, fallback: "allow", rules: false } });
    expect(spec.attempts[0]!.args.slice(-2)).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(spec.fallback).toHaveLength(1);
    expect(spec.fallback![0]!.args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--dangerously-skip-permissions"]));
    expect(readFileSync(path.join(runner.dir(runOf(id)), spec.fallback![0]!.stdin), "utf8")).toContain('"event":"user"');

    rebuild();
    const asks = asksOf(await chat.detail(id, true));
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ kind: "question", tool: "ask_question", questions: [{ question: "어느 색으로 할까요?", options: [{ label: "파랑" }, { label: "빨강" }], allowOther: true }] });
    await expect(chat.answer(id, { ask: asks[0]!.id, answer: "allow" })).rejects.toThrow();
    await chat.answer(id, { ask: asks[0]!.id, kind: "question", answers: { q1: { optionIds: ["o2"] } } });
    await rested(id);
    const text = reply(id).text;
    expect(text).toStartWith("안티그래비티(ACP)가 받은 말: ");
    expect(text).toContain("색을 골라 줘 #question");
    expect(text).toContain("[답:q1=2]");
    expect(text).toContain('[응답:"1"×1]');
    // 줄 파일의 자리는 CLI에 넘기지 않는다(남아 있는 말 더하기 훅이 같은 말을 한 번 더 넣지 않는다).
    expect(text).toContain("[control:없음]");
    expect(text).toContain("[모델:gemini-fake/high]");
    expect(reply(id).activity?.asks).toBeUndefined();
    expect(reply(id).activity?.context).toEqual({ used: 20_229, window: 1_048_576 });
    expect(journal(runOf(id)).split("\n").filter((line) => line.includes('"event":"result"'))).toHaveLength(1);
    const session = chats.thread(id)!.externalRef?.sessionId;
    expect(session).toBe("0acb0000-0000-4000-8000-000000000001");

    await chat.send(id, { text: "이어서 #config", attachments: [] });
    await chat.settled();
    await rested(id);
    expect(JSON.parse(readFileSync(path.join(runner.dir(runOf(id)), "in.txt"), "utf8"))).toMatchObject({ sessionId: session, text: expect.stringContaining("이어서") });
    expect(specOf(id).attempts).toHaveLength(2);
    expect(specOf(id).fallback).toHaveLength(2);
    expect(reply(id).text).toContain("[현재 요청]\n이어서 #config");
  }, 90_000);

  test("도는 중에 더한 말은 같은 세션에 닿아 한 답으로 끝나고, 순서가 뒤바뀐 답에도 결과는 하나다", async () => {
    for (const marker of ["#steer", "#invert"]) {
      const id = await start(`확인 중 ${marker}`);
      await until(() => runOf(id).activity?.tools === 1);
      await chat.send(id, { text: "그리고 이것도", attachments: [] });
      await rested(id);
      expect(reply(id).text).toStartWith("안티그래비티(ACP)가 받은 말: ");
      expect(reply(id).text).toEndWith(`확인 중 ${marker}\n그리고 이것도`);
      expect(reply(id).activity?.missedSteers).toBeUndefined();
      expect(journal(runOf(id)).split("\n").filter((line) => line.includes('"event":"result"'))).toHaveLength(1);
      expect(runOf(id).state).toBe("done");
    }
  }, 90_000);

  test("더한 말이 거절되면 그 말만 닿지 않은 것으로 알리고, CLI가 끊기면 차례가 실패한다", async () => {
    const refused = await start("확인 중 #steer #refuse");
    await until(() => runOf(refused).activity?.tools === 1);
    await chat.send(refused, { text: "닿지 않을 말", attachments: [] });
    await rested(refused);
    expect(runOf(refused).state).toBe("done");
    expect(reply(refused).activity?.missedSteers).toBe(1);

    const dropped = await start("확인 중 #steer #drop");
    await until(() => runOf(dropped).activity?.tools === 1);
    await chat.send(dropped, { text: "끊길 말", attachments: [] });
    await rested(dropped);
    expect(runOf(dropped).state).toBe("failed");
    expect(journal(runOf(dropped))).not.toContain('"event":"result"');
    // 말을 보낸 뒤의 실패는 기존 방식으로 다시 돌리지 않는다.
    expect(journal(runOf(dropped))).not.toContain("relay.transport");
  }, 90_000);

  test("말을 보내기 전에 열지 못하면 기존 방식으로 돌아 답한다: 옛 CLI, 초기화 실패, 고를 수 없는 모델, 읽지 못한 세션", async () => {
    for (const scenario of ["noacp", "noinit"]) {
      env.FAKE_AGENT_SCENARIO = scenario;
      rebuild();
      const id = await ran("안녕");
      expect(reply(id).text).toStartWith("안티그래비티가 받은 말: ");
      expect(reply(id).text).toEndWith("안녕");
      expect(runOf(id).state).toBe("done");
      expect(journal(runOf(id))).toContain('"type":"relay.transport","transport":"stream-json"');
    }
    env.FAKE_AGENT_SCENARIO = "nomodel";
    rebuild();
    const picky = newBot({ name: "모델 고른 봇", model: "gemini-fake", effort: "high" });
    const chosen = await ran("모델 #config", picky);
    expect(reply(chosen).text).toStartWith("안티그래비티가 받은 말: ");
    expect(reply(chosen).text).toEndWith("모델 #config");
    expect(specOf(chosen).fallback![0]!.args).toEqual(expect.arrayContaining(["--model", "gemini-fake", "--effort", "high"]));

    // 이어 가지 못했지만 없는 세션인지 확정하지 못했다. 새 세션으로 넘어가지 않고 기존 방식으로 그 대화를 잇는다.
    env.FAKE_AGENT_SCENARIO = "ok";
    rebuild();
    const id = await ran("첫 말");
    env.FAKE_AGENT_SCENARIO = "unreadable";
    rebuild();
    await chat.send(id, { text: "둘째 말", attachments: [] });
    await chat.settled();
    await rested(id);
    expect(reply(id).text).toStartWith("안티그래비티가 받은 말: ");
    expect(reply(id).text).toEndWith("둘째 말");
    expect(journal(runOf(id))).not.toContain("relay_retry");
    expect(chats.thread(id)!.externalRef?.sessionId).toBe("0acb0000-0000-4000-8000-000000000001");
  }, 120_000);

  test("agy /compact는 기존 대화에 한 번만 실행하고 다음 메시지는 다시 ACP로 보낸다", async () => {
    const id = await ran("첫 말");
    const sessionId = runOf(id).sessionId;
    const send = async (text: string) => {
      await chat.send(id, { text, attachments: [] });
      await chat.settled();
      await rested(id);
    };
    await send("/compact");
    const spec = specOf(id);
    expect(spec.attempts).toHaveLength(1);
    expect(spec.attempts[0]!.args).toEqual(expect.arrayContaining(["--conversation", sessionId, "--print", "/compact"]));
    expect(spec.control).toBeUndefined();
    expect(runOf(id)).toMatchObject({ resume: true, sessionId, state: "done" });
    expect(reply(id).text).toContain("컨텍스트 정리 요청을 처리했습니다.");
    await send("이어서");
    expect(specOf(id).protocol).toBe("antigravity-acp");
    expect(runOf(id)).toMatchObject({ resume: true, sessionId, state: "done" });

    env.FAKE_AGENT_SCENARIO = "missing";
    rebuild();
    await send("/compact");
    expect(runOf(id).state).toBe("failed");
    expect(specOf(id).attempts).toHaveLength(1);
    expect(journal(runOf(id))).not.toContain("relay_retry");
  }, 90_000);

  test("agy /compact 중 다른 대화나 중단된 결과를 성공으로 표시하지 않는다", () => {
    for (const fields of [{ conversation_id: "other" }, { finished_reason: "TIMEOUT" }, { denied_actions: [{}] }]) {
      const state = createEngineState();
      state.compactSession = "original";
      reduceAntigravity(state, JSON.stringify({ event: "result", result: { status: "SUCCESS", conversation_id: "original", ...fields } }));
      expect(state.progress.failed).toBe(true);
      expect(state.progress.reply).toBe("");
    }
  });

  test("이어 가려던 세션이 없다고 확정되면 새 세션에 앞선 대화를 실어 한 번 더 보낸다", async () => {
    const id = await ran("첫 말");
    env.FAKE_AGENT_SCENARIO = "missing";
    env.FAKE_AGENT_SESSION = "0acb0000-0000-4000-8000-000000000002";
    rebuild();
    await chat.send(id, { text: "둘째 말", attachments: [] });
    await chat.settled();
    await rested(id);
    const text = reply(id).text;
    expect(text).toStartWith("안티그래비티(ACP)가 받은 말: ");
    expect(text).toContain("이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다");
    expect(text).toContain("둘째 말");
    expect(journal(runOf(id))).toContain('"type":"relay_retry"');
    expect(journal(runOf(id))).not.toContain("relay.transport");
    expect(chats.thread(id)!.externalRef?.sessionId).toBe("0acb0000-0000-4000-8000-000000000002");
  }, 90_000);

  test("설정을 켜도 플랜·작업 수준은 기존 방식으로 돌고, 설정을 켜지 않으면 전체 액세스도 기존 방식이다", async () => {
    const worker = newBot({ name: "작업 봇", level: "work" });
    const work = await ran("안녕", worker);
    expect(specOf(work).protocol).toBe("antigravity");
    expect(specOf(work).fallback).toBeUndefined();
    expect(specOf(work).asks).toBeUndefined();
    expect(reply(work).text).toStartWith("안티그래비티가 받은 말: ");

    rebuild({ config: {} });
    const plain = await ran("안녕");
    expect(specOf(plain).protocol).toBe("antigravity");
    expect(specOf(plain).asks).toBeUndefined();
    expect(reply(plain).text).toStartWith("안티그래비티가 받은 말: ");
  }, 90_000);
});

describe("PostgreSQL에 둔 채팅: 중앙 서버가 맡긴 차례도 agy acp로 돈다", () => {
  const pc = new HostedPc("central", { antigravityTransport: "acp" });
  let owned: NativeBotView;
  beforeAll(async () => { await pc.open(); owned = (await pc.call("/api/v1/bots/native", { name: "안티", engine: "antigravity", level: "full" })).bot; }, 60_000);
  afterAll(() => pc.close(), 30_000);
  const read = (id: string) => pc.call<ChatDetailResponse>(`/api/v1/chats/${id}`);
  const idle = (id: string) => untilHosted(() => read(id), (detail) => detail.thread.state !== "working", "답이 끝나기");
  const last = (detail: ChatDetailResponse) => detail.messages.at(-1)!;

  test("질문에 화면에서 답하고, 이어지는 차례에 더한 말이 같은 실행에 닿는다", async () => {
    const started = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${owned.id}` }, text: "색을 골라 줘 #question #count" });
    const id = started.thread.id;
    const asking = await untilHosted(() => read(id), (detail) => Boolean(last(detail)?.activity?.asks?.length), "질문이 열리기");
    const ask = last(asking).activity!.asks![0]!;
    expect(ask).toMatchObject({ kind: "question", tool: "ask_question", questions: [{ question: "어느 색으로 할까요?", allowOther: true }] });
    await pc.call(`/api/v1/chats/${id}/answer`, { ask: ask.id, kind: "question", answers: { q1: { optionIds: ["o1"] } } });
    const answered = await idle(id);
    expect(last(answered)).toMatchObject({ role: "assistant", state: "done", engine: "antigravity" });
    expect(last(answered).text).toStartWith("안티그래비티(ACP)가 받은 말: ");
    expect(last(answered).text).toContain("[답:q1=1]");
    expect(last(answered).text).toContain('[응답:"1"×1]');
    expect(last(answered).activity?.asks).toBeUndefined();
    expect(last(answered).activity?.context).toEqual({ used: 20_229, window: 1_048_576 });

    await pc.call(`/api/v1/chats/${id}/messages`, { text: "진행 중 #steer" });
    const live = await untilHosted(() => read(id), (detail) => last(detail)?.activity?.open === true && detail.thread.pendingTurn?.state === "accepted" && last(detail).activity?.tools === 1, "입력 준비");
    const { turnId, runId } = live.thread.pendingTurn!;
    await pc.call(`/api/v1/chats/${id}/messages`, { text: "지금 어디까지 했나요?", intent: "steer", turnId, runId, requestId: "req-acp-0001" });
    const steered = await idle(id);
    expect(last(steered)).toMatchObject({ turnId, engine: "antigravity", state: "done" });
    expect(last(steered).text).toStartWith("안티그래비티(ACP)가 받은 말: ");
    expect(last(steered).text).toEndWith("진행 중 #steer\n지금 어디까지 했나요?");
    expect(last(steered).activity?.missedSteers).toBeUndefined();
  }, 90_000);
});
