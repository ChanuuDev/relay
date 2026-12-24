import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitBranches, GitCommitDetail, GitContent, GitLog, GitRepo, GitStatus, RelayError } from "@relay/core";
import { serveGit } from "../src/vcs/api";
import { readContent } from "../src/vcs/content";
import { git, gitError, gitText } from "../src/vcs/git";
import { repoInfo, repoOf } from "../src/vcs/repo";
import { readStatus } from "../src/vcs/status";
import { handler } from "../src/web/server";
import { fixture } from "./helpers";
import { service } from "./vcs-helpers";

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "relay-vcs-api-"))), SLOW = 90_000, origin = "http://127.0.0.1:7474";
const at = (...parts: string[]) => path.join(base, ...parts), q = encodeURIComponent;
const put = (file: string, body: string | Uint8Array) => { mkdirSync(path.dirname(at(file)), { recursive: true }); writeFileSync(at(file), body); };
const made = async (name: string, files: Record<string, string | Uint8Array>) => {
  mkdirSync(at(name), { recursive: true }); await gitText(at(name), ["init", "-q", "-b", "main"]);
  for (const [file, body] of Object.entries(files)) put(`${name}/${file}`, body);
  if (Object.keys(files).length) { await gitText(at(name), ["add", "-A"]); await gitText(at(name), ["commit", "-q", "-m", "처음"]); }
  return at(name);
};
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0));
const failed = async (run: Promise<unknown>) => { try { await run; return "됨"; } catch (error) { return (error as RelayError).code; } };

let f: ReturnType<typeof fixture>, one: string, bots: string[] = [];
let ask: (route: string, init?: { body?: unknown; headers?: Record<string, string> }) => Promise<Response>;
const kept = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
beforeAll(async () => {
  put("gitconfig", "[user]\n\tname = S\n\temail = s@example.invalid\n[core]\n\tautocrlf = false\n");
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: at("gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });
  f = fixture();
  const handle = handler(f.service, f.config, { git: service({ working: () => bots }) });
  ask = async (route, { body, headers = {} } = {}) => handle(new Request(`${origin}/api/v1/git/${route}`, body === undefined ? { headers: { host: "127.0.0.1:7474", ...headers } }
    : { method: "POST", headers: { host: "127.0.0.1:7474", origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
  one = await made("작업/하나", { "src/a.ts": "const a = 1;\nconst b = 2;\n", "그림.png": PNG, "지울 것.txt": "x\n" });
}, SLOW);
afterAll(() => {
  f.close(); for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더가 남을 뿐이다 */ }
});
const json = async <T>(answer: Promise<Response>) => { const response = await answer; return { status: response.status, etag: response.headers.get("etag"), body: await response.json() as T & { error?: { code: string } } }; };
const code = async (answer: Promise<Response>) => { const { status, body } = await json(answer); return `${status} ${body.error?.code ?? "됨"}`; };

describe("Git 읽기 API", () => {
  test("폴더마다 저장소를 찾는다", async () => {
    await made("작업/둘", { "b.txt": "1\n" }); mkdirSync(at("작업/그냥")); mkdirSync(at("빈 곳"));
    const folders = [at("작업/하나/src"), at("작업/하나/src/a.ts"), at("작업"), at("빈 곳"), at("없는 곳"), at("작업")];
    const { status, body } = await json<{ items: { path: string; inside: boolean; repos: GitRepo[] }[] }>(ask("repos", { body: { paths: folders } }));
    expect(status).toBe(200); expect(body.items.map((item) => item.path)).toEqual(folders);
    expect(body.items.map((item) => item.repos.map((repo) => repo.path))).toEqual([[one], [one], [at("작업/둘"), one], [], [], [at("작업/둘"), one]]);
    // 저장소 안의 폴더인지, 저장소가 든 폴더인지 가린다.
    expect(body.items.map((item) => item.inside)).toEqual([true, true, false, false, false, false]);
    expect(body.items[0]!.repos[0]).toMatchObject({ name: "하나", branch: "main", state: null, head: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect((await json<GitRepo>(ask(`repo?path=${q(at("작업/하나/src"))}`))).body).toEqual(body.items[0]!.repos[0]!);
  }, SLOW);

  test("변경 목록은 그대로면 304이고, 겹친 요청은 답을 나눠 쓴다", async () => {
    put("작업/하나/src/a.ts", "const a = 1;\nconst b = 3;\n"); put("작업/하나/새 파일.txt", "n\n"); rmSync(at("작업/하나/지울 것.txt"));
    const route = `status?path=${q(one)}`, first = await json<GitStatus>(ask(route));
    expect(first.status).toBe(200); expect(first.body.files.map((file) => `${file.change} ${file.file}`)).toEqual(["modified src/a.ts", "untracked 새 파일.txt", "deleted 지울 것.txt"]);
    const same = await ask(route, { headers: { "if-none-match": first.etag! } }); expect([same.status, await same.text(), same.headers.get("etag")]).toEqual([304, "", first.etag]);
    // 그 폴더에서 봇이 일하기 시작하면 목록이 그대로여도 새 답이다.
    bots = ["코덱스 봇"]; const busy = await json<GitStatus>(ask(route, { headers: { "if-none-match": first.etag! } })); bots = [];
    expect([busy.status, busy.body.bots]).toEqual([200, ["코덱스 봇"]]);
    put("작업/하나/새 파일.txt", "바뀜\n"); expect((await ask(route, { headers: { "if-none-match": first.etag! } })).status).toBe(200);
    const own = service(), together = await Promise.all([1, 2, 3].map(() => serveGit(own, "GET", "/api/v1/git/status", { path: one }, null, null))) as { body: GitStatus }[];
    expect(together.every((item) => item.body === together[0]!.body)).toBe(true);
    expect((await serveGit(own, "GET", "/api/v1/git/status", { path: one }, null, null) as { body: GitStatus }).body).not.toBe(together[0]!.body);
  }, SLOW);

  test("두 판의 내용과 그림을 준다", async () => {
    const head = (await gitText(one, ["rev-parse", "HEAD"])).trim(), content = (query: string) => json<GitContent>(ask(`content?path=${q(one)}&${query}`));
    const { body } = await content(`file=${q("src/a.ts")}&before=${head}&after=work`);
    expect(body).toMatchObject({ file: "src/a.ts", before: { kind: "text", text: "const a = 1;\nconst b = 2;\n" }, after: { kind: "text", text: "const a = 1;\nconst b = 3;\n" }, whole: null }); expect("mode" in body).toBe(false);
    expect((await content(`file=${q("새 파일.txt")}&before=empty&after=work`)).body).toMatchObject({ before: { kind: "none" }, whole: "new" });
    const picture = (await content(`file=${q("그림.png")}&before=${head}&after=work`)).body.before;
    if (picture.kind !== "image" || !picture.blob) throw new Error("그림이 아니다");
    const image = await ask(`blob?path=${q(one)}&blob=${picture.blob}&type=image/png`);
    expect([image.status, image.headers.get("content-type"), image.headers.get("content-security-policy")]).toEqual([200, "image/png", "default-src 'none'; sandbox"]); expect(new Uint8Array(await image.arrayBuffer())).toEqual(PNG);
    expect((await ask(`blob?path=${q(one)}&blob=${picture.blob}&type=image/png`, { headers: { "if-none-match": image.headers.get("etag")! } })).status).toBe(304);
    expect(await Promise.all([code(ask(`blob?path=${q(one)}&blob=${picture.blob}&type=text/html`)), code(ask(`blob?path=${q(one)}&blob=HEAD&type=image/png`))])).toEqual(["400 INVALID_ARGUMENT", "400 INVALID_ARGUMENT"]);
  }, SLOW);

  test("이력과 커밋 하나, 브랜치와 스태시를 준다. 이력은 그대로면 304다", async () => {
    const repo = await made("이력", { "a.txt": "1\n" }); put("이력/a.txt", "2\n"); await gitText(repo, ["commit", "-q", "-am", "둘째"]);
    const get = <T>(name: string, query = "") => json<T>(ask(`${name}?path=${q(repo)}${query}`)), first = await get<GitLog>("log", "&max=10"), [second, root] = first.body.commits;
    expect(first.body).toMatchObject({ commits: [{ subject: "둘째" }, { subject: "처음", parents: [] }], head: second!.id, more: false });
    const same = await ask(`log?path=${q(repo)}&max=10`, { headers: { "if-none-match": first.etag! } }); expect([same.status, await same.text()]).toEqual([304, ""]);
    expect((await get<GitLog>("log", "&max=1")).body).toMatchObject({ commits: { length: 1 }, more: true }); expect((await get<GitLog>("log", "&max=10&file=a.txt")).body.commits.map((commit) => commit.touched?.change)).toEqual(["modified", "added"]);
    expect((await get<GitCommitDetail>("commit", `&id=${second!.id}`)).body).toMatchObject({ base: root!.id, files: [{ file: "a.txt", change: "modified" }] });
    expect((await get<GitContent>("content", `&file=a.txt&before=${root!.id}&after=${second!.id}`)).body).toMatchObject({ before: { text: "1\n" }, after: { text: "2\n" } });
    expect((await get<GitBranches>("branches")).body).toMatchObject({ refs: [{ kind: "branch", name: "main", current: true }], remotes: [] }); expect((await get<{ items: unknown[] }>("stashes")).body).toEqual({ items: [] });
    const wrong = ["log?max=0", "log?max=50001", "log?max=x", "log?", "log?max=5&tip=main", "log?max=5&file=../a.txt", "commit?id=HEAD", "commit?", `commit?id=${second!.id}&base=main`, "branches?all=1"];
    expect(new Set(await Promise.all(wrong.map((route) => code(ask(`${route}&path=${q(repo)}`)))))).toEqual(new Set(["400 INVALID_ARGUMENT"]));
  }, SLOW);

  test("저장소가 아닌 곳, 첫 커밋 전, git이 없는 PC, 소유자가 다른 폴더를 가려 답한다", async () => {
    const fresh = await made("막 만든 저장소", {}); put("막 만든 저장소/a.txt", "1\n");
    expect((await json<GitStatus>(ask(`status?path=${q(fresh)}`))).body).toMatchObject({ repo: { head: null, branch: "main" }, files: [{ file: "a.txt", change: "untracked" }] });
    expect(await Promise.all([at("빈 곳"), at("없는 곳"), at("작업/하나/.git")].map((folder) => code(ask(`status?path=${q(folder)}`))))).toEqual(["404 GIT_NOT_REPO", "404 GIT_NOT_REPO", "404 GIT_NOT_REPO"]);
    expect(gitError(await git(one, ["status"], { env: { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" } }))).toMatchObject({ code: "GIT_UNSAFE", httpStatus: 403 });
    const name = Object.keys(process.env).find((key) => /^path$/i.test(key))!, before = process.env[name]; process.env[name] = at("빈 곳");
    try { expect(await Promise.all([code(ask(`status?path=${q(one)}`)), code(ask("repos", { body: { paths: [one] } }))])).toEqual(["409 GIT_MISSING", "409 GIT_MISSING"]); } finally { process.env[name] = before; }
  }, SLOW);

  test("저장소 밖과 .git 안, 네트워크 경로, 다른 출처의 요청을 거절한다", async () => {
    const head = (await gitText(one, ["rev-parse", "HEAD"])).trim(), file = (value: string, more = "") => code(ask(`content?path=${q(one)}&file=${q(value)}&before=${head}&after=work${more}`));
    expect(new Set(await Promise.all([file("../둘/b.txt"), file(".git/config"), file(at("작업/둘/b.txt")), file("src/a.ts", `&oldFile=${q("../둘/b.txt")}`), file("")]))).toEqual(new Set(["400 INVALID_ARGUMENT"]));
    expect(new Set(await Promise.all([code(ask(`content?path=${q(one)}&file=a&before=HEAD&after=work`)), code(ask(`content?path=${q(one)}&file=a&before=${head}`)), code(ask(`status?path=${q("\\\\server\\share")}`)), code(ask("status?path=src")), code(ask("status")),
      code(ask(`status?path=${q(one)}&more=1`)), code(ask("repos", { body: { paths: "x" } })), code(ask("repos", { body: { paths: Array(201).fill(one) } })), code(ask("repos", { body: { paths: ["\\\\server\\share"] } }))]))).toEqual(new Set(["400 INVALID_ARGUMENT"]));
    expect(new Set(await Promise.all([code(ask(`status?path=${q(one)}`, { headers: { "sec-fetch-site": "cross-site" } })), code(ask(`status?path=${q(one)}`, { headers: { "sec-fetch-site": "same-site" } })), code(ask(`status?path=${q(one)}`, { headers: { host: "evil.example" } })),
      code(ask("repos", { body: { paths: [one] }, headers: { origin: "https://evil.example" } }))]))).toEqual(new Set(["403 FORBIDDEN"]));
    expect(new Set(await Promise.all([code(ask("repos")), code(ask("none?path=x")), code(ask("status", { body: { path: one } }))]))).toEqual(new Set(["404 NOT_FOUND"]));
    expect((await handler(f.service, f.config)(new Request(`${origin}/api/v1/git/status?path=${q(one)}`, { headers: { host: "127.0.0.1:7474" } }))).status).toBe(404);
  }, SLOW);

  test("요청의 제한 시간은 git을 기다리는 동안에도 듣는다", async () => {
    const repo = await repoOf(one), soon = () => AbortSignal.timeout(1), head = (await gitText(one, ["rev-parse", "HEAD"])).trim();
    expect(new Set(await Promise.all([failed(repoOf(one, soon())), failed(repoInfo(repo, soon())), failed(readStatus(repo, soon())), failed(readContent(repo, { file: "src/a.ts", before: head, after: "work" }, soon()))]))).toEqual(new Set(["GIT_TIMEOUT"]));
    // 읽기 자리 여섯이 모두 찼을 때 뒤에 선 요청도 제 시간에 끝난다.
    const slow = Array.from({ length: 6 }, () => git(one, ["-c", "alias.slow=!sleep 3", "slow"])), from = performance.now();
    expect(await failed(git(one, ["status"], { signal: AbortSignal.timeout(300) }))).toBe("GIT_TIMEOUT"); expect(performance.now() - from).toBeLessThan(2_000);
    await Promise.all(slow); expect((await git(one, ["status"])).code).toBe(0);
  }, SLOW);
});
