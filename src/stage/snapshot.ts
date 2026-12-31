import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { checkNoteFile, parseNoteFile } from "@relay/core";
import columns from "./columns.json";

// 이 순서로 빈 시험 DB에 넣는다. 자격, 실행 대기열, 이관 중간 자료, 파생 색인은 포함하지 않는다.
export const tables = [
  "sessions", "session_updates", "note_images", "notes", "note_meta", "notes_meta", "tasks", "calendar_events",
  "planner_meta", "calculations", "blueprints", "blueprints_meta", "blueprint_deliveries", "inbox_messages", "bot_profiles", "native_bots", "chat_spaces", "chat_space_bots", "chat_rooms", "chat_room_bots",
  "chat_room_agendas", "chat_threads", "chat_turns", "chat_messages", "chat_room_calls", "chat_room_messages",
  "chat_room_rules", "chat_meta", "bot_schedules", "bot_runs",
] as const;
export type Table = typeof tables[number];
type Row = Record<string, unknown>;
export type Rows = Record<Table, Row[]>;
export interface Snapshot { version: 1; id: string; takenAt: string; rows: Rows; report: Record<string, number> }
export async function restoreRows(item: Snapshot, user: string, device: string, execute: (sql: string, params: string[]) => Promise<unknown>) {
  checkDate(item.takenAt);
  for (const table of tables) {
    const rows = item.rows[table];
    if (!rows.length) continue;
    const names = columns[table].split(" ").filter(name => name !== "queue_seq").map(name => '"' + name + '"').join(",");
    const records = rows.map(row => ({ ...row, ...("user_id" in row && { user_id: user }),
      ...("device_id" in row && { device_id: device }), ...("execution_device_id" in row && { execution_device_id: device }) }));
    const conflict = table.endsWith("_meta") && table !== "note_meta" ? " ON CONFLICT (user_id) DO UPDATE SET revision=excluded.revision" : "";
    await execute(`INSERT INTO "${table}" (${names}) SELECT ${names} FROM jsonb_populate_recordset(null::"${table}",$1::jsonb)${conflict}`, [JSON.stringify(records)]);
  }
}
const days = 7 * 86400000;
export function checkDate(takenAt: string) {
  const age = Date.now() - Date.parse(takenAt);
  if (!Number.isFinite(age) || age < 0 || age >= days) throw Error("자료 기준 시각이 없거나 7일이 지났습니다.");
}
export function checkSchema(found: Record<string, string>) {
  if (Object.keys(found).length !== Object.keys(columns).length ||
    Object.entries(columns).some(([name, fields]) => found[name] !== fields)) throw Error("정제 정책과 다른 표 또는 열입니다.");
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const masked = (text: string) => text.replace(/[^\s]/gu, "가");
const blocked = new Set("source_key external_ref_json meta_json active_session_key session_key external_ref error last_error source_repo source_path source_commit api_key_source activity usage rate work_dir work_dir_name image".split(" "));
const opaque = new Set("metadata context_policy secret_json options_json config_json".split(" "));
const identifiers = new Set("id thread_id turn_id parent_id parent_session_id session_id bot_id blueprint_id sender_id space_id room_id agenda_id reply_id note_id call_id host_bot_id from_bot_id to_bot_id source_bot_id schedule_id context_start_id retry_of delivery_id superseded_by design blueprint provider_session_id target_id request_id".split(" "));
const textFields = new Set("blueprint_title target_name subject extra_note sender_name title text name body preview summary memo description reply project session_name bot_name source_bot_name from_bot_name to_bot_name preface result expression model observed_model requested_model cli_version work_scope end_reason".split(" "));
const jsonKeys = new Set("bot statuses states workDir nodes edges viewport x y zoom data heading roleLabel sourceKind recursive sortBy maxNotes includeHistory includeChain priority description budgetTokens docTypes docStatuses excludeSuperseded tags recentDays query depth semantic limit redactSecrets deliveryStyle contentMode workflow defaultTarget sourcePort targetPort order label adapterId deviceId options minutes before state project status room at kind text provider sessionId name id path size type botId turnId title scheduleId number result by from to joined left count link change rule noteId taskId url version body createdAt updatedAt seq spaceId agendaId enabled roomId threadId mode value hour minute day days weekdays time timezone timeZone interval unit every startAt endAt date until event condition source target key targetId lastAt weekday monthDay cron times pattern start end repeat on scope".split(" "));
const structured = new Set("attachments log opened_by closed_by links targets notice by history rule room graph_json".split(" "));
const arrayColumns = new Set("attachments log links targets history".split(" "));
function fail(): never { throw Error("정책에 없는 JSON 또는 잘못된 참조입니다."); }

function verifyImage(row: Row) {
  if (typeof row.data !== "string" || !row.data.startsWith("\\x")) fail();
  const raw = Buffer.from(row.data.slice(2), "hex");
  if (!raw.length || row.data.length !== raw.length * 2 + 2 || raw.length !== Number(row.size) ||
      digest(raw) !== row.id || checkNoteFile(raw) !== row.type) throw Error("첨부 형식·크기 또는 해시가 다릅니다.");
}

function fileOf(value: unknown) {
  const file = parseNoteFile(value, "file");
  if (!file || Object.keys(value as Row).length !== Object.keys(file).length) return fail();
  return file;
}

function checkTables(rows: Rows) {
  if (Object.keys(rows).length !== tables.length || tables.some(t => !Array.isArray(rows[t]))) fail();
}

export function sanitize(rows: Rows, takenAt: string, replacement: Buffer): Snapshot {
  checkDate(takenAt);
  checkTables(rows);
  const report: Record<string, number> = { files: 0, missingFiles: 0, disabled: 0 };
  const ids = new Map<string, string>();
  function map(value: unknown): string {
    if (typeof value !== "string") return fail();
    if (!ids.has(value)) ids.set(value, randomUUID());
    return ids.get(value)!;
  }
  function clean(value: unknown, key = ""): unknown {
    if (Array.isArray(value)) return value.map(x => clean(x, key));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => {
        if (!jsonKeys.has(k)) return fail();
        if (k === "workDir") return [k, null];
        if (k === "defaultTarget") return [k, undefined];
        return [k, clean(v, k)];
      }));
    }
    if (typeof value !== "string") return value;
    if (key === "target" && (value === "host" || value === "bot")) return value;
    if (/Id$|^id$|^source$|^target$/.test(key)) return map(value);
    if (key === "time" && /^\d{2}:\d{2}$/.test(value)) return value;
    if (["kind", "provider", "type", "change", "rule", "sourceKind", "mode", "sortBy", "deliveryStyle", "workflow", "contentMode", "sourcePort", "targetPort", "priority", "status", "state", "statuses", "states"].includes(key) && /^[a-z/-]{1,40}$/.test(value)) return value;
    return masked(value);
  }
  const images = new Map<string, { id: string; size: number; originalSize: number; originalType: unknown }>();
  for (const row of rows.note_images) {
    verifyImage(row);
    const data = Buffer.concat([replacement, randomBytes(16)]);
    images.set(String(row.id), { id: digest(data), size: data.length, originalSize: Number(row.size), originalType: row.type });
    Object.assign(row, { id: digest(data), data: "\\x" + data.toString("hex"), size: data.length, type: "image/png" });
    report.files++;
  }
  for (const table of tables) {
    report[table] = rows[table].length;
    for (const row of rows[table]) {
      for (const [key, value] of Object.entries(row)) {
        if (!columns[table].split(" ").includes(key)) fail();
        if (value == null) continue;
        if (key === "user_id" || key === "device_id" || key === "execution_device_id") row[key] = "stage";
        else if (key === "slug") row[key] = map(value);
        else if (key === "replies_json") { if (!Array.isArray(value)) fail(); row[key] = []; }
        else if (key === "working_directory") row[key] = "stage";
        else if (key === "enabled" || key === "resume" || key === "wait") row[key] = false;
        else if (key === "next_at" || blocked.has(key)) row[key] = null;
        else if (opaque.has(key)) {
          if (typeof value !== "object" || Array.isArray(value)) fail();
          row[key] = {};
        } else if (key === "file") {
          const file = fileOf(value);
          if (file.format !== "text") {
            const image = images.get(file.blob) ?? fail();
            if (file.size !== image.originalSize || file.type !== image.originalType) fail();
            row[key] = { format: "image", blob: image.id, size: image.size, type: "image/png" };
          } else row[key] = { format: "text" };
        } else if (["notes", "spaces", "input_ids"].includes(key)) {
          if (!Array.isArray(value)) fail();
          row[key] = value.map(map);
        } else if (structured.has(key)) {
          if (typeof value !== "object" || Array.isArray(value) !== arrayColumns.has(key)) fail();
          if (key === "attachments" && Array.isArray(value)) report.missingFiles += value.filter(x => x?.path).length;
          row[key] = clean(value);
        } else if (typeof value === "object") fail();
        else if (table === "note_images") continue;
        else if (identifiers.has(key)) row[key] = map(value);
        else if (key === "request_hash" || key === "compiled_hash" || key === "policy_digest") row[key] = digest(randomBytes(32));
        else if (textFields.has(key) && typeof value === "string") {
          row[key] = table === "notes" && key === "body" ? value.split(/(\/api\/v1\/[^\s()]*?[a-f0-9]{64})/g).map(piece => {
            const image = images.get(piece.slice(-64));
            if (/^\/api\/v1\/notes\/images\/[a-f0-9]{64}$/.test(piece)) {
              if (!image) fail();
              return "![](/api/v1/notes/images/" + image.id + ")";
            }
            return masked(piece);
          }).join("") : masked(value);
        }
      }
      if (table === "blueprint_deliveries" && row.state !== "finished") row.state = "cancelled";
      if (table === "inbox_messages" && row.state === "working") row.state = "finished";
      if (table === "bot_runs") delete row.queue_seq;
      if (table === "bot_schedules") report.disabled++;
      if (table === "chat_threads") row.state = "idle";
      if (table === "chat_messages" && row.state === "working") row.state = "failed";
      if (table === "chat_turns" && row.state !== "done") row.state = "stopped";
      if (table === "bot_runs" && row.state !== "done") row.state = "interrupted";
      if (table === "chat_room_calls" && row.state !== "done") row.state = "cancelled";
    }
  }
  checkReferences(rows);
  return { version: 1, id: randomUUID(), takenAt, rows, report };
}

function checkReferences(rows: Rows) {
  const references: [Table, string, Table][] = [
    ["tasks", "design", "notes"], ["tasks", "blueprint", "blueprints"],
    ["chat_room_bots", "bot_id", "native_bots"], ["chat_space_bots", "bot_id", "native_bots"],
    ["chat_rooms", "host_bot_id", "native_bots"], ["chat_rooms", "space_id", "chat_spaces"],
    ["notes", "parent_id", "notes"], ["note_meta", "note_id", "notes"], ["note_meta", "superseded_by", "notes"],
    ["sessions", "parent_session_id", "sessions"], ["session_updates", "session_id", "sessions"],
    ["chat_space_bots", "space_id", "chat_spaces"], ["chat_room_bots", "room_id", "chat_rooms"],
    ["chat_room_agendas", "room_id", "chat_rooms"], ["chat_room_rules", "room_id", "chat_rooms"],
    ["chat_room_calls", "room_id", "chat_rooms"], ["chat_room_messages", "room_id", "chat_rooms"],
    ["chat_messages", "thread_id", "chat_threads"], ["chat_turns", "thread_id", "chat_threads"],
    ["bot_runs", "bot_id", "native_bots"], ["bot_schedules", "bot_id", "native_bots"],
  ];
  for (const [table, column, parent] of references) {
    const keys = new Set(rows[parent].map(row => row.id));
    if (rows[table].some(row => row[column] != null && !keys.has(row[column]))) fail();
  }
  const files = new Map(rows.note_images.map(row => [row.id, row]));
  for (const note of rows.notes) {
    if (note.file != null) {
      const file = fileOf(note.file);
      if (file.format !== "text") {
        const image = files.get(file.blob) ?? fail();
        if (image.size !== file.size || image.type !== file.type) fail();
      }
    }
    for (const [, id] of String(note.body).matchAll(/\/api\/v1\/notes\/images\/([a-f0-9]{64})/g)) if (!files.has(id)) fail();
  }
  const ids = (table: Table, key = "id") => new Set(rows[table].map(row => row[key]));
  const notes = ids("notes"), bots = ids("native_bots");
  const targets = new Map(Object.entries({
    note: notes, folder: notes, task: ids("tasks"), event: ids("calendar_events"),
    blueprint: ids("blueprints"), chat: ids("chat_threads"), session: ids("sessions", "provider_session_id"),
  }));
  for (const task of rows.tasks) for (const id of (task.notes ?? []) as string[]) if (!notes.has(id)) fail();
  for (const table of ["calendar_events", "chat_messages", "chat_room_messages", "chat_room_agendas"] as const) {
    for (const row of rows[table]) for (const ref of (row.attachments ?? row.links ?? []) as Row[]) {
      const target = targets.get(String(ref.kind));
      if (target ? !target.has(ref.id) : !["file", "directory", "image", "upload"].includes(String(ref.kind))) fail();
      if (ref.bot && !bots.has((ref.bot as Row).botId)) fail();
    }
  }
}

function checkJson(value: unknown) {
  if (Array.isArray(value)) value.forEach(checkJson);
  else if (value && typeof value === "object") for (const [key, part] of Object.entries(value)) {
    if (!jsonKeys.has(key)) fail();
    checkJson(part);
  }
}

function keyBytes(key: string) {
  if (!/^[a-f0-9]{64}$/i.test(key)) throw Error("정제본 전용 32바이트 키가 필요합니다.");
  return Buffer.from(key, "hex");
}
export function seal(snapshot: Snapshot, key: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", keyBytes(key), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}
export function unseal(bytes: Buffer, key: string): Snapshot {
  const cipher = createDecipheriv("aes-256-gcm", keyBytes(key), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  const item = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()) as Snapshot;
  if (item.version !== 1 || !/^[a-f0-9-]{36}$/.test(item.id)) fail();
  checkDate(item.takenAt);
  checkTables(item.rows);
  for (const table of tables) {
    if (item.rows[table].length !== item.report[table]) fail();
    for (const row of item.rows[table]) {
      for (const [name, value] of Object.entries(row)) {
        if (!columns[table].split(" ").includes(name)) fail();
        if (value == null) continue;
        if (blocked.has(name)) fail();
        if (opaque.has(name) && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length)) fail();
        if (structured.has(name)) {
          if (typeof value !== "object" || Array.isArray(value) !== arrayColumns.has(name)) fail();
          checkJson(value);
        } else if (["notes", "spaces", "input_ids", "replies_json"].includes(name)) {
          if (!Array.isArray(value) || value.some(id => typeof id !== "string") || (name === "replies_json" && value.length)) fail();
        } else if (typeof value === "object" && name !== "file" && !opaque.has(name)) fail();
      }
      if (table === "chat_threads" && row.state !== "idle") fail();
      if (table === "chat_messages" && row.state === "working") fail();
      if (row.enabled || row.session_key || row.active_session_key || row.resume || row.wait || row.next_at) fail();
      if (table === "bot_profiles" && Object.keys(row.secret_json as Row).length) fail();
      if (table === "bot_runs" && !["done", "interrupted"].includes(String(row.state))) fail();
      if (table === "chat_turns" && !["done", "stopped"].includes(String(row.state))) fail();
      if (table === "chat_room_calls" && !["done", "cancelled"].includes(String(row.state))) fail();
      if (table === "blueprint_deliveries" && !["finished", "cancelled"].includes(String(row.state))) fail();
      if (table === "note_images") verifyImage(row);
    }
  }
  checkReferences(item.rows);
  return item;
}
