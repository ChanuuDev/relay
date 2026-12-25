import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "bun:test";
import type { GitPick, GitRun, GitStatus } from "@relay/core";
import { serveGit, type GitService } from "../src/vcs/api";
import { Discards } from "../src/vcs/discard";
import { git, gitError, gitText } from "../src/vcs/git";
import { GitRuns } from "../src/vcs/runs";

/* git 시험의 공용 도구: 임시 폴더에 만든 저장소. 파일마다 afterAll(cleanUp)을 부른다. */

const made: string[] = [];
/** git을 여러 번 띄우므로 바쁜 PC에서는 오래 걸린다. */
export const SLOW = 90_000;
export const cleanUp = () => { for (const dir of made) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더가 남을 뿐이다 */ } } };
export const folder = () => { const dir = mkdtempSync(path.join(tmpdir(), "relay-cmd-")); made.push(dir); return dir; };
/** 시험용 저장소 하나. git을 한 번 띄우는 데 0.1초가 드므로, 준비하는 동안에는 파일로 할 수 있는 일(설정 적기, 방금 만든 커밋 읽기)에 git을 띄우지 않는다. */
export async function fresh(crlf = false) {
  const dir = folder(), g = (...args: string[]) => gitText(dir, args), fail = async (...args: string[]) => { const reply = await git(dir, args); expect(reply.code).not.toBe(0); return gitError(reply).code; };
  const put = (file: string, text: string) => writeFileSync(path.join(dir, file), text), commit = async (message: string, files: Record<string, string>) => { for (const [file, text] of Object.entries(files)) put(file, text); await g("add", "-A"); await g("commit", "-qm", message); return tip(); };
  const read = (file: string) => readFileSync(path.join(dir, file), "utf8"), tip = () => { const head = read(".git/HEAD").trim(); return head.startsWith("ref: ") ? read(`.git/${head.slice(5)}`).trim() : head; };
  await g("init", "-q", "-b", "main"); appendFileSync(path.join(dir, ".git/config"), `[user]\n\tname = Relay\n\temail = relay@example.com\n[core]\n\tautocrlf = ${crlf}\n[commit]\n\tgpgsign = false\n`);
  return { dir, g, fail, put, commit, read, at: (file: string) => path.join(dir, file) };
}
/** 시험용 Git 서비스. 되돌린 새 파일은 사용자의 휴지통에 넣지 않고 지우며, 그 경로를 gone에 남긴다. */
export function service(more: Partial<GitService> = {}): GitService & { gone: string[] } {
  const gone: string[] = [], bin = (targets: string[]) => { for (const at of targets) { gone.push(at); rmSync(at, { force: true }); } return { recycled: true, failed: [] }; };
  return { working: () => [], turns: "없는 폴더", runs: new GitRuns(), discards: new Discards(bin), gone, ...more };
}
/** 화면이 하듯 실행 하나를 부탁한다. 답은 끝날 때까지 바뀌는 그 실행이다. */
export async function begin(to: GitService, at: string, action: unknown, id: string = crypto.randomUUID()): Promise<GitRun> {
  return (await serveGit(to, "POST", "/api/v1/git/runs", {}, { path: at, id, action }, null) as { body: { run: GitRun } }).body.run;
}
export async function ended(run: GitRun): Promise<GitRun> { while (run.state === "running") await Bun.sleep(20); return run; }
/** 부탁하고 끝날 때까지 기다린다. */
export const act = async (to: GitService, at: string, action: unknown, id?: string) => ended(await begin(to, at, action, id));

/** 이 파일들을 첫 커밋으로 담은 저장소와, 그것을 화면처럼 보고 고르고 부탁하는 손 */
export async function desk(files: Record<string, string>, more: Partial<GitService> = {}) {
  const r = await fresh(), to = service(more);
  for (const file of Object.keys(files)) if (file.includes("/")) mkdirSync(r.at(file.slice(0, file.lastIndexOf("/"))), { recursive: true });
  await r.commit("처음", files);
  const get = async <T>(name: string, query: Record<string, string> = {}) => (await serveGit(to, "GET", `/api/v1/git/${name}`, { path: r.dir, ...query }, null, null) as { body: T }).body;
  const seen = async () => (await get<GitStatus>("status")).files, head = async () => (await r.g("rev-parse", "HEAD")).trim();
  const picks = async (...names: string[]): Promise<GitPick[]> => { const all = (await seen()).filter(({ file }) => !names.length || names.includes(file)); expect(all).toHaveLength(names.length || all.length); return all.map(({ file, oldFile, stamp }) => ({ file, stamp, ...(oldFile ? { oldFile } : {}) })); };
  return {
    r, to, get, head, picks, run: (action: unknown) => act(to, r.dir, action), begin: (action: unknown) => begin(to, r.dir, action),
    stop: (run: GitRun) => serveGit(to, "POST", `/api/v1/git/runs/${run.id}/cancel`, {}, { path: r.dir }, null),
    /** 변경 목록을 사람이 읽을 글로 */
    list: async () => (await seen()).map(({ change, file, oldFile }) => `${change} ${oldFile ? `${oldFile} → ` : ""}${file}`).sort(),
    commit: async (files: GitPick[], more: Record<string, unknown> = {}) => act(to, r.dir, { do: "commit", message: "고른 것", amend: false, head: await head(), files, push: false, ...more }),
    discard: async (...names: string[]) => act(to, r.dir, { do: "discard", files: await picks(...names) }),
    branch: async () => (await r.g("branch", "--show-current")).trim(),
    /** 지금 커밋에 든 파일. 실행 권한이 있으면 뒤에 *를 붙인다. */
    tree: async () => (await r.g("ls-tree", "-r", "HEAD")).trim().split("\n").map((line) => `${line.split("\t")[1]}${line.startsWith("100755") ? "*" : ""}`).sort(),
    left: async () => (await r.g("status", "--porcelain")).split("\n").filter(Boolean).sort(),
    disk: (at = ""): string[] => { const walk = (at: string): string[] => readdirSync(r.at(at || "."), { withFileTypes: true }).filter((one) => one.name !== ".git").flatMap((one) => (one.isDirectory() ? walk(`${at}${one.name}/`) : [`${at}${one.name}`])); return walk(at).sort(); },
  };
}
export type Desk = Awaited<ReturnType<typeof desk>>;
