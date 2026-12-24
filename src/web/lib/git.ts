import { useCallback, useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitContent, GitFile, GitRepo, GitState as Unfinished, GitStatus } from "@relay/core";
import type { DiffLook } from "../components/apps/git-diff";
import { onIntent, type Intents } from "./app-intent";
import { barePath, peerPath } from "./files";
import { ConnectionError } from "./queries";

/* Git 앱의 상태와 요청. 서버에서 읽는 것은 TanStack Query가, 사람이 고른 것은 useGit이 맡는다.
   path는 받은 그대로 둔다. 다른 PC의 저장소면 `peer:<기기>/<경로>`이고, 그대로 요청에 넣으면 그 PC로 간다. 보일 때만 barePath로 바꾼다. */

export type { GitContent, GitFile, GitRepo, GitStatus };
export type RepoRef = { path: string; name: string };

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
  /** 고른 파일(저장소 안의 경로) */
  file: string | null;
  open(intent: Intents["git"]): void;
  choose(repo: RepoRef): void;
  /** 찾던 폴더를 그만두고 보던 저장소로 돌아간다. */
  back(): void;
  select(file: string | null): void;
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

export const useGit = create<GitState>((set, get) => {
  const keep = (next: Partial<GitState>) => {
    set(next);
    const { repo, look, phoneWrap, folders, recent } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ repo, look, phoneWrap, folders, recent } satisfies Prefs)); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
  };
  return {
    ...loadPrefs(), place: null, wanted: null, asked: 0, file: null,
    open: ({ path, file }) => {
      const { repo, recent, choose } = get(), known = [repo, ...recent].find((item) => item !== null && samePath(item.path, path));
      set({ wanted: file ?? null, asked: Date.now() });
      // 아는 저장소는 다시 찾지 않는다. 보던 저장소면 보던 비교도 그대로 남는다.
      if (known) choose(known); else set({ place: path });
    },
    choose: (repo) => {
      const { path, name } = repo, { repo: now, file, recent } = get();
      keep({ repo: { path, name }, place: null, file: samePath(now?.path ?? "", path) ? file : null, recent: [{ path, name }, ...recent.filter((item) => !samePath(item.path, path))].slice(0, MAX_RECENT) });
    },
    back: () => set({ place: null, wanted: null }),
    select: (file) => set({ file }),
    setLook: (next) => keep({ look: { ...get().look, ...next } }),
    setPhoneWrap: (phoneWrap) => keep({ phoneWrap }),
    setFolders: (folders) => keep({ folders }),
    drop: (path) => keep({ recent: get().recent.filter((item) => !samePath(item.path, path)) }),
  };
});
onIntent("git", (intent) => useGit.getState().open(intent));

// ── 뒤로 가기(휴대폰) ──

/** 지금 보는 자리. 목록이면 저장소의 경로이고, 비교면 그 다음 줄에 파일을 적는다. 저장소를 고르기 전이면 null이다. */
export const gitPlace = ({ repo, place, file }: Pick<GitState, "repo" | "place" | "file">) => (!repo || place !== null ? null : file === null ? repo.path : `${repo.path}\n${file}`);
export function showGitPlace(item: string | null) {
  if (item === null) return;
  const [path = "", file = null] = item.split("\n"), { repo, place, recent, choose, select } = useGit.getState();
  if (place !== null || !repo || !samePath(repo.path, path)) choose(recent.find((known) => samePath(known.path, path)) ?? { path, name: nameOf(flat(path)) });
  select(file);
}
/** 다음 변경을 따라 파일을 넘기는 동안은 한 걸음으로 친다. 뒤로 가면 앞 파일이 아니라 목록이다. */
export const sameGitStep = (from: string, to: string) => from.includes("\n") && to.includes("\n") && from.split("\n")[0] === to.split("\n")[0];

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
export const UNFINISHED: Record<Unfinished, string> = { merge: "합치는 중", rebase: "리베이스 중", "cherry-pick": "커밋을 가져오는 중", revert: "커밋을 되돌리는 중" };
/** 지금 브랜치가 원격 브랜치와 얼마나 다른지 */
export function aboutBranch({ repo, upstream }: GitStatus): string {
  if (!repo.branch) return "브랜치를 벗어나 커밋 하나를 보고 있습니다(detached HEAD)";
  if (!upstream) return "아직 원격과 이어지지 않은 브랜치";
  const { name, ahead, behind, gone } = upstream, apart = [behind && `${behind}개 뒤`, ahead && `${ahead}개 앞`].filter(Boolean).join(", ");
  return gone ? `원격 브랜치(${name})가 없습니다` : apart ? `원격 브랜치(${name})보다 ${apart}` : `원격 브랜치(${name})와 같습니다`;
}
export const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
export const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

// ── 요청 ──

/** 서버가 거절한 까닭. 화면은 code로 다음에 할 일을 고르고, output은 git이 낸 마지막 말이다. */
export class GitError extends Error {
  constructor(message: string, readonly code: string, readonly output: string | null) { super(message); this.name = "GitError"; }
}
async function ask(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { cache: "no-store", ...init }); } catch (error) { if (error instanceof TypeError) throw new ConnectionError(error); throw error; }
  if (response.ok || response.status === 304) return response;
  const { error } = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string; details?: { detail?: unknown } } };
  throw new GitError(error?.message ?? `HTTP ${response.status}`, error?.code ?? "", text(error?.details?.detail) ? error.details.detail : null);
}
const urlOf = (name: string, query: Record<string, string>) => `${API}${name}?${new URLSearchParams(query)}`;
export const blobUrl = (repo: string, blob: string, type: string) => urlOf("blob", { path: repo, blob, type });

/** 저장소마다 마지막으로 받은 변경 목록. 바뀌지 않았으면 서버가 304로만 답한다. */
const seen = new Map<string, { etag: string; data: GitStatus }>();
async function readStatus(repo: string, signal: AbortSignal): Promise<GitStatus> {
  const known = seen.get(repo), response = await ask(urlOf("status", { path: repo }), { signal, headers: known ? { "If-None-Match": known.etag } : {} });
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

/** 고른 파일의 두 글. 파일이나 지금 커밋이 바뀐 때만 다시 읽고, 읽는 동안에는 같은 파일의 앞 글을 그대로 둔다. */
export const useGitContent = (repo: string, file: GitFile | null, head: string | null) => useQuery({
  ...COMMON, queryKey: ["git", "content", repo, file?.file, file?.oldFile, head, file?.stamp], enabled: file !== null && file.special !== "repo", staleTime: Infinity, gcTime: 30_000, refetchOnWindowFocus: false,
  placeholderData: (before: GitContent | undefined, query) => (query?.queryKey[2] === repo && query.queryKey[3] === file?.file ? before : undefined),
  queryFn: async ({ signal }) => await (await ask(urlOf("content", { path: repo, file: file!.file, ...(file!.oldFile ? { oldFile: file!.oldFile } : {}), before: head ?? "empty", after: "work" }), { signal })).json() as GitContent,
});

const reposQuery = (paths: string[]) => ({
  ...COMMON, queryKey: ["git", "repos", ...paths], enabled: paths.length > 0, staleTime: 30_000, refetchOnWindowFocus: false,
  queryFn: async ({ signal }: { signal: AbortSignal }) => (await (await ask(`${API}repos`, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths }) })).json() as { items: { path: string; inside: boolean; repos: GitRepo[] }[] }).items,
});
/** 폴더에 든 저장소. 폴더가 저장소 안이면(inside) 그 저장소, 아니면 바로 아래에 있는 저장소들이다. 서버에 올린 파일(remote:)은 PC의 폴더가 아니므로 묻지 않는다. */
export function useReposAt(path: string | null, live = true) {
  const query = reposQuery(path === null || path.startsWith("remote:") ? [] : [path]);
  return useQuery({ ...query, enabled: query.enabled && live, select: (items) => items[0] });
}

/** 다른 앱이 곁눈으로 보는 변경. 폴더가 저장소 안이면 그 저장소와 변경 목록을 준다. 목록은 Git 창과 함께 쓴다.
 *  보기 시작할 때와 reading인 동안 30초마다 읽고, 방금 읽은 것이 있으면 그것을 쓴다. */
export function useGitGlance(folder: string | null, live: boolean, reading = live) {
  const place = useReposAt(folder, live).data, repo = place?.inside ? place.repos[0] ?? null : null, path = repo?.path ?? null;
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
