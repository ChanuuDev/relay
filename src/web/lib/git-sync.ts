import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitAction, GitBranches, GitCommit, GitRef, GitRunError, GitStash, GitState } from "@relay/core";
import { say, type Toast } from "./feedback";
import { pathKey, samePath, tornOf, useGit, type GitStatus } from "./git";
import { shortId } from "./git-log";
import { act, announce, going, undoOf, useGitRuns, type Done, type Failed } from "./git-run";
import { stepBack } from "./step-back";

/* 브랜치·원격·스태시로 하는 일과 충돌 풀기. 단추와 메뉴는 여러 곳(도구 줄, 이력의 왼쪽, 커밋 칸, 실패 카드)에 있지만 하는 일과 묻는 창은 하나다. 묻는 창은 components/apps/git-sync.tsx가 그린다. */

/** 하기 전에 사람에게 물을 것. 한 번에 하나만 묻는다. */
export type GitAsk =
  /** 새 브랜치. start는 갈라질 커밋, from은 그것을 부르는 말이다. here면 옮기지 않고 만들기만 한다. */
  | { kind: "new"; start: string; from: string; name?: string; here?: boolean }
  /** 원격 브랜치를 따라갈 내 브랜치. 같은 이름(name)을 이미 쓰고 있어 이름을 묻는다. typed는 앞서 적은 이름이다. */
  | { kind: "track"; remote: string; name: string; typed?: string }
  | { kind: "rename"; branch: GitRef }
  /** force는 합치지 않은 커밋이 있어 한 번 더 묻는 것이다. */
  | { kind: "delete"; branch: GitRef; force: boolean }
  | { kind: "pull" }
  | { kind: "push" }
  /** then은 넣은 뒤 이어서 할 일이다. 넣은 스태시를 받는다. message와 untracked는 앞서 적은 것이다. */
  | { kind: "stash"; then?: (stash: string) => void; message?: string; untracked?: boolean }
  | { kind: "drop"; stash: GitStash }
  /** 이 브랜치를 지금 브랜치에 합치거나, 내 커밋을 이 브랜치 뒤에 다시 얹는다. sent는 이미 보낸 커밋이 있어 한 번 더 묻는 것이다. */
  | { kind: "merge" | "rebase"; branch: string; remote: boolean; sent?: true }
  | { kind: "cherry-pick" | "revert"; commit: GitCommit }
  /** 하던 일의 이 커밋을 건너뛰거나 모두 그만둔다. */
  | { kind: "skip" | "abort"; state: GitState }
  /** back은 그만두면 도로 열 창이다. 거기에 적은 것을 잃지 않는다. */
  | { kind: "bots"; title: string; label: string; go: () => void; back?: GitAsk };
/** at은 물을 때마다 달라진다. 같은 것을 다시 물어도 쓰던 글이 남지 않는다. */
export const useGitAsk = create<{ ask: (GitAsk & { repo: string; at: number }) | null }>(() => ({ ask: null }));
let asked = 0;

/** 갈라진 커밋을 합친 방법. 저장소마다 마지막에 고른 것을 다음에 앞에 둔다. */
export type Join = "merge" | "rebase";
const JOINS = "relay-git-pull-v1", MOST = 50;
const joins = (): Record<string, Join> => { try { return JSON.parse(localStorage.getItem(JOINS) ?? "{}") as Record<string, Join>; } catch { return {}; } };
export const lastJoin = (repo: string): Join => (joins()[pathKey(repo)] === "rebase" ? "rebase" : "merge");
function keepJoin(repo: string, how: Join) {
  const { [pathKey(repo)]: _, ...others } = joins();
  try { localStorage.setItem(JOINS, JSON.stringify(Object.fromEntries([...Object.entries(others).slice(1 - MOST), [pathKey(repo), how]]))); } catch { /* 기억하지 못해도 고를 수 있다. */ }
}

/** 충돌을 다 풀고 나서 꺼낼 스태시. 고치던 것을 치워 두고 시작한 일이 충돌로 멈추면 여기에 두었다가, 끝난 알림에 단추로 보인다. */
const held = new Map<string, Toast["action"]>();
/** 저장소마다 마지막에 푼 파일. 푸는 동안과 끝난 뒤 새로 읽기 전에는 목록에 충돌로 남아 있어 건너뛴다. */
const solved = new Map<string, string>();
const phone = () => document.documentElement.hasAttribute("data-mobile-shell");

export type Sync = ReturnType<typeof syncOf>;
/** 저장소 하나에서 할 수 있는 일 */
export const useSync = (repo: string): Sync => { const client = useQueryClient(); return useMemo(() => syncOf(client, repo), [client, repo]); };

function syncOf(client: QueryClient, repo: string) {
  const status = () => client.getQueryData<GitStatus>(["git", "status", repo]), go = (action: GitAction, done?: Done, failed?: Failed) => act(client, repo, action, done, failed);
  const ask = (what: GitAsk) => useGitAsk.setState({ ask: { ...what, repo, at: ++asked } });
  /** 작업 파일이나 지금 브랜치를 바꾸는 일은 봇이 일하는 중이면 한 번 묻는다. */
  const careful = (title: string, label: string, run: () => void, back?: GitAsk) => { if (status()?.bots.length) ask({ kind: "bots", title, label, go: run, ...(back ? { back } : {}) }); else run(); };
  /** 실패가 물음으로 이어지면 카드 대신 그 창을 연다. */
  const turnTo = (code: GitRunError["code"], what: GitAsk): Failed => (error) => { if (error.code !== code) return false; ask(what); return true; };
  /** 저장소가 있는 PC의 Relay가 충돌을 풀 줄 안다 */
  const solves = () => status()?.doing !== undefined;
  /** 풀지 않은 파일을 연다. 보던 저장소가 바뀌었으면 그대로 둔다. 휴대폰은 사람이 누른 것(pressed)이 아니면 목록까지만 간다. */
  const toConflict = (pressed = false) => {
    const stale = going(useGitRuns.getState().repos[pathKey(repo)]) || client.getQueryState(["git", "status", repo])?.isInvalidated, past = stale ? solved.get(pathKey(repo)) : undefined;
    const { repo: now, place, show, select } = useGit.getState(), next = tornOf(status() ?? { files: [] }).find(({ file }) => file !== past);
    if (place !== null || !now || !samePath(now.path, repo) || !next) return;
    show("changes", true);
    if (pressed || !phone()) select(next.file);
  };
  /** 충돌은 실패가 아니라 풀어야 할 일이다. 카드 대신 알리고 충돌한 파일로 간다. */
  const clash = (text: string): Failed => (error, fresh, next, note) => {
    if (error.code !== "GIT_CONFLICT" || !solves()) return false;
    if (next) held.set(pathKey(repo), next);
    say(note ? `${text} ${note}` : text);
    void fresh.then(() => toConflict());
    return true;
  };
  /** 보던 스태시가 없어졌으면 이력으로 돌아간다. */
  const leave = (stash: string) => { const { commit, pick } = useGit.getState(); if (commit === stash) stepBack(() => pick(null)); };

  // ── 원격 ──
  const pull = () => careful("원격의 커밋을 가져올까요?", "가져오기", () => go({ do: "pull", how: "ff" }, undefined, turnTo("GIT_DIVERGED", { kind: "pull" })));
  const join = (how: Join, reviewed?: Extract<GitAction, { do: "pull" }>["reviewed"]) => {
    if (!reviewed) keepJoin(repo, how);
    return go({ do: "pull", how, ...(reviewed ? { reviewed } : {}) }, (run) => announce(run, !run.count ? undefined : how === "merge" ? `커밋 ${run.count.toLocaleString()}개를 합쳤습니다.` : `커밋 ${run.count.toLocaleString()}개를 가져와 내 커밋을 그 뒤에 다시 얹었습니다.`), clash(CLASHED));
  };
  const push = (to: { remote?: string; branch?: string } = {}) => go({ do: "push", ...to }, undefined, turnTo("GIT_TARGET", { kind: "push" }));
  /** 확인만 하고 가져오지는 않는다. 끝나면 이 브랜치에 가져올 것이 있는지 알린다. */
  const fetch = () => go({ do: "fetch" }, (run, fresh) => void fresh.then(() => {
    const found = client.getQueryState<GitStatus>(["git", "status", repo]), behind = found?.isInvalidated ? undefined : found?.data?.upstream?.behind;
    announce(run, behind ? `가져올 커밋이 ${behind.toLocaleString()}개 있습니다.` : behind === 0 ? "이 브랜치에 가져올 커밋이 없습니다." : undefined, behind ? { label: "가져오기", run: pull } : undefined);
  }));

  // ── 브랜치 ──
  /** 옮긴 뒤의 알림. 두고 온 커밋이 있으면 남길 길을, 아니면 돌아갈 길을 알린다. */
  const moved = (from: string | null, made: boolean): Done => (run) => announce(run, made && !run.commit ? `${run.about} 브랜치를 만들고 옮겼습니다.` : undefined, run.commit ? { label: "브랜치로 남기기", run: () => ask({ kind: "new", start: run.commit!, from: `커밋 ${shortId(run.commit!)}`, here: true }) }
    : from !== null && from !== run.about ? { label: "돌아가기", run: () => switchTo(from) } : undefined);
  const move = (to: { branch: string; start?: string; track?: string }, back?: GitAsk) => careful(`${to.branch} 브랜치로 옮길까요?`, "옮기기", () => go({ do: "switch", ...to }, moved(status()?.repo.branch ?? null, to.start !== undefined || to.track !== undefined)), back);
  function switchTo(branch: string) { if (branch === status()?.repo.branch) say("이미 이 브랜치에 있습니다."); else move({ branch }); }
  /** 원격 브랜치를 고르면 그것을 따라가는 내 브랜치로 옮긴다. 없으면 같은 이름으로 만들고, 그 이름을 이미 쓰고 있으면 이름을 묻는다. */
  const checkout = (remote: string, name: string) => {
    const mine = client.getQueryData<GitBranches>(["git", "branches", repo])?.refs.filter((ref) => ref.kind === "branch") ?? [], follows = mine.find((ref) => ref.upstream === remote);
    if (follows) switchTo(follows.name); else if (mine.some((ref) => ref.name === name)) ask({ kind: "track", remote, name }); else move({ branch: name, track: remote });
  };
  /** back은 이름을 적은 창이다. 봇이 일하는 중이라 묻는 말에서 그만두면 그 창으로 돌아간다. */
  const create = (branch: string, start: string, here: boolean, back?: GitAsk) => { if (here) go({ do: "branch", branch, start }, (run) => announce(run, undefined, { label: "옮기기", run: () => switchTo(branch) })); else move({ branch, start }, back); };
  const rename = ({ name: branch }: GitRef, name: string) => go({ do: "branch-rename", branch, name }, (run) => {
    // 이 브랜치로 이력을 거르고 있었으면 새 이름으로 이어서 본다.
    const { tip } = useGit.getState();
    if (tip?.kind === "branch" && tip.name === branch) useGit.setState({ tip: { kind: "branch", name } });
    announce(run);
  });
  const revive = (branch: string, start: string) => go({ do: "branch", branch, start }, (run) => announce(run, `${branch} 브랜치를 되살렸습니다.`));
  const remove = (branch: GitRef, force = false) => go({ do: "branch-delete", branch: branch.name, force }, (run) => announce(run, undefined, run.commit ? { label: "되살리기", run: () => revive(branch.name, run.commit!) } : undefined),
    turnTo("GIT_UNMERGED", { kind: "delete", branch, force: true }));

  // ── 스태시 ──
  const apply = (stash: string, keep = false) => careful("스태시를 꺼낼까요?", "꺼내기", () => go({ do: "stash-apply", stash, ...(keep ? { keep } : {}) }, (run) => {
    if (!keep) leave(stash);
    announce(run, keep ? "스태시의 변경을 꺼냈습니다. 스태시는 남아 있습니다." : undefined, useGit.getState().view === "log" ? { label: "변경 보기", run: () => useGit.getState().show("changes", true) } : undefined);
  }, clash("꺼낸 변경이 지금 내용과 충돌했습니다. 스태시는 그대로 남아 있습니다.")));
  const stash = (message: string, untracked: boolean, then?: (stash: string) => void, back?: GitAsk) => careful("변경을 스태시에 넣을까요?", "넣기", () => go({ do: "stash", message, untracked }, (run) => { if (then) then(run.commit!); else announce(run, undefined, { label: "꺼내기", run: () => apply(run.commit!) }); }), back);
  const drop = (stash: string) => go({ do: "stash-drop", stash }, (run) => { leave(stash); announce(run); });

  // ── 합치기와 충돌 ──
  const merge = (branch: string, remote: boolean) => go({ do: "merge", branch, ...(remote ? { remote } : {}) }, undefined, clash(CLASHED));
  const rebase = (branch: string, remote: boolean, force = false) => {
    const sent = turnTo("GIT_PUSHED", { kind: "rebase", branch, remote, sent: true }), torn = clash(CLASHED);
    go({ do: "rebase", branch, ...(remote ? { remote } : {}), ...(force ? { force } : {}) }, undefined, (...why) => sent(...why) || torn(...why));
  };
  const cherryPick = ({ id }: GitCommit) => go({ do: "cherry-pick", commits: [id] }, undefined, clash(CLASHED));
  const revert = ({ id }: GitCommit) => go({ do: "revert", commits: [id] }, undefined, clash(CLASHED));

  /** 파일 하나를 푼다. 남은 충돌이 있으면 그 파일로 이어진다. */
  const resolve = (file: string, stamp: string, how: Extract<GitAction, { do: "resolve" }>["how"], text?: string) => {
    solved.set(pathKey(repo), file);
    go({ do: "resolve", file, stamp, how, ...(text === undefined ? {} : { text }) }, (run, fresh) => {
      // 휴대폰은 하던 일의 막대가 있는 목록으로 돌아간다. 새로 읽기 전에 옮겨야 보던 파일이 없어졌다고 알리지 않는다.
      if (phone() && useGit.getState().file === file) stepBack(() => useGit.getState().select(null));
      void fresh.then(() => {
        const found = status(), left = found ? tornOf(found).length : 0;
        announce(run, left ? `충돌을 풀었습니다. ${left.toLocaleString()}개 남았습니다.` : "충돌을 모두 풀었습니다.", { label: "다시 풀기", run: () => unresolve(file) });
        // 그 사이 다른 파일을 골랐으면 보던 것을 그대로 둔다. 고른 적이 없으면(null) 목록의 첫 파일을 보고 있었다.
        if (left && !phone() && [file, null].includes(useGit.getState().file)) toConflict();
      });
    });
  };
  const unresolve = (file: string) => go({ do: "unresolve", file }, (run, fresh) => { announce(run); void fresh.then(() => { if (samePath(useGit.getState().repo?.path ?? "", repo)) { useGit.getState().show("changes", true); if (!phone()) useGit.getState().select(file); } }); });
  /** 하던 일을 잇거나 건너뛰거나 그만둔 뒤. 다음 커밋에서 또 충돌했으면 그 파일로 가고, 끝났으면 치워 둔 것을 도로 꺼낼 길을 알린다. */
  const onward: Done = (run, fresh) => void fresh.then(() => {
    const key = pathKey(repo), found = status(), over = found?.repo.state === null, back = held.get(key);
    if (over) held.delete(key);
    announce(run, undefined, undoOf(client, repo, run) ?? (over ? back : undefined));
    if (found && !over && tornOf(found).length) toConflict();
  });
  const proceed = (state: GitState) => careful(state === "merge" ? "합치기를 마칠까요?" : "이어서 할까요?", state === "merge" ? "마치기" : "계속", () => go({ do: "continue", state }, onward));
  const skip = (state: GitState) => go({ do: "skip", state }, onward);
  const abort = (state: GitState) => go({ do: "abort", state }, onward);

  /** 커밋한다. saved는 커밋이 됐을 때 만든 커밋을 주어 부른다. 보내기는 커밋한 뒤에 하므로 보내지 못해도 커밋은 남는다. */
  const commit = (what: Omit<Extract<GitAction, { do: "commit" }>, "do">, saved: (made: string | null, fresh: Promise<void>) => void) => go({ do: "commit", ...what }, (run, fresh) => {
    saved(run.commit ?? null, fresh);
    const made = run.commit ? ` · ${shortId(run.commit)}` : "";
    // 보내지 못했으면 까닭을 적은 카드가 뜬다. 보낼 곳을 묻는 창이 뜰 때는 커밋이 됐다는 것을 알린다.
    if (run.unsent && run.unsent.code !== "GIT_TARGET") return;
    announce(run, what.push && !run.unsent ? `커밋하고 푸시했습니다${made}` : undefined, undoOf(client, repo, run) ?? (!what.push && status()?.remotes?.length ? { label: "푸시", run: () => push() } : undefined));
  }, turnTo("GIT_TARGET", { kind: "push" }));

  return {
    ask, fetch, pull, join, push, switchTo, checkout, track: (branch: string, track: string, back?: GitAsk) => move({ branch, track }, back), create, rename, revive, remove, stash, apply, drop, commit,
    merge, rebase, cherryPick, revert, solves, toConflict, resolve, unresolve, proceed, skip, abort,
  };
}
const CLASHED = "같은 곳을 다르게 고친 파일이 있어 멈췄습니다. 충돌을 풀면 이어서 할 수 있습니다.";
