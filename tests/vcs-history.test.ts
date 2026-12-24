import { afterAll, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import type { GitLog } from "@relay/core";
import { graphOf } from "../src/web/lib/git-graph";
import { gitText } from "../src/vcs/git";
import { readBranches, readCommit, readLog, readStashes } from "../src/vcs/history";
import { repoOf } from "../src/vcs/repo";
import { cleanUp, folder, fresh, SLOW } from "./vcs-helpers";

/* 이력·브랜치·스태시를 읽는 src/vcs/history.ts. 진짜 git으로 만든 저장소에서 본다. */
afterAll(cleanUp);
const BODY = "하나\n둘\n셋\n넷\n다섯\n";
/** 다시 읽는 화면처럼 묻는다. 그대로면 log가 null이다. */
const logOf = async (dir: string, ask: { max?: number; file?: string; tip?: string } = {}, known: string | null = null) => readLog(await repoOf(dir), { max: 100, ...ask }, known);
const subjects = (log: GitLog | null) => log!.commits.map((commit) => commit.subject);

describe("이력", () => {
  test.concurrent("모든 브랜치의 커밋을 자식부터 읽고, 합치기의 두 부모와 브랜치·태그가 그래프의 줄과 맞는다", async () => {
    const r = await fresh(), first = await r.commit("처음", { a: "1\n" });
    await r.g("switch", "-q", "-c", "기능/새것"); const side = await r.commit("곁가지", { b: "1\n" });
    await r.g("switch", "-q", "main"); const main = await r.commit("본줄기", { a: "2\n" });
    await r.g("merge", "-q", "--no-ff", "-m", "합치기", "기능/새것"); const merged = (await r.g("rev-parse", "HEAD")).trim();
    await r.g("tag", "v1", first); await r.g("tag", "-a", "v2", "-m", "둘째", main); await r.g("tag", "그림", (await r.g("rev-parse", "HEAD:a")).trim());
    const { log, etag } = await logOf(r.dir);
    expect(log!.commits[0]).toMatchObject({ id: merged, parents: [main, side], subject: "합치기", author: "Relay" });
    expect(new Set(subjects(log))).toEqual(new Set(["합치기", "곁가지", "본줄기", "처음"])); expect(log!.commits.at(-1)!.parents).toEqual([]);
    expect(log).toMatchObject({ head: merged, more: false });
    // 커밋이 아닌 것을 가리키는 태그는 빠지고, 설명을 단 태그는 그 커밋을 가리킨다.
    expect(log!.refs.map(({ kind, name, commit, current }) => [kind, name, commit, current ?? false])).toEqual([["branch", "main", merged, true], ["branch", "기능/새것", side, false], ["tag", "v1", first, false], ["tag", "v2", main, false]]);
    const graph = graphOf(log!), shown = Array.from({ length: graph.rowCount }, (_, row) => log!.commits[graph.commitAt(row)]!);
    expect(shown[0]!.id).toBe(merged); expect(new Set(shown.map((commit) => commit.id)).size).toBe(4);
    // 자식은 늘 부모보다 위에 있다. 거른 뒤에도 그렇다.
    const above = (rows: typeof shown) => rows.every((commit, row) => commit.parents.every((parent) => { const at = rows.findIndex((other) => other.id === parent); return at < 0 || at > row; }));
    expect(above(shown)).toBe(true);
    const some = graphOf(log!, new Set([merged, first])); expect(Array.from({ length: some.rowCount }, (_, row) => log!.commits[some.commitAt(row)]!.id)).toEqual([merged, first]);
    // 그대로면 다시 읽지 않는다. 같은 커밋에서 브랜치만 옮겨도 달라진 것이다.
    expect((await logOf(r.dir, {}, etag)).log).toBeNull();
    await r.g("switch", "-q", "-c", "다른 이름".replace(" ", "-")); expect((await logOf(r.dir, {}, etag)).log).not.toBeNull();
    // 한 브랜치에서 닿는 것만, 그리고 앞의 몇 개만.
    expect(subjects((await logOf(r.dir, { tip: side })).log)).toEqual(["곁가지", "처음"]);
    expect((await logOf(r.dir, { max: 3 })).log).toMatchObject({ more: true, commits: { length: 3 } });
  }, SLOW);

  test.concurrent("파일 하나의 이력은 이름을 바꾸기 전까지 따라가고, 커밋마다 그때의 경로를 알려 준다", async () => {
    const r = await fresh(), a = await r.commit("만듦", { "옛 이름.txt": BODY }); await r.commit("다른 것", { b: "1\n" });
    await r.g("mv", "옛 이름.txt", "새 이름.txt"); const b = await r.commit("옮김", {}), c = await r.commit("고침", { "새 이름.txt": BODY + "여섯\n" });
    const { log } = await logOf(r.dir, { file: "새 이름.txt" });
    expect(log!.commits.map(({ id, touched }) => [id, touched])).toEqual([[c, { file: "새 이름.txt", change: "modified" }], [b, { file: "새 이름.txt", oldFile: "옛 이름.txt", change: "renamed" }], [a, { file: "옛 이름.txt", change: "added" }]]);
    expect(subjects((await logOf(r.dir, { file: "새 이름.txt", max: 1 })).log)).toEqual(["고침"]);
    // 비슷한 파일이 있어도 그 파일의 이력까지 거슬러 가지 않는다. 만든 커밋에서 끝난다.
    await r.commit("베껴 만듦", { "베낀 글.txt": BODY + "여섯\n" }); await r.commit("베낀 것을 \x01고침", { "베낀 글.txt": BODY });
    expect((await logOf(r.dir, { file: "베낀 글.txt" })).log!.commits.map(({ subject, touched }) => [subject, touched!.change])).toEqual([["베낀 것을 \x01고침", "modified"], ["베껴 만듦", "added"]]);
    // 커밋에서 물으면 그때의 이름으로 찾는다. 지금도 그 이름이면 지금부터, 그 뒤에 이름을 바꿨거나 합치지 않은 브랜치면 그 커밋부터다.
    expect(subjects((await logOf(r.dir, { file: "새 이름.txt", tip: b })).log)).toEqual(["고침", "옮김", "만듦"]);
    expect(subjects((await logOf(r.dir, { file: "옛 이름.txt", tip: a })).log)).toEqual(["만듦"]);
    await r.g("switch", "-q", "-c", "곁", b); const side = await r.commit("곁에서 고침", { "새 이름.txt": "넷\n" + BODY }); await r.g("switch", "-q", "main");
    expect(subjects((await logOf(r.dir, { file: "새 이름.txt", tip: side })).log)).toEqual(["곁에서 고침", "옮김", "만듦"]);
    // 지운 파일의 이력도 읽는다. 별표가 든 이름을 무늬로 보지 않는다.
    await r.g("rm", "-q", "새 이름.txt"); await r.commit("지움", {});
    expect((await logOf(r.dir, { file: "새 이름.txt" })).log!.commits[0]!.touched).toEqual({ file: "새 이름.txt", change: "deleted" });
    expect((await logOf(r.dir, { file: "*.txt" })).log!.commits).toEqual([]);
  }, SLOW);

  test.concurrent("첫 커밋 전, 얕은 복제, 태그만 있는 저장소에서도 읽는다", async () => {
    const empty = await fresh(); expect((await logOf(empty.dir)).log).toMatchObject({ commits: [], refs: [], head: null, more: false }); expect((await logOf(empty.dir, { file: "a" })).log!.commits).toEqual([]);
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); const second = await r.commit("둘째", { a: "2\n" }), third = await r.commit("셋째", { a: "3\n" });
    const shallow = folder(); await gitText(shallow, ["clone", "-q", "--depth", "1", pathToFileURL(r.dir).href, "."]);
    const { log } = await logOf(shallow); expect(subjects(log)).toEqual(["셋째"]); expect(graphOf(log!).rowCount).toBe(1);
    // origin/HEAD는 다른 이름을 가리킬 뿐이라 빠진다.
    expect(log!.refs.map((ref) => `${ref.kind}:${ref.name}`)).toEqual(["branch:main", "remote:origin/main"]);
    expect(await readCommit(await repoOf(shallow), third, null)).toMatchObject({ base: null, total: 1, files: [{ file: "a", change: "added" }] });
    await r.g("tag", "v1", second); await r.g("switch", "-q", "--detach", second); await r.g("branch", "-D", "main");
    expect((await logOf(r.dir)).log).toMatchObject({ head: second, refs: [{ kind: "tag", name: "v1", commit: second }], commits: [{ subject: "둘째" }, { subject: "처음" }] });
  }, SLOW);
});

describe("커밋 하나", () => {
  test.concurrent("본문과 바뀐 파일을 첫 부모와 견주어 읽는다. 첫 커밋은 모두 새 파일이다", async () => {
    const r = await fresh(), first = await r.commit("처음", { a: "1\n", "옮길 글.md": BODY }), repo = await repoOf(r.dir);
    await r.g("mv", "옮길 글.md", "옮긴 글.md"); const id = await r.commit("제목\n\n본문 하나\n본문 둘\n", { a: "2\n", b: "3\n" });
    const detail = await readCommit(repo, id, null);
    expect(detail).toMatchObject({ commit: { id, parents: [first], subject: "제목", author: "Relay" }, email: "relay@example.com", body: "본문 하나\n본문 둘", committer: "Relay", base: first, total: 3 }); expect(detail.authoredAt).toBeGreaterThan(1_600_000_000);
    expect(detail.files).toEqual([{ file: "a", change: "modified" }, { file: "b", change: "added" }, { file: "옮긴 글.md", oldFile: "옮길 글.md", change: "renamed" }]);
    expect(await readCommit(repo, first, null)).toMatchObject({ base: null, files: [{ file: "a", change: "added" }, { file: "옮길 글.md", change: "added" }] });
    await r.g("switch", "-q", "-c", "곁", first); const side = await r.commit("곁가지", { c: "1\n" }); await r.g("switch", "-q", "main"); await r.g("merge", "-q", "--no-ff", "-m", "합치기", "곁");
    const merged = (await r.g("rev-parse", "HEAD")).trim(); expect(await readCommit(repo, merged, null)).toMatchObject({ base: id, files: [{ file: "c", change: "added" }] });
    // 고른 두 커밋 사이. 거꾸로 견주면 늘어난 것이 지운 것이 된다.
    expect((await readCommit(repo, first, side)).files).toEqual([{ file: "c", change: "deleted" }]);
    await expect(readCommit(repo, "0".repeat(40), null)).rejects.toMatchObject({ code: "GIT_FAILED" });
  }, SLOW);

  test.concurrent("하위 모듈은 따로 표시한다", async () => {
    const r = await fresh(), id = await r.commit("처음", { a: "1\n" });
    await r.g("update-index", "--add", "--cacheinfo", `160000,${id},모듈`); await r.g("commit", "-qm", "모듈"); const added = (await r.g("rev-parse", "HEAD")).trim();
    expect((await readCommit(await repoOf(r.dir), added, null)).files).toEqual([{ file: "모듈", change: "added", special: "submodule" }]);
  }, SLOW);
});

describe("브랜치와 스태시", () => {
  test.concurrent("원격과의 차이, 지워진 원격 브랜치, 다른 작업 폴더에 열린 브랜치", async () => {
    const remote = folder(); await gitText(remote, ["init", "-q", "--bare", "-b", "main"]);
    const a = await fresh(); await a.commit("처음", { a: "1\n" }); await a.g("remote", "add", "origin", remote); await a.g("push", "-q", "-u", "origin", "main"); await a.g("push", "-q", "origin", "main:refs/heads/곁가지");
    await a.g("fetch", "-q"); await a.g("branch", "-q", "--track", "곁가지", "origin/곁가지"); await a.g("push", "-q", "origin", "--delete", "곁가지"); await a.commit("내 것", { a: "2\n" });
    const other = folder(); await a.g("worktree", "add", "-q", "-b", "다른곳", other);
    const { refs, remotes, head } = await readBranches(await repoOf(a.dir)), of = (name: string) => refs.find((ref) => ref.name === name)!;
    expect(remotes).toEqual(["origin"]); expect(of("main")).toMatchObject({ kind: "branch", current: true, upstream: "origin/main", ahead: 1, commit: head! }); expect(of("main").elsewhere).toBeUndefined(); expect(of("main").time).toBeGreaterThan(1_600_000_000);
    expect(of("곁가지")).toMatchObject({ upstream: "origin/곁가지", gone: true }); expect(of("다른곳")).toMatchObject({ elsewhere: true }); expect(of("origin/main")).toMatchObject({ kind: "remote" });
  }, SLOW);

  test.concurrent("스태시는 최근 것부터 온다", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); expect(await readStashes(await repoOf(r.dir))).toEqual([]);
    for (const text of ["하나", "둘"]) { r.put("a", text); await r.g("stash", "push", "-q", "-m", text); }
    const items = await readStashes(await repoOf(r.dir)); expect(items.map(({ index, subject }) => [index, subject])).toEqual([[0, "On main: 둘"], [1, "On main: 하나"]]);
    expect((await r.g("rev-parse", "stash@{1}")).trim()).toBe(items[1]!.id);
  }, SLOW);
});
