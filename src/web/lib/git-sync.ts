import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitAction, GitBranches, GitRef, GitRunError, GitStash } from "@relay/core";
import { say } from "./feedback";
import { pathKey, useGit, type GitStatus } from "./git";
import { shortId } from "./git-log";
import { act, announce, type Done, type Failed } from "./git-run";

/* 브랜치·원격·스태시로 하는 일. 단추와 메뉴는 여러 곳(도구 줄, 이력의 왼쪽, 커밋 칸, 실패 카드)에 있지만 하는 일과 묻는 창은 하나다. 묻는 창은 components/apps/git-sync.tsx가 그린다. */

/** 하기 전에 사람에게 물을 것. 한 번에 하나만 묻는다. */
export type GitAsk =
  /** 새 브랜치. start는 갈라질 커밋, from은 그것을 부르는 말이다. here면 옮기지 않고 만들기만 한다. */
  | { kind: "new"; start: string; from: string; name?: string; here?: boolean }
  /** 원격 브랜치를 따라갈 내 브랜치. 같은 이름을 이미 쓰고 있어 이름을 묻는다. */
  | { kind: "track"; remote: string; name: string }
  | { kind: "rename"; branch: GitRef }
  /** force는 합치지 않은 커밋이 있어 한 번 더 묻는 것이다. */
  | { kind: "delete"; branch: GitRef; force: boolean }
  | { kind: "pull" }
  | { kind: "push" }
  /** then은 넣은 뒤 이어서 할 일이다. 넣은 스태시를 받는다. */
  | { kind: "stash"; then?: (stash: string) => void }
  | { kind: "drop"; stash: GitStash }
  | { kind: "bots"; title: string; label: string; go: () => void };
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

export type Sync = ReturnType<typeof syncOf>;
/** 저장소 하나에서 할 수 있는 일 */
export const useSync = (repo: string): Sync => { const client = useQueryClient(); return useMemo(() => syncOf(client, repo), [client, repo]); };

function syncOf(client: QueryClient, repo: string) {
  const status = () => client.getQueryData<GitStatus>(["git", "status", repo]), go = (action: GitAction, done?: Done, failed?: Failed) => act(client, repo, action, done, failed);
  const ask = (what: GitAsk) => useGitAsk.setState({ ask: { ...what, repo, at: ++asked } });
  /** 작업 파일이나 지금 브랜치를 바꾸는 일은 봇이 일하는 중이면 한 번 묻는다. */
  const careful = (title: string, label: string, run: () => void) => { if (status()?.bots.length) ask({ kind: "bots", title, label, go: run }); else run(); };
  /** 실패가 물음으로 이어지면 카드 대신 그 창을 연다. */
  const turnTo = (code: GitRunError["code"], what: GitAsk): Failed => (error) => { if (error.code !== code) return false; ask(what); return true; };
  /** 보던 스태시가 없어졌으면 이력으로 돌아간다. */
  const leave = (stash: string) => { const { commit, pick } = useGit.getState(); if (commit === stash) pick(null); };

  // ── 원격 ──
  const pull = () => careful("원격의 커밋을 가져올까요?", "가져오기", () => go({ do: "pull", how: "ff" }, undefined, turnTo("GIT_DIVERGED", { kind: "pull" })));
  const join = (how: Join) => {
    keepJoin(repo, how);
    go({ do: "pull", how }, (run) => announce(run, !run.count ? undefined : how === "merge" ? `커밋 ${run.count.toLocaleString()}개를 합쳤습니다.` : `커밋 ${run.count.toLocaleString()}개를 가져와 내 커밋을 그 뒤에 다시 얹었습니다.`));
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
  const move = (to: { branch: string; start?: string; track?: string }) => careful(`${to.branch} 브랜치로 옮길까요?`, "옮기기", () => go({ do: "switch", ...to }, moved(status()?.repo.branch ?? null, to.start !== undefined || to.track !== undefined)));
  function switchTo(branch: string) { if (branch === status()?.repo.branch) say("이미 이 브랜치에 있습니다."); else move({ branch }); }
  /** 원격 브랜치를 고르면 그것을 따라가는 내 브랜치로 옮긴다. 없으면 같은 이름으로 만들고, 그 이름을 이미 쓰고 있으면 이름을 묻는다. */
  const checkout = (remote: string, name: string) => {
    const mine = client.getQueryData<GitBranches>(["git", "branches", repo])?.refs.filter((ref) => ref.kind === "branch") ?? [], follows = mine.find((ref) => ref.upstream === remote);
    if (follows) switchTo(follows.name); else if (mine.some((ref) => ref.name === name)) ask({ kind: "track", remote, name }); else move({ branch: name, track: remote });
  };
  const create = (branch: string, start: string, here: boolean) => { if (here) go({ do: "branch", branch, start }, (run) => announce(run, undefined, { label: "옮기기", run: () => switchTo(branch) })); else move({ branch, start }); };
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
  }));
  const stash = (message: string, untracked: boolean, then?: (stash: string) => void) => careful("변경을 스태시에 넣을까요?", "넣기", () => go({ do: "stash", message, untracked }, (run) => { if (then) then(run.commit!); else announce(run, undefined, { label: "꺼내기", run: () => apply(run.commit!) }); }));
  const drop = (stash: string) => go({ do: "stash-drop", stash }, (run) => { leave(stash); announce(run); });

  /** 커밋한다. saved는 커밋이 됐을 때 부른다. 보내기는 커밋한 뒤에 하므로 보내지 못해도 커밋은 남는다. */
  const commit = (what: Omit<Extract<GitAction, { do: "commit" }>, "do">, saved: () => void) => go({ do: "commit", ...what }, (run) => {
    saved();
    const made = run.commit ? ` · ${shortId(run.commit)}` : "";
    // 보내지 못했으면 까닭을 적은 카드가 뜬다. 보낼 곳을 묻는 창이 뜰 때는 커밋이 됐다는 것을 알린다.
    if (run.unsent && run.unsent.code !== "GIT_TARGET") return;
    announce(run, what.push && !run.unsent ? `커밋하고 보냈습니다${made}` : undefined, !what.push && status()?.remotes?.length ? { label: "보내기", run: () => push() } : undefined);
  }, turnTo("GIT_TARGET", { kind: "push" }));

  return { ask, fetch, pull, join, push, switchTo, checkout, track: (branch: string, track: string) => move({ branch, track }), create, rename, revive, remove, stash, apply, drop, commit };
}
