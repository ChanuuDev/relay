import { beforeAll, describe, expect, test } from "bun:test";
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
    for (const asset of ["/icons/b4.svg", "/favicon.ico", "/icons/stage/app-192.png", "/mobile/install", "/install.js", "/mobile.webmanifest", "/icons/apple-touch-180.png", "/icons/mobile/apple-touch-180.png", "/icons/mobile/app-192.png", "/icons/mobile/badge-96.png", "/icons/mobile/notes.svg", "/icons/mobile/day.webp", "/icons/mobile/night.webp"]) expect(await sw.saved(asset)).toBe(`relay ${asset}`);
    await sw.request("/", { mode: "navigate" });
    await sw.request("/mobile/install", { mode: "navigate" });
    online = false;
    expect(await (await sw.request("/", { mode: "navigate" }))!.text()).toBe("relay /");
    expect(await (await sw.request("/mobile/install", { mode: "navigate" }))!.text()).toBe("relay /mobile/install");
  });

  test("the hosted screen is kept whole: nothing the local shell keeps is left for later", () => {
    const shell = JSON.parse(/const SHELL = (\[[^\]]+\])/.exec(source)![1]!) as string[];
    const lazy = new RegExp(/const LAZY = \/(.+)\/;/.exec(readFileSync(path.join(root, "scripts/export-web.ts"), "utf8"))![1]!);
    expect(shell.filter((asset) => lazy.test(asset) || asset.startsWith("/api/"))).toEqual([]);
  });
});

/** 화면 하나: 빌드마다 파일과 해시 목록. 서버는 지금 화면(/)과 빌드별 자리(/v/<빌드>/)를 함께 내준다. */
interface Screen { build: string; files: Record<string, string> }
const screen = (build: string, files: Record<string, string> = {}): Screen => ({ build, files: { "/": `<meta name="relay-build" content="${build}">`, "/app.js": `app ${build}`, "/font.woff2": "font", "/mobile/install": "install", ...files } });
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("base64");
const LAZY_FILE = "/katex.js";

describe("브라우저 모드의 화면 보관", () => {
  let code = "";
  beforeAll(async () => {
    const built = await Bun.build({ entrypoints: [path.join(root, "src/web/sw-web.ts")], target: "browser", format: "iife" });
    code = await built.outputs[0]!.text();
  });

  /** sw-web.ts를 가짜 전역에 올린다. 브라우저의 보관함(stores)은 워커를 새로 띄워도 남는다. */
  function hosted(site: { now: Screen; kept: Screen[]; online?: boolean; tamper?: string }, stores = new Map<string, Map<string, Response>>()) {
    const handlers = new Map<string, Handler>(), fetched: string[] = [];
    const clock = { now: 1_000_000 }, calls = { skip: 0 };
    const caches = {
      open: async (name: string) => {
        const store = stores.get(name) ?? new Map<string, Response>(); stores.set(name, store);
        return { put: async (id: string, response: Response) => { store.set(id, response); }, match: async (id: string) => store.get(id)?.clone() };
      },
      keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name),
    };
    const fetch = async (input: string | FakeRequest, init?: { integrity?: string }) => {
      const pathname = new URL(typeof input === "string" ? input : input.url, ORIGIN).pathname;
      fetched.push(pathname);
      if (site.online === false) throw new TypeError("Failed to fetch");
      const versioned = /^\/v\/([^/]+)(\/.*)$/.exec(pathname), from = versioned ? site.kept.find((item) => item.build === versioned[1]) : site.now;
      if (!from) return new Response("", { status: 404 });
      const name = (versioned?.[2] ?? pathname).replace(/\/index\.html$/, "") || "/";
      if (name === "/build.json") return Response.json({ build: from.build, files: Object.fromEntries(Object.entries(from.files).map(([file, text]) => [file, [digest(text), text.length, ...(file === LAZY_FILE ? [1] : [])]])) });
      const body = from.files[/^\/sessions\//.test(name) ? "/" : name];
      if (body === undefined) return new Response("", { status: 404 });
      const sent = site.tamper === name ? `${body}!` : body;
      if (init?.integrity && init.integrity !== `sha256-${digest(sent)}`) throw new TypeError("integrity");
      return new Response(sent);
    };
    const scope = { location: new URL(`${ORIGIN}/sw-web.js`), addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
      skipWaiting: async () => { calls.skip++; }, clients: { claim: async () => {}, get: async () => undefined, matchAll: async () => [] }, registration: {} };
    new Function("globalThis", "caches", "fetch", "Date", code)(scope, caches, fetch, { now: () => clock.now });
    const settle = async (send: (waitUntil: (work: Promise<unknown>) => void) => void) => { const pending: Promise<unknown>[] = []; send((work) => pending.push(work)); await Promise.all(pending); };
    return {
      stores, fetched, clock, calls,
      lifecycle: (type: "install" | "activate") => settle((waitUntil) => handlers.get(type)!({ waitUntil })),
      async open(url: string, mode = "no-cors") {
        let responded: Promise<Response> | undefined;
        await settle((waitUntil) => { handlers.get("fetch")!({ request: { url: new URL(url, ORIGIN).href, method: "GET", mode, headers: new Headers() }, respondWith: (work: Promise<Response>) => { responded = work; }, waitUntil }); if (responded) waitUntil(responded.catch(() => {})); });
        return responded ? (await responded).text() : undefined;
      },
      async send(type: string, build = "") {
        const said: Record<string, unknown>[] = [];
        await settle((waitUntil) => handlers.get("message")!({ data: { type: `relay-web-${type}`, build }, ports: [{ postMessage: (value: Record<string, unknown>) => said.push(value) }], waitUntil }));
        return said;
      },
    };
  }
  const shelves = (stores: Map<string, unknown>) => [...stores.keys()].filter((name) => name.startsWith("relay-web-build-")).sort();

  test("서버에 새 화면이 올라와도 고른 화면을 열고, 업데이트를 눌러야 바뀐다", async () => {
    const one = screen("one", { [LAZY_FILE]: "katex one" }), two = screen("two", { [LAZY_FILE]: "katex two" }), site = { now: one, kept: [one] };
    const first = hosted(site, new Map([["relay-web-shell-v3", new Map()], ["other-app", new Map()]]));
    await first.lifecycle("install"); await first.lifecycle("activate");
    expect(first.calls.skip).toBe(1);
    // 앞 버전이 남긴 보관함은 치우고 남의 것은 그대로 둔다. 큰 파일은 미리 받지 않는다.
    expect([...first.stores.keys()].sort()).toEqual(["other-app", "relay-web-build-one", "relay-web-state"]);
    expect(first.fetched.some((file) => file.endsWith(LAZY_FILE))).toBe(false);

    site.now = two; site.kept = [one, two];
    const worker = hosted(site, first.stores);
    await worker.lifecycle("install");
    // 새 워커는 열린 탭을 넘겨받지 않고 기다린다.
    expect(worker.calls.skip).toBe(0);
    expect(await worker.open("/", "navigate")).toContain("one");
    expect(await worker.open("/sessions/ses_1?back=%2F", "navigate")).toContain("one");
    expect(await worker.open("/app.js")).toBe("app one");
    expect(await worker.open(LAZY_FILE)).toBe("katex one");
    expect(worker.fetched).toEqual(["/v/one/katex.js"]);
    // 다 받기 전에는 고를 수 없다. 받는 동안 보던 화면은 그대로다.
    expect(await worker.send("use", "two")).toEqual([{ error: "새 화면을 아직 다 받지 못했습니다." }]);
    const said = await worker.send("prepare", "two");
    expect(said.at(-1)).toEqual({ ok: true });
    expect(said.at(-2)).toMatchObject({ done: said.at(-2)!.total });
    // 두 화면에서 같은 파일은 다시 받지 않는다.
    expect(worker.fetched).toContain("/v/two/app.js");
    expect(worker.fetched).not.toContain("/v/two/font.woff2");
    expect(await worker.open("/", "navigate")).toContain("one");
    expect(await worker.send("use", "two")).toEqual([{ ok: true }]);
    expect(await worker.open("/", "navigate")).toContain("two");
    await worker.send("ok", "two");
    expect(shelves(worker.stores)).toEqual(["relay-web-build-two"]);
    // 인터넷이 없어도 열린다.
    const offline = hosted({ ...site, online: false }, worker.stores);
    expect(await offline.open("/", "navigate")).toContain("two");
  });

  test("받은 파일이 목록과 다르거나 서버에 없는 화면은 고르지 못한다", async () => {
    const one = screen("one"), two = screen("two"), site: Parameters<typeof hosted>[0] = { now: one, kept: [one, two] };
    const worker = hosted(site); await worker.lifecycle("install");
    site.tamper = "/app.js";
    expect((await worker.send("prepare", "two")).at(-1)).toEqual({ error: "새 화면을 다 받지 못했습니다. 인터넷 연결을 확인하세요." });
    expect(shelves(worker.stores)).toEqual(["relay-web-build-one"]);
    expect((await worker.send("prepare", "three")).at(-1)).toEqual({ error: "이 버전의 화면이 서버에 없습니다." });
    expect((await worker.send("prepare", "../one")).at(-1)).toHaveProperty("error");
    expect(await worker.open("/", "navigate")).toContain("one");
  });

  test("새로 고른 화면이 뜨지 않으면 앞 화면으로 돌아가고 까닭을 남긴다", async () => {
    const one = screen("one"), two = screen("two");
    const worker = hosted({ now: one, kept: [one, two] }); await worker.lifecycle("install");
    await worker.send("prepare", "two"); await worker.send("use", "two");
    expect(await worker.open("/", "navigate")).toContain("two");
    // 곧바로 다시 여는 것은 실패가 아니다.
    worker.clock.now += 5_000;
    expect(await worker.open("/", "navigate")).toContain("two");
    worker.clock.now += 20_000;
    expect(await worker.open("/", "navigate")).toContain("one");
    expect(await worker.send("screen")).toEqual([{ pin: expect.objectContaining({ build: "one", confirmed: true, failed: "two" }) }]);
  });

  test("공개 목록과 화면 기록, API는 서비스 워커가 손대지 않는다", async () => {
    const one = screen("one"), worker = hosted({ now: one, kept: [one] }); await worker.lifecycle("install");
    for (const file of ["/releases.json", "/build.json", "/sw-web.js", "/v/one/app.js", "/api/v1/health"]) expect(await worker.open(file)).toBeUndefined();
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
