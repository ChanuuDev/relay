import { pcChatRequest, pcGitRequest } from "@relay/core";
import { barePath, barePaths, paths, PEER_MIXED, peerOf, peerPaths, REMOTE_PREFIX, remotePath, requestPaths } from "../../remote/paths";

/* 브라우저 모드(원격 Relay를 브라우저로 직접 여는 화면)의 API 변환. 화면은 로컬 relay.exe가 내려줄 때와 같은 같은 출처 `/api/v1/*`를 부르고,
   이 모듈이 그 요청을 로그인한 원격 서버로 보낸다. relay.exe 원격 모드의 중계(src/remote/web.ts)와 같은 규칙을 따른다:
   파일 경로는 화면에서 `remote:/…`로 보이고 서버에는 `/…`로 가며, Windows 연동은 막는다. 페이지와 서비스 워커가 함께 쓰므로 DOM에 기대지 않는다. */

/** 로그인한 원격 Relay. url은 출처(`https://host`)만 담는다. pc는 파일과 채팅을 쓸 PC(기기 id)로, 없으면 지금 연결된 PC 가운데 고른다.
 *  chatPc는 이 화면이 지금 채팅하고 있는 PC다(저장하지 않는다). PC가 여럿 켜져 있어도 도중에 다른 PC로 넘어가지 않게 한다. */
export interface Credentials { url: string; token: string; user?: string; tokenName?: string; pc?: string; chatPc?: string }

export interface ForwardOptions {
  /** 실제로 보내는 fetch. 페이지는 감싸기 전 원래 fetch, 서비스 워커는 자기 fetch를 준다. */
  send: (url: string, init: RequestInit) => Promise<Response>;
  /** 화면 빌드. health가 이 값을 build로 돌려, 화면이 원격 서버 빌드와 비교해 되풀이해 새로 고치지 않는다. */
  build: string;
  /** 그 서버의 health가 이 화면의 환경과 어긋나는 까닭(lib/environment.ts). 어긋나면 onConflict로 알려 로그아웃한다. */
  conflict?: (health: unknown) => string | null;
  onConflict?: (reason: string) => void;
  /** 토큰이 거절됐을 때(401). 화면은 로그인으로 돌아간다. */
  onUnauthorized?: () => void;
  /** 채팅할 PC를 정했을 때. 화면은 다음 요청도(서비스 워커의 그림 요청까지) 같은 PC로 보낸다. */
  onChatPc?: (id: string) => void;
  signal?: AbortSignal | null;
  keepalive?: boolean;
  cache?: RequestCache;
}

/** 파일 내용(HTML·SVG 같은 활성 콘텐츠 포함)을 문서로 열어도 이 화면의 출처에서 아무것도 실행하지 않게 한다. 로컬 중계와 같은 격리다. */
export const FILE_CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox";
export const IMAGE_CSP = "default-src 'none'; sandbox";
const REQUEST_HEADERS = ["content-type", "range", "if-none-match"];
const RESPONSE_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "content-disposition", "x-file-modified", "retry-after", "cache-control"];
/** 본문 없이 보내야 하는 상태 코드 */
const NULL_BODY = new Set([101, 204, 205, 304]);

export const errorResponse = (status: number, code: string, message: string) =>
  Response.json({ schemaVersion: 1, error: { code, message } }, { status, headers: { "Cache-Control": "no-store" } });

/** 같은 출처의 API 요청인지. 그 밖의 요청(화면 자산, 다른 사이트)은 그대로 보낸다. */
export const isApi = (url: URL, origin: string) => url.origin === origin && url.pathname.startsWith("/api/");

/** 브라우저 모드의 health. 로컬 서버 health와 같은 모양으로, 원격 서버에 닿는지와 지연을 담는다. 토큰은 확인하지 않는다(다른 요청의 401이 알린다). */
async function health(credentials: Credentials, options: ForwardOptions): Promise<Response> {
  const started = Date.now();
  let appVersion = "";
  let remote: Record<string, unknown> = { url: credentials.url, reachable: false, outbox: { pending: 0, failed: 0 } };
  try {
    const response = await options.send(`${credentials.url}/api/v1/health`, { cache: "no-store", credentials: "omit", ...(options.signal ? { signal: options.signal } : {}) });
    const data = response.ok ? await response.json() as { kind?: string; appVersion?: string; apiVersion?: number } : null;
    // 주소는 그대로인데 다른 환경의 서버로 바뀌었으면 더 쓰지 않는다.
    const conflict = data?.kind === "relay-remote" ? options.conflict?.(data) : null;
    if (conflict) options.onConflict?.(conflict);
    else if (data?.kind === "relay-remote") {
      appVersion = data.appVersion ?? "";
      remote = { ...remote, reachable: true, latencyMs: Date.now() - started, apiVersion: data.apiVersion };
    }
  } catch { /* 닿지 못하면 연결 끊김으로 보인다. */ }
  return Response.json({ schemaVersion: 1, status: "ok", mode: "browser", appVersion, build: options.build, dataDirectory: "", databasePath: "", remote },
    { headers: { "Cache-Control": "no-store" } });
}

/** 연결된 PC. 원격 서버의 `/api/v1/pcs`가 그 사용자의 기기와 지금 연결돼 있는지 알려 준다(server/src/pcs). */
export interface PcInfo { id: string; name: string; platform: string | null; lastSeenAt: string | null; online: boolean; /** 채팅을 나누는 PC인지 */ chat?: boolean; /** 저장소를 나누는 PC인지 */ git?: boolean }
/** 고른 PC를 잠깐 기억한다. 페이지와 서비스 워커가 각자 기억한다. 못 찾았거나 꺼져 있으면 PC가 곧 붙을 수 있으므로 짧게만 기억한다. */
const pcCache = new Map<string, { until: number; pc: PcInfo | null }>();
const PC_CACHE_MS = 15_000;
const PC_MISS_MS = 2_000;

function authorized(credentials: Credentials, headers?: Headers) {
  const outgoing = new Headers();
  for (const name of REQUEST_HEADERS) { const value = headers?.get(name); if (value) outgoing.set(name, value); }
  outgoing.set("Authorization", `Bearer ${credentials.token}`);
  return outgoing;
}

/** 이 사용자의 기기 목록. 연결된 것을 먼저, 최근에 본 것을 앞에 둔다. */
export async function listPcs(credentials: Credentials, send: ForwardOptions["send"], signal?: AbortSignal | null): Promise<PcInfo[]> {
  const response = await send(`${credentials.url}/api/v1/pcs`, { headers: authorized(credentials), credentials: "omit", cache: "no-store", ...(signal ? { signal } : {}) });
  if (!response.ok) return [];
  const data = await response.json() as { items?: PcInfo[] };
  return (data.items ?? []).slice().sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
}

/** 파일이나 채팅을 쓸 PC: 로그인 정보에 고른 PC가 있으면 그것, 없으면 채팅하던 PC, 그것도 없으면 지금 연결된 PC 중 가장 최근 것.
 *  고른 PC가 꺼져 있어도 그 PC로 보내 서버가 꺼져 있다고 알리게 한다. */
async function choosePc(credentials: Credentials, options: ForwardOptions, need: "files" | "chat" | "git", only: string | null = null): Promise<PcInfo | null> {
  const key = [credentials.url, credentials.token, credentials.pc ?? "", credentials.chatPc ?? "", need, only ?? ""].join("\n");
  const cached = pcCache.get(key);
  if (cached && Date.now() < cached.until) return cached.pc;
  const items = await listPcs(credentials, options.send, options.signal);
  const usable = (item: PcInfo) => item.online && (need === "files" || (need === "git" ? item.git === true : item.chat !== false));
  const mine = items.find((item) => item.id === credentials.chatPc);
  const found = (only ? items.find((item) => item.id === only) : credentials.pc ? items.find((item) => item.id === credentials.pc)
    : mine && usable(mine) ? mine : items.find(usable) ?? (need === "chat" ? mine : undefined) ?? items.find((item) => item.online)) ?? null;
  const good = found !== null && usable(found);
  pcCache.set(key, { until: Date.now() + (good ? PC_CACHE_MS : PC_MISS_MS), pc: found });
  if (good && need === "chat") options.onChatPc?.(found.id);
  return found;
}

/** 파일 요청이 어느 쪽 것인지: `remote:/`는 원격 서버, 그 밖의 경로는 연결된 PC. 둘이 섞이면 mixed. */
function sourceOf(query: string | null, body: unknown): "remote" | "pc" | "mixed" {
  const found = new Set(requestPaths(query, body).map((path) => remotePath(path) ? "remote" : "pc"));
  return found.size > 1 ? "mixed" : found.has("pc") ? "pc" : "remote";
}

/** 서버로 보내고 응답을 화면에 맞게 다듬는다. encode는 JSON 속 경로를 화면 표기로 바꾼다. */
function relay(credentials: Credentials, route: string, search: URLSearchParams, verb: string, headers: Headers, payload: BodyInit | null | undefined,
  options: ForwardOptions, shape: { encode?: (data: unknown) => unknown; csp?: string }): Promise<Response> {
  const query = search.toString();
  const sent = options.send(`${credentials.url}${route}${query ? `?${query}` : ""}`, {
    method: verb, headers: authorized(credentials, headers), credentials: "omit", redirect: "follow",
    ...(verb === "GET" || verb === "HEAD" ? {} : { body: payload ?? null }),
    ...(options.signal ? { signal: options.signal } : {}), ...(options.keepalive ? { keepalive: true } : {}), ...(options.cache ? { cache: options.cache } : {}),
  });
  return sent.then(async (response) => {
    if (response.status === 401) options.onUnauthorized?.();
    const passed = new Headers({ "Cache-Control": "no-store" });
    for (const name of RESPONSE_HEADERS) { const value = response.headers.get(name); if (value) passed.set(name, value); }
    if (shape.encode && response.headers.get("content-type")?.includes("application/json")) {
      passed.delete("content-length");
      return new Response(JSON.stringify(shape.encode(await response.json())), { status: response.status, statusText: response.statusText, headers: passed });
    }
    if (shape.csp) passed.set("Content-Security-Policy", shape.csp);
    return new Response(NULL_BODY.has(response.status) ? null : response.body, { status: response.status, statusText: response.statusText, headers: passed });
  });
}

/** 파일 탐색기 첫 화면: 연결된 PC의 드라이브·즐겨찾기에 원격 서버 드라이브를 더한다. PC가 없으면 원격 서버만 보인다. */
async function places(credentials: Credentials, options: ForwardOptions): Promise<Response> {
  const read = async (url: string) => {
    try {
      const response = await options.send(url, { headers: authorized(credentials), credentials: "omit", cache: "no-store", ...(options.signal ? { signal: options.signal } : {}) });
      if (response.status === 401) options.onUnauthorized?.();
      return response.ok ? await response.json() as Record<string, unknown> & { drives?: Record<string, unknown>[] } : null;
    } catch { return null; }
  };
  const pc = await choosePc(credentials, options, "files").catch(() => null);
  const [server, local] = await Promise.all([read(`${credentials.url}/api/v1/files/places`), pc?.online ? read(`${credentials.url}/api/v1/pcs/${encodeURIComponent(pc.id)}/files/places`) : null]);
  const headers = { "Cache-Control": "no-store" };
  const remoteDrive = server ? { path: `${REMOTE_PREFIX}/`, label: "원격 서버", type: "network", total: server.drives?.[0]?.total ?? null, free: server.drives?.[0]?.free ?? null } : null;
  if (local) return Response.json({ ...local, drives: [...(local.drives ?? []), ...(remoteDrive ? [remoteDrive] : [])], pc: { id: pc!.id, name: pc!.name } }, { headers });
  if (server) return Response.json(paths(server, true), { headers });
  return errorResponse(503, "FILES_UNAVAILABLE", pc ? "PC가 연결돼 있지 않고 원격 서버 파일도 꺼져 있습니다." : "볼 수 있는 파일이 없습니다. PC에서 Relay를 원격 모드로 켜 두세요.");
}

/** 파일 API: 원격 서버 경로는 서버 파일 API로, PC 경로는 그 PC로 중계한다(server/src/pcs, src/remote/agent.ts). */
async function files(credentials: Credentials, target: URL, verb: string, headers: Headers, body: BodyInit | null | undefined, options: ForwardOptions): Promise<Response> {
  const pathname = target.pathname;
  if (pathname === "/api/v1/files/places" && verb === "GET") return places(credentials, options);
  const search = new URLSearchParams(target.search);
  let parsed: unknown = null;
  if (verb === "POST" && typeof body === "string") { try { parsed = JSON.parse(body); } catch { /* 서버가 JSON 오류를 알린다. */ } }
  const csp = pathname.endsWith("/content") ? FILE_CSP : undefined;
  const peer = peerOf(search.get("path"), parsed);
  if (peer === "mixed") return errorResponse(403, "FORBIDDEN", PEER_MIXED);
  if (peer) {
    if (search.has("path")) search.set("path", barePath(search.get("path")!));
    return relay(credentials, `/api/v1/pcs/${peer.device}${pathname.slice("/api/v1".length)}`, search, verb, headers, parsed === null ? body : JSON.stringify(barePaths(parsed)), options,
      { encode: (data) => peerPaths(data, peer.device), ...(csp ? { csp } : {}) });
  }
  const source = sourceOf(search.get("path"), parsed);
  if (source === "mixed") return errorResponse(403, "FORBIDDEN", "PC와 원격 서버 사이에서는 바로 복사·이동할 수 없습니다. 내려받은 뒤 원격 서버에 올려 주세요.");
  if (source === "remote") {
    const path = search.get("path");
    if (path !== null && remotePath(path)) search.set("path", path.slice(REMOTE_PREFIX.length));
    const payload = parsed === null ? body : JSON.stringify(paths(parsed, false));
    return relay(credentials, pathname, search, verb, headers, payload, options, { encode: (data) => paths(data, true), ...(csp ? { csp } : {}) });
  }
  const device = verb === "GET" && pathname === "/api/v1/files/content" ? search.get("device") : null;
  if (device) search.delete("device");
  const pc = await choosePc(credentials, options, "files", device);
  if (!pc) return errorResponse(503, "PC_OFFLINE", "연결된 PC가 없습니다. 파일을 볼 PC에서 Relay를 원격 모드로 켜 두세요.");
  return relay(credentials, `/api/v1/pcs/${encodeURIComponent(pc.id)}${pathname.slice("/api/v1".length)}`, search, verb, headers, body, options, csp ? { csp } : {});
}

const within = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** 채팅과 Relay 봇: 봇이 있는 PC로 중계한다(파일과 같은 길). 넘기는 경로는 서버·PC와 같은 규칙(코어의 pcChatRequest)으로 먼저 거른다.
 *  응답에 어느 PC가 답했는지 붙여, 화면이 PC 이름을 보이고 다른 PC로 바뀐 것을 알아채게 한다. */
async function chats(credentials: Credentials, target: URL, verb: string, headers: Headers, body: BodyInit | null | undefined, options: ForwardOptions): Promise<Response> {
  const { pathname } = target;
  if (!pcChatRequest(verb, pathname)) return errorResponse(403, "FORBIDDEN", "외부 봇 앱을 여는 일은 봇이 있는 PC의 Relay에서만 됩니다.");
  // 이미 열어 둔 채팅의 요청은 그 채팅이 있는 PC로만 보낸다. 그사이 다른 PC가 골라졌어도 말이 엉뚱한 PC로 가지 않는다.
  const search = new URLSearchParams(target.search);
  const owner = verb === "GET" && pathname.startsWith("/api/v1/chats/uploads/") ? search.get("device") : null;
  if (owner) search.delete("device");
  const pc = await choosePc(credentials, options, "chat", owner ?? headers.get("x-relay-pc-only"));
  if (!pc) return errorResponse(503, "PC_OFFLINE", credentials.pc ? "고른 PC를 찾을 수 없습니다. 설정에서 다른 PC를 골라 주세요." : "연결된 PC가 없습니다. 봇이 있는 PC에서 Relay를 원격 모드로 켜 두세요.");
  const response = await relay(credentials, `/api/v1/pcs/${encodeURIComponent(pc.id)}${pathname.slice("/api/v1".length)}`, search, verb, headers, body, options,
    pathname.startsWith("/api/v1/chats/uploads/") ? { csp: IMAGE_CSP } : {});
  response.headers.set("X-Relay-Pc", `${encodeURIComponent(pc.id)} ${encodeURIComponent(pc.name)}`);
  return response;
}

/** Git: 저장소가 있는 PC로만 보낸다. 같은 경로가 여러 PC에 있을 수 있으므로 답의 경로에 늘 그 PC를 붙이고, 저장소를 바꾸는 요청은 그렇게 붙은 경로만 받는다. */
async function git(credentials: Credentials, target: URL, verb: string, headers: Headers, body: BodyInit | null | undefined, options: ForwardOptions): Promise<Response> {
  const { pathname } = target;
  if (!pcGitRequest(verb, pathname)) return errorResponse(404, "NOT_FOUND", "요청한 경로가 없습니다.");
  const search = new URLSearchParams(target.search), path = search.get("path");
  let parsed: unknown = null;
  if (verb === "POST" && typeof body === "string") { try { parsed = JSON.parse(body); } catch { /* PC가 JSON 오류를 알린다. */ } }
  const peer = peerOf(path, parsed);
  if (peer === "mixed") return errorResponse(403, "FORBIDDEN", "저장소는 PC마다 따로 물어야 합니다.");
  if (requestPaths(path, parsed).some(remotePath)) return errorResponse(400, "INVALID_ARGUMENT", "서버의 파일은 Git으로 볼 수 없습니다.");
  if (!peer && verb === "POST" && pathname !== "/api/v1/git/repos") return errorResponse(400, "INVALID_ARGUMENT", "어느 PC의 저장소인지 알 수 없습니다. 저장소를 다시 열어 주세요.");
  // 고른 PC가 꺼져 있어도 같은 경로를 가진 다른 PC로 넘기지 않는다. 꺼져 있다는 말은 서버가 한다.
  const device = peer?.device ?? credentials.pc ?? credentials.chatPc ?? (await choosePc(credentials, options, "git"))?.id;
  if (!device) return errorResponse(503, "PC_OFFLINE", "연결된 PC가 없습니다. 저장소가 있는 PC에서 Relay를 원격 모드로 켜 두세요.");
  if (path !== null) search.set("path", barePath(path));
  return relay(credentials, `/api/v1/pcs/${encodeURIComponent(device)}${pathname.slice("/api/v1".length)}`, search, verb, headers, parsed === null ? body : JSON.stringify(barePaths(parsed)), options,
    { encode: (data) => peerPaths(data, device), ...(pathname === "/api/v1/git/blob" ? { csp: IMAGE_CSP } : {}) });
}

/**
 * 화면의 API 요청 하나를 원격 서버로 보낸다. `body`는 POST면 JSON 문자열, PUT(파일 올리기)이면 Blob 같은 바이트다.
 * 파일·채팅 API가 아니면 첫 await 전에 보내므로, 페이지를 닫을 때 keepalive로 보내는 메모 저장도 끊기지 않는다.
 */
export function forward(credentials: Credentials, target: URL, method: string, headers: Headers, body: BodyInit | null | undefined, options: ForwardOptions): Promise<Response> {
  const verb = method.toUpperCase();
  const pathname = target.pathname;
  if (pathname === "/api/v1/health" && verb === "GET") return health(credentials, options);
  if (pathname === "/api/v1/files/open" || pathname === "/api/v1/files/clipboard" || pathname === "/api/v1/files/transfer") {
    return Promise.resolve(errorResponse(403, "FORBIDDEN", "브라우저에서는 기본 앱으로 열기·시스템 클립보드·PC와 서버 사이 옮기기를 쓸 수 없습니다."));
  }
  if (pathname === "/api/v1/files" || pathname.startsWith("/api/v1/files/")) return files(credentials, target, verb, headers, body, options);
  if (within(pathname, "/api/v1/chats") || within(pathname, "/api/v1/bots/native")) return chats(credentials, target, verb, headers, body, options);
  if (within(pathname, "/api/v1/git")) return git(credentials, target, verb, headers, body, options);
  // 원격 서버에 파일 올리기: 화면이 `remote:`를 뗀 경로로 이 주소를 부른다.
  const explicit = pathname === "/api/v1/remote/files" || pathname.startsWith("/api/v1/remote/files/");
  const route = explicit ? pathname.replace("/api/v1/remote/files", "/api/v1/files") : pathname;
  const image = pathname.startsWith("/api/v1/notes/images/");
  return relay(credentials, route, new URLSearchParams(target.search), verb, headers, body, options,
    explicit && pathname.endsWith("/content") ? { csp: FILE_CSP } : image ? { csp: IMAGE_CSP } : {});
}

/** 로그인 칸에 넣은 주소를 출처로 맞춘다. 스킴이 없으면 https로 보고, http는 이 컴퓨터(localhost·127.0.0.1)만 허용한다. */
export function normalizeRelayUrl(input: string): string {
  const text = input.trim();
  if (!text) throw new Error("Relay 주소를 입력하세요.");
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new Error("Relay 주소 형식이 올바르지 않습니다."); }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("Relay 주소는 https://로 시작해야 합니다.");
  if (url.username || url.password) throw new Error("주소에 사용자 정보를 넣지 마세요.");
  return url.origin;
}

/** 원격 서버 토큰 형식(Bearer). 서버의 인증 가드와 같은 규칙이다. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;
