import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { handler, startServer } from "../src/web/server";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { RelayError } from "../src/errors";
import { fixture, input } from "./helpers";
import { IMAGE_GRACE_MS, NoteStore } from "../src/notes/notes.store";
import { HOOK_SUMMARY } from "../src/session/session.service";
import { CalculatorStore, MAX_HISTORY } from "../src/calculator/calculator.store";

describe("Local read-only HTTP API", () => {
  let f: ReturnType<typeof fixture>;
  let request: (url: string, init?: RequestInit) => Promise<Response>;
  beforeEach(() => {
    f = fixture(); const handle = handler(f.service, f.config);
    request = async (url, init = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  });
  afterEach(() => f.close());

  test("health, DTO contract, internal IDs, parent, children and history", async () => {
    const health = await (await request("/api/v1/health")).json(); expect(health.databasePath).toBe(f.config.databasePath);
    // 모든 응답이 서버 PID를 알려 준다. relay web --close가 이 값으로 끝낼 서버를 찾는다.
    expect((await request("/api/v1/health")).headers.get("Relay-Pid")).toBe(String(process.pid));
    expect((await request("/missing")).headers.get("Relay-Pid")).toBe(String(process.pid));
    // 화면 빌드 식별자는 HTML과 health가 같다. 열린 화면은 둘이 달라지면(서버가 새 빌드로 다시 뜨면) 스스로 새로 고친다.
    expect(health.build).toMatch(/^[0-9a-z]+$/);
    for (const page of ["/", "/sessions/any"]) expect(await (await request(page)).text()).toContain(`<meta name="relay-build" content="${health.build}">`);
    const a = f.service.record(input("provider-a")).session;
    f.service.update("provider-a", "다음 대화에 필요한 맥락");
    const child = f.service.record(input("provider-b", { provider: "anthropic", agent: "claude-code" }), "provider-a").session;
    const list = await (await request("/api/v1/sessions?provider=anthropic")).json();
    expect(list.schemaVersion).toBe(1); expect(list.items[0].id).toBe(child.id); expect(list.page.total).toBe(1);
    const detail = await (await request(`/api/v1/sessions/${child.id}`)).json(); expect(detail.parentSession.id).toBe(a.id);
    expect(detail.session.createdAt).toBeString(); expect(detail.session.endedAt).toBeNull();
    for (const row of [detail.session, list.items[0]]) {
      expect(row).not.toHaveProperty("startedAt");
      expect(row.status).toBeNull(); expect(row.pinned).toBe(false); expect(row.git).toBeNull();
    }
    expect((await (await request(`/api/v1/sessions/${a.id}/children?limit=1`)).json()).items[0].id).toBe(child.id);
    const history = await (await request(`/api/v1/sessions/${a.id}/updates?offset=1`)).json();
    expect(history.items[0].sequence).toBe(1);
    expect(history.items[0].summary).toBe(a.summary);
    expect(history.items[0]).not.toHaveProperty("type");
    expect((await request("/api/v1/sessions/provider-a")).status).toBe(404);
    expect((await request(`/api/v1/sessions/${a.id}`)).headers.get("Cache-Control")).toBe("no-store");
  });

  test("invalid filters, duplicate/unknown params and unknown routes are explicit errors", async () => {
    for (const query of ["nope=1", "status=bad", "limit=0", "offset=-1", "limit=101", "provider=x&provider=y", "cwd=relative", "limit=2.5"]) {
      const response = await request(`/api/v1/sessions?${query}`); expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
    expect((await request("/api/v1/health?q=x")).status).toBe(400);
    expect((await request("/api/v1/nope")).status).toBe(404);
    expect((await request("/api/v1/sessions/%ZZ")).status).toBe(400);
    expect((await request("/api/v1/sessions/absent")).status).toBe(404);
  });

  test("loopback Host, same Origin and Fetch-Site checks apply to API and static assets", async () => {
    for (const endpoint of ["/", "/app.js", "/api/v1/sessions"]) {
      const denied: Record<string, string>[] = [{ host: "evil.example:7474" }, { host: "[" }, { origin: "https://evil.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }, { host: "127.0.0.1:7475" }];
      for (const headers of denied) {
        expect((await request(endpoint, { headers })).status).toBe(403);
      }
      expect((await request(endpoint, { headers: { origin: "http://127.0.0.1:7474" } })).status).toBe(200);
      expect((await request(endpoint, { headers: { host: "localhost:7474", origin: "http://localhost:7474" } })).status).toBe(200);
      expect((await request(endpoint)).headers.has("Access-Control-Allow-Origin")).toBe(false);
      expect((await request(endpoint)).headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect((await request(endpoint)).headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
      // 유튜브 창은 localhost 출처의 플레이어 래퍼(iframe)·oEmbed만 바깥에서 받는다. 그림은 GitHub Markdown처럼 https 주소도 받지만 스크립트·인라인 스타일은 막는다.
      expect((await request(endpoint)).headers.get("Content-Security-Policy")).toContain("frame-src 'self' http://localhost:7474");
      expect((await request(endpoint)).headers.get("Content-Security-Policy")).toContain("img-src 'self' blob: https:;");
      expect((await request(endpoint)).headers.get("Content-Security-Policy")).toContain("script-src 'self'; style-src 'self';");
      expect((await request(endpoint)).headers.get("Content-Security-Policy")).toContain("connect-src 'self' https://www.youtube.com");
    }
  });

  test("youtube player wrapper: localhost-origin page that embeds only the nocookie player", async () => {
    // 127.0.0.1 화면이 localhost 래퍼를 iframe으로 넣으면 브라우저가 cross-site로 표시하므로 이 경로만 허용한다.
    const page = await request("/youtube/player?v=dQw4w9WgXcQ&list=PLabc&start=65", { headers: { host: "localhost:7474", "sec-fetch-site": "cross-site" } });
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("Content-Security-Policy")).toBe("default-src 'none'; frame-src https://www.youtube-nocookie.com; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors http://127.0.0.1:7474 http://localhost:7474");
    expect(page.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(page.headers.get("Relay-Pid")).toBe(String(process.pid));
    const html = await page.text();
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&amp;rel=0&amp;playsinline=1&amp;list=PLabc&amp;start=65"');
    expect(html).not.toContain("<script");
    expect(await (await request("/youtube/player?list=PLabc")).text()).toContain("/embed/videoseries?autoplay=1&amp;rel=0&amp;playsinline=1&amp;list=PLabc");
    for (const query of ["", "?v=short", "?v=dQw4w9WgXcQ&start=0", "?v=dQw4w9WgXcQ&x=1", "?v=dQw4w9WgXcQ&v=dQw4w9WgXcQ", "?list=a", "?v=%22%3E%3Cscript%3E"]) {
      expect((await request(`/youtube/player${query}`)).status, query).toBe(400);
    }
    expect((await request("/api/v1/health", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await request("/youtube/player?v=dQw4w9WgXcQ", { headers: { host: "evil.example:7474" } })).status).toBe(403);
    expect((await request("/youtube/player?v=dQw4w9WgXcQ", { method: "POST" })).status).toBe(405);
  });

  test("no mutations or arbitrary static files; detail URL reload serves HTML", async () => {
    for (const method of ["POST", "PATCH", "DELETE", "PUT", "OPTIONS", "HEAD"]) expect((await request("/api/v1/sessions", { method })).status).toBe(405);
    for (const path of ["/relay.db", "/config.json", "/src/index.ts", "/..%2frelay.db", "/api/v1/execute"]) expect((await request(path)).status).toBe(404);
    const html = await request("/sessions/ses_example"); expect(html.status).toBe(200);
    expect(await html.text()).toContain('<html lang="ko">');
    expect(f.service.list().page.total).toBe(0);
  });

  test("installed-app assets: manifest, service worker and app icons come from the executable", async () => {
    const html = await (await request("/")).text();
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    const response = await request("/manifest.webmanifest");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/manifest+json; charset=utf-8");
    const manifest = await response.json();
    expect(manifest).toMatchObject({ id: "/", name: "Relay", short_name: "Relay", start_url: "/", scope: "/", display: "standalone", lang: "ko" });
    expect(manifest.display_override).toEqual(["window-controls-overlay"]);
    expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes).sort()).toEqual(["192x192", "512x512"]);
    for (const icon of manifest.icons as { src: string; sizes: string; type: string }[]) {
      const image = await request(icon.src);
      expect(image.status).toBe(200); expect(image.headers.get("Content-Type")).toBe(icon.type);
      // PNG IHDR의 가로·세로가 매니페스트에 적은 크기와 같아야 브라우저가 설치 아이콘으로 쓴다.
      const header = new DataView(await image.arrayBuffer());
      expect(`${header.getUint32(16)}x${header.getUint32(20)}`).toBe(icon.sizes);
    }
    // 휴대폰 설치 안내는 같은 앱을 전체화면으로 여는 매니페스트를 쓴다.
    const page = await request("/mobile/install");
    expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toContain('<link rel="manifest" href="/mobile.webmanifest">');
    const mobile = await (await request("/mobile.webmanifest")).json();
    expect(mobile).toMatchObject({ id: "/", short_name: "Relay", start_url: "/", scope: "/", display: "standalone", background_color: "#101114" });
    expect(mobile.display_override).toBeUndefined();
    // 휴대폰은 공용 B4 Azure에 마스크용 아이콘도 제공한다.
    const mobileIcons = mobile.icons as { src: string; sizes: string; purpose?: string }[];
    expect(mobileIcons.map((icon) => `${icon.purpose} ${icon.sizes} ${icon.src}`)).toEqual([
      "any 192x192 /icons/mobile/app-192.png", "any 512x512 /icons/mobile/app-512.png",
      "maskable 192x192 /icons/mobile/maskable-192.png", "maskable 512x512 /icons/mobile/maskable-512.png",
    ]);
    for (const icon of mobileIcons) {
      const image = await request(icon.src);
      expect(image.headers.get("Content-Type")).toBe("image/png");
      const header = new DataView(await image.arrayBuffer());
      expect(`${header.getUint32(16)}x${header.getUint32(20)}`).toBe(icon.sizes);
    }
    expect(await (await request("/mobile/install")).text()).toContain('<link rel="apple-touch-icon" href="/icons/mobile/apple-touch-180.png">');
    for (const src of ["/icons/mobile/apple-touch-180.png", "/icons/mobile/badge-96.png", "/icons/apple-touch-180.png", "/icons/maskable-192.png"]) expect((await request(src)).headers.get("Content-Type")).toBe("image/png");
    expect(manifest.icons).toEqual(mobileIcons.filter((icon) => icon.purpose === "any"));
    for (const route of ["/", "/mobile/install", "/dock"]) expect(await (await request(route)).text()).toContain('rel="icon" href="/icons/b4.svg"');
    const logo = await (await request("/icons/b4.svg")).text();
    expect(logo).toContain("#143ED7");
    expect(logo).toContain("#66D9FF");
    expect(await (await request("/icon.svg")).text()).toBe(logo);
    const ico = new DataView(await (await request("/favicon.ico")).arrayBuffer());
    expect(ico.getUint16(2, true)).toBe(1);
    expect(Array.from({ length: ico.getUint16(4, true) }, (_, i) => ico.getUint8(6 + 16 * i) || 256)).toEqual([256, 64, 48, 32, 24, 16]);
    const worker = await request("/sw.js");
    expect(worker.status).toBe(200);
    expect(worker.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(worker.headers.get("Cache-Control")).toBe("no-store");
    // 서비스 워커가 미리 담는 셸은 모두 서버가 실제로 내주는 자산이어야 한다.
    const shell: string[] = JSON.parse(/const SHELL = (\[[^\]]+\])/.exec(await worker.text())![1]);
    for (const path of shell) expect((await request(path)).status).toBe(200);
    expect(shell.some((path) => path.startsWith("/api/"))).toBe(false);
  });

  test("schema changes and busy errors produce structured 503, not empty data", async () => {
    f.db.exec("PRAGMA user_version=99");
    expect((await request("/api/v1/health")).status).toBe(503);
    const mismatch = await request("/api/v1/sessions"); expect((await mismatch.json()).error.code).toBe("SCHEMA_MISMATCH");
    const original = f.service.list;
    f.service.list = () => { throw new RelayError("DB_BUSY", "잠금", 5, 503); };
    const busy = await request("/api/v1/sessions"); expect(busy.status).toBe(503); expect(busy.headers.get("Retry-After")).toBe("3");
    f.service.list = original;
  });

  test("server actually binds loopback, reads live changes, has readonly DB and rejects port reuse", async () => {
    const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") });
    const port = reservation.port!; await reservation.stop(true);
    const config = loadConfig(f.dir, String(port)); const running = startServer(config);
    try {
      const readonly = openDatabase(config, true);
      try { expect(() => readonly.exec("DELETE FROM sessions")).toThrow(); } finally { readonly.close(); }
      expect(running.server.hostname).toBe("127.0.0.1");
      let duplicate: ReturnType<typeof startServer> | undefined;
      try { expect(() => { duplicate = startServer(config); }).toThrow("포트가 사용 중"); }
      finally { await duplicate?.stop(); }
      const s = f.service.record(input("live")).session;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${s.id}`);
      expect((await response.json()).session.providerSessionId).toBe("live");
      f.service.update("live", "실시간 갱신");
      expect((await (await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${s.id}`)).json()).session.summary).toBe("실시간 갱신");
    } finally { await running.stop(); }
  });

  test("chain endpoint, declared-state and pin filters", async () => {
    const origin = f.service.record(input("root", { status: "done" })).session;
    const child = f.service.record(input("child", { provider: "anthropic", agent: "claude-code", status: "handoff" }), "root").session;
    f.service.pin("child", true);
    const chain = await (await request(`/api/v1/sessions/${child.id}/chain`)).json();
    expect(chain.schemaVersion).toBe(1); expect(chain.sessionId).toBe(child.id); expect(chain.truncated).toBe(false);
    expect(chain.items.map((n: { id: string; depth: number; current: boolean }) => [n.id, n.depth, n.current])).toEqual([[origin.id, 0, false], [child.id, 1, true]]);
    expect((await request(`/api/v1/sessions/${child.id}/chain?limit=1`)).status).toBe(400);
    expect((await request("/api/v1/sessions/absent/chain")).status).toBe(404);
    const ids = async (query: string) => (await (await request(`/api/v1/sessions?${query}`)).json()).items.map((s: { id: string }) => s.id);
    expect(await ids("status=handoff")).toEqual([child.id]);
    expect(await ids("pinned=1")).toEqual([child.id]);
    expect(await ids("pinned=false")).toEqual([origin.id]);
    expect((await request("/api/v1/sessions?pinned=maybe")).status).toBe(400);
    const detail = await (await request(`/api/v1/sessions/${child.id}`)).json();
    expect(detail.session.status).toBe("handoff"); expect(detail.session.pinned).toBe(true);
    expect(detail.parentSession.agent).toBe("codex"); expect(detail.parentSession.status).toBe("done");
    expect((await (await request(`/api/v1/sessions/${child.id}/updates`)).json()).items[0].status).toBe("handoff");
  });

});

describe("Notes API: the only write the web server accepts", () => {
  let f: ReturnType<typeof fixture>;
  let send: (url: string, init?: RequestInit) => Promise<Response>;
  const origin = "http://127.0.0.1:7474";
  const post = (body: unknown, headers: Record<string, string> = {}) => send("/api/v1/notes", {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
  });
  const list = async () => (await send("/api/v1/notes")).json() as Promise<{ revision: number; items: Array<Record<string, unknown>> }>;
  beforeEach(() => {
    f = fixture(); const handle = handler(f.service, f.config, { notes: new NoteStore(f.db) });
    send = async (url, init = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  });
  afterEach(() => f.close());

  test("lists, saves a batch, answers 304 while nothing changed and cascades folder deletion", async () => {
    const empty = await send("/api/v1/notes");
    expect(await empty.json()).toEqual({ schemaVersion: 1, revision: 0, items: [] });
    expect(empty.headers.get("ETag")).toBe('"0"');
    expect((await send("/api/v1/notes", { headers: { "if-none-match": '"0"' } })).status).toBe(304);
    const saved = await post({ upserts: [
      { id: "f1", kind: "folder", parentId: null, name: "  업무  ", createdAt: 1, updatedAt: 1 },
      { id: "n1", kind: "note", parentId: "f1", title: "회의", body: "# 제목\n\n- [ ] 할 일", createdAt: 2, updatedAt: 3 },
      { id: "n2", kind: "note", parentId: null, title: "", body: "최상위", createdAt: 4, updatedAt: 4 },
    ], deletes: [] });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ schemaVersion: 1, revision: 1 });
    const after = await list();
    expect(after.revision).toBe(1);
    expect(after.items).toEqual([
      { id: "f1", kind: "folder", parentId: null, name: "업무", position: null, createdAt: 1, updatedAt: 1 },
      { id: "n1", kind: "note", parentId: "f1", title: "회의", body: "# 제목\n\n- [ ] 할 일", position: null, createdAt: 2, updatedAt: 3 },
      { id: "n2", kind: "note", parentId: null, title: "", body: "최상위", position: null, createdAt: 4, updatedAt: 4 },
    ]);
    expect((await send("/api/v1/notes", { headers: { "if-none-match": '"0"' } })).status).toBe(200);
    // 고치기는 같은 id로 다시 보낸다. 폴더를 지우면 안의 메모도 지운다.
    expect((await post({ upserts: [{ id: "n2", kind: "note", parentId: null, title: "고침", body: "", createdAt: 4, updatedAt: 9 }], deletes: ["f1"] })).status).toBe(200);
    expect((await list()).items).toEqual([{ id: "n2", kind: "note", parentId: null, title: "고침", body: "", position: null, createdAt: 4, updatedAt: 9 }]);
    // 끌어 정한 순서(position)는 그대로 남고, 다시 보내면 바뀐다.
    expect((await post({ upserts: [{ id: "n2", kind: "note", parentId: null, title: "고침", body: "", position: -1.5, createdAt: 4, updatedAt: 9 }], deletes: [] })).status).toBe(200);
    expect((await list()).items[0].position).toBe(-1.5);
    expect((await post({ upserts: [{ id: "n2", kind: "note", parentId: null, title: "고침", body: "", position: 3, createdAt: 4, updatedAt: 9 }], deletes: [] })).status).toBe(200);
    expect((await list()).items[0].position).toBe(3);
    // 세션은 그대로이고 세션 쪽 쓰기는 여전히 막혀 있다.
    const blocked = await send("/api/v1/sessions", { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    expect(blocked.status).toBe(405); expect(blocked.headers.get("Allow")).toBe("GET");
    const put = await send("/api/v1/notes", { method: "PUT", headers: { origin, "content-type": "application/json" }, body: "{}" });
    expect(put.status).toBe(405); expect(put.headers.get("Allow")).toBe("GET, POST");
  });

  test("only accepts JSON posted by the same-origin screen and rejects malformed batches without writing", async () => {
    const batch = { upserts: [{ id: "n1", kind: "note", parentId: null, title: "t", body: "b" }], deletes: [] };
    const cases: Array<[Record<string, string>, number]> = [
      [{ origin: "" }, 403],
      [{ origin: "http://evil.example" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
      [{ "sec-fetch-site": "same-site" }, 403],
      [{ "content-type": "text/plain" }, 415],
      [{ "content-type": "application/x-www-form-urlencoded" }, 415],
    ];
    for (const [headers, status] of cases) {
      const response = await post(batch, headers);
      expect(response.status, JSON.stringify(headers)).toBe(status);
    }
    expect((await post(batch, { host: "evil.example:7474" })).status).toBe(403);
    for (const bad of ["{", "[]", { upserts: "x" }, { upserts: [{ id: "a b", kind: "note" }] }, { upserts: [{ id: "a", kind: "page" }] },
      { upserts: [{ id: "a", kind: "note", body: "x".repeat(200_001) }] }, { upserts: [{ id: "a", kind: "folder", parentId: "a" }] }, { deletes: [1] },
      { upserts: [{ id: "a", kind: "note", position: "1" }] }, { upserts: [{ id: "a", kind: "folder", position: [] }] }]) {
      const response = await post(bad);
      expect(response.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
    expect((await post({}, { "content-length": String(9 * 1024 * 1024) })).status).toBe(413);
    expect((await list()).revision).toBe(0);
  });

  test("keeps the tree valid: missing or note parents and folder cycles fall back to the top level", async () => {
    await post({ upserts: [
      { id: "a", kind: "folder", parentId: "b", name: "가" },
      { id: "b", kind: "folder", parentId: "a", name: "나" },
      { id: "n", kind: "note", parentId: "gone", title: "길 잃은 메모" },
      { id: "m", kind: "note", parentId: "n", title: "메모 아래 메모" },
    ], deletes: [] });
    const items = Object.fromEntries((await list()).items.map((item) => [item.id, item.parentId]));
    expect(items.n).toBeNull(); expect(items.m).toBeNull();
    expect([items.a, items.b].filter((parent) => parent === null)).toHaveLength(1);
  });

  test("without a note store the screen gets no write route", async () => {
    const plain = handler(f.service, f.config);
    for (const url of ["/api/v1/notes", "/api/v1/notes/import"]) {
      const response = await plain(new Request(`http://127.0.0.1:7474${url}`, { method: "POST", body: "{}",
        headers: { host: "127.0.0.1:7474", origin, "content-type": "application/json" } }));
      expect(response.status, url).toBe(405); expect(response.headers.get("Allow")).toBe("GET");
    }
    expect((await plain(new Request("http://127.0.0.1:7474/api/v1/notes/export", { headers: { host: "127.0.0.1:7474" } }))).status).toBe(404);
  });

  const importFile = (body: unknown, headers: Record<string, string> = {}, to = send) => to("/api/v1/notes/import", {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
  });

  test("exports every item as a dated file that another store imports as is", async () => {
    await post({ upserts: [
      { id: "f1", kind: "folder", parentId: null, name: "업무", createdAt: 1, updatedAt: 1 },
      { id: "n1", kind: "note", parentId: "f1", title: "회의", body: "# 제목\n\n- [ ] 할 일", createdAt: 2, updatedAt: 3 },
    ], deletes: [] });
    const exported = await send("/api/v1/notes/export");
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(exported.headers.get("content-disposition")).toMatch(/^attachment; filename="relay-notes-\d{4}-\d{2}-\d{2}\.json"$/);
    const text = await exported.text();
    const file = JSON.parse(text);
    expect(file).toEqual({ format: "relay-notes", schemaVersion: 1, exportedAt: expect.any(String), items: (await list()).items });
    expect(Number.isNaN(Date.parse(file.exportedAt))).toBe(false);
    expect((await send("/api/v1/notes/export?all=1")).status).toBe(400);

    const other = fixture();
    try {
      const handle = handler(other.service, other.config, { notes: new NoteStore(other.db) });
      const to = async (url: string, init: RequestInit = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
      const imported = await importFile(text, {}, to);
      expect(imported.status).toBe(200);
      expect(await imported.json()).toEqual({ schemaVersion: 1, revision: 1, added: 2, updated: 0, kept: 0 });
      expect((await (await to("/api/v1/notes")).json()).items).toEqual(file.items);
      // 같은 파일을 다시 가져오면 바뀌는 것이 없고 저장 번호도 그대로다.
      expect(await (await importFile(text, {}, to)).json()).toEqual({ schemaVersion: 1, revision: 1, added: 0, updated: 0, kept: 2 });
    } finally { other.close(); }
  });

  test("import adds missing items, keeps the newer side, never deletes and keeps the tree valid", async () => {
    await post({ upserts: [
      { id: "f1", kind: "folder", parentId: null, name: "업무", createdAt: 1, updatedAt: 1 },
      { id: "old", kind: "note", parentId: "f1", title: "옛 메모", body: "옛 본문", createdAt: 2, updatedAt: 5 },
      { id: "mine", kind: "note", parentId: null, title: "이쪽이 최신", body: "이쪽", createdAt: 3, updatedAt: 50 },
      { id: "local", kind: "note", parentId: null, title: "이 환경에만", body: "", createdAt: 4, updatedAt: 4 },
    ], deletes: [] });
    const result = await importFile({ format: "relay-notes", schemaVersion: 1, exportedAt: "2026-10-28T00:00:00.000Z", items: [
      { id: "f1", kind: "folder", parentId: null, name: "업무", createdAt: 1, updatedAt: 1 },
      { id: "old", kind: "note", parentId: null, title: "고친 메모", body: "새 본문", createdAt: 2, updatedAt: 9 },
      { id: "mine", kind: "note", parentId: null, title: "저쪽", body: "저쪽", createdAt: 3, updatedAt: 40 },
      { id: "local", kind: "folder", parentId: null, name: "종류가 다름", createdAt: 4, updatedAt: 99 },
      { id: "new", kind: "note", parentId: "f1", title: "새 메모", body: "추가", createdAt: 6, updatedAt: 6 },
      { id: "lost", kind: "note", parentId: "gone", title: "부모 없음", body: "", createdAt: 7, updatedAt: 7 },
    ] });
    expect(await result.json()).toEqual({ schemaVersion: 1, revision: 2, added: 2, updated: 1, kept: 3 });
    const items = Object.fromEntries((await list()).items.map((item) => [item.id, item]));
    expect(Object.keys(items).sort()).toEqual(["f1", "local", "lost", "mine", "new", "old"]);
    expect(items.old).toEqual({ id: "old", kind: "note", parentId: null, title: "고친 메모", body: "새 본문", position: null, createdAt: 2, updatedAt: 9 });
    expect(items.mine).toMatchObject({ title: "이쪽이 최신", body: "이쪽", updatedAt: 50 });
    expect(items.local).toMatchObject({ kind: "note", title: "이 환경에만" });
    expect(items.new).toMatchObject({ parentId: "f1", body: "추가" });
    expect(items.lost!.parentId).toBeNull();
  });

  test("import takes only a Relay notes file from the same-origin screen and writes nothing when any item is wrong", async () => {
    const good = { format: "relay-notes", schemaVersion: 1, items: [{ id: "n1", kind: "note", parentId: null, title: "t", body: "b" }] };
    for (const [headers, status] of [[{ origin: "" }, 403], [{ origin: "http://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403],
      [{ "sec-fetch-site": "same-site" }, 403], [{ "content-type": "text/plain" }, 415]] as Array<[Record<string, string>, number]>) {
      expect((await importFile(good, headers)).status, JSON.stringify(headers)).toBe(status);
    }
    for (const bad of ["{", "[]", { ...good, format: "other" }, { ...good, schemaVersion: 2 }, { ...good, items: "x" },
      { upserts: good.items, deletes: [] }, { ...good, items: [...good.items, { id: "a b", kind: "note" }] },
      { ...good, items: [...good.items, { id: "big", kind: "note", body: "x".repeat(200_001) }] }]) {
      const response = await importFile(bad);
      expect(response.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
    // 내보낸 파일은 저장 묶음(8MB)보다 클 수 있다. 64MB까지 받는다.
    expect((await importFile({}, { "content-length": String(9 * 1024 * 1024) })).status).toBe(400);
    expect((await importFile({}, { "content-length": String(65 * 1024 * 1024) })).status).toBe(413);
    expect((await list()).revision).toBe(0);
    const get = await send("/api/v1/notes/import");
    expect(get.status).toBe(405); expect(get.headers.get("Allow")).toBe("POST");
    const postExport = await send("/api/v1/notes/export", { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    expect(postExport.status).toBe(405); expect(postExport.headers.get("Allow")).toBe("GET");
    expect((await importFile(good, {}, async (url, init) => send(`${url}?x=1`, init))).status).toBe(400);
    expect((await importFile(good)).status).toBe(200);
  });
});

describe("Note images API: pictures pasted into notes", () => {
  let f: ReturnType<typeof fixture>;
  let store: NoteStore;
  let send: (url: string, init?: RequestInit) => Promise<Response>;
  const origin = "http://127.0.0.1:7474";
  // 1×1 PNG·GIF와 JPEG 서명만 있는 바이트. 서버는 파일 머리의 서명으로 형식을 알아낸다.
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const write = (url: string, body: unknown, headers: Record<string, string> = {}, to = send) => to(url, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
  });
  const upload = (body: unknown, headers: Record<string, string> = {}) => write("/api/v1/notes/images", body, headers);
  const count = () => f.db.query("SELECT count(*) AS n FROM note_images").get();
  const connect = (target: ReturnType<typeof fixture>, notes: NoteStore) => {
    const handle = handler(target.service, target.config, { notes });
    return async (url: string, init: RequestInit = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  };
  beforeEach(() => { f = fixture(); store = new NoteStore(f.db); send = connect(f, store); });
  afterEach(() => f.close());

  test("stores a picture once under its sha256 and serves it isolated and cacheable to this screen only", async () => {
    const first = await upload({ data: PNG.toString("base64") });
    expect(first.status).toBe(200);
    const image = await first.json() as { schemaVersion: number; id: string; type: string; size: number; url: string };
    expect(image).toEqual({ schemaVersion: 1, id: sha(PNG), type: "image/png", size: PNG.length, url: `/api/v1/notes/images/${sha(PNG)}` });
    // 같은 그림은 다시 올려도 한 장만 남는다.
    expect(await (await upload({ data: PNG.toString("base64") })).json()).toEqual(image);
    expect(count()).toEqual({ n: 1 });
    const read = await send(image.url, { headers: { "sec-fetch-site": "same-origin" } });
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("image/png");
    expect(read.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(read.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(read.headers.get("x-content-type-options")).toBe("nosniff");
    expect(read.headers.get("etag")).toBe(`"${image.id}"`);
    expect(Buffer.from(await read.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await send(image.url, { headers: { "if-none-match": `"${image.id}"` } })).status).toBe(304);
    // 다른 사이트(같은 컴퓨터의 다른 포트 포함)는 그림을 읽지 못한다.
    for (const site of ["same-site", "cross-site"]) expect((await send(image.url, { headers: { "sec-fetch-site": site } })).status, site).toBe(403);
    expect((await send(`/api/v1/notes/images/${"0".repeat(64)}`)).status).toBe(404);
    expect((await send("/api/v1/notes/images/not-a-hash")).status).toBe(404);
    expect((await send(`${image.url}?size=1`)).status).toBe(400);
    const get = await send("/api/v1/notes/images");
    expect(get.status).toBe(405); expect(get.headers.get("Allow")).toBe("POST");
    expect((await send(image.url, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" })).status).toBe(405);
  });

  test("takes only real raster pictures as JSON from the same-origin screen", async () => {
    const good = { data: PNG.toString("base64") };
    for (const [headers, status] of [[{ origin: "" }, 403], [{ origin: "http://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403],
      [{ "sec-fetch-site": "same-site" }, 403], [{ "content-type": "text/plain" }, 415]] as Array<[Record<string, string>, number]>) {
      expect((await upload(good, headers)).status, JSON.stringify(headers)).toBe(status);
    }
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const [body, code] of [
      [{ data: svg.toString("base64") }, "UNSUPPORTED_MEDIA_TYPE"], [{ data: Buffer.from("plain text").toString("base64") }, "UNSUPPORTED_MEDIA_TYPE"],
      [{ data: "" }, "INVALID_ARGUMENT"], [{ data: "not base64!" }, "INVALID_ARGUMENT"], [{ data: 1 }, "INVALID_ARGUMENT"], [[], "INVALID_ARGUMENT"], ["{", "INVALID_ARGUMENT"],
      [{ ...good, type: "image/png" }, "INVALID_ARGUMENT"], [{ data: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64") }, "PAYLOAD_TOO_LARGE"],
    ] as Array<[unknown, string]>) {
      const response = await upload(body);
      expect((await response.json()).error.code, JSON.stringify(body).slice(0, 60)).toBe(code);
    }
    expect((await upload(good, { "content-length": String(17 * 1024 * 1024) })).status).toBe(413);
    expect(count()).toEqual({ n: 0 });
    for (const bytes of [GIF, JPEG]) expect((await upload({ data: bytes.toString("base64") })).status).toBe(200);
    expect(count()).toEqual({ n: 2 });
  });

  test("exports the pictures notes point at and imports them only when their content matches the id", async () => {
    const { url, id } = await (await upload({ data: PNG.toString("base64") })).json() as { url: string; id: string };
    await upload({ data: GIF.toString("base64") });
    store.apply({ upserts: [{ id: "n1", kind: "note", parentId: null, title: "그림", body: `앞\n\n![](${url})\n`, position: null, createdAt: 1, updatedAt: 1 }], deletes: [] });
    const file = await (await send("/api/v1/notes/export")).json() as { items: unknown[]; images: unknown[] };
    // 메모가 가리키지 않는 GIF는 담지 않는다.
    expect(file.images).toEqual([{ id, type: "image/png", data: PNG.toString("base64") }]);
    const other = fixture();
    try {
      const to = connect(other, new NoteStore(other.db));
      expect((await write("/api/v1/notes/import", { ...file, images: "x" }, {}, to)).status).toBe(400);
      expect((await write("/api/v1/notes/import", { ...file, images: [{ id: "short", data: "" }] }, {}, to)).status).toBe(400);
      // 내용이 id와 다른 그림은 버린다.
      const forged = { id: sha(GIF), type: "image/gif", data: PNG.toString("base64") };
      const merged = await write("/api/v1/notes/import", { ...file, images: [...file.images, forged] }, {}, to);
      expect(merged.status).toBe(200);
      expect(await merged.json()).toMatchObject({ added: 1, updated: 0, kept: 0 });
      expect(Buffer.from(await (await to(url)).arrayBuffer()).equals(PNG)).toBe(true);
      expect((await to(`/api/v1/notes/images/${sha(GIF)}`)).status).toBe(404);
      expect((await (await to("/api/v1/notes")).json()).items[0].body).toContain(url);
    } finally { other.close(); }
  });

  test("prunes pictures no note has pointed at for 30 days", () => {
    const used = store.saveImage(PNG, 0);
    const unused = store.saveImage(GIF, 0);
    store.apply({ upserts: [{ id: "n1", kind: "note", parentId: null, title: "", body: `![](${used.url})`, position: null, createdAt: 1, updatedAt: 1 }], deletes: [] });
    const recent = store.saveImage(JPEG, IMAGE_GRACE_MS);
    expect(store.pruneImages(IMAGE_GRACE_MS + 1)).toBe(1);
    expect(store.image(unused.id)).toBeNull();
    expect(store.image(used.id)?.type).toBe("image/png");
    expect(store.image(recent.id)?.type).toBe("image/jpeg");
    // 그림을 가리키던 메모를 지우면 30일 뒤에 정리된다.
    store.apply({ upserts: [], deletes: ["n1"] });
    expect(store.pruneImages(IMAGE_GRACE_MS + 1)).toBe(1);
    expect(store.pruneImages(2 * IMAGE_GRACE_MS + 1)).toBe(1);
    expect(count()).toEqual({ n: 0 });
  });
});

describe("Note files API: source code, pictures and PDFs uploaded as notes", () => {
  let f: ReturnType<typeof fixture>;
  let store: NoteStore;
  let send: (url: string, init?: RequestInit) => Promise<Response>;
  const origin = "http://127.0.0.1:7474";
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");
  const sha = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const connect = (target: ReturnType<typeof fixture>, notes: NoteStore) => {
    const handle = handler(target.service, target.config, { notes });
    return async (url: string, init: RequestInit = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  };
  const write = (url: string, body: unknown, to = send) => to(url, {
    method: "POST", body: JSON.stringify(body), headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin" },
  });
  const note = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "note", parentId: null, title: id, body: "", position: null, createdAt: 1, updatedAt: 1, ...extra });
  beforeEach(() => { f = fixture(); store = new NoteStore(f.db); send = connect(f, store); });
  afterEach(() => f.close());

  test("tells the screen what it takes, stores a PDF once under its sha256 and serves it isolated", async () => {
    const info = await (await send("/api/v1/notes/files")).json();
    expect(info).toEqual({ schemaVersion: 1, maxBytes: 20 * 1024 * 1024, maxTextChars: 200_000, types: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "application/pdf"] });
    expect((await send("/api/v1/notes/files?x=1")).status).toBe(400);
    const first = await write("/api/v1/notes/files", { data: PDF.toString("base64") });
    expect(first.status).toBe(200);
    const blob = await first.json() as { schemaVersion: number; id: string; type: string; size: number; url: string };
    expect(blob).toEqual({ schemaVersion: 1, id: sha(PDF), type: "application/pdf", size: PDF.length, url: `/api/v1/notes/files/${sha(PDF)}` });
    expect(await (await write("/api/v1/notes/files", { data: PDF.toString("base64") })).json()).toEqual(blob);
    expect(f.db.query("SELECT count(*) AS n FROM note_images").get()).toEqual({ n: 1 });
    const read = await send(blob.url, { headers: { "sec-fetch-site": "same-origin" } });
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("application/pdf");
    expect(read.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(read.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Buffer.from(await read.arrayBuffer()).equals(PDF)).toBe(true);
    expect((await send(blob.url, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await send(`/api/v1/notes/files/${"0".repeat(64)}`)).status).toBe(404);
    // 그림도 받고, 그 밖의 내용(글·실행 파일)은 받지 않는다. 본문 그림 경로는 PDF를 받지 않는다.
    expect((await (await write("/api/v1/notes/files", { data: PNG.toString("base64") })).json()).type).toBe("image/png");
    expect((await write("/api/v1/notes/files", { data: Buffer.from("console.log(1)").toString("base64") })).status).toBe(415);
    expect((await write("/api/v1/notes/files", { data: Buffer.from("MZ\u0090\u0000").toString("base64") })).status).toBe(415);
    expect((await write("/api/v1/notes/images", { data: PDF.toString("base64") })).status).toBe(415);
    expect((await write("/api/v1/notes/files", { data: PDF.toString("base64"), name: "a.pdf" })).status).toBe(400);
    expect((await write("/api/v1/notes/files", { data: "" })).status).toBe(400);
    const cross = await send("/api/v1/notes/files", { method: "POST", body: JSON.stringify({ data: PDF.toString("base64") }), headers: { origin: "http://evil.example", "content-type": "application/json" } });
    expect(cross.status).toBe(403);
  });

  test("keeps the file of a note through save and list, and leaves Markdown notes without one", async () => {
    const pdf = { format: "pdf", blob: sha(PDF), type: "application/pdf", size: PDF.length };
    const saved = await write("/api/v1/notes", { upserts: [
      note("code", { title: "app.js", body: "console.log(1);\n", file: { format: "text", extra: "버림" } }),
      note("doc", { title: "설계.pdf", file: pdf }), note("plain", { body: "# 메모", file: null }),
    ], deletes: [] });
    expect(saved.status).toBe(200);
    const items = (await (await send("/api/v1/notes")).json()).items as Array<Record<string, unknown>>;
    const by = (id: string) => items.find((item) => item.id === id)!;
    expect(by("code").file).toEqual({ format: "text" });
    expect(by("code").body).toBe("console.log(1);\n");
    expect(by("doc").file).toEqual(pdf);
    expect("file" in by("plain")).toBe(false);
    // file을 빼고 다시 저장하면 Markdown 메모가 된다(받은 항목을 그대로 돌려보내야 남는다).
    await write("/api/v1/notes", { upserts: [note("code", { title: "app.js", body: "console.log(2);\n" })], deletes: [] });
    expect("file" in (await (await send("/api/v1/notes")).json()).items.find((item: { id: string }) => item.id === "code")).toBe(false);
    for (const file of [{ format: "zip" }, { format: "pdf" }, { format: "pdf", blob: "short", type: "application/pdf", size: 1 }, { format: "image", blob: sha(PDF), type: "application/pdf", size: 1 },
      { format: "pdf", blob: sha(PDF), type: "application/pdf", size: -1 }, "text", []]) {
      expect((await write("/api/v1/notes", { upserts: [note("bad", { file })], deletes: [] })).status, JSON.stringify(file)).toBe(400);
    }
  });

  test("exports and imports the content file notes point at, and prunes it only once no note does", async () => {
    const blob = store.saveFile(PDF, 0);
    const unused = store.saveFile(PNG, 0);
    store.apply({ upserts: [{ id: "doc", kind: "note", parentId: null, title: "설계.pdf", body: "", position: null, createdAt: 1, updatedAt: 1, file: { format: "pdf", blob: blob.id, type: blob.type, size: blob.size } }], deletes: [] });
    const file = await (await send("/api/v1/notes/export")).json() as { items: unknown[]; images: unknown[] };
    expect(file.images).toEqual([{ id: blob.id, type: "application/pdf", data: PDF.toString("base64") }]);
    const other = fixture();
    try {
      const to = connect(other, new NoteStore(other.db));
      expect(await (await write("/api/v1/notes/import", file, to)).json()).toMatchObject({ added: 1, updated: 0, kept: 0 });
      expect(Buffer.from(await (await to(blob.url)).arrayBuffer()).equals(PDF)).toBe(true);
      expect((await (await to("/api/v1/notes")).json()).items[0].file.blob).toBe(blob.id);
      // 같은 파일을 다시 가져오면 그대로 둔다.
      expect(await (await write("/api/v1/notes/import", file, to)).json()).toMatchObject({ added: 0, updated: 0, kept: 1 });
    } finally { other.close(); }
    expect(store.pruneImages(IMAGE_GRACE_MS + 1)).toBe(1);
    expect(store.image(unused.id)).toBeNull();
    expect(store.image(blob.id)?.type).toBe("application/pdf");
    store.apply({ upserts: [], deletes: ["doc"] });
    expect(store.pruneImages(IMAGE_GRACE_MS + 1)).toBe(1);
  });
});

describe("Session actions API: tidying records from the list", () => {
  let f: ReturnType<typeof fixture>;
  let send: (url: string, init?: RequestInit) => Promise<Response>;
  const origin = "http://127.0.0.1:7474";
  const act = (id: string, body: unknown, headers: Record<string, string> = {}, query = "") => send(`/api/v1/sessions/${encodeURIComponent(id)}/actions${query}`, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
  });
  const json = async (response: Response | Promise<Response>) => (await response).json();
  beforeEach(() => {
    f = fixture(); const handle = handler(f.service, f.config, { writer: f.service });
    send = async (url, init = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  });
  afterEach(() => f.close());

  test("sets the work state, pins, ends and reopens without moving the time of last update or the history", async () => {
    const { id } = f.service.record(input("tidy")).session;
    const before = f.service.byId(id).session;
    const status = await act(id, { action: "status", status: "done" });
    expect(status.status).toBe(200);
    expect((await status.json()).session.status).toBe("done");
    expect((await json(act(id, { action: "pin", pinned: true }))).session.pinned).toBe(true);
    const ended = (await json(act(id, { action: "end" }))).session;
    expect(ended.endedAt).not.toBeNull(); expect(ended.endReason).toBe("web");
    // 이미 끝난 세션을 다시 끝내도 종료 시각은 그대로다.
    expect((await json(act(id, { action: "end" }))).session.endedAt).toBe(ended.endedAt);
    expect(f.service.byId(id).session).toMatchObject({ status: "done", pinned: true, endedAt: ended.endedAt, endReason: "web",
      summary: before.summary, updatedAt: before.updatedAt });
    expect(f.service.updates(id).page.total).toBe(1);
    expect((await json(act(id, { action: "reopen" }))).session.endedAt).toBeNull();
    expect(f.service.byId(id).session).toMatchObject({ endedAt: null, endReason: null, updatedAt: before.updatedAt });
    expect((await json(act(id, { action: "pin", pinned: false }))).session.pinned).toBe(false);
    expect((await json(act(id, { action: "status", status: "working" }))).session.status).toBe("working");
    expect(f.service.updates(id).page.total).toBe(1);
  });

  test("an end set by hand keeps even an untouched automatic record, unlike the host's end hook", async () => {
    const { id } = f.service.record(input("automatic", { summary: HOOK_SUMMARY })).session;
    expect((await act(id, { action: "end" })).status).toBe(200);
    expect(f.service.byId(id).session.endReason).toBe("web");
  });

  test("deletes; a session others took over from needs force and its children keep their records", async () => {
    const parent = f.service.record(input("parent")).session;
    const child = f.service.record(input("child"), "parent").session;
    const refused = await act(parent.id, { action: "delete" });
    expect(refused.status).toBe(409); expect((await refused.json()).error.code).toBe("SESSION_LINKED");
    expect(f.service.list().page.total).toBe(2);
    const deleted = await act(parent.id, { action: "delete", force: true });
    expect(deleted.status).toBe(200); expect(await deleted.json()).toMatchObject({ deleted: true, detached: 1, session: { id: parent.id } });
    expect(f.service.byId(child.id).session.parentSessionId).toBeNull();
    expect((await act(child.id, { action: "delete", force: false })).status).toBe(200);
    expect(f.service.list().page.total).toBe(0);
    const missing = await act(parent.id, { action: "status", status: "done" });
    expect(missing.status).toBe(404); expect((await missing.json()).error.code).toBe("SESSION_NOT_FOUND");
  });

  test("only accepts JSON posted by the same-origin screen and refuses malformed actions without writing", async () => {
    const { id } = f.service.record(input("guarded")).session;
    const done = { action: "status", status: "done" };
    const cases: Array<[Record<string, string>, number]> = [
      [{ origin: "" }, 403], [{ origin: "http://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403], [{ "sec-fetch-site": "same-site" }, 403],
      [{ "content-type": "text/plain" }, 415], [{ "content-type": "application/x-www-form-urlencoded" }, 415], [{ host: "evil.example:7474" }, 403],
    ];
    for (const [headers, status] of cases) expect((await act(id, done, headers)).status, JSON.stringify(headers)).toBe(status);
    for (const bad of ["{", "[]", "null", {}, { action: "rename" }, { action: "status" }, { action: "status", status: "finished" }, { action: "status", status: null },
      { action: "pin" }, { action: "pin", pinned: "yes" }, { action: "end", reason: "x" }, { action: "reopen", force: true }, { action: "delete", force: 1 },
      { action: "status", status: "done", pinned: true }]) {
      const response = await act(id, bad);
      expect(response.status, JSON.stringify(bad)).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
    expect((await act(id, done, {}, "?x=1")).status).toBe(400);
    const broken = await send("/api/v1/sessions/%E0%A4%A/actions", { method: "POST", body: JSON.stringify(done),
      headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin" } });
    expect(broken.status).toBe(400);
    const get = await send(`/api/v1/sessions/${id}/actions`);
    expect(get.status).toBe(405); expect(get.headers.get("Allow")).toBe("POST");
    expect(f.service.byId(id).session).toMatchObject({ status: null, pinned: false, endedAt: null });
  });

  test("without a writer the screen gets no tidying route", async () => {
    const { id } = f.service.record(input("read-only")).session;
    const plain = handler(f.service, f.config);
    const response = await plain(new Request(`http://127.0.0.1:7474/api/v1/sessions/${id}/actions`, { method: "POST", body: JSON.stringify({ action: "end" }),
      headers: { host: "127.0.0.1:7474", origin, "content-type": "application/json" } }));
    expect(response.status).toBe(405); expect(response.headers.get("Allow")).toBe("GET");
    expect((await plain(new Request(`http://127.0.0.1:7474/api/v1/sessions/${id}/actions`, { headers: { host: "127.0.0.1:7474" } }))).status).toBe(404);
    expect(f.service.byId(id).session.endedAt).toBeNull();
  });
});

describe("Calculator history API: what = finished, kept in the Relay store", () => {
  let f: ReturnType<typeof fixture>;
  let send: (url: string, init?: RequestInit) => Promise<Response>;
  const origin = "http://127.0.0.1:7474";
  const path = "/api/v1/calculator/history";
  const post = (body: unknown, headers: Record<string, string> = {}, query = "") => send(`${path}${query}`, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
  });
  const list = async () => (await (await send(path)).json()) as { schemaVersion: number; items: Array<Record<string, unknown>> };
  const add = (id: string, createdAt: number, expression = "1 + 1", result = "2") => post({ action: "add", item: { id, expression, result, createdAt } });
  beforeEach(() => {
    f = fixture(); const handle = handler(f.service, f.config, { calculator: new CalculatorStore(f.db) });
    send = async (url, init = {}) => handle(new Request(`http://127.0.0.1:7474${url}`, { ...init, headers: { host: "127.0.0.1:7474", ...init.headers } }));
  });
  afterEach(() => f.close());

  test("adds once per id, lists newest first, deletes one and clears all", async () => {
    expect(await list()).toEqual({ schemaVersion: 1, items: [] });
    const first = await add("c-1", 1000, "1,234.5 × 2", "2,469");
    expect(first.status).toBe(200); expect(await first.json()).toEqual({ schemaVersion: 1, added: true });
    // 보내지 못해 다시 보낸 같은 계산은 한 번만 남는다.
    expect(await (await add("c-1", 1000, "1,234.5 × 2", "2,469")).json()).toEqual({ schemaVersion: 1, added: false });
    await add("c-2", 3000); await add("c-3", 2000);
    expect((await list()).items).toEqual([
      { id: "c-2", expression: "1 + 1", result: "2", createdAt: 3000 },
      { id: "c-3", expression: "1 + 1", result: "2", createdAt: 2000 },
      { id: "c-1", expression: "1,234.5 × 2", result: "2,469", createdAt: 1000 },
    ]);
    expect(await (await post({ action: "delete", id: "c-3" })).json()).toEqual({ schemaVersion: 1, deleted: 1 });
    expect(await (await post({ action: "delete", id: "c-3" })).json()).toEqual({ schemaVersion: 1, deleted: 0 });
    expect(await (await post({ action: "clear" })).json()).toEqual({ schemaVersion: 1, deleted: 2 });
    expect((await list()).items).toEqual([]);
    // 세션 쪽은 건드리지 않는다.
    expect(f.service.list().page.total).toBe(0);
  });

  test("keeps the newest MAX_HISTORY calculations and drops older ones", () => {
    const store = new CalculatorStore(f.db);
    for (let i = 0; i < MAX_HISTORY + 3; i++) store.apply({ action: "add", item: { id: `c${i}`, expression: `${i} + 0`, result: String(i), createdAt: i } });
    const items = store.list().items;
    expect(items).toHaveLength(MAX_HISTORY);
    expect(items[0].id).toBe(`c${MAX_HISTORY + 2}`);
    expect(items.at(-1)!.id).toBe("c3");
  });

  test("only accepts JSON posted by the same-origin screen and refuses malformed changes without writing", async () => {
    const good = { action: "add", item: { id: "ok", expression: "2 × 3", result: "6", createdAt: 1 } };
    const cases: Array<[Record<string, string>, number]> = [
      [{ origin: "" }, 403], [{ origin: "http://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403], [{ "sec-fetch-site": "same-site" }, 403],
      [{ "content-type": "text/plain" }, 415], [{ host: "evil.example:7474" }, 403],
    ];
    for (const [headers, status] of cases) expect((await post(good, headers)).status, JSON.stringify(headers)).toBe(status);
    for (const bad of ["{", "[]", {}, { action: "rename" }, { action: "add" }, { action: "add", item: [] },
      { action: "add", item: { id: "a b", expression: "1", result: "1" } }, { action: "add", item: { id: "a", expression: "", result: "1" } },
      { action: "add", item: { id: "a", expression: "1", result: "x".repeat(101) } }, { action: "add", item: { id: "a", expression: "1", result: "1", extra: 1 } },
      { action: "add", item: { id: "a", expression: "1", result: "1" }, more: 1 }, { action: "delete" }, { action: "delete", id: 5 }, { action: "clear", all: true }]) {
      const response = await post(bad);
      expect(response.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
      expect((await response.json()).error.code).toBe("INVALID_ARGUMENT");
    }
    expect((await post(good, {}, "?x=1")).status).toBe(400);
    expect((await send(`${path}?x=1`)).status).toBe(400);
    const put = await send(path, { method: "PUT", headers: { origin, "content-type": "application/json" }, body: "{}" });
    expect(put.status).toBe(405); expect(put.headers.get("Allow")).toBe("GET, POST");
    expect((await list()).items).toEqual([]);
    // createdAt이 없거나 틀리면 서버 시각을 쓴다.
    const before = Date.now();
    await post({ action: "add", item: { id: "late", expression: "1", result: "1", createdAt: "어제" } });
    expect((await list()).items[0].createdAt as number).toBeGreaterThanOrEqual(before);
  });

  test("without a calculator store the screen gets no history route", async () => {
    const plain = handler(f.service, f.config);
    expect((await plain(new Request(`http://127.0.0.1:7474${path}`, { headers: { host: "127.0.0.1:7474" } }))).status).toBe(404);
    const response = await plain(new Request(`http://127.0.0.1:7474${path}`, { method: "POST", body: "{}",
      headers: { host: "127.0.0.1:7474", origin, "content-type": "application/json" } }));
    expect(response.status).toBe(405); expect(response.headers.get("Allow")).toBe("GET");
  });
});
