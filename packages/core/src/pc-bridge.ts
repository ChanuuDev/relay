/*
 * 원격 서버를 사이에 두고 PC에 건네는 채팅·봇 요청의 경로. 브라우저(휴대폰·다른 PC)는 봇이 있는 PC에 직접 닿을 수 없으므로
 * 원격 서버가 `/api/v1/pcs/<PC>/chats…`와 `/bots/native…`를 그 PC의 `/api/v1/…`로 건넨다. 원격 서버(server/src/pcs)와
 * PC(src/remote/agent.ts)가 이 목록을 각자 확인한다. PC 화면에서 외부 봇 앱을 여는 요청(`/open`)은 넘기지 않는다.
 */

const CHATS = /^\/api\/v1\/chats(?:\/(?:bots|uploads(?:\/[0-9a-f]{32})?|[A-Za-z0-9_-]{1,120}(?:\/(?:messages|answer|retry|stop|rename|model|effort|delete))?))?$/;
/** 에이전트·봇 전환과 스페이스 이동의 요청. 읽기와 쓰기를 섞지 않도록 메서드를 하나씩만 받는다. */
const ROUTES = /^\/api\/v1\/chats\/[A-Za-z0-9_-]{1,120}\/(targets|preview|turns|pin|resolve|space)$/;
/** 스페이스 하나를 고치거나(POST) 지우고(POST), 그 스페이스에서 고를 봇과 이미지를 읽는다(GET). 목록과 만들기(`/chats/spaces`)는 CHATS가 받는다. */
const SPACES = /^\/api\/v1\/chats\/spaces\/[A-Za-z0-9_-]{1,120}(?:\/(delete|targets|image))?$/;
/**
 * 대화방(Messenger) 하나: 읽기(GET)·고치기(POST), 지우기·말하기·안건 열기와 닫기·안건에 자료 잇기와 풀기·공통 지침과 결정사항(POST). 자료 쪽에서 본 연결(`/chats/rooms/links`)은 읽기만 한다. 목록과 만들기(`/chats/rooms`)는 CHATS가 받는다.
 * 봇이 자기 차례 안에서 쓰는 `/chats/rooms/self`는 그 PC의 CLI만 쓰므로 넘기지 않는다.
 */
const ROOMS = /^\/api\/v1\/chats\/rooms\/([A-Za-z0-9_-]{1,120})(?:\/(delete|messages|agendas(?:\/[A-Za-z0-9_-]{1,120}\/(?:close|links(?:\/remove)?))?|rules(?:\/[A-Za-z0-9_-]{1,120}(?:\/delete)?)?))?$/;
const BOTS_READ = /^\/api\/v1\/bots\/native\/(?:engines|usage|accounts|connectors|bot_[a-f0-9]{12}\/(?:commands|files|memory\/scopes|(?:soul|memory)\/history))$/;
const BOTS_BOTH = /^\/api\/v1\/bots\/native(?:\/(?:skills|access)|\/bot_[a-f0-9]{12}(?:\/(?:profile|soul|memory|skills|connectors|access|schedules(?:\/sch_[a-f0-9]{12})?))?)?$/;
const BOTS_WRITE = /^\/api\/v1\/bots\/native\/(?:inventory|skills\/delete|accounts\/(?:select|snapshot|login(?:\/cancel)?|rename|delete)|connectors\/(?:rename|delete)|rate-limit\/resume|bot_[a-f0-9]{12}\/(?:delete|mcp|(?:soul|memory)\/restore|memory\/(?:delete|copy)|schedules\/sch_[a-f0-9]{12}\/(?:delete|run)))$/;

/** PC에 건네도 되는 채팅·봇 요청인지. 외부 앱을 여는 `/open`을 뺀 채팅과 내장 봇 설정(권한·폴더·MCP·성격·기억·스킬·자료 접근·예약과 그 변경 이력)을 허용한다.
 *  연결 계정은 보기·이름 바꾸기·지우기와 봇에 주기만 넘긴다. OAuth 클라이언트 등록과 계정 연결은 그 PC의 화면에서만 한다. */
export function pcChatRequest(method: string, pathname: string): boolean {
  const room = ROOMS.exec(pathname);
  if (room?.[1] === "links") return method === "GET" && !room[2];
  if (room) return room[1] !== "self" && (method === "POST" || (method === "GET" && !room[2]));
  const space = SPACES.exec(pathname);
  if (space) return method === (space[1] === "targets" || space[1] === "image" ? "GET" : "POST");
  const route = ROUTES.exec(pathname);
  if (route) return method === (route[1] === "targets" ? "GET" : "POST");
  if (CHATS.test(pathname) || BOTS_BOTH.test(pathname)) return method === "GET" || method === "POST";
  if (BOTS_READ.test(pathname)) return method === "GET";
  if (BOTS_WRITE.test(pathname)) return method === "POST";
  return false;
}

/** PC가 나눈다고 알리는 것(`X-Relay-Features`). 알리지 않는 옛 PC는 파일만 나눈다. git은 파일과 함께 켜고 끄므로, 파일은 나누는데 git이 없으면 Git을 모르는 옛 PC다. */
export type PcFeature = "files" | "chat" | "git";
export const PC_FEATURES_HEADER = "X-Relay-Features";

export function parsePcFeatures(value: string | undefined): PcFeature[] {
  if (value === undefined) return ["files"];
  return (["files", "chat", "git"] as const).filter((feature) => value.split(",").some((item) => item.trim().toLowerCase() === feature));
}
