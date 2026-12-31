import {
  CHAT_UPLOAD_ID_LENGTH, isChatSteer, parseChatRoomAgendaClose, parseChatRoomAgendaOpen, parseChatRoomInput, parseChatRoomLinkInput, parseChatRoomPatch, parseChatRoomRuleDrop, parseChatRoomRuleInput, parseChatRoomRulePatch, parseChatRoomSay, parseChatRoomSelf, parseChatRoomUnlink, parseChatAnswer, parseChatEffort, parseChatModel, parseChatOpening, parseChatPin, parseChatPreview, parseChatRename, parseChatRequestId, parseChatResolve, parseChatRunRef, parseChatSend, parseChatSpaceInput,
  parseChatSpaceMove, parseChatSpacePatch, parseChatStart, parseChatSteer, parseChatTurn, parseChatUpload, targetUnsupported,
  type ChatRoomAgendaClose, type ChatRoomAgendaOpen, type ChatRoomDeleted, type ChatRoomDetail, type ChatRoomInput, type ChatRoomLinkInput, type ChatRoomLinksResponse, type ChatRoomPatch, type ChatRoomRuleDrop, type ChatRoomRuleInput, type ChatRoomRulePatch, type ChatRoomSay, type ChatRoomSelf, type ChatRoomSelfResponse, type ChatRoomUnlink, type ChatRoomsResponse,
  type ChatAnswerInput, type ChatBotsResponse, type ChatDetailResponse, type ChatListResponse, type ChatOpening, type ChatPinInput, type ChatPreviewInput, type ChatPreviewResponse, type ChatReceipt, type ChatResolveInput, type ChatRunRef,
  type ChatSendInput, type ChatSpaceDeleted, type ChatSpaceImage, type ChatSpaceInput, type ChatSpaceMove, type ChatSpacePatch, type ChatSpaceResponse, type ChatSpacesResponse, type ChatStartInput, type ChatSteerInput, type ChatTargetsResponse, type ChatTurnInput, type ChatUploadInput, type ChatUploadResponse, type NativeBotEffort,
} from "@relay/core";
import { RelayError } from "../errors";

type Soon<T> = T | Promise<T>;
/**
 * 채팅 API 뒤에 있는 것. 이 PC의 SQLite(ChatService)이거나 채팅 저장소로 중계하는 것(RemoteChatService)이다.
 * 에이전트를 바꿔 이어 쓰는 일(targets부터 resolve까지)은 채팅을 PostgreSQL에 둘 때만 있다.
 */
export interface ChatApiService {
  bots(refresh?: boolean): Promise<ChatBotsResponse>;
  list(sync?: boolean): Promise<ChatListResponse>;
  detail(id: string, sync?: boolean): Promise<ChatDetailResponse>;
  start(input: ChatStartInput, opening?: ChatOpening): Promise<ChatDetailResponse>;
  send(id: string, input: ChatSendInput, requestId?: string | null): Promise<ChatDetailResponse>;
  steer?(id: string, input: ChatSteerInput): Promise<ChatDetailResponse>;
  answer(id: string, input: ChatAnswerInput, ref?: ChatRunRef): Promise<ChatDetailResponse>;
  stop(id: string, ref?: ChatRunRef): Promise<ChatDetailResponse>;
  retry(id: string): Soon<ChatDetailResponse>;
  rename(id: string, title: string): Soon<ChatDetailResponse>;
  model(id: string, model: string | null): Soon<ChatDetailResponse>;
  effort(id: string, effort: NativeBotEffort | null): Soon<ChatDetailResponse>;
  remove(id: string): Soon<{ schemaVersion: 1; revision: number; deleted: boolean }>;
  open(id: string): Promise<{ schemaVersion: 1; ok: boolean; error?: string }>;
  upload(input: ChatUploadInput): ChatUploadResponse;
  uploaded(id: string): { path: string; type: string; image: boolean; size: number } | null;
  targets?(id: string): Promise<ChatTargetsResponse>;
  preview?(id: string, input: ChatPreviewInput): Promise<ChatPreviewResponse>;
  turn?(id: string, input: ChatTurnInput): Promise<ChatReceipt>;
  pin?(id: string, input: ChatPinInput): Promise<ChatDetailResponse>;
  resolve?(id: string, input: ChatResolveInput): Promise<ChatDetailResponse>;
  /** 스페이스와 봇 배치. 채팅을 PostgreSQL에 둘 때만 있다. */
  spaces?(): Promise<ChatSpacesResponse>;
  createSpace?(input: ChatSpaceInput): Promise<ChatSpaceResponse>;
  updateSpace?(id: string, patch: ChatSpacePatch): Promise<ChatSpaceResponse>;
  removeSpace?(id: string): Promise<ChatSpaceDeleted>;
  spaceImage?(id: string): Promise<ChatSpaceImage>;
  /** 스페이스에서 새 채팅을 열 때 고를 수 있는 봇. */
  spaceTargets?(id: string): Promise<ChatTargetsResponse>;
  /** 채팅을 스페이스로 옮기거나 미분류로 뺀다. */
  move?(id: string, input: ChatSpaceMove): Promise<ChatDetailResponse>;
  /** 대화방(Messenger). 채팅을 PostgreSQL에 둘 때만 있다. */
  rooms?(): Promise<ChatRoomsResponse>;
  room?(id: string): Promise<ChatRoomDetail>;
  createRoom?(input: ChatRoomInput): Promise<ChatRoomDetail>;
  updateRoom?(id: string, patch: ChatRoomPatch): Promise<ChatRoomDetail>;
  removeRoom?(id: string): Promise<ChatRoomDeleted>;
  roomSay?(id: string, input: ChatRoomSay): Promise<ChatRoomDetail>;
  openAgenda?(id: string, input: ChatRoomAgendaOpen): Promise<ChatRoomDetail>;
  closeAgenda?(id: string, agendaId: string, input: ChatRoomAgendaClose): Promise<ChatRoomDetail>;
  /** 안건과 Task·메모·일정의 연결. 자료 쪽에서 관련 안건과 담당 봇을 보고, 안건에 잇거나 푼다. */
  roomLinks?(of: ChatRoomUnlink | null): Promise<ChatRoomLinksResponse>;
  addRoomLink?(id: string, agendaId: string, input: ChatRoomLinkInput): Promise<ChatRoomDetail>;
  removeRoomLink?(id: string, agendaId: string, input: ChatRoomUnlink): Promise<ChatRoomDetail>;
  /** 방의 공통 지침·결정사항. */
  addRule?(id: string, input: ChatRoomRuleInput): Promise<ChatRoomDetail>;
  updateRule?(id: string, ruleId: string, patch: ChatRoomRulePatch): Promise<ChatRoomDetail>;
  removeRule?(id: string, ruleId: string, input: ChatRoomRuleDrop): Promise<ChatRoomDetail>;
  /** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). */
  roomSelf?(input: ChatRoomSelf): Promise<ChatRoomSelfResponse>;
}

export const CHATS_PATH = "/api/v1/chats";
export const CHAT_BOTS_PATH = "/api/v1/chats/bots";
export const CHAT_UPLOADS_PATH = "/api/v1/chats/uploads";
export const CHAT_SPACES_PATH = "/api/v1/chats/spaces";
export const CHAT_ROOMS_PATH = "/api/v1/chats/rooms";

/** Relay Chat API의 경로. 채팅은 봇이 있는 이 PC에서 처리하므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
export const CHAT_API = new RegExp(`^/api/v1/chats(?:/(?:bots|uploads(?:/[0-9a-f]{${CHAT_UPLOAD_ID_LENGTH}})?|spaces/[^/]+(?:/(?:delete|targets|image))?|rooms/[^/]+(?:/(?:delete|messages|agendas(?:/[^/]+/(?:close|links(?:/remove)?))?|rules(?:/[^/]+(?:/delete)?)?))?|[^/]+(?:/(?:messages|answer|retry|stop|rename|model|effort|delete|open|targets|preview|turns|pin|resolve|space))?))?$`);

const UPLOAD = new RegExp(`^/api/v1/chats/uploads/([0-9a-f]{${CHAT_UPLOAD_ID_LENGTH}})$`);
/** 스페이스 하나. `spaces`는 채팅 ID로 쓰지 않으므로 채팅 경로보다 먼저 본다. */
const SPACE = /^\/api\/v1\/chats\/spaces\/([^/]+)(?:\/(delete|targets|image))?$/;
/** 대화방 하나. `rooms`도 채팅 ID로 쓰지 않으므로 채팅 경로보다 먼저 본다. */
const ROOM = /^\/api\/v1\/chats\/rooms\/([^/]+)(?:\/(delete|messages|agendas)(?:\/([^/]+)\/close)?)?$/;
/** 자료 쪽에서 본 연결. 방 하나보다 먼저 본다. */
const CHAT_ROOM_LINKS_PATH = "/api/v1/chats/rooms/links";
const ROOM_LINK = /^\/api\/v1\/chats\/rooms\/([^/]+)\/agendas\/([^/]+)\/links(?:\/(remove))?$/;
/** 방의 공통 지침·결정사항. */
const ROOM_RULE = /^\/api\/v1\/chats\/rooms\/([^/]+)\/rules(?:\/([^/]+)(?:\/(delete))?)?$/;
const THREAD = /^\/api\/v1\/chats\/([^/]+)(?:\/(messages|answer|retry|stop|rename|model|effort|delete|open|targets|preview|turns|pin|resolve|space))?$/;

const unsupported = () => targetUnsupported("에이전트를 바꿔 이어 쓰려면 채팅을 PostgreSQL에 저장해야 합니다. `relay storage status`로 저장 위치를 확인하세요.");
const noRooms = () => targetUnsupported("대화방은 채팅을 PostgreSQL에 저장할 때 쓸 수 있습니다. `relay storage status`로 저장 위치를 확인하세요.");
const noSpaces = () => targetUnsupported("스페이스는 채팅을 PostgreSQL에 저장할 때 쓸 수 있습니다. `relay storage status`로 저장 위치를 확인하세요.");

/** 멈추기와 허락이 어느 실행에 하는 일인지(turnId·runId)를 본문에서 뗀다. */
function runRef(body: unknown): { ref: ChatRunRef; rest: unknown } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ref: {}, rest: body };
  const { turnId, runId, ...rest } = body as Record<string, unknown>;
  return { ref: parseChatRunRef({ ...(turnId === undefined ? {} : { turnId }), ...(runId === undefined ? {} : { runId }) }), rest };
}

export type ChatApiResult =
  | { status: number; body: unknown; etag?: string }
  | { status: 200; file: { path: string; type: string; image: boolean; size: number }; etag: string };

const flag = (query: Record<string, string>, key: string, where: string): boolean => {
  for (const name of Object.keys(query)) if (name !== key) throw new RelayError("INVALID_ARGUMENT", `${where}: 알 수 없는 query입니다: ${name}`);
  const value = query[key];
  if (value === undefined) return false;
  if (value !== "1" && value !== "0") throw new RelayError("INVALID_ARGUMENT", `${key}는 1 또는 0이어야 합니다.`);
  return value === "1";
};

const none = (query: Record<string, string>, where: string) => {
  if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", `${where}는 query를 받지 않습니다.`);
};

const only = (method: string, allowed: "GET" | "POST", what: string) => {
  if (method !== allowed) throw new RelayError("METHOD_NOT_ALLOWED", `${what}는 ${allowed}만 허용합니다.`, 2, 405);
};

/** 읽기 응답은 저장 번호를 ETag로 달아, 바뀌지 않았으면 304로 답한다. */
const tagged = (body: { revision: number }, ifNoneMatch: string | null): ChatApiResult => {
  const etag = `"${body.revision}"`;
  return ifNoneMatch === etag ? { status: 304, body: null, etag } : { status: 200, body, etag };
};

/** 로컬 Relay 웹 서버의 채팅 API 처리기. 요청 검사(출처·본문 크기)는 부르는 쪽이 한다. */
export async function serveChat(
  service: ChatApiService,
  method: string,
  pathname: string,
  query: Record<string, string>,
  body: unknown,
  ifNoneMatch: string | null,
): Promise<ChatApiResult | undefined> {
  if (!CHAT_API.test(pathname)) return undefined;

  if (pathname === CHAT_BOTS_PATH) {
    only(method, "GET", "봇 목록");
    return { status: 200, body: await service.bots(flag(query, "refresh", "봇 목록")) };
  }

  if (pathname === CHATS_PATH) {
    if (method === "GET") {
      const { memoPrompt, ...list } = await service.list(flag(query, "sync", "채팅 목록"));
      if (memoPrompt) list.memoLinks = true;
      return tagged(list, ifNoneMatch);
    }
    none(query, "새 채팅");
    const { opening, rest } = parseChatOpening(body);
    return { status: 201, body: await service.start(parseChatStart(rest), opening) };
  }

  if (pathname === CHAT_UPLOADS_PATH) {
    only(method, "POST", "올리기");
    none(query, "올리기");
    return { status: 201, body: service.upload(parseChatUpload(body)) };
  }

  const upload = UPLOAD.exec(pathname);
  if (upload) {
    only(method, "GET", "올린 파일 보기");
    none(query, "올린 파일 보기");
    const etag = `"${upload[1]}"`;
    if (ifNoneMatch === etag) return { status: 304, body: null, etag };
    const file = service.uploaded(upload[1]!);
    if (!file) throw new RelayError("NOT_FOUND", "올린 파일이 없습니다.", 3, 404);
    return { status: 200, file, etag };
  }

  if (pathname === CHAT_SPACES_PATH) {
    if (method === "GET") {
      none(query, "스페이스 목록");
      // 스페이스가 없는 저장소(SQLite)는 빈 목록으로 답해, 화면이 미분류만 보이게 한다.
      if (!service.spaces) return { status: 200, body: { schemaVersion: 1, revision: 0, items: [], supported: false } };
      // 작업 디렉토리를 쓸 수 있는지는 저장소의 개정 번호와 상관없이 달라진다. 그래서 「그대로」라고 답하지 않고 매번 살핀 값을 준다.
      return { status: 200, body: await service.spaces() };
    }
    only(method, "POST", "새 스페이스");
    none(query, "새 스페이스");
    if (!service.createSpace) throw noSpaces();
    return { status: 201, body: await service.createSpace(parseChatSpaceInput(body)) };
  }

  const space = SPACE.exec(pathname);
  if (space) {
    const spaceId = decodeURIComponent(space[1]!);
    none(query, "스페이스");
    if (space[2] === "targets") {
      only(method, "GET", "스페이스의 봇 목록");
      if (!service.spaceTargets) throw noSpaces();
      return { status: 200, body: await service.spaceTargets(spaceId) };
    }
    if (space[2] === "image") {
      only(method, "GET", "스페이스 이미지");
      if (!service.spaceImage) throw noSpaces();
      return { status: 200, body: await service.spaceImage(spaceId) };
    }
    only(method, "POST", "스페이스 고치기");
    if (space[2] === "delete") { if (!service.removeSpace) throw noSpaces(); return { status: 200, body: await service.removeSpace(spaceId) }; }
    if (!service.updateSpace) throw noSpaces();
    return { status: 200, body: await service.updateSpace(spaceId, parseChatSpacePatch(body)) };
  }

  if (pathname === CHAT_ROOMS_PATH) {
    if (method === "GET") {
      none(query, "대화방 목록");
      // 대화방이 없는 저장소(SQLite)는 빈 목록으로 답해, 화면이 까닭을 보이게 한다.
      if (!service.rooms) return { status: 200, body: { schemaVersion: 1, revision: 0, items: [], supported: false } };
      return { status: 200, body: await service.rooms() };
    }
    only(method, "POST", "새 대화방");
    none(query, "새 대화방");
    if (!service.createRoom) throw noRooms();
    return { status: 201, body: await service.createRoom(parseChatRoomInput(body)) };
  }

  if (pathname === CHAT_ROOM_LINKS_PATH) {
    only(method, "GET", "주제의 연결");
    if (!service.roomLinks) return { status: 200, body: { schemaVersion: 1, revision: 0, items: [], supported: false } };
    return tagged(await service.roomLinks(Object.keys(query).length ? parseChatRoomUnlink(query) : null), ifNoneMatch);
  }
  const link = ROOM_LINK.exec(pathname);
  if (link) {
    only(method, "POST", "주제의 연결");
    none(query, "주제의 연결");
    if (!service.addRoomLink || !service.removeRoomLink) throw noRooms();
    const roomId = decodeURIComponent(link[1]!), agendaId = decodeURIComponent(link[2]!);
    return { status: 200, body: link[3] ? await service.removeRoomLink(roomId, agendaId, parseChatRoomUnlink(body)) : await service.addRoomLink(roomId, agendaId, parseChatRoomLinkInput(body)) };
  }
  const rule = ROOM_RULE.exec(pathname);
  if (rule) {
    only(method, "POST", "공통 지침·결정사항");
    if (!service.addRule || !service.updateRule || !service.removeRule) throw noRooms();
    const roomId = decodeURIComponent(rule[1]!);
    if (!rule[2]) return { status: 201, body: await service.addRule(roomId, parseChatRoomRuleInput(body)) };
    const ruleId = decodeURIComponent(rule[2]);
    return { status: 200, body: rule[3] ? await service.removeRule(roomId, ruleId, parseChatRoomRuleDrop(body)) : await service.updateRule(roomId, ruleId, parseChatRoomRulePatch(body)) };
  }
  const room = ROOM.exec(pathname);
  if (room) {
    const roomId = decodeURIComponent(room[1]!), action = room[2];
    none(query, "대화방");
    if (roomId === "self" && !action) {
      only(method, "POST", "relay room");
      if (!service.roomSelf) throw noRooms();
      return { status: 200, body: await service.roomSelf(parseChatRoomSelf(body)) };
    }
    if (!action && method === "GET") { if (!service.room) throw noRooms(); return tagged(await service.room(roomId), ifNoneMatch); }
    only(method, "POST", "대화방 고치기");
    if (room[3]) { if (!service.closeAgenda) throw noRooms(); return { status: 200, body: await service.closeAgenda(roomId, decodeURIComponent(room[3]), parseChatRoomAgendaClose(body)) }; }
    if (action === "agendas") { if (!service.openAgenda) throw noRooms(); return { status: 201, body: await service.openAgenda(roomId, parseChatRoomAgendaOpen(body)) }; }
    if (action === "messages") { if (!service.roomSay) throw noRooms(); return { status: 201, body: await service.roomSay(roomId, parseChatRoomSay(body)) }; }
    if (action === "delete") { if (!service.removeRoom) throw noRooms(); return { status: 200, body: await service.removeRoom(roomId) }; }
    if (!service.updateRoom) throw noRooms();
    return { status: 200, body: await service.updateRoom(roomId, parseChatRoomPatch(body)) };
  }

  const match = THREAD.exec(pathname);
  if (!match) return undefined;
  const id = decodeURIComponent(match[1]!);
  const action = match[2];
  if (!action) {
    only(method, "GET", "채팅 조회");
    return tagged(await service.detail(id, flag(query, "sync", "채팅 조회")), ifNoneMatch);
  }
  if (action === "targets") {
    only(method, "GET", "에이전트 목록");
    none(query, "에이전트 목록");
    if (!service.targets) throw unsupported();
    return { status: 200, body: await service.targets(id) };
  }
  only(method, "POST", "채팅 고치기");
  none(query, "채팅 고치기");
  switch (action) {
    case "messages": {
      if (isChatSteer(body)) {
        const input = parseChatSteer(body);
        if (input.intent === "queue" && !service.steer) throw unsupported();
        return { status: 201, body: await (service.steer ? service.steer(id, input) : service.send(id, { text: input.text, attachments: input.attachments })) };
      }
      const { requestId, rest } = parseChatRequestId(body);
      return { status: 201, body: await service.send(id, parseChatSend(rest), requestId) };
    }
    case "answer": { const { ref, rest } = runRef(body); return { status: 200, body: await service.answer(id, parseChatAnswer(rest), ref) }; }
    case "retry": return { status: 200, body: await service.retry(id) };
    case "stop": return { status: 200, body: await service.stop(id, runRef(body).ref) };
    case "rename": return { status: 200, body: await service.rename(id, parseChatRename(body).title) };
    case "model": return { status: 200, body: await service.model(id, parseChatModel(body).model) };
    case "effort": return { status: 200, body: await service.effort(id, parseChatEffort(body).effort) };
    case "delete": return { status: 200, body: await service.remove(id) };
    case "open": return { status: 200, body: await service.open(id) };
    case "preview": if (!service.preview) throw unsupported(); return { status: 200, body: await service.preview(id, parseChatPreview(body)) };
    case "turns": if (!service.turn) throw unsupported(); return { status: 201, body: await service.turn(id, parseChatTurn(body)) };
    case "pin": if (!service.pin) throw unsupported(); return { status: 200, body: await service.pin(id, parseChatPin(body)) };
    case "resolve": if (!service.resolve) throw unsupported(); return { status: 200, body: await service.resolve(id, parseChatResolve(body)) };
    case "space": if (!service.move) throw noSpaces(); return { status: 200, body: await service.move(id, parseChatSpaceMove(body)) };
  }
  return undefined;
}
