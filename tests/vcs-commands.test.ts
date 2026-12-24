import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git, gitError, gitText, LITERAL } from "../src/vcs/git";
import { repoOf, stateOf } from "../src/vcs/repo";

/* 설계 메모 02의 명령 표에 적은 git 명령이 적힌 대로 답하는지. 이력·브랜치·원격·스태시·충돌 모듈을 만들 때 그 모듈의 시험으로 바꿔 간다. */
const made: string[] = [];
/** git을 여러 번 띄우므로 바쁜 PC에서는 오래 걸린다. */
const SLOW = 90_000;
afterAll(() => { for (const dir of made) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더가 남을 뿐이다 */ } } });
const folder = () => { const dir = mkdtempSync(path.join(tmpdir(), "relay-cmd-")); made.push(dir); return dir; };
async function fresh(crlf = false) {
  const dir = folder(), g = (...args: string[]) => gitText(dir, args), fail = async (...args: string[]) => { const reply = await git(dir, args); expect(reply.code).not.toBe(0); return gitError(reply).code; };
  const put = (file: string, text: string) => writeFileSync(path.join(dir, file), text), commit = async (message: string, files: Record<string, string>) => { for (const [file, text] of Object.entries(files)) put(file, text); await g("add", "-A"); await g("commit", "-qm", message); return (await g("rev-parse", "HEAD")).trim(); };
  await g("init", "-q", "-b", "main"); await g("config", "user.name", "Relay"); await g("config", "user.email", "relay@example.com"); await g("config", "core.autocrlf", String(crlf)); await g("config", "commit.gpgsign", "false");
  return { dir, g, fail, put, commit, at: (file: string) => path.join(dir, file), read: (file: string) => readFileSync(path.join(dir, file), "utf8") };
}
const LOG = "%H%x00%P%x00%ct%x00%an%x00%ae%x00%s";

describe("이력", () => {
  test.concurrent("파일 이력은 이름을 바꾸기 전까지 따라가고, 커밋마다 그때의 경로를 알려 준다", async () => {
    const r = await fresh(), body = "하나\n둘\n셋\n넷\n다섯\n";
    const a = await r.commit("만듦", { "옛 이름.txt": body }); await r.g("mv", "옛 이름.txt", "새 이름.txt"); const b = await r.commit("옮김", {}), c = await r.commit("고침", { "새 이름.txt": body + "여섯\n" });
    const parts = (await gitText(r.dir, ["log", "--follow", "-z", "--name-status", "--max-count=100", `--format=%x01${LOG}`, "HEAD", "--", "새 이름.txt"], { env: LITERAL })).split("\x01").slice(1).map((row) => row.split("\0"));
    expect(parts.map((row) => row[0])).toEqual([c, b, a]);
    expect(parts.map((row) => row.slice(6).map((x) => x.trim()).filter(Boolean))).toEqual([["M", "새 이름.txt"], ["R100", "옛 이름.txt", "새 이름.txt"], ["A", "옛 이름.txt"]]);
  }, SLOW);
  test.concurrent("첫 커밋 전에는 HEAD 없이 부르고, 없는 리비전은 해시로 풀리지 않는다", async () => {
    const r = await fresh();
    expect(await r.g("log", "-z", `--format=${LOG}`, "--branches", "--remotes", "--tags")).toBe("");
    const id = await r.commit("처음", { a: "1\n" });
    expect((await r.g("rev-parse", "-q", "--verify", "--end-of-options", "main^{commit}")).trim()).toBe(id);
    expect((await git(r.dir, ["rev-parse", "-q", "--verify", "--end-of-options", "--output=x^{commit}"])).code).not.toBe(0);
    expect((await git(r.dir, ["check-ref-format", "--branch", "기능/새 것"])).code).not.toBe(0);
    expect((await git(r.dir, ["check-ref-format", "--branch", "기능/새것"])).code).toBe(0);
  }, SLOW);
  test.concurrent("커밋 상세", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); const id = await r.commit("제목\n\n본문 하나\n본문 둘", { a: "2\n", b: "3\n" });
    const show = (await r.g("show", "-s", `--format=${LOG}%x00%cn%x00%ct%x00%b`, id)).split("\0");
    expect(show.slice(3, 7)).toEqual(["Relay", "relay@example.com", "제목", "Relay"]); expect(show[8]!.trim()).toBe("본문 하나\n본문 둘");
    expect((await r.g("diff-tree", "-r", "-z", "-M", "--name-status", `${id}^`, id)).split("\0").slice(0, 4)).toEqual(["M", "a", "A", "b"]);
  }, SLOW);
});

describe("브랜치", () => {
  test.concurrent("옮기기·만들기·이름 바꾸기·지우기", async () => {
    const r = await fresh(), first = await r.commit("처음", { a: "1\n" });
    await r.g("switch", "-q", "--no-track", "-c", "기능", first); await r.commit("기능", { a: "2\n" });
    await r.g("switch", "-q", "--no-guess", "main"); expect(r.read("a")).toBe("1\n");
    expect(await r.fail("branch", "-d", "기능")).toBe("GIT_UNMERGED");
    r.put("a", "고치는 중\n"); expect(await r.fail("switch", "-q", "--no-guess", "기능")).toBe("GIT_DIRTY"); await r.g("restore", "a");
    await r.g("branch", "-m", "기능", "새 기능".replace(" ", "-")); await r.g("branch", "-D", "새-기능");
    expect((await r.g("branch", "--format=%(refname:short)")).trim()).toBe("main");
  }, SLOW);
});

describe("원격", () => {
  /** 빈 원격 하나와, 첫 커밋을 보낸 저장소 a, 그것을 복제한 저장소 b */
  const pair = async () => {
    const remote = folder(); await gitText(remote, ["init", "-q", "--bare", "-b", "main"]);
    const a = await fresh(); await a.commit("처음", { a: "1\n" }); await a.g("remote", "add", "origin", remote); await a.g("push", "-u", "origin", "main");
    const b = folder(), h = (...args: string[]) => gitText(b, args); await gitText(b, ["clone", "-q", remote, "."]); await h("config", "user.name", "Other"); await h("config", "user.email", "other@example.com");
    return { a, h, theirs: async (text: string) => { writeFileSync(path.join(b, "b"), text); await h("add", "b"); await h("commit", "-qm", "남의 커밋"); } };
  };
  test.concurrent("보내기가 거절되고, 갈라졌으면 앞으로만 가져오지 못하고, 리베이스로 가져온다", async () => {
    const { a, h, theirs } = await pair(); await theirs("b\n"); await h("push", "-q"); await a.commit("내 커밋", { c: "c\n" });
    expect(await a.fail("push")).toBe("GIT_REJECTED");
    await a.g("fetch", "--all", "--prune"); expect((await a.g("for-each-ref", "--format=%(upstream:track,nobracket)", "refs/heads/main")).trim()).toBe("ahead 1, behind 1");
    expect(await a.fail("pull", "--ff-only")).toBe("GIT_DIVERGED");
    await a.g("pull", "--rebase"); expect((await a.g("log", "--format=%s")).trim().split("\n")).toEqual(["내 커밋", "남의 커밋", "처음"]);
  }, SLOW);
  test.concurrent("합치기로 가져오면 부모가 둘인 커밋이 생긴다", async () => {
    const { a, h, theirs } = await pair(); await theirs("b\n"); await a.commit("내 커밋", { c: "c\n" }); await a.g("push");
    await h("pull", "-q", "--no-rebase", "--no-edit"); expect((await h("rev-list", "--parents", "-n", "1", "HEAD")).trim().split(" ").length).toBe(3);
  }, SLOW);
  test.concurrent("원격 브랜치를 따라가는 새 브랜치와, 원격에서 지워진 브랜치", async () => {
    const { a, h } = await pair(); await a.g("push", "-q", "origin", "main:refs/heads/곁가지"); await h("fetch", "--all", "--prune"); await h("switch", "-q", "--track", "-c", "곁가지", "origin/곁가지");
    await a.g("push", "-q", "origin", "--delete", "곁가지"); await h("fetch", "--all", "--prune");
    expect((await h("for-each-ref", "--format=%(upstream:track,nobracket)", "refs/heads/곁가지")).trim()).toBe("gone");
  }, SLOW);
});

describe("스태시", () => {
  test.concurrent("넣기, 해시로 꺼내기, 번호로 버리기", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); r.put("a", "고침\n"); r.put("새 파일", "새\n");
    await r.g("stash", "push", "-u", "-m", "하던 일"); expect(r.read("a")).toBe("1\n"); expect(existsSync(r.at("새 파일"))).toBe(false);
    const row = (await r.g("stash", "list", "-z", "--format=%H%x00%gd%x00%ct%x00%gs")).split("\0"); expect(row[1]).toBe("stash@{0}"); expect(row[3]).toBe("On main: 하던 일");
    expect((await r.g("rev-parse", "--verify", "stash@{0}")).trim()).toBe(row[0]!);
    await r.g("stash", "apply", row[0]!); expect(r.read("a")).toBe("고침\n"); expect(existsSync(r.at("새 파일"))).toBe(true); await r.g("stash", "drop", "stash@{0}");
    expect(await r.g("stash", "list")).toBe("");
  }, SLOW);
  test.concurrent("꺼내다 충돌하면 충돌한 파일만 남고, 하던 일(MERGE_HEAD)은 없다", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); r.put("a", "스태시\n"); await r.g("stash", "push", "-m", "x"); await r.commit("둘째", { a: "다른 것\n" });
    expect(await r.fail("stash", "apply", "stash@{0}")).toBe("GIT_CONFLICT"); expect(stateOf(await repoOf(r.dir))).toBeNull();
    expect((await r.g("ls-files", "-u", "-z")).split("\0").filter(Boolean).length).toBe(3);
  }, SLOW);
});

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
