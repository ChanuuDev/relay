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
