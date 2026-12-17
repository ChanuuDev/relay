import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import { createApp } from "./app.js";
import { AuthService } from "./auth/auth.service.js";
import { connectPostgres, migratePostgres, schema, type Db } from "./db/database.js";
import type { RelayEnvironment } from "@relay/core";
import type { Outbound } from "./config.js";
export { claimDatabase } from "./db/environment.js";
import { DevicesService } from "./devices/devices.service.js";
import { StorageService } from "./storage/storage.service.js";

/*
 * 이 PC만 쓰는 데이터 서비스. 중앙 서버(main.ts)와 같은 모듈과 같은 API를 쓰되, 루프백에만 묶고
 * 서버 파일·PC 중계처럼 여러 PC를 잇는 기능은 켜지 않는다. relay.exe에 묶여 `relay storage serve`로 돈다.
 */

export interface LocalServiceOptions {
  /** 일상 읽기·쓰기 계정의 접속 정보. */
  databaseUrl: string;
  port: number;
  build: string;
  retentionDays: number;
  holidayApiKey?: string | null;
  log?: boolean;
  /** 이 서비스를 띄운 relay의 환경 */
  environment?: RelayEnvironment;
  /** 모든 응답에 실을 정체(환경·시작 시각). 이 서비스를 끄거나 이어받기 전에 대조한다. */
  headers?: Record<string, string>;
  /** 시험 환경에서 켠 바깥 호출 */
  stagingAllow?: Outbound[];
}

export interface LocalIdentity { token: string; deviceId: string; backendId: string }

/** 스키마를 올린다. 테이블을 만들 수 있는 계정으로 부른다. */
export const migrateLocal = (migratorUrl: string, folder: string) => migratePostgres(migratorUrl, folder);

const serverConfig = (options: LocalServiceOptions) => ({ databaseUrl: null, port: options.port, retentionDays: options.retentionDays, filesRoot: null, build: options.build, bootstrapUser: "relay", logLevel: "warn" as const,
  holidayApiKey: options.holidayApiKey ?? null, local: true, environment: options.environment ?? ("production" as const), stagingAllow: options.stagingAllow ?? [] });

/**
 * 처음 준비할 때 이 PC의 사용자·기기·토큰을 만든다. 이미 있는 DB에 다시 부르면 사용자와 같은 이름의 기기를 이어 쓰고 토큰만 새로 낸다
 * (토큰 원문은 DB에 없어 되살릴 수 없다). 앞서 낸 이 PC의 토큰은 폐기한다.
 */
export async function identifyLocal(options: LocalServiceOptions & { deviceName: string; platform: string; deviceId?: string }): Promise<LocalIdentity> {
  const { db, close } = await connectPostgres(options.databaseUrl, 2);
  const app = await createApp(db, serverConfig(options), { schedule: false, log: false });
  try {
    const auth = app.get(AuthService);
    const user = await auth.bootstrap("relay");
    const name = "이 PC의 데이터 서비스";
    for (const token of await auth.listTokens(user.id)) if (token.name === name && !token.revokedAt) await auth.revokeToken(user.id, token.id);
    const { token, info } = await auth.createToken(user.id, name);
    const known = options.deviceId && await auth.deviceBelongs(user.id, options.deviceId) ? options.deviceId : await sameName(db, user.id, options.deviceName);
    if (known) await db.update(schema.devices).set({ tokenId: info.id, lastSeenAt: new Date() }).where(eq(schema.devices.id, known));
    const deviceId = known ?? (await app.get(DevicesService).register(user.id, info.id, { name: options.deviceName, platform: options.platform })).device.id;
    return { token, deviceId, backendId: await app.get(StorageService).backendId() };
  } finally { await app.close(); await close(); }
}

async function sameName(db: Db, userId: string, name: string): Promise<string | null> {
  const [row] = await db.select({ id: schema.devices.id }).from(schema.devices).where(and(eq(schema.devices.userId, userId), eq(schema.devices.name, name))).limit(1);
  return row?.id ?? null;
}

/** 데이터 서비스를 띄운다. 루프백 밖에서는 닿지 않고, 이 PC의 다른 프로그램도 토큰 없이는 읽지 못한다. */
export async function startLocalService(options: LocalServiceOptions): Promise<{ app: INestApplication; port: number; close: () => Promise<void> }> {
  const { db, close } = await connectPostgres(options.databaseUrl);
  const app = await createApp(db, serverConfig(options), { log: options.log, setup: (server) => {
    const pid = String(process.pid);
    server.use((request: Request, response: Response, next: NextFunction) => {
      response.setHeader("Relay-Pid", pid);
      for (const [name, value] of Object.entries(options.headers ?? {})) response.setHeader(name, value);
      // 루프백에 묶어도 DNS 리바인딩으로 브라우저가 닿을 수 있다. 이 PC의 이름이 아닌 Host는 받지 않는다.
      const host = (request.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
      if (!["127.0.0.1", "localhost", "[::1]"].includes(host) || request.headers.origin) { response.status(403).json({ schemaVersion: 1, error: { code: "FORBIDDEN", message: "이 PC의 Relay만 쓸 수 있습니다." } }); return; }
      next();
    });
  } });
  const server = await app.listen(options.port, "127.0.0.1");
  return { app, port: (server.address() as { port: number }).port, close: async () => { await app.close(); await close(); } };
}

/** 일상 계정에는 읽기·쓰기만 준다. 테이블을 만들거나 바꾸는 일은 마이그레이션 계정만 한다. */
export async function grantLocal(migratorUrl: string, role: string): Promise<void> {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(role)) throw new Error("계정 이름이 올바르지 않습니다.");
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    for (const name of ["public", "drizzle"]) {
      await client.query(`GRANT USAGE ON SCHEMA ${name} TO ${role}`);
      await client.query(`GRANT ${name === "public" ? "SELECT, INSERT, UPDATE, DELETE" : "SELECT"} ON ALL TABLES IN SCHEMA ${name} TO ${role}`);
    }
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
  } finally { await client.end(); }
}

/** DB를 만들기 전의 확인과 준비. 사용자가 준 DB는 비었거나 Relay의 것일 때만 쓴다. */
export async function inspectDatabase(databaseUrl: string): Promise<{ version: number; empty: boolean; relay: boolean; encoding: string }> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 8_000 });
  await client.connect();
  try {
    const version = Number((await client.query("SHOW server_version_num")).rows[0].server_version_num);
    const encoding = String((await client.query("SHOW server_encoding")).rows[0].server_encoding);
    const tables = (await client.query("SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'")).rows.map((row) => String(row.name));
    return { version, encoding, empty: tables.length === 0, relay: tables.includes("drizzle.__drizzle_migrations") && tables.includes("public.notes_meta") };
  } finally { await client.end(); }
}

/** 전용 클러스터에 Relay가 쓸 계정 둘과 DB 하나를 만든다. 이미 있으면 비밀번호만 맞춘다. */
export async function createLocalDatabase(adminUrl: string, names: { database: string; migrator: string; app: string; migratorPassword: string; appPassword: string }): Promise<void> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    for (const [role, password] of [[names.migrator, names.migratorPassword], [names.app, names.appPassword]] as const) {
      if (!/^[a-z][a-z0-9_]{0,62}$/.test(role) || !/^[A-Za-z0-9_-]{20,}$/.test(password)) throw new Error("계정 정보가 올바르지 않습니다.");
      const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount;
      await client.query(`${exists ? "ALTER" : "CREATE"} ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    }
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(names.database)) throw new Error("DB 이름이 올바르지 않습니다.");
    if (!(await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [names.database])).rowCount) await client.query(`CREATE DATABASE ${names.database} OWNER ${names.migrator}`);
    await client.query(`REVOKE ALL ON DATABASE ${names.database} FROM PUBLIC`);
    await client.query(`GRANT CONNECT ON DATABASE ${names.database} TO ${names.app}`);
  } finally { await client.end(); }
}
