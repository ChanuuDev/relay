import type { Database } from "bun:sqlite";
import {
  BLUEPRINT_EXPORT_FORMAT, blueprintLabel, maskSecretUrl, normalizeDeliveryId, parseBlueprintGraph,
  type Blueprint, type BlueprintApplied, type BlueprintBatch, type BlueprintExport, type BlueprintList,
  type BotDelivery, type BotDeliveryReply, type BotDeliveryReportInput, type BotProfile, type BotProfileInput,
  type DeliveryState, type DeliveryStyle, type InboxListResponse, type InboxMessage, type InboxMessageInput,
  type InboxReadInput, type InboxSenderKind, type InboxState,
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

type InboxRow = {
  id: string; delivery_id: string | null; blueprint_id: string | null; blueprint_title: string;
  sender_kind: InboxSenderKind; adapter_id: string; sender_id: string; sender_name: string;
  subject: string; body: string; state: InboxState; source_key: string | null;
  meta_json: string | null; read_at: number | null; created_at: number; updated_at: number;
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

const toInbox = (row: InboxRow): InboxMessage => ({
  id: row.id,
  deliveryId: row.delivery_id,
  blueprintId: row.blueprint_id,
  blueprintTitle: row.blueprint_title,
  senderKind: row.sender_kind,
  adapterId: row.adapter_id,
  senderId: row.sender_id,
  senderName: row.sender_name,
  subject: row.subject,
  body: row.body,
  state: row.state,
  sourceKey: row.source_key,
  meta: safeJson<Record<string, unknown> | null>(row.meta_json, null),
  readAt: row.read_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const compactSummary = (body: string, max = 180): string => {
  const flat = body
    .replace(/^#+\s*/gm, "")
    .replace(/```[\s\S]*?```/g, "[코드]")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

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
      const key = normalizeDeliveryId(id);
      if (!key) return null;
      const row = this.db.query("SELECT * FROM blueprint_deliveries WHERE id = ?").get(key) as DeliveryRow | null;
      if (row) return toDelivery(row);
      if (key.length >= 6) {
        const rows = this.db.query("SELECT * FROM blueprint_deliveries WHERE id LIKE ? LIMIT 2").all(`${key}%`) as DeliveryRow[];
        if (rows.length === 1) return toDelivery(rows[0]!);
      }
      return null;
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

  updateDelivery(id: string, patch: Omit<BotDeliveryReportInput, "deviceId"> & { state?: DeliveryState; skipInboxSync?: boolean }): BotDelivery {
    try {
      return this.db.transaction(() => {
        const current = this.getDelivery(id);
        if (!current) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
        // 같은 회신을 두 곳(화면의 확인과 봇의 알림)에서 거의 함께 가져오면 한 번만 적는다.
        const known = Boolean(patch.reply?.messageId && current.replies.some((reply) => reply.messageId === patch.reply!.messageId));
        const replies = patch.reply && !known ? [...current.replies, patch.reply].slice(-50) : current.replies;
        const nextState = patch.state ?? current.state;
        const extRef = patch.externalRef !== undefined ? patch.externalRef : current.externalRef;
        const summary = patch.summary !== undefined ? patch.summary : current.summary;
        const error = patch.error !== undefined ? patch.error : current.error;
        const now = Date.now();
        this.db.query(`UPDATE blueprint_deliveries SET state = ?, external_ref_json = ?, summary = ?, error = ?, replies_json = ?, updated_at = ? WHERE id = ?`)
          .run(nextState, extRef ? JSON.stringify(extRef) : null, summary, error, JSON.stringify(replies), now, current.id);
        // 봇 어댑터(Orca 폴링·Webhook 동기 응답)가 봇 회신을 받아 오면 수신함에도 자동 적재한다.
        // 이미 봇이 relay inbox reply로 전문을 직접 보냈다면 잘린 Orca 스니펫으로 중복 생성하지 않는다.
        if (!patch.skipInboxSync && patch.reply?.from === "bot" && patch.reply.text.trim()) {
          const isSnippet = Boolean(patch.reply.messageId?.startsWith("chat:"));
          // Relay 봇이 답으로 남긴 글(run:)도 봇이 직접 보낸 회신이 있으면 더 만들지 않는다.
          const hasExplicit = (isSnippet || Boolean(patch.reply.messageId?.startsWith("run:"))) && Boolean(
            this.db.query("SELECT id FROM inbox_messages WHERE delivery_id = ? AND source_key IS NULL LIMIT 1").get(current.id),
          );
          if (!hasExplicit) {
            const sourceKey = `delivery-reply:${current.id}:${patch.reply.messageId ?? patch.reply.at}`;
            const inboxState: InboxState = nextState === "failed" ? "failed" : nextState === "waiting" ? "waiting" : nextState === "working" ? "working" : "finished";
            this.createInboxMessage({
              deliveryId: current.id,
              blueprintId: current.blueprintId,
              blueprintTitle: current.blueprintTitle,
              senderKind: current.adapterId === "webhook" ? "webhook" : "bot",
              adapterId: current.adapterId,
              senderId: current.targetId,
              senderName: current.targetName,
              subject: current.subject || current.blueprintTitle,
              body: patch.reply.text.trim(),
              state: inboxState,
              sourceKey,
              meta: isSnippet ? { truncatedSnippet: true, messageId: patch.reply.messageId } : (patch.reply.messageId ? { messageId: patch.reply.messageId } : null),
            }, { skipDeliverySync: true });
          }
        }
        return this.getDelivery(current.id)!;
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  // ── 수신함 (Relay Inbox) ───────────────────────────────────

  unreadInboxCount(): number {
    try {
      return (this.db.query("SELECT COUNT(*) AS cnt FROM inbox_messages WHERE read_at IS NULL").get() as { cnt: number }).cnt;
    } catch (error) { throw storageError(error); }
  }

  listInbox(filter: { unreadOnly?: boolean; deliveryId?: string; blueprintId?: string; limit?: number } = {}): InboxListResponse {
    try {
      const where: string[] = [];
      const args: Array<string | number> = [];
      if (filter.unreadOnly) where.push("read_at IS NULL");
      if (filter.deliveryId) { where.push("delivery_id = ?"); args.push(normalizeDeliveryId(filter.deliveryId)); }
      if (filter.blueprintId) { where.push("blueprint_id = ?"); args.push(filter.blueprintId); }
      const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
      args.push(limit);
      const sql = `SELECT * FROM inbox_messages${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
      const items = (this.db.query(sql).all(...args) as InboxRow[]).map(toInbox);
      return { schemaVersion: 1, unreadCount: this.unreadInboxCount(), items };
    } catch (error) { throw storageError(error); }
  }

  getInboxMessage(idOrPrefix: string): InboxMessage | null {
    try {
      const key = idOrPrefix.trim();
      if (!key) return null;
      const row = this.db.query("SELECT * FROM inbox_messages WHERE id = ?").get(key) as InboxRow | null;
      if (row) return toInbox(row);
      if (key.length >= 6) {
        const rows = this.db.query("SELECT * FROM inbox_messages WHERE id LIKE ? LIMIT 2").all(`${key}%`) as InboxRow[];
        if (rows.length === 1) return toInbox(rows[0]!);
      }
      return null;
    } catch (error) { throw storageError(error); }
  }

  createInboxMessage(
    input: InboxMessageInput,
    options: { skipDeliverySync?: boolean } = {},
  ): { item: InboxMessage; delivery: BotDelivery | null } {
    try {
      return this.db.transaction(() => {
        const now = Date.now();
        if (input.sourceKey) {
          const existing = this.db.query("SELECT * FROM inbox_messages WHERE source_key = ? LIMIT 1").get(input.sourceKey) as InboxRow | null;
          if (existing) {
            const linked = existing.delivery_id ? this.getDelivery(existing.delivery_id) : null;
            return { item: toInbox(existing), delivery: linked };
          }
        }
        const delivery = input.deliveryId ? this.getDelivery(input.deliveryId) : null;
        if (input.deliveryId && !delivery && !options.skipDeliverySync) {
          // 전달 ID가 저장소에 없어도 봇의 보고를 버리지 않고 meta에 원래 ID를 기록한다.
        }
        const bp = delivery?.blueprintId
          ? this.get(delivery.blueprintId)
          : input.blueprintId ? this.get(input.blueprintId) : null;
        const deliveryId = delivery?.id ?? null;
        const blueprintId = bp?.id ?? delivery?.blueprintId ?? null;
        const blueprintTitle = input.blueprintTitle?.trim() || delivery?.blueprintTitle || (bp ? blueprintLabel(bp) : "");
        const adapterId = input.adapterId?.trim() || delivery?.adapterId || "cli";
        const senderKind: InboxSenderKind = input.senderKind ?? (adapterId === "webhook" ? "webhook" : delivery ? "bot" : "agent");
        const senderId = input.senderId?.trim() || delivery?.targetId || "";
        const senderName = input.senderName?.trim() || delivery?.targetName || "에이전트";
        const subject = input.subject?.trim() || delivery?.subject || blueprintTitle || "봇 응답";
        const state: InboxState = input.state ?? "finished";
        const body = input.body.trim();
        const meta: Record<string, unknown> | null = input.deliveryId && !delivery
          ? { ...(input.meta ?? {}), rawDeliveryId: input.deliveryId }
          : (input.meta ?? null);

        // 봇이 직접 relay inbox reply로 전문을 보냈다면, 같은 전달 건에 대해 앞서 폴링해 둔 잘린 Orca 스니펫을 전문으로 승격한다.
        let item: InboxMessage;
        if (!input.sourceKey && deliveryId) {
          const snippet = this.db.query(
            "SELECT * FROM inbox_messages WHERE delivery_id = ? AND source_key LIKE ? ORDER BY created_at DESC LIMIT 1",
          ).get(deliveryId, `delivery-reply:${deliveryId}:chat:%`) as InboxRow | null;
          if (snippet) {
            this.db.query(`UPDATE inbox_messages
              SET blueprint_id = ?, blueprint_title = ?, sender_kind = ?, adapter_id = ?, sender_id = ?, sender_name = ?,
                  subject = ?, body = ?, state = ?, source_key = NULL, meta_json = ?, read_at = NULL, updated_at = ?
              WHERE id = ?`)
              .run(blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName, subject, body, state, meta ? JSON.stringify(meta) : null, now, snippet.id);
            item = this.getInboxMessage(snippet.id)!;
          } else {
            const id = `inb_${crypto.randomUUID()}`;
            this.db.query(`INSERT INTO inbox_messages
              (id, delivery_id, blueprint_id, blueprint_title, sender_kind, adapter_id, sender_id, sender_name, subject, body, state, source_key, meta_json, read_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
              .run(id, deliveryId, blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName, subject, body, state, null, meta ? JSON.stringify(meta) : null, now, now);
            item = this.getInboxMessage(id)!;
          }
        } else {
          const id = `inb_${crypto.randomUUID()}`;
          this.db.query(`INSERT INTO inbox_messages
            (id, delivery_id, blueprint_id, blueprint_title, sender_kind, adapter_id, sender_id, sender_name, subject, body, state, source_key, meta_json, read_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
            .run(id, deliveryId, blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName, subject, body, state, input.sourceKey ?? null, meta ? JSON.stringify(meta) : null, now, now);
          item = this.getInboxMessage(id)!;
        }

        let updatedDelivery: BotDelivery | null = delivery;
        if (delivery && !options.skipDeliverySync) {
          const nextDeliveryState: DeliveryState = state === "failed"
            ? "failed"
            : state === "waiting"
              ? "waiting"
              : state === "working"
                ? "working"
                : state === "finished"
                  ? "finished"
                  : delivery.state;
          updatedDelivery = this.updateDelivery(delivery.id, {
            state: nextDeliveryState,
            summary: compactSummary(body) || delivery.summary,
            ...(state === "failed" ? { error: compactSummary(body, 500) } : {}),
            reply: { at: now, from: "bot", text: body.slice(0, 10_000), messageId: item.id },
            skipInboxSync: true,
          });
        }
        return { item, delivery: updatedDelivery };
      })();
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw storageError(error);
    }
  }

  markInboxRead(input: InboxReadInput): { unreadCount: number } {
    try {
      const now = Date.now();
      const readAt = input.read ? now : null;
      if (input.all) {
        this.db.query("UPDATE inbox_messages SET read_at = ?, updated_at = ? WHERE read_at IS NOT ?")
          .run(readAt, now, readAt);
      } else if (input.ids?.length) {
        const stmt = this.db.query("UPDATE inbox_messages SET read_at = ?, updated_at = ? WHERE id = ?");
        this.db.transaction(() => {
          for (const id of input.ids!) stmt.run(readAt, now, id);
        })();
      }
      return { unreadCount: this.unreadInboxCount() };
    } catch (error) { throw storageError(error); }
  }

  deleteInboxMessage(id: string): { deleted: boolean; unreadCount: number } {
    try {
      const target = this.getInboxMessage(id);
      const deleted = target ? this.db.query("DELETE FROM inbox_messages WHERE id = ?").run(target.id).changes > 0 : false;
      return { deleted, unreadCount: this.unreadInboxCount() };
    } catch (error) { throw storageError(error); }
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
