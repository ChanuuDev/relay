import type { ChatRoomDetail, ChatRoomMessage, ChatSpace, ExecutionPlan } from "@relay/core";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const A = BOT, B = "bot_bbbbbbbbbbbb", C = "bot_cccccccccccc";
let serial = 0;
const requestId = () => `req-call-${String(serial += 1).padStart(4, "0")}`;

/** 대화방의 협업: 매니저의 배정, 봇끼리의 질문·검토 요청, 호출 한도, 봇 들이기, 방 예약, 확인 필요 표시, 재시작 뒤 이어 가기. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`대화방 협업 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  const bots = [{ id: A, name: "기획 봇" }, { id: B, name: "개발 봇", engine: "codex" as const }, { id: C, name: "검토 봇" }];
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); await pc.registerBots(bots); });
  afterEach(async () => { await t.close(); });

  const dir = (key = "aaaaaaaaaaaaaaaaaaaaaaaa") => `relay-device://${pc.deviceId}/${key}`;
  const makeSpace = async (body: Record<string, unknown> = {}): Promise<ChatSpace> => {
    const response = await pc.post("/api/v1/chats/spaces", { name: "쇼핑몰", workDir: dir(), workDirName: "checkout", bots: [A, B, C], ...body });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.space;
  };
  const makeRoom = async (body: Record<string, unknown> = {}): Promise<ChatRoomDetail> => {
    const response = await pc.post("/api/v1/chats/rooms", { name: "결제 기능 검토", spaceId: null, hostBotId: A, bots: [B, C], ...body });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  };
  const detail = async (id: string): Promise<ChatRoomDetail> => (await t.get(`/api/v1/chats/rooms/${id}`)).body;
  const said = async (id: string, text: string, extra: Record<string, unknown> = {}): Promise<ChatRoomDetail> => {
    const response = await t.post(`/api/v1/chats/rooms/${id}/messages`, { requestId: requestId(), text, attachments: [], ...extra });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  };
  const shape = (messages: ChatRoomMessage[]) => messages.map((item) => item.role === "notice" ? `알림:${item.notice!.kind}`
    : item.role === "user" ? `사용자→${item.to!.map((bot) => bot.name).join(",")}:${item.text}`
    : item.role === "call" ? `${item.from?.name ?? `예약 「${item.call!.title}」`}⇒${item.to!.map((bot) => bot.name).join(",")}:${item.call!.kind}${item.call!.state === "done" ? "" : `(${item.call!.state})`}:${item.text}`
    : `${item.botName}:${item.state === "working" ? "…" : item.text}`);
  /** 기다리는 차례 하나를 집어 실행기가 받아들인 데까지 간다. */
  const begin = async (via: FakePc = pc): Promise<ExecutionPlan> => {
    const plan = await via.plan();
    expect(await via.go(plan)).toBe(true);
    await via.event(plan, 1, via.accepted(plan));
    return plan;
  };
  const finish = (plan: ExecutionPlan, text: string, seq = 2, via: FakePc = pc) => via.event(plan, seq, via.settled(plan, text));
  /** 봇이 자기 차례 안에서 부르는 `relay room`. */
  const self = (plan: ExecutionPlan, body: Record<string, unknown>, via: FakePc = pc) => via.post("/api/v1/chats/rooms/self", { chatId: plan.threadId, botId: plan.botId, ...body });
  const call = (plan: ExecutionPlan, kind: "assign" | "ask", to: string, text: string, extra: Record<string, unknown> = {}) => self(plan, { action: "call", kind, to, text, wait: false, requestId: requestId(), ...extra });
  it("기기 통합: 매니저가 다른 PC에 배정하고 결과가 원래 PC로 돌아온다", async () => {
    const home = await new FakePc(t, "집").connect();
    await home.registerBots([bots[1]!]);
    await pc.registerBots([bots[0]!, bots[2]!]);
    for (const via of [pc, home]) await via.get("/api/v1/agent/next?wait=0").set("X-Relay-Features", "chat").expect(204);
    const { room } = await makeRoom();
    await said(room.id, "시작");
    const host = await begin();
    expect((await call(host, "assign", B, "코드 검토")).status).toBe(200);
    await finish(host, "배정 완료");
    const worker = await begin(home);
    expect(worker.botId).toBe(B);
    await finish(worker, "검토 결과", 2, home);
    const report = await begin();
    expect(report.botId).toBe(A);
    expect(report.text).toContain("검토 결과");
    await finish(report, "확인");
  });

  const rows = async (query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> => (await t.db.execute(query) as unknown as { rows: Record<string, unknown>[] }).rows;

  it("자연어 호명과 참여 봇 간 질문은 매니저를 거치지 않고, 의결 요청만 매니저가 열어 한 번 받는다", async () => {
    const { room } = await makeRoom();
    const first = await said(room.id, "개발봇 인사해");
    expect(first.messages[1]?.to?.map((bot) => bot.botId)).toEqual([B]);
    const dev = await begin();
    expect(dev.text).toContain("매니저를 거치지 않고");
    const poll = { action: "poll", question: "어느 쪽으로 할까요?", options: ["유지", "교체"] };
    expect((await self(dev, poll)).status).toBe(403);
    expect((await call(dev, "ask", C, "검토해 주세요", { wait: true })).status).toBe(200);
    const review = await begin();
    expect(review.botId).toBe(C);
    await finish(review, "유지");
    await finish(dev, "검토 완료");
    await said(room.id, "기획 봇, 의결 부탁해");
    const host = await begin();
    expect(host.botId).toBe(A);
    expect(host.text).toContain("relay room poll");
    expect((await self(host, poll)).status).toBe(200);
    expect((await self(host, poll)).status).toBe(409);
    await finish(host, "결정을 기다립니다.");
    const now = await detail(room.id);
    expect(now.room.asking).toBe(true);
    const question = now.messages.find((item) => item.notice?.kind === "poll")!;
    const answer = { pollId: question.id, agenda: { id: question.agendaId }, to: [A], text: "유지", attachments: [] };
    const post = (text: string) => t.post(`/api/v1/chats/rooms/${room.id}/messages`, { ...answer, text, requestId: requestId() });
    const results = await Promise.all([post("유지"), post("교체")]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    const received = await begin();
    expect(received.botId).toBe(A);
    expect(received.text).toContain("사용자 답변: " + (results[0]!.status === 201 ? "유지" : "교체"));
    expect((await detail(room.id)).room.asking).toBeUndefined();
    expect((await self(received, poll)).status).toBe(200);
    expect((await self(received, { action: "agenda-done" })).status).toBe(200);
    const closed = await detail(room.id);
    expect(closed.messages.filter((item) => item.notice?.kind === "poll").at(-1)?.notice).toMatchObject({ cancelled: true });
    expect(closed.room.asking).toBeUndefined();
  });

  it("매니저가 일을 맡기면 맡은 봇이 방의 차례로 받고, 끝나면 결과가 매니저의 새 차례로 돌아온다. 새 일을 맡기는 것은 매니저만 한다", async () => {
    const { room } = await makeRoom();
    await said(room.id, "결제 실패를 고쳐 주세요.");
    const host = await begin();
    expect(host.text).toContain("relay room assign");
    expect(host.text).toContain("매니저를 거치지 않고 `relay room ask");
    const order = { action: "call", kind: "assign", to: "개발 봇", text: "결제 재시도 로직을 고쳐 주세요.", wait: false, requestId: "call-req-0001" };
    const made = await self(host, order);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.call).toMatchObject({ kind: "assign", state: "running", to: "개발 봇", reply: null });
    expect(made.body.done).toContain("일을 맡겼습니다");
    // 같은 요청 번호로 다시 부르면 한 번만 맡긴다.
    expect((await self(host, order)).body.call.id).toBe(made.body.call.id);
    let now = await detail(room.id);
    expect(shape(now.messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:결제 실패를 고쳐 주세요.", "기획 봇:…", "기획 봇⇒개발 봇:assign(running):결제 재시도 로직을 고쳐 주세요.", "개발 봇:…"]);

    const dev = await begin();
    expect(dev).toMatchObject({ botId: B, kind: "chat" });
    expect(dev.text).toContain("매니저 「기획 봇」이(가) 당신에게 맡긴 일입니다");
    expect(dev.text.endsWith("결제 재시도 로직을 고쳐 주세요.")).toBe(true);
    const refused = await call(dev, "assign", "검토 봇", "이것도 해 주세요.");
    expect([refused.status, refused.body.error.code]).toEqual([403, "FORBIDDEN"]);

    // 맡은 봇이 먼저 끝나도 매니저가 답하는 중이면 결과는 줄을 선다.
    await finish(dev, "재시도를 3회로 고쳤습니다.");
    expect((await pc.claim()).plan).toBeNull();
    now = await detail(room.id);
    expect(shape(now.messages).slice(3)).toEqual(["기획 봇⇒개발 봇:assign:결제 재시도 로직을 고쳐 주세요.", "개발 봇:재시도를 3회로 고쳤습니다.", "개발 봇⇒기획 봇:report(waiting):"]);
    expect(now.room).toMatchObject({ state: "working", queued: 1 });

    await finish(host, "개발 봇에게 맡겼습니다.");
    const back = await begin();
    expect(back.botId).toBe(A);
    expect(back.text).toContain("당신이 다른 봇에게 맡기거나 물은 일의 결과입니다");
    expect(back.text).toContain("「개발 봇」이(가) 맡은 일을 끝냈습니다 (배정 · 주제 #1).");
    expect(back.text).toContain("맡긴 일: 결제 재시도 로직을 고쳐 주세요.");
    expect(back.text).toContain("재시도를 3회로 고쳤습니다.");
    await finish(back, "결제 재시도를 고쳤습니다. 확인해 주세요.");
    // 결과를 돌려받은 차례는 다시 결과를 돌려주지 않는다.
    expect((await pc.claim()).plan).toBeNull();
    now = await detail(room.id);
    expect(shape(now.messages).slice(5)).toEqual(["개발 봇⇒기획 봇:report:", "기획 봇:결제 재시도를 고쳤습니다. 확인해 주세요."]);
    expect(now.room.state).toBe("idle");
    expect(now.room.queued).toBeUndefined();
    // 봇이 읽는 방의 대화에는 맡긴 말이 보이고, 돌려준 결과의 글은 겹쳐 싣지 않는다.
    const history = (await self(back, { action: "history", limit: 20 })).body.messages.map((item: { from: string; to: string[]; text: string }) => `${item.from}→${item.to.join(",")}:${item.text}`);
    expect(history).toContain("기획 봇→개발 봇:결제 재시도 로직을 고쳐 주세요.");
    expect(history.some((line: string) => line.includes("맡은 일을 끝냈습니다"))).toBe(false);
  });

  it("참여 봇끼리 묻고 검토를 요청한다. 기다려 받는 답은 새 차례를 만들지 않고, 더 기다리지 않기로 하면 새 차례로 돌아온다", async () => {
    const { room } = await makeRoom();
    await said(room.id, "결제 화면을 고쳐 주세요.", { to: [B] });
    const dev = await begin();
    const ask = (plan: ExecutionPlan, to: string, text: string) => call(plan, "ask", to, text, { wait: true });
    expect((await ask(dev, "개발 봇", "나에게 묻기")).status).toBe(400);
    const none = await ask(dev, "없는 봇", "누구세요?");
    expect([none.status, none.body.error.code]).toEqual([404, "NOT_FOUND"]);
    expect(none.body.error.message).toContain("기획 봇, 검토 봇");

    const asked = await ask(dev, "@검토 봇", "이 변경을 검토해 주세요.");
    expect(asked.body.call).toMatchObject({ kind: "ask", state: "running", to: "검토 봇" });
    const callId = asked.body.call.id as string;
    expect((await self(dev, { action: "call-result", callId })).body.call).toMatchObject({ state: "running", reply: null });
    const reviewer = await begin();
    expect(reviewer.botId).toBe(C);
    expect(reviewer.text).toContain("「개발 봇」이(가) 당신에게 묻거나 검토를 요청한 말입니다");
    // 서로의 답을 기다리며 멈추지 않게, 나를 기다리는 봇을 기다려 부르지는 못한다.
    const facing = await ask(reviewer, "개발 봇", "어느 파일인가요?");
    expect([facing.status, facing.body.error.code]).toEqual([409, "ROOM_BUSY"]);
    // 남이 부른 호출의 결과는 볼 수 없다.
    expect((await self(reviewer, { action: "call-result", callId })).status).toBe(404);
    await finish(reviewer, "문제없습니다. 이름 하나만 바꾸세요.");
    expect((await self(dev, { action: "call-result", callId })).body.call).toMatchObject({ state: "done", reply: "문제없습니다. 이름 하나만 바꾸세요.", error: null });
    await finish(dev, "검토를 받아 고쳤습니다.");
    expect((await pc.claim()).plan).toBeNull();
    expect(shape((await detail(room.id)).messages).slice(2)).toEqual(["개발 봇:검토를 받아 고쳤습니다.", "개발 봇⇒검토 봇:ask:이 변경을 검토해 주세요.", "검토 봇:문제없습니다. 이름 하나만 바꾸세요."]);

    // 기다리다 그만두면 결과는 새 차례로 돌아온다.
    await said(room.id, "한 번 더 검토받아 주세요.", { to: [B] });
    const again = await begin();
    const second = await ask(again, C, "다시 봐 주세요.");
    const left = await self(again, { action: "call-result", callId: second.body.call.id, detach: true });
    expect(left.body.done).toContain("더 기다리지 않습니다");
    await finish(again, "검토를 기다립니다.");
    await finish(await begin(), "두 번째도 좋습니다.");
    const report = await begin();
    expect(report.botId).toBe(B);
    expect(report.text).toContain("「검토 봇」이(가) 답했습니다 (질문·검토 요청 · 주제 #1).");
    expect(report.text).toContain("두 번째도 좋습니다.");
    await finish(report, "두 번째 검토도 받았습니다.");

    // 기다리던 명령이 끊겨 결과를 가져가지 못한 채 차례가 끝나도, 결과는 새 차례로 돌아온다.
    await said(room.id, "마지막으로 한 번만 더요.", { to: [B] });
    const cut = await begin();
    expect((await ask(cut, C, "마지막 검토입니다.")).body.call.state).toBe("running");
    const third = await begin();
    expect(third.botId).toBe(C);
    await finish(third, "세 번째도 좋습니다.");
    // 부른 봇이 아직 답하는 중이면 그 봇의 명령이 가져갈 수 있으므로 그대로 둔다.
    expect((await pc.claim()).plan).toBeNull();
    await finish(cut, "검토 결과를 받지 못했습니다.");
    // 답이 막 끝났으면 명령이 가져갈 틈을 준다. 그 틈이 지나도 가져가지 않은 답만 돌려준다.
    expect((await pc.claim()).plan).toBeNull();
    await t.db.execute(sql`UPDATE chat_room_calls SET ended_at = now() - interval '1 minute' WHERE wait AND taken_at IS NULL`);
    const handed = await begin();
    expect(handed.botId).toBe(B);
    expect(handed.text).toContain("세 번째도 좋습니다.");
    await finish(handed, "받았습니다.");
    expect((await pc.claim()).plan).toBeNull();
  });

  it("받을 봇이 답하는 중이면 줄을 서고, 사용자의 말 한 번 뒤로 부를 횟수와 시간에 한도가 있으며, 주제가 끝나면 줄 선 호출도 멈춘다", async () => {
    const { room } = await makeRoom();
    await said(room.id, "결제를 손봐 주세요.");
    const host = await begin();
    const assign = (to: string, n: number) => self(host, { action: "call", kind: "assign", to, text: `일 ${n}`, wait: false, requestId: `call-limit-${n}` });
    const states: string[] = [];
    for (let n = 1; n <= 12; n += 1) states.push((await assign(B, n)).body.call.state);
    expect(states).toEqual(["running", ...Array<string>(11).fill("waiting")]);
    const over = await assign(B, 13);
    expect([over.status, over.body.error.code]).toEqual([409, "ROOM_CALL_LIMIT"]);
    expect(over.body.error.message).toContain("12번");
    expect((await detail(room.id)).room).toMatchObject({ queued: 11 });

    // 사용자가 다시 말하면 한도를 새로 센다.
    await said(room.id, "검토 봇도 봐 주세요.", { to: [C] });
    expect((await assign(C, 14)).body.call.state).toBe("waiting");
    // 사용자의 마지막 말 뒤로 오래 지났으면 더 부르지 않는다.
    await t.db.execute(sql`UPDATE chat_room_messages SET created_at = now() - interval '3 hours' WHERE role = 'user'`);
    const late = await assign(C, 15);
    expect([late.status, late.body.error.code]).toEqual([409, "ROOM_CALL_LIMIT"]);
    expect(late.body.error.message).toContain("2시간");

    // 안건을 닫으면 줄을 선 호출은 보내지 않는다.
    expect((await self(host, { action: "agenda-done", result: "여기까지 합니다." })).status).toBe(200);
    const now = await detail(room.id);
    expect(now.messages.filter((item) => item.role === "notice").map((item) => item.notice)).toContainEqual({ kind: "calls-cancelled", number: 1, count: 12 });
    expect(now.messages.filter((item) => item.role === "call").map((item) => item.call!.state)).toEqual(["running", ...Array<string>(12).fill("cancelled")]);
    expect(now.room.queued).toBeUndefined();
    const after = await assign(C, 16);
    expect([after.status, after.body.error.code]).toEqual([409, "ROOM_CALL_LIMIT"]);
    expect(after.body.error.message).toContain("끝났습니다");

    // 이미 돌던 일은 끝까지 가지만, 끝난 안건의 결과는 매니저에게 다시 돌리지 않는다.
    const first = await begin();
    expect(first.botId).toBe(B);
    await finish(first, "일 1을 끝냈습니다.");
    await finish(host, "닫았습니다.");
    const user = await begin();
    expect(user.botId).toBe(C);
    await finish(user, "봤습니다.");
    expect((await pc.claim()).plan).toBeNull();
    expect(await rows(sql`SELECT kind, state, count(*)::int AS n FROM chat_room_calls GROUP BY kind, state ORDER BY state`)).toEqual([{ kind: "assign", state: "cancelled", n: 12 }, { kind: "assign", state: "done", n: 1 }]);
  });

  it("매니저는 기존 봇을 방에 들인다. 스페이스를 지정한 방에서는 그 스페이스에 배치된 봇만 들이고, 새 봇을 만들지는 못한다", async () => {
    const space = await makeSpace({ bots: [A, B] });
    const placed = (await makeRoom({ name: "배치된 방", spaceId: space.id, bots: [B] })).room;
    await said(placed.id, "검토 봇이 필요합니다.");
    const strict = await begin();
    const out = await self(strict, { action: "invite", bot: "검토 봇" });
    expect([out.status, out.body.error.code]).toEqual([409, "ROOM_BOTS_UNPLACED"]);
    await finish(strict, "스페이스에 없는 봇입니다.");

    const { room } = await makeRoom({ bots: [B] });
    await said(room.id, "검토할 봇을 불러 주세요.", { to: [A, B] });
    const first = await begin(), second = await begin();
    const [host, member] = first.botId === A ? [first, second] : [second, first];
    expect([(await self(member, { action: "invite", bot: "검토 봇" })).status, (await self(host, { action: "invite", bot: "없는 봇" })).status]).toEqual([403, 404]);
    const joined = await self(host, { action: "invite", bot: "검토 봇" });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body.done).toContain("검토 봇을(를) 방에 들였습니다");
    expect(joined.body.room.bots.map((bot: { name: string }) => bot.name)).toEqual(["기획 봇", "개발 봇", "검토 봇"]);
    expect((await self(host, { action: "invite", bot: C })).body.done).toContain("이미 이 방에 있습니다");
    const now = await detail(room.id);
    expect(now.room).toMatchObject({ version: 2 });
    expect(now.messages.at(-1)!.notice).toEqual({ kind: "bots-changed", joined: ["검토 봇"], left: [], by: { kind: "bot", botId: A, name: "기획 봇" } });
    // 들인 봇에게 바로 일을 맡길 수 있다.
    expect((await call(host, "assign", "검토 봇", "이 방의 결제 변경을 검토해 주세요.")).body.call).toMatchObject({ state: "running", to: "검토 봇" });
  });

  it("대화방 예약은 매니저나 방의 한 봇에게 방의 차례로 돌고, 스페이스나 작업 디렉토리가 바뀌면 다시 확인할 때까지 돌지 않는다", async () => {
    const space = await makeSpace();
    const { room } = await makeRoom({ spaceId: space.id, bots: [B] });
    const PLANNED = Date.UTC(2026, 11, 17, 0, 0, 0);
    const run = (request: string, botId = A, target: Record<string, unknown> = {}) => pc.post("/api/v1/execution/open", {
      requestId: request, kind: "schedule", adapterId: "native", targetId: `native:${botId}`, botId, title: "예약: 아침 점검", text: "밤사이 실패한 결제를 정리해 주세요.", threadId: null, deliveryId: null, keep: true,
      schedule: { id: `sch_room_${botId === A ? "host" : "bot"}`, plannedAt: PLANNED }, room: { id: room.id, target: "host", spaceId: space.id, workDir: dir(), ...target },
    });
    const opened = await run("sch_room_1");
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.replayed).toBe(false);
    expect((await run("sch_room_1")).body).toMatchObject({ replayed: true, turnId: opened.body.turnId });
    let now = await detail(room.id);
    expect(now.agendas.map((item) => [item.number, item.title, item.state, item.openedBy])).toEqual([[1, "아침 점검", "open", { kind: "schedule", title: "아침 점검" }]]);
    expect(shape(now.messages)).toEqual(["알림:agenda-opened", "예약 「아침 점검」⇒기획 봇:schedule:밤사이 실패한 결제를 정리해 주세요.", "기획 봇:…"]);
    // 방의 숨은 채팅에서 돌므로 채팅 목록에는 예약 채팅이 생기지 않는다.
    expect((await t.get("/api/v1/chats")).body.items).toEqual([]);

    const host = await begin();
    expect(host).toMatchObject({ botId: A, kind: "schedule", title: "결제 기능 검토", space: { id: space.id, workDir: dir() } });
    expect(host.text).toContain("정해 둔 예약 「아침 점검」이 시킨 말입니다");
    expect(host.text).toContain("주제 #1: 아침 점검");
    // 예약이 시킨 일에서도 매니저는 일을 나눈다.
    expect((await call(host, "assign", "개발 봇", "실패 건을 다시 처리해 주세요.")).body.call.state).toBe("running");
    await finish(host, "개발 봇에게 맡겼습니다.");
    await finish(await begin(), "다시 처리했습니다.");
    await finish(await begin(), "밤사이 실패 2건을 다시 처리했습니다.");

    // 방 안의 한 봇을 대상으로 한 예약은 그 봇이 받고, 열린 안건에 잇는다.
    const named = await run("sch_room_2", B, { target: "bot" });
    expect(named.status, JSON.stringify(named.body)).toBe(200);
    const dev = await begin();
    expect(dev).toMatchObject({ botId: B, kind: "schedule" });
    // 그 봇이 답하는 중이면 다음 회차는 받지 않는다.
    expect((await run("sch_room_3", B, { target: "bot" })).body.error.code).toBe("TURN_BUSY");
    await finish(dev, "정리했습니다.");
    now = await detail(room.id);
    expect(now.agendas).toHaveLength(1);
    expect(shape(now.messages).slice(-2)).toEqual(["예약 「아침 점검」⇒개발 봇:schedule:밤사이 실패한 결제를 정리해 주세요.", "개발 봇:정리했습니다."]);

    // 작업 디렉토리만 바뀌어도, 스페이스가 바뀌어도 예약을 다시 확인하기 전에는 돌지 않는다.
    const elsewhere = await run("sch_room_4", A, { workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb") });
    expect([elsewhere.status, elsewhere.body.error.code]).toEqual([409, "CONFLICT"]);
    expect((await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: null })).status).toBe(200);
    const moved = await run("sch_room_5");
    expect([moved.status, moved.body.error.code]).toEqual([409, "CONFLICT"]);
    expect(moved.body.error.message).toContain("다시 저장해 주세요");
    // 새 위치로 다시 저장한 예약은 돈다.
    expect((await run("sch_room_6", A, { spaceId: null, workDir: null })).status).toBe(200);
    const last = await begin();
    expect(last).toMatchObject({ botId: A, kind: "schedule", space: null });
    await finish(last, "새 위치에서 정리했습니다.");
    // 방이 지워졌으면 그렇게 알린다.
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/delete`, {})).body).toMatchObject({ deleted: true });
    expect((await run("sch_room_7", A, { spaceId: null, workDir: null })).status).toBe(404);
  });

  it("허락이나 답을 기다리는 봇은 방에 확인 필요로 보이고 한 번만 알린다. 끝을 모르는 일은 사용자가 가릴 때까지 기다렸다가 결과를 돌려준다", async () => {
    const { room } = await makeRoom({ bots: [B] });
    await pc.post("/api/v1/notifications/endpoints", { kind: "desktop", installId: "desktop-app-0001", label: "PC", timeZone: "Asia/Seoul", prefs: {} });
    await said(room.id, "배포해 주세요.");
    const host = await begin();
    const approval = { id: "ask_a", kind: "approval" as const, tool: "Bash", detail: "git push origin main", at: Date.now() };
    const progress = (seq: number, asks: unknown[]) => pc.event(host, seq, { kind: "progress", model: null, activity: { tools: seq, notes: [], errors: [], asks } } as never);
    await progress(2, [approval]);
    await progress(3, [approval]);
    let now = await detail(room.id);
    expect(now.room).toMatchObject({ asking: true, state: "working" });
    expect(now.room.bots.map((bot) => [bot.name, bot.asking ?? false])).toEqual([["기획 봇", true], ["개발 봇", false]]);
    expect((await t.get("/api/v1/chats/rooms")).body.items[0]).toMatchObject({ asking: true });
    expect(await rows(sql`SELECT kind, stage, count(*)::int AS n FROM notify_events WHERE kind = 'asking' GROUP BY kind, stage`)).toEqual([{ kind: "asking", stage: "ask", n: 1 }]);
    const feed = await pc.get("/api/v1/notifications/feed?install=desktop-app-0001&wait=0");
    expect(feed.body.items.map((item: { kind: string; title: string }) => [item.kind, item.title])).toEqual([["asking", "확인 필요"]]);
    await progress(4, []);
    expect((await detail(room.id)).room.asking).toBeUndefined();

    // 맡긴 일이 돌던 중에 PC가 꺼져 끝을 모르게 됐다. 저절로 다시 돌리거나 실패로 치지 않고 사용자의 확인을 기다린다.
    const made = await call(host, "assign", "개발 봇", "운영에 배포해 주세요.");
    const dev = await begin();
    await pc.event(dev, 2, pc.settled(dev, "", { state: "interrupted" }));
    await finish(host, "개발 봇에게 맡겼습니다.", 5);
    expect((await pc.claim()).plan).toBeNull();
    now = await detail(room.id);
    expect(now.room).toMatchObject({ asking: true });
    expect(now.messages.find((item) => item.call?.id === made.body.call.id)!.call).toMatchObject({ kind: "assign", state: "running" });

    // 사용자가 확인해 끝내면 그 결과(끝내지 못함)가 매니저에게 돌아간다.
    const chat = (await t.get(`/api/v1/chats/${dev.threadId}`)).body;
    const resolved = await t.post(`/api/v1/chats/${dev.threadId}/resolve`, { turnId: dev.turnId, runId: dev.runId, action: "acknowledge", expectedRouteVersion: chat.thread.routeVersion });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    const back = await begin();
    expect(back.botId).toBe(A);
    expect(back.text).toContain("「개발 봇」이(가) 맡은 일을 끝내지 못했습니다 (배정 · 주제 #1).");
    expect((await detail(room.id)).room.asking).toBeUndefined();
  });

  it("서버가 다시 떠도 줄을 선 호출과 돌려줄 결과가 이어진다", async () => {
    const { room } = await makeRoom({ bots: [B] });
    await said(room.id, "두 가지를 정리해 주세요.");
    const host = await begin();
    expect((await call(host, "assign", "개발 봇", "일 하나")).body.call.state).toBe("running");
    expect((await call(host, "assign", "개발 봇", "일 둘")).body.call.state).toBe("waiting");
    const dev = await begin();
    await finish(dev, "하나를 끝냈습니다.");
    await finish(host, "둘을 맡겼습니다.");

    // 아무도 훑기 전에 서버가 다시 떴다. 같은 저장소에 붙은 새 서버가 이어 간다.
    const again = await testApp({}, { db: t.db, close: async () => {} });
    try {
      const next = new FakePc(again);
      next.deviceId = pc.deviceId;
      const first = await begin(next), second = await begin(next);
      const byBot = new Map([first, second].map((plan) => [plan.botId, plan]));
      expect(byBot.get(A)!.text).toContain("「개발 봇」이(가) 맡은 일을 끝냈습니다");
      expect(byBot.get(A)!.text).toContain("하나를 끝냈습니다.");
      expect(byBot.get(B)!.text.endsWith("일 둘")).toBe(true);
      await finish(byBot.get(B)!, "둘도 끝냈습니다.", 2, next);
      // 매니저가 첫 결과를 읽는 중이라 두 번째 결과는 줄을 선다.
      expect((await next.claim()).plan).toBeNull();
      await finish(byBot.get(A)!, "하나를 확인했습니다.", 2, next);
      const last = await begin(next);
      expect(last.botId).toBe(A);
      expect(last.text).toContain("둘도 끝냈습니다.");
      await finish(last, "모두 끝났습니다.", 2, next);
      expect((await next.claim()).plan).toBeNull();
    } finally { await again.app.close(); }
    expect(await rows(sql`SELECT kind, state, count(*)::int AS n FROM chat_room_calls GROUP BY kind, state ORDER BY kind`)).toEqual([{ kind: "assign", state: "done", n: 2 }, { kind: "report", state: "done", n: 2 }]);
    expect((await detail(room.id)).room).toMatchObject({ state: "idle" });
  });
});
