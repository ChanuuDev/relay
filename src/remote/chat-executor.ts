import { acceptedGuide } from "../bots/native/turn-guide";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import {
  CHAT_GAVE_UP_TEXT, composeChatMessage, EXECUTION_BEAT_MS, executionNoteBatch, NATIVE_BOT_ENGINES, parseChatAnswer, ROOM_PREFACE_HEAD,
  type BotSchedule, type ChatActivity, type ChatAnswerInput, type ChatAttachment, type ChatDetailResponse, type ControlResult, type ExecutionBeatResponse, type ExecutionClaim, type ExecutionControl, type ExecutionEngine, type ExecutionEvent, type ExecutionPlan,
  type ExecutionReceipt, type ExecutionRef, type ExecutionRegister, type ExecutionRunsResponse, type ExecutionStartResponse, type NativeBot, type NativeBotEngine, type SessionReport, type TurnKind,
} from "@relay/core";
import { DELIVERY_NOTE, deliveryFollowUp, SCHEDULE_NOTE, tuned } from "../bots/native.adapter";
import { inventoryStamp } from "../bots/native/inventory";
import { botForEngine, engineAccount, policyDigestOf, registrationOf, workspaceScopeOf, type ReadAccount } from "../bots/native/binding";
import type { DeviceBotStore } from "../bots/native/device-store";
import { cleanWorkspaces, ensureWorkspace } from "../bots/native/home";
import type { HostedBotAdapter } from "../bots/native/hosted.adapter";
import { settlePlaces } from "../bots/native/memory-place";
import type { BotRunner, LaunchVerdict } from "../bots/native/runner";
import type { BotScheduler } from "../bots/native/scheduler";
import { isLiveRun, type BotRun, type BotRunScope } from "../bots/native/store";
import type { BotRegistry } from "../bots/registry";
import type { BotChatSyncRequest } from "../bots/types";
import { isTransient, type ChatLink } from "../chat/chat-link";
import type { DeviceFiles } from "../chat/device-files";
import type { ChatUploads } from "../chat/uploads";
import { fitWorkDir, openWorkDir } from "../chat/work-dir";
import { RelayError } from "../errors";
import { FolderLock } from "../storage/folder-lock";
import { localDirectory, writeJson } from "../storage/profile";

/*
 * 채팅 저장소가 접수한 차례를 이 PC에서 실행한다.
 *
 * 1. 저장소에 일을 청하고(claim) 실행을 준비해 줄에 넣는다(prepare).
 * 2. CLI를 띄우기 직전에 시작 허가(start)를 한 번 받는다. 허가를 받은 차례는 저장소가 다른 곳에 다시 건네지 않으므로, 두 번 실행되지 않는다.
 * 3. 진행과 결과를 순번을 매겨 하나씩 알린다(send). 닿지 못하면 같은 순번으로 다시 보낸다.
 *
 * 차례마다 장부(`local/execution/<실행 ID>.json`)를 남긴다. 서버가 다시 떠도 장부와 실행 기록(`local/runs`)으로 이어서 알리고,
 * 장부가 없는 실행은 「끊겼다」고만 알린다. 어느 경우에도 저절로 다시 실행하지 않는다.
 */

const API = "/api/v1/execution";
const PROGRESS_MS = 700;
const TICK_MS = 2_000;
const REGISTER_MS = 60_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** 끊긴 채 확인을 기다리는 장부를 두는 기간. */
const HELD_DAYS = 14;
const WORKSPACE_DAYS = 30;
const CHANGED = "넘기기로 확인한 뒤에 이 PC의 로그인 계정이나 봇의 권한이 바뀌었습니다. 넘길 내용을 다시 확인한 뒤 보내 주세요.";
const SEVERED = "보내는 중에 Relay가 다시 시작되어 봇에게 닿았는지 알 수 없습니다. 확인한 뒤 다시 보내 주세요.";
const NO_RECORD = "이 PC에 실행 기록이 남아 있지 않아 끝났는지 알 수 없습니다. 파일이 바뀌었을 수 있으니 확인한 뒤 다시 보내 주세요.";
const EMPTY: ChatActivity = { tools: 0, notes: [], errors: [], steps: [] };

type Settled = Extract<ExecutionEvent, { kind: "settled" }>;
type External = { adapterId: string; targetName: string; phase: "preparing" | "sending" | "waiting"; ref: Record<string, unknown> | null };
/** 파일에 남기는 것. 대화 내용은 적지 않는다. */
type Ledger = {
  schemaVersion: 1; ref: ExecutionRef; at: number; kind: TurnKind; engine: ExecutionEngine; botId: string | null;
  session: { key: string; resume: boolean } | null; accountScope: string | null; workspaceScope: string | null; home: string | null;
  /** 스페이스의 작업 디렉토리에서 띄웠으면 그 폴더. */
  cwd?: string | null;
  gate: "ask" | "go" | { refused: string }; seq: number; accepted: boolean;
  /** 저장소가 확인한 앞선 중간 글 수. 옛 저장소에는 전체 진행을 보낸다. */
  noteCount?: number | null;
  /** 실행기가 스스로 정한 끝(준비 실패, 다른 앱의 답). 없으면 실행 기록이 말한다. */
  outcome: Settled | null;
  /** 끝을 알렸다. 끊긴 실행만 이 상태로 남아 사람의 확인을 기다린다. */
  settled: boolean;
  external: External | null;
};
type Entry = Ledger & {
  run: BotRun | null;
  /** 아직 보내지 않은 진행 과정. */
  progress: { activity: ChatActivity; model: string | null; externalRef?: Record<string, unknown> | null } | null;
  ready: Promise<void> | null; permit: Promise<boolean> | null; sending: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null; sentAt: number; failures: number; urgent: boolean; stopping: boolean; closed: boolean; waiting: string | null;
};

export type ExecutorOptions = {
  dataDirectory: string;
  botsDirectory: string;
  link: ChatLink;
  store: DeviceBotStore;
  runner: BotRunner;
  adapter: HostedBotAdapter;
  registry: BotRegistry;
  botsChanged?: () => void;
  scheduler: BotScheduler;
  uploads: ChatUploads;
  files: DeviceFiles;
  account?: ReadAccount;
  now?: () => number;
  /** 일을 청하고 기다리는 시간(ms). */
  waitMs?: number;
  beatMs?: number;
  tickMs?: number;
  progressMs?: number;
  /** 다른 앱의 봇에게 답을 묻는 간격(ms). */
  pollMs?: number;
};

const messageOf = (error: unknown, fallback: string) => (error instanceof RelayError ? error.message : fallback);
const ended = (state: Settled["state"], error: string | null, more: Partial<Settled> = {}): Settled => ({
  kind: "settled", state, accepted: false, text: "", activity: null, error, model: null, session: null, attempt: 1, turns: null, costUsd: null, usage: null, cliVersion: null, apiKeySource: null, rate: null, ...more,
});

/** 답을 봇에 적었지만 닿았는지 확인하지 못했다. 저장소에는 「알 수 없음」으로 알린다. */
class Unconfirmed extends Error {}

export class ChatExecutor {
  private readonly entries = new Map<string, Entry>();
  private readonly directory: string;
  /** 이 데이터 폴더의 실행기는 하나뿐이다. 같은 폴더로 `relay web`을 둘 띄워도 차례를 나눠 갖지 않는다. */
  private readonly lock: FolderLock;
  private readonly abort = new AbortController();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly unsubscribe: (() => void)[] = [];
  private closed = false;
  private running = false;
  private registered: string | null = null;
  private registering: Promise<void> | null = null;
  private registeredAt = 0;
  private restored = false;
  private cleanedAt = 0;

  constructor(private readonly options: ExecutorOptions) {
    this.directory = path.join(localDirectory(options.dataDirectory), "execution");
    this.lock = new FolderLock(options.dataDirectory, "executor.lock");
    options.adapter.sync = () => this.sync();
  }

  private get store() { return this.options.store; }
  private get runner() { return this.options.runner; }
  private get link() { return this.options.link; }
  private now() { return (this.options.now ?? Date.now)(); }

  /** 실행기가 이 PC의 차례를 맡고 있는지. 다른 프로세스가 맡고 있으면 false다. */
  get active() { return this.running; }

  get busy() {
    for (const entry of this.entries.values()) if (!entry.settled) return true;
    return false;
  }

  /** 다른 앱의 봇에게 말을 건네는 중이다. 지금 서버가 꺼지면 닿았는지 알 수 없다. 이 PC의 봇은 장부와 일지로 이어 간다. */
  get sendingNow() {
    for (const entry of this.entries.values()) if (!entry.settled && entry.external?.phase === "sending") return true;
    return false;
  }

  start(): void {
    if (this.closed || this.running) return;
    if (!this.lock.take()) { this.later(() => this.start(), 10_000); return; }
    this.running = true;
    this.load();
    this.unsubscribe.push(this.runner.onSettled((run) => this.ended(run)), this.runner.onProgress((run) => this.moved(run)));
    // 앞서 돌던 차례에 다시 붙는다. 저장소에 닿지 못해도 도는 차례는 끝까지 돈다.
    try { this.runner.start(); } catch { /* 실행기가 서지 못해도 화면은 연다 */ }
    for (const entry of this.entries.values()) { if (entry.external) void this.resumeExternal(entry); else void this.flush(entry); }
    void this.serve();
    this.every(() => this.beat(), this.options.beatMs ?? EXECUTION_BEAT_MS);
    this.every(() => this.tick(), this.options.tickMs ?? TICK_MS);
    this.options.scheduler.start();
  }

  /** 더 받지 않는다. 도는 차례는 끝내지 않는다(다음에 뜰 때 이어서 알린다). */
  close(): void {
    this.closed = true;
    this.abort.abort();
    for (const timer of this.timers) clearTimeout(timer);
    for (const entry of this.entries.values()) if (entry.timer) clearTimeout(entry.timer);
    for (const stop of this.unsubscribe) stop();
    this.options.scheduler.stop();
    if (this.running) this.lock.release();
    this.running = false;
  }

  private later(action: () => void, ms: number) {
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.closed) action(); }, ms);
    (timer as { unref?: () => void }).unref?.();
    this.timers.add(timer);
    return timer;
  }
  private every(action: () => Promise<void> | void, ms: number) {
    const turn = () => { void (async () => { try { await action(); } catch { /* 다음 차례에 다시 한다 */ } this.later(turn, ms); })(); };
    this.later(turn, ms);
  }
  private pause(ms: number): Promise<void> {
    const { signal } = this.abort;
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { signal.removeEventListener("abort", done); resolve(); };
      signal.addEventListener("abort", done);
      this.later(done, ms);
    });
  }

  // ── 장부 ──

  private file(runId: string) { return path.join(this.directory, `${runId}.json`); }
  private keep(entry: Entry) {
    if (entry.closed) return;
    const { run: _run, progress: _progress, ready: _ready, permit: _permit, sending: _sending, timer: _timer, sentAt: _sentAt, failures: _failures, urgent: _urgent, stopping: _stopping, closed: _closed, waiting: _waiting, ...ledger } = entry;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    writeJson(this.file(entry.ref.runId), ledger);
  }
  private drop(entry: Entry) {
    entry.closed = true;
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(entry.ref.runId);
    rmSync(this.file(entry.ref.runId), { force: true });
  }
  private hold(ledger: Ledger): Entry {
    const entry: Entry = { ...ledger, run: null, progress: null, ready: null, permit: null, sending: null, timer: null, sentAt: 0, failures: 0, urgent: false, stopping: false, closed: false, waiting: null };
    this.entries.set(ledger.ref.runId, entry);
    return entry;
  }

  private load() {
    let names: string[] = [];
    try { names = readdirSync(this.directory); } catch { return; }
    for (const name of names.filter((item) => item.endsWith(".json"))) {
      let ledger: Ledger;
      try { ledger = JSON.parse(readFileSync(path.join(this.directory, name), "utf8")) as Ledger; if (ledger.schemaVersion !== 1 || !ledger.ref?.runId) throw new Error(); } catch { rmSync(path.join(this.directory, name), { force: true }); continue; }
      const entry = this.hold(ledger);
      if (entry.external) continue;
      entry.run = this.store.run(entry.ref.runId);
      if (entry.run || entry.outcome) continue;
      // 준비하다 꺼졌다. 시작 허가를 받기 전이면 저장소가 곧 다시 건넨다.
      if (entry.gate === "go") entry.outcome = ended("interrupted", NO_RECORD, { accepted: entry.accepted });
      else this.drop(entry);
    }
  }

  // ── 봇 알리기 ──

  /** 이 PC의 봇·예약·에이전트 상태가 저장소가 아는 것과 다르면 알린다. */
  sync(force = false): Promise<void> {
    this.registering ??= this.register(force).finally(() => { this.registering = null; });
    return this.registering;
  }

  private async register(force: boolean) {
    if (!this.restored) { await this.restore(); this.restored = true; }
    const statuses = new Map(await Promise.all(NATIVE_BOT_ENGINES.map(async (engine) => [engine, await this.options.adapter.catalog.status(engine)] as const)));
    const read = this.account();
    const stamp = this.store.stamp();
    const body: ExecutionRegister = { bots: this.store.bots().map((bot) => registrationOf(bot, statuses, read, inventoryStamp(this.options.botsDirectory, bot.id))), schedules: this.store.schedules() };
    this.seenBots = stamp;
    this.registeredAt = this.now();
    const text = JSON.stringify(body);
    if (!force && text === this.registered) return;
    await this.link.call(`${API}/register`, body, { timeoutMs: 15_000 });
    this.registered = text;
  }

  /** 한 번 알리는 동안에는 에이전트마다 로그인 정보를 한 번만 읽는다. */
  private account(): ReadAccount {
    const read = this.options.account ?? engineAccount, known = new Map<NativeBotEngine, ReturnType<ReadAccount>>();
    return (engine) => { const found = known.get(engine) ?? read(engine); known.set(engine, found); return found; };
  }

  /** 봇 파일이 사라졌으면(다른 폴더를 새로 이었거나 지웠다) 저장소가 아는 이름과 설정으로 되살린다. 폴더와 권한 규칙은 이 PC에만 있었으므로 꺼 둔다. */
  private async restore() {
    if (this.store.stamp() !== null) return;
    const known = await this.link.call<{ bots: (Pick<NativeBot, "id" | "name" | "description" | "engine" | "model" | "effort" | "level" | "ask">)[]; schedules: BotSchedule[] }>(`${API}/bots`);
    if (!known.bots.length) return;
    const at = this.now();
    this.store.adopt(known.bots.map((bot) => ({ ...bot, projectPaths: [], allowedTools: [], mcp: "", enabled: false, createdAt: at, updatedAt: at })), known.schedules.map((item) => ({ ...item, enabled: false })));
  }

  // ── 일 받기 ──

  private async serve() {
    let failures = 0;
    for (let known = false; !this.closed;) {
      try {
        if (!known) { await this.reconcile(); known = true; void this.sync().catch(() => { /* 아래 tick이 다시 알린다 */ }); }
        const waitMs = this.options.waitMs ?? 20_000;
        const claim = await this.link.call<ExecutionClaim>(`${API}/claim`, { waitMs }, { timeoutMs: waitMs + 10_000, signal: this.abort.signal });
        failures = 0;
        if (this.closed) return;
        if (claim.plan) this.take(claim.plan);
        for (const control of claim.controls) void this.control(control);
      } catch {
        if (this.closed) return;
        await this.pause(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
      }
    }
  }

  /** 저장소가 아직 끝나지 않았다고 아는 실행을 장부와 견준다. */
  private async reconcile() {
    const mine = new Set(this.entries.keys());
    const { items } = await this.link.call<ExecutionRunsResponse>(`${API}/runs`);
    for (const { state, ...ref } of items) {
      const entry = this.entries.get(ref.runId);
      mine.delete(ref.runId);
      if (entry) { if (entry.ref.generation !== ref.generation && entry.gate !== "go") { entry.ref = ref; entry.seq = 0; this.keep(entry); } continue; }
      // 시작하지 않은 차례는 실행권의 시간이 지나면 다시 건네진다. 시작했는데 장부가 없으면 끝을 알 수 없다.
      if (state !== "started") continue;
      const lost = this.hold({ schemaVersion: 1, ref, at: this.now(), kind: "chat", engine: "external", botId: null, session: null, accountScope: null, workspaceScope: null, home: null, gate: "go", seq: 0, accepted: false, outcome: ended("interrupted", NO_RECORD), settled: false, external: null });
      void this.flush(lost);
    }
    // 저장소가 이미 끝났다고 아는 실행이다. 도는 것이 있으면 멈추고, 알리지 못한 결과는 한 번 보내 본다.
    for (const runId of mine) {
      const entry = this.entries.get(runId);
      if (!entry) continue;
      if (entry.settled) this.drop(entry);
      else if (entry.run && isLiveRun(entry.run)) this.lose(entry);
    }
  }

  private take(plan: ExecutionPlan) {
    const { threadId, turnId, runId, generation } = plan, ref = { threadId, turnId, runId, generation };
    const known = this.entries.get(runId);
    if (known) {
      // 연결이 끊긴 동안 실행권의 시간이 지나 다시 건네받았다. 준비해 둔 것을 그대로 쓴다.
      Object.assign(known, { ref, seq: 0, ...(known.gate === "go" ? {} : { gate: "ask" as const }) });
      this.keep(known);
      this.runner.wake();
      void this.flush(known);
      return;
    }
    const external = plan.engine === "external" ? { adapterId: plan.adapterId, targetName: plan.targetName, phase: "preparing" as const, ref: plan.externalRef } : null;
    const entry = this.hold({
      schemaVersion: 1, ref, at: this.now(), kind: plan.kind, engine: plan.engine, botId: plan.botId, session: plan.session, accountScope: null, workspaceScope: null, home: null, gate: "ask", seq: 0, accepted: false, outcome: null, settled: false, external,
    });
    this.keep(entry);
    entry.ready = (external ? this.runExternal(entry, plan) : this.prepare(entry, plan)).catch((error: unknown) => this.fail(entry, messageOf(error, "실행을 준비하지 못했습니다."))).finally(() => { entry.ready = null; });
  }

  private fail(entry: Entry, error: string) {
    entry.outcome = ended("failed", error);
    this.keep(entry);
    void this.flush(entry);
  }

  // ── Relay 봇 ──

  private async prepare(entry: Entry, plan: ExecutionPlan) {
    const { store, options } = { store: this.store, options: this.options };
    const original = plan.botId ? store.bot(plan.botId) : null;
    if (!original) return this.fail(entry, "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다.");
    if (!original.enabled) return this.fail(entry, "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요.");
    const engine = plan.engine as NativeBotEngine, base = botForEngine(original, engine);
    const bot = tuned({ bot: base, ...(plan.model ? { model: plan.model } : {}), ...(plan.effort ? { effort: plan.effort } : {}) });
    const account = (options.account ?? engineAccount)(engine).scope;
    // 저장소가 이 차례를 접수할 때 본 계정·권한과 지금이 다르면, 사람이 확인하지 않은 곳으로 앞 대화를 넘기게 된다.
    const moved = account !== plan.accountScope && (plan.consented || Boolean(plan.context) || plan.session?.resume === true);
    if (moved || (plan.consented && policyDigestOf(base, inventoryStamp(options.botsDirectory, bot.id)) !== plan.policyDigest)) { await this.sync(true).catch(() => { /* 다음 tick이 알린다 */ }); return this.fail(entry, CHANGED); }
    Object.assign(entry, { accountScope: account, workspaceScope: workspaceScopeOf(base) });
    // 스페이스에 작업 디렉토리를 정했으면 그 폴더에서만 띄운다. 쓸 수 없으면 까닭을 알리고 끝낸다(다른 폴더로 돌리지 않는다).
    let cwd: string | null = null;
    if (plan.space?.workDir) {
      const found = openWorkDir(options.files, plan.space.workDir), fit = found.ok ? fitWorkDir(base, found.path) : found;
      if (!fit.ok) return this.fail(entry, fit.message);
      cwd = fit.path;
    }

    const key = plan.session!.key;
    const home = ensureWorkspace(options.botsDirectory, bot, original.engine, { memory: plan.memory, scope: key });
    const session = plan.session!.resume ? store.session(key) : null;
    const { attachments, text } = await this.composed(plan);
    Object.assign(entry, { home, cwd });
    this.keep(entry);
    const scope: BotRunScope = { memory: plan.memory, workDir: cwd, space: plan.space ? { id: plan.space.id, name: plan.space.name } : null, room: plan.room ?? null };
    // 방과 작업 디렉토리의 기억을 갖추지 못해도 차례는 막지 않는다(그때는 안내만 빠진다).
    try { settlePlaces(options.botsDirectory, bot, scope); } catch { /* 참고 기억의 오류는 입력에서 구분한다. */ }
    if (entry.closed || this.closed) return;
    const run = await options.adapter.launchHosted({
      runId: plan.runId, bot, home, ...(cwd ? { cwd } : {}), kind: plan.kind, threadId: plan.threadId, deliveryId: plan.deliveryId,
      sessionId: session && session.engine === engine && session.home === home && (session.cwd ?? null) === cwd ? session.id : null, title: plan.title,
      text, said: plan.text, context: plan.context, attachments, ask: plan.kind !== "schedule", scope, guide: session?.guide,
    });
    if (run.id === undefined) {
      // 전달의 상태는 실행 기록으로 정한다. 시작하지 못한 차례도 기록을 남긴다.
      const made = store.createRun({ id: plan.runId, bot, scope, botId: bot.id, kind: plan.kind, threadId: plan.threadId, deliveryId: plan.deliveryId, sessionId: "", resume: false, limitMs: 0 });
      entry.run = store.updateRun(made.id, { state: "failed", endedAt: this.now(), error: run.error });
    } else entry.run = run;
    if (entry.closed) { this.runner.stop(plan.runId); return; }
    void this.flush(entry);
  }

  private async openAttachments(input: readonly ChatAttachment[]) {
    const shown = this.options.files.show(input).map(item => ({ ...item }));
    for (const item of shown) {
      if (item.kind !== "image" || !item.path?.startsWith("relay-device://")) continue;
      try {
        const bytes = await this.link.readImage(item);
        if (bytes) {
          const saved = this.options.uploads.save({ name: item.name, type: item.type ?? "", data: bytes.toString("base64") });
          Object.assign(item, { path: saved.path, type: saved.type, size: saved.size });
        }
      } catch { /* 원본 PC에 닿지 않으면 아래에서 열 수 없는 첨부로 표시한다. */ }
    }
    return this.options.files.open(shown);
  }

  /** 봇이 읽을 글. 저장소에는 사람이 쓴 말만 있고, 안내와 첨부 줄은 여기서 붙인다. */
  private async composed(plan: ExecutionPlan): Promise<{ text: string; attachments: ChatAttachment[] }> {
    // 주인이 이 봇에게서 제외한 자료는 사용자가 붙였어도 건네지 않는다.
    const visible = plan.botId ? await this.options.adapter.visible(plan.botId, plan.attachments) : { attachments: plan.attachments, note: "" };
    const { items, missing } = await this.openAttachments(visible.attachments);
    const attachments = await Promise.all(items.map((item) => this.exported(plan.threadId, item)));
    const note = missing.length ? `\n\n(이 PC에서 열 수 없는 첨부입니다: ${missing.join(", ")})` : "";
    const text = composeChatMessage({ text: plan.text, attachments, memoLinks: plan.memoLinks }, { first: plan.kind === "chat" && plan.first && !plan.deliveryId }) + note + visible.note;
    // 대화방 예약은 방의 사정을 적은 글이 예약이 시킨 말임과 답이 방에 남음을 이미 알린다.
    if (plan.kind === "schedule") return { attachments, text: plan.text.startsWith(ROOM_PREFACE_HEAD) ? text : `${SCHEDULE_NOTE}\n\n${text}` };
    if (plan.kind === "delivery" && plan.deliveryId) return { attachments, text: plan.text.includes(`relay inbox reply ${plan.deliveryId}`) ? `${DELIVERY_NOTE}\n\n${text}` : deliveryFollowUp(text, plan.deliveryId) };
    return { attachments, text };
  }

  /** 붙인 다른 채팅을 지금의 대화 기록 파일로 내보낸다. 봇은 그 파일을 읽는다. */
  private async exported(threadId: string, item: ChatAttachment): Promise<ChatAttachment> {
    if (item.kind !== "chat" || !item.id) return item;
    const { path: _path, size: _size, type: _type, ...rest } = item;
    try {
      const source = await this.link.call<ChatDetailResponse>(`/api/v1/chats/${encodeURIComponent(item.id)}`);
      return { ...rest, ...this.options.uploads.transcript(threadId, source.thread, source.messages) };
    } catch { return rest; }
  }

  /** 실행기(runner)가 CLI를 띄우기 직전에 묻는다. */
  approve(run: BotRun): LaunchVerdict {
    const entry = this.entries.get(run.id);
    if (!entry) return { refuse: "이 차례를 맡긴 기록이 없어 시작하지 않았습니다. 다시 보내 주세요." };
    if (entry.gate === "go") return "go";
    if (typeof entry.gate === "object") return { refuse: entry.gate.refused };
    void this.permit(entry).then(() => this.runner.wake());
    return "wait";
  }

  /** 시작 허가를 받는다. 닿지 못하면 닿을 때까지 기다린다. 허가는 파일에 남긴 뒤에 쓴다. */
  private permit(entry: Entry): Promise<boolean> {
    entry.permit ??= (async () => {
      for (let turn = 0; !this.closed && !entry.closed; turn += 1) {
        if (typeof entry.gate === "object") return false;
        if (entry.gate === "go") return true;
        try {
          const verdict = await this.link.call<ExecutionStartResponse>(`${API}/start`, entry.ref);
          entry.gate = verdict.go ? "go" : { refused: verdict.reason ?? "저장소가 시작을 허가하지 않았습니다." };
          this.keep(entry);
        } catch (error) {
          if (!isTransient(error)) { entry.gate = { refused: messageOf(error, "저장소가 시작을 허가하지 않았습니다.") }; this.keep(entry); } else await this.pause(RETRY_MS[Math.min(turn, 2)]!);
        }
      }
      return false;
    })().finally(() => { entry.permit = null; });
    return entry.permit;
  }

  private moved(run: BotRun) {
    const entry = this.entries.get(run.id);
    if (!entry) return;
    entry.run = run;
    if (run.accepted) this.remember(entry, run);
    this.show(entry);
    void this.flush(entry);
  }

  /** 화면에 보일 지금 모습: 줄 서 있는 까닭과, 말을 더할 수 있는지를 함께 적는다. */
  private show(entry: Entry) {
    const { run } = entry;
    if (!run || !isLiveRun(run)) return;
    const activity = run.activity ?? EMPTY;
    if (run.state === "queued") {
      const waiting = this.runner.waitingFor(run);
      entry.waiting = waiting ?? "";
      entry.progress = { activity: { ...activity, queued: true, ...(waiting ? { waiting } : {}) }, model: null };
    } else entry.progress = { activity: this.runner.canSay(run) ? { ...activity, open: true } : activity, model: run.model };
  }

  private ended(run: BotRun) {
    const entry = this.entries.get(run.id);
    if (!entry || (entry.run && !isLiveRun(entry.run) && entry.settled && entry.run.state === run.state)) return;
    if (entry.engine !== "external" && (run.accepted || run.state === "done")) {
      entry.accountScope = this.account()(entry.engine).scope;
    }
    Object.assign(entry, { run, settled: false, progress: null });
    if (run.accepted || run.state === "done") this.remember(entry, run);
    void this.flush(entry);
  }

  /** 다음 말이 이 세션을 이을 수 있게 저장소가 아는 이름과 CLI의 세션을 잇는다. */
  private remember(entry: Entry, run: BotRun) {
    if (!entry.session || !entry.home || !run.sessionId) return;
    try { this.store.linkSession(entry.session.key, { guide: acceptedGuide(this.runner.dir(run), run), id: run.sessionId, engine: entry.engine, home: entry.home, ...(entry.cwd ? { cwd: entry.cwd } : {}) }); } catch { /* 잇지 못하면 다음 말은 새 세션에 앞 대화를 실어 보낸다 */ }
  }

  // ── 다른 앱의 봇 ──

  private request(entry: Entry): BotChatSyncRequest { return { threadId: entry.ref.threadId, targetName: entry.external!.targetName, externalRef: entry.external!.ref }; }

  private async runExternal(entry: Entry, plan: ExecutionPlan) {
    const { registry, uploads } = this.options, external = entry.external!;
    if (!registry.get(plan.adapterId)?.chatSend) return this.fail(entry, "이 봇과 이어진 앱을 찾을 수 없습니다. 봇 연결을 확인한 뒤 다시 보내 주세요.");
    const { text, attachments } = await this.composed(plan);
    if (!(await this.permit(entry))) { this.settleExternal(entry, ended("stopped", typeof entry.gate === "object" ? entry.gate.refused : null)); return; }
    external.phase = "sending";
    this.keep(entry);
    const receipt = await registry.chatSend(plan.adapterId, {
      threadId: plan.threadId, messageId: plan.messageId, target: { targetId: plan.targetId, label: plan.targetName }, title: plan.title, text, said: plan.text, externalRef: plan.externalRef, history: plan.history,
      spill: (long) => uploads.spill(plan.threadId, plan.messageId, long), attachments, ...(plan.model ? { model: plan.model } : {}), ...(plan.effort ? { effort: plan.effort } : {}),
    });
    if (receipt.externalRef !== undefined) external.ref = receipt.externalRef;
    const ref = { externalRef: external.ref };
    if (receipt.state === "failed") return this.settleExternal(entry, ended("failed", receipt.error ?? "봇에게 보내지 못했습니다."));
    if (receipt.state === "done") return this.settleExternal(entry, ended("done", null, { accepted: true, text: receipt.reply ?? "", ...ref }));
    external.phase = "waiting";
    this.keep(entry);
    entry.progress = { activity: EMPTY, model: null, ...ref };
    void this.flush(entry);
    void this.poll(entry);
  }

  private settleExternal(entry: Entry, outcome: Settled) {
    if (entry.outcome) return;
    entry.outcome = outcome;
    entry.progress = null;
    this.keep(entry);
    void this.flush(entry);
  }

  private resumeExternal(entry: Entry) {
    if (entry.outcome) return this.flush(entry);
    if (entry.external!.phase === "waiting") return this.poll(entry);
    // 보내기 전이면 저장소가 다시 건넨다. 보내는 중이었으면 닿았는지 알 수 없다.
    if (entry.external!.phase === "preparing") { this.drop(entry); return; }
    this.settleExternal(entry, ended("interrupted", SEVERED));
  }

  private async poll(entry: Entry) {
    const started = this.now(), every = this.options.pollMs ?? 1_000;
    while (!this.closed && !entry.closed && !entry.outcome && !entry.stopping) {
      await this.pause(this.now() - started < 60_000 ? every : every * 3);
      if (this.closed || entry.closed || entry.outcome || entry.stopping) return;
      const update = await this.options.registry.chatSync(entry.external!.adapterId, this.request(entry));
      if (!update || entry.stopping || entry.closed) continue;
      const ref = update.externalRef === undefined ? {} : { externalRef: update.externalRef };
      if (update.externalRef !== undefined) entry.external!.ref = update.externalRef;
      if (update.state === "working") {
        if (JSON.stringify(entry.progress?.activity) === JSON.stringify(update.activity) && !("externalRef" in ref)) continue;
        entry.progress = { activity: update.activity, model: null, ...ref };
        void this.flush(entry);
      } else this.settleExternal(entry, ended(update.state, update.state === "done" ? null : update.error ?? "봇이 답을 끝내지 못했습니다.", { accepted: true, text: update.text, activity: update.activity, ...ref }));
    }
  }

  private async stopExternal(entry: Entry) {
    const { registry } = this.options, { adapterId } = entry.external!;
    entry.stopping = true;
    const result = await registry.chatStop(adapterId, this.request(entry));
    const last = result.supported ? await registry.chatSync(adapterId, this.request(entry)) : null;
    if (last?.state === "done") return this.settleExternal(entry, ended("done", null, { accepted: true, text: last.text, activity: last.activity }));
    this.settleExternal(entry, ended("stopped", result.stopped ? null : CHAT_GAVE_UP_TEXT, { accepted: true, activity: last?.activity ?? null }));
  }

  // ── 알리기 ──

  private sessionOf(entry: Entry): SessionReport | null {
    if (!entry.session || !entry.workspaceScope) return null;
    return { key: entry.session.key, accountScope: entry.accountScope, workspaceScope: entry.workspaceScope, verified: entry.accountScope !== null && this.store.session(entry.session.key) !== null };
  }

  private settledOf(entry: Entry, run: BotRun): Settled {
    const accepted = run.accepted === true || run.state === "done";
    return {
      kind: "settled", state: typeof entry.gate === "object" ? "stopped" : run.state as Settled["state"], accepted, text: run.reply ?? "", activity: run.activity, error: run.error, model: run.model, session: accepted ? this.sessionOf(entry) : null,
      attempt: entry.session?.resume && run.resume === false ? 2 : 1, turns: run.turns, costUsd: run.costUsd, usage: run.usage as Record<string, unknown> | null, cliVersion: run.cliVersion, apiKeySource: run.apiKeySource, rate: run.rate,
    };
  }

  /** 다음에 알릴 일 하나. 받아들였다는 것이 먼저이고, 진행은 가장 새것만, 끝은 마지막이다. */
  private next(entry: Entry): ExecutionEvent | null {
    const { run } = entry;
    const over = entry.outcome ?? (run && !isLiveRun(run) ? this.settledOf(entry, run) : null);
    if (over) return entry.settled ? null : over;
    if (!entry.accepted && (run?.accepted || entry.external?.phase === "waiting")) return { kind: "accepted", model: run?.model ?? null, session: run ? this.sessionOf(entry) : null };
    return entry.progress ? { kind: "progress", ...entry.progress } : null;
  }

  /** 보내는 동안 다시 알릴 일이 생긴 실행. 보내던 것이 끝나면 한 번 더 돈다. */
  private readonly resend = new WeakSet<Entry>();

  /**
   * 밀린 일을 순서대로 알린다. 실행마다 한 번에 하나만 보낸다.
   * 보내는 중에 다시 불리면 그것이 끝난 뒤 한 번 더 돈다. 막 끝난 보내기에 얹히면 미뤄 둔 진행의 타이머만 지워지고 새 진행이 빠진다
   * (물음에 답한 직후처럼 진행이 바뀌자마자 급히 알릴 때 그랬다). 돌려주는 약속은 그 한 번까지 끝난 뒤에 풀린다.
   */
  private flush(entry: Entry, urgent = false): Promise<void> {
    if (urgent) entry.urgent = true;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
    this.resend.add(entry);
    entry.sending ??= (async () => {
      try { while (this.resend.delete(entry)) await this.send(entry).catch(() => { /* 다음에 다시 보낸다 */ }); }
      finally { entry.sending = null; }
    })();
    return entry.sending;
  }

  private again(entry: Entry, ms: number) {
    if (entry.timer || this.closed) return;
    entry.timer = setTimeout(() => { entry.timer = null; void this.flush(entry); }, ms);
    (entry.timer as { unref?: () => void }).unref?.();
  }

  private async send(entry: Entry) {
    while (!this.closed && !entry.closed) {
      const pending = this.next(entry);
      if (!pending) return;
      const wait = pending.kind === "progress" && !entry.urgent ? entry.sentAt + (this.options.progressMs ?? PROGRESS_MS) - this.now() : 0;
      if (wait > 0) return this.again(entry, wait);
      const { event, more } = entry.noteCount === null ? { event: pending, more: false } : executionNoteBatch(pending, entry.noteCount ?? 0);
      const { progress } = entry;
      try {
        const receipt = await this.link.call<ExecutionReceipt>(`${API}/events`, { ...entry.ref, seq: entry.seq + 1, event }, { timeoutMs: 20_000 });
        Object.assign(entry, { seq: receipt.lastSeq, failures: 0, sentAt: this.now() });
        if (event.kind !== "accepted" && entry.noteCount !== null) {
          entry.noteCount = event.noteBase === undefined ? 0 : receipt.noteCount ?? null;
        }
        if (more) continue;
        if (event.kind === "accepted") { entry.accepted = true; this.keep(entry); }
        if (event.kind === "progress") { if (entry.progress === progress) { entry.progress = null; entry.urgent = false; } }
        if (event.kind === "settled") { if (receipt.done) return this.drop(entry); entry.settled = true; this.keep(entry); }
      } catch (error) {
        const last = error instanceof RelayError && error.code === "EVENT_ORDER" ? (error.details as { lastSeq?: unknown } | undefined)?.lastSeq : undefined;
        if (typeof last === "number" && last !== entry.seq) { entry.seq = last; continue; }
        if (error instanceof RelayError && error.code === "NOTE_ORDER" && entry.noteCount) { entry.noteCount = 0; continue; }
        if (error instanceof RelayError && error.code === "STALE_RUN") return this.lose(entry);
        if (isTransient(error) || typeof last === "number") { this.again(entry, RETRY_MS[Math.min(entry.failures++, RETRY_MS.length - 1)]!); return; }
        // 저장소가 이 내용을 받지 않는다. 진행은 건너뛰고, 끝은 글 없이라도 알린다.
        if (more) { entry.noteCount = null; continue; }
        if (event.kind === "accepted") entry.accepted = true;
        else if (event.kind === "progress") entry.progress = null;
        else if (event.activity || event.usage || event.rate) entry.outcome = { ...event, activity: null, usage: null, rate: null };
        else return this.drop(entry);
      }
    }
  }

  /** 더는 이 PC의 실행이 아니다(채팅이 지워졌거나 다른 곳에서 끝냈다). 도는 것을 멈추고 장부를 닫는다. */
  private lose(entry: Entry) {
    const { runId } = entry.ref;
    this.drop(entry);
    const run = this.store.run(runId);
    if (run && isLiveRun(run)) this.runner.stop(runId);
    else if (entry.external?.phase === "waiting") void this.options.registry.chatStop(entry.external.adapterId, this.request(entry));
  }

  // ── 도는 차례에 전할 일 ──

  private async control(control: ExecutionControl) {
    let result: Pick<ControlResult, "state" | "error">;
    try { const error = await this.carry(control); result = { state: error === null ? "written" : "failed", error }; }
    catch (error) { result = { state: "uncertain", error: error instanceof Unconfirmed ? error.message : "처리하는 중에 오류가 나서 전해졌는지 알 수 없습니다." }; }
    const body: ControlResult = { threadId: control.threadId, requestId: control.requestId, ...result };
    for (let turn = 0; turn < 6 && !this.closed; turn += 1) {
      try { await this.link.call(`${API}/control`, body); return; } catch (error) { if (!isTransient(error)) return; await this.pause(RETRY_MS[Math.min(turn, RETRY_MS.length - 1)]!); }
    }
  }

  /** 했으면 null, 하지 못했으면 까닭을 돌려준다. */
  private async carry(control: ExecutionControl): Promise<string | null> {
    const entry = this.entries.get(control.runId), over = "답이 방금 끝났습니다. 다시 보내 주세요.";
    if (!entry) return control.kind === "recheck" ? "이 PC에 실행 기록이 남아 있지 않습니다. 파일을 직접 확인해 주세요." : over;
    if (control.kind === "stop") {
      // 바뀐 파일을 다 세어 끝을 알린 뒤에 답한다. 그 전에 답하면 화면에는 아직 답하는 중으로 보인다.
      if (entry.external) { if (!entry.outcome) await this.stopExternal(entry); } else { await entry.ready; await this.runner.stopChat(control.runId); await this.runner.counted(control.runId); }
      await this.flush(entry, true);
      return null;
    }
    await entry.ready;
    const run = this.store.run(control.runId);
    if (control.kind === "recheck") return this.recheck(entry, run);
    if (control.kind === "steer") {
      const live = run && isLiveRun(run) ? run : null;
      if (!entry.external && !live) {
        // 막 끝난 답이면 끝을 알린 뒤에 답한다. 다시 보낸 말이 또 거절되지 않는다.
        await this.runner.counted(control.runId);
        await this.flush(entry, true);
        return over;
      }
      const visible = live ? await this.options.adapter.visible(live.botId, control.attachments ?? []) : { attachments: control.attachments ?? [], note: "" };
      const { items, missing } = await this.openAttachments(visible.attachments);
      const bot = live ? this.runner.settings(live) : null;
      const skipExport = !entry.external && bot !== null && bot.level !== "full" && items.some((item) => item.path || item.kind === "chat");
      const attachments = skipExport ? items : await Promise.all(items.map((item) => this.exported(control.threadId, item)));
      const note = missing.length ? `\n\n(이 PC에서 열 수 없는 첨부입니다: ${missing.join(", ")})` : "";
      const text = control.text ?? "";
      const composed = composeChatMessage({ text, attachments, memoLinks: control.memoLinks }) + note + visible.note;
      const said = entry.external
        ? await this.options.registry.chatSay(entry.external.adapterId, { ...this.request(entry), text: composed, said: text, attachments })
        : await this.options.adapter.sayTo(live, { text: composed, said: text, attachments });
      return said.ok ? null : said.error ?? over;
    }
    // 질문의 답은 input에 통째로 온다. 이것을 먼저 본다: 허락의 답으로 읽으면 빠진 항목이 거절로 채워진다.
    let answer: ChatAnswerInput;
    if (control.input !== undefined) { try { answer = parseChatAnswer(control.input); } catch { return "답의 꼴이 맞지 않아 전하지 못했습니다."; } }
    else answer = { ask: control.ask ?? "", answer: control.answer ?? "deny" };
    // 다른 앱의 봇에게는 허락의 답만 전한다.
    if (entry.external && answer.kind === "question") return "이 봇은 화면의 질문에 답을 받지 않습니다.";
    const told = entry.external ? await this.options.registry.chatAnswer(entry.external.adapterId, this.request(entry), answer) : await this.options.adapter.answerTo(run && isLiveRun(run) ? run : null, answer);
    // 화면이 다시 읽을 때 이미 답한 물음이 남아 있지 않게 진행을 먼저 알린다.
    if (told.ok || told.uncertain) await this.flush(entry, true);
    // 봇이 받았는지 확인하지 못한 답은 「알 수 없음」으로 알린다. 다시 보내지 않는다.
    if (told.uncertain) throw new Unconfirmed(told.error);
    return told.ok ? null : told.error ?? over;
  }

  /** 끊긴 줄 알았던 실행의 일지를 다시 본다. 그 사이 끝났으면 그 결과를, 아직 돌고 있으면 진행을 다시 알린다. */
  private async recheck(entry: Entry, run: BotRun | null): Promise<string | null> {
    if (entry.external) {
      if (entry.external.phase !== "waiting") return "다른 앱에 닿았는지 확인할 길이 없습니다. 그 앱에서 직접 확인해 주세요.";
      Object.assign(entry, { outcome: null, settled: false, stopping: false });
      void this.poll(entry);
      return null;
    }
    if (!run) return "이 PC에 실행 기록이 남아 있지 않습니다. 파일을 직접 확인해 주세요.";
    if (run.state === "interrupted") {
      if (!this.runner.recheck(run.id)) return "일지가 지워져 다시 확인할 수 없습니다. 파일을 직접 확인해 주세요.";
      await this.runner.counted(run.id);
      entry.run = this.store.run(run.id);
      // 지킴이가 이미 끝을 적어 두었으면 다시 읽는 자리에서 곧바로 끝난다.
      if (entry.run && isLiveRun(entry.run)) { entry.settled = false; this.show(entry); }
    } else { entry.run = run; entry.settled = false; this.show(entry); }
    await this.flush(entry, true);
    return null;
  }

  // ── 되풀이하는 일 ──

  private async beat() {
    if (!this.lock.keep()) { this.close(); return; }
    const runs = [...this.entries.values()].filter((entry) => !entry.settled).map((entry) => entry.ref);
    for (let index = 0; index < runs.length; index += 200) {
      const { lost } = await this.link.call<ExecutionBeatResponse>(`${API}/heartbeat`, { runs: runs.slice(index, index + 200) });
      for (const runId of lost) {
        const entry = this.entries.get(runId);
        // 끝을 알리는 중이면 그 영수증이 정한다. 시작 허가를 받기 전이면 두고 본다: 저장소가 다시 건네거나, 허가를 청할 때 끝났다고 알려 준다.
        if (entry?.gate === "go" && !entry.outcome && !(entry.run && !isLiveRun(entry.run))) this.lose(entry);
      }
    }
  }

  private async tick() {
    for (const entry of [...this.entries.values()]) {
      if (entry.settled && this.now() - entry.at > HELD_DAYS * 86_400_000) { this.drop(entry); continue; }
      if (!entry.run || !isLiveRun(entry.run)) continue;
      const run = this.store.run(entry.ref.runId);
      // 이 PC의 다른 프로세스(`relay bot`)가 멈춘 차례는 실행기가 알리지 않는다.
      // 바뀐 파일을 세는 중인 차례는 다 센 뒤에 실행기가 알린다.
      if (run && !isLiveRun(run)) { if (!this.runner.counted(run.id)) this.ended(run); }
      else if (run?.state === "queued" && (this.runner.waitingFor(run) ?? "") !== entry.waiting) { entry.run = run; this.show(entry); void this.flush(entry); }
    }
    // CLI에서 만든 봇과 권한 변경도 화면의 봇 목록과 함께 갱신한다.
    const changed = this.store.stamp() !== this.seenBots;
    if (changed) this.options.botsChanged?.();
    if (changed || this.now() - this.registeredAt > REGISTER_MS || this.registered === null) await this.sync();
    if (this.now() - this.cleanedAt > 86_400_000) {
      this.cleanedAt = this.now();
      cleanWorkspaces(this.options.botsDirectory, WORKSPACE_DAYS * 86_400_000, this.store.sessionHomes(this.now() - WORKSPACE_DAYS * 86_400_000), this.now());
    }
  }

  private seenBots: string | null = null;
}
