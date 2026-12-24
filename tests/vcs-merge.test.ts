import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hasMarks, type GitConflict, type GitRun, type GitSide, type GitStatus, type RelayError } from "@relay/core";
import { serveGit, type GitService } from "../src/vcs/api";
import { encodeText, readText } from "../src/vcs/content";
import { git, gitText } from "../src/vcs/git";
import { act, cleanUp, folder, fresh, service, SLOW } from "./vcs-helpers";

/* 합치기·리베이스·커밋 가져오기와 되돌리기, 그러다 난 충돌. 모두 화면이 부르는 API로 시킨다. */
afterAll(cleanUp);
type Made = Awaited<ReturnType<typeof fresh>>;
const get = async <T>(to: GitService, at: string, name: string, query: Record<string, string> = {}) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: at, ...query }, null, null) as { body: T }).body;
const code = async (run: Promise<unknown>) => { try { await run; return "됨"; } catch (error) { const { code, httpStatus } = error as RelayError; return `${httpStatus} ${code}`; } };
const subjects = async (r: Made, ...from: string[]) => (await r.g("log", "--format=%s", ...from)).trim().split("\n");
const words = (side: GitSide) => (side.kind === "text" ? side.text : side.kind);
/** 저장소 하나에서 화면이 하는 일 */
const screen = (r: Made, to = service()) => {
  const conflict = (file: string) => get<GitConflict>(to, r.dir, "conflict", { file });
  return {
    to, conflict, run: (action: unknown) => act(to, r.dir, action), status: () => get<GitStatus>(to, r.dir, "status"),
    /** 충돌을 읽고 그 모습 그대로 푼다 */
    solve: async (file: string, how: string, text?: string) => act(to, r.dir, { do: "resolve", file, stamp: (await conflict(file)).stamp, how, ...(text === undefined ? {} : { text }) }),
  };
};
const torn = ({ files }: GitStatus) => files.filter((file) => file.change === "conflict").map((file) => file.file);
/** 나(main)와 남(기능)이 a의 같은 줄을 다르게 고치고, b는 남만, c는 나만 고친 저장소 */
async function clash(crlf = false) {
  const r = await fresh(crlf); await r.commit("처음", { a: "1\n2\n3\n", b: "1\n", c: "1\n" });
  await r.g("switch", "-qc", "기능"); const theirs = await r.commit("기능의 일", { a: "1\n남\n3\n", b: "남\n" });
  await r.g("switch", "-q", "main"); const mine = await r.commit("나의 일", { a: "1\n나\n3\n", c: "나\n" });
  return { r, mine, theirs, s: screen(r) };
}

describe("합치기", () => {
  test.concurrent("멈춘 자리와 두 쪽을 알리고, 푼 글로 합치는 커밋을 만든다", async () => {
    const { r, s, theirs } = await clash();
    expect(await s.run({ do: "merge", branch: "기능" })).toMatchObject({ state: "failed", about: "기능", error: { code: "GIT_CONFLICT" } });
    const status = await s.status(); expect(status).toMatchObject({ repo: { state: "merge", branch: "main" }, doing: { mine: "main", theirs: "기능" } }); expect(torn(status)).toEqual(["a"]);
    const seen = await s.conflict("a"); expect([seen.base, seen.mine, seen.theirs].map(words)).toEqual(["1\n2\n3\n", "1\n나\n3\n", "1\n남\n3\n"]); expect(seen).toMatchObject({ edited: null, names: { mine: "main", theirs: "기능" } });
    // 아직 풀지 않았으면 계속하지 않는다. 자동으로 합친 파일은 충돌이 아니다.
    expect((await s.run({ do: "continue", state: "merge" })).error).toMatchObject({ code: "GIT_CONFLICT", files: ["a"] }); expect(await code(s.conflict("b"))).toBe("409 GIT_CHANGED");
    expect(await s.solve("a", "text", "1\n나와 남\n3\n")).toMatchObject({ state: "done", about: "a" }); expect(r.read("a")).toBe("1\n나와 남\n3\n"); expect(torn(await s.status())).toEqual([]);
    const done = await s.run({ do: "continue", state: "merge" }); expect(done).toMatchObject({ state: "done", about: "기능", commit: (await r.g("rev-parse", "HEAD")).trim() });
    expect(await s.status()).toMatchObject({ repo: { state: null }, doing: null, files: [] }); expect(await subjects(r, "-1")).toEqual(["Merge branch '기능'"]); expect((await r.g("rev-parse", "HEAD^2")).trim()).toBe(theirs); expect(r.read("b")).toBe("남\n");
    expect(await s.run({ do: "merge", branch: "기능" })).toMatchObject({ state: "done", count: 0 });
  }, SLOW);
  test.concurrent("그만두면 시작하기 전으로 돌아간다. 자동으로 합친 파일을 더 고쳤어도 되고, 상관없는 변경은 남는다", async () => {
    const { r, s, mine } = await clash(); r.put("d", "커밋 전\n"); await r.g("add", "d"); await r.g("commit", "-qm", "d"); const before = (await r.g("rev-parse", "HEAD")).trim(); r.put("d", "고치는 중\n"); expect(before).not.toBe(mine);
    await s.run({ do: "merge", branch: "기능" }); r.put("b", "합친 뒤에 또 고침\n"); r.put("a", "풀던 것\n");
    expect(await s.run({ do: "abort", state: "merge" })).toMatchObject({ state: "done" }); expect((await r.g("rev-parse", "HEAD")).trim()).toBe(before); expect([r.read("a"), r.read("b"), r.read("d")]).toEqual(["1\n나\n3\n", "1\n", "고치는 중\n"]);
    expect((await s.run({ do: "abort", state: "merge" })).error).toMatchObject({ code: "GIT_CHANGED" });
  }, SLOW);
  test.concurrent("푼 뒤에 고친 것까지 커밋한다. 시작하기 전부터 있던 변경은 넣지 않는다", async () => {
    const { r, s } = await clash(); await r.commit("d", { d: "1\n" }); r.put("d", "고치는 중\n");
    await s.run({ do: "merge", branch: "기능" }); await s.solve("a", "mine"); r.put("a", "푼 뒤에 또 고침\n"); r.put("b", "합친 뒤에 또 고침\n"); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done");
    expect([await r.g("show", "HEAD:a"), await r.g("show", "HEAD:b"), await r.g("show", "HEAD:d")]).toEqual(["푼 뒤에 또 고침\n", "합친 뒤에 또 고침\n", "1\n"]); expect((await s.status()).files.map((file) => file.file)).toEqual(["d"]);
  }, SLOW);
  test.concurrent("덮일 파일이 있으면 시작하지 않는다. 이름이 태그와 겹쳐도 브랜치를 합치고, 원격 브랜치도 합친다", async () => {
    const { r, s, theirs } = await clash(); r.put("a", "고치는 중\n"); expect((await s.run({ do: "merge", branch: "기능" })).error).toMatchObject({ code: "GIT_DIRTY", files: ["a"] }); await r.g("add", "a"); expect((await s.run({ do: "merge", branch: "기능" })).error).toMatchObject({ code: "GIT_DIRTY", files: ["a"] });
    await r.g("reset", "-q", "--hard"); await r.g("switch", "-qc", "옆"); await r.commit("옆의 일", { e: "1\n" }); await r.g("tag", "옆", "main~1"); await r.g("switch", "-q", "main"); expect(await s.run({ do: "merge", branch: "옆" })).toMatchObject({ state: "done", count: 1 }); expect(r.read("e")).toBe("1\n");
    await r.g("update-ref", "refs/remotes/origin/기능", theirs); await s.run({ do: "merge", branch: "origin/기능", remote: true }); expect((await s.status()).doing).toEqual({ mine: "main", theirs: "origin/기능" });
    expect((await s.run({ do: "rebase", branch: "기능" })).state).toBe("failed"); await s.run({ do: "abort", state: "merge" }); expect((await s.run({ do: "merge", branch: "없는것" })).error).toMatchObject({ code: "GIT_FAILED", detail: "없는것 브랜치가 없습니다." });
  }, SLOW);
  test.concurrent("훅이 막으면 합치던 자리에 멈추고, 고친 뒤 계속할 수 있다", async () => {
    const r = await fresh(), s = screen(r), hook = path.join(r.dir, ".git/hooks/commit-msg"); await r.commit("처음", { a: "1\n" }); await r.g("switch", "-qc", "기능"); await r.commit("기능", { b: "1\n" }); await r.g("switch", "-q", "main"); await r.commit("나", { c: "1\n" });
    mkdirSync(path.dirname(hook), { recursive: true }); writeFileSync(hook, "#!/bin/sh\necho 막음 >&2\nexit 1\n"); chmodSync(hook, 0o755);
    const run = await s.run({ do: "merge", branch: "기능" }); expect(run.error).toMatchObject({ code: "GIT_HOOK" }); expect(run.output).toContain("막음"); expect((await s.status()).repo.state).toBe("merge"); expect((await s.run({ do: "continue", state: "merge" })).error).toMatchObject({ code: "GIT_HOOK" });
    rmSync(hook); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done"); expect(await subjects(r, "-1")).toEqual(["Merge branch '기능'"]);
  }, SLOW);
});

describe("리베이스", () => {
  /** 기능의 커밋 셋 가운데 둘째와 셋째가 main과 부딪친다 */
  const stack = async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n", b: "1\n", other: "1\n" }); await r.g("switch", "-qc", "기능"); await r.commit("기능 하나", { b: "2\n" }); await r.commit("기능 둘", { a: "둘\n" }); const tip = await r.commit("기능 셋", { a: "셋\n" });
    await r.g("switch", "-q", "main"); await r.commit("본류", { a: "본류\n" }); await r.g("switch", "-q", "기능"); return { r, tip, s: screen(r) };
  };
  test.concurrent("번호가 뒤바뀌어도 내 변경은 내 커밋이다. 멈출 때마다 알리고, 멈춘 동안 고친 것은 그 커밋에 넣는다", async () => {
    const { r, s } = await stack(); expect((await s.run({ do: "rebase", branch: "main" })).error).toMatchObject({ code: "GIT_CONFLICT" });
    expect(await s.status()).toMatchObject({ repo: { state: "rebase", branch: "기능" }, doing: { mine: "기능 둘", theirs: "main", step: 2, steps: 3 } });
    const seen = await s.conflict("a"); expect([seen.base, seen.mine, seen.theirs].map(words)).toEqual(["1\n", "둘\n", "본류\n"]); expect(seen.names).toEqual({ mine: "기능 둘", theirs: "main" });
    await s.solve("a", "mine"); expect(r.read("a")).toBe("둘\n"); r.put("other", "멈춘 동안 고침\n");
    // 셋째는 둘째 위의 변경이라 그대로 얹힌다.
    expect(await s.run({ do: "continue", state: "rebase" })).toMatchObject({ state: "done", about: "기능", commit: (await r.g("rev-parse", "기능")).trim() }); expect(await subjects(r)).toEqual(["기능 셋", "기능 둘", "기능 하나", "본류", "처음"]);
    expect((await r.g("show", "--name-only", "--format=", "HEAD~1")).trim().split("\n")).toEqual(["a", "other"]); expect(await s.run({ do: "rebase", branch: "main" })).toMatchObject({ state: "done", count: 0 });
  }, SLOW);
  test.concurrent("받은 것으로 풀면 다음 커밋에서 다시 멈추고, 건너뛰면 그 커밋이 빠진다", async () => {
    const { r, s } = await stack(); await s.run({ do: "rebase", branch: "main" }); await s.solve("a", "theirs"); expect(r.read("a")).toBe("본류\n");
    const next = await s.run({ do: "continue", state: "rebase" }); expect(next).toMatchObject({ state: "done", note: "다음 커밋에서도 충돌했습니다. 이어서 풀어 주세요." }); expect(next.commit).toBeUndefined(); expect((await s.status()).doing).toMatchObject({ mine: "기능 셋", step: 3 });
    expect((await s.run({ do: "skip", state: "rebase" })).state).toBe("done"); expect(await subjects(r)).toEqual(["기능 하나", "본류", "처음"]); expect((await s.status()).repo).toMatchObject({ state: null, branch: "기능" });
  }, SLOW);
  test.concurrent("그만두면 처음으로 돌아가고, 그때 지워진 상관없는 변경은 되살릴 수 있다", async () => {
    const { r, s, tip } = await stack(); await s.run({ do: "rebase", branch: "main" }); r.put("other", "딴 일\n"); r.put("a", "풀던 것\n");
    const run = await s.run({ do: "abort", state: "rebase" }); expect(run).toMatchObject({ state: "done", discard: run.id }); expect((await r.g("rev-parse", "기능")).trim()).toBe(tip); expect([r.read("a"), r.read("other")]).toEqual(["셋\n", "1\n"]);
    expect(await s.run({ do: "restore", discard: run.id })).toMatchObject({ state: "done" }); expect([r.read("a"), r.read("other")]).toEqual(["셋\n", "딴 일\n"]);
  }, SLOW);
  test.concurrent("이미 보낸 커밋이 있으면 한 번 더 물을 수 있게 거절한다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n" }); await r.g("switch", "-qc", "기능"); const sent = await r.commit("기능", { b: "1\n" }); await r.g("switch", "-q", "main"); await r.commit("본류", { c: "1\n" }); await r.g("switch", "-q", "기능"); await r.g("update-ref", "refs/remotes/origin/기능", sent);
    expect((await s.run({ do: "rebase", branch: "main" })).error).toMatchObject({ code: "GIT_PUSHED" }); expect((await r.g("rev-parse", "HEAD")).trim()).toBe(sent);
    expect(await s.run({ do: "rebase", branch: "main", force: true })).toMatchObject({ state: "done", count: 1 }); expect(await subjects(r)).toEqual(["기능", "본류", "처음"]);
    // 내 커밋이 없으면 새로 만들 것도 없으므로 묻지 않고 앞으로만 옮긴다.
    await r.g("switch", "-qc", "뒤처짐", "main~1"); expect(await s.run({ do: "rebase", branch: "main" })).toMatchObject({ state: "done", count: 0, commit: (await r.g("rev-parse", "main")).trim() });
  }, SLOW);
});

describe("커밋 가져오기와 되돌리기", () => {
  test.concurrent("가져오다 멈춘 자리를 알리고, 남은 변경이 없게 풀면 커밋을 만들지 않는다", async () => {
    const { r, s, theirs, mine } = await clash(); expect((await s.run({ do: "cherry-pick", commits: [theirs] }))).toMatchObject({ about: "기능의 일", error: { code: "GIT_CONFLICT" } });
    expect(await s.status()).toMatchObject({ repo: { state: "cherry-pick" }, doing: { mine: "main", theirs: "기능의 일" } }); const seen = await s.conflict("a"); expect([seen.mine, seen.theirs].map(words)).toEqual(["1\n나\n3\n", "1\n남\n3\n"]);
    await s.solve("a", "theirs"); expect(await s.run({ do: "continue", state: "cherry-pick" })).toMatchObject({ state: "done", about: "기능의 일" }); expect(await subjects(r)).toEqual(["기능의 일", "나의 일", "처음"]);
    await r.g("reset", "-q", "--hard", mine); await s.run({ do: "cherry-pick", commits: [theirs] }); await s.solve("a", "mine"); await r.g("restore", "--source=HEAD", "--staged", "--worktree", "b");
    expect(await s.run({ do: "continue", state: "cherry-pick" })).toMatchObject({ state: "done", commit: mine, note: "남은 변경이 없는 커밋은 만들지 않았습니다." }); expect((await s.status()).repo.state).toBeNull();
  }, SLOW);
  test.concurrent("이미 들어 있는 커밋은 건너뛰고, 하나도 남지 않으면 그렇게 알린다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n", b: "1\n" }); await r.g("switch", "-qc", "기능"); const one = await r.commit("하나", { a: "2\n" }), two = await r.commit("둘", { b: "2\n" }); await r.g("switch", "-q", "main"); await r.commit("먼저", { a: "2\n" });
    expect((await s.run({ do: "cherry-pick", commits: [one] })).error).toMatchObject({ code: "GIT_NOTHING" }); expect((await s.status()).repo.state).toBeNull();
    expect(await s.run({ do: "cherry-pick", commits: [one, two] })).toMatchObject({ state: "done", count: 1, about: "하나 외 1개", note: "이미 들어 있는 커밋 1개는 건너뛰었습니다." }); expect(await subjects(r, "-1")).toEqual(["둘"]);
  }, SLOW);
  test.concurrent("되돌리는 커밋을 만들고, 부딪치면 푼 뒤에 만든다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n", b: "1\n" }); const one = await r.commit("하나", { a: "2\n" }), two = await r.commit("둘", { b: "2\n" }); expect(await s.run({ do: "revert", commits: [two] })).toMatchObject({ state: "done", count: 1, about: "둘" }); expect(await subjects(r, "-1")).toEqual(['Revert "둘"']);
    await r.commit("또", { a: "3\n" }); await s.run({ do: "revert", commits: [one] }); expect(await s.status()).toMatchObject({ repo: { state: "revert" }, doing: { mine: "main", theirs: "하나" } });
    // 받은 쪽은 그 커밋이 있기 전의 내용이다.
    const seen = await s.conflict("a"); expect([seen.base, seen.mine, seen.theirs].map(words)).toEqual(["2\n", "3\n", "1\n"]); await s.solve("a", "text", "4\n"); await s.run({ do: "continue", state: "revert" }); expect(await subjects(r, "-1")).toEqual(['Revert "하나"']); expect(r.read("a")).toBe("4\n");
  }, SLOW);
  test.concurrent("터미널에서 시작한 것도 이어받는다: 차례만 남은 여러 커밋, 패치 적용", async () => {
    const { r, s, theirs } = await clash(); await r.g("switch", "-q", "기능"); const more = await r.commit("기능 둘", { d: "1\n" }); await r.g("switch", "-q", "main"); await r.fail("cherry-pick", theirs, more); await r.g("checkout", "--theirs", "a"); await r.g("add", "a"); await r.g("commit", "-qm", "직접");
    expect(await s.status()).toMatchObject({ repo: { state: "cherry-pick" }, doing: { theirs: "기능의 일" } }); expect((await s.run({ do: "continue", state: "cherry-pick" })).state).toBe("done"); expect(await subjects(r, "-2")).toEqual(["기능 둘", "직접"]);
    const patches = folder(); await r.g("reset", "-q", "--hard", "HEAD~2"); await r.g("format-patch", "-q", "-1", theirs, "-o", patches); await r.fail("am", "-3", path.join(patches, readdirSync(patches)[0]!));
    expect(await s.status()).toMatchObject({ repo: { state: "cherry-pick" }, doing: { mine: "main", theirs: "기능의 일" } }); expect(words((await s.conflict("a")).mine)).toBe("1\n나\n3\n"); expect((await s.run({ do: "abort", state: "cherry-pick" })).state).toBe("done"); expect(await s.status()).toMatchObject({ repo: { state: null }, files: [] });
  }, SLOW);
});

describe("파일 풀기", () => {
  test.concurrent("한쪽이 지운 파일은 남기거나 지운다. 다시 풀 수도 있다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n", b: "1\n" }); await r.g("switch", "-qc", "기능"); await r.g("rm", "-q", "a"); r.put("b", "2\n"); await r.commit("남", {}); await r.g("switch", "-q", "main"); await r.g("rm", "-q", "b"); r.put("a", "2\n"); await r.commit("나", {});
    await s.run({ do: "merge", branch: "기능" }); const [a, b] = [await s.conflict("a"), await s.conflict("b")]; expect([a.base, a.mine, a.theirs].map(words)).toEqual(["1\n", "2\n", "none"]); expect([b.mine, b.theirs].map(words)).toEqual(["none", "2\n"]); expect([a.edited, b.edited]).toEqual([null, null]);
    expect((await s.solve("a", "text", "3\n")).error).toMatchObject({ code: "INVALID_ARGUMENT" }); expect(torn(await s.status())).toEqual(["a", "b"]);
    await s.solve("a", "theirs"); expect(existsSync(r.at("a"))).toBe(false); expect(await s.run({ do: "unresolve", file: "a" })).toMatchObject({ state: "done", about: "a" }); expect(r.read("a")).toBe("2\n"); expect(torn(await s.status())).toEqual(["a", "b"]);
    await s.solve("a", "mine"); await s.solve("b", "delete"); await s.run({ do: "continue", state: "merge" }); expect([existsSync(r.at("a")), existsSync(r.at("b"))]).toEqual([true, false]); expect((await r.g("ls-files")).trim()).toBe("a");
  }, SLOW);
  test.concurrent("다시 풀면 충돌한 모습으로 돌아가고, 그 뒤에 고친 것이 있으면 건드리지 않는다", async () => {
    const { r, s } = await clash(); await s.run({ do: "merge", branch: "기능" }); await s.solve("a", "theirs"); r.put("a", "푼 뒤에 또 고침\n"); expect((await s.run({ do: "unresolve", file: "a" })).error).toMatchObject({ code: "GIT_CHANGED", files: ["a"] }); expect(r.read("a")).toBe("푼 뒤에 또 고침\n");
    r.put("a", "1\n남\n3\n"); expect((await s.run({ do: "unresolve", file: "a" })).state).toBe("done"); expect(r.read("a")).toContain("<<<<<<<"); expect(await s.conflict("a")).toMatchObject({ edited: null, mine: { text: "1\n나\n3\n" } }); expect((await s.run({ do: "unresolve", file: "b" })).error).toMatchObject({ code: "GIT_CHANGED" });
  }, SLOW);
  test.concurrent("다시 올렸거나 커밋한 뒤에는 되돌리지 않는다. git은 그 뒤에도 푼 기록을 갖고 있다", async () => {
    const { r, s } = await clash(); await s.run({ do: "merge", branch: "기능" }); await s.solve("a", "text", "1\n함께\n3\n"); r.put("a", "1\n다시 올린 것\n3\n"); await r.g("add", "a"); const again = async () => (await s.run({ do: "unresolve", file: "a" })).error;
    expect(await again()).toMatchObject({ code: "GIT_CHANGED", files: ["a"] }); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done"); expect(await r.g("ls-files", "--resolve-undo")).toContain("a"); expect(await again()).toMatchObject({ code: "GIT_CHANGED", files: ["a"] });
    expect(await s.status()).toMatchObject({ files: [], doing: null }); expect(r.read("a")).toBe("1\n다시 올린 것\n3\n");
  }, SLOW);
  test.concurrent("편집기에서 고친 것을 알아보고, 충돌 표시가 남았거나 그 사이 바뀌었으면 받지 않는다", async () => {
    const { r, s } = await clash(); await s.run({ do: "merge", branch: "기능" }); const { stamp } = await s.conflict("a"); r.put("a", "1\n고침\n<<<<<<< HEAD\n3\n");
    expect((await s.run({ do: "resolve", file: "a", stamp, how: "mine" })).error).toMatchObject({ code: "GIT_CHANGED", files: ["a"] }); expect((await s.conflict("a")).edited).toMatchObject({ kind: "text", text: "1\n고침\n<<<<<<< HEAD\n3\n" });
    expect((await s.solve("a", "work")).error).toMatchObject({ code: "INVALID_ARGUMENT" }); expect((await s.solve("a", "text", "1\n<<<<<<< HEAD\n")).error).toMatchObject({ code: "INVALID_ARGUMENT" }); r.put("a", "1\n고침\n3\n"); expect((await s.solve("a", "work")).state).toBe("done"); expect(await r.g("show", ":a")).toBe("1\n고침\n3\n");
  }, SLOW);
  test.concurrent("그림·이진·UTF-16은 고른 쪽으로 풀고, UTF-16은 글로도 푼다", async () => {
    const r = await fresh(), s = screen(r), wide = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]), png = (n: number) => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, n]), put = (file: string, bytes: Uint8Array) => writeFileSync(r.at(file), bytes), all = async (n: number, text: string, message: string) => { put("p.png", png(n)); put("x.bin", Buffer.from([0, n])); put("w", wide(text)); await r.commit(message, {}); };
    await all(1, "1\r\n2\r\n", "처음"); await r.g("switch", "-qc", "기능"); await all(2, "1\r\n남\r\n", "남"); await r.g("switch", "-q", "main"); await all(3, "나\r\n2\r\n", "나"); await s.run({ do: "merge", branch: "기능" });
    const p = await s.conflict("p.png"); expect([p.mine.kind, p.theirs.kind, p.edited]).toEqual(["image", "image", null]); expect((await s.conflict("x.bin")).mine).toEqual({ kind: "binary", size: 2 }); expect((await s.conflict("w")).theirs).toMatchObject({ kind: "text", text: "1\n남\n", encoding: "utf-16le", eol: "crlf" });
    await s.solve("p.png", "theirs"); await s.solve("x.bin", "mine"); expect([readFileSync(r.at("p.png")), readFileSync(r.at("x.bin"))]).toEqual([png(2), Buffer.from([0, 3])]); await s.solve("w", "text", "나\n남\n"); expect(readFileSync(r.at("w"))).toEqual(wide("나\r\n남\r\n"));
    // 다른 프로그램으로 새로 만든 그림도 알아본다.
    await s.run({ do: "unresolve", file: "p.png" }); put("p.png", png(9)); expect((await s.conflict("p.png")).edited).toMatchObject({ kind: "image" }); await s.solve("p.png", "work"); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done"); expect((await git(r.dir, ["show", "HEAD:p.png"])).out).toEqual(png(9));
  }, SLOW);
  test.concurrent("CP949로 적힌 파일을 글로 풀고, 적을 수 없는 글자가 있으면 알린다", async () => {
    const r = await fresh(), s = screen(r), old = (text: string) => { const made = encodeText(text, "euc-kr"); if ("lost" in made) throw new Error(made.lost); return made.bytes; }, put = async (text: string, message: string) => { writeFileSync(r.at("옛 글.txt"), old(text)); return r.commit(message, {}); };
    await put("첫째\r\n둘째\r\n셋째\r\n", "처음"); await r.g("switch", "-qc", "기능"); await put("첫째\r\n남의 둘째\r\n셋째\r\n", "남"); await r.g("switch", "-q", "main"); await put("첫째\r\n나의 둘째 똠방각하\r\n셋째\r\n", "나"); await s.run({ do: "merge", branch: "기능" });
    expect(await s.conflict("옛 글.txt")).toMatchObject({ mine: { text: "첫째\n나의 둘째 똠방각하\n셋째\n", encoding: "euc-kr", eol: "crlf" }, edited: null }); const lost = await s.solve("옛 글.txt", "text", "첫째\n😀\n"); expect(lost.error).toMatchObject({ code: "INVALID_ARGUMENT" }); expect(lost.error!.message).toContain("😀");
    await s.solve("옛 글.txt", "text", "첫째\n우리의 둘째 펲\n셋째\n"); expect(readFileSync(r.at("옛 글.txt"))).toEqual(Buffer.from(old("첫째\r\n우리의 둘째 펲\r\n셋째\r\n"))); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done");
  }, SLOW);
  test.concurrent("작업 파일은 저장소가 정한 줄바꿈으로 쓰고, 한쪽만 바꾼 줄바꿈과 실행 권한을 따른다", async () => {
    const { r, s } = await clash(true); await s.run({ do: "merge", branch: "기능" }); await s.solve("a", "text", "1\n함께\n3\n"); expect(r.read("a")).toBe("1\r\n함께\r\n3\r\n"); expect(await r.g("show", ":a")).toBe("1\n함께\n3\n"); expect((await s.status()).files.map((file) => file.file)).toEqual(["a", "b"]);
    const o = await fresh(), t = screen(o); await o.commit("처음", { a: "1\n2\n" }); await o.g("switch", "-qc", "기능"); o.put("a", "남\r\n2\r\n"); await o.g("add", "a"); await o.g("update-index", "--chmod=+x", "a"); await o.g("commit", "-qm", "남"); await o.g("switch", "-q", "main"); await o.commit("나", { a: "나\n2\n" });
    await t.run({ do: "merge", branch: "기능" }); await t.solve("a", "text", "함께\n2\n"); expect(o.read("a")).toBe("함께\r\n2\r\n"); expect(await o.g("ls-files", "-s", "a")).toStartWith("100755 ");
  }, SLOW);
  test.concurrent("둘이 다르게 옮긴 파일은 이름마다 풀고, 하위 모듈은 가리킬 커밋을 고른다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n2\n3\n4\n5\n" }); await r.g("switch", "-qc", "기능"); await r.g("mv", "a", "c"); await r.g("commit", "-qm", "c로"); await r.g("switch", "-q", "main"); await r.g("mv", "a", "b"); await r.g("commit", "-qm", "b로"); await s.run({ do: "merge", branch: "기능" });
    expect(torn(await s.status())).toEqual(["a", "b", "c"]); expect(await s.conflict("a")).toMatchObject({ mine: { kind: "none" }, theirs: { kind: "none" } }); await s.solve("a", "delete"); await s.solve("b", "mine"); await s.solve("c", "mine"); expect([existsSync(r.at("a")), existsSync(r.at("b")), existsSync(r.at("c"))]).toEqual([false, true, false]); expect((await s.run({ do: "continue", state: "merge" })).state).toBe("done");
    const o = await fresh(), t = screen(o), sub = folder(), h = (...args: string[]) => gitText(sub, args), at = async (n: string) => { writeFileSync(path.join(sub, "x"), n); await h("add", "x"); await h("-c", "user.name=a", "-c", "user.email=a@localhost", "commit", "-qm", n); return (await h("rev-parse", "HEAD")).trim(); }, point = async (id: string, message: string) => { await o.g("update-index", "--add", "--cacheinfo", `160000,${id},sub`); await o.g("commit", "-qm", message); };
    await h("init", "-q"); const [one, two, three] = [await at("1"), await at("2"), await at("3")]; await point(one, "처음"); await o.g("switch", "-qc", "기능"); await point(two, "남"); await o.g("switch", "-q", "main"); await point(three, "나"); await t.run({ do: "merge", branch: "기능" });
    expect(await t.conflict("sub")).toMatchObject({ mine: { kind: "submodule", commit: three }, theirs: { kind: "submodule", commit: two } }); expect((await t.solve("sub", "theirs")).state).toBe("done"); expect(await o.g("ls-files", "-s")).toContain(`160000 ${two} 0\tsub`);
  }, SLOW);
  test.concurrent("스태시를 꺼내다 난 충돌은 하던 일이 없고, 풀면 그대로 변경으로 남는다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n" }); r.put("a", "치워 둔 것\n"); const stash = (await s.run({ do: "stash", message: "", untracked: false })).commit; await r.commit("나", { a: "나\n" }); expect((await s.run({ do: "stash-apply", stash })).error).toMatchObject({ code: "GIT_CONFLICT" });
    expect(await s.status()).toMatchObject({ repo: { state: null }, doing: null, stashes: 1 }); expect(await s.conflict("a")).toMatchObject({ mine: { text: "나\n" }, theirs: { text: "치워 둔 것\n" }, edited: null, names: { mine: "main", theirs: "" } }); await s.solve("a", "theirs"); expect((await s.status()).files).toMatchObject([{ file: "a", change: "modified" }]);
  }, SLOW);
  test.concurrent("풀지 않은 파일은 커밋하지 않고, 다른 파일을 커밋해도 충돌은 그대로 남는다", async () => {
    const r = await fresh(), s = screen(r); await r.commit("처음", { a: "1\n", b: "1\n" }); r.put("a", "치워 둔 것\n"); const stash = (await s.run({ do: "stash", message: "", untracked: false })).commit; const head = await r.commit("나", { a: "나\n" }); await s.run({ do: "stash-apply", stash }); r.put("b", "2\n");
    const { files } = await s.status(), commit = (...names: string[]) => s.run({ do: "commit", head, message: "b만", amend: false, push: false, files: files.filter((one) => names.includes(one.file)).map(({ file, stamp }) => ({ file, stamp })) }); expect(torn({ files } as GitStatus)).toEqual(["a"]);
    expect((await commit("a", "b")).error).toMatchObject({ code: "GIT_CONFLICT", files: ["a"] }); expect((await r.g("rev-parse", "HEAD")).trim()).toBe(head); expect((await commit("b")).state).toBe("done"); expect(torn(await s.status())).toEqual(["a"]); expect(await s.conflict("a")).toMatchObject({ mine: { text: "나\n" }, theirs: { text: "치워 둔 것\n" } });
  }, SLOW);
});

describe("형식", () => {
  test("CP949로 적은 글을 도로 읽으면 같다. 두 바이트로 적히는 글자를 모두 본다", () => {
    const all: string[] = [], seen = new TextDecoder("euc-kr"); for (let lead = 0x81; lead <= 0xfe; lead++) for (let trail = 0x41; trail <= 0xfe; trail++) { const letter = seen.decode(Uint8Array.of(lead, trail)); if (letter.length === 1 && letter !== "\ufffd") all.push(letter); }
    const text = `${all.join("")}\nabc`, made = encodeText(text, "euc-kr"); expect(all.length).toBeGreaterThan(17_000); expect("bytes" in made && readText(made.bytes)).toEqual({ text, encoding: "euc-kr" }); expect(encodeText("가😀", "euc-kr")).toEqual({ lost: "😀" });
    for (const encoding of ["utf-8-bom", "utf-16le", "utf-16be"] as const) { const back = encodeText("가\r\n나", encoding); expect("bytes" in back && readText(back.bytes)).toEqual({ text: "가\r\n나", encoding }); }
  });
  test("충돌 표시는 줄 전체로 알아보고, 원래 글에 있던 줄은 세지 않는다", () => {
    const side = (text: string): GitSide => ({ kind: "text", text, eol: "lf", encoding: "utf-8" }); expect(["<<<<<<< HEAD\n", "a\n>>>>>>>\n", "<<<<<<<<<<< 이름"].map((text) => hasMarks(text, []))).toEqual([true, true, true]);
    expect(["a <<<<<<< HEAD", "=======", ">>>>>> 여섯", "<<<<<<<HEAD"].map((text) => hasMarks(text, []))).toEqual([false, false, false, false]); expect(hasMarks("<<<<<<< 보기\n", [side("앞\n<<<<<<< 보기\n")])).toBe(false);
  });
  test("형식이 틀린 부탁은 받지 않는다", async () => {
    const r = await fresh(), to = service(), id = await r.commit("처음", { a: "1\n" }), ask = (action: unknown) => code(serveGit(to, "POST", "/api/v1/git/runs", {}, { path: r.dir, id: crypto.randomUUID(), action }, null));
    for (const action of [{ do: "merge", branch: "-x" }, { do: "merge", branch: "a", force: true }, { do: "rebase", branch: "a", force: 1 }, { do: "cherry-pick", commits: [] }, { do: "revert", commits: ["HEAD"] }, { do: "resolve", file: "../a", stamp: "", how: "mine" }, { do: "resolve", file: "a", stamp: "", how: "text" }, { do: "resolve", file: "a", stamp: "", how: "mine", text: "" }, { do: "resolve", file: "a", stamp: "", how: "both" }, { do: "continue" }, { do: "abort", state: "bisect" }]) expect(await ask(action)).toBe("400 INVALID_ARGUMENT");
    expect(await ask({ do: "bisect" })).toBe("404 NOT_FOUND"); expect(await code(get(to, r.dir, "conflict", { file: "a", id }))).toBe("400 INVALID_ARGUMENT"); const run: GitRun = await act(to, r.dir, { do: "skip", state: "merge" }); expect(run.error).toMatchObject({ code: "GIT_CHANGED" });
  }, SLOW);
});
