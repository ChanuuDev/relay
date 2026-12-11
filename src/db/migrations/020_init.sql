CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  agent TEXT NOT NULL,
  provider_session_id TEXT NOT NULL,
  session_name TEXT,
  model TEXT,
  working_directory TEXT NOT NULL,
  summary TEXT NOT NULL,
  parent_session_id TEXT REFERENCES sessions(id),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT,
  status TEXT CHECK(status IS NULL OR status IN ('working', 'blocked', 'handoff', 'done')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
  UNIQUE(provider, provider_session_id),
  CHECK(parent_session_id IS NULL OR parent_session_id <> id)
);
CREATE INDEX idx_sessions_updated ON sessions(updated_at DESC, id DESC);
CREATE INDEX idx_sessions_parent ON sessions(parent_session_id);
CREATE TABLE session_updates (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence > 0),
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT CHECK(status IS NULL OR status IN ('working', 'blocked', 'handoff', 'done')),
  UNIQUE(session_id, sequence)
);
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('folder', 'note')),
  parent_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  position REAL,
  CHECK(parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX idx_notes_parent ON notes(parent_id);
CREATE TABLE notes_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO notes_meta (key, value) VALUES ('revision', 0);
CREATE TABLE calculations (
  id TEXT PRIMARY KEY,
  expression TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_calculations_created ON calculations(created_at DESC, id DESC);
CREATE TABLE note_images (
  id TEXT PRIMARY KEY CHECK(length(id) = 64),
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE tasks (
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
CREATE TABLE note_meta (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL DEFAULT 'memo' CHECK(doc_type IN ('memo', 'knowledge', 'design', 'decision')),
  doc_status TEXT CHECK(doc_status IS NULL OR doc_status IN ('draft', 'adopted', 'superseded')),
  project TEXT NOT NULL DEFAULT '',
  source_repo TEXT,
  source_path TEXT,
  source_commit TEXT,
  superseded_by TEXT REFERENCES notes(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  CHECK(superseded_by IS NULL OR superseded_by <> note_id)
);
CREATE UNIQUE INDEX idx_note_meta_source ON note_meta(source_repo, source_path) WHERE source_repo IS NOT NULL AND source_path IS NOT NULL;
CREATE TABLE note_cards (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  terms_json TEXT NOT NULL DEFAULT '[]',
  questions_json TEXT NOT NULL DEFAULT '[]',
  author TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE TABLE embedding_models (
  model_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  chunk_version INTEGER NOT NULL,
  floor REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_embedding_models_active ON embedding_models(active) WHERE active = 1;
CREATE TABLE note_index (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL REFERENCES embedding_models(model_key) ON DELETE CASCADE,
  input_hash TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  chunk_count INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ready', 'failed', 'pending')),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (note_id, model_key)
);
CREATE INDEX idx_note_index_model ON note_index(model_key);
CREATE TABLE note_chunks (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  model_key TEXT NOT NULL REFERENCES embedding_models(model_key) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  heading_path TEXT NOT NULL DEFAULT '',
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  char_start INTEGER NOT NULL,
  char_end INTEGER NOT NULL,
  chunk_hash TEXT NOT NULL,
  token_count INTEGER NOT NULL,
  embedding BLOB NOT NULL,
  PRIMARY KEY (note_id, model_key, chunk_index)
);
CREATE INDEX idx_note_chunks_model ON note_chunks(model_key);
CREATE TABLE note_semantic_links (
  model_key TEXT NOT NULL REFERENCES embedding_models(model_key) ON DELETE CASCADE,
  source_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  target_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  strength REAL NOT NULL,
  source_heading TEXT NOT NULL DEFAULT '',
  source_start INTEGER NOT NULL,
  source_end INTEGER NOT NULL,
  target_heading TEXT NOT NULL DEFAULT '',
  target_start INTEGER NOT NULL,
  target_end INTEGER NOT NULL,
  PRIMARY KEY (model_key, source_note_id, target_note_id),
  CHECK(source_note_id <> target_note_id)
);
CREATE INDEX idx_note_semantic_links_target ON note_semantic_links(model_key, target_note_id);
CREATE TABLE note_link_dismissals (
  a_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  b_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  dismissed_at INTEGER NOT NULL,
  PRIMARY KEY (a_note_id, b_note_id),
  CHECK(a_note_id < b_note_id)
);
CREATE TABLE note_index_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO note_index_meta (key, value) VALUES ('docs', 0), ('index', 0);
CREATE TABLE blueprints (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  project TEXT NOT NULL DEFAULT '',
  graph_version INTEGER NOT NULL DEFAULT 1,
  graph_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL
);
CREATE INDEX idx_blueprints_updated ON blueprints(updated_at DESC, id DESC);
CREATE TABLE blueprints_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO blueprints_meta (key, value) VALUES ('revision', 0);
CREATE TABLE blueprint_deliveries (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT REFERENCES blueprints(id) ON DELETE SET NULL,
  blueprint_title TEXT NOT NULL DEFAULT '',
  compiled_hash TEXT NOT NULL,
  delivery_style TEXT NOT NULL CHECK(delivery_style IN ('link', 'hybrid', 'inline')),
  adapter_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT 'local',
  subject TEXT NOT NULL DEFAULT '',
  extra_note TEXT NOT NULL DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL CHECK(state IN ('requested', 'claimed', 'sent', 'working', 'waiting', 'finished', 'failed', 'cancelled')),
  external_ref_json TEXT,
  summary TEXT,
  error TEXT,
  replies_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_blueprint_deliveries_bp ON blueprint_deliveries(blueprint_id, created_at DESC);
CREATE INDEX idx_blueprint_deliveries_device ON blueprint_deliveries(device_id, state, created_at ASC);
CREATE TABLE bot_profiles (
  id TEXT PRIMARY KEY,
  adapter_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  device_id TEXT NOT NULL DEFAULT 'local',
  default_delivery_style TEXT NOT NULL DEFAULT 'inline' CHECK(default_delivery_style IN ('link', 'hybrid', 'inline')),
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE inbox_messages (
  id TEXT PRIMARY KEY,
  delivery_id TEXT REFERENCES blueprint_deliveries(id) ON DELETE SET NULL,
  blueprint_id TEXT REFERENCES blueprints(id) ON DELETE SET NULL,
  blueprint_title TEXT NOT NULL DEFAULT '',
  sender_kind TEXT NOT NULL DEFAULT 'bot' CHECK(sender_kind IN ('bot', 'agent', 'webhook', 'system')),
  adapter_id TEXT NOT NULL DEFAULT '',
  sender_id TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'finished' CHECK(state IN ('info', 'working', 'waiting', 'finished', 'failed')),
  source_key TEXT UNIQUE,
  meta_json TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_inbox_created ON inbox_messages(created_at DESC, id DESC);
CREATE INDEX idx_inbox_unread ON inbox_messages(read_at, created_at DESC);
CREATE INDEX idx_inbox_delivery ON inbox_messages(delivery_id, created_at DESC);
-- v14 lets a note hold an uploaded file. `file` is NULL for a Markdown note and JSON for a file note: a text file keeps
-- its content in body, a picture or PDF points at note_images by sha256.
ALTER TABLE notes ADD COLUMN file TEXT;
-- v15 ties a task to the work it was split from. `design` is the id of the design note (tasks that share it are one bundle),
-- `blueprint` the id of the blueprint the work came from, and `log_json` what agents did on it: started, noted, finished.
ALTER TABLE tasks ADD COLUMN design TEXT;
ALTER TABLE tasks ADD COLUMN blueprint TEXT;
ALTER TABLE tasks ADD COLUMN log_json TEXT NOT NULL DEFAULT '[]';
-- v16 adds Relay Chat. A thread is one conversation with one bot on this computer, a message one thing said in it.
-- `external_ref_json` points at the bot's own chat (the Orca chat id), `activity_json` keeps what the bot did while answering.
-- Deleting a thread removes its messages.
CREATE TABLE chat_threads (
  id TEXT PRIMARY KEY,
  adapter_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  agent TEXT,
  title TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'idle' CHECK(state IN ('idle', 'working', 'failed')),
  preview TEXT NOT NULL DEFAULT '',
  external_ref_json TEXT,
  error TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_message_at INTEGER NOT NULL
);
CREATE INDEX idx_chat_threads_recent ON chat_threads(last_message_at DESC, id DESC);
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  state TEXT NOT NULL CHECK(state IN ('done', 'working', 'failed')),
  text TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  activity_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE TABLE chat_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO chat_meta (key, value) VALUES ('revision', 0);
-- v17 adds Relay's built-in bots. A bot is an agent CLI (Claude Code) that Relay itself starts on this computer,
-- so it answers chats and deliveries without another app running. `level` is how much the bot may do unasked
-- (read / work / full), `project_paths_json` the folders it may work in, `allowed_tools_json` extra permission rules.
-- A run is one turn of one bot: the process Relay started, what it did (`activity_json`) and how it ended.
-- `thread_id` is the chat the turn belongs to, `session_id` the agent CLI's own session that the chat continues.
-- `api_key_source` is how the CLI was signed in for that turn (anything but 'none' bills an API key), `rate_json` the
-- subscription limits it reported. Deleting a bot removes its runs.
CREATE TABLE native_bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  engine TEXT NOT NULL DEFAULT 'claude',
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT 'work' CHECK(level IN ('read', 'work', 'full')),
  project_paths_json TEXT NOT NULL DEFAULT '[]',
  allowed_tools_json TEXT NOT NULL DEFAULT '[]',
  budget_usd REAL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE bot_runs (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES native_bots(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'chat' CHECK(kind IN ('chat', 'delivery', 'schedule')),
  thread_id TEXT,
  delivery_id TEXT,
  session_id TEXT NOT NULL,
  resume INTEGER NOT NULL DEFAULT 0 CHECK(resume IN (0, 1)),
  state TEXT NOT NULL CHECK(state IN ('queued', 'running', 'done', 'failed', 'stopped', 'interrupted')),
  pid INTEGER,
  limit_ms INTEGER NOT NULL,
  queued_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  reply TEXT,
  activity_json TEXT,
  error TEXT,
  turns INTEGER,
  cost_usd REAL,
  usage_json TEXT,
  model TEXT,
  cli_version TEXT,
  api_key_source TEXT,
  rate_json TEXT
);
CREATE INDEX idx_bot_runs_state ON bot_runs(state, queued_at);
CREATE INDEX idx_bot_runs_thread ON bot_runs(thread_id, queued_at DESC);
CREATE INDEX idx_bot_runs_bot ON bot_runs(bot_id, queued_at DESC);
-- v18 lets a built-in bot be told something at a set time, and lets a bot ask the person in the chat before it does
-- something it may not do unasked. `rule_json` is when (once, at a time of day on some days, or every so many minutes),
-- `keep` whether the turn continues the last session or starts a fresh one, `thread_id` the chat the answers go to and
-- `next_at` when it runs next (NULL when it will not run again). Deleting a bot removes its schedules.
-- `mcp_json` is the bot's MCP servers; `native_bots.budget_usd` (v17) is no longer read or written.
CREATE TABLE bot_schedules (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES native_bots(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  keep INTEGER NOT NULL DEFAULT 0 CHECK(keep IN (0, 1)),
  thread_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  next_at INTEGER,
  last_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_bot_schedules_next ON bot_schedules(enabled, next_at);
CREATE INDEX idx_bot_schedules_bot ON bot_schedules(bot_id, created_at);
ALTER TABLE native_bots ADD COLUMN ask INTEGER NOT NULL DEFAULT 0 CHECK(ask IN (0, 1));
ALTER TABLE native_bots ADD COLUMN mcp_json TEXT NOT NULL DEFAULT '';
-- v19 lets one chat think harder or less hard than its bot is set to. NULL follows the bot's own setting.
ALTER TABLE chat_threads ADD COLUMN effort TEXT;
-- v20 lets one chat use another model than its bot is set to. NULL follows the bot's own setting.
ALTER TABLE chat_threads ADD COLUMN model TEXT;
