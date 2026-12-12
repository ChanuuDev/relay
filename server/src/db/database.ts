import { Global, Module, type DynamicModule } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "./schema.js";

export { schema };
/** 로컬 테스트(PGlite)와 운영(node-postgres)이 같은 질의를 쓰도록 공통 상위 타입으로 다룬다. 트랜잭션도 같은 타입이다. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const DB = Symbol("RELAY_DB");

/** 마이그레이션 SQL 폴더. dist/db/database.js에서도 server/drizzle을 가리킨다. */
export const MIGRATIONS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/** 마이그레이터 하나만 돌게 하는 잠금의 이름. 같은 DB에 두 프로세스가 동시에 떠도 스키마는 한 번만 바뀐다. */
const MIGRATION_LOCK = 7_474_000_000_010;

/**
 * 배포 단계: 스키마를 최신으로 올린다. 일상 읽기·쓰기 계정과 다른(테이블을 만들 수 있는) 계정으로 부를 수 있다.
 * folder를 주면 그 폴더의 SQL을 쓴다(relay.exe는 묶어 둔 SQL을 풀어 넘긴다).
 */
export async function migratePostgres(databaseUrl: string, folder: string = MIGRATIONS_FOLDER): Promise<void> {
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    await migrate(drizzle({ client, schema }), { migrationsFolder: folder });
  } finally { await client.end(); }
}

/** 런타임 연결: 풀만 연다. 스키마는 바꾸지 않는다. */
export async function connectPostgres(databaseUrl: string, max = 10): Promise<{ db: Db; close: () => Promise<void> }> {
  const { default: pg } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pool = new pg.Pool({ connectionString: databaseUrl, max });
  // 쉬는 연결이 끊기면(DB 재시작 등) 오류 이벤트가 온다. 받지 않으면 프로세스가 죽는다. 다음 질의가 새 연결을 연다.
  pool.on("error", () => {});
  return { db: drizzle({ client: pool, schema }) as unknown as Db, close: () => pool.end() };
}

/** 운영 DB: DATABASE_URL로 마이그레이션을 적용하고 풀을 연다. */
export async function openPostgres(databaseUrl: string): Promise<{ db: Db; close: () => Promise<void> }> {
  await migratePostgres(databaseUrl);
  return connectPostgres(databaseUrl);
}

/** 테스트 DB: 메모리 PGlite에 같은 마이그레이션을 적용한다. */
export async function openPglite(): Promise<{ db: Db; close: () => Promise<void> }> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite();
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db: db as unknown as Db, close: () => client.close() };
}

/** 사용자 한 명의 쓰기를 직렬화한다. SQLite의 BEGIN IMMEDIATE 대신 트랜잭션 범위 advisory lock을 쓴다. */
export async function lockUser(tx: Db, userId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
}

export const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
export const date = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);

@Global()
@Module({})
export class DatabaseModule {
  static forRoot(db: Db): DynamicModule {
    return { module: DatabaseModule, providers: [{ provide: DB, useValue: db }], exports: [DB] };
  }
}
