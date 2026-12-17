import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import type { StorageInfo } from "@relay/core";
import { version } from "../../package.json";
import { RelayError } from "../errors";
import { trial } from "../staging";
import { checkPort, environment, environmentLabel, isBuild, isStaging, productionInstalled, productionPorts } from "../environment";
import { checkSameEnvironment, ENVIRONMENT_HEADER, probe, STARTED_HEADER, startDetached, stopServer } from "../web/control";
import { startedAt } from "../process-info";
import { installManaged, initManaged, managedAdmin, managedExists, managedSupported, startManaged, stopManaged } from "./managed-postgres";
import { MIGRATION_FILES } from "./migration-files";
import { localDirectory, readLocalService, writeJson, type LocalRuntime, type LocalService } from "./profile";

/*
 * 이 PC의 데이터 서비스를 준비하고 켜고 끈다. 서비스는 화면 서버(relay web)와 따로 살아서, 화면이 꺼져 있어도 CLI와 훅이 쓸 수 있다.
 * DB 접속 정보(local/database.json)는 서비스 프로세스와 이 파일의 명령만 읽고, 봇·훅·화면에는 루프백 토큰만 보인다.
 */

interface DatabaseAccess { schemaVersion: 1; runtime: LocalRuntime; databaseUrl: string; migratorUrl: string; role: string | null; adminPassword?: string; databasePort?: number }
const files = (dataDirectory: string) => ({ database: path.join(localDirectory(dataDirectory), "database.json"), service: path.join(localDirectory(dataDirectory), "service.json") });
const BUILD = process.env.RELAY_BUILD_REVISION || "dev";
/** 실행 파일이 바뀌었는지 가리는 값. 개발 중에는 커밋이 비어 있어 버전만 본다. */
const buildName = () => BUILD.slice(0, 12);

function readAccess(dataDirectory: string): DatabaseAccess {
  try {
    const value = JSON.parse(readFileSync(files(dataDirectory).database, "utf8")) as DatabaseAccess;
    if (value.schemaVersion !== 1 || !value.databaseUrl || !value.migratorUrl) throw new Error();
    checkDatabase(value.databaseUrl, value.migratorUrl);
    return value;
  } catch (error) {
    if (error instanceof RelayError) throw error;
    throw new RelayError("INVALID_CONFIG", "이 PC의 DB 접속 정보(local/database.json)를 읽을 수 없습니다. relay storage setup을 다시 실행하세요.");
  }
}
/** 시험 환경은 이 PC에서 따로 띄운 PostgreSQL에만 닿는다. 운영 DB의 주소가 적혀 있으면 연결하기 전에 멈춘다. */
function checkDatabase(...addresses: string[]) {
  if (!isStaging()) return;
  for (const address of addresses) {
    const { hostname: host, port } = new URL(address);
    if (host !== "127.0.0.1") throw new RelayError("ENVIRONMENT_MISMATCH", "시험 환경의 DB는 이 PC에서 따로 띄운 것이어야 합니다. 연결하지 않았습니다.", 2, 409);
    checkPort(Number(port || 5432));
  }
}

const STAGING_SHIFT = 10_000;
/** 비어 있는 루프백 포트. 고정해 두고 계속 쓰므로 OS가 주는 임시 포트 대신 아는 자리부터 찾는다. */
function availablePort(first: number, avoid: number[] = []): number {
  // 시험 환경과 개발 중인 빌드는 설치해 쓰는 Relay의 자리를 비워 둔다. 지금 꺼져 있어 비어 보여도 쓰지 않는다.
  const apart = isStaging() || (isBuild() && productionInstalled());
  if (apart) { first += STAGING_SHIFT; avoid = [...avoid, ...productionPorts()]; }
  for (let port = first; port < first + 200; port++) {
    if (avoid.includes(port)) continue;
    try { Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true); return port; } catch { /* 쓰는 중이거나 예약된 포트 */ }
  }
  throw new RelayError("STORAGE_ERROR", "데이터 서비스가 쓸 포트를 찾지 못했습니다.", 5, 503);
}

/** 묶어 둔 스키마 SQL을 푼다. 내용이 이름에 들어가므로 이미 풀었으면 그대로 쓴다. */
function migrationsFolder(dataDirectory: string): string {
  const digest = createHash("sha256").update(JSON.stringify(MIGRATION_FILES)).digest("hex").slice(0, 16);
  const folder = path.join(localDirectory(dataDirectory), `schema-${digest}`);
  if (!existsSync(path.join(folder, ".ready"))) {
    for (const [name, text] of Object.entries(MIGRATION_FILES)) { const file = path.join(folder, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); }
    writeFileSync(path.join(folder, ".ready"), "");
  }
  return folder;
}

const server = () => import("@relay/server/local");
const serviceOptions = (access: DatabaseAccess, port: number, retentionDays: number, holidayApiKey?: string) => ({ databaseUrl: access.databaseUrl, port, build: buildName(), retentionDays, holidayApiKey: holidayApiKey ?? null,
  environment: environment().kind, headers: { [ENVIRONMENT_HEADER]: environmentLabel(), [STARTED_HEADER]: String(startedAt) },
  stagingAllow: (["push", "external"] as const).filter((name) => trial()?.on.includes(name)) });

export interface SetupInput { runtime: LocalRuntime; databaseUrl?: string; migratorUrl?: string; archive?: string; retentionDays?: number; log?: (line: string) => void }

/**
 * 저장소를 준비한다(설정은 아직 바꾸지 않는다). 여러 번 불러도 된다: 있는 클러스터와 DB를 그대로 쓰고 계정·토큰만 맞춘다.
 * existing은 사용자가 준 DB가 비어 있거나 이미 Relay의 것일 때만 쓴다.
 */
export async function setupLocal(dataDirectory: string, input: SetupInput): Promise<LocalService> {
  mkdirSync(localDirectory(dataDirectory), { recursive: true, mode: 0o700 });
  const { database, service } = files(dataDirectory);
  const before = existsSync(database) ? readAccess(dataDirectory) : null;
  if (before && before.runtime !== input.runtime) throw new RelayError("INVALID_CONFIG", `이 PC는 이미 ${before.runtime} 방식으로 준비했습니다. 다른 방식으로 바꾸려면 relay storage plan으로 옮기세요.`);
  const local = await server();
  let access: DatabaseAccess;
  if (input.runtime === "managed") {
    if (!managedSupported()) throw new RelayError("INVALID_CONFIG", "이 PC에서는 관리형 PostgreSQL을 쓸 수 없습니다. --database-url-env로 직접 설치한 PostgreSQL을 연결하세요.");
    await installManaged(dataDirectory, { archive: input.archive, log: input.log });
    const secret = () => randomBytes(24).toString("base64url");
    const port = before?.databasePort ?? availablePort(7476, [7475]);
    const adminPassword = before?.adminPassword ?? secret(), migratorPassword = secret(), appPassword = secret();
    if (!managedExists(dataDirectory)) { input.log?.("전용 데이터 폴더를 만드는 중…"); await initManaged(dataDirectory, adminPassword, port); }
    else if (!before?.adminPassword) throw new RelayError("INVALID_CONFIG", "PostgreSQL 데이터 폴더는 있는데 접속 정보(local/database.json)가 없습니다. 자동으로 덮어쓰지 않습니다. 백업에서 파일을 되살리세요.");
    const address = (user: string, password: string, name: string) => `postgres://${user}:${password}@127.0.0.1:${port}/${name}`;
    access = { schemaVersion: 1, runtime: "managed", databaseUrl: address("relay_app", appPassword, "relay"), migratorUrl: address("relay_migrator", migratorPassword, "relay"), role: "relay_app", adminPassword, databasePort: port };
    // 관리자 비밀번호를 먼저 남긴다. 다음 단계에서 멈춰도 만들어 둔 클러스터에 다시 들어갈 수 있다.
    writeJson(database, access);
    await startManaged(dataDirectory);
    await local.createLocalDatabase(address(managedAdmin, adminPassword, "postgres"), { database: "relay", migrator: "relay_migrator", app: "relay_app", migratorPassword, appPassword });
  } else {
    if (isStaging()) throw new RelayError("ENVIRONMENT_MISMATCH", "시험 환경은 따로 띄우는 관리형 PostgreSQL만 씁니다. 다른 DB의 주소는 받지 않습니다.", 2, 409);
    const databaseUrl = input.databaseUrl ?? before?.databaseUrl, migratorUrl = input.migratorUrl ?? (input.databaseUrl ? undefined : before?.migratorUrl) ?? databaseUrl;
    if (!databaseUrl || !migratorUrl) throw new RelayError("INVALID_ARGUMENT", "PostgreSQL 주소가 필요합니다. 주소를 담은 환경 변수의 이름을 --database-url-env로 주세요.");
    let state: Awaited<ReturnType<typeof local.inspectDatabase>>, app: URL, owner: URL;
    try { app = new URL(databaseUrl); owner = new URL(migratorUrl); } catch { throw new RelayError("INVALID_ARGUMENT", "PostgreSQL 주소 형식을 확인하세요(postgres://계정:비밀번호@호스트:포트/DB)."); }
    try { state = await local.inspectDatabase(migratorUrl); await local.inspectDatabase(databaseUrl); }
    catch (error) { throw new RelayError("STORAGE_ERROR", `PostgreSQL에 연결하지 못했습니다: ${safeReason(error)}`, 5, 503); }
    if (state.version < 160_000) throw new RelayError("INVALID_CONFIG", `PostgreSQL 16 이상이 필요합니다(연결한 서버: ${Math.floor(state.version / 10_000)}).`);
    if (state.encoding !== "UTF8") throw new RelayError("INVALID_CONFIG", `DB의 문자 인코딩이 UTF8이어야 합니다(연결한 DB: ${state.encoding}).`);
    if (!state.empty && !state.relay) throw new RelayError("INVALID_CONFIG", "연결한 DB에 Relay가 만들지 않은 테이블이 있습니다. Relay 전용으로 빈 DB를 만들어 주세요.");
    access = { schemaVersion: 1, runtime: "existing", databaseUrl, migratorUrl, role: app.username !== owner.username ? decodeURIComponent(app.username) : null };
    writeJson(database, access);
  }
  input.log?.("스키마를 준비하는 중…");
  await migrateAccess(dataDirectory, access);
  const known = existsSync(service) ? readLocalService(dataDirectory) : null;
  const port = known?.port ?? availablePort(7475, access.databasePort ? [access.databasePort] : []);
  // 앞서 낸 토큰을 폐기하므로, 그 토큰으로 떠 있는 서비스가 있으면 먼저 내린다(새로 켤 때 같은 DB를 이어 쓴다).
  if (known) await stopServer(`http://127.0.0.1:${known.port}`, known.port).catch((error) => { if ((error as RelayError).code === "ENVIRONMENT_MISMATCH") throw error; });
  const deviceName = known?.deviceName || hostname() || "PC";
  const identity = await local.identifyLocal({ ...serviceOptions(access, port, input.retentionDays ?? 30), deviceName, platform: process.platform, ...(known ? { deviceId: known.deviceId } : {}) });
  const result: LocalService = { schemaVersion: 1, port, ...identity, deviceName, runtime: access.runtime };
  writeJson(service, result);
  return result;
}

/** DB 드라이버의 오류에는 주소와 계정이 섞일 수 있다. 종류만 알린다. */
function safeReason(error: unknown): string {
  const code = (error as { code?: string }).code ?? "";
  return ({ ECONNREFUSED: "서버가 응답하지 않습니다", ENOTFOUND: "호스트를 찾을 수 없습니다", "28P01": "비밀번호가 맞지 않습니다", "28000": "계정이 허용되지 않습니다", "3D000": "DB가 없습니다", ETIMEDOUT: "시간이 지났습니다" } as Record<string, string>)[code] ?? (code || "알 수 없는 오류");
}

async function migrateAccess(dataDirectory: string, access: DatabaseAccess) {
  const local = await server();
  try {
    // 스키마를 바꾸기 전에 이 DB가 같은 환경의 것인지 본다.
    await local.claimDatabase(access.migratorUrl, environment().kind, environment().mark?.id);
    await local.migrateLocal(access.migratorUrl, migrationsFolder(dataDirectory));
    if (access.role) await local.grantLocal(access.migratorUrl, access.role);
  } catch (error) { if (error instanceof RelayError) throw error; throw new RelayError("SCHEMA_MISMATCH", `PostgreSQL의 스키마를 준비하지 못했습니다: ${safeReason((error as { cause?: unknown }).cause ?? error)}`, 5, 503); }
}

/** `relay storage serve`: 이 프로세스가 데이터 서비스가 된다. 끝날 때까지 돌아오지 않는다. */
export async function serveLocal(dataDirectory: string, options: { retentionDays: number; holidayApiKey?: string }) {
  const service = readLocalService(dataDirectory);
  if (!service) throw new RelayError("INVALID_CONFIG", "먼저 relay storage setup을 실행하세요.");
  const access = readAccess(dataDirectory);
  if (access.runtime === "managed") await startManaged(dataDirectory);
  await migrateAccess(dataDirectory, access);
  const running = await (await server()).startLocalService({ ...serviceOptions(access, service.port, options.retentionDays, options.holidayApiKey), log: false });
  await new Promise<void>((resolve) => { for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => resolve()); });
  await running.close();
}

const address = (service: LocalService) => `http://127.0.0.1:${service.port}`;

/** 서비스에 인증해 정체를 확인한다. 그 포트에 다른 저장소의 서비스가 떠 있으면 쓰지 않는다. */
async function identify(service: LocalService): Promise<StorageInfo> {
  const response = await fetch(`${address(service)}/api/v1/storage`, { headers: { Authorization: `Bearer ${service.token}`, "X-Relay-Device": service.deviceId }, signal: AbortSignal.timeout(5_000), redirect: "manual" });
  if (!response.ok) throw new RelayError("STORAGE_ERROR", `데이터 서비스가 이 PC의 토큰을 받지 않습니다(HTTP ${response.status}). relay storage setup을 다시 실행하세요.`, 5, 503);
  const info = await response.json() as StorageInfo;
  if (info.backendId !== service.backendId) throw new RelayError("STORAGE_ERROR", "데이터 서비스가 다른 DB에 연결돼 있습니다. 기록이 갈라지지 않도록 멈췄습니다.", 5, 503);
  return info;
}

async function runningBuild(service: LocalService): Promise<string> {
  const body = await (await fetch(`${address(service)}/api/v1/health`, { signal: AbortSignal.timeout(5_000) })).json() as { appVersion?: string; build?: string };
  return `${body.appVersion}+${body.build}`;
}

/**
 * 데이터 서비스가 떠 있게 한다. 없으면 이 PC의 다른 relay가 그랬듯 분리된 프로세스로 켜고 준비될 때까지 기다린다.
 * upgrade면 다른 빌드로 떠 있는 서비스를 새 실행 파일로 바꿔 켠다(화면 서버를 켤 때).
 */
export async function ensureLocal(dataDirectory: string, options: { upgrade?: boolean; timeoutMs?: number } = {}): Promise<StorageInfo> {
  const service = readLocalService(dataDirectory);
  if (!service) throw new RelayError("INVALID_CONFIG", "이 PC의 데이터 서비스를 아직 준비하지 않았습니다. relay storage setup을 실행하세요.");
  let found = await probe(address(service), 3_000);
  // 다른 환경의 서비스면 토큰을 보내기도, 끄기도 전에 멈춘다.
  checkSameEnvironment(found, service.port);
  if (found.kind === "relay" && options.upgrade && (await runningBuild(service).catch(() => "")) !== `${version}+${buildName()}`) {
    await stopServer(address(service), service.port);
    found = { kind: "none" };
  }
  if (found.kind === "foreign" || found.kind === "legacy") throw new RelayError("PORT_IN_USE", `데이터 서비스의 포트(${service.port})를 다른 프로그램이 쓰고 있습니다. 그 프로그램은 건드리지 않았습니다.`, 6, 500);
  if (found.kind === "none") {
    try { await startDetached(address(service), ["--data-dir", dataDirectory, "storage", "serve"], options.timeoutMs ?? 90_000); }
    catch (error) {
      // 동시에 켠 다른 프로세스가 먼저 포트를 잡았으면 그것을 쓴다.
      const deadline = Date.now() + 15_000;
      for (;;) {
        const other = await probe(address(service), 1_000);
        checkSameEnvironment(other, service.port);
        if (other.kind === "relay") break;
        if (Date.now() > deadline) throw new RelayError("STORAGE_ERROR", `데이터 서비스를 켜지 못했습니다. ${(error as Error).message.includes("예약") ? (error as Error).message : "relay storage serve를 직접 실행해 까닭을 확인하세요."}`, 5, 503);
        await Bun.sleep(300);
      }
    }
  }
  return identify(service);
}

/** 데이터 서비스를 내린다. 관리형 PostgreSQL은 database가 참일 때만 끄고, 사용자가 준 서버는 건드리지 않는다. */
export async function stopLocal(dataDirectory: string, options: { database?: boolean } = {}): Promise<{ stopped: boolean }> {
  const service = readLocalService(dataDirectory);
  const stopped = service ? await stopServer(address(service), service.port) : null;
  if (options.database && service?.runtime === "managed") await stopManaged(dataDirectory);
  return { stopped: Boolean(stopped) };
}

export async function localStatus(dataDirectory: string) {
  const service = readLocalService(dataDirectory);
  if (!service) return null;
  const found = await probe(address(service), 3_000);
  let info: StorageInfo | null = null, problem: string | null = null;
  if (found.kind === "relay") try { checkSameEnvironment(found, service.port); info = await identify(service); } catch (error) { problem = (error as Error).message; }
  return { port: service.port, runtime: service.runtime, running: found.kind === "relay", backendId: service.backendId, build: found.kind === "relay" ? await runningBuild(service).catch(() => null) : null, migrations: info?.migrations ?? null, bindings: info?.bindings ?? [], problem };
}
