import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GIT_ERRORS, RelayError, type GitErrorCode } from "@relay/core";
import { killTree } from "../bots/native/shim";
import { leash } from "./leash";

/* git을 부르는 단 한 곳. 화면이 시킨 git은 모두 여기를 거쳐 같은 환경·제한·오류로 다룬다. */

/** 물려받아도 되는 GIT_ 환경 변수. 나머지(GIT_DIR·GIT_INDEX_FILE·GIT_CONFIG_PARAMETERS 등)는 다른 저장소나 색인을 가리킬 수 있어 지운다. */
const KEPT = /^GIT_(?:SSH|SSH_COMMAND|SSH_VARIANT|SSL_\w+|PROXY_\w+|HTTP_\w+|CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM)|EXEC_PATH|TEMPLATE_DIR)$/i;
/** 저장소 설정이 정한 fsmonitor 명령을 돌리지 않고, 한글 경로를 그대로 받는다. */
const FLAGS = ["--no-pager", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "-c", "i18n.logOutputEncoding=UTF-8"];
const READERS = 6, READ_MS = 30_000, MAX_BYTES = 64 * 1024 * 1024, TAIL = 64 * 1024;

export interface GitCall {
  input?: string | Uint8Array;
  /** 이 호출에만 더하는 환경 변수. 경로를 넘기는 명령에는 LITERAL을 넣는다. */
  env?: Record<string, string>;
  ms?: number; max?: number; signal?: AbortSignal;
  /** 오래 걸릴 수 있는 쓰기. 읽기 자리를 차지하지 않는다. */
  long?: boolean;
  /** 로그인 창을 띄워도 되는지. 이 PC의 화면에서 사람이 누른 일에만 준다. */
  ask?: boolean;
  /** 나오는 글을 그때그때 받는다(실행 기록). */
  onText?: (text: string) => void;
}
export interface GitReply { code: number; out: Buffer<ArrayBuffer>; err: string }
/** 넘기는 경로를 글자 그대로 본다. 훅이 물려받으면 훅 속의 `*.ts`까지 글자로 보므로, 훅이 도는 명령(commit·merge·rebase·push 등)에는 넣지 않는다. */
export const LITERAL = { GIT_LITERAL_PATHSPECS: "1" };

/** 아무것도 묻지 않고 바로 실패하게 한다. 다른 PC나 휴대폰에서 부른 일이 이 PC에 창을 띄우거나 대답을 기다리지 않는다.
 *  Windows의 ssh.exe는 콘솔이 보이지 않아도 거기서 암호나 새 호스트를 묻고 기다린다. 묻는 프로그램을 늘 실패하는 것으로 정해 두면 어느 ssh든 바로 끝난다. */
const NO_SSH = { SSH_ASKPASS: "false", SSH_ASKPASS_REQUIRE: "force" }, SILENT = { GIT_ASKPASS: "", GCM_INTERACTIVE: "never", ...NO_SSH };
let helper: Promise<Record<string, string>> | undefined;
/** 물어도 될 때 쓰는 창. Windows에서는 Git에 든 것을 쓰고, 다른 운영 체제에서는 ssh와 git이 정한 대로 둔다. */
const asking = () => helper ??= process.platform !== "win32" ? Promise.resolve({}) : run(process.cwd(), ["--exec-path"], {}, SILENT).then(({ out }) => {
  const at = path.join(out.toString("utf8").trim(), "../../bin/git-askpass.exe");
  return existsSync(at) ? { ...NO_SSH, SSH_ASKPASS: at.replaceAll("\\", "/") } : NO_SSH;
}, () => { helper = undefined; return NO_SSH; /* 이번에는 묻지 않고, 다음에 다시 찾는다. */ });

let signer: string | undefined;
/** 물을 사람이 없는 곳에서 부른 커밋의 서명(GPG). 암호를 기억해 둔 때만 서명하고, 물어야 하면 이 PC에 창을 띄우는 대신 실패한다. 서명할 프로그램은 저장소의 설정을 따른다. */
function silentSigner(): string {
  if (!signer || !existsSync(signer)) {
    signer = path.join(mkdtempSync(path.join(tmpdir(), "relay-git-")), "gpg.sh").replaceAll("\\", "/");
    writeFileSync(signer, '#!/bin/sh\nunset GIT_CONFIG_PARAMETERS\nexec "$(git config gpg.openpgp.program || git config gpg.program || echo gpg)" --pinentry-mode error "$@"\n', { mode: 0o700 });
  }
  return signer;
}

function environment(call: GitCall, ask: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined && (!/^GIT_/i.test(name) || KEPT.test(name))) env[name] = value;
  return {
    // 메시지를 영어로 받아야 오류를 알아볼 수 있다. 편집기는 열지 않는다.
    ...env, LC_ALL: "C", LANGUAGE: "", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no",
    ...ask, ...call.env,
  };
}
/** 주소에 든 이름과 비밀번호를 지운다. 오류와 실행 기록에 남기지 않는다. */
export const maskUrls = (text: string) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@'"]*@/gi, "$1");
export const gitFail = (code: GitErrorCode, details?: Record<string, unknown>) => new RelayError(code, GIT_ERRORS[code], 2, code === "GIT_NOT_REPO" ? 404 : code === "GIT_UNSAFE" ? 403 : 409, details);

let busy = 0;
const waiting: (() => void)[] = [];
/** 읽기 자리를 얻는다. 기다리는 동안에도 요청의 제한 시간과 멈춤이 듣는다. */
const enter = (signal?: AbortSignal) => (busy < READERS ? (busy++, Promise.resolve()) : new Promise<void>((go, fail) => {
  const take = () => { signal?.removeEventListener("abort", quit); go(); };
  const quit = () => { waiting.splice(waiting.indexOf(take), 1); fail(gitFail(endedBy(signal))); };
  waiting.push(take); signal?.addEventListener("abort", quit, { once: true });
}));
const leave = () => { const next = waiting.shift(); if (next) next(); else busy--; };

/** git을 돌리고 끝난 코드와 출력을 돌려준다. 코드가 0이 아니어도 던지지 않는다. 띄우지 못했거나 멈췄을 때만 던진다. */
export async function git(cwd: string, args: readonly string[], call: GitCall = {}): Promise<GitReply> {
  if (call.signal?.aborted) throw gitFail(endedBy(call.signal));
  if (!call.long) await enter(call.signal);
  try { return await run(cwd, args, call, call.ask ? await asking() : SILENT); } finally { if (!call.long) leave(); }
}
/** 코드가 0이 아니면 오류로 바꿔 던지고, 0이면 출력을 글로 돌려준다. */
export async function gitText(cwd: string, args: readonly string[], call: GitCall = {}): Promise<string> {
  const reply = await git(cwd, args, call);
  if (reply.code !== 0) throw gitError(reply);
  return reply.out.toString("utf8");
}

/** 사람이 멈췄는지, 요청 전체의 제한 시간(AbortSignal.timeout)이 지났는지. */
const endedBy = (signal?: AbortSignal): GitErrorCode => ((signal?.reason as { name?: unknown } | undefined)?.name === "TimeoutError" ? "GIT_TIMEOUT" : "GIT_CANCELLED");

function run(cwd: string, args: readonly string[], call: GitCall, ask: Record<string, string>): Promise<GitReply> {
  return new Promise((resolve, reject) => {
    if (call.signal?.aborted) return reject(gitFail(endedBy(call.signal)));
    // Windows가 아니면 묶음의 우두머리로 띄워야 훅이 띄운 프로세스까지 함께 끝낼 수 있다.
    const child = spawn("git", [...FLAGS, ...(call.long && !call.ask ? ["-c", `gpg.program=${silentSigner()}`] : []), ...args], { cwd, env: environment(call, ask), windowsHide: true, detached: process.platform !== "win32", stdio: [call.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    const held = call.long && child.pid ? leash(child.pid) : null, out: Buffer[] = [];
    let size = 0, err = "", stopped: GitErrorCode | null = null;
    const stop = (why: GitErrorCode) => { if (stopped) return; stopped = why; if (held) held.kill(); else if (child.pid) killTree(child.pid); };
    const timer = setTimeout(() => stop("GIT_TIMEOUT"), call.ms ?? READ_MS), cancel = () => stop(endedBy(call.signal));
    const done = () => { clearTimeout(timer); held?.release(); call.signal?.removeEventListener("abort", cancel); };
    call.signal?.addEventListener("abort", cancel, { once: true });
    child.stdout!.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > (call.max ?? MAX_BYTES)) { stop("GIT_FAILED"); return; }
      out.push(chunk); call.onText?.(maskUrls(chunk.toString("utf8")));
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { err = (err + chunk).slice(-TAIL); call.onText?.(maskUrls(chunk)); });
    child.once("error", (error: NodeJS.ErrnoException) => { done(); reject(error.code === "ENOENT" ? gitFail(existsSync(cwd) ? "GIT_MISSING" : "GIT_NOT_REPO") : gitFail("GIT_FAILED", { detail: error.message })); });
    // 훅이 뒤에 남긴 프로세스가 출력을 붙잡고 있으면 close가 오지 않는다. git이 끝났으면 1초만 기다리고, 멈췄으면 바로 끝낸다.
    const finish = (code: number | null) => { done(); child.stdout!.destroy(); child.stderr!.destroy(); if (stopped) reject(gitFail(stopped)); else resolve({ code: code ?? 1, out: Buffer.concat(out), err: maskUrls(err) }); };
    child.once("exit", (code) => { if (stopped) finish(code); else setTimeout(finish, 1_000, code).unref(); });
    child.once("close", finish);
    if (call.input !== undefined) { child.stdin!.on("error", () => { /* git이 먼저 끝나면 남은 입력은 버린다 */ }); child.stdin!.end(call.input); }
  });
}

/** git의 메시지를 화면이 다룰 코드로 바꾼다. 위에서부터 먼저 맞는 것을 쓴다. */
const REASONS: [GitErrorCode, RegExp][] = [
  ["GIT_UNSAFE", /detected dubious ownership/],
  ["GIT_NOT_REPO", /not a git repository|must be run in a work tree/],
  ["GIT_CHANGED", /cannot lock ref .* is at [0-9a-f]+ but expected/],
  ["GIT_BUSY", /\.lock': File exists|Unable to create '[^']*\.lock'|Another git process seems to be running/],
  ["GIT_IDENTITY", /Please tell me who you are|unable to auto-detect email address|empty ident name/],
  ["GIT_AUTH", /could not read (?:Username|Password)|Authentication failed|Permission denied \(|terminal prompts disabled|Host key verification failed|returned error: 40[13]/],
  ["GIT_OFFLINE", /Could not resolve host|Failed to connect to|Couldn't connect to server|Connection (?:refused|timed out|reset)|Operation timed out|(?:Network|Host) is unreachable/i],
  ["GIT_DIVERGED", /Not possible to fast-forward|Need to specify how to reconcile divergent branches/],
  // 원격의 규칙(보호한 브랜치, 서버의 훅)이 막은 것과 내가 뒤처진 것은 할 일이 다르다.
  ["GIT_REFUSED", /\[remote rejected\]/],
  ["GIT_REJECTED", /\[rejected\]|non-fast-forward|fetch first/],
  ["GIT_UNMERGED", /is not fully merged/],
  ["GIT_EXISTS", /a branch named '.*' already exists/],
  ["GIT_DIRTY", /would be overwritten by|Please commit your changes or stash them|You have unstaged changes|Your index contains uncommitted changes/],
  ["GIT_CONFLICT", /^CONFLICT \(|needs merge|fix conflicts and then|could not apply|unmerged files/m],
  ["GIT_NOTHING", /nothing to commit|nothing added to commit/],
];
export function gitError(reply: GitReply, fallback: GitErrorCode = "GIT_FAILED"): RelayError {
  // CONFLICT 줄은 표준 출력으로 나온다.
  const text = `${reply.err}\n${reply.out.subarray(-TAIL).toString("utf8")}`, [code, pattern] = REASONS.find(([, one]) => one.test(text)) ?? [fallback];
  const rows = reply.err.split("\n"), lines = rows.map((line) => line.trim()).filter(Boolean), detail = (pattern && lines.find((line) => pattern.test(line))) ?? lines.findLast((line) => /^(?:fatal|error):/.test(line)) ?? lines.at(-1) ?? "";
  // 덮일 파일은 탭으로 들여 적는다.
  const files = code === "GIT_DIRTY" ? rows.filter((line) => line.startsWith("\t")).map((line) => line.slice(1)) : [];
  return gitFail(code, { detail: detail.slice(0, 500), ...(files.length ? { files: files.slice(0, 20) } : {}) });
}
