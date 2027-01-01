import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { askQuestion, type AskDesk, type AskReply, type RunAsks } from "./asks";
import { isRecord, numberOf, planText, textOf } from "./progress";

/**
 * 지킴이가 `agy acp`(Agent Client Protocol, 표준 입출력의 JSON-RPC)와 말을 주고받는다. agy 1.5.31에서 확인했다.
 *
 * 전체 액세스의 일반 채팅에서, 설정으로 켰을 때만 쓴다. 그 밖의 차례는 기존 stream-json 방식 그대로다.
 * - 일지에는 기존 리듀서가 읽는 꼴(`init`·`step_update`·`result`)로 옮겨 적는다. 최종 답은 `result.response`에 한 번만 적는다.
 * - 에이전트의 질문(`elicitation/create`)은 그 세션의 `ask_question` 호출에 딸린 단일 선택 한 문항만 화면에 연다. 그 밖의 꼴은 열지 않고 취소로 답한다.
 * - 도는 중에 더한 말은 같은 세션에 `session/prompt`를 하나 더 보낸다. 앞선 요청은 곧바로(사용량 없이) 끝나고 뒤의 요청이 차례를 잇는다.
 *   그래서 보낸 요청이 모두 끝났을 때만 차례가 끝난 것으로 본다.
 * - 사용자의 말을 보내기 전에 열지 못했으면(초기화 실패, 기능 없음, 고른 모델을 정하지 못함) 아무것도 적지 않고 물러난다. 지킴이가 기존 방식으로 돌린다.
 *   말을 보낸 뒤에는 무슨 일이 있어도 다시 보내지 않는다.
 * - 이어 가려던 세션이 없다는 것은 `session/load`가 「없다」(-32002)고 답할 때만 확정한다. 그때만 지킴이가 새 세션으로 한 번 더 돌린다.
 */

type Json = Record<string, unknown>;

/** 실행기가 표준 입력 파일에 적어 주는 것. sessionId가 있으면 그 대화를 잇고, 없으면 새 대화를 연다. */
export type AcpInput = { sessionId: string | null; cwd: string; model: string | null; effort: string | null; text: string };

export const acpInput = (input: AcpInput): string => `${JSON.stringify(input)}\n`;

/** unopened: 말을 보내기 전에 열지 못했다(기존 방식으로 돌려도 된다) · missing: 이어 가려던 세션이 없다 · failed: 말을 보낸 뒤 끊겼거나 실패했다. */
export type AcpOutcome = "unopened" | "missing" | "failed" | null;

export type AcpOptions = {
  images?: import("./tool-images").ToolImages;
  stdin: Writable;
  stdout: Readable;
  /** 표준 입력 파일의 글(`acpInput`). */
  first: string;
  /** 일지에 적을 줄 하나. */
  emit: (event: Json) => void;
  /** 줄 파일의 이름을 바꿔 닫고, 아직 읽지 않은 줄을 돌려준다. 차례가 끝날 때 한 번 불린다. */
  seal: () => string[];
  /** 물음을 지킴이가 맡는 실행에서만 준다. 없으면 질문을 열지 않고 취소로 답한다. */
  asks?: { desk: AskDesk; policy: RunAsks };
  /** 열지 못한 까닭처럼 일지에 적지 않는 말(오류 출력 파일에 남긴다). */
  note?: (text: string) => void;
  /** 더 할 일이 없다. 표준 입력을 닫았는데도 CLI가 남아 있으면 끝내 달라는 뜻이다. */
  onDone?: () => void;
};

const QUESTION_TOOL = "ask_question";
const SESSION_NOT_FOUND = -32002;
const MAX_TEXT = 200_000;

/** 답변에 명시적으로 첨부한 자료만 링크한다. 본문이나 인증 정보를 일지에 복사하지 않는다. */
function resourceLink(content: Json): string | null {
  if (typeof content.uri !== "string") return null;
  try {
    const url = new URL(content.uri);
    if (url.username || url.password) return null;
    const name = (textOf(content.name) ?? "첨부 자료").replace(/[\[\]\\\r\n]/g, " ");
    const target = url.protocol === "file:" && !url.hostname ? encodeURI(fileURLToPath(url).replaceAll("\\", "/"))
      : url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    return target ? `[${name}](${target.replaceAll("(", "%28").replaceAll(")", "%29")})` : null;
  } catch { return null; }
}

function steerText(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { message?: { content?: Array<{ text?: unknown }> } };
    const text = parsed?.message?.content?.[0]?.text;
    return typeof text === "string" && text.trim() ? text : null;
  } catch { return null; }
}

/** `session/new`·`session/set_config_option`이 알려 준 선택지에서 그 값이 있는지 본다. */
function offers(options: unknown, id: string, value: string): boolean {
  const option = Array.isArray(options) ? options.filter(isRecord).find((item) => item.id === id) : null;
  return Boolean(option && Array.isArray(option.options) && option.options.some((item) => isRecord(item) && item.value === value));
}

type Form = { key: string; other: string | null; consts: string[]; question: NonNullable<ReturnType<typeof askQuestion>> };

/** 질문의 양식에서 단일 선택 한 문항을 읽는다. 그 밖의 꼴(여러 문항, 여럿 고르기, 선택지 없는 문항 밖의 입력)은 null이다. */
function formOf(schema: unknown): Form | null {
  const properties = isRecord(schema) && schema.type === "object" && isRecord(schema.properties) ? schema.properties : null;
  if (!properties) return null;
  const keys = Object.keys(properties);
  const asked = keys.filter((key) => !key.endsWith("_other"));
  if (asked.length !== 1) return null;
  const key = asked[0]!, field = properties[key], otherKey = `${key}_other`;
  if (keys.some((name) => name !== key && name !== otherKey) || !isRecord(field) || field.type !== "string") return null;
  const choices = Array.isArray(field.oneOf) ? field.oneOf : [];
  if (!choices.every((item) => isRecord(item) && typeof item.const === "string")) return null;
  const other = isRecord(properties[otherKey]) && (properties[otherKey] as Json).type === "string" ? otherKey : null;
  const listed = (choices as Json[]).map((item) => ({ label: textOf(item.title) ?? String(item.const) }));
  const question = askQuestion({ question: field.title, options: listed, allowOther: Boolean(other) });
  return question ? { key, other, consts: (choices as Json[]).map((item) => String(item.const)), question } : null;
}

export function antigravityAcp(options: AcpOptions): { forward: (lines: string[]) => void; outcome: () => AcpOutcome; stop: () => void } {
  const { stdin, emit, asks } = options;
  const input = JSON.parse(options.first) as AcpInput;
  let seq = 10, sessionId = "", outcome: AcpOutcome = null;
  let opened = false, prompted = false, finished = false, sealed = false, broken = false;
  /** 보낸 `session/prompt` 가운데 아직 답이 오지 않은 것. 보내기 전에 적는다. */
  const inFlight = new Map<number, "main" | "steer">();
  /** 세션이 열리기 전에 온 더한 말. */
  const waiting: string[] = [];
  /** 사용량과 함께 끝났거나 혼자 돌다 끝난 요청이 있다(뒤의 요청에 밀려 일찍 끝난 것이 아니다). */
  let completed = false;
  let lastError: string | null = null;
  let usage: Json | null = null;
  let context = "";
  /** 걸음의 번호. 글 한 덩이와 도구 호출 하나가 각각 걸음이다. */
  const steps = new Map<string, number>();
  const stepOf = (key: string) => { if (!steps.has(key)) steps.set(key, steps.size); return steps.get(key)!; };
  const tools = new Map<string, { name: string; ended: boolean; location?: string; pictures?: unknown[] }>();
  let message: { key: string; text: string } | null = null;
  let reply = "";
  /** CLI가 준 요청 번호로 화면의 물음을 찾는다. */
  const byCall = new Map<string, string>();

  stdin.on("error", () => { broken = true; });
  const gone = () => broken || stdin.destroyed || stdin.writableEnded;
  const send = (payload: Json): boolean => { if (gone()) return false; stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`); return true; };
  const step = (update: Json) => emit({ event: "step_update", step_update: { conversation_id: sessionId, ...update } });

  const endMessage = () => {
    if (!message) return;
    step({ step_index: stepOf(message.key), state: "DONE", step_type: "agent_response" });
    if (message.text.trim()) reply = message.text.trim();
    message = null;
  };

  const leave = () => { if (!gone()) stdin.end(); options.onDone?.(); };

  /** 말을 보내기 전에 물러난다. 일지에는 아무것도 적지 않는다. */
  const retreat = (kind: "unopened" | "missing", why: string) => {
    if (finished) return;
    finished = true;
    outcome = kind;
    asks?.desk.end();
    options.note?.(kind === "missing" ? `이어 갈 Antigravity 세션이 없습니다: ${why}` : `agy acp를 열지 못했습니다: ${why}`);
    leave();
  };

  const missed = (extra = 0) => {
    const leftover = sealed ? 0 : (sealed = true, options.seal().filter((line) => steerText(line) !== null).length);
    const count = waiting.length + leftover + extra;
    waiting.length = 0;
    if (count > 0) emit({ event: "steer.failed", count });
  };

  /** 차례가 끝났다. 줄 파일을 닫고 남은 줄까지 센 뒤 결과를 한 번만 적는다. */
  const finish = (error: string | null) => {
    if (finished) return;
    finished = true;
    asks?.desk.end();
    missed();
    endMessage();
    if (error) outcome = "failed";
    emit({ event: "result", conversation_id: sessionId, result: {
      conversation_id: sessionId, status: error ? "ERROR" : "SUCCESS", response: error ? "" : reply,
      ...(usage ? { usage } : {}), ...(error ? { error } : {}),
    } });
    leave();
  };

  const prompt = (kind: "main" | "steer", text: string) => {
    const id = ++seq;
    inFlight.set(id, kind);
    if (!send({ id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } })) {
      inFlight.delete(id);
      if (kind === "steer") emit({ event: "steer.failed", count: 1 });
    }
  };

  const forward = (lines: string[]) => {
    for (const line of lines) { const text = steerText(line); if (text !== null) waiting.push(text); }
    if (!prompted || finished) return;
    while (waiting.length) prompt("steer", waiting.shift()!);
  };

  const start = () => {
    opened = true;
    emit({ event: "init", conversation_id: sessionId, init: { transport: "acp" } });
    prompted = true;
    prompt("main", input.text);
    forward([]);
  };

  /** 고른 모델과 추론 강도를 차례로 정한다. CLI가 내놓지 않은 값이면 말을 보내기 전에 물러난다. */
  let configOptions: unknown = null;
  const configure = (stage: "model" | "effort") => {
    if (stage === "model" && input.model) {
      if (!offers(configOptions, "model", input.model)) return retreat("unopened", `모델 ${input.model}을(를) 고를 수 없습니다.`);
      send({ id: 4, method: "session/set_config_option", params: { sessionId, configId: "model", value: input.model } });
      return;
    }
    if (input.model && input.effort) {
      if (!offers(configOptions, "thought_level", input.effort)) return retreat("unopened", `추론 강도 ${input.effort}을(를) 고를 수 없습니다.`);
      send({ id: 5, method: "session/set_config_option", params: { sessionId, configId: "thought_level", value: input.effort } });
      return;
    }
    start();
  };

  const openSession = () => send(input.sessionId
    ? { id: 2, method: "session/resume", params: { sessionId: input.sessionId, cwd: input.cwd, mcpServers: [] } }
    : { id: 2, method: "session/new", params: { cwd: input.cwd, mcpServers: [] } });

  /** CLI가 클라이언트에 묻는 요청 하나에 답한다. */
  const serve = (id: unknown, method: unknown, params: Json) => {
    const answer = (result: Json) => !finished && send({ id, result });
    if (method === "elicitation/create") {
      const callId = textOf(params.toolCallId);
      const form = asks?.policy.question && params.mode === "form" && params.sessionId === sessionId && callId && tools.get(callId)?.name === QUESTION_TOOL && !tools.get(callId)!.ended
        ? formOf(params.requestedSchema) : null;
      if (!asks || !form || !callId) {
        answer({ action: "cancel" });
        if (asks?.policy.question) emit({ type: "relay.ask.unsupported", tool: QUESTION_TOOL });
        return;
      }
      const sendReply = (replyTo: AskReply) => {
        if (replyTo.kind !== "question" || !("answers" in replyTo)) return answer({ action: "cancel" });
        const picked = replyTo.answers[form.question.id]!;
        if (picked.other !== undefined) return form.other ? answer({ action: "accept", content: { [form.other]: picked.other } }) : answer({ action: "cancel" });
        // 답은 선택지의 ID로 받고, CLI에는 CLI가 준 값을 돌려준다. 화면에 보인 글은 믿지 않는다.
        const at = form.question.options.findIndex((option) => option.id === picked.optionIds[0]);
        return at >= 0 ? answer({ action: "accept", content: { [form.key]: form.consts[at]! } }) : answer({ action: "cancel" });
      };
      byCall.set(callId, asks.desk.ask({ kind: "question", tool: QUESTION_TOOL, questions: [form.question] }, sendReply, callId));
      return;
    }
    if (method === "session/request_permission") {
      // 전체 액세스에서는 CLI가 스스로 허락하므로 오지 않는 요청이다. 오면 CLI가 내놓은 선택지에서 한 번만 정한다.
      const want = asks?.policy.fallback === "allow" ? "allow_once" : "reject_once";
      const option = (Array.isArray(params.options) ? params.options.filter(isRecord) : []).find((item) => item.kind === want && typeof item.optionId === "string");
      answer({ outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } });
      return;
    }
    send({ id, error: { code: -32601, message: "Unsupported request" } });
  };

  const update = (params: Json) => {
    if (!opened || params.sessionId !== sessionId || !isRecord(params.update)) return;
    const event = params.update, kind = event.sessionUpdate;
    if (kind === "plan") {
      const text = planText(event.entries);
      if (text) { endMessage(); emit({ event: "plan", text }); }
      return;
    }
    if (kind === "agent_message_chunk") {
      const content = event.content;
      if (!isRecord(content)) return;
      if (content.type === "resource_link") {
        const link = resourceLink(content);
        if (!link) return;
        endMessage();
        step({ step_index: stepOf(`resource:${steps.size}`), state: "DONE", step_type: "agent_response", text_delta: link });
        reply = link;
        return;
      }
      if (content.type === "image") {
        const ids = options.images?.blocks([content]);
        if (!ids?.length) return;
        endMessage();
        step({ step_index: stepOf(`image:${steps.size}`), state: "DONE", step_type: "agent_image", image_ids: ids });
        return;
      }
      const text = content.type === "text" && typeof content.text === "string" ? content.text : "";
      if (!text) return;
      const key = `message:${textOf(event.messageId) ?? "one"}`;
      if (message && message.key !== key) endMessage();
      message ??= { key, text: "" };
      if (message.text.length < MAX_TEXT) message.text += text;
      step({ step_index: stepOf(key), state: "ACTIVE", step_type: "agent_response", text_delta: text });
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = textOf(event.toolCallId);
      if (!callId) return;
      // 하위 에이전트 안의 호출(`<다른 세션>:<호출>`)은 걸음으로 적지 않는다.
      const owner = /^([0-9a-f]{8}-[0-9a-f-]{27}):/i.exec(callId)?.[1];
      if (owner && owner.toLowerCase() !== sessionId.toLowerCase()) return;
      const known = tools.get(callId);
      const ended = event.status === "completed" || event.status === "failed";
      if (known?.ended) return;
      const name = textOf(event.name) ?? known?.name ?? (event.kind === "read" ? "read_file" : textOf(event.title) ?? "도구");
      const location = (Array.isArray(event.locations) && isRecord(event.locations[0]) ? textOf(event.locations[0].path) : null) ?? known?.location;
      // 결과 블록과 완료 알림이 따로 오기도 한다. 실패하면 보관하지 않는다.
      const pictures = Array.isArray(event.content) ? event.content.filter(item => isRecord(item)
        && (item.type === "image" || (item.type === "content" && isRecord(item.content) && item.content.type === "image"))).slice(0, 16) : [];
      const content = pictures.length ? pictures : known?.pictures;
      tools.set(callId, ended ? { name, ended } : { name, ended, location, pictures: content });
      if (known && !ended) return;
      endMessage();
      const parameters = { ...(location && name === "read_file" ? { Path: location } : {}), ...(isRecord(event.rawInput) ? event.rawInput : {}) };
      const ids = event.status === "completed" ? options.images?.blocks(content) : undefined;
      step({ step_index: stepOf(`tool:${callId}`), state: ended ? (event.status === "failed" ? "ERROR" : "DONE") : "ACTIVE", step_type: "tool", tool_name: name,
        tool_info: { name, parameters }, ...(ids?.length ? { image_ids: ids } : {}) });
      // 답 없이 그 호출이 끝났다(CLI가 스스로 거뒀다). 그 물음은 더 답할 수 없다.
      if (ended && byCall.has(callId)) asks?.desk.withdrawTool(callId);
      return;
    }
    if (kind === "usage_update") {
      const used = numberOf(event.used), size = numberOf(event.size);
      if (used === null || size === null || used <= 0 || size <= 0 || used > size) return;
      const next = `${used}/${size}`;
      if (next === context) return;
      context = next;
      emit({ event: "context", used, size });
    }
  };

  /** 보낸 요청 하나가 끝났다. 남은 요청이 없으면 차례가 끝난 것이다. */
  const settle = (kind: "main" | "steer", result: Json | null, error: Json | null) => {
    const others = inFlight.size;
    if (error) {
      const text = textOf(error.message) ?? "Antigravity 요청이 실패했습니다.";
      // 앞선 요청이 아직 도는 중에 거절된 더한 말은 닿지 않은 것이다. 차례는 그대로 간다.
      if (kind === "steer" && (others > 0 || completed)) { emit({ event: "steer.failed", count: 1 }); if (!others) finish(null); return; }
      lastError = text;
      if (!others) finish(text);
      return;
    }
    if (isRecord(result?.usage)) { usage = result!.usage as Json; completed = true; }
    else if (!others) completed = true;
    if (!others) finish(completed ? null : lastError ?? "에이전트가 답을 끝내지 못했습니다.");
  };

  const reader = createInterface({ input: options.stdout });
  reader.on("line", (line) => {
    if (finished) return;
    let msg: Json;
    try { msg = JSON.parse(line) as Json; } catch { return; }
    if (!isRecord(msg)) return;
    const { method, id } = msg;
    const result = isRecord(msg.result) ? msg.result : null, error = isRecord(msg.error) ? msg.error : null;
    const params = isRecord(msg.params) ? msg.params : {};
    if (method && id != null) {
      try { serve(id, method, params); } catch { send({ id, error: { code: -32603, message: "Request failed" } }); }
      return;
    }
    if (method === "session/update") { try { update(params); } catch { /* 읽지 못한 알림 하나로 멈추지 않는다 */ } return; }
    if (method || typeof id !== "number") return;
    if (inFlight.has(id)) { const kind = inFlight.get(id)!; inFlight.delete(id); settle(kind, result, error); return; }
    if (prompted) return;
    const why = error ? textOf(error.message) ?? "알 수 없는 오류" : "";
    if (id === 1) {
      const capabilities = isRecord(result?.agentCapabilities) ? result!.agentCapabilities as Json : {};
      const sessions = isRecord(capabilities.sessionCapabilities) ? capabilities.sessionCapabilities : {};
      if (error || result?.protocolVersion !== 1) return retreat("unopened", error ? why : "프로토콜 버전이 다릅니다.");
      if (input.sessionId && !isRecord(sessions.resume)) return retreat("unopened", "이 CLI는 세션 이어 가기(session/resume)를 지원하지 않습니다.");
      openSession();
    } else if (id === 2) {
      if (error) {
        // 이어 가지 못한 까닭이 「없는 세션」인지는 session/load로 확정한다. 그 밖의 실패는 열지 못한 것이다.
        if (!input.sessionId) return retreat("unopened", why);
        lastError = why;
        send({ id: 3, method: "session/load", params: { sessionId: input.sessionId, cwd: input.cwd, mcpServers: [] } });
        return;
      }
      sessionId = input.sessionId ?? textOf(result?.sessionId) ?? "";
      if (!sessionId) return retreat("unopened", "세션 ID를 받지 못했습니다.");
      configOptions = result?.configOptions ?? null;
      configure("model");
    } else if (id === 3) {
      if (error) return retreat(error.code === SESSION_NOT_FOUND ? "missing" : "unopened", error.code === SESSION_NOT_FOUND ? why : `${lastError ?? ""} / ${why}`);
      // 세션은 있었다. 불러오며 다시 보내 준 지난 대화는 적지 않았다(아직 열기 전이다).
      lastError = null;
      sessionId = input.sessionId!;
      configOptions = result?.configOptions ?? null;
      configure("model");
    } else if (id === 4 || id === 5) {
      if (error) return retreat("unopened", `${id === 4 ? "모델" : "추론 강도"}을 정하지 못했습니다: ${why}`);
      if (Array.isArray(result?.configOptions)) configOptions = result!.configOptions;
      if (id === 4) configure("effort"); else start();
    }
  });
  reader.on("close", () => {
    asks?.desk.end();
    if (finished) return;
    // CLI가 먼저 끝났다. 말을 보내기 전이면 열지 못한 것이고, 보낸 뒤면 결과 없이 끊긴 것이다(다시 보내지 않는다).
    if (!prompted) return retreat("unopened", "CLI가 세션을 열기 전에 끝났습니다.");
    finished = true;
    outcome = "failed";
    missed([...inFlight.values()].filter((kind) => kind === "steer").length);
    inFlight.clear();
    options.onDone?.();
  });

  send({ id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} } }, clientInfo: { name: "relay", title: "Relay", version: "1" } } });
  return { forward, outcome: () => outcome, stop: () => { asks?.desk.end(); reader.close(); } };
}
