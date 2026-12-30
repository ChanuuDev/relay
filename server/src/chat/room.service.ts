import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, gt, gte, inArray, isNull, or, sql } from "drizzle-orm";
import {
  MAX_AGENDA_FEED_ITEMS, MAX_AGENDA_FEED_MS, MAX_ROOMS, MAX_ROOM_AUTO_CALLS, MAX_ROOM_BOTS, MAX_ROOM_LINKED, MAX_ROOM_LINKS, MAX_ROOM_RULES, MAX_ROOM_RULE_HISTORY, MAX_ROOM_TARGETS, NATIVE_BOT_ENGINE_LABELS, ROOM_AUTONOMY_MS, ROOM_PREFACE_HEAD, RelayError, chatPreviewOf, chatTitleOf, requestReused, roomBotsUnplaced, roomBusy, roomCallLimit, roomHostRequired, roomMentions,
  roomRuleStale, roomStale, targetUnsupported, turnBusy,
  type ChatAttachment, type ChatMessageState, type ChatRoom, type ChatRoomActor, type ChatRoomAgenda, type ChatRoomAgendaClose, type ChatRoomAgendaFeed, type ChatRoomAgendaOpen, type ChatRoomBot, type ChatRoomCallKind, type ChatRoomCallState, type ChatRoomDeleted,
  type ChatRoomDetail, type ChatRoomInput, type ChatRoomLink, type ChatRoomLinkInput, type ChatRoomLinksResponse, type ChatRoomMessage, type ChatRoomNotice, type ChatRoomPatch, type ChatRoomRule, type ChatRoomRuleDrop, type ChatRoomRuleInput, type ChatRoomRuleKind, type ChatRoomRulePatch, type ChatRoomSay, type ChatRoomSelf, type ChatRoomSelfResponse, type ChatRoomUnlink, type ChatRoomsResponse, type ExecutionOpenInput,
  type ExecutionOpenResponse, type NativeBotEngine,
} from "@relay/core";
import type { AuthContext } from "../common/decorators.js";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import {
  NATIVE_ADAPTER, bindingsOf, botDevice, bump, currentSession, digestOf, dispatchOf, liveTurn, lockThread, newId, notFound, oneThread, pendingOf, placedIn, reserveTurn, revisionOf, spaceBrief, spaceOf, workScopeOf,
  type BotRow, type SpaceRow, type ThreadRow,
} from "./chat.repository.js";
import { ChatService } from "./chat.service.js";
import { ChatSignals } from "./chat.signals.js";

const { botDeviceBindings, chatDispatch, chatMessages, chatRoomAgendas, chatRoomBots, chatRoomCalls, chatRoomMessages, chatRoomRules, chatRooms, chatThreads, chatTurns, nativeBots } = schema;
type RoomRow = typeof chatRooms.$inferSelect;
type AgendaRow = typeof chatRoomAgendas.$inferSelect;
type LineRow = typeof chatRoomMessages.$inferSelect;
type CallRow = typeof chatRoomCalls.$inferSelect;
type RuleRow = typeof chatRoomRules.$inferSelect;
type Recap = { seq: number; role: string; botId: string | null; from: string; to: string[]; agendaId: string | null; text: string; at: number };
/** 차례 하나를 접수하는 데 드는 방의 사정. */
type Wake = { threadId: string; deviceId: string };
type Scene = { room: RoomRow; space: SpaceRow | null; members: readonly Member[]; agenda: AgendaRow; at: Date; recap: readonly Recap[] };
type Order = { source: string; requestId: string; hash: string; kind: "chat" | "schedule"; text: string; attachments: ChatAttachment[]; lead: string; occurrence?: { scheduleId: string; plannedAt: Date } | null };
type Member = { botId: string; position: number; bot: BotRow | null };

const pendingPoll = () => and(eq(chatRoomMessages.role, "notice"), sql`${chatRoomMessages.notice}->>'kind' = 'poll' AND ${chatRoomMessages.notice}->>'answer' IS NULL AND ${chatRoomMessages.notice}->>'cancelled' IS NULL`);
const LIVE = ["preparing", "queued", "starting", "accepted", "uncertain"];
/** 화면에 한 번에 보이는 말의 수와, 봇에게 건네는 「그사이 오간 말」의 크기. */
const SHOWN = 500;
const RECAP_LINES = 14;
const RECAP_LINE_CHARS = 600;
const RECAP_CHARS = 6_000;
/** 결과를 부른 봇에게 돌려줄 때 싣는 답의 길이. 더 긴 답은 방의 대화에서 읽는다. */
const REPORT_CHARS = 6_000;
/** 기다려 받기로 한 답이 끝난 뒤, 부른 봇의 명령이 가져갈 틈. 이만큼 지나도 가져가지 않은 답만 새 차례로 돌려준다. */
const HAND_BACK_MS = 15_000;
/** 말 앞에 붙이는 공통 지침·결정사항의 크기. 넘으면 나머지는 `relay room rules`로 읽게 한다. */
const RULES_CHARS = 12_000;
const RULE_LABELS: Record<ChatRoomRuleKind, string> = { guide: "공통 지침", decision: "결정사항" };
const CALL_LABELS: Record<"assign" | "ask", string> = { assign: "배정", ask: "질문·검토 요청" };
const oneRoom = (userId: string, id: string) => and(eq(chatRooms.userId, userId), eq(chatRooms.id, id));
const inRoom = (room: Pick<RoomRow, "userId" | "id">) => and(eq(chatRoomMessages.userId, room.userId), eq(chatRoomMessages.roomId, room.id));
const clip = (text: string, max: number) => { const chars = Array.from(text.replace(/\s+/g, " ").trim()); return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join(""); };

/**
 * 대화방(Messenger)의 원본. 방의 봇은 저마다 이 방만의 숨은 채팅에서 돈다. 그래서 실행·세션·멈추기·허락은 채팅과 같은 길을 타고,
 * 여기서는 방·안건·방에서 오간 말의 순서와, 누가 받을지(지목한 봇, 없으면 매니저)를 맡는다.
 * 봇에게는 말 앞에 방의 사정(참여 봇·안건·그사이 오간 말)을 붙여 준다. 방 밖의 대화는 건네지 않는다.
 */
@Injectable()
export class RoomService {
  constructor(@Inject(DB) private readonly db: Db, private readonly chats: ChatService, private readonly signals: ChatSignals) {}

  /** device를 주면 그 PC의 방만 준다. */
  async list(userId: string, deviceId: string | null): Promise<ChatRoomsResponse> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.select().from(chatRooms).where(and(eq(chatRooms.userId, userId), ...(deviceId ? [eq(chatRooms.executionDeviceId, deviceId)] : [])));
      const items = await this.views(tx, userId, rows);
      return { schemaVersion: 1 as const, revision: await revisionOf(tx, userId), items: items.sort((a, b) => b.lastMessageAt - a.lastMessageAt || a.id.localeCompare(b.id)) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async detail(userId: string, id: string): Promise<ChatRoomDetail> {
    return this.db.transaction(async (tx) => {
      const [room] = await tx.select().from(chatRooms).where(oneRoom(userId, id)).limit(1);
      if (!room) throw notFound("대화방");
      const agendas = await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id))).orderBy(asc(chatRoomAgendas.number));
      const lines = (await tx.select().from(chatRoomMessages).where(inRoom(room)).orderBy(desc(chatRoomMessages.seq)).limit(SHOWN)).reverse();
      // 긴 논의에서도 미결 질문은 다시 열 수 있어야 한다.
      if (lines.length === SHOWN) {
        const prior = await tx.select().from(chatRoomMessages).where(and(inRoom(room), pendingPoll(), sql`${chatRoomMessages.seq} < ${lines[0]!.seq}`)).orderBy(asc(chatRoomMessages.seq));
        lines.unshift(...prior);
      }
      return { schemaVersion: 1 as const, revision: await revisionOf(tx, userId), room: (await this.views(tx, userId, [room]))[0]!, agendas: await this.agendaViews(tx, userId, agendas), messages: await this.lines(tx, room, lines), rules: await this.ruleViews(tx, room, agendas) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** 방을 만든다. 방의 기본 PC를 정하고 실제 실행은 각 봇의 채팅에 맡긴다. 같은 ID로 다시 부르면 만들어 둔 방을 돌려준다. */
  async create(auth: AuthContext, input: ChatRoomInput): Promise<ChatRoomDetail> {
    const { userId } = auth, id = input.id ?? newId("room");
    await this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const [known] = await tx.select({ id: chatRooms.id }).from(chatRooms).where(oneRoom(userId, id)).limit(1);
      if (known) return;
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(chatRooms).where(eq(chatRooms.userId, userId)) as [{ n: number }];
      if (n >= MAX_ROOMS) throw new RelayError("INVALID_ARGUMENT", `대화방은 ${MAX_ROOMS}개까지 만들 수 있습니다.`);
      const space = input.spaceId ? await spaceOf(tx, userId, input.spaceId) : null;
      if (input.spaceId && !space) throw notFound("스페이스");
      const deviceId = space?.executionDeviceId ?? auth.deviceId;
      if (!deviceId) throw new RelayError("INVALID_ARGUMENT", "이 방의 봇을 실행할 PC를 알 수 없습니다. 봇이 있는 PC의 Relay에서 만들어 주세요.");
      await this.checkBots(tx, userId, input.bots, space, deviceId);
      const at = new Date();
      await tx.insert(chatRooms).values({ userId, id, name: input.name, spaceId: space?.id ?? null, executionDeviceId: deviceId, hostBotId: input.hostBotId, createdAt: at, updatedAt: at, lastMessageAt: at });
      await tx.insert(chatRoomBots).values(input.bots.map((botId, position) => ({ userId, roomId: id, botId, position })));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /**
   * 이름·스페이스·매니저·참여 봇을 바꾼다. 스페이스와 참여 봇은 답하는 봇이 없을 때만 바꾼다(실행 중인 작업이 끝난 뒤 적용).
   * 스페이스를 바꾸면 매니저와 참여 봇이 모두 새 스페이스에 배치돼 있어야 하고, 다음 말부터 새 작업 위치에서 새 세션으로 시작한다. 앞서 나눈 말은 방에 남는다.
   */
  async update(userId: string, id: string, patch: ChatRoomPatch): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id);
      if (patch.expectedVersion !== undefined && patch.expectedVersion !== room.version) throw roomStale(room.version);
      const members = await this.members(tx, room);
      const before = members.map((item) => item.botId);
      const moving = patch.spaceId !== undefined && (patch.spaceId ?? null) !== (room.spaceId ?? null);
      const space = moving ? (patch.spaceId ? await spaceOf(tx, userId, patch.spaceId) : null) : room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
      if (moving && patch.spaceId && !space) throw notFound("스페이스");
      if (moving && space?.workDir && space.executionDeviceId !== room.executionDeviceId) throw targetUnsupported("다른 PC의 스페이스로는 바꿀 수 없습니다. 이 방의 봇이 있는 PC의 스페이스를 골라 주세요.");
      const hostBotId = patch.hostBotId ?? room.hostBotId;
      const bots = patch.bots ? [...patch.bots] : before;
      if (patch.bots && hostBotId && !bots.includes(hostBotId)) bots.unshift(hostBotId);
      if (patch.hostBotId && !bots.includes(patch.hostBotId)) throw new RelayError("INVALID_ARGUMENT", "hostBotId: 매니저는 이 방의 봇 가운데에서 골라야 합니다.");
      const joined = bots.filter((botId) => !before.includes(botId)), left = before.filter((botId) => !bots.includes(botId));
      if (moving || left.length) {
        const busy = await this.busy(tx, room, moving ? null : left);
        if (busy.length) throw roomBusy(moving ? "답하는 중인 봇이 있습니다. 끝난 뒤에 스페이스를 바꿔 주세요." : "답하는 중인 봇은 방에서 뺄 수 없습니다. 끝난 뒤에 다시 해 주세요.");
      }
      // 이미 방에 있던 봇은 지워졌더라도 그대로 둘 수 있다. 스페이스나 참여 봇을 바꿀 때만 배치를 다시 본다.
      if (moving) await this.checkBots(tx, userId, bots, space, room.executionDeviceId);
      else if (joined.length || patch.hostBotId) await this.checkBots(tx, userId, [...joined, ...(patch.hostBotId ? [patch.hostBotId] : [])], space, room.executionDeviceId);
      const names = new Map(members.map((item) => [item.botId, item.bot?.name ?? "지워진 봇"]));
      for (const row of joined.length ? await tx.select({ id: nativeBots.id, name: nativeBots.name }).from(nativeBots).where(and(eq(nativeBots.userId, userId), inArray(nativeBots.id, joined))) : []) names.set(row.id, row.name);
      const notices: ChatRoomNotice[] = [];
      if (moving) {
        const from = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
        notices.push({ kind: "space-changed", from: from?.name ?? null, to: space?.name ?? null });
        // 방의 숨은 채팅도 새 자리로 옮긴다. 작업 자리가 달라지므로 다음 말은 새 세션에서 시작한다.
        await tx.update(chatThreads).set({ spaceId: space?.id ?? null, routeVersion: sql`${chatThreads.routeVersion} + 1` }).where(and(eq(chatThreads.userId, userId), eq(chatThreads.roomId, id)));
      }
      if (joined.length || left.length) {
        notices.push({ kind: "bots-changed", joined: joined.map((botId) => names.get(botId) ?? botId), left: left.map((botId) => names.get(botId) ?? botId) });
        await tx.delete(chatRoomBots).where(and(eq(chatRoomBots.userId, userId), eq(chatRoomBots.roomId, id)));
        await tx.insert(chatRoomBots).values(bots.map((botId, position) => ({ userId, roomId: id, botId, position })));
      }
      if (patch.hostBotId && patch.hostBotId !== room.hostBotId) notices.push({ kind: "host-changed", from: room.hostBotId ? names.get(room.hostBotId) ?? null : null, to: names.get(patch.hostBotId) ?? null });
      if (moving || notices.some((notice) => notice.kind === "host-changed")) await this.cancelPolls(tx, room);
      let seq = room.nextSeq;
      const at = new Date();
      for (const notice of notices) { await tx.insert(chatRoomMessages).values({ userId, roomId: id, id: newId("rmsg"), seq, role: "notice", notice, createdAt: at }); seq += 1; }
      await tx.update(chatRooms).set({
        ...(patch.name === undefined ? {} : { name: patch.name }), ...(moving ? { spaceId: space?.id ?? null } : {}), ...(patch.hostBotId ? { hostBotId: patch.hostBotId } : {}),
        version: room.version + 1, nextSeq: seq, messageCount: room.messageCount + notices.length, updatedAt: at,
      }).where(oneRoom(userId, id));
      if (patch.name !== undefined) await tx.update(chatThreads).set({ title: patch.name }).where(and(eq(chatThreads.userId, userId), eq(chatThreads.roomId, id)));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /** 방을 지운다. 방의 봇이 돌던 숨은 채팅과 실행 기록도 함께 지운다(도는 답은 먼저 멈춘다). */
  async remove(userId: string, id: string): Promise<ChatRoomDeleted> {
    const [room] = await this.db.select().from(chatRooms).where(oneRoom(userId, id)).limit(1);
    if (!room) throw notFound("대화방");
    const threads = await this.db.select({ id: chatThreads.id }).from(chatThreads).where(and(eq(chatThreads.userId, userId), eq(chatThreads.roomId, id)));
    const orphans: ChatAttachment[] = [];
    for (const thread of threads) orphans.push(...(await this.chats.remove(userId, thread.id)).orphans);
    const revision = await this.db.transaction(async (tx) => { await tx.delete(chatRooms).where(oneRoom(userId, id)); return bump(tx, userId); });
    return { schemaVersion: 1, revision, deleted: true, orphans };
  }

  /**
   * 방에 말한다. 받는 봇은 고른 봇(to), 글에서 지목한 봇(`@이름`), 그것도 없으면 매니저다.
   * 받는 봇마다 그 봇의 이 방 실행 채팅에 차례를 접수하고, 답하는 중인 봇에게는 그 답에 말을 더한다. 같은 요청 번호로 다시 오면 한 번만 접수한다.
   */
  async say(userId: string, id: string, input: ChatRoomSay, source: string | null = null): Promise<ChatRoomDetail> {
    const hash = digestOf(input.pollId ? `room-poll-${input.pollId}` : input.floor ? "room-floor" : "room-say", input.text, input.attachments, input.to ?? null, input.agenda ?? null);
    // 답하는 중인 봇에게는 먼저 말을 더한다(PC의 확인을 기다리므로 잠금 밖에서 한다). 그사이 답이 끝났으면 아래에서 새 차례로 보낸다.
    const steered = new Set<string>();
    const first = await this.db.transaction(async (tx) => {
      const [room] = await tx.select().from(chatRooms).where(oneRoom(userId, id)).limit(1);
      if (!room) throw notFound("대화방");
      if (await this.replayed(tx, room, input.requestId, hash)) return null;
      const members = await this.members(tx, room);
      const targets = await this.targets(tx, room, members, input);
      // 의결과 열린 대화는 실행 중인 차례에 끼워 넣지 않는다. 잠금 안에서 다시 확인한다.
      if (input.pollId || input.floor) return [];
      const live: { botId: string; threadId: string; turnId: string; runId: string; agendaId: string }[] = [];
      for (const bot of targets) {
        const thread = await this.threadOf(tx, room, bot.id);
        const turn = thread && await liveTurn(tx, userId, thread.id);
        if (turn?.state === "uncertain") throw roomBusy(`${bot.name}의 앞선 답이 어떻게 끝났는지 알 수 없습니다. 그 답에서 실행 여부를 확인한 뒤 보내 주세요.`);
        const dispatch = turn && await dispatchOf(tx, userId, thread!.id, turn.id);
        if (!turn || !dispatch) continue;
        // 방의 실행 채팅은 봇 단위로 공유한다. 안건을 확인하기 전에 steer하면 다른 업무에 들어간다.
        const [reply] = await tx.select({ agendaId: chatRoomMessages.agendaId }).from(chatRoomMessages)
          .where(and(inRoom(room), eq(chatRoomMessages.turnId, turn.id), eq(chatRoomMessages.botId, bot.id))).limit(1);
        const [target] = await tx.select({ id: chatRoomAgendas.id }).from(chatRoomAgendas)
          .where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.state, "open"),
            input.agenda && "id" in input.agenda ? eq(chatRoomAgendas.id, input.agenda.id) : undefined))
          .orderBy(desc(chatRoomAgendas.number)).limit(1);
        if (!target || reply?.agendaId !== target.id || (input.agenda && "new" in input.agenda))
          throw roomBusy(`${bot.name}이 다른 주제에 답하고 있습니다. 답이 끝난 뒤 보내 주세요.`);
        live.push({ botId: bot.id, threadId: thread!.id, turnId: turn.id, runId: dispatch.runId, agendaId: target.id });
      }
      return live;
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    if (!first) return this.detail(userId, id);
    for (const item of first) {
      try {
        await this.chats.steer(userId, item.threadId, { intent: "steer", turnId: item.turnId, runId: item.runId, requestId: `${input.requestId}-${item.botId}`.slice(0, 120), text: input.text, attachments: input.attachments });
        steered.add(item.botId);
      } catch (error) {
        if (!(error instanceof RelayError) || error.code !== "STALE_RUN") throw error;
      }
    }

    const wake = await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id);
      if (await this.replayed(tx, room, input.requestId, hash)) return [];
      const members = await this.members(tx, room);
      const targets = await this.targets(tx, room, members, input);
      const space = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
      const at = new Date();
      let seq = room.nextSeq, nextAgenda = room.nextAgenda, added = 0;
      const put = async (values: Partial<LineRow> & { role: string }) => { await tx.insert(chatRoomMessages).values({ userId, roomId: id, id: newId("rmsg"), seq, createdAt: at, ...values }); seq += 1; added += 1; };

      // 안건: 고른 안건, 새 안건, 아니면 가장 최근에 열린 안건. 열린 안건이 없으면 이 말로 연다.
      let agenda: AgendaRow | null = null;
      const chosenId = input.agenda && "id" in input.agenda ? input.agenda.id : first[0]?.agendaId;
      if (chosenId) {
        agenda = (await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.id, chosenId))).limit(1))[0] ?? null;
        if (!agenda) throw notFound("주제");
        if (agenda.state !== "open") throw new RelayError("CONFLICT", "이미 끝난 주제입니다. 새 주제로 보내 주세요.", 2, 409);
      } else if (!input.agenda) {
        agenda = (await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.state, "open"))).orderBy(desc(chatRoomAgendas.number)).limit(1))[0] ?? null;
      }
      if (!agenda) {
        const title = input.agenda && "new" in input.agenda && input.agenda.title ? input.agenda.title : chatTitleOf(input);
        agenda = await this.open(tx, room, nextAgenda, title, { kind: "user" }, at);
        nextAgenda += 1;
        await put({ role: "notice", agendaId: agenda.id, notice: { kind: "agenda-opened", by: { kind: "user" }, number: agenda.number, title: agenda.title } });
      }

      let text = input.text;
      if (input.pollId) {
        const where = and(inRoom(room), eq(chatRoomMessages.id, input.pollId), eq(chatRoomMessages.agendaId, agenda.id), pendingPoll());
        const [row] = await tx.select({ notice: chatRoomMessages.notice }).from(chatRoomMessages).where(where).limit(1);
        const poll = row?.notice;
        if (poll?.kind !== "poll" || poll.by.botId !== room.hostBotId || targets[0]?.id !== room.hostBotId)
          throw new RelayError("CONFLICT", "이미 답했거나 지금은 유효하지 않은 질문입니다.", 2, 409);
        await tx.update(chatRoomMessages).set({ notice: { ...poll, answer: text } }).where(where);
        text = `의결 요청: ${poll.question}\n사용자 답변: ${text}`;
      }
      if ((input.floor || input.pollId) && (await this.busy(tx, room, targets.map((bot) => bot.id))).length)
        throw roomBusy("받을 봇이 답하는 중입니다. 답이 끝나면 다시 보내 주세요.");
      const scene: Scene = { room, space, members, agenda, at, recap: await this.recap(tx, room) };
      await put({ role: "user", agendaId: agenda.id, body: text, attachments: input.attachments, targets: targets.map((bot) => ({ botId: bot.id, name: bot.name })), steered: targets.every((bot) => steered.has(bot.id)), requestId: input.requestId, requestHash: hash });
      const woken: Wake[] = [];
      for (const bot of targets) {
        if (steered.has(bot.id)) continue;
        const direct = Boolean(input.to?.length) || targets.length > 1 || bot.id !== room.hostBotId;
        const sent = await this.send(tx, scene, bot, {
          source: source ?? room.executionDeviceId, requestId: `${input.requestId}-${bot.id}`.slice(0, 120), hash, kind: "chat", text, attachments: input.attachments,
          lead: input.pollId ? "사용자가 의결에 답했습니다. 답변 범위 안에서만 진행하고, 계속 적용할 결정이면 방에 기록하세요."
            : targets.length > 1 ? `같은 말을 받은 봇: ${targets.map((target) => target.name).join(", ")}. 같은 요청을 중복 전달하지 말고 각자 관점에서 직접 답하세요. 담당이 따로 정해지지 않은 변경·실행은 ${targets[0]!.name}만 맡고 나머지는 의견만 냅니다. 다른 봇의 답이나 의결이 남아 있으면 주제를 닫지 마세요.`
            : direct ? "사용자가 당신을 지목해 한 말입니다." : "사용자가 방에 한 말입니다. 매니저인 당신이 받습니다.",
        });
        await put({ role: "bot", agendaId: agenda.id, botId: bot.id, botName: bot.name, threadId: sent.threadId, turnId: sent.turnId, replyId: sent.replyId });
        woken.push(sent);
      }
      await tx.update(chatRooms).set({ nextSeq: seq, nextAgenda, messageCount: room.messageCount + added, preview: chatPreviewOf(input.text, input.attachments), updatedAt: at, lastMessageAt: at }).where(oneRoom(userId, id));
      await bump(tx, userId);
      return woken;
    });
    for (const item of wake) this.signals.notify(ChatSignals.device(userId, item.deviceId), ChatSignals.thread(userId, item.threadId));
    return this.detail(userId, id);
  }

  /**
   * 방의 봇 하나에게 차례를 접수한다. 그 봇이 답하는 중이면 ROOM_BUSY다. 방의 맥락은 말 앞에 붙여 주고, 숨은 채팅의 앞 대화는 따로 넘기지 않는다.
   * 방에 남길 줄(봇의 답)은 부르는 쪽이 적는다.
   */
  private async send(tx: Db, scene: Scene, bot: BotRow, order: Order): Promise<Wake & { turnId: string; replyId: string; runId: string }> {
    const { room, space, agenda } = scene, userId = room.userId;
    const thread = await this.threadFor(tx, room, bot, scene.at);
    this.chats.checkPeer(order.source, thread.executionDeviceId);
    if (space?.workDir && thread.executionDeviceId !== space.executionDeviceId) throw targetUnsupported("다른 PC의 작업 폴더를 사용할 수 없습니다.");
    if (await liveTurn(tx, userId, thread.id)) throw roomBusy(`${bot.name}이(가) 방금 답을 시작했습니다. 잠시 뒤 다시 보내 주세요.`);
    const engine = bot.engine as NativeBotEngine, label = NATIVE_BOT_ENGINE_LABELS[engine];
    const binding = (await bindingsOf(tx, userId, bot.id, thread.executionDeviceId)).find((item) => item.engine === engine);
    if (!binding) throw targetUnsupported(`${bot.name}이(가) 있는 PC가 ${label}의 준비 상태를 알리지 않았습니다. 그 PC에서 Relay를 켠 뒤 다시 보내 주세요.`);
    if (!binding.available) throw targetUnsupported(binding.reason ?? `지금은 ${bot.name}의 ${label} 에이전트를 쓸 수 없습니다.`);
    const workScope = workScopeOf(space), session = await currentSession(tx, userId, thread.id);
    const resume = Boolean(session && (session.botId ?? bot.id) === bot.id && session.workScope === workScope && session.engine === engine && session.deviceId === thread.executionDeviceId && session.contextEpoch === thread.contextEpoch
      && session.verified && binding.accountScope && session.accountScope === binding.accountScope && session.workspaceScope === binding.workspaceScope);
    const since = await this.lastSpoke(tx, room, bot.id), rules = (await this.ruleRows(tx, room)).filter((row) => row.spaces.includes(room.spaceId ?? ""));
    const preface = prefaceOf({ room, space, members: scene.members, self: bot, agenda, fresh: !resume, lead: order.lead, recap: scene.recap, since, rules, dropped: resume ? await this.droppedRules(tx, room, since, bot.id) : [] });
    const reserved = await reserveTurn(tx, thread, {
      requestId: order.requestId, requestHash: order.hash, kind: order.kind, deliveryId: null, engine, source: null, model: null, effort: null, text: order.text, attachments: order.attachments,
      epoch: thread.contextEpoch, startId: thread.contextStartId,
      policy: { ...thread.contextPolicy, alone: true }, session: resume ? { key: session!.id, resume: true } : { key: newId("ses"), resume: false }, policyDigest: binding.policyDigest,
      bot: { id: bot.id, name: bot.name }, space: space ? { id: space.id, workDir: space.workDir, workScope } : null, room: { id: room.id, agendaId: agenda.id, preface }, occurrence: order.occurrence ?? null,
    });
    return { threadId: thread.id, deviceId: thread.executionDeviceId, turnId: reserved.turnId, replyId: reserved.replyId, runId: reserved.runId };
  }

  async openAgenda(userId: string, id: string, input: ChatRoomAgendaOpen): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id), at = new Date();
      const agenda = await this.open(tx, room, room.nextAgenda, input.title, { kind: "user" }, at);
      await tx.insert(chatRoomMessages).values({ userId, roomId: id, id: newId("rmsg"), seq: room.nextSeq, role: "notice", agendaId: agenda.id, notice: { kind: "agenda-opened", by: { kind: "user" }, number: agenda.number, title: agenda.title }, createdAt: at });
      await tx.update(chatRooms).set({ nextSeq: room.nextSeq + 1, nextAgenda: room.nextAgenda + 1, messageCount: room.messageCount + 1, updatedAt: at }).where(oneRoom(userId, id));
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  /** 안건을 닫는다. 그 안건으로 도는 답은 그대로 끝까지 돈다(멈추려면 그 답에서 멈춘다). */
  async closeAgenda(userId: string, id: string, agendaId: string, input: ChatRoomAgendaClose): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id);
      const [agenda] = await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.id, agendaId))).limit(1);
      if (!agenda) throw notFound("주제");
      if (agenda.state === "open") await this.close(tx, room, agenda, { kind: "user" }, input.result);
    });
    return this.detail(userId, id);
  }

  // ── 안건과 자료(Task·메모·일정)의 연결 ──

  /**
   * 자료에 이어진 안건들. 자료를 정하지 않으면 이은 자료가 있는 안건 모두에서 모은다(화면이 Task·메모·일정 목록에 함께 보인다).
   * 한 자료가 여러 방의 여러 안건에 이어질 수 있어, 열린 안건을 앞에 두고 새것부터 준다.
   */
  async links(userId: string, of: ChatRoomUnlink | null, deviceId: string | null = null): Promise<ChatRoomLinksResponse> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.select({ agenda: chatRoomAgendas, name: chatRooms.name }).from(chatRoomAgendas)
        .innerJoin(chatRooms, and(eq(chatRooms.userId, chatRoomAgendas.userId), eq(chatRooms.id, chatRoomAgendas.roomId)))
        .where(and(eq(chatRoomAgendas.userId, userId), of ? sql`${chatRoomAgendas.links} @> ${JSON.stringify([{ kind: of.kind, id: of.id }])}::jsonb` : sql`jsonb_array_length(${chatRoomAgendas.links}) > 0`, ...(deviceId ? [eq(chatRooms.executionDeviceId, deviceId)] : [])))
        .orderBy(sql`(${chatRoomAgendas.state} = 'open') desc`, desc(chatRoomAgendas.createdAt), desc(chatRoomAgendas.id)).limit(MAX_ROOM_LINKED);
      const agendas = await this.agendaViews(tx, userId, rows.map((row) => row.agenda));
      const items = agendas.flatMap((agenda, index) => agenda.links.filter((link) => !of || sameLink(link, of))
        .map((link) => ({ room: { id: rows[index]!.agenda.roomId, name: rows[index]!.name }, agenda: { id: agenda.id, number: agenda.number, title: agenda.title, state: agenda.state }, link })));
      return { schemaVersion: 1 as const, revision: await revisionOf(tx, userId), items: items.slice(0, MAX_ROOM_LINKED), ...(items.length > MAX_ROOM_LINKED || rows.length === MAX_ROOM_LINKED ? { more: true } : {}) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** 사용자가 자료를 안건에 잇는다. 이미 이은 자료면 제목과 담당만 바꾼다. */
  async addLink(userId: string, id: string, agendaId: string, input: ChatRoomLinkInput): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => { const room = await this.locked(tx, userId, id); await this.link(tx, room, await this.members(tx, room), await this.agendaOf(tx, room, agendaId), input, { kind: "user" }); await bump(tx, userId); });
    return this.detail(userId, id);
  }

  /** 안건에서 자료를 푼다. 자료는 그대로 남는다. 이미 풀려 있으면 아무것도 하지 않는다. */
  async removeLink(userId: string, id: string, agendaId: string, input: ChatRoomUnlink): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id), agenda = await this.agendaOf(tx, room, agendaId), link = agenda.links.find((item) => sameLink(item, input));
      if (!link) return;
      await tx.update(chatRoomAgendas).set({ links: agenda.links.filter((item) => item !== link) }).where(oneAgenda(room, agenda.id));
      await this.append(tx, room, [{ role: "notice", agendaId: agenda.id, notice: { kind: "unlinked", by: { kind: "user" }, link, number: agenda.number } }]);
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  private async agendaOf(tx: Db, room: RoomRow, agendaId: string): Promise<AgendaRow> {
    const [row] = await tx.select().from(chatRoomAgendas).where(oneAgenda(room, agendaId)).limit(1);
    if (!row) throw notFound("주제");
    return row;
  }

  /** 안건에 자료를 잇고 처음 이은 것이면 방에 알림 줄을 남긴다. 담당은 방의 봇 가운데 정한 봇, 비우면 이은 봇이다. 다시 이으며 비우면 앞서 정한 담당이 남는다. */
  private async link(tx: Db, room: RoomRow, members: readonly Member[], agenda: AgendaRow, input: ChatRoomLinkInput, by: ChatRoomActor): Promise<ChatRoomLink> {
    const known = agenda.links.find((item) => sameLink(item, input));
    if (!known && agenda.links.length >= MAX_ROOM_LINKS) throw new RelayError("INVALID_ARGUMENT", `주제에는 자료를 ${MAX_ROOM_LINKS}개까지 이을 수 있습니다.`);
    let bot = known?.bot ?? (known || by.kind !== "bot" ? undefined : { botId: by.botId, name: by.name });
    if (input.bot === null) bot = undefined;
    else if (input.bot !== undefined) {
      const asked = input.bot, member = members.find((item) => item.bot && item.botId === asked) ?? members.find((item) => item.bot && sameName(item.bot.name, asked));
      if (!member) throw new RelayError("NOT_FOUND", `이 방에 「${asked}」(이)라는 봇이 없습니다. 담당은 방의 봇 가운데에서 정합니다: ${members.filter((item) => item.bot).map((item) => item.bot!.name).join(", ") || "없음"}`, 3, 404);
      bot = { botId: member.botId, name: member.bot!.name };
    }
    const link: ChatRoomLink = { kind: input.kind, id: input.id, title: input.title || known?.title || "", ...(bot ? { bot } : {}) };
    await tx.update(chatRoomAgendas).set({ links: known ? agenda.links.map((item) => (item === known ? link : item)) : [...agenda.links, link] }).where(oneAgenda(room, agenda.id));
    if (!known) await this.append(tx, room, [{ role: "notice", agendaId: agenda.id, notice: { kind: "linked", by, link, number: agenda.number } }]);
    return link;
  }

  /** 담당 봇은 지금의 이름으로 보인다. 지워진 봇은 이을 때의 이름이 남는다. */
  private async agendaViews(tx: Db, userId: string, rows: readonly AgendaRow[]): Promise<ChatRoomAgenda[]> {
    const ids = [...new Set(rows.flatMap((row) => row.links.flatMap((link) => (link.bot ? [link.bot.botId] : []))))];
    const names = new Map((ids.length ? await tx.select({ id: nativeBots.id, name: nativeBots.name }).from(nativeBots).where(and(eq(nativeBots.userId, userId), inArray(nativeBots.id, ids))) : []).map((bot) => [bot.id, bot.name]));
    return rows.map((row) => agendaView(row, names));
  }

  // ── 공통 지침·결정사항 ──

  /** 사용자가 공통 지침이나 결정사항을 적는다. 봇은 다음 차례의 말 앞에서 받는다. */
  async addRule(userId: string, id: string, input: ChatRoomRuleInput): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => { const room = await this.locked(tx, userId, id); await this.writeRule(tx, room, { kind: input.kind, text: input.text, by: { kind: "user" }, agendaId: null }); await bump(tx, userId); });
    return this.detail(userId, id);
  }

  async updateRule(userId: string, id: string, ruleId: string, patch: ChatRoomRulePatch): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => {
      const room = await this.locked(tx, userId, id), rule = await this.ruleOf(tx, room, ruleId);
      await this.editRule(tx, room, rule, patch, { kind: "user" });
      await bump(tx, userId);
    });
    return this.detail(userId, id);
  }

  async removeRule(userId: string, id: string, ruleId: string, input: ChatRoomRuleDrop): Promise<ChatRoomDetail> {
    await this.db.transaction(async (tx) => { const room = await this.locked(tx, userId, id); await this.dropRule(tx, room, await this.ruleOf(tx, room, ruleId), input.expectedVersion, { kind: "user" }); await bump(tx, userId); });
    return this.detail(userId, id);
  }

  private async ruleRows(tx: Db, room: Pick<RoomRow, "userId" | "id">): Promise<RuleRow[]> {
    return tx.select().from(chatRoomRules).where(and(eq(chatRoomRules.userId, room.userId), eq(chatRoomRules.roomId, room.id))).orderBy(asc(chatRoomRules.number));
  }

  private async ruleOf(tx: Db, room: Pick<RoomRow, "userId" | "id">, ruleId: string): Promise<RuleRow> {
    const [row] = await tx.select().from(chatRoomRules).where(and(eq(chatRoomRules.userId, room.userId), eq(chatRoomRules.roomId, room.id), eq(chatRoomRules.id, ruleId))).limit(1);
    if (!row) throw notFound("글");
    return row;
  }

  private async ruleViews(tx: Db, room: RoomRow, agendas: readonly AgendaRow[]): Promise<ChatRoomRule[]> {
    const numbers = new Map(agendas.map((item) => [item.id, item.number]));
    return (await this.ruleRows(tx, room)).map((row) => ruleView(row, room, numbers));
  }

  /** 방의 순번을 하나 써서 바뀐 것을 방에 알림 줄로 남기고, 그 순번을 돌려준다. */
  private async noteRule(tx: Db, room: RoomRow, change: "added" | "edited" | "removed" | "carried", rule: Pick<RuleRow, "kind" | "number" | "body">, by: ChatRoomActor, extra: Partial<RoomRow> = {}): Promise<number> {
    const [now] = await tx.select({ nextSeq: chatRooms.nextSeq }).from(chatRooms).where(oneRoom(room.userId, room.id)).limit(1);
    await this.append(tx, room, [{ role: "notice", notice: { kind: "rule", change, rule: rule.kind as ChatRoomRuleKind, number: rule.number, text: rule.body, by } }], extra);
    return now!.nextSeq;
  }

  private async writeRule(tx: Db, room: RoomRow, input: { kind: ChatRoomRuleKind; text: string; by: ChatRoomActor; agendaId: string | null }): Promise<RuleRow> {
    const rows = await this.ruleRows(tx, room), space = room.spaceId ?? "";
    const same = rows.find((row) => row.kind === input.kind && row.body === input.text && row.spaces.includes(space));
    if (same) return same;
    if (rows.length >= MAX_ROOM_RULES) throw new RelayError("INVALID_ARGUMENT", `공통 지침과 결정사항은 방마다 ${MAX_ROOM_RULES}개까지 둡니다. 지난 것을 합치거나 빼 주세요.`);
    const seq = await this.noteRule(tx, room, "added", { kind: input.kind, number: room.nextRule, body: input.text }, input.by, { nextRule: room.nextRule + 1 });
    const [row] = await tx.insert(chatRoomRules).values({ userId: room.userId, roomId: room.id, id: newId("rule"), number: room.nextRule, kind: input.kind, body: input.text, by: input.by, agendaId: input.agendaId, spaces: [space], seq }).returning();
    return row!;
  }

  private async editRule(tx: Db, room: RoomRow, rule: RuleRow, patch: ChatRoomRulePatch, by: ChatRoomActor): Promise<RuleRow> {
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== rule.version) throw roomRuleStale(rule.version);
    const space = room.spaceId ?? "", edited = patch.text !== undefined && patch.text !== rule.body, carried = patch.carry === true && !rule.spaces.includes(space);
    if (!edited && !carried) return rule;
    const body = edited ? patch.text! : rule.body, at = new Date();
    const seq = await this.noteRule(tx, room, edited ? "edited" : "carried", { ...rule, body }, by);
    const history = edited ? [{ version: rule.version, text: rule.body, by: rule.by, at: rule.updatedAt.getTime() }, ...rule.history].slice(0, MAX_ROOM_RULE_HISTORY) : rule.history;
    const [row] = await tx.update(chatRoomRules).set({ body, history, ...(edited ? { by } : {}), ...(carried ? { spaces: [...rule.spaces, space] } : {}), version: rule.version + 1, seq, updatedAt: at })
      .where(and(eq(chatRoomRules.userId, room.userId), eq(chatRoomRules.roomId, room.id), eq(chatRoomRules.id, rule.id))).returning();
    return row!;
  }

  /** 뺀 글은 방의 알림 줄에 남아, 되살리려면 그 글을 다시 적으면 된다. */
  private async dropRule(tx: Db, room: RoomRow, rule: RuleRow, version: number | undefined, by: ChatRoomActor): Promise<void> {
    if (version !== undefined && version !== rule.version) throw roomRuleStale(rule.version);
    await tx.delete(chatRoomRules).where(and(eq(chatRoomRules.userId, room.userId), eq(chatRoomRules.roomId, room.id), eq(chatRoomRules.id, rule.id)));
    await this.noteRule(tx, room, "removed", rule, by);
  }

  /** 그 봇이 마지막으로 말한 뒤 다른 쪽이 뺀 글. 이어 가는 세션은 앞서 받은 글을 기억하므로 알려 준다. */
  private async droppedRules(tx: Db, room: RoomRow, since: number, botId: string): Promise<{ number: number; text: string }[]> {
    const rows = await tx.select({ notice: chatRoomMessages.notice }).from(chatRoomMessages).where(and(inRoom(room), eq(chatRoomMessages.role, "notice"), gt(chatRoomMessages.seq, since), sql`${chatRoomMessages.notice}->>'kind' = 'rule' AND ${chatRoomMessages.notice}->>'change' = 'removed'`)).orderBy(asc(chatRoomMessages.seq)).limit(MAX_ROOM_RULES);
    return rows.flatMap(({ notice }) => (notice?.kind === "rule" && !(notice.by.kind === "bot" && notice.by.botId === botId) ? [{ number: notice.number, text: notice.text }] : []));
  }

  /** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). 그 봇의 이 방 실행 채팅으로 방과 안건을 가린다. 다른 방은 건드리지 못한다. */
  async self(userId: string, input: ChatRoomSelf): Promise<ChatRoomSelfResponse> {
    const wake: Wake[] = [];
    const response = await this.selfIn(userId, input, wake);
    for (const item of wake) this.signals.notify(ChatSignals.device(userId, item.deviceId), ChatSignals.thread(userId, item.threadId));
    return response;
  }

  private async selfIn(userId: string, input: ChatRoomSelf, wake: Wake[]): Promise<ChatRoomSelfResponse> {
    return this.db.transaction(async (tx) => {
      const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id: input.chatId })).limit(1);
      if (!thread?.roomId || thread.botId !== input.botId) throw new RelayError("FORBIDDEN", "relay room은 대화방에서 도는 봇의 차례 안에서만 씁니다.", 2, 403);
      const room = await this.locked(tx, userId, thread.roomId);
      let members = await this.members(tx, room);
      const self = members.find((item) => item.botId === input.botId);
      if (!self?.bot) throw new RelayError("FORBIDDEN", "이 방에 있는 봇만 쓸 수 있습니다.", 2, 403);
      const [turn] = await tx.select({ id: chatTurns.id, agendaId: chatTurns.agendaId }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, thread.id))).orderBy(desc(chatTurns.createdAt)).limit(1);
      const agendas = async () => tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id))).orderBy(asc(chatRoomAgendas.number));
      const pick = async (number: number | undefined): Promise<AgendaRow> => {
        const all = await agendas();
        const found = number === undefined ? all.find((item) => item.id === turn?.agendaId) : all.find((item) => item.number === number);
        if (!found) throw new RelayError("NOT_FOUND", number === undefined ? "이 차례에 이어진 주제가 없습니다. --agenda <번호>로 주제를 정해 주세요." : `주제 #${number}을 찾을 수 없습니다.`, 3, 404);
        // 다른 안건은 매니저만 닫거나 잇는다.
        if (found.id !== turn?.agendaId && room.hostBotId !== input.botId) throw new RelayError("FORBIDDEN", "자기 차례의 주제만 다룰 수 있습니다. 다른 주제는 매니저가 맡습니다.", 2, 403);
        return found;
      };
      const by: ChatRoomActor & { kind: "bot" } = { kind: "bot", botId: self.bot.id, name: self.bot.name };
      let done: string | undefined, called: CallRow | undefined;
      if (input.action === "agenda-done") {
        const agenda = await pick(input.agenda);
        if (agenda.state !== "open") throw new RelayError("CONFLICT", `주제 #${agenda.number}은 이미 끝났습니다.`, 2, 409);
        await this.close(tx, room, agenda, { ...by, ...(turn ? { turnId: turn.id } : {}) }, input.result);
        done = `주제 #${agenda.number} 「${agenda.title}」을 닫았습니다.`;
      } else if (input.action === "link") {
        const agenda = await pick(input.agenda), link = await this.link(tx, room, members, agenda, input.link, by);
        await bump(tx, userId);
        done = `주제 #${agenda.number}에 이었습니다: ${link.title || link.id}${link.bot ? ` (담당 ${link.bot.name})` : ""}`;
      } else if (input.action === "call") {
        called = await this.call(tx, room, members, self.bot, turn?.agendaId ?? null, input, wake);
        // 보내지도 못하고 끝난 호출은 이 답으로 바로 알리므로, 가져간 것으로 적는다.
        if (called.wait && !called.takenAt && called.state !== "waiting" && called.state !== "running") await tx.update(chatRoomCalls).set({ takenAt: new Date() }).where(and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, called.id)));
        await bump(tx, userId);
        done = called.state === "waiting" ? `${called.toBotName}이(가) 답하는 중이라 줄을 섰습니다. 끝나는 대로 전합니다.`
          : called.state === "running" ? `${called.toBotName}에게 ${input.kind === "assign" ? "일을 맡겼습니다" : "물었습니다"}.${input.wait ? "" : " 끝나면 결과가 새 차례로 돌아옵니다. 이 차례는 여기서 마무리해도 됩니다."}`
          : `${called.toBotName}에게 보내지 못했습니다: ${called.error ?? ""}`;
      } else if (input.action === "call-result") {
        [called] = await tx.select().from(chatRoomCalls).where(and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, input.callId), eq(chatRoomCalls.fromBotId, input.botId))).limit(1);
        if (!called) throw new RelayError("NOT_FOUND", "이 호출을 찾을 수 없습니다.", 3, 404);
        // 기다리는 쪽이 물을 때 바로 마감해, 실행기의 훑기를 기다리지 않고 답을 준다.
        if (called.state === "running") { called = await this.settle(tx, room, called, wake); if (called.state !== "running") await bump(tx, userId); }
        else if (called.state === "waiting") { called = await this.startCall(tx, room, called, wake) ?? called; if (called.state !== "waiting") await bump(tx, userId); }
        // 끝난 결과를 읽었으면 가져간 것으로 적는다(가져가지 않은 결과만 새 차례로 돌려준다).
        if (called.wait && !called.takenAt && called.state !== "waiting" && called.state !== "running") await tx.update(chatRoomCalls).set({ takenAt: new Date() }).where(and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, called.id)));
        // 더 기다리지 않기로 했으면 결과를 새 차례로 돌려받게 바꾼다.
        if (input.detach && called.wait && (called.state === "waiting" || called.state === "running")) {
          [called] = await tx.update(chatRoomCalls).set({ wait: false }).where(and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, called.id))).returning();
          done = `${called!.toBotName}의 답을 더 기다리지 않습니다. 끝나면 결과가 새 차례로 돌아옵니다.`;
        }
      } else if (input.action === "invite") {
        done = await this.invite(tx, room, members, by, input.bot);
        members = await this.members(tx, room);
      } else if (input.action === "poll") {
        if (room.hostBotId !== input.botId) throw new RelayError("FORBIDDEN", "의결 요청은 매니저만 할 수 있습니다.", 2, 403);
        const agenda = await pick(undefined);
        if (agenda.state !== "open") throw new RelayError("CONFLICT", "이미 끝난 주제입니다.", 2, 409);
        const [pending] = await tx.select({ id: chatRoomMessages.id }).from(chatRoomMessages)
          .where(and(inRoom(room), eq(chatRoomMessages.agendaId, agenda.id), pendingPoll())).limit(1);
        if (pending) throw new RelayError("CONFLICT", "이 주제에 아직 답을 기다리는 의결이 있습니다.", 2, 409);
        await this.append(tx, room, [{ role: "notice", agendaId: agenda.id, notice: { kind: "poll", by, number: agenda.number, question: input.question, options: input.options } }]);
        await bump(tx, userId);
        done = "사용자에게 의결을 요청했습니다. 주제를 열어 둔 채 이번 답을 마치세요. 사용자 답변은 새 차례로 옵니다.";
      } else if (input.action === "decide") {
        const from = input.agenda === undefined ? (await agendas()).find((item) => item.id === turn?.agendaId) ?? null : await pick(input.agenda);
        const rule = await this.writeRule(tx, room, { kind: "decision", text: input.text, by, agendaId: from?.id ?? null });
        await bump(tx, userId);
        done = `결정사항 #${rule.number}을 남겼습니다. 이 방의 모든 봇이 다음 차례부터 봅니다.`;
      } else if (input.action === "rule-edit" || input.action === "rule-drop") {
        const rule = (await this.ruleRows(tx, room)).find((item) => item.number === input.rule && item.spaces.includes(room.spaceId ?? ""));
        if (!rule) throw new RelayError("NOT_FOUND", `이 방에 #${input.rule} 글이 없습니다. relay room rules로 번호를 확인하세요.`, 3, 404);
        if (rule.kind === "guide") throw new RelayError("FORBIDDEN", "공통 지침은 사용자만 고칩니다. 바꿀 것이 있으면 답에 적어 주세요.", 2, 403);
        if (room.hostBotId !== input.botId && !(rule.by.kind === "bot" && rule.by.botId === input.botId)) throw new RelayError("FORBIDDEN", "다른 쪽이 적은 결정사항은 매니저만 고치거나 뺄 수 있습니다.", 2, 403);
        if (input.action === "rule-edit") { const row = await this.editRule(tx, room, rule, { text: input.text, expectedVersion: input.version }, by); done = `결정사항 #${row.number}을 고쳤습니다(버전 ${row.version}).`; }
        else { await this.dropRule(tx, room, rule, input.version, by); done = `결정사항 #${rule.number}을 뺐습니다.`; }
        await bump(tx, userId);
      }
      const all = await agendas(), space = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
      const agendasNow = await this.agendaViews(tx, userId, all.filter((item) => item.state === "open" || item.id === turn?.agendaId));
      const response: ChatRoomSelfResponse = {
        schemaVersion: 1,
        room: {
          id: room.id, name: room.name, space: space?.name ?? null, workDirName: space?.workDirName ?? null, host: members.find((item) => item.botId === room.hostBotId)?.bot?.name ?? null,
          bots: members.filter((item) => item.bot).map((item) => ({ name: item.bot!.name, description: item.bot!.description, host: item.botId === room.hostBotId, self: item.botId === input.botId })),
        },
        agenda: agendasNow.find((item) => item.id === turn?.agendaId) ?? null,
        agendas: agendasNow,
        rules: (await this.ruleViews(tx, room, all)).filter((item) => !item.held),
        ...(done ? { done } : {}), ...(called ? { call: await this.callView(tx, called) } : {}),
      };
      if (input.action === "history") {
        const numbers = new Map(all.map((item) => [item.id, item.number]));
        const lines = (await this.recap(tx, room, input.limit)).filter((line) => line.role !== "notice");
        response.messages = lines.map((line) => ({ seq: line.seq, from: line.from, to: line.to, agenda: line.agendaId ? numbers.get(line.agendaId) ?? null : null, text: line.text, at: line.at }));
      }
      return response;
    });
  }

  // ── 안에서 쓰는 것 ─────────────────────────────────────────────

  private async locked(tx: Db, userId: string, id: string): Promise<RoomRow> {
    const [row] = await tx.select().from(chatRooms).where(oneRoom(userId, id)).for("update").limit(1);
    if (!row) throw notFound("대화방");
    return row;
  }

  private async replayed(tx: Db, room: RoomRow, requestId: string, hash: string): Promise<boolean> {
    const [known] = await tx.select({ hash: chatRoomMessages.requestHash }).from(chatRoomMessages).where(and(inRoom(room), eq(chatRoomMessages.requestId, requestId))).limit(1);
    if (known && known.hash !== hash) throw requestReused();
    return Boolean(known);
  }

  /** 방의 봇(넣은 순서). 지워진 봇은 bot이 null이다. */
  private async members(tx: Db, room: Pick<RoomRow, "userId" | "id">): Promise<Member[]> {
    const rows = await tx.select({ botId: chatRoomBots.botId, position: chatRoomBots.position, bot: nativeBots }).from(chatRoomBots)
      .leftJoin(nativeBots, and(eq(nativeBots.userId, chatRoomBots.userId), eq(nativeBots.id, chatRoomBots.botId)))
      .where(and(eq(chatRoomBots.userId, room.userId), eq(chatRoomBots.roomId, room.id))).orderBy(asc(chatRoomBots.position), asc(chatRoomBots.botId));
    return rows.map((row) => ({ botId: row.botId, position: row.position, bot: row.bot && !row.bot.deletedAt ? row.bot : null }));
  }

  /** 새로 넣을 봇이 있는 봇이고 이 PC에 있으며, 스페이스를 지정했으면 거기에 배치돼 있는지 본다. */
  private async checkBots(tx: Db, userId: string, botIds: readonly string[], space: SpaceRow | null, deviceId: string) {
    const ids = [...new Set(botIds)];
    if (!ids.length) return;
    const found = await tx.select({ id: nativeBots.id, name: nativeBots.name }).from(nativeBots).where(and(eq(nativeBots.userId, userId), inArray(nativeBots.id, ids), isNull(nativeBots.deletedAt)));
    if (found.length !== ids.length) throw new RelayError("NOT_FOUND", "넣을 봇을 찾을 수 없습니다. 봇 목록을 새로 고친 뒤 다시 해 주세요.", 3, 404);
    const bound = await tx.select({ botId: botDeviceBindings.botId }).from(botDeviceBindings).where(and(eq(botDeviceBindings.userId, userId), space?.workDir ? eq(botDeviceBindings.deviceId, deviceId) : undefined, inArray(botDeviceBindings.botId, ids)));
    if (new Set(bound.map((row) => row.botId)).size !== ids.length) throw targetUnsupported("실행 PC를 확인할 수 없거나 이 스페이스의 작업 폴더를 쓸 수 없는 봇입니다.");
    if (!space) return;
    const placed = await placedIn(tx, userId, space.id), out = found.filter((bot) => !placed.includes(bot.id));
    if (out.length) throw roomBotsUnplaced(out.map((bot) => bot.id), out.map((bot) => bot.name));
  }

  /** 이 말을 받을 봇들. 방에 있고, 지워지지 않았고, 켜져 있으며, 방의 스페이스에 배치된 봇이어야 한다(실행 직전의 재확인). */
  private async targets(tx: Db, room: RoomRow, members: readonly Member[], input: ChatRoomSay): Promise<BotRow[]> {
    const alive = members.filter((item) => item.bot).map((item) => ({ botId: item.botId, name: item.bot!.name }));
    const named = input.to?.length ? input.to : roomMentions(input.text, alive);
    if (!input.to?.length && named.length > 1 && !input.text.includes("@")) throw new RelayError("INVALID_ARGUMENT", "이름이 겹칩니다. 받을 봇을 직접 골라 주세요.");
    if (named.length > MAX_ROOM_TARGETS) throw new RelayError("INVALID_ARGUMENT", `한 번에 ${MAX_ROOM_TARGETS}개 봇까지 부를 수 있습니다.`);
    const placed = room.spaceId ? await placedIn(tx, room.userId, room.spaceId) : null;
    if (named.length) return named.map((botId) => usable(members.find((item) => item.botId === botId), placed, false));
    return [usable(room.hostBotId ? members.find((item) => item.botId === room.hostBotId) : undefined, placed, true)];
  }

  private async threadOf(tx: Db, room: Pick<RoomRow, "userId" | "id">, botId: string): Promise<ThreadRow | null> {
    const [row] = await tx.select().from(chatThreads).where(and(eq(chatThreads.userId, room.userId), eq(chatThreads.roomId, room.id), eq(chatThreads.botId, botId))).orderBy(asc(chatThreads.createdAt)).limit(1);
    return row ?? null;
  }

  /** 그 봇의 이 방 실행 채팅을 잠가 돌려준다. 처음 말을 받는 봇이면 만든다. */
  private async threadFor(tx: Db, room: RoomRow, bot: BotRow, at: Date): Promise<ThreadRow> {
    const known = await this.threadOf(tx, room, bot.id);
    if (known) return lockThread(tx, room.userId, known.id);
    const id = newId("cht");
    await tx.insert(chatThreads).values({
      userId: room.userId, id, adapterId: NATIVE_ADAPTER, targetId: `${NATIVE_ADAPTER}:${bot.id}`, targetName: bot.name, botId: bot.id, executionDeviceId: await botDevice(tx, room.userId, bot.id, room.executionDeviceId), agent: NATIVE_BOT_ENGINE_LABELS[bot.engine as NativeBotEngine],
      origin: "manual", title: room.name, spaceId: room.spaceId, roomId: room.id, createdAt: at, updatedAt: at, lastMessageAt: at,
    });
    return lockThread(tx, room.userId, id);
  }

  /** 답하는 중인 봇의 ID. only를 주면 그 봇들 가운데에서만 본다. */
  private async busy(tx: Db, room: Pick<RoomRow, "userId" | "id">, only: readonly string[] | null): Promise<string[]> {
    const rows = await tx.select({ botId: chatThreads.botId }).from(chatThreads)
      .innerJoin(chatTurns, and(eq(chatTurns.userId, chatThreads.userId), eq(chatTurns.threadId, chatThreads.id), inArray(chatTurns.state, LIVE)))
      .where(and(eq(chatThreads.userId, room.userId), eq(chatThreads.roomId, room.id)));
    return [...new Set(rows.map((row) => row.botId).filter((botId): botId is string => Boolean(botId) && (!only || only.includes(botId!))))];
  }

  private async open(tx: Db, room: RoomRow, number: number, title: string, by: ChatRoomActor, at: Date): Promise<AgendaRow> {
    const [row] = await tx.insert(chatRoomAgendas).values({ userId: room.userId, roomId: room.id, id: newId("agd"), number, title, openedBy: by, createdAt: at }).returning();
    return row!;
  }

  private async cancelPolls(tx: Db, room: RoomRow, agendaId?: string) {
    await tx.update(chatRoomMessages).set({ notice: sql`${chatRoomMessages.notice} || '{"cancelled":true}'::jsonb` })
      .where(and(inRoom(room), pendingPoll(), agendaId ? eq(chatRoomMessages.agendaId, agendaId) : undefined));
  }

  private async close(tx: Db, room: RoomRow, agenda: AgendaRow, by: ChatRoomActor, result: string | null) {
    const at = new Date();
    await this.cancelPolls(tx, room, agenda.id);
    await tx.update(chatRoomAgendas).set({ state: "done", closedBy: by, result, closedAt: at }).where(and(eq(chatRoomAgendas.userId, room.userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, agenda.id)));
    const [now] = await tx.select().from(chatRooms).where(oneRoom(room.userId, room.id)).limit(1);
    await tx.insert(chatRoomMessages).values({ userId: room.userId, roomId: room.id, id: newId("rmsg"), seq: now!.nextSeq, role: "notice", agendaId: agenda.id, notice: { kind: "agenda-closed", by, number: agenda.number, title: agenda.title, result }, createdAt: at });
    await tx.update(chatRooms).set({ nextSeq: now!.nextSeq + 1, messageCount: now!.messageCount + 1, updatedAt: at }).where(oneRoom(room.userId, room.id));
    // 안건이 끝나면 그 안건에서 비롯된 호출도 멈춘다. 줄을 선 것은 보내지 않고, 도는 답은 끝까지 돌되 결과를 돌려주지 않는다.
    const dropped = await tx.update(chatRoomCalls).set({ state: "cancelled", error: "주제가 끝나 보내지 않았습니다.", endedAt: at })
      .where(and(eq(chatRoomCalls.userId, room.userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.agendaId, agenda.id), eq(chatRoomCalls.state, "waiting"))).returning({ id: chatRoomCalls.id });
    if (dropped.length) await this.append(tx, room, [{ role: "notice", agendaId: agenda.id, notice: { kind: "calls-cancelled", number: agenda.number, count: dropped.length } }]);
    await bump(tx, room.userId);
  }

  /** 방에 줄을 덧붙이고 방의 순번과 말 수를 올린다. 방을 잠근 뒤에 부른다. */
  private async append(tx: Db, room: Pick<RoomRow, "userId" | "id">, lines: readonly (Partial<LineRow> & { role: string })[], extra: Partial<RoomRow> = {}): Promise<void> {
    const [now] = await tx.select({ nextSeq: chatRooms.nextSeq, messageCount: chatRooms.messageCount }).from(chatRooms).where(oneRoom(room.userId, room.id)).limit(1);
    const at = new Date();
    let seq = now!.nextSeq;
    for (const line of lines) { await tx.insert(chatRoomMessages).values({ userId: room.userId, roomId: room.id, id: newId("rmsg"), seq, createdAt: at, ...line }); seq += 1; }
    await tx.update(chatRooms).set({ nextSeq: seq, messageCount: now!.messageCount + lines.length, updatedAt: at, ...extra }).where(oneRoom(room.userId, room.id));
  }

  // ── 봇이 봇을 부른다 ───────────────────────────────────────────

  /**
   * 방의 다른 봇을 부른다(`relay room assign|ask`). 새 일을 맡기는 것은 매니저만 하고, 묻거나 검토를 요청하는 것은 누구나 한다.
   * 받을 봇이 답하는 중이면 줄을 서고, 한가하면 바로 차례를 접수한다. 안건이 끝났거나 사용자의 말 뒤로 한도를 넘겼으면 받지 않는다.
   */
  private async call(tx: Db, room: RoomRow, members: readonly Member[], from: BotRow, agendaId: string | null, input: Extract<ChatRoomSelf, { action: "call" }>, wake: Wake[]): Promise<CallRow> {
    const userId = room.userId, own = and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id));
    const [known] = await tx.select().from(chatRoomCalls).where(and(own, eq(chatRoomCalls.requestId, input.requestId))).limit(1);
    if (known) return known;
    if (input.kind === "assign" && room.hostBotId !== from.id) throw new RelayError("FORBIDDEN", "새 일을 맡기는 것은 매니저만 합니다. 다른 봇의 의견이나 검토가 필요하면 `relay room ask`를 쓰세요.", 2, 403);
    const [agenda] = agendaId ? await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, agendaId))).limit(1) : [];
    if (!agenda) throw new RelayError("NOT_FOUND", "이 차례에 이어진 주제가 없습니다.", 3, 404);
    if (agenda.state !== "open") throw roomCallLimit(`주제 #${agenda.number}은 끝났습니다. 끝난 주제에서는 다른 봇을 부르지 않습니다.`);
    const member = members.find((item) => item.botId === input.to) ?? members.find((item) => item.bot && sameName(item.bot.name, input.to));
    if (!member) throw new RelayError("NOT_FOUND", `이 방에 「${input.to}」(이)라는 봇이 없습니다. 방의 봇: ${members.filter((item) => item.bot && item.botId !== from.id).map((item) => item.bot!.name).join(", ") || "없음"}`, 3, 404);
    if (member.botId === from.id) throw new RelayError("INVALID_ARGUMENT", "자기 자신은 부를 수 없습니다.");
    const to = usable(member, room.spaceId ? await placedIn(tx, userId, room.spaceId) : null, false);
    // 사용자의 마지막 말(예약이 시킨 말도 같다) 뒤로만 봇끼리 이어 간다.
    const [human] = await tx.select({ at: chatRoomMessages.createdAt }).from(chatRoomMessages)
      .where(and(inRoom(room), eq(chatRoomMessages.agendaId, agenda.id), sql`(${chatRoomMessages.role} = 'user' OR (${chatRoomMessages.role} = 'call' AND ${chatRoomMessages.callKind} = 'schedule'))`)).orderBy(desc(chatRoomMessages.seq)).limit(1);
    const since = human?.at ?? agenda.createdAt;
    if (Date.now() - since.getTime() > ROOM_AUTONOMY_MS) throw roomCallLimit(`사용자의 마지막 말 뒤 ${ROOM_AUTONOMY_MS / 3_600_000}시간이 지났습니다. 다른 봇을 더 부르지 말고, 지금까지의 결과를 사용자에게 보고하고 기다려 주세요.`);
    // 결과를 돌려주는 호출(report)은 세지 않는다. 봇이 스스로 다른 봇을 부른 횟수만 센다.
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(chatRoomCalls).where(and(own, eq(chatRoomCalls.agendaId, agenda.id), inArray(chatRoomCalls.kind, ["assign", "ask"]), gt(chatRoomCalls.createdAt, since))) as [{ n: number }];
    if (n >= MAX_ROOM_AUTO_CALLS) throw roomCallLimit(`사용자의 말 한 번 뒤로 봇끼리 ${MAX_ROOM_AUTO_CALLS}번을 불렀습니다. 다른 봇을 더 부르지 말고, 지금까지의 결과를 사용자에게 보고하고 기다려 주세요.`);
    // 서로의 답을 기다리며 멈추지 않게 한다: 받을 봇이 지금 나의 답을 기다리고 있으면 기다리는 호출은 받지 않는다.
    if (input.wait) {
      const [facing] = await tx.select({ id: chatRoomCalls.id }).from(chatRoomCalls).where(and(own, eq(chatRoomCalls.fromBotId, to.id), eq(chatRoomCalls.toBotId, from.id), eq(chatRoomCalls.wait, true), inArray(chatRoomCalls.state, ["waiting", "running"]))).limit(1);
      if (facing) throw roomBusy(`${to.name}이(가) 지금 당신의 답을 기다리고 있습니다. 먼저 답을 끝내거나 \`--no-wait\`로 불러 결과를 새 차례로 받으세요.`);
    }
    const [made] = await tx.insert(chatRoomCalls).values({
      userId, roomId: room.id, id: newId("call"), agendaId: agenda.id, kind: input.kind, fromBotId: from.id, fromBotName: from.name, toBotId: to.id, toBotName: to.name, body: input.text, wait: input.wait, requestId: input.requestId,
    }).returning();
    await this.append(tx, room, [{ role: "call", agendaId: agenda.id, botId: from.id, botName: from.name, targets: [{ botId: to.id, name: to.name }], body: input.text, callId: made!.id, callKind: input.kind }], { preview: chatPreviewOf(input.text, []), lastMessageAt: new Date() });
    return await this.startCall(tx, room, made!, wake) ?? made!;
  }

  /** 줄을 선 호출을 시작한다. 받을 봇이 아직 답하는 중이면 그대로 둔다(null). 안건이 끝났거나 받을 수 없는 봇이면 그 까닭으로 끝낸다. */
  private async startCall(tx: Db, room: RoomRow, call: CallRow, wake: Wake[]): Promise<CallRow | null> {
    const userId = room.userId, one = and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, call.id));
    const end = async (state: "failed" | "cancelled", error: string) => (await tx.update(chatRoomCalls).set({ state, error, endedAt: new Date() }).where(one).returning())[0]!;
    const [agenda] = await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, call.agendaId))).limit(1);
    if (!agenda || agenda.state !== "open") return end("cancelled", "주제가 끝나 보내지 않았습니다.");
    const members = await this.members(tx, room);
    const space = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
    let to: BotRow;
    try { to = usable(members.find((item) => item.botId === call.toBotId), room.spaceId ? await placedIn(tx, userId, room.spaceId) : null, false); }
    catch (error) { return end("failed", error instanceof Error ? error.message : "받을 봇을 쓸 수 없습니다."); }
    const thread = await this.threadOf(tx, room, to.id);
    if (thread && await liveTurn(tx, userId, thread.id)) return null;
    const lead = call.kind === "assign" ? `매니저 「${call.fromBotName}」이(가) 당신에게 맡긴 일입니다. 끝내면 결과가 매니저에게 전해집니다. 결과와 확인한 방법을 분명히 적습니다.`
      : call.kind === "ask" ? `「${call.fromBotName}」이(가) 당신에게 묻거나 검토를 요청한 말입니다. 답은 그 봇에게 전해집니다.`
      : "당신이 다른 봇에게 맡기거나 물은 일의 결과입니다. 확인해 다음 일을 정하고, 주제의 일이 끝났으면 사용자에게 보고한 뒤 주제를 닫습니다.";
    let sent;
    try {
      const source = (await this.threadOf(tx, room, call.fromBotId))?.executionDeviceId ?? room.executionDeviceId;
      sent = await this.send(tx, { room, space, members, agenda, at: new Date(), recap: await this.recap(tx, room) }, to, { source, requestId: `call-${call.id}`.slice(0, 120), hash: digestOf("room-call", call.id), kind: "chat", text: call.body, attachments: [], lead });
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      if (error.code === "ROOM_BUSY") return null;
      return end("failed", error.message);
    }
    await this.append(tx, room, [{ role: "bot", agendaId: agenda.id, botId: to.id, botName: to.name, threadId: sent.threadId, turnId: sent.turnId, replyId: sent.replyId, callId: call.id }], { lastMessageAt: new Date() });
    wake.push(sent);
    return (await tx.update(chatRoomCalls).set({ state: "running", threadId: sent.threadId, turnId: sent.turnId, replyId: sent.replyId, startedAt: new Date() }).where(one).returning())[0]!;
  }

  /**
   * 받은 봇의 답이 끝난 호출을 마감하고, 결과를 부른 봇에게 돌려준다(report).
   * 기다려 받는 호출(wait)은 부른 봇이 가져갈 때까지 둔다. 끝을 모르는 답(확인 필요)은 사용자가 가릴 때까지 그대로 둔다.
   */
  private async settle(tx: Db, room: RoomRow, call: CallRow, wake: Wake[]): Promise<CallRow> {
    const userId = room.userId;
    const [turn] = call.threadId && call.turnId ? await tx.select({ state: chatTurns.state, error: chatTurns.error }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, call.threadId), eq(chatTurns.id, call.turnId))).limit(1) : [];
    if (turn && LIVE.includes(turn.state)) return call;
    const done = turn?.state === "done", error = done ? null : turn?.error ?? "답의 기록이 지워졌습니다.";
    const [ended] = await tx.update(chatRoomCalls).set({ state: done ? "done" : "failed", error, endedAt: new Date() }).where(and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, call.id))).returning();
    if (call.kind !== "report" && !call.wait) await this.report(tx, room, ended!, wake);
    return ended!;
  }

  /** 끝난 호출의 결과를 부른 봇에게 새 차례로 돌려준다. 사용자가 멈춘 답과 끝난 안건의 결과는 돌려주지 않는다. */
  private async report(tx: Db, room: RoomRow, call: CallRow, wake: Wake[]): Promise<void> {
    const userId = room.userId, done = call.state === "done", error = call.error;
    const [turn] = call.threadId && call.turnId ? await tx.select({ state: chatTurns.state }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, call.threadId), eq(chatTurns.id, call.turnId))).limit(1) : [];
    if (turn?.state === "stopped") return;
    const [agenda] = await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, call.agendaId))).limit(1);
    if (!agenda || agenda.state !== "open") return;
    const [reply] = call.threadId && call.replyId ? await tx.select({ body: chatMessages.body }).from(chatMessages).where(and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, call.threadId), eq(chatMessages.id, call.replyId))).limit(1) : [];
    const label = CALL_LABELS[call.kind as "assign"];
    const body = [
      done ? `「${call.toBotName}」이(가) ${call.kind === "assign" ? "맡은 일을 끝냈습니다" : "답했습니다"} (${label} · 주제 #${agenda.number}).` : `「${call.toBotName}」이(가) ${call.kind === "assign" ? "맡은 일을 끝내지 못했습니다" : "답하지 못했습니다"} (${label} · 주제 #${agenda.number}).`,
      `${call.kind === "assign" ? "맡긴 일" : "물은 것"}: ${clip(call.body, 300)}`,
      "", done ? "결과:" : "까닭:", done ? cut(reply?.body ?? "", REPORT_CHARS) || "(빈 답)" : error ?? "",
    ].join("\n");
    const [made] = await tx.insert(chatRoomCalls).values({
      userId, roomId: room.id, id: newId("call"), agendaId: agenda.id, kind: "report", fromBotId: call.toBotId, fromBotName: call.toBotName, toBotId: call.fromBotId, toBotName: call.fromBotName, body, parentId: call.id,
      requestId: `report-${call.id}`.slice(0, 120),
    }).onConflictDoNothing().returning();
    if (!made) return;
    await this.append(tx, room, [{ role: "call", agendaId: agenda.id, botId: call.toBotId, botName: call.toBotName, targets: [{ botId: call.fromBotId, name: call.fromBotName }], body, callId: made.id, callKind: "report" }]);
    await this.startCall(tx, room, made, wake);
  }

  /**
   * 기다려 받기로 한 호출이 끝났는데 부른 봇이 결과를 가져가지 않고 차례를 끝냈으면 새 차례로 돌려준다
   * (기다리던 명령이 에이전트 도구의 시간 제한에 끊겼을 때 결과를 잃지 않게 한다). 부른 봇이 아직 답하는 중이거나 답이 막 끝났으면 그대로 둔다.
   */
  private async handBack(tx: Db, room: RoomRow, call: CallRow, wake: Wake[]): Promise<boolean> {
    if (call.endedAt && Date.now() - call.endedAt.getTime() < HAND_BACK_MS) return false;
    const thread = await this.threadOf(tx, room, call.fromBotId);
    if (thread && await liveTurn(tx, room.userId, thread.id)) return false;
    await tx.update(chatRoomCalls).set({ takenAt: new Date() }).where(and(eq(chatRoomCalls.userId, room.userId), eq(chatRoomCalls.roomId, room.id), eq(chatRoomCalls.id, call.id)));
    await this.report(tx, room, call, wake);
    return true;
  }

  /**
   * 사용자의 방에서 이어 갈 호출을 훑는다: 답이 끝난 호출을 마감해 결과를 돌려주고, 줄을 선 호출 가운데 받을 봇이 한가해진 것을 시작한다.
   * 호출의 상태는 모두 저장소에 있으므로 서버나 PC가 다시 떠도 여기서 이어진다. 실행기가 일을 가지러 올 때마다 불린다.
   */
  async advance(userId: string, _deviceId: string): Promise<void> {
    const live = await this.db.select({ roomId: chatRoomCalls.roomId }).from(chatRoomCalls)
      .where(and(eq(chatRoomCalls.userId, userId), sql`(${chatRoomCalls.state} IN ('waiting', 'running') OR (${chatRoomCalls.wait} AND ${chatRoomCalls.takenAt} IS NULL))`)).orderBy(asc(chatRoomCalls.createdAt)).limit(60);
    if (!live.length) return;
    const wake: Wake[] = [];
    for (const roomId of new Set(live.map((row) => row.roomId))) {
      await this.db.transaction(async (tx) => {
        const [found] = await tx.select({ id: chatRooms.id }).from(chatRooms).where(oneRoom(userId, roomId)).limit(1);
        if (!found) return;
        const room = await this.locked(tx, userId, roomId);
        const own = and(eq(chatRoomCalls.userId, userId), eq(chatRoomCalls.roomId, roomId));
        let changed = false;
        for (const call of await tx.select().from(chatRoomCalls).where(and(own, eq(chatRoomCalls.state, "running"))).orderBy(asc(chatRoomCalls.createdAt))) {
          if ((await this.settle(tx, room, call, wake)).state !== "running") changed = true;
        }
        for (const call of await tx.select().from(chatRoomCalls).where(and(own, eq(chatRoomCalls.wait, true), isNull(chatRoomCalls.takenAt), inArray(chatRoomCalls.state, ["done", "failed", "cancelled"]))).orderBy(asc(chatRoomCalls.createdAt))) {
          if (await this.handBack(tx, room, call, wake)) changed = true;
        }
        for (const call of await tx.select().from(chatRoomCalls).where(and(own, eq(chatRoomCalls.state, "waiting"))).orderBy(asc(chatRoomCalls.createdAt))) {
          if (await this.startCall(tx, room, call, wake)) changed = true;
        }
        if (changed) await bump(tx, userId);
      });
    }
    for (const item of wake) this.signals.notify(ChatSignals.device(userId, item.deviceId), ChatSignals.thread(userId, item.threadId));
  }

  /** 매니저가 기존 봇을 방에 들인다. 실행 PC가 등록된 켜진 봇이어야 하고, 스페이스를 지정한 방이면 그 스페이스에 배치된 봇이어야 한다. 봇을 새로 만들지는 못한다. */
  private async invite(tx: Db, room: RoomRow, members: readonly Member[], by: ChatRoomActor & { kind: "bot" }, asked: string): Promise<string> {
    const userId = room.userId;
    if (room.hostBotId !== by.botId) throw new RelayError("FORBIDDEN", "봇을 방에 들이는 것은 매니저만 합니다.", 2, 403);
    const here = await tx.selectDistinct({ bot: nativeBots }).from(nativeBots)
      .innerJoin(botDeviceBindings, and(eq(botDeviceBindings.userId, nativeBots.userId), eq(botDeviceBindings.botId, nativeBots.id)))
      .where(and(eq(nativeBots.userId, userId), isNull(nativeBots.deletedAt)));
    const bot = here.find((row) => row.bot.id === asked)?.bot ?? here.find((row) => sameName(row.bot.name, asked))?.bot;
    if (!bot) throw new RelayError("NOT_FOUND", `「${asked}」(이)라는 봇을 찾을 수 없습니다. 새 봇은 사용자의 동의가 필요합니다. 있는 봇: ${here.map((row) => row.bot.name).join(", ") || "없음"}`, 3, 404);
    if (members.some((item) => item.botId === bot.id)) return `${bot.name}은(는) 이미 이 방에 있습니다.`;
    if (!bot.enabled) throw new RelayError("CONFLICT", `${bot.name}은(는) 꺼 둔 봇입니다. 주인이 봇 설정에서 켜야 들일 수 있습니다.`, 2, 409);
    if (members.length >= MAX_ROOM_BOTS) throw new RelayError("INVALID_ARGUMENT", `방의 봇은 ${MAX_ROOM_BOTS}개까지입니다.`);
    await this.checkBots(tx, userId, [bot.id], room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null, room.executionDeviceId);
    await tx.insert(chatRoomBots).values({ userId, roomId: room.id, botId: bot.id, position: Math.max(-1, ...members.map((item) => item.position)) + 1 });
    await this.append(tx, room, [{ role: "notice", notice: { kind: "bots-changed", joined: [bot.name], left: [], by } }], { version: room.version + 1 });
    await bump(tx, userId);
    return `${bot.name}을(를) 방에 들였습니다. \`relay room assign\`이나 \`relay room ask\`로 부를 수 있습니다.`;
  }

  /** 호출 하나를 부른 봇이 읽을 꼴로. 끝났으면 받은 봇의 답을 싣는다. */
  private async callView(tx: Db, call: CallRow): Promise<NonNullable<ChatRoomSelfResponse["call"]>> {
    const [reply] = call.state === "done" && call.threadId && call.replyId ? await tx.select({ body: chatMessages.body }).from(chatMessages).where(and(eq(chatMessages.userId, call.userId), eq(chatMessages.threadId, call.threadId), eq(chatMessages.id, call.replyId))).limit(1) : [];
    return { id: call.id, kind: call.kind as "assign", state: call.state as ChatRoomCallState, to: call.toBotName, reply: reply?.body ?? null, error: call.error };
  }

  /**
   * 대화방 예약이 돌 때가 됐다. 방에 예약이 시킨 말을 남기고 매니저(host)나 예약의 봇(bot)에게 차례를 접수한다.
   * 열린 안건이 있으면 거기에 잇고, 없으면 예약의 이름으로 안건을 연다. 방의 스페이스가 예약을 저장한 뒤에 바뀌었으면 돌리지 않는다(새 위치에서 돌기 전에 다시 확인한다).
   */
  async scheduled(userId: string, deviceId: string, input: ExecutionOpenInput): Promise<ExecutionOpenResponse> {
    const target = input.room!, hash = digestOf("room-open", target.id, target.target, input.botId, input.text);
    const result = await this.db.transaction(async (tx): Promise<ExecutionOpenResponse> => {
      await lockUser(tx, userId);
      const [known] = await tx.select().from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.requestId, input.requestId), sql`${chatTurns.kind} <> 'chat'`)).limit(1);
      // 예약이 연 안건인지. 「지금 실행」으로 연 것도 그 예약의 것이다.
      const ownAgenda = (agenda: Pick<AgendaRow, "id" | "openedBy">) => ({ agenda: { id: agenda.id, own: agenda.openedBy.kind === "schedule" && Boolean(input.scheduleId) && agenda.openedBy.scheduleId === input.scheduleId } });
      if (known) {
        const [agenda] = known.agendaId ? await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, target.id), eq(chatRoomAgendas.id, known.agendaId))).limit(1) : [];
        return { schemaVersion: 1, threadId: known.threadId, turnId: known.id, runId: (await dispatchOf(tx, userId, known.threadId, known.id))!.runId, replayed: true, ...(agenda ? ownAgenda(agenda) : {}) };
      }
      const [found] = await tx.select({ id: chatRooms.id }).from(chatRooms).where(oneRoom(userId, target.id)).limit(1);
      if (!found) throw new RelayError("NOT_FOUND", "예약한 대화방을 찾을 수 없습니다. 지워졌을 수 있습니다.", 3, 404);
      const room = await this.locked(tx, userId, target.id);
      const space = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
      if ((room.spaceId ?? null) !== (target.spaceId ?? null) || (space?.workDir ?? null) !== (target.workDir ?? null)) throw new RelayError("CONFLICT", "대화방의 스페이스나 작업 디렉토리가 예약을 저장한 뒤에 바뀌었습니다. 대화방 설정의 예약에서 확인하고 다시 저장해 주세요.", 2, 409);
      const members = await this.members(tx, room), placed = room.spaceId ? await placedIn(tx, userId, room.spaceId) : null;
      const bot = target.target === "host" ? usable(room.hostBotId ? members.find((item) => item.botId === room.hostBotId) : undefined, placed, true) : usable(members.find((item) => item.botId === input.botId), placed, false);
      if (await botDevice(tx, userId, bot.id, room.executionDeviceId) !== deviceId) throw targetUnsupported("예약한 봇의 실행 PC가 다릅니다.");
      const thread = await this.threadOf(tx, room, bot.id), busy = thread && await liveTurn(tx, userId, thread.id);
      if (busy) throw turnBusy(busy.id);
      const at = new Date(), name = clip(input.title.replace(/^예약:\s*/, ""), 60) || "예약";
      const lines: (Partial<LineRow> & { role: string })[] = [];
      let [agenda] = await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.state, "open"))).orderBy(desc(chatRoomAgendas.number)).limit(1);
      let nextAgenda = room.nextAgenda;
      if (!agenda) {
        agenda = await this.open(tx, room, nextAgenda, name, { kind: "schedule", title: name, ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}) }, at);
        nextAgenda += 1;
        lines.push({ role: "notice", agendaId: agenda.id, notice: { kind: "agenda-opened", by: { kind: "schedule", title: name }, number: agenda.number, title: agenda.title } });
      }
      const sent = await this.send(tx, { room, space, members, agenda, at, recap: await this.recap(tx, room) }, bot, {
        source: deviceId, requestId: input.requestId, hash, kind: "schedule", text: input.text, attachments: [],
        lead: `정해 둔 예약 「${name}」이 시킨 말입니다. 사용자는 자리에 없을 수 있습니다. 허락된 범위에서 일하고, 사용자의 판단이 필요한 것만 남겨 결과를 방에 적습니다.`,
        occurrence: input.schedule ? { scheduleId: input.schedule.id, plannedAt: new Date(input.schedule.plannedAt) } : null,
      });
      lines.push({ role: "call", agendaId: agenda.id, botName: name, targets: [{ botId: bot.id, name: bot.name }], body: input.text, callKind: "schedule" });
      lines.push({ role: "bot", agendaId: agenda.id, botId: bot.id, botName: bot.name, threadId: sent.threadId, turnId: sent.turnId, replyId: sent.replyId });
      await this.append(tx, room, lines, { nextAgenda, preview: chatPreviewOf(input.text, []), lastMessageAt: at });
      await bump(tx, userId);
      return { schemaVersion: 1, threadId: sent.threadId, turnId: sent.turnId, runId: sent.runId, replayed: false, ...ownAgenda(agenda) };
    });
    this.signals.notify(ChatSignals.device(userId, deviceId), ChatSignals.thread(userId, result.threadId));
    return result;
  }

  /** 지난 agoMs 동안 열리거나 끝난 안건(새것이 앞). 이벤트 예약이 살핀다. 시각은 저장소의 시계라 지금 시각을 함께 준다. */
  async agendaFeed(userId: string, agoMs: number): Promise<ChatRoomAgendaFeed> {
    const now = Date.now(), since = new Date(now - Math.min(agoMs, MAX_AGENDA_FEED_MS));
    const rows = await this.db.select({ agenda: chatRoomAgendas, name: chatRooms.name }).from(chatRoomAgendas)
      .innerJoin(chatRooms, and(eq(chatRooms.userId, chatRoomAgendas.userId), eq(chatRooms.id, chatRoomAgendas.roomId)))
      .where(and(eq(chatRoomAgendas.userId, userId), or(gte(chatRoomAgendas.createdAt, since), gte(chatRoomAgendas.closedAt, since))))
      .orderBy(desc(sql`coalesce(${chatRoomAgendas.closedAt}, ${chatRoomAgendas.createdAt})`), desc(chatRoomAgendas.id)).limit(MAX_AGENDA_FEED_ITEMS);
    const agendas = await this.agendaViews(this.db, userId, rows.map((row) => row.agenda));
    return { schemaVersion: 1, now, items: rows.map((row, index) => ({ room: { id: row.agenda.roomId, name: row.name }, agenda: agendas[index]! })) };
  }

  /** 그 봇이 이 방에서 마지막으로 말한 자리(없으면 0). 그 뒤에 오간 말만 「그사이」로 건넨다. */
  private async lastSpoke(tx: Db, room: RoomRow, botId: string): Promise<number> {
    const [row] = await tx.select({ seq: chatRoomMessages.seq }).from(chatRoomMessages).where(and(inRoom(room), eq(chatRoomMessages.role, "bot"), eq(chatRoomMessages.botId, botId))).orderBy(desc(chatRoomMessages.seq)).limit(1);
    return row?.seq ?? 0;
  }

  /**
   * 방에서 오간 말을 봇이 읽을 꼴로(오래된 것부터). 스페이스를 바꾼 뒤에는 그 앞의 말을 건네지 않는다
   * (앞 스페이스의 대화는 사용자가 다시 말해 준 것만 넘어간다).
   */
  private async recap(tx: Db, room: RoomRow, limit = RECAP_LINES * 3): Promise<Recap[]> {
    const [moved] = await tx.select({ seq: chatRoomMessages.seq }).from(chatRoomMessages).where(and(inRoom(room), eq(chatRoomMessages.role, "notice"), sql`${chatRoomMessages.notice}->>'kind' = 'space-changed'`)).orderBy(desc(chatRoomMessages.seq)).limit(1);
    const rows = (await tx.select().from(chatRoomMessages).where(and(inRoom(room), gt(chatRoomMessages.seq, moved?.seq ?? 0), inArray(chatRoomMessages.role, ["user", "bot", "call"]))).orderBy(desc(chatRoomMessages.seq)).limit(limit)).reverse();
    const replies = await this.replies(tx, room.userId, rows);
    return rows.map((row) => {
      const reply = row.replyId ? replies.get(row.replyId) : undefined;
      // 결과 회신은 받은 봇의 답을 다시 적은 것이라 건네지 않는다(그 답이 이미 방에 있다).
      const said = row.role === "call" && row.callKind === "report" ? "" : row.body;
      return {
        seq: row.seq, role: row.role, botId: row.botId, from: row.role === "user" ? "사용자" : row.role === "call" && !row.botId ? "예약" : row.botName ?? "봇", to: row.targets.map((item) => item.name), agendaId: row.agendaId,
        text: row.role === "bot" ? (reply?.state === "working" ? "(답하는 중)" : reply?.body ?? "") : said, at: row.createdAt.getTime(),
      };
    });
  }

  private async replies(tx: Db, userId: string, rows: readonly LineRow[]) {
    const ids = rows.filter((row) => row.role === "bot" && row.replyId).map((row) => row.replyId!);
    const found = ids.length ? await tx.select().from(chatMessages).where(and(eq(chatMessages.userId, userId), inArray(chatMessages.id, ids))) : [];
    return new Map(found.map((row) => [row.id, row]));
  }

  private async lines(tx: Db, room: RoomRow, rows: readonly LineRow[]): Promise<ChatRoomMessage[]> {
    const replies = await this.replies(tx, room.userId, rows);
    const live = await tx.select({ turn: chatTurns, runId: chatDispatch.runId }).from(chatTurns)
      .innerJoin(chatThreads, and(eq(chatThreads.userId, chatTurns.userId), eq(chatThreads.id, chatTurns.threadId)))
      .innerJoin(chatDispatch, and(eq(chatDispatch.userId, chatTurns.userId), eq(chatDispatch.threadId, chatTurns.threadId), eq(chatDispatch.turnId, chatTurns.id)))
      .where(and(eq(chatTurns.userId, room.userId), eq(chatThreads.roomId, room.id), inArray(chatTurns.state, LIVE)));
    const pending = new Map(live.map((item) => [item.turn.id, pendingOf(item.turn, item.runId)]));
    const callIds = rows.filter((row) => row.role === "call" && row.callId).map((row) => row.callId!);
    const calls = new Map((callIds.length ? await tx.select({ id: chatRoomCalls.id, state: chatRoomCalls.state, error: chatRoomCalls.error, turnId: chatRoomCalls.turnId }).from(chatRoomCalls).where(and(eq(chatRoomCalls.userId, room.userId), eq(chatRoomCalls.roomId, room.id), inArray(chatRoomCalls.id, callIds))) : []).map((row) => [row.id, row]));
    return rows.map((row): ChatRoomMessage => {
      const base = { id: row.id, seq: row.seq, agendaId: row.agendaId, attachments: row.attachments, createdAt: row.createdAt.getTime() };
      if (row.role === "notice") return { ...base, role: "notice", text: "", updatedAt: base.createdAt, notice: row.notice! };
      if (row.role === "call") {
        const call = row.callId ? calls.get(row.callId) : undefined, kind = (row.callKind ?? "ask") as ChatRoomCallKind;
        return {
          // 결과 회신의 글은 바로 위에 있는 그 봇의 답을 다시 적은 것이라 화면에는 싣지 않는다.
          ...base, role: "call", text: kind === "report" ? "" : row.body, updatedAt: base.createdAt, to: row.targets, ...(row.botId ? { from: { botId: row.botId, name: row.botName ?? "봇" } } : {}),
          call: { id: row.callId, kind, state: (call?.state ?? "done") as ChatRoomCallState, ...(call?.turnId && (kind === "ask" || kind === "assign") ? { turnId: call.turnId } : {}), ...(call?.error ? { error: call.error } : {}), ...(kind === "schedule" ? { title: row.botName ?? "" } : {}) },
        };
      }
      if (row.role === "user") return { ...base, role: "user", text: row.body, updatedAt: base.createdAt, to: row.targets, ...(row.steered ? { steered: true } : {}) };
      const reply = row.replyId ? replies.get(row.replyId) : undefined;
      return {
        ...base, role: "bot", text: reply?.body ?? "", attachments: reply?.attachments ?? [], updatedAt: reply?.updatedAt.getTime() ?? base.createdAt, botId: row.botId ?? undefined, botName: row.botName ?? undefined,
        state: (reply?.state ?? "failed") as ChatMessageState, activity: reply?.activity ?? null, error: reply ? reply.error : "이 답의 기록이 지워졌습니다.",
        engine: reply?.engine && reply.engine !== "external" ? reply.engine as NativeBotEngine : null, observedModel: reply?.observedModel ?? null,
        ...(row.threadId ? { chatId: row.threadId } : {}), ...(row.turnId ? { turnId: row.turnId, pending: pending.get(row.turnId) ?? null } : {}),
      };
    });
  }

  private async views(tx: Db, userId: string, rows: readonly RoomRow[]): Promise<ChatRoom[]> {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const members = await tx.select({ roomId: chatRoomBots.roomId, botId: chatRoomBots.botId, bot: nativeBots }).from(chatRoomBots)
      .leftJoin(nativeBots, and(eq(nativeBots.userId, chatRoomBots.userId), eq(nativeBots.id, chatRoomBots.botId)))
      .where(and(eq(chatRoomBots.userId, userId), inArray(chatRoomBots.roomId, ids))).orderBy(asc(chatRoomBots.position), asc(chatRoomBots.botId));
    const bindings = await tx.select({ botId: botDeviceBindings.botId, deviceId: botDeviceBindings.deviceId }).from(botDeviceBindings).where(eq(botDeviceBindings.userId, userId));
    const bound = new Set(bindings.map((row) => `${row.deviceId}\n${row.botId}`));
    const registered = new Set(bindings.map((row) => row.botId));
    const threads = await tx.select({ roomId: chatThreads.roomId, botId: chatThreads.botId, state: chatThreads.state, preview: chatThreads.preview, lastMessageAt: chatThreads.lastMessageAt }).from(chatThreads).where(and(eq(chatThreads.userId, userId), inArray(chatThreads.roomId, ids)));
    const spaceIds = [...new Set(rows.map((row) => row.spaceId).filter((item): item is string => Boolean(item)))];
    const spaces = new Map<string, SpaceRow>();
    for (const spaceId of spaceIds) { const space = await spaceOf(tx, userId, spaceId); if (space) spaces.set(spaceId, space); }
    const placed = new Map<string, string[]>();
    for (const spaceId of spaces.keys()) placed.set(spaceId, await placedIn(tx, userId, spaceId));
    // 답하다가 사용자의 허락·답을 기다리거나, 끝을 몰라 사용자의 확인을 기다리는 봇.
    const asks = await tx.select({ roomId: chatThreads.roomId, botId: chatThreads.botId }).from(chatTurns)
      .innerJoin(chatThreads, and(eq(chatThreads.userId, chatTurns.userId), eq(chatThreads.id, chatTurns.threadId)))
      .innerJoin(chatMessages, and(eq(chatMessages.userId, chatTurns.userId), eq(chatMessages.threadId, chatTurns.threadId), eq(chatMessages.id, chatTurns.replyId)))
      .where(and(eq(chatTurns.userId, userId), inArray(chatThreads.roomId, ids), inArray(chatTurns.state, LIVE), sql`(${chatTurns.state} = 'uncertain' OR COALESCE(jsonb_array_length(${chatMessages.activity}->'asks'), 0) > 0)`));
    const asking = new Set(asks.map((row) => `${row.roomId}\n${row.botId}`));
    const polls = await tx.select({ roomId: chatRoomMessages.roomId, notice: chatRoomMessages.notice }).from(chatRoomMessages)
      .where(and(eq(chatRoomMessages.userId, userId), inArray(chatRoomMessages.roomId, ids), pendingPoll()));
    for (const { roomId, notice } of polls) if (notice?.kind === "poll") asking.add(`${roomId}\n${notice.by.botId}`);
    const queued = new Map((await tx.select({ roomId: chatRoomCalls.roomId, n: sql<number>`count(*)::int` }).from(chatRoomCalls).where(and(eq(chatRoomCalls.userId, userId), inArray(chatRoomCalls.roomId, ids), eq(chatRoomCalls.state, "waiting"))).groupBy(chatRoomCalls.roomId)).map((row) => [row.roomId, row.n]));
    const open = new Map((await tx.select({ roomId: chatRoomAgendas.roomId, n: sql<number>`count(*)::int` }).from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), inArray(chatRoomAgendas.roomId, ids), eq(chatRoomAgendas.state, "open"))).groupBy(chatRoomAgendas.roomId)).map((row) => [row.roomId, row.n]));
    return rows.map((row) => {
      const space = row.spaceId ? spaces.get(row.spaceId) ?? null : null, inSpace = space ? placed.get(space.id)! : null;
      const mine = threads.filter((item) => item.roomId === row.id), working = new Set(mine.filter((item) => item.state === "working").map((item) => item.botId));
      const bots: ChatRoomBot[] = members.filter((item) => item.roomId === row.id).map(({ botId, bot }) => {
        const missing = !bot || Boolean(bot.deletedAt) || !(space?.workDir ? bound.has(`${space.executionDeviceId}\n${botId}`) : registered.has(botId)), unplaced = Boolean(inSpace) && !inSpace!.includes(botId);
        return {
          botId, name: bot?.name ?? "지워진 봇", description: bot?.description ?? "", engine: (bot?.engine ?? "claude") as NativeBotEngine, enabled: bot?.enabled ?? false, host: botId === row.hostBotId,
          ...(missing ? { missing: true } : {}), ...(unplaced ? { unplaced: true } : {}), ...(working.has(botId) ? { busy: true } : {}), ...(asking.has(`${row.id}\n${botId}`) ? { asking: true } : {}),
        };
      });
      const host = bots.find((bot) => bot.host);
      const hostIssue = !host ? "매니저가 없습니다. 대화방 설정에서 매니저를 골라 주세요." : host.missing ? "매니저 봇을 쓸 수 없습니다. 대화방 설정에서 새 매니저를 골라 주세요."
        : host.unplaced ? `매니저 ${host.name}이(가) 이 스페이스에서 빠졌습니다. 대화방 설정에서 새 매니저를 골라 주세요.` : !host.enabled ? `매니저 ${host.name}이(가) 꺼져 있습니다.` : null;
      // 방의 마지막 말은 사용자의 말이거나, 그 뒤에 끝난 봇의 답이다.
      const latest = mine.filter((item) => item.state !== "working").sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())[0];
      const replied = latest && latest.lastMessageAt.getTime() > row.lastMessageAt.getTime();
      return {
        id: row.id, name: row.name, deviceId: row.executionDeviceId, space: space ? spaceBrief(space) : null, hostBotId: row.hostBotId, bots, ...(hostIssue ? { hostIssue } : {}), version: row.version,
        state: working.size ? "working" : "idle", ...(bots.some((bot) => bot.asking) ? { asking: true } : {}), ...(queued.get(row.id) ? { queued: queued.get(row.id)! } : {}), preview: replied && latest.preview ? latest.preview : row.preview, openAgendas: open.get(row.id) ?? 0, messageCount: row.messageCount,
        createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), lastMessageAt: replied ? latest.lastMessageAt.getTime() : row.lastMessageAt.getTime(),
      };
    });
  }
}

/** 말을 받을 수 있는 봇인지 본다(실행 직전의 재확인). host면 매니저 자리의 봇이다. */
function usable(member: Member | undefined, placed: readonly string[] | null, host: boolean): BotRow {
  const fail = (message: string) => (host ? roomHostRequired(message) : new RelayError("CONFLICT", message, 2, 409));
  if (!member) throw host ? roomHostRequired("이 방에는 매니저가 없습니다. 대화방 설정에서 매니저를 고르거나 받을 봇을 지목해 주세요.") : targetUnsupported("이 방에 없는 봇입니다. 방에 넣은 봇 가운데에서 골라 주세요.");
  if (!member.bot) throw fail(host ? "매니저 봇이 지워졌습니다. 대화방 설정에서 새 매니저를 고르거나 받을 봇을 지목해 주세요." : "지워진 봇입니다. 다른 봇을 골라 주세요.");
  if (placed && !placed.includes(member.botId)) throw fail(host ? `매니저 ${member.bot.name}이(가) 이 스페이스에서 빠졌습니다. 대화방 설정에서 새 매니저를 고르거나 받을 봇을 지목해 주세요.` : `${member.bot.name}은(는) 이 스페이스에 배치하지 않은 봇입니다. 스페이스에 배치하거나 다른 봇을 골라 주세요.`);
  if (!member.bot.enabled) throw fail(host ? `매니저 ${member.bot.name}이(가) 꺼져 있습니다. 봇 설정에서 켜거나 받을 봇을 지목해 주세요.` : `${member.bot.name}은(는) 꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요.`);
  return member.bot;
}

/** 이름이나 ID로 봇을 찾는다. 이름은 앞의 @와 대소문자·앞뒤 공백을 가리지 않는다. */
const sameName = (name: string, asked: string) => name.trim().toLowerCase() === asked.replace(/^@/, "").trim().toLowerCase();
/** 줄바꿈을 살린 채 자른다. */
const cut = (text: string, max: number) => { const chars = Array.from(text.trim()); return chars.length > max ? `${chars.slice(0, max).join("")}\n…(이어지는 내용은 \`relay room history\`로 봅니다)` : chars.join(""); };

const sameLink = (a: ChatRoomUnlink, b: ChatRoomUnlink) => a.kind === b.kind && a.id === b.id;
const oneAgenda = (room: Pick<RoomRow, "userId" | "id">, id: string) => and(eq(chatRoomAgendas.userId, room.userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, id));

const agendaView = (row: AgendaRow, names: ReadonlyMap<string, string>): ChatRoomAgenda => ({
  id: row.id, number: row.number, title: row.title, state: row.state as "open" | "done", openedBy: row.openedBy, closedBy: row.closedBy ?? null, result: row.result ?? null,
  links: row.links.map((link) => (link.bot ? { ...link, bot: { botId: link.bot.botId, name: names.get(link.bot.botId) ?? link.bot.name } } : link)),
  createdAt: row.createdAt.getTime(), closedAt: row.closedAt?.getTime() ?? null,
});

const ruleView = (row: RuleRow, room: Pick<RoomRow, "spaceId">, agendas: ReadonlyMap<string, number>): ChatRoomRule => ({
  id: row.id, number: row.number, kind: row.kind as ChatRoomRuleKind, text: row.body, by: row.by, agenda: row.agendaId ? agendas.get(row.agendaId) ?? null : null, version: row.version, held: !row.spaces.includes(room.spaceId ?? ""),
  history: row.history, createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
});

/** 말 앞에 붙일 공통 지침과 결정사항. 새 세션이면 모두, 이어 가는 세션이면 그 봇이 마지막으로 말한 뒤 다른 쪽이 바꾼 것만 싣는다. */
function ruleLines(rules: readonly RuleRow[], dropped: readonly { number: number; text: string }[], self: string, fresh: boolean, since: number): string[] {
  const lines: string[] = [];
  let size = 0, left = 0;
  for (const kind of ["guide", "decision"] as const) {
    const shown = rules.filter((row) => row.kind === kind && (fresh || (row.seq > since && !(row.by.kind === "bot" && row.by.botId === self))));
    const rows: string[] = [];
    // 길이를 넘으면 새로 바뀐 것부터 싣는다.
    for (const row of [...shown].sort((a, b) => b.seq - a.seq)) {
      const text = `- #${row.number} ${row.body.replace(/\n/g, "\n  ")}`;
      if (size + text.length > RULES_CHARS) { left += 1; continue; }
      rows.push(text); size += text.length;
    }
    if (rows.length) lines.push("", fresh ? (kind === "guide" ? "이 방의 공통 지침 (사용자가 정했습니다. 꼭 지킵니다)" : "이 방의 결정사항") : `그사이 바뀐 ${RULE_LABELS[kind]}`, ...rows.sort((a, b) => Number(/#(\d+)/.exec(a)![1]) - Number(/#(\d+)/.exec(b)![1])));
  }
  if (dropped.length) lines.push("", "그사이 뺀 공통 지침·결정사항 (더는 따르지 않습니다)", ...dropped.map((row) => `- #${row.number} ${clip(row.text, 200)}`));
  if (left) lines.push(`(싣지 못한 ${left}건은 \`relay room rules\`로 봅니다.)`);
  return lines;
}

/** 봇에게 말 앞에 붙여 주는 방의 사정. 새 세션이면 방에서 일하는 법과 최근 대화를, 이어 가는 세션이면 그 봇이 마지막으로 말한 뒤에 오간 말만 싣는다. */
function prefaceOf(input: {
  room: RoomRow; space: SpaceRow | null; members: readonly Member[]; self: BotRow; agenda: AgendaRow; fresh: boolean; lead: string; since: number;
  recap: readonly { seq: number; role: string; botId: string | null; from: string; to: string[]; text: string }[];
  rules: readonly RuleRow[]; dropped: readonly { number: number; text: string }[];
}): string {
  const { room, space, members, self, agenda, fresh } = input, host = room.hostBotId === self.id, mine = agenda.links.filter((link) => link.bot?.botId === self.id).length;
  const who = members.filter((item) => item.bot).map((item) => `${item.bot!.name}${item.botId === room.hostBotId ? "(매니저)" : ""}${item.botId === self.id ? "(당신)" : ""}${item.bot!.description ? ` — ${clip(item.bot!.description, 80)}` : ""}`);
  const lines = [
    `${ROOM_PREFACE_HEAD}「${room.name}」]`,
    `당신은 이 방의 ${host ? "매니저" : "참여 봇"} 「${self.name}」입니다. 이 방의 대화와 세션은 이 방만의 것입니다.`,
    `참여 봇: ${who.join(" / ")}`,
    ...(space ? [`스페이스: ${space.name}${space.workDirName ? ` · 작업 디렉토리 ${space.workDirName}` : ""}`] : []),
    `주제 #${agenda.number}: ${agenda.title}`,
    // 봇에게서 제외한 자료가 있을 수 있어 이름은 싣지 않는다. 제외는 그 PC의 `relay room`이 가린다.
    ...(agenda.links.length ? [`이 주제에 이은 자료 ${agenda.links.length}개${mine ? `(당신이 담당 ${mine}개)` : ""}는 \`relay room\`으로 봅니다.`] : []),
  ];
  lines.push(
    "사용자는 이름만 불러도 직접 대화할 수 있습니다. @는 선택 사항입니다. 다른 봇의 답을 대신 쓰지 말고, 필요하면 매니저를 거치지 않고 `relay room ask \"봇 이름\" \"질문\"`으로 서로 대화하세요. 본문에 이름만 써서는 다른 봇이 실행되지 않습니다.",
    host
      ? "매니저는 전달을 전담하지 않습니다. 대화가 길어지거나 논점이 흐려질 때, 또는 사용자가 요청할 때 합의점과 남은 쟁점만 정리하세요. 의결이 필요하면 먼저 의견을 모아 선택지별 영향과 권고를 요약하고 `relay room poll \"어떻게 결정할까요? (쟁점 요약)\" \"방안 A와 영향\" \"방안 B와 영향\"`으로 사용자에게 한 번만 물으세요. 주제를 열어 두고 이번 답을 마칩니다. 답변 전에는 결정하거나 실행하지 마세요."
      : "논의가 길어져 조율이 필요하거나 사용자 의결이 필요하면 매니저에게 `relay room ask --no-wait`로 쟁점과 대안을 전하고 조율을 요청하세요. 이미 요청한 의결은 중복 요청하지 마세요.",
  );
  if (fresh) lines.push(
    "",
    "이 방에서 일하는 법",
    "- 대화나 검토 요청은 직접 답합니다. 새 일을 나누는 것은 매니저가 합니다.",
    "- 답은 이 방에 그대로 보입니다. 사용자와 다른 봇이 읽을 수 있게 결과와 확인한 방법을 짧게 적습니다.",
    "- Relay의 Task·업무 보드·메모·일정은 relay CLI로 직접 조회하고 등록합니다. 이 주제에서 만들거나 참고한 자료는 `relay room link task|note|event <ID>`로 주제에 이어 둡니다. 다른 봇이 맡을 자료면 `--bot <봇>`을 붙입니다(빼면 당신이 담당입니다).",
    "- 주제의 일이 끝났으면 `relay room agenda done --result \"<결과 한두 문장>\"`으로 닫습니다. 사용자의 확인이 더 필요하면 닫지 말고 묻습니다.",
    "- 방의 사정은 `relay room`, 지난 대화는 `relay room history`로 봅니다. 다른 방이나 채팅의 대화는 사용자가 알려 준 것만 씁니다.",
    host
      ? "- 일을 나눌 때는 `relay room assign <봇> \"<맡길 일>\"`로 참여 봇에게 맡깁니다. 그 봇이 끝내면 결과가 당신에게 새 차례로 돌아옵니다. 필요한 봇이 방에 없으면 `relay room invite <봇>`으로 들입니다. 알맞은 봇이 없어 새로 만들어야 하면 먼저 이름과 맡길 일을 적어 사용자의 동의를 받습니다. 여기서 만든 봇은 꺼져 있고, 사용자가 Bots에서 켜야 일합니다."
      : "- 새 일을 다른 봇에게 맡기는 것은 매니저만 합니다. 맡은 일을 하다 다른 봇의 의견이나 검토가 필요하면 아래처럼 묻습니다.",
    "- 다른 봇에게 묻거나 검토를 요청할 때는 `relay room ask <봇> \"<물을 것>\"`을 씁니다. 답이 올 때까지 잠깐 기다렸다가 받고, 그 안에 오지 않으면 답은 새 차례로 옵니다(처음부터 기다리지 않으려면 --no-wait).",
    "- 방의 모두가 앞으로도 따라야 할 결정은 `relay room decide \"<결정>\"`으로 남깁니다. 모든 봇이 다음 차례부터 봅니다. 진행 상황이나 결과는 답과 주제에 적습니다.",
    `- 봇끼리 부르는 일은 사용자의 말 한 번 뒤 ${MAX_ROOM_AUTO_CALLS}번까지입니다. 꼭 필요할 때만 부르고, 한도에 닿으면 사용자에게 지금까지의 결과를 보고하고 기다립니다. 주제가 끝나면 더 부르지 않습니다.`,
  );
  lines.push(...ruleLines(input.rules, input.dropped, self.id, fresh, input.since));
  const talk = input.recap.filter((line) => (fresh ? true : line.seq > input.since) && line.botId !== self.id && line.text.trim()).slice(-RECAP_LINES);
  if (talk.length) {
    const rows: string[] = [];
    let size = 0;
    for (const line of [...talk].reverse()) {
      const row = `- ${line.from}${line.to.length ? ` → ${line.to.join(", ")}` : ""}: ${clip(line.text, RECAP_LINE_CHARS)}`;
      if (size + row.length > RECAP_CHARS) break;
      rows.unshift(row); size += row.length;
    }
    if (rows.length) lines.push("", fresh ? "이 방에서 앞서 오간 말" : "당신이 마지막으로 말한 뒤 이 방에서 오간 말", ...rows);
  }
  lines.push("", input.lead);
  return lines.join("\n");
}
