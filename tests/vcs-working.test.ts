import { expect, test } from "bun:test";
import path from "node:path";
import { workingBots } from "../src/vcs/working";

test("그 폴더의 파일을 고칠 수 있는 차례를 도는 봇만", () => {
  const repo = path.resolve("repo"), bot = (name: string, projectPaths: string[] = [], level = "work") => ({ name, projectPaths, level });
  const bots = { one: bot("하나", ["C:/딴 곳", repo]), two: bot("둘", [repo]), three: bot("셋", [`${repo}-2`]), four: bot("넷", [repo], "read"), five: bot("다섯", [`${repo}-2`]), six: bot("여섯", [repo]) } as Record<string, ReturnType<typeof bot>>;
  const run = (botId: string, state = "running", workDir?: string) => ({ botId, state, ...(workDir === undefined ? {} : { scope: { workDir } }) });
  // 스페이스의 작업 디렉토리가 있으면 봇의 프로젝트 폴더가 아니라 거기서 일한다. 읽기만 하는 봇과 줄 서 있는 차례는 세지 않는다.
  const runs = [run("one"), run("one"), run("two", "queued"), run("three"), run("four"), run("five", "running", path.join(repo, "src")), run("six", "running", `${repo}-2`), run("gone")];
  const working = workingBots({ store: { liveRuns: () => runs }, runner: { settings: (item: { botId: string }) => bots[item.botId] ?? null } } as never);
  expect(working(repo)).toEqual(["하나", "다섯"]);
});
