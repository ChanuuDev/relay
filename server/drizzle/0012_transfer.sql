-- Moving a whole store between databases. Rows wait in `migration_rows` until every batch is checked, then go in together.
CREATE TABLE "storage_identity" (
  "id" boolean PRIMARY KEY DEFAULT true CHECK ("id"),
  "backend_id" text NOT NULL
);--> statement-breakpoint
INSERT INTO "storage_identity" ("backend_id") VALUES ('db_' || replace(gen_random_uuid()::text, '-', ''));--> statement-breakpoint
-- Which profile may write to this database, per kind of data. An older epoch is refused.
CREATE TABLE "storage_bindings" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "domain" text NOT NULL CHECK ("domain" IN ('general', 'chat')),
  "store_id" text NOT NULL,
  "epoch" bigint NOT NULL,
  "state" text NOT NULL CHECK ("state" IN ('prepared', 'active', 'frozen')),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "domain", "store_id")
);--> statement-breakpoint
CREATE TABLE "migration_jobs" (
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "id" text NOT NULL,
  "device_id" text,
  "source_kind" text NOT NULL,
  "source_snapshot" text NOT NULL,
  "scope" text NOT NULL,
  "mapping_version" integer NOT NULL,
  "stage" text NOT NULL CHECK ("stage" IN ('copying', 'verified', 'promoted', 'discarded')),
  "manifest" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "approved_at" timestamptz,
  PRIMARY KEY ("user_id", "id")
);--> statement-breakpoint
CREATE TABLE "migration_batches" (
  "user_id" text NOT NULL,
  "job_id" text NOT NULL,
  "entity" text NOT NULL,
  "key_from" text NOT NULL,
  "key_to" text NOT NULL,
  "mapping_version" integer NOT NULL,
  "input_hash" text NOT NULL,
  "row_count" integer NOT NULL,
  "result" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "job_id", "entity", "key_from", "mapping_version"),
  FOREIGN KEY ("user_id", "job_id") REFERENCES "migration_jobs"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE TABLE "migration_rows" (
  "user_id" text NOT NULL,
  "job_id" text NOT NULL,
  "entity" text NOT NULL,
  "source_id" text NOT NULL,
  "row_hash" text NOT NULL,
  "data" jsonb NOT NULL,
  "bytes" bytea,
  PRIMARY KEY ("user_id", "job_id", "entity", "source_id"),
  FOREIGN KEY ("user_id", "job_id") REFERENCES "migration_jobs"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE TABLE "migration_id_map" (
  "user_id" text NOT NULL,
  "job_id" text NOT NULL,
  "entity" text NOT NULL,
  "source_id" text NOT NULL,
  "target_id" text NOT NULL,
  PRIMARY KEY ("user_id", "job_id", "entity", "source_id"),
  FOREIGN KEY ("user_id", "job_id") REFERENCES "migration_jobs"("user_id", "id") ON DELETE CASCADE
);--> statement-breakpoint
CREATE TABLE "migration_rejections" (
  "user_id" text NOT NULL,
  "job_id" text NOT NULL,
  "entity" text NOT NULL,
  "source_id" text NOT NULL,
  "reason" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "job_id", "entity", "source_id"),
  FOREIGN KEY ("user_id", "job_id") REFERENCES "migration_jobs"("user_id", "id") ON DELETE CASCADE
);
