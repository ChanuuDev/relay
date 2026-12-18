import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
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
test("파일 참조의 원본 크기와 형식을 대조하고 복원 전에 바이트를 다시 검증한다", () => {
  const rows = sample();
  const data = readFileSync("src/web/public/icons/stage/app-192.png"), id = createHash("sha256").update(data).digest("hex");
  rows.note_images.push({ id, type: "image/png", size: data.length, data: "\\x" + data.toString("hex") });
  rows.notes[0].file = { format: "image", type: "image/png", size: 99, blob: id };
  expect(() => sanitize(structuredClone(rows), now, data)).toThrow();
  rows.notes[0].file = { format: "image", type: "image/png", size: data.length, blob: id };
  const item = sanitize(rows, now, data);
  expect(item.rows.notes[0].file).toMatchObject({ blob: item.rows.note_images[0].id, size: item.rows.note_images[0].size });
  item.rows.note_images[0].size = 999;
  expect(() => unseal(seal(item, key), key)).toThrow();
});

test("담당 봇이 있는 안건 연결과 이벤트 예약의 참조를 보존한다", () => {
  const rows = sample();
  rows.native_bots.push({ id: "bot", enabled: true });
  rows.chat_rooms.push({ id: "room", host_bot_id: "bot" });
  rows.chat_room_agendas.push({ room_id: "room", links: [{ kind: "note", id: "old", title: "private", bot: { botId: "bot", name: "private" } }] });
  rows.bot_schedules.push({ bot_id: "bot", enabled: true, rule: { kind: "event", on: { type: "task", statuses: ["doing"], project: null } } });
  const copy = unseal(seal(sanitize(rows, now, Buffer.alloc(0)), key), key).rows;
  expect(copy.chat_room_agendas[0].links).toMatchObject([{ id: copy.notes[0].id, bot: { botId: copy.native_bots[0].id } }]);
  expect(copy.bot_schedules[0].enabled).toBe(false);
  expect(copy.bot_schedules[0].rule).toMatchObject({ on: { statuses: ["doing"] } });
});

test("누락된 업무 참조와 정제본의 미등록 표·열·JSON·실행 자격을 거절한다", () => {
  const rows = sample();
  rows.tasks.push({ id: "task", notes: ["missing"] });
  expect(() => sanitize(rows, now, Buffer.alloc(0))).toThrow();
  for (const change of [
    (copy: Rows) => Object.assign(copy, { api_tokens: [] }),
    (copy: Rows) => { copy.notes[0].extra = true; },
    (copy: Rows) => { copy.notes[0].file = { format: "text", extra: true }; },
    (copy: Rows) => { copy.bot_profiles.push({ secret_json: { token: "private" } }); },
    (copy: Rows) => { copy.chat_threads.push({ state: "working" }); },
    (copy: Rows) => { copy.chat_messages.push({ attachments: [{ kind: "note", id: "missing" }] }); },
  ]) {
    const item = sanitize(sample(), now, Buffer.alloc(0));
    change(item.rows);
    for (const table of tables) item.report[table] = item.rows[table].length;
    expect(() => unseal(seal(item, key), key)).toThrow();
  }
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
