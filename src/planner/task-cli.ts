import { readFileSync } from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { boardView, filterTasks, nextTask, parseTask, parseTaskBatch, parseTaskPlan, planTasks, resolveBlueprint, resolveTask, shortBlueprintRefs, stepTask, TASK_AGENTS, TASK_LOG_LABELS,
  TASK_PROVIDERS, TASK_STATUS_LABELS, TASK_STATUSES, taskProgress, type BoardAction, type BoardApplied, type BoardView, type ChatRoomLinked, type PlannerApplied, type Task, type TaskActor,
  type TaskBatch, type TaskFilter, type TaskList, type TaskLogKind, type TaskProvider, type TaskStatus } from "@relay/core";
import { loadConfig, type Config } from "../config";
import { openDatabase } from "../db/database";
import { invalid, RelayError } from "../errors";
import { loadBlueprints } from "../blueprint/blueprint-cli";
import { turnGuard, type MaterialGuard } from "../bots/native/materials";
import { noteTouches } from "../bots/native/touches";
import { agendaLinkLines, agendasOf } from "../chat/agenda-links";
import type { MemoIndex } from "../notes/memo";
import { RemoteClient } from "../remote/client";
import { PlannerStore } from "./planner.store";

// `relay task`·`relay board`: 에이전트가 설계 하나를 Task로 쪼개 등록하고, 업무 보드에서 하나씩 시작해 끝낸다.
// 저장은 이미 있는 Tasks·보드 저장 경로만 쓰고, 상태 전이는 공용 코어의 함수가 계산한다(화면과 같은 규칙). 쓰는 법은 relay-task 스킬에 있다.

export type Tools = { asciiJson: (value: unknown) => string; memoIndex: (config: Config) => Promise<MemoIndex> };
export type Access = { tasks: () => Promise<TaskList>; apply: (batch: TaskBatch) => Promise<PlannerApplied>; board: (action: BoardAction) => Promise<BoardApplied> };

/** 로컬 저장소나 원격 서버의 Tasks를 열어 한 가지 일을 한다. */
export async function withTasks<T>(config: Config, write: boolean, action: (access: Access) => Promise<T>): Promise<T> {
  const guard = turnGuard(config), seen = (access: Access) => (guard ? guardedTasks(access, guard, (moved) => noteTouches(config.dataDirectory, moved)) : access);
  if (config.mode === "remote") {
    const client = new RemoteClient(config, 30_000);
    // 옛 원격 서버는 설계·블루프린트·작업 기록을 모른다. 빠진 필드를 빈 값으로 채워 같은 모양으로 읽는다.
    const tasks = async () => { const list = await client.json<TaskList>("/api/v1/tasks"); return { ...list, items: list.items.map((item, index) => parseTask(item, `items[${index}]`, Date.now())) }; };
    return action(seen({ tasks, apply: (batch) => client.json<PlannerApplied>("/api/v1/tasks", batch),
      board: (act) => client.json<BoardApplied>("/api/v1/board", act) }));
  }
  const db = openDatabase(config, !write);
  try {
    const store = new PlannerStore(db);
    return await action(seen({ tasks: async () => store.tasks(), apply: async (batch) => store.applyTasks(parseTaskBatch(batch)), board: async (act) => store.applyBoard(act) }));
  } finally { db.close(); }
}

/** 봇의 차례에서 다루는 Task. 제외한 Task는 목록과 보드에 없고, 있는 Task의 내용·상태·자리·기록을 바꾸려면 고치기 권한이 있어야 한다. 이 명령이 만든 Task는 보드에 놓을 수 있다. */
function guardedTasks(access: Access, guard: MaterialGuard, moved: (tasks: { id: string; to: TaskStatus }[]) => void): Access {
  const made = new Set<string>();
  const gone = () => { throw new RelayError("NOT_FOUND", "Task를 찾을 수 없습니다.", 3, 404); };
  const board = async (action: BoardAction): Promise<BoardApplied> => {
    if (action.action === "clear-done") {
      guard.mayEdit("업무 보드");
      if (!guard.hides) return access.board(action);
      // 보이지 않는 Task는 그대로 둔다. 보이는 것만 하나씩 내린다.
      const all = await access.tasks(), view = boardView(all.items, all.revision), done = guard.only("task", view.columns.find((column) => column.status === "done")?.items ?? []);
      let last: BoardApplied = { schemaVersion: 1, revision: view.revision, changed: 0 };
      for (const task of done) last = await access.board({ action: "remove", id: task.id });
      return { ...last, changed: done.length };
    }
    if (guard.hidden("task", action.id)) gone();
    if (!made.has(action.id)) guard.mayEdit("업무 보드");
    if (action.action === "place") moved([{ id: action.id, to: action.status }]);
    if (action.action !== "place" || action.index === null || !guard.hides) return access.board(action);
    // 봇이 준 자리는 보이는 Task끼리의 순서다. 실제 칸의 자리로 바꾼다.
    const all = await access.tasks(), column = (boardView(all.items, all.revision).columns.find((item) => item.status === action.status)?.items ?? []).filter((item) => item.id !== action.id);
    const next = guard.only("task", column)[action.index];
    return access.board({ ...action, index: next ? column.indexOf(next) : column.length });
  };
  return {
    tasks: async () => { const all = await access.tasks(); return { ...all, items: guard.only("task", all.items) }; },
    apply: async (batch) => {
      const before = (await access.tasks()).items, known = new Set(before.map((item) => item.id));
      // 이 명령이 방금 만든 것은 이어서 다듬을 수 있다.
      guard.batch("task", before.filter((item) => !made.has(item.id)), batch);
      // 이벤트 예약이 자기 차례가 옮긴 Task로 다시 돌지 않게 적어 둔다. 저장보다 먼저 적어야 그사이 살펴도 가려진다.
      moved(batch.upserts.filter((item) => { const was = before.find((one) => one.id === item.id); return !was || was.status !== item.status || (item.board && !was.board); }).map((item) => ({ id: item.id, to: item.status })));
      const applied = await access.apply(batch);
      for (const item of batch.upserts) if (!known.has(item.id)) made.add(item.id);
      return applied;
    },
    board,
  };
}

const pad = (value: number) => String(value).padStart(2, "0");
const stamp = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const label = (task: Pick<Task, "title">) => task.title.trim() || "제목 없는 Task";
const agentName = (provider: TaskProvider | null) => (provider ? TASK_AGENTS[provider].label : "");
export const print = (command: Command, tools: Tools, data: unknown, text: string): void =>
  void process.stdout.write(command.optsWithGlobals().json ? `${tools.asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));

function statusOf(value: string | undefined, name: string, fallback: TaskStatus): TaskStatus {
  if (value === undefined) return fallback;
  if (!(TASK_STATUSES as readonly string[]).includes(value)) invalid(`${name}: ${TASK_STATUSES.join(" | ")} 중 하나를 입력하세요.`);
  return value as TaskStatus;
}
/** 담당 에이전트. none은 비운다. */
export function providerOf(value: string | undefined, name = "--provider"): TaskProvider | null | undefined {
  if (value === undefined) return undefined;
  if (value === "none" || value === "") return null;
  if (!(TASK_PROVIDERS as readonly string[]).includes(value)) invalid(`${name}: ${TASK_PROVIDERS.join(" | ")} | none 중 하나를 입력하세요.`);
  return value as TaskProvider;
}

/** 기록에 남길 세션. 준 값이 없으면 지금 호스트의 세션 환경 변수에서 읽는다(임의로 만들지 않는다). */
export function actorOf(o: { sessionId?: string; sessionProvider?: string }): TaskActor {
  if (o.sessionId?.trim()) return { provider: o.sessionProvider?.trim() || null, sessionId: o.sessionId.trim() };
  const hosts: Array<[string, string | undefined]> = [["anthropic", process.env.CLAUDE_CODE_SESSION_ID], ["openai", process.env.CODEX_THREAD_ID],
    ["xai", process.env.GROK_SESSION_ID], ["google", process.env.ANTIGRAVITY_CONVERSATION_ID]];
  const found = hosts.find(([, id]) => id?.trim());
  return found ? { provider: o.sessionProvider?.trim() || found[0], sessionId: found[1]!.trim() } : { provider: o.sessionProvider?.trim() || null, sessionId: null };
}
export const withActor = (command: Command) => command
  .option("--session-id <id>", "기록에 남길 Agent Session ID (없으면 호스트의 세션 환경 변수)")
  .option("--session-provider <provider>", "그 세션의 제공자: anthropic | openai | xai | cursor | google");

/** 글 파일이나 표준 입력(-)을 UTF-8로 읽는다. BOM과 Windows PowerShell의 UTF-16도 받는다. */
export function readText(file: string, what: string): string {
  let bytes: Uint8Array;
  try { bytes = readFileSync(file === "-" ? 0 : path.resolve(file)); } catch { throw new RelayError("FILE_NOT_FOUND", `${what}을(를) 읽을 수 없습니다: ${file}`, 3, 404); }
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? new TextDecoder("utf-16le").decode(bytes) : new TextDecoder("utf-8").decode(bytes);
  return text.replace(/^﻿/, "");
}

/** 이미 Task에 적힌 값(설계 메모·블루프린트 ID) 가운데서 앞부분으로 고른다. 하나로 정해지지 않으면 준 값을 그대로 쓴다. */
export function known(values: Array<string | null>, raw: string): string {
  const wanted = raw.trim();
  const set = [...new Set(values.filter((value): value is string => Boolean(value)))];
  if (set.includes(wanted)) return wanted;
  const matches = wanted.length >= 4 ? set.filter((value) => value.startsWith(wanted)) : [];
  return matches.length === 1 ? matches[0]! : wanted;
}
type FilterOptions = { status?: string; project?: string; design?: string; blueprint?: string; provider?: string; board?: boolean; inventory?: boolean };
async function filterOf(config: Config, o: FilterOptions, tasks: Task[]): Promise<TaskFilter> {
  if (o.board && o.inventory) invalid("--board와 --inventory는 함께 쓸 수 없습니다.");
  // 블루프린트는 슬러그로도 준다(전달받은 작업 절차 문단이 슬러그를 적는다). Task에 적힌 ID와 맞지 않을 때만 목록에서 찾는다.
  let blueprint = o.blueprint === undefined ? undefined : known(tasks.map((task) => task.blueprint), o.blueprint);
  if (blueprint !== undefined && !tasks.some((task) => task.blueprint === blueprint)) blueprint = await blueprintId(config, blueprint).catch(() => blueprint);
  const provider = o.provider === undefined ? undefined : o.provider === "none" ? "none" as const : providerOf(o.provider) ?? "none" as const;
  return {
    ...(o.status !== undefined ? { status: o.status.split(",").map((part) => statusOf(part.trim(), "--status", "todo")) } : {}),
    ...(o.project !== undefined ? { project: o.project } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(o.board ? { board: true } : o.inventory ? { board: false } : {}),
    ...(o.design !== undefined ? { design: known(tasks.map((task) => task.design), o.design) } : {}),
    ...(blueprint !== undefined ? { blueprint } : {}),
  };
}
const withFilter = (command: Command) => command
  .option("--project <name>", "프로젝트로 좁힘")
  .option("--design <id>", "설계 메모 ID로 좁힘 (한 업무 묶음)")
  .option("--blueprint <id>", "출처 블루프린트 ID로 좁힘")
  .option("--provider <provider>", `담당 에이전트로 좁힘: ${TASK_PROVIDERS.join(" | ")} | none`);

/** 메모 ID(앞부분도 받음)를 실제 메모로 확인한다. 폴더는 받지 않는다. */
export function noteId(index: MemoIndex, raw: string, name: string): string {
  const item = index.resolve(raw);
  if (item.kind !== "note") invalid(`${name}: 폴더가 아니라 메모 ID를 주세요.`);
  return item.id;
}
async function blueprintId(config: Config, raw: string): Promise<string> {
  return resolveBlueprint((await loadBlueprints(config)).items, raw).id;
}

type Shorts = Map<string, string>;
const shortsOf = (tasks: Task[]): Shorts => shortBlueprintRefs(tasks.map((task) => task.id));
const shortId = (shorts: Shorts, task: Task) => shorts.get(task.id) ?? task.id.slice(0, 8);
/** 목록의 한 줄: 제목 · 프로젝트 · 담당 · 자리 · ID */
const row = (task: Task, shorts: Shorts, withPlace = true) => [label(task), task.project.trim(), agentName(task.provider),
  withPlace ? (task.board ? "보드" : task.status === "done" ? "" : "인벤토리") : "", `ID: ${shortId(shorts, task)}`].filter(Boolean).join(" · ");
const byBoard = (a: Task, b: Task) => Number(b.board) - Number(a.board) || (a.position ?? Infinity) - (b.position ?? Infinity) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

function listText(items: Task[], all: Task[], hiddenDone: number): string {
  if (!items.length) return hiddenDone ? `조건에 맞는 진행 중 Task가 없습니다(완료 ${hiddenDone}개는 --all로 봅니다).` : "조건에 맞는 Task가 없습니다. relay task add <제목>이나 relay task plan <파일>로 등록합니다.";
  const shorts = shortsOf(all);
  const lines = [`Relay Tasks · ${items.length}개${hiddenDone ? ` (완료 ${hiddenDone}개는 --all)` : ""}`];
  for (const status of ["doing", "review", "todo", "done"] as const) {
    const group = items.filter((task) => task.status === status).sort(status === "done" ? (a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0) : byBoard);
    if (!group.length) continue;
    lines.push("", `[${TASK_STATUS_LABELS[status]}] ${group.length}개`, ...group.map((task) => `- ${row(task, shorts)}`));
  }
  lines.push("", "읽기: relay task show <ID> · 다음 할 일: relay task next · 시작: relay task start <ID>");
  return lines.join("\n");
}

export function logLine(entry: Task["log"][number]): string {
  const who = entry.sessionId ? ` · ${entry.provider ?? "세션"} ${entry.sessionId.slice(0, 8)}` : entry.provider ? ` · ${entry.provider}` : "";
  return `- ${stamp(entry.at)} ${TASK_LOG_LABELS[entry.kind]}${who}${entry.text ? ` — ${entry.text.replace(/\s*\n\s*/g, " ")}` : ""}`;
}
/** Task 하나를 읽기 좋게 쓴다. titles는 메모 ID → 제목, 블루프린트 ID → 슬러그다. hint를 주면 맨 아래의 다음 명령 안내를 그 글로 바꾼다(빈 글이면 뺀다). */
export function showText(task: Task, titles: Map<string, string>, hint?: string, agendas: readonly ChatRoomLinked[] | null = null): string {
  const note = (id: string) => `${titles.get(id) ?? "메모"} · 메모 ID: ${id}`;
  const lines = [`# ${label(task)}`, "", `- ID: ${task.id}`,
    `- 상태: ${TASK_STATUS_LABELS[task.status]} · ${task.board ? `업무 보드 ${TASK_STATUS_LABELS[task.status]} 칸` : task.status === "done" ? "보드에 없음" : "인벤토리"}`,
    ...(task.project.trim() ? [`- 프로젝트: ${task.project.trim()}`] : []),
    ...(task.provider ? [`- 담당: ${TASK_AGENTS[task.provider].label} (${task.provider})`] : []),
    ...(task.design ? [`- 설계 메모: ${note(task.design)} (relay memo --find ${task.design.slice(0, 8)})`] : []),
    ...(task.blueprint ? [titles.get(task.blueprint)
      ? `- 블루프린트: ${titles.get(task.blueprint)} · ID: ${task.blueprint} (relay blueprint ${titles.get(task.blueprint)})`
      : `- 블루프린트: ${task.blueprint} (relay blueprint ${task.blueprint.slice(0, 8)})`] : []),
    `- 만든 날: ${stamp(task.createdAt)}${task.completedAt ? ` · 완료: ${stamp(task.completedAt)}` : ""}`];
  if (task.memo.trim()) lines.push("", "## 내용", "", task.memo.trim());
  if (task.notes.length) lines.push("", "## 첨부 메모 (relay memo --find <ID>로 읽습니다)", "", ...task.notes.map((id) => `- ${note(id)}`));
  lines.push(...agendaLinkLines(agendas));
  if (task.log.length) lines.push("", "## 작업 기록", "", ...task.log.map(logLine));
  const own = task.status === "todo" ? `시작: relay task start ${task.id.slice(0, 8)}`
    : task.status === "doing" ? `기록: relay task note ${task.id.slice(0, 8)} "<글>" · 끝: relay task done ${task.id.slice(0, 8)} --result "<결과>" (검토가 필요하면 review)` : "";
  if (hint ?? own) lines.push("", hint ?? own);
  return lines.join("\n");
}
/** 메모 제목. 메모를 읽지 못해도 Task는 보인다. */
export async function noteTitles(tools: Tools, config: Config, ids: string[]): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (!ids.length) return titles;
  try {
    const index = await tools.memoIndex(config);
    for (const id of ids) { try { const item = index.find(id).item; if (item.kind === "note") titles.set(id, item.title.trim() || item.body.split("\n").find((line) => line.trim())?.trim().slice(0, 80) || "제목 없는 메모"); } catch { /* 지워진 메모 */ } }
  } catch { /* 메모를 읽지 못하면 ID만 보인다. */ }
  return titles;
}

/** 블루프린트의 슬러그. 전달받은 절차 문단은 슬러그를 적으므로 ID와 함께 보인다. 읽지 못하면 ID만 보인다. */
export async function blueprintSlug(config: Config, id: string): Promise<string | null> {
  try { return (await loadBlueprints(config)).items.find((item) => item.id === id)?.slug?.trim() || null; } catch { return null; }
}
/** Task 하나를 보일 때의 이름표: 설계·첨부 메모의 제목과 블루프린트의 슬러그. */
export async function namesFor(tools: Tools, config: Config, task: Task): Promise<Map<string, string>> {
  const [names, slug] = await Promise.all([noteTitles(tools, config, [...new Set([...task.notes, ...(task.design ? [task.design] : [])])]), task.blueprint ? blueprintSlug(config, task.blueprint) : null]);
  if (task.blueprint && slug) names.set(task.blueprint, slug);
  return names;
}

function boardText(view: BoardView, all: Task[], scope: string): string {
  const shorts = shortsOf(all);
  const onBoard = view.columns.reduce((sum, column) => sum + column.items.length, 0);
  const lines = [`업무 보드 · 보드 ${onBoard}개 · 인벤토리 ${view.inventory.length}개${scope ? ` · ${scope}` : ""}`];
  for (const column of view.columns) {
    lines.push("", `## ${column.label} (${column.items.length})`);
    column.items.forEach((task, index) => lines.push(`${index + 1}. ${row(task, shorts, false)}`));
  }
  lines.push("", `## 인벤토리 (${view.inventory.length})`, ...view.inventory.map((task) => `- ${row(task, shorts, false)}`));
  lines.push("", "올리기·옮기기: relay board place <ID> --status <todo|doing|review|done> · 내리기: relay board remove <ID>");
  return lines.join("\n");
}

export function taskCommands(program: Command, tools: Tools) {
  const task = program.command("task").description("AI 에이전트용 Tasks: 설계를 Task로 쪼개 등록하고 하나씩 시작·기록·완료 (relay-task 스킬 참고)")
    .action(async (_o: unknown, c: Command) => listAction({}, c));

  async function listAction(o: FilterOptions & { all?: boolean }, c: Command) {
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const data = await withTasks(config, false, (access) => access.tasks());
    const matched = filterTasks(data.items, await filterOf(config, o, data.items));
    const items = o.all || o.status !== undefined ? matched : matched.filter((item) => item.status !== "done");
    print(c, tools, { schemaVersion: 1, revision: data.revision, total: items.length, items }, listText(items, data.items, matched.length - items.length));
  }

  withFilter(task.command("list").description("Task 목록. 기본은 완료가 아닌 Task"))
    .option("--status <statuses>", `진행 상태로 좁힘(쉼표로 여럿): ${TASK_STATUSES.join(",")}`)
    .option("--board", "업무 보드에 있는 Task만").option("--inventory", "보드에 없는 Task만").option("--all", "완료한 Task도 함께")
    .action((o: FilterOptions & { all?: boolean }, c: Command) => listAction(o, c));

  task.command("show <id>").description("Task 하나의 내용·첨부 메모·설계 메모·관련 주제·작업 기록")
    .action(async (id: string, _o: unknown, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const item = resolveTask((await withTasks(config, false, (access) => access.tasks())).items, id);
      const [names, agendas] = await Promise.all([namesFor(tools, config, item), agendasOf(config, "task", item.id)]);
      print(c, tools, { schemaVersion: 1, item, ...(agendas ? { agendas } : {}) }, showText(item, names, undefined, agendas));
    });

  const collect = (value: string, list: string[]) => [...list, value];
  type Fields = { memo?: string; memoFile?: string; project?: string; provider?: string; design?: string; blueprint?: string };
  const memoOf = (o: Fields) => {
    if (o.memo !== undefined && o.memoFile !== undefined) invalid("--memo와 --memo-file 중 하나만 지정하세요.");
    return o.memoFile !== undefined ? readText(o.memoFile, "내용 파일").replace(/\s+$/, "") : o.memo;
  };
  const withFields = (command: Command) => command
    .option("--memo <text>", "내용·완료 조건").option("--memo-file <path>", "내용을 UTF-8 파일에서 읽음 (-는 표준 입력)")
    .option("--project <name>", "프로젝트 이름").option("--provider <provider>", `담당 에이전트: ${TASK_PROVIDERS.join(" | ")} | none`)
    .option("--design <id>", "이 Task를 쪼갠 설계 메모 ID (none이면 비움)").option("--blueprint <id>", "출처 블루프린트 ID·슬러그 (none이면 비움)");
  /** 설계 메모·블루프린트·첨부 메모 ID를 실제 항목으로 확인한다. */
  async function links(config: Config, o: { design?: string; blueprint?: string }, notes: string[]) {
    const index = (o.design !== undefined && o.design !== "none") || notes.length ? await tools.memoIndex(config) : null;
    return {
      ...(o.design !== undefined ? { design: o.design === "none" ? null : noteId(index!, o.design, "--design") } : {}),
      ...(o.blueprint !== undefined ? { blueprint: o.blueprint === "none" ? null : await blueprintId(config, o.blueprint) } : {}),
      notes: notes.map((raw) => noteId(index!, raw, "--note")),
    };
  }

  withFields(task.command("add <title...>").description("Task 하나를 등록"))
    .option("--note <id>", "첨부할 메모 ID (여러 번 줄 수 있음)", collect, [])
    .option("--board [status]", `업무 보드의 칸에 올림: ${TASK_STATUSES.join(" | ")} (기본 todo)`)
    .option("--id <id>", "Task ID를 직접 정함 (영문·숫자·-·_)")
    .action(async (words: string[], o: Fields & { note: string[]; board?: string | boolean; id?: string }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const title = words.join(" ").trim();
      if (!title) invalid("제목을 입력하세요.");
      const column = o.board === undefined || o.board === false ? null : statusOf(o.board === true ? undefined : o.board, "--board", "todo");
      const linked = await links(config, o, o.note);
      const result = await withTasks(config, true, async (access) => {
        const all = (await access.tasks()).items;
        if (o.id !== undefined && all.some((item) => item.id === o.id)) invalid(`이미 있는 Task ID입니다: ${o.id}. 고치려면 relay task update를 씁니다.`);
        const now = Date.now();
        const fresh: Task = { id: o.id ?? crypto.randomUUID(), title, project: (o.project ?? "").trim(), memo: memoOf(o) ?? "", provider: providerOf(o.provider) ?? null,
          status: column ?? "todo", board: false, position: null, notes: linked.notes, design: linked.design ?? null, blueprint: linked.blueprint ?? null, log: [],
          createdAt: now, updatedAt: now, completedAt: column === "done" ? now : null };
        const batch = parseTaskBatch({ upserts: [fresh], deletes: [] });
        const applied = await access.apply(batch);
        // 보드에 올릴 때는 서버가 자리를 정하게 한다(그 칸 맨 아래).
        const placed = column ? await access.board({ action: "place", id: fresh.id, status: column, index: null }) : null;
        return { revision: placed?.revision ?? applied.revision, item: { ...batch.upserts[0]!, ...(column ? { board: true } : {}) } };
      });
      print(c, tools, { schemaVersion: 1, ...result }, `Task를 등록했습니다: ${label(result.item)} · ${column ? `업무 보드 ${TASK_STATUS_LABELS[column]} 칸` : "인벤토리"} · ID: ${result.item.id}`);
    });

  task.command("plan <file>").description("설계 하나에서 쪼갠 Task 여러 개를 한 번에 등록하고 업무 보드 「할 일」 칸에 순서대로 놓음. 파일은 JSON {project, design, provider, blueprint, tasks:[{title, memo, notes}]} (-는 표준 입력)")
    .option("--design <id>", "설계 메모 ID (파일의 design을 덮어씀)").option("--blueprint <id>", "출처 블루프린트 ID·슬러그 (파일의 blueprint를 덮어씀)")
    .option("--project <name>", "프로젝트 이름 (파일의 project를 덮어씀)").option("--provider <provider>", `담당 에이전트 (파일의 provider를 덮어씀): ${TASK_PROVIDERS.join(" | ")} | none`)
    .option("--no-board", "보드에 올리지 않고 인벤토리에만 둠")
    .action(async (file: string, o: { design?: string; blueprint?: string; project?: string; provider?: string; board?: boolean }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      let raw: unknown;
      try { raw = JSON.parse(readText(file, "묶음 파일")); } catch (error) { if (error instanceof RelayError) throw error; invalid(`JSON 파일이 아닙니다: ${file}`); }
      const given = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : invalid("묶음 파일은 {\"tasks\": [...]} 모양의 객체여야 합니다.");
      const plan = parseTaskPlan({ ...given, ...(o.design !== undefined ? { design: o.design === "none" ? null : o.design } : {}), ...(o.blueprint !== undefined ? { blueprint: o.blueprint === "none" ? null : o.blueprint } : {}),
        ...(o.project !== undefined ? { project: o.project } : {}), ...(o.provider !== undefined ? { provider: providerOf(o.provider) } : {}), ...(o.board === false ? { board: false } : {}) });
      // 설계 메모·첨부 메모·블루프린트가 실제로 있는지 확인하고 전체 ID로 바꾼다.
      const refs = plan.design !== null || plan.tasks.some((item) => item.notes?.length);
      const index = refs ? await tools.memoIndex(config) : null;
      if (plan.design !== null) plan.design = noteId(index!, plan.design, "design");
      for (const item of plan.tasks) if (item.notes) item.notes = [...new Set(item.notes.map((id) => noteId(index!, id, "notes")))];
      if (plan.blueprint !== null) plan.blueprint = await blueprintId(config, plan.blueprint);
      const result = await withTasks(config, true, async (access) => {
        const planned = planTasks((await access.tasks()).items, plan, () => crypto.randomUUID());
        const batch = parseTaskBatch({ upserts: planned.upserts, deletes: [] });
        const applied = await access.apply(batch);
        const byId = new Map(batch.upserts.map((item) => [item.id, item]));
        return { revision: applied.revision, created: planned.created, updated: planned.updated, items: planned.ids.map((id) => byId.get(id)!) };
      });
      const text = [`Task ${result.items.length}개를 등록했습니다(새로 ${result.created.length} · 고침 ${result.updated.length})${plan.board ? " · 업무 보드 「할 일」 칸" : " · 인벤토리"}`,
        ...result.items.map((item, at) => `${at + 1}. ${label(item)} · ID: ${item.id}`),
        "", `다음: relay task next${plan.design ? ` --design ${plan.design.slice(0, 8)}` : ""} → relay task start <ID>`].join("\n");
      print(c, tools, { schemaVersion: 1, design: plan.design, blueprint: plan.blueprint, ...result }, text);
    });

  withFields(task.command("update <id>").description("Task의 제목·내용·프로젝트·담당·첨부 메모·설계를 고침 (준 것만 바뀜)"))
    .option("--title <text>", "제목")
    .option("--add-note <id>", "메모를 첨부 (여러 번 줄 수 있음)", collect, []).option("--remove-note <id>", "첨부 메모를 뺌 (여러 번 줄 수 있음)", collect, [])
    .action(async (id: string, o: Fields & { title?: string; addNote: string[]; removeNote: string[] }, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const memo = memoOf(o);
      const linked = await links(config, o, o.addNote);
      const provider = providerOf(o.provider);
      if (o.title !== undefined && !o.title.trim()) invalid("--title이 비어 있습니다.");
      const result = await withTasks(config, true, async (access) => {
        const found = resolveTask((await access.tasks()).items, id);
        const dropped = o.removeNote.map((raw) => known(found.notes, raw));
        const next: Task = { ...found, ...(o.title !== undefined ? { title: o.title.trim() } : {}), ...(memo !== undefined ? { memo } : {}), ...(o.project !== undefined ? { project: o.project.trim() } : {}),
          ...(provider !== undefined ? { provider } : {}), ...(linked.design !== undefined ? { design: linked.design } : {}), ...(linked.blueprint !== undefined ? { blueprint: linked.blueprint } : {}),
          notes: [...new Set([...found.notes.filter((note) => !dropped.includes(note)), ...linked.notes])], updatedAt: Date.now() };
        const batch = parseTaskBatch({ upserts: [next], deletes: [] });
        return { revision: (await access.apply(batch)).revision, item: batch.upserts[0]! };
      });
      print(c, tools, { schemaVersion: 1, ...result }, `Task를 고쳤습니다: ${label(result.item)} · ID: ${result.item.id}`);
    });

  withFilter(task.command("next").description("다음에 할 Task 하나: 진행 중이 있으면 그것, 없으면 보드 「할 일」 칸 맨 위"))
    .action(async (o: FilterOptions, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const all = (await withTasks(config, false, (access) => access.tasks())).items;
      const item = nextTask(all, await filterOf(config, o, all));
      print(c, tools, { schemaVersion: 1, item }, item ? showText(item, await namesFor(tools, config, item))
        : "할 Task가 없습니다. 조건에 맞는 할 일·진행 중 Task가 모두 끝났습니다.");
    });

  /** 작업 절차의 한 걸음(시작·기록·검토 요청·완료·다시 열기)을 적용하고, 같은 묶음의 진행과 다음 할 일을 알린다. */
  async function step(c: Command, id: string, kind: TaskLogKind, text: string | undefined, o: { sessionId?: string; sessionProvider?: string }) {
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const actor = actorOf(o);
    const result = await withTasks(config, true, async (access) => {
      const all = (await access.tasks()).items;
      const found = resolveTask(all, id);
      const changed = stepTask(all, found.id, { kind, ...(text !== undefined ? { text } : {}), actor });
      if (!changed.length) return { revision: null as number | null, item: found, all };
      const batch = parseTaskBatch({ upserts: changed, deletes: [] });
      const applied = await access.apply(batch);
      const byId = new Map(batch.upserts.map((item) => [item.id, item]));
      const after = all.map((item) => byId.get(item.id) ?? item);
      return { revision: applied.revision, item: byId.get(found.id)!, all: after };
    });
    const bundle = result.item.design ? result.all.filter((item) => item.design === result.item.design) : [];
    const progress = bundle.length ? taskProgress(bundle) : null;
    const upcoming = kind === "done" || kind === "review" ? nextTask(result.all, result.item.design ? { design: result.item.design } : result.item.project ? { project: result.item.project } : {}) : null;
    const lines = [`[${TASK_STATUS_LABELS[result.item.status]}] ${label(result.item)} · ID: ${result.item.id}${result.revision === null ? " (이미 같은 세션이 시작한 Task라 그대로 두었습니다)" : ""}`,
      ...(progress ? [`묶음 진행: 완료 ${progress.done}/${progress.total}${progress.review ? ` · 검토 ${progress.review}` : ""}${progress.doing ? ` · 진행 중 ${progress.doing}` : ""}`] : []),
      ...(upcoming && upcoming.id !== result.item.id ? [`다음 할 일: ${label(upcoming)} · relay task start ${upcoming.id.slice(0, 8)}`] : []),
      ...(kind === "start" ? [`끝나면: relay task done ${result.item.id.slice(0, 8)} --result "<결과>" (사람의 확인이 필요하면 review)`] : [])];
    print(c, tools, { schemaVersion: 1, revision: result.revision, changed: result.revision !== null, item: result.item, ...(progress ? { progress } : {}), next: upcoming && upcoming.id !== result.item.id ? upcoming : null }, lines.join("\n"));
  }
  type Actor = { sessionId?: string; sessionProvider?: string };
  withActor(task.command("start <id>").description("Task를 시작: 진행 중으로 옮기고 업무 보드에 올리며 지금 세션을 기록에 남김"))
    .option("--note <text>", "시작하며 남길 한 줄")
    .action((id: string, o: Actor & { note?: string }, c: Command) => step(c, id, "start", o.note, o));
  withActor(task.command("note <id> <text...>").description("진행 기록 한 줄을 남김 (결정·막힌 곳·중간 결과)"))
    .action((id: string, words: string[], o: Actor, c: Command) => {
      const text = words.join(" ").trim();
      if (!text) invalid("남길 글을 입력하세요.");
      return step(c, id, "note", text, o);
    });
  withActor(task.command("review <id>").description("작업을 마치고 검토 칸으로 옮김 (사람의 확인이 필요할 때)"))
    .option("--result <text>", "결과 한두 줄: 무엇을 했고 무엇을 확인해야 하는지")
    .action((id: string, o: Actor & { result?: string }, c: Command) => step(c, id, "review", o.result, o));
  withActor(task.command("done <id>").description("Task를 완료로 옮기고 결과를 기록에 남김"))
    .option("--result <text>", "결과 한두 줄: 무엇을 했고 어떻게 검증했는지")
    .action((id: string, o: Actor & { result?: string }, c: Command) => step(c, id, "done", o.result, o));
  withActor(task.command("reopen <id>").description("Task를 할 일로 되돌림"))
    .option("--note <text>", "되돌리는 이유")
    .action((id: string, o: Actor & { note?: string }, c: Command) => step(c, id, "reopen", o.note, o));

  task.command("delete <id>").description("Task를 지움 (되돌릴 수 없음)")
    .action(async (id: string, _o: unknown, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const result = await withTasks(config, true, async (access) => {
        const found = resolveTask((await access.tasks()).items, id);
        return { revision: (await access.apply({ upserts: [], deletes: [found.id] })).revision, item: found };
      });
      print(c, tools, { schemaVersion: 1, revision: result.revision, deleted: result.item.id }, `Task를 지웠습니다: ${label(result.item)} · ID: ${result.item.id}`);
    });

  // ── 업무 보드 ────────────────────────────────────────────
  const board = withFilter(program.command("board").description("AI 에이전트용 업무 보드(칸반): 칸마다 Task 보기, 칸·자리에 놓기, 내리기 (relay-task 스킬 참고)"))
    .action(async (o: FilterOptions, c: Command) => {
      const config = loadConfig(c.optsWithGlobals().dataDir);
      const data = await withTasks(config, false, (access) => access.tasks());
      const filter = await filterOf(config, o, data.items);
      const view = boardView(filterTasks(data.items, filter), data.revision);
      const scope = [filter.project !== undefined ? `프로젝트 ${filter.project}` : "", filter.design ? `설계 ${filter.design.slice(0, 8)}` : "",
        filter.blueprint ? `블루프린트 ${filter.blueprint.slice(0, 8)}` : "", o.provider ? `담당 ${o.provider}` : ""].filter(Boolean).join(" · ");
      print(c, tools, view, boardText(view, data.items, scope));
    });
  /** 보드 동작 하나를 적용하고 그 Task의 새 자리를 알린다. */
  async function act(c: Command, id: string | null, make: (item: Task | null) => BoardAction, done: (item: Task | null, changed: number) => string) {
    const config = loadConfig(c.optsWithGlobals().dataDir);
    const result = await withTasks(config, true, async (access) => {
      const found = id === null ? null : resolveTask((await access.tasks()).items, id);
      const applied = await access.board(make(found));
      const item = found ? (await access.tasks()).items.find((entry) => entry.id === found.id) ?? found : null;
      return { ...applied, item };
    });
    print(c, tools, result, done(result.item, result.changed));
  }
  board.command("place <id>").description("Task를 업무 보드의 칸·자리에 놓음 (보드에 없으면 올리고, 있으면 옮김)")
    .option("--status <status>", `놓을 칸: ${TASK_STATUSES.join(" | ")} (기본은 지금 상태, 완료한 Task는 todo)`)
    .option("--index <number>", "칸 안의 자리(0이 맨 위, 기본은 맨 아래)")
    .action((id: string, o: { status?: string; index?: string }, c: Command) => {
      const index = o.index === undefined ? null : Number(o.index);
      if (index !== null && (!Number.isInteger(index) || index < 0)) invalid("--index: 0 이상의 정수를 입력하세요.");
      return act(c, id, (item) => ({ action: "place", id: item!.id, status: statusOf(o.status, "--status", item!.board || item!.status !== "done" ? item!.status : "todo"), index }),
        (item) => `업무 보드 ${TASK_STATUS_LABELS[item!.status]} 칸에 놓았습니다: ${label(item!)} · ID: ${item!.id}`);
    });
  board.command("remove <id>").description("Task를 보드에서 내림 (Task는 남고 인벤토리로 감)")
    .action((id: string, _o: unknown, c: Command) => act(c, id, (item) => ({ action: "remove", id: item!.id }),
      (item, changed) => (changed ? `보드에서 내렸습니다: ${label(item!)} · ID: ${item!.id}` : `보드에 없는 Task입니다: ${label(item!)} · ID: ${item!.id}`)));
  board.command("clear-done").description("완료 칸을 비움 (Task는 Tasks에 남음)")
    .action((_o: unknown, c: Command) => act(c, null, () => ({ action: "clear-done" }), (_item, changed) => `완료 칸에서 ${changed}개를 내렸습니다.`));
}
