import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { isRecord } from "./progress";

type Json = Record<string, unknown>;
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

/** app-server의 같은 thread/turn에만 추가 입력을 보낸다. 원본 설정·도구 출력은 일지에 남기지 않는다. */
export function codexLive(stdin: Writable, stdout: Readable, first: string, emit: (event: Json) => void, seal: () => string[]) {
  const { thread, input, effort } = JSON.parse(first) as { thread: Json; input: unknown[]; effort?: string };
  const send = (message: Json) => stdin.write(JSON.stringify(message) + "\n");
  let threadId = "", turnId = "", seq = 10, finished = false, sealed = false;
  const waiting: SteerPayload[] = [];
  const pending = new Set<number>();
  let terminal: Json | undefined;
  const flushMissed = () => {
    const leftover = sealed ? [] : (sealed = true, seal().map(parseSteer).filter((item): item is SteerPayload => item !== null));
    const count = waiting.length + leftover.length;
    waiting.length = 0;
    if (count > 0) emit({ type: "steer.failed", count });
  };
  const finish = (event: Json) => {
    if (finished) return;
    finished = true;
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
      send({ id, error: { code: -32601, message: "Unsupported request" } });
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
    if (!finished) {
      flushMissed();
      if (pending.size) { emit({ type: "steer.failed", count: pending.size }); pending.clear(); }
    }
  });
  stdin.on("error", () => reader.close());
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "relay", title: "Relay", version: "1" } } });
  return forward;
}
