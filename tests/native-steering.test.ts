import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { installSteeringHook, steeringSteps, unconsumedSteeringCount } from "../src/bots/native/antigravity-live";
import { reduceAntigravity } from "../src/bots/native/antigravity.engine";
import { reduceLine, userLine } from "../src/bots/native/claude.engine";
import { codexLive } from "../src/bots/native/codex-live";
import { reduceCodex } from "../src/bots/native/codex.engine";
import { activityOf, createEngineState } from "../src/bots/native/progress";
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
  function harness(sealLines: string[] = [], compact = false) {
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
