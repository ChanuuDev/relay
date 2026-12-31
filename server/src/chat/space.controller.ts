import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { RelayError, parseChatSpaceInput, parseChatSpacePatch } from "@relay/core";
import { Auth, type AuthContext } from "../common/decorators.js";
import { ChatService } from "./chat.service.js";
import { SpaceService } from "./space.service.js";

/**
 * 스페이스와 봇 배치. 채팅 목록과 같은 저장 번호(ETag)를 쓰므로 바뀌지 않았으면 304로 답한다.
 * `api/v1/chats/:id`보다 먼저 등록해야 `spaces`가 채팅 ID로 읽히지 않는다(app.module.ts의 순서).
 */
@Controller("api/v1/chats/spaces")
export class SpaceController {
  constructor(private readonly spaces: SpaceService, private readonly chats: ChatService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    const { device, ...rest } = query;
    if (Object.keys(rest).length) throw new RelayError("INVALID_ARGUMENT", "이 요청은 device 말고는 query를 받지 않습니다.");
    if (device !== undefined && (typeof device !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(device))) throw new RelayError("INVALID_ARGUMENT", "device: 기기 식별자가 올바르지 않습니다.");
    const tag = `"${await this.chats.revision(auth.userId)}"`;
    if (known === tag) { response.status(304).setHeader("ETag", tag).end(); return; }
    const data = await this.spaces.list(auth.userId, (device as string | undefined) ?? null);
    response.setHeader("ETag", `"${data.revision}"`).json(data);
  }

  @Post()
  create(@Auth() auth: AuthContext, @Body() body: unknown) { return this.spaces.create(auth, parseChatSpaceInput(body)); }

  @Get(":id/targets")
  targets(@Auth() auth: AuthContext, @Param("id") id: string) { return this.spaces.targets(auth.userId, id); }

  @Get(":id/image")
  image(@Auth() auth: AuthContext, @Param("id") id: string) { return this.spaces.image(auth.userId, id); }

  @Post(":id") @HttpCode(200)
  update(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.spaces.update(auth.userId, id, parseChatSpacePatch(body)); }

  @Post(":id/delete") @HttpCode(200)
  remove(@Auth() auth: AuthContext, @Param("id") id: string) { return this.spaces.remove(auth.userId, id); }
}
