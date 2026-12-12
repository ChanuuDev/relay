import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { RelayError, type StorageBinding, type StorageDomain, type StorageInfo, type StoreRef } from "@relay/core";
import { DB, lockUser, schema, type Db } from "../db/database.js";

const { storageBindings, storageIdentity } = schema;
const CACHE_MS = 5_000;

/**
 * 이 DB가 어느 저장 프로필의 자료를 맡고 있는지. 저장 위치를 옮기면 epoch이 올라, 앞 세대의 늦은 쓰기와
 * 옮기는 동안(frozen)의 쓰기를 거절한다. 프로필을 밝히지 않은 요청(예전 중앙 클라이언트)은 그대로 받는다.
 */
@Injectable()
export class StorageService {
  private backend: string | null = null;
  private readonly cache = new Map<string, { at: number; rows: StorageBinding[] }>();
  constructor(@Inject(DB) private readonly db: Db) {}

  async backendId(): Promise<string> {
    if (this.backend) return this.backend;
    const [row] = await this.db.select().from(storageIdentity).limit(1);
    if (!row) throw new RelayError("SCHEMA_MISMATCH", "저장소의 식별자가 없습니다.", 5, 503);
    return this.backend = row.backendId;
  }

  async bindings(userId: string, fresh = false): Promise<StorageBinding[]> {
    const cached = this.cache.get(userId);
    if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.rows;
    const rows = (await this.db.select().from(storageBindings).where(eq(storageBindings.userId, userId)))
      .map((row) => ({ domain: row.domain as StorageDomain, storeId: row.storeId, epoch: row.epoch, state: row.state as StorageBinding["state"] }));
    this.cache.set(userId, { at: Date.now(), rows });
    return rows;
  }

  async info(userId: string): Promise<StorageInfo> {
    const migrations = await this.db.execute(sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`) as unknown as { rows: { n: number }[] };
    return { schemaVersion: 1, backendId: await this.backendId(), migrations: migrations.rows[0]!.n, bindings: await this.bindings(userId, true) };
  }

  /** 프로필 하나의 상태를 정한다. epoch은 내려갈 수 없고, 같은 epoch에서는 prepared → active ↔ frozen만 바뀐다. */
  async bind(userId: string, input: StorageBinding): Promise<StorageInfo> {
    await this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const where = and(eq(storageBindings.userId, userId), eq(storageBindings.domain, input.domain), eq(storageBindings.storeId, input.storeId));
      const [existing] = await tx.select().from(storageBindings).where(where).limit(1);
      if (existing && existing.epoch > input.epoch) throw new RelayError("STALE_STORE", "이 저장소는 이미 더 새로운 세대로 바뀌었습니다.", 4, 409, { epoch: existing.epoch });
      await tx.insert(storageBindings).values({ userId, ...input, updatedAt: new Date() })
        .onConflictDoUpdate({ target: [storageBindings.userId, storageBindings.domain, storageBindings.storeId], set: { epoch: input.epoch, state: input.state, updatedAt: new Date() } });
    });
    this.cache.delete(userId);
    return this.info(userId);
  }

  /** 쓰기 요청이 밝힌 프로필을 확인한다. 이 DB가 모르는 프로필이면 옮기기 전이거나 다른 DB이므로 그대로 둔다. */
  async assertWritable(userId: string, ref: StoreRef) {
    const rows = (await this.bindings(userId)).filter((row) => row.storeId === ref.storeId);
    if (!rows.length) return;
    // 옮겨 올 준비(prepared)만 한 세대는 아직 지금 세대가 아니다. 전환에 실패하면 그대로 남을 수 있다.
    if (rows.some((row) => row.state !== "prepared" && row.epoch > ref.epoch)) throw new RelayError("STALE_STORE", "저장 위치가 바뀌었습니다. Relay를 다시 시작하세요.", 4, 409);
    // 앞 세대에서 얼린 자료는 이미 다른 곳으로 옮겨 갔다. 지금 세대가 이 DB에 쓰는 다른 자료는 막지 않는다.
    if (rows.some((row) => row.state === "frozen" && row.epoch === ref.epoch)) throw new RelayError("STORE_FROZEN", "기록을 옮기는 중이라 잠시 쓸 수 없습니다.", 5, 503);
  }
}
