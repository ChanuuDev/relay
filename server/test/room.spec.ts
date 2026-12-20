import type { ChatRoomDetail, ChatRoomMessage, ChatSpace, ExecutionPlan } from "@relay/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const A = BOT, B = "bot_bbbbbbbbbbbb", C = "bot_cccccccccccc";
let serial = 0;
const requestId = () => `req-room-${String(serial += 1).padStart(4, "0")}`;

/** 대화방(Messenger): 방 만들기·스페이스 바꾸기·매니저 응답·봇 지목·안건의 시작과 끝. 메모리 PGlite와 (주소가 있으면) 진짜 PostgreSQL에서 돌린다. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`대화방 (${name})`, () => {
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
    const response = await pc.post("/api/v1/chats/rooms", { name: "결제 기능 검토", spaceId: null, hostBotId: A, bots: [B], ...body });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  };
  const detail = async (id: string): Promise<ChatRoomDetail> => (await t.get(`/api/v1/chats/rooms/${id}`)).body;
  const say = (id: string, text: string, extra: Record<string, unknown> = {}) => t.post(`/api/v1/chats/rooms/${id}/messages`, { requestId: requestId(), text, attachments: [], ...extra });
  const said = async (id: string, text: string, extra: Record<string, unknown> = {}): Promise<ChatRoomDetail> => {
    const response = await say(id, text, extra);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  };
  it("기기 통합: 다른 PC의 봇으로 시작하고 같은 방에서 두 PC가 각각 자기 작업만 받는다", async () => {
    const home = await new FakePc(t, "집").connect();
    await home.registerBots([bots[1]!]);
    await pc.registerBots([bots[0]!, bots[2]!]);
    const target = { adapterId: "native", targetId: `native:${B}` };
    const denied = await pc.post("/api/v1/chats", { target, text: "공유 꺼짐" });
    expect(denied.status).toBeGreaterThanOrEqual(400);
    await home.get("/api/v1/agent/next?wait=0").set("X-Relay-Features", "chat").expect(204);
    const thread = await pc.start("시작", { target });
    expect(thread.thread.deviceId).toBe(home.deviceId);
    expect((await pc.claim()).plan).toBeFalsy();
    expect((await home.run("완료")).botId).toBe(B);

    const { room } = await makeRoom();
    expect(room.bots.every((item) => !item.missing)).toBe(true);
    await said(room.id, "같이 확인", { to: [A, B] });
    expect((await pc.run("사무실 응답")).botId).toBe(A);
    expect((await home.run("집 응답")).botId).toBe(B);
    const replies = (await detail(room.id)).messages.map((message) => message.text);
    expect(replies).toEqual(expect.arrayContaining(["사무실 응답", "집 응답"]));

    const space = await makeSpace({ workDir: null, workDirName: null });
    await pc.start("공유", { target, spaceId: space.id });
    expect((await home.run("공유 응답")).botId).toBe(B);
    const fixed = await makeSpace({ name: "로컬 전용" });
    const blocked = await pc.post("/api/v1/chats", { target, text: "제한", spaceId: fixed.id });
    expect(blocked.status).toBeGreaterThanOrEqual(400);
    expect((await home.claim()).plan).toBeFalsy();
  });

  const shape = (messages: ChatRoomMessage[]) => messages.map((item) => item.role === "notice" ? `알림:${item.notice!.kind}` : item.role === "user" ? `사용자→${item.to!.map((bot) => bot.name).join(",")}:${item.text}` : `${item.botName}:${item.state === "working" ? "…" : item.text}`);
  /** 기다리는 차례를 모두 집어, 봇마다 준 답으로 끝낸다. */
  const runAll = async (answers: Record<string, string>): Promise<Record<string, ExecutionPlan>> => {
    const plans: Record<string, ExecutionPlan> = {};
    for (let count = Object.keys(answers).length; count > 0; count -= 1) {
      const plan = await pc.plan();
      expect(await pc.go(plan)).toBe(true);
      await pc.event(plan, 1, pc.accepted(plan));
      await pc.event(plan, 2, pc.settled(plan, answers[plan.botId!]!));
      plans[plan.botId!] = plan;
    }
    return plans;
  };

  it("스페이스를 지정해 방을 만들면 그 스페이스의 봇 가운데 매니저와 참여 봇이 정해지고, 배치하지 않은 봇은 받지 않는다", async () => {
    const space = await makeSpace({ bots: [A, B] });
    const out = await pc.post("/api/v1/chats/rooms", { name: "결제", spaceId: space.id, hostBotId: A, bots: [C] });
    expect([out.status, out.body.error.code, out.body.error.details.bots]).toEqual([409, "ROOM_BOTS_UNPLACED", [C]]);

    const { room, agendas, messages } = await makeRoom({ id: "room_first", spaceId: space.id, bots: [B] });
    expect(room).toMatchObject({ id: "room_first", name: "결제 기능 검토", deviceId: pc.deviceId, hostBotId: A, version: 1, state: "idle", openAgendas: 0, space: { id: space.id, name: "쇼핑몰", workDir: dir(), workDirName: "checkout" } });
    expect(room.bots.map((bot) => [bot.botId, bot.name, bot.host])).toEqual([[A, "기획 봇", true], [B, "개발 봇", false]]);
    expect([agendas, messages]).toEqual([[], []]);
    // 같은 ID로 다시 만들면 만들어 둔 방을 돌려준다.
    expect((await makeRoom({ id: "room_first", name: "다른 이름", hostBotId: B, bots: [] })).room).toMatchObject({ name: "결제 기능 검토", hostBotId: A });

    const list = await pc.get(`/api/v1/chats/rooms?device=${pc.deviceId}`);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual(["room_first"]);
    expect((await pc.get("/api/v1/chats/rooms").set("If-None-Match", list.headers.etag as string)).status).toBe(304);
    // 없는 봇·없는 스페이스·PC를 모르는 요청은 받지 않는다.
    expect((await pc.post("/api/v1/chats/rooms", { name: "유령", spaceId: null, hostBotId: "bot_ffffffffffff", bots: [] })).status).toBe(404);
    expect((await pc.post("/api/v1/chats/rooms", { name: "없는 자리", spaceId: "spc_none", hostBotId: A, bots: [] })).status).toBe(404);
    expect((await t.post("/api/v1/chats/rooms", { name: "PC 없음", spaceId: null, hostBotId: A, bots: [] })).status).toBe(400);
  });

  it("지목이 없으면 매니저가 스페이스의 작업 디렉토리에서 받고, 첫 말로 주제가 열린다", async () => {
    const space = await makeSpace();
    const { room } = await makeRoom({ spaceId: space.id, bots: [B, C] });
    const sent = await said(room.id, "결제 실패 원인을 찾아 주세요.");
    expect(sent.room).toMatchObject({ state: "working", openAgendas: 1 });
    expect(sent.agendas.map((item) => [item.number, item.title, item.state, item.openedBy.kind])).toEqual([[1, "결제 실패 원인을 찾아 주세요.", "open", "user"]]);
    expect(shape(sent.messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:결제 실패 원인을 찾아 주세요.", "기획 봇:…"]);
    expect(sent.messages[2]).toMatchObject({ botId: A, state: "working", agendaId: sent.agendas[0]!.id, pending: { botId: A } });

    const plan = await pc.plan();
    expect(plan).toMatchObject({ botId: A, targetName: "기획 봇", engine: "claude", kind: "chat", title: "결제 기능 검토", session: { resume: false }, context: "", space: { id: space.id, workDir: dir() } });
    // 봇은 말 앞에 방의 사정을 받는다.
    expect(plan.text).toContain("[Relay Messenger · 대화방 「결제 기능 검토」]");
    expect(plan.text).toContain("당신은 이 방의 매니저 「기획 봇」입니다");
    expect(plan.text).toContain("참여 봇: 기획 봇(매니저)(당신) / 개발 봇 / 검토 봇");
    expect(plan.text).toContain("스페이스: 쇼핑몰 · 작업 디렉토리 checkout");
    expect(plan.text).toContain("주제 #1: 결제 실패 원인을 찾아 주세요.");
    expect(plan.text).toContain("relay room agenda done");
    expect(plan.text.endsWith("사용자가 방에 한 말입니다. 매니저인 당신이 받습니다.\n\n결제 실패 원인을 찾아 주세요.")).toBe(true);
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, pc.settled(plan, "카드사 응답 시간 초과였습니다."));

    const done = await detail(room.id);
    expect(done.room).toMatchObject({ state: "idle", preview: "카드사 응답 시간 초과였습니다." });
    expect(shape(done.messages).at(-1)).toBe("기획 봇:카드사 응답 시간 초과였습니다.");
    expect(done.messages.at(-1)).toMatchObject({ state: "done", chatId: plan.threadId, pending: null, activity: { tools: 1 } });

    // 이어 말하면 같은 안건에서 같은 세션으로 잇고, 방의 사정은 짧게만 받는다.
    await said(room.id, "재시도 정책도 알려 주세요.");
    const next = await pc.plan();
    expect(next.session).toEqual({ key: plan.session!.key, resume: true });
    expect(next.text).not.toContain("이 방에서 일하는 법");
    expect(next.text).toContain("주제 #1");
    expect((await detail(room.id)).agendas).toHaveLength(1);
    // 방의 숨은 채팅은 채팅 목록에 보이지 않고, 스페이스의 채팅 수에도 들지 않는다.
    expect((await t.get("/api/v1/chats")).body.items).toEqual([]);
    expect((await pc.get(`/api/v1/chats/spaces?device=${pc.deviceId}`)).body.items[0].chats).toBe(0);
  });

  it("지목한 봇이 받는다: 받는 봇을 고르거나 글에 @이름을 쓰고, 여럿을 지목하면 저마다 자기 세션에서 답한다", async () => {
    const { room } = await makeRoom({ bots: [B, C] });
    await said(room.id, "구현 범위를 알려 주세요.", { to: [B] });
    const first = await runAll({ [B]: "세 화면입니다." });
    expect(first[B]).toMatchObject({ botId: B, engine: "codex", space: null });
    expect(first[B]!.text).toContain("당신은 이 방의 참여 봇 「개발 봇」입니다");
    expect(first[B]!.text).toContain("사용자가 당신을 지목해 한 말입니다.");

    const both = await said(room.id, "@검토 봇 @개발 봇 서로의 계획을 확인해 주세요.");
    expect(shape(both.messages).slice(-3)).toEqual(["사용자→개발 봇,검토 봇:@검토 봇 @개발 봇 서로의 계획을 확인해 주세요.", "개발 봇:…", "검토 봇:…"]);
    const second = await runAll({ [B]: "확인했습니다.", [C]: "문제없습니다." });
    expect(second[B]!.session).toEqual({ key: first[B]!.session!.key, resume: true });
    expect(second[C]!.session!.resume).toBe(false);
    expect(second[B]!.threadId).not.toBe(second[C]!.threadId);
    // 검토 봇은 처음 불렸으므로 앞서 오간 말을 받는다. 개발 봇은 자기가 한 말을 다시 받지 않는다.
    expect(second[C]!.text).toContain("이 방에서 앞서 오간 말");
    expect(second[C]!.text).toContain("- 사용자 → 개발 봇: 구현 범위를 알려 주세요.");
    expect(second[C]!.text).toContain("- 개발 봇: 세 화면입니다.");
    expect(second[B]!.text).not.toContain("세 화면입니다.");

    // 매니저는 그사이 다른 봇들과 오간 말을 받는다.
    await said(room.id, "정리해 주세요.");
    const host = await runAll({ [A]: "정리했습니다." });
    expect(host[A]!.text).toContain("- 검토 봇: 문제없습니다.");
    // 방에 없는 봇은 지목할 수 없다.
    const { room: small } = await makeRoom({ name: "둘만", bots: [] });
    const outsider = await say(small.id, "들어와 주세요.", { to: [C] });
    expect([outsider.status, outsider.body.error.code]).toEqual([422, "TARGET_UNSUPPORTED"]);
  });

  it("같은 스페이스의 두 방은 매니저가 달라도 대화·주제·세션이 섞이지 않는다", async () => {
    const space = await makeSpace();
    const { room: pay } = await makeRoom({ spaceId: space.id, name: "결제 기능 검토", hostBotId: A, bots: [B] });
    const { room: design } = await makeRoom({ spaceId: space.id, name: "디자인 검토", hostBotId: B, bots: [A] });
    await said(pay.id, "결제 흐름을 봐 주세요.");
    const one = await runAll({ [A]: "결제 흐름입니다." });
    await said(design.id, "색을 정해 주세요.");
    const two = await runAll({ [B]: "파랑입니다." });
    expect(two[B]!.text).not.toContain("결제 흐름");
    // 같은 봇도 방마다 세션이 따로다.
    await said(design.id, "의견 주세요.", { to: [A] });
    const three = await runAll({ [A]: "좋습니다." });
    expect(three[A]!.session!.resume).toBe(false);
    expect(three[A]!.threadId).not.toBe(one[A]!.threadId);
    expect(three[A]!.text).not.toContain("결제 흐름");
    expect(three[A]!.text).toContain("- 개발 봇: 파랑입니다.");
    expect(shape((await detail(pay.id)).messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:결제 흐름을 봐 주세요.", "기획 봇:결제 흐름입니다."]);
    expect((await detail(design.id)).agendas.map((item) => item.title)).toEqual(["색을 정해 주세요."]);
  });

  it("주제는 사용자가 새로 열고 닫으며, 봇도 자기 차례의 주제를 닫고 자료를 잇는다", async () => {
    const { room } = await makeRoom({ bots: [B] });
    const first = await said(room.id, "모바일 사용성을 개선해 주세요.");
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));

    // 봇이 차례 안에서 relay room으로 방을 보고, 자료를 잇고, 안건을 닫는다.
    const self = (body: Record<string, unknown>) => pc.post("/api/v1/chats/rooms/self", { chatId: plan.threadId, botId: A, ...body });
    const shown = await self({ action: "show" });
    expect(shown.body).toMatchObject({ room: { name: "결제 기능 검토", host: "기획 봇", space: null }, agenda: { number: 1, state: "open" } });
    expect(shown.body.room.bots).toEqual([{ name: "기획 봇", description: "", host: true, self: true }, { name: "개발 봇", description: "", host: false, self: false }]);
    const linked = await self({ action: "link", link: { kind: "task", id: "task_1234", title: "모바일 메뉴 고치기" } });
    expect(linked.body.done).toBe("주제 #1에 이었습니다: 모바일 메뉴 고치기 (담당 기획 봇)");
    await self({ action: "link", link: { kind: "task", id: "task_1234", title: "모바일 메뉴 고치기" } });
    const history = await self({ action: "history", limit: 10 });
    expect(history.body.messages.map((item: { from: string; text: string }) => [item.from, item.text])).toEqual([["사용자", "모바일 사용성을 개선해 주세요."], ["기획 봇", "(답하는 중)"]]);
    // 다른 봇의 이름으로는 쓸 수 없다.
    expect((await pc.post("/api/v1/chats/rooms/self", { chatId: plan.threadId, botId: B, action: "show" })).status).toBe(403);
    const closed = await self({ action: "agenda-done", result: "메뉴를 고치고 Task를 이었습니다." });
    expect(closed.body.done).toBe("주제 #1 「모바일 사용성을 개선해 주세요.」을 닫았습니다.");
    expect((await self({ action: "agenda-done", result: null })).status).toBe(409);
    await pc.event(plan, 2, pc.settled(plan, "끝냈습니다."));

    let now = await detail(room.id);
    expect(now.agendas[0]).toMatchObject({ state: "done", result: "메뉴를 고치고 Task를 이었습니다.", closedBy: { kind: "bot", botId: A, name: "기획 봇" }, links: [{ kind: "task", id: "task_1234", title: "모바일 메뉴 고치기" }] });
    expect(shape(now.messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:모바일 사용성을 개선해 주세요.", "기획 봇:끝냈습니다.", "알림:linked", "알림:agenda-closed"]);
    expect(now.room.openAgendas).toBe(0);

    // 끝난 안건에는 말할 수 없고, 열린 안건이 없으면 다음 말이 새 안건을 연다.
    const late = await say(room.id, "하나 더요.", { agenda: { id: first.agendas[0]!.id } });
    expect([late.status, late.body.error.code]).toEqual([409, "CONFLICT"]);
    await said(room.id, "결제 화면도 봐 주세요.");
    await runAll({ [A]: "보겠습니다." });
    // 사용자가 안건을 따로 열고, 그 안건으로 말하고, 닫는다.
    const opened = await t.post(`/api/v1/chats/rooms/${room.id}/agendas`, { title: "릴리스 일정" });
    expect(opened.status).toBe(201);
    const release = (opened.body as ChatRoomDetail).agendas.find((item) => item.title === "릴리스 일정")!;
    const titled = await said(room.id, "다음 주 금요일로 잡아 주세요.", { agenda: { id: release.id }, to: [B] });
    expect(titled.messages.at(-1)!.agendaId).toBe(release.id);
    const named = await runAll({ [B]: "잡았습니다." });
    expect(named[B]!.text).toContain("주제 #3: 릴리스 일정");
    const fresh = await said(room.id, "회고를 준비해 주세요.", { agenda: { new: true, title: "회고" } });
    await runAll({ [A]: "준비하겠습니다." });
    expect(fresh.agendas.map((item) => [item.number, item.title, item.state])).toEqual([[1, "모바일 사용성을 개선해 주세요.", "done"], [2, "결제 화면도 봐 주세요.", "open"], [3, "릴리스 일정", "open"], [4, "회고", "open"]]);
    const shut = await t.post(`/api/v1/chats/rooms/${room.id}/agendas/${release.id}/close`, { result: "금요일 배포" });
    expect(shut.status).toBe(200);
    now = shut.body;
    expect(now.agendas.find((item) => item.id === release.id)).toMatchObject({ state: "done", result: "금요일 배포", closedBy: { kind: "user" } });
    expect(now.room.openAgendas).toBe(2);
    // 참여 봇은 자기 차례가 아닌 안건을 닫지 못한다(매니저는 닫는다).
    const member = await pc.post("/api/v1/chats/rooms/self", { chatId: named[B]!.threadId, botId: B, action: "agenda-done", result: null, agenda: 2 });
    expect(member.status).toBe(403);
    const host = await pc.post("/api/v1/chats/rooms/self", { chatId: plan.threadId, botId: A, action: "agenda-done", result: null, agenda: 2 });
    expect(host.status).toBe(200);
  });

  it("스페이스를 바꾸면 매니저와 참여 봇을 새 스페이스에 맞춰 다시 정하고, 다음 말은 새 작업 위치의 새 세션에서 앞 대화 없이 시작한다", async () => {
    const shop = await makeSpace();
    const design = await makeSpace({ name: "디자인", workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb"), workDirName: "design", bots: [A, C] });
    const { room } = await makeRoom({ spaceId: shop.id, bots: [B] });
    await said(room.id, "비밀 결제 키 이름은 PAY_KEY 입니다.", { agenda: { new: true, title: "결제 연동" } });
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    // 답하는 중에는 스페이스를 바꾸지 않는다.
    const busy = await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: design.id, hostBotId: A, bots: [C] });
    expect([busy.status, busy.body.error.code]).toEqual([409, "ROOM_BUSY"]);
    await pc.event(plan, 2, pc.settled(plan, "기억했습니다."));

    // 새 스페이스에 없는 참여 봇이 남아 있으면 받지 않는다.
    const unplaced = await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: design.id });
    expect([unplaced.status, unplaced.body.error.code, unplaced.body.error.details.bots]).toEqual([409, "ROOM_BOTS_UNPLACED", [B]]);
    const stale = await t.post(`/api/v1/chats/rooms/${room.id}`, { name: "x", expectedVersion: 9 });
    expect([stale.status, stale.body.error.code]).toEqual([409, "STALE_ROOM"]);
    const moved = await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: design.id, hostBotId: A, bots: [A, C], expectedVersion: 1 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((moved.body as ChatRoomDetail).room).toMatchObject({ version: 2, space: { id: design.id, workDirName: "design" } });
    expect((moved.body as ChatRoomDetail).room.bots.map((bot) => bot.name)).toEqual(["기획 봇", "검토 봇"]);
    expect(shape((moved.body as ChatRoomDetail).messages).slice(-2)).toEqual(["알림:space-changed", "알림:bots-changed"]);
    expect((moved.body as ChatRoomDetail).messages.at(-2)!.notice).toEqual({ kind: "space-changed", from: "쇼핑몰", to: "디자인" });

    await said(room.id, "시안을 봐 주세요.");
    const next = await pc.plan();
    expect(next.session!.resume).toBe(false);
    expect(next.space).toMatchObject({ id: design.id, workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb") });
    // 앞 스페이스에서 나눈 말은 넘어가지 않는다. 방에는 남는다.
    expect(next.text).not.toContain("PAY_KEY");
    expect(next.context).toBe("");
    expect(shape((await detail(room.id)).messages)[1]).toBe("사용자→기획 봇:비밀 결제 키 이름은 PAY_KEY 입니다.");
    expect(await pc.go(next)).toBe(true);
    await pc.event(next, 1, pc.accepted(next));
    await pc.event(next, 2, pc.settled(next, "봤습니다."));
    // 스페이스를 풀면 봇마다의 기본 작업 환경으로 돌아간다.
    const cleared = await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: null });
    expect((cleared.body as ChatRoomDetail).room.space).toBeNull();
    await said(room.id, "이어서 해 주세요.");
    expect((await pc.plan()).space).toBeNull();
  });

  it("매니저가 스페이스에서 빠지면 매니저에게는 보내지 않고 새 매니저를 고르게 한다. 지목한 봇은 받는다", async () => {
    const space = await makeSpace();
    const { room } = await makeRoom({ spaceId: space.id, bots: [B] });
    await pc.post(`/api/v1/chats/spaces/${space.id}`, { bots: [B, C] });
    const now = await detail(room.id);
    expect(now.room.bots.find((bot) => bot.host)).toMatchObject({ botId: A, unplaced: true });
    expect(now.room.hostIssue).toContain("이 스페이스에서 빠졌습니다");
    const refused = await say(room.id, "시작해 주세요.");
    expect([refused.status, refused.body.error.code]).toEqual([409, "ROOM_HOST_REQUIRED"]);
    expect((await detail(room.id)).messages).toEqual([]);
    await said(room.id, "시작해 주세요.", { to: [B] });
    await runAll({ [B]: "시작했습니다." });
    // 새 매니저는 스페이스에 배치된 방의 봇이어야 한다.
    const bad = await t.post(`/api/v1/chats/rooms/${room.id}`, { hostBotId: C });
    expect(bad.status).toBe(400);
    const chosen = await t.post(`/api/v1/chats/rooms/${room.id}`, { hostBotId: B });
    expect((chosen.body as ChatRoomDetail).room).toMatchObject({ hostBotId: B });
    expect((chosen.body as ChatRoomDetail).room.hostIssue).toBeUndefined();
    expect((chosen.body as ChatRoomDetail).messages.at(-1)!.notice).toEqual({ kind: "host-changed", from: "기획 봇", to: "개발 봇" });
    await said(room.id, "이어서 해 주세요.");
    expect((await pc.plan()).botId).toBe(B);
    // 꺼 둔 봇은 받지 못한다.
    await pc.registerBots([{ id: A, name: "기획 봇" }, { id: B, name: "개발 봇", engine: "codex", enabled: false }, { id: C, name: "검토 봇" }]);
    const { room: other } = await makeRoom({ name: "꺼진 매니저", hostBotId: B, bots: [] });
    const off = await say(other.id, "계세요?");
    expect([off.status, off.body.error.code]).toEqual([409, "ROOM_HOST_REQUIRED"]);
  });

  it("같은 요청 번호로 다시 보내면 한 번만 접수하고, 방을 지우면 방의 채팅과 주제가 함께 사라진다", async () => {
    const { room } = await makeRoom({ bots: [B] });
    const body = { requestId: "req-room-same", text: "한 번만 받아 주세요.", attachments: [] };
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/messages`, body)).status).toBe(201);
    const again = await t.post(`/api/v1/chats/rooms/${room.id}/messages`, body);
    expect(again.status).toBe(201);
    expect(shape((again.body as ChatRoomDetail).messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:한 번만 받아 주세요.", "기획 봇:…"]);
    const reused = await t.post(`/api/v1/chats/rooms/${room.id}/messages`, { ...body, text: "다른 말" });
    expect([reused.status, reused.body.error.code]).toEqual([409, "REQUEST_ID_REUSED"]);
    await runAll({ [A]: "받았습니다." });

    const removed = await t.post(`/api/v1/chats/rooms/${room.id}/delete`, {});
    expect(removed.body).toMatchObject({ deleted: true });
    expect((await t.get(`/api/v1/chats/rooms/${room.id}`)).status).toBe(404);
    const left = (await t.db.execute("SELECT (SELECT count(*)::int FROM chat_threads) AS threads, (SELECT count(*)::int FROM chat_room_messages) AS lines, (SELECT count(*)::int FROM chat_room_agendas) AS agendas, (SELECT count(*)::int FROM chat_room_bots) AS bots")) as unknown as { rows: Record<string, number>[] };
    expect(left.rows[0]).toEqual({ threads: 0, lines: 0, agendas: 0, bots: 0 });
  });

  it("답하는 중인 봇에게 다시 말하면 그 답에 말을 더하고, 한가한 봇은 새 차례로 받는다", async () => {
    const { room } = await makeRoom({ bots: [B] });
    await said(room.id, "색을 골라 주세요.");
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    // 실행 중인 안건과 다른 새 안건을 가리키면 실행기에 전달하기 전에 거절한다.
    const crossAgenda = await say(room.id, "독립된 검토", { agenda: { new: true } });
    expect(crossAgenda.status).toBe(409);
    expect(crossAgenda.body.error.code).toBe("ROOM_BUSY");
    const waiting = say(room.id, "@기획 봇 @개발 봇 파랑으로 해 주세요.").then((response) => response);
    // 매니저에게는 도는 답에 말을 더하라고 전한다.
    let controls = (await pc.claim(2_000)).controls;
    for (let tries = 0; !controls.length && tries < 5; tries += 1) controls = (await pc.claim(2_000)).controls;
    expect(controls).toMatchObject([{ kind: "steer", text: "@기획 봇 @개발 봇 파랑으로 해 주세요.", runId: plan.runId, threadId: plan.threadId }]);
    await pc.post("/api/v1/execution/control", { threadId: plan.threadId, requestId: controls[0]!.requestId, state: "written", error: null });
    const sent = await waiting;
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const body = sent.body as ChatRoomDetail;
    // 매니저의 답은 하나 그대로고, 개발 봇만 새 답을 시작한다.
    expect(shape(body.messages)).toEqual(["알림:agenda-opened", "사용자→기획 봇:색을 골라 주세요.", "기획 봇:…", "사용자→기획 봇,개발 봇:@기획 봇 @개발 봇 파랑으로 해 주세요.", "개발 봇:…"]);
    expect(body.room.bots.map((bot) => [bot.name, bot.busy ?? false])).toEqual([["기획 봇", true], ["개발 봇", true]]);
    const other = await pc.plan();
    expect(other.botId).toBe(B);
    // 한 봇만 받았고 그 봇이 답하는 중이었으면 말만 더한 것으로 남는다.
    const more = say(room.id, "글자는 흰색으로요.").then((response) => response);
    controls = [];
    for (let tries = 0; !controls.length && tries < 5; tries += 1) controls = (await pc.claim(2_000)).controls;
    await pc.post("/api/v1/execution/control", { threadId: plan.threadId, requestId: controls[0]!.requestId, state: "written", error: null });
    expect(((await more).body as ChatRoomDetail).messages.at(-1)).toMatchObject({ role: "user", text: "글자는 흰색으로요.", steered: true, to: [{ botId: A, name: "기획 봇" }] });
  });

  it("스페이스를 지우면 그 스페이스를 지정한 방은 미지정이 된다", async () => {
    const space = await makeSpace();
    const { room } = await makeRoom({ spaceId: space.id, bots: [B] });
    await said(room.id, "시작해 주세요.");
    await runAll({ [A]: "시작했습니다." });
    const gone = await pc.post(`/api/v1/chats/spaces/${space.id}/delete`, {});
    expect(gone.body).toMatchObject({ deleted: true, moved: 0 });
    expect((await detail(room.id)).room).toMatchObject({ space: null, version: 2 });
    await said(room.id, "이어서 해 주세요.");
    expect((await pc.plan())).toMatchObject({ space: null, session: { resume: false } });
  });
});
