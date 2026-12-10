ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "design" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "blueprint" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "log" jsonb DEFAULT '[]'::jsonb NOT NULL;
