import type { ChatRoomDetail, ChatRoomLinksResponse, ExecutionPlan } from "@relay/core";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema } from "../src/db/database.js";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const A = BOT, B = "bot_bbbbbbbbbbbb", C = "bot_cccccccccccc";
const ROOMS = "/api/v1/chats/rooms";
let serial = 0;

/** 안건과 자료(Task·메모·일정)의 연결: 한 안건에 여러 Task, 한 Task에 여러 안건을 이어 양쪽에서 본다. 담당 봇은 이을 때 정하고 비우면 이은 봇이다. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`안건과 업무의 연결 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); await pc.registerBots([{ id: A, name: "기획 봇" }, { id: B, name: "개발 봇", engine: "codex" }, { id: C, name: "검토 봇" }]); });
  afterEach(async () => { await t.close(); });

  const makeRoom = async (label: string, bots = [B]): Promise<ChatRoomDetail> => (await pc.post(ROOMS, { name: label, spaceId: null, hostBotId: A, bots })).body;
  const openAgenda = async (id: string, title: string) => ((await t.post(`${ROOMS}/${id}/agendas`, { title })).body as ChatRoomDetail).agendas.at(-1)!;
  const detail = async (id: string): Promise<ChatRoomDetail> => (await t.get(`${ROOMS}/${id}`)).body;
  const links = async (query = ""): Promise<ChatRoomLinksResponse> => { const response = await t.get(`${ROOMS}/links${query}`); expect(response.status, JSON.stringify(response.body)).toBe(200); return response.body; };
  const link = (room: string, agenda: string, body: Record<string, unknown>) => t.post(`${ROOMS}/${room}/agendas/${agenda}/links`, body);
  const turn = async (id: string, text: string, to?: string[]): Promise<ExecutionPlan> => {
    expect((await t.post(`${ROOMS}/${id}/messages`, { requestId: `req-link-${String(serial += 1).padStart(4, "0")}`, text, attachments: [], ...(to ? { to } : {}) })).status).toBe(201);
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    return plan;
  };
  const self = (plan: ExecutionPlan, body: Record<string, unknown>) => pc.post(`${ROOMS}/self`, { chatId: plan.threadId, botId: plan.botId, ...body });

  it("한 안건에 여러 Task를, 한 Task에 여러 안건을 이어 양쪽에서 본다", async () => {
    const one = (await makeRoom("결제 기능")).room, two = (await makeRoom("출시 준비", [C])).room;
    const fix = await openAgenda(one.id, "결제 실패 고치기"), later = await openAgenda(one.id, "환불 흐름"), ship = await openAgenda(two.id, "2.11 출시");
    expect((await link(one.id, fix.id, { kind: "task", id: "task-a", title: "재시도 넣기", bot: "개발 봇" })).status).toBe(200);
    expect((await link(one.id, fix.id, { kind: "task", id: "task-b", title: "실패 기록 남기기" })).status).toBe(200);
    expect((await link(one.id, fix.id, { kind: "note", id: "note-a", title: "결제 설계", bot: A })).status).toBe(200);
    expect((await link(one.id, later.id, { kind: "task", id: "task-a", title: "재시도 넣기" })).status).toBe(200);
    expect((await link(two.id, ship.id, { kind: "task", id: "task-a", title: "재시도 넣기", bot: "@검토 봇" })).status).toBe(200);

    // 안건에서 본 자료.
    const room = await detail(one.id);
    expect(room.agendas[0]!.links).toEqual([
      { kind: "task", id: "task-a", title: "재시도 넣기", bot: { botId: B, name: "개발 봇" } },
      { kind: "task", id: "task-b", title: "실패 기록 남기기" },
      { kind: "note", id: "note-a", title: "결제 설계", bot: { botId: A, name: "기획 봇" } },
    ]);
    expect(room.messages.filter((line) => line.notice?.kind === "linked")).toHaveLength(4);

    // Task에서 본 안건: 방이 달라도 모두 보이고, 끝난 안건은 뒤로 간다.
    expect((await t.post(`${ROOMS}/${two.id}/agendas/${ship.id}/close`, { result: "내보냈습니다." })).status).toBe(200);
    expect((await links("?kind=task&id=task-a")).items.map((item) => [item.room.name, item.agenda.number, item.agenda.state, item.link.bot?.name ?? null])).toEqual([
      ["결제 기능", 2, "open", null], ["결제 기능", 1, "open", "개발 봇"], ["출시 준비", 1, "done", "검토 봇"],
    ]);
    expect((await links("?kind=note&id=note-a")).items).toEqual([{ room: { id: one.id, name: "결제 기능" }, agenda: { id: fix.id, number: 1, title: "결제 실패 고치기", state: "open" }, link: { kind: "note", id: "note-a", title: "결제 설계", bot: { botId: A, name: "기획 봇" } } }]);
    // 종류가 다르면 같은 ID라도 다른 자료다.
    expect((await links("?kind=event&id=task-a")).items).toEqual([]);
    expect((await links()).items).toHaveLength(5);
  });

  it("봇이 이으며 담당을 비우면 그 봇이, 정하면 그 봇이 맡는다. 다시 이어도 한 번만 남고 담당은 바꿀 때만 바뀐다", async () => {
    const { room } = await makeRoom("결제 기능");
    const host = await turn(room.id, "일을 나눠 주세요.");
    expect(host.text).toContain("--bot <봇>");
    expect((await self(host, { action: "link", link: { kind: "task", id: "task-a", title: "재시도 넣기" } })).body).toMatchObject({ done: "안건 #1에 이었습니다: 재시도 넣기 (담당 기획 봇)", agenda: { links: [{ id: "task-a", bot: { botId: A } }] } });
    expect((await self(host, { action: "link", link: { kind: "task", id: "task-b", title: "기록 남기기", bot: "개발 봇" } })).body.agenda.links).toMatchObject([{ id: "task-a" }, { id: "task-b", bot: { botId: B, name: "개발 봇" } }]);
    // 다시 이으며 비우면 앞서 정한 담당이 남는다.
    await self(host, { action: "link", link: { kind: "task", id: "task-b", title: "실패 기록 남기기" } });
    await self(host, { action: "link", link: { kind: "task", id: "task-a", title: "재시도 넣기", bot: B } });
    const agenda = (await detail(room.id)).agendas[0]!;
    expect(agenda.links).toEqual([{ kind: "task", id: "task-a", title: "재시도 넣기", bot: { botId: B, name: "개발 봇" } }, { kind: "task", id: "task-b", title: "실패 기록 남기기", bot: { botId: B, name: "개발 봇" } }]);
    expect((await detail(room.id)).messages.filter((line) => line.notice?.kind === "linked")).toHaveLength(2);
    const stranger = await self(host, { action: "link", link: { kind: "task", id: "task-c", title: "", bot: "검토 봇" } });
    expect(stranger.status).toBe(404);
    expect(stranger.body.error.message).toContain("담당은 방의 봇 가운데에서 정합니다");

    // 다음 차례의 봇은 이은 자료와 자기가 맡은 것이 몇 개인지 듣는다. 제외한 자료일 수 있어 이름은 싣지 않는다.
    await pc.event(host, 2, pc.settled(host, "나눴습니다."));
    const dev = await turn(room.id, "이어서 해 주세요.", [B]);
    expect(dev.text).toContain("이 안건에 이은 자료 2개(당신이 담당 2개)는 `relay room`으로 봅니다.");
    expect(dev.text).not.toContain("재시도 넣기");

    // 이름을 바꾸면 이어 둔 담당도 지금 이름으로 보인다.
    await t.db.update(schema.nativeBots).set({ name: "백엔드 봇" }).where(eq(schema.nativeBots.id, B));
    expect((await links("?kind=task&id=task-a")).items[0]!.link.bot).toEqual({ botId: B, name: "백엔드 봇" });
    expect((await detail(room.id)).agendas[0]!.links[0]!.bot).toEqual({ botId: B, name: "백엔드 봇" });
  });

  it("사용자가 담당을 바꾸거나 비우고, 풀면 그 안건에서만 빠진다", async () => {
    const { room } = await makeRoom("결제 기능"), one = await openAgenda(room.id, "하나"), two = await openAgenda(room.id, "둘");
    for (const agenda of [one, two]) await link(room.id, agenda.id, { kind: "event", id: "event-a", title: "배포 회의", bot: B });
    expect(((await link(room.id, one.id, { kind: "event", id: "event-a", title: "", bot: null })).body as ChatRoomDetail).agendas[0]!.links).toEqual([{ kind: "event", id: "event-a", title: "배포 회의" }]);
    const before = (await links()).revision;
    const gone = await t.post(`${ROOMS}/${room.id}/agendas/${two.id}/links/remove`, { kind: "event", id: "event-a" });
    expect(gone.status).toBe(200);
    expect((gone.body as ChatRoomDetail).messages.at(-1)!.notice).toMatchObject({ kind: "unlinked", number: 2, by: { kind: "user" }, link: { title: "배포 회의" } });
    // 다시 풀어도 알림이 늘지 않는다.
    await t.post(`${ROOMS}/${room.id}/agendas/${two.id}/links/remove`, { kind: "event", id: "event-a" });
    expect((await detail(room.id)).messages.filter((line) => line.notice?.kind === "unlinked")).toHaveLength(1);
    const now = await links("?kind=event&id=event-a");
    expect(now.items.map((item) => item.agenda.number)).toEqual([1]);
    expect(now.revision).toBeGreaterThan(before);
  });

  it("잘못된 요청은 거절하고, PC를 정하면 그 PC의 방에서만 찾는다", async () => {
    const { room } = await makeRoom("결제 기능"), agenda = await openAgenda(room.id, "하나");
    expect((await link(room.id, agenda.id, { kind: "folder", id: "x", title: "" })).status).toBe(400);
    expect((await link(room.id, "agd_missing", { kind: "task", id: "x", title: "" })).status).toBe(404);
    expect((await t.get(`${ROOMS}/links?kind=task`)).status).toBe(400);
    expect((await t.get(`${ROOMS}/links?kind=task&id=a&other=1`)).status).toBe(400);
    await link(room.id, agenda.id, { kind: "task", id: "task-a", title: "내 일" });
    expect((await links(`?device=${pc.deviceId}`)).items).toHaveLength(1);
    expect((await links("?device=dev-other")).items).toEqual([]);
    expect((await links("?device=dev-other&kind=task&id=task-a")).items).toEqual([]);
  });
});
