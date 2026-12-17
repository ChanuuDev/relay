import { spawn } from "node:child_process";
import { readFileSync, statfsSync } from "node:fs";
import path from "node:path";
import { productionPaths } from "../environment";
import { LIMITS, noRoom, p95, slowerThan, Watch, type Limits, type Room } from "./policy";
import { Queue } from "./queue";
import { Job, launch, memory } from "./windows";

/*
 * 개발용 실행기. 빌드와 시험을 한 묶음으로 돌려 CPU·메모리 상한을 두고, 설치해 쓰는 Relay의 응답이 느려지면 이 작업만 쉬거나 멈춘다.
 * 운영 프로세스의 우선순위나 전원 설정은 바꾸지 않고, 느리다고 운영 서버를 다시 띄우지도 않는다.
 */

/** 이미 묶음 안이면 그대로 돌린다(npm run check 안의 npm test). */
export const INSIDE = "RELAY_DEV_RUN";
/** 부하 때문에 멈췄거나 시작하지 못했다(sysexits의 EX_TEMPFAIL). */
export const BUSY = 75;
export const guarded = () => process.platform === "win32" && !process.env[INSIDE] && !process.env.CI && process.env.RELAY_DEV_LIMIT !== "off";

export interface Kind { weight: number; resumable: boolean; need: number }
/** 명령으로 짐작한 작업의 성격. 시험은 제한 시간이 있어 세워 두면 실패하므로 CPU만 낮춘다. */
export function kindOf(command: string[]): Kind {
  const line = command.join(" ");
  if (/playwright|test:web|trial|compat|\bcheck\b|check:/.test(line)) return { weight: 3, resumable: false, need: 2 * 2 ** 30 };
  if (/\btest\b|vitest/.test(line)) return { weight: 2, resumable: false, need: 2 ** 30 };
  return { weight: 1, resumable: true, need: 3 * 2 ** 30 };
}

const room = (): Room => { const disk = statfsSync(process.cwd()); return { ...memory(), diskTotal: disk.blocks * disk.bsize, diskFree: disk.bavail * disk.bsize }; };
/** 설치해 쓰는 Relay의 상태 주소. 읽기만 한다. */
function watched(): string {
  if (process.env.RELAY_DEV_WATCH) return process.env.RELAY_DEV_WATCH;
  let port = 7474;
  try { const value = (JSON.parse(readFileSync(path.join(productionPaths().data, "config.json"), "utf8").replace(/^﻿/, "")) as { webPort?: unknown }).webPort; if (Number.isInteger(value)) port = value as number; } catch { /* 기본 포트 */ }
  return `http://127.0.0.1:${port}/api/v1/health`;
}
const PATIENCE = 2000;
/** 응답에 걸린 시간(밀리초). 받지 못하고 제한 시간을 넘기면 그 시간, 아예 떠 있지 않으면 null. */
async function respond(url: string): Promise<number | null> {
  const from = performance.now();
  try { const response = await fetch(url, { signal: AbortSignal.timeout(PATIENCE), redirect: "error" }); await response.arrayBuffer(); return performance.now() - from; }
  catch (error) { return (error as Error).name === "TimeoutError" ? PATIENCE : null; }
}
async function baseline(url: string, samples = LIMITS.samples): Promise<number | null> {
  const values: number[] = [];
  for (let index = 0; index < samples; index++) {
    const value = await respond(url);
    if (value === null) return null;
    values.push(value); await Bun.sleep(40);
  }
  return p95(values);
}

const note = (text: string) => console.error(`[개발 실행기] ${text}`);
const spell = (value: number) => value >= 60_000 ? `${Math.round(value / 60_000)}분` : `${value / 1000}초`;
const ms = (value: number) => `${Math.round(value)}ms`;
/** 다른 명령에 물려줄 환경. 동시에 도는 수도 적게 시작한다. */
const childEnv = (extra: Record<string, string | undefined>) => ({ ...process.env, [INSIDE]: String(process.pid), RELAY_TEST_WORKERS: process.env.RELAY_TEST_WORKERS || "1", CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "2", ...extra });

export interface RunOptions extends Partial<Kind> { label?: string; desktop?: string; env?: Record<string, string | undefined>; queue?: Queue;
  /** 시험이 시간을 줄여 볼 때만 준다. */
  limits?: Partial<Limits> }
/** 명령을 차례를 기다려 묶음 안에서 돌리고 종료 코드를 돌려준다. */
export async function runGuarded(command: string[], options: RunOptions = {}): Promise<number> {
  const limits: Limits = { ...LIMITS, ...options.limits }, kind = { ...kindOf(command), ...options }, label = options.label ?? command.join(" ").slice(0, 80), queue = options.queue ?? new Queue();
  const past = queue.stopped().find((item) => item.label === label);
  if (past && past.count >= limits.strikes && process.env.RELAY_DEV_FORCE !== "1") {
    note(`「${label}」은 부하 때문에 ${past.count}번 멈췄습니다(${past.reason}). 이 PC에서 되풀이하지 말고 다른 PC나 CI에서 돌리세요. 그래도 돌리려면 RELAY_DEV_FORCE=1을 주세요.`);
    return BUSY;
  }
  const limit = Math.min(100, Math.max(5, Number(process.env.RELAY_DEV_CPU) || limits.cpu)), url = watched();
  for (;;) {
    let release: () => void;
    try { release = await queue.take(label, kind.weight, { ready: () => noRoom(room(), kind.need), say: (reason) => note(`기다립니다. ${reason}`) }); }
    catch (error) { note((error as Error).message); return BUSY; }
    const base = await baseline(url, limits.samples), watch = new Watch(base, limits), total = memory().memoryTotal;
    const job = new Job(limit, total * limits.memory), from = Date.now();
    let cancelled = "";
    try {
      const child = launch(command, { job, desktop: options.desktop, env: childEnv(options.env ?? {}) });
      let done = false;
      const exited = child.exited.then((code) => { done = true; return code; });
      const guard = (async () => {
        while (!done) {
          await Promise.race([exited, Bun.sleep(limits.window / limits.samples * 0.95)]);
          if (done) break;
          const state = memory(), sample = base === null ? null : await respond(url);
          const order = watch.step(Date.now(), sample, state.memoryFree / state.memoryTotal);
          const why = () => base === null || watch.last === null || watch.last <= slowerThan(base) ? "남은 메모리가 적습니다" : `쓰던 Relay의 응답이 ${ms(base)}에서 ${ms(watch.last)}로 느려졌습니다`;
          if (order === "ease") { if (kind.resumable) job.pause(); else job.cpu(limits.eased); note(`${why()}. ${kind.resumable ? "이 작업을 잠시 세웁니다." : `CPU를 ${limits.eased}%로 낮춥니다.`}`); }
          else if (order === "resume") { if (kind.resumable) job.resume(); else job.cpu(limit); note(`${spell(limits.stable)} 동안 괜찮아 이어서 합니다.`); }
          else if (order === "cancel") { cancelled = why(); note(`${cancelled}. 이 작업을 멈춥니다. 쓰던 Relay는 그대로 둡니다.`); job.stop(BUSY); }
        }
      })();
      const code = await exited;
      await guard;
      const used = job.usage(), seconds = (Date.now() - from) / 1000;
      note(`${seconds.toFixed(0)}초 · CPU 평균 ${(used.cpu / 10 / seconds / navigator.hardwareConcurrency).toFixed(1)}%(상한 ${limit}%) · 메모리 최대 ${(used.memory / 2 ** 30).toFixed(1)}GB(상한 ${(total * limits.memory / 2 ** 30).toFixed(0)}GB)${base === null ? " · 쓰는 Relay가 꺼져 있어 응답은 재지 않았습니다" : ` · 쓰던 Relay 응답 ${ms(base)}${watch.last === null ? "" : ` → ${ms(watch.last)}`}`}`);
      if (!cancelled) { queue.forgive(label); return code; }
    } catch (error) { note((error as Error).message); return 1; }
    finally { job.stop(); job.close(); release(); }
    if (queue.strike(label, cancelled) >= limits.strikes) { note(`같은 작업이 ${limits.strikes}번 멈춰 더 되풀이하지 않습니다. 다른 PC나 CI에서 돌리세요.`); return BUSY; }
    await calm(url, base, limits);
  }
}
/** 부하가 걷힌 뒤 2분 동안 괜찮을 때까지 기다린다. */
async function calm(url: string, base: number | null, limits: Limits) {
  note(`부하가 걷히고 ${spell(limits.stable)} 동안 괜찮으면 한 번 더 합니다.`);
  for (let since = Date.now(); Date.now() - since < limits.stable;) {
    const state = memory(), now = base === null ? null : await baseline(url, limits.samples);
    if (state.memoryFree < state.memoryTotal * LIMITS.freeMemory || (base !== null && now !== null && now > slowerThan(base))) since = Date.now();
    await Bun.sleep(limits.window / limits.samples);
  }
}

// 빈칸이나 한글이 든 인자(-g "메모 그래프")는 따옴표로 묶어 넘긴다.
const quote = (value: string) => (/^[\w@%+=:,./\\-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`);
/** 명령을 그대로 돌린다. Windows의 npm·playwright는 .cmd라 셸을 거쳐야 하고, cmd는 명령 이름의 /를 옵션으로 읽으므로 실행 파일 경로만 \로 바꾼다. */
export function runPlain(command: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const child = process.platform === "win32"
    ? spawn([command[0]!.replace(/\//g, "\\"), ...command.slice(1)].map(quote).join(" "), { stdio: "inherit", shell: true, env })
    : spawn(command[0]!, command.slice(1), { stdio: "inherit", env });
  return new Promise((resolve) => { child.on("error", (error) => { console.error(String(error)); resolve(1); }); child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0))); });
}
