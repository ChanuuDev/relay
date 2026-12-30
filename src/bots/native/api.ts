import {
  MAX_BOT_SCHEDULES, MAX_NATIVE_BOT_MEMORY, NATIVE_BOT_ENGINES, botMemoryScopeId, nativeBotBase, nativeBotMemoryName, nativeBotRevision, nativeBotSkillName,
  parseAccountDeleteInput, parseAccountEngine, parseAccountLoginInput, parseAccountRenameInput, parseAccountSelectInput, parseAccountSnapshotInput,
  parseBotScheduleInput, parseConnectorApp, parseConnectorAppDelete, parseConnectorConnect, parseConnectorDelete, parseConnectorGrants, parseConnectorRename, parseMaterialRulePatch, parseNativeBotInput, parseNativeBotSkill, parseNativeBotSkillNames, parseNativeBotSoul, parseNativeBotText, parseRateLimitResumeInput,
  type AgentAccountDeleteResponse, type AgentAccountLoginResponse, type AgentAccountSelectResponse, type AgentAccountSnapshotResponse, type AgentAccountsResponse,
  type AgentUsageResponse, type BotMemoryScopesResponse, type ConnectorConnectResponse, type ConnectorGrantsResponse, type ConnectorsResponse, type MaterialAccessResponse, type BotSchedule, type BotScheduleInput, type BotScheduleListResponse, type BotScheduleResponse,
  type NativeBot, type NativeBotAssignedResponse, type NativeBotEngine, type NativeBotHistoryResponse, type NativeBotInput, type NativeBotListResponse, type NativeBotMemoryResponse, type NativeBotModelsResponse, type NativeBotRate,
  type NativeBotResponse, type NativeBotRevisionResponse, type NativeBotSkillResponse, type NativeBotSkillsResponse, type NativeBotSoulResponse, type NativeBotTextResponse, type NativeBotView, type RateLimitResumeResponse,
} from "@relay/core";
import { peerBots, peerCreate, peerPcRequest, peerRequest, peersOf } from "../../chat/peer-bots";
import { RelayError } from "../../errors";
import { enableClaudeMcp } from "./commands";
import { versionOf } from "./history";
import { botHome, ensureHome, removeHome, removeRuns } from "./home";
import type { NativeBots } from "./index";
import { allMaterials, botMaterials, forgetMaterials, setMaterials } from "./materials";
import { filesIn, placesOf, scopeOf, type MemoryPlace } from "./memory-place";
import { decodeProfile, profileVersion, readProfile, removeProfile, saveProfile } from "./profile";
import { botPlace, copyMemory, dropMemory, memoryHistory, memoryRevision, memoryState, restoreMemory, restoreSoul, saveMemory, saveSoul, soulHistory, soulRevision, soulState, type Author, type SoulState } from "./self";
import { assignedSkills, assignSkills, forgetSkills, listSkills, readSkill, removeSkill, writeSkill } from "./skills";
import { readGuide } from "./turn-guide";

import { inventoryAction, type InventoryRequest } from "./inventory-api";
import { external, type ExternalInput } from "./inventory-external";
import { previewFor } from "./inventory-run";

export const NATIVE_BOTS_PATH = "/api/v1/bots/native";

/** 내장 봇 API의 경로. 봇은 이 PC에서 돌므로 원격 모드에서도 원격 서버로 넘기지 않는다. */
export const NATIVE_BOT_API = /^\/api\/v1\/bots\/native(?:\/inventory|\/engines|\/usage|\/skills(?:\/delete)?|\/accounts(?:\/(?:select|snapshot|login(?:\/cancel)?|rename|delete))?|\/connectors(?:\/(?:app(?:\/delete)?|connect|rename|delete))?|\/access|\/rate-limit\/resume|\/(bot_[a-f0-9]{12})(?:\/(delete|profile|soul|soul\/history|soul\/restore|memory|memory\/delete|memory\/history|memory\/restore|memory\/scopes|memory\/copy|skills|connectors|access|schedules|commands|files|mcp)(?:\/(sch_[a-f0-9]{12})(?:\/(delete|run))?)?)?)?$/;

export type NativeBotApiResult = { status: number; body: unknown };

/** 봇이 바뀌면(만들기·고치기·지우기) 불린다. 서버는 이때 채팅의 봇 목록을 새로 읽는다. */
export type NativeBotApiContext = NativeBots & {
  changed?: () => void | Promise<unknown>;
  /** 계정 연결의 동의 화면이 돌아올 이 PC의 주소. 이 PC의 Relay 화면이 보낸 요청에만 있다(원격으로 건너온 요청에서는 연결을 시작하지 않는다). */
  connectRedirect?: string;
};

/** 동의 화면에서 돌아오는 자리. 화면이 아니라 브라우저의 이동으로 오므로 웹 서버가 따로 받는다. */
export const CONNECTOR_CALLBACK_PATH = `${NATIVE_BOTS_PATH}/connectors/callback`;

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

/** 계정이 바뀌면 그 계정을 받은 봇들의 지침(연결 계정 안내)을 다시 쓴다. */
export function refreshConnectorGuides(context: Pick<NativeBots, "store" | "botsDirectory">, botIds: readonly string[]): void {
  for (const id of botIds) { const bot = context.store.bot(id); if (bot) { try { ensureHome(context.botsDirectory, bot); } catch { /* 다음 차례 전에 다시 쓴다 */ } } }
}

/** 설정의 「연결 계정」: OAuth 클라이언트, 계정 목록·연결·이름 바꾸기·지우기. 봇마다 주는 것은 `/<봇>/connectors`가 맡는다. */
async function serveConnectors(context: NativeBotApiContext, method: string, pathname: string, query: Record<string, string>, body: unknown): Promise<NativeBotApiResult> {
  none(query, "연결 계정");
  const all = (status = 200): NativeBotApiResult => ({ status, body: context.connectors.view() satisfies ConnectorsResponse });
  const sub = pathname.slice(`${NATIVE_BOTS_PATH}/connectors`.length).replace(/^\//, "");
  if (!sub) { get(method, "연결 계정"); return all(); }
  post(method, "연결 계정 관리");
  if (sub === "app") { context.connectors.setApp(parseConnectorApp(body)); return all(); }
  if (sub === "app/delete") { context.connectors.clearApp(parseConnectorAppDelete(body).provider); return all(); }
  if (sub === "connect") {
    if (!context.connectRedirect) throw new RelayError("FORBIDDEN", "계정 연결은 봇이 있는 PC의 Relay 화면에서만 시작할 수 있습니다.", 2, 403);
    return { status: 202, body: context.connectors.begin(parseConnectorConnect(body), context.connectRedirect) satisfies ConnectorConnectResponse };
  }
  if (sub === "rename") {
    const input = parseConnectorRename(body);
    context.connectors.rename(input.account, input.label);
    refreshConnectorGuides(context, Object.entries(context.connectors.view().grants).filter(([, grants]) => grants.some((grant) => grant.accountId === input.account)).map(([bot]) => bot));
    return all();
  }
  // delete
  const removed = await context.connectors.remove(parseConnectorDelete(body).account);
  refreshConnectorGuides(context, removed.bots);
  return all();
}

/** 화면과 CLI가 받는 봇 하나: 집 폴더의 자리와 지금 도는 실행 수를 붙인다. */
export function nativeBotView(context: Pick<NativeBots, "botsDirectory">, bot: NativeBot, running = 0): NativeBotView {
  return { ...bot, home: botHome(context.botsDirectory, bot.id), running, skills: assignedSkills(context.botsDirectory, bot.id), profile: profileVersion(context.botsDirectory, bot.id) };
}

/** 화면에서 고치는 사람은 주인이다. */
const OWNER: Author = { by: "owner" };
const soulBody = (state: SoulState): NativeBotSoulResponse => ({ schemaVersion: 1, text: state.text, baseSkill: state.baseSkill, fixed: state.fixed, own: state.own, version: state.version });
const only = (given: Record<string, unknown>, keys: readonly string[]) => { for (const key of Object.keys(given)) if (!keys.includes(key)) throw new RelayError("INVALID_ARGUMENT", `요청: 허용하지 않는 항목입니다: ${key}`); };
const post = (method: string, what: string) => { if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", `${what}는 POST만 허용합니다.`, 2, 405); };
const get = (method: string, what: string) => { if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", `${what}는 GET만 허용합니다.`, 2, 405); };

/** Bots의 스킬 보관함: 목록·읽기·만들기와 고치기·지우기. */
function serveSkills(context: NativeBotApiContext, method: string, pathname: string, query: Record<string, string>, body: unknown): NativeBotApiResult {
  const all = (): NativeBotSkillsResponse => ({ schemaVersion: 1, skills: listSkills(context.botsDirectory) });
  if (pathname.endsWith("/delete")) {
    post(method, "스킬 지우기"); none(query, "스킬 지우기");
    const given = record(body); only(given, ["name"]);
    removeSkill(context.botsDirectory, nativeBotSkillName(given.name));
    return { status: 200, body: all() };
  }
  if (method === "GET") {
    only(query, ["name"]);
    if (query.name === undefined) return { status: 200, body: all() };
    const found = readSkill(context.botsDirectory, nativeBotSkillName(query.name));
    if (!found) throw new RelayError("NOT_FOUND", "스킬을 찾을 수 없습니다.", 3, 404);
    return { status: 200, body: { schemaVersion: 1, skill: found.skill, text: found.text, version: found.version } satisfies NativeBotSkillResponse & { version: string } };
  }
  none(query, "스킬 저장");
  const input = parseNativeBotSkill(body);
  const saved = writeSkill(context.botsDirectory, input.name, input.text, input.base);
  return { status: 200, body: { schemaVersion: 1, skill: saved.skill, text: saved.text, version: saved.version } satisfies NativeBotSkillResponse & { version: string } };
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
export function updateNativeBot(context: NativeBots, id: string, patch: Partial<NativeBotInput>, expectedUpdatedAt?: number): NativeBot {
  const bot = context.store.update(id, patch, expectedUpdatedAt);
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
  if (removed) removeProfile(context.botsDirectory, bot.id);
  forgetSkills(context.botsDirectory, bot.id);
  context.connectors.forgetBot(bot.id);
  // 정함이 깨져 읽지 못해도 봇은 지운다. 남은 정함은 없는 봇의 것이라 쓰이지 않는다.
  try { forgetMaterials(context.dataDirectory, bot.id); } catch { /* 위와 같다 */ }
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
  // 이벤트 예약은 만든 때의 모습을 바로 보아 둔다.
  const seen = (schedule: BotSchedule) => { if (schedule.rule.kind === "event") context.scheduler.look(); return schedule; };
  if (!id) return method === "GET" ? all() : one(seen(createSchedule(context, bot, parseBotScheduleInput(body) as BotScheduleInput)), 201);

  const schedule = context.store.schedule(id);
  if (!schedule || schedule.botId !== bot.id) throw new RelayError("NOT_FOUND", "예약을 찾을 수 없습니다.", 3, 404);
  if (!action) return method === "GET" ? one(schedule) : one(seen(context.store.updateSchedule(id, parseBotScheduleInput(body, true))!));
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
  const link = context.hosted?.link;
  /** 다른 PC를 짚은 요청이면 그 PC의 ID. */
  const away = query.owner && query.owner !== link?.deviceId ? query.owner : null;
  if (pathname === `${NATIVE_BOTS_PATH}/inventory`) {
    post(method, "Inventory");
    const input = record(body) as InventoryRequest;
    if (away) {
      // 에이전트를 바꾸기 전에 무엇이 달라지는지 보는 것만 넘긴다. 설치와 배정은 그 PC에서 한다.
      if (input.action !== "effective") throw new RelayError("FORBIDDEN", "다른 PC의 도구는 그 PC의 Bots에서 관리해 주세요.", 2, 403);
      return { status: 200, body: (await peerPcRequest(link, away, pathname, {}, input)).data };
    }
    const result = input.action==="external"
      ? await external(context.adapter.inventoryEnvironment(), (input as InventoryRequest & {external: ExternalInput}).external)
      : inventoryAction(context,input);
    if (input.action === "apply" || input.action === "save" || (input.action==="external" && "revision" in result)) await context.changed?.();
    return { status: 200, body: result };
  }
  if (pathname === `${NATIVE_BOTS_PATH}/engines`) {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    // 목록을 읽는 데 걸리는 시간이 에이전트마다 달라, 화면은 하나씩(`?engine=grok`) 따로 묻는다.
    const { engine, owner: _owner, ...rest } = query;
    none(rest, "에이전트 목록");
    if (away) return { status: 200, body: (await peerPcRequest<NativeBotModelsResponse>(link, away, pathname, engine !== undefined ? { engine: engineOf(engine) } : {})).data };
    const { catalog } = context.adapter;
    return { status: 200, body: { schemaVersion: 1, engines: engine !== undefined ? [await catalog.models(engineOf(engine))] : await catalog.allModels() } satisfies NativeBotModelsResponse };
  }
  if (pathname === `${NATIVE_BOTS_PATH}/usage`) {
    if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405);
    const { engine, account, fresh, botId, owner, ...rest } = query;
    none(rest, "구독 사용량");
    const target = engineOf(engine);
    if (botId !== undefined || owner !== undefined) {
      if (!botId || !owner || account !== undefined || fresh !== undefined)
        throw new RelayError("INVALID_ARGUMENT", "봇과 실행 PC의 활성 계정 사용량만 조회할 수 있습니다.");
      if (!link || link.local) throw new RelayError("NOT_FOUND", "봇이 있는 PC에 연결할 수 없습니다.", 3, 404);
      if (link.deviceId === owner) {
        if (!context.store.bot(botId)) throw new RelayError("NOT_FOUND", "이 PC에 해당 봇이 없습니다.", 3, 404);
      } else {
        // 활성 계정 조회만 한 번 중계한다. 대상 PC에는 기존 사용량 API 그대로 요청한다.
        const peer = (await peerBots(link)).find(bot => bot.id === botId && bot.peer.id === owner);
        if (!peer || context.store.bot(botId)) throw new RelayError("NOT_FOUND", "봇의 실행 PC와 채팅 공유 설정을 확인하세요.", 3, 404);
        const path = `/api/v1/pcs/${encodeURIComponent(peer.peer.id)}/bots/native/usage?engine=${target}`;
        return { status: 200, body: await link.call<AgentUsageResponse>(path, undefined, { timeoutMs: 20000 }) };
      }
    }
    return {
      status: 200,
      body: {
        schemaVersion: 1,
        usage: await context.adapter.catalog.usage(target, {
          ...(account ? { accountId: account } : {}), ...(fresh === "1" ? { fresh: true } : {}),
          claudeRate(accountId) {
            // 막 시작한 실행은 아직 한도를 모르고, 다른 계정의 실행이 더 최근일 수 있다. 같은 계정에서 가장 늦게 알려 준 값을 고른다.
            const account = versionOf(accountId);
            let newest: NativeBotRate | null = null;
            for (const run of context.store.ratedRuns()) {
              if (!run.rate || run.apiKeySource !== "none" || (newest && newest.at >= run.rate.at)) continue;
              try { if (readGuide(context.runner.dir(run))?.account === account) newest = run.rate; } catch { /* 실행 기록을 확인할 수 없으면 다른 계정의 값일 수 있다. */ }
            }
            return newest;
          },
        }),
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
  if (pathname === `${NATIVE_BOTS_PATH}/skills` || pathname === `${NATIVE_BOTS_PATH}/skills/delete`) return serveSkills(context, method, pathname, query, body);
  if (pathname === `${NATIVE_BOTS_PATH}/connectors` || pathname.startsWith(`${NATIVE_BOTS_PATH}/connectors/`)) return serveConnectors(context, method, pathname, query, body);
  if (pathname === `${NATIVE_BOTS_PATH}/access`) {
    none(query, "자료 접근");
    if (method === "POST") setMaterials(context.dataDirectory, null, parseMaterialRulePatch(body));
    return { status: 200, body: { schemaVersion: 1, all: allMaterials(context.dataDirectory) } satisfies MaterialAccessResponse };
  }
  if (pathname === `${NATIVE_BOTS_PATH}/rate-limit/resume`) {
    if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405);
    none(query, "한도 대기 재개");
    const input = parseRateLimitResumeInput(body);
    const resumed = context.runner.resumeRateLimited(input);
    return { status: 200, body: { schemaVersion: 1, resumed } satisfies RateLimitResumeResponse };
  }
  const [, id, action, scheduleId, scheduleAction] = match;
  const localOnly = query.localOnly === "1";
  const { localOnly: _localOnly, owner, ...params } = query;
  if (localOnly && (!link || link.local)) throw new RelayError("NOT_FOUND", "중앙 채팅을 사용하는 PC가 아닙니다.", 3, 404);
  if (id && !localOnly && link && !link.local && (method === "GET" || owner) && !context.store.bot(id)) {
    return peerRequest(link, id, pathname, query, body);
  }
  if (!id && method === "POST" && away && !localOnly && link && !link.local) {
    none(params, "봇 만들기");
    return { status: 201, body: await peerCreate(link, away, pathname, body) };
  }
  if (owner && owner !== link?.deviceId) throw new RelayError("CONFLICT", "봇의 실행 PC가 바뀌었습니다. 목록을 다시 확인해 주세요.", 2, 409);
  query = params;
  if (scheduleId && action !== "schedules") return undefined;
  const one = (bot: NativeBot): NativeBotResponse => ({ schemaVersion: 1, bot: nativeBotView(context, bot, context.store.liveCounts().get(bot.id) ?? 0) });

  if (!id) {
    none(query, "봇 목록");
    if (method === "GET") {
      const data = await nativeBotList(context);
      if (localOnly) return { status: 200, body: { ...data, deviceId: link!.deviceId } };
      const peers = await peersOf(link);
      data.items.push(...peers.bots.filter((bot) => !context.store.bot(bot.id)));
      if (peers.pcs.length) Object.assign(data, { pcs: peers.pcs, ...(peers.here ? { pcName: peers.here } : {}) } satisfies Partial<NativeBotListResponse>);
      return { status: 200, body: data };
    }
    const bot = createNativeBot(context, parseNativeBotInput(body) as NativeBotInput);
    await context.changed?.();
    return { status: 201, body: one(bot) };
  }

  const found = context.store.bot(id);
  if (!found) throw new RelayError("NOT_FOUND", `봇을 찾을 수 없습니다: ${id}`, 3, 404);

  const settingsChange = (value: unknown) => {
    const { expectedUpdatedAt, ...input } = record(value);
    if (expectedUpdatedAt !== undefined && (typeof expectedUpdatedAt !== "number" || !Number.isSafeInteger(expectedUpdatedAt))) {
      throw new RelayError("INVALID_ARGUMENT", "expectedUpdatedAt: 정수여야 합니다.");
    }
    const { switchEngine, ...fields } = input;
    const patch = parseNativeBotInput(fields, true);
    if (switchEngine !== undefined) {
      const engine = engineOf(String(switchEngine));
      if (engine !== found.engine) {
        const blocked = previewFor(context.adapter.inventoryEnvironment(), { ...found, ...patch }, engine).blocked;
        if (blocked.length) throw new RelayError("INVALID_ARGUMENT", blocked.join("\n"));
        patch.engine = engine;
        patch.allowedTools = [];
      }
    }
    return () => updateNativeBot(context, id, patch, expectedUpdatedAt);
  };

  if (!action) {
    none(query, "봇");
    if (method === "GET") return { status: 200, body: one(found) };
    const bot = settingsChange(body)();
    await context.changed?.();
    return { status: 200, body: one(bot) };
  }

  if (action === "profile") {
    none(query, "봇 프로필");
    if (method === "GET") return { status: 200, body: { schemaVersion: 1, ...readProfile(context.botsDirectory, id) } };
    post(method, "봇 프로필");
    const given = record(body);
    only(given, ["base", "data", "patch"]);
    const update = given.patch === undefined ? null : settingsChange(given.patch);
    const image = await decodeProfile(given.data);
    const current = context.store.bot(id);
    if (!current) throw new RelayError("NOT_FOUND", "봇을 찾을 수 없습니다.", 3, 404);
    const bot = saveProfile(context.botsDirectory, id, given.base, image, update ?? (() => current));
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

  // 성격(SOUL.md): 두 영역을 읽고 고친다. 고친 것은 이력에 남고 어느 판으로든 되돌린다.
  if (action === "soul") {
    none(query, "SOUL.md");
    if (method === "POST") { const { base, ...change } = parseNativeBotSoul(body); return { status: 200, body: soulBody(saveSoul(context.botsDirectory, found, { ...change, ...(base ? { base } : {}) }, OWNER)) }; }
    return { status: 200, body: soulBody(soulState(context.botsDirectory, found)) };
  }
  if (action === "soul/history") {
    get(method, "변경 이력"); only(query, ["rev"]);
    if (query.rev === undefined) return { status: 200, body: { schemaVersion: 1, items: soulHistory(context.botsDirectory, found) } satisfies NativeBotHistoryResponse };
    const { text, fixed, own, ...revision } = soulRevision(context.botsDirectory, found, nativeBotRevision(query.rev));
    return { status: 200, body: { schemaVersion: 1, revision, text, fixed, own } satisfies NativeBotRevisionResponse };
  }
  if (action === "soul/restore") {
    post(method, "되돌리기"); none(query, "되돌리기");
    const given = record(body); only(given, ["rev"]);
    return { status: 200, body: soulBody(restoreSoul(context.botsDirectory, found, nativeBotRevision(given.rev), OWNER)) };
  }

  // 이 봇에 준 외부 서비스 계정과 허용 행동.
  if (action === "connectors") {
    none(query, "계정 부여");
    const grants = method === "POST" ? context.connectors.setGrants(found.id, parseConnectorGrants(body)) : context.connectors.grantsOf(found.id);
    if (method === "POST") { try { ensureHome(context.botsDirectory, found); } catch { /* 다음 차례 전에 다시 쓴다 */ } }
    return { status: 200, body: { schemaVersion: 1, grants, accounts: context.connectors.accounts() } satisfies ConnectorGrantsResponse };
  }

  // 볼 수 있는 Relay 자료와 고치기·지우기 권한. 모든 봇의 정함을 함께 돌려준다(화면이 겹쳐 보인다).
  if (action === "access") {
    none(query, "자료 접근");
    if (method === "POST") setMaterials(context.dataDirectory, found.id, parseMaterialRulePatch(body));
    return { status: 200, body: { schemaVersion: 1, all: allMaterials(context.dataDirectory), bot: botMaterials(context.dataDirectory, found.id) } satisfies MaterialAccessResponse };
  }

  // 배정한 스킬.
  if (action === "skills") {
    none(query, "스킬 배정");
    const names = method === "POST" ? assignSkills(context.botsDirectory, found.id, parseNativeBotSkillNames(body)) : assignedSkills(context.botsDirectory, found.id);
    if (method === "POST") { try { ensureHome(context.botsDirectory, found); } catch { /* 다음 차례 전에 다시 둔다 */ } await context.changed?.(); }
    return { status: 200, body: { schemaVersion: 1, names, skills: listSkills(context.botsDirectory) } satisfies NativeBotAssignedResponse };
  }

  // 기억: 범위(봇·프로젝트·대화방)마다 자리가 다르고, 저장할 때 읽은 버전(base)을 견줘 그 사이 다른 세션이 고친 글을 덮어쓰지 않는다.
  const placeFor = (scope: unknown, field = "scope"): MemoryPlace => {
    const id = botMemoryScopeId(scope, field);
    const place = id === undefined ? botPlace(context.botsDirectory, found) : placesOf(context.botsDirectory, found).find((item) => item.id === id);
    if (!place) throw new RelayError("NOT_FOUND", "이 봇의 기억 범위를 찾을 수 없습니다. 대화방이 지워졌거나 프로젝트 폴더를 뺐을 수 있습니다.", 3, 404);
    return place;
  };
  const files = (place: MemoryPlace): NativeBotMemoryResponse => ({ schemaVersion: 1, files: filesIn(place.directory) });
  const scopes = (): BotMemoryScopesResponse => ({ schemaVersion: 1, scopes: [botPlace(context.botsDirectory, found), ...placesOf(context.botsDirectory, found)].map(scopeOf) });
  if (action === "memory/scopes") { get(method, "기억 범위"); none(query, "기억 범위"); return { status: 200, body: scopes() }; }
  if (action === "memory/copy") {
    post(method, "기억 넘기기"); none(query, "기억 넘기기");
    const given = record(body); only(given, ["name", "scope", "to"]);
    const from = placeFor(given.scope), to = placeFor(given.to, "to");
    if (from.id === to.id) throw new RelayError("INVALID_ARGUMENT", "to: 다른 범위를 골라 주세요.");
    copyMemory(from, to, nativeBotMemoryName(given.name), OWNER);
    return { status: 200, body: scopes() };
  }
  if (action === "memory") {
    if (method === "GET") {
      only(query, ["name", "scope"]);
      const place = placeFor(query.scope);
      if (query.name === undefined) return { status: 200, body: files(place) };
      const state = memoryState(place, query.name);
      if (!state) throw new RelayError("NOT_FOUND", "기억 파일이 없습니다.", 3, 404);
      return { status: 200, body: { schemaVersion: 1, text: state.text, version: state.version } satisfies NativeBotTextResponse };
    }
    none(query, "기억 쓰기");
    const given = record(body);
    const base = nativeBotBase(given.base), place = placeFor(given.scope);
    saveMemory(place, nativeBotMemoryName(given.name), parseNativeBotText(body, MAX_NATIVE_BOT_MEMORY), base ? { base } : {}, OWNER);
    return { status: 200, body: files(place) };
  }
  if (action === "memory/history") {
    get(method, "변경 이력"); only(query, ["name", "rev", "scope"]);
    const name = nativeBotMemoryName(query.name), place = placeFor(query.scope);
    if (query.rev === undefined) return { status: 200, body: { schemaVersion: 1, items: memoryHistory(place, name) } satisfies NativeBotHistoryResponse };
    const { text, ...revision } = memoryRevision(place, name, nativeBotRevision(query.rev));
    return { status: 200, body: { schemaVersion: 1, revision, text } satisfies NativeBotRevisionResponse };
  }
  if (action === "memory/restore") {
    post(method, "되돌리기"); none(query, "되돌리기");
    const given = record(body); only(given, ["name", "rev", "scope"]);
    const place = placeFor(given.scope);
    restoreMemory(place, nativeBotMemoryName(given.name), nativeBotRevision(given.rev), OWNER);
    return { status: 200, body: files(place) };
  }

  // memory/delete
  post(method, "기억 지우기");
  none(query, "기억 지우기");
  const given = record(body); only(given, ["name", "base", "scope"]);
  const base = nativeBotBase(given.base), place = placeFor(given.scope);
  dropMemory(place, nativeBotMemoryName(given.name), base ? { base } : {}, OWNER);
  return { status: 200, body: files(place) };
}
