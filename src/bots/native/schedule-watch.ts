import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  leadLabel, MAX_EVENT_STARTS_PER_HOUR, TASK_STATUS_LABELS,
  type BotSchedule, type BotScheduleTrigger, type BotScheduleWaiting, type CalendarEvent, type ChatRoomAgendaFeed, type Task, type TaskLogKind, type TaskStatus,
} from "@relay/core";
import { RelayError } from "../../errors";
import { eventLabel, eventSpan, eventWhen } from "../../planner/event-label";
import { FolderLock } from "../../storage/folder-lock";
import { localDirectory, writeJson } from "../../storage/profile";
import type { NativeBotAdapter, Started } from "../native.adapter";
import type { MaterialGuard } from "./materials";
import type { BotStorage } from "./store";
import { readTouches, type Touch } from "./touches";

/*
 * 이벤트 예약: 정해 둔 일(Task의 칸 이동, 안건의 열림·끝남, 일정 시작 N분 전)이 생기면 봇에게 말을 보낸다.
 *
 * 1. 살핀다. 예약마다 장부에 앞서 본 모습을 두고 지금과 견준다. 그래서 Relay가 꺼져 있던 동안의 일도 다시 켜지면 찾아낸다.
 * 2. 찾은 일을 장부에 적는다. 적은 뒤에만 시작한다.
 * 3. 시작할 회차(요청 번호와 건넬 일들)를 장부에 정해 두고 보낸다. 보내다 끊기면 같은 번호로 다시 보내므로 두 번 돌지 않는다.
 *
 * 그 예약이 돌린 차례가 스스로 만든 변화는 일로 치지 않는다. 예약마다 한 시간에 `MAX_EVENT_STARTS_PER_HOUR`번까지 시작하고, 그동안 모인 일은 한 번에 건넨다.
 * 장부는 `<저장소>/local/schedule-events.json`이며 이 파일을 쓰는 것은 자리를 잡은 서버 하나뿐이다. 예약을 만들고 고치는 쪽(화면·CLI)은 건드리지 않는다.
 */

/** 일어난 일 하나. text는 봇에게 보일 한 줄이다. */
type Happening = { kind: "task" | "agenda" | "event"; id: string; text: string; at: number };
/** 보내기로 정한 회차. requestId가 같으면 채팅 저장소가 한 번만 받는다. */
type Start = { requestId: string; at: number; items: Happening[]; tries: number; nextTry: number; told: boolean };
type Watch = {
  /** 살피는 일(규칙의 on). 바뀌면 그때부터 새로 살핀다. */
  on: string;
  /** 예약을 만들거나 켜거나 규칙을 바꾼 때. 이보다 앞선 일은 치지 않는다. */
  since: number;
  /** 마지막으로 본 예약의 updatedAt. 사용자가 다시 저장하면 미뤄 둔 회차를 곧바로 다시 해 본다. */
  edited: number;
  /** 여기까지 살폈다. 아직 한 번도 살피지 못했으면 null이다. */
  through: number | null;
  /** 고른 칸에 있던 Task. */
  tasks: Record<string, { status: TaskStatus; at: number }>;
  /** 이미 친 안건과 일정. */
  handled: Record<string, string>;
  pending: Happening[];
  start: Start | null;
  /** 지난 한 시간에 시작한 때. */
  runs: number[];
  /** 이 예약이 만든 차례와 이 예약이 연 안건. 여기서 나온 변화는 일로 치지 않는다. */
  turns: { runId: string; turnId: string | null }[];
  agendas: string[];
  /** 살피지 못하는 까닭(예약에 적어 둔 것). */
  issue: string | null;
};
type Ledger = { schemaVersion: 1; items: Record<string, Watch> };

const HOUR = 60 * 60_000;
/** 시작하지 못한 회차를 다시 해 보는 간격. */
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000, HOUR];
const BUSY_MS = 15_000;
/** 이만큼 지나도 시작하지 못하면 접는다(저장소에 닿지 못하는 동안은 접지 않는다). */
const GIVE_UP_MS = 24 * HOUR;
/** 저장소가 적은 시각과 실제로 보이는 때의 차이. 이만큼 겹쳐 살피고, 겹친 것은 장부로 거른다. */
const OVERLAP_MS = 2 * 60_000;
const SLACK_MS = 5_000;
const REWRITE_MS = 10 * 60_000;
const OWN_KEPT = 60;
const SHOWN = 20;

const newRequestId = () => `sch_${randomUUID().replaceAll("-", "")}`;
const fileOf = (dataDirectory: string) => path.join(localDirectory(dataDirectory), "schedule-events.json");
const clip = (value: string, max: number) => { const chars = Array.from(value.replace(/\s+/g, " ").trim()); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join(""); };
const recent = (runs: readonly number[], now: number) => runs.filter((at) => now - at < HOUR && at <= now);

/** 장부를 읽는다. 깨졌으면 null이다(그때는 지금부터 새로 살핀다). */
function readLedger(dataDirectory: string): Ledger | null {
  const file = fileOf(dataDirectory);
  if (!existsSync(file)) return { schemaVersion: 1, items: {} };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Ledger;
    return raw?.schemaVersion === 1 && raw.items && typeof raw.items === "object" ? raw : null;
  } catch { return null; }
}

/** 화면과 CLI에 보일, 아직 건네지 않은 일의 수와 다시 시작할 때. */
export function scheduleWaiting(dataDirectory: string, schedule: Pick<BotSchedule, "id" | "enabled">, now = Date.now()): BotScheduleWaiting {
  const watch = schedule.enabled ? readLedger(dataDirectory)?.items[schedule.id] : undefined;
  if (!watch) return { count: 0, resumeAt: null };
  const count = watch.pending.length + (watch.start?.items.length ?? 0), runs = recent(watch.runs, now);
  const resumeAt = !count ? null : watch.start ? (watch.start.tries && watch.start.nextTry > now ? watch.start.nextTry : null) : runs.length >= MAX_EVENT_STARTS_PER_HOUR ? runs[0]! + HOUR : null;
  return { count, resumeAt };
}

/** 봇에게 건넬 글: 사용자가 시킨 말 뒤에 일어난 일을 붙인다. */
export function eventMessage(text: string, items: readonly Pick<Happening, "kind" | "text">[]): string {
  const look = [items.some((item) => item.kind === "task") ? "relay task show <ID>" : "", items.some((item) => item.kind === "event") ? "relay event show <ID>" : ""].filter(Boolean);
  return [
    text, "", "[일어난 일]", ...items.slice(0, SHOWN).map((item) => `- ${item.text}`), ...(items.length > SHOWN ? [`- 그 밖에 ${items.length - SHOWN}건`] : []),
    ...(look.length ? ["", `자세한 내용: ${look.join(" · ")}`] : []),
  ].join("\n");
}

const STEP_STATUS: Record<TaskLogKind, TaskStatus | null> = { start: "doing", note: null, review: "review", done: "done", reopen: "todo" };
/** 지금 칸에 들어온 때. 작업 기록에 남지 않았으면(화면에서 끌어 옮기면 남지 않는다) null이다. */
function enteredAt(task: Task): number | null {
  if (task.status === "done") return task.completedAt;
  const last = task.log.findLast((entry) => STEP_STATUS[entry.kind] === task.status)?.at;
  return last ?? (task.status === "todo" ? task.createdAt : null);
}
/** since 뒤에 이 칸을 떠났다가 돌아왔는지. */
function returned(task: Task, since: number): boolean {
  if (task.status === "done" && task.completedAt !== null && task.completedAt > since) return true;
  return task.log.some((entry) => entry.at > since && STEP_STATUS[entry.kind] !== null && STEP_STATUS[entry.kind] !== task.status) && (enteredAt(task) ?? 0) > since;
}

export type ScheduleSources = {
  tasks(): Promise<readonly Task[]>;
  events(): Promise<readonly CalendarEvent[]>;
  /** 지난 agoMs 동안 열리거나 끝난 안건. 대화방이 없는 저장 방식이면 없다. */
  agendas?(agoMs: number): Promise<ChatRoomAgendaFeed>;
  /** 이 예약의 말을 실제로 받을 봇들의 자료 문지기. 하나라도 볼 수 없는 자료의 일은 건네지 않는다. */
  guards(schedule: BotSchedule): Promise<readonly MaterialGuard[]>;
};
export type ScheduleWatchOptions = {
  dataDirectory: string;
  store: Pick<BotStorage, "schedules" | "schedule" | "noteSchedule" | "run">;
  adapter: Pick<NativeBotAdapter, "runSchedule" | "scheduleRunning">;
  sources: ScheduleSources;
  /** 다시 하면 나아질 수 있는 실패인지(닿지 못했다 등). */
  transient: (error: unknown) => boolean;
  changed?: () => void;
  /** 정한 일이 생겼는데 시작하지 못했을 때 회차마다 한 번 불린다. */
  failed?: (schedule: BotSchedule, plannedAt: number, error: string) => void;
  now?: () => number;
};
type EventSchedule = BotSchedule & { rule: { kind: "event"; on: BotScheduleTrigger } };
const isEvent = (schedule: BotSchedule): schedule is EventSchedule => schedule.rule.kind === "event";

/** 이번에 읽은 자료. 읽지 못했으면 null이고 그 종류는 다음에 살핀다. */
type Seen = { tasks: readonly Task[] | null; events: readonly CalendarEvent[] | null; agendas: { feed: ChatRoomAgendaFeed; offset: number } | null; issues: Partial<Record<BotScheduleTrigger["type"], string>>; touches: readonly Touch[]; now: number };

export class ScheduleWatch {
  private readonly lock: FolderLock;
  private ledger: Ledger | null = null;
  private saved = "";
  private savedAt = 0;
  private held = false;
  private closed = false;
  private again = false;
  private going: Promise<void> | null = null;

  constructor(private readonly options: ScheduleWatchOptions) { this.lock = new FolderLock(options.dataDirectory, "schedule-events.lock"); }

  private now() { return (this.options.now ?? Date.now)(); }

  /** 한 번 살피고, 시작할 것을 시작한다. 이미 살피는 중이면 끝난 뒤 한 번 더 한다. */
  turn(): Promise<void> {
    if (this.going) { this.again = true; return this.going; }
    const going = (async () => {
      do { this.again = false; await this.once(); } while (this.again && !this.closed);
    })().catch(() => { /* 다음 틱에 다시 한다 */ }).finally(() => { this.going = null; });
    return this.going = going;
  }

  stop(): void {
    this.closed = true;
    if (this.held) this.lock.release();
    this.held = false;
  }

  /** 이 데이터 폴더의 이벤트 예약을 맡고 있는지. 같은 폴더로 서버를 둘 띄워도 하나만 맡는다. */
  private mine(): boolean {
    if (this.closed) return false;
    if (this.held && this.lock.keep()) return true;
    this.ledger = null;
    return this.held = this.lock.take();
  }

  private save() {
    if (!this.ledger || !this.mine() || !this.ledger) return;
    // 살핀 때만 나아간 것은 매번 적지 않는다. 그사이 아무 일도 없었으므로 다시 떠서 겹쳐 살펴도 같다.
    const text = JSON.stringify(this.ledger, (key, value) => (key === "through" ? value !== null : value));
    const now = this.now();
    if (text === this.saved && now - this.savedAt < REWRITE_MS) return;
    writeJson(fileOf(this.options.dataDirectory), this.ledger);
    this.saved = text; this.savedAt = now;
  }

  private async once(): Promise<void> {
    if (!this.mine()) return;
    const all = this.options.store.schedules().filter(isEvent), now = this.now();
    if (!this.ledger) {
      const read = readLedger(this.options.dataDirectory);
      this.ledger = read ?? { schemaVersion: 1, items: Object.fromEntries(all.map((item) => [item.id, this.fresh(item, now)])) };
    }
    const { items } = this.ledger;
    for (const id of Object.keys(items)) if (!all.some((item) => item.id === id)) delete items[id];
    for (const schedule of all) {
      const known = items[schedule.id], on = JSON.stringify(schedule.rule.on);
      if (!known) { if (schedule.enabled) items[schedule.id] = this.fresh(schedule, schedule.updatedAt); continue; }
      // 껐거나 다른 일을 살피게 했으면 그때의 모습에서 새로 시작한다. 시작한 횟수와 자기 차례는 남긴다.
      if (!schedule.enabled || known.on !== on) items[schedule.id] = { ...this.fresh(schedule, schedule.updatedAt), runs: known.runs, turns: known.turns, agendas: known.agendas };
      else if (known.edited !== schedule.updatedAt) {
        known.edited = schedule.updatedAt;
        // 꺼 두었다가 켠 예약은 켠 때부터 친다.
        if (known.through === null) known.since = Math.min(schedule.updatedAt, now);
        if (known.start) { known.start.nextTry = 0; known.start.told = false; }
      }
    }
    const live = all.filter((item) => item.enabled);
    if (live.length) {
      const seen = await this.read(live, now);
      for (const schedule of live) this.look(schedule, items[schedule.id]!, seen);
    }
    this.save();
    for (const { id } of live) {
      if (!this.mine() || this.ledger?.items !== items) return;
      // 살피는 사이에 지우거나 끄거나 고쳤을 수 있다.
      const schedule = this.options.store.schedule(id);
      if (schedule?.enabled && isEvent(schedule)) await this.launch(schedule, items[id]!);
    }
  }

  private fresh(schedule: EventSchedule, since: number): Watch {
    return { on: JSON.stringify(schedule.rule.on), since: Math.min(since, this.now()), edited: schedule.updatedAt, through: null, tasks: {}, handled: {}, pending: [], start: null, runs: [], turns: [], agendas: [], issue: null };
  }

  // ── 살피기 ──

  private async read(live: readonly EventSchedule[], now: number): Promise<Seen> {
    const { sources } = this.options, wants = (type: BotScheduleTrigger["type"]) => live.filter((item) => item.rule.on.type === type), issues: Seen["issues"] = {};
    const tried = async <T>(type: BotScheduleTrigger["type"], action: () => Promise<T>): Promise<T | null> => {
      if (!wants(type).length) return null;
      try { return await action(); } catch (error) {
        if (!this.options.transient(error)) issues[type] = error instanceof RelayError ? error.message : "자료를 읽지 못했습니다.";
        return null;
      }
    };
    const [tasks, events, agendas] = await Promise.all([
      tried("task", () => sources.tasks()),
      tried("calendar", () => sources.events()),
      tried("agenda", async () => {
        if (!sources.agendas) throw new RelayError("CONFLICT", "이 PC의 저장소에는 대화방이 없습니다.", 2, 409);
        const from = Math.min(...wants("agenda").map((item) => { const watch = this.ledger!.items[item.id]!; return watch.through ?? watch.since; })), asked = this.now();
        const feed = await sources.agendas(Math.max(0, now - from) + OVERLAP_MS);
        return { feed, offset: feed.now - (asked + this.now()) / 2 };
      }),
    ]);
    return { tasks, events, agendas, issues, touches: tasks ? readTouches(this.options.dataDirectory, now) : [], now };
  }

  private look(schedule: EventSchedule, watch: Watch, seen: Seen) {
    const { on } = schedule.rule;
    const issue = seen.issues[on.type] ?? null;
    if (issue !== watch.issue && (issue || (on.type === "task" ? seen.tasks : on.type === "calendar" ? seen.events : seen.agendas))) {
      // 예약에 적힌 까닭이 다른 실패의 것이면 지우지 않는다.
      if (issue || this.options.store.schedule(schedule.id)?.lastError === watch.issue) this.note(schedule.id, { lastError: issue });
      watch.issue = issue;
    }
    const found = on.type === "task" ? seen.tasks && this.tasks(watch, on, seen.tasks, seen)
      : on.type === "calendar" ? seen.events && this.events(watch, on, seen.events, seen.now)
      : seen.agendas && this.agendas(schedule, watch, on, seen.agendas);
    if (!found) return;
    watch.pending.push(...found);
    watch.through = seen.now;
  }

  private tasks(watch: Watch, on: BotScheduleTrigger & { type: "task" }, tasks: readonly Task[], seen: Seen): Happening[] {
    const first = watch.through === null, floor = (watch.through ?? watch.since) - SLACK_MS, next: Watch["tasks"] = {}, found: Happening[] = [];
    const sessions = new Set(watch.turns.map((turn) => this.options.store.run(turn.runId)?.sessionId).filter(Boolean));
    const ours = (runId: string) => {
      if (watch.turns.some((turn) => turn.runId === runId)) return true;
      const agenda = watch.agendas.length ? this.options.store.run(runId)?.scope?.room?.agendaId : null;
      return Boolean(agenda && watch.agendas.includes(agenda));
    };
    for (const task of tasks) {
      const { status } = task;
      // 인벤토리의 Task는 할 일 칸에 놓인 것이 아니다.
      if (!on.statuses.includes(status) || (status === "todo" && !task.board)) continue;
      const entered = enteredAt(task), was = watch.tasks[task.id];
      const moved = first ? entered !== null && entered > watch.since : !was || was.status !== status || returned(task, was.at);
      const at = moved ? (entered !== null && entered > floor ? entered : seen.now) : was?.at ?? entered ?? seen.now;
      next[task.id] = { status, at };
      if (!moved || (on.project !== null && task.project.trim() !== on.project)) continue;
      const step = task.log.findLast((entry) => STEP_STATUS[entry.kind] === status);
      if (seen.touches.some((touch) => touch.id === task.id && touch.to === status && touch.at > floor && ours(touch.runId)) || (step?.sessionId && step.at > floor && sessions.has(step.sessionId))) continue;
      found.push({ kind: "task", id: task.id, at, text: `Task 「${clip(task.title, 120) || "제목 없는 Task"}」: ${TASK_STATUS_LABELS[status]} 칸으로 옮겨졌습니다${task.project.trim() ? ` · 프로젝트 ${clip(task.project, 60)}` : ""} · ID ${task.id}` });
    }
    watch.tasks = next;
    return found.sort((a, b) => a.at - b.at);
  }

  private agendas(schedule: EventSchedule, watch: Watch, on: BotScheduleTrigger & { type: "agenda" }, { feed, offset }: NonNullable<Seen["agendas"]>): Happening[] {
    const floor = (watch.through ?? watch.since) - OVERLAP_MS, found: Happening[] = [];
    for (const { room, agenda } of feed.items) {
      if (on.room && on.room.id !== room.id) continue;
      const opened = watch.agendas.includes(agenda.id) || (agenda.openedBy.kind === "schedule" && agenda.openedBy.scheduleId === schedule.id);
      for (const state of on.states) {
        const stamp = state === "open" ? agenda.createdAt : agenda.closedAt, key = `${agenda.id}:${state}`;
        if (stamp === null || watch.handled[key]) continue;
        const at = stamp - offset;
        if (at <= watch.since || at <= floor) continue;
        watch.handled[key] = String(at);
        const by = agenda.closedBy;
        // 이 예약이 연 안건과, 이 예약의 차례가 끝낸 안건은 치지 않는다.
        if (opened || (state === "done" && by?.kind === "bot" && by.turnId && watch.turns.some((turn) => turn.turnId === by.turnId))) continue;
        const result = state === "done" && agenda.result ? ` · 결과: ${clip(agenda.result, 500)}` : "";
        found.push({ kind: "agenda", id: agenda.id, at, text: `안건 #${agenda.number} 「${clip(agenda.title, 120)}」: ${state === "open" ? "열렸습니다" : "끝났습니다"} · 대화방 「${clip(room.name, 60)}」${result}` });
      }
    }
    // 다시 볼 일이 없는 것은 덜어 낸다.
    for (const [key, at] of Object.entries(watch.handled)) if (Number(at) < floor - OVERLAP_MS) delete watch.handled[key];
    return found.sort((a, b) => a.at - b.at);
  }

  private events(watch: Watch, on: BotScheduleTrigger & { type: "calendar" }, events: readonly CalendarEvent[], now: number): Happening[] {
    const first = watch.through === null, through = watch.through ?? watch.since, handled: Watch["handled"] = {}, found: Happening[] = [];
    for (const event of events) {
      const span = eventSpan(event), due = span.start - on.before * 60_000;
      if (due > now) continue;
      const known = watch.handled[event.id] === event.start, ahead = span.start > now;
      // 시작하기 전까지는 다시 살펴도 걸리므로 친 것을 적어 둔다. 일정의 시작을 옮기면 새로 친다.
      if (ahead) handled[event.id] = event.start;
      // 정한 때가 지난 일정 가운데 아직 시작하지 않은 것은 뒤늦게 넣거나 당긴 일정이다. 예약을 켜기 전에 이미 있던 것은 치지 않는다.
      if (known || !(due > through || (ahead && !(first && event.createdAt <= watch.since)))) continue;
      const left = Math.round((span.start - now) / 60_000);
      const state = span.end <= now ? "이미 끝난 일정입니다" : left > 0 ? `시작 ${leadLabel(left)} 전입니다` : now - span.start < 2 * 60_000 ? "지금 시작합니다" : "이미 시작했습니다";
      found.push({ kind: "event", id: event.id, at: due, text: `일정 「${clip(eventLabel(event), 120)}」: ${eventWhen(event)} · ${state} · ID ${event.id}` });
    }
    watch.handled = handled;
    return found.sort((a, b) => a.at - b.at);
  }

  // ── 시작하기 ──

  private note(id: string, patch: { threadId?: string; lastAt?: number; lastError?: string | null }) {
    this.options.store.noteSchedule(id, patch);
    this.options.changed?.();
  }

  private async launch(schedule: EventSchedule, watch: Watch): Promise<void> {
    const now = this.now();
    watch.runs = recent(watch.runs, now);
    if (!watch.start) {
      if (!watch.pending.length || watch.runs.length >= MAX_EVENT_STARTS_PER_HOUR || this.options.adapter.scheduleRunning(schedule)) return;
      watch.start = { requestId: newRequestId(), at: now, items: watch.pending, tries: 0, nextTry: 0, told: false };
      watch.pending = [];
      this.save();
    }
    const { start } = watch;
    if (start.nextTry > now) return;
    const result = await this.begin(schedule, start);
    if (!result) { watch.start = null; this.save(); return; }
    if (!("error" in result)) {
      watch.start = null;
      watch.runs.push(now);
      if (result.runId) watch.turns = [...watch.turns, { runId: result.runId, turnId: result.turnId ?? null }].slice(-OWN_KEPT);
      if (result.agenda?.own && !watch.agendas.includes(result.agenda.id)) watch.agendas = [...watch.agendas, result.agenda.id].slice(-OWN_KEPT);
      this.save();
      this.note(schedule.id, { threadId: result.threadId, lastAt: now, lastError: null });
      return;
    }
    if (result.busy) { start.nextTry = now + BUSY_MS; this.save(); return; }
    start.nextTry = now + RETRY_MS[Math.min(start.tries, RETRY_MS.length - 1)]!;
    start.tries += 1;
    // 받지 않겠다고 한 것이 분명한 회차만 새 번호로 다시 한다. 닿았는지 모르면 같은 번호로 물어야 두 번 돌지 않는다.
    if (!result.retry) start.requestId = newRequestId();
    let { error } = result;
    if (!start.told && (!result.retry || start.tries >= 3)) {
      start.told = true;
      try { this.options.failed?.(schedule, start.at, error); } catch { /* 알리지 못해도 예약에는 까닭이 남는다 */ }
    }
    if (!result.retry && now - start.at > GIVE_UP_MS) { watch.start = null; error = `${error} 하루 동안 시작하지 못해 모인 일 ${start.items.length}건을 접었습니다.`; }
    this.save();
    this.note(schedule.id, { lastError: error });
  }

  /** 회차 하나를 보낸다. 건넬 일이 남지 않았으면(그사이 그 봇에게서 제외했다) null이다. */
  private async begin(schedule: EventSchedule, start: Start): Promise<Started | null> {
    try {
      const guards = await this.options.sources.guards(schedule);
      const items = start.items.filter((item) => item.kind === "agenda" || guards.every((guard) => !guard.hidden(item.kind as "task" | "event", item.id)));
      return items.length ? await this.options.adapter.runSchedule(schedule, start.at, { requestId: start.requestId, text: eventMessage(schedule.text, items) }) : null;
    } catch (error) { return { error: error instanceof RelayError ? error.message : "봇을 시작하지 못했습니다.", retry: this.options.transient(error) }; }
  }
}
