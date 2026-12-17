import { RelayError, invalid } from "./errors.js";
import { parseChatSend, type ChatDetailResponse, type ChatSendInput } from "./chat.js";
import { NATIVE_BOT_ENGINES, parseNativeBotEffort, parseNativeBotModel, type NativeBotEffort, type NativeBotEngine } from "./native-bot.js";
import type { ChatBotTarget, ChatSpaceBrief } from "./chat-space.js";

/*
 * 채팅 하나에서 에이전트를 바꿔 이어 쓰기 위한 계약. 대화의 원본은 채팅방이고, 에이전트 CLI의 세션은 그 대화를 잇는 연결일 뿐이다.
 * 보내는 말마다 대상(에이전트·모델·강도)과 넘길 범위를 함께 정해 한 차례(turn)로 접수한다.
 */

/** 이 계약의 버전. 화면은 이 값을 아는 경우에만 에이전트 전환을 연다. */
export const CHAT_ROUTING_VERSION = 1;

/**
 * 말을 받을 에이전트. null은 그 에이전트의 기본값이다(다른 에이전트의 모델·강도를 물려받지 않는다).
 * botId는 스페이스의 채팅에서 말을 받을 봇이다. 스페이스의 채팅에는 꼭 있어야 하고, 봇이 바뀌면 늘 새 세션으로 시작한다.
 */
export type ChatTargetChoice = { engine: NativeBotEngine; model: string | null; effort: NativeBotEffort | null; botId?: string };

export const HANDOFF_MODES = ["auto", "recent", "from", "none"] as const;
export type HandoffMode = (typeof HANDOFF_MODES)[number];
/** 새 세션에 넘길 앞 대화의 범위. auto는 자동 발췌, recent는 마지막 대화 3쌍, from은 고른 말부터, none은 넘기지 않음이다. */
export type HandoffScope = { mode: "auto" | "recent" | "none" } | { mode: "from"; fromMessageId: string };

/** 새 세션에 넘긴 앞 대화의 집계. 넘긴 글은 저장하지 않으므로 수와 범위만 있다. */
export type ChatHandoffNote = { mode: HandoffMode; included: number; chars: number; excluded: ChatExcluded[] };

/** retryOf가 있으면 실패한 그 차례의 말을 다시 보낸다. 글과 첨부를 비워 두면 저장된 원래 말을 그대로 쓴다. */
export type ChatPreviewInput = ChatSendInput & { expectedRouteVersion: number; target: ChatTargetChoice; handoff: HandoffScope; retryOf?: string };
export type ChatTurnInput = Omit<ChatPreviewInput, "handoff"> & { requestId: string; handoff: HandoffScope & { previewId?: string } };

/** 차례의 상태. uncertain은 실행됐는지 알 수 없어 사람이 확인해야 하는 상태이며 저절로 다시 실행하지 않는다. */
export const CHAT_TURN_STATES = ["preparing", "queued", "starting", "accepted", "done", "failed", "stopped", "uncertain"] as const;
export type ChatTurnState = (typeof CHAT_TURN_STATES)[number];
/** 아직 끝나지 않아 채팅을 붙잡고 있는 상태. 채팅 하나에 하나만 있을 수 있다. */
export const CHAT_LIVE_TURN_STATES: readonly ChatTurnState[] = ["preparing", "queued", "starting", "accepted", "uncertain"];

/** 채팅이 시작된 곳. manual만 에이전트를 바꿀 수 있다. */
export const CHAT_ORIGINS = ["unknown", "manual", "schedule", "delivery", "external"] as const;
export type ChatOrigin = (typeof CHAT_ORIGINS)[number];

/** 채팅을 붙잡고 있는 차례. 화면이 진행 카드와 「결과 확인」을 그릴 때 쓴다. */
export type ChatPendingTurn = { turnId: string; runId: string; requestId: string; state: ChatTurnState; engine: NativeBotEngine | null; botId?: string | null; botName?: string | null };

/** 에이전트의 로그인 상태. unknown은 확인할 방법이 없다는 뜻이다(쓸 수는 있다). */
export type ChatAccountStatus = "ready" | "missing" | "unknown";
/** 고를 수 있는 에이전트 하나. available이 아니면 reason에 까닭이 있다. live는 답하는 중에 말을 더할 수 있는지, canAsk는 화면에서 허락받을 수 있는지다. */
export type ChatTargetOption = { engine: NativeBotEngine; available: boolean; reason?: string; live: boolean; canAsk: boolean; accountStatus: ChatAccountStatus };
/**
 * choices는 지금 봇으로 쓸 수 있는 에이전트다. 스페이스의 채팅(과 스페이스에서 새로 여는 채팅)에는 space와 bots(배치된 봇마다의 에이전트),
 * activeBotId(마지막으로 말을 받아들인 봇)가 함께 온다.
 */
export type ChatTargetsResponse = {
  schemaVersion: 1; routingVersion: typeof CHAT_ROUTING_VERSION; routeVersion: number; activeEngine: NativeBotEngine | null; choices: ChatTargetOption[];
  space?: ChatSpaceBrief | null; bots?: ChatBotTarget[]; activeBotId?: string | null;
};

/** 넘기지 않은 자료와 까닭. */
export type ChatExcluded = { reason: string; count: number };
/** 보내기 전에 보여 줄 인계 자료. previewId는 전송에 붙이는 확인값이며 expiresAt이 지나면 다시 만들어야 한다. */
export type ChatPreviewResponse = {
  schemaVersion: 1;
  previewId: string;
  expiresAt: number;
  /** 새 세션을 시작하는지(false면 기존 세션을 이어 인계 자료가 없다). */
  fresh: boolean;
  excerpt: string;
  includedCount: number;
  excludedReasons: ChatExcluded[];
  charCount: number;
  /** 고정한 말이나 첫 요청이 길어 앞뒤만 남겼다. */
  essentialClipped: boolean;
  /** 처음 넘기는 회사이거나 허용 범위의 뜻이 달라져 사람이 확인해야 한다. */
  requiresConsent: boolean;
  /** 권한과 기능이 달라지는 점. */
  notes: string[];
};

export type ChatReceipt = { schemaVersion: 1; requestId: string; turnId: string; replyId: string; replayed: boolean; detail: ChatDetailResponse };

export type ChatPinInput = { messageId: string; pinned: boolean; expectedRouteVersion: number };
export type ChatResolveInput = { turnId: string; runId: string; expectedRouteVersion: number; action: "recheck" | "acknowledge" };
/** 진행 중인 실행에 바로 전달하거나, 정상 종료 뒤 이어 보낼 말로 저장한다. */
export type ChatSteerInput = ChatSendInput & { intent: "steer" | "queue"; turnId: string; runId: string; requestId: string };
/** 답을 멈추거나 허락에 답할 때 어느 실행에 하는 일인지. */
export type ChatRunRef = { turnId?: string; runId?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/;

function record(value: unknown, where = "요청"): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${where}: 객체여야 합니다.`);
  return value as Record<string, unknown>;
}
function only(value: Record<string, unknown>, keys: readonly string[], where: string) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${where}: 허용하지 않는 항목입니다: ${key}`);
}
function id(value: unknown, field: string, pattern = ID): string {
  if (typeof value !== "string" || !pattern.test(value)) invalid(`${field}: ID 형식이 아닙니다.`);
  return value as string;
}
function version(value: unknown, field = "expectedRouteVersion"): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid(`${field}: 0 이상의 정수여야 합니다.`);
  return value as number;
}

export function parseNativeBotEngine(value: unknown, field = "engine"): NativeBotEngine {
  if (!(NATIVE_BOT_ENGINES as readonly unknown[]).includes(value)) invalid(`${field}: ${NATIVE_BOT_ENGINES.join("·")} 가운데 하나여야 합니다.`);
  return value as NativeBotEngine;
}

export function parseChatTarget(value: unknown): ChatTargetChoice {
  const target = record(value, "target");
  only(target, ["engine", "model", "effort", "botId"], "target");
  const botId = target.botId === undefined || target.botId === null || target.botId === "" ? undefined : id(target.botId, "target.botId");
  return { engine: parseNativeBotEngine(target.engine, "target.engine"), model: parseNativeBotModel(target.model), effort: parseNativeBotEffort(target.effort), ...(botId ? { botId } : {}) };
}

function parseScope(value: unknown, withPreview: boolean): HandoffScope & { previewId?: string } {
  const scope = value === undefined ? { mode: "auto" } : record(value, "handoff");
  only(scope, withPreview ? ["mode", "fromMessageId", "previewId"] : ["mode", "fromMessageId"], "handoff");
  const mode = scope.mode as HandoffMode;
  if (!(HANDOFF_MODES as readonly unknown[]).includes(mode)) invalid(`handoff.mode: ${HANDOFF_MODES.join("·")} 가운데 하나여야 합니다.`);
  const previewId = scope.previewId === undefined ? undefined : id(scope.previewId, "handoff.previewId");
  if (mode === "from") return { mode, fromMessageId: id(scope.fromMessageId, "handoff.fromMessageId"), ...(previewId ? { previewId } : {}) };
  if (scope.fromMessageId !== undefined) invalid("handoff.fromMessageId: from 범위에서만 쓸 수 있습니다.");
  return { mode, ...(previewId ? { previewId } : {}) };
}

const BODY = ["text", "attachments", "memoLinks"] as const;
const ROUTE = [...BODY, "expectedRouteVersion", "target", "handoff", "retryOf"] as const;
const bodyOf = (value: Record<string, unknown>): ChatSendInput => parseChatSend({ text: value.text, attachments: value.attachments, memoLinks: value.memoLinks });
/** 다시 보내기는 원래 말을 가리키기만 해도 된다. */
const routedBody = (value: Record<string, unknown>): ChatSendInput => (value.retryOf !== undefined && !value.text && !(Array.isArray(value.attachments) && value.attachments.length) ? { text: "", attachments: [] } : bodyOf(value));

export function parseChatPreview(value: unknown): ChatPreviewInput {
  const body = record(value);
  only(body, ROUTE, "요청");
  return {
    ...routedBody(body), expectedRouteVersion: version(body.expectedRouteVersion), target: parseChatTarget(body.target), handoff: parseScope(body.handoff, false),
    ...(body.retryOf === undefined ? {} : { retryOf: id(body.retryOf, "retryOf") }),
  };
}

export function parseChatTurn(value: unknown): ChatTurnInput {
  const body = record(value);
  only(body, [...ROUTE, "requestId"], "요청");
  return {
    ...routedBody(body), requestId: id(body.requestId, "requestId", REQUEST_ID), expectedRouteVersion: version(body.expectedRouteVersion), target: parseChatTarget(body.target),
    handoff: parseScope(body.handoff, true), ...(body.retryOf === undefined ? {} : { retryOf: id(body.retryOf, "retryOf") }),
  };
}

export function parseChatPin(value: unknown): ChatPinInput {
  const body = record(value);
  only(body, ["messageId", "pinned", "expectedRouteVersion"], "요청");
  if (typeof body.pinned !== "boolean") invalid("pinned: true 또는 false여야 합니다.");
  return { messageId: id(body.messageId, "messageId"), pinned: body.pinned as boolean, expectedRouteVersion: version(body.expectedRouteVersion) };
}

export function parseChatResolve(value: unknown): ChatResolveInput {
  const body = record(value);
  only(body, ["turnId", "runId", "expectedRouteVersion", "action"], "요청");
  if (body.action !== "recheck" && body.action !== "acknowledge") invalid("action: recheck·acknowledge 가운데 하나여야 합니다.");
  return { turnId: id(body.turnId, "turnId"), runId: id(body.runId, "runId"), expectedRouteVersion: version(body.expectedRouteVersion), action: body.action as ChatResolveInput["action"] };
}

export const isChatSteer = (value: unknown): boolean => isRecord(value) && (value.intent === "steer" || value.intent === "queue");
export function parseChatSteer(value: unknown): ChatSteerInput {
  const body = record(value);
  only(body, [...BODY, "intent", "turnId", "runId", "requestId"], "요청");
  if (body.intent !== "steer" && body.intent !== "queue") invalid("intent: steer 또는 queue여야 합니다.");
  return { ...bodyOf(body), intent: body.intent as ChatSteerInput["intent"], turnId: id(body.turnId, "turnId"), runId: id(body.runId, "runId"), requestId: id(body.requestId, "requestId", REQUEST_ID) };
}

/** 멈추기 요청의 본문. 비어 있어도 된다(옛 화면). */
export function parseChatRunRef(value: unknown): ChatRunRef {
  if (value === undefined || value === null) return {};
  const body = record(value);
  only(body, ["turnId", "runId"], "요청");
  return { ...(body.turnId === undefined ? {} : { turnId: id(body.turnId, "turnId") }), ...(body.runId === undefined ? {} : { runId: id(body.runId, "runId") }) };
}

/**
 * 같은 요청인지 견주는 글. 원문·대상·범위·재시도 원본과 첨부의 순서를 고정한 순서로 적는다(previewId와 보낸 시각은 넣지 않는다).
 * 봇을 고른 요청만 대상에 봇을 더한다(봇을 고르지 않는 채팅의 글은 앞 버전과 같다).
 * 저장소는 이 글의 SHA-256을 request_hash로 둔다.
 */
export function chatRequestText(input: Omit<ChatTurnInput, "requestId"> | ChatPreviewInput): string {
  const scope = input.handoff;
  return JSON.stringify([
    1, input.text,
    input.attachments.map((item) => [item.kind, item.id ?? null, item.provider ?? null, item.path ?? null, item.name]),
    [input.target.engine, input.target.model, input.target.effort, ...(input.target.botId ? [input.target.botId] : [])],
    [scope.mode, scope.mode === "from" ? scope.fromMessageId : null],
    input.retryOf ?? null,
  ]);
}

/** 전환 계약의 오류. 최신 routeVersion과 막고 있는 차례까지만 알린다. */
export const staleRoute = (routeVersion: number) => new RelayError("STALE_ROUTE", "다른 곳에서 이 채팅이 먼저 바뀌었습니다. 새로 읽은 뒤 다시 보내세요.", 4, 409, { routeVersion, retryable: true });
export const turnBusy = (turnId: string) => new RelayError("TURN_BUSY", "앞의 말에 답하는 중입니다. 끝난 뒤에 보내세요.", 4, 409, { turnId, retryable: true });
export const requestReused = () => new RelayError("REQUEST_ID_REUSED", "같은 요청 번호로 다른 내용을 보냈습니다.", 4, 409, { retryable: false });
export const reviewRequired = (message = "앞 대화를 넘기기 전에 넘길 내용을 확인해야 합니다.") => new RelayError("REVIEW_REQUIRED", message, 4, 409, { retryable: true });
export const previewExpired = () => new RelayError("PREVIEW_EXPIRED", "확인한 지 오래됐거나 그 사이 내용이 바뀌었습니다. 넘길 내용을 다시 확인하세요.", 4, 410, { retryable: true });
export const targetUnsupported = (message: string) => new RelayError("TARGET_UNSUPPORTED", message, 2, 422, { retryable: false });


