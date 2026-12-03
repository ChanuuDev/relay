import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  blueprintLabel, botDeliveryMessage, compileBlueprint, maskSecretUrl, parseBlueprintGraph, RelayError, resolveBlueprint, shortBlueprintRefs,
  type Blueprint, type BlueprintApplied, type BlueprintBatch, type BlueprintGraph, type BlueprintList,
  type BotAdapterStatus, type BotDelivery, type BotDeliveryInput, type BotDeliveryReply, type BotDeliveryReportInput,
  type BotListResponse, type BotProfile, type BotProfileInput, type BotTarget, type CompileSources, type CompiledBlueprint,
  type DeliveryState, type DeliveryStyle,
} from "@relay/core";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import { NotesService } from "../notes/notes.service.js";
import { SessionsService } from "../sessions/sessions.service.js";

const { blueprints, blueprintsMeta, blueprintDeliveries, botProfiles, botDeviceTargets, noteMeta, noteCards } = schema;
const DEVICE_ONLINE_MS = 3 * 60_000;

type BlueprintRow = typeof blueprints.$inferSelect;
type DeliveryRow = typeof blueprintDeliveries.$inferSelect;
type ProfileRow = typeof botProfiles.$inferSelect;

type ProfileSecret = { url?: string; authHeader?: string; authToken?: string; extraHeaders?: Record<string, string> };

const toBlueprint = (row: BlueprintRow): Blueprint => ({
  id: row.id, slug: row.slug, title: row.title, description: row.description, project: row.project,
  graph: parseBlueprintGraph(row.graphJson),
  createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const toDelivery = (row: DeliveryRow): BotDelivery => ({
  id: row.id, blueprintId: row.blueprintId, blueprintTitle: row.blueprintTitle, compiledHash: row.compiledHash,
  deliveryStyle: row.deliveryStyle as DeliveryStyle, adapterId: row.adapterId, targetId: row.targetId, targetName: row.targetName,
  deviceId: row.deviceId, subject: row.subject, extraNote: row.extraNote,
  options: (row.optionsJson ?? {}) as Record<string, unknown>,
  state: row.state as DeliveryState, externalRef: (row.externalRefJson ?? null) as Record<string, unknown> | null,
  summary: row.summary, error: row.error, replies: (row.repliesJson ?? []) as BotDeliveryReply[],
  createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const toProfile = (row: ProfileRow): BotProfile => {
  const secret = (row.secretJson ?? {}) as ProfileSecret;
  const cfg = (row.configJson ?? {}) as { headerKeys?: string[] };
  return {
    id: row.id, adapterId: row.adapterId, name: row.name, description: row.description, deviceId: row.deviceId,
    enabled: row.enabled, defaultDeliveryStyle: row.defaultDeliveryStyle as DeliveryStyle,
    endpointMasked: maskSecretUrl(secret.url ?? ""),
    hasSecret: Boolean(secret.authToken),
    headersKeys: cfg.headerKeys ?? [],
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
};

@Injectable()
export class BlueprintsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly notes: NotesService,
    private readonly sessions: SessionsService,
  ) {}

  async revision(userId: string, tx: Db = this.db): Promise<number> {
    const [row] = await tx.select({ revision: blueprintsMeta.revision }).from(blueprintsMeta).where(eq(blueprintsMeta.userId, userId)).limit(1);
    return row?.revision ?? 0;
  }

  private async bump(userId: string, tx: Db): Promise<number> {
    const [row] = await tx.insert(blueprintsMeta).values({ userId, revision: 1 })
      .onConflictDoUpdate({ target: blueprintsMeta.userId, set: { revision: sql`${blueprintsMeta.revision} + 1` } })
      .returning({ revision: blueprintsMeta.revision });
    return row.revision;
  }

  async list(userId: string): Promise<BlueprintList> {
    return this.db.transaction(async (tx) => ({
      schemaVersion: 1 as const,
      revision: await this.revision(userId, tx),
      items: (await tx.select().from(blueprints).where(eq(blueprints.userId, userId)).orderBy(desc(blueprints.updatedAt), blueprints.id)).map(toBlueprint),
    }));
  }

  async get(userId: string, idOrSlug: string): Promise<{ schemaVersion: 1; item: Blueprint; shortId: string }> {
    const { items } = await this.list(userId);
    const bp = resolveBlueprint(items, idOrSlug);
    const shortId = shortBlueprintRefs(items.map((item) => item.id)).get(bp.id) ?? bp.id.slice(0, 8);
    return { schemaVersion: 1, item: bp, shortId };
  }

  async apply(userId: string, batch: BlueprintBatch): Promise<BlueprintApplied> {
    return this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const revision = await this.bump(userId, tx);
      if (batch.deletes.length) {
        await tx.delete(blueprints).where(and(eq(blueprints.userId, userId), inArray(blueprints.id, batch.deletes)));
      }
      for (const bp of batch.upserts) {
        if (bp.slug) {
          const [clash] = await tx.select({ id: blueprints.id }).from(blueprints)
            .where(and(eq(blueprints.userId, userId), sql`lower(${blueprints.slug}) = lower(${bp.slug})`, sql`${blueprints.id} <> ${bp.id}`)).limit(1);
          if (clash) throw new RelayError("CONFLICT", `이미 사용 중인 블루프린트 슬러그입니다: ${bp.slug}`, 2, 409);
        }
        await tx.insert(blueprints).values({
          userId, id: bp.id, slug: bp.slug, title: bp.title, description: bp.description, project: bp.project,
          graphVersion: bp.graph.version, graphJson: bp.graph as unknown as Record<string, unknown>,
          createdAt: bp.createdAt, updatedAt: bp.updatedAt, revision,
        }).onConflictDoUpdate({
          target: [blueprints.userId, blueprints.id],
          set: {
            slug: bp.slug, title: bp.title, description: bp.description, project: bp.project,
            graphVersion: bp.graph.version, graphJson: bp.graph as unknown as Record<string, unknown>,
            updatedAt: bp.updatedAt, revision,
          },
        });
      }
      return { schemaVersion: 1 as const, revision };
    });
  }

  private async loadSources(userId: string): Promise<CompileSources> {
    const [noteList, sessionPage, metas, cards] = await Promise.all([
      this.notes.list(userId),
      this.sessions.list(userId, { limit: "100", offset: "0" }),
      this.db.select().from(noteMeta).where(eq(noteMeta.userId, userId)),
      this.db.select().from(noteCards).where(eq(noteCards.userId, userId)),
    ]);
    return {
      notes: noteList.items,
      sessions: sessionPage.items,
      meta: metas.map((m) => ({
        noteId: m.noteId, docType: m.docType as "memo" | "knowledge" | "design" | "decision",
        docStatus: m.docStatus as "draft" | "adopted" | "superseded" | null,
        project: m.project, sourceRepo: m.sourceRepo, sourcePath: m.sourcePath, sourceCommit: m.sourceCommit,
        supersededBy: m.supersededBy, updatedAt: m.updatedAt,
      })),
      cards: cards.map((c) => ({
        noteId: c.noteId, contentHash: c.contentHash, summary: c.summary, terms: c.terms, questions: c.questions,
        author: c.author, updatedAt: c.updatedAt,
      })),
    };
  }

  async compile(userId: string, idOrSlug: string, opts: { budget?: number; raw?: boolean; contentMode?: "tree" | "full" } = {}): Promise<CompiledBlueprint> {
    const { item, shortId } = await this.get(userId, idOrSlug);
    const sources = await this.loadSources(userId);
    return compileBlueprint(item, sources, {
      shortId,
      ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
      ...(opts.raw ? { raw: true } : {}),
      ...(opts.contentMode ? { contentMode: opts.contentMode } : {}),
    });
  }

  async preview(userId: string, input: { id?: string; slug?: string | null; title?: string; graph: BlueprintGraph; budget?: number; raw?: boolean; contentMode?: "tree" | "full" }): Promise<CompiledBlueprint> {
    const sources = await this.loadSources(userId);
    return compileBlueprint(
      { id: input.id || "preview", slug: input.slug ?? null, title: input.title || "미리보기", graph: input.graph },
      sources,
      {
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        ...(input.raw ? { raw: true } : {}),
        ...(input.contentMode ? { contentMode: input.contentMode } : {}),
      },
    );
  }

  // ── 봇 목록 · 프로필 · 보고 ───────────────────────────────

  async listBots(userId: string): Promise<BotListResponse> {
    const [reported, profilesRows] = await Promise.all([
      this.db.select().from(botDeviceTargets).where(eq(botDeviceTargets.userId, userId)),
      this.db.select().from(botProfiles).where(eq(botProfiles.userId, userId)),
    ]);
    const now = Date.now();
    const profiles = profilesRows.map(toProfile);
    const items: BotTarget[] = [];
    const byAdapter = new Map<string, { label: string; ok: boolean; count: number; reason?: string }>();

    for (const row of reported) {
      const stale = now - row.reportedAt > DEVICE_ONLINE_MS;
      const list = (row.targetsJson ?? []) as BotTarget[];
      const entry = byAdapter.get(row.adapterId) ?? { label: row.adapterId === "orca" ? "Orca 봇" : row.adapterId, ok: false, count: 0 };
      if (!stale) entry.ok = true;
      for (const target of list) {
        items.push({
          ...target,
          deviceId: row.deviceId,
          ...(row.deviceName ? { deviceName: row.deviceName } : {}),
          status: stale ? "offline" : target.status,
        });
        entry.count++;
      }
      if (stale && !entry.ok) entry.reason = "연결된 PC에서 최근 보고가 없습니다.";
      byAdapter.set(row.adapterId, entry);
    }

    if (!byAdapter.has("orca")) {
      byAdapter.set("orca", { label: "Orca 봇", ok: false, count: 0, reason: "Orca가 켜진 PC를 원격 모드로 연결하세요." });
    }

    let webhookCount = 0;
    for (const p of profiles) {
      if (p.adapterId !== "webhook") continue;
      webhookCount++;
      items.push({
        id: `webhook:${p.id}`,
        adapterId: "webhook",
        providerTargetId: p.id,
        name: p.name,
        description: p.description || p.endpointMasked,
        status: p.enabled ? "online" : "paused",
        deviceId: p.deviceId || "server",
        capabilities: ["inline_delivery", "link_delivery", "reply"],
        defaultDeliveryStyle: p.defaultDeliveryStyle,
        meta: { endpointMasked: p.endpointMasked, hasSecret: p.hasSecret },
      });
    }
    byAdapter.set("webhook", { label: "Webhook 봇", ok: true, count: webhookCount, ...(webhookCount ? {} : { reason: "등록된 Webhook 봇이 없습니다." }) });

    const adapters: BotAdapterStatus[] = [...byAdapter.entries()]
      .map(([id, v]) => ({ id, label: v.label, ok: v.ok, count: v.count, ...(v.reason ? { reason: v.reason } : {}) }))
      .sort((a, b) => (a.id === "orca" ? -1 : b.id === "orca" ? 1 : a.id.localeCompare(b.id)));
    items.sort((a, b) => (a.adapterId !== b.adapterId ? (a.adapterId === "orca" ? -1 : b.adapterId === "orca" ? 1 : a.adapterId.localeCompare(b.adapterId)) : a.name.localeCompare(b.name, "ko")));
    return { schemaVersion: 1, adapters, items, profiles, refreshedAt: now };
  }

  async reportDeviceBots(userId: string, report: { deviceId: string; deviceName?: string; adapterId: string; targets: BotTarget[] }) {
    const now = Date.now();
    await this.db.insert(botDeviceTargets).values({
      userId, deviceId: report.deviceId, deviceName: report.deviceName ?? "", adapterId: report.adapterId,
      targetsJson: report.targets as unknown[], reportedAt: now,
    }).onConflictDoUpdate({
      target: [botDeviceTargets.userId, botDeviceTargets.deviceId, botDeviceTargets.adapterId],
      set: { deviceName: report.deviceName ?? "", targetsJson: report.targets as unknown[], reportedAt: now },
    });
    return { schemaVersion: 1 as const, count: report.targets.length, reportedAt: now };
  }

  async listProfiles(userId: string): Promise<BotProfile[]> {
    return (await this.db.select().from(botProfiles).where(eq(botProfiles.userId, userId))).map(toProfile);
  }

  async saveProfile(userId: string, input: BotProfileInput): Promise<BotProfile> {
    const now = Date.now();
    const id = input.id ?? `botp_${randomUUID()}`;
    const [prev] = await this.db.select().from(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, id))).limit(1);
    const prevSecret = (prev?.secretJson ?? {}) as ProfileSecret;
    const url = input.url !== undefined && input.url !== "" ? input.url : (prevSecret.url ?? "");
    if (!url) throw new RelayError("INVALID_ARGUMENT", "Webhook URL을 입력하세요.");
    const secret: ProfileSecret = {
      url,
      ...(input.authHeader !== undefined ? (input.authHeader ? { authHeader: input.authHeader } : {}) : prevSecret.authHeader ? { authHeader: prevSecret.authHeader } : {}),
      ...(input.authToken !== undefined ? (input.authToken ? { authToken: input.authToken } : {}) : prevSecret.authToken ? { authToken: prevSecret.authToken } : {}),
      ...(input.extraHeaders !== undefined ? { extraHeaders: input.extraHeaders } : prevSecret.extraHeaders ? { extraHeaders: prevSecret.extraHeaders } : {}),
    };
    const headerKeys = [...new Set([...(secret.authHeader ? [secret.authHeader] : []), ...Object.keys(secret.extraHeaders ?? {})])];
    await this.db.insert(botProfiles).values({
      userId, id, adapterId: input.adapterId, name: input.name, description: input.description ?? "",
      deviceId: input.deviceId ?? "server", defaultDeliveryStyle: input.defaultDeliveryStyle ?? "inline",
      configJson: { headerKeys }, secretJson: secret as unknown as Record<string, unknown>,
      enabled: input.enabled !== false, createdAt: prev?.createdAt ?? now, updatedAt: now,
    }).onConflictDoUpdate({
      target: [botProfiles.userId, botProfiles.id],
      set: {
        name: input.name, description: input.description ?? "", deviceId: input.deviceId ?? "server",
        defaultDeliveryStyle: input.defaultDeliveryStyle ?? "inline",
        configJson: { headerKeys }, secretJson: secret as unknown as Record<string, unknown>,
        enabled: input.enabled !== false, updatedAt: now,
      },
    });
    const [saved] = await this.db.select().from(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, id))).limit(1);
    return toProfile(saved!);
  }

  async deleteProfile(userId: string, id: string): Promise<boolean> {
    const rows = await this.db.delete(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, id))).returning({ id: botProfiles.id });
    return rows.length > 0;
  }

  // ── 전달 큐 · Webhook 즉시 전달 · Claim/Report/Reply ───────

  async deliver(userId: string, idOrSlug: string, input: BotDeliveryInput): Promise<{ schemaVersion: 1; delivery: BotDelivery; compiled: CompiledBlueprint }> {
    const { item: bp, shortId } = await this.get(userId, idOrSlug);
    const outputNode = bp.graph.nodes.find((n) => n.type === "output");
    const deliveryStyle = input.deliveryStyle ?? (outputNode?.type === "output" ? outputNode.data.deliveryStyle : "hybrid");
    const sources = await this.loadSources(userId);
    const compiled = compileBlueprint(bp, sources, {
      shortId,
      ...(input.budget !== undefined ? { budget: input.budget } : {}),
      ...(input.raw ? { raw: true } : {}),
      ...(deliveryStyle === "inline" ? { contentMode: "full" as const } : {}),
    });
    const subject = input.subject || blueprintLabel(bp);
    const now = Date.now();
    const id = `dlv_${randomUUID()}`;
    const options = { ...(input.target.options ?? {}), ...(input.options ?? {}) };
    const deviceId = input.target.deviceId || (input.target.adapterId === "webhook" ? "server" : "local");

    await this.db.insert(blueprintDeliveries).values({
      userId, id, blueprintId: bp.id, blueprintTitle: blueprintLabel(bp), compiledHash: compiled.compiledHash,
      deliveryStyle, adapterId: input.target.adapterId, targetId: input.target.targetId, targetName: input.target.label || input.target.targetId,
      deviceId, subject, extraNote: input.extraNote ?? "", optionsJson: options, state: "requested",
      externalRefJson: null, summary: null, error: null, repliesJson: [], createdAt: now, updatedAt: now,
    });

    // Webhook 봇은 원격 서버에서 바로 호출한다(다른 PC 중계가 필요 없다).
    if (input.target.adapterId === "webhook") {
      const profileId = input.target.targetId.startsWith("webhook:") ? input.target.targetId.slice("webhook:".length) : input.target.targetId;
      const [row] = await this.db.select().from(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, profileId))).limit(1);
      if (!row || !row.enabled) {
        await this.updateDeliveryRow(userId, id, { state: "failed", error: !row ? "등록된 Webhook 봇을 찾을 수 없습니다." : "비활성화된 Webhook 봇입니다." });
      } else {
        const secret = (row.secretJson ?? {}) as ProfileSecret;
        const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(secret.extraHeaders ?? {}) };
        if (secret.authHeader && secret.authToken) headers[secret.authHeader] = secret.authToken;
        else if (secret.authToken) headers.Authorization = secret.authToken.startsWith("Bearer ") ? secret.authToken : `Bearer ${secret.authToken}`;
        const message = botDeliveryMessage(compiled, deliveryStyle, input.extraNote ?? "");
        try {
          const res = await fetch(secret.url!, {
            method: "POST", headers, signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({
              schemaVersion: 1, event: "relay.blueprint.deliver", deliveryId: id, blueprintId: bp.id,
              shortId: compiled.shortId, slug: compiled.slug, title: blueprintLabel(bp), subject,
              extraNote: input.extraNote ?? "", deliveryStyle, referenceLine: compiled.referenceLine,
              cliCommand: compiled.cliCommand, compiledHash: compiled.compiledHash, tokens: compiled.tokens,
              message, ...(deliveryStyle === "inline" ? { markdown: compiled.markdown } : {}), manifest: compiled.manifest,
            }),
          });
          const txt = await res.text().catch(() => "");
          if (!res.ok) await this.updateDeliveryRow(userId, id, { state: "failed", externalRef: { status: res.status }, error: `Webhook HTTP ${res.status}${txt ? `: ${txt.slice(0, 300)}` : ""}` });
          else await this.updateDeliveryRow(userId, id, { state: "sent", externalRef: { status: res.status, profileId: row.id }, summary: txt.trim().slice(0, 500) || `HTTP ${res.status} 전달 완료` });
        } catch (error) {
          await this.updateDeliveryRow(userId, id, { state: "failed", error: error instanceof Error ? error.message : "Webhook 전송 실패" });
        }
      }
    }

    const [saved] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    return { schemaVersion: 1, delivery: toDelivery(saved!), compiled };
  }

  private async updateDeliveryRow(userId: string, id: string, patch: { state?: DeliveryState; externalRef?: Record<string, unknown> | null; summary?: string | null; error?: string | null; reply?: BotDeliveryReply }) {
    const [cur] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    if (!cur) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
    const replies = patch.reply ? [...((cur.repliesJson ?? []) as BotDeliveryReply[]), patch.reply].slice(-50) : (cur.repliesJson ?? []);
    await this.db.update(blueprintDeliveries).set({
      state: patch.state ?? cur.state,
      externalRefJson: patch.externalRef !== undefined ? patch.externalRef : cur.externalRefJson,
      summary: patch.summary !== undefined ? patch.summary : cur.summary,
      error: patch.error !== undefined ? patch.error : cur.error,
      repliesJson: replies as BotDeliveryReply[],
      updatedAt: Date.now(),
    }).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id)));
  }

  async listDeliveries(userId: string, filter: { blueprintId?: string; deviceId?: string; states?: DeliveryState[]; limit?: number } = {}): Promise<BotDelivery[]> {
    const conds = [eq(blueprintDeliveries.userId, userId)];
    if (filter.blueprintId) conds.push(eq(blueprintDeliveries.blueprintId, filter.blueprintId));
    if (filter.deviceId) conds.push(eq(blueprintDeliveries.deviceId, filter.deviceId));
    if (filter.states?.length) conds.push(inArray(blueprintDeliveries.state, filter.states));
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
    const rows = await this.db.select().from(blueprintDeliveries).where(and(...conds)).orderBy(desc(blueprintDeliveries.createdAt)).limit(limit);
    return rows.map(toDelivery);
  }

  async claimDelivery(userId: string, id: string, deviceId: string): Promise<BotDelivery> {
    return this.db.transaction(async (tx) => {
      await lockUser(tx, userId);
      const [row] = await tx.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
      if (!row) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
      if (row.deviceId !== deviceId) throw new RelayError("FORBIDDEN", "다른 기기에 배정된 전달 건입니다.", 2, 403);
      if (row.state !== "requested") throw new RelayError("CONFLICT", `이미 처리 중인 전달 건입니다(${row.state}).`, 2, 409);
      const [updated] = await tx.update(blueprintDeliveries).set({ state: "claimed", updatedAt: Date.now() })
        .where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).returning();
      return toDelivery(updated!);
    });
  }

  async reportDelivery(userId: string, id: string, input: BotDeliveryReportInput): Promise<BotDelivery> {
    const [row] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    if (!row) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
    if (row.deviceId !== input.deviceId) throw new RelayError("FORBIDDEN", "다른 기기에 배정된 전달 건입니다.", 2, 403);
    await this.updateDeliveryRow(userId, id, {
      state: input.state, externalRef: input.externalRef, summary: input.summary, error: input.error, reply: input.reply,
    });
    const [updated] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    return toDelivery(updated!);
  }

  async replyDelivery(userId: string, id: string, body: string): Promise<BotDelivery> {
    const [row] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    if (!row) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
    if (row.adapterId === "webhook") {
      const profileId = row.targetId.startsWith("webhook:") ? row.targetId.slice("webhook:".length) : row.targetId;
      const [profile] = await this.db.select().from(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, profileId))).limit(1);
      const secret = (profile?.secretJson ?? {}) as ProfileSecret;
      if (secret.url) {
        const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(secret.extraHeaders ?? {}) };
        if (secret.authHeader && secret.authToken) headers[secret.authHeader] = secret.authToken;
        else if (secret.authToken) headers.Authorization = secret.authToken.startsWith("Bearer ") ? secret.authToken : `Bearer ${secret.authToken}`;
        try {
          await fetch(secret.url, {
            method: "POST", headers, signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({ schemaVersion: 1, event: "relay.blueprint.reply", deliveryId: row.id, blueprintId: row.blueprintId, body }),
          });
        } catch { /* 회신 전송 실패는 기록을 유지하고 요약에 남긴다. */ }
      }
    }
    await this.updateDeliveryRow(userId, id, { reply: { at: Date.now(), from: "user", text: body } });
    const [updated] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    return toDelivery(updated!);
  }
}
