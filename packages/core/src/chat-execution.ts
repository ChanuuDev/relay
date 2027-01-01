import { invalid } from "./errors.js";
import { CHAT_GOAL_STATUSES, MAX_CHAT_TEXT, isChatUploadId, type ChatActivity, type ChatAnswerInput, type ChatAttachment } from "./chat.js";
import { NATIVE_BOT_ENGINES, NATIVE_BOT_LEVELS, parseNativeBotEffort, parseNativeBotModel, type NativeBotEffort, type NativeBotEngine, type NativeBotLevel, type NativeBotRate } from "./native-bot.js";
import { parseBotScheduleRoom, type BotSchedule } from "./bot-schedule.js";
import type { ChatTargetOption } from "./chat-routing.js";

/*
 * 채팅 저장소(데이터 API)와 그 채팅의 봇을 실제로 돌리는 PC 사이의 계약.
 * 저장소가 차례를 접수해 실행권(generation)을 건네고, PC는 시작 허가를 받은 뒤 한 번만 실행해 순번을 매긴 이벤트로 알린다.
 * 폴더 경로·권한 규칙·MCP 설정·로그인 정보·CLI의 실제 세션 ID는 여기에 싣지 않는다. 세션은 PC만 풀 수 있는 key로, 계정은 요약값으로 가리킨다.
 */

/** Relay가 직접 띄우는 에이전트, 또는 다른 앱(Orca)·Webhook이 답하는 봇. */
export type ExecutionEngine = NativeBotEngine | "external";
export type TurnKind = "chat" | "delivery" | "schedule";
export const TURN_KINDS: readonly TurnKind[] = ["chat", "delivery", "schedule"];

/** 실행권을 쥐고 있는 시간과 살아 있음을 알리는 간격(ms). */
export const EXECUTION_LEASE_MS = 30_000;
export const EXECUTION_BEAT_MS = 10_000;

/**
 * PC가 알리는 봇×에이전트 하나의 능력. policyDigest는 권한 규칙 전체의 요약값, workspaceScope는 세션을 이어도 되는지 가르는 값(수준·폴더)의 요약값,
 * accountScope는 로그인 계정의 요약값이다. 확인할 수 없으면 null이고 그때는 세션을 이어 쓰지 않는다.
 */
export type BotEngineBinding = ChatTargetOption & { accountScope: string | null; policyDigest: string; workspaceScope: string; notes: string[] };
export type BotRegistration = {
  id: string; name: string; description: string; engine: NativeBotEngine; model: string | null; effort: NativeBotEffort | null; level: NativeBotLevel; ask: boolean; enabled: boolean;
  engines: BotEngineBinding[];
  /** 프로젝트 폴더의 이름(경로가 아니다). */
  projects: string[];
};
export type ExecutionRegister = { bots: BotRegistration[]; schedules: BotSchedule[] };

/** PC가 돌릴 차례 하나. */
export type ExecutionPlan = {
  threadId: string; turnId: string; runId: string; generation: number;
  kind: TurnKind; deliveryId: string | null;
  adapterId: string; targetId: string; targetName: string; botId: string | null;
  engine: ExecutionEngine; model: string | null; effort: NativeBotEffort | null;
  title: string; messageId: string; text: string; attachments: ChatAttachment[];
  /** 이 에이전트에게는 첫 말이다(채팅의 첫 안내를 붙인다). */
  first: boolean;
  memoLinks?: true;
  /** 쓸 세션. resume이면 PC가 key로 앞 세션을 찾아 잇고, 아니면 새 세션을 열어 이 key로 기억해 둔다. 다른 앱의 봇이면 null이다. */
  session: { key: string; resume: boolean } | null;
  /** 새 세션에 함께 보낼 앞 대화의 발췌. 이어 가는 세션이면 그 세션이 사라졌을 때만 쓴다. */
  context: string;
  /** 앞선 말(오래된 것부터). 대화를 스스로 기억하지 못하는 다른 앱의 봇에게만 싣는다. */
  history: { role: "user" | "assistant"; text: string }[];
  /** 봇의 기억을 써도 되는지. */
  memory: boolean;
  /** 사용자가 넘길 내용을 확인한 차례다. 확인할 때의 계정·권한과 달라졌으면 돌리지 않는다. */
  consented: boolean;
  accountScope: string | null; policyDigest: string | null; workspaceScope: string | null;
  /** 다른 앱의 봇이 앞서 남긴 값(그 앱의 채팅 ID 등). */
  externalRef: Record<string, unknown> | null;
  /**
   * 스페이스의 채팅이면 그 스페이스. workDir은 이 차례를 접수할 때의 작업 디렉토리(`relay-device://`)이며, 있으면 PC는 그 폴더에서 시작한다.
   * 그 폴더를 쓸 수 없으면 다른 곳에서 돌리지 않고 실패로 알린다. 스페이스를 모르는 옛 저장소는 이 항목을 보내지 않는다.
   */
  space?: { id: string; name: string; workDir: string | null } | null;
  /** 대화방의 차례면 그 방. PC는 이것으로 그 방에서 쌓은 기억을 고른다. 모르는 옛 저장소는 보내지 않는다. */
  room?: { id: string; name: string; /** 이 차례가 이어진 주제. 모르는 옛 저장소는 주지 않는다. */ agendaId?: string | null } | null;
};

/**
 * 도는 차례에 전할 일. steer는 말 더하기, answer는 물음의 답, recheck는 일지를 다시 대조하라는 부탁이다.
 * 허락의 답은 옛 꼴대로 ask·answer에 싣고, 질문의 답은 input에 통째로 싣는다. 질문의 답에도 kind가 있어, 풀어 실으면 이 일의 종류(kind)를 덮는다.
 */
export type ExecutionControl = {
  memoLinks?: true;
  threadId: string; requestId: string; turnId: string; runId: string; kind: "steer" | "stop" | "answer" | "recheck";
  text?: string; attachments?: ChatAttachment[]; ask?: string; answer?: "allow" | "always" | "deny"; input?: ChatAnswerInput;
};
export type ExecutionClaim = { schemaVersion: 1; plan: ExecutionPlan | null; controls: ExecutionControl[] };

export type SessionReport = { key: string; accountScope: string | null; workspaceScope: string; verified: boolean };
export type ExecutionEvent =
  /** 대상이 이번 말을 처리하기 시작했다는 근거(답·도구 호출·허락 물음)가 있다. */
  | { kind: "accepted"; model: string | null; session: SessionReport | null }
  | { kind: "progress"; activity: ChatActivity; model: string | null; externalRef?: Record<string, unknown> | null; noteBase?: number }
  | {
    kind: "settled"; state: "done" | "failed" | "stopped" | "interrupted"; accepted: boolean; text: string; activity: ChatActivity | null; error: string | null;
    model: string | null; session: SessionReport | null; externalRef?: Record<string, unknown> | null; noteBase?: number;
    attempt: 1 | 2; turns: number | null; costUsd: number | null; usage: Record<string, unknown> | null; cliVersion: string | null; apiKeySource: string | null; rate: NativeBotRate | null;
  };
export type ExecutionRef = { threadId: string; turnId: string; runId: string; generation: number };
export type ExecutionReport = ExecutionRef & { seq: number; event: ExecutionEvent };
/** applied가 false면 이미 받은 순번이다. lastSeq 다음부터 보내면 된다. done이면 이 실행의 일은 끝났다. */
export type ExecutionReceipt = { schemaVersion: 1; applied: boolean; lastSeq: number; done: boolean; noteCount?: number };

/** 확인받은 앞부분은 다시 보내지 않는다. 재접속으로 밀린 글은 진행 보고로 나눠 보내고 마지막에만 완료를 알린다. */
export function executionNoteBatch(event: ExecutionEvent, confirmed: number) {
  if (event.kind === "accepted" || !event.activity?.earlierNotes?.length) return { event, more: false };
  const notes = event.activity.earlierNotes;
  const noteBase = Math.min(confirmed, notes.length);
  let end = noteBase;
  // 진행 보고 상한(100만 자)에서 최근 걸음과 질문 등에 쓸 자리를 남긴다.
  for (let size = 0; end < notes.length && size < 250_000; end++) size += JSON.stringify(notes[end]).length + 1;
  const activity = { ...event.activity, earlierNotes: notes.slice(noteBase, end) };
  const more = end < notes.length;
  const part: ExecutionEvent = more ? { kind: "progress", model: event.model, noteBase, activity } : { ...event, noteBase, activity };
  return { event: part, more };
}

/** 블루프린트 전달과 예약이 채팅에 차례를 만든다. requestId가 같으면 같은 차례를 돌려준다. */
export type ExecutionOpenInput = {
  requestId: string; kind: "delivery" | "schedule"; adapterId: string; targetId: string; botId: string; title: string; text: string;
  threadId: string | null; deliveryId: string | null;
  /** 앞선 대화를 이어 갈지. 아니면 매번 새 세션으로 시작하고 앞 대화도 넘기지 않는다. */
  keep: boolean;
  /** 예약이 제때 스스로 돈 회차. 직접 누른 「지금 실행」에는 없다(수동 실행으로 본다). */
  schedule?: { id: string; plannedAt: number } | null;
  /** 이 차례를 만든 예약. 「지금 실행」에도 있다. 방에 안건을 새로 열면 누가 열었는지에 적는다. */
  scheduleId?: string | null;
  /** 대화방 예약. 그 방에 말을 남기고 매니저(host)나 예약의 봇(bot)이 받는다. spaceId는 예약을 확인했을 때의 방의 스페이스다(달라졌으면 돌리지 않는다). */
  room?: ExecutionOpenRoom | null;
};
/** 대화방 예약의 대상. spaceId·workDir는 예약을 저장할 때 방이 쓰던 스페이스와 작업 디렉토리이고, 달라졌으면 돌리지 않는다. */
export type ExecutionOpenRoom = { id: string; target: "host" | "bot"; spaceId: string | null; workDir: string | null };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const DIGEST = /^[a-f0-9]{16,64}$/;

function record(value: unknown, where = "요청"): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${where}: 객체여야 합니다.`);
  return value as Record<string, unknown>;
}
function id(value: unknown, field: string): string {
  if (typeof value !== "string" || !ID.test(value)) invalid(`${field}: ID 형식이 아닙니다.`);
  return value as string;
}
const optionalId = (value: unknown, field: string) => value === undefined || value === null ? null : id(value, field);
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || value.length > max) invalid(`${field}: ${max}자 이내 글이어야 합니다.`);
  return value as string;
}
const optionalText = (value: unknown, field: string, max: number) => value === undefined || value === null ? null : text(value, field, max);
function list(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) invalid(`${field}: ${max}개 이내 배열이어야 합니다.`);
  return value as unknown[];
}
const digest = (value: unknown, field: string): string => { const found = text(value, field, 64); if (!DIGEST.test(found)) invalid(`${field}: 요약값 형식이 아닙니다.`); return found; };
const optionalDigest = (value: unknown, field: string) => value === undefined || value === null ? null : digest(value, field);
function integer(value: unknown, field: string, min = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) invalid(`${field}: ${min} 이상의 정수여야 합니다.`);
  return value as number;
}
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
const object = (value: unknown, field: string, max = 64_000): Record<string, unknown> | null => {
  if (value === undefined || value === null) return null;
  const found = record(value, field);
  if (JSON.stringify(found).length > max) invalid(`${field}: 너무 큽니다.`);
  return found;
};

function parseBinding(value: unknown, where: string): BotEngineBinding {
  const item = record(value, where);
  if (!(NATIVE_BOT_ENGINES as readonly unknown[]).includes(item.engine)) invalid(`${where}.engine: 모르는 에이전트입니다.`);
  const status = item.accountStatus === "ready" || item.accountStatus === "missing" ? item.accountStatus : "unknown";
  const reason = optionalText(item.reason, `${where}.reason`, 500);
  return {
    engine: item.engine as NativeBotEngine, available: item.available === true, ...(reason ? { reason } : {}), live: item.live === true, canAsk: item.canAsk === true, accountStatus: status,
    accountScope: optionalDigest(item.accountScope, `${where}.accountScope`), policyDigest: digest(item.policyDigest, `${where}.policyDigest`), workspaceScope: digest(item.workspaceScope, `${where}.workspaceScope`),
    notes: list(item.notes ?? [], `${where}.notes`, 12).map((note, index) => text(note, `${where}.notes[${index}]`, 400)),
  };
}

export function parseExecutionRegister(value: unknown): ExecutionRegister {
  const body = record(value);
  const bots = list(body.bots, "bots", 200).map((entry, index): BotRegistration => {
    const where = `bots[${index}]`, bot = record(entry, where);
    if (!(NATIVE_BOT_ENGINES as readonly unknown[]).includes(bot.engine)) invalid(`${where}.engine: 모르는 에이전트입니다.`);
    if (!(NATIVE_BOT_LEVELS as readonly unknown[]).includes(bot.level)) invalid(`${where}.level: 모르는 권한 수준입니다.`);
    return {
      id: id(bot.id, `${where}.id`), name: text(bot.name, `${where}.name`, 200), description: text(bot.description ?? "", `${where}.description`, 1000), engine: bot.engine as NativeBotEngine,
      model: parseNativeBotModel(bot.model), effort: parseNativeBotEffort(bot.effort), level: bot.level as NativeBotLevel, ask: bot.ask === true, enabled: bot.enabled !== false,
      engines: list(bot.engines ?? [], `${where}.engines`, NATIVE_BOT_ENGINES.length).map((item, at) => parseBinding(item, `${where}.engines[${at}]`)),
      projects: list(bot.projects ?? [], `${where}.projects`, 40).map((item, at) => text(item, `${where}.projects[${at}]`, 260)),
    };
  });
  const schedules = list(body.schedules ?? [], "schedules", 500).map((entry, index): BotSchedule => {
    const where = `schedules[${index}]`, item = record(entry, where);
    const time = (key: string) => item[key] === null || item[key] === undefined ? null : integer(item[key], `${where}.${key}`);
    return {
      id: id(item.id, `${where}.id`), botId: id(item.botId, `${where}.botId`), title: text(item.title ?? "", `${where}.title`, 400), text: text(item.text, `${where}.text`, 100_000), rule: record(item.rule, `${where}.rule`) as unknown as BotSchedule["rule"],
      keep: item.keep === true, threadId: optionalId(item.threadId, `${where}.threadId`), enabled: item.enabled === true, nextAt: time("nextAt"), lastAt: time("lastAt"), lastError: optionalText(item.lastError, `${where}.lastError`, 2000),
      createdAt: integer(item.createdAt, `${where}.createdAt`), updatedAt: integer(item.updatedAt, `${where}.updatedAt`),
      ...(item.room ? { room: parseBotScheduleRoom(item.room) } : {}),
    };
  });
  return { bots, schedules };
}

export function parseExecutionRef(value: unknown): ExecutionRef {
  const body = record(value);
  return { threadId: id(body.threadId, "threadId"), turnId: id(body.turnId, "turnId"), runId: id(body.runId, "runId"), generation: integer(body.generation, "generation", 1) };
}

function parseSession(value: unknown): SessionReport | null {
  if (value === undefined || value === null) return null;
  const item = record(value, "session");
  return { key: id(item.key, "session.key"), accountScope: optionalDigest(item.accountScope, "session.accountScope"), workspaceScope: digest(item.workspaceScope, "session.workspaceScope"), verified: item.verified === true };
}

/** 진행 과정은 PC의 실행기가 만든 값이다. 크기와 뼈대만 보고 그대로 둔다. */
function parseActivity(value: unknown): ChatActivity | null {
  const item = object(value, "activity", 1_000_000);
  if (!item) return null;
  if (!Array.isArray(item.notes) || !Array.isArray(item.errors) || typeof item.tools !== "number") invalid("activity: 진행 과정 형식이 아닙니다.");
  if (item.goal !== undefined) {
    const goal = record(item.goal, "목표");
    if (!text(goal.objective, "목표", MAX_CHAT_TEXT * 2).trim() || !CHAT_GOAL_STATUSES.some(status => status === goal.status)) invalid("목표의 내용 또는 상태가 잘못되었습니다.");
  }
  if (item.subagents !== undefined) {
    const ids = new Set<string>();
    for (const value of list(item.subagents, "activity.subagents", 32)) {
      const agent = record(value, "서브에이전트");
      const key = text(agent.id, "서브에이전트 ID", 200);
      if (!key || ids.has(key) || !["running", "done", "failed", "stopped"].includes(agent.state as string)) invalid("서브에이전트의 ID 또는 상태가 잘못되었습니다.");
      ids.add(key);
      text(agent.name, "서브에이전트 이름", 160);
      optionalText(agent.model, "서브에이전트 모델", 200);
      for (const row of list(agent.steps, "서브에이전트 기록", 100)) {
        const step = record(row, "서브에이전트 걸음");
        if (step.kind === "tool") {
          text(step.name, "도구 이름", 160);
          optionalText(step.detail, "도구 설명", 1_000);
          if (step.state !== undefined && !["running", "done", "failed"].includes(step.state as string)) invalid("서브에이전트의 도구 상태가 잘못되었습니다.");
        } else if (step.kind === "request" || step.kind === "note" || step.kind === "error") text(step.text, "서브에이전트 대화", 24_000);
        else invalid("서브에이전트의 기록 종류가 잘못되었습니다.");
      }
    }
  }
  if (item.earlierImages !== undefined) {
    const offset = integer(item.stepOffset, "activity.stepOffset");
    for (const value of list(item.earlierImages, "activity.earlierImages", 128)) {
      const view = record(value, "앞선 이미지 확인");
      if (view.name !== undefined && view.name !== "ImageGeneration" && view.name !== "ResponseImage") invalid("이미지 종류를 확인하세요.");
      const ids = list(view.images, "이미지 ID", 16);
      if (!ids.length || !ids.every(isChatUploadId) || integer(view.index, "이미지 순번") >= offset) invalid("이미지 확인 기록을 확인하세요.");
    }
  }
  if (item.earlierNotes !== undefined) {
    const offset = integer(item.stepOffset, "activity.stepOffset");
    let previous = -1;
    for (const value of list(item.earlierNotes, "activity.earlierNotes", 30_000)) {
      const note = record(value, "앞선 중간 글");
      const index = integer(note.index, "글 순번");
      if (note.kind !== "note" || index <= previous || index >= offset || typeof note.text !== "string") invalid("앞선 중간 글의 형식이나 순서가 잘못되었습니다.");
      previous = index;
    }
  }
  return item as unknown as ChatActivity;
}

export function parseExecutionReport(value: unknown): ExecutionReport {
  const body = record(value), event = record(body.event, "event");
  const model = optionalText(event.model, "event.model", 200);
  const base = { ...parseExecutionRef(value), seq: integer(body.seq, "seq", 1) };
  const ref = {
    ...("externalRef" in event ? { externalRef: object(event.externalRef, "event.externalRef") } : {}),
    ...("noteBase" in event ? { noteBase: integer(event.noteBase, "event.noteBase") } : {}),
  };
  if (event.kind === "accepted") return { ...base, event: { kind: "accepted", model, session: parseSession(event.session) } };
  if (event.kind === "progress") {
    const activity = parseActivity(event.activity);
    if (!activity) invalid("event.activity: 진행 과정이 필요합니다.");
    return { ...base, event: { kind: "progress", model, activity: activity!, ...ref } };
  }
  if (event.kind !== "settled") invalid("event.kind: accepted·progress·settled 가운데 하나여야 합니다.");
  if (!["done", "failed", "stopped", "interrupted"].includes(event.state as string)) invalid("event.state: 모르는 상태입니다.");
  return {
    ...base, event: {
      kind: "settled", state: event.state as "done", accepted: event.accepted === true, text: text(event.text ?? "", "event.text", 4_000_000), activity: parseActivity(event.activity), error: optionalText(event.error, "event.error", 10_000),
      model, session: parseSession(event.session), ...ref, attempt: event.attempt === 2 ? 2 : 1, turns: finite(event.turns), costUsd: finite(event.costUsd), usage: object(event.usage, "event.usage"),
      cliVersion: optionalText(event.cliVersion, "event.cliVersion", 100), apiKeySource: optionalText(event.apiKeySource, "event.apiKeySource", 100), rate: object(event.rate, "event.rate") as NativeBotRate | null,
    },
  };
}

function parseOccurrence(value: unknown): { id: string; plannedAt: number } {
  const item = record(value, "schedule");
  return { id: id(item.id, "schedule.id"), plannedAt: integer(item.plannedAt, "schedule.plannedAt", 1) };
}

export function parseExecutionOpen(value: unknown): ExecutionOpenInput {
  const body = record(value);
  if (body.kind !== "delivery" && body.kind !== "schedule") invalid("kind: delivery·schedule 가운데 하나여야 합니다.");
  return {
    requestId: id(body.requestId, "requestId"), kind: body.kind as "delivery", adapterId: id(body.adapterId, "adapterId"), targetId: text(body.targetId, "targetId", 200), botId: id(body.botId, "botId"),
    title: text(body.title, "title", 400), text: text(body.text, "text", 400_000), threadId: optionalId(body.threadId, "threadId"), deliveryId: optionalId(body.deliveryId, "deliveryId"), keep: body.keep === true,
    ...(body.kind === "schedule" && body.schedule !== undefined && body.schedule !== null ? { schedule: parseOccurrence(body.schedule) } : {}),
    ...(body.kind === "schedule" && body.scheduleId !== undefined && body.scheduleId !== null ? { scheduleId: id(body.scheduleId, "scheduleId") } : {}),
    ...(body.kind === "schedule" && body.room !== undefined && body.room !== null ? { room: parseOpenRoom(body.room) } : {}),
  };
}

function parseOpenRoom(value: unknown): ExecutionOpenRoom {
  const body = record(value);
  if (body.target !== "host" && body.target !== "bot") invalid("room.target: host, bot 가운데 하나여야 합니다.");
  return { id: id(body.id, "room.id"), target: body.target as "host", spaceId: optionalId(body.spaceId, "room.spaceId"), workDir: typeof body.workDir === "string" && body.workDir.length <= 2_000 ? body.workDir : null };
}

export type ControlResult = { threadId: string; requestId: string; state: "written" | "failed" | "uncertain"; error: string | null };
export function parseControlResult(value: unknown): ControlResult {
  const body = record(value);
  if (!["written", "failed", "uncertain"].includes(body.state as string)) invalid("state: written·failed·uncertain 가운데 하나여야 합니다.");
  return { threadId: id(body.threadId, "threadId"), requestId: id(body.requestId, "requestId"), state: body.state as ControlResult["state"], error: optionalText(body.error, "error", 2000) };
}

/**
 * PC가 새 채팅을 열 때 채팅 시작 본문에 함께 싣는 것. 응답을 잃고 다시 보내도 채팅이 둘 생기지 않게 채팅 ID와 요청 번호를 PC가 정하고,
 * 저장소가 모르는 다른 앱의 봇은 이름과 에이전트를 PC가 알려 준다.
 */
export type ChatOpening = { id: string | null; requestId: string | null; bot: { name: string; agent: string | null } | null };
export function parseChatOpening(value: unknown): { opening: ChatOpening; rest: unknown } {
  const { id: threadId, requestId, bot, ...rest } = record(value);
  const named = bot === undefined || bot === null ? null : record(bot, "bot");
  return {
    opening: { id: optionalId(threadId, "id"), requestId: optionalId(requestId, "requestId"), bot: named && { name: text(named.name, "bot.name", 400), agent: optionalText(named.agent, "bot.agent", 200) } }, rest,
  };
}
/** 말 보내기 본문에서 요청 번호를 뗀다(옛 화면은 보내지 않는다). */
export function parseChatRequestId(value: unknown): { requestId: string | null; rest: unknown } {
  const { requestId, ...rest } = record(value);
  return { requestId: optionalId(requestId, "requestId"), rest };
}

/** 저장소가 자기 기록으로 아직 끝나지 않았다고 아는 실행. PC가 켜질 때 자기 일지와 견준다. */
export type ExecutionOpenRun = ExecutionRef & { state: "leased" | "started" | "held" };
export type ExecutionRunsResponse = { schemaVersion: 1; items: ExecutionOpenRun[] };
export type ExecutionStartResponse = { schemaVersion: 1; go: boolean; reason: string | null };
/** lost는 더는 이 PC의 것이 아닌 실행이다. 시작하지 않았으면 버린다. */
export type ExecutionBeatResponse = { schemaVersion: 1; lost: string[] };
/** agenda는 대화방 예약의 차례가 이어진 안건이다. own이면 그 예약이 연 안건이다. */
export type ExecutionOpenResponse = { schemaVersion: 1; threadId: string; turnId: string; runId: string; replayed: boolean; agenda?: { id: string; own: boolean } };
export const parseExecutionRefs = (value: unknown): ExecutionRef[] => list(record(value).runs, "runs", 200).map(parseExecutionRef);
