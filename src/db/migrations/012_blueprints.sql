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
