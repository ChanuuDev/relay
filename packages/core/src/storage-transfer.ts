import { invalid } from "./errors.js";
import type { StorageDomain } from "./storage.js";

/*
 * 저장소를 통째로 옮길 때 PC와 데이터 API가 함께 쓰는 계약.
 * 원본이 SQLite든 PostgreSQL이든 **옮겨 갈 PostgreSQL 표의 열 그대로**인 행(TransferRow)으로 바꿔 보낸다. 서버는 묶음으로 받아 임시 표에 쌓아 두고,
 * 모두 맞는지 확인한 뒤 한 트랜잭션에서 한꺼번에 넣는다. 그 전에는 화면에 아무것도 보이지 않는다.
 */

/** 원본을 행으로 바꾸는 규칙의 버전. 규칙이 바뀌면 앞서 보낸 묶음을 이어 쓰지 않는다. */
export const TRANSFER_VERSION = 1;
export const TRANSFER_BATCH_ROWS = 500;
export const TRANSFER_BATCH_BYTES = 4 * 1024 * 1024;

export type TransferEntity = {
  /** PostgreSQL 표 이름. */
  name: string;
  domain: StorageDomain;
  /** 원본 행 하나를 가리키는 열. user_id는 서버가 붙인다. */
  key: readonly string[];
  /** 바이너리 열. JSON에 넣지 않고 따로(base64) 보낸다. */
  bytes?: string;
  /** 이 행이 가리키는 부모(열의 순서는 부모의 key와 같다). 부모를 옮기지 않으면 이 행도 옮기지 않는다. 열이 비어 있으면 부모가 없는 행이다. */
  parents?: readonly { entity: string; columns: readonly string[] }[];
  /** 옮겨 간 곳이 스스로 매기는 열. 보내지 않으며 견주지 않는다. */
  generated?: readonly string[];
  /** 다시 만들 수 있는 것(색인, PC가 켜질 때마다 새로 알리는 봇의 표시용 사본). 옮겨 갈 곳에 이미 다른 것이 있으면 그쪽을 쓴다. */
  derived?: boolean;
  /** 사람이 남긴 기록인지. 되돌리기 전에 새로 쓴 것이 있는지 볼 때 견준다(색인이나 봇 상태처럼 저절로 바뀌는 것은 아니다). */
  content?: boolean;
};

/** 넣는 순서다. 앞의 것이 뒤의 것의 부모다. */
export const TRANSFER_ENTITIES: readonly TransferEntity[] = [
  { name: "sessions", domain: "general", key: ["id"], content: true },
  { name: "session_updates", domain: "general", key: ["id"], parents: [{ entity: "sessions", columns: ["session_id"] }], content: true },
  { name: "activity_log", domain: "general", key: ["id"], generated: ["id"] },
  { name: "notes", domain: "general", key: ["id"], content: true },
  { name: "note_images", domain: "general", key: ["id"], bytes: "data" },
  { name: "note_meta", domain: "general", key: ["note_id"], parents: [{ entity: "notes", columns: ["note_id"] }], content: true },
  { name: "note_cards", domain: "general", key: ["note_id"], parents: [{ entity: "notes", columns: ["note_id"] }], content: true },
  { name: "embedding_models", domain: "general", key: ["model_key"], derived: true },
  { name: "note_index", domain: "general", key: ["note_id", "model_key"], derived: true, parents: [{ entity: "notes", columns: ["note_id"] }, { entity: "embedding_models", columns: ["model_key"] }] },
  { name: "note_chunks", domain: "general", key: ["note_id", "model_key", "chunk_index"], bytes: "embedding", derived: true, parents: [{ entity: "note_index", columns: ["note_id", "model_key"] }] },
  { name: "note_semantic_links", domain: "general", key: ["model_key", "source_note_id", "target_note_id"], derived: true, parents: [{ entity: "notes", columns: ["source_note_id"] }, { entity: "notes", columns: ["target_note_id"] }, { entity: "embedding_models", columns: ["model_key"] }] },
  { name: "note_link_dismissals", domain: "general", key: ["a_note_id", "b_note_id"], parents: [{ entity: "notes", columns: ["a_note_id"] }, { entity: "notes", columns: ["b_note_id"] }] },
  { name: "calculations", domain: "general", key: ["id"], content: true },
  { name: "tasks", domain: "general", key: ["id"], content: true },
  { name: "calendar_events", domain: "general", key: ["id"], content: true },
  { name: "blueprints", domain: "general", key: ["id"], content: true },
  { name: "blueprint_deliveries", domain: "general", key: ["id"], content: true },
  { name: "bot_profiles", domain: "general", key: ["id"] },
  { name: "inbox_messages", domain: "general", key: ["id"], content: true },
  { name: "native_bots", domain: "chat", key: ["id"], derived: true },
  { name: "chat_spaces", domain: "chat", key: ["id"], content: true },
  { name: "chat_space_bots", domain: "chat", key: ["space_id", "bot_id"], parents: [{ entity: "chat_spaces", columns: ["space_id"] }], content: true },
  { name: "chat_rooms", domain: "chat", key: ["id"], content: true },
  { name: "chat_room_bots", domain: "chat", key: ["room_id", "bot_id"], parents: [{ entity: "chat_rooms", columns: ["room_id"] }], content: true },
  { name: "chat_room_agendas", domain: "chat", key: ["room_id", "id"], parents: [{ entity: "chat_rooms", columns: ["room_id"] }], content: true },
  { name: "chat_room_rules", domain: "chat", key: ["room_id", "id"], parents: [{ entity: "chat_rooms", columns: ["room_id"] }], content: true },
  { name: "chat_room_messages", domain: "chat", key: ["room_id", "id"], parents: [{ entity: "chat_rooms", columns: ["room_id"] }], content: true },
  { name: "chat_room_calls", domain: "chat", key: ["room_id", "id"], parents: [{ entity: "chat_rooms", columns: ["room_id"] }] },
  { name: "chat_threads", domain: "chat", key: ["id"], content: true },
  { name: "chat_turns", domain: "chat", key: ["thread_id", "id"], parents: [{ entity: "chat_threads", columns: ["thread_id"] }], content: true },
  { name: "chat_messages", domain: "chat", key: ["thread_id", "id"], parents: [{ entity: "chat_threads", columns: ["thread_id"] }, { entity: "chat_turns", columns: ["thread_id", "turn_id"] }], content: true },
  { name: "bot_runs", domain: "chat", key: ["id"], generated: ["queue_seq"] },
  { name: "chat_agent_sessions", domain: "chat", key: ["thread_id", "id"], parents: [{ entity: "chat_threads", columns: ["thread_id"] }] },
  { name: "chat_handoffs", domain: "chat", key: ["thread_id", "turn_id"], parents: [{ entity: "chat_turns", columns: ["thread_id", "turn_id"] }] },
  { name: "bot_schedules", domain: "chat", key: ["id"], parents: [{ entity: "native_bots", columns: ["bot_id"] }] },
];
export const transferEntity = (name: string): TransferEntity => TRANSFER_ENTITIES.find((item) => item.name === name) ?? invalid(`entity: 옮기지 않는 자료입니다: ${name}`);

/** 사용자마다 하나씩 있는 저장 번호. 합칠 때는 큰 쪽에서 하나 올린다. */
export const TRANSFER_REVISIONS = ["notes", "planner", "blueprints", "docs", "index", "chat"] as const;
export type TransferRevisions = Partial<Record<(typeof TRANSFER_REVISIONS)[number], number>>;

/** data에는 표의 열만 있다. `_order`는 같은 시각에 생긴 행의 순서를 지키는 값이다(열이 아니다). */
export type TransferRow = { id: string; hash: string; data: Record<string, unknown>; bytes?: string };
/** digest는 행 해시를 정렬해 줄바꿈으로 이은 글의 SHA-256이다(행의 순서와 무관하다). */
export type TransferTotals = { count: number; digest: string };
/** 옮기기 전부터 원본에 있던 어긋남(지운 설계 메모를 가리키는 Task 등). 옮긴 뒤에 이보다 늘면 잘못 옮긴 것이다. */
export type TransferExceptions = { folders: number; files: number; tasks: number };
export type TransferManifest = { entities: Record<string, TransferTotals>; revisions: TransferRevisions; exceptions: TransferExceptions };
export type TransferJobInput = { id: string; sourceKind: "sqlite" | "postgres"; sourceSnapshot: string; domains: StorageDomain[]; mappingVersion: number; manifest: TransferManifest };
export type TransferBatch = { entity: string; from: string; to: string; hash: string; rows: TransferRow[] };
export type TransferStage = "copying" | "verified" | "promoted" | "discarded";
export type TransferJob = { schemaVersion: 1; id: string; stage: TransferStage; sourceSnapshot: string; batches: { entity: string; from: string; to: string; hash: string; rows: number }[]; report: TransferReport | null };
/** 보낸 행 = 새로 넣음 + 이미 같은 것이 있음 + 내용을 바꿈 + 옮겨 갈 곳의 색인을 그대로 씀 + 빠짐. mismatched는 넣은 뒤 다시 읽어 다른 행이다. */
export type TransferCounts = { entity: string; staged: number; inserted: number; matched: number; replaced: number; kept: number; skipped: number; mismatched: number };
/** different: 같은 ID의 다른 내용이 이미 있다. taken: 쓸 수 없는 ID다. parent: 부모를 옮기지 않는다. unique: 이름·순번이 이미 있는 것과 겹친다. */
export type TransferSkip = { entity: string; id: string; reason: "different" | "taken" | "parent" | "unique" };
/** replace: 같은 ID의 다른 내용을 원본의 것으로 바꾼다(앞 내용은 작업에 남긴다). acceptSkips: 옮기지 못하는 행을 알고도 넘어간다. 둘 다 사람이 고른다. */
export type TransferOptions = { replace: boolean; acceptSkips: boolean };
export type TransferReport = { options: TransferOptions;  ok: boolean; entities: TransferCounts[]; skips: TransferSkip[]; skipped: number; mapped: number; problems: string[]; at: string };
export type TransferExport = { schemaVersion: 1; entity: string; rows: TransferRow[]; next: string | null };
export type TransferFingerprint = { schemaVersion: 1; entities: Record<string, TransferTotals>; revisions: TransferRevisions };

/** 객체의 키 순서에 기대지 않는 JSON. 해시는 이 글의 UTF-8 바이트로 낸다. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item === undefined ? null : item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
export const transferKey = (entity: TransferEntity, data: Record<string, unknown>): string => JSON.stringify(entity.key.map((column) => data[column]));
/** 행 하나의 해시 재료. 바이너리는 base64 글 그대로 넣는다. */
export const transferText = (row: Pick<TransferRow, "id" | "data" | "bytes">): string => `${row.id}\n${stableJson(row.data)}\n${row.bytes ?? ""}`;

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,99}$/;
const HASH = /^[a-f0-9]{64}$/;
const record = (value: unknown, where: string): Record<string, unknown> => { if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${where}: 객체여야 합니다.`); return value as Record<string, unknown>; };
const hash = (value: unknown, where: string): string => { if (typeof value !== "string" || !HASH.test(value)) invalid(`${where}: SHA-256이어야 합니다.`); return value as string; };
const count = (value: unknown, where: string): number => { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid(`${where}: 0 이상의 정수여야 합니다.`); return value as number; };
const short = (value: unknown, where: string): string => { if (typeof value !== "string" || !value || value.length > 1_000) invalid(`${where}: 글이어야 합니다.`); return value as string; };
export const parseTransferId = (value: unknown): string => { if (typeof value !== "string" || !ID.test(value)) invalid("작업 ID가 올바르지 않습니다."); return value as string; };

export function parseTransferJob(value: unknown): TransferJobInput {
  const body = record(value, "요청"), manifest = record(body.manifest, "manifest"), entities = record(manifest.entities, "manifest.entities"), revisions = record(manifest.revisions ?? {}, "manifest.revisions"), exceptions = record(manifest.exceptions ?? {}, "manifest.exceptions");
  if (body.sourceKind !== "sqlite" && body.sourceKind !== "postgres") invalid("sourceKind: sqlite·postgres 가운데 하나여야 합니다.");
  if (!Array.isArray(body.domains) || !body.domains.length || body.domains.some((item) => item !== "general" && item !== "chat")) invalid("domains: general·chat의 배열이어야 합니다.");
  if (body.mappingVersion !== TRANSFER_VERSION) invalid("옮기기 규칙의 버전이 다릅니다. 양쪽의 Relay를 같은 버전으로 맞추세요.");
  const domains = [...new Set(body.domains as StorageDomain[])];
  return {
    id: parseTransferId(body.id), sourceKind: body.sourceKind as "sqlite", sourceSnapshot: hash(body.sourceSnapshot, "sourceSnapshot"), domains, mappingVersion: TRANSFER_VERSION,
    manifest: {
      entities: Object.fromEntries(Object.entries(entities).map(([name, raw]) => {
        const entity = transferEntity(name), item = record(raw, name);
        if (!domains.includes(entity.domain)) invalid(`${name}: 옮기려는 범위가 아닙니다.`);
        return [name, { count: count(item.count, `${name}.count`), digest: hash(item.digest, `${name}.digest`) }];
      })),
      revisions: Object.fromEntries(TRANSFER_REVISIONS.filter((key) => revisions[key] !== undefined).map((key) => [key, count(revisions[key], `revisions.${key}`)])),
      exceptions: { folders: count(exceptions.folders ?? 0, "exceptions.folders"), files: count(exceptions.files ?? 0, "exceptions.files"), tasks: count(exceptions.tasks ?? 0, "exceptions.tasks") },
    },
  };
}

export const parseTransferOptions = (value: unknown): TransferOptions => { const body = record(value ?? {}, "요청"); return { replace: body.replace === true, acceptSkips: body.acceptSkips === true }; };

export function parseTransferBatch(value: unknown): TransferBatch {
  const body = record(value, "요청"), entity = transferEntity(short(body.entity, "entity"));
  if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > TRANSFER_BATCH_ROWS) invalid(`rows: 1~${TRANSFER_BATCH_ROWS}행이어야 합니다.`);
  return {
    entity: entity.name, from: short(body.from, "from"), to: short(body.to, "to"), hash: hash(body.hash, "hash"),
    rows: (body.rows as unknown[]).map((raw, index) => {
      const row = record(raw, `rows[${index}]`), data = record(row.data, `rows[${index}].data`);
      if ("user_id" in data) invalid(`rows[${index}]: 소유자는 서버가 정합니다.`);
      if (Boolean(entity.bytes) !== (typeof row.bytes === "string")) invalid(`rows[${index}].bytes: ${entity.bytes ? "내용이 필요합니다." : "쓰지 않는 자료입니다."}`);
      return { id: short(row.id, `rows[${index}].id`), hash: hash(row.hash, `rows[${index}].hash`), data, ...(entity.bytes ? { bytes: row.bytes as string } : {}) };
    }),
  };
}
