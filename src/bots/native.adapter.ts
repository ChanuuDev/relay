import { acceptedGuide, guideScope, prepareTurnGuide, type GuideState } from "./native/turn-guide";
import { inventoryRun } from "./native/inventory-run";
import type { Environment } from "./native/inventory-scan";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { botDeliveryMessage, chatBuiltin, chatCommandTokens, chatGoalCommand, chatGoalError, nativeBotAsks, withContext, MAX_CHAT_TITLE, MAX_NATIVE_BOT_TOOLS, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, type BotDelivery, type BotSchedule, type BotScheduleView, type BotScheduleWaiting, type BotTarget, type ChatActivity, type ChatAnswerInput, type ChatAttachment, type ChatCommandsResponse, type ChatFilesResponse, type ChatRole, type NativeBot, type NativeBotEffort, type NativeBotEngine, type NativeBotTurnKind } from "@relay/core";
import type { ChatStore } from "../chat/chat.store";
import type { NativeBotConfig } from "../config";
import { RelayError } from "../errors";
import { botForEngine } from "./native/binding";
import { EngineCatalog, type EngineCatalogOptions, type EngineCli } from "./native/catalog";
import { applyChatCommands, BotCommands, hasGoal, userHome, type BotCommandsOptions, type CommandText } from "./native/commands";
import { BOT_ENGINES } from "./native/engines";
import { findBotFiles } from "./native/files";
import { botHome, ensureHome } from "./native/home";
import { deliveryIssue, visibleAttachments, type MaterialGuard } from "./native/materials";
import type { BotRunner, RunPlan } from "./native/runner";
import type { BotRun, BotRunKind, BotRunScope, BotStorage } from "./native/store";
import type {
  BotAdapter, BotAdapterHealth, BotChatReceipt, BotChatSayRequest, BotChatSendRequest, BotChatSyncRequest, BotChatUpdate, BotDeliveryReceipt, BotDeliveryRequest, BotOpenChat,
} from "./types";

export const NATIVE_ADAPTER_ID = "native";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 세션을 찾지 못해 새로 시작할 때 함께 보내는 앞선 대화의 글자 수 한도. */
const HISTORY_LIMIT = 60_000;
export const DELIVERY_NOTE = "(Relay 블루프린트 전달입니다. 사용자가 이 일을 끝까지 맡겼습니다. 진행과 답은 Relay Chat의 이 채팅에서도 보입니다.)";

export const SCHEDULE_NOTE = "(Relay 예약 실행입니다. 사용자가 화면 앞에 없을 수 있으니 되묻지 말고 할 수 있는 데까지 마친 뒤 결과를 답에 적어 주세요. 답은 Relay Chat의 이 채팅에 남습니다.)";

export const nativeTargetId = (botId: string) => `${NATIVE_ADAPTER_ID}:${botId}`;
export const nativeBotIdOf = (targetId: string) => (targetId.startsWith(`${NATIVE_ADAPTER_ID}:`) ? targetId.slice(NATIVE_ADAPTER_ID.length + 1) : targetId);

/** 전달에 이어 말할 때 회신하는 길을 함께 적는다. */
export const deliveryFollowUp = (said: string, deliveryId: string) => `${said}\n\n(결과는 \`relay inbox reply ${deliveryId} --stdin\` 또는 \`--body "<내용>"\`으로 보내 주세요.)`;

const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const clip = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

/** 봇에게 시킬 차례 하나. */
type Turn = {
  /** 실행 번호를 미리 정해 둔 차례(이벤트 예약). 없으면 새로 만든다. */
  runId?: string;
  bot: NativeBot;
  cli: EngineCli & { path: string };
  kind: BotRunKind;
  threadId: string;
  deliveryId?: string | null;
  /** 이어 갈 CLI 세션. 없으면 새 세션이다. */
  sessionId: string | null;
  title: string;
  text: string;
  /** 앞선 대화를 앞에 붙여 다시 보낼 때의 글(맨 앞의 `/스킬`이 통하지 않는다). 없으면 text다. */
  again?: string;
  control?: boolean;
  promptCommand?: string;
  inventory?: ReturnType<typeof inventoryRun>;
  said?: string;
  attachments: readonly ChatAttachment[];
  history: ReadonlyArray<{ role: ChatRole; text: string }>;
  limitMs?: number;
  /** 이 채팅에서만 쓰는 모델과 추론 강도. 없으면 봇 설정을 따른다. */
  model?: string;
  effort?: NativeBotEffort;
};

/** 저장소가 맡긴 차례. 봇 설정(에이전트·권한·모델)과 작업 폴더는 부르는 쪽이 이미 정했다. */
export type HostedTurn = {
  runId: string;
  bot: NativeBot;
  home: string;
  /** CLI를 띄울 폴더(스페이스의 작업 디렉토리). 없으면 집 폴더에서 띄운다. */
  cwd?: string;
  kind: BotRunKind;
  threadId: string;
  deliveryId: string | null;
  /** 이어 갈 CLI 세션. 없으면 새 세션이다. */
  sessionId: string | null;
  title: string;
  text: string;
  /** text 가운데 사용자가 친 글. `/스킬`은 여기서만 찾는다. */
  said: string;
  /** 새 세션에 함께 보낼 앞 대화의 발췌. 이어 가는 세션이면 그 세션이 사라졌을 때만 쓴다. */
  context: string;
  attachments: readonly ChatAttachment[];
  ask: boolean;
  /** 이 차례의 자리(방·스페이스·작업 디렉토리). 실행 기록에 남아 봇의 `relay self memory`가 읽는다. */
  scope?: BotRunScope;
  guide?: GuideState;
};

/** 예약이 봇의 차례를 만든 결과. busy는 앞선 답이 끝나지 않은 것이고, retry는 저장소에 닿지 못한 것처럼 다시 하면 나아질 수 있는 실패다. agenda는 대화방의 차례가 이어진 안건이다. */
export type Started = { threadId: string; runId?: string; turnId?: string; agenda?: { id: string; own: boolean } } | { error: string; busy?: boolean; retry?: boolean };
/** 이벤트 예약이 건넬 글과 요청 번호(`sch_` + 16진수 32자). 같은 번호로 다시 불러도 차례는 하나만 생긴다. */
export type ScheduleOccasion = { requestId: string; text: string };

/** 이 채팅에서 쓸 봇 설정. 봇과 다른 모델을 골랐으면 봇에 정해 둔 추론 강도는 쓰지 않는다(그 모델이 받지 않을 수 있다). */
export function tuned({ bot, model, effort }: Pick<Turn, "bot" | "model" | "effort">): NativeBot {
  const other = model !== undefined && model !== bot.model;
  return { ...bot, ...(other ? { model, effort: null } : {}), ...(effort ? { effort } : {}) };
}

const EMPTY: ChatActivity = { tools: 0, notes: [], errors: [], steps: [] };

/** 답을 줄 파일에 적은 뒤 지킴이가 CLI에 전하기를 기다리는 시간. 지킴이는 줄 파일을 0.12초마다 읽는다. */
const CONFIRM_MS = 5_000;
const CLOSED_TEXT: Record<"expired" | "cli_cancelled" | "send_failed" | "ended", string> = {
  expired: "답할 시간이 지나 닫힌 물음입니다.",
  cli_cancelled: "에이전트가 이 물음을 거뒀습니다.",
  send_failed: "에이전트에 답을 전하지 못했습니다.",
  ended: "답이 방금 끝났습니다.",
};

/**
 * 이 차례의 물음을 지킴이가 어떻게 다룰지. 화면에 물을 것이 하나도 없는 차례(예약, 전체 액세스의 전달 등)는 옛 방식대로 돈다.
 * 허락을 화면에 묻지 않는 차례에 CLI가 허락을 구하면, 전체 액세스는 그대로 받아들이고 그 밖에는 거절한다.
 */
/**
 * 이 차례를 `agy acp`로 돌릴지. 설정으로 켰고, Antigravity 봇의 전체 액세스 일반 채팅일 때만이다.
 * 플랜·작업 수준은 CLI에 넘기던 허락·금지 규칙을 `agy acp`로는 그대로 지킬 수 없어 기존 방식에 둔다. 예약과 전달도 기존 방식이다.
 */
export const usesAcp = (config: Pick<NativeBotConfig, "antigravityTransport"> | undefined, bot: Pick<NativeBot, "engine" | "level">, kind: NativeBotTurnKind): boolean =>
  config?.antigravityTransport === "acp" && bot.engine === "antigravity" && bot.level === "full" && kind === "chat";

export function runAsks(bot: Pick<NativeBot, "engine" | "level">, asks: { permission: boolean; question: boolean }): RunPlan["asks"] {
  if (!asks.permission && !asks.question) return undefined;
  return { ...asks, fallback: bot.level === "full" ? "allow" : "deny", rules: bot.level === "work" && bot.engine === "claude" };
}

export type NativeBotAdapterOptions = {
  store: BotStorage;
  runner: BotRunner;
  botsDirectory: string;
  /** 블루프린트 전달마다 채팅을 만드는 데 쓴다. 없으면 전달을 받지 않는다. */
  chats?: ChatStore;
  config?: NativeBotConfig;
  deviceId?: string;
  deviceName?: string;
  inventoryProfile?: Environment["profile"];
  now?: () => number;
  /** 답을 적은 뒤 지킴이가 CLI에 전하기를 기다리는 시간(ms). */
  confirmMs?: number;
  /** 그 봇에게 보일 자료의 문지기. 없으면 모든 자료가 열려 있다. */
  materials?: (botId: string) => MaterialGuard;
  /** 예약이 제때 스스로 돌아 실행을 만들었을 때 불린다(작업 상태 알림이 회차를 가리는 데 쓴다). */
  scheduled?: (run: BotRun, schedule: BotSchedule, plannedAt: number) => void;
  /** 이벤트 예약이 적어 두고 아직 건네지 않은 일. */
  waiting?: (schedule: BotSchedule) => BotScheduleWaiting;
} & Pick<EngineCatalogOptions, "resolveCli" | "readVersion" | "readModels" | "readUsage" | "accountEnv" | "accountMeta"> & Pick<BotCommandsOptions, "readCommands" | "userHome" | "accountKey">;

/**
 * Relay 내장 봇 어댑터. Relay 서버가 에이전트 CLI(Claude Code·Codex·Antigravity·Grok)를 직접 띄워 봇으로 삼는다.
 * 다른 앱(Orca)이 켜져 있을 필요가 없다. 채팅 하나는 CLI 세션 하나이고, 말 한 번은 실행(`bot_runs`) 하나다.
 */
export class NativeBotAdapter implements BotAdapter {
  readonly id = NATIVE_ADAPTER_ID;
  readonly label = "Relay 봇";
  /** 이 PC의 에이전트 CLI들. */
  readonly catalog: EngineCatalog;
  private readonly commands: BotCommands;

  constructor(protected readonly options: NativeBotAdapterOptions) {
    this.catalog = new EngineCatalog(options);
    this.commands = new BotCommands(options);
  }

  /** 에이전트들의 설정이 있는 사용자 폴더. */
  inventoryEnvironment(cwd?: string): Environment {
    return { device:this.options.deviceName || "이 PC", root: this.options.botsDirectory, home: this.userHome, bots: this.store.bots(), cwd,
      profile: this.options.inventoryProfile ?? (engine => ({ id: this.options.accountKey?.(engine) ?? "system", env: this.options.accountEnv?.(engine) ?? {} })) };
  }

  private previous(thread: string, session: string) {
    const run = this.store.runsForThread(thread).findLast(r => r.sessionId === session && (r.accepted || r.state === "done" || r.activity?.goal?.status === "stopped"));
    return run && acceptedGuide(this.runner.dir(run), run);
  }

  get userHome(): string { return this.options.userHome ?? userHome(); }

  protected get store() { return this.options.store; }
  protected get runner() { return this.options.runner; }
  protected now() { return (this.options.now ?? Date.now)(); }

  async setInitialTitle(threadId: string, runId: string, title: string): Promise<boolean> {
    return this.options.chats?.setInitialTitle(threadId, runId, title) ?? false;
  }

  /** 켜 둔 봇들이 쓰는 에이전트 가운데 하나라도 쓸 수 있으면 된다. 봇이 없으면 아무 에이전트나 본다. */
  async health(): Promise<BotAdapterHealth> {
    const used = new Set(this.store.bots().filter((bot) => bot.enabled).map((bot) => bot.engine));
    const statuses = await Promise.all(NATIVE_BOT_ENGINES.filter((engine) => !used.size || used.has(engine)).map((engine) => this.catalog.status(engine)));
    const working = statuses.filter((status) => status.ok);
    if (!working.length) return { ok: false, reason: statuses[0]?.reason ?? "에이전트 CLI를 찾지 못했습니다." };
    return { ok: true, version: working.length === 1 ? working[0]!.version : working.map((status) => `${NATIVE_BOT_ENGINE_LABELS[status.engine]} ${status.version}`).join(" · ") };
  }

  async discover(): Promise<BotTarget[]> {
    const bots = this.store.bots();
    const working = new Map((await Promise.all([...new Set(bots.map((bot) => bot.engine))].map((engine) => this.catalog.status(engine)))).map((status) => [status.engine, status.ok]));
    return bots.map((bot): BotTarget => ({
      id: nativeTargetId(bot.id),
      adapterId: this.id,
      providerTargetId: bot.id,
      name: bot.name,
      agent: NATIVE_BOT_ENGINE_LABELS[bot.engine],
      ...(bot.description ? { description: bot.description } : {}),
      status: !bot.enabled ? "paused" : working.get(bot.engine) ? "online" : "offline",
      deviceId: this.options.deviceId || "local",
      ...(this.options.deviceName ? { deviceName: this.options.deviceName } : {}),
      capabilities: ["discover", "chats", "link_delivery", "inline_delivery", "reply", "cancel"],
      defaultDeliveryStyle: "hybrid",
      meta: { engine: bot.engine, level: bot.level, ...(bot.model ? { model: bot.model } : {}) },
    }));
  }

  get turnLimitMs() { return this.options.config?.turnMinutes ? this.options.config.turnMinutes * 60_000 : undefined; }
  get deliveryLimitMs() { return this.options.config?.deliveryMinutes ? this.options.config.deliveryMinutes * 60_000 : undefined; }

  /** 이 봇에게 일을 시킬 수 있는지 본다. */
  protected ready(targetId: string): { bot: NativeBot; cli: Turn["cli"] } | { error: string } {
    const bot = this.store.bot(nativeBotIdOf(targetId));
    if (!bot) return { error: "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    if (!bot.enabled) return { error: "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요." };
    const cli = this.catalog.cli(bot.engine);
    if (!cli.path) return { error: cli.reason ?? `${NATIVE_BOT_ENGINE_LABELS[bot.engine]} CLI를 찾지 못했습니다.` };
    return { bot, cli: { ...cli, path: cli.path } };
  }

  async visible(targetId: string, attachments: readonly ChatAttachment[]): Promise<{ attachments: ChatAttachment[]; note: string }> {
    const guard = this.options.materials?.(nativeBotIdOf(targetId));
    return guard ? visibleAttachments(guard, attachments) : { attachments: [...attachments], note: "" };
  }

  /** 이 봇에게서 제외한 자료가 든 전달이면 그 까닭. */
  protected async withheld(botId: string, request: BotDeliveryRequest): Promise<string | null> {
    const guard = this.options.materials?.(botId);
    if (!guard) return null;
    try { return await deliveryIssue(guard, request); } catch (error) { return error instanceof RelayError ? error.message : "이 봇의 자료 접근 설정을 확인하지 못했습니다."; }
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
    const { bot, cli } = ready;
    const issue = await this.withheld(bot.id, request);
    if (issue) return { state: "failed", error: issue };
    const message = botDeliveryMessage(request.compiled, request.deliveryStyle, request.extraNote, { deliveryId: request.deliveryId, orca: false });
    const title = clip(`전달: ${(request.subject || request.blueprintTitle || "블루프린트").replace(/\s+/g, " ").trim()}`, MAX_CHAT_TITLE);
    const thread = chats.createThread({ adapterId: this.id, targetId: nativeTargetId(bot.id), targetName: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], title });
    const run = this.launch({
      bot, cli, kind: "delivery", threadId: thread.id, deliveryId: request.deliveryId, sessionId: null, title,
      text: `${DELIVERY_NOTE}\n\n${message}`, attachments: [], history: [],
      ...(this.deliveryLimitMs ? { limitMs: this.deliveryLimitMs } : {}),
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
    const { bot, cli } = ready;
    const ref = delivery.externalRef ?? {};
    const known = textOf(ref.threadId);
    let thread = known ? chats.thread(known) : null;
    if (thread?.state === "working") throw new RelayError("CONFLICT", "봇이 아직 일하는 중입니다. 답이 끝난 뒤에 보내 주세요.", 2, 409);
    const title = clip(thread?.title ?? `전달: ${delivery.subject || delivery.blueprintTitle}`, MAX_CHAT_TITLE);
    const history = thread
      ? chats.messages(thread.id).filter((item) => item.state === "done" && item.text.trim()).map((item) => ({ role: item.role, text: item.text }))
      : [];
    const sessionId = textOf(thread?.externalRef?.sessionId) ?? textOf(ref.sessionId);
    thread ??= chats.createThread({ adapterId: this.id, targetId: nativeTargetId(bot.id), targetName: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], title });
    const said = body.trim();
    const run = this.launch({
      bot, cli, kind: "delivery", threadId: thread.id, deliveryId: delivery.id, sessionId: sessionId && UUID.test(sessionId) ? sessionId : null, title,
      text: deliveryFollowUp(said, delivery.id),
      attachments: [], history, ...(this.deliveryLimitMs ? { limitMs: this.deliveryLimitMs } : {}), model: thread.model, effort: thread.effort,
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
    if (!run) return active ? this.lostDelivery(delivery) : null;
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

  /** 진행 중인 전달인데 이 PC에 실행 기록이 없다. */
  protected async lostDelivery(_delivery: BotDelivery): Promise<BotDeliveryReceipt | null> {
    return { state: "failed", error: "이 전달의 실행 기록을 찾을 수 없습니다. 봇이 지워졌을 수 있습니다." };
  }

  async openChat(delivery: BotDelivery): Promise<BotOpenChat> {
    const threadId = textOf(delivery.externalRef?.threadId);
    if (!threadId || !this.options.chats?.thread(threadId)) return { ok: false, error: "이 전달의 채팅을 찾을 수 없습니다. 지워졌을 수 있습니다." };
    return { ok: true, threadId };
  }

  /** 그 예약의 채팅. 지워졌거나 다른 봇의 채팅이면 null이다. */
  private scheduleThread(schedule: BotSchedule) {
    const thread = schedule.threadId ? this.options.chats?.thread(schedule.threadId) ?? null : null;
    return thread && thread.adapterId === this.id && thread.targetId === nativeTargetId(schedule.botId) ? thread : null;
  }

  /** 그 예약의 채팅에서 봇이 지금 답하는 중인가. */
  scheduleRunning(schedule: BotSchedule): boolean {
    return this.scheduleThread(schedule)?.state === "working";
  }

  scheduleView(schedule: BotSchedule): BotScheduleView {
    return { ...schedule, threadId: this.scheduleThread(schedule)?.id ?? null, running: this.scheduleRunning(schedule), ...this.scheduleWaits(schedule) };
  }

  protected scheduleWaits(schedule: BotSchedule): Pick<BotScheduleView, "waiting"> {
    return schedule.rule.kind === "event" && this.options.waiting ? { waiting: this.options.waiting(schedule) } : {};
  }

  /**
   * 예약한 말을 봇에게 보낸다. 예약마다 채팅 하나(「예약: 이름」)에 답이 쌓이고, 그 채팅을 지웠으면 새로 만든다.
   * 「이어 가기」를 켠 예약만 그 채팅의 세션을 잇는다. 아니면 날마다 맥락이 쌓이지 않게 매번 새 세션으로 시작한다.
   */
  runSchedule(schedule: BotSchedule, plannedAt: number | null = null, occasion?: ScheduleOccasion): Started | Promise<Started> {
    const chats = this.options.chats;
    if (!chats) return { error: "이 자리에서는 예약을 돌릴 수 없습니다." };
    // 이벤트 예약의 회차는 요청 번호가 곧 실행 번호다. 시작한 것을 적기 전에 서버가 꺼졌어도 다시 띄우지 않는다.
    const runId = occasion ? `run_${occasion.requestId.slice("sch_".length)}` : undefined, made = runId ? this.store.run(runId) : null;
    if (made?.threadId) return { threadId: made.threadId, runId: made.id };
    const said = occasion?.text ?? schedule.text;
    const ready = this.ready(nativeTargetId(schedule.botId));
    if ("error" in ready) return ready;
    const { bot, cli } = ready;
    const known = this.scheduleThread(schedule);
    if (known?.state === "working") return { error: "앞서 시작한 답이 아직 끝나지 않았습니다.", busy: true };
    const title = clip(known?.title ?? `예약: ${schedule.title}`, MAX_CHAT_TITLE);
    const thread = known ?? chats.createThread({ adapterId: this.id, targetId: nativeTargetId(bot.id), targetName: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], title });
    const before = schedule.keep ? textOf(thread.externalRef?.sessionId) : null;
    const history = schedule.keep
      ? chats.messages(thread.id).filter((item) => item.state === "done" && item.text.trim()).map((item) => ({ role: item.role, text: item.text }))
      : [];
    const run = this.launch({
      bot, cli, kind: "schedule", threadId: thread.id, sessionId: before && UUID.test(before) ? before : null, title,
      ...(runId ? { runId } : {}), text: `${SCHEDULE_NOTE}\n\n${said}`, attachments: [], history, model: thread.model, effort: thread.effort,
      ...(this.turnLimitMs ? { limitMs: this.turnLimitMs } : {}),
    });
    if (run.id === undefined || run.state === "failed") {
      if (!known) chats.deleteThread(thread.id);
      return { error: run.error ?? "봇을 시작하지 못했습니다." };
    }
    if (plannedAt !== null) { try { this.options.scheduled?.(run, schedule, plannedAt); } catch { /* 알림을 남기지 못해도 예약은 돈다 */ } }
    chats.beginTurn(thread.id, said, this.ref(run));
    return { threadId: thread.id, runId: run.id };
  }

  protected ref(run: BotRun): Record<string, unknown> {
    return { engine: this.store.bot(run.botId)?.engine ?? "claude", sessionId: run.sessionId, runId: run.id, ...(run.deliveryId ? { deliveryId: run.deliveryId } : {}) };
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
    const { cli } = turn;
    const bot = tuned(turn);
    let home: string;
    try { home = ensureHome(this.options.botsDirectory, bot); } catch (error) {
      return { state: "failed", error: `봇의 집 폴더를 만들지 못했습니다: ${(error as Error).message}` };
    }
    const inventory = turn.inventory ?? inventoryRun(this.inventoryEnvironment(), bot);
    const guide = turn.sessionId ? this.previous(turn.threadId, turn.sessionId) : undefined;
    const text = turn.control ? turn.text : turn.again ?? turn.text;
    return this.enqueueTurn({
      ...turn, bot, home, inventory, guide, ask: turn.kind === "chat", text, cli,
      fresh: this.withHistory(turn.history, text, bot.name),
      recent: turn.history.filter(h => h.role === "user").slice(-2).map(h => h.text).join("\n"),
    });
  }

  /** 저장소가 허용한 앞 대화는 새 세션에서만 쓴다. */
  async launchHosted(turn: HostedTurn): Promise<BotRun | { id?: undefined; state: "failed"; error: string }> {
    const { bot, home } = turn;
    const cli = this.catalog.cli(bot.engine);
    if (!cli.path) return { state: "failed", error: cli.reason ?? `${NATIVE_BOT_ENGINE_LABELS[bot.engine]} CLI를 찾지 못했습니다.` };
    const inventory = inventoryRun(this.inventoryEnvironment(turn.cwd), bot);
    const worded: CommandText = turn.kind !== "chat" && chatGoalCommand(turn.said)
      ? { text: turn.text, again: turn.text } : await this.worded(bot, turn.text, turn.said, home, inventory);
    const limitMs = turn.deliveryId ? this.deliveryLimitMs : this.turnLimitMs;
    return this.enqueueTurn({
      ...turn, cli: { ...cli, path: cli.path }, inventory, limitMs, control: worded.control, promptCommand: worded.promptCommand,
      text: worded.control ? worded.text : worded.again, fresh: withContext(turn.context, worded.again), recent: turn.context,
    });
  }

  private enqueueTurn(turn: Omit<Turn, "history" | "inventory"> & {
    home: string; cwd?: string; scope?: BotRunScope; guide?: GuideState; inventory: ReturnType<typeof inventoryRun>;
    fresh: string; recent: string; ask: boolean;
  }): BotRun | { id?: undefined; state: "failed"; error: string } {
    const { bot, home, inventory, cli, control } = turn;
    if (bot.effort === "persistent" && bot.engine !== "codex") return { state: "failed", error: "지속 모드는 지원하는 Codex 모델에서만 사용할 수 있습니다." };
    const hosted = !!turn.scope;
    const cwd = turn.cwd ?? home;
    const engine = BOT_ENGINES[bot.engine];
    const command = turn.kind === "chat" ? chatBuiltin(bot.engine, turn.said ?? "")?.name : null;
    const goal = command === "goal" ? chatGoalCommand(turn.said) ?? undefined : undefined;
    if (goal) {
      const error = chatGoalError(bot.engine, goal, !!turn.attachments.length);
      if (error) return { state: "failed", error };
      if (goal.action !== "set" && bot.engine === "antigravity")
        return { state: "failed", error: "Antigravity는 실행 중인 목표만 채팅에서 확인하고 중단할 수 있습니다." };
    }
    const mode = command === "plan" || command === "review" ? command : undefined;
    const promptCommand = turn.kind === "chat" ? turn.promptCommand : undefined;
    const identity = () => guideScope(bot, turn.scope, inventory.effective.digest, this.options.accountKey?.(bot.engine) ?? "");
    const scopeKey = identity();
    const prior = turn.sessionId && turn.guide?.scope === scopeKey ? turn.guide : undefined;
    if (control && !prior) return { state: "failed", error: "이어 갈 세션이 없습니다. 일반 메시지로 대화를 시작해 주세요." };
    const resume = !!prior;
    const sessionId = resume ? turn.sessionId! : randomUUID();
    const tries = [{ sessionId, resume, text: resume ? turn.text : turn.fresh }];
    if (resume && !control) tries.push({ sessionId: randomUUID(), resume: false, text: turn.fresh });
    // agy 정리는 원래 전송 방식과 관계없이 같은 대화 ID에 단독으로 실행한다.
    const agyCompact = bot.engine === "antigravity" && control && turn.text === "/compact";
    const acp = !agyCompact && !mode && !promptCommand && !goal && usesAcp(this.options.config, bot, turn.kind);
    const allowed = acp ? { permission: false, question: true } : nativeBotAsks(bot, turn.kind);
    const asks = { permission: (!hosted || turn.ask) && allowed.permission, question: turn.ask && allowed.question };
    return this.runner.enqueue({
      ...(turn.runId ? { id: turn.runId } : {}), bot, ...(turn.scope ? { scope: turn.scope } : {}),
      kind: turn.kind, threadId: turn.threadId, deliveryId: turn.deliveryId ?? null, sessionId, resume,
      // 일반 답변의 제한 시간을 상속하지 않는다. 명시한 장시간 작업 제한과 무응답 감시는 유지한다.
      limitMs: turn.kind === "chat" && hasGoal(turn.said) ? this.deliveryLimitMs ?? (goal ? 0 : undefined) : turn.limitMs,
      inventorySaid: turn.ask && !control ? turn.said : undefined,
      plan: (files) => {
        if (scopeKey !== identity()) throw new Error("대기 중 실행 계정이 바뀌었습니다. 다시 보내세요.");
        const render = prepareTurnGuide({
          dir: files.dir, root: this.options.botsDirectory, bot, home, scope: turn.scope, kind: turn.kind, ask: turn.ask, deliveryId: turn.deliveryId,
          inventory: inventory.effective, account: this.options.accountKey?.(bot.engine), scopeKey, prior, control, request: turn.said ?? turn.text, recent: turn.recent,
          objective: goal?.action === "set" ? goal.objective : undefined,
        });
        const commandFor = inventory.prepare(files.dir, control);
        const built = (transport?: "acp") => tries.map((item, index) => {
          const made = commandFor(engine.command, {
            bot, home, cwd, title: turn.title, text: render(item.text, item.resume, !item.resume && turn.fresh !== turn.text),
            sessionId: item.sessionId, resume: item.resume, attachments: turn.attachments, ask: asks.permission, question: asks.question,
            ...(mode ? { mode } : {}), ...(promptCommand ? { promptCommand } : {}), ...(goal ? { goal } : {}),
            ...(transport ? { transport } : {}),
            files: { text: files.textPath(index), settings: files.settingsPath(index), mcp: files.mcpPath },
          });
          return { ...made, args: [...(cli.prefix ?? []), ...made.args], text: made.stdin, sessionId: item.sessionId };
        });
        const attempts = built(acp ? "acp" : undefined);
        const warm = !hosted && !control && !mode && !goal && !inventory.effective.digest && bot.engine === "codex" && turn.kind === "chat"
          ? { warm: { files: [path.join(home, "AGENTS.md")], paths: [home, ...bot.projectPaths] } } : {};
        return { command: cli.path, cwd, live: engine.live && !agyCompact, attempts, ...(acp ? { acpFallback: built() } : {}), ...(attempts[0]!.env ? { env: attempts[0]!.env } : {}), ...(attempts[0]!.mcp ? { mcp: attempts[0]!.mcp } : {}), ...(engine.live ? { asks: runAsks(bot, asks) } : {}), ...warm };
      },
    });
  }

  /** 이 봇이 채팅에서 `/`로 쓸 수 있는 스킬·명령·MCP 서버. */
  async botCommands(bot: NativeBot, engine: NativeBotEngine = bot.engine): Promise<ChatCommandsResponse> {
    const to = botForEngine(bot, engine), view = await this.commands.view(to, this.catalog.cli(engine), this.homeOf(bot));
    // 원래 에이전트가 아니면 MCP 서버를 쓰지 않으므로 켤 수 있다고 보이지 않는다.
    return { ...view, items: inventoryRun(this.inventoryEnvironment(), to).commands(engine === bot.engine ? view.items : view.items.filter(item => !item.off)) };
  }

  /** 이 봇의 작업 폴더에서 `@`로 찾은 파일과 폴더. */
  async botFiles(bot: NativeBot, query: string): Promise<ChatFilesResponse> {
    return findBotFiles(bot.projectPaths.length ? bot.projectPaths : [this.homeOf(bot)], query);
  }

  /** 말에 든 `/스킬`을 그 에이전트가 알아듣는 글로 바꾼다. */
  private async worded(bot: NativeBot, composed: string, said: string | undefined, home?: string, inventory?: ReturnType<typeof inventoryRun>): Promise<CommandText> {
    const plain = { text: composed, again: composed };
    // 목록을 읽지 못해도 정리 요청을 일반 프롬프트로 보내거나 새 세션으로 재시도하지 않는다.
    if (said?.trim() === "/compact" && (bot.engine === "codex" || bot.engine === "claude" || bot.engine === "antigravity")) return { text: "/compact", again: composed, control: true };
    if (!said) return plain;
    const goal = bot.engine !== "grok" && chatGoalCommand(said);
    if (!goal && !chatCommandTokens(said).length) return plain;
    if (goal && (goal.action !== "set" || !chatCommandTokens(goal.objective).length)) return applyChatCommands(bot.engine, composed, said, []);
    try { return applyChatCommands(bot.engine, composed, said, (inventory ?? inventoryRun(this.inventoryEnvironment(), bot)).commands(await this.commands.list(bot, this.catalog.cli(bot.engine), home ?? this.homeOf(bot)))); } catch { return goal ? applyChatCommands(bot.engine, composed, said, []) : plain; }
  }

  async chatSend(request: BotChatSendRequest): Promise<BotChatReceipt> {
    const ready = this.ready(request.target.targetId);
    if ("error" in ready) return { state: "failed", error: ready.error };
    const inventory = inventoryRun(this.inventoryEnvironment(), tuned({ ...ready, model: request.model, effort: request.effort }));
    const { text, again, control, promptCommand } = await this.worded(ready.bot, request.text, request.said, undefined, inventory);
    const known = textOf(request.externalRef?.sessionId);
    // 전달로 시작한 채팅에서 이어 말하면 그 전달의 일이다. 끝나면 전달의 상태도 따라온다.
    const deliveryId = textOf(request.externalRef?.deliveryId);
    const limitMs = deliveryId ? this.deliveryLimitMs : this.turnLimitMs;
    const run = this.launch({
      ...ready, kind: "chat", threadId: request.threadId, deliveryId, sessionId: known && UUID.test(known) ? known : null, title: request.title,
      text, again, control, promptCommand, inventory, said: request.said, attachments: request.attachments ?? [], history: request.history, model: request.model, effort: request.effort, ...(limitMs ? { limitMs } : {}),
    });
    if (run.id === undefined || run.state === "failed") return { state: "failed", error: run.error ?? "봇을 시작하지 못했습니다." };
    return { state: "working", externalRef: this.ref(run) };
  }

  async chatSync(request: BotChatSyncRequest): Promise<BotChatUpdate | null> {
    const runId = typeof request.externalRef?.runId === "string" ? request.externalRef.runId : null;
    this.runner.poke();
    // 방금 끝나 바뀐 파일을 세는 중이다. 다 세면 끝났다고 알린다. 그 끝을 기다리는 쪽(settle)이 아니면 붙잡지 않고, 아직 답하는 중이라고 한다.
    const counting = runId ? this.runner.counted(runId) : undefined;
    if (request.settle) await counting;
    const run = runId ? this.store.run(runId) : null;
    // 봇을 지우면 실행 기록도 함께 지워진다. 다시 보내면 「봇을 찾을 수 없습니다」로 알린다.
    if (!run) return { state: "failed", text: "", activity: EMPTY, error: "이 답의 실행 기록을 찾을 수 없습니다. 다시 보내 주세요." };
    const activity = run.activity ?? EMPTY;
    if (run.state === "queued") {
      const waiting = this.runner.waitingFor(run);
      return { state: "working", text: "", activity: { ...activity, queued: true, ...(waiting ? { waiting } : {}) } };
    }
    if (run.state === "running") return { state: "working", text: "", activity: this.runner.canSay(run) ? { ...activity, open: true } : activity };
    if (counting && !request.settle) return { state: "working", text: "", activity };
    const externalRef = this.ref(run);
    if (run.state === "done") return { state: "done", text: run.reply ?? "", activity, externalRef };
    return { state: "failed", text: "", activity, externalRef, error: run.error ?? (run.state === "stopped" ? "답을 멈췄습니다." : "봇이 답을 끝내지 못했습니다.") };
  }

  /** 도는 중인 차례. 없으면 null이다. */
  private liveRun(request: BotChatSyncRequest): BotRun | null {
    const run = typeof request.externalRef?.runId === "string" ? this.store.run(request.externalRef.runId) : null;
    return run && this.store.isLive(run) ? run : null;
  }

  async chatSay(request: BotChatSayRequest): Promise<{ ok: boolean; error?: string }> {
    return this.sayTo(this.liveRun(request), request);
  }

  /** 도는 차례에 말을 더한다. 그 차례가 쓰는 에이전트와 권한을 따른다. */
  async sayTo(run: BotRun | null, request: Pick<BotChatSayRequest, "text" | "said" | "attachments">): Promise<{ ok: boolean; error?: string }> {
    const bot = run ? this.runner.settings(run) : null;
    if (!run || !bot) return { ok: false, error: "답이 방금 끝났습니다. 다시 보내 주세요." };
    const goal = bot.engine !== "grok" ? chatGoalCommand(request.said) : null;
    if (goal) {
      const error = chatGoalError(bot.engine, goal, !!request.attachments.length);
      if (error) return { ok: false, error };
      if (goal.action === "pause" && bot.engine === "codex" && this.runner.pauseGoal(run.id)) return { ok: true };
      if (goal.action === "clear" && (run.activity?.goal?.status === "active" || run.activity?.goal?.status === "starting"))
        return { ok: await this.runner.stopChat(run.id) };
    }
    if (bot.engine === "antigravity" && request.said?.trim() === "/compact") return { ok: false, error: "답이 끝난 뒤 컨텍스트를 정리해 주세요." };
    if (chatBuiltin(bot.engine, request.said ?? "")) return { ok: false, error: "답이 끝난 뒤 명령을 보내 주세요." };
    if (!BOT_ENGINES[bot.engine].live) return { ok: false, error: "이 봇은 답하는 중에 말을 더할 수 없습니다. 답이 끝난 뒤에 보내 주세요." };
    // 첨부를 읽을 권한은 차례를 시작할 때 정한다. 도는 차례에는 새 경로를 열어 줄 수 없다.
    if (bot.level !== "full" && request.attachments.some((item) => item.path || item.kind === "chat")) return { ok: false, error: "답하는 중에는 파일·그림·폴더·채팅을 붙일 수 없습니다. 답이 끝난 뒤에 보내 주세요." };
    const { again } = await this.worded(bot, request.text, request.said, run.bot ? this.store.bot(run.botId) ? botHome(this.options.botsDirectory, run.botId) : undefined : undefined);
    const images = request.attachments.flatMap((item) => (item.kind === "image" && item.path ? [item.path] : []));
    return this.runner.say(run.id, again, images, request.said) ? { ok: true } : { ok: false, error: "답이 방금 끝났습니다. 다시 보내 주세요." };
  }

  async chatAnswer(request: BotChatSyncRequest, input: ChatAnswerInput): Promise<{ ok: boolean; error?: string }> {
    return this.answerTo(this.liveRun(request), input);
  }

  /**
   * 도는 차례의 물음(허락이나 질문)에 답한다. 지킴이가 물음을 맡는 실행이면 답이 CLI에 닿은 것을 확인한 뒤에 됐다고 한다.
   * uncertain이면 답은 적었지만 닿았는지 확인하지 못한 것이다. 「늘 허락」한 규칙은 닿은 것이 확인된 뒤에만 봇 설정에 더한다.
   */
  async answerTo(run: BotRun | null, input: ChatAnswerInput): Promise<{ ok: boolean; error?: string; uncertain?: boolean }> {
    const receipt = run ? this.runner.answer(run.id, input) : null;
    if (!run || !receipt) return { ok: false, error: "이미 끝났거나 답한 물음입니다." };
    if ("error" in receipt) return { ok: false, error: receipt.error };
    if (receipt.confirm) {
      const until = Date.now() + (this.options.confirmMs ?? CONFIRM_MS);
      let closed = this.runner.closedAsk(run.id, input.ask);
      while (!closed && Date.now() < until) { await new Promise((resolve) => setTimeout(resolve, 25)); closed = this.runner.closedAsk(run.id, input.ask); }
      if (!closed) return { ok: false, uncertain: true, error: "답을 전했지만 에이전트가 받았는지 확인하지 못했습니다. 잠시 뒤 채팅을 확인해 주세요." };
      if (closed.outcome !== "answered" && closed.outcome !== "cancelled") return { ok: false, error: CLOSED_TEXT[closed.outcome] };
    }
    const { ask } = receipt;
    if (input.kind !== "question" && input.answer === "always" && ask.rule) {
      const bot = this.store.bot(run.botId);
      // 다른 에이전트로 부른 차례에서 「항상 허락」한 것은 봇의 규칙에 더하지 않는다. 그 차례가 끝날 때까지만 통한다.
      if (bot?.level === "work" && bot.engine === (run.bot ?? bot).engine && !bot.allowedTools.includes(ask.rule) && bot.allowedTools.length < MAX_NATIVE_BOT_TOOLS) this.store.update(bot.id, { allowedTools: [...bot.allowedTools, ask.rule] });
    }
    return { ok: true };
  }

  async chatStop(request: BotChatSyncRequest): Promise<{ stopped: boolean }> {
    const runId = typeof request.externalRef?.runId === "string" ? request.externalRef.runId : null;
    return { stopped: runId ? await this.runner.stopChat(runId) : false };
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
