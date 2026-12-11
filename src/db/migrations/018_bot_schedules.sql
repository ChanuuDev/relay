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
