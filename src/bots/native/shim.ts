import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeFileSync, appendFileSync, fstatSync } from "node:fs";
import path from "node:path";

/**
 * 지킴이: 봇의 한 차례를 지키는 작은 프로세스(`relay bot-run <실행 폴더>`).
 *
 * Relay 서버는 에이전트 CLI를 직접 띄우지 않고 지킴이를 분리해 띄운다. 지킴이가 CLI를 자식으로 띄우고 끝까지 지킨다.
 * - 서버가 꺼지거나 다시 떠도(`relay web --reload`) 차례는 끊기지 않는다. 주고받는 것은 실행 폴더의 파일뿐이다.
 * - 서버가 꺼져 있어도 시간 제한이 듣는다. 넘으면 지킴이가 CLI와 그 자식을 끝낸다.
 * - 2초마다 `beat`를 새로 쓴다. 서버는 이 파일이 최근일 때만 차례가 살아 있다고 본다(PID는 다른 프로세스에 다시 쓰일 수 있다).
 * - 끝나면 종료 코드와 까닭을 `exit.json`에 남긴다.
 * - 이어 가려던 세션이 없어 바로 끝났으면 준비해 둔 둘째 시도(새 세션)로 한 번 더 돌린다.
 *
 * 환경 변수는 파일에 적지 않는다. 서버가 정리해 넘긴 환경을 그대로 물려받아 CLI에 넘긴다.
 */

export const RUN_FILE = "run.json";
export const OUT_FILE = "out.jsonl";
export const ERR_FILE = "err.txt";
export const BEAT_FILE = "beat";
export const EXIT_FILE = "exit.json";
export const PIDS_FILE = "pids.json";

/** 한 번의 시도: 넘길 인자와, 표준 입력으로 줄 글이 든 파일 이름. */
export type RunAttempt = { args: string[]; stdin: string; sessionId: string };

export type RunSpec = {
  /** 에이전트 CLI의 실행 파일. */
  command: string;
  /** 작업 폴더(봇의 집 폴더). */
  cwd: string;
  limitMs: number;
  /** 첫째가 본래 시도, 둘째는 세션이 없을 때의 새 세션 시도다. */
  attempts: RunAttempt[];
  beatMs?: number;
};

export type RunExit = {
  /** exit: CLI가 스스로 끝남 · timeout: 시간 제한으로 끝냄 · spawn_failed: 띄우지 못함 */
  reason: "exit" | "timeout" | "spawn_failed";
  code: number | null;
  error?: string;
  endedAt: number;
};

/** 둘째 시도를 시작한다는 표시 줄. 실행기는 이 줄을 보면 앞의 시도에서 읽은 것을 버린다. */
export const retryMarker = (sessionId: string) => JSON.stringify({ type: "relay_retry", reason: "session_missing", session_id: sessionId });

export function readRunSpec(dir: string): RunSpec {
  const spec = JSON.parse(readFileSync(path.join(dir, RUN_FILE), "utf8")) as RunSpec;
  if (typeof spec.command !== "string" || typeof spec.cwd !== "string" || !Array.isArray(spec.attempts) || !spec.attempts.length) throw new Error("run.json 형식이 아닙니다.");
  return spec;
}

/** 프로세스와 그 자식들을 끝낸다. Windows는 `taskkill /T`로, 그 밖에는 프로세스 묶음에 신호를 보낸다. */
export function killTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { /* 묶음이 없으면 프로세스만 */ }
  try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝났다 */ }
}

/** 파일 끝의 몇 바이트를 글로 읽는다. */
export function tailText(file: string, bytes = 4_096): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } catch { return ""; } finally { if (fd !== undefined) closeSync(fd); }
}

type Ended = { code: number | null; timedOut: boolean; error?: string };

function runAttempt(dir: string, spec: RunSpec, attempt: RunAttempt, deadline: number, onChild: (pid: number) => void): Promise<Ended> {
  return new Promise((resolve) => {
    let input: number | undefined; let output: number | undefined; let errors: number | undefined;
    const closeAll = () => { for (const fd of [input, output, errors]) if (fd !== undefined) { try { closeSync(fd); } catch { /* 이미 닫혔다 */ } } };
    try {
      input = openSync(path.join(dir, attempt.stdin), "r");
      // 덧붙여 연다. 둘째 시도의 줄이 첫째 시도의 줄 뒤에 이어진다.
      output = openSync(path.join(dir, OUT_FILE), "a");
      errors = openSync(path.join(dir, ERR_FILE), "a");
    } catch (error) { closeAll(); resolve({ code: null, timedOut: false, error: (error as Error).message }); return; }
    let done = false;
    const finish = (ended: Ended) => { if (done) return; done = true; clearTimeout(timer); closeAll(); resolve(ended); };
    // Windows 밖에서는 자식을 제 프로세스 묶음의 머리로 띄워, 시간 제한 때 그 묶음만 끝낼 수 있게 한다.
    const child = spawn(spec.command, attempt.args, { cwd: spec.cwd, stdio: [input, output, errors], windowsHide: true, detached: process.platform !== "win32" });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; if (child.pid) killTree(child.pid); }, Math.max(0, deadline - Date.now()));
    child.once("error", (error) => finish({ code: null, timedOut, error: error.message }));
    child.once("exit", (code) => finish({ code, timedOut }));
    if (child.pid) onChild(child.pid);
  });
}

/** 지킴이의 본체. 실행 폴더의 `run.json`대로 CLI를 돌리고 `exit.json`을 남긴다. 돌려주는 값은 지킴이 자신의 종료 코드다. */
export async function runShim(dir: string): Promise<number> {
  const beatFile = path.join(dir, BEAT_FILE);
  const exitFile = path.join(dir, EXIT_FILE);
  const beat = () => { try { writeFileSync(beatFile, String(Date.now())); } catch { /* 폴더가 지워졌다 */ } };
  const leave = (exit: RunExit) => { try { writeFileSync(exitFile, JSON.stringify(exit)); } catch { /* 폴더가 지워졌다 */ } };
  beat();
  let spec: RunSpec;
  try { spec = readRunSpec(dir); } catch (error) { leave({ reason: "spawn_failed", code: null, error: (error as Error).message, endedAt: Date.now() }); return 1; }
  if (existsSync(exitFile)) return 0;
  const timer = setInterval(beat, Math.max(50, spec.beatMs ?? 2_000));
  const deadline = Date.now() + Math.max(1_000, spec.limitMs);
  let ended: Ended = { code: null, timedOut: false };
  try {
    for (const [index, attempt] of spec.attempts.slice(0, 2).entries()) {
      if (index > 0) appendFileSync(path.join(dir, OUT_FILE), `${retryMarker(attempt.sessionId)}\n`);
      ended = await runAttempt(dir, spec, attempt, deadline, (pid) => {
        try { writeFileSync(path.join(dir, PIDS_FILE), JSON.stringify({ shim: process.pid, child: pid })); } catch { /* 알려 주지 못해도 돈다 */ }
      });
      const missing = !ended.timedOut && !ended.error && ended.code !== 0 && /resume_target_not_found|No conversation found with session ID/.test(tailText(path.join(dir, OUT_FILE)));
      if (!(index === 0 && missing && spec.attempts.length > 1)) break;
    }
  } finally { clearInterval(timer); }
  leave(ended.error
    ? { reason: "spawn_failed", code: null, error: ended.error, endedAt: Date.now() }
    : { reason: ended.timedOut ? "timeout" : "exit", code: ended.code, endedAt: Date.now() });
  return 0;
}

/** 지킴이가 살아 있다고 볼 만큼 `beat`가 최근인지. */
export function beatAge(dir: string, now = Date.now()): number | null {
  try {
    const written = Number(readFileSync(path.join(dir, BEAT_FILE), "utf8"));
    return now - (Number.isFinite(written) && written > 0 ? written : statSync(path.join(dir, BEAT_FILE)).mtimeMs);
  } catch { return null; }
}

export function readExit(dir: string): RunExit | null {
  try { return JSON.parse(readFileSync(path.join(dir, EXIT_FILE), "utf8")) as RunExit; } catch { return null; }
}

export function readPids(dir: string): { shim?: number; child?: number } {
  try { return JSON.parse(readFileSync(path.join(dir, PIDS_FILE), "utf8")) as { shim?: number; child?: number }; } catch { return {}; }
}
