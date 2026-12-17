import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botDeliveryMessage, isChatNoReply, type BotChat, type BotDelivery, type BotTarget, type ChatActivity, type ChatStep, type ChatStepState } from "@relay/core";
import type { OrcaBotConfig } from "../config";
import { isStaging } from "../environment";
import type { BotAdapter, BotAdapterHealth, BotChatReceipt, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate, BotDeliveryReceipt, BotDeliveryRequest } from "./types";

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
  // Orca는 사용자가 평소 쓰는 앱이다. 시험 환경이 그 앱의 봇에게 말을 걸지 않는다.
  if (isStaging()) return null;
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

/** Orca 봇의 채팅은 Orca 세션이다. 채팅 ID 앞에 이 머리를 붙이면 `orca agent send|read`의 대상이 된다. */
const CHAT_HANDLE = "orca_session_id:";
/** `orca agent send`는 글을 명령 인자로만 받는다. 이보다 길면 파일로 남기고 경로를 보낸다. */
const CHAT_ARG_LIMIT = 6_000;
/** 「이 말이 내가 보낸 말인가」를 가리는 데 쓰는, 보낸 글의 머리 글자 수. */
const CHAT_HEAD_LENGTH = 80;
const CHAT_READ_LIMIT = 60;
const CHAT_READ_MAX = 100;
/** 상태를 알 수 없는 채팅은 이만큼 조용하면 답이 끝난 것으로 본다. */
const CHAT_QUIET_MS = 15_000;
const CHAT_NOTES_KEPT = 12;
/** 진행 과정으로 남기는 걸음 수와 중간 글 하나의 길이. 화면이 답을 기다리며 1초마다 다시 받는 값이라 크게 두지 않는다. */
const CHAT_STEPS_KEPT = 80;
const CHAT_STEP_TEXT = 2_000;

type OrcaEntry = { kind?: string; role?: string; text?: string; name?: string; state?: string };
type OrcaRead = { state?: string; entries?: OrcaEntry[]; limited?: boolean };
type ChatRead = { ok: true; data: OrcaRead } | { ok: false; gone: boolean; message: string };

const squeeze = (value: string) => value.replace(/\s+/g, " ").trim();
const clipText = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };
export const orcaChatHead = (text: string) => Array.from(squeeze(text)).slice(0, CHAT_HEAD_LENGTH).join("");
const isUser = (entry: OrcaEntry) => entry.kind === "message" && entry.role === "user";

/**
 * 읽어 온 항목에서 내 말에 대한 차례를 떼어 낸다.
 * 내 말은 머리(head)가 든 마지막 사용자 말이다. 그 뒤에 다른 사용자 말이 있으면 차례는 이미 끝났다(closed).
 * 사용자 말이 하나도 없는 창은 내 말이 창 밖으로 밀려난 긴 차례로 보고 전부를 같은 차례로 본다.
 * lenient면 머리가 맞는 말이 없을 때 마지막 사용자 말을 내 말로 본다(끝난 것이 따로 확인된 경우).
 */
function chatTurn(entries: OrcaEntry[], head: string, lenient: boolean): { found: boolean; closed: boolean; items: OrcaEntry[] } {
  const users: number[] = [];
  entries.forEach((entry, index) => { if (isUser(entry)) users.push(index); });
  if (!users.length) return { found: entries.length > 0, closed: false, items: entries };
  let mine = -1;
  if (head) for (const index of users) if (squeeze(entries[index]!.text ?? "").includes(head)) mine = index;
  if (mine < 0 && lenient) mine = users[users.length - 1]!;
  if (mine < 0) return { found: false, closed: false, items: [] };
  const next = users.find((index) => index > mine);
  return { found: true, closed: next !== undefined, items: entries.slice(mine + 1, next) };
}

/** Orca가 알려 주는 도구 상태를 걸음의 상태로 옮긴다. 모르는 값은 비워 둔다. */
function stepState(value: string | undefined): ChatStepState | undefined {
  const state = (value ?? "").toLowerCase();
  if (/^(completed?|done|success|succeeded|finished)$/.test(state)) return "done";
  if (/^(running|pending|in_progress|started|working)$/.test(state)) return "running";
  if (/^(failed|error|errored|cancell?ed|denied|rejected|interrupted)$/.test(state)) return "failed";
  return undefined;
}

/** 차례의 항목을 일어난 순서대로 걸음으로 옮긴다. final이면 마지막 글은 답이므로 뺀다. Orca는 도구의 이름과 상태만 알려 준다. */
function chatSteps(items: OrcaEntry[], final: boolean): ChatStep[] {
  let answer = -1;
  if (final) items.forEach((entry, index) => { if (entry.kind === "message" && entry.role === "assistant" && (entry.text ?? "").trim()) answer = index; });
  const steps: ChatStep[] = [];
  items.forEach((entry, index) => {
    if (entry.kind === "tool") {
      const state = stepState(entry.state);
      steps.push({ kind: "tool", name: clipText(asText(entry.name) ?? "도구", 80), ...(state ? { state } : {}) });
    } else if (entry.kind === "error") {
      const text = (entry.text ?? "").trim();
      if (text) steps.push({ kind: "error", text: clipText(text, 1_000) });
    } else if (entry.kind === "message" && entry.role === "assistant" && index !== answer) {
      const text = (entry.text ?? "").trim();
      if (text && !isChatNoReply(text)) steps.push({ kind: "note", text: clipText(text, CHAT_STEP_TEXT) });
    }
  });
  // 차례가 끝났는데 실행 중으로 남은 도구는 끝난 것이다(Orca가 마지막 상태를 늦게 적는 때가 있다).
  if (final) for (const step of steps) if (step.kind === "tool" && step.state === "running") step.state = "done";
  return steps.slice(-CHAT_STEPS_KEPT);
}

/** 차례의 항목을 답과 진행 과정으로 나눈다. final이면 마지막 글이 답이고 앞의 글은 진행 과정이다. */
function chatReply(items: OrcaEntry[], final: boolean): { text: string; activity: ChatActivity; said: number } {
  const said = items.filter((entry) => entry.kind === "message" && entry.role === "assistant").map((entry) => (entry.text ?? "").trim()).filter(Boolean);
  const tools = items.filter((entry) => entry.kind === "tool");
  const errors = items.filter((entry) => entry.kind === "error").map((entry) => clipText((entry.text ?? "").trim(), 1_000)).filter(Boolean);
  const last = final ? said[said.length - 1] : undefined;
  const notes = (final ? said.slice(0, -1) : said).filter((note) => !isChatNoReply(note));
  const lastTool = asText(tools[tools.length - 1]?.name);
  return {
    text: last && !isChatNoReply(last) ? last : "",
    said: said.length,
    activity: {
      tools: tools.length,
      ...(lastTool ? { lastTool } : {}),
      notes: notes.slice(-CHAT_NOTES_KEPT).map((note) => clipText(note, 4_000)),
      errors: errors.slice(-5),
      steps: chatSteps(items, final),
    },
  };
}

function spillToTemp(text: string): string {
  const directory = path.join(tmpdir(), "relay-chat");
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `message-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.md`);
  writeFileSync(file, text, "utf8");
  return file;
}

/** Orca 봇 어댑터. `orca bot list`·`orca bot chats`·`orca orchestration send`를 인자 배열로 안전하게 호출한다. */
export class OrcaBotAdapter implements BotAdapter {
  readonly id = "orca";
  readonly label = "Orca 봇";

  constructor(
    private readonly options: { config?: OrcaBotConfig; deviceId?: string; deviceName?: string; runner?: CommandRunner; now?: () => number } = {},
  ) {}

  private get enabled() { return this.options.config?.enabled !== false; }
  private get deviceId() { return this.options.deviceId || "local"; }
  private get run() { return this.options.runner ?? defaultRunner; }
  private now() { return (this.options.now ?? Date.now)(); }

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

  /**
   * 채팅에 말 한 번을 보낸다. 첫 말은 `orchestration send --chat new`로 새 채팅을 만들고,
   * 그 뒤로는 그 채팅(Orca 세션)에 `agent send`로 이어 말한다. 답은 chatSync가 읽는다.
   */
  async chatSend(request: BotChatSendRequest): Promise<BotChatReceipt> {
    const exe = this.executable();
    if (!exe) return { state: "failed", error: "Orca CLI를 찾을 수 없습니다." };
    const ref = request.externalRef ?? {};
    const botId = asText(ref.botId) ?? providerIdOf(request.target.targetId);
    const botName = request.target.label.trim() || asText(ref.botName) || botId;
    const sentAt = this.now();
    const chatId = asText(ref.chatId);

    if (!chatId) {
      const subject = clipText(request.title.trim() || "Relay Chat", 180);
      const sender = `relay:${request.threadId}`;
      const res = await this.run(exe, [
        "orchestration", "send",
        "--from", sender,
        "--to", `bot:${botId}`,
        "--type", "handoff",
        "--subject", subject,
        "--chat", "new",
        "--body-file", "-",
        "--json", "--full",
      ], { stdin: request.text, timeoutMs: 60_000 });
      const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
      if (res.exitCode !== 0 || !parsed || parsed.ok === false) {
        return { state: "failed", error: clipText(parsed?.error?.message || res.stderr.trim() || res.stdout.trim() || `orca 종료 코드 ${res.exitCode}`, 1_000) };
      }
      const result = parsed.result ?? {};
      const message = result.message && typeof result.message === "object" ? result.message as Record<string, unknown> : null;
      const handle = asText(message?.to_handle) ?? asText(message?.toHandle) ?? asText(result.to_handle);
      let created = handle?.startsWith(CHAT_HANDLE) ? handle.slice(CHAT_HANDLE.length) : asText(result.chatId) ?? asText(result.sessionId);
      if (!created) {
        // 응답에 채팅 ID가 없으면 방금 생긴 채팅을 제목과 시각으로 찾는다.
        const matched = this.pickMatchingChat(await this.listBotChats(exe, botName), { chatMode: "new", subject, since: sentAt });
        created = matched?.id;
      }
      if (!created) return { state: "failed", error: "새 채팅을 만들었지만 채팅 ID를 받지 못했습니다. Orca에서 채팅을 확인해 주세요." };
      const messageId = asText(message?.id) ?? asText(result.messageId);
      return {
        state: "working",
        externalRef: { chatId: created, botId, botName, sender, sentAt, head: orcaChatHead(request.text), ...(messageId ? { messageId } : {}) },
      };
    }

    let text = request.text;
    if (Array.from(text).length > CHAT_ARG_LIMIT) {
      let file: string;
      try { file = (request.spill ?? spillToTemp)(text); }
      catch (error) { return { state: "failed", error: `긴 글을 파일로 남기지 못했습니다: ${error instanceof Error ? error.message : String(error)}` }; }
      text = [
        "글이 길어 파일로 남겼습니다. 아래 파일을 끝까지 읽고 그 내용에 답해 주세요.",
        `- 파일: ${file}`,
        "",
        "(앞부분)",
        clipText(text, 600),
      ].join("\n");
    }
    const res = await this.run(exe, ["agent", "send", "--id", `${CHAT_HANDLE}${chatId}`, "--text", text, "--json"], { timeoutMs: 30_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || !parsed || parsed.ok === false) {
      return { state: "failed", error: clipText(parsed?.error?.message || res.stderr.trim() || res.stdout.trim() || `orca 종료 코드 ${res.exitCode}`, 1_000) };
    }
    const result = parsed.result ?? {};
    const receipt = result.receipt && typeof result.receipt === "object" ? result.receipt as Record<string, unknown> : null;
    const requestId = asText(receipt?.requestId) ?? asText(result.requestId);
    const sender = asText(ref.sender);
    return {
      state: "working",
      externalRef: { chatId, botId, botName, ...(sender ? { sender } : {}), sentAt, head: orcaChatHead(text), ...(requestId ? { requestId } : {}) },
    };
  }

  private async readChat(exe: string, chatId: string, limit: number): Promise<ChatRead> {
    const res = await this.run(exe, ["agent", "read", `${CHAT_HANDLE}${chatId}`, "--limit", String(limit), "--json"], { timeoutMs: 15_000 });
    const parsed = parseOrcaJson<OrcaRead>(res.stdout);
    if (parsed?.ok && parsed.result) return { ok: true, data: parsed.result };
    const message = parsed?.error?.message || res.stderr.trim() || `orca 종료 코드 ${res.exitCode}`;
    return { ok: false, gone: parsed?.error?.code === "agent_unknown", message: clipText(message, 500) };
  }

  /** 이어 보낸 말을 맡은 차례가 끝났는지 묻는다. 끝나지 않았으면 1초쯤 기다렸다가 timed_out을 돌려준다. */
  private async waitTurn(exe: string, requestId: string): Promise<{ status: string; outcome?: string } | null> {
    try {
      const res = await this.run(exe, ["agent", "wait", requestId, "--timeout", "1", "--json"], { timeoutMs: 10_000 });
      const parsed = parseOrcaJson<{ status?: string; outcome?: string }>(res.stdout);
      const status = asText(parsed?.result?.status);
      if (!status) return null;
      const outcome = asText(parsed?.result?.outcome);
      return { status, ...(outcome ? { outcome } : {}) };
    } catch { return null; }
  }

  /**
   * 기다리는 답을 한 번 확인한다.
   * 이어 보낸 말은 요청 ID가 있으므로 `agent wait`로 차례가 끝났는지 확정한 뒤 다시 읽는다(같은 글을 두 번 보내도 앞 차례의 답과 헷갈리지 않는다).
   * 첫 말은 요청 ID가 없어, 내 말이 마지막 사용자 말이고 채팅 상태가 done이면 끝난 것으로 본다.
   */
  async chatSync(request: BotChatSyncRequest): Promise<BotChatUpdate | null> {
    const exe = this.executable();
    if (!exe) return null;
    const ref = request.externalRef ?? {};
    const chatId = asText(ref.chatId);
    const empty: ChatActivity = { tools: 0, notes: [], errors: [] };
    if (!chatId) return { state: "failed", text: "", activity: empty, error: "봇 쪽 채팅을 찾을 수 없습니다." };
    const head = asText(ref.head) ?? "";
    const requestId = asText(ref.requestId);

    let limit = CHAT_READ_LIMIT;
    let read = await this.readChat(exe, chatId, limit);
    if (!read.ok) return read.gone ? { state: "failed", text: "", activity: empty, error: "Orca에서 이 채팅을 찾을 수 없습니다. 채팅이 지워졌을 수 있습니다." } : null;
    let turn = chatTurn(read.data.entries ?? [], head, false);
    if (!turn.found && read.data.limited) {
      // 내 말이 읽은 창에 없으면 한 번 더 넓게 읽는다.
      limit = CHAT_READ_MAX;
      const wider = await this.readChat(exe, chatId, limit);
      if (wider.ok) { read = wider; turn = chatTurn(wider.data.entries ?? [], head, false); }
    }

    const working = (items: OrcaEntry[], nextRef?: Record<string, unknown>): BotChatUpdate => ({
      state: "working", text: "", activity: chatReply(items, false).activity, ...(nextRef ? { externalRef: nextRef } : {}),
    });
    const finish = (items: OrcaEntry[], failure?: string): BotChatUpdate => {
      const reply = chatReply(items, true);
      const lastError = reply.activity.errors[reply.activity.errors.length - 1];
      if (failure) return { state: "failed", text: reply.text, activity: reply.activity, error: lastError ? `${failure} ${lastError}` : failure };
      if (!reply.said && lastError) return { state: "failed", text: "", activity: reply.activity, error: lastError };
      return { state: "done", text: reply.text, activity: reply.activity };
    };

    // 내 말 뒤에 다른 사용자 말이 왔으면 내 차례는 이미 끝났다.
    if (turn.closed) return finish(turn.items);
    const state = asText(read.data.state);
    if (state === "working") return working(turn.items);

    if (requestId) {
      const waited = await this.waitTurn(exe, requestId);
      if (waited?.status === "timed_out") return working(turn.items);
      if (waited?.status === "refused") return { state: "failed", text: "", activity: empty, error: "봇이 이 말을 받지 않았습니다." };
      if (waited?.status === "fenced") return { state: "failed", text: "", activity: empty, error: "봇 쪽 대화가 새로 바뀌어 답을 받을 수 없습니다. 새 채팅으로 다시 보내 주세요." };
      if (waited?.status === "done") {
        const fresh = await this.readChat(exe, chatId, limit);
        if (fresh.ok) read = fresh;
        const settled = chatTurn(read.data.entries ?? [], head, true);
        const failure = waited.outcome && waited.outcome !== "success" ? `봇이 답을 끝내지 못했습니다 (${waited.outcome}).` : undefined;
        return finish(settled.items, failure);
      }
      // shared·unproven·알 수 없음: 아래의 읽은 상태로 판단한다.
    }

    if (!turn.found) return working([]);
    if (state === "done") return finish(turn.items);

    // 상태를 알 수 없는 채팅: 답이 있고 한동안 달라지지 않으면 끝난 것으로 본다.
    const reply = chatReply(turn.items, false);
    const mark = `${turn.items.length}:${reply.said}:${reply.activity.tools}`;
    const now = this.now();
    if (ref.mark !== mark) return working(turn.items, { ...ref, mark, markAt: now });
    const markAt = typeof ref.markAt === "number" ? ref.markAt : now;
    if (reply.said && now - markAt >= CHAT_QUIET_MS) return finish(turn.items);
    return working(turn.items);
  }

  async chatOpen(request: BotChatSyncRequest): Promise<{ ok: boolean; error?: string }> {
    const exe = this.executable();
    if (!exe) return { ok: false, error: "Orca CLI를 찾을 수 없습니다." };
    const ref = request.externalRef ?? {};
    const chatId = asText(ref.chatId);
    if (!chatId) return { ok: false, error: "아직 봇 쪽에 채팅이 만들어지지 않았습니다." };
    const botName = asText(ref.botName) ?? request.targetName;
    const res = await this.run(exe, ["bot", "chats", "open", chatId, "--bot", botName, "--focus", "--json"], { timeoutMs: 10_000 });
    const parsed = parseOrcaJson<Record<string, unknown>>(res.stdout);
    if (res.exitCode !== 0 || (parsed && parsed.ok === false)) {
      return { ok: false, error: parsed?.error?.message || res.stderr.trim() || `orca 종료 코드 ${res.exitCode}` };
    }
    return { ok: true };
  }
}
