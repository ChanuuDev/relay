import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { executeJob, sharedFeatures, startAgent, type AgentJob } from "../src/remote/agent";
import { NATIVE_BOTS_PATH } from "../src/bots/native/api";
import type { ChatService } from "../src/chat/chat.service";
import type { NativeBotApiContext } from "../src/bots/native/api";
import type { Config } from "../src/config";
import { gitText } from "../src/vcs/git";
import { service } from "./vcs-helpers";

let dir = "";
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "relay-agent-")); writeFileSync(path.join(dir, "a.txt"), "0123456789"); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const job = (method: AgentJob["method"], route: string, query: Record<string, string> = {}, extra: Partial<AgentJob> = {}): AgentJob =>
  ({ id: crypto.randomUUID(), method, path: route, query: new URLSearchParams(query).toString(), headers: {}, body: null, ...extra });

test("PC 중계 요청을 로컬 파일 API와 같은 함수로 처리한다: 목록·정보·범위 읽기·새 폴더", async () => {
  const listing = await (await executeJob(job("GET", "/api/v1/files", { path: dir }))).json() as { path: string; entries: { name: string }[] };
  expect(listing.path).toBe(dir);
  const search = job("GET", "/api/v1/files", { path: dir, q: "a.txt" });
  expect(await (await executeJob(search)).json()).toMatchObject({ entries: [{ name: "a.txt" }], truncated: false });
  expect((await executeJob(search, { files: false })).status).toBe(403);
  expect(listing.entries.map((entry) => entry.name)).toContain("a.txt");
  expect((await (await executeJob(job("GET", "/api/v1/files/stat", { path: path.join(dir, "a.txt") }))).json() as { size: number }).size).toBe(10);
  const part = await executeJob(job("GET", "/api/v1/files/content", { path: path.join(dir, "a.txt") }, { headers: { range: "bytes=2-4" } }));
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("234");
  expect(part.headers.get("content-security-policy")).toContain("sandbox");
  const made = await executeJob(job("POST", "/api/v1/files/mkdir", {}, { body: JSON.stringify({ parent: dir }) }));
  expect(made.status).toBe(200);
  expect(await (await executeJob(job("POST", "/api/v1/files/mkfile", {}, { body: JSON.stringify({ parent: dir, name: "AGENTS.md" }) }))).json()).toMatchObject({ path: path.join(dir, "AGENTS.md") });
  expect((await (await executeJob(job("GET", "/api/v1/files/places"))).json() as { drives: unknown[] }).drives.length).toBeGreaterThan(0);
});

test("열기·클립보드처럼 PC 앞에서만 뜻 있는 요청과 잘못된 입력은 오류 JSON으로 답한다", async () => {
  for (const route of ["/api/v1/files/open", "/api/v1/files/clipboard", "/api/v1/notes"]) {
    const response = await executeJob(job("POST", route, {}, { body: JSON.stringify({ path: dir, action: "open" }) }));
    expect(response.status).toBe(404);
  }
  expect((await executeJob(job("GET", "/api/v1/files", { path: dir, extra: "1" }))).status).toBe(400);
  expect((await executeJob(job("POST", "/api/v1/files/rename", {}, { body: "{" }))).status).toBe(400);
  const deleted: string[][] = [];
  const removed = await executeJob(job("POST", "/api/v1/files/delete", {}, { body: JSON.stringify({ paths: [path.join(dir, "a.txt")] }) }), { remove: (targets) => { deleted.push(targets); return { recycled: true, failed: [] }; } });
  expect(removed.status).toBe(200);
  expect(deleted).toEqual([[path.join(dir, "a.txt")]]);
  expect(readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("0123456789");
});

/** 채팅 API가 부르는 만큼만 흉내 낸 채팅 서비스. */
const fakeChat = (calls: unknown[]) => ({
  list: async (sync: boolean) => { calls.push(["list", sync]); return { schemaVersion: 1, revision: 7, items: [] }; },
  send: async (id: string, input: unknown) => { calls.push(["send", id, input]); return { schemaVersion: 1, revision: 8 }; },
  model: (id: string, model: string | null) => { calls.push(["model", id, model]); return { schemaVersion: 1, revision: 9 }; },
  uploaded: (id: string) => ({ path: path.join(dir, "a.txt"), type: id.startsWith("a") ? "image/png" : "application/octet-stream", image: id.startsWith("a"), size: 10 }),
}) as unknown as ChatService;

test("채팅 요청을 이 PC의 채팅 API로 처리한다: 목록(304)·보내기·모델·올린 파일", async () => {
  const calls: unknown[] = [];
  const services = { chat: fakeChat(calls) };
  const list = await executeJob(job("GET", "/api/v1/chats", { sync: "1" }), services);
  expect([list.status, list.headers.get("etag")]).toEqual([200, '"7"']);
  const same = await executeJob(job("GET", "/api/v1/chats", {}, { headers: { "if-none-match": '"7"' } }), services);
  expect([same.status, await same.text()]).toEqual([304, ""]);
  const sent = await executeJob(job("POST", "/api/v1/chats/cht_1/messages", {}, { body: JSON.stringify({ text: "안녕" }) }), services);
  expect([sent.status, await sent.json()]).toEqual([201, { schemaVersion: 1, revision: 8 }]);
  expect((await executeJob(job("POST", "/api/v1/chats/cht_1/model", {}, { body: JSON.stringify({ model: "opus" }) }), services)).status).toBe(200);
  expect(calls).toEqual([["list", true], ["list", false], ["send", "cht_1", { text: "안녕", attachments: [] }], ["model", "cht_1", "opus"]]);

  const picture = await executeJob(job("GET", `/api/v1/chats/uploads/${"a".repeat(32)}`), services);
  expect([picture.headers.get("content-type"), picture.headers.get("content-length"), picture.headers.get("content-disposition"), await picture.text()]).toEqual(["image/png", "10", null, "0123456789"]);
  expect(picture.headers.get("content-security-policy")).toContain("sandbox");
  expect((await executeJob(job("GET", `/api/v1/chats/uploads/${"b".repeat(32)}`), services)).headers.get("content-disposition")).toBe("attachment");
  expect((await executeJob(job("GET", "/api/v1/chats", { sync: "2" }), services)).status).toBe(400);
  expect((await executeJob(job("POST", "/api/v1/chats/cht_1/messages", {}, { body: "{" }), services)).status).toBe(400);
});

test("봇 설정 요청은 로컬 봇 API로 처리하고 MCP 설정도 보존하며, 외부 앱 열기·잘못된 메서드는 거절한다", async () => {
  const calls: unknown[] = [];
  let savedMcp = JSON.stringify({ mcpServers: { docs: { command: "npx" } } });
  const botRecord = { id: "bot_0123456789ab", name: "조수", description: "", engine: "claude" as const, model: null, effort: null, level: "work" as const, projectPaths: [], allowedTools: [], mcp: savedMcp, ask: false, enabled: true, createdAt: 1, updatedAt: 1 };
  let changed = 0;
  const botsDir = path.join(dir, "bots");
  const nativeBots = {
    botsDirectory: botsDir,
    changed: () => { changed += 1; },
    store: {
      liveCounts: () => new Map(),
      latestWithRate: () => null,
      bots: () => [botRecord],
      bot: (id: string) => (id === botRecord.id ? botRecord : null),
      update: (id: string, patch: Record<string, unknown>) => {
        if (id !== botRecord.id) return null;
        Object.assign(botRecord, patch);
        if (typeof patch.mcp === "string") savedMcp = patch.mcp;
        return botRecord;
      },
    },
    runner: { stopBot: () => {} },
    adapter: { catalog: { statuses: async () => [], usage: async (engine: string) => ({ engine, windows: [] }) } },
  } as unknown as NativeBotApiContext;
  const services = { chat: fakeChat(calls), nativeBots };

  const usage = await executeJob(job("GET", `${NATIVE_BOTS_PATH}/usage`, { engine: "claude" }), services);
  expect([usage.status, await usage.json()]).toEqual([200, { schemaVersion: 1, usage: { engine: "claude", windows: [] } }]);
  const listed = await executeJob(job("GET", NATIVE_BOTS_PATH), services);
  expect(listed.status).toBe(200);
  expect(((await listed.json()) as { items: Array<{ mcp: string }> }).items[0]?.mcp).toBe(savedMcp);
  const updated = await executeJob(job("POST", `${NATIVE_BOTS_PATH}/${botRecord.id}`, {}, { body: JSON.stringify({ name: "원격 조수" }) }), services);
  expect(updated.status).toBe(200);
  expect(((await updated.json()) as { bot: { name: string; mcp: string } }).bot).toMatchObject({ name: "원격 조수", mcp: savedMcp });
  expect(changed).toBe(1);
  const soulWrite = await executeJob(job("POST", `${NATIVE_BOTS_PATH}/${botRecord.id}/soul`, {}, { body: JSON.stringify({ text: "- 짧게 답합니다." }) }), services);
  expect([soulWrite.status, await soulWrite.json()]).toMatchObject([200, { schemaVersion: 1, text: "- 짧게 답합니다.\n", fixed: "- 짧게 답합니다.\n", own: "" }]);
  const soulRead = await executeJob(job("GET", `${NATIVE_BOTS_PATH}/${botRecord.id}/soul`), services);
  expect([soulRead.status, await soulRead.json()]).toMatchObject([200, { schemaVersion: 1, text: "- 짧게 답합니다.\n" }]);

  for (const [method, route] of [["POST", `${NATIVE_BOTS_PATH}/usage`], ["POST", `${NATIVE_BOTS_PATH}/engines`], ["GET", `${NATIVE_BOTS_PATH}/${botRecord.id}/delete`],
    ["GET", `${NATIVE_BOTS_PATH}/${botRecord.id}/mcp`], ["GET", `${NATIVE_BOTS_PATH}/${botRecord.id}/memory/delete`], ["POST", "/api/v1/chats/cht_1/open"], ["GET", "/api/v1/notes"]] as const) {
    expect([route, (await executeJob(job(method, route, {}, { body: "{}" }), services)).status]).toEqual([route, 404]);
  }
  expect(calls).toEqual([]);
  expect((await executeJob(job("GET", "/api/v1/chats"))).status).toBe(503);
  expect((await executeJob(job("GET", "/api/v1/files", { path: dir }), { ...services, files: false })).status).toBe(403);
});

test("저장소 요청을 이 PC의 Git API로 처리하고, 다른 PC의 요청으로는 로그인 창을 띄우지 않는다", async () => {
  const services = { git: service({ working: () => ["봇"] }) }, g = (...args: string[]) => gitText(dir, args), saw = path.join(dir, ".git", "saw");
  await g("init", "-q", "-b", "main"); await g("config", "user.name", "S"); await g("config", "user.email", "s@example.invalid"); await g("config", "commit.gpgsign", "false");
  writeFileSync(path.join(dir, ".gitattributes"), "*.txt filter=saw\n"); await g("add", "-A"); await g("commit", "-qm", "처음");
  // git이 띄운 명령이 물려받은 환경을 적어 두게 한다. 크기가 같아야 git이 내용을 읽으며 이 명령을 부른다.
  await g("config", "filter.saw.clean", `env > "${saw.replaceAll("\\", "/")}"; cat`); writeFileSync(path.join(dir, "a.txt"), "012345678X");
  const kept = { GIT_ASKPASS: process.env.GIT_ASKPASS, SSH_ASKPASS: process.env.SSH_ASKPASS };
  Object.assign(process.env, { GIT_ASKPASS: "login-window", SSH_ASKPASS: "login-window" });
  try {
    const first = await executeJob(job("GET", "/api/v1/git/status", { path: dir }), services), etag = first.headers.get("etag")!;
    expect([first.status, await first.json()]).toMatchObject([200, { repo: { path: dir, branch: "main" }, files: [{ file: "a.txt", change: "modified" }], bots: ["봇"] }]);
    const env = readFileSync(saw, "utf8");
    expect(env).not.toContain("login-window"); expect(env).toContain("GCM_INTERACTIVE=never"); expect(env).toContain("GIT_TERMINAL_PROMPT=0");
    const again = await executeJob(job("GET", "/api/v1/git/status", { path: dir }, { headers: { "if-none-match": etag } }), services);
    expect([again.status, again.headers.get("etag"), await again.text()]).toEqual([304, etag, ""]);
  } finally { for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  const repos = await executeJob(job("POST", "/api/v1/git/repos", {}, { body: JSON.stringify({ paths: [dir] }) }), services);
  expect(await repos.json()).toMatchObject({ items: [{ path: dir, repos: [{ path: dir }] }] });
  const codes = async (response: Response) => [response.status, (await response.json() as { error: { code: string } }).error.code];
  // 파일을 나누지 않는 PC, 모르는 경로, 잘못된 입력
  expect(await codes(await executeJob(job("GET", "/api/v1/git/status", { path: dir })))).toEqual([503, "PC_NO_FILES"]);
  expect(await codes(await executeJob(job("GET", "/api/v1/git/config", { path: dir }), services))).toEqual([404, "NOT_FOUND"]);
  expect(await codes(await executeJob(job("GET", "/api/v1/git/status", { path: dir, extra: "1" }), services))).toEqual([400, "INVALID_ARGUMENT"]);
}, 60_000);

test("무엇을 나눌지: 저장소는 늘 파일과 같고, 채팅은 따로 정하지 않으면 파일과 같다", () => {
  const of = (remote: Record<string, unknown>, mode = "remote") => sharedFeatures({ mode, remote: { url: "https://relay.example.com", token: "t", deviceId: "dev_1", ...remote } } as unknown as Config);
  expect(of({})).toEqual(["files", "git", "chat"]);
  expect(of({ shareChat: false })).toEqual(["files", "git"]);
  expect(of({ shareFiles: false })).toEqual([]);
  expect(of({ shareFiles: false, shareChat: true })).toEqual(["chat"]);
  expect(of({ deviceId: null })).toEqual([]);
  expect(of({}, "local")).toEqual([]);
});

test("일꾼은 원격 모드·등록 기기·공유 켜짐일 때만 서버에 붙고, 받은 요청의 응답을 상태·헤더와 함께 흘려보낸다", async () => {
  const base = { dataDirectory: dir, databasePath: path.join(dir, "relay.db"), webHost: "127.0.0.1" as const, webPort: 7474, retentionDays: 30 };
  const calls: string[] = [];
  const idle: typeof fetch = (async (input: RequestInfo | URL) => { calls.push(String(input)); return new Response(null, { status: 204 }); }) as typeof fetch;
  startAgent({ ...base } as Config, { send: idle }).stop();
  startAgent({ ...base, mode: "remote", remote: { url: "https://relay.example.com", token: "t".repeat(32) } } as Config, { send: idle }).stop();
  startAgent({ ...base, mode: "remote", remote: { url: "https://relay.example.com", token: "t".repeat(32), deviceId: "dev_1", shareFiles: false } } as Config, { send: idle }).stop();
  expect(calls).toEqual([]);

  const replies: { url: string; status: string | null; headers: Record<string, string>; body: string; device: string | null }[] = [];
  const features: Array<string | null> = [];
  let handed = false;
  const send: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/v1/agent/next")) {
      features.push(new Headers(init?.headers).get("x-relay-features"));
      if (handed) { await new Promise((resolve) => setTimeout(resolve, 20)); return new Response(null, { status: 204 }); }
      handed = true;
      return Response.json({ schemaVersion: 1, job: job("GET", "/api/v1/files/content", { path: path.join(dir, "a.txt") }, { headers: { range: "bytes=0-3" } }) });
    }
    const headers = new Headers(init?.headers);
    replies.push({ url, status: headers.get("x-relay-status"), device: headers.get("x-relay-device"),
      headers: JSON.parse(Buffer.from(headers.get("x-relay-headers") ?? "", "base64url").toString("utf8")), body: await new Response(init?.body).text() });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const agent = startAgent({ ...base, mode: "remote", remote: { url: "https://relay.example.com", token: "t".repeat(32), deviceId: "dev_1" } } as Config, { send, workers: 1, chat: fakeChat([]), git: service() });
  try {
    for (let index = 0; index < 100 && !replies.length; index += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  } finally { agent.stop(); }
  expect(replies).toHaveLength(1);
  expect(replies[0]!.url).toMatch(/^https:\/\/relay\.example\.com\/api\/v1\/agent\/reply\/[0-9a-f-]{36}$/);
  expect(replies[0]!.status).toBe("206");
  expect(replies[0]!.device).toBe("dev_1");
  expect(replies[0]!.headers["content-range"]).toBe("bytes 0-3/10");
  expect(replies[0]!.body).toBe("0123");
  // 무엇을 나누는지 서버에 알린다.
  expect(features[0]).toBe("files,git,chat");
});

test("저장소 요청이 오래 걸려도 그 뒤에 온 파일 요청에 답하고, 멈추면 함께 끊는다", async () => {
  const slow = job("GET", "/api/v1/git/repo", { path: dir }), quick = job("GET", "/api/v1/files/places"), queue = [slow, quick], answered: string[] = [];
  let held = false, cut = false;
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), next = url.includes("/agent/next") ? queue.shift() : undefined;
    if (next) return Response.json({ schemaVersion: 1, job: next });
    if (url.includes("/agent/next")) await new Promise((resolve) => setTimeout(resolve, 20));
    // 저장소 요청의 답은 끝나지 않는다.
    else if (url.endsWith(slow.id)) { held = true; await new Promise((_, stop) => init!.signal!.addEventListener("abort", () => { cut = true; stop(new Error("끊음")); })); }
    else answered.push(url.split("/").at(-1)!);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const agent = startAgent({ ...({ port: 7474, dataDirectory: dir } as unknown as Config), mode: "remote", remote: { url: "https://relay.example.com", token: "t".repeat(32), deviceId: "dev_1" } } as Config, { send, workers: 1, git: service() });
  try { for (let index = 0; index < 500 && !(held && answered.length); index += 1) await new Promise((resolve) => setTimeout(resolve, 10)); } finally { agent.stop(); }
  expect(answered).toEqual([quick.id]); expect([held, cut]).toEqual([true, true]);
});
