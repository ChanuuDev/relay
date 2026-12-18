import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { checkSchema, restoreRows, sanitize, seal, tables, unseal, type Rows } from "../src/stage/snapshot";
import columns from "../src/stage/columns.json";
import { Stage } from "../src/stage/store";
import { temporary, cleanup } from "./helpers";

const key = randomBytes(32).toString("hex"), now = new Date().toISOString();
function sample() {
  const rows = Object.fromEntries(tables.map(t => [t, []])) as unknown as Rows;
  rows.notes.push({ id: "old", user_id: "owner", title: "private", name: "", body: "private", parent_id: null, kind: "note", revision: 1, created_at: 1, updated_at: 2 });
  rows.notes_meta.push({ user_id: "owner", revision: 1 });
  return rows;
}

test("모르는 표·열·JSON과 손상 파일을 거절한다", () => {
  expect(() => checkSchema({ ...columns, extra: "id" })).toThrow();
  expect(() => checkSchema({ ...columns, notes: columns.notes + " token" })).toThrow();
  const rows = sample();
  rows.notes[0].file = { format: "text", token: true };
  expect(() => sanitize(rows, now, Buffer.alloc(0))).toThrow();
  const orphan = sample();
  orphan.notes[0].parent_id = "missing";
  expect(() => sanitize(orphan, now, Buffer.alloc(0))).toThrow();
  const bad = sample();
  bad.note_images.push({ data: "", id: "bad", size: 0 });
  expect(() => sanitize(bad, now, Buffer.alloc(0))).toThrow();
});
test("복원 실패·중단 시 기존 세대를 유지하고 만료·변조된 사본을 거절한다", () => {
  const dir = temporary();
  try {
    const stage = new Stage(dir);
    stage.create();
    stage.activate(stage.createGeneration("old").generation);
    stage.createGeneration("next", {}, true);
    expect(stage.generations().map(x => x.generation)).toEqual(["old"]);
    const item = sanitize(sample(), now, Buffer.alloc(0));
    const bytes = seal(item, key);
    bytes[30] ^= 1;
    expect(() => unseal(bytes, key)).toThrow();
    item.takenAt = new Date(0).toISOString();
    expect(() => unseal(seal(item, key), key)).toThrow();
    stage.createGeneration("expired", { snapshot: item.id, takenAt: item.takenAt });
    expect(() => stage.activate("expired")).toThrow();
    expect(stage.need().generation).toBe("old");
  } finally { cleanup(dir); }
});
test("활성 실행·예약과 운영 기기·경로를 제거한다", () => {
  const rows = sample();
  rows.chat_threads.push({ state: "working", active_session_key: "private", execution_device_id: "private" });
  rows.bot_runs.push({ state: "running", resume: true, session_key: "private" });
  rows.bot_schedules.push({ enabled: true, next_at: now, text: "private" });
  const item = unseal(seal(sanitize(rows, now, Buffer.alloc(0)), key), key);
  expect(JSON.stringify(item)).not.toContain("private");
  expect(item.rows.bot_runs[0].state).toBe("interrupted");
  expect(item.rows.bot_schedules[0].enabled).toBe(false);
});
test("현재 PostgreSQL 스키마에 정제본을 넣고 새 소유자와 메모 참조를 검증한다", async () => {
  const db = new PGlite();
  try {
    for (const file of (await Array.fromAsync(new Bun.Glob("server/drizzle/*.sql").scan("."))).sort()) await db.exec(await Bun.file(file).text());
    const schema = await db.query<{ name: string; fields: string }>("SELECT table_name AS name,string_agg(column_name,' ' ORDER BY ordinal_position) AS fields FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name");
    checkSchema(Object.fromEntries(schema.rows.map(x => [x.name, x.fields])));
    await db.exec("INSERT INTO users(id,name) VALUES ('test','test'); INSERT INTO notes_meta VALUES ('test',0)");
    const rows = sample();
    rows.notes.push({ ...rows.notes[0], id: "child", parent_id: "old" });
    await restoreRows(unseal(seal(sanitize(rows, now, Buffer.alloc(0)), key), key), "test", "test", (sql, params) => db.query(sql, params));
    expect((await db.query("SELECT n.id FROM notes n JOIN notes p ON n.parent_id=p.id WHERE n.user_id='test'")).rows).toHaveLength(1);
  } finally { await db.close(); }
}, 30000);
