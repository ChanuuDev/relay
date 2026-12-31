import type { ChatDetailResponse, ChatPreviewResponse, ChatSpace, ChatTargetsResponse, NativeBotEngine } from "@relay/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOT, FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const A = BOT, B = "bot_bbbbbbbbbbbb", C = "bot_cccccccccccc";
let serial = 0;
const requestId = () => `req-space-${String(serial += 1).padStart(4, "0")}`;

/** 스페이스·봇 배치·질문별 봇 선택. 같은 시험을 메모리 PGlite와 (주소가 있으면) 진짜 PostgreSQL에서 돌린다. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`스페이스 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  const bots = [{ id: A, name: "기획 봇" }, { id: B, name: "개발 봇", engine: "codex" as const }, { id: C, name: "검토 봇" }];
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); await pc.registerBots(bots); });
  afterEach(async () => { await t.close(); });

  const dir = (key = "aaaaaaaaaaaaaaaaaaaaaaaa") => `relay-device://${pc.deviceId}/${key}`;
  const detail = async (id: string): Promise<ChatDetailResponse> => (await t.get(`/api/v1/chats/${id}`)).body;
  const makeSpace = async (body: Record<string, unknown> = {}): Promise<ChatSpace> => {
    const response = await pc.post("/api/v1/chats/spaces", { name: "릴레이 2.0", workDir: dir(), workDirName: "relay", bots: [A, B], ...body });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.space;
  };
  const startIn = async (space: ChatSpace, botId: string, text: string, extra: Record<string, unknown> = {}): Promise<ChatDetailResponse> => {
    const response = await pc.post("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${botId}` }, text, spaceId: space.id, ...extra });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body;
  };
  /** 화면이 하듯 미리 보고 보낸다. */
  const turn = async (id: string, text: string, botId: string | null, engine: NativeBotEngine, handoff: Record<string, unknown> = { mode: "auto" }, extra: Record<string, unknown> = {}) => {
    const expectedRouteVersion = (await detail(id)).thread.routeVersion!;
    const body = { text, attachments: [], expectedRouteVersion, target: { engine, model: null, effort: null, ...(botId ? { botId } : {}) }, handoff, ...extra };
    const preview = await t.post(`/api/v1/chats/${id}/preview`, body);
    const request = { ...body, requestId: requestId(), handoff: { ...handoff, ...(preview.status === 200 ? { previewId: preview.body.previewId } : {}) } };
    const sent = await t.post(`/api/v1/chats/${id}/turns`, request);
    return { preview: preview.body as ChatPreviewResponse, previewStatus: preview.status, sent, request };
  };
  it("기기 통합: 폴더가 없는 스페이스의 봇 교체는 실행 PC도 바꾼다", async () => {
    const other = await new FakePc(t, "집").connect();
    await other.registerBots([bots[1]!]);
    await pc.registerBots([bots[0]!]);
    for (const via of [pc, other]) await via.get("/api/v1/agent/next?wait=0").set("X-Relay-Features", "chat").expect(204);
    const space = await makeSpace({ workDir: null, workDirName: null });
    const { thread } = await startIn(space, A, "기획");
    await pc.run("기획 완료");
    const next = await turn(thread.id, "개발", B, "codex");
    expect(next.sent.status, JSON.stringify(next.sent.body)).toBe(201);
    expect((await other.run("수정")).botId).toBe(B);
    expect((await detail(thread.id)).thread.deviceId).toBe(other.deviceId);
    await turn(thread.id, "확인", A, "claude");
    expect((await pc.run("확인")).botId).toBe(A);
  });

  const sessions = async () => ((await t.db.execute("SELECT engine, bot_id, work_scope, retired_at IS NULL AS current FROM chat_agent_sessions ORDER BY created_at")) as unknown as { rows: { engine: string; bot_id: string | null; work_scope: string; current: boolean }[] }).rows;

  it("스페이스를 만들고 봇을 배치하면 목록과 새 채팅의 봇 선택지에 보인다", async () => {
    const space = await makeSpace({ id: "spc_first" });
    expect(space).toMatchObject({ id: "spc_first", name: "릴레이 2.0", deviceId: pc.deviceId, workDir: dir(), workDirName: "relay", version: 1, chats: 0 });
    expect(space.bots.map((bot) => [bot.botId, bot.name, bot.engine])).toEqual([[A, "기획 봇", "claude"], [B, "개발 봇", "codex"]]);
    // 같은 ID로 다시 만들면 만들어 둔 것을 돌려준다.
    const again = await pc.post("/api/v1/chats/spaces", { id: "spc_first", name: "다른 이름", workDir: null, bots: [] });
    expect(again.body.space).toMatchObject({ name: "릴레이 2.0", version: 1 });

    const list = await pc.get(`/api/v1/chats/spaces?device=${pc.deviceId}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((item: ChatSpace) => item.id)).toEqual(["spc_first"]);
    const same = await pc.get("/api/v1/chats/spaces").set("If-None-Match", list.headers.etag as string);
    expect(same.status).toBe(304);

    const targets: ChatTargetsResponse = (await pc.get(`/api/v1/chats/spaces/${space.id}/targets`)).body;
    expect(targets.space).toMatchObject({ id: space.id, workDir: dir(), workDirName: "relay" });
    expect(targets.bots!.map((bot) => [bot.botId, bot.defaults.engine, bot.available, bot.last])).toEqual([[A, "claude", true, null], [B, "codex", true, null]]);
    expect(targets.bots![0]!.choices.map((item) => item.engine)).toEqual(["claude", "codex", "grok", "antigravity"]);

    // 이름·작업 디렉토리·배치를 바꾸면 버전이 오른다. 낡은 버전으로는 바꿀 수 없다.
    const renamed = await pc.post(`/api/v1/chats/spaces/${space.id}`, { name: "릴레이", bots: [B, C, A], expectedVersion: 1 });
    expect(renamed.body.space).toMatchObject({ name: "릴레이", version: 2 });
    expect(renamed.body.space.bots.map((bot: { botId: string }) => bot.botId)).toEqual([B, C, A]);
    const stale = await pc.post(`/api/v1/chats/spaces/${space.id}`, { workDir: null, expectedVersion: 1 });
    expect([stale.status, stale.body.error.code]).toEqual([409, "STALE_SPACE"]);
    const cleared = await pc.post(`/api/v1/chats/spaces/${space.id}`, { workDir: null });
    expect(cleared.body.space).toMatchObject({ workDir: null, workDirName: null, version: 3 });
  });

  it("이미지는 목록에 버전만 싣고 따로 읽는다. 이름만 고치면 그대로이고, null을 주면 지운다", async () => {
    const webp = (tail: string) => Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), Buffer.from(tail)]).toString("base64");
    const space = await makeSpace(), path = `/api/v1/chats/spaces/${space.id}`;
    expect(space).not.toHaveProperty("image");
    expect((await pc.get(`${path}/image`)).status).toBe(404);
    const first = (await pc.post(path, { image: webp("하나") })).body.space as ChatSpace;
    expect(first).toMatchObject({ version: space.version + 1, image: expect.stringMatching(/^[a-f0-9]{24}$/) });
    expect((await pc.get(`${path}/image`)).body).toEqual({ schemaVersion: 1, version: first.image, data: webp("하나") });
    expect((await pc.post(path, { name: "새 이름" })).body.space.image).toBe(first.image);
    expect((await pc.post(path, { image: webp("둘") })).body.space.image).not.toBe(first.image);
    for (const image of [Buffer.from("<svg/>").toString("base64"), "그림", webp("x".repeat(300_000))]) expect((await pc.post(path, { image })).status).toBe(400);
    expect((await pc.post(path, { image: null })).body.space).not.toHaveProperty("image");
    expect((await makeSpace({ image: webp("셋") })).image).toBeTruthy();
  });

  it("공용 저장소는 폴더 경로를 받지 않고, 없는 봇과 다른 PC의 참조도 받지 않는다", async () => {
    const plain = await pc.post("/api/v1/chats/spaces", { name: "경로", workDir: "C:\\work\\relay", workDirName: "relay", bots: [] });
    expect([plain.status, plain.body.error.code]).toEqual([400, "INVALID_ARGUMENT"]);
    const other = await pc.post("/api/v1/chats/spaces", { name: "남의 PC", workDir: "relay-device://dev_other/aaaaaaaaaaaaaaaaaaaaaaaa", bots: [] });
    expect(other.status).toBe(400);
    const ghost = await pc.post("/api/v1/chats/spaces", { name: "없는 봇", workDir: null, bots: ["bot_ffffffffffff"] });
    expect(ghost.status).toBe(404);
    const noDevice = await t.post("/api/v1/chats/spaces", { name: "PC 없음", workDir: null, bots: [] });
    expect(noDevice.status).toBe(400);
  });

  it("스페이스의 채팅은 고른 봇이 스페이스의 작업 디렉토리에서 받고, 같은 봇이면 세션을 잇는다", async () => {
    const space = await makeSpace();
    const started = await startIn(space, A, "요구사항을 정리해 주세요.");
    const id = started.thread.id;
    expect(started.thread).toMatchObject({ spaceId: space.id, targetId: `native:${A}`, targetName: "기획 봇", deviceId: pc.deviceId, pendingTurn: { botId: A, botName: "기획 봇" } });
    const first = await pc.run("정리했습니다.");
    expect(first).toMatchObject({ botId: A, targetName: "기획 봇", engine: "claude", session: { resume: false }, space: { id: space.id, name: "릴레이 2.0", workDir: dir() } });

    const next = await turn(id, "표로 바꿔 주세요.", A, "claude");
    expect(next.sent.status, JSON.stringify(next.sent.body)).toBe(201);
    expect(next.preview).toMatchObject({ fresh: false, requiresConsent: false });
    const second = await pc.run("표로 바꿨습니다.");
    expect(second.session).toEqual({ key: first.session!.key, resume: true });
    expect(second.space!.workDir).toBe(dir());
    const done = await detail(id);
    expect(done.messages.filter((item) => item.role === "assistant").map((item) => [item.botId, item.botName, item.switchedBot ?? null])).toEqual([[A, "기획 봇", null], [A, "기획 봇", null]]);
    expect((await pc.get(`/api/v1/chats/spaces?device=${pc.deviceId}`)).body.items[0].chats).toBe(1);
  });

  it("봇을 바꾸면 넘길 내용을 확인받고 새 세션으로 시작한다: A→B→A는 세션 3개다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "빨간 단추는 쓰지 마세요. 로그인 화면을 설계해요.")).thread.id;
    const first = await pc.run("설계했습니다.");

    // 확인 없이 다른 봇에게 보내면 받지 않는다.
    const blind = await t.post(`/api/v1/chats/${id}/turns`, { text: "구현해 주세요.", attachments: [], expectedRouteVersion: (await detail(id)).thread.routeVersion, target: { engine: "codex", model: null, effort: null, botId: B }, handoff: { mode: "recent" }, requestId: requestId() });
    expect([blind.status, blind.body.error.code]).toEqual([409, "REVIEW_REQUIRED"]);

    const toB = await turn(id, "구현해 주세요.", B, "codex", { mode: "recent" });
    expect(toB.preview).toMatchObject({ fresh: true, requiresConsent: true });
    expect(toB.preview.excerpt).toContain("빨간 단추는 쓰지 마세요");
    expect(toB.sent.status, JSON.stringify(toB.sent.body)).toBe(201);
    // 새 봇이 받아들이기 전에는 채팅의 봇이 그대로다.
    expect((await detail(id)).thread).toMatchObject({ targetId: `native:${A}`, pendingTurn: { botId: B, botName: "개발 봇" } });
    const second = await pc.run("구현했습니다.");
    expect(second).toMatchObject({ botId: B, targetId: `native:${B}`, targetName: "개발 봇", engine: "codex", session: { resume: false }, first: true, consented: true, memory: true, context: toB.preview.excerpt });
    expect(second.session!.key).not.toBe(first.session!.key);
    const moved = await detail(id);
    expect(moved.thread).toMatchObject({ targetId: `native:${B}`, targetName: "개발 봇", activeEngine: "codex" });
    expect(moved.messages.at(-1)).toMatchObject({ botId: B, botName: "개발 봇", switchedBot: "기획 봇", switchedFrom: "claude", engine: "codex" });

    // 같은 봇에게 이어 보내면 그 봇의 세션을 잇는다.
    const more = await turn(id, "테스트도 붙여 주세요.", B, "codex");
    expect(more.sent.status, JSON.stringify(more.sent.body)).toBe(201);
    expect((await pc.run("붙였습니다.")).session).toEqual({ key: second.session!.key, resume: true });

    // 처음 봇으로 돌아가도 앞의 세션을 되살리지 않는다.
    const back = await turn(id, "설계와 맞는지 봐 주세요.", A, "claude", { mode: "recent" });
    expect(back.preview.requiresConsent).toBe(true);
    expect(back.sent.status, JSON.stringify(back.sent.body)).toBe(201);
    const fourth = await pc.run("맞습니다.");
    expect(fourth).toMatchObject({ botId: A, session: { resume: false } });
    expect(fourth.session!.key).not.toBe(first.session!.key);
    expect((await sessions()).map((row) => [row.bot_id, row.engine, row.current])).toEqual([[A, "claude", false], [B, "codex", false], [A, "claude", true]]);

    // 봇마다 이 채팅에서 마지막으로 받아들인 설정을 돌려준다.
    const targets: ChatTargetsResponse = (await t.get(`/api/v1/chats/${id}/targets`)).body;
    expect(targets.activeBotId).toBe(A);
    expect(targets.bots!.map((bot) => [bot.botId, bot.last?.engine ?? null])).toEqual([[A, "claude"], [B, "codex"]]);
  });

  it("같은 봇이라도 에이전트를 바꾸면 봇별 설정으로 기억하고, 요청 번호는 봇까지 같아야 같은 요청이다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "시작")).thread.id;
    await pc.run("네.");
    const viaCodex = await turn(id, "코덱스로 봐 주세요.", A, "codex");
    expect(viaCodex.preview.requiresConsent).toBe(true);
    expect(viaCodex.sent.status, JSON.stringify(viaCodex.sent.body)).toBe(201);
    // 같은 요청 번호에 봇만 바꿔 보내면 다른 요청이다.
    const reused = await t.post(`/api/v1/chats/${id}/turns`, { ...viaCodex.request, target: { ...viaCodex.request.target, botId: B } });
    expect([reused.status, reused.body.error.code]).toEqual([409, "REQUEST_ID_REUSED"]);
    const replay = await t.post(`/api/v1/chats/${id}/turns`, viaCodex.request);
    expect(replay.body).toMatchObject({ replayed: true });
    expect(await pc.run("봤습니다.")).toMatchObject({ botId: A, engine: "codex" });
    const targets: ChatTargetsResponse = (await t.get(`/api/v1/chats/${id}/targets`)).body;
    expect(targets.bots!.find((bot) => bot.botId === A)!.last).toEqual({ engine: "codex", model: null, effort: null });
  });

  it("봇을 정하지 않은 옛 화면의 새 말은 받지 않지만, 답하는 중에 더한 말과 멈추기는 그 봇에게 간다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "시작")).thread.id;
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.accepted(plan));
    // 답하는 중: 봇 없이 보낸 말은 도는 차례에 더하는 말이다(PC가 답하지 않으니 여기서는 전하지 못한 것으로 끝난다).
    const queued = await t.post(`/api/v1/chats/${id}/messages`, { text: "끝나면 요약도 해 주세요.", intent: "queue", turnId: plan.turnId, runId: plan.runId, requestId: requestId() });
    expect(queued.status, JSON.stringify(queued.body)).toBe(201);
    await pc.event(plan, 2, pc.settled(plan, "끝냈습니다."));
    // 기다리던 말은 같은 봇에게 이어서 간다.
    const followed = await pc.run("요약했습니다.");
    expect(followed).toMatchObject({ botId: A, text: "끝나면 요약도 해 주세요.", session: { resume: true } });

    const old = await t.post(`/api/v1/chats/${id}/messages`, { text: "봇 없이 보냅니다." });
    expect([old.status, old.body.error.code]).toEqual([409, "BOT_REQUIRED"]);
    const noBot = await turn(id, "봇 없이 보냅니다.", null, "claude");
    expect([noBot.previewStatus, noBot.sent.status, noBot.sent.body.error.code]).toEqual([409, 409, "BOT_REQUIRED"]);
  });

  it("배치에서 뺀 봇에게는 새로 보낼 수 없고, 다른 봇을 고르거나 다시 배치하면 보낼 수 있다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "시작")).thread.id;
    await pc.run("네.");
    await pc.post(`/api/v1/chats/spaces/${space.id}`, { bots: [B] });
    const gone = await turn(id, "이어서 해 주세요.", A, "claude");
    expect([gone.sent.status, gone.sent.body.error.code]).toEqual([422, "TARGET_UNSUPPORTED"]);
    const unplaced = await turn(id, "검토해 주세요.", C, "claude", { mode: "recent" });
    expect(unplaced.sent.status).toBe(422);
    const other = await turn(id, "이어서 해 주세요.", B, "codex", { mode: "recent" });
    expect(other.sent.status, JSON.stringify(other.sent.body)).toBe(201);
    expect(await pc.run("이어 갑니다.")).toMatchObject({ botId: B });

    // 지워진 봇은 배치에 남아 있어도 보낼 수 없는 까닭과 함께 보인다.
    await pc.post(`/api/v1/chats/spaces/${space.id}`, { bots: [A, B] });
    await pc.registerBots(bots.filter((bot) => bot.id !== A));
    const targets: ChatTargetsResponse = (await t.get(`/api/v1/chats/${id}/targets`)).body;
    expect(targets.bots!.map((bot) => [bot.botId, bot.available])).toEqual([[A, false], [B, true]]);
    expect(targets.bots![0]!.reason).toContain("지워진 봇");
    const list = (await pc.get("/api/v1/chats/spaces")).body.items[0] as ChatSpace;
    expect(list.bots.map((bot) => [bot.botId, bot.missing ?? false])).toEqual([[A, true], [B, false]]);
  });

  it("새 봇이 받아들이기 전에 실패하면 채팅은 앞의 봇 그대로이고, 다시 보낼 때 다시 확인받는다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "시작")).thread.id;
    await pc.run("네.");
    const toB = await turn(id, "구현해 주세요.", B, "codex", { mode: "recent" });
    expect(toB.sent.status).toBe(201);
    const plan = await pc.plan();
    expect(await pc.go(plan)).toBe(true);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "failed", accepted: false, error: "작업 디렉토리를 찾을 수 없습니다.", session: null }));
    const failed = await detail(id);
    expect(failed.thread).toMatchObject({ state: "failed", targetId: `native:${A}`, targetName: "기획 봇", activeEngine: "claude" });
    expect(failed.messages.at(-1)).toMatchObject({ state: "failed", botId: B, botName: "개발 봇" });
    expect(failed.messages.at(-1)!.switchedBot).toBeUndefined();
    // 옛 방식의 다시 보내기는 다른 봇에게 가던 말을 그대로 보내지 않는다.
    const retry = await t.post(`/api/v1/chats/${id}/retry`);
    expect([retry.status, retry.body.error.code]).toEqual([409, "REVIEW_REQUIRED"]);
    const again = await turn(id, "", B, "codex", { mode: "recent" }, { retryOf: toB.sent.body.turnId });
    expect(again.sent.status, JSON.stringify(again.sent.body)).toBe(201);
    expect(await pc.run("구현했습니다.")).toMatchObject({ botId: B, text: "구현해 주세요." });
    expect((await detail(id)).thread).toMatchObject({ targetId: `native:${B}`, state: "idle" });
  });

  it("작업 디렉토리를 바꾸면 접수해 둔 차례는 앞의 폴더에서 돌고, 다음 질문은 새 폴더에서 새 세션으로 시작한다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "시작")).thread.id;
    const first = await pc.run("네.");
    const queued = await turn(id, "이어서", A, "claude");
    expect(queued.sent.status).toBe(201);
    const changed = await pc.post(`/api/v1/chats/spaces/${space.id}`, { workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb"), workDirName: "other" });
    expect(changed.body.space).toMatchObject({ workDirName: "other", version: 2 });
    const second = await pc.run("이어 갑니다.");
    expect(second).toMatchObject({ session: { key: first.session!.key, resume: true }, space: { workDir: dir() } });

    // 같은 봇이므로 넘길 내용을 다시 확인받지는 않는다. 세션만 새로 연다.
    const next = await turn(id, "새 폴더에서", A, "claude");
    expect(next.preview).toMatchObject({ fresh: true, requiresConsent: false });
    expect(next.sent.status, JSON.stringify(next.sent.body)).toBe(201);
    const third = await pc.run("새 폴더입니다.");
    expect(third).toMatchObject({ session: { resume: false }, space: { workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb") } });
    expect(third.context).toContain("시작");

    // 작업 디렉토리를 풀면 봇의 기본 위치에서 돈다(역시 새 세션이다).
    await pc.post(`/api/v1/chats/spaces/${space.id}`, { workDir: null });
    const cleared = await turn(id, "기본 위치에서", A, "claude");
    expect(cleared.sent.status).toBe(201);
    expect(await pc.run("기본 위치입니다.")).toMatchObject({ session: { resume: false }, space: { id: space.id, workDir: null } });
    expect(new Set((await sessions()).map((row) => row.work_scope)).size).toBe(3);
  });

  it("미분류 채팅은 봇을 바꿀 수 없고, 스페이스로 옮기면 그 봇이 배치되며 다음 질문부터 새 세션이다. 스페이스를 지우면 채팅은 미분류로 돌아온다", async () => {
    const started = await pc.start("미분류에서 시작");
    const id = started.thread.id;
    expect(started.thread.spaceId).toBeUndefined();
    const first = await pc.run("네.");
    const swap = await turn(id, "다른 봇에게", B, "codex", { mode: "recent" });
    expect([swap.sent.status, swap.sent.body.error.code]).toEqual([422, "TARGET_UNSUPPORTED"]);
    // 봇을 적지 않던 옛 방식대로 이어 보내면 같은 세션을 잇는다.
    expect((await t.post(`/api/v1/chats/${id}/messages`, { text: "이어서" })).status).toBe(201);
    expect((await pc.run("네.")).session).toEqual({ key: first.session!.key, resume: true });

    const space = await makeSpace({ bots: [B] });
    const moved = await t.post(`/api/v1/chats/${id}/space`, { spaceId: space.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.thread).toMatchObject({ spaceId: space.id, targetId: `native:${A}` });
    const listed = (await pc.get("/api/v1/chats/spaces")).body.items[0] as ChatSpace;
    expect(listed).toMatchObject({ chats: 1, version: 2 });
    expect(listed.bots.map((bot) => bot.botId)).toEqual([B, A]);
    const inSpace = await turn(id, "스페이스에서 이어서", A, "claude");
    expect(inSpace.preview).toMatchObject({ fresh: true, requiresConsent: false });
    expect(inSpace.sent.status, JSON.stringify(inSpace.sent.body)).toBe(201);
    expect(await pc.run("네.")).toMatchObject({ session: { resume: false }, space: { id: space.id, workDir: dir() } });

    // 답하는 중에는 옮기지 않는다.
    expect((await turn(id, "하나 더", A, "claude")).sent.status).toBe(201);
    const busy = await t.post(`/api/v1/chats/${id}/space`, { spaceId: null });
    expect([busy.status, busy.body.error.code]).toEqual([409, "TURN_BUSY"]);
    await pc.run("네.");

    const removed = await pc.post(`/api/v1/chats/spaces/${space.id}/delete`, {});
    expect(removed.body).toMatchObject({ deleted: true, moved: 1 });
    expect((await detail(id)).thread.spaceId).toBeUndefined();
    expect((await pc.get("/api/v1/chats/spaces")).body.items).toEqual([]);
    // 미분류로 돌아온 채팅은 다시 옛 방식으로 보낼 수 있다(작업 자리가 달라졌으니 새 세션이다).
    expect((await t.post(`/api/v1/chats/${id}/messages`, { text: "미분류에서 이어서" })).status).toBe(201);
    expect(await pc.run("네.")).toMatchObject({ session: { resume: false }, space: null });
  });

  // 아래는 설계의 「출시 전 검증」 표에서 위 시험이 다루지 않은 행이다.
  it("다른 봇에게 「전달 안 함」으로 넘기면 앞의 대화를 넘기지 않고 새 세션으로 시작한다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "비밀 문구는 파란 고래입니다.")).thread.id;
    const first = await pc.run("기억했습니다.");
    const toB = await turn(id, "새로 시작해 주세요.", B, "codex", { mode: "none" });
    expect(toB.sent.status, JSON.stringify(toB.sent.body)).toBe(201);
    expect(toB.preview.excerpt ?? "").not.toContain("파란 고래");
    const second = await pc.run("시작합니다.");
    expect(second).toMatchObject({ botId: B, engine: "codex", session: { resume: false } });
    expect(second.session!.key).not.toBe(first.session!.key);
    expect(second.context ?? "").not.toContain("파란 고래");
    expect((await sessions()).map((row) => [row.bot_id, row.current])).toEqual([[A, false], [B, true]]);
  });

  it("두 화면이 같은 때에 서로 다른 봇에게 보내면 먼저 온 한 건만 받는다", async () => {
    const space = await makeSpace({ bots: [A, B, C] });
    const id = (await startIn(space, A, "시작")).thread.id;
    await pc.run("네.");
    // 두 화면이 같은 대화 버전을 보고 각자 미리 본다.
    const expectedRouteVersion = (await detail(id)).thread.routeVersion!;
    const draft = (text: string, botId: string, engine: NativeBotEngine) => ({ text, attachments: [], expectedRouteVersion, target: { engine, model: null, effort: null, botId }, handoff: { mode: "recent" } });
    const one = draft("구현해 주세요.", B, "codex"), two = draft("검토해 주세요.", C, "claude");
    const seenOne = await t.post(`/api/v1/chats/${id}/preview`, one), seenTwo = await t.post(`/api/v1/chats/${id}/preview`, two);
    expect([seenOne.status, seenTwo.status]).toEqual([200, 200]);
    const sentOne = await t.post(`/api/v1/chats/${id}/turns`, { ...one, requestId: requestId(), handoff: { mode: "recent", previewId: seenOne.body.previewId } });
    const sentTwo = await t.post(`/api/v1/chats/${id}/turns`, { ...two, requestId: requestId(), handoff: { mode: "recent", previewId: seenTwo.body.previewId } });
    expect(sentOne.status, JSON.stringify(sentOne.body)).toBe(201);
    expect(sentTwo.status, JSON.stringify(sentTwo.body)).toBe(409);
    expect(await pc.run("구현했습니다.")).toMatchObject({ botId: B });
    const done = await detail(id);
    expect(done.messages.filter((item) => item.role === "user").map((item) => item.text)).toEqual(["시작", "구현해 주세요."]);
    expect(done.thread.pendingTurn ?? null).toBeNull();
  });

  it("미리 본 뒤 그 봇을 배치에서 빼면 앞의 확인으로는 보낼 수 없고, 지난 대화는 그대로 읽힌다", async () => {
    const space = await makeSpace();
    const id = (await startIn(space, A, "설계를 정리해 주세요.")).thread.id;
    await pc.run("정리했습니다.");
    const expectedRouteVersion = (await detail(id)).thread.routeVersion!;
    const body = { text: "구현해 주세요.", attachments: [], expectedRouteVersion, target: { engine: "codex", model: null, effort: null, botId: B }, handoff: { mode: "recent" } };
    const preview = await t.post(`/api/v1/chats/${id}/preview`, body);
    expect(preview.status).toBe(200);
    await pc.post(`/api/v1/chats/spaces/${space.id}`, { bots: [A] });
    const sent = await t.post(`/api/v1/chats/${id}/turns`, { ...body, requestId: requestId(), handoff: { mode: "recent", previewId: preview.body.previewId } });
    expect(sent.status, JSON.stringify(sent.body)).toBeGreaterThanOrEqual(400);
    const after = await detail(id);
    expect(after.thread).toMatchObject({ targetId: `native:${A}` });
    expect(after.thread.pendingTurn ?? null).toBeNull();
    expect(after.messages.map((item) => item.text)).toEqual(["설계를 정리해 주세요.", "정리했습니다."]);
  });

  it("같은 봇을 폴더가 다른 두 스페이스에 배치하면 저마다의 폴더와 세션에서 돈다", async () => {
    const web = await makeSpace({ name: "웹", workDir: dir("aaaaaaaaaaaaaaaaaaaaaaaa"), workDirName: "web", bots: [A] });
    const app = await makeSpace({ name: "앱", workDir: dir("bbbbbbbbbbbbbbbbbbbbbbbb"), workDirName: "app", bots: [A] });
    await startIn(web, A, "웹을 봐 주세요.");
    const first = await pc.run("웹입니다.");
    await startIn(app, A, "앱을 봐 주세요.");
    const second = await pc.run("앱입니다.");
    expect([first.space!.workDir, second.space!.workDir]).toEqual([dir("aaaaaaaaaaaaaaaaaaaaaaaa"), dir("bbbbbbbbbbbbbbbbbbbbbbbb")]);
    expect([first.botId, second.botId]).toEqual([A, A]);
    expect([first.session!.resume, second.session!.resume]).toEqual([false, false]);
    expect(second.session!.key).not.toBe(first.session!.key);
  });
});
