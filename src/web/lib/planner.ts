import { trackedWrite } from "./write-receipts";
import { create } from "zustand";
import { placeOnBoard, removeFromBoard, TASK_AGENTS, TASK_LOG_LABELS, TASK_STATUS_LABELS, type CalendarEvent, type Task, type TaskLog, type TaskProvider, type TaskStatus } from "@relay/core";
import { onIntent, openApp, whenReady } from "./app-intent";
import { holdUpdate } from "./hold";
import { openNote, useNotes, labelOf as noteLabel } from "./notes";
import { pendingBox } from "./pending-box";
import { navigate, sessionUrl } from "./store";

/* 일정 관리(Tasks · 업무 보드 · 캘린더)의 화면 상태. 내용은 Relay 저장소에 두고 `/api/v1/tasks`·`/api/v1/events`로 읽고 쓴다.
   고치면 화면에 바로 보이고 0.3초 모아 보낸다. 보내지 못한 변경은 이 브라우저에 남겨 두었다가 연결되면 다시 보낸다(메모 앱과 같은 규칙). */

export type { CalendarEvent, Task, TaskLog, TaskProvider, TaskStatus };
export { TASK_AGENTS, TASK_LOG_LABELS, TASK_STATUS_LABELS };
const TASKS_API = "/api/v1/tasks";
const EVENTS_API = "/api/v1/events";
const PENDING_KEY = "relay-planner-pending-v1";
const SAVE_DELAY = 300;
const POLL_MS = 3000;

export type PlannerSync = "saved" | "saving" | "offline" | "rejected";
/** 업무 보드가 보는 범위. 빈 글이면 전부다. bundle은 업무 묶음 열쇠(`design:<메모 ID>` · `blueprint:<ID>`). */
export type BoardScope = { project: string; bundle: string };
/** 지운 뒤 잠시 되살릴 수 있는 항목 */
export type PlannerTrash = { kind: "task"; item: Task; at: number } | { kind: "event"; item: CalendarEvent; at: number };

interface PlannerState {
  tasks: Record<string, Task>;
  events: Record<string, CalendarEvent>;
  status: "loading" | "ready" | "error";
  sync: PlannerSync;
  /** Tasks 창에서 고른 Task */
  selectedTask: string | null;
  trash: PlannerTrash | null;
  boardScope: BoardScope;
  setBoardScope: (patch: Partial<BoardScope>) => void;
  selectTask: (id: string | null) => void;
  createTask: (init?: Partial<Omit<Task, "id">>) => string;
  updateTask: (id: string, patch: Partial<Omit<Task, "id" | "createdAt">>) => void;
  /** 상태만 바꾼다. 완료로 바꾸면 완료 시각을 남기고, 보드에 있으면 그 칸 맨 아래로 간다. */
  setTaskStatus: (id: string, status: TaskStatus) => void;
  removeTask: (id: string) => void;
  /** 업무 보드의 status 칸 index 자리에 놓는다(null이면 맨 아래). */
  placeTask: (id: string, status: TaskStatus, index: number | null) => void;
  unboardTask: (id: string) => void;
  /** 완료 칸을 비운다(Task는 Tasks에 남는다). */
  clearDone: () => void;
  createEvent: (init: Omit<CalendarEvent, "id" | "createdAt" | "updatedAt">) => string;
  updateEvent: (id: string, patch: Partial<Omit<CalendarEvent, "id" | "createdAt">>) => void;
  removeEvent: (id: string) => void;
  undoRemove: () => void;
  dismissTrash: () => void;
}

type Entry<T> = { value: T | null; stamp: number };
const pending = { tasks: new Map<string, Entry<Task>>(), events: new Map<string, Entry<CalendarEvent>>() };
const server = { tasks: {} as Record<string, Task>, events: {} as Record<string, CalendarEvent> };
let stamp = 0;
let revision = -1;
let flushing = false;
let polling = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 3000;

const newId = () => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

type Saved = Record<string, unknown>;
/** 보내지 못한 변경을 남기는 자리. 열쇠는 `tasks:<id>`·`events:<id>`이고, 지운 항목의 값은 null이다. */
const box = pendingBox<unknown>(PENDING_KEY, {
  parse: (value) => {
    const raw = value as { tasks?: Saved; events?: Saved } | null;
    return (["tasks", "events"] as const).flatMap((kind) => Object.entries(raw?.[kind] ?? {}).map(([id, item]) => [`${kind}:${id}`, item] as const));
  },
  format: (entries) => {
    const result: { tasks: Saved; events: Saved } = { tasks: {}, events: {} };
    for (const [key, value] of entries) { const at = key.indexOf(":"); result[key.slice(0, at) as "tasks" | "events"][key.slice(at + 1)] = value; }
    return result;
  },
});
/** 남아 있던 변경을 이 창의 것으로 받는다. 이 창에서 고친 항목은 이 창의 것이 이긴다. */
function adopt(entries: Iterable<readonly [string, unknown]>) {
  let found = false;
  for (const [key, value] of entries) {
    const at = key.indexOf(":");
    const map = pending[key.slice(0, at) as "tasks" | "events"] as Map<string, Entry<unknown>>;
    const id = key.slice(at + 1);
    if (map.has(id)) continue;
    map.set(id, { value, stamp: ++stamp });
    found = true;
  }
  return found;
}
const writePending = () => box.write(new Map<string, unknown>([
  ...[...pending.tasks].map(([id, entry]) => [`tasks:${id}`, entry.value] as const), ...[...pending.events].map(([id, entry]) => [`events:${id}`, entry.value] as const)]));
const hasPending = () => pending.tasks.size > 0 || pending.events.size > 0;
holdUpdate(() => hasPending() && usePlanner.getState().sync !== "rejected" && "저장 중인 업무나 일정이 있습니다");
const overlay = <T,>(base: Record<string, T>, changes: Map<string, Entry<T>>) => {
  const result = { ...base };
  for (const [id, entry] of changes) { if (entry.value === null) delete result[id]; else result[id] = entry.value; }
  return result;
};
const refresh = () => usePlanner.setState({ tasks: overlay(server.tasks, pending.tasks), events: overlay(server.events, pending.events) });
const setSync = (sync: PlannerSync) => { if (usePlanner.getState().sync !== sync) usePlanner.setState({ sync }); };

function queueTasks(items: Task[]) {
  for (const task of items) pending.tasks.set(task.id, { value: task, stamp: ++stamp });
  refresh(); writePending(); schedule();
}
function queueEvent(id: string, value: CalendarEvent | null) {
  pending.events.set(id, { value, stamp: ++stamp });
  refresh(); writePending(); schedule();
}
function schedule(delay = SAVE_DELAY) {
  if (usePlanner.getState().sync === "rejected") setSync("saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), delay);
}

class Rejected extends Error {}
/** 한 종류의 변경을 묶어 보낸다. 보내는 사이 다시 고친 항목은 남겨 두었다가 다음에 보낸다. */
async function send<T>(url: string, map: Map<string, Entry<T>>, base: Record<string, T>) {
  const sent = [...map];
  if (!sent.length) return null;
  const response = await trackedWrite(url, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ upserts: sent.filter(([, entry]) => entry.value !== null).map(([, entry]) => entry.value), deletes: sent.filter(([, entry]) => entry.value === null).map(([id]) => id) }) });
  if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
    // 받지 않는 변경은 버려 다른 변경이 막히지 않게 한다. 화면은 서버 목록으로 돌아간다.
    for (const [id, entry] of sent) if (map.get(id)?.stamp === entry.stamp) map.delete(id);
    throw new Rejected(String(response.status));
  }
  if (!response.ok) throw new Error(String(response.status));
  const data = await response.json() as { revision: number };
  for (const [id, entry] of sent) {
    if (entry.value === null) delete base[id]; else base[id] = entry.value;
    if (map.get(id)?.stamp === entry.stamp) map.delete(id);
  }
  return data.revision;
}

/** 모아 둔 변경을 서버에 보낸다. */
export async function flush() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (flushing || usePlanner.getState().status !== "ready" || !hasPending()) return;
  flushing = true;
  setSync("saving");
  let retry = false, rejected = false, missed = false;
  try {
    for (const [url, map, base] of [[TASKS_API, pending.tasks, server.tasks], [EVENTS_API, pending.events, server.events]] as const) {
      try {
        const next = await send(url, map as Map<string, Entry<unknown>>, base as Record<string, unknown>);
        if (next !== null) { missed ||= next !== revision + 1; revision = next; }
      } catch (error) {
        if (!(error instanceof Rejected)) throw error;
        rejected = true; missed = true;
      }
    }
    retryDelay = 3000;
    setSync(rejected ? "rejected" : hasPending() ? "saving" : "saved");
  } catch {
    setSync("offline");
    retry = true;
  } finally {
    flushing = false;
    writePending();
    refresh();
    if (retry) { schedule(retryDelay); retryDelay = Math.min(retryDelay * 2, 30000); setSync("offline"); }
    else if (hasPending()) schedule();
    if (missed) void poll(true);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 서버 목록을 반영한다. 내용이 같은 항목은 이전 객체를 다시 써서 화면이 다시 그리지 않게 한다. */
function applyRemote(tasks: Task[], events: CalendarEvent[]) {
  const keep = <T extends { id: string }>(list: T[], previous: Record<string, T>) =>
    Object.fromEntries(list.map((item) => [item.id, previous[item.id] && same(previous[item.id], item) ? previous[item.id]! : item]));
  // 옛 서버는 설계·블루프린트·작업 기록을 모른다. 빠진 필드를 빈 값으로 채워 화면이 같은 모양으로 읽게 한다.
  server.tasks = keep(tasks.map((task) => ({ ...task, design: task.design ?? null, blueprint: task.blueprint ?? null, log: task.log ?? [] })), server.tasks);
  server.events = keep(events, server.events);
  refresh();
  // 목록을 기다리던 쪽이 방금 고른 Task(whenReady)를 잃지 않게, 목록을 바꾼 뒤의 것을 본다.
  const { tasks: now, selectedTask } = usePlanner.getState();
  usePlanner.setState({ status: "ready", selectedTask: selectedTask && now[selectedTask] ? selectedTask : null });
}

/** 저장 번호가 바뀌었을 때만 목록을 다시 받는다. Task와 일정은 같은 번호를 쓴다. */
export const refreshPlanner = () => poll(true);
async function poll(force = false) {
  if (polling || flushing || (!force && document.hidden)) return;
  polling = true;
  try {
    const head = await fetch(TASKS_API, { cache: "no-store", headers: revision >= 0 && !force ? { "If-None-Match": `"${revision}"` } : {} });
    if (head.status === 304) return;
    if (!head.ok) throw new Error(String(head.status));
    const tasks = await head.json() as { revision: number; items: Task[] };
    const events = await fetch(EVENTS_API, { cache: "no-store" });
    if (!events.ok) throw new Error(String(events.status));
    const eventList = await events.json() as { revision: number; items: CalendarEvent[] };
    if (flushing || tasks.revision < revision) return;
    revision = Math.max(tasks.revision, eventList.revision);
    applyRemote(tasks.items, eventList.items);
  } catch {
    if (usePlanner.getState().status === "loading") usePlanner.setState({ status: "error" });
  } finally { polling = false; }
}

const freshTask = (init: Partial<Omit<Task, "id">> = {}): Task => {
  const now = Date.now();
  return { id: newId(), title: "", project: "", memo: "", provider: null, status: "todo", board: false, position: null, notes: [], design: null, blueprint: null, log: [], createdAt: now, updatedAt: now,
    completedAt: null, ...init };
};

export const usePlanner = create<PlannerState>((set, get) => ({
  tasks: {}, events: {}, status: "loading", sync: "saved", selectedTask: null, trash: null,
  boardScope: { project: "", bundle: "" },
  setBoardScope: (patch) => set({ boardScope: { ...get().boardScope, ...patch } }),
  selectTask: (id) => set({ selectedTask: id }),
  createTask: (init) => {
    const task = freshTask(init);
    if (task.status === "done") task.completedAt = task.createdAt;
    if (task.board) {
      // 보드에 바로 만들면 그 칸 맨 아래에 놓는다.
      const placed = placeOnBoard([...Object.values(get().tasks), { ...task, board: false }], task.id, task.status, null, task.createdAt);
      queueTasks(placed);
    } else queueTasks([task]);
    return task.id;
  },
  updateTask: (id, patch) => {
    const task = get().tasks[id];
    if (!task) return;
    queueTasks([{ ...task, ...patch, updatedAt: Date.now() }]);
  },
  setTaskStatus: (id, status) => {
    const task = get().tasks[id];
    if (!task || task.status === status) return;
    if (task.board) { queueTasks(placeOnBoard(Object.values(get().tasks), id, status, null)); return; }
    const now = Date.now();
    queueTasks([{ ...task, status, completedAt: status === "done" ? now : null, updatedAt: now }]);
  },
  removeTask: (id) => {
    const task = get().tasks[id];
    if (!task) return;
    pending.tasks.set(id, { value: null, stamp: ++stamp });
    refresh(); writePending(); schedule();
    set({ trash: { kind: "task", item: task, at: Date.now() }, selectedTask: get().selectedTask === id ? null : get().selectedTask });
  },
  placeTask: (id, status, index) => queueTasks(placeOnBoard(Object.values(get().tasks), id, status, index)),
  unboardTask: (id) => queueTasks(removeFromBoard(Object.values(get().tasks), id)),
  clearDone: () => {
    const now = Date.now();
    queueTasks(Object.values(get().tasks).filter((task) => task.board && task.status === "done").map((task) => ({ ...task, board: false, position: null, updatedAt: now })));
  },
  createEvent: (init) => {
    const now = Date.now();
    const event: CalendarEvent = { ...init, id: newId(), createdAt: now, updatedAt: now };
    queueEvent(event.id, event);
    return event.id;
  },
  updateEvent: (id, patch) => {
    const event = get().events[id];
    if (event) queueEvent(id, { ...event, ...patch, updatedAt: Date.now() });
  },
  removeEvent: (id) => {
    const event = get().events[id];
    if (!event) return;
    queueEvent(id, null);
    set({ trash: { kind: "event", item: event, at: Date.now() } });
  },
  undoRemove: () => {
    const trash = get().trash;
    if (!trash) return;
    if (trash.kind === "task") queueTasks([{ ...trash.item, updatedAt: Date.now() }]);
    else queueEvent(trash.item.id, { ...trash.item, updatedAt: Date.now() });
    set({ trash: null, ...(trash.kind === "task" ? { selectedTask: trash.item.id } : {}) });
  },
  dismissTrash: () => set({ trash: null }),
}));

// ── 이름과 다른 앱 열기 ───────────────────────────────────

export const taskLabel = (task: Pick<Task, "title">) => task.title.trim() || "제목 없는 Task";
export const eventLabel = (event: Pick<CalendarEvent, "title">) => event.title.trim() || "새 일정";
export const agentLabel = (provider: TaskProvider | null) => (provider ? TASK_AGENTS[provider].label : "지정 안 함");
export const providerIcon = (provider: string) => `/icons/providers/${provider}.png`;
export const PROVIDER_ORDER: TaskProvider[] = ["anthropic", "openai", "xai", "cursor", "google"];

/** 메모 이름. 지워졌거나 아직 받지 못한 메모면 null이다. */
export function noteTitle(id: string) {
  const item = useNotes.getState().items[id];
  return item?.kind === "note" ? noteLabel(item) : null;
}

export { openNote };
/** Tasks 앱에서 그 Task를 고른다. */
export const openTask = (id: string) => openApp("tasks", { id });
onIntent("tasks", ({ id }) => whenReady(usePlanner, (state) => Boolean(state.tasks[id]), () => usePlanner.getState().selectTask(id)));
/** 업무 보드를 그 범위(프로젝트·업무 묶음)로 좁혀 연다. */
export const openBoard = (scope: Partial<BoardScope> = {}) => openApp("board", { project: "", bundle: "", ...scope });
onIntent("board", (scope) => usePlanner.getState().setBoardScope(scope));

// ── 업무 묶음: 설계 메모 하나에서 쪼갠 Task들, 블루프린트 하나에서 나온 Task들 ──

export type Bundle = { key: string; kind: "design" | "blueprint"; id: string; total: number; done: number; latest: number };
export const bundleKey = (kind: Bundle["kind"], id: string) => `${kind}:${id}`;
export const inBundle = (task: Pick<Task, "design" | "blueprint">, key: string) =>
  !key || (task.design !== null && key === bundleKey("design", task.design)) || (task.blueprint !== null && key === bundleKey("blueprint", task.blueprint));
/** Task에 적힌 설계 메모·블루프린트를 묶음으로 센다. 최근에 고친 묶음이 앞에 온다. */
export function bundlesOf(tasks: readonly Task[]): Bundle[] {
  const map = new Map<string, Bundle>();
  for (const task of tasks) {
    for (const [kind, id] of [["design", task.design], ["blueprint", task.blueprint]] as const) {
      if (!id) continue;
      const key = bundleKey(kind, id);
      const bundle = map.get(key) ?? { key, kind, id, total: 0, done: 0, latest: 0 };
      bundle.total++;
      if (task.status === "done") bundle.done++;
      bundle.latest = Math.max(bundle.latest, task.updatedAt);
      map.set(key, bundle);
    }
  }
  return [...map.values()].sort((a, b) => b.latest - a.latest);
}
/** 가장 최근 작업 기록 한 건 */
export const lastLog = (task: Pick<Task, "log">): TaskLog | null => task.log.at(-1) ?? null;

/** 세션 창에서 그 세션 상세를 연다. */
export const openSession = (id: string) => openApp("sessions", { id });
onIntent("sessions", ({ id }) => navigate(sessionUrl(id)));

/** 에이전트에게 붙여 넣을 지시문. 에이전트는 설계·첨부 메모를 `relay memo --find`로 읽고, `relay task` 명령으로 시작과 완료를 남긴다(relay-task 스킬). */
export function taskPrompt(task: Task) {
  const ref = task.id.slice(0, 8);
  const lines = [`Relay Task를 처리해 주세요. Task ID: ${task.id}`, "", `제목: ${taskLabel(task)}`];
  if (task.project.trim()) lines.push(`프로젝트: ${task.project.trim()}`);
  if (task.provider) lines.push(`담당 에이전트: ${TASK_AGENTS[task.provider].label} (${TASK_AGENTS[task.provider].company})`);
  lines.push(`상태: ${TASK_STATUS_LABELS[task.status]}`);
  if (task.memo.trim()) lines.push("", "내용:", task.memo.trim());
  if (task.design) lines.push("", `설계 메모(먼저 읽으세요): ${noteTitle(task.design) ?? "메모"} · 메모 ID: ${task.design}`);
  if (task.blueprint) lines.push(...(task.design ? [] : [""]), `블루프린트: relay blueprint ${task.blueprint}`);
  if (task.notes.length) {
    lines.push("", "첨부 메모(relay memo --find <ID>로 읽으세요):");
    for (const id of task.notes) lines.push(`- ${noteTitle(id) ?? "메모"} · 메모 ID: ${id}`);
  }
  lines.push("", "진행은 Relay CLI로 남겨 주세요(relay-task 스킬):",
    `- 읽기: relay task show ${ref}`,
    `- 시작: relay task start ${ref}`,
    `- 끝나면: relay task done ${ref} --result "<결과 한 줄>" (사람의 확인이 필요하면 done 대신 review)`);
  return lines.join("\n");
}

// ── 날짜 ───────────────────────────────────────────────────

const pad = (value: number) => String(value).padStart(2, "0");
/** 이 컴퓨터 시간대의 날짜(YYYY-MM-DD) */
export const dateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const todayKey = () => dateKey(new Date());
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
/** YYYY-MM-DD를 이 컴퓨터의 자정 Date로 */
export const parseDate = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));

// ── 시작 ───────────────────────────────────────────────────

adopt(box.take());
refresh();
async function start() {
  await poll(true);
  if (usePlanner.getState().status !== "ready") { setTimeout(() => void start(), 3000); return; }
  if (hasPending()) schedule(0);
  setInterval(() => void poll(), POLL_MS);
}
function leaveNow() {
  writePending();
  if (hasPending()) box.leave();
  if (!hasPending() || usePlanner.getState().status !== "ready") return;
  const body = (map: Map<string, Entry<unknown>>) => JSON.stringify({ upserts: [...map.values()].filter((entry) => entry.value !== null).map((entry) => entry.value),
    deletes: [...map].filter(([, entry]) => entry.value === null).map(([id]) => id) });
  for (const [url, map] of [[TASKS_API, pending.tasks], [EVENTS_API, pending.events]] as const) {
    if (!map.size) continue;
    const text = body(map as Map<string, Entry<unknown>>);
    if (text.length < 60_000) void trackedWrite(url, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: text }).catch(() => {});
  }
}
window.addEventListener("pagehide", leaveNow);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void flush(); else void poll(); });
// 변경을 다 보내지 못하고 닫힌 창이 있으면 이 창이 이어받아 보낸다.
box.onLeft((left) => { if (adopt(left)) { refresh(); schedule(0); } });
void start();
