import { existsSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { badBranchName, GIT_MAX_COMMITS, GIT_MAX_FILES, GIT_MAX_FOLDERS, parseLineRanges, pcGitRequest, RelayError, type GitAction, type GitContent, type GitPick, type GitRepo, type GitStatus } from "@relay/core";
import { localPath } from "../files/files.service";
import { commitPicks } from "./commit";
import { EMPTY, IMAGE_TYPES, readContent, WORK } from "./content";
import { BOT_RUN_ID } from "../bots/native/store";
import { listOf, type Discards } from "./discard";
import { git, gitError, gitText } from "./git";
import { readBranches, readCommit, readLog, readStashes } from "./history";
import { combine, readConflict, type MergeAction } from "./merge";
import { branchOf, doingOf, innerPath, rebasingBranch, repoInfo, repoOf, type Repo } from "./repo";
import { runError, type GitRuns, type Work } from "./runs";
import { readStatus } from "./status";
import { push, sync, type SyncAction } from "./sync";
import { readTurn, turnContent, turnObjects } from "./turns";

/* Git 요청을 검사하고 나누는 곳. 이 PC의 화면(src/web/server.ts)과 다른 PC의 화면(src/remote/agent.ts)이 같은 것을 부른다. */

export interface GitService { /** 그 폴더에서 지금 일하는 봇의 이름 */ working(root: string): string[]; /** 봇의 차례마다 바뀐 파일의 기록이 모인 폴더 */ turns: string; runs: GitRuns; discards: Discards }
export type GitResult = { status: number; body: unknown; etag?: string } | { status: 200; bytes: Uint8Array<ArrayBuffer>; type: string; etag: string };

/** 읽기 요청 하나에 주는 시간. git을 여러 번 부르는 요청도 이 안에 끝난다. 다른 PC로 가는 답은 60초 안에 시작돼야 한다. */
const READ_MS = 50_000;
/** 저장소가 아닌 폴더에서 저장소를 찾아 볼 아래 폴더의 수와, 답에 넣을 저장소의 수 */
const LOOK = 1_000, SHOWN = 50;
const MAX_IMAGE = 20 * 1024 * 1024, MAX_MESSAGE = 100_000, MAX_STASH = 500, MAX_PICKS = 100;
/** 실행을 시작한 답을 이만큼 미룬다. 그 안에 끝나면 끝난 모습으로 답해 다시 묻지 않게 한다. */
const SETTLE_MS = 400;
const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, RUN = /^[A-Za-z0-9_-]{1,64}$/;

const wrong = (message: string) => new RelayError("INVALID_ARGUMENT", message, 2, 400);
const unknown = (message: string) => new RelayError("NOT_FOUND", message, 3, 404);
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

/** 봇의 차례 하나가 남긴 기록의 폴더. 없는 차례면 읽을 때 알린다. */
function turnDir({ turns }: GitService, run: string | undefined): string {
  if (!BOT_RUN_ID.test(run ?? "")) throw wrong("봇 차례의 번호가 올바르지 않습니다.");
  return path.join(turns, run!);
}

/** 커밋에 넣거나 되돌릴 파일들. 화면이 본 때(stamp)와 고른 줄이 함께 온다. */
function picksOf(value: unknown): GitPick[] {
  if (!Array.isArray(value) || value.length > GIT_MAX_FILES) throw wrong(`파일은 ${GIT_MAX_FILES}개까지 보낼 수 있습니다.`);
  return value.map((item: unknown): GitPick => {
    const { file, oldFile, stamp, lines, ...rest } = (item ?? {}) as Record<string, unknown>, { digest, ranges } = (lines ?? {}) as Record<string, unknown>, found = lines === undefined ? null : parseLineRanges(ranges);
    if (Object.keys(rest).length || typeof stamp !== "string" || (lines !== undefined && (typeof digest !== "string" || !found?.length))) throw wrong("고른 파일의 형식이 올바르지 않습니다.");
    return { file: inside(file), ...(oldFile === undefined ? {} : { oldFile: inside(oldFile) }), stamp, ...(found ? { lines: { digest: digest as string, ranges: found } } : {}) };
  });
}
/** 브랜치나 원격의 이름. 명령의 옵션이나 다른 뜻으로 읽힐 이름은 여기서 거른다. */
function named(value: unknown): string {
  if (typeof value !== "string" || badBranchName(value)) throw wrong("브랜치나 원격의 이름이 올바르지 않습니다.");
  return value;
}
/** 켜고 끄는 값. 주지 않으면 끈 것이다. */
function flag(value: unknown): boolean {
  if (value !== undefined && typeof value !== "boolean") throw wrong("작업의 형식이 올바르지 않습니다.");
  return value === true;
}
type Asked = SyncAction | MergeAction | Extract<GitAction, { do: "commit" | "discard" | "restore" }>;
/** 화면이 부탁한 일을 검사한다. 모르는 일이면 404로 답한다. 그 일이 생기기 전의 Relay와 같은 답이라 화면이 옛 버전이라고 알릴 수 있다. */
function actionOf(value: unknown): Asked {
  const { do: name, ...given } = (value ?? {}) as Record<string, unknown>;
  const only = (...keys: string[]) => { const extra = Object.keys(given).filter((key) => !keys.includes(key)); if (extra.length) throw wrong(`허용하지 않는 값: ${extra.join(", ")}`); };
  if (name === "commit") {
    only("message", "amend", "head", "files", "push");
    const message = typeof given.message === "string" ? given.message.trim() : "", { amend, head, push } = given, files = picksOf(given.files);
    if (!message || message.length > MAX_MESSAGE) throw wrong(`커밋 메시지는 1자에서 ${MAX_MESSAGE.toLocaleString()}자까지입니다.`);
    if (typeof amend !== "boolean" || typeof push !== "boolean" || (head !== null && !OID.test(String(head)))) throw wrong("커밋의 형식이 올바르지 않습니다.");
    if (!files.length && !amend) throw wrong("커밋할 파일을 고르세요.");
    return { do: name, message, amend, head: head as string | null, files, push };
  }
  if (name === "discard") {
    only("files");
    const files = picksOf(given.files);
    if (!files.length) throw wrong("되돌릴 파일을 고르세요.");
    return { do: name, files };
  }
  if (name === "restore") {
    only("discard");
    if (typeof given.discard !== "string" || !given.discard) throw wrong("되살릴 번호가 올바르지 않습니다.");
    return { do: name, discard: given.discard };
  }
  if (name === "fetch") {
    only("review");
    if (given.review === undefined) return { do: name };
    const { branch, head, upstream, ...rest } = (given.review ?? {}) as Record<string, unknown>;
    if (Object.keys(rest).length || typeof head !== "string") throw wrong("검토할 브랜치의 형식이 올바르지 않습니다.");
    return { do: name, review: { branch: named(branch), head: commitId(head), upstream: named(upstream) } };
  }
  if ((name === "pull" || name === "push") && given.reviewed !== undefined) {
    if (name === "push") only("reviewed");
    else only("how", "reviewed");
    const { branch, head, upstream, tip, ...rest } = (given.reviewed ?? {}) as Record<string, unknown>;
    if ((name === "pull" && given.how !== "merge") || Object.keys(rest).length || typeof head !== "string" || typeof tip !== "string") throw wrong("검토한 커밋의 형식이 올바르지 않습니다.");
    const reviewed = { branch: named(branch), head: commitId(head), upstream: named(upstream), tip: commitId(tip) };
    return name === "push" ? { do: name, reviewed } : { do: name, how: "merge", reviewed };
  }
  if (name === "pull") {
    only("how");
    const how = (["ff", "merge", "rebase"] as const).find((one) => one === given.how);
    if (!how) throw wrong("가져올 방법이 올바르지 않습니다.");
    return { do: name, how };
  }
  if (name === "push") {
    only("remote", "branch");
    return { do: name, ...(given.remote === undefined ? {} : { remote: named(given.remote) }), ...(given.branch === undefined ? {} : { branch: named(given.branch) }) };
  }
  if (name === "switch") {
    only("branch", "start", "track");
    if (given.start !== undefined && given.track !== undefined) throw wrong("갈라질 커밋과 따라갈 원격 브랜치는 하나만 고르세요.");
    return { do: name, branch: named(given.branch), ...(given.start === undefined ? {} : { start: commitId(String(given.start)) }), ...(given.track === undefined ? {} : { track: named(given.track) }) };
  }
  if (name === "branch") { only("branch", "start"); return { do: name, branch: named(given.branch), start: commitId(String(given.start)) }; }
  if (name === "branch-rename") { only("branch", "name"); return { do: name, branch: named(given.branch), name: named(given.name) }; }
  if (name === "branch-delete") {
    only("branch", "force");
    if (typeof given.force !== "boolean") throw wrong("브랜치를 지우는 형식이 올바르지 않습니다.");
    return { do: name, branch: named(given.branch), force: given.force };
  }
  if (name === "stash") {
    only("message", "untracked");
    const message = typeof given.message === "string" ? given.message.trim().replace(/\s+/g, " ") : null;
    if (message === null || message.length > MAX_STASH || typeof given.untracked !== "boolean") throw wrong(`스태시에 적을 글은 ${MAX_STASH}자까지입니다.`);
    return { do: name, message, untracked: given.untracked };
  }
  if (name === "stash-apply" || name === "stash-drop") {
    only("stash", ...(name === "stash-apply" ? ["keep"] : []));
    if (given.keep !== undefined && typeof given.keep !== "boolean") throw wrong("스태시를 꺼내는 형식이 올바르지 않습니다.");
    return { do: name, stash: commitId(String(given.stash)), ...(given.keep ? { keep: true } : {}) };
  }
  if (name === "merge") { only("branch", "remote"); return { do: name, branch: named(given.branch), remote: flag(given.remote) }; }
  if (name === "rebase") { only("branch", "remote", "force"); return { do: name, branch: named(given.branch), remote: flag(given.remote), force: flag(given.force) }; }
  if (name === "cherry-pick" || name === "revert") {
    only("commits");
    if (!Array.isArray(given.commits) || !given.commits.length || given.commits.length > MAX_PICKS) throw wrong(`커밋은 한 번에 1개에서 ${MAX_PICKS}개까지 고를 수 있습니다.`);
    return { do: name, commits: given.commits.map((id: unknown) => commitId(String(id))) };
  }
  if (name === "resolve") {
    only("file", "stamp", "how", "text");
    const how = (["text", "mine", "theirs", "delete", "work"] as const).find((one) => one === given.how), { stamp, text } = given;
    if (!how || typeof stamp !== "string" || (how === "text" ? typeof text !== "string" : text !== undefined)) throw wrong("충돌을 푸는 형식이 올바르지 않습니다.");
    return { do: name, file: inside(given.file), stamp, how, ...(how === "text" ? { text: text as string } : {}) };
  }
  if (name === "unresolve") { only("file"); return { do: name, file: inside(given.file) }; }
  if (name === "continue" || name === "skip" || name === "abort") {
    only("state");
    const state = (["merge", "rebase", "cherry-pick", "revert"] as const).find((one) => one === given.state);
    if (!state) throw wrong("하던 일이 올바르지 않습니다.");
    return { do: name, state };
  }
  throw unknown("이 Relay가 모르는 작업입니다.");
}
const MERGES: ReadonlySet<string> = new Set<MergeAction["do"]>(["merge", "rebase", "cherry-pick", "revert", "resolve", "unresolve", "continue", "skip", "abort"]);
const isMerge = (action: Asked): action is MergeAction => MERGES.has(action.do);
/** ask는 이 PC의 화면에서 사람이 시켜, 로그인 창을 띄워도 된다는 뜻이다. */
const workOf = ({ discards }: GitService, repo: Repo, id: string, action: Asked, ask: boolean): Work => async (job) => {
  if (action.do === "discard") return discards.discard(repo, id, action.files, job);
  if (action.do === "restore") return discards.restore(repo, action.discard, job);
  if (isMerge(action)) return combine(repo, id, action, { ...job, ask }, discards);
  if (action.do !== "commit") return sync(repo, action, { ...job, ask });
  const made = await commitPicks(repo, action, { ...job, ask }, { id, hold: (names) => discards.hold(repo, id, names, job) });
  // 커밋은 이미 됐다. 보내지 못해도 실패로 끝내지 않고 까닭을 따로 적는다.
  try { return action.push ? { ...made, ...await push(repo, {}, { ...job, ask }) } : made; } catch (error) { return { ...made, unsent: runError(error) }; }
};

/** 실행 기록에 적을 한 줄. 되돌리기의 번호는 그 실행의 번호와 같다. */
async function aboutOf({ runs }: GitService, repo: Repo, action: Asked): Promise<string> {
  const subject = async (commit: string) => (await gitText(repo.root, ["log", "-1", "--no-show-signature", "--format=%s", commit, "--"]).catch(() => "")).trim().slice(0, 200);
  if (action.do === "commit") return action.message.split("\n")[0]!.slice(0, 200);
  if (action.do === "discard") return listOf(action.files.map((pick) => pick.file), 1);
  if (action.do === "restore") return runs.get(action.discard, repo)?.about ?? "";
  if (action.do === "stash") return action.message;
  if (action.do === "stash-apply" || action.do === "stash-drop") return subject(action.stash);
  if ("commits" in action) return `${await subject(action.commits[0]!)}${action.commits.length > 1 ? ` 외 ${action.commits.length - 1}개` : ""}`;
  if (action.do === "resolve" || action.do === "unresolve") return action.file;
  if ("state" in action) return (action.state === "rebase" ? rebasingBranch(repo) : (await doingOf(repo))?.theirs) ?? "";
  if (action.do === "branch-rename") return `${action.branch} → ${action.name}`;
  if (action.do === "pull" || action.do === "push") return await branchOf(repo) ?? "";
  return action.do === "fetch" ? "" : action.branch;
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

/** 모르는 경로면 null이다. match는 화면이 이미 받은 답의 ETag다. from이 screen이면 이 PC의 화면에서 사람이 부른 것이고, relay면 다른 PC나 휴대폰에서 온 것이라 이 PC에 창을 띄우지 않는다. */
export async function serveGit(service: GitService, method: string, pathname: string, query: Record<string, string>, body: unknown, match: string | null, from: "screen" | "relay" = "relay"): Promise<GitResult | null> {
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
  const [, id, cancel] = /^runs(?:\/([^/]+)(\/cancel)?)?$/.exec(name) ?? [];
  if (name === "runs" || id) {
    if (method === "GET") {
      only("path");
      const repo = await open(query.path, signal), run = id && service.runs.get(id, repo);
      if (id && !run) throw unknown("그 실행의 기록이 없습니다.");
      return { status: 200, body: id ? { run } : { items: service.runs.list(repo) } };
    }
    only();
    const { path: at, id: given, action, ...rest } = (body ?? {}) as Record<string, unknown>;
    if (Object.keys(rest).length || (cancel ? given !== undefined || action !== undefined : typeof given !== "string" || !RUN.test(given))) throw wrong("{ path, id, action } 형식으로 보내세요.");
    if (cancel) {
      const run = service.runs.cancel(id!, await open(at, signal));
      if (!run) throw unknown("그 실행의 기록이 없습니다.");
      return { status: 200, body: { run } };
    }
    const wanted = actionOf(action), repo = await open(at, signal), work = workOf(service, repo, given as string, wanted, from === "screen"), about = await aboutOf(service, repo, wanted);
    // 바꾸기 전에 묻기 시작한 목록을 바꾼 뒤의 화면과 나눠 쓰지 않는다.
    const run = service.runs.start(given as string, repo, wanted.do, about, async (job) => { try { return await work(job); } finally { asking.clear(); } });
    await service.runs.settle(run.id, SETTLE_MS);
    return { status: 202, body: { run } };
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
    only("path", "file", ...(query.turn ? ["turn"] : ["oldFile", "before", "after"]));
    const repo = await open(query.path, signal);
    // 봇의 차례는 앞과 뒤의 내용을 기록이 안다.
    if (query.turn) return { status: 200, body: await turnContent(repo, turnDir(service, query.turn), inside(query.file), signal) };
    const { mode: _, ...content } = await readContent(repo, { file: inside(query.file), ...(query.oldFile ? { oldFile: inside(query.oldFile) } : {}), before: revision(query.before), after: revision(query.after) }, signal);
    return { status: 200, body: content satisfies GitContent };
  }
  if (name === "turn") {
    only("path", "run");
    return { status: 200, body: await readTurn(await open(query.path, signal), turnDir(service, query.run)) };
  }
  if (name === "conflict") {
    only("path", "file");
    return { status: 200, body: await readConflict(await open(query.path, signal), inside(query.file), signal) };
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
    only("path", "blob", "type", "turn");
    const { blob = "", type = "" } = query, etag = `"${blob}"`;
    if (!OID.test(blob) || !IMAGE_TYPES.has(type)) throw wrong("그림의 번호나 형식이 올바르지 않습니다.");
    const repo = await open(query.path, signal);
    if (match === etag) return { status: 304, body: null, etag };
    const reply = await git(repo.root, ["cat-file", "blob", blob], { signal, max: MAX_IMAGE, ...(query.turn ? { env: await turnObjects(repo, turnDir(service, query.turn)) } : {}) });
    if (reply.code !== 0) throw gitError(reply);
    return { status: 200, bytes: reply.out, type, etag };
  }
  return null;
}
