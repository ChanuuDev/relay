import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { BotRunner, type BotRunnerOptions, type RunPlan } from "../src/bots/native/runner";
import { beatAge, killTree, readExit, readPids } from "../src/bots/native/shim";
import { NativeBotStore, type BotRun } from "../src/bots/native/store";
import { fixture, root } from "./helpers";

// 진짜 지킴이(`relay bot-run`)가 가짜 에이전트(줄을 천천히 쓰는 스크립트)를 띄운다. 에이전트 CLI만 가짜다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const AGENT = path.join(root, "tests/fixtures/native-bot/fake-agent.ts");
const SESSION = "11111111-1111-4111-8111-111111111111";
const FRESH = "22222222-2222-4222-8222-222222222222";

let f: ReturnType<typeof fixture>;
let store: NativeBotStore;
let botsDirectory: string;
let runners: BotRunner[];
let bot: NativeBot;

const makeRunner = (options: Partial<BotRunnerOptions> = {}) => {
  const runner = new BotRunner({
    store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, ...options,
  });
  runners.push(runner);
  return runner;
};

const newBot = (name = "조수") => store.create({ name, description: "", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true });

const plan = (scenario: string, text = "안녕하세요", extra: string[] = []) => (): RunPlan => ({
  command: process.execPath, cwd: f.dir,
  attempts: [{ args: [AGENT, "--scenario", scenario, "--session-id", SESSION, ...extra], settings: { permissions: { allow: [], deny: [] } }, text, sessionId: SESSION }],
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

const settledRun = (id: string) => until(() => { const run = store.run(id); return run && !store.isLive(run) ? run : null; });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeEach(() => {
  f = fixture();
  store = new NativeBotStore(f.db);
  botsDirectory = path.join(f.dir, "bots");
  runners = [];
  bot = newBot();
});

afterEach(async () => {
  for (const run of store.liveRuns()) {
    const pids = readPids(path.join(botsDirectory, run.botId, "runs", run.id));
    for (const pid of [pids.child, pids.shim, run.pid]) if (pid) killTree(pid);
  }
  for (const runner of runners) runner.close();
  await Bun.sleep(150);
  f.close();
});

describe("실행기", () => {
  test("차례를 띄우고 일지를 이어 읽어 걸음과 답을 남기며, 끝나면 알린다", async () => {
    const runner = makeRunner();
    const settled: BotRun[] = [];
    runner.onSettled((run) => settled.push(run));
    const queued = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("ok", "한글 입력 ✓", ["--delay", "400"]) });
    expect(queued.state).toBe("running");
    expect(queued.pid).toBeGreaterThan(0);

    // 도구가 도는 동안에는 실행 중인 걸음이 DB에 보인다(화면은 DB만 읽는다).
    const working = await until(() => { const run = store.run(queued.id); return run?.activity?.steps?.some((step) => step.kind === "tool") ? run : null; });
    expect(working.state).toBe("running");
    expect(working.activity!.steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "running", detail: "C:/relay/demo/SOUL.md" }]);
    expect(working).toMatchObject({ model: "fake-model", cliVersion: "0.0.0-fake", apiKeySource: "none" });

    const done = await settledRun(queued.id);
    expect(done).toMatchObject({ state: "done", reply: "받은 말: 한글 입력 ✓", error: null, turns: 2, costUsd: 0.0012, sessionId: SESSION, resume: false });
    expect(done.activity!.steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "done", detail: "C:/relay/demo/SOUL.md" }]);
    expect(done.activity!.stats).toMatchObject({ turns: 2, costUsd: 0.0012 });
    expect(done.rate).toMatchObject({ status: "allowed", fiveHour: { utilization: 0.1 } });
    expect(done.endedAt).toBeGreaterThanOrEqual(done.startedAt!);
    await until(() => settled.length === 1);
    expect(settled[0]!.id).toBe(queued.id);

    const dir = runner.dir(done);
    expect(readFileSync(path.join(dir, "in.txt"), "utf8")).toBe("한글 입력 ✓");
    expect(JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8"))).toEqual({ permissions: { allow: [], deny: [] } });
    expect(readExit(dir)).toMatchObject({ reason: "exit", code: 0 });
  }, 30_000);

  test("따로 정하지 않으면 기본으로 5명의 봇이 동시에 돌고, 6번째부터 줄을 선다", async () => {
    const runner = makeRunner();
    const bots = [bot, newBot("둘째 봇"), newBot("셋째 봇"), newBot("넷째 봇"), newBot("다섯째 봇"), newBot("여섯째 봇")];
    const runs = bots.map((target, index) => runner.enqueue({
      bot: target, threadId: `cht_batch_${index}`, sessionId: SESSION, resume: false,
      plan: plan("ok", `${index + 1}`, index < 5 ? ["--delay", "500"] : []),
    }));
    expect(runs.map((run) => run.state)).toEqual(["running", "running", "running", "running", "running", "queued"]);
    expect(runner.waitingFor(store.run(runs[5]!.id)!)).toBe("한 번에 도는 봇 수(5)가 차서 기다립니다.");
    const results = await Promise.all(runs.map((run) => settledRun(run.id)));
    expect(results.map((run) => run.state)).toEqual(["done", "done", "done", "done", "done", "done"]);
  }, 40_000);

  test("같은 봇도 다른 채팅방에서는 동시에 돌고, 같은 채팅방의 다음 차례나 자리가 찬 차례만 줄을 선다", async () => {
    const runner = makeRunner({ maxRuns: 2 });
    const other = newBot("다른 봇");
    const first = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("ok", "하나", ["--delay", "500"]) });
    const sameThread = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("ok", "같은방") });
    const otherThread = runner.enqueue({ bot, threadId: "cht_2", sessionId: SESSION, resume: false, plan: plan("ok", "다른방", ["--delay", "500"]) });
    const waiting = runner.enqueue({ bot: other, threadId: "cht_3", sessionId: SESSION, resume: false, plan: plan("ok", "셋") });
    expect([first.state, sameThread.state, otherThread.state, waiting.state]).toEqual(["running", "queued", "running", "queued"]);
    expect(runner.waitingFor(store.run(sameThread.id)!)).toBe("이 채팅의 앞선 답이 끝나면 시작합니다.");
    expect(runner.waitingFor(store.run(waiting.id)!)).toBe("한 번에 도는 봇 수(2)가 차서 기다립니다.");
    const results = await Promise.all([first, sameThread, otherThread, waiting].map((run) => settledRun(run.id)));
    expect(results.map((run) => run.state)).toEqual(["done", "done", "done", "done"]);
    expect(results.map((run) => run.reply)).toEqual(["받은 말: 하나", "받은 말: 같은방", "받은 말: 다른방", "받은 말: 셋"]);
    // 같은 채팅방의 둘째 차례는 첫째가 끝난 뒤에 시작했다.
    expect(results[1]!.startedAt!).toBeGreaterThanOrEqual(results[0]!.endedAt!);
  }, 40_000);

  test("같은 프로젝트 폴더를 쓰는 봇이나 같은 봇의 다른 채팅방도 병목 없이 함께 돈다", async () => {
    const runner = makeRunner({ maxRuns: 4 });
    const make = (name: string, level: NativeBot["level"], folder: string) => store.create({ name, description: "", engine: "claude", model: null, effort: null, level, projectPaths: [path.join(f.dir, folder)], allowedTools: [], mcp: "", ask: false, enabled: true });
    const writer = make("고치는 봇", "work", "repo");
    const inside = make("안쪽 봇", "full", "repo/packages/core");
    const reader = make("읽는 봇", "read", "repo");
    const run = (target: NativeBot, thread: string) => runner.enqueue({ bot: target, threadId: thread, sessionId: SESSION, resume: false, plan: plan("ok", target.name, ["--delay", "500"]) });
    const [a, b, c, d] = [run(writer, "cht_1"), run(inside, "cht_2"), run(reader, "cht_3"), run(writer, "cht_4")];
    expect([a, b, c, d].map((item) => item!.state)).toEqual(["running", "running", "running", "running"]);
    expect(runner.waitingFor(store.run(b!.id)!)).toBeNull();
    expect(runner.waitingFor(store.run(d!.id)!)).toBeNull();
    const results = await Promise.all([a, b, c, d].map((item) => settledRun(item!.id)));
    expect(results.map((item) => item.state)).toEqual(["done", "done", "done", "done"]);
  }, 40_000);

  test("멈추면 지킴이와 에이전트가 함께 끝나고, 그때까지의 걸음이 남는다. 줄 선 차례는 띄우지 않고 지운다", async () => {
    const runner = makeRunner({ maxRuns: 1 });
    const running = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("slow") });
    const queued = runner.enqueue({ bot, threadId: "cht_2", sessionId: SESSION, resume: false, plan: plan("ok") });
    await until(() => store.run(running.id)?.activity?.tools === 1);
    const pids = await until(() => { const found = readPids(runner.dir(running)); return found.child ? found : null; });

    expect(runner.stop(queued.id)).toBe(true);
    expect(store.run(queued.id)).toMatchObject({ state: "stopped", startedAt: null });
    expect(existsSync(path.join(runner.dir(queued), "out.jsonl"))).toBe(false);

    expect(runner.stop(running.id)).toBe(true);
    const stopped = store.run(running.id)!;
    expect(stopped).toMatchObject({ state: "stopped", reply: null, error: null });
    expect(stopped.activity!.steps!.at(-1)).toMatchObject({ kind: "tool", name: "Read", state: "failed" });
    await until(() => !alive(pids.child!) && !alive(pids.shim!));
    expect(runner.stop(running.id)).toBe(false);
  }, 30_000);

  test("기본은 총 실행 시간 제한이 없고, 무응답이 이어질 때만 지킴이가 끝낸다. 출력이 이어지면 무응답 제한보다 오래 돌아도 완료한다", async () => {
    const runner = makeRunner();
    const quiet = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, idleLimitMs: 1_000, plan: plan("slow") });
    expect(quiet.limitMs).toBe(0);
    const failed = await settledRun(quiet.id);
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("응답이 없는 상태");
    expect(readExit(runner.dir(quiet))).toMatchObject({ reason: "idle_timeout" });
    const pids = readPids(runner.dir(quiet));
    await until(() => !alive(pids.child!));

    const active = runner.enqueue({ bot, threadId: "cht_2", sessionId: SESSION, resume: false, idleLimitMs: 1_000, plan: plan("pulse", "길지만 계속 일함", ["--delay", "250"]) });
    expect(active.limitMs).toBe(0);
    const done = await settledRun(active.id);
    expect(done).toMatchObject({ state: "done", reply: "받은 말: 길지만 계속 일함", error: null });
    expect(readExit(runner.dir(active))).toMatchObject({ reason: "exit", code: 0 });
  }, 30_000);

  test("명시적으로 총 시간 제한을 둔 경우 넘으면 지킴이가 끝내고 실패로 적는다", async () => {
    const runner = makeRunner();
    const run = runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, limitMs: 1_200, idleLimitMs: 0, plan: plan("slow") });
    const failed = await settledRun(run.id);
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("시간 제한");
    expect(readExit(runner.dir(run))).toMatchObject({ reason: "timeout" });
    const pids = readPids(runner.dir(run));
    await until(() => !alive(pids.child!));
  }, 30_000);

  test("이어 가려던 세션이 없으면 새 세션으로 한 번 더 돌고, 채팅이 이어 갈 세션을 바꾼다", async () => {
    const runner = makeRunner();
    const run = runner.enqueue({
      bot, threadId: "cht_1", sessionId: SESSION, resume: true,
      plan: () => ({
        command: process.execPath, cwd: f.dir,
        attempts: [
          { args: [AGENT, "--scenario", "missing", "--resume", SESSION], settings: {}, text: "이어서", sessionId: SESSION },
          { args: [AGENT, "--scenario", "missing", "--session-id", FRESH], settings: { fresh: true }, text: "앞의 대화 요약 + 이어서", sessionId: FRESH },
        ],
      }),
    });
    const done = await settledRun(run.id);
    expect(done).toMatchObject({ state: "done", reply: "받은 말: 앞의 대화 요약 + 이어서", sessionId: FRESH, resume: false, error: null });
    expect(done.activity!.errors).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(runner.dir(run), "settings-2.json"), "utf8"))).toEqual({ fresh: true });
  }, 30_000);

  test("답 없이 끝난 에이전트는 표준 오류의 마지막 줄과 함께 실패로 적는다", async () => {
    const runner = makeRunner();
    const crashed = await settledRun(runner.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("crash") }).id);
    expect(crashed).toMatchObject({ state: "failed", reply: null });
    expect(crashed.error).toContain("boom: agent crashed");
    expect(crashed.activity!.steps!.at(-1)).toMatchObject({ kind: "tool", state: "failed" });
    const silent = await settledRun(runner.enqueue({ bot, threadId: "cht_2", sessionId: SESSION, resume: false, plan: plan("silent") }).id);
    expect(silent.error).toContain("fatal: could not start");
    const missing = await settledRun(runner.enqueue({
      bot, threadId: "cht_3", sessionId: SESSION, resume: false,
      plan: () => ({ command: path.join(f.dir, "no-such-agent.exe"), cwd: f.dir, attempts: [{ args: [], settings: {}, text: "x", sessionId: SESSION }] }),
    }).id);
    expect(missing.state).toBe("failed");
    expect(missing.error).toContain("에이전트 CLI를 실행하지 못했습니다");
  }, 40_000);

  test("서버가 다시 떠도 도는 차례는 끊기지 않는다: 새 실행기가 일지를 처음부터 읽어 붙는다", async () => {
    const before = makeRunner();
    const run = before.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("ok", "다시 붙기", ["--delay", "1200"]) });
    await until(() => store.run(run.id)?.activity?.tools === 1);
    before.close();
    expect(store.run(run.id)!.state).toBe("running");

    const after = makeRunner();
    const settled: BotRun[] = [];
    after.onSettled((item) => settled.push(item));
    after.start();
    const done = await settledRun(run.id);
    expect(done).toMatchObject({ state: "done", reply: "받은 말: 다시 붙기" });
    expect(done.activity!.steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Read", state: "done", detail: "C:/relay/demo/SOUL.md" }]);
    await until(() => settled.length === 1);
  }, 30_000);

  test("서버가 꺼진 사이에 끝난 차례는 다시 뜰 때 결과를 주워 담고, 줄 서 있던 차례는 이어서 돈다", async () => {
    const before = makeRunner({ maxRuns: 1 });
    const first = before.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("ok", "꺼진 사이") });
    const second = before.enqueue({ bot, threadId: "cht_2", sessionId: SESSION, resume: false, plan: plan("ok", "줄 서 있던 말") });
    before.close();
    await until(() => readExit(before.dir(first)));
    expect(store.run(first.id)!.state).toBe("running");
    expect(store.run(second.id)!.state).toBe("queued");

    makeRunner({ maxRuns: 1 }).start();
    expect(await settledRun(first.id)).toMatchObject({ state: "done", reply: "받은 말: 꺼진 사이" });
    expect(await settledRun(second.id)).toMatchObject({ state: "done", reply: "받은 말: 줄 서 있던 말" });
  }, 40_000);

  test("지킴이까지 죽은 차례는 끊긴 것으로 적고 다시 보내라고 알린다", async () => {
    const before = makeRunner();
    const run = before.enqueue({ bot, threadId: "cht_1", sessionId: SESSION, resume: false, plan: plan("slow") });
    await until(() => store.run(run.id)?.activity?.tools === 1);
    const pids = await until(() => { const found = readPids(before.dir(run)); return found.child ? found : null; });
    before.close();
    killTree(pids.shim!);
    killTree(pids.child!);
    await until(() => !alive(pids.child!) && !alive(pids.shim!));

    makeRunner({ staleMs: 400, graceMs: 200 }).start();
    const interrupted = await settledRun(run.id);
    expect(interrupted.state).toBe("interrupted");
    expect(interrupted.error).toContain("답이 끊겼습니다");
    expect(interrupted.activity!.steps!.at(-1)).toMatchObject({ kind: "tool", state: "failed" });
    expect(beatAge(before.dir(run))).toBeGreaterThan(400);
  }, 30_000);

  test("오래된 일지는 지우고, 최근 것과 도는 차례의 것은 남긴다. 채팅을 지우면 그 일지도 지운다", async () => {
    const runner = makeRunner({ journalDays: 7 });
    const old = await settledRun(runner.enqueue({ bot, threadId: "cht_old", sessionId: SESSION, resume: false, plan: plan("ok") }).id);
    const recent = await settledRun(runner.enqueue({ bot, threadId: "cht_new", sessionId: SESSION, resume: false, plan: plan("ok") }).id);
    const past = new Date(Date.now() - 8 * 86_400_000);
    utimesSync(runner.dir(old), past, past);
    utimesSync(path.join(runner.dir(old), "exit.json"), past, past);
    // 실행 폴더 꼴이 아닌 것은 건드리지 않는다.
    const stray = path.join(botsDirectory, bot.id, "runs", "notes");
    mkdirSync(stray, { recursive: true });
    writeFileSync(path.join(stray, "keep.txt"), "keep");
    utimesSync(stray, past, past);

    expect(runner.cleanJournals()).toBe(1);
    expect(existsSync(runner.dir(old))).toBe(false);
    expect(existsSync(runner.dir(recent))).toBe(true);
    expect(existsSync(path.join(stray, "keep.txt"))).toBe(true);
    expect(store.run(old.id)).toMatchObject({ state: "done", reply: "받은 말: 안녕하세요" });

    runner.removeThread("cht_new");
    expect(existsSync(runner.dir(recent))).toBe(false);
    expect(store.run(recent.id)!.state).toBe("done");
  }, 30_000);
});
