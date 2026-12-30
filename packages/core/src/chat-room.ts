import { RelayError, invalid } from "./errors.js";
import { parseChatSend, type ChatActivity, type ChatAttachment, type ChatMessageState } from "./chat.js";
import type { ChatPendingTurn } from "./chat-routing.js";
import type { ChatSpaceBrief } from "./chat-space.js";
import type { NativeBotEngine } from "./native-bot.js";

/*
 * 대화방(Messenger): 매니저 봇과 참여 봇이 한 방에서 사용자의 안건을 처리한다.
 * 방은 스페이스 하나를 가리킬 수 있고(없으면 봇마다의 기본 작업 환경), 매니저와 참여 봇은 방마다 따로 둔다.
 * 방의 봇은 저마다 이 방만의 실행 세션을 갖는다. 다른 방이나 같은 스페이스의 채팅과 대화·세션을 나누지 않는다.
 * Messenger는 대기 중인 봇 또는 대화를 이을 상대를 골라 보낸다. 방은 계속 남고 안건에는 시작과 끝이 있다.
 */

export const MAX_ROOM_NAME = 60;
export const MAX_ROOM_BOTS = 12;
export const MAX_ROOMS = 200;
export const MAX_ROOM_AGENDA_TITLE = 120;
export const MAX_ROOM_RESULT = 4_000;
export const MAX_ROOM_LINKS = 40;
export const MAX_ROOM_LINK_TITLE = 200;
/** 한 번에 받는 봇의 수. 지목이 많아도 이만큼만 동시에 부른다. */
export const MAX_ROOM_TARGETS = 4;
/** 봇이 다른 봇에게 맡기거나 묻는 말의 길이. */
export const MAX_ROOM_CALL_TEXT = 20_000;
/** 사용자의 말 한 번 뒤에 봇끼리 이어 갈 수 있는 호출의 수(배정·질문·결과 회신을 모두 센다). 넘으면 사용자에게 보고하고 기다린다. */
export const MAX_ROOM_AUTO_CALLS = 12;
/** 사용자의 마지막 말 뒤 봇끼리 이어 갈 수 있는 시간. */
export const ROOM_AUTONOMY_MS = 2 * 60 * 60_000;
/** `relay room ask --wait`가 답을 기다리는 시간의 기본값과 한도(초). */
export const ROOM_CALL_WAIT_SECONDS = 100;
/** 대화방의 차례에서 봇이 받는 글의 머리. 방의 사정(매니저·참여 봇·안건·그사이 오간 말)이 이 아래 이어진다. */
export const ROOM_PREFACE_HEAD = "[Relay Messenger · 대화방 ";
export const MAX_ROOM_CALL_WAIT_SECONDS = 1_800;
/** 방의 공통 지침·결정사항의 수와 글 하나의 길이. */
export const MAX_ROOM_RULES = 60;
export const MAX_ROOM_RULE_TEXT = 2_000;
/** 글 하나마다 남겨 두는 지난 글의 수. */
export const MAX_ROOM_RULE_HISTORY = 10;

/** 방에 있는 봇 하나. missing은 지워진 봇, unplaced는 방의 스페이스에서 배치가 풀린 봇이다(둘 다 새 말을 받지 못한다). */
export type ChatRoomBot = {
  botId: string; name: string; description: string; engine: NativeBotEngine; enabled: boolean;
  host: boolean; missing?: boolean; unplaced?: boolean;
  /** 지금 이 방에서 답하는 중이다. */
  busy?: boolean;
  /** 답하다가 사용자의 허락이나 답을 기다리는 중이다. */
  asking?: boolean;
};

/** 봇이 방의 다른 봇을 부르는 일. assign은 매니저가 일을 맡기는 것, ask는 질문·검토 요청, report는 맡은 일의 결과를 부른 봇에게 돌려주는 것이다. schedule은 방 예약이 시킨 말이다. */
export const ROOM_CALL_KINDS = ["assign", "ask", "report", "schedule"] as const;
export type ChatRoomCallKind = (typeof ROOM_CALL_KINDS)[number];
/** waiting: 받을 봇이 답하는 중이라 줄을 섰다 · running: 받은 봇이 답하는 중 · done·failed: 끝남 · cancelled: 안건이 끝나 보내지 않음 */
export type ChatRoomCallState = "waiting" | "running" | "done" | "failed" | "cancelled";
export type ChatRoomCall = { id: string | null; kind: ChatRoomCallKind; state: ChatRoomCallState; turnId?: string; error?: string | null; title?: string };

export const ROOM_LINK_KINDS = ["task", "note", "event"] as const;
export type ChatRoomLinkKind = (typeof ROOM_LINK_KINDS)[number];
/** 안건에 이어 둔 Relay 자료(Task·메모·일정). 제목은 이을 때의 것이다. bot은 그 자료를 맡은 봇으로, 이을 때 정하고 비우면 이은 봇이다(사용자가 이으며 비우면 없다). */
export type ChatRoomLink = { kind: ChatRoomLinkKind; id: string; title: string; bot?: { botId: string; name: string } };
/** 자료를 안건에 이을 때 보내는 것. bot은 방에 있는 봇의 이름이나 ID다. 이미 이은 자료를 다시 이으며 비우면 담당을 그대로 두고, null이면 담당을 비운다. */
export type ChatRoomLinkInput = { kind: ChatRoomLinkKind; id: string; title: string; bot?: string | null };
export type ChatRoomUnlink = { kind: ChatRoomLinkKind; id: string };
/** 자료 쪽에서 본 연결 하나. 한 자료가 여러 안건에 이어질 수 있다. */
export type ChatRoomLinked = { room: { id: string; name: string }; agenda: { id: string; number: number; title: string; state: "open" | "done" }; link: ChatRoomLink };
/** 자료에 이어진 안건들. 열린 안건이 앞, 그 안에서는 새것이 앞이다. more는 실은 것 말고도 더 있다는 뜻이고, supported가 false면 이 저장소는 대화방을 두지 않는다. */
export type ChatRoomLinksResponse = { schemaVersion: 1; revision: number; items: ChatRoomLinked[]; more?: boolean; supported?: boolean };
/** 자료를 정하지 않고 물었을 때 한 번에 주는 연결의 수. */
export const MAX_ROOM_LINKED = 2_000;

/** 안건을 열거나 닫은 쪽. schedule은 방 예약이다. */
export type ChatRoomActor =
  | { kind: "user" }
  /** turnId는 그 일을 한 차례다(안건을 끝냈을 때). 이벤트 예약이 자기 차례가 만든 변화를 가려내는 데 쓴다. */
  | { kind: "bot"; botId: string; name: string; turnId?: string }
  | { kind: "schedule"; title: string; scheduleId?: string };

export type ChatRoomAgenda = {
  id: string;
  /** 방 안에서의 순번(1부터). */
  number: number;
  title: string;
  state: "open" | "done";
  openedBy: ChatRoomActor;
  closedBy: ChatRoomActor | null;
  /** 닫을 때 남긴 결과. */
  result: string | null;
  links: ChatRoomLink[];
  createdAt: number;
  closedAt: number | null;
};

/** 최근에 열리거나 끝난 안건. 이벤트 예약이 살핀다. now는 저장소의 시계다(묻는 PC의 시계와 다를 수 있다). */
export type ChatRoomAgendaFeed = { schemaVersion: 1; now: number; items: { room: { id: string; name: string }; agenda: ChatRoomAgenda }[] };
/** 이보다 오래 지난 일은 주지 않는다. */
export const MAX_AGENDA_FEED_MS = 30 * 24 * 60 * 60_000;
export const MAX_AGENDA_FEED_ITEMS = 200;

/** guide는 사용자가 정해 방의 모든 봇이 지키는 공통 지침, decision은 방에서 정해진 결정이다(봇도 적는다). */
export const ROOM_RULE_KINDS = ["guide", "decision"] as const;
export type ChatRoomRuleKind = (typeof ROOM_RULE_KINDS)[number];
/**
 * 방의 봇 모두와 사용자가 함께 보는 글 하나. held면 방의 스페이스를 바꾸기 전에 적은 것이라 지금 봇에게는 건네지 않는다
 * (사용자가 「이 스페이스에서도 쓰기」로 넘긴 것만 건넨다). history는 지난 글(새것이 앞)이다.
 */
export type ChatRoomRule = {
  id: string;
  /** 방 안에서의 순번. 봇은 이 번호로 고치고 뺀다. */
  number: number;
  kind: ChatRoomRuleKind;
  text: string;
  by: ChatRoomActor;
  /** 결정을 내린 안건의 번호. */
  agenda: number | null;
  version: number;
  held: boolean;
  history: { version: number; text: string; by: ChatRoomActor; at: number }[];
  createdAt: number;
  updatedAt: number;
};

export type ChatRoom = {
  id: string;
  name: string;
  /** 이 방의 봇을 실행하는 PC. */
  deviceId: string;
  /** 지정한 스페이스. 미지정이거나 스페이스가 지워졌으면 null이다. */
  space: ChatSpaceBrief | null;
  hostBotId: string | null;
  bots: ChatRoomBot[];
  /** 매니저에게 지금 보낼 수 없는 까닭(매니저가 빠졌거나 꺼져 있음). 지목한 봇에게는 보낼 수 있다. */
  hostIssue?: string;
  /** 이름·스페이스·매니저·참여 봇이 바뀔 때마다 오른다. */
  version: number;
  state: "idle" | "working";
  /** 답하다가 사용자의 허락이나 답을 기다리는 봇이 있다. */
  asking?: boolean;
  /** 줄을 선 봇 간 호출의 수. */
  queued?: number;
  preview: string;
  openAgendas: number;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number;
};

export type RoomPoll = { kind: "poll"; by: { botId: string; name: string }; number: number; question: string; options: string[]; answer?: string; cancelled?: boolean };
export type ChatRoomNotice =
  | RoomPoll
  | { kind: "agenda-opened" | "agenda-closed"; by: ChatRoomActor; number: number; title: string; result?: string | null }
  | { kind: "space-changed"; from: string | null; to: string | null }
  | { kind: "host-changed"; from: string | null; to: string | null }
  | { kind: "bots-changed"; joined: string[]; left: string[]; by?: ChatRoomActor }
  | { kind: "calls-cancelled"; number: number; count: number }
  | { kind: "linked" | "unlinked"; by: ChatRoomActor; link: ChatRoomLink; number: number }
  /** 공통 지침이나 결정사항이 바뀌었다. carried는 스페이스를 바꾼 뒤 그 글을 새 스페이스로 넘긴 것이다. number는 글의 번호다. */
  | { kind: "rule"; change: "added" | "edited" | "removed" | "carried"; rule: ChatRoomRuleKind; number: number; text: string; by: ChatRoomActor };

/** 방의 말 하나. role에 따라 실린 항목이 다르다: user는 to, bot은 botId부터 pending까지, notice는 notice, call은 from·to·call(봇이나 예약이 봇을 부른 말). */
export type ChatRoomMessage = {
  id: string;
  seq: number;
  role: "user" | "bot" | "notice" | "call";
  agendaId: string | null;
  text: string;
  attachments: ChatAttachment[];
  createdAt: number;
  updatedAt: number;
  /** 이 말을 받은 봇들. steered면 답하는 중이던 봇의 그 답에 말을 더한 것이다. */
  to?: { botId: string; name: string }[];
  steered?: boolean;
  /** call에서 부른 봇. 예약이 시킨 말이면 없다. */
  from?: { botId: string; name: string };
  call?: ChatRoomCall;
  botId?: string;
  botName?: string;
  state?: ChatMessageState;
  activity?: ChatActivity | null;
  error?: string | null;
  engine?: NativeBotEngine | null;
  observedModel?: string | null;
  /** 이 봇의 이 방 실행 채팅. 멈추기·허락·질문의 답은 이 채팅의 API(`/api/v1/chats/<chatId>/stop|answer`)로 한다. */
  chatId?: string;
  turnId?: string;
  pending?: ChatPendingTurn | null;
  notice?: ChatRoomNotice;
};

/** supported가 false면 이 저장소(SQLite)는 대화방을 두지 않는다. */
export type ChatRoomsResponse = { schemaVersion: 1; revision: number; items: ChatRoom[]; supported?: boolean };
export type ChatRoomDetail = { schemaVersion: 1; revision: number; room: ChatRoom; agendas: ChatRoomAgenda[]; messages: ChatRoomMessage[]; /** 공통 지침·결정사항. 모르는 옛 저장소는 보내지 않는다. */ rules?: ChatRoomRule[] };
export type ChatRoomDeleted = { schemaVersion: 1; revision: number; deleted: boolean; orphans?: ChatAttachment[] };

/** id는 응답을 잃고 다시 보내도 방이 둘 생기지 않게 보내는 쪽이 정한다. bots에 매니저가 없으면 함께 넣는다. */
export type ChatRoomInput = { id?: string; name: string; spaceId: string | null; hostBotId: string; bots: string[] };
/** 준 항목만 바꾼다. spaceId에 null을 주면 스페이스를 푼다. 스페이스를 바꿀 때는 매니저와 참여 봇을 새 스페이스에 맞춰 함께 보낸다. */
export type ChatRoomPatch = { name?: string; spaceId?: string | null; hostBotId?: string; bots?: string[]; expectedVersion?: number };
/**
 * 방에 말한다. Messenger는 화면에 표시한 수신자를 to로 보낸다. to가 없는 구버전 요청은 호명 또는 매니저로 처리한다.
 * agenda가 없으면 가장 최근에 열린 안건에 잇고, 열린 안건이 없으면 이 말로 새 안건을 연다.
 */
export type ChatRoomSay = { requestId: string; pollId?: string; floor?: true; text: string; attachments: ChatAttachment[]; to?: string[]; agenda?: { id: string } | { new: true; title?: string } };
export type ChatRoomAgendaOpen = { title: string };
export type ChatRoomAgendaClose = { result: string | null };
/** 사용자가 공통 지침이나 결정사항을 적는다. */
export type ChatRoomRuleInput = { kind: ChatRoomRuleKind; text: string };
/** text는 글을 고치고, carry는 앞 스페이스에서 적은 글을 지금 스페이스에서도 쓰게 한다. expectedVersion이 지금과 다르면 고치지 않는다. */
export type ChatRoomRulePatch = { text?: string; carry?: true; expectedVersion?: number };
export type ChatRoomRuleDrop = { expectedVersion?: number };

/** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). chatId는 그 봇의 이 방 실행 채팅이다. */
export type ChatRoomSelf =
  | { chatId: string; botId: string; action: "show" }
  | { chatId: string; botId: string; action: "history"; limit: number }
  | { chatId: string; botId: string; action: "agenda-done"; result: string | null; agenda?: number }
  | { chatId: string; botId: string; action: "link"; link: ChatRoomLinkInput; agenda?: number }
  /** 방의 다른 봇을 부른다. to는 봇의 이름이나 ID다. wait면 결과를 부른 봇에게 새 차례로 돌려주지 않는다(CLI가 기다려 받는다). */
  | { chatId: string; botId: string; action: "call"; kind: "assign" | "ask"; to: string; text: string; wait: boolean; requestId: string }
  /** 부른 호출의 결과를 묻는다. detach면 더 기다리지 않겠다는 뜻이라, 아직 끝나지 않은 호출의 결과를 새 차례로 돌려받게 바꾼다. */
  | { chatId: string; botId: string; action: "call-result"; callId: string; detach: boolean }
  /** 매니저가 기존 봇을 방에 들인다. bot은 봇의 이름이나 ID다. */
  | { chatId: string; botId: string; action: "invite"; bot: string }
  | { chatId: string; botId: string; action: "poll"; question: string; options: string[] }
  /** 방의 결정사항을 적는다. agenda가 없으면 이 차례의 안건에서 나온 결정이다. */
  | { chatId: string; botId: string; action: "decide"; text: string; agenda?: number }
  /** 결정사항을 고치거나 뺀다(적은 봇과 매니저만). version은 읽을 때 받은 것이다. 공통 지침은 사용자만 고친다. */
  | { chatId: string; botId: string; action: "rule-edit"; rule: number; text: string; version: number }
  | { chatId: string; botId: string; action: "rule-drop"; rule: number; version: number };
/** `relay room`이 받는 답. 봇이 읽을 글로 쓰기 좋게 방·안건·대화를 함께 준다. */
export type ChatRoomSelfResponse = {
  schemaVersion: 1;
  room: { id: string; name: string; space: string | null; workDirName: string | null; host: string | null; bots: { name: string; description: string; host: boolean; self: boolean }[] };
  /** 이 차례의 안건. */
  agenda: ChatRoomAgenda | null;
  agendas: ChatRoomAgenda[];
  /** 지금 스페이스에서 쓰는 공통 지침·결정사항. */
  rules?: ChatRoomRule[];
  /** history일 때의 대화(오래된 것부터). */
  messages?: { seq: number; from: string; to: string[]; agenda: number | null; text: string; at: number }[];
  /** agenda-done·link·invite·decide·rule-edit·rule-drop이 한 일. */
  done?: string;
  /** call·call-result의 호출. reply는 받은 봇의 답이다(끝났을 때). */
  call?: { id: string; kind: "assign" | "ask"; state: ChatRoomCallState; to: string; reply: string | null; error: string | null };
};

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
const LINE_CONTROL = /[\x00-\x1f\x7f]/;
const TEXT_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  return value as Record<string, unknown>;
}
function only(value: Record<string, unknown>, keys: readonly string[], where = "요청") {
  for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`${where}: 허용하지 않는 항목입니다: ${key}`);
}
function id(value: unknown, field: string): string {
  if (typeof value !== "string" || !ID.test(value)) invalid(`${field}: ID 형식이 아닙니다.`);
  return value as string;
}
function line(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || Array.from(value.trim()).length > max || LINE_CONTROL.test(value)) invalid(`${field}: 비어 있지 않은 ${max}자 이내 한 줄로 적어 주세요.`);
  return (value as string).trim();
}
function botsOf(value: unknown, field = "bots"): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ROOM_BOTS) invalid(`${field}: 봇은 ${MAX_ROOM_BOTS}개까지 넣을 수 있습니다.`);
  return [...new Set((value as unknown[]).map((item, index) => id(item, `${field}[${index}]`)))];
}
const spaceOf = (value: unknown) => (value === null || value === undefined || value === "" ? null : id(value, "spaceId"));
function resultOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || Array.from(value).length > MAX_ROOM_RESULT || TEXT_CONTROL.test(value)) invalid(`result: ${MAX_ROOM_RESULT.toLocaleString("en-US")}자 이내 글이어야 합니다.`);
  return (value as string).replace(/\r\n?/g, "\n").trim() || null;
}
function numberOf(value: unknown, field: string, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) invalid(`${field}: 1부터 ${max}까지의 정수여야 합니다.`);
  return value as number;
}

export function parseChatRoomInput(value: unknown): ChatRoomInput {
  const body = record(value);
  only(body, ["id", "name", "spaceId", "hostBotId", "bots"]);
  const hostBotId = id(body.hostBotId, "hostBotId"), bots = botsOf(body.bots);
  if (!bots.includes(hostBotId)) bots.unshift(hostBotId);
  if (bots.length > MAX_ROOM_BOTS) invalid(`bots: 봇은 ${MAX_ROOM_BOTS}개까지 넣을 수 있습니다.`);
  return { ...(body.id === undefined || body.id === null ? {} : { id: id(body.id, "id") }), name: line(body.name, "name", MAX_ROOM_NAME), spaceId: spaceOf(body.spaceId), hostBotId, bots };
}

export function parseChatRoomPatch(value: unknown): ChatRoomPatch {
  const body = record(value);
  only(body, ["name", "spaceId", "hostBotId", "bots", "expectedVersion"]);
  const patch: ChatRoomPatch = {};
  if (body.name !== undefined) patch.name = line(body.name, "name", MAX_ROOM_NAME);
  if (body.spaceId !== undefined) patch.spaceId = spaceOf(body.spaceId);
  if (body.hostBotId !== undefined) patch.hostBotId = id(body.hostBotId, "hostBotId");
  if (body.bots !== undefined) patch.bots = botsOf(body.bots);
  if (body.expectedVersion !== undefined) {
    if (typeof body.expectedVersion !== "number" || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0) invalid("expectedVersion: 0 이상의 정수여야 합니다.");
    patch.expectedVersion = body.expectedVersion as number;
  }
  if (patch.name === undefined && patch.spaceId === undefined && patch.hostBotId === undefined && patch.bots === undefined) invalid("바꿀 내용이 없습니다.");
  return patch;
}

export function parseChatRoomSay(value: unknown): ChatRoomSay {
  const body = record(value);
  only(body, ["requestId", "text", "attachments", "to", "agenda", "pollId", "floor"]);
  const said = parseChatSend({ text: body.text, attachments: body.attachments });
  const to = body.to === undefined || body.to === null ? undefined : botsOf(body.to, "to");
  if (to && to.length > MAX_ROOM_TARGETS) invalid(`to: 한 번에 ${MAX_ROOM_TARGETS}개 봇까지 부를 수 있습니다.`);
  let agenda: ChatRoomSay["agenda"];
  if (body.agenda !== undefined && body.agenda !== null) {
    const given = record(body.agenda);
    only(given, ["id", "new", "title"], "agenda");
    if (given.new === true) agenda = { new: true, ...(given.title === undefined || given.title === null || given.title === "" ? {} : { title: line(given.title, "agenda.title", MAX_ROOM_AGENDA_TITLE) }) };
    else agenda = { id: id(given.id, "agenda.id") };
  }
  const pollId = body.pollId === undefined ? undefined : id(body.pollId, "pollId");
  if (pollId && (!agenda || !("id" in agenda) || to?.length !== 1 || !said.text || said.attachments.length || body.floor)) invalid("의결에는 주제, 매니저 한 명과 답변이 필요합니다.");
  if (body.floor !== undefined && (body.floor !== true || !to?.length)) invalid("대기 중인 봇을 골라 주세요.");
  return { requestId: id(body.requestId, "requestId"), ...(pollId ? { pollId } : {}), ...(body.floor ? { floor: true } : {}), ...said, ...(to?.length ? { to } : {}), ...(agenda ? { agenda } : {}) };
}

export function parseChatRoomAgendaOpen(value: unknown): ChatRoomAgendaOpen {
  const body = record(value);
  only(body, ["title"]);
  return { title: line(body.title, "title", MAX_ROOM_AGENDA_TITLE) };
}

export function parseChatRoomAgendaClose(value: unknown): ChatRoomAgendaClose {
  const body = value === undefined || value === null ? {} : record(value);
  only(body, ["result"]);
  return { result: resultOf(body.result) };
}

/** 공통 지침·결정사항의 글. 여러 줄을 받는다. */
function ruleText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || Array.from(value.trim()).length > MAX_ROOM_RULE_TEXT || TEXT_CONTROL.test(value)) invalid(`text: 비어 있지 않은 ${MAX_ROOM_RULE_TEXT.toLocaleString("en-US")}자 이내 글이어야 합니다.`);
  return (value as string).replace(/\r\n?/g, "\n").trim();
}
const ruleVersion = (value: unknown) => (value === undefined || value === null ? {} : { expectedVersion: numberOf(value, "expectedVersion", Number.MAX_SAFE_INTEGER) });

export function parseChatRoomRuleInput(value: unknown): ChatRoomRuleInput {
  const body = record(value);
  only(body, ["kind", "text"]);
  if (!ROOM_RULE_KINDS.includes(body.kind as ChatRoomRuleKind)) invalid(`kind: ${ROOM_RULE_KINDS.join(", ")} 가운데 하나여야 합니다.`);
  return { kind: body.kind as ChatRoomRuleKind, text: ruleText(body.text) };
}

export function parseChatRoomRulePatch(value: unknown): ChatRoomRulePatch {
  const body = record(value);
  only(body, ["text", "carry", "expectedVersion"]);
  if (body.carry !== undefined && body.carry !== true) invalid("carry: true만 받습니다.");
  if (body.text === undefined && body.carry === undefined) invalid("바꿀 내용이 없습니다.");
  return { ...(body.text === undefined ? {} : { text: ruleText(body.text) }), ...(body.carry === true ? { carry: true as const } : {}), ...ruleVersion(body.expectedVersion) };
}

export function parseChatRoomRuleDrop(value: unknown): ChatRoomRuleDrop {
  const body = value === undefined || value === null ? {} : record(value);
  only(body, ["expectedVersion"]);
  return ruleVersion(body.expectedVersion);
}

/** 자료의 종류와 ID. 조회의 query(`kind`·`id`)와 풀기도 이 꼴이다. */
export function parseChatRoomUnlink(value: unknown): ChatRoomUnlink {
  const body = record(value);
  only(body, ["kind", "id"]);
  if (!ROOM_LINK_KINDS.includes(body.kind as ChatRoomLinkKind)) invalid(`kind: ${ROOM_LINK_KINDS.join(", ")} 가운데 하나여야 합니다.`);
  return { kind: body.kind as ChatRoomLinkKind, id: id(body.id, "id") };
}

export function parseChatRoomLinkInput(value: unknown): ChatRoomLinkInput {
  const body = record(value);
  only(body, ["kind", "id", "title", "bot"], "link");
  if (!ROOM_LINK_KINDS.includes(body.kind as ChatRoomLinkKind)) invalid(`link.kind: ${ROOM_LINK_KINDS.join(", ")} 가운데 하나여야 합니다.`);
  const title = typeof body.title === "string" ? body.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim() : "";
  return {
    kind: body.kind as ChatRoomLinkKind, id: id(body.id, "link.id"), title: Array.from(title).slice(0, MAX_ROOM_LINK_TITLE).join(""),
    ...(body.bot === undefined ? {} : { bot: body.bot === null ? null : line(body.bot, "link.bot", 120) }),
  };
}

export function parseChatRoomSelf(value: unknown): ChatRoomSelf {
  const body = record(value);
  only(body, ["chatId", "botId", "action", "limit", "result", "agenda", "link", "kind", "to", "text", "wait", "requestId", "callId", "detach", "bot", "rule", "version", "question", "options"]);
  const base = { chatId: id(body.chatId, "chatId"), botId: id(body.botId, "botId") };
  const agenda = body.agenda === undefined || body.agenda === null ? {} : { agenda: numberOf(body.agenda, "agenda", 1_000_000) };
  switch (body.action) {
    case "show": return { ...base, action: "show" };
    case "history": return { ...base, action: "history", limit: body.limit === undefined || body.limit === null ? 30 : numberOf(body.limit, "limit", 200) };
    case "agenda-done": return { ...base, action: "agenda-done", result: resultOf(body.result), ...agenda };
    case "link": return { ...base, action: "link", link: parseChatRoomLinkInput(body.link), ...agenda };
    case "call": {
      if (body.kind !== "assign" && body.kind !== "ask") invalid("kind: assign, ask 가운데 하나여야 합니다.");
      if (typeof body.text !== "string" || !body.text.trim() || Array.from(body.text).length > MAX_ROOM_CALL_TEXT || TEXT_CONTROL.test(body.text)) invalid(`text: 비어 있지 않은 ${MAX_ROOM_CALL_TEXT.toLocaleString("en-US")}자 이내 글이어야 합니다.`);
      return { ...base, action: "call", kind: body.kind as "assign", to: line(body.to, "to", 120), text: (body.text as string).replace(/\r\n?/g, "\n").trim(), wait: body.wait === true, requestId: id(body.requestId, "requestId") };
    }
    case "call-result": return { ...base, action: "call-result", callId: id(body.callId, "callId"), detach: body.detach === true };
    case "invite": return { ...base, action: "invite", bot: line(body.bot, "bot", 120) };
    case "poll": {
      if (!Array.isArray(body.options) || body.options.length < 2 || body.options.length > 4) return invalid("선택지를 2~4개 적어 주세요.");
      const options = body.options.map((item) => line(item, "options", 200));
      if (new Set(options).size !== options.length) invalid("선택지를 서로 다르게 적어 주세요.");
      return { ...base, action: "poll", question: line(body.question, "question", 800), options };
    }
    case "decide": return { ...base, action: "decide", text: ruleText(body.text), ...agenda };
    case "rule-edit": return { ...base, action: "rule-edit", rule: numberOf(body.rule, "rule", 1_000_000), text: ruleText(body.text), version: numberOf(body.version, "version", Number.MAX_SAFE_INTEGER) };
    case "rule-drop": return { ...base, action: "rule-drop", rule: numberOf(body.rule, "rule", 1_000_000), version: numberOf(body.version, "version", Number.MAX_SAFE_INTEGER) };
    default: return invalid("action: show, history, agenda-done, link, call, call-result, invite, poll, decide, rule-edit, rule-drop 가운데 하나여야 합니다.");
  }
}

/** 글에서 지목한 봇을 찾는다(`@이름` 우선, 다음은 문두 호명). 이름이 긴 봇부터 맞춰, 「개발 봇」과 「개발 봇 2」를 가린다. 방에 있는 순서대로 돌려준다. */
export function roomMentions(text: string, bots: readonly { botId: string; name: string }[]): string[] {
  let rest = text;
  const found = new Set<string>();
  for (const bot of [...bots].sort((a, b) => b.name.length - a.name.length)) {
    const name = bot.name.trim();
    if (!name) continue;
    const mark = `@${name}`;
    if (!rest.includes(mark)) continue;
    found.add(bot.botId);
    rest = rest.split(mark).join(" ");
  }
  if (found.size) return bots.filter((bot) => found.has(bot.botId)).map((bot) => bot.botId);

  // 문두의 호명만 인식한다. 문장 중간의 인용이나 '오푸스봇의 의견'은 호명이 아니다.
  const start = text.trimStart().replace(/^@/, "").toLowerCase();
  const compact = (name: string) => name.toLowerCase().replace(/\s+/g, "");
  const names = bots.map((bot) => ({ ...bot, key: compact(bot.name) }));
  let key = "";
  const max = Math.max(0, ...names.map((bot) => bot.key.length));
  let match: string[] = [];
  for (let i = 0; i < start.length && key.length < max; i++) {
    if (/\s/.test(start[i]!)) continue;
    key += start[i];
    if (!/^(?:아|야|님|은|는|도)?(?:[\s,.:!?，、~]|$)/.test(start.slice(i + 1))) continue;
    const exact = names.filter((bot) => bot.key === key);
    const hits = exact.length ? exact : names.filter((bot) => bot.key === key + "봇");
    if (hits.length) match = hits.map((bot) => bot.botId);
  }
  return match;
}

/** 대화방 계약의 오류. */
export const roomStale = (version: number) => new RelayError("STALE_ROOM", "다른 곳에서 이 대화방이 먼저 바뀌었습니다. 새로 읽은 뒤 다시 해 주세요.", 4, 409, { version, retryable: true });
/** 공통 지침·결정사항을 읽은 뒤 다른 곳에서 먼저 고쳤다. */
export const roomRuleStale = (version: number) => new RelayError("STALE_ROOM_RULE", "그 사이 다른 곳에서 이 글을 고쳤습니다. 새로 읽은 뒤 다시 해 주세요.", 4, 409, { version, retryable: true });
/** 매니저가 받을 수 없다(매니저가 빠졌거나 꺼져 있음). 새 매니저를 고르거나 봇을 지목해야 한다. */
export const roomHostRequired = (message: string) => new RelayError("ROOM_HOST_REQUIRED", message, 4, 409, { retryable: false });
/** 고른 봇이 방의 스페이스에 배치되지 않았다. details.bots에 그 봇들의 ID가 있다. */
export const roomBotsUnplaced = (bots: string[], names: string[]) => new RelayError("ROOM_BOTS_UNPLACED", `이 스페이스에 배치하지 않은 봇이 있습니다: ${names.join(", ")}. 스페이스에 배치하거나 대화방에서 빼 주세요.`, 4, 409, { bots, retryable: false });
/** 방의 봇이 답하는 중이라 지금은 할 수 없다. */
export const roomBusy = (message: string) => new RelayError("ROOM_BUSY", message, 4, 409, { retryable: true });
/** 봇끼리 이어 가는 호출이 한도에 닿았다. 사용자에게 보고하고 기다려야 한다. */
export const roomCallLimit = (message: string) => new RelayError("ROOM_CALL_LIMIT", message, 4, 409, { retryable: false });
