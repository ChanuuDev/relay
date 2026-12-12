import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RelayError } from "../errors";

/*
 * 자료를 어디에 두는지. 일반 자료(세션·메모·업무·블루프린트·계산)와 채팅을 따로 정한다.
 * storage가 없는 설정은 이관 전의 방식이다: 일반 자료는 mode를 따르고 채팅과 봇은 이 PC의 relay.db(SQLite)에 둔다.
 */

export const STORAGE_PLACES = ["pc-postgres", "central-postgres"] as const;
export type StoragePlace = (typeof STORAGE_PLACES)[number];
export const LOCAL_RUNTIMES = ["managed", "existing"] as const;
/** managed: Relay가 전용 PostgreSQL을 내려받아 띄운다. existing: 사용자가 준 전용 DB에 연결한다(서버를 켜고 끄지 않는다). */
export type LocalRuntime = (typeof LOCAL_RUNTIMES)[number];

export interface StorageProfile {
  profileVersion: 1;
  general: StoragePlace;
  chat: StoragePlace;
  /** 이 설정의 이름표. DB의 식별자가 아니다(DB마다 backendId가 따로 있다). */
  storeId: string;
  /** 저장 위치를 바꿀 때마다 오른다. 앞 세대의 늦은 쓰기를 막는 데 쓴다. */
  epoch: number;
  localRuntime?: LocalRuntime;
}

const bad = (message: string): never => { throw new RelayError("INVALID_CONFIG", message); };
const STORE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/;
export const usesPc = (profile: StorageProfile) => profile.general === "pc-postgres" || profile.chat === "pc-postgres";

export function parseStorage(value: unknown, mode: unknown): StorageProfile {
  if (!value || Array.isArray(value) || typeof value !== "object") bad("config.json의 storage는 객체여야 합니다.");
  const raw = value as Record<string, unknown>;
  const unknown = Object.keys(raw).find((key) => !["profileVersion", "general", "chat", "storeId", "epoch", "localRuntime"].includes(key));
  if (unknown) bad(`storage에 허용하지 않는 키가 있습니다: ${unknown}`);
  if (raw.profileVersion !== 1) bad("storage.profileVersion은 1이어야 합니다. Relay를 새 버전으로 바꾸세요.");
  for (const key of ["general", "chat"] as const) if (!(STORAGE_PLACES as readonly unknown[]).includes(raw[key])) bad(`storage.${key}은(는) ${STORAGE_PLACES.join("·")} 가운데 하나여야 합니다.`);
  if (typeof raw.storeId !== "string" || !STORE_ID.test(raw.storeId)) bad("storage.storeId 형식을 확인하세요.");
  if (typeof raw.epoch !== "number" || !Number.isSafeInteger(raw.epoch) || raw.epoch < 1) bad("storage.epoch는 1 이상의 정수여야 합니다.");
  const profile = { profileVersion: 1, general: raw.general, chat: raw.chat, storeId: raw.storeId, epoch: raw.epoch } as StorageProfile;
  // 일반 자료의 위치는 mode와 같은 뜻이어야 한다. 이 PC에만 두면서 채팅만 중앙에 두는 조합은 아직 받지 않는다.
  if (mode === "remote" ? profile.general !== "central-postgres" : profile.general !== "pc-postgres") bad("storage.general이 mode와 맞지 않습니다. local은 pc-postgres, remote는 central-postgres입니다.");
  if (mode !== "remote" && profile.chat !== "pc-postgres") bad("이 PC에 저장하는 모드에서는 채팅도 pc-postgres여야 합니다.");
  if (raw.localRuntime !== undefined) {
    if (!(LOCAL_RUNTIMES as readonly unknown[]).includes(raw.localRuntime)) bad(`storage.localRuntime은 ${LOCAL_RUNTIMES.join("·")} 가운데 하나여야 합니다.`);
    profile.localRuntime = raw.localRuntime as LocalRuntime;
  }
  if (usesPc(profile) !== Boolean(profile.localRuntime)) bad("storage.localRuntime은 이 PC의 PostgreSQL을 쓸 때만, 그때는 반드시 적습니다.");
  return profile;
}

export const newStoreId = () => `store_${randomUUID()}`;

/** 이 PC의 데이터 서비스에 관한 파일이 모이는 자리. 비밀이 들어 있어 사용자만 읽는다. */
export const localDirectory = (dataDirectory: string) => path.join(dataDirectory, "local");

/**
 * 데이터 서비스에 닿는 방법. token은 이 서비스만 아는 값이며 DB 비밀번호가 아니다.
 * DB 접속 정보는 서비스 프로세스만 읽는 database.json에 따로 둔다.
 */
export interface LocalService { schemaVersion: 1; port: number; token: string; deviceId: string; deviceName: string; backendId: string; runtime: LocalRuntime }

export function readLocalService(dataDirectory: string): LocalService | null {
  let value: Partial<LocalService>;
  try { value = JSON.parse(readFileSync(path.join(localDirectory(dataDirectory), "service.json"), "utf8")) as Partial<LocalService>; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new RelayError("INVALID_CONFIG", "이 PC의 데이터 서비스 설정(local/service.json)을 읽을 수 없습니다.");
  }
  if (value?.schemaVersion !== 1 || typeof value.token !== "string" || !value.token || typeof value.deviceId !== "string" || typeof value.backendId !== "string" ||
    typeof value.port !== "number" || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 || !(LOCAL_RUNTIMES as readonly unknown[]).includes(value.runtime)) {
    throw new RelayError("INVALID_CONFIG", "이 PC의 데이터 서비스 설정(local/service.json)이 올바르지 않습니다.");
  }
  return { ...(value as LocalService), deviceName: typeof value.deviceName === "string" ? value.deviceName : "" };
}

/** 임시 파일에 쓴 뒤 바꿔 넣는다. 다른 프로세스가 읽는 중이면 잠깐씩 기다렸다 다시 한다(Windows). */
export function writeJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  for (let turn = 0; ; turn++) {
    try { renameSync(temp, file); return; }
    catch (error) {
      if (turn >= 20 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) { rmSync(temp, { force: true }); throw error; }
      Bun.sleepSync(15);
    }
  }
}

/**
 * 저장 위치를 옮긴 폴더라는 표시. 설정에서 storage가 사라져도(옛 앱이 설정을 다시 쓴 경우 등) 예전 SQLite를 다시 열어
 * 기록이 두 곳으로 갈라지는 일을 막는다. 되돌리기(rollback)만 이 표시를 지운다.
 */
/** profile은 설정에서 storage가 사라졌을 때 되살릴 값이다(비밀은 없다). */
export interface StorageMarker { schemaVersion: 1; storeId: string; epoch: number; at: string; profile?: StorageProfile }
const markerFile = (dataDirectory: string) => path.join(dataDirectory, "storage.json");
export function readMarker(dataDirectory: string): StorageMarker | null {
  if (!existsSync(markerFile(dataDirectory))) return null;
  try { return JSON.parse(readFileSync(markerFile(dataDirectory), "utf8")) as StorageMarker; }
  catch { throw new RelayError("INVALID_CONFIG", "저장 위치 표시(storage.json)를 읽을 수 없습니다."); }
}
export const writeMarker = (dataDirectory: string, profile: StorageProfile) => writeJson(markerFile(dataDirectory), { schemaVersion: 1, storeId: profile.storeId, epoch: profile.epoch, at: new Date().toISOString(), profile } satisfies StorageMarker);
export const clearMarker = (dataDirectory: string) => rmSync(markerFile(dataDirectory), { force: true });

/** 설정의 storage만 바꾼다. 다른 키는 그대로 둔다. null이면 뺀다. */
export function writeStorage(dataDirectory: string, profile: StorageProfile | null, mode?: "local" | "remote") {
  const file = path.join(dataDirectory, "config.json");
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> : { schemaVersion: 2, webHost: "127.0.0.1" };
  if (mode) raw.mode = mode;
  if (profile) raw.storage = profile; else delete raw.storage;
  writeJson(file, raw);
}
