import { existsSync } from "node:fs";
import type { Command } from "commander";
import { loadConfig, type Config } from "../config";
import { invalid, RelayError } from "../errors";
import { ensureLocal, localStatus, serveLocal, setupLocal, stopLocal } from "./local-runtime";
import { MANAGED_VERSION } from "./managed-postgres";
import { newStoreId, readMarker, usesPc, writeMarker, writeStorage, type StoragePlace, type StorageProfile } from "./profile";
import { legacyHasData } from "./legacy";
import { readFreeze } from "./freeze";
import { describeJob, jobLine, migrateCommands } from "./migrate/cli";
import { listJobs, readJob } from "./migrate/job";

// `relay storage`: 기록을 어디에 두는지 준비하고 바꾼다. 접속 정보는 명령 인자로 받지 않고(셸 기록에 남는다) 환경 변수의 이름으로 받는다.

export const PLACE: Record<string, string> = { "pc-postgres": "이 PC의 PostgreSQL", "central-postgres": "중앙 서버의 PostgreSQL", "legacy-sqlite": "이 PC의 relay.db(SQLite)" };

export function fromEnv(name: string | undefined, option: string): string | undefined {
  if (name === undefined) return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) invalid(`${option}에는 주소가 아니라 주소를 담은 환경 변수의 이름을 적습니다.`);
  const value = process.env[name]?.trim();
  if (!value) invalid(`환경 변수 ${name}이(가) 비어 있습니다.`);
  return value;
}

export async function storageStatus(config: Config) {
  const profile = config.storage;
  return {
    schemaVersion: 1 as const,
    general: profile?.general ?? (config.mode === "remote" ? "central-postgres" : "legacy-sqlite"),
    chat: profile?.chat ?? "legacy-sqlite",
    storeId: profile?.storeId ?? null, epoch: profile?.epoch ?? null, localRuntime: profile?.localRuntime ?? null,
    local: await localStatus(config.dataDirectory), marker: readMarker(config.dataDirectory),
    legacyDatabase: existsSync(config.databasePath), frozen: readFreeze(config.dataDirectory)?.job ?? null,
    jobs: listJobs(config.dataDirectory).map((job) => ({ id: job.id, createdAt: job.createdAt, stage: job.stage, domains: job.domains, from: job.from, to: job.to })),
  };
}

export function storageCommands(program: Command): Command {
  const storage = program.command("storage").description("기록을 두는 곳(이 PC의 PostgreSQL·중앙 서버) 준비·확인·옮기기");
  const open = (command: Command, lenient = false) => loadConfig(command.optsWithGlobals().dataDir, undefined, { lenient });
  const json = (command: Command) => Boolean(command.optsWithGlobals().json);
  const print = (command: Command, value: unknown, text: string) => void process.stdout.write(json(command) ? `${JSON.stringify(value)}\n` : `${text}\n`);

  storage.command("setup").description("이 PC에 PostgreSQL 저장소를 준비합니다. 기록을 옮기거나 설정을 바꾸지는 않습니다")
    .option("--managed", `Relay 전용 PostgreSQL ${MANAGED_VERSION}을 받아 저장소 폴더 안에 둡니다(기본)`)
    .option("--database-url-env <이름>", "이미 설치한 PostgreSQL의 전용 DB 주소를 담은 환경 변수 이름")
    .option("--migrator-url-env <이름>", "테이블을 만드는 계정이 따로 있을 때 그 주소를 담은 환경 변수 이름")
    .option("--archive <파일>", "인터넷이 없을 때: 미리 받아 둔 PostgreSQL 배포물")
    .action(async (options: { managed?: boolean; databaseUrlEnv?: string; migratorUrlEnv?: string; archive?: string }, command: Command) => {
      if (options.managed && options.databaseUrlEnv) invalid("--managed와 --database-url-env는 함께 쓸 수 없습니다.");
      const config = open(command, true);
      const service = await setupLocal(config.dataDirectory, { runtime: options.databaseUrlEnv ? "existing" : "managed", archive: options.archive, retentionDays: config.retentionDays,
        databaseUrl: fromEnv(options.databaseUrlEnv, "--database-url-env"), migratorUrl: fromEnv(options.migratorUrlEnv, "--migrator-url-env"), log: (line) => process.stderr.write(`${line}\n`) });
      await ensureLocal(config.dataDirectory, { upgrade: true });
      const next = config.storage ? "" : legacyHasData(config).length ? "\n다음: relay storage plan --to pc-postgres 로 옮길 내용을 확인하세요." : "\n다음: 옮길 기록이 없으면 relay storage activate 로 바로 쓸 수 있습니다.";
      print(command, { schemaVersion: 1, ready: true, runtime: service.runtime, port: service.port, backendId: service.backendId }, `이 PC의 데이터 서비스를 준비했습니다(127.0.0.1:${service.port}).${next}`);
    });

  storage.command("serve", { hidden: true }).description("(내부) 이 PC의 데이터 서비스로 실행")
    .action(async (_options, command: Command) => {
      const config = open(command, true);
      await serveLocal(config.dataDirectory, { retentionDays: config.retentionDays, holidayApiKey: config.holidayApiKey });
    });

  storage.command("start").description("이 PC의 데이터 서비스를 켭니다(필요할 때 저절로 켜지므로 보통은 쓰지 않습니다)")
    .action(async (_options, command: Command) => { const info = await ensureLocal(open(command, true).dataDirectory, { upgrade: true }); print(command, info, "데이터 서비스가 실행 중입니다."); });

  storage.command("stop").description("이 PC의 데이터 서비스를 끕니다").option("--database", "Relay가 관리하는 PostgreSQL도 끕니다")
    .action(async (options: { database?: boolean }, command: Command) => { const result = await stopLocal(open(command, true).dataDirectory, options); print(command, { schemaVersion: 1, ...result }, result.stopped ? "데이터 서비스를 껐습니다." : "실행 중인 데이터 서비스가 없습니다."); });

  storage.command("activate").description("옮길 기록이 없는 새 저장소에서 PostgreSQL을 바로 쓰기 시작합니다")
    .option("--chat <위치>", "채팅을 둘 곳: pc-postgres | central-postgres (기본: 일반 자료와 같은 곳)")
    .action(async (options: { chat?: string }, command: Command) => {
      const config = open(command, true);
      if (config.storage) throw new RelayError("INVALID_CONFIG", "이미 저장 위치를 정했습니다. 바꾸려면 relay storage plan을 쓰세요.");
      const left = legacyHasData(config, config.mode === "remote" ? "chat" : "all");
      if (left.length) throw new RelayError("INVALID_CONFIG", `relay.db에 아직 옮기지 않은 기록이 있습니다(${left.map((item) => `${item.table} ${item.count}`).join(", ")}). relay storage plan으로 먼저 옮기세요.`);
      const general: StoragePlace = config.mode === "remote" ? "central-postgres" : "pc-postgres";
      const chat = (options.chat ?? general) as StoragePlace;
      const base = { profileVersion: 1 as const, general, chat, storeId: newStoreId(), epoch: 1 };
      const local = await localStatus(config.dataDirectory);
      if (usesPc(base) && !local) throw new RelayError("INVALID_CONFIG", "먼저 relay storage setup으로 이 PC의 저장소를 준비하세요.");
      const profile: StorageProfile = { ...base, ...(usesPc(base) ? { localRuntime: local!.runtime } : {}) };
      writeStorage(config.dataDirectory, profile, config.mode === "remote" ? "remote" : "local");
      try { loadConfig(config.dataDirectory); } catch (error) { writeStorage(config.dataDirectory, null); throw error; }
      writeMarker(config.dataDirectory, profile);
      print(command, { schemaVersion: 1, profile }, `일반 자료: ${PLACE[general]} · 채팅: ${PLACE[chat]}\n실행 중인 화면 서버가 있으면 relay web --reload로 다시 켜세요.`);
    });

  storage.command("status").description("지금 어디에 기록하는지와 데이터 서비스의 상태")
    .option("--job <ID>", "옮기기 작업의 진행 상황")
    .action(async (options: { job?: string }, command: Command) => {
      const config = open(command, true);
      if (options.job) return print(command, ...describeJob(config, readJob(config.dataDirectory, options.job)));
      const status = await storageStatus(config);
      const local = status.local;
      print(command, status, [
        `일반 자료: ${PLACE[status.general]}`, `채팅·봇: ${PLACE[status.chat]}`,
        ...(status.storeId ? [`저장 프로필: ${status.storeId} (${status.epoch}번째 세대)`] : []),
        local ? `데이터 서비스: ${local.running ? "실행 중" : "꺼짐"} · 127.0.0.1:${local.port} · ${local.runtime === "managed" ? "Relay가 관리하는 PostgreSQL" : "직접 설치한 PostgreSQL"}${local.problem ? `\n문제: ${local.problem}` : ""}` : "데이터 서비스: 준비하지 않음",
        ...(status.frozen ? [`주의: 옮기는 중이라 relay.db에 쓸 수 없습니다. relay storage cutover --job ${status.frozen}로 이어 가거나 --abort로 그만두세요.`] : []),
        ...(status.jobs.length ? ["옮기기 작업(자세히: relay storage status --job <ID>)", ...listJobs(config.dataDirectory).slice(0, 5).map(jobLine)] : []),
        ...(status.marker && !status.storeId ? ["주의: 기록을 옮긴 폴더인데 설정에 저장 위치가 없습니다. relay storage repair로 되살리세요."] : []),
      ].join("\n"));
    });

  storage.command("repair").description("옮긴 뒤 설정에서 사라진 저장 위치를 되살립니다")
    .action(async (_options, command: Command) => {
      const config = open(command, true), marker = readMarker(config.dataDirectory);
      if (config.storage) return print(command, { schemaVersion: 1, repaired: false }, "설정에 저장 위치가 이미 있습니다.");
      if (!marker?.profile) throw new RelayError("INVALID_CONFIG", "되살릴 저장 위치 기록이 없습니다.");
      writeStorage(config.dataDirectory, marker.profile);
      loadConfig(config.dataDirectory);
      print(command, { schemaVersion: 1, repaired: true, profile: marker.profile }, "설정에 저장 위치를 되살렸습니다. 실행 중인 화면 서버는 relay web --reload로 다시 켜세요.");
    });
  migrateCommands(storage);
  return storage;
}
