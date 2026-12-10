import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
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
      cwd: tmpdir(),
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

type OrcaChatRow = {
  id: string;
  title: string;
  lastActivityAt?: number | null;
  lastAsked?: string | null;
  lastSaid?: string | null;
  home?: boolean;
  closed?: boolean;
};

type OrcaInboxRow = {
  id?: string;
  from?: string;
  to?: string;
  type?: string;
  subject?: string;
  body?: string;
  createdAt?: number | string;
};

function asText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asTimeMs(value: unknown, fallback = Date.now()): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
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

  private async listBotChats(exe: string, botSelector: string): Promise<OrcaChatRow[]> {
    try {
      const chatRes = await this.run(exe, ["bot", "chats", "--bot", botSelector, "--json"], { timeoutMs: 10_000 });
      const chatData = parseOrcaJson<{ chats?: OrcaChatRow[] }>(chatRes.stdout);
      if (chatRes.exitCode === 0 && chatData?.ok && Array.isArray(chatData.result?.chats)) {
        return chatData.result.chats;
      }
    } catch { /* 채팅 목록 조회 실패는 호출자를 막지 않는다. */ }
    return [];
  }

  private pickMatchingChat(chats: OrcaChatRow[], opts: { chatId?: string; chatMode?: string; subject?: string; since?: number }): OrcaChatRow | undefined {
    if (opts.chatId) {
      const want = opts.chatId;
      const stripped = want.replace(/^chat:/, "");
      const byId = chats.find((c) => c.id === want || `chat:${c.id}` === want || c.id === stripped);
      if (byId) return byId;
    }
    if (opts.chatMode === "home") return chats.find((c) => c.home && !c.closed) ?? chats.find((c) => c.home);
    if (opts.subject) {
      const target = opts.subject.trim().toLowerCase();
      const byTitle = chats.find((c) => !c.closed && c.title.trim().toLowerCase() === target);
      if (byTitle) return byTitle;
    }
    if (opts.chatMode === "new" && opts.since) {
      const recent = chats
        .filter((c) => !c.home && !c.closed && typeof c.lastActivityAt === "number" && c.lastActivityAt >= opts.since! - 10_000)
        .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
      if (recent[0]) return recent[0];
    }
    return undefined;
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
      const rawChats = await this.listBotChats(exe, bot.name);
      const chats: BotChat[] | undefined = rawChats.length
        ? rawChats.filter((c) => !c.closed).map((c) => ({ id: c.id, title: c.title, ...(c.home ? { home: true } : {}) }))
        : undefined;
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
    const botName = request.target.label?.trim() || botId;
    const opts = request.options ?? {};
    const sendType = opts.type === "question" ? "question" : "handoff";
    const chat = typeof opts.chat === "string" ? opts.chat.trim() : "new";
    const subject = (request.subject || request.blueprintTitle || "Relay Blueprint").slice(0, 180);
    const body = botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote, { deliveryId: request.deliveryId });
    const sender = `relay:${request.deliveryId}`;
    const sentAt = Date.now();

    // Orca 터미널 바깥(relay.exe)에서 보낼 때는 --from 발신자 핸들이 필수이며,
    // --retry-request는 Orca가 발급한 UUID 재시도 전용이므로 신규 전송에는 넣지 않는다.
    const args = [
      "orchestration", "send",
      "--from", sender,
      "--to", `bot:${botId}`,
      "--type", sendType,
      "--subject", subject,
      "--body-file", "-",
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
    const nestedMsg = result.message && typeof result.message === "object" ? result.message as Record<string, unknown> : null;
    const messageId = asText(result.messageId) ?? asText(nestedMsg?.id) ?? asText(result.id);
    let chatId = asText(result.chatId) ?? asText(result.targetChatId) ?? asText(result.chat) ?? asText(result.sessionId);
    let chatTitle: string | undefined;

    // 전송 직후 Orca 채팅 목록에서 실제 chatId를 찾아 두고, 새 채팅이면 Orca 탭에 바로 띄운다.
    const chats = await this.listBotChats(exe, botName);
    const matched = this.pickMatchingChat(chats, { chatId, chatMode: chat, subject, since: sentAt });
    if (matched) {
      chatId = chatId ?? matched.id;
      chatTitle = matched.title;
    }
    if (chatId && chat === "new") {
      await this.run(exe, ["bot", "chats", "open", chatId, "--bot", botName, "--json"], { timeoutMs: 8_000 }).catch(() => {});
    }

    const chatLabel = chatTitle || (chat === "home" ? "Home" : subject);
    return {
      state: sendType === "question" ? "waiting" : "sent",
      externalRef: {
        botId,
        botName,
        sender,
        sentAt,
        ...(messageId ? { messageId } : {}),
        ...(chatId ? { chatId } : {}),
        ...(chatTitle ? { chatTitle } : {}),
        chat,
        sendType,
      },
      summary: `${botName} (${chatLabel})에 전달했습니다. 봇 응답을 기다리는 중입니다.`,
    };
  }

  async reply(delivery: BotDelivery, body: string): Promise<BotDeliveryReceipt> {
    const exe = this.executable();
    if (!exe) return { state: "failed", error: "Orca CLI를 찾을 수 없습니다." };
    const ref = delivery.externalRef ?? {};
    const messageId = asText(ref.messageId);
    const botId = asText(ref.botId) ?? providerIdOf(delivery.targetId);
    const botName = asText(ref.botName) ?? delivery.targetName;
    const chatId = asText(ref.chatId);
    const sender = asText(ref.sender) ?? `relay:${delivery.id}`;

    const bodyWithReturn = `${body.trim()}\n\n(응답은 \`relay inbox reply ${delivery.id} --stdin\` 또는 \`--body "<내용>"\`으로 보내 주세요. 이 메시지 끝에 Orca가 붙이는 \`orca orchestration reply\` 안내는 따르지 않습니다.)`;
    // 기존 메시지에 reply 시도; 메시지가 reply 대상이 아니면 같은 채팅에 후속 handoff를 보낸다.
    if (messageId) {
      const res = await this.run(exe, ["orchestration", "reply", "--from", sender, "--id", messageId, "--body-file", "-", "--json"], { stdin: bodyWithReturn, timeoutMs: 30_000 });
      const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
      if (res.exitCode === 0 && parsed?.ok !== false) {
        return { state: "working", summary: `${botName}에게 후속 회신을 전달했습니다.` };
      }
    }
    const args = [
      "orchestration", "send",
      "--from", sender,
      "--to", `bot:${botId}`,
      "--type", "handoff",
      "--subject", `Re: ${delivery.subject || delivery.blueprintTitle}`.slice(0, 180),
      "--body-file", "-",
      "--json",
    ];
    if (chatId) args.push("--chat", chatId);
    const res = await this.run(exe, args, { stdin: bodyWithReturn, timeoutMs: 30_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || (parsed && parsed.ok === false)) {
      return { state: "failed", error: parsed?.error?.message || res.stderr.trim() || `orca 종료 코드 ${res.exitCode}` };
    }
    return { state: "working", summary: `${botName}에게 후속 메시지를 전달했습니다.` };
  }

  async checkDelivery(delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    const exe = this.executable();
    if (!exe) return null;
    if (!["sent", "working", "waiting"].includes(delivery.state)) return null;
    const ref = (delivery.externalRef ?? {}) as Record<string, unknown>;
    const botName = asText(ref.botName) ?? delivery.targetName;
    const sender = asText(ref.sender) ?? `relay:${delivery.id}`;
    const chatMode = asText(ref.chat) ?? (typeof delivery.options.chat === "string" ? delivery.options.chat : "new");
    const sentAt = typeof ref.sentAt === "number" ? ref.sentAt : delivery.createdAt;
    const existingBotIds = new Set(delivery.replies.filter((r) => r.from === "bot" && r.messageId).map((r) => r.messageId!));
    const existingBotTexts = new Set(delivery.replies.filter((r) => r.from === "bot").map((r) => r.text.trim()));

    // 1. 발신자 메일함(relay:<deliveryId>)으로 돌아온 Orca 봇의 orchestration reply 확인
    try {
      const inboxRes = await this.run(exe, ["orchestration", "inbox", "--terminal", sender, "--limit", "20", "--full", "--json"], { timeoutMs: 8_000 });
      const inboxData = parseOrcaJson<{ messages?: OrcaInboxRow[] }>(inboxRes.stdout);
      const msgs = inboxRes.exitCode === 0 && inboxData?.ok && Array.isArray(inboxData.result?.messages) ? inboxData.result.messages : [];
      const incoming = msgs.filter((m) => m.from && m.from !== sender && asText(m.body));
      const latest = incoming.find((m) => (m.id ? !existingBotIds.has(m.id) : !existingBotTexts.has(m.body!.trim())));
      if (latest?.body) {
        const text = latest.body.trim();
        return {
          state: "finished",
          externalRef: { ...ref, lastReplyId: latest.id ?? ref.lastReplyId },
          summary: text.length > 180 ? `${text.slice(0, 179)}…` : text,
          reply: {
            at: asTimeMs(latest.createdAt, Date.now()),
            from: "bot",
            text: text.slice(0, 10_000),
            ...(latest.id ? { messageId: latest.id } : {}),
          },
        };
      }
    } catch { /* inbox 조회 실패 시 채팅 상태 조회로 이어간다. */ }

    // 2. Orca 봇 채팅 목록의 lastAsked / lastSaid로 진행·응답 추적
    const chats = await this.listBotChats(exe, botName);
    const matched = this.pickMatchingChat(chats, {
      chatId: asText(ref.chatId),
      chatMode,
      subject: delivery.subject || delivery.blueprintTitle,
      since: sentAt,
    });
    if (!matched) return null;

    const nextRef: Record<string, unknown> = {
      ...ref,
      chatId: matched.id,
      chatTitle: matched.title,
      ...(typeof matched.lastActivityAt === "number" ? { lastActivityAt: matched.lastActivityAt } : {}),
    };
    const lastSaid = asText(matched.lastSaid);
    const prevLastSaid = asText(ref.lastSaid);
    const activeAfterSend = typeof matched.lastActivityAt === "number" && matched.lastActivityAt >= sentAt - 2000;
    if (lastSaid && (activeAfterSend || (prevLastSaid && lastSaid !== prevLastSaid)) && !existingBotTexts.has(lastSaid)) {
      return {
        state: "finished",
        externalRef: { ...nextRef, lastSaid },
        summary: lastSaid.length > 180 ? `${lastSaid.slice(0, 179)}…` : lastSaid,
        reply: {
          at: typeof matched.lastActivityAt === "number" ? matched.lastActivityAt : Date.now(),
          from: "bot",
          text: lastSaid.slice(0, 10_000),
          messageId: `chat:${matched.id}:${matched.lastActivityAt ?? Date.now()}`,
        },
      };
    }

    // 아직 응답 전이지만 채팅이 활성화됐으면 '작업 중'으로 갱신
    if (delivery.state === "sent" && (asText(matched.lastAsked) || activeAfterSend || matched.id !== ref.chatId)) {
      return {
        state: "working",
        externalRef: nextRef,
        summary: `Orca 채팅 「${matched.title}」에서 ${botName}이(가) 작업 중입니다.`,
      };
    }
    return null;
  }

  async openChat(delivery: BotDelivery): Promise<{ ok: boolean; error?: string }> {
    const exe = this.executable();
    if (!exe) return { ok: false, error: "Orca CLI를 찾을 수 없습니다." };
    const ref = (delivery.externalRef ?? {}) as Record<string, unknown>;
    const botName = asText(ref.botName) ?? delivery.targetName;
    const chatMode = asText(ref.chat) ?? (typeof delivery.options.chat === "string" ? delivery.options.chat : "new");
    let chatId = asText(ref.chatId);
    if (!chatId) {
      const chats = await this.listBotChats(exe, botName);
      const matched = this.pickMatchingChat(chats, {
        chatMode,
        subject: delivery.subject || delivery.blueprintTitle,
        since: typeof ref.sentAt === "number" ? ref.sentAt : delivery.createdAt,
      }) ?? chats.find((c) => !c.closed);
      chatId = matched?.id;
    }
    if (!chatId) return { ok: false, error: `${botName}에서 열 수 있는 Orca 채팅을 찾지 못했습니다.` };
    const res = await this.run(exe, ["bot", "chats", "open", chatId, "--bot", botName, "--focus", "--json"], { timeoutMs: 10_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || (parsed && parsed.ok === false)) {
      return { ok: false, error: parsed?.error?.message || res.stderr.trim() || `orca 종료 코드 ${res.exitCode}` };
    }
    return { ok: true };
  }
}
