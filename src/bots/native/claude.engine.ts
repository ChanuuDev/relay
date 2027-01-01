import path from "node:path";
import { isChatNoReply, nativeBotMcpServers, type ChatAttachment, type NativeBot, type NativeBotRateWindow } from "@relay/core";
import type { BotEngine } from "./engines";
import { botPermissions, QUESTION_TOOL, rulePath, suggestRule } from "./permissions";
import { agentOf, appendStep, finishDelegation, reduceChild, startDelegation } from "./subagents";
import { clip, deny, endTool, isRecord, missSteer, numberOf, oneLine, planText, pushNote, pushPlan, pushTool, reduceAsk, responseImages, restart, textOf, type EngineAsk, type EngineState } from "./progress";

/**
 * Claude Code 엔진: 봇의 한 차례를 `claude -p --output-format stream-json`으로 돌린다.
 * 여기에는 프로세스가 없다. 넘길 인자와 설정을 만들고, 받은 줄을 걸음·답·실패로 옮기는 일만 한다.
 * 줄 모양은 Claude Code 2.1.341에서 확인했다(질문 도구의 왕복은 2.1.347). 모르는 줄은 버리므로 새 종류의 줄이 생겨도 깨지지 않는다.
 */

export const CLAUDE_TESTED_VERSION = "2.1.347";

const ASK_TEXT = 4_000;

export type ClaudeCommandInput = {
  bot: Pick<NativeBot, "name" | "level" | "projectPaths" | "allowedTools" | "model" | "effort" | "mcp">;
  /** 봇의 집 폴더. 지침과 기억이 여기 있다. */
  home: string;
  /** CLI를 띄울 폴더(스페이스의 작업 디렉토리). 없으면 집 폴더에서 띄운다. */
  cwd?: string;
  /** 이 차례의 설정 파일을 둘 자리. 실행기가 settings를 이 경로에 적는다. */
  settingsPath: string;
  plan?: boolean;
  sessionId: string;
  resume: boolean;
  /** 봇의 MCP 서버를 적을 자리. 봇에게 MCP 서버가 있으면 실행기가 이 경로에 적는다. */
  mcpPath?: string;
  /** 채팅 제목. 세션 이름에 쓴다. */
  title: string;
  attachments?: readonly ChatAttachment[];
  /** 허락하지 않은 일을 하려 할 때 화면에 물어본다(표준 입력과 출력으로 묻고 답한다). 아니면 묻지 않고 거부한다. */
  ask?: boolean;
  /** 에이전트가 질문 도구(`AskUserQuestion`)로 사용자에게 물을 수 있다. 전체 액세스에서도 받는다. */
  question?: boolean;
};

/** mcp: 실행기가 mcpPath에 적을 글. 전체 액세스에서는 사용자 MCP에 추가한다. */
export type ClaudeCommand = { args: string[]; settings: Record<string, unknown>; mcp?: string; env?: Record<string, string> };

/** 작업 디렉토리에서 띄운 차례에 붙이는 한 줄 안내. 인자로 넘기므로 줄을 바꾸지 않는다. */
export const workDirNote = (home: string, cwd: string) =>
  `Relay 안내: 지금 작업 폴더는 스페이스에서 정한 작업 디렉토리(${cwd})이고, 당신의 집 폴더는 ${home} 입니다. 집 폴더의 지침을 그대로 따르고, 작업 디렉토리의 지침 파일은 그 프로젝트의 규칙이므로 요청이 없으면 고치지 않습니다.`;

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
  const ask = input.ask === true && permissions.mode !== "bypassPermissions";
  const question = input.question === true;
  // 허락과 질문은 같은 길(표준 입력과 출력)로 온다. 질문만 받는 차례에는 지킴이가 질문 밖의 요청을 화면에 묻지 않고 바로 정한다.
  const prompts = ask || question;
  // 읽기 수준의 `dontAsk`는 묻지 않고 거부하는 방식이고 질문 도구도 허락 목록과 상관없이 막는다(2.1.347에서 확인). 묻게 하려면 기본 방식으로 돈다.
  const mode = input.plan ? "plan" : prompts && permissions.mode === "dontAsk" ? "default" : permissions.mode;
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
  if (input.resume) args.push("--resume", input.sessionId, "--allow-account-switch");
  else args.push("--session-id", input.sessionId);
  args.push("--name", sessionName(input.bot.name, input.title));
  args.push("--permission-mode", mode);
  if (prompts) args.push("--permission-prompt-tool", "stdio");
  else if (mode === "acceptEdits") args.push("--permission-prompts", "none");
  if (permissions.tools) args.push("--tools", [...permissions.tools, ...(question ? [QUESTION_TOOL] : [])].join(","));
  // 작업 디렉토리에서 띄우면 집 폴더를 더해, 그 폴더의 지침(CLAUDE.md)을 읽게 한다(2.1.347에서 확인).
  const apart = Boolean(input.cwd) && input.cwd !== input.home;
  if (apart) args.push("--add-dir", input.home);
  for (const directory of permissions.directories) args.push("--add-dir", directory);
  // 작업 디렉토리의 프로젝트 설정(권한 규칙·훅)이 봇의 권한을 넓히지 않게 사용자 설정만 읽는다. 그 폴더의 CLAUDE.md는 그대로 읽힌다.
  if (apart && input.bot.level !== "full") args.push("--setting-sources", "user");
  if (apart) args.push("--append-system-prompt", workDirNote(input.home, input.cwd!));
  // 읽기 수준에는 MCP 서버를 붙이지 않는다. 그 도구가 읽기만 하는지 알 수 없다.
  const servers = input.mcpPath && input.bot.level !== "read" ? nativeBotMcpServers(input.bot.mcp) : [];
  if (servers.length) args.push("--mcp-config", input.mcpPath!);
  if (input.bot.level !== "full") args.push("--strict-mcp-config");
  args.push("--settings", input.settingsPath);
  if (input.bot.model) args.push("--model", input.bot.model);
  if (input.bot.effort) args.push("--effort", input.bot.effort);
  const allow = input.bot.level === "work" ? [...permissions.allow, ...servers.map((name) => `mcp__${name}`)] : permissions.allow;
  return {
    args,
    ...(servers.length ? { mcp: input.bot.mcp } : {}),
    ...(apart ? { env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" } } : {}),
    settings: {
      // 자동 기억이 켜진 구버전에서도 봇의 원본과 다른 차례를 읽지 않게 한다.
      autoMemoryEnabled: false,
      autoMemoryDirectory: path.join(path.dirname(input.settingsPath), "engine-memory"),
      ...(input.bot.level === "full" ? {} : {
        permissions: { allow, deny: [...permissions.deny, ...GUARDED.map((name) => `Edit(${rulePath(input.home)}/${name})`), ...(question ? [] : [QUESTION_TOOL]), ...PLAN_TOOLS] },
      }),
    },
  };
}

/** 봇이 고치지 못하게 막는 자리: 차례의 일지와 설정, 다음 차례의 권한이나 도구를 바꿀 수 있는 파일. */
const GUARDED = ["runs/**", ".claude/**", ".mcp.json"];

/** 화면에 창이 있어야 쓸 수 있는 플랜 도구. 봇에게는 주지 않는다. 질문 도구는 질문을 받지 않는 차례(예약·전달)에만 함께 막는다. */
const PLAN_TOOLS = ["EnterPlanMode", "ExitPlanMode"];

/** 표준 입력으로 줄 사용자 말 한 줄(`--input-format stream-json`). */
export function userLine(said: string, followUp = false, objective?: string): string {
  const content = [{ type: "text", text: said }];
  // stream-json은 마지막 텍스트 블록에서 명령을 읽는다. 지침·첨부를 목표 조건(4,000자)에 섞지 않는다.
  if (objective) content.push({ type: "text", text: `/goal ${objective}` });
  if (followUp) content.push({ type: "text", text: "(Relay Chat · 작업 중에 받은 추가 메시지입니다. 질문이 있으면 필요한 확인 직후 결과나 경로를 채팅 본문에 먼저 답하고 남은 작업을 계속하세요. 도구 출력은 사용자에게 답변으로 표시되지 않습니다.)" });
  return `${JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null })}\n`;
}

/**
 * 사용자의 말이 아니라 백그라운드 작업의 알림으로 돈 차례의 `result`인가(2.1.354에서 확인).
 * 앞 차례가 남긴 작업이 있으면 CLI는 이 줄을 먼저 내고 나서 사용자의 말을 읽는다. 답이 끝난 것으로 보고 표준 입력을 닫으면 그 뒤의 질문과 더한 말이 닿지 못한다.
 */
export const noticeResult = (event: Record<string, unknown>): boolean => isRecord(event.origin) && event.origin.kind === "task-notification";

/** 허락을 묻는 요청에 돌려줄 답. always면 이번 차례가 끝날 때까지 같은 것을 다시 묻지 않게 한다. */
export function permissionResponse(ask: { rule?: string; input: unknown }, answer: "allow" | "always" | "deny", message?: string): Record<string, unknown> {
  const rule = answer === "always" && ask.rule ? /^([A-Za-z][A-Za-z0-9_]*)(?:\((.*)\))?$/.exec(ask.rule) : null;
  return answer === "deny"
    ? { behavior: "deny", message: message ?? "주인이 이 일을 허락하지 않았습니다. 다른 길로 돌아가지 말고, 무엇을 왜 하려 했는지 답에 적으세요." }
    : { behavior: "allow", updatedInput: ask.input ?? {}, ...(rule ? { updatedPermissions: [{ type: "addRules", rules: [{ toolName: rule[1], ...(rule[2] ? { ruleContent: rule[2] } : {}) }], behavior: "allow", destination: "session" }] } : {}) };
}

/** 요청 하나에 대한 답 한 줄(`control_response`). */
export const controlResponse = (requestId: string, response: Record<string, unknown>): string =>
  `${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: requestId, response } })}\n`;

/** 허락을 묻는 줄에 대한 답 한 줄. 지킴이가 물음을 맡지 않는 옛 실행에서 실행기가 줄 파일에 직접 적는다. */
export const permissionLine = (ask: EngineAsk, answer: "allow" | "always" | "deny", message?: string): string =>
  controlResponse(ask.id, permissionResponse(ask, answer, message));

function rateWindow(value: unknown): NativeBotRateWindow | undefined {
  if (!isRecord(value)) return undefined;
  const utilization = numberOf(value.utilization); const resetsAt = numberOf(value.resetsAt); const status = textOf(value.status);
  return { ...(utilization !== null ? { utilization } : {}), ...(resetsAt !== null ? { resetsAt } : {}), ...(status ? { status } : {}) };
}

/** 지금 기억하는 대화의 크기: 마지막 호출에 보낸 토큰(캐시에서 읽고 새로 적은 것까지). */
function noteContext(state: EngineState, usage: unknown) {
  if (!isRecord(usage)) return;
  const used = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].reduce((sum, key) => sum + (numberOf(usage[key]) ?? 0), 0);
  if (used > 0) state.progress.context = { ...state.progress.context, used };
}

/** 차례가 끝나며 알려 주는 모델마다의 컨텍스트 한도에서, 이 봇이 쓰는 모델의 것을 고른다. 서브에이전트가 쓴 모델도 함께 들어 있다. */
function noteWindow(state: EngineState, usage: unknown) {
  const { progress } = state;
  if (!progress.context || !isRecord(usage)) return;
  const entries = Object.entries(usage).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]));
  const model = progress.model;
  const own = entries.find(([name]) => name === model) ?? entries.find(([name]) => model !== null && name.replace(/\[.*$/, "") === model.replace(/\[.*$/, "")) ?? (entries.length === 1 ? entries[0] : undefined);
  const window = own ? numberOf(own[1].contextWindow) : null;
  if (window) progress.context = { ...progress.context, window };
}

/** 허락할지 정할 때 볼 글: 실행하려는 명령 전부, 고치려는 파일과 바꿀 글, 그 밖에는 넘긴 값. */
export function askDetail(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  // 다 보이지 않는 것을 허락하게 두지 않는다. 줄였으면 줄였다고 적는다.
  const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}\n… (${value.length - max}자 더 있음)` : value);
  const pick = (key: string) => textOf(input[key]);
  const file = pick("file_path") ?? pick("notebook_path");
  if (file) {
    const body = pick("content") ?? pick("new_string") ?? pick("new_source");
    return clip(body ? `${file}\n\n${body}` : file, ASK_TEXT);
  }
  const line = pick("command") ?? pick("url") ?? pick("query");
  if (line) return clip(line, ASK_TEXT);
  const raw = JSON.stringify(input);
  return raw === "{}" ? undefined : clip(raw, ASK_TEXT);
}

/** TaskUpdate는 제목을 다시 주지 않는다. 같은 차례에서 확인한 제목과 완료 상태만 표시한다. */
function taskResult(state: EngineState, id: string, result: Record<string, unknown>) {
  const known = state.byTool.get(id);
  if (known?.step.state !== "running" || !isRecord(known.input)) return;
  const { input, step } = known;
  if (step.name === "TodoWrite") return pushPlan(state, planText(input.todos));
  if (step.name !== "TaskCreate" && step.name !== "TaskUpdate") return;
  const titles = state.progress.taskTitles ??= new Map();
  const task = isRecord(result.task) ? result.task : {};
  const taskId = textOf(task.id) ?? textOf(result.taskId) ?? textOf(input.taskId);
  const subject = textOf(task.subject) ?? textOf(input.subject);
  if (taskId && subject) titles.set(taskId, subject);
  const title = subject ?? (taskId ? titles.get(taskId) ?? `할 일 #${taskId}` : null);
  const status = isRecord(result.statusChange) ? result.statusChange.to : input.status;
  const label = status === "completed" ? "완료" : status === "in_progress" ? "진행 중" : status === "deleted" ? "삭제"
    : status === "pending" || step.name === "TaskCreate" ? "예정" : subject ? "제목 변경" : null;
  if (title && label) pushNote(state, `${label} · ${oneLine(title)}`, false);
  if (taskId && status === "deleted") titles.delete(taskId);
}

/**
 * 줄 하나를 읽어 진행 상태에 반영한다. JSON이 아닌 줄과 모르는 줄은 버린다.
 * 서브에이전트의 속 걸음은 부모의 도구 호출 하나와 분리해 둔다.
 */
export function reduceLine(state: EngineState, line: string): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return;
  let event: unknown;
  try { event = JSON.parse(trimmed); } catch { return; }
  if (!isRecord(event)) return;
  const type = event.type;
  if (restart(state, event)) return;
  const progress = state.progress;
  progress.lines += 1;
  if (reduceAsk(state, event)) return;
  if (type === "relay.goal.cleared" && progress.goal) {
    progress.goal.status = "cleared";
    return;
  }
  const parent = textOf(event.parent_tool_use_id);
  if (parent && (type === "assistant" || type === "user" || type === "result")) {
    reduceChild(state, parent, event);
    return;
  }

  if (type === "tool_use_summary") {
    const summary = textOf(event.summary)?.trim();
    if (summary && !parent && progress.notes.at(-1) !== summary) pushNote(state, summary, false);
    return;
  }

  if (type === "steer.failed") {
    missSteer(state, typeof event.count === "number" ? event.count : 1);
    return;
  }

  // 지킴이가 물음을 맡는 실행에서는 아래 두 줄이 일지에 오지 않는다(열림·닫힘 줄로 바뀌어 온다). 옛 실행의 일지를 읽을 때만 쓴다.
  if (type === "control_request") {
    const request = isRecord(event.request) ? event.request : {};
    const id = textOf(event.request_id);
    if (request.subtype !== "can_use_tool" || !id || state.answered.has(id) || progress.asks.some((item) => item.id === id)) return;
    const tool = clip(textOf(request.tool_name) ?? "도구", 80);
    const detail = askDetail(request.input);
    const reason = textOf(request.description);
    const rule = state.suggestRules ? suggestRule(tool, request.input) : null;
    progress.accepted = true;
    progress.asks.push({
      id, tool, at: Date.now(), toolUseId: textOf(request.tool_use_id), input: request.input,
      ...(detail ? { detail } : {}), ...(reason ? { reason: clip(oneLine(reason), 300) } : {}), ...(rule ? { rule } : {}),
    });
    return;
  }

  if (type === "control_cancel_request") {
    progress.asks = progress.asks.filter((item) => item.id !== event.request_id);
    return;
  }

  if (type === "system") {
    const task = textOf(event.tool_use_id);
    if (task && (event.subtype === "task_started" || event.subtype === "task_progress" || event.subtype === "task_notification")) {
      if (!progress.subagents?.some(agent => agent.id === task) && event.task_type !== "local_agent") {
        const summary = textOf(event.summary);
        if (!parent && event.subtype === "task_notification" && summary) pushNote(state, summary, false);
        return;
      }
      const agent = agentOf(state, task);
      if (!agent) return;
      if (event.subtype === "task_notification") agent.state = event.status === "failed" ? "failed" : event.status === "stopped" ? "stopped" : "done";
      const text = textOf(event.summary) ?? (event.subtype === "task_progress" ? textOf(event.description) : null);
      if (text) appendStep(agent, { kind: agent.state === "failed" ? "error" : "note", text });
      return;
    }
    if (event.subtype === "init") {
      if (progress.finished) {
        // 도는 중에 더한 말로 새 차례가 이어진다. 앞의 답은 남겨 두고 다음 답 앞에 잇는다.
        if (!progress.failed && progress.reply && !isChatNoReply(progress.reply)) {
          progress.answers.push(progress.reply);
        }
        Object.assign(progress, { finished: false, failed: false, error: null, reply: "" });
      }
      progress.sessionId = textOf(event.session_id) ?? progress.sessionId;
      progress.model = textOf(event.model) ?? progress.model;
      progress.cliVersion = textOf(event.claude_code_version) ?? progress.cliVersion;
      progress.apiKeySource = textOf(event.apiKeySource) ?? progress.apiKeySource;
    } else if (event.subtype === "compact_boundary" && isRecord(event.compact_metadata)) {
      if (event.compact_metadata.trigger === "manual") {
        // 정리만 한 차례는 result에 본문이 없을 수 있다.
        progress.reply = "컨텍스트를 정리했습니다.";
        pushNote(state, progress.reply, false);
      } else if (event.compact_metadata.trigger === "auto") pushNote(state, "컨텍스트를 자동으로 정리했습니다.", false);
    } else if (event.subtype === "permission_denied") {
      deny(state, textOf(event.tool_use_id), textOf(event.tool_name) ?? "도구", undefined);
    }
    return;
  }

  if (type === "rate_limit_event") {
    const info = event.rate_limit_info;
    if (!isRecord(info)) return;
    const windows = isRecord(info.unifiedWindows) ? info.unifiedWindows : {};
    const status = textOf(info.status); const resetsAt = numberOf(info.resetsAt);
    const fiveHour = rateWindow(windows.five_hour); const sevenDay = rateWindow(windows.seven_day);
    progress.rate = {
      ...(status ? { status } : {}), ...(resetsAt !== null ? { resetsAt } : {}),
      ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}), at: Date.parse(String(event.written_at)) || Date.now(),
    };
    return;
  }

  if (type === "assistant" || type === "user") {
    const message = isRecord(event.message) ? event.message : {};
    const content = Array.isArray(message.content) ? message.content
      : type === "assistant" && typeof message.content === "string" ? [{ type: "text", text: message.content }] : [];
    if (type === "assistant") {
      // 로그인이나 한도 오류는 CLI가 모델 이름 자리에 `<synthetic>`을 적어 대신 알린다. 모델이 답한 것이 아니다.
      const own = message.model !== "<synthetic>";
      if (own) progress.model = textOf(message.model) ?? progress.model;
      noteContext(state, message.usage);
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (block.type === "text") {
          const said = textOf(block.text)?.trim();
          if (!own && progress.goal?.status === "starting" && said?.startsWith("Goal set:")) {
            progress.goal.status = "active";
            progress.accepted = true;
            continue;
          }
          if (said && !isChatNoReply(said)) pushNote(state, said, own);
          if (said && own) progress.accepted = true;
          if (said) progress.reply = said;
        } else if (block.type === "image" && own) {
          responseImages(state, state.images?.blocks([block]));
        } else if (block.type === "server_tool_use" || block.type === "mcp_tool_use") {
          const name = block.name === "web_search" ? "WebSearch" : block.name === "web_fetch" ? "WebFetch" : textOf(block.name) ?? "도구";
          pushTool(state, textOf(block.id), name, block.input);
        } else if (typeof block.type === "string" && block.type.endsWith("_tool_result")) {
          const error = isRecord(block.content) && String(block.content.type).endsWith("_error");
          endTool(state, textOf(block.tool_use_id), error || block.is_error === true, { content: block.content });
        } else if (block.type === "tool_use") {
          pushTool(state, textOf(block.id), textOf(block.name) ?? "도구", block.input);
          if (typeof block.id === "string" && typeof block.name === "string") startDelegation(state, block.id, block.name, block.input);
        }
      }
      return;
    }
    for (const block of content) {
      if (!isRecord(block) || block.type !== "tool_result") continue;
      finishDelegation(state, block, event.tool_use_result);
      if (progress.asks.length) progress.asks = progress.asks.filter((item) => item.toolUseId !== block.tool_use_id);
      const id = textOf(block.tool_use_id);
      const result = isRecord(event.tool_use_result) ? event.tool_use_result : {};
      const failed = block.is_error === true || result.success === false;
      if (!failed && id) taskResult(state, id, result);
      endTool(state, id, failed, { content: block.content });
    }
    return;
  }

  if (type === "result") {
    progress.finished = true;
    progress.asks = [];
    progress.failed = event.is_error === true || (typeof event.subtype === "string" && event.subtype !== "success");
    progress.sessionId = textOf(event.session_id) ?? progress.sessionId;
    const turns = numberOf(event.num_turns);
    progress.turns = turns !== null && progress.answers.length ? (progress.turns ?? 0) + turns : turns;
    progress.costUsd = numberOf(event.total_cost_usd);
    progress.durationMs = numberOf(event.duration_ms);
    progress.usage = isRecord(event.usage) ? event.usage : null;
    noteWindow(state, event.modelUsage);
    const errors = Array.isArray(event.errors) ? event.errors.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
    const structured = event.structured_output;
    const result = textOf(event.result)?.trim() || (!progress.failed && structured != null
      ? "```json\n" + JSON.stringify(structured, null, 2) + "\n```" : "");
    // 도중에 다음 요청이 들어오면 result 뒤에도 실행이 이어진다. 별도 assistant 글이 없던 답도 그 자리에 남긴다.
    if (!progress.failed && result && result !== progress.reply && !isChatNoReply(result)) pushNote(state, result);
    if (result) progress.reply = result;
    else if (!progress.failed && !progress.reply && progress.imageSteps?.some(item => item.step.name === "ResponseImage")) progress.reply = "이미지를 첨부했습니다.";
    if (!progress.failed) progress.accepted = true;
    else {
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
        deny(state, textOf(item.tool_use_id), textOf(item.tool_name) ?? "도구", item.tool_input);
      }
    }
    return;
  }
}

function failureLabel(event: Record<string, unknown>): string {
  const subtype = textOf(event.subtype);
  if (subtype === "error_max_turns") return "차례 수 한도에 닿아 멈췄습니다.";
  const reason = textOf(event.terminal_reason);
  return reason ? `에이전트가 답을 끝내지 못했습니다 (${reason}).` : "에이전트가 답을 끝내지 못했습니다.";
}

export const claudeEngine: BotEngine = {
  id: "claude",
  testedVersion: CLAUDE_TESTED_VERSION,
  live: true,
  ownsSession: false,
  env: (bot) => bot.level === "full" && bot.projectPaths.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" } : undefined,
  command: ({ bot, home, cwd, title, text, sessionId, resume, attachments, ask, question, files, mode, promptCommand, goal }) => ({
    ...claudeCommand({ bot, home, ...(cwd ? { cwd } : {}), title, sessionId, resume, attachments, ask, question, settingsPath: files.settings, mcpPath: files.mcp, plan: mode === "plan" }),
    stdin: userLine(promptCommand ? `/${promptCommand} ${text}` : text, false, goal?.action === "set" ? goal.objective : undefined),
  }),
  reduce: reduceLine,
};
