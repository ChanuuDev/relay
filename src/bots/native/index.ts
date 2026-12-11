import type { Database } from "bun:sqlite";
import path from "node:path";
import { ChatStore } from "../../chat/chat.store";
import type { Config } from "../../config";
import { NativeBotAdapter } from "../native.adapter";
import { BotRunner } from "./runner";
import { NativeBotStore } from "./store";

export type NativeBots = { store: NativeBotStore; runner: BotRunner; adapter: NativeBotAdapter; botsDirectory: string };

/** 봇들의 집 폴더가 모이는 곳. */
export const botsDirectoryOf = (config: Pick<Config, "dataDirectory">) => path.join(config.dataDirectory, "bots");

/** Relay 내장 봇의 저장소·실행기·어댑터를 한 벌로 만든다. 실행기는 부른 쪽이 `start()`해야 줄을 돌린다. */
export function createNativeBots(config: Config, db: Database, options: { launch?: boolean } = {}): NativeBots {
  const native = config.bots?.native;
  const botsDirectory = botsDirectoryOf(config);
  const store = new NativeBotStore(db);
  const runner = new BotRunner({
    store, botsDirectory, dataDirectory: config.dataDirectory, launch: options.launch,
    ...(native?.maxRuns ? { maxRuns: native.maxRuns } : {}),
    ...(native?.turnMinutes ? { turnMs: native.turnMinutes * 60_000 } : {}),
    ...(native?.journalDays !== undefined ? { journalDays: native.journalDays } : {}),
  });
  const adapter = new NativeBotAdapter({
    store, runner, botsDirectory, chats: new ChatStore(db), config: native, deviceId: config.remote?.deviceId ?? "local", deviceName: config.remote?.deviceName,
  });
  return { store, runner, adapter, botsDirectory };
}
