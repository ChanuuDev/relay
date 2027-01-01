import { botInstructions } from "../src/bots/native/home";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pcChatRequest } from "@relay/core";
import type { AgentUsageResponse, ChatCommandsResponse, ChatFilesResponse, NativeBotListResponse, NativeBotMemoryResponse, NativeBotModelsResponse, NativeBotResponse, NativeBotTextResponse } from "@relay/core";
import { NativeBotAdapter } from "../src/bots/native.adapter";
import { AccountManager } from "../src/bots/native/accounts";
import { serveNativeBots } from "../src/bots/native/api";
import { versionOf } from "../src/bots/native/history";
import { Connectors } from "../src/bots/native/connectors";
import { forgetBotFiles } from "../src/bots/native/files";
import { CLAUDE_TESTED_VERSION } from "../src/bots/native/claude.engine";
import { ensureHome } from "../src/bots/native/home";
import type { NativeBots } from "../src/bots/native/index";
import { BotRunner } from "../src/bots/native/runner";
import { BotScheduler } from "../src/bots/native/scheduler";
import { NativeBotStore } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import type { ChatApiService } from "../src/chat/chat-api";
import { executeJob, type AgentJob } from "../src/remote/agent";
import { handler } from "../src/web/server";
import { cleanup, fixture, root, temporary } from "./helpers";
import { insideRun } from "./support/bot-turn";

/** 저장소 하나에 내장 봇 한 벌을 세운다. 에이전트 CLI는 「있다」고만 답하는 가짜다. */
function bots(f: ReturnType<typeof fixture>, cli: { path: string | null; reason?: string } = { path: "claude-for-test" }): NativeBots {
  const botsDirectory = path.join(f.dir, "bots");
  const store = new NativeBotStore(f.db);
  const runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir });
  const adapter = new NativeBotAdapter({ store, runner, botsDirectory, resolveCli: () => cli, readVersion: async () => "2.1.341", userHome: path.join(f.dir, "home"),
    readCommands: async () => [{ kind: "skill", name: "pdf", description: "PDF를 만듭니다", origin: "내 스킬", file: "C:\\skills\\pdf\\SKILL.md" }, { kind: "command", name: "compact", description: "대화를 줄입니다" }],
    readUsage: async (engine) => (engine === "claude" ? { plan: "max", windows: [{ label: "5시간", ratio: 0.41 }] } : null),
    readModels: async (engine) => ({ models: [{ id: `${engine}-model`, label: engine, efforts: ["low", "high"] }], base: { efforts: ["low"] } }) });
  const accounts = new AccountManager({ dataDirectory: f.dir, userHome: path.join(f.dir, "home"), readAntigravityStatus: () => ({ signedIn: false }) });
  return { store, runner, adapter, scheduler: new BotScheduler({ store, adapter }), accounts, botsDirectory, dataDirectory: f.dir, connectors: new Connectors(f.dir) };
}

describe("내장 봇 API", () => {
  let f: ReturnType<typeof fixture>;
  let native: NativeBots;
  let registry: BotRegistry;
  let call: (method: string, pathname: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;

  beforeEach(() => {
    f = fixture();
    native = bots(f);
    registry = new BotRegistry([native.adapter]);
    const handle = handler(f.service, f.config, { nativeBots: { ...native, changed: () => registry.refreshAdapter("native") } });
    const host = `127.0.0.1:${f.config.webPort}`;
    const origin = `http://${host}`;
    call = (method, pathname, body, headers = {}) => Promise.resolve(handle(new Request(`${origin}${pathname}`, {
      method,
      headers: { Host: host, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })));
  });
  afterEach(() => { native.runner.close(); f.close(); });

  const create = async (body: Record<string, unknown> = {}) => {
    const response = await call("POST", "/api/v1/bots/native", { name: "조수", ...body });
    expect(response.status).toBe(201);
    return (await response.json() as NativeBotResponse).bot;
  };

  test("프로필은 같은 엔진의 봇끼리 분리하고 구버전 설정·충돌·삭제를 처리한다", async () => {
    const a = await create(), b = await create({ name: "검토" });
    const bot = "/api/v1/bots/native/" + a.id, url = bot + "/profile", second = "/api/v1/bots/native/" + b.id + "/profile";
    const data = readFileSync(path.join(root, "src/web/public/icons/providers/openai.png"), "base64");
    expect(pcChatRequest("GET", url)).toBe(true);
    expect(pcChatRequest("POST", url)).toBe(true);
    expect(pcChatRequest("POST", url + "/extra")).toBe(false);
    expect((await call("GET", url)).status).toBe(404);
    const upload = await call("POST", url, { base: null, data, patch: { name: "디자인" } });
    expect(upload.status).toBe(200);
    const { bot: updated } = await upload.json() as NativeBotResponse;
    expect(updated.name).toBe("디자인");
    expect(updated.profile).toBeTruthy();
    expect((await call("GET", second)).status).toBe(404);
    const photo = await (await call("GET", url)).json() as { data: string; version: string };
    expect(photo.version).toBe(updated.profile!);
    const reading: AgentJob = { id: crypto.randomUUID(), method: "GET", path: url, query: "", headers: {}, body: null };
    const remote = await executeJob(reading, { nativeBots: native, chat: {} as ChatApiService });
    expect(remote.headers.get("Cache-Control")).toBe("no-store");
    expect(await remote.json()).toEqual(photo);
    expect((await executeJob(reading, { nativeBots: native })).status).toBe(503);
    expect((await new Bun.Image(Buffer.from(photo.data, "base64")).metadata()).format).toBe("webp");
    expect((await call("GET", url, undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await call("POST", url, { base: null, data: null, patch: { name: "덮어쓰기" } })).status).toBe(409);
    expect(native.store.bot(a.id)?.name).toBe("디자인");
    for (const bad of ["https://example.invalid", Buffer.from("<svg/>").toString("base64"), data.slice(0, 40), "A".repeat(2_100_000)]) {
      expect((await call("POST", url, { base: updated.profile, data: bad })).status).toBe(400);
    }
    expect((await call("POST", bot, { name: "새 이름" })).status).toBe(200);
    expect(await (await call("GET", url)).json()).toEqual(photo);
    expect((await call("POST", second, { base: null, data })).status).toBe(200);
    const listing = await (await call("GET", "/api/v1/bots/native")).text();
    expect(listing).not.toContain(photo.data);
    expect((await call("POST", url, { base: updated.profile, data: null })).status).toBe(200);
    expect((await call("GET", url)).status).toBe(404);
    expect((await call("GET", second)).status).toBe(200);
    await call("POST", "/api/v1/bots/native/" + b.id + "/delete", {});
    expect((await call("GET", second)).status).toBe(404);
    expect(existsSync(path.join(native.botsDirectory, ".profiles", b.id + ".webp"))).toBe(false);
  });

  test("봇 목록이 갱신되기 전에 저장해도 이전 설정으로 새 값과 사진을 덮지 않는다", async () => {
    const a = await create();
    const path = "/api/v1/bots/native/" + a.id;
    const patch = { name: "새 설정", expectedUpdatedAt: a.updatedAt };
    expect((await call("POST", path, patch)).status).toBe(200);
    expect((await call("POST", path, { ...patch, name: "지난 설정" })).status).toBe(409);
    expect((await call("POST", path + "/profile", { base: null, data: null, patch })).status).toBe(409);
    expect((await call("POST", path, { ...patch, expectedUpdatedAt: "어제" })).status).toBe(400);
    expect(native.store.bot(a.id)?.name).toBe("새 설정");
  });

  test("봇을 만들면 집 폴더가 생기고 채팅의 봇 목록에 곧바로 나온다", async () => {
    const empty = await (await call("GET", "/api/v1/bots/native")).json() as NativeBotListResponse;
    expect(empty).toMatchObject({ schemaVersion: 1, items: [], rate: null, apiKeySource: null });
    expect(empty.engines.map(({ engine, ok, version }) => [engine, ok, version])).toEqual(["claude", "codex", "antigravity", "grok"].map((engine) => [engine, true, "2.1.341"]));
    expect(empty.engines[0]!.testedVersion).toBe(CLAUDE_TESTED_VERSION);
    // 목록을 한 번 읽어 캐시에 담아 둔다. 만든 뒤에도 옛 목록이 나오면 안 된다.
    expect((await registry.chatBots()).items).toEqual([]);

    const project = path.join(f.dir, "project");
    const bot = await create({ description: "코드를 읽는다", level: "read", projectPaths: [`${project}${path.sep}`], model: "claude-sonnet-5-5" });
    expect(bot).toMatchObject({ name: "조수", description: "코드를 읽는다", engine: "claude", level: "read", projectPaths: [project], model: "claude-sonnet-5-5", effort: null,
      allowedTools: [], mcp: "", ask: false, enabled: true, running: 0, home: path.join(native.botsDirectory, bot.id) });
    expect(bot.id).toMatch(/^bot_[a-f0-9]{12}$/);
    const instructions = readFileSync(path.join(bot.home, "CLAUDE.md"), "utf8");
    expect(instructions).toContain("# 조수 — Relay 봇");
    expect(instructions).not.toContain(project);
    expect(botInstructions(bot)).toContain("권한 수준: **플랜**");
    expect(botInstructions(bot)).toContain(project);
    expect(readFileSync(path.join(bot.home, "SOUL.md"), "utf8")).toContain("# 조수");
    expect(existsSync(path.join(bot.home, "memory"))).toBe(true);

    expect((await registry.chatBots()).items).toEqual([{ id: `native:${bot.id}`, adapterId: "native", name: "조수", agent: "Claude Code", description: "코드를 읽는다", status: "online" }]);
    const listed = await (await call("GET", "/api/v1/bots/native")).json() as NativeBotListResponse;
    expect(listed.items.map((item) => item.id)).toEqual([bot.id]);
    expect(((await (await call("GET", `/api/v1/bots/native/${bot.id}`)).json()) as NativeBotResponse).bot.name).toBe("조수");
  });

  test("입력창의 `/`: 스킬과 명령, MCP 서버를 알려 주고, 이 PC의 MCP 서버를 봇에 켠다", async () => {
    mkdirSync(path.join(f.dir, "home"), { recursive: true });
    const secret = "열쇠-값";
    writeFileSync(path.join(f.dir, "home", ".claude.json"), JSON.stringify({ mcpServers: { docs: { command: "docs-server", env: { KEY: secret } } } }));
    const bot = await create();
    const at = `/api/v1/bots/native/${bot.id}`;
    const response = await call("GET", `${at}/commands`);
    expect(response.status).toBe(200);
    const text = await response.text();
    const listed = JSON.parse(text) as ChatCommandsResponse;
    expect(listed.items.filter(item => item.kind !== "command").map(({ kind, name, off }) => [kind, name, off ?? false])).toEqual([["skill", "pdf", false], ["mcp", "mcp:docs", false]]);
    expect(listed.items.filter(item => item.kind === "command").map(item => item.name)).toEqual(expect.arrayContaining(["compact", "model", "plan"]));
    expect(listed.items.some(item => item.name === "persistent")).toBe(false);
    // 지침 파일의 자리나 MCP 서버의 설정은 내보내지 않는다.
    for (const hidden of ["SKILL.md", secret, "docs-server"]) expect(text).not.toContain(hidden);

    const turned = await call("POST", `${at}/mcp`, { name: "docs" });
    expect(turned.status).toBe(200);
    expect(JSON.parse(((await turned.json()) as NativeBotResponse).bot.mcp)).toEqual({ mcpServers: { docs: { command: "docs-server", env: { KEY: secret } } } });
    const again = await (await call("GET", `${at}/commands`)).json() as ChatCommandsResponse;
    expect(again.items.find((item) => item.kind === "mcp")).toMatchObject({ name: "mcp:docs", origin: "이 봇" });
    expect(again.items.find((item) => item.kind === "mcp")!.off).toBeUndefined();

    expect((await call("POST", `${at}/mcp`, { name: "없는-서버" })).status).toBe(404);
    expect((await call("POST", `${at}/mcp`, { name: "docs", url: "http://x" })).status).toBe(400);
    expect((await call("POST", `${at}/commands`, {})).status).toBe(405);
    expect((await call("GET", `${at}/commands?q=1`)).status).toBe(400);
    // 한 채팅에서 다른 에이전트를 고르면 그 에이전트의 목록을 묻는다. 봇의 MCP 서버는 원래 에이전트의 것이라 나오지 않는다.
    const codex = await (await call("GET", `${at}/commands?engine=codex`)).json() as ChatCommandsResponse;
    expect(codex.items.map((item) => item.name)).toEqual(expect.arrayContaining(["pdf", "compact", "goal", "persistent"]));
    expect((await call("GET", `${at}/commands?engine=gpt`)).status).toBe(400);
    // 읽기 수준의 봇은 MCP 서버를 쓰지 않는다.
    const reader = await create({ name: "읽는 봇", level: "read" });
    expect((await call("POST", `/api/v1/bots/native/${reader.id}/mcp`, { name: "docs" })).status).toBe(400);
    expect(((await (await call("GET", `/api/v1/bots/native/${reader.id}/commands`)).json()) as ChatCommandsResponse).items.filter((item) => item.kind === "mcp")).toEqual([]);
  });

  test("입력창의 `@`: 봇의 작업 폴더에서 파일과 폴더를 찾는다", async () => {
    forgetBotFiles();
    const project = path.join(f.dir, "project");
    mkdirSync(path.join(project, "src", "web"), { recursive: true });
    mkdirSync(path.join(project, "node_modules", "chat"), { recursive: true });
    for (const file of ["README.md", "src/index.ts", "src/web/chat-window.tsx", "node_modules/chat/chat-window.tsx"]) writeFileSync(path.join(project, file), "");
    const bot = await create({ projectPaths: [project] });
    const find = async (q: string) => await (await call("GET", `/api/v1/bots/native/${bot.id}/files?q=${encodeURIComponent(q)}`)).json() as ChatFilesResponse;
    expect((await find("")).items.map((item) => [item.kind, item.at])).toEqual([["directory", "src"], ["file", "README.md"]]);
    expect((await find("chatwin")).items).toEqual([{ kind: "file", name: "chat-window.tsx", path: path.join(project, "src", "web", "chat-window.tsx"), at: "src/web/chat-window.tsx" }]);
    const inside = await find("src/");
    expect(inside.inside).toMatchObject({ kind: "directory", at: "src", path: path.join(project, "src") });
    expect(inside.items.map((item) => item.at)).toEqual(["src/web", "src/index.ts"]);
    // 작업 폴더 위로는 나가지 못한다.
    expect((await find("../")).items).toEqual([]);
    expect((await call("GET", `/api/v1/bots/native/${bot.id}/files?path=C`)).status).toBe(400);
    expect((await call("POST", `/api/v1/bots/native/${bot.id}/files`, {})).status).toBe(405);
  });

  test("에이전트마다 모델과 추론 강도를 알려 준다. 하나만 물을 수도 있다", async () => {
    const all = await (await call("GET", "/api/v1/bots/native/engines")).json() as NativeBotModelsResponse;
    expect(all.engines.map((item) => [item.engine, item.models.map((model) => model.id)])).toEqual([["claude", ["claude-model"]], ["codex", ["codex-model"]], ["antigravity", ["antigravity-model"]], ["grok", ["grok-model"]]]);
    const one = await (await call("GET", "/api/v1/bots/native/engines?engine=grok")).json() as NativeBotModelsResponse;
    expect(one.engines).toEqual([{ engine: "grok", models: [{ id: "grok-model", label: "grok", efforts: ["low", "high"] }], base: { efforts: ["low"] } }]);
    expect((await call("GET", "/api/v1/bots/native/engines?engine=cursor")).status).toBe(400);
    expect((await call("GET", "/api/v1/bots/native/engines?q=1")).status).toBe(400);
    expect((await call("POST", "/api/v1/bots/native/engines", {})).status).toBe(405);
  });

  test("에이전트 하나의 구독 사용량을 알려 주고, 알 수 없으면 까닭을 싣는다", async () => {
    const ask = async (query: string) => (await (await call("GET", `/api/v1/bots/native/usage${query}`)).json() as AgentUsageResponse).usage;
    expect(await ask("?engine=claude")).toMatchObject({ engine: "claude", plan: "max", windows: [{ label: "5시간", ratio: 0.41 }] });
    expect(await ask("?engine=codex")).toMatchObject({ engine: "codex", windows: [], reason: expect.any(String) });
    expect(await ask("?engine=grok")).toMatchObject({ engine: "grok", windows: [], reason: expect.any(String) });
    for (const query of ["", "?engine=cursor", "?engine=claude&x=1"]) expect((await call("GET", `/api/v1/bots/native/usage${query}`)).status).toBe(400);
    expect((await call("POST", "/api/v1/bots/native/usage", {})).status).toBe(405);
    expect((await call("GET", "/api/v1/bots/native/usage?engine=claude", undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });

  test("Claude 구독 조회 실패 시 같은 계정의 최근 실행에서 유효한 구간만 보인다", async () => {
    const bot = await create();
    const run = native.store.createRun({ botId: bot.id, sessionId: "usage-test", resume: false, limitMs: 60_000 });
    const dir = native.runner.dir(run);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "guide.json"), JSON.stringify({ account: versionOf("first") }));
    const at = Date.now();
    const rate = { at, fiveHour: { utilization: 0.6, resetsAt: Math.floor(at / 1000) - 1 }, sevenDay: { utilization: 0.32 } };
    native.store.updateRun(run.id, { rate, apiKeySource: "none" });
    const adapter = new NativeBotAdapter({
      ...native, resolveCli: () => ({ path: "claude-for-test" }), readVersion: async () => "2.1.341",
      accountMeta: (_, id = "first") => ({ id, label: id }), readUsage: async () => null,
    });
    const ask = async (account: string) => {
      const result = await serveNativeBots({ ...native, adapter }, "GET", "/api/v1/bots/native/usage", { engine: "claude", account }, undefined);
      return (result!.body as AgentUsageResponse).usage.windows;
    };
    expect(await ask("first")).toEqual([{ label: "7일", ratio: 0.32 }]);
    expect(await ask("second")).toEqual([]);
    // 막 시작해 한도를 아직 모르는 실행과 다른 계정의 실행이 더 최근이어도 같은 계정의 값을 찾는다.
    const fresh = native.store.createRun({ botId: bot.id, sessionId: "usage-fresh", resume: false, limitMs: 60_000 });
    native.store.updateRun(fresh.id, { apiKeySource: "none" });
    const other = native.store.createRun({ botId: bot.id, sessionId: "usage-other", resume: false, limitMs: 60_000 });
    mkdirSync(native.runner.dir(other), { recursive: true });
    writeFileSync(path.join(native.runner.dir(other), "guide.json"), JSON.stringify({ account: versionOf("second") }));
    native.store.updateRun(other.id, { apiKeySource: "none", rate: { at, sevenDay: { utilization: 0.9 } } });
    expect(await ask("first")).toEqual([{ label: "7일", ratio: 0.32 }]);
    expect(await ask("second")).toEqual([{ label: "7일", ratio: 0.9 }]);
    native.store.updateRun(run.id, { rate: { ...rate, at: at - 31 * 60_000 } });
    expect(await ask("first")).toEqual([]);
  });

  test("에이전트를 골라 봇을 만들고, 만든 뒤에는 바꾸지 못한다", async () => {
    const bot = await create({ engine: "grok", model: "grok-model", effort: "xhigh" });
    expect(bot).toMatchObject({ engine: "grok", model: "grok-model", effort: "xhigh" });
    expect(readFileSync(path.join(bot.home, "AGENTS.md"), "utf8")).toContain("# 조수 — Relay 봇");
    expect((await registry.chatBots()).items[0]!.agent).toBe("Grok");
    const changed = await call("POST", `/api/v1/bots/native/${bot.id}`, { engine: "claude" });
    expect(changed.status).toBe(400);
    expect(native.store.bot(bot.id)!.engine).toBe("grok");
  });

  test("고치면 준 항목만 바뀌고 지침 파일이 새 설정대로 다시 쓰이며, 끄면 줄 선 차례가 멈춘다", async () => {
    const bot = await create({ level: "read" });
    const edited = await call("POST", `/api/v1/bots/native/${bot.id}`, { level: "work", allowedTools: ["Bash(git status *)", "Bash(git status *)"], mcp: '{"mcpServers":{"docs":{"command":"npx"}}}', effort: "high" });
    expect(edited.status).toBe(200);
    expect((await edited.json() as NativeBotResponse).bot).toMatchObject({ name: "조수", level: "work", allowedTools: ["Bash(git status *)"], mcp: expect.stringContaining("docs"), effort: "high", enabled: true });
    expect(botInstructions(native.store.bot(bot.id)!)).toContain("권한 수준: **작업**");

    const run = native.store.createRun({ botId: bot.id, threadId: "cht_1", sessionId: "11111111-1111-4111-8111-111111111111", resume: false, limitMs: 60_000 });
    expect(((await (await call("GET", "/api/v1/bots/native")).json()) as NativeBotListResponse).items[0]!.running).toBe(1);
    const off = await (await call("POST", `/api/v1/bots/native/${bot.id}`, { enabled: false })).json() as NativeBotResponse;
    expect(off.bot).toMatchObject({ enabled: false, running: 0, level: "work" });
    expect(native.store.run(run.id)!.state).toBe("stopped");
    expect((await registry.chatBots()).items[0]!.status).toBe("paused");
  });

  test("잘못된 입력과 없는 봇은 아무것도 바꾸지 않고 거절한다", async () => {
    for (const body of [{ name: "" }, { name: "봇", level: "root" }, { name: "봇", projectPaths: ["relative/path"] }, { name: "봇", allowedTools: ["Bash(rm \"x\")"] },
      { name: "봇", model: "sonnet; rm -rf" }, { name: "봇", engine: "cursor" }, { name: "봇", mcp: "{" }, { name: "봇", owner: "me" }, { name: "줄\n바꿈" }]) {
      const response = await call("POST", "/api/v1/bots/native", body);
      expect(response.status).toBe(400);
      expect((await response.json() as { error: { code: string } }).error.code).toBe("INVALID_ARGUMENT");
    }
    expect(native.store.bots()).toEqual([]);
    expect(existsSync(native.botsDirectory)).toBe(false);
    expect((await call("GET", "/api/v1/bots/native/bot_000000000000")).status).toBe(404);
    expect((await call("POST", "/api/v1/bots/native/bot_000000000000", { name: "새 이름" })).status).toBe(404);
    expect((await call("POST", "/api/v1/bots/native/bot_000000000000/delete", {})).status).toBe(404);
    expect((await call("GET", "/api/v1/bots/native/not-a-bot")).status).toBe(404);
    expect((await call("GET", "/api/v1/bots/native?x=1")).status).toBe(400);
    expect((await call("GET", "/api/v1/bots/native/bot_000000000000/delete")).status).toBe(404);
  });

  test("다른 사이트의 요청과 출처 없는 쓰기는 받지 않는다", async () => {
    const bot = await create();
    expect((await call("GET", "/api/v1/bots/native", undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await call("GET", `/api/v1/bots/native/${bot.id}/soul`, undefined, { "Sec-Fetch-Site": "same-site" })).status).toBe(403);
    expect((await call("POST", "/api/v1/bots/native", { name: "몰래" }, { Origin: "http://127.0.0.1:9" })).status).toBe(403);
    expect((await call("POST", `/api/v1/bots/native/${bot.id}/delete`, {}, { Origin: "https://example.com" })).status).toBe(403);
    expect((await call("PUT", "/api/v1/bots/native", { name: "봇" })).status).toBe(405);
    expect(native.store.bots().map((item) => item.name)).toEqual(["조수"]);
  });

  test("성격(SOUL.md)과 기억을 읽고 고친다. 기억 폴더 밖은 건드리지 못한다", async () => {
    const bot = await create();
    const soul = await (await call("GET", `/api/v1/bots/native/${bot.id}/soul`)).json() as NativeBotTextResponse;
    expect(soul.text).toContain("한국어로 답합니다");
    const written = await (await call("POST", `/api/v1/bots/native/${bot.id}/soul`, { text: "# 조수\r\n\r\n- 반말로 답한다.\r\n" })).json() as NativeBotTextResponse;
    expect(written.text).toBe("# 조수\n\n- 반말로 답한다.\n");
    expect(readFileSync(path.join(bot.home, "SOUL.md"), "utf8")).toBe("# 조수\n\n- 반말로 답한다.\n");
    // 지침은 다음 차례에 다시 쓰여도 성격은 남는다.
    ensureHome(native.botsDirectory, native.store.bot(bot.id)!);
    expect(readFileSync(path.join(bot.home, "SOUL.md"), "utf8")).toContain("반말로 답한다");

    expect(((await (await call("GET", `/api/v1/bots/native/${bot.id}/memory`)).json()) as NativeBotMemoryResponse).files).toEqual([]);
    await call("POST", `/api/v1/bots/native/${bot.id}/memory`, { name: "취향.md", text: "- 표를 좋아한다" });
    const files = (await (await call("POST", `/api/v1/bots/native/${bot.id}/memory`, { name: "MEMORY.md", text: "- [취향](취향.md)" })).json() as NativeBotMemoryResponse).files;
    expect(files.map((file) => file.name)).toEqual(["MEMORY.md", "취향.md"]);
    expect(files[1]!.size).toBe(Buffer.byteLength("- 표를 좋아한다"));
    const read = await (await call("GET", `/api/v1/bots/native/${bot.id}/memory?name=${encodeURIComponent("취향.md")}`)).json() as NativeBotTextResponse;
    expect(read.text).toBe("- 표를 좋아한다");
    expect((await call("GET", `/api/v1/bots/native/${bot.id}/memory?name=none.md`)).status).toBe(404);

    writeFileSync(path.join(bot.home, "secret.md"), "밖의 파일", "utf8");
    for (const name of ["../secret.md", "..\\secret.md", "sub/a.md", "a.txt", "C:\\a.md", ".md", "a..md"]) {
      expect((await call("GET", `/api/v1/bots/native/${bot.id}/memory?name=${encodeURIComponent(name)}`)).status).toBe(400);
      expect((await call("POST", `/api/v1/bots/native/${bot.id}/memory`, { name, text: "x" })).status).toBe(400);
      expect((await call("POST", `/api/v1/bots/native/${bot.id}/memory/delete`, { name })).status).toBe(400);
    }
    expect(readFileSync(path.join(bot.home, "secret.md"), "utf8")).toBe("밖의 파일");
    expect((await call("POST", `/api/v1/bots/native/${bot.id}/memory`, { name: "a.md", text: "x".repeat(200_001) })).status).toBe(400);
    expect((await call("POST", `/api/v1/bots/native/${bot.id}/soul`, { text: "x".repeat(50_001) })).status).toBe(400);

    const left = (await (await call("POST", `/api/v1/bots/native/${bot.id}/memory/delete`, { name: "취향.md" })).json() as NativeBotMemoryResponse).files;
    expect(left.map((file) => file.name)).toEqual(["MEMORY.md"]);
    expect(existsSync(path.join(bot.home, "memory", "취향.md"))).toBe(false);
  });

  test("지우면 봇과 실행 기록·일지가 사라지고 성격과 기억은 남는다. purge를 주면 집 폴더까지 지운다", async () => {
    const bot = await create();
    const run = native.store.createRun({ botId: bot.id, threadId: "cht_1", sessionId: "11111111-1111-4111-8111-111111111111", resume: false, limitMs: 60_000 });
    mkdirSync(native.runner.dir(run), { recursive: true });
    writeFileSync(path.join(native.runner.dir(run), "out.jsonl"), "{}\n", "utf8");
    await call("POST", `/api/v1/bots/native/${bot.id}/memory`, { name: "MEMORY.md", text: "- 기억" });

    expect((await call("POST", `/api/v1/bots/native/${bot.id}/delete`, { purge: "yes" })).status).toBe(400);
    const removed = await call("POST", `/api/v1/bots/native/${bot.id}/delete`, {});
    expect(await removed.json()).toEqual({ schemaVersion: 1, removed: true, home: bot.home, purged: false });
    expect(native.store.bot(bot.id)).toBeNull();
    expect(native.store.run(run.id)).toBeNull();
    expect(existsSync(path.join(bot.home, "runs"))).toBe(false);
    expect(readFileSync(path.join(bot.home, "memory", "MEMORY.md"), "utf8")).toBe("- 기억");
    expect(existsSync(path.join(bot.home, "SOUL.md"))).toBe(true);
    expect((await registry.chatBots()).items).toEqual([]);

    const second = await create({ name: "둘째" });
    expect(await (await call("POST", `/api/v1/bots/native/${second.id}/delete`, { purge: true })).json()).toMatchObject({ removed: true, purged: true });
    expect(existsSync(second.home)).toBe(false);
    expect(existsSync(bot.home)).toBe(true);
  });

  test("에이전트 CLI가 없으면 목록이 까닭을 알리고, 봇 설정은 그대로 고칠 수 있다", async () => {
    native.runner.close();
    native = bots(f, { path: null, reason: "Claude Code CLI(claude)를 찾지 못했습니다." });
    const handle = handler(f.service, f.config, { nativeBots: native });
    const origin = `http://127.0.0.1:${f.config.webPort}`;
    const post = (pathname: string, body: unknown) => Promise.resolve(handle(new Request(`${origin}${pathname}`, {
      method: "POST", headers: { Host: new URL(origin).host, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) })));
    expect((await post("/api/v1/bots/native", { name: "조수" })).status).toBe(201);
    const list = await (await Promise.resolve(handle(new Request(`${origin}/api/v1/bots/native`, { headers: { Host: new URL(origin).host } })))).json() as NativeBotListResponse;
    expect(list.engines[0]).toEqual({ engine: "claude", ok: false, reason: "Claude Code CLI(claude)를 찾지 못했습니다.", testedVersion: CLAUDE_TESTED_VERSION });
    expect(list.items.map((item) => item.name)).toEqual(["조수"]);
  });
});

describe("relay bot CLI와 훅", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));

  /** 이 테스트를 돌리는 호스트의 세션·봇 환경이 새어 들지 않게 한다. */
  const clean = (extra: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
    ...process.env, RELAY_DATA_DIR: dir, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined,
    CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined, GROK_SESSION_ID: undefined, RELAY_CLAUDE_CLI: undefined, ...extra,
  });
  const relay = (args: string[], env: Record<string, string | undefined> = {}, stdin?: string) => {
    const result = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir],
      { cwd: root, env: clean(env), stdout: "pipe", stderr: "pipe", ...(stdin !== undefined ? { stdin: Buffer.from(stdin) } : {}) });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  const json = (args: string[], env: Record<string, string | undefined> = {}) => {
    const result = relay([...args, "--json"], env);
    return { ...result, data: JSON.parse(result.stdout || result.stderr) };
  };

  test("CLI로 만든 봇은 채팅의 봇 목록에 나오고, 고치고 지울 수 있다", async () => {
    const project = path.join(dir, "프로젝트 폴더");
    const added = json(["bot", "add", "조수", "--description", "코드를 읽는다", "--level", "read", "--project", project, "--allow", "Bash(git status *)"]);
    expect(added.code).toBe(0);
    expect(json(["bot", "add", "둘째", "--engine", "cursor"])).toMatchObject({ code: 2 });
    const bot = added.data.bot as NativeBotResponse["bot"];
    expect(bot).toMatchObject({ name: "조수", description: "코드를 읽는다", level: "read", projectPaths: [project], allowedTools: ["Bash(git status *)"], engine: "claude", enabled: true,
      home: path.join(dir, "bots", bot.id) });
    // 권한과 규칙은 차례마다 함께 보내고(botInstructions), 집 폴더에는 그 안내만 둔다.
    expect(readFileSync(path.join(bot.home, "CLAUDE.md"), "utf8")).toStartWith("# 조수 — Relay 봇\n");
    // 한글이 든 JSON은 \uXXXX로 적혀 어느 셸에서 읽어도 같은 값이다.
    expect(added.stdout).not.toMatch(/[가-힣]/);

    // 서버가 여는 것과 같은 저장소에서 채팅의 봇 목록을 읽는다(에이전트 CLI만 가짜다).
    const { loadConfig } = await import("../src/config");
    const { openDatabase } = await import("../src/db/database");
    const db = openDatabase(loadConfig(dir));
    try {
      const store = new NativeBotStore(db);
      const botsDirectory = path.join(dir, "bots");
      const adapter = new NativeBotAdapter({ store, runner: new BotRunner({ store, botsDirectory }), botsDirectory, resolveCli: () => ({ path: "claude-for-test" }), readVersion: async () => "2.1.341" });
      expect((await new BotRegistry([adapter]).chatBots()).items).toEqual([{ id: `native:${bot.id}`, adapterId: "native", name: "조수", agent: "Claude Code", description: "코드를 읽는다", status: "online" }]);
    } finally { db.close(); }

    const listed = json(["bot", "list"]);
    expect(listed.data.items.map((item: { id: string }) => item.id)).toEqual([bot.id]);
    expect(relay(["bot", "list"]).stdout).toContain(`조수 · Claude Code · 플랜 · 켜짐 · ID: ${bot.id}`);
    const shown = relay(["bot", "show", "조수"]);
    expect(shown.stdout).toContain(project);
    expect(shown.stdout).toContain("── SOUL.md ──");

    const edited = json(["bot", "edit", bot.id.slice(0, 8), "--level", "work", "--add-allow", "Bash(npm test *)", "--remove-allow", "Bash(git status *)", "--no-projects",
      "--description", "none", "--model", "claude-sonnet-5-5", "--disable"]);
    expect(edited.code).toBe(0);
    expect(edited.data.bot).toMatchObject({ level: "work", allowedTools: ["Bash(npm test *)"], projectPaths: [], description: "", model: "claude-sonnet-5-5", enabled: false, name: "조수" });
    expect(json(["bot", "edit", "조수", "--model", "none", "--enable"]).data.bot).toMatchObject({ model: null, enabled: true, level: "work" });

    expect(json(["bot", "edit", "조수"]).code).toBe(2);
    expect(json(["bot", "edit", "조수", "--level", "root"]).data.error.code).toBe("INVALID_ARGUMENT");
    expect(json(["bot", "show", "없는 봇"])).toMatchObject({ code: 3, data: { error: { code: "NOT_FOUND" } } });
    expect(json(["bot", "add", "둘째", "--project", "relative"]).data.bot.projectPaths).toEqual([path.resolve(root, "relative")]);

    const removed = json(["bot", "rm", "조수"]);
    expect(removed.data).toMatchObject({ id: bot.id, name: "조수", removed: true, purged: false });
    expect(existsSync(path.join(bot.home, "SOUL.md"))).toBe(true);
    expect(json(["bot", "rm", "둘째", "--purge"]).data.purged).toBe(true);
    expect(json(["bot", "list"]).data.items).toEqual([]);
  });

  test("봇의 실행 안에서도 봇을 관리한다", () => {
    const inside = { RELAY_BOT_ID: json(["bot", "add", "조수"]).data.bot.id };
    for (const args of [["bot", "list"], ["bot", "show", "조수"], ["bot", "add", "동료"], ["bot", "edit", "조수", "--level", "read"], ["bot", "rm", "동료", "--purge"]]) {
      expect(json(args, inside).code).toBe(0);
    }
    expect(json(["bot", "list"]).data.items).toMatchObject([{ name: "조수", level: "read" }]);
  });

  test("봇은 자기에게 준 권한과 고정 영역을 스스로 넓히지 못한다", () => {
    const folder = path.join(dir, "work"), rules = path.join(dir, "rules.md"), mcp = path.join(dir, "mcp.json");
    mkdirSync(path.join(folder, "docs"), { recursive: true });
    writeFileSync(rules, "# 주인이 정한 규칙\n- 짧게 답한다\n");
    writeFileSync(mcp, JSON.stringify({ mcpServers: { mine: { command: "mine" }, more: { command: "more" } } }));
    const add = (name: string, ...args: string[]) => json(["bot", "add", name, "--level", "work", ...args]).data.bot.id as string;
    const me = add("조수", "--project", folder, "--allow", "Bash(git status *)", "--mcp-file", mcp);
    add("동료");
    json(["bot", "soul", "조수", "--fixed-file", rules]);
    const inside = insideRun(dir, me);
    const refused = (...args: string[]) => { const result = json(["bot", ...args], inside); expect(result.code).toBe(2); expect(result.data.error.code).toBe("FORBIDDEN"); };
    const allowed = (...args: string[]) => expect(json(["bot", ...args], inside).code).toBe(0);

    refused("edit", "조수", "--level", "full");
    refused("edit", me, "--add-project", dir);
    refused("edit", "조수", "--add-allow", "Bash(rm *)");
    writeFileSync(mcp, JSON.stringify({ mcpServers: { mine: { command: "other" } } }));
    refused("edit", "조수", "--mcp-file", mcp);
    writeFileSync(rules, "# 봇이 바꾼 규칙\n");
    refused("soul", "조수", "--fixed-file", rules);
    expect(json(["bot", "show", "조수"]).data).toMatchObject({ bot: { level: "work", projectPaths: [folder], allowedTools: ["Bash(git status *)"] } });
    expect(json(["bot", "soul", "조수"]).data.fixed).toContain("주인이 정한 규칙");

    // 도는 차례를 확인할 수 없으면 다른 봇의 지침도 고치지 못한다.
    expect(json(["bot", "soul", "동료", "--fixed-file", rules], { RELAY_BOT_ID: me }).data.error.code).toBe("FORBIDDEN");

    // 줄이거나 빼는 일과 다른 봇의 일은 지금처럼 된다.
    allowed("edit", "조수", "--project", path.join(folder, "docs"), "--no-allows", "--description", "문서 담당");
    writeFileSync(mcp, JSON.stringify({ mcpServers: { more: { command: "more" } } }));
    allowed("edit", "조수", "--mcp-file", mcp);
    allowed("edit", "동료", "--level", "full", "--add-project", dir);
    allowed("soul", "동료", "--fixed-file", rules);
    expect(json(["bot", "soul", "동료"]).data.fixed).toContain("봇이 바꾼 규칙");
    expect(json(["bot", "soul", "동료", "--history"]).data.items[0]).toMatchObject({ by: "bot", note: "「조수」 봇이 고쳤습니다." });
    // 사람이 부르면 막지 않는다.
    expect(json(["bot", "edit", "조수", "--level", "full"]).code).toBe(0);
  });

  test("봇의 세션 훅은 일반 세션처럼 동작하고 내부 조회만 제외한다", () => {
    const bot = json(["bot", "add", "조수"]).data.bot as NativeBotResponse["bot"];
    const hook = (payload: Record<string, unknown>, env: Record<string, string | undefined> = {}, ...flags: string[]) =>
      relay(["hook", "claude", ...flags], env, JSON.stringify(payload));
    const recorded = (id: string) => json(["show", id, "--provider", "anthropic"]).code === 0;

    // 봇이 아닌 세션은 그대로 기록되고 안내를 받는다.
    const normal = hook({ session_id: "normal-session", cwd: root, hook_event_name: "SessionStart" });
    expect(JSON.parse(normal.stdout).hookSpecificOutput.additionalContext).toContain("relay-session");
    expect(recorded("normal-session")).toBe(true);

    const inside = { RELAY_BOT_ID: bot.id };
    const start = { session_id: "bot-env-session", cwd: root, hook_event_name: "SessionStart" };
    expect(JSON.parse(hook(start, inside).stdout).hookSpecificOutput.additionalContext).toContain("relay-session");
    expect(recorded(start.session_id)).toBe(true);
    expect(recorded("bot-home-session")).toBe(false);
    hook({ ...start, session_id: "bot-home-session", cwd: bot.home });
    expect(recorded("bot-home-session")).toBe(true);

    const id = start.session_id;
    expect(json(["update", "--session-id", id, "--summary", "작업 중"], inside).code).toBe(0);
    hook({ session_id: id, trigger: "manual" }, inside, "--compact");
    hook({ session_id: id, to_model: "claude-sonnet-5-5" }, inside, "--model-switch");
    hook({ session_id: id, reason: "logout" }, inside, "--end");
    const session = json(["show", id, "--provider", "anthropic"]).data.session;
    expect(session).toMatchObject({ compaction: { count: 1 }, model: "claude-sonnet-5-5", endReason: "logout" });

    const probe = hook({ ...start, session_id: "catalog" }, { RELAY_HOOK_IGNORE: "1" });
    expect(probe).toMatchObject({ code: 0, stdout: "{}\n", stderr: "" });
    expect(recorded("catalog")).toBe(false);
  });
});
