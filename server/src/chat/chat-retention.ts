import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { CHAT_LIVE_TURN_STATES } from "@relay/core";
import { schema, type Db } from "../db/database.js";
import { bump, deleteThreads, oneThread } from "./chat.repository.js";

const { botSchedules, chatRooms, chatRoomCalls, chatThreads, chatTurns } = schema;
const CHAT_RETENTION_MS = 90 * 86_400_000;

/** 목록을 읽은 뒤 새 말이 올 수 있다. 방 → 채팅 순으로 잠그고, 마지막 답까지 다시 확인한다. */
export async function expireChats(db: Db, now = Date.now()) {
  const cutoff = new Date(now - CHAT_RETENTION_MS);
  const threads = await db.select({ userId: chatThreads.userId, id: chatThreads.id }).from(chatThreads)
    .where(and(isNull(chatThreads.roomId), lte(chatThreads.lastMessageAt, cutoff)));
  const rooms = await db.select({ userId: chatRooms.userId, id: chatRooms.id }).from(chatRooms)
    .where(lte(chatRooms.lastMessageAt, cutoff));
  const removed = { threads: 0, rooms: 0 };

  for (const thread of threads) {
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx.select(fields).from(chatThreads).where(and(oneThread(thread), isNull(chatThreads.roomId))).for("update");
      if (!rows.length || !await removeInactive(tx, thread.userId, rows, cutoff)) return false;
      await bump(tx, thread.userId);
      return true;
    });
    if (deleted) removed.threads++;
  }

  for (const { userId, id } of rooms) {
    const deleted = await db.transaction(async (tx) => {
      const room = and(eq(chatRooms.userId, userId), eq(chatRooms.id, id));
      const [found] = await tx.select({ id: chatRooms.id }).from(chatRooms).where(and(room, lte(chatRooms.lastMessageAt, cutoff))).for("update");
      if (!found) return false;
      const [call] = await tx.select({ id: chatRoomCalls.id }).from(chatRoomCalls).where(and(eq(chatRoomCalls.userId, userId),
        eq(chatRoomCalls.roomId, id), inArray(chatRoomCalls.state, ["waiting", "running"]))).limit(1);
      if (call) return false;
      // 예약 실행은 사라진 대화방을 다시 만들 수 없다.
      const [schedule] = await tx.select({ id: botSchedules.id }).from(botSchedules).where(and(eq(botSchedules.userId, userId),
        eq(botSchedules.enabled, true), sql`${botSchedules.room}->>'id' = ${id}`)).limit(1);
      if (schedule) return false;
      const rows = await tx.select(fields).from(chatThreads).where(and(eq(chatThreads.userId, userId), eq(chatThreads.roomId, id))).for("update");
      if (!await removeInactive(tx, userId, rows, cutoff)) return false;
      // 방의 메시지·안건·규칙·호출은 외래 키로 함께 지워진다.
      await tx.delete(chatRooms).where(room);
      await bump(tx, userId);
      return true;
    });
    if (deleted) removed.rooms++;
  }
  return removed;
}

const fields = { id: chatThreads.id, state: chatThreads.state, lastMessageAt: chatThreads.lastMessageAt };

async function removeInactive(tx: Db, userId: string, rows: { id: string; state: string; lastMessageAt: Date }[], cutoff: Date) {
  if (!rows.length) return true;
  if (rows.some(row => row.state === "working" || row.lastMessageAt > cutoff)) return false;
  const ids = rows.map(row => row.id);
  const [live] = await tx.select({ id: chatTurns.id }).from(chatTurns).where(and(eq(chatTurns.userId, userId),
    inArray(chatTurns.threadId, ids), inArray(chatTurns.state, [...CHAT_LIVE_TURN_STATES]))).limit(1);
  if (live) return false;
  await deleteThreads(tx, userId, ids);
  return true;
}
