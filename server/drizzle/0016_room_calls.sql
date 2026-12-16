-- Relay 2.0 Messenger: bots call each other inside a room. The host assigns work (`assign`), any member asks or requests a review
-- (`ask`), and the result of a finished call goes back to the caller as a `report`. A call waits while its target is answering and
-- starts when the target is free, so the queue lives here and survives a restart. Calls stop when their agenda is closed.
CREATE TABLE "chat_room_calls" (
  "user_id" text NOT NULL,
  "room_id" text NOT NULL,
  "id" text NOT NULL,
  "agenda_id" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('assign', 'ask', 'report')),
  "state" text NOT NULL DEFAULT 'waiting' CHECK ("state" IN ('waiting', 'running', 'done', 'failed', 'cancelled')),
  "from_bot_id" text NOT NULL,
  "from_bot_name" text NOT NULL DEFAULT '',
  "to_bot_id" text NOT NULL,
  "to_bot_name" text NOT NULL DEFAULT '',
  "body" text NOT NULL,
  "wait" boolean NOT NULL DEFAULT false,
  "parent_id" text,
  "request_id" text NOT NULL,
  "thread_id" text,
  "turn_id" text,
  "reply_id" text,
  "error" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "started_at" timestamptz,
  "ended_at" timestamptz,
  -- When the caller of a waited call (`wait`) read its result. A finished waited call nobody read is handed back as a report.
  "taken_at" timestamptz,
  PRIMARY KEY ("user_id", "room_id", "id"),
  CONSTRAINT "chat_room_calls_request" UNIQUE ("user_id", "room_id", "request_id"),
  FOREIGN KEY ("user_id", "room_id") REFERENCES "chat_rooms"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX "idx_chat_room_calls_live" ON "chat_room_calls" ("user_id", "created_at") WHERE "state" IN ('waiting', 'running') OR ("wait" AND "taken_at" IS NULL);--> statement-breakpoint
CREATE INDEX "idx_chat_room_calls_agenda" ON "chat_room_calls" ("user_id", "room_id", "agenda_id", "created_at");--> statement-breakpoint
-- A `call` line is what a bot (or a room schedule) said to another bot in the room. `call_kind` is `schedule` for a room schedule,
-- which has no row in chat_room_calls.
ALTER TABLE "chat_room_messages" DROP CONSTRAINT "chat_room_messages_role_check";--> statement-breakpoint
ALTER TABLE "chat_room_messages" ADD CONSTRAINT "chat_room_messages_role_check" CHECK ("role" IN ('user', 'bot', 'notice', 'call'));--> statement-breakpoint
ALTER TABLE "chat_room_messages" ADD COLUMN "call_id" text;--> statement-breakpoint
ALTER TABLE "chat_room_messages" ADD COLUMN "call_kind" text;--> statement-breakpoint
-- A room schedule: the schedule of a bot that speaks in a room instead of its own chat.
ALTER TABLE "bot_schedules" ADD COLUMN "room" jsonb;--> statement-breakpoint
-- `asking`: a bot started waiting for the user's approval or answer. Once per occurrence, in its own stage.
ALTER TABLE "notify_events" DROP CONSTRAINT "notify_events_stage_check";--> statement-breakpoint
ALTER TABLE "notify_events" ADD CONSTRAINT "notify_events_stage_check" CHECK ("stage" IN ('start', 'ask', 'terminal'));--> statement-breakpoint
ALTER TABLE "notify_events" DROP CONSTRAINT "notify_events_kind_check";--> statement-breakpoint
ALTER TABLE "notify_events" ADD CONSTRAINT "notify_events_kind_check" CHECK ("kind" IN ('schedule_start', 'done', 'stopped', 'failed', 'schedule_failed', 'asking'));
