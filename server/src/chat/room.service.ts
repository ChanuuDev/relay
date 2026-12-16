import { Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  MAX_ROOMS, MAX_ROOM_LINKS, NATIVE_BOT_ENGINE_LABELS, RelayError, chatPreviewOf, chatTitleOf, requestReused, roomBotsUnplaced, roomBusy, roomHostRequired, roomMentions, roomStale, targetUnsupported,
  type ChatAttachment, type ChatMessageState, type ChatRoom, type ChatRoomActor, type ChatRoomAgenda, type ChatRoomAgendaClose, type ChatRoomAgendaOpen, type ChatRoomBot, type ChatRoomDeleted, type ChatRoomDetail, type ChatRoomInput,
  type ChatRoomMessage, type ChatRoomNotice, type ChatRoomPatch, type ChatRoomSay, type ChatRoomSelf, type ChatRoomSelfResponse, type ChatRoomsResponse, type NativeBotEngine,
} from "@relay/core";
import type { AuthContext } from "../common/decorators.js";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import {
  NATIVE_ADAPTER, bindingsOf, bump, currentSession, digestOf, dispatchOf, liveTurn, lockThread, newId, notFound, oneThread, pendingOf, placedIn, reserveTurn, revisionOf, spaceBrief, spaceOf, workScopeOf,
  type BotRow, type SpaceRow, type ThreadRow,
} from "./chat.repository.js";
import { ChatService } from "./chat.service.js";
import { ChatSignals } from "./chat.signals.js";

const { botDeviceBindings, chatDispatch, chatMessages, chatRoomAgendas, chatRoomBots, chatRoomMessages, chatRooms, chatThreads, chatTurns, nativeBots } = schema;
type RoomRow = typeof chatRooms.$inferSelect;
type AgendaRow = typeof chatRoomAgendas.$inferSelect;
type LineRow = typeof chatRoomMessages.$inferSelect;
type Member = { botId: string; position: number; bot: BotRow | null };

const LIVE = ["preparing", "queued", "starting", "accepted", "uncertain"];
/** 화면에 한 번에 보이는 말의 수와, 봇에게 건네는 「그사이 오간 말」의 크기. */
const SHOWN = 500;
const RECAP_LINES = 14;
const RECAP_LINE_CHARS = 600;
const RECAP_CHARS = 6_000;
const oneRoom = (userId: string, id: string) => and(eq(chatRooms.userId, userId), eq(chatRooms.id, id));
const inRoom = (room: Pick<RoomRow, "userId" | "id">) => and(eq(chatRoomMessages.userId, room.userId), eq(chatRoomMessages.roomId, room.id));
const clip = (text: string, max: number) => { const chars = Array.from(text.replace(/\s+/g, " ").trim()); return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join(""); };

/**
 * 대화방(Messenger)의 원본. 방의 봇은 저마다 이 방만의 숨은 채팅에서 돈다. 그래서 실행·세션·멈추기·허락은 채팅과 같은 길을 타고,
 * 여기서는 방·안건·방에서 오간 말의 순서와, 누가 받을지(지목한 봇, 없으면 방장)를 맡는다.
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
      return { schemaVersion: 1 as const, revision: await revisionOf(tx, userId), room: (await this.views(tx, userId, [room]))[0]!, agendas: agendas.map(agendaView), messages: await this.lines(tx, room, lines) };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** 방을 만든다. 스페이스를 지정하면 그 스페이스의 PC가, 아니면 요청한 PC가 실행 PC다. 같은 ID로 다시 부르면 만들어 둔 방을 돌려준다. */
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
   * 이름·스페이스·방장·참여 봇을 바꾼다. 스페이스와 참여 봇은 답하는 봇이 없을 때만 바꾼다(실행 중인 작업이 끝난 뒤 적용).
   * 스페이스를 바꾸면 방장과 참여 봇이 모두 새 스페이스에 배치돼 있어야 하고, 다음 말부터 새 작업 위치에서 새 세션으로 시작한다. 앞서 나눈 말은 방에 남는다.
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
      if (moving && space && space.executionDeviceId !== room.executionDeviceId) throw targetUnsupported("다른 PC의 스페이스로는 바꿀 수 없습니다. 이 방의 봇이 있는 PC의 스페이스를 골라 주세요.");
      const hostBotId = patch.hostBotId ?? room.hostBotId;
      const bots = patch.bots ? [...patch.bots] : before;
      if (patch.bots && hostBotId && !bots.includes(hostBotId)) bots.unshift(hostBotId);
      if (patch.hostBotId && !bots.includes(patch.hostBotId)) throw new RelayError("INVALID_ARGUMENT", "hostBotId: 방장은 이 방의 봇 가운데에서 골라야 합니다.");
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
   * 방에 말한다. 받는 봇은 고른 봇(to), 글에서 지목한 봇(`@이름`), 그것도 없으면 방장이다.
   * 받는 봇마다 그 봇의 이 방 실행 채팅에 차례를 접수하고, 답하는 중인 봇에게는 그 답에 말을 더한다. 같은 요청 번호로 다시 오면 한 번만 접수한다.
   */
  async say(userId: string, id: string, input: ChatRoomSay): Promise<ChatRoomDetail> {
    const hash = digestOf("room-say", input.text, input.attachments, input.to ?? null, input.agenda ?? null);
    // 답하는 중인 봇에게는 먼저 말을 더한다(PC의 확인을 기다리므로 잠금 밖에서 한다). 그사이 답이 끝났으면 아래에서 새 차례로 보낸다.
    const steered = new Set<string>();
    const first = await this.db.transaction(async (tx) => {
      const [room] = await tx.select().from(chatRooms).where(oneRoom(userId, id)).limit(1);
      if (!room) throw notFound("대화방");
      if (await this.replayed(tx, room, input.requestId, hash)) return null;
      const members = await this.members(tx, room);
      const targets = await this.targets(tx, room, members, input);
      const live: { botId: string; threadId: string; turnId: string; runId: string }[] = [];
      for (const bot of targets) {
        const thread = await this.threadOf(tx, room, bot.id);
        const turn = thread && await liveTurn(tx, userId, thread.id);
        if (turn?.state === "uncertain") throw roomBusy(`${bot.name}의 앞선 답이 어떻게 끝났는지 알 수 없습니다. 그 답에서 실행 여부를 확인한 뒤 보내 주세요.`);
        const dispatch = turn && await dispatchOf(tx, userId, thread!.id, turn.id);
        if (turn && dispatch) live.push({ botId: bot.id, threadId: thread!.id, turnId: turn.id, runId: dispatch.runId });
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
      if (input.agenda && "id" in input.agenda) {
        agenda = (await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.id, input.agenda.id))).limit(1))[0] ?? null;
        if (!agenda) throw notFound("안건");
        if (agenda.state !== "open") throw new RelayError("CONFLICT", "이미 끝난 안건입니다. 새 안건으로 보내 주세요.", 2, 409);
      } else if (!input.agenda) {
        agenda = (await tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, id), eq(chatRoomAgendas.state, "open"))).orderBy(desc(chatRoomAgendas.number)).limit(1))[0] ?? null;
      }
      if (!agenda) {
        const title = input.agenda && "new" in input.agenda && input.agenda.title ? input.agenda.title : chatTitleOf(input);
        agenda = await this.open(tx, room, nextAgenda, title, { kind: "user" }, at);
        nextAgenda += 1;
        await put({ role: "notice", agendaId: agenda.id, notice: { kind: "agenda-opened", by: { kind: "user" }, number: agenda.number, title: agenda.title } });
      }

      const recap = await this.recap(tx, room);
      const userSeq = seq;
      await put({ role: "user", agendaId: agenda.id, body: input.text, attachments: input.attachments, targets: targets.map((bot) => ({ botId: bot.id, name: bot.name })), steered: targets.every((bot) => steered.has(bot.id)), requestId: input.requestId, requestHash: hash });
      const woken: string[] = [];
      for (const bot of targets) {
        if (steered.has(bot.id)) continue;
        const thread = await this.threadFor(tx, room, bot, at);
        if (await liveTurn(tx, userId, thread.id)) throw roomBusy(`${bot.name}이(가) 방금 답을 시작했습니다. 잠시 뒤 다시 보내 주세요.`);
        const engine = bot.engine as NativeBotEngine, label = NATIVE_BOT_ENGINE_LABELS[engine];
        const binding = (await bindingsOf(tx, userId, bot.id, room.executionDeviceId)).find((item) => item.engine === engine);
        if (!binding) throw targetUnsupported(`${bot.name}이(가) 있는 PC가 ${label}의 준비 상태를 알리지 않았습니다. 그 PC에서 Relay를 켠 뒤 다시 보내 주세요.`);
        if (!binding.available) throw targetUnsupported(binding.reason ?? `지금은 ${bot.name}의 ${label} 에이전트를 쓸 수 없습니다.`);
        const workScope = workScopeOf(space), session = await currentSession(tx, userId, thread.id);
        const resume = Boolean(session && (session.botId ?? bot.id) === bot.id && session.workScope === workScope && session.engine === engine && session.deviceId === room.executionDeviceId && session.contextEpoch === thread.contextEpoch
          && session.verified && binding.accountScope && session.accountScope === binding.accountScope && session.workspaceScope === binding.workspaceScope);
        const preface = prefaceOf({ room, space, members, self: bot, agenda, fresh: !resume, direct: Boolean(input.to?.length) || targets.length > 1 || bot.id !== room.hostBotId, recap: recap.filter((line) => line.seq < userSeq), since: await this.lastSpoke(tx, room, bot.id) });
        const reserved = await reserveTurn(tx, thread, {
          requestId: `${input.requestId}-${bot.id}`.slice(0, 120), requestHash: hash, kind: "chat", deliveryId: null, engine, source: null, model: null, effort: null, text: input.text, attachments: input.attachments,
          epoch: thread.contextEpoch, startId: thread.contextStartId,
          // 방의 맥락은 여기서 말 앞에 붙여 준다. 숨은 채팅의 앞 대화를 따로 넘기지 않는다.
          policy: { ...thread.contextPolicy, alone: true }, session: resume ? { key: session!.id, resume: true } : { key: newId("ses"), resume: false }, policyDigest: binding.policyDigest,
          bot: { id: bot.id, name: bot.name }, space: space ? { id: space.id, workDir: space.workDir, workScope } : null, room: { id, agendaId: agenda.id, preface },
        });
        await put({ role: "bot", agendaId: agenda.id, botId: bot.id, botName: bot.name, threadId: thread.id, turnId: reserved.turnId, replyId: reserved.replyId });
        woken.push(thread.id);
      }
      await tx.update(chatRooms).set({ nextSeq: seq, nextAgenda, messageCount: room.messageCount + added, preview: chatPreviewOf(input.text, input.attachments), updatedAt: at, lastMessageAt: at }).where(oneRoom(userId, id));
      await bump(tx, userId);
      return woken.map((threadId) => ({ threadId, deviceId: room.executionDeviceId }));
    });
    for (const item of wake) this.signals.notify(ChatSignals.device(userId, item.deviceId), ChatSignals.thread(userId, item.threadId));
    return this.detail(userId, id);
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
      if (!agenda) throw notFound("안건");
      if (agenda.state === "open") await this.close(tx, room, agenda, { kind: "user" }, input.result);
    });
    return this.detail(userId, id);
  }

  /** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). 그 봇의 이 방 실행 채팅으로 방과 안건을 가린다. 다른 방은 건드리지 못한다. */
  async self(userId: string, input: ChatRoomSelf): Promise<ChatRoomSelfResponse> {
    return this.db.transaction(async (tx) => {
      const [thread] = await tx.select().from(chatThreads).where(oneThread({ userId, id: input.chatId })).limit(1);
      if (!thread?.roomId || thread.botId !== input.botId) throw new RelayError("FORBIDDEN", "relay room은 대화방에서 도는 봇의 차례 안에서만 씁니다.", 2, 403);
      const room = await this.locked(tx, userId, thread.roomId);
      const members = await this.members(tx, room);
      const self = members.find((item) => item.botId === input.botId);
      if (!self?.bot) throw new RelayError("FORBIDDEN", "이 방에 있는 봇만 쓸 수 있습니다.", 2, 403);
      const [turn] = await tx.select({ agendaId: chatTurns.agendaId }).from(chatTurns).where(and(eq(chatTurns.userId, userId), eq(chatTurns.threadId, thread.id))).orderBy(desc(chatTurns.createdAt)).limit(1);
      const agendas = async () => tx.select().from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id))).orderBy(asc(chatRoomAgendas.number));
      const pick = async (number: number | undefined): Promise<AgendaRow> => {
        const all = await agendas();
        const found = number === undefined ? all.find((item) => item.id === turn?.agendaId) : all.find((item) => item.number === number);
        if (!found) throw new RelayError("NOT_FOUND", number === undefined ? "이 차례에 이어진 안건이 없습니다. --agenda <번호>로 안건을 정해 주세요." : `안건 #${number}을 찾을 수 없습니다.`, 3, 404);
        // 다른 안건은 방장만 닫거나 잇는다.
        if (found.id !== turn?.agendaId && room.hostBotId !== input.botId) throw new RelayError("FORBIDDEN", "자기 차례의 안건만 다룰 수 있습니다. 다른 안건은 방장이 맡습니다.", 2, 403);
        return found;
      };
      const by: ChatRoomActor = { kind: "bot", botId: self.bot.id, name: self.bot.name };
      let done: string | undefined;
      if (input.action === "agenda-done") {
        const agenda = await pick(input.agenda);
        if (agenda.state !== "open") throw new RelayError("CONFLICT", `안건 #${agenda.number}은 이미 끝났습니다.`, 2, 409);
        await this.close(tx, room, agenda, by, input.result);
        done = `안건 #${agenda.number} 「${agenda.title}」을 닫았습니다.`;
      } else if (input.action === "link") {
        const agenda = await pick(input.agenda);
        const links = agenda.links.filter((item) => !(item.kind === input.link.kind && item.id === input.link.id));
        if (links.length >= MAX_ROOM_LINKS) throw new RelayError("INVALID_ARGUMENT", `안건에는 자료를 ${MAX_ROOM_LINKS}개까지 이을 수 있습니다.`);
        await tx.update(chatRoomAgendas).set({ links: [...links, input.link] }).where(and(eq(chatRoomAgendas.userId, userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, agenda.id)));
        const fresh = links.length === agenda.links.length, [now] = await tx.select().from(chatRooms).where(oneRoom(userId, room.id)).limit(1);
        if (fresh) {
          await tx.insert(chatRoomMessages).values({ userId, roomId: room.id, id: newId("rmsg"), seq: now!.nextSeq, role: "notice", agendaId: agenda.id, notice: { kind: "linked", by, link: input.link, number: agenda.number } });
          await tx.update(chatRooms).set({ nextSeq: now!.nextSeq + 1, messageCount: now!.messageCount + 1, updatedAt: new Date() }).where(oneRoom(userId, room.id));
        }
        await bump(tx, userId);
        done = `안건 #${agenda.number}에 이었습니다: ${input.link.title || input.link.id}`;
      }
      const all = await agendas(), space = room.spaceId ? await spaceOf(tx, userId, room.spaceId) : null;
      const response: ChatRoomSelfResponse = {
        schemaVersion: 1,
        room: {
          id: room.id, name: room.name, space: space?.name ?? null, workDirName: space?.workDirName ?? null, host: members.find((item) => item.botId === room.hostBotId)?.bot?.name ?? null,
          bots: members.filter((item) => item.bot).map((item) => ({ name: item.bot!.name, description: item.bot!.description, host: item.botId === room.hostBotId, self: item.botId === input.botId })),
        },
        agenda: all.filter((item) => item.id === turn?.agendaId).map(agendaView)[0] ?? null,
        agendas: all.filter((item) => item.state === "open" || item.id === turn?.agendaId).map(agendaView),
        ...(done ? { done } : {}),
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
    const bound = await tx.select({ botId: botDeviceBindings.botId }).from(botDeviceBindings).where(and(eq(botDeviceBindings.userId, userId), eq(botDeviceBindings.deviceId, deviceId), inArray(botDeviceBindings.botId, ids)));
    if (bound.length !== ids.length) throw targetUnsupported("이 방의 PC에 없는 봇은 넣을 수 없습니다. 그 PC의 봇 가운데에서 골라 주세요.");
    if (!space) return;
    const placed = await placedIn(tx, userId, space.id), out = found.filter((bot) => !placed.includes(bot.id));
    if (out.length) throw roomBotsUnplaced(out.map((bot) => bot.id), out.map((bot) => bot.name));
  }

  /** 이 말을 받을 봇들. 방에 있고, 지워지지 않았고, 켜져 있으며, 방의 스페이스에 배치된 봇이어야 한다(실행 직전의 재확인). */
  private async targets(tx: Db, room: RoomRow, members: readonly Member[], input: ChatRoomSay): Promise<BotRow[]> {
    const alive = members.filter((item) => item.bot).map((item) => ({ botId: item.botId, name: item.bot!.name }));
    const named = input.to?.length ? input.to : roomMentions(input.text, alive);
    const placed = room.spaceId ? await placedIn(tx, room.userId, room.spaceId) : null;
    const usable = (member: Member | undefined, host: boolean): BotRow => {
      const fail = (message: string) => (host ? roomHostRequired(message) : new RelayError("CONFLICT", message, 2, 409));
      if (!member) throw host ? roomHostRequired("이 방에는 방장이 없습니다. 대화방 설정에서 방장을 고르거나 받을 봇을 지목해 주세요.") : targetUnsupported("이 방에 없는 봇입니다. 방에 넣은 봇 가운데에서 골라 주세요.");
      if (!member.bot) throw fail(host ? "방장 봇이 지워졌습니다. 대화방 설정에서 새 방장을 고르거나 받을 봇을 지목해 주세요." : "지워진 봇입니다. 다른 봇을 골라 주세요.");
      if (placed && !placed.includes(member.botId)) throw fail(host ? `방장 ${member.bot.name}이(가) 이 스페이스에서 빠졌습니다. 대화방 설정에서 새 방장을 고르거나 받을 봇을 지목해 주세요.` : `${member.bot.name}은(는) 이 스페이스에 배치하지 않은 봇입니다. 스페이스에 배치하거나 다른 봇을 골라 주세요.`);
      if (!member.bot.enabled) throw fail(host ? `방장 ${member.bot.name}이(가) 꺼져 있습니다. 봇 설정에서 켜거나 받을 봇을 지목해 주세요.` : `${member.bot.name}은(는) 꺼 둔 봇입니다. 봇 설정에서 켠 뒤 다시 보내 주세요.`);
      return member.bot;
    };
    if (named.length) return named.map((botId) => usable(members.find((item) => item.botId === botId), false));
    return [usable(room.hostBotId ? members.find((item) => item.botId === room.hostBotId) : undefined, true)];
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
      userId: room.userId, id, adapterId: NATIVE_ADAPTER, targetId: `${NATIVE_ADAPTER}:${bot.id}`, targetName: bot.name, botId: bot.id, executionDeviceId: room.executionDeviceId, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine as NativeBotEngine],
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

  private async close(tx: Db, room: RoomRow, agenda: AgendaRow, by: ChatRoomActor, result: string | null) {
    const at = new Date();
    await tx.update(chatRoomAgendas).set({ state: "done", closedBy: by, result, closedAt: at }).where(and(eq(chatRoomAgendas.userId, room.userId), eq(chatRoomAgendas.roomId, room.id), eq(chatRoomAgendas.id, agenda.id)));
    const [now] = await tx.select().from(chatRooms).where(oneRoom(room.userId, room.id)).limit(1);
    await tx.insert(chatRoomMessages).values({ userId: room.userId, roomId: room.id, id: newId("rmsg"), seq: now!.nextSeq, role: "notice", agendaId: agenda.id, notice: { kind: "agenda-closed", by, number: agenda.number, title: agenda.title, result }, createdAt: at });
    await tx.update(chatRooms).set({ nextSeq: now!.nextSeq + 1, messageCount: now!.messageCount + 1, updatedAt: at }).where(oneRoom(room.userId, room.id));
    await bump(tx, room.userId);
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
  private async recap(tx: Db, room: RoomRow, limit = RECAP_LINES * 3): Promise<{ seq: number; role: string; botId: string | null; from: string; to: string[]; agendaId: string | null; text: string; at: number }[]> {
    const [moved] = await tx.select({ seq: chatRoomMessages.seq }).from(chatRoomMessages).where(and(inRoom(room), eq(chatRoomMessages.role, "notice"), sql`${chatRoomMessages.notice}->>'kind' = 'space-changed'`)).orderBy(desc(chatRoomMessages.seq)).limit(1);
    const rows = (await tx.select().from(chatRoomMessages).where(and(inRoom(room), gt(chatRoomMessages.seq, moved?.seq ?? 0), inArray(chatRoomMessages.role, ["user", "bot"]))).orderBy(desc(chatRoomMessages.seq)).limit(limit)).reverse();
    const replies = await this.replies(tx, room.userId, rows);
    return rows.map((row) => {
      const reply = row.replyId ? replies.get(row.replyId) : undefined;
      return { seq: row.seq, role: row.role, botId: row.botId, from: row.role === "user" ? "사용자" : row.botName ?? "봇", to: row.targets.map((item) => item.name), agendaId: row.agendaId, text: row.role === "user" ? row.body : reply?.state === "working" ? "(답하는 중)" : reply?.body ?? "", at: row.createdAt.getTime() };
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
    return rows.map((row): ChatRoomMessage => {
      const base = { id: row.id, seq: row.seq, agendaId: row.agendaId, attachments: row.attachments, createdAt: row.createdAt.getTime() };
      if (row.role === "notice") return { ...base, role: "notice", text: "", updatedAt: base.createdAt, notice: row.notice! };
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
    const bound = new Set((await tx.select({ botId: botDeviceBindings.botId, deviceId: botDeviceBindings.deviceId }).from(botDeviceBindings).where(eq(botDeviceBindings.userId, userId))).map((row) => `${row.deviceId}\n${row.botId}`));
    const threads = await tx.select({ roomId: chatThreads.roomId, botId: chatThreads.botId, state: chatThreads.state, preview: chatThreads.preview, lastMessageAt: chatThreads.lastMessageAt }).from(chatThreads).where(and(eq(chatThreads.userId, userId), inArray(chatThreads.roomId, ids)));
    const spaceIds = [...new Set(rows.map((row) => row.spaceId).filter((item): item is string => Boolean(item)))];
    const spaces = new Map<string, SpaceRow>();
    for (const spaceId of spaceIds) { const space = await spaceOf(tx, userId, spaceId); if (space) spaces.set(spaceId, space); }
    const placed = new Map<string, string[]>();
    for (const spaceId of spaces.keys()) placed.set(spaceId, await placedIn(tx, userId, spaceId));
    const open = new Map((await tx.select({ roomId: chatRoomAgendas.roomId, n: sql<number>`count(*)::int` }).from(chatRoomAgendas).where(and(eq(chatRoomAgendas.userId, userId), inArray(chatRoomAgendas.roomId, ids), eq(chatRoomAgendas.state, "open"))).groupBy(chatRoomAgendas.roomId)).map((row) => [row.roomId, row.n]));
    return rows.map((row) => {
      const space = row.spaceId ? spaces.get(row.spaceId) ?? null : null, inSpace = space ? placed.get(space.id)! : null;
      const mine = threads.filter((item) => item.roomId === row.id), working = new Set(mine.filter((item) => item.state === "working").map((item) => item.botId));
      const bots: ChatRoomBot[] = members.filter((item) => item.roomId === row.id).map(({ botId, bot }) => {
        const missing = !bot || Boolean(bot.deletedAt) || !bound.has(`${row.executionDeviceId}\n${botId}`), unplaced = Boolean(inSpace) && !inSpace!.includes(botId);
        return {
          botId, name: bot?.name ?? "지워진 봇", description: bot?.description ?? "", engine: (bot?.engine ?? "claude") as NativeBotEngine, enabled: bot?.enabled ?? false, host: botId === row.hostBotId,
          ...(missing ? { missing: true } : {}), ...(unplaced ? { unplaced: true } : {}), ...(working.has(botId) ? { busy: true } : {}),
        };
      });
      const host = bots.find((bot) => bot.host);
      const hostIssue = !host ? "방장이 없습니다. 대화방 설정에서 방장을 골라 주세요." : host.missing ? "방장 봇을 쓸 수 없습니다. 대화방 설정에서 새 방장을 골라 주세요."
        : host.unplaced ? `방장 ${host.name}이(가) 이 스페이스에서 빠졌습니다. 대화방 설정에서 새 방장을 골라 주세요.` : !host.enabled ? `방장 ${host.name}이(가) 꺼져 있습니다.` : null;
      // 방의 마지막 말은 사용자의 말이거나, 그 뒤에 끝난 봇의 답이다.
      const latest = mine.filter((item) => item.state !== "working").sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())[0];
      const replied = latest && latest.lastMessageAt.getTime() > row.lastMessageAt.getTime();
      return {
        id: row.id, name: row.name, deviceId: row.executionDeviceId, space: space ? spaceBrief(space) : null, hostBotId: row.hostBotId, bots, ...(hostIssue ? { hostIssue } : {}), version: row.version,
        state: working.size ? "working" : "idle", preview: replied && latest.preview ? latest.preview : row.preview, openAgendas: open.get(row.id) ?? 0, messageCount: row.messageCount,
        createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), lastMessageAt: replied ? latest.lastMessageAt.getTime() : row.lastMessageAt.getTime(),
      };
    });
  }
}

const agendaView = (row: AgendaRow): ChatRoomAgenda => ({
  id: row.id, number: row.number, title: row.title, state: row.state as "open" | "done", openedBy: row.openedBy, closedBy: row.closedBy ?? null, result: row.result ?? null, links: row.links,
  createdAt: row.createdAt.getTime(), closedAt: row.closedAt?.getTime() ?? null,
});

/** 봇에게 말 앞에 붙여 주는 방의 사정. 새 세션이면 방에서 일하는 법과 최근 대화를, 이어 가는 세션이면 그 봇이 마지막으로 말한 뒤에 오간 말만 싣는다. */
function prefaceOf(input: {
  room: RoomRow; space: SpaceRow | null; members: readonly Member[]; self: BotRow; agenda: AgendaRow; fresh: boolean; direct: boolean; since: number;
  recap: readonly { seq: number; role: string; botId: string | null; from: string; to: string[]; text: string }[];
}): string {
  const { room, space, members, self, agenda, fresh } = input, host = room.hostBotId === self.id;
  const who = members.filter((item) => item.bot).map((item) => `${item.bot!.name}${item.botId === room.hostBotId ? "(방장)" : ""}${item.botId === self.id ? "(당신)" : ""}${item.bot!.description ? ` — ${clip(item.bot!.description, 80)}` : ""}`);
  const lines = [
    `[Relay Messenger · 대화방 「${room.name}」]`,
    `당신은 이 방의 ${host ? "방장" : "참여 봇"} 「${self.name}」입니다. 이 방의 대화와 세션은 이 방만의 것입니다.`,
    `참여 봇: ${who.join(" / ")}`,
    ...(space ? [`스페이스: ${space.name}${space.workDirName ? ` · 작업 디렉토리 ${space.workDirName}` : ""}`] : []),
    `안건 #${agenda.number}: ${agenda.title}`,
  ];
  if (fresh) lines.push(
    "",
    "이 방에서 일하는 법",
    `- 사용자의 말은 지목한 봇이, 지목이 없으면 방장이 받습니다.${host ? " 방장은 직접 하거나 일을 나눠 결과를 모읍니다. 토론을 바라는지 실행을 바라는지 분명하지 않으면 「어떻게 진행할까요?」라고 묻습니다." : " 새 일을 나누는 것은 방장이 합니다."}`,
    "- 답은 이 방에 그대로 보입니다. 사용자와 다른 봇이 읽을 수 있게 결과와 확인한 방법을 짧게 적습니다.",
    "- Relay의 Task·업무 보드·메모·일정은 relay CLI로 직접 조회하고 등록합니다. 이 안건에서 만들거나 참고한 자료는 `relay room link task|note|event <ID>`로 안건에 이어 둡니다.",
    "- 안건의 일이 끝났으면 `relay room agenda done --result \"<결과 한두 문장>\"`으로 닫습니다. 사용자의 확인이 더 필요하면 닫지 말고 묻습니다.",
    "- 방의 사정은 `relay room`, 지난 대화는 `relay room history`로 봅니다. 다른 방이나 채팅의 대화는 사용자가 알려 준 것만 씁니다.",
  );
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
  lines.push("", input.direct ? "사용자가 당신을 지목해 한 말입니다." : "사용자가 방에 한 말입니다. 방장인 당신이 받습니다.");
  return lines.join("\n");
}
