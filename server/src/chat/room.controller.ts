import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { RelayError, parseChatRoomAgendaClose, parseChatRoomAgendaOpen, parseChatRoomInput, parseChatRoomLinkInput, parseChatRoomPatch, parseChatRoomRuleDrop, parseChatRoomRuleInput, parseChatRoomRulePatch, parseChatRoomSay, parseChatRoomSelf, parseChatRoomUnlink } from "@relay/core";
import { Auth, type AuthContext } from "../common/decorators.js";
import { ChatService } from "./chat.service.js";
import { RoomService } from "./room.service.js";

function deviceOf(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new RelayError("INVALID_ARGUMENT", "device: 기기 식별자가 올바르지 않습니다.");
  return value;
}

/**
 * 대화방(Messenger). 채팅과 같은 저장 번호(ETag)를 쓰므로 바뀌지 않았으면 304로 답한다. 봇의 답은 그 봇의 숨은 채팅에서 돌기 때문에
 * 멈추기·허락·질문의 답은 방의 말에 실린 chatId로 채팅 API(`/api/v1/chats/<chatId>/stop|answer`)를 부른다.
 * `api/v1/chats/:id`보다 먼저 등록해야 `rooms`가 채팅 ID로 읽히지 않는다(app.module.ts의 순서).
 */
@Controller("api/v1/chats/rooms")
export class RoomController {
  constructor(private readonly rooms: RoomService, private readonly chats: ChatService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    const { device, ...rest } = query;
    if (Object.keys(rest).length) throw new RelayError("INVALID_ARGUMENT", "이 요청은 device 말고는 query를 받지 않습니다.");
    const only = deviceOf(device);
    await this.tagged(auth, known, response, () => this.rooms.list(auth.userId, only));
  }

  @Post()
  create(@Auth() auth: AuthContext, @Body() body: unknown) { return this.rooms.create(auth, parseChatRoomInput(body)); }

  /** 봇이 자기 차례 안에서 방에 하는 일(`relay room`). `:id`보다 먼저 둔다. */
  @Post("self") @HttpCode(200)
  self(@Auth() auth: AuthContext, @Body() body: unknown) { return this.rooms.self(auth.userId, parseChatRoomSelf(body)); }

  /** 최근에 열리거나 끝난 안건. 이벤트 예약이 살핀다. */
  @Get("agendas")
  agendas(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const { ago, ...rest } = query;
    if (Object.keys(rest).length) throw new RelayError("INVALID_ARGUMENT", "이 요청은 ago 말고는 query를 받지 않습니다.");
    if (typeof ago !== "string" || !/^\d{1,12}$/.test(ago)) throw new RelayError("INVALID_ARGUMENT", "ago: 0 이상의 밀리초여야 합니다.");
    return this.rooms.agendaFeed(auth.userId, Number(ago));
  }

  /** Task·메모·일정 쪽에서 본 관련 안건과 담당 봇. kind와 id를 함께 주면 그 자료의 것만, device를 주면 그 PC의 방에서만 찾는다. */
  @Get("links")
  async links(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    const { device, ...rest } = query, only = deviceOf(device), of = Object.keys(rest).length ? parseChatRoomUnlink(rest) : null;
    await this.tagged(auth, known, response, () => this.rooms.links(auth.userId, of, only));
  }

  @Get(":id")
  async detail(@Auth() auth: AuthContext, @Param("id") id: string, @Query() query: Record<string, unknown>, @Headers("if-none-match") known: string | undefined, @Res() response: Response) {
    if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", "이 요청은 query를 받지 않습니다.");
    await this.tagged(auth, known, response, () => this.rooms.detail(auth.userId, id));
  }

  @Post(":id") @HttpCode(200)
  update(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.rooms.update(auth.userId, id, parseChatRoomPatch(body)); }

  @Post(":id/delete") @HttpCode(200)
  remove(@Auth() auth: AuthContext, @Param("id") id: string) { return this.rooms.remove(auth.userId, id); }

  @Post(":id/messages")
  say(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.rooms.say(auth.userId, id, parseChatRoomSay(body), auth.deviceId); }

  @Post(":id/agendas")
  openAgenda(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.rooms.openAgenda(auth.userId, id, parseChatRoomAgendaOpen(body)); }

  @Post(":id/agendas/:agenda/close") @HttpCode(200)
  closeAgenda(@Auth() auth: AuthContext, @Param("id") id: string, @Param("agenda") agenda: string, @Body() body: unknown) { return this.rooms.closeAgenda(auth.userId, id, agenda, parseChatRoomAgendaClose(body)); }

  @Post(":id/agendas/:agenda/links") @HttpCode(200)
  addLink(@Auth() auth: AuthContext, @Param("id") id: string, @Param("agenda") agenda: string, @Body() body: unknown) { return this.rooms.addLink(auth.userId, id, agenda, parseChatRoomLinkInput(body)); }

  @Post(":id/agendas/:agenda/links/remove") @HttpCode(200)
  removeLink(@Auth() auth: AuthContext, @Param("id") id: string, @Param("agenda") agenda: string, @Body() body: unknown) { return this.rooms.removeLink(auth.userId, id, agenda, parseChatRoomUnlink(body)); }

  @Post(":id/rules")
  addRule(@Auth() auth: AuthContext, @Param("id") id: string, @Body() body: unknown) { return this.rooms.addRule(auth.userId, id, parseChatRoomRuleInput(body)); }

  @Post(":id/rules/:rule") @HttpCode(200)
  updateRule(@Auth() auth: AuthContext, @Param("id") id: string, @Param("rule") rule: string, @Body() body: unknown) { return this.rooms.updateRule(auth.userId, id, rule, parseChatRoomRulePatch(body)); }

  @Post(":id/rules/:rule/delete") @HttpCode(200)
  removeRule(@Auth() auth: AuthContext, @Param("id") id: string, @Param("rule") rule: string, @Body() body: unknown) { return this.rooms.removeRule(auth.userId, id, rule, parseChatRoomRuleDrop(body)); }

  private async tagged(auth: AuthContext, known: string | undefined, response: Response, read: () => Promise<{ revision: number }>) {
    const tag = `"${await this.chats.revision(auth.userId)}"`;
    if (known === tag) { response.status(304).setHeader("ETag", tag).end(); return; }
    const data = await read();
    response.setHeader("ETag", `"${data.revision}"`).json(data);
  }
}
