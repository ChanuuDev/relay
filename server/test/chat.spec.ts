import { executionNoteBatch, type ChatDetailResponse, type ChatPreviewResponse, type ExecutionPlan, type NativeBotEngine } from "@relay/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT, BOT, FakePc, binding, hex } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const target = (engine: NativeBotEngine) => ({ engine, model: null, effort: null });
let serial = 0;
const requestId = () => `req-test-${String(serial += 1).padStart(4, "0")}`;

/** 같은 시험을 메모리 PGlite와 (주소가 있으면) 진짜 PostgreSQL에서 돌린다. */
for (const [name, open] of [["PGlite", null], ["PostgreSQL", temporaryPostgres]] as const) describe.skipIf(open !== null && !TEST_PG_URL)(`채팅 저장소 (${name})`, () => {
  let t: TestApp, pc: FakePc;
  beforeEach(async () => { t = await testApp({}, open ? await open() : undefined); pc = await new FakePc(t).connect(); });
  afterEach(async () => { await t.close(); });

  const detail = async (id: string): Promise<ChatDetailResponse> => (await t.get(`/api/v1/chats/${id}`)).body;
  const send = (id: string, text: string, extra = {}) => t.post(`/api/v1/chats/${id}/messages`, { text, ...extra });
  /** 화면이 하듯 미리 보고 보낸다. */
  const turn = async (id: string, text: string, engine: NativeBotEngine, handoff: Record<string, unknown> = { mode: "auto" }, extra: Record<string, unknown> = {}) => {
    const expectedRouteVersion = (await detail(id)).thread.routeVersion!;
    const body = { text, attachments: [], expectedRouteVersion, target: target(engine), handoff, ...extra };
    const preview = await t.post(`/api/v1/chats/${id}/preview`, body);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const request = { ...body, requestId: requestId(), handoff: { ...handoff, previewId: preview.body.previewId } };
    const sent = await t.post(`/api/v1/chats/${id}/turns`, request);
    return { preview: preview.body as ChatPreviewResponse, sent, request };
  };

  it("한 줄 주제는 현재 실행 PC가 첫 자동 제목에만 쓸 수 있다", async () => {
    const { thread: { id, title } } = await pc.start("화면 글씨와 여백을 키워 주세요");
    const route = `/api/v1/chats/${id}/initial-title`;
    const first = await pc.plan();
    const body = { runId: first.runId, title: "화면 배율 조절" };
    expect((await pc.post(route, body)).body.changed).toBe(false);
    expect(await pc.go(first)).toBe(true);
    expect((await t.post(route, body)).body.changed).toBe(false);
    expect((await pc.post(route, { ...body, runId: "run_other" })).body.changed).toBe(false);
    expect((await pc.post(route, { ...body, title: "두\n줄" })).status).toBe(400);
    expect((await pc.post(route, body)).body.changed).toBe(true);
    expect((await detail(id)).thread.title).toBe(body.title);
    await pc.post(`/api/v1/chats/${id}/rename`, { title: "내 제목" });
    expect((await pc.post(route, body)).body.changed).toBe(false);
    expect((await detail(id)).thread.title).toBe("내 제목");
    await pc.event(first, 1, pc.settled(first, "완료"));
    await pc.post(`/api/v1/chats/${id}/rename`, { title });
    await send(id, "두 번째 요청");
    const next = await pc.plan();
    expect(await pc.go(next)).toBe(true);
    expect((await pc.post(route, { ...body, runId: next.runId })).body.changed).toBe(false);
    expect((await detail(id)).thread.title).toBe(title);
  });

  it("T01 Claude에서 시작해 Codex·Antigravity를 거쳐 Claude로 돌아온다: 방 1개, 요청 6개, 전환선 3개, 세션 4개", async () => {
    const started = await pc.start("빨간 단추는 절대 쓰지 마세요. 로그인 화면을 만들어요.");
    const id = started.thread.id;
    expect(started.thread).toMatchObject({ state: "working", origin: "manual", routingVersion: 1, routeVersion: 1, activeEngine: null, pendingTurn: { state: "queued", engine: "claude" } });
    const first = await pc.run("로그인 화면 초안을 만들었습니다.");
    expect(first).toMatchObject({ engine: "claude", first: true, context: "", session: { resume: false }, memory: true, consented: false });

    expect((await send(id, "단추는 초록으로 해 주세요.")).status).toBe(201);
    const second = await pc.run("초록으로 바꿨습니다.");
    expect(second.session).toEqual({ key: first.session!.key, resume: true });

    const codex = await turn(id, "테스트를 붙여 주세요.", "codex");
    expect(codex.preview).toMatchObject({ fresh: true, requiresConsent: true, notes: ["codex 권한이 달라집니다."] });
    expect(codex.preview.excerpt).toContain("빨간 단추는 절대 쓰지 마세요");
    expect(codex.sent.status, JSON.stringify(codex.sent.body)).toBe(201);
    const third = await pc.run("테스트 12개를 붙였습니다.");
    expect(third).toMatchObject({ engine: "codex", session: { resume: false }, first: true, consented: true, context: codex.preview.excerpt, text: "테스트를 붙여 주세요." });

    expect((await turn(id, "문구를 다듬어 주세요.", "antigravity")).sent.status).toBe(201);
    const fourth = await pc.run("문구를 다듬었습니다.");
    expect(fourth.context).toContain("테스트 12개를 붙였습니다.");

    const back = await turn(id, "단추는 다시 파랑으로 바꿔 주세요.", "claude");
    expect(back.preview.requiresConsent).toBe(true);
    const fifth = await pc.run("파랑으로 바꿨습니다.");
    expect(fifth.session!.resume).toBe(false);
    expect(fifth.context).toContain("빨간 단추는 절대 쓰지 마세요");
    expect(fifth.context).toContain("문구를 다듬었습니다.");
    expect(fifth.context).toContain("단추는 초록으로 해 주세요.");
    expect((await send(id, "고마워요.")).status).toBe(201);
    const sixth = await pc.run("끝났습니다.");
    expect(sixth.session).toEqual({ key: fifth.session!.key, resume: true });

    const last = await detail(id);
    expect(last.messages.filter((item) => item.role === "user")).toHaveLength(6);
    expect(last.messages.filter((item) => item.switchedFrom).map((item) => [item.switchedFrom, item.engine])).toEqual([["claude", "codex"], ["codex", "antigravity"], ["antigravity", "claude"]]);
    expect(last.thread).toMatchObject({ state: "idle", activeEngine: "claude", messageCount: 12, pendingTurn: null, agent: "Claude Code" });
    const sessions = await t.db.execute("SELECT engine, retired_at IS NULL AS current FROM chat_agent_sessions ORDER BY created_at") as unknown as { rows: { engine: string; current: boolean }[] };
    expect(sessions.rows.map((row) => row.engine)).toEqual(["claude", "codex", "antigravity", "claude"]);
    expect(sessions.rows.filter((row) => row.current)).toHaveLength(1);
  });

  it("처음 넘기는 에이전트에는 미리보기가 있어야 보낼 수 있고, 확인한 뒤 내용이 바뀌면 다시 확인해야 한다", async () => {
    const { thread: { id } } = await pc.start("안녕하세요");
    await pc.run("반갑습니다");
    const version = (await detail(id)).thread.routeVersion!;
    const body = { text: "이어서 해 줘", attachments: [], expectedRouteVersion: version, target: target("codex"), handoff: { mode: "auto" } };
    const bare = await t.post(`/api/v1/chats/${id}/turns`, { ...body, requestId: requestId() });
    expect([bare.status, bare.body.error.code]).toEqual([409, "REVIEW_REQUIRED"]);

    const preview = (await t.post(`/api/v1/chats/${id}/preview`, body)).body;
    const changed = await t.post(`/api/v1/chats/${id}/turns`, { ...body, text: "다른 말", requestId: requestId(), handoff: { mode: "auto", previewId: preview.previewId } });
    expect([changed.status, changed.body.error.code]).toEqual([410, "PREVIEW_EXPIRED"]);
    // 권한 규칙이 좁아지거나 넓어져도 앞서 본 확인은 쓸 수 없다.
    await pc.register([binding("claude"), binding("codex", { policyDigest: hex("other") })]);
    const policy = await t.post(`/api/v1/chats/${id}/turns`, { ...body, requestId: requestId(), handoff: { mode: "auto", previewId: preview.previewId } });
    expect(policy.body.error.code).toBe("PREVIEW_EXPIRED");
    // 아무것도 만들지 않았다.
    expect((await detail(id)).messages).toHaveLength(2);
    expect((await detail(id)).thread.routeVersion).toBe(version);
    const missing = await t.post(`/api/v1/chats/${id}/preview`, { ...body, target: target("grok") });
    expect([missing.status, missing.body.error.code]).toEqual([422, "TARGET_UNSUPPORTED"]);
  });

  it("한 번 동의한 에이전트로 다시 넘길 때는 계정과 권한이 그대로면 동의를 되묻지 않는다", async () => {
    const { thread: { id } } = await pc.start("하나");
    await pc.run("답 하나");
    await turn(id, "둘", "codex"); await pc.run("답 둘");
    await turn(id, "셋", "claude"); await pc.run("답 셋");
    expect((await turn(id, "넷", "codex")).preview.requiresConsent).toBe(false);
    await pc.run("답 넷");
    await turn(id, "다섯", "claude"); await pc.run("답 다섯");
    await pc.register([binding("claude"), binding("codex", { accountScope: hex("someone-else") })]);
    expect((await turn(id, "여섯", "codex")).preview.requiresConsent).toBe(true);
  });

  it("T07 같은 요청을 열 번 보내도 한 번만 접수하고, 같은 번호의 다른 내용과 오래된 버전은 거절한다", async () => {
    const { thread: { id } } = await pc.start("하나");
    await pc.run("답");
    const { sent, request } = await turn(id, "둘", "codex");
    expect(sent.body).toMatchObject({ replayed: false, requestId: request.requestId });
    const again = await Promise.all(Array.from({ length: 10 }, () => t.post(`/api/v1/chats/${id}/turns`, request)));
    for (const response of again) expect(response.body).toMatchObject({ replayed: true, turnId: sent.body.turnId, replyId: sent.body.replyId });
    expect((await t.post(`/api/v1/chats/${id}/turns`, { ...request, text: "바꾼 말" })).body.error.code).toBe("REQUEST_ID_REUSED");
    expect((await t.post(`/api/v1/chats/${id}/turns`, { ...request, requestId: requestId() })).body.error.code).toBe("TURN_BUSY");
    await pc.run("답 둘");
    const late = await t.post(`/api/v1/chats/${id}/turns`, { ...request, requestId: requestId() });
    expect([late.status, late.body.error.code, late.body.error.details.routeVersion]).toEqual([409, "STALE_ROUTE", (await detail(id)).thread.routeVersion]);
    expect((await detail(id)).messages).toHaveLength(4);
  });

  it("T07 두 화면이 동시에 보내면 하나만 접수한다", async () => {
    const { thread: { id } } = await pc.start("하나");
    await pc.run("답");
    const expectedRouteVersion = (await detail(id)).thread.routeVersion!;
    const body = (text: string) => ({ text, attachments: [], expectedRouteVersion, target: target("claude"), handoff: { mode: "auto" }, requestId: requestId() });
    const results = await Promise.all(["가", "나", "다", "라"].map((text) => t.post(`/api/v1/chats/${id}/turns`, body(text))));
    expect(results.filter((item) => item.status === 201)).toHaveLength(1);
    for (const item of results.filter((entry) => entry.status !== 201)) expect(["TURN_BUSY", "STALE_ROUTE"]).toContain(item.body.error.code);
    expect((await detail(id)).messages).toHaveLength(4);
  });

  it("실행권: 시작하지 않은 차례는 시간이 지나면 다시 건네고, 시작한 차례는 다시 건네지 않으며, 앞 세대의 결과는 받지 않는다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const [a, b] = await Promise.all([pc.claim(), pc.claim()]);
    expect([a, b].filter((item) => item.plan)).toHaveLength(1);
    const old = (a.plan ?? b.plan)!;
    expect((await pc.claim()).plan).toBeNull();
    await t.db.execute("UPDATE chat_dispatch SET lease_until = now() - interval '1 second'");
    const fresh = await pc.plan();
    expect(fresh).toMatchObject({ runId: old.runId, generation: old.generation + 1 });
    expect(await pc.go(old)).toBe(false);
    expect((await pc.report(old, 1, pc.settled(old, "늦은 답"))).body.error.code).toBe("STALE_RUN");
    expect(await pc.go(fresh)).toBe(true);
    expect(await pc.go(fresh)).toBe(true);
    await t.db.execute("UPDATE chat_dispatch SET heartbeat_at = now() - interval '1 hour'");
    expect((await pc.claim()).plan).toBeNull();
    const other = await new FakePc(t, "other").connect([]);
    expect((await other.post("/api/v1/execution/events", { ...pc.ref(fresh), seq: 1, event: pc.accepted(fresh) })).body.error.code).toBe("STALE_RUN");
    expect((await other.claim()).plan).toBeNull();
    expect((await detail(id)).messages[1]).toMatchObject({ state: "working", text: "" });
  });

  it("장시간 실행의 밀린 중간 글을 나눠 받아 재전송과 완료 뒤에도 한 번씩 보존한다", async () => {
    const { thread: { id } } = await pc.start("검토");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    const earlierNotes = Array.from({ length: 520 }, (_, index) => ({ kind: "note" as const, index: index * 2, text: index + "가".repeat(1996) }));
    const activity = { tools: 1670, notes: [], errors: [], earlierNotes, stepOffset: 1600, steps: [{ kind: "note" as const, text: "마지막 확인" }] };
    const final = pc.settled(plan, "완료", { activity });
    let confirmed = 0, seq = 2;
    while (confirmed < earlierNotes.length) {
      const { event, more } = executionNoteBatch(final, confirmed);
      if (event.kind === "accepted") throw new Error("잘못된 보고");
      expect(event.noteBase).toBe(confirmed);
      expect(event.activity?.earlierNotes?.[0]?.index).toBe(confirmed * 2);
      expect(JSON.stringify(event.activity).length).toBeLessThan(1_000_000);
      const receipt = await pc.event(plan, seq, event);
      expect(receipt.done).toBe(!more);
      expect(receipt.noteCount).toBeGreaterThan(confirmed);
      expect(await pc.event(plan, seq, event)).toMatchObject({ applied: false, noteCount: receipt.noteCount });
      confirmed = receipt.noteCount!;
      seq++;
    }
    expect(seq).toBeGreaterThan(3);
    const answer = (await detail(id)).messages.at(-1)!;
    expect(answer.state).toBe("done");
    expect(answer.activity?.earlierNotes).toEqual(earlierNotes);
    expect(answer.activity?.steps).toEqual(activity.steps);
  });

  it("이벤트는 순번대로 한 번만 반영한다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    expect(await pc.event(plan, 1, pc.accepted(plan))).toMatchObject({ applied: true, lastSeq: 1 });
    expect(await pc.event(plan, 1, pc.accepted(plan))).toMatchObject({ applied: false, lastSeq: 1 });
    const gap = await pc.report(plan, 3, pc.settled(plan, "답"));
    expect([gap.status, gap.body.error.code, gap.body.error.details.lastSeq]).toEqual([409, "EVENT_ORDER", 1]);
    const differs = await pc.report(plan, 1, pc.settled(plan, "답"));
    expect(differs.body.error.details.lastSeq).toBe(1);
    await pc.event(plan, 2, { kind: "progress", model: null, activity: { tools: 2, notes: ["보는 중"], errors: [], open: true } });
    expect((await detail(id)).messages[1]!.activity).toMatchObject({ tools: 2, open: true });
    expect(await pc.event(plan, 3, pc.settled(plan, "답"))).toMatchObject({ done: true });
    expect(await pc.event(plan, 3, pc.settled(plan, "답"))).toMatchObject({ applied: false, done: true });
    const rows = await t.db.execute("SELECT count(*)::int AS n FROM chat_agent_sessions") as unknown as { rows: { n: number }[] };
    expect(rows.rows[0]!.n).toBe(1);
  });

  it("T16 처리 근거 전에 실패하면 앞의 에이전트 그대로이고, 근거가 있은 뒤의 실패는 새 에이전트와 부분 결과를 남긴다", async () => {
    const { thread: { id } } = await pc.start("하나");
    await pc.run("답");
    await turn(id, "둘", "codex");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "failed", accepted: false, session: null, error: "로그인이 풀렸습니다." }));
    let now = await detail(id);
    expect(now.thread).toMatchObject({ state: "failed", activeEngine: "claude", error: "로그인이 풀렸습니다." });
    expect(now.messages.at(-1)).toMatchObject({ state: "failed", engine: "codex", switchedFrom: null });
    // 받지 못한 말은 다음 인계에 넣지 않는다.
    const next = await turn(id, "셋", "grok");
    expect(next.preview.excerpt).not.toContain("둘");
    expect(next.preview.excludedReasons).toContainEqual({ reason: "보내지 못한 말", count: 1 });
    const grok = await pc.plan();
    await pc.go(grok);
    await pc.event(grok, 1, pc.accepted(grok));
    await pc.event(grok, 2, pc.settled(grok, "여기까지 했습니다", { state: "failed", error: "한도를 넘었습니다." }));
    now = await detail(id);
    expect(now.thread.activeEngine).toBe("grok");
    expect(now.messages.at(-1)).toMatchObject({ state: "failed", text: "여기까지 했습니다", switchedFrom: "claude", error: "한도를 넘었습니다." });
    expect((await pc.claim()).plan).toBeNull();
  });

  it("다시 보내기는 원래 말을 가리키는 새 차례다. 다른 에이전트로 넘기던 말은 다시 확인한다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "failed", accepted: false, session: null, error: "끊김" }));
    expect((await t.post(`/api/v1/chats/${id}/retry`)).status).toBe(200);
    expect((await pc.run("답")).text).toBe("하나");
    let now = await detail(id);
    expect(now.messages.map((item) => [item.role, item.state])).toEqual([["user", "done"], ["assistant", "failed"], ["assistant", "done"]]);
    await turn(id, "둘", "codex");
    const codex = await pc.plan();
    await pc.go(codex);
    await pc.event(codex, 1, pc.settled(codex, "", { state: "failed", accepted: false, session: null, error: "끊김" }));
    expect((await t.post(`/api/v1/chats/${id}/retry`)).body.error.code).toBe("REVIEW_REQUIRED");
    const again = await turn(id, "둘", "codex", { mode: "auto" }, { retryOf: codex.turnId });
    expect(again.sent.status, JSON.stringify(again.sent.body)).toBe(201);
    const retried = await pc.run("답 둘");
    expect(retried).toMatchObject({ text: "둘", engine: "codex" });
    expect(retried.context).not.toContain("│ 둘");
    now = await detail(id);
    expect(now.messages.filter((item) => item.role === "user").map((item) => item.text)).toEqual(["하나", "둘"]);
    const other = await t.post(`/api/v1/chats/${id}/preview`, { text: "둘을 고침", attachments: [], expectedRouteVersion: now.thread.routeVersion, target: target("codex"), handoff: { mode: "auto" }, retryOf: codex.turnId });
    expect(other.status).toBe(400);
  });

  it("T06 이전 대화 없이 넘기면 그 앞의 말과 고정 조건은 다시는 넘어가지 않고 봇의 기억도 쓰지 않는다", async () => {
    const { thread: { id }, messages } = await pc.start("비밀 계획: 파란 문");
    await pc.run("알겠습니다");
    const version = (await detail(id)).thread.routeVersion!;
    expect((await t.post(`/api/v1/chats/${id}/pin`, { messageId: messages[0]!.id, pinned: true, expectedRouteVersion: version })).body.thread.routeVersion).toBe(version + 1);
    const none = await turn(id, "새 일을 해 줘", "codex", { mode: "none" });
    expect(none.preview).toMatchObject({ excerpt: "", charCount: 0, requiresConsent: true });
    const plan = await pc.run("새 일을 했습니다");
    expect(plan).toMatchObject({ context: "", memory: false });
    const back = await turn(id, "돌아가자", "claude");
    expect(back.preview.excerpt).not.toContain("파란 문");
    expect(back.preview.excerpt).toContain("새 일을 했습니다");
    const claude = await pc.run("네");
    expect(claude).toMatchObject({ memory: false, session: { resume: false } });
    expect(claude.context).not.toContain("파란 문");
    // 같은 에이전트로 이어 갈 때의 복구용 발췌에도 없다.
    await send(id, "계속");
    const follow = await pc.run("네");
    expect(follow.session!.resume).toBe(true);
    expect(follow.context).not.toContain("파란 문");
    // 사용자가 그 앞의 말을 직접 고르면 그때부터 넘길 수 있다.
    const wide = await turn(id, "처음부터 다시", "codex", { mode: "from", fromMessageId: messages[0]!.id });
    expect(wide.preview.requiresConsent).toBe(true);
    expect(wide.preview.excerpt).toContain("파란 문");
  });

  it("범위를 정해 보낸 말이 받아들여지기 전에 실패하면, 다시 보낼 때 범위가 저절로 넓어지지 않고 다시 확인받는다", async () => {
    const { thread: { id } } = await pc.start("비밀 계획: 파란 문");
    await pc.run("알겠습니다");
    // 같은 에이전트로 범위만 정해 보낸다.
    await turn(id, "새 일을 해 줘", "claude", { mode: "none" });
    const plan = await pc.plan();
    expect(plan.context).toBe("");
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "failed", accepted: false, session: null, error: "끊김" }));
    const now = await detail(id);
    expect(now.thread).toMatchObject({ state: "failed", activeEngine: "claude" });
    expect((await t.post(`/api/v1/chats/${id}/retry`)).body.error.code).toBe("REVIEW_REQUIRED");
    const body = { text: "새 일을 해 줘", attachments: [], expectedRouteVersion: now.thread.routeVersion, target: target("claude"), handoff: { mode: "auto" }, retryOf: plan.turnId };
    expect((await t.post(`/api/v1/chats/${id}/turns`, { ...body, requestId: requestId() })).body.error.code).toBe("REVIEW_REQUIRED");
    const asked = await t.post(`/api/v1/chats/${id}/preview`, body);
    expect(asked.body).toMatchObject({ requiresConsent: true });
    expect(asked.body.notes.join(" ")).toContain("범위를 따로 정해 보낸 말");
    const again = await turn(id, "새 일을 해 줘", "claude", { mode: "none" }, { retryOf: plan.turnId });
    expect(again.sent.status, JSON.stringify(again.sent.body)).toBe(201);
    expect((await pc.run("새 일을 했습니다")).context).toBe("");
  });

  it("계정이 바뀌면 세션을 잇지 않고, 앞 대화를 넘기기 전에 확인을 받는다. 권한만 좁힌 것은 새 세션이면 된다", async () => {
    const { thread: { id } } = await pc.start("하나");
    await pc.run("답");
    await pc.register([binding("claude", { accountScope: hex("new-account") })]);
    expect((await send(id, "둘")).body.error.code).toBe("REVIEW_REQUIRED");
    await pc.register([binding("claude", { workspaceScope: hex("narrow") })]);
    expect((await send(id, "둘")).status).toBe(201);
    const plan = await pc.run("답 둘");
    expect(plan.session!.resume).toBe(false);
    expect(plan.context).toContain("│ 하나");
  });

  it("T11 답하는 중에 더한 말은 PC가 적어 넣은 뒤에 한 번만 답 앞에 남는다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    expect((await send(id, "아직")).body.error.code).toBe("CONFLICT");
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, { kind: "progress", model: null, activity: { tools: 0, notes: ["확인 중"], errors: [], open: true } });
    const steer = { text: "파랑으로", attachments: [], intent: "steer", turnId: plan.turnId, runId: plan.runId, requestId: requestId() };
    const waiting = send(id, "파랑으로", steer).then((response) => response);
    const { controls } = await pc.claim(3_000);
    expect(controls).toMatchObject([{ kind: "steer", text: "파랑으로", runId: plan.runId }]);
    expect((await detail(id)).messages).toHaveLength(2);
    await pc.post("/api/v1/execution/control", { threadId: id, requestId: steer.requestId, state: "written", error: null });
    expect((await waiting).status).toBe(201);
    expect((await send(id, "파랑으로", steer)).status).toBe(201);
    const saved = (await detail(id)).messages;
    expect(saved.map((item) => item.text)).toEqual(["하나", "파랑으로", ""]);
    expect(saved[1]!.activity?.steer).toEqual({ replyId: saved[2]!.id, afterSteps: 1 });
    expect((await send(id, "파랑으로", { ...steer, requestId: requestId(), runId: "run_old" })).body.error.code).toBe("STALE_RUN");
    const refused = send(id, "거절될 말").then((response) => response);
    const next = await pc.claim(3_000);
    await pc.post("/api/v1/execution/control", { threadId: id, requestId: next.controls[0]!.requestId, state: "failed", error: "이 봇은 말을 더할 수 없습니다." });
    expect((await refused).body.error.message).toBe("이 봇은 말을 더할 수 없습니다.");
    await pc.event(plan, 3, pc.settled(plan, "", { state: "failed", error: "끊김" }));
    await t.post(`/api/v1/chats/${id}/retry`);
    expect((await pc.plan()).text).toBe("하나\n\n파랑으로");
  });

  it("질문의 답은 통째로 PC에 가고 그 안의 kind가 맡긴 일의 종류(answer)를 덮지 않는다. 다른 종류의 답은 PC에 보내지 않는다", async () => {
    const { thread: { id } } = await pc.start("색을 골라 줘");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    const question = { id: "ask_q", kind: "question" as const, tool: "AskUserQuestion", at: Date.now(), expiresAt: Date.now() + 60_000, questions: [{ id: "q1", question: "어느 색으로 할까요?", options: [{ id: "o1", label: "파랑" }], allowOther: true }] };
    const approval = { id: "ask_a", kind: "approval" as const, tool: "Bash", detail: "git push origin main", at: Date.now() };
    await pc.event(plan, 2, { kind: "progress", model: null, activity: { tools: 0, notes: [], errors: [], asks: [question, approval] } });
    const shown = await detail(id);
    expect(shown.messages.at(-1)!.activity!.asks).toEqual([question, approval]);
    expect(shown.thread.asking).toBe(true);
    const answer = (body: Record<string, unknown>, runId = plan.runId) => t.post(`/api/v1/chats/${id}/answer`, { ...body, turnId: plan.turnId, runId });

    // 옛 화면은 질문도 허락 단추로 그린다. 허락의 꼴로 질문을, 질문의 꼴로 허락을 닫지 못한다. 두 꼴을 섞은 본문은 읽지도 않는다.
    const wrong = await answer({ ask: "ask_q", answer: "allow" });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.message).toContain("그 꼴로 답할 수 없습니다");
    expect((await answer({ ask: "ask_a", kind: "question", cancelled: true })).status).toBe(409);
    expect((await answer({ ask: "ask_q", kind: "question", answer: "allow" })).status).toBe(400);
    expect((await answer({ ask: "ask_q", kind: "question", cancelled: true, answers: { q1: { optionIds: ["o1"] } } })).status).toBe(400);
    expect((await pc.claim()).controls).toEqual([]);

    const input = { ask: "ask_q", kind: "question", answers: { q1: { optionIds: [], other: "보라색" } } };
    const waiting = answer(input).then((response) => response);
    const { controls } = await pc.claim(3_000);
    expect(controls).toEqual([{ kind: "answer", threadId: id, requestId: expect.stringMatching(/^ans_/), turnId: plan.turnId, runId: plan.runId, input }]);
    await pc.post("/api/v1/execution/control", { threadId: id, requestId: controls[0]!.requestId, state: "written", error: null });
    expect((await waiting).status).toBe(200);

    // 건너뛰기도 같은 길로 간다. 허락의 답은 예전 꼴 그대로다.
    const skipping = answer({ ask: "ask_q", kind: "question", cancelled: true }).then((response) => response);
    const skipped = await pc.claim(3_000);
    expect(skipped.controls).toMatchObject([{ kind: "answer", input: { ask: "ask_q", kind: "question", cancelled: true } }]);
    // PC가 그 물음이 이미 닫혔다고 알리면 그 까닭이 화면에 간다.
    await pc.post("/api/v1/execution/control", { threadId: id, requestId: skipped.controls[0]!.requestId, state: "failed", error: "이미 끝났거나 답한 물음입니다." });
    expect((await skipping).body.error).toMatchObject({ code: "CONFLICT", message: "이미 끝났거나 답한 물음입니다." });

    const allowing = answer({ ask: "ask_a", answer: "allow" }).then((response) => response);
    const allowed = await pc.claim(3_000);
    expect(allowed.controls).toMatchObject([{ kind: "answer", ask: "ask_a", answer: "allow" }]);
    expect(allowed.controls[0]!.input).toBeUndefined();
    // 답을 적었지만 에이전트가 받았는지 PC가 확인하지 못했다. 됐다고 하지 않는다.
    await pc.post("/api/v1/execution/control", { threadId: id, requestId: allowed.controls[0]!.requestId, state: "uncertain", error: "답을 전했지만 에이전트가 받았는지 확인하지 못했습니다." });
    expect((await allowing).body.error).toMatchObject({ code: "CONTROL_UNCERTAIN", message: "답을 전했지만 에이전트가 받았는지 확인하지 못했습니다." });
    // 지난 실행을 가리키는 답은 지금 도는 차례에 닿지 않는다.
    expect((await answer(input, "run_old")).status).toBe(409);
    expect((await pc.claim()).controls).toEqual([]);
  });

  it("PC가 집어 가지 않은 질문의 답은 거두면서 그 내용을 지운다", async () => {
    const { thread: { id } } = await pc.start("색을 골라 줘");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    await pc.event(plan, 2, { kind: "progress", model: null, activity: { tools: 0, notes: [], errors: [], asks: [{ id: "ask_q", kind: "question", tool: "AskUserQuestion", at: Date.now(), questions: [{ id: "q1", question: "어느 색으로 할까요?", options: [], allowOther: true }] }] } });
    const lost = await t.post(`/api/v1/chats/${id}/answer`, { ask: "ask_q", kind: "question", answers: { q1: { optionIds: [], other: "남기지 않을 답" } }, turnId: plan.turnId, runId: plan.runId });
    expect(lost.body.error.code).toBe("PC_OFFLINE");
    const { rows } = await t.db.execute("SELECT kind, state, payload FROM chat_steers") as unknown as { rows: { kind: string; state: string; payload: unknown }[] };
    expect(rows).toEqual([{ kind: "answer", state: "failed", payload: {} }]);
    // 거둔 답은 뒤늦게 PC에 가지 않는다.
    expect((await pc.claim()).controls).toEqual([]);
  }, 30_000);

  it("전달 확인이 안 된 스티어링은 delivered: false와 사유를 노출하고, 다시 보내 받아들이면 해소된다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    const req = requestId();
    const pending = send(id, "확인 못 한 말", { text: "확인 못 한 말", attachments: [], intent: "steer", turnId: plan.turnId, runId: plan.runId, requestId: req }).then((r) => r);
    await pc.claim(3_000);
    // PC가 재시작해 sent 상태의 제어 요청을 uncertain으로 정리한다.
    await t.raw.get("/api/v1/execution/runs").set("Authorization", `Bearer ${t.token}`).set("x-relay-device", pc.deviceId);
    expect((await pending).body.error.code).toBe("CONTROL_UNCERTAIN");
    const afterUncertain = await detail(id);
    const uncertainMsg = afterUncertain.messages.find((item) => item.text === "확인 못 한 말");
    expect(uncertainMsg).toMatchObject({ role: "user", state: "done", delivered: false, error: expect.stringContaining("전해졌는지 알 수 없습니다") });
    // 정상 전달된 첫 말에는 delivered: false가 붙지 않는다.
    expect(afterUncertain.messages[0]!.delivered).toBeUndefined();

    // 차례가 실패한 뒤 다시 보내 받아들여지면 delivered: false와 error가 지워진다.
    await pc.event(plan, 2, pc.settled(plan, "", { state: "failed", error: "끊김" }));
    await t.post(`/api/v1/chats/${id}/retry`);
    const retryPlan = await pc.plan();
    await pc.go(retryPlan);
    await pc.event(retryPlan, 1, pc.accepted(retryPlan));
    const retried = await detail(id);
    const recovered = retried.messages.find((item) => item.text === "확인 못 한 말");
    expect(recovered?.delivered).toBeUndefined();
    expect(recovered?.error).toBeNull();
  });

  it("멈추기: PC가 집어 가기 전이면 바로 끝나고, 도는 중이면 PC가 멈춘 뒤에 끝나며, 지난 실행의 멈추기는 다음 답을 건드리지 않는다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const early = await t.post(`/api/v1/chats/${id}/stop`, {});
    expect(early.body.messages[1]).toMatchObject({ state: "failed", error: expect.stringContaining("멈췄습니다") });
    expect((await pc.claim()).plan).toBeNull();
    await send(id, "둘");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.accepted(plan));
    const stale = await t.post(`/api/v1/chats/${id}/stop`, { turnId: "trn_old", runId: "run_old" });
    expect(stale.body.thread.state).toBe("working");
    const stopping = t.post(`/api/v1/chats/${id}/stop`, { turnId: plan.turnId, runId: plan.runId }).then((response) => response);
    expect((await pc.claim(3_000)).controls).toMatchObject([{ kind: "stop", runId: plan.runId }]);
    await pc.event(plan, 2, pc.settled(plan, "반쯤", { state: "stopped" }));
    expect((await stopping).body.thread).toMatchObject({ state: "idle", pendingTurn: null });
    // 마지막 답을 멈춘 채팅이라고 목록과 채팅이 함께 알리고, 이어 말하면 사라진다.
    const stopped = async () => [(await detail(id)).thread.stopped, (await t.get("/api/v1/chats")).body.items.find((item: { id: string }) => item.id === id).stopped];
    expect(await stopped()).toEqual([true, true]);
    await send(id, "셋");
    expect(await stopped()).toEqual([undefined, undefined]);
    await pc.run("답");
    expect(await stopped()).toEqual([undefined, undefined]);
  });

  it("T08 끝을 모르는 실행은 붙잡아 두고 저절로 다시 돌리지 않는다. 결과가 돌아오면 정산하고, 사람이 확인하면 푼다", async () => {
    const { thread: { id } } = await pc.start("하나");
    const plan = await pc.plan();
    await pc.go(plan);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "interrupted", accepted: false, session: null }));
    expect((await detail(id)).thread).toMatchObject({ state: "failed", pendingTurn: { state: "uncertain", runId: plan.runId } });
    expect((await send(id, "둘")).body.error.code).toBe("TURN_UNCERTAIN");
    expect((await pc.claim()).plan).toBeNull();
    expect((await pc.post("/api/v1/execution/claim", {})).body.plan).toBeNull();
    const held = await t.raw.get("/api/v1/execution/runs").set("Authorization", `Bearer ${t.token}`).set("x-relay-device", pc.deviceId);
    expect(held.body.items).toMatchObject([{ runId: plan.runId, state: "held" }]);
    await pc.event(plan, 2, pc.settled(plan, "실은 끝났습니다"));
    expect((await detail(id)).messages[1]).toMatchObject({ state: "done", text: "실은 끝났습니다", error: null });

    await send(id, "둘");
    const lost = await pc.plan();
    await pc.go(lost);
    await pc.event(lost, 1, pc.settled(lost, "", { state: "interrupted" }));
    const now = await detail(id);
    const resolve = { turnId: lost.turnId, runId: lost.runId, action: "acknowledge" };
    expect((await t.post(`/api/v1/chats/${id}/resolve`, { ...resolve, expectedRouteVersion: 0 })).body.error.code).toBe("STALE_ROUTE");
    expect((await t.post(`/api/v1/chats/${id}/resolve`, { ...resolve, expectedRouteVersion: now.thread.routeVersion })).body.thread.pendingTurn).toBeNull();
    // 사람이 끝낸 뒤에 온 결과는 채팅을 바꾸지 않는다.
    await pc.event(lost, 2, pc.settled(lost, "너무 늦은 답"));
    expect(JSON.stringify((await detail(id)).messages)).not.toContain("너무 늦은 답");
  });

  it("T12 예약·전달·다른 앱의 채팅은 에이전트를 바꿀 수 없고, 예약은 같은 요청에 한 번만 돈다", async () => {
    const open = (extra = {}) => pc.post("/api/v1/execution/open", { requestId: "sch_1_100", kind: "schedule", adapterId: "native", targetId: `native:${BOT}`, botId: BOT, title: "예약: 아침", text: "정리해 줘", threadId: null, deliveryId: null, keep: false, ...extra });
    const first = await open(), again = await open();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(again.body).toMatchObject({ threadId: first.body.threadId, turnId: first.body.turnId, replayed: true });
    const id = first.body.threadId;
    expect((await open({ requestId: "sch_1_200", threadId: id })).body.error.code).toBe("TURN_BUSY");
    const plan = await pc.run("정리했습니다");
    expect(plan).toMatchObject({ kind: "schedule", context: "", session: { resume: false } });
    expect((await t.get(`/api/v1/chats/${id}/targets`)).status).toBe(422);
    const body = { text: "이어서", attachments: [], expectedRouteVersion: (await detail(id)).thread.routeVersion, target: target("codex"), handoff: { mode: "auto" } };
    expect((await t.post(`/api/v1/chats/${id}/preview`, body)).body.error.code).toBe("TARGET_UNSUPPORTED");
    // keep가 아니면 새 세션이고 앞 대화도 없다. keep이면 같은 세션을 잇는다.
    await open({ requestId: "sch_1_200", threadId: id });
    expect(await pc.run("또")).toMatchObject({ context: "", session: { resume: false } });
    await open({ requestId: "sch_1_300", threadId: id, keep: true });
    expect((await pc.run("또 또")).session!.resume).toBe(true);
    // 끊긴 예약은 다음 예약을 막지 않는다.
    await open({ requestId: "sch_1_400", threadId: id });
    const cut = await pc.plan();
    await pc.go(cut);
    await pc.event(cut, 1, pc.settled(cut, "", { state: "interrupted" }));
    expect((await detail(id)).thread).toMatchObject({ state: "failed", pendingTurn: null });
    expect((await open({ requestId: "sch_1_500", threadId: id })).status).toBe(200);

    const orca = await pc.post("/api/v1/chats", { target: { adapterId: "orca", targetId: "orca:1" }, text: "안녕", bot: { name: "오르카 봇", agent: "claude" } });
    expect(orca.body.thread).toMatchObject({ origin: "external", targetName: "오르카 봇" });
    expect(orca.body.thread.routingVersion).toBeUndefined();
    const schedule = await pc.plan(), external = await pc.plan();
    expect(schedule.kind).toBe("schedule");
    expect(external).toMatchObject({ engine: "external", session: null, adapterId: "orca", first: true, history: [] });
    await pc.go(external);
    await pc.event(external, 1, { ...pc.settled(external, "네"), session: null, externalRef: { chatId: "c1" } } as never);
    await send(orca.body.thread.id, "또");
    const follow = await pc.plan();
    expect(follow).toMatchObject({ externalRef: { chatId: "c1" }, first: false, history: [{ role: "user", text: "안녕" }, { role: "assistant", text: "네" }] });
  });

  it("T13 채팅을 지우면 늦은 결과가 되살리지 못하고, 이 채팅만 쓰던 올린 파일을 알려 준다", async () => {
    const image = (name: string) => ({ kind: "image", name, path: `C:/up/${hex(name)}-${name}` });
    const { thread: { id } } = await pc.start("그림", { attachments: [image("a.png"), image("b.png")] });
    const other = await pc.start("또", { attachments: [image("b.png")] });
    const plan = await pc.plan();
    await pc.go(plan);
    const removing = t.post(`/api/v1/chats/${id}/delete`).then((response) => response);
    let stop = false;
    for (let i = 0; i < 3 && !stop; i += 1) stop = (await pc.claim(2_000)).controls.some((item) => item.kind === "stop");
    expect(stop).toBe(true);
    await pc.event(plan, 1, pc.settled(plan, "", { state: "stopped", accepted: false, session: null }));
    expect((await removing).body).toMatchObject({ deleted: true, orphans: [{ name: "a.png" }] });
    expect((await t.get(`/api/v1/chats/${id}`)).status).toBe(404);
    expect((await pc.report(plan, 2, pc.settled(plan, "늦은 답"))).body.error.code).toBe("STALE_RUN");
    expect((await detail(other.thread.id)).messages).toHaveLength(2);
  });

  it("채팅 시작도 같은 번호면 하나만 만들고, 목록은 PC별로 거르며 바뀌지 않았으면 304다", async () => {
    const body = { id: "cht_fixed_0001", requestId: "req-start-1", target: { adapterId: "native", targetId: `native:${BOT}` }, text: "안녕" };
    const [a, b] = await Promise.all([pc.post("/api/v1/chats", body), pc.post("/api/v1/chats", body)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect((await pc.post("/api/v1/chats", { ...body, text: "다른 말" })).body.error.code).toBe("REQUEST_ID_REUSED");
    const list = await t.get(`/api/v1/chats?device=${pc.deviceId}`);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ pendingTurn: { state: "queued" }, deviceId: pc.deviceId });
    expect((await t.get("/api/v1/chats?device=dev_none")).body.items).toHaveLength(0);
    expect((await t.get("/api/v1/chats").set("If-None-Match", list.headers.etag!)).status).toBe(304);
    await pc.run("네");
    expect((await t.get("/api/v1/chats").set("If-None-Match", list.headers.etag!)).status).toBe(200);
  });

  it("기다리던 PC는 새 말이 오면 곧바로 받고, 기억해 둔 봇을 되돌려받는다", async () => {
    const waiting = pc.claim(10_000), started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await pc.start("안녕");
    expect((await waiting).plan).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(5_000);
    const bots = await t.get("/api/v1/execution/bots").set("x-relay-device", pc.deviceId);
    expect(bots.body.bots).toMatchObject([{ id: BOT, name: "도우미", engine: "claude" }]);
    expect((await t.get("/api/v1/execution/bots")).status).toBe(400);
    expect(ACCOUNT.antigravity).toBeNull();
    const none: ExecutionPlan | null = (await pc.claim()).plan;
    expect(none).toBeNull();
  });

  it("새 채팅을 시작할 때 봇의 기본 에이전트 대신 다른 에이전트와 모델로 바로 시작할 수 있다", async () => {
    const started = await pc.start("코덱스로 시작해 줘", { engine: "codex", model: "gpt-5.4", effort: "high" });
    expect(started.thread).toMatchObject({
      state: "working", origin: "manual", activeEngine: "codex", agent: "Codex", model: "gpt-5.4", effort: "high",
      pendingTurn: { state: "queued", engine: "codex" },
    });
    const plan = await pc.run("코덱스로 바로 시작했습니다.");
    expect(plan).toMatchObject({ engine: "codex", model: "gpt-5.4", effort: "high", first: true, context: "", consented: false });
    const done = await detail(started.thread.id);
    expect(done.thread).toMatchObject({ state: "idle", activeEngine: "codex", agent: "Codex", model: "gpt-5.4", effort: "high" });
    expect(done.messages.filter((item) => item.switchedFrom)).toHaveLength(0);
    // 쓸 수 없는 에이전트로는 채팅을 시작할 수 없다.
    await pc.register([binding("claude"), binding("codex"), binding("grok", { available: false, reason: "Grok CLI 없음" })]);
    const blocked = await pc.post("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${BOT}` }, text: "그록으로", engine: "grok" });
    expect([blocked.status, blocked.body.error.code]).toEqual([422, "TARGET_UNSUPPORTED"]);
  });
});
