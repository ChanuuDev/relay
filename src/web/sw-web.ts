import { errorResponse, forward, isApi, type Credentials } from "./lib/remote-api";

/* 브라우저 모드(원격 서버가 내려준 화면)의 서비스 워커. scripts/build-web.ts가 generated/sw-web.js로 묶는다.
   1) 그림·영상·내려받기처럼 화면의 fetch를 거치지 않는 `/api/` 요청에 토큰을 붙여 로그인한 원격 Relay로 보낸다(규칙은 lib/remote-api.ts).
      토큰은 기억에만 두고, 워커가 다시 깨어나 잊었으면 열린 화면에 물어본다. 저장소에는 쓰지 않는다.
   2) 화면 자산은 로컬 sw.js처럼 network-first로 보관해 서버가 잠시 닿지 않아도 화면을 연다. API 응답은 보관하지 않는다. */

interface Client { id: string; postMessage(message: unknown, transfer?: unknown[]): void }
interface FetchEvent extends Event { request: Request; clientId: string; respondWith(response: Promise<Response> | Response): void; waitUntil(promise: Promise<unknown>): void }
interface ExtendableEvent extends Event { waitUntil(promise: Promise<unknown>): void }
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
  addEventListener(type: "message", handler: (event: MessageEvent) => void): void;
  addEventListener(type: "push", handler: (event: PushEvent) => void): void;
  addEventListener(type: "notificationclick", handler: (event: NotificationEvent) => void): void;
}
const scope = globalThis as unknown as WorkerScope;

const CACHE = "relay-web-shell-v1";
/** 처음 설치할 때 받아 두는 화면 자산. src/web/public/sw.js의 목록과 같다. */
const SHELL = ["/", "/app.js", "/style.css", "/theme.js", "/icon.svg", "/manifest.webmanifest", "/fonts/PretendardVariable.woff2",
  "/fonts/JetBrainsMono-latin.woff2", "/fonts/JetBrainsMono-latin-italic.woff2", "/fonts/JetBrainsMono-latin-ext.woff2", "/fonts/JetBrainsMono-latin-ext-italic.woff2",
  "/mobile/install", "/install.js", "/mobile.webmanifest", "/icons/app-512.png", "/icons/apple-touch-180.png",
  "/icons/mobile/app-192.png", "/icons/mobile/apple-touch-180.png", "/icons/mobile/badge-96.png",
  "/icons/mobile/activity.svg",
  "/icons/mobile/all-apps.svg",
  "/icons/mobile/blueprint.svg",
  "/icons/mobile/board.svg",
  "/icons/mobile/calculator.svg",
  "/icons/mobile/calendar.svg",
  "/icons/mobile/chat.svg",
  "/icons/mobile/command.svg",
  "/icons/mobile/files.svg",
  "/icons/mobile/notes.svg",
  "/icons/mobile/office.svg",
  "/icons/mobile/sessions.svg",
  "/icons/mobile/settings.svg",
  "/icons/mobile/tasks.svg",
  "/icons/mobile/viewer.svg",
  "/icons/mobile/youtube.svg",
  "/icons/mobile/day.webp",
  "/icons/mobile/night.webp",
  "/wallpaper-dark.jpg", "/wallpaper-light.jpg", "/icons/app-192.png", "/icons/sessions.png", "/icons/command.png", "/icons/settings.png", "/icons/youtube.png", "/icons/notes.png", "/icons/blueprint.png", "/icons/chat.png", "/icons/messenger.png", "/icons/bots.png", "/icons/files.png", "/icons/viewer.png", "/icons/calculator.png", "/icons/office.png", "/icons/activity.png", "/icons/tasks.png", "/icons/board.png", "/icons/calendar.png",
  "/office/kit-night.png", "/office/floors-night.png", "/office/kit-birch.png", "/office/floors-birch.png", "/office/kit-oak.png", "/office/floors-oak.png",
  "/office/backdrop-night.webp", "/office/backdrop-birch.webp", "/office/backdrop-oak.webp", "/office/worker.png", "/office/badges.png"];
const APP_ROUTE = /^\/(?:sessions\/[^/]+)?$/;
/** 휴대폰 설치 안내는 따로 된 페이지라 제 이름으로 보관한다. */
const INSTALL_PAGE = "/mobile/install";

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
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (path) => {
      try { const response = await fetch(path, { cache: "no-store" }); if (response.ok) await cache.put(path, response); } catch { /* 다음에 받는다. */ }
    }));
    await scope.skipWaiting();
  })());
});

scope.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("relay-") && key !== CACHE) await caches.delete(key);
    await scope.clients.claim();
  })());
});

scope.addEventListener("message", (event) => {
  const data = event.data as { type?: string; credentials?: unknown; build?: unknown } | null;
  if (data?.type === "relay-web-credentials" && validCredentials(data.credentials)) {
    keep(data.credentials);
    if (typeof data.build === "string") build = data.build;
  }
  if (data?.type === "relay-web-logout") credentials = null;
  if (data?.type === "relay-web-claim") void scope.clients.claim();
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
  if (request.method !== "GET" || url.origin !== scope.location.origin) return;
  const page = APP_ROUTE.test(url.pathname) ? "/" : url.pathname === INSTALL_PAGE ? INSTALL_PAGE : null;
  if (request.mode === "navigate" && !page) return;
  const key = request.mode === "navigate" ? page! : url.pathname;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(key, copy)).catch(() => {}));
      }
      return response;
    } catch (error) {
      const saved = await caches.open(CACHE).then((cache) => cache.match(key));
      if (saved) return saved;
      throw error;
    }
  })());
});
