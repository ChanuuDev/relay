import type { Database } from "bun:sqlite";
import { type ChatAttachment, type TransferEntity, type TransferRow } from "@relay/core";
import type { DeviceFiles } from "../../chat/device-files";
import type { StoragePlace } from "../profile";
import { readTable } from "./sqlite-reader";

/*
 * 원본의 줄을 옮겨 갈 PostgreSQL 표의 열로 바꾼다. 글은 다듬지 않고 그대로 두며, 시각은 같은 순간을 가리키게만 바꾼다.
 * 옮기지 않는 것: CLI의 실제 세션 번호·프로세스 번호·폴더 경로·권한 규칙·MCP 설정(이 PC에만 둔다), 색인 임대, 중앙으로 갈 때의 Webhook 비밀.
 */

/** PostgreSQL이 담지 못하는 줄. 까닭만 남기고 내용은 적지 않는다. */
export class Unmappable extends Error {}
export type Mapped = { data: Record<string, unknown>; bytes?: Uint8Array; key?: string };
export type MapContext = { place: StoragePlace; /** 옮겨 갈 저장소가 아는 이 PC의 번호 */ deviceId: string; files: DeviceFiles };

type Raw = Record<string, unknown>;
const NATIVE_ADAPTER = "native";
const OTHER_DEVICE = "other";

const json = (value: unknown): unknown => {
  if (typeof value !== "string") throw new Unmappable("json");
  try { return JSON.parse(value); } catch { throw new Unmappable("json"); }
};
const jsonOrNull = (value: unknown) => (value === null || value === "" ? null : json(value));
const bool = (value: unknown) => value === 1;
/** 밀리초 정수 또는 ISO 글 → 같은 순간의 ISO 글. */
const time = (value: unknown): string => {
  const at = new Date(typeof value === "number" ? value : String(value));
  if (Number.isNaN(at.getTime())) throw new Unmappable("time");
  return at.toISOString();
};
const timeOrNull = (value: unknown) => (value === null ? null : time(value));
const filled = (value: unknown) => (typeof value === "string" && value ? value : null);
/** `notes_json` → `notes`처럼 이름과 형식이 함께 바뀌는 열. */
const rename = (raw: Raw, names: Record<string, string>) => { const row = { ...raw }; for (const [from, to] of Object.entries(names)) { delete row[from]; row[to] = json(raw[from]); } return row; };

/** 이 값이 PostgreSQL의 글과 jsonb에 그대로 들어가는지 본다. 들어가지 않으면 고치지 않고 빼 둔다. */
function checkValue(value: unknown): void {
  if (typeof value === "string") { if (value.includes("\0")) throw new Unmappable("nul"); if (!value.isWellFormed()) throw new Unmappable("unicode"); }
  else if (typeof value === "number") { if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) throw new Unmappable("number"); }
  else if (typeof value === "bigint") throw new Unmappable("number");
  else if (Array.isArray(value)) value.forEach(checkValue);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { checkValue(key); checkValue(item); }
}

/** 원본에서 함께 봐야 정할 수 있는 것들. */
class Legacy {
  readonly engines: Map<string, string>;
  private readonly kinds: Map<string, string>;
  private readonly counts: Map<string, { n: number; last: number }>;
  constructor(db: Database) {
    this.engines = new Map((db.query("SELECT id, engine FROM native_bots").all() as { id: string; engine: string }[]).map((row) => [row.id, row.engine]));
    this.kinds = new Map((db.query("SELECT thread_id AS id, kind FROM bot_runs WHERE thread_id IS NOT NULL ORDER BY queued_at DESC, rowid DESC").all() as { id: string; kind: string }[]).map((row) => [row.id, row.kind]));
    for (const row of db.query("SELECT thread_id AS id FROM bot_schedules WHERE thread_id IS NOT NULL").all() as { id: string }[]) this.kinds.set(row.id, "schedule");
    // 옮기지 못하는 말은 세지 않는다. 대화의 말 수와 다음 순번은 옮겨 가는 말에 맞춘다.
    this.counts = new Map();
    for (const row of db.query("SELECT thread_id AS id, seq, text, attachments_json, activity_json, error FROM chat_messages").iterate() as Iterable<{ id: string; seq: number; text: string; attachments_json: string; activity_json: string | null; error: string | null }>) {
      try { checkValue([row.text, json(row.attachments_json), jsonOrNull(row.activity_json), row.error]); } catch (error) { if (error instanceof Unmappable) continue; throw error; }
      const size = this.counts.get(row.id);
      if (size) { size.n += 1; size.last = Math.max(size.last, row.seq); } else this.counts.set(row.id, { n: 1, last: row.seq });
    }
  }

  /** 어떻게 시작한 대화인가. 사람이 화면에서 연 봇 대화만 에이전트를 바꿀 수 있다. */
  origin(thread: Raw, ref: Raw | null): string {
    if (thread.adapter_id !== NATIVE_ADAPTER) return "external";
    const first = this.kinds.get(String(thread.id));
    if (ref?.deliveryId || first === "delivery") return "delivery";
    return first === "schedule" ? "schedule" : "manual";
  }
  size(threadId: string) { return this.counts.get(threadId) ?? { n: 0, last: 0 }; }
  /** 봇의 에이전트는 만든 뒤 바뀌지 않는다. 지운 봇의 것은 알 수 없다. */
  engineOf(targetId: unknown): string | null { return this.engines.get(String(targetId).replace(/^native:/, "")) ?? null; }
}

/** Relay 봇의 앞 세션 번호는 이 PC의 CLI만 아는 값이라 싣지 않는다. 다음 말은 저장된 대화를 발췌해 새 세션에 건넨다. */
function withoutSession(adapter: unknown, ref: unknown): Raw | null {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return null;
  const { dispatching: _dispatching, ...rest } = ref as Raw;
  if (adapter !== NATIVE_ADAPTER) return rest;
  const { sessionId: _session, ...kept } = rest;
  return Object.keys(kept).length ? kept : null;
}

const copy = (raw: Raw): Mapped => ({ data: { ...raw } });

/** relay.db(v20)의 줄을 바꾼다. held는 옮기지 못한 줄을 알린다. */
export function* fromSqlite(db: Database, entity: TransferEntity, context: MapContext, held: (id: string, reason: string) => void): Generator<Mapped> {
  const legacy = entity.domain === "chat" ? new Legacy(db) : null;
  const threadEngine = legacy && entity.name === "chat_messages" ? new Map((db.query("SELECT id, target_id AS target FROM chat_threads").all() as { id: string; target: string }[]).map((row) => [row.id, legacy.engineOf(row.target)])) : null;
  let order = 0;
  const convert = (raw: Raw): Mapped => {
    order += 1;
    switch (entity.name) {
      case "sessions": return { data: { ...rename(raw, { metadata_json: "metadata" }), device_id: context.deviceId, created_at: time(raw.created_at), updated_at: time(raw.updated_at), ended_at: timeOrNull(raw.ended_at), pinned: bool(raw.pinned) } };
      case "session_updates": return { data: { ...raw, created_at: time(raw.created_at) } };
      case "activity_log": { const { id, ...rest } = raw; return { key: JSON.stringify([id]), data: { ...rest, created_at: time(raw.created_at), _order: id } }; }
      case "notes": return { data: { ...raw, file: jsonOrNull(raw.file) } };
      case "note_images": case "note_chunks": { const { data, embedding, ...rest } = raw; return { data: rest, bytes: (entity.name === "note_images" ? data : embedding) as Uint8Array }; }
      case "note_cards": return { data: rename(raw, { terms_json: "terms", questions_json: "questions" }) };
      case "embedding_models": return { data: { ...raw, active: bool(raw.active) } };
      // 색인을 만들던 프로세스의 임대는 넘기지 않는다.
      case "note_index": return { data: { ...raw, lease_token: null, lease_until: 0 } };
      case "tasks": return { data: { ...rename(raw, { notes_json: "notes", log_json: "log" }), board: bool(raw.board) } };
      case "calendar_events": return { data: { ...rename(raw, { attachments_json: "attachments" }), all_day: bool(raw.all_day) } };
      case "blueprints": return { data: { ...raw, graph_json: json(raw.graph_json) } };
      case "blueprint_deliveries": return { data: { ...raw, device_id: raw.device_id === "local" ? context.deviceId : raw.device_id, options_json: json(raw.options_json), external_ref_json: withoutSession(raw.adapter_id, jsonOrNull(raw.external_ref_json)), replies_json: json(raw.replies_json) } };
      case "bot_profiles": return { data: secretsFor(context.place, { ...raw, device_id: raw.device_id === "local" ? "server" : raw.device_id, config_json: json(raw.config_json), secret_json: json(raw.secret_json), enabled: bool(raw.enabled) }) };
      case "inbox_messages": return { data: { ...raw, meta_json: jsonOrNull(raw.meta_json) } };
      case "native_bots": return { data: { id: raw.id, name: raw.name, description: raw.description, engine: raw.engine, model: filled(raw.model), effort: filled(raw.effort), level: raw.level, ask: bool(raw.ask), enabled: bool(raw.enabled), created_at: time(raw.created_at), updated_at: time(raw.updated_at), deleted_at: null } };
      case "chat_threads": {
        const ref = jsonOrNull(raw.external_ref_json) as Raw | null, size = legacy!.size(String(raw.id)), native = raw.adapter_id === NATIVE_ADAPTER, engine = native ? legacy!.engineOf(raw.target_id) : null;
        return { data: {
          id: raw.id, adapter_id: raw.adapter_id, target_id: raw.target_id, target_name: raw.target_name, bot_id: native ? String(raw.target_id).replace(/^native:/, "") : null, execution_device_id: context.deviceId, agent: raw.agent, origin: legacy!.origin(raw, ref),
          title: raw.title, state: raw.state, preview: raw.preview, external_ref: withoutSession(raw.adapter_id, ref), error: raw.error, model: filled(raw.model), effort: filled(raw.effort),
          route_version: 0, context_epoch: 0, context_start_id: null, context_policy: {}, active_engine: engine, active_session_key: null, next_seq: size.last + 1, message_count: size.n, space_id: null, room_id: null,
          created_at: time(raw.created_at), updated_at: time(raw.updated_at), last_message_at: time(raw.last_message_at),
        } };
      }
      case "chat_messages": return { data: {
        thread_id: raw.thread_id, id: raw.id, seq: raw.seq, turn_id: null, role: raw.role, state: raw.state, body: raw.text, attachments: context.files.hide(json(raw.attachments_json) as ChatAttachment[]), activity: jsonOrNull(raw.activity_json), error: raw.error,
        engine: raw.role === "assistant" ? threadEngine!.get(String(raw.thread_id)) ?? null : null, observed_model: null, switched_from: null, delivered: true, pinned_for_handoff: false, bot_id: null, bot_name: null, switched_bot: null, created_at: time(raw.created_at), updated_at: time(raw.updated_at),
      } };
      case "bot_runs": return { data: {
        id: raw.id, bot_id: raw.bot_id, device_id: context.deviceId, kind: raw.kind, thread_id: raw.thread_id, turn_id: null, delivery_id: raw.delivery_id, engine: legacy!.engines.get(String(raw.bot_id)) ?? null, session_key: null, resume: bool(raw.resume), state: raw.state,
        generation: 0, attempt_no: 1, policy_digest: null, last_event_seq: 0, prepared_at: null, queued_at: time(raw.queued_at), started_at: timeOrNull(raw.started_at), ended_at: timeOrNull(raw.ended_at), limit_ms: raw.limit_ms, reply: raw.reply, activity: jsonOrNull(raw.activity_json),
        error: raw.error, observed_model: raw.model, turns: raw.turns, cost_usd: raw.cost_usd, usage: jsonOrNull(raw.usage_json), cli_version: raw.cli_version, api_key_source: raw.api_key_source, rate: jsonOrNull(raw.rate_json), _order: order,
      } };
      case "bot_schedules": return { data: { ...rename(raw, { rule_json: "rule" }), room: null, device_id: context.deviceId, keep: bool(raw.keep), enabled: bool(raw.enabled), next_at: timeOrNull(raw.next_at), last_at: timeOrNull(raw.last_at), created_at: time(raw.created_at), updated_at: time(raw.updated_at) } };
      default: return copy(raw);
    }
  };
  // PostgreSQL에만 있는 표다.
  if (entity.name.startsWith("chat_room") || ["chat_spaces", "chat_space_bots", "chat_turns", "chat_agent_sessions", "chat_handoffs"].includes(entity.name)) return;
  const sort = entity.name === "bot_runs" ? ["queued_at", "rowid"] : entity.key;
  for (const raw of readTable(db, entity.name, sort)) {
    try { const row = convert(raw); checkValue(row.data); yield row; }
    catch (error) { if (!(error instanceof Unmappable)) throw error; held(JSON.stringify(entity.key.map((key) => raw[key])), error.message); }
  }
}

/** 공용 서버에는 Webhook의 비밀을 보내지 않는다. 비밀 없이는 보낼 수 없으므로 꺼 두고, 옮긴 뒤 다시 잇게 한다. */
const secretsFor = (place: StoragePlace, data: Raw): Raw => (place === "central-postgres" ? { ...data, secret_json: {}, enabled: false } : data);

/** 다른 PostgreSQL에서 내보낸 줄을 바꾼다. 기기 번호와 첨부 경로만 저장소마다 다르다. */
export function fromPostgres(entity: TransferEntity, row: TransferRow, context: MapContext & { sourceDeviceId: string; shown: DeviceFiles }): Mapped {
  const data = { ...row.data };
  const here = (value: unknown) => (value === context.sourceDeviceId ? context.deviceId : null);
  // 다른 PC의 번호는 옮겨 갈 저장소가 모른다.
  if (entity.name === "sessions") data.device_id = here(data.device_id);
  if (entity.name === "blueprint_deliveries") data.device_id = here(data.device_id) ?? (data.device_id === "server" || data.device_id === "local" ? data.device_id : OTHER_DEVICE);
  if (["chat_threads", "chat_spaces", "chat_rooms"].includes(entity.name)) data.execution_device_id = here(data.execution_device_id) ?? context.deviceId;
  // 작업 디렉토리도 첨부 경로처럼 저장소마다 적는 꼴이 다르다(그 PC의 경로 ↔ `relay-device://`).
  if ((entity.name === "chat_spaces" || entity.name === "chat_turns") && typeof data.work_dir === "string") data.work_dir = context.files.hidePath(context.shown.showPath(data.work_dir));
  if (["bot_runs", "bot_schedules", "chat_agent_sessions"].includes(entity.name)) data.device_id = here(data.device_id) ?? context.deviceId;
  if (entity.name === "chat_messages" || entity.name === "chat_room_messages") data.attachments = context.files.hide(context.shown.show(data.attachments as ChatAttachment[]));
  if (entity.name === "note_index") Object.assign(data, { lease_token: null, lease_until: 0 });
  return { key: row.id, data: entity.name === "bot_profiles" ? secretsFor(context.place, data) : data, ...(row.bytes === undefined ? {} : { bytes: Buffer.from(row.bytes, "base64") }) };
}
