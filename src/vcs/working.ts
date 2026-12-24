import type { NativeBots } from "../bots/native";
import { overlaps } from "../bots/native/warm";
import { turnFolders } from "./turns";

/** 그 폴더나 그 안에서 지금 파일을 고칠 수 있는 봇의 이름. 스페이스에 작업 디렉토리가 없으면 봇의 프로젝트 폴더로 본다. */
export const workingBots = ({ store, runner }: Pick<NativeBots, "store" | "runner">) => (root: string): string[] => [...new Set(store.liveRuns().filter((run) => run.state === "running").flatMap((run) => {
  const bot = runner.settings(run);
  return bot && overlaps([root], turnFolders(run, bot)) ? [bot.name] : [];
}))];
