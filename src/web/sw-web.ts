import { errorResponse, forward, isApi, type Credentials } from "./lib/remote-api";

/* 브라우저 모드(원격 서버가 내려준 화면)의 서비스 워커. scripts/build-web.ts가 generated/sw-web.js로 묶는다.
   1) 그림·영상·내려받기처럼 화면의 fetch를 거치지 않는 `/api/` 요청에 토큰을 붙여 로그인한 원격 Relay로 보낸다(규칙은 lib/remote-api.ts).
      토큰은 기억에만 두고, 워커가 다시 깨어나 잊었으면 열린 화면에 물어본다. 저장소에는 쓰지 않는다.
   2) 화면은 빌드별로 통째로 보관하고, 사용자가 고른 빌드(pin)만 연다. 서버에 새 화면이 올라와도 설정에서 업데이트를 누르기 전에는 바뀌지 않는다.
      새 워커가 설치돼도 열린 탭을 바로 넘겨받지 않으며, 넘겨받아도 여는 화면은 pin 그대로다. API 응답은 보관하지 않는다. */

interface Client { id: string; postMessage(message: unknown, transfer?: unknown[]): void }
interface FetchEvent extends Event { request: Request; clientId: string; respondWith(response: Promise<Response> | Response): void; waitUntil(promise: Promise<unknown>): void }
interface ExtendableEvent extends Event { waitUntil(promise: Promise<unknown>): void }
interface WorkerMessage extends MessageEvent { waitUntil(promise: Promise<unknown>): void }
interface PushEvent extends ExtendableEvent { data: { json(): unknown } | null }
interface NotificationEvent extends ExtendableEvent { notification: { close(): void; data?: unknown } }
interface WindowClient extends Client { focus?: () => Promise<unknown> }
interface WorkerScope {
  location: Location;
  registration: { showNotification(title: string, options: Record<string, unknown>): Promise<void> };
  clients: { get(id: string): Promise<Client | undefined>; matchAll(options: { type: "window"; includeUncontrolled?: boolean }): Promise<WindowClient[]>; claim(): Promise<void>; openWindow(url: string): Promise<unknown> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", handler: (event: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", handler: (event: FetchEvent) => void): void;
  addEventListener(type: "message", handler: (event: WorkerMessage) => void): void;
  addEventListener(type: "push", handler: (event: PushEvent) => void): void;
  addEventListener(type: "notificationclick", handler: (event: NotificationEvent) => void): void;
}
const scope = globalThis as unknown as WorkerScope;

/** 빌드마다 하나씩 두는 보관함과, 고른 빌드를 적어 두는 자리 */
const SHELF = "relay-web-build-", STATE = "relay-web-state", NOTE = "/state";
/** 워커가 손대지 않는 자리: 공개 목록, 화면의 빌드 기록, 빌드별 자산, 워커 자신 */
const PASS = /^\/(?:v\/|(?:releases\.json|build\.json|sw-web\.js)$)/;
const APP_ROUTE = /^\/(?:sessions\/[^/]+)?$/;
/** 휴대폰 설치 안내는 따로 된 페이지라 제 이름으로 보관한다. */
const INSTALL_PAGE = "/mobile/install";

/** 이 브라우저가 열 화면. 새로 고른 화면이 제대로 떴다고 알리기 전에는 앞 화면(previous)을 남겨 둔다. */
interface Pin { build: string; previous: string | null; confirmed: boolean; tries: number; at: number; /** 열지 못해 되돌린 빌드 */ failed?: string }
interface Manifest { build: string; files?: Record<string, [hash: string, size: number, lazy?: 1]> }

let pinned: Pin | null | undefined;
async function readPin(): Promise<Pin | null> {
  if (pinned !== undefined) return pinned;
  try { pinned = await (await (await caches.open(STATE)).match(NOTE))?.json() as Pin | undefined ?? null; } catch { pinned = null; }
  return pinned;
}
async function writePin(next: Pin) {
  await (await caches.open(STATE)).put(NOTE, Response.json(next));
  pinned = next;
  return next;
}
const manifestAt = async (path: string): Promise<Manifest | null> => {
  try { const response = await fetch(path, { cache: "no-store" }); return response.ok ? await response.json() as Manifest : null; } catch { return null; }
};
/** 빌드 폴더 안의 파일 이름. 화면과 설치 안내는 폴더의 index.html이다. */
const fileOf = (key: string) => (key === "/" ? "/index.html" : key === INSTALL_PAGE ? `${key}/index.html` : key);

let preparing: { build: string; work: Promise<void>; stop: AbortController; report: Set<(done: number, total: number) => void> } | null = null;
/** 한 빌드의 화면을 통째로 받아 보관한다. 모든 파일의 해시가 맞아야 끝난다. 앞 화면과 같은 파일은 다시 받지 않는다. 여는 화면은 바꾸지 않는다. */
function prepare(build: string, report?: (done: number, total: number) => void): Promise<void> {
  if (preparing?.build !== build) {
    const listeners = new Set<(done: number, total: number) => void>(), stop = new AbortController();
    const mine = { build, report: listeners, stop, work: fill(build, stop.signal, (done, total) => listeners.forEach((tell) => tell(done, total))).finally(() => { if (preparing === mine) preparing = null; }) };
    preparing = mine;
  }
  if (report) preparing.report.add(report);
  return preparing.work;
}
async function fill(build: string, signal: AbortSignal, tell: (done: number, total: number) => void) {
  // 서버의 지금 화면이 그사이 바뀌었어도 고른 빌드를 받을 수 있게 빌드별 자리를 먼저 본다.
  let base = `/v/${build}`, info = await manifestAt(`${base}/build.json`);
  if (info?.build !== build) { base = ""; info = await manifestAt("/build.json"); }
  if (info?.build !== build || !info.files) throw new Error("이 버전의 화면이 서버에 없습니다.");
  const shelf = await caches.open(SHELF + build), now = await readPin(), old = now && now.build !== build ? await caches.open(SHELF + now.build) : null;
  const before = old ? await old.match("/build.json").then((found) => found?.json() as Promise<Manifest> | undefined).catch(() => undefined) : undefined;
  const wanted = Object.entries(info.files).filter(([, [, , lazy]]) => !lazy), total = wanted.reduce((sum, [, [, size]]) => sum + size, 0);
  let done = 0, stop: unknown;
  const one = async ([key, [hash, size]]: (typeof wanted)[number]) => {
    const same = before?.files?.[key]?.[0] === hash ? await old!.match(key) : undefined;
    if (same) await shelf.put(key, same);
    else {
      const page = key === "/" || key === INSTALL_PAGE;
      const response = await fetch(base ? base + fileOf(key) : key, { cache: "no-store", signal, ...(page ? {} : { integrity: `sha256-${hash}` }) });
      if (!response.ok) throw new Error("새 화면을 다 받지 못했습니다.");
      // 시험 서버는 화면(HTML)에 환경을 적어 내려주므로 해시 대신 빌드를 본다.
      if (key === "/" && !(await response.clone().text()).includes(`content="${build}"`)) throw new Error("받은 화면이 고른 버전이 아닙니다.");
      await shelf.put(key, response);
    }
    done += size; tell(done, total);
  };
  const queue = wanted.slice();
  await Promise.all(Array.from({ length: 6 }, async () => { for (let next = queue.shift(); next && !stop; next = queue.shift()) try { signal.throwIfAborted(); await one(next); } catch (error) { stop = error; } }));
  if (stop) {
    if ((await readPin())?.build !== build) await caches.delete(SHELF + build);
    throw stop instanceof Error && !(stop instanceof TypeError) ? stop : new Error("새 화면을 다 받지 못했습니다. 인터넷 연결을 확인하세요.");
  }
  await shelf.put("/build.json", Response.json(info));
}
const complete = async (build: string) => Boolean(await (await caches.open(SHELF + build)).match("/build.json"));

/** 처음 쓰는 브라우저는 서버의 지금 화면을 고른 것으로 삼는다. 받지 못하면 다음에 열 때 다시 한다. */
async function adopt() {
  if (await readPin()) return;
  const info = await manifestAt("/build.json");
  if (!info?.build) return;
  await prepare(info.build);
  if (!await readPin()) await writePin({ build: info.build, previous: null, confirmed: true, tries: 0, at: Date.now() });
}
/** 새로 고른 화면이 떴다는 소식이 끝내 없으면(20초 뒤에도 다시 열어야 했다) 앞 화면으로 돌아간다. */
async function opening(now: Pin): Promise<Pin> {
  if (now.confirmed) return now;
  if (now.previous && now.tries >= 1 && Date.now() - now.at > 20_000) return writePin({ build: now.previous, previous: null, confirmed: true, tries: 0, at: Date.now(), failed: now.build });
  return writePin({ ...now, tries: now.tries + 1 });
}
/** 고른 화면의 파일 하나. 보관함에 없으면(드물게 쓰는 파일, 브라우저가 비운 파일) 같은 빌드의 자리에서 받는다. */
async function shell(event: FetchEvent, key: string): Promise<Response> {
  const navigating = event.request.mode === "navigate";
  let now = await readPin();
  if (!now) {
    if (navigating) event.waitUntil(adopt().catch(() => {}));
    return fetch(event.request);
  }
  if (navigating) now = await opening(now);
  const shelf = await caches.open(SHELF + now.build), saved = await shelf.match(key);
  if (saved) return saved;
  try {
    const response = await fetch(`/v/${now.build}${fileOf(key)}`);
    if (response.ok) { const copy = response.clone(); event.waitUntil(shelf.put(key, copy).catch(() => {})); return response; }
  } catch (error) { if (navigating) throw error; }
  // 서버도 그 빌드를 더 두지 않으면 지금 화면을 연다. 화면을 열지 못하는 것보다 낫다.
  return fetch(event.request);
}

let credentials: Credentials | null = null;
let build = "";

const validCredentials = (value: unknown): value is Credentials => {
  const item = value as Partial<Credentials> | null;
  return Boolean(item && typeof item.url === "string" && typeof item.token === "string" && item.url && item.token);
};

/** 받은 로그인 정보에서 쓰는 것만 담는다. */
const keep = ({ url, token, pc, chatPc }: Credentials): Credentials => (credentials = { url, token, ...(pc ? { pc } : {}), ...(chatPc ? { chatPc } : {}) });

/** 워커가 잊은 로그인 정보를 요청한 화면(없으면 열린 화면 아무 곳)에 묻는다. */
async function askClients(clientId: string): Promise<Credentials | null> {
  const asked = clientId ? await scope.clients.get(clientId) : undefined;
  const clients = asked ? [asked] : await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clients) {
    const answer = await new Promise<unknown>((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(null), 1500);
      channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
      client.postMessage({ type: "relay-web-credentials-request" }, [channel.port2]);
    });
    if (validCredentials(answer)) return keep(answer);
  }
  return null;
}

async function notifyUnauthorized() {
  for (const client of await scope.clients.matchAll({ type: "window" })) client.postMessage({ type: "relay-web-unauthorized" });
}

async function api(event: FetchEvent): Promise<Response> {
  const { request } = event;
  const login = credentials ?? await askClients(event.clientId);
  if (!login) return errorResponse(401, "UNAUTHORIZED", "로그인이 필요합니다.");
  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined
    : request.headers.get("content-type")?.includes("json") ? await request.text() : await request.blob();
  return forward(login, new URL(request.url), method, request.headers, body, {
    send: (url, init) => fetch(url, init), build, onUnauthorized: () => { credentials = null; void notifyUnauthorized(); }, signal: request.signal,
  });
}

scope.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // 이미 쓰는 화면이 있으면 자리를 바로 차지하지 않는다. 열린 탭은 보던 워커와 화면을 그대로 쓰고, 업데이트를 누르면 화면이 takeover를 보낸다.
    if (await readPin()) return;
    try { await adopt(); } catch { /* 화면을 보관하지 못해도 그림 요청에 토큰을 붙이는 일은 해야 한다. */ }
    await scope.skipWaiting();
  })());
});

scope.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const now = await readPin(), keep = new Set([STATE, ...(now ? [SHELF + now.build, ...(now.previous ? [SHELF + now.previous] : [])] : [])]);
    for (const key of await caches.keys()) if (key.startsWith("relay-") && !keep.has(key)) await caches.delete(key);
    await scope.clients.claim();
  })());
});

/** 화면이 시키는 일. 업데이트는 화면이 확인을 마친 뒤 prepare(받기, 그만두려면 cancel) → use(고르기) → 새로 고침 → ok(떴다) 차례로 한다. */
async function command(data: { type?: string; build?: unknown }, port: MessagePort | undefined) {
  const build = typeof data.build === "string" && /^[A-Za-z0-9]{1,32}$/.test(data.build) ? data.build : "";
  const answer = (value: object) => port?.postMessage(value);
  try {
    if (data.type === "relay-web-screen") answer({ pin: await readPin() });
    if (data.type === "relay-web-prepare") { await prepare(build, (done, total) => answer({ done, total })); answer({ ok: true }); }
    if (data.type === "relay-web-cancel") preparing?.stop.abort(new Error("화면 받기를 그만두었습니다."));
    if (data.type === "relay-web-use") {
      const now = await readPin();
      if (!await complete(build)) throw new Error("새 화면을 아직 다 받지 못했습니다.");
      if (now?.build !== build) await writePin({ build, previous: now?.build ?? null, confirmed: false, tries: 0, at: Date.now() });
      answer({ ok: true });
    }
    if (data.type === "relay-web-ok") {
      const now = await readPin();
      if (now && now.build === build && !now.confirmed) {
        await writePin({ ...now, confirmed: true, previous: null });
        for (const key of await caches.keys()) if (key.startsWith(SHELF) && key !== SHELF + build) await caches.delete(key);
      }
    }
  } catch (error) { answer({ error: (error as Error).message }); }
}

scope.addEventListener("message", (event) => {
  const data = event.data as { type?: string; credentials?: unknown; build?: unknown } | null;
  if (data?.type === "relay-web-credentials" && validCredentials(data.credentials)) {
    keep(data.credentials);
    if (typeof data.build === "string") build = data.build;
  }
  if (data?.type === "relay-web-logout") credentials = null;
  if (data?.type === "relay-web-claim") void scope.clients.claim();
  if (data?.type === "relay-web-takeover") void scope.skipWaiting();
  if (data?.type && /^relay-web-(screen|prepare|cancel|use|ok)$/.test(data.type)) event.waitUntil(command(data, event.ports[0]));
});

/* 작업 상태 알림. 서버가 보낸 글을 그대로 띄운다. 화면이 닫혀 있어도 되고 로그인 정보도 쓰지 않는다.
   알림에는 뜻을 담지 않은 값만 실려 있고, 누르면 화면이 그 값으로 갈 곳을 다시 묻는다(src/web/public/sw.js와 같은 처리다). */
scope.addEventListener("push", (event) => {
  let data: { v?: unknown; id?: unknown; title?: unknown; body?: unknown; tag?: unknown; at?: unknown } = {};
  try { data = (event.data?.json() ?? {}) as typeof data; } catch { /* 읽지 못한 푸시도 무언가는 보여야 한다(브라우저가 조용한 푸시를 막는다). */ }
  const text = (value: unknown, fallback: string) => (typeof value === "string" && value ? value : fallback);
  event.waitUntil(scope.registration.showNotification(text(data.title, "Relay"), {
    body: text(data.body, "작업 상태가 바뀌었어요."), icon: "/icons/mobile/app-192.png", badge: "/icons/mobile/badge-96.png", lang: "ko",
    // 같은 회차의 시작 카드를 결과가 갈아 끼운다.
    ...(typeof data.tag === "string" ? { tag: data.tag, renotify: true } : {}), ...(typeof data.at === "number" ? { timestamp: data.at } : {}),
    data: { id: typeof data.id === "string" ? data.id : null },
  }));
});

scope.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = (event.notification.data as { id?: unknown } | undefined)?.id;
  const notice = typeof id === "string" && /^ntf_[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
  event.waitUntil((async () => {
    const [open] = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open?.focus) {
      if (notice) open.postMessage({ type: "relay-open-notify", id: notice });
      await open.focus();
      return;
    }
    await scope.clients.openWindow(notice ? `/?notify=${notice}` : "/");
  })());
});

scope.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (isApi(url, scope.location.origin)) {
    // 화면의 fetch가 이미 토큰을 붙여 보낸 요청과, 토큰이 필요 없는 health(로그인 확인·연결 확인)는 그대로 둔다.
    if (request.headers.has("authorization") || url.pathname === "/api/v1/health") return;
    event.respondWith(api(event).catch(() => errorResponse(502, "REMOTE_UNREACHABLE", "원격 Relay에 연결할 수 없습니다.")));
    return;
  }
  if (request.method !== "GET" || url.origin !== scope.location.origin || PASS.test(url.pathname)) return;
  const page = APP_ROUTE.test(url.pathname) ? "/" : url.pathname === INSTALL_PAGE ? INSTALL_PAGE : null;
  if (request.mode === "navigate" && !page) return;
  event.respondWith(shell(event, request.mode === "navigate" ? page! : url.pathname));
});
