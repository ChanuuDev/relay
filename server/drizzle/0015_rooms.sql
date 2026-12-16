-- Relay 2.0 Messenger: a room has a host bot and member bots that handle the user's agendas.
-- A room may point at a space (NULL: every bot works in its own default place). Each bot of a room runs in its own hidden chat
-- (`chat_threads.room_id`), so sessions, stop and approvals keep going through the existing executor and never mix across rooms.
CREATE TABLE "chat_rooms" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "name" text NOT NULL,
  "space_id" text,
  "execution_device_id" text NOT NULL,
  "host_bot_id" text,
  "version" bigint NOT NULL DEFAULT 1,
  "next_seq" bigint NOT NULL DEFAULT 1,
  "next_agenda" integer NOT NULL DEFAULT 1,
  "message_count" integer NOT NULL DEFAULT 0,
  "preview" text NOT NULL DEFAULT '',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "last_message_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  FOREIGN KEY ("user_id", "execution_device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_chat_rooms_device" ON "chat_rooms" ("user_id", "execution_device_id", "last_message_at");--> statement-breakpoint
CREATE INDEX "idx_chat_rooms_space" ON "chat_rooms" ("user_id", "space_id") WHERE "space_id" IS NOT NULL;--> statement-breakpoint
-- A bot stays in the room after it was deleted or unplaced from the space; it simply cannot be sent to.
CREATE TABLE "chat_room_bots" (
  "user_id" text NOT NULL,
  "room_id" text NOT NULL,
  "bot_id" text NOT NULL,
  "position" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "room_id", "bot_id"),
  FOREIGN KEY ("user_id", "room_id") REFERENCES "chat_rooms"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
-- The room stays; an agenda has a start and an end. `links` are Relay tasks, notes and events tied to the agenda.
CREATE TABLE "chat_room_agendas" (
  "user_id" text NOT NULL,
  "room_id" text NOT NULL,
  "id" text NOT NULL,
  "number" integer NOT NULL,
  "title" text NOT NULL,
  "state" text NOT NULL DEFAULT 'open' CHECK ("state" IN ('open', 'done')),
  "opened_by" jsonb NOT NULL DEFAULT '{"kind":"user"}'::jsonb,
  "closed_by" jsonb,
  "result" text,
  "links" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "closed_at" timestamptz,
  PRIMARY KEY ("user_id", "room_id", "id"),
  CONSTRAINT "chat_room_agendas_number" UNIQUE ("user_id", "room_id", "number"),
  FOREIGN KEY ("user_id", "room_id") REFERENCES "chat_rooms"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
-- What was said in the room, in order. A bot's line points at the reply in its hidden chat (`thread_id`, `reply_id`),
-- so the text, progress and state are read from there. `request_id` makes a resent user message land once.
CREATE TABLE "chat_room_messages" (
  "user_id" text NOT NULL,
  "room_id" text NOT NULL,
  "id" text NOT NULL,
  "seq" bigint NOT NULL,
  "role" text NOT NULL CHECK ("role" IN ('user', 'bot', 'notice')),
  "agenda_id" text,
  "body" text NOT NULL DEFAULT '',
  "attachments" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "targets" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "steered" boolean NOT NULL DEFAULT false,
  "bot_id" text,
  "bot_name" text,
  "thread_id" text,
  "turn_id" text,
  "reply_id" text,
  "notice" jsonb,
  "request_id" text,
  "request_hash" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "room_id", "id"),
  FOREIGN KEY ("user_id", "room_id") REFERENCES "chat_rooms"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE UNIQUE INDEX "idx_chat_room_messages_seq" ON "chat_room_messages" ("user_id", "room_id", "seq");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_chat_room_messages_request" ON "chat_room_messages" ("user_id", "room_id", "request_id") WHERE "request_id" IS NOT NULL;--> statement-breakpoint
-- NULL means an ordinary chat. A room's hidden chats are left out of the chat list.
ALTER TABLE "chat_threads" ADD COLUMN "room_id" text;--> statement-breakpoint
CREATE INDEX "idx_chat_threads_room" ON "chat_threads" ("user_id", "room_id", "bot_id") WHERE "room_id" IS NOT NULL;--> statement-breakpoint
-- A room turn: the room and agenda it belongs to, and the room briefing given to the bot ahead of the words
-- (who is in the room, the agenda, what was said since the bot last spoke). The hidden chat keeps only the words.
ALTER TABLE "chat_turns" ADD COLUMN "room_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "agenda_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "preface" text;
