import { create } from "zustand";
import { NOTIFY_DEFAULT_PREFS, type NotifyConfigResponse, type NotifyEndpoint, type NotifyEndpointKind, type NotifyEndpointResponse, type NotifyFeedResponse, type NotifyPrefs, type NotifyTargetResponse } from "@relay/core";
import { openApp } from "./app-intent";
import { signOutHooks } from "./browser-mode";
import { useInstall } from "./install";

/*
 * 작업 상태 알림을 이 기기에서 받기: 예약한 일이 실제로 시작됐을 때, 맡긴 일이 끝났을 때, 끝까지 가지 못했을 때.
 * Windows 앱은 떠 있는 동안 저장소에서 받아 와 앱이 Windows 알림으로 띄우고(desktop), 설치한 PWA는 브라우저 푸시를 구독해 서비스 워커가 띄운다(webpush).
 * 일반 탭은 받지 않는다. 탭의 타이머와 화면 갱신은 알림의 기준이 아니다.
 */

const INSTALL_KEY = "relay.notify.install";
/** 이 기기에서 받는 중인지("1"·"0"). 받아 오는 창과 수신함 알림이 서버에 묻지 않고 본다. */
const ON_KEY = "relay.notify.on";
/** 마지막으로 등록한 푸시 주소. 브라우저가 구독을 바꿨으면 다시 등록한다. */
const PUSH_KEY = "relay.notify.push";

export type NotifyWay = "desktop" | "webpush" | "none";

const store = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string | null) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* 저장하지 못하면 다음에 서버에 다시 묻는다. */ } },
};

/** 이 설치를 가리키는 값. 이 기기에만 둔다. */
function installId(): string {
  let id = store.get(INSTALL_KEY);
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/.test(id)) {
    id = `i${Array.from(crypto.getRandomValues(new Uint8Array(15)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    store.set(INSTALL_KEY, id);
  }
  return id;
}

const root = () => document.documentElement.dataset;
const inWindowsApp = () => "relayPreview" in window || Boolean(root().desktopShell) || root().desktopNotify === "1";

/** 이 화면이 알림을 받을 수 있는 길과, 받을 수 없으면 그 까닭. */
export function notifyWay(): { way: NotifyWay; reason: string | null } {
  if (root().taskNotify === "1") return { way: "desktop", reason: null };
  if (inWindowsApp()) return { way: "none", reason: "Windows 앱을 새 버전으로 바꾸면 이 PC에서 알림을 받을 수 있습니다." };
  const push = "serviceWorker" in navigator && "PushManager" in window && typeof Notification !== "undefined";
  if (useInstall.getState().mode === "browser") return { way: "none", reason: "설치한 앱에서 켤 수 있습니다. 휴대폰은 홈 화면에 추가한 Relay를 열어 이 설정에서 켜 주세요." };
  if (!push) return { way: "none", reason: "이 기기의 브라우저는 앱 알림을 지원하지 않습니다. iPhone·iPad는 iOS 16.4 이상에서 홈 화면에 추가한 뒤 켤 수 있습니다." };
  return { way: "webpush", reason: null };
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/notifications/${path}`, { cache: "no-store", ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => null) as (T & { error?: { message?: string } }) | null;
  if (!response.ok || !data) throw new Error(data?.error?.message ?? "알림 설정을 저장소에 전하지 못했습니다. 연결을 확인한 뒤 다시 해 주세요.");
  return data;
}

const keyBytes = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
const sameKey = (found: ArrayBuffer | null | undefined, key: Uint8Array) => {
  if (!found) return false;
  const bytes = new Uint8Array(found);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
};

/** 푸시 구독을 얻는다. 서버의 키가 바뀌었으면 새로 구독한다. */
async function subscribe(publicKey: string): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.ready, key = keyBytes(publicKey);
  let found = await registration.pushManager.getSubscription();
  if (found && !sameKey(found.options.applicationServerKey, key)) { await found.unsubscribe().catch(() => {}); found = null; }
  return found ?? registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

async function unsubscribe() {
  try { await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe(); } catch { /* 서버 쪽 등록을 지웠으므로 더 오지 않는다. */ }
}

const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul"; } catch { return "Asia/Seoul"; } };
const labelOf = (way: NotifyWay) => (way === "desktop" ? "Windows 앱" : /iPhone|iPad|iPod/.test(navigator.userAgent) ? "iPhone·iPad" : /Android/.test(navigator.userAgent) ? "Android" : "설치한 앱");

interface TaskNotifyState {
  way: NotifyWay;
  /** 받을 수 없는 까닭이나 지금 필요한 안내. */
  reason: string | null;
  loaded: boolean;
  busy: boolean;
  /** 이 기기의 등록. 없으면 받지 않는 중이다. */
  endpoint: NotifyEndpoint | null;
  error: string | null;
  refresh: () => Promise<void>;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  setPrefs: (patch: Partial<NotifyPrefs>) => Promise<void>;
}

async function register(way: Exclude<NotifyWay, "none">, prefs: NotifyPrefs, publicKey: string | null): Promise<NotifyEndpoint> {
  const base = { kind: way, installId: installId(), label: labelOf(way), timeZone: timeZone(), prefs };
  if (way === "desktop") return (await call<NotifyEndpointResponse>("endpoints", base)).endpoint;
  if (!publicKey) throw new Error("이 PC에만 자료를 두는 설정에서는 휴대폰으로 알림을 보낼 수 없습니다.");
  const subscription = await subscribe(publicKey), json = subscription.toJSON();
  const saved = await call<NotifyEndpointResponse>("endpoints", { ...base, subscription: { endpoint: json.endpoint, keys: json.keys } });
  store.set(PUSH_KEY, subscription.endpoint);
  return saved.endpoint;
}

let saving: Promise<void> = Promise.resolve();

export const useTaskNotify = create<TaskNotifyState>((set, get) => ({
  ...notifyWay(), loaded: false, busy: false, endpoint: null, error: null,

  refresh: async () => {
    const { way, reason } = notifyWay();
    if (way === "none") { set({ way, reason, loaded: true, endpoint: null }); return; }
    try {
      const config = await call<NotifyConfigResponse>(`config?kind=${way}&install=${installId()}`);
      let { endpoint } = config;
      if (way === "webpush" && endpoint) {
        // 기기에서 권한을 거뒀거나 구독이 사라졌으면 받지 못한다. 등록도 지워 헛되이 보내지 않게 한다.
        const found = Notification.permission === "granted" ? await (await navigator.serviceWorker.ready).pushManager.getSubscription() : null;
        if (!found) { await call("endpoints/remove", { kind: way, installId: installId() }).catch(() => {}); endpoint = null; }
        else if (found.endpoint !== store.get(PUSH_KEY) && config.publicKey) endpoint = await register(way, endpoint.prefs, config.publicKey);
      }
      store.set(ON_KEY, endpoint ? "1" : "0");
      set({ way, reason: way === "webpush" && Notification.permission === "denied" ? "이 기기에서 Relay의 알림이 꺼져 있습니다. 기기의 설정에서 알림을 허용한 뒤 다시 켜 주세요." : reason, loaded: true, endpoint, error: null });
    } catch (error) { set({ way, reason, loaded: true, error: (error as Error).message }); }
  },

  enable: async () => {
    const { way } = notifyWay();
    if (way === "none" || get().busy) return;
    set({ busy: true, error: null });
    try {
      let publicKey: string | null = null;
      if (way === "webpush") {
        // 권한은 사람이 누른 이 자리에서만 묻는다.
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw new Error("알림 권한을 받지 못했습니다. 기기의 설정에서 Relay의 알림을 허용한 뒤 다시 켜 주세요.");
        publicKey = (await call<NotifyConfigResponse>(`config?kind=${way}&install=${installId()}`)).publicKey;
      }
      const endpoint = await register(way, get().endpoint?.prefs ?? NOTIFY_DEFAULT_PREFS, publicKey);
      store.set(ON_KEY, "1");
      set({ endpoint, reason: null });
    } catch (error) { set({ error: (error as Error).message }); } finally { set({ busy: false }); }
  },

  disable: async () => {
    const { way } = notifyWay();
    if (way === "none" || get().busy) return;
    set({ busy: true, error: null });
    try {
      await call("endpoints/remove", { kind: way, installId: installId() });
      if (way === "webpush") { await unsubscribe(); store.set(PUSH_KEY, null); }
      store.set(ON_KEY, "0");
      set({ endpoint: null });
    } catch (error) { set({ error: (error as Error).message }); } finally { set({ busy: false }); }
  },

  setPrefs: (patch) => {
    const { way } = notifyWay(), current = get().endpoint;
    if (way === "none" || !current) return Promise.resolve();
    // 화면은 바로 바꾸고, 저장은 누른 차례대로 한다. 잇달아 눌러도 어느 것도 버리지 않는다.
    set({ error: null, endpoint: { ...current, prefs: { ...current.prefs, ...patch } } });
    saving = saving.then(async () => {
      const shown = get().endpoint;
      if (!shown) return;
      try {
        const publicKey = way === "webpush" ? (await call<NotifyConfigResponse>(`config?kind=${way}&install=${installId()}`)).publicKey : null;
        const saved = await register(way, shown.prefs, publicKey), latest = get().endpoint;
        // 그 사이에 또 바꿨으면 화면의 값을 두고 다음 저장이 맞춘다.
        if (latest) set({ endpoint: { ...saved, prefs: latest.prefs } });
      } catch (error) {
        // 저장하지 못했으면 저장소에 남은 값으로 되돌려 보인다.
        await get().refresh();
        set({ error: (error as Error).message });
      }
    });
    return saving;
  },
}));

/** 이 기기의 작업 알림이 켜져 있는가. Relay 봇이 끝낸 전달은 작업 알림이 알리므로 수신함 알림은 그 건을 건너뛴다(같은 일을 두 번 알리지 않는다). */
export const taskNotifyOn = () => store.get(ON_KEY) === "1" && notifyWay().way !== "none";

// 로그아웃하면 이 기기로는 더 보내지 않는다.
signOutHooks.push(async () => {
  const { way } = notifyWay();
  if (way !== "webpush" || store.get(ON_KEY) !== "1") return;
  await call("endpoints/remove", { kind: way, installId: installId() }).catch(() => {});
  await unsubscribe();
  store.set(ON_KEY, "0"); store.set(PUSH_KEY, null);
});

// ── Windows 앱: 받아 와서 앱에 넘긴다 ──

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let feeding = false;

async function feed() {
  for (;;) {
    try {
      if (store.get(ON_KEY) === null) store.set(ON_KEY, (await call<NotifyConfigResponse>(`config?kind=desktop&install=${installId()}`)).endpoint ? "1" : "0");
      if (store.get(ON_KEY) !== "1") { await sleep(5_000); continue; }
      const started = Date.now();
      const { items } = await call<NotifyFeedResponse>(`feed?install=${installId()}&wait=20`);
      // 앱(desktop-tauri/src/bridge.js)이 이 이벤트를 받아 Windows 알림으로 띄운다. 띄우는 곳은 앱 한 곳뿐이다.
      if (items.length) window.dispatchEvent(new CustomEvent("relay:task-notices", { detail: items.map((item) => ({ id: `task:${item.id}`, title: item.title, body: item.body })) }));
      else if (Date.now() - started < 2_000) await sleep(5_000);
    } catch { await sleep(15_000); }
  }
}

/** 늘 떠 있는 창(바탕화면과 독바)이 부른다. 창이 여럿이어도 한 창만 받아 온다. */
export function startTaskFeed() {
  if (feeding || root().taskNotify !== "1" || root().desktopNotify !== "1") return;
  feeding = true;
  const locks = (navigator as Navigator & { locks?: { request: (name: string, run: () => Promise<void>) => Promise<void> } }).locks;
  if (locks) void locks.request("relay-task-feed", feed).catch(() => { void feed(); });
  else void feed();
}

/** 화면이 뜰 때 한 번 부른다. 늘 떠 있는 창이면 받아 오기도 시작한다. 앱의 표시(bridge.js)가 문서보다 늦게 붙는 경우가 있어 다 뜬 뒤 한 번 더 본다. */
export function bootTaskNotify(feedHere: boolean) {
  const run = () => { if (feedHere) startTaskFeed(); void useTaskNotify.getState().refresh(); };
  run();
  if (document.readyState !== "complete") window.addEventListener("load", () => { if (notifyWay().way !== useTaskNotify.getState().way) run(); else if (feedHere) startTaskFeed(); }, { once: true });
}

// ── 알림을 눌렀을 때 ──

/** 알림에 실린 값으로 갈 곳을 다시 묻고(내 알림인지는 저장소가 본다) 그 채팅을 연다. 대화방의 일이면 그 방을 연다. 지워졌으면 채팅 목록을 연다. */
export async function openNotice(id: string): Promise<void> {
  const { way } = notifyWay();
  let target: NotifyTargetResponse | null = null;
  try { target = await call<NotifyTargetResponse>(`events/${encodeURIComponent(id)}/open`, way === "none" ? {} : { kind: way satisfies NotifyEndpointKind, installId: installId() }); } catch { /* 오래되어 지워진 알림이다. 목록으로 간다. */ }
  if (target?.roomId) await openApp("messenger", { room: target.roomId });
  else if (target?.threadId) await openApp("chat", { thread: target.threadId });
  else await openApp("chat");
}

const NOTICE = /^ntf_[A-Za-z0-9_-]{8,64}$/;

/** 알림이 연 화면(주소의 notify)과, 열려 있던 화면에 서비스 워커·Windows 앱이 알려 주는 것을 받는다. 화면이 뜰 때 한 번 부른다. */
export function listenNotices() {
  const open = (id: unknown) => { if (typeof id === "string" && NOTICE.test(id)) void openNotice(id); };
  window.addEventListener("relay:open-notify", (event) => open((event as CustomEvent<{ id?: unknown }>).detail?.id));
  navigator.serviceWorker?.addEventListener("message", (event) => { if ((event.data as { type?: string } | null)?.type === "relay-open-notify") open((event.data as { id?: unknown }).id); });
  const url = new URL(location.href), asked = url.searchParams.get("notify");
  if (asked) {
    url.searchParams.delete("notify");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    open(asked);
  }
  root().notifyReady = "1";
}
