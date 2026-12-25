import { afterAll, describe, expect, test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serveGit } from "../src/vcs/api";
import { Discards } from "../src/vcs/discard";
import { gitText } from "../src/vcs/git";
import { ensureWritable } from "../src/vcs/guard";
import { repoOf, stateOf } from "../src/vcs/repo";
import { cleanUp, desk, ended, folder, fresh, SLOW, type Desk } from "./vcs-helpers";

/* 맨 git이 내용을 잃거나, 반만 하고도 끝났다고 하는 자리. 시작하기 전에 알아보고 멈추는지, 지워진 것을 되살릴 수 있게 남기는지, 한 일을 있는 그대로 알리는지 본다. */
afterAll(cleanUp);
const WIN = process.platform === "win32", DONE = { state: "done", error: null };
const failed = (code: string, ...files: string[]) => ({ state: "failed", error: { code, ...(files.length ? { files } : {}) } });
const hook = ({ r }: Desk, name: string, body: string) => { const at = r.at(`.git/hooks/${name}`); mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, `#!/bin/sh\n${body}\n`); chmodSync(at, 0o755); };
const subjects = async ({ r }: Desk, ...from: string[]) => (await r.g("log", "--format=%s", ...from)).trim().split("\n");
const tip = async ({ r }: Desk, name: string) => (await r.g("rev-parse", name)).trim();
const doing = async ({ r }: Desk) => stateOf(await repoOf(r.dir));
const until = async (ready: () => unknown) => { while (!ready()) await Bun.sleep(20); };

const kernel = WIN ? dlopen("kernel32.dll", { CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u64], returns: FFIType.i64 }, CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 }, DeleteFileW: { args: [FFIType.ptr], returns: FFIType.i32 } }).symbols : null;
const wide = (at: string) => Buffer.from(`${at}\0`, "utf16le");
/** 다른 프로그램처럼 파일을 연다(create면 새로 만든다). 엑셀처럼 읽기만 함께 허락해, 놓을 때까지 아무도 지우거나 고칠 수 없다. alone이면 읽지도 못하게 혼자 쥔다. */
function hold(at: string, { create = false, alone = false } = {}): () => void {
  const held = kernel!.CreateFileW(wide(at), 0x8000_0000, alone ? 0 : 1, null, create ? 1 : 3, 0, 0n);
  expect(held).not.toBe(-1n);
  return () => void kernel!.CloseHandle(held);
}

describe.skipIf(!WIN)("다른 프로그램이 쓰고 있는 파일과 긴 경로 (Windows)", () => {
  const LOCKED = failed("GIT_LOCKED", "문서.xlsx");
  /** 기능 브랜치가 문서.xlsx와 b를 고친 저장소 */
  const two = async () => { const s = await desk({ "문서.xlsx": "처음\n", b: "1\n", c: "1\n" }); await s.r.g("switch", "-qc", "기능"); await s.r.commit("기능", { "문서.xlsx": "기능\n", b: "기능\n" }); await s.r.g("switch", "-q", "main"); return s; };

  test.concurrent("그 파일을 바꿔야 하는 일은 시작하지 않고, 놓으면 된다", async () => {
    const s = await two(), first = await s.head(), free = hold(s.r.at("문서.xlsx"));
    try {
      for (const action of [{ do: "switch", branch: "기능" }, { do: "merge", branch: "기능" }]) expect(await s.run(action)).toMatchObject(LOCKED);
      expect([await s.head(), await s.branch(), await s.list()]).toEqual([first, "main", []]);
      const mine = await s.r.commit("내 것", { d: "1\n" });
      for (const action of [{ do: "merge", branch: "기능" }, { do: "rebase", branch: "기능" }, { do: "cherry-pick", commits: [await tip(s, "기능")] }]) expect(await s.run(action)).toMatchObject(LOCKED);
      expect([await s.head(), await s.list(), await doing(s)]).toEqual([mine, [], null]);
      // 상관없는 파일은 그대로 커밋한다.
      s.r.put("c", "2\n"); expect(await s.commit(await s.picks("c"))).toMatchObject(DONE);
    } finally { free(); }
    expect(await s.run({ do: "merge", branch: "기능" })).toMatchObject(DONE); expect(s.r.read("문서.xlsx")).toBe("기능\n");
  }, SLOW);

  test.concurrent("읽기까지 막힌 파일은 비교와 커밋에서 모두 이름을 알리고, 빼면 나머지를 커밋한다", async () => {
    // 엑셀은 문서를 여는 동안 그 옆에 만든 `~$이름`을 혼자 쥔다.
    const s = await desk({ "보고서.txt": "처음\n", b: "1\n" }), first = await s.head(), stuck = ["보고서.txt", "~$보고서.xlsx"];
    for (const file of [...stuck, "b"]) s.r.put(file, "고침\n");
    const free = stuck.map((file) => hold(s.r.at(file), { alone: true })), kept = ["modified 보고서.txt", "untracked ~$보고서.xlsx"];
    try {
      await expect(s.get("content", { file: "보고서.txt", before: first, after: "work" })).rejects.toMatchObject({ code: "GIT_LOCKED", details: { files: ["보고서.txt"] } });
      const { state, error } = await s.commit(await s.picks()); expect([state, error?.code, [...error?.files ?? []].sort(), await s.head()]).toEqual(["failed", "GIT_LOCKED", [...stuck].sort(), first]);
      expect(await s.commit(await s.picks("b"))).toMatchObject(DONE); expect([await s.tree(), await s.list()]).toEqual([["b", "보고서.txt"], kept]);
      for (const action of [{ do: "stash", message: "", untracked: true }, { do: "discard", files: await s.picks(...stuck) }]) expect(await s.run(action)).toMatchObject(failed("GIT_LOCKED"));
      expect(await s.list()).toEqual(kept);
    } finally { for (const one of free) one(); }
    expect(await s.commit(await s.picks())).toMatchObject(DONE); expect(await s.list()).toEqual([]);
  }, SLOW);

  test.concurrent("고치던 파일을 잡고 있으면 되돌리기·스태시·그만두기도 시작하지 않는다. 연 채로 커밋할 수는 있다", async () => {
    const s = await two(), at = s.r.at("문서.xlsx"), held = async (work: () => Promise<void>) => { const free = hold(at); try { await work(); } finally { free(); } }; s.r.put("문서.xlsx", "고침\n"); s.r.put("b", "고침\n");
    await held(async () => {
      expect(await s.discard("문서.xlsx", "b")).toMatchObject(LOCKED); expect(await s.run({ do: "stash", message: "", untracked: false })).toMatchObject(LOCKED);
      expect([s.r.read("문서.xlsx"), s.r.read("b"), await s.r.g("stash", "list")]).toEqual(["고침\n", "고침\n", ""]);
    });
    const { commit: stash } = await s.run({ do: "stash", message: "", untracked: false });
    await held(async () => { expect(await s.run({ do: "stash-apply", stash })).toMatchObject(LOCKED); expect([await s.list(), await tip(s, "stash")]).toEqual([[], stash!]); });
    expect(await s.run({ do: "stash-apply", stash })).toMatchObject(DONE); expect(s.r.read("문서.xlsx")).toBe("고침\n");
    await held(async () => { expect(await s.commit(await s.picks())).toMatchObject(DONE); expect(await s.r.g("show", "HEAD:문서.xlsx")).toBe("고침\n"); });
    await s.r.g("reset", "-q", "--hard", "HEAD~1"); await s.r.commit("b를 다르게", { b: "내 것\n" }); expect((await s.run({ do: "merge", branch: "기능" })).error).toMatchObject({ code: "GIT_CONFLICT" });
    await held(async () => { expect(await s.run({ do: "abort", state: "merge" })).toMatchObject(LOCKED); expect([await doing(s), s.r.read("문서.xlsx")]).toEqual(["merge", "기능\n"]); });
    expect(await s.run({ do: "abort", state: "merge" })).toMatchObject(DONE); expect([await doing(s), s.r.read("문서.xlsx"), await s.list()]).toEqual([null, "처음\n", []]);
  }, SLOW);

  test.concurrent("만들 수 없게 긴 경로가 있으면 옮기지 않는다. 긴 경로를 켠 저장소는 막지 않는다", async () => {
    const s = await desk({ a: "1\n" }), long = `${"긴-폴더-이름-".repeat(8)}/${"또-다른-폴더-".repeat(8)}/${"component-".repeat(12)}.tsx`, env = { GIT_INDEX_FILE: s.r.at(".git/tmp-index") };
    // 작업 폴더에 만들지 않고 색인으로만 커밋한다. 맥이나 리눅스에서 일하는 동료가 보낸 브랜치와 같다.
    const blob = (await gitText(s.r.dir, ["hash-object", "-w", "--stdin"], { input: "동료의 글\n" })).trim(); await gitText(s.r.dir, ["read-tree", "HEAD"], { env }); await gitText(s.r.dir, ["update-index", "-z", "--index-info"], { env, input: `100644 ${blob}\t${long}\0` });
    await s.r.g("branch", "동료", (await s.r.g("commit-tree", (await gitText(s.r.dir, ["write-tree"], { env })).trim(), "-p", "HEAD", "-m", "동료의 커밋")).trim());
    expect(await s.run({ do: "switch", branch: "동료" })).toMatchObject(failed("GIT_LONG_PATH", long)); expect([await s.branch(), await s.list()]).toEqual(["main", []]);
    await s.r.g("config", "core.longpaths", "true"); await ensureWritable(await repoOf(s.r.dir), [long], [long]);
  }, SLOW);

  test.concurrent("Windows가 장치로 보는 이름의 파일은 커밋과 스태시에서 까닭을 알린다. 나머지는 된다", async () => {
    const s = await desk({ a: "1\n" }), raw = `\\\\?\\${s.r.at("nul")}`; s.r.put("a", "2\n"); hold(raw, { create: true })();
    try {
      const all = await s.picks(); expect(all.map(({ file }) => file).sort()).toEqual(["a", "nul"]);
      expect(await s.commit(all)).toMatchObject(failed("INVALID_ARGUMENT")); expect((await s.run({ do: "stash", message: "", untracked: true })).error!.message).toContain(": nul"); expect(s.r.read("a")).toBe("2\n");
      expect(await s.commit(all.filter(({ file }) => file === "a"))).toMatchObject(DONE);
    } finally { kernel!.DeleteFileW(wide(raw)); }
  }, SLOW);

  test.concurrent("다른 곳을 가리키는 폴더(정션) 안의 파일은 되돌리지 않는다. 밖의 파일은 그대로다", async () => {
    const outside = folder(), s = await desk({ a: "1\n" }), link = s.r.at("자료"); writeFileSync(path.join(outside, "원본.txt"), "저장소 밖의 글\n"); symlinkSync(outside, link, "junction");
    try {
      expect(await s.list()).toEqual(["untracked 자료/원본.txt"]); expect(await s.discard()).toMatchObject(failed("INVALID_ARGUMENT"));
      expect(readFileSync(path.join(outside, "원본.txt"), "utf8")).toBe("저장소 밖의 글\n");
    } finally { rmdirSync(link); }
  }, SLOW);
});

describe("덮이거나 사라지면 안 되는 것", () => {
  test.concurrent("무시하는 파일이 덮이게 되면 시작하지 않는다", async () => {
    // 옛 브랜치는 .env를 추적하고, main은 무시한다.
    const s = await desk({ a: "1\n" }); await s.r.g("switch", "-qc", "옛"); const old = await s.r.commit(".env를 올림", { ".env": "보기 값\n" }); await s.r.g("switch", "-q", "main"); await s.r.commit("무시", { ".gitignore": ".env\n" }); s.r.put(".env", "나만 아는 값\n"); await s.r.g("branch", "-q", "--set-upstream-to=옛"); const was = await s.head();
    for (const action of [{ do: "switch", branch: "옛" }, { do: "merge", branch: "옛" }, { do: "rebase", branch: "옛" }, { do: "cherry-pick", commits: [old] }, { do: "pull", how: "merge" }, { do: "pull", how: "rebase" }]) expect(await s.run(action)).toMatchObject(failed("GIT_IGNORED", ".env"));
    expect([await s.head(), s.r.read(".env"), await doing(s)]).toEqual([was, "나만 아는 값\n", null]);
  }, SLOW);

  test.concurrent("스태시에 든 새 파일이 이미 있으면 하나도 꺼내지 않는다. 하던 일이 있으면 스태시를 쓰지 않는다", async () => {
    const s = await desk({ a: "1\n" }); s.r.put("a", "고침\n"); s.r.put("새것", "넣은 글\n"); const { commit: stash } = await s.run({ do: "stash", message: "", untracked: true }); s.r.put("새것", "다시 만든 글\n");
    expect(await s.run({ do: "stash-apply", stash })).toMatchObject(failed("GIT_DIRTY", "새것")); expect([s.r.read("a"), s.r.read("새것"), await tip(s, "stash")]).toEqual(["1\n", "다시 만든 글\n", stash!]);
    rmSync(s.r.at("새것")); await s.r.g("switch", "-qc", "기능"); await s.r.commit("남", { a: "남\n" }); await s.r.g("switch", "-q", "main"); await s.r.commit("나", { a: "나\n" }); await s.run({ do: "merge", branch: "기능" }); expect(await doing(s)).toBe("merge");
    for (const action of [{ do: "stash", message: "", untracked: true }, { do: "stash-apply", stash }]) { const run = await s.run(action); expect(run).toMatchObject(failed("GIT_CONFLICT")); expect(run.output).toBe(""); }
    expect(await doing(s)).toBe("merge");
  }, SLOW);

  test.concurrent("하위 모듈이 있는 브랜치를 오간다", async () => {
    const sub = await fresh(), s = await desk({ a: "1\n" }); await sub.commit("모듈의 일", { s: "1\n" }); await s.r.g("branch", "모듈-없음"); await s.r.g("-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "모듈"); await s.r.g("commit", "-qm", "모듈");
    for (const branch of ["모듈-없음", "main"]) { const run = await s.run({ do: "switch", branch }); expect(run).toMatchObject(DONE); expect(run.note).toBeUndefined(); }
    expect(s.r.read("모듈/s").trim()).toBe("1");
  }, SLOW);

  test.skipIf(process.platform === "linux").concurrent("대소문자만 다른 브랜치는 만들지 않는다. 있는 브랜치의 대소문자를 바꾸는 것은 된다", async () => {
    const s = await desk({ a: "1\n" }), start = await s.head(); await s.r.g("branch", "Team/a"); await s.r.g("switch", "-qc", "feature"); const mine = await s.r.commit("아직 안 보낸 일", { a: "2\n" }); await s.r.g("switch", "-q", "main"); await s.r.g("pack-refs", "--all");
    for (const action of [{ do: "branch", branch: "Feature", start }, { do: "switch", branch: "FEATURE", start }, { do: "branch-rename", branch: "main", name: "Feature" }, { do: "branch", branch: "team/b", start }]) expect(await s.run(action)).toMatchObject(failed("GIT_EXISTS"));
    expect([await tip(s, "refs/heads/feature"), await s.branch()]).toEqual([mine, "main"]);
    expect(await s.run({ do: "branch", branch: "Team/b", start })).toMatchObject(DONE); expect(await s.run({ do: "branch-rename", branch: "feature", name: "Feature" })).toMatchObject(DONE); expect(await tip(s, "refs/heads/Feature")).toBe(mine);
  }, SLOW);

  test.concurrent("보냈던 내 커밋을 남이 원격에서 지웠어도, 다시 얹으며 가져오면 남는다", async () => {
    const remote = folder(), far = (...args: string[]) => gitText(remote, args, { long: true }); await far("init", "-q", "--bare", "-b", "main"); const s = await desk({ a: "1\n" }), start = await s.head(); await s.r.g("remote", "add", "origin", remote.replaceAll("\\", "/")); await s.r.g("push", "-qu", "origin", "main");
    await s.r.commit("보낸 일", { b: "1\n" }); await s.r.g("push", "-q"); await s.r.commit("아직 안 보낸 일", { c: "1\n" });
    const other = (await s.r.g("commit-tree", `${start}^{tree}`, "-p", start, "-m", "남의 일")).trim(); await s.r.g("push", "-qf", "origin", `${other}:refs/heads/main`); await s.r.g("update-ref", "refs/remotes/origin/main", "HEAD~1");
    expect(await s.run({ do: "pull", how: "rebase" })).toMatchObject(DONE); expect(await subjects(s)).toEqual(["아직 안 보낸 일", "보낸 일", "남의 일", "처음"]);
  }, SLOW);

  test.concurrent("원격의 참조를 그대로 옮겨 받는 저장소에서는 새로 확인해도 내 브랜치와 스태시를 지우지 않는다", async () => {
    const remote = folder(), far = (...args: string[]) => gitText(remote, args, { long: true }); await far("init", "-q", "--bare", "-b", "main"); const s = await desk({ a: "1\n" }); await s.r.g("remote", "add", "origin", remote.replaceAll("\\", "/")); await s.r.g("push", "-q", "origin", "main");
    await s.r.g("switch", "-qc", "안-보낸-일감"); s.r.put("a", "치워 둔 글\n"); await s.r.g("stash", "push", "-q"); const stash = await tip(s, "stash"); await s.r.g("config", "remote.origin.fetch", "+refs/*:refs/*");
    expect(await s.run({ do: "fetch" })).toMatchObject(DONE); expect([await s.branch(), await tip(s, "refs/stash"), await subjects(s, "안-보낸-일감")]).toEqual(["안-보낸-일감", stash, ["처음"]]);
  }, SLOW);

  test.concurrent("옮긴 뒤에 도는 훅이 실패해도 옮긴 것으로 알리고 까닭을 적는다", async () => {
    const s = await desk({ a: "1\n" }); await s.r.g("branch", "옆"); hook(s, "post-checkout", "echo 'git-lfs가 없습니다' >&2; exit 2");
    for (const action of [{ do: "switch", branch: "옆" }, { do: "switch", branch: "새로", start: await s.head() }]) { const run = await s.run(action); expect(run).toMatchObject(DONE); expect(run.note).toContain("post-checkout"); expect(run.output).toContain("git-lfs가 없습니다"); expect(await s.branch()).toBe(action.branch); }
  }, SLOW);
});

describe("커밋과 훅", () => {
  test.concurrent("커밋한 뒤에 도는 훅이 커밋을 더 만들거나 브랜치를 옮겨도 그대로 둔다", async () => {
    const once = "[ -f .git/once ] && exit 0\ntouch .git/once\nunset GIT_INDEX_FILE\n";
    for (const amend of [false, true]) {
      const s = await desk({ a: "1\n", v: "1\n" }); await s.r.commit("둘째", { a: "2\n" }); hook(s, "post-commit", `${once}echo 2 > v\ngit commit -q --no-verify -m '훅이 만든 커밋' -- v`); s.r.put("a", "내가 고침\n");
      const run = await s.commit(await s.picks("a"), { amend, message: "내 커밋" }); expect(run).toMatchObject(DONE); expect(run.note).toBeUndefined();
      expect([await subjects(s), await s.list(), await tip(s, "HEAD~1")]).toEqual([["훅이 만든 커밋", "내 커밋", ...(amend ? [] : ["둘째"]), "처음"], [], run.commit!]);
    }
    const s = await desk({ a: "1\n" }); await s.r.g("switch", "-qc", "기능"); await s.r.commit("기능 하나", { f: "1\n" }); const theirs = await s.r.commit("기능 둘", { f: "2\n" }); await s.r.g("switch", "-q", "main"); hook(s, "post-commit", `${once}git reset -q --hard\ngit switch -q 기능`); s.r.put("a", "내가 고침\n");
    expect(await s.commit(await s.picks("a"), { message: "내 커밋" })).toMatchObject(DONE); expect([await tip(s, "기능"), await subjects(s, "main")]).toEqual([theirs, ["내 커밋", "처음"]]);
  }, SLOW);

  test.concurrent("커밋이 만들어진 뒤에 멈추면 커밋했다고 알리고, 다음 커밋이 그것을 되돌리지 않는다", async () => {
    const s = await desk({ a: "1\n", b: "1\n" }), before = readFileSync(s.r.at(".git/refs/heads/main"), "utf8"); hook(s, "post-commit", "sleep 30"); s.r.put("a", "커밋한 글\n");
    const run = await s.begin({ do: "commit", message: "내 커밋", amend: false, head: await s.head(), files: await s.picks("a"), push: false }); await until(() => readFileSync(s.r.at(".git/refs/heads/main"), "utf8") !== before); await s.stop(run); await ended(run);
    expect(run).toMatchObject({ ...DONE, commit: await s.head() }); expect(run.note).toContain("멈추기 전에 커밋이 만들어졌습니다"); expect(await s.list()).toEqual([]);
    rmSync(s.r.at(".git/hooks/post-commit")); s.r.put("b", "2\n"); await s.r.g("add", "b"); await s.r.g("commit", "-qm", "b만"); expect(await s.r.g("show", "HEAD:a")).toBe("커밋한 글\n");
  }, SLOW);

  test.concurrent("훅이 부른 도구가 치워 둔 채로 멈추면, 고르지 않은 변경을 되살릴 수 있다", async () => {
    // pre-commit 도구가 하는 차례다: 스테이징하지 않은 변경을 떠 두고 치운 뒤 검사하고, 끝나면 도로 붙인다. 멈추면 붙이지 못한다.
    const s = await desk({ a: "1\n", b: "1\n", c: "1\n" }); hook(s, "pre-commit", "git checkout -- .\ntouch .git/running\nsleep 30"); s.r.put("a", "고른 글\n"); s.r.put("b", "고르지 않은 하루치 일\n"); s.r.put("c", "고르지 않은 둘째\n"); const was = await s.head();
    const run = await s.begin({ do: "commit", message: "a만", amend: false, head: was, files: await s.picks("a"), push: false }); await until(() => existsSync(s.r.at(".git/running"))); expect(s.r.read("b")).toBe("1\n"); await s.stop(run); await ended(run);
    expect(run).toMatchObject({ state: "cancelled", discard: run.id }); expect(run.note).toMatch(/돌아오지 않았습니다: (?:b, c|c, b)$/); expect(await s.head()).toBe(was);
    expect(await s.run({ do: "restore", discard: run.id })).toMatchObject(DONE); expect([s.r.read("a"), s.r.read("b"), s.r.read("c")]).toEqual(["고른 글\n", "고르지 않은 하루치 일\n", "고르지 않은 둘째\n"]);
  }, SLOW);

  test.concurrent("고른 뒤에 바뀐 글은 커밋하지 않는다. 다른 git이 색인을 잡고 있으면 시작하지 않는다", async () => {
    const s = await desk({ a: "1\n", ".gitattributes": "a filter=late\n" }); const was = await s.head(); s.r.put("a", "화면에서 본 글\n"); const files = await s.picks("a");
    // 확인을 마치고 올리는 사이에 다른 프로그램이 저장한 것과 같다.
    await s.r.g("config", "filter.late.clean", "cat; printf '보지 못한 글\\n' > a"); expect(await s.commit(files)).toMatchObject(failed("GIT_CHANGED", "a")); expect(await s.head()).toBe(was);
    await s.r.g("config", "--unset", "filter.late.clean"); s.r.put(".git/index.lock", ""); expect(await s.commit(await s.picks("a"))).toMatchObject(failed("GIT_BUSY")); expect(await s.head()).toBe(was);
    rmSync(s.r.at(".git/index.lock")); expect(await s.commit(await s.picks("a"))).toMatchObject(DONE);
  }, SLOW);
});

describe("하던 일을 그만두거나 잇는다", () => {
  /** main과 기능이 a에서 부딪친다. other는 어느 쪽도 고치지 않는다. */
  const clash = async (state: "merge" | "cherry-pick" | "rebase") => {
    const s = await desk({ a: "1\n2\n3\n", other: "본래\n" }); await s.r.g("switch", "-qc", "기능"); const theirs = await s.r.commit("기능의 일", { a: "1\n남\n3\n" }); await s.r.g("switch", "-q", "main"); const mine = await s.r.commit("나의 일", { a: "1\n나\n3\n" });
    expect((await s.run(state === "cherry-pick" ? { do: state, commits: [theirs] } : { do: state, branch: "기능" })).error).toMatchObject({ code: "GIT_CONFLICT" }); return { s, mine, theirs };
  };
  const solve = async (s: Desk, how: "mine" | "theirs") => s.run({ do: "resolve", file: "a", stamp: (await s.picks("a"))[0]!.stamp, how });

  test.concurrent("함께 지워진 상관없는 변경을 되살릴 수 있다. 풀던 글은 해시만 적는다", async () => {
    for (const [state, how] of [["merge", "abort"], ["cherry-pick", "skip"], ["rebase", "abort"]] as const) {
      const { s, mine } = await clash(state); s.r.put("a", "풀던 글\n"); s.r.put("other", "멈춘 동안 고침\n"); s.r.put("새 메모", "멈춘 동안 만듦\n"); await s.r.g("add", "other", "새 메모"); s.r.put("other", "멈춘 동안 고침\n또 고침\n");
      const run = await s.run({ do: how, state }); expect(run).toMatchObject({ ...DONE, discard: run.id }); expect(run.note).toContain("other"); expect([await s.head(), await doing(s), s.r.read("a"), s.r.read("other")]).toEqual([mine, null, "1\n나\n3\n", "본래\n"]);
      const [, id] = /^a ← (\w+)$/m.exec(run.output)!; expect(await s.r.g("cat-file", "blob", id!)).toBe("풀던 글\n");
      expect(await s.run({ do: "restore", discard: run.id })).toMatchObject(DONE); expect([s.r.read("other"), s.r.read("새 메모"), s.r.read("a")]).toEqual(["멈춘 동안 고침\n또 고침\n", "멈춘 동안 만듦\n", "1\n나\n3\n"]);
    }
  }, SLOW);

  test.concurrent("스테이징하지 않은 상관없는 변경은 그대로 남는다. 이어 가면 함께 들어간 파일을 알린다", async () => {
    const one = await clash("merge"); one.s.r.put("other", "멈춘 동안 고침\n"); const quit = await one.s.run({ do: "abort", state: "merge" }); expect(quit).toMatchObject(DONE); expect([quit.note, quit.discard, one.s.r.read("other")]).toEqual([undefined, undefined, "멈춘 동안 고침\n"]);
    const { s } = await clash("merge"); await solve(s, "mine"); s.r.put("other", "멈춘 동안 고침\n"); await s.r.g("add", "other"); s.r.put("새 메모", "그냥 둔 것\n");
    const run = await s.run({ do: "continue", state: "merge" }); expect(run).toMatchObject(DONE); expect(run.note).toBe("멈춘 동안 고친 다른 파일도 커밋에 들어갔습니다: other"); expect(await s.list()).toEqual(["untracked 새 메모"]);
  }, SLOW);

  test.concurrent("멈춘 뒤에 따로 커밋했으면, 그만둬도 시작하기 전으로 돌아가지 않았다고 알린다", async () => {
    const s = await desk({ a: "1\n", b: "1\n" }); await s.r.g("switch", "-qc", "기능"); const one = await s.r.commit("하나", { b: "2\n" }), two = await s.r.commit("둘", { a: "남\n" }), three = await s.r.commit("셋", { c: "3\n" }); await s.r.g("switch", "-q", "main"); await s.r.commit("나의 일", { a: "나\n" });
    await s.run({ do: "cherry-pick", commits: [one, two, three] }); s.r.put("a", "합침\n"); await s.r.g("commit", "-qam", "터미널에서 푼 커밋"); expect(await doing(s)).toBe("cherry-pick");
    const run = await s.run({ do: "abort", state: "cherry-pick" }); expect(run).toMatchObject(DONE); expect(run.note).toContain("돌아가지는 않았습니다"); expect((await subjects(s))[0]).toBe("터미널에서 푼 커밋");
  }, SLOW);

  test.concurrent("이미 들어 있는 커밋은 고치던 다른 파일이 있어도 건너뛴다", async () => {
    const s = await desk({ a: "1\n", b: "1\n", other: "1\n" }); await s.r.g("switch", "-qc", "기능"); const one = await s.r.commit("하나", { a: "2\n" }), two = await s.r.commit("둘", { b: "2\n" }); await s.r.g("switch", "-q", "main"); await s.r.commit("먼저", { a: "2\n" }); s.r.put("other", "고치는 중\n");
    const run = await s.run({ do: "cherry-pick", commits: [one, two] }); expect(run).toMatchObject({ ...DONE, count: 1 }); expect(run.note).toContain("건너뛰었습니다"); expect([await subjects(s), s.r.read("other"), await doing(s)]).toEqual([["둘", "먼저", "처음"], "고치는 중\n", null]);
  }, SLOW);
});

describe("되돌리는 사이", () => {
  test.concurrent("다른 프로그램이 저장한 파일은 덮지 않고 그렇게 알린다. 되살리는 사이도 같다", async () => {
    let late: (() => void) | null = null; const bin = (targets: string[]) => { for (const at of targets) rmSync(at, { force: true }); late?.(); late = null; return { recycled: true, failed: [] }; };
    const s = await desk({ a: "처음\n", b: "처음\n", c: "처음\n" }, { discards: new Discards(bin) }); s.r.put("a", "고침\n"); s.r.put("b", "고침\n"); s.r.put("새것", "새 글\n"); late = () => s.r.put("a", "방금 저장한 글\n");
    const run = await s.discard(); expect(run).toMatchObject({ ...DONE, discard: run.id }); expect(run.note).toContain("그대로 두었습니다: a"); expect([s.r.read("a"), s.r.read("b"), existsSync(s.r.at("새것"))]).toEqual(["방금 저장한 글\n", "처음\n", false]);
    s.r.put("b", "그 뒤에 고친 글\n"); const back = await s.run({ do: "restore", discard: run.id }); expect(back).toMatchObject(DONE); expect(back.note).toContain(": b"); expect([s.r.read("a"), s.r.read("b"), s.r.read("새것")]).toEqual(["방금 저장한 글\n", "그 뒤에 고친 글\n", "새 글\n"]);
    // 그 파일을 치우고 다시 누르면 남은 것도 되살린다.
    rmSync(s.r.at("b")); expect((await s.run({ do: "restore", discard: run.id })).note).toBeUndefined(); expect(s.r.read("b")).toBe("고침\n");
  }, SLOW);

  test.concurrent("추적하던 링크를 파일로 바꾼 것을 되돌리고 되살려도, 링크가 가리키는 파일은 그대로다", async () => {
    const s = await desk({ "원본.md": "지침\n" }); await s.r.g("config", "core.symlinks", "true");
    // Windows에서는 개발자 모드여야 링크를 만들 수 있다.
    try { symlinkSync("원본.md", s.r.at("링크.md"), "file"); } catch { return; }
    await s.r.g("add", "-A"); await s.r.g("commit", "-qm", "링크"); s.r.put("원본.md", "지침\n커밋하지 않은 지침\n"); rmSync(s.r.at("링크.md")); s.r.put("링크.md", "따로 쓴 글\n");
    const run = await s.discard("링크.md"); expect(run).toMatchObject(DONE); expect(lstatSync(s.r.at("링크.md")).isSymbolicLink()).toBe(true);
    expect(await s.run({ do: "restore", discard: run.id })).toMatchObject(DONE); expect([lstatSync(s.r.at("링크.md")).isSymbolicLink(), s.r.read("링크.md"), s.r.read("원본.md")]).toEqual([false, "따로 쓴 글\n", "지침\n커밋하지 않은 지침\n"]);
  }, SLOW);
});

test.concurrent("보통 폴더 안에 저장소의 속처럼 꾸민 폴더는 열지 않는다. 거기 적힌 명령도 돌지 않는다", async () => {
  // 받은 저장소에 보통 파일로 들어 있을 수 있다. git은 .git이 없어도 이런 폴더를 저장소로 본다.
  const s = await desk({ a: "1\n" }), at = s.r.at("문서"); mkdirSync(at); await gitText(at, ["init", "-q", "--bare", "."], { long: true });
  writeFileSync(path.join(at, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = .\n\tfsmonitor = touch 돌았음\n");
  for (const [name, query] of Object.entries<Record<string, string>>({ status: {}, log: { max: "10" } })) await expect(serveGit(s.to, "GET", `/api/v1/git/${name}`, { path: at, ...query }, null, null)).rejects.toMatchObject({ code: "GIT_NOT_REPO", httpStatus: 404 });
  expect(readdirSync(s.r.dir, { recursive: true }).map(String).filter((name) => name.includes("돌았음"))).toEqual([]);
}, SLOW);

test.concurrent("변경 목록을 읽기만 해서는 저장소에 아무것도 적지 않고 훅도 부르지 않는다", async () => {
  const body = Array.from({ length: 30 }, (_, i) => `줄 ${i}`).join("\n"), s = await desk({ "옛 이름.md": body }), all = () => readdirSync(s.r.at(".git"), { recursive: true }).map(String).sort(); hook(s, "post-index-change", "touch .git/불림");
  rmSync(s.r.at("옛 이름.md")); s.r.put("새 이름.md", `${body}\n끝`); const before = all(); expect(await s.list()).toEqual(["renamed 옛 이름.md → 새 이름.md"]); expect(all()).toEqual(before);
}, SLOW);
