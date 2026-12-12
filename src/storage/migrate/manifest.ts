import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, openSync, closeSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { stableJson, TRANSFER_BATCH_BYTES, TRANSFER_BATCH_ROWS, TRANSFER_ENTITIES, transferEntity, transferKey, transferText, type StorageDomain, type TransferBatch, type TransferEntity, type TransferExceptions, type TransferManifest, type TransferRevisions, type TransferRow } from "@relay/core";
import type { HeldRow, Snapshot } from "./job";
import type { Mapped } from "./map";

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** 화면과 보고서에 하나하나 적는 보류 행의 수. */
const HELD_SHOWN = 500;

/** 원본 하나가 해 주는 일. SQLite 사본이든 다른 PostgreSQL이든 같은 줄로 돌려준다. */
export interface RowSource {
  rows(entity: TransferEntity, held: (id: string, reason: string) => void): Iterable<Mapped> | AsyncIterable<Mapped>;
  /** 화면이 쥔 캐시의 번호. 옮겨 간 쪽은 이보다 큰 번호로 시작한다. */
  revisions(): TransferRevisions | Promise<TransferRevisions>;
}

/** 끝나지 않은 실행이 있으면 옮기지 않는다. 같은 일이 두 저장소에서 이어지는 것을 막는다. */
const LIVE_TURN = new Set(["preparing", "queued", "starting", "accepted", "uncertain"]);

/**
 * 원본을 모두 훑어 옮길 줄을 파일(`rows/<표>.jsonl`)에 적고, 표마다의 건수와 해시를 낸다.
 * 부모를 옮기지 못하는 줄은 자식까지 함께 빼고(held), 무엇을 왜 뺐는지 남긴다.
 */
export async function buildSnapshot(folder: string, sources: Record<StorageDomain, RowSource | null>, sqliteVersion: number | null, log?: (line: string) => void): Promise<Snapshot> {
  const directory = path.join(folder, "rows");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const entities: TransferManifest["entities"] = {}, held: HeldRow[] = [], known = new Map<string, Set<string>>(), counts = { runs: 0, turns: 0, threads: 0, held: 0 };
  const notes = new Map<string, { folder: boolean; parent: unknown; blob: unknown }>(), blobs = new Set<string>(), blueprints = new Set<string>();
  const refs: { design: unknown; blueprint: unknown }[] = [], sizes = new Map<string, { n: number; last: number; message_count: number; next_seq: number }>();
  const revisions: TransferRevisions = {};
  let bytes = 0;
  const drop = (entity: string, id: string, reason: string) => { counts.held += 1; if (held.length < HELD_SHOWN) held.push({ entity, id, reason }); };
  const needed = new Set(TRANSFER_ENTITIES.flatMap((item) => item.parents?.map((parent) => parent.entity) ?? []));

  for (const entity of TRANSFER_ENTITIES) {
    const source = sources[entity.domain];
    if (!source) continue;
    // 부모 세션이 빠졌으면 연결만 비운다. 부모가 뒤에 올 수 있어 먼저 한 번 훑는다.
    const sent = new Set<string>();
    if (entity.name === "sessions") for await (const item of source.rows(entity, () => undefined)) sent.add(String(item.data.id));
    const file = openSync(path.join(directory, `${entity.name}.jsonl`), "w", 0o600), hashes: string[] = [], keys = needed.has(entity.name) ? new Set<string>() : null;
    try {
      for await (const item of source.rows(entity, (id, reason) => drop(entity.name, id, reason))) {
        const id = item.key ?? transferKey(entity, item.data), data = item.data;
        const orphan = entity.parents?.some((parent) => parent.columns.every((column) => data[column] !== null) && !known.get(parent.entity)?.has(JSON.stringify(parent.columns.map((column) => data[column]))));
        if (orphan) { drop(entity.name, id, "parent"); continue; }
        if (entity.name === "note_images" && (data.size !== item.bytes!.byteLength || data.id !== createHash("sha256").update(item.bytes!).digest("hex"))) { drop(entity.name, id, "content"); continue; }
        if (entity.name === "sessions" && data.parent_session_id !== null && !sent.has(String(data.parent_session_id))) data.parent_session_id = null;
        const row: TransferRow = { id, hash: "", data, ...(entity.bytes ? { bytes: Buffer.from(item.bytes!).toString("base64") } : {}) };
        row.hash = sha(transferText(row));
        const line = `${JSON.stringify(row)}\n`;
        writeSync(file, line); bytes += line.length; hashes.push(row.hash); keys?.add(id);
        switch (entity.name) {
          case "notes": notes.set(String(data.id), { folder: data.kind === "folder", parent: data.parent_id, blob: (data.file as { blob?: unknown } | null)?.blob ?? null }); break;
          case "note_images": blobs.add(String(data.id)); break;
          case "blueprints": blueprints.add(String(data.id)); break;
          case "tasks": refs.push({ design: data.design, blueprint: data.blueprint }); break;
          case "bot_runs": if (data.state === "queued" || data.state === "running") counts.runs += 1; break;
          case "chat_turns": if (LIVE_TURN.has(String(data.state))) counts.turns += 1; break;
          case "chat_threads": if (data.state === "working") counts.threads += 1; sizes.set(String(data.id), { n: 0, last: 0, message_count: Number(data.message_count), next_seq: Number(data.next_seq) }); break;
          case "chat_messages": { const size = sizes.get(String(data.thread_id))!; size.n += 1; size.last = Math.max(size.last, Number(data.seq)); break; }
        }
      }
    } finally { closeSync(file); }
    if (keys) known.set(entity.name, keys);
    entities[entity.name] = { count: hashes.length, digest: sha(hashes.sort().join("\n")) };
    if (hashes.length) log?.(`${entity.name}: ${hashes.length}건`);
  }
  for (const domain of ["general", "chat"] as const) {
    const source = sources[domain];
    if (!source) continue;
    const { chat, ...general } = await source.revisions();
    Object.assign(revisions, domain === "chat" ? (chat === undefined ? {} : { chat }) : general);
  }

  const exceptions: TransferExceptions = {
    folders: [...notes.values()].filter((note) => note.parent !== null && !notes.get(String(note.parent))?.folder).length,
    files: [...notes.values()].filter((note) => note.blob !== null && !blobs.has(String(note.blob))).length,
    tasks: refs.filter((task) => (task.design !== null && !notes.has(String(task.design))) || (task.blueprint !== null && !blueprints.has(String(task.blueprint)))).length,
  };
  const blockers = [
    ...(counts.runs || counts.turns || counts.threads ? [`끝나지 않은 대화·실행이 있습니다(실행 ${counts.runs}, 차례 ${counts.turns}, 대화 ${counts.threads}). 끝나거나 멈춘 뒤 다시 하세요. 결과를 알 수 없는 차례는 채팅에서 다시 확인하거나 실패로 정하세요.`] : []),
    ...([...sizes.values()].some((size) => size.n !== size.message_count || size.next_seq <= size.last) ? ["말 수가 맞지 않는 대화가 있습니다."] : []),
  ];
  const manifest: TransferManifest = { entities, revisions, exceptions };
  return { digest: sha(stableJson(manifest)), at: new Date().toISOString(), manifest, held, blockers, bytes, sqliteVersion };
}

/** 적어 둔 줄을 보내는 묶음으로 나눈다. 같은 파일이면 늘 같은 묶음이 나와, 끊겨도 받은 자리부터 이어 보낼 수 있다. */
export async function* batches(folder: string, entity: string): AsyncGenerator<TransferBatch> {
  transferEntity(entity);
  const lines = createInterface({ input: createReadStream(path.join(folder, "rows", `${entity}.jsonl`), { encoding: "utf8" }), crlfDelay: Infinity });
  let rows: TransferRow[] = [], size = 0;
  const pack = (): TransferBatch => ({ entity, from: rows[0]!.id, to: rows.at(-1)!.id, hash: sha(rows.map((row) => row.hash).join("\n")), rows });
  for await (const line of lines) {
    if (!line) continue;
    if (rows.length && (rows.length >= TRANSFER_BATCH_ROWS || size + line.length > TRANSFER_BATCH_BYTES)) { yield pack(); rows = []; size = 0; }
    rows.push(JSON.parse(line) as TransferRow); size += line.length;
  }
  if (rows.length) yield pack();
}

/** 표마다 적어 둔 첫 줄. 옮긴 뒤에 화면의 API로 열어 볼 표본이다. */
export async function firstRows(folder: string, entities: readonly string[]): Promise<[entity: string, row: TransferRow][]> {
  const found: [string, TransferRow][] = [];
  for (const entity of entities) {
    const input = createReadStream(path.join(folder, "rows", `${entity}.jsonl`), { encoding: "utf8" }), lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) { if (line) found.push([entity, JSON.parse(line) as TransferRow]); break; }
    lines.close(); input.destroy();
  }
  return found;
}
