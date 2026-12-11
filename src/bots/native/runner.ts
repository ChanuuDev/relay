import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { selfCommand } from "../../web/control";
import { activityOf, botEnvironment, createEngineState, isRateLimited, reduceLine, saysRateLimited, type EngineState } from "./claude.engine";
import { beatAge, ERR_FILE, EXIT_FILE, killTree, OUT_FILE, readExit, readPids, RUN_FILE, tailText, type RunAttempt, type RunExit, type RunSpec } from "./shim";
import { BOT_RUN_ID, NATIVE_BOT_ID, type BotRun, type BotRunKind, type BotRunPatch, type NativeBotStore } from "./store";

/**
 * 실행기: 봇의 차례를 줄 세우고, 지킴이를 띄우고, 일지(`out.jsonl`)를 이어 읽어 진행 과정과 결과를 DB에 적는다.
 *
 * 차례의 상태는 프로세스가 아니라 파일과 DB에 있다. 그래서 서버가 다시 떠도 `running`으로 남은 실행에 다시 붙고,
 * 다른 프로세스(CLI)가 넣은 실행도 주워 담는다. 서버를 끄는 것은 도는 차례를 끝내지 않는다.
 */

/** 한 번의 시도에 필요한 것. 실행기가 실행 폴더에 글과 설정을 적고 인자를 `run.json`에 담는다. */
export type RunAttemptPlan = { args: string[]; settings: Record<string, unknown>; text: string; sessionId: string };

export type RunPlan = {
  command: string;
  cwd: string;
  /** 첫째가 본래 시도. 둘째를 주면 이어 가려던 세션이 없을 때 새 세션으로 한 번 더 돈다. */
  attempts: RunAttemptPlan[];
};

export type EnqueueInput = {
  bot: NativeBot;
  kind?: BotRunKind;
  threadId?: string | null;
  deliveryId?: string | null;
  sessionId: string;
  resume: boolean;
  limitMs?: number;
  /** 실행 폴더가 정해진 뒤 불린다. settingsPath(n)는 n번째 시도의 설정 파일 경로다. */
  plan: (context: { dir: string; settingsPath: (attempt: number) => string }) => RunPlan;
};

export type BotRunnerOptions = {
  store: NativeBotStore;
  /** 봇들의 집 폴더가 모인 곳(`<저장소>/bots`). */
  botsDirectory: string;
  /** 봇이 부르는 `relay`가 같은 저장소를 보게 한다. */
  dataDirectory?: string;
  maxRuns?: number;
  turnMs?: number;
  journalDays?: number;
  /**
   * false면 차례를 줄에 넣기만 하고 띄우지 않는다(CLI). 띄우는 것은 서버가 한다: 터미널에서 띄운 프로세스는
   * 그 터미널(특히 Orca)이 닫힐 때 함께 끝날 수 있다.
   */
  launch?: boolean;
  /** 지킴이를 부르는 명령(뒤에 실행 폴더가 붙는다). 기본은 이 프로그램의 `bot-run`이다. */
  shimCommand?: string[];
  env?: Record<string, string | undefined>;
  now?: () => number;
  tickMs?: number;
  idleMs?: number;
  saveMs?: number;
  /** `beat`가 이만큼 멎어 있으면(그리고 그 상태가 graceMs 동안 이어지면) 지킴이가 죽은 것으로 본다. */
  staleMs?: number;
  graceMs?: number;
  beatMs?: number;
};

type Live = {
  run: BotRun;
  dir: string;
  engine: EngineState;
  offset: number;
  /** 줄바꿈으로 끝나지 않은 마지막 조각(바이트). */
  carry: Buffer;
  dirty: boolean;
  savedAt: number;
  /** 이 프로세스가 띄웠다(지킴이가 아직 `beat`를 쓰기 전일 수 있다). */
  spawnedAt: number | null;
  staleSince: number | null;
  finishedSince: number | null;
};

/** 그 봇이 고칠 수 있는 프로젝트 폴더. 읽기 수준의 봇은 아무것도 고치지 않는다. */
function writableFolders(bot: NativeBot | null): string[] {
  if (!bot || bot.level === "read") return [];
  return bot.projectPaths.map((folder) => { const full = path.resolve(folder); return process.platform === "win32" ? full.toLowerCase() : full; });
}

/** 두 폴더가 같거나 하나가 다른 하나 안에 있다. */
function overlaps(a: string, b: string): boolean {
  const inside = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return inside(a, b) || inside(b, a);
}

const DEFAULT_TURN_MS = 30 * 60_000;
const READ_CHUNK = 256 * 1024;

export const runDirectory = (botsDirectory: string, botId: string, runId: string) => path.join(botsDirectory, botId, "runs", runId);

const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

function resetText(at: number | undefined): string {
  if (!at) return "";
  const date = new Date(at * 1_000);
  const two = (value: number) => String(value).padStart(2, "0");
  const sameDay = new Date().toDateString() === date.toDateString();
  return `${sameDay ? "" : `${date.getMonth() + 1}월 ${date.getDate()}일 `}${two(date.getHours())}:${two(date.getMinutes())}`;
}

export class BotRunner {
  private readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(run: BotRun) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastCleanup = 0;

  constructor(private readonly options: BotRunnerOptions) {}

  private get store() { return this.options.store; }
  private now() { return (this.options.now ?? Date.now)(); }
  private get maxRuns() { return Math.max(1, this.options.maxRuns ?? 2); }
  private get tickMs() { return this.options.tickMs ?? 300; }
  private get idleMs() { return this.options.idleMs ?? 2_000; }
  private get saveMs() { return this.options.saveMs ?? 500; }
  private get staleMs() { return this.options.staleMs ?? 15_000; }
  private get graceMs() { return this.options.graceMs ?? 6_000; }

  dir(run: Pick<BotRun, "botId" | "id">) { return runDirectory(this.options.botsDirectory, run.botId, run.id); }

  /** 차례가 끝날 때마다(성공·실패·멈춤·끊김) 불린다. */
  onSettled(listener: (run: BotRun) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 남아 있던 실행에 다시 붙고, 줄 선 실행을 잇고, 오래된 일지를 지운다. */
  start(): void {
    this.closed = false;
    this.cleanJournals();
    this.pump();
  }

  /** 읽기를 멈춘다. 도는 차례는 끝내지 않는다(다음에 뜰 때 다시 붙는다). */
  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const entry of this.live.values()) this.save(entry, true);
    this.live.clear();
  }

  /** 차례를 줄에 넣는다. 자리가 있으면 바로 띄운다. 돌려주는 실행의 상태는 `queued`나 `running`이다. */
  enqueue(input: EnqueueInput): BotRun {
    const limitMs = input.limitMs ?? this.options.turnMs ?? DEFAULT_TURN_MS;
    const created = this.store.createRun({
      botId: input.bot.id, kind: input.kind, threadId: input.threadId, deliveryId: input.deliveryId, sessionId: input.sessionId, resume: input.resume, limitMs,
    });
    const dir = this.dir(created);
    try {
      mkdirSync(dir, { recursive: true });
      const plan = input.plan({ dir, settingsPath: (attempt) => path.join(dir, attempt === 0 ? "settings.json" : `settings-${attempt + 1}.json`) });
      const attempts: RunAttempt[] = plan.attempts.slice(0, 2).map((attempt, index) => {
        const stdin = index === 0 ? "in.txt" : `in-${index + 1}.txt`;
        writeFileSync(path.join(dir, stdin), attempt.text, "utf8");
        writeFileSync(path.join(dir, index === 0 ? "settings.json" : `settings-${index + 1}.json`), JSON.stringify(attempt.settings, null, 2), "utf8");
        return { args: attempt.args, stdin, sessionId: attempt.sessionId };
      });
      const spec: RunSpec = { command: plan.command, cwd: plan.cwd, limitMs, attempts, ...(this.options.beatMs ? { beatMs: this.options.beatMs } : {}) };
      writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(spec, null, 2), "utf8");
    } catch (error) {
      const failed = this.store.updateRun(created.id, { state: "failed", endedAt: this.now(), error: `실행을 준비하지 못했습니다: ${(error as Error).message}` })!;
      return failed;
    }
    this.pump();
    return this.store.run(created.id) ?? created;
  }

  /** 차례를 멈춘다. 줄 서 있으면 띄우지 않고, 돌고 있으면 지킴이와 그 자식을 끝낸다. 멈췄으면 true다. */
  stop(runId: string): boolean {
    const run = this.store.run(runId);
    if (!run || !this.store.isLive(run)) return false;
    const entry = this.live.get(runId) ?? (run.state === "running" ? this.attach(run) : null);
    if (run.state === "queued") {
      const stopped = this.store.updateRun(runId, { state: "stopped", endedAt: this.now(), error: null });
      if (stopped) this.notify(stopped);
      return true;
    }
    if (entry) {
      this.kill(entry);
      this.read(entry);
      this.settle(entry, { state: "stopped", error: null });
    }
    this.pump();
    return true;
  }

  /** 그 채팅의 일지 폴더를 지운다(채팅을 지울 때). 도는 차례는 먼저 멈춘다. */
  removeThread(threadId: string): void {
    for (const run of this.store.runsForThread(threadId)) {
      if (this.store.isLive(run)) this.stop(run.id);
      this.removeJournal(this.dir(run));
    }
  }

  /** 그 봇의 도는 차례를 모두 멈춘다(봇을 지우거나 끌 때). */
  stopBot(botId: string): void {
    for (const run of this.store.liveRuns()) if (run.botId === botId) this.stop(run.id);
  }

  /** 지금 바로 한 번 읽고 줄을 민다(화면이 물을 때 최신 값을 주려고). */
  poke(): void {
    if (!this.closed) this.tick(false);
  }

  private notify(run: BotRun) {
    for (const listener of this.listeners) { try { listener(run); } catch { /* 듣는 쪽의 오류로 실행기가 멈추지 않는다 */ } }
  }

  private schedule() {
    if (this.closed || this.timer) return;
    const timer = setTimeout(() => { this.timer = null; this.tick(true); }, this.live.size ? this.tickMs : this.idleMs);
    // 타이머 때문에 CLI 프로세스가 끝나지 못하는 일이 없게 한다.
    (timer as { unref?: () => void }).unref?.();
    this.timer = timer;
  }

  private pump() {
    // 쉬는 간격으로 걸려 있던 타이머를 걷고, 지금 한 번 본 뒤 맞는 간격으로 다시 건다.
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.tick(true);
  }

  private tick(reschedule: boolean) {
    try {
      this.adopt();
      for (const entry of [...this.live.values()]) this.advance(entry);
      this.launchQueued();
      if (this.now() - this.lastCleanup > 6 * 3_600_000) this.cleanJournals();
    } catch { /* 저장소가 잠시 잠겼거나 닫혔다. 다음 틱에 다시 본다 */ }
    if (reschedule) this.schedule();
  }

  /** DB에 `running`으로 있는데 이 프로세스가 읽고 있지 않은 실행에 붙는다(서버가 다시 떴거나 다른 프로세스가 띄웠다). */
  private adopt() {
    for (const run of this.store.liveRuns()) if (run.state === "running" && !this.live.has(run.id)) this.attach(run);
  }

  private attach(run: BotRun, spawnedAt: number | null = null): Live {
    const entry: Live = {
      run, dir: this.dir(run), engine: this.engineFor(run), offset: 0, carry: Buffer.alloc(0), dirty: false, savedAt: 0,
      spawnedAt, staleSince: null, finishedSince: null,
    };
    this.live.set(run.id, entry);
    return entry;
  }

  private engineFor(run: BotRun): EngineState {
    const bot = this.store.bot(run.botId);
    return createEngineState({ suggestRules: bot?.level === "work" });
  }

  /**
   * 이 차례를 지금 띄우지 못하게 막는 것. 없으면 null이다.
   * - 한 봇은 한 번에 하나만 돈다. 두 채팅이 같은 기억 폴더를 동시에 고치지 않는다.
   * - 다른 봇이 고치고 있는 프로젝트 폴더를 고칠 봇은 그 일이 끝난 뒤에 돈다. 서로의 파일을 덮어쓰지 않게 한다.
   */
  private blocker(run: BotRun, running: readonly BotRun[]): string | null {
    if (running.some((item) => item.botId === run.botId)) return "이 봇이 앞의 일을 끝내면 시작합니다.";
    const folders = writableFolders(this.store.bot(run.botId));
    const rival = folders.length ? running.map((item) => this.store.bot(item.botId)).find((bot) => writableFolders(bot).some((theirs) => folders.some((mine) => overlaps(mine, theirs)))) : undefined;
    if (rival) return `같은 폴더를 고치는 「${rival.name}」의 일이 끝나기를 기다립니다.`;
    if (running.length >= this.maxRuns) return `한 번에 도는 봇 수(${this.maxRuns})가 차서 기다립니다.`;
    return null;
  }

  /** 줄 서 있는 까닭 한 줄. 줄 서 있지 않거나 곧 시작할 차례면 null이다. */
  waitingFor(run: BotRun): string | null {
    if (run.state !== "queued") return null;
    return this.blocker(run, this.store.liveRuns().filter((item) => item.state === "running"));
  }

  private launchQueued() {
    if (this.options.launch === false) return;
    const live = this.store.liveRuns();
    const running = live.filter((run) => run.state === "running");
    for (const run of live) {
      if (running.length >= this.maxRuns) break;
      if (run.state !== "queued" || this.blocker(run, running)) continue;
      if (this.launch(run)) running.push(run);
    }
  }

  private launch(run: BotRun): boolean {
    const dir = this.dir(run);
    const at = this.now();
    if (!existsSync(path.join(dir, RUN_FILE))) {
      const failed = this.store.updateRun(run.id, { state: "failed", endedAt: at, error: "실행 폴더가 없어 시작하지 못했습니다." });
      if (failed) this.notify(failed);
      return false;
    }
    if (!this.store.claimRun(run.id, at)) return false;
    const env = botEnvironment(this.options.env ?? process.env, {
      RELAY_BOT_ID: run.botId, RELAY_RUN_ID: run.id, RELAY_SKIP_HOOK_INSTALL: "1",
      ...(run.threadId ? { RELAY_CHAT_ID: run.threadId } : {}),
      ...(this.options.dataDirectory ? { RELAY_DATA_DIR: this.options.dataDirectory } : {}),
    });
    const [command, ...prefix] = this.options.shimCommand ?? [...selfCommand(), "bot-run"];
    let pid: number | undefined;
    try {
      // 분리해 띄운다. 서버와 파이프로 이어지지 않으므로 서버가 끝나도 지킴이와 봇은 계속 돈다.
      const child = spawn(command!, [...prefix, dir], { detached: true, stdio: "ignore", windowsHide: true, env, cwd: dir });
      child.once("error", () => { /* 띄우지 못하면 beat가 생기지 않아 아래에서 끊긴 것으로 처리된다 */ });
      child.unref();
      pid = child.pid;
    } catch { pid = undefined; }
    if (!pid) {
      const failed = this.store.updateRun(run.id, { state: "failed", endedAt: this.now(), error: "봇 프로세스를 띄우지 못했습니다." });
      if (failed) this.notify(failed);
      return false;
    }
    const started = this.store.updateRun(run.id, { pid }) ?? { ...run, state: "running" as const, pid, startedAt: at };
    this.attach(started, at);
    return true;
  }

  /** 일지에 새로 붙은 줄을 읽는다. 줄바꿈으로 끝나지 않은 조각은 다음에 이어 읽는다. */
  private read(entry: Live) {
    let fd: number | undefined;
    try {
      fd = openSync(path.join(entry.dir, OUT_FILE), "r");
      const size = fstatSync(fd).size;
      while (entry.offset < size) {
        const length = Math.min(READ_CHUNK, size - entry.offset);
        const buffer = Buffer.alloc(length);
        const got = readSync(fd, buffer, 0, length, entry.offset);
        if (got <= 0) break;
        entry.offset += got;
        let data = entry.carry.length ? Buffer.concat([entry.carry, buffer.subarray(0, got)]) : buffer.subarray(0, got);
        let newline: number;
        while ((newline = data.indexOf(0x0a)) >= 0) {
          reduceLine(entry.engine, data.subarray(0, newline).toString("utf8"));
          entry.dirty = true;
          data = data.subarray(newline + 1);
        }
        entry.carry = Buffer.from(data);
      }
    } catch { /* 아직 파일이 없다 */ } finally { if (fd !== undefined) closeSync(fd); }
  }

  private patchOf(entry: Live): BotRunPatch {
    const progress = entry.engine.progress;
    return {
      model: progress.model ?? entry.run.model, cliVersion: progress.cliVersion ?? entry.run.cliVersion,
      apiKeySource: progress.apiKeySource ?? entry.run.apiKeySource, rate: progress.rate ?? entry.run.rate,
      // 새 세션으로 다시 돌았으면 이 채팅이 이어 갈 세션이 바뀐다.
      ...(progress.restarted && progress.sessionId ? { sessionId: progress.sessionId, resume: false } : {}),
    };
  }

  private save(entry: Live, force = false) {
    if (!entry.dirty) return;
    const at = this.now();
    if (!force && at - entry.savedAt < this.saveMs) return;
    entry.dirty = false;
    entry.savedAt = at;
    try { this.store.updateRun(entry.run.id, { ...this.patchOf(entry), activity: activityOf(entry.engine.progress) }); } catch { /* 다음에 다시 적는다 */ }
  }

  private kill(entry: Live) {
    const fresh = (beatAge(entry.dir, this.now()) ?? Infinity) < this.staleMs;
    const justSpawned = entry.spawnedAt !== null && this.now() - entry.spawnedAt < this.staleMs;
    // PID는 다른 프로세스에 다시 쓰일 수 있다. 지킴이가 살아 있다는 표시가 있을 때만 끝낸다.
    if (!fresh && !justSpawned) return;
    const pids = readPids(entry.dir);
    if (process.platform !== "win32" && pids.child) killTree(pids.child);
    const shim = pids.shim ?? entry.run.pid;
    if (shim) killTree(shim);
  }

  private advance(entry: Live) {
    const stored = this.store.run(entry.run.id);
    // 다른 프로세스가 이미 끝냈다(멈춤 등).
    if (!stored || stored.state !== "running") { this.live.delete(entry.run.id); return; }
    this.read(entry);
    const progress = entry.engine.progress;
    const at = this.now();
    const exit = readExit(entry.dir);
    if (exit) {
      // 지킴이가 끝났다고 적은 뒤에 붙은 줄이 없도록 한 번 더 읽는다.
      this.read(entry);
      this.settle(entry, this.outcome(entry, exit));
      return;
    }
    if (progress.finished) {
      // 답은 왔는데 지킴이가 아직 정리 중이다. 잠깐 기다렸다가 답으로 마무리한다.
      entry.finishedSince ??= at;
      if (at - entry.finishedSince > 5_000) { this.settle(entry, this.outcome(entry, null)); return; }
    }
    const age = beatAge(entry.dir, at);
    const starting = age === null && at - (entry.run.startedAt ?? at) < this.staleMs;
    if ((age === null && !starting) || (age !== null && age > this.staleMs)) {
      // 잠들었다 깨어난 직후에는 beat가 오래돼 보인다. 지킴이가 다시 쓸 틈을 준다.
      entry.staleSince ??= at;
      if (at - entry.staleSince >= this.graceMs) {
        this.read(entry);
        this.settle(entry, progress.finished ? this.outcome(entry, null) : {
          state: "interrupted", error: "답이 끊겼습니다. 다시 보내면 같은 대화에서 이어집니다.",
        });
        return;
      }
    } else entry.staleSince = null;
    // 지킴이가 시간 제한을 놓쳤을 때의 안전망.
    if (entry.run.startedAt && at - entry.run.startedAt > entry.run.limitMs + 60_000) {
      this.kill(entry);
      this.settle(entry, { state: "failed", error: this.timeoutText(entry.run) });
      return;
    }
    this.save(entry);
  }

  private timeoutText(run: BotRun) {
    return `시간 제한(${Math.max(1, Math.round(run.limitMs / 60_000))}분)을 넘어 멈췄습니다. 다시 보내면 같은 대화에서 이어집니다.`;
  }

  /** 끝난 차례의 결과를 정한다. */
  private outcome(entry: Live, exit: RunExit | null): { state: BotRun["state"]; error: string | null } {
    const progress = entry.engine.progress;
    if (progress.finished && !progress.failed) return { state: "done", error: null };
    if (progress.finished) {
      const base = progress.error ?? "에이전트가 답을 끝내지 못했습니다.";
      const limited = isRateLimited(progress.rate) || saysRateLimited(base);
      const reset = limited ? resetText(progress.rate?.resetsAt) : "";
      return { state: "failed", error: limited ? `Claude 사용 한도에 걸렸습니다.${reset ? ` ${reset}에 풀립니다.` : ""}\n${base}` : base };
    }
    if (exit?.reason === "timeout") return { state: "failed", error: this.timeoutText(entry.run) };
    if (exit?.reason === "spawn_failed") return { state: "failed", error: `에이전트 CLI를 실행하지 못했습니다: ${exit.error ?? "알 수 없는 오류"}` };
    const tail = tailText(path.join(entry.dir, ERR_FILE), 2_000).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-5).join("\n");
    return { state: "failed", error: clip(tail || `에이전트가 답 없이 끝났습니다${exit?.code !== null && exit?.code !== undefined ? ` (종료 코드 ${exit.code})` : ""}.`, 1_000) };
  }

  private settle(entry: Live, outcome: { state: BotRun["state"]; error: string | null }) {
    const progress = entry.engine.progress;
    const ok = outcome.state === "done";
    const patch: BotRunPatch = {
      ...this.patchOf(entry),
      state: outcome.state, endedAt: this.now(), error: outcome.error,
      reply: ok ? progress.reply : null,
      activity: activityOf(progress, { final: true, failed: !ok }),
      turns: progress.turns, costUsd: progress.costUsd, usage: progress.usage,
    };
    this.live.delete(entry.run.id);
    let settled: BotRun | null = null;
    try { settled = this.store.updateRun(entry.run.id, patch); } catch { /* 저장소가 닫혔다 */ }
    if (settled) this.notify(settled);
  }

  private removeJournal(dir: string) {
    // 실행 폴더 꼴(`<bots>/<봇 ID>/runs/<실행 ID>`)일 때만 지운다.
    const relative = path.relative(this.options.botsDirectory, dir).split(path.sep);
    if (relative.length !== 3 || !NATIVE_BOT_ID.test(relative[0]!) || relative[1] !== "runs" || !BOT_RUN_ID.test(relative[2]!)) return;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 잠긴 파일은 다음에 지운다 */ }
  }

  /** 끝난 지 오래된 일지를 지운다. 일지에는 봇이 읽은 파일 내용과 명령 출력이 그대로 들어 있다. 답과 걸음은 DB에 남는다. */
  cleanJournals(): number {
    this.lastCleanup = this.now();
    const keepMs = Math.max(0, this.options.journalDays ?? 7) * 86_400_000;
    let removed = 0;
    let bots: string[] = [];
    try { bots = readdirSync(this.options.botsDirectory); } catch { return 0; }
    const live = new Set(this.store.liveRuns().map((run) => run.id));
    for (const botId of bots) {
      if (!NATIVE_BOT_ID.test(botId)) continue;
      let runs: string[] = [];
      try { runs = readdirSync(path.join(this.options.botsDirectory, botId, "runs")); } catch { continue; }
      for (const runId of runs) {
        if (!BOT_RUN_ID.test(runId) || live.has(runId)) continue;
        const dir = path.join(this.options.botsDirectory, botId, "runs", runId);
        let changed = 0;
        try { changed = Math.max(statSync(dir).mtimeMs, existsSync(path.join(dir, EXIT_FILE)) ? statSync(path.join(dir, EXIT_FILE)).mtimeMs : 0); } catch { continue; }
        if (this.now() - changed < keepMs) continue;
        this.removeJournal(dir);
        removed += 1;
      }
    }
    return removed;
  }
}
