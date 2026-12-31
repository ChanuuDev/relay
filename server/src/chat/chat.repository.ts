import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  CHAT_LIVE_TURN_STATES, CHAT_ROUTING_VERSION, HANDOFF_WINDOW_BYTES, HANDOFF_WINDOW_ROWS, NATIVE_BOT_ENGINE_LABELS, RelayError, targetUnsupported, buildContext, chatPreviewOf,
  type BotEngineBinding, type BuiltContext, type ChatAttachment, type ChatBotSetting, type ChatBotTarget, type ChatHandoffNote, type ChatMessage, type ChatOrigin, type ChatPendingTurn, type ChatSpace, type ChatSpaceBrief, type ChatThread, type ContextMessage,
  type ExecutionEngine, type HandoffMode, type HandoffScope, type NativeBotEffort, type NativeBotEngine, type SessionReport, type TurnKind,
} from "@relay/core";
import { schema, type Db } from "../db/database.js";
import type { ContextPolicy } from "../db/chat-schema.js";
import { noteEnded } from "../notify/notify.repository.js";

const { botDeviceBindings, botRuns, chatAgentSessions, chatDispatch, chatHandoffs, chatMessages, chatMeta, chatSpaceBots, chatSpaces, chatSteers, chatThreads, chatTurns, nativeBots } = schema;

export type ThreadRow = typeof chatThreads.$inferSelect;
export type TurnRow = typeof chatTurns.$inferSelect;
export type MessageRow = typeof chatMessages.$inferSelect;
export type RunRow = typeof botRuns.$inferSelect;
export type DispatchRow = typeof chatDispatch.$inferSelect;
export type SessionRow = typeof chatAgentSessions.$inferSelect;
export type BotRow = typeof nativeBots.$inferSelect;
export type SpaceRow = typeof chatSpaces.$inferSelect;

export const NATIVE_ADAPTER = "native";
/** 봇이 있는 PC가 아직 이 말을 집어 가지 않았을 때 보이는 까닭. PC가 집어 가면 그 PC의 진행이 대신한다. */
export const WAITING_PC = "이 봇이 있는 PC가 받기를 기다리는 중입니다.";

export const digestOf = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const newId = (prefix: string) => `${prefix}_${randomUUID()}`;
export const nativeBotId = (targetId: string) => (targetId.startsWith(`${NATIVE_ADAPTER}:`) ? targetId.slice(NATIVE_ADAPTER.length + 1) : targetId);
const live = [...CHAT_LIVE_TURN_STATES];
const nativeEngine = (engine: string | null): NativeBotEngine | null => (engine && engine !== "external" ? engine as NativeBotEngine : null);

export const notFound = (what = "채팅") => new RelayError("NOT_FOUND", `${what}을 찾을 수 없습니다.`, 3, 404);

/** 에이전트를 바꿀 수 있는 채팅인가: 사용자가 Relay 봇과 직접 연 채팅. 예약·전달과 다른 앱의 봇은 답을 돌려줄 곳이 정해져 있다. */
export const switchable = (thread: Pick<ThreadRow, "adapterId" | "origin">) => thread.adapterId === NATIVE_ADAPTER && thread.origin === "manual";

export function pendingOf(turn: TurnRow, runId: string): ChatPendingTurn {
  return { turnId: turn.id, runId, requestId: turn.requestId, state: turn.state as ChatPendingTurn["state"], engine: nativeEngine(turn.targetEngine), ...(turn.botId ? { botId: turn.botId, botName: turn.botName } : {}) };
}

export function threadView(row: ThreadRow, extra: { pending?: ChatPendingTurn | null; asking?: boolean; stopped?: boolean } = {}): ChatThread {
  return {
    id: row.id, adapterId: row.adapterId, targetId: row.targetId, targetName: row.targetName, agent: row.agent, title: row.title, state: row.state as ChatThread["state"], preview: row.preview,
    externalRef: row.externalRef, error: row.error, messageCount: row.messageCount, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), lastMessageAt: row.lastMessageAt.getTime(),
    ...(row.model ? { model: row.model } : {}), ...(row.effort ? { effort: row.effort as NativeBotEffort } : {}), ...(extra.asking ? { asking: true } : {}), ...(extra.stopped && row.state === "idle" ? { stopped: true } : {}),
    ...(switchable(row) ? { routingVersion: CHAT_ROUTING_VERSION } : {}), routeVersion: row.routeVersion, activeEngine: nativeEngine(row.activeEngine), origin: row.origin as ChatOrigin,
    pendingTurn: extra.pending ?? null, deviceId: row.executionDeviceId, ...(row.spaceId ? { spaceId: row.spaceId } : {}),
  };
}

/** 새 세션이 실제로 받아들인 앞 대화의 집계(차례마다). 넘긴 글은 저장하지 않는다. */
export async function handoffsOf(db: Db, userId: string, threadId: string): Promise<Map<string, ChatHandoffNote>> {
  const rows = await db.select().from(chatHandoffs).where(and(eq(chatHandoffs.userId, userId), eq(chatHandoffs.threadId, threadId), isNotNull(chatHandoffs.consumedAt)));
  return new Map(rows.map((row) => [row.turnId, { mode: row.mode as HandoffMode, included: row.includedIds.length, chars: row.charCount, excluded: row.omitted }]));
}

export function messageView(row: MessageRow, handoff?: ChatHandoffNote): ChatMessage {
  return {
    id: row.id, threadId: row.threadId, seq: row.seq, role: row.role as ChatMessage["role"], state: row.state as ChatMessage["state"], text: row.body, attachments: row.attachments, activity: row.activity, error: row.error,
    createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), ...(row.turnId ? { turnId: row.turnId } : {}),
    ...(row.role === "assistant" ? { engine: nativeEngine(row.engine), observedModel: row.observedModel, switchedFrom: nativeEngine(row.switchedFrom), ...(handoff ? { handoff } : {}) } : {}), ...(row.pinned ? { pinned: true } : {}),
    ...(row.role === "assistant" && row.botId ? { botId: row.botId, botName: row.botName, ...(row.switchedBot ? { switchedBot: row.switchedBot } : {}) } : {}),
    ...(row.role === "user" && !row.delivered ? { delivered: false } : {}),
  };
}

/** 채팅 한 줄을 잠근다. 채팅을 바꾸는 일은 모두 이 잠금부터 잡아 순서가 엇갈리지 않는다(채팅 → 실행권 → 실행 → 저장 번호). */
export async function lockThread(tx: Db, userId: string, id: string): Promise<ThreadRow> {
  const [row] = await tx.select().from(chatThreads).where(and(eq(chatThreads.userId, userId), eq(chatThreads.id, id))).for("update").limit(1);
  if (!row) throw notFound();
  return row;
}

/** 잠근 채팅과 그 실행 기록을 지운다. 전달 기록에서 가리키는 실행은 답과 진행 과정만 비운다. */
export async function deleteThreads(tx: Db, userId: string, ids: string[]) {
  if (!ids.length) return;
  await tx.delete(chatThreads).where(and(eq(chatThreads.userId, userId), inArray(chatThreads.id, ids)));
  const runs = and(eq(botRuns.userId, userId), inArray(botRuns.threadId, ids));
  await tx.delete(botRuns).where(and(runs, isNull(botRuns.deliveryId)));
  await tx.update(botRuns).set({ reply: null, activity: null }).where(runs);
}

export async function revisionOf(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ revision: chatMeta.revision }).from(chatMeta).where(eq(chatMeta.userId, userId)).limit(1);
  return row?.revision ?? 0;
}

/** 저장 번호를 올린다. 사용자 한 명의 채팅이 모두 이 줄을 지나므로 트랜잭션의 마지막에 부른다. */
export async function bump(tx: Db, userId: string): Promise<number> {
  const [row] = await tx.insert(chatMeta).values({ userId, revision: 1 }).onConflictDoUpdate({ target: chatMeta.userId, set: { revision: sql`${chatMeta.revision} + 1` } }).returning({ revision: chatMeta.revision });
  return row!.revision;
}

export async function liveTurn(db: Db, userId: string, threadId: string): Promise<TurnRow | null> {
  const [row] = await db.select().from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, threadId), inArray(chatTurns.state, live))).limit(1);
  return row ?? null;
}

/** 마지막 차례를 사람이 멈춘 채팅. threadId를 주면 그 채팅만 본다. */
export async function stoppedThreads(db: Db, userId: string, threadId?: string): Promise<Set<string>> {
  const rows = await db.select({ id: chatTurns.threadId }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.state, "stopped"), isNull(chatTurns.roomId), ...(threadId ? [eq(chatTurns.threadId, threadId)] : []),
    sql`NOT EXISTS (SELECT 1 FROM chat_turns later WHERE later.user_id = ${chatTurns.userId} AND later.thread_id = ${chatTurns.threadId} AND later.created_at > ${chatTurns.createdAt})`));
  return new Set(rows.map((row) => row.id));
}

export async function dispatchOf(db: Db, userId: string, threadId: string, turnId: string): Promise<DispatchRow | null> {
  const [row] = await db.select().from(chatDispatch).where(and(eq(chatDispatch.userId, userId), eq(chatDispatch.threadId, threadId), eq(chatDispatch.turnId, turnId))).limit(1);
  return row ?? null;
}

export async function messagesOf(db: Db, userId: string, threadId: string): Promise<MessageRow[]> {
  return db.select().from(chatMessages).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId))).orderBy(chatMessages.seq);
}

export async function messagesById(db: Db, userId: string, threadId: string, ids: readonly string[]): Promise<MessageRow[]> {
  if (!ids.length) return [];
  return db.select().from(chatMessages).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId), inArray(chatMessages.id, [...ids]))).orderBy(chatMessages.seq);
}

export async function botOf(db: Db, userId: string, botId: string): Promise<BotRow | null> {
  const [row] = await db.select().from(nativeBots).where(and(eq(nativeBots.userId, userId), eq(nativeBots.id, botId), isNull(nativeBots.deletedAt))).limit(1);
  return row ?? null;
}

/** 여러 PC에 중복 등록된 봇은 기존 실행 위치를 우선하고, 불분명하면 임의로 고르지 않는다. */
export async function botDevice(db: Db, userId: string, botId: string, preferred: string | null): Promise<string> {
  const rows = await db.select({ id: botDeviceBindings.deviceId }).from(botDeviceBindings)
    .where(and(eq(botDeviceBindings.userId, userId), eq(botDeviceBindings.botId, botId)));
  if (preferred && rows.some((row) => row.id === preferred)) return preferred;
  if (rows.length === 1) return rows[0]!.id;
  throw targetUnsupported(rows.length ? "같은 봇이 여러 PC에 등록되어 실행 위치를 확인할 수 없습니다." : "봇이 등록된 PC를 찾을 수 없습니다.");
}

export async function bindingsOf(db: Db, userId: string, botId: string, deviceId: string): Promise<BotEngineBinding[]> {
  const [row] = await db.select({ engines: botDeviceBindings.engines }).from(botDeviceBindings)
    .where(and(eq(botDeviceBindings.userId, userId), eq(botDeviceBindings.botId, botId), eq(botDeviceBindings.deviceId, deviceId))).limit(1);
  return row?.engines ?? [];
}

// ── 스페이스 ─────────────────────────────────────────────

export async function spaceOf(db: Db, userId: string, id: string): Promise<SpaceRow | null> {
  const [row] = await db.select().from(chatSpaces).where(and(eq(chatSpaces.userId, userId), eq(chatSpaces.id, id))).limit(1);
  return row ?? null;
}

/** 스페이스에 배치한 봇의 ID(배치한 순서). */
export async function placedIn(db: Db, userId: string, spaceId: string): Promise<string[]> {
  const rows = await db.select({ botId: chatSpaceBots.botId }).from(chatSpaceBots).where(and(eq(chatSpaceBots.userId, userId), eq(chatSpaceBots.spaceId, spaceId))).orderBy(asc(chatSpaceBots.position), asc(chatSpaceBots.createdAt), asc(chatSpaceBots.botId));
  return rows.map((row) => row.botId);
}

/** 세션을 이어도 되는 자리인지 가르는 값. 스페이스와 그 작업 디렉토리가 같아야 같은 세션을 잇는다. 스페이스 밖의 채팅은 빈 값이다. */
export const workScopeOf = (space: Pick<SpaceRow, "id" | "workDir"> | null): string => (space ? digestOf("space", space.id, space.workDir ?? "").slice(0, 32) : "");

/** 화면이 이미지를 다시 읽을지 가리는 값. 이미지가 같으면 같다. */
export const spaceImageVersion = (image: string): string => digestOf("space-image", image).slice(0, 24);

export const spaceBrief = (row: SpaceRow): ChatSpaceBrief => ({ id: row.id, name: row.name, version: row.version, workDir: row.workDir, workDirName: row.workDirName });

/** 스페이스들을 배치된 봇과 채팅 수까지 붙여 화면에 보일 꼴로 만든다. */
export async function spaceViews(db: Db, userId: string, rows: readonly SpaceRow[]): Promise<ChatSpace[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placed = await db.select({ spaceId: chatSpaceBots.spaceId, botId: chatSpaceBots.botId, bot: nativeBots }).from(chatSpaceBots)
    .leftJoin(nativeBots, and(eq(nativeBots.userId, chatSpaceBots.userId), eq(nativeBots.id, chatSpaceBots.botId)))
    .where(and(eq(chatSpaceBots.userId, userId), inArray(chatSpaceBots.spaceId, ids))).orderBy(asc(chatSpaceBots.position), asc(chatSpaceBots.createdAt), asc(chatSpaceBots.botId));
  const bound = await db.select({ botId: botDeviceBindings.botId, deviceId: botDeviceBindings.deviceId }).from(botDeviceBindings).where(eq(botDeviceBindings.userId, userId));
  const registered = new Set(bound.map((row) => row.botId));
  const on = new Set(bound.map((row) => `${row.deviceId}\n${row.botId}`));
  const counts = await db.select({ spaceId: chatThreads.spaceId, n: sql<number>`count(*)::int` }).from(chatThreads).where(and(eq(chatThreads.userId, userId), inArray(chatThreads.spaceId, ids), isNull(chatThreads.roomId))).groupBy(chatThreads.spaceId);
  const chats = new Map(counts.map((row) => [row.spaceId, row.n]));
  return rows.map((row) => ({
    id: row.id, name: row.name, deviceId: row.executionDeviceId, workDir: row.workDir, workDirName: row.workDirName, version: row.version,
    bots: placed.filter((item) => item.spaceId === row.id).map(({ botId, bot }) => {
      const missing = !bot || Boolean(bot.deletedAt) || !(row.workDir ? on.has(`${row.executionDeviceId}\n${botId}`) : registered.has(botId));
      return { botId, name: bot?.name ?? "지워진 봇", description: bot?.description ?? "", engine: (bot?.engine ?? "claude") as NativeBotEngine, enabled: bot?.enabled ?? false, ...(missing ? { missing: true } : {}) };
    }),
    chats: chats.get(row.id) ?? 0, ...(row.image ? { image: spaceImageVersion(row.image) } : {}), createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
  }));
}

/**
 * 스페이스에서 고를 수 있는 봇과 봇마다 쓸 수 있는 에이전트. threadId를 주면 그 채팅에서 봇이 마지막으로 받아들인 설정(last)을 함께 준다.
 * 지워졌거나 실행 PC에 없는 봇도 목록에는 남긴다(보낼 수 없는 까닭을 보인다).
 */
export async function botTargetsOf(db: Db, userId: string, space: SpaceRow, threadId: string | null): Promise<ChatBotTarget[]> {
  const ids = await placedIn(db, userId, space.id);
  if (!ids.length) return [];
  const bots = new Map((await db.select().from(nativeBots).where(and(eq(nativeBots.userId, userId), inArray(nativeBots.id, ids)))).map((row) => [row.id, row]));
  const rows = await db.select().from(botDeviceBindings).where(and(
    eq(botDeviceBindings.userId, userId), inArray(botDeviceBindings.botId, ids),
    space.workDir ? eq(botDeviceBindings.deviceId, space.executionDeviceId) : undefined,
  ));
  const bindings = new Map<string, BotEngineBinding[]>();
  for (const row of rows) {
    if (!bindings.has(row.botId) || row.deviceId === space.executionDeviceId) bindings.set(row.botId, row.engines);
  }
  const last = new Map<string, ChatBotSetting>();
  if (threadId) {
    const turns = await db.select({ botId: chatTurns.botId, engine: chatTurns.targetEngine, model: chatTurns.requestedModel, effort: chatTurns.effort }).from(chatTurns)
      .where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, threadId), isNotNull(chatTurns.acceptedAt), isNotNull(chatTurns.botId))).orderBy(desc(chatTurns.acceptedAt));
    for (const turn of turns) if (!last.has(turn.botId!) && nativeEngine(turn.engine)) last.set(turn.botId!, { engine: turn.engine as NativeBotEngine, model: turn.model, effort: turn.effort as NativeBotEffort | null });
  }
  return ids.map((botId): ChatBotTarget => {
    const bot = bots.get(botId), engines = bindings.get(botId);
    const gone = !bot || Boolean(bot.deletedAt);
    const choices = gone ? [] : (engines ?? []).map(({ engine, available, reason, live, canAsk, accountStatus }) => ({ engine, available, ...(reason ? { reason } : {}), live, canAsk, accountStatus }));
    const reason = gone ? "지워진 봇입니다. 배치에서 빼거나 다른 봇을 골라 주세요." : !engines ? "이 스페이스의 PC에 없는 봇입니다. 그 PC에서 Relay를 켠 뒤 다시 확인해 주세요." : !bot.enabled ? "꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요."
      : !choices.some((item) => item.available) ? "지금 쓸 수 있는 에이전트가 없습니다." : null;
    return {
      botId, name: bot?.name ?? "지워진 봇", description: bot?.description ?? "",
      defaults: { engine: (bot?.engine ?? "claude") as NativeBotEngine, model: bot?.model ?? null, effort: (bot?.effort ?? null) as NativeBotEffort | null },
      last: last.get(botId) ?? null, choices, available: !reason, ...(reason ? { reason } : {}),
    };
  });
}

export async function currentSession(db: Db, userId: string, threadId: string): Promise<SessionRow | null> {
  const [row] = await db.select().from(chatAgentSessions).where(and(eq(chatAgentSessions.userId, userId), eq(chatAgentSessions.threadId, threadId), isNull(chatAgentSessions.retiredAt))).limit(1);
  return row ?? null;
}

const contextMessage = (row: MessageRow): ContextMessage => ({
  id: row.id, seq: row.seq, role: row.role as "user", text: row.body, state: row.state as "done", engine: nativeEngine(row.engine), createdAt: row.createdAt.getTime(), pinned: row.pinned, delivered: row.delivered,
  attachments: row.attachments, activity: row.activity,
});

/** 발췌의 범위. startId는 이 말부터만 넘길 수 있다는 경계, before는 이번 요청의 첫 말(그 앞까지만 본다), skip은 다시 보내는 말이라 앞 대화에서 뺄 말이다. */
export type ContextRange = { startId: string | null; beforeSeq: number; skip: readonly string[]; scope: HandoffScope };

/**
 * 넘길 앞 대화를 만든다. 저장소에서 최근 말만 읽되(수와 바이트로 자른다) 첫 요청과 고정한 말은 따로 읽는다.
 * 미리보기·접수·실행이 같은 함수를 부르므로, 같은 기록이면 늘 같은 글이 나온다.
 */
export async function readContext(db: Db, userId: string, threadId: string, range: ContextRange): Promise<BuiltContext> {
  const own = and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId));
  const seqOf = async (id: string | null) => {
    if (!id) return 0;
    const [row] = await db.select({ seq: chatMessages.seq }).from(chatMessages).where(and(own, eq(chatMessages.id, id))).limit(1);
    return row?.seq ?? Number.MAX_SAFE_INTEGER;
  };
  const { scope } = range;
  // 「이 말부터」는 사용자가 범위를 새로 정한 것이라 앞서 정한 경계보다 먼저다.
  const start = await seqOf(scope.mode === "from" ? scope.fromMessageId : range.startId);
  const skip = range.skip.length ? sql`AND ${chatMessages.id} NOT IN (${sql.join(range.skip.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const inside = sql`${chatMessages.userId} = ${userId} AND ${chatMessages.threadId} = ${threadId} AND ${chatMessages.seq} >= ${start} AND ${chatMessages.seq} < ${range.beforeSeq} ${skip}`;
  const [counts] = await db.select({ inside: sql<number>`count(*) FILTER (WHERE ${chatMessages.seq} >= ${start})::int`, outside: sql<number>`count(*) FILTER (WHERE ${chatMessages.seq} < ${start})::int` })
    .from(chatMessages).where(sql`${chatMessages.userId} = ${userId} AND ${chatMessages.threadId} = ${threadId} AND ${chatMessages.seq} < ${range.beforeSeq} ${skip}`);
  if (scope.mode === "none" || !counts!.inside) return buildContext([], "none", { outside: counts!.outside + counts!.inside });
  const recent = await db.select().from(chatMessages).where(inside).orderBy(desc(chatMessages.seq)).limit(HANDOFF_WINDOW_ROWS);
  const kept: MessageRow[] = [];
  let bytes = 0;
  for (const row of recent) {
    bytes += Buffer.byteLength(row.body);
    if (kept.length && bytes > HANDOFF_WINDOW_BYTES) break;
    kept.push(row);
  }
  const [first] = await db.select().from(chatMessages).where(sql`${inside} AND ${chatMessages.role} = 'user' AND ${chatMessages.delivered}`).orderBy(chatMessages.seq).limit(1);
  const pins = await db.select().from(chatMessages).where(sql`${inside} AND ${chatMessages.pinned}`).orderBy(chatMessages.seq).limit(64);
  const edge = scope.mode === "from" ? await messagesById(db, userId, threadId, [scope.fromMessageId]) : [];
  const rows = new Map([...kept, ...(first ? [first] : []), ...pins, ...edge].map((row) => [row.id, row]));
  return buildContext([...rows.values()].map(contextMessage), scope.mode, { ...(scope.mode === "from" ? { fromId: scope.fromMessageId } : {}), outside: counts!.outside, dropped: counts!.inside - [...rows.keys()].length });
}

export type ReserveInput = {
  requestId: string; requestHash: string; kind: TurnKind; deliveryId: string | null;
  engine: ExecutionEngine; source: NativeBotEngine | null; model: string | null; effort: NativeBotEffort | null;
  text: string; attachments: ChatAttachment[]; messageId?: string;
  /** 다시 보내는 말들. 있으면 새 말을 만들지 않고 이 말들을 다시 보낸다. */
  inputs?: readonly MessageRow[]; retryOf?: string | null;
  epoch: number; startId: string | null; policy: ContextPolicy;
  session: { key: string; resume: boolean } | null; policyDigest: string | null;
  /** 말을 받을 봇과 그 앞의 봇(봇이 바뀔 때만). 없으면 채팅의 봇이다. */
  bot?: { id: string; name: string } | null; sourceBot?: { id: string; name: string } | null;
  /** 예약이 제때 스스로 돈 회차. */
  occurrence?: { scheduleId: string; plannedAt: Date } | null;
  /** 이 차례를 접수할 때의 스페이스와 작업 디렉토리. */
  space?: { id: string; workDir: string | null; workScope: string } | null;
  handoff?: { mode: HandoffScope["mode"]; built: BuiltContext; policyVersion: number; digest: string; consented: boolean } | null;
  /** 대화방의 차례면 그 방과 안건, 봇에게 말 앞에 붙여 줄 방의 사정. */
  room?: { id: string; agendaId: string | null; preface: string } | null;
};

/** 차례 하나를 접수한다: 내 말, 빈 답, 차례, 인계 기록, 실행, 실행권을 한 트랜잭션에서 만든다. 저장 번호는 부르는 쪽이 올린다. */
export async function reserveTurn(tx: Db, thread: ThreadRow, input: ReserveInput): Promise<{ turnId: string; runId: string; replyId: string; messageId: string }> {
  const { userId, id: threadId } = thread;
  const at = new Date();
  const turnId = newId("trn"), replyId = newId("msg"), runId = `run_${randomUUID().replace(/-/g, "")}`;
  const messageId = input.inputs?.length ? input.inputs[0]!.id : input.messageId ?? newId("msg");
  const inputIds = input.inputs?.length ? input.inputs.map((row) => row.id) : [messageId];
  await tx.insert(chatTurns).values({
    userId, threadId, id: turnId, requestId: input.requestId, requestHash: input.requestHash, kind: input.kind, deliveryId: input.deliveryId, inputIds, replyId, retryOf: input.retryOf ?? null,
    sourceEngine: input.source, targetEngine: input.engine, requestedModel: input.model, effort: input.effort, expectedVersion: thread.routeVersion, contextEpoch: input.epoch,
    contextStartId: input.startId, contextPolicy: input.policy, state: "queued", createdAt: at,
    botId: input.bot?.id ?? null, botName: input.bot?.name ?? null, sourceBotId: input.sourceBot?.id ?? null, sourceBotName: input.sourceBot?.name ?? null,
    spaceId: input.space?.id ?? null, workDir: input.space?.workDir ?? null, workScope: input.space?.workScope ?? "",
    scheduleId: input.occurrence?.scheduleId ?? null, plannedAt: input.occurrence?.plannedAt ?? null,
    roomId: input.room?.id ?? null, agendaId: input.room?.agendaId ?? null, preface: input.room?.preface ?? null,
  });
  let seq = thread.nextSeq, added = 1;
  if (!input.inputs?.length) {
    await tx.insert(chatMessages).values({ userId, threadId, id: messageId, seq, turnId, role: "user", state: "done", body: input.text, attachments: input.attachments, delivered: false, createdAt: at, updatedAt: at });
    seq += 1; added += 1;
  }
  await tx.insert(chatMessages).values({
    userId, threadId, id: replyId, seq, turnId, role: "assistant", state: "working", body: "", engine: input.engine, activity: { tools: 0, notes: [], errors: [], steps: [], queued: true, waiting: WAITING_PC }, createdAt: at, updatedAt: at,
    botId: input.bot?.id ?? null, botName: input.bot?.name ?? null,
  });
  if (input.handoff) await tx.insert(chatHandoffs).values({
    userId, threadId, turnId, mode: input.handoff.mode, sourceEpoch: thread.contextEpoch, boundaryMessageId: input.handoff.built.startId, includedIds: input.handoff.built.includedIds, omitted: input.handoff.built.excluded,
    charCount: input.handoff.built.charCount, policyVersion: input.handoff.policyVersion, digest: input.handoff.digest, consentAt: input.handoff.consented ? at : null,
  });
  await tx.insert(botRuns).values({
    userId, id: runId, botId: input.bot?.id ?? thread.botId, deviceId: thread.executionDeviceId, kind: input.kind, threadId, turnId, deliveryId: input.deliveryId, engine: input.engine,
    sessionKey: input.session?.key ?? null, resume: input.session?.resume ?? false, state: "queued", policyDigest: input.policyDigest, preparedAt: at, queuedAt: at,
  });
  await tx.insert(chatDispatch).values({ userId, threadId, turnId, deviceId: thread.executionDeviceId, runId, state: "ready", createdAt: at });
  await tx.update(chatThreads).set({
    state: "working", error: null, routeVersion: thread.routeVersion + 1, nextSeq: seq + 1, messageCount: thread.messageCount + added, updatedAt: at, lastMessageAt: at,
    ...(input.inputs?.length ? {} : { preview: chatPreviewOf(input.text, input.attachments) }),
  }).where(and(eq(chatThreads.userId, userId), eq(chatThreads.id, threadId)));
  return { turnId, runId, replyId, messageId };
}

export const oneTurn = (turn: Pick<TurnRow, "userId" | "threadId" | "id">) => and(eq(chatTurns.userId, turn.userId), eq(chatTurns.threadId, turn.threadId), eq(chatTurns.id, turn.id));
export const oneThread = (thread: Pick<ThreadRow, "userId" | "id">) => and(eq(chatThreads.userId, thread.userId), eq(chatThreads.id, thread.id));
export const oneMessage = (turn: Pick<TurnRow, "userId" | "threadId">, id: string) => and(eq(chatMessages.userId, turn.userId), eq(chatMessages.threadId, turn.threadId), eq(chatMessages.id, id));

/** 이 차례가 쓴 세션을 채팅의 지금 세션으로 삼는다. 다른 세션이 지금 것이면 먼저 물린다. */
export async function attachSession(tx: Db, turn: TurnRow, deviceId: string, session: SessionReport, at = new Date()) {
  const current = await currentSession(tx, turn.userId, turn.threadId);
  const verified = session.verified && session.accountScope !== null;
  const values = { accountScope: session.accountScope, workspaceScope: session.workspaceScope, contextEpoch: turn.contextEpoch, lastAcceptedTurnId: turn.id, verified, botId: turn.botId, workScope: turn.workScope };
  const own = (id: string) => and(eq(chatAgentSessions.userId, turn.userId), eq(chatAgentSessions.threadId, turn.threadId), eq(chatAgentSessions.id, id));
  if (current?.id === session.key) { await tx.update(chatAgentSessions).set(values).where(own(current.id)); return; }
  if (current) await tx.update(chatAgentSessions).set({ retiredAt: at }).where(own(current.id));
  await tx.insert(chatAgentSessions).values({ userId: turn.userId, threadId: turn.threadId, id: session.key, engine: turn.targetEngine, deviceId, ...values, createdAt: at })
    .onConflictDoUpdate({ target: [chatAgentSessions.userId, chatAgentSessions.threadId, chatAgentSessions.id], set: { ...values, retiredAt: null } });
}

/**
 * 대상이 이 말을 받아들였다. 채팅의 에이전트·세션·공유 범위를 바꾸는 유일한 곳이며, 한 차례에 한 번만 된다(이미 받아들였으면 false).
 * 이보다 먼저 실패하면 채팅은 앞의 에이전트 그대로다.
 */
export async function acceptTurn(tx: Db, thread: ThreadRow, turn: TurnRow, deviceId: string, report: { model: string | null; session: SessionReport | null }): Promise<boolean> {
  const { userId, threadId } = turn;
  // 받아들인 시각은 채팅 안에서 늘 앞으로만 간다. 시계가 뒤로 가도 차례의 순서가 바뀌지 않는다.
  const changed = await tx.update(chatTurns).set({
    state: "accepted", observedModel: report.model,
    acceptedAt: sql`GREATEST(now(), (SELECT max(t.accepted_at) + interval '1 microsecond' FROM chat_turns t WHERE t.user_id = ${userId} AND t.thread_id = ${threadId}))`,
  }).where(and(oneTurn(turn), inArray(chatTurns.state, ["starting", "uncertain"]), isNull(chatTurns.acceptedAt))).returning({ id: chatTurns.id });
  if (!changed.length) return false;
  const native = nativeEngine(turn.targetEngine), switched = native && turn.sourceEngine && turn.sourceEngine !== native ? turn.sourceEngine : null;
  if (report.session) await attachSession(tx, turn, deviceId, report.session);
  await tx.update(chatMessages).set({ delivered: true, error: null }).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId), inArray(chatMessages.id, turn.inputIds)));
  // 봇이 바뀐 것도 새 봇이 말을 받아들였을 때만 채팅에 남는다.
  const moved = Boolean(turn.botId && turn.sourceBotId && turn.sourceBotId !== turn.botId);
  await tx.update(chatMessages).set({ switchedFrom: switched, observedModel: report.model, ...(moved ? { switchedBot: turn.sourceBotName ?? "" } : {}) }).where(oneMessage(turn, turn.replyId));
  await tx.update(chatHandoffs).set({ consumedAt: new Date() }).where(and(eq(chatHandoffs.userId, userId), eq(chatHandoffs.threadId, threadId), eq(chatHandoffs.turnId, turn.id)));
  // 요청을 보낸 화면의 기능은 이 차례에서만 유효하다.
  const { alone: _alone, memoLinks: _memoLinks, ...policy } = turn.contextPolicy;
  const next = {
    contextEpoch: turn.contextEpoch, contextStartId: turn.contextStartId, contextPolicy: policy,
    ...(native ? { activeEngine: native, agent: NATIVE_BOT_ENGINE_LABELS[native], model: turn.requestedModel, effort: turn.effort } : {}),
    ...(report.session ? { activeSessionKey: report.session.key } : {}),
    ...(native && turn.botId && turn.botId !== thread.botId ? { executionDeviceId: deviceId, botId: turn.botId, targetId: `${NATIVE_ADAPTER}:${turn.botId}`, targetName: turn.botName ?? thread.targetName } : {}),
  };
  await tx.update(chatThreads).set(next).where(oneThread(thread));
  Object.assign(thread, next);
  return true;
}

/** 현재 차례가 끝나기를 기다리는 사용자 메시지. 실행에 전달된 말과 구분한다. */
export const waitingMessages = (turn: TurnRow) => and(eq(chatMessages.userId, turn.userId), eq(chatMessages.threadId, turn.threadId),
  eq(chatMessages.turnId, turn.id), eq(chatMessages.role, "user"), eq(chatMessages.state, "working"), eq(chatMessages.delivered, false));

export type Ending = {
  state: "done" | "failed" | "stopped" | "uncertain"; text?: string; activity?: MessageRow["activity"]; error: string | null; model?: string | null; externalRef?: Record<string, unknown> | null;
  /** 실행기가 이 말을 받아들인 적이 있는지. 시작도 못 한 예약 회차를 가리는 데 쓴다. */
  ran?: boolean;
};

/** 차례를 끝낸다(uncertain이면 사람이 확인할 때까지 붙잡아 둔다). 답·차례·채팅·실행권을 함께 바꾸고, 끝이 정해졌으면 알림 한 건을 같은 트랜잭션에 남긴다. */
export async function finishTurn(tx: Db, thread: ThreadRow, turn: TurnRow, ending: Ending) {
  const at = new Date(), held = ending.state === "uncertain";
  await tx.update(chatTurns).set({ state: ending.state, error: ending.error, endedAt: held ? null : at, ...(ending.model ? { observedModel: ending.model } : {}) }).where(oneTurn(turn));
  await tx.update(chatMessages).set({
    state: ending.state === "done" ? "done" : "failed", error: ending.error, updatedAt: at, ...(ending.text === undefined ? {} : { body: ending.text }),
    ...(ending.activity === undefined ? { activity: sql`${chatMessages.activity} - 'queued' - 'waiting' - 'open' - 'asks'` } : { activity: ending.activity }), ...(ending.model ? { observedModel: ending.model } : {}),
  }).where(oneMessage(turn, turn.replyId));
  await tx.update(chatDispatch).set({ state: held ? "held" : "settled", leaseUntil: null }).where(and(eq(chatDispatch.userId, turn.userId), eq(chatDispatch.threadId, turn.threadId), eq(chatDispatch.turnId, turn.id)));
  await tx.update(chatSteers).set({ state: "failed", error: "답이 방금 끝났습니다. 다시 보내 주세요.", updatedAt: at })
    .where(and(eq(chatSteers.userId, turn.userId), eq(chatSteers.threadId, turn.threadId), eq(chatSteers.turnId, turn.id), eq(chatSteers.state, "pending")));
  if (ending.state !== "done") await tx.update(chatMessages).set({ state: "failed", error: "앞선 작업이 완료되지 않아 전송하지 않았습니다.", updatedAt: at }).where(waitingMessages(turn));
  const preview = ending.state === "done" && ending.text ? { preview: chatPreviewOf(ending.text) } : {};
  await tx.update(chatThreads).set({
    state: ending.state === "failed" || held ? "failed" : "idle", error: ending.state === "failed" || held ? ending.error : null, updatedAt: at, lastMessageAt: at, ...preview,
    ...(ending.externalRef === undefined ? {} : { externalRef: ending.externalRef }),
  }).where(oneThread(thread));
  if (ending.state !== "uncertain") await noteEnded(tx, thread, turn, { state: ending.state, error: ending.error, ran: ending.ran });
}

/** 도는 차례에 더한 말을 기다리는 답 앞에 끼운다. */
export async function insertSteer(tx: Db, thread: ThreadRow, turn: TurnRow, input: { id: string; text: string; attachments: ChatAttachment[]; activity?: MessageRow["activity"]; delivered: boolean; error?: string | null }) {
  const { userId, threadId } = turn, at = new Date();
  const [reply] = await tx.select({ seq: chatMessages.seq }).from(chatMessages).where(oneMessage(turn, turn.replyId)).limit(1);
  if (!reply) return;
  await tx.update(chatMessages).set({ seq: thread.nextSeq }).where(oneMessage(turn, turn.replyId));
  await tx.insert(chatMessages).values({ userId, threadId, id: input.id, seq: reply.seq, turnId: turn.id, role: "user", activity: input.activity, state: "done", body: input.text, attachments: input.attachments, delivered: input.delivered, error: input.error ?? null, createdAt: at, updatedAt: at });
  await tx.update(chatTurns).set({ inputIds: [...turn.inputIds, input.id] }).where(oneTurn(turn));
  await tx.update(chatThreads).set({ nextSeq: thread.nextSeq + 1, messageCount: thread.messageCount + 1, updatedAt: at, lastMessageAt: at, preview: chatPreviewOf(input.text, input.attachments) }).where(oneThread(thread));
}
