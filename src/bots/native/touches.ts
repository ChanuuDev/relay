import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { localDirectory } from "../../storage/profile";
import { BOT_RUN_ID } from "./store";
import { readLease, warmDirectory } from "./warm";

/*
 * 봇의 차례 안에서 부른 `relay`가 Task를 어느 칸으로 옮겼는지 적어 둔다. 이벤트 예약이 자기 차례가 만든 변화로 다시 돌지 않게 하는 데만 쓴다.
 * 작업 기록(log)에는 칸을 옮긴 일이 다 남지 않고(`relay board place`), 세션 ID를 알 수 없는 에이전트도 있어 따로 둔다.
 * 차례마다 파일 하나이고 한 줄이 한 번이다. 적지 못해도 봇의 명령은 그대로 된다.
 */

export type Touch = { runId: string; id: string; to: string; at: number };

const KEEP_MS = 3 * 24 * 60 * 60_000;
const folder = (dataDirectory: string) => path.join(localDirectory(dataDirectory), "touches");

/** 봇의 차례가 아니면 아무것도 적지 않는다. 워밍으로 이어 쓰는 프로세스는 지금 맡은 실행으로 적는다. */
export function noteTouches(dataDirectory: string, moved: readonly { id: string; to: string }[], env: Record<string, string | undefined> = process.env): void {
  const given = env.RELAY_RUN_ID?.trim() ?? "";
  if (!moved.length || !BOT_RUN_ID.test(given)) return;
  try {
    const lease = readLease(warmDirectory(path.join(dataDirectory, "bots"), given)), runId = lease?.state === "active" && lease.run && BOT_RUN_ID.test(lease.run) ? lease.run : given;
    mkdirSync(folder(dataDirectory), { recursive: true, mode: 0o700 });
    const at = Date.now();
    appendFileSync(path.join(folder(dataDirectory), `${runId}.jsonl`), moved.map((item) => `${JSON.stringify({ id: item.id, to: item.to, at })}\n`).join(""), { mode: 0o600 });
  } catch { /* 이벤트 예약이 한 번 더 돌 수 있을 뿐이다(한도가 있다) */ }
}

/** 적어 둔 것을 모두 읽는다. 오래된 파일은 지운다. */
export function readTouches(dataDirectory: string, now = Date.now()): Touch[] {
  let names: string[];
  try { names = readdirSync(folder(dataDirectory)); } catch { return []; }
  return names.filter((name) => name.endsWith(".jsonl")).flatMap((name) => {
    const file = path.join(folder(dataDirectory), name), runId = name.slice(0, -".jsonl".length);
    try {
      if (now - statSync(file).mtimeMs > KEEP_MS) { rmSync(file, { force: true }); return []; }
      return readFileSync(file, "utf8").split("\n").flatMap((line): Touch[] => {
        if (!line.trim()) return [];
        try { const item = JSON.parse(line) as Touch; return typeof item.id === "string" && typeof item.to === "string" && typeof item.at === "number" ? [{ runId, id: item.id, to: item.to, at: item.at }] : []; } catch { return []; }
      });
    } catch { return []; }
  });
}
