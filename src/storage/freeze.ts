import { Database } from "bun:sqlite";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { RelayError } from "../errors";
import { writeJson } from "./profile";

/** 옮기는 동안 예전 저장소(relay.db)에 쓰지 못하게 하는 표시. 전환이 끝나거나 그만둘 때 지운다. 읽기는 막지 않는다. */
export interface Freeze { schemaVersion: 1; job: string; at: string }
const file = (dataDirectory: string) => path.join(dataDirectory, "storage.freeze.json");

export function readFreeze(dataDirectory: string): Freeze | null {
  if (!existsSync(file(dataDirectory))) return null;
  try { return JSON.parse(readFileSync(file(dataDirectory), "utf8")) as Freeze; } catch { return { schemaVersion: 1, job: "?", at: "" }; }
}
export const freezeLegacy = (dataDirectory: string, job: string) => writeJson(file(dataDirectory), { schemaVersion: 1, job, at: new Date().toISOString() } satisfies Freeze);
export const thawLegacy = (dataDirectory: string) => rmSync(file(dataDirectory), { force: true });

/**
 * 열린 채로 남은 연결이 있는지. 얼리기 전에 연 프로그램은 이 표시를 보지 않으므로 따로 확인한다.
 * 마지막 연결이 닫히면 SQLite가 -wal 파일을 지운다. 한 번 열었다 닫아도 남아 있으면 다른 프로그램이 쥐고 있는 것이다.
 */
export async function legacyInUse(databasePath: string, waitMs = 6_000): Promise<boolean> {
  // macOS의 SQLite는 닫아도 -wal을 남긴다.
  if (!existsSync(databasePath) || process.platform === "darwin") return false;
  for (const deadline = Date.now() + waitMs; ;) {
    if (!existsSync(`${databasePath}-wal`)) return false;
    try { const db = new Database(databasePath); try { db.exec("PRAGMA busy_timeout = 1000"); db.query("SELECT count(*) FROM sqlite_master").get(); } finally { db.close(); } } catch { /* 쓰는 중이다 */ }
    if (!existsSync(`${databasePath}-wal`)) return false;
    if (Date.now() > deadline) return true;
    await Bun.sleep(200);
  }
}
export function assertNotFrozen(dataDirectory: string) {
  const frozen = readFreeze(dataDirectory);
  if (frozen) throw new RelayError("STORE_FROZEN", `기록을 PostgreSQL로 옮기는 중이라 잠시 쓸 수 없습니다. 옮기기가 멈춰 있으면 \`relay storage cutover --job ${frozen.job}\`로 이어 가거나 --abort로 그만두세요.`, 5, 503);
}
