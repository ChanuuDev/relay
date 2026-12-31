import type { BotEngineBinding, BotScheduleRoom, BotScheduleRule, ChatActivity, ChatAttachment, ChatExcluded, ChatRoomActor, ChatRoomLink, ChatRoomNotice, ChatRoomRule, NativeBotRate } from "@relay/core";
import { bigint, boolean, customType, doublePrecision, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/* 채팅·봇 실행·이관·스페이스·알림·대화방 테이블(0010~0015). 제약과 인덱스의 원본은 server/drizzle의 SQL이고 여기에는 질의에 쓰는 열만 적는다. */

const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const count = (name: string) => bigint(name, { mode: "number" });
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });

/** 이 채팅에서 봇에게 넘겨도 되는 범위. memory가 false면 봇의 기억도 쓰지 않는다(「이전 대화 없이」). alone은 차례에만 있는 값으로, 앞 대화를 싣지 않고 새 세션에서 도는 예약·전달이다. */
export type ContextPolicy = { memory?: boolean; alone?: boolean; memoLinks?: true };

export const chatThreads = pgTable("chat_threads", {
  userId: text("user_id").notNull(), id: text("id").notNull(),
  adapterId: text("adapter_id").notNull(), targetId: text("target_id").notNull(), targetName: text("target_name").notNull().default(""),
  botId: text("bot_id"), executionDeviceId: text("execution_device_id").notNull(), agent: text("agent"), origin: text("origin").notNull().default("unknown"),
  title: text("title").notNull().default(""), state: text("state").notNull().default("idle"), preview: text("preview").notNull().default(""),
  externalRef: jsonb("external_ref").$type<Record<string, unknown>>(), error: text("error"), model: text("model"), effort: text("effort"),
  routeVersion: count("route_version").notNull().default(0), contextEpoch: count("context_epoch").notNull().default(0), contextStartId: text("context_start_id"),
  contextPolicy: jsonb("context_policy").$type<ContextPolicy>().notNull().default({}), activeEngine: text("active_engine"), activeSessionKey: text("active_session_key"),
  nextSeq: count("next_seq").notNull().default(1), messageCount: integer("message_count").notNull().default(0), spaceId: text("space_id"),
  /** 대화방의 봇이 그 방에서 도는 숨은 채팅이면 그 방. 채팅 목록에는 보이지 않는다. */
  roomId: text("room_id"),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(), lastMessageAt: stamp("last_message_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

/** 스페이스. workDir은 실행 PC만 풀 수 있는 참조(`relay-device://`)이거나 그 PC 자신의 저장소에 둔 경로다. */
export const chatSpaces = pgTable("chat_spaces", {
  userId: text("user_id").notNull(), id: text("id").notNull(), name: text("name").notNull(), executionDeviceId: text("execution_device_id").notNull(),
  workDir: text("work_dir"), workDirName: text("work_dir_name"), version: count("version").notNull().default(1),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(), image: text("image"),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const chatSpaceBots = pgTable("chat_space_bots", {
  userId: text("user_id").notNull(), spaceId: text("space_id").notNull(), botId: text("bot_id").notNull(), position: integer("position").notNull().default(0), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.spaceId, t.botId] })]);

export const chatTurns = pgTable("chat_turns", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), id: text("id").notNull(),
  requestId: text("request_id").notNull(), requestHash: text("request_hash").notNull(), kind: text("kind").notNull().default("chat"), deliveryId: text("delivery_id"),
  inputIds: jsonb("input_ids").$type<string[]>().notNull().default([]), replyId: text("reply_id").notNull(), retryOf: text("retry_of"),
  sourceEngine: text("source_engine"), targetEngine: text("target_engine").notNull(), requestedModel: text("requested_model"), observedModel: text("observed_model"), effort: text("effort"),
  expectedVersion: count("expected_version").notNull().default(0), contextEpoch: count("context_epoch").notNull().default(0), contextStartId: text("context_start_id"),
  contextPolicy: jsonb("context_policy").$type<ContextPolicy>().notNull().default({}),
  botId: text("bot_id"), botName: text("bot_name"), sourceBotId: text("source_bot_id"), sourceBotName: text("source_bot_name"), spaceId: text("space_id"), workDir: text("work_dir"), workScope: text("work_scope").notNull().default(""),
  /** 예약이 제때 스스로 돈 회차(예약 ID와 원래 예정 시각). 알림이 회차를 가리는 데 쓴다. */
  scheduleId: text("schedule_id"), plannedAt: stamp("planned_at"),
  /** 대화방의 차례면 그 방과 안건, 그리고 봇에게 말 앞에 붙여 줄 방의 사정(참여 봇·안건·그사이 오간 말). */
  roomId: text("room_id"), agendaId: text("agenda_id"), preface: text("preface"),
  state: text("state").notNull(), error: text("error"), acceptedAt: stamp("accepted_at"), createdAt: stamp("created_at").notNull().defaultNow(), endedAt: stamp("ended_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.id] })]);

export const chatMessages = pgTable("chat_messages", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), id: text("id").notNull(), seq: count("seq").notNull(), turnId: text("turn_id"),
  role: text("role").notNull(), state: text("state").notNull().default("done"), body: text("body").notNull().default(""),
  attachments: jsonb("attachments").$type<ChatAttachment[]>().notNull().default([]), activity: jsonb("activity").$type<ChatActivity>(), error: text("error"),
  engine: text("engine"), observedModel: text("observed_model"), switchedFrom: text("switched_from"), delivered: boolean("delivered").notNull().default(true), pinned: boolean("pinned_for_handoff").notNull().default(false),
  botId: text("bot_id"), botName: text("bot_name"), switchedBot: text("switched_bot"),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.id] })]);

/** 대화방. 방의 봇은 chatRoomBots에 두고, 그 봇의 이 방 실행 채팅은 chatThreads에서 roomId와 botId로 찾는다. */
export const chatRooms = pgTable("chat_rooms", {
  userId: text("user_id").notNull(), id: text("id").notNull(), name: text("name").notNull(), spaceId: text("space_id"), executionDeviceId: text("execution_device_id").notNull(), hostBotId: text("host_bot_id"),
  version: count("version").notNull().default(1), nextSeq: count("next_seq").notNull().default(1), nextAgenda: integer("next_agenda").notNull().default(1), nextRule: integer("next_rule").notNull().default(1), messageCount: integer("message_count").notNull().default(0), preview: text("preview").notNull().default(""),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(), lastMessageAt: stamp("last_message_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const chatRoomBots = pgTable("chat_room_bots", {
  userId: text("user_id").notNull(), roomId: text("room_id").notNull(), botId: text("bot_id").notNull(), position: integer("position").notNull().default(0), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.roomId, t.botId] })]);

export const chatRoomAgendas = pgTable("chat_room_agendas", {
  userId: text("user_id").notNull(), roomId: text("room_id").notNull(), id: text("id").notNull(), number: integer("number").notNull(), title: text("title").notNull(), state: text("state").notNull().default("open"),
  openedBy: jsonb("opened_by").$type<ChatRoomActor>().notNull().default({ kind: "user" }), closedBy: jsonb("closed_by").$type<ChatRoomActor>(), result: text("result"), links: jsonb("links").$type<ChatRoomLink[]>().notNull().default([]),
  createdAt: stamp("created_at").notNull().defaultNow(), closedAt: stamp("closed_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.roomId, t.id] })]);

/** 방에서 오간 말. 봇의 말은 그 봇의 숨은 채팅에 있는 답(threadId·replyId)을 가리킨다. */
export const chatRoomMessages = pgTable("chat_room_messages", {
  userId: text("user_id").notNull(), roomId: text("room_id").notNull(), id: text("id").notNull(), seq: count("seq").notNull(), role: text("role").notNull(), agendaId: text("agenda_id"),
  body: text("body").notNull().default(""), attachments: jsonb("attachments").$type<ChatAttachment[]>().notNull().default([]), targets: jsonb("targets").$type<{ botId: string; name: string }[]>().notNull().default([]), steered: boolean("steered").notNull().default(false),
  botId: text("bot_id"), botName: text("bot_name"), threadId: text("thread_id"), turnId: text("turn_id"), replyId: text("reply_id"), notice: jsonb("notice").$type<ChatRoomNotice>(),
  requestId: text("request_id"), requestHash: text("request_hash"), callId: text("call_id"), callKind: text("call_kind"), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.roomId, t.id] })]);

/** 방의 봇이 다른 봇을 부른 일(배정·질문·결과 회신). 받을 봇이 답하는 중이면 waiting으로 줄을 서고, 그 봇이 한가해지면 차례를 접수해 running이 된다. */
export const chatRoomCalls = pgTable("chat_room_calls", {
  userId: text("user_id").notNull(), roomId: text("room_id").notNull(), id: text("id").notNull(), agendaId: text("agenda_id").notNull(), kind: text("kind").notNull(), state: text("state").notNull().default("waiting"),
  fromBotId: text("from_bot_id").notNull(), fromBotName: text("from_bot_name").notNull().default(""), toBotId: text("to_bot_id").notNull(), toBotName: text("to_bot_name").notNull().default(""),
  body: text("body").notNull(), wait: boolean("wait").notNull().default(false), parentId: text("parent_id"), requestId: text("request_id").notNull(),
  threadId: text("thread_id"), turnId: text("turn_id"), replyId: text("reply_id"), error: text("error"),
  createdAt: stamp("created_at").notNull().defaultNow(), startedAt: stamp("started_at"), endedAt: stamp("ended_at"), takenAt: stamp("taken_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.roomId, t.id] })]);

/**
 * 방의 공통 지침(guide)과 결정사항(decision). spaces는 이 글을 쓰는 스페이스의 ID 목록이다(미지정은 빈 글자). 방의 스페이스가 여기에 없으면 봇에게 건네지 않는다.
 * seq는 마지막으로 바뀐 때의 방 순번이다. 봇이 마지막으로 말한 뒤 바뀐 것만 다시 알릴 때 쓴다.
 */
export const chatRoomRules = pgTable("chat_room_rules", {
  userId: text("user_id").notNull(), roomId: text("room_id").notNull(), id: text("id").notNull(), number: integer("number").notNull(), kind: text("kind").notNull(), body: text("body").notNull(),
  by: jsonb("by").$type<ChatRoomActor>().notNull(), agendaId: text("agenda_id"), spaces: jsonb("spaces").$type<string[]>().notNull().default([]), history: jsonb("history").$type<ChatRoomRule["history"]>().notNull().default([]),
  version: count("version").notNull().default(1), seq: count("seq").notNull().default(0), createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.roomId, t.id] })]);

export const chatMeta = pgTable("chat_meta", { userId: text("user_id").primaryKey(), revision: count("revision").notNull().default(0) });

export const nativeBots = pgTable("native_bots", {
  userId: text("user_id").notNull(), id: text("id").notNull(), name: text("name").notNull(), description: text("description").notNull().default(""),
  engine: text("engine").notNull().default("claude"), model: text("model"), effort: text("effort"), level: text("level").notNull().default("work"),
  ask: boolean("ask").notNull().default(false), enabled: boolean("enabled").notNull().default(true),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(), deletedAt: stamp("deleted_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const botDeviceBindings = pgTable("bot_device_bindings", {
  userId: text("user_id").notNull(), botId: text("bot_id").notNull(), deviceId: text("device_id").notNull(),
  engines: jsonb("engines").$type<BotEngineBinding[]>().notNull().default([]), projects: jsonb("projects").$type<string[]>().notNull().default([]), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.botId, t.deviceId] })]);

export const botRuns = pgTable("bot_runs", {
  userId: text("user_id").notNull(), id: text("id").notNull(), botId: text("bot_id"), deviceId: text("device_id").notNull(), kind: text("kind").notNull().default("chat"),
  threadId: text("thread_id"), turnId: text("turn_id"), deliveryId: text("delivery_id"), engine: text("engine"), sessionKey: text("session_key"), resume: boolean("resume").notNull().default(false),
  state: text("state").notNull(), generation: count("generation").notNull().default(0), attemptNo: integer("attempt_no").notNull().default(1), policyDigest: text("policy_digest"),
  queueSeq: count("queue_seq").generatedAlwaysAsIdentity(), lastEventSeq: count("last_event_seq").notNull().default(0),
  preparedAt: stamp("prepared_at"), queuedAt: stamp("queued_at").notNull().defaultNow(), startedAt: stamp("started_at"), endedAt: stamp("ended_at"), limitMs: count("limit_ms"),
  reply: text("reply"), activity: jsonb("activity").$type<ChatActivity>(), error: text("error"), observedModel: text("observed_model"), turns: integer("turns"), costUsd: doublePrecision("cost_usd"),
  usage: jsonb("usage").$type<Record<string, unknown>>(), cliVersion: text("cli_version"), apiKeySource: text("api_key_source"), rate: jsonb("rate").$type<NativeBotRate>(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const botSchedules = pgTable("bot_schedules", {
  userId: text("user_id").notNull(), id: text("id").notNull(), botId: text("bot_id").notNull(), deviceId: text("device_id").notNull(), title: text("title").notNull().default(""), text: text("text").notNull(),
  rule: jsonb("rule").$type<BotScheduleRule>().notNull(), keep: boolean("keep").notNull().default(false), threadId: text("thread_id"), enabled: boolean("enabled").notNull().default(true),
  nextAt: stamp("next_at"), lastAt: stamp("last_at"), lastError: text("last_error"), room: jsonb("room").$type<BotScheduleRoom>(), createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const chatAgentSessions = pgTable("chat_agent_sessions", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), id: text("id").notNull(), engine: text("engine").notNull(), deviceId: text("device_id").notNull(),
  accountScope: text("account_scope"), workspaceScope: text("workspace_scope").notNull().default(""), contextEpoch: count("context_epoch").notNull(), lastAcceptedTurnId: text("last_accepted_turn_id"),
  verified: boolean("verified").notNull().default(false), botId: text("bot_id"), workScope: text("work_scope").notNull().default(""), createdAt: stamp("created_at").notNull().defaultNow(), retiredAt: stamp("retired_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.id] })]);

export const chatHandoffs = pgTable("chat_handoffs", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), turnId: text("turn_id").notNull(), mode: text("mode").notNull(), sourceEpoch: count("source_epoch").notNull(),
  boundaryMessageId: text("boundary_message_id"), includedIds: jsonb("included_ids").$type<string[]>().notNull().default([]), omitted: jsonb("omitted").$type<ChatExcluded[]>().notNull().default([]),
  charCount: integer("char_count").notNull(), policyVersion: integer("policy_version").notNull(), digest: text("digest").notNull(), consentAt: stamp("consent_at"), consumedAt: stamp("consumed_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.turnId] })]);

export const chatSteers = pgTable("chat_steers", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), requestId: text("request_id").notNull(), requestHash: text("request_hash").notNull(), kind: text("kind").notNull().default("steer"),
  turnId: text("turn_id").notNull(), runId: text("run_id").notNull(), deviceId: text("device_id").notNull(), payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}), messageId: text("message_id"),
  state: text("state").notNull(), error: text("error"), orderSeq: count("order_seq").generatedAlwaysAsIdentity(), createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.requestId] })]);

export const chatDispatch = pgTable("chat_dispatch", {
  userId: text("user_id").notNull(), threadId: text("thread_id").notNull(), turnId: text("turn_id").notNull(), deviceId: text("device_id").notNull(), runId: text("run_id").notNull(),
  generation: count("generation").notNull().default(0), state: text("state").notNull(), leaseUntil: stamp("lease_until"), startedAt: stamp("started_at"), heartbeatAt: stamp("heartbeat_at"), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.threadId, t.turnId] })]);

export const chatExecutionEvents = pgTable("chat_execution_events", {
  userId: text("user_id").notNull(), runId: text("run_id").notNull(), generation: count("generation").notNull(), eventSeq: count("event_seq").notNull(), kind: text("kind").notNull(), digest: text("digest").notNull(), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.runId, t.generation, t.eventSeq] })]);

/** 알림 한 건. 사용자·회차·단계마다 한 줄뿐이다(0014). */
export const notifyEvents = pgTable("notify_events", {
  userId: text("user_id").notNull(), id: text("id").notNull(), occurrence: text("occurrence").notNull(), stage: text("stage").notNull(), kind: text("kind").notNull(), name: text("name").notNull().default(""),
  threadId: text("thread_id"), turnId: text("turn_id"), scheduleId: text("schedule_id"), botId: text("bot_id"), deviceId: text("device_id"), plannedAt: stamp("planned_at"),
  occurredAt: stamp("occurred_at").notNull().defaultNow(), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const notifyEndpoints = pgTable("notify_endpoints", {
  userId: text("user_id").notNull(), id: text("id").notNull(), kind: text("kind").notNull(), installId: text("install_id").notNull(), tokenId: text("token_id"), deviceId: text("device_id"),
  label: text("label").notNull().default(""), timeZone: text("time_zone").notNull().default("Asia/Seoul"), pushEndpoint: text("push_endpoint"), p256dh: text("p256dh"), auth: text("auth"),
  onStart: boolean("on_start").notNull().default(true), onDone: boolean("on_done").notNull().default(true), onFail: boolean("on_fail").notNull().default(true), showTitle: boolean("show_title").notNull().default(false),
  seenAt: stamp("seen_at"), createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);

export const notifyDeliveries = pgTable("notify_deliveries", {
  userId: text("user_id").notNull(), eventId: text("event_id").notNull(), endpointId: text("endpoint_id").notNull(), state: text("state").notNull(), attempts: integer("attempts").notNull().default(0),
  nextAt: stamp("next_at").notNull().defaultNow(), expiresAt: stamp("expires_at").notNull(), status: integer("status"), error: text("error"), sentAt: stamp("sent_at"), openedAt: stamp("opened_at"), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.eventId, t.endpointId] })]);

export const notifyKeys = pgTable("notify_keys", { id: boolean("id").primaryKey().default(true), publicKey: text("public_key").notNull(), privateKey: text("private_key").notNull(), createdAt: stamp("created_at").notNull().defaultNow() });

export const storageIdentity = pgTable("storage_identity", { id: boolean("id").primaryKey().default(true), backendId: text("backend_id").notNull() });
export const storageBindings = pgTable("storage_bindings", {
  userId: text("user_id").notNull(), domain: text("domain").notNull(), storeId: text("store_id").notNull(), epoch: count("epoch").notNull(), state: text("state").notNull(), updatedAt: stamp("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.domain, t.storeId] })]);
export const migrationJobs = pgTable("migration_jobs", {
  userId: text("user_id").notNull(), id: text("id").notNull(), deviceId: text("device_id"), sourceKind: text("source_kind").notNull(), sourceSnapshot: text("source_snapshot").notNull(), scope: text("scope").notNull(), mappingVersion: integer("mapping_version").notNull(),
  stage: text("stage").notNull(), manifest: jsonb("manifest").$type<Record<string, unknown>>().notNull().default({}), summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: stamp("created_at").notNull().defaultNow(), updatedAt: stamp("updated_at").notNull().defaultNow(), approvedAt: stamp("approved_at"),
}, (t) => [primaryKey({ columns: [t.userId, t.id] })]);
export const migrationBatches = pgTable("migration_batches", {
  userId: text("user_id").notNull(), jobId: text("job_id").notNull(), entity: text("entity").notNull(), keyFrom: text("key_from").notNull(), keyTo: text("key_to").notNull(), mappingVersion: integer("mapping_version").notNull(),
  inputHash: text("input_hash").notNull(), rowCount: integer("row_count").notNull(), result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.jobId, t.entity, t.keyFrom, t.mappingVersion] })]);
export const migrationRows = pgTable("migration_rows", {
  userId: text("user_id").notNull(), jobId: text("job_id").notNull(), entity: text("entity").notNull(), sourceId: text("source_id").notNull(), rowHash: text("row_hash").notNull(), data: jsonb("data").$type<Record<string, unknown>>().notNull(), bytes: bytea("bytes"),
}, (t) => [primaryKey({ columns: [t.userId, t.jobId, t.entity, t.sourceId] })]);
export const migrationIdMap = pgTable("migration_id_map", {
  userId: text("user_id").notNull(), jobId: text("job_id").notNull(), entity: text("entity").notNull(), sourceId: text("source_id").notNull(), targetId: text("target_id").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.jobId, t.entity, t.sourceId] })]);
export const migrationRejections = pgTable("migration_rejections", {
  userId: text("user_id").notNull(), jobId: text("job_id").notNull(), entity: text("entity").notNull(), sourceId: text("source_id").notNull(), reason: text("reason").notNull(), createdAt: stamp("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.jobId, t.entity, t.sourceId] })]);
