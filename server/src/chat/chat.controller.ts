import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import {
  RelayError, isChatSteer, parseChatAnswer, parseChatEffort, parseChatModel, parseChatOpening, parseChatPin, parseChatPreview, parseChatRename, parseChatRequestId, parseChatResolve, parseChatRunRef, parseChatSend, parseChatSpaceMove, parseChatStart, parseChatSteer,
  parseChatTurn,
} from "@relay/core";
import { Auth, type AuthContext } from "../common/decorators.js";
import { ChatService } from "./chat.service.js";
import { SpaceService } from "./space.service.js";

const noQuery = (query: Record<string, unknown>) => { if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", "이 요청은 query를 받지 않습니다."); };
/** 허락·멈추기가 어느 실행에 하는 일인지(turnId·runId)를 본문에서 뗀다. */
const refOf = (body: unknown) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ref: parseChatRunRef(undefined), rest: body };
  const { turnId, runId, ...rest } = body as Record<string, unknown>;
  return { ref: parseChatRunRef({ ...(turnId === undefined ? {} : { turnId }), ...(runId === undefined ? {} : { runId }) }), rest };
};

/** Relay Chat의 원본. 봇 목록·첨부 올리기처럼 봇이 있는 PC에서만 되는 일은 그 PC의 Relay가 맡는다. */
@Controller("api/v1/chats")
export class ChatController {
  constructor(private readonly chats: ChatService, private readonly spaces: SpaceService) {}

  /** 채팅 목록. device를 주면 그 PC의 봇과 나눈 채팅만 준다. ETag가 저장 번호라 바뀌지 않았으면 304로 답한다. */
  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    const { device, ...rest } = query;
    noQuery(rest);
    if (device !== undefined && (typeof device !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(device))) throw new RelayError("INVALID_ARGUMENT", "device: 기기 식별자가 올바르지 않습니다.");
    await this.tagged(auth, known, response, () => this.chats.list(auth.userId, (device as string | undefined) ?? null));
  }

  @Get(":id")
  async detail(@Auth() auth: AuthContext, @Param("id") id: string, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    noQuery(query);
    await this.tagged(auth, known, response, () => this.chats.detail(auth.userId, id));
  }

  private async tagged(auth: AuthContext, known: string | undefined, response: Response, read: () => Promise<{ revision: number }>) {
    const tag = `"${await this.chats.revision(auth.userId)}"`;
    if (known === tag) { response.status(304).setHeader("ETag", tag).end(); return; }
    const data = await read();
    response.setHeader("ETag", `"${data.revision}"`).json(data);
  }

  @Post()
  start(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { opening, rest } = parseChatOpening(body);
    return this.chats.start(auth, parseChatStart(rest), opening);
  }

  @Post(":id/messages")
  send(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    if (isChatSteer(body)) return this.chats.steer(auth.userId, id, parseChatSteer(body));
    const { requestId, rest } = parseChatRequestId(body);
    return this.chats.send(auth.userId, id, parseChatSend(rest), requestId ?? undefined, auth.deviceId);
  }

  @Post(":id/answer") @HttpCode(200)
  answer(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { const { ref, rest } = refOf(body); return this.chats.answer(auth.userId, id, parseChatAnswer(rest), ref); }

  @Post(":id/stop") @HttpCode(200)
  stop(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.stop(auth.userId, id, refOf(body).ref); }

  @Post(":id/retry") @HttpCode(200)
  retry(@Auth() auth: AuthContext, @Param("id") id: string) { return this.chats.retry(auth.userId, id, auth.deviceId); }

  @Post(":id/rename") @HttpCode(200)
  rename(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.update(auth.userId, id, parseChatRename(body)); }

  @Post(":id/initial-title") @HttpCode(200)
  initialTitle(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) {
    const { ref, rest } = refOf(body);
    if (!ref.runId || ref.turnId) throw new RelayError("INVALID_ARGUMENT", "채팅 제목에는 runId와 title을 입력하세요.");
    return this.chats.setInitialTitle(auth, id, ref.runId, parseChatRename(rest).title);
  }

  @Post(":id/model") @HttpCode(200)
  model(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.update(auth.userId, id, parseChatModel(body)); }

  @Post(":id/effort") @HttpCode(200)
  effort(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.update(auth.userId, id, parseChatEffort(body)); }

  @Post(":id/delete") @HttpCode(200)
  remove(@Auth() auth: AuthContext, @Param("id") id: string) { return this.chats.remove(auth.userId, id); }

  @Get(":id/targets")
  targets(@Auth() auth: AuthContext, @Param("id") id: string) { return this.chats.targets(auth.userId, id); }

  @Post(":id/preview") @HttpCode(200)
  preview(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.preview(auth.userId, id, parseChatPreview(body)); }

  @Post(":id/turns")
  turn(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.turn(auth.userId, id, parseChatTurn(body), auth.deviceId); }

  @Post(":id/pin") @HttpCode(200)
  pin(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.pin(auth.userId, id, parseChatPin(body)); }

  /** 채팅을 스페이스로 옮기거나 스페이스에서 뺀다. */
  @Post(":id/space") @HttpCode(200)
  space(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.spaces.move(auth.userId, id, parseChatSpaceMove(body)); }

  @Post(":id/resolve") @HttpCode(200)
  resolve(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.chats.resolve(auth.userId, id, parseChatResolve(body)); }
}
