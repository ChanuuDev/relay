import { homedir } from "node:os";
import path from "node:path";
import type { BotEngine, EngineTurn } from "./engines";
import { RELAY_DENIED_COMMANDS, RELAY_READ_COMMANDS, RELAY_READ_DENIED, RELAY_READ_EXACT, RELAY_SESSION_COMMANDS, RELAY_WORK_COMMANDS, bashAll } from "./permissions";
import { blockedText, clip, deny, endTool, isRecord, pushNote, pushTool, restart, textOf, type EngineState } from "./progress";

/**
 * Antigravity 엔진: 봇의 한 차례를 `agy --input-format stream-json --output-format stream-json`으로 돌린다(1.5.28에서 확인).
 *
 * 사용자의 Antigravity 설정은 보통 「묻지 않고 실행」이라, 차례마다 `--settings`로 덮어쓴다. `agentMode`를 비우지 않으면
 * 자동 모드가 되어 명령이 그냥 돈다. `request-review`에서는 작업 폴더(집 폴더와 `--add-dir`) 안의 읽기·쓰기는 되고,
 * 그 밖의 읽기·쓰기와 명령은 허락 목록에 있어야 한다. **허락하지 않은 명령을 부르면 답 없이 차례가 끝난다.**
 */

const ANTIGRAVITY_TESTED_VERSION = "1.5.28";

/** 사용자의 스킬 폴더. 집 폴더 밖이라, 열어 두지 않으면 스킬을 읽으려다 차례가 끝난다. */
const SKILL_FOLDERS = ["skills", path.join("config", "skills")].map((name) => path.join(homedir(), ".gemini", name));

/** 명령의 인자에 허락하는 글자. 다른 명령을 잇거나(`;`·`|`·`&`) 안에서 실행하는(`$(…)`·백틱) 글자는 뺀다. */
const ARGUMENTS = "[^;&|<>$`(){}\\r\\n]*";
const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `Bash(git status *)` 꼴의 규칙을 Antigravity의 규칙으로 옮긴다. 옮길 수 없는 규칙은 null이다. */
export function antigravityRule(rule: string): string | null {
  const command = /^Bash\(([\s\S]+)\)$/.exec(rule)?.[1];
  return command ? `command(regex:^${command.replace(/:\*$/, " *").split("*").map(literal).join(ARGUMENTS)}$)` : null;
}

const translated = (rules: readonly string[]) => rules.map(antigravityRule).filter((rule): rule is string => rule !== null);
/** 막을 때는 앞뒤에 무엇이 붙어 있어도 걸리게 닻을 두지 않는다. */
const refusing = (commands: readonly string[]) => commands.map((command) => `command(regex:${literal(command).replace(/^relay/, "relay[.ex]*").replaceAll(" ", " +")})`);

export function antigravitySettings(bot: Pick<EngineTurn["bot"], "level" | "allowedTools">, attachments: EngineTurn["attachments"] = []): Record<string, unknown> {
  const denied = refusing([...RELAY_DENIED_COMMANDS, ...RELAY_SESSION_COMMANDS]);
  const base = { agentMode: "", toolPermission: "request-review" };
  if (bot.level === "full") return { ...base, permissions: { allow: [], deny: denied } };
  const reading = [...bashAll(RELAY_READ_COMMANDS), ...RELAY_READ_EXACT.map((command) => `Bash(${command})`)];
  // 폴더를 적으면 그 아래를 모두 읽을 수 있다.
  const attached = [...SKILL_FOLDERS, ...attachments.flatMap((item) => (item.path ? [item.path] : []))].map((target) => `read_file(${target.replaceAll("\\", "/")})`);
  if (bot.level === "read") return { ...base, permissions: { allow: [...translated(reading), ...attached], deny: [...denied, ...refusing(RELAY_READ_DENIED), "write_file(*)"] } };
  return { ...base, permissions: { allow: [...new Set([...translated([...reading, ...bashAll(RELAY_WORK_COMMANDS), ...bot.allowedTools]), ...attached])], deny: denied } };
}

export function antigravityArguments(turn: Pick<EngineTurn, "bot" | "sessionId" | "resume" | "files">): string[] {
  const { bot } = turn;
  const args = ["--input-format", "stream-json", "--output-format", "stream-json", "--settings", turn.files.settings];
  if (turn.resume) args.push("--conversation", turn.sessionId);
  for (const folder of new Set(bot.projectPaths)) args.push("--add-dir", folder);
  if (bot.model) args.push("--model", bot.model);
  // 모델을 고르지 않으면 추론 강도도 정하지 않는다. 기본 모델의 이름에 이미 강도가 들어 있다.
  if (bot.model && bot.effort) args.push("--effort", bot.effort);
  if (bot.level === "full") args.push("--dangerously-skip-permissions");
  return args;
}

/** 표준 입력으로 줄 사용자 말 한 줄. */
export const antigravityLine = (said: string): string =>
  `${JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: said }] } })}\n`;

/** 도구 이름과 값을 화면이 아는 것으로 옮긴다. */
function toolOf(name: string, parameters: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  const pick = (...keys: string[]) => keys.map((key) => textOf(parameters[key])).find((value) => value !== null) ?? undefined;
  const file = pick("Path", "AbsolutePath", "TargetFile");
  switch (name) {
    case "run_command": return { name: "Bash", input: { command: pick("CommandLine") } };
    case "read_file": case "view_file": return { name: "Read", input: { file_path: file } };
    case "write_file": case "write_to_file": return { name: "Write", input: { file_path: file } };
    case "edit_file": case "replace_file_content": return { name: "Edit", input: { file_path: file } };
    case "list_dir": return { name: "LS", input: { path: pick("Path", "DirectoryPath") } };
    case "grep_search": return { name: "Grep", input: { pattern: pick("Query", "Pattern"), path: pick("Path", "SearchPath") } };
    case "find_by_name": return { name: "Glob", input: { pattern: pick("Pattern", "Query"), path: pick("Path", "SearchDirectory") } };
    case "search_web": return { name: "WebSearch", input: { query: pick("Query", "query") } };
    case "read_url": case "read_url_content": return { name: "WebFetch", input: { url: pick("Url", "URL") } };
    case "call_mcp_tool": return { name: `mcp__${pick("ServerName") ?? "mcp"}__${pick("ToolName") ?? "tool"}`, input: {} };
    default: return { name, input: {} };
  }
}

/** 거부된 일 하나를 남긴다. 보통 종류만 오므로(`{ action: "command" }`) 무엇을 하려 했는지는 방금 실패한 걸음에서 찾는다. */
function denyAction(state: EngineState, action: Record<string, unknown>) {
  const raw = textOf(action.action) ?? textOf(action.display_name) ?? "도구";
  const [, kind = raw, target] = /^([A-Za-z_]+)\(([\s\S]*)\)$/.exec(raw) ?? [];
  const named = kind === "command" ? { name: "Bash", input: { command: target } } : toolOf(kind, { Path: target, Url: target, Query: target });
  if (target) { deny(state, null, named.name, named.input); return; }
  const failed = [...state.byTool].filter(([id, tool]) => tool.step.state === "failed" && !state.denied.has(id)
    && (tool.step.name === named.name || (named.name === "Write" && tool.step.name === "Edit"))).at(-1);
  if (failed) deny(state, failed[0], failed[1].step.name, failed[1].input);
  else deny(state, null, clip(named.name, 80), {});
}

export function reduceAntigravity(state: EngineState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let event: unknown;
  try { event = JSON.parse(trimmed); } catch { return; }
  if (!isRecord(event) || restart(state, event)) return;
  const progress = state.progress;
  progress.lines += 1;

  if (event.event === "init") {
    progress.sessionId = textOf(event.conversation_id) ?? progress.sessionId;
    return;
  }

  if (event.event === "step_update") {
    const step = isRecord(event.step_update) ? event.step_update : {};
    const id = `step:${String(step.step_index)}`;
    const ended = step.state === "DONE" || step.state === "ERROR";
    if (step.step_type === "agent_response") {
      // 글은 조각으로 온다. 다 모였을 때 한 번에 적는다.
      const said = (state.drafts.get(id) ?? "") + (typeof step.text_delta === "string" ? step.text_delta : "");
      state.drafts.set(id, said);
      if (said.trim()) progress.accepted = true;
      if (!ended) return;
      state.drafts.delete(id);
      if (said.trim()) { pushNote(state, said.trim()); progress.reply = said.trim(); }
      return;
    }
    if (step.step_type !== "tool") return;
    const info = isRecord(step.tool_info) ? step.tool_info : {};
    const tool = toolOf(textOf(step.tool_name) ?? textOf(info.name) ?? "도구", isRecord(info.parameters) ? info.parameters : {});
    if (!state.byTool.has(id)) pushTool(state, id, tool.name, tool.input);
    if (ended) endTool(state, id, step.state === "ERROR");
    return;
  }

  if (event.event !== "result") return;
  const result = isRecord(event.result) ? event.result : {};
  progress.finished = true;
  progress.sessionId = textOf(result.conversation_id) ?? progress.sessionId;
  progress.usage = isRecord(result.usage) ? result.usage : null;
  for (const action of Array.isArray(result.denied_actions) ? result.denied_actions : []) {
    if (isRecord(action)) denyAction(state, action);
  }
  const reply = textOf(result.response)?.trim() ?? "";
  if (result.status === "SUCCESS" && reply) { progress.reply = reply; progress.accepted = true; return; }
  const error = textOf(result.error);
  progress.failed = true;
  progress.reply = "";
  progress.sessionMissing = Boolean(error && /conversation .* not found/i.test(error));
  progress.error = clip(error ?? blockedText(state) ?? "에이전트가 답을 끝내지 못했습니다.", 1_000);
  if (error) progress.errors.push(clip(error, 1_000));
}

export const antigravityEngine: BotEngine = {
  id: "antigravity",
  testedVersion: ANTIGRAVITY_TESTED_VERSION,
  live: false,
  ownsSession: true,
  command: (turn) => ({ args: antigravityArguments(turn), settings: antigravitySettings(turn.bot, turn.attachments), stdin: antigravityLine(turn.text) }),
  reduce: reduceAntigravity,
};
