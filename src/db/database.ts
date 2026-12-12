import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { ensureDataDirectory, type Config } from "../config";
import { RelayError, storageError } from "../errors";
import { assertNotFrozen, readFreeze } from "../storage/freeze";
import schema from "./migrations/020_init.sql" with { type: "text" };
import noteIndex from "./migrations/011_note_index.sql" with { type: "text" };
import blueprintsSchema from "./migrations/012_blueprints.sql" with { type: "text" };
import inboxSchema from "./migrations/013_inbox.sql" with { type: "text" };
import noteFilesSchema from "./migrations/014_note_files.sql" with { type: "text" };
import taskPlanSchema from "./migrations/015_task_plan.sql" with { type: "text" };
import chatsSchema from "./migrations/016_chats.sql" with { type: "text" };
import botsSchema from "./migrations/017_bots.sql" with { type: "text" };
import botSchedulesSchema from "./migrations/018_bot_schedules.sql" with { type: "text" };
import chatEffortSchema from "./migrations/019_chat_effort.sql" with { type: "text" };
import chatModelSchema from "./migrations/020_chat_model.sql" with { type: "text" };

export const DB_VERSION = 20;

export function checkVersion(db: Database) {
  const v = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (v !== DB_VERSION) throw new RelayError("SCHEMA_MISMATCH", `지원하지 않는 DB 스키마 버전입니다: ${v}`, 5, 503);
}

function version(db: Database): number {
  return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function tables(db: Database) {
  return db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
}

function migrateV1(db: Database) {
  // The replacement tables are built before the v1 tables are removed. All DDL and
  // copies run in the caller's immediate transaction, so a failed migration leaves v1 intact.
  db.exec("PRAGMA defer_foreign_keys = ON");
  db.exec(`
    CREATE TABLE sessions_v2 (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      agent TEXT NOT NULL,
      provider_session_id TEXT NOT NULL,
      session_name TEXT,
      model TEXT,
      working_directory TEXT NOT NULL,
      summary TEXT NOT NULL,
      parent_session_id TEXT REFERENCES sessions_v2(id),
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(provider, provider_session_id),
      CHECK(parent_session_id IS NULL OR parent_session_id <> id)
    );
    INSERT INTO sessions_v2
      (id, provider, agent, provider_session_id, session_name, model, working_directory,
       summary, parent_session_id, metadata_json, created_at, updated_at)
      SELECT id, provider, agent, provider_session_id, session_name, model, working_directory,
        summary, parent_session_id, metadata_json, started_at, updated_at
      FROM sessions;
    CREATE TABLE session_updates_v2 (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions_v2(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL CHECK(sequence > 0),
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, sequence)
    );
    INSERT INTO session_updates_v2 (id, session_id, sequence, summary, created_at)
      SELECT id, session_id, sequence, summary, created_at FROM session_updates;
    DROP TABLE session_updates;
    DROP TABLE sessions;
    ALTER TABLE sessions_v2 RENAME TO sessions;
    ALTER TABLE session_updates_v2 RENAME TO session_updates;
    CREATE INDEX idx_sessions_updated ON sessions(updated_at DESC, id DESC);
    CREATE INDEX idx_sessions_parent ON sessions(parent_session_id);
  `);
  if (db.query("PRAGMA foreign_key_check").all().length) {
    throw new RelayError("SCHEMA_MISMATCH", "기존 DB의 세션 연결 또는 이력이 손상되어 전환하지 않았습니다.", 5, 503);
  }
}

// A closed session keeps when and why it ended. Rows written before v3 simply have no end on record.
function migrateV2(db: Database) {
  db.exec("ALTER TABLE sessions ADD COLUMN ended_at TEXT; ALTER TABLE sessions ADD COLUMN end_reason TEXT;");
}

// v4 adds the work state an agent declares, the pin that exempts a record from clean-up, and the state
// each history entry was written in. Older rows carry none of them.
function migrateV3(db: Database) {
  db.exec(`ALTER TABLE sessions ADD COLUMN status TEXT CHECK(status IS NULL OR status IN ('working', 'blocked', 'handoff', 'done'));
    ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1));
    ALTER TABLE session_updates ADD COLUMN status TEXT CHECK(status IS NULL OR status IN ('working', 'blocked', 'handoff', 'done'));`);
}

// v5 adds the desktop notes (folders and Markdown notes in a tree) that the web screen writes. Sessions are untouched.
function migrateV4(db: Database) {
  db.exec(`CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('folder', 'note')),
  parent_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  CHECK(parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX idx_notes_parent ON notes(parent_id);
CREATE TABLE notes_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO notes_meta (key, value) VALUES ('revision', 0);
`);
}

// v6 adds the calculator's history (each finished calculation as the screen showed it). Sessions and notes are untouched.
function migrateV5(db: Database) {
  db.exec(`CREATE TABLE calculations (
  id TEXT PRIMARY KEY,
  expression TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_calculations_created ON calculations(created_at DESC, id DESC);
`);
}

// v7 lets the notes tree keep the order the user dragged items into. Rows written before v7 have no position
// and keep the old order (folders first, then by name) after the ordered ones.
function migrateV6(db: Database) {
  db.exec("ALTER TABLE notes ADD COLUMN position REAL;");
}

// v8 keeps the pictures pasted into notes. A note body only points at /api/v1/notes/images/<sha256>, so the same
// picture is stored once. Sessions, notes and calculations are untouched.
function migrateV7(db: Database) {
  db.exec(`CREATE TABLE note_images (
  id TEXT PRIMARY KEY CHECK(length(id) = 64),
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
`);
}

// v9 adds the planner: tasks (the kanban board reads their status and position), calendar events and one shared
// revision the screen polls. It also starts activity_log, which a trigger fills whenever an agent writes a history entry, so the
// activity grid keeps a year even after old sessions expire; existing history is copied in once. Other tables are untouched.
function migrateV8(db: Database) {
  db.exec(`CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  provider TEXT CHECK(provider IS NULL OR provider IN ('anthropic', 'openai', 'xai', 'cursor')),
  status TEXT NOT NULL CHECK(status IN ('todo', 'doing', 'review', 'done')),
  board INTEGER NOT NULL DEFAULT 0 CHECK(board IN (0, 1)),
  position REAL,
  notes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  revision INTEGER NOT NULL
);
CREATE TABLE calendar_events (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  all_day INTEGER NOT NULL CHECK(all_day IN (0, 1)),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  CHECK(end_at >= start_at)
);
CREATE INDEX idx_calendar_events_start ON calendar_events(start_at);
CREATE TABLE planner_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO planner_meta (key, value) VALUES ('revision', 0);
CREATE TABLE activity_log (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  agent TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activity_log_created ON activity_log(created_at);
INSERT INTO activity_log (session_id, provider, agent, created_at)
  SELECT u.session_id, s.provider, s.agent, u.created_at FROM session_updates u JOIN sessions s ON s.id = u.session_id
  WHERE u.summary <> '세션 첫 기록 (훅 자동 기록)' ORDER BY u.created_at, u.id;
CREATE TRIGGER session_updates_activity AFTER INSERT ON session_updates
WHEN NEW.summary <> '세션 첫 기록 (훅 자동 기록)'
BEGIN
  INSERT INTO activity_log (session_id, provider, agent, created_at)
    SELECT NEW.session_id, provider, agent, NEW.created_at FROM sessions WHERE id = NEW.session_id;
END;
`);
}

// v10 adds 'google' to the allowed Task providers.
function migrateV9(db: Database) {
  db.exec(`CREATE TABLE tasks_v10 (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT '',
  memo TEXT NOT NULL DEFAULT '',
  provider TEXT CHECK(provider IS NULL OR provider IN ('anthropic', 'openai', 'xai', 'cursor', 'google')),
  status TEXT NOT NULL CHECK(status IN ('todo', 'doing', 'review', 'done')),
  board INTEGER NOT NULL DEFAULT 0 CHECK(board IN (0, 1)),
  position REAL,
  notes_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  revision INTEGER NOT NULL
);
INSERT INTO tasks_v10 (id, title, project, memo, provider, status, board, position, notes_json, created_at, updated_at, completed_at, revision)
  SELECT id, title, project, memo, provider, status, board, position, notes_json, created_at, updated_at, completed_at, revision FROM tasks;
DROP TABLE tasks;
ALTER TABLE tasks_v10 RENAME TO tasks;
`);
}

// v11 adds the semantic index next to the notes: document type and status, the cards an agent writes for a note, the embedding models,
// each note's index state, its chunks with their vectors, the precomputed semantic links and the suggestions the user turned down.
// Every row points at its note, so deleting a note removes them too. Sessions, notes and everything else are untouched.
function migrateV10(db: Database) {
  db.exec(noteIndex);
}

// v12 adds blueprints, delivery history/queue and custom bot profiles.
function migrateV11(db: Database) {
  db.exec(blueprintsSchema);
}

// v13 adds the Relay Inbox so bots and agents can return full Markdown results directly to Relay.
function migrateV12(db: Database) {
  db.exec(inboxSchema);
}

// v14 lets a note hold an uploaded file. `file` is NULL for a Markdown note and JSON for a file note: a text file keeps its
// content in body, a picture or PDF points at note_images by sha256. Existing notes are untouched.
function migrateV13(db: Database) {
  db.exec(noteFilesSchema);
}

// v15 ties a task to its design note and blueprint and keeps what agents did on it. Existing tasks get no design and an empty log.
function migrateV14(db: Database) {
  db.exec(taskPlanSchema);
}

// v16 adds Relay Chat: threads with a bot on this computer and the messages in them. Nothing else changes.
function migrateV15(db: Database) {
  db.exec(chatsSchema);
}

// v17 adds Relay's built-in bots and the runs Relay starts for them. Nothing else changes.
function migrateV16(db: Database) {
  db.exec(botsSchema);
}

// v18 adds the built-in bots' schedules and whether a bot may ask in the chat. Nothing else changes.
function migrateV17(db: Database) {
  db.exec(botSchedulesSchema);
}

// v19 lets one chat think harder or less hard than its bot is set to. Nothing else changes.
function migrateV18(db: Database) {
  db.exec(chatEffortSchema);
}

// v20 lets one chat use another model than its bot is set to. Nothing else changes.
function migrateV19(db: Database) {
  db.exec(chatModelSchema);
}

/** steps[n] takes a version n+1 store to version n+2. */
const steps = [migrateV1, migrateV2, migrateV3, migrateV4, migrateV5, migrateV6, migrateV7, migrateV8, migrateV9, migrateV10, migrateV11, migrateV12, migrateV13, migrateV14, migrateV15, migrateV16, migrateV17, migrateV18, migrateV19];

/**
 * Several processes may open a new store at the same moment. The switch to WAL needs the file to itself, and SQLite answers
 * the ones that lose with SQLITE_BUSY at once instead of waiting out busy_timeout, so the wait is ours.
 */
function useWal(db: Database) {
  const until = Date.now() + 3000;
  for (;;) {
    try { db.exec("PRAGMA journal_mode = WAL"); return; } catch (error) {
      if (storageError(error).code !== "DB_BUSY" || Date.now() >= until) throw error;
      Bun.sleepSync(20);
    }
  }
}

function initializeOrMigrate(db: Database) {
  const current = version(db);
  if (current < 0 || current >= DB_VERSION) {
    checkVersion(db);
    return;
  }

  // WAL is set before taking the migration transaction. A second initializer waits
  // for the first immediate transaction, rechecks user_version, and then returns.
  useWal(db);
  db.transaction(() => {
    const observed = version(db);
    if (observed === 0) {
      if (tables(db).length) throw new RelayError("SCHEMA_MISMATCH", "버전 없는 기존 DB를 덮어쓰지 않습니다.", 5, 503);
      db.exec(schema);
      db.exec(`PRAGMA user_version = ${DB_VERSION}`);
    } else if (observed < DB_VERSION) {
      for (let at = observed; at < DB_VERSION; at++) steps[at - 1]!(db);
      db.exec(`PRAGMA user_version = ${DB_VERSION}`);
    } else {
      checkVersion(db);
    }
  }).immediate();
  checkVersion(db);
}

/** 자료를 PostgreSQL에 두는 설정에서는 열지 않는다. 빈 relay.db를 새로 만들거나, 이관하고 남겨 둔 원본에 몰래 쓰는 일을 막는다. */
export function openDatabase(config: Config, readonly = false): Database {
  if (config.storage) throw new RelayError("STORAGE_ERROR", "이 설정은 자료를 PostgreSQL에 둡니다. SQLite 저장소를 쓰는 명령은 실행할 수 없습니다.", 5, 503);
  if (!readonly) assertNotFrozen(config.dataDirectory);
  ensureDataDirectory(config);
  let db: Database | undefined;
  try {
    // 옮기는 동안에는 읽기 위한 초기화도 하지 않는다.
    if (readonly && readFreeze(config.dataDirectory)) {
      db = new Database(config.databasePath, { readonly: true, strict: true });
      db.exec("PRAGMA busy_timeout = 3000; PRAGMA query_only = ON;");
      checkVersion(db);
      return db;
    }
    db = new Database(config.databasePath, { create: true, strict: true });
    db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;");
    // Initialization and v1 migration are the only writes performed by a read-only
    // connection. The database is reopened as query-only below after this completes.
    initializeOrMigrate(db);
    checkVersion(db);
    if (process.platform !== "win32") chmodSync(config.databasePath, 0o600);
    if (readonly) {
      db.close();
      db = new Database(config.databasePath, { readonly: true, strict: true });
      db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA query_only = ON;");
      checkVersion(db);
    }
    return db;
  } catch (error) {
    db?.close();
    throw storageError(error);
  }
}
