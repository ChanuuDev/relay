-- Relay Chat moves from each PC's SQLite file to PostgreSQL. The conversation is the original record; an agent CLI's own
-- session is only a link to it, so one chat can be answered by Claude Code, Codex, Antigravity or Grok in turn.
-- Every table is keyed by its owner first, so the same ID in two accounts never meets.
CREATE UNIQUE INDEX "relay_device_owner_id" ON "devices" ("user_id", "id");--> statement-breakpoint
CREATE TABLE "chat_threads" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "adapter_id" text NOT NULL,
  "target_id" text NOT NULL,
  "target_name" text NOT NULL DEFAULT '',
  "bot_id" text,
  "execution_device_id" text NOT NULL,
  "agent" text,
  "origin" text NOT NULL DEFAULT 'unknown' CHECK ("origin" IN ('unknown', 'manual', 'schedule', 'delivery', 'external')),
  "title" text NOT NULL DEFAULT '',
  "state" text NOT NULL DEFAULT 'idle' CHECK ("state" IN ('idle', 'working', 'failed')),
  "preview" text NOT NULL DEFAULT '',
  "external_ref" jsonb,
  "error" text,
  "model" text,
  "effort" text,
  "route_version" bigint NOT NULL DEFAULT 0,
  "context_epoch" bigint NOT NULL DEFAULT 0,
  "context_start_id" text,
  "context_policy" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "active_engine" text,
  "active_session_key" text,
  "next_seq" bigint NOT NULL DEFAULT 1,
  "message_count" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "last_message_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  FOREIGN KEY ("user_id", "execution_device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_chat_threads_recent" ON "chat_threads" ("user_id", "last_message_at" DESC, "id" DESC);--> statement-breakpoint
-- One turn is one request: what was asked (`input_ids`), who was to answer (`target_engine`) and how far it got.
-- `uncertain` means nobody can tell whether the agent ran; it is never started again by itself.
CREATE TABLE "chat_turns" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "id" text NOT NULL,
  "request_id" text NOT NULL,
  "request_hash" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'chat' CHECK ("kind" IN ('chat', 'delivery', 'schedule')),
  "delivery_id" text,
  "input_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "reply_id" text NOT NULL,
  "retry_of" text,
  "source_engine" text,
  "target_engine" text NOT NULL CHECK ("target_engine" IN ('claude', 'codex', 'antigravity', 'grok', 'external')),
  "requested_model" text,
  "observed_model" text,
  "effort" text,
  "expected_version" bigint NOT NULL DEFAULT 0,
  "context_epoch" bigint NOT NULL DEFAULT 0,
  "context_start_id" text,
  "context_policy" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "state" text NOT NULL CHECK ("state" IN ('preparing', 'queued', 'starting', 'accepted', 'done', 'failed', 'stopped', 'uncertain')),
  "error" text,
  "accepted_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "ended_at" timestamptz,
  PRIMARY KEY ("user_id", "thread_id", "id"),
  UNIQUE ("user_id", "thread_id", "request_id"),
  UNIQUE ("user_id", "thread_id", "reply_id"),
  FOREIGN KEY ("user_id", "thread_id") REFERENCES "chat_threads"("user_id", "id") ON DELETE CASCADE,
  CHECK ("state" NOT IN ('accepted', 'done') OR "accepted_at" IS NOT NULL)
);--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_active_turn" ON "chat_turns" ("user_id", "thread_id") WHERE "state" IN ('preparing', 'queued', 'starting', 'accepted', 'uncertain');--> statement-breakpoint
CREATE INDEX "idx_chat_turn_order" ON "chat_turns" ("user_id", "thread_id", "created_at", "id");--> statement-breakpoint
-- A delivery or a schedule opens its own chat, so a repeated request has to be found without knowing the thread.
CREATE INDEX "idx_chat_turn_request" ON "chat_turns" ("user_id", "request_id") WHERE "kind" <> 'chat';--> statement-breakpoint
-- `body` is ChatMessage.text. `delivered` is whether an agent really took the words (words that never left are not handed over).
CREATE TABLE "chat_messages" (
  "user_id" text NOT NULL,
  "thread_id" text NOT NULL,
  "id" text NOT NULL,
  "seq" bigint NOT NULL,
  "turn_id" text,
  "role" text NOT NULL CHECK ("role" IN ('user', 'assistant')),
  "state" text NOT NULL DEFAULT 'done' CHECK ("state" IN ('done', 'working', 'failed')),
  "body" text NOT NULL DEFAULT '',
  "attachments" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "activity" jsonb,
  "error" text,
  "engine" text,
  "observed_model" text,
  "switched_from" text,
  "delivered" boolean NOT NULL DEFAULT true,
  "pinned_for_handoff" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "thread_id", "id"),
  UNIQUE ("user_id", "thread_id", "seq"),
  FOREIGN KEY ("user_id", "thread_id") REFERENCES "chat_threads"("user_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "thread_id", "turn_id") REFERENCES "chat_turns"("user_id", "thread_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_chat_message_turn" ON "chat_messages" ("user_id", "thread_id", "turn_id");--> statement-breakpoint
CREATE INDEX "idx_chat_pins" ON "chat_messages" ("user_id", "thread_id", "seq") WHERE "pinned_for_handoff";--> statement-breakpoint
CREATE INDEX "idx_chat_first_user" ON "chat_messages" ("user_id", "thread_id", "seq") WHERE "role" = 'user';--> statement-breakpoint
CREATE TABLE "chat_meta" (
  "user_id" text PRIMARY KEY REFERENCES "users"("id"),
  "revision" bigint NOT NULL DEFAULT 0
);
