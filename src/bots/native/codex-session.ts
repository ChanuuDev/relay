import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { ChatContext } from "@relay/core";
import { isRecord, numberOf } from "./progress";

/**
 * Codex가 남기는 세션 기록(`~/.codex/sessions/<년>/<월>/<일>/rollout-…-<세션 ID>.jsonl`)에서 컨텍스트 사용량을 읽는다.
 * `codex exec --json`이 알려 주는 토큰 수는 세션 전체의 합이라, 지금 얼마나 찼는지는 여기에만 있다.
 */

/** 뒤져 볼 날 폴더 수. 이보다 오래된 세션을 이어 가면 사용량을 보이지 않는다. */
const DAYS = 90;
const TAIL = 512 * 1024;

const found = new Map<string, string>();

const newest = (directory: string): string[] => {
  try { return readdirSync(directory).filter((name) => /^\d+$/.test(name)).sort().reverse(); } catch { return []; }
};

/** 세션 기록 파일. 새 날짜부터 찾는다. */
function rolloutOf(sessionId: string): string | null {
  const known = found.get(sessionId);
  if (known) return known;
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const root = path.join(process.env.CODEX_HOME?.trim() || path.join(homedir(), ".codex"), "sessions");
  let left = DAYS;
  for (const year of newest(root)) for (const month of newest(path.join(root, year))) for (const day of newest(path.join(root, year, month))) {
    if (left-- <= 0) return null;
    const directory = path.join(root, year, month, day);
    let name: string | undefined;
    try { name = readdirSync(directory).find((entry) => entry.startsWith("rollout-") && entry.endsWith(`-${sessionId}.jsonl`)); } catch { continue; }
    if (!name) continue;
    const file = path.join(directory, name);
    found.set(sessionId, file);
    return file;
  }
  return null;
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

export function codexContext(sessionId: string): ChatContext | null {
  const file = rolloutOf(sessionId);
  return file ? contextOfRollout(tail(file)) : null;
}
