-- Task status notifications: one start and one terminal notification per occurrence of work the user handed over.
-- An occurrence is `sch:<schedule id>:<planned UTC time>` for an automatic schedule run and `trn:<turn id>` for anything else,
-- so internal retries and recovery keep the same key. The row is written in the same transaction as the state change it reports.
ALTER TABLE "chat_turns" ADD COLUMN "schedule_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "planned_at" timestamptz;--> statement-breakpoint
CREATE TABLE "notify_events" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "occurrence" text NOT NULL,
  "stage" text NOT NULL CHECK ("stage" IN ('start', 'terminal')),
  "kind" text NOT NULL CHECK ("kind" IN ('schedule_start', 'done', 'stopped', 'failed', 'schedule_failed')),
  "name" text NOT NULL DEFAULT '',
  "thread_id" text,
  "turn_id" text,
  "schedule_id" text,
  "bot_id" text,
  "device_id" text,
  "planned_at" timestamptz,
  "occurred_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  CONSTRAINT "notify_events_once" UNIQUE ("user_id", "occurrence", "stage")
);--> statement-breakpoint
CREATE INDEX "idx_notify_events_created" ON "notify_events" ("created_at");--> statement-breakpoint
-- A place notifications are sent to: the Windows app of a PC (`desktop`, it collects while it runs) or an installed PWA (`webpush`).
-- `install_id` is made by the screen and kept on that device. `device_id` is set when it was registered through a PC's Relay,
-- which is how the Windows app and a PWA on the same PC are treated as one device. Revoking the token removes its endpoints.
CREATE TABLE "notify_endpoints" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('desktop', 'webpush')),
  "install_id" text NOT NULL,
  "token_id" text REFERENCES "api_tokens"("id") ON DELETE CASCADE,
  "device_id" text,
  "label" text NOT NULL DEFAULT '',
  "time_zone" text NOT NULL DEFAULT 'Asia/Seoul',
  "push_endpoint" text,
  "p256dh" text,
  "auth" text,
  "on_start" boolean NOT NULL DEFAULT true,
  "on_done" boolean NOT NULL DEFAULT true,
  "on_fail" boolean NOT NULL DEFAULT true,
  "show_title" boolean NOT NULL DEFAULT false,
  "seen_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  CONSTRAINT "notify_endpoints_install" UNIQUE ("user_id", "kind", "install_id")
);--> statement-breakpoint
CREATE UNIQUE INDEX "idx_notify_endpoints_push" ON "notify_endpoints" ("push_endpoint") WHERE "push_endpoint" IS NOT NULL;--> statement-breakpoint
-- One row per event and endpoint. `sent` means handed to the push service or collected by the Windows app, not that the user read it.
CREATE TABLE "notify_deliveries" (
  "user_id" text NOT NULL,
  "event_id" text NOT NULL,
  "endpoint_id" text NOT NULL,
  "state" text NOT NULL CHECK ("state" IN ('pending', 'sent', 'failed', 'expired', 'cancelled')),
  "attempts" integer NOT NULL DEFAULT 0,
  "next_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "status" integer,
  "error" text,
  "sent_at" timestamptz,
  "opened_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "event_id", "endpoint_id"),
  FOREIGN KEY ("user_id", "event_id") REFERENCES "notify_events"("user_id", "id") ON DELETE CASCADE,
  FOREIGN KEY ("user_id", "endpoint_id") REFERENCES "notify_endpoints"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX "idx_notify_deliveries_due" ON "notify_deliveries" ("next_at") WHERE "state" = 'pending';--> statement-breakpoint
-- The server's own key pair for Web Push (VAPID). The private key never leaves the server.
CREATE TABLE "notify_keys" (
  "id" boolean PRIMARY KEY DEFAULT true CHECK ("id"),
  "public_key" text NOT NULL,
  "private_key" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
