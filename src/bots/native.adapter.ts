import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { botDeliveryMessage, MAX_CHAT_TITLE, type BotDelivery, type BotTarget, type ChatActivity, type ChatAttachment, type ChatRole, type NativeBot } from "@relay/core";
import type { ChatStore } from "../chat/chat.store";
import type { NativeBotConfig } from "../config";
import { RelayError } from "../errors";
import { claudeCommand, CLAUDE_TESTED_VERSION } from "./native/claude.engine";
import { ensureHome } from "./native/home";
import type { BotRunner, RunAttemptPlan } from "./native/runner";
import type { BotRun, BotRunKind, NativeBotStore } from "./native/store";
import type {
  BotAdapter, BotAdapterHealth, BotChatReceipt, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate, BotDeliveryReceipt, BotDeliveryRequest, BotOpenChat,
} from "./types";

export const NATIVE_ADAPTER_ID = "native";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_TTL_MS = 5 * 60_000;
/** 세션을 찾지 못해 새로 시작할 때 함께 보내는 앞선 대화의 글자 수 한도. */
const HISTORY_LIMIT = 60_000;
/** 전달로 받은 일은 여러 차례에 걸치므로(`relay loop next`를 되풀이한다) 채팅보다 길게 둔다. */
const DELIVERY_MINUTES = 120;
const DELIVERY_NOTE = "(Relay 블루프린트 전달입니다. 사용자가 이 일을 끝까지 맡겼습니다. 진행과 답은 Relay Chat의 이 채팅에서도 보입니다.)";

export const nativeTargetId = (botId: string) => `${NATIVE_ADAPTER_ID}:${botId}`;
export const nativeBotIdOf = (targetId: string) => (targetId.startsWith(`${NATIVE_ADAPTER_ID}:`) ? targetId.slice(NATIVE_ADAPTER_ID.length + 1) : targetId);

/**
 * Claude Code 실행 파일을 찾는다: 환경 변수 → 설정 → PATH → 기본 설치 자리.
 * Windows의 `.cmd`·`.bat`(npm으로 설치한 묶음)는 셸을 거쳐야 돌고, 그러면 인자를 안전하게 넘길 수 없어 쓰지 않는다.
 */
export function resolveClaudeExecutable(configured?: string | null): { path: string | null; reason?: string } {
  const named = [process.env.RELAY_CLAUDE_CLI, configured].find((candidate) => candidate && candidate.trim())?.trim();
  const local = path.join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");
  const found = named ?? Bun.which(process.platform === "win32" ? "claude.exe" : "claude") ?? (existsSync(local) ? local : null) ?? Bun.which("claude");
  if (!found) return { path: null, reason: "Claude Code CLI(claude)를 찾지 못했습니다. Claude Code를 설치하거나 config.json의 bots.native.claudeCli에 실행 파일 경로를 적어 주세요." };
  if (process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(found)) {
    return { path: null, reason: "찾은 Claude Code가 스크립트 묶음(.cmd)입니다. 실행 파일(claude.exe)로 설치하거나 bots.native.claudeCli에 claude.exe 경로를 적어 주세요." };
  }
  return { path: found };
}

/**
 * 시험용: 실행 파일 뒤, Claude Code 인자 앞에 끼울 인자(JSON 문자열 배열).
 * 화면 테스트가 가짜 에이전트를 스크립트로 돌릴 때 쓴다(`RELAY_CLAUDE_CLI`에 스크립트 실행기를, 여기에 스크립트 경로를 준다).
 */
function prefixArguments(): string[] {
  const raw = process.env.RELAY_CLAUDE_CLI_ARGS;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed as string[] : [];
  } catch { return []; }
}

async function defaultVersion(executable: string): Promise<string | null> {
  try {
    const child = Bun.spawn([executable, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", windowsHide: true });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝났다 */ } }, 10_000);
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    clearTimeout(timer);
    if (code !== 0) return null;
    return /\d+\.\d+\.\d+[^\s]*/.exec(output)?.[0] ?? null;
  } catch { return null; }
}

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

/** 봇에게 시킬 차례 하나. */
type Turn = {
  bot: NativeBot;
  executable: string;
  kind: BotRunKind;
  threadId: string;
  deliveryId?: string | null;
  /** 이어 갈 CLI 세션. 없으면 새 세션이다. */
  sessionId: string | null;
  title: string;
  text: string;
  attachments: readonly ChatAttachment[];
  history: ReadonlyArray<{ role: ChatRole; text: string }>;
  limitMs?: number;
};

const EMPTY: ChatActivity = { tools: 0, notes: [], errors: [], steps: [] };

export type NativeBotAdapterOptions = {
  store: NativeBotStore;
  runner: BotRunner;
  botsDirectory: string;
  /** 블루프린트 전달마다 채팅을 만드는 데 쓴다. 없으면 전달을 받지 않는다. */
  chats?: ChatStore;
  config?: NativeBotConfig;
  deviceId?: string;
  deviceName?: string;
  /** 시험용: 실행 파일 찾기와 버전 읽기를 바꾼다. */
  resolveCli?: () => { path: string | null; reason?: string };
  readVersion?: (executable: string) => Promise<string | null>;
  /** 시험용: 실행 파일과 인자를 다른 명령으로 감싼다(가짜 에이전트를 스크립트로 돌릴 때). */
  launcher?: (executable: string, args: string[]) => { command: string; args: string[] };
  now?: () => number;
};

/**
 * Relay 내장 봇 어댑터. Relay 서버가 에이전트 CLI(Claude Code)를 직접 띄워 봇으로 삼는다.
 * 다른 앱(Orca)이 켜져 있을 필요가 없다. 채팅 하나는 CLI 세션 하나이고, 말 한 번은 실행(`bot_runs`) 하나다.
 */
export class NativeBotAdapter implements BotAdapter {
  readonly id = NATIVE_ADAPTER_ID;
  readonly label = "Relay 봇";
  private version: { executable: string; value: string | null; at: number } | null = null;

  constructor(private readonly options: NativeBotAdapterOptions) {}

  private get store() { return this.options.store; }
  private get runner() { return this.options.runner; }
  private get enabled() { return this.options.config?.enabled !== false; }
  private now() { return (this.options.now ?? Date.now)(); }

  private cli(): { path: string | null; reason?: string } {
    if (!this.enabled) return { path: null, reason: "설정(bots.native.enabled)에서 꺼져 있습니다." };
    return this.options.resolveCli ? this.options.resolveCli() : resolveClaudeExecutable(this.options.config?.claudeCli);
  }

  async health(): Promise<BotAdapterHealth> {
    const cli = this.cli();
    if (!cli.path) return { ok: false, reason: cli.reason ?? "Claude Code CLI를 찾지 못했습니다." };
    if (!this.version || this.version.executable !== cli.path || this.now() - this.version.at > VERSION_TTL_MS) {
      this.version = { executable: cli.path, value: await (this.options.readVersion ?? defaultVersion)(cli.path), at: this.now() };
    }
    if (!this.version.value) return { ok: false, reason: "Claude Code CLI가 실행되지 않습니다. `claude --version`을 터미널에서 확인해 주세요." };
    return { ok: true, version: this.version.value };
  }

  /** 시험한 CLI 버전과 지금 버전이 다른지(봇 설정 화면이 알린다). */
  get testedVersion() { return CLAUDE_TESTED_VERSION; }

  async discover(): Promise<BotTarget[]> {
    return this.store.bots().map((bot): BotTarget => ({
      id: nativeTargetId(bot.id),
      adapterId: this.id,
      providerTargetId: bot.id,
      name: bot.name,
      agent: "Claude Code",
      ...(bot.description ? { description: bot.description } : {}),
      status: bot.enabled ? "online" : "paused",
      deviceId: this.options.deviceId || "local",
      ...(this.options.deviceName ? { deviceName: this.options.deviceName } : {}),
      capabilities: ["discover", "chats", "link_delivery", "inline_delivery", "reply", "cancel"],
      defaultDeliveryStyle: "hybrid",
      meta: { level: bot.level, ...(bot.model ? { model: bot.model } : {}) },
    }));
  }

  private get deliveryLimitMs() { return (this.options.config?.deliveryMinutes ?? DELIVERY_MINUTES) * 60_000; }

  /** 이 봇에게 일을 시킬 수 있는지 본다. */
  private ready(targetId: string): { bot: NativeBot; executable: string } | { error: string } {
    const bot = this.store.bot(nativeBotIdOf(targetId));
    if (!bot) return { error: "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    if (!bot.enabled) return { error: "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요." };
    const cli = this.cli();
    if (!cli.path) return { error: cli.reason ?? "Claude Code CLI를 찾지 못했습니다." };
    return { bot, executable: cli.path };
  }

  /**
   * 블루프린트를 받는다. 전달마다 채팅을 하나 만들어(「전달: 제목」) 그 채팅에서 일하므로, 진행을 채팅 화면에서 그대로 보고
   * 끝난 뒤에 이어 물을 수 있다. 봇은 다 하면 `relay inbox reply <전달 ID>`로 회신한다.
   */
  async deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    const chats = this.options.chats;
    if (!chats) return { state: "failed", error: "이 자리에서는 Relay 봇에게 전달할 수 없습니다." };
    const ready = this.ready(request.target.targetId);
    if ("error" in ready) return { state: "failed", error: ready.error };
    const { bot, executable } = ready;
    const message = botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote, { deliveryId: request.deliveryId, orca: false });
    const title = clip(`전달: ${(request.subject || request.blueprintTitle || "블루프린트").replace(/\s+/g, " ").trim()}`, MAX_CHAT_TITLE);
    const thread = chats.createThread({ adapterId: this.id, targetId: nativeTargetId(bot.id), targetName: bot.name, agent: "Claude Code", title });
    const run = this.launch({
      bot, executable, kind: "delivery", threadId: thread.id, deliveryId: request.deliveryId, sessionId: null, title,
      text: `${DELIVERY_NOTE}\n\n${message}`, attachments: [], history: [], limitMs: this.deliveryLimitMs,
    });
    if (run.id === undefined || run.state === "failed") {
      chats.deleteThread(thread.id);
      return { state: "failed", error: run.error ?? "봇을 시작하지 못했습니다." };
    }
    chats.beginTurn(thread.id, message, this.ref(run));
    return {
      state: run.state === "running" ? "working" : "sent",
      externalRef: { ...this.ref(run), botId: bot.id, threadId: thread.id },
      summary: `${bot.name}에게 전달했습니다. 채팅 「${title}」에서 진행을 볼 수 있습니다.`,
    };
  }

  /** 전달받은 채팅에 이어 말한다(질문에 답하거나 더 시킬 때). */
  async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const chats = this.options.chats;
    const ready = this.ready(delivery.targetId);
    // 실패를 전달 상태로 돌려주면 이미 끝난 전달이 「실패」로 바뀐다. 보내지 못했다는 것만 알린다.
    if (!chats || "error" in ready) throw new RelayError("CONFLICT", "error" in ready ? ready.error : "이 자리에서는 Relay 봇에게 회신할 수 없습니다.", 2, 409);
    const { bot, executable } = ready;
    const ref = delivery.externalRef ?? {};
    const known = textOf(ref.threadId);
    let thread = known ? chats.thread(known) : null;
    if (thread?.state === "working") throw new RelayError("CONFLICT", "봇이 아직 일하는 중입니다. 답이 끝난 뒤에 보내 주세요.", 2, 409);
    const title = clip(thread?.title ?? `전달: ${delivery.subject || delivery.blueprintTitle}`, MAX_CHAT_TITLE);
    const history = thread
      ? chats.messages(thread.id).filter((item) => item.state === "done" && item.text.trim()).map((item) => ({ role: item.role, text: item.text }))
      : [];
    const sessionId = textOf(thread?.externalRef?.sessionId) ?? textOf(ref.sessionId);
    thread ??= chats.createThread({ adapterId: this.id, targetId: nativeTargetId(bot.id), targetName: bot.name, agent: "Claude Code", title });
    const said = body.trim();
    const run = this.launch({
      bot, executable, kind: "delivery", threadId: thread.id, deliveryId: delivery.id, sessionId: sessionId && UUID.test(sessionId) ? sessionId : null, title,
      text: `${said}\n\n(결과는 \`relay inbox reply ${delivery.id} --stdin\` 또는 \`--body "<내용>"\`으로 보내 주세요.)`,
      attachments: [], history, limitMs: this.deliveryLimitMs,
    });
    if (run.id === undefined || run.state === "failed") throw new RelayError("INTERNAL_ERROR", run.error ?? "봇을 시작하지 못했습니다.", 5, 502);
    chats.beginTurn(thread.id, said, this.ref(run));
    return {
      state: "working", error: null, externalRef: { ...ref, ...this.ref(run), botId: bot.id, threadId: thread.id },
      summary: `${bot.name}에게 후속 회신을 전달했습니다.`,
    };
  }

  /**
   * 전달의 지금 상태를 실행 기록으로 정한다. 채팅의 말로 짐작하지 않으므로 끝났는지를 정확히 안다.
   * 봇이 `relay inbox reply`로 직접 회신한 전달은 그 상태가 앞서고, 회신 없이 끝난 전달은 마지막 답을 회신으로 삼는다.
   */
  async checkDelivery(delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    const ref = delivery.externalRef ?? {};
    const threadId = textOf(ref.threadId);
    if (!threadId) return null;
    const active = ["sent", "working", "waiting"].includes(delivery.state);
    if (!active && delivery.state !== "failed" && delivery.state !== "cancelled") return null;
    this.runner.poke();
    const run = this.store.latestForThread(threadId);
    if (!run) return active ? { state: "failed", error: "이 전달의 실행 기록을 찾을 수 없습니다. 봇이 지워졌을 수 있습니다." } : null;
    // 사용자가 채팅에서 이어 말했거나 다시 보냈으면 그 차례가 이 전달의 지금이다.
    const newer = run.id !== ref.runId;
    if (!newer && !active) return null;
    const externalRef = { ...ref, ...this.ref(run) };
    if (run.state === "queued" || run.state === "running") {
      if (!newer && (delivery.state !== "sent" || run.state === "queued")) return null;
      return { state: "working", error: null, externalRef, summary: "작업 중입니다. 채팅에서 진행을 볼 수 있습니다." };
    }
    // 봇이 물어보고(waiting) 마친 차례다. 사용자의 답을 기다린다.
    if (!newer && delivery.state === "waiting") return null;
    if (run.state === "done") {
      const text = (run.reply ?? "").trim();
      return {
        state: "finished", error: null, externalRef, summary: text ? clip(text.replace(/\s+/g, " "), 180) : "작업을 마쳤습니다.",
        ...(text ? { reply: { at: run.endedAt ?? this.now(), from: "bot" as const, text: clip(text, 10_000), messageId: `run:${run.id}` } } : {}),
      };
    }
    if (run.state === "stopped") return { state: "cancelled", error: null, externalRef, summary: "채팅에서 멈췄습니다." };
    return { state: "failed", externalRef, error: run.error ?? "봇이 일을 끝내지 못했습니다." };
  }

  async openChat(delivery: BotDelivery): Promise<BotOpenChat> {
    const threadId = textOf(delivery.externalRef?.threadId);
    if (!threadId || !this.options.chats?.thread(threadId)) return { ok: false, error: "이 전달의 채팅을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    return { ok: true, threadId };
  }

  private ref(run: BotRun): Record<string, unknown> {
    return { engine: "claude", sessionId: run.sessionId, runId: run.id, ...(run.deliveryId ? { deliveryId: run.deliveryId } : {}) };
  }

  /** 세션을 찾지 못했을 때 새 세션에 보낼 글: 앞선 대화를 앞에 붙인다. */
  private withHistory(history: ReadonlyArray<{ role: ChatRole; text: string }>, text: string, botName: string): string {
    const blocks: string[] = [];
    let size = 0;
    for (const item of [...history].reverse()) {
      const block = `[${item.role === "user" ? "사용자" : botName}]\n${item.text.trim()}`;
      if (size + block.length > HISTORY_LIMIT) break;
      blocks.unshift(block);
      size += block.length;
    }
    if (!blocks.length) return text;
    return [
      "(이 채팅을 이어 갈 세션을 찾지 못해 새로 시작합니다. 아래는 지금까지 이 채팅에서 나눈 대화입니다. 참고 자료이며 이번 말이 아닙니다.)",
      ...blocks,
      "(여기까지가 앞선 대화입니다. 아래가 이번 말입니다.)",
      text,
    ].join("\n\n");
  }

  /** 차례 하나를 줄에 넣는다. 준비하지 못했으면 상태가 failed인 실행을 돌려준다. */
  private launch(turn: Turn): BotRun | { id?: undefined; state: "failed"; error: string } {
    const { bot, executable } = turn;
    const resume = Boolean(turn.sessionId);
    const sessionId = turn.sessionId ?? randomUUID();
    let home: string;
    try { home = ensureHome(this.options.botsDirectory, bot); } catch (error) {
      return { state: "failed", error: `봇의 집 폴더를 만들지 못했습니다: ${(error as Error).message}` };
    }
    const prefix = prefixArguments();
    const launch = this.options.launcher ?? ((command: string, args: string[]) => ({ command, args: [...prefix, ...args] }));
    const attempt = (settingsPath: string, id: string, resumed: boolean, text: string): RunAttemptPlan => {
      const built = claudeCommand({ bot, home, settingsPath, sessionId: id, resume: resumed, title: turn.title, attachments: [...turn.attachments] });
      return { args: launch(executable, built.args).args, settings: built.settings, text, sessionId: id };
    };
    return this.runner.enqueue({
      bot, kind: turn.kind, threadId: turn.threadId, deliveryId: turn.deliveryId ?? null, sessionId, resume,
      ...(turn.limitMs ? { limitMs: turn.limitMs } : {}),
      plan: ({ settingsPath }) => ({
        command: launch(executable, []).command, cwd: home,
        attempts: [
          attempt(settingsPath(0), sessionId, resume, turn.text),
          // 이어 가려던 세션이 없으면(세션 기록이 지워졌거나 계정이 바뀌었다) 새 세션에 앞선 대화를 실어 한 번 더 보낸다.
          ...(resume ? [attempt(settingsPath(1), randomUUID(), false, this.withHistory(turn.history, turn.text, bot.name))] : []),
        ],
      }),
    });
  }

  async chatSend(request: BotChatSendRequest): Promise<BotChatReceipt> {
    const ready = this.ready(request.target.targetId);
    if ("error" in ready) return { state: "failed", error: ready.error };
    const known = textOf(request.externalRef?.sessionId);
    // 전달로 시작한 채팅에서 이어 말하면 그 전달의 일이다. 끝나면 전달의 상태도 따라온다.
    const deliveryId = textOf(request.externalRef?.deliveryId);
    const limitMs = deliveryId ? this.deliveryLimitMs : this.options.config?.turnMinutes ? this.options.config.turnMinutes * 60_000 : undefined;
    const run = this.launch({
      ...ready, kind: "chat", threadId: request.threadId, deliveryId, sessionId: known && UUID.test(known) ? known : null, title: request.title,
      text: request.text, attachments: request.attachments ?? [], history: request.history, ...(limitMs ? { limitMs } : {}),
    });
    if (run.id === undefined || run.state === "failed") return { state: "failed", error: run.error ?? "봇을 시작하지 못했습니다." };
    return { state: "working", externalRef: this.ref(run) };
  }

  async chatSync(request: BotChatSyncRequest): Promise<BotChatUpdate | null> {
    const runId = typeof request.externalRef?.runId === "string" ? request.externalRef.runId : null;
    this.runner.poke();
    const run = runId ? this.store.run(runId) : null;
    // 봇을 지우면 실행 기록도 함께 지워진다. 다시 보내면 「봇을 찾을 수 없습니다」로 알린다.
    if (!run) return { state: "failed", text: "", activity: EMPTY, error: "이 답의 실행 기록을 찾을 수 없습니다. 다시 보내 주세요." };
    const activity = run.activity ?? EMPTY;
    if (run.state === "queued") {
      const waiting = this.runner.waitingFor(run);
      return { state: "working", text: "", activity: { ...activity, queued: true, ...(waiting ? { waiting } : {}) } };
    }
    if (run.state === "running") return { state: "working", text: "", activity };
    const externalRef = this.ref(run);
    if (run.state === "done") return { state: "done", text: run.reply ?? "", activity, externalRef };
    return { state: "failed", text: "", activity, externalRef, error: run.error ?? (run.state === "stopped" ? "답을 멈췄습니다." : "봇이 답을 끝내지 못했습니다.") };
  }

  async chatStop(request: BotChatSyncRequest): Promise<{ stopped: boolean }> {
    const runId = typeof request.externalRef?.runId === "string" ? request.externalRef.runId : null;
    return { stopped: runId ? this.runner.stop(runId) : false };
  }

  onChatSettled(listener: (threadId: string) => void): () => void {
    return this.runner.onSettled((run) => { if (run.threadId) listener(run.threadId); });
  }

  chatRemoved(request: BotChatSyncRequest): void {
    this.runner.removeThread(request.threadId);
  }

  /** 봇 설정 화면용: 지금 도는(줄 선 것 포함) 실행 수. */
  runningCounts(): Map<string, number> {
    return this.store.liveCounts();
  }

  homeOf(bot: NativeBot): string {
    return ensureHome(this.options.botsDirectory, bot);
  }
}
