import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { git, gitText, LITERAL } from "../src/vcs/git";
import { repoOf, stateOf } from "../src/vcs/repo";
import { cleanUp, fresh, SLOW } from "./vcs-helpers";

/* 설계 메모 02의 명령 표에 적은 git 명령이 적힌 대로 답하는지. 충돌 모듈을 만들 때 그 모듈의 시험으로 바꿔 간다. */
afterAll(cleanUp);

describe("충돌", () => {
  const clash = async () => { const r = await fresh(); await r.commit("처음", { a: "1\n", b: "1\n" }); await r.g("switch", "-q", "-c", "남"); const theirs = await r.commit("남", { a: "남\n" }); await r.g("switch", "-q", "main"); const mine = await r.commit("나", { a: "나\n" }); return { r, mine, theirs, repo: await repoOf(r.dir) }; };
  test.concurrent("합치기: 고른 쪽으로 풀고 계속하기", async () => {
    const { r, repo } = await clash(); expect(await r.fail("merge", "--no-edit", "남")).toBe("GIT_CONFLICT"); expect(stateOf(repo)).toBe("merge");
    expect(await r.fail("merge", "--continue")).toBe("GIT_CONFLICT");
    await r.g("checkout", "--theirs", "--", "a"); expect(r.read("a")).toBe("남\n"); await r.g("add", "--", "a"); await r.g("merge", "--continue"); expect(stateOf(repo)).toBeNull();
  }, SLOW);
  test.concurrent("리베이스: ours는 옮겨 갈 쪽, theirs는 내 커밋이다. 건너뛰기와 그만두기", async () => {
    const { r, mine, repo } = await clash(); expect(await r.fail("rebase", "남")).toBe("GIT_CONFLICT"); expect(stateOf(repo)).toBe("rebase");
    await r.g("checkout", "--theirs", "--", "a"); expect(r.read("a")).toBe("나\n");
    await r.g("rebase", "--abort"); expect((await r.g("rev-parse", "HEAD")).trim()).toBe(mine);
    await r.fail("rebase", "남"); await r.g("rebase", "--skip"); expect((await r.g("log", "--format=%s")).trim().split("\n")).toEqual(["남", "처음"]);
  }, SLOW);
  test.concurrent("가져다 쓰기(cherry-pick)와 되돌리는 커밋(revert)", async () => {
    const { r, theirs, repo } = await clash(); expect(await r.fail("cherry-pick", theirs)).toBe("GIT_CONFLICT"); expect(stateOf(repo)).toBe("cherry-pick"); await r.g("cherry-pick", "--abort");
    const only = await r.commit("b만", { b: "2\n" }); await r.commit("b 또", { b: "3\n" });
    expect(await r.fail("revert", "--no-edit", only)).toBe("GIT_CONFLICT"); expect(stateOf(repo)).toBe("revert"); r.put("b", "풀었음\n"); await r.g("add", "--", "b"); await r.g("revert", "--continue");
    expect((await r.g("log", "-1", "--format=%s")).trim()).toBe('Revert "b만"');
  }, SLOW);
  test.concurrent("한쪽이 지운 파일은 단계가 하나 비고, 그쪽을 고르면 지운다", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n", b: "1\n" }); await r.g("switch", "-q", "-c", "남"); await r.g("rm", "-q", "a"); await r.commit("남이 지움", {}); await r.g("switch", "-q", "main"); await r.commit("나는 고침", { a: "2\n" });
    await r.fail("merge", "--no-edit", "남"); const stages = (await r.g("ls-files", "-u", "-z", "--", "a")).split("\0").filter(Boolean).map((row) => row.split("\t")[0]!.split(" ")[2]); expect(stages).toEqual(["1", "2"]);
    expect((await git(r.dir, ["checkout", "--theirs", "--", "a"])).code).not.toBe(0); await r.g("rm", "-q", "--", "a"); await r.g("merge", "--continue"); expect(existsSync(r.at("a"))).toBe(false);
  }, SLOW);
});

describe("되돌리기", () => {
  test.concurrent("작업 파일을 그대로 남겨 두고(blob) 되돌린 뒤 똑같이 살린다", async () => {
    const r = await fresh(true); await r.commit("처음", { a: "1\r\n2\r\n" }); r.put("a", "1\r\n고침\n"); await r.g("add", "a"); r.put("a", "1\r\n더 고침\n");
    const blob = (await r.g("hash-object", "-w", "--no-filters", "--", "a")).trim();
    await gitText(r.dir, ["restore", "--source=HEAD", "--staged", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"], { env: LITERAL, input: "a" });
    expect(r.read("a")).toBe("1\r\n2\r\n"); expect((await r.g("status", "--porcelain")).trim()).toBe("");
    expect((await git(r.dir, ["cat-file", "blob", blob])).out.toString()).toBe("1\r\n더 고침\n");
  }, SLOW);
});
