import { isDeepStrictEqual } from "node:util";
import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, CHAT_ROUTING_VERSION, HANDOFF_POLICY_VERSION, NATIVE_BOT_ENGINE_LABELS, RelayError, botRequired, chatAskKind, chatPreviewOf, chatRequestText, parseChatSend, chatTitleOf, previewExpired, requestReused, reviewRequired, staleRoute, steerActivity,
  targetUnsupported, turnBusy,
  type BotEngineBinding, type BuiltContext, type ChatAnswerInput, type ChatAttachment, type ChatDetailResponse, type ChatListResponse, type ChatOpening, type ChatPinInput, type ChatPreviewInput, type ChatPreviewResponse,
  type ChatReceipt, type ChatResolveInput, type ChatRunRef, type ChatSendInput, type ChatStartInput, type ChatSteerInput, type ChatTargetsResponse, type ChatTurnInput, type HandoffScope, type NativeBotEffort, type NativeBotEngine,
} from "@relay/core";
import type { AuthContext } from "../common/decorators.js";
import { PcBroker } from "../pcs/pc-broker.service.js";
import { DB, schema, type Db } from "../db/database.js";
import type { ContextPolicy } from "../db/chat-schema.js";
import {
  NATIVE_ADAPTER, bindingsOf, botDevice, botOf, botTargetsOf, bump, currentSession, deleteThreads, digestOf, dispatchOf, finishTurn, handoffsOf, liveTurn, lockThread, messageView, messagesById, messagesOf, nativeBotId, newId, notFound, oneMessage, oneThread,
  pendingOf, placedIn, readContext, reserveTurn, revisionOf, spaceBrief, spaceOf, stoppedThreads, switchable, threadView, waitingMessages, workScopeOf, type BotRow, type MessageRow, type SpaceRow, type ThreadRow, type TurnRow,
} from "./chat.repository.js";
import { ChatSignals } from "./chat.signals.js";

const { botRuns, chatAgentSessions, chatDispatch, chatHandoffs, chatMessages, chatSteers, chatThreads, chatTurns } = schema;

/** 확인한 인계 자료를 이 시간 안에 보내야 한다. */
export const PREVIEW_MS = 5 * 60_000;
const PREVIEWS = 2_000;
/** 멈추기·허락·말 더하기가 PC의 답을 기다리는 시간과, PC가 끊겼다고 보는 시간. */
const CONTROL_MS = 10_000;
const LOST_MS = 45_000;
const ONLY_MANUAL = "예약·전달로 열린 채팅과 다른 앱의 봇은 에이전트를 바꿀 수 없습니다.";
const ONLY_SPACE = "스페이스에 있는 채팅에서만 봇을 바꿀 수 있습니다. 채팅을 스페이스로 옮긴 뒤 다시 골라 주세요.";
const UNPLACED = "이 스페이스에 배치하지 않은 봇입니다. 스페이스에 봇을 배치하거나 다른 봇을 골라 주세요.";
const LOST = "PC와 연결이 끊겨 답이 어떻게 끝났는지 알 수 없습니다. 파일이 바뀌었을 수 있으니 확인한 뒤 다시 보내세요.";
const unsure = (turnId: string) => new RelayError("TURN_UNCERTAIN", "앞의 답이 어떻게 끝났는지 알 수 없습니다. 채팅에서 실행 여부를 확인한 뒤 보내 주세요.", 4, 409, { turnId, retryable: false });

/** 어느 에이전트에게 어떤 세션으로 무엇을 넘길지 정한 결과. 미리보기와 접수가 같은 계산을 한다. */
type Route = {
  deviceId: string;
  engine: NativeBotEngine; source: NativeBotEngine | null; binding: BotEngineBinding;
  /** 말을 받을 봇. changing이면 채팅의 지금 봇과 다른 봇이다(늘 새 세션으로 시작한다). */
  bot: BotRow; changing: boolean; space: SpaceRow | null; workScope: string;
  built: BuiltContext; session: { key: string; resume: boolean }; epoch: number; startId: string | null; policy: ContextPolicy;
  /** 보내기 전에 넘길 내용을 확인해야 하는지, 그 가운데 사람의 동의가 필요한지. */
  review: boolean; consent: boolean; notes: string[]; digest: string;
  inputs: MessageRow[]; messageId: string;
};
type Spoken = ChatSendInput & { requestId: string; hash: string };

/**
 * 채팅의 원본을 맡는다. 말과 차례를 접수해 실행할 PC에 맡기고, 그 PC가 알린 결과(ExecutionService)를 화면에 보인다.
 * 에이전트 CLI는 부르지 않는다. 접수는 「이 버전에서 보낸다」(route_version)와 요청 번호로 한 번만 된다.
 */
@Injectable()
export class ChatService {
  private readonly previews = new Map<string, { digest: string; expiresAt: number }>();
  constructor(@Inject(DB) private readonly db: Db, private readonly signals: ChatSignals, private readonly pcs: PcBroker) {}

  /** PC 간 전달은 실행 PC가 채팅 공유를 켜고 연결 중일 때만 허용한다. */
  checkPeer(source: string | null, target: string) {
    if (source && source !== target && !this.pcs.shares(target, "chat"))
      throw targetUnsupported("실행 PC가 연결되지 않았거나 채팅 공유가 꺼져 있습니다. 해당 PC에서 Relay를 확인해 주세요.");
  }

  revision(userId: string) { return revisionOf(this.db, userId); }

  /** 이 PC의 봇과 나눈 채팅이 여기에 저장돼 있는지. PC가 꺼져 있을 때 기록을 보일 수 있는지 가린다. */
  async keeps(userId: string, deviceId: string): Promise<boolean> {
    const [row] = await this.db.select({ id: chatThreads.id }).from(chatThreads).where(and(eq(chatThreads.userId, userId), eq(chatThreads.executionDeviceId, deviceId))).limit(1);
    return Boolean(row);
  }

  async list(userId: string, deviceId: string | null): Promise<ChatListResponse> {
    const revision = await this.revision(userId);
    // 대화방의 봇이 도는 숨은 채팅은 Messenger가 보인다.
    const rows = await this.db.select().from(chatThreads).where(and(eq(chatThreads.userId, userId), isNull(chatThreads.roomId), ...(deviceId ? [eq(chatThreads.executionDeviceId, deviceId)] : []))).orderBy(desc(chatThreads.lastMessageAt), desc(chatThreads.id));
    const turns = await this.db.select({ turn: chatTurns, runId: chatDispatch.runId, asking: sql<boolean>`COALESCE(jsonb_array_length(${chatMessages.activity}->'asks'), 0) > 0` }).from(chatTurns)
      .innerJoin(chatDispatch, and(eq(chatDispatch.userId, chatTurns.userId), eq(chatDispatch.threadId, chatTurns.threadId), eq(chatDispatch.turnId, chatTurns.id)))
      .innerJoin(chatMessages, and(eq(chatMessages.userId, chatTurns.userId), eq(chatMessages.threadId, chatTurns.threadId), eq(chatMessages.id, chatTurns.replyId)))
      .where(and(eq(chatTurns.userId, userId), inArray(chatTurns.state, ["preparing", "queued", "starting", "accepted", "uncertain"])));
    const live = new Map(turns.map((item) => [item.turn.threadId, item])), stopped = await stoppedThreads(this.db, userId);
    return { schemaVersion: 1, revision, memoPrompt: true, items: rows.map((row) => {
      const item = live.get(row.id);
      return threadView(row, item ? { pending: pendingOf(item.turn, item.runId), asking: item.asking && row.state === "working" } : { stopped: stopped.has(row.id) });
    }) };
  }

  async detail(userId: string, id: string): Promise<ChatDetailResponse> {
    return this.db.transaction(async (tx) => {
      const revision = await revisionOf(tx, userId);
      const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id })).limit(1);
      if (!thread) throw notFound();
      const messages = await messagesOf(tx, userId, id);
      const devices = new Map((await tx.select({ turn: chatDispatch.turnId, device: chatDispatch.deviceId }).from(chatDispatch)
        .where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, id)))).map(row => [row.turn, row.device]));
      const handoffs = await handoffsOf(tx, userId, id);
      const turn = await liveTurn(tx, userId, id);
      const dispatch = turn && await dispatchOf(tx, userId, id, turn.id);
      const asking = thread.state === "working" && messages.some((row) => row.state === "working" && row.activity?.asks?.length);
      const stopped = (await stoppedThreads(tx, userId, id)).has(id);
      return { schemaVersion: 1 as const, revision, thread: threadView(thread, { pending: turn && dispatch ? pendingOf(turn, dispatch.runId) : null, asking, stopped }), messages: messages.map((row) => ({ ...messageView(row, row.turnId ? handoffs.get(row.turnId) : undefined), ...(row.role === "assistant" && row.turnId && devices.has(row.turnId) ? { deviceId: devices.get(row.turnId)! } : {}) })) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** 새 채팅을 만들고 첫 말을 접수한다. 같은 채팅 ID와 요청 번호로 다시 부르면 만들어 둔 채팅을 돌려준다. */
  async start(auth: AuthContext, input: ChatStartInput, opening: ChatOpening): Promise<ChatDetailResponse> {
    const { userId } = auth;
    const id = opening.id ?? newId("cht"), requestId = opening.requestId ?? newId("req");
    const hash = digestOf("start", input.target, input.text, input.attachments, input.engine ?? null, input.model ?? null, input.effort ?? null, ...(input.spaceId ? [input.spaceId] : []));
    const native = input.target.adapterId === NATIVE_ADAPTER;
    const deviceId = await this.db.transaction(async (tx) => {
      await this.checkChats(tx, userId, input.attachments, null);
      const botId = native ? nativeBotId(input.target.targetId) : null;
      const bot = botId ? await botOf(tx, userId, botId) : null;
      if (native && !bot) throw new RelayError("NOT_FOUND", "채팅할 봇을 찾을 수 없습니다. 봇 목록을 새로 고쳐 주세요.", 3, 404);
      if (!native && !opening.bot) throw new RelayError("INVALID_ARGUMENT", "bot: 다른 앱의 봇은 그 봇이 있는 PC에서 채팅을 시작해야 합니다.");
      if (!native && input.engine) throw targetUnsupported(ONLY_MANUAL);
      const space = input.spaceId ? await spaceOf(tx, userId, input.spaceId) : null;
      if (input.spaceId && !space) throw notFound("스페이스");
      if (space && !native) throw targetUnsupported("스페이스에는 Relay 봇만 배치할 수 있습니다.");
      if (space && !(await placedIn(tx, userId, space.id)).includes(botId!)) throw targetUnsupported(UNPLACED);
      const device = botId ? await botDevice(tx, userId, botId, space?.executionDeviceId ?? auth.deviceId) : auth.deviceId;
      if (!device) throw targetUnsupported("봇이 있는 PC에서 채팅을 시작해 주세요.");
      if (space?.workDir && device !== space.executionDeviceId) throw targetUnsupported("다른 PC의 작업 폴더를 사용할 수 없습니다.");
      const engine = (native ? (input.engine ?? bot!.engine) : null) as NativeBotEngine | null;
      const at = new Date();
      const created = await tx.insert(chatThreads).values({
        userId, id, adapterId: input.target.adapterId, targetId: input.target.targetId, targetName: bot?.name ?? opening.bot!.name, botId, executionDeviceId: device,
        agent: engine ? NATIVE_BOT_ENGINE_LABELS[engine] : opening.bot!.agent,
        activeEngine: native && input.engine && input.engine !== bot!.engine ? input.engine : null,
        origin: native ? "manual" : "external", title: chatTitleOf(input),
        model: input.model ?? null, effort: input.effort ?? null, spaceId: space?.id ?? null, createdAt: at, updatedAt: at, lastMessageAt: at,
      }).onConflictDoNothing().returning({ id: chatThreads.id });
      const thread = await lockThread(tx, userId, id);
      if (!created.length) { if (!(await this.replayed(tx, userId, id, requestId, hash))) throw requestReused(); return null; }
      this.checkPeer(auth.deviceId, device);
      await this.say(tx, thread, { ...input, requestId, hash });
      await bump(tx, userId);
      return device;
    });
    if (deviceId) this.wake(userId, deviceId, id);
    return this.detail(userId, id);
  }

  /** 이어 말한다. 답하는 중이면 그 차례에 말을 더하고, 아니면 지금 에이전트에게 새 차례로 보낸다. */
  async send(userId: string, id: string, input: ChatSendInput, requestId = newId("req"), source: string | null = null): Promise<ChatDetailResponse> {
    const hash = digestOf("send", input.text, input.attachments);
    const result = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      if (await this.replayed(tx, userId, id, requestId, hash)) return null;
      const [said] = await tx.select().from(chatSteers).where(and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, id), eq(chatSteers.requestId, requestId))).limit(1);
      if (said) return { steer: { turnId: said.turnId, runId: said.runId } };
      const turn = await liveTurn(tx, userId, id);
      if (turn?.state === "uncertain") throw unsure(turn.id);
      if (turn) return { steer: { turnId: turn.id, runId: (await dispatchOf(tx, userId, id, turn.id))!.runId } };
      // 스페이스의 채팅은 질문마다 봇을 정해 보낸다(/turns). 봇을 모르는 옛 화면의 새 말은 받지 않는다.
      if (thread.spaceId) throw botRequired();
      this.checkPeer(source, thread.executionDeviceId);
      await this.checkChats(tx, userId, input.attachments, id);
      await this.say(tx, thread, { ...input, requestId, hash });
      await bump(tx, userId);
      return { device: thread.executionDeviceId };
    });
    if (result?.steer) return this.steer(userId, id, { ...input, intent: "steer", ...result.steer, requestId });
    if (result?.device) this.wake(userId, result.device, id);
    return this.detail(userId, id);
  }

  /** 도는 차례에 말을 더한다. PC가 봇에게 적어 넣은 것을 확인한 뒤에만 채팅에 남는다. */
  async steer(userId: string, id: string, input: ChatSteerInput): Promise<ChatDetailResponse> {
    if (input.intent === "queue") return this.enqueue(userId, id, input);
    await this.control(userId, id, { requestId: input.requestId, kind: "steer", turnId: input.turnId, runId: input.runId, payload: { text: input.text, attachments: input.attachments, memoLinks: input.memoLinks } });
    return this.detail(userId, id);
  }

  /** 대기 중인 말도 채팅에 바로 남긴다. 같은 요청을 다시 받아도 한 번만 보내도록 메시지 ID를 고정한다. */
  private async enqueue(userId: string, id: string, input: ChatSteerInput) {
    await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const messageId = "msg_" + digestOf("queue", input.requestId).slice(0, 32);
      const [known] = await messagesById(tx, userId, id, [messageId]);
      if (known) {
        if (known.body !== input.text || !isDeepStrictEqual(known.attachments, input.attachments)) throw requestReused();
        return;
      }
      const turn = await liveTurn(tx, userId, id);
      if (!turn || turn.id !== input.turnId || (await dispatchOf(tx, userId, id, turn.id))?.runId !== input.runId)
        throw new RelayError("STALE_RUN", "앞선 작업이 끝났습니다. 다시 보내세요.", 4, 409);
      if (turn.state === "uncertain") throw unsure(turn.id);
      await this.checkChats(tx, userId, input.attachments, id);
      const waiting = await tx.select().from(chatMessages).where(waitingMessages(turn));
      // 이어서 보낼 한 차례 전체에 글자 수와 첨부 한도를 적용한다.
      if (waiting.length) parseChatSend({ text: [textOf(waiting), input.text].filter(Boolean).join("\n\n"), attachments: [...waiting.flatMap((row) => row.attachments), ...input.attachments] });
      const at = new Date();
      await tx.insert(chatMessages).values({ userId, threadId: id, id: messageId, turnId: turn.id, seq: thread.nextSeq, role: "user", state: "working", delivered: false,
        body: input.text, attachments: input.attachments, activity: input.memoLinks ? { tools: 0, notes: [], errors: [], memoLinks: true } : null, createdAt: at, updatedAt: at });
      await tx.update(chatThreads).set({ nextSeq: thread.nextSeq + 1, messageCount: thread.messageCount + 1, updatedAt: at, lastMessageAt: at, preview: chatPreviewOf(input.text, input.attachments) }).where(oneThread(thread));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /** 앞선 답을 확정하는 트랜잭션 안에서 대기한 말을 순서대로 모아 같은 봇에게 한 차례로 넘긴다. */
  async sendWaiting(tx: Db, thread: ThreadRow, turn: TurnRow) {
    const inputs = await tx.select().from(chatMessages).where(waitingMessages(turn)).orderBy(chatMessages.seq);
    if (!inputs.length) return;
    const text = textOf(inputs), attachments = inputs.flatMap((row) => row.attachments);
    try {
      await this.checkChats(tx, thread.userId, attachments, thread.id);
      const memoLinks = inputs.every((row) => row.activity?.memoLinks) ? true : undefined;
      const next = await this.say(tx, thread, { requestId: newId("req"), hash: digestOf("send", text, attachments), text, attachments, memoLinks }, { inputs });
      await tx.update(chatMessages).set({ turnId: next.turnId, state: "done", activity: null, updatedAt: new Date() }).where(waitingMessages(turn));
    } catch (error) {
      // 계정 변경 등으로 다시 확인해야 하면, 앞선 답을 보존하고 전송하지 않은 이유를 표시한다.
      if (!(error instanceof RelayError)) throw error;
      await tx.update(chatMessages).set({ state: "failed", error: error.message, updatedAt: new Date() }).where(waitingMessages(turn));
    }
  }

  /**
   * 봇의 물음(허락이나 질문)에 답한다. 답마다 요청 번호를 새로 지어 PC에 한 번만 맡긴다.
   * 허락의 답은 옛 꼴대로 싣고, 질문의 답은 input에 통째로 싣는다: 풀어 실으면 그 안의 kind가 PC에 전할 일의 종류(answer)를 덮는다.
   */
  async answer(userId: string, id: string, input: ChatAnswerInput, ref: ChatRunRef): Promise<ChatDetailResponse> {
    const turn = await this.running(userId, id, ref);
    if (!turn) throw new RelayError("CONFLICT", "이미 끝났거나 답한 물음입니다.", 2, 409);
    // 옛 화면은 질문도 허락 단추로 그린다. 화면이 본 물음과 종류가 다른 답은 PC에 보내지 않는다(PC의 지킴이도 같은 것을 다시 막는다).
    const [reply] = await this.db.select({ activity: chatMessages.activity }).from(chatMessages).where(oneMessage({ userId, threadId: id }, turn.replyId)).limit(1);
    const ask = reply?.activity?.asks?.find((item) => item.id === input.ask);
    if (ask && chatAskKind(ask) !== (input.kind === "question" ? "question" : "approval")) throw new RelayError("CONFLICT", "이 물음에는 그 꼴로 답할 수 없습니다. 화면을 새로 고친 뒤 다시 답해 주세요.", 2, 409);
    const payload = input.kind === "question" ? { input } : { ask: input.ask, answer: input.answer };
    await this.control(userId, id, { requestId: newId("ans"), kind: "answer", turnId: turn.turnId, runId: turn.runId, payload });
    return this.detail(userId, id);
  }

  /** 지금 도는 차례. ref가 가리키는 차례가 아니면 null이다(지난 차례에 대한 멈추기·허락이 다음 차례로 넘어가지 않는다). */
  private async running(userId: string, id: string, ref: ChatRunRef): Promise<{ turnId: string; runId: string; replyId: string } | null> {
    const [thread] = await this.db.select({ id: chatThreads.id }).from(chatThreads).where(oneThread({ userId, id })).limit(1);
    if (!thread) throw notFound();
    const turn = await liveTurn(this.db, userId, id);
    const dispatch = turn && await dispatchOf(this.db, userId, id, turn.id);
    if (!turn || !dispatch || turn.state === "uncertain") return null;
    if ((ref.turnId && ref.turnId !== turn.id) || (ref.runId && ref.runId !== dispatch.runId)) return null;
    return { turnId: turn.id, runId: dispatch.runId, replyId: turn.replyId };
  }

  /** PC에 할 일을 하나 맡기고 그 PC가 했다고 알릴 때까지 기다린다. 같은 요청 번호로 다시 부르면 앞의 결과를 기다린다. */
  private async control(userId: string, id: string, input: { requestId: string; kind: "steer" | "answer" | "recheck"; turnId: string; runId: string; payload: Record<string, unknown> }): Promise<void> {
    const hash = digestOf(input.kind, input.turnId, input.runId, input.payload);
    const own = and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, id), eq(chatSteers.requestId, input.requestId));
    const device = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const [known] = await tx.select().from(chatSteers).where(own).limit(1);
      if (known) { if (known.requestHash !== hash) throw requestReused(); return thread.executionDeviceId; }
      const turn = await liveTurn(tx, userId, id);
      const dispatch = turn && await dispatchOf(tx, userId, id, turn.id);
      if (!turn || !dispatch || turn.id !== input.turnId || dispatch.runId !== input.runId) throw new RelayError("STALE_RUN", "그 답은 이미 끝났습니다. 새로 읽은 뒤 다시 보내세요.", 4, 409, { retryable: true });
      if (input.kind === "steer" && turn.state !== "accepted") throw new RelayError("CONFLICT", "봇이 아직 답을 시작하지 않았습니다. 잠시 뒤에 보내 주세요.", 2, 409, { retryable: true });
      // PC가 수신 확인을 보내기 전에 진행 글이 더 올 수 있다. 접수한 시점의 위치를 보관한다.
      if (input.kind === "steer") {
        await this.checkChats(tx, userId, input.payload.attachments as ChatAttachment[], id);
        const [reply] = await tx.select({ activity: chatMessages.activity }).from(chatMessages).where(oneMessage(turn, turn.replyId));
        input.payload = { ...input.payload, activity: steerActivity(turn.replyId, reply?.activity ?? null) };
      }
      await tx.insert(chatSteers).values({ userId, threadId: id, requestId: input.requestId, requestHash: hash, kind: input.kind, turnId: turn.id, runId: dispatch.runId, deviceId: dispatch.deviceId, payload: input.payload, state: "pending" });
      return dispatch.deviceId;
    });
    this.signals.notify(ChatSignals.device(userId, device));
    const settled = await this.signals.until(ChatSignals.thread(userId, id), CONTROL_MS, async () => {
      const [row] = await this.db.select({ state: chatSteers.state, error: chatSteers.error }).from(chatSteers).where(own).limit(1);
      return !row ? { state: "failed", error: null } : row.state === "pending" || row.state === "sent" ? null : row;
    });
    if (!settled) {
      // PC가 아직 집어 가지 않았으면 거둔다. 거둔 일의 내용(더한 말, 질문의 답)은 남기지 않는다.
      // 집어 갔다면 했는지 알 수 없으니 그대로 두고, PC가 알리면 그때 남는다. 다시 보내지 않는다.
      const dropped = await this.db.update(chatSteers).set({ state: "failed", error: "PC가 답하지 않았습니다.", payload: {}, updatedAt: new Date() }).where(and(own, eq(chatSteers.state, "pending"))).returning({ id: chatSteers.requestId });
      throw dropped.length ? new RelayError("PC_OFFLINE", "이 봇이 있는 PC가 응답하지 않아 전하지 못했습니다.", 5, 503, { retryable: true })
        : new RelayError("CONTROL_UNCERTAIN", "PC에 전했지만 처리했는지 확인하지 못했습니다. 잠시 뒤 채팅을 새로 확인해 주세요.", 5, 504, { retryable: false });
    }
    if (settled.state === "failed") throw new RelayError("CONFLICT", settled.error ?? "이미 끝났거나 답한 물음입니다.", 2, 409);
    if (settled.state === "uncertain") throw new RelayError("CONTROL_UNCERTAIN", settled.error ?? "처리했는지 확인하지 못했습니다.", 5, 504, { retryable: false });
  }

  /**
   * 답을 멈춘다. 아직 PC가 집어 가지 않은 차례는 여기서 바로 끝내고, 도는 차례는 PC에 알려 끝나기를 기다린다.
   * PC가 끊겨 있으면 실제로 멈췄는지 알 수 없으므로 「확인 필요」로 남긴다.
   */
  async stop(userId: string, id: string, ref: ChatRunRef): Promise<ChatDetailResponse> {
    const current = await this.running(userId, id, ref);
    if (!current) return this.detail(userId, id);
    const device = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const [dispatch] = await tx.select().from(chatDispatch).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, id), eq(chatDispatch.turnId, current.turnId))).for("update").limit(1);
      const turn = await liveTurn(tx, userId, id);
      if (!dispatch || turn?.id !== current.turnId) return null;
      if (dispatch.state === "ready") {
        await finishTurn(tx, thread, turn, { state: "stopped", error: CHAT_HALTED_TEXT });
        await tx.update(botRuns).set({ state: "stopped", endedAt: new Date(), error: CHAT_HALTED_TEXT }).where(and(eq(botRuns.userId, userId), eq(botRuns.id, dispatch.runId)));
        await bump(tx, userId);
        return null;
      }
      await tx.insert(chatSteers).values({ userId, threadId: id, requestId: `stop_${dispatch.runId}`, requestHash: digestOf("stop", dispatch.runId), kind: "stop", turnId: turn.id, runId: dispatch.runId, deviceId: dispatch.deviceId, payload: {}, state: "pending" })
        .onConflictDoUpdate({ target: [chatSteers.userId, chatSteers.threadId, chatSteers.requestId], set: { state: "pending", updatedAt: new Date() } });
      return dispatch.deviceId;
    });
    if (device) {
      this.signals.notify(ChatSignals.device(userId, device));
      const ended = await this.signals.until(ChatSignals.thread(userId, id), CONTROL_MS, async () => { const turn = await liveTurn(this.db, userId, id); return turn?.id === current.turnId && turn.state !== "uncertain" ? null : true; });
      if (!ended) await this.lose(userId, id, current.turnId);
    }
    return this.detail(userId, id);
  }

  /** PC가 오래 조용하면 그 차례의 끝을 알 수 없다고 적는다. 살아 있으면 그대로 둔다(곧 끝난다). */
  private async lose(userId: string, id: string, turnId: string) {
    await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const turn = await liveTurn(tx, userId, id);
      const dispatch = turn && await dispatchOf(tx, userId, id, turn.id);
      if (!turn || !dispatch || turn.id !== turnId || turn.state === "uncertain") return;
      if (Date.now() - (dispatch.heartbeatAt ?? dispatch.createdAt).getTime() < LOST_MS) return;
      await finishTurn(tx, thread, turn, dispatch.state === "started" ? { state: "uncertain", error: LOST } : { state: "stopped", error: CHAT_GAVE_UP_TEXT });
      await bump(tx, userId);
    });
  }

  /** 실패한 마지막 답을 다시 받는다. 원래 말을 가리키는 새 차례이며, 실패한 답은 그대로 남는다. */
  async retry(userId: string, id: string, source: string | null = null): Promise<ChatDetailResponse> {
    const device = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const busy = await liveTurn(tx, userId, id);
      if (busy) throw busy.state === "uncertain" ? unsure(busy.id) : turnBusy(busy.id);
      const [last] = await tx.select().from(chatMessages).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, id), eq(chatMessages.role, "assistant"))).orderBy(desc(chatMessages.seq)).limit(1);
      const failed = last?.state === "failed" && last.turnId ? await this.turnOf(tx, userId, id, last.turnId) : null;
      const inputs = failed ? await messagesById(tx, userId, id, failed.inputIds) : [];
      if (!failed || !inputs.length) throw new RelayError("INVALID_ARGUMENT", "다시 보낼 실패한 말이 없습니다.");
      this.checkPeer(source, thread.executionDeviceId);
      await this.say(tx, thread, { requestId: newId("req"), hash: digestOf("retry", failed.id), text: textOf(inputs), attachments: inputs.flatMap((row) => row.attachments) }, { inputs, failed });
      await bump(tx, userId);
      return thread.executionDeviceId;
    });
    this.wake(userId, device, id);
    return this.detail(userId, id);
  }

  /** 실행 PC가 첫 답을 쓰는 동안에만 첫 말에서 만든 자동 제목을 바꾼다. 이름 바꾸기와 같은 잠금을 쓴다. */
  async setInitialTitle({ userId, deviceId }: AuthContext, id: string, runId: string, title: string) {
    const changed = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      if (thread.origin !== "manual" || thread.roomId || thread.state !== "working" || thread.title === title) return false;
      const turn = await liveTurn(tx, userId, id);
      if (!turn || turn.kind !== "chat" || turn.retryOf || turn.deliveryId || turn.roomId) return false;
      const dispatch = await dispatchOf(tx, userId, id, turn.id);
      if (dispatch?.state !== "started" || dispatch.runId !== runId || dispatch.deviceId !== deviceId) return false;
      const [first] = await messagesById(tx, userId, id, turn.inputIds);
      if (first?.seq !== 1 || first.role !== "user" || thread.title !== chatTitleOf(messageView(first))) return false;
      await tx.update(chatThreads).set({ title, updatedAt: new Date() }).where(oneThread(thread));
      await bump(tx, userId);
      return true;
    });
    return { schemaVersion: 1, changed };
  }

  async update(userId: string, id: string, patch: { title?: string; model?: string | null; effort?: NativeBotEffort | null }): Promise<ChatDetailResponse> {
    await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      await tx.update(chatThreads).set({ ...patch, updatedAt: new Date() }).where(oneThread(thread));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /**
   * 채팅을 지운다. 도는 답이 있으면 먼저 멈추고, 멈춘 것을 확인하지 못하면 지우지 않는다(늦게 온 결과가 갈 곳을 잃지 않게).
   * orphans는 이 채팅만 쓰던 올린 파일로, 파일이 있는 PC가 치운다.
   */
  async remove(userId: string, id: string): Promise<{ schemaVersion: 1; revision: number; deleted: boolean; orphans: ChatAttachment[] }> {
    if (await this.running(userId, id, {})) await this.stop(userId, id, {});
    const result = await this.db.transaction(async (tx) => {
      await lockThread(tx, userId, id);
      const turn = await liveTurn(tx, userId, id);
      if (turn && turn.state !== "uncertain") throw new RelayError("CONFLICT", "도는 답이 아직 멈추지 않아 지울 수 없습니다. 잠시 뒤 다시 해 주세요.", 2, 409, { retryable: true });
      const uploads = (await messagesOf(tx, userId, id)).flatMap((row) => row.attachments).filter((item) => (item.kind === "image" || item.kind === "upload") && item.path);
      await deleteThreads(tx, userId, [id]);
      const orphans: ChatAttachment[] = [];
      for (const item of new Map(uploads.map((entry) => [entry.path!, entry])).values()) {
        const [used] = await tx.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.userId, userId), sql`${chatMessages.attachments} @> ${JSON.stringify([{ path: item.path }])}::jsonb`)).limit(1);
        if (!used) orphans.push(item);
      }
      return { revision: await bump(tx, userId), orphans };
    });
    return { schemaVersion: 1, deleted: true, ...result };
  }

  async targets(userId: string, id: string): Promise<ChatTargetsResponse> {
    const [thread] = await this.db.select().from(chatThreads).where(oneThread({ userId, id })).limit(1);
    if (!thread) throw notFound();
    if (!switchable(thread)) throw targetUnsupported(ONLY_MANUAL);
    const bindings = await bindingsOf(this.db, userId, thread.botId!, thread.executionDeviceId);
    const space = thread.spaceId ? await spaceOf(this.db, userId, thread.spaceId) : null;
    return {
      schemaVersion: 1, routingVersion: CHAT_ROUTING_VERSION, routeVersion: thread.routeVersion, activeEngine: thread.activeEngine as NativeBotEngine | null,
      choices: bindings.map(({ engine, available, reason, live, canAsk, accountStatus }) => ({ engine, available, ...(reason ? { reason } : {}), live, canAsk, accountStatus })),
      ...(space ? { space: spaceBrief(space), bots: await botTargetsOf(this.db, userId, space, thread.id), activeBotId: thread.botId } : {}),
    };
  }

  /** 보내면 무엇이 넘어가는지 미리 보인다. 아무것도 만들지 않고, 확인값만 이 프로세스의 메모리에 잠시 둔다. */
  async preview(userId: string, id: string, input: ChatPreviewInput): Promise<ChatPreviewResponse> {
    const route = await this.db.transaction(async (tx) => {
      const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id })).limit(1);
      if (!thread) throw notFound();
      const turn = await liveTurn(tx, userId, id);
      if (turn) throw turn.state === "uncertain" ? unsure(turn.id) : turnBusy(turn.id);
      if (thread.routeVersion !== input.expectedRouteVersion) throw staleRoute(thread.routeVersion);
      if (thread.spaceId && !input.target.botId) throw botRequired();
      return this.route(tx, thread, input);
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    const now = Date.now(), previewId = newId("prv"), expiresAt = now + PREVIEW_MS;
    for (const [key, item] of this.previews) if (item.expiresAt <= now || this.previews.size >= PREVIEWS) this.previews.delete(key);
    this.previews.set(previewId, { digest: route.digest, expiresAt });
    const { built } = route, fresh = !route.session.resume;
    return {
      schemaVersion: 1, previewId, expiresAt, fresh, excerpt: fresh ? built.text : "", includedCount: fresh ? built.includedIds.length : 0, excludedReasons: fresh ? built.excluded : [],
      charCount: fresh ? built.charCount : 0, essentialClipped: fresh && built.essentialClipped, requiresConsent: route.consent, notes: route.notes,
    };
  }

  /** 대상과 범위를 정해 한 차례를 접수한다. 같은 요청 번호로 다시 오면 처음 접수한 결과를 돌려준다. */
  async turn(userId: string, id: string, input: ChatTurnInput, source: string | null = null): Promise<ChatReceipt> {
    const hash = digestOf("turn", chatRequestText(input));
    const result = await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const known = await this.replayed(tx, userId, id, input.requestId, hash);
      if (known) return { turnId: known.id, replyId: known.replyId, replayed: true, device: null };
      const turn = await liveTurn(tx, userId, id);
      if (turn) throw turn.state === "uncertain" ? unsure(turn.id) : turnBusy(turn.id);
      if (thread.routeVersion !== input.expectedRouteVersion) throw staleRoute(thread.routeVersion);
      if (thread.spaceId && !input.target.botId) throw botRequired();
      await this.checkChats(tx, userId, input.attachments, id);
      const route = await this.route(tx, thread, input);
      this.checkPeer(source ?? thread.executionDeviceId, route.deviceId);
      const { previewId } = input.handoff;
      if (route.review && !previewId) throw reviewRequired();
      if (previewId) {
        const preview = this.previews.get(previewId);
        if (!preview || preview.expiresAt <= Date.now() || preview.digest !== route.digest) throw previewExpired();
      }
      const reserved = await this.reserve(tx, thread, route, { ...input, hash },
        { model: input.target.model, effort: input.target.effort, retryOf: input.retryOf ?? null, mode: input.handoff.mode, consented: Boolean(previewId) });
      await bump(tx, userId);
      return { turnId: reserved.turnId, replyId: reserved.replyId, replayed: false, device: route.deviceId };
    });
    if (input.handoff.previewId) this.previews.delete(input.handoff.previewId);
    if (result.device) this.wake(userId, result.device, id);
    return { schemaVersion: 1, requestId: input.requestId, turnId: result.turnId, replyId: result.replyId, replayed: result.replayed, detail: await this.detail(userId, id) };
  }

  /** 다음 인계에 꼭 넣을 말로 고정하거나 푼다. 미리 본 내용이 달라지므로 채팅의 버전이 오른다. */
  async pin(userId: string, id: string, input: ChatPinInput): Promise<ChatDetailResponse> {
    await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      if (!switchable(thread)) throw targetUnsupported(ONLY_MANUAL);
      const turn = await liveTurn(tx, userId, id);
      if (turn) throw turnBusy(turn.id);
      if (thread.routeVersion !== input.expectedRouteVersion) throw staleRoute(thread.routeVersion);
      const changed = await tx.update(chatMessages).set({ pinned: input.pinned }).where(and(oneMessage({ userId, threadId: id }, input.messageId), ne(chatMessages.state, "working"))).returning({ id: chatMessages.id });
      if (!changed.length) throw notFound("고정할 말");
      await tx.update(chatThreads).set({ routeVersion: thread.routeVersion + 1 }).where(oneThread(thread));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /** 끝을 모르는 차례를 푼다. recheck는 PC에 일지를 다시 대조하게 하고, acknowledge는 사람이 확인했으니 실패로 끝낸다. */
  async resolve(userId: string, id: string, input: ChatResolveInput): Promise<ChatDetailResponse> {
    if (input.action === "recheck") {
      await this.control(userId, id, { requestId: newId("chk"), kind: "recheck", turnId: input.turnId, runId: input.runId, payload: {} });
      return this.detail(userId, id);
    }
    await this.db.transaction(async (tx) => {
      const thread = await lockThread(tx, userId, id);
      const turn = await liveTurn(tx, userId, id);
      const dispatch = turn && await dispatchOf(tx, userId, id, turn.id);
      if (!turn || turn.id !== input.turnId || dispatch?.runId !== input.runId || turn.state !== "uncertain") throw new RelayError("STALE_RUN", "이미 확인했거나 끝난 답입니다.", 4, 409, { retryable: true });
      if (thread.routeVersion !== input.expectedRouteVersion) throw staleRoute(thread.routeVersion);
      await finishTurn(tx, thread, turn, { state: "failed", error: turn.error ?? LOST });
      await tx.update(chatThreads).set({ routeVersion: thread.routeVersion + 1 }).where(oneThread(thread));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  // ── 안에서 쓰는 것 ─────────────────────────────────────────────

  private wake(userId: string, deviceId: string, threadId: string) { this.signals.notify(ChatSignals.device(userId, deviceId), ChatSignals.thread(userId, threadId)); }

  private async turnOf(tx: Db, userId: string, threadId: string, id: string): Promise<TurnRow | null> {
    const [turn] = await tx.select().from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, threadId), eq(chatTurns.id, id))).limit(1);
    return turn ?? null;
  }

  private async replayed(tx: Db, userId: string, threadId: string, requestId: string, hash: string): Promise<TurnRow | null> {
    const [turn] = await tx.select().from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, threadId), eq(chatTurns.requestId, requestId))).limit(1);
    if (turn && turn.requestHash !== hash) throw requestReused();
    return turn ?? null;
  }

  /** 붙인 다른 채팅이 있는 채팅인지 본다. 보내는 채팅 자신은 붙일 수 없다. */
  private async checkChats(tx: Db, userId: string, attachments: readonly ChatAttachment[], threadId: string | null) {
    for (const item of attachments) {
      if (item.kind !== "chat") continue;
      if (item.id === threadId) throw new RelayError("INVALID_ARGUMENT", "지금 채팅은 자신에게 붙일 수 없습니다.");
      const [found] = item.id ? await tx.select({ id: chatThreads.id }).from(chatThreads).where(oneThread({ userId, id: item.id })).limit(1) : [];
      if (!found) throw new RelayError("NOT_FOUND", `붙인 채팅 「${item.name}」을 찾을 수 없습니다. 지워졌을 수 있습니다.`, 3, 404);
    }
  }

  /** 지금 에이전트에게 평소처럼 보낸다(새 채팅의 첫 말, 이어 말하기, 다시 보내기). 앞 대화를 새 회사나 계정에 넘겨야 하면 받지 않는다. */
  private async say(tx: Db, thread: ThreadRow, spoken: Spoken, again?: { inputs: MessageRow[]; failed?: TurnRow }) {
    if (thread.adapterId !== NATIVE_ADAPTER) return reserveTurn(tx, thread, {
      requestId: spoken.requestId, requestHash: spoken.hash, kind: "chat", deliveryId: null, engine: "external", source: null, model: null, effort: null, text: spoken.text, attachments: spoken.attachments, inputs: again?.inputs, retryOf: again?.failed?.id,
      epoch: thread.contextEpoch, startId: thread.contextStartId, policy: { ...thread.contextPolicy, memoLinks: spoken.memoLinks }, session: null, policyDigest: null,
    });
    const bot = await this.usable(tx, thread.userId, thread.botId);
    const engine = (thread.activeEngine ?? bot.engine) as NativeBotEngine;
    if (again?.failed?.botId && again.failed.botId !== bot.id) throw reviewRequired("다른 봇에게 보내던 말입니다. 보낼 봇과 넘길 내용을 다시 확인한 뒤 보내세요.");
    if (again?.failed && again.failed.targetEngine !== engine) throw reviewRequired("다른 에이전트로 넘기던 말입니다. 넘길 내용을 다시 확인한 뒤 보내세요.");
    if (again?.failed && again.failed.contextEpoch > thread.contextEpoch) throw reviewRequired("넘길 범위를 따로 정해 보낸 말입니다. 범위를 다시 확인한 뒤 보내세요.");
    const model = again?.failed ? again.failed.requestedModel : thread.model, effort = (again?.failed ? again.failed.effort : thread.effort) as NativeBotEffort | null;
    const route = await this.route(tx, thread, { text: spoken.text, attachments: spoken.attachments, target: { engine, model, effort }, handoff: { mode: "auto" }, expectedRouteVersion: thread.routeVersion }, again?.inputs);
    if (route.review) throw reviewRequired("로그인 계정이 바뀌었거나 확인되지 않습니다. 앞 대화를 넘기기 전에 넘길 내용을 확인해야 합니다.");
    return this.reserve(tx, thread, route, spoken, { model, effort, retryOf: again?.failed?.id ?? null, mode: "auto", consented: false });
  }

  private async usable(tx: Db, userId: string, botId: string | null): Promise<BotRow> {
    const bot = botId ? await botOf(tx, userId, botId) : null;
    if (!bot) throw new RelayError("CONFLICT", "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다.", 2, 409);
    if (!bot.enabled) throw new RelayError("CONFLICT", "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요.", 2, 409);
    return bot;
  }

  private async reserve(tx: Db, thread: ThreadRow, route: Route, spoken: Spoken, how: { model: string | null; effort: NativeBotEffort | null; retryOf: string | null; mode: HandoffScope["mode"]; consented: boolean }) {
    const handed = !route.session.resume && (route.built.text || how.consented);
    return reserveTurn(tx, { ...thread, executionDeviceId: route.deviceId }, {
      requestId: spoken.requestId, requestHash: spoken.hash, kind: "chat", deliveryId: await this.deliveryOf(tx, thread), engine: route.engine, source: route.source, model: how.model, effort: how.effort, text: spoken.text, attachments: spoken.attachments,
      messageId: route.messageId, inputs: route.inputs, retryOf: how.retryOf, epoch: route.epoch, startId: route.startId, policy: { ...route.policy, memoLinks: spoken.memoLinks }, session: route.session, policyDigest: route.binding.policyDigest,
      bot: { id: route.bot.id, name: route.bot.name }, sourceBot: route.changing && thread.botId ? { id: thread.botId, name: thread.targetName } : null,
      space: route.space ? { id: route.space.id, workDir: route.space.workDir, workScope: route.workScope } : null,
      handoff: handed ? { mode: how.mode, built: route.built, policyVersion: HANDOFF_POLICY_VERSION, digest: digestOf(route.built.text), consented: how.consented } : null,
    });
  }

  /** 전달로 열린 채팅에서 이어 말하면 그 전달의 일이다. 끝나면 전달의 상태도 따라온다. */
  private async deliveryOf(tx: Db, thread: ThreadRow): Promise<string | null> {
    if (thread.origin !== "delivery") return null;
    const [row] = await tx.select({ id: chatTurns.deliveryId }).from(chatTurns).where(and(eq(chatTurns.userId, thread.userId), eq(chatTurns.threadId, thread.id), isNotNull(chatTurns.deliveryId))).limit(1);
    return row?.id ?? null;
  }

  /** 대상·세션·넘길 범위를 정한다. 저장하지 않으며, 같은 기록과 같은 요청이면 늘 같은 digest가 나온다. */
  private async route(tx: Db, thread: ThreadRow, input: ChatPreviewInput, resend?: MessageRow[]): Promise<Route> {
    const { userId } = thread, { engine } = input.target, scope = input.handoff;
    // 스페이스가 지워진 채팅은 미분류와 같다.
    const space = thread.spaceId ? await spaceOf(tx, userId, thread.spaceId) : null;
    const botId = input.target.botId ?? thread.botId;
    const changing = Boolean(thread.botId) && botId !== thread.botId;
    if (changing && !space) throw targetUnsupported(ONLY_SPACE);
    if (space && (!botId || !(await placedIn(tx, userId, space.id)).includes(botId))) throw targetUnsupported(UNPLACED);
    const bot = await this.usable(tx, userId, botId);
    const source = (thread.activeEngine ?? null) as NativeBotEngine | null;
    // 봇이 바뀌면 에이전트가 같아도 다른 상대다. 넘길 내용을 확인하고 새 세션으로 시작한다.
    const switching = changing || engine !== (source ?? bot.engine);
    const workScope = workScopeOf(space);
    if ((switching || scope.mode !== "auto") && !switchable(thread)) throw targetUnsupported(ONLY_MANUAL);
    const deviceId = changing ? await botDevice(tx, userId, bot.id, space!.executionDeviceId) : thread.executionDeviceId;
    if (space?.workDir && deviceId !== space.executionDeviceId) throw targetUnsupported("다른 PC의 작업 폴더를 사용할 수 없습니다.");
    const binding = (await bindingsOf(tx, userId, bot.id, deviceId)).find((item) => item.engine === engine);
    const label = NATIVE_BOT_ENGINE_LABELS[engine];
    if (!binding) throw targetUnsupported(`이 봇이 있는 PC가 ${label}의 준비 상태를 알리지 않았습니다. 그 PC에서 Relay를 켠 뒤 다시 보내 주세요.`);
    if (!binding.available) throw targetUnsupported(binding.reason ?? `지금은 ${label} 에이전트를 쓸 수 없습니다.`);

    const inputs = resend ?? (input.retryOf ? await this.retried(tx, thread, input) : []);
    const messageId = inputs[0]?.id ?? newId("msg");
    if (scope.mode === "from" && !(await messagesById(tx, userId, thread.id, [scope.fromMessageId])).length) throw notFound("고른 말");
    const built = await readContext(tx, userId, thread.id, { startId: thread.contextStartId, beforeSeq: thread.nextSeq, skip: inputs.map((row) => row.id), scope });

    const session = await currentSession(tx, userId, thread.id);
    const sameAccount = session?.accountScope === binding.accountScope;
    // 세션은 봇 하나의 것이다. 스페이스의 채팅은 봇을 적어 둔 세션만 잇고, 스페이스나 작업 디렉토리가 바뀌면 잇지 않는다.
    const sameBot = Boolean(session) && !changing && (space ? session!.botId === bot.id : (session!.botId ?? bot.id) === bot.id) && session!.workScope === workScope;
    const resume = Boolean(session && scope.mode === "auto" && sameBot && session.engine === engine && session.deviceId === deviceId && session.contextEpoch === thread.contextEpoch
      && session.verified && binding.accountScope && sameAccount && session.workspaceScope === binding.workspaceScope);
    const moved = Boolean(session) && session!.engine === engine && !sameAccount;
    // 범위를 새로 정하면 그 앞은 이 채팅에서 다시 넘기지 않는다. 봇의 기억에도 그 앞의 일이 남아 있을 수 있어 함께 닫는다.
    const bounded = scope.mode !== "auto";
    // 다른 봇에게 넘길 때 정한 범위는 넘기는 글의 범위다. 새 봇의 기억은 이 채팅의 것이 아니므로 닫지 않는다.
    const policy: ContextPolicy = bounded && !changing ? { memory: false } : thread.contextPolicy;
    const startId = scope.mode === "none" ? messageId : scope.mode === "from" ? scope.fromMessageId : scope.mode === "recent" ? built.startId ?? messageId : thread.contextStartId;
    // 범위를 정해 보냈다가 받아들여지기 전에 실패한 말이다. 그 범위는 채팅에 남지 않았으므로 저절로 넓혀 보내지 않고 다시 확인받는다.
    const failed = !resend && input.retryOf && !bounded ? await this.turnOf(tx, userId, thread.id, input.retryOf) : null;
    const unbound = Boolean(failed && failed.contextEpoch > thread.contextEpoch);
    const review = switching || moved || bounded || unbound;
    return {
      deviceId, engine, source, binding, bot, changing, space, workScope, built, session: resume ? { key: session!.id, resume: true } : { key: newId("ses"), resume: false }, epoch: thread.contextEpoch + (bounded ? 1 : 0), startId, policy, review, inputs, messageId,
      consent: review && (bounded || unbound || !(await this.agreed(tx, thread, engine, binding, space ? bot.id : null, workScope))),
      notes: [...(unbound ? ["처음에 넘길 범위를 따로 정해 보낸 말입니다. 범위가 맞는지 다시 확인하세요."] : []), ...(switching ? binding.notes : []), ...(policy.memory === false ? ["이 채팅에서는 봇의 기억 파일을 쓰지 않습니다."] : [])],
      digest: digestOf(HANDOFF_POLICY_VERSION, userId, thread.id, thread.routeVersion, thread.contextEpoch, deviceId, binding.accountScope, binding.policyDigest, chatRequestText(input), built.text, resume, bot.id, workScope),
    };
  }

  /** 같은 에이전트·계정·권한으로 이 채팅의 앞 대화를 넘기는 데 이미 동의했는지. 스페이스의 채팅은 같은 봇·같은 작업 자리에 한 동의만 친다. */
  private async agreed(tx: Db, thread: ThreadRow, engine: NativeBotEngine, binding: BotEngineBinding, botId: string | null, workScope: string): Promise<boolean> {
    const [last] = await tx.select({ policy: botRuns.policyDigest, epoch: chatTurns.contextEpoch }).from(chatHandoffs)
      .innerJoin(chatTurns, and(eq(chatTurns.userId, chatHandoffs.userId), eq(chatTurns.threadId, chatHandoffs.threadId), eq(chatTurns.id, chatHandoffs.turnId)))
      .innerJoin(botRuns, and(eq(botRuns.userId, chatTurns.userId), eq(botRuns.threadId, chatTurns.threadId), eq(botRuns.turnId, chatTurns.id)))
      .where(and(eq(chatHandoffs.userId, thread.userId), eq(chatHandoffs.threadId, thread.id), eq(chatTurns.targetEngine, engine), isNotNull(chatHandoffs.consentAt), isNotNull(chatHandoffs.consumedAt),
        ...(botId ? [eq(chatTurns.botId, botId), eq(chatTurns.workScope, workScope)] : []))).orderBy(desc(chatTurns.createdAt)).limit(1);
    if (!last || last.epoch !== thread.contextEpoch || last.policy !== binding.policyDigest) return false;
    const [session] = await tx.select({ account: chatAgentSessions.accountScope }).from(chatAgentSessions)
      .where(and(eq(chatAgentSessions.userId, thread.userId), eq(chatAgentSessions.threadId, thread.id), eq(chatAgentSessions.engine, engine), ...(botId ? [eq(chatAgentSessions.botId, botId)] : []))).orderBy(desc(chatAgentSessions.createdAt)).limit(1);
    return Boolean(session) && session!.account === binding.accountScope;
  }

  /** 다시 보낼 원래 말들. 화면이 보인 글과 첨부가 저장된 것과 같아야 한다(다르면 새 말로 보내야 한다). */
  private async retried(tx: Db, thread: ThreadRow, input: ChatPreviewInput): Promise<MessageRow[]> {
    const turn = await this.turnOf(tx, thread.userId, thread.id, input.retryOf!);
    if (!turn || !["failed", "stopped"].includes(turn.state)) throw new RelayError("INVALID_ARGUMENT", "다시 보낼 실패한 말이 없습니다.");
    const rows = await messagesById(tx, thread.userId, thread.id, turn.inputIds);
    if (rows.length && !input.text && !input.attachments.length) return rows;
    const same = rows.length && textOf(rows) === input.text && JSON.stringify(rows.flatMap((row) => row.attachments).map(keyOf)) === JSON.stringify(input.attachments.map(keyOf));
    if (!same) throw new RelayError("INVALID_ARGUMENT", "다시 보내는 말이 처음 말과 다릅니다. 고친 말은 새로 보내세요.");
    return rows;
  }
}

const textOf = (rows: readonly MessageRow[]) => rows.map((row) => row.body).filter((item) => item.trim()).join("\n\n");
const keyOf = (item: ChatAttachment) => [item.kind, item.provider ?? null, item.id ?? item.path ?? null];
