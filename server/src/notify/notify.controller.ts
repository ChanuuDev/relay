import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { RelayError, parseNotifyEndpointInput, parseNotifyEndpointKind, parseNotifyInstall, parseNotifyOccurrence } from "@relay/core";
import { Auth, SkipIdempotency, type AuthContext } from "../common/decorators.js";
import { NotifyService } from "./notify.service.js";

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** 작업 상태 알림: 이 기기에서 받기·끄기, Windows 앱이 받아 가기, 누른 알림이 갈 곳. */
@Controller("api/v1/notifications")
export class NotifyController {
  constructor(private readonly notify: NotifyService) {}

  @Get("config")
  config(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    return this.notify.configOf(auth, parseNotifyEndpointKind(query.kind), parseNotifyInstall(query.install));
  }

  @Post("endpoints") @HttpCode(200) @SkipIdempotency()
  register(@Auth() auth: AuthContext, @Body() body: unknown) { return this.notify.register(auth, parseNotifyEndpointInput(body)); }

  @Post("endpoints/remove") @HttpCode(200) @SkipIdempotency()
  remove(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = record(body);
    return this.notify.remove(auth, parseNotifyEndpointKind(input.kind), parseNotifyInstall(input.installId));
  }

  @Get("feed")
  feed(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const wait = Number(query.wait ?? 0);
    if (!Number.isFinite(wait) || wait < 0 || wait > 60) throw new RelayError("INVALID_ARGUMENT", "wait: 0~60초여야 합니다.");
    return this.notify.feed(auth, parseNotifyInstall(query.install), wait * 1000);
  }

  @Post("events/:id/open") @HttpCode(200) @SkipIdempotency()
  open(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    if (!/^ntf_[A-Za-z0-9_-]{8,64}$/.test(id)) throw new RelayError("NOT_FOUND", "이 알림을 찾을 수 없습니다. 오래되어 지워졌을 수 있습니다.", 3, 404);
    const input = record(body);
    const from = input.kind === undefined || input.installId === undefined ? null : { kind: parseNotifyEndpointKind(input.kind), installId: parseNotifyInstall(input.installId) };
    return this.notify.open(auth, id, from);
  }

  @Post("occurrences") @HttpCode(200) @SkipIdempotency()
  occurrence(@Auth() auth: AuthContext, @Body() body: unknown) { return this.notify.occurrence(auth, parseNotifyOccurrence(body)); }
}
