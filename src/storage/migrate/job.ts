import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { StorageDomain, TransferFingerprint, TransferManifest, TransferOptions, TransferReport } from "@relay/core";
import type { Config } from "../../config";
import { invalid, RelayError } from "../../errors";
import { localDirectory, newStoreId, readLocalService, writeJson, type StoragePlace, type StorageProfile } from "../profile";

/** 옮기기 작업 하나의 기록(`local/migrate/<ID>/job.json`). 내용·주소·토큰은 담지 않는다. 어느 단계에서 멈춰도 이 파일을 보고 이어 간다. */
export type Place = StoragePlace | "legacy-sqlite";
export type HeldRow = { entity: string; id: string; reason: string };
export type Snapshot = { digest: string; at: string; manifest: TransferManifest; held: HeldRow[]; blockers: string[]; bytes: number; sqliteVersion: number | null };
export type MoveJob = {
  schemaVersion: 1; id: string; createdAt: string; updatedAt: string;
  /** planned → copied → verified → cutting → done. 되돌렸으면 rolled-back, 그만뒀으면 aborted다. */
  stage: "planned" | "copied" | "verified" | "cutting" | "done" | "rolled-back" | "aborted";
  scope: "all" | "chat"; domains: StorageDomain[]; from: Record<StorageDomain, Place>; to: StoragePlace;
  /** 전환한 뒤의 저장 프로필. 시작할 때 정해 두어, 멈췄다 이어 가도 같은 세대를 쓴다. */
  next: StorageProfile;
  /** 시작할 때의 설정. 그 사이에 저장 위치가 바뀌었으면 이어 가지 않는다. */
  previous: { mode: "local" | "remote"; profile: StorageProfile | null };
  options: TransferOptions; snapshot: Snapshot | null; server: string | null;
  /** 이 작업이 이미 한 번 반영한 적이 있다. 전환에 실패한 뒤 원본에서 더 쓴 것을 다시 반영할 때 앞서 넣은 것을 바꿔도 된다. */
  promoted: boolean; report: TransferReport | null;
  result: { profile: StorageProfile; at: string; fingerprint: TransferFingerprint["entities"] } | null;
  /** 전환하느라 내린 화면 서버의 포트. 다시 켜면 비운다. */
  web: number | null;
};

export const JOB = /^mig_[a-f0-9]{12}$/;
const root = (dataDirectory: string) => path.join(localDirectory(dataDirectory), "migrate");
export const jobFolder = (dataDirectory: string, id: string) => path.join(root(dataDirectory), JOB.test(id) ? id : invalid("작업 ID가 올바르지 않습니다. `relay storage status`로 확인하세요."));
export const rowsFile = (dataDirectory: string, id: string, entity: string) => path.join(jobFolder(dataDirectory, id), "rows", `${entity}.jsonl`);
export const copyFile = (dataDirectory: string, id: string) => path.join(jobFolder(dataDirectory, id), "snapshot.db");

export const newJobId = () => `mig_${randomBytes(6).toString("hex")}`;

export function readJob(dataDirectory: string, id: string): MoveJob {
  let job: MoveJob;
  try { job = JSON.parse(readFileSync(path.join(jobFolder(dataDirectory, id), "job.json"), "utf8")) as MoveJob; }
  catch (error) {
    if (error instanceof RelayError) throw error;
    throw new RelayError("NOT_FOUND", `옮기기 작업을 찾을 수 없습니다: ${id}`, 3, 404);
  }
  if (job.schemaVersion !== 1) throw new RelayError("INVALID_CONFIG", "다른 버전의 Relay가 만든 작업입니다. 새로 시작하세요.");
  return job;
}
export function saveJob(dataDirectory: string, job: MoveJob, patch: Partial<MoveJob> = {}): MoveJob {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  mkdirSync(jobFolder(dataDirectory, job.id), { recursive: true, mode: 0o700 });
  writeJson(path.join(jobFolder(dataDirectory, job.id), "job.json"), job);
  return job;
}
export function listJobs(dataDirectory: string): MoveJob[] {
  if (!existsSync(root(dataDirectory))) return [];
  return readdirSync(root(dataDirectory)).filter((name) => JOB.test(name)).flatMap((name) => { try { return [readJob(dataDirectory, name)]; } catch { return []; } }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
/** 기록의 사본을 지운다. 작업이 무엇을 했는지는 남는다. */
export function dropCopies(dataDirectory: string, id: string) {
  for (const name of ["rows", "snapshot.db", "snapshot.db-wal", "snapshot.db-shm"]) rmSync(path.join(jobFolder(dataDirectory, id), name), { recursive: true, force: true });
}

// ── 어디에서 어디로 ─────────────────────────────────────

export const placesOf = (config: Config): Record<StorageDomain, Place> => ({
  general: config.storage?.general ?? (config.mode === "remote" ? "central-postgres" : "legacy-sqlite"),
  chat: config.storage?.chat ?? "legacy-sqlite",
});

/** 옮길 범위와 옮긴 뒤의 설정. 받을 수 없는 조합은 까닭과 함께 거절한다. */
export function planMove(config: Config, to: StoragePlace, scope: "all" | "chat"): Pick<MoveJob, "domains" | "from" | "next"> {
  const from = placesOf(config);
  if (scope === "chat" && from.general === "legacy-sqlite") invalid("일반 자료가 아직 relay.db에 있습니다. --scope all로 함께 옮기세요.");
  if (scope === "chat" && from.general === "pc-postgres" && to === "central-postgres") invalid("일반 자료를 이 PC에 두면서 채팅만 중앙에 둘 수는 없습니다. --scope all로 함께 옮기세요.");
  const general = scope === "all" ? to : from.general as StoragePlace, next = { general, chat: to };
  const domains = (["general", "chat"] as const).filter((domain) => from[domain] !== next[domain]);
  if (!domains.length) invalid("이미 그곳에 저장하고 있습니다.");
  const service = general === "pc-postgres" || to === "pc-postgres" ? readLocalService(config.dataDirectory) : null;
  if ((general === "pc-postgres" || to === "pc-postgres") && !service) throw new RelayError("INVALID_CONFIG", "먼저 relay storage setup으로 이 PC의 저장소를 준비하세요.");
  return { domains, from, next: { profileVersion: 1, ...next, storeId: config.storage?.storeId ?? newStoreId(), epoch: (config.storage?.epoch ?? 0) + 1, ...(service ? { localRuntime: service.runtime } : {}) } };
}
