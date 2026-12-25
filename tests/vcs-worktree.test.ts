import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GitConflict, GitPick, GitRun, GitStatus, LineRange } from "@relay/core";
import { serveGit } from "../src/vcs/api";
import { readContent, WORK } from "../src/vcs/content";
import { gitText } from "../src/vcs/git";
import { repoOf } from "../src/vcs/repo";
import { act, cleanUp, folder, fresh, service, SLOW } from "./vcs-helpers";

/* 작업 폴더를 따로 더 만든 저장소(git worktree). 색인과 하던 일은 그 작업 폴더의 것이고, 브랜치와 스태시는 함께 쓴다. */
afterAll(cleanUp);
async function side() {
  const r = await fresh(); await r.commit("처음", { a: "1\n2\n3\n4\n5\n6\n", b: "1\n" });
  const dir = path.join(folder(), "따로 둔 곳"), g = (...args: string[]) => gitText(dir, args), to = service(), at = (file: string) => path.join(dir, file);
  await r.g("worktree", "add", "-q", "-b", "곁", dir);
  const get = async <T>(name: string, query: Record<string, string> = {}) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: dir, ...query }, null, null) as { body: T }).body;
  const status = () => get<GitStatus>("status"), head = async () => (await g("rev-parse", "HEAD")).trim(), run = (action: unknown): Promise<GitRun> => act(to, dir, action);
  const picks = async (...names: string[]): Promise<GitPick[]> => (await status()).files.filter(({ file }) => !names.length || names.includes(file)).map(({ file, oldFile, stamp }) => ({ file, stamp, ...(oldFile ? { oldFile } : {}) }));
  return { r, dir, g, to, at, get, status, head, run, picks, put: (file: string, text: string) => writeFileSync(at(file), text), read: (file: string) => readFileSync(at(file), "utf8"),
    commit: async (files: GitPick[], more: Record<string, unknown> = {}) => run({ do: "commit", message: "고른 것", amend: false, head: await head(), files, push: false, ...more }) };
}
const main = async (r: Awaited<ReturnType<typeof fresh>>) => [(await r.g("rev-parse", "HEAD")).trim(), await r.g("status", "--porcelain"), await r.g("ls-files", "-s")].join("\n");

describe("따로 둔 작업 폴더", () => {
  test.concurrent("고른 줄만 커밋하고, 앞 커밋을 고치고, 되돌렸다 되살린다. 본래 폴더는 그대로다", async () => {
    const s = await side(), was = await main(s.r); s.put("a", "하나\n2\n3\n4\n5\n여섯\n"); s.put("b", "2\n"); s.put("새 것", "새\n"); await s.g("add", "b");
    expect(await s.status()).toMatchObject({ repo: { path: s.dir, branch: "곁", state: null } });
    const { digest } = await readContent(await repoOf(s.dir), { file: "a", before: await s.head(), after: WORK }), ranges: LineRange[] = [{ from: 0, fromCount: 1, to: 0, toCount: 1 }];
    expect(await s.commit([{ ...(await s.picks("a"))[0]!, lines: { digest, ranges } }])).toMatchObject({ state: "done" });
    expect(await s.g("show", "HEAD:a")).toBe("하나\n2\n3\n4\n5\n6\n"); expect(s.read("a")).toBe("하나\n2\n3\n4\n5\n여섯\n"); expect((await s.g("diff", "--cached", "--name-only")).trim()).toBe("b");
    expect(await s.commit(await s.picks("새 것"), { amend: true, message: "고쳐 쓴 것" })).toMatchObject({ state: "done" }); expect((await s.g("log", "--format=%s")).trim().split("\n")).toEqual(["고쳐 쓴 것", "처음"]);
    const gone = await s.run({ do: "discard", files: await s.picks("a", "b") }); expect(gone).toMatchObject({ state: "done" }); expect([s.read("a"), s.read("b")]).toEqual(["하나\n2\n3\n4\n5\n6\n", "1\n"]);
    expect(await s.run({ do: "restore", discard: gone.id })).toMatchObject({ state: "done" }); expect([s.read("a"), s.read("b")]).toEqual(["하나\n2\n3\n4\n5\n여섯\n", "2\n"]);
    expect(await main(s.r)).toBe(was);
  }, SLOW);
  test.concurrent("스태시에 넣고 꺼내며, 다른 작업 폴더가 쓰는 브랜치로는 옮기지 않는다", async () => {
    const s = await side(), was = await main(s.r); s.put("a", "고침\n"); s.put("새 것", "새\n");
    expect(await s.run({ do: "stash", message: "잠깐", untracked: true })).toMatchObject({ state: "done" }); expect((await s.status()).files).toEqual([]);
    const { items } = await s.get<{ items: { id: string }[] }>("stashes"); expect(items).toHaveLength(1);
    expect(await s.run({ do: "stash-apply", stash: items[0]!.id })).toMatchObject({ state: "done" }); expect([s.read("a"), s.read("새 것")]).toEqual(["고침\n", "새\n"]);
    // 화면은 이런 브랜치를 고르지 못하게 막아 둔다(git-branches.tsx).
    expect((await s.run({ do: "switch", branch: "main" })).error).toMatchObject({ code: "GIT_FAILED" }); expect((await s.run({ do: "branch-delete", branch: "main", force: false })).error).toMatchObject({ code: "GIT_FAILED" });
    expect(await s.run({ do: "switch", branch: "더", start: await s.head() })).toMatchObject({ state: "done" }); expect((await s.status()).repo.branch).toBe("더"); expect(await main(s.r)).toBe(was);
  }, SLOW);
  test.concurrent("합치다 난 충돌을 풀어 마치고, 그만두고, 다시 얹는다", async () => {
    const s = await side(); await s.r.commit("본래의 일", { a: "1\n2\n3\n4\n5\n본래\n" }); s.put("a", "1\n2\n3\n4\n5\n곁\n"); expect(await s.commit(await s.picks("a"))).toMatchObject({ state: "done" });
    const was = await main(s.r), before = await s.head(), torn = async () => (await s.status()).files.filter((file) => file.change === "conflict").map((file) => file.file);
    const solve = async (how: string, text?: string) => s.run({ do: "resolve", file: "a", stamp: (await s.get<GitConflict>("conflict", { file: "a" })).stamp, how, ...(text === undefined ? {} : { text }) });
    expect((await s.run({ do: "merge", branch: "main" })).error).toMatchObject({ code: "GIT_CONFLICT" }); expect(await s.status()).toMatchObject({ repo: { state: "merge" }, doing: { mine: "곁", theirs: "main" } }); expect(await torn()).toEqual(["a"]);
    expect(await s.run({ do: "abort", state: "merge" })).toMatchObject({ state: "done" }); expect([await s.head(), (await s.status()).files.length]).toEqual([before, 0]);
    await s.run({ do: "merge", branch: "main" }); expect(await solve("text", "1\n2\n3\n4\n5\n둘 다\n")).toMatchObject({ state: "done" }); expect(await s.run({ do: "unresolve", file: "a" })).toMatchObject({ state: "done" }); expect(await torn()).toEqual(["a"]);
    await solve("text", "1\n2\n3\n4\n5\n둘 다\n"); expect(await s.run({ do: "continue", state: "merge" })).toMatchObject({ state: "done" }); expect([s.read("a"), (await s.g("rev-list", "--parents", "-1", "HEAD")).trim().split(" ").length]).toEqual(["1\n2\n3\n4\n5\n둘 다\n", 3]);
    await s.g("reset", "-q", "--hard", before); expect((await s.run({ do: "rebase", branch: "main" })).error).toMatchObject({ code: "GIT_CONFLICT" }); expect(await s.status()).toMatchObject({ repo: { state: "rebase", branch: "곁" } });
    await solve("mine"); expect(await s.run({ do: "continue", state: "rebase" })).toMatchObject({ state: "done" }); expect([s.read("a"), (await s.status()).repo.branch]).toEqual(["1\n2\n3\n4\n5\n곁\n", "곁"]);
    expect(await main(s.r)).toBe(was); expect(existsSync(path.join(s.r.dir, ".git", "MERGE_HEAD"))).toBe(false);
  }, SLOW);
  test.concurrent("보내고 가져온다", async () => {
    const s = await side(), bare = path.join(folder(), "원격.git"); mkdirSync(bare); await gitText(bare, ["init", "-q", "--bare", "-b", "main"]); await s.g("remote", "add", "origin", bare);
    s.put("b", "보낼 것\n"); expect(await s.commit(await s.picks("b"), { push: true })).toMatchObject({ state: "done" }); expect((await gitText(bare, ["rev-parse", "곁"], { long: true })).trim()).toBe(await s.head());
    const ahead = await s.head(); await s.g("reset", "-q", "--hard", "HEAD~1"); expect((await s.status()).upstream).toMatchObject({ behind: 1, ahead: 0 }); expect(await s.run({ do: "pull", how: "ff" })).toMatchObject({ state: "done" }); expect(await s.head()).toBe(ahead);
  }, SLOW);
});
