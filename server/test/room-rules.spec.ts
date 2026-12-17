import type { ChatRoomDetail, ChatRoomRule, ChatSpace, ExecutionPlan } from "@relay/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const A = BOT, B = "bot_bbbbbbbbbbbb", C = "bot_cccccccccccc";
let serial = 0;

/** 방의 공통 지침·결정사항: 누가 적고 고치는지, 봇에게 언제 건네는지, 스페이스를 바꾸면 무엇이 남는지. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`방의 공통 지침·결정사항 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); await pc.registerBots([{ id: A, name: "기획 봇" }, { id: B, name: "개발 봇", engine: "codex" }, { id: C, name: "검토 봇" }]); });
  afterEach(async () => { await t.close(); });

  const makeRoom = async (body: Record<string, unknown> = {}): Promise<ChatRoomDetail> => (await pc.post("/api/v1/chats/rooms", { name: "결제 기능 검토", spaceId: null, hostBotId: A, bots: [B], ...body })).body;
  const makeSpace = async (label: string): Promise<ChatSpace> => (await pc.post("/api/v1/chats/spaces", { name: label, workDir: null, workDirName: null, bots: [A, B, C] })).body.space;
  const detail = async (id: string): Promise<ChatRoomDetail> => (await t.get(`/api/v1/chats/rooms/${id}`)).body;
  const rules = async (id: string): Promise<ChatRoomRule[]> => (await detail(id)).rules!;
  const add = async (id: string, kind: "guide" | "decision", text: string): Promise<ChatRoomRule> => {
    const response = await t.post(`/api/v1/chats/rooms/${id}/rules`, { kind, text });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return (response.body as ChatRoomDetail).rules!.at(-1)!;
  };
  /** 방에 말해 받은 봇의 차례를 시작시킨다. */
  const turn = async (id: string, text: string, to?: string[]): Promise<ExecutionPlan> => {
    const response = await t.post(`/api/v1/chats/rooms/${id}/messages`, { requestId: `req-rule-${String(serial += 1).padStart(4, "0")}`, text, attachments: [], ...(to ? { to } : {}) });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    return plan;
  };
  const finish = (plan: ExecutionPlan, text = "했습니다.") => pc.event(plan, 2, pc.settled(plan, text));
  const self = (plan: ExecutionPlan, body: Record<string, unknown>) => pc.post("/api/v1/chats/rooms/self", { chatId: plan.threadId, botId: plan.botId, ...body });

  it("사용자의 지침과 봇의 결정을 방의 모든 봇이 본다. 새 세션은 모두, 이어 가는 세션은 바뀐 것만 받는다", async () => {
    const { room } = await makeRoom();
    const guide = await add(room.id, "guide", "한국어로만 답합니다.");
    expect(guide).toMatchObject({ number: 1, kind: "guide", by: { kind: "user" }, held: false, version: 1, history: [] });

    const host = await turn(room.id, "결제 실패를 봐 주세요.");
    expect(host.room).toEqual({ id: room.id, name: "결제 기능 검토", agendaId: expect.stringMatching(/^agd_/) });
    expect(host.text).toContain("이 방의 공통 지침 (사용자가 정했습니다. 꼭 지킵니다)\n- #1 한국어로만 답합니다.");
    const decided = await self(host, { action: "decide", text: "재시도는 세 번까지만 합니다." });
    expect(decided.body.done).toContain("결정사항 #2");
    expect((await self(host, { action: "show" })).body.rules).toMatchObject([{ number: 1 }, { number: 2, kind: "decision", agenda: 1, by: { kind: "bot", botId: A, name: "기획 봇" } }]);
    // 같은 결정을 다시 남겨도 둘이 되지 않는다.
    await self(host, { action: "decide", text: "재시도는 세 번까지만 합니다." });
    expect(await rules(room.id)).toHaveLength(2);
    await finish(host);

    // 다른 봇의 새 세션은 둘 다 받는다. 자기가 적은 결정은 되풀이해 알리지 않는다.
    const dev = await turn(room.id, "고쳐 주세요.", [B]);
    expect(dev.text).toContain("이 방의 결정사항\n- #2 재시도는 세 번까지만 합니다.");
    await finish(dev);
    const again = await turn(room.id, "고마워요.");
    expect(again.session!.resume).toBe(true);
    expect(again.text).not.toContain("공통 지침");
    expect(again.text).not.toContain("세 번까지만");
    await finish(again);

    // 사용자가 지침을 고치고 결정을 빼면 이어 가는 세션에도 그것만 알린다.
    const [one, two] = await rules(room.id);
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/rules/${one!.id}`, { text: "한국어로만 짧게 답합니다.", expectedVersion: 1 })).status).toBe(200);
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/rules/${two!.id}/delete`, { expectedVersion: 1 })).status).toBe(200);
    const third = await turn(room.id, "이어서 해 주세요.");
    expect(third.session!.resume).toBe(true);
    expect(third.text).toContain("그사이 바뀐 공통 지침\n- #1 한국어로만 짧게 답합니다.");
    expect(third.text).toContain("그사이 뺀 공통 지침·결정사항 (더는 따르지 않습니다)\n- #2 재시도는 세 번까지만 합니다.");
    expect((await rules(room.id))[0]).toMatchObject({ version: 2, history: [{ version: 1, text: "한국어로만 답합니다.", by: { kind: "user" } }] });
    expect((await detail(room.id)).messages.filter((item) => item.notice?.kind === "rule").map((item) => item.notice)).toMatchObject([
      { change: "added", rule: "guide", number: 1 }, { change: "added", rule: "decision", number: 2, by: { kind: "bot", botId: A } }, { change: "edited", number: 1 }, { change: "removed", number: 2 },
    ]);
  });

  it("봇은 공통 지침을 고치지 못하고, 결정은 적은 봇과 매니저만 읽은 버전으로 고친다. 다른 방의 글은 보이지 않는다", async () => {
    const { room } = await makeRoom(), other = (await makeRoom({ name: "디자인 검토" })).room;
    await add(room.id, "guide", "한국어로만 답합니다.");
    await add(room.id, "decision", "사용자가 정한 결정입니다.");
    await add(other.id, "decision", "색은 파랑입니다.");
    const dev = await turn(room.id, "고쳐 주세요.", [B]);
    expect(dev.text).not.toContain("색은 파랑");
    expect((await self(dev, { action: "rule-edit", rule: 1, text: "영어로 답합니다.", version: 1 })).body.error.code).toBe("FORBIDDEN");
    expect((await self(dev, { action: "rule-drop", rule: 2, version: 1 })).body.error.code).toBe("FORBIDDEN");
    expect((await self(dev, { action: "rule-drop", rule: 9, version: 1 })).body.error.code).toBe("NOT_FOUND");
    await self(dev, { action: "decide", text: "테스트를 함께 고칩니다." });
    expect((await self(dev, { action: "rule-edit", rule: 3, text: "테스트도 함께 고칩니다.", version: 1 })).body.done).toContain("버전 2");
    expect((await self(dev, { action: "rule-edit", rule: 3, text: "늦은 글", version: 1 })).body.error).toMatchObject({ code: "STALE_ROOM_RULE", details: { version: 2 } });
    await finish(dev);
    const host = await turn(room.id, "정리해 주세요.");
    expect((await self(host, { action: "rule-drop", rule: 3, version: 2 })).body.done).toContain("#3을 뺐습니다");
    expect((await rules(room.id)).map((item) => item.number)).toEqual([1, 2]);
    expect((await rules(other.id)).map((item) => item.text)).toEqual(["색은 파랑입니다."]);
    expect((await t.post(`/api/v1/chats/rooms/${other.id}/rules/${(await rules(room.id))[0]!.id}`, { text: "다른 방의 글" })).status).toBe(404);
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/rules`, { kind: "rule", text: "x" })).status).toBe(400);
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/rules`, { kind: "guide", text: " " })).status).toBe(400);
  });

  it("스페이스를 바꾸면 앞에서 적은 글은 봇에게 건네지 않고, 사용자가 넘긴 것만 남는다", async () => {
    const shop = await makeSpace("쇼핑몰"), app = await makeSpace("모바일 앱");
    const { room } = await makeRoom({ spaceId: shop.id });
    await add(room.id, "guide", "쇼핑몰 규칙을 따릅니다.");
    await add(room.id, "decision", "결제는 카드만 받습니다.");
    const before = await detail(room.id);
    const moved = await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: app.id, hostBotId: A, bots: [A, B], expectedVersion: before.room.version });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await rules(room.id)).map((item) => item.held)).toEqual([true, true]);
    const first = await turn(room.id, "앱에서 시작합니다.");
    expect(first.session!.resume).toBe(false);
    expect(first.text).not.toContain("쇼핑몰 규칙");
    expect(first.text).not.toContain("카드만");
    expect((await self(first, { action: "show" })).body.rules).toEqual([]);
    // 앞 스페이스의 글은 봇이 번호를 알아도 건드리지 못한다.
    expect((await self(first, { action: "rule-drop", rule: 2, version: 1 })).body.error.code).toBe("NOT_FOUND");
    await finish(first);

    const decision = (await rules(room.id))[1]!;
    expect((await t.post(`/api/v1/chats/rooms/${room.id}/rules/${decision.id}`, { carry: true, expectedVersion: decision.version })).body.rules.map((item: ChatRoomRule) => item.held)).toEqual([true, false]);
    const second = await turn(room.id, "이어서 합니다.");
    expect(second.text).toContain("그사이 바뀐 결정사항\n- #2 결제는 카드만 받습니다.");
    expect(second.text).not.toContain("쇼핑몰 규칙");
    await finish(second);
    // 앞 스페이스로 돌아가면 두 글을 그대로 쓴다.
    const now = await detail(room.id);
    await t.post(`/api/v1/chats/rooms/${room.id}`, { spaceId: shop.id, hostBotId: A, bots: [A, B], expectedVersion: now.room.version });
    expect((await rules(room.id)).map((item) => item.held)).toEqual([false, false]);
    expect((await turn(room.id, "돌아왔습니다.")).text).toContain("- #1 쇼핑몰 규칙을 따릅니다.");
  });
});
