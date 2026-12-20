import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_NATIVE_BOT_REVISIONS, type NativeBotRevision, type NativeBotRevisionBy } from "@relay/core";

/**
 * 봇의 성격(SOUL.md)과 기억 파일의 변경 이력. 봇의 집 폴더 밖(`<저장소>/bot-history/<봇 ID>/`)에 둔다.
 * 집 폴더는 봇의 작업 폴더라 봇이 고칠 수 있지만, 이력은 Relay만 적는다. 그래서 고정 영역을 직접 고쳐도 이력의 글로 되돌릴 수 있다.
 *
 * 글 하나(`soul`, `memory/<파일 이름>`)마다 폴더 하나이고, 변경마다 `<번호 6자리>.json` 하나다.
 */

export type Revision = NativeBotRevision & { text: string };
export type RevisionInput = { by: NativeBotRevisionBy; note: string; text: string; removed?: boolean; runId?: string; chatId?: string };

/** 글의 버전: 내용의 SHA-256 앞 12자. */
export const versionOf = (text: string) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);

export const historyRoot = (botsDirectory: string, botId: string) => path.join(path.dirname(botsDirectory), "bot-history", botId);
const FILE = /^(\d{6})\.json$/;

/** 이력 폴더. key는 `soul`이거나 `memory/<한 층의 .md 이름>`이다(이름은 부르는 쪽이 검사한다). */
const folderOf = (root: string, key: string) => path.join(root, ...key.split("/"));

function numbers(folder: string): number[] {
  try { return readdirSync(folder).flatMap((name) => { const match = FILE.exec(name); return match ? [Number(match[1])] : []; }).sort((a, b) => a - b); } catch { return []; }
}

function load(folder: string, rev: number): Revision | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(folder, `${String(rev).padStart(6, "0")}.json`), "utf8")) as Partial<Revision>;
    if (typeof parsed.text !== "string" || typeof parsed.at !== "number") return null;
    return {
      rev, at: parsed.at, by: parsed.by === "bot" || parsed.by === "direct" ? parsed.by : "owner", note: typeof parsed.note === "string" ? parsed.note : "",
      size: Buffer.byteLength(parsed.text, "utf8"), version: versionOf(parsed.text), text: parsed.text,
      ...(parsed.removed ? { removed: true } : {}), ...(typeof parsed.runId === "string" ? { runId: parsed.runId } : {}), ...(typeof parsed.chatId === "string" ? { chatId: parsed.chatId } : {}),
    };
  } catch { return null; }
}

/** 변경 이력(새것이 앞). 글은 싣지 않는다. */
export function revisions(root: string, key: string): NativeBotRevision[] {
  const folder = folderOf(root, key);
  return numbers(folder).reverse().flatMap((rev) => { const found = load(folder, rev); if (!found) return []; const { text: _text, ...meta } = found; return [meta]; });
}

export function revision(root: string, key: string, rev: number): Revision | null {
  return load(folderOf(root, key), rev);
}

export function latest(root: string, key: string): Revision | null {
  const folder = folderOf(root, key);
  for (const rev of numbers(folder).reverse()) { const found = load(folder, rev); if (found) return found; }
  return null;
}

/**
 * 변경 한 건을 적는다. 마지막 기록과 글이 같으면(지운 상태도 같으면) 새로 적지 않고 그 기록을 돌려준다.
 * 번호는 파일을 새로 만드는 데 성공한 쪽이 갖는다(동시에 적어도 겹치지 않는다).
 */
export function record(root: string, key: string, input: RevisionInput, now = Date.now()): Revision {
  const folder = folderOf(root, key);
  const last = latest(root, key);
  if (last && last.text === input.text && Boolean(last.removed) === Boolean(input.removed)) return last;
  mkdirSync(folder, { recursive: true });
  const body = JSON.stringify({ at: now, by: input.by, note: input.note, text: input.text, ...(input.removed ? { removed: true } : {}), ...(input.runId ? { runId: input.runId } : {}), ...(input.chatId ? { chatId: input.chatId } : {}) });
  for (let rev = (numbers(folder).at(-1) ?? 0) + 1, tries = 0; tries < 50; rev += 1, tries += 1) {
    const file = path.join(folder, `${String(rev).padStart(6, "0")}.json`);
    try { writeFileSync(file, body, { encoding: "utf8", flag: "wx" }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    prune(folder);
    return load(folder, rev)!;
  }
  throw new Error("변경 이력을 적지 못했습니다.");
}

function prune(folder: string) {
  const all = numbers(folder);
  for (const rev of all.slice(0, Math.max(0, all.length - MAX_NATIVE_BOT_REVISIONS))) rmSync(path.join(folder, `${String(rev).padStart(6, "0")}.json`), { force: true });
}

/** 봇을 집 폴더까지 지울 때 이력도 지운다. */
export function removeHistory(botsDirectory: string, botId: string): void {
  try { rmSync(historyRoot(botsDirectory, botId), { recursive: true, force: true }); } catch { /* 잠긴 파일은 남는다. 해롭지 않다 */ }
}

/** 파일을 한 번에 바꾼다(쓰다 만 글이 남지 않게 옆에 쓰고 이름을 바꾼다). */
export function writeWhole(file: string, text: string): void {
  const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(temp, text, "utf8");
  try { renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}

/** 프로세스가 사라져도 풀리는 파일별 잠금. 원본을 바꾸기 전에 이력 복구에 필요한 정보만 남긴다. */
export function editMemory<T>(root: string, key: string, file: string, action: (commit: (input: RevisionInput) => void) => T): T {
  const folder = folderOf(root, key);
  mkdirSync(folder, { recursive: true });
  const lock = new Database(path.join(folder, "write.lock"), { create: true });
  const pending = path.join(folder, "pending.json");
  function recover() {
    let input: RevisionInput;
    try { input = JSON.parse(readFileSync(pending, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    let current: string | null;
    try { current = readFileSync(file, "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; current = null; }
    if (current === (input.removed ? null : input.text)) record(root, key, input);
    rmSync(pending, { force: true });
  }
  try {
    lock.exec("PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE");
    recover();
    return action(input => {
      writeWhole(pending, JSON.stringify(input));
      if (input.removed) rmSync(file);
      else writeWhole(file, input.text);
      try { recover(); } catch {
        try { recover(); } catch { throw new Error("기억 원본은 변경됐습니다. 이력은 다음 조회 때 복구합니다."); }
      }
    });
  } finally { lock.close(); }
}
