import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { GIT_MAX_COMMITS, GIT_MAX_FOLDERS, pcGitRequest, RelayError, type GitContent, type GitRepo, type GitStatus } from "@relay/core";
import { localPath } from "../files/files.service";
import { EMPTY, IMAGE_TYPES, readContent, WORK } from "./content";
import { git, gitError } from "./git";
import { readBranches, readCommit, readLog, readStashes } from "./history";
import { innerPath, repoInfo, repoOf, type Repo } from "./repo";
import { readStatus } from "./status";

/* Git 요청을 검사하고 나누는 곳. 이 PC의 화면(src/web/server.ts)과 다른 PC의 화면(src/remote/agent.ts)이 같은 것을 부른다. */

export interface GitService { /** 그 폴더에서 지금 일하는 봇의 이름 */ working(root: string): string[] }
export type GitResult = { status: number; body: unknown; etag?: string } | { status: 200; bytes: Uint8Array<ArrayBuffer>; type: string; etag: string };

/** 읽기 요청 하나에 주는 시간. git을 여러 번 부르는 요청도 이 안에 끝난다. 다른 PC로 가는 답은 60초 안에 시작돼야 한다. */
const READ_MS = 50_000;
/** 저장소가 아닌 폴더에서 저장소를 찾아 볼 아래 폴더의 수와, 답에 넣을 저장소의 수 */
const LOOK = 1_000, SHOWN = 50;
const MAX_IMAGE = 20 * 1024 * 1024;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const wrong = (message: string) => new RelayError("INVALID_ARGUMENT", message, 2, 400);
const codeOf = (error: unknown) => (error instanceof RelayError ? error.code : null);
/** 파일을 가리키면 그 파일이 든 폴더에서 저장소를 찾는다. */
const folderOf = (target: string) => { try { return statSync(target).isDirectory() ? target : path.dirname(target); } catch { return target; } };
/** 받은 경로가 속한 저장소. 최상위가 시험 환경에서 허용한 곳 밖이거나 네트워크 폴더면 거절한다. */
async function open(value: unknown, signal: AbortSignal): Promise<Repo> {
  const repo = await repoOf(folderOf(localPath(value)), signal);
  localPath(repo.root);
  return repo;
}
function inside(value: unknown): string {
  const file = innerPath(value);
  if (!file) throw wrong("저장소 안의 파일 경로가 올바르지 않습니다.");
  return file;
}
/** 비교할 판. 커밋(또는 나무)의 전체 해시, 작업 파일, 없음 가운데 하나다. */
function revision(value: string | undefined): string {
  if (value !== WORK && value !== EMPTY && !OID.test(value ?? "")) throw wrong("비교할 커밋이 올바르지 않습니다.");
  return value!;
}

/** 커밋 하나의 전체 해시. 이름이나 짧은 해시는 받지 않는다. */
function commitId(value: string | undefined): string {
  if (!OID.test(value ?? "")) throw wrong("커밋의 해시가 올바르지 않습니다.");
  return value!;
}

/** 폴더에서 보일 저장소. 폴더가 저장소에 들어 있으면 그 저장소, 아니면 바로 아래 폴더에 있는 저장소들이다. */
type Found = { /** 폴더가 저장소 안이다. repos는 그 저장소 하나다. */ inside: boolean; repos: GitRepo[] };
async function reposIn(folder: string, signal: AbortSignal): Promise<Found> {
  const info = async (at: string): Promise<GitRepo | null> => {
    try { return await repoInfo(await open(at, signal), signal); } catch (error) {
      if (codeOf(error) === "GIT_MISSING") throw error;
      // 소유자가 달라 git이 열지 않는 저장소도 보인다. 열면 까닭과 고치는 법을 알린다.
      return codeOf(error) === "GIT_UNSAFE" ? { path: at, name: path.basename(at) || at, branch: null, head: null, state: null } : null;
    }
  };
  const own = await info(folder);
  if (own) return { inside: true, repos: [own] };
  const inner = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = inner.filter((entry) => entry.isDirectory()).slice(0, LOOK).map((entry) => path.join(folder, entry.name)).filter((at) => existsSync(path.join(at, ".git"))).slice(0, SHOWN);
  return { inside: false, repos: (await Promise.all(found.map(info))).filter((repo) => repo !== null) };
}

/** 돌고 있는 변경 목록. 여러 화면이 한꺼번에 물으면 git을 한 번만 띄우고 답을 나눠 쓴다. */
const asking = new Map<string, Promise<{ body: GitStatus; etag: string }>>();
function statusOf(service: GitService, folder: string, signal: AbortSignal) {
  const known = asking.get(folder);
  if (known) return known;
  const run = (async () => {
    const repo = await open(folder, signal), body = await readStatus(repo, signal, service.working(repo.root));
    // 걸린 시간은 매번 달라지므로 바뀌었는지 보는 값에서 뺀다.
    return { body, etag: `"${Bun.hash(JSON.stringify({ ...body, took: 0 })).toString(36)}"` };
  })().finally(() => { if (asking.get(folder) === run) asking.delete(folder); });
  asking.set(folder, run);
  return run;
}

/** 답을 내보낼 응답으로 만든다. 그림은 문서로 열어도 아무것도 실행하지 못하게 한다. */
export function gitResponse(result: GitResult, base: Record<string, string>): Response {
  const headers = { ...base, ...(result.etag ? { ETag: result.etag } : {}) };
  if ("bytes" in result) return new Response(result.bytes, { headers: { ...headers, "Content-Type": result.type, "Content-Security-Policy": "default-src 'none'; sandbox" } });
  return result.status === 304 ? new Response(null, { status: 304, headers }) : Response.json(result.body, { status: result.status, headers });
}

/** 모르는 경로면 null이다. match는 화면이 이미 받은 답의 ETag다. */
export async function serveGit(service: GitService, method: string, pathname: string, query: Record<string, string>, body: unknown, match: string | null): Promise<GitResult | null> {
  if (!pcGitRequest(method, pathname)) return null;
  const signal = AbortSignal.timeout(READ_MS), name = pathname.slice("/api/v1/git/".length);
  const only = (...keys: string[]) => { const extra = Object.keys(query).filter((key) => !keys.includes(key)); if (extra.length) throw wrong(`허용하지 않는 query: ${extra.join(", ")}`); };
  if (name === "repos") {
    only();
    const paths = (body as { paths?: unknown } | null)?.paths;
    if (!Array.isArray(paths) || paths.length > GIT_MAX_FOLDERS) throw wrong(`{ paths } 형식으로 폴더를 ${GIT_MAX_FOLDERS}개까지 보내세요.`);
    const seen = new Map<string, Promise<Found>>();
    const items = await Promise.all(paths.map(async (value: unknown) => {
      const folder = localPath(value), found = seen.get(folder) ?? reposIn(folder, signal);
      seen.set(folder, found);
      return { path: folder, ...await found };
    }));
    return { status: 200, body: { items } };
  }
  if (name === "repo") {
    only("path");
    return { status: 200, body: await repoInfo(await open(query.path, signal), signal) };
  }
  if (name === "status") {
    only("path");
    const { body: found, etag } = await statusOf(service, localPath(query.path), signal);
    return match === etag ? { status: 304, body: null, etag } : { status: 200, body: found, etag };
  }
  if (name === "content") {
    only("path", "file", "oldFile", "before", "after");
    const repo = await open(query.path, signal);
    const { mode: _, ...content } = await readContent(repo, { file: inside(query.file), ...(query.oldFile ? { oldFile: inside(query.oldFile) } : {}), before: revision(query.before), after: revision(query.after) }, signal);
    return { status: 200, body: content satisfies GitContent };
  }
  if (name === "log") {
    only("path", "max", "file", "tip");
    const max = Number(query.max);
    if (!Number.isInteger(max) || max < 1 || max > GIT_MAX_COMMITS) throw wrong(`한 번에 읽을 커밋은 1개에서 ${GIT_MAX_COMMITS}개까지입니다.`);
    const { log, etag } = await readLog(await open(query.path, signal), { max, ...(query.file ? { file: inside(query.file) } : {}), ...(query.tip ? { tip: commitId(query.tip) } : {}) }, match, signal);
    return log ? { status: 200, body: log, etag } : { status: 304, body: null, etag };
  }
  if (name === "commit") {
    only("path", "id", "base");
    return { status: 200, body: await readCommit(await open(query.path, signal), commitId(query.id), query.base ? commitId(query.base) : null, signal) };
  }
  if (name === "branches" || name === "stashes") {
    only("path");
    const repo = await open(query.path, signal);
    return { status: 200, body: name === "branches" ? await readBranches(repo, signal) : { items: await readStashes(repo, signal) } };
  }
  if (name === "blob") {
    only("path", "blob", "type");
    const { blob = "", type = "" } = query, etag = `"${blob}"`;
    if (!OID.test(blob) || !IMAGE_TYPES.has(type)) throw wrong("그림의 번호나 형식이 올바르지 않습니다.");
    const repo = await open(query.path, signal);
    if (match === etag) return { status: 304, body: null, etag };
    const reply = await git(repo.root, ["cat-file", "blob", blob], { signal, max: MAX_IMAGE });
    if (reply.code !== 0) throw gitError(reply);
    return { status: 200, bytes: reply.out, type, etag };
  }
  return null;
}
