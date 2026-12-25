import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GIT_MAX_FILES, type RelayError } from "@relay/core";
import { compareTexts } from "../src/vendor/ide-diff/core";
import { commitPicks, yieldTo } from "../src/vcs/commit";
import { decodeText, readContent, WORK } from "../src/vcs/content";
import { git, gitText, maskUrls } from "../src/vcs/git";
import { innerPath, repoInfo, repoOf, type Repo } from "../src/vcs/repo";
import { parseStatus, readStatus } from "../src/vcs/status";
import { ALL_PICKED, rangesOf, toggleChange } from "../src/web/lib/git-picks";

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "relay-vcs-")));
/** git을 여러 번 띄우므로 바쁜 PC에서는 오래 걸린다. */
const SLOW = 90_000;
const kept = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
afterAll(() => {
  // 다른 시험 파일도 같은 프로세스에서 돈다.
  for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더가 남을 뿐이다 */ }
});
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });
writeFileSync(path.join(base, "gitconfig"), "[user]\n\tname = S\n\temail = s@example.invalid\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = true\n");
let count = 0;
async function made(files: Record<string, string>): Promise<{ repo: Repo; put(file: string, text: string): void; get(file: string): string; g(...args: string[]): Promise<string>; hook(name: string, script: string): void }> {
  const root = path.join(base, `저장소 ${++count}`), put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  mkdirSync(root); await gitText(root, ["init", "-q", "-b", "main"]); for (const [file, text] of Object.entries(files)) put(file, text);
  await gitText(root, ["add", "-A"]); await gitText(root, ["commit", "-q", "-m", "처음"]);
  return { repo: await repoOf(root), put, get: (file) => readFileSync(path.join(root, file), "utf8"), g: (...args) => gitText(root, args), hook: (name, script) => { const file = path.join(root, ".git/hooks", name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, `#!/bin/sh\n${script}\n`); chmodSync(file, 0o755); } };
}
const failed = async (run: Promise<unknown>) => { try { await run; return "됨"; } catch (error) { return (error as RelayError).code; } };
const rows = async (repo: Repo) => (await readStatus(repo)).files.map((file) => `${file.change} ${file.oldFile ? `${file.oldFile} → ` : ""}${file.file}${file.special ? ` (${file.special})` : ""}`);
const lines = (n: number, eol = "\n") => Array.from({ length: n }, (_, i) => `줄 ${i + 1}`).join(eol) + eol;

describe.concurrent("상태", () => {
  test("출력 읽기", () => {
    const h = "0".repeat(40), text = ["# branch.oid " + h, "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1", "# stash 3",
      `1 .M N... 100644 100644 100644 ${h} ${h} 빈 칸 있는.txt`, `1 AD N... 0 100644 0 ${h} ${h} 올렸다 지움.txt`, `1 D. N... 100644 0 0 ${h} ${h} 색인에서만.txt`, `1 .M SC.. 160000 160000 160000 ${h} ${h} 하위`,
      `2 R. N... 100644 100644 100644 ${h} ${h} R100 새.txt`, "옛.txt", `u UU N... 100644 100644 100644 100644 ${h} ${h} ${h} 충돌.txt`, "? 색인에서만.txt", "? 안에 든 저장소/", "? 새 파일.txt", ""].join("\0");
    const found = parseStatus(text);
    expect(found).toMatchObject({ head: h, branch: "main", upstream: { name: "origin/main", ahead: 2, behind: 1 }, stashes: 3 });
    expect(found.rows.map((row) => `${row.change} ${row.file}`)).toEqual(["modified 빈 칸 있는.txt", "modified 색인에서만.txt", "modified 하위", "renamed 새.txt", "conflict 충돌.txt", "untracked 안에 든 저장소", "untracked 새 파일.txt"]);
  }, SLOW);
  test("스테이징하지 않고 옮긴 파일을 찾고 진짜 색인은 두기", async () => {
    const { repo, put, g } = await made({ "폴더/옛 이름.txt": lines(30), "지움.txt": "x\n", "a.txt": "1\n" });
    renameSync(path.join(repo.root, "폴더/옛 이름.txt"), path.join(repo.root, "폴더/새 이름.txt")); rmSync(path.join(repo.root, "지움.txt")); put("a.txt", "2\n"); put("새.txt", "n\n");
    mkdirSync(path.join(repo.root, "안")); await gitText(path.join(repo.root, "안"), ["init", "-q", "-b", "main"]); put("안/x.txt", "x\n");
    const before = readFileSync(repo.index);
    expect(await rows(repo)).toEqual(["modified a.txt", "untracked 새.txt", "untracked 안 (repo)", "deleted 지움.txt", "renamed 폴더/옛 이름.txt → 폴더/새 이름.txt"]);
    expect(readFileSync(repo.index).equals(before)).toBe(true); expect(readdirSync(repo.dir).filter((name) => name.startsWith("relay-"))).toEqual([]);
    expect((await g("diff", "--cached", "--name-only")).trim()).toBe("");
  }, SLOW);
  test("너무 많아 잘라 보일 때도 충돌한 파일은 있고, 그 파일과 비슷한 지운 파일도 빠지지 않는다", async () => {
    const { repo, g } = await made({ "힣.txt": "1\n" }), blob = (await g("rev-parse", "HEAD:힣.txt")).trim(), put = (rows: string[]) => gitText(repo.root, ["update-index", "-z", "--index-info"], { input: rows.map((row) => `${row}\0`).join("") });
    await put(Array.from({ length: GIT_MAX_FILES + 1 }, (_, i) => `100644 ${blob} 0\t없음/${i}.txt`)); await g("commit", "-q", "-m", "많음"); await put([`0 ${"0".repeat(40)}\t힣.txt`, ...[1, 2, 3].map((stage) => `100644 ${blob} ${stage}\t힣.txt`)]);
    const { files, total } = await readStatus(repo); expect([files.length, total]).toEqual([GIT_MAX_FILES, GIT_MAX_FILES + 2]); expect(files.at(-1)).toMatchObject({ file: "힣.txt", change: "conflict" });
  }, SLOW);
});

describe.concurrent("저장소", () => {
  test("변경을 읽지 않고 브랜치와 커밋 알기", async () => {
    const root = path.join(base, "막 만든 저장소"); mkdirSync(root); await gitText(root, ["init", "-q", "-b", "main"]); const empty = await repoOf(root);
    expect(await repoInfo(empty)).toEqual({ path: empty.root, name: "막 만든 저장소", head: null, branch: "main", state: null });
    const { repo, g } = await made({ "a.txt": "1\n" }), head = (await g("rev-parse", "HEAD")).trim(); await g("switch", "-q", "-c", "기능/한글");
    expect(await repoInfo(repo)).toMatchObject({ head, branch: "기능/한글" }); await g("switch", "-q", "--detach"); expect(await repoInfo(repo)).toMatchObject({ head, branch: null });
    const { repo: seen, bots } = await readStatus(repo, undefined, ["봇"]); expect(seen).toEqual(await repoInfo(repo)); expect(bots).toEqual(["봇"]);
  }, SLOW);
});

describe.concurrent("커밋", () => {
  const pick = async (repo: Repo, ...names: string[]) => { const { files } = await readStatus(repo); return names.map((name) => { const { file, oldFile, stamp } = files.find((item) => item.file === name)!; return { file, stamp, ...(oldFile ? { oldFile } : {}) }; }); };
  const head = async (repo: Repo) => (await gitText(repo.root, ["rev-parse", "HEAD"])).trim();
  test("고른 파일과 줄만 넣고 나머지와 스테이징은 남기기", async () => {
    const { repo, put, g, hook } = await made({ "a.txt": lines(30, "\r\n"), "옛.txt": lines(20), "other.txt": "one\n" });
    // 훅이 물려받은 환경에서 *.txt를 제대로 푸는지도 본다.
    hook("pre-commit", "git diff --cached --name-only -- '*.txt' > .git/saw");
    put("a.txt", lines(30, "\r\n").replace("줄 3\r", "줄 3 고침\r").replace("줄 20\r", "줄 20 고침\r")); renameSync(path.join(repo.root, "옛.txt"), path.join(repo.root, "새.txt")); put("other.txt", "one\ntwo\n"); await g("add", "other.txt"); put("남길.txt", "x\n");
    const content = await readContent(repo, { file: "a.txt", before: await head(repo), after: WORK });
    expect(content.whole).toBeNull(); expect([content.before, content.after].map((side) => side.kind === "text" && side.eol)).toEqual(["lf", "crlf"]);
    const [one, two] = [content.before, content.after].map((side) => (side.kind === "text" ? side.text : "")) as [string, string], changes = compareTexts(one, two, {});
    const [a] = await pick(repo, "a.txt"), message = "고른 것만\n\n# 우물정 줄도 남는다\n";
    const done = await commitPicks(repo, { do: "commit", message, amend: false, push: false, head: await head(repo), files: [{ ...a!, lines: { digest: content.digest, ranges: rangesOf(changes, toggleChange(changes, ALL_PICKED, 1)) } }, ...await pick(repo, "새.txt")] });
    expect(done.commit).toBe(await head(repo)); expect(await g("show", "--format=%B", "--name-status", "-M", "HEAD")).toBe(`${message}\n\nM\ta.txt\nR100\t옛.txt\t새.txt\n`);
    const blob = await g("cat-file", "blob", "HEAD:a.txt"); expect(blob).toContain("줄 3 고침\n"); expect(blob).not.toContain("줄 20 고침"); expect(blob).not.toContain("\r");
    expect((await g("status", "--porcelain", "--untracked-files=all")).split("\n").filter(Boolean).sort()).toEqual([" M a.txt", "?? 남길.txt", "M  other.txt"].sort());
    expect(readFileSync(path.join(repo.root, ".git/saw"), "utf8").trim().split("\n").sort()).toEqual(["a.txt", "새.txt"].sort());
  }, SLOW);
  test("훅이 막거나 볼 때와 달라졌으면 아무것도 바꾸지 않기", async () => {
    const { repo, put, hook } = await made({ "a.txt": "1\n" }), was = await head(repo);
    put("a.txt", "2\n"); const files = await pick(repo, "a.txt"), commit = (more: object) => failed(commitPicks(repo, { do: "commit", message: "m", amend: false, push: false, head: was, files, ...more }));
    expect(await commit({ head: "0".repeat(40) })).toBe("GIT_CHANGED"); expect(await commit({ files: [{ ...files[0]!, stamp: "1-1" }] })).toBe("GIT_CHANGED"); expect(await commit({ files: [] })).toBe("GIT_NOTHING");
    hook("pre-commit", "echo 막음 >&2; exit 1"); expect(await commit({})).toBe("GIT_HOOK");
    // 훅이 도는 사이 다른 커밋이 생기면 git이 스스로 거절한다.
    hook("pre-commit", "unset GIT_INDEX_FILE; [ -f .git/once ] || { touch .git/once; git commit -q --no-verify --allow-empty -m between; }"); expect(await commit({})).toBe("GIT_CHANGED");
    expect(await rows(repo)).toEqual(["modified a.txt"]); expect(readdirSync(repo.dir).filter((name) => name.startsWith("relay-"))).toEqual([]);
  }, SLOW);
  test("틈에 끼어든 커밋을 덮지 않기", async () => {
    for (const amend of [false, true]) {
      const { repo, put, g } = await made({ "a.txt": "1\n", "b.txt": "1\n" }); put("a.txt", "두 번째\n"); await g("commit", "-qam", "둘째");
      const before = await head(repo), up = amend ? (await g("rev-parse", "HEAD~1")).trim() : before!, old = (await g("write-tree")).trim(); put("b.txt", "에이전트가 고침\n"); await g("commit", "-qam", "끼어든 커밋"); const other = await head(repo);
      // 옛 내용(old)으로 만든 커밋이 끼어든 커밋 위에(고쳐 쓰기면 그 자리에) 올라간 상황
      const ours = (await g("commit-tree", old, "-p", amend ? before : other, "-m", "우리 커밋")).trim(); await g("update-ref", "HEAD", ours);
      expect(await yieldTo(repo, ours, up, amend)).toBe(true); expect(await head(repo)).toBe(other); expect(await yieldTo(repo, other!, before!, false)).toBe(false);
      // 그 위로 이미 더 나아갔으면 건드리지 않고 그렇다고만 알린다.
      const further = (await g("commit-tree", old, "-p", ours, "-m", "훅이 만든 커밋")).trim(); await g("update-ref", "HEAD", further); expect(await yieldTo(repo, ours, up, amend)).toBeNull(); expect(await head(repo)).toBe(further);
    }
  }, SLOW);
  test("첫 커밋과 고쳐 쓰기", async () => {
    const root = path.join(base, "빈 저장소"); mkdirSync(root); await gitText(root, ["init", "-q", "-b", "main"]); const repo = await repoOf(root); writeFileSync(path.join(root, "a.txt"), "1\n"); writeFileSync(path.join(root, "b.txt"), "1\n");
    const first = await commitPicks(repo, { do: "commit", message: "첫 커밋", amend: false, push: false, head: null, files: await pick(repo, "a.txt") }); expect(await rows(repo)).toEqual(["untracked b.txt"]);
    const again = await commitPicks(repo, { do: "commit", message: "고쳐 쓴 첫 커밋", amend: true, push: false, head: first.commit, files: await pick(repo, "b.txt") });
    expect(again.commit).not.toBe(first.commit); expect(await gitText(root, ["log", "--format=%s", "--name-only"])).toBe("고쳐 쓴 첫 커밋\n\na.txt\nb.txt\n"); expect(await rows(repo)).toEqual([]);
  }, SLOW);
});

describe.concurrent("실행과 검사", () => {
  test("물려받은 GIT_DIR에 흔들리지 않고 까닭을 코드로 알리기", async () => {
    const { repo } = await made({ "a.txt": "1\n" }), server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("no", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="x"' } }) });
    process.env.GIT_DIR = path.join(base, "없는 곳"); try { expect((await repoOf(repo.root)).root).toBe(repo.root); } finally { delete process.env.GIT_DIR; }
    const outside = path.join(base, "그냥 폴더"); mkdirSync(outside);
    expect(await Promise.all([failed(repoOf(outside)), failed(repoOf(path.join(base, "없음"))), failed(gitText(repo.root, ["fetch", "-q", `http://name:secret@127.0.0.1:${server.port}/x.git`]))])).toEqual(["GIT_NOT_REPO", "GIT_NOT_REPO", "GIT_AUTH"]);
    server.stop(true); expect(maskUrls("fatal: 'https://name:secret@host/x.git' 와 ssh://git@host")).toBe("fatal: 'https://host/x.git' 와 ssh://host");
  }, SLOW);
  test("제한 시간·그만두기·너무 큰 출력", async () => {
    const { repo, hook, g } = await made({ "a.txt": "1\n" }), stop = new AbortController(), from = performance.now();
    hook("pre-commit", "(sleep 3; touch .git/late); sleep 20"); const commit = (call: object) => failed(git(repo.root, ["commit", "-q", "--allow-empty", "-m", "x"], { long: true, ...call })), slow = commit({ ms: 700 });
    expect(await slow).toBe("GIT_TIMEOUT"); setTimeout(() => stop.abort(), 700); expect(await commit({ signal: stop.signal })).toBe("GIT_CANCELLED"); expect(performance.now() - from).toBeLessThan(8_000);
    // 요청 전체에 건 제한 시간이 지난 것은 사람이 멈춘 것과 다르다.
    expect(await commit({ signal: AbortSignal.timeout(300) })).toBe("GIT_TIMEOUT");
    expect(await failed(git(repo.root, ["cat-file", "blob", "HEAD:a.txt"], { max: 1 }))).toBe("GIT_FAILED"); expect((await g("log", "--format=%s")).trim()).toBe("처음");
    // 훅이 띄운 프로세스도 함께 끝나, 뒤늦게 무엇을 고치지 않는다.
    await Bun.sleep(3_200); expect(existsSync(path.join(repo.dir, "late"))).toBe(false);
  }, SLOW);
  test("경로와 인코딩", () => {
    expect(["a/b.txt", "한글 이름.txt", ".gitignore", "a.git/x"].map(innerPath)).toEqual(["a/b.txt", "한글 이름.txt", ".gitignore", "a.git/x"]);
    expect(["../x", "/x", "C:/x", "a\\b", "a/../b", ".git/config", "a/.GIT/x", "", "a//b", "a\0b", 3].map(innerPath).every((item) => item === null)).toBe(true);
    expect(decodeText(new Uint8Array([0xb0, 0xa1, 0xb3, 0xaa, 0x0d, 0x0a]))).toEqual({ text: "가나\n", eol: "crlf", encoding: "euc-kr" }); expect(decodeText(new Uint8Array([1, 0, 2]))).toBeNull();
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x00, 0xac, 0x0a, 0x00]))).toEqual({ text: "가\n", eol: "lf", encoding: "utf-16le" }); expect(existsSync(base)).toBe(true);
  }, SLOW);
});
