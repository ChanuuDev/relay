CREATE TABLE IF NOT EXISTS "inbox_messages" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "delivery_id" text,
  "blueprint_id" text,
  "blueprint_title" text DEFAULT '' NOT NULL,
  "sender_kind" text DEFAULT 'bot' NOT NULL,
  "adapter_id" text DEFAULT '' NOT NULL,
  "sender_id" text DEFAULT '' NOT NULL,
  "sender_name" text DEFAULT '' NOT NULL,
  "subject" text DEFAULT '' NOT NULL,
  "body" text NOT NULL,
  "state" text DEFAULT 'finished' NOT NULL,
  "source_key" text,
  "meta_json" jsonb,
  "read_at" bigint,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "id"),
  CONSTRAINT "inbox_messages_sender_kind_check" CHECK ("sender_kind" IN ('bot', 'agent', 'webhook', 'system')),
  CONSTRAINT "inbox_messages_state_check" CHECK ("state" IN ('info', 'working', 'waiting', 'finished', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inbox_messages_user_source_uniq" ON "inbox_messages" ("user_id", "source_key") WHERE "source_key" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbox_messages_user_created_idx" ON "inbox_messages" ("user_id", "created_at", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbox_messages_user_unread_idx" ON "inbox_messages" ("user_id", "read_at", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbox_messages_user_delivery_idx" ON "inbox_messages" ("user_id", "delivery_id", "created_at");
