import type { GuideState } from "./turn-guide";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { nextBotScheduleTime, type BotSchedule, type BotScheduleInput, type NativeBot, type NativeBotInput } from "@relay/core";
import { RelayError } from "../../errors";
import { localDirectory, writeJson } from "../../storage/profile";
import {
  BOT_RUN_ID, changedSchedule, isLiveRun, NATIVE_BOT_ID, newBotId, newBotRunId, newBotScheduleId, scheduleTime,
  type BotRun, type BotRunPatch, type BotStorage, type NewBotRun,
} from "./store";

/*
 * 채팅을 PostgreSQL에 두는 PC의 봇 저장소. 봇의 원본(폴더 경로·권한 규칙·MCP 설정)은 이 PC를 떠나지 않으므로 DB가 아니라 로컬 파일에 둔다.
 *
 * - `local/bots.json`: 봇과 예약. 서버와 `relay bot`이 함께 고치므로 고칠 때마다 잠그고 다시 읽는다.
 * - `local/runs/<실행 ID>.json`: 차례마다의 상태. 실행기(서버)만 만든다. 진행 과정은 메모리에만 두고, 다시 켜지면 일지에서 되읽는다.
 * - `local/sessions.json`: 저장소가 아는 세션 이름(key)과 CLI의 실제 세션 ID를 잇는 표.
 */

type BotsFile = { schemaVersion: 1; bots: NativeBot[]; schedules: BotSchedule[] };
/** cwd는 그 세션을 띄운 폴더다. 집 폴더에서 띄웠으면 적지 않는다. */
export type DeviceSession = { guide?: GuideState; id: string; engine: string; home: string; cwd?: string; at: number };

/** 끝난 실행을 이만큼 남긴다(사용량·컨텍스트 한도를 여기서 찾는다). */
const RUNS_KEPT = 200;
const SESSIONS_KEPT = 2_000;
const LOCK_MS = 5_000;
/** 바뀌면 바로 파일에 적을 것. 나머지(진행 과정)는 끝날 때 함께 적는다. */
const DURABLE = ["state", "pid", "startedAt", "endedAt", "sessionId", "resume", "accepted", "error", "reply"] as const;

const pause = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const stampOf = (file: string): string | null => { try { const stat = statSync(file); return `${stat.mtimeMs}:${stat.size}`; } catch { return null; } };
const readJson = <T,>(file: string): T | null => {
  // 다른 프로세스가 바꿔 넣는 순간에는 잠깐 열리지 않을 수 있다(Windows).
  for (let turn = 0; ; turn += 1) {
    try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      if (turn >= 5) throw new RelayError("STORAGE_ERROR", `로컬 봇 파일을 읽을 수 없습니다: ${path.basename(file)}`, 5, 500);
      pause(20);
    }
  }
};

export class DeviceBotStore implements BotStorage {
  private readonly directory: string;
  private readonly file: string;
  private readonly runsDirectory: string;
  private cached: { stamp: string | null; data: BotsFile } | null = null;
  private runs: Map<string, { run: BotRun; stamp: string | null }> | null = null;
  private order = 0;
  private readonly orders = new Map<string, number>();

  constructor(dataDirectory: string, private readonly now: () => number = Date.now) {
    this.directory = localDirectory(dataDirectory);
    this.file = path.join(this.directory, "bots.json");
    this.runsDirectory = path.join(this.directory, "runs");
  }

  // ── 봇과 예약의 파일 ──

  /** 봇 파일이 바뀌었는지 견주는 값. 파일이 없으면 null이다. */
  stamp(): string | null { return stampOf(this.file); }

  private data(): BotsFile {
    const stamp = this.stamp();
    if (this.cached && this.cached.stamp === stamp) return this.cached.data;
    const raw = readJson<BotsFile>(this.file);
    if (raw && (raw.schemaVersion !== 1 || !Array.isArray(raw.bots) || !Array.isArray(raw.schedules))) throw new RelayError("STORAGE_ERROR", "로컬 봇 파일(local/bots.json)의 형식이 올바르지 않습니다.", 5, 500);
    const data = raw ?? { schemaVersion: 1, bots: [], schedules: [] };
    this.cached = { stamp, data };
    return data;
  }

  /** 잠근 채로 다시 읽어 고친다. 고친 것이 없으면(null) 쓰지 않는다. */
  private change<T>(action: (data: BotsFile) => { data: BotsFile; result: T } | null): T | null {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const lock = path.join(this.directory, "bots.lock");
    const deadline = Date.now() + LOCK_MS;
    for (;;) {
      try { mkdirSync(lock); break; } catch {
        // 쓰는 일은 한순간이다. 오래된 잠금은 중간에 죽은 프로세스가 남긴 것이다.
        try { if (Date.now() - statSync(lock).mtimeMs > LOCK_MS) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
        if (Date.now() > deadline) throw new RelayError("DB_BUSY", "봇 설정을 다른 곳에서 고치는 중입니다. 잠시 뒤 다시 해 주세요.", 5, 503);
        pause(25);
      }
    }
    try {
      this.cached = null;
      const changed = action(structuredClone(this.data()));
      if (!changed) return null;
      writeJson(this.file, changed.data);
      this.cached = null;
      return changed.result;
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }

  bots(): NativeBot[] { return structuredClone(this.data().bots); }
  bot(id: string): NativeBot | null { return structuredClone(this.data().bots.find((bot) => bot.id === id) ?? null); }

  find(idOrName: string): NativeBot | null {
    const byId = this.bot(idOrName);
    if (byId) return byId;
    const named = this.bots().filter((bot) => bot.name === idOrName);
    return named.length === 1 ? named[0]! : null;
  }

  create(input: NativeBotInput): NativeBot {
    const at = this.now();
    return this.change((data) => {
      const bot: NativeBot = { ...input, id: newBotId(), createdAt: at, updatedAt: at };
      return { data: { ...data, bots: [...data.bots, bot] }, result: bot };
    })!;
  }

  update(id: string, patch: Partial<NativeBotInput>): NativeBot | null {
    return this.change((data) => {
      const current = data.bots.find((bot) => bot.id === id);
      if (!current) return null;
      // 에이전트를 바꿀 때의 도구 변화는 부르는 쪽(api.ts)이 먼저 확인한다. 채팅에서 다른 에이전트를 부르는 일은 봇 설정을 건드리지 않는다.
      const next: NativeBot = { ...current, ...patch, id, createdAt: current.createdAt, updatedAt: this.now() };
      return { data: { ...data, bots: data.bots.map((bot) => (bot.id === id ? next : bot)) }, result: next };
    });
  }

  remove(id: string): boolean {
    return this.change((data) => (data.bots.some((bot) => bot.id === id)
      ? { data: { ...data, bots: data.bots.filter((bot) => bot.id !== id), schedules: data.schedules.filter((item) => item.botId !== id) }, result: true } : null)) ?? false;
  }

  /** 다른 저장소의 봇과 예약을 그대로 들인다(이관, 또는 잃어버린 파일 되살리기). 같은 ID는 건드리지 않는다. */
  adopt(bots: readonly NativeBot[], schedules: readonly BotSchedule[]): { bots: number; schedules: number } {
    return this.change((data) => {
      const added = bots.filter((bot) => NATIVE_BOT_ID.test(bot.id) && !data.bots.some((item) => item.id === bot.id));
      const all = [...data.bots, ...added];
      const timed = schedules.filter((item) => all.some((bot) => bot.id === item.botId) && !data.schedules.some((known) => known.id === item.id));
      return { data: { ...data, bots: all, schedules: [...data.schedules, ...timed] }, result: { bots: added.length, schedules: timed.length } };
    })!;
  }

  schedules(botId?: string): BotSchedule[] { return structuredClone(this.data().schedules.filter((item) => botId === undefined || item.botId === botId)); }
  schedule(id: string): BotSchedule | null { return structuredClone(this.data().schedules.find((item) => item.id === id) ?? null); }

  createSchedule(botId: string, input: BotScheduleInput): BotSchedule {
    const at = this.now();
    const made: BotSchedule = { ...input, id: newBotScheduleId(), botId, threadId: null, nextAt: scheduleTime(input.rule, input.enabled, at), lastAt: null, lastError: null, createdAt: at, updatedAt: at };
    return this.change((data) => {
      if (!data.bots.some((bot) => bot.id === botId)) throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${botId}`, 3, 404);
      return { data: { ...data, schedules: [...data.schedules, made] }, result: made };
    })!;
  }

  private editSchedule(id: string, edit: (current: BotSchedule) => BotSchedule | null): BotSchedule | null {
    return this.change((data) => {
      const current = data.schedules.find((item) => item.id === id);
      const next = current && edit(current);
      return next ? { data: { ...data, schedules: data.schedules.map((item) => (item.id === id ? next : item)) }, result: next } : null;
    });
  }

  updateSchedule(id: string, patch: Partial<BotScheduleInput>): BotSchedule | null { return this.editSchedule(id, (current) => changedSchedule(current, patch, this.now())); }

  removeSchedule(id: string): boolean {
    return this.change((data) => (data.schedules.some((item) => item.id === id) ? { data: { ...data, schedules: data.schedules.filter((item) => item.id !== id) }, result: true } : null)) ?? false;
  }

  dueSchedules(at: number): BotSchedule[] {
    return this.schedules().filter((item) => item.enabled && item.nextAt !== null && item.nextAt <= at).sort((a, b) => a.nextAt! - b.nextAt! || a.id.localeCompare(b.id));
  }

  claimSchedule(schedule: BotSchedule, at: number): boolean {
    if (schedule.nextAt === null) return false;
    const next = nextBotScheduleTime(schedule.rule, at, schedule.nextAt);
    return this.editSchedule(schedule.id, (current) => (current.enabled && current.nextAt === schedule.nextAt ? { ...current, nextAt: next, enabled: next !== null, lastAt: at, lastError: null } : null)) !== null;
  }

  noteSchedule(id: string, patch: { threadId?: string | null; lastAt?: number; lastError?: string | null }): BotSchedule | null {
    return this.editSchedule(id, (current) => ({ ...current, ...patch }));
  }

  // ── 실행 ──

  private runFile(id: string) { return path.join(this.runsDirectory, `${id}.json`); }

  private all(): Map<string, { run: BotRun; stamp: string | null }> {
    if (this.runs) return this.runs;
    const runs: BotRun[] = [];
    let names: string[] = [];
    try { names = readdirSync(this.runsDirectory); } catch { /* 아직 돈 적이 없다 */ }
    for (const name of names) {
      const id = name.endsWith(".json") ? name.slice(0, -5) : "";
      if (!BOT_RUN_ID.test(id)) continue;
      try { const run = readJson<BotRun>(this.runFile(id)); if (run?.id === id) runs.push(run); } catch { /* 깨진 파일 하나가 다른 실행을 막지 않는다 */ }
    }
    runs.sort((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id));
    this.runs = new Map(runs.map((run) => [run.id, { run, stamp: stampOf(this.runFile(run.id)) }]));
    for (const run of runs) this.orders.set(run.id, this.order++);
    return this.runs;
  }

  /** 도는 실행은 `relay bot`이 멈췄을 수 있으므로 파일이 바뀌었는지 본다. */
  private fresh(id: string): BotRun | null {
    const entry = this.all().get(id);
    if (!entry) return null;
    if (isLiveRun(entry.run)) {
      const stamp = stampOf(this.runFile(id));
      if (stamp && stamp !== entry.stamp) { const run = readJson<BotRun>(this.runFile(id)); if (run) Object.assign(entry, { run, stamp }); }
    }
    return entry.run;
  }

  private keep(run: BotRun) {
    mkdirSync(this.runsDirectory, { recursive: true, mode: 0o700 });
    writeJson(this.runFile(run.id), run);
    this.all().set(run.id, { run, stamp: stampOf(this.runFile(run.id)) });
    if (!this.orders.has(run.id)) this.orders.set(run.id, this.order++);
  }

  createRun(input: NewBotRun): BotRun {
    const id = input.id ?? newBotRunId();
    if (this.all().has(id)) throw new RelayError("CONFLICT", "이미 있는 실행입니다.", 2, 409);
    const run: BotRun = {
      id, botId: input.botId, kind: input.kind ?? "chat", threadId: input.threadId ?? null, deliveryId: input.deliveryId ?? null, sessionId: input.sessionId, resume: input.resume, state: "queued", pid: null, limitMs: input.limitMs,
      queuedAt: this.now(), startedAt: null, endedAt: null, reply: null, activity: null, error: null, turns: null, costUsd: null, usage: null, model: null, cliVersion: null, rate: null, apiKeySource: null,
      ...(input.bot ? { bot: input.bot } : {}), ...(input.scope ? { scope: input.scope } : {}), accepted: false,
    };
    this.keep(run);
    this.prune();
    return { ...run };
  }

  private prune() {
    const ended = this.sorted().filter((run) => !isLiveRun(run));
    for (const run of ended.slice(0, Math.max(0, ended.length - RUNS_KEPT))) {
      try { rmSync(this.runFile(run.id), { force: true }); } catch { continue; }
      this.all().delete(run.id);
      this.orders.delete(run.id);
    }
  }

  private sorted(): BotRun[] {
    return [...this.all().keys()].map((id) => this.fresh(id)!).sort((a, b) => a.queuedAt - b.queuedAt || (this.orders.get(a.id) ?? 0) - (this.orders.get(b.id) ?? 0));
  }

  run(id: string): BotRun | null { const run = this.fresh(id); return run && { ...run }; }

  updateRun(id: string, patch: BotRunPatch): BotRun | null {
    const current = this.fresh(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    // 끝난 뒤에 고친 것은 다시 적을 때가 없다.
    if (!isLiveRun(next) || DURABLE.some((key) => key in patch && next[key] !== current[key])) this.keep(next);
    else this.all().get(id)!.run = next;
    return { ...next };
  }

  claimRun(id: string, at: number): boolean {
    if (this.fresh(id)?.state !== "queued") return false;
    this.updateRun(id, { state: "running", startedAt: at });
    return true;
  }

  liveRuns(): BotRun[] { return this.sorted().filter(isLiveRun); }

  liveCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const run of this.liveRuns()) counts.set(run.botId, (counts.get(run.botId) ?? 0) + 1);
    return counts;
  }

  latestForThread(threadId: string): BotRun | null { return this.runsForThread(threadId).at(-1) ?? null; }
  runsForThread(threadId: string): BotRun[] { return this.sorted().filter((run) => run.threadId === threadId); }
  latestWithRate(): BotRun | null { return this.sorted().filter((run) => run.rate || run.apiKeySource).at(-1) ?? null; }
  ratedRuns(): BotRun[] { return this.sorted().filter((run) => run.rate).slice(-20).reverse(); }

  contextWindow(model: string): number | null {
    for (const run of this.sorted().reverse()) if (run.model === model && run.activity?.context?.window) return run.activity.context.window;
    return null;
  }

  isLive(run: BotRun | null): boolean { return isLiveRun(run); }

  // ── 세션 ──

  private sessionFile() { return path.join(this.directory, "sessions.json"); }
  private sessions(): Record<string, DeviceSession> { return readJson<Record<string, DeviceSession>>(this.sessionFile()) ?? {}; }
  session(key: string): DeviceSession | null { return this.sessions()[key] ?? null; }
  /** 그 시각 뒤에 쓴 세션들의 작업 폴더. 아직 이어 갈 수 있으므로 지우지 않는다. */
  sessionHomes(since: number): Set<string> { return new Set(Object.values(this.sessions()).filter((item) => item.at >= since).map((item) => item.home)); }

  /** 저장소가 아는 세션 이름에 CLI의 실제 세션을 잇는다. 실행기만 부른다. */
  linkSession(key: string, session: Omit<DeviceSession, "at">): void {
    const all = this.sessions();
    const known = all[key];
    if (known && known.id === session.id && known.engine === session.engine && JSON.stringify(known.guide) === JSON.stringify(session.guide) && known.home === session.home && (known.cwd ?? null) === (session.cwd ?? null) && this.now() - known.at < 86_400_000) return;
    all[key] = { ...session, at: this.now() };
    const entries = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, SESSIONS_KEPT);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeJson(this.sessionFile(), Object.fromEntries(entries));
  }
}
