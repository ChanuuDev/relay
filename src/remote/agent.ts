import { PC_FEATURES_HEADER, pcChatRequest, pcGitRequest, type PcFeature } from "@relay/core";
import { NATIVE_BOTS_PATH, serveNativeBots, type NativeBotApiContext } from "../bots/native/api";
import { serveChat, type ChatApiService } from "../chat/chat-api";
import type { Config } from "../config";
import { errorBody, RelayError } from "../errors";
import { isStaging } from "../environment";
import { trialAllows } from "../staging";
import { gitResponse, serveGit, type GitService } from "../vcs/api";
import { guardRemote } from "./guard";
import { deleteItems, fileResponse, listDirectory, searchDirectory, makeFile, makeFolder, pasteItems, places, renameItem, saveFile, statPath, systemRemover, type Remover } from "../files/files.service";

/*
 * 이 PC의 파일·Git 저장소·채팅을 원격 서버를 거쳐 브라우저 모드 화면(휴대폰·다른 PC)에서 쓰게 한다(서버 쪽은 server/src/pcs). 원격 모드의 `relay web`이
 * 켜져 있는 동안 몇 개의 일꾼이 `GET /api/v1/agent/next`로 맡길 요청을 기다리고, 받은 요청을 로컬 API와 같은 함수로 처리해
 * 응답을 `POST /api/v1/agent/reply/:id`의 본문으로 흘려보낸다. PC가 먼저 바깥으로 연결하므로 공유기·방화벽에 구멍을 낼 필요가 없다.
 * 기본 앱으로 열기·시스템 클립보드와 외부 봇 앱 열기는 이 PC 앞의 사람에게만 뜻이 있으므로 받지 않는다.
 * config.json의 remote.shareFiles를 false로 두면 파일도 저장소도 채팅도 나누지 않고, remote.shareChat으로 채팅만 따로 켜고 끈다.
 * 파일을 고칠 수 있는 상대에게 저장소만 막는 것은 보호가 되지 않으므로 Git을 따로 끄는 설정은 두지 않는다.
 */

export interface AgentJob { id: string; method: "GET" | "POST"; path: string; query: string; headers: Record<string, string>; body: string | null }
/** 요청을 처리할 이 PC의 기능. 없는 것은 나누지 않는다. */
export interface AgentServices { files?: boolean; remove?: Remover; chat?: ChatApiService; nativeBots?: NativeBotApiContext; git?: GitService }
/** PC가 서버에 돌려주는 응답 헤더. 서버도 같은 목록만 브라우저에 넘긴다. */
const REPLY_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "content-disposition", "x-file-modified", "cache-control", "content-security-policy"];
/** 봇 목록처럼 수십 초 걸리는 요청이 있어도 파일과 다른 채팅이 기다리지 않을 만큼 둔다. */
const WORKERS = 6;
/** 일꾼을 붙잡지 않고 따로 돌릴 저장소 요청의 수. 큰 저장소를 읽는 요청은 수십 초 걸릴 수 있다. */
const BESIDE = 6;
const WAIT_SECONDS = 25;
const FILES = "/api/v1/files";
const GIT = "/api/v1/git/";
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

const failure = (error: unknown) => {
  const relay = error instanceof RelayError ? error : new RelayError("INTERNAL_ERROR", "PC에서 요청을 처리하지 못했습니다.", 5, 500);
  return Response.json(errorBody(relay), { status: relay.httpStatus });
};
const parsed = (body: string | null) => {
  try { return JSON.parse(body ?? "null") as unknown; } catch { throw new RelayError("INVALID_ARGUMENT", "JSON 본문을 읽을 수 없습니다."); }
};

/** 파일 요청. 로컬 서버(src/web/server.ts)의 파일 경로와 같은 검사를 거친다. */
async function fileJob(job: AgentJob, url: URL, remove: Remover): Promise<Response> {
  const onlyPath = () => {
    for (const key of url.searchParams.keys()) if (key !== "path") throw new RelayError("INVALID_ARGUMENT", `허용하지 않는 query key: ${key}`);
    if (url.searchParams.getAll("path").length !== 1) throw new RelayError("INVALID_ARGUMENT", "path를 한 번 주세요.");
    return url.searchParams.get("path");
  };
  const headers = HEADERS;
  const route = `${job.method} ${url.pathname}`;
  if (route === "GET /api/v1/files/places") {
    if (url.search) throw new RelayError("INVALID_ARGUMENT", "places는 query를 받지 않습니다.");
    return Response.json(places(), { headers });
  }
  if (route === "GET /api/v1/files") return Response.json(url.searchParams.has("q") ? await searchDirectory(url.searchParams) : listDirectory(onlyPath()), { headers });
  if (route === "GET /api/v1/files/stat") return Response.json(statPath(onlyPath()), { headers });
  if (route === "GET /api/v1/files/content") return fileResponse(new Request(url, { headers: job.headers.range ? { range: job.headers.range } : {} }), url, headers);
  if (job.method === "POST" && url.search) throw new RelayError("INVALID_ARGUMENT", "파일 정리 요청은 query를 받지 않습니다.");
  if (route === "POST /api/v1/files/save") return Response.json(saveFile(parsed(job.body)), { headers });
  if (route === "POST /api/v1/files/mkdir") return Response.json(makeFolder(parsed(job.body)), { headers });
  if (route === "POST /api/v1/files/mkfile") return Response.json(makeFile(parsed(job.body)), { headers });
  if (route === "POST /api/v1/files/rename") return Response.json(renameItem(parsed(job.body)), { headers });
  if (route === "POST /api/v1/files/paste") return Response.json(pasteItems(parsed(job.body)), { headers });
  if (route === "POST /api/v1/files/delete") return Response.json(deleteItems(parsed(job.body), remove), { headers });
  throw new RelayError("NOT_FOUND", "PC에서 받지 않는 요청입니다.", 3, 404);
}

/** 겹치지 않은 query와 POST의 본문 */
function inputOf(job: AgentJob, url: URL): { query: Record<string, string>; body: unknown } {
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(query, key)) throw new RelayError("INVALID_ARGUMENT", `중복된 query key: ${key}`);
    query[key] = value;
  }
  return { query, body: job.method === "POST" ? parsed(job.body) : undefined };
}

/** 저장소 요청. 로컬 서버와 같은 API로 처리한다. */
async function gitJob(job: AgentJob, url: URL, git: GitService): Promise<Response> {
  const { query, body } = inputOf(job, url), result = await serveGit(git, job.method, url.pathname, query, body, job.headers["if-none-match"] ?? null, "relay");
  if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
  return gitResponse(result, HEADERS);
}

/** 채팅과 내장 봇 요청. 로컬 서버와 같은 API로 처리한다. 넘겨받는 경로는 서버와 이 PC가 각자 확인한다. */
async function chatJob(job: AgentJob, url: URL, chat: ChatApiService, nativeBots?: NativeBotApiContext): Promise<Response> {
  const { query, body } = inputOf(job, url);
  if (url.pathname.startsWith(NATIVE_BOTS_PATH)) {
    const result = nativeBots && await serveNativeBots(nativeBots, job.method, url.pathname, query, body);
    if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
    return Response.json(result.body, { status: result.status, headers: HEADERS });
  }
  const result = await serveChat(chat, job.method, url.pathname, query, body, job.headers["if-none-match"] ?? null);
  if (!result) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
  const headers: Record<string, string> = { ...HEADERS, ...(result.etag ? { ETag: result.etag } : {}) };
  if ("file" in result) {
    return new Response(Bun.file(result.file.path), { headers: { ...headers, "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": result.file.type,
      "Content-Length": String(result.file.size), "Content-Security-Policy": "default-src 'none'; sandbox", ...(result.file.image ? {} : { "Content-Disposition": "attachment" }) } });
  }
  if (result.status === 304) return new Response(null, { status: 304, headers });
  return Response.json(result.body, { status: result.status, headers });
}

/** 서버가 건넨 요청 하나를 이 PC의 API로 처리한다. */
export async function executeJob(job: AgentJob, { files = true, remove = systemRemover, chat, nativeBots, git }: AgentServices = {}): Promise<Response> {
  try {
    const url = new URL(`http://pc${job.path}${job.query ? `?${job.query}` : ""}`);
    if (url.pathname === FILES || url.pathname.startsWith(`${FILES}/`)) {
      if (!files) throw new RelayError("FORBIDDEN", "이 PC는 파일을 나누지 않습니다.", 2, 403);
      return await fileJob(job, url, remove);
    }
    if (pcChatRequest(job.method, url.pathname)) {
      if (!chat) throw new RelayError("PC_NO_CHAT", "이 PC는 채팅을 나누지 않습니다.", 7, 503);
      return await chatJob(job, url, chat, nativeBots);
    }
    if (pcGitRequest(job.method, url.pathname)) {
      if (!git) throw new RelayError("PC_NO_FILES", "이 PC는 파일을 나누지 않아 저장소를 볼 수 없습니다.", 7, 503);
      return await gitJob(job, url, git);
    }
    throw new RelayError("NOT_FOUND", "PC에서 받지 않는 요청입니다.", 3, 404);
  } catch (error) { return failure(error); }
}

/** 모양만 본다. 이 PC가 모르는 경로(더 새로운 서버)는 executeJob이 404로 답해, 브라우저가 오래 기다리지 않는다. */
const validJob = (value: unknown): value is AgentJob => {
  const job = value as Partial<AgentJob> | null;
  return Boolean(job && typeof job.id === "string" && (job.method === "GET" || job.method === "POST") && typeof job.path === "string" && job.path.startsWith("/api/v1/")
    && typeof job.query === "string" && job.headers && typeof job.headers === "object" && (job.body === null || typeof job.body === "string"));
};

/** 원격 서버를 거쳐 나눌 것. 저장소는 늘 파일과 같고, 채팅은 따로 정하지 않았으면 파일과 같다(파일을 나누지 않기로 한 PC의 봇을 저절로 열지 않는다). */
export function sharedFeatures(config: Config): PcFeature[] {
  const { remote } = config;
  // 이 PC의 데이터 서비스에 저장하는 설정이면 중계할 중앙 서버가 없다.
  if (config.mode !== "remote" || !remote?.deviceId || remote.local) return [];
  // 시험 환경은 스위치를 켜고 설정에 분명히 적은 것만 나눈다. 빠뜨린 설정이 켜짐으로 읽히지 않는다.
  const given = (files: boolean, chat: boolean): PcFeature[] => [...(files ? ["files", "git"] as const : []), ...(chat ? ["chat"] as const : [])];
  if (isStaging()) return trialAllows("share") ? given(remote.shareFiles === true, remote.shareChat === true) : [];
  const files = remote.shareFiles !== false;
  return given(files, remote.shareChat ?? files);
}

/** 원격 모드의 `relay web`이 켤 때 부른다. 돌려준 stop()으로 일꾼을 멈춘다. */
export function startAgent(config: Config, { workers = WORKERS, send = fetch, chat, nativeBots, git }: { workers?: number; send?: typeof fetch } & Pick<AgentServices, "chat" | "nativeBots" | "git"> = {}) {
  const { remote } = config;
  const features = sharedFeatures(config).filter((feature) => feature === "chat" ? chat : feature === "git" ? git : true);
  if (!remote?.deviceId || !features.length) return { stop() {} };
  const services: AgentServices = { files: features.includes("files"), ...(features.includes("git") ? { git } : {}), ...(features.includes("chat") ? { chat, nativeBots } : {}) };
  const auth = { Authorization: `Bearer ${remote.token}`, "X-Relay-Device": remote.deviceId };
  const controllers = new Set<AbortController>();
  let stopped = false, beside = 0;
  const pause = (ms: number) => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

  async function reply(job: AgentJob, response: Response, signal: AbortSignal) {
    const passed: Record<string, string> = {};
    response.headers.forEach((value, name) => { if (REPLY_HEADERS.includes(name)) passed[name] = value; });
    await send(`${remote!.url}/api/v1/agent/reply/${encodeURIComponent(job.id)}`, {
      method: "POST", signal, body: response.body ?? "",
      headers: { ...auth, "Content-Type": "application/octet-stream", "X-Relay-Status": String(response.status), "X-Relay-Headers": Buffer.from(JSON.stringify(passed)).toString("base64url") },
    });
  }

  async function worker() {
    let backoff = 1000;
    while (!stopped) {
      const controller = new AbortController();
      controllers.add(controller);
      try {
        await guardRemote(remote!.url, controller.signal);
        const response = await send(`${remote!.url}/api/v1/agent/next?wait=${WAIT_SECONDS}`, { headers: { ...auth, [PC_FEATURES_HEADER]: features.join(",") },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout((WAIT_SECONDS + 15) * 1000)]) });
        if (response.status === 204) { backoff = 1000; continue; }
        // 토큰이 막혔거나 PC 중계를 모르는 옛 서버면 오래 쉬었다가 다시 본다.
        if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
        const data = await response.json() as { job?: unknown };
        if (!validJob(data.job)) throw new Error("잘못된 요청");
        backoff = 1000;
        const { job } = data, answer = async (signal: AbortSignal) => reply(job, await executeJob(job, services), signal);
        // 저장소 요청이 몰려도 파일과 채팅의 요청을 받을 일꾼이 남는다.
        if (!job.path.startsWith(GIT) || beside >= BESIDE) { await answer(controller.signal); continue; }
        const own = new AbortController();
        beside += 1; controllers.add(own);
        void answer(own.signal).catch(() => { /* 답하지 못하면 서버가 시간이 다 됐다고 알린다 */ }).finally(() => { beside -= 1; controllers.delete(own); });
      } catch {
        if (stopped) break;
        await pause(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      } finally { controllers.delete(controller); }
    }
  }

  for (let index = 0; index < workers; index += 1) void worker();
  return { stop() { stopped = true; for (const controller of controllers) controller.abort(); } };
}
