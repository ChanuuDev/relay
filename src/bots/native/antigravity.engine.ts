import { homedir } from "node:os";
import path from "node:path";
import { acpInput } from "./antigravity-acp";
import type { BotEngine, EngineTurn } from "./engines";
import { RELAY_RULES } from "./permissions";
import { blockedText, clip, deny, endTool, isRecord, missSteer, numberOf, planText, pushNote, pushPlan, pushTool, reduceAsk, responseImages, restart, textOf, type EngineState } from "./progress";

/**
 * Antigravity 엔진: 봇의 한 차례를 `agy --input-format stream-json --output-format stream-json`으로 돌린다(1.5.28에서 확인).
 *
 * 전체 액세스는 CLI 설정을 따르고 플랜·작업에서만 `--settings`로 덮어쓴다. `agentMode`를 비우지 않으면
 * 자동 모드가 되어 명령이 그냥 돈다. `request-review`에서는 작업 폴더(집 폴더와 `--add-dir`) 안의 읽기·쓰기는 되고,
 * 그 밖의 읽기·쓰기와 명령은 허락 목록에 있어야 한다. **허락하지 않은 명령을 부르면 답 없이 차례가 끝난다.**
 *
 * 설정(`bots.native.antigravityTransport: "acp"`)으로 켜면 전체 액세스의 일반 채팅만 `agy acp`로 돌린다(antigravity-acp.ts).
 * 그 차례의 일지도 같은 꼴이라 아래 리듀서가 그대로 읽는다. 플랜·작업 수준과 예약·전달은 늘 stream-json이다.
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

export function antigravitySettings(bot: Pick<EngineTurn["bot"], "level" | "allowedTools">, attachments: EngineTurn["attachments"] = []): Record<string, unknown> | undefined {
  if (bot.level === "full") return undefined;
  const base = { agentMode: "", toolPermission: "request-review" };
  // 폴더를 적으면 그 아래를 모두 읽을 수 있다.
  const attached = [...SKILL_FOLDERS, ...attachments.flatMap((item) => (item.path ? [item.path] : []))].map((target) => `read_file(${target.replaceAll("\\", "/")})`);
  if (bot.level === "read") return { ...base, permissions: { allow: [...translated(RELAY_RULES), ...attached], deny: ["write_file(*)"] } };
  return { ...base, permissions: { allow: [...new Set([...translated([...RELAY_RULES, ...bot.allowedTools]), ...attached])], deny: [] } };
}

type Workspace = Pick<EngineTurn, "bot"> & Partial<Pick<EngineTurn, "home" | "cwd" | "mode">>;

// 스페이스에서 실행해도 봇 폴더의 지침과 .agents/hooks.json을 함께 읽는다.
function folders({ bot, home, cwd }: Workspace) {
  const paths = new Set(bot.projectPaths);
  if (home && cwd && cwd !== home) paths.add(home);
  return paths;
}

export function antigravityArguments(turn: Workspace & Pick<EngineTurn, "sessionId" | "resume" | "files" | "goal">, compact = false): string[] {
  const { bot } = turn;
  const args = compact ? ["--print", "/compact"] : ["--input-format", "stream-json"];
  args.push("--output-format", "stream-json");
  if (turn.goal?.action === "set") args.push("--disable-slash-commands=false");
  if (bot.level !== "full") args.push("--settings", turn.files.settings);
  if (turn.resume) args.push("--conversation", turn.sessionId);
  for (const folder of folders(turn)) args.push("--add-dir", folder);
  if (bot.model) args.push("--model", bot.model);
  // 모델을 고르지 않으면 추론 강도도 정하지 않는다. 기본 모델의 이름에 이미 강도가 들어 있다.
  if (bot.model && bot.effort) args.push("--effort", bot.effort);
  if (turn.mode === "plan") args.push("--mode", "plan");
  else if (bot.level === "full") args.push("--dangerously-skip-permissions");
  return args;
}

/** `agy acp`로 띄울 때의 인자. 모델과 추론 강도는 인자가 아니라 세션을 연 뒤에 정한다. 전체 액세스에서만 쓴다. */
export function antigravityAcpArguments(turn: Workspace): string[] {
  const args = ["acp", "--dangerously-skip-permissions"];
  for (const folder of folders(turn)) args.push("--add-dir", folder);
  return args;
}

/** 표준 입력으로 줄 사용자 말 한 줄. */
export const antigravityLine = (said: string): string =>
  `${JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: said }] } })}\n`;

/** 도구 이름과 값을 화면이 아는 것으로 옮긴다. */
function toolOf(name: string, parameters: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  const pick = (...keys: string[]) => keys.map((key) => textOf(parameters[key])).find((value) => value !== null) ?? undefined;
  const file = pick("Path", "AbsolutePath", "TargetFile", "file_path", "path", "ImagePath");
  switch (name) {
    case "run_command": return { name: "Bash", input: { command: pick("CommandLine") } };
    case "read_file": case "view_file": return { name: "Read", input: { file_path: file } };
    case "view_image": case "read_image": return { name: "ViewImage", input: { file_path: file } };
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

  if (event.event === "steer.failed" || event.type === "steer.failed") {
    missSteer(state, typeof event.count === "number" ? event.count : 1);
    return;
  }

  if (reduceAsk(state, event)) return;

  if (event.event === "plan" && !state.compactSession) {
    pushPlan(state, textOf(event.text) ?? planText(event.entries));
    return;
  }

  // `agy acp`가 알려 준 컨텍스트 사용량. 값이 온전할 때만 적는다.
  if (event.event === "context") {
    const used = numberOf(event.used), size = numberOf(event.size);
    if (used !== null && size !== null && used > 0 && size > 0 && used <= size) progress.context = { used, window: size };
    return;
  }

  if (event.event === "init") {
    if (state.compactSession) return;
    progress.sessionId = textOf(event.conversation_id) ?? progress.sessionId;
    return;
  }

  if (event.event === "step_update") {
    if (state.compactSession) return;
    const step = isRecord(event.step_update) ? event.step_update : {};
    const id = `step:${String(step.step_index)}`;
    const ended = step.state === "DONE" || step.state === "ERROR";
    if (step.step_type === "plan" && step.state !== "ERROR") {
      pushPlan(state, planText(step.entries ?? step.plan, step.explanation));
      return;
    }
    if (step.step_type === "user_input" && step.state === "DONE") {
      progress.accepted = true;
      if (progress.goal?.status === "starting") progress.goal.status = "active";
    }
    if (step.step_type === "agent_image" && step.state === "DONE") {
      responseImages(state, step.image_ids);
      return;
    }
    if (step.step_type === "agent_response") {
      // 글은 조각으로 온다. 다 모였을 때 한 번에 적는다.
      const said = (ended && textOf(step.text)) || (state.drafts.get(id) ?? "") + (typeof step.text_delta === "string" ? step.text_delta : "");
      state.drafts.set(id, said);
      if (said.trim()) progress.accepted = true;
      if (!ended) return;
      state.drafts.delete(id);
      if (said.trim()) {
        pushNote(state, said.trim());
        if (step.state === "DONE") progress.reply = said.trim();
      }
      if (step.state === "DONE" && Array.isArray(step.content)) responseImages(state, state.images?.blocks(step.content));
      return;
    }
    if (step.step_type !== "tool") return;
    const info = isRecord(step.tool_info) ? step.tool_info : {};
    const tool = toolOf(textOf(step.tool_name) ?? textOf(info.name) ?? "도구", isRecord(info.parameters) ? info.parameters : {});
    if (!state.byTool.has(id)) pushTool(state, id, tool.name, tool.input);
    if (ended) endTool(state, id, step.state === "ERROR", {
      ids: step.image_ids, content: info.content ?? step.content,
      input: tool.input.file_path ? tool.input : undefined,
    });
    return;
  }

  if (event.event !== "result") return;
  const result = isRecord(event.result) ? event.result : {};
  progress.finished = true;
  progress.usage = isRecord(result.usage) ? result.usage : null;
  if (state.compactSession) {
    const id = textOf(result.conversation_id) ?? textOf(event.conversation_id);
    const stopped = /timeout|timed.out|cancel|interrupt|error|abort|limit|fail/i.test(textOf(result.finished_reason) ?? "");
    if (result.status !== "SUCCESS" || id !== state.compactSession || stopped || result.error || (Array.isArray(result.denied_actions) && result.denied_actions.length)) {
      progress.failed = true;
      progress.reply = "";
      progress.error = clip(textOf(result.error) ?? "현재 대화의 컨텍스트 정리 결과를 확인하지 못했습니다.", 1_000);
      return;
    }
    progress.sessionId = id;
    progress.accepted = true;
    progress.reply = textOf(result.response)?.trim() || "컨텍스트 정리 요청을 처리했습니다.";
    return;
  }
  progress.sessionId = textOf(result.conversation_id) ?? progress.sessionId;
  for (const action of Array.isArray(result.denied_actions) ? result.denied_actions : []) {
    if (isRecord(action)) denyAction(state, action);
  }
  const last = progress.steps.at(-1);
  const clean = !result.error && !(Array.isArray(result.denied_actions) && result.denied_actions.length);
  const fallback = last?.kind === "note" && last.text === progress.reply ? progress.reply
    : last?.kind === "tool" && last.name === "ResponseImage" && last.images?.length ? "이미지를 첨부했습니다." : "";
  const reply = textOf(result.response)?.trim() || (clean ? fallback : "");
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
  live: true,
  ownsSession: true,
  command: (turn) => {
    if (turn.transport === "acp" && turn.bot.level === "full") return { args: antigravityAcpArguments(turn), stdin: acpInput({ sessionId: turn.resume ? turn.sessionId : null, cwd: turn.cwd ?? turn.home, model: turn.bot.model, effort: turn.bot.model ? turn.bot.effort : null, text: turn.text }) };
    const compact = turn.resume && turn.text === "/compact";
    const text = turn.goal?.action === "set" ? `/goal ${turn.goal.objective}\n\n${turn.text}`
      : turn.promptCommand ? `/${turn.promptCommand} ${turn.text}` : turn.text;
    return { args: antigravityArguments(turn, compact), settings: antigravitySettings(turn.bot, turn.attachments), stdin: compact ? "" : antigravityLine(text) };
  },
  reduce: reduceAntigravity,
};
