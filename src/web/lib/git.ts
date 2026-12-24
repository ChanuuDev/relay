import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitContent, GitFile, GitRepo, GitStatus } from "@relay/core";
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
  /** 변경 목록을 폴더로 묶어 본다. */
  folders: boolean;
  recent: RepoRef[];
};
interface GitState extends Prefs {
  /** 저장소를 찾고 있는 폴더. 저장소가 정해지면 null이 된다. */
  place: string | null;
  /** 저장소가 정해지면 고를 파일의 절대 경로 */
  wanted: string | null;
  /** 고른 파일(저장소 안의 경로) */
  file: string | null;
  open(intent: Intents["git"]): void;
  choose(repo: RepoRef): void;
  /** 찾던 폴더를 그만두고 보던 저장소로 돌아간다. */
  back(): void;
  select(file: string | null): void;
  setLook(next: Partial<DiffLook>): void;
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
  return { repo: refOf(saved?.repo), look: lookOf(saved?.look), folders: saved?.folders === true, recent: (Array.isArray(saved?.recent) ? saved.recent : []).map(refOf).filter((item) => item !== null).slice(0, MAX_RECENT) };
}

export const useGit = create<GitState>((set, get) => {
  const keep = (next: Partial<GitState>) => {
    set(next);
    const { repo, look, folders, recent } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ repo, look, folders, recent } satisfies Prefs)); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
  };
  return {
    ...loadPrefs(), place: null, wanted: null, file: null,
    open: ({ path, file }) => set({ place: path, wanted: file ?? null }),
    choose: (repo) => {
      const { path, name } = repo, { repo: now, file, recent } = get();
      keep({ repo: { path, name }, place: null, file: samePath(now?.path ?? "", path) ? file : null, recent: [{ path, name }, ...recent.filter((item) => !samePath(item.path, path))].slice(0, MAX_RECENT) });
    },
    back: () => set({ place: null, wanted: null }),
    select: (file) => set({ file }),
    setLook: (next) => keep({ look: { ...get().look, ...next } }),
    setFolders: (folders) => keep({ folders }),
    drop: (path) => keep({ recent: get().recent.filter((item) => !samePath(item.path, path)) }),
  };
});
onIntent("git", (intent) => useGit.getState().open(intent));

// ── 경로 ──

const flat = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "");
/** Windows의 경로는 글자의 크기와 나누는 표시가 달라도 같은 곳이다. */
export const samePath = (a: string, b: string) => flat(a).toLowerCase() === flat(b).toLowerCase();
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
export const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
export const folderOf = (file: string) => file.slice(0, Math.max(0, file.lastIndexOf("/")));

// ── 요청 ──

/** 서버가 거절한 까닭. 화면은 code로 다음에 할 일을 고르고, output은 git이 낸 글이다. */
export class GitError extends Error {
  constructor(message: string, readonly code: string, readonly output: string | null) { super(message); this.name = "GitError"; }
}
async function ask(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { cache: "no-store", ...init }); } catch (error) { if (error instanceof TypeError) throw new ConnectionError(error); throw error; }
  if (response.ok || response.status === 304) return response;
  const { error } = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string; details?: { output?: unknown } } };
  throw new GitError(error?.message ?? `HTTP ${response.status}`, error?.code ?? "", text(error?.details?.output) ? error.details.output : null);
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
export const useGitStatus = (repo: string | null, live: boolean) => useQuery<GitStatus>({
  ...COMMON, queryKey: ["git", "status", repo], enabled: repo !== null && live, gcTime: 60_000, refetchOnWindowFocus: "always",
  refetchInterval: ({ state }) => (state.error ? 10_000 : Math.max(repo && peerPath(repo) ? 5_000 : 3_000, (state.data?.took ?? 0) * 10)),
  queryFn: ({ signal }) => readStatus(repo!, signal),
});

/** 고른 파일의 두 글. 파일이나 지금 커밋이 바뀐 때만 다시 읽고, 읽는 동안에는 같은 파일의 앞 글을 그대로 둔다. */
export const useGitContent = (repo: string, file: GitFile | null, head: string | null) => useQuery({
  ...COMMON, queryKey: ["git", "content", repo, file?.file, file?.oldFile, head, file?.stamp], enabled: file !== null && file.special !== "repo", staleTime: Infinity, gcTime: 30_000, refetchOnWindowFocus: false,
  placeholderData: (before: GitContent | undefined, query) => (query?.queryKey[2] === repo && query.queryKey[3] === file?.file ? before : undefined),
  queryFn: async ({ signal }) => await (await ask(urlOf("content", { path: repo, file: file!.file, ...(file!.oldFile ? { oldFile: file!.oldFile } : {}), before: head ?? "empty", after: "work" }), { signal })).json() as GitContent,
});

/** 폴더마다 든 저장소. 폴더가 저장소 안이면 그 저장소, 아니면 바로 아래에 있는 저장소들이다. */
export const useGitRepos = (paths: string[], enabled = true) => useQuery({
  ...COMMON, queryKey: ["git", "repos", ...paths], enabled: enabled && paths.length > 0, staleTime: 30_000, refetchOnWindowFocus: false,
  queryFn: async ({ signal }) => (await (await ask(`${API}repos`, { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths }) })).json() as { items: { path: string; repos: GitRepo[] }[] }).items,
});
