import type { Database } from "bun:sqlite";
import type { StorageInfo, TransferEntity, TransferExport, TransferFingerprint, TransferRevisions } from "@relay/core";
import { DeviceFiles } from "../../chat/device-files";
import type { Config, RemoteConfig } from "../../config";
import { RelayError } from "../../errors";
import { RemoteClient } from "../../remote/client";
import { ensureLocal } from "../local-runtime";
import { MIGRATION_FILES } from "../migration-files";
import { readLocalService, type StoragePlace } from "../profile";
import type { RowSource } from "./manifest";
import { fromPostgres, fromSqlite, type MapContext } from "./map";
import { readRevision } from "./sqlite-reader";

/** 옮기기는 길게 걸릴 수 있다. 연결이 끊기면 부르는 쪽이 받은 자리부터 다시 한다. */
const LONG = 6 * 60 * 60_000;

/** 저장소 하나에 닿는 길. 이 PC의 데이터 서비스면 필요할 때 켠다. */
export class StoreApi {
  private readonly client: RemoteClient;
  constructor(readonly place: StoragePlace, private readonly config: Config, readonly target: RemoteConfig) { this.client = new RemoteClient(config, LONG, target); }
  get deviceId(): string { return this.target.deviceId ?? ""; }

  async request<T>(route: string, body?: unknown): Promise<T> {
    // 다시 보내도 되는 요청뿐이다: 묶음은 영수증이, 반영은 작업의 상태가 되풀이를 막는다.
    for (let turn = 0; ; turn += 1) {
      try { return await this.client.json<T>(route, body); }
      catch (error) {
        if (!(error instanceof RelayError) || turn >= 4 || !["REMOTE_UNREACHABLE", "DB_BUSY"].includes(error.code)) throw error;
        await Bun.sleep(1_000 * 2 ** turn);
      }
    }
  }

  /** 옮기기를 받을 수 있는 버전인지. 스키마가 다르면 열이 어긋나므로 시작하지 않는다. */
  async check(): Promise<StorageInfo> {
    if (this.target.local) await ensureLocal(this.config.dataDirectory, { upgrade: true });
    const where = this.target.local ? "이 PC의 데이터 서비스" : "중앙 서버";
    let info: StorageInfo;
    try { info = await this.request<StorageInfo>("/api/v1/storage"); }
    catch (error) { if (error instanceof RelayError && error.code === "NOT_FOUND") throw new RelayError("SCHEMA_MISMATCH", `${where}가 저장소 옮기기를 모르는 버전입니다. 이 PC와 같은 버전으로 올린 뒤 다시 하세요.`, 5, 503); throw error; }
    const expected = Object.keys(MIGRATION_FILES).filter((name) => name.endsWith(".sql")).length;
    if (info.migrations !== expected) throw new RelayError("SCHEMA_MISMATCH", `${where}의 저장소 구조가 이 PC의 Relay와 다릅니다(서버 ${info.migrations}, 이 PC ${expected}). 양쪽을 같은 버전으로 맞추세요.`, 5, 503);
    return info;
  }
}

/** 이 PC의 저장소 또는 중앙 서버에 닿는 길. central은 config.json의 remote다. */
export function apiOf(config: Config, place: StoragePlace, central: RemoteConfig | null): StoreApi {
  if (place === "pc-postgres") {
    const service = readLocalService(config.dataDirectory);
    if (!service) throw new RelayError("INVALID_CONFIG", "먼저 relay storage setup으로 이 PC의 저장소를 준비하세요.");
    return new StoreApi(place, config, { url: `http://127.0.0.1:${service.port}`, token: service.token, deviceId: service.deviceId, deviceName: service.deviceName, local: true });
  }
  if (!central?.deviceId) throw new RelayError("INVALID_CONFIG", "중앙 서버에 이 PC가 등록돼 있지 않습니다. 주소와 토큰을 담은 환경 변수의 이름을 --server-url-env와 --server-token-env로 주세요.");
  return new StoreApi(place, config, central);
}

export const contextOf = (config: Config, api: StoreApi): MapContext => ({ place: api.place, deviceId: api.deviceId, files: new DeviceFiles(config.dataDirectory, api.deviceId, api.place === "pc-postgres") });

export class SqliteSource implements RowSource {
  constructor(private readonly db: Database, private readonly context: MapContext) {}
  rows(entity: TransferEntity, held: (id: string, reason: string) => void) { return fromSqlite(this.db, entity, this.context, held); }
  revisions(): TransferRevisions {
    return { notes: readRevision(this.db, "notes_meta"), planner: readRevision(this.db, "planner_meta"), blueprints: readRevision(this.db, "blueprints_meta"), docs: readRevision(this.db, "note_index_meta", "docs"), index: readRevision(this.db, "note_index_meta", "index"), chat: readRevision(this.db, "chat_meta") };
  }
}

/** 다른 PostgreSQL. 여러 PC가 함께 쓰는 중앙 서버에서는 이 PC가 돌리는 대화와 봇만 가져온다. */
export class PostgresSource implements RowSource {
  constructor(private readonly config: Config, private readonly api: StoreApi, private readonly context: MapContext) {}
  async *rows(entity: TransferEntity) {
    const context = { ...this.context, sourceDeviceId: this.api.deviceId, shown: new DeviceFiles(this.config.dataDirectory, this.api.deviceId, this.api.place === "pc-postgres") };
    const device = this.api.place === "central-postgres" && entity.domain === "chat" ? `&device=${encodeURIComponent(this.api.deviceId)}` : "";
    let after: string | null = null;
    do {
      const page: TransferExport = await this.api.request<TransferExport>(`/api/v1/storage/transfer/export?entity=${entity.name}${device}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
      for (const row of page.rows) yield fromPostgres(entity, row, context);
      after = page.next;
    } while (after);
  }
  async revisions(): Promise<TransferRevisions> { return (await this.api.request<TransferFingerprint>("/api/v1/storage/transfer/fingerprint")).revisions; }
}
