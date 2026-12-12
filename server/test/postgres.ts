import { randomBytes } from "node:crypto";
import pg from "pg";
import { connectPostgres, migratePostgres, type Db } from "../src/db/database.js";

/**
 * 진짜 PostgreSQL로 잠금과 동시성을 시험할 때의 관리자 주소(RELAY_TEST_PG_URL). 없으면 그 시험은 건너뛴다(통과로 세지 않는다).
 * 시험마다 이름이 무작위인 새 DB를 만들고, 그 이름이 맞을 때만 지운다. 주어진 DB 자체에는 아무것도 쓰지 않는다.
 */
export const TEST_PG_URL = process.env.RELAY_TEST_PG_URL?.trim() || null;
const NAME = /^relay_test_[0-9a-f]{16}$/;

/** folder를 주면 그 폴더의 SQL까지만 올린 DB를 만든다(옛 버전에서 올리는 시험). */
export async function temporaryPostgres(folder?: string): Promise<{ url: string; db: Db; query: (text: string, values?: unknown[]) => Promise<pg.QueryResult>; close: () => Promise<void> }> {
  if (!TEST_PG_URL) throw new Error("RELAY_TEST_PG_URL이 없습니다.");
  const name = `relay_test_${randomBytes(8).toString("hex")}`;
  const admin = new pg.Client({ connectionString: TEST_PG_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const target = new URL(TEST_PG_URL); target.pathname = `/${name}`;
  const url = target.toString();
  await migratePostgres(url, folder);
  const { db, close } = await connectPostgres(url, 8);
  const raw = new pg.Pool({ connectionString: url, max: 2 });
  raw.on("error", () => {});
  return { url, db, query: (text, values) => raw.query(text, values), close: async () => {
    await close(); await raw.end();
    if (!NAME.test(name)) throw new Error("시험 DB가 아닙니다.");
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end();
  } };
}
