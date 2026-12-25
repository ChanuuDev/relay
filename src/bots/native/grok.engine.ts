import { reduceLine } from "./claude.engine";
import type { BotEngine, EngineTurn } from "./engines";
import { RELAY_RULES } from "./permissions";
import { blockedText, deny, isRecord, textOf, type EngineState } from "./progress";

/**
 * Grok 엔진: 봇의 한 차례를 `grok --prompt-file … --output-format streaming-messages-json`으로 돌린다.
 * 줄 모양이 Claude Code의 stream-json과 같아 그 읽기를 그대로 쓰고, 도구 이름만 옮긴다(Grok CLI 1.0.24에서 확인).
 *
 * 권한은 `dontAsk`에 허락·금지 규칙을 더해 정한다. 금지 규칙에 걸린 일은 봇에게 실패로 알려지고 차례가 이어지지만,
 * **허락하지 않은 도구를 부르면 Grok이 차례를 통째로 멈춘다.** 그때는 무엇이 막혔는지를 실패의 까닭으로 남긴다.
 * 읽기는 막을 수 없다(이 PC의 파일을 모두 읽을 수 있다).
 */

const GROK_TESTED_VERSION = "1.0.24";

/** 봇이 고치지 못하게 막는 자리: 차례의 일지, 다음 차례의 권한이나 도구를 바꿀 수 있는 파일. */
const GUARDED = ["runs/**", ".grok/**", ".claude/**", ".cursor/**", ".mcp.json"];

const slashed = (target: string) => target.replaceAll("\\", "/").replace(/\/+$/, "");
const writes = (pattern: string) => [`Edit(${pattern})`, `Write(${pattern})`];

export function grokPermissions(bot: EngineTurn["bot"], home: string, cwd?: string): { mode: "dontAsk" | "bypassPermissions"; allow: string[]; deny: string[] } {
  if (bot.level === "full") return { mode: "bypassPermissions", allow: [], deny: [] };
  const root = slashed(home);
  // 작업 디렉토리에서 띄우면 그 폴더의 설정도 다음 차례의 권한을 바꿀 수 있으므로 함께 막는다.
  const guarded = [root, ...(cwd && slashed(cwd) !== root ? [slashed(cwd)] : [])];
  // 저장소의 설정과 훅에 적은 명령은 다음에 도는 git이 봇의 권한 밖에서 돌린다. 봇은 git 명령으로만 바꾼다.
  const repos = [...new Set([...guarded, ...bot.projectPaths.map(slashed)])].flatMap((folder) => [".git", ".git/**"].flatMap((name) => writes(`${folder}/${name}`)));
  const denied = [...guarded.flatMap((folder) => GUARDED.filter((name) => folder === root || name !== "runs/**").flatMap((name) => writes(`${folder}/${name}`))), ...repos];
  const reading = [...RELAY_RULES, ...writes(`${root}/memory/**`)];
  if (bot.level === "read") return { mode: "dontAsk", allow: reading, deny: denied };
  const folders = [root, ...bot.projectPaths.map(slashed)].flatMap((folder) => writes(`${folder}/**`));
  return { mode: "dontAsk", allow: [...new Set([...reading, ...folders, ...bot.allowedTools])], deny: denied };
}

export function grokArguments(turn: Pick<EngineTurn, "bot" | "home" | "cwd" | "sessionId" | "resume" | "files">): string[] {
  const { bot } = turn;
  const permissions = grokPermissions(bot, turn.home, turn.cwd);
  const args = [
    "--prompt-file", turn.files.text, turn.resume ? "-r" : "-s", turn.sessionId, "--output-format", "streaming-messages-json",
    "--permission-mode", permissions.mode, "--no-plan", "--no-auto-update",
  ];
  if (bot.model) args.push("-m", bot.model);
  if (bot.effort) args.push("--reasoning-effort", bot.effort);
  for (const rule of permissions.allow) args.push("--allow", rule);
  for (const rule of permissions.deny) args.push("--deny", rule);
  return args;
}

/** Grok의 도구 이름과 그 일을 가리키는 값의 이름을 화면이 아는 것으로 옮긴다. */
const TOOLS: Record<string, string> = {
  run_terminal_command: "Bash", read_file: "Read", write: "Write", search_replace: "Edit", list_dir: "LS", grep: "Grep",
  web_search: "WebSearch", web_fetch: "WebFetch", spawn_subagent: "Agent", todo_write: "TodoWrite",
};

function toolInput(name: string, input: unknown): unknown {
  if (!isRecord(input)) return input;
  if (name === "read_file" || name === "write" || name === "search_replace") return { ...input, file_path: input.file_path ?? input.target_file ?? input.path };
  if (name === "list_dir") return { ...input, path: input.path ?? input.target_directory };
  if (name === "web_search") return { ...input, query: input.query ?? input.search_term };
  return input;
}

const CANCELLED = /User cancelled the execution for tool/i;

/** Claude Code의 줄로 고쳐 읽는다. 허락하지 않은 일로 멈춘 차례면 그 일을 거부로 남기고 까닭을 적는다. */
export function reduceGrok(state: EngineState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let event: unknown;
  try { event = JSON.parse(trimmed); } catch { return; }
  if (!isRecord(event)) return;
  // 로그인 종류는 Claude Code의 요금 안내에만 쓴다.
  delete event.apiKeySource;
  const content = isRecord(event.message) && Array.isArray(event.message.content) ? event.message.content.filter(isRecord) : [];
  const blocked: string[] = [];
  for (const block of content) {
    if (block.type === "tool_use" && typeof block.name === "string") {
      block.input = toolInput(block.name, block.input);
      block.name = TOOLS[block.name] ?? block.name;
    } else if (block.type === "tool_result" && block.is_error === true) {
      const id = textOf(block.tool_use_id);
      if (id && CANCELLED.test(typeof block.content === "string" ? block.content : JSON.stringify(block.content ?? ""))) blocked.push(id);
    }
  }
  reduceLine(state, JSON.stringify(event));
  for (const id of blocked) {
    const known = state.byTool.get(id);
    if (known) deny(state, id, known.step.name, known.input);
  }
  const progress = state.progress;
  if (event.type === "result" && progress.failed && (event.stop_reason === "cancelled" || progress.error === "cancelled")) {
    progress.error = blockedText(state) ?? "답이 취소되었습니다.";
    progress.errors = progress.errors.filter((item) => item !== "cancelled");
  }
}

export const grokEngine: BotEngine = {
  id: "grok",
  testedVersion: GROK_TESTED_VERSION,
  live: false,
  ownsSession: false,
  // 플랜·작업에서만 다른 도구의 MCP와 훅을 제외한다.
  env: (bot) => bot.level === "full" ? undefined : {
    GROK_CLAUDE_MCPS_ENABLED: "false", GROK_CURSOR_MCPS_ENABLED: "false", GROK_MANAGED_MCPS_ENABLED: "false",
    GROK_CLAUDE_HOOKS_ENABLED: "false", GROK_CURSOR_HOOKS_ENABLED: "false",
  },
  command: (turn) => ({ args: grokArguments(turn), stdin: turn.text }),
  reduce: reduceGrok,
};
