import { acceptedGuide, guideCurrent, readGuide } from "./turn-guide";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, linkSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { evicted, evictWarm, fileIdentity, MAX_WARM_IDLE_MS, offerState, overlaps, publishOffer, readLease, sealOf, WARM_FOLDER, WARM_HANDOFF_MS, WARM_POLL_MS, warmBeatAge, warmDirectory, withdrawOffer, writeWarmPlan } from "./warm";
import path from "node:path";
import { chatAnswerError, NATIVE_BOT_ENGINE_LABELS, type AgentUsage, type ChatActivity, type ChatAnswerInput, type ChatChanges, type ChatRateLimitWait, type NativeBot, type NativeBotEngine } from "@relay/core";
import { selfCommand } from "../../web/control";
import { trialRefusal } from "../../staging";
import { answerLine, APPROVAL_MS, parseAnswerLine, QUESTION_MS, type RunAsks } from "./asks";
import { InventoryChat } from "./inventory-chat";
import { ToolImages } from "./tool-images";
import { codexProfile } from "./agent-homes";
import type { Environment } from "./inventory-scan";
import { permissionLine, userLine } from "./claude.engine";
import { BOT_ENGINES, type BotEngine } from "./engines";
import { botHome, turnsDirectory } from "./home";
import { activityOf, botEnvironment, createEngineState, GOAL_PAUSE, GOAL_STOP, isRateLimited, parseRateLimitReset, replyOf, saysRateLimited, type ClosedAsk, type EngineAsk, type EngineState } from "./progress";
import { BEAT_FILE, beatAge, closedControl, ERR_FILE, EXIT_FILE, killTree, OUT_FILE, PIDS_FILE, readExit, readPids, readRunSpec, RUN_FILE, tailText, type RunAttempt, type RunExit, type RunSpec } from "./shim";
import { BOT_RUN_ID, NATIVE_BOT_ID, type BotRun, type BotRunKind, type BotRunPatch, type BotRunScope, type BotStorage } from "./store";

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
  /**
   * 이 차례가 워밍 대상이 될 수 있을 때 준다(이 PC에서 도는 Codex 봇의 일반 채팅). files는 CLI가 세션을 열 때 읽는 지침 파일이고,
   * paths는 이 봇이 쓰는 폴더다. 실제로 쉬게 둘지는 실행기가 설정과 띄울 때의 사정을 보고 정한다.
   */
  warm?: { files: string[]; paths: string[] };
};

/** 실행 폴더가 정해진 뒤의 파일 자리. n번째 시도의 글과 설정, MCP 설정(봇의 집 폴더 밖이다). */
export type RunFiles = { dir: string; textPath: (attempt: number) => string; settingsPath: (attempt: number) => string; mcpPath: string };

export type EnqueueInput = {
  inventorySaid?: string;
  /** 저장소가 정해 준 실행 ID. 주면 이 차례는 bot의 사본으로 돌고, 도는 사이 봇 설정이 바뀌어도 달라지지 않는다. */
  id?: string;
  bot: NativeBot;
  scope?: BotRunScope;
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

/** 차례 동안 바뀐 파일을 세는 곳(src/vcs/turns.ts). dir은 그 차례의 기록 폴더다. 모두 기다리지 않고 바로 돌아온다. */
export interface TurnWatcher {
  /** 방금 띄웠다. 지금의 작업 폴더를 남긴다. */
  begin(dir: string, run: BotRun, bot: NativeBot | null): void;
  /** 답이 왔다. 끝나기 전에 미리 센다. */
  count(dir: string): void;
  /** 끝나지 않고 이어서 돈다. 센 것을 버린다. */
  again(dir: string): void;
  /** 끝났다. keep이면 다음에 또 셀 수 있게 앞의 모습을 남기고, late면 끝난 지 오래라 새로 세지 않는다. 볼 것이 없으면 null이다. */
  finish(dir: string, how?: { keep?: boolean; late?: boolean }): Promise<Omit<ChatChanges, "run">[]> | null;
}

export type BotRunnerOptions = {
  inventoryEnvironment?: () => Environment;
  inventoryDigest?: (bot: NativeBot, cwd?: string) => string;
  store: BotStorage;
  /** 없으면 바뀐 파일을 세지 않는다. */
  turns?: TurnWatcher;
  /** 차례가 끝난 뒤 바뀐 파일을 다 셀 때까지 알림을 미루는 한도(시험용). */
  countMs?: number;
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
  accountKey?: (engine: NativeBotEngine) => string;
  accountMeta?: (engine: NativeBotEngine) => { id: string; label: string };
  /** 사용량 한도 도달 시 토큰 충전까지 자동 대기 후 재시작할지(기본 true). */
  rateLimitAutoWait?: boolean;
  /** 한도 대기 중 토큰 충전 여부를 확인하는 주기(ms, 기본 2분). */
  rateLimitPollMs?: number;
  /** 한도 대기 중 구독 사용량을 신선하게 조회한다. */
  probeUsage?: (engine: NativeBotEngine) => Promise<AgentUsage | null>;
  /**
   * 답이 끝난 Codex 지킴이를 이만큼(ms, 길어야 2분) 쉬게 두고 같은 대화의 다음 차례를 그 프로세스로 돌린다. 0이거나 없으면 쓰지 않는다(기본).
   * 저장소의 허가를 받아 띄우는 실행기(approve)에서는 쓰지 않는다.
   */
  warmIdleMs?: number;
};

/** 쉬고 있거나 차례를 도는 워밍 지킴이. 이 서버가 띄운 것만 안다(서버가 다시 뜨면 잊는다). */
type Warmer = { id: string; dir: string; key: string; botId: string; threadId: string; paths: string[]; /** 지금 돌거나 마지막으로 돈 실행. */ runId: string };
/** 이 차례를 워밍 대상으로 띄울 때 쓰는 것. key가 같은 쉬는 지킴이에게만 넘긴다. */
type WarmLaunch = { key: string; paths: string[]; idleMs: number };
/** 쉬는 지킴이가 이만큼보다 일찍 끝날 예정이면 넘기지 않는다. */
const WARM_MARGIN_MS = 1_500;
/** 쉬는 지킴이의 beat가 이보다 오래됐으면 넘기지 않는다(쉬는 동안 2초마다 쓴다). */
const WARM_FRESH_MS = 6_000;
const CHANGED = "줄 서 있는 동안 실행 폴더의 내용이 바뀌어 시작하지 않았습니다. 다시 보내 주세요.";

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
  stoppingGoal?: Promise<boolean>;
  /** 쉬는 지킴이에게 넘기고 답을 기다리는 중이다. 지킴이가 맡았거나 실행기가 거둔 것이 확인되면 지운다. */
  handoff?: { warmer: Warmer; at: number; warm: WarmLaunch } | null;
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
/** 차례가 끝난 것을 이보다 늦게 알았으면(그 사이 서버가 꺼져 있었다) 지금의 파일은 그 차례의 것이 아니다. */
const LATE_MS = 60_000;
const CONTEXT_MS = 3_000;
/** 차례가 끝난 뒤 바뀐 파일을 다 셀 때까지 답을 미루는 한도. */
const COUNT_MS = 1_500;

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
  private readonly refreshGuide = new Map<string, () => void>();
  private readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(run: BotRun) => void>();
  private readonly watchers = new Set<(run: BotRun) => void>();
  /** 한도 대기 중인 실행의 다음 확인 시각과 진행 중인 조회. */
  private readonly rateWaits = new Map<string, { nextProbeAt: number; probing: boolean }>();
  /** 수동 재시도·계정 전환·토큰 충전 확인으로 즉시 다시 띄울 실행 ID. */
  private readonly manualResumes = new Set<string>();
  private readonly inventoryChats = new Map<string, InventoryChat>();
  /** 방금 끝난 차례에서 지킴이가 닫은 물음. 답을 전한 직후 차례가 끝나도 그 답이 닿았는지 알 수 있게 잠깐 둔다. */
  private readonly settledAsks = new Map<string, Map<string, ClosedAsk>>();
  /** 이 서버가 워밍 대상으로 띄운 지킴이들. */
  private readonly warmers = new Map<string, Warmer>();
  /** 끝났지만 바뀐 파일을 아직 세는 차례. 다 세거나 cut을 부르면 끝났다고 알리고 done이 풀린다. */
  private readonly counts = new Map<string, { done: Promise<void>; cut: () => void }>();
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
  private turnDir(runId: string) { return path.join(turnsDirectory(this.options.botsDirectory), runId); }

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
    // 다시 뜬 서버는 이미 끝난 차례를 알리지 않는다. 바뀐 파일을 세던 차례는 세지 않은 채 지금 알린다.
    for (const { cut } of [...this.counts.values()]) cut();
    for (const entry of this.live.values()) this.save(entry, true);
    this.live.clear();
    this.refreshGuide.clear();
    for (const chat of this.inventoryChats.values()) chat.close();
    this.inventoryChats.clear();
    this.rateWaits.clear();
    this.manualResumes.clear();
    // 다시 뜬 서버는 앞서 쉬던 지킴이를 다시 쓰지 않는다. 그 지킴이들은 쉬는 시간이 지나면 스스로 끝난다.
    this.warmers.clear();
  }

  /** 차례를 줄에 넣는다. 자리가 있으면 바로 띄운다. 돌려주는 실행의 상태는 `queued`나 `running`이다. */
  enqueue(input: EnqueueInput): BotRun {
    const limitMs = Math.max(0, input.limitMs ?? this.options.turnMs ?? 0);
    const idleLimitMs = Math.max(0, input.idleLimitMs ?? this.options.idleTimeoutMs ?? DEFAULT_IDLE_MS);
    const created = this.store.createRun({
      ...(input.id ? { id: input.id, bot: input.bot } : {}), ...(input.scope ? { scope: input.scope } : {}), botId: input.bot.id, kind: input.kind, threadId: input.threadId, deliveryId: input.deliveryId, sessionId: input.sessionId, resume: input.resume, limitMs,
    });
    const dir = this.dir(created);
    try {
      mkdirSync(dir, { recursive: true });
      mkdirSync(path.join(this.options.botsDirectory, ".live"), { recursive: true });
      const named = (name: string, extension: string) => (attempt: number) => path.join(dir, `${name}${attempt === 0 ? "" : `-${attempt + 1}`}.${extension}`);
      const files: RunFiles = { dir, textPath: named("in", "txt"), settingsPath: named("settings", "json"), mcpPath: mcpFile(this.options.botsDirectory, created.id) };
      const savePlan = () => {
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
          if (plan.warm && spec.protocol === "codex" && !spec.fallback) spec.warm = { files: [...plan.warm.files], paths: [...plan.warm.paths] };
        }
        writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(spec, null, 2), "utf8");
        writeFileSync(sealFile(this.options.botsDirectory, created.id), this.sealOf(dir), "utf8");
      };
      savePlan();
      if (this.options.launch !== false && existsSync(path.join(dir, "guide.json"))) this.refreshGuide.set(created.id, savePlan);
    } catch (error) {
      const failed = this.store.updateRun(created.id, { state: "failed", endedAt: this.now(), error: `실행을 준비하지 못했습니다: ${(error as Error).message}` })!;
      return failed;
    }
    if (input.inventorySaid !== undefined && this.options.inventoryEnvironment && created.kind === "chat" && created.threadId &&
        !created.deliveryId && !created.scope?.room && input.bot.level === "full") {
      this.inventoryChats.set(created.id, new InventoryChat(dir, created.id, created.botId, this.options.inventoryEnvironment, input.inventorySaid));
    }
    this.pump();
    return this.store.run(created.id) ?? created;
  }

  /** 사용자가 중단한 목표는 다음 세션 재개 때 다시 돌지 않도록 먼저 CLI에서 해제한다. */
  async stopChat(runId: string): Promise<boolean> {
    const run = this.store.run(runId);
    if (run?.state !== "running") return this.stop(runId);
    const entry = this.live.get(runId) ?? this.attach(run);
    if (entry.stoppingGoal) return entry.stoppingGoal;
    this.read(entry);
    const goal = entry.engine.progress.goal;
    if (!goal || (goal.status !== "active" && goal.status !== "starting") ||
        (entry.bot.id !== "codex" && entry.bot.id !== "claude") || !this.tell(runId, GOAL_STOP + "\n")) return this.stop(runId);
    entry.stoppingGoal = (async () => {
      // 제어 응답이 없거나 CLI가 멎어도 사용자가 누른 중단은 반드시 실행한다.
      const until = Date.now() + 2_000;
      while (Date.now() < until && this.live.get(runId) === entry) {
        await new Promise(resolve => setTimeout(resolve, 60));
        this.read(entry);
        if (entry.engine.progress.goal?.status === "cleared" || readExit(entry.dir)) break;
      }
      return this.stop(runId);
    })();
    return entry.stoppingGoal;
  }

  pauseGoal(runId: string): boolean {
    const entry = this.live.get(runId);
    return entry?.bot.id === "codex" && entry.engine.progress.goal?.status === "active" && !entry.stoppingGoal && this.tell(runId, GOAL_PAUSE + "\n");
  }

  /** 차례를 멈춘다. 줄 서 있으면 띄우지 않고, 돌고 있으면 지킴이와 그 자식을 끝낸다. 멈췄으면 true다. */
  stop(runId: string): boolean {
    const run = this.store.run(runId);
    if (!run || !this.store.isLive(run)) return false;
    this.rateWaits.delete(runId);
    this.manualResumes.delete(runId);
    const entry = this.live.get(runId) ?? (run.state === "running" ? this.attach(run) : null);
    if (run.state === "queued") {
      const activity: ChatActivity | null = run.activity?.rateLimit ? {
        ...run.activity, queued: false, waiting: undefined, rateLimit: undefined,
        ...(run.activity.goal ? { goal: { ...run.activity.goal, status: "stopped" } } : {}),
      } : run.activity;
      const stopped = this.store.updateRun(runId, { state: "stopped", endedAt: this.now(), error: null, ...(activity !== run.activity ? { activity } : {}) });
      this.dropControl(runId);
      // 사용량 한도로 기다리던 차례면 그 전에 바꾼 파일이 있다.
      if (stopped) this.ended(stopped, true);
      return true;
    }
    if (entry) {
      if (entry.handoff) this.cancelHandoff(entry);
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
  say(runId: string, text: string, images: readonly string[] = [], said?: string): boolean {
    const run = this.store.run(runId);
    if (!run || !this.store.isLive(run)) return false;
    const engine = this.settings(run)?.engine;
    const followUp = engine === "claude" && run.kind === "chat" && !run.scope?.room && !(said ?? text).trimStart().startsWith("/");
    const line = images.length && engine === "codex"
      ? `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, images: [...images], parent_tool_use_id: null })}\n`
      : userLine(text, followUp);
    const sent = this.tell(runId, line);
    if (sent) this.inventoryChats.get(runId)?.steer(said ?? "");
    return sent;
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
    if (this.inventoryChats.get(runId)?.answer(entry.engine.progress.asks, input, this.now())) {
      entry.dirty = true;
      this.save(entry, true);
      return { ask, confirm: false };
    }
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
    return sealOf(dir);
  }

  /**
   * 줄 서 있던 차례의 실행 폴더가 넣은 그대로인지. 실행 폴더는 봇의 집 폴더 안에 있어, 앞 차례의 봇이 다음 차례의
   * 명령을 바꿔 제 권한을 넓힐 수 있다. 집 폴더 밖에 둔 지문과 맞을 때만 띄운다.
   */
  private sealed(run: BotRun): boolean {
    let seal: string;
    // 사본으로 도는 차례는 늘 지문을 남긴다. 없으면 지워진 것이다.
    try { seal = readFileSync(sealFile(this.options.botsDirectory, run.id), "utf8"); } catch { return !run.bot; }
    try { return seal === this.sealOf(this.dir(run)); } catch { return false; }
  }

  private dropControl(runId: string) {
    this.refreshGuide.delete(runId);
    this.inventoryChats.get(runId)?.close();
    this.inventoryChats.delete(runId);
    const file = controlFile(this.options.botsDirectory, runId);
    for (const target of [file, file + ".cursor", closedControl(file), mcpFile(this.options.botsDirectory, runId), sealFile(this.options.botsDirectory, runId)]) { try { rmSync(target, { force: true }); } catch { /* 다음에 지운다 */ } }
  }

  /** 그 채팅의 일지 폴더를 지운다(채팅을 지울 때). 도는 차례는 먼저 멈춘다. */
  removeThread(threadId: string): void {
    this.evictWarmers((warmer) => warmer.threadId === threadId);
    for (const run of this.store.runsForThread(threadId)) {
      if (this.store.isLive(run)) this.stop(run.id);
      this.removeJournal(this.dir(run));
    }
  }

  /** 그 봇의 도는 차례를 모두 멈춘다(봇을 지우거나 끌 때). */
  stopBot(botId: string): void {
    for (const run of this.store.liveRuns()) if (run.botId === botId) this.stop(run.id);
    // 쉬는 지킴이의 CLI는 봇의 집 폴더에서 떠 있다. 폴더를 지울 수 있게 기다리지 않고 바로 끝낸다.
    for (const warmer of [...this.warmers.values()]) if (warmer.botId === botId) { this.killWarmer(warmer.dir); this.dropWarmer(warmer); }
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

  /** 끝난 차례의 바뀐 파일을 세는 중이면 끝났다고 알릴 때를 준다. 아니면 undefined다. */
  counted(runId: string): Promise<void> | undefined { return this.counts.get(runId)?.done; }

  /**
   * 끝났다고 알린다. 바뀐 파일을 셀 차례면 센 뒤에 알린다: 대화를 두는 저장소는 끝났다는 알림 뒤에 답을 고치지 않는다.
   * 답이 오면 미리 세기 시작하므로 대개 바로 끝난다. 큰 저장소에서 오래 걸리면 답을 붙잡지 않고, 바뀐 파일 없이 알린다.
   */
  private ended(run: BotRun, late = false) {
    const found = this.options.turns?.finish(this.turnDir(run.id), { keep: run.state === "interrupted", late });
    if (!found) { this.notify(run); return; }
    let end!: () => void;
    const counting = { done: new Promise<void>((go) => { end = go; }), cut: () => finish([]) }, timer = setTimeout(counting.cut, this.options.countMs ?? COUNT_MS);
    const finish = (changes: Awaited<typeof found>) => {
      clearTimeout(timer); end();
      // 이미 알렸거나, 끊긴 차례를 다시 확인해 새로 세는 중이다.
      if (this.counts.get(run.id) !== counting) return;
      this.counts.delete(run.id);
      let last = run;
      try {
        if (changes.length) last = this.store.updateRun(run.id, { activity: { ...(run.activity ?? { tools: 0, notes: [], errors: [] }), changes: changes.map((item) => ({ run: run.id, ...item })) } }) ?? run;
        // 그 사이 다시 확인하기 시작했으면 끝난 것이 아니다.
        if (this.store.isLive(this.store.run(run.id) ?? last)) return;
      } catch { /* 저장소가 닫혔다. 끝난 것은 이미 적혀 있다 */ }
      this.notify(last);
    };
    this.counts.set(run.id, counting);
    void found.then(finish, () => finish([]));
  }

  private notify(run: BotRun) {
    for (const listener of this.listeners) { try { listener(run); } catch { /* 듣는 쪽의 오류로 실행기가 멈추지 않는다 */ } }
  }

  private schedule() {
    if (this.closed || this.timer) return;
    // 넘긴 차례를 지킴이가 맡았는지는 짧은 간격으로 본다.
    const handing = [...this.live.values()].some((entry) => entry.handoff);
    const timer = setTimeout(() => { this.timer = null; this.tick(true); }, handing ? Math.min(this.tickMs, WARM_POLL_MS) : this.live.size ? this.tickMs : this.idleMs);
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
    let idleLimitMs = 0, managed = false, cwd: string | undefined;
    try { const spec = readRunSpec(dir); cwd = spec.cwd; idleLimitMs = Math.max(0, spec.idleLimitMs ?? 0); managed = Boolean(spec.asks); } catch { /* 실행 파일이 아직 없거나 지워졌다 */ }
    const entry: Live = {
      run, dir, bot: this.botEngine(run), engine: this.engineFor(run, cwd), offset: 0, carry: Buffer.alloc(0), dirty: false, savedAt: 0,
      spawnedAt, staleSince: null, finishedSince: null, contextAt: 0, accepted: run.accepted === true, idleLimitMs, managed,
    };
    // 서버가 다시 떠서 일지를 처음부터 읽을 때, 이미 답한 물음을 다시 묻지 않는다. 일지의 열림·닫힘과 줄 파일의 답을 견줘, 아직 답하지 않은 물음만 남긴다.
    try {
      const guide = readGuide(dir);
      if (run.resume && entry.bot.id === "antigravity" && guide?.compact) entry.engine.compactSession = run.sessionId;
      if (guide?.objective) entry.engine.progress.goal = { objective: guide.objective, status: "starting" };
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

  private engineFor(run: BotRun, cwd?: string): EngineState {
    const bot = this.settings(run);
    const state = createEngineState({ timestampSteps: Boolean(run.scope?.room), suggestRules: bot?.level === "work" });
    const directory = this.options.dataDirectory;
    if (directory && run.threadId && bot && bot.engine !== "grok") {
      const home = botHome(this.options.botsDirectory, run.botId);
      const roots = bot.level === "full" ? undefined : [home, cwd ?? home, ...bot.projectPaths, path.join(directory, "chat-uploads")];
      state.images = new ToolImages(directory, run.threadId, cwd ?? home, roots);
    }
    return state;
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
        // Claude가 모델마다 따로 둔 한도는 이 차례의 모델 것만 본다. 다른 모델의 한도가 찼다고 기다리지 않는다.
        const model = (current.model ?? this.settings(current)?.model ?? "").toLowerCase();
        const mine = (group: string | undefined) => rl.engine !== "claude" || !group || !model || model.includes(group.toLowerCase());
        const maxed = windows.filter((item) => item.ratio >= 0.99 && (!item.resetsAt || item.resetsAt * 1_000 > at) && mine(item.group));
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
    if (!this.sealed(run)) return this.refuse(run, CHANGED);
    const queued = this.settings(run);
    if (queued && this.options.inventoryDigest) {
      try {
        const file = path.join(dir, "inventory.json");
        const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
        const current = run.bot || !saved ? queued : { ...queued, model: saved.model };
        if ((saved?.digest ?? "") !== this.options.inventoryDigest(current, run.scope?.workDir ?? undefined))
          return this.refuse(run, "대기 중 Inventory 설정이 바뀌었습니다. 도구를 확인하고 다시 보내세요.");
      } catch { return this.refuse(run, "실행 전에 Inventory 설정을 확인하지 못했습니다."); }
    }
    const rebuild = this.refreshGuide.get(run.id);
    this.refreshGuide.delete(run.id);
    if (existsSync(path.join(dir, "guide.json"))) {
      const current = this.store.bot(run.botId);
      const stale = "대기 중 지침이나 기억이 바뀌어 실행을 중단했습니다. 다시 보내세요.";
      try {
        if (!current?.enabled) return this.refuse(run, stale);
        if (!guideCurrent(this.options.botsDirectory, dir, run, current, this.options.accountKey?.((run.bot ?? current).engine))) {
          if (!rebuild || !this.sealed(run)) return this.refuse(run, stale);
          rebuild();
          if (!this.sealed(run) || !guideCurrent(this.options.botsDirectory, dir, run, current, this.options.accountKey?.((run.bot ?? current).engine))) return this.refuse(run, stale);
        }
      } catch { return this.refuse(run, stale); }
    }
    const kept = trialRefusal(this.settings(run));
    if (kept) return this.refuse(run, kept);
    if (!this.store.claimRun(run.id, at)) return false;
    this.manualResumes.delete(run.id);
    this.rateWaits.delete(run.id);
    const bot = this.settings(run);
    let clearedActivity: ChatActivity | undefined;
    if (run.activity?.rateLimit) {
      const { rateLimit: _rl, queued: _q, waiting: _w, ...rest } = run.activity;
      clearedActivity = rest;
    }
    // 여기서부터 이 실행은 이 서버의 것이다. 쉬는 지킴이에게 넘길지, 새 프로세스로 돌릴지를 한 번만 정한다.
    const warm = this.warmLaunch(run, dir, bot);
    const match = warm ? this.matchWarmer(run, warm) : null;
    if (this.warmers.size) this.evictContending(run, dir, bot, warm, match);
    if (match && warm) {
      if (publishOffer(match.dir, { runId: run.id, seal: this.sealOf(dir), at: Date.now() })) {
        match.runId = run.id;
        const claimed = { ...run, state: "running" as const, startedAt: at, ...(clearedActivity ? { activity: clearedActivity } : {}) };
        const started = (clearedActivity ? this.store.updateRun(run.id, { activity: clearedActivity }) : this.store.run(run.id)) ?? claimed;
        this.attach(started, at).handoff = { warmer: match, at: Date.now(), warm };
        this.options.turns?.begin(this.turnDir(run.id), started, bot);
        if (clearedActivity) this.emitProgress(started);
        return true;
      }
      this.dropWarmer(match);
    }
    const pid = this.spawnShim(run, dir, bot, warm);
    if (!pid) {
      return this.refuse(run, "봇 프로세스를 띄우지 못했습니다.");
    }
    const started = this.store.updateRun(run.id, { pid, ...(clearedActivity ? { activity: clearedActivity } : {}) }) ?? { ...run, state: "running" as const, pid, startedAt: at, ...(clearedActivity ? { activity: clearedActivity } : {}) };
    this.attach(started, at);
    this.options.turns?.begin(this.turnDir(run.id), started, bot);
    if (clearedActivity) this.emitProgress(started);
    return true;
  }

  /** 지킴이를 분리해 띄운다. warm이면 답이 끝난 뒤 쉬며 다음 차례를 받을 자리를 함께 준다. 띄우지 못했으면 undefined다. */
  private spawnShim(run: BotRun, dir: string, bot: NativeBot | null, warm: WarmLaunch | null): number | undefined {
    if (!bot) return undefined;
    const env = botEnvironment(this.options.env ?? process.env, {
      ...BOT_ENGINES[bot.engine].env?.(bot),
      ...this.options.accountEnv?.(bot.engine),
      RELAY_BOT_ID: run.botId, RELAY_RUN_ID: run.id, RELAY_SKIP_HOOK_INSTALL: "1", RELAY_BOT_ENGINE: bot.engine,
      ...(bot.engine === "antigravity" ? { RELAY_BOT_ACCOUNT: this.options.accountMeta?.(bot.engine)?.id ?? "default" } : {}),
      ...(run.resume ? { RELAY_BOT_RESUME: run.sessionId } : {}),
      ...(run.threadId ? { RELAY_CHAT_ID: run.threadId } : {}),
      ...(this.options.dataDirectory ? { RELAY_DATA_DIR: this.options.dataDirectory } : {}),
    });
    const [command, ...prefix] = this.options.shimCommand ?? [...workerCommand(), "bot-run"];
    let warmDir: string | null = null;
    if (warm && run.threadId) {
      try {
        warmDir = warmDirectory(this.options.botsDirectory, run.id);
        rmSync(warmDir, { recursive: true, force: true });
        mkdirSync(warmDir, { recursive: true });
        writeWarmPlan(warmDir, { idleMs: warm.idleMs });
      } catch { warmDir = null; /* 쉬게 두지 못할 뿐이다 */ }
    }
    let pid: number | undefined;
    try {
      // 분리해 띄운다. 서버와 파이프로 이어지지 않으므로 서버가 끝나도 지킴이와 봇은 계속 돈다.
      const child = spawn(command!, [...prefix, dir, ...(warmDir ? ["--warm", warmDir] : [])], { detached: true, stdio: "ignore", windowsHide: true, env, cwd: dir });
      child.once("error", () => { /* 띄우지 못하면 beat가 생기지 않아 아래에서 끊긴 것으로 처리된다 */ });
      child.unref();
      pid = child.pid;
    } catch { pid = undefined; }
    if (pid && warm && warmDir && run.threadId) this.warmers.set(run.id, { id: run.id, dir: warmDir, key: warm.key, botId: run.botId, threadId: run.threadId, paths: warm.paths, runId: run.id });
    return pid;
  }

  private get warmIdleMs() { return Math.min(MAX_WARM_IDLE_MS, Math.max(0, this.options.warmIdleMs ?? 0)); }

  /**
   * 이 차례를 워밍 대상으로 띄울 수 있으면 그 열쇠를 돌려준다. 열쇠는 CLI 프로세스가 무엇으로 떠 있는지를 모두 담는다:
   * 봇 설정, 실행 파일과 그 판, 띄운 폴더·환경·인자, 세션을 여는 값(권한·모델), 추론 강도, 물음 규칙, 로그인 계정, 지침 파일의 내용, Relay의 판.
   * 하나라도 다르면 다른 열쇠가 되어 쉬는 지킴이에게 넘기지 않는다. 읽지 못한 것이 있으면 대상이 아니다.
   */
  private warmLaunch(run: BotRun, dir: string, bot: NativeBot | null): WarmLaunch | null {
    const idleMs = this.warmIdleMs;
    // 저장소의 허가를 받아 띄우는 실행기와 봇 사본으로 도는 차례(원격 저장소가 맡긴 것), 예약·전달은 대상이 아니다.
    if (!idleMs || this.options.approve || run.bot || run.kind !== "chat" || !run.threadId || bot?.engine !== "codex") return null;
    try {
      const spec = readRunSpec(dir);
      if (spec.protocol !== "codex" || !spec.control || !spec.warm || spec.fallback) return null;
      const first = JSON.parse(readFileSync(path.join(dir, spec.attempts[0]!.stdin), "utf8")) as { thread?: Record<string, unknown>; effort?: unknown };
      const { threadId: _threadId, ...thread } = first.thread ?? {};
      const cli = fileIdentity(spec.command), self = fileIdentity(process.execPath);
      if (!cli || !self) return null;
      const files = spec.warm.files.map((file) => { try { return createHash("sha256").update(readFileSync(file)).digest("hex"); } catch { return null; } });
      const key = createHash("sha256").update(JSON.stringify([
        run.botId, run.threadId, bot, readGuide(dir)?.warm, spec.command, cli, self, spec.cwd, spec.env ?? null, spec.attempts[0]!.args, thread, first.effort ?? null,
        spec.limitMs, spec.idleLimitMs ?? null, spec.asks ?? null, this.options.accountEnv?.(bot.engine) ?? null, this.options.accountMeta?.(bot.engine)?.id ?? null, spec.warm.files, files,
      ])).digest("hex");
      return { key, paths: spec.warm.paths, idleMs };
    } catch { return null; }
  }

  /**
   * 이 차례를 넘겨받을 쉬는 지킴이. 같은 열쇠로 떠서 같은 채팅의 앞 차례를 정상으로 마쳤고, 그 CLI 세션을 이어 가는 차례일 때만이다.
   * 앞 차례의 정산이 끝났고(DB에 done), 지킴이가 그 차례를 떠나 쉬고 있으며, 곧 끝날 예정이 아니어야 한다.
   */
  private matchWarmer(run: BotRun, warm: WarmLaunch): Warmer | null {
    if (!run.resume || !run.sessionId) return null;
    const now = Date.now();
    for (const warmer of this.warmers.values()) {
      if (warmer.key !== warm.key || warmer.botId !== run.botId || warmer.threadId !== run.threadId) continue;
      const previous = this.store.run(warmer.runId), lease = readLease(warmer.dir), age = warmBeatAge(warmer.dir, now);
      if (previous?.state === "done" && previous.sessionId === run.sessionId && lease?.state === "idle" && lease.last === warmer.runId && lease.sessionId === run.sessionId
        && lease.idleUntil !== null && lease.idleUntil - now > WARM_MARGIN_MS && age !== null && age < WARM_FRESH_MS && !evicted(warmer.dir)) return warmer;
    }
    return null;
  }

  private dropWarmer(warmer: Warmer) { this.warmers.delete(warmer.id); }

  /** 맞는 지킴이에게 끝내라고 알리고 잊는다. 도는 중이던 지킴이는 그 차례가 끝난 뒤 쉬지 않고 끝난다. */
  private evictWarmers(match: (warmer: Warmer) => boolean) {
    for (const warmer of [...this.warmers.values()]) if (match(warmer)) { evictWarm(warmer.dir); this.dropWarmer(warmer); }
  }

  /**
   * 새 차례가 뜰 때 자리를 비킬 지킴이를 끝낸다: 같은 봇의 다른 차례(다른 채팅이거나 설정이 달라졌다)와, 쓰는 폴더가 겹치는 다른 봇의 차례다.
   * 쉬는 지킴이는 실행 자리를 차지하지 않으므로 새 차례는 기다리지 않고 바로 뜬다.
   */
  private evictContending(run: BotRun, dir: string, bot: NativeBot | null, warm: WarmLaunch | null, keep: Warmer | null) {
    for (const warmer of [...this.warmers.values()]) if (!existsSync(warmer.dir) || readLease(warmer.dir)?.state === "closed") this.dropWarmer(warmer);
    let paths = warm?.paths;
    if (!paths) { try { paths = [readRunSpec(dir).cwd, ...(bot?.projectPaths ?? [])]; } catch { paths = bot?.projectPaths ?? []; } }
    this.evictWarmers((warmer) => warmer !== keep && (warmer.botId === run.botId || overlaps(warmer.paths, paths!)));
  }

  /** 워밍 지킴이와 그 CLI를 바로 끝낸다. 살아 있다는 표시가 최근일 때만이다(PID는 다시 쓰일 수 있다). */
  private killWarmer(dir: string) {
    const lease = readLease(dir), age = warmBeatAge(dir, Date.now());
    evictWarm(dir);
    if (!lease || lease.state === "closed" || age === null || age >= this.staleMs) return;
    if (process.platform !== "win32" && lease.child) killTree(lease.child);
    killTree(lease.shim);
  }

  /** 넘긴 차례를 멈춘다. 거두었으면 아무도 돌리지 않고, 이미 지킴이가 맡았으면 그 지킴이를 끝낸다. */
  private cancelHandoff(entry: Live) {
    const { warmer } = entry.handoff!;
    entry.handoff = null;
    this.dropWarmer(warmer);
    if (withdrawOffer(warmer.dir, entry.run.id)) evictWarm(warmer.dir);
    else this.killWarmer(warmer.dir);
  }

  /**
   * 넘긴 차례를 누가 맡았는지 정한다. 아직 모르면 false(다음에 다시 본다), 정해졌으면 true다. 실패로 마쳤을 때도 false다.
   * - 지킴이가 맡았으면 그대로 일지를 읽는다.
   * - 지킴이가 CLI에 보내기 전에 돌려보냈으면 새 프로세스로 돌린다. 실행 폴더가 바뀌었다는 것이면 돌리지 않는다.
   * - 제때 맡지 않으면 거둔다. 거두기에 성공했을 때만 새 프로세스로 돌린다. 실패했으면 지킴이가 맡은 것이다.
   * 같은 실행을 두 번 보내는 길은 없다.
   */
  private settleHandoff(entry: Live): boolean {
    const { warmer, at, warm } = entry.handoff!;
    const cold = (): boolean => {
      entry.handoff = null;
      this.dropWarmer(warmer);
      const pid = this.spawnShim(entry.run, entry.dir, this.settings(entry.run), warm);
      if (!pid) { this.settle(entry, { state: "failed", error: "봇 프로세스를 띄우지 못했습니다." }); return false; }
      entry.spawnedAt = this.now();
      try { entry.run = this.store.updateRun(entry.run.id, { pid }) ?? entry.run; } catch { /* 다음에 다시 적는다 */ }
      return true;
    };
    const decided = (): boolean | null => {
      // 지킴이가 이 차례를 시작했다는 표시는 실행 폴더에 남는다. 짧은 차례는 실행기가 보기도 전에 끝나 있을 수 있다.
      if (readPids(entry.dir).warm) { entry.handoff = null; return true; }
      const state = offerState(warmer.dir, entry.run.id);
      if (state === "accepted") {
        // 맡은 뒤에도 CLI에 보내기 전에는 돌려보낼 수 있다. 차례를 시작한 표시가 생겨야 지킴이의 것으로 확정한다.
        // 맡고 나서 소식이 끊겼으면 보냈는지 알 수 없다. 다시 보내지 않고 일지와 beat로 판단하게 둔다.
        if (Date.now() - at <= this.staleMs) return false;
        entry.handoff = null;
        return true;
      }
      if (state === "withdrawn") return cold();
      if (typeof state === "object") {
        if (state.refused !== "seal") return cold();
        entry.handoff = null;
        this.dropWarmer(warmer);
        this.settle(entry, { state: "failed", error: CHANGED });
        return false;
      }
      return null;
    };
    const first = decided();
    if (first !== null) return first;
    if (Date.now() - at < WARM_HANDOFF_MS) return false;
    if (withdrawOffer(warmer.dir, entry.run.id)) { evictWarm(warmer.dir); return cold(); }
    const second = decided();
    if (second !== null) return second;
    // 표시가 하나도 없다(자리가 지워졌다). 누가 맡았는지 알 수 없으므로 다시 보내지 않고, 일지와 beat로 판단하게 둔다.
    entry.handoff = null;
    this.dropWarmer(warmer);
    return true;
  }

  /** 띄우지 못한 차례를 실패로 마친다. */
  private refuse(run: BotRun, error: string): false {
    const failed = this.store.updateRun(run.id, { state: "failed", endedAt: this.now(), error });
    this.dropControl(run.id);
    if (failed) this.ended(failed, true);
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
      try {
        const profile = codexProfile(this.options.dataDirectory ?? path.dirname(this.options.botsDirectory), {
          ...(this.options.env ?? process.env), ...this.options.accountEnv?.("codex"),
        });
        progress.context = entry.bot.readContext(progress.sessionId, profile.home) ?? progress.context;
      } catch { /* 기록을 읽지 못하면 보이지 않을 뿐이다 */ }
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
    // 워밍 지킴이는 이 차례가 끝난 뒤에도 살아 다음 차례를 돌린다. 아직 이 차례를 맡고 있을 때만 끝낸다.
    if (pids.warm && readLease(pids.warm)?.run !== entry.run.id) return;
    if (process.platform !== "win32" && pids.child) killTree(pids.child);
    const shim = pids.shim ?? entry.run.pid;
    if (shim) killTree(shim);
  }

  private advance(entry: Live) {
    if (entry.stoppingGoal) return;
    const stored = this.store.run(entry.run.id);
    // 다른 프로세스가 이미 끝냈다(멈춤 등).
    if (!stored || stored.state !== "running") {
      this.live.delete(entry.run.id);
      this.inventoryChats.get(entry.run.id)?.close();
      this.inventoryChats.delete(entry.run.id);
      this.options.turns?.finish(this.turnDir(entry.run.id), { late: true })?.catch(() => { /* 기록은 오래되면 지워진다 */ });
      return;
    }
    if (entry.handoff && !this.settleHandoff(entry)) return;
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
      // 답은 왔는데 지킴이가 아직 정리 중이다. 잠깐 기다렸다가 답으로 마무리한다. 그동안 바뀐 파일을 미리 센다.
      if (entry.finishedSince === null) this.options.turns?.count(this.turnDir(entry.run.id));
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
    } else if (entry.finishedSince !== null) { this.options.turns?.again(this.turnDir(entry.run.id)); entry.finishedSince = null; }
    // 지킴이가 물음을 맡는 실행은 답할 시간도 지킴이가 잰다.
    if (!progress.finished && this.inventoryChats.get(entry.run.id)?.poll(progress.asks, at)) {
      entry.dirty = true;
      this.save(entry, true);
    }
    if (!entry.managed) for (const ask of progress.asks) if (ask.kind !== "question" && at - ask.at > (this.options.askMs ?? ASK_MS)) this.reply(entry, ask.id, "deny", UNANSWERED);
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
    // 다시 돌기 전에 멈추면 여기까지 바꾼 것을 보인다. 다시 돌면 처음에 남긴 것과 견준다.
    this.options.turns?.finish(this.turnDir(entry.run.id), { keep: true })?.catch(() => { /* 세지 못했으면 보이지 않을 뿐이다 */ });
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
    const accepted = this.patchOf(entry);
    const guide = acceptedGuide(entry.dir, { ...entry.run, ...accepted, state: outcome.state })?.summary;
    const patch: BotRunPatch = {
      ...accepted,
      state: outcome.state, endedAt: this.now(), error: outcome.error,
      reply: ok ? replyOf(progress) : null,
      activity: { ...activityOf(progress, { final: true, failed: !ok }), ...(guide ? { guide } : {}) },
      turns: progress.turns, costUsd: progress.costUsd, usage: progress.usage,
    };
    this.live.delete(entry.run.id);
    if (entry.engine.closed.size) {
      this.settledAsks.set(entry.run.id, entry.engine.closed);
      if (this.settledAsks.size > 20) this.settledAsks.delete(this.settledAsks.keys().next().value!);
    }
    this.dropControl(entry.run.id);
    const left = readExit(entry.dir)?.endedAt, quiet = left ? this.now() - left : beatAge(entry.dir, this.now()) ?? 0;
    let settled: BotRun | null = null;
    try { settled = this.store.updateRun(entry.run.id, patch); } catch { /* 저장소가 닫혔다 */ }
    if (settled) this.ended(settled, quiet > LATE_MS);
  }

  /**
   * 이 서버가 띄우지 않은 워밍 지킴이를 정리한다(서버가 다시 떴다). 살아 있으면 끝내라고 알리고, 이미 끝난 자리는 치운다.
   * 줄에 넣기만 하는 프로세스(CLI)는 서버의 지킴이를 건드리지 않는다.
   */
  private sweepWarm() {
    if (this.options.launch === false) return;
    const root = path.join(this.options.botsDirectory, WARM_FOLDER);
    let names: string[] = [];
    try { names = readdirSync(root); } catch { return; }
    const handing = new Set([...this.live.values()].flatMap((entry) => (entry.handoff ? [entry.handoff.warmer.id] : [])));
    const now = Date.now();
    for (const name of names) {
      if (this.warmers.has(name) || handing.has(name)) continue;
      const dir = path.join(root, name), age = warmBeatAge(dir, now);
      if (age !== null && age < this.staleMs && readLease(dir)?.state !== "closed") evictWarm(dir);
      else { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 다음에 지운다 */ } }
    }
  }

  private removeJournal(dir: string) {
    // 실행 폴더 꼴(`<bots>/<봇 ID>/runs/<실행 ID>`)일 때만 지운다.
    const relative = path.relative(this.options.botsDirectory, dir).split(path.sep);
    if (relative.length !== 3 || !NATIVE_BOT_ID.test(relative[0]!) || relative[1] !== "runs" || !BOT_RUN_ID.test(relative[2]!)) return;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* 잠긴 파일은 다음에 지운다 */ }
    this.removeTurn(relative[2]!);
  }

  /** 그 차례에 바뀐 파일의 기록을 지운다. 세는 중이면 다 센 뒤에 지운다. */
  private removeTurn(runId: string) {
    const remove = () => { try { rmSync(this.turnDir(runId), { recursive: true, force: true }); } catch { /* 다음에 지운다 */ } };
    const counting = this.counted(runId);
    if (counting) void counting.then(remove); else remove();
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
    this.sweepWarm();
    // 봇을 지우면 일지는 집 폴더와 함께 사라지고 이 기록만 남는다.
    try {
      for (const runId of readdirSync(turnsDirectory(this.options.botsDirectory))) if (BOT_RUN_ID.test(runId) && !live.has(runId) && this.now() - statSync(this.turnDir(runId)).mtimeMs >= keepMs) this.removeTurn(runId);
    } catch { /* 아직 기록한 차례가 없다 */ }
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
