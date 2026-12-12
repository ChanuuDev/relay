import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NativeBotInput } from "@relay/core";
import { BotRunner } from "../src/bots/native/runner";
import { DeviceBotStore } from "../src/bots/native/device-store";
import { DeviceFiles } from "../src/chat/device-files";
import { cleanup, root, temporary } from "./helpers";

const INPUT: NativeBotInput = { name: "조수", description: "", engine: "claude", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true };
let dir: string;
beforeEach(() => { dir = temporary(); });
afterEach(() => cleanup(dir));

describe("이 PC의 봇 저장소(local/bots.json)", () => {
  test("두 프로세스가 함께 고쳐도 서로의 것을 지우지 않는다", async () => {
    const script = `import { DeviceBotStore } from ${JSON.stringify(path.join(root, "src/bots/native/device-store.ts"))};
      const store = new DeviceBotStore(${JSON.stringify(dir)}); for (let i = 0; i < 15; i += 1) store.create({ ...${JSON.stringify(INPUT)}, name: process.argv[1] + i });`;
    const children = ["가", "나", "다"].map((name) => Bun.spawn([process.execPath, "-e", script, name], { stdout: "ignore", stderr: "pipe", windowsHide: true }));
    for (const child of children) expect(await child.exited, await new Response(child.stderr).text()).toBe(0);
    expect(new Set(new DeviceBotStore(dir).bots().map((bot) => bot.name)).size).toBe(45);
    expect(existsSync(path.join(dir, "local", "bots.lock"))).toBe(false);
  }, 30_000);

  test("죽은 프로세스가 남긴 잠금은 걷고 이어 쓴다. 에이전트는 바꾸지 못하고, 봇을 지우면 예약도 지운다", () => {
    const store = new DeviceBotStore(dir);
    const bot = store.create(INPUT);
    const lock = path.join(dir, "local", "bots.lock");
    mkdirSync(lock);
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    expect(store.update(bot.id, { name: "새 이름", engine: "codex" })).toMatchObject({ name: "새 이름", engine: "claude" });
    store.createSchedule(bot.id, { title: "아침", text: "점검", rule: { kind: "daily", time: "09:00", days: [] }, keep: false, enabled: true });
    expect(store.schedules()).toHaveLength(1);
    expect(store.remove(bot.id)).toBe(true);
    expect([store.bots(), store.schedules()]).toEqual([[], []]);
  });

  test("깨진 봇 파일을 빈 목록으로 덮어쓰지 않는다", () => {
    const store = new DeviceBotStore(dir);
    store.create(INPUT);
    const file = path.join(dir, "local", "bots.json");
    writeFileSync(file, "{ 깨진 글");
    expect(() => new DeviceBotStore(dir).create(INPUT)).toThrow("읽을 수 없습니다");
    expect(readFileSync(file, "utf8")).toBe("{ 깨진 글");
  });

  test("다른 프로세스가 멈춘 실행을 알아보고, 끝난 실행은 다시 줄 세우지 않는다", () => {
    const store = new DeviceBotStore(dir), bot = store.create(INPUT);
    const run = store.createRun({ bot, botId: bot.id, sessionId: "s", resume: false, limitMs: 1_000 });
    expect(new DeviceBotStore(dir).updateRun(run.id, { state: "stopped", endedAt: 1 })?.state).toBe("stopped");
    expect(store.run(run.id)?.state).toBe("stopped");
    expect(store.claimRun(run.id, 2)).toBe(false);
    expect(store.liveRuns()).toEqual([]);
  });
});

test("허가를 받기 전에는 CLI를 띄우지 않고, 거절하면 그 까닭으로 끝낸다", async () => {
  const store = new DeviceBotStore(dir), bot = store.create(INPUT);
  let verdict: "wait" | { refuse: string } = "wait", asked = 0;
  const runner = new BotRunner({ store, botsDirectory: path.join(dir, "bots"), dataDirectory: dir, tickMs: 20, approve: () => { asked += 1; return verdict; }, shimCommand: [process.execPath, "-e", "process.exit(9)"] });
  runner.start();
  const run = runner.enqueue({ bot, sessionId: "s", resume: false, plan: () => ({ command: "없는-명령", cwd: dir, attempts: [{ args: [], text: "하나", sessionId: "s" }] }) });
  await Bun.sleep(150);
  expect(asked).toBeGreaterThan(0);
  expect(store.run(run.id)).toMatchObject({ state: "queued", pid: null });
  verdict = { refuse: "저장소가 허가하지 않았습니다." };
  runner.wake();
  await Bun.sleep(150);
  expect(store.run(run.id)).toMatchObject({ pid: null, error: "저장소가 허가하지 않았습니다." });
  expect(["failed", "stopped"]).toContain(store.run(run.id)!.state);
  runner.close();
});

test("중앙에 보내는 첨부에는 경로 대신 이 PC만 아는 열쇠가 들어가고, 이 PC에서만 다시 풀린다", () => {
  const file = path.join(dir, "비밀 폴더", "메모.txt");
  mkdirSync(path.dirname(file)); writeFileSync(file, "내용");
  const here = new DeviceFiles(dir, "dev_here", false);
  const [hidden] = here.hide([{ kind: "file", name: "메모.txt", path: file }]);
  expect(hidden!.path).toStartWith("relay-device://dev_here/");
  expect(JSON.stringify(hidden)).not.toContain("비밀 폴더");
  expect(new DeviceFiles(dir, "dev_here", false).show([hidden!])[0]!.path).toBe(file);
  const other = temporary();
  try {
    const opened = new DeviceFiles(other, "dev_other", false).open([hidden!]);
    expect(opened.missing).toEqual(["메모.txt"]);
  } finally { cleanup(other); }
  expect(new DeviceFiles(dir, "dev_here", true).hide([{ kind: "file", name: "메모.txt", path: file }])[0]!.path).toBe(file);
});
