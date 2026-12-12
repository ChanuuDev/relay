import { sql } from "drizzle-orm";
import type { NoteFile, TaskLog } from "@relay/core";
import { bigint, boolean, check, customType, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export * from "./chat-schema.js";

const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
/** node-postgres는 Buffer, PGlite는 Uint8Array로 돌려준다. 둘 다 Uint8Array로 다룬다. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });

/** 1인 모델: 부트스트랩 때 기본 사용자 1행. 계정 기능은 나중에 여기에 붙는다. */
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: stamp("created_at").notNull().defaultNow(),
});

/** 기기별 API 토큰. 원문은 저장하지 않고 sha256 해시만 둔다. */
export const apiTokens = pgTable("api_tokens", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  createdAt: stamp("created_at").notNull().defaultNow(),
  lastUsedAt: stamp("last_used_at"),
  revokedAt: stamp("revoked_at"),
}, (t) => [uniqueIndex("api_tokens_hash_idx").on(t.tokenHash)]);

/** 원격 저장소에 기록을 남기는 PC. */
export const devices = pgTable("devices", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  tokenId: text("token_id").references(() => apiTokens.id),
  name: text("name").notNull(),
  platform: text("platform"),
  createdAt: stamp("created_at").notNull().defaultNow(),
  lastSeenAt: stamp("last_seen_at"),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  deviceId: text("device_id").references(() => devices.id),
  provider: text("provider").notNull(),
  agent: text("agent").notNull(),
  providerSessionId: text("provider_session_id").notNull(),
  sessionName: text("session_name"),
  model: text("model"),
  workingDirectory: text("working_directory").notNull(),
  summary: text("summary").notNull(),
  parentSessionId: text("parent_session_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: stamp("created_at").notNull(),
  updatedAt: stamp("updated_at").notNull(),
  endedAt: stamp("ended_at"),
  endReason: text("end_reason"),
  status: text("status"),
  pinned: boolean("pinned").notNull().default(false),
}, (t) => [
  uniqueIndex("sessions_user_provider_idx").on(t.userId, t.provider, t.providerSessionId),
  index("sessions_user_updated_idx").on(t.userId, t.updatedAt, t.id),
  index("sessions_parent_idx").on(t.parentSessionId),
  check("sessions_status_check", sql`${t.status} IS NULL OR ${t.status} IN ('working', 'blocked', 'handoff', 'done')`),
  check("sessions_parent_check", sql`${t.parentSessionId} IS NULL OR ${t.parentSessionId} <> ${t.id}`),
]);

export const sessionUpdates = pgTable("session_updates", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  summary: text("summary").notNull(),
  status: text("status"),
  createdAt: stamp("created_at").notNull(),
}, (t) => [
  uniqueIndex("session_updates_sequence_idx").on(t.sessionId, t.sequence),
  check("session_updates_sequence_check", sql`${t.sequence} > 0`),
  check("session_updates_status_check", sql`${t.status} IS NULL OR ${t.status} IN ('working', 'blocked', 'handoff', 'done')`),
]);

/** 메모 시각은 화면이 ms 정수로 비교하므로 bigint로 둔다. */
export const notes = pgTable("notes", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(),
  parentId: text("parent_id"),
  name: text("name").notNull().default(""),
  title: text("title").notNull().default(""),
  body: text("body").notNull().default(""),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  revision: integer("revision").notNull(),
  position: doublePrecision("position"),
  /** 메모에 올린 파일. Markdown 메모는 NULL이고, 글 파일은 내용이 body에, 그림·PDF는 note_images의 blob에 있다. */
  file: jsonb("file").$type<NoteFile>(),
}, (t) => [
  index("notes_user_parent_idx").on(t.userId, t.parentId),
  // 색인 표들이 (user_id, id)로 가리킨다(다른 사용자의 메모를 가리키지 못하게).
  uniqueIndex("notes_user_id_id_uniq").on(t.userId, t.id),
  check("notes_kind_check", sql`${t.kind} IN ('folder', 'note')`),
  check("notes_parent_check", sql`${t.parentId} IS NULL OR ${t.parentId} <> ${t.id}`),
]);

/** 메모에 붙인 그림과 메모에 올린 파일(그림·PDF)의 내용. id는 내용의 sha256이며, 사용자마다 따로 둔다. 본문은 /api/v1/notes/images/<id>로, 파일 메모는 file.blob으로 가리킨다. */
export const noteImages = pgTable("note_images", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  type: text("type").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  check("note_images_id_check", sql`length(${t.id}) = 64`),
]);

// ── 메모 의미 검색(파생 색인과 문서 정보) ─────────────────
// 줄마다 (user_id, note_id)로 메모를 가리키는 복합 외래 키가 걸려 있어(마이그레이션 0005), 메모를 지우면 함께 지워지고 다른 사용자의 메모를 가리킬 수 없다.
// 벡터는 float32 바이트(bytea)로 둔다. 개인 메모 규모에서는 앱이 메모리에서 전부 견주는 쪽이 벡터 확장(pgvector)을 두는 것보다 단순하고 정확하다.

/** 문서 유형·상태·출처. 원본 본문에 머리말을 끼워 넣지 않고 메모 옆에 둔다. */
export const noteMeta = pgTable("note_meta", {
  userId: text("user_id").notNull(),
  noteId: text("note_id").notNull(),
  docType: text("doc_type").notNull().default("memo"),
  docStatus: text("doc_status"),
  project: text("project").notNull().default(""),
  sourceRepo: text("source_repo"),
  sourcePath: text("source_path"),
  sourceCommit: text("source_commit"),
  supersededBy: text("superseded_by"),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.noteId] })]);

/** 에이전트가 쓴 의미 카드(요약·같은 뜻의 말·답하는 질문). */
export const noteCards = pgTable("note_cards", {
  userId: text("user_id").notNull(),
  noteId: text("note_id").notNull(),
  contentHash: text("content_hash").notNull(),
  summary: text("summary").notNull(),
  terms: jsonb("terms").$type<string[]>().notNull().default([]),
  questions: jsonb("questions").$type<string[]>().notNull().default([]),
  author: text("author").notNull().default(""),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.noteId] })]);

/** 임베딩 모델. 사용자마다 검색에 쓰는 모델(active)은 하나다. */
export const embeddingModels = pgTable("embedding_models", {
  userId: text("user_id").notNull().references(() => users.id),
  modelKey: text("model_key").notNull(),
  name: text("name").notNull(),
  dimensions: integer("dimensions").notNull(),
  prompt: text("prompt").notNull(),
  chunkVersion: integer("chunk_version").notNull(),
  floor: doublePrecision("floor").notNull().default(0),
  active: boolean("active").notNull().default(false),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.modelKey] })]);

/** 메모마다의 색인 상태와 임대. */
export const noteIndex = pgTable("note_index", {
  userId: text("user_id").notNull(),
  noteId: text("note_id").notNull(),
  modelKey: text("model_key").notNull(),
  inputHash: text("input_hash").notNull(),
  contentHash: text("content_hash").notNull(),
  chunkCount: integer("chunk_count").notNull(),
  status: text("status").notNull(),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  retryAt: bigint("retry_at", { mode: "number" }).notNull().default(0),
  leaseToken: text("lease_token"),
  leaseUntil: bigint("lease_until", { mode: "number" }).notNull().default(0),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.noteId, t.modelKey] }), index("note_index_model_idx").on(t.userId, t.modelKey)]);

/** 메모의 절(조각)과 그 벡터. chunk_index가 -1인 줄은 그 메모의 질의 벡터다. 원문은 싣지 않고 위치만 둔다. */
export const noteChunks = pgTable("note_chunks", {
  userId: text("user_id").notNull(),
  noteId: text("note_id").notNull(),
  modelKey: text("model_key").notNull(),
  chunkIndex: integer("chunk_index").notNull(),
  headingPath: text("heading_path").notNull().default(""),
  lineStart: integer("line_start").notNull(),
  lineEnd: integer("line_end").notNull(),
  charStart: integer("char_start").notNull(),
  charEnd: integer("char_end").notNull(),
  chunkHash: text("chunk_hash").notNull(),
  tokenCount: integer("token_count").notNull(),
  embedding: bytea("embedding").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.noteId, t.modelKey, t.chunkIndex] }), index("note_chunks_model_idx").on(t.userId, t.modelKey)]);

/** 미리 계산해 둔 의미 연결과 근거 절. */
export const noteSemanticLinks = pgTable("note_semantic_links", {
  userId: text("user_id").notNull(),
  modelKey: text("model_key").notNull(),
  sourceNoteId: text("source_note_id").notNull(),
  targetNoteId: text("target_note_id").notNull(),
  score: doublePrecision("score").notNull(),
  strength: doublePrecision("strength").notNull(),
  sourceHeading: text("source_heading").notNull().default(""),
  sourceStart: integer("source_start").notNull(),
  sourceEnd: integer("source_end").notNull(),
  targetHeading: text("target_heading").notNull().default(""),
  targetStart: integer("target_start").notNull(),
  targetEnd: integer("target_end").notNull(),
}, (t) => [primaryKey({ name: "note_semantic_links_pk", columns: [t.userId, t.modelKey, t.sourceNoteId, t.targetNoteId] }), index("note_semantic_links_target_idx").on(t.userId, t.modelKey, t.targetNoteId)]);

/** 사용자가 「관련 없음」으로 물린 제안. 색인을 다시 만들어도 남는 원본 자료다. a < b로 넣는다. */
export const noteLinkDismissals = pgTable("note_link_dismissals", {
  userId: text("user_id").notNull(),
  aNoteId: text("a_note_id").notNull(),
  bNoteId: text("b_note_id").notNull(),
  dismissedAt: bigint("dismissed_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ name: "note_link_dismissals_pk", columns: [t.userId, t.aNoteId, t.bNoteId] })]);

/** 문서 정보·카드(docs)와 색인(idx)이 바뀔 때마다 올리는 번호. 서버가 쥔 캐시를 버릴 때를 안다. */
export const noteIndexMeta = pgTable("note_index_meta", {
  userId: text("user_id").primaryKey().references(() => users.id),
  docs: integer("docs").notNull().default(0),
  idx: integer("idx").notNull().default(0),
});

export const notesMeta = pgTable("notes_meta", {
  userId: text("user_id").primaryKey().references(() => users.id),
  revision: integer("revision").notNull().default(0),
});

export const calculations = pgTable("calculations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  expression: text("expression").notNull(),
  result: text("result").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => [index("calculations_user_created_idx").on(t.userId, t.createdAt, t.id)]);

/** outbox 재전송이 같은 쓰기를 두 번 하지 않도록 첫 응답을 24시간 보관한다. */
export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  userId: text("user_id").notNull(),
  status: integer("status").notNull(),
  body: jsonb("body").$type<unknown>().notNull(),
  createdAt: stamp("created_at").notNull().defaultNow(),
});

/** 일정 관리 Task. 업무 보드는 board·status·position으로 칸과 순서를 읽는다. 시각은 화면이 ms 정수로 비교하므로 bigint다. */
export const tasks = pgTable("tasks", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  title: text("title").notNull().default(""),
  project: text("project").notNull().default(""),
  memo: text("memo").notNull().default(""),
  provider: text("provider"),
  status: text("status").notNull(),
  board: boolean("board").notNull().default(false),
  position: doublePrecision("position"),
  notes: jsonb("notes").$type<string[]>().notNull().default([]),
  /** 이 Task를 쪼갠 설계 메모의 ID(같은 값이 한 업무 묶음), 출처 블루프린트의 ID, 에이전트가 남긴 작업 기록 */
  design: text("design"),
  blueprint: text("blueprint"),
  log: jsonb("log").$type<TaskLog[]>().notNull().default([]),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  completedAt: bigint("completed_at", { mode: "number" }),
  revision: integer("revision").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  check("tasks_status_check", sql`${t.status} IN ('todo', 'doing', 'review', 'done')`),
  check("tasks_provider_check", sql`${t.provider} IS NULL OR ${t.provider} IN ('anthropic', 'openai', 'xai', 'cursor', 'google')`),
]);

/** 캘린더 일정. start·end는 종일이면 YYYY-MM-DD, 아니면 시간대 없는 YYYY-MM-DDTHH:MM이라 글자 순서가 시간 순서다. */
export const calendarEvents = pgTable("calendar_events", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  title: text("title").notNull().default(""),
  allDay: boolean("all_day").notNull(),
  startAt: text("start_at").notNull(),
  endAt: text("end_at").notNull(),
  memo: text("memo").notNull().default(""),
  color: text("color").notNull(),
  attachments: jsonb("attachments").$type<Array<{ kind: "note" | "task"; id: string }>>().notNull().default([]),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  revision: integer("revision").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("calendar_events_user_start_idx").on(t.userId, t.startAt),
  check("calendar_events_range_check", sql`${t.endAt} >= ${t.startAt}`),
]);

export const plannerMeta = pgTable("planner_meta", {
  userId: text("user_id").primaryKey().references(() => users.id),
  revision: integer("revision").notNull().default(0),
});

/** 공휴일 공공 API(한국천문연구원 특일 정보)로 받아 둔 해. 매일 서울 00:00에 올해·내년을 다시 받는다. 사용자와 무관하다. */
export const holidayYears = pgTable("holiday_years", {
  year: integer("year").primaryKey(),
  items: jsonb("items").$type<Array<{ date: string; name: string; kind: "holiday" | "substitute" | "temporary"; of?: string }>>().notNull(),
  syncedAt: stamp("synced_at").notNull(),
});

/** 잔디용 기록 로그. session_updates에 에이전트 기록이 들어올 때 트리거가 남기며, 세션이 보관 기간으로 지워져도 남는다. */
export const activityLog = pgTable("activity_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  userId: text("user_id").notNull(),
  sessionId: text("session_id").notNull(),
  provider: text("provider").notNull(),
  agent: text("agent").notNull(),
  createdAt: stamp("created_at").notNull(),
}, (t) => [index("activity_log_user_created_idx").on(t.userId, t.createdAt)]);

// ── Relay Blueprint · 다중 봇 전달 ────────────────────────

export const blueprints = pgTable("blueprints", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  slug: text("slug"),
  title: text("title").notNull().default(""),
  description: text("description").notNull().default(""),
  project: text("project").notNull().default(""),
  graphVersion: integer("graph_version").notNull().default(1),
  graphJson: jsonb("graph_json").$type<Record<string, unknown>>().notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  revision: integer("revision").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("blueprints_user_updated_idx").on(t.userId, t.updatedAt, t.id),
]);

export const blueprintsMeta = pgTable("blueprints_meta", {
  userId: text("user_id").primaryKey().references(() => users.id),
  revision: integer("revision").notNull().default(0),
});

export const blueprintDeliveries = pgTable("blueprint_deliveries", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  blueprintId: text("blueprint_id"),
  blueprintTitle: text("blueprint_title").notNull().default(""),
  compiledHash: text("compiled_hash").notNull(),
  deliveryStyle: text("delivery_style").notNull(),
  adapterId: text("adapter_id").notNull(),
  targetId: text("target_id").notNull(),
  targetName: text("target_name").notNull().default(""),
  deviceId: text("device_id").notNull().default("local"),
  subject: text("subject").notNull().default(""),
  extraNote: text("extra_note").notNull().default(""),
  optionsJson: jsonb("options_json").$type<Record<string, unknown>>().notNull().default({}),
  state: text("state").notNull(),
  externalRefJson: jsonb("external_ref_json").$type<Record<string, unknown> | null>(),
  summary: text("summary"),
  error: text("error"),
  repliesJson: jsonb("replies_json").$type<Array<{ at: number; from: "bot" | "user"; text: string; messageId?: string }>>().notNull().default([]),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("blueprint_deliveries_bp_idx").on(t.userId, t.blueprintId, t.createdAt),
  index("blueprint_deliveries_device_idx").on(t.userId, t.deviceId, t.state, t.createdAt),
]);

export const botProfiles = pgTable("bot_profiles", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  adapterId: text("adapter_id").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  deviceId: text("device_id").notNull().default("local"),
  defaultDeliveryStyle: text("default_delivery_style").notNull().default("inline"),
  configJson: jsonb("config_json").$type<Record<string, unknown>>().notNull().default({}),
  secretJson: jsonb("secret_json").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const botDeviceTargets = pgTable("bot_device_targets", {
  userId: text("user_id").notNull().references(() => users.id),
  deviceId: text("device_id").notNull(),
  deviceName: text("device_name").notNull().default(""),
  adapterId: text("adapter_id").notNull(),
  targetsJson: jsonb("targets_json").$type<unknown[]>().notNull().default([]),
  reportedAt: bigint("reported_at", { mode: "number" }).notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.deviceId, t.adapterId] })]);

export const inboxMessages = pgTable("inbox_messages", {
  userId: text("user_id").notNull().references(() => users.id),
  id: text("id").notNull(),
  deliveryId: text("delivery_id"),
  blueprintId: text("blueprint_id"),
  blueprintTitle: text("blueprint_title").notNull().default(""),
  senderKind: text("sender_kind").notNull().default("bot"),
  adapterId: text("adapter_id").notNull().default(""),
  senderId: text("sender_id").notNull().default(""),
  senderName: text("sender_name").notNull().default(""),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull(),
  state: text("state").notNull().default("finished"),
  sourceKey: text("source_key"),
  metaJson: jsonb("meta_json").$type<Record<string, unknown> | null>(),
  readAt: bigint("read_at", { mode: "number" }),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.id] }),
  index("inbox_messages_user_created_idx").on(t.userId, t.createdAt, t.id),
  index("inbox_messages_user_unread_idx").on(t.userId, t.readAt, t.createdAt),
  index("inbox_messages_user_delivery_idx").on(t.userId, t.deliveryId, t.createdAt),
]);
