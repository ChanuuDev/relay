import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { MAX_CHAT_ASK_QUESTIONS } from "@relay/core";
import { answerText, askQuestion, type AskDesk, type AskReply, type RunAsks } from "./asks";
import { isRecord, textOf } from "./progress";

type Json = Record<string, unknown>;
/** 지킴이가 물음을 맡는 실행에서만 준다. 없으면 app-server의 요청을 모두 받지 않는다(옛 실행). */
export type CodexAsks = { desk: AskDesk; policy: RunAsks };

const ASK_TEXT = 4_000;
const NO_CARD = "(Relay 안내) 방금 연 질문은 이 화면에 띄울 수 없어 닫았습니다. 한 번에 한 문항, 하나만 고르는 질문만 띄울 수 있고 비밀 값은 받지 않습니다. 필요한 것은 답에 적어 일반 채팅으로 물어 주세요.";
type SteerPayload = { text: string; images: string[] };

function parseSteer(line: string): SteerPayload | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { message?: { content?: Array<{ text?: unknown }> }; images?: unknown };
    const text = parsed?.message?.content?.[0]?.text;
    if (typeof text !== "string") return null;
    const images = Array.isArray(parsed.images) ? parsed.images.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
    return { text, images };
  } catch {
    return null;
  }
}

/**
 * app-server의 같은 thread/turn에만 추가 입력을 보낸다. 원본 설정·도구 출력은 일지에 남기지 않는다.
 *
 * app-server가 보내는 요청 가운데 화면에 여는 것은 둘뿐이다(Codex 0.177.4에서 확인한 것은 명령 승인이다):
 * - `item/commandExecution/requestApproval`: 샌드박스 밖에서 돌리려는 명령. 명령 원문·실행 폴더·까닭이 모두 있을 때만 열고, 한 번 허락하거나 거절한다.
 *   네트워크·추가 권한이 얽힌 요청과 알 수 없는 꼴은 열지 않고 거절한다.
 * - `item/tool/requestUserInput`: 에이전트의 질문. 단일 선택 한 문항만 연다. 비밀 문항과 그 밖의 꼴은 열지 않고 빈 답으로 닫는다.
 * 파일 변경과 추가 권한의 승인은 거절로 답한다.
 */
export function codexLive(stdin: Writable, stdout: Readable, first: string, emit: (event: Json) => void, seal: () => string[], asks?: CodexAsks) {
  const { thread, input, effort } = JSON.parse(first) as { thread: Json; input: unknown[]; effort?: string };
  const send = (message: Json) => stdin.write(JSON.stringify(message) + "\n");
  let threadId = "", turnId = "", seq = 10, finished = false, sealed = false;
  const waiting: SteerPayload[] = [];
  const pending = new Set<number>();
  let terminal: Json | undefined;
  /** app-server가 준 요청 번호(글이거나 수다)로 화면의 물음을 찾는다. app-server가 요청을 거둘 때 쓴다. */
  const byRequest = new Map<string, string>();
  const requestKey = (id: unknown) => `${typeof id}:${String(id)}`;
  /** 우리가 보낸 안내의 요청 번호. 그 결과는 더한 말의 결과로 세지 않는다. */
  const notes = new Set<number>();
  const own = (params: Json) => Boolean(threadId) && Boolean(turnId) && params.threadId === threadId && params.turnId === turnId;
  /** app-server의 요청 하나에 답한다. 화면에 물을 수 있는 것만 열고, 나머지는 그 자리에서 거절한다. */
  const serve = (id: unknown, method: unknown, params: Json, { desk, policy }: CodexAsks) => {
    const reply = (result: Json) => { if (finished || stdin.destroyed || stdin.writableEnded) return false; send({ id, result }); return true; };
    if (method === "item/commandExecution/requestApproval") {
      const command = textOf(params.command), cwd = textOf(params.cwd), reason = textOf(params.reason);
      const offered = Array.isArray(params.availableDecisions) ? params.availableDecisions : null;
      const plain = (params.kind === undefined || params.kind === null || params.kind === "command") && !params.networkApprovalContext && !params.additionalPermissions
        && !(Array.isArray(params.proposedNetworkPolicyAmendments) && params.proposedNetworkPolicyAmendments.length);
      if (!policy.permission || !own(params) || !plain || !command || !cwd || !reason || (offered && !offered.includes("accept"))) { reply({ decision: "decline" }); return; }
      // 다 보이지 않는 것을 허락하게 두지 않는다. 줄였으면 줄였다고 적는다.
      const shown = command.length > ASK_TEXT ? `${command.slice(0, ASK_TEXT)}\n… (${command.length - ASK_TEXT}자 더 있음)` : command;
      byRequest.set(requestKey(id), desk.ask({ kind: "approval", tool: "Bash", detail: `${shown}\n\n실행 폴더: ${cwd}`, reason: reason.replace(/\s+/g, " ").trim().slice(0, 300) },
        (answer: AskReply) => answer.kind === "approval" && reply({ decision: answer.decision === "allow" ? "accept" : "decline" })));
      return;
    }
    if (method === "item/fileChange/requestApproval") { reply({ decision: "decline" }); return; }
    if (method === "item/permissions/requestApproval") { reply({ permissions: {}, scope: "turn" }); return; }
    if (method === "item/tool/requestUserInput") {
      const raw = Array.isArray(params.questions) ? params.questions.filter(isRecord) : [];
      const only = raw.length === MAX_CHAT_ASK_QUESTIONS && Array.isArray(params.questions) && params.questions.length === raw.length && raw[0]!.isSecret !== true ? raw[0]! : null;
      const choices = only && Array.isArray(only.options) ? only.options.filter(isRecord) : [];
      const questionId = only ? textOf(only.id) : null;
      const question = policy.question && own(params) && only && questionId ? askQuestion({ header: only.header, question: only.question, options: choices, allowOther: only.isOther === true || !choices.length }) : null;
      if (!question || !questionId) {
        reply({ answers: {} });
        // 닫은 까닭을 에이전트가 알 길이 응답에는 없다. 같은 차례에 한 줄로 일러 준다.
        if (policy.question && own(params) && !finished && !terminal) { const note = ++seq; notes.add(note); send({ id: note, method: "turn/steer", params: { threadId, expectedTurnId: turnId, input: [{ type: "text", text: NO_CARD, text_elements: [] }] } }); }
        return;
      }
      const labels = choices.map((option) => String(option.label ?? ""));
      byRequest.set(requestKey(id), desk.ask({ kind: "question", tool: "request_user_input", questions: [question] },
        (answer: AskReply) => reply({ answers: answer.kind === "question" && "answers" in answer ? { [questionId]: { answers: [answerText(question, labels, answer.answers[question.id]!)] } } : {} })));
      return;
    }
    send({ id, error: { code: -32601, message: "Unsupported request" } });
  };
  const flushMissed = () => {
    const leftover = sealed ? [] : (sealed = true, seal().map(parseSteer).filter((item): item is SteerPayload => item !== null));
    const count = waiting.length + leftover.length;
    waiting.length = 0;
    if (count > 0) emit({ type: "steer.failed", count });
  };
  const finish = (event: Json) => {
    if (finished) return;
    finished = true;
    asks?.desk.end();
    flushMissed();
    emit(event);
    stdin.end();
  };
  const fail = (message: string) => finish({ type: "turn.failed", error: { message } });
  const forward = (lines: string[]) => {
    for (const line of lines) {
      const parsed = parseSteer(line);
      if (parsed) waiting.push(parsed);
    }
    while (turnId && waiting.length && !finished && !terminal) {
      const next = waiting.shift()!;
      const id = ++seq;
      pending.add(id);
      const steerInput: unknown[] = [
        { type: "text", text: next.text, text_elements: [] },
        ...next.images.map((imagePath) => ({ type: "localImage", path: imagePath })),
      ];
      send({ id, method: "turn/steer", params: { threadId, expectedTurnId: turnId, input: steerInput } });
    }
  };
  const openThread = (params: Json) => send({ id: 3, method: thread.threadId ? "thread/resume" : "thread/start", params });
  const reader = createInterface({ input: stdout });
  reader.on("line", (line) => {
    if (finished) return;
    let msg: Json;
    try { msg = JSON.parse(line); } catch { return; }
    const { method, id, error } = msg;
    const result = isRecord(msg.result) ? msg.result : {};
    const params = isRecord(msg.params) ? msg.params : {};
    if (method && id != null) {
      if (!asks) { send({ id, error: { code: -32601, message: "Unsupported request" } }); return; }
      try { serve(id, method, params, asks); } catch { send({ id, error: { code: -32603, message: "Request failed" } }); }
      return;
    }
    if (typeof id === "number" && notes.delete(id)) return;
    if (method === "serverRequest/resolved") {
      // 우리가 답한 요청도 이 알림으로 온다. 아직 열려 있는 물음만 app-server가 거둔 것이다.
      const askId = byRequest.get(requestKey(params.requestId));
      if (askId && params.threadId === threadId) asks?.desk.withdraw(askId);
      return;
    }
    if (isRecord(error)) {
      if (typeof id === "number" && pending.delete(id)) {
        emit({ type: "steer.failed", count: 1 });
        if (terminal && !pending.size) finish(terminal);
      } else fail(String(error.message ?? "Codex 요청 실패"));
      return;
    }
    if (id === 1) {
      send({ method: "initialized" });
      // 전체 액세스에서는 CLI가 읽은 사용자 설정과 MCP·플러그인·하위 에이전트를 그대로 사용한다.
      if (thread.sandbox === "danger-full-access") openThread(thread);
      else send({ id: 2, method: "config/read", params: { cwd: thread.cwd, includeLayers: false } });
    } else if (id === 2) {
      const config = isRecord(result.config) ? result.config : {};
      const overrides: Json = { "features.apps": false, "features.plugins": false, "features.multi_agent": false };
      for (const name of Object.keys(isRecord(config.mcp_servers) ? config.mcp_servers : {})) overrides["mcp_servers." + name + ".enabled"] = false;
      openThread({ ...thread, config: overrides });
    } else if (id === 3) {
      if (!isRecord(result.thread) || typeof result.thread.id !== "string") return fail("Codex 세션을 열지 못했습니다.");
      threadId = result.thread.id;
      emit({ type: "thread.started", thread_id: threadId });
      send({ id: 4, method: "turn/start", params: { threadId, input, effort } });
    } else if (id === 4) {
      if (!isRecord(result.turn) || typeof result.turn.id !== "string") return fail("Codex 작업을 시작하지 못했습니다.");
      turnId = result.turn.id;
      emit({ type: "turn.started" });
      forward([]);
    } else if (typeof id === "number" && pending.delete(id)) {
      if (terminal && !pending.size) finish(terminal);
    } else if (threadId && params.threadId === threadId && turnId) {
      if (method === "turn/completed" && isRecord(params.turn) && params.turn.id === turnId) {
        flushMissed();
        terminal = params.turn.status === "completed" ? { type: "turn.completed" } : { type: "turn.failed", error: params.turn.error };
        if (!pending.size) finish(terminal);
      } else if (params.turnId === turnId && (method === "item/started" || method === "item/completed") && isRecord(params.item)) {
        const item = params.item;
        const types: Record<string, string> = { agentMessage: "agent_message", commandExecution: "command_execution", fileChange: "file_change", mcpToolCall: "mcp_tool_call", webSearch: "web_search" };
        const type = types[String(item.type)];
        if (type) emit({ type: method.replace("/", "."), item: { id: item.id, type, text: item.text, command: item.command, status: item.status, exit_code: item.exitCode, server: item.server, tool: item.tool, changes: Array.isArray(item.changes) ? item.changes.filter(isRecord).map(c => ({ path: c.path, kind: isRecord(c.kind) ? c.kind.type : c.kind })) : undefined } });
      }
    }
  });
  reader.on("close", () => {
    asks?.desk.end();
    if (!finished) {
      flushMissed();
      if (pending.size) { emit({ type: "steer.failed", count: pending.size }); pending.clear(); }
    }
  });
  stdin.on("error", () => reader.close());
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "relay", title: "Relay", version: "1" } } });
  return forward;
}
