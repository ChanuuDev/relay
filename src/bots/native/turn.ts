import { RelayError } from "../../errors";
import { BOT_RUN_ID, NATIVE_BOT_ID, type BotRun, type BotStorage } from "./store";
import { readLease, warmDirectory } from "./warm";

/*
 * 봇의 차례 안에서 부른 `relay`가 어느 봇의 어느 실행인지 가린다. 값은 Relay가 차례를 띄울 때 넣은 환경 변수에서 읽고,
 * 실행 기록과 대조해 지금 도는 차례인지 확인한다.
 */

/** 봇의 차례 안이면 그 봇의 ID. 사람이 부른 명령이면 null이다. */
export const turnBotId = (env: Record<string, string | undefined> = process.env): string | null => env.RELAY_BOT_ID?.trim() || null;

/**
 * 이 명령을 부른 차례의 실행. 그 봇의 지금 도는 실행이 아니면 null이다.
 * 워밍으로 프로세스를 이어 쓰는 Codex는 환경 변수에 그 프로세스를 처음 띄운 실행이 남아 있다. 그때는 지킴이가 적어 둔 지금 맡은 실행을 본다.
 */
export function turnRun(bots: { store: Pick<BotStorage, "run">; botsDirectory: string }, botId: string, env: Record<string, string | undefined> = process.env): BotRun | null {
  const given = env.RELAY_RUN_ID?.trim() ?? "";
  if (!NATIVE_BOT_ID.test(botId) || !BOT_RUN_ID.test(given)) return null;
  const first = bots.store.run(given);
  if (!first || first.botId !== botId) return null;
  if (first.state === "running") return first;
  const lease = readLease(warmDirectory(bots.botsDirectory, given));
  if (lease?.state !== "active" || !lease.run || !BOT_RUN_ID.test(lease.run)) return null;
  const now = bots.store.run(lease.run);
  return now?.state === "running" && now.botId === botId && now.threadId === first.threadId ? now : null;
}

/** 대화방의 차례 안에서 부른 명령이면 그 방. 사람이 불렀거나 일반 채팅의 차례면 null이다. */
export function turnRoom(bots: { store: Pick<BotStorage, "run">; botsDirectory: string }, env: Record<string, string | undefined> = process.env) {
  const botId = turnBotId(env);
  return botId ? turnRun(bots, botId, env)?.scope?.room ?? null : null;
}

/** 지금 도는 차례 안에서만 하는 일의 문지기. what은 거절할 때 보일 명령 이름이다. */
export function needTurnRun(bots: { store: Pick<BotStorage, "run">; botsDirectory: string }, botId: string, what: string, env: Record<string, string | undefined> = process.env): BotRun {
  const run = turnRun(bots, botId, env);
  if (!run) throw new RelayError("FORBIDDEN", `${what}은(는) Relay가 띄운 차례가 도는 동안에만 씁니다. 이 봇의 지금 도는 실행을 확인할 수 없습니다(RELAY_RUN_ID).`, 2, 403);
  return run;
}

/** 실행을 확인할 수 없는 봇은 개인 기억과 자율 지침에 접근하지 않는다. */
export function memoryRun(bots: Parameters<typeof needTurnRun>[0], id: string) {
  const run = needTurnRun(bots, id, "기억과 자율 지침");
  if (run.scope?.memory === false) throw new RelayError("FORBIDDEN", "이 채팅에서는 기억과 자율 지침을 사용하지 않습니다.", 2, 403);
  return run;
}
