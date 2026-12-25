import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config";
import { testRemoteConnection } from "@relay/core";
import { RemoteClient } from "../src/remote/client";
import { RemoteSessions } from "../src/remote/sessions";
import { migrate } from "../src/remote/migrate";
import { remoteHandler } from "../src/remote/web";
import { fixture, input, cliAsync, root } from "./helpers";
import { errorBody, RelayError } from "../src/errors";

let f: ReturnType<typeof fixture>;
let server: ReturnType<typeof Bun.serve>;
let unavailable = false, reject = false, slow = false, clockSkew = 0;
/** 느린 서버가 답하지 않고 끄는 시간. 원격 요청의 기본 한도(8초)보다 길다. */
const SLOW_MS = 10_000;
let searchApi = false;
let redirectFrom = "";
let received: { route: string; body: any; key: string | null }[];
let responses: Map<string, unknown>;
beforeEach(() => {
  f = fixture(); clockSkew = 0; unavailable = false; reject = false; slow = false; received = []; responses = new Map(); redirectFrom = "";
  process.env.RELAY_ALLOW_HTTP = "1";
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    // 부른 쪽이 그만둘 때까지 답하지 않는다. 세션 저장소와 요청 목록은 건드리지 않는다.
    if (slow) return new Promise<Response>((answer) => {
      const late = () => answer(new Response(null, { status: 504 }));
      request.signal.addEventListener("abort", late, { once: true });
      setTimeout(late, SLOW_MS);
    });
    if (unavailable) return Response.json({ error: { code: "STORAGE_ERROR", message: "offline" } }, { status: 503 });
    if (new URL(request.url).pathname !== "/api/v1/health" && request.headers.get("Authorization") !== "Bearer test-token") return Response.json({}, { status: 401 });
    const url = new URL(request.url), route = url.pathname;
    const body = request.method === "POST" ? await request.json() as any : undefined;
    const key = request.headers.get("Idempotency-Key");
    if (key && responses.has(key)) return Response.json(responses.get(key));
    received.push({ route, body, key });
    if (route === redirectFrom) return Response.redirect(new URL("/other", request.url).href, 307);
    try {
      if (reject) throw new RelayError("INVALID_ARGUMENT", "bad request");
      let result: unknown;
      if (route === "/api/v1/health") result = { schemaVersion: 1, status: "ok", kind: "relay-remote", apiVersion: 1, appVersion: "test", build: "test", time: new Date(Date.now() + clockSkew).toISOString(), files: true };
      else if (route === "/api/v1/auth/whoami") result = { user: { name: "tester" }, token: { name: "test-token" } };
      else if (route === "/api/v1/devices") result = { items: [{ id: "dev-test", name: "test-device" }] };
      else if (route === "/api/v1/devices/register") result = { device: { id: "dev-test", name: "test-device" }, created: true };
      else if (route === "/api/v1/sessions") result = request.method === "POST" ? f.service.record(body) : f.service.list(Object.fromEntries(url.searchParams));
      else if (route === "/api/v1/sessions/continue") result = f.service.record(body, body.parent.providerSessionId, body.parent.provider);
      else if (route === "/api/v1/sessions/update") result = f.service.update(body.providerSessionId, body.summary, body.provider, body);
      else if (route === "/api/v1/sessions/lookup") result = body.chain ? body.history ? f.service.packet(body.providerSessionId, body.provider, body) : f.service.chain(body.providerSessionId, body.provider) : f.service.show(body.providerSessionId, body.provider, body.history, body);
      else if (route === "/api/v1/sessions/models") result = f.service.models(body.providerSessionId, body.provider, body.models);
      else if (route === "/api/v1/files") result = { schemaVersion: 1, path: url.searchParams.get("path"), name: "root", parent: null, crumbs: [{ name: "서버", path: "/" }], entries: [{ name: "a.txt", path: "/a.txt", kind: "file", size: 6 }], truncated: false };
      else if (route === "/api/v1/files/stat") result = { kind: "file", size: 6, link: false };
      else if (route === "/api/v1/files/content") return new Response("abc", { status: request.headers.has("Range") ? 206 : 200, headers: { "Content-Type": "text/plain", "Content-Range": "bytes 0-2/6" } });
      else if (route === "/api/v1/pcs/dev-other/files") { const at = url.searchParams.get("path")!; result = { schemaVersion: 1, path: at, name: "work", parent: "C:\\", crumbs: [{ name: "C:", path: "C:\\" }, { name: "work", path: at }], entries: [{ name: "a.txt", path: at + "\\a.txt", kind: "file", size: 6 }], truncated: false }; }
      else if (route === "/api/v1/pcs/dev-other/files/content") return new Response("abc", { status: 206, headers: { "Content-Type": "text/html", "Content-Range": "bytes 0-2/6" } });
      else if (route === "/api/v1/pcs/dev-other/git/status") return Response.json({ repo: { path: url.searchParams.get("path"), name: "work", branch: "main" }, files: [{ file: "src/a.ts", change: "modified" }] }, { headers: { ETag: '"g1"' } });
      else if (route === "/api/v1/pcs/dev-other/git/repos") result = { items: [] };
      else if (route === "/api/v1/pcs/dev-other/git/blob") return new Response("png", { headers: { "Content-Type": "image/png" } });
      else if (route === "/api/v1/pcs/dev-other/files/paste") result = { schemaVersion: 1, done: [{ from: body.sources[0], to: body.destination + "\\a.txt" }], failed: [] };
      else if (route === "/api/v1/import") result = { schemaVersion: 1 };
      else if (route === "/api/v1/notes" && request.method === "GET") result = { schemaVersion: 1, revision: 7, items: [
        { id: "remote-folder", kind: "folder", parentId: null, name: "원격 폴더", position: null, createdAt: 1, updatedAt: 1 },
        { id: "remote-note", kind: "note", parentId: "remote-folder", title: "원격 메모", body: "서버에 있는 본문", position: null, createdAt: 2, updatedAt: 3 }] };
      else if (route === "/api/v1/notes/search") {
        // 검색 API를 모르는 옛 서버는 404로 답한다.
        if (!searchApi) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
        result = { schemaVersion: 1, query: body.query, searchMode: "lexical_fallback", fallbackReason: "embedder_offline", modelKey: null, total: 1, items: [{ noteId: "remote-note", title: "원격 메모", path: "원격 폴더", updatedAt: 3,
          docType: "memo", docStatus: null, project: "", score: 1, scores: { keyword: 1 }, terms: ["본문"], staleIndex: false, matches: [{ headingPath: "", lineStart: 1, lineEnd: 1, snippet: "서버에 있는 본문" }] }] };
      }
      else if (route.startsWith("/api/v1/notes/images/")) return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=31536000, immutable", ETag: '"x"' } });
      else result = { schemaVersion: 1, ok: true };
      if (key) responses.set(key, result);
      return Response.json(result);
    } catch (error) { const failure = error as RelayError; return Response.json(errorBody(failure), { status: failure.httpStatus }); }
  } });
});
afterEach(async () => { await server.stop(true); f.close(); delete process.env.RELAY_ALLOW_HTTP; });
function config() { return { ...f.config, mode: "remote" as const, remote: { url: `http://127.0.0.1:${server.port}`, token: "test-token", deviceId: "dev-test" } }; }
function saveConfig() { writeFileSync(path.join(f.dir, "config.json"), JSON.stringify({ schemaVersion: 2, mode: "remote", remote: config().remote, desktop: { autoLaunch: true } })); }

test("v1/v2 설정 호환과 HTTPS·자격 증명 주소 검사", () => {
  saveConfig(); expect(loadConfig(f.dir).remote?.token).toBe("test-token");
  delete process.env.RELAY_ALLOW_HTTP;
  expect(() => loadConfig(f.dir)).toThrow("HTTPS");
  for (const url of ["https://user:password@example.com", "https://example.com?token=x"]) {
    writeFileSync(path.join(f.dir, "config.json"), JSON.stringify({ schemaVersion: 2, mode: "remote", remote: { url, token: "test" } }));
    expect(() => loadConfig(f.dir)).toThrow();
  }
});
test("HTTP 세션 명령이 부모 연결·이력·오류를 보존한다", async () => {
  const service = new RemoteSessions(new RemoteClient(config()));
  await service.record(input("parent"));
  await service.record(input("child"), "parent", "openai");
  await service.update("child", "새 요약", "openai", { status: "working" });
  expect((await service.show("child", "openai", true)).session.summary).toBe("새 요약");
  expect((await service.packet("child")).chain.length).toBe(2);
  expect((await service.chain("child")).items.length).toBe(2);
  expect((await service.list()).page.total).toBe(2);
  await expect(service.show("missing")).rejects.toMatchObject({ code: "SESSION_NOT_FOUND", exitCode: 3 });
  expect(received.filter(row => row.route === "/api/v1/sessions")[0].body.cwd).toBe(root.replaceAll("\\", "/"));
});
test("오프라인 쓰기는 보존하고 같은 키 재시도는 한 번만 반영한다", async () => {
  unavailable = true;
  const queued = await new RemoteSessions(new RemoteClient(config(), 100)).record(input("queued"));
  expect(queued).toMatchObject({ queued: true });
  const client = new RemoteClient(config());
  const name = client.list().pending[0];
  const raw = readFileSync(path.join(f.dir, "outbox", name), "utf8");
  expect(raw).not.toContain("test-token");
  unavailable = false;
  const payload = JSON.parse(raw);
  await client.json(payload.route, payload.body, payload.key); // 서버 응답 뒤 소비자가 죽은 경우
  expect((await client.flush()).sent).toBe(1);
  expect(f.service.show("queued", "openai", true).updates!.length).toBe(1);
  expect(client.list().pending).toHaveLength(0);
});
test("영구 오류는 failed로, 다른 목적지 요청은 원래 대기열에 남는다", async () => {
  reject = true;
  const client = new RemoteClient(config());
  await expect(client.write("/api/v1/sessions", input("bad"))).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  expect(client.list().failed).toHaveLength(1);
  reject = false;
  client.enqueue("/api/v1/sessions", input("old"));
  const other = new RemoteClient({ ...config(), remote: { ...config().remote, token: "other" } });
  expect((await other.flush()).sent).toBe(0);
  expect(other.list().pending).toHaveLength(1);
});
test("실제 CLI와 훅은 원격 HTTP를 사용하고, 서버가 느리면 훅은 답을 기다리지 않고 대기열에 넣는다", async () => {
  saveConfig();
  const result = await cliAsync(f.dir, ["record", "--provider", "openai", "--agent", "codex", "--session-id", "cli", "--summary", "CLI"]);
  expect(result.code).toBe(0); expect(result.data.session.providerSessionId).toBe("cli");
  slow = true;
  const started = Date.now();
  const child = Bun.spawn([process.execPath, path.join(root, "src/index.ts"), "hook", "codex", "--data-dir", f.dir], { env: { ...process.env, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify({ session_id: "hook", cwd: root })); child.stdin.end();
  const [out] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(JSON.parse(out).hookSpecificOutput).toBeDefined();
  // 훅은 1.5초만 기다린다. 프로세스를 띄우는 시간이 붙으므로 기본 한도까지 기다리지 않았는지만 본다.
  expect(Date.now() - started).toBeLessThan(7000);
  expect(new RemoteClient(config()).list().pending.length).toBeGreaterThan(0);
});
test("relay memo는 원격 모드에서 원격 서버의 메모를 읽는다", async () => {
  saveConfig();
  const found = await cliAsync(f.dir, ["memo", "--find", "remote-note"]);
  expect(found.code).toBe(0);
  expect(found.data).toMatchObject({ revision: 7, item: { id: "remote-note", body: "서버에 있는 본문" }, path: [{ id: "remote-folder", name: "원격 폴더" }] });
  // 메모와 함께 문서 정보(유형·상태)도 원격 서버에서 읽는다. 문서 정보를 모르는 서버여도 메모는 보인다.
  expect(received.slice(-2).map((item) => item.route)).toEqual(["/api/v1/notes", "/api/v1/notes/meta"]);
  // 검색은 원격 서버의 검색 API에 맡긴다. 읽기 요청이라 멱등 키를 붙이지 않는다.
  searchApi = true;
  const ranked = await cliAsync(f.dir, ["memo", "--search", "본문"]);
  expect(ranked.data).toMatchObject({ searchMode: "lexical_fallback", fallbackReason: "embedder_offline", items: [{ id: "remote-note", label: "원격 메모", noteId: "remote-note", matches: [{ snippet: "서버에 있는 본문" }] }] });
  expect(received.at(-1)).toMatchObject({ route: "/api/v1/notes/search", body: { query: "본문", mode: "hybrid", limit: 10 }, key: null });
  // 옛 서버(검색 API 없음)면 메모를 받아 글자 그대로 찾는다.
  searchApi = false;
  expect((await cliAsync(f.dir, ["memo", "--search", "본문"])).data.items.map((hit: { id: string }) => hit.id)).toEqual(["remote-note"]);
  expect((await cliAsync(f.dir, ["memo", "--search", "본문", "--mode", "exact"])).data).toMatchObject({ total: 1, items: [{ id: "remote-note", lines: ["서버에 있는 본문"] }] });
  unavailable = true;
  expect((await cliAsync(f.dir, ["memo", "--list"])).code).not.toBe(0);
});
test("웹은 출처 검사를 유지하며 원격 파일 경로·Range·로컬 health를 보존한다", async () => {
  const handler = remoteHandler(config(), () => Response.json({ local: true }));
  const request = (route: string, init: RequestInit = {}) => handler(new Request("http://127.0.0.1:7474" + route, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  expect((await request("/api/v1/sessions", { method: "POST", headers: { origin: "https://evil.test", "Content-Type": "application/json" }, body: "{}" })).status).toBe(403);
  const listing = await (await request("/api/v1/files?path=remote%3A%2F")).json();
  expect(listing.entries[0].path).toBe("remote:/a.txt"); expect(listing.crumbs[0].path).toBe("remote:/");
  const response = await request("/api/v1/files/content?path=remote%3A%2Fa.txt", { headers: { Range: "bytes=0-2" } });
  expect(response.status).toBe(206); expect(response.headers.get("Content-Range")).toBe("bytes 0-2/6");
  expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  const health = await (await request("/api/v1/health")).text();
  expect(health).toContain('"mode":"remote"'); expect(health).not.toContain("test-token");
});
test("다른 PC의 파일은 그 PC로 중계하고 경로에 출처를 남긴다", async () => {
  const handler = remoteHandler(config(), () => Response.json({ local: true }));
  const request = (route: string, body?: unknown, headers: Record<string, string> = {}) => handler(new Request("http://127.0.0.1:7474" + route, body === undefined ? { headers: { host: "127.0.0.1:7474", ...headers } }
    : { method: "POST", headers: { host: "127.0.0.1:7474", origin: "http://127.0.0.1:7474", "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const at = (target: string) => "peer:dev-other/" + target;
  const listing = await (await request("/api/v1/files?path=" + encodeURIComponent(at("C:\\work")))).json();
  expect(listing).toMatchObject({ path: at("C:\\work"), parent: at("C:\\"), entries: [{ name: "a.txt", path: at("C:\\work\\a.txt") }] });
  expect(listing.crumbs[0].path).toBe(at("C:\\"));
  // 활성 콘텐츠는 이 화면의 출처에서 실행되지 않게 격리한다.
  const content = await request("/api/v1/files/content?path=" + encodeURIComponent(at("C:\\work\\a.html")), undefined, { Range: "bytes=0-2" });
  expect(content.status).toBe(206); expect(content.headers.get("Content-Security-Policy")).toContain("sandbox");
  const pasted = await (await request("/api/v1/files/paste", { sources: [at("C:\\work\\a.txt")], destination: at("C:\\out"), mode: "copy" })).json();
  expect(received.at(-1)).toEqual({ route: "/api/v1/pcs/dev-other/files/paste", key: null, body: { sources: ["C:\\work\\a.txt"], destination: "C:\\out", mode: "copy" } });
  expect(pasted.done).toEqual([{ from: at("C:\\work\\a.txt"), to: at("C:\\out\\a.txt") }]);
  const sent = received.length;
  // 이 PC·원격 서버·또 다른 PC와 섞인 붙여넣기와 Windows 연동은 어디로도 보내지 않는다.
  for (const destination of ["C:\\out", "remote:/out", "peer:dev-third/C:\\out"]) expect((await request("/api/v1/files/paste", { sources: [at("C:\\work\\a.txt")], destination, mode: "copy" })).status).toBe(403);
  expect((await request("/api/v1/files/open", { path: at("C:\\work\\a.txt"), action: "open" })).status).toBe(403);
  expect(received.length).toBe(sent);
  // 그 PC의 이름과 실제 작업 폴더. 다른 사이트에서 부르면 막고, 그 밖의 PC 채팅 경로는 중계하지 않는다.
  expect((await request("/api/v1/pcs")).status).toBe(200);
  expect((await request("/api/v1/pcs/dev-other/chats/spaces")).status).toBe(200);
  expect((await request("/api/v1/pcs/dev-other/files/places")).status).toBe(200);
  expect(received.slice(sent).map((item) => item.route)).toEqual(["/api/v1/pcs", "/api/v1/pcs/dev-other/chats/spaces", "/api/v1/pcs/dev-other/files/places"]);
  expect((await request("/api/v1/pcs", undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(await (await request("/api/v1/pcs/dev-other/chats")).json()).toEqual({ local: true });
});
test("Git은 이 PC의 저장소를 이 PC가 답하고, 다른 PC의 저장소는 그 PC로 보낸다", async () => {
  const here: { route: string; body: unknown }[] = [];
  const handler = remoteHandler(config(), async (request) => { here.push({ route: new URL(request.url).pathname, body: request.method === "POST" ? await request.json() : null }); return Response.json({ local: true }); });
  const request = (route: string, body?: unknown, headers: Record<string, string> = {}) => handler(new Request("http://127.0.0.1:7474/api/v1/git/" + route, body === undefined ? { headers: { host: "127.0.0.1:7474", ...headers } }
    : { method: "POST", headers: { host: "127.0.0.1:7474", origin: "http://127.0.0.1:7474", "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
  const other = "peer:dev-other/C:\\work", q = encodeURIComponent;
  expect(await (await request("status?path=" + q("C:\\work"))).json()).toEqual({ local: true });
  expect(await (await request("repos", { paths: ["C:\\work"] })).json()).toEqual({ local: true });
  expect(here).toEqual([{ route: "/api/v1/git/status", body: null }, { route: "/api/v1/git/repos", body: { paths: ["C:\\work"] } }]); expect(received).toHaveLength(0);
  // 저장소의 경로에만 그 PC를 붙인다. 파일과 브랜치의 이름은 그대로다.
  const status = await request("status?path=" + q(other)); expect(status.headers.get("etag")).toBe('"g1"');
  expect(await status.json()).toEqual({ repo: { path: other, name: "work", branch: "main" }, files: [{ file: "src/a.ts", change: "modified" }] });
  await request("repos", { paths: [other] }); expect(received.at(-1)).toEqual({ route: "/api/v1/pcs/dev-other/git/repos", key: null, body: { paths: ["C:\\work"] } });
  const image = await request(`blob?path=${q(other)}&blob=${"a".repeat(40)}&type=image/png`); expect([image.headers.get("content-type"), image.headers.get("content-security-policy")]).toEqual(["image/png", "default-src 'none'; sandbox"]);
  const sent = received.length, asked = here.length;
  expect((await request("status?path=" + q("remote:/work"))).status).toBe(400);
  for (const [body, headers] of [[{ paths: [other, "C:\\work"] }, {}], [{ paths: ["C:\\work"] }, { origin: "https://evil.test" }]] as const) expect((await request("repos", body, headers)).status).toBe(403);
  expect((await request("status?path=" + q("C:\\work"), undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect([received.length, here.length]).toEqual([sent, asked]);
});
test("일반 자료를 이 PC에 두어도 다른 PC에는 채팅의 중앙 서버로 닿는다", async () => {
  const central = config().remote;
  const local = { ...central, url: "http://127.0.0.1:1", local: true };
  const handler = (chat?: typeof central) => remoteHandler({ ...config(), remote: local, ...(chat ? { chat } : {}) }, () => Response.json({ local: true }));
  const request = new Request("http://127.0.0.1:7474/api/v1/pcs", { headers: { host: "127.0.0.1:7474" } });
  expect((await handler(central)(request.clone())).status).toBe(200);
  expect((await handler(local)(request.clone())).status).toBe(404);
});
test("웹은 메모 그림 올리기·보기를 원격 서버로 중계하고 보관·격리 헤더를 지킨다", async () => {
  const handler = remoteHandler(config(), () => Response.json({ local: true }));
  const request = (route: string, init: RequestInit = {}) => handler(new Request("http://127.0.0.1:7474" + route, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  const upload = await request("/api/v1/notes/images", { method: "POST", body: JSON.stringify({ data: "iVBORw==" }),
    headers: { origin: "http://127.0.0.1:7474", "sec-fetch-site": "same-origin", "Content-Type": "application/json" } });
  expect(upload.status).toBe(200);
  expect(received.at(-1)).toMatchObject({ route: "/api/v1/notes/images", body: { data: "iVBORw==" } });
  // 저장 묶음(8MB)보다 큰 그림 본문도 받는다(16MB까지).
  const big = await request("/api/v1/notes/images", { method: "POST", body: JSON.stringify({ data: "A".repeat(9 * 1024 * 1024) }),
    headers: { origin: "http://127.0.0.1:7474", "sec-fetch-site": "same-origin", "Content-Type": "application/json" } });
  expect(big.status).toBe(200);
  const image = await request(`/api/v1/notes/images/${"a".repeat(64)}`, { headers: { "sec-fetch-site": "same-origin" } });
  expect(image.status).toBe(200);
  expect(image.headers.get("Content-Type")).toBe("image/png");
  expect(image.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
  expect(image.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  expect((await request(`/api/v1/notes/images/${"a".repeat(64)}`, { headers: { "sec-fetch-site": "same-site" } })).status).toBe(403);
  // 주소 꼴이 틀리면 원격으로 보내지 않고 로컬 처리로 넘긴다.
  expect(await (await request("/api/v1/notes/images/not-a-hash")).json()).toEqual({ local: true });
});
test("일정 관리(Tasks·보드·일정·잔디)는 원격 모드에서 원격 서버로 중계한다", async () => {
  const handler = remoteHandler(config(), () => Response.json({ local: true }));
  const request = (route: string, init: RequestInit = {}) => handler(new Request("http://127.0.0.1:7474" + route, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  const write = { origin: "http://127.0.0.1:7474", "sec-fetch-site": "same-origin", "Content-Type": "application/json" };
  for (const route of ["/api/v1/tasks", "/api/v1/board", "/api/v1/events", "/api/v1/holidays/sync"]) {
    expect(await (await request(route, { method: "POST", body: JSON.stringify({ upserts: [], deletes: [] }), headers: write })).json()).toEqual({ schemaVersion: 1, ok: true });
    expect(received.at(-1)).toMatchObject({ route, body: { upserts: [], deletes: [] } });
  }
  for (const route of ["/api/v1/tasks?provider=anthropic", "/api/v1/holidays?year=2026", "/api/v1/activity?tz=Asia%2FSeoul", "/api/v1/activity/day?date=2026-11-09"]) {
    expect(await (await request(route)).json()).toEqual({ schemaVersion: 1, ok: true });
  }
  // 다른 출처의 쓰기는 원격으로 보내기 전에 막는다.
  expect((await request("/api/v1/tasks", { method: "POST", body: "{}", headers: { ...write, origin: "https://evil.test" } })).status).toBe(403);
});
test("출처 간 붙여넣기는 로컬에 스트리밍하고 성공 뒤에만 이동 원본을 지운다", async () => {
  const handler = remoteHandler(config(), () => new Response(null, { status: 404 }));
  const response = await handler(new Request("http://127.0.0.1:7474/api/v1/files/paste", { method: "POST", headers: { host: "127.0.0.1:7474", origin: "http://127.0.0.1:7474", "Content-Type": "application/json" }, body: JSON.stringify({ sources: ["remote:/a.txt"], destination: f.dir, mode: "copy" }) }));
  const result = await response.json(); expect(result.done).toHaveLength(1);
  expect(readFileSync(path.join(f.dir, "a.txt"), "utf8")).toBe("abc");
  expect(received.some(row => row.route === "/api/v1/files/delete")).toBe(false);
});
test("이전 미리 보기는 쓰지 않고 실행은 원본 DB와 이력을 보존한다", async () => {
  f.service.record(input("migrate"));
  const preview = await migrate(config(), true);
  expect(preview.counts.sessions).toBe(1); expect(received).toHaveLength(0);
  await migrate(config(), false);
  expect(received.filter(row => row.route === "/api/v1/import")).toHaveLength(3);
  expect(existsSync(f.config.databasePath)).toBe(true);
  expect(f.service.show("migrate", "openai", true).updates).toHaveLength(1);
});

test("연결 검사에서 인증과 기기 등록 요청은 다른 경로로 따라가지 않는다", async () => {
  for (const route of ["/api/v1/auth/whoami", "/api/v1/devices/register"]) {
    redirectFrom = route;
    const result = await testRemoteConnection({ url: config().remote.url, token: "test-token", deviceName: "test-device" }, { allowHttp: true });
    expect(result.ok).toBe(false);
    expect(received.at(-1)?.route).toBe(route);
  }
});

test("원격 토큰 갱신은 같은 계정의 기기만 재사용하고 새 기기를 등록하지 않는다", async () => {
  const check = (existingDeviceId: string) => testRemoteConnection({ url: config().remote.url, token: "test-token", deviceName: "test-device", existingDeviceId }, { allowHttp: true });
  expect((await check("dev-test")).device).toEqual({ id: "dev-test", name: "test-device", created: false });
  expect((await check("dev-other")).ok).toBe(false);
  expect(received.some(row => row.route === "/api/v1/devices/register")).toBe(false);
});

test("PC 시각 차이는 연결을 차단하지 않고 경고한다", async () => {
  clockSkew = 10 * 60_000;
  const result = await testRemoteConnection({ url: config().remote.url, token: "test-token", deviceName: "test-device" }, { allowHttp: true, platform: "win32" });
  expect(result.ok).toBe(true);
  expect(result.steps.find(step => step.id === "clock")?.state).toBe("warn");
});
