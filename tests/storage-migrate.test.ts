import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TRANSFER_ENTITIES, transferEntity, type ChatDetailResponse, type ChatRoomDetail, type ChatTargetsResponse, type NativeBotView, type TransferEntity } from "@relay/core";
import v2Schema from "../src/db/migrations/002_init.sql" with { type: "text" };
import schema from "../src/db/migrations/020_init.sql" with { type: "text" };
import { loadConfig } from "../src/config";
import { DeviceFiles } from "../src/chat/device-files";
import { openDatabase } from "../src/db/database";
import { freezeLegacy, legacyInUse, thawLegacy } from "../src/storage/freeze";
import { planMove } from "../src/storage/migrate/job";
import { batches, buildSnapshot } from "../src/storage/migrate/manifest";
import { SqliteSource } from "../src/storage/migrate/source";
import { copySqlite, openCopy } from "../src/storage/migrate/sqlite-reader";
import { cleanup, temporary } from "./helpers";
import { HostedPc, until } from "./support/hosted";

const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const AT = "2026-10-01T00:00:00.000Z", TRICKY = "첫 줄\r\n  앞뒤 공백 \n이모지 🙂 \"따옴표\" '홑' \\역";
const PLAN = "11111111-1111-4111-8111-111111111111";
const PICTURE = Buffer.from("89504e470d0a1a0a00ff10", "hex"), PDF = Buffer.from("%PDF-1.4 시험\n");

/** 채팅과 봇을 뺀 모든 표에 한 줄 이상을 넣는다. 사람이 오래 쓴 저장소의 어긋남(지운 메모를 가리키는 업무, 지운 세션의 활동)도 함께 넣는다. */
function fill(db: Database) {
  db.exec("PRAGMA foreign_keys = ON");
  const run = (sql: string, ...values: (string | number | null | Uint8Array)[]) => void db.query(sql).run(...values);
  const session = "INSERT INTO sessions (id, provider, agent, provider_session_id, working_directory, summary, parent_session_id, metadata_json, created_at, updated_at, status, pinned) VALUES (?, ?, ?, ?, 'C:/work', ?, ?, ?, ?, ?, ?, ?)";
  run(session, "ses_z", "openai", "codex", "cli-z", TRICKY, null, '{"git":{"branch":"main","dirty":3}}', AT, "2026-10-02T00:00:00.123Z", "done", 1);
  // 부모보다 ID가 앞선 자식
  run(session, "ses_a", "anthropic", "claude-code", "cli-a", "이어받음", "ses_z", "{}", "2026-10-02T00:00:00.000Z", "2026-10-03T00:00:00.000Z", null, 0);
  const update = "INSERT INTO session_updates (id, session_id, sequence, summary, created_at, status) VALUES (?, ?, ?, ?, ?, ?)";
  run(update, "upd_1", "ses_z", 1, "세션 첫 기록 (훅 자동 기록)", AT, null); run(update, "upd_2", "ses_z", 2, "둘", "2026-10-02T00:00:00.000Z", "working"); run(update, "upd_3", "ses_a", 1, "셋", "2026-10-02T00:00:00.000Z", "done");
  // 지운 세션의 활동과 같은 시각의 두 건
  run("INSERT INTO activity_log (session_id, provider, agent, created_at) VALUES ('ses_gone', 'xai', 'grok', ?), ('ses_z', 'openai', 'codex', '2026-10-02T00:00:00.000Z')", AT);
  const note = "INSERT INTO notes (id, kind, parent_id, name, title, body, created_at, updated_at, revision, position, file) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
  run(note, "folder_1", "folder", null, "폴더", "", "", 1, 1, 1, 1.5, null); run(note, "note_1", "note", "folder_1", "", "메모", TRICKY, 1, 2, 3, null, null); run(note, "note_2", "note", "folder_gone", "", "새 메모", "", 1, 2, 1, null, null);
  run(note, "note_3", "note", null, "", "문서", "", 1, 2, 1, null, JSON.stringify({ format: "pdf", type: "application/pdf", name: "a.pdf", size: PDF.length, blob: sha(PDF) }));
  for (const [data, type] of [[PICTURE, "image/png"], [PDF, "application/pdf"]] as const) run("INSERT INTO note_images (id, type, size, data, created_at) VALUES (?, ?, ?, ?, 1)", sha(data), type, data.length, data);
  run("UPDATE notes_meta SET value = 41");
  run("INSERT INTO note_meta (note_id, doc_type, doc_status, superseded_by, updated_at) VALUES ('note_1', 'design', 'superseded', 'note_2', 1)");
  run("INSERT INTO note_cards (note_id, content_hash, summary, terms_json, questions_json, updated_at) VALUES ('note_1', 'h', '카드', '[\"말\"]', '[\"질문?\"]', 1)");
  run("INSERT INTO embedding_models (model_key, name, dimensions, prompt, chunk_version, floor, active, created_at) VALUES ('model_1', '모델', 2, '', 1, 0.25, 1, 1)");
  run("INSERT INTO note_index (note_id, model_key, input_hash, content_hash, chunk_count, status, lease_token, lease_until, updated_at) VALUES ('note_1', 'model_1', 'i', 'c', 1, 'ready', 'lease', 9, 1)");
  run("INSERT INTO note_chunks (note_id, model_key, chunk_index, line_start, line_end, char_start, char_end, chunk_hash, token_count, embedding) VALUES ('note_1', 'model_1', 0, 1, 2, 0, 5, 'c', 3, ?)", Buffer.from("0000803f00000040", "hex"));
  run("INSERT INTO note_semantic_links (model_key, source_note_id, target_note_id, score, strength, source_start, source_end, target_start, target_end) VALUES ('model_1', 'note_1', 'note_2', 0.123456789012, 0.5, 0, 1, 0, 1)");
  run("INSERT INTO note_link_dismissals (a_note_id, b_note_id, dismissed_at) VALUES ('note_1', 'note_2', 1)");
  run("INSERT INTO calculations (id, expression, result, created_at) VALUES ('calc_1', '0.1+0.2', '0.30000000000000004', 1)");
  run("INSERT INTO tasks (id, title, status, board, position, notes_json, design, log_json, created_at, updated_at, revision) VALUES ('task_1', '할 일', 'done', 1, 2.5, '[\"note_1\"]', 'note_1', '[{\"at\":1,\"text\":\"함\"}]', 1, 1, 1), ('task_2', '설계를 지운 일', 'todo', 0, NULL, '[]', 'note_gone', '[]', 1, 1, 1)");
  run("INSERT INTO calendar_events (id, title, all_day, start_at, end_at, color, created_at, updated_at, revision) VALUES ('event_1', '일정', 1, '2026-10-01', '2026-10-02', 'blue', 1, 1, 1)");
  run(`INSERT INTO blueprints (id, slug, title, graph_json, created_at, updated_at, revision) VALUES ('${PLAN}', 'plan', '설계도', '{"version":1,"nodes":[{"id":"out","type":"output","x":0,"y":0,"data":{"budgetTokens":8000,"redactSecrets":true,"deliveryStyle":"hybrid"}}],"edges":[]}', 1, 1, 1)`);
  run(`INSERT INTO blueprint_deliveries (id, blueprint_id, compiled_hash, delivery_style, adapter_id, target_id, external_ref_json, state, created_at, updated_at) VALUES ('dlv_1', '${PLAN}', 'h', 'inline', 'native', 'native:bot_gone', '{"sessionId":"비밀 세션","runId":"r"}', 'finished', 1, 1)`);
  run("INSERT INTO bot_profiles (id, adapter_id, name, config_json, secret_json, created_at, updated_at) VALUES ('prof_1', 'webhook', '알림', '{\"url\":\"http://127.0.0.1:1/x\"}', '{\"token\":\"비밀 토큰\"}', 1, 1)");
  run("INSERT INTO inbox_messages (id, delivery_id, body, source_key, meta_json, created_at, updated_at) VALUES ('inbox_1', 'dlv_1', '보고', 'key_1', '{\"a\":1}', 1, 1)");
}

const count = (file: string, table: string) => { const db = new Database(file, { readonly: true }); try { return (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n; } finally { db.close(); } };

describe("relay.db를 읽는 일", () => {
  let dir: string;
  beforeAll(() => { dir = temporary(); });
  afterAll(() => cleanup(dir));
  const make = (name: string, sql: string, version: number, build: (db: Database) => void = () => {}) => {
    const file = path.join(dir, `${name}.db`), db = new Database(file, { strict: true });
    db.exec("PRAGMA journal_mode = WAL"); db.exec(sql); db.exec(`PRAGMA user_version = ${version}`); build(db); db.close();
    return file;
  };
  const context = { place: "pc-postgres" as const, deviceId: "dev_target", files: undefined as unknown as DeviceFiles };
  const snapshot = async (name: string, file: string, domain: "general" | "chat" = "general") => {
    const copy = path.join(dir, `${name}.copy.db`), { version } = copySqlite(file, copy), db = openCopy(copy);
    try { const source = new SqliteSource(db, { ...context, files: new DeviceFiles(dir, "dev_target", true) }); return await buildSnapshot(path.join(dir, name), { general: domain === "general" ? source : null, chat: domain === "chat" ? source : null }, version); } finally { db.close(); }
  };
  const rows = async (name: string, entity: string) => { const all: Record<string, unknown>[] = []; for await (const batch of batches(path.join(dir, name), entity)) all.push(...batch.rows.map((row) => row.data)); return all; };

  test("쓰는 중인 내용까지 사본에 담고, 원본의 파일은 바뀌지 않는다", async () => {
    const file = make("live", schema as unknown as string, 20, fill), writer = new Database(file);
    writer.exec("PRAGMA journal_mode = WAL"); writer.exec("UPDATE notes SET title = '막 고침' WHERE id = 'note_2'");
    const before = sha(readFileSync(file));
    expect(existsSync(`${file}-wal`)).toBe(true);
    const taken = await snapshot("live", file);
    expect(sha(readFileSync(file))).toBe(before);
    expect(taken).toMatchObject({ sqliteVersion: 20, held: [], blockers: [], manifest: { exceptions: { folders: 1, files: 0, tasks: 1 }, revisions: { notes: 41 } } });
    expect((await rows("live", "notes")).find((row) => row.id === "note_2")).toMatchObject({ title: "막 고침" });
    expect((await rows("live", "notes")).find((row) => row.id === "note_1")!.body).toBe(TRICKY);
    expect((await rows("live", "note_index"))[0]).toMatchObject({ lease_token: null, lease_until: 0 });
    expect(JSON.stringify(await rows("live", "blueprint_deliveries"))).not.toContain("비밀 세션");
    // 같은 원본이면 같은 값이 나온다.
    expect((await snapshot("live2", file)).digest).toBe(taken.digest);
    expect(await legacyInUse(file, 300)).toBe(true);
    writer.close();
    expect(await legacyInUse(file, 300)).toBe(false);
  });

  test("옛 버전은 사본에서만 올리고, 모르는 구조와 새 버전은 받지 않는다", async () => {
    const old = make("old", v2Schema as unknown as string, 2, (db) => {
      db.query("INSERT INTO sessions (id, provider, agent, provider_session_id, working_directory, summary, metadata_json, created_at, updated_at) VALUES ('ses_old', 'openai', 'codex', 'old', 'C:/work', '옛 기록', '{}', ?, ?)").run(AT, AT);
      db.query("INSERT INTO session_updates (id, session_id, sequence, summary, created_at) VALUES ('upd_old', 'ses_old', 1, '옛 기록', ?)").run(AT);
    });
    const taken = await snapshot("old", old);
    expect(taken.sqliteVersion).toBe(2);
    expect(taken.manifest.entities.sessions!.count).toBe(1);
    const db = new Database(old, { readonly: true }); expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 2 }); db.close();
    expect(() => copySqlite(make("new", "CREATE TABLE x (a)", 21), path.join(dir, "new.copy.db"))).toThrow("더 새로운 버전");
    const odd = make("odd", schema as unknown as string, 20, (it) => it.exec("ALTER TABLE notes ADD COLUMN secret_plan TEXT"));
    await expect(snapshot("odd", odd)).rejects.toThrow("notes.secret_plan");
  });

  test("옮길 수 없는 기록은 까닭과 함께 빼고, 그 자식과 대화의 말 수도 맞춘다", async () => {
    const file = make("held", schema as unknown as string, 20, (db) => {
      fill(db);
      db.query("UPDATE sessions SET summary = ? WHERE id = 'ses_z'").run("가\0나");
      db.exec("UPDATE note_images SET size = size + 1 WHERE type = 'image/png'");
      db.exec("UPDATE tasks SET log_json = '{깨짐' WHERE id = 'task_2'");
      db.exec("INSERT INTO chat_threads (id, adapter_id, target_id, message_count, created_at, updated_at, last_message_at) VALUES ('thr_1', 'orca', 'orca:x', 3, 1, 1, 1)");
      for (const [seq, text] of [[1, "하나"], [2, "둘\0"], [3, "셋"]] as const) db.query("INSERT INTO chat_messages (id, thread_id, seq, role, state, text, created_at, updated_at) VALUES (?, 'thr_1', ?, 'user', 'done', ?, 1, 1)").run(`msg_${seq}`, seq, text);
    });
    const general = await snapshot("held", file);
    expect(general.held.map((item) => [item.entity, item.id, item.reason]).sort()).toEqual([
      ["note_images", JSON.stringify([sha(PICTURE)]), "content"], ["session_updates", '["upd_1"]', "parent"], ["session_updates", '["upd_2"]', "parent"], ["sessions", '["ses_z"]', "nul"], ["tasks", '["task_2"]', "json"],
    ]);
    expect(await rows("held", "sessions")).toMatchObject([{ id: "ses_a", parent_session_id: null }]);
    const chat = await snapshot("held-chat", file, "chat");
    expect(chat.held).toEqual([{ entity: "chat_messages", id: '["thr_1","msg_2"]', reason: "nul" }]);
    expect(await rows("held-chat", "chat_threads")).toMatchObject([{ origin: "external", message_count: 2, next_seq: 4 }]);
    // 짝을 잃은 기록이 있는 파일은 통째로 멈춘다.
    const broken = make("broken", schema as unknown as string, 20, (db) => { db.exec("PRAGMA foreign_keys = OFF"); db.query("INSERT INTO session_updates (id, session_id, sequence, summary, created_at) VALUES ('upd_x', 'ses_none', 1, 'x', ?)").run(AT); });
    await expect(snapshot("broken", broken)).rejects.toThrow("짝을 잃은 기록");
  });

  test("묶음은 500건과 4MiB에서 나뉘고, 다시 만들어도 같다", async () => {
    const file = make("many", schema as unknown as string, 20, (db) => {
      db.transaction(() => { const insert = db.query("INSERT INTO calculations (id, expression, result, created_at) VALUES (?, '1+1', '2', ?)"); for (let index = 0; index < 1_203; index += 1) insert.run(`calc_${String(index).padStart(5, "0")}`, index); })();
      for (const mark of [1, 2, 3]) { const data = Buffer.alloc(2 * 1024 * 1024, mark); db.query("INSERT INTO note_images (id, type, size, data, created_at) VALUES (?, 'image/png', ?, ?, 1)").run(sha(data), data.length, data); }
    });
    await snapshot("many", file);
    const sizes = async (entity: string) => { const all: [number, string][] = []; for await (const batch of batches(path.join(dir, "many"), entity)) all.push([batch.rows.length, batch.hash]); return all; };
    expect((await sizes("calculations")).map(([size]) => size)).toEqual([500, 500, 203]);
    expect((await sizes("note_images")).map(([size]) => size)).toEqual([1, 1, 1]);
    expect(await sizes("calculations")).toEqual(await sizes("calculations"));
  });

  test("얼린 저장소에는 쓰지 못하고 읽을 수는 있다", () => {
    const home = path.join(dir, "frozen"); mkdirSync(home);
    const config = loadConfig(home); openDatabase(config).close();
    freezeLegacy(home, "mig_000000000000");
    expect(() => openDatabase(config)).toThrow("relay storage cutover --job mig_000000000000");
    const reader = openDatabase(config, true); expect(reader.query("SELECT count(*) AS n FROM notes").get()).toEqual({ n: 0 }); reader.close();
    thawLegacy(home); openDatabase(config).close();
  });

  test("받지 않는 이동은 까닭을 알린다", () => {
    const home = path.join(dir, "moves"); mkdirSync(home);
    const config = loadConfig(home);
    expect(() => planMove(config, "pc-postgres", "chat")).toThrow("--scope all");
    expect(() => planMove(config, "pc-postgres", "all")).toThrow("relay storage setup");
    expect(planMove(config, "central-postgres", "all")).toMatchObject({ domains: ["general", "chat"], from: { general: "legacy-sqlite", chat: "legacy-sqlite" }, next: { general: "central-postgres", chat: "central-postgres", epoch: 1 } });
  });
});

/** 저장소의 모든 기록. 기기 번호는 저장소마다 달라 이름으로 바꾼다. */
async function everything(service: { url: string; token: string; deviceId: string }) {
  const found: Record<string, string[]> = {};
  const read = async (entity: TransferEntity) => {
    let after: string | null = null;
    do {
      const response = await fetch(`${service.url}/api/v1/storage/transfer/export?entity=${entity.name}${after ? `&after=${encodeURIComponent(after)}` : ""}`, { headers: { Authorization: `Bearer ${service.token}` } });
      const page = await response.json() as { rows: { id: string; data: Record<string, unknown>; bytes?: string }[]; next: string | null };
      for (const row of page.rows) {
        const { _order, ...data } = row.data; void _order;
        (found[entity.name] ??= []).push(JSON.stringify([Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1)), row.bytes ?? null]).replaceAll(service.deviceId, "이 PC"));
      }
      after = page.next;
    } while (after);
    found[entity.name]?.sort();
  };
  for (const entity of TRANSFER_ENTITIES) await read(entity);
  return found;
}

describe("저장 위치를 바꾼다: relay.db → 이 PC의 PostgreSQL → 되돌리기", () => {
  const pc = new HostedPc("legacy");
  const file = path.join(pc.dir, "relay.db");
  let bot: NativeBotView, threadId: string, job: string;
  beforeAll(async () => {
    await pc.open();
    const db = new Database(file); db.exec("PRAGMA busy_timeout = 5000"); db.transaction(() => fill(db))(); db.close();
    bot = (await pc.call("/api/v1/bots/native", { name: "조수", level: "work", ask: true })).bot;
    await pc.call(`/api/v1/bots/native/${bot.id}/schedules`, { title: "아침", text: "정리해 줘", rule: { kind: "daily", time: "03:00", days: [] }, keep: true, enabled: true });
  }, 90_000);
  afterAll(() => pc.close(), 30_000);

  const read = (id: string) => pc.call<ChatDetailResponse>(`/api/v1/chats/${id}`);
  const idle = (id: string) => until(() => read(id), (detail) => detail.thread.state !== "working", "답이 끝나기");
  const start = (text: string) => pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text });
  const config = () => JSON.parse(readFileSync(path.join(pc.dir, "config.json"), "utf8"));

  test("계획은 아무것도 바꾸지 않고, 끝나지 않은 대화가 있으면 옮기지 않는다", async () => {
    threadId = (await start("빨간 단추는 쓰지 마세요")).thread.id;
    await idle(threadId);
    const slow = await start("#slow 오래 걸리는 일");
    await until(() => read(slow.thread.id), (detail) => detail.thread.state === "working", "시작하기");
    const before = config(), dry = await pc.cli(["storage", "plan", "--to", "pc-postgres", "--dry-run"]);
    expect(dry.data.job.snapshot.blockers[0]).toContain("끝나지 않은 대화·실행");
    expect(config()).toEqual(before);
    expect(readdirSync(path.join(pc.dir, "local", "migrate"))).toEqual([]);

    const planned = await pc.cli(["storage", "plan", "--to", "pc-postgres"]);
    job = planned.data.job.id;
    expect(planned.data).toMatchObject({ expectedEpoch: 0, next: `relay storage snapshot --plan ${job}` });
    const refused = await pc.run(["storage", "copy", "--job", job]);
    expect([refused.code, refused.data.error.code]).toEqual([4, "TRANSFER_BLOCKED"]);
    await pc.call(`/api/v1/chats/${slow.thread.id}/stop`, {});
    await idle(slow.thread.id);
    await pc.call(`/api/v1/chats/${slow.thread.id}/delete`, {});
  }, 60_000);

  test("복사한 것은 전환하기 전까지 보이지 않고, 끊긴 자리부터 이어 보낸다", async () => {
    const again = await pc.cli(["storage", "snapshot", "--plan", job]);
    expect(again.data.job.snapshot).toMatchObject({ blockers: [], held: [] });
    expect(again.data.job.snapshot.entities).toMatchObject({ sessions: { count: 2 }, notes: { count: 4 }, native_bots: { count: 1 }, chat_threads: { count: 1 }, chat_messages: { count: 2 }, bot_schedules: { count: 1 } });
    const unready = await pc.run(["storage", "cutover", "--job", job, "--expected-epoch", "0"]);
    expect(unready.data.error.code).toBe("TRANSFER_UNVERIFIED");
    const copied = await pc.cli(["storage", "copy", "--job", job]);
    expect(copied.data.job.stage).toBe("copied");
    expect((await pc.cli(["storage", "copy", "--job", job, "--resume"])).stderr).toMatch(/묶음 0개를 보냈습니다 \(이미 받은 \d+개는 건너뜀\)/);
    const verified = await pc.cli(["storage", "verify", "--job", job, "--full"]);
    expect(verified.data.job).toMatchObject({ stage: "verified", report: { ok: true, skipped: 0, problems: [] } });
    expect((await pc.direct("/api/v1/notes")).data.items).toEqual([]);
    expect((await pc.direct("/api/v1/chats")).data.items).toEqual([]);
  }, 60_000);

  test("전환: 확인한 뒤에 쓴 것까지 옮기고, 같은 화면 주소에서 원래 기록이 열린다", async () => {
    await pc.cli(["memo", "write", "--title", "막판 메모", "--body", "확인한 뒤에 썼다"]);
    expect((await pc.run(["storage", "cutover", "--job", job, "--expected-epoch", "3"])).data.error.message).toContain("지금 세대는 0");
    const rows = Object.fromEntries(["sessions", "notes", "chat_messages", "bot_runs"].map((table) => [table, count(file, table)]));
    const done = await pc.cli(["storage", "cutover", "--job", job, "--expected-epoch", "0"]);
    expect(done.data.job).toMatchObject({ stage: "done", result: { profile: { general: "pc-postgres", chat: "pc-postgres", epoch: 1, localRuntime: "existing" } } });
    expect(done.stderr).toContain("확인한 뒤에 쓴 기록이 있어");
    expect(done.stderr).not.toContain("다시 읽지 못한");
    expect(done.stderr).toContain("화면 서버를 다시 켰습니다");
    // 원본은 그대로 남고, 사본은 지운다.
    for (const [table, n] of Object.entries(rows)) expect([table, count(file, table)]).toEqual([table, n]);
    expect(readdirSync(path.join(pc.dir, "local", "migrate", job)).sort()).toEqual(["job.json"]);
    expect(existsSync(path.join(pc.dir, "storage.freeze.json"))).toBe(false);
    expect(config()).toMatchObject({ mode: "local", storage: { general: "pc-postgres", epoch: 1 } });

    const child = await pc.call("/api/v1/sessions/ses_a");
    expect(child).toMatchObject({ session: { id: "ses_a" }, parentSession: { providerSessionId: "cli-z", summary: TRICKY } });
    const notes = (await pc.call("/api/v1/notes")).items as { id: string; title: string; body: string }[];
    expect(notes.find((item) => item.id === "note_1")!.body).toBe(TRICKY);
    expect(notes.map((item) => item.title)).toContain("막판 메모");
    expect(Buffer.from(await (await fetch(`http://127.0.0.1:${pc.port}/api/v1/notes/images/${sha(PICTURE)}`)).arrayBuffer()).equals(PICTURE)).toBe(true);
    expect(((await pc.call("/api/v1/tasks")).items as { id: string }[]).map((item) => item.id).sort()).toEqual(["task_1", "task_2"]);
    expect((await pc.call("/api/v1/blueprints/" + PLAN)).item.title).toBe("설계도");
    const bots = (await pc.call("/api/v1/bots/native")).items as NativeBotView[];
    expect(bots).toMatchObject([{ id: bot.id, name: "조수", level: "work" }]);
    const schedules = (await pc.call(`/api/v1/bots/native/${bot.id}/schedules`)).items as { enabled: boolean; nextAt: number }[];
    expect(schedules).toMatchObject([{ enabled: true }]);
    expect(schedules[0]!.nextAt).toBeGreaterThan(Date.now());
  }, 120_000);

  test("옮긴 대화에서 이어 말하면 앞 대화를 싣고 새 세션으로 간다. 예전 저장소에는 아무것도 쓰지 않는다", async () => {
    const before = count(file, "chat_messages");
    // 다시 켠 화면 서버가 이 PC의 에이전트 준비 상태를 새 저장소에 알릴 때까지 기다린다.
    await until(() => pc.call<ChatTargetsResponse>(`/api/v1/chats/${threadId}/targets`), (targets) => targets.choices.some((item) => item.engine === "claude" && item.available), "에이전트 준비 상태");
    expect((await read(threadId)).messages.map((item) => item.role)).toEqual(["user", "assistant"]);
    await pc.call(`/api/v1/chats/${threadId}/messages`, { text: "그럼 무슨 색으로 할까요" });
    const answered = await idle(threadId);
    expect(answered.messages.at(-1)!.text).toContain("빨간 단추는 쓰지 마세요");
    expect(answered.messages.at(-1)!.text).toContain("그럼 무슨 색으로 할까요");
    expect(answered.messages.filter((item) => item.role === "user").map((item) => item.text)).toEqual(["빨간 단추는 쓰지 마세요", "그럼 무슨 색으로 할까요"]);
    expect(count(file, "chat_messages")).toBe(before);
  }, 60_000);

  test("새로 쓴 것이 있으면 되돌리지 않고, 알고도 되돌리면 예전 저장소로 돌아간다", async () => {
    expect((await pc.cli(["storage", "rollback", "--job", job, "--dry-run"])).data).toMatchObject({ possible: false, newWrites: ["chat_threads", "chat_turns", "chat_messages"] });
    const refused = await pc.run(["storage", "rollback", "--job", job]);
    expect([refused.code, refused.data.error.code]).toEqual([4, "ROLLBACK_BLOCKED"]);
    expect(config().storage.epoch).toBe(1);
    const back = await pc.cli(["storage", "rollback", "--job", job, "--discard-new-writes"]);
    expect(back.data.job.stage).toBe("rolled-back");
    expect(config().storage).toBeUndefined();
    expect(existsSync(path.join(pc.dir, "storage.json"))).toBe(false);
    expect((await read(threadId)).messages).toHaveLength(2);
    expect((await pc.call("/api/v1/bots/native")).items).toHaveLength(1);
    // 새 저장소의 것은 남아 있다. 앞 세대의 쓰기는 받지 않는다.
    expect((await pc.direct<ChatDetailResponse>(`/api/v1/chats/${threadId}`)).data.messages).toHaveLength(4);
    const status = await pc.cli(["storage", "status"]);
    expect(status.data).toMatchObject({ general: "legacy-sqlite", chat: "legacy-sqlite", frozen: null, jobs: [{ id: job, stage: "rolled-back" }] });
    expect(status.data.local.bindings.map((item: { state: string }) => item.state)).toEqual(["frozen", "frozen"]);
  }, 120_000);

  test("다시 옮기면 앞서 남은 내용과 견주고, 사람이 고른 대로 바꾼다", async () => {
    const id = (await pc.cli(["storage", "plan", "--to", "pc-postgres"])).data.job.id as string;
    await pc.cli(["storage", "copy", "--job", id]);
    const stuck = await pc.run(["storage", "verify", "--job", id]);
    expect([stuck.code, stuck.data.job.stage]).toEqual([4, "copied"]);
    expect(stuck.data.job.report.skips).toContainEqual({ entity: "chat_threads", id: JSON.stringify([threadId]), reason: "different" });
    expect((await pc.run(["storage", "cutover", "--job", id, "--expected-epoch", "0"])).data.error.code).toBe("TRANSFER_UNVERIFIED");
    const dropped = await pc.cli(["storage", "cutover", "--job", id, "--abort"]);
    expect(dropped.data.job.stage).toBe("aborted");
    expect((await pc.run(["storage", "copy", "--job", id])).data.error.code).toBe("TRANSFER_CLOSED");
  }, 60_000);
});

describe("저장 위치를 바꾼다: relay.db → 중앙 → 이 PC → 중앙으로 되돌리기", () => {
  const pc = new HostedPc("legacy");
  const config = () => JSON.parse(readFileSync(path.join(pc.dir, "config.json"), "utf8"));
  let bot: NativeBotView;
  const move = async (to: string, extra: string[] = [], env: Record<string, string> = {}) => {
    const id = (await pc.cli(["storage", "plan", "--to", to, ...extra], env)).data.job.id as string;
    await pc.cli(["storage", "copy", "--job", id]);
    const verified = await pc.cli(["storage", "verify", "--job", id]);
    const done = await pc.cli(["storage", "cutover", "--job", id, "--expected-epoch", String(verified.data.expectedEpoch)]);
    expect(done.data.job.stage).toBe("done");
    return { id, done };
  };
  beforeAll(async () => {
    await pc.open();
    const db = new Database(path.join(pc.dir, "relay.db")); db.exec("PRAGMA busy_timeout = 5000"); db.transaction(() => fill(db))(); db.close();
    writeFileSync(path.join(pc.dir, "첨부.txt"), "붙인 파일");
    bot = (await pc.call("/api/v1/bots/native", { name: "조수", level: "work" })).bot;
    const { thread } = await pc.call<ChatDetailResponse>("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: "안녕하세요", attachments: [{ kind: "file", path: path.join(pc.dir, "첨부.txt"), name: "첨부.txt" }] });
    await until(() => pc.call<ChatDetailResponse>(`/api/v1/chats/${thread.id}`), (detail) => detail.thread.state !== "working", "답이 끝나기");
  }, 90_000);
  afterAll(() => pc.close(), 30_000);

  test("주소와 토큰은 환경 변수의 이름으로만 받고, 비밀과 경로는 중앙으로 보내지 않는다", async () => {
    const missing = await pc.run(["storage", "plan", "--to", "central-postgres"]);
    expect(missing.data.error.message).toContain("--server-url-env");
    const { done } = await move("central-postgres", ["--server-url-env", "T_URL", "--server-token-env", "T_TOKEN"], { T_URL: pc.central.url, T_TOKEN: pc.central.token });
    expect(config()).toMatchObject({ mode: "remote", remote: { url: pc.central.url }, storage: { general: "central-postgres", chat: "central-postgres", epoch: 1 } });
    expect(JSON.stringify(done.data) + done.stderr).not.toContain(pc.central.token);
    expect(readFileSync(path.join(pc.dir, "local", "migrate", done.data.job.id, "job.json"), "utf8")).not.toContain(pc.central.token);
    const stored = JSON.stringify(await everything({ ...pc.central, deviceId: config().remote.deviceId }));
    for (const secret of ["비밀 토큰", "비밀 세션", path.join(pc.dir, "첨부.txt").replaceAll("\\", "/"), JSON.stringify(path.join(pc.dir, "첨부.txt")).slice(1, -1)]) expect(stored).not.toContain(secret);
    const thread = (await pc.call("/api/v1/chats")).items[0];
    // 이 PC의 화면에서는 붙인 파일이 그대로 열린다.
    expect((await pc.call<ChatDetailResponse>(`/api/v1/chats/${thread.id}`)).messages[0]!.attachments).toMatchObject([{ name: "첨부.txt" }]);
  }, 120_000);

  test("중앙에서 이 PC로 옮겨도 내용이 같고, 새로 쓴 것이 없으면 그대로 되돌린다", async () => {
    // 중앙에 있는 동안 만든 대화방도 안건·지침·말까지 함께 옮긴다.
    const opened = (await until(() => pc.raw<ChatRoomDetail>("/api/v1/chats/rooms", { name: "옮기는 방", spaceId: null, hostBotId: bot.id, bots: [bot.id] }), (result) => result.status < 400, "대화방 만들기")).data.room;
    await pc.call(`/api/v1/chats/rooms/${opened.id}/rules`, { kind: "guide", text: "한국어로 답합니다." });
    await pc.call(`/api/v1/chats/rooms/${opened.id}/messages`, { requestId: "req-move-room-1", text: "방에서 한 말", attachments: [], to: [bot.id] });
    const roomOf = () => pc.call<ChatRoomDetail>(`/api/v1/chats/rooms/${opened.id}`), said = await until(roomOf, (detail) => detail.room.state !== "working", "방의 답이 끝나기");
    const before = await everything({ ...pc.central, deviceId: config().remote.deviceId });
    const { id } = await move("pc-postgres");
    const moved = await roomOf();
    expect(moved.messages.map((item) => [item.role, item.text])).toEqual(said.messages.map((item) => [item.role, item.text]));
    expect(moved.agendas).toEqual(said.agendas); expect(moved.agendas).toHaveLength(1);
    expect(config()).toMatchObject({ mode: "local", storage: { general: "pc-postgres", chat: "pc-postgres", epoch: 2 } });
    const after = await everything(pc.service);
    // 봇의 표시용 사본은 이 PC가 다시 켜질 때 새로 쓰고, 첨부의 경로는 저장소마다 다르다.
    const names = (rows: Record<string, string[]>) => Object.fromEntries(Object.entries(rows).filter(([entity]) => !["activity_log", "chat_messages", "native_bots"].includes(entity)));
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(names(after)).toEqual(names(before));
    // 이 PC에는 첨부의 경로가 돌아온다.
    expect(after.chat_messages!.join()).toContain("첨부.txt"); expect(after.chat_messages!.join()).not.toContain("relay-device://");

    expect((await pc.cli(["storage", "rollback", "--job", id, "--dry-run"])).data).toMatchObject({ possible: true, newWrites: [] });
    await pc.cli(["storage", "rollback", "--job", id]);
    expect(config()).toMatchObject({ mode: "remote", storage: { general: "central-postgres", epoch: 3 } });
    // 되돌린 뒤에는 중앙에 다시 쓴다.
    await pc.cli(["memo", "write", "--title", "되돌린 뒤", "--body", "중앙에 쓴다"]);
    expect(((await pc.direct("/api/v1/notes")).data.items as { title: string }[]).map((item) => item.title)).not.toContain("되돌린 뒤");
    expect(((await pc.call("/api/v1/notes")).items as { title: string }[]).map((item) => item.title)).toContain("되돌린 뒤");
  }, 180_000);

  test("채팅만 이 PC로 옮긴다. 앞 세대의 늦은 쓰기는 거절한다", async () => {
    const stale = { "x-relay-store": `${config().storage.storeId}/3` };
    await expect(pc.cli(["storage", "plan", "--to", "pc-postgres", "--scope", "chat"])).resolves.toMatchObject({ data: { job: { domains: ["chat"] } } });
    const id = (await pc.cli(["storage", "plan", "--to", "pc-postgres", "--scope", "chat"])).data.job.id as string;
    await pc.cli(["storage", "copy", "--job", id]); await pc.cli(["storage", "verify", "--job", id]);
    await pc.cli(["storage", "cutover", "--job", id, "--expected-epoch", "3"]);
    expect(config()).toMatchObject({ mode: "remote", storage: { general: "central-postgres", chat: "pc-postgres", epoch: 4 } });
    const late = await fetch(`${pc.central.url}/api/v1/chats`, { method: "POST", headers: { Authorization: `Bearer ${pc.central.token}`, "Content-Type": "application/json", ...stale }, body: "{}" });
    expect([late.status, (await late.json() as { error: { code: string } }).error.code]).toEqual([409, "STALE_STORE"]);
    // 일반 자료는 중앙에 계속 쓴다.
    await pc.cli(["memo", "write", "--title", "채팅만 옮긴 뒤", "--body", "중앙"]);
    expect((await pc.call("/api/v1/chats")).items).toHaveLength(1);
    expect(transferEntity("chat_threads").domain).toBe("chat");
  }, 180_000);
});

describe("전환하다 멈춘 작업", () => {
  const pc = new HostedPc("legacy");
  const file = path.join(pc.dir, "relay.db");
  beforeAll(async () => { await pc.open(); const db = new Database(file); db.exec("PRAGMA busy_timeout = 5000"); db.transaction(() => fill(db))(); db.close(); }, 90_000);
  afterAll(() => pc.close(), 30_000);

  test("다른 프로그램이 relay.db를 쥐고 있으면 멈추고, 원본과 화면 서버를 되살린다", async () => {
    const id = (await pc.cli(["storage", "plan", "--to", "pc-postgres"])).data.job.id as string;
    await pc.cli(["storage", "copy", "--job", id]); await pc.cli(["storage", "verify", "--job", id]);
    const other = new Database(file); other.exec("PRAGMA journal_mode = WAL"); other.exec("UPDATE notes SET revision = revision WHERE id = 'note_1'");
    try {
      const held = await pc.run(["storage", "cutover", "--job", id, "--expected-epoch", "0"]);
      expect([held.code, held.data.error.code]).toEqual([4, "STORE_FROZEN"]);
      expect(existsSync(path.join(pc.dir, "storage.freeze.json"))).toBe(false);
      expect((await pc.raw("/api/v1/notes")).status).toBe(200);
      expect((await pc.cli(["storage", "status", "--job", id])).data.job.stage).toBe("verified");
    } finally { other.close(); }

    // 얼린 채로 죽은 프로세스. 원본은 쓰기를 받지 않고, 같은 명령으로 이어 간다.
    await pc.stop();
    await Bun.spawn([process.execPath, "-e", "1"]).exited;
    freezeLegacy(pc.dir, id);
    const jobFile = path.join(pc.dir, "local", "migrate", id, "job.json");
    writeFileSync(jobFile, JSON.stringify({ ...JSON.parse(readFileSync(jobFile, "utf8")), stage: "cutting" }));
    const refused = await pc.run(["memo", "write", "--title", "얼린 동안", "--body", "x"]);
    expect([refused.code, refused.data.error.code]).toEqual([5, "STORE_FROZEN"]);
    expect((await pc.run(["storage", "copy", "--job", id])).data.error.message).toContain("cutover --job");
    expect((await pc.cli(["storage", "status"])).data.frozen).toBe(id);
    const done = await pc.cli(["storage", "cutover", "--job", id, "--expected-epoch", "0"]);
    expect(done.data.job.stage).toBe("done");
    expect((await pc.cli(["storage", "status"])).data).toMatchObject({ general: "pc-postgres", frozen: null });
    // 끝난 작업에 같은 명령을 다시 불러도 한 번만 한 것과 같다.
    expect((await pc.cli(["storage", "cutover", "--job", id, "--expected-epoch", "0"])).data.job.stage).toBe("done");
    expect(((await pc.direct("/api/v1/notes")).data.items as unknown[])).toHaveLength(4);
  }, 120_000);
});
