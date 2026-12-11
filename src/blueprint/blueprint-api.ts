import {
  blueprintId, blueprintLabel, compileBlueprint, parseBlueprintBatch, parseBlueprintGraph, parseBotProfileInput,
  parseDeliveryReply, parseDeliveryRequest, parseInboxInput, parseInboxReadInput, resolveBlueprint, shortBlueprintRefs,
  type BotDelivery, type CompileSources, type LinkItem, type NoteCard, type NoteItem, type NoteMeta, type Session,
} from "@relay/core";
import type { BlueprintStore } from "./blueprint.store";
import type { BotRegistry } from "../bots/registry";
import { RelayError } from "../errors";

export const BLUEPRINT_API = /^\/api\/v1\/(?:blueprints(?:\/(?:preview|[^/]+(?:\/(?:compile|deliver|deliveries))?))?|bots(?:\/(?:refresh|profiles|report))?|deliveries(?:\/[^/]+(?:\/(?:reply|claim|report|open))?)?|inbox(?:\/(?:read|[^/]+(?:\/delete)?))?)$/;

export interface BlueprintApiDeps {
  store: BlueprintStore;
  registry: BotRegistry;
  loadSources: () => Promise<CompileSources> | CompileSources;
}

const SINGLE_BP = /^\/api\/v1\/blueprints\/([^/]+)(?:\/(compile|deliver|deliveries))?$/;
const DELIVERY_ROUTE = /^\/api\/v1\/deliveries\/([^/]+)\/(reply|claim|report|open)$/;
const INBOX_ITEM = /^\/api\/v1\/inbox\/([^/]+)(?:\/(delete))?$/;

/** 로컬 Relay 웹 서버의 Blueprint·Bot·Delivery API 처리기. */
export async function serveBlueprintLocal(
  deps: BlueprintApiDeps,
  method: string,
  pathname: string,
  query: Record<string, string>,
  body: unknown,
  ifNoneMatch: string | null,
): Promise<{ status: number; body: unknown; etag?: string } | undefined> {
  if (!BLUEPRINT_API.test(pathname)) return undefined;

  // ── /api/v1/blueprints ──────────────────────────────────
  if (pathname === "/api/v1/blueprints") {
    if (method === "GET") {
      if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", "블루프린트 목록은 query를 받지 않습니다.");
      const tag = `"${deps.store.revision()}"`;
      if (ifNoneMatch === tag) return { status: 304, body: null, etag: tag };
      const data = deps.store.list();
      return { status: 200, body: data, etag: `"${data.revision}"` };
    }
    if (method === "POST") {
      if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", "블루프린트 저장은 query를 받지 않습니다.");
      return { status: 200, body: deps.store.apply(parseBlueprintBatch(body)) };
    }
    throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST 저장만 허용합니다.", 2, 405);
  }

  if (pathname === "/api/v1/blueprints/preview") {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new RelayError("INVALID_ARGUMENT", "요청 본문이 객체여야 합니다.");
    const req = body as { id?: unknown; slug?: unknown; title?: unknown; project?: unknown; graph?: unknown; budget?: unknown; raw?: unknown; contentMode?: unknown; workflow?: unknown };
    const graph = parseBlueprintGraph(req.graph, "graph");
    const sources = await deps.loadSources();
    const compiled = compileBlueprint(
      {
        id: typeof req.id === "string" && req.id ? req.id : "preview",
        slug: typeof req.slug === "string" && req.slug ? req.slug : null,
        title: typeof req.title === "string" ? req.title : "미리보기",
        ...(typeof req.project === "string" ? { project: req.project } : {}),
        graph,
      },
      sources,
      {
        ...(typeof req.budget === "number" ? { budget: req.budget } : {}),
        ...(req.raw === true ? { raw: true } : {}),
        ...(req.contentMode === "tree" || req.contentMode === "full" ? { contentMode: req.contentMode } : {}),
        ...(req.workflow === "plan" || req.workflow === "direct" ? { workflow: req.workflow } : {}),
      },
    );
    return { status: 200, body: compiled };
  }

  const single = SINGLE_BP.exec(pathname);
  if (single) {
    const idParam = decodeURIComponent(single[1]!);
    const sub = single[2];
    const all = deps.store.list().items;
    const bp = resolveBlueprint(all, idParam);
    const shortId = shortBlueprintRefs(all.map((item) => item.id)).get(bp.id) ?? bp.id.slice(0, 8);

    if (!sub) {
      if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
      return { status: 200, body: { schemaVersion: 1, item: bp, shortId } };
    }
    if (sub === "compile") {
      if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
      const opts = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as { budget?: unknown; raw?: unknown; contentMode?: unknown; workflow?: unknown };
      const sources = await deps.loadSources();
      return {
        status: 200,
        body: compileBlueprint(bp, sources, {
          shortId,
          ...(typeof opts.budget === "number" ? { budget: opts.budget } : {}),
          ...(opts.raw === true ? { raw: true } : {}),
          ...(opts.contentMode === "tree" || opts.contentMode === "full" ? { contentMode: opts.contentMode } : {}),
          ...(opts.workflow === "plan" || opts.workflow === "direct" ? { workflow: opts.workflow } : {}),
        }),
      };
    }
    if (sub === "deliveries") {
      if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
      const limit = query.limit ? Math.max(1, Math.min(200, Number(query.limit) || 50)) : 50;
      return { status: 200, body: { schemaVersion: 1, items: deps.store.listDeliveries({ blueprintId: bp.id, limit }) } };
    }
    if (sub === "deliver") {
      if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
      const input = parseDeliveryRequest(body);
      const outputNode = bp.graph.nodes.find((n) => n.type === "output");
      const deliveryStyle = input.deliveryStyle ?? (outputNode?.type === "output" ? outputNode.data.deliveryStyle : "hybrid");
      const sources = await deps.loadSources();
      const compiled = compileBlueprint(bp, sources, {
        shortId,
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        ...(input.raw === true ? { raw: true } : {}),
        ...(deliveryStyle === "inline" ? { contentMode: "full" as const } : {}),
        ...(input.workflow ? { workflow: input.workflow } : {}),
      });
      const subject = input.subject || blueprintLabel(bp);
      const deliveryId = `dlv_${crypto.randomUUID()}`;
      const options = { ...(input.target.options ?? {}), ...(input.options ?? {}), ...(input.workflow ? { workflow: input.workflow } : {}) };
      let delivery = deps.store.createDelivery({
        id: deliveryId,
        blueprintId: bp.id,
        blueprintTitle: blueprintLabel(bp),
        compiledHash: compiled.compiledHash,
        deliveryStyle,
        adapterId: input.target.adapterId,
        targetId: input.target.targetId,
        targetName: input.target.label || input.target.targetId,
        deviceId: input.target.deviceId || "local",
        subject,
        extraNote: input.extraNote ?? "",
        options,
        state: "requested",
        externalRef: null,
        summary: null,
        error: null,
        replies: [],
      });
      try {
        const receipt = await deps.registry.deliver({
          deliveryId, blueprintId: bp.id, blueprintTitle: blueprintLabel(bp),
          target: input.target, subject, extraNote: input.extraNote ?? "", deliveryStyle, compiled, options,
        });
        delivery = deps.store.updateDelivery(deliveryId, receipt);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "봇 전달에 실패했습니다.";
        delivery = deps.store.updateDelivery(deliveryId, { state: "failed", error: msg });
      }
      return { status: 200, body: { schemaVersion: 1, delivery, compiled } };
    }
  }

  // ── /api/v1/bots ────────────────────────────────────────
  if (pathname === "/api/v1/bots") {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    return { status: 200, body: await deps.registry.list(query.refresh === "1") };
  }
  if (pathname === "/api/v1/bots/refresh") {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    return { status: 200, body: await deps.registry.list(true) };
  }
  if (pathname === "/api/v1/bots/profiles") {
    if (method === "GET") return { status: 200, body: { schemaVersion: 1, items: deps.store.listProfiles() } };
    if (method === "POST") {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new RelayError("INVALID_ARGUMENT", "본문이 객체여야 합니다.");
      const req = body as { delete?: unknown; upsert?: unknown };
      if (req.delete !== undefined) {
        const id = blueprintId(req.delete, "delete");
        const deleted = deps.store.deleteProfile(id);
        return { status: 200, body: { schemaVersion: 1, deleted, bots: await deps.registry.refreshAdapter("webhook") } };
      }
      const profile = deps.store.saveProfile(parseBotProfileInput(req.upsert ?? body));
      return { status: 200, body: { schemaVersion: 1, profile, bots: await deps.registry.refreshAdapter(profile.adapterId) } };
    }
    throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST 저장만 허용합니다.", 2, 405);
  }

  // ── /api/v1/deliveries ──────────────────────────────────
  if (pathname === "/api/v1/deliveries") {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    const states = query.state ? query.state.split(",").filter(Boolean) as BotDelivery["state"][] : undefined;
    const limit = query.limit ? Math.max(1, Math.min(200, Number(query.limit) || 50)) : 50;
    let items = deps.store.listDeliveries({
      ...(query.blueprintId ? { blueprintId: query.blueprintId } : {}),
      ...(query.device ? { deviceId: query.device } : {}),
      ...(states?.length ? { states } : {}),
      limit,
    });
    if (query.sync === "1") {
      const cutoff = Date.now() - 24 * 60 * 60_000;
      const active = items.filter((d) => d.adapterId !== "webhook" && ["sent", "working", "waiting"].includes(d.state) && d.createdAt >= cutoff).slice(0, 6);
      if (active.length) {
        const updates = await Promise.all(active.map(async (d) => ({ d, receipt: await deps.registry.checkDelivery(d) })));
        let changed = false;
        for (const { d, receipt } of updates) {
          if (!receipt) continue;
          deps.store.updateDelivery(d.id, receipt);
          changed = true;
        }
        if (changed) {
          items = deps.store.listDeliveries({
            ...(query.blueprintId ? { blueprintId: query.blueprintId } : {}),
            ...(query.device ? { deviceId: query.device } : {}),
            ...(states?.length ? { states } : {}),
            limit,
          });
        }
      }
    }
    return { status: 200, body: { schemaVersion: 1, items } };
  }
  const deliveryMatch = DELIVERY_ROUTE.exec(pathname);
  if (deliveryMatch) {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    const id = decodeURIComponent(deliveryMatch[1]!);
    const action = deliveryMatch[2]!;
    if (action === "open") {
      const current = deps.store.getDelivery(id);
      if (!current) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
      const res = await deps.registry.openChat(current);
      if (!res.ok) throw new RelayError("INTERNAL_ERROR", res.error || "봇 채팅을 열 수 없습니다.", 5, 502);
      return { status: 200, body: { schemaVersion: 1, ok: true, ...(res.threadId ? { threadId: res.threadId } : {}) } };
    }
    if (action === "reply") {
      const current = deps.store.getDelivery(id);
      if (!current) throw new RelayError("NOT_FOUND", `전달 기록을 찾을 수 없습니다: ${id}`, 3, 404);
      const { body: replyText } = parseDeliveryReply(body);
      const receipt = await deps.registry.reply(current, replyText);
      const updated = deps.store.updateDelivery(id, {
        ...receipt,
        reply: { at: Date.now(), from: "user", text: replyText },
      });
      return { status: 200, body: { schemaVersion: 1, delivery: updated } };
    }
    throw new RelayError("NOT_FOUND", "로컬 모드에서는 지원하지 않는 경로입니다.", 3, 404);
  }

  // ── /api/v1/inbox ───────────────────────────────────────
  if (pathname === "/api/v1/inbox") {
    if (method === "GET") {
      const limit = query.limit ? Math.max(1, Math.min(200, Number(query.limit) || 100)) : 100;
      return {
        status: 200,
        body: deps.store.listInbox({
          ...(query.unread === "1" || query.unread === "true" ? { unreadOnly: true } : {}),
          ...(query.deliveryId ? { deliveryId: query.deliveryId } : {}),
          ...(query.blueprintId ? { blueprintId: query.blueprintId } : {}),
          limit,
        }),
      };
    }
    if (method === "POST") {
      const created = deps.store.createInboxMessage(parseInboxInput(body));
      return { status: 200, body: { schemaVersion: 1, item: created.item, ...(created.delivery ? { delivery: created.delivery } : {}) } };
    }
    throw new RelayError("METHOD_NOT_ALLOWED", "GET 조회와 POST 저장만 허용합니다.", 2, 405);
  }
  if (pathname === "/api/v1/inbox/read") {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    const res = deps.store.markInboxRead(parseInboxReadInput(body));
    return { status: 200, body: { schemaVersion: 1, ...res } };
  }
  const inboxMatch = INBOX_ITEM.exec(pathname);
  if (inboxMatch) {
    const id = decodeURIComponent(inboxMatch[1]!);
    const sub = inboxMatch[2];
    if (!sub) {
      if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
      const item = deps.store.getInboxMessage(id);
      if (!item) throw new RelayError("NOT_FOUND", `수신함 메시지를 찾을 수 없습니다: ${id}`, 3, 404);
      return { status: 200, body: { schemaVersion: 1, item } };
    }
    if (sub === "delete") {
      if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
      return { status: 200, body: { schemaVersion: 1, ...deps.store.deleteInboxMessage(id) } };
    }
  }

  return undefined;
}

export type LocalSourceLoaders = {
  notes: () => NoteItem[];
  sessions: () => Session[];
  meta?: () => NoteMeta[];
  cards?: () => NoteCard[];
  semanticLinks?: () => LinkItem[];
};
