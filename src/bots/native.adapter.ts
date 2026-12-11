import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { BotDelivery, BotTarget, ChatActivity, ChatRole, NativeBot } from "@relay/core";
import type { NativeBotConfig } from "../config";
import { claudeCommand, CLAUDE_TESTED_VERSION } from "./native/claude.engine";
import { ensureHome } from "./native/home";
import type { BotRunner, RunAttemptPlan } from "./native/runner";
import type { BotRun, NativeBotStore } from "./native/store";
import type {
  BotAdapter, BotAdapterHealth, BotChatReceipt, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate, BotDeliveryReceipt, BotDeliveryRequest,
} from "./types";

export const NATIVE_ADAPTER_ID = "native";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_TTL_MS = 5 * 60_000;
/** 세션을 찾지 못해 새로 시작할 때 함께 보내는 앞선 대화의 글자 수 한도. */
const HISTORY_LIMIT = 60_000;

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

const EMPTY: ChatActivity = { tools: 0, notes: [], errors: [], steps: [] };

export type NativeBotAdapterOptions = {
  store: NativeBotStore;
  runner: BotRunner;
  botsDirectory: string;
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
      capabilities: ["discover", "chats", "cancel"],
      defaultDeliveryStyle: "link",
      meta: { level: bot.level, ...(bot.model ? { model: bot.model } : {}) },
    }));
  }

  async deliver(_request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    return { state: "failed", error: "Relay 봇은 아직 블루프린트 전달을 받지 않습니다. Relay Chat에서 블루프린트를 붙여 말해 주세요." };
  }

  async checkDelivery(_delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    return null;
  }

  private ref(run: BotRun): Record<string, unknown> {
    return { engine: "claude", sessionId: run.sessionId, runId: run.id };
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

  async chatSend(request: BotChatSendRequest): Promise<BotChatReceipt> {
    const bot = this.store.bot(nativeBotIdOf(request.target.targetId));
    if (!bot) return { state: "failed", error: "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    if (!bot.enabled) return { state: "failed", error: "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요." };
    const cli = this.cli();
    if (!cli.path) return { state: "failed", error: cli.reason ?? "Claude Code CLI를 찾지 못했습니다." };
    const executable = cli.path;

    const known = typeof request.externalRef?.sessionId === "string" && UUID.test(request.externalRef.sessionId) ? request.externalRef.sessionId : null;
    const sessionId = known ?? randomUUID();
    const resume = Boolean(known);
    let home: string;
    try { home = ensureHome(this.options.botsDirectory, bot); } catch (error) {
      return { state: "failed", error: `봇의 집 폴더를 만들지 못했습니다: ${(error as Error).message}` };
    }
    const prefix = prefixArguments();
    const launch = this.options.launcher ?? ((command: string, args: string[]) => ({ command, args: [...prefix, ...args] }));
    const attempt = (settingsPath: string, id: string, resumed: boolean, text: string): RunAttemptPlan => {
      const built = claudeCommand({ bot, home, settingsPath, sessionId: id, resume: resumed, title: request.title, attachments: request.attachments ?? [] });
      return { args: launch(executable, built.args).args, settings: built.settings, text, sessionId: id };
    };
    const run = this.runner.enqueue({
      bot, kind: "chat", threadId: request.threadId, sessionId, resume,
      ...(this.options.config?.turnMinutes ? { limitMs: this.options.config.turnMinutes * 60_000 } : {}),
      plan: ({ settingsPath }) => ({
        command: launch(executable, []).command, cwd: home,
        attempts: [
          attempt(settingsPath(0), sessionId, resume, request.text),
          // 이어 가려던 세션이 없으면(세션 기록이 지워졌거나 계정이 바뀌었다) 새 세션에 앞선 대화를 실어 한 번 더 보낸다.
          ...(resume ? [attempt(settingsPath(1), randomUUID(), false, this.withHistory(request.history, request.text, bot.name))] : []),
        ],
      }),
    });
    if (run.state === "failed") return { state: "failed", error: run.error ?? "봇을 시작하지 못했습니다." };
    return { state: "working", externalRef: this.ref(run) };
  }

  async chatSync(request: BotChatSyncRequest): Promise<BotChatUpdate | null> {
    const runId = typeof request.externalRef?.runId === "string" ? request.externalRef.runId : null;
    this.runner.poke();
    const run = runId ? this.store.run(runId) : null;
    // 봇을 지우면 실행 기록도 함께 지워진다. 다시 보내면 「봇을 찾을 수 없습니다」로 알린다.
    if (!run) return { state: "failed", text: "", activity: EMPTY, error: "이 답의 실행 기록을 찾을 수 없습니다. 다시 보내 주세요." };
    const activity = run.activity ?? EMPTY;
    if (run.state === "queued") return { state: "working", text: "", activity: { ...activity, queued: true } };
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
    return this.runner.onSettled((run) => { if (run.kind === "chat" && run.threadId) listener(run.threadId); });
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
