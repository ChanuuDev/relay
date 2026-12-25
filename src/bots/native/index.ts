import type { Database } from "bun:sqlite";
import path from "node:path";
import type { NativeBot, BotSchedule, ChatRoomAgendaFeed, ChatRoomsResponse } from "@relay/core";
import { ChatLink, isTransient } from "../../chat/chat-link";
import { ChatStore } from "../../chat/chat.store";
import type { Config } from "../../config";
import { openDatabase } from "../../db/database";
import { RelayError } from "../../errors";
import { PlannerSource } from "../../planner/source";
import { TurnWatch } from "../../vcs/turns";
import { NativeBotAdapter, type NativeBotAdapterOptions } from "../native.adapter";
import { AccountManager, type AccountManagerOptions } from "./accounts";
import { Connectors } from "./connectors";
import { inventoryRun } from "./inventory-run";
import { DeviceBotStore } from "./device-store";
import { HostedBotAdapter } from "./hosted.adapter";
import { guardOf } from "./materials";
import { BotRunner, type LaunchVerdict } from "./runner";
import { scheduleWaiting, ScheduleWatch, type ScheduleSources } from "./schedule-watch";
import { BotScheduler, type BotSchedulerOptions } from "./scheduler";
import { NativeBotStore, type BotRun, type BotStorage } from "./store";

export type NativeBots = {
  store: BotStorage; runner: BotRunner; adapter: NativeBotAdapter; scheduler: BotScheduler; accounts: AccountManager; botsDirectory: string; dataDirectory: string;
  /** 외부 서비스 계정(Gmail·Google Drive)과 봇마다 준 계정·허용 행동. 토큰은 이 PC에만 있다. */
  connectors: Connectors;
  /** 채팅을 PostgreSQL에 두는 PC에만 있다. 실행기(remote/chat-executor)가 이것으로 저장소가 맡긴 차례를 돌린다. */
  hosted?: { link: ChatLink; store: DeviceBotStore; adapter: HostedBotAdapter; gate: { approve: (run: BotRun) => LaunchVerdict } };
};
export type NativeBotOptions = {
  launch?: boolean; changed?: () => void;
  /** 작업 상태 알림: 제때 돈 예약이 실행을 만들었을 때와 시작하지 못했을 때. */
  scheduled?: NativeBotAdapterOptions["scheduled"]; scheduleFailed?: BotSchedulerOptions["failed"];
} & Pick<NativeBotAdapterOptions, "resolveCli" | "readVersion" | "readModels" | "readUsage" | "readCommands" | "userHome"> & Pick<AccountManagerOptions, "osStore" | "readAntigravityStatus">;

/** 봇들의 집 폴더가 모이는 곳. */
export const botsDirectoryOf = (config: Pick<Config, "dataDirectory">) => path.join(config.dataDirectory, "bots");

/** 채팅과 봇을 이 PC의 relay.db가 아니라 채팅 저장소(PostgreSQL)에 두는 설정인지. */
export const hostsChat = (config: Pick<Config, "storage">) => Boolean(config.storage);

/** 명령 하나가 쓰는 동안만 봇 저장소를 연다. 봇을 직접 띄우지 않고 줄에 넣기만 한다(띄우는 것은 Relay 서버다). */
export async function withNativeBots<T>(config: Config, write: boolean, action: (bots: NativeBots) => T | Promise<T>): Promise<T> {
  const db = hostsChat(config) ? null : openDatabase(config, !write);
  try { return await action(createNativeBots(config, db, { launch: false })); } finally { db?.close(); }
}

/**
 * Relay 내장 봇의 저장소·실행기·어댑터를 한 벌로 만든다. 실행기와 예약은 부른 쪽이 `start()`해야 돈다(서버만 부른다).
 * 채팅을 PostgreSQL에 두는 설정이면 db를 쓰지 않는다.
 */
export function createNativeBots(config: Config, db: Database | null, options: NativeBotOptions = {}): NativeBots {
  const native = config.bots?.native;
  const botsDirectory = botsDirectoryOf(config);
  const { launch, changed, scheduled, scheduleFailed, osStore, readAntigravityStatus, ...probes } = options;
  let adapterRef: NativeBotAdapter | null = null;
  const accounts = new AccountManager({
    dataDirectory: config.dataDirectory,
    userHome: probes.userHome,
    osStore,
    readAntigravityStatus,
    resolveCli: (engine) => adapterRef?.catalog.cli(engine) ?? { path: null },
    onChange: (engine) => { adapterRef?.catalog.invalidate(engine); changed?.(); },
  });
  const connectors = new Connectors(config.dataDirectory);
  const accountEnv = (engine: Parameters<AccountManager["envFor"]>[0], accountId?: string) => accounts.envFor(engine, accountId);
  const accountMeta = (engine: Parameters<AccountManager["activeAccountLabel"]>[0], accountId?: string) => {
    if (!accountId || accountId === accounts.selectedId(engine)) return accounts.activeAccountLabel(engine);
    const found = accounts.view(engine).accounts.find((item) => item.id === accountId);
    return { id: accountId, label: found?.label ?? accountId };
  };
  // 바뀐 파일을 세는 한도. 화면 시험만 늘린다: CPU 상한에서 도는 시험은 git이 느려 본래의 한도에 걸린다.
  const countMs = Number(process.env.RELAY_TEST_TURN_MS) || undefined;
  const limits = {
    botsDirectory, dataDirectory: config.dataDirectory, launch, ...(launch === false ? {} : { turns: new TurnWatch(countMs), ...(countMs ? { countMs } : {}) }),
    inventoryEnvironment: () => adapterRef!.inventoryEnvironment(),
    accountKey: (engine: Parameters<AccountManager["selectedId"]>[0]) => accounts.selectedId(engine),
    inventoryDigest: (bot: NativeBot, cwd?: string) => inventoryRun(adapterRef!.inventoryEnvironment(cwd),bot).effective.digest,
    accountEnv: (engine: Parameters<AccountManager["envFor"]>[0]) => accounts.envFor(engine),
    accountMeta: (engine: Parameters<AccountManager["activeAccountLabel"]>[0]) => accounts.activeAccountLabel(engine),
    probeUsage: async (engine: Parameters<AccountManager["envFor"]>[0]) => adapterRef ? adapterRef.catalog.usage(engine, { fresh: true }) : null,
    ...(native?.maxRuns ? { maxRuns: native.maxRuns } : {}),
    ...(native?.turnMinutes !== undefined ? { turnMs: native.turnMinutes * 60_000 } : {}),
    ...(native?.idleMinutes !== undefined ? { idleTimeoutMs: native.idleMinutes * 60_000 } : {}),
    ...(native?.journalDays !== undefined ? { journalDays: native.journalDays } : {}),
    ...(native?.warmIdleSeconds ? { warmIdleMs: native.warmIdleSeconds * 1_000 } : {}),
  };
  const common = {
    botsDirectory, config: native, deviceId: config.remote?.deviceId ?? "local", deviceName: config.remote?.deviceName,
    materials: (botId: string) => guardOf(config, botId),
    waiting: (item: BotSchedule) => scheduleWaiting(config.dataDirectory, item),
    inventoryProfile: accounts.inventoryProfile.bind(accounts),
    accountEnv, accountMeta, accountKey: (engine: Parameters<AccountManager["selectedId"]>[0]) => accounts.selectedId(engine),
    ...probes,
  };
  const schedule = { ...(changed ? { changed } : {}), ...(scheduleFailed ? { failed: scheduleFailed } : {}) };
  /** 예약기. 이벤트 예약은 Task와 일정을 자료 저장소에서, 안건을 채팅 저장소에서 살핀다. */
  const schedulerOf = (store: BotStorage, adapter: NativeBotAdapter, more: Pick<ScheduleSources, "agendas"> & { receiver?: (item: BotSchedule) => Promise<string> } = {}) => {
    const planner = new PlannerSource(config);
    const guards = async (item: BotSchedule) => [...new Set([item.botId, await more.receiver?.(item) ?? item.botId])].map((botId) => guardOf(config, botId));
    const watch = new ScheduleWatch({
      dataDirectory: config.dataDirectory, store, adapter, transient: isTransient, ...schedule,
      sources: { tasks: () => planner.tasks(), events: () => planner.events(), ...(more.agendas ? { agendas: more.agendas } : {}), guards },
    });
    return new BotScheduler({ store, adapter, watch, ...schedule });
  };
  if (hostsChat(config)) {
    const link = new ChatLink(config), store = new DeviceBotStore(config.dataDirectory);
    // 실행기가 서기 전에는 아무 차례도 띄우지 않는다.
    const gate: { approve: (run: BotRun) => LaunchVerdict } = { approve: () => "wait" };
    const runner = new BotRunner({ ...limits, store, approve: (run) => gate.approve(run) });
    const adapter = new HostedBotAdapter({ ...common, store, runner }, link);
    adapterRef = adapter;
    const scheduler = schedulerOf(store, adapter, {
      agendas: (agoMs) => link.call<ChatRoomAgendaFeed>(`/api/v1/chats/rooms/agendas?ago=${Math.round(agoMs)}`),
      // 매니저에게 보내는 예약은 지금의 매니저가 받는다.
      receiver: async (item) => (item.room?.target === "host" ? (await link.read<ChatRoomsResponse>("/api/v1/chats/rooms")).items.find((room) => room.id === item.room!.id)?.hostBotId ?? item.botId : item.botId),
    });
    return { store, runner, adapter, scheduler, accounts, botsDirectory, dataDirectory: config.dataDirectory, connectors, hosted: { link, store, adapter, gate } };
  }
  if (!db) throw new RelayError("INTERNAL_ERROR", "봇 저장소를 열 수 없습니다.", 5, 500);
  const store = new NativeBotStore(db), runner = new BotRunner({ ...limits, store });
  const adapter = new NativeBotAdapter({ ...common, store, runner, chats: new ChatStore(db), ...(scheduled ? { scheduled } : {}) });
  adapterRef = adapter;
  return { store, runner, adapter, scheduler: schedulerOf(store, adapter), accounts, botsDirectory, dataDirectory: config.dataDirectory, connectors };
}
