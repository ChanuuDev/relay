import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";
import { parseStorageBinding, type StorageInfo } from "@relay/core";
import { Auth, SkipIdempotency, type AuthContext } from "../common/decorators.js";
import { StorageService } from "./storage.service.js";

/** 저장소의 정체와 저장 프로필의 상태. DB 주소나 계정은 알려 주지 않는다. */
@Controller("api/v1/storage")
export class StorageController {
  constructor(private readonly storage: StorageService) {}

  @Get()
  info(@Auth() auth: AuthContext): Promise<StorageInfo> { return this.storage.info(auth.userId); }

  @Post("bindings")
  @HttpCode(200)
  @SkipIdempotency()
  bind(@Auth() auth: AuthContext, @Body() body: unknown): Promise<StorageInfo> { return this.storage.bind(auth.userId, parseStorageBinding(body)); }
}
