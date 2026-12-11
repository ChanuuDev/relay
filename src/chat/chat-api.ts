import { CHAT_UPLOAD_ID_LENGTH, parseChatAnswer, parseChatEffort, parseChatModel, parseChatRename, parseChatSend, parseChatStart, parseChatUpload } from "@relay/core";
import { RelayError } from "../errors";
import type { ChatService } from "./chat.service";

export const CHATS_PATH = "/api/v1/chats";
export const CHAT_BOTS_PATH = "/api/v1/chats/bots";
export const CHAT_UPLOADS_PATH = "/api/v1/chats/uploads";

/** Relay Chat API의 경로. 채팅은 봇이 있는 이 PC에서 처리하므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
export const CHAT_API = new RegExp(`^/api/v1/chats(?:/(?:bots|uploads(?:/[0-9a-f]{${CHAT_UPLOAD_ID_LENGTH}})?|[^/]+(?:/(?:messages|answer|retry|stop|rename|model|effort|delete|open))?))?$`);

const UPLOAD = new RegExp(`^/api/v1/chats/uploads/([0-9a-f]{${CHAT_UPLOAD_ID_LENGTH}})$`);
const THREAD = /^\/api\/v1\/chats\/([^/]+)(?:\/(messages|answer|retry|stop|rename|model|effort|delete|open))?$/;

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
  service: ChatService,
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
    if (method === "GET") return tagged(await service.list(flag(query, "sync", "채팅 목록")), ifNoneMatch);
    none(query, "새 채팅");
    return { status: 201, body: await service.start(parseChatStart(body)) };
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

  const match = THREAD.exec(pathname);
  if (!match) return undefined;
  const id = decodeURIComponent(match[1]!);
  const action = match[2];
  if (!action) {
    only(method, "GET", "채팅 조회");
    return tagged(await service.detail(id, flag(query, "sync", "채팅 조회")), ifNoneMatch);
  }
  only(method, "POST", "채팅 고치기");
  none(query, "채팅 고치기");
  switch (action) {
    case "messages": return { status: 201, body: await service.send(id, parseChatSend(body)) };
    case "answer": return { status: 200, body: await service.answer(id, parseChatAnswer(body)) };
    case "retry": return { status: 200, body: service.retry(id) };
    case "stop": return { status: 200, body: await service.stop(id) };
    case "rename": return { status: 200, body: service.rename(id, parseChatRename(body).title) };
    case "model": return { status: 200, body: service.model(id, parseChatModel(body).model) };
    case "effort": return { status: 200, body: service.effort(id, parseChatEffort(body).effort) };
    case "delete": return { status: 200, body: service.remove(id) };
    case "open": return { status: 200, body: await service.open(id) };
  }
  return undefined;
}
