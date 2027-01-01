import { CHAT_GOAL_STATUSES } from "@relay/core";
import type { BotEngine, EngineTurn } from "./engines";
import { codexContext } from "./codex-session";
import { agentOf, appendStep } from "./subagents";
import { clip, deny, endTool, isRecord, missSteer, oneLine, pushNote, pushPlan, pushTool, reduceAsk, restart, textOf, toolDetail, type EngineState } from "./progress";

/** app-server 한 프로세스에서 세션을 열고, 같은 차례에 추가 입력을 전달한다. */
const CODEX_TESTED_VERSION = "0.177.4";

export function codexCommand(turn: EngineTurn) {
  const { bot } = turn;
  // 화면에서 허락받는 작업 수준의 차례만 승인을 요청하게 한다. 샌드박스 안에서 되는 일은 묻지 않고 돌고, 밖에서 돌려야 하는 명령만 사람이 본다.
  // 플랜 수준의 읽기 전용 샌드박스는 승인으로 넓히지 않는다. 명령 인자와 thread의 값은 늘 같게 둔다.
  const review = turn.ask && bot.level === "work";
  const approvalPolicy = review ? "on-request" : "never";
  const args = ["app-server", "-c", "project_doc_max_bytes=400000", "-c", `approval_policy="${approvalPolicy}"`];
  if (turn.goal) args.push("--enable", "goals");
  if (review) args.push("-c", 'approvals_reviewer="user"');
  if (process.platform === "win32" && bot.level !== "full") args.push("-c", 'windows.sandbox="unelevated"');
  // 작업 디렉토리에서 띄우면 집 폴더가 작업 폴더가 아니게 된다. 기억을 적을 수 있게 집 폴더를 쓸 수 있는 자리에 더한다.
  if (bot.level === "work") args.push("-c", "sandbox_workspace_write.writable_roots=" + JSON.stringify([...new Set([...bot.projectPaths, ...(turn.cwd && turn.cwd !== turn.home ? [turn.home] : [])])]));
  if (bot.level !== "full") args.push("-c", "sandbox_workspace_write.network_access=false");
  const thread = {
    cwd: turn.cwd ?? turn.home, approvalPolicy, ...(review ? { approvalsReviewer: "user" } : {}), sandbox: bot.level === "full" ? "danger-full-access" : bot.level === "read" ? "read-only" : "workspace-write",
    ...(bot.model ? { model: bot.model } : {}), ...(turn.resume ? { threadId: turn.sessionId } : {}),
  };
  if (turn.resume && turn.text === "/compact") return { args, stdin: JSON.stringify({ thread, compact: true }) };
  const input = [{ type: "text", text: turn.text, text_elements: [] }, ...turn.attachments.flatMap(item => item.kind === "image" && item.path ? [{ type: "localImage", path: item.path }] : [])];
  return { args, stdin: JSON.stringify({ thread, input, effort: bot.effort ?? undefined, mode: turn.mode, goal: turn.goal }) };
}

const SHELL = /^(?:"[^"]*[\\/](?:pwsh|powershell|bash|sh|zsh)(?:\.exe)?"|\S*(?:pwsh|powershell|bash|sh|zsh)(?:\.exe)?)\s+(?:-NoProfile\s+)?(?:-Command|-lc|-c)\s+([\s\S]+)$/i;

/** Codex는 명령을 셸로 감싸 적는다(`"…\pwsh.exe" -Command "…"`, `bash -lc '…'`). 화면에는 속의 명령만 보인다. */
export function plainCommand(command: string): string {
  const body = SHELL.exec(command.trim())?.[1]?.trim();
  if (!body) return command;
  const quote = body[0];
  return (quote === "'" || quote === '"') && body.length > 1 && body.endsWith(quote) ? body.slice(1, -1) : body;
}

/** 걸음으로 보일 일의 이름과 내용. 걸음이 아닌 것(생각·할 일 목록)은 null이다. */
function toolOf(item: Record<string, unknown>): { name: string; input: Record<string, unknown> } | null {
  switch (item.type) {
    case "image_view": return { name: "ViewImage", input: { file_path: item.path } };
    case "image_generation": return { name: "ImageGeneration", input: { file_path: item.path } };
    case "dynamic_tool_call": return { name: textOf(item.tool) ?? "도구", input: {} };
    case "web_fetch": return { name: "WebFetch", input: { url: item.url } };
    case "sleep": return { name: "대기", input: { duration: item.duration_ms } };
    case "command_execution": return { name: "Bash", input: { command: plainCommand(textOf(item.command) ?? "") } };
    case "file_change": {
      const changes = Array.isArray(item.changes) ? item.changes.filter(isRecord) : [];
      const paths = changes.map((change) => textOf(change.path)).filter((path): path is string => path !== null);
      const added = changes.length > 0 && changes.every((change) => change.kind === "add");
      return { name: added ? "Write" : "Edit", input: { file_path: paths.length > 1 ? `${paths[0]} 외 ${paths.length - 1}개` : paths[0] ?? "" } };
    }
    case "mcp_tool_call": return { name: `mcp__${textOf(item.server) ?? "mcp"}__${textOf(item.tool) ?? "tool"}`, input: {} };
    case "web_search": return { name: "WebSearch", input: { query: textOf(item.query) ?? "" } };
    default: return null;
  }
}

/** 오류 글이 JSON 응답 그대로일 때 그 안의 글만 꺼낸다. */
function readable(error: string): string {
  try {
    const parsed: unknown = JSON.parse(error);
    if (isRecord(parsed)) return (isRecord(parsed.error) ? textOf(parsed.error.message) : null) ?? textOf(parsed.message) ?? error;
  } catch { /* 글이다 */ }
  return error;
}

export function reduceCodex(state: EngineState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let event: unknown;
  try { event = JSON.parse(trimmed); } catch { return; }
  if (!isRecord(event) || restart(state, event)) return;
  const progress = state.progress;
  progress.lines += 1;
  if (reduceAsk(state, event)) return;
  const failure = (message: string) => {
    const error = clip(readable(message), 1_000);
    if (progress.errors.at(-1) !== error) progress.errors.push(error);
    return error;
  };

  switch (event.type) {
    case "relay.goal": {
      const status = CHAT_GOAL_STATUSES.find(value => value === event.status);
      const objective = textOf(event.objective) ?? progress.goal?.objective;
      if (status && objective) progress.goal = { status, objective };
      return;
    }
    case "turn.plan":
      if (typeof event.text === "string") pushPlan(state, event.text);
      return;
    case "relay.subagent": {
      const id = textOf(event.id);
      if (!id) return;
      const known = progress.subagents?.find(agent => agent.id === id);
      const agent = agentOf(state, id, textOf(event.name) ?? (!known || known.name.startsWith("서브에이전트 ") ? textOf(event.path) : null) ?? undefined, textOf(event.model));
      if (!agent) return;
      const status = event.state;
      if (status === "running" || status === "done" || status === "failed" || status === "stopped") {
        if (status !== "stopped" || agent.state === "running") agent.state = status;
      }
      const prompt = textOf(event.prompt), reply = textOf(event.reply);
      if (prompt) appendStep(agent, { kind: "request", id: textOf(event.requestId) ?? undefined, text: prompt });
      if (reply) appendStep(agent, { kind: status === "failed" ? "error" : "note", text: reply });
      const step = event.step;
      if (!isRecord(step)) return;
      const key = textOf(step.id) ?? undefined;
      if (step.kind === "tool" && typeof step.name === "string") {
        appendStep(agent, { kind: "tool", id: key, name: clip(step.name, 80), detail: textOf(step.detail) ?? undefined,
          state: step.state === "done" || step.state === "running" || step.state === "failed" ? step.state : undefined });
      } else if ((step.kind === "note" || step.kind === "request") && typeof step.text === "string") {
        appendStep(agent, { kind: step.kind, id: key, text: step.text });
      }
      return;
    }
    case "steer.failed":
      missSteer(state, typeof event.count === "number" ? event.count : 1);
      return;
    case "turn.started":
      progress.accepted = true;
      return;
    case "thread.started":
      progress.sessionId = textOf(event.thread_id) ?? progress.sessionId;
      return;
    case "item.started": case "item.completed": {
      const item = isRecord(event.item) ? event.item : {};
      const id = textOf(item.id);
      const completed = event.type === "item.completed";
      if (item.type === "notice") {
        if (completed && typeof item.text === "string") pushNote(state, item.text, false);
        return;
      }
      if (item.type === "agent_message") {
        const said = textOf(item.text)?.trim();
        if (said && completed) { pushNote(state, said); progress.reply = said; }
        return;
      }
      if (item.type === "error") { const error = textOf(item.message); if (error && completed) failure(oneLine(error)); return; }
      const tool = toolOf(item);
      if (!tool) return;
      const known = id ? state.byTool.get(id) : undefined;
      if (!known) pushTool(state, id, tool.name, tool.input);
      else if (completed) {
        const detail = toolDetail(tool.name, tool.input);
        if (detail) known.step.detail = detail;
      }
      if (!completed) return;
      if (item.status === "declined") deny(state, id, tool.name, tool.input);
      const code = item.exit_code;
      endTool(state, id, item.status === "failed" || (typeof code === "number" && code !== 0), { ids: item.image_ids, input: tool.input });
      return;
    }
    case "turn.completed":
      if (!progress.reply && progress.imageSteps?.some(item => item.step.name === "ImageGeneration")) progress.reply = "이미지를 생성했습니다.";
      progress.finished = true;
      progress.asks = [];
      progress.failed = false;
      progress.accepted = true;
      progress.usage = isRecord(event.usage) ? event.usage : null;
      return;
    case "turn.failed": {
      const message = isRecord(event.error) ? textOf(event.error.message) : null;
      Object.assign(progress, { finished: true, failed: true, asks: [], error: failure(message ?? "에이전트가 답을 끝내지 못했습니다."), reply: "" });
      return;
    }
    case "error": {
      // 다시 이어 붙이는 중이라는 알림도 이 줄로 온다. 끝난 것으로 치지 않고 적어만 둔다.
      const message = textOf(event.message);
      if (message) failure(message);
      return;
    }
    default: return;
  }
}

export const codexEngine: BotEngine = {
  id: "codex",
  testedVersion: CODEX_TESTED_VERSION,
  live: true,
  ownsSession: true,
  command: codexCommand,
  reduce: reduceCodex,
  readContext: codexContext,
};
