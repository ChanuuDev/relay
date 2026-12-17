import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  RelayError, TRANSFER_BATCH_BYTES, TRANSFER_BATCH_ROWS, TRANSFER_ENTITIES, TRANSFER_VERSION, invalid, parseTransferBatch, parseTransferId, parseTransferJob, parseTransferOptions, stableJson, transferEntity, transferKey, transferText,
  type StorageDomain, type TransferCounts, type TransferEntity, type TransferExport, type TransferFingerprint, type TransferJob, type TransferJobInput, type TransferOptions, type TransferReport, type TransferRow, type TransferSkip, type TransferStage, type TransferTotals,
} from "@relay/core";
import { CONFIG } from "../app.tokens.js";
import type { ServerConfig } from "../config.js";
import { DB, lockUser, schema, type Db } from "../db/database.js";

const { migrationBatches, migrationIdMap, migrationJobs, migrationRejections, migrationRows } = schema;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** 보고서에 하나하나 적는 빠진 행의 수. 나머지는 수만 적는다. */
const SKIPS_SHOWN = 200;
/** 끝내지 않은 작업이 쥔 임시 행을 치우는 때. */
const STALE_DAYS = 30;
const name = (value: string): SQL => sql`${sql.identifier(value)}`;
const list = (parts: SQL[], by = sql`, `) => sql.join(parts, by);

/** 되돌리며 시험할 때 트랜잭션을 빠져나오는 표시. */
class Rollback extends Error { constructor(readonly report: TransferReport) { super("rollback"); } }
/** 저장소가 거절한 까닭. 본문이 섞일 수 있는 PostgreSQL의 설명(detail)은 옮기지 않는다. */
const refusal = (error: unknown): string | null => {
  const cause = ((error as { cause?: unknown })?.cause ?? error) as { code?: string; constraint?: string; column?: string };
  return typeof cause?.code === "string" && /^(22|23)/.test(cause.code) ? [cause.code, cause.constraint ?? cause.column].filter(Boolean).join(" ") : null;
};
/** 같은 행인지 보는 열. 세션 이력은 ID가 아니라 세션 안의 순번이 정체다(같은 세션이 두 저장소에서 다른 ID로 자랐을 수 있다). */
const matchColumns = (entity: TransferEntity): readonly string[] => entity.name === "session_updates" ? ["session_id", "sequence"] : entity.key;
/** 견주지 않는 열. 기기 번호는 저장소마다 다르다. */
const ignored = (entity: TransferEntity): string[] => [...(entity.generated ?? []), ...(entity.bytes ? [entity.bytes] : []), ...(entity.name === "sessions" ? ["device_id"] : []), ...(entity.name === "session_updates" ? ["id"] : [])];

/**
 * 저장소를 통째로 옮긴다. 받은 행은 임시 표(`migration_rows`)에만 쌓이고, 모두 맞는지 확인한 뒤 한 트랜잭션에서 한꺼번에 들어간다.
 * 확인(verify)은 그 트랜잭션을 실제로 돌려 본 다음 되돌리는 것이라, 확인한 것과 넣는 것이 다를 수 없다.
 */
@Injectable()
export class StorageImportService {
  private readonly columns = new Map<string, string[]>();
  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly config: ServerConfig) {}

  // ── 받기 ─────────────────────────────────────────────

  async open(userId: string, deviceId: string | null, body: unknown): Promise<TransferJob> {
    const input = parseTransferJob(body);
    await this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const [existing] = await tx.select().from(migrationJobs).where(this.at(userId, input.id)).limit(1);
      if (existing) {
        if (existing.stage === "discarded") throw new RelayError("TRANSFER_CLOSED", "그만둔 작업입니다. 새로 시작하세요.", 4, 409);
        if (existing.sourceSnapshot !== input.sourceSnapshot || stableJson((existing.manifest as { job?: unknown }).job) !== stableJson(input)) throw new RelayError("TRANSFER_CONFLICT", "같은 작업 ID로 다른 자료를 옮기고 있습니다. 새로 시작하세요.", 4, 409);
        return;
      }
      await tx.insert(migrationJobs).values({ userId, id: input.id, deviceId, sourceKind: input.sourceKind, sourceSnapshot: input.sourceSnapshot, scope: input.domains.join(","), mappingVersion: input.mappingVersion, stage: "copying", manifest: { job: input } });
    });
    return this.get(userId, input.id);
  }

  async get(userId: string, id: unknown): Promise<TransferJob> {
    const job = await this.job(this.db, userId, parseTransferId(id));
    const batches = await this.db.select().from(migrationBatches).where(and(eq(migrationBatches.userId, userId), eq(migrationBatches.jobId, job.id)));
    return { schemaVersion: 1, id: job.id, stage: job.stage as TransferStage, sourceSnapshot: job.sourceSnapshot, batches: batches.map((row) => ({ entity: row.entity, from: row.keyFrom, to: row.keyTo, hash: row.inputHash, rows: row.rowCount })), report: (job.summary as { report?: TransferReport }).report ?? null };
  }

  /** 묶음 하나를 받는다. 같은 묶음을 다시 보내면 앞서 받은 것으로 답하고, 같은 자리에 다른 내용이 오면 거절한다. */
  async batch(userId: string, rawId: unknown, body: unknown): Promise<{ received: boolean }> {
    const id = parseTransferId(rawId), batch = parseTransferBatch(body), entity = transferEntity(batch.entity);
    const expected = (await this.columnsOf(this.db, entity.name)).filter((column) => column !== "user_id" && column !== entity.bytes && !(entity.generated ?? []).includes(column)).sort();
    for (const row of batch.rows) {
      if (row.hash !== sha(transferText(row))) invalid("받은 내용이 해시와 다릅니다. 다시 보내세요.");
      if (entity.name !== "activity_log" && row.id !== transferKey(entity, row.data)) invalid("행의 ID가 내용과 다릅니다.");
      const keys = Object.keys(row.data).filter((key) => key !== "_order").sort();
      if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) throw new RelayError("TRANSFER_SCHEMA", `${entity.name}의 열이 서로 다릅니다. 양쪽의 Relay를 같은 버전으로 맞추세요.`, 4, 409);
    }
    if (batch.hash !== sha(batch.rows.map((row) => row.hash).join("\n"))) invalid("받은 묶음이 해시와 다릅니다. 다시 보내세요.");
    return this.db.transaction(async (tx) => {
      const job = await this.job(tx, userId, id, true);
      const mark = { userId, jobId: id, entity: entity.name, keyFrom: batch.from, mappingVersion: TRANSFER_VERSION };
      const inserted = await tx.insert(migrationBatches).values({ ...mark, keyTo: batch.to, inputHash: batch.hash, rowCount: batch.rows.length }).onConflictDoNothing().returning({ entity: migrationBatches.entity });
      if (!inserted.length) {
        const [existing] = await tx.select().from(migrationBatches).where(and(eq(migrationBatches.userId, userId), eq(migrationBatches.jobId, id), eq(migrationBatches.entity, entity.name), eq(migrationBatches.keyFrom, batch.from), eq(migrationBatches.mappingVersion, TRANSFER_VERSION))).limit(1);
        if (existing?.inputHash !== batch.hash) throw new RelayError("TRANSFER_CONFLICT", `${entity.name}: 같은 자리에 다른 내용이 왔습니다. 새로 시작하세요.`, 4, 409);
        return { received: false };
      }
      if (job.stage !== "copying") throw new RelayError("TRANSFER_CLOSED", "이미 확인한 작업에는 더 넣을 수 없습니다.", 4, 409);
      await tx.insert(migrationRows).values(batch.rows.map((row) => ({ userId, jobId: id, entity: entity.name, sourceId: row.id, rowHash: row.hash, data: row.data, bytes: row.bytes === undefined ? null : new Uint8Array(Buffer.from(row.bytes, "base64")) })));
      await tx.update(migrationJobs).set({ updatedAt: new Date() }).where(this.at(userId, id));
      return { received: true };
    });
  }

  async discard(userId: string, rawId: unknown): Promise<TransferJob> {
    const id = parseTransferId(rawId);
    await this.db.transaction(async (tx) => {
      const job = await this.job(tx, userId, id, true);
      if (job.stage === "promoted") throw new RelayError("TRANSFER_CLOSED", "이미 반영한 작업입니다.", 4, 409);
      await this.clear(tx, userId, id);
      await tx.update(migrationJobs).set({ stage: "discarded", updatedAt: new Date() }).where(this.at(userId, id));
    });
    return this.get(userId, id);
  }

  /** 끝내지 않고 오래 둔 작업의 임시 행을 치운다. */
  async purge(): Promise<number> {
    const stale = await this.db.select({ userId: migrationJobs.userId, id: migrationJobs.id }).from(migrationJobs).where(sql`${migrationJobs.stage} IN ('copying', 'verified') AND ${migrationJobs.updatedAt} < now() - make_interval(days => ${STALE_DAYS})`);
    for (const job of stale) await this.discard(job.userId, job.id).catch(() => undefined);
    return stale.length;
  }

  // ── 확인과 반영 ─────────────────────────────────────

  /** 실제로 넣어 보고 되돌린다. 문제가 없으면 반영할 수 있는 상태가 된다. */
  async verify(userId: string, rawId: unknown, body: unknown): Promise<TransferJob> {
    const id = parseTransferId(rawId), options = parseTransferOptions(body);
    const report = await this.db.transaction(async (tx) => {
      const job = await this.job(tx, userId, id, true);
      if (job.stage !== "copying" && job.stage !== "verified") throw new RelayError("TRANSFER_CLOSED", "이미 끝난 작업입니다.", 4, 409);
      throw new Rollback(await this.apply(tx, userId, (job.manifest as { job: TransferJobInput }).job, options));
    }).catch((error: unknown) => { if (error instanceof Rollback) return error.report; throw error; });
    await this.db.update(migrationJobs).set({ stage: report.ok ? "verified" : "copying", summary: { report }, updatedAt: new Date() }).where(this.at(userId, id));
    return this.get(userId, id);
  }

  /** 확인한 그대로 넣는다. 응답을 받지 못해 다시 불러도 한 번만 들어간다. */
  async promote(userId: string, rawId: unknown): Promise<TransferJob> {
    const id = parseTransferId(rawId);
    await this.db.transaction(async (tx) => {
      const job = await this.job(tx, userId, id, true);
      if (job.stage === "promoted") return;
      const verified = (job.summary as { report?: TransferReport }).report;
      if (job.stage !== "verified" || !verified?.ok) throw new RelayError("TRANSFER_UNVERIFIED", "확인(verify)을 통과한 작업만 반영할 수 있습니다.", 4, 409);
      const report = await this.apply(tx, userId, (job.manifest as { job: TransferJobInput }).job, verified.options);
      // 확인한 뒤에 저장소가 바뀌었다. 넣은 것을 모두 되돌린다.
      if (!report.ok) throw new RelayError("TRANSFER_CHANGED", "확인한 뒤에 저장소가 바뀌었습니다. 다시 확인하세요.", 4, 409, { problems: report.problems });
      await this.clear(tx, userId, id, true);
      await tx.update(migrationJobs).set({ stage: "promoted", summary: { report }, approvedAt: new Date(), updatedAt: new Date() }).where(this.at(userId, id));
    });
    return this.get(userId, id);
  }

  /** 트랜잭션 안에서 임시 행을 실제 표에 넣고 다시 읽어 견준다. verify와 promote가 함께 쓴다. */
  private async apply(tx: Db, userId: string, job: TransferJobInput, options: TransferOptions): Promise<TransferReport> {
    await lockUser(tx, userId);
    await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
    const here = { userId, jobId: job.id }, problems: string[] = [], entities: TransferCounts[] = [];
    const before = await this.exceptions(tx, userId);
    const mark = Number((await tx.execute(sql`SELECT coalesce(max(id), 0) AS id FROM activity_log WHERE user_id = ${userId}`) as unknown as { rows: { id: string | number }[] }).rows[0]!.id);
    let mapped = 0;
    await tx.execute(sql`DELETE FROM migration_rejections WHERE user_id = ${userId} AND job_id = ${job.id}`);
    for (const entity of TRANSFER_ENTITIES) {
      const expected = job.manifest.entities[entity.name], staged = await this.totals(tx, here, entity.name);
      if (staged.count !== (expected?.count ?? 0) || (staged.count && staged.digest !== expected?.digest)) { problems.push(`${entity.name}: 받은 내용이 원본과 다릅니다(원본 ${expected?.count ?? 0}건, 받은 것 ${staged.count}건).`); continue; }
      if (!staged.count || problems.length) continue;
      try {
        await tx.transaction(async (inner) => {
          if (entity.name === "sessions") mapped += await this.mapSessions(inner, here);
          if (entity.name === "embedding_models") await this.oneActiveModel(inner, here);
          let orphans = 0;
          const counts = entity.name === "activity_log" ? await this.activity(inner, here, staged.count) : await this.place(inner, here, entity, staged.count, options, entity.name === "sessions" ? async () => { orphans = await this.linkParents(inner, here); } : undefined);
          if (orphans) { problems.push("부모 세션을 잃은 세션이 있습니다."); counts.mismatched = 0; }
          // 이력을 넣을 때 트리거가 남긴 활동은 지운다. 활동은 원본의 것을 그대로 옮긴다.
          if (entity.name === "session_updates") await inner.execute(sql`DELETE FROM activity_log WHERE user_id = ${userId} AND id > ${mark}`);
          entities.push(counts);
        });
      } catch (error) {
        const reason = refusal(error);
        if (!reason) throw error;
        problems.push(`${entity.name}: 저장소가 받지 않았습니다(${reason}).`);
      }
    }
    if (!problems.length) {
      await this.detach(tx, here);
      await this.revisions(tx, userId, job);
      const after = await this.exceptions(tx, userId);
      if (after.parents > before.parents) problems.push("부모 세션을 잃은 세션이 있습니다.");
      if (after.blobs > before.blobs) problems.push("그림·파일의 내용이 ID와 다릅니다.");
      if (after.threads > before.threads) problems.push("대화의 말 수가 실제와 다릅니다.");
      if (after.folders > before.folders + job.manifest.exceptions.folders) problems.push("폴더를 잃은 메모가 있습니다.");
      const lost = entities.some((item) => item.skipped > 0);
      if (!lost && after.files > before.files + job.manifest.exceptions.files) problems.push("내용을 잃은 파일 메모가 있습니다.");
      if (!lost && after.tasks > before.tasks + job.manifest.exceptions.tasks) problems.push("가리키던 메모·블루프린트를 잃은 Task가 있습니다.");
    }
    const broken = entities.filter((item) => item.mismatched || item.staged !== item.inserted + item.matched + item.replaced + item.kept + item.skipped);
    for (const item of broken) problems.push(`${item.entity}: 넣은 뒤 다시 읽은 내용이 다릅니다(${item.mismatched}건).`);
    const skipped = entities.reduce((sum, item) => sum + item.skipped, 0);
    const shown = await tx.select({ entity: migrationRejections.entity, id: migrationRejections.sourceId, reason: migrationRejections.reason }).from(migrationRejections).where(and(eq(migrationRejections.userId, userId), eq(migrationRejections.jobId, job.id))).orderBy(migrationRejections.entity, migrationRejections.sourceId).limit(SKIPS_SHOWN);
    return { options, ok: !problems.length && (!skipped || options.acceptSkips), entities, skips: shown as TransferSkip[], skipped, mapped, problems, at: new Date().toISOString() };
  }

  /** 같은 CLI 세션이 이미 다른 ID로 있으면 그 ID로 바꾼다. 부모·이력·활동이 가리키는 값도 함께 바꾼다. */
  private async mapSessions(tx: Db, here: { userId: string; jobId: string }): Promise<number> {
    const rows = (entity: string) => sql`s.user_id = ${here.userId} AND s.job_id = ${here.jobId} AND s.entity = ${entity}`;
    const found = await tx.execute(sql`INSERT INTO migration_id_map (user_id, job_id, entity, source_id, target_id)
      SELECT s.user_id, s.job_id, 'sessions', s.data->>'id', t.id FROM migration_rows s JOIN sessions t ON t.user_id = s.user_id AND t.provider = s.data->>'provider' AND t.provider_session_id = s.data->>'provider_session_id'
      WHERE ${rows("sessions")} AND t.id <> s.data->>'id' ON CONFLICT (user_id, job_id, entity, source_id) DO UPDATE SET target_id = EXCLUDED.target_id`) as unknown as { rowCount?: number; affectedRows?: number };
    for (const [entity, column] of [["sessions", "id"], ["sessions", "parent_session_id"], ["session_updates", "session_id"], ["activity_log", "session_id"]] as const) {
      await tx.execute(sql`UPDATE migration_rows s SET data = jsonb_set(s.data, ARRAY[${column}], to_jsonb(m.target_id)) FROM migration_id_map m
        WHERE ${rows(entity)} AND m.user_id = s.user_id AND m.job_id = s.job_id AND m.entity = 'sessions' AND m.source_id = s.data->>${column}`);
    }
    return Number(found.rowCount ?? found.affectedRows ?? 0);
  }

  /** 검색에 쓰는 모델은 사용자마다 하나다. 이미 쓰는 모델이 있으면 그대로 두고, 들여온 모델은 꺼 둔다. */
  private async oneActiveModel(tx: Db, here: { userId: string; jobId: string }) {
    await tx.execute(sql`UPDATE migration_rows s SET data = s.data || '{"active": false}'::jsonb WHERE s.user_id = ${here.userId} AND s.job_id = ${here.jobId} AND s.entity = 'embedding_models'
      AND EXISTS (SELECT 1 FROM embedding_models t WHERE t.user_id = s.user_id AND t.active)`);
  }

  /** 세션의 부모를 잇는다. 부모가 같은 묶음에서 나중에 들어갈 수 있어 모두 넣은 뒤에 한다. 옮기지 않기로 한 부모는 비우고, 어디에도 없는 부모의 수를 돌려준다. */
  private async linkParents(tx: Db, here: { userId: string; jobId: string }): Promise<number> {
    const staged = sql`s.user_id = ${here.userId} AND s.job_id = ${here.jobId} AND s.entity = 'sessions' AND NOT EXISTS (SELECT 1 FROM migration_rejections x WHERE x.user_id = s.user_id AND x.job_id = s.job_id AND x.entity = s.entity AND x.source_id = s.source_id)`;
    const parent = sql`EXISTS (SELECT 1 FROM sessions p WHERE p.user_id = ${here.userId} AND p.id = s.data->>'parent_session_id')`;
    await tx.execute(sql`UPDATE migration_rows s SET data = s.data || '{"parent_session_id": null}'::jsonb FROM migration_rejections x WHERE ${staged} AND NOT ${parent} AND x.user_id = s.user_id AND x.job_id = s.job_id AND x.entity = 'sessions' AND x.source_id = jsonb_build_array(s.data->>'parent_session_id')::text`);
    await tx.execute(sql`UPDATE sessions t SET parent_session_id = s.data->>'parent_session_id' FROM migration_rows s WHERE ${staged} AND t.user_id = s.user_id AND t.id = s.data->>'id' AND t.parent_session_id IS DISTINCT FROM s.data->>'parent_session_id' AND (s.data->>'parent_session_id' IS NULL OR ${parent})`);
    const lost = await tx.execute(sql`SELECT count(*)::int AS n FROM migration_rows s WHERE ${staged} AND s.data->>'parent_session_id' IS NOT NULL AND NOT ${parent}`) as unknown as { rows: { n: number }[] };
    return Number(lost.rows[0]!.n);
  }

  private async place(tx: Db, here: { userId: string; jobId: string }, entity: TransferEntity, staged: number, options: TransferOptions, settle?: () => Promise<void>): Promise<TransferCounts> {
    const all = await this.columnsOf(tx, entity.name), owned = all.includes("user_id"), match = matchColumns(entity), skip = ignored(entity);
    const table = name(entity.name);
    // r은 표와 같은 모양의 행이다. 시각·숫자가 표의 형식으로 바뀐 뒤라 그대로 견줄 수 있다.
    const from = sql`migration_rows s CROSS JOIN LATERAL jsonb_populate_record(NULL::${table}, s.data || jsonb_build_object('user_id', ${here.userId}::text)) r`;
    const mine = sql`s.user_id = ${here.userId} AND s.job_id = ${here.jobId} AND s.entity = ${entity.name}`;
    const same = list([...(owned ? [sql`t.user_id = ${here.userId}`] : []), ...match.map((column) => sql`t.${name(column)} = r.${name(column)}`)], sql` AND `);
    const strip = skip.length ? sql` - ARRAY[${list(skip.map((column) => sql`${column}`))}]::text[]` : sql``;
    const differs = sql`(to_jsonb(t)${strip} IS DISTINCT FROM to_jsonb(r)${strip}${entity.bytes ? sql` OR t.${name(entity.bytes)} IS DISTINCT FROM s.bytes` : sql``})`;
    const rejected = sql`EXISTS (SELECT 1 FROM migration_rejections x WHERE x.user_id = s.user_id AND x.job_id = s.job_id AND x.entity = s.entity AND x.source_id = s.source_id)`;
    const reject = (reason: SQL, source: SQL) => tx.execute(sql`INSERT INTO migration_rejections (user_id, job_id, entity, source_id, reason) SELECT s.user_id, s.job_id, s.entity, s.source_id, ${reason} FROM ${source}`);
    const count = async (query: SQL) => Number((await tx.execute(sql`SELECT count(*)::int AS n FROM ${query}`) as unknown as { rows: { n: number }[] }).rows[0]!.n);

    const known = await count(sql`${from} JOIN ${table} t ON ${same} WHERE ${mine}`);
    const different = await count(sql`${from} JOIN ${table} t ON ${same} WHERE ${mine} AND ${differs}`);
    let replaced = 0, kept = 0;
    if (different && entity.derived) kept = different;
    else if (different && options.replace) {
      // 바꾸기 전의 내용을 작업에 남긴다.
      await tx.execute(sql`INSERT INTO migration_rows (user_id, job_id, entity, source_id, row_hash, data, bytes) SELECT s.user_id, s.job_id, ${`~${entity.name}`}::text, s.source_id, '', to_jsonb(t)${entity.bytes ? sql` - ${entity.bytes}::text` : sql``}, ${entity.bytes ? sql`t.${name(entity.bytes)}` : sql`NULL::bytea`} FROM ${from} JOIN ${table} t ON ${same} WHERE ${mine} AND ${differs} ON CONFLICT DO NOTHING`);
      const set = all.filter((column) => column !== "user_id" && !entity.key.includes(column) && !match.includes(column) && !(entity.generated ?? []).includes(column) && !(entity.name === "sessions" && (column === "device_id" || column === "parent_session_id")));
      await tx.execute(sql`UPDATE ${table} t SET ${list(set.map((column) => sql`${name(column)} = ${column === entity.bytes ? sql`s.bytes` : sql`r.${name(column)}`}`))} FROM ${from} WHERE ${same} AND ${mine} AND ${differs}`);
      replaced = different;
    } else if (different) await reject(sql`'different'`, sql`${from} JOIN ${table} t ON ${same} WHERE ${mine} AND ${differs}`);

    for (const parent of entity.parents ?? []) {
      const spec = transferEntity(parent.entity), above = name(parent.entity);
      const filled = list(parent.columns.map((column) => sql`r.${name(column)} IS NOT NULL`), sql` AND `);
      const onTarget = list(spec.key.map((key, index) => sql`p.${name(key)} = r.${name(parent.columns[index]!)}`), sql` AND `);
      const onStaged = list(spec.key.map((key, index) => sql`q.data->>${key} = r.${name(parent.columns[index]!)}::text`), sql` AND `);
      const fresh = sql`${from} WHERE ${mine} AND ${filled} AND NOT ${rejected} AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${same})`;
      await reject(sql`'parent'`, sql`${fresh} AND NOT EXISTS (SELECT 1 FROM ${above} p WHERE p.user_id = ${here.userId} AND ${onTarget})`);
      if (await count(sql`migration_rejections x WHERE x.user_id = ${here.userId} AND x.job_id = ${here.jobId} AND x.entity = ${parent.entity}`)) {
        await reject(sql`'parent'`, sql`${fresh} AND EXISTS (SELECT 1 FROM migration_rejections x JOIN migration_rows q ON q.user_id = x.user_id AND q.job_id = x.job_id AND q.entity = x.entity AND q.source_id = x.source_id
          WHERE x.user_id = s.user_id AND x.job_id = s.job_id AND x.entity = ${parent.entity} AND ${onStaged})`);
      }
    }
    // 옮겨 갈 곳의 색인을 그대로 쓰는 메모에는 조각을 섞지 않는다.
    if (entity.name === "note_chunks") {
      const mixed = sql`${from} WHERE ${mine} AND NOT ${rejected} AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${same}) AND EXISTS (SELECT 1 FROM migration_rows q JOIN note_index p ON p.user_id = q.user_id AND p.note_id = q.data->>'note_id' AND p.model_key = q.data->>'model_key'
        WHERE q.user_id = s.user_id AND q.job_id = s.job_id AND q.entity = 'note_index' AND p.note_id = r.note_id AND p.model_key = r.model_key AND p.input_hash <> q.data->>'input_hash')`;
      const held = await count(mixed);
      if (held) { kept += held; await tx.execute(sql`DELETE FROM migration_rows WHERE (user_id, job_id, entity, source_id) IN (SELECT s.user_id, s.job_id, s.entity, s.source_id FROM ${mixed})`); }
    }

    const insert = all.filter((column) => !(entity.generated ?? []).includes(column));
    const done = await tx.execute(sql`INSERT INTO ${table} (${list(insert.map(name))}) SELECT ${list(insert.map((column) => column === entity.bytes ? sql`s.bytes` : entity.name === "sessions" && column === "parent_session_id" ? sql`NULL` : sql`r.${name(column)}`))}
      FROM ${from} WHERE ${mine} AND NOT ${rejected} AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${same}) ORDER BY (s.data->>'_order')::numeric NULLS FIRST, s.source_id COLLATE "C" ON CONFLICT DO NOTHING`) as unknown as { rowCount?: number; affectedRows?: number };
    const inserted = Number(done.rowCount ?? done.affectedRows ?? 0);
    // 들어가지 못한 것은 이름·순번이 겹쳤거나(unique) 쓸 수 없는 ID다. 누구의 것인지는 알리지 않는다.
    const global = !entity.key.some((key) => key !== "id") && ["sessions", "session_updates", "notes", "calculations"].includes(entity.name);
    await reject(global ? sql`CASE WHEN EXISTS (SELECT 1 FROM ${table} o WHERE o.id = s.data->>'id') THEN 'taken' ELSE 'unique' END` : sql`'unique'`, sql`${from} WHERE ${mine} AND NOT ${rejected} AND NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${same})`);
    await settle?.();
    const skipped = await count(sql`migration_rejections x WHERE x.user_id = ${here.userId} AND x.job_id = ${here.jobId} AND x.entity = ${entity.name}`);
    const mismatched = entity.derived ? 0 : await count(sql`${from} JOIN ${table} t ON ${same} WHERE ${mine} AND NOT ${rejected} AND ${differs}`);
    return { entity: entity.name, staged, inserted, matched: known - different, replaced, kept, skipped, mismatched };
  }

  /**
   * 활동 기록. (세션, 회사, 도구, 시각)마다 원본에 있는 만큼이 되도록 모자란 수만 채운다.
   * 같은 시각에 두 건이 있을 수 있으므로 있고 없고가 아니라 수로 견준다.
   */
  private async activity(tx: Db, here: { userId: string; jobId: string }, staged: number): Promise<TransferCounts> {
    const rows = sql`SELECT r.session_id, r.provider, r.agent, r.created_at, count(*) AS n, min((s.data->>'_order')::numeric) AS at FROM migration_rows s CROSS JOIN LATERAL jsonb_populate_record(NULL::activity_log, s.data) r
      WHERE s.user_id = ${here.userId} AND s.job_id = ${here.jobId} AND s.entity = 'activity_log' GROUP BY 1, 2, 3, 4`;
    const have = sql`SELECT session_id, provider, agent, created_at, count(*) AS n FROM activity_log WHERE user_id = ${here.userId} GROUP BY 1, 2, 3, 4`;
    const done = await tx.execute(sql`INSERT INTO activity_log (user_id, session_id, provider, agent, created_at)
      SELECT ${here.userId}::text, w.session_id, w.provider, w.agent, w.created_at FROM (${rows}) w LEFT JOIN (${have}) h ON h.session_id = w.session_id AND h.provider = w.provider AND h.agent = w.agent AND h.created_at = w.created_at
      CROSS JOIN LATERAL generate_series(1, w.n - coalesce(h.n, 0)) g ORDER BY w.at, g`) as unknown as { rowCount?: number; affectedRows?: number };
    const inserted = Number(done.rowCount ?? done.affectedRows ?? 0);
    const short = await tx.execute(sql`SELECT count(*)::int AS n FROM (${rows}) w LEFT JOIN (${have}) h ON h.session_id = w.session_id AND h.provider = w.provider AND h.agent = w.agent AND h.created_at = w.created_at WHERE coalesce(h.n, 0) < w.n`) as unknown as { rows: { n: number }[] };
    return { entity: "activity_log", staged, inserted, matched: staged - inserted, replaced: 0, kept: 0, skipped: 0, mismatched: Number(short.rows[0]!.n) };
  }

  /** 옮기지 않기로 한 폴더 안의 메모는 맨 위로 올린다. */
  private async detach(tx: Db, here: { userId: string; jobId: string }) {
    await tx.execute(sql`UPDATE notes t SET parent_id = NULL FROM migration_rows s, migration_rejections x WHERE x.user_id = ${here.userId} AND x.job_id = ${here.jobId} AND x.entity = 'notes' AND x.source_id = jsonb_build_array(t.parent_id)::text
      AND s.user_id = x.user_id AND s.job_id = x.job_id AND s.entity = x.entity AND s.data->>'id' = t.id AND t.user_id = ${here.userId} AND NOT EXISTS (SELECT 1 FROM notes p WHERE p.user_id = ${here.userId} AND p.id = t.parent_id)`);
  }

  /** 화면이 쥔 캐시를 버리도록 저장 번호를 양쪽보다 크게 올린다. */
  private async revisions(tx: Db, userId: string, job: TransferJobInput) {
    const from = job.manifest.revisions, bump = (table: string, value: number | undefined) => value === undefined ? null : tx.execute(sql`INSERT INTO ${name(table)} AS m (user_id, revision) VALUES (${userId}, ${value + 1}) ON CONFLICT (user_id) DO UPDATE SET revision = greatest(m.revision, ${value}) + 1`);
    if (job.domains.includes("general")) {
      await bump("notes_meta", from.notes ?? 0); await bump("planner_meta", from.planner ?? 0); await bump("blueprints_meta", from.blueprints ?? 0);
      await tx.execute(sql`INSERT INTO note_index_meta AS m (user_id, docs, idx) VALUES (${userId}, ${(from.docs ?? 0) + 1}, ${(from.index ?? 0) + 1}) ON CONFLICT (user_id) DO UPDATE SET docs = greatest(m.docs, ${from.docs ?? 0}) + 1, idx = greatest(m.idx, ${from.index ?? 0}) + 1`);
    }
    if (job.domains.includes("chat")) await bump("chat_meta", from.chat ?? 0);
  }

  /** 자료 사이의 어긋남. 옮기기 전에도 있을 수 있으므로 전후를 견준다. */
  private async exceptions(tx: Db, userId: string) {
    const result = await tx.execute(sql`WITH owned AS (SELECT id FROM notes WHERE user_id = ${userId}), folder AS (SELECT id FROM notes WHERE user_id = ${userId} AND kind = 'folder') SELECT
      (SELECT count(*) FROM sessions s WHERE s.user_id = ${userId} AND s.parent_session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sessions p WHERE p.user_id = ${userId} AND p.id = s.parent_session_id))::int AS parents,
      (SELECT count(*) FROM notes n WHERE n.user_id = ${userId} AND n.parent_id IS NOT NULL AND n.parent_id NOT IN (SELECT id FROM folder))::int AS folders,
      (SELECT count(*) FROM notes n WHERE n.user_id = ${userId} AND n.file->>'blob' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM note_images i WHERE i.user_id = ${userId} AND i.id = n.file->>'blob'))::int AS files,
      (SELECT count(*) FROM note_images i WHERE i.user_id = ${userId} AND (i.size <> octet_length(i.data) OR i.id <> encode(sha256(i.data), 'hex')))::int AS blobs,
      (SELECT count(*) FROM tasks t WHERE t.user_id = ${userId} AND ((t.design IS NOT NULL AND t.design NOT IN (SELECT id FROM owned)) OR (t.blueprint IS NOT NULL AND NOT EXISTS (SELECT 1 FROM blueprints b WHERE b.user_id = ${userId} AND b.id = t.blueprint))))::int AS tasks,
      (SELECT count(*) FROM chat_threads t LEFT JOIN (SELECT thread_id, count(*) AS n, max(seq) AS last FROM chat_messages WHERE user_id = ${userId} GROUP BY thread_id) m ON m.thread_id = t.id WHERE t.user_id = ${userId} AND (t.message_count <> coalesce(m.n, 0) OR t.next_seq <= coalesce(m.last, 0)))::int AS threads`) as unknown as { rows: Record<"parents" | "folders" | "files" | "blobs" | "tasks" | "threads", number>[] };
    return result.rows[0]!;
  }

  // ── 내보내기 ─────────────────────────────────────────

  /** 표 하나를 열쇠 순서로 내보낸다. device를 주면 그 PC가 돌리는 대화와 봇만이다. 다른 PC의 폴더·CLI 세션 번호는 원래 여기에 없다. */
  async export(userId: string, query: { entity?: string; after?: string; limit?: string; device?: string }): Promise<TransferExport> {
    const entity = transferEntity(String(query.entity ?? "")), limit = Math.min(Math.max(Number(query.limit) || TRANSFER_BATCH_ROWS, 1), TRANSFER_BATCH_ROWS);
    const all = await this.columnsOf(this.db, entity.name), table = name(entity.name), keys = entity.key;
    let after: unknown[] | null = null;
    if (query.after) {
      try { after = JSON.parse(query.after) as unknown[]; } catch { invalid("after: 앞 묶음의 마지막 ID여야 합니다."); }
      if (!Array.isArray(after) || after.length !== keys.length) invalid("after: 앞 묶음의 마지막 ID여야 합니다.");
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
      const drop = ["user_id", ...(entity.generated ?? []).filter((column) => !keys.includes(column)), ...(entity.bytes ? [entity.bytes] : [])];
      const past = after ? sql` AND (${list(keys.map((key) => sql`t.${name(key)}`))}) > (SELECT ${list(keys.map((key) => sql`a.${name(key)}`))} FROM jsonb_populate_record(NULL::${table}, ${JSON.stringify(Object.fromEntries(keys.map((key, index) => [key, after[index]])))}::jsonb) a)` : sql``;
      const owner = all.includes("user_id") ? sql`t.user_id = ${userId}` : sql`EXISTS (SELECT 1 FROM sessions o WHERE o.id = t.session_id AND o.user_id = ${userId})`;
      const where = sql`${owner}${past}${this.onDevice(entity, userId, query.device)} ORDER BY ${list(keys.map((key) => sql`t.${name(key)}`))}`;
      // 그림처럼 큰 행이 섞여 있어, 크기를 먼저 보고 한 묶음에 담을 만큼만 읽는다.
      const sizes = await tx.execute(sql`SELECT octet_length((to_jsonb(t)${entity.bytes ? sql` - ${entity.bytes}::text` : sql``})::text)${entity.bytes ? sql` + octet_length(t.${name(entity.bytes)}) * 4 / 3` : sql``} AS size FROM ${table} t WHERE ${where} LIMIT ${limit + 1}`) as unknown as { rows: { size: string | number }[] };
      let take = 0, total = 0;
      for (const row of sizes.rows.slice(0, limit)) { total += Number(row.size); if (take && total > TRANSFER_BATCH_BYTES) break; take++; }
      if (!take) return { schemaVersion: 1 as const, entity: entity.name, rows: [], next: null };
      const order = entity.name === "bot_runs" ? sql`t.queue_seq` : entity.name === "activity_log" ? sql`t.id` : sql`NULL::bigint`;
      const result = await tx.execute(sql`SELECT to_jsonb(t) - ARRAY[${list(drop.map((column) => sql`${column}`))}]::text[] AS data, ${order} AS at, ${entity.bytes ? sql`encode(t.${name(entity.bytes)}, 'base64')` : sql`NULL::text`} AS bytes
        FROM ${table} t WHERE ${where} LIMIT ${take}`) as unknown as { rows: { data: Record<string, unknown>; at: string | number | null; bytes: string | null }[] };
      const rows = result.rows.map((raw): TransferRow => {
        const id = transferKey(entity, raw.data), data = { ...raw.data, ...(raw.at === null ? {} : { _order: Number(raw.at) }) };
        if (entity.name === "activity_log") delete (data as Record<string, unknown>).id;
        // 공용 서버는 Webhook 비밀을 내보내지 않는다. 받은 쪽에서 다시 잇는다.
        if (entity.name === "bot_profiles" && !this.config.local) Object.assign(data, { secret_json: {}, enabled: false });
        const row: TransferRow = { id, hash: "", data, ...(entity.bytes ? { bytes: (raw.bytes ?? "").replace(/\s/g, "") } : {}) };
        row.hash = sha(transferText(row));
        return row;
      });
      return { schemaVersion: 1 as const, entity: entity.name, rows, next: sizes.rows.length > take ? rows.at(-1)!.id : null };
    });
  }

  private onDevice(entity: TransferEntity, userId: string, device: string | undefined): SQL {
    if (!device || entity.domain !== "chat") return sql``;
    if (["chat_threads", "chat_spaces", "chat_rooms"].includes(entity.name)) return sql` AND t.execution_device_id = ${device}`;
    if (entity.name === "chat_space_bots") return sql` AND EXISTS (SELECT 1 FROM chat_spaces p WHERE p.user_id = ${userId} AND p.id = t.space_id AND p.execution_device_id = ${device})`;
    if (entity.name.startsWith("chat_room_")) return sql` AND EXISTS (SELECT 1 FROM chat_rooms p WHERE p.user_id = ${userId} AND p.id = t.room_id AND p.execution_device_id = ${device})`;
    if (entity.name === "native_bots") return sql` AND EXISTS (SELECT 1 FROM bot_device_bindings b WHERE b.user_id = ${userId} AND b.bot_id = t.id AND b.device_id = ${device})`;
    if (entity.name === "bot_runs" || entity.name === "bot_schedules") return sql` AND t.device_id = ${device}`;
    return sql` AND EXISTS (SELECT 1 FROM chat_threads h WHERE h.user_id = ${userId} AND h.id = t.thread_id AND h.execution_device_id = ${device})`;
  }

  /** 사람이 남긴 기록의 지금 모습. 저장 위치를 바꾼 직후와 견주어 새로 쓴 것이 있는지 안다. */
  async fingerprint(userId: string, domains: StorageDomain[]): Promise<TransferFingerprint> {
    const entities: Record<string, TransferTotals> = {};
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
      for (const entity of TRANSFER_ENTITIES.filter((item) => item.content && domains.includes(item.domain))) {
        const owned = (await this.columnsOf(tx, entity.name)).includes("user_id");
        const result = await tx.execute(sql`SELECT count(*)::int AS count, encode(sha256(convert_to(coalesce(string_agg(h, ${"\n"} ORDER BY h), ''), 'UTF8')), 'hex') AS digest FROM (SELECT encode(sha256(convert_to((to_jsonb(t) - 'device_id')::text, 'UTF8')), 'hex') AS h FROM ${name(entity.name)} t
          WHERE ${owned ? sql`t.user_id = ${userId}` : sql`EXISTS (SELECT 1 FROM sessions o WHERE o.id = t.session_id AND o.user_id = ${userId})`}) x`) as unknown as { rows: TransferTotals[] };
        entities[entity.name] = { count: Number(result.rows[0]!.count), digest: result.rows[0]!.digest };
      }
    });
    const [row] = (await this.db.execute(sql`SELECT (SELECT revision FROM notes_meta WHERE user_id = ${userId}) AS notes, (SELECT revision FROM planner_meta WHERE user_id = ${userId}) AS planner, (SELECT revision FROM blueprints_meta WHERE user_id = ${userId}) AS blueprints,
      (SELECT docs FROM note_index_meta WHERE user_id = ${userId}) AS docs, (SELECT idx FROM note_index_meta WHERE user_id = ${userId}) AS index, (SELECT revision FROM chat_meta WHERE user_id = ${userId}) AS chat`) as unknown as { rows: Record<string, string | number | null>[] }).rows;
    return { schemaVersion: 1, entities, revisions: Object.fromEntries(Object.entries(row!).filter(([key, value]) => value !== null && (key === "chat" ? domains.includes("chat") : domains.includes("general"))).map(([key, value]) => [key, Number(value)])) };
  }

  // ── 공통 ─────────────────────────────────────────────

  private at(userId: string, id: string) { return and(eq(migrationJobs.userId, userId), eq(migrationJobs.id, id)); }

  private async job(tx: Db, userId: string, id: string, lock = false) {
    const query = tx.select().from(migrationJobs).where(this.at(userId, id)).limit(1);
    const [row] = lock ? await query.for("update") : await query;
    if (!row) throw new RelayError("NOT_FOUND", "옮기기 작업을 찾을 수 없습니다.", 3, 404);
    return row;
  }

  private async clear(tx: Db, userId: string, id: string, keepReplaced = false) {
    await tx.delete(migrationRows).where(and(eq(migrationRows.userId, userId), eq(migrationRows.jobId, id), keepReplaced ? sql`${migrationRows.entity} NOT LIKE '~%'` : undefined));
    if (!keepReplaced) await tx.delete(migrationIdMap).where(and(eq(migrationIdMap.userId, userId), eq(migrationIdMap.jobId, id)));
  }

  private async totals(tx: Db, here: { userId: string; jobId: string }, entity: string): Promise<TransferTotals> {
    const result = await tx.execute(sql`SELECT count(*)::int AS count, encode(sha256(convert_to(coalesce(string_agg(row_hash, ${"\n"} ORDER BY row_hash), ''), 'UTF8')), 'hex') AS digest FROM migration_rows WHERE user_id = ${here.userId} AND job_id = ${here.jobId} AND entity = ${entity}`) as unknown as { rows: TransferTotals[] };
    return { count: Number(result.rows[0]!.count), digest: result.rows[0]!.digest };
  }

  private async columnsOf(db: Db, table: string): Promise<string[]> {
    const cached = this.columns.get(table);
    if (cached) return cached;
    const result = await db.execute(sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table} ORDER BY ordinal_position`) as unknown as { rows: { name: string }[] };
    const columns = result.rows.map((row) => row.name);
    if (!columns.length) throw new RelayError("SCHEMA_MISMATCH", "저장소의 구조를 읽을 수 없습니다.", 5, 503);
    this.columns.set(table, columns);
    return columns;
  }
}
