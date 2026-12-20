import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expireChats } from "../src/chat/chat-retention.js";
import { revisionOf } from "../src/chat/chat.repository.js";
import { schema } from "../src/db/database.js";
import { MaintenanceService } from "../src/maintenance/maintenance.service.js";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const { chatThreads, chatRooms, chatRoomRules, chatRoomAgendas, chatRoomMessages, chatMessages, botRuns, botSchedules } = schema;
const days = 90 * 86_400_000;
const other = "bot_bbbbbbbbbbbb";

for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`90일 채팅 정리 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); });
  afterEach(async () => { await t.close(); });

  it("마지막 답부터 90일 경계에 지운다. 새 대화와 진행 중인 채팅은 남기고 재실행해도 중복 처리하지 않는다", async () => {
    const { thread } = await pc.start("처음");
    await pc.run("첫 답");
    const at = Date.now();
    await t.db.update(chatThreads).set({ lastMessageAt: new Date(at - days) });
    await t.post(`/api/v1/chats/${thread.id}/messages`, { text: "다시 대화" }).expect(201);
    await pc.run("마지막 답");
    const latest = (await t.get(`/api/v1/chats/${thread.id}`)).body.thread.lastMessageAt;
    const { thread: busy } = await pc.start("답변 대기");
    await t.db.update(chatThreads).set({ lastMessageAt: new Date(at - days) }).where(eq(chatThreads.id, busy.id));
    const revision = await revisionOf(t.db, t.userId);
    expect(await expireChats(t.db, latest + days - 1)).toEqual({ threads: 0, rooms: 0 });
    expect(await expireChats(t.db, latest + days)).toEqual({ threads: 1, rooms: 0 });
    expect(await expireChats(t.db, latest + days)).toEqual({ threads: 0, rooms: 0 });
    expect(await revisionOf(t.db, t.userId)).toBe(revision + 1);
    expect(await t.db.select().from(chatMessages).where(eq(chatMessages.threadId, thread.id))).toHaveLength(0);
    expect(await t.db.select().from(botRuns).where(eq(botRuns.threadId, thread.id))).toHaveLength(0);
    await t.get(`/api/v1/chats/${busy.id}`).expect(200);
  });

  it("방 안의 최신 봇 답과 예약을 보호하고 야간에 방·안건·규칙·숨은 채팅을 함께 지운다", async () => {
    await pc.registerBots([{ id: BOT, name: "기획" }, { id: other, name: "개발" }]);
    const { body: { room } } = await pc.post("/api/v1/chats/rooms", { name: "검토", hostBotId: BOT, bots: [other], spaceId: null }).expect(201);
    const path = `/api/v1/chats/rooms/${room.id}`;
    await t.post(path + "/rules", { kind: "guide", text: "공통 지침" }).expect(201);
    await t.post(path + "/messages", { requestId: "req-retention-01", text: "검토", attachments: [], to: [BOT, other] }).expect(201);
    await pc.run("첫 답");
    const old = new Date(Date.now() - days - 1000);
    await t.db.update(chatRooms).set({ lastMessageAt: old });
    await t.db.update(chatThreads).set({ lastMessageAt: old });
    expect(await expireChats(t.db)).toEqual({ threads: 0, rooms: 0 });
    await pc.run("최근 답");
    expect(await expireChats(t.db)).toEqual({ threads: 0, rooms: 0 });
    expect(await t.db.select().from(chatThreads)).toHaveLength(2);
    await t.db.update(chatThreads).set({ lastMessageAt: old });
    await t.db.insert(botSchedules).values({ userId: t.userId, deviceId: pc.deviceId, botId: BOT, id: "schedule", text: "검토",
      rule: { kind: "every", minutes: 60 }, room: { id: room.id, name: room.name, target: "host", spaceId: null, workDir: null } });
    expect(await expireChats(t.db)).toEqual({ threads: 0, rooms: 0 });
    await t.db.update(botSchedules).set({ enabled: false });
    const maintenance = t.app.get(MaintenanceService);
    await maintenance.run("startup");
    expect(await t.db.select().from(chatRoomAgendas)).toHaveLength(1);
    expect(await t.db.select().from(chatRoomRules)).toHaveLength(1);
    await maintenance.nightly();
    await t.get(path).expect(404);
    for (const table of [chatRoomAgendas, chatRoomRules, chatRoomMessages, chatThreads, chatMessages, botRuns]) {
      expect(await t.db.select().from(table)).toHaveLength(0);
    }
  });
});
