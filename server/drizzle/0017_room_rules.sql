-- Relay 2.11 Messenger: what everyone in a room shares. `guide` is written by the user only; `decision` is written by the user or by a bot
-- of the room. `spaces` lists the spaces (an empty string stands for "no space") where the text applies. When a room moves to another
-- space, texts written before stay in the room but are not handed to the bots until the user carries them over.
CREATE TABLE "chat_room_rules" (
  "user_id" text NOT NULL,
  "room_id" text NOT NULL,
  "id" text NOT NULL,
  "number" integer NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('guide', 'decision')),
  "body" text NOT NULL,
  "by" jsonb NOT NULL,
  "agenda_id" text,
  "spaces" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "history" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "version" bigint NOT NULL DEFAULT 1,
  "seq" bigint NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "room_id", "id"),
  CONSTRAINT "chat_room_rules_number" UNIQUE ("user_id", "room_id", "number"),
  FOREIGN KEY ("user_id", "room_id") REFERENCES "chat_rooms"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
ALTER TABLE "chat_rooms" ADD COLUMN "next_rule" integer NOT NULL DEFAULT 1;
