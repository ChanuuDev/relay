import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import {
  blueprintId, parseBlueprintBatch, parseBlueprintGraph, parseBotProfileInput, parseBotTargetsReport,
  parseDeliveryClaim, parseDeliveryReply, parseDeliveryReport, parseDeliveryRequest, parseInboxInput, parseInboxReadInput, RelayError,
  type DeliveryState,
} from "@relay/core";
import { CONFIG } from "../app.tokens.js";
import { Auth, SkipIdempotency, type AuthContext } from "../common/decorators.js";
import type { ServerConfig } from "../config.js";
import { BlueprintsService } from "./blueprints.service.js";

const noQuery = (query: Record<string, unknown>, what: string) => {
  if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", `${what}은(는) query를 받지 않습니다.`);
};

@Controller("api/v1/blueprints")
export class BlueprintsController {
  constructor(private readonly blueprints: BlueprintsService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>, @Headers("if-none-match") ifNoneMatch: string | undefined, @Res() response: Response) {
    noQuery(query, "블루프린트 목록");
    const tag = `"${await this.blueprints.revision(auth.userId)}"`;
    if (ifNoneMatch === tag) { response.status(304).setHeader("ETag", tag).end(); return; }
    const data = await this.blueprints.list(auth.userId);
    response.setHeader("ETag", `"${data.revision}"`).json(data);
  }

  @Post()
  @HttpCode(200)
  save(@Auth() auth: AuthContext, @Body() body: unknown, @Query() query: Record<string, unknown>) {
    noQuery(query, "블루프린트 저장");
    return this.blueprints.apply(auth.userId, parseBlueprintBatch(body));
  }

  @Post("preview")
  @HttpCode(200)
  @SkipIdempotency()
  preview(@Auth() auth: AuthContext, @Body() body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new RelayError("INVALID_ARGUMENT", "요청 본문이 객체여야 합니다.");
    const req = body as { id?: unknown; slug?: unknown; title?: unknown; project?: unknown; graph?: unknown; budget?: unknown; raw?: unknown; contentMode?: unknown; workflow?: unknown };
    return this.blueprints.preview(auth.userId, {
      ...(typeof req.project === "string" ? { project: req.project } : {}),
      ...(req.workflow === "plan" || req.workflow === "direct" ? { workflow: req.workflow } : {}),
      id: typeof req.id === "string" ? req.id : undefined,
      slug: typeof req.slug === "string" ? req.slug : null,
      title: typeof req.title === "string" ? req.title : undefined,
      graph: parseBlueprintGraph(req.graph, "graph"),
      ...(typeof req.budget === "number" ? { budget: req.budget } : {}),
      ...(req.raw === true ? { raw: true } : {}),
      ...(req.contentMode === "tree" || req.contentMode === "full" ? { contentMode: req.contentMode } : {}),
    });
  }

  @Get(":id")
  getOne(@Auth() auth: AuthContext, @Param("id") id: string) {
    return this.blueprints.get(auth.userId, id);
  }

  @Post(":id/compile")
  @HttpCode(200)
  @SkipIdempotency()
  compile(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const opts = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as { budget?: unknown; raw?: unknown; contentMode?: unknown; workflow?: unknown };
    return this.blueprints.compile(auth.userId, id, {
      ...(opts.workflow === "plan" || opts.workflow === "direct" ? { workflow: opts.workflow } : {}),
      ...(typeof opts.budget === "number" ? { budget: opts.budget } : {}),
      ...(opts.raw === true ? { raw: true } : {}),
      ...(opts.contentMode === "tree" || opts.contentMode === "full" ? { contentMode: opts.contentMode } : {}),
    });
  }

  @Post(":id/deliver")
  @HttpCode(200)
  deliver(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    return this.blueprints.deliver(auth.userId, id, parseDeliveryRequest(body));
  }

  @Get(":id/deliveries")
  async deliveries(@Auth() auth: AuthContext, @Param("id") id: string, @Query("limit") limitRaw?: string) {
    const { item } = await this.blueprints.get(auth.userId, id);
    const limit = limitRaw ? Math.max(1, Math.min(200, Number(limitRaw) || 50)) : 50;
    return { schemaVersion: 1 as const, items: await this.blueprints.listDeliveries(auth.userId, { blueprintId: item.id, limit }) };
  }
}

@Controller("api/v1/bots")
export class BotsController {
  constructor(private readonly blueprints: BlueprintsService, @Inject(CONFIG) private readonly config: ServerConfig) {}

  @Get()
  list(@Auth() auth: AuthContext) {
    return this.blueprints.listBots(auth.userId);
  }

  @Post("refresh")
  @HttpCode(200)
  @SkipIdempotency()
  refresh(@Auth() auth: AuthContext) {
    return this.blueprints.listBots(auth.userId);
  }

  @Post("report")
  @HttpCode(200)
  @SkipIdempotency()
  report(@Auth() auth: AuthContext, @Body() body: unknown) {
    const parsed = parseBotTargetsReport(body);
    if (auth.deviceId && auth.deviceId !== parsed.deviceId) {
      throw new RelayError("FORBIDDEN", "요청 기기 ID가 인증된 기기와 다릅니다.", 2, 403);
    }
    return this.blueprints.reportDeviceBots(auth.userId, parsed);
  }

  @Get("profiles")
  async listProfiles(@Auth() auth: AuthContext) {
    return { schemaVersion: 1 as const, items: await this.blueprints.listProfiles(auth.userId) };
  }

  /** 이 PC의 데이터 서비스에만 있는 경로. 같은 PC의 Relay가 Webhook 봇과 채팅할 때 쓴다. 중앙 서버는 주소와 인증 값을 어디에도 내보내지 않는다. */
  @Get("profiles/:id/secret")
  async profileSecret(@Auth() auth: AuthContext, @Param("id") id: string) {
    if (!this.config.local) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
    return this.blueprints.profileSecret(auth.userId, blueprintId(id, "id"));
  }

  @Post("profiles")
  @HttpCode(200)
  async saveProfile(@Auth() auth: AuthContext, @Body() body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new RelayError("INVALID_ARGUMENT", "본문이 객체여야 합니다.");
    const req = body as { delete?: unknown; upsert?: unknown };
    if (req.delete !== undefined) {
      const deleted = await this.blueprints.deleteProfile(auth.userId, blueprintId(req.delete, "delete"));
      return { schemaVersion: 1 as const, deleted, bots: await this.blueprints.listBots(auth.userId) };
    }
    const profile = await this.blueprints.saveProfile(auth.userId, parseBotProfileInput(req.upsert ?? body));
    return { schemaVersion: 1 as const, profile, bots: await this.blueprints.listBots(auth.userId) };
  }
}

@Controller("api/v1/deliveries")
export class DeliveriesController {
  constructor(private readonly blueprints: BlueprintsService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query("blueprintId") blueprintIdParam?: string, @Query("device") deviceId?: string, @Query("state") stateRaw?: string, @Query("limit") limitRaw?: string) {
    const states = stateRaw ? stateRaw.split(",").filter(Boolean) as DeliveryState[] : undefined;
    const limit = limitRaw ? Math.max(1, Math.min(200, Number(limitRaw) || 50)) : 50;
    return {
      schemaVersion: 1 as const,
      items: await this.blueprints.listDeliveries(auth.userId, {
        ...(blueprintIdParam ? { blueprintId: blueprintIdParam } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(states?.length ? { states } : {}),
        limit,
      }),
    };
  }

  @Post(":id/claim")
  @HttpCode(200)
  @SkipIdempotency()
  async claim(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const { deviceId } = parseDeliveryClaim(body);
    if (!auth.deviceId || auth.deviceId !== deviceId) throw new RelayError("FORBIDDEN", "인증된 기기만 전달 건을 선점할 수 있습니다.", 2, 403);
    return { schemaVersion: 1 as const, delivery: await this.blueprints.claimDelivery(auth.userId, id, deviceId) };
  }

  @Post(":id/report")
  @HttpCode(200)
  @SkipIdempotency()
  async report(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const parsed = parseDeliveryReport(body);
    if (!auth.deviceId || auth.deviceId !== parsed.deviceId) throw new RelayError("FORBIDDEN", "인증된 기기만 전달 상태를 보고할 수 있습니다.", 2, 403);
    return { schemaVersion: 1 as const, delivery: await this.blueprints.reportDelivery(auth.userId, id, parsed) };
  }

  @Post(":id/reply")
  @HttpCode(200)
  async reply(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const { body: text } = parseDeliveryReply(body);
    return { schemaVersion: 1 as const, delivery: await this.blueprints.replyDelivery(auth.userId, id, text) };
  }
}

@Controller("api/v1/inbox")
export class InboxController {
  constructor(private readonly blueprints: BlueprintsService) {}

  @Get()
  list(
    @Auth() auth: AuthContext,
    @Query("unread") unread?: string,
    @Query("deliveryId") deliveryId?: string,
    @Query("blueprintId") blueprintIdParam?: string,
    @Query("limit") limitRaw?: string,
  ) {
    const limit = limitRaw ? Math.max(1, Math.min(200, Number(limitRaw) || 100)) : 100;
    return this.blueprints.listInbox(auth.userId, {
      ...(unread === "1" || unread === "true" ? { unreadOnly: true } : {}),
      ...(deliveryId ? { deliveryId } : {}),
      ...(blueprintIdParam ? { blueprintId: blueprintIdParam } : {}),
      limit,
    });
  }

  @Post()
  @HttpCode(200)
  @SkipIdempotency()
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const created = await this.blueprints.createInboxMessage(auth.userId, parseInboxInput(body));
    return { schemaVersion: 1 as const, item: created.item, ...(created.delivery ? { delivery: created.delivery } : {}) };
  }

  @Post("read")
  @HttpCode(200)
  @SkipIdempotency()
  async markRead(@Auth() auth: AuthContext, @Body() body: unknown) {
    return { schemaVersion: 1 as const, ...(await this.blueprints.markInboxRead(auth.userId, parseInboxReadInput(body))) };
  }

  @Get(":id")
  async getOne(@Auth() auth: AuthContext, @Param("id") id: string) {
    const item = await this.blueprints.getInboxMessage(auth.userId, id);
    if (!item) throw new RelayError("NOT_FOUND", `수신함 메시지를 찾을 수 없습니다: ${id}`, 3, 404);
    return { schemaVersion: 1 as const, item };
  }

  @Post(":id/delete")
  @HttpCode(200)
  @SkipIdempotency()
  async remove(@Auth() auth: AuthContext, @Param("id") id: string) {
    return { schemaVersion: 1 as const, ...(await this.blueprints.deleteInboxMessage(auth.userId, id)) };
  }
}
