import { botPlace, saveMemory, saveSoul } from "../src/bots/native/self";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAT_FIRST_NOTE, compileBlueprint, createDefaultGraph, type Blueprint, type BotDelivery, type ChatDetailResponse, type NativeBot } from "@relay/core";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { loadConfig } from "../src/config";
import { NativeBotAdapter, nativeTargetId, type NativeBotAdapterOptions } from "../src/bots/native.adapter";
import { turnsDirectory } from "../src/bots/native/home";
import { BotRunner, controlFile, type BotRunnerOptions, type TurnWatcher } from "../src/bots/native/runner";
import { killTree, readPids, type RunSpec } from "../src/bots/native/shim";
import { NativeBotStore, type BotRun } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { TurnWatch } from "../src/vcs/turns";
import { cleanup, fixture, root, temporary } from "./helpers";
import { cleanUp, fresh, SLOW } from "./vcs-helpers";

// 진짜 실행기·지킴이·어댑터·채팅 서비스를 잇고, 에이전트 CLI만 가짜(줄을 천천히 쓰는 스크립트)로 바꾼다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const AGENT = path.join(root, "tests/fixtures/native-bot/fake-agent.ts");
/** Codex·Grok·Antigravity의 줄 모양을 흉내 낸다. */
const ENGINES = path.join(root, "tests/fixtures/native-bot/fake-engines.ts");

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
  runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, env, ...runnerOptions });
  chats = new ChatStore(f.db);
  adapter = new NativeBotAdapter({
    store, runner, botsDirectory, chats,
    resolveCli: () => ({ path: process.execPath, prefix: [AGENT] }), readVersion: async () => "2.1.341",
    ...adapterOptions,
  });
  chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
}

const newBot = (extra: Partial<NativeBot> = {}) => store.create({
  name: "조수", description: "코드를 읽는다", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, ...extra,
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
/** 봇에게 보낸 글: 표준 입력으로 준 사용자 말 한 줄(JSON)의 글. */
const saidIn = (run: BotRun, file = "in.txt") => (JSON.parse(readFileSync(path.join(runner.dir(run), file), "utf8")) as { message: { content: Array<{ text: string }> } }).message.content[0]!.text;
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
  test("/goal Claude Code는 안내와 조건을 별도 블록으로 전하고 중단 후 세션에서 해제한다", async () => {
    const objective = "표지의 표기 검토 #slow";
    const id = (await start("/goal " + objective)).thread.id;
    await until(() => runOf(id).activity?.goal?.status === "active");
    const run = runOf(id);
    const content = JSON.parse(readFileSync(path.join(runner.dir(run), "in.txt"), "utf8")).message.content;
    expect(content[0].text).toContain("[현재 실행]");
    expect(content[0].text).not.toContain(objective);
    expect(content.at(-1).text).toBe("/goal " + objective);
    expect(run.activity?.goal).toEqual({ status: "active", objective });
    await chat.stop(id);
    expect(runOf(id)).toMatchObject({ state: "stopped", activity: { goal: { status: "cleared" } } });
    await chat.send(id, { text: "일반 대화", attachments: [] });
    await chat.settled(); await rested(id);
    expect(runOf(id).resume).toBe(true);
    expect(runOf(id).activity?.goal).toBeUndefined();
  });

  test("/goal 한도 회복을 기다리던 작업도 중단하면 목표가 남지 않는다", async () => {
    const id = (await start("/goal 조건 확인 #limit")).thread.id;
    await until(() => runOf(id).state === "queued" && runOf(id).activity?.rateLimit);
    await chat.stop(id);
    const run = runOf(id);
    expect(run).toMatchObject({ state: "stopped", activity: { queued: false, goal: { status: "stopped" } } });
    expect(run.activity?.rateLimit).toBeUndefined();
  });

  test("/goal 너무 긴 조건은 CLI에 일반 작업으로 넘기지 않는다", async () => {
    const id = (await start("/goal " + "글".repeat(4_001))).thread.id;
    await rested(id);
    expect(chats.messages(id).at(-1)?.error).toContain("4,000자");
    expect(store.latestForThread(id)).toBeNull();
  });

  test("/goal Codex는 첫 차례에서 멈추지 않고 자동 후속 차례에서 추가 입력과 완료를 받는다", async () => {
    chat.close(); runner.close();
    build({ turnMs: 30_000 }, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    bot = newBot({ name: "코덱스", engine: "codex", level: "full" });
    const objective = "두 단계를 모두 확인";
    const id = (await start("/goal " + objective)).thread.id;
    await until(() => runOf(id).activity?.notes.includes("다음 단계 확인 중"));
    const run = runOf(id);
    expect(run).toMatchObject({ state: "running", limitMs: 0, activity: { goal: { status: "active", objective } } });
    expect(run.activity?.notes).toContain("첫 단계만 마쳤습니다.");
    await chat.send(id, { text: "마지막 확인", attachments: [] });
    await rested(id);
    expect(runOf(id)).toMatchObject({ state: "done", activity: { goal: { status: "complete" } } });
    expect(runOf(id).reply).toContain("목표 확인 완료 · 마지막 확인");
  });

  test("/goal Codex는 중단과 일시정지를 구분하고 지원하지 않는 서버에 프롬프트를 보내지 않는다", async () => {
    chat.close(); runner.close();
    env.FAKE_AGENT_LOG = path.join(f.dir, "goal.log");
    build({}, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    bot = newBot({ name: "코덱스", engine: "codex", level: "full" });
    for (const action of ["clear", "pause"]) {
      const id = (await start("/goal 두 단계 확인")).thread.id;
      await until(() => runOf(id).activity?.notes.includes("다음 단계 확인 중"));
      if (action === "clear") await chat.stop(id);
      else await chat.send(id, { text: "/goal pause", attachments: [] });
      await rested(id);
      expect(runOf(id).activity?.goal?.status).toBe(action === "clear" ? "cleared" : "paused");
    }
    const id = (await start("/goal #unsupported")).thread.id;
    await rested(id);
    expect(runOf(id).state).toBe("failed");
    expect(runOf(id).accepted).toBeFalsy();
    expect(runOf(id).error).toContain("goals feature is disabled");
    const log = readFileSync(env.FAKE_AGENT_LOG, "utf8");
    expect(log.match(/^turn /gm)).toHaveLength(2);
    expect(log).not.toContain("#unsupported");
  }, 45_000);

  test("/goal Antigravity는 ACP 설정에서도 명령이 맨 앞에 오며 중단된 목표는 다음 대화에서 이어지지 않는다", async () => {
    chat.close(); runner.close();
    build({}, { config: { antigravityTransport: "acp" }, resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    bot = newBot({ name: "안티그래비티", engine: "antigravity", level: "full" });
    const id = (await start("처음 말")).thread.id;
    await rested(id);
    await chat.send(id, { text: "/goal 항목 점검 #slow", attachments: [] });
    await chat.settled();
    await until(() => runOf(id).activity?.goal?.status === "active");
    expect(specOf(id).protocol).toBe("antigravity");
    expect(specOf(id).attempts[0]!.args).toContain("--disable-slash-commands=false");
    expect(saidIn(runOf(id))).toMatch(/^\/goal 항목 점검 #slow\n\n[\s\S]*\[현재 실행\]/);
    await chat.stop(id);
    expect(runOf(id).activity?.goal?.status).toBe("stopped");
    await chat.send(id, { text: "이어서 새 질문", attachments: [] });
    await chat.settled(); await rested(id);
    expect(runOf(id).resume).toBe(false);
    expect(specOf(id).protocol).toBe("antigravity-acp");
    expect(runOf(id).activity?.goal).toBeUndefined();
  });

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
    expect(messages[1]!.text).toContain(CHAT_FIRST_NOTE);
    expect(messages[1]!.text).toContain("배포 절차를 정리해 줘");
    expect(messages[1]!.text).toContain(`- 파일: ${attachment}`);
    expect(messages[1]!.activity).toMatchObject({ tools: 1, lastTool: "Read", stats: { turns: 2, costUsd: 0.0012 } });
    expect(messages[1]!.activity!.steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "done", detail: "C:/relay/demo/SOUL.md" }]);

    const home = path.join(botsDirectory, bot.id);
    expect(saidIn(run)).toContain("## 주인이 정한 지침");
    expect(readFileSync(path.join(home, "CLAUDE.md"), "utf8")).not.toContain("@SOUL.md");
    expect(existsSync(path.join(home, "SOUL.md"))).toBe(true);
    expect(existsSync(path.join(home, "memory"))).toBe(true);
    expect(existsSync(path.join(home, "AGENTS.md"))).toBe(false);

    const spec = specOf(id);
    expect(spec.cwd).toBe(home);
    expect(spec.attempts).toHaveLength(1);
    const args = spec.attempts[0]!.args;
    expect(args.slice(0, 9)).toEqual([AGENT, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--session-id", run.sessionId]);
    expect(args[args.indexOf("--name") + 1]).toBe("조수 · 배포 절차를 정리해 줘");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    const settingsFile = args[args.indexOf("--settings") + 1]!;
    expect(settingsFile).toBe(path.join(runner.dir(run), "settings.json"));
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { autoMemoryDirectory: string; permissions: { allow: string[]; deny: string[] } };
    expect(settings.autoMemoryDirectory).toBe(path.join(runner.dir(run), "engine-memory"));
    expect(settings.permissions.allow.some((rule) => rule.startsWith("Read(//") && rule.endsWith("/자료/메모.txt)"))).toBe(true);
    expect(settings.permissions.allow).toContain("Bash(relay *)");
    expect(settings.permissions.deny.join()).not.toContain("Bash(relay");
  }, 30_000);

  test("이어 말하면 같은 세션을 --resume으로 잇고, 세션이 없을 때를 위해 앞선 대화를 실은 새 세션 시도를 함께 준비한다", async () => {
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    const first = runOf(id);
    await chat.send(id, { text: "둘째 말", attachments: [] });
    await chat.settled();
    await rested(id);
    const second = runOf(id);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ sessionId: first.sessionId, resume: true, state: "done" });
    const spec = specOf(id);
    expect(spec.attempts).toHaveLength(2);
    expect(spec.attempts[0]!.args.slice(7, 10)).toEqual(["--resume", first.sessionId, "--allow-account-switch"]);
    expect(spec.attempts[1]!.args.slice(7, 9)).toEqual(["--session-id", spec.attempts[1]!.sessionId]);
    expect(spec.attempts[1]!.sessionId).not.toBe(first.sessionId);
    expect(saidIn(second)).toEndWith("[현재 요청]\n둘째 말");
    expect(saidIn(second)).not.toContain("첫 말");
    const fresh = saidIn(second, "in-2.txt");
    expect(fresh).toContain("이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다");
    expect(fresh).toContain("[사용자]");
    expect(fresh).toContain("[조수]\n받은 말:");
    expect(fresh.endsWith("둘째 말")).toBe(true);
    expect(chats.messages(id).map((message) => message.state)).toEqual(["done", "done", "done", "done"]);
  }, 40_000);

  test("채팅에서 고른 추론 강도가 봇 설정보다 앞서고, 답에 컨텍스트 사용량이 남는다", async () => {
    bot = store.update(bot.id, { effort: "medium" })!;
    const effortIn = (id: string) => { const { args } = specOf(id).attempts[0]!; return args[args.indexOf("--effort") + 1]; };
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    expect(effortIn(id)).toBe("medium");
    expect(chats.messages(id).at(-1)!.activity!.context).toEqual({ used: 75_000, window: 200_000 });

    chat.effort(id, "max");
    await chat.send(id, { text: "둘째 말", attachments: [] });
    await chat.settled();
    // 모델의 한도는 차례가 끝나야 오지만, 앞선 차례가 알려 준 것을 도는 동안에도 쓴다.
    await until(() => runOf(id).activity?.context?.window === 200_000);
    await rested(id);
    expect(effortIn(id)).toBe("max");
    expect(store.bot(bot.id)!.effort).toBe("medium");
  }, 40_000);

  test("채팅에서 고른 모델로 답하고, 봇에 정해 둔 추론 강도는 그 모델에 쓰지 않는다", async () => {
    bot = store.update(bot.id, { model: "opus", effort: "max" })!;
    const argsOf = (id: string) => specOf(id).attempts[0]!.args;
    const after = (args: readonly string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    expect([after(argsOf(id), "--model"), after(argsOf(id), "--effort")]).toEqual(["opus", "max"]);

    const say = async (text: string) => { await chat.send(id, { text, attachments: [] }); await chat.settled(); await rested(id); };
    const session = runOf(id).sessionId;
    chat.model(id, "haiku");
    await say("둘째 말");
    expect([after(argsOf(id), "--model"), after(argsOf(id), "--effort")]).toEqual(["haiku", undefined]);
    expect(chats.messages(id).at(-1)!.activity!.stats!.model).toBe("haiku");
    // 모델을 바꿔도 같은 대화를 잇는다.
    expect(runOf(id).sessionId).toBe(session);

    // 봇과 같은 모델을 고르면 봇의 추론 강도를 그대로 쓰고, 채팅에서 고른 강도는 어느 모델에서나 앞선다.
    chat.model(id, "opus");
    await say("셋째 말");
    expect([after(argsOf(id), "--model"), after(argsOf(id), "--effort")]).toEqual(["opus", "max"]);
    chat.model(id, "sonnet");
    chat.effort(id, "low");
    await say("넷째 말");
    expect([after(argsOf(id), "--model"), after(argsOf(id), "--effort")]).toEqual(["sonnet", "low"]);
    expect(store.bot(bot.id)).toMatchObject({ model: "opus", effort: "max" });
  }, 60_000);

  test("세션을 찾지 못하면 새 세션으로 답하고, 채팅은 그 뒤로 새 세션을 잇는다", async () => {
    const id = (await start("첫 말")).thread.id;
    await rested(id);
    const first = runOf(id);
    env.FAKE_AGENT_SCENARIO = "missing";
    await chat.send(id, { text: "이어서", attachments: [] });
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
    // 답하는 중에는 말을 더할 수 있다. 기다리는 답은 늘 맨 끝이다. 새로 읽기를 허락해야 하는 첨부는 붙일 수 없다.
    const added = await chat.send(id, { text: "끼어들기", attachments: [] });
    expect(added.messages.map((message) => [message.role, message.state])).toEqual([["user", "done"], ["user", "done"], ["assistant", "working"]]);
    await expect(chat.send(id, { text: "", attachments: [{ kind: "file", name: "a", path: "C:/a.txt" }] })).rejects.toThrow("답이 끝난 뒤에");

    const stopped = await chat.stop(id);
    expect(stopped.thread.state).toBe("idle");
    expect(stopped.messages[2]).toMatchObject({ state: "failed", error: "답을 멈췄습니다. 다시 보내면 같은 대화에서 이어집니다." });
    expect(stopped.messages[2]!.activity!.steps!.at(-1)).toMatchObject({ kind: "tool", name: "Read", state: "failed" });
    expect(runOf(id).state).toBe("stopped");
    await until(() => { try { process.kill(pids.child!, 0); return false; } catch { return true; } });

    env.FAKE_AGENT_SCENARIO = "ok";
    chat.retry(id);
    await chat.settled();
    await rested(id);
    expect(runOf(id)).toMatchObject({ resume: true, sessionId: stopped.thread.externalRef!.sessionId as string, state: "done" });
    // 다시 보낼 때는 처음 말과 더한 말을 함께 보낸다.
    expect(saidIn(runOf(id))).toContain("오래 걸리는 일\n\n끼어들기");
    expect(chats.messages(id)[2]).toMatchObject({ state: "done", error: null });
  }, 40_000);

  test("답하는 중에 더한 말을 봇이 받아 답에 반영하고, 답이 끝난 뒤에 보낸 말은 다음 차례가 된다", async () => {
    env.FAKE_AGENT_SCENARIO = "more";
    const id = (await start("첫 말")).thread.id;
    await until(() => runOf(id).activity?.tools === 1);
    expect((await chat.detail(id, true)).messages.at(-1)!.activity).toMatchObject({ open: true });
    await chat.send(id, { text: "둘째 말", attachments: [] });
    await rested(id);
    const messages = chats.messages(id);
    expect(messages.map((message) => message.text)).toEqual(["첫 말", "둘째 말", expect.stringMatching(/^받은 말: [\s\S]*첫 말 \+ 둘째 말$/)]);
    expect(existsSync(controlFile(botsDirectory, runOf(id).id))).toBe(false);
    expect(await adapter.chatSay({ threadId: id, targetName: "조수", externalRef: chats.thread(id)!.externalRef, text: "늦은 말", attachments: [] })).toMatchObject({ ok: false });
  }, 40_000);

  test("스티어링 첨부: 전체 액세스 봇은 다른 채팅 첨부를 대화 기록 파일로 내보내고, Codex는 그림을 localImage로 넘긴다", async () => {
    const source = chats.createThread({ adapterId: "native", targetId: nativeTargetId(bot.id), targetName: "조수", agent: "Claude Code", title: "참고 대화" });
    chats.addMessage(source.id, { role: "user", state: "done", text: "이전 요구사항" });
    chats.addMessage(source.id, { role: "assistant", state: "done", text: "이전 답변" });

    // 작업 수준 봇은 답하는 중 채팅 첨부를 거절한다.
    env.FAKE_AGENT_SCENARIO = "more";
    const restricted = (await start("첫 말")).thread.id;
    await until(() => runOf(restricted).activity?.tools === 1);
    await expect(chat.send(restricted, { text: "참고해 줘", attachments: [{ kind: "chat", id: source.id, name: "참고 대화" }] })).rejects.toThrow("답이 끝난 뒤에");
    await chat.stop(restricted);

    // 전체 액세스 봇은 채팅 첨부를 파일로 내보내어 스티어링 메시지와 봇에 함께 전한다.
    store.update(bot.id, { level: "full" });
    const fullId = (await start("진행해 줘")).thread.id;
    await until(() => runOf(fullId).activity?.tools === 1);
    const steered = await chat.send(fullId, { text: "이 대화 참고", attachments: [{ kind: "chat", id: source.id, name: "참고 대화" }] });
    const transcriptPath = steered.messages[1]!.attachments[0]!.path!;
    expect(transcriptPath).toBeTruthy();
    expect(readFileSync(transcriptPath, "utf8")).toContain("이전 요구사항");
    await rested(fullId);
    expect(chats.messages(fullId).at(-1)!.text).toContain(transcriptPath);

    // Codex 전체 액세스 봇은 스티어링 그림 첨부를 localImage로 함께 전달한다.
    await chat.settled(); chat.close(); runner.close();
    build({}, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    env.FAKE_AGENT_SCENARIO = "ok";
    const codexBot = newBot({ name: "코덱스", engine: "codex", level: "full" });
    const imagePath = path.join(f.dir, "steer.png");
    writeFileSync(imagePath, "png");
    const codexId = (await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(codexBot.id) }, text: "확인 중 #steer", attachments: [] })).thread.id;
    await chat.settled();
    await until(() => runOf(codexId).activity?.tools === 1);
    await chat.send(codexId, { text: "이 그림 확인", attachments: [{ kind: "image", name: "steer.png", path: imagePath }] });
    await rested(codexId);
    expect(chats.messages(codexId).at(-1)!.text).toContain(`[localImage:${imagePath}]`);
  }, 60_000);

  test("화면에서 허락받기: 물으면 채팅에 보이고, 허락한 대로·거절한 대로 돌며, 늘 허락하면 봇 설정에 들어간다", async () => {
    store.update(bot.id, { ask: true });
    env.FAKE_AGENT_SCENARIO = "ask";
    const asked = async (text: string) => {
      const id = (await start(text)).thread.id;
      await until(() => runOf(id).activity?.asks?.length);
      const detail = await chat.detail(id, true);
      return { id, ask: detail.messages.at(-1)!.activity!.asks![0]! };
    };
    const first = await asked("올려 줘");
    expect(first.ask).toMatchObject({ kind: "approval", tool: "Bash", detail: "git push origin main", reason: "원격에 올리기", rule: "Bash(git push *)" });
    // 화면의 물음 ID는 지킴이가 새로 지은 것이다. CLI의 요청 번호(req_1)로는 답하지 못한다.
    expect(first.ask.id).toMatch(/^ask_[0-9a-f]{32}$/);
    await expect(chat.answer(first.id, { ask: "req_1", answer: "allow" })).rejects.toThrow("이미 끝났거나");
    expect((await chat.list()).items.find((item) => item.id === first.id)!.asking).toBe(true);
    await expect(chat.answer(first.id, { ask: "없는 물음", answer: "allow" })).rejects.toThrow("이미 끝났거나");
    const after = await chat.answer(first.id, { ask: first.ask.id, answer: "always" });
    expect(after.messages.at(-1)!.activity?.asks).toBeUndefined();
    await expect(chat.answer(first.id, { ask: first.ask.id, answer: "deny" })).rejects.toThrow("이미 끝났거나");
    await rested(first.id);
    expect(chats.messages(first.id).at(-1)!.activity).toMatchObject({ tools: 2 });
    expect(chats.messages(first.id).at(-1)!.activity!.steps!.at(-1)).toMatchObject({ name: "Bash", state: "done" });
    expect(store.bot(bot.id)!.allowedTools).toEqual(["Bash(git push *)"]);
    expect(specOf(first.id).attempts[0]!.args).toEqual(expect.arrayContaining(["--permission-prompt-tool", "stdio"]));

    const second = await asked("또 올려 줘");
    await chat.answer(second.id, { ask: second.ask.id, answer: "deny" });
    await rested(second.id);
    expect(chats.messages(second.id).at(-1)!.activity!.denials).toEqual([{ tool: "Bash", detail: "git push origin main", rule: "Bash(git push *)" }]);
  }, 60_000);

  test("답이 없으면 거절하고, 서버가 다시 떠도 물음은 남고 답한 물음은 다시 묻지 않는다", async () => {
    store.update(bot.id, { ask: true });
    env.FAKE_AGENT_SCENARIO = "ask";
    // 답할 시간은 차례를 띄울 때 정해져 지킴이가 잰다. 서버가 꺼졌다 다시 떠도 그 시간에 거절로 닫힌다.
    chat.close(); runner.close();
    build({ askMs: 3_000 });
    const id = (await start("올려 줘")).thread.id;
    await until(() => runOf(id).activity?.asks?.length);
    const before = runOf(id).activity!.asks![0]!;
    expect(before.expiresAt! - before.at).toBe(3_000);
    chat.close(); runner.close();
    build();
    runner.start();
    const detail = await chat.detail(id, true);
    expect(detail.messages.at(-1)!.activity!.asks).toEqual([before]);
    await until(() => store.run(runOf(id).id)!.state === "done");
    expect(runOf(id).activity!.denials).toHaveLength(1);
    expect(runOf(id).activity!.asks).toBeUndefined();
  }, 40_000);

  test("Codex·Grok·Antigravity 봇도 답하고 같은 세션을 잇는다. 세션이 없으면 새 세션으로 답한다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({}, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    for (const [engine, said, mark] of [["codex", "코덱스가 받은 말:", "resume"], ["grok", "그록이 받은 말:", "-r"], ["antigravity", "안티그래비티가 받은 말:", "--conversation"]] as const) {
      env.FAKE_AGENT_SCENARIO = "ok";
      const owned = newBot({ name: engine, engine, ask: true });
      const talk = { target: { adapterId: "native", targetId: nativeTargetId(owned.id) }, text: "첫 말", attachments: [] };
      const id = (await chat.start(talk)).thread.id;
      await chat.settled();
      expect((await rested(id)).state).toBe("idle");
      const first = runOf(id);
      const home = path.join(botsDirectory, owned.id);
      expect(chats.messages(id)[1]!.text).toStartWith(said);
      expect(chats.messages(id)[1]!.text).toEndWith("첫 말");
      // 세션 ID를 CLI가 정하는 봇은 그 값을 적어 두었다가 잇는다.
      if (engine !== "grok") expect(first.sessionId).toMatch(/-4000-8000-000000000001$/);
      expect(chats.thread(id)!.externalRef).toEqual({ engine, sessionId: first.sessionId, runId: first.id });
      expect(readFileSync(path.join(home, "AGENTS.md"), "utf8")).toContain("실행 조건을 함께 전달");
      expect(Boolean(specOf(id).control)).toBe(engine !== "grok");

      await chat.send(id, { text: "둘째 말", attachments: [] });
      await chat.settled();
      expect((await rested(id)).state).toBe("idle");
      expect(runOf(id)).toMatchObject({ sessionId: first.sessionId, resume: true, state: "done" });
      if (engine !== "codex") expect(specOf(id).attempts[0]!.args).toEqual(expect.arrayContaining([mark, first.sessionId]));

      env.FAKE_AGENT_SCENARIO = "missing";
      env.FAKE_AGENT_SESSION = "0c0de000-0000-4000-8000-000000000002";
      await chat.send(id, { text: "셋째 말", attachments: [] });
      await chat.settled();
      expect((await rested(id)).state).toBe("idle");
      const answer = chats.messages(id).at(-1)!;
      expect(answer).toMatchObject({ state: "done" });
      expect(answer.text).toContain("이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다");
      expect(answer.text).toEndWith("셋째 말");
      expect(chats.thread(id)!.externalRef!.sessionId).toBe(runOf(id).sessionId);
      if (engine === "codex") expect(runOf(id).sessionId).toBe("0c0de000-0000-4000-8000-000000000002");
      expect(await adapter.chatSay({ threadId: id, targetName: engine, externalRef: chats.thread(id)!.externalRef, text: "더", attachments: [] })).toMatchObject({ ok: false });
    }
    const listed = await new BotRegistry([adapter]).chatBots();
    expect(listed.items.map((item) => item.agent).sort()).toEqual(["Antigravity", "Claude Code", "Codex", "Grok"]);
  }, 120_000);

  test("허락하지 않은 일로 답이 멈추면 무엇이 막혔는지 채팅에 남고, 허락할 규칙을 권한다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({}, { resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }) });
    env.FAKE_AGENT_SCENARIO = "denied";
    for (const engine of ["grok", "antigravity"] as const) {
      const owned = newBot({ name: engine, engine });
      const id = (await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(owned.id) }, text: "상태 봐 줘", attachments: [] })).thread.id;
      await chat.settled();
      const thread = await rested(id);
      expect(thread.state).toBe("failed");
      expect(thread.error).toContain("git status");
      expect(chats.messages(id).at(-1)!.activity!.denials).toEqual([{ tool: "Bash", detail: "git status", rule: expect.stringContaining("git status") }]);
    }
  }, 60_000);

  test("예약과 「허락받기」를 끈 봇은 묻지 않고 거부한다", async () => {
    env.FAKE_AGENT_SCENARIO = "ask";
    const id = (await start("올려 줘")).thread.id;
    await rested(id);
    // 질문을 받으려고 표준 입력으로 묻게 띄우지만, 허락은 화면에 묻지 않고 지킴이가 그 자리에서 거절한다.
    expect(specOf(id).asks).toMatchObject({ permission: false, question: true, fallback: "deny" });
    expect(readFileSync(path.join(runner.dir(runOf(id)), "out.jsonl"), "utf8")).not.toContain("relay.ask.open");
    expect(chats.messages(id).at(-1)!.activity!.denials).toHaveLength(1);
  }, 40_000);

  test("대기 중 바뀐 지침과 기억은 시작 직전에 다시 조립한다", async () => {
    let ready = false;
    runner.close();
    chat.close();
    build({ approve: () => ready ? "go" : "wait" });
    const place = botPlace(botsDirectory, bot);
    const version = saveMemory(place, "화면.md", "사용량 구표식", {}, { by: "owner" }).version;
    const id = (await start("사용량 조사")).thread.id;
    const queued = runOf(id);
    expect(queued.state).toBe("queued");
    expect(saidIn(queued)).toContain("구표식");
    saveMemory(place, "화면.md", "사용량 새표식", { base: version }, { by: "owner" });
    saveSoul(botsDirectory, bot, { fixed: "새 역할" }, { by: "owner" });
    ready = true;
    runner.wake();
    await rested(id);
    const done = runOf(id);
    expect(done.state).toBe("done");
    expect(done.activity?.guide?.bot).toBe(1);
    expect(saidIn(done)).toContain("새 역할");
    expect(saidIn(done)).toContain("새표식");
    expect(saidIn(done)).not.toContain("구표식");
  });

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
    await chat.send(id, { text: "꺼진 뒤", attachments: [] });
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

describe("답마다 바뀐 파일", () => {
  afterAll(cleanUp);
  const record = (run: BotRun, ...rest: string[]) => path.join(turnsDirectory(botsDirectory), run.id, ...rest);
  /** 실행기를 새로 띄운다. 서버가 다시 뜬 것과 같다. */
  const boot = async () => { await chat.settled(); chat.close(); runner.close(); build({ countMs: SLOW, turns: new TurnWatch(SLOW) }); };
  /** 가짜 에이전트(`#edit`)에게 고칠 것을 놓아 준다. 차례를 시작할 때의 모습을 다 남긴 뒤에 고치게 한다. */
  const edit = async (id: string, repo: string, files: Record<string, string | null>) => {
    const order = path.join(repo, ".git/fake-edit.json");
    await until(() => existsSync(record(runOf(id), "turn.json")), SLOW);
    writeFileSync(`${order}.tmp`, JSON.stringify(files)); renameSync(`${order}.tmp`, order);
    await until(() => !existsSync(order), SLOW);
  };
  const changes = (id: string) => chats.messages(id).at(-1)!.activity!.changes;
  /** 바뀐 파일을 세는 데 오래 걸리는 저장소. tell을 부르면 다 센 것이다. countMs는 기다리는 한도다. */
  const slowly = async (countMs: number) => {
    const found = Promise.withResolvers<Awaited<ReturnType<TurnWatcher["finish"]>> & object>();
    await chat.settled(); chat.close(); runner.close(); build({ countMs, turns: { begin() {}, count() {}, again() {}, finish: () => found.promise } }); bot = newBot({ projectPaths: [f.dir] });
    return { tell: () => found.resolve([{ path: f.dir, files: 1, added: 2, deleted: 0 }]), found: [{ path: f.dir, files: 1, added: 2, deleted: 0 }] };
  };
  const states = (id: string) => chats.messages(id).map(({ role, state }) => `${role} ${state}`);

  test("세는 데 오래 걸리면 한도까지만 기다리고 답을 알린다. 늦게 센 것은 쓰지 않는다", async () => {
    const slow = await slowly(200), told: string[] = []; runner.onSettled((run) => told.push(run.state));
    const id = (await start("고쳐 줘")).thread.id; await rested(id);
    expect(states(id)).toEqual(["user done", "assistant done"]); expect(changes(id)).toBeUndefined();
    slow.tell(); await Bun.sleep(50); expect(changes(id)).toBeUndefined(); expect(told).toEqual(["done"]);
  }, SLOW);

  test("세는 동안 목록과 채팅은 기다리지 않고 답한다. 그 사이 보낸 말은 거절하지 않고 새로 묻는다", async () => {
    const slow = await slowly(SLOW), id = (await start("고쳐 줘")).thread.id; await until(() => runOf(id).state === "done");
    expect((await chat.list(true)).items[0]).toMatchObject({ id, state: "working" }); expect((await chat.detail(id, true)).messages.map(({ state }) => state)).toEqual(["done", "working"]);
    const sent = chat.send(id, { text: "이것도 해 줘", attachments: [] }); await Bun.sleep(100); expect(states(id)).toEqual(["user done", "assistant working"]);
    slow.tell(); expect((await sent).messages.map(({ role, state }) => `${role} ${state}`)).toEqual(["user done", "assistant done", "user done", "assistant working"]);
    expect(chats.messages(id)[1]!.activity!.changes).toMatchObject(slow.found);
  }, SLOW);

  test("멈추는 중에 보낸 말은 다 멈춘 뒤에 새로 묻는다", async () => {
    const slow = await slowly(SLOW), id = (await start("#slow 오래 걸리는 일")).thread.id; await until(() => runOf(id).activity?.tools === 1);
    const stopped = chat.stop(id); await until(() => runOf(id).state === "stopped"); const sent = chat.send(id, { text: "그럼 이렇게 해 줘", attachments: [] });
    slow.tell(); expect((await stopped).messages[1]).toMatchObject({ state: "failed", activity: { changes: slow.found } });
    expect((await sent).messages.map(({ role, state }) => `${role} ${state}`)).toEqual(["user done", "assistant failed", "user done", "assistant working"]);
  }, SLOW);

  test("세는 중에 서버를 닫으면 세지 않은 채로 끝을 알린다", async () => {
    await slowly(SLOW); const told: string[] = []; runner.onSettled((run) => told.push(run.state));
    const id = (await start("고쳐 줘")).thread.id; await until(() => runOf(id).state === "done"); await Bun.sleep(100); expect(told).toEqual([]);
    chat.close(); runner.close(); expect(told).toEqual(["done"]);
    // 다시 뜬 서버는 답을 받아 적되 끝난 것을 또 알리지 않는다.
    build(); runner.onSettled((run) => told.push(run.state)); runner.start(); await chat.list(true); expect(states(id)).toEqual(["user done", "assistant done"]); expect(told).toEqual(["done"]);
  }, SLOW);

  test("봇이 고친 파일의 수가 끝난 답과 함께 적힌다. 바뀐 것이 없는 차례에는 없고, 채팅을 지우면 기록도 지운다", async () => {
    const r = await fresh(); await r.commit("처음", { "a.txt": "1\n", "b.txt": "x\n" }); await boot(); bot = newBot({ projectPaths: [r.dir] });
    const id = (await start("#edit 고쳐 줘")).thread.id, first = runOf(id);
    await edit(id, r.dir, { "a.txt": "1\n2\n", "b.txt": null, "새 파일.md": "가\n나\n" }); await rested(id);
    // 다른 기록(걸음과 수치)은 그대로 있다.
    expect(chats.messages(id)[1]).toMatchObject({ state: "done", activity: { tools: 1, stats: { turns: 2 }, changes: [{ run: first.id, path: r.dir, files: 3, added: 3, deleted: 1 }] } });
    await chat.send(id, { text: "그대로 둬", attachments: [] }); await chat.settled(); await rested(id);
    expect(changes(id)).toBeUndefined(); expect(readdirSync(turnsDirectory(botsDirectory))).toEqual([first.id]);
    chat.remove(id); await until(() => !existsSync(record(first)));
  }, SLOW);

  test("멈춘 답에는 그때까지 바뀐 것이, 한도에 걸려 다시 돈 답에는 처음부터 바뀐 것이 남는다. 도는 사이에 서버가 다시 떠도 센다", async () => {
    const r = await fresh(); await r.commit("처음", { "a.txt": "1\n" }); await boot(); bot = newBot({ projectPaths: [r.dir] });
    const id = (await start("#edit #slow")).thread.id;
    await edit(id, r.dir, { "a.txt": "1\n2\n" }); expect((await chat.stop(id)).messages[1]).toMatchObject({ state: "failed", activity: { changes: [{ files: 1, added: 1, deleted: 0 }] } });

    const limited = (await start("#edit #limit")).thread.id, waiting = () => until(() => { const run = runOf(limited); return run.state === "queued" && run.activity?.rateLimit ? run : null; }, SLOW);
    await edit(limited, r.dir, { "b.txt": "1\n" }); await waiting();
    await boot(); runner.start(); expect(runner.resumeRateLimited({ threadId: limited })).toBe(1); await until(() => runOf(limited).state === "running", SLOW);
    await edit(limited, r.dir, { "c.txt": "1\n2\n" }); const run = await waiting();
    expect((await chat.stop(limited)).messages.at(-1)!.activity!.changes).toEqual([{ run: run.id, path: r.dir, files: 2, added: 3, deleted: 0 }]);

    const kept = (await start("#edit 이어서")).thread.id; await until(() => existsSync(record(runOf(kept), "turn.json")), SLOW);
    await boot(); runner.start(); await edit(kept, r.dir, { "a.txt": null }); await until(() => chats.thread(kept)!.state === "idle", SLOW);
    expect(changes(kept)).toMatchObject([{ files: 1, added: 0, deleted: 2 }]);
  }, SLOW);
});

describe("블루프린트 전달", () => {
  let deliveries: BlueprintStore;
  let registry: BotRegistry;
  const blueprint: Blueprint = (() => {
    const graph = createDefaultGraph();
    for (const node of graph.nodes) if (node.type === "prompt") node.data = { ...node.data, text: "배포 절차를 정리한다" };
    return { id: "bp_deploy-1", slug: "deploy-plan", title: "배포 정리", description: "", project: "demo", graph, schemaVersion: 1, createdAt: 1, updatedAt: 2 } as Blueprint;
  })();
  const compiled = compileBlueprint(blueprint, { notes: [], sessions: [] }, { shortId: "bp_deploy" });

  beforeEach(() => {
    deliveries = new BlueprintStore(f.db);
    deliveries.apply({ upserts: [blueprint], deletes: [] });
    registry = new BotRegistry([adapter]);
  });

  /** 화면과 CLI가 하듯 전달 기록을 만들고 봇에게 넘긴다. */
  async function send(id = `dlv_${crypto.randomUUID()}`): Promise<BotDelivery> {
    const target = { adapterId: "native", targetId: nativeTargetId(bot.id), deviceId: "local", label: bot.name };
    deliveries.createDelivery({
      id, blueprintId: blueprint.id, blueprintTitle: blueprint.title, compiledHash: compiled.compiledHash, deliveryStyle: "hybrid", adapterId: "native",
      targetId: target.targetId, targetName: bot.name, deviceId: "local", subject: "배포 정리", extraNote: "짧게", options: {}, state: "requested",
      externalRef: null, summary: null, error: null, replies: [],
    });
    const receipt = await registry.deliver({
      deliveryId: id, blueprintId: blueprint.id, blueprintTitle: blueprint.title, target, subject: "배포 정리", extraNote: "짧게", deliveryStyle: "hybrid", compiled, options: {},
    });
    return deliveries.updateDelivery(id, receipt);
  }
  const check = async (id: string) => {
    const receipt = await registry.checkDelivery(deliveries.getDelivery(id)!);
    return receipt ? deliveries.updateDelivery(id, receipt) : null;
  };
  const threadOf = (delivery: BotDelivery) => delivery.externalRef!.threadId as string;

  test("전달마다 채팅을 하나 만들어 일하고, 회신 없이 끝나면 마지막 답이 회신으로 수신함에 온다", async () => {
    const sent = await send();
    expect(sent).toMatchObject({ state: "working", error: null });
    expect(sent.summary).toContain("채팅 「전달: 배포 정리」에서 진행을 볼 수 있습니다");
    const id = threadOf(sent);
    const thread = chats.thread(id)!;
    expect(thread).toMatchObject({ title: "전달: 배포 정리", targetName: "조수", agent: "Claude Code", state: "working" });
    const run = runOf(id);
    expect(run).toMatchObject({ kind: "delivery", deliveryId: sent.id, resume: false, limitMs: 0 });
    expect(thread.externalRef).toEqual({ engine: "claude", sessionId: run.sessionId, runId: run.id, deliveryId: sent.id });
    expect(await registry.openChat(sent)).toEqual({ ok: true, threadId: id });

    // 봇이 받은 글: 지시문과 추가 지시, Relay로 회신하는 길. Orca 이야기는 나오지 않는다.
    const said = saidIn(run);
    expect(said).toContain("[현재 요청]\n(Relay 블루프린트 전달입니다.");
    expect(said).toContain("배포 절차를 정리한다");
    expect(said).toContain("## 추가 지시\n짧게");
    expect(said).toContain(`relay inbox reply ${sent.id} --stdin`);
    expect(said).not.toContain("orca");
    expect(said).not.toContain(CHAT_FIRST_NOTE);

    // 화면이 묻지 않아도 채팅에 답이 적힌다.
    expect((await rested(id)).state).toBe("idle");
    expect(chats.messages(id).map((message) => [message.role, message.state])).toEqual([["user", "done"], ["assistant", "done"]]);
    const finished = (await check(sent.id))!;
    expect(finished).toMatchObject({ state: "finished", error: null });
    expect(finished.replies).toHaveLength(1);
    expect(finished.replies[0]).toMatchObject({ from: "bot", messageId: `run:${run.id}` });
    expect(deliveries.listInbox({ deliveryId: sent.id }).items).toHaveLength(1);
    // 두 곳에서 거의 함께 물어도 같은 회신을 두 번 적지 않고, 끝난 뒤에는 더 바꾸지 않는다.
    deliveries.updateDelivery(sent.id, { state: "finished", reply: finished.replies[0]! });
    expect(deliveries.getDelivery(sent.id)!.replies).toHaveLength(1);
    expect(deliveries.listInbox({ deliveryId: sent.id }).items).toHaveLength(1);
    expect(await check(sent.id)).toBeNull();
  }, 30_000);

  test("봇이 물어보고 마치면 기다리고, 회신하면 같은 세션에서 이어진다", async () => {
    const sent = await send();
    const id = threadOf(sent);
    // 봇이 일하는 중에 사용자가 회신하면 받지 않고, 전달의 상태도 그대로다.
    await expect(registry.reply(sent, "끼어들기")).rejects.toThrow("봇이 아직 일하는 중입니다");
    deliveries.createInboxMessage({ deliveryId: sent.id, body: "어느 서버에 올릴까요?", state: "waiting" });
    expect(deliveries.getDelivery(sent.id)!.state).toBe("waiting");
    await rested(id);
    expect(await check(sent.id)).toBeNull();
    expect(deliveries.getDelivery(sent.id)!.state).toBe("waiting");

    const first = runOf(id);
    const replied = deliveries.updateDelivery(sent.id, { ...(await registry.reply(deliveries.getDelivery(sent.id)!, "시험 서버에")), reply: { at: 1, from: "user", text: "시험 서버에" } });
    expect(replied.state).toBe("working");
    expect(threadOf(replied)).toBe(id);
    const second = runOf(id);
    expect(second).toMatchObject({ kind: "delivery", deliveryId: sent.id, sessionId: first.sessionId, resume: true });
    expect(saidIn(second)).toContain("시험 서버에\n\n(결과는 `relay inbox reply");
    expect(chats.messages(id).at(-2)).toMatchObject({ role: "user", text: "시험 서버에" });
    // 봇이 직접 회신했으면 마지막 답을 또 적지 않는다.
    deliveries.createInboxMessage({ deliveryId: sent.id, body: "# 다 했습니다", state: "finished" });
    await rested(id);
    expect(await check(sent.id)).toBeNull();
    expect(deliveries.listInbox({ deliveryId: sent.id }).items.map((item) => item.body)).toEqual(["# 다 했습니다", "어느 서버에 올릴까요?"]);
  }, 40_000);

  test("채팅에서 멈추면 취소, 봇이 죽으면 실패로 적고, 채팅에서 다시 보내 끝내면 완료가 된다", async () => {
    env.FAKE_AGENT_SCENARIO = "slow";
    const stopped = await send();
    await until(() => runOf(threadOf(stopped)).activity?.tools === 1);
    await chat.stop(threadOf(stopped));
    expect(await check(stopped.id)).toMatchObject({ state: "cancelled", summary: "채팅에서 멈췄습니다." });

    env.FAKE_AGENT_SCENARIO = "crash";
    const crashed = await send();
    const id = threadOf(crashed);
    await rested(id);
    const failed = (await check(crashed.id))!;
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("boom: agent crashed");
    // 같은 실행을 다시 물어도 그대로다.
    expect(await check(crashed.id)).toBeNull();

    env.FAKE_AGENT_SCENARIO = "ok";
    chat.retry(id);
    await chat.settled();
    const again = runOf(id);
    expect(again).toMatchObject({ kind: "chat", deliveryId: crashed.id, limitMs: 0 });
    // 전달로 시작한 채팅에는 「relay inbox reply로 회신하지 않습니다」는 채팅의 첫 안내를 붙이지 않는다.
    expect(saidIn(again)).not.toContain(CHAT_FIRST_NOTE);
    await rested(id);
    const done = (await check(crashed.id))!;
    expect(done).toMatchObject({ state: "finished", error: null });
    expect(done.externalRef).toMatchObject({ runId: again.id, threadId: id });
  }, 40_000);

  test("꺼 둔 봇·없는 봇에게는 채팅을 만들지 않고 실패로 적으며, 봇이 지워지면 하던 전달도 실패다", async () => {
    store.update(bot.id, { enabled: false });
    expect(await send()).toMatchObject({ state: "failed", error: "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요." });
    expect(chats.threads()).toEqual([]);
    store.update(bot.id, { enabled: true });
    const sent = await send();
    runner.stopBot(bot.id);
    store.remove(bot.id);
    expect(await check(sent.id)).toMatchObject({ state: "failed", error: "이 전달의 실행 기록을 찾을 수 없습니다. 봇이 지워졌을 수 있습니다." });
    await expect(registry.reply(deliveries.getDelivery(sent.id)!, "계속")).rejects.toThrow("이 봇을 찾을 수 없습니다");
    chats.deleteThread(threadOf(sent));
    expect((await registry.openChat(sent)).ok).toBe(false);
  }, 30_000);

  test("CLI처럼 띄우지 않는 실행기는 줄에만 넣고, 서버의 실행기가 이어서 띄운다", async () => {
    const queueing = new BotRunner({ store, botsDirectory, launch: false, env });
    const cli = new NativeBotAdapter({ store, runner: queueing, botsDirectory, chats, resolveCli: () => ({ path: process.execPath, prefix: [AGENT] }), readVersion: async () => "2.1.341",
    });
    runner.close();
    const own = registry;
    registry = new BotRegistry([cli]);
    const sent = await send();
    queueing.close();
    registry = own;
    expect(sent.state).toBe("sent");
    expect(runOf(threadOf(sent)).state).toBe("queued");
    expect(await check(sent.id)).toBeNull();
    runner.start();
    await rested(threadOf(sent));
    expect(await check(sent.id)).toMatchObject({ state: "finished" });
  }, 30_000);
});

describe("bots.native 설정", () => {
  test("아는 키를 받아 정리하고, 모르는 키와 범위를 벗어난 값은 거절한다", () => {
    const dir = temporary();
    try {
      const write = (bots: unknown) => writeFileSync(path.join(dir, "config.json"), JSON.stringify({ bots }));
      write({ native: { enabled: true, claudeCli: " C:/tools/claude.exe ", maxRuns: 3, turnMinutes: 45, deliveryMinutes: 240, idleMinutes: 20, journalDays: 0, acceptRemote: false }, orca: { enabled: false } });
      expect(loadConfig(dir).bots).toEqual({ orca: { enabled: false }, native: { enabled: true, acceptRemote: false, claudeCli: "C:/tools/claude.exe", maxRuns: 3, turnMinutes: 45, deliveryMinutes: 240, idleMinutes: 20, journalDays: 0 } });
      write({ native: { turnMinutes: 0, deliveryMinutes: 0, idleMinutes: 0 } });
      expect(loadConfig(dir).bots).toEqual({ native: { turnMinutes: 0, deliveryMinutes: 0, idleMinutes: 0 } });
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
