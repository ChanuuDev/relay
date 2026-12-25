import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GitPick, GitRun, GitStatus, LineRange, RelayError } from "@relay/core";
import { serveGit } from "../src/vcs/api";
import { readContent, WORK } from "../src/vcs/content";
import { Discards, UNDOS } from "../src/vcs/discard";
import { repoOf, type Repo } from "../src/vcs/repo";
import { GitRuns } from "../src/vcs/runs";
import { readStatus } from "../src/vcs/status";
import { act, cleanUp, fresh, service, SLOW } from "./vcs-helpers";

afterAll(cleanUp);
type Made = Awaited<ReturnType<typeof fresh>>;
const seen = async (dir: string) => (await readStatus(await repoOf(dir))).files;
/** 변경 목록을 사람이 읽을 글로 */
const shown = async (dir: string) => (await seen(dir)).map(({ change, file, oldFile }) => `${change} ${oldFile ? `${oldFile} → ` : ""}${file}`);
/** 화면이 보낼 파일들. 이름을 주지 않으면 모두다. */
const picks = async (dir: string, ...names: string[]): Promise<GitPick[]> => (await seen(dir)).filter(({ file }) => !names.length || names.includes(file)).map(({ file, oldFile, stamp }) => ({ file, stamp, ...(oldFile ? { oldFile } : {}) }));
const head = async (r: Made) => (await r.g("rev-parse", "HEAD")).trim();
const lined = async (r: Made, file: string, ranges: LineRange[]): Promise<GitPick> => {
  const { digest } = await readContent(await repoOf(r.dir), { file, before: await head(r), after: WORK });
  return { ...(await picks(r.dir, file))[0]!, lines: { digest, ranges } };
};
const commit = async (r: Made, files: GitPick[], more: Record<string, unknown> = {}) => ({ do: "commit", message: "고른 것", amend: false, head: await head(r), files, push: false, ...more });
const hook = (r: Made, name: string, body: string) => { const at = path.join(r.dir, ".git", "hooks", name); mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, `#!/bin/sh\n${body}\n`); chmodSync(at, 0o755); };
/** 답의 상태와, 거절했으면 그 코드 */
const answer = async (run: Promise<unknown>) => { try { return (await run as { status: number }).status; } catch (error) { const { code, httpStatus } = error as RelayError; return `${httpStatus} ${code}`; } };

describe("실행", () => {
  test.concurrent("같은 번호로 여러 번 보내도 한 번만 커밋하고, 끝난 모습을 다시 읽는다", async () => {
    const r = await fresh(), to = service(), id = crypto.randomUUID(); await r.commit("처음", { a: "1\n", b: "1\n" }); r.put("a", "2\n"); r.put("b", "2\n");
    const body = { path: r.dir, id, action: await commit(r, await picks(r.dir, "a")) }, post = () => serveGit(to, "POST", "/api/v1/git/runs", {}, body, null) as Promise<{ status: number; body: { run: GitRun } }>;
    const answers = await Promise.all([post(), post(), post()]); expect(answers.map(({ status }) => status)).toEqual([202, 202, 202]); expect(new Set(answers.map((item) => item.body.run)).size).toBe(1);
    const run = await act(to, r.dir, body.action, id); expect(run).toMatchObject({ id, path: r.dir, action: "commit", state: "done", commit: await head(r), error: null }); expect(run.endedAt).toBeGreaterThanOrEqual(run.startedAt);
    expect((await r.g("log", "--format=%s")).trim().split("\n")).toEqual(["고른 것", "처음"]); expect(await shown(r.dir)).toEqual(["modified b"]);
    const get = async (name: string) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: r.dir }, null, null) as { body: unknown }).body;
    expect(await get(`runs/${id}`)).toEqual({ run }); expect(await get("runs")).toEqual({ items: [run] }); expect((await get("status") as GitStatus).files.map(({ file }) => file)).toEqual(["b"]);
  }, SLOW);

  test.concurrent("도는 동안 그 저장소의 다른 일은 거절하고, 멈추면 아무것도 바뀌지 않는다", async () => {
    const [r, other] = await Promise.all([fresh(), fresh()]), to = service(), id = "slow";
    for (const repo of [r, other]) { await repo.commit("처음", { a: "1\n" }); repo.put("a", "2\n"); }
    hook(r, "pre-commit", "echo 기다리는 중; while [ ! -f .git/go ]; do sleep 0.1; done");
    const was = await head(r), post = (at: Made, name: string, action: unknown) => serveGit(to, "POST", "/api/v1/git/runs", {}, { path: at.dir, id: name, action }, null) as Promise<{ body: { run: GitRun } }>;
    const { body: { run } } = await post(r, id, await commit(r, await picks(r.dir))); expect([run.state, to.runs.busy]).toEqual(["running", true]);
    expect(await answer(post(r, "second", { do: "discard", files: await picks(r.dir) }))).toBe("409 GIT_BUSY");
    // 번호는 처음 쓴 저장소의 것이다. 다른 저장소의 일은 기다리지 않는다.
    expect(await answer(post(other, id, await commit(other, await picks(other.dir))))).toBe("409 INVALID_ARGUMENT");
    expect((await act(to, other.dir, await commit(other, await picks(other.dir)))).state).toBe("done"); expect(to.runs.busy).toBe(true);
    expect(await answer(serveGit(to, "POST", `/api/v1/git/runs/${id}/cancel`, {}, { path: other.dir }, null))).toBe("404 NOT_FOUND");
    expect(await answer(serveGit(to, "POST", `/api/v1/git/runs/${id}/cancel`, {}, { path: r.dir }, null))).toBe(200);
    await to.runs.settle(id, 20_000); expect(run).toMatchObject({ state: "cancelled", error: { code: "GIT_CANCELLED" } }); expect(run.output).toContain("기다리는 중"); expect(to.runs.busy).toBe(false);
    expect([await head(r), await shown(r.dir)]).toEqual([was, ["modified a"]]); expect(readdirSync(path.join(r.dir, ".git")).filter((name) => name.startsWith("relay-"))).toEqual([]);
  }, SLOW);

  test.concurrent("훅이 막으면 훅의 출력과 함께 실패로 남고, 스테이징한 것도 그대로다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n", b: "1\n" }); r.put("a", "2\n"); r.put("b", "2\n"); await r.g("add", "b"); hook(r, "pre-commit", "echo '시험이 실패했습니다' >&2; exit 1");
    const was = await head(r), run = await act(to, r.dir, await commit(r, await picks(r.dir, "a")));
    expect(run).toMatchObject({ state: "failed", error: { code: "GIT_HOOK" } }); expect(run.output).toContain("시험이 실패했습니다"); expect(run.commit).toBeUndefined();
    expect([await head(r), await shown(r.dir), (await r.g("diff", "--cached", "--name-only")).trim()]).toEqual([was, ["modified a", "modified b"], "b"]);
  }, SLOW);

  test.concurrent("잘못된 부탁은 시작하지 않고, 모르는 일은 옛 Relay와 같은 답을 한다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n" }); r.put("a", "2\n");
    const good = await commit(r, await picks(r.dir)), [pick] = good.files, ask = (action: unknown, more: Record<string, unknown> = {}, query: Record<string, string> = {}) => answer(serveGit(to, "POST", "/api/v1/git/runs", query, { path: r.dir, id: "x", action, ...more }, null));
    for (const action of [{ do: "선물" }, {}, null, { do: "reset" }]) expect(await ask(action)).toBe("404 NOT_FOUND");
    const lines = { digest: "d", ranges: [{ from: 0, fromCount: 1, to: 0, toCount: 1 }] };
    for (const action of [{ ...good, message: "  \n" }, { ...good, message: "x".repeat(100_001) }, { ...good, head: "HEAD" }, { ...good, amend: "yes" }, { ...good, push: "yes" }, { ...good, more: 1 }, { ...good, files: [] }, { ...good, files: "a" },
      { ...good, files: [{ ...pick, file: "../밖" }] }, { ...good, files: [{ ...pick, file: ".git/config" }] }, { ...good, files: [{ ...pick, oldFile: "/밖" }] }, { ...good, files: [{ file: "a" }] }, { ...good, files: [{ ...pick, more: 1 }] },
      { ...good, files: [{ ...pick, lines: { ...lines, ranges: [] } }] }, { ...good, files: [{ ...pick, lines: { ...lines, ranges: [{ from: -1 }] } }] }, { ...good, files: [{ ...pick, lines: { ranges: lines.ranges } }] },
      { do: "discard", files: [] }, { do: "discard" }, { do: "discard", files: good.files, force: true }, { do: "restore" }, { do: "restore", discard: 1 }]) expect([action, await ask(action)]).toEqual([action, "400 INVALID_ARGUMENT"]);
    for (const more of [{ id: "a b" }, { id: "" }, { id: 1 }, { id: "x".repeat(65) }, { more: 1 }]) expect([more, await ask(good, more)]).toEqual([more, "400 INVALID_ARGUMENT"]);
    expect(await ask(good, {}, { path: r.dir })).toBe("400 INVALID_ARGUMENT");
    expect(await answer(serveGit(to, "GET", "/api/v1/git/runs/x", { path: r.dir }, null, null))).toBe("404 NOT_FOUND"); expect(await answer(serveGit(to, "POST", "/api/v1/git/runs/x/cancel", {}, { path: r.dir, id: "x" }, null))).toBe("400 INVALID_ARGUMENT");
    expect([to.runs.busy, await shown(r.dir)]).toEqual([false, ["modified a"]]);
    // 시작한 뒤에 알게 된 까닭은 실행에 남는다.
    expect(await act(to, r.dir, { ...good, head: "0".repeat(40) })).toMatchObject({ state: "failed", error: { code: "GIT_CHANGED" } });
    expect(await act(to, r.dir, { ...good, files: [{ ...pick, stamp: "1-1" }] })).toMatchObject({ state: "failed", error: { code: "GIT_CHANGED", files: ["a"] } });
  }, SLOW);

  test("출력은 끝부분만, 끝난 기록은 쉰 개까지 남긴다. 되살릴 수 있는 것은 되살릴 내용이 남아 있는 동안 둔다", async () => {
    const runs = new GitRuns(), repo: Repo = { root: "r", dir: "r", index: "r", config: "r", objects: "r" }, once = async (id: string, work: Parameters<GitRuns["start"]>[4]) => { const run = runs.start(id, repo, "commit", "커밋 글", work); await runs.settle(id, 1_000); return run; };
    const long = await once("long", async ({ say }) => { for (let i = 0; i < 100; i++) say(`${i}`.padStart(1_000)); return {}; }); expect([long.output.length, long.output.endsWith(" 99")]).toEqual([64 * 1024, true]);
    // 목록에서는 더 짧게 준다. 전체는 하나씩 읽는다.
    expect(runs.list(repo).map(({ output, about }) => [output.length, output.endsWith(" 99"), about])).toEqual([[4 * 1024, true, "커밋 글"]]);
    expect(await once("broken", async () => { throw new Error("깨짐"); })).toMatchObject({ state: "failed", error: { code: "GIT_FAILED", detail: "깨짐" } });
    for (let i = 0; i < 55; i++) await once(`r${i}`, async () => ({}));
    expect([runs.list(repo).length, runs.list(repo)[0]!.id, runs.get("long", repo)]).toEqual([50, "r54", null]);
    const undo = (id: string) => once(id, async () => ({ discard: id })), first = await undo("u0"); for (let i = 0; i < 55; i++) await once(`s${i}`, async () => ({})); expect(runs.get("u0", repo)).toBe(first);
    for (let i = 1; i < UNDOS; i++) await undo(`u${i}`); expect(runs.get("u0", repo)).toBe(first); await undo("끝"); expect([runs.get("u0", repo), runs.list(repo).length]).toEqual([null, UNDOS + 50]);
  });
});

describe("되돌리기와 되살리기", () => {
  test.concurrent("고친 것·지운 것·새 파일과 고른 줄만 되돌리고, 앞의 내용을 바이트까지 되살린다", async () => {
    const r = await fresh(), to = service(), was = { "고침 [1].txt": "하나\n둘\n셋\n", "지움.txt": "지울 글\n", "줄.txt": "a\r\nb\r\nc\r\nd\r\ne\r\n", "둘 것.txt": "그대로\n" }; await r.commit("처음", was);
    // 스테이징한 뒤 또 고친 것, 지운 것, 스테이징한 뒤 또 고친 새 파일, 처음 보는 폴더의 새 파일
    r.put("고침 [1].txt", "하나\n둘 고침\n"); r.put("새것.txt", "하나\n"); r.put("둘 것.txt", "고침\n"); await r.g("add", "-A"); r.put("고침 [1].txt", "하나\n또 고침"); r.put("새것.txt", "하나\r\n둘");
    rmSync(r.at("지움.txt")); mkdirSync(r.at("폴더")); r.put("폴더/처음.txt", "새\n"); r.put("둘 새것.txt", "n\n"); r.put("줄.txt", "a\r\nB\r\nc\r\nd\r\nE\r\n끝");
    const names = ["고침 [1].txt", "지움.txt", "새것.txt", "폴더/처음.txt", "줄.txt"], bytes = () => names.map((file) => (existsSync(r.at(file)) ? readFileSync(r.at(file)).toString("hex") : null)), mine = bytes();
    const files = [...await picks(r.dir, ...names.slice(0, 4)), await lined(r, "줄.txt", [{ from: 1, fromCount: 1, to: 1, toCount: 1 }])]; expect(files).toHaveLength(5);
    const run = await act(to, r.dir, { do: "discard", files }); expect(run).toMatchObject({ state: "done", discard: run.id, error: null }); expect(run.note).toBeUndefined();
    expect([r.read("고침 [1].txt"), r.read("지움.txt"), r.read("줄.txt")]).toEqual([was["고침 [1].txt"], was["지움.txt"], "a\r\nb\r\nc\r\nd\r\nE\r\n끝"]);
    expect(to.gone.map((at) => path.relative(r.dir, at)).sort()).toEqual(["새것.txt", path.join("폴더", "처음.txt")].sort());
    // 고르지 않은 것은 스테이징까지 그대로다.
    expect(await shown(r.dir)).toEqual(["modified 둘 것.txt", "untracked 둘 새것.txt", "modified 줄.txt"]); expect((await r.g("diff", "--cached", "--name-only")).trim()).toBe("둘 것.txt");
    for (const file of names) expect(run.output).toContain(`${file} ← `);
    const back = await act(to, r.dir, { do: "restore", discard: run.discard }); expect(back).toMatchObject({ state: "done", error: null }); expect(back.note).toBeUndefined(); expect(bytes()).toEqual(mine);
    expect(await act(to, r.dir, { do: "restore", discard: run.discard })).toMatchObject({ state: "failed", error: { code: "GIT_GONE" } });
  }, SLOW);

  test.concurrent("옮긴 파일은 옛 이름으로 돌아가고, 되살리면 다시 옮겨진다", async () => {
    const r = await fresh(), to = service(), body = (name: string) => Array.from({ length: 20 }, (_, i) => `${name} ${i}`).join("\n") + "\n", files = () => readdirSync(r.dir).filter((name) => name !== ".git").sort();
    await r.commit("처음", { "옛 이름.txt": body("가"), "그냥.txt": body("나"), "Readme.md": body("다") }); const before = files();
    // 스테이징하고 옮긴 것, 스테이징하지 않고 옮긴 뒤 고친 것, 대소문자만 바꾼 것
    await r.g("mv", "옛 이름.txt", "새 이름.txt"); renameSync(r.at("그냥.txt"), r.at("옮김.txt")); r.put("옮김.txt", `${body("나")}끝\n`); await r.g("mv", "Readme.md", "README.md");
    const moved = ["renamed Readme.md → README.md", "renamed 옛 이름.txt → 새 이름.txt", "renamed 그냥.txt → 옮김.txt"], after = files(); expect((await shown(r.dir)).sort()).toEqual([...moved].sort());
    const run = await act(to, r.dir, { do: "discard", files: await picks(r.dir) }); expect(run).toMatchObject({ state: "done" }); expect(run.note).toBeUndefined(); expect([await shown(r.dir), files()]).toEqual([[], before]);
    const back = await act(to, r.dir, { do: "restore", discard: run.id }); expect(back.note).toBeUndefined(); expect(files()).toEqual(after); expect(r.read("옮김.txt")).toBe(`${body("나")}끝\n`); expect(r.read("README.md")).toBe(body("다"));
  }, SLOW);

  test.concurrent("첫 커밋 전에는 모두 새 파일이다", async () => {
    const r = await fresh(), to = service(); r.put("a.txt", "1\n"); await r.g("add", "a.txt"); r.put("a.txt", "2\n"); r.put("b.txt", "b\n");
    const run = await act(to, r.dir, { do: "discard", files: await picks(r.dir) }); expect(run).toMatchObject({ state: "done" }); expect(run.note).toBeUndefined(); expect([await shown(r.dir), existsSync(r.at("a.txt")), existsSync(r.at("b.txt")), await r.g("ls-files")]).toEqual([[], false, false, ""]);
    await act(to, r.dir, { do: "restore", discard: run.id }); expect([r.read("a.txt"), r.read("b.txt")]).toEqual(["2\n", "b\n"]);
  }, SLOW);

  test.concurrent("스태시를 꺼내다 난 충돌도 지금 커밋으로 되돌린다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n", b: "1\n" }); r.put("a", "내 것\n"); r.put("b", "내 것\n"); await r.g("stash"); rmSync(r.at("b")); await r.commit("둘째", { a: "둘째\n" });
    expect(await r.fail("stash", "pop")).toBe("GIT_CONFLICT"); expect(await shown(r.dir)).toEqual(["conflict a", "conflict b"]); const conflicted = r.read("a");
    const run = await act(to, r.dir, { do: "discard", files: await picks(r.dir) }); expect(run).toMatchObject({ state: "done" }); expect(run.note).toBeUndefined(); expect([r.read("a"), existsSync(r.at("b")), await shown(r.dir)]).toEqual(["둘째\n", false, []]);
    await act(to, r.dir, { do: "restore", discard: run.id }); expect([r.read("a"), r.read("b")]).toEqual([conflicted, "내 것\n"]);
  }, SLOW);

  test.concurrent("볼 때와 달라졌으면 아무것도 되돌리지 않고, 되돌린 뒤에 바뀐 파일은 덮지 않는다", async () => {
    const r = await fresh(), to = service(); await r.commit("처음", { a: "1\n", b: "1\n", c: "1\n" }); for (const file of ["a", "b"]) r.put(file, "고침\n");
    const files = await picks(r.dir), all = () => ["a", "b", "c"].map(r.read), mine = all();
    expect(await act(to, r.dir, { do: "discard", files: [files[0]!, { ...files[1]!, stamp: "3-3" }] })).toMatchObject({ state: "failed", error: { code: "GIT_CHANGED", files: ["b"] } });
    expect(await act(to, r.dir, { do: "discard", files: [files[0]!, { file: "c", stamp: "2-2" }] })).toMatchObject({ error: { code: "GIT_CHANGED", files: ["c"] } });
    expect(await act(to, r.dir, { do: "discard", files: [files[0]!, { ...files[1]!, lines: { digest: "다른 글", ranges: [{ from: 0, fromCount: 1, to: 0, toCount: 1 }] } }] })).toMatchObject({ error: { code: "GIT_CHANGED", files: ["b"] } }); expect(all()).toEqual(mine);
    const run = await act(to, r.dir, { do: "discard", files }); expect(all()).toEqual(["1\n", "1\n", "1\n"]); r.put("b", "그 뒤에 고침\n");
    const back = await act(to, r.dir, { do: "restore", discard: run.id }); expect(back.state).toBe("done"); expect(back.note).toContain(": b"); expect(all()).toEqual(["고침\n", "그 뒤에 고침\n", "1\n"]);
    // 기록은 그 저장소와 켜져 있는 Relay의 것이다.
    const other = await fresh(); for (const [at, how] of [[other.dir, to], [r.dir, service()]] as const) expect(await act(how, at, { do: "restore", discard: run.id })).toMatchObject({ state: "failed", error: { code: "GIT_GONE" } });
  }, SLOW);

  test.concurrent("하위 모듈과 안에 든 저장소는 두고, 휴지통으로 못 옮긴 파일을 알린다", async () => {
    const [r, inner] = await Promise.all([fresh(), fresh()]); await inner.commit("속", { x: "1\n" }); await r.commit("처음", { a: "1\n" });
    await r.g("-c", "protocol.file.allow=always", "submodule", "add", "-q", inner.dir, "모듈"); await r.g("commit", "-qm", "모듈"); writeFileSync(path.join(r.dir, "모듈", "x"), "2\n"); mkdirSync(r.at("안")); await r.g("init", "-q", "안"); writeFileSync(path.join(r.dir, "안", "y"), "y\n");
    const to = service({ discards: new Discards((targets) => ({ recycled: true, failed: targets.map((at) => ({ path: at, message: "막힘" })) })) }), files = await picks(r.dir); expect(files.map(({ file }) => file).sort()).toEqual(["모듈", "안"].sort());
    for (const pick of files) expect(await act(to, r.dir, { do: "discard", files: [pick] })).toMatchObject({ state: "failed", error: { code: "INVALID_ARGUMENT" } });
    r.put("새것", "n\n"); await r.g("add", "새것"); const run = await act(to, r.dir, { do: "discard", files: await picks(r.dir, "새것") });
    expect(run).toMatchObject({ state: "done", error: null }); expect(run.note).toContain(": 새것"); expect(run.discard).toBeUndefined(); expect(r.read("새것")).toBe("n\n"); expect(await shown(r.dir)).toContain("untracked 새것");
  }, SLOW);
});
