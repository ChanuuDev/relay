import { isChatNoReply, type ChatSubagent } from "@relay/core";
import { clip, isRecord, oneLine, textOf, toolDetail, type EngineState } from "./progress";

type Json = Record<string, unknown>;
type Step = ChatSubagent["steps"][number];

export function agentOf(state: EngineState, id: string, name?: string, model?: string | null) {
  const agents = state.progress.subagents ??= [];
  let agent = agents.find(item => item.id === id);
  if (!agent) {
    if (agents.length >= 32 || !id || id.length > 200) return;
    agent = { id, name: name || "서브에이전트 " + (agents.length + 1), state: "running", steps: [] };
    agents.push(agent);
  }
  if (name) agent.name = clip(oneLine(name), 80);
  if (model && !model.startsWith("<")) agent.model = clip(oneLine(model), 100);
  return agent;
}

export function appendStep(agent: ChatSubagent, step: Step) {
  if (step.id && step.id.length > 240) delete step.id;
  const known = step.id ? agent.steps.find(s => s.kind === step.kind && s.id === step.id) : null;
  if (step.kind === "tool") {
    if (step.detail) step.detail = clip(step.detail, 160);
  } else {
    const text = step.text.trim();
    if (!text || isChatNoReply(text)) return;
    step.text = clip(text, 12_000);
    if (text !== step.text) agent.truncated = true;
    // 같은 답이 child message, 도구 결과, 상태 알림에 각각 올 수 있다.
    const last = agent.steps.at(-1);
    if (last && last.kind === step.kind && last.text === step.text && (!last.id || !step.id || last.id === step.id)) return;
  }
  if (known) {
    if (known.kind === "tool" && known.state !== "running" && step.kind === "tool" && step.state === "running") return;
    Object.assign(known, step);
    return;
  }
  if (agent.steps.length >= 100) {
    agent.steps.splice(agent.steps[0]?.kind === "request" ? 1 : 0, 1);
    agent.truncated = true;
  }
  agent.steps.push(step);
}

function textBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.filter(isRecord).flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "";
}

/** CLI를 직접 호출하는 단일 명령만 인식한다. 검색어·일반 셸 결과를 하위 대화로 옮기지 않는다. */
export function delegatedCommand(command: string) {
  const call = /^(?:&\s*)?(?:["']?(?:[^\s"']*[\\/])?)(claude|codex|gemini|grok)(?:\.(?:cmd|exe|ps1))?["']?\s+(.+)$/i.exec(command.trim());
  if (!call) return;
  const engine = call[1]!.toLowerCase();
  const args = call[2]!;
  if (engine === "codex" ? !/^(?:exec|e)(?:\s|$)/.test(args) : !/(?:^|\s)(?:-p|--print|--prompt)(?:\s|=|$)/.test(args)) return;
  if (/[;&|<>]/.test(args.replace(/"[^"]*"|'[^']*'/g, ""))) return;
  const prompt = /(?:^|\s)(?:-p|--print|--prompt|exec|e)(?:\s+|=)(?:"([^"]+)"|'([^']+)'|([^-]\S*))\s*$/.exec(args)
    ?? /(?:^|\s)(?:"([^"]+)"|'([^']+)')\s*$/.exec(args);
  const name = ({ claude: "Claude", codex: "Codex", gemini: "Gemini", grok: "Grok" })[engine]!;
  return { name, prompt: prompt?.[1] ?? prompt?.[2] ?? prompt?.[3] ?? "" };
}

export function delegatedTool(name: string, input: unknown) {
  if (!isRecord(input)) return;
  if (name === "Bash" || name === "PowerShell") return delegatedCommand(textOf(input.command) ?? "");
  const mcp = /^mcp__(?:codex|claude)__(codex|claude)(?:-reply)?$/i.exec(name);
  if (!mcp) return;
  return { name: mcp[1]!.toLowerCase() === "codex" ? "Codex" : "Claude", prompt: textOf(input.prompt) ?? textOf(input.message) ?? "" };
}

/** 직접 실행한 CLI의 공개 답과 도구만 고른다. JSON 안의 생각·사용량·명령 출력은 버린다. */
export function delegatedOutput(output: string): Step[] {
  const text = output.trim();
  if (!text) return [];
  if (!text.startsWith("{") && !text.startsWith("[")) return [{ kind: "note", text: clip(text, 12_000) }];
  const steps: Step[] = [];
  for (const line of text.split("\n").slice(-200)) {
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    if (!isRecord(row)) continue;
    const item = isRecord(row.item) ? row.item : {};
    const message = isRecord(row.message) ? row.message : {};
    const said = row.type === "assistant" ? textBlocks(message.content)
      : row.type === "item.completed" && item.type === "agent_message" ? textOf(item.text)
      : row.type === "result" || !row.type ? textOf(row.result) ?? textOf(row.response) : null;
    if (said) steps.push({ kind: "note", text: clip(said, 12_000) });
    if (row.type === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) if (isRecord(block) && block.type === "tool_use" && textOf(block.name)) {
        steps.push({ kind: "tool", name: clip(String(block.name), 80), detail: toolDetail(String(block.name), block.input) });
      }
    }
    if (row.type === "item.completed" && item.type === "command_execution") {
      steps.push({ kind: "tool", name: "Bash", detail: toolDetail("Bash", item), state: item.status === "failed" ? "failed" : "done" });
    }
  }
  return steps.slice(-100);
}

export function startDelegation(state: EngineState, id: string, name: string, input: unknown) {
  const args = isRecord(input) ? input : {};
  if (name === "Agent" || name === "Task") {
    const agent = agentOf(state, id, textOf(args.name) ?? textOf(args.description) ?? textOf(args.subagent_type) ?? undefined, textOf(args.model));
    if (agent) appendStep(agent, { kind: "request", text: textOf(args.prompt) ?? textOf(args.description) ?? textOf(args.task) ?? "" });
  } else if (name === "SendMessage") {
    const agent = state.progress.subagents?.find(item => item.name === args.to || item.name === args.recipient);
    if (agent) appendStep(agent, { kind: "request", text: textOf(args.message) ?? textOf(args.content) ?? "" });
  } else {
    const call = delegatedTool(name, input);
    if (!call) return;
    const agent = agentOf(state, id, call.name);
    if (agent) appendStep(agent, { kind: "request", text: call.prompt });
  }
}

/** Claude/Grok이 주는 하위 줄은 부모의 응답·모델·허락 물음에 반영하지 않는다. */
export function reduceChild(state: EngineState, parent: string, event: Json) {
  const caller = state.byTool.get(parent)?.step.name;
  if (caller && caller !== "Task" && caller !== "Agent") return;
  const message = isRecord(event.message) ? event.message : {};
  const agent = agentOf(state, parent, undefined, textOf(message.model));
  if (!agent) return;
  if (event.type === "result") {
    const failed = event.is_error === true || Boolean(event.subtype && event.subtype !== "success");
    agent.state = failed ? "failed" : "done";
    appendStep(agent, { kind: failed ? "error" : "note", text: textOf(event.result) ?? "" });
    return;
  }
  if (typeof message.content === "string" && event.type === "assistant") appendStep(agent, { kind: "note", text: message.content });
  for (const block of Array.isArray(message.content) ? message.content.filter(isRecord) : []) {
    if (block.type === "text" && event.type === "assistant") appendStep(agent, { kind: "note", text: textOf(block.text) ?? "" });
    if (block.type === "tool_use") {
      const name = clip(textOf(block.name) ?? "도구", 80);
      const id = textOf(block.id);
      appendStep(agent, { kind: "tool", id: id ?? undefined, name, detail: toolDetail(name, block.input), state: "running" });
      if (id) startDelegation(state, id, name, block.input);
    }
    if (block.type === "tool_result") {
      const step = agent.steps.find(s => s.id && s.id === block.tool_use_id);
      if (step?.kind === "tool") step.state = block.is_error ? "failed" : "done";
      finishDelegation(state, block);
    }
  }
}

export function finishDelegation(state: EngineState, block: Json, result?: unknown) {
  const agent = state.progress.subagents?.find(item => item.id === block.tool_use_id);
  if (!agent) return;
  if (isRecord(result) && (result.status === "async_launched" || result.isAsync === true)) return;
  const failed = block.is_error === true;
  if (failed || agent.state === "running") agent.state = failed ? "failed" : "done";
  const text = textBlocks(block.content);
  const tool = state.byTool.get(agent.id)?.step.name;
  if (tool && tool !== "Task" && tool !== "Agent") {
    for (const step of delegatedOutput(text)) appendStep(agent, step);
  } else {
    appendStep(agent, { kind: failed ? "error" : "note", text: text.replace(/\n*agentId: [^\n]+(?:\n<usage>[\s\S]*?<\/usage>)?\s*$/, "") });
  }
}
