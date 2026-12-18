import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDataDirectory, environment, MARK_FILE } from "../environment";
import { setupLocal } from "../storage/local-runtime";
import { stopManaged } from "../storage/managed-postgres";
import { localDirectory, newStoreId, writeJson, writeMarker, writeStorage, type StorageProfile } from "../storage/profile";
import { needClosed, stageEnv } from "./run";
import { restoreRows, unseal } from "./snapshot";
import { Stage, stageError } from "./store";

// 선택한 시험 실행 파일에서만 수행한다. 외부 DB 주소나 기존 세대를 입력으로 받지 않는다.
export async function populate() {
  const dir = process.env.RELAY_DATA_DIR!;
  if (environment().kind !== "staging" || !dir) throw stageError("시험 환경 전용입니다.");
  const mark = checkDataDirectory(dir, true);
  if (!mark?.generation.endsWith(".part") || existsSync(localDirectory(dir))) throw stageError("새 시험 세대가 필요합니다.");
  const key = (await Bun.stdin.text()).trim();
  const item = unseal(readFileSync(path.join(dir, "snapshot.bin")), key);
  unlinkSync(path.join(dir, "snapshot.bin"));
  try {
    const service = await setupLocal(dir, { runtime: "managed" });
    const access = JSON.parse(readFileSync(path.join(localDirectory(dir), "database.json"), "utf8"));
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: access.databaseUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT user_id FROM devices WHERE id=$1", [service.deviceId]);
      if (result.rowCount !== 1) throw Error("시험 기기 확인 실패");
      await restoreRows(item, result.rows[0].user_id, service.deviceId, (sql, params) => client.query(sql, params));
      await client.query("COMMIT");
    } finally { await client.end(); }
    const profile: StorageProfile = { profileVersion: 1, general: "pc-postgres", chat: "pc-postgres", storeId: newStoreId(), epoch: 1, localRuntime: "managed" };
    writeStorage(dir, profile, "local");
    writeMarker(dir, profile);
    writeJson(path.join(dir, "report.json"), item.report);
  } finally { await stopManaged(dir); }
}

export async function importSnapshot(at: Stage, file: string) {
  const state = at.need(), candidate = state.candidate;
  if (!candidate) throw stageError("먼저 후보를 선택하세요.");
  await needClosed(at, state);
  const key = process.env.RELAY_SNAPSHOT_KEY ?? "";
  const bytes = readFileSync(file);
  let item;
  try { item = unseal(bytes, key); } catch { throw stageError("정제본 키·무결성·기준 시각(7일)을 확인하세요."); }
  const generation = "g-" + randomUUID(), part = generation + ".part";
  const mark = at.createGeneration(generation, { snapshot: item.id, takenAt: item.takenAt }, true);
  writeFileSync(path.join(at.data(part), "snapshot.bin"), bytes, { flag: "wx", mode: 0o600 });
  const child = Bun.spawn([at.cli(candidate), "stage", "populate"], { env: stageEnv(at, candidate, part), cwd: at.root,
    stdin: Buffer.from(key), stdout: "ignore", stderr: "ignore", windowsHide: true });
  if (await child.exited !== 0) throw stageError("새 시험 DB에 복원하지 못했습니다. 기존 세대를 유지합니다.");
  await needClosed(at, state);
  const now = at.need();
  if (state.generation !== now.generation || candidate !== now.candidate) throw stageError("복원 중 후보나 세대가 바뀌었습니다.");
  writeJson(path.join(at.data(part), MARK_FILE), { ...mark, generation });
  renameSync(at.data(part), at.data(generation));
  at.activate(generation);
  return { generation, snapshot: item.id, takenAt: item.takenAt, report: item.report };
}
