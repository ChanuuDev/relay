import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import path from "node:path";
import {
  botScheduleRuleLabel, botScheduleTimeLabel, nextBotScheduleTime, parseBotScheduleInput, parseBotScheduleRule,
  type BotScheduleInput, type BotScheduleListResponse, type BotScheduleResponse, type BotScheduleRule, type NativeBot,
} from "@relay/core";
import { NativeBotAdapter, nativeTargetId } from "../src/bots/native.adapter";
import { AccountManager } from "../src/bots/native/accounts";
import { Connectors } from "../src/bots/native/connectors";
import { createNativeBots } from "../src/bots/native/index";
import { BotRunner } from "../src/bots/native/runner";
import { BotScheduler } from "../src/bots/native/scheduler";
import { killTree, readPids } from "../src/bots/native/shim";
import { NativeBotStore } from "../src/bots/native/store";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { loadConfig } from "../src/config";
import { DB_VERSION, openDatabase } from "../src/db/database";
import v17Schema from "../src/db/migrations/017_init.sql" with { type: "text" };
import { handler } from "../src/web/server";
import { cleanup, fixture, root, temporary } from "./helpers";

const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const AGENT = path.join(root, "tests/fixtures/native-bot/fake-agent.ts");
const at = (year: number, month: number, day: number, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();

describe("예약 시각", () => {
  test("정한 시각: 오늘 아직 안 지났으면 오늘, 지났으면 다음 날이나 다음 요일", () => {
    const daily: BotScheduleRule = { kind: "daily", time: "09:00", days: [] };
    // 2026-12-11은 금요일이다.
    expect(nextBotScheduleTime(daily, at(2026, 12, 11, 8, 59))).toBe(at(2026, 12, 11, 9));
    expect(nextBotScheduleTime(daily, at(2026, 12, 11, 9))).toBe(at(2026, 12, 12, 9));
    const weekdays: BotScheduleRule = { kind: "daily", time: "09:30", days: [1, 2, 3, 4, 5] };
    expect(nextBotScheduleTime(weekdays, at(2026, 12, 11, 10))).toBe(at(2026, 12, 14, 9, 30));
    // 같은 요일 하나뿐이면 다음 주다. 해가 넘어가도 이어진다.
    expect(nextBotScheduleTime({ kind: "daily", time: "00:00", days: [5] }, at(2026, 12, 25, 12))).toBe(at(2027, 1, 1));
  });

  test("몇 분마다: 늦게 돌아도 시각이 밀리지 않고, 오래 꺼져 있었어도 다음 시각은 하나다", () => {
    const rule: BotScheduleRule = { kind: "every", minutes: 30 };
    const first = at(2026, 12, 11, 9);
    expect(nextBotScheduleTime(rule, first)).toBe(at(2026, 12, 11, 9, 30));
    expect(nextBotScheduleTime(rule, first + 14_000, first)).toBe(at(2026, 12, 11, 9, 30));
    expect(nextBotScheduleTime(rule, at(2026, 12, 13, 11, 10), first)).toBe(at(2026, 12, 13, 11, 30));
  });

  test("한 번: 지난 시각이면 더 돌지 않는다", () => {
    expect(nextBotScheduleTime({ kind: "once", at: 2_000 }, 1_000)).toBe(2_000);
    expect(nextBotScheduleTime({ kind: "once", at: 2_000 }, 2_000)).toBeNull();
  });

  test("한 줄 이름", () => {
    const now = at(2026, 12, 11, 8);
    expect(botScheduleRuleLabel({ kind: "daily", time: "09:00", days: [] }, now)).toBe("매일 오전 9:00");
    expect(botScheduleRuleLabel({ kind: "daily", time: "12:05", days: [1, 2, 3, 4, 5] }, now)).toBe("평일 오후 12:05");
    expect(botScheduleRuleLabel({ kind: "daily", time: "00:30", days: [0, 6] }, now)).toBe("주말 오전 12:30");
    expect(botScheduleRuleLabel({ kind: "daily", time: "18:00", days: [0, 1, 3] }, now)).toBe("매주 월·수·일 오후 6:00");
    expect(botScheduleRuleLabel({ kind: "every", minutes: 45 }, now)).toBe("45분마다");
    expect(botScheduleRuleLabel({ kind: "every", minutes: 120 }, now)).toBe("2시간마다");
    expect(botScheduleRuleLabel({ kind: "every", minutes: 2_880 }, now)).toBe("2일마다");
    expect(botScheduleRuleLabel({ kind: "once", at: at(2026, 12, 24, 9) }, now)).toBe("12월 24일 (목) 오전 9:00에 한 번");
    expect(botScheduleTimeLabel(at(2026, 12, 12, 9), now)).toBe("내일 오전 9:00");
    expect(botScheduleTimeLabel(at(2027, 1, 2, 9), now)).toBe("2027년 1월 2일 (토) 오전 9:00");
  });

  test("검사: 이름을 비우면 시킬 말의 첫 줄이고, 틀린 때와 모르는 항목은 거절한다", () => {
    expect(parseBotScheduleInput({ text: "\n  밤새 온 것을 살펴 줘  \n- 메모\n", rule: { kind: "daily", time: "09:00", days: [5, 1, 1] } }))
      .toEqual({ title: "밤새 온 것을 살펴 줘", text: "밤새 온 것을 살펴 줘  \n- 메모", rule: { kind: "daily", time: "09:00", days: [1, 5] }, keep: false, enabled: true });
    expect(parseBotScheduleInput({ enabled: false }, true)).toEqual({ enabled: false });
    for (const rule of [null, { kind: "daily", time: "9:00" }, { kind: "daily", time: "24:00" }, { kind: "daily", time: "09:00", days: [7] }, { kind: "every", minutes: 4 },
      { kind: "every", minutes: 5.5 }, { kind: "once", at: "내일" }, { kind: "cron" }, { kind: "every", minutes: 10, extra: 1 }]) {
      expect(() => parseBotScheduleRule(rule)).toThrow();
    }
    expect(() => parseBotScheduleInput({ text: "  ", rule: { kind: "every", minutes: 10 } })).toThrow();
    expect(() => parseBotScheduleInput({ text: "일", rule: { kind: "every", minutes: 10 }, botId: "bot_1" })).toThrow();
  });
});

describe("예약 실행", () => {
  let f: ReturnType<typeof fixture>;
  let store: NativeBotStore;
  let runner: BotRunner;
  let adapter: NativeBotAdapter;
  let scheduler: BotScheduler;
  let chats: ChatStore;
  let chat: ChatService;
  let bot: NativeBot;
  let clock: number;
  let env: Record<string, string | undefined>;

  beforeEach(() => {
    f = fixture();
    clock = at(2026, 12, 11, 8);
    store = new NativeBotStore(f.db, () => clock);
    chats = new ChatStore(f.db);
    env = { ...process.env, FAKE_AGENT_SCENARIO: "ok" };
    runner = new BotRunner({ store, botsDirectory: path.join(f.dir, "bots"), dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, env });
    adapter = new NativeBotAdapter({
      store, runner, botsDirectory: path.join(f.dir, "bots"), chats, resolveCli: () => ({ path: process.execPath, prefix: [AGENT] }), readVersion: async () => "2.1.341",
    });
    scheduler = new BotScheduler({ store, adapter, now: () => clock });
    chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
    bot = store.create({ name: "조수", description: "", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true });
  });
  afterEach(async () => {
    for (const run of store.liveRuns()) {
      const pids = readPids(path.join(f.dir, "bots", run.botId, "runs", run.id));
      for (const pid of [pids.child, pids.shim, run.pid]) if (pid) killTree(pid);
    }
    await chat.settled();
    chat.close(); scheduler.stop(); runner.close();
    await Bun.sleep(150);
    f.close();
  });

  const schedule = (extra: Partial<BotScheduleInput> = {}) => store.createSchedule(bot.id, { title: "아침 정리", text: "밤새 온 것을 살펴 줘", rule: { kind: "daily", time: "09:00", days: [] }, keep: false, enabled: true, ...extra });
  async function rested(threadId: string) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const thread = chats.thread(threadId)!;
      if (thread.state !== "working") return thread;
      if (Date.now() > deadline) throw new Error("답이 끝나지 않았습니다.");
      await Bun.sleep(30);
    }
  }

  test("때가 되면 「예약: 이름」 채팅에 말과 답이 남고, 다음 시각으로 넘어간다. 같은 채팅에서 매번 새 세션으로 돈다", async () => {
    const made = schedule();
    expect(made.nextAt).toBe(at(2026, 12, 11, 9));
    scheduler.tick();
    expect(chats.threads()).toEqual([]);

    clock = at(2026, 12, 11, 9, 0) + 7_000;
    scheduler.tick();
    scheduler.tick();
    expect(chats.threads()).toHaveLength(1);
    const thread = chats.threads()[0]!;
    expect(thread).toMatchObject({ title: "예약: 아침 정리", targetId: nativeTargetId(bot.id), adapterId: "native", state: "working" });
    expect(store.schedule(made.id)).toMatchObject({ threadId: thread.id, nextAt: at(2026, 12, 12, 9), lastAt: clock, lastError: null });
    expect(adapter.scheduleView(store.schedule(made.id)!).running).toBe(true);

    expect((await rested(thread.id)).state).toBe("idle");
    const messages = chats.messages(thread.id);
    expect(messages.map((item) => [item.role, item.state])).toEqual([["user", "done"], ["assistant", "done"]]);
    expect(messages[0]!.text).toBe("밤새 온 것을 살펴 줘");
    expect(messages[1]!.text).toContain("Relay 예약 실행입니다");
    expect(messages[1]!.text).toContain("밤새 온 것을 살펴 줘");
    const first = store.latestForThread(thread.id)!;
    expect(first).toMatchObject({ kind: "schedule", state: "done", resume: false });

    clock = at(2026, 12, 12, 9);
    scheduler.tick();
    await rested(thread.id);
    expect(chats.threads()).toHaveLength(1);
    expect(chats.messages(thread.id)).toHaveLength(4);
    const second = store.latestForThread(thread.id)!;
    expect(second.resume).toBe(false);
    expect(second.sessionId).not.toBe(first.sessionId);
  });

  test("이어 가기를 켜면 앞선 세션을 잇고, 채팅을 지웠으면 새 채팅에서 시작한다", async () => {
    const made = schedule({ keep: true });
    const first = scheduler.run(made) as { threadId: string };
    await rested(first.threadId);
    const session = store.latestForThread(first.threadId)!.sessionId;
    expect(scheduler.run(store.schedule(made.id)!)).toMatchObject({ threadId: first.threadId });
    await rested(first.threadId);
    expect(store.latestForThread(first.threadId)).toMatchObject({ resume: true, sessionId: session });

    chat.remove(first.threadId);
    expect(adapter.scheduleView(store.schedule(made.id)!).threadId).toBeNull();
    const second = scheduler.run(store.schedule(made.id)!) as { threadId: string };
    expect(second.threadId).not.toBe(first.threadId);
    expect(store.latestForThread(second.threadId)!.resume).toBe(false);
    await rested(second.threadId);
  });

  test("이벤트 예약의 회차는 요청 번호로 한 번만 시작하고, 일어난 일을 함께 건넨다. 대화방이 없는 저장소에서는 주제 규칙을 거절한다", async () => {
    const made = schedule({ rule: { kind: "event", on: { type: "task", statuses: ["review"], project: null } } });
    expect(made.nextAt).toBeNull();
    const occasion = { requestId: `sch_${"ab".repeat(16)}`, text: "이어서 해 줘\n\n[일어난 일]\n- Task 「하나」" };
    const first = await adapter.runSchedule(made, clock, occasion);
    expect(first).toMatchObject({ runId: `run_${"ab".repeat(16)}` });
    expect(await adapter.runSchedule(made, clock, occasion)).toEqual(first);
    const { threadId } = first as { threadId: string };
    expect(await adapter.runSchedule(store.schedule(made.id)!, clock, occasion)).toEqual(first);
    await rested(threadId);
    expect(await adapter.runSchedule(store.schedule(made.id)!, clock, occasion)).toEqual(first);
    expect(chats.messages(threadId).map((item) => item.role)).toEqual(["user", "assistant"]);
    expect(chats.messages(threadId)[1]!.text).toContain("Task 「하나」");
    expect(() => schedule({ rule: { kind: "event", on: { type: "agenda", states: ["done"], room: null } } })).toThrow();
  });

  test("꺼져 있던 동안 여러 번 지났어도 한 번만 돌고, 앞선 답이 끝나지 않았으면 기다린다", async () => {
    env.FAKE_AGENT_DELAY = "400";
    const made = schedule({ rule: { kind: "every", minutes: 30 } });
    clock = at(2026, 12, 13, 8, 10);
    scheduler.start();
    const threadId = store.schedule(made.id)!.threadId!;
    expect(store.schedule(made.id)!.nextAt).toBe(at(2026, 12, 13, 8, 30));
    clock = at(2026, 12, 13, 8, 31);
    scheduler.tick();
    // 아직 답하는 중이라 때를 넘기지 않고 기다린다.
    expect(store.schedule(made.id)!.nextAt).toBe(at(2026, 12, 13, 8, 30));
    expect(chats.messages(threadId)).toHaveLength(2);
    await rested(threadId);
    scheduler.tick();
    expect(chats.messages(threadId)).toHaveLength(4);
    expect(store.schedule(made.id)!.nextAt).toBe(at(2026, 12, 13, 9));
    await rested(threadId);
  });

  test("한 번짜리는 돌고 나서 꺼진다. 꺼 둔 봇이면 까닭을 남긴다", async () => {
    const once = schedule({ rule: { kind: "once", at: at(2026, 12, 11, 10) } });
    clock = at(2026, 12, 11, 10);
    scheduler.tick();
    expect(store.schedule(once.id)).toMatchObject({ enabled: false, nextAt: null, lastAt: clock });
    await rested(store.schedule(once.id)!.threadId!);

    const daily = schedule();
    store.update(bot.id, { enabled: false });
    clock = at(2026, 12, 12, 9);
    scheduler.tick();
    expect(store.schedule(daily.id)).toMatchObject({ threadId: null, nextAt: at(2026, 12, 13, 9) });
    expect(store.schedule(daily.id)!.lastError).toContain("꺼 둔 봇");
  });

  test("제때 돈 회차는 원래 예정 시각을 함께 넘기고, 시작하지 못하면 그 회차로 알린다. 직접 돌린 것은 회차가 아니다", async () => {
    const seen: (number | null)[] = [], failed: { id: string; plannedAt: number; error: string }[] = [];
    let broken = false;
    const watched = new BotScheduler({
      store, now: () => clock,
      adapter: { scheduleRunning: () => false, runSchedule: (_schedule: unknown, plannedAt: number | null = null) => { seen.push(plannedAt); return broken ? { error: "실행기를 찾지 못했습니다." } : { threadId: "thr_x" }; } } as never,
      failed: (item, plannedAt, error) => failed.push({ id: item.id, plannedAt, error }),
    });
    const daily = schedule();
    // 15초마다 보므로 조금 늦게 돌아도 회차는 원래 시각이다.
    clock = at(2026, 12, 11, 9) + 20_000;
    watched.tick();
    await Bun.sleep(0);
    expect(seen).toEqual([at(2026, 12, 11, 9)]);
    expect(failed).toEqual([]);
    broken = true;
    clock = at(2026, 12, 12, 9);
    watched.tick();
    await Bun.sleep(0);
    expect(failed).toEqual([{ id: daily.id, plannedAt: at(2026, 12, 12, 9), error: "실행기를 찾지 못했습니다." }]);
    await watched.run(store.schedule(daily.id)!);
    expect(seen.at(-1)).toBeNull();
    expect(failed).toHaveLength(1);
    watched.stop();
  });

  test("고치면 다음 시각을 새로 세고, 다른 쪽이 먼저 잡은 예약은 돌지 않으며, 봇을 지우면 예약도 지워진다", () => {
    const made = schedule();
    expect(store.updateSchedule(made.id, { rule: { kind: "every", minutes: 10 } })!.nextAt).toBe(clock + 600_000);
    expect(store.updateSchedule(made.id, { enabled: false })!.nextAt).toBeNull();
    expect(store.updateSchedule(made.id, { title: "", text: "새로 시킬 말" })).toMatchObject({ title: "새로 시킬 말", nextAt: null });
    const on = store.updateSchedule(made.id, { enabled: true })!;
    expect(on.nextAt).toBe(clock + 600_000);
    expect(() => store.updateSchedule(made.id, { rule: { kind: "once", at: clock - 1 } })).toThrow("지난 시각");

    clock += 600_000;
    expect(store.claimSchedule(on, clock)).toBe(true);
    expect(store.claimSchedule(on, clock)).toBe(false);
    expect(store.dueSchedules(clock)).toEqual([]);
    expect(store.remove(bot.id)).toBe(true);
    expect(store.schedules()).toEqual([]);
  });

  test("API: 만들고 고치고 지금 돌리고 지운다. 다른 봇의 예약은 건드리지 못한다", async () => {
    const accounts = new AccountManager({ dataDirectory: f.dir, userHome: path.join(f.dir, "home"), readAntigravityStatus: () => ({ signedIn: false }) });
    const handle = handler(f.service, f.config, { nativeBots: { store, runner, adapter, scheduler, accounts, botsDirectory: path.join(f.dir, "bots"), dataDirectory: f.dir, connectors: new Connectors(f.dir) } });
    const origin = `http://127.0.0.1:${f.config.webPort}`;
    const call = async (method: string, pathname: string, body?: unknown) => await handle(new Request(`${origin}/api/v1/bots/native/${pathname}`, {
      method, headers: { Host: origin.slice(7), Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined,
    }));
    const base = `${bot.id}/schedules`;
    expect(await (await call("GET", base)).json()).toEqual({ schemaVersion: 1, items: [] });
    const created = await call("POST", base, { text: "살펴 줘", rule: { kind: "every", minutes: 60 } });
    expect(created.status).toBe(201);
    const { schedule: made } = await created.json() as BotScheduleResponse;
    expect(made).toMatchObject({ title: "살펴 줘", enabled: true, keep: false, running: false, threadId: null });
    expect((await call("POST", base, { text: "살펴 줘" })).status).toBe(400);
    expect((await call("POST", base, { text: "살펴 줘", rule: { kind: "once", at: 1 } })).status).toBe(400);
    expect((await (await call("POST", `${base}/${made.id}`, { keep: true })).json() as BotScheduleResponse).schedule.keep).toBe(true);

    const other = store.create({ name: "남의 봇", description: "", engine: "claude", model: null, effort: null, level: "read", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true });
    expect((await call("POST", `${other.id}/schedules/${made.id}/delete`, {})).status).toBe(404);
    // 봇 지우기 주소에 예약을 붙여도 봇이 지워지지 않는다.
    expect((await call("POST", `${bot.id}/delete/${made.id}`, {})).status).toBe(404);
    expect(store.bot(bot.id)).not.toBeNull();

    const ran = await (await call("POST", `${base}/${made.id}/run`, {})).json() as BotScheduleResponse;
    expect(ran.schedule.running).toBe(true);
    expect((await call("POST", `${base}/${made.id}/run`, {})).status).toBe(409);
    await rested(ran.schedule.threadId!);
    expect((await call("GET", `${base}/${made.id}/run`)).status).toBe(405);
    expect((await (await call("POST", `${base}/${made.id}/delete`, {})).json() as BotScheduleListResponse).items).toEqual([]);
    expect(chats.thread(ran.schedule.threadId!)).not.toBeNull();
  });
});

describe("v18 마이그레이션", () => {
  test("v17 저장소는 제자리에서 예약 표를 얻고 봇을 그대로 둔다", () => {
    const dir = temporary();
    try {
      const db = new Database(path.join(dir, "relay.db"));
      db.exec(v17Schema);
      db.exec("PRAGMA user_version = 17");
      db.query("INSERT INTO native_bots (id, name, created_at, updated_at) VALUES ('bot_0123456789ab', '조수', 1, 1)").run();
      db.close();
      const config = loadConfig(dir);
      const writer = openDatabase(config);
      try {
        expect(writer.query("PRAGMA user_version").get()).toEqual({ user_version: DB_VERSION });
        const bots = createNativeBots(config, writer, { launch: false });
        expect(bots.store.bots().map((item) => item.name)).toEqual(["조수"]);
        expect(bots.store.createSchedule("bot_0123456789ab", { title: "예약", text: "일", rule: { kind: "every", minutes: 10 }, keep: false, enabled: true }).id).toMatch(/^sch_[a-f0-9]{12}$/);
        expect(() => bots.store.createSchedule("bot_ffffffffffff", { title: "예약", text: "일", rule: { kind: "every", minutes: 10 }, keep: false, enabled: true })).toThrow();
        expect(writer.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      } finally { writer.close(); }
    } finally { cleanup(dir); }
  });
});

describe("relay bot schedule", () => {
  test("예약을 만들고 보고 고치고 지우며 봇의 실행 안에서도 조회한다", () => {
    const dir = temporary();
    const run = (args: string[], env: Record<string, string> = {}) => {
      const result = Bun.spawnSync([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir], { env: { ...process.env, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined, RELAY_SKIP_HOOK_INSTALL: "1", ...env } });
      return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
    };
    try {
      expect(run(["bot", "add", "조수"]).code).toBe(0);
      const added = run(["bot", "schedule", "add", "조수", "--text", "밤새 온 것을 살펴 줘", "--daily", "9:00", "--days", "평일"]);
      expect(added.code).toBe(0);
      expect(added.out).toContain("밤새 온 것을 살펴 줘 · 조수 · 평일 오전 9:00 · 다음 ");
      const id = /ID: (sch_[a-f0-9]{12})/.exec(added.out)![1]!;
      expect(run(["bot", "schedule", "add", "조수", "--text", "일"]).err).toContain("언제 돌지");
      expect(run(["bot", "schedule", "add", "조수", "--text", "일", "--every", "1m"]).code).toBe(2);
      const edited = run(["bot", "schedule", "edit", id, "--every", "2h", "--keep"]);
      expect(edited.out).toContain("2시간마다");
      expect(edited.out).toContain("이어 가기");
      expect(run(["bot", "schedule", "edit", id, "--disable"]).out).toContain("꺼짐");
      const listed = JSON.parse(run(["bot", "schedule", "list", "--json"]).out);
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]).toMatchObject({ id, botName: "조수", enabled: false, keep: true, rule: { kind: "every", minutes: 120 } });
      expect(run(["bot", "schedule", "list"], { RELAY_BOT_ID: "bot_0123456789ab" }).code).toBe(0);
      expect(run(["bot", "schedule", "rm", id]).code).toBe(0);
      expect(run(["bot", "schedule", "list"]).out).toContain("예약이 없습니다");
    } finally { cleanup(dir); }
  }, 60_000);
});
