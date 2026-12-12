import type { BotEngine, EngineTurn } from "./engines";
import { codexContext } from "./codex-session";
import { clip, deny, endTool, isRecord, oneLine, pushNote, pushTool, restart, textOf, type EngineState } from "./progress";

/**
 * Codex 엔진: 봇의 한 차례를 `codex exec --json`으로 돌린다. 이어 가는 차례는 `codex exec … resume <세션 ID>`다.
 * 권한은 Codex의 샌드박스가 정한다: 읽기는 `read-only`, 작업은 `workspace-write`(집 폴더와 허락한 폴더만 고친다). 샌드박스 안에서는
 * 인터넷이 막힌다. 묻지 않으므로(`approval_policy="never"`) 막힌 일은 봇에게 실패로 돌아가고 차례는 이어진다.
 * 사용자의 `~/.codex/config.toml`(MCP 서버·프로필)은 싣지 않는다. 줄 모양은 Codex CLI 0.175.0에서 확인했다.
 */

const CODEX_TESTED_VERSION = "0.175.0";

export function codexArguments(turn: Pick<EngineTurn, "bot" | "sessionId" | "resume" | "attachments">): string[] {
  const { bot } = turn;
  // 성격(SOUL.md)과 기억까지 싣는 지침이라 기본 한도(32KB)를 넘을 수 있다.
  const args = ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "-c", "project_doc_max_bytes=400000"];
  if (bot.level === "full") args.push("--dangerously-bypass-approvals-and-sandbox");
  else {
    args.push("-s", bot.level === "read" ? "read-only" : "workspace-write", "-c", 'approval_policy="never"');
    if (process.platform === "win32") args.push("-c", 'windows.sandbox="unelevated"');
    if (bot.level === "work") for (const folder of new Set(bot.projectPaths)) args.push("--add-dir", folder);
  }
  if (bot.model) args.push("-m", bot.model);
  if (bot.effort) args.push("-c", `model_reasoning_effort="${bot.effort}"`);
  for (const item of turn.attachments) if (item.kind === "image" && item.path) args.push(`--image=${item.path}`);
  if (turn.resume) args.push("resume", turn.sessionId);
  args.push("-");
  return args;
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
  const failure = (message: string) => {
    const error = clip(readable(message), 1_000);
    if (progress.errors.at(-1) !== error) progress.errors.push(error);
    return error;
  };

  switch (event.type) {
    case "thread.started":
      progress.sessionId = textOf(event.thread_id) ?? progress.sessionId;
      return;
    case "item.started": case "item.completed": {
      const item = isRecord(event.item) ? event.item : {};
      const id = textOf(item.id);
      const completed = event.type === "item.completed";
      if (item.type === "agent_message") {
        const said = textOf(item.text)?.trim();
        if (said && completed) { pushNote(state, said); progress.reply = said; }
        return;
      }
      if (item.type === "error") { const error = textOf(item.message); if (error && completed) failure(oneLine(error)); return; }
      const tool = toolOf(item);
      if (!tool) return;
      if (!id || !state.byTool.has(id)) pushTool(state, id, tool.name, tool.input);
      if (!completed) return;
      if (item.status === "declined") deny(state, id, tool.name, tool.input);
      const code = item.exit_code;
      endTool(state, id, item.status === "failed" || (typeof code === "number" && code !== 0));
      return;
    }
    case "turn.completed":
      progress.finished = true;
      progress.failed = false;
      progress.accepted = true;
      progress.usage = isRecord(event.usage) ? event.usage : null;
      return;
    case "turn.failed": {
      const message = isRecord(event.error) ? textOf(event.error.message) : null;
      Object.assign(progress, { finished: true, failed: true, error: failure(message ?? "에이전트가 답을 끝내지 못했습니다."), reply: "" });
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
  live: false,
  ownsSession: true,
  command: (turn) => ({ args: codexArguments(turn), stdin: turn.text }),
  reduce: reduceCodex,
  readContext: codexContext,
};
