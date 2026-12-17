import type { Command } from "commander";
import { compareEvents, EVENT_COLORS, eventDays, filterEvents, isDate, isDateTime, parseEvent, parseEventBatch, resolveTask, type CalendarEvent, type EventAttachment, type EventBatch, type EventColor, type EventList, type PlannerApplied } from "@relay/core";
import { turnGuard } from "../bots/native/materials";
import { loadConfig, type Config } from "../config";
import { openDatabase } from "../db/database";
import { invalid, RelayError } from "../errors";
import type { MemoIndex } from "../notes/memo";
import { RemoteClient } from "../remote/client";
import { PlannerStore } from "./planner.store";
import { noteId, noteTitles, print, readText, withTasks } from "./task-cli";

// `relay event`: 캘린더의 일정을 보고 만들고 고친다. 계산은 @relay/core의 planner, 저장은 PlannerStore(또는 원격 서버)가 맡는다.

type Tools = { asciiJson: (value: unknown) => string; memoIndex: (config: Config) => Promise<MemoIndex> };
export type EventAccess = { events: () => Promise<EventList>; apply: (batch: EventBatch) => Promise<PlannerApplied> };

/** 로컬 저장소나 원격 서버의 캘린더를 열어 한 가지 일을 한다. 봇의 차례에서는 그 봇에게서 제외한 일정이 없고, 있는 일정을 바꾸려면 그 권한이 있어야 한다. */
export async function withEvents<T>(config: Config, write: boolean, action: (access: EventAccess) => Promise<T>): Promise<T> {
  const guard = turnGuard(config);
  const seen = (access: EventAccess): EventAccess => (guard ? {
    events: async () => { const all = await access.events(); return { ...all, items: guard.only("event", all.items) }; },
    apply: async (batch) => { guard.batch("event", (await access.events()).items, batch); return access.apply(batch); },
  } : access);
  if (config.mode === "remote") {
    const client = new RemoteClient(config, 30_000);
    return action(seen({ events: () => client.json<EventList>("/api/v1/events"), apply: (batch) => client.json<PlannerApplied>("/api/v1/events", batch) }));
  }
  const db = openDatabase(config, !write);
  try {
    const store = new PlannerStore(db);
    return await action(seen({ events: async () => store.events(), apply: async (batch) => store.applyEvents(parseEventBatch(batch)) }));
  } finally { db.close(); }
}

/** 전체 ID나 겹치지 않는 앞부분(6자 이상)으로 일정을 찾는다. */
export function resolveEvent(events: readonly CalendarEvent[], raw: string): CalendarEvent {
  const wanted = raw.trim(), exact = events.find((event) => event.id === wanted);
  if (exact) return exact;
  const matches = wanted.length >= 6 ? events.filter((event) => event.id.startsWith(wanted)) : [];
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new RelayError("INVALID_ARGUMENT", `‘${wanted}’로 시작하는 일정이 여럿입니다. 더 긴 ID로 지정하세요.`, 2, 400, { matches: matches.slice(0, 20).map((event) => ({ id: event.id, title: event.title })) });
  throw new RelayError("NOT_FOUND", `일정을 찾을 수 없습니다: ${wanted}. relay event list로 확인하세요.`, 3, 404);
}

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const pad = (value: number) => String(value).padStart(2, "0");
const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const shift = (key: string, days: number) => { const [year, month, day] = key.split("-").map(Number); return dayKey(new Date(year!, month! - 1, day! + days)); };
const dayName = (key: string) => { const [year, month, day] = key.split("-").map(Number); return `${key} (${WEEK[new Date(year!, month! - 1, day!).getDay()]})`; };
const clock = (at: string) => at.slice(11);
export const eventLabel = (event: Pick<CalendarEvent, "title">) => event.title.trim() || "제목 없는 일정";

/** 일정의 때: 종일이면 날짜만, 아니면 시각까지. 하루를 넘으면 끝 날짜도 적는다. */
export function eventWhen(event: Pick<CalendarEvent, "allDay" | "start" | "end">): string {
  const { first, last } = eventDays(event);
  if (event.allDay) return first === last ? `${dayName(first)} 종일` : `${dayName(first)} ~ ${dayName(last)} 종일`;
  return first === last ? `${dayName(first)} ${clock(event.start)}~${clock(event.end)}` : `${dayName(first)} ${clock(event.start)} ~ ${dayName(last)} ${clock(event.end)}`;
}

function listText(items: CalendarEvent[], from: string, to: string): string {
  if (!items.length) return `${from} ~ ${to} 사이의 일정이 없습니다. 다른 기간은 relay event list --from <날짜> --to <날짜>로 봅니다.`;
  return [`Relay 캘린더 · ${from} ~ ${to} · ${items.length}개`, "", ...items.map((event) => `- ${eventWhen(event)} · ${eventLabel(event)} · ID: ${event.id}`),
    "", "읽기: relay event show <ID> · 새 일정: relay event add <제목> --start <날짜|날짜T시각>"].join("\n");
}

function showText(event: CalendarEvent, titles: Map<string, string>): string {
  const lines = [`# ${eventLabel(event)}`, "", `- ID: ${event.id}`, `- 때: ${eventWhen(event)}`];
  if (event.memo.trim()) lines.push("", "## 메모", "", event.memo.trim());
  if (event.attachments.length) lines.push("", "## 첨부", "", ...event.attachments.map((item) => (item.kind === "note"
    ? `- 메모: ${titles.get(item.id) ?? "메모"} · 메모 ID: ${item.id} (relay memo --find ${item.id.slice(0, 8)})`
    : `- Task: ${titles.get(item.id) ?? "Task"} · Task ID: ${item.id} (relay task show ${item.id.slice(0, 8)})`)));
  return lines.join("\n");
}

type Fields = { start?: string; end?: string; memo?: string; memoFile?: string; color?: string };
const withFields = (command: Command) => command
  .option("--end <when>", "끝. 시작과 같은 꼴이며 그 날·그 시각을 포함함 (생략: 종일은 하루, 시간 일정은 한 시간)")
  .option("--memo <text>", "메모").option("--memo-file <path>", "메모를 UTF-8 파일에서 읽음 (-는 표준 입력)")
  .option("--color <color>", `색: ${EVENT_COLORS.join(" | ")}`);
const collect = (value: string, list: string[]) => [...list, value];

function timeOf(raw: string, name: string): { allDay: boolean; at: string } {
  const at = raw.trim().replace(" ", "T");
  if (isDate(at)) return { allDay: true, at };
  if (isDateTime(at)) return { allDay: false, at };
  return invalid(`${name}: 종일이면 2026-01-31, 시각이 있으면 2026-01-31T14:30처럼 적으세요.`);
}
/** 벽시계 시각끼리의 계산. 시간대를 지니지 않은 글이라 UTC로 읽어 더하고 뺀다. */
const ms = (at: string) => Date.parse(`${at.length === 10 ? `${at}T00:00` : at}:00Z`);
const after = (at: string, span: number) => new Date(ms(at) + span).toISOString().slice(0, at.length === 10 ? 10 : 16);

/** 준 값으로 때를 정한다. 시작만 옮기면 길이를 지킨다. */
function spanOf(o: Fields, before: CalendarEvent | null): Pick<CalendarEvent, "allDay" | "start" | "end"> {
  const start = o.start === undefined ? { allDay: before!.allDay, at: before!.start } : timeOf(o.start, "--start");
  const fallback = () => (before && before.allDay === start.allDay ? after(start.at, ms(before.end) - ms(before.start)) : start.allDay ? start.at : after(start.at, 60 * 60_000));
  const end = o.end === undefined ? { allDay: start.allDay, at: fallback() } : timeOf(o.end, "--end");
  if (end.allDay !== start.allDay) invalid("--start와 --end는 둘 다 날짜이거나 둘 다 시각이어야 합니다.");
  if (end.at < start.at) invalid("끝이 시작보다 앞일 수 없습니다.");
  return { allDay: start.allDay, start: start.at, end: end.at };
}
const memoOf = (o: Fields) => {
  if (o.memo !== undefined && o.memoFile !== undefined) invalid("--memo와 --memo-file 중 하나만 지정하세요.");
  return o.memoFile !== undefined ? readText(o.memoFile, "메모 파일").replace(/\s+$/, "") : o.memo;
};
const colorOf = (value: string | undefined): EventColor | undefined => {
  if (value !== undefined && !(EVENT_COLORS as readonly string[]).includes(value)) invalid(`--color: ${EVENT_COLORS.join(" | ")} 중 하나를 입력하세요.`);
  return value as EventColor | undefined;
};

export function eventCommands(program: Command, tools: Tools) {
  const event = program.command("event").description("캘린더의 일정 보기·만들기·고치기·지우기").action((_o: unknown, c: Command) => list({}, c));

  async function list(o: { from?: string; to?: string; days?: string }, c: Command) {
    const days = o.days === undefined ? 30 : Number(o.days);
    if (!Number.isInteger(days) || days < 1 || days > 3660) invalid("--days: 1~3660 사이의 정수를 입력하세요.");
    for (const [name, value] of [["--from", o.from], ["--to", o.to]] as const) if (value !== undefined && !isDate(value)) invalid(`${name}: 2026-01-31처럼 날짜를 적으세요.`);
    const from = o.from ?? (o.to ? shift(o.to, 1 - days) : dayKey(new Date())), to = o.to ?? shift(from, days - 1);
    if (to < from) invalid("--to가 --from보다 앞일 수 없습니다.");
    const data = await withEvents(loadConfig(c.optsWithGlobals().dataDir), false, (access) => access.events());
    const items = filterEvents(data.items, { from, to }).sort(compareEvents);
    print(c, tools, { schemaVersion: 1, revision: data.revision, from, to, total: items.length, items }, listText(items, from, to));
  }
  event.command("list").description("기간에 걸친 일정 (기본: 오늘부터 30일)")
    .option("--from <date>", "첫 날 (YYYY-MM-DD)").option("--to <date>", "마지막 날 (YYYY-MM-DD)").option("--days <n>", "날 수 (기본 30)")
    .action(list);

  /** 첨부한 메모와 Task의 제목. 읽지 못하면 ID만 보인다. */
  async function titlesOf(config: Config, item: CalendarEvent): Promise<Map<string, string>> {
    const of = (kind: EventAttachment["kind"]) => item.attachments.filter((one) => one.kind === kind).map((one) => one.id);
    const titles = await noteTitles(tools, config, of("note")), tasks = of("task");
    if (tasks.length) try { for (const task of (await withTasks(config, false, (access) => access.tasks())).items) if (tasks.includes(task.id)) titles.set(task.id, task.title.trim() || "제목 없는 Task"); } catch { /* 제목이 없어도 일정은 보인다 */ }
    return titles;
  }
  /** 첨부할 자료의 ID를 실제 항목으로 확인한다. */
  async function attachmentsOf(config: Config, notes: string[], tasks: string[]): Promise<EventAttachment[]> {
    const index = notes.length ? await tools.memoIndex(config) : null, all = tasks.length ? (await withTasks(config, false, (access) => access.tasks())).items : [];
    return [...notes.map((raw) => ({ kind: "note" as const, id: noteId(index!, raw, "--note") })), ...tasks.map((raw) => ({ kind: "task" as const, id: resolveTask(all, raw).id }))];
  }

  event.command("show <id>").description("일정 하나의 때·메모·첨부")
    .action(async (id: string, _o: unknown, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const item = resolveEvent((await withEvents(config, false, (access) => access.events())).items, id);
      print(c, tools, { schemaVersion: 1, item }, showText(item, await titlesOf(config, item)));
    });

  withFields(event.command("add <title...>").description("일정 하나를 만듦")
    .requiredOption("--start <when>", "시작. 종일이면 2026-01-31, 시각이 있으면 2026-01-31T14:30"))
    .option("--note <id>", "첨부할 메모 ID (여러 번)", collect, []).option("--task <id>", "첨부할 Task ID (여러 번)", collect, [])
    .action(async (words: string[], o: Fields & { note: string[]; task: string[] }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir), now = Date.now(), title = words.join(" ").trim();
      if (!title) invalid("제목을 입력하세요.");
      const item = parseEvent({ id: crypto.randomUUID(), title, ...spanOf(o, null), memo: memoOf(o) ?? "", color: colorOf(o.color) ?? "blue", attachments: await attachmentsOf(config, o.note, o.task), createdAt: now, updatedAt: now }, "event", now);
      const { revision } = await withEvents(config, true, (access) => access.apply({ upserts: [item], deletes: [] }));
      print(c, tools, { schemaVersion: 1, revision, item }, `일정을 만들었습니다: ${eventLabel(item)} · ${eventWhen(item)} · ID: ${item.id}`);
    });

  withFields(event.command("update <id>").description("일정을 고침. 준 것만 바꾸고, 시작만 옮기면 길이는 그대로 둠")
    .option("--title <title>", "제목").option("--start <when>", "시작. 종일이면 2026-01-31, 시각이 있으면 2026-01-31T14:30"))
    .option("--add-note <id>", "메모 첨부 (여러 번)", collect, []).option("--remove-note <id>", "메모 첨부를 뺌 (여러 번)", collect, [])
    .option("--add-task <id>", "Task 첨부 (여러 번)", collect, []).option("--remove-task <id>", "Task 첨부를 뺌 (여러 번)", collect, [])
    .action(async (id: string, o: Fields & { title?: string; addNote: string[]; removeNote: string[]; addTask: string[]; removeTask: string[] }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir), added = await attachmentsOf(config, o.addNote, o.addTask), memo = memoOf(o), color = colorOf(o.color);
      const result = await withEvents(config, true, async (access) => {
        const before = resolveEvent((await access.events()).items, id);
        const gone = (item: EventAttachment) => (item.kind === "note" ? o.removeNote : o.removeTask).some((raw) => item.id === raw.trim() || (raw.trim().length >= 6 && item.id.startsWith(raw.trim())));
        const item = parseEvent({ ...before, ...(o.title !== undefined ? { title: o.title.trim() } : {}), ...(o.start !== undefined || o.end !== undefined ? spanOf(o, before) : {}), ...(memo !== undefined ? { memo } : {}), ...(color ? { color } : {}),
          attachments: [...before.attachments.filter((one) => !gone(one)), ...added], updatedAt: Date.now() }, "event", Date.now());
        return { ...(await access.apply({ upserts: [item], deletes: [] })), item };
      });
      print(c, tools, { schemaVersion: 1, revision: result.revision, item: result.item }, `일정을 고쳤습니다: ${eventLabel(result.item)} · ${eventWhen(result.item)} · ID: ${result.item.id}`);
    });

  event.command("delete <id>").description("일정 하나를 지움 (사용자가 분명히 요청할 때만)")
    .action(async (id: string, _o: unknown, c: Command) => {
      const result = await withEvents(loadConfig(c.optsWithGlobals().dataDir), true, async (access) => {
        const item = resolveEvent((await access.events()).items, id);
        return { ...(await access.apply({ upserts: [], deletes: [item.id] })), item };
      });
      print(c, tools, { schemaVersion: 1, revision: result.revision, deleted: result.item.id }, `일정을 지웠습니다: ${eventLabel(result.item)}`);
    });
}
