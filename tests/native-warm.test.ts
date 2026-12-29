import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { SOUL_SELF_MARK, type NativeBot } from "@relay/core";
import { NativeBotAdapter, nativeTargetId } from "../src/bots/native.adapter";
import { codexLive, type CodexKept } from "../src/bots/native/codex-live";
import { BotRunner, type BotRunnerOptions } from "../src/bots/native/runner";
import { killTree, readPids, warmMarker, type RunSpec } from "../src/bots/native/shim";
import { NativeBotStore, type BotRun } from "../src/bots/native/store";
import { acceptOffer, offerState, overlaps, pendingOffers, publishOffer, readLease, refuseOffer, WARM_FOLDER, withdrawOffer } from "../src/bots/native/warm";
import { BotRegistry } from "../src/bots/registry";
import { ChatService } from "../src/chat/chat.service";
import { ChatStore } from "../src/chat/chat.store";
import { loadConfig } from "../src/config";
import { cleanup, fixture, root, temporary } from "./helpers";

type Json = Record<string, unknown>;

async function until<T>(read: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("기다리던 상태가 오지 않았습니다.");
    await Bun.sleep(30);
  }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("넘기는 표시", () => {
  test("넘긴 실행은 맡는 쪽과 거두는 쪽 가운데 하나만 갖는다", () => {
    const dir = temporary();
    try {
      const runId = `run_${"a".repeat(32)}`, other = `run_${"b".repeat(32)}`;
      expect(offerState(dir, runId)).toBe("gone");
      expect(publishOffer(dir, { runId, seal: "s", at: 1 })).toBe(true);
      expect(pendingOffers(dir)).toEqual([runId]);
      expect(offerState(dir, runId)).toBe("pending");
      expect(acceptOffer(dir, runId)).toMatchObject({ runId, seal: "s" });
      // 이미 맡은 것은 거둘 수 없고, 두 번 맡을 수도 없다.
      expect(withdrawOffer(dir, runId)).toBe(false);
      expect(acceptOffer(dir, runId)).toBeNull();
      expect(offerState(dir, runId)).toBe("accepted");
      refuseOffer(dir, runId, { reason: "dead" });
      expect(offerState(dir, runId)).toEqual({ refused: "dead" });

      expect(publishOffer(dir, { runId: other, seal: "s", at: 1 })).toBe(true);
      expect(withdrawOffer(dir, other)).toBe(true);
      expect(acceptOffer(dir, other)).toBeNull();
      expect(offerState(dir, other)).toBe("withdrawn");
      expect(pendingOffers(dir)).toEqual([]);
      // 자리가 없으면 올리지 못한다.
      expect(publishOffer(path.join(dir, "없는 자리"), { runId, seal: "s", at: 1 })).toBe(false);
    } finally { cleanup(dir); }
  });

  test("한 폴더가 다른 폴더의 안이거나 같을 때만 겹친다", () => {
    const base = path.resolve("/work/app");
    expect(overlaps([base], [path.join(base, "src")])).toBe(true);
    expect(overlaps([path.join(base, "src")], [base])).toBe(true);
    expect(overlaps([base], [base])).toBe(true);
    expect(overlaps([base], [path.resolve("/work/app2")])).toBe(false);
    expect(overlaps([], [base])).toBe(false);
  });

  test("설정은 0~120초만 받는다", () => {
    const dir = temporary();
    try {
      const write = (native: Json) => writeFileSync(path.join(dir, "config.json"), JSON.stringify({ bots: { native } }));
      write({ warmIdleSeconds: 120 });
      expect(loadConfig(dir).bots?.native).toEqual({ warmIdleSeconds: 120 });
      write({ warmIdleSeconds: 0 });
      expect(loadConfig(dir).bots?.native).toEqual({ warmIdleSeconds: 0 });
      write({ warmIdleSeconds: 121 });
      expect(() => loadConfig(dir)).toThrow("warmIdleSeconds");
    } finally { cleanup(dir); }
  });
});

describe("Codex 브리지의 프로세스 넘기기", () => {
  const input = (threadId: string | null, text: string) => JSON.stringify({ thread: { cwd: "C:/w", approvalPolicy: "never", sandbox: "danger-full-access", ...(threadId ? { threadId } : {}) }, input: [{ type: "text", text, text_elements: [] }] });
  function harness() {
    const stdin = new PassThrough(), stdout = new PassThrough();
    const sent: Json[] = [];
    let carry = "";
    stdin.on("data", (chunk: Buffer) => { carry += chunk.toString("utf8"); const lines = carry.split("\n"); carry = lines.pop()!; for (const line of lines) if (line.trim()) sent.push(JSON.parse(line) as Json); });
    const say = (message: Json) => stdout.write(`${JSON.stringify(message)}\n`);
    return { stdin, stdout, sent, say, flush: () => Bun.sleep(20) };
  }
  const steer = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null });

  test("답이 온전히 끝나면 닫지 않고 넘기고, 다음 차례는 같은 세션에 이어지는 번호로 보낸다", async () => {
    const h = harness();
    const events: Json[] = [];
    let kept: CodexKept | null = null;
    codexLive(h.stdin, h.stdout, input(null, "첫 말"), (event) => events.push(event), () => [], undefined, { onKeep: (value) => { kept = value; } });
    await h.flush();
    h.say({ id: 1, result: {} });
    await h.flush();
    h.say({ id: 3, result: { thread: { id: "T1" } } });
    await h.flush();
    h.say({ id: 4, result: { turn: { id: "turn-1" } } });
    h.say({ method: "item/completed", params: { threadId: "T1", turnId: "turn-1", item: { id: "m1", type: "agentMessage", text: "첫 답" } } });
    h.say({ method: "turn/completed", params: { threadId: "T1", turn: { id: "turn-1", status: "completed" } } });
    await h.flush();
    expect(kept).not.toBeNull();
    expect(h.stdin.writableEnded).toBe(false);
    expect(events.at(-1)).toEqual({ type: "turn.completed" });
    expect(kept!.threadId).toBe("T1");

    // 다음 차례: 초기화와 세션 열기를 다시 하지 않는다.
    const before = h.sent.length;
    const next: Json[] = [];
    let again: CodexKept | null = null;
    codexLive(h.stdin, h.stdout, input("T1", "둘째 말"), (event) => next.push(event), () => [], undefined, { opened: kept!, onKeep: (value) => { again = value; } });
    await h.flush();
    const started = h.sent.slice(before);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ method: "turn/start", params: { threadId: "T1" } });
    const startId = started[0]!.id as number;
    expect(startId).toBeGreaterThan(kept!.seq);
    // 앞 차례의 늦은 글과 앞 차례 번호로 온 뒤늦은 답(오류 포함)은 이 차례의 것이 아니다.
    h.say({ method: "item/completed", params: { threadId: "T1", turnId: "turn-1", item: { id: "late", type: "agentMessage", text: "늦은 글" } } });
    h.say({ id: 4, error: { message: "늦은 오류" } });
    h.say({ method: "turn/completed", params: { threadId: "T1", turn: { id: "turn-1", status: "completed" } } });
    h.say({ id: startId, result: { turn: { id: "turn-2" } } });
    h.say({ method: "item/completed", params: { threadId: "T1", turnId: "turn-2", item: { id: "m2", type: "agentMessage", text: "둘째 답" } } });
    h.say({ method: "turn/completed", params: { threadId: "T1", turn: { id: "turn-2", status: "completed" } } });
    await h.flush();
    expect(next.map((event) => event.type)).toEqual(["thread.started", "turn.started", "item.completed", "turn.completed"]);
    expect(JSON.stringify(next)).not.toContain("늦은");
    expect(again).not.toBeNull();
    expect(h.stdin.writableEnded).toBe(false);
  });

  test("실패한 차례, 닿지 못한 말이 있는 차례, 넘기지 않는 실행은 닫는다", async () => {
    // 실패한 차례
    const failed = harness();
    let kept = 0;
    codexLive(failed.stdin, failed.stdout, input(null, "말"), () => {}, () => [], undefined, { onKeep: () => { kept += 1; } });
    await failed.flush();
    failed.say({ id: 1, result: {} }); failed.say({ id: 3, result: { thread: { id: "T" } } }); failed.say({ id: 4, result: { turn: { id: "t" } } });
    failed.say({ method: "turn/completed", params: { threadId: "T", turn: { id: "t", status: "failed", error: { message: "x" } } } });
    await failed.flush();
    expect(failed.stdin.writableEnded).toBe(true);

    // 끝난 뒤에야 줄 파일에 남아 있던 말: 닿지 못했다고 적고 닫는다.
    const missed = harness();
    const events: Json[] = [];
    codexLive(missed.stdin, missed.stdout, input(null, "말"), (event) => events.push(event), () => [steer("늦은 말")], undefined, { onKeep: () => { kept += 1; } });
    await missed.flush();
    missed.say({ id: 1, result: {} }); missed.say({ id: 3, result: { thread: { id: "T" } } }); missed.say({ id: 4, result: { turn: { id: "t" } } });
    missed.say({ method: "turn/completed", params: { threadId: "T", turn: { id: "t", status: "completed" } } });
    await missed.flush();
    expect(events).toContainEqual({ type: "steer.failed", count: 1 });
    expect(missed.stdin.writableEnded).toBe(true);

    // 넘기지 않는 실행(지금까지의 방식)은 그대로 닫는다.
    const plain = harness();
    codexLive(plain.stdin, plain.stdout, input(null, "말"), () => {}, () => []);
    await plain.flush();
    plain.say({ id: 1, result: {} }); plain.say({ id: 3, result: { thread: { id: "T" } } }); plain.say({ id: 4, result: { turn: { id: "t" } } });
    plain.say({ method: "turn/completed", params: { threadId: "T", turn: { id: "t", status: "completed" } } });
    await plain.flush();
    expect(plain.stdin.writableEnded).toBe(true);
    expect(kept).toBe(0);
  });

  test("열어 둔 세션과 다른 세션을 이어 가려는 차례는 보내지 않고 실패로 닫는다", async () => {
    const h = harness();
    const events: Json[] = [];
    const reader = (await import("node:readline")).createInterface({ input: h.stdout });
    codexLive(h.stdin, h.stdout, input("다른 세션", "말"), (event) => events.push(event), () => [], undefined, { opened: { reader, threadId: "T1", seq: 12 }, onKeep: () => {} });
    await h.flush();
    expect(h.sent).toEqual([]);
    expect(events).toEqual([{ type: "turn.failed", error: { message: "이어 갈 세션이 열어 둔 세션과 다릅니다." } }]);
    expect(h.stdin.writableEnded).toBe(true);
  });
});

// 진짜 실행기·지킴이·어댑터·채팅 서비스를 잇고, 에이전트 CLI만 가짜 Codex app-server로 바꾼다.
const SHIM = [process.execPath, path.join(root, "src/index.ts"), "bot-run"];
const ENGINES = path.join(root, "tests/fixtures/native-bot/fake-engines.ts");

describe("워밍 지킴이", () => {
  let f: ReturnType<typeof fixture>;
  let store: NativeBotStore;
  let runner: BotRunner;
  let adapter: NativeBotAdapter;
  let chat: ChatService;
  let chats: ChatStore;
  let botsDirectory: string;
  let env: Record<string, string | undefined>;
  let logFile: string;
  let bot: NativeBot;
  const spawned = new Set<number>();

  function build(runnerOptions: Partial<BotRunnerOptions> = {}) {
    runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir, shimCommand: SHIM, tickMs: 40, idleMs: 100, saveMs: 0, staleMs: 5_000, graceMs: 300, beatMs: 150, env, warmIdleMs: 8_000, ...runnerOptions });
    chats = new ChatStore(f.db);
    adapter = new NativeBotAdapter({ store, runner, botsDirectory, chats, resolveCli: () => ({ path: process.execPath, prefix: [ENGINES] }), readVersion: async () => "9.8.7" });
    chat = new ChatService(chats, new BotRegistry([adapter]), path.join(f.dir, "chat-uploads"));
    runner.start();
  }
  const newBot = (extra: Partial<NativeBot> = {}) => store.create({
    name: "코덱스", description: "", engine: "codex", model: null, effort: null, level: "full", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true, ...extra,
  });
  const rested = (id: string) => until(() => { const thread = chats.thread(id); return thread && thread.state !== "working" ? thread : null; });
  const runOf = (threadId: string) => store.latestForThread(threadId)!;
  const dirOf = (run: BotRun) => runner.dir(run);
  const last = (id: string) => chats.messages(id).at(-1)!;
  /** 답에 적힌 `[pid:<CLI의 PID>/<그 프로세스가 받은 차례 수>]`. */
  const procOf = (text: string) => { const found = /\[pid:(\d+)\/(\d+)\]/.exec(text); if (!found) throw new Error(`pid가 없는 답: ${text}`); spawned.add(Number(found[1])); return { pid: Number(found[1]), turn: Number(found[2]) }; };
  const log = () => { try { return readFileSync(logFile, "utf8").split("\n").filter(Boolean); } catch { return []; } };
  const starts = () => log().filter((line) => line.startsWith("start ")).length;
  /** 그 말이 CLI에 실행된 횟수. 한 요청은 많아야 한 번 실행돼야 한다. */
  const ran = (text: string) => log().filter((line) => line.startsWith("turn ") && line.endsWith(text)).length;
  const journal = (run: BotRun) => readFileSync(path.join(dirOf(run), "out.jsonl"), "utf8");
  const warmDirs = () => { try { return readdirSync(path.join(botsDirectory, WARM_FOLDER)); } catch { return []; } };
  /** 그 채팅의 마지막 차례를 마치고 쉬는 지킴이. 앞서 죽은 지킴이가 남긴 자리와 헷갈리지 않게 마지막 실행으로 찾는다. */
  const idleLease = (threadId: string) => until(() => warmDirs().map((name) => ({ dir: path.join(botsDirectory, WARM_FOLDER, name), lease: readLease(path.join(botsDirectory, WARM_FOLDER, name)) })).find((item) => item.lease?.state === "idle" && item.lease.last === runOf(threadId).id));
  const begin = async (owner: NativeBot, text: string) => {
    const id = (await chat.start({ target: { adapterId: "native", targetId: nativeTargetId(owner.id) }, text, attachments: [] })).thread.id;
    await chat.settled();
    expect((await rested(id)).state).toBe("idle");
    return id;
  };
  const say = async (id: string, text: string) => {
    await chat.send(id, { text, attachments: [] });
    await chat.settled();
    return rested(id);
  };

  beforeEach(() => {
    f = fixture();
    store = new NativeBotStore(f.db);
    botsDirectory = path.join(f.dir, "bots");
    logFile = path.join(f.dir, "agent.log");
    env = { ...process.env, CODEX_HOME: path.join(f.dir, "personal"), FAKE_AGENT_SCENARIO: "ok", FAKE_AGENT_LOG: logFile };
    spawned.clear();
    bot = newBot();
    build();
  });

  afterEach(async () => {
    for (const run of store.liveRuns()) {
      const pids = readPids(dirOf(run));
      for (const pid of [pids.child, pids.shim, run.pid]) if (pid) killTree(pid);
    }
    for (const name of warmDirs()) { const lease = readLease(path.join(botsDirectory, WARM_FOLDER, name)); if (lease?.shim && alive(lease.shim)) killTree(lease.shim); if (lease?.child && alive(lease.child)) killTree(lease.child); }
    for (const pid of spawned) if (alive(pid)) killTree(pid);
    await chat.settled();
    chat.close();
    runner.close();
    await Bun.sleep(200);
    f.close();
  });

  test("이어지는 말은 같은 프로세스로 돌고, 차례마다 일지와 종료 기록이 따로 남는다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const first = runOf(id), one = procOf(last(id).text);
    expect(one.turn).toBe(1);
    expect(first).toMatchObject({ state: "done", resume: false });
    expect(log().some(line => line.startsWith("home " + path.join(f.dir, "local", "codex") + path.sep))).toBe(true);
    expect(readPids(dirOf(first)).warm).toBeTruthy();
    await idleLease(id);

    expect((await say(id, "둘째 말 #proc #stderr")).state).toBe("idle");
    const second = runOf(id), two = procOf(last(id).text);
    expect(two).toEqual({ pid: one.pid, turn: 2 });
    expect(second).toMatchObject({ state: "done", resume: true, sessionId: first.sessionId });
    expect(last(id).text).toStartWith("코덱스가 받은 말:");
    expect(last(id).text).toContain("둘째 말");

    expect((await say(id, "셋째 말 #proc")).state).toBe("idle");
    const third = runOf(id);
    expect(procOf(last(id).text)).toEqual({ pid: one.pid, turn: 3 });
    expect(starts()).toBe(1);
    for (const text of ["첫 말 #proc", "둘째 말 #proc #stderr", "셋째 말 #proc"]) expect(ran(text)).toBe(1);

    // 차례마다 제 폴더에 제 것만 적는다.
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    for (const run of [first, second, third]) for (const name of ["out.jsonl", "exit.json", "pids.json", "beat"]) expect(existsSync(path.join(dirOf(run), name))).toBe(true);
    expect(journal(first)).not.toContain(warmMarker());
    expect(journal(second)).toContain(warmMarker());
    expect(journal(first)).not.toContain("둘째 말");
    expect(journal(second)).not.toContain("첫 말");
    expect(journal(second)).not.toContain("셋째 말");
    expect(journal(third)).not.toContain("둘째 말");
    // CLI의 오류 출력도 그 차례의 파일로 간다.
    expect(readFileSync(path.join(dirOf(second), "err.txt"), "utf8")).toContain("오류 출력 2");
    expect(readFileSync(path.join(dirOf(first), "err.txt"), "utf8")).toBe("");
    expect(JSON.parse(readFileSync(path.join(dirOf(second), "exit.json"), "utf8"))).toMatchObject({ reason: "exit", code: 0 });
    // 쉬는 지킴이는 실행 자리를 차지하지 않는다.
    expect(store.liveRuns()).toEqual([]);
  }, 60_000);

  test("앞 차례의 늦은 글은 다음 차례의 답에 섞이지 않는다", async () => {
    const id = await begin(bot, "첫 말 #late2 #proc");
    const one = procOf(last(id).text);
    await idleLease(id);
    await say(id, "둘째 말 #proc");
    expect(procOf(last(id).text)).toEqual({ pid: one.pid, turn: 2 });
    expect(last(id).text).not.toContain("늦은 글");
    expect(journal(runOf(id))).not.toContain("늦은 글");
    expect(JSON.stringify(runOf(id).activity)).not.toContain("늦은 글");
  }, 60_000);

  test("꺼 두면(기본) 차례마다 새 프로세스로 돈다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({ warmIdleMs: 0 });
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    await say(id, "둘째 말 #proc");
    const two = procOf(last(id).text);
    expect(two.pid).not.toBe(one.pid);
    expect(two.turn).toBe(1);
    expect(starts()).toBe(2);
    expect(warmDirs()).toEqual([]);
    expect(readPids(dirOf(runOf(id))).warm).toBeUndefined();
  }, 60_000);

  test("지침이나 봇 설정이 바뀌면 쉬던 프로세스를 끝내고 새 프로세스로 돈다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    await idleLease(id);
    // 성격(SOUL.md)의 자율 영역(가르는 줄 아래)을 고치면 다음 차례에 작업 선호와 재사용 조건이 달라진다. 고정 영역은 파일에서 고쳐도 되돌아간다.
    appendFileSync(path.join(botsDirectory, bot.id, "SOUL.md"), `\n${SOUL_SELF_MARK}\n\n새 성격: 짧게 답한다.\n`, "utf8");
    await say(id, "둘째 말 #proc");
    const two = procOf(last(id).text);
    expect(two.pid).not.toBe(one.pid);
    expect(two.turn).toBe(1);
    expect(last(id).text).toContain("둘째 말");
    await until(() => !alive(one.pid));

    // 봇 설정(추론 강도)이 바뀌어도 같다.
    await idleLease(id);
    store.update(bot.id, { effort: "high" });
    await say(id, "셋째 말 #proc");
    const three = procOf(last(id).text);
    expect(three.pid).not.toBe(two.pid);
    await until(() => !alive(two.pid));
    for (const text of ["첫 말 #proc", "둘째 말 #proc", "셋째 말 #proc"]) expect(ran(text)).toBe(1);
  }, 60_000);

  test("같은 봇의 다른 채팅이나 폴더가 겹치는 다른 봇이 시작하면 쉬던 프로세스가 비키고, 새 차례는 기다리지 않는다", async () => {
    const shared = path.join(f.dir, "project");
    mkdirSync(shared, { recursive: true });
    const owner = newBot({ name: "주인", projectPaths: [shared] });
    const id = await begin(owner, "첫 말 #proc");
    const one = procOf(last(id).text);
    await idleLease(id);
    // 같은 프로젝트 폴더를 쓰는 다른 봇
    const other = newBot({ name: "이웃", projectPaths: [path.join(shared, "src")] });
    const startedAt = Date.now();
    const neighbor = await begin(other, "이웃의 말 #proc");
    expect(runOf(neighbor).startedAt! - startedAt).toBeLessThan(1_500);
    expect(procOf(last(neighbor).text).pid).not.toBe(one.pid);
    await until(() => !alive(one.pid));

    // 같은 봇의 다른 채팅
    const idle = await idleLease(neighbor);
    const two = procOf(last(neighbor).text);
    const second = await begin(other, "다른 채팅의 말 #proc");
    expect(procOf(last(second).text).pid).not.toBe(two.pid);
    await until(() => !alive(two.pid));
    expect(readLease(idle.dir)?.state ?? "closed").toBe("closed");

    // 폴더가 겹치지 않는 다른 봇의 차례(워밍 대상이 아닌 에이전트)는 쉬는 프로세스를 그대로 둔다.
    const kept = procOf(last(second).text);
    await idleLease(second);
    const apart = newBot({ name: "먼 봇", engine: "antigravity", projectPaths: [path.join(f.dir, "elsewhere")] });
    await begin(apart, "먼 봇의 말");
    await Bun.sleep(300);
    expect(alive(kept.pid)).toBe(true);
    await say(second, "이어서 #proc");
    expect(procOf(last(second).text)).toEqual({ pid: kept.pid, turn: 2 });

    // 쉬는 프로세스는 하나만 둔다. 겹치지 않는 Codex 봇이라도 그 봇이 쉬기 시작하면 앞서 쉬던 것은 끝난다.
    await idleLease(second);
    const far = newBot({ name: "먼 코덱스", projectPaths: [path.join(f.dir, "far")] });
    const farChat = await begin(far, "먼 코덱스의 말 #proc");
    const farProc = procOf(last(farChat).text);
    await until(() => !alive(kept.pid));
    expect(alive(farProc.pid)).toBe(true);
  }, 90_000);

  test("서버가 다시 뜨면 앞서 쉬던 프로세스는 다시 쓰지 않고 끝낸다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    await idleLease(id);
    await chat.settled(); chat.close(); runner.close();
    build();
    await until(() => !alive(one.pid));
    await say(id, "둘째 말 #proc");
    const two = procOf(last(id).text);
    expect(two.pid).not.toBe(one.pid);
    expect(two.turn).toBe(1);
    expect(runOf(id)).toMatchObject({ state: "done", resume: true });
    for (const text of ["첫 말 #proc", "둘째 말 #proc"]) expect(ran(text)).toBe(1);
  }, 60_000);

  test("서버가 꺼져 있어도 쉬는 시간이 지나면 지킴이가 CLI를 끝내고 제 자리를 치운다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({ warmIdleMs: 1_500 });
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    const shim = readPids(dirOf(runOf(id))).shim!;
    const idle = await idleLease(id);
    chat.close(); runner.close();
    expect(alive(one.pid)).toBe(true);
    await until(() => !alive(one.pid) && !alive(shim), 10_000);
    await until(() => !existsSync(idle.dir));
    expect(warmDirs()).toEqual([]);
    build({ warmIdleMs: 1_500 });
  }, 60_000);

  test("쉬는 동안 CLI가 끝났으면 다음 말은 새 프로세스로 돌아 답한다", async () => {
    const id = await begin(bot, "첫 말 #proc #die");
    const one = procOf(last(id).text);
    await until(() => !alive(one.pid));
    await say(id, "둘째 말 #proc");
    const two = procOf(last(id).text);
    expect(two.pid).not.toBe(one.pid);
    expect(last(id)).toMatchObject({ state: "done" });
    expect(last(id).text).toContain("둘째 말");
    expect(ran("둘째 말 #proc")).toBe(1);
  }, 60_000);

  test("넘겼는데 지킴이가 맡지 않으면 거둔 뒤에만 새 프로세스로 돌린다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    const idle = await idleLease(id);
    // 지킴이만 사라졌다. 쉰다는 표시와 beat는 아직 최근이라 실행기는 넘긴다.
    killTree(idle.lease!.shim);
    await until(() => !alive(idle.lease!.shim) && !alive(one.pid));
    await say(id, "둘째 말 #proc");
    const second = runOf(id);
    expect(second).toMatchObject({ state: "done", resume: true });
    expect(procOf(last(id).text).pid).not.toBe(one.pid);
    expect(offerState(idle.dir, second.id)).toBe("withdrawn");
    expect(journal(second)).not.toContain(warmMarker());
    expect(ran("둘째 말 #proc")).toBe(1);
  }, 60_000);

  test("지킴이가 CLI에 보내기 전에 돌려보내면 새 프로세스로 돌리고, 실행 폴더가 바뀌었다고 하면 돌리지 않는다", async () => {
    for (const reason of ["dead", "seal"] as const) {
      const owner = newBot({ name: reason });
      const id = await begin(owner, `첫 말 ${reason} #proc`);
      const one = procOf(last(id).text);
      const idle = await idleLease(id);
      killTree(idle.lease!.shim);
      await until(() => !alive(idle.lease!.shim) && !alive(one.pid));
      // 시험이 지킴이 노릇을 한다: 넘어온 실행을 맡고, 아무것도 보내지 않은 채 돌려보낸다.
      const worker = (async () => {
        const runId = await until(() => pendingOffers(idle.dir)[0]);
        expect(acceptOffer(idle.dir, runId)).not.toBeNull();
        await Bun.sleep(120);
        refuseOffer(idle.dir, runId, { reason });
      })();
      const settled = await say(id, `둘째 말 ${reason} #proc`);
      await worker;
      const second = runOf(id);
      if (reason === "dead") {
        expect(second).toMatchObject({ state: "done", resume: true });
        expect(procOf(last(id).text).turn).toBe(1);
        expect(ran(`둘째 말 ${reason} #proc`)).toBe(1);
      } else {
        expect(settled.state).not.toBe("working");
        expect(second.state).toBe("failed");
        expect(second.error).toContain("실행 폴더의 내용이 바뀌어");
        expect(ran(`둘째 말 ${reason} #proc`)).toBe(0);
      }
    }
  }, 90_000);

  test("지킴이가 맡은 뒤 소식이 끊기면 다시 보내지 않고 끊긴 것으로 마친다", async () => {
    await chat.settled(); chat.close(); runner.close();
    build({ staleMs: 1_500, graceMs: 200 });
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    const idle = await idleLease(id);
    killTree(idle.lease!.shim);
    await until(() => !alive(idle.lease!.shim) && !alive(one.pid));
    const worker = (async () => { const runId = await until(() => pendingOffers(idle.dir)[0]); expect(acceptOffer(idle.dir, runId)).not.toBeNull(); })();
    await say(id, "둘째 말 #proc");
    await worker;
    const second = runOf(id);
    expect(second.state).toBe("interrupted");
    expect(ran("둘째 말 #proc")).toBe(0);
    expect(starts()).toBe(1);
  }, 60_000);

  test("넘겨받아 도는 차례를 멈추면 그 프로세스가 끝나고, 다음 말은 새 프로세스로 돈다. 끝난 차례를 멈추려 해도 도는 차례는 다치지 않는다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const first = runOf(id), one = procOf(last(id).text);
    await idleLease(id);
    await chat.send(id, { text: "기다리는 말 #steer", attachments: [] });
    const second = await until(() => { const run = runOf(id); return run.id !== first.id && run.state === "running" && run.activity?.tools === 1 ? run : null; });
    expect(readPids(dirOf(second)).child).toBe(one.pid);
    // 앞 차례를 뒤늦게 끝내려는 시도: 그 지킴이는 이미 다른 차례를 돌고 있다.
    (runner as unknown as { kill: (entry: { run: BotRun; dir: string; spawnedAt: number }) => void }).kill({ run: first, dir: dirOf(first), spawnedAt: Date.now() });
    await Bun.sleep(200);
    expect(alive(one.pid)).toBe(true);
    expect(store.run(second.id)!.state).toBe("running");

    await chat.stop(id);
    await chat.settled();
    await rested(id);
    expect(store.run(second.id)!.state).toBe("stopped");
    await until(() => !alive(one.pid));
    await say(id, "셋째 말 #proc");
    const three = procOf(last(id).text);
    expect(three.pid).not.toBe(one.pid);
    expect(three.turn).toBe(1);
    expect(ran("셋째 말 #proc")).toBe(1);
  }, 60_000);

  test("실패로 끝난 차례 뒤에는 쉬지 않는다. 예약 실행은 대상이 아니다", async () => {
    const id = await begin(bot, "첫 말 #proc");
    const one = procOf(last(id).text);
    await idleLease(id);
    await say(id, "깨진 말 #broken");
    expect(runOf(id).state).toBe("failed");
    await until(() => !alive(one.pid));
    await until(() => warmDirs().length === 0);
    const spec = JSON.parse(readFileSync(path.join(dirOf(runOf(id)), "run.json"), "utf8")) as RunSpec;
    expect(spec.warm?.paths).toContain(path.join(botsDirectory, bot.id));
    // 예약·전달로 넣은 차례는 워밍 대상으로 적지 않는다.
    const scheduled = runner.enqueue({ bot, kind: "schedule", threadId: id, sessionId: "0c0de000-0000-4000-8000-000000000001", resume: true, plan: () => ({ command: process.execPath, cwd: f.dir, live: true, warm: { files: [], paths: [f.dir] }, attempts: [{ args: [ENGINES, "app-server"], text: JSON.stringify({ thread: { cwd: f.dir, approvalPolicy: "never", sandbox: "danger-full-access", threadId: "0c0de000-0000-4000-8000-000000000001" }, input: [{ type: "text", text: "예약 #proc", text_elements: [] }] }), sessionId: "0c0de000-0000-4000-8000-000000000001" }] }) });
    await until(() => { const run = store.run(scheduled.id); return run && !store.isLive(run) ? run : null; });
    expect(readPids(dirOf(scheduled)).warm).toBeUndefined();
  }, 60_000);
});
