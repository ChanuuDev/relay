import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIMITS, noRoom, p95, slowerThan, Watch } from "../src/load/policy";
import { Queue } from "../src/load/queue";
import { pour } from "../src/load/pour";
import { BUSY, kindOf, runGuarded } from "../src/load/run";
import { Job, launch } from "../src/load/windows";
import { processInfo } from "../src/process-info";
import { cleanup, root, temporary } from "./helpers";

/* 개발 작업의 부하 제어. 규칙은 시계를 넣어 보고, 상한은 진짜 프로세스로 잰다. 쓰는 Relay 대신 여기서 띄운 서버의 응답을 본다. */
const windows = process.platform === "win32", gb = 2 ** 30;
let dir: string;
const saved = { ...process.env };
beforeEach(() => { dir = temporary(); process.env.RELAY_DEV_ROOT = path.join(dir, "dev"); for (const name of ["RELAY_DEV_FORCE", "RELAY_DEV_CPU"]) delete process.env[name]; });
afterEach(() => { for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]; Object.assign(process.env, saved); cleanup(dir); });
const script = (name: string, body: string) => { const file = path.join(dir, name); writeFileSync(file, body); return file; };

test("갓 받은 소스의 첫 빌드도 감싼다: 빌드해야 생기는 패키지를 부르지 않는다", async () => {
  const built = await Bun.build({ entrypoints: ["scripts/dev-run.ts", "scripts/full-speed.ts"].map((file) => path.join(root, file)), target: "bun", packages: "external" });
  expect(built.outputs.length).toBe(2);
  for (const output of built.outputs) expect(await output.text()).not.toContain("@relay/");
});

test("남은 메모리 20%, 작업 공간을 뺀 디스크 15%보다 적으면 시작하지 않는다", () => {
  const room = { memoryTotal: 64 * gb, memoryFree: 13 * gb, diskTotal: 1000 * gb, diskFree: 153 * gb };
  expect(noRoom(room, 2 * gb)).toBeNull();
  expect(noRoom(room, 4 * gb)).toContain("디스크");
  expect(noRoom({ ...room, memoryFree: 12 * gb })).toContain("메모리");
});

test("두 구간을 잇따라 느려지면 쉬고, 더 느리면 멈추고, 2분 괜찮으면 잇는다", () => {
  expect(p95(Array.from({ length: 100 }, (_, index) => index + 1))).toBe(95);
  expect([slowerThan(10), slowerThan(1000)]).toEqual([60, 1200]);
  const run = (watch: Watch) => { let at = 0; return (minutes: number, value: number | null, free = 0.5) => { const orders: string[] = []; for (const end = at + minutes * LIMITS.window; at < end;) { at += LIMITS.window / LIMITS.samples; const order = watch.step(at, value, free); if (order) orders.push(order); } return orders; }; };
  const step = run(new Watch(10));
  expect(step(3, 40)).toEqual([]);
  expect(step(1.1, 200)).toEqual([]);
  expect(step(3, 40)).toEqual([]);           // 한 구간만 느린 것은 넘긴다
  expect(step(2.2, 200)).toEqual(["ease"]);
  expect(step(1.1, 20)).toEqual([]);
  expect(step(2, 20)).toEqual(["resume"]);
  expect(step(4.4, 200)).toEqual(["ease", "cancel"]);
  // 기준이 없으면 응답으로는 판정하지 않고, 메모리가 바닥나면 쉰다.
  const blind = run(new Watch(null));
  expect(blind(5, null)).toEqual([]);
  expect(blind(2.2, null, 0.05)).toEqual(["ease"]);
});

test("시험은 세우지 않고 느리게, 빌드는 세운다", () => {
  expect(kindOf(["npm", "run", "build:steps"])).toMatchObject({ weight: 1, resumable: true });
  expect(kindOf(["playwright", "test"])).toMatchObject({ weight: 3, resumable: false });
  expect(kindOf(["bun", "test", "./tests/a.test.ts"])).toMatchObject({ weight: 2, resumable: false });
});

test("큰 파일은 정한 속도로 조금씩 옮기고, 그만두면 쓰다 만 파일을 남기지 않는다", async () => {
  const from = path.join(dir, "big"), to = path.join(dir, "out", "big"), bytes = new Uint8Array(12 * 2 ** 20).map((_, index) => index % 251);
  writeFileSync(from, bytes);
  const at = performance.now(), seen: number[] = [];
  const done = await pour(from, to, { perSecond: 24 * 2 ** 20, progress: (size) => seen.push(size) });
  expect(performance.now() - at).toBeGreaterThan(400);
  expect(done).toEqual({ size: bytes.length, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") });
  expect(seen).toHaveLength(3);
  const stop = new AbortController();
  await expect(pour(new Blob([bytes]).stream() as ReadableStream<Uint8Array>, `${to}.part`, { perSecond: 24 * 2 ** 20, signal: stop.signal, progress: () => stop.abort() })).rejects.toThrow();
  expect(existsSync(`${to}.part`)).toBe(false);
});

test("무거운 작업은 한 번에 하나이고, 가벼운 것부터 차례가 온다", async () => {
  const queue = new Queue(), order: string[] = [], said: string[] = [];
  try {
    const first = await queue.take("빌드", 1);
    const rest = [["화면 시험", 3], ["단위 시험", 2], ["복원", 1]].map(async ([label, weight]) => {
      const release = await queue.take(label as string, weight as number, { pollMs: 20, say: (reason) => said.push(reason) });
      order.push(label as string); expect(queue.list().filter((turn) => turn.running)).toHaveLength(1);
      await Bun.sleep(40); release();
    });
    await Bun.sleep(80);
    expect(order).toEqual([]); expect(said[0]).toContain("도는 중입니다: 빌드");
    first(); await Promise.all(rest);
    expect(order).toEqual(["복원", "단위 시험", "화면 시험"]);
    await expect(queue.take("못 하는 일", 1, { ready: () => "자리가 없습니다.", waitMs: 50, pollMs: 20 })).rejects.toThrow("자리가 없습니다");
    expect(queue.list()).toEqual([]);
    // 죽은 프로세스가 잡고 있던 자리는 남지 않는다.
    const dead = Bun.spawn([process.execPath, "-e", `const { Queue } = await import(${JSON.stringify(path.join(root, "src/load/queue.ts").replace(/\\/g, "/"))}); await new Queue().take("죽을 일", 1); console.log("held"); await Bun.sleep(60000);`], { stdout: "pipe", env: { ...process.env } });
    await dead.stdout.getReader().read();
    expect(queue.list().map((turn) => turn.label)).toEqual(["죽을 일"]);
    dead.kill(9); await dead.exited;
    (await queue.take("다음 일", 1, { waitMs: 3000, pollMs: 20 }))();
  } finally { queue.close(); }
}, 30_000);

test.skipIf(!windows)("CPU를 다 쓰는 프로세스를 여럿 띄워도 상한을 넘지 않고, 세우면 멈춘다", async () => {
  const busy = script("busy.ts", "const end = Date.now() + 60000; while (Date.now() < end);");
  const spawner = script("spawner.ts", `for (let i = 0; i < ${navigator.hardwareConcurrency}; i++) Bun.spawn([process.execPath, ${JSON.stringify(busy)}], { stdio: ["ignore", "ignore", "ignore"] }); await Bun.sleep(60000);`);
  const job = new Job(10, 4 * gb);
  try {
    const child = launch([process.execPath, spawner], { job, env: { ...process.env } });
    while (job.usage().processes < navigator.hardwareConcurrency) await Bun.sleep(50);
    const share = async (wait: number) => { const from = job.usage().cpu, at = performance.now(); await Bun.sleep(wait); return (job.usage().cpu - from) / (performance.now() - at) / navigator.hardwareConcurrency * 100; };
    const used = await share(3000);
    expect(used).toBeGreaterThan(1); expect(used).toBeLessThan(13);
    job.pause(); await Bun.sleep(200);
    expect(await share(800)).toBeLessThan(0.5);
    job.resume();
    expect(await share(1500)).toBeGreaterThan(1);
    job.stop(7); expect(await child.exited).toBe(7);
  } finally { job.stop(); job.close(); }
}, 30_000);

test.skipIf(!windows)("메모리 상한을 넘는 할당은 그 작업만 실패한다", async () => {
  const greedy = script("greedy.ts", "const held = []; try { for (let i = 0; i < 40; i++) held.push(new Uint8Array(50 * 2 ** 20).fill(1)); } catch { process.exit(9); } process.exit(0);");
  const job = new Job(25, 0.6 * gb);
  try { expect(await launch([process.execPath, greedy], { job, env: { ...process.env } }).exited).not.toBe(0); expect(job.usage().memory).toBeLessThan(0.8 * gb); }
  finally { job.stop(); job.close(); }
}, 30_000);

test.skipIf(!windows)("실행기가 죽으면 그 아래에서 떨어져 나간 프로세스도 끝난다", async () => {
  const pidFile = path.join(dir, "pid"), loose = script("loose.ts", `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); await Bun.sleep(60000);`);
  const parent = script("parent.ts", `import { spawn } from "node:child_process"; spawn(process.execPath, [${JSON.stringify(loose)}], { detached: true, stdio: "ignore" }).unref(); await Bun.sleep(60000);`);
  const env = { ...process.env }; delete env.RELAY_DEV_RUN; delete env.CI; env.RELAY_DEV_WATCH = "http://127.0.0.1:1/";
  const runner = Bun.spawn([process.execPath, path.join(root, "scripts", "dev-run.ts"), process.execPath, parent], { env, stdout: "ignore", stderr: "ignore" });
  while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8")) await Bun.sleep(50);
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(processInfo(pid)).not.toBeNull();
  runner.kill(9); await runner.exited;
  for (let left = 50; processInfo(pid) && left; left--) await Bun.sleep(50);
  expect(processInfo(pid)).toBeNull();
}, 30_000);

test.skipIf(!windows)("쓰던 Relay가 느려지면 이 작업만 쉬고 멈추며, 두 번 되풀이되면 더 하지 않는다", async () => {
  let delay = 0, asked = 0, runs = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => { if (new URL(request.url).pathname === "/run") { runs++; delay = 120; return new Response(); } asked++; if (delay) await Bun.sleep(delay); return new Response("ok"); } });
  process.env.RELAY_DEV_WATCH = `http://127.0.0.1:${server.port}/`;
  const work = script("work.ts", `await fetch("http://127.0.0.1:${server.port}/run"); await Bun.sleep(60000);`);
  const queue = new Queue(), limits = { window: 400, samples: 4, stable: 300 }, options = { label: "느린 일", queue, limits, resumable: true };
  const settle = setInterval(() => { if (queue.stopped()[0]?.count === 1 && !queue.list().length) delay = 0; }, 30);
  try {
    expect(await runGuarded([process.execPath, work], options)).toBe(BUSY);
    expect(runs).toBe(2); expect(asked).toBeGreaterThan(20);
    expect(queue.stopped()).toEqual([expect.objectContaining({ label: "느린 일", count: 2 })]);
    expect(queue.list()).toEqual([]);
    // 다시 불러도 시작하지 않는다. 억지로 돌려 끝나면 기록을 지운다.
    expect(await runGuarded([process.execPath, work], options)).toBe(BUSY); expect(runs).toBe(2);
    clearInterval(settle); delay = 0; process.env.RELAY_DEV_FORCE = "1";
    expect(await runGuarded([process.execPath, "-e", "process.exit(3)"], options)).toBe(3);
    expect(queue.stopped()).toEqual([]);
  } finally { clearInterval(settle); queue.close(); await server.stop(true); }
}, 60_000);
