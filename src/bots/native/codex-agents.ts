import type { ChatSubagent } from "@relay/core";
import { plainCommand } from "./codex.engine";
import { clip, isRecord, textOf, toolDetail } from "./progress";
import { delegatedOutput, delegatedTool } from "./subagents";

type Json = Record<string, unknown>;
type Step = ChatSubagent["steps"][number];
type Child = { active: boolean; seen: Map<string, string>; prompt?: string; reading?: boolean; last?: boolean };

function spawnOf(thread: Json) {
  const source = isRecord(thread.source) && thread.source.subAgent;
  return isRecord(source) && isRecord(source.thread_spawn) ? source.thread_spawn : {};
}

function status(raw: unknown): ChatSubagent["state"] | undefined {
  switch (raw) {
    case "running": case "started": case "pendingInit": case "inProgress": return "running";
    case "interrupted": case "shutdown": return "stopped";
    case "errored": case "notFound": case "failed": return "failed";
    case "completed": return "done";
    default: return;
  }
}

function childStep(item: Json, completed: boolean): Step | undefined {
  const id = textOf(item.id) ?? undefined;
  if (item.type === "agentMessage" && completed && textOf(item.text)) return { kind: "note", id, text: clip(String(item.text), 12_000) };
  const state = !completed || item.status === "inProgress" ? "running" : item.status === "failed" || item.status === "declined" || Boolean(item.exitCode) ? "failed" : "done";
  if (item.type === "commandExecution") return { kind: "tool", id, name: "Bash", detail: toolDetail("Bash", { command: plainCommand(textOf(item.command) ?? "") }), state };
  if (item.type === "fileChange") {
    const first = Array.isArray(item.changes) ? item.changes.find(isRecord) : null;
    return { kind: "tool", id, name: "Edit", detail: toolDetail("Edit", { file_path: first?.path }), state };
  }
  if (item.type === "mcpToolCall") return { kind: "tool", id, name: clip(textOf(item.tool) ?? "MCP", 80), state };
  if (item.type === "webSearch") return { kind: "tool", id, name: "WebSearch", detail: toolDetail("WebSearch", item), state };
  return;
}

/** app-server는 하위 스레드의 모든 알림을 부모에게 보내지 않는다. 이 차례에서 확인한 자식의 최신 차례만 보충한다. */
export function codexAgents(send: (msg: Json) => void, emit: (msg: Json) => void, nextId: () => number) {
  const children = new Map<string, Child>();
  const reads = new Map<number, (result: Json) => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let root = "", turn = "", since = 0;
  const report = (id: string, data: Json) => emit({ type: "relay.subagent", id, ...data });
  const read = (method: string, params: Json, receive: (result: Json) => void) => {
    const id = nextId();
    reads.set(id, receive);
    send({ id, method, params });
  };
  function step(id: string, child: Child, value: Step) {
    if (value.id) {
      const key = value.kind + ":" + value.id;
      const mark = value.kind === "tool" ? String(value.state) : "sent";
      if (child.seen.get(key) === mark || (mark === "running" && child.seen.has(key))) return;
      child.seen.set(key, mark);
    }
    report(id, { step: value });
  }
  function capture(id: string, child: Child, item: Json, completed: boolean) {
    if (item.type === "userMessage" && completed && Array.isArray(item.content)) {
      const text = item.content.filter(isRecord).flatMap(c => c.type === "text" && typeof c.text === "string" ? [c.text] : []).join("\n").trim();
      if (text && text !== child.prompt && !text.startsWith("<") && !text.includes("[현재 요청]")) {
        step(id, child, { kind: "request", id: textOf(item.id) ?? undefined, text: clip(text, 12_000) });
      }
    } else if (item.type === "collabAgentToolCall" && completed && item.senderThreadId === id && Array.isArray(item.receiverThreadIds) && item.receiverThreadIds.includes(root) && textOf(item.prompt)) {
      step(id, child, { kind: "note", id: textOf(item.id) ?? undefined, text: clip(String(item.prompt), 12_000) });
    } else {
      const value = childStep(item, completed);
      if (value) step(id, child, value);
    }
  }
  function refresh(id: string, child: Child) {
    if (child.reading) { child.last = !child.active; return; }
    child.reading = true;
    read("thread/turns/list", { threadId: id, sortDirection: "desc", limit: 1, itemsView: "full" }, result => {
      child.reading = false;
      const latest = Array.isArray(result.data) ? result.data[0] : null;
      // fork된 부모 기록이나 앞 차례를 자식이 새로 한 일처럼 보이지 않는다.
      if (isRecord(latest) && latest.id !== turn && (latest.rootTurnId === turn ||
        (!latest.rootTurnId && typeof latest.startedAt === "number" && latest.startedAt >= since)) && Array.isArray(latest.items)) {
        for (const item of latest.items.filter(isRecord)) capture(id, child, item, true);
      }
      if (child.last) { child.last = false; refresh(id, child); }
    });
  }
  function identify(id: string, info: Json) {
    const spawn = spawnOf(info);
    const name = textOf(info.agentNickname) ?? textOf(spawn.agent_nickname) ?? textOf(info.agentRole) ?? textOf(spawn.agent_role);
    if (info.id === id && name) report(id, { name });
  }
  function track(id: string, data: Json, info?: Json) {
    if (!id || id === root || id.length > 200) return;
    let child = children.get(id);
    const fresh = !child;
    if (!child) {
      if (children.size >= 32) return;
      child = { active: true, seen: new Map() };
      children.set(id, child);
    }
    const active = child.active;
    if (data.state) child.active = data.state === "running";
    if (data.prompt) child.prompt = String(data.prompt);
    report(id, data);
    if (info) identify(id, info);
    else if (fresh) read("thread/read", { threadId: id, includeTurns: false }, result => {
      if (isRecord(result.thread)) identify(id, result.thread);
    });
    if (fresh || active !== child.active) refresh(id, child);
    if (!timer) timer = setInterval(() => {
      for (const [key, value] of children) if (value.active) refresh(key, value);
    }, 2500);
  }
  function parent(item: Json, completed: boolean) {
    if (item.type === "subAgentActivity") {
      const id = textOf(item.agentThreadId);
      if (id) track(id, { path: textOf(item.agentPath)?.split("/").at(-1), model: textOf(item.model), state: status(item.kind) });
      return;
    }
    if (item.type === "collabAgentToolCall" && item.senderThreadId === root) {
      const states = isRecord(item.agentsStates) ? item.agentsStates : {};
      const ids = new Set([...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((x): x is string => typeof x === "string") : []), ...Object.keys(states)]);
      for (const id of ids) {
        const current = isRecord(states[id]) ? states[id] : {};
        const prompt = textOf(item.prompt);
        const state = status(current.status) ?? (item.status === "failed" ? "failed" : item.tool === "closeAgent" || item.tool === "interruptAgent" ? "stopped" : prompt ? "running" : undefined);
        track(id, { state, model: textOf(item.model), requestId: item.id, prompt: prompt && clip(prompt, 12_000), reply: textOf(current.message) && clip(String(current.message), 12_000) });
      }
      return;
    }
    const command = item.type === "commandExecution";
    if (!command && item.type !== "mcpToolCall") return;
    const call = command ? delegatedTool("Bash", { command: plainCommand(textOf(item.command) ?? "") }) :
      delegatedTool("mcp__" + item.server + "__" + item.tool, item.arguments);
    if (!call || !textOf(item.id)) return;
    const id = "tool:" + item.id;
    const state = !completed ? "running" : item.status === "failed" || item.status === "declined" || item.exitCode ? "failed" : "done";
    report(id, { state, name: call.name, prompt: clip(call.prompt, 12_000), requestId: item.id });
    if (completed) {
      const content = isRecord(item.result) ? item.result.content : null;
      const output = command ? textOf(item.aggregatedOutput) : Array.isArray(content) ? content.filter(isRecord).map(part => textOf(part.text)).join("\n") : null;
      if (output) for (const entry of delegatedOutput(output)) report(id, { step: entry });
    }
  }
  return {
    start(threadId: string, turnId: string, startedAt: unknown) {
      root = threadId;
      turn = turnId;
      since = typeof startedAt === "number" ? startedAt : Math.floor(Date.now() / 1000);
    },
    receive(id: unknown, method: unknown, params: Json, result: Json) {
      const receive = typeof id === "number" && reads.get(id);
      if (receive) { reads.delete(id as number); receive(result); return true; }
      if (!turn) return false;
      if (method === "thread/started" && isRecord(params.thread) && typeof params.thread.id === "string") {
        const parent = params.thread.parentThreadId ?? spawnOf(params.thread).parent_thread_id;
        if (parent === root) track(params.thread.id, {}, params.thread);
      }
      const key = textOf(params.threadId);
      const child = key && children.get(key);
      if (method === "item/started" || method === "item/completed") {
        if (!isRecord(params.item)) return false;
        if (key === root && params.turnId === turn) parent(params.item, method === "item/completed");
        else if (child && key) capture(key, child, params.item, method === "item/completed");
      } else if (key && child && (method === "turn/started" || method === "turn/completed") && isRecord(params.turn)) {
        track(key, { state: status(params.turn.status) });
      }
      return false;
    },
    stop() { clearInterval(timer); reads.clear(); },
  };
}
