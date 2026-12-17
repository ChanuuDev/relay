import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  botScheduleAhead, botScheduleRuleLabel, nextBotScheduleTime, openMaterials, parseBotScheduleInput, parseBotScheduleRule, RelayError, stepTask,
  type BotSchedule, type BotScheduleTrigger, type CalendarEvent, type ChatRoomActor, type ChatRoomAgenda, type ChatRoomAgendaFeed, type MaterialRule, type Task, type TaskStatus,
} from "@relay/core";
import type { Started } from "../src/bots/native.adapter";
import { MaterialGuard } from "../src/bots/native/materials";
import { eventMessage, scheduleWaiting, ScheduleWatch } from "../src/bots/native/schedule-watch";
import type { BotRun } from "../src/bots/native/store";
import { noteTouches } from "../src/bots/native/touches";
import { eventSpan } from "../src/planner/event-label";
import { cleanup, temporary } from "./helpers";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const START = new Date(2026, 11, 17, 9, 0).getTime();
const RUN = (n: number) => `run_${n.toString(16).padStart(32, "0")}`;
const pad = (value: number) => String(value).padStart(2, "0");
const local = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

describe("이벤트 규칙", () => {
  test("검사: 고른 것을 정해 둔 차례로 두고, 비었거나 모르는 값은 거절한다", () => {
    expect(parseBotScheduleRule({ kind: "event", on: { type: "task", statuses: ["done", "review", "done"], project: " relay " } })).toEqual({ kind: "event", on: { type: "task", statuses: ["review", "done"], project: "relay" } });
    expect(parseBotScheduleRule({ kind: "event", on: { type: "agenda", states: ["done"] } })).toEqual({ kind: "event", on: { type: "agenda", states: ["done"], room: null } });
    expect(parseBotScheduleRule({ kind: "event", on: { type: "calendar", before: 0 } })).toEqual({ kind: "event", on: { type: "calendar", before: 0 } });
    for (const on of [undefined, { type: "task", statuses: [] }, { type: "task", statuses: ["todo", "모름"] }, { type: "agenda", states: ["open"], room: { name: "방" } }, { type: "calendar", before: 10_081 }, { type: "calendar", before: 1.5 }, { type: "memo" }, { type: "calendar", before: 5, at: 1 }])
      expect(() => parseBotScheduleRule({ kind: "event", on })).toThrow(RelayError);
    expect(parseBotScheduleInput({ text: "검토해 줘", rule: { kind: "event", on: { type: "task", statuses: ["review"] } } })).toMatchObject({ title: "검토해 줘", enabled: true });
  });

  test("이름표, 그리고 시각이 없어도 저장할 수 있는 규칙", () => {
    const label = (on: BotScheduleTrigger) => botScheduleRuleLabel({ kind: "event", on });
    expect(label({ type: "task", statuses: ["review", "done"], project: null })).toBe("Task가 검토·완료 칸으로 오면");
    expect(label({ type: "task", statuses: ["doing"], project: "relay" })).toBe("「relay」의 Task가 진행 중 칸으로 오면");
    expect(label({ type: "agenda", states: ["open", "done"], room: null })).toBe("안건이 열리거나 끝나면");
    expect(label({ type: "agenda", states: ["done"], room: { id: "room_1", name: "기획" } })).toBe("대화방 「기획」의 안건이 끝나면");
    expect(label({ type: "calendar", before: 90 })).toBe("일정 1시간 30분 전");
    expect(label({ type: "calendar", before: 1_440 })).toBe("일정 1일 전");
    expect(label({ type: "calendar", before: 0 })).toBe("일정이 시작할 때");
    const rule = { kind: "event", on: { type: "calendar", before: 5 } } as const;
    expect(nextBotScheduleTime(rule, START)).toBeNull();
    expect(botScheduleAhead(rule, START)).toBe(true);
    expect(botScheduleAhead({ kind: "once", at: START - 1 }, START)).toBe(false);
  });

  test("일정의 때: 종일 일정은 첫날 0시부터 마지막 날 자정까지다", () => {
    expect(eventSpan({ allDay: true, start: "2026-12-17", end: "2026-12-18" })).toEqual({ start: new Date(2026, 11, 17).getTime(), end: new Date(2026, 11, 19).getTime() });
    expect(eventSpan({ allDay: false, start: "2026-12-17T09:30", end: "2026-12-17T10:00" })).toEqual({ start: new Date(2026, 11, 17, 9, 30).getTime(), end: new Date(2026, 11, 17, 10).getTime() });
  });
});

/** 저장소와 봇을 흉내 낸 예약 하나. 시계는 손으로 돌린다. */
class Bench {
  now = START;
  /** 채팅 저장소의 시계가 이 PC보다 앞서 있다. */
  skew = 90_000;
  tasks: Task[] = [];
  events: CalendarEvent[] = [];
  agendas: { room: { id: string; name: string }; agenda: ChatRoomAgenda }[] = [];
  schedules: BotSchedule[] = [];
  runs = new Map<string, Pick<BotRun, "sessionId" | "scope">>();
  sent: { requestId: string; text: string; plannedAt: number | null }[] = [];
  answer: (requestId: string) => Started = () => ({ threadId: "cht_1", runId: RUN(this.sent.length), turnId: `turn_${this.sent.length}` });
  running = false;
  rule: MaterialRule = openMaterials();
  offline = false;
  refusal: string | null = null;
  failures: { plannedAt: number; error: string }[] = [];
  watch!: ScheduleWatch;
  constructor(readonly dir: string) { this.boot(); }

  boot() {
    this.watch?.stop();
    this.watch = new ScheduleWatch({
      dataDirectory: this.dir, now: () => this.now, transient: (error) => !(error instanceof RelayError),
      store: {
        schedules: () => structuredClone(this.schedules), schedule: (id) => structuredClone(this.schedules.find((item) => item.id === id) ?? null), run: (id) => (this.runs.get(id) ?? null) as BotRun | null,
        noteSchedule: (id, patch) => { const found = this.schedules.find((item) => item.id === id); return found ? Object.assign(found, patch) : null; },
      },
      adapter: { scheduleRunning: () => this.running, runSchedule: (_schedule, plannedAt = null, occasion) => { this.sent.push({ requestId: occasion!.requestId, text: occasion!.text, plannedAt }); return this.answer(occasion!.requestId); } },
      sources: {
        tasks: async () => { this.reach(); return this.tasks; }, events: async () => { this.reach(); return this.events; },
        agendas: async (ago) => { this.reach(); const now = this.now + this.skew; return { schemaVersion: 1, now, items: this.agendas.filter(({ agenda }) => Math.max(agenda.createdAt, agenda.closedAt ?? 0) >= now - ago) } satisfies ChatRoomAgendaFeed; },
        guards: async () => [new MaterialGuard(this.rule, async () => [])],
      },
      failed: (_schedule, plannedAt, error) => this.failures.push({ plannedAt, error }),
    });
  }
  private reach() { if (this.offline) throw new Error("닿지 않는다"); if (this.refusal) throw new RelayError("NOT_FOUND", this.refusal, 3, 404); }

  add(on: BotScheduleTrigger, more: Partial<BotSchedule> = {}): BotSchedule {
    const made: BotSchedule = { id: `sch_${this.schedules.length + 1}`, botId: "bot_000000000001", title: "이어서 하기", text: "이어서 처리해 줘", rule: { kind: "event", on }, keep: false, threadId: null, enabled: true, nextAt: null, lastAt: null, lastError: null, createdAt: this.now, updatedAt: this.now, ...more };
    this.schedules.push(made);
    return made;
  }
  /** 시계를 돌리고 한 번 살핀다. */
  async tick(ms = 15_000) { this.now += ms; await this.watch.turn(); }
  task(id: string, status: TaskStatus, more: Partial<Task> = {}) {
    this.tasks.push({ id, title: `일 ${id}`, project: "relay", memo: "", provider: null, status, board: true, position: 1, notes: [], design: null, blueprint: null, log: [], createdAt: START - HOUR, updatedAt: START - HOUR, completedAt: status === "done" ? START - HOUR : null, ...more });
  }
  /** 화면에서 끌어 옮긴다(작업 기록이 남지 않는다). */
  drag(id: string, status: TaskStatus) { this.tasks = this.tasks.map((task) => (task.id === id ? { ...task, status, updatedAt: this.now, completedAt: status === "done" ? this.now : null } : task)); }
  step(id: string, kind: "start" | "review" | "done" | "reopen" | "note", sessionId: string | null = null) {
    const changed = stepTask(this.tasks, id, { kind, ...(kind === "note" ? { text: "메모" } : {}), actor: { provider: null, sessionId } }, this.now);
    this.tasks = this.tasks.map((task) => changed.find((item) => item.id === task.id) ?? task);
  }
  agenda(n: number, openedBy: ChatRoomActor = { kind: "user" }, room = { id: "room_1", name: "기획" }) {
    this.agendas.push({ room, agenda: { id: `agd_${n}`, number: n, title: `안건 ${n}`, state: "open", openedBy, closedBy: null, result: null, links: [], createdAt: this.now + this.skew, closedAt: null } });
  }
  close(n: number, closedBy: ChatRoomActor = { kind: "user" }) { Object.assign(this.agendas.find(({ agenda }) => agenda.number === n)!.agenda, { state: "done", closedBy, result: "정리했다", closedAt: this.now + this.skew }); }
  event(id: string, start: number, more: Partial<CalendarEvent> = {}) {
    this.events.push({ id, title: `회의 ${id}`, allDay: false, start: local(start), end: local(start + 30 * MINUTE), memo: "", color: "blue", attachments: [], createdAt: START - HOUR, updatedAt: START - HOUR, ...more });
  }
  get texts() { return this.sent.map((item) => item.text); }
}

let dir: string, bench: Bench;
beforeEach(() => { dir = temporary(); bench = new Bench(dir); });
afterEach(() => { bench.watch.stop(); cleanup(dir); });

describe("Task의 칸 이동", () => {
  test("고른 칸으로 오면 한 번 돈다. 이미 있던 것, 다른 칸, 같은 칸에서의 기록에는 돌지 않고, 나갔다 돌아오면 다시 돈다", async () => {
    bench.task("task_old", "review"); bench.task("task_new", "doing"); bench.task("task_side", "todo");
    const schedule = bench.add({ type: "task", statuses: ["review"], project: null });
    await bench.tick();
    expect(bench.sent).toHaveLength(0);

    bench.step("task_new", "review"); bench.drag("task_side", "doing");
    await bench.tick();
    expect(bench.texts).toHaveLength(1);
    expect(bench.texts[0]).toBe("이어서 처리해 줘\n\n[일어난 일]\n- Task 「일 task_new」: 검토 칸으로 옮겨졌습니다 · 프로젝트 relay · ID task_new\n\n자세한 내용: relay task show <ID>");
    expect(bench.schedules[0]).toMatchObject({ threadId: "cht_1", lastError: null });

    bench.step("task_new", "note"); bench.step("task_old", "review");
    await bench.tick(); await bench.tick();
    expect(bench.sent).toHaveLength(1);

    // 살피는 사이에 나갔다 돌아온 것은 작업 기록으로, 끌어 옮긴 것은 모습으로 안다.
    bench.now += 1_000; bench.step("task_new", "start"); bench.now += 1_000; bench.step("task_new", "review");
    await bench.tick();
    expect(bench.sent).toHaveLength(2);
    bench.drag("task_old", "doing"); await bench.tick(); bench.drag("task_old", "review"); await bench.tick();
    expect(bench.sent).toHaveLength(3);
    expect(bench.texts[2]).toContain("task_old");
    expect(scheduleWaiting(dir, schedule, bench.now)).toEqual({ count: 0, resumeAt: null });
  });

  test("프로젝트를 정하면 그 프로젝트만 보고, 인벤토리의 할 일은 칸에 온 것으로 치지 않는다", async () => {
    bench.add({ type: "task", statuses: ["todo", "done"], project: "relay" });
    await bench.tick();
    bench.task("task_bag", "todo", { board: false, createdAt: bench.now + 1 }); bench.task("task_else", "todo", { project: "다른 일", createdAt: bench.now + 1 }); bench.task("task_made", "todo", { createdAt: bench.now + 1 });
    await bench.tick();
    expect(bench.sent).toHaveLength(1);
    expect(bench.texts[0]).toContain("task_made"); expect(bench.texts[0]).not.toContain("task_bag"); expect(bench.texts[0]).not.toContain("task_else");
    // 보드에 올리면 그때 온 것이다. 완료 칸을 비우는 것은 옮긴 것이 아니다.
    bench.tasks = bench.tasks.map((task) => (task.id === "task_bag" ? { ...task, board: true } : task)); bench.drag("task_made", "done");
    await bench.tick();
    expect(bench.texts[1]).toContain("task_bag"); expect(bench.texts[1]).toContain("완료 칸");
    bench.tasks = bench.tasks.map((task) => (task.id === "task_made" ? { ...task, board: false, position: null } : task));
    await bench.tick();
    expect(bench.sent).toHaveLength(2);
  });

  test("서버가 처음 살피기 전에 옮긴 것도 예약을 만든 뒤의 일이면 친다", async () => {
    bench.task("task_before", "done", { completedAt: START - 1 }); bench.task("task_after", "doing");
    bench.add({ type: "task", statuses: ["done"], project: null });
    bench.now += 3_000; bench.drag("task_after", "done");
    await bench.tick();
    expect(bench.sent).toHaveLength(1);
    expect(bench.texts[0]).toContain("task_after"); expect(bench.texts[0]).not.toContain("task_before");
  });

  test("자기 차례가 만든 변화로는 다시 돌지 않는다: 명령이 적어 둔 것, 세션 ID, 이 예약이 연 안건의 다른 봇", async () => {
    for (const id of ["task_a", "task_b", "task_c", "task_d"]) bench.task(id, "doing");
    bench.add({ type: "task", statuses: ["review", "done"], project: null });
    await bench.tick();
    bench.answer = () => ({ threadId: "cht_1", runId: RUN(1), turnId: "turn_1", agenda: { id: "agd_own", own: true } });
    bench.step("task_a", "review"); await bench.tick();
    expect(bench.sent).toHaveLength(1);
    bench.runs.set(RUN(1), { sessionId: "session-1" });
    bench.runs.set(RUN(2), { sessionId: "session-2", scope: { memory: true, workDir: null, space: null, room: { id: "room_1", name: "기획", agendaId: "agd_own" } } });
    bench.runs.set(RUN(3), { sessionId: "session-3", scope: { memory: true, workDir: null, space: null, room: { id: "room_1", name: "기획", agendaId: "agd_else" } } });

    // 보드에서 옮겨 작업 기록이 없는 것(명령이 적어 둔 것), 세션으로 아는 것, 예약이 연 안건에서 다른 봇이 옮긴 것.
    const touch = (id: string, run: string) => { const real = Date.now; Date.now = () => bench.now; try { noteTouches(dir, [{ id, to: "done" }], { RELAY_RUN_ID: run }); } finally { Date.now = real; } bench.drag(id, "done"); };
    bench.now += 5_000; touch("task_a", RUN(1)); bench.step("task_b", "done", "session-1"); touch("task_c", RUN(2));
    await bench.tick(); await bench.tick();
    expect(bench.sent).toHaveLength(1);
    // 다른 일의 차례가 옮긴 것은 친다.
    touch("task_d", RUN(3)); await bench.tick();
    expect(bench.sent).toHaveLength(2);
    expect(bench.texts[1]).toContain("task_d"); expect(bench.texts[1]).not.toContain("task_c");
  });

  test("그 봇에게서 제외한 Task의 일은 건네지 않는다", async () => {
    bench.task("task_open", "doing"); bench.task("task_secret", "doing");
    bench.add({ type: "task", statuses: ["done"], project: null });
    await bench.tick();
    bench.rule = { ...openMaterials(), excluded: [{ kind: "task", id: "task_secret" }] };
    bench.drag("task_secret", "done"); await bench.tick();
    expect(bench.sent).toHaveLength(0);
    expect(scheduleWaiting(dir, bench.schedules[0]!, bench.now).count).toBe(0);
    bench.drag("task_open", "done"); await bench.tick();
    expect(bench.texts).toHaveLength(1); expect(bench.texts[0]).not.toContain("task_secret");
  });
});

describe("안건과 일정", () => {
  test("안건이 열리고 끝날 때. 방을 정하면 그 방만, 저장소의 시계가 달라도 빠짐없이 한 번씩", async () => {
    bench.agenda(1);
    bench.now += 1_000;
    bench.add({ type: "agenda", states: ["open", "done"], room: { id: "room_1", name: "기획" } });
    bench.now += 500; bench.agenda(2); bench.agenda(9, { kind: "user" }, { id: "room_2", name: "잡담" });
    await bench.tick();
    expect(bench.texts).toHaveLength(1);
    expect(bench.texts[0]).toContain("안건 #2 「안건 2」: 열렸습니다 · 대화방 「기획」"); expect(bench.texts[0]).not.toContain("#1"); expect(bench.texts[0]).not.toContain("#9");
    bench.close(1); await bench.tick(); await bench.tick(); await bench.tick(5 * MINUTE);
    expect(bench.texts).toHaveLength(2);
    expect(bench.texts[1]).toContain("안건 #1 「안건 1」: 끝났습니다 · 대화방 「기획」 · 결과: 정리했다");
  });

  test("이 예약이 연 안건과 이 예약의 차례가 끝낸 안건은 치지 않는다", async () => {
    const schedule = bench.add({ type: "agenda", states: ["done", "open"], room: null });
    await bench.tick();
    bench.agenda(1); await bench.tick();
    expect(bench.sent).toHaveLength(1);
    bench.agenda(2, { kind: "schedule", title: "이어서 하기", scheduleId: schedule.id }); bench.close(1, { kind: "bot", botId: "bot_1", name: "봇", turnId: "turn_1" });
    await bench.tick();
    bench.close(2, { kind: "bot", botId: "bot_2", name: "다른 봇", turnId: "turn_x" });
    await bench.tick();
    expect(bench.sent).toHaveLength(1);
    bench.agenda(3, { kind: "schedule", title: "이어서 하기", scheduleId: "sch_other" }); await bench.tick();
    expect(bench.sent).toHaveLength(2);
  });

  test("일정이 시작하기 N분 전에 한 번. 시작을 옮기면 새로 치고, 예약을 켤 때 이미 때가 지난 일정은 건너뛴다", async () => {
    bench.event("evt_near", START + 5 * MINUTE); bench.event("evt_soon", START + 20 * MINUTE);
    bench.add({ type: "calendar", before: 10 });
    await bench.tick();
    expect(bench.sent).toHaveLength(0);
    await bench.tick(9 * MINUTE);
    expect(bench.sent).toHaveLength(0);
    await bench.tick(MINUTE); await bench.tick(); await bench.tick();
    expect(bench.texts).toHaveLength(1);
    expect(bench.texts[0]).toContain("일정 「회의 evt_soon」: 2026-12-17 (목) 09:20~09:50 · 시작 10분 전입니다 · ID evt_soon");
    expect(bench.texts[0]).toContain("relay event show <ID>");
    bench.events = bench.events.map((event) => (event.id === "evt_soon" ? { ...event, start: local(START + 60 * MINUTE), end: local(START + 90 * MINUTE) } : event));
    await bench.tick(); expect(bench.sent).toHaveLength(1);
    await bench.tick(40 * MINUTE);
    expect(bench.texts).toHaveLength(2); expect(bench.texts[1]).toContain("10:00~10:30");
    // 정한 때가 지난 뒤에 새로 넣은 가까운 일정도 시작 전이면 알린다.
    bench.event("evt_late", bench.now + 5 * MINUTE, { createdAt: bench.now }); await bench.tick();
    expect(bench.texts[2]).toContain("evt_late");
    await bench.tick(10 * MINUTE); expect(bench.sent).toHaveLength(3);
  });

  test("읽지 못하는 까닭이 분명하면 예약에 적고, 풀리면 지운다. 닿지 못한 것은 적지 않고 그동안의 일도 놓치지 않는다", async () => {
    bench.add({ type: "agenda", states: ["open"], room: null });
    await bench.tick();
    bench.offline = true; bench.agenda(1); await bench.tick(); await bench.tick(20 * MINUTE);
    expect(bench.schedules[0]!.lastError).toBeNull();
    bench.offline = false; bench.refusal = "채팅 저장소가 옛 판입니다."; await bench.tick(); bench.agenda(2);
    expect(bench.schedules[0]!.lastError).toBe("채팅 저장소가 옛 판입니다.");
    bench.refusal = null; await bench.tick();
    expect(bench.schedules[0]!.lastError).toBeNull();
    expect(bench.texts).toHaveLength(1); expect(bench.texts[0]).toContain("#1"); expect(bench.texts[0]).toContain("#2");
  });
});

describe("한 번만, 그리고 한도", () => {
  test("Relay가 꺼져 있던 동안의 일은 다시 켜지면 한 번에 건네고, 다시 켜도 되풀이하지 않는다", async () => {
    for (const id of ["task_a", "task_b"]) bench.task(id, "doing");
    bench.event("evt_gone", START + 30 * MINUTE);
    bench.add({ type: "task", statuses: ["review"], project: null }); bench.add({ type: "calendar", before: 10 });
    await bench.tick();
    bench.watch.stop();
    bench.now += HOUR; bench.drag("task_a", "review"); bench.step("task_b", "review"); bench.now += HOUR;
    bench.boot(); await bench.tick();
    expect(bench.texts).toHaveLength(2);
    expect(bench.texts[0]).toContain("task_a"); expect(bench.texts[0]).toContain("task_b");
    expect(bench.texts[1]).toContain("evt_gone"); expect(bench.texts[1]).toContain("이미 끝난 일정입니다");
    bench.boot(); await bench.tick(); bench.boot(); await bench.tick();
    expect(bench.sent).toHaveLength(2);
  });

  test("보내다 끊긴 회차는 다시 켜지면 같은 번호로 한 번 더 묻는다. 그사이의 일은 다음 회차로 간다", async () => {
    bench.task("task_a", "doing"); bench.task("task_b", "doing");
    bench.add({ type: "task", statuses: ["review"], project: null });
    await bench.tick();
    // 저장소는 받았지만 답을 받지 못했다.
    bench.answer = () => ({ error: "연결하지 못했습니다.", retry: true });
    bench.step("task_a", "review"); await bench.tick();
    expect(bench.sent).toHaveLength(1);
    expect(scheduleWaiting(dir, bench.schedules[0]!, bench.now)).toEqual({ count: 1, resumeAt: bench.now + MINUTE });
    bench.step("task_b", "review"); bench.boot();
    bench.answer = () => ({ threadId: "cht_1", runId: RUN(1), turnId: "turn_1" });
    await bench.tick(2 * MINUTE);
    expect(bench.sent[1]).toEqual(bench.sent[0]!);
    expect(bench.failures).toEqual([]);
    await bench.tick();
    expect(bench.sent).toHaveLength(3);
    expect(bench.sent[2]!.requestId).not.toBe(bench.sent[0]!.requestId); expect(bench.texts[2]).toContain("task_b"); expect(bench.texts[2]).not.toContain("task_a");
  });

  test("한 시간에 여섯 번까지. 넘은 일은 모아 두었다가 자리가 나면 한 번에 건넨다", async () => {
    for (let n = 1; n <= 10; n += 1) bench.task(`task_${n}`, "doing");
    const schedule = bench.add({ type: "task", statuses: ["done"], project: null });
    await bench.tick();
    const first = bench.now + 15_000;
    for (let n = 1; n <= 9; n += 1) { bench.drag(`task_${n}`, "done"); await bench.tick(); }
    expect(bench.sent).toHaveLength(6);
    expect(scheduleWaiting(dir, schedule, bench.now)).toEqual({ count: 3, resumeAt: first + HOUR });
    await bench.tick(50 * MINUTE); expect(bench.sent).toHaveLength(6);
    bench.drag("task_10", "done"); await bench.tick(10 * MINUTE);
    expect(bench.sent).toHaveLength(7);
    for (const n of [7, 8, 9, 10]) expect(bench.texts[6]).toContain(`ID task_${n}`);
    await bench.tick(HOUR); expect(bench.sent).toHaveLength(7);
  });

  test("앞선 답이 끝나지 않았으면 모아 두고, 시작하지 못하면 까닭을 적고 한 번 알린 뒤 다시 해 본다. 다시 저장하면 곧바로 한다", async () => {
    bench.task("task_a", "doing"); bench.task("task_b", "doing");
    const schedule = bench.add({ type: "task", statuses: ["done"], project: null });
    await bench.tick();
    bench.running = true; bench.drag("task_a", "done"); await bench.tick(); bench.drag("task_b", "done"); await bench.tick();
    expect(bench.sent).toHaveLength(0); expect(scheduleWaiting(dir, schedule, bench.now).count).toBe(2);
    bench.running = false; bench.answer = () => ({ error: "끝나지 않았습니다.", busy: true }); await bench.tick();
    expect(bench.schedules[0]!.lastError).toBeNull();
    bench.answer = () => ({ error: "봇을 꺼 두었습니다." }); await bench.tick();
    expect(bench.schedules[0]!.lastError).toBe("봇을 꺼 두었습니다.");
    await bench.tick(); expect(bench.sent).toHaveLength(2);
    await bench.tick(MINUTE); expect(bench.sent).toHaveLength(3);
    expect(bench.failures).toHaveLength(1);
    // 받지 않겠다고 한 회차는 새 번호로 다시 한다.
    expect(bench.sent[2]!.requestId).not.toBe(bench.sent[1]!.requestId);
    bench.answer = () => ({ threadId: "cht_1", runId: RUN(1) }); Object.assign(bench.schedules[0]!, { updatedAt: bench.now + 1 });
    await bench.tick();
    expect(bench.sent).toHaveLength(4); expect(bench.texts[3]).toContain("task_a"); expect(bench.texts[3]).toContain("task_b");
    expect(bench.schedules[0]!.lastError).toBeNull();
  });

  test("끄면 모인 일을 버리고 켠 때부터 친다. 살피는 일을 바꾸면 그때부터 새로 친다", async () => {
    for (const id of ["task_a", "task_b", "task_c"]) bench.task(id, "doing");
    bench.add({ type: "task", statuses: ["done"], project: null });
    await bench.tick();
    Object.assign(bench.schedules[0]!, { enabled: false, updatedAt: bench.now }); await bench.tick();
    bench.drag("task_a", "done"); await bench.tick(10 * MINUTE);
    Object.assign(bench.schedules[0]!, { enabled: true, updatedAt: bench.now }); await bench.tick();
    expect(bench.sent).toHaveLength(0);
    bench.drag("task_b", "done"); await bench.tick(); expect(bench.sent).toHaveLength(1);
    bench.drag("task_c", "review"); await bench.tick();
    Object.assign(bench.schedules[0]!, { rule: { kind: "event", on: { type: "task", statuses: ["review"], project: null } }, updatedAt: bench.now }); await bench.tick();
    expect(bench.sent).toHaveLength(1);
  });

  test("같은 폴더로 서버를 둘 띄워도 하나만 돌고, 장부가 깨졌으면 지금부터 새로 살핀다", async () => {
    bench.task("task_a", "doing"); bench.task("task_b", "doing");
    bench.add({ type: "task", statuses: ["done"], project: null });
    await bench.tick();
    const other = new Bench(dir); other.now = bench.now; other.tasks = bench.tasks; other.schedules = bench.schedules;
    await other.tick(); other.tasks = other.tasks.map((task) => ({ ...task, status: "done", completedAt: other.now })); await other.tick();
    expect(other.sent).toHaveLength(0);
    bench.drag("task_a", "done"); await bench.tick(); expect(bench.sent).toHaveLength(1);
    bench.watch.stop(); mkdirSync(path.join(dir, "local"), { recursive: true }); writeFileSync(path.join(dir, "local", "schedule-events.json"), "{깨짐");
    bench.now += HOUR; bench.boot(); await bench.tick();
    expect(bench.sent).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(dir, "local", "schedule-events.json"), "utf8")).items.sch_1.through).not.toBeNull();
    bench.drag("task_b", "done"); await bench.tick(); expect(bench.sent).toHaveLength(2);
    other.watch.stop();
  });

  test("일이 많으면 스무 건만 적고 나머지는 수로 알린다", () => {
    const text = eventMessage("정리해 줘", Array.from({ length: 23 }, (_, n) => ({ kind: "agenda" as const, text: `일 ${n + 1}` })));
    expect(text).toContain("- 일 20\n- 그 밖에 3건"); expect(text).not.toContain("relay task show");
  });
});
