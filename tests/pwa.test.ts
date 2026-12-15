import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { root } from "./helpers";
import { DRAFTS_KEY, parseDrafts } from "../src/web/lib/chat-drafts";
import { installPlace, modeLabel } from "../src/web/lib/install";

const source = readFileSync(path.join(root, "src/web/public/sw.js"), "utf8");
const ORIGIN = "http://127.0.0.1:7474";
const relay = (body: string) => new Response(body, { headers: { "Relay-Pid": "1234" } });
const foreign = (body: string) => new Response(body);

type FakeRequest = { url: string; method: string; mode: string };
type Handler = (event: Record<string, unknown>) => void;

/** sw.js를 가짜 서비스 워커 전역에 올린다. 네트워크 응답은 network가 정하고, 캐시는 이름별 Map이다. */
function worker(network: (path: string) => Response | Promise<Response>) {
  const handlers = new Map<string, Handler>();
  const stores = new Map<string, Map<string, Response>>([["other-app", new Map()]]);
  const fetched: string[] = [];
  const routes: unknown[] = [];
  const caches = {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return { put: async (key: string, response: Response) => { store.set(key, response); }, match: async (key: string) => store.get(key)?.clone() };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const fetch = async (input: string | FakeRequest) => {
    const pathname = new URL(typeof input === "string" ? input : input.url, ORIGIN).pathname;
    fetched.push(pathname);
    return network(pathname);
  };
  class URLPattern { constructor(readonly init: unknown) {} }
  const self = { location: new URL(`${ORIGIN}/sw.js`), addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: async () => {}, clients: { claim: async () => {} } };
  new Function("self", "caches", "fetch", "URLPattern", source)(self, caches, fetch, URLPattern);

  async function lifecycle(type: "install" | "activate") {
    const pending: Promise<unknown>[] = [];
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      addRoutes: async (rules: unknown) => { routes.push(rules); } });
    await Promise.all(pending);
  }
  /** fetch 이벤트를 보내고, 서비스 워커가 응답을 맡았으면 그 응답을, 아니면 undefined를 돌려준다. */
  async function request(url: string, { mode = "no-cors", method = "GET" } = {}) {
    let responded: Promise<Response> | undefined;
    const pending: Promise<unknown>[] = [];
    handlers.get("fetch")!({ request: { url: new URL(url, ORIGIN).href, method, mode },
      respondWith: (promise: Promise<Response>) => { responded = promise; }, waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
    if (!responded) return undefined;
    const response = await responded;
    await Promise.all(pending);
    return response;
  }
  const saved = (key: string) => stores.get("relay-shell-v1")?.get(key)?.clone().text();
  return { lifecycle, request, saved, stores, fetched, routes };
}

describe("Service worker (installed app shell)", () => {
  test("install keeps only Relay's own shell responses and sends session API calls straight to the network", async () => {
    const sw = worker((pathname) => pathname === "/icon.svg" ? foreign("다른 서버") : relay(`relay ${pathname}`));
    await sw.lifecycle("install");
    expect(sw.fetched).toContain("/");
    expect(sw.fetched).toContain("/app.js");
    expect(await sw.saved("/")).toBe("relay /");
    expect(await sw.saved("/app.js")).toBe("relay /app.js");
    expect(sw.stores.get("relay-shell-v1")!.has("/icon.svg")).toBe(false);
    expect(sw.routes).toEqual([{ condition: { urlPattern: { init: { pathname: "/api/*" } } }, source: "network" }]);
  });

  test("activate removes only older Relay caches", async () => {
    const sw = worker((pathname) => relay(pathname));
    sw.stores.set("relay-shell-v0", new Map());
    await sw.lifecycle("activate");
    expect([...sw.stores.keys()].sort()).toEqual(["other-app"]);
  });

  test("API, other methods, other origins and unknown pages are left to the browser", async () => {
    const sw = worker((pathname) => relay(pathname));
    expect(await sw.request("/api/v1/sessions?limit=50")).toBeUndefined();
    expect(await sw.request("/api/v1/health", { mode: "navigate" })).toBeUndefined();
    expect(await sw.request("/app.js", { method: "POST" })).toBeUndefined();
    expect(await sw.request("https://example.com/app.js")).toBeUndefined();
    expect(await sw.request("/relay.db", { mode: "navigate" })).toBeUndefined();
    expect(sw.fetched).toEqual([]);
  });

  test("network first: fresh responses are returned and saved, session pages share the list shell", async () => {
    let version = "v1";
    const sw = worker((pathname) => relay(`${version} ${pathname}`));
    expect(await (await sw.request("/sessions/ses_1?back=%2F", { mode: "navigate" }))!.text()).toBe("v1 /sessions/ses_1");
    expect(await sw.saved("/")).toBe("v1 /sessions/ses_1");
    version = "v2";
    expect(await (await sw.request("/app.js"))!.text()).toBe("v2 /app.js");
    expect(await sw.saved("/app.js")).toBe("v2 /app.js");
  });

  test("a foreign server on the same port is passed through but never saved", async () => {
    let up: "relay" | "foreign" = "relay";
    const sw = worker((pathname) => up === "relay" ? relay(`relay ${pathname}`) : foreign(`foreign ${pathname}`));
    await sw.request("/", { mode: "navigate" });
    up = "foreign";
    expect(await (await sw.request("/", { mode: "navigate" }))!.text()).toBe("foreign /");
    expect(await sw.saved("/")).toBe("relay /");
  });

  test("when the server is down the saved shell opens; anything never saved still fails", async () => {
    let online = true;
    const sw = worker((pathname) => { if (!online) throw new TypeError("Failed to fetch"); return relay(`relay ${pathname}`); });
    await sw.request("/", { mode: "navigate" });
    await sw.request("/app.js");
    online = false;
    expect(await (await sw.request("/sessions/ses_2", { mode: "navigate" }))!.text()).toBe("relay /");
    expect(await (await sw.request("/app.js"))!.text()).toBe("relay /app.js");
    const failure = await sw.request("/wallpapers/aurora.jpg").catch((error: Error) => error);
    expect(failure).toBeInstanceOf(TypeError);
  });

  test("the phone install page is kept under its own name and never replaces the app screen", async () => {
    let online = true;
    const sw = worker((pathname) => { if (!online) throw new TypeError("Failed to fetch"); return relay(`relay ${pathname}`); });
    await sw.lifecycle("install");
    for (const asset of ["/mobile/install", "/install.js", "/mobile.webmanifest", "/icons/apple-touch-180.png", "/icons/mobile/apple-touch-180.png", "/icons/mobile/app-192.png", "/icons/mobile/badge-96.png", "/icons/mobile/notes.svg", "/icons/mobile/day.webp", "/icons/mobile/night.webp"]) expect(await sw.saved(asset)).toBe(`relay ${asset}`);
    await sw.request("/", { mode: "navigate" });
    await sw.request("/mobile/install", { mode: "navigate" });
    online = false;
    expect(await (await sw.request("/", { mode: "navigate" }))!.text()).toBe("relay /");
    expect(await (await sw.request("/mobile/install", { mode: "navigate" }))!.text()).toBe("relay /mobile/install");
  });

  test("both workers keep the same static assets and neither keeps an API answer", () => {
    const list = (file: string) => JSON.parse(/const SHELL = (\[[^\]]+\])/.exec(readFileSync(path.join(root, file), "utf8"))![1]!) as string[];
    const local = list("src/web/public/sw.js"), hosted = list("src/web/sw-web.ts");
    expect([...hosted].sort()).toEqual([...local].sort());
    expect(local.filter((asset) => asset.startsWith("/api/"))).toEqual([]);
  });
});

describe("휴대폰 설치 안내", () => {
  const CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
  const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const place = (ua: string, more: Partial<{ platform: string; touches: number; secure: boolean }> = {}) => installPlace({ ua, platform: "Linux armv8l", touches: 5, secure: true, ...more });

  test("기기와 브라우저마다 맞는 설치 방법을 고른다", () => {
    expect(place(CHROME)).toBe("android");
    expect(place(SAFARI, { platform: "iPhone" })).toBe("ios");
    // iPadOS는 Mac이라고 알리지만 손가락이 여럿 닿는다.
    expect(place(MAC, { platform: "MacIntel", touches: 5 })).toBe("ios");
    expect(place(MAC, { platform: "MacIntel", touches: 0 })).toBe("desktop");
    expect(place("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0", { platform: "Win32", touches: 10 })).toBe("desktop");
  });

  test("앱 안의 브라우저와 보호되지 않은 주소에서는 설치를 약속하지 않는다", () => {
    for (const inner of [`${CHROME} KAKAOTALK 10.0`, CHROME.replace("Pixel 7", "Pixel 7; wv"), SAFARI.replace(" Safari/604.1", ""), `${SAFARI} NAVER(inapp; search)`]) expect(place(inner)).toBe("inapp");
    expect(place(CHROME, { secure: false })).toBe("insecure");
  });

  test("실행 상태는 창의 종류로만 말한다", () => {
    expect((["browser", "standalone", "fullscreen"] as const).map(modeLabel)).toEqual(["브라우저에서 실행 중", "독립 창에서 실행 중", "전체화면으로 실행 중"]);
  });
});

describe("보내지 않은 채팅 글", () => {
  const now = Date.UTC(2026, 11, 12);
  const file = { kind: "file", name: "기록.txt", path: "C:/work/기록.txt" };

  test("글·첨부·`@파일` 연결을 되살리고, 빈 것과 오래된 것은 버린다", () => {
    const drafts = parseDrafts(JSON.stringify({
      one: { text: "이어 쓸 글", files: [file], links: [["기록.txt", file]], at: now - 1000 },
      blank: { text: "", files: [], links: [], at: now },
      old: { text: "한 달 전", files: [], links: [], at: now - 31 * 86_400_000 },
    }), now);
    expect([...drafts.keys()]).toEqual(["one"]);
    expect(drafts.get("one")).toEqual({ text: "이어 쓸 글", files: [file], links: [["기록.txt", file]], at: now - 1000 } as never);
  });

  test("알 수 없는 꼴이 들어 있어도 나머지는 되살린다", () => {
    expect(parseDrafts("{깨진 글", now).size).toBe(0);
    expect(parseDrafts(null, now).size).toBe(0);
    const drafts = parseDrafts(JSON.stringify({ a: null, b: { text: 3, files: [{ name: "종류 없음" }, file], at: now }, c: { text: "날짜 없음" } }), now);
    expect([...drafts]).toEqual([["b", { text: "", files: [file], links: [], at: now }]] as never);
    expect(DRAFTS_KEY).toBe("relay-chat-drafts-v1");
  });
});
