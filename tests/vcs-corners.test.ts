import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import type { GitContent, GitStatus, LineRange } from "@relay/core";
import { serveGit } from "../src/vcs/api";
import { act, cleanUp, desk, fresh, service, SLOW } from "./vcs-helpers";

/* 흔하지 않지만 틀리면 내용을 잃거나 고르지 않은 것이 커밋되는 상태. 색인에만 있는 변경과, 파일과 폴더가 자리를 바꾼 것이다. */
afterAll(cleanUp);
const body = (tail = "") => Array.from({ length: 20 }, (_, i) => `줄 ${i}`).join("\n") + `\n${tail}`;
const DONE = { state: "done", error: null };

describe("작업 폴더만 봐서는 모르는 변경을 커밋한다", () => {
  test.concurrent("실행 권한: 권한만 바꾼 것, 권한을 준 새 파일, 권한이 있는 파일을 옮긴 것", async () => {
    const s = await desk({ "a.sh": body(), "b.sh": body("b\n"), "c.sh": body("c\n") }); await s.r.g("update-index", "--chmod=+x", "b.sh", "c.sh"); await s.r.g("commit", "-qm", "권한");
    await s.r.g("update-index", "--chmod=+x", "a.sh"); expect(await s.list()).toEqual(["modified a.sh"]); expect(await s.commit(await s.picks())).toMatchObject(DONE); expect(await s.tree()).toEqual(["a.sh*", "b.sh*", "c.sh*"]);
    // 스테이징하고 옮긴 것과 스테이징하지 않고 옮긴 것
    await s.r.g("mv", "b.sh", "b2.sh"); renameSync(s.r.at("c.sh"), s.r.at("c2.sh")); s.r.put("새.sh", "x\n"); await s.r.g("add", "--chmod=+x", "새.sh"); expect(await s.list()).toEqual(["added 새.sh", "renamed b.sh → b2.sh", "renamed c.sh → c2.sh"]);
    expect(await s.commit(await s.picks())).toMatchObject(DONE); expect(await s.tree()).toEqual(["a.sh*", "b2.sh*", "c2.sh*", "새.sh*"]); expect(await s.left()).toEqual([]);
  }, SLOW);

  test.concurrent("대소문자만 바꾼 파일과 폴더", async () => {
    const s = await desk({ "Readme.md": body(), "One.md": body("1\n"), "docs/a.md": body("a\n"), "docs/b.md": body("b\n"), "줄.md": body("줄\n") });
    await s.r.g("mv", "Readme.md", "README.md"); expect(await s.commit(await s.picks())).toMatchObject(DONE); expect(await s.tree()).toEqual(["One.md", "README.md", "docs/a.md", "docs/b.md", "줄.md"]); expect(await s.left()).toEqual([]);
    // 옮기며 모두 고쳐 짝이 없어진 것, 폴더의 크기를 바꾸고 하나만 고른 것
    await s.r.g("mv", "One.md", "ONE.md"); s.r.put("ONE.md", "모두 다른 글\n"); await s.r.g("add", "ONE.md"); await s.r.g("mv", "docs", "tmp"); await s.r.g("mv", "tmp", "Docs");
    expect(await s.list()).toEqual(["added ONE.md", "deleted One.md", "renamed docs/a.md → Docs/a.md", "renamed docs/b.md → Docs/b.md"]);
    expect(await s.commit(await s.picks("One.md", "ONE.md", "Docs/a.md"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["Docs/a.md", "ONE.md", "README.md", "docs/b.md", "줄.md"]); expect(await s.r.g("show", "HEAD:ONE.md")).toBe("모두 다른 글\n"); expect(await s.left()).toEqual(["R  docs/b.md -> Docs/b.md"]);
    // 이름의 대소문자를 바꾸고 고친 파일에서 줄 하나만
    await s.r.g("mv", "줄.md", "줄.MD"); s.r.put("줄.MD", body("줄\n").replace("줄 0\n", "첫 줄\n").replace("줄 19\n", "끝 줄\n")); const before = await s.head(), [pick] = await s.picks("줄.MD"), { digest, whole } = await s.get<GitContent>("content", { file: "줄.MD", oldFile: "줄.md", before, after: "work" });
    const ranges: LineRange[] = [{ from: 0, fromCount: 1, to: 0, toCount: 1 }]; expect(whole).toBeNull(); expect(await s.commit([{ ...pick!, lines: { digest, ranges } }])).toMatchObject(DONE);
    expect(await s.tree()).toContain("줄.MD"); expect(await s.tree()).not.toContain("줄.md"); expect(await s.r.g("show", "HEAD:줄.MD")).toBe(body("줄\n").replace("줄 0\n", "첫 줄\n"));
  }, SLOW);

  test.concurrent("색인에서만 뺀 파일은 저장소에서 빠지고 작업 폴더에는 남는다. 무시하는데 더한 파일과 뜻만 적은 파일도 고른 대로다", async () => {
    const s = await desk({ "비밀.env": "A=1\n", "글.txt": "1\n" }); s.r.put(".gitignore", "비밀.env\n*.log\n"); await s.r.g("rm", "-q", "--cached", "비밀.env"); s.r.put("비밀.env", "A=2\n"); expect(await s.list()).toEqual(["deleted 비밀.env", "untracked .gitignore"]);
    expect(await s.commit(await s.picks("비밀.env"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["글.txt"]); expect(s.r.read("비밀.env")).toBe("A=2\n"); expect(await s.left()).toEqual(["?? .gitignore"]);
    s.r.put("꼭.log", "1\n"); await s.r.g("add", "-f", "꼭.log"); s.r.put("뜻만.txt", "1\n"); s.r.put("뜻도.txt", "2\n"); await s.r.g("add", "-N", "뜻만.txt", "뜻도.txt");
    expect(await s.commit(await s.picks("꼭.log", "뜻도.txt"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["글.txt", "꼭.log", "뜻도.txt"].sort()); expect(await s.left()).toEqual([" A 뜻만.txt", "?? .gitignore"].sort());
    // 색인에서 뺀 것 하나 때문에 다른 파일의 짝을 못 찾지 않는다.
    await s.r.g("rm", "-q", "--cached", "꼭.log"); rmSync(s.r.at("꼭.log")); await s.commit(await s.picks("뜻만.txt")); s.r.put("옛.txt", body()); await s.commit(await s.picks("옛.txt")); renameSync(s.r.at("옛.txt"), s.r.at("새.txt"));
    expect(await s.list()).toEqual(["deleted 꼭.log", "renamed 옛.txt → 새.txt", "untracked .gitignore"]);
  }, SLOW);
});

describe("고르지 않은 새 파일은 커밋하지도 지우지도 않는다", () => {
  test.concurrent("옮긴 파일의 옛 이름으로 다시 만든 파일", async () => {
    const s = await desk({ "옛.txt": body(), "그대로.txt": "1\n" }); await s.r.g("mv", "옛.txt", "새.txt"); s.r.put("옛.txt", "전혀 다른 새 파일\n"); expect(await s.list()).toEqual(["renamed 옛.txt → 새.txt", "untracked 옛.txt"]);
    // 되돌리면 옛 이름의 자리가 필요하다. 그 파일을 함께 고르기 전에는 하지 않는다.
    const no = await s.discard("새.txt"); expect(no).toMatchObject({ state: "failed", error: { code: "GIT_DIRTY", files: ["옛.txt"] } }); expect([s.r.read("옛.txt"), s.r.read("새.txt")]).toEqual(["전혀 다른 새 파일\n", body()]);
    const both = await s.discard(); expect(both).toMatchObject(DONE); expect([s.r.read("옛.txt"), existsSync(s.r.at("새.txt")), await s.left()]).toEqual([body(), false, []]);
    expect(await s.run({ do: "restore", discard: both.id })).toMatchObject(DONE); expect([s.r.read("옛.txt"), s.r.read("새.txt")]).toEqual(["전혀 다른 새 파일\n", body()]);
    await s.r.g("rm", "-q", "--cached", "옛.txt"); await s.r.g("add", "새.txt"); expect(await s.commit(await s.picks("새.txt"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["그대로.txt", "새.txt"].sort()); expect(await s.left()).toEqual(["?? 옛.txt"]); expect(s.r.read("옛.txt")).toBe("전혀 다른 새 파일\n");
  }, SLOW);

  test.concurrent("파일이 있던 자리에 생긴 폴더", async () => {
    const s = await desk({ a: "파일이었다\n", "그대로": "1\n" }); rmSync(s.r.at("a")); mkdirSync(s.r.at("a/깊은 곳"), { recursive: true }); s.r.put("a/고름", "고름\n"); s.r.put("a/깊은 곳/안 고름", "안 고름\n");
    expect(await s.discard("a")).toMatchObject({ state: "failed", error: { code: "GIT_DIRTY", files: ["a/고름", "a/깊은 곳/안 고름"].sort() } }); expect(s.disk()).toEqual(["a/고름", "a/깊은 곳/안 고름", "그대로"].sort());
    const both = await s.discard(); expect(both).toMatchObject(DONE); expect(s.disk()).toEqual(["a", "그대로"]); expect(await s.run({ do: "restore", discard: both.id })).toMatchObject(DONE); expect(s.disk()).toEqual(["a/고름", "a/깊은 곳/안 고름", "그대로"].sort());
    expect(await s.commit(await s.picks("a", "a/고름"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["a/고름", "그대로"]); expect(await s.left()).toEqual(['?? "a/깊은 곳/"']);
  }, SLOW);

  test.concurrent("폴더가 있던 자리에 생긴 파일", async () => {
    const s = await desk({ "d/x": "안에 있었다\n", "d/y": "y\n", "그대로": "1\n" }); rmSync(s.r.at("d"), { recursive: true }); s.r.put("d", "새로 쓴 글\n");
    expect(await s.discard("d/x")).toMatchObject({ state: "failed", error: { code: "GIT_DIRTY", files: ["d"] } }); expect(s.r.read("d")).toBe("새로 쓴 글\n");
    const both = await s.discard(); expect(both).toMatchObject(DONE); expect(s.disk()).toEqual(["d/x", "d/y", "그대로"]); const back = await s.run({ do: "restore", discard: both.id }); expect(back).toMatchObject(DONE); expect(back.note).toBeUndefined(); expect(s.r.read("d")).toBe("새로 쓴 글\n");
    expect(await s.commit(await s.picks("d/x"))).toMatchObject(DONE); expect(await s.tree()).toEqual(["d/y", "그대로"]);
  }, SLOW);

  test.concurrent("스태시를 꺼내다 난 충돌과 미리 스테이징한 것이 있어도 고른 것만 커밋한다", async () => {
    const s = await desk({ "충돌": "1\n", "스테이징": "1\n", "고름": "1\n", "지움": "1\n" }); s.r.put("충돌", "내 것\n"); await s.r.g("stash"); s.r.put("충돌", "둘째\n"); await s.commit(await s.picks("충돌")); expect(await s.r.fail("stash", "pop")).toBe("GIT_CONFLICT");
    s.r.put("스테이징", "2\n"); s.r.put("새것", "새\n"); await s.r.g("add", "스테이징", "새것"); await s.r.g("rm", "-q", "지움"); s.r.put("고름", "2\n");
    expect(await s.commit(await s.picks("고름"))).toMatchObject(DONE); expect((await s.r.g("show", "--format=", "--name-status", "HEAD")).trim()).toBe("M\t고름"); expect(await s.left()).toEqual(["A  새것", "D  지움", "M  스테이징", "UU 충돌"].sort());
    expect(await s.commit([], { amend: true, message: "글만 고침" })).toMatchObject(DONE); expect((await s.r.g("show", "--format=%s", "--name-status", "HEAD")).trim()).toBe("글만 고침\n\nM\t고름"); expect(await s.left()).toEqual(["A  새것", "D  지움", "M  스테이징", "UU 충돌"].sort());
  }, SLOW);

  test.concurrent("첫 커밋에서도 고른 것만", async () => {
    const r = await fresh(), to = service(); r.put("a", "1\n"); r.put("b", "2\n"); r.put("c", "3\n"); await r.g("add", "b"); await r.g("add", "-N", "c");
    const { files } = (await serveGit(to, "GET", "/api/v1/git/status", { path: r.dir }, null, null) as { body: GitStatus }).body, one = files.filter(({ file }) => file === "a").map(({ file, stamp }) => ({ file, stamp }));
    expect(await act(to, r.dir, { do: "commit", message: "첫 커밋", amend: false, head: null, files: one, push: false })).toMatchObject(DONE); expect((await r.g("ls-tree", "-r", "--name-only", "HEAD")).trim()).toBe("a"); expect((await r.g("status", "--porcelain")).trim().split("\n").map((line) => line.trim()).sort()).toEqual(["A  b", "A c"].sort());
  }, SLOW);
});
