import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import {
  CHAT_HALTED_TEXT, EXECUTION_LEASE_MS, NATIVE_BOT_ENGINE_LABELS, RelayError, turnBusy,
  type BotSchedule, type ChatActivity, type ChatAttachment, type ControlResult, type ExecutionBeatResponse, type ExecutionClaim, type ExecutionControl, type ExecutionEngine, type ExecutionOpenInput, type ExecutionOpenResponse,
  type ExecutionPlan, type ExecutionReceipt, type ExecutionRef, type ExecutionRegister, type ExecutionReport, type ExecutionRunsResponse, type ExecutionStartResponse, type HandoffScope, type NativeBotEffort, type NativeBotEngine,
} from "@relay/core";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import type { ContextPolicy } from "../db/chat-schema.js";
import {
  NATIVE_ADAPTER, acceptTurn, attachSession, bindingsOf, botOf, bump, currentSession, digestOf, dispatchOf, finishTurn, insertSteer, lockThread, messagesById, newId, oneMessage, oneThread, oneTurn, readContext, reserveTurn, spaceOf,
  type DispatchRow, type ThreadRow, type TurnRow,
} from "./chat.repository.js";
import { ChatService } from "./chat.service.js";
import { ChatSignals } from "./chat.signals.js";
import { RoomService } from "./room.service.js";
import { noteAsking, noteStarted } from "../notify/notify.repository.js";

const { botDeviceBindings, botRuns, botSchedules, chatDispatch, chatExecutionEvents, chatHandoffs, chatMessages, chatSteers, chatThreads, chatTurns, nativeBots } = schema;

const HISTORY = 60;
const stale = () => new RelayError("STALE_RUN", "이 실행은 더는 이 PC의 것이 아닙니다.", 4, 409, { retryable: false });
const INTERRUPTED = "실행이 중간에 끊겨 끝났는지 알 수 없습니다. 파일이 바뀌었을 수 있으니 확인한 뒤 다시 보내세요.";

/**
 * 접수한 차례를 PC에 맡기고 결과를 받는다. 실행권은 세대(generation)로 가린다: 건넬 때마다 오르고, 앞 세대의 PC가 보낸 시작 요청과 결과는 받지 않는다.
 * 시작 허가(start)를 받은 차례는 다시 건네지 않는다. 그 PC가 사라지면 「확인 필요」로 남을 뿐 저절로 다시 실행되지 않는다.
 */
@Injectable()
export class ExecutionService {
  constructor(@Inject(DB) private readonly db: Db, private readonly signals: ChatSignals, private readonly chats: ChatService, private readonly rooms: RoomService) {}

  /** 이 PC의 봇과 예약을 통째로 다시 알린다. 봇의 원본은 PC에 있고 여기에는 고르고 보여 주는 데 쓰는 값만 둔다. */
  async register(userId: string, deviceId: string, input: ExecutionRegister): Promise<{ schemaVersion: 1 }> {
    await this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const at = new Date(), ids = input.bots.map((bot) => bot.id);
      for (const bot of input.bots) {
        const values = { name: bot.name, description: bot.description, engine: bot.engine, model: bot.model, effort: bot.effort, level: bot.level, ask: bot.ask, enabled: bot.enabled, updatedAt: at, deletedAt: null };
        await tx.insert(nativeBots).values({ userId, id: bot.id, ...values, createdAt: at }).onConflictDoUpdate({ target: [nativeBots.userId, nativeBots.id], set: values });
        await tx.insert(botDeviceBindings).values({ userId, botId: bot.id, deviceId, engines: bot.engines, projects: bot.projects, updatedAt: at })
          .onConflictDoUpdate({ target: [botDeviceBindings.userId, botDeviceBindings.botId, botDeviceBindings.deviceId], set: { engines: bot.engines, projects: bot.projects, updatedAt: at } });
      }
      await tx.delete(botDeviceBindings).where(and(eq(botDeviceBindings.userId, userId), eq(botDeviceBindings.deviceId, deviceId), ...(ids.length ? [notInArray(botDeviceBindings.botId, ids)] : [])));
      // 어느 PC에도 없는 봇은 지워진 봇이다. 채팅이 이름을 보일 수 있게 줄은 남긴다.
      await tx.update(nativeBots).set({ deletedAt: at }).where(and(eq(nativeBots.userId, userId), isNull(nativeBots.deletedAt), sql`NOT EXISTS (SELECT 1 FROM bot_device_bindings b WHERE b.user_id = ${nativeBots.userId} AND b.bot_id = ${nativeBots.id})`));
      const schedules = input.schedules.filter((item) => ids.includes(item.botId));
      for (const item of schedules) {
        const values = this.scheduleRow(item);
        await tx.insert(botSchedules).values({ userId, id: item.id, deviceId, ...values, createdAt: new Date(item.createdAt) }).onConflictDoUpdate({ target: [botSchedules.userId, botSchedules.id], set: { deviceId, ...values } });
      }
      const kept = schedules.map((item) => item.id);
      await tx.delete(botSchedules).where(and(eq(botSchedules.userId, userId), eq(botSchedules.deviceId, deviceId), ...(kept.length ? [notInArray(botSchedules.id, kept)] : [])));
    });
    return { schemaVersion: 1 };
  }

  private scheduleRow(item: BotSchedule) {
    const time = (value: number | null) => (value === null ? null : new Date(value));
    return { botId: item.botId, title: item.title, text: item.text, rule: item.rule, keep: item.keep, room: item.room ?? null, threadId: item.threadId, enabled: item.enabled, nextAt: time(item.nextAt), lastAt: time(item.lastAt), lastError: item.lastError, updatedAt: new Date(item.updatedAt) };
  }

  /** 이 PC에 알려 둔 봇과 예약. PC의 봇 파일이 사라졌을 때 이름과 설정을 되살리는 데 쓴다(권한 규칙과 폴더는 PC에만 있었다). */
  async registered(userId: string, deviceId: string) {
    const bots = await this.db.select({ bot: nativeBots, projects: botDeviceBindings.projects }).from(nativeBots).innerJoin(botDeviceBindings, and(eq(botDeviceBindings.userId, nativeBots.userId), eq(botDeviceBindings.botId, nativeBots.id)))
      .where(and(eq(nativeBots.userId, userId), eq(botDeviceBindings.deviceId, deviceId), isNull(nativeBots.deletedAt)));
    const schedules = await this.db.select().from(botSchedules).where(and(eq(botSchedules.userId, userId), eq(botSchedules.deviceId, deviceId)));
    return {
      schemaVersion: 1 as const,
      bots: bots.map(({ bot }) => ({ id: bot.id, name: bot.name, description: bot.description, engine: bot.engine as NativeBotEngine, model: bot.model, effort: bot.effort as NativeBotEffort | null, level: bot.level, ask: bot.ask })),
      schedules: schedules.map((row): BotSchedule => ({
        id: row.id, botId: row.botId, title: row.title, text: row.text, rule: row.rule, keep: row.keep, ...(row.room ? { room: row.room } : {}), threadId: row.threadId, enabled: row.enabled, nextAt: row.nextAt?.getTime() ?? null, lastAt: row.lastAt?.getTime() ?? null,
        lastError: row.lastError, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
      })),
    };
  }

  /** 이 PC가 할 일 하나와 도는 차례에 전할 일들. 없으면 waitMs까지 기다린다. */
  async claim(userId: string, deviceId: string, waitMs: number, open: () => boolean = () => true): Promise<ExecutionClaim> {
    const end = Date.now() + waitMs, key = ChatSignals.device(userId, deviceId);
    for (;;) {
      const wake = this.signals.wait(key, Math.min(2_000, Math.max(0, end - Date.now())));
      if (!open()) return { schemaVersion: 1, plan: null, controls: [] };
      const controls = await this.takeControls(userId, deviceId);
      // 대화방에서 봇이 봇을 부른 일을 이어 간다(끝난 답의 결과를 돌려주고, 줄을 선 호출을 시작한다). 여기서 막혀도 일을 건네는 데는 지장이 없게 한다.
      try { await this.rooms.advance(userId, deviceId); } catch { /* 다음에 다시 훑는다 */ }
      const plan = await this.takeTurn(userId, deviceId);
      if (plan || controls.length || Date.now() >= end || this.signals.closing) return { schemaVersion: 1, plan, controls };
      await wake;
    }
  }

  private async takeControls(userId: string, deviceId: string): Promise<ExecutionControl[]> {
    const rows = await this.db.transaction(async (tx) => {
      const picked = await tx.select().from(chatSteers).where(and(eq(chatSteers.userId, userId), eq(chatSteers.deviceId, deviceId), eq(chatSteers.state, "pending"))).orderBy(asc(chatSteers.orderSeq)).limit(20).for("update", { skipLocked: true });
      for (const row of picked) await tx.update(chatSteers).set({ state: "sent", updatedAt: new Date() }).where(and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, row.threadId), eq(chatSteers.requestId, row.requestId)));
      return picked;
    });
    // 내용(payload)을 먼저 펼친다. 그 안의 항목이 이 일의 번호나 종류를 덮지 못한다.
    return rows.map((row) => ({ ...row.payload, threadId: row.threadId, requestId: row.requestId, turnId: row.turnId, runId: row.runId, kind: row.kind as ExecutionControl["kind"] }));
  }

  /** 가장 오래 기다린 차례를 선점한다. 선점만 하고 시작하지 않은 채 시간이 지난 차례는 다시 집을 수 있다. */
  private async takeTurn(userId: string, deviceId: string): Promise<ExecutionPlan | null> {
    const dispatch = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(chatDispatch).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.deviceId, deviceId), sql`(${chatDispatch.state} = 'ready' OR (${chatDispatch.state} = 'leased' AND ${chatDispatch.leaseUntil} < now()))`))
        .orderBy(asc(chatDispatch.createdAt), asc(chatDispatch.turnId)).limit(1).for("update", { skipLocked: true });
      if (!row) return null;
      const [leased] = await tx.update(chatDispatch).set({ state: "leased", generation: row.generation + 1, leaseUntil: sql`now() + make_interval(secs => ${EXECUTION_LEASE_MS / 1000})`, heartbeatAt: sql`now()` })
        .where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, row.threadId), eq(chatDispatch.turnId, row.turnId))).returning();
      await tx.update(botRuns).set({ generation: leased!.generation, lastEventSeq: 0 }).where(and(eq(botRuns.userId, userId), eq(botRuns.id, row.runId)));
      return leased!;
    });
    if (!dispatch) return null;
    const plan = await this.db.transaction((tx) => this.planOf(tx, dispatch), { isolationLevel: "repeatable read", accessMode: "read only" });
    if (typeof plan !== "string") return plan;
    await this.refuse(dispatch, plan);
    return null;
  }

  /** 실행 정보를 저장된 기록으로 다시 만든다. 사람이 확인한 글과 달라졌으면 돌리지 않는다(글로 까닭을 돌려준다). */
  private async planOf(tx: Db, dispatch: DispatchRow): Promise<ExecutionPlan | string> {
    const { userId, threadId, turnId, runId, generation } = dispatch;
    const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id: threadId })).limit(1);
    const [turn] = await tx.select().from(chatTurns).where(oneTurn({ userId, threadId, id: turnId })).limit(1);
    const [run] = await tx.select().from(botRuns).where(and(eq(botRuns.userId, userId), eq(botRuns.id, runId))).limit(1);
    if (!thread || !turn || !run || turn.state !== "queued") return "이미 끝난 차례입니다.";
    const inputs = await messagesById(tx, userId, threadId, turn.inputIds);
    const [reply] = await tx.select({ seq: chatMessages.seq }).from(chatMessages).where(oneMessage(turn, turn.replyId)).limit(1);
    if (!inputs.length || !reply) return "보낼 말을 찾을 수 없습니다.";
    const external = turn.targetEngine === "external", alone = turn.contextPolicy.alone === true;
    const [handoff] = await tx.select().from(chatHandoffs).where(and(eq(chatHandoffs.userId, userId), eq(chatHandoffs.threadId, threadId), eq(chatHandoffs.turnId, turnId))).limit(1);
    const scope: HandoffScope = handoff?.mode === "from" ? { mode: "from", fromMessageId: turn.contextStartId! } : { mode: (handoff?.mode ?? "auto") as "auto" };
    const range = { startId: thread.contextStartId, beforeSeq: turn.retryOf ? reply.seq : inputs[0]!.seq, skip: turn.retryOf ? turn.inputIds : [] };
    const built = external || alone ? null : await readContext(tx, userId, threadId, { ...range, scope });
    if (handoff && digestOf(built?.text ?? "") !== handoff.digest) return "확인한 뒤에 앞 대화가 바뀌었습니다. 넘길 내용을 다시 확인한 뒤 보내세요.";
    const earlier = (await tx.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId), eq(chatMessages.role, "user"), lt(chatMessages.seq, inputs[0]!.seq))).limit(1)).length > 0;
    // 말을 받을 봇은 차례에 적힌 봇이다(스페이스의 채팅은 질문마다 다를 수 있다). 옛 차례에는 없어 채팅의 봇을 쓴다.
    const botId = external ? thread.botId : turn.botId ?? thread.botId;
    const binding = external || !botId ? undefined : (await bindingsOf(tx, userId, botId, dispatch.deviceId)).find((item) => item.engine === turn.targetEngine);
    const consented = Boolean(handoff?.consentAt);
    const space = turn.spaceId ? await spaceOf(tx, userId, turn.spaceId) : null;
    return {
      threadId, turnId, runId, generation, kind: turn.kind as ExecutionPlan["kind"], deliveryId: turn.deliveryId, adapterId: thread.adapterId,
      targetId: !external && turn.botId ? `${NATIVE_ADAPTER}:${turn.botId}` : thread.targetId, targetName: (!external && turn.botName) || thread.targetName, botId,
      engine: turn.targetEngine as ExecutionEngine, model: turn.requestedModel, effort: turn.effort as NativeBotEffort | null, title: thread.title, messageId: inputs[0]!.id,
      text: [turn.preface ?? "", ...inputs.map((row) => row.body)].filter((item) => item.trim()).join("\n\n"), attachments: inputs.flatMap((row) => row.attachments), first: external ? !earlier : !run.resume,
      ...(turn.contextPolicy.memoLinks ? { memoLinks: true as const } : {}),
      session: run.sessionKey ? { key: run.sessionKey, resume: run.resume } : null, context: built?.text ?? "", history: external ? await this.historyOf(tx, thread, inputs[0]!.seq) : [], memory: turn.contextPolicy.memory !== false,
      consented, accountScope: binding?.accountScope ?? null, policyDigest: run.policyDigest, workspaceScope: binding?.workspaceScope ?? null, externalRef: thread.externalRef,
      // 작업 디렉토리는 접수할 때의 것을 쓴다. 그 뒤에 스페이스의 설정을 바꿔도 이미 접수한 차례는 따라가지 않는다.
      space: turn.spaceId ? { id: turn.spaceId, name: space?.name ?? "", workDir: turn.workDir } : null,
      // 방의 숨은 채팅은 방의 이름을 제목으로 쓴다(방 이름을 바꾸면 함께 바뀐다).
      room: thread.roomId ? { id: thread.roomId, name: thread.title, agendaId: turn.agendaId ?? null } : null,
    };
  }

  /** 대화를 스스로 기억하지 못하는 다른 앱의 봇에게 함께 보낼 앞선 말. */
  private async historyOf(tx: Db, thread: ThreadRow, before: number): Promise<ExecutionPlan["history"]> {
    const rows = await tx.select().from(chatMessages).where(and(eq(chatMessages.userId, thread.userId), eq(chatMessages.threadId, thread.id), eq(chatMessages.state, "done"), lt(chatMessages.seq, before), sql`(${chatMessages.role} = 'assistant' OR ${chatMessages.delivered})`))
      .orderBy(desc(chatMessages.seq)).limit(HISTORY);
    return rows.reverse().filter((row) => row.body.trim()).map((row) => ({ role: row.role as "user", text: row.body }));
  }

  private async refuse(dispatch: DispatchRow, error: string) {
    const { userId, threadId } = dispatch;
    await this.db.transaction(async (tx) => {
      const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id: threadId })).for("update").limit(1);
      const [turn] = await tx.select().from(chatTurns).where(oneTurn({ userId, threadId, id: dispatch.turnId })).limit(1);
      if (!thread || !turn || turn.state !== "queued") { await tx.update(chatDispatch).set({ state: "settled", leaseUntil: null }).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, threadId), eq(chatDispatch.turnId, dispatch.turnId))); return; }
      await finishTurn(tx, thread, turn, { state: "failed", error });
      await tx.update(botRuns).set({ state: "failed", error, endedAt: new Date() }).where(and(eq(botRuns.userId, userId), eq(botRuns.id, dispatch.runId)));
      await bump(tx, userId);
    });
    this.signals.notify(ChatSignals.thread(userId, threadId));
  }

  /** 이 PC가 쥔 실행권인지 보고, 채팅부터 잠근 채로 차례를 돌려준다. */
  private async held(tx: Db, userId: string, deviceId: string, ref: ExecutionRef): Promise<{ thread: ThreadRow; turn: TurnRow; dispatch: DispatchRow }> {
    let thread: ThreadRow;
    try { thread = await lockThread(tx, userId, ref.threadId); } catch { throw stale(); }
    const [dispatch] = await tx.select().from(chatDispatch).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, ref.threadId), eq(chatDispatch.turnId, ref.turnId))).for("update").limit(1);
    if (!dispatch || dispatch.deviceId !== deviceId || dispatch.runId !== ref.runId || dispatch.generation !== ref.generation) throw stale();
    const [turn] = await tx.select().from(chatTurns).where(oneTurn({ userId, threadId: ref.threadId, id: ref.turnId })).limit(1);
    if (!turn) throw stale();
    return { thread, turn, dispatch };
  }

  /** CLI를 띄우기 직전의 마지막 허가. 한 세대에 한 번만 시작되며, 허가한 차례는 다른 실행기에 건네지 않는다. */
  async start(userId: string, deviceId: string, ref: ExecutionRef): Promise<ExecutionStartResponse> {
    const result = await this.db.transaction(async (tx): Promise<ExecutionStartResponse> => {
      let found;
      try { found = await this.held(tx, userId, deviceId, ref); } catch { return { schemaVersion: 1, go: false, reason: "이 차례는 다른 곳에서 끝났거나 다시 건네졌습니다." }; }
      const { turn, dispatch } = found;
      if (dispatch.state === "started") return { schemaVersion: 1, go: true, reason: null };
      if (dispatch.state !== "leased" || turn.state !== "queued") return { schemaVersion: 1, go: false, reason: "이미 끝난 차례입니다." };
      const [stop] = await tx.select({ id: chatSteers.requestId }).from(chatSteers).where(and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, ref.threadId), eq(chatSteers.turnId, ref.turnId), eq(chatSteers.kind, "stop"))).limit(1);
      if (stop) return { schemaVersion: 1, go: false, reason: CHAT_HALTED_TEXT };
      const at = new Date();
      await tx.update(chatDispatch).set({ state: "started", startedAt: at, heartbeatAt: at, leaseUntil: null }).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, ref.threadId), eq(chatDispatch.turnId, ref.turnId)));
      await tx.update(chatTurns).set({ state: "starting" }).where(oneTurn(turn));
      await tx.update(botRuns).set({ state: "running", startedAt: at }).where(and(eq(botRuns.userId, userId), eq(botRuns.id, ref.runId)));
      await bump(tx, userId);
      return { schemaVersion: 1, go: true, reason: null };
    });
    if (result.go) this.signals.notify(ChatSignals.thread(userId, ref.threadId));
    return result;
  }

  /** 아직 이 PC의 것인 실행의 실행권을 늘린다. */
  async heartbeat(userId: string, deviceId: string, refs: readonly ExecutionRef[]): Promise<ExecutionBeatResponse> {
    const lost: string[] = [];
    for (const ref of refs) {
      const kept = await this.db.update(chatDispatch).set({ heartbeatAt: sql`now()`, leaseUntil: sql`CASE WHEN ${chatDispatch.state} = 'leased' THEN now() + make_interval(secs => ${EXECUTION_LEASE_MS / 1000}) END` })
        .where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, ref.threadId), eq(chatDispatch.turnId, ref.turnId), eq(chatDispatch.runId, ref.runId), eq(chatDispatch.deviceId, deviceId), eq(chatDispatch.generation, ref.generation), inArray(chatDispatch.state, ["leased", "started", "held"])))
        .returning({ runId: chatDispatch.runId });
      if (!kept.length) lost.push(ref.runId);
    }
    return { schemaVersion: 1, lost };
  }

  /**
   * 실행이 알린 일 하나를 반영한다. 순번이 이미 받은 것이면 그대로 두고(같은 내용이면 영수증만, 다른 내용이면 다음 순번으로 다시 보내라고 알린다),
   * 건너뛰었으면 받지 않는다. 끝난 차례에 늦게 온 결과는 채팅을 바꾸지 않는다.
   */
  async report(userId: string, deviceId: string, input: ExecutionReport): Promise<ExecutionReceipt> {
    const digest = digestOf(input.event);
    const receipt = await this.db.transaction(async (tx): Promise<ExecutionReceipt> => {
      let { event } = input;
      const notes = event.kind !== "accepted" && event.activity?.earlierNotes
        ? { noteCount: (event.noteBase ?? 0) + event.activity.earlierNotes.length } : {};
      const { thread, turn, dispatch } = await this.held(tx, userId, deviceId, input);
      const run = and(eq(botRuns.userId, userId), eq(botRuns.id, input.runId));
      const [known] = await tx.select({ last: botRuns.lastEventSeq }).from(botRuns).where(run).for("update").limit(1);
      if (!known) throw stale();
      if (input.seq <= known.last) {
        const [seen] = await tx.select({ digest: chatExecutionEvents.digest }).from(chatExecutionEvents)
          .where(and(eq(chatExecutionEvents.userId, userId), eq(chatExecutionEvents.runId, input.runId), eq(chatExecutionEvents.generation, input.generation), eq(chatExecutionEvents.eventSeq, input.seq))).limit(1);
        if (seen && seen.digest === digest) return { schemaVersion: 1, applied: false, lastSeq: known.last, done: dispatch.state === "settled", ...notes };
        throw new RelayError("EVENT_ORDER", "이미 받은 순번입니다.", 4, 409, { lastSeq: known.last, retryable: true });
      }
      if (input.seq !== known.last + 1) throw new RelayError("EVENT_ORDER", "앞의 순번이 빠졌습니다.", 4, 409, { lastSeq: known.last, retryable: true });
      // 원래 보고의 digest로 재전송을 걸러 낸 뒤, 이 답에서 확인한 글만 이어 붙인다.
      if (event.kind !== "accepted" && event.noteBase && event.activity) {
        const [reply] = await tx.select({ activity: chatMessages.activity }).from(chatMessages).where(oneMessage(turn, turn.replyId));
        const prefix = reply?.activity?.earlierNotes?.slice(0, event.noteBase);
        const next = event.activity.earlierNotes;
        if (!next || prefix?.length !== event.noteBase || prefix.at(-1)!.index >= (next[0]?.index ?? event.activity.stepOffset!)) {
          throw new RelayError("NOTE_ORDER", "앞선 중간 글부터 다시 보내 주세요.", 4, 409);
        }
        event = { ...event, activity: { ...event.activity, earlierNotes: prefix.concat(next) } };
      }
      const settled = event.kind === "settled";
      await tx.update(botRuns).set({ lastEventSeq: input.seq }).where(run);
      await tx.insert(chatExecutionEvents).values({ userId, runId: input.runId, generation: input.generation, eventSeq: input.seq, kind: event.kind, digest });
      // 앞 순번의 요약값은 재전송을 가리는 데만 쓴다. 하나 앞까지만 남기고 치운다.
      await tx.delete(chatExecutionEvents).where(and(eq(chatExecutionEvents.userId, userId), eq(chatExecutionEvents.runId, input.runId), lt(chatExecutionEvents.eventSeq, input.seq - 1)));
      if (dispatch.state === "held" && !settled) await this.revive(tx, thread, turn, dispatch);
      if (dispatch.state !== "settled") await this.apply(tx, thread, turn, dispatch, event);
      else if (event.kind === "settled") await tx.update(botRuns).set({ reply: event.text, activity: event.activity }).where(run);
      await bump(tx, userId);
      return { schemaVersion: 1, applied: true, lastSeq: input.seq, done: event.kind === "settled" && event.state !== "interrupted", ...notes };
    });
    if (receipt.applied) this.signals.notify(ChatSignals.thread(userId, input.threadId), ...(input.event.kind === "settled" ? [ChatSignals.device(userId, deviceId)] : []));
    return receipt;
  }

  /** 끊긴 줄 알았던 실행이 아직 돌고 있다. 「확인 필요」를 풀고 다시 답하는 중으로 되돌린다. */
  private async revive(tx: Db, thread: ThreadRow, turn: TurnRow, dispatch: DispatchRow) {
    turn.state = turn.acceptedAt ? "accepted" : "starting";
    dispatch.state = "started";
    await tx.update(chatDispatch).set({ state: "started", heartbeatAt: new Date() }).where(and(eq(chatDispatch.userId, turn.userId), eq(chatDispatch.threadId, turn.threadId), eq(chatDispatch.turnId, turn.id)));
    await tx.update(chatTurns).set({ state: turn.state, error: null }).where(oneTurn(turn));
    await tx.update(chatMessages).set({ state: "working", error: null }).where(oneMessage(turn, turn.replyId));
    await tx.update(chatThreads).set({ state: "working", error: null }).where(oneThread(thread));
  }

  private async apply(tx: Db, thread: ThreadRow, turn: TurnRow, dispatch: DispatchRow, event: ExecutionReport["event"]) {
    const run = and(eq(botRuns.userId, turn.userId), eq(botRuns.id, dispatch.runId));
    // 예약 회차의 실행기가 실제로 떴다는 첫 근거: 받아들였거나, 줄 서기가 아닌 진행을 알렸다. 시작 허가(start)만으로는 알리지 않는다.
    if (event.kind === "accepted" || (event.kind === "progress" && !event.activity.queued)) await noteStarted(tx, thread, turn);
    if (event.kind === "progress") {
      if (event.activity.asks?.length) await noteAsking(tx, thread, turn);
      await tx.update(chatMessages).set({ activity: event.activity, updatedAt: new Date(), ...(event.model ? { observedModel: event.model } : {}) }).where(oneMessage(turn, turn.replyId));
      if (event.externalRef !== undefined) await tx.update(chatThreads).set({ externalRef: event.externalRef }).where(oneThread(thread));
      return;
    }
    if (event.kind === "accepted") {
      if (!(await acceptTurn(tx, thread, turn, dispatch.deviceId, event)) && event.session && (await currentSession(tx, turn.userId, turn.threadId))?.lastAcceptedTurnId === turn.id) await attachSession(tx, turn, dispatch.deviceId, event.session);
      return;
    }
    if (event.state === "done" && dispatch.state === "leased") throw stale();
    const accepted = event.accepted || event.state === "done";
    // 시작 허가 전에 끝난 차례(준비 실패·멈춤)는 받아들인 적이 없다.
    if (accepted && dispatch.state !== "leased") {
      const first = await acceptTurn(tx, thread, turn, dispatch.deviceId, event);
      if (!first && event.session && (await currentSession(tx, turn.userId, turn.threadId))?.lastAcceptedTurnId === turn.id) await attachSession(tx, turn, dispatch.deviceId, event.session);
    }
    // 예약은 사람이 앞에 없다. 끊긴 예약이 다음 예약을 막지 않게 실패로 끝낸다.
    const unsure = event.state === "interrupted" && turn.kind !== "schedule" && dispatch.state !== "leased";
    const error = event.state === "done" ? null : event.state === "stopped" ? event.error ?? CHAT_HALTED_TEXT : event.error ?? (event.state === "interrupted" ? INTERRUPTED : "봇이 답을 끝내지 못했습니다.");
    await finishTurn(tx, thread, turn, {
      state: unsure ? "uncertain" : event.state === "interrupted" ? "failed" : event.state, text: event.text, activity: event.activity, error, model: event.model, ...(event.externalRef === undefined ? {} : { externalRef: event.externalRef }),
      ran: accepted && dispatch.state !== "leased",
    });
    if (event.state === "done") await this.chats.sendWaiting(tx, thread, turn);
    await tx.update(botRuns).set({
      state: event.state, endedAt: new Date(), attemptNo: event.attempt, reply: event.text, activity: event.activity, error, observedModel: event.model, turns: event.turns, costUsd: event.costUsd, usage: event.usage, cliVersion: event.cliVersion,
      apiKeySource: event.apiKeySource, rate: event.rate,
    }).where(run);
  }

  /** 도는 차례에 전한 일의 결과. 더한 말은 봇에게 적어 넣었을 때 채팅에 남고, 알 수 없으면 「보내지 못한 말」로 남는다. */
  async control(userId: string, deviceId: string, result: ControlResult): Promise<{ schemaVersion: 1 }> {
    await this.db.transaction(async (tx) => {
      let thread: ThreadRow;
      try { thread = await lockThread(tx, userId, result.threadId); } catch { return; }
      const own = and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, result.threadId), eq(chatSteers.requestId, result.requestId), eq(chatSteers.deviceId, deviceId));
      const [row] = await tx.select().from(chatSteers).where(own).limit(1);
      if (!row || ["written", "uncertain"].includes(row.state) || (row.state === "failed" && result.state === "failed")) return;
      const messageId = row.kind === "steer" && result.state !== "failed" ? newId("msg") : null;
      if (messageId) {
        const [turn] = await tx.select().from(chatTurns).where(oneTurn({ userId, threadId: result.threadId, id: row.turnId })).limit(1);
        const payload = row.payload as { text: string; attachments: ChatAttachment[]; activity?: ChatActivity };
        if (turn) await insertSteer(tx, thread, turn, {
          id: messageId, text: payload.text, attachments: payload.attachments, activity: payload.activity, delivered: result.state === "written",
          error: result.state === "uncertain" ? (result.error ?? "전해졌는지 알 수 없습니다.") : null,
        });
      }
      await tx.update(chatSteers).set({ state: result.state, error: result.error, messageId, payload: {}, updatedAt: new Date() }).where(own);
      await bump(tx, userId);
    });
    this.signals.notify(ChatSignals.thread(userId, result.threadId));
    return { schemaVersion: 1 };
  }

  /**
   * PC가 켜질 때 자기 일지와 견줄 목록. 앞서 꺼지며 처리했는지 알 수 없는 일은 여기서 정리한다:
   * 더한 말은 「알 수 없음」으로, 멈추기와 다시 대조하기는 되풀이해도 같으니 다시 전한다.
   */
  async open(userId: string, deviceId: string): Promise<ExecutionRunsResponse> {
    const sent = await this.db.select().from(chatSteers).where(and(eq(chatSteers.userId, userId), eq(chatSteers.deviceId, deviceId), eq(chatSteers.state, "sent")));
    for (const row of sent) {
      if (row.kind === "steer" || row.kind === "answer") await this.control(userId, deviceId, { threadId: row.threadId, requestId: row.requestId, state: "uncertain", error: "PC의 Relay가 다시 시작되어 전해졌는지 알 수 없습니다." });
      else await this.db.update(chatSteers).set({ state: "pending", updatedAt: new Date() }).where(and(eq(chatSteers.userId, userId), eq(chatSteers.threadId, row.threadId), eq(chatSteers.requestId, row.requestId), eq(chatSteers.state, "sent")));
    }
    const rows = await this.db.select().from(chatDispatch).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.deviceId, deviceId), inArray(chatDispatch.state, ["leased", "started", "held"])));
    return { schemaVersion: 1, items: rows.map((row) => ({ threadId: row.threadId, turnId: row.turnId, runId: row.runId, generation: row.generation, state: row.state as "leased" })) };
  }

  /** 전달과 예약이 채팅에 차례를 만든다. 같은 요청 번호면 이미 만든 차례를 돌려준다. */
  async openTurn(userId: string, deviceId: string, input: ExecutionOpenInput): Promise<ExecutionOpenResponse> {
    if (input.room) return this.rooms.scheduled(userId, deviceId, input);
    const hash = digestOf("open", input.kind, input.targetId, input.deliveryId, input.text);
    const result = await this.db.transaction(async (tx): Promise<ExecutionOpenResponse> => {
      await lockUser(tx, userId);
      const [known] = await tx.select().from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.requestId, input.requestId), sql`${chatTurns.kind} <> 'chat'`)).limit(1);
      if (known) return { schemaVersion: 1, threadId: known.threadId, turnId: known.id, runId: (await dispatchOf(tx, userId, known.threadId, known.id))!.runId, replayed: true };
      const bot = await botOf(tx, userId, input.botId);
      if (!bot) throw new RelayError("NOT_FOUND", "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다.", 3, 404);
      const engine = bot.engine as NativeBotEngine;
      const binding = (await bindingsOf(tx, userId, bot.id, deviceId)).find((item) => item.engine === engine);
      if (!binding?.available) throw new RelayError("CONFLICT", binding?.reason ?? `${NATIVE_BOT_ENGINE_LABELS[engine]}을(를) 쓸 수 없습니다.`, 2, 409);
      let thread: ThreadRow | null = null;
      if (input.threadId) {
        const [row] = await tx.select().from(chatThreads).where(oneThread({ userId, id: input.threadId })).for("update").limit(1);
        if (row && row.adapterId === input.adapterId && row.targetId === input.targetId && row.executionDeviceId === deviceId) thread = row;
      }
      if (thread) {
        const [busy] = await tx.select({ id: chatTurns.id }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, thread.id), inArray(chatTurns.state, ["preparing", "queued", "starting", "accepted", "uncertain"]))).limit(1);
        if (busy) throw turnBusy(busy.id);
      } else {
        const id = newId("cht"), at = new Date();
        await tx.insert(chatThreads).values({
          userId, id, adapterId: input.adapterId, targetId: input.targetId, targetName: bot.name, botId: bot.id, executionDeviceId: deviceId, agent: NATIVE_BOT_ENGINE_LABELS[engine], origin: input.kind, title: input.title, createdAt: at, updatedAt: at, lastMessageAt: at,
        });
        thread = await lockThread(tx, userId, id);
      }
      // 이어 가는 예약·전달만 앞 대화를 잇는다. 봇의 에이전트를 바꿨거나 계정이 달라졌으면 사람이 확인할 수 없으므로 앞 대화를 싣지 않는다.
      const session = await currentSession(tx, userId, thread.id);
      const same = input.keep && Boolean(session) && session!.engine === engine && session!.accountScope === binding.accountScope && (session!.botId ?? bot.id) === bot.id && session!.workScope === "";
      const resume = same && session!.verified && Boolean(binding.accountScope) && session!.workspaceScope === binding.workspaceScope && session!.deviceId === deviceId && session!.contextEpoch === thread.contextEpoch;
      const policy: ContextPolicy = same ? thread.contextPolicy : { ...thread.contextPolicy, alone: true };
      const reserved = await reserveTurn(tx, thread, {
        requestId: input.requestId, requestHash: hash, kind: input.kind, deliveryId: input.deliveryId, engine, source: (thread.activeEngine ?? null) as NativeBotEngine | null, model: thread.model, effort: thread.effort as NativeBotEffort | null,
        text: input.text, attachments: [], epoch: thread.contextEpoch, startId: thread.contextStartId, policy, session: resume ? { key: session!.id, resume: true } : { key: newId("ses"), resume: false }, policyDigest: binding.policyDigest,
        bot: { id: bot.id, name: bot.name }, occurrence: input.kind === "schedule" && input.schedule ? { scheduleId: input.schedule.id, plannedAt: new Date(input.schedule.plannedAt) } : null,
      });
      await bump(tx, userId);
      return { schemaVersion: 1, threadId: thread.id, turnId: reserved.turnId, runId: reserved.runId, replayed: false };
    });
    this.signals.notify(ChatSignals.device(userId, deviceId), ChatSignals.thread(userId, result.threadId));
    return result;
  }
}
