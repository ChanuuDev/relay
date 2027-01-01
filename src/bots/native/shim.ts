import { antigravityAcp, type AcpOutcome } from "./antigravity-acp";
import { workerImages } from "./tool-images";
import { prepareAgentHome, type AgentHome } from "./agent-homes";
import { unconsumedSteeringCount } from "./antigravity-live";
import { AskDesk, parseAnswerLine, type RunAsks } from "./asks";
import { claudeLive } from "./claude-live";
import { noticeResult } from "./claude.engine";
import { codexLive, type CodexKept } from "./codex-live";
import { acceptOffer, beatWarm, clearOffer, evicted, evictOtherIdle, leaveWarm, pendingOffers, readWarmPlan, refuseOffer, sealOf, WARM_POLL_MS, writeLease, type WarmLease, type WarmOffer, type WarmPlan, type WarmRefusal } from "./warm";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeFileSync, writeSync, appendFileSync, fstatSync, renameSync } from "node:fs";
import type { Writable } from "node:stream";
import path from "node:path";

/**
 * 지킴이: 봇의 한 차례를 지키는 작은 프로세스(`relay bot-run <실행 폴더>`).
 *
 * Relay 서버는 에이전트 CLI를 직접 띄우지 않고 지킴이를 분리해 띄운다. 지킴이가 CLI를 자식으로 띄우고 끝까지 지킨다.
 * - 서버가 꺼지거나 다시 떠도(`relay web --reload`) 차례는 끊기지 않는다. 주고받는 것은 실행 폴더의 파일뿐이다.
 * - 서버가 꺼져 있어도 무응답 제한(및 명시적 총 시간 제한)이 듣는다. 넘으면 지킴이가 CLI와 그 자식을 끝낸다.
 * - 2초마다 `beat`를 새로 쓴다. 서버는 이 파일이 최근일 때만 차례가 살아 있다고 본다(PID는 다른 프로세스에 다시 쓰일 수 있다).
 * - 끝나면 종료 코드와 까닭을 `exit.json`에 남긴다.
 * - 이어 가려던 세션이 없어 바로 끝났으면 준비해 둔 둘째 시도(새 세션)로 한 번 더 돌린다.
 * - `run.json`에 `asks`가 있는 실행에서는 물음(허락과 에이전트의 질문)을 지킴이가 맡는다. 서버가 꺼져 있어도 답할 시간이 지나면 닫는다.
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
  /** CLI를 띄울 폴더. 봇의 집 폴더이거나 스페이스의 작업 디렉토리다. */
  cwd: string;
  /** 이 차례에만 더 줄 환경 변수. */
  env?: Record<string, string>;
  /** 총 실행 시간 제한(ms). 0 이하면 제한하지 않는다. */
  limitMs: number;
  /** 출력·입력이 이 시간(ms) 동안 전혀 없을 때만 끝낸다. 0 이하면 제한하지 않는다. */
  idleLimitMs?: number;
  /** 첫째가 본래 시도, 둘째는 세션이 없을 때의 새 세션 시도다. */
  attempts: RunAttempt[];
  beatMs?: number;
  /**
   * 도는 중에 CLI에 넘길 줄이 쌓이는 파일(절대 경로). 있으면 지킴이가 CLI의 표준 입력을 열어 둔 채 이 파일을 이어 읽어 넘긴다:
   * 도는 중에 더한 말과, 권한을 묻는 줄에 대한 답이다. 답(`result`)이 나오면 이 파일의 이름을 바꿔 닫고 표준 입력을 끝낸다.
   * 봇이 제 물음에 스스로 답하지 못하게 봇의 작업 폴더 밖에 둔다.
   */
  control?: string;
  /** 지킴이가 CLI의 출력을 읽어 일지로 옮기는 에이전트. claude는 지킴이가 물음을 맡는 실행에만 적는다(옛 실행은 CLI가 일지에 바로 쓴다). */
  protocol?: "codex" | "antigravity" | "claude" | "antigravity-acp";
  /**
   * `antigravity-acp`인 실행에서, 사용자의 말을 보내기 전에 `agy acp`를 열지 못했을 때 대신 돌릴 기존 방식(stream-json)의 시도.
   * 말을 보낸 뒤의 실패에는 쓰지 않는다(같은 말을 두 번 보내지 않는다).
   */
  fallback?: RunAttempt[];
  /**
   * 있으면 이 실행의 물음(허락과 질문)을 지킴이가 맡는다: 열고, 답을 CLI에 한 번만 전하고, 시간이 지나면 닫는다.
   * 없는 실행은 옛 방식 그대로 끝까지 돈다(실행기가 줄 파일에 `control_response`를 적고, Codex의 요청은 받지 않는다).
   */
  asks?: RunAsks;
  /**
   * 있으면 이 차례는 워밍 대상이다(Codex의 일반 채팅). 실행기가 다음 차례를 넘길 수 있는지 견줄 때 쓴다:
   * files는 CLI가 세션을 열 때 읽는 지침 파일이고, paths는 이 봇이 쓰는 폴더다. 지킴이는 읽지 않는다.
   */
  warm?: { files: string[]; paths: string[] };
};

/** 닫힌 줄 파일의 이름. */
export const closedControl = (control: string) => `${control}.done`;
/** 답이 나온 뒤, 더한 말로 새 차례가 이어지는지 지켜보는 시간. */
const LINGER_MS = 700;
/** 백그라운드 작업의 알림만 끝난 뒤, 사용자의 말을 읽기 시작하는지 지켜보는 시간. 실행기가 끝난 차례로 마무리하는 5초보다 짧아야 한다. */
const NOTICE_MS = 4_000;
const FEED_MS = 120;

export type RunExit = {
  /** exit: CLI가 스스로 끝남 · timeout: 시간 제한으로 끝냄 · idle_timeout: 무응답 제한으로 끝냄 · spawn_failed: 띄우지 못함 */
  reason: "exit" | "timeout" | "idle_timeout" | "spawn_failed";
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

/** 파일에 새로 붙은 완전한 줄을 돌려준다. 파일이 없으면 빈 목록이다. */
class LineTail {
  private carry: Buffer = Buffer.alloc(0);
  constructor(private offset = 0) {}
  read(file: string): string[] {
    let fd: number | undefined;
    const lines: string[] = [];
    try {
      fd = openSync(file, "r");
      const size = fstatSync(fd).size;
      while (this.offset < size) {
        const chunk = Buffer.alloc(Math.min(256 * 1024, size - this.offset));
        const got = readSync(fd, chunk, 0, chunk.length, this.offset);
        if (got <= 0) break;
        this.offset += got;
        let data = this.carry.length ? Buffer.concat([this.carry, chunk.subarray(0, got)]) : chunk.subarray(0, got);
        let newline: number;
        while ((newline = data.indexOf(0x0a)) >= 0) { lines.push(data.subarray(0, newline).toString("utf8")); data = data.subarray(newline + 1); }
        this.carry = Buffer.from(data);
      }
    } catch { /* 아직 파일이 없다 */ } finally { if (fd !== undefined) closeSync(fd); }
    return lines;
  }
}

type FeedHandle = { stop: () => void; unconsumed: (closedFile: string) => number };

/**
 * CLI의 표준 입력을 맡는다: 첫 말을 넣고, 줄 파일에 붙는 줄을 넘기고, 답이 나오면 닫는다.
 * 돌려주는 객체로 지켜보기를 멈추고, CLI가 먼저 끝나 넘기지 못한 추가 말 수를 확인할 수 있다.
 */
function feedInput(stdin: Writable, first: string, control: string, outFile: string, outFrom: number, onActivity?: () => void): FeedHandle {
  const said = new LineTail();
  const out = new LineTail(outFrom);
  let talked = false;
  let closeAt: number | null = null;
  let closed = false;
  let broken = false;
  let dropped = 0;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  stdin.on("error", () => { broken = true; /* CLI가 먼저 끝났다 */ });
  stdin.write(first);
  const forward = (file: string) => {
    for (const line of said.read(file)) {
      if (!line.trim()) continue;
      const user = line.includes('"type":"user"');
      if (broken || stdin.destroyed || stdin.writableEnded) {
        if (user) dropped += 1;
        continue;
      }
      if (user) talked = true;
      onActivity?.();
      stdin.write(`${line}\n`);
    }
  };
  const close = () => {
    closed = true;
    clearInterval(timer);
    // 이름을 바꾸면 그 뒤로는 아무도 줄을 붙이지 못한다. 바꾸는 순간에 붙던 줄까지 넘긴 뒤 닫는다.
    try { renameSync(control, closedControl(control)); } catch { /* 줄 파일이 없다 */ }
    closeTimer = setTimeout(() => { closeTimer = null; forward(closedControl(control)); stdin.end(); }, FEED_MS);
  };
  const timer = setInterval(() => {
    forward(control);
    for (const line of out.read(outFile)) {
      if (!line.includes('"type":"')) continue;
      let event: Record<string, unknown>;
      try { event = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      const { type, subtype } = event;
      // 더한 말이 답이 나온 뒤에 닿았으면 새 차례가 이어진다. 그 답까지 기다린다.
      if (type === "result" && !event.parent_tool_use_id) closeAt = Date.now() + (noticeResult(event) ? NOTICE_MS : talked ? LINGER_MS : 0);
      else if (type === "assistant" || (type === "system" && subtype === "init")) closeAt = null;
    }
    if (!closed && closeAt !== null && Date.now() >= closeAt) close();
  }, FEED_MS);
  return {
    stop: () => { clearInterval(timer); if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } },
    unconsumed: (closedFile: string) => {
      for (const line of said.read(closedFile)) if (line.includes('"type":"user"')) dropped += 1;
      return dropped;
    },
  };
}

/** 이어 가려던 세션이 없다는 말(차례로 Claude Code · Codex · Grok · Antigravity). 출력에 적는 CLI도, 오류 출력에 적는 CLI도 있다. */
const SESSION_MISSING = /resume_target_not_found|No conversation found with session ID|no rollout found for thread id|Failed to restore session|conversation \\*"[^"\\]*\\*" not found/;

type Ended = {
  code: number | null; timedOut: "timeout" | "idle_timeout" | null; error?: string; unconsumed?: (closedFile: string) => number; /** `agy acp`로 돈 시도가 어떻게 끝났는지. */ acp?: AcpOutcome;
  /** 답이 온전히 끝나 닫지 않고 넘겨받은 CLI(워밍 지킴이만). */
  session?: WarmSession;
};
/** 열어 둔 CLI. sink는 CLI의 오류 출력을 지금 도는 차례의 `err.txt`로 보내는 자리다(쉬는 동안은 버린다). */
type WarmSession = { child: ChildProcess; kept: CodexKept; sink: { fd: number | null }; args: string[] };

/** 다음 차례를 열어 둔 프로세스로 받았다고 일지에 적는 줄. 진행 상태에는 영향이 없다. */
export const warmMarker = () => JSON.stringify({ type: "relay.warm", reused: true });

/** 기존 방식으로 돌린다고 일지에 적는 줄. 진행 상태에는 영향이 없고, 어느 길로 돌았는지 남길 뿐이다. */
export const fallbackMarker = () => JSON.stringify({ type: "relay.transport", transport: "stream-json", reason: "acp_unavailable" });
/** 답을 적고 표준 입력을 닫았는데도 `agy acp`가 남아 있으면 끝낼 때까지 두는 시간. */
const ACP_EXIT_MS = 3_000;

function runAttempt(dir: string, spec: RunSpec, attempt: RunAttempt, deadline: number | null, idleLimitMs: number | null, onChild: (pid: number) => void, home: AgentHome): Promise<Ended> {
  return new Promise((resolve) => {
    let input: number | undefined; let output: number | undefined; let errors: number | undefined;
    const closeAll = () => { for (const fd of [input, output, errors]) if (fd !== undefined) { try { closeSync(fd); } catch { /* 이미 닫혔다 */ } } };
    try {
      input = openSync(path.join(dir, attempt.stdin), "r");
      // 덧붙여 연다. 둘째 시도의 줄이 첫째 시도의 줄 뒤에 이어진다.
      output = openSync(path.join(dir, OUT_FILE), "a");
      errors = openSync(path.join(dir, ERR_FILE), "a");
    } catch (error) { closeAll(); resolve({ code: null, timedOut: null, error: (error as Error).message }); return; }
    let done = false;
    let unfeed = () => {};
    let unconsumed: ((closedFile: string) => number) | undefined;
    let limitTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setInterval> | null = null;
    const finish = (ended: Ended) => {
      if (done) return;
      done = true;
      if (limitTimer) clearTimeout(limitTimer);
      if (idleTimer) clearInterval(idleTimer);
      unfeed();
      closeAll();
      resolve(unconsumed ? { ...ended, unconsumed } : ended);
    };
    const outFrom = fstatSync(output).size;
    let lastOutSize = outFrom;
    let lastErrSize = fstatSync(errors).size;
    let lastActivityAt = Date.now();
    let lastCheckedAt = lastActivityAt;
    const touch = () => { lastActivityAt = Date.now(); };
    const codex = spec.control && spec.protocol === "codex";
    const agy = spec.control && spec.protocol === "antigravity";
    const claude = spec.control && spec.protocol === "claude" && spec.asks;
    const acp = spec.control && spec.protocol === "antigravity-acp";
    const journal = (line: string) => { try { if (output !== undefined) writeSync(output, `${line}\n`); } catch { /* 폴더가 지워졌다 */ } };
    // 사람의 답을 기다리는 동안은 무응답이 아니다. 마지막 물음이 닫힌 때부터 다시 잰다.
    const desk = spec.asks && (codex || claude || acp)
      ? new AskDesk({ emit: (event) => journal(JSON.stringify(event)), approvalMs: spec.asks.approvalMs, questionMs: spec.asks.questionMs, deadline, onClear: touch })
      : null;
    // Windows 밖에서는 자식을 제 프로세스 묶음의 머리로 띄워, 멈출 때 그 묶음만 끝낼 수 있게 한다.
    // `agy acp`에는 줄 파일의 자리를 넘기지 않는다. 집 폴더에 남아 있는 말 더하기 훅이 같은 말을 한 번 더 넣지 않게 한다.
    const env = { ...process.env, ...spec.env, ...home.env, ...(agy ? { RELAY_BOT_CONTROL: spec.control } : {}) };
    if (acp) delete env.RELAY_BOT_CONTROL;
    const piped = codex || claude || acp;
    const child = spawn(spec.command, [...attempt.args, ...home.args(Boolean(acp))], { cwd: spec.cwd, env,
      stdio: [spec.control && !agy ? "pipe" : input, piped ? "pipe" : output, errors], windowsHide: true, detached: process.platform !== "win32" });
    let timedOut: "timeout" | "idle_timeout" | null = null;
    if (deadline !== null) {
      limitTimer = setTimeout(() => {
        if (timedOut) return;
        timedOut = "timeout";
        if (child.pid) killTree(child.pid);
      }, Math.max(0, deadline - Date.now()));
    }
    if (idleLimitMs !== null) {
      const checkMs = Math.min(1_000, Math.max(50, Math.floor(idleLimitMs / 4)));
      const sleepGap = Math.max(15_000, checkMs * 10);
      idleTimer = setInterval(() => {
        if (done || timedOut) return;
        const now = Date.now();
        // PC가 절전 상태였다가 깨어난 시간은 무응답 시간에 포함하지 않는다.
        if (now - lastCheckedAt > sleepGap) lastActivityAt += now - lastCheckedAt;
        lastCheckedAt = now;
        if (desk?.size) { lastActivityAt = now; return; }
        let outSize = lastOutSize;
        let errSize = lastErrSize;
        try { if (output !== undefined) outSize = fstatSync(output).size; } catch { /* 이미 닫혔다 */ }
        try { if (errors !== undefined) errSize = fstatSync(errors).size; } catch { /* 이미 닫혔다 */ }
        if (outSize !== lastOutSize || errSize !== lastErrSize) {
          lastOutSize = outSize;
          lastErrSize = errSize;
          lastActivityAt = now;
          return;
        }
        if (now - lastActivityAt >= idleLimitMs) {
          timedOut = "idle_timeout";
          if (child.pid) killTree(child.pid);
        }
      }, checkMs);
    }
    child.once("error", (error) => finish({ code: null, timedOut, error: error.message }));
    let rpcFailed = false;
    let bridged: (() => AcpOutcome) | null = null;
    child.once(piped ? "close" : "exit", (code) => { const acpOutcome = bridged?.() ?? null; finish({ code: rpcFailed || acpOutcome ? 1 : code, timedOut, ...(acpOutcome ? { acp: acpOutcome } : {}) }); });
    if (child.pid) onChild(child.pid);
    if (codex && child.stdin && child.stdout) {
      const file = spec.control!;
      const tail = new LineTail();
      const emit = (event: Record<string, unknown>) => {
        touch();
        if (event.type === "turn.failed") rpcFailed = true;
        appendFileSync(path.join(dir, OUT_FILE), JSON.stringify(event) + "\n");
      };
      const forward = codexLive(child.stdin, child.stdout, readFileSync(path.join(dir, attempt.stdin), "utf8"), emit, () => {
        clearInterval(timer);
        try { renameSync(file, closedControl(file)); } catch { /* 이미 닫혔다 */ }
        return tail.read(closedControl(file));
      }, desk && spec.asks ? { desk, policy: spec.asks } : undefined, undefined, workerImages());
      // 답(`relay_answer`)은 물음의 장부에 주고, 나머지 줄만 더한 말로 넘긴다.
      const feed = (lines: string[]) => forward(desk ? lines.filter((line) => { const answer = parseAnswerLine(line); if (answer) desk.answer(answer); return !answer; }) : lines);
      const timer = setInterval(() => feed(tail.read(file)), FEED_MS);
      unfeed = () => { clearInterval(timer); desk?.end(); };
    } else if (acp && child.stdin && child.stdout) {
      const file = spec.control!;
      const tail = new LineTail();
      let exitTimer: ReturnType<typeof setTimeout> | null = null;
      const bridge = antigravityAcp({
        images: workerImages(),
        stdin: child.stdin, stdout: child.stdout, first: readFileSync(path.join(dir, attempt.stdin), "utf8"),
        emit: (event) => { touch(); journal(JSON.stringify(event)); },
        seal: () => { clearInterval(timer); try { renameSync(file, closedControl(file)); } catch { /* 이미 닫혔다 */ } return tail.read(closedControl(file)); },
        ...(desk && spec.asks ? { asks: { desk, policy: spec.asks } } : {}),
        note: (text) => { try { if (errors !== undefined) writeSync(errors, `${text}\n`); } catch { /* 폴더가 지워졌다 */ } },
        onDone: () => { exitTimer ??= setTimeout(() => { if (!done && child.pid) killTree(child.pid); }, ACP_EXIT_MS); },
      });
      bridged = bridge.outcome;
      // 답(`relay_answer`)은 물음의 장부에 주고, 나머지 줄만 더한 말로 넘긴다.
      const feed = (lines: string[]) => bridge.forward(desk ? lines.filter((line) => { const answer = parseAnswerLine(line); if (answer) desk.answer(answer); return !answer; }) : lines);
      const timer = setInterval(() => feed(tail.read(file)), FEED_MS);
      unfeed = () => { clearInterval(timer); if (exitTimer) clearTimeout(exitTimer); bridge.stop(); };
    } else if (claude && desk && child.stdin && child.stdout) {
      const file = spec.control!;
      const tail = new LineTail();
      const fed = claudeLive({
        stdin: child.stdin, stdout: child.stdout, first: readFileSync(path.join(dir, attempt.stdin), "utf8"), write: journal, desk, asks: spec.asks!,
        read: () => tail.read(file), seal: () => { try { renameSync(file, closedControl(file)); } catch { /* 줄 파일이 없다 */ } }, rest: () => tail.read(closedControl(file)),
        feedMs: FEED_MS, lingerMs: LINGER_MS, noticeMs: NOTICE_MS, onActivity: touch,
      });
      unfeed = fed.stop;
      unconsumed = (closedFile) => fed.unconsumed(tail.read(closedFile));
    } else if (spec.control && child.stdin && !agy) {
      const fed = feedInput(child.stdin, readFileSync(path.join(dir, attempt.stdin), "utf8"), spec.control, path.join(dir, OUT_FILE), outFrom, touch);
      unfeed = fed.stop;
      unconsumed = fed.unconsumed;
    }
  });
}

/**
 * 워밍 지킴이의 한 차례(Codex). 새로 띄우거나(session이 없을 때) 열어 둔 CLI에 다음 차례를 보낸다.
 * 답이 온전히 끝나면 CLI를 닫지 않고 `session`으로 돌려준다. 그 밖에는 CLI가 끝난 뒤에 돌아온다.
 * 시간 제한·무응답 제한·물음·말 더하기는 차례마다 새로 건다. 앞 차례의 것은 남지 않는다.
 */
function runWarmTurn(dir: string, spec: RunSpec, attempt: RunAttempt, deadline: number | null, idleLimitMs: number | null, source: WarmSession | AgentHome, onChild: (pid: number) => void): Promise<Ended> {
  return new Promise((resolve) => {
    let output: number | undefined; let errors: number | undefined; let first = "";
    const closeAll = () => { for (const fd of [output, errors]) if (fd !== undefined) { try { closeSync(fd); } catch { /* 이미 닫혔다 */ } } };
    try {
      first = readFileSync(path.join(dir, attempt.stdin), "utf8");
      output = openSync(path.join(dir, OUT_FILE), "a");
      errors = openSync(path.join(dir, ERR_FILE), "a");
    } catch (error) { closeAll(); resolve({ code: null, timedOut: null, error: (error as Error).message }); return; }
    const session = "child" in source ? source : null;
    const sink = session?.sink ?? { fd: null };
    sink.fd = errors;
    let child: ChildProcess;
    if ("child" in source) child = source.child;
    else {
      // 오류 출력을 파일에 바로 잇지 않는다. 다음 차례에는 그 차례의 파일로 가야 한다.
      child = spawn(spec.command, [...attempt.args, ...source.args(false)], { cwd: spec.cwd, env: { ...process.env, ...spec.env, ...source.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
      child.stderr?.on("data", (chunk: Buffer) => { try { if (sink.fd !== null) writeSync(sink.fd, chunk); } catch { /* 폴더가 지워졌다 */ } });
    }
    let done = false;
    let timedOut: "timeout" | "idle_timeout" | null = null;
    let rpcFailed = false;
    let limitTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setInterval> | null = null;
    let feedTimer: ReturnType<typeof setInterval> | null = null;
    let lastActivityAt = Date.now();
    let lastCheckedAt = lastActivityAt;
    const touch = () => { lastActivityAt = Date.now(); };
    const journal = (line: string) => { try { if (output !== undefined) writeSync(output, `${line}\n`); } catch { /* 폴더가 지워졌다 */ } };
    const desk = spec.asks ? new AskDesk({ emit: (event) => journal(JSON.stringify(event)), approvalMs: spec.asks.approvalMs, questionMs: spec.asks.questionMs, deadline, onClear: touch }) : null;
    const onClose = (code: number | null) => finish({ code: rpcFailed ? 1 : code, timedOut });
    const onError = (error: Error) => finish({ code: null, timedOut, error: error.message });
    const finish = (ended: Ended) => {
      if (done) return;
      done = true;
      if (limitTimer) clearTimeout(limitTimer);
      if (idleTimer) clearInterval(idleTimer);
      if (feedTimer) clearInterval(feedTimer);
      desk?.end();
      child.off("close", onClose);
      child.off("error", onError);
      sink.fd = null;
      closeAll();
      resolve(ended);
    };
    child.once("error", onError);
    child.once("close", onClose);
    if (!child.stdin || !child.stdout || child.exitCode !== null || child.stdin.destroyed || child.stdin.writableEnded) {
      // 넘겨받은 뒤에 CLI가 끝나 있었다. 보냈는지 알 수 없는 차례로 남기지 않고, 답 없이 끝난 것으로 적는다.
      if (!child.pid || child.exitCode !== null) finish({ code: child.exitCode ?? 1, timedOut: null });
      return;
    }
    if (!session && child.pid) onChild(child.pid);
    if (deadline !== null) {
      limitTimer = setTimeout(() => { if (timedOut) return; timedOut = "timeout"; if (child.pid) killTree(child.pid); }, Math.max(0, deadline - Date.now()));
    }
    if (idleLimitMs !== null) {
      const checkMs = Math.min(1_000, Math.max(50, Math.floor(idleLimitMs / 4)));
      const sleepGap = Math.max(15_000, checkMs * 10);
      let lastOutSize = fstatSync(output).size;
      let lastErrSize = fstatSync(errors).size;
      idleTimer = setInterval(() => {
        if (done || timedOut) return;
        const now = Date.now();
        // PC가 절전 상태였다가 깨어난 시간은 무응답 시간에 포함하지 않는다.
        if (now - lastCheckedAt > sleepGap) lastActivityAt += now - lastCheckedAt;
        lastCheckedAt = now;
        if (desk?.size) { lastActivityAt = now; return; }
        let outSize = lastOutSize, errSize = lastErrSize;
        try { if (output !== undefined) outSize = fstatSync(output).size; } catch { /* 이미 닫혔다 */ }
        try { if (errors !== undefined) errSize = fstatSync(errors).size; } catch { /* 이미 닫혔다 */ }
        if (outSize !== lastOutSize || errSize !== lastErrSize) { lastOutSize = outSize; lastErrSize = errSize; lastActivityAt = now; return; }
        if (now - lastActivityAt >= idleLimitMs) { timedOut = "idle_timeout"; if (child.pid) killTree(child.pid); }
      }, checkMs);
    }
    const file = spec.control!;
    const tail = new LineTail();
    const emit = (event: Record<string, unknown>) => { touch(); if (event.type === "turn.failed") rpcFailed = true; journal(JSON.stringify(event)); };
    const forward = codexLive(child.stdin, child.stdout, first, emit, () => {
      if (feedTimer) clearInterval(feedTimer);
      try { renameSync(file, closedControl(file)); } catch { /* 이미 닫혔다 */ }
      return tail.read(closedControl(file));
    }, desk && spec.asks ? { desk, policy: spec.asks } : undefined, {
      ...(session ? { opened: session.kept } : {}),
      onKeep: (kept) => finish({ code: 0, timedOut: null, session: { child, kept, sink, args: session?.args ?? attempt.args } }),
    }, workerImages());
    // 답(`relay_answer`)은 물음의 장부에 주고, 나머지 줄만 더한 말로 넘긴다.
    const feed = (lines: string[]) => forward(desk ? lines.filter((line) => { const answer = parseAnswerLine(line); if (answer) desk.answer(answer); return !answer; }) : lines);
    if (!done) feedTimer = setInterval(() => feed(tail.read(file)), FEED_MS);
  });
}

/** 끝난 차례의 줄 파일을 닫고 `exit.json`을 남긴다(Codex). 닿지 못한 말은 브리지가 이미 세어 적었다. */
function closeWarmRun(dir: string, spec: RunSpec, ended: Ended) {
  if (spec.control) { try { renameSync(spec.control, closedControl(spec.control)); } catch { /* 이미 닫혔다 */ } }
  const exit: RunExit = ended.error
    ? { reason: "spawn_failed", code: null, error: ended.error, endedAt: Date.now() }
    : { reason: ended.timedOut ?? "exit", code: ended.code, endedAt: Date.now() };
  try { writeFileSync(path.join(dir, EXIT_FILE), JSON.stringify(exit)); } catch { /* 폴더가 지워졌다 */ }
}

/** 열어 둔 CLI를 닫는다. 표준 입력을 닫고 잠깐 기다린 뒤에도 남아 있으면 끝낸다. */
async function endWarmChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => { if (child.pid) killTree(child.pid); resolve(); }, WARM_EXIT_MS);
    child.once("close", () => { clearTimeout(timer); resolve(); });
    try { child.stdin?.end(); } catch { /* 이미 닫혔다 */ }
  });
}
const WARM_EXIT_MS = 3_000;

/**
 * 답이 끝난 뒤 CLI를 열어 둔 채 쉰다. 같은 대화의 다음 차례가 넘어오면 그 프로세스로 돌리고, 다시 쉰다.
 * 쉬는 시간이 지나거나, 실행기가 끝내라고 하거나, CLI가 끝났거나, 차례가 온전히 끝나지 않았으면 닫고 끝난다.
 * 서버가 꺼져 있어도 같다. 넘어온 실행은 이름 바꾸기에 성공했을 때만 맡고, 맡기 전에는 CLI에 아무것도 쓰지 않는다.
 */
async function serveWarm(warmDir: string, plan: WarmPlan, firstDir: string, first: RunSpec, started: WarmSession): Promise<void> {
  const botsDirectory = path.dirname(path.dirname(warmDir));
  const runsDirectory = path.dirname(firstDir);
  const { child } = started;
  let session = started;
  let last = path.basename(firstDir);
  const lease = (state: WarmLease["state"], run: string | null, idleUntil: number | null): WarmLease =>
    ({ state, shim: process.pid, child: child.pid ?? null, run, last, sessionId: session.kept.threadId, idleUntil, at: Date.now() });
  const alive = () => child.exitCode === null && child.signalCode === null && Boolean(child.stdin) && !child.stdin!.destroyed && !child.stdin!.writableEnded;
  // 쉬는 동안 app-server가 묻는 것은 받지 않는다. 앞 차례의 늦은 알림은 읽고 버린다.
  const idleLine = (line: string) => {
    try { const message = JSON.parse(line) as { id?: unknown; method?: unknown }; if (message.method && message.id != null && alive()) child.stdin!.write(`${JSON.stringify({ id: message.id, error: { code: -32601, message: "Unsupported request" } })}\n`); } catch { /* 줄이 아니다 */ }
  };
  for (;;) {
    const idleUntil = Date.now() + plan.idleMs;
    writeLease(warmDir, lease("idle", null, idleUntil));
    beatWarm(warmDir);
    evictOtherIdle(warmDir);
    session.kept.reader.on("line", idleLine);
    const offer = await new Promise<WarmOffer | null>((resolve) => {
      let beatAt = Date.now();
      const timer = setInterval(() => {
        const stop = (value: WarmOffer | null) => { clearInterval(timer); resolve(value); };
        if (!alive() || evicted(warmDir)) return stop(null);
        for (const runId of pendingOffers(warmDir)) { const taken = acceptOffer(warmDir, runId); if (taken) return stop({ ...taken, runId }); }
        const now = Date.now();
        if (now >= idleUntil) return stop(null);
        if (now - beatAt >= 2_000) { beatAt = now; beatWarm(warmDir); }
      }, WARM_POLL_MS);
    });
    session.kept.reader.off("line", idleLine);
    if (!offer) break;
    // 여기부터 이 실행은 이 지킴이의 것이다. CLI에 보내기 전에 돌려보낼 수 있는 것은 여기서만 돌려보내고, 돌려보냈으면 끝난다.
    const runId = offer.runId, dir = path.join(runsDirectory, runId);
    const refuse = (reason: WarmRefusal["reason"]) => refuseOffer(warmDir, runId, { reason });
    let sealed = false;
    try { sealed = offer.seal === readFileSync(path.join(botsDirectory, ".live", `${runId}.seal`), "utf8") && offer.seal === sealOf(dir); } catch { /* 지문이 없다 */ }
    if (!sealed) { refuse("seal"); break; }
    let spec: RunSpec; let input: { thread?: { threadId?: unknown } };
    try { spec = readRunSpec(dir); input = JSON.parse(readFileSync(path.join(dir, spec.attempts[0]!.stdin), "utf8")) as typeof input; } catch { refuse("mismatch"); break; }
    const same = spec.command === first.command && spec.cwd === first.cwd && spec.protocol === "codex" && Boolean(spec.control) && !spec.fallback
      && JSON.stringify(spec.env ?? null) === JSON.stringify(first.env ?? null) && JSON.stringify(spec.attempts[0]!.args) === JSON.stringify(session.args);
    if (!same || existsSync(path.join(dir, EXIT_FILE))) { refuse("mismatch"); break; }
    if (input.thread?.threadId !== session.kept.threadId) { refuse("session"); break; }
    if (!alive()) { refuse("dead"); break; }
    // 다음 차례의 출력·줄 파일·beat·PID를 먼저 마련하고 나서 말을 보낸다.
    writeLease(warmDir, lease("active", runId, null));
    const beat = () => { try { writeFileSync(path.join(dir, BEAT_FILE), String(Date.now())); } catch { /* 폴더가 지워졌다 */ } beatWarm(warmDir); };
    beat();
    try { writeFileSync(path.join(dir, PIDS_FILE), JSON.stringify({ shim: process.pid, child: child.pid, warm: warmDir })); } catch { /* 알려 주지 못해도 돈다 */ }
    try { appendFileSync(path.join(dir, OUT_FILE), `${warmMarker()}\n`); } catch { /* 폴더가 지워졌다 */ }
    const timer = setInterval(beat, Math.max(50, spec.beatMs ?? 2_000));
    const deadline = spec.limitMs > 0 ? Date.now() + Math.max(1_000, spec.limitMs) : null;
    const idleLimitMs = spec.idleLimitMs && spec.idleLimitMs > 0 ? Math.max(1_000, spec.idleLimitMs) : null;
    let ended: Ended;
    try { ended = await runWarmTurn(dir, spec, spec.attempts[0]!, deadline, idleLimitMs, session, () => {}); } finally { clearInterval(timer); }
    last = runId;
    // 쉰다는 표시를 종료 기록보다 먼저 적는다. 실행기는 종료 기록을 보자마자 다음 차례를 넘길 수 있다.
    if (ended.session) { session = ended.session; writeLease(warmDir, lease("idle", null, Date.now() + plan.idleMs)); }
    closeWarmRun(dir, spec, ended);
    clearOffer(warmDir, runId);
    if (!ended.session) break;
  }
  leaveWarm(warmDir, lease("closed", null, null));
  await endWarmChild(child);
}

/**
 * 지킴이의 본체. 실행 폴더의 `run.json`대로 CLI를 돌리고 `exit.json`을 남긴다. 돌려주는 값은 지킴이 자신의 종료 코드다.
 * warmDir을 주면(실행기가 워밍 대상으로 띄웠다) 답이 온전히 끝난 뒤 CLI를 열어 둔 채 잠깐 쉬며 같은 대화의 다음 차례를 받는다.
 */
export async function runShim(dir: string, warmDir?: string): Promise<number> {
  const beatFile = path.join(dir, BEAT_FILE);
  const exitFile = path.join(dir, EXIT_FILE);
  const beat = () => { try { writeFileSync(beatFile, String(Date.now())); } catch { /* 폴더가 지워졌다 */ } };
  const leave = (exit: RunExit) => { try { writeFileSync(exitFile, JSON.stringify(exit)); } catch { /* 폴더가 지워졌다 */ } };
  beat();
  let spec: RunSpec;
  try { spec = readRunSpec(dir); } catch (error) { leave({ reason: "spawn_failed", code: null, error: (error as Error).message, endedAt: Date.now() }); return 1; }
  if (existsSync(exitFile)) return 0;
  // 대화 기록은 지킴이가 한 번 준비한다. 재시도와 ACP 대체 실행도 같은 저장소를 쓴다.
  let home: AgentHome;
  try {
    home = prepareAgentHome(process.env.RELAY_DATA_DIR || path.resolve(dir, "../../../.."), process.env);
  } catch {
    leave({ reason: "spawn_failed", code: null, error: "Relay 전용 대화 폴더를 준비하지 못했습니다. 저장소 쓰기 권한과 설정 파일 연결 권한을 확인하세요.", endedAt: Date.now() });
    return 1;
  }
  const warm = warmDir && spec.protocol === "codex" && spec.control && !spec.fallback ? readWarmPlan(warmDir) : null;
  const ownLease = (state: WarmLease["state"]): WarmLease => ({ state, shim: process.pid, child: null, run: state === "active" ? path.basename(dir) : null, last: null, sessionId: null, idleUntil: null, at: Date.now() });
  if (warm && warmDir) { writeLease(warmDir, ownLease("active")); beatWarm(warmDir); }
  const timer = setInterval(warm && warmDir ? () => { beat(); beatWarm(warmDir); } : beat, Math.max(50, spec.beatMs ?? 2_000));
  const deadline = spec.limitMs > 0 ? Date.now() + Math.max(1_000, spec.limitMs) : null;
  const idleLimitMs = spec.idleLimitMs && spec.idleLimitMs > 0 ? Math.max(1_000, spec.idleLimitMs) : null;
  let ended: Ended = { code: null, timedOut: null };
  /** 시도를 차례로 돌린다. 이어 가려던 세션이 없어 바로 끝났으면 둘째 시도(새 세션)로 한 번 더 돈다. */
  const runAll = async (ran: RunSpec): Promise<Ended> => {
    let last: Ended = { code: null, timedOut: null };
    for (const [index, attempt] of ran.attempts.slice(0, 2).entries()) {
      // 첫 시도가 닫아 둔 줄 파일을 다시 연다.
      if (index > 0 && ran.control && existsSync(closedControl(ran.control))) { try { renameSync(closedControl(ran.control), ran.control); } catch { /* 줄을 더 받지 못할 뿐이다 */ } }
      if (index > 0) appendFileSync(path.join(dir, OUT_FILE), `${retryMarker(attempt.sessionId)}\n`);
      const onChild = (pid: number) => {
        try { writeFileSync(path.join(dir, PIDS_FILE), JSON.stringify({ shim: process.pid, child: pid, ...(warm && warmDir ? { warm: warmDir } : {}) })); } catch { /* 알려 주지 못해도 돈다 */ }
      };
      last = warm ? await runWarmTurn(dir, ran, attempt, deadline, idleLimitMs, home, onChild) : await runAttempt(dir, ran, attempt, deadline, idleLimitMs, onChild, home);
      // `agy acp`는 세션이 없다는 것을 브리지가 확정해 알려 준다. 출력의 글에서 짐작하지 않는다.
      const missing = ran.protocol === "antigravity-acp"
        ? last.acp === "missing"
        : !last.timedOut && !last.error && last.code !== 0 && SESSION_MISSING.test(`${tailText(path.join(dir, OUT_FILE))}\n${tailText(path.join(dir, ERR_FILE))}`);
      if (!(index === 0 && missing && ran.attempts.length > 1)) break;
    }
    return last;
  };
  /** 끝까지 돈 방식. `agy acp`를 열지 못해 기존 방식으로 돌았으면 antigravity다. */
  let ran = spec;
  try {
    ended = await runAll(spec);
    // 사용자의 말을 보내기 전에 `agy acp`를 열지 못했다(띄우지 못한 것도 같다). 준비해 둔 기존 방식으로 돌린다.
    const unopened = spec.protocol === "antigravity-acp" && !ended.timedOut && (ended.acp === "unopened" || Boolean(ended.error));
    if (unopened && spec.fallback?.length) {
      const { asks: _asks, fallback: _fallback, ...rest } = spec;
      ran = { ...rest, protocol: "antigravity", attempts: spec.fallback };
      appendFileSync(path.join(dir, OUT_FILE), `${fallbackMarker()}\n`);
      ended = await runAll(ran);
    }
  } finally { clearInterval(timer); }
  // 답 없이 끝난 차례도 줄 파일을 닫는다. 그 뒤에 더한 말이 사라지지 않고 「이미 끝났다」로 돌아가게 한다.
  if (spec.control) {
    try { renameSync(spec.control, closedControl(spec.control)); } catch { /* 이미 닫혔다 */ }
    const closed = closedControl(spec.control);
    // Codex와 `agy acp`의 닿지 못한 말은 브리지가 이미 세어 적었다.
    const missed = ran.protocol === "antigravity"
      ? unconsumedSteeringCount(closed, `${spec.control}.cursor`)
      : ran.protocol !== "codex" && ran.protocol !== "antigravity-acp" && ended.unconsumed
        ? ended.unconsumed(closed)
        : 0;
    if (missed > 0) {
      const event = ran.protocol === "antigravity" ? { event: "steer.failed", count: missed } : { type: "steer.failed", count: missed };
      appendFileSync(path.join(dir, OUT_FILE), `${JSON.stringify(event)}\n`);
    }
  }
  // 쉰다는 표시를 종료 기록보다 먼저 적는다. 실행기는 종료 기록을 보자마자 다음 차례를 넘길 수 있다.
  if (warm && warmDir && ended.session) writeLease(warmDir, { state: "idle", shim: process.pid, child: ended.session.child.pid ?? null, run: null, last: path.basename(dir), sessionId: ended.session.kept.threadId, idleUntil: Date.now() + warm.idleMs, at: Date.now() });
  leave(ended.error
    ? { reason: "spawn_failed", code: null, error: ended.error, endedAt: Date.now() }
    : { reason: ended.timedOut ?? "exit", code: ended.code, endedAt: Date.now() });
  if (warm && warmDir) {
    if (ended.session) await serveWarm(warmDir, warm, dir, spec, ended.session);
    else leaveWarm(warmDir, ownLease("closed"));
  }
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

/** warm은 이 차례를 돌린 워밍 지킴이의 자리다. 그 지킴이는 이 차례가 끝난 뒤에도 살아 다른 차례를 돌릴 수 있다. */
export function readPids(dir: string): { shim?: number; child?: number; warm?: string } {
  try { return JSON.parse(readFileSync(path.join(dir, PIDS_FILE), "utf8")) as { shim?: number; child?: number; warm?: string }; } catch { return {}; }
}
