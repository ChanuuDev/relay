import { createHash, randomBytes } from "node:crypto";
import { TRANSFER_BATCH_ROWS, TRANSFER_ENTITIES, transferText, type StorageDomain, type TransferExport, type TransferJob, type TransferManifest, type TransferRow } from "@relay/core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { FakePc } from "./chat-kit.js";
import { testApp, type TestApp } from "./helpers.js";
import { TEST_PG_URL, temporaryPostgres } from "./postgres.js";

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const AT = "2026-10-01T00:00:00.000Z";
type Rows = Record<string, TransferRow[]>;

/** 표의 열을 모두 갖춘 행. 원본을 행으로 바꾸는 쪽(PC)이 할 일을 시험에서 짧게 대신한다. */
const row = (entity: string, data: Record<string, unknown>, extra: { id?: string; bytes?: string } = {}): TransferRow => {
  const spec = TRANSFER_ENTITIES.find((item) => item.name === entity)!, id = extra.id ?? JSON.stringify(spec.key.map((key) => data[key]));
  const made = { id, hash: "", data, ...(extra.bytes === undefined ? {} : { bytes: extra.bytes }) };
  return { ...made, hash: sha(transferText(made)) };
};
const session = (id: string, extra: Record<string, unknown> = {}) => row("sessions", { id, device_id: null, provider: "openai", agent: "codex", provider_session_id: `cli-${id}`, session_name: null, model: null, working_directory: "C:/work", summary: `요약 ${id}\n둘째 줄 🙂`, parent_session_id: null, metadata: {}, created_at: AT, updated_at: AT, ended_at: null, end_reason: null, status: null, pinned: false, ...extra });
const update = (id: string, sessionId: string, sequence: number, extra: Record<string, unknown> = {}) => row("session_updates", { id, session_id: sessionId, sequence, summary: `이력 ${id}`, status: null, created_at: AT, ...extra });
const activity = (id: number, sessionId: string, at = AT) => row("activity_log", { session_id: sessionId, provider: "openai", agent: "codex", created_at: at, _order: id }, { id: `[${id}]` });
const note = (id: string, extra: Record<string, unknown> = {}) => row("notes", { id, kind: "note", parent_id: null, name: "", title: id, body: `본문 ${id}`, created_at: 1, updated_at: 2, revision: 1, position: null, file: null, ...extra });
const image = (bytes: Buffer, extra: Record<string, unknown> = {}) => row("note_images", { id: sha(bytes), type: "image/png", size: bytes.length, created_at: 1, ...extra }, { bytes: bytes.toString("base64") });
const task = (id: string, extra: Record<string, unknown> = {}) => row("tasks", { id, title: id, project: "", memo: "", provider: null, status: "todo", board: false, position: null, notes: [], design: null, blueprint: null, log: [], created_at: 1, updated_at: 1, completed_at: null, revision: 1, ...extra });
const calculation = (id: string) => row("calculations", { id, expression: "0.1+0.2", result: "0.3", created_at: 1 });

const manifest = (rows: Rows, extra: Partial<TransferManifest> = {}): TransferManifest => ({
  entities: Object.fromEntries(Object.entries(rows).map(([name, items]) => [name, { count: items.length, digest: sha(items.map((item) => item.hash).sort().join("\n")) }])),
  revisions: {}, exceptions: { folders: 0, files: 0, tasks: 0 }, ...extra,
});
const batch = (entity: string, rows: TransferRow[]) => ({ entity, from: rows[0]!.id, to: rows.at(-1)!.id, hash: sha(rows.map((item) => item.hash).join("\n")), rows });
const open = async (t: TestApp, rows: Rows, extra: Partial<TransferManifest> = {}, domains: StorageDomain[] = ["general", "chat"]) => {
  const id = `mig_${randomBytes(6).toString("hex")}`, job = { id, sourceKind: "sqlite", sourceSnapshot: sha(id), domains, mappingVersion: 1, manifest: manifest(rows, extra) };
  expect((await t.post("/api/v1/storage/transfer/jobs", job)).body).toMatchObject({ stage: "copying", batches: [] });
  return { id, job };
};
const send = async (t: TestApp, id: string, rows: Rows) => {
  for (const [entity, items] of Object.entries(rows)) for (let index = 0; index < items.length; index += TRANSFER_BATCH_ROWS) {
    const response = await t.post(`/api/v1/storage/transfer/jobs/${id}/batches`, batch(entity, items.slice(index, index + TRANSFER_BATCH_ROWS)));
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }
};
const verify = async (t: TestApp, id: string, options: object = {}): Promise<TransferJob> => { const response = await t.post(`/api/v1/storage/transfer/jobs/${id}/verify`, options); expect(response.status, JSON.stringify(response.body)).toBe(200); return response.body; };
const promote = (t: TestApp, id: string) => t.post(`/api/v1/storage/transfer/jobs/${id}/promote`, {});
const move = async (t: TestApp, rows: Rows, options: object = {}, extra: Partial<TransferManifest> = {}) => { const { id } = await open(t, rows, extra); await send(t, id, rows); return { id, job: await verify(t, id, options) }; };
const everything = async (t: TestApp, query = ""): Promise<Rows> => {
  const rows: Rows = {};
  for (const entity of TRANSFER_ENTITIES) {
    let after: string | null = null;
    do {
      const page: TransferExport = (await t.get(`/api/v1/storage/transfer/export?entity=${entity.name}${query}${after ? `&after=${encodeURIComponent(after)}` : ""}`).expect(200)).body;
      for (const item of page.rows) expect(item.hash).toBe(sha(transferText(item)));
      (rows[entity.name] ??= []).push(...page.rows); after = page.next;
    } while (after);
    if (!rows[entity.name]!.length) delete rows[entity.name];
  }
  return rows;
};
const query = async <T = Record<string, unknown>>(t: TestApp, text: ReturnType<typeof sql>) => (await t.db.execute(text) as unknown as { rows: T[] }).rows;

const PICTURE = Buffer.from("89504e470d0a1a0a00ff10", "hex"), PDF = Buffer.from("%PDF-1.4 시험\n");
/** 모든 표에 한 줄 이상이 있는 저장소. */
async function fill(t: TestApp) {
  const u = t.userId, pc = await new FakePc(t, "원본 PC").connect();
  await pc.register((await query<{ engines: never[] }>(t, sql`SELECT engines FROM bot_device_bindings`))[0]!.engines);
  const chat = await pc.start("한글 질문 🙂\n둘째 줄"); await pc.run("첫 답"); await pc.post(`/api/v1/chats/${chat.thread.id}/messages`, { text: "이어서" }); await pc.run("둘째 답");
  // 스페이스 하나에 봇을 배치하고 그 채팅을 옮겨 둔다.
  await pc.post("/api/v1/chats/spaces", { id: "spc_1", name: "스페이스", workDir: null, bots: [] }).expect(201); await t.post(`/api/v1/chats/${chat.thread.id}/space`, { spaceId: "spc_1" }).expect(200);
  // 대화방 하나: 안건이 열리고 봇이 답했다. 봇끼리의 요청은 한 줄만 손으로 넣는다.
  const botId = (await query<{ id: string }>(t, sql`SELECT id FROM native_bots`))[0]!.id;
  const { room } = (await pc.post("/api/v1/chats/rooms", { name: "대화방", hostBotId: botId, bots: [botId] }).expect(201)).body;
  await pc.post(`/api/v1/chats/rooms/${room.id}/rules`, { kind: "guide", text: "한국어로 답합니다." }).expect(201);
  await pc.post(`/api/v1/chats/rooms/${room.id}/messages`, { requestId: "req-room-move", text: "방에서 한 말", attachments: [] }).expect(201); await pc.run("방의 답");
  await t.db.execute(sql`INSERT INTO chat_room_calls (user_id, room_id, id, agenda_id, kind, state, from_bot_id, to_bot_id, body, request_id) SELECT user_id, room_id, 'call_1', id, 'ask', 'done', ${botId}, ${botId}, '봐 주세요', 'req-call' FROM chat_room_agendas`);
  await t.db.execute(sql`INSERT INTO bot_schedules (user_id, id, bot_id, device_id, title, text, rule, keep, enabled) SELECT ${u}, 'sch_1', id, ${pc.deviceId}, '아침', '정리해 줘', '{"kind":"daily"}', true, false FROM native_bots`);
  await t.db.execute(sql`INSERT INTO chat_handoffs (user_id, thread_id, turn_id, mode, source_epoch, char_count, policy_version, digest) SELECT user_id, thread_id, id, 'auto', 0, 10, 1, 'd' FROM chat_turns ORDER BY created_at LIMIT 1`);
  await t.db.execute(sql`INSERT INTO sessions (id, user_id, device_id, provider, agent, provider_session_id, working_directory, summary, parent_session_id, metadata, created_at, updated_at, status, pinned) VALUES
    ('S1', ${u}, ${pc.deviceId}, 'openai', 'codex', 'cli-1', 'C:/work', '요약', NULL, '{"git":{"branch":"main"}}', '2026-10-01T00:00:00.123Z', '2026-10-02T00:00:00Z', 'done', true),
    ('S2', ${u}, NULL, 'anthropic', 'claude-code', 'cli-2', 'C:/work', '이어받음', 'S1', '{}', '2026-10-02T00:00:00Z', '2026-10-03T00:00:00Z', NULL, false)`);
  await t.db.execute(sql`INSERT INTO session_updates (id, session_id, sequence, summary, status, created_at) VALUES ('U1','S1',1,'세션 첫 기록 (훅 자동 기록)',NULL,'2026-10-01T00:00:00Z'), ('U2','S1',2,'둘','working','2026-10-02T00:00:00Z'), ('U3','S2',1,'셋','done','2026-10-02T00:00:00Z')`);
  // 지워진 세션의 활동과, 같은 시각에 생긴 두 건
  await t.db.execute(sql`INSERT INTO activity_log (user_id, session_id, provider, agent, created_at) VALUES (${u}, 'gone', 'xai', 'grok', '2026-09-01T00:00:00Z'), (${u}, 'S1', 'openai', 'codex', '2026-10-02T00:00:00Z')`);
  await t.db.execute(sql`INSERT INTO notes (id, user_id, kind, parent_id, name, title, body, created_at, updated_at, revision, position, file) VALUES
    ('F1', ${u}, 'folder', NULL, '폴더', '', '', 1, 1, 1, 1.5, NULL), ('N1', ${u}, 'note', 'F1', '', '메모', ${"본문\r\n  앞뒤 공백 "}, 1, 2, 3, NULL, NULL), ('N2', ${u}, 'note', NULL, '', '새 메모', '', 1, 2, 1, NULL, NULL),
    ('N3', ${u}, 'note', NULL, '', '문서', '', 1, 2, 1, NULL, ${JSON.stringify({ format: "pdf", type: "application/pdf", name: "a.pdf", size: PDF.length, blob: sha(PDF) })}::jsonb)`);
  for (const [data, type] of [[PICTURE, "image/png"], [PDF, "application/pdf"]] as const) await t.db.execute(sql`INSERT INTO note_images (user_id, id, type, size, data, created_at) VALUES (${u}, ${sha(data)}, ${type}, ${data.length}, decode(${data.toString("hex")}, 'hex'), 1)`);
  await t.db.execute(sql`INSERT INTO note_meta (user_id, note_id, doc_type, doc_status, superseded_by, updated_at) VALUES (${u}, 'N1', 'design', 'adopted', 'N2', 1)`);
  await t.db.execute(sql`INSERT INTO note_cards (user_id, note_id, content_hash, summary, terms, questions, updated_at) VALUES (${u}, 'N1', 'h', '카드', '["말"]', '["질문?"]', 1)`);
  await t.db.execute(sql`INSERT INTO embedding_models (user_id, model_key, name, dimensions, prompt, chunk_version, active, created_at) VALUES (${u}, 'M1', '모델', 2, '', 1, true, 1)`);
  await t.db.execute(sql`INSERT INTO note_index (user_id, note_id, model_key, input_hash, content_hash, chunk_count, status, updated_at) VALUES (${u}, 'N1', 'M1', 'i', 'c', 1, 'ready', 1)`);
  await t.db.execute(sql`INSERT INTO note_chunks (user_id, note_id, model_key, chunk_index, line_start, line_end, char_start, char_end, chunk_hash, token_count, embedding) SELECT ${u}, 'N1', 'M1', i, 1, 2, 0, 5, 'c', 3, decode('0000803f00000040', 'hex') FROM generate_series(-1, 1) i`);
  await t.db.execute(sql`INSERT INTO note_semantic_links (user_id, model_key, source_note_id, target_note_id, score, strength, source_start, source_end, target_start, target_end) VALUES (${u}, 'M1', 'N1', 'N2', 0.123456789012, 0.5, 0, 1, 0, 1)`);
  await t.db.execute(sql`INSERT INTO note_link_dismissals (user_id, a_note_id, b_note_id, dismissed_at) VALUES (${u}, 'N1', 'N2', 1)`);
  await t.db.execute(sql`INSERT INTO calculations (id, user_id, expression, result, created_at) VALUES ('C1', ${u}, '0.1+0.2', '0.30000000000000004', 1)`);
  await t.db.execute(sql`INSERT INTO tasks (user_id, id, status, design, log, created_at, updated_at, revision) VALUES (${u}, 'T1', 'done', 'N1', '[{"at":1,"text":"함"}]', 1, 1, 1)`);
  await t.db.execute(sql`INSERT INTO calendar_events (user_id, id, all_day, start_at, end_at, color, created_at, updated_at, revision) VALUES (${u}, 'E1', true, '2026-10-01', '2026-10-02', 'blue', 1, 1, 1)`);
  await t.db.execute(sql`INSERT INTO blueprints (user_id, id, slug, graph_json, created_at, updated_at, revision) VALUES (${u}, 'B1', 'plan', '{"nodes":[]}', 1, 1, 1)`);
  await t.db.execute(sql`INSERT INTO blueprint_deliveries (user_id, id, blueprint_id, compiled_hash, delivery_style, adapter_id, target_id, device_id, state, created_at, updated_at) VALUES (${u}, 'D1', 'B1', 'h', 'inline', 'native', 'native:b', ${pc.deviceId}, 'finished', 1, 1)`);
  await t.db.execute(sql`INSERT INTO bot_profiles (user_id, id, adapter_id, name, config_json, secret_json, created_at, updated_at) VALUES (${u}, 'P1', 'webhook', '알림', '{"url":"http://127.0.0.1:1/x"}', '{"token":"비밀"}', 1, 1)`);
  await t.db.execute(sql`INSERT INTO inbox_messages (user_id, id, body, source_key, created_at, updated_at) VALUES (${u}, 'I1', '보고', 'k1', 1, 1)`);
  return { pc, threadId: chat.thread.id };
}
/** PC가 하는 일: 기기 번호를 옮겨 갈 곳의 것으로 바꾼다. */
const onto = (rows: Rows, from: string, to: string): Rows => Object.fromEntries(Object.entries(rows).map(([entity, items]) => [entity, items.map((item) => row(entity, Object.fromEntries(Object.entries(item.data).map(([key, value]) => [key, (key === "device_id" || key === "execution_device_id") && value === from ? to : value])), { id: item.id, ...(item.bytes === undefined ? {} : { bytes: item.bytes }) }))]));

const opened: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of opened.splice(0)) await close(); });
const app = async (real = false, overrides: Parameters<typeof testApp>[0] = {}) => { const t = await testApp(overrides, real ? await temporaryPostgres() : undefined); opened.push(t.close); return t; };

describe.each([["PGlite", false], ["PostgreSQL 16", true]] as const)("저장소 옮기기 · %s", (_label, real) => {
  it.skipIf(real && !TEST_PG_URL)("모든 표를 내보내 다른 저장소에 넣으면 내용이 같고, 반영하기 전에는 아무것도 보이지 않는다", async () => {
    const a = await app(real), b = await app(real);
    const { pc, threadId } = await fill(a), source = await everything(a);
    expect(Object.keys(source).sort()).toEqual(TRANSFER_ENTITIES.map((item) => item.name).sort());
    // 공용 서버의 내보내기에는 Webhook 비밀이 없다.
    expect(source.bot_profiles![0]!.data).toMatchObject({ secret_json: {}, enabled: false });
    const other = await new FakePc(b, "새 PC").connect(); await b.db.execute(sql`DELETE FROM native_bots`);
    const rows = onto(source, pc.deviceId, other.deviceId), { id, job } = await move(b, rows, {}, { revisions: { notes: 7, chat: 9, docs: 2, index: 3 } });
    expect(job.report?.problems).toEqual([]);
    expect(job).toMatchObject({ stage: "verified", report: { ok: true, skipped: 0, mapped: 0 } });
    for (const counts of job.report!.entities) expect(counts).toMatchObject({ inserted: counts.staged, matched: 0, replaced: 0, kept: 0, skipped: 0, mismatched: 0 });
    expect(await everything(b)).toEqual({});
    expect((await b.get("/api/v1/chats").expect(200)).body.items).toEqual([]);

    const done = await promote(b, id);
    expect(done.body, JSON.stringify(done.body)).toMatchObject({ stage: "promoted", report: { ok: true } });
    const strip = (value: Rows) => Object.fromEntries(Object.entries(value).map(([entity, items]) => [entity, items.map((item) => JSON.stringify(Object.entries({ ...item.data, _order: null, bytes: item.bytes ?? null }).sort(([x], [y]) => (x < y ? -1 : 1)))).sort()]));
    expect(strip(await everything(b))).toEqual(strip(rows));
    expect(await query(b, sql`SELECT id FROM bot_runs ORDER BY queue_seq`)).toEqual(await query(a, sql`SELECT id FROM bot_runs ORDER BY queue_seq`));
    expect(await query(b, sql`SELECT (SELECT revision FROM notes_meta) AS notes, (SELECT revision::int >= 10 FROM chat_meta) AS chat, docs, idx FROM note_index_meta`)).toEqual([{ notes: 8, chat: true, docs: 3, idx: 4 }]);
    const detail = (await b.get(`/api/v1/chats/${threadId}`).expect(200)).body;
    expect(detail.messages.map((item: { text: string }) => item.text)).toEqual(["한글 질문 🙂\n둘째 줄", "첫 답", "이어서", "둘째 답"]);

    // 응답을 잃어 다시 불러도, 같은 자료를 새 작업으로 또 보내도 늘지 않는다.
    expect((await promote(b, id)).body.stage).toBe("promoted");
    const again = await move(b, rows);
    expect(again.job.report).toMatchObject({ ok: true, skipped: 0 });
    for (const counts of again.job.report!.entities) expect(counts, counts.entity).toMatchObject({ inserted: 0, matched: counts.staged - counts.kept });
    expect(await query(b, sql`SELECT count(*)::int AS n FROM migration_rows WHERE job_id = ${id}`)).toEqual([{ n: 0 }]);
  }, 60_000);

  it.skipIf(real && !TEST_PG_URL)("같은 CLI 세션이 다른 ID로 있으면 부모·이력·활동을 그 ID로 잇고, 같은 시각의 두 활동을 지킨다", async () => {
    const t = await app(real), u = t.userId;
    await t.db.execute(sql`INSERT INTO sessions (id, user_id, provider, agent, provider_session_id, working_directory, summary, created_at, updated_at) VALUES ('S9', ${u}, 'openai', 'codex', 'cli-S1', 'C:/work', ${"요약 S1\n둘째 줄 🙂"}, ${AT}, ${AT})`);
    await t.db.execute(sql`INSERT INTO session_updates (id, session_id, sequence, summary, created_at) VALUES ('other', 'S9', 1, '이력 U1', ${AT})`);
    const rows = { sessions: [session("S1"), session("S2", { parent_session_id: "S1" })], session_updates: [update("U1", "S1", 1), update("U2", "S1", 2), update("U3", "S2", 1)], activity_log: [activity(1, "S1"), activity(2, "S1"), activity(3, "S1"), activity(4, "S2")] };
    const { id, job } = await move(t, rows);
    expect(job.report).toMatchObject({ ok: true, mapped: 1, problems: [], skipped: 0 });
    await promote(t, id).expect(200);
    expect(await query(t, sql`SELECT id, parent_session_id AS parent FROM sessions ORDER BY id`)).toEqual([{ id: "S2", parent: "S9" }, { id: "S9", parent: null }]);
    expect(await query(t, sql`SELECT id, session_id AS session FROM session_updates ORDER BY id`)).toEqual([{ id: "U2", session: "S9" }, { id: "U3", session: "S2" }, { id: "other", session: "S9" }]);
    // 트리거가 만든 줄과 겹치지 않고 원본의 세 건이 그대로다.
    expect(await query(t, sql`SELECT session_id AS session, count(*)::int AS n FROM activity_log GROUP BY 1 ORDER BY 1`)).toEqual([{ session: "S2", n: 1 }, { session: "S9", n: 3 }]);
    expect(await query(t, sql`SELECT source_id, target_id FROM migration_id_map WHERE job_id = ${id}`)).toEqual([{ source_id: "S1", target_id: "S9" }]);
  }, 60_000);
});

describe("저장소 옮기기의 안전장치", () => {
  it("묶음은 영수증으로 한 번만 받고, 바뀐 내용·빠진 열·남의 소유자는 거절한다", async () => {
    const t = await app(), rows = { notes: [note("N1"), note("N2")] }, { id, job } = await open(t, rows), path = `/api/v1/storage/transfer/jobs/${id}/batches`;
    const first = batch("notes", [rows.notes[0]!]);
    expect((await t.post(path, first)).body).toEqual({ schemaVersion: 1, received: true });
    expect((await t.post(path, first)).body).toEqual({ schemaVersion: 1, received: false });
    expect((await t.post(path, batch("notes", [note("N1", { body: "다른 내용" })]))).body.error.code).toBe("TRANSFER_CONFLICT");
    expect((await t.post(path, { ...batch("notes", [rows.notes[1]!]), rows: [{ ...rows.notes[1]!, data: { ...rows.notes[1]!.data, body: "바꿔치기" } }] })).status).toBe(400);
    const missing = { ...rows.notes[1]!.data }; delete missing.position;
    expect((await t.post(path, batch("notes", [row("notes", missing)]))).body.error.code).toBe("TRANSFER_SCHEMA");
    expect((await t.post(path, batch("notes", [row("notes", { ...rows.notes[1]!.data, user_id: "남" })]))).status).toBe(400);
    // 덜 받은 채로는 통과하지 못한다. 중단된 자리부터 이어 보내면 된다.
    expect((await verify(t, id)).report).toMatchObject({ ok: false, problems: [expect.stringContaining("원본 2건, 받은 것 1건")] });
    expect((await promote(t, id)).body.error.code).toBe("TRANSFER_UNVERIFIED");
    expect((await t.get(`/api/v1/storage/transfer/jobs/${id}`)).body.batches).toEqual([{ entity: "notes", from: '["N1"]', to: '["N1"]', hash: first.hash, rows: 1 }]);
    await send(t, id, { notes: [rows.notes[1]!] });
    expect(await verify(t, id)).toMatchObject({ stage: "verified" });
    expect((await t.post(path, batch("notes", [note("N3")]))).body.error.code).toBe("TRANSFER_CLOSED");
    expect((await t.post("/api/v1/storage/transfer/jobs", job)).body.stage).toBe("verified");
    expect((await t.post("/api/v1/storage/transfer/jobs", { ...job, sourceSnapshot: sha("other") })).body.error.code).toBe("TRANSFER_CONFLICT");
    expect((await t.post("/api/v1/storage/transfer/jobs", { ...job, mappingVersion: 99 })).status).toBe(400);
    expect((await t.post(`/api/v1/storage/transfer/jobs/${id}/discard`, {})).body).toMatchObject({ stage: "discarded" });
    expect(await query(t, sql`SELECT count(*)::int AS n FROM migration_rows`)).toEqual([{ n: 0 }]);
    expect((await promote(t, id)).status).toBe(409);
  });

  it("다른 사용자의 같은 ID는 건드리지 않고, 그 자식도 함께 빼며, 사람이 받아들일 때만 나머지를 옮긴다", async () => {
    const t = await app();
    await t.db.execute(sql`INSERT INTO users (id, name) VALUES ('other', '남')`);
    await t.db.execute(sql`INSERT INTO notes (id, user_id, kind, title, body, created_at, updated_at, revision) VALUES ('F1', 'other', 'note', '남의 메모', '비밀', 1, 1, 1)`);
    await t.db.execute(sql`INSERT INTO sessions (id, user_id, provider, agent, provider_session_id, working_directory, summary, created_at, updated_at) VALUES ('S1', 'other', 'openai', 'codex', 'x', 'C:/', '남의 세션', ${AT}, ${AT})`);
    const rows = { sessions: [session("S1"), session("S2", { parent_session_id: "S1" })], notes: [note("F1", { kind: "folder" }), note("N1", { parent_id: "F1" })], note_cards: [row("note_cards", { note_id: "F1", content_hash: "h", summary: "카드", terms: [], questions: [], author: "", updated_at: 1 })] };
    const { id, job } = await move(t, rows);
    expect(job.stage).toBe("copying");
    expect(job.report).toMatchObject({ ok: false, skipped: 3, skips: [{ entity: "note_cards", id: '["F1"]', reason: "parent" }, { entity: "notes", id: '["F1"]', reason: "taken" }, { entity: "sessions", id: '["S1"]', reason: "taken" }] });
    expect((await promote(t, id)).status).toBe(409);
    expect((await verify(t, id, { acceptSkips: true })).report).toMatchObject({ ok: true, problems: [] });
    await promote(t, id).expect(200);
    expect(await query(t, sql`SELECT id, user_id = 'other' AS other, parent_id, body FROM notes ORDER BY id`)).toEqual([{ id: "F1", other: true, parent_id: null, body: "비밀" }, { id: "N1", other: false, parent_id: null, body: "본문 N1" }]);
    expect(await query(t, sql`SELECT id, user_id = 'other' AS other, parent_session_id AS parent FROM sessions ORDER BY id`)).toEqual([{ id: "S1", other: true, parent: null }, { id: "S2", other: false, parent: null }]);
  });

  it("같은 ID의 다른 내용은 막고, 사람이 고른 대로 두거나 바꾼다. 바꾼 앞 내용은 남긴다", async () => {
    const t = await app();
    await t.db.execute(sql`INSERT INTO notes (id, user_id, kind, title, body, created_at, updated_at, revision) VALUES ('N1', ${t.userId}, 'note', 'N1', '서버에서 고침', 1, 9, 4)`);
    const rows = { notes: [note("N1"), note("N2")] };
    const kept = await move(t, rows);
    expect(kept.job.report).toMatchObject({ ok: false, skips: [{ entity: "notes", id: '["N1"]', reason: "different" }] });
    expect((await verify(t, kept.id, { acceptSkips: true })).stage).toBe("verified"); await promote(t, kept.id).expect(200);
    const bodies = () => query(t, sql`SELECT id, body FROM notes ORDER BY id`);
    expect(await bodies()).toEqual([{ id: "N1", body: "서버에서 고침" }, { id: "N2", body: "본문 N2" }]);
    const swapped = await move(t, rows, { replace: true });
    expect(swapped.job.report).toMatchObject({ ok: true, entities: [{ entity: "notes", inserted: 0, matched: 1, replaced: 1, skipped: 0 }] });
    expect(await bodies()).toEqual([{ id: "N1", body: "서버에서 고침" }, { id: "N2", body: "본문 N2" }]);
    await promote(t, swapped.id).expect(200);
    expect(await bodies()).toEqual([{ id: "N1", body: "본문 N1" }, { id: "N2", body: "본문 N2" }]);
    expect(await query(t, sql`SELECT entity, data->>'body' AS body FROM migration_rows WHERE job_id = ${swapped.id}`)).toEqual([{ entity: "~notes", body: "서버에서 고침" }]);
  });

  it("부모를 잃은 기록·깨진 그림·받지 않는 값은 반영되지 않는다", async () => {
    const t = await app(), report = async (rows: Rows) => (await move(t, rows)).job.report!;
    expect(await report({ sessions: [session("S1", { parent_session_id: "none" })] })).toMatchObject({ ok: false, problems: ["부모 세션을 잃은 세션이 있습니다."] });
    expect(await report({ session_updates: [update("U1", "none", 1)] })).toMatchObject({ ok: false, skips: [{ reason: "parent" }] });
    expect(await report({ note_images: [image(PICTURE, { size: 3 })] })).toMatchObject({ ok: false, problems: ["그림·파일의 내용이 ID와 다릅니다."] });
    const refused = await report({ tasks: [task("T1", { status: "엉뚱함", memo: "비밀 본문" })] });
    expect(refused).toMatchObject({ ok: false, problems: [expect.stringContaining("23514 tasks_status_check")] });
    expect(JSON.stringify(refused)).not.toContain("비밀 본문");
    expect(await report({ tasks: [task("T1", { design: "gone" })] })).toMatchObject({ ok: false, problems: ["가리키던 메모·블루프린트를 잃은 Task가 있습니다."] });
    // 원본에 이미 있던 어긋남이면 그만큼은 받는다.
    expect((await move(t, { tasks: [task("T1", { design: "gone" })] }, {}, { exceptions: { folders: 0, files: 0, tasks: 1 } })).job.report).toMatchObject({ ok: true });
    expect(await query(t, sql`SELECT (SELECT count(*) FROM sessions)::int + (SELECT count(*) FROM note_images)::int + (SELECT count(*) FROM tasks)::int AS n`)).toEqual([{ n: 0 }]);
  });

  it("500건이 넘으면 나눠 받고, 확인한 뒤 저장소가 바뀌면 반영을 멈춘다", async () => {
    const t = await app(), rows = { calculations: Array.from({ length: 1_203 }, (_, index) => calculation(`C${String(index).padStart(5, "0")}`)) };
    const { id, job } = await move(t, rows);
    expect((await t.get(`/api/v1/storage/transfer/jobs/${id}`)).body.batches.map((item: { rows: number }) => item.rows).sort()).toEqual([203, 500, 500]);
    expect(job.report!.entities).toMatchObject([{ inserted: 1_203 }]);
    await t.db.execute(sql`INSERT INTO calculations (id, user_id, expression, result, created_at) VALUES ('C00007', ${t.userId}, '1+1', '2', 1)`);
    expect((await promote(t, id)).body.error.code).toBe("TRANSFER_CHANGED");
    expect(await query(t, sql`SELECT count(*)::int AS n FROM calculations`)).toEqual([{ n: 1 }]);
    await t.db.execute(sql`DELETE FROM calculations`);
    await promote(t, id).expect(200);
    expect((await everything(t)).calculations).toHaveLength(1_203);
  });

  it("이미 쓰는 검색 모델과 색인은 그대로 두고, 그 메모에는 들여온 조각을 섞지 않는다", async () => {
    const t = await app(), u = t.userId;
    await t.db.execute(sql`INSERT INTO notes (id, user_id, kind, title, body, created_at, updated_at, revision) VALUES ('N1', ${u}, 'note', 'N1', '본문 N1', 1, 2, 1)`);
    await t.db.execute(sql`INSERT INTO embedding_models (user_id, model_key, name, dimensions, prompt, chunk_version, active, created_at) VALUES (${u}, 'M1', '모델', 2, '', 1, true, 1)`);
    await t.db.execute(sql`INSERT INTO note_index (user_id, note_id, model_key, input_hash, content_hash, chunk_count, status, updated_at) VALUES (${u}, 'N1', 'M1', '새것', 'c', 1, 'ready', 5)`);
    const model = (key: string) => row("embedding_models", { model_key: key, name: "모델", dimensions: 2, prompt: "", chunk_version: 1, floor: 0, active: true, created_at: 1 });
    const index = (noteId: string, key: string) => row("note_index", { note_id: noteId, model_key: key, input_hash: "옛것", content_hash: "c", chunk_count: 1, status: "ready", error: null, attempts: 0, retry_at: 0, lease_token: null, lease_until: 0, updated_at: 1 });
    const chunk = (noteId: string, key: string) => row("note_chunks", { note_id: noteId, model_key: key, chunk_index: 0, heading_path: "", line_start: 1, line_end: 1, char_start: 0, char_end: 1, chunk_hash: "c", token_count: 1 }, { bytes: "AACAPw==" });
    const { id, job } = await move(t, { notes: [note("N1"), note("N2")], embedding_models: [model("M1"), model("M2")], note_index: [index("N1", "M1"), index("N2", "M1")], note_chunks: [chunk("N1", "M1"), chunk("N2", "M1")] });
    expect(job.report).toMatchObject({ ok: true, problems: [], skipped: 0 });
    await promote(t, id).expect(200);
    expect(await query(t, sql`SELECT model_key AS key, active FROM embedding_models ORDER BY 1`)).toEqual([{ key: "M1", active: true }, { key: "M2", active: false }]);
    expect(await query(t, sql`SELECT note_id AS id, input_hash AS hash FROM note_index ORDER BY 1`)).toEqual([{ id: "N1", hash: "새것" }, { id: "N2", hash: "옛것" }]);
    expect(await query(t, sql`SELECT note_id AS id FROM note_chunks`)).toEqual([{ id: "N2" }]);
  });

  it("기기를 지정하면 그 PC의 대화만 내보내고, 지문은 사람이 남긴 기록이 바뀔 때만 달라진다", async () => {
    const t = await app(), pc = await new FakePc(t, "A").connect();
    const mine = await pc.start("A의 말"); await pc.run("A의 답");
    expect(Object.keys(await everything(t, "&device=dev_none"))).toEqual([]);
    const only = await everything(t, `&device=${pc.deviceId}`);
    expect(only.chat_threads!.map((item) => item.data.id)).toEqual([mine.thread.id]);
    expect(only.chat_messages).toHaveLength(2); expect(only.native_bots).toHaveLength(1);
    const print = async () => (await t.get("/api/v1/storage/transfer/fingerprint").expect(200)).body.entities, before = await print();
    expect(await print()).toEqual(before);
    await pc.register((await query<{ engines: never[] }>(t, sql`SELECT engines FROM bot_device_bindings`))[0]!.engines);
    expect(await print()).toEqual(before);
    await t.db.execute(sql`INSERT INTO calculations (id, user_id, expression, result, created_at) VALUES ('C1', ${t.userId}, '1+1', '2', 1)`);
    const after = await print();
    expect(after.calculations.count).toBe(1); expect(after.chat_messages).toEqual(before.chat_messages);
  });
});
