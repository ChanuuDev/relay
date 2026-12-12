-- What it takes to run a turn on one PC. Folders, permission rules, MCP settings, sign-ins and the agent CLI's real session
-- IDs stay on that PC; here a session is an opaque key and an account is a digest.
CREATE TABLE "native_bots" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "name" text NOT NULL,
  "description" text NOT NULL DEFAULT '',
  "engine" text NOT NULL DEFAULT 'claude',
  "model" text,
  "effort" text,
  "level" text NOT NULL DEFAULT 'work' CHECK ("level" IN ('read', 'work', 'full')),
  "ask" boolean NOT NULL DEFAULT false,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "deleted_at" timestamptz,
  PRIMARY KEY ("user_id", "id")
);--> statement-breakpoint
-- What a PC says it can do with a bot, one entry per agent: usable or why not, how it asks, and digests of the rules and the account.
CREATE TABLE "bot_device_bindings" (
  "user_id" text NOT NULL,
  "bot_id" text NOT NULL,
  "device_id" text NOT NULL,
  "engines" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "projects" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "bot_id", "device_id"),
  FOREIGN KEY ("user_id", "bot_id") REFERENCES "native_bots"("user_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE TABLE "bot_runs" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "bot_id" text,
  "device_id" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'chat' CHECK ("kind" IN ('chat', 'delivery', 'schedule')),
  "thread_id" text,
  "turn_id" text,
  "delivery_id" text,
  "engine" text,
  "session_key" text,
  "resume" boolean NOT NULL DEFAULT false,
  "state" text NOT NULL CHECK ("state" IN ('queued', 'running', 'done', 'failed', 'stopped', 'interrupted')),
  "generation" bigint NOT NULL DEFAULT 0,
  "attempt_no" integer NOT NULL DEFAULT 1 CHECK ("attempt_no" IN (1, 2)),
  "policy_digest" text,
  "queue_seq" bigint GENERATED ALWAYS AS IDENTITY,
  "last_event_seq" bigint NOT NULL DEFAULT 0,
  "prepared_at" timestamptz,
  "queued_at" timestamptz NOT NULL DEFAULT now(),
  "started_at" timestamptz,
  "ended_at" timestamptz,
  "limit_ms" bigint,
  "reply" text,
  "activity" jsonb,
  "error" text,
  "observed_model" text,
  "turns" integer,
  "cost_usd" double precision,
  "usage" jsonb,
  "cli_version" text,
  "api_key_source" text,
  "rate" jsonb,
  PRIMARY KEY ("user_id", "id"),
  FOREIGN KEY ("user_id", "device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_turn_run" ON "bot_runs" ("user_id", "thread_id", "turn_id") WHERE "turn_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_bot_runs_live" ON "bot_runs" ("user_id", "device_id", "queue_seq") WHERE "state" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "idx_bot_runs_thread" ON "bot_runs" ("user_id", "thread_id", "queue_seq" DESC);--> statement-breakpoint
CREATE TABLE "bot_schedules" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "bot_id" text NOT NULL,
  "device_id" text NOT NULL,
  "title" text NOT NULL DEFAULT '',
  "text" text NOT NULL,
  "rule" jsonb NOT NULL,
  "keep" boolean NOT NULL DEFAULT false,
  "thread_id" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "next_at" timestamptz,
  "last_at" timestamptz,
  "last_error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  FOREIGN KEY ("user_id", "bot_id") REFERENCES "native_bots"("user_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_bot_schedules_next" ON "bot_schedules" ("user_id", "device_id", "next_at") WHERE "enabled";--> statement-breakpoint
-- The agent session a chat continues. At most one is current; `verified` means the agent itself reported the session.
CREATE TABLE "chat_agent_sessions" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "id" text NOT NULL,
  "engine" text NOT NULL,
  "device_id" text NOT NULL,
  "account_scope" text,
  "workspace_scope" text NOT NULL DEFAULT '',
  "context_epoch" bigint NOT NULL,
  "last_accepted_turn_id" text,
  "verified" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "retired_at" timestamptz,
  PRIMARY KEY ("user_id", "thread_id", "id"),
  FOREIGN KEY ("user_id", "thread_id") REFERENCES "chat_threads"("user_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_current_session" ON "chat_agent_sessions" ("user_id", "thread_id") WHERE "retired_at" IS NULL;--> statement-breakpoint
-- What was handed over, as message IDs and a digest. The words themselves stay in chat_messages.
CREATE TABLE "chat_handoffs" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "turn_id" text NOT NULL,
  "mode" text NOT NULL CHECK ("mode" IN ('auto', 'recent', 'from', 'none')),
  "source_epoch" bigint NOT NULL,
  "boundary_message_id" text,
  "included_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "omitted" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "char_count" integer NOT NULL CHECK ("char_count" BETWEEN 0 AND 36000),
  "policy_version" integer NOT NULL,
  "digest" text NOT NULL,
  "consent_at" timestamptz,
  "consumed_at" timestamptz,
  PRIMARY KEY ("user_id", "thread_id", "turn_id"),
  FOREIGN KEY ("user_id", "thread_id", "turn_id") REFERENCES "chat_turns"("user_id", "thread_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
-- Things said to a running turn: more words (steer), stop, an answer to a permission question, or a request to look again.
CREATE TABLE "chat_steers" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "request_id" text NOT NULL,
  "request_hash" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'steer' CHECK ("kind" IN ('steer', 'stop', 'answer', 'recheck')),
  "turn_id" text NOT NULL,
  "run_id" text NOT NULL,
  "device_id" text NOT NULL,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "message_id" text,
  "state" text NOT NULL CHECK ("state" IN ('pending', 'sent', 'written', 'failed', 'uncertain')),
  "error" text,
  "order_seq" bigint GENERATED ALWAYS AS IDENTITY,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "thread_id", "request_id"),
  FOREIGN KEY ("user_id", "thread_id", "turn_id") REFERENCES "chat_turns"("user_id", "thread_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX "idx_chat_steers_pending" ON "chat_steers" ("user_id", "device_id", "order_seq") WHERE "state" IN ('pending', 'sent');--> statement-breakpoint
-- Who may run a turn. `generation` rises each time the right is handed out, so a late answer from an earlier holder is refused.
CREATE TABLE "chat_dispatch" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "turn_id" text NOT NULL,
  "device_id" text NOT NULL,
  "run_id" text NOT NULL,
  "generation" bigint NOT NULL DEFAULT 0,
  "state" text NOT NULL CHECK ("state" IN ('ready', 'leased', 'started', 'settled', 'held')),
  "lease_until" timestamptz,
  "started_at" timestamptz,
  "heartbeat_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "thread_id", "turn_id"),
  FOREIGN KEY ("user_id", "thread_id", "turn_id") REFERENCES "chat_turns"("user_id", "thread_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_chat_dispatch_ready" ON "chat_dispatch" ("user_id", "device_id", "created_at", "turn_id") WHERE "state" IN ('ready', 'leased');--> statement-breakpoint
CREATE TABLE "chat_execution_events" (
  "user_id" text NOT NULL,
  "run_id" text NOT NULL,
  "generation" bigint NOT NULL,
  "event_seq" bigint NOT NULL,
  "kind" text NOT NULL,
  "digest" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "run_id", "generation", "event_seq"),
  FOREIGN KEY ("user_id", "run_id") REFERENCES "bot_runs"("user_id", "id") ON DELETE CASCADE
);
