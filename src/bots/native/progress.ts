import { CHAT_ANSWERS, isChatNoReply, isChatUploadId, type ChatActivity, type ChatAnswer, type ChatAsk, type ChatAskQuestion, type ChatContext, type ChatDenial, type ChatStep, type ChatSubagent, type EarlierNote, type NativeBotRate } from "@relay/core";
import { ASK_OUTCOMES, type AskOutcome } from "./asks";
import { denialOf } from "./permissions";

/**
 * 봇의 한 차례가 어디까지 왔는지: 걸음·글·거부·허락 물음·답. 엔진(에이전트 CLI)마다 줄 모양이 달라도 여기에 쌓이는 것은 같다.
 * 엔진은 줄 하나를 읽어 이 상태를 고치고(`reduce`), 실행기는 이 상태로 화면에 보일 진행과 결과를 만든다.
 */

/** 최근 걸음과 옛 화면용 요약의 상한. 공개한 글은 앞쪽 기록으로 옮겨 원문을 유지한다. */
export const STEPS_KEPT = 80;
export const NOTES_KEPT = 12;
export const ERRORS_KEPT = 5;
export const DENIALS_KEPT = 20;
const RECENT_NOTE_SIZE = 250_000;
export const DETAIL_TEXT = 160;
/** 사용자가 쓴 문장과 섞이지 않는 지킴이 전용 제어 줄. */
export const GOAL_STOP = '{"type":"relay.goal.stop"}';
export const GOAL_PAUSE = '{"type":"relay.goal.pause"}';

export const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };
export const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/** 줄을 읽어 쌓는 진행 상태. */
export type EngineProgress = {
  goal?: ChatActivity["goal"];
  lastPlan?: string;
  taskTitles?: Map<string, string>;
  subagents?: ChatSubagent[];
  steps: ChatStep[];
  stepOffset: number;
  noteSteps: EarlierNote[];
  imageSteps?: { index: number; step: ToolStep }[];
  tools: number;
  lastTool: string | null;
  notes: string[];
  errors: string[];
  denials: ChatDenial[];
  /** 화면의 허락을 기다리는 호출. */
  asks: EngineAsk[];
  /** 도는 중에 더한 말 때문에 앞서 끝난 답들. 마지막 답 앞에 잇는다. */
  answers: string[];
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
  /** 지금까지 쓴 컨텍스트 윈도우. */
  context: ChatContext | null;
  /** 읽은 줄 수(진행이 있었는지 가리는 데 쓴다). */
  lines: number;
  /** 세션이 없어 새 세션으로 다시 돌았다. sessionId는 새 세션의 것이다. */
  restarted: boolean;
  /** 에이전트가 이번 말을 처리하기 시작한 근거(제 글·도구 호출·허락 물음·성공한 결과)를 보았다. 초기화·사용량·오류만으로는 켜지 않는다. */
  accepted: boolean;
  /** 작업 종료 직전이나 입력 거절로 에이전트에 닿지 못한 추가 말 수. */
  missedSteers: number;
};

/**
 * 답을 기다리는 물음. toolUseId와 input은 옛 실행에서 실행기가 답할 때 돌려줄 값이다(지킴이가 물음을 맡는 실행에서는 지킴이만 안다).
 * sent는 답을 줄 파일에 적었고 지킴이가 닫기를 기다린다는 뜻이다. 화면에는 보이지 않고, 다시 답할 수도 없다.
 */
export type EngineAsk = ChatAsk & { toolUseId: string | null; input: unknown; sent?: boolean };

/** 지킴이가 닫은 물음의 결과. decision은 CLI에 전한 허락의 답이다. */
export type ClosedAsk = { outcome: AskOutcome; decision?: ChatAnswer };

type ToolStep = Extract<ChatStep, { kind: "tool" }>;

/** 진행 상태와, 도구 호출 ID로 그 걸음을 찾는 표. */
export type EngineState = {
  images?: import("./tool-images").ToolImages;
  /** Antigravity에서 정리 중인 기존 대화. 일반 답변은 빈 결과를 성공으로 보지 않는다. */
  compactSession?: string;
  progress: EngineProgress; byTool: Map<string, { step: ToolStep; input: unknown; index: number }>; denied: Set<string>;
  /** 이미 답을 적은 물음. 서버가 다시 떠서 일지를 처음부터 읽어도 다시 묻지 않는다. */
  answered: Set<string>;
  /** 지킴이가 닫았다고 일지에 적은 물음. */
  closed: Map<string, ClosedAsk>;
  suggestRules: boolean;
  timestampSteps: boolean;
  /** 조각으로 오는 글을 모으는 자리(Antigravity). */
  drafts: Map<string, string>;
};

/** suggestRules: 거부된 호출에 「이 명령 허락」 규칙을 붙일지. 더 허락한 규칙을 쓰는 수준(작업)에서만 켠다. */
export function createEngineState(options: { suggestRules?: boolean; timestampSteps?: boolean } = {}): EngineState {
  return {
    timestampSteps: Boolean(options.timestampSteps),
    suggestRules: options.suggestRules !== false,
    progress: {
      steps: [], stepOffset: 0, noteSteps: [], tools: 0, lastTool: null, notes: [], errors: [], denials: [], asks: [], answers: [], finished: false, failed: false, reply: "", error: null,
      sessionMissing: false, sessionId: null, model: null, cliVersion: null, apiKeySource: null, rate: null, turns: null, costUsd: null,
      durationMs: null, usage: null, context: null, lines: 0, restarted: false, accepted: false, missedSteers: 0,
    },
    byTool: new Map(),
    denied: new Set(),
    answered: new Set(),
    closed: new Map(),
    drafts: new Map(),
  };
}

export const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
export const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
export const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** 긴 경로는 뒤쪽(파일 이름 쪽)을 남긴다. */
function tailClip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `…${chars.slice(chars.length - max + 1).join("")}` : value;
}

/** 도구가 한 일의 한 줄: 실행한 명령, 읽은 파일, 찾은 말. */
export function toolDetail(name: string, input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const pick = (key: string) => textOf(input[key]);
  switch (name) {
    case "대기": return typeof input.duration === "number" ? `${input.duration / 1000}초` : undefined;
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
    case "LS": { const where = pick("path"); return where ? tailClip(where.replaceAll("\\", "/"), DETAIL_TEXT) : undefined; }
    case "Skill": return pick("skill") ?? undefined;
    case "Task": case "Agent": { const what = pick("description") ?? pick("prompt"); return what ? clip(oneLine(what), DETAIL_TEXT) : undefined; }
    case "WebFetch": return pick("url") ? clip(pick("url")!, DETAIL_TEXT) : undefined;
    case "WebSearch": return pick("query") ? clip(pick("query")!, DETAIL_TEXT) : undefined;
    default: return undefined;
  }
}

export function pushStep(state: EngineState, step: ChatStep) {
  if (state.timestampSteps) step.at = Date.now();
  if (step.kind === "note") state.progress.noteSteps.push({ ...step, index: state.progress.stepOffset + state.progress.steps.length });
  state.progress.steps.push(step);
  // 표에 든 걸음은 객체로 이어져 있어, 앞을 잘라 내도 뒤에 오는 결과가 제 걸음을 찾는다.
  if (state.progress.steps.length > STEPS_KEPT * 2) {
    const dropped = state.progress.steps.length - STEPS_KEPT;
    state.progress.stepOffset += dropped;
    state.progress.steps.splice(0, dropped);
  }
}

/** 한 편만으로 진행 보고 한도를 넘는 글도 글자 경계에서 나눠 기존 전송 묶음에 싣는다. */
function noteParts(text: string): string[] {
  if (text.length < RECENT_NOTE_SIZE / 6 || JSON.stringify(text).length <= RECENT_NOTE_SIZE) return [text];
  let cut = Math.floor(text.length / 2);
  if (/[\uDC00-\uDFFF]/.test(text[cut]!)) cut++;
  return [...noteParts(text.slice(0, cut)), ...noteParts(text.slice(cut))];
}

/** 중간에 한 말 하나. own이 false면 에이전트가 쓴 글이 아니라 CLI가 대신 적은 안내다. */
export function pushNote(state: EngineState, said: string, own = true) {
  if (own) state.progress.accepted = true;
  for (const text of noteParts(said)) pushStep(state, { kind: "note", text });
  state.progress.notes.push(clip(said, 4_000));
  // 옛 화면용 목록은 마지막 답을 뺄 자리 하나만 더 둔다.
  if (state.progress.notes.length > NOTES_KEPT + 1) state.progress.notes.shift();
}

/** Codex 계획, Claude 할 일, ACP 계획에서 화면에 공개된 항목만 뽑는다. */
export function planText(entries: unknown, explanation?: unknown): string {
  if (!Array.isArray(entries)) return "";
  const lines: string[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const text = textOf(entry.step) ?? textOf(entry.content);
    if (!text) continue;
    const status = entry.status === "completed" ? "완료" : entry.status === "inProgress" || entry.status === "in_progress" ? "진행 중" : "예정";
    lines.push(`- ${status} · ${oneLine(text)}`);
  }
  if (!lines.length) return "";
  return ["**작업 계획**", textOf(explanation)?.trim(), lines.join("\n")].filter(Boolean).join("\n\n");
}

export function pushPlan(state: EngineState, text: string) {
  if (!text || state.progress.lastPlan === text) return;
  state.progress.lastPlan = text;
  pushNote(state, text);
}

/** 도중에 더한 말이 작업 종료 직전이거나 입력 거절로 에이전트에 닿지 못했다. */
export function missSteer(state: EngineState, count = 1, text = "작업이 끝났거나 입력이 거절되어 추가 메시지를 전달하지 못했습니다. 다시 보내 주세요.") {
  const n = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 1;
  state.progress.missedSteers += n;
  pushNote(state, text, false);
}

/** 도구 호출 하나. id를 주면 뒤에 오는 결과(`byTool`)가 이 걸음을 찾는다. */
export function pushTool(state: EngineState, id: string | null, tool: string, input: unknown) {
  const name = clip(tool, 80);
  const detail = toolDetail(name, input);
  const step: ToolStep = { kind: "tool", name, state: "running", ...(detail ? { detail } : {}) };
  pushStep(state, step);
  state.progress.accepted = true;
  state.progress.tools += 1;
  state.progress.lastTool = name;
  if (id) state.byTool.set(id, { step, input, index: state.progress.stepOffset + state.progress.steps.length - 1 });
}

/** 도구 호출의 결과. */
export function endTool(state: EngineState, id: string | null, failed: boolean, result?: { ids?: unknown; content?: unknown; input?: unknown }) {
  const known = id ? state.byTool.get(id) : undefined;
  if (!known || known.step.state !== "running") return;
  known.step.state = failed ? "failed" : "done";
  if (failed || !result) return;
  let images = Array.isArray(result.ids) ? result.ids.filter(isChatUploadId).slice(0, 16) : [];
  if (!images.length && state.images) {
    images = state.images.blocks(result.content);
    if (!images.length && (known.step.name === "Read" || known.step.name === "ViewImage" || known.step.name === "ImageGeneration")) {
      images = state.images.file(result.input ?? known.input);
    }
  }
  if (images.length) {
    recordImages(state, known.step, known.index, images);
  }
}

function recordImages(state: EngineState, step: ToolStep, index: number, images: string[]) {
  step.images = images;
  const viewed = state.progress.imageSteps ??= [];
  viewed.push({ index, step });
  // 진행 보고 한도 안에서 최근 걸음 밖으로 밀려난 그림도 남긴다.
  if (viewed.length > 128) viewed.shift();
}

/** 에이전트가 답에 직접 붙인 이미지는 읽기 도구 호출로 세지 않는다. */
export function responseImages(state: EngineState, ids: unknown) {
  const images = Array.isArray(ids) ? ids.filter(isChatUploadId).slice(0, 16) : [];
  if (!images.length) return;
  const step: ToolStep = { kind: "tool", name: "ResponseImage", state: "done" };
  pushStep(state, step);
  state.progress.accepted = true;
  recordImages(state, step, state.progress.stepOffset + state.progress.steps.length - 1, images);
}

/** 지킴이가 새 세션으로 다시 돌린다는 줄(`relay_retry`)이면 앞의 시도에서 읽은 것을 버리고 true를 돌려준다. */
export function restart(state: EngineState, event: Record<string, unknown>): boolean {
  if (event.type !== "relay_retry") return false;
  const fresh = createEngineState().progress;
  if (state.progress.goal) fresh.goal = { objective: state.progress.goal.objective, status: "starting" };
  fresh.restarted = true;
  fresh.sessionId = textOf(event.session_id);
  fresh.lines = state.progress.lines;
  state.progress = fresh;
  state.byTool.clear();
  state.denied.clear();
  state.drafts.clear();
  return true;
}

export function deny(state: EngineState, id: string | null, tool: string, input: unknown) {
  if (id) { if (state.denied.has(id)) return; state.denied.add(id); }
  const known = id ? state.byTool.get(id) : undefined;
  if (known) { known.step.state = "failed"; delete known.step.images; }
  const denial = denialOf(tool, input ?? known?.input, toolDetail(tool, input ?? known?.input));
  if (!state.suggestRules) delete denial.rule;
  state.progress.denials.push(denial);
  if (state.progress.denials.length > DENIALS_KEPT) state.progress.denials.splice(0, state.progress.denials.length - DENIALS_KEPT);
}

const lineOf = (value: unknown, max: number): string | null => { const text = textOf(value); return text ? clip(text, max) : null; };

/** 일지에 적힌 물음에서 화면에 보일 값만 고른다. 꼴이 맞지 않으면 null이다. */
function askOf(value: unknown): ChatAsk | null {
  if (!isRecord(value)) return null;
  const id = textOf(value.id), at = numberOf(value.at), expiresAt = numberOf(value.expiresAt);
  if (!id || id.length > 200 || at === null) return null;
  const detail = textOf(value.detail), reason = lineOf(value.reason, 300), rule = lineOf(value.rule, 300);
  const base = { id, tool: clip(textOf(value.tool) ?? "도구", 80), at, ...(expiresAt !== null ? { expiresAt } : {}) };
  if (value.kind !== "question") return { ...base, kind: "approval", ...(detail ? { detail } : {}), ...(reason ? { reason } : {}), ...(rule ? { rule } : {}) };
  const questions: ChatAskQuestion[] = [];
  for (const item of Array.isArray(value.questions) ? value.questions : []) {
    if (!isRecord(item)) return null;
    const questionId = textOf(item.id), question = textOf(item.question), header = textOf(item.header);
    if (!questionId || !question) return null;
    const options = (Array.isArray(item.options) ? item.options : []).flatMap((option) => {
      if (!isRecord(option)) return [];
      const optionId = textOf(option.id), label = textOf(option.label), description = textOf(option.description);
      return optionId && label ? [{ id: optionId, label, ...(description ? { description } : {}) }] : [];
    });
    questions.push({ id: questionId, ...(header ? { header } : {}), question, options, ...(item.allowOther === true ? { allowOther: true } : {}) });
  }
  return questions.length ? { ...base, kind: "question", questions } : null;
}

/**
 * 지킴이가 일지에 적는 물음의 줄을 읽는다. 물음의 줄이었으면 true다.
 * 열린 물음은 닫혔다는 줄이 올 때까지 남는다. 이미 답을 적은 물음(`answered`)은 닫힐 때까지 화면에 보이지 않게 둔다.
 */
export function reduceAsk(state: EngineState, event: Record<string, unknown>): boolean {
  const { progress } = state;
  if (event.type === "relay.ask.open") {
    const ask = askOf(event.ask);
    if (!ask || state.closed.has(ask.id) || progress.asks.some((item) => item.id === ask.id)) return true;
    progress.accepted = true;
    progress.asks.push({ ...ask, toolUseId: null, input: undefined, ...(state.answered.has(ask.id) ? { sent: true } : {}) });
    return true;
  }
  if (event.type === "relay.ask.closed") {
    const id = textOf(event.askId);
    const outcome = (ASK_OUTCOMES as readonly unknown[]).includes(event.outcome) ? event.outcome as AskOutcome : "ended";
    if (!id) return true;
    progress.asks = progress.asks.filter((item) => item.id !== id);
    state.closed.set(id, { outcome, ...((CHAT_ANSWERS as readonly unknown[]).includes(event.decision) ? { decision: event.decision as ChatAnswer } : {}) });
    // 건너뛴 질문은 권한이 없어 거부된 일이 아니다. 차례가 끝날 때 CLI가 그 호출을 거부 목록에 실어도 적지 않는다.
    const toolUseId = textOf(event.toolUseId);
    if (toolUseId) state.denied.add(toolUseId);
    return true;
  }
  if (event.type === "relay.ask.unsupported") {
    const toolUseId = textOf(event.toolUseId);
    if (toolUseId) state.denied.add(toolUseId);
    return true;
  }
  return false;
}

/** 허락하지 않은 일을 하려다 멈춘 차례의 까닭 한 줄. 거부된 것이 없으면 null이다. */
export function blockedText(state: EngineState): string | null {
  const last = state.progress.denials.at(-1);
  return last ? `허락하지 않은 일을 하려다 멈췄습니다: ${clip(last.detail ? `${last.tool} — ${last.detail}` : last.tool, 300)}` : null;
}

/** 끝난 차례의 답. 도는 중에 말을 더해 답이 나뉘었으면 차례로 잇는다. */
export const replyOf = (progress: EngineProgress): string => [...progress.answers, progress.reply]
  .filter(item => item.trim() && !(progress.answers.length && isChatNoReply(item))).join("\n\n");

/** 한도에 걸린 상태인지. `allowed`가 아닌 값은 모두 한도 경고로 본다. */
export const isRateLimited = (rate: NativeBotRate | null | undefined): boolean => Boolean(rate?.status && rate.status !== "allowed" && rate.status !== "allowed_warning");

/** 실패한 까닭의 글이 구독 한도를 말하는지(`rate_limit_event` 없이 글로만 알려 줄 때). */
export const saysRateLimited = (error: string): boolean => /usage limit|hit your (?:\w+ )?limit|resource has been exhausted|RESOURCE_EXHAUSTED|requests too quickly|(?:5-hour|weekly|session) limit reached|rate_limit_error|rate limit exceeded|too many requests|quota exceeded|사용량? 한도에 (?:걸렸|도달)|HTTP 429|\b429\b/i.test(error);

/** 한도 오류 글에서 토큰이 다시 차는 시각(epoch 초)을 뽑는다. 알 수 없으면 undefined. */
export function parseRateLimitReset(error: string, nowMs = Date.now()): number | undefined {
  const nowSec = Math.floor(nowMs / 1_000);
  const maxSec = nowSec + 8 * 86_400;
  // 1) Claude 형식: "...limit reached|1796964600"
  const piped = /\|(\d{10})\b/.exec(error);
  if (piped) {
    const sec = Number(piped[1]);
    if (sec > nowSec && sec <= maxSec) return sec;
  }
  // 2) ISO-8601 시각
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/.exec(error);
  if (iso) {
    const parsed = Date.parse(iso[1]!);
    if (Number.isFinite(parsed) && parsed > nowMs && parsed <= maxSec * 1_000) return Math.floor(parsed / 1_000);
  }
  // 3) 상대 시간: "try again in 1h 30m", "retry after 300s", "15분 후"
  const relCompound = /(?:in|after)\s+(\d+)\s*h(?:ours?|r)?\s*(\d+)\s*m(?:in(?:ute)?s?)?/i.exec(error);
  if (relCompound) return nowSec + Number(relCompound[1]) * 3600 + Number(relCompound[2]) * 60;
  const relEn = /(?:try again in|retry[- ]after|wait)\s+(\d+)\s*(s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:ours?|r)?)/i.exec(error);
  if (relEn) {
    const n = Number(relEn[1]), unit = relEn[2]!.toLowerCase();
    const mult = unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : 1;
    if (n > 0 && n * mult <= 7 * 86_400) return nowSec + n * mult;
  }
  const relKo = /(\d+)\s*(시간|분|초)\s*(?:뒤|후)/.exec(error);
  if (relKo) {
    const n = Number(relKo[1]), unit = relKo[2]!;
    const mult = unit === "시간" ? 3600 : unit === "분" ? 60 : 1;
    if (n > 0 && n * mult <= 7 * 86_400) return nowSec + n * mult;
  }
  // 4) 시각: "resets 5pm", "resets at 5:30 PM", "resets 17:00"
  const clock = /resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(error);
  if (clock && (clock[2] !== undefined || clock[3] !== undefined)) {
    let hour = Number(clock[1]);
    const minute = Number(clock[2] ?? "0");
    const mer = clock[3]?.toLowerCase();
    if (mer === "pm" && hour < 12) hour += 12;
    else if (mer === "am" && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const target = new Date(nowMs);
      target.setHours(hour, minute, 0, 0);
      if (target.getTime() <= nowMs) target.setDate(target.getDate() + 1);
      return Math.floor(target.getTime() / 1_000);
    }
  }
  return undefined;
}

/** 화면에 보일 물음. 답을 적고 닫히기를 기다리는 물음은 빼고, 답할 때만 쓰는 값은 싣지 않는다. */
const shown = (asks: readonly EngineAsk[]): ChatAsk[] => asks.filter((ask) => !ask.sent).map(({ toolUseId: _toolUseId, input: _input, sent: _sent, ...ask }) => ask);

/** 원격 진행 보고 크기 안에서 처음 맡긴 말과 최신 기록을 우선한다. 실행 중인 원본은 건드리지 않는다. */
function subagentSnapshots(agents: ChatSubagent[], final: boolean): ChatSubagent[] {
  const share = Math.floor(144_000 / agents.length);
  return agents.map(agent => {
    const state = final && agent.state === "running" ? "stopped" : agent.state;
    const steps: ChatSubagent["steps"] = [];
    let left = share;
    let truncated = agent.truncated;
    const copy = (original: ChatSubagent["steps"][number]) => {
      const step = { ...original };
      if (step.kind === "tool") {
        if (step.state === "running" && state !== "running") delete step.state;
      } else {
        const size = JSON.stringify(step.text).length;
        if (size > share / 3) {
          step.text = clip(step.text, Math.floor(Array.from(step.text).length * share / (3 * size)));
          truncated = true;
        }
      }
      left -= JSON.stringify(step).length + 1;
      return step;
    };
    const first = agent.steps[0]?.kind === "request" ? copy(agent.steps[0]) : null;
    for (let i = agent.steps.length - 1; i >= (first ? 1 : 0); i--) {
      const step = copy(agent.steps[i]!);
      if (left < 0) { truncated = true; break; }
      steps.unshift(step);
    }
    if (first) steps.unshift(first);
    return { ...agent, state, steps, ...(truncated ? { truncated } : {}) };
  });
}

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
      // 앞부분이 같은 별도 설명은 남긴다. 최종 답과 내용이 같은 마지막 글만 한 번 뺀다.
      const parts = noteParts(progress.reply);
      const at = steps.findLastIndex(step => step.kind === "note" && step.text === parts.at(-1)) + 1 - parts.length;
      if (at >= 0 && parts.every((part, i) => {
        const step = steps[at + i];
        return step?.kind === "note" && step.text === part;
      })) {
        steps.splice(at, parts.length);
        const noteAt = notes.lastIndexOf(clip(progress.reply, 4_000));
        if (noteAt >= 0) notes = [...notes.slice(0, noteAt), ...notes.slice(noteAt + 1)];
      }
    }
    for (const step of steps) if (step.kind === "tool" && step.state === "running") step.state = failed ? "failed" : "done";
  }
  // 긴 글이 연달아 와도 진행 보고 한도를 넘지 않게 앞선 글은 기존 분할 전송 경로로 보낸다.
  let start = Math.max(0, steps.length - STEPS_KEPT);
  let size = 0;
  for (let i = steps.length - 1; i >= start; i--) {
    const step = steps[i]!;
    if (step.kind !== "note") continue;
    size += JSON.stringify(step.text).length;
    if (size > RECENT_NOTE_SIZE) { start = i + 1; break; }
  }
  const stepOffset = progress.stepOffset + start;
  steps = steps.slice(start);
  // 최근 걸음 안의 글은 원래 걸음으로 한 번만 보낸다. 완료 시 마지막 답을 뺀 뒤 경계를 잰다.
  let earlier = progress.noteSteps.length;
  while (earlier && progress.noteSteps[earlier - 1]!.index >= stepOffset) earlier--;
  const earlierImages = progress.imageSteps?.flatMap(({ index, step }) =>
    index < stepOffset && step.images ? [{ index, at: step.at, images: step.images,
      ...(step.name === "ImageGeneration" || step.name === "ResponseImage" ? { name: step.name } : {}) }] : []);
  const stats = {
    ...(progress.turns !== null ? { turns: progress.turns } : {}), ...(progress.costUsd !== null ? { costUsd: progress.costUsd } : {}),
    ...(progress.durationMs !== null ? { durationMs: progress.durationMs } : {}), ...(progress.model ? { model: progress.model } : {}),
  };
  const goal = progress.goal;
  return {
    tools: progress.tools,
    ...(goal ? { goal: options.final && (goal.status === "active" || goal.status === "starting")
      ? { ...goal, status: failed ? "stopped" as const : "ended" as const } : { ...goal } } : {}),
    ...(progress.subagents?.length ? { subagents: subagentSnapshots(progress.subagents, Boolean(options.final || options.queued)) } : {}),
    ...(progress.lastTool ? { lastTool: progress.lastTool } : {}),
    notes: notes.slice(-NOTES_KEPT),
    errors: progress.errors.slice(-ERRORS_KEPT),
    steps,
    ...(earlier ? { earlierNotes: progress.noteSteps.slice(0, earlier) } : {}),
    ...(earlierImages?.length ? { earlierImages } : {}),
    ...(stepOffset ? { stepOffset } : {}),
    ...(options.final && !failed && progress.answers.length ? { shownReplyChars: progress.answers.join("\n\n").length + (progress.reply && !isChatNoReply(progress.reply) ? 2 : 0) } : {}),
    ...(options.queued ? { queued: true } : {}),
    ...(!options.final && shown(progress.asks).length ? { asks: shown(progress.asks) } : {}),
    ...(progress.denials.length ? { denials: progress.denials.slice(-DENIALS_KEPT) } : {}),
    ...(options.final && progress.finished && Object.keys(stats).length ? { stats } : {}),
    ...(progress.context ? { context: { ...progress.context } } : {}),
    ...(progress.missedSteers > 0 ? { missedSteers: progress.missedSteers } : {}),
  };
}

/** 다른 에이전트 세션이 남긴 환경 변수. 봇이 남의 세션 ID로 Relay 기록을 고치지 않게 지운다. */
const SESSION_VARIABLES = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_PARENT_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "RELAY_HOOK_IGNORE", "CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "GROK_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID"];

/** 부모의 세션 식별자와 제어 채널만 분리하고 CLI의 로그인·도구 설정은 물려준다. */
export function botEnvironment(base: Record<string, string | undefined>, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if ((upper.startsWith("ORCA_") && upper !== "ORCA_CLI_COMMAND") || upper.startsWith("RELAY_BOT_") || upper === "RELAY_CHAT_ID" || upper === "RELAY_RUN_ID" || SESSION_VARIABLES.includes(upper)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}
