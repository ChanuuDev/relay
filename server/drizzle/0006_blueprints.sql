CREATE TABLE IF NOT EXISTS "blueprints" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "slug" text,
  "title" text DEFAULT '' NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "project" text DEFAULT '' NOT NULL,
  "graph_version" integer DEFAULT 1 NOT NULL,
  "graph_json" jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  "revision" integer NOT NULL,
  PRIMARY KEY ("user_id", "id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "blueprints_user_slug_uniq" ON "blueprints" ("user_id", lower("slug")) WHERE "slug" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blueprints_user_updated_idx" ON "blueprints" ("user_id", "updated_at", "id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "blueprints_meta" (
  "user_id" text PRIMARY KEY REFERENCES "users"("id"),
  "revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "blueprint_deliveries" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "blueprint_id" text,
  "blueprint_title" text DEFAULT '' NOT NULL,
  "compiled_hash" text NOT NULL,
  "delivery_style" text NOT NULL,
  "adapter_id" text NOT NULL,
  "target_id" text NOT NULL,
  "target_name" text DEFAULT '' NOT NULL,
  "device_id" text DEFAULT 'local' NOT NULL,
  "subject" text DEFAULT '' NOT NULL,
  "extra_note" text DEFAULT '' NOT NULL,
  "options_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "state" text NOT NULL,
  "external_ref_json" jsonb,
  "summary" text,
  "error" text,
  "replies_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "id"),
  CONSTRAINT "blueprint_deliveries_style_check" CHECK ("delivery_style" IN ('link', 'hybrid', 'inline')),
  CONSTRAINT "blueprint_deliveries_state_check" CHECK ("state" IN ('requested', 'claimed', 'sent', 'working', 'waiting', 'finished', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blueprint_deliveries_bp_idx" ON "blueprint_deliveries" ("user_id", "blueprint_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "blueprint_deliveries_device_idx" ON "blueprint_deliveries" ("user_id", "device_id", "state", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_profiles" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "adapter_id" text NOT NULL,
  "name" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "device_id" text DEFAULT 'local' NOT NULL,
  "default_delivery_style" text DEFAULT 'inline' NOT NULL,
  "config_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "secret_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "id"),
  CONSTRAINT "bot_profiles_style_check" CHECK ("default_delivery_style" IN ('link', 'hybrid', 'inline'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_device_targets" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "device_id" text NOT NULL,
  "device_name" text DEFAULT '' NOT NULL,
  "adapter_id" text NOT NULL,
  "targets_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "reported_at" bigint NOT NULL,
  PRIMARY KEY ("user_id", "device_id", "adapter_id")
);
