import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitAction, GitRun, GitRunError } from "@relay/core";
import { say, type Toast } from "./feedback";
import { askGit, GitError, gitUrl, pathKey, reloadRepo } from "./git";
import { shortId } from "./git-log";
import { holdReload } from "./hold";
import { ConnectionError } from "./queries";

/* 저장소를 바꾸는 일. 화면은 시작만 부탁하고 진행은 따로 읽는다. 번호를 화면이 정해 보내므로, 연결이 끊겨 같은 부탁을 다시 보내도 일은 한 번만 된다. */

/** 이 창이 따라가는 실행. 저장소마다 하나이고, 잘 끝나면 사라진다. */
export type Follow = {
  id: string; action: GitAction["do"]; begun: number;
  /** 마지막으로 읽은 모습. 아직 답을 받지 못했으면 null이다. */
  run: GitRun | null;
  /** 시작하지 못했거나 끝을 알 수 없게 된 까닭 */
  error: Error | null;
  /** 연결이 끊겨 다시 묻고 있다 */
  cut: boolean;
  /** 같은 일을 다시 부탁한다. 화면을 다시 열어 따라가기만 하는 실행이면 무엇을 부탁했는지 모르므로 null이다. */
  retry: ((next?: Toast["action"]) => void) | null;
};
export const useGitRuns = create<{ repos: Readonly<Record<string, Follow>> }>(() => ({ repos: {} }));

export const going = (follow: Follow | undefined) => follow !== undefined && follow.error === null && (follow.run === null || follow.run.state === "running");
export const useFollow = (repo: string) => useGitRuns((state) => state.repos[pathKey(repo)]);
/** 다른 일이 돌고 있어 시작할 수 없으면 그렇게 알리고 true를 준다. */
export function occupied(repo: string): boolean {
  if (!going(useGitRuns.getState().repos[pathKey(repo)])) return false;
  say("다른 Git 작업이 끝난 뒤 다시 시도해 주세요.");
  return true;
}
/** 지금 도는 일. 없으면 null이다. */
export const useGoing = (repo: string) => useGitRuns((state) => { const follow = state.repos[pathKey(repo)]; return follow && going(follow) ? follow.action : null; });
if (typeof window !== "undefined") holdReload(() => Object.values(useGitRuns.getState().repos).some(going) && "끝나지 않은 Git 작업이 있습니다");

// ── 요청 ──

/** 닿지 못했거나 답이 오다 끊겼다. 서버가 거절한 것이 아니므로 다시 물어 본다. */
export const cutOff = (error: unknown) => error instanceof ConnectionError || (error instanceof DOMException && error.name === "TimeoutError")
  || (error instanceof GitError && (["PC_TIMEOUT", "PC_OFFLINE", "PC_BUSY"].includes(error.code) || (error.code === "" && error.status >= 500)));
/** 시작할 때와 진행을 읽을 때 물어 볼 횟수. 휴대폰이 잠들면 타이머도 멈추므로 시간이 아니라 횟수로 센다. */
const START_TRIES = 6, LOOK_TRIES = 28, ANSWER_MS = 65_000;
const pause = (ms: number) => new Promise((go) => setTimeout(go, ms));
async function reach(ask: () => Promise<GitRun>, starting: boolean, onCut: () => void): Promise<GitRun> {
  for (let tried = 1, gap = 500; ; tried++, gap = Math.min(gap * 2, 5_000)) {
    try { return await ask(); } catch (error) {
      // 처음부터 PC가 꺼져 있었으면 아무 일도 시작되지 않았다. 다시 묻지 않고 바로 알린다.
      if (starting && tried === 1 && error instanceof GitError && error.code === "PC_OFFLINE") throw new GitError(error.message, "NOT_STARTED", null, error.status);
      if (!cutOff(error) || tried >= (starting ? START_TRIES : LOOK_TRIES)) throw error;
      onCut();
      await pause(gap);
    }
  }
}
async function runOf(asked: Promise<Response>): Promise<GitRun> {
  const response = await asked;
  // 답이 오다 끊긴 것도 닿지 못한 것이다. 시간이 다 된 것은 그대로 둔다.
  try { return (await response.json() as { run: GitRun }).run; } catch (error) { throw error instanceof DOMException ? error : new ConnectionError(error); }
}
const send = (name: string, body: unknown) => runOf(askGit(gitUrl(name), { method: "POST", signal: AbortSignal.timeout(ANSWER_MS), headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
async function look(repo: string, id: string): Promise<GitRun> {
  try { return await runOf(askGit(gitUrl(`runs/${id}`, { path: repo }), { signal: AbortSignal.timeout(ANSWER_MS) })); } catch (error) {
    // 기록은 Relay를 켜 둔 동안만 남는다. 끝났는지는 저장소를 봐야 안다.
    throw error instanceof GitError && error.code === "NOT_FOUND" ? new GitError("이 작업의 기록이 없습니다.", "RUN_GONE", null, error.status) : error;
  }
}

// ── 따라가기 ──

/** 잘 끝났을 때 할 일. fresh는 저장소를 새로 읽고 나면 풀린다. */
export type Done = (run: GitRun, fresh: Promise<void>) => void;
/** 안 됐을 때 이어서 할 일을 스스로 보이면(합칠 방법을 묻는 창, 충돌 풀기) true를 준다. 그러면 창의 카드를 띄우지 않는다. 커밋은 됐지만 보내지 못한 때에도 부른다. next는 다 끝난 뒤에 두려던 단추이고, note는 까닭과 함께 알릴 말이다. */
export type Failed = (error: GitRunError, fresh: Promise<void>, next: Toast["action"], note: string | undefined) => boolean;
/** 끝나면 한 번 할 일. 연결이 끊겼다가 나중에 끝난 것을 알게 돼도 그때 한다. */
const after = new Map<string, { done: Done; failed: Failed | undefined; next: Toast["action"] }>();

/** 끝난 일을 한 줄로 */
function doneText({ action, about, commit, count }: GitRun): string {
  const made = commit && shortId(commit);
  switch (action) {
    case "commit": return made ? `커밋했습니다 · ${made}` : "커밋했습니다.";
    case "discard": return "변경을 되돌렸습니다.";
    case "restore": return "되돌린 내용을 되살렸습니다.";
    case "fetch": return "원격을 새로 확인했습니다.";
    case "pull": return count ? `커밋 ${count.toLocaleString()}개를 가져왔습니다.` : "가져올 커밋이 없습니다.";
    case "push": return count ? `커밋 ${count.toLocaleString()}개를 푸시했습니다.` : count === 0 ? "푸시할 커밋이 없습니다. 이미 원격에 있습니다." : `${about} 브랜치를 푸시했습니다.`;
    case "switch": return `${about} 브랜치로 옮겼습니다.${made ? ` 있던 커밋(${made})은 어느 브랜치에도 없습니다.` : ""}`;
    case "branch": return `${about} 브랜치를 만들었습니다.`;
    case "branch-rename": return `브랜치의 이름을 바꿨습니다 · ${about}`;
    case "branch-delete": return `${about} 브랜치를 지웠습니다.${made ? ` 마지막 커밋은 ${made}입니다.` : ""}`;
    case "stash": return "변경을 스태시에 넣었습니다.";
    case "stash-apply": return "스태시를 꺼냈습니다.";
    case "stash-drop": return "스태시를 버렸습니다.";
    case "merge": return count ? `커밋 ${count.toLocaleString()}개를 합쳤습니다${made ? ` · ${made}` : ""}` : "이미 모두 들어 있어 합칠 것이 없습니다.";
    case "rebase": return count ? `내 커밋 ${count.toLocaleString()}개를 ${about} 뒤에 다시 얹었습니다.` : commit ? `${about} 브랜치까지 앞으로 옮겼습니다.` : `이미 ${about} 뒤에 있어 할 일이 없습니다.`;
    case "cherry-pick": return `커밋을 가져왔습니다${made ? ` · ${made}` : ""}`;
    case "revert": return `커밋을 되돌렸습니다${made ? ` · ${made}` : ""}`;
    case "resolve": return "충돌을 풀었습니다.";
    case "unresolve": return "다시 풀 수 있게 되돌렸습니다.";
    case "continue": return made ? `모두 마쳤습니다 · ${made}` : "다음으로 넘어갔습니다.";
    case "skip": return made ? `건너뛰고 마쳤습니다 · ${made}` : "커밋을 건너뛰었습니다.";
    case "abort": return "그만두고 시작하기 전으로 돌아갔습니다.";
    default: return "끝났습니다.";
  }
}
/** 끝난 일을 알린다. 일부만 됐거나 알아 둘 것이 있으면 그 말을 대신 보인다. 시작할 때 이어서 할 일을 정해 두었으면(스태시에 넣은 변경 꺼내기) action보다 그것이 먼저다. */
export const announce = (run: GitRun, text = doneText(run), action?: Toast["action"]) => say(run.note ?? text, run.note ? "note" : "done", after.get(run.id)?.next ?? action);

async function track(client: QueryClient, repo: string, { id, action }: Pick<GitRun, "id" | "action">, start: () => Promise<GitRun>, retry: Follow["retry"] = null): Promise<GitRun | undefined> {
  const key = pathKey(repo);
  const put = (next: Partial<Follow> | null) => useGitRuns.setState(({ repos }) => {
    const { [key]: now, ...others } = repos;
    return now?.id !== id ? {} : { repos: next ? { ...others, [key]: { ...now, ...next } } : others };
  });
  const onCut = () => put({ cut: true });
  useGitRuns.setState(({ repos }) => ({ repos: { ...repos, [key]: { id, action, begun: Date.now(), run: null, error: null, cut: false, retry } } }));
  try {
    // 따라가기만 하는 실행은 이미 시작한 것이다. 닿지 못해도 시작하지 못했다고 하지 않는다.
    let run = await reach(start, retry !== null, onCut);
    for (let gap = 300; run.state === "running"; gap = Math.min(gap * 1.4, 2_000)) {
      put({ run, cut: false });
      await pause(gap);
      run = await reach(() => look(repo, id), false, onCut);
    }
    const { done, failed } = after.get(id) ?? { done: (run: GitRun) => announce(run), failed: undefined }, trouble = run.state === "failed" ? run.error : run.unsent;
    const fresh = reloadRepo(client, repo);
    // 잘 끝났으면 알림으로, 안 된 것이 있으면 창의 카드로 알린다.
    put(trouble && !failed?.(trouble, fresh, after.get(id)?.next, run.note) ? { run, cut: false } : null);
    if (run.state === "done") done(run, fresh); else if (run.state === "cancelled") say(["멈췄습니다.", run.note].filter(Boolean).join(" "), "note", undoOf(client, repo, run));
    void fresh.finally(() => after.delete(id));
    return run;
  } catch (error) {
    if (!cutOff(error)) after.delete(id);
    put({ error: error as Error, cut: false });
    void reloadRepo(client, repo);
  }
}

/** 일을 하나 부탁한다. 잘 끝나면 done을, 안 됐으면 failed를 부른다. next는 끝난 뒤의 알림에 둘 단추다. 이미 도는 일이 있으면 시작하지 않는다. */
export function act(client: QueryClient, repo: string, action: GitAction, done: Done = (run) => announce(run), failed?: Failed, next?: Toast["action"]): Promise<GitRun | undefined> | undefined {
  if (occupied(repo)) return;
  const id = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  after.set(id, { done, failed, next });
  return track(client, repo, { id, action: action.do }, () => send("runs", { path: repo, id, action }), (then = next) => act(client, repo, action, done, failed, then));
}
/** 이미 도는 실행을 따라간다. 화면을 다시 열었거나, 연결이 끊겨 끝을 보지 못했을 때다. */
export const resume = (client: QueryClient, repo: string, run: Pick<GitRun, "id" | "action">) => void track(client, repo, run, () => look(repo, run.id));
/** 멈추라고 이른다. 멈춘 결과는 따라가던 쪽이 읽는다. */
export const stop = (repo: string, id: string) => void send(`runs/${id}/cancel`, { path: repo }).catch((error: Error) => say(error.message));
/** 실패를 알린 카드를 치운다. */
export function dismiss(repo: string, id: string) {
  after.delete(id);
  useGitRuns.setState(({ repos }) => { const { [pathKey(repo)]: found, ...others } = repos; return found?.id === id && !going(found) ? { repos: others } : {}; });
}
/** 되돌린 내용을 되살린다. */
export const restore = (client: QueryClient, repo: string, discard: string) => act(client, repo, { do: "restore", discard });
/** 이 일이 지운 변경을 되살리는 단추. 되살릴 것이 없으면 undefined다. */
export const undoOf = (client: QueryClient, repo: string, { discard }: GitRun): Toast["action"] => (discard ? { label: "되살리기", run: () => restore(client, repo, discard) } : undefined);
