import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { GitAction, GitRun } from "@relay/core";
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
};
export const useGitRuns = create<{ repos: Readonly<Record<string, Follow>> }>(() => ({ repos: {} }));

export const going = (follow: Follow | undefined) => follow !== undefined && follow.error === null && (follow.run === null || follow.run.state === "running");
export const useFollow = (repo: string) => useGitRuns((state) => state.repos[pathKey(repo)]);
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
const runOf = async (response: Promise<Response>) => (await (await response).json() as { run: GitRun }).run;
const send = (name: string, body: unknown) => runOf(askGit(gitUrl(name), { method: "POST", signal: AbortSignal.timeout(ANSWER_MS), headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
async function look(repo: string, id: string): Promise<GitRun> {
  try { return await runOf(askGit(gitUrl(`runs/${id}`, { path: repo }), { signal: AbortSignal.timeout(ANSWER_MS) })); } catch (error) {
    // 기록은 Relay를 켜 둔 동안만 남는다. 끝났는지는 저장소를 봐야 안다.
    throw error instanceof GitError && error.code === "NOT_FOUND" ? new GitError("이 작업의 기록이 없습니다.", "RUN_GONE", null, error.status) : error;
  }
}

// ── 따라가기 ──

/** 끝나면 한 번 할 일. 연결이 끊겼다가 나중에 끝난 것을 알게 돼도 그때 한다. */
const after = new Map<string, (run: GitRun) => void>();
const DONE: Partial<Record<GitAction["do"], string>> = { commit: "커밋했습니다.", discard: "변경을 되돌렸습니다.", restore: "되돌린 내용을 되살렸습니다." };
/** 끝난 일을 알린다. 일부만 됐거나 알아 둘 것이 있으면 그 말을 대신 보인다. */
export const announce = (run: GitRun, text = run.commit ? `커밋했습니다 · ${shortId(run.commit)}` : DONE[run.action] ?? "끝났습니다.", action?: Toast["action"]) => say(run.note ?? text, run.note ? "note" : "done", action);

async function track(client: QueryClient, repo: string, { id, action }: Pick<GitRun, "id" | "action">, start: () => Promise<GitRun>): Promise<void> {
  const key = pathKey(repo);
  const put = (next: Partial<Follow> | null) => useGitRuns.setState(({ repos }) => {
    const { [key]: now, ...others } = repos;
    return now?.id !== id ? {} : { repos: next ? { ...others, [key]: { ...now, ...next } } : others };
  });
  const onCut = () => put({ cut: true });
  useGitRuns.setState(({ repos }) => ({ repos: { ...repos, [key]: { id, action, begun: Date.now(), run: null, error: null, cut: false } } }));
  try {
    let run = await reach(start, true, onCut);
    for (let gap = 300; run.state === "running"; gap = Math.min(gap * 1.4, 2_000)) {
      put({ run, cut: false });
      await pause(gap);
      run = await reach(() => look(repo, id), false, onCut);
    }
    const then = after.get(id) ?? announce;
    after.delete(id);
    // 잘 끝났으면 알림으로, 실패했으면 창의 카드로 알린다.
    put(run.state === "failed" ? { run, cut: false } : null);
    if (run.state === "done") then(run); else if (run.state === "cancelled") say("멈췄습니다.");
  } catch (error) {
    if (!cutOff(error)) after.delete(id);
    put({ error: error as Error, cut: false });
  } finally { void reloadRepo(client, repo); }
}

/** 일을 하나 부탁한다. 끝나면 done을 부른다. 이미 도는 일이 있으면 시작하지 않는다. */
export function act(client: QueryClient, repo: string, action: GitAction, done: (run: GitRun) => void = announce) {
  if (going(useGitRuns.getState().repos[pathKey(repo)])) { say("다른 Git 작업이 끝난 뒤 다시 시도해 주세요."); return; }
  const id = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  after.set(id, done);
  void track(client, repo, { id, action: action.do }, () => send("runs", { path: repo, id, action }));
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
