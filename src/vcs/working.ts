import type { NativeBots } from "../bots/native";
import { readRunSpec } from "../bots/native/shim";
import { overlaps } from "../bots/native/warm";

/** 그 폴더나 그 안에서 지금 일하는 봇의 이름. 차례의 작업 폴더는 실행 폴더의 run.json에 있다. */
export const workingBots = ({ store, runner }: Pick<NativeBots, "store" | "runner">) => (root: string): string[] => [...new Set(store.liveRuns().filter((run) => run.state === "running").flatMap((run) => {
  try { return overlaps([root], [readRunSpec(runner.dir(run)).cwd]) ? [store.bot(run.botId)?.name ?? "봇"] : []; } catch { return []; /* 아직 띄우는 중이라 run.json이 없다 */ }
}))];
