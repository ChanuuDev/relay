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
