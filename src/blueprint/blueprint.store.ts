import type { Database } from "bun:sqlite";
import {
  BLUEPRINT_EXPORT_FORMAT, maskSecretUrl, parseBlueprintGraph,
  type Blueprint, type BlueprintApplied, type BlueprintBatch, type BlueprintExport, type BlueprintList,
  type BotDelivery, type BotDeliveryReply, type BotDeliveryReportInput, type BotProfile, type BotProfileInput, type DeliveryState, type DeliveryStyle,
} from "@relay/core";
import { RelayError, storageError } from "../errors";

type BlueprintRow = {
  id: string; slug: string | null; title: string; description: string; project: string;
  graph_version: number; graph_json: string; created_at: number; updated_at: number; revision: number;
};

type DeliveryRow = {
  id: string; blueprint_id: string | null; blueprint_title: string; compiled_hash: string; delivery_style: DeliveryStyle;
  adapter_id: string; target_id: string; target_name: string; device_id: string; subject: string; extra_note: string;
  options_json: string; state: DeliveryState; external_ref_json: string | null; summary: string | null; error: string | null;
  replies_json: string; created_at: number; updated_at: number;
};

type ProfileRow = {
  id: string; adapter_id: string; name: string; description: string; device_id: string; default_delivery_style: DeliveryStyle;
  config_json: string; secret_json: string; enabled: number; created_at: number; updated_at: number;
};

export type StoredBotProfileSecret = {
  url: string;
  authHeader?: string;
  authToken?: string;
  extraHeaders?: Record<string, string>;
};

const safeJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
};

const toBlueprint = (row: BlueprintRow): Blueprint => ({
  id: row.id, slug: row.slug, title: row.title, description: row.description, project: row.project,
  graph: parseBlueprintGraph(safeJson(row.graph_json, {})),
  createdAt: row.created_at, updatedAt: row.updated_at,
});

const toDelivery = (row: DeliveryRow): BotDelivery => ({
  id: row.id, blueprintId: row.blueprint_id, blueprintTitle: row.blueprint_title, compiledHash: row.compiled_hash,
  deliveryStyle: row.delivery_style, adapterId: row.adapter_id, targetId: row.target_id, targetName: row.target_name,
  deviceId: row.device_id, subject: row.subject, extraNote: row.extra_note,
  options: safeJson<Record<string, unknown>>(row.options_json, {}),
  state: row.state, externalRef: safeJson<Record<string, unknown> | null>(row.external_ref_json, null),
  summary: row.summary, error: row.error, replies: safeJson<BotDeliveryReply[]>(row.replies_json, []),
  createdAt: row.created_at, updatedAt: row.updated_at,
});

const toProfile = (row: ProfileRow): BotProfile => {
  const secret = safeJson<Partial<StoredBotProfileSecret>>(row.secret_json, {});
  const config = safeJson<{ authHeader?: string; headerKeys?: string[] }>(row.config_json, {});
  return {
    id: row.id, adapterId: row.adapter_id, name: row.name, description: row.description, deviceId: row.device_id,
    enabled: row.enabled === 1, defaultDeliveryStyle: row.default_delivery_style,
    endpointMasked: maskSecretUrl(secret.url ?? ""),
    hasSecret: Boolean(secret.authToken),
    headersKeys: config.headerKeys ?? [],
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
};

/** 로컬 SQLite 블루프린트·전달 이력·사용자 등록 봇 프로필 저장소. */
export class BlueprintStore {
  constructor(private db: Database) {}

  revision(): number {
    try { return (this.db.query("SELECT value FROM blueprints_meta WHERE key = 'revision'").get() as { value: number } | null)?.value ?? 0; }
    catch (error) { throw storageError(error); }
  }

  list(): BlueprintList {
    try {
      return this.db.transaction(() => ({
        schemaVersion: 1 as const,
        revision: this.revision(),
        items: (this.db.query("SELECT * FROM blueprints ORDER BY updated_at DESC, id ASC").all() as BlueprintRow[]).map(toBlueprint),
      }))();
    } catch (error) { throw storageError(error); }
  }

  get(idOrSlug: string): Blueprint | null {
    try {
      const key = idOrSlug.trim();
      const row = this.db.query("SELECT * FROM blueprints WHERE id = ? OR lower(slug) = lower(?) LIMIT 1").get(key, key) as BlueprintRow | null;
      if (row) return toBlueprint(row);
      if (key.length >= 6) {
        const rows = this.db.query("SELECT * FROM blueprints WHERE id LIKE ? LIMIT 2").all(`${key}%`) as BlueprintRow[];
        if (rows.length === 1) return toBlueprint(rows[0]!);
      }
      return null;
    } catch (error) { throw storageError(error); }
  }

  apply(batch: BlueprintBatch): BlueprintApplied {
    try {
      return this.db.transaction(() => {
        const revision = (this.db.query("UPDATE blueprints_meta SET value = value + 1 WHERE key = 'revision' RETURNING value").get() as { value: number }).value;
        const del = this.db.query("DELETE FROM blueprints WHERE id = ?");
        for (const id of batch.deletes) del.run(id);
        const upsert = this.db.query(`INSERT INTO blueprints (id, slug, title, description, project, graph_version, graph_json, created_at, updated_at, revision)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET slug = excluded.slug, title = excluded.title, description = excluded.description,
            project = excluded.project, graph_version = excluded.graph_version, graph_json = excluded.graph_json,
            updated_at = excluded.updated_at, revision = excluded.revision`);
        for (const bp of batch.upserts) {
          if (bp.slug) {
            const clash = this.db.query("SELECT id FROM blueprints WHERE lower(slug) = lower(?) AND id <> ?").get(bp.slug, bp.id) as { id: string } | null;
            if (clash) throw new RelayError("CONFLICT", `이미 사용 중인 블루프린트 슬러그입니다: ${bp.slug}`, 2, 409);
          }
          upsert.run(bp.id, bp.slug, bp.title, bp.description, bp.project, bp.graph.version, JSON.stringify(bp.graph), bp.createdAt, bp.updatedAt, revision);
        }
        return { schemaVersion: 1 as const, revision };
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  exportAll(now = new Date()): BlueprintExport {
    const { items } = this.list();
    return { format: BLUEPRINT_EXPORT_FORMAT, schemaVersion: 1, exportedAt: now.toISOString(), items };
  }

  merge(incoming: Blueprint[]): { schemaVersion: 1; revision: number; added: number; updated: number; kept: number } {
    try {
      return this.db.transaction(() => {
        const existing = new Map(this.list().items.map((bp) => [bp.id, bp]));
        const upserts: Blueprint[] = [];
        let added = 0, updated = 0, kept = 0;
        for (const bp of incoming) {
          const prev = existing.get(bp.id);
          if (!prev) { added++; upserts.push(bp); }
          else if (bp.updatedAt > prev.updatedAt) { updated++; upserts.push(bp); }
          else kept++;
        }
        if (!upserts.length) return { schemaVersion: 1 as const, revision: this.revision(), added, updated, kept };
        const applied = this.apply({ upserts, deletes: [] });
        return { schemaVersion: 1 as const, revision: applied.revision, added, updated, kept };
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  // ── 전달 이력 ─────────────────────────────────────────────

  createDelivery(entry: Omit<BotDelivery, "createdAt" | "updatedAt"> & { createdAt?: number; updatedAt?: number }): BotDelivery {
    const now = Date.now();
    const createdAt = entry.createdAt ?? now;
    const updatedAt = entry.updatedAt ?? now;
    try {
      this.db.query(`INSERT INTO blueprint_deliveries
        (id, blueprint_id, blueprint_title, compiled_hash, delivery_style, adapter_id, target_id, target_name, device_id, subject, extra_note, options_json, state, external_ref_json, summary, error, replies_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(entry.id, entry.blueprintId, entry.blueprintTitle, entry.compiledHash, entry.deliveryStyle, entry.adapterId, entry.targetId, entry.targetName,
          entry.deviceId, entry.subject, entry.extraNote, JSON.stringify(entry.options ?? {}), entry.state,
          entry.externalRef ? JSON.stringify(entry.externalRef) : null, entry.summary, entry.error, JSON.stringify(entry.replies ?? []), createdAt, updatedAt);
      return this.getDelivery(entry.id)!;
    } catch (error) { throw storageError(error); }
  }

  getDelivery(id: string): BotDelivery | null {
    try {
      const row = this.db.query("SELECT * FROM blueprint_deliveries WHERE id = ?").get(id) as DeliveryRow | null;
      return row ? toDelivery(row) : null;
    } catch (error) { throw storageError(error); }
  }

  listDeliveries(filter: { blueprintId?: string; deviceId?: string; states?: DeliveryState[]; limit?: number } = {}): BotDelivery[] {
    try {
      const where: string[] = [];
      const args: Array<string | number> = [];
      if (filter.blueprintId) { where.push("blueprint_id = ?"); args.push(filter.blueprintId); }
      if (filter.deviceId) { where.push("device_id = ?"); args.push(filter.deviceId); }
      if (filter.states?.length) { where.push(`state IN (${filter.states.map(() => "?").join(", ")})`); args.push(...filter.states); }
      const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
      args.push(limit);
      const sql = `SELECT * FROM blueprint_deliveries${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`;
      return (this.db.query(sql).all(...args) as DeliveryRow[]).map(toDelivery);
    } catch (error) { throw storageError(error); }
  }

  updateDelivery(id: string, patch: Omit<BotDeliveryReportInput, "deviceId"> & { state?: DeliveryState }): BotDelivery {
    try {
      return this.db.transaction(() => {
        const current = this.getDelivery(id);
        if (!current) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
        const replies = patch.reply ? [...current.replies, patch.reply].slice(-50) : current.replies;
        const nextState = patch.state ?? current.state;
        const extRef = patch.externalRef !== undefined ? patch.externalRef : current.externalRef;
        const summary = patch.summary !== undefined ? patch.summary : current.summary;
        const error = patch.error !== undefined ? patch.error : current.error;
        const now = Date.now();
        this.db.query(`UPDATE blueprint_deliveries SET state = ?, external_ref_json = ?, summary = ?, error = ?, replies_json = ?, updated_at = ? WHERE id = ?`)
          .run(nextState, extRef ? JSON.stringify(extRef) : null, summary, error, JSON.stringify(replies), now, id);
        return this.getDelivery(id)!;
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  // ── 사용자 등록 봇 프로필 (Webhook 등) ─────────────────────

  listProfiles(): BotProfile[] {
    try {
      return (this.db.query("SELECT * FROM bot_profiles ORDER BY name COLLATE NOCASE, id").all() as ProfileRow[]).map(toProfile);
    } catch (error) { throw storageError(error); }
  }

  getProfileSecret(id: string): { profile: BotProfile; secret: StoredBotProfileSecret } | null {
    try {
      const row = this.db.query("SELECT * FROM bot_profiles WHERE id = ?").get(id) as ProfileRow | null;
      if (!row) return null;
      const secret = safeJson<Partial<StoredBotProfileSecret>>(row.secret_json, {});
      return {
        profile: toProfile(row),
        secret: { url: secret.url ?? "", ...(secret.authHeader ? { authHeader: secret.authHeader } : {}), ...(secret.authToken ? { authToken: secret.authToken } : {}), ...(secret.extraHeaders ? { extraHeaders: secret.extraHeaders } : {}) },
      };
    } catch (error) { throw storageError(error); }
  }

  saveProfile(input: BotProfileInput): BotProfile {
    const now = Date.now();
    try {
      return this.db.transaction(() => {
        const id = input.id ?? `botp_${crypto.randomUUID()}`;
        const prev = this.db.query("SELECT * FROM bot_profiles WHERE id = ?").get(id) as ProfileRow | null;
        const prevSecret = prev ? safeJson<Partial<StoredBotProfileSecret>>(prev.secret_json, {}) : {};
        const url = input.url !== undefined && input.url !== "" ? input.url : (prevSecret.url ?? "");
        if (!url) throw new RelayError("INVALID_ARGUMENT", "Webhook URL을 입력하세요.");
        const secret: StoredBotProfileSecret = {
          url,
          ...(input.authHeader !== undefined ? (input.authHeader ? { authHeader: input.authHeader } : {}) : prevSecret.authHeader ? { authHeader: prevSecret.authHeader } : {}),
          ...(input.authToken !== undefined ? (input.authToken ? { authToken: input.authToken } : {}) : prevSecret.authToken ? { authToken: prevSecret.authToken } : {}),
          ...(input.extraHeaders !== undefined ? { extraHeaders: input.extraHeaders } : prevSecret.extraHeaders ? { extraHeaders: prevSecret.extraHeaders } : {}),
        };
        const headerKeys = Object.keys(secret.extraHeaders ?? {});
        if (secret.authHeader) headerKeys.unshift(secret.authHeader);
        const configJson = JSON.stringify({ headerKeys: [...new Set(headerKeys)] });
        this.db.query(`INSERT INTO bot_profiles (id, adapter_id, name, description, device_id, default_delivery_style, config_json, secret_json, enabled, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, device_id = excluded.device_id,
            default_delivery_style = excluded.default_delivery_style, config_json = excluded.config_json, secret_json = excluded.secret_json,
            enabled = excluded.enabled, updated_at = excluded.updated_at`)
          .run(id, input.adapterId, input.name, input.description ?? "", input.deviceId ?? "local", input.defaultDeliveryStyle ?? "inline",
            configJson, JSON.stringify(secret), input.enabled === false ? 0 : 1, prev?.created_at ?? now, now);
        return toProfile(this.db.query("SELECT * FROM bot_profiles WHERE id = ?").get(id) as ProfileRow);
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  deleteProfile(id: string): boolean {
    try {
      return this.db.query("DELETE FROM bot_profiles WHERE id = ?").run(id).changes > 0;
    } catch (error) { throw storageError(error); }
  }
}
