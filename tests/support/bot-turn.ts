import { mkdirSync } from "node:fs";
import path from "node:path";
import { NativeBotStore } from "../../src/bots/native/store";
import { loadConfig } from "../../src/config";
import { openDatabase } from "../../src/db/database";

/** 지금 도는 차례 하나를 만들고, 그 안에서 부른 `relay`가 받는 환경 변수를 돌려준다. 기억과 자율 지침은 도는 차례에서만 다룬다. */
export function insideRun(dir: string, botId: string) {
  const db = openDatabase(loadConfig(dir));
  try {
    const store = new NativeBotStore(db);
    const run = store.createRun({ botId, sessionId: "session", resume: false, limitMs: 60_000 });
    store.claimRun(run.id, Date.now());
    mkdirSync(path.join(dir, "bots", botId, "runs", run.id), { recursive: true });
    return { RELAY_BOT_ID: botId, RELAY_RUN_ID: run.id };
  } finally { db.close(); }
}
