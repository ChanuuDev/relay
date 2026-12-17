import { existsSync, readFileSync, renameSync, statfsSync, statSync } from "node:fs";
import path from "node:path";
import type { StorageDomain, StorageInfo, TransferFingerprint, TransferJob, TransferOptions } from "@relay/core";
import { DeviceBotStore } from "../../bots/native/device-store";
import { NativeBotStore, scheduleTime } from "../../bots/native/store";
import { loadConfig, modeOf, remoteUrl, type Config, type RemoteConfig } from "../../config";
import { RelayError } from "../../errors";
import { RemoteClient } from "../../remote/client";
import { runningDataDirectory, startDetached, stopServer } from "../../web/control";
import { freezeLegacy, legacyInUse, readFreeze, thawLegacy } from "../freeze";
import { clearMarker, localDirectory, writeMarker, writeStorage, type StoragePlace, type StorageProfile } from "../profile";
import { copyFile, dropCopies, jobFolder, readJob, saveJob, type MoveJob, type Snapshot } from "./job";
import { batches, buildSnapshot, firstRows, type RowSource } from "./manifest";
import { apiOf, contextOf, PostgresSource, SqliteSource, type StoreApi } from "./source";
import { copySqlite, openCopy } from "./sqlite-reader";

/*
 * 옮기기의 각 단계. 전환은 「원본을 얼린다 → 마지막으로 다시 뜬다 → 확인하고 반영한다 → 설정을 바꾼다 → 새 저장소를 연다」의 순서이며,
 * 설정을 바꾸기 전에 멈추면 원본을 다시 열고, 바꾼 뒤에 멈추면 같은 명령으로 이어 간다. 두 저장소가 함께 쓰기를 받는 때는 없다.
 */

export type Log = (line: string) => void;
const DOMAINS = ["general", "chat"] as const;
const reload = (dataDirectory: string) => loadConfig(dataDirectory, undefined, { lenient: true });
const refuse = (code: string, message: string): never => { throw new RelayError(code, message, 4, 409); };

/** config.json에 적힌 중앙 서버. 지금 이 PC에 저장하는 설정이어도 주소가 남아 있으면 그것을 쓴다. */
export function centralOf(dataDirectory: string): RemoteConfig | null {
  let raw: { remote?: Partial<RemoteConfig> } = {};
  try { raw = JSON.parse(readFileSync(path.join(dataDirectory, "config.json"), "utf8")) as typeof raw; } catch { return null; }
  const remote = raw.remote;
  if (!remote?.url || typeof remote.token !== "string" || !remote.token.trim()) return null;
  return { url: remoteUrl(remote.url), token: remote.token.trim(), deviceId: remote.deviceId ?? null, deviceName: remote.deviceName };
}

const storeAt = (config: Config, place: StoragePlace): StoreApi => apiOf(config, place, centralOf(config.dataDirectory));
const target = (config: Config, job: MoveJob): StoreApi => storeAt(config, job.to);
const fromLegacy = (job: MoveJob) => job.domains.some((domain) => job.from[domain] === "legacy-sqlite");
const serverJob = (job: MoveJob) => `${job.id}-${job.snapshot!.digest.slice(0, 12)}`;

// ── 뜨기·보내기·확인 ───────────────────────────────────

/** 원본을 지금 모습 그대로 떠서 옮길 줄로 바꾼다. 원본은 읽기만 한다. */
export async function takeSnapshot(config: Config, job: MoveJob, log?: Log): Promise<Snapshot> {
  const context = contextOf(config, target(config, job)), sources: Record<StorageDomain, RowSource | null> = { general: null, chat: null };
  let sqliteVersion: number | null = null, close = () => {};
  try {
    if (fromLegacy(job)) {
      saveJob(config.dataDirectory, job); // 작업 폴더를 만든다
      if (existsSync(config.databasePath)) {
        const size = statSync(config.databasePath).size, disk = statfsSync(config.dataDirectory);
        if (disk.bavail * disk.bsize < size * 4) throw new RelayError("STORAGE_ERROR", `디스크의 빈 자리가 모자랍니다. 옮기는 동안 ${Math.ceil(size * 4 / 1024 / 1024)}MB쯤이 필요합니다.`, 5, 503);
      }
      const copy = copyFile(config.dataDirectory, job.id);
      sqliteVersion = copySqlite(config.databasePath, copy).version;
      const db = openCopy(copy);
      close = () => db.close();
      for (const domain of job.domains) if (job.from[domain] === "legacy-sqlite") sources[domain] = new SqliteSource(db, context);
    }
    for (const domain of job.domains) {
      const place = job.from[domain];
      if (place === "legacy-sqlite") continue;
      const api = storeAt(config, place);
      await api.check();
      sources[domain] = new PostgresSource(config, api, context);
    }
    const snapshot = await buildSnapshot(jobFolder(config.dataDirectory, job.id), sources, sqliteVersion, log);
    const waiting = job.domains.includes("general") && job.from.general !== "legacy-sqlite" ? await unsent(config) : 0;
    if (waiting) snapshot.blockers.push(`아직 보내지 못한 쓰기가 ${waiting}건 있습니다. relay outbox flush로 보낸 뒤 다시 하세요.`);
    return snapshot;
  } finally { close(); }
}

/** 원본에 아직 닿지 못하고 이 PC의 대기열에 남은 쓰기. 남겨 두고 옮기면 그 기록이 빠진다. */
async function unsent(config: Config): Promise<number> {
  const client = new RemoteClient(config, 60_000);
  if (!client.list().pending.length) return 0;
  await client.flush().catch(() => undefined);
  return client.list().pending.length;
}

/** 떠 둔 줄을 임시 자리에 올린다. 이미 받은 묶음은 건너뛴다. */
export async function copyRows(config: Config, job: MoveJob, log?: Log): Promise<{ sent: number; skipped: number }> {
  if (!job.snapshot) return refuse("TRANSFER_UNVERIFIED", "먼저 relay storage snapshot으로 원본을 뜨세요.");
  const api = target(config, job), id = serverJob(job), folder = jobFolder(config.dataDirectory, job.id), { manifest, digest } = job.snapshot, result = { sent: 0, skipped: 0 };
  await api.check();
  const opened = await api.request<TransferJob>("/api/v1/storage/transfer/jobs", { id, sourceKind: fromLegacy(job) ? "sqlite" : "postgres", sourceSnapshot: digest, domains: job.domains, mappingVersion: 1, manifest });
  if (opened.stage === "copying") {
    const received = new Set(opened.batches.map((batch) => `${batch.entity} ${batch.from} ${batch.hash}`));
    for (const [entity, total] of Object.entries(manifest.entities)) {
      let done = 0;
      for await (const batch of batches(folder, entity)) {
        if (received.has(`${entity} ${batch.from} ${batch.hash}`)) result.skipped += 1;
        else { await api.request(`/api/v1/storage/transfer/jobs/${id}/batches`, batch); result.sent += 1; }
        done += batch.rows.length;
        if (done < total.count) log?.(`${entity}: ${done}/${total.count}`);
      }
    }
  }
  saveJob(config.dataDirectory, job, { server: id, promoted: job.promoted || opened.stage === "promoted", stage: opened.stage === "copying" ? "copied" : job.stage });
  return result;
}

/** 받은 것이 원본과 같은지, 넣으면 무엇이 달라지는지 실제로 넣어 보고 되돌려 확인한다. */
export async function verifyRows(config: Config, job: MoveJob, options: TransferOptions = job.options): Promise<boolean> {
  if (!job.server || !job.snapshot) return refuse("TRANSFER_UNVERIFIED", "먼저 relay storage copy로 복사하세요.");
  const api = target(config, job);
  let state = await api.request<TransferJob>(`/api/v1/storage/transfer/jobs/${job.server}`);
  // 앞서 반영까지 마친 내용이면 확인도 끝난 것이다.
  if (state.stage !== "promoted") state = await api.request<TransferJob>(`/api/v1/storage/transfer/jobs/${job.server}/verify`, options);
  const ok = state.report?.ok === true && (!job.snapshot.held.length || options.acceptSkips);
  saveJob(config.dataDirectory, job, { options: { replace: options.replace, acceptSkips: options.acceptSkips }, report: state.report, promoted: job.promoted || state.stage === "promoted", stage: ok ? "verified" : "copied" });
  return ok;
}

// ── 얼리기와 화면 서버 ─────────────────────────────────

async function bind(config: Config, domain: StorageDomain, place: StoragePlace, ref: { storeId: string; epoch: number }, state: "prepared" | "active" | "frozen") {
  await storeAt(config, place).request<StorageInfo>("/api/v1/storage/bindings", { domain, storeId: ref.storeId, epoch: ref.epoch, state });
}

/** 원본에 쓰지 못하게 하거나 다시 연다. 프로필을 쓰지 않던 중앙 서버는 얼릴 수 없다(다른 PC도 함께 쓴다). */
async function holdSource(config: Config, job: MoveJob, state: "frozen" | "active") {
  if (fromLegacy(job)) {
    const held = readFreeze(config.dataDirectory);
    if (state === "frozen") {
      if (held && held.job !== job.id) refuse("STORE_FROZEN", `다른 옮기기 작업(${held.job})이 진행 중입니다.`);
      freezeLegacy(config.dataDirectory, job.id);
    } else if (held?.job === job.id) thawLegacy(config.dataDirectory);
  }
  const { profile } = job.previous;
  if (profile) for (const domain of job.domains) { const place = job.from[domain]; if (place !== "legacy-sqlite") await bind(config, domain, place, profile, state); }
}

const webUrl = (config: Config, port = config.webPort) => `http://${config.webHost}:${port}`;

/** 이 저장소를 쓰는 화면 서버를 내린다. 봇의 실행기와 예약도 함께 멈춘다. */
async function pauseWeb(config: Config, job: MoveJob) {
  if (await runningDataDirectory(webUrl(config)) !== config.dataDirectory) return;
  saveJob(config.dataDirectory, job, { web: config.webPort });
  await stopServer(webUrl(config), config.webPort);
}
/** 내렸던 화면 서버를 다시 켠다. 켜지 못해도 옮기기의 결과는 그대로다. */
async function resumeWeb(config: Config, job: MoveJob, log: Log) {
  if (!job.web) return;
  try { await startDetached(webUrl(config, job.web), ["web", "--port", String(job.web), "--data-dir", config.dataDirectory], 60_000); log("화면 서버를 다시 켰습니다."); saveJob(config.dataDirectory, job, { web: null }); }
  catch (error) { log(`화면 서버를 다시 켜지 못했습니다(${(error as Error).message}). relay web --headless로 직접 켜세요.`); }
}

/** 봇과 예약의 원본은 이 PC의 파일이다. 지난 예약은 소급해 돌리지 않고 다음 시각부터 다시 센다. */
function adoptBots(config: Config, job: MoveJob) {
  setAsideBots(config.dataDirectory, job.id); // 예전 방식에서는 쓰지 않던 파일이다. 있으면 앞서 멈춘 전환이 남긴 것이다.
  const db = openCopy(copyFile(config.dataDirectory, job.id));
  try {
    const store = new NativeBotStore(db), now = Date.now();
    const schedules = store.schedules().map((item) => { const nextAt = scheduleTime(item.rule, item.enabled, now); return { ...item, nextAt, enabled: item.enabled && (item.rule.kind === "event" || nextAt !== null) }; });
    return new DeviceBotStore(config.dataDirectory).adopt(store.bots(), schedules);
  } finally { db.close(); }
}
function setAsideBots(dataDirectory: string, id: string) {
  const file = path.join(localDirectory(dataDirectory), "bots.json");
  if (existsSync(file)) renameSync(file, path.join(jobFolder(dataDirectory, id), `bots.${Date.now()}.json`));
}

// ── 전환 ───────────────────────────────────────────────

const sameProfile = (a: StorageProfile | null | undefined, b: StorageProfile | null | undefined) => (a?.storeId ?? null) === (b?.storeId ?? null) && (a?.epoch ?? 0) === (b?.epoch ?? 0);
export const epochOf = (config: Config) => config.storage?.epoch ?? 0;
export const previousOf = (config: Config): MoveJob["previous"] => ({ mode: modeOf(config), profile: config.storage ?? null });
const fingerprintOf = async (config: Config, job: MoveJob) => (await target(config, job).request<TransferFingerprint>(`/api/v1/storage/transfer/fingerprint?domain=${job.domains.join(",")}`)).entities;

/** 확인을 마친 작업만 전환한다. 설정을 바꾼 뒤에 멈춘 작업이면 남은 일만 한다. */
export async function cutover(dataDirectory: string, id: string, expectedEpoch: number, log: Log): Promise<MoveJob> {
  const job = readJob(dataDirectory, id);
  let config = reload(dataDirectory);
  if (job.stage === "done") return job;
  if (job.stage !== "verified" && job.stage !== "cutting") refuse("TRANSFER_UNVERIFIED", "확인(relay storage verify)을 통과한 작업만 전환할 수 있습니다.");
  const next = job.next, switched = job.stage === "cutting" && job.result !== null && sameProfile(config.storage, next);
  if (!switched) {
    if (!sameProfile(config.storage, job.previous.profile) || modeOf(config) !== job.previous.mode) refuse("STALE_STORE", "작업을 시작한 뒤에 저장 위치가 바뀌었습니다. relay storage plan으로 새로 시작하세요.");
    if (expectedEpoch !== epochOf(config)) refuse("STALE_STORE", `지금 세대는 ${epochOf(config)}입니다. --expected-epoch에 이 값을 적으세요.`);
    saveJob(dataDirectory, job, { stage: "cutting" });
    try { await promote(config, job, log); }
    catch (error) {
      // 설정을 바꾸기 전이다. 원본을 다시 열고 하던 대로 쓰게 한다.
      saveJob(dataDirectory, job, { stage: job.report?.ok ? "verified" : "copied", result: null });
      await holdSource(reload(dataDirectory), job, "active").catch((failure: Error) => log(`원본을 다시 열지 못했습니다: ${failure.message}`));
      await resumeWeb(config, job, log);
      throw error;
    }
  }
  // 여기부터는 새 설정이다. 멈추면 같은 명령으로 이어 간다.
  config = reload(dataDirectory);
  writeMarker(dataDirectory, next);
  for (const domain of DOMAINS) await bind(config, domain, next[domain], next, "active");
  thawLegacy(dataDirectory);
  const missing = await samples(config, job).catch((error: Error) => [error.message]);
  if (missing.length) log(`주의: 새 저장소에서 다시 읽지 못한 기록이 있습니다(${missing.join(", ")}). relay storage rollback으로 되돌릴 수 있습니다.`);
  saveJob(dataDirectory, job, { stage: "done" });
  dropCopies(dataDirectory, id);
  await resumeWeb(config, job, log);
  return job;
}

/** 원본을 얼리고 마지막 내용을 새 저장소에 넣은 다음 설정을 바꾼다. 실패하면 설정은 그대로다. */
async function promote(config: Config, job: MoveJob, log: Log) {
  const { dataDirectory } = config, { next } = job;
  log("원본의 쓰기를 멈춥니다.");
  await holdSource(config, job, "frozen");
  await pauseWeb(config, job);
  if (fromLegacy(job) && await legacyInUse(config.databasePath)) refuse("STORE_FROZEN", "다른 프로그램이 relay.db를 아직 열어 두고 있습니다. 다른 포트로 띄운 relay web이나 실행 중인 relay 명령을 닫고 다시 하세요.");
  log("마지막으로 원본을 다시 확인합니다.");
  const last = await takeSnapshot(config, job);
  if (last.blockers.length) refuse("TRANSFER_BLOCKED", last.blockers.join(" "));
  const changed = last.digest !== job.snapshot!.digest;
  saveJob(dataDirectory, job, { snapshot: last });
  if (changed) log("확인한 뒤에 쓴 기록이 있어 다시 복사합니다.");
  await copyRows(config, job, changed ? log : undefined);
  // 앞서 반영까지 갔다가 멈춘 작업이면 그때 넣은 것을 최신 내용으로 바꿔도 된다.
  const ok = await verifyRows(config, job, { ...job.options, replace: job.options.replace || job.promoted });
  saveJob(dataDirectory, job, { stage: "cutting" });
  if (!ok) refuse("TRANSFER_UNVERIFIED", `새 저장소에 그대로 넣을 수 없습니다. ${[...(job.report?.problems ?? []), job.report?.skipped ? `넣지 못하는 기록 ${job.report.skipped}건` : "", last.held.length ? `옮길 수 없는 기록 ${last.held.length}건` : ""].filter(Boolean).join(" · ")} relay storage status --job ${job.id}로 확인하세요.`);
  for (const domain of job.domains) await bind(config, domain, next[domain], next, "prepared");
  log("새 저장소에 반영합니다.");
  const done = await target(config, job).request<TransferJob>(`/api/v1/storage/transfer/jobs/${job.server}/promote`, {});
  saveJob(dataDirectory, job, { promoted: true, report: done.report });
  if (job.domains.includes("chat") && job.from.chat === "legacy-sqlite") {
    const adopted = adoptBots(config, job);
    if (adopted.bots) log(`봇 ${adopted.bots}개와 예약 ${adopted.schedules}개를 이 PC의 새 자리로 옮겼습니다.`);
  }
  saveJob(dataDirectory, job, { result: { profile: next, at: new Date().toISOString(), fingerprint: await fingerprintOf(config, job) } });
  writeStorage(dataDirectory, next, next.general === "central-postgres" ? "remote" : "local");
  // 표시가 아직 없으므로 storage를 읽지 못하는 설정이면 여기서 드러난다. 그때는 앞의 설정으로 되돌린다.
  try { loadConfig(dataDirectory); } catch (error) { writeStorage(dataDirectory, job.previous.profile, job.previous.mode); throw error; }
}

/** 화면이 부르는 API로 원래 ID의 기록을 하나씩 열어 본다. 열리지 않은 것을 돌려준다. */
async function samples(config: Config, job: MoveJob): Promise<string[]> {
  const rows = await firstRows(jobFolder(config.dataDirectory, job.id), ["sessions", "notes", "tasks", "blueprints", "chat_threads"].filter((entity) => job.snapshot!.manifest.entities[entity]?.count));
  const skipped = new Set((job.report?.skips ?? []).map((item) => `${item.entity} ${item.id}`)), missing: string[] = [];
  const routes: Record<string, (data: Record<string, unknown>) => [route: string, id: string, body?: unknown]> = {
    sessions: (data) => ["/api/v1/sessions/lookup", String(data.provider_session_id), { providerSessionId: data.provider_session_id, provider: data.provider }],
    notes: (data) => ["/api/v1/notes", String(data.id)], tasks: (data) => ["/api/v1/tasks", String(data.id)],
    blueprints: (data) => [`/api/v1/blueprints/${String(data.id)}`, String(data.id)], chat_threads: (data) => [`/api/v1/chats/${String(data.id)}`, String(data.id)],
  };
  for (const [entity, row] of rows) {
    if (skipped.has(`${entity} ${row.id}`)) continue;
    const [route, id, body] = routes[entity]!(row.data), api = storeAt(config, job.next[entity === "chat_threads" ? "chat" : "general"]);
    const found = await api.request<unknown>(route, body).catch(() => null);
    if (!JSON.stringify(found)?.includes(id)) missing.push(entity);
  }
  return missing;
}

// ── 그만두기와 되돌리기 ────────────────────────────────

/** 전환하지 않고 그만둔다. 원본은 그대로이고 새 저장소의 임시 자리를 비운다. */
export async function abort(dataDirectory: string, id: string, log: Log): Promise<MoveJob> {
  const job = readJob(dataDirectory, id), config = reload(dataDirectory);
  if (job.stage === "aborted") return job;
  if (job.stage === "done" || job.stage === "rolled-back" || (job.result && sameProfile(config.storage, job.next))) refuse("TRANSFER_CLOSED", "이미 전환했습니다. 되돌리려면 relay storage rollback을 쓰세요.");
  await holdSource(config, job, "active");
  if (job.server && !job.promoted) await target(config, job).request(`/api/v1/storage/transfer/jobs/${job.server}/discard`, {}).catch(() => undefined);
  dropCopies(dataDirectory, id);
  saveJob(dataDirectory, job, { stage: "aborted" });
  await resumeWeb(config, job, log);
  return job;
}

export type RollbackCheck = { schemaVersion: 1; job: string; possible: boolean; newWrites: string[] };

/** 전환한 뒤 새로 쓴 것이 있는지 본다. 있으면 예전 저장소로 그냥 돌아갈 수 없다. */
export async function rollbackCheck(dataDirectory: string, id: string): Promise<RollbackCheck> {
  const job = readJob(dataDirectory, id), config = reload(dataDirectory);
  if (job.stage !== "done" || !job.result) return refuse("TRANSFER_CLOSED", "전환을 마친 작업만 되돌릴 수 있습니다.");
  if (!sameProfile(config.storage, job.result.profile)) refuse("STALE_STORE", "이 작업 뒤에 저장 위치를 또 바꿨습니다. 마지막에 한 작업부터 되돌리세요.");
  const now = await fingerprintOf(config, job), then = job.result.fingerprint;
  const newWrites = Object.keys(now).filter((entity) => now[entity]!.digest !== then[entity]?.digest);
  return { schemaVersion: 1, job: id, possible: !newWrites.length, newWrites };
}

/** 전환하기 전의 저장소로 돌아간다. 새 저장소의 기록은 지우지 않고 얼려 둔다. */
export async function rollback(dataDirectory: string, id: string, discardNewWrites: boolean, log: Log): Promise<MoveJob> {
  const allow = (check: RollbackCheck) => {
    if (!check.possible && !discardNewWrites) refuse("ROLLBACK_BLOCKED", `전환한 뒤 새로 쓴 기록이 있어 되돌리지 않았습니다(${check.newWrites.join(", ")}). 예전 저장소에는 이 기록이 없습니다. 보이지 않아도 괜찮으면 --discard-new-writes를 붙이세요. 새 저장소의 기록은 지우지 않습니다.`);
  };
  allow(await rollbackCheck(dataDirectory, id));
  const job = readJob(dataDirectory, id), config = reload(dataDirectory), current = job.result!.profile, { profile, mode } = job.previous;
  await pauseWeb(config, job);
  try {
    log("새 저장소의 쓰기를 멈춥니다.");
    for (const domain of job.domains) await bind(config, domain, current[domain], current, "frozen");
    // 화면 서버를 내리는 사이에 쓴 것이 있는지 다시 본다.
    allow(await rollbackCheck(dataDirectory, id));
    const back: StorageProfile | null = profile && { ...profile, epoch: current.epoch + 1 };
    if (back) for (const domain of DOMAINS) await bind(config, domain, back[domain], back, "active");
    if (job.domains.includes("chat") && job.from.chat === "legacy-sqlite") setAsideBots(dataDirectory, id);
    // 표시를 먼저 고친다. 설정만 예전으로 돌아가고 표시가 남으면 아무 저장소도 열 수 없다.
    if (back) writeMarker(dataDirectory, back); else clearMarker(dataDirectory);
    writeStorage(dataDirectory, back, mode);
    saveJob(dataDirectory, job, { stage: "rolled-back" });
  } catch (error) {
    for (const domain of job.domains) await bind(config, domain, current[domain], current, "active").catch((failure: Error) => log(`새 저장소를 다시 열지 못했습니다: ${failure.message}`));
    throw error;
  } finally { await resumeWeb(config, job, log); }
  return job;
}
