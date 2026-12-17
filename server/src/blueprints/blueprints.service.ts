import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import {
  blueprintLabel, botDeliveryMessage, compileBlueprint, maskSecretUrl, normalizeDeliveryId, parseBlueprintGraph, RelayError, resolveBlueprint, shortBlueprintRefs,
  type Blueprint, type BlueprintApplied, type BlueprintBatch, type BlueprintGraph, type BlueprintList, type BlueprintWorkflow,
  type BotAdapterStatus, type BotDelivery, type BotDeliveryInput, type BotDeliveryReply, type BotDeliveryReportInput,
  type BotListResponse, type BotProfile, type BotProfileInput, type BotTarget, type CompileSources, type CompiledBlueprint,
  type DeliveryState, type DeliveryStyle, type InboxListResponse, type InboxMessage, type InboxMessageInput,
  type InboxReadInput, type InboxSenderKind, type InboxState,
} from "@relay/core";
import { CONFIG } from "../app.tokens.js";
import { allowsOutbound, type ServerConfig } from "../config.js";
import { DB, lockUser, schema, type Db } from "../db/database.js";
import { NotesService } from "../notes/notes.service.js";
import { SessionsService } from "../sessions/sessions.service.js";

const { blueprints, blueprintsMeta, blueprintDeliveries, botProfiles, botDeviceTargets, inboxMessages, noteMeta, noteCards } = schema;
const DEVICE_ONLINE_MS = 3 * 60_000;

type BlueprintRow = typeof blueprints.$inferSelect;
type DeliveryRow = typeof blueprintDeliveries.$inferSelect;
type ProfileRow = typeof botProfiles.$inferSelect;
type InboxRow = typeof inboxMessages.$inferSelect;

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

const toInbox = (row: InboxRow): InboxMessage => ({
  id: row.id,
  deliveryId: row.deliveryId,
  blueprintId: row.blueprintId,
  blueprintTitle: row.blueprintTitle,
  senderKind: row.senderKind as InboxSenderKind,
  adapterId: row.adapterId,
  senderId: row.senderId,
  senderName: row.senderName,
  subject: row.subject,
  body: row.body,
  state: row.state as InboxState,
  sourceKey: row.sourceKey,
  meta: (row.metaJson ?? null) as Record<string, unknown> | null,
  readAt: row.readAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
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
    @Inject(CONFIG) private readonly config: ServerConfig,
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

  async compile(userId: string, idOrSlug: string, opts: { budget?: number; raw?: boolean; contentMode?: "tree" | "full"; workflow?: BlueprintWorkflow } = {}): Promise<CompiledBlueprint> {
    const { item, shortId } = await this.get(userId, idOrSlug);
    const sources = await this.loadSources(userId);
    return compileBlueprint(item, sources, {
      shortId,
      ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
      ...(opts.raw ? { raw: true } : {}),
      ...(opts.contentMode ? { contentMode: opts.contentMode } : {}),
      ...(opts.workflow ? { workflow: opts.workflow } : {}),
    });
  }

  async preview(userId: string, input: { id?: string; slug?: string | null; title?: string; project?: string; graph: BlueprintGraph; budget?: number; raw?: boolean; contentMode?: "tree" | "full"; workflow?: BlueprintWorkflow }): Promise<CompiledBlueprint> {
    const sources = await this.loadSources(userId);
    return compileBlueprint(
      { id: input.id || "preview", slug: input.slug ?? null, title: input.title || "미리보기", ...(input.project ? { project: input.project } : {}), graph: input.graph },
      sources,
      {
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        ...(input.raw ? { raw: true } : {}),
        ...(input.contentMode ? { contentMode: input.contentMode } : {}),
        ...(input.workflow ? { workflow: input.workflow } : {}),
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
      const entry = byAdapter.get(row.adapterId) ?? { label: row.adapterId === "orca" ? "Orca 봇" : row.adapterId === "native" ? "Relay 봇" : row.adapterId, ok: false, count: 0 };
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

  /** 주소와 인증 값까지. 이 PC의 데이터 서비스만 같은 PC의 Relay에 건넨다(컨트롤러가 막는다). */
  async profileSecret(userId: string, id: string): Promise<{ profile: BotProfile; secret: ProfileSecret }> {
    const [row] = await this.db.select().from(botProfiles).where(and(eq(botProfiles.userId, userId), eq(botProfiles.id, id))).limit(1);
    if (!row) throw new RelayError("NOT_FOUND", "등록된 Webhook 봇을 찾을 수 없습니다.", 3, 404);
    return { profile: toProfile(row), secret: (row.secretJson ?? {}) as ProfileSecret };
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
      ...(input.workflow ? { workflow: input.workflow } : {}),
    });
    const subject = input.subject || blueprintLabel(bp);
    const now = Date.now();
    const id = `dlv_${randomUUID()}`;
    // 작업 절차 덮어쓰기는 전달 기록에 남겨, 전달을 맡은 기기가 같은 설정으로 다시 컴파일하게 한다.
    const options = { ...(input.target.options ?? {}), ...(input.options ?? {}), ...(input.workflow ? { workflow: input.workflow } : {}) };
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
      } else if (!allowsOutbound(this.config, "external")) {
        await this.updateDeliveryRow(userId, id, { state: "failed", error: "시험 서버에서는 Webhook을 부르지 않습니다." });
      } else {
        const secret = (row.secretJson ?? {}) as ProfileSecret;
        const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", ...(secret.extraHeaders ?? {}) };
        if (secret.authHeader && secret.authToken) headers[secret.authHeader] = secret.authToken;
        else if (secret.authToken) headers.Authorization = secret.authToken.startsWith("Bearer ") ? secret.authToken : `Bearer ${secret.authToken}`;
        const message = botDeliveryMessage(compiled, deliveryStyle, input.extraNote ?? "", { deliveryId: id });
        try {
          const res = await fetch(secret.url!, {
            method: "POST", headers, signal: AbortSignal.timeout(30_000),
            body: JSON.stringify({
              schemaVersion: 1, event: "relay.blueprint.deliver", deliveryId: id, blueprintId: bp.id,
              shortId: compiled.shortId, slug: compiled.slug, title: blueprintLabel(bp), subject,
              extraNote: input.extraNote ?? "", deliveryStyle, referenceLine: compiled.referenceLine,
              cliCommand: compiled.cliCommand, inboxReplyCommand: `relay inbox reply ${id} --stdin`, inboxEndpoint: "/api/v1/inbox",
              compiledHash: compiled.compiledHash, tokens: compiled.tokens,
              message, ...(deliveryStyle === "inline" ? { markdown: compiled.markdown } : {}), manifest: compiled.manifest,
            }),
          });
          const txt = await res.text().catch(() => "");
          if (!res.ok) await this.updateDeliveryRow(userId, id, { state: "failed", externalRef: { status: res.status }, error: `Webhook HTTP ${res.status}${txt ? `: ${txt.slice(0, 300)}` : ""}` });
          else {
            let botReply: string | undefined;
            try {
              const parsed = JSON.parse(txt) as { reply?: unknown };
              if (typeof parsed?.reply === "string" && parsed.reply.trim()) botReply = parsed.reply.trim().slice(0, 10_000);
            } catch { /* 평문 응답은 summary로만 남긴다. */ }
            await this.updateDeliveryRow(userId, id, {
              state: "sent",
              externalRef: { status: res.status, profileId: row.id },
              summary: botReply ? compactSummary(botReply) : (txt.trim().slice(0, 500) || `HTTP ${res.status} 전달 완료`),
              ...(botReply ? { reply: { at: Date.now(), from: "bot" as const, text: botReply } } : {}),
            });
          }
        } catch (error) {
          await this.updateDeliveryRow(userId, id, { state: "failed", error: error instanceof Error ? error.message : "Webhook 전송 실패" });
        }
      }
    }

    const [saved] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    return { schemaVersion: 1, delivery: toDelivery(saved!), compiled };
  }

  private async findDelivery(userId: string, idOrPrefix: string): Promise<DeliveryRow | null> {
    const key = normalizeDeliveryId(idOrPrefix);
    if (!key) return null;
    const [exact] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, key))).limit(1);
    if (exact) return exact;
    if (key.length >= 6) {
      const rows = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), like(blueprintDeliveries.id, `${key}%`))).limit(2);
      if (rows.length === 1) return rows[0]!;
    }
    return null;
  }

  private async updateDeliveryRow(
    userId: string,
    id: string,
    patch: { state?: DeliveryState; externalRef?: Record<string, unknown> | null; summary?: string | null; error?: string | null; reply?: BotDeliveryReply; skipInboxSync?: boolean },
  ) {
    const [cur] = await this.db.select().from(blueprintDeliveries).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id))).limit(1);
    if (!cur) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
    const replies = patch.reply ? [...((cur.repliesJson ?? []) as BotDeliveryReply[]), patch.reply].slice(-50) : (cur.repliesJson ?? []);
    const nextState = patch.state ?? (cur.state as DeliveryState);
    await this.db.update(blueprintDeliveries).set({
      state: nextState,
      externalRefJson: patch.externalRef !== undefined ? patch.externalRef : cur.externalRefJson,
      summary: patch.summary !== undefined ? patch.summary : cur.summary,
      error: patch.error !== undefined ? patch.error : cur.error,
      repliesJson: replies as BotDeliveryReply[],
      updatedAt: Date.now(),
    }).where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, id)));

    if (!patch.skipInboxSync && patch.reply?.from === "bot" && patch.reply.text.trim()) {
      const isSnippet = Boolean(patch.reply.messageId?.startsWith("chat:"));
      // Relay 봇이 답으로 남긴 글(run:)도 봇이 직접 보낸 회신이 있으면 더 만들지 않는다.
      let skipSnippet = false;
      if (isSnippet || patch.reply.messageId?.startsWith("run:")) {
        const [explicit] = await this.db.select({ id: inboxMessages.id }).from(inboxMessages)
          .where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.deliveryId, cur.id), isNull(inboxMessages.sourceKey)))
          .limit(1);
        skipSnippet = Boolean(explicit);
      }
      if (!skipSnippet) {
        const sourceKey = `delivery-reply:${cur.id}:${patch.reply.messageId ?? patch.reply.at}`;
        const inboxState: InboxState = nextState === "failed" ? "failed" : nextState === "waiting" ? "waiting" : nextState === "working" ? "working" : "finished";
        await this.createInboxMessage(userId, {
          deliveryId: cur.id,
          blueprintId: cur.blueprintId,
          blueprintTitle: cur.blueprintTitle,
          senderKind: cur.adapterId === "webhook" ? "webhook" : "bot",
          adapterId: cur.adapterId,
          senderId: cur.targetId,
          senderName: cur.targetName,
          subject: cur.subject || cur.blueprintTitle,
          body: patch.reply.text.trim(),
          state: inboxState,
          sourceKey,
          meta: isSnippet ? { truncatedSnippet: true, messageId: patch.reply.messageId } : (patch.reply.messageId ? { messageId: patch.reply.messageId } : null),
        }, { skipDeliverySync: true });
      }
    }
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
      if (secret.url && allowsOutbound(this.config, "external")) {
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

  // ── 수신함 (Relay Inbox) ───────────────────────────────────

  async unreadInboxCount(userId: string): Promise<number> {
    const [row] = await this.db.select({ cnt: sql<number>`count(*)::int` }).from(inboxMessages)
      .where(and(eq(inboxMessages.userId, userId), isNull(inboxMessages.readAt)));
    return row?.cnt ?? 0;
  }

  async listInbox(userId: string, filter: { unreadOnly?: boolean; deliveryId?: string; blueprintId?: string; limit?: number } = {}): Promise<InboxListResponse> {
    const conds = [eq(inboxMessages.userId, userId)];
    if (filter.unreadOnly) conds.push(isNull(inboxMessages.readAt));
    if (filter.deliveryId) conds.push(eq(inboxMessages.deliveryId, normalizeDeliveryId(filter.deliveryId)));
    if (filter.blueprintId) conds.push(eq(inboxMessages.blueprintId, filter.blueprintId));
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    const [rows, unreadCount] = await Promise.all([
      this.db.select().from(inboxMessages).where(and(...conds)).orderBy(desc(inboxMessages.createdAt), desc(inboxMessages.id)).limit(limit),
      this.unreadInboxCount(userId),
    ]);
    return { schemaVersion: 1, unreadCount, items: rows.map(toInbox) };
  }

  async getInboxMessage(userId: string, idOrPrefix: string): Promise<InboxMessage | null> {
    const key = idOrPrefix.trim();
    if (!key) return null;
    const [exact] = await this.db.select().from(inboxMessages).where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.id, key))).limit(1);
    if (exact) return toInbox(exact);
    if (key.length >= 6) {
      const rows = await this.db.select().from(inboxMessages).where(and(eq(inboxMessages.userId, userId), like(inboxMessages.id, `${key}%`))).limit(2);
      if (rows.length === 1) return toInbox(rows[0]!);
    }
    return null;
  }

  async createInboxMessage(
    userId: string,
    input: InboxMessageInput,
    options: { skipDeliverySync?: boolean } = {},
  ): Promise<{ item: InboxMessage; delivery: BotDelivery | null }> {
    const now = Date.now();
    if (input.sourceKey) {
      const [existing] = await this.db.select().from(inboxMessages)
        .where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.sourceKey, input.sourceKey)))
        .limit(1);
      if (existing) {
        const linked = existing.deliveryId ? await this.findDelivery(userId, existing.deliveryId) : null;
        return { item: toInbox(existing), delivery: linked ? toDelivery(linked) : null };
      }
    }
    const deliveryRow = input.deliveryId ? await this.findDelivery(userId, input.deliveryId) : null;
    let bpRow: Blueprint | null = null;
    const bpRef = deliveryRow?.blueprintId ?? input.blueprintId ?? null;
    if (bpRef) {
      try { bpRow = (await this.get(userId, bpRef)).item; } catch { bpRow = null; }
    }
    const deliveryId = deliveryRow?.id ?? null;
    const blueprintId = bpRow?.id ?? deliveryRow?.blueprintId ?? null;
    const blueprintTitle = input.blueprintTitle?.trim() || deliveryRow?.blueprintTitle || (bpRow ? blueprintLabel(bpRow) : "");
    const adapterId = input.adapterId?.trim() || deliveryRow?.adapterId || "cli";
    const senderKind: InboxSenderKind = input.senderKind ?? (adapterId === "webhook" ? "webhook" : deliveryRow ? "bot" : "agent");
    const senderId = input.senderId?.trim() || deliveryRow?.targetId || "";
    const senderName = input.senderName?.trim() || deliveryRow?.targetName || "에이전트";
    const subject = input.subject?.trim() || deliveryRow?.subject || blueprintTitle || "봇 응답";
    const state: InboxState = input.state ?? "finished";
    const body = input.body.trim();
    const meta: Record<string, unknown> | null = input.deliveryId && !deliveryRow
      ? { ...(input.meta ?? {}), rawDeliveryId: input.deliveryId }
      : (input.meta ?? null);

    let savedRow: InboxRow;
    if (!input.sourceKey && deliveryId) {
      const [snippet] = await this.db.select().from(inboxMessages)
        .where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.deliveryId, deliveryId), like(inboxMessages.sourceKey, `delivery-reply:${deliveryId}:chat:%`)))
        .orderBy(desc(inboxMessages.createdAt))
        .limit(1);
      if (snippet) {
        const [updated] = await this.db.update(inboxMessages).set({
          blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName,
          subject, body, state, sourceKey: null, metaJson: meta, readAt: null, updatedAt: now,
        }).where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.id, snippet.id))).returning();
        savedRow = updated!;
      } else {
        const id = `inb_${randomUUID()}`;
        const [inserted] = await this.db.insert(inboxMessages).values({
          userId, id, deliveryId, blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName,
          subject, body, state, sourceKey: null, metaJson: meta, readAt: null, createdAt: now, updatedAt: now,
        }).returning();
        savedRow = inserted!;
      }
    } else {
      const id = `inb_${randomUUID()}`;
      const [inserted] = await this.db.insert(inboxMessages).values({
        userId, id, deliveryId, blueprintId, blueprintTitle, senderKind, adapterId, senderId, senderName,
        subject, body, state, sourceKey: input.sourceKey ?? null, metaJson: meta, readAt: null, createdAt: now, updatedAt: now,
      }).returning();
      savedRow = inserted!;
    }

    let updatedDelivery: BotDelivery | null = deliveryRow ? toDelivery(deliveryRow) : null;
    if (deliveryRow && !options.skipDeliverySync) {
      const nextDeliveryState: DeliveryState = state === "failed"
        ? "failed"
        : state === "waiting"
          ? "waiting"
          : state === "working"
            ? "working"
            : state === "finished"
              ? "finished"
              : (deliveryRow.state as DeliveryState);
      await this.updateDeliveryRow(userId, deliveryRow.id, {
        state: nextDeliveryState,
        summary: compactSummary(body) || deliveryRow.summary,
        ...(state === "failed" ? { error: compactSummary(body, 500) } : {}),
        reply: { at: now, from: "bot", text: body.slice(0, 10_000), messageId: savedRow.id },
        skipInboxSync: true,
      });
      const [fresh] = await this.db.select().from(blueprintDeliveries)
        .where(and(eq(blueprintDeliveries.userId, userId), eq(blueprintDeliveries.id, deliveryRow.id))).limit(1);
      if (fresh) updatedDelivery = toDelivery(fresh);
    }
    return { item: toInbox(savedRow), delivery: updatedDelivery };
  }

  async markInboxRead(userId: string, input: InboxReadInput): Promise<{ unreadCount: number }> {
    const now = Date.now();
    const readAt = input.read ? now : null;
    if (input.all) {
      await this.db.update(inboxMessages).set({ readAt, updatedAt: now }).where(eq(inboxMessages.userId, userId));
    } else if (input.ids?.length) {
      await this.db.update(inboxMessages).set({ readAt, updatedAt: now })
        .where(and(eq(inboxMessages.userId, userId), inArray(inboxMessages.id, input.ids)));
    }
    return { unreadCount: await this.unreadInboxCount(userId) };
  }

  async deleteInboxMessage(userId: string, idOrPrefix: string): Promise<{ deleted: boolean; unreadCount: number }> {
    const target = await this.getInboxMessage(userId, idOrPrefix);
    let deleted = false;
    if (target) {
      const rows = await this.db.delete(inboxMessages)
        .where(and(eq(inboxMessages.userId, userId), eq(inboxMessages.id, target.id)))
        .returning({ id: inboxMessages.id });
      deleted = rows.length > 0;
    }
    return { deleted, unreadCount: await this.unreadInboxCount(userId) };
  }
}
