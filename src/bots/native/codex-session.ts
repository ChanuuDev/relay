import { closeSync, constants, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ChatContext } from "@relay/core";
import { isRecord, numberOf } from "./progress";

/**
 * Codex가 남기는 세션 기록(`$CODEX_HOME/sessions/<년>/<월>/<일>/rollout-…-<세션 ID>.jsonl`)에서 컨텍스트 사용량을 읽는다.
 * 이어 가는 세션의 현재 사용량과 한도를 함께 가져온다.
 */

/** 뒤져 볼 날 폴더 수. 이보다 오래된 세션을 이어 가면 사용량을 보이지 않는다. */
const DAYS = 90;
const TAIL = 512 * 1024;

const found = new Map<string, string>();

const newest = (directory: string): string[] => {
  try { return readdirSync(directory).filter((name) => /^\d+$/.test(name)).sort().reverse(); } catch { return []; }
};

/** 세션 기록 파일. 새 날짜부터 찾는다. */
function rolloutOf(home: string, sessionId: string, days = DAYS): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const key = path.join(home, sessionId);
  const known = found.get(key);
  if (known && existsSync(known)) return known;
  const root = path.join(home, "sessions");
  let left = days;
  for (const year of newest(root)) for (const month of newest(path.join(root, year))) for (const day of newest(path.join(root, year, month))) {
    if (left-- <= 0) return null;
    const directory = path.join(root, year, month, day);
    let name: string | undefined;
    try { name = readdirSync(directory).find((entry) => entry.startsWith("rollout-") && entry.endsWith(`-${sessionId}.jsonl`)); } catch { continue; }
    if (!name) continue;
    const file = path.join(directory, name);
    found.set(key, file);
    return file;
  }
  return null;
}

/** 전환 전 Relay가 만든 이 대화 한 건만 이어 간다. 원본과 이미 이어 간 사본은 그대로 둔다. */
export function copyRelayRollout(source: string, home: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id) || rolloutOf(home, id, Infinity)) return;
  const file = rolloutOf(source, id, Infinity);
  if (!file) return;
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(Math.min(fstatSync(fd).size, 1024 * 1024));
    const line = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0)).split("\n", 1)[0]!;
    let meta: unknown;
    try { meta = JSON.parse(line); } catch { return; } // 출처를 확인할 수 없으면 기존의 세션 부재 처리에 맡긴다.
    if (!isRecord(meta) || meta.type !== "session_meta" || !isRecord(meta.payload) || meta.payload.id !== id || meta.payload.originator !== "relay") return;
  } finally { closeSync(fd); }
  const target = path.join(home, path.relative(source, file));
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  copyFileSync(file, target, constants.COPYFILE_EXCL);
}

/** 파일의 끝부분. */
function tail(file: string): string {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(TAIL, size);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally { closeSync(fd); }
}

/** 기록의 마지막 `token_count` 줄이 적은 사용량. */
export function contextOfRollout(text: string): ChatContext | null {
  const lines = text.split("\n");
  for (let at = lines.length - 1; at >= 0; at--) {
    if (!lines[at]!.includes('"token_count"')) continue;
    let event: unknown;
    try { event = JSON.parse(lines[at]!); } catch { continue; }
    const payload = isRecord(event) && isRecord(event.payload) ? event.payload : null;
    const info = payload?.type === "token_count" && isRecord(payload.info) ? payload.info : null;
    const used = info && isRecord(info.last_token_usage) ? numberOf(info.last_token_usage.input_tokens) : null;
    if (!info || !used) continue;
    const window = numberOf(info.model_context_window);
    return { used, ...(window ? { window } : {}) };
  }
  return null;
}

export function codexContext(sessionId: string, home = process.env.CODEX_HOME?.trim() || path.join(homedir(), ".codex")): ChatContext | null {
  const file = rolloutOf(home, sessionId);
  return file ? contextOfRollout(tail(file)) : null;
}
