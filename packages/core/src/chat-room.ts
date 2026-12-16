import { RelayError, invalid } from "./errors.js";
import { parseChatSend, type ChatActivity, type ChatAttachment, type ChatMessageState } from "./chat.js";
import type { ChatPendingTurn } from "./chat-routing.js";
import type { ChatSpaceBrief } from "./chat-space.js";
import type { NativeBotEngine } from "./native-bot.js";

/*
 * 대화방(Messenger): 방장 봇과 참여 봇이 한 방에서 사용자의 안건을 처리한다.
 * 방은 스페이스 하나를 가리킬 수 있고(없으면 봇마다의 기본 작업 환경), 방장과 참여 봇은 방마다 따로 둔다.
 * 방의 봇은 저마다 이 방만의 실행 세션을 갖는다. 다른 방이나 같은 스페이스의 채팅과 대화·세션을 나누지 않는다.
 * 사용자의 말은 지목한 봇이, 지목이 없으면 방장이 받는다. 방은 계속 남고 안건에는 시작과 끝이 있다.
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

/** 방에 있는 봇 하나. missing은 지워진 봇, unplaced는 방의 스페이스에서 배치가 풀린 봇이다(둘 다 새 말을 받지 못한다). */
export type ChatRoomBot = {
  botId: string; name: string; description: string; engine: NativeBotEngine; enabled: boolean;
  host: boolean; missing?: boolean; unplaced?: boolean;
  /** 지금 이 방에서 답하는 중이다. */
  busy?: boolean;
};

export const ROOM_LINK_KINDS = ["task", "note", "event"] as const;
export type ChatRoomLinkKind = (typeof ROOM_LINK_KINDS)[number];
/** 안건에 이어 둔 Relay 자료(Task·메모·일정). 제목은 이을 때의 것이다. */
export type ChatRoomLink = { kind: ChatRoomLinkKind; id: string; title: string };

/** 안건을 열거나 닫은 쪽. */
export type ChatRoomActor = { kind: "user" } | { kind: "bot"; botId: string; name: string };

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

export type ChatRoom = {
  id: string;
  name: string;
  /** 이 방의 봇을 실행하는 PC. */
  deviceId: string;
  /** 지정한 스페이스. 미지정이거나 스페이스가 지워졌으면 null이다. */
  space: ChatSpaceBrief | null;
  hostBotId: string | null;
  bots: ChatRoomBot[];
  /** 방장에게 지금 보낼 수 없는 까닭(방장이 빠졌거나 꺼져 있음). 지목한 봇에게는 보낼 수 있다. */
  hostIssue?: string;
  /** 이름·스페이스·방장·참여 봇이 바뀔 때마다 오른다. */
  version: number;
  state: "idle" | "working";
  preview: string;
  openAgendas: number;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
  lastMessageAt: number;
};

export type ChatRoomNotice =
  | { kind: "agenda-opened" | "agenda-closed"; by: ChatRoomActor; number: number; title: string; result?: string | null }
  | { kind: "space-changed"; from: string | null; to: string | null }
  | { kind: "host-changed"; from: string | null; to: string | null }
  | { kind: "bots-changed"; joined: string[]; left: string[] }
  | { kind: "linked"; by: ChatRoomActor; link: ChatRoomLink; number: number };

/** 방의 말 하나. role에 따라 실린 항목이 다르다: user는 to, bot은 botId부터 pending까지, notice는 notice. */
export type ChatRoomMessage = {
  id: string;
  seq: number;
  role: "user" | "bot" | "notice";
  agendaId: string | null;
  text: string;
  attachments: ChatAttachment[];
  createdAt: number;
  updatedAt: number;
  /** 이 말을 받은 봇들. steered면 답하는 중이던 봇의 그 답에 말을 더한 것이다. */
  to?: { botId: string; name: string }[];
  steered?: boolean;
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
export type ChatRoomDetail = { schemaVersion: 1; revision: number; room: ChatRoom; agendas: ChatRoomAgenda[]; messages: ChatRoomMessage[] };
export type ChatRoomDeleted = { schemaVersion: 1; revision: number; deleted: boolean; orphans?: ChatAttachment[] };

/** id는 응답을 잃고 다시 보내도 방이 둘 생기지 않게 보내는 쪽이 정한다. bots에 방장이 없으면 함께 넣는다. */
export type ChatRoomInput = { id?: string; name: string; spaceId: string | null; hostBotId: string; bots: string[] };
/** 준 항목만 바꾼다. spaceId에 null을 주면 스페이스를 푼다. 스페이스를 바꿀 때는 방장과 참여 봇을 새 스페이스에 맞춰 함께 보낸다. */
export type ChatRoomPatch = { name?: string; spaceId?: string | null; hostBotId?: string; bots?: string[]; expectedVersion?: number };
/**
 * 방에 말한다. to가 없으면 글의 `@봇 이름`을 찾고, 그것도 없으면 방장이 받는다.
 * agenda가 없으면 가장 최근에 열린 안건에 잇고, 열린 안건이 없으면 이 말로 새 안건을 연다.
 */
export type ChatRoomSay = { requestId: string; text: string; attachments: ChatAttachment[]; to?: string[]; agenda?: { id: string } | { new: true; title?: string } };
export type ChatRoomAgendaOpen = { title: string };
export type ChatRoomAgendaClose = { result: string | null };

/** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). chatId는 그 봇의 이 방 실행 채팅이다. */
export type ChatRoomSelf =
  | { chatId: string; botId: string; action: "show" }
  | { chatId: string; botId: string; action: "history"; limit: number }
  | { chatId: string; botId: string; action: "agenda-done"; result: string | null; agenda?: number }
  | { chatId: string; botId: string; action: "link"; link: ChatRoomLink; agenda?: number };
/** `relay room`이 받는 답. 봇이 읽을 글로 쓰기 좋게 방·안건·대화를 함께 준다. */
export type ChatRoomSelfResponse = {
  schemaVersion: 1;
  room: { id: string; name: string; space: string | null; workDirName: string | null; host: string | null; bots: { name: string; description: string; host: boolean; self: boolean }[] };
  /** 이 차례의 안건. */
  agenda: ChatRoomAgenda | null;
  agendas: ChatRoomAgenda[];
  /** history일 때의 대화(오래된 것부터). */
  messages?: { seq: number; from: string; to: string[]; agenda: number | null; text: string; at: number }[];
  /** agenda-done·link가 한 일. */
  done?: string;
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
  only(body, ["requestId", "text", "attachments", "to", "agenda"]);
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
  return { requestId: id(body.requestId, "requestId"), ...said, ...(to?.length ? { to } : {}), ...(agenda ? { agenda } : {}) };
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

function linkOf(value: unknown): ChatRoomLink {
  const body = record(value);
  only(body, ["kind", "id", "title"], "link");
  if (!ROOM_LINK_KINDS.includes(body.kind as ChatRoomLinkKind)) invalid(`link.kind: ${ROOM_LINK_KINDS.join(", ")} 가운데 하나여야 합니다.`);
  const title = typeof body.title === "string" ? body.title.replace(/[\x00-\x1f\x7f]+/g, " ").trim() : "";
  return { kind: body.kind as ChatRoomLinkKind, id: id(body.id, "link.id"), title: Array.from(title).slice(0, MAX_ROOM_LINK_TITLE).join("") };
}

export function parseChatRoomSelf(value: unknown): ChatRoomSelf {
  const body = record(value);
  only(body, ["chatId", "botId", "action", "limit", "result", "agenda", "link"]);
  const base = { chatId: id(body.chatId, "chatId"), botId: id(body.botId, "botId") };
  const agenda = body.agenda === undefined || body.agenda === null ? {} : { agenda: numberOf(body.agenda, "agenda", 1_000_000) };
  switch (body.action) {
    case "show": return { ...base, action: "show" };
    case "history": return { ...base, action: "history", limit: body.limit === undefined || body.limit === null ? 30 : numberOf(body.limit, "limit", 200) };
    case "agenda-done": return { ...base, action: "agenda-done", result: resultOf(body.result), ...agenda };
    case "link": return { ...base, action: "link", link: linkOf(body.link), ...agenda };
    default: return invalid("action: show, history, agenda-done, link 가운데 하나여야 합니다.");
  }
}

/** 글에서 지목한 봇을 찾는다(`@이름`). 이름이 긴 봇부터 맞춰, 「개발 봇」과 「개발 봇 2」를 가린다. 방에 있는 순서대로 돌려준다. */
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
  return bots.filter((bot) => found.has(bot.botId)).map((bot) => bot.botId);
}

/** 대화방 계약의 오류. */
export const roomStale = (version: number) => new RelayError("STALE_ROOM", "다른 곳에서 이 대화방이 먼저 바뀌었습니다. 새로 읽은 뒤 다시 해 주세요.", 4, 409, { version, retryable: true });
/** 방장이 받을 수 없다(방장이 빠졌거나 꺼져 있음). 새 방장을 고르거나 봇을 지목해야 한다. */
export const roomHostRequired = (message: string) => new RelayError("ROOM_HOST_REQUIRED", message, 4, 409, { retryable: false });
/** 고른 봇이 방의 스페이스에 배치되지 않았다. details.bots에 그 봇들의 ID가 있다. */
export const roomBotsUnplaced = (bots: string[], names: string[]) => new RelayError("ROOM_BOTS_UNPLACED", `이 스페이스에 배치하지 않은 봇이 있습니다: ${names.join(", ")}. 스페이스에 배치하거나 대화방에서 빼 주세요.`, 4, 409, { bots, retryable: false });
/** 방의 봇이 답하는 중이라 지금은 할 수 없다. */
export const roomBusy = (message: string) => new RelayError("ROOM_BUSY", message, 4, 409, { retryable: true });
