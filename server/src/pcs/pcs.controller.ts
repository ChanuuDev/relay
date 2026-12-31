import { Controller, Get, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { pipeline } from "node:stream/promises";
import { pcChatRequest, pcGitRequest, RelayError } from "@relay/core";
import { AuthService } from "../auth/auth.service.js";
import { ChatService } from "../chat/chat.service.js";
import { Auth, type AuthContext } from "../common/decorators.js";
import { DevicesService } from "../devices/devices.service.js";
import { PcBroker, type PcJob } from "./pc-broker.service.js";

/** PC가 돌려줘도 브라우저에 넘기는 응답 헤더. 파일 내용의 범위·이름·형식과 메모 ETag 정도다. */
export const REPLY_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "content-disposition", "x-file-modified", "cache-control", "content-security-policy"];
const REQUEST_HEADERS = ["range", "if-none-match", "content-type"];
const DEVICE_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * 브라우저 모드가 부르는 PC 파일. `/api/v1/pcs/:기기/files…`는 그 PC의 로컬 파일 API(`/api/v1/files…`)와 같은 경로·모양이고,
 * 요청은 PcBroker를 거쳐 PC의 relay.exe가 처리한다. 기본 앱으로 열기·시스템 클립보드는 그 PC 화면에서만 뜻이 있으므로 없다.
 * `/api/v1/pcs/:기기/chats…`와 `/bots/native…`는 같은 길로 그 PC의 채팅을(넘기는 경로는 코어의 pcChatRequest), `/git/…`은 그 PC의 저장소를 쓴다(pcGitRequest).
 */
@Controller("api/v1/pcs")
export class PcsController {
  constructor(private readonly broker: PcBroker, private readonly devices: DevicesService, private readonly auth: AuthService, private readonly chats: ChatService) {}

  /** 이 사용자의 기기와, 지금 연결돼 있는지(online)·채팅과 저장소를 나누는지(chat·git). */
  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", "PC 목록은 query를 받지 않습니다.");
    const { items } = await this.devices.list(auth.userId);
    return { schemaVersion: 1, items: items.map((device) => ({ ...device, online: this.broker.online(device.id), chat: this.broker.shares(device.id, "chat"), git: this.broker.shares(device.id, "git") })) };
  }

  @Get(":deviceId/files") listing(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "GET", "/api/v1/files", request, response); }
  @Get(":deviceId/files/places") places(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "GET", "/api/v1/files/places", request, response); }
  @Get(":deviceId/files/stat") stat(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "GET", "/api/v1/files/stat", request, response); }
  @Get(":deviceId/files/content") content(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "GET", "/api/v1/files/content", request, response); }
  @Post(":deviceId/files/save") save(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/save", request, response); }
  @Post(":deviceId/files/mkdir") mkdir(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/mkdir", request, response); }
  @Post(":deviceId/files/mkfile") mkfile(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/mkfile", request, response); }
  @Post(":deviceId/files/rename") rename(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/rename", request, response); }
  @Post(":deviceId/files/paste") paste(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/paste", request, response); }
  @Post(":deviceId/files/delete") remove(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.relay(auth, id, "POST", "/api/v1/files/delete", request, response); }

  @Get([
    ":deviceId/chats", ":deviceId/chats/:a", ":deviceId/chats/:a/:b",
    ":deviceId/chats/spaces/:spaceId/targets", ":deviceId/chats/spaces/:spaceId/image",
    ":deviceId/bots/native", ":deviceId/bots/native/:a", ":deviceId/bots/native/:a/:b", ":deviceId/bots/native/:a/:b/:c",
  ])
  readChat(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.chat(auth, id, "GET", request, response); }
  @Post([
    ":deviceId/chats", ":deviceId/chats/:a", ":deviceId/chats/:a/:b",
    ":deviceId/chats/rooms/:roomId/:action",
    ":deviceId/chats/rooms/:roomId/rules/:rule",
    ":deviceId/chats/rooms/:roomId/rules/:rule/delete",
    ":deviceId/chats/rooms/:roomId/agendas/:agenda/:action",
    ":deviceId/chats/rooms/:roomId/agendas/:agenda/links/remove",
    ":deviceId/bots/native", ":deviceId/bots/native/:a", ":deviceId/bots/native/:a/:b", ":deviceId/bots/native/:a/:b/:c", ":deviceId/bots/native/:a/:b/:c/:d",
  ])
  writeChat(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.chat(auth, id, "POST", request, response); }

  @Get([":deviceId/git/:a", ":deviceId/git/:a/:b"])
  readGit(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.git(auth, id, "GET", request, response); }
  @Post([":deviceId/git/:a", ":deviceId/git/:a/:b/:c"])
  writeGit(@Auth() auth: AuthContext, @Param("deviceId") id: string, @Req() request: Request, @Res() response: Response) { return this.git(auth, id, "POST", request, response); }

  /** 저장소 요청을 그 PC에 건넨다. 정한 경로만 넘기고, 저장소를 나누지 않는 PC면 기다리지 않고 까닭을 알린다. */
  private async git(auth: AuthContext, deviceId: string, method: PcJob["method"], request: Request, response: Response) {
    const path = request.path.replace(/^\/api\/v1\/pcs\/[^/]+/, "/api/v1");
    if (!pcGitRequest(method, path)) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
    await this.own(auth, deviceId);
    if (this.broker.online(deviceId) && !this.broker.shares(deviceId, "git")) {
      throw this.broker.shares(deviceId, "files") ? new RelayError("PC_NO_GIT", "그 PC의 Relay가 Git을 모르는 옛 버전입니다. 그 PC에서 Relay를 업데이트해 주세요.", 7, 503)
        : new RelayError("PC_NO_FILES", "그 PC가 파일을 나누지 않아 저장소를 볼 수 없습니다.", 7, 503);
    }
    return this.relay(auth, deviceId, method, path, request, response);
  }

  /** 채팅 요청을 그 PC에 건넨다. 정한 경로만 넘기고, 채팅을 나누지 않는 PC(옛 Relay)면 기다리지 않고 바로 알린다. */
  private async chat(auth: AuthContext, deviceId: string, method: PcJob["method"], request: Request, response: Response) {
    const path = request.path.replace(/^\/api\/v1\/pcs\/[^/]+/, "/api/v1");
    if (!pcChatRequest(method, path)) throw new RelayError("NOT_FOUND", "요청한 경로가 없습니다.", 3, 404);
    await this.own(auth, deviceId);
    if (method === "GET" && !this.broker.online(deviceId) && await this.kept(auth, deviceId, path, request, response)) return;
    if (this.broker.online(deviceId) && !this.broker.shares(deviceId, "chat")) {
      throw new RelayError("PC_NO_CHAT", "그 PC의 Relay가 채팅을 나누지 않습니다. Relay를 새 버전으로 설치했는지, 채팅 나누기를 끄지 않았는지 확인하세요.", 7, 503);
    }
    return this.relay(auth, deviceId, method, path, request, response);
  }

  /**
   * 채팅을 이 서버에 두는 PC가 꺼져 있으면 남아 있는 기록을 읽게 한다. 보내기와 봇 목록은 PC가 있어야 하므로 여기서 답하지 않는다.
   * PC에만 채팅이 있으면 아무것도 하지 않고 false를 돌려준다.
   */
  private async kept(auth: AuthContext, deviceId: string, path: string, request: Request, response: Response): Promise<boolean> {
    const one = /^\/api\/v1\/chats\/([A-Za-z0-9_-]{1,120})$/.exec(path)?.[1];
    if (path !== "/api/v1/chats" && (!one || one === "bots" || one === "uploads")) return false;
    if (!(await this.chats.keeps(auth.userId, deviceId))) return false;
    const tag = `"${await this.chats.revision(auth.userId)}${one ? "" : "-offline"}"`;
    response.setHeader("Cache-Control", "no-store");
    if (request.headers["if-none-match"] === tag) { response.status(304).setHeader("ETag", tag).end(); return true; }
    if (!one) {
      const list = await this.chats.list(auth.userId, deviceId);
      response.setHeader("ETag", `"${list.revision}-offline"`).json({ ...list, offline: true });
      return true;
    }
    const detail = await this.chats.detail(auth.userId, one);
    if (detail.thread.deviceId !== deviceId) throw new RelayError("NOT_FOUND", "채팅을 찾을 수 없습니다.", 3, 404);
    response.setHeader("ETag", `"${detail.revision}"`).json(detail);
    return true;
  }

  private async own(auth: AuthContext, deviceId: string) {
    if (!DEVICE_ID.test(deviceId) || !(await this.auth.deviceBelongs(auth.userId, deviceId))) throw new RelayError("NOT_FOUND", "그 PC를 찾을 수 없습니다.", 3, 404);
  }

  private async relay(auth: AuthContext, deviceId: string, method: PcJob["method"], path: string, request: Request, response: Response) {
    await this.own(auth, deviceId);
    const at = request.originalUrl.indexOf("?");
    const headers: Record<string, string> = {};
    for (const name of REQUEST_HEADERS) { const value = request.headers[name]; if (typeof value === "string" && value) headers[name] = value; }
    if (method === "POST" && !/^application\/json\s*(;|$)/i.test(headers["content-type"] ?? "")) throw new RelayError("UNSUPPORTED_MEDIA_TYPE", "application/json으로 보내야 합니다.", 2, 415);
    const abort = new AbortController();
    response.on("close", () => { if (!response.writableEnded) abort.abort(); });
    await this.broker.submit(auth.userId, deviceId, {
      method, path, query: at < 0 ? "" : request.originalUrl.slice(at + 1), headers,
      body: method === "POST" ? JSON.stringify(request.body ?? null) : null,
    }, async (reply) => {
      response.status(reply.status);
      for (const [name, value] of Object.entries(reply.headers)) response.setHeader(name, value);
      // 브라우저가 중간에 떠나면 PC에서 오던 흐름도 끊는다. 이미 보낸 응답이라 오류 본문은 쓰지 않는다.
      try { await pipeline(reply.body, response); } catch { reply.body.destroy(); response.destroy(); }
    }, abort.signal);
  }
}
