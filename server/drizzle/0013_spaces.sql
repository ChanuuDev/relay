-- Relay 2.0: a space groups chats. Bots are placed in a space, and each question in a space chat picks one of the placed bots,
-- so the bot is recorded per turn and per reply (`chat_threads.bot_id` is only the bot that last accepted a turn).
-- A space may name a working directory. The path itself stays on the execution PC: `work_dir` holds `relay-device://<device>/<key>`
-- (or the path on that PC's own data service) and `work_dir_name` only the folder's name.
CREATE TABLE "chat_spaces" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "name" text NOT NULL,
  "execution_device_id" text NOT NULL,
  "work_dir" text,
  "work_dir_name" text,
  "version" bigint NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "id"),
  FOREIGN KEY ("user_id", "execution_device_id") REFERENCES "devices"("user_id", "id")
);--> statement-breakpoint
CREATE INDEX "idx_chat_spaces_device" ON "chat_spaces" ("user_id", "execution_device_id", "created_at");--> statement-breakpoint
-- A bot stays placed even while its PC is off or after it was deleted there; such a placement simply cannot be sent to.
CREATE TABLE "chat_space_bots" (
  "user_id" text NOT NULL,
  "space_id" text NOT NULL,
  "bot_id" text NOT NULL,
  "position" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "space_id", "bot_id"),
  FOREIGN KEY ("user_id", "space_id") REFERENCES "chat_spaces"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
-- NULL means the chat is unsorted. Deleting a space moves its chats back to unsorted (done by the service).
ALTER TABLE "chat_threads" ADD COLUMN "space_id" text;--> statement-breakpoint
CREATE INDEX "idx_chat_threads_space" ON "chat_threads" ("user_id", "space_id") WHERE "space_id" IS NOT NULL;--> statement-breakpoint
-- What a turn was sent with: the bot (and the bot before it), the space and the working directory at that moment.
-- `work_scope` tells whether an agent session may be continued: it changes with the space and its working directory.
ALTER TABLE "chat_turns" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "bot_name" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "source_bot_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "source_bot_name" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "space_id" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "work_dir" text;--> statement-breakpoint
ALTER TABLE "chat_turns" ADD COLUMN "work_scope" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "bot_name" text;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "switched_bot" text;--> statement-breakpoint
-- A session belongs to one bot. Sessions recorded before this column are never continued in a space chat.
ALTER TABLE "chat_agent_sessions" ADD COLUMN "bot_id" text;--> statement-breakpoint
ALTER TABLE "chat_agent_sessions" ADD COLUMN "work_scope" text NOT NULL DEFAULT '';
