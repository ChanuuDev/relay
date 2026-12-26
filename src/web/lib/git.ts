import { useCallback, useMemo } from "react";
import { useIsFetching, useQueries, useQuery, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitBranches, GitCommitDetail, GitConflict, GitContent, GitFile, GitLog, GitRef, GitRepo, GitRun, GitStash, GitState as Unfinished, GitStatus, GitTurn } from "@relay/core";
import type { DiffLook } from "../components/apps/git-diff";
import { onIntent, type GitView, type Intents } from "./app-intent";
import { barePath, peerPath } from "./files";
import { ConnectionError } from "./queries";

/* Git 앱의 상태와 요청. 서버에서 읽는 것은 TanStack Query가, 사람이 고른 것은 useGit이 맡는다.
   path는 받은 그대로 둔다. 다른 PC의 저장소면 `peer:<기기>/<경로>`이고, 그대로 요청에 넣으면 그 PC로 간다. 보일 때만 barePath로 바꾼다. */

export type { GitContent, GitFile, GitRepo, GitRun, GitStatus };
export type RepoRef = { path: string; name: string };
/** 이력을 거르는 브랜치. 이름으로 들고 있어 브랜치에 커밋이 쌓여도 따라간다. */
export type Tip = Pick<GitRef, "kind" | "name">;

const API = "/api/v1/git/", KEY = "relay-git-v1", MAX_RECENT = 12;
export const DEFAULT_LOOK: DiffLook = { mode: "side-by-side", ignorePolicy: "DEFAULT", highlightPolicy: "BY_WORD", collapseUnchanged: true, softWraps: false, showWhitespaces: false };

// ── 상태 ──

type Prefs = {
  /** 마지막으로 연 저장소 */
  repo: RepoRef | null;
  look: DiffLook;
  /** 휴대폰에서 긴 줄을 바꿔 보인다. 화면이 좁아 처음부터 켜 두고, 데스크톱의 설정과 따로 기억한다. */
  phoneWrap: boolean;
  /** 변경 목록을 폴더로 묶어 본다. */
  folders: boolean;
  recent: RepoRef[];
};
interface GitState extends Prefs {
  /** 저장소를 찾고 있는 폴더. 저장소가 정해지면 null이 된다. */
  place: string | null;
  /** 저장소가 정해지면 고를 파일의 절대 경로 */
  wanted: string | null;
  /** 다른 앱이 마지막으로 연 때. 그보다 먼저 읽은 목록에 wanted가 없으면 새로 읽을 때까지 기다린다. */
  asked: number;
  view: GitView;
  /** 변경에서 고른 파일(저장소 안의 경로) */
  file: string | null;
  /** 이력에서 고른 커밋. null이면 데스크톱은 맨 앞의 커밋을 보이고 휴대폰은 목록을 보인다. */
  commit: string | null;
  /** 커밋 둘을 고르면 오래된 쪽. commit과의 차이를 보인다. */
  base: string | null;
  /** 고른 커밋에서 비교를 연 파일 */
  target: string | null;
  /** 이 파일의 이력만 보인다. */
  trace: string | null;
  /** trace를 물은 커밋. 그때의 이름으로 찾는다. null이면 지금 파일이다. */
  origin: string | null;
  /** 이 브랜치의 이력만 보인다. */
  tip: Tip | null;
  /** 보고 있는 봇의 차례(실행의 번호). 있는 동안에만 보기에 「봇의 차례」가 있다. */
  turn: string | null;
  /** 봇의 차례에서 고른 파일. null이면 데스크톱은 첫 파일을, 휴대폰은 목록을 보인다. */
  turned: string | null;
  /** 저장소가 정해지면 보일 봇의 차례나, 이력에서 보일 것. file은 절대 경로다. */
  seek: { turn?: string; file?: string; commit?: string } | null;
  open(intent: Intents["git"]): void;
  choose(repo: RepoRef): void;
  /** 찾던 폴더를 그만두고 보던 저장소로 돌아간다. */
  back(): void;
  select(file: string | null): void;
  /** 보기를 바꾼다. fresh면 그 보기의 첫 화면(목록)부터 보인다. */
  show(view: GitView, fresh?: boolean): void;
  pick(commit: string | null, base?: string | null): void;
  inspect(target: string | null): void;
  /** 파일 하나의 이력으로 들어가거나(null이면) 나온다. 커밋에서 들어오면 origin이 그 커밋이고, commit은 그 이력에서 고를 것이다. */
  follow(trace: string | null, origin?: string | null, commit?: string | null): void;
  narrow(tip: Tip | null): void;
  /** 봇의 차례에서 파일을 고른다. */
  turnTo(file: string | null): void;
  /** 봇의 차례를 닫고 변경으로 돌아간다. */
  endTurn(): void;
  setLook(next: Partial<DiffLook>): void;
  setPhoneWrap(on: boolean): void;
  setFolders(on: boolean): void;
  /** 최근 목록에서 지운다. */
  drop(path: string): void;
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const refOf = (value: unknown): RepoRef | null => { const found = value as Partial<RepoRef> | null; return found && text(found.path) && text(found.name) ? { path: found.path, name: found.name } : null; };
/** 저장한 값 가운데 아는 것만 받는다. 모르는 값이면 기본값이다. */
function lookOf(value: unknown): DiffLook {
  const found = (value && typeof value === "object" ? value : {}) as Partial<DiffLook>, one = <T extends string>(given: unknown, all: readonly T[], base: T) => (all.includes(given as T) ? given as T : base);
  return {
    mode: one(found.mode, ["side-by-side", "unified"], DEFAULT_LOOK.mode),
    ignorePolicy: one(found.ignorePolicy, ["DEFAULT", "TRIM_WHITESPACES", "IGNORE_WHITESPACES", "IGNORE_WHITESPACES_CHUNKS"], DEFAULT_LOOK.ignorePolicy),
    highlightPolicy: one(found.highlightPolicy, ["BY_LINE", "BY_WORD", "BY_WORD_SPLIT", "BY_CHAR", "DO_NOT_HIGHLIGHT"], DEFAULT_LOOK.highlightPolicy),
    collapseUnchanged: found.collapseUnchanged !== false, softWraps: found.softWraps === true, showWhitespaces: found.showWhitespaces === true,
  };
}
function loadPrefs(): Prefs {
  let saved: Partial<Record<keyof Prefs, unknown>> | null = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { /* 저장소를 못 읽으면 처음 값으로 연다. */ }
  return { repo: refOf(saved?.repo), look: lookOf(saved?.look), phoneWrap: saved?.phoneWrap !== false, folders: saved?.folders === true, recent: (Array.isArray(saved?.recent) ? saved.recent : []).map(refOf).filter((item) => item !== null).slice(0, MAX_RECENT) };
}

const NOWHERE = { commit: null, base: null, target: null, trace: null, origin: null } as const;

export const useGit = create<GitState>((set, get) => {
  const keep = (next: Partial<GitState>) => {
    set(next);
    const { repo, look, phoneWrap, folders, recent } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ repo, look, phoneWrap, folders, recent } satisfies Prefs)); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
  };
  return {
    ...loadPrefs(), ...NOWHERE, place: null, wanted: null, asked: 0, view: "changes", file: null, tip: null, turn: null, turned: null, seek: null,
    open: ({ path, file, view = "changes", commit, turn }) => {
      const { repo, recent, choose } = get(), known = [repo, ...recent].find((item) => item !== null && samePath(item.path, path));
      set(turn || view === "log" ? { wanted: null, asked: Date.now(), seek: turn ? { turn } : { ...(file ? { file } : {}), ...(commit ? { commit } : {}) } } : { wanted: file ?? null, asked: Date.now(), seek: null, view });
      // 아는 저장소는 다시 찾지 않는다. 보던 저장소면 보던 비교도 그대로 남는다.
      if (known) choose(known); else set({ place: path });
    },
    choose: (repo) => {
      const { path, name } = repo, { repo: now, recent, seek, view } = get(), same = samePath(now?.path ?? "", path);
      keep({
        repo: { path, name }, place: null, recent: [{ path, name }, ...recent.filter((item) => !samePath(item.path, path))].slice(0, MAX_RECENT), ...(same ? {} : { ...NOWHERE, file: null, tip: null, turn: null, turned: null, view: view === "turn" ? "changes" : view }),
        ...(seek?.turn ? { seek: null, view: "turn", turn: seek.turn, turned: null } : seek ? { ...NOWHERE, tip: null, seek: null, view: "log", commit: seek.commit ?? null, trace: seek.file ? insideRepo(path, seek.file) : null } : {}),
      });
    },
    back: () => set({ place: null, wanted: null, seek: null }),
    select: (file) => set({ file }),
    show: (view, fresh = false) => set({ view, ...(fresh ? { ...NOWHERE, file: null, turned: null } : {}) }),
    pick: (commit, base = null) => set({ commit, base, target: null }),
    inspect: (target) => set({ target }),
    follow: (trace, origin = null, commit = null) => set({ ...NOWHERE, view: "log", trace, origin, commit }),
    // 다른 브랜치를 고르면 그 브랜치의 맨 앞 커밋부터 보인다.
    narrow: (tip) => set({ ...NOWHERE, tip }),
    turnTo: (turned) => set({ turned }),
    endTurn: () => set({ turn: null, turned: null, view: get().view === "turn" ? "changes" : get().view }),
    setLook: (next) => keep({ look: { ...get().look, ...next } }),
    setPhoneWrap: (phoneWrap) => keep({ phoneWrap }),
    setFolders: (folders) => keep({ folders }),
    drop: (path) => keep({ recent: get().recent.filter((item) => !samePath(item.path, path)) }),
  };
});
onIntent("git", (intent) => useGit.getState().open(intent));

// ── 뒤로 가기(휴대폰) ──

/** 지금 보는 자리를 한 줄에 하나씩: 저장소, 보기, 그 보기에서 고른 것. 변경은 파일, 이력은 이력을 보는 파일·커밋·견줄 커밋·비교하는 파일이고(파일의 이력이면 마지막은 그것을 물은 커밋), 봇의 차례는 실행과 파일이다. 저장소를 고르기 전이면 null이다. */
export function gitPlace({ repo, place, view, file, trace, origin, commit, base, target, turn, turned }: Pick<GitState, "repo" | "place" | "view" | "file" | "trace" | "origin" | "commit" | "base" | "target" | "turn" | "turned">): string | null {
  if (!repo || place !== null) return null;
  return [repo.path, ...(view === "log" ? [view, trace, commit, base, trace === null ? target : origin] : view === "turn" ? [view, turn, turned] : file === null ? [] : [view, file])].map((part) => part ?? "").join("\n").replace(/\n+$/, "");
}
export function showGitPlace(item: string | null) {
  if (item === null) return;
  const [path = "", view, ...spot] = item.split("\n"), [one = null, two = null, three = null, four = null] = spot.map((part) => part || null), { repo, place, recent, choose } = useGit.getState();
  if (place !== null || !repo || !samePath(repo.path, path)) choose(recent.find((known) => samePath(known.path, path)) ?? { path, name: nameOf(flat(path)) });
  // 앞 버전이 브라우저의 방문 기록에 남긴 자리는 보기 없이 파일만 적혀 있다.
  useGit.setState(view === "log" ? { view, trace: one, commit: two, base: three, target: one ? null : four, origin: one ? four : null } : view === "turn" && one ? { view, turn: one, turned: two } : { view: "changes", file: view === "changes" ? one : view ?? null });
}
/** 다음 변경을 따라 파일을 넘기는 동안은 한 걸음으로 친다. 뒤로 가면 앞 파일이 아니라 그 파일들의 목록이다. */
export function sameGitStep(from: string, to: string) {
  const a = from.split("\n"), b = to.split("\n");
  return a.length === b.length && a.length === (a[1] === "log" ? 6 : a[1] === "turn" ? 4 : 3) && a.slice(0, -1).join("\n") === b.slice(0, -1).join("\n");
}

// ── 경로 ──

const flat = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "");
/** 견줄 때 쓰는 꼴. Windows의 경로는 글자의 크기와 나누는 표시가 달라도 같은 곳이다. */
export const pathKey = (path: string) => flat(path).toLowerCase();
export const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);
/** 저장소 안의 경로. 밖이면 null이다. */
export function insideRepo(repo: string, target: string): string | null {
  const root = flat(repo), at = flat(target);
  return at.length > root.length && at.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? at.slice(root.length + 1) : null;
}
/** 저장소 안의 파일을 다른 앱(뷰어·파일 탐색기)이 아는 경로로 바꾼다. */
export function fileAt(repo: string, file: string): string {
  const back = barePath(repo).includes("\\");
  return `${repo.replace(/[\\/]+$/, "")}${back ? "\\" : "/"}${back ? file.replaceAll("/", "\\") : file}`;
}
/** 이 절대 경로의 파일이 바뀌었으면 그 파일. */
export function changeAt(status: GitStatus | null, path: string): GitFile | null {
  const inner = status && insideRepo(status.repo.path, path);
  return inner ? status.files.find((item) => samePath(item.file, inner)) ?? null : null;
}
/** 파일 나무에 칠할 표시: 바뀐 파일과, 바뀐 파일이 든 폴더. pathKey로 찾는다. */
export function marksOf({ repo, files }: GitStatus) {
  const root = pathKey(repo.path), changed = new Map<string, GitFile>(), folders = new Set<string>();
  for (const file of files) {
    let at = `${root}/${pathKey(file.file)}`;
    changed.set(at, file);
    while ((at = at.slice(0, at.lastIndexOf("/"))).length > root.length && !folders.has(at)) folders.add(at);
  }
  return { changed, folders };
}
/** 하다가 멈춘 일 */
export const UNFINISHED: Record<Unfinished, string> = { merge: "합치는 중", rebase: "커밋을 다시 얹는 중", "cherry-pick": "커밋을 가져오는 중", revert: "커밋을 되돌리는 중" };
/** 지금 브랜치가 원격 브랜치와 얼마나 다른지 */
export function aboutBranch({ repo, upstream }: GitStatus): string {
  if (!repo.branch) return "브랜치를 벗어나 커밋 하나를 보고 있습니다(detached HEAD)";
  // 다시 얹는 동안에는 HEAD가 브랜치를 벗어나 있어 git이 차이를 알려 주지 않는다.
  if (repo.state === "rebase") return "커밋을 다시 얹는 중이라 원격과의 차이는 마친 뒤에 보입니다";
  if (!upstream) return "아직 원격과 이어지지 않은 브랜치";
  const { name, ahead, behind, gone } = upstream, apart = [behind && `${behind}개 뒤`, ahead && `${ahead}개 앞`].filter(Boolean).join(", ");
  return gone ? `원격 브랜치(${name})가 없습니다` : apart ? `원격 브랜치(${name})보다 ${apart}` : `원격 브랜치(${name})와 같습니다`;
}
/** 원격 브랜치의 이름(origin/기능/새것)을 원격과 브랜치로 나눈다. 원격의 이름에도 빗금이 들 수 있어 아는 원격 가운데 가장 긴 것으로 가른다. */
export function splitRemote(name: string, remotes: readonly string[]): [remote: string, branch: string] {
  const remote = remotes.filter((one) => name.startsWith(`${one}/`)).sort((a, b) => b.length - a.length)[0] ?? name.split("/")[0]!;
  return [remote, name.slice(remote.length + 1)];
}
/** 아직 풀지 않은 파일 */
export const tornOf = ({ files }: Pick<GitStatus, "files">) => files.filter((file) => file.change === "conflict");
export const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
export const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

// ── 요청 ──

/** 서버가 거절한 까닭. 화면은 code로 다음에 할 일을 고르고, output은 git이 낸 마지막 말이다. */
export class GitError extends Error {
  constructor(message: string, readonly code: string, readonly output: string | null, readonly status = 0) { super(message); this.name = "GitError"; }
}
export async function askGit(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { cache: "no-store", ...init }); } catch (error) { if (error instanceof TypeError) throw new ConnectionError(error); throw error; }
  if (response.ok || response.status === 304) return response;
  const { error } = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string; details?: { detail?: unknown } } };
  throw new GitError(error?.message ?? `HTTP ${response.status}`, error?.code ?? "", text(error?.details?.detail) ? error.details.detail : null, response.status);
}
export const gitUrl = (name: string, query?: Record<string, string>) => `${API}${name}${query ? `?${new URLSearchParams(query)}` : ""}`;
/** 그림의 주소. turn은 봇의 차례를 볼 때의 실행 번호다: 커밋하지 않은 그림은 저장소가 아니라 그 차례의 기록에 있다. */
export const blobUrl = (repo: string, blob: string, type: string, turn?: string) => gitUrl("blob", { path: repo, blob, type, ...(turn ? { turn } : {}) });

/** 저장소마다 마지막으로 받은 변경 목록. 바뀌지 않았으면 서버가 304로만 답한다. */
const seen = new Map<string, { etag: string; data: GitStatus }>();
export async function readStatus(repo: string, signal: AbortSignal): Promise<GitStatus> {
  const known = seen.get(repo), response = await askGit(gitUrl("status", { path: repo }), { signal, headers: known ? { "If-None-Match": known.etag } : {} });
  if (response.status === 304 && known) return known.data;
  const data = await response.json() as GitStatus, etag = response.headers.get("etag");
  seen.delete(repo);
  if (etag) seen.set(repo, { etag, data });
  if (seen.size > MAX_RECENT) seen.delete(seen.keys().next().value!);
  return data;
}

const COMMON = { retry: false, networkMode: "always" } as const;

/** 저장소의 변경 목록. live인 동안 되풀이해 읽는다. 큰 저장소일수록 뜸하게 묻는다. */
const statusQuery = (repo: string | null, live: boolean, every: number) => ({
  ...COMMON, queryKey: ["git", "status", repo], enabled: repo !== null && live, gcTime: 60_000,
  refetchInterval: ({ state }: { state: { data: GitStatus | undefined; error: Error | null } }) => Math.max(every, state.error ? 10_000 : (state.data?.took ?? 0) * 10),
  queryFn: ({ signal }: { signal: AbortSignal }) => readStatus(repo!, signal),
});
export const useGitStatus = (repo: string | null, live: boolean) => useQuery<GitStatus>({ ...statusQuery(repo, live, repo && peerPath(repo) ? 5_000 : 3_000), refetchOnWindowFocus: "always" });

/** 견줄 두 판. before가 null이면 견줄 것이 없는 첫 커밋이고, after가 WORK면 지금 파일이다. turn이면 그 실행을 시작하기 전과 끝난 뒤다. */
export type Versions = { before: string | null; after: string; turn?: undefined } | { turn: string };
/** 두 판을 가리키는 이름 둘 */
export const endsOf = (versions: Versions): [before: string | null, after: string] => (versions.turn !== undefined ? ["turn", versions.turn] : [versions.before, versions.after]);
export const WORK = "work";
/** 저장소에서만 뺀 파일(git rm --cached)은 작업 폴더에 남아 있다. 커밋하면 사라지는 파일이므로 지금 파일이 아니라 없는 것과 견준다. */
const dropped = (file: GitFile | null, versions: Versions) => versions.turn === undefined && versions.after === WORK && file?.change === "deleted";
export const contentQuery = (repo: string, file: GitFile | null, versions: Versions) => ({
  ...COMMON, queryKey: ["git", "content", repo, file?.file, file?.oldFile, ...endsOf(versions), file?.stamp, dropped(file, versions)], staleTime: Infinity, gcTime: 30_000,
  queryFn: async ({ signal }: { signal: AbortSignal }) => await (await askGit(gitUrl("content", { path: repo, file: file!.file, ...(versions.turn !== undefined ? { turn: versions.turn } : { ...(file!.oldFile ? { oldFile: file!.oldFile } : {}), before: versions.before ?? "empty", after: dropped(file, versions) ? "empty" : versions.after }) }), { signal })).json() as GitContent,
});
/** 충돌한 파일의 세 쪽. 파일이 바뀐 때만 다시 읽고, 읽는 동안에는 같은 파일의 앞의 것을 그대로 둔다. */
export const useGitConflict = (repo: string, { file, stamp }: GitFile) => useQuery({
  ...COMMON, queryKey: ["git", "conflict", repo, file, stamp], staleTime: Infinity, gcTime: 30_000, refetchOnWindowFocus: false,
  queryFn: async ({ signal }: { signal: AbortSignal }) => await (await askGit(gitUrl("conflict", { path: repo, file }), { signal })).json() as GitConflict,
  placeholderData: (last: GitConflict | undefined, query) => (query?.queryKey[2] === repo && query.queryKey[3] === file ? last : undefined),
});
/** 고른 파일의 두 글. 파일이나 커밋이 바뀐 때만 다시 읽는다. 지금 파일을 다시 읽는 동안에는 같은 파일의 앞 글을 그대로 둔다. */
export const useGitContent = (repo: string, file: GitFile | null, versions: Versions) => useQuery({
  ...contentQuery(repo, file, versions), enabled: file !== null && file.special !== "repo", refetchOnWindowFocus: false,
  placeholderData: (last: GitContent | undefined, query) => (endsOf(versions)[1] === WORK && query?.queryKey[2] === repo && query.queryKey[3] === file?.file && query.queryKey[6] === WORK ? last : undefined),
});

// ── 이력 ──

/** 저절로 되풀이해 읽지 않는다. 화면이 새로 읽을 때를 알리고(git-log.tsx), 브라우저의 창으로 돌아올 때 읽는다. */
const HISTORY = { ...COMMON, staleTime: Infinity, gcTime: 120_000, refetchOnWindowFocus: "always", structuralSharing: false } as const;
type Known<T> = { etag: string | null; found: T };
/** 이력. 브랜치와 태그가 그대로면 서버는 304로만 답하고, 받아 둔 것을 그대로 쓴다. 더 읽거나 브랜치를 바꾸는 동안에는 앞의 것을 보인다. */
export const useGitLog = (repo: string, { max, file, tip }: { max: number; file: string | null; tip: string | null }, live: boolean) => useQuery({
  ...HISTORY, queryKey: ["git", "log", repo, file, tip, max], enabled: live, select: ({ found }: Known<GitLog>) => found,
  placeholderData: (last: Known<GitLog> | undefined, query) => (query?.queryKey[2] === repo && query.queryKey[3] === file ? last : undefined),
  queryFn: async ({ client, queryKey, signal }): Promise<Known<GitLog>> => {
    const known = client.getQueryData<Known<GitLog>>(queryKey);
    const response = await askGit(gitUrl("log", { path: repo, max: String(max), ...(file ? { file } : {}), ...(tip ? { tip } : {}) }), { signal, headers: known?.etag ? { "If-None-Match": known.etag } : {} });
    return response.status === 304 && known ? known : { etag: response.headers.get("etag"), found: await response.json() as GitLog };
  },
});
const read = async <T>(name: string, query: Record<string, string>, signal: AbortSignal) => await (await askGit(gitUrl(name, query), { signal })).json() as T;
export const useGitBranches = (repo: string, live: boolean) => useQuery({ ...HISTORY, queryKey: ["git", "branches", repo], enabled: live, queryFn: ({ signal }) => read<GitBranches>("branches", { path: repo }, signal) });
export const useGitStashes = (repo: string, live: boolean) => useQuery({ ...HISTORY, queryKey: ["git", "stashes", repo], enabled: live, queryFn: async ({ signal }) => (await read<{ items: GitStash[] }>("stashes", { path: repo }, signal)).items });
/** 커밋 하나. 커밋은 바뀌지 않으므로 한 번 읽은 것을 그대로 쓴다. */
export const commitQuery = (repo: string, id: string | null, base: string | null) => ({
  ...COMMON, queryKey: ["git", "commit", repo, id, base], staleTime: Infinity, gcTime: 120_000,
  queryFn: ({ signal }: { signal: AbortSignal }) => read<GitCommitDetail>("commit", { path: repo, id: id!, ...(base ? { base } : {}) }, signal),
});
export const useGitCommit = (repo: string, id: string | null, base: string | null) => useQuery({ ...commitQuery(repo, id, base), enabled: id !== null, refetchOnWindowFocus: false });
/** 봇의 차례 하나. 끝난 차례는 바뀌지 않는다. */
export const useGitTurn = (repo: string, run: string) => useQuery({ ...COMMON, queryKey: ["git", "turn", repo, run], staleTime: Infinity, gcTime: 120_000, refetchOnWindowFocus: false, queryFn: ({ signal }) => read<GitTurn>("turn", { path: repo, run }, signal) });
/** 이 저장소에서 한 일. 최근 것부터이고, Relay를 켜 둔 동안만 남는다. 쓰기가 생기기 전의 Relay면 404다. */
export const useGitRunList = (repo: string | null, live: boolean) => useQuery({ ...HISTORY, queryKey: ["git", "runs", repo], enabled: repo !== null && live, queryFn: async ({ signal }) => (await read<{ items: GitRun[] }>("runs", { path: repo! }, signal)).items });
/** 이 저장소에서 읽은 것을 모두 새로 읽는다. 보고 있지 않은 것은 다음에 볼 때 읽는다. */
// 충돌한 내용은 목록에서 그 파일의 stamp가 달라지면 새로 읽으므로 뺀다. 방금 푼 파일을 물으면 충돌이 없다는 오류만 온다.
export const reloadRepo = (client: QueryClient, repo: string) => client.invalidateQueries({ predicate: ({ queryKey: [app, kind, of], state }) => app === "git" && of === repo && (kind !== "conflict" || state.status === "error") });
export const useRepoReading = (repo: string | null) => useIsFetching({ predicate: ({ queryKey }) => queryKey[0] === "git" && queryKey[2] === repo }) > 0;

const reposQuery = (paths: string[]) => ({
  ...COMMON, queryKey: ["git", "repos", ...paths], enabled: paths.length > 0, staleTime: 30_000, refetchOnWindowFocus: false,
  queryFn: async ({ signal }: { signal: AbortSignal }) => (await (await askGit(gitUrl("repos"), { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths }) })).json() as { items: { path: string; inside: boolean; repos: GitRepo[] }[] }).items,
});
/** 폴더에 든 저장소. 폴더가 저장소 안이면(inside) 그 저장소, 아니면 바로 아래에 있는 저장소들이다. 서버에 올린 파일(remote:)은 PC의 폴더가 아니므로 묻지 않는다. */
export function useReposAt(path: string | null, live = true) {
  const query = reposQuery(path === null || path.startsWith("remote:") ? [] : [path]);
  return useQuery({ ...query, enabled: query.enabled && live, select: (items) => items[0] });
}

/** 다른 앱이 곁눈으로 보는 변경. 폴더가 저장소 안이면 그 저장소와 변경 목록을 준다. 목록은 Git 창과 함께 쓴다.
 *  보기 시작할 때와 reading인 동안 30초마다 읽고, 방금 읽은 것이 있으면 그것을 쓴다. chosen을 주면 그 폴더들이 든 저장소일 때만 변경을 읽는다. */
export function useGitGlance(folder: string | null, live: boolean, reading = live, chosen?: readonly string[]) {
  const place = useReposAt(folder, live).data, repo = place?.inside ? place.repos[0] ?? null : null;
  const path = repo && (!chosen || chosen.some((at) => samePath(at, repo.path) || insideRepo(repo.path, at) !== null)) ? repo.path : null;
  const { data, refetch } = useQuery<GitStatus>({ ...statusQuery(path, reading, 30_000), staleTime: ({ state }) => Math.max(5_000, (state.data?.took ?? 0) * 10) });
  /** 바뀌었을 것을 알 때(봇의 차례가 끝났을 때) 기다리지 않고 읽는다. */
  const refresh = useCallback(() => { if (path !== null && reading) void refetch({ cancelRefetch: false }); }, [path, reading, refetch]);
  return { repo, status: data ?? null, refresh };
}

const pcOf = (path: string) => peerPath(path)?.device ?? "";
/** 여러 폴더에 든 저장소. PC마다 따로 물어, 한 PC가 꺼져 있어도 나머지는 보인다. */
export function useReposIn(paths: string[]) {
  const pcs = useMemo(() => [...Map.groupBy(paths, pcOf)], [paths]), answers = useQueries({ queries: pcs.map(([, own]) => reposQuery(own)) });
  const answerFor = (path: string) => answers[pcs.findIndex(([pc]) => pc === pcOf(path))];
  return {
    /** 아직 모르면 undefined다. */
    reposAt: (path: string) => answerFor(path)?.data?.find((item) => samePath(item.path, path))?.repos,
    errorAt: (path: string) => answerFor(path)?.error ?? null,
    loading: answers.some((answer) => answer.isLoading),
    retry: () => { for (const answer of answers) if (answer.error) void answer.refetch(); },
  };
}
