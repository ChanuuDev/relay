import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { nativeBotEngineNote, nativeBotMcpServers, nativeBotMemoryName, parseNativeBotInput, parseNativeBotText, NATIVE_BOT_ENGINES, type NativeBotInput } from "@relay/core";
import { loadConfig } from "../src/config";
import { DB_VERSION, openDatabase } from "../src/db/database";
import v16Schema from "../src/db/migrations/016_init.sql" with { type: "text" };
import { NATIVE_BOT_ID, NativeBotStore } from "../src/bots/native/store";
import { cleanup, fixture, temporary } from "./helpers";

const input = (extra: Partial<NativeBotInput> = {}): NativeBotInput => ({
  name: "조수", description: "", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, ...extra,
});

describe("내장 봇 입력 검사", () => {
  test("기본값을 채우고, 폴더 끝의 구분자를 떼고, 같은 값은 한 번만 남긴다", () => {
    expect(parseNativeBotInput({ name: "  조수  " })).toEqual(input({ level: "full" }));
    expect(parseNativeBotInput({ name: "조수", ask: true }).level).toBe("work");
    expect(parseNativeBotInput({ name: "조수", allowedTools: ["WebFetch"] }).level).toBe("work");
    expect(() => parseNativeBotInput({ level: null }, true)).toThrow("level");
    const parsed = parseNativeBotInput({
      name: "조수", description: "코드를 읽는다", model: "claude-sonnet-5-5", effort: "high", level: "read",
      projectPaths: ["C:\\work\\relay\\", "C:\\work\\relay", "/home/me/work/"], allowedTools: ["Bash(git status *)", "WebFetch", "Bash(git status *)"],
      enabled: false,
    });
    expect(parsed).toEqual({
      name: "조수", description: "코드를 읽는다", engine: "claude", model: "claude-sonnet-5-5", effort: "high", level: "read",
      projectPaths: ["C:\\work\\relay", "/home/me/work"], allowedTools: ["Bash(git status *)", "WebFetch"], mcp: "", ask: false, enabled: false,
    });
    expect(parseNativeBotInput({ name: "조수", ask: true }).ask).toBe(true);
    expect(() => parseNativeBotInput({ name: "조수", ask: "yes" })).toThrow();
  });

  test("고치기는 준 항목만 돌려준다", () => {
    expect(parseNativeBotInput({ level: "full" }, true)).toEqual({ level: "full" });
    expect(parseNativeBotInput({ model: "" }, true)).toEqual({ model: null });
  });

  test("명령 인자를 깨뜨릴 수 있는 값과 모르는 항목을 거절한다", () => {
    expect(() => parseNativeBotInput({})).toThrow("name");
    expect(() => parseNativeBotInput({ name: "a", extra: 1 })).toThrow("허용하지 않는 항목");
    expect(() => parseNativeBotInput({ name: "a\nb" })).toThrow("한 줄");
    expect(() => parseNativeBotInput({ name: "a", level: "admin" })).toThrow("level");
    expect(() => parseNativeBotInput({ name: "a", model: "sonnet --dangerously-skip-permissions" })).toThrow("모델 이름");
    expect(() => parseNativeBotInput({ name: "a", effort: "extreme" })).toThrow("effort");
    expect(() => parseNativeBotInput({ name: "a", projectPaths: ["relative/path"] })).toThrow("절대 경로");
    expect(() => parseNativeBotInput({ name: "a", allowedTools: ["Bash(echo \"x\")"] })).toThrow("도구 규칙");
    expect(() => parseNativeBotInput({ name: "a", allowedTools: ["Bash(a) --permission-mode bypassPermissions"] })).toThrow("도구 규칙");
    expect(() => parseNativeBotInput({ name: "a", budgetUsd: 1 })).toThrow("허용하지 않는 항목");
    expect(() => parseNativeBotInput({ name: "a", enabled: "yes" })).toThrow("enabled");
  });

  test("에이전트는 넷 가운데 하나이고, 만들 때만 고른다", () => {
    for (const engine of NATIVE_BOT_ENGINES) expect(parseNativeBotInput({ name: "a", engine, effort: "ultra" })).toMatchObject({ engine, effort: "ultra" });
    expect(() => parseNativeBotInput({ name: "a", engine: "cursor" })).toThrow("claude·codex·antigravity·grok");
    expect(() => parseNativeBotInput({ engine: "codex" }, true)).toThrow("만들 때만");
    expect(nativeBotEngineNote("claude", "work")).toBeNull();
    expect(nativeBotEngineNote("codex", "work")).toContain("샌드박스");
    expect(nativeBotEngineNote("grok", "full")).toBeNull();
  });

  test("MCP 설정은 가지런히 하고, 깨진 글과 서버가 아닌 것을 거절한다", () => {
    const mcp = (value: unknown) => parseNativeBotInput({ mcp: typeof value === "string" ? value : JSON.stringify(value) }, true).mcp!;
    const text = mcp({ mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"], env: { MODE: "read" } }, "my-api": { type: "http", url: "https://example.com/mcp" } } });
    expect(JSON.parse(text)).toEqual({ mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"], env: { MODE: "read" } }, "my-api": { type: "http", url: "https://example.com/mcp" } } });
    expect(nativeBotMcpServers(text)).toEqual(["docs", "my-api"]);
    for (const empty of ["", "  ", "{}", '{"mcpServers":{}}']) expect(mcp(empty)).toBe("");
    expect(nativeBotMcpServers("")).toEqual([]);
    expect(() => mcp("{ mcpServers: ")).toThrow("JSON");
    expect(() => mcp([])).toThrow("mcpServers");
    expect(() => mcp({ docs: { command: "npx" } })).toThrow("mcpServers 안에");
    expect(() => mcp({ mcpServers: { "a__b": { command: "x" } } })).toThrow("서버 이름");
    expect(() => mcp({ mcpServers: { "a b": { command: "x" } } })).toThrow("서버 이름");
    expect(() => mcp({ mcpServers: { a: {} } })).toThrow("command나");
    expect(() => mcp({ mcpServers: { a: { command: "x", url: "https://example.com" } } })).toThrow("command나");
    expect(() => mcp({ mcpServers: { a: { url: "https://example.com" } } })).toThrow("type");
    expect(() => mcp({ mcpServers: { a: { command: "x", args: "y" } } })).toThrow("args");
    expect(() => mcp({ mcpServers: { a: { command: "x", env: { A: 1 } } } })).toThrow("env");
    expect(() => mcp("x".repeat(20_001))).toThrow("20,000");
  });

  test("지침 글은 줄바꿈을 맞추고 한도를 지키며, 기억 파일 이름은 폴더를 벗어나지 못한다", () => {
    expect(parseNativeBotText({ text: "가\r\n나" })).toBe("가\n나");
    expect(() => parseNativeBotText({ text: "가".repeat(11) }, 10)).toThrow("10자");
    expect(() => parseNativeBotText({ text: 1 })).toThrow("문자열");
    expect(nativeBotMemoryName("MEMORY.md")).toBe("MEMORY.md");
    expect(nativeBotMemoryName("사용자 취향.md")).toBe("사용자 취향.md");
    for (const bad of ["../a.md", "a/b.md", "a\\b.md", "a.txt", ".hidden.md", "a..md", ""]) expect(() => nativeBotMemoryName(bad)).toThrow("기억 파일 이름");
  });
});

describe("내장 봇 저장소", () => {
  let f: ReturnType<typeof fixture>;
  let clock: number;
  let store: NativeBotStore;
  beforeEach(() => { f = fixture(); clock = 1_000; store = new NativeBotStore(f.db, () => (clock += 10)); });
  afterEach(() => f.close());

  test("봇을 만들고 고치고 이름으로 찾는다", () => {
    const bot = store.create(input({ name: "조수", projectPaths: ["C:/work/relay"], allowedTools: ["Bash(git status *)"], mcp: '{"mcpServers":{"a":{"command":"x"}}}' }));
    expect(bot.id).toMatch(NATIVE_BOT_ID);
    expect(bot).toMatchObject({ name: "조수", engine: "claude", model: null, effort: null, level: "work", projectPaths: ["C:/work/relay"], allowedTools: ["Bash(git status *)"], mcp: '{"mcpServers":{"a":{"command":"x"}}}', enabled: true });
    expect(store.find("조수")?.id).toBe(bot.id);
    expect(store.find(bot.id)?.id).toBe(bot.id);
    const changed = store.update(bot.id, { level: "read", model: "haiku", enabled: false, mcp: "" })!;
    expect(store.create(input({ name: "코덱스", engine: "codex", effort: "ultra" }))).toMatchObject({ engine: "codex", effort: "ultra", mcp: "" });
    expect(store.remove(store.find("코덱스")!.id)).toBe(true);
    expect(changed).toMatchObject({ mcp: "", engine: "claude", name: "조수", level: "read", model: "haiku", enabled: false, projectPaths: ["C:/work/relay"] });
    expect(changed.updatedAt).toBeGreaterThan(bot.updatedAt);
    expect(store.update("bot_000000000000", { level: "full" })).toBeNull();
    store.create(input({ name: "조수" }));
    expect(store.find("조수")).toBeNull();
    expect(store.bots().map(item => item.name)).toEqual(["조수", "조수"]);
  });

  test("실행은 줄 선 순서대로 나오고, 끝난 결과와 수치를 그대로 돌려준다", () => {
    const bot = store.create(input());
    const first = store.createRun({ botId: bot.id, threadId: "cht_1", sessionId: "11111111-1111-4111-8111-111111111111", resume: false, limitMs: 60_000 });
    const second = store.createRun({ botId: bot.id, threadId: "cht_2", sessionId: "22222222-2222-4222-8222-222222222222", resume: true, limitMs: 60_000 });
    expect(first).toMatchObject({ kind: "chat", state: "queued", resume: false, pid: null, reply: null, activity: null });
    expect(store.liveRuns().map(run => run.id)).toEqual([first.id, second.id]);
    expect(store.liveCounts().get(bot.id)).toBe(2);

    store.updateRun(first.id, { state: "running", pid: 4321, startedAt: 2_000 });
    const done = store.updateRun(first.id, {
      state: "done", endedAt: 3_000, reply: "끝냈습니다", turns: 3, costUsd: 0.0123, model: "claude-haiku-5-5", cliVersion: "2.1.341", apiKeySource: "none",
      activity: { tools: 1, lastTool: "Read", notes: [], errors: [], steps: [{ kind: "tool", name: "Read", state: "done", detail: "SOUL.md" }], stats: { turns: 3, costUsd: 0.0123 } },
      usage: { input_tokens: 10 }, rate: { status: "allowed", at: 2_500, fiveHour: { utilization: 0.2 } },
    })!;
    expect(done).toMatchObject({ state: "done", pid: 4321, startedAt: 2_000, endedAt: 3_000, reply: "끝냈습니다", turns: 3, costUsd: 0.0123, apiKeySource: "none", usage: { input_tokens: 10 } });
    expect(done.activity?.steps).toEqual([{ kind: "tool", name: "Read", state: "done", detail: "SOUL.md" }]);
    expect(store.liveRuns().map(run => run.id)).toEqual([second.id]);
    expect(store.isLive(done)).toBe(false);
    expect(store.isLive(store.run(second.id))).toBe(true);
    expect(store.latestForThread("cht_1")?.id).toBe(first.id);
    expect(store.latestForThread("cht_none")).toBeNull();
    expect(store.latestWithRate()?.rate).toEqual({ status: "allowed", at: 2_500, fiveHour: { utilization: 0.2 } });
  });

  test("봇을 지우면 그 실행 기록도 함께 지워진다", () => {
    const bot = store.create(input());
    const run = store.createRun({ botId: bot.id, sessionId: "11111111-1111-4111-8111-111111111111", resume: false, limitMs: 1 });
    expect(store.remove(bot.id)).toBe(true);
    expect(store.run(run.id)).toBeNull();
    expect(store.remove(bot.id)).toBe(false);
  });
});

describe("v17 마이그레이션", () => {
  test("v16 저장소는 제자리에서 봇 표를 얻고 채팅을 그대로 둔다", () => {
    const dir = temporary();
    try {
      const db = new Database(path.join(dir, "relay.db"));
      db.exec(v16Schema);
      db.exec("PRAGMA user_version = 16");
      db.query("INSERT INTO chat_threads (id, adapter_id, target_id, title, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("cht_1", "orca", "orca:1", "기존 채팅", 1, 1, 1);
      db.close();
      const writer = openDatabase(loadConfig(dir));
      try {
        expect(writer.query("PRAGMA user_version").get()).toEqual({ user_version: DB_VERSION });
        expect(writer.query("SELECT id, title FROM chat_threads").all()).toEqual([{ id: "cht_1", title: "기존 채팅" }]);
        const store = new NativeBotStore(writer);
        const bot = store.create(input());
        expect(store.bots()).toHaveLength(1);
        expect(() => writer.query("UPDATE native_bots SET level = 'admin' WHERE id = ?").run(bot.id)).toThrow();
        expect(writer.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      } finally { writer.close(); }
    } finally { cleanup(dir); }
  });
});
