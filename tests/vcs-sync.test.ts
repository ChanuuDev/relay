import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { badBranchName, type GitBranches, type GitRun, type GitStash, type GitStatus, type RelayError } from "@relay/core";
import { serveGit, type GitService } from "../src/vcs/api";
import { git, gitText } from "../src/vcs/git";
import { repoOf, stateOf } from "../src/vcs/repo";
import { typed } from "../src/vcs/runs";
import { dropStash } from "../src/vcs/sync";
import { act, cleanUp, folder, fresh, service, SLOW } from "./vcs-helpers";

/* 브랜치·원격·스태시. 모두 화면이 부르는 API로 시키고, 원격은 임시 폴더의 빈 저장소다. */
afterAll(cleanUp);
// 에이전트의 셸이 넣어 둔 값이다. 그대로 두면 화면에서 부른 일도 창을 띄우지 않는다.
delete process.env.GCM_INTERACTIVE;
type Made = Awaited<ReturnType<typeof fresh>>;
const slash = (at: string) => at.replaceAll("\\", "/");
const read = async <T>(to: GitService, at: string, name: string) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: at }, null, null) as { body: T }).body;
const code = async (run: Promise<unknown>) => { try { await run; return "됨"; } catch (error) { const { code, httpStatus } = error as RelayError; return `${httpStatus} ${code}`; } };
const script = (at: string, body: string) => { mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, `#!/bin/sh\n${body}\n`); chmodSync(at, 0o755); return at; };
const subjects = async (r: { g: Made["g"] }, ...from: string[]) => (await r.g("log", "--format=%s", ...from)).trim().split("\n");
/** 원격(작업 폴더가 없는 저장소)에서 부르는 git. Relay가 읽을 때 부르는 git은 그런 저장소를 열지 않는다. */
const far = (at: string, ...args: string[]) => gitText(at, args, { long: true });
/** 빈 원격 하나 */
const bare = async () => { const at = folder(); await gitText(at, ["init", "-q", "--bare", "-b", "main"]); return at; };
/** 첫 커밋을 보낸 저장소 a와, 같은 원격에 커밋을 보내는 남 */
async function pair() {
  const remote = await bare(), a = await fresh(); await a.commit("처음", { a: "1\n" }); await a.g("remote", "add", "origin", slash(remote)); await a.g("push", "-qu", "origin", "main");
  const other = folder(), h = (...args: string[]) => gitText(other, args); await h("clone", "-q", remote, "."); await h("config", "user.name", "Other"); await h("config", "user.email", "other@example.com");
  return { a, remote, h, theirs: async (file: string, text: string) => { writeFileSync(path.join(other, file), text); await h("add", file); await h("commit", "-qm", "남의 커밋"); await h("push", "-q"); }, tip: async (branch = "main") => (await far(remote, "rev-parse", branch)).trim() };
}

describe("이름과 출력", () => {
  test("브랜치 이름의 규칙이 git과 같다", async () => {
    const at = folder(), names = ["main", "기능/새것", "a.b", "a@b", "+x", "x.lockx", "기능/새 것", "a..b", ".a", "a/.b", "a.lock", "a.lock/b", "a.", "a/", "/a", "a//b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{1}", "@", "a\tb", "a\u007fb", "'a b'", "a'b", "a\"b", "a$b", "a;b"];
    const real = await Promise.all(names.map(async (name) => (await git(at, ["check-ref-format", `refs/heads/${name}`])).code !== 0));
    expect(names.map((name) => [name, badBranchName(name)])).toEqual(names.map((name, i) => [name, real[i]! || name === "@"]));
    expect(["-x", "HEAD", "", "가".repeat(251)].map(badBranchName)).toEqual([true, true, true, true]);
  }, SLOW);
  test("같은 줄을 고쳐 쓰는 진행률은 마지막 것만 남는다", () => {
    const parts = ["remote: 세는 중\r\n받는 중: 1", "0%\r받는 중: 60%\r", "받는 중: 100%, 끝.\n바뀐 ", "것 없음\n"], seen: string[] = [];
    expect(parts.reduce((all, part) => { seen.push(typed(all, part)); return seen.at(-1)!; }, "")).toBe("remote: 세는 중\r\n받는 중: 100%, 끝.\n바뀐 것 없음\n");
    expect(seen.slice(0, 2)).toEqual(["remote: 세는 중\r\n받는 중: 1", "remote: 세는 중\r\n받는 중: 60%\r"]);
  });
});

describe("브랜치", () => {
  test.concurrent("만들고 옮기고 이름을 바꾸고, 합치지 않은 브랜치는 한 번 더 물을 수 있게 거절한다", async () => {
    const r = await fresh(), to = service(), first = await r.commit("처음", { a: "1\n" }), now = async () => (await r.g("symbolic-ref", "--short", "HEAD")).trim();
    expect(await act(to, r.dir, { do: "switch", branch: "기능/새것", start: first })).toMatchObject({ state: "done", action: "switch", about: "기능/새것" }); expect(await now()).toBe("기능/새것");
    const tip = await r.commit("기능", { a: "2\n" }); expect((await act(to, r.dir, { do: "switch", branch: "main" })).state).toBe("done"); expect(r.read("a")).toBe("1\n");
    expect((await act(to, r.dir, { do: "branch", branch: "가만히", start: tip })).state).toBe("done"); expect(await now()).toBe("main");
    expect((await act(to, r.dir, { do: "branch", branch: "가만히", start: first })).error).toMatchObject({ code: "GIT_EXISTS" });
    expect(await act(to, r.dir, { do: "branch-rename", branch: "가만히", name: "조용히" })).toMatchObject({ state: "done", about: "가만히 → 조용히" });
    expect((await act(to, r.dir, { do: "branch-delete", branch: "조용히", force: false })).error).toMatchObject({ code: "GIT_UNMERGED" });
    // 지운 브랜치의 마지막 커밋을 알려 주므로 그 자리에 다시 만들 수 있다.
    expect(await act(to, r.dir, { do: "branch-delete", branch: "조용히", force: true })).toMatchObject({ state: "done", commit: tip }); await act(to, r.dir, { do: "branch", branch: "조용히", start: tip });
    expect((await r.g("for-each-ref", "--format=%(refname:short) %(objectname) %(upstream)", "refs/heads")).trim().split("\n").map((row) => row.trim())).toEqual([`main ${first}`, `기능/새것 ${tip}`, `조용히 ${tip}`]);
  }, SLOW);
  test.concurrent("덮일 변경이 있으면 옮기지 않고 그 파일을 알린다. 옵션으로 읽힐 이름은 거절한다", async () => {
    const r = await fresh(), to = service(), first = await r.commit("처음", { a: "1\n", "한글 이름": "1\n" }); await r.g("switch", "-qc", "남"); await r.commit("남", { a: "2\n", "한글 이름": "2\n", c: "c\n" }); await r.g("switch", "-q", "main");
    r.put("a", "고치는 중\n"); r.put("한글 이름", "고치는 중\n"); expect((await act(to, r.dir, { do: "switch", branch: "남" })).error).toMatchObject({ code: "GIT_DIRTY", files: ["a", "한글 이름"] }); expect(r.read("a")).toBe("고치는 중\n");
    await r.g("checkout", "--", "."); r.put("c", "내 새 파일\n"); expect((await act(to, r.dir, { do: "switch", branch: "남" })).error).toMatchObject({ code: "GIT_DIRTY", files: ["c"] }); expect(r.read("c")).toBe("내 새 파일\n");
    const ask = (action: unknown) => code(serveGit(to, "POST", "/api/v1/git/runs", {}, { path: r.dir, id: crypto.randomUUID(), action }, null));
    expect(await Promise.all([{ do: "switch", branch: "--detach" }, { do: "switch", branch: "x", start: "main" }, { do: "branch-delete", branch: "a b", force: true }, { do: "push", remote: "--force" }, { do: "push", remote: "origin", branch: "+main:main" }, { do: "pull", how: "force" }, { do: "switch", branch: "x", start: first, force: true }, { do: "branch", branch: "x", start: "-x" }, { do: "stash-drop", stash: "stash@{0}" }].map(ask))).toEqual(Array(9).fill("400 INVALID_ARGUMENT"));
    expect(await ask({ do: "reset" })).toBe("404 NOT_FOUND");
  }, SLOW);
  test.concurrent("브랜치를 벗어나 만든 커밋을 두고 옮기면 그 커밋을 알린다", async () => {
    const r = await fresh(), to = service(), home = () => act(to, r.dir, { do: "switch", branch: "main" }); await r.commit("처음", { a: "1\n" });
    await r.g("switch", "-q", "--detach"); expect(await home()).not.toHaveProperty("commit");
    await r.g("switch", "-q", "--detach"); const left = await r.commit("두고 온 커밋", { a: "2\n" }); expect(await home()).toMatchObject({ state: "done", commit: left });
    await act(to, r.dir, { do: "branch", branch: "남기기", start: left }); await r.g("switch", "-q", "--detach", left); expect(await home()).not.toHaveProperty("commit");
  }, SLOW);
  test.concurrent("원격 브랜치를 따라가는 브랜치를 만든다", async () => {
    const { a, h } = await pair(), to = service(); await h("switch", "-qc", "곁가지"); await h("push", "-qu", "origin", "곁가지"); expect((await act(to, a.dir, { do: "fetch" })).state).toBe("done");
    // 원격 브랜치와 이름이 같은 내 브랜치가 있어도 원격의 것을 따라간다(이때 git은 짧은 이름 앞에 remotes/를 붙여 가린다).
    await a.g("branch", "origin/곁가지", "main");
    expect((await act(to, a.dir, { do: "switch", branch: "곁가지", track: "origin/곁가지" })).state).toBe("done");
    const { upstream, repo, remotes } = await read<GitStatus>(to, a.dir, "status"); expect([repo.branch, upstream, remotes]).toEqual(["곁가지", { name: "remotes/origin/곁가지", ahead: 0, behind: 0 }, ["origin"]]);
    const { fetchedAt, remotes: all } = await read<GitBranches>(to, a.dir, "branches"); expect(all).toEqual(["origin"]); expect(Math.abs(Date.now() - fetchedAt!)).toBeLessThan(SLOW);
  }, SLOW);
});

describe("원격", () => {
  test("스마트 푸시는 검토한 커밋만 푸시하며 대상 변경과 검토 뒤의 새 커밋을 거절한다", async () => {
    const { a, remote, tip, theirs } = await pair(), to = service(), base = await tip();
    const head = await a.commit("첫 검토", { b: "local\n" });
    const reviewed = { branch: "main", upstream: "origin/main", head, tip: base };
    const push = () => act(to, a.dir, { do: "push", reviewed });
    expect(await code(act(to, a.dir, { do: "push", reviewed, remote: "other" }))).toBe("400 INVALID_ARGUMENT");
    await a.g("remote", "set-url", "--push", "origin", slash(await bare()));
    expect((await push()).state).toBe("failed");
    await a.g("config", "--unset", "remote.origin.pushurl");
    await a.g("switch", "-qc", "other", "--track", "origin/main");
    expect((await push()).error?.code).toBe("GIT_CHANGED");
    await a.g("switch", "-q", "main");
    const next = await a.commit("두 번째 검토", { c: "next\n" });
    expect((await push()).error?.code).toBe("GIT_CHANGED");
    expect(await tip()).toBe(base);
    reviewed.head = next;
    await theirs("d", "remote\n");
    const moved = await tip();
    expect((await push()).error?.code).toBe("GIT_CHANGED");
    expect(await tip()).toBe(moved);
    await a.g("fetch", "-q");
    reviewed.tip = moved;
    expect((await push()).error?.code).toBe("GIT_CHANGED");
    await a.g("merge", "-q", "--no-edit", "origin/main");
    reviewed.head = (await a.g("rev-parse", "HEAD")).trim();
    await a.g("tag", "-a", "local-only", "-m", "로컬 태그");
    await a.g("config", "push.followTags", "true");
    expect(await push()).toMatchObject({ state: "done", commit: reviewed.head, count: 3 });
    expect(await tip()).toBe(reviewed.head);
    expect((await far(remote, "tag")).trim()).toBe("");
  }, SLOW);

  test("AI 자동 병합은 검토한 두 커밋만 합치고 작업 파일과 원격은 그대로 둔다", async () => {
    const { a, theirs, tip } = await pair(), to = service(), head = await a.commit("내 커밋", { c: "local\n" });
    const review = { branch: "main", upstream: "origin/main", head };
    await theirs("b", "remote\n");
    const fetched = await act(to, a.dir, { do: "fetch", review });
    expect(fetched).toMatchObject({ state: "done", count: 1, commit: await tip() });
    const reviewed = { ...review, tip: fetched.commit }, pull = () => act(to, a.dir, { do: "pull", how: "merge", reviewed });
    expect(await code(act(to, a.dir, { do: "pull", how: "rebase", reviewed }))).toBe("400 INVALID_ARGUMENT");
    await a.g("switch", "-qc", "other", "--track", "origin/main");
    expect((await pull()).error?.code).toBe("GIT_CHANGED");
    await a.g("switch", "-q", "main");
    await theirs("d", "more\n"); await a.g("fetch", "-q");
    expect((await pull()).error?.code).toBe("GIT_CHANGED");
    expect((await a.g("rev-parse", "HEAD")).trim()).toBe(head);
    reviewed.tip = await tip();
    a.put("a", "고치는 중\n");
    expect(await pull()).toMatchObject({ state: "done", count: 2 });
    expect((await a.g("show", "-s", "--format=%P")).trim()).toBe(`${head} ${reviewed.tip}`);
    expect([a.read("a"), a.read("b"), await tip()]).toEqual(["고치는 중\n", "remote\n", reviewed.tip!]);
  }, SLOW);

  test("AI 자동 병합 중 충돌한 파일은 한쪽을 덮어쓰지 않고 남긴다", async () => {
    const { a, theirs } = await pair(), to = service(), head = await a.commit("내 커밋", { a: "mine\n" });
    const review = { branch: "main", upstream: "origin/main", head };
    await theirs("a", "theirs\n");
    const { commit } = await act(to, a.dir, { do: "fetch", review });
    const merged = await act(to, a.dir, { do: "pull", how: "merge", reviewed: { ...review, tip: commit } });
    expect(merged.error?.code).toBe("GIT_CONFLICT");
    expect(stateOf(await repoOf(a.dir))).toBe("merge");
    expect(a.read("a")).toMatch(/mine[\s\S]*theirs/);
  }, SLOW);
  test.concurrent("처음 보낼 때 이어 두고, 거절되면 억지로 보내지 않으며, 갈라지면 고른 방법으로 가져온다", async () => {
    const { a, theirs, tip } = await pair(), to = service(); await a.g("switch", "-qc", "기능"); await a.commit("기능", { f: "f\n" });
    expect(await act(to, a.dir, { do: "push" })).toMatchObject({ state: "done", about: "기능", error: null }); expect((await read<GitStatus>(to, a.dir, "status")).upstream).toEqual({ name: "origin/기능", ahead: 0, behind: 0 });
    await a.commit("기능 둘", { f: "2\n" }); await a.commit("기능 셋", { f: "3\n" }); expect((await act(to, a.dir, { do: "push" })).count).toBe(2); expect(await tip("기능")).toBe((await a.g("rev-parse", "HEAD")).trim());
    expect((await act(to, a.dir, { do: "push" })).count).toBe(0);

    await a.g("switch", "-q", "main"); await theirs("b", "b\n"); const was = await tip(), mine = await a.commit("내 커밋", { c: "c\n" });
    expect((await act(to, a.dir, { do: "push" })).error).toMatchObject({ code: "GIT_REJECTED" }); expect(await tip()).toBe(was);
    expect((await act(to, a.dir, { do: "pull", how: "ff" })).error).toMatchObject({ code: "GIT_DIVERGED" }); expect((await a.g("rev-parse", "HEAD")).trim()).toBe(mine);
    const pulled = await act(to, a.dir, { do: "pull", how: "rebase" }); expect(pulled).toMatchObject({ state: "done", count: 1, about: "main" }); expect(pulled.commit).toBe((await a.g("rev-parse", "HEAD")).trim()); expect(await subjects(a)).toEqual(["내 커밋", "남의 커밋", "처음"]);
    const again = await act(to, a.dir, { do: "pull", how: "ff" }); expect([again.count, again.commit]).toEqual([0, undefined]);
    expect((await act(to, a.dir, { do: "push" })).count).toBe(1); expect(await tip()).toBe(pulled.commit!);
  }, SLOW);
  test.concurrent("합치기로 가져오면 합친 커밋이 생기고, 저장소가 앞으로만 가도록 정해 두었어도 고른 대로 한다", async () => {
    const { a, theirs } = await pair(), to = service(); await theirs("b", "b\n"); await a.commit("내 커밋", { c: "c\n" }); await a.g("config", "merge.ff", "only"); await a.g("config", "pull.ff", "only");
    expect(await act(to, a.dir, { do: "pull", how: "merge" })).toMatchObject({ state: "done", count: 1 }); expect((await a.g("rev-list", "--parents", "-n", "1", "HEAD")).trim().split(" ").length).toBe(3); expect((await subjects(a))[0]).toBe("Merge remote-tracking branch 'origin/main'");
  }, SLOW);
  test.concurrent("가져오다 충돌하면 충돌로 남고, 하던 변경이 덮이면 시작하지 않는다", async () => {
    const { a, theirs } = await pair(), to = service(); await theirs("a", "남\n"); const was = await a.commit("나", { b: "나\n" }); a.put("a", "하던 것\n");
    expect((await act(to, a.dir, { do: "pull", how: "merge" })).error).toMatchObject({ code: "GIT_DIRTY", files: ["a"] }); expect((await act(to, a.dir, { do: "pull", how: "rebase" })).error).toMatchObject({ code: "GIT_DIRTY" }); expect([a.read("a"), (await a.g("rev-parse", "HEAD")).trim()]).toEqual(["하던 것\n", was]);
    await a.commit("나도 a", { a: "나\n" }); expect((await act(to, a.dir, { do: "pull", how: "merge" })).error).toMatchObject({ code: "GIT_CONFLICT" }); expect(stateOf(await repoOf(a.dir))).toBe("merge");
  }, SLOW);
  test.concurrent("이름이 다른 원격 브랜치를 따라가면 묻고, 고른 곳으로 보낸다", async () => {
    const { a, tip } = await pair(), to = service(); await a.g("switch", "-qc", "고침", "--track", "origin/main"); const mine = await a.commit("고침", { d: "d\n" }), was = await tip();
    expect((await act(to, a.dir, { do: "push" })).error).toMatchObject({ code: "GIT_TARGET" }); expect(await tip()).toBe(was);
    expect((await act(to, a.dir, { do: "push", remote: "origin" })).state).toBe("done"); expect([await tip("고침"), await tip(), (await read<GitStatus>(to, a.dir, "status")).upstream?.name]).toEqual([mine, was, "origin/고침"]);
    await a.g("branch", "-qu", "origin/main"); expect((await act(to, a.dir, { do: "push", remote: "origin", branch: "main" })).state).toBe("done"); expect(await tip()).toBe(mine);
  }, SLOW);
  test.concurrent("보낼 원격은 저장소의 설정, 하나뿐인 원격, origin 차례로 정하고 정할 수 없으면 묻는다", async () => {
    const [x, y] = [await bare(), await bare()], r = await fresh(), to = service(); await r.commit("처음", { a: "1\n" }); await r.g("remote", "add", "회사", slash(x)); await r.g("remote", "add", "내것", slash(y));
    expect((await act(to, r.dir, { do: "push" })).error).toMatchObject({ code: "GIT_TARGET" }); expect((await act(to, r.dir, { do: "push", remote: "회사" })).state).toBe("done"); expect((await read<GitStatus>(to, r.dir, "status")).upstream?.name).toBe("회사/main");
    // 회사의 것을 따라가며 내 복사본으로 보내는 흐름이다. 따라가는 브랜치는 그대로 둔다.
    await r.g("config", "remote.pushDefault", "내것"); const id = await r.commit("둘째", { a: "2\n" }); expect((await act(to, r.dir, { do: "push" })).state).toBe("done");
    expect([(await far(y, "rev-parse", "main")).trim(), (await read<GitStatus>(to, r.dir, "status")).upstream]).toEqual([id, { name: "회사/main", ahead: 1, behind: 0 }]);
    // 원격이 정한 이름으로 보내는 저장소(Gerrit의 refs/for)도 그대로 따른다.
    await r.g("config", "remote.내것.push", "refs/heads/*:refs/for/*"); await r.commit("셋째", { a: "3\n" }); await act(to, r.dir, { do: "push" }); expect((await far(y, "for-each-ref", "--format=%(refname)")).trim().split("\n")).toEqual(["refs/for/main", "refs/heads/main"]);
    // 새로 더한 원격은 설정 파일이 바뀌었으므로 바로 보인다.
    await r.g("remote", "add", "origin", slash(x)); expect((await read<GitStatus>(to, r.dir, "status")).remotes).toEqual(["origin", "내것", "회사"].sort((a, b) => (a < b ? -1 : 1)));
  }, SLOW);
  test.concurrent("원격이 지운 브랜치는 다시 보낼 수 있고, 원격이 막은 것과 내 훅이 막은 것을 가린다", async () => {
    const { a, remote } = await pair(), to = service(); await a.g("switch", "-qc", "기능"); await act(to, a.dir, { do: "push" }); await far(remote, "branch", "-D", "기능"); await act(to, a.dir, { do: "fetch" });
    expect((await read<GitStatus>(to, a.dir, "status")).upstream).toMatchObject({ gone: true }); expect((await act(to, a.dir, { do: "push" })).state).toBe("done"); expect((await far(remote, "branch", "--list", "기능")).trim()).toBe("기능");
    await a.commit("둘째", { a: "2\n" }); script(path.join(remote, "hooks", "pre-receive"), "echo '이 브랜치는 보호합니다' >&2; exit 1");
    const refused = await act(to, a.dir, { do: "push" }); expect(refused.error).toMatchObject({ code: "GIT_REFUSED" }); expect(refused.error!.detail).toContain("pre-receive hook declined"); expect(refused.output).toContain("이 브랜치는 보호합니다");
    script(a.at(".git/hooks/pre-push"), "echo '시험이 실패했습니다' >&2; exit 1"); const held = await act(to, a.dir, { do: "push" }); expect(held.error).toMatchObject({ code: "GIT_HOOK" }); expect(held.output).toContain("시험이 실패했습니다");
  }, SLOW);
  test.concurrent("빈 저장소를 복제했으면 첫 커밋을 보낼 수 있고, 다른 곳에서 먼저 보냈으면 그대로 가져온다", async () => {
    const remote = await bare(), to = service(), upstream = async (at: string) => (await read<GitStatus>(to, at, "status")).upstream;
    const copy = async () => { const at = folder(); await gitText(at, ["clone", "-q", "-c", "core.autocrlf=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", remote, "."]); return at; };
    const [a, b] = [await copy(), await copy()]; writeFileSync(path.join(a, "a"), "1\n"); await gitText(a, ["add", "a"]); await gitText(a, ["commit", "-qm", "처음"]);
    // 원격에서 지워진 것이 아니라 아직 아무것도 보내지 않은 브랜치다.
    expect(await Promise.all([upstream(a), upstream(b)])).toEqual([null, null]); expect((await act(to, a, { do: "push" })).state).toBe("done"); expect(await upstream(a)).toEqual({ name: "origin/main", ahead: 0, behind: 0 });
    await act(to, b, { do: "fetch" }); expect(await upstream(b)).toEqual({ name: "origin/main", ahead: 0, behind: 1 });
    expect(await act(to, b, { do: "pull", how: "rebase" })).toMatchObject({ state: "done", count: 1 }); expect(readFileSync(path.join(b, "a"), "utf8")).toBe("1\n"); expect(await upstream(b)).toEqual({ name: "origin/main", ahead: 0, behind: 0 });
  }, SLOW);
  test.concurrent("커밋하고 보내기: 보내지 못해도 커밋은 됐다고 답한다", async () => {
    const { a, theirs, tip } = await pair(), to = service();
    const commit = async (text: string): Promise<GitRun> => { a.put("a", text); const { files, repo } = await read<GitStatus>(to, a.dir, "status"); return act(to, a.dir, { do: "commit", message: text.trim(), amend: false, head: repo.head, files: files.map(({ file, stamp }) => ({ file, stamp })), push: true }); };
    const sent = await commit("하나\n"); expect(sent).toMatchObject({ state: "done", count: 1 }); expect(sent.unsent).toBeUndefined(); expect(await tip()).toBe(sent.commit!);
    await theirs("b", "b\n").catch(() => {}); await gitText(a.dir, ["push", "-q", "origin", `${await a.commit("남인 척", { z: "z\n" })}:refs/heads/main`]); await a.g("reset", "-q", "--hard", "HEAD~1"); await a.g("update-ref", "refs/remotes/origin/main", "HEAD");
    const late = await commit("둘\n"); expect(late).toMatchObject({ state: "done", error: null, unsent: { code: "GIT_REJECTED" } }); expect((await a.g("rev-parse", "HEAD")).trim()).toBe(late.commit!);
  }, SLOW);
  test.concurrent("주소에 든 비밀번호가 기록과 오류에 없고, 로그인과 연결의 실패를 가린다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n" });
    const door = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("no", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="x"' } }) });
    try {
      await r.g("remote", "add", "origin", `http://someone:hunter2@127.0.0.1:${door.port}/x.git`); await r.g("config", "credential.helper", "");
      for (const action of [{ do: "fetch" }, { do: "push" }]) { const run = await act(to, r.dir, action); expect(run.error).toMatchObject({ code: "GIT_AUTH" }); expect(JSON.stringify(run)).not.toContain("hunter2"); }
    } finally { await door.stop(true); }
    expect(JSON.stringify(await read(to, r.dir, "runs"))).not.toContain("hunter2");
    const port = await new Promise<number>((go) => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => go(port)); }); });
    await r.g("remote", "set-url", "origin", `http://127.0.0.1:${port}/x.git`); expect((await act(to, r.dir, { do: "fetch" })).error).toMatchObject({ code: "GIT_OFFLINE" });
  }, SLOW);
  test.concurrent("다른 PC에서 부른 일은 아무것도 묻지 못하게 하고, 이 PC의 화면에서 부르면 창으로 묻는다", async () => {
    const r = await fresh(), to = service(), log = slash(r.at(".git/asked")); await r.commit("처음", { a: "1\n" });
    await r.g("remote", "add", "origin", "ssh://nowhere.invalid/x.git"); await r.g("config", "core.sshCommand", `sh ${slash(script(r.at(".git/ssh.sh"), `echo "$SSH_ASKPASS|$SSH_ASKPASS_REQUIRE|$GCM_INTERACTIVE" > "${log}"; exit 1`))}`);
    const run = async (from: "screen" | "relay", action: unknown) => { const { body } = await serveGit(to, "POST", "/api/v1/git/runs", {}, { path: r.dir, id: crypto.randomUUID(), action }, null, from) as { body: { run: GitRun } }; while (body.run.state === "running") await Bun.sleep(20); return body.run; };
    await run("relay", { do: "fetch" }); expect(readFileSync(log, "utf8").trim()).toBe("false|force|never");
    await run("screen", { do: "fetch" }); if (process.platform === "win32") expect(readFileSync(log, "utf8").trim()).toMatch(/^[A-Z]:\/.*\/git-askpass\.exe\|force\|$/);
    // 서명에 암호가 필요하면 GPG가 창을 띄운다. 다른 PC에서 불렀으면 띄우지 말고 실패하라고 이른다.
    await r.g("config", "commit.gpgsign", "true"); await r.g("config", "gpg.program", slash(script(r.at(".git/gpg.sh"), `echo "$*" > "${log}"; cat > /dev/null; echo '[GNUPG:] SIG_CREATED ' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n'`)));
    for (const [from, quiet] of [["relay", true], ["screen", false]] as const) {
      r.put("a", `${from}\n`); const { files, repo } = await read<GitStatus>(to, r.dir, "status"), made = await run(from, { do: "commit", message: from, amend: false, head: repo.head, files: files.map(({ file, stamp }) => ({ file, stamp })), push: false });
      expect(made).toMatchObject({ state: "done" }); expect(readFileSync(log, "utf8").includes("--pinentry-mode error")).toBe(quiet); expect(await r.g("cat-file", "commit", "HEAD")).toContain("BEGIN PGP SIGNATURE");
    }
  }, SLOW);
});

describe("스태시", () => {
  const list = async (to: GitService, at: string) => (await read<{ items: GitStash[] }>(to, at, "stashes")).items;
  test.concurrent("넣고 꺼내고, 남겨 두고 꺼내고, 버린다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n" }); r.put("a", "고침\n"); r.put("새 파일", "새\n");
    const put = await act(to, r.dir, { do: "stash", message: " 하던\n일 ", untracked: true }); expect(put).toMatchObject({ state: "done", about: "하던 일" }); expect([r.read("a"), existsSync(r.at("새 파일"))]).toEqual(["1\n", false]);
    const [one] = await list(to, r.dir); expect([one!.id, one!.subject]).toEqual([put.commit!, "On main: 하던 일"]);
    expect(await act(to, r.dir, { do: "stash-apply", stash: one!.id, keep: true })).toMatchObject({ state: "done", about: "On main: 하던 일" }); expect([r.read("a"), r.read("새 파일"), (await list(to, r.dir)).length]).toEqual(["고침\n", "새\n", 1]);
    await r.g("checkout", "--", "a"); await r.g("clean", "-qf"); expect((await act(to, r.dir, { do: "stash-apply", stash: one!.id })).state).toBe("done"); expect([r.read("새 파일"), await list(to, r.dir)]).toEqual(["새\n", []]);
    await act(to, r.dir, { do: "stash", message: "", untracked: false }); expect(existsSync(r.at("새 파일"))).toBe(true); const [two] = await list(to, r.dir); expect(two!.subject).toStartWith("WIP on main: "); expect((await act(to, r.dir, { do: "stash-drop", stash: two!.id })).state).toBe("done"); expect(await list(to, r.dir)).toEqual([]);
    expect((await act(to, r.dir, { do: "stash", message: "", untracked: false })).error).toMatchObject({ code: "GIT_NOTHING" }); expect((await act(to, r.dir, { do: "stash-drop", stash: two!.id })).error).toMatchObject({ code: "GIT_CHANGED" });
  }, SLOW);
  test.concurrent("꺼내다 충돌하면 스태시가 남고, 새 파일이 이미 있으면 하나도 꺼내지 않는다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n", b: "1\n" }); r.put("a", "스태시\n"); await act(to, r.dir, { do: "stash", message: "x", untracked: true }); await r.commit("둘째", { a: "다른 것\n" }); const [one] = await list(to, r.dir);
    expect((await act(to, r.dir, { do: "stash-apply", stash: one!.id })).error).toMatchObject({ code: "GIT_CONFLICT" }); expect(await list(to, r.dir)).toHaveLength(1); const { repo, files } = await read<GitStatus>(to, r.dir, "status"); expect([repo.state, files.map(({ file, change }) => `${change} ${file}`)]).toEqual([null, ["conflict a"]]);
    await r.g("reset", "-q", "--hard"); await r.g("stash", "clear"); r.put("b", "고침\n"); r.put("새 파일", "새\n"); await act(to, r.dir, { do: "stash", message: "y", untracked: true }); r.put("새 파일", "그 사이에 만든 것\n"); const [two] = await list(to, r.dir);
    expect((await act(to, r.dir, { do: "stash-apply", stash: two!.id })).error).toMatchObject({ code: "GIT_DIRTY", files: ["새 파일"] }); expect([r.read("b"), r.read("새 파일"), (await list(to, r.dir)).length]).toEqual(["1\n", "그 사이에 만든 것\n", 1]);
  }, SLOW);
  test.concurrent("버리는 사이에 다른 곳에서 스태시를 더해도 엉뚱한 것을 버리지 않는다", async () => {
    const r = await fresh(), to = service(), put = async (text: string) => { r.put("a", `${text}\n`); await r.g("stash", "push", "-qm", text); }; await r.commit("처음", { a: "1\n" }); await put("하나"); await put("둘");
    const [, mine] = await list(to, r.dir), repo = await repoOf(r.dir); let cut = 0;
    // 번호를 찾은 뒤, 버리기 직전에 다른 세션이 스태시를 하나 더한다.
    await dropStash(repo, mine!.id, async (args) => { if (args[1] === "drop" && !cut++) await put("끼어든 것"); return gitText(r.dir, args); });
    expect((await list(to, r.dir)).map(({ subject }) => subject).sort()).toEqual(["On main: 끼어든 것", "On main: 둘"].sort());
  }, SLOW);
});
