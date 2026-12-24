import { expect, test } from "bun:test"; import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path";
import { workingBots } from "../src/vcs/working";
test("그 폴더에서 도는 차례의 봇만", () => {
  const root = mkdtempSync(path.join(tmpdir(), "relay-working-")), repo = path.join(root, "repo");
  try {
    const run = (id: string, botId: string, state: string, cwd: string | null) => { const dir = path.join(root, id); mkdirSync(dir); if (cwd) writeFileSync(path.join(dir, "run.json"), JSON.stringify({ command: "x", cwd, attempts: [{}] })); return { id, botId, state }; };
    const runs = [run("a", "one", "running", path.join(repo, "src")), run("b", "two", "queued", repo), run("c", "three", "running", path.join(root, "repo-2")), run("d", "four", "running", null), run("e", "one", "running", repo)];
    const nativeBots = { store: { liveRuns: () => runs, bot: (id: string) => ({ name: `${id} 봇` }) }, runner: { dir: (item: { id: string }) => path.join(root, item.id) } } as never;
    expect(workingBots(nativeBots)(repo)).toEqual(["one 봇"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
