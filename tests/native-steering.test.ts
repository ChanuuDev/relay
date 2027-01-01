import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { installSteeringHook, steeringSteps, unconsumedSteeringCount } from "../src/bots/native/antigravity-live";
import { reduceAntigravity } from "../src/bots/native/antigravity.engine";
import { reduceLine, userLine } from "../src/bots/native/claude.engine";
import { codexLive } from "../src/bots/native/codex-live";
import { reduceCodex } from "../src/bots/native/codex.engine";
import { activityOf, createEngineState, GOAL_STOP } from "../src/bots/native/progress";
import { OUT_FILE, RUN_FILE, runShim, type RunSpec } from "../src/bots/native/shim";
import { cleanup, temporary } from "./helpers";

const steerLine = (text: string, images?: string[]) =>
  JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, ...(images?.length ? { images } : {}), parent_tool_use_id: null });

test("Claude 수동 컨텍스트 정리는 본문이 없는 성공 응답에도 결과를 남긴다", () => {
  const state = createEngineState();
  reduceLine(state, JSON.stringify({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual" } }));
  reduceLine(state, JSON.stringify({ type: "result", subtype: "success", result: "" }));
  expect(state.progress.reply).toBe("컨텍스트를 정리했습니다.");
});

describe("Codex 실시간 스티어링 (codexLive)", () => {
  function harness(sealLines: string[] = [], compact = false, objective?: string) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const sent: Array<Record<string, unknown>> = [];
    const emitted: Array<Record<string, unknown>> = [];
    let sealCalls = 0;
    let carry = "";
    stdin.on("data", (chunk: Buffer) => {
      carry += chunk.toString("utf8");
      const parts = carry.split("\n");
      carry = parts.pop() ?? "";
      for (const part of parts) if (part.trim()) sent.push(JSON.parse(part) as Record<string, unknown>);
    });
    const first = JSON.stringify({
      thread: { cwd: "C:/bot", approvalPolicy: "never", sandbox: "danger-full-access", ...(compact ? { threadId: "thr_1" } : {}) },
      compact,
      ...(objective ? { goal: { action: "set", objective } } : {}),
      input: [{ type: "text", text: "첫 질문", text_elements: [] }],
    });
    const forward = codexLive(stdin, stdout, first, (event) => emitted.push(event), () => {
      sealCalls += 1;
      return sealLines;
    });
    const reply = (msg: Record<string, unknown>) => stdout.write(`${JSON.stringify(msg)}\n`);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 25));
    const startTurn = async () => {
      reply({ id: 1, result: {} });
      reply({ id: 3, result: { thread: { id: "thr_1" } } });
      reply({ id: 4, result: { turn: { id: "trn_1" } } });
      await tick();
    };
    return { stdin, stdout, sent, emitted, forward, reply, tick, startTurn, sealCalls: () => sealCalls };
  }

  test("/goal 시작을 취소한 뒤에 등록 응답이 와도 첫 차례를 실행하지 않는다", async () => {
    const h = harness([], false, "표 검토");
    h.reply({ id: 1, result: {} });
    h.reply({ id: 3, result: { thread: { id: "thr_1" } } });
    await h.tick();
    const set = h.sent.find(item => item.method === "thread/goal/set")!;
    h.forward([GOAL_STOP]);
    h.reply({ id: set.id, result: { goal: { threadId: "thr_1", status: "paused", objective: "표 검토" } } });
    await h.tick();
    const clear = h.sent.find(item => item.method === "thread/goal/clear")!;
    h.reply({ id: clear.id, result: { cleared: true } });
    await h.tick();
    expect(h.sent.some(item => item.method === "turn/start")).toBe(false);
    expect(h.emitted).toContainEqual({ type: "relay.goal", status: "cleared", objective: "표 검토" });
    expect(h.sealCalls()).toBe(1);
  });

  test("/goal 후속 차례를 기다리는 동안 한도에 도달하면 확인된 상태를 남기고 닫는다", async () => {
    const h = harness();
    await h.startTurn();
    const update = (status: string) => h.reply({ method: "thread/goal/updated", params: {
      threadId: "thr_1", goal: { threadId: "thr_1", objective: "표 검토", status },
    } });
    update("active");
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    const get = h.sent.find(item => item.method === "thread/goal/get")!;
    h.reply({ id: get.id, result: { goal: { threadId: "thr_1", status: "active", objective: "표 검토" } } });
    await h.tick();
    expect(h.sealCalls()).toBe(0);
    update("usageLimited");
    await h.tick();
    expect(h.emitted.at(-2)).toMatchObject({ item: { text: "목표(사용 한도 도달): 표 검토" } });
    expect(h.emitted.at(-1)?.type).toBe("turn.completed");
    expect(h.sealCalls()).toBe(1);
  });

  test("공개 응답 · 계획, 검색어, 도구, 정리 알림과 마지막 글을 놓치거나 중복하지 않는다", async () => {
    const h = harness();
    await h.startTurn();
    const send = (method: string, body: object) => h.reply({ method, params: { threadId: "thr_1", turnId: "trn_1", ...body } });
    const plan = [{ step: "문서 확인", status: "completed" }, { step: "예시 실행", status: "inProgress" }];
    send("turn/plan/updated", { plan, explanation: "절차를 확인합니다." });
    send("turn/plan/updated", { plan, explanation: "절차를 확인합니다." });
    send("turn/plan/updated", { plan: [{ step: "남의 계획" }], turnId: "trn_2" });
    send("item/started", { item: { type: "webSearch", id: "search", query: "" } });
    const search = { type: "webSearch", id: "search", query: "공개 검색어", results: [{ snippet: "내부 자료" }] };
    send("item/completed", { item: search });
    send("item/completed", { item: { type: "dynamicToolCall", id: "dyn", tool: "lookup", success: false, arguments: { secret: "내부 인자" } } });
    send("item/completed", { item: { type: "contextCompaction", id: "short" } });
    send("item/completed", { item: { type: "plan", id: "proposal", text: "제안한 계획" } });
    send("item/agentMessage/delta", { itemId: "text", delta: "중간 " });
    send("item/agentMessage/delta", { itemId: "text", delta: "안내" });
    send("item/completed", { item: { type: "agentMessage", id: "text", text: "" } });
    send("item/agentMessage/delta", { itemId: "text", delta: "늦은 중복" });
    send("item/agentMessage/delta", { itemId: "last", delta: "불완전한 글" });
    send("turn/completed", { turn: { id: "trn_1", status: "completed", items: [
      search, { type: "reasoning", id: "private", text: "내부 글" }, { type: "agentMessage", id: "last", text: "최종 답" },
    ] } });
    await h.tick();
    const state = createEngineState();
    for (const event of h.emitted) reduceCodex(state, JSON.stringify(event));
    const steps = activityOf(state.progress, { final: true }).steps!;
    expect(steps.filter(s => s.kind === "note" && s.text.includes("진행 중 · 예시 실행"))).toHaveLength(1);
    expect(steps.filter(s => s.kind === "tool")).toMatchObject([
      { name: "WebSearch", detail: "공개 검색어", state: "done" }, { name: "lookup", state: "failed" },
    ]);
    expect(steps.slice(-3)).toMatchObject([{ text: "컨텍스트를 자동으로 정리했습니다." }, { text: "제안한 계획" }, { text: "중간 안내" }]);
    expect(state.progress.reply).toBe("최종 답");
    expect(JSON.stringify(h.emitted)).not.toMatch(/남의 계획|내부|늦은 중복|불완전한 글/);
  });

  test("서브에이전트 두 명의 공개 대화·도구만 모으고 조회 실패와 자식 종료는 부모를 끝내지 않는다", async () => {
    const h = harness();
    await h.startTurn();
    const item = (value: object, threadId = "thr_1", turnId = "trn_1") =>
      h.reply({ method: "item/completed", params: { threadId, turnId, item: value } });
    const child = { type: "subAgentActivity", kind: "started", agentThreadId: "A", agentPath: "/root/coat", model: "test-model" };
    item({ ...child, agentThreadId: "old" }, "thr_1", "old-turn");
    item(child);
    item({ type: "collabAgentToolCall", senderThreadId: "thr_1", id: "spawn", tool: "spawnAgent", receiverThreadIds: ["A"], prompt: "의상 확인", agentsStates: { A: { status: "running" } } });
    item({ ...child, agentThreadId: "B", agentPath: "/root/shoe" });
    await h.tick();
    const reads = h.sent.filter(entry => entry.method === "thread/read" || entry.method === "thread/turns/list");
    expect(reads).toHaveLength(4);
    for (const req of reads) {
      const id = (req.params as { threadId: string }).threadId;
      if (req.method === "thread/read") h.reply({ id: req.id, result: { thread: { id, agentNickname: id === "A" ? "Harvey" : "Aristotle" } } });
      else if (id === "B") h.reply({ id: req.id, error: { message: "조회 실패" } });
      else h.reply({ id: req.id, result: { data: [{ id: "child-turn", rootTurnId: "trn_1", items: [
        { type: "userMessage", id: "input", content: [{ type: "text", text: "의상 확인" }] },
        { type: "reasoning", text: "private" },
        { type: "commandExecution", command: "ls", id: "cmd", status: "completed", aggregatedOutput: "private" },
        { type: "agentMessage", text: "확인했습니다", id: "msg" },
      ] }] } });
    }
    item({ type: "agentMessage", text: "확인했습니다", id: "msg" }, "A", "child-turn");
    item({ type: "agentMessage", text: "private" }, "other");
    item({ type: "agentMessage", text: "신발 확인 중", id: "msg" }, "B");
    h.reply({ method: "turn/completed", params: { threadId: "A", turn: { id: "child-turn", status: "completed" } } });
    item({ type: "collabAgentToolCall", senderThreadId: "thr_1", tool: "wait", receiverThreadIds: ["A"], agentsStates: { A: { status: "completed", message: "확인했습니다" } } });
    item({ type: "agentMessage", text: "메인 답변" });
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    const state = createEngineState();
    for (const event of h.emitted) reduceCodex(state, JSON.stringify(event));
    expect(JSON.stringify(h.emitted)).not.toContain("private");
    expect(state.progress).toMatchObject({ failed: false, reply: "메인 답변", tools: 0, notes: ["메인 답변"] });
    const agents = activityOf(state.progress, { final: true }).subagents!;
    expect(agents).toMatchObject([
      { name: "Harvey", state: "done", model: "test-model", steps: [
        { kind: "request", text: "의상 확인" }, { kind: "tool", name: "Bash", detail: "ls", state: "done" }, { kind: "note", text: "확인했습니다" },
      ] },
      { name: "Aristotle", state: "stopped", steps: [{ text: "신발 확인 중" }] },
    ]);
    expect(agents[0]!.steps).toHaveLength(3);
  });

  test("Codex 하위 스레드의 생성 정보로 부모를 확인하고 이전 차례와 다른 부모의 기록을 제외한다", async () => {
    const h = harness();
    await h.startTurn();
    for (const id of ["child", "foreign"]) {
      const thread_spawn = { parent_thread_id: id === "child" ? "thr_1" : "other", agent_nickname: "Harvey" };
      h.reply({ method: "thread/started", params: { thread: { id, parentThreadId: null, source: { subAgent: { thread_spawn } } } } });
    }
    await h.tick();
    const reads = h.sent.filter(entry => entry.method === "thread/turns/list");
    expect(reads.map(entry => entry.params)).toMatchObject([{ threadId: "child" }]);
    h.reply({ id: reads[0]!.id, result: { data: [{ id: "previous", rootTurnId: "old", items: [{ type: "agentMessage", text: "이전 내용" }] }] } });
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    const state = createEngineState();
    for (const event of h.emitted) reduceCodex(state, JSON.stringify(event));
    expect(state.progress.subagents).toMatchObject([{ id: "child", name: "Harvey", steps: [] }]);
  });

  test("서브에이전트로 실행한 Claude CLI의 지시와 공개 결과만 기존 Bash 기록에 더한다", async () => {
    const h = harness();
    await h.startTurn();
    for (const [i, command] of ['bash -lc \'claude -p "레이아웃 확인"\'', "rg claude -p", "claude --version", "claude -p test && cat log"].entries()) {
      const item = { type: "commandExecution", id: "cmd" + i, command, aggregatedOutput: i ? "private" : '{"type":"result","result":"정상입니다"}', status: "completed" };
      h.reply({ method: "item/completed", params: { threadId: "thr_1", turnId: "trn_1", item } });
    }
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    const state = createEngineState();
    for (const event of h.emitted) reduceCodex(state, JSON.stringify(event));
    expect(JSON.stringify(h.emitted)).not.toContain("private");
    expect(state.progress.tools).toBe(4);
    expect(state.progress.subagents).toHaveLength(1);
    expect(state.progress.subagents?.[0]).toMatchObject({ state: "done", name: "Claude", steps: [{ text: "레이아웃 확인" }, { text: "정상입니다" }] });
  });

  test("컨텍스트 정리는 빈 응답이나 다른 차례의 완료만으로 성공하지 않는다", async () => {
    const h = harness([], true);
    h.reply({ id: 1, result: {} });
    h.reply({ id: 3, result: { thread: { id: "thr_1" } } });
    h.reply({ id: 4, result: {} });
    await h.tick();
    expect(h.sent.at(-1)).toEqual({ id: 4, method: "thread/compact/start", params: { threadId: "thr_1" } });
    expect(h.emitted.map(e => e.type)).toEqual(["thread.started"]);
    h.reply({ method: "turn/started", params: { threadId: "thr_1", turn: { id: "current" } } });
    h.reply({ method: "item/completed", params: { threadId: "thr_1", turnId: "other", item: { type: "contextCompaction" } } });
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "current", status: "completed" } } });
    await h.tick();
    expect(h.emitted.at(-1)?.type).toBe("turn.failed");
  });

  test("turnId 전 입력을 버퍼링했다가 localImage와 함께 turn/steer로 전달하고 잘못된 줄은 건너뛴다", async () => {
    const h = harness();
    h.forward(["", "{깨진 json", steerLine("그림 봐 줘", ["C:/img/a.png", "C:/img/b.png"])]);
    await h.startTurn();
    const steer = h.sent.find((item) => item.method === "turn/steer");
    expect(steer).toMatchObject({
      method: "turn/steer",
      params: {
        threadId: "thr_1",
        expectedTurnId: "trn_1",
        input: [
          { type: "text", text: "그림 봐 줘", text_elements: [] },
          { type: "localImage", path: "C:/img/a.png" },
          { type: "localImage", path: "C:/img/b.png" },
        ],
      },
    });
    h.reply({ id: steer!.id, result: { turnId: "trn_1" } });
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    expect(h.emitted.filter((item) => item.type === "steer.failed")).toEqual([]);
    expect(h.emitted.at(-1)).toEqual({ type: "turn.completed" });
  });

  test("turn/steer RPC 거절과 turn/completed 시 미소비 줄을 각각 steer.failed로 기록한다", async () => {
    const h = harness([steerLine("늦은 말 1"), "{깨진 줄", steerLine("늦은 말 2")]);
    await h.startTurn();
    h.forward([steerLine("거절될 말")]);
    await h.tick();
    const steer = h.sent.find((item) => item.method === "turn/steer")!;
    h.reply({ id: steer.id, error: { code: -32000, message: "turn already completing" } });
    h.reply({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "trn_1", status: "completed" } } });
    await h.tick();
    expect(h.emitted.filter((item) => item.type === "steer.failed")).toEqual([
      { type: "steer.failed", count: 1 },
      { type: "steer.failed", count: 2 },
    ]);
    expect(h.emitted.at(-1)).toEqual({ type: "turn.completed" });
    expect(h.sealCalls()).toBe(1);
  });

  test("초기 실패나 스트림 종료로 대기·진행 중이던 스티어링이 남으면 한 번만 steer.failed를 남긴다", async () => {
    const h = harness([steerLine("마감 직전 말")]);
    h.forward([steerLine("대기 말")]);
    h.reply({ id: 1, error: { code: -1, message: "init failed" } });
    await h.tick();
    expect(h.emitted.filter((item) => item.type === "steer.failed")).toEqual([{ type: "steer.failed", count: 2 }]);
    expect(h.emitted.at(-1)).toEqual({ type: "turn.failed", error: { message: "init failed" } });
    expect(h.sealCalls()).toBe(1);

    const drop = harness();
    await drop.startTurn();
    drop.forward([steerLine("응답 없는 말")]);
    await drop.tick();
    drop.stdout.end();
    await drop.tick();
    expect(drop.emitted.filter((item) => item.type === "steer.failed")).toEqual([{ type: "steer.failed", count: 1 }]);
  });
});

describe("Antigravity 스티어링 훅과 미소비 감지", () => {
  test("installSteeringHook은 손상되거나 객체가 아닌 hooks.json에서도 복구하고 기존 항목은 보존한다", () => {
    const dir = temporary();
    try {
      const hooksFile = path.join(dir, ".agents", "hooks.json");
      mkdirSync(path.dirname(hooksFile), { recursive: true });
      writeFileSync(hooksFile, "{broken json", "utf8");
      installSteeringHook(dir);
      const recovered = JSON.parse(readFileSync(hooksFile, "utf8")) as Record<string, unknown>;
      expect(recovered["relay-steer"]).toBeDefined();

      writeFileSync(hooksFile, "[]", "utf8");
      installSteeringHook(dir);
      expect(JSON.parse(readFileSync(hooksFile, "utf8"))["relay-steer"]).toBeDefined();

      writeFileSync(hooksFile, JSON.stringify({ custom: { PreInvocation: [{ type: "command", command: "echo hi" }] } }), "utf8");
      installSteeringHook(dir);
      const merged = JSON.parse(readFileSync(hooksFile, "utf8")) as Record<string, unknown>;
      expect(merged.custom).toEqual({ PreInvocation: [{ type: "command", command: "echo hi" }] });
      expect(merged["relay-steer"]).toBeDefined();
    } finally {
      cleanup(dir);
    }
  });

  test("steeringSteps는 커서를 안전하게 읽고, 하위 에이전트·잘못된 줄을 걸러내며, 미소비 개수를 센다", () => {
    const dir = temporary();
    try {
      const control = path.join(dir, "run_1.jsonl");
      const cursor = `${control}.cursor`;
      writeFileSync(control, `${userLine("첫째")}\n{깨진 줄\n${userLine("둘째")}`, "utf8");
      writeFileSync(cursor, "not-a-number", "utf8");

      // 하위 에이전트와 다른 이벤트는 소비하지 않는다.
      expect(steeringSteps({ hookEventName: "PreInvocation", conversationId: "sub", rootConversationId: "root" }, control)).toEqual({});
      expect(steeringSteps({ hookEventName: "SessionStart", conversationId: "root" }, control)).toEqual({});
      expect(unconsumedSteeringCount(control, cursor)).toBe(2);

      // PreInvocation은 force_continue 없이 읽는다.
      expect(steeringSteps({ hookEventName: "PreInvocation", conversationId: "root", rootConversationId: "root" }, control)).toEqual({
        injectSteps: [{ userMessage: "첫째" }, { userMessage: "둘째" }],
      });
      expect(unconsumedSteeringCount(control, cursor)).toBe(0);

      // 다시 불러도 중복 소비하지 않는다.
      expect(steeringSteps({ hookEventName: "PostInvocation", conversationId: "root" }, control)).toEqual({});

      // PostInvocation에 새 줄이 오면 force_continue를 붙인다.
      writeFileSync(control, `${readFileSync(control, "utf8")}${userLine("셋째")}`, "utf8");
      expect(unconsumedSteeringCount(control, cursor)).toBe(1);
      expect(steeringSteps({ hookEventName: "PostInvocation", conversationId: "root" }, control)).toEqual({
        injectSteps: [{ userMessage: "셋째" }],
        terminationBehavior: "force_continue",
      });
      expect(unconsumedSteeringCount(control, cursor)).toBe(0);
    } finally {
      cleanup(dir);
    }
  });
});

describe("종료 직전 미소비 스티어링 감지와 리듀서 반영", () => {
  test("Antigravity가 미소비 스티어링을 남긴 채 종료하면 runShim이 steer.failed를 기록하고 리듀서가 missedSteers에 반영한다", async () => {
    const dir = temporary();
    try {
      const control = path.join(dir, "control.jsonl");
      writeFileSync(control, userLine("끝나기 직전 추가 말"), "utf8");
      writeFileSync(path.join(dir, "in.txt"), "hello\n", "utf8");
      const script = path.join(dir, "exit-fast.ts");
      writeFileSync(script, [
        `console.log(JSON.stringify({ event: "init", conversation_id: "c1" }));`,
        `console.log(JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "완료했습니다." } }));`,
        `console.log(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "완료했습니다." } }));`,
      ].join("\n"), "utf8");
      const spec: RunSpec = {
        command: process.execPath,
        cwd: dir,
        limitMs: 10_000,
        control,
        protocol: "antigravity",
        attempts: [{ args: [script], stdin: "in.txt", sessionId: "s1" }],
      };
      writeFileSync(path.join(dir, RUN_FILE), JSON.stringify(spec), "utf8");
      expect(await runShim(dir)).toBe(0);

      const lines = readFileSync(path.join(dir, OUT_FILE), "utf8").trim().split("\n");
      const state = createEngineState();
      for (const line of lines) reduceAntigravity(state, line);
      expect(state.progress).toMatchObject({ finished: true, failed: false, reply: "완료했습니다.", missedSteers: 1 });
      const finalActivity = activityOf(state.progress, { final: true });
      expect(finalActivity.missedSteers).toBe(1);
      // 마지막 답 자체는 진행 과정에 중복 남기지 않는다.
      expect(finalActivity.steps?.some((step) => step.kind === "note" && step.text === "완료했습니다.")).toBe(false);
    } finally {
      cleanup(dir);
    }
  });

  test("Codex·Antigravity·Claude 리듀서 모두 steer.failed를 missedSteers로 집계한다", () => {
    const codex = createEngineState();
    reduceCodex(codex, JSON.stringify({ type: "steer.failed", count: 2 }));
    expect(activityOf(codex.progress).missedSteers).toBe(2);

    const agy = createEngineState();
    reduceAntigravity(agy, JSON.stringify({ event: "steer.failed" }));
    expect(activityOf(agy.progress).missedSteers).toBe(1);

    const claude = createEngineState();
    reduceLine(claude, JSON.stringify({ type: "steer.failed", count: 3 }));
    expect(activityOf(claude.progress).missedSteers).toBe(3);

    // 누락이 없으면 activity에 필드를 싣지 않는다.
    expect(activityOf(createEngineState().progress).missedSteers).toBeUndefined();
  });
});
