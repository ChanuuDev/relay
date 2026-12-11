import path from "node:path";
import { isChatNoReply, type ChatActivity, type ChatAttachment, type ChatDenial, type ChatStep, type NativeBot, type NativeBotRate, type NativeBotRateWindow } from "@relay/core";
import { botPermissions, denialOf } from "./permissions";

/**
 * Claude Code 엔진: 봇의 한 차례를 `claude -p --output-format stream-json`으로 돌린다.
 * 여기에는 프로세스가 없다. 넘길 인자와 설정을 만들고, 받은 줄을 걸음·답·실패로 옮기는 일만 한다.
 * 줄 모양은 Claude Code 2.1.341에서 확인했다. 모르는 줄은 버리므로 새 종류의 줄이 생겨도 깨지지 않는다.
 */

export const CLAUDE_TESTED_VERSION = "2.1.341";

/** 진행 과정으로 남기는 걸음 수와 글 길이. 화면이 답을 기다리며 1초마다 다시 받는 값이라 크게 두지 않는다. */
const STEPS_KEPT = 80;
const NOTES_KEPT = 12;
const ERRORS_KEPT = 5;
const DENIALS_KEPT = 20;
const STEP_TEXT = 2_000;
const DETAIL_TEXT = 160;

export type ClaudeCommandInput = {
  bot: Pick<NativeBot, "name" | "level" | "projectPaths" | "allowedTools" | "model" | "effort" | "budgetUsd">;
  /** 봇의 집 폴더(작업 폴더). */
  home: string;
  /** 이 차례의 설정 파일을 둘 자리. 실행기가 settings를 이 경로에 적는다. */
  settingsPath: string;
  sessionId: string;
  resume: boolean;
  /** 채팅 제목. 세션 이름에 쓴다. */
  title: string;
  attachments?: readonly ChatAttachment[];
};

export type ClaudeCommand = { args: string[]; settings: Record<string, unknown> };

const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/** 세션 이름. 인자가 옵션으로 읽히지 않게 앞의 `-`를 떼고 한 줄로 줄인다. */
export function sessionName(bot: string, title: string): string {
  const name = oneLine(`${bot} · ${title}`.replace(/[\x00-\x1f\x7f]/g, " ")).replace(/^-+/, "");
  return clip(name || "Relay 봇", 80);
}

/**
 * 차례 하나의 인자와 설정. 보낼 글은 인자가 아니라 표준 입력으로 준다.
 * 허락·금지 규칙은 인자가 아니라 설정 파일에 적는다. 첨부 경로에 쉼표나 공백이 있어도 깨지지 않고, 명령 줄 길이 한도에도 걸리지 않는다.
 */
export function claudeCommand(input: ClaudeCommandInput): ClaudeCommand {
  const permissions = botPermissions(input.bot, input.attachments ?? []);
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (input.resume) args.push("--resume", input.sessionId, "--allow-account-switch");
  else args.push("--session-id", input.sessionId);
  args.push("--name", sessionName(input.bot.name, input.title));
  args.push("--permission-mode", permissions.mode);
  if (permissions.mode === "acceptEdits") args.push("--permission-prompts", "none");
  if (permissions.tools) args.push("--tools", permissions.tools.join(","));
  for (const directory of permissions.directories) args.push("--add-dir", directory);
  args.push("--strict-mcp-config", "--settings", input.settingsPath);
  if (input.bot.model) args.push("--model", input.bot.model);
  if (input.bot.effort) args.push("--effort", input.bot.effort);
  if (input.bot.budgetUsd) args.push("--max-budget-usd", String(input.bot.budgetUsd));
  return {
    args,
    settings: {
      // 기억을 사용자의 `~/.claude/projects` 아래가 아니라 봇의 집 폴더에 둔다.
      autoMemoryDirectory: path.join(input.home, "memory"),
      permissions: { allow: permissions.allow, deny: permissions.deny },
    },
  };
}

/** 다른 에이전트 세션이 남긴 환경 변수. 봇이 남의 세션 ID로 Relay 기록을 고치지 않게 지운다. */
const SESSION_VARIABLES = ["CODEX_THREAD_ID", "GROK_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID"];

/**
 * 봇 프로세스의 환경. `CLAUDE*`(로그인 자리를 가리키는 `CLAUDE_CONFIG_DIR`은 남긴다)와 `ORCA_*`,
 * 다른 에이전트의 세션 ID를 지우고 Relay가 주는 값을 더한다.
 */
export function botEnvironment(base: Record<string, string | undefined>, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper.startsWith("CLAUDE") && upper !== "CLAUDE_CONFIG_DIR") continue;
    if (upper.startsWith("ORCA_") || upper.startsWith("RELAY_BOT_") || upper === "RELAY_CHAT_ID" || upper === "RELAY_RUN_ID" || SESSION_VARIABLES.includes(upper)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/** 줄을 읽어 쌓는 진행 상태. */
export type EngineProgress = {
  steps: ChatStep[];
  tools: number;
  lastTool: string | null;
  notes: string[];
  errors: string[];
  denials: ChatDenial[];
  /** `result` 줄을 받았다(차례가 끝났다). */
  finished: boolean;
  /** 끝났고 실패했다. */
  failed: boolean;
  reply: string;
  error: string | null;
  /** 이어 가려던 세션이 없다. 새 세션으로 다시 보내면 된다. */
  sessionMissing: boolean;
  sessionId: string | null;
  model: string | null;
  cliVersion: string | null;
  apiKeySource: string | null;
  rate: NativeBotRate | null;
  turns: number | null;
  costUsd: number | null;
  durationMs: number | null;
  usage: Record<string, unknown> | null;
  /** 읽은 줄 수(진행이 있었는지 가리는 데 쓴다). */
  lines: number;
  /** 세션이 없어 새 세션으로 다시 돌았다. sessionId는 새 세션의 것이다. */
  restarted: boolean;
};

type ToolStep = Extract<ChatStep, { kind: "tool" }>;

/** 진행 상태와, 도구 호출 ID로 그 걸음을 찾는 표. */
export type EngineState = { progress: EngineProgress; byTool: Map<string, { step: ToolStep; input: unknown }>; denied: Set<string>; suggestRules: boolean };

/** suggestRules: 거부된 호출에 「이 명령 허락」 규칙을 붙일지. 더 허락한 규칙을 쓰는 수준(작업)에서만 켠다. */
export function createEngineState(options: { suggestRules?: boolean } = {}): EngineState {
  return {
    suggestRules: options.suggestRules !== false,
    progress: {
      steps: [], tools: 0, lastTool: null, notes: [], errors: [], denials: [], finished: false, failed: false, reply: "", error: null,
      sessionMissing: false, sessionId: null, model: null, cliVersion: null, apiKeySource: null, rate: null, turns: null, costUsd: null,
      durationMs: null, usage: null, lines: 0, restarted: false,
    },
    byTool: new Map(),
    denied: new Set(),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** 긴 경로는 뒤쪽(파일 이름 쪽)을 남긴다. */
function tailClip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `…${chars.slice(chars.length - max + 1).join("")}` : value;
}

/** 도구가 한 일의 한 줄: 실행한 명령, 읽은 파일, 찾은 말. */
export function toolDetail(name: string, input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const pick = (key: string) => text(input[key]);
  switch (name) {
    case "Bash": case "PowerShell": { const command = pick("command"); return command ? clip(oneLine(command), DETAIL_TEXT) : undefined; }
    case "Read": case "Write": case "Edit": case "MultiEdit": case "NotebookEdit": {
      const file = pick("file_path") ?? pick("notebook_path");
      return file ? tailClip(file.replaceAll("\\", "/"), DETAIL_TEXT) : undefined;
    }
    case "Glob": case "Grep": {
      const pattern = pick("pattern"); const where = pick("path");
      if (!pattern) return undefined;
      return clip(where ? `${pattern} · ${tailClip(where.replaceAll("\\", "/"), 60)}` : pattern, DETAIL_TEXT);
    }
    case "Skill": return pick("skill") ?? undefined;
    case "Task": case "Agent": { const what = pick("description") ?? pick("prompt"); return what ? clip(oneLine(what), DETAIL_TEXT) : undefined; }
    case "WebFetch": return pick("url") ? clip(pick("url")!, DETAIL_TEXT) : undefined;
    case "WebSearch": return pick("query") ? clip(pick("query")!, DETAIL_TEXT) : undefined;
    default: return undefined;
  }
}

function rateWindow(value: unknown): NativeBotRateWindow | undefined {
  if (!isRecord(value)) return undefined;
  const utilization = number(value.utilization); const resetsAt = number(value.resetsAt); const status = text(value.status);
  return { ...(utilization !== null ? { utilization } : {}), ...(resetsAt !== null ? { resetsAt } : {}), ...(status ? { status } : {}) };
}

function pushStep(state: EngineState, step: ChatStep) {
  state.progress.steps.push(step);
  // 표에 든 걸음은 객체로 이어져 있어, 앞을 잘라 내도 뒤에 오는 결과가 제 걸음을 찾는다.
  if (state.progress.steps.length > STEPS_KEPT * 2) state.progress.steps.splice(0, state.progress.steps.length - STEPS_KEPT);
}

function deny(state: EngineState, id: string | null, tool: string, input: unknown) {
  if (id) { if (state.denied.has(id)) return; state.denied.add(id); }
  const known = id ? state.byTool.get(id) : undefined;
  if (known) known.step.state = "failed";
  const denial = denialOf(tool, input ?? known?.input, toolDetail(tool, input ?? known?.input));
  if (!state.suggestRules) delete denial.rule;
  state.progress.denials.push(denial);
  if (state.progress.denials.length > DENIALS_KEPT) state.progress.denials.splice(0, state.progress.denials.length - DENIALS_KEPT);
}

/**
 * 줄 하나를 읽어 진행 상태에 반영한다. JSON이 아닌 줄과 모르는 줄은 버린다.
 * 서브에이전트의 속 걸음(`parent_tool_use_id`가 붙은 줄)은 옮기지 않는다. 서브에이전트는 도구 걸음 하나로 보인다.
 */
export function reduceLine(state: EngineState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let event: unknown;
  try { event = JSON.parse(trimmed); } catch { return; }
  if (!isRecord(event)) return;
  const type = event.type;
  if (type === "relay_retry") {
    // 지킴이가 새 세션으로 다시 돌린다는 표시다. 앞의 시도(세션 없음으로 끝남)에서 읽은 것을 버린다.
    const fresh = createEngineState().progress;
    fresh.restarted = true;
    fresh.sessionId = text(event.session_id);
    fresh.lines = state.progress.lines;
    state.progress = fresh;
    state.byTool.clear();
    state.denied.clear();
    return;
  }
  const progress = state.progress;
  progress.lines += 1;

  if (type === "system") {
    if (event.subtype === "init") {
      progress.sessionId = text(event.session_id) ?? progress.sessionId;
      progress.model = text(event.model) ?? progress.model;
      progress.cliVersion = text(event.claude_code_version) ?? progress.cliVersion;
      progress.apiKeySource = text(event.apiKeySource) ?? progress.apiKeySource;
    } else if (event.subtype === "permission_denied") {
      deny(state, text(event.tool_use_id), text(event.tool_name) ?? "도구", undefined);
    }
    return;
  }

  if (type === "rate_limit_event") {
    const info = event.rate_limit_info;
    if (!isRecord(info)) return;
    const windows = isRecord(info.unifiedWindows) ? info.unifiedWindows : {};
    const status = text(info.status); const resetsAt = number(info.resetsAt);
    const fiveHour = rateWindow(windows.five_hour); const sevenDay = rateWindow(windows.seven_day);
    progress.rate = {
      ...(status ? { status } : {}), ...(resetsAt !== null ? { resetsAt } : {}),
      ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}), at: Date.parse(String(event.written_at)) || Date.now(),
    };
    return;
  }

  if (type === "assistant" || type === "user") {
    if (event.parent_tool_use_id) return;
    const message = isRecord(event.message) ? event.message : {};
    const content = Array.isArray(message.content) ? message.content : [];
    if (type === "assistant") {
      progress.model = text(message.model) ?? progress.model;
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === "text") {
          const said = text(block.text)?.trim();
          if (said && !isChatNoReply(said)) { pushStep(state, { kind: "note", text: clip(said, STEP_TEXT) }); progress.notes.push(clip(said, 4_000)); }
          if (said) progress.reply = said;
        } else if (block.type === "tool_use") {
          const name = clip(text(block.name) ?? "도구", 80);
          const detail = toolDetail(name, block.input);
          const step: ToolStep = { kind: "tool", name, state: "running", ...(detail ? { detail } : {}) };
          pushStep(state, step);
          progress.tools += 1;
          progress.lastTool = name;
          const id = text(block.id);
          if (id) state.byTool.set(id, { step, input: block.input });
        }
      }
      return;
    }
    for (const block of content) {
      if (!isRecord(block) || block.type !== "tool_result") continue;
      const known = state.byTool.get(text(block.tool_use_id) ?? "");
      if (known && known.step.state === "running") known.step.state = block.is_error === true ? "failed" : "done";
    }
    return;
  }

  if (type === "result") {
    progress.finished = true;
    progress.failed = event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success");
    progress.sessionId = text(event.session_id) ?? progress.sessionId;
    progress.turns = number(event.num_turns);
    progress.costUsd = number(event.total_cost_usd);
    progress.durationMs = number(event.duration_ms);
    progress.usage = isRecord(event.usage) ? event.usage : null;
    const errors = Array.isArray(event.errors) ? event.errors.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
    const result = text(event.result)?.trim() ?? "";
    if (result) progress.reply = result;
    if (progress.failed) {
      progress.sessionMissing = event.startup_failure_reason === "resume_target_not_found" || errors.some((item) => /No conversation found with session ID/i.test(item));
      progress.error = clip(errors.join("\n") || result || failureLabel(event), 1_000);
      for (const item of errors) progress.errors.push(clip(item, 1_000));
      // 실패한 차례의 글은 답이 아니라 오류다.
      progress.reply = "";
    }
    if (Array.isArray(event.permission_denials)) {
      for (const item of event.permission_denials) {
        if (!isRecord(item)) continue;
        // `permission_denied` 줄로 이미 적은 거부는 다시 적지 않는다(줄을 놓쳤을 때만 여기서 채운다).
        deny(state, text(item.tool_use_id), text(item.tool_name) ?? "도구", item.tool_input);
      }
    }
    return;
  }
}

function failureLabel(event: Record<string, unknown>): string {
  const subtype = text(event.subtype);
  if (subtype === "error_max_turns") return "차례 수 한도에 닿아 멈췄습니다.";
  if (subtype === "error_max_budget_usd") return "이 봇에 정한 비용 한도에 닿아 멈췄습니다.";
  const reason = text(event.terminal_reason);
  return reason ? `에이전트가 답을 끝내지 못했습니다 (${reason}).` : "에이전트가 답을 끝내지 못했습니다.";
}

/** 한도에 걸린 상태인지. `allowed`가 아닌 값은 모두 한도 경고로 본다. */
export const isRateLimited = (rate: NativeBotRate | null | undefined): boolean => Boolean(rate?.status && rate.status !== "allowed" && rate.status !== "allowed_warning");

/** 실패한 까닭의 글이 구독 한도를 말하는지(`rate_limit_event` 없이 글로만 알려 줄 때). */
export const saysRateLimited = (error: string): boolean => /usage limit reached|hit your (?:\w+ )?limit|(?:5-hour|weekly|session) limit reached|rate_limit_error/i.test(error);

/**
 * 화면에 보일 진행 과정. final이면 차례가 끝난 것이다:
 * 마지막 글은 답이므로 걸음에서 빼고, 실행 중으로 남은 도구는 끝난 것으로(실패한 차례면 실패로) 적는다.
 */
export function activityOf(progress: EngineProgress, options: { final?: boolean; queued?: boolean; failed?: boolean } = {}): ChatActivity {
  let steps = progress.steps.map((step) => ({ ...step }));
  let notes = progress.notes;
  // `result` 줄 없이 끝난 차례(끊김·멈춤·시간 초과)는 실패로 본다.
  const failed = options.failed ?? (progress.failed || !progress.finished);
  if (options.final) {
    if (!failed && progress.reply) {
      const last = steps.map((step, index) => ({ step, index })).filter(({ step }) => step.kind === "note").pop();
      if (last && last.step.kind === "note" && (last.step.text === clip(progress.reply, STEP_TEXT) || progress.reply.startsWith(last.step.text.replace(/…$/, "")))) {
        steps.splice(last.index, 1);
        notes = notes.slice(0, -1);
      }
    }
    for (const step of steps) if (step.kind === "tool" && step.state === "running") step.state = failed ? "failed" : "done";
  }
  steps = steps.slice(-STEPS_KEPT);
  const stats = {
    ...(progress.turns !== null ? { turns: progress.turns } : {}), ...(progress.costUsd !== null ? { costUsd: progress.costUsd } : {}),
    ...(progress.durationMs !== null ? { durationMs: progress.durationMs } : {}), ...(progress.model ? { model: progress.model } : {}),
  };
  return {
    tools: progress.tools,
    ...(progress.lastTool ? { lastTool: progress.lastTool } : {}),
    notes: notes.slice(-NOTES_KEPT),
    errors: progress.errors.slice(-ERRORS_KEPT),
    steps,
    ...(options.queued ? { queued: true } : {}),
    ...(progress.denials.length ? { denials: progress.denials.slice(-DENIALS_KEPT) } : {}),
    ...(options.final && progress.finished && Object.keys(stats).length ? { stats } : {}),
  };
}
