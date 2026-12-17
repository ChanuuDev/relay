import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_FOLDER, migratePostgres, openPglite } from "../src/db/database.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const migrationCount = () => readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith(".sql")).length;

describe("마이그레이션", () => {
  it("저널과 SQL 파일이 하나씩 짝을 이루고 시각이 늘어난다", () => {
    const journal = JSON.parse(readFileSync(path.join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8")) as { entries: { idx: number; when: number; tag: string }[] };
    const files = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith(".sql")).map((name) => name.slice(0, -4)).sort();
    expect(journal.entries.map((entry) => entry.tag)).toEqual(files);
    journal.entries.forEach((entry, index) => { expect(entry.idx).toBe(index); if (index) expect(entry.when).toBeGreaterThan(journal.entries[index - 1]!.when); });
  });

  it("빈 DB에서 최신까지 올라가고 DB마다 식별자가 다르다", async () => {
    const a = await openPglite(), b = await openPglite();
    try {
      const id = async (db: typeof a.db) => ((await db.execute(sql`SELECT backend_id FROM storage_identity`)) as unknown as { rows: { backend_id: string }[] }).rows[0]!.backend_id;
      expect(await id(a.db)).toMatch(/^db_[0-9a-f]{32}$/);
      expect(await id(a.db)).not.toBe(await id(b.db));
    } finally { await a.close(); await b.close(); }
  });

  it.skipIf(!TEST_PG_URL)("PostgreSQL 16: 자료가 있는 1.25.0의 DB(0009)를 올려도 있던 자료는 그대로다", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "relay-drizzle-"));
    let pg: Awaited<ReturnType<typeof temporaryPostgres>> | null = null;
    try {
      cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
      const file = path.join(folder, "meta/_journal.json"), journal = JSON.parse(readFileSync(file, "utf8")) as { entries: { idx: number }[] };
      writeFileSync(file, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 9) }));
      const db = pg = await temporaryPostgres(folder);
      const tables = async () => (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1")).rows.map((row) => row.table_name as string);
      const before = await tables();
      expect(before).not.toContain("chat_threads");
      await db.query("INSERT INTO users(id,name) VALUES ('u1','가'),('u2','나')");
      await db.query("INSERT INTO devices(id,user_id,name) VALUES ('d1','u1','pc'),('d2','u1','pc'),('d3','u2','pc')");
      await db.query("INSERT INTO sessions(id,user_id,device_id,provider,agent,provider_session_id,working_directory,summary,created_at,updated_at) VALUES ('ses_1','u1','d1','openai','codex','s-1','C:/w','한글 요약 🙂',now(),now())");
      await db.query("INSERT INTO notes(id,user_id,kind,title,body,created_at,updated_at,revision) VALUES ('n1','u1','note','설계','본문',1,2,1)");
      const digest = async () => (await db.query("SELECT (SELECT json_agg(t ORDER BY t.id) FROM users t)::text||(SELECT json_agg(t ORDER BY t.id) FROM devices t)::text||(SELECT json_agg(t ORDER BY t.id) FROM sessions t)::text||(SELECT json_agg(t ORDER BY t.id) FROM notes t)::text AS v")).rows[0].v as string;
      const kept = await digest();
      await migratePostgres(db.url);
      await migratePostgres(db.url);
      expect(await digest()).toBe(kept);
      const after = await tables();
      expect(before.filter((name) => !after.includes(name))).toEqual([]);
      expect(after).toEqual(expect.arrayContaining(["chat_threads", "chat_dispatch", "storage_identity", "migration_jobs"]));
      expect((await db.query("SELECT count(*)::int AS n FROM storage_identity")).rows[0].n).toBe(1);
    } finally { await pg?.close(); rmSync(folder, { recursive: true, force: true }); }
  });

  it.skipIf(!TEST_PG_URL)("PostgreSQL 16: 동시에 올려도 한 번만 적용되고 채팅 제약이 지켜진다", async () => {
    const pg = await temporaryPostgres();
    try {
      await Promise.all([migratePostgres(pg.url), migratePostgres(pg.url), migratePostgres(pg.url)]);
      expect((await pg.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0].n).toBe(migrationCount());
      await pg.query("INSERT INTO users(id,name) VALUES ('u1','a'),('u2','b')");
      await pg.query("INSERT INTO devices(id,user_id,name) VALUES ('d1','u1','pc'),('d2','u2','pc')");
      const thread = (user: string, device: string) => pg.query("INSERT INTO chat_threads(user_id,id,adapter_id,target_id,execution_device_id) VALUES ($1,'cht_1','native','native:b',$2)", [user, device]);
      await expect(thread("u1", "d2")).rejects.toThrow(/foreign key/);
      await thread("u1", "d1"); await thread("u2", "d2");
      const turn = (id: string, state: string, accepted: string | null = null) => pg.query("INSERT INTO chat_turns(user_id,thread_id,id,request_id,request_hash,reply_id,target_engine,state,accepted_at) VALUES ('u1','cht_1',$1,$1,'h',$1,'claude',$2,$3)", [id, state, accepted]);
      await turn("t1", "queued");
      await expect(turn("t2", "uncertain")).rejects.toThrow(/uq_chat_active_turn/);
      await expect(turn("t3", "done")).rejects.toThrow(/check constraint/);
      await turn("t3", "done", new Date().toISOString());
      await pg.query("INSERT INTO chat_messages(user_id,thread_id,id,seq,turn_id,role) VALUES ('u1','cht_1','m1',1,'t1','user')");
      await pg.query("DELETE FROM chat_threads WHERE user_id='u1'");
      expect((await pg.query("SELECT (SELECT count(*) FROM chat_messages)::int + (SELECT count(*) FROM chat_turns)::int AS n")).rows[0].n).toBe(0);
      expect((await pg.query("SELECT count(*)::int AS n FROM chat_threads")).rows[0].n).toBe(1);
    } finally { await pg.close(); }
  });
});
