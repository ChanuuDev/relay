import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { GitContent, GitSide, GitTurn, NativeBot, RelayError } from "@relay/core";
import type { BotRun } from "../src/bots/native/store";
import { serveGit, type GitResult } from "../src/vcs/api";
import { TurnWatch } from "../src/vcs/turns";
import { cleanUp, folder, fresh, service, SLOW } from "./vcs-helpers";

// 저장소에만 적힌 필터는 돌리지 않으므로, Git LFS를 이 PC에 설치한 것처럼 전역 설정을 준다. usual과 half는 사람이 이 PC에 둔 다른 필터다.
const kept = process.env.GIT_CONFIG_GLOBAL;
beforeAll(() => {
  const at = path.join(folder(), "gitconfig");
  writeFileSync(at, '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge --skip -- %f\n\tprocess = git-lfs filter-process --skip\n\trequired = true\n[filter "usual"]\n\tclean = tr a-z A-Z\n\trequired = true\n[filter "half"]\n\tclean = tr a-z A-Z\n\trequired = true\n'); process.env.GIT_CONFIG_GLOBAL = at;
});
afterAll(() => { if (kept === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = kept; cleanUp(); });
type Made = Awaited<ReturnType<typeof fresh>>;
const RUN = `run_${"a1".repeat(16)}`, answer = async (result: Promise<GitResult | null>) => { try { return (await result)!.status; } catch (error) { return (error as RelayError).httpStatus; } };
/** 저장소의 .git에 든 것 전부(이름과 내용). 기록이 사용자의 저장소를 건드리지 않는지 본다. */
const inner = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).flatMap((entry) => { const at = path.join(entry.parentPath, entry.name); return entry.isFile() ? [`${path.relative(dir, at)} ${Bun.hash(readFileSync(at))}`] : []; }).sort();
/** 실행기가 하듯 차례 하나를 돌린다. */
function turn(folders: string[], { level = "work", workDir }: { level?: string; workDir?: string } = {}) {
  const turns = folder(), dir = path.join(turns, RUN), to = service({ turns });
  const get = async <T>(name: string, at: string, query: Record<string, string>) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: at, ...query }, null, null) as { body: T }).body;
  return {
    turns, dir, to, begin: (watch = new TurnWatch(SLOW)) => { watch.begin(dir, { id: RUN, ...(workDir ? { scope: { workDir } } : {}) } as BotRun, { name: "조수", level, projectPaths: folders } as NativeBot); return watch; },
    /** 앞의 모습을 다 남길 때까지 기다린다. */
    ready: async () => { while (!existsSync(path.join(dir, "turn.json"))) await Bun.sleep(10); },
    read: (at: string) => get<GitTurn>("turn", at, { run: RUN }), content: (at: string, file: string) => get<GitContent>("content", at, { turn: RUN, file }),
  };
}
const text = (side: GitSide) => (side.kind === "text" ? side.text : side.kind);

describe("봇의 차례 동안 바뀐 파일", () => {
  test.concurrent("앞서 고쳐 둔 것은 빼고 그 사이에 바뀐 것만 센다. 봇이 커밋해도 같고, 저장소에는 아무것도 적지 않는다", async () => {
    const r = await fresh(), one = turn([r.dir]);
    await r.commit("처음", { "a.txt": "1\n2\n3\n", "지움 [1].txt": "지울 글\n", "옮김.txt": "가\n나\n다\n라\n마\n", "그대로.txt": "그대로\n", ".gitignore": "빌드/\n" });
    r.put("a.txt", "하던 일\n2\n3\n"); r.put("그대로.txt", "내가 고침\n"); r.put("내 새 파일", "x\n");
    // 훅이 돌면 저장소에 파일이 생긴다.
    writeFileSync(path.join(r.dir, ".git/hooks/post-index-change"), "#!/bin/sh\ntouch .git/돌았음\n", { mode: 0o755 });
    const before = inner(r.at(".git")), watch = one.begin(); await one.ready();
    expect(inner(r.at(".git"))).toEqual(before);
    r.put("a.txt", "하던 일\n2\n봇이 고침\n"); r.put("봇이 만듦.md", "새\n글\n"); unlinkSync(r.at("지움 [1].txt")); renameSync(r.at("옮김.txt"), r.at("옮긴 뒤.txt")); mkdirSync(r.at("빌드")); r.put("빌드/x", "x");
    await r.g("add", "-A"); await r.g("commit", "-qm", "봇이 커밋"); rmSync(r.at(".git/돌았음"), { force: true });
    const made = inner(r.at(".git"));
    watch.count(one.dir);
    expect(await watch.finish(one.dir)).toEqual([{ path: r.dir, files: 4, added: 3, deleted: 2 }]);
    expect(inner(r.at(".git"))).toEqual(made);
    const seen = await one.read(r.dir);
    expect(seen).toMatchObject({ bot: "조수", total: 4, added: 3, deleted: 2 }); expect(seen.endedAt).toBeGreaterThanOrEqual(seen.startedAt);
    expect(seen.files).toEqual([{ file: "a.txt", change: "modified" }, { file: "봇이 만듦.md", change: "added" }, { file: "옮긴 뒤.txt", change: "renamed", oldFile: "옮김.txt" }, { file: "지움 [1].txt", change: "deleted" }]);
    // 차례 앞의 글은 저장소에 없고 기록에만 있다. 견주는 데 쓴 나머지는 남기지 않는다.
    const { before: was, after: now, ...rest } = await one.content(r.dir, "a.txt");
    expect([text(was), text(now), rest]).toEqual(["하던 일\n2\n3\n", "하던 일\n2\n봇이 고침\n", { file: "a.txt", stamp: "", digest: "", whole: "state" }]);
    expect((await one.content(r.dir, "옮긴 뒤.txt")).oldFile).toBe("옮김.txt"); expect(text((await one.content(r.dir, "지움 [1].txt")).after)).toBe("none");
    expect([readdirSync(one.dir).sort(), readdirSync(path.join(one.dir, "0")), readdirSync(path.join(one.dir, "0/objects"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length]).toEqual([["0", "turn.json"], ["objects"], 1]);
    // 저장소를 고쳐도 그때의 모습이 남는다.
    r.put("a.txt", "또 고침\n"); expect(text((await one.content(r.dir, "a.txt")).after)).toBe("하던 일\n2\n봇이 고침\n");
  }, SLOW);

  test.concurrent("바뀐 것이 없거나, 저장소가 아니거나, 읽기만 하는 봇이면 아무것도 남기지 않는다", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" }); r.put("a", "하던 일\n");
    const same = turn([r.dir]), watch = same.begin(); await same.ready(); r.put("a", "잠깐\n"); r.put("a", "하던 일\n");
    expect(await watch.finish(same.dir)).toEqual([]); expect(existsSync(same.dir)).toBe(false);
    const plain = turn([folder()]); expect(await plain.begin().finish(plain.dir)).toEqual([]); expect(existsSync(plain.dir)).toBe(false);
    // 정한 시간 안에 남기지 못하면 기록하지 않는다. 차례를 끝내는 일도 그보다 늦추지 않는다.
    const quick = turn([r.dir]), soon = quick.begin(new TurnWatch(1)); r.put("a", "고침\n"); expect(await soon.finish(quick.dir)).toEqual([]); expect(existsSync(quick.dir)).toBe(false); r.put("a", "하던 일\n");
    const planner = turn([r.dir], { level: "read" }); expect(planner.begin().finish(planner.dir)).toBeNull();
    // 스페이스의 작업 디렉토리가 있으면 봇의 프로젝트 폴더는 보지 않는다.
    const spaced = turn([r.dir], { workDir: folder() }), own = spaced.begin(); await Bun.sleep(300); r.put("a", "다름\n"); expect(await own.finish(spaced.dir)).toEqual([]);
    expect(await answer(serveGit(same.to, "GET", "/api/v1/git/turn", { path: r.dir, run: RUN }, null, null))).toBe(404);
    for (const run of ["", "run_x", `../${RUN}`]) expect(await answer(serveGit(same.to, "GET", "/api/v1/git/turn", { path: r.dir, run }, null, null))).toBe(400);
  }, SLOW);

  test.concurrent("저장소 여럿, 첫 커밋 전의 저장소, 작업 폴더(worktree)와 하위 폴더", async () => {
    const [a, b, c] = await Promise.all([fresh(), fresh(true), fresh()]) as [Made, Made, Made], side = path.join(folder(), "곁가지");
    await a.commit("처음", { a: "1\n" }); await a.g("worktree", "add", "-q", side, "-b", "side"); mkdirSync(path.join(side, "안")); writeFileSync(path.join(side, "안", "x"), "하던 일\n"); b.put("새 저장소", "1\r\n"); await c.commit("처음", { c: "1\n" });
    const many = turn([path.join(side, "안"), b.dir, side, c.dir, "\\\\서버\\폴더"]), watch = many.begin(); await many.ready();
    writeFileSync(path.join(side, "안", "x"), "하던 일\n더\n"); a.put("a", "다른 작업 폴더\n"); b.put("새 저장소", "1\r\n2\r\n"); c.put("c", "1\n2\n"); await c.commit("봇이 커밋", {});
    expect(await watch.finish(many.dir)).toEqual([{ path: side, files: 1, added: 1, deleted: 0 }, { path: b.dir, files: 1, added: 1, deleted: 0 }, { path: c.dir, files: 1, added: 1, deleted: 0 }]);
    expect((await many.content(side, "안/x")).after).toMatchObject({ kind: "text", text: "하던 일\n더\n" }); expect((await many.read(b.dir)).files).toEqual([{ file: "새 저장소", change: "modified" }]);
    expect(await answer(serveGit(many.to, "GET", "/api/v1/git/turn", { path: a.dir, run: RUN }, null, null))).toBe(404);
  }, SLOW);

  test.concurrent("큰 파일은 크기만, 그림은 내용까지 남긴다. 봇이 커밋만 한 큰 파일은 바뀐 것이 아니다", async () => {
    const r = await fresh(), big = (letter: string) => Buffer.alloc(5 * 1024 * 1024 + 10, letter), one = turn([r.dir]), size = 5 * 1024 * 1024 + 10;
    await r.commit("처음", { "자람.log": "작음\n", "그대로 큼.bin": "x" }); writeFileSync(r.at("그대로 큼.bin"), big("a")); writeFileSync(r.at("고침.bin"), big("a")); writeFileSync(r.at("지움.bin"), big("a"));
    const watch = one.begin(); await one.ready();
    writeFileSync(r.at("고침.bin"), Buffer.concat([big("b"), big("b")])); unlinkSync(r.at("지움.bin")); writeFileSync(r.at("자람.log"), big("c")); writeFileSync(r.at("새것.bin"), big("d")); writeFileSync(r.at("그림.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    await r.g("add", "그대로 큼.bin"); await r.g("commit", "-qm", "큰 파일");
    expect(await watch.finish(one.dir)).toMatchObject([{ files: 5 }]);
    expect((await one.read(r.dir)).files).toEqual([{ file: "고침.bin", change: "modified" }, { file: "그림.png", change: "added" }, { file: "새것.bin", change: "added" }, { file: "자람.log", change: "modified" }, { file: "지움.bin", change: "deleted" }]);
    expect(await one.content(r.dir, "고침.bin")).toMatchObject({ before: { kind: "large", size }, after: { kind: "large", size: size * 2 } }); expect(await one.content(r.dir, "자람.log")).toMatchObject({ before: { kind: "text", text: "작음\n" }, after: { kind: "large", size } });
    expect(await one.content(r.dir, "지움.bin")).toMatchObject({ before: { kind: "large", size }, after: { kind: "none" } });
    const { after } = await one.content(r.dir, "그림.png") as { after: Extract<GitSide, { kind: "image" }> }, ask = (query: Record<string, string>) => serveGit(one.to, "GET", "/api/v1/git/blob", { path: r.dir, blob: after.blob!, type: "image/png", ...query }, null, null);
    expect(after).toMatchObject({ kind: "image", size: 7 }); expect([...(await ask({ turn: RUN }) as { bytes: Uint8Array }).bytes]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]); expect(await answer(ask({}))).toBe(409);
  }, SLOW);

  test.skipIf(process.platform !== "win32")("다른 프로그램이 잡고 있어 읽지 못한 파일은 작아도 크기만 남긴다", async () => {
    const r = await fresh(), one = turn([r.dir]); await r.commit("처음", { "잡힘.txt": "1\n", "다른 것.txt": "1\n" }); const watch = one.begin(); await one.ready(); r.put("잡힘.txt", "고친 글\n"); r.put("다른 것.txt", "2\n");
    const held = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", `$held = [IO.File]::Open('${r.at("잡힘.txt")}', 'Open', 'Read', 'None'); 'ok'; [void][Console]::In.ReadLine(); $held.Close()`], { stdin: "pipe", stdout: "pipe", windowsHide: true });
    try { expect(new TextDecoder().decode((await held.stdout.getReader().read()).value)).toContain("ok"); expect(await watch.finish(one.dir)).toMatchObject([{ files: 2 }]); } finally { held.kill(); await held.exited; }
    expect(await one.content(r.dir, "잡힘.txt")).toMatchObject({ before: { kind: "text", text: "1\n" }, after: { kind: "large", size: Buffer.byteLength("고친 글\n") } }); expect(await one.content(r.dir, "다른 것.txt")).toMatchObject({ after: { kind: "text", text: "2\n" } });
  }, SLOW);

  test.concurrent("충돌한 채로, 하위 모듈과 함께, 안에 든 다른 저장소가 있어도 센다", async () => {
    const r = await fresh(), sub = await fresh(), one = turn([r.dir]); await sub.commit("하나", { s: "1\n" }); await sub.commit("둘", { s: "2\n" }); await r.commit("처음", { a: "1\n" });
    await r.g("-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.dir, "모듈"); await r.g("commit", "-qm", "모듈"); await r.g("switch", "-qc", "side"); await r.commit("곁", { a: "곁\n" }); await r.g("switch", "-q", "main"); await r.commit("본", { a: "본\n" }); await r.fail("merge", "side");
    mkdirSync(r.at("안의 저장소")); await r.g("init", "-q", "안의 저장소");
    const watch = one.begin(); await one.ready();
    r.put("a", "풀었음\n"); await r.g("-C", "모듈", "checkout", "-q", "HEAD~1"); r.put("안의 저장소/x", "1\n");
    expect(await watch.finish(one.dir)).toMatchObject([{ files: 2 }]);
    expect((await one.read(r.dir)).files).toEqual([{ file: "a", change: "modified" }, { file: "모듈", change: "modified", special: "submodule" }]);
    expect(await one.content(r.dir, "모듈")).toMatchObject({ before: { kind: "submodule" }, after: { kind: "submodule" } }); expect(text((await one.content(r.dir, "a")).before)).toContain("<<<<<<<");
  }, SLOW);

  test.concurrent("봇이 무시하게 하거나 git에서 뺀 파일은 지운 것이 아니다", async () => {
    const r = await fresh(), one = turn([r.dir]); await r.commit("처음", { a: "1\n", "뺌.txt": "1\n" }); mkdirSync(r.at("기록")); r.put("기록/x.log", "하던 일\n"); r.put("기록/y.log", "하던 일\n");
    const watch = one.begin(); await one.ready();
    r.put(".gitignore", "기록/\n뺌.txt\n"); await r.g("rm", "-q", "--cached", "뺌.txt"); await r.g("add", ".gitignore"); await r.g("commit", "-qm", "무시"); unlinkSync(r.at("기록/y.log"));
    expect(await watch.finish(one.dir)).toMatchObject([{ files: 2, added: 2, deleted: 1 }]);
    expect((await one.read(r.dir)).files).toEqual([{ file: ".gitignore", change: "added" }, { file: "기록/y.log", change: "deleted" }]);
  }, SLOW);

  test.concurrent("저장소의 설정에 적힌 필터는 돌리지 않는다", async () => {
    // 봇이 제 차례에 적어 둔 명령을 Relay가 돌리면, 명령을 돌릴 수 없는 봇도 돌린 것이 된다.
    const r = await fresh(), one = turn([r.dir]); await r.commit("처음", { a: "1\n", b: "1\n", ".gitattributes": "a filter=mine\nb filter=other\n" }); await r.g("config", "extensions.worktreeConfig", "true"); const watch = one.begin(); await one.ready();
    writeFileSync(r.at(".git/더"), '[filter "other"]\n\tprocess = touch 돌았음\n\trequired = true\n'); await r.g("config", "include.path", "더"); await r.g("config", "--worktree", "filter.mine.clean", "touch 돌았음; cat"); r.put("a", "봇이 고침\n"); r.put("b", "봇이 고침\n");
    expect(await watch.finish(one.dir)).toMatchObject([{ files: 2 }]); expect(existsSync(r.at("돌았음"))).toBe(false); expect(text((await one.content(r.dir, "a")).after)).toBe("봇이 고침\n");
  }, SLOW);

  test.concurrent("같은 이름의 필터가 이 PC의 설정에도 있으면 저장소에 적힌 것 대신 그것을 돌린다", async () => {
    const r = await fresh(), one = turn([r.dir]); await r.commit("처음", { a: "ONE\n", b: "one\n", ".gitattributes": "a filter=usual\nb filter=half\n" });
    await r.g("config", "filter.usual.clean", "touch 돌았음; cat"); await r.g("config", "filter.half.process", "touch 돌았음"); const watch = one.begin(); await one.ready();
    r.put("a", "two\n"); r.put("b", "two\n"); expect(await watch.finish(one.dir)).toMatchObject([{ files: 2 }]); expect(existsSync(r.at("돌았음"))).toBe(false);
    // 저장소가 process를 적었으면 끌 길이 빈 글로 덮는 것뿐이고, git은 그때 clean도 돌리지 않는다. 파일에 든 그대로 남긴다.
    expect([text((await one.content(r.dir, "a")).after), text((await one.content(r.dir, "b")).after)]).toEqual(["TWO\n", "two\n"]);
  }, SLOW);

  test.concurrent("이어서 돌면 다시 세고, 서버가 다시 떠도 이어지며, 늦게 안 차례는 새로 세지 않는다", async () => {
    const r = await fresh(); await r.commit("처음", { a: "1\n" });
    const one = turn([r.dir]), first = one.begin(); await one.ready();
    r.put("a", "1\n2\n"); first.count(one.dir); first.again(one.dir); r.put("a", "1\n2\n3\n"); first.count(one.dir);
    // 끊긴 차례는 앞의 모습을 남겨 두어, 다시 확인하면 이어서 센다. 다시 띄워도 처음 모습을 바꾸지 않는다.
    expect(await first.finish(one.dir, { keep: true })).toMatchObject([{ added: 2 }]);
    const next = one.begin(); r.put("a", "1\n2\n3\n4\n"); expect(await next.finish(one.dir, { keep: true })).toMatchObject([{ added: 3 }]);
    // 끝난 뒤에 사람이 고친 것은 넣지 않는다. 전에 센 것이 있으면 그것을 쓴다.
    r.put("a", "사람이 고침\n"); expect(await new TurnWatch(SLOW).finish(one.dir, { late: true })).toMatchObject([{ added: 3 }]); expect((await one.read(r.dir)).added).toBe(3);
    const late = turn([r.dir]), watch = late.begin(); await late.ready(); r.put("a", "서버가 꺼진 사이\n"); expect(await watch.finish(late.dir, { late: true })).toEqual([]); expect(existsSync(late.dir)).toBe(false);
  }, SLOW);

  test.concurrent("바뀐 것이 아주 많은 폴더는 기록하지 않는다. 훅과 필터가 있어도 저장소에 새 파일이 생기지 않는다", async () => {
    const [many, r] = await Promise.all([fresh(), fresh()]); await many.commit("처음", { a: "1\n" }); mkdirSync(many.at("많음")); for (let i = 0; i <= 2_000; i++) many.put(`많음/${i}`, "x");
    const none = turn([many.dir]); expect(await none.begin().finish(none.dir)).toEqual([]);
    // 봇이 브랜치를 옮겨 한꺼번에 바뀐 것은 저장소의 색인에서 찾으므로 센다.
    await many.g("switch", "-qc", "side"); await many.commit("많음", {}); await many.g("switch", "-q", "main");
    const moved = turn([many.dir]), all = moved.begin(); await moved.ready(); await many.g("switch", "-q", "side"); expect(await all.finish(moved.dir)).toMatchObject([{ files: 2_001 }]);
    // Git LFS가 있으면 새로 넣은 큰 내용이 저장소의 .git/lfs에 쌓인다. 기록할 때는 다른 곳에 쌓게 하고 함께 지운다.
    if (Bun.spawnSync(["git", "lfs", "version"]).exitCode) return;
    await r.g("lfs", "install", "--local", "--skip-smudge"); await r.commit("처음", { ".gitattributes": "*.psd filter=lfs diff=lfs merge=lfs -text\n", "그림.psd": "앞\n" });
    const one = turn([r.dir]); r.put("그림.psd", "앞서 고침\n"); const before = inner(r.at(".git")), watch = one.begin(); await one.ready(); expect(inner(r.at(".git"))).toEqual(before);
    r.put("그림.psd", "봇이 고침\n"); expect(await watch.finish(one.dir)).toMatchObject([{ files: 1 }]); expect(inner(r.at(".git"))).toEqual(before);
    expect(await one.content(r.dir, "그림.psd")).toMatchObject({ before: { kind: "lfs", size: Buffer.byteLength("앞서 고침\n") }, after: { kind: "lfs", size: Buffer.byteLength("봇이 고침\n") } }); expect(statSync(path.join(one.dir, "0")).isDirectory() && readdirSync(path.join(one.dir, "0"))).toEqual(["objects"]);
  }, SLOW);
});
