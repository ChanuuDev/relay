import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAT_FIRST_NOTE, type ChatDetailResponse, type NativeBot } from "@relay/core";
import { loadConfig } from "../src/config";
import { NativeBotAdapter, nativeTargetId, type NativeBotAdapterOptions } from "../src/bots/native.adapter";
import { botInstructions } from "../src/bots/native/home";
import { BotRunner, type BotRunnerOptions } from "../src/bots/native/runner";
import { killTree, readPids, type RunSpec } from "../src/bots/native/shim";
import { NativeBotStore } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { readConfig, writeConfig } from "../desktop/src/main/config";
import { cleanup, fixture, root, temporary } from "./helpers";

// 진짜 실행기·지킴이·어댑터·채팅 서비스를 잇고, 에이전트 CLI만 가짜(줄을 천천히 쓰는 스크립트)로 바꾼다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const AGENT = path.join(root, "tests/fixtures/native-bot/fake-agent.ts");

let f: ReturnType<typeof fixture>;
let store: NativeBotStore;
let runner: BotRunner;
let adapter: NativeBotAdapter;
let chat: ChatService;
let chats: ChatStore;
let botsDirectory: string;
let env: Record<string, string | undefined>;
let bot: NativeBot;

function build(runnerOptions: Partial<BotRunnerOptions> = {}, adapterOptions: Partial<NativeBotAdapterOptions> = {}) {
  runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 1_500, graceMs: 300, beatMs: 150, env, ...runnerOptions });
  adapter = new NativeBotAdapter({
    store, runner, botsDirectory,
    resolveCli: () => ({ path: "claude-for-test" }), readVersion: async () => "2.1.341",
    launcher: (_executable, args) => ({ command: process.execPath, args: [AGENT, ...args] }),
    ...adapterOptions,
  });
  chats = new ChatStore(f.db);
  chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
}

const newBot = (extra: Partial<NativeBot> = {}) => store.create({
  name: "조수", description: "코드를 읽는다", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], budgetUsd: null, enabled: true, ...extra,
});

async function until<T>(read: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("기다리던 상태가 오지 않았습니다.");
    await Bun.sleep(30);
  }
}

/** 화면이 묻지 않아도(sync 없이) 채팅이 끝난 상태가 될 때까지 기다린다. */
const rested = (id: string) => until(() => { const thread = chats.thread(id); return thread && thread.state !== "working" ? thread : null; });
const start = async (text: string, attachments: ChatDetailResponse["messages"][number]["attachments"] = []) => {
  const detail = await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(bot.id) }, text, attachments });
  await chat.settled();
  return detail;
};
const runOf = (threadId: string) => store.latestForThread(threadId)!;
const specOf = (threadId: string) => JSON.parse(readFileSync(path.join(runner.dir(runOf(threadId)), "run.json"), "utf8")) as RunSpec;

beforeEach(() => {
  f = fixture();
  store = new NativeBotStore(f.db);
  botsDirectory = path.join(f.dir, "bots");
  env = { ...process.env, FAKE_AGENT_SCENARIO: "ok" };
  bot = newBot();
  build();
});

afterEach(async () => {
  for (const run of store.liveRuns()) {
    const pids = readPids(path.join(botsDirectory, run.botId, "runs", run.id));
    for (const pid of [pids.child, pids.shim, run.pid]) if (pid) killTree(pid);
  }
  await chat.settled();
  chat.close();
  runner.close();
  await Bun.sleep(150);
  f.close();
});

describe("Relay 봇 어댑터", () => {
  test("CLI가 없거나 꺼 두면 상태에 까닭이 보이고, 있으면 버전과 함께 봇 목록이 나온다", async () => {
    expect(await adapter.health()).toEqual({ ok: true, version: "2.1.341" });
    const off = newBot({ name: "쉬는 봇", enabled: false });
    const registry = new BotRegistry([adapter]);
    const listed = await registry.chatBots();
    expect(listed.adapters).toEqual([{ id: "native", label: "Relay 봇", ok: true, version: "2.1.341", count: 2 }]);
    expect(listed.items).toEqual([
      { id: nativeTargetId(off.id), adapterId: "native", name: "쉬는 봇", agent: "Claude Code", description: "코드를 읽는다", status: "paused" },
      { id: nativeTargetId(bot.id), adapterId: "native", name: "조수", agent: "Claude Code", description: "코드를 읽는다", status: "online" },
    ]);
    const missing = new NativeBotAdapter({ store, runner, botsDirectory, resolveCli: () => ({ path: null, reason: "Claude Code CLI(claude)를 찾지 못했습니다." }) });
    expect(await missing.health()).toEqual({ ok: false, reason: "Claude Code CLI(claude)를 찾지 못했습니다." });
    const disabled = new NativeBotAdapter({ store, runner, botsDirectory, config: { enabled: false } });
    expect((await disabled.health()).reason).toContain("꺼져 있습니다");
    const broken = new NativeBotAdapter({ store, runner, botsDirectory, resolveCli: () => ({ path: "claude" }), readVersion: async () => null });
    expect((await broken.health()).ok).toBe(false);
  });

  test("새 채팅: 집 폴더와 지침을 갖추고 새 세션으로 띄우며, 화면이 묻지 않아도 끝난 답이 채팅에 적힌다", async () => {
    const attachment = path.join(f.dir, "자료", "메모.txt");
    mkdirSync(path.dirname(attachment), { recursive: true });
    writeFileSync(attachment, "첨부 내용");
    const started = await start("배포 절차를 정리해 줘", [{ kind: "file", name: "메모.txt", path: attachment }]);
    const id = started.thread.id;
    const working = chats.thread(id)!;
    expect(working.state).toBe("working");
    expect(working.externalRef).toMatchObject({ engine: "claude" });
    const run = runOf(id);
    expect(working.externalRef).toEqual({ engine: "claude", sessionId: run.sessionId, runId: run.id });
    expect(run).toMatchObject({ botId: bot.id, kind: "chat", threadId: id, resume: false });

    // 아무도 조회하지 않는다. 실행기가 끝났다고 알리면 채팅 서비스가 받아 적는다.
    const idle = await rested(id);
    expect(idle.state).toBe("idle");
    const messages = chats.messages(id);
    expect(messages[1]).toMatchObject({ role: "assistant", state: "done", error: null });
    expect(messages[1]!.text.startsWith(`받은 말: ${CHAT_FIRST_NOTE}`)).toBe(true);
    expect(messages[1]!.text).toContain("배포 절차를 정리해 줘");
    expect(messages[1]!.text).toContain(`- 파일: ${attachment}`);
    expect(messages[1]!.activity).toMatchObject({ tools: 1, lastTool: "Read", stats: { turns: 2, costUsd: 0.0012 } });
    expect(messages[1]!.activity!.steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "done", detail: "C:/relay/demo/SOUL.md" }]);

    const home = path.join(botsDirectory, bot.id);
    expect(readFileSync(path.join(home, "CLAUDE.md"), "utf8")).toBe(botInstructions(bot));
    expect(readFileSync(path.join(home, "CLAUDE.md"), "utf8")).toContain("@SOUL.md");
    expect(existsSync(path.join(home, "SOUL.md"))).toBe(true);
    expect(existsSync(path.join(home, "memory"))).toBe(true);
    expect(existsSync(path.join(home, "AGENTS.md"))).toBe(false);

    const spec = specOf(id);
    expect(spec.cwd).toBe(home);
    expect(spec.attempts).toHaveLength(1);
    const args = spec.attempts[0]!.args;
    expect(args.slice(0, 7)).toEqual([AGENT, "-p", "--output-format", "stream-json", "--verbose", "--session-id", run.sessionId]);
    expect(args[args.indexOf("--name") + 1]).toBe("조수 · 배포 절차를 정리해 줘");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    const settingsFile = args[args.indexOf("--settings") + 1]!;
    expect(settingsFile).toBe(path.join(runner.dir(run), "settings.json"));
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { autoMemoryDirectory: string; permissions: { allow: string[]; deny: string[] } };
    expect(settings.autoMemoryDirectory).toBe(path.join(home, "memory"));
    expect(settings.permissions.allow.some((rule) => rule.startsWith("Read(//") && rule.endsWith("/자료/메모.txt)"))).toBe(true);
    expect(settings.permissions.deny).toContain("Bash(relay bot *)");
  }, 30_000);

  test("이어 말하면 같은 세션을 --resume으로 잇고, 세션이 없을 때를 위해 앞선 대화를 실은 새 세션 시도를 함께 준비한다", async () => {
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    const first = runOf(id);
    chat.send(id, { text: "둘째 말", attachments: [] });
    await chat.settled();
    await rested(id);
    const second = runOf(id);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ sessionId: first.sessionId, resume: true, state: "done" });
    const spec = specOf(id);
    expect(spec.attempts).toHaveLength(2);
    expect(spec.attempts[0]!.args.slice(5, 8)).toEqual(["--resume", first.sessionId, "--allow-account-switch"]);
    expect(spec.attempts[1]!.args.slice(5, 7)).toEqual(["--session-id", spec.attempts[1]!.sessionId]);
    expect(spec.attempts[1]!.sessionId).not.toBe(first.sessionId);
    expect(readFileSync(path.join(runner.dir(second), "in.txt"), "utf8")).toBe("둘째 말");
    const fresh = readFileSync(path.join(runner.dir(second), "in-2.txt"), "utf8");
    expect(fresh).toContain("이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다");
    expect(fresh).toContain("[사용자]");
    expect(fresh).toContain("[조수]\n받은 말:");
    expect(fresh.endsWith("둘째 말")).toBe(true);
    expect(chats.messages(id).map((message) => message.state)).toEqual(["done", "done", "done", "done"]);
  }, 40_000);

  test("세션을 찾지 못하면 새 세션으로 답하고, 채팅은 그 뒤로 새 세션을 잇는다", async () => {
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    const first = runOf(id);
    env.FAKE_AGENT_SCENARIO = "missing";
    chat.send(id, { text: "이어서", attachments: [] });
    await chat.settled();
    const thread = await rested(id);
    const second = runOf(id);
    expect(second.state).toBe("done");
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(thread.externalRef).toEqual({ engine: "claude", sessionId: second.sessionId, runId: second.id });
    expect(chats.messages(id).at(-1)!.text).toContain("이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다");
  }, 40_000);

  test("멈추면 봇이 실제로 끝나고 그때까지의 걸음이 남으며, 다시 보내면 같은 대화에서 이어진다", async () => {
    env.FAKE_AGENT_SCENARIO = "slow";
    const id = (await start("오래 걸리는 일")).thread.id;
    await until(() => runOf(id).activity?.tools === 1);
    const pids = await until(() => { const found = readPids(runner.dir(runOf(id))); return found.child ? found : null; });
    // 답하는 중에는 이어 말할 수 없다.
    expect(() => chat.send(id, { text: "끼어들기", attachments: [] })).toThrow("봇이 답하는 중입니다");

    const stopped = await chat.stop(id);
    expect(stopped.thread.state).toBe("idle");
    expect(stopped.messages[1]).toMatchObject({ state: "failed", error: "답을 멈췄습니다. 다시 보내면 같은 대화에서 이어집니다." });
    expect(stopped.messages[1]!.activity!.steps!.at(-1)).toMatchObject({ kind: "tool", name: "Read", state: "failed" });
    expect(runOf(id).state).toBe("stopped");
    await until(() => { try { process.kill(pids.child!, 0); return false; } catch { return true; } });

    env.FAKE_AGENT_SCENARIO = "ok";
    chat.retry(id);
    await chat.settled();
    await rested(id);
    expect(runOf(id)).toMatchObject({ resume: true, sessionId: stopped.thread.externalRef!.sessionId as string, state: "done" });
    expect(chats.messages(id)[1]).toMatchObject({ state: "done", error: null });
  }, 40_000);

  test("자리가 없으면 차례를 기다린다고 알리고, 앞의 차례가 끝나면 이어서 답한다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({ maxRuns: 1 });
    const other = newBot({ name: "둘째 봇" });
    env.FAKE_AGENT_DELAY = "600";
    const first = (await start("하나")).thread.id;
    const second = await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(other.id) }, text: "둘", attachments: [] });
    await chat.settled();
    expect(runOf(second.thread.id).state).toBe("queued");
    const waiting = await adapter.chatSync({ threadId: second.thread.id, targetName: "둘째 봇", externalRef: chats.thread(second.thread.id)!.externalRef });
    expect(waiting).toMatchObject({ state: "working", activity: { queued: true } });
    await rested(first);
    await rested(second.thread.id);
    expect(chats.messages(second.thread.id)[1]).toMatchObject({ state: "done" });
    expect(chats.messages(second.thread.id)[1]!.activity!.queued).toBeUndefined();
  }, 40_000);

  test("채팅을 지우면 돌던 답을 멈추고 일지도 지운다", async () => {
    env.FAKE_AGENT_SCENARIO = "slow";
    const id = (await start("지울 채팅")).thread.id;
    await until(() => runOf(id).activity?.tools === 1);
    const run = runOf(id);
    const dir = runner.dir(run);
    expect(existsSync(dir)).toBe(true);
    chat.remove(id);
    expect(store.run(run.id)!.state).toBe("stopped");
    await until(() => !existsSync(dir));
    expect(chats.thread(id)).toBeNull();
  }, 30_000);

  test("꺼 둔 봇·지워진 봇·CLI가 없는 때에는 까닭과 함께 실패로 적는다", async () => {
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    store.update(bot.id, { enabled: false });
    chat.send(id, { text: "꺼진 뒤", attachments: [] });
    await chat.settled();
    expect(chats.thread(id)).toMatchObject({ state: "failed", error: "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요." });
    store.remove(bot.id);
    chat.retry(id);
    await chat.settled();
    expect(chats.thread(id)!.error).toContain("이 봇을 찾을 수 없습니다");
  }, 30_000);

  test("실행 기록이 사라진 답은 다시 보내라고 알린다", async () => {
    expect(await adapter.chatSync({ threadId: "cht_x", targetName: "조수", externalRef: { engine: "claude", sessionId: "s", runId: "run_none" } }))
      .toMatchObject({ state: "failed", error: "이 답의 실행 기록을 찾을 수 없습니다. 다시 보내 주세요." });
    expect(await adapter.chatStop({ threadId: "cht_x", targetName: "조수", externalRef: null })).toEqual({ stopped: false });
  });
});

describe("bots.native 설정", () => {
  test("데스크톱 앱이 설정을 다시 써도 봇 설정과 공휴일 인증키는 남는다", () => {
    const dir = temporary();
    const before = process.env.RELAY_DATA_DIR;
    process.env.RELAY_DATA_DIR = dir;
    try {
      writeFileSync(path.join(dir, "config.json"), JSON.stringify({ schemaVersion: 2, webPort: 7474, retentionDays: 30, holidayApiKey: "key", bots: { native: { maxRuns: 3 }, orca: { enabled: false } } }));
      const written = writeConfig({ ...readConfig(), webPort: 7480 });
      expect(written.webPort).toBe(7480);
      const config = loadConfig(dir);
      expect(config.webPort).toBe(7480);
      expect(config.bots).toEqual({ orca: { enabled: false }, native: { maxRuns: 3 } });
      expect(config.holidayApiKey).toBe("key");
    } finally {
      if (before === undefined) delete process.env.RELAY_DATA_DIR; else process.env.RELAY_DATA_DIR = before;
      cleanup(dir);
    }
  });

  test("아는 키를 받아 정리하고, 모르는 키와 범위를 벗어난 값은 거절한다", () => {
    const dir = temporary();
    try {
      const write = (bots: unknown) => writeFileSync(path.join(dir, "config.json"), JSON.stringify({ bots }));
      write({ native: { enabled: true, claudeCli: " C:/tools/claude.exe ", maxRuns: 3, turnMinutes: 45, journalDays: 0, acceptRemote: false }, orca: { enabled: false } });
      expect(loadConfig(dir).bots).toEqual({ orca: { enabled: false }, native: { enabled: true, acceptRemote: false, claudeCli: "C:/tools/claude.exe", maxRuns: 3, turnMinutes: 45, journalDays: 0 } });
      write({ native: { model: "x" } });
      expect(() => loadConfig(dir)).toThrow("bots.native에 허용하지 않는 키");
      write({ native: { maxRuns: 0 } });
      expect(() => loadConfig(dir)).toThrow();
      write({ native: { claudeCli: "" } });
      expect(() => loadConfig(dir)).toThrow("bots.native.claudeCli");
      write({ codex: {} });
      expect(() => loadConfig(dir)).toThrow("알 수 없는 키");
    } finally { cleanup(dir); }
  });
});
