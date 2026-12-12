import { Body, Controller, Get, HttpCode, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { RelayError, parseControlResult, parseExecutionOpen, parseExecutionRef, parseExecutionRefs, parseExecutionRegister, parseExecutionReport } from "@relay/core";
import { Auth, SkipIdempotency, type AuthContext } from "../common/decorators.js";
import { ExecutionService } from "./execution.service.js";

const MAX_WAIT_MS = 25_000;
/** 실행 API는 봇이 있는 PC만 부른다. 어느 PC인지 헤더로 밝혀야 한다(그 사용자의 기기인지는 가드가 본다). */
const deviceOf = (auth: AuthContext): string => {
  if (!auth.deviceId) throw new RelayError("INVALID_ARGUMENT", "실행할 PC의 기기 식별자가 필요합니다.");
  return auth.deviceId;
};

/** 봇이 있는 PC의 실행기가 차례를 받아 가고 결과를 알리는 통로. 요청마다 순번이나 세대로 되풀이를 가리므로 응답을 따로 보관하지 않는다. */
@Controller("api/v1/execution")
@SkipIdempotency()
export class ExecutionController {
  constructor(private readonly execution: ExecutionService) {}

  @Get("bots")
  bots(@Auth() auth: AuthContext) { return this.execution.registered(auth.userId, deviceOf(auth)); }

  @Get("runs")
  runs(@Auth() auth: AuthContext) { return this.execution.open(auth.userId, deviceOf(auth)); }

  @Post("register") @HttpCode(200)
  register(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.register(auth.userId, deviceOf(auth), parseExecutionRegister(body)); }

  @Post("claim") @HttpCode(200)
  claim(@Auth() auth: AuthContext, @Body() body: unknown, @Req() request: Request) {
    const wait = body && typeof body === "object" && typeof (body as { waitMs?: unknown }).waitMs === "number" ? (body as { waitMs: number }).waitMs : 0;
    let open = true;
    request.socket.once("close", () => { open = false; });
    return this.execution.claim(auth.userId, deviceOf(auth), Math.min(MAX_WAIT_MS, Math.max(0, wait)), () => open);
  }

  @Post("start") @HttpCode(200)
  start(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.start(auth.userId, deviceOf(auth), parseExecutionRef(body)); }

  @Post("heartbeat") @HttpCode(200)
  heartbeat(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.heartbeat(auth.userId, deviceOf(auth), parseExecutionRefs(body)); }

  @Post("events") @HttpCode(200)
  events(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.report(auth.userId, deviceOf(auth), parseExecutionReport(body)); }

  @Post("control") @HttpCode(200)
  control(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.control(auth.userId, deviceOf(auth), parseControlResult(body)); }

  @Post("open") @HttpCode(200)
  open(@Auth() auth: AuthContext, @Body() body: unknown) { return this.execution.openTurn(auth.userId, deviceOf(auth), parseExecutionOpen(body)); }
}
