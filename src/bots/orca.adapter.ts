import { existsSync } from "node:fs";
import path from "node:path";
import { botDeliveryMessage, type BotChat, type BotDelivery, type BotTarget } from "@relay/core";
import type { OrcaBotConfig } from "../config";
import type { BotAdapter, BotAdapterHealth, BotDeliveryReceipt, BotDeliveryRequest } from "./types";

const STRIP_ORCA_ENV = [
  "ORCA_AGENT_SESSION_ID",
  "ORCA_STRUCTURED_SESSION",
  "ORCA_AGENT_SESSION_SPAWN_TOKEN",
  "ORCA_CHAT_SCRATCH_DIR",
  "ORCA_TERMINAL_HANDLE",
  "ORCA_ENVIRONMENT",
  "ORCA_PAIRING_CODE",
];

type SpawnResult = { exitCode: number; stdout: string; stderr: string };
export type CommandRunner = (executable: string, args: string[], options?: { stdin?: string; timeoutMs?: number }) => Promise<SpawnResult>;

function cleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of STRIP_ORCA_ENV) delete env[key];
  return env;
}

export async function defaultRunner(executable: string, args: string[], options: { stdin?: string; timeoutMs?: number } = {}): Promise<SpawnResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  let proc;
  try {
    proc = Bun.spawn([executable, ...args], {
      env: cleanEnv(),
      stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // 백그라운드(콘솔 없는) relay.exe가 orca.exe를 부를 때 Windows Terminal 창이 깜빡이며 뜨지 않게 CREATE_NO_WINDOW를 건다.
      windowsHide: true,
    });
  } catch (error) {
    return { exitCode: -1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { proc.kill(); } catch { /* ignore */ } }, timeoutMs);
  timer.unref?.();
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) return { exitCode: 124, stdout, stderr: stderr || `시간 초과 (${timeoutMs}ms)` };
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export function resolveOrcaExecutable(configured?: string | null): string | null {
  const candidates: Array<string | undefined | null> = [
    process.env.RELAY_ORCA_CLI,
    configured,
    process.env.ORCA_CLI_COMMAND,
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.trim()) return candidate.trim();
  }
  const onPath = Bun.which(process.platform === "win32" ? "orca.exe" : "orca-ide") ?? (process.platform !== "linux" ? Bun.which("orca") : null);
  if (onPath) return onPath;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const standard = path.join(localAppData, "Programs", "orca", "resources", "bin", "orca.exe");
      if (existsSync(standard)) return standard;
    }
  }
  return null;
}

type OrcaEnvelope<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } };

function parseOrcaJson<T>(raw: string): OrcaEnvelope<T> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed) as OrcaEnvelope<T>; }
  catch {
    // 앞뒤 경고 줄이 섞였으면 마지막 JSON 객체만 떼어 읽는다.
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(trimmed.slice(start, end + 1)) as OrcaEnvelope<T>; } catch { return null; }
    }
    return null;
  }
}

function providerIdOf(targetId: string): string {
  return targetId.startsWith("orca:") ? targetId.slice("orca:".length) : targetId.startsWith("bot:") ? targetId.slice("bot:".length) : targetId;
}

/** Orca 봇 어댑터. `orca bot list`·`orca bot chats`·`orca orchestration send`를 인자 배열로 안전하게 호출한다. */
export class OrcaBotAdapter implements BotAdapter {
  readonly id = "orca";
  readonly label = "Orca 봇";

  constructor(
    private readonly options: { config?: OrcaBotConfig; deviceId?: string; deviceName?: string; runner?: CommandRunner } = {},
  ) {}

  private get enabled() { return this.options.config?.enabled !== false; }
  private get deviceId() { return this.options.deviceId || "local"; }
  private get run() { return this.options.runner ?? defaultRunner; }

  private executable(): string | null {
    if (!this.enabled) return null;
    return resolveOrcaExecutable(this.options.config?.cli);
  }

  private allowed(bot: { id: string; name: string }): boolean {
    const list = this.options.config?.allowedBots;
    if (!list?.length) return true;
    return list.some((entry) => entry === bot.id || entry.toLowerCase() === bot.name.toLowerCase());
  }

  async health(): Promise<BotAdapterHealth> {
    if (!this.enabled) return { ok: false, reason: "설정에서 Orca 어댑터가 꺼져 있습니다." };
    const exe = this.executable();
    if (!exe) return { ok: false, reason: "Orca CLI를 찾을 수 없습니다." };
    try {
      const res = await this.run(exe, ["status", "--json"], { timeoutMs: 10_000 });
      const data = parseOrcaJson<{ app?: { running?: boolean }; runtime?: { reachable?: boolean; appVersion?: string } }>(res.stdout);
      if (res.exitCode !== 0 || !data?.ok) {
        return { ok: false, reason: data?.error?.message || res.stderr.trim() || "Orca 런타임에 연결할 수 없습니다." };
      }
      const reachable = data.result?.runtime?.reachable !== false && data.result?.app?.running !== false;
      return { ok: reachable, version: data.result?.runtime?.appVersion, ...(!reachable ? { reason: "Orca가 실행 중이 아닙니다." } : {}) };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : "Orca 상태 확인 실패" };
    }
  }

  async discover(): Promise<BotTarget[]> {
    const exe = this.executable();
    if (!exe) return [];
    const res = await this.run(exe, ["bot", "list", "--json"], { timeoutMs: 15_000 });
    const data = parseOrcaJson<{ bots?: Array<{ id: string; name: string; agent?: string; paused?: boolean; specialty?: string }> }>(res.stdout);
    if (res.exitCode !== 0 || !data?.ok || !Array.isArray(data.result?.bots)) return [];
    const bots = data.result.bots.filter((b) => this.allowed(b));
    return Promise.all(bots.map(async (bot): Promise<BotTarget> => {
      let chats: BotChat[] | undefined;
      try {
        const chatRes = await this.run(exe, ["bot", "chats", "--bot", bot.name, "--json"], { timeoutMs: 10_000 });
        const chatData = parseOrcaJson<{ chats?: Array<{ id: string; title: string; home?: boolean; closed?: boolean }> }>(chatRes.stdout);
        if (chatRes.exitCode === 0 && chatData?.ok && Array.isArray(chatData.result?.chats)) {
          chats = chatData.result.chats.filter((c) => !c.closed).map((c) => ({ id: c.id, title: c.title, ...(c.home ? { home: true } : {}) }));
        }
      } catch { /* 채팅 목록 조회 실패는 봇 표시를 막지 않는다. */ }
      return {
        id: `orca:${bot.id}`,
        adapterId: this.id,
        providerTargetId: bot.id,
        name: bot.name,
        ...(bot.agent ? { agent: bot.agent } : {}),
        ...(bot.specialty ? { description: bot.specialty } : {}),
        status: bot.paused ? "paused" : "online",
        deviceId: this.deviceId,
        ...(this.options.deviceName ? { deviceName: this.options.deviceName } : {}),
        capabilities: ["discover", "chats", "link_delivery", "inline_delivery", "reply"],
        defaultDeliveryStyle: "hybrid",
        ...(chats ? { chats } : {}),
      };
    }));
  }

  async deliver(request: BotDeliveryRequest): Promise<BotDeliveryReceipt> {
    const exe = this.executable();
    if (!exe) return { state: "failed", error: "Orca CLI를 찾을 수 없습니다." };
    const botId = providerIdOf(request.target.targetId);
    const opts = request.options ?? {};
    const sendType = opts.type === "question" ? "question" : "handoff";
    const chat = typeof opts.chat === "string" ? opts.chat.trim() : "new";
    const subject = (request.subject || request.blueprintTitle || "Relay Blueprint").slice(0, 180);
    const body = botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote);

    const args = [
      "orchestration", "send",
      "--to", `bot:${botId}`,
      "--type", sendType,
      "--subject", subject,
      "--body-file", "-",
      "--retry-request", request.deliveryId,
      "--json",
    ];
    if (chat && chat !== "home") args.push("--chat", chat);
    if (typeof opts.item === "number" && Number.isInteger(opts.item) && opts.item > 0) {
      args.push("--item", String(opts.item));
    }

    const res = await this.run(exe, args, { stdin: body, timeoutMs: 60_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || (parsed && parsed.ok === false)) {
      const msg = parsed?.error?.message || res.stderr.trim() || res.stdout.trim() || `orca 종료 코드 ${res.exitCode}`;
      return { state: "failed", error: msg.slice(0, 1000) };
    }
    const result = parsed?.result ?? {};
    const messageId = typeof result.messageId === "string" ? result.messageId : typeof result.id === "string" ? result.id : undefined;
    const chatId = typeof result.chatId === "string" ? result.chatId : undefined;
    return {
      state: sendType === "question" ? "waiting" : "sent",
      externalRef: { botId, ...(messageId ? { messageId } : {}), ...(chatId ? { chatId } : {}), chat, sendType },
      summary: `${request.target.label || botId}에게 ${request.deliveryStyle === "inline" ? "전문" : "설계도 링크"}을 전달했습니다.`,
    };
  }

  async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const exe = this.executable();
    if (!exe) return { state: "failed", error: "Orca CLI를 찾을 수 없습니다." };
    const ref = delivery.externalRef ?? {};
    const messageId = typeof ref.messageId === "string" ? ref.messageId : undefined;
    const botId = typeof ref.botId === "string" ? ref.botId : providerIdOf(delivery.targetId);
    const chatId = typeof ref.chatId === "string" ? ref.chatId : undefined;

    // 기존 메시지에 reply 시도; 메시지가 reply 대상이 아니면 같은 채팅에 후속 handoff를 보낸다.
    if (messageId) {
      const res = await this.run(exe, ["orchestration", "reply", "--id", messageId, "--body-file", "-", "--json"], { stdin: body, timeoutMs: 30_000 });
      const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
      if (res.exitCode === 0 && parsed?.ok !== false) {
        return { state: "sent", summary: "회신을 전달했습니다." };
      }
    }
    const args = [
      "orchestration", "send",
      "--to", `bot:${botId}`,
      "--type", "handoff",
      "--subject", `Re: ${delivery.subject || delivery.blueprintTitle}`.slice(0, 180),
      "--body-file", "-",
      "--json",
    ];
    if (chatId) args.push("--chat", chatId);
    const res = await this.run(exe, args, { stdin: body, timeoutMs: 30_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || (parsed && parsed.ok === false)) {
      return { state: "failed", error: parsed?.error?.message || res.stderr.trim() || `orca 종료 코드 ${res.exitCode}` };
    }
    return { state: "sent", summary: "후속 메시지를 전달했습니다." };
  }
}
