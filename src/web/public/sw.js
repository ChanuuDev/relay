/* Relay 서비스 워커. 설치한 앱은 서버가 꺼져 있어도 화면을 열고, 서버가 다시 뜨면 화면이 스스로 연결된다.
   항상 서버 응답을 먼저 쓰고(network-first) 응답이 없을 때만 보관본을 꺼낸다. 세션 데이터(/api/)는 보관하지 않는다. */
const CACHE = "relay-shell-v1";
const SHELL = ["/", "/app.js", "/style.css", "/theme.js", "/icons/b4.svg", "/icon.svg", "/favicon.ico", "/manifest.webmanifest", "/fonts/PretendardVariable.woff2",
  "/fonts/JetBrainsMono-latin.woff2", "/fonts/JetBrainsMono-latin-italic.woff2", "/fonts/JetBrainsMono-latin-ext.woff2", "/fonts/JetBrainsMono-latin-ext-italic.woff2",
  "/mobile/install", "/install.js", "/mobile.webmanifest", "/icons/app-512.png", "/icons/apple-touch-180.png",
  "/stage.webmanifest", "/icons/stage/app-192.png", "/icons/stage/apple-touch-180.png",
  "/icons/mobile/app-192.png", "/icons/mobile/app-512.png", "/icons/mobile/apple-touch-180.png", "/icons/mobile/badge-96.png",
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
  "/wallpaper-dark.jpg", "/wallpaper-light.jpg", "/icons/app-192.png", "/icons/sessions.png", "/icons/command.png", "/icons/settings.png", "/icons/youtube.png", "/icons/notes.png", "/icons/blueprint.png", "/icons/chat.png", "/icons/messenger.png", "/icons/bots.png", "/icons/files.png", "/icons/viewer.png", "/icons/git.png", "/icons/calculator.png", "/icons/office.png", "/icons/activity.png", "/icons/tasks.png", "/icons/board.png", "/icons/calendar.png",
  "/office/kit-night.png", "/office/floors-night.png", "/office/kit-birch.png", "/office/floors-birch.png", "/office/kit-oak.png", "/office/floors-oak.png",
  "/office/backdrop-night.webp", "/office/backdrop-birch.webp", "/office/backdrop-oak.webp", "/office/worker.png", "/office/badges.png"];
/** 목록과 세션 상세 주소는 같은 HTML을 받는다. 그 밖의 주소는 보관본으로 대신하지 않는다. */
const APP_ROUTE = /^\/(?:sessions\/[^/]+)?$/;
/** 휴대폰 설치 안내는 따로 된 페이지라 제 이름으로 보관한다. */
const INSTALL_PAGE = "/mobile/install";

/** 같은 포트에 다른 서버가 떠 있어도 그 응답은 담지 않도록, Relay 서버가 붙이는 헤더가 있는 성공 응답만 보관한다. */
const fromRelay = (response) => response.status === 200 && response.headers.has("Relay-Pid");

self.addEventListener("install", (event) => {
  // 3초마다 오가는 세션 조회는 서비스 워커를 깨우지 않고 곧장 서버로 간다(Static Routing API를 지원하는 브라우저).
  try { event.addRoutes?.({ condition: { urlPattern: new URLPattern({ pathname: "/api/*" }) }, source: "network" })?.catch(() => {}); }
  catch { /* 지원하지 않으면 아래 fetch 처리기가 /api/를 그대로 흘려보낸다. */ }
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (path) => {
      const response = await fetch(path, { cache: "no-store" });
      if (fromRelay(response)) await cache.put(path, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("relay-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

/* 작업 상태 알림. 서버가 보낸 글을 그대로 띄운다. 화면이 닫혀 있어도 된다.
   알림에는 뜻을 담지 않은 값만 실려 있고, 누르면 화면이 그 값으로 갈 곳을 다시 묻는다(src/web/sw-web.ts와 같은 처리다). */
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* 읽지 못한 푸시도 무언가는 보여야 한다(브라우저가 조용한 푸시를 막는다). */ }
  const text = (value, fallback) => (typeof value === "string" && value ? value : fallback);
  event.waitUntil(self.registration.showNotification(text(data.title, "Relay"), {
    body: text(data.body, "작업 상태가 바뀌었어요."), icon: "/icons/mobile/app-192.png", badge: "/icons/mobile/badge-96.png", lang: "ko",
    ...(typeof data.tag === "string" ? { tag: data.tag, renotify: true } : {}), ...(typeof data.at === "number" ? { timestamp: data.at } : {}),
    data: { id: typeof data.id === "string" ? data.id : null },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const id = event.notification.data?.id;
  const notice = typeof id === "string" && /^ntf_[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (open?.focus) {
      if (notice) open.postMessage({ type: "relay-open-notify", id: notice });
      await open.focus();
      return;
    }
    await self.clients.openWindow(notice ? `/?notify=${notice}` : "/");
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const page = APP_ROUTE.test(url.pathname) ? "/" : url.pathname === INSTALL_PAGE ? INSTALL_PAGE : null;
  if (request.mode === "navigate" && !page) return;
  const key = request.mode === "navigate" ? page : url.pathname;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (fromRelay(response)) {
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
