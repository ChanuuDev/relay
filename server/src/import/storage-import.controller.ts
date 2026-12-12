import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { invalid, type StorageDomain, type TransferExport, type TransferFingerprint, type TransferJob } from "@relay/core";
import { Auth, SkipIdempotency, type AuthContext } from "../common/decorators.js";
import { StorageImportService } from "./storage-import.service.js";

/** 저장소를 옮기는 API. 작업 ID와 묶음 영수증이 되풀이를 막으므로 Idempotency-Key는 쓰지 않는다. */
@Controller("api/v1/storage/transfer")
@SkipIdempotency()
export class StorageImportController {
  constructor(private readonly transfers: StorageImportService) {}

  @Post("jobs")
  @HttpCode(200)
  open(@Auth() auth: AuthContext, @Body() body: unknown): Promise<TransferJob> { return this.transfers.open(auth.userId, auth.deviceId, body); }

  @Get("jobs/:id")
  get(@Auth() auth: AuthContext, @Param("id") id: string): Promise<TransferJob> { return this.transfers.get(auth.userId, id); }

  @Post("jobs/:id/batches")
  @HttpCode(200)
  async batch(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<{ schemaVersion: 1; received: boolean }> { return { schemaVersion: 1, ...(await this.transfers.batch(auth.userId, id, body)) }; }

  @Post("jobs/:id/verify")
  @HttpCode(200)
  verify(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown): Promise<TransferJob> { return this.transfers.verify(auth.userId, id, body); }

  @Post("jobs/:id/promote")
  @HttpCode(200)
  promote(@Auth() auth: AuthContext, @Param("id") id: string): Promise<TransferJob> { return this.transfers.promote(auth.userId, id); }

  @Post("jobs/:id/discard")
  @HttpCode(200)
  discard(@Auth() auth: AuthContext, @Param("id") id: string): Promise<TransferJob> { return this.transfers.discard(auth.userId, id); }

  @Get("export")
  export(@Auth() auth: AuthContext, @Query() query: Record<string, string>): Promise<TransferExport> { return this.transfers.export(auth.userId, query); }

  @Get("fingerprint")
  fingerprint(@Auth() auth: AuthContext, @Query("domain") domain?: string): Promise<TransferFingerprint> {
    const domains = (domain ?? "general,chat").split(",");
    if (domains.some((item) => item !== "general" && item !== "chat")) invalid("domain: general·chat 가운데 하나여야 합니다.");
    return this.transfers.fingerprint(auth.userId, domains as StorageDomain[]);
  }
}
