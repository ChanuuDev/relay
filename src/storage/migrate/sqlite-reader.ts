import { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { DB_VERSION, openDatabase } from "../../db/database";
import schema from "../../db/migrations/020_init.sql" with { type: "text" };
import { RelayError } from "../../errors";

/*
 * 옮길 relay.db를 읽는다. 원본은 읽기 전용으로만 열고, 쓰는 중인 내용(WAL)까지 담긴 사본을 따로 떠서 그 사본만 읽는다.
 * 옛 버전이면 사본에서만 최신 구조로 올린다.
 */

const userVersion = (db: Database) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;

/** 표마다의 열 이름. 이름이 하나라도 다르면 이 변환기가 아는 저장소가 아니다. */
function structure(db: Database): Map<string, string[]> {
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
  return new Map(tables.map((table) => [table, (db.query(`SELECT name FROM pragma_table_info('${table.replaceAll("'", "''")}') ORDER BY name`).all() as { name: string }[]).map((row) => row.name)]));
}

/** 이 변환기가 모르는 것이 있으면 무엇인지 돌려준다. */
function unknownParts(db: Database): string[] {
  const expected = new Database(":memory:");
  try {
    expected.exec(schema as unknown as string);
    const want = structure(expected), have = structure(db), found: string[] = [];
    for (const [table, columns] of have) {
      const known = want.get(table);
      if (!known) { found.push(table); continue; }
      found.push(...columns.filter((column) => !known.includes(column)).map((column) => `${table}.${column}`));
    }
    for (const [table, columns] of want) {
      const there = have.get(table);
      if (!there) { found.push(`${table}(없음)`); continue; }
      found.push(...columns.filter((column) => !there.includes(column)).map((column) => `${table}.${column}(없음)`));
    }
    return found;
  } finally { expected.close(); }
}

/** 원본을 건드리지 않고 사본을 뜬다. 사본의 경로를 돌려주는 대신 연 사본을 건넨다. */
export function copySqlite(source: string, target: string): { version: number } {
  if (!existsSync(source)) throw new RelayError("NOT_FOUND", "옮길 relay.db가 없습니다.", 3, 404);
  rmSync(target, { force: true });
  const db = new Database(source, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    const version = userVersion(db);
    if (version > DB_VERSION) throw new RelayError("SCHEMA_MISMATCH", `relay.db가 더 새로운 버전의 것입니다(${version}). Relay를 새 버전으로 바꾸세요.`, 5, 503);
    db.query("VACUUM INTO ?").run(target);
    return { version };
  } finally { db.close(); }
}

/** 사본이 온전한지 보고 읽기 전용으로 연다. 옛 버전이면 사본만 최신 구조로 올린다. */
export function openCopy(target: string): Database {
  const check = (db: Database) => {
    const broken = (db.query("PRAGMA integrity_check").all() as { integrity_check: string }[]).map((row) => row.integrity_check).filter((line) => line !== "ok");
    if (broken.length) throw new RelayError("STORAGE_ERROR", `relay.db가 손상돼 있습니다(${broken.length}곳). 원본을 고치거나 백업에서 되살린 뒤 다시 하세요.`, 5, 503);
    const lost = db.query("PRAGMA foreign_key_check").all() as { table: string }[];
    if (lost.length) throw new RelayError("STORAGE_ERROR", `relay.db에 짝을 잃은 기록이 ${lost.length}건 있습니다(${[...new Set(lost.map((row) => row.table))].join(", ")}).`, 5, 503);
  };
  let db = new Database(target, { strict: true });
  try {
    check(db);
    if (userVersion(db) < DB_VERSION) {
      db.close();
      // openDatabase는 열면서 구조를 올린다. 경로가 사본이라 원본은 그대로다.
      openDatabase({ dataDirectory: path.dirname(target), databasePath: target, webHost: "127.0.0.1", webPort: 7474, retentionDays: 0 }).close();
      db = new Database(target, { strict: true });
      check(db);
    }
    const unknown = unknownParts(db);
    if (unknown.length) throw new RelayError("SCHEMA_MISMATCH", `relay.db에 이 버전이 모르는 구조가 있어 옮기지 않았습니다: ${unknown.slice(0, 8).join(", ")}`, 5, 503);
    db.close();
    db = new Database(target, { readonly: true, strict: true });
    db.exec("PRAGMA query_only = ON");
    return db;
  } catch (error) { try { db.close(); } catch { /* 이미 닫았다 */ } throw error; }
}

/** 열쇠 순서로 한 줄씩 읽는다. 사본은 바뀌지 않으므로 한 번에 훑어도 같은 시점이다. */
export function* readTable(db: Database, table: string, order: readonly string[]): Generator<Record<string, unknown>> {
  yield* db.query(`SELECT * FROM ${table} ORDER BY ${order.join(", ")}`).iterate() as IterableIterator<Record<string, unknown>>;
}

export function readRevision(db: Database, table: string, key = "revision"): number {
  return (db.query(`SELECT value FROM ${table} WHERE key = ?`).get(key) as { value: number } | null)?.value ?? 0;
}
