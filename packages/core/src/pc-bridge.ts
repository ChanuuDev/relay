/*
 * 원격 서버를 사이에 두고 PC에 건네는 채팅 요청의 경로. 브라우저(휴대폰·다른 PC)는 봇이 있는 PC에 직접 닿을 수 없으므로
 * 원격 서버가 `/api/v1/pcs/<PC>/chats…`를 그 PC의 `/api/v1/chats…`로 건넨다. 원격 서버(server/src/pcs)와 PC(src/remote/agent.ts)가
 * 이 목록을 각자 확인한다. 봇 설정(권한·MCP·폴더·성격)을 바꾸는 요청과 PC 화면에서 봇 앱을 여는 요청은 넘기지 않는다.
 */

const CHATS = /^\/api\/v1\/chats(?:\/(?:bots|uploads(?:\/[0-9a-f]{32})?|[A-Za-z0-9_-]{1,120}(?:\/(?:messages|answer|retry|stop|rename|model|effort|delete))?))?$/;
/** 에이전트 전환의 요청. 읽기와 쓰기를 섞지 않도록 메서드를 하나씩만 받는다. */
const ROUTES = /^\/api\/v1\/chats\/[A-Za-z0-9_-]{1,120}\/(targets|preview|turns|pin|resolve)$/;
const BOTS = /^\/api\/v1\/bots\/native(?:\/(?:engines|usage|bot_[a-f0-9]{12}\/(?:commands|files)))?$/;

/** PC에 건네도 되는 채팅 요청인지. 채팅은 읽고 쓰고, 봇은 목록·모델·사용량과 `/`·`@`에 쓸 스킬·파일 이름을 읽기만 한다. */
export function pcChatRequest(method: string, pathname: string): boolean {
  const route = ROUTES.exec(pathname);
  if (route) return method === (route[1] === "targets" ? "GET" : "POST");
  if (CHATS.test(pathname)) return method === "GET" || method === "POST";
  return method === "GET" && BOTS.test(pathname);
}

/** PC가 나눈다고 알리는 것(`X-Relay-Features`). 알리지 않는 옛 PC는 파일만 나눈다. */
export type PcFeature = "files" | "chat";
export const PC_FEATURES_HEADER = "X-Relay-Features";

export function parsePcFeatures(value: string | undefined): PcFeature[] {
  if (value === undefined) return ["files"];
  return (["files", "chat"] as const).filter((feature) => value.split(",").some((item) => item.trim().toLowerCase() === feature));
}
