import {
  MAX_BOT_SCHEDULES, MAX_NATIVE_BOT_MEMORY, NATIVE_BOT_ENGINES, nativeBotMemoryName,
  parseAccountDeleteInput, parseAccountEngine, parseAccountLoginInput, parseAccountRenameInput, parseAccountSelectInput, parseAccountSnapshotInput,
  parseBotScheduleInput, parseNativeBotInput, parseNativeBotText, parseRateLimitResumeInput,
  type AgentAccountDeleteResponse, type AgentAccountLoginResponse, type AgentAccountSelectResponse, type AgentAccountSnapshotResponse, type AgentAccountsResponse,
  type AgentUsageResponse, type BotSchedule, type BotScheduleInput, type BotScheduleListResponse, type BotScheduleResponse,
  type NativeBot, type NativeBotEngine, type NativeBotInput, type NativeBotListResponse, type NativeBotMemoryResponse, type NativeBotModelsResponse,
  type NativeBotResponse, type NativeBotTextResponse, type NativeBotView, type RateLimitResumeResponse,
} from "@relay/core";
import { RelayError } from "../../errors";
import { enableClaudeMcp } from "./commands";
import { botHome, ensureHome, listMemory, readMemory, readSoul, removeHome, removeMemory, removeRuns, writeMemory, writeSoul } from "./home";
import type { NativeBots } from "./index";

export const NATIVE_BOTS_PATH = "/api/v1/bots/native";

/** 내장 봇 API의 경로. 봇은 이 PC에서 돌므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
export const NATIVE_BOT_API = /^\/api\/v1\/bots\/native(?:\/engines|\/usage|\/accounts(?:\/(?:select|snapshot|login(?:\/cancel)?|rename|delete))?|\/rate-limit\/resume|\/(bot_[a-f0-9]{12})(?:\/(delete|soul|memory|memory\/delete|schedules|commands|files|mcp)(?:\/(sch_[a-f0-9]{12})(?:\/(delete|run))?)?)?)?$/;

export type NativeBotApiResult = { status: number; body: unknown };

/** 봇이 바뀌면(만들기·고치기·지우기) 불린다. 서버는 이때 채팅의 봇 목록을 새로 읽는다. */
export type NativeBotApiContext = NativeBots & { changed?: () => void | Promise<unknown> };

const none = (query: Record<string, string>, where: string) => {
  if (Object.keys(query).length) throw new RelayError("INVALID_ARGUMENT", `${where}는 query를 받지 않습니다.`);
};

const engineOf = (value: string | undefined): NativeBotEngine => {
  if (!(NATIVE_BOT_ENGINES as readonly (string | undefined)[]).includes(value)) throw new RelayError("INVALID_ARGUMENT", `engine: ${NATIVE_BOT_ENGINES.join("·")} 가운데 하나여야 합니다.`);
  return value as NativeBotEngine;
};

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RelayError("INVALID_ARGUMENT", "요청 본문이 객체여야 합니다.");
  return value as Record<string, unknown>;
};

/** 화면과 CLI가 받는 봇 하나: 집 폴더의 자리와 지금 도는 실행 수를 붙인다. */
export function nativeBotView(context: Pick<NativeBots, "botsDirectory">, bot: NativeBot, running = 0): NativeBotView {
  return { ...bot, home: botHome(context.botsDirectory, bot.id), running };
}

export async function nativeBotList(context: NativeBots): Promise<NativeBotListResponse> {
  const counts = context.store.liveCounts();
  const engines = await context.adapter.catalog.statuses();
  const latest = context.store.latestWithRate();
  return {
    schemaVersion: 1,
    items: context.store.bots().map((bot) => nativeBotView(context, bot, counts.get(bot.id) ?? 0)),
    engines,
    rate: latest?.rate ?? null,
    apiKeySource: latest?.apiKeySource ?? null,
  };
}

/** 봇을 만들고 집 폴더(지침·SOUL.md·기억 폴더)를 갖춘다. */
export function createNativeBot(context: NativeBots, input: NativeBotInput): NativeBot {
  const bot = context.store.create(input);
  try { ensureHome(context.botsDirectory, bot); } catch { /* 첫 차례 전에 다시 만든다 */ }
  return bot;
}

/** 봇을 고친다. 껐으면 도는 차례를 멈춘다. 지침 파일은 다음 차례 전에 새 설정대로 다시 쓰인다. */
export function updateNativeBot(context: NativeBots, id: string, patch: Partial<NativeBotInput>): NativeBot {
  const bot = context.store.update(id, patch);
  if (!bot) throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${id}`, 3, 404);
  if (!bot.enabled) context.runner.stopBot(bot.id);
  try { ensureHome(context.botsDirectory, bot); } catch { /* 다음 차례 전에 다시 쓴다 */ }
  return bot;
}

/**
 * 봇을 지운다. 도는 차례를 멈추고, 봇과 실행 기록, 일지를 지운다.
 * 집 폴더의 성격(SOUL.md)과 기억은 purge를 줄 때만 지운다.
 */
export function removeNativeBot(context: NativeBots, id: string, purge: boolean): { removed: boolean; home: string; purged: boolean } {
  const bot = context.store.bot(id);
  if (!bot) throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${id}`, 3, 404);
  context.runner.stopBot(bot.id);
  const removed = context.store.remove(bot.id);
  if (purge) removeHome(context.botsDirectory, bot.id); else removeRuns(context.botsDirectory, bot.id);
  return { removed, home: botHome(context.botsDirectory, bot.id), purged: purge };
}

export function createSchedule(context: Pick<NativeBots, "store">, bot: NativeBot, input: BotScheduleInput): BotSchedule {
  if (context.store.schedules(bot.id).length >= MAX_BOT_SCHEDULES) throw new RelayError("INVALID_ARGUMENT", `예약은 봇마다 ${MAX_BOT_SCHEDULES}개까지 둘 수 있습니다.`);
  return context.store.createSchedule(bot.id, input);
}

/** 예약을 지금 한 번 돌린다(다음 시각은 그대로 둔다). */
export async function runScheduleNow(context: Pick<NativeBots, "store" | "scheduler">, schedule: BotSchedule): Promise<BotSchedule> {
  const result = await context.scheduler.run(schedule);
  if ("error" in result) throw new RelayError("CONFLICT", result.error, 2, 409);
  return context.store.schedule(schedule.id)!;
}

/** 봇의 예약: 목록·만들기·고치기·지우기·지금 실행. */
async function serveSchedules(context: NativeBotApiContext, method: string, bot: NativeBot, id: string | undefined, action: string | undefined, query: Record<string, string>, body: unknown): Promise<NativeBotApiResult> {
  none(query, "예약");
  const all = (): NativeBotApiResult => ({ status: 200, body: { schemaVersion: 1, items: context.store.schedules(bot.id).map((item) => context.adapter.scheduleView(item)) } satisfies BotScheduleListResponse });
  const one = (schedule: BotSchedule, status = 200): NativeBotApiResult => ({ status, body: { schemaVersion: 1, schedule: context.adapter.scheduleView(schedule) } satisfies BotScheduleResponse });
  if (!id) return method === "GET" ? all() : one(createSchedule(context, bot, parseBotScheduleInput(body) as BotScheduleInput), 201);

  const schedule = context.store.schedule(id);
  if (!schedule || schedule.botId !== bot.id) throw new RelayError("NOT_FOUND", "예약을 찾을 수 없습니다.", 3, 404);
  if (!action) return method === "GET" ? one(schedule) : one(context.store.updateSchedule(id, parseBotScheduleInput(body, true))!);
  if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
  if (action === "run") return one(await runScheduleNow(context, schedule));
  context.store.removeSchedule(id);
  return all();
}

/** 로컬 Relay 웹 서버의 내장 봇 API 처리기. 요청 검사(출처·본문 크기)는 부르는 쪽이 한다. */
export async function serveNativeBots(
  context: NativeBotApiContext, method: string, pathname: string, query: Record<string, string>, body: unknown,
): Promise<NativeBotApiResult | undefined> {
  const match = NATIVE_BOT_API.exec(pathname);
  if (!match) return undefined;
  if (pathname === `${NATIVE_BOTS_PATH}/engines`) {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    // 목록을 읽는 데 걸리는 시간이 에이전트마다 달라, 화면은 하나씩(`?engine=grok`) 따로 묻는다.
    const { engine, ...rest } = query;
    none(rest, "에이전트 목록");
    const { catalog } = context.adapter;
    return { status: 200, body: { schemaVersion: 1, engines: engine !== undefined ? [await catalog.models(engineOf(engine))] : await catalog.allModels() } satisfies NativeBotModelsResponse };
  }
  if (pathname === `${NATIVE_BOTS_PATH}/usage`) {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    const { engine, account, fresh, ...rest } = query;
    none(rest, "구독 사용량");
    const target = engineOf(engine);
    return {
      status: 200,
      body: {
        schemaVersion: 1,
        usage: await context.adapter.catalog.usage(target, { ...(account ? { accountId: account } : {}), ...(fresh === "1" ? { fresh: true } : {}) }),
      } satisfies AgentUsageResponse,
    };
  }
  if (pathname === `${NATIVE_BOTS_PATH}/accounts`) {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    const { engine, ...rest } = query;
    none(rest, "계정 목록");
    return { status: 200, body: { schemaVersion: 1, engines: context.accounts.list(engine !== undefined ? engineOf(engine) : undefined) } satisfies AgentAccountsResponse };
  }
  if (pathname.startsWith(`${NATIVE_BOTS_PATH}/accounts/`)) {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    none(query, "계정 관리");
    const sub = pathname.slice(`${NATIVE_BOTS_PATH}/accounts/`.length);
    if (sub === "select") {
      const input = parseAccountSelectInput(body);
      const engine = context.accounts.select(input.engine, input.account);
      const resumedRuns = input.resumeWaiting ? context.runner.resumeRateLimited({ engine: input.engine }) : 0;
      await context.changed?.();
      return { status: 200, body: { schemaVersion: 1, engine, ...(resumedRuns ? { resumedRuns } : {}) } satisfies AgentAccountSelectResponse };
    }
    if (sub === "snapshot") {
      const input = parseAccountSnapshotInput(body);
      const saved = context.accounts.snapshotCurrent(input.engine, { label: input.label, select: input.select });
      await context.changed?.();
      return { status: 201, body: { schemaVersion: 1, ...saved } satisfies AgentAccountSnapshotResponse };
    }
    if (sub === "login") {
      const input = parseAccountLoginInput(body);
      const started = context.accounts.startLogin(input.engine, { label: input.label, deviceAuth: input.deviceAuth });
      return { status: 202, body: { schemaVersion: 1, ...started } satisfies AgentAccountLoginResponse };
    }
    if (sub === "login/cancel") {
      const given = record(body);
      for (const key of Object.keys(given)) if (key !== "engine") throw new RelayError("INVALID_ARGUMENT", `요청: 허용하지 않는 항목입니다: ${key}`);
      const engine = context.accounts.cancelLogin(parseAccountEngine(given.engine));
      return { status: 200, body: { schemaVersion: 1, engine } };
    }
    if (sub === "rename") {
      const input = parseAccountRenameInput(body);
      const engine = context.accounts.rename(input.engine, input.account, input.label);
      return { status: 200, body: { schemaVersion: 1, engine } };
    }
    if (sub === "delete") {
      const input = parseAccountDeleteInput(body);
      const result = context.accounts.remove(input.engine, input.account);
      await context.changed?.();
      return { status: 200, body: { schemaVersion: 1, ...result } satisfies AgentAccountDeleteResponse };
    }
    return undefined;
  }
  if (pathname === `${NATIVE_BOTS_PATH}/rate-limit/resume`) {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    none(query, "한도 대기 재개");
    const input = parseRateLimitResumeInput(body);
    const resumed = context.runner.resumeRateLimited(input);
    return { status: 200, body: { schemaVersion: 1, resumed } satisfies RateLimitResumeResponse };
  }
  const [, id, action, scheduleId, scheduleAction] = match;
  if (scheduleId && action !== "schedules") return undefined;
  const one = (bot: NativeBot): NativeBotResponse => ({ schemaVersion: 1, bot: nativeBotView(context, bot, context.store.liveCounts().get(bot.id) ?? 0) });

  if (!id) {
    none(query, "봇 목록");
    if (method === "GET") return { status: 200, body: await nativeBotList(context) };
    const bot = createNativeBot(context, parseNativeBotInput(body) as NativeBotInput);
    await context.changed?.();
    return { status: 201, body: one(bot) };
  }

  const found = context.store.bot(id);
  if (!found) throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${id}`, 3, 404);

  if (!action) {
    none(query, "봇");
    if (method === "GET") return { status: 200, body: one(found) };
    const bot = updateNativeBot(context, id, parseNativeBotInput(body, true));
    await context.changed?.();
    return { status: 200, body: one(bot) };
  }

  if (action === "delete") {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "봇 지우기는 POST만 허용합니다.", 2, 405);
    none(query, "봇 지우기");
    const given = body === undefined || body === null ? {} : record(body);
    for (const key of Object.keys(given)) if (key !== "purge") throw new RelayError("INVALID_ARGUMENT", `요청: 허용하지 않는 항목입니다: ${key}`);
    if (given.purge !== undefined && typeof given.purge !== "boolean") throw new RelayError("INVALID_ARGUMENT", "purge: boolean이어야 합니다.");
    const result = removeNativeBot(context, id, given.purge === true);
    await context.changed?.();
    return { status: 200, body: { schemaVersion: 1, ...result } };
  }

  // 채팅 입력창의 `/`와 `@`가 쓰는 목록.
  if (action === "commands" || action === "files") {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    if (action === "commands") {
      const { engine, ...rest } = query;
      none(rest, "커맨드 목록");
      return { status: 200, body: await context.adapter.botCommands(found, engine === undefined ? found.engine : engineOf(engine)) };
    }
    const { q = "", ...rest } = query;
    none(rest, "파일 찾기");
    return { status: 200, body: await context.adapter.botFiles(found, q) };
  }
  if (action === "mcp") {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    none(query, "MCP 서버 켜기");
    const given = record(body);
    for (const key of Object.keys(given)) if (key !== "name") throw new RelayError("INVALID_ARGUMENT", `요청: 허용하지 않는 항목입니다: ${key}`);
    if (typeof given.name !== "string" || !given.name) throw new RelayError("INVALID_ARGUMENT", "name: 켤 MCP 서버의 이름이 필요합니다.");
    const bot = updateNativeBot(context, id, { mcp: enableClaudeMcp(found, given.name, context.adapter.userHome) });
    await context.changed?.();
    return { status: 200, body: one(bot) };
  }

  if (action === "schedules") return serveSchedules(context, method, found, scheduleId, scheduleAction, query, body);
  if (action === "soul") {
    none(query, "SOUL.md");
    if (method === "POST") writeSoul(context.botsDirectory, found, parseNativeBotText(body));
    const response: NativeBotTextResponse = { schemaVersion: 1, text: readSoul(context.botsDirectory, found) };
    return { status: 200, body: response };
  }

  if (action === "memory") {
    if (method === "GET") {
      for (const key of Object.keys(query)) if (key !== "name") throw new RelayError("INVALID_ARGUMENT", `기억: 알 수 없는 query입니다: ${key}`);
      if (query.name === undefined) {
        const response: NativeBotMemoryResponse = { schemaVersion: 1, files: listMemory(context.botsDirectory, found) };
        return { status: 200, body: response };
      }
      const text = readMemory(context.botsDirectory, found, query.name);
      if (text === null) throw new RelayError("NOT_FOUND", "기억 파일이 없습니다.", 3, 404);
      const response: NativeBotTextResponse = { schemaVersion: 1, text };
      return { status: 200, body: response };
    }
    none(query, "기억 쓰기");
    const name = nativeBotMemoryName(record(body).name);
    writeMemory(context.botsDirectory, found, name, parseNativeBotText(body, MAX_NATIVE_BOT_MEMORY));
    const response: NativeBotMemoryResponse = { schemaVersion: 1, files: listMemory(context.botsDirectory, found) };
    return { status: 200, body: response };
  }

  // memory/delete
  if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "기억 지우기는 POST만 허용합니다.", 2, 405);
  none(query, "기억 지우기");
  const given = record(body);
  for (const key of Object.keys(given)) if (key !== "name") throw new RelayError("INVALID_ARGUMENT", `요청: 허용하지 않는 항목입니다: ${key}`);
  removeMemory(context.botsDirectory, found, nativeBotMemoryName(given.name));
  const response: NativeBotMemoryResponse = { schemaVersion: 1, files: listMemory(context.botsDirectory, found) };
  return { status: 200, body: response };
}
