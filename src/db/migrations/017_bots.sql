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
