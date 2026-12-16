import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, linkSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { chatAnswerError, NATIVE_BOT_ENGINE_LABELS, type AgentUsage, type ChatActivity, type ChatAnswerInput, type ChatRateLimitWait, type NativeBot, type NativeBotEngine } from "@relay/core";
import { selfCommand } from "../../web/control";
import { answerLine, APPROVAL_MS, parseAnswerLine, QUESTION_MS, type RunAsks } from "./asks";
import { permissionLine, userLine } from "./claude.engine";
import { BOT_ENGINES, type BotEngine } from "./engines";
import { activityOf, botEnvironment, createEngineState, isRateLimited, parseRateLimitReset, replyOf, saysRateLimited, type ClosedAsk, type EngineAsk, type EngineState } from "./progress";
import { BEAT_FILE, beatAge, closedControl, ERR_FILE, EXIT_FILE, killTree, OUT_FILE, PIDS_FILE, readExit, readPids, readRunSpec, RUN_FILE, tailText, type RunAttempt, type RunExit, type RunSpec } from "./shim";
import { BOT_RUN_ID, NATIVE_BOT_ID, type BotRun, type BotRunKind, type BotRunPatch, type BotStorage } from "./store";

/**
 * 실행기: 봇의 차례를 줄 세우고, 지킴이를 띄우고, 일지(`out.jsonl`)를 이어 읽어 진행 과정과 결과를 DB에 적는다.
 *
 * 차례의 상태는 프로세스가 아니라 파일과 DB에 있다. 그래서 서버가 다시 떠도 `running`으로 남은 실행에 다시 붙고,
 * 다른 프로세스(CLI)가 넣은 실행도 주워 담는다. 서버를 끄는 것은 도는 차례를 끝내지 않는다.
 */

/** 한 번의 시도에 필요한 것. 실행기가 실행 폴더에 글과 설정을 적고 인자를 `run.json`에 담는다. */
export type RunAttemptPlan = { args: string[]; settings?: Record<string, unknown>; text: string; sessionId: string };

export type RunPlan = {
  command: string;
  cwd: string;
  /** 이 차례에만 더 줄 환경 변수. */
  env?: Record<string, string>;
  /** 첫째가 본래 시도. 둘째를 주면 이어 가려던 세션이 없을 때 새 세션으로 한 번 더 돈다. */
  attempts: RunAttemptPlan[];
  /** 도는 중에 말을 더하고 권한을 물을 수 있게 표준 입력을 열어 둔다. */
  live?: boolean;
  /** 이 차례에 붙일 MCP 서버 설정. `mcpPath`에 적고 차례가 끝나면 지운다. */
  mcp?: string;
  /** 이 차례의 물음을 지킴이가 맡는다(live인 차례에서만). 주지 않으면 옛 방식대로 돈다. 답할 시간은 실행기가 채운다. */
  asks?: Pick<RunAsks, "permission" | "question" | "fallback" | "rules">;
  /**
   * Antigravity를 `agy acp`로 돌린다. attempts는 그 방식의 시도이고, 여기에는 사용자의 말을 보내기 전에 열지 못했을 때 대신 돌릴
   * 기존 방식(stream-json)의 시도를 준다.
   */
  acpFallback?: RunAttemptPlan[];
};

/** 실행 폴더가 정해진 뒤의 파일 자리. n번째 시도의 글과 설정, MCP 설정(봇의 집 폴더 밖이다). */
export type RunFiles = { dir: string; textPath: (attempt: number) => string; settingsPath: (attempt: number) => string; mcpPath: string };

export type EnqueueInput = {
  /** 저장소가 정해 준 실행 ID. 주면 이 차례는 bot의 사본으로 돌고, 도는 사이 봇 설정이 바뀌어도 달라지지 않는다. */
  id?: string;
  bot: NativeBot;
  kind?: BotRunKind;
  threadId?: string | null;
  deliveryId?: string | null;
  sessionId: string;
  resume: boolean;
  limitMs?: number;
  idleLimitMs?: number;
  /** 실행 폴더가 정해진 뒤 불린다. */
  plan: (files: RunFiles) => RunPlan;
};

/** 띄우기 직전의 허가. wait면 자리를 맡아 둔 채 다음에 다시 묻고, 글이면 그 까닭으로 시작하지 않는다. */
export type LaunchVerdict = "go" | "wait" | { refuse: string };

export type BotRunnerOptions = {
  store: BotStorage;
  /** 줄 선 차례를 띄우기 직전에 묻는다. 채팅을 PostgreSQL에 두는 PC는 여기서 저장소의 시작 허가를 받는다. 없으면 바로 띄운다. */
  approve?: (run: BotRun) => LaunchVerdict;
  /** 봇들의 집 폴더가 모인 곳(`<저장소>/bots`). */
  botsDirectory: string;
  /** 봇이 부르는 `relay`가 같은 저장소를 보게 한다. */
  dataDirectory?: string;
  maxRuns?: number;
  turnMs?: number;
  idleTimeoutMs?: number;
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
  /** 허락을 물은 뒤 이만큼 답이 없으면 거절한다. */
  askMs?: number;
  /** 에이전트가 질문한 뒤 이만큼 답이 없으면 건너뛴 것으로 닫는다. */
  questionMs?: number;
  /** 활성 계정의 격리 환경 변수와 표시 이름. */
  accountEnv?: (engine: NativeBotEngine) => Record<string, string>;
  accountMeta?: (engine: NativeBotEngine) => { id: string; label: string };
  /** 사용량 한도 도달 시 토큰 충전까지 자동 대기 후 재시작할지(기본 true). */
  rateLimitAutoWait?: boolean;
  /** 한도 대기 중 토큰 충전 여부를 확인하는 주기(ms, 기본 2분). */
  rateLimitPollMs?: number;
  /** 한도 대기 중 구독 사용량을 신선하게 조회한다. */
  probeUsage?: (engine: NativeBotEngine) => Promise<AgentUsage | null>;
};

type Live = {
  run: BotRun;
  dir: string;
  /** 이 봇을 돌리는 에이전트. 줄을 읽는 법이 다르다. */
  bot: BotEngine;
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
  /** 세션 기록에서 컨텍스트 사용량을 마지막으로 읽은 때. */
  contextAt: number;
  /** 에이전트가 말을 받아들였음을 이미 적었다. */
  accepted: boolean;
  /** 이 차례의 무응답 시간 제한(ms). 0이면 제한하지 않는다. */
  idleLimitMs: number;
  /** 물음을 지킴이가 맡는 실행이다(`run.json`의 asks). 아니면 실행기가 줄 파일에 옛 꼴의 답을 직접 적고, 답할 시간도 실행기가 잰다. */
  managed: boolean;
};

/**
 * 물음에 답한 결과. confirm이면 답을 줄 파일에 적었을 뿐이고, 지킴이가 CLI에 전했는지는 `closedAsk`로 확인한다.
 * error는 받지 못한 까닭이다(다른 종류의 답, 없는 선택지, 지난 물음).
 */
export type AnswerReceipt = { ask: EngineAsk; confirm: boolean } | { error: string };

/** 따로 정하지 않았을 때 한 번에 동시에 도는 최대 봇 수. */
export const DEFAULT_MAX_BOT_RUNS = 5;

const DEFAULT_IDLE_MS = 30 * 60_000;
const ASK_MS = APPROVAL_MS;
const RATE_LIMIT_POLL_MS = 2 * 60_000;
const RATE_LIMIT_BUFFER_MS = 5_000;
const UNANSWERED = "주인이 5분 안에 답하지 않아 거절했습니다. 다른 길로 돌아가지 말고, 무엇을 왜 하려 했는지 답에 적으세요.";
const READ_CHUNK = 256 * 1024;
const CONTEXT_MS = 3_000;

export const runDirectory = (botsDirectory: string, botId: string, runId: string) => path.join(botsDirectory, botId, "runs", runId);

/** 도는 중에 CLI에 넘길 줄이 쌓이는 파일. 봇의 집 폴더 밖이라, 봇이 제 물음에 스스로 답하지 못한다. */
export const controlFile = (botsDirectory: string, runId: string) => path.join(botsDirectory, ".live", `${runId}.jsonl`);

/** 봇의 집 폴더 밖에 두는 나머지: MCP 설정(비밀이 들 수 있다)과, 줄 선 차례의 실행 파일이 바뀌지 않았는지 보는 지문. */
export const mcpFile = (botsDirectory: string, runId: string) => path.join(botsDirectory, ".live", `${runId}.mcp.json`);
const sealFile = (botsDirectory: string, runId: string) => path.join(botsDirectory, ".live", `${runId}.seal`);

const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

function resetText(at: number | undefined): string {
  if (!at) return "";
  const date = new Date(at * 1_000);
  const two = (value: number) => String(value).padStart(2, "0");
  const sameDay = new Date().toDateString() === date.toDateString();
  return `${sameDay ? "" : `${date.getMonth() + 1}월 ${date.getDate()}일 `}${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Windows 설치기가 Relay.exe를 정리해도 이미 도는 봇은 자기 빌드의 별도 이름으로 남는다. */
function workerCommand() {
  const command = selfCommand();
  if (process.platform !== "win32" || command.length !== 1 || path.basename(process.execPath).toLowerCase() !== "relay.exe") return command;
  try {
    const self = statSync(process.execPath, { bigint: true });
    const worker = path.join(path.dirname(process.execPath), "relay-worker-" + self.ino + ".exe");
    if (!existsSync(worker)) linkSync(process.execPath, worker);
    const held = statSync(worker, { bigint: true });
    if (held.dev === self.dev && held.ino === self.ino) return [worker];
  } catch { /* 읽기 전용 폴더 등에서는 기존의 독립 지킴이로 실행한다. */ }
  return command;
}

export class BotRunner {
  private readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(run: BotRun) => void>();
  private readonly watchers = new Set<(run: BotRun) => void>();
  /** 한도 대기 중인 실행의 다음 확인 시각과 진행 중인 조회. */
  private readonly rateWaits = new Map<string, { nextProbeAt: number; probing: boolean }>();
  /** 수동 재시도·계정 전환·토큰 충전 확인으로 즉시 다시 띄울 실행 ID. */
  private readonly manualResumes = new Set<string>();
  /** 방금 끝난 차례에서 지킴이가 닫은 물음. 답을 전한 직후 차례가 끝나도 그 답이 닿았는지 알 수 있게 잠깐 둔다. */
  private readonly settledAsks = new Map<string, Map<string, ClosedAsk>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastCleanup = 0;

  constructor(private readonly options: BotRunnerOptions) {}

  private get store() { return this.options.store; }
  private now() { return (this.options.now ?? Date.now)(); }
  private get maxRuns() { return Math.max(1, this.options.maxRuns ?? DEFAULT_MAX_BOT_RUNS); }
  private get tickMs() { return this.options.tickMs ?? 300; }
  private get idleMs() { return this.options.idleMs ?? 2_000; }
  private get saveMs() { return this.options.saveMs ?? 500; }
  private get staleMs() { return this.options.staleMs ?? 15_000; }
  private get graceMs() { return this.options.graceMs ?? 6_000; }
  private get rateLimitPollMs() { return Math.max(50, this.options.rateLimitPollMs ?? RATE_LIMIT_POLL_MS); }

  dir(run: Pick<BotRun, "botId" | "id">) { return runDirectory(this.options.botsDirectory, run.botId, run.id); }

  /** 차례가 끝날 때마다(성공·실패·멈춤·끊김) 불린다. */
  onSettled(listener: (run: BotRun) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 도는 차례의 진행을 적을 때마다 불린다(에이전트가 말을 받아들인 때는 바로). */
  onProgress(listener: (run: BotRun) => void): () => void {
    this.watchers.add(listener);
    return () => { this.watchers.delete(listener); };
  }

  /** 이 차례에 적용할 봇 설정: 차례마다 고정한 사본이 있으면 그것, 없으면 봇의 지금 설정이다. */
  settings(run: BotRun): NativeBot | null {
    return run.bot ?? this.store.bot(run.botId);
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
    this.rateWaits.clear();
    this.manualResumes.clear();
  }

  /** 차례를 줄에 넣는다. 자리가 있으면 바로 띄운다. 돌려주는 실행의 상태는 `queued`나 `running`이다. */
  enqueue(input: EnqueueInput): BotRun {
    const limitMs = Math.max(0, input.limitMs ?? this.options.turnMs ?? 0);
    const idleLimitMs = Math.max(0, input.idleLimitMs ?? this.options.idleTimeoutMs ?? DEFAULT_IDLE_MS);
    const created = this.store.createRun({
      ...(input.id ? { id: input.id, bot: input.bot } : {}), botId: input.bot.id, kind: input.kind, threadId: input.threadId, deliveryId: input.deliveryId, sessionId: input.sessionId, resume: input.resume, limitMs,
    });
    const dir = this.dir(created);
    try {
      mkdirSync(dir, { recursive: true });
      mkdirSync(path.join(this.options.botsDirectory, ".live"), { recursive: true });
      const named = (name: string, extension: string) => (attempt: number) => path.join(dir, `${name}${attempt === 0 ? "" : `-${attempt + 1}`}.${extension}`);
      const files: RunFiles = { dir, textPath: named("in", "txt"), settingsPath: named("settings", "json"), mcpPath: mcpFile(this.options.botsDirectory, created.id) };
      const plan = input.plan(files);
      const attempts: RunAttempt[] = plan.attempts.slice(0, 2).map((attempt, index) => {
        writeFileSync(files.textPath(index), attempt.text, "utf8");
        if (attempt.settings) writeFileSync(files.settingsPath(index), JSON.stringify(attempt.settings, null, 2), "utf8");
        return { args: attempt.args, stdin: path.basename(files.textPath(index)), sessionId: attempt.sessionId };
      });
      if (plan.mcp) writeFileSync(files.mcpPath, plan.mcp, { encoding: "utf8", mode: 0o600 });
      const spec: RunSpec = { command: plan.command, cwd: plan.cwd, ...(plan.env && Object.keys(plan.env).length ? { env: plan.env } : {}), limitMs, ...(idleLimitMs > 0 ? { idleLimitMs } : {}), attempts, ...(this.options.beatMs ? { beatMs: this.options.beatMs } : {}) };
      if (plan.live) {
        if (input.bot.engine === "codex" || input.bot.engine === "antigravity") spec.protocol = input.bot.engine;
        if (plan.acpFallback?.length && input.bot.engine === "antigravity") {
          spec.protocol = "antigravity-acp";
          spec.fallback = plan.acpFallback.slice(0, 2).map((attempt, index) => {
            const name = `fallback${index === 0 ? "" : `-${index + 1}`}.txt`;
            writeFileSync(path.join(dir, name), attempt.text, "utf8");
            return { args: attempt.args, stdin: name, sessionId: attempt.sessionId };
          });
          if (plan.asks) spec.asks = { ...plan.asks, approvalMs: this.options.askMs ?? APPROVAL_MS, questionMs: this.options.questionMs ?? QUESTION_MS };
        }
        // 물음을 지킴이가 맡는 실행은 여기에 적어 둔다. 적지 않은 실행(이미 도는 옛 실행 포함)은 옛 방식대로 끝까지 돈다.
        if (plan.asks && (input.bot.engine === "claude" || input.bot.engine === "codex")) {
          spec.protocol = input.bot.engine;
          spec.asks = { ...plan.asks, approvalMs: this.options.askMs ?? APPROVAL_MS, questionMs: this.options.questionMs ?? QUESTION_MS };
        }
        spec.control = controlFile(this.options.botsDirectory, created.id);
        writeFileSync(spec.control, "", "utf8");
      }
      writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(spec, null, 2), "utf8");
      writeFileSync(sealFile(this.options.botsDirectory, created.id), this.sealOf(dir), "utf8");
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
    this.rateWaits.delete(runId);
    this.manualResumes.delete(runId);
    const entry = this.live.get(runId) ?? (run.state === "running" ? this.attach(run) : null);
    if (run.state === "queued") {
      const activity = run.activity?.rateLimit ? { ...run.activity, queued: false, waiting: undefined, rateLimit: undefined } : run.activity;
      const stopped = this.store.updateRun(runId, { state: "stopped", endedAt: this.now(), error: null, ...(activity !== run.activity ? { activity } : {}) });
      this.dropControl(runId);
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

  /** 줄 파일에 한 줄을 붙인다. 차례가 이미 닫혔으면(파일이 없으면) false다. */
  private tell(runId: string, line: string): boolean {
    let fd: number | undefined;
    try {
      // 없으면 만들지 않는다. 지킴이가 이름을 바꿔 닫은 뒤에 새 파일이 생기면 아무도 읽지 않는다.
      fd = openSync(controlFile(this.options.botsDirectory, runId), constants.O_WRONLY | constants.O_APPEND);
      writeSync(fd, line);
      return true;
    } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
  }

  /** 도는 중에 말을 더할 수 있는 차례인지. */
  canSay(run: BotRun): boolean {
    return this.store.isLive(run) && existsSync(controlFile(this.options.botsDirectory, run.id));
  }

  /** 도는 차례에 말을 더한다. 봇은 지금 하는 걸음이 끝나면 읽는다. 이미 끝났으면 false다. */
  say(runId: string, text: string, images: readonly string[] = []): boolean {
    const run = this.store.run(runId);
    if (!run || !this.store.isLive(run)) return false;
    const line = images.length && this.settings(run)?.engine === "codex"
      ? `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, images: [...images], parent_tool_use_id: null })}\n`
      : userLine(text);
    return this.tell(runId, line);
  }

  /**
   * 물음(허락이나 질문)에 답한다. 그런 물음이 지금 도는 차례에 열려 있지 않으면 null이다(없는 물음, 이미 답한 물음, 끝난 차례).
   * 열려 있어도 그 물음을 닫을 수 없는 답이면 까닭을 돌려준다.
   */
  answer(runId: string, input: ChatAnswerInput): AnswerReceipt | null {
    const run = this.store.run(runId);
    if (!run || run.state !== "running") return null;
    const entry = this.live.get(runId) ?? this.attach(run);
    this.read(entry);
    const ask = entry.engine.progress.asks.find((item) => item.id === input.ask && !item.sent);
    if (!ask) return null;
    const error = chatAnswerError(ask, input, this.now());
    if (error) return { error };
    if (!entry.managed) return input.kind !== "question" && this.reply(entry, ask.id, input.answer) ? { ask, confirm: false } : null;
    // 줄 파일에 적는 것은 접수다. 지킴이가 처음 온 맞는 답만 CLI에 전하고 닫는다. 그때까지 이 물음은 화면에서 숨기고 다시 답하지 못하게 한다.
    if (!this.tell(runId, answerLine(input))) return null;
    ask.sent = true;
    entry.engine.answered.add(ask.id);
    entry.dirty = true;
    this.save(entry, true);
    return { ask, confirm: true };
  }

  /** 지킴이가 그 물음을 닫았으면 그 결과. 아직이면 null이고, 그 사이 차례가 끝났으면 ended다. */
  closedAsk(runId: string, askId: string): ClosedAsk | null {
    const entry = this.live.get(runId);
    if (!entry) return this.settledAsks.get(runId)?.get(askId) ?? { outcome: "ended" };
    this.read(entry);
    const closed = entry.engine.closed.get(askId);
    if (closed) this.save(entry, true);
    return closed ?? null;
  }

  /** 옛 실행에서 허락을 묻는 줄에 실행기가 직접 답한다. */
  private reply(entry: Live, askId: string, answer: "allow" | "always" | "deny", message?: string): EngineAsk | null {
    const { progress } = entry.engine;
    const ask = progress.asks.find((item) => item.id === askId);
    if (!ask || !this.tell(entry.run.id, permissionLine(ask, answer, message))) return null;
    entry.engine.answered.add(askId);
    progress.asks = progress.asks.filter((item) => item.id !== askId);
    entry.dirty = true;
    this.save(entry, true);
    return ask;
  }

  /** 실행 폴더에 적은 것의 지문. */
  private sealOf(dir: string): string {
    const hash = createHash("sha256");
    for (const name of [RUN_FILE, "in.txt", "in-2.txt", "settings.json", "settings-2.json"]) {
      hash.update(`\n${name}\n`);
      try { hash.update(readFileSync(path.join(dir, name))); } catch { /* 없는 파일도 지문의 일부다 */ }
    }
    return hash.digest("hex");
  }

  /**
   * 줄 서 있던 차례의 실행 폴더가 넣은 그대로인지. 실행 폴더는 봇의 집 폴더 안에 있어, 앞 차례의 봇이 다음 차례의
   * 명령을 바꿔 제 권한을 넓힐 수 있다. 집 폴더 밖에 둔 지문과 맞을 때만 띄운다.
   */
  private sealed(run: BotRun): boolean {
    let seal: string;
    // 사본으로 도는 차례는 늘 지문을 남긴다. 없으면 지워진 것이다.
    try { seal = readFileSync(sealFile(this.options.botsDirectory, run.id), "utf8"); } catch { return !run.bot; }
    return seal === this.sealOf(this.dir(run));
  }

  private dropControl(runId: string) {
    const file = controlFile(this.options.botsDirectory, runId);
    for (const target of [file, file + ".cursor", closedControl(file), mcpFile(this.options.botsDirectory, runId), sealFile(this.options.botsDirectory, runId)]) { try { rmSync(target, { force: true }); } catch { /* 다음에 지운다 */ } }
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

  /** 시작 허가가 났다. 쉬는 간격을 기다리지 않고 줄을 민다. */
  wake(): void {
    if (!this.closed) this.pump();
  }

  /** 사용량 한도로 대기 중인 실행을 즉시 다시 시작한다(계정 전환·수동 재시도). 재개한 실행 수를 돌려준다. */
  resumeRateLimited(filter: { runId?: string; threadId?: string; engine?: NativeBotEngine }): number {
    let count = 0;
    for (const run of this.store.liveRuns()) {
      if (run.state !== "queued" || !run.activity?.rateLimit) continue;
      if (filter.runId && run.id !== filter.runId) continue;
      if (filter.threadId && run.threadId !== filter.threadId) continue;
      if (filter.engine && run.activity.rateLimit.engine !== filter.engine) continue;
      this.manualResumes.add(run.id);
      this.rateWaits.delete(run.id);
      count += 1;
    }
    if (count > 0) this.wake();
    return count;
  }

  /** 끊긴 것으로 마친 차례의 일지를 다시 읽는다. 지킴이가 살아 있으면 이어 받고, 그 사이 끝났으면 그 결과로 다시 마친다. */
  recheck(runId: string): boolean {
    const run = this.store.run(runId);
    if (run?.state !== "interrupted" || !existsSync(this.dir(run))) return false;
    this.store.updateRun(runId, { state: "running", endedAt: null, error: null });
    this.wake();
    return true;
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
    const dir = this.dir(run);
    let idleLimitMs = 0, managed = false;
    try { const spec = readRunSpec(dir); idleLimitMs = Math.max(0, spec.idleLimitMs ?? 0); managed = Boolean(spec.asks); } catch { /* 실행 파일이 아직 없거나 지워졌다 */ }
    const entry: Live = {
      run, dir, bot: this.botEngine(run), engine: this.engineFor(run), offset: 0, carry: Buffer.alloc(0), dirty: false, savedAt: 0,
      spawnedAt, staleSince: null, finishedSince: null, contextAt: 0, accepted: run.accepted === true, idleLimitMs, managed,
    };
    // 서버가 다시 떠서 일지를 처음부터 읽을 때, 이미 답한 물음을 다시 묻지 않는다. 일지의 열림·닫힘과 줄 파일의 답을 견줘, 아직 답하지 않은 물음만 남긴다.
    try {
      for (const line of readFileSync(controlFile(this.options.botsDirectory, run.id), "utf8").split("\n")) {
        const id = /"type":"control_response".*"request_id":"([^"]+)"/.exec(line)?.[1] ?? parseAnswerLine(line)?.ask;
        if (id) entry.engine.answered.add(id);
      }
    } catch { /* 물음이 없는 차례다 */ }
    this.live.set(run.id, entry);
    return entry;
  }

  private botEngine(run: BotRun): BotEngine {
    return BOT_ENGINES[this.settings(run)?.engine ?? "claude"];
  }

  private engineFor(run: BotRun): EngineState {
    return createEngineState({ suggestRules: this.settings(run)?.level === "work" });
  }

  /**
   * 이 차례를 지금 띄우지 못하게 막는 것. 없으면 null이다.
   * - 같은 채팅(또는 이어 가는 같은 세션)은 한 번에 하나만 돈다.
   * - 같은 봇이라도 다른 채팅방이거나 같은 프로젝트 폴더를 쓰는 봇은 병목 없이 동시에 돈다.
   * - 전체 동시 실행 수(maxRuns)가 차면 앞의 차례가 끝난 뒤에 시작한다.
   */
  private blocker(run: BotRun, running: readonly BotRun[]): string | null {
    if (running.some((item) => (run.threadId !== null && item.threadId === run.threadId) || (run.resume && run.sessionId !== "" && item.sessionId === run.sessionId))) {
      return "이 채팅의 앞선 답이 끝나면 시작합니다.";
    }
    if (running.length >= this.maxRuns) return `한 번에 도는 봇 수(${this.maxRuns})가 차서 기다립니다.`;
    return null;
  }

  private emitProgress(run: BotRun) {
    for (const watcher of this.watchers) { try { watcher(run); } catch { /* 듣는 쪽의 오류로 실행기가 멈추지 않는다 */ } }
  }

  private rateLimitWaitingText(rl: ChatRateLimitWait): string {
    const reset = resetText(rl.resetsAt);
    return reset
      ? `사용량 한도에 도달했습니다. ${reset}에 토큰이 충전되면 자동으로 재시작합니다.`
      : "사용량 한도에 도달했습니다. 토큰이 충전되면 자동으로 재시작합니다.";
  }

  /** 줄 서 있는 까닭 한 줄. 줄 서 있지 않거나 곧 시작할 차례면 null이다. */
  waitingFor(run: BotRun): string | null {
    if (run.state !== "queued") return null;
    if (run.activity?.rateLimit) return this.rateLimitWaitingText(run.activity.rateLimit);
    return this.blocker(run, this.store.liveRuns().filter((item) => item.state === "running"));
  }

  private rateLimitReady(run: BotRun): boolean {
    const rl = run.activity?.rateLimit;
    if (!rl) return true;
    if (this.manualResumes.has(run.id)) return true;
    const at = this.now();
    if (rl.resetsAt !== undefined && at >= rl.resetsAt * 1_000 + RATE_LIMIT_BUFFER_MS) return true;
    let wait = this.rateWaits.get(run.id);
    if (!wait) {
      const nextProbeAt = rl.nextCheckAt ?? (at + this.rateLimitPollMs);
      wait = { nextProbeAt, probing: false };
      this.rateWaits.set(run.id, wait);
    }
    if (!wait.probing && at >= wait.nextProbeAt) {
      void this.probeRateLimit(run, rl, wait);
    }
    return false;
  }

  /** 한도 대기 중인 실행의 토큰 충전 여부를 확인한다. 충전됐으면 즉시 재시작한다. */
  private async probeRateLimit(run: BotRun, rl: ChatRateLimitWait, wait: { nextProbeAt: number; probing: boolean }) {
    wait.probing = true;
    try {
      const at = this.now();
      const usage = this.options.probeUsage ? await this.options.probeUsage(rl.engine).catch(() => null) : null;
      if (this.closed) return;
      const current = this.store.run(run.id);
      if (!current || current.state !== "queued" || !current.activity?.rateLimit) { this.rateWaits.delete(run.id); return; }
      const windows = usage?.windows ?? [];
      if (windows.length > 0) {
        const maxed = windows.filter((item) => item.ratio >= 0.99 && (!item.resetsAt || item.resetsAt * 1_000 > at));
        if (maxed.length === 0) {
          this.manualResumes.add(run.id);
          this.rateWaits.delete(run.id);
          this.wake();
          return;
        }
        const soonestReset = maxed.map((item) => item.resetsAt).filter((item): item is number => typeof item === "number" && item > 0).sort((a, b) => a - b)[0];
        const nextCheckAt = at + this.rateLimitPollMs;
        wait.nextProbeAt = nextCheckAt;
        const updatedRl: ChatRateLimitWait = { ...current.activity.rateLimit, ...(soonestReset ? { resetsAt: soonestReset } : {}), nextCheckAt };
        const updated = this.store.updateRun(run.id, { activity: { ...current.activity, queued: true, waiting: this.rateLimitWaitingText(updatedRl), rateLimit: updatedRl } });
        if (updated) this.emitProgress(updated);
        return;
      }
      // 사용량 API가 없는 에이전트(Grok 등)나 조회 실패 시 resetsAt이 없으면 일정 대기 뒤 자동 재시도한다.
      if (rl.resetsAt === undefined) {
        this.manualResumes.add(run.id);
        this.rateWaits.delete(run.id);
        this.wake();
        return;
      }
      wait.nextProbeAt = at + this.rateLimitPollMs;
    } finally {
      wait.probing = false;
    }
  }

  private launchQueued() {
    if (this.options.launch === false) return;
    const live = this.store.liveRuns();
    const running = live.filter((run) => run.state === "running");
    for (const run of live) {
      if (running.length >= this.maxRuns) break;
      if (run.state !== "queued" || !this.rateLimitReady(run) || this.blocker(run, running)) continue;
      const verdict = this.options.approve?.(run) ?? "go";
      if (typeof verdict === "object") { this.refuse(run, verdict.refuse); continue; }
      // 허가를 기다리는 차례도 자리를 차지한다. 허가가 났는데 자리가 없는 일이 없게 한다.
      if (verdict === "wait" || this.launch(run)) running.push(run);
    }
  }

  private launch(run: BotRun): boolean {
    const dir = this.dir(run);
    const at = this.now();
    if (!existsSync(path.join(dir, RUN_FILE))) {
      return this.refuse(run, "실행 폴더가 없어 시작하지 못했습니다.");
    }
    if (!this.sealed(run)) return this.refuse(run, "줄 서 있는 동안 실행 폴더의 내용이 바뀌어 시작하지 않았습니다. 다시 보내 주세요.");
    if (!this.store.claimRun(run.id, at)) return false;
    this.manualResumes.delete(run.id);
    this.rateWaits.delete(run.id);
    const bot = this.settings(run);
    const env = botEnvironment(this.options.env ?? process.env, {
      ...(bot && BOT_ENGINES[bot.engine].env?.(bot)),
      ...(bot && this.options.accountEnv?.(bot.engine)),
      RELAY_BOT_ID: run.botId, RELAY_RUN_ID: run.id, RELAY_SKIP_HOOK_INSTALL: "1",
      ...(run.threadId ? { RELAY_CHAT_ID: run.threadId } : {}),
      ...(this.options.dataDirectory ? { RELAY_DATA_DIR: this.options.dataDirectory } : {}),
    });
    const [command, ...prefix] = this.options.shimCommand ?? [...workerCommand(), "bot-run"];
    let pid: number | undefined;
    try {
      // 분리해 띄운다. 서버와 파이프로 이어지지 않으므로 서버가 끝나도 지킴이와 봇은 계속 돈다.
      const child = spawn(command!, [...prefix, dir], { detached: true, stdio: "ignore", windowsHide: true, env, cwd: dir });
      child.once("error", () => { /* 띄우지 못하면 beat가 생기지 않아 아래에서 끊긴 것으로 처리된다 */ });
      child.unref();
      pid = child.pid;
    } catch { pid = undefined; }
    if (!pid) {
      return this.refuse(run, "봇 프로세스를 띄우지 못했습니다.");
    }
    let clearedActivity: ChatActivity | undefined;
    if (run.activity?.rateLimit) {
      const { rateLimit: _rl, queued: _q, waiting: _w, ...rest } = run.activity;
      clearedActivity = rest;
    }
    const started = this.store.updateRun(run.id, { pid, ...(clearedActivity ? { activity: clearedActivity } : {}) }) ?? { ...run, state: "running" as const, pid, startedAt: at, ...(clearedActivity ? { activity: clearedActivity } : {}) };
    this.attach(started, at);
    if (clearedActivity) this.emitProgress(started);
    return true;
  }

  /** 띄우지 못한 차례를 실패로 마친다. */
  private refuse(run: BotRun, error: string): false {
    const failed = this.store.updateRun(run.id, { state: "failed", endedAt: this.now(), error });
    this.dropControl(run.id);
    if (failed) this.notify(failed);
    return false;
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
          entry.bot.reduce(entry.engine, data.subarray(0, newline).toString("utf8"));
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
      // 세션 ID를 CLI가 정했거나 새 세션으로 다시 돌았으면 이 채팅이 이어 갈 세션이 바뀐다.
      ...(progress.sessionId && (progress.restarted || entry.bot.ownsSession) ? { sessionId: progress.sessionId } : {}),
      ...(progress.restarted ? { resume: false } : {}),
      accepted: progress.accepted,
    };
  }

  /**
   * 컨텍스트 사용량을 채운다. 줄에 적지 않는 에이전트(Codex)는 세션 기록에서 읽고, 한도를 차례가 끝날 때만 알려 주는
   * 에이전트(Claude Code·Grok)는 같은 모델이 앞서 알려 준 한도를 쓴다.
   */
  private noteContext(entry: Live, final = false) {
    const { progress } = entry.engine;
    const at = this.now();
    if (entry.bot.readContext && progress.sessionId && (final || at - entry.contextAt >= CONTEXT_MS)) {
      entry.contextAt = at;
      try { progress.context = entry.bot.readContext(progress.sessionId) ?? progress.context; } catch { /* 기록을 읽지 못하면 보이지 않을 뿐이다 */ }
    }
    if (!progress.context || progress.context.window || !progress.model) return;
    const window = this.store.contextWindow(progress.model);
    if (window) progress.context = { ...progress.context, window };
  }

  private save(entry: Live, force = false) {
    if (!entry.dirty) return;
    const at = this.now();
    const accepted = entry.engine.progress.accepted;
    if (!force && accepted === entry.accepted && at - entry.savedAt < this.saveMs) return;
    entry.dirty = false;
    entry.savedAt = at;
    let saved: BotRun | null = null;
    try { this.noteContext(entry); saved = this.store.updateRun(entry.run.id, { ...this.patchOf(entry), activity: activityOf(entry.engine.progress) }); entry.accepted = accepted; } catch { entry.dirty = true; /* 다음에 다시 적는다 */ }
    if (saved) this.emitProgress(saved);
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
      const outcome = this.outcome(entry, exit);
      if (outcome.rateLimited && this.options.rateLimitAutoWait !== false) {
        this.deferRateLimit(entry, outcome.rawError ?? outcome.error ?? "사용량 한도에 도달했습니다.");
        return;
      }
      this.settle(entry, outcome);
      return;
    }
    if (progress.finished) {
      // 답은 왔는데 지킴이가 아직 정리 중이다. 잠깐 기다렸다가 답으로 마무리한다.
      entry.finishedSince ??= at;
      if (at - entry.finishedSince > 5_000) {
        const outcome = this.outcome(entry, null);
        if (outcome.rateLimited && this.options.rateLimitAutoWait !== false) {
          this.deferRateLimit(entry, outcome.rawError ?? outcome.error ?? "사용량 한도에 도달했습니다.");
          return;
        }
        this.settle(entry, outcome);
        return;
      }
    } else entry.finishedSince = null;
    // 지킴이가 물음을 맡는 실행은 답할 시간도 지킴이가 잰다.
    if (!entry.managed) for (const ask of progress.asks) if (at - ask.at > (this.options.askMs ?? ASK_MS)) this.reply(entry, ask.id, "deny", UNANSWERED);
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
    // 지킴이가 총 시간 제한을 놓쳤을 때의 안전망(명시적으로 총 시간 제한을 둔 경우만).
    if (entry.run.limitMs > 0 && entry.run.startedAt && at - entry.run.startedAt > entry.run.limitMs + 60_000) {
      this.kill(entry);
      this.settle(entry, { state: "failed", error: this.timeoutText(entry.run) });
      return;
    }
    this.save(entry);
  }

  private timeoutText(run: BotRun) {
    return `시간 제한(${Math.max(1, Math.round(run.limitMs / 60_000))}분)을 넘어 멈췄습니다. 다시 보내면 같은 대화에서 이어집니다.`;
  }

  private idleTimeoutText(entry: Live) {
    const ms = entry.idleLimitMs || this.options.idleTimeoutMs || DEFAULT_IDLE_MS;
    return `응답이 없는 상태가 ${Math.max(1, Math.round(ms / 60_000))}분 이어져 멈췄습니다. 다시 보내면 같은 대화에서 이어집니다.`;
  }

  /** 끝난 차례의 결과를 정한다. */
  private outcome(entry: Live, exit: RunExit | null): { state: BotRun["state"]; error: string | null; rateLimited?: boolean; rawError?: string } {
    const progress = entry.engine.progress;
    if (progress.finished && !progress.failed) return { state: "done", error: null };
    if (progress.finished) {
      const base = progress.error ?? "에이전트가 답을 끝내지 못했습니다.";
      const limited = isRateLimited(progress.rate) || saysRateLimited(base);
      const reset = limited ? resetText(progress.rate?.resetsAt) : "";
      return { state: "failed", rateLimited: limited, rawError: base, error: limited ? `${NATIVE_BOT_ENGINE_LABELS[entry.bot.id]} 사용 한도에 걸렸습니다.${reset ? ` ${reset}에 풀립니다.` : ""}\n${base}` : base };
    }
    if (exit?.reason === "idle_timeout") return { state: "failed", error: this.idleTimeoutText(entry) };
    if (exit?.reason === "timeout") return { state: "failed", error: this.timeoutText(entry.run) };
    if (exit?.reason === "spawn_failed") return { state: "failed", error: `에이전트 CLI를 실행하지 못했습니다: ${exit.error ?? "알 수 없는 오류"}` };
    // 끝났다는 줄 없이 오류만 남기고 끝나는 CLI도 있다.
    const said = progress.errors.at(-1);
    if (said) {
      const limited = isRateLimited(progress.rate) || saysRateLimited(said);
      return { state: "failed", rateLimited: limited, rawError: said, error: said };
    }
    const tail = tailText(path.join(entry.dir, ERR_FILE), 2_000).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-5).join("\n");
    const limited = isRateLimited(progress.rate) || (Boolean(tail) && saysRateLimited(tail));
    const fallback = clip(tail || `에이전트가 답 없이 끝났습니다${exit?.code !== null && exit?.code !== undefined ? ` (종료 코드 ${exit.code})` : ""}.`, 1_000);
    return { state: "failed", rateLimited: limited, rawError: tail || fallback, error: fallback };
  }

  /** 사용량 한도에 걸린 차례를 실패로 끝내지 않고 토큰 충전까지 대기 상태로 돌린다. */
  private deferRateLimit(entry: Live, rawError: string) {
    const at = this.now();
    const progress = entry.engine.progress;
    const engine = entry.bot.id;
    const resetsAt = progress.rate?.resetsAt ?? progress.rate?.fiveHour?.resetsAt ?? progress.rate?.sevenDay?.resetsAt ?? parseRateLimitReset(rawError, at);
    const prev = entry.run.activity?.rateLimit;
    const attempts = (prev?.attempts ?? 0) + 1;
    const acct = this.options.accountMeta?.(engine);
    const nextCheckAt = at + this.rateLimitPollMs;
    const rateLimit: ChatRateLimitWait = {
      engine,
      since: prev?.since ?? at,
      ...(resetsAt ? { resetsAt } : {}),
      nextCheckAt,
      reason: clip(rawError, 400),
      ...(acct ? { accountId: acct.id, accountLabel: acct.label } : {}),
      attempts,
    };
    this.live.delete(entry.run.id);
    // 다음 자동 재시작이 깨끗한 일지로 시작하도록 앞 시도의 출력·종료 파일을 비운다(run.json과 지문은 유지).
    for (const file of [EXIT_FILE, OUT_FILE, ERR_FILE, PIDS_FILE, BEAT_FILE]) {
      try { rmSync(path.join(entry.dir, file), { force: true }); } catch { /* 무시 */ }
    }
    let nextSessionId: string | undefined;
    try {
      const spec = readRunSpec(entry.dir);
      // Claude 첫 차례(--session-id)가 세션 파일을 남긴 뒤 한도에 걸렸으면, 재시도 시 충돌하지 않도록 새 UUID로 바꾼다.
      if (engine === "claude" && spec.attempts[0]) {
        const idx = spec.attempts[0].args.indexOf("--session-id");
        if (idx >= 0 && typeof spec.attempts[0].args[idx + 1] === "string") {
          nextSessionId = randomUUID();
          spec.attempts[0].args[idx + 1] = nextSessionId;
          spec.attempts[0].sessionId = nextSessionId;
          writeFileSync(path.join(entry.dir, RUN_FILE), JSON.stringify(spec, null, 2), "utf8");
          writeFileSync(sealFile(this.options.botsDirectory, entry.run.id), this.sealOf(entry.dir), "utf8");
        }
      }
      if (spec.control) {
        try { rmSync(closedControl(spec.control), { force: true }); } catch { /* 무시 */ }
        try { rmSync(`${spec.control}.cursor`, { force: true }); } catch { /* 무시 */ }
        writeFileSync(spec.control, "", "utf8");
      }
    } catch { /* 실행 파일이 없으면 다음 실행에서 처리 */ }
    const waiting = this.rateLimitWaitingText(rateLimit);
    const activity: ChatActivity = { ...activityOf(progress), queued: true, waiting, rateLimit };
    let updated: BotRun | null = null;
    try {
      updated = this.store.updateRun(entry.run.id, {
        ...this.patchOf(entry),
        ...(nextSessionId ? { sessionId: nextSessionId } : {}),
        state: "queued", pid: null, startedAt: null, endedAt: null, error: null, activity,
      });
    } catch { /* 저장소가 닫혔다 */ }
    // resetsAt을 모르면 사용량 API로 즉시 한 번 조회해 충전 시각을 채운다.
    this.rateWaits.set(entry.run.id, { nextProbeAt: resetsAt === undefined && this.options.probeUsage ? at : nextCheckAt, probing: false });
    if (updated) this.emitProgress(updated);
  }

  private settle(entry: Live, outcome: { state: BotRun["state"]; error: string | null }) {
    const progress = entry.engine.progress;
    const ok = outcome.state === "done";
    try { this.noteContext(entry, true); } catch { /* 저장소가 닫혔다 */ }
    const patch: BotRunPatch = {
      ...this.patchOf(entry),
      state: outcome.state, endedAt: this.now(), error: outcome.error,
      reply: ok ? replyOf(progress) : null,
      activity: activityOf(progress, { final: true, failed: !ok }),
      turns: progress.turns, costUsd: progress.costUsd, usage: progress.usage,
    };
    this.live.delete(entry.run.id);
    if (entry.engine.closed.size) {
      this.settledAsks.set(entry.run.id, entry.engine.closed);
      if (this.settledAsks.size > 20) this.settledAsks.delete(this.settledAsks.keys().next().value!);
    }
    this.dropControl(entry.run.id);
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
    try {
      for (const name of readdirSync(path.join(this.options.botsDirectory, ".live"))) if (!live.has(name.split(".")[0]!)) rmSync(path.join(this.options.botsDirectory, ".live", name), { force: true });
    } catch { /* 줄 파일이 없다 */ }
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
