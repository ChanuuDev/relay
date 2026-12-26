import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { GitFile, GitPick, GitStatus, LineRange } from "@relay/core";
import { say } from "./feedback";
import { contentQuery, nameOf, pathKey, WORK } from "./git";
import { pickedState, rangesOf, type Change, type Picks, type PickState } from "./git-picks";
import { useGoing } from "./git-run";
import { holdReload } from "./hold";

/* 커밋하려고 고른 것과 쓰던 글. 저장소마다 따로 두고, 줄 고르기를 뺀 나머지는 브라우저에 남겨 다시 열어도 잇는다. */

/** 일부 줄만 넣기로 한 파일. 줄 번호는 고를 때의 글에서만 맞으므로 그때의 커밋(head)과 파일(stamp), 두 글을 줄인 값(digest)을 함께 둔다. */
export type LinePick = { head: string | null; stamp: string; digest: string; picks: Picks; ranges: LineRange[]; state: PickState };
export type Chosen = {
  /** 뺀 파일. 바뀐 파일은 처음부터 들어간다. */
  off: ReadonlySet<string>;
  /** 넣기로 한 새 파일. 임시 파일이나 비밀 파일이 딸려 가지 않게 새 파일은 고른 것만 넣는다. */
  on: ReadonlySet<string>;
  lines: Readonly<Record<string, LinePick>>;
};
export type RepoWork = Chosen & {
  message: string;
  /** 고쳐 쓰기로 한 앞 커밋. 지금 커밋이 이것이 아니면 꺼진 것이다. */
  amend: string | null;
  /** 그때 채워 준 앞 커밋의 글. 커밋 글이 이것 그대로면 끌 때 함께 걷는다. */
  filled: string | null;
  /** 지금 커밋이 바뀌어 고쳐 쓰기가 저절로 꺼졌다. 커밋 칸에 그렇게 적어 두고, 글을 고치거나 다시 켜면 잊는다. */
  dropped: boolean;
  /** 고른 것을 마지막으로 정리한 커밋 */
  head: string | null;
  /** 여기서 방금 만든 커밋. 변경 목록을 새로 읽을 때까지 목록은 그 앞의 커밋을 가리키므로, 그동안은 이것을 지금 커밋으로 본다. */
  made: string | null;
};
type Repos = Readonly<Record<string, RepoWork>>;

const KEY = "relay-git-work-v1", MAX_REPOS = 12;
const NONE: RepoWork = { message: "", amend: null, filled: null, dropped: false, off: new Set(), on: new Set(), lines: {}, head: null, made: null };

// ── 고른 것 읽기 ──

/** 충돌한 파일과 저장소 안의 다른 저장소는 커밋에 넣을 수 없다. */
export const pickable = ({ change, special }: GitFile) => change !== "conflict" && special !== "repo";
/** 파일이 커밋에 들어 있는지. 고를 수 없으면 null이다. */
export function fileState({ off, on, lines }: Chosen, file: GitFile): PickState | null {
  if (!pickable(file)) return null;
  const part = lines[file.file];
  if (part) return part.state;
  return (file.change === "untracked" ? on.has(file.file) : !off.has(file.file)) ? "on" : "off";
}
/** 여러 파일을 상자 하나로 보일 때. 고를 수 있는 파일이 없으면 null이다. */
export function filesState(chosen: Chosen, files: readonly GitFile[]): PickState | null {
  const states = new Set(files.map((file) => fileState(chosen, file)));
  states.delete(null);
  return states.size > 1 ? "mixed" : [...states][0] ?? null;
}
/** 커밋에 넣을 것. 일부 줄만 골랐으면 그 줄을 함께 보낸다. */
export function picksOf(chosen: Chosen, files: readonly GitFile[]): GitPick[] {
  return files.flatMap((file) => {
    const state = fileState(chosen, file), part = state === "mixed" ? chosen.lines[file.file] : undefined;
    if (state === null || state === "off") return [];
    return [{ file: file.file, ...(file.oldFile ? { oldFile: file.oldFile } : {}), stamp: part?.stamp ?? file.stamp, ...(part ? { lines: { digest: part.digest, ranges: part.ranges } } : {}) }];
  });
}

/** 커밋에 넣을 파일의 수 */
export function countOf(picks: readonly GitPick[]): string {
  const part = picks.filter((pick) => pick.lines).length;
  return `파일 ${picks.length.toLocaleString()}개${part ? `(일부 ${part.toLocaleString()}개)` : ""}`;
}

// ── 저장 ──

type Saved = { message: string; amend: string | null; filled: string | null; off: string[]; on: string[]; head: string | null };
const texts = (value: unknown) => new Set(Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const textOf = (value: unknown) => (typeof value === "string" ? value : null);
function readSaved(): Record<string, Partial<Record<keyof Saved, unknown>>> {
  try { const found: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null"); return found && typeof found === "object" && !Array.isArray(found) ? found as ReturnType<typeof readSaved> : {}; } catch { return {}; }
}
/** 브라우저에 남은 것. now에 있던 줄 고르기는 이어 쓰고, 그대로인 것은 같은 값을 돌려주어 화면을 다시 그리지 않게 한다. */
function load(now: Repos): Repos {
  const keep = (old: ReadonlySet<string>, next: ReadonlySet<string>) => (old.size === next.size && [...next].every((item) => old.has(item)) ? old : next);
  return Object.fromEntries(Object.entries(readSaved()).map(([key, saved]) => {
    const old = now[key] ?? NONE;
    return [key, { message: textOf(saved?.message) ?? "", amend: textOf(saved?.amend), filled: textOf(saved?.filled), off: keep(old.off, texts(saved?.off)), on: keep(old.on, texts(saved?.on)), head: textOf(saved?.head), made: old.made, dropped: old.dropped, lines: old.lines }];
  }));
}
/** 줄만 고른 파일은 뺀 것으로 남긴다. 줄 고르기는 남기지 않으므로, 다시 열었을 때 빼 둔 줄까지 딸려 가지 않게 한다. */
function save(key: string, { message, amend, filled, off, on, head, lines }: RepoWork) {
  try {
    // 다른 창이 그 사이 고친 저장소를 덮지 않게, 고친 저장소만 바꿔 맨 뒤에 둔다.
    const { [key]: _, ...others } = readSaved(), own = { message, amend, filled, off: [...new Set([...off, ...Object.keys(lines).filter((file) => lines[file]!.state !== "on")])], on: [...on], head } satisfies Saved;
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(others), [key, own]].slice(-MAX_REPOS))));
  } catch { /* 기억하지 못해도 화면은 동작한다. */ }
}

export const useGitWork = create<{ repos: Repos; edit(repo: string, change: (now: RepoWork) => Partial<RepoWork>): void }>((set, get) => ({
  repos: load({}),
  edit: (repo, change) => {
    const key = pathKey(repo), now = get().repos[key] ?? NONE, next = { ...now, ...change(now) };
    set({ repos: { ...get().repos, [key]: next } });
    save(key, next);
  },
}));
const edit = (repo: string, change: (now: RepoWork) => Partial<RepoWork>) => useGitWork.getState().edit(repo, change);
if (typeof window !== "undefined") {
  // 같은 저장소를 다른 창에서도 열 수 있다. 거기서 쓴 글과 고른 것을 바로 따른다.
  window.addEventListener("storage", ({ key }) => { if (key === KEY || key === null) useGitWork.setState(({ repos }) => ({ repos: load(repos) })); });
  holdReload(() => Object.values(useGitWork.getState().repos).some(({ lines }) => Object.keys(lines).length) && "커밋하려고 고른 줄이 있습니다");
}

export const workOf = (repo: string): RepoWork => useGitWork.getState().repos[pathKey(repo)] ?? NONE;
export const useChosen = (repo: string): Chosen => useGitWork(useShallow((state) => { const { off, on, lines } = state.repos[pathKey(repo)] ?? NONE; return { off, on, lines }; }));
export const useMessage = (repo: string) => useGitWork((state) => (state.repos[pathKey(repo)] ?? NONE).message);
/** 지금 커밋. head는 변경 목록이 아는 커밋이다. */
export const useHead = (repo: string, head: string | null) => useGitWork((state) => (state.repos[pathKey(repo)] ?? NONE).made ?? head);
export const useAmend = (repo: string, head: string | null) => useGitWork((state) => head !== null && (state.repos[pathKey(repo)] ?? NONE).amend === head);
export const useDropped = (repo: string) => useGitWork((state) => (state.repos[pathKey(repo)] ?? NONE).dropped);

// ── 고르기 ──

export const writeMessage = (repo: string, message: string) => edit(repo, () => ({ message, dropped: false }));
/** 앞 커밋의 글을 채워 준다. */
export const fillMessage = (repo: string, message: string) => edit(repo, () => ({ message, filled: message }));
/** 「앞 커밋 고치기」를 끈 모습. 채워 준 글을 고치지 않았으면 함께 걷는다. 그대로 두면 새 커밋에 앞 커밋의 글이 붙는다. */
const unamended = ({ message, filled }: RepoWork): Pick<RepoWork, "message" | "amend" | "filled"> => ({ amend: null, filled: null, message: message === filled ? "" : message });
export const setAmend = (repo: string, amend: string | null) => edit(repo, (now) => ({ ...(amend === null ? unamended(now) : { amend }), dropped: false }));

/** 파일을 통째로 넣거나 뺀다. */
export function pickFiles(repo: string, files: readonly GitFile[], on: boolean) {
  edit(repo, (now) => {
    const off = new Set(now.off), fresh = new Set(now.on), lines = { ...now.lines };
    for (const file of files) if (pickable(file)) {
      delete lines[file.file];
      if (on) off.delete(file.file); else fresh.delete(file.file);
      if (on && file.change === "untracked") fresh.add(file.file);
      if (!on && file.change !== "untracked") off.add(file.file);
    }
    return { off, on: fresh, lines };
  });
}
/** 비교에서 고른 줄. 줄마다 나눈 변경이 없고 모두 넣었거나 모두 뺐으면 파일 전체를 고른 것과 같다. */
export function pickLines(repo: string, file: GitFile, seen: Pick<LinePick, "head" | "stamp" | "digest">, changes: readonly Change[], picks: Picks) {
  const state = pickedState(changes, picks);
  if (state !== "mixed" && !picks.split.size) pickFiles(repo, [file], state === "on");
  else edit(repo, ({ lines }) => ({ lines: { ...lines, [file.file]: { ...seen, picks, state, ranges: rangesOf(changes, picks) } } }));
}
const without = ({ off, lines }: RepoWork, files: readonly string[]): Pick<RepoWork, "off" | "lines"> =>
  ({ off: new Set([...off, ...files.filter((file) => lines[file] && lines[file].state !== "on")]), lines: Object.fromEntries(Object.entries(lines).filter(([file]) => !files.includes(file))) });
/** 커밋한 뒤. 줄만 넣은 파일에 남은 것은 일부러 뺀 줄이므로 뺀 채로 둔다. 커밋하는 동안 글을 고쳤으면 고친 글을 남긴다. made는 만든 커밋이고, fresh는 저장소를 새로 읽고 나면 풀린다. */
export function committed(repo: string, message: string, files: readonly GitPick[], made: string | null = null, fresh: Promise<void> = Promise.resolve()) {
  edit(repo, (now) => ({ ...without(now, files.map((pick) => pick.file)), amend: null, filled: null, dropped: false, made, ...(now.message === message ? { message: "" } : {}) }));
  // 새로 읽은 목록이 화면에 놓인 뒤에 지운다. 그 사이 다른 브랜치로 옮겨 앞의 커밋으로 돌아왔으면 tidy는 바뀐 것을 모른다.
  if (made) void fresh.finally(() => setTimeout(() => edit(repo, (now) => (now.made === made ? { made: null } : {}))));
}
/** 고른 줄을 풀고 파일을 뺀다. 일부만 넣은 것을 풀었으면 true다. 옛 줄 번호를 새 글에 맞추면 엉뚱한 줄이 커밋될 수 있다. */
export function loosen(repo: string, file: string): boolean {
  const part = workOf(repo).lines[file];
  if (part) edit(repo, (now) => without(now, [file]));
  return part?.state === "mixed";
}
/** 되돌린 뒤. 고른 것을 잊어, 나중에 다시 바뀌면 처음 보는 변경으로 다룬다. */
export function forget(repo: string, files: readonly GitFile[]) {
  const names = new Set(files.map((file) => file.file)), left = (from: ReadonlySet<string>) => new Set([...from].filter((file) => !names.has(file)));
  edit(repo, ({ off, on, lines }) => ({ off: left(off), on: left(on), lines: Object.fromEntries(Object.entries(lines).filter(([file]) => !names.has(file))) }));
}

// ── 저장소가 바뀌었을 때 ──

/** 커밋이 바뀌면 목록에서 사라진 파일을 잊는다. 커밋이 그대로인데 잠깐 사라진 파일(스태시에 넣었다 꺼냄 등)은 돌아와도 고른 대로다. */
export function tidy(now: RepoWork, { repo: { head }, files, total }: GitStatus): Partial<RepoWork> | null {
  if (now.head === head) return null;
  const kept = { made: null, ...(now.amend === null || now.amend === head ? {} : { ...unamended(now), dropped: true }) };
  if (files.length < total) return { head, ...kept };
  const left = new Map(files.map((file) => [file.file, file.change]));
  return {
    head, ...kept, lines: Object.fromEntries(Object.entries(now.lines).filter(([file]) => left.has(file))),
    off: new Set([...now.off].filter((file) => left.has(file))), on: new Set([...now.on].filter((file) => left.get(file) === "untracked")),
  };
}
/** 줄을 고른 파일이나 커밋이 바뀌었으면 다시 읽어 본다. 글이 그대로면 고른 것을 잇고, 달라졌으면 푼다. */
export async function checkLines(client: QueryClient, repo: string, { repo: { head }, files }: GitStatus) {
  const loose: string[] = [];
  await Promise.all(Object.entries(workOf(repo).lines).map(async ([name, pick]) => {
    const file = files.find((item) => item.file === name), same = () => workOf(repo).lines[name] === pick;
    if (!file || (file.stamp === pick.stamp && head === pick.head)) return;
    const found = await client.fetchQuery(contentQuery(repo, file, { before: head, after: WORK })).catch(() => null);
    if (!found || !same()) return;
    if (found.whole === null && found.digest === pick.digest) {
      if (found.stamp !== pick.stamp || head !== pick.head) edit(repo, ({ lines }) => ({ lines: { ...lines, [name]: { ...pick, stamp: found.stamp, head } } }));
      return;
    }
    if (loosen(repo, name)) loose.push(nameOf(name));
  }));
  if (loose.length) say(`파일이 바뀌어 줄 선택을 풀고 커밋에서 뺐습니다: ${loose.join(", ")}`);
}
/** 변경 목록을 새로 읽을 때마다 고른 것을 맞춘다. 일이 도는 동안에는 기다린다: 「커밋하고 보내기」는 보내는 동안에 커밋이 먼저 바뀌는데, 그때 맞추면 방금 커밋한 것을 다른 데서 바꾼 것으로 안다. */
export function useWorkCare(repo: string, status: GitStatus) {
  const client = useQueryClient(), lines = useGitWork((state) => (state.repos[pathKey(repo)] ?? NONE).lines), still = useGoing(repo) === null;
  useEffect(() => {
    const now = useGitWork.getState().repos[pathKey(repo)], next = still && now ? tidy(now, status) : null;
    if (next) edit(repo, () => next);
  }, [repo, status, still]);
  useEffect(() => { if (still) void checkLines(client, repo, status); }, [client, repo, status, lines, still]);
}
