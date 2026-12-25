import { RelayError, type GitAction, type GitRun, type GitRunError } from "@relay/core";
import type { Job } from "./commit";
import { UNDOS } from "./discard";
import { gitFail } from "./git";
import type { Repo } from "./repo";

/* 저장소를 바꾸는 일은 모두 실행 하나로 남긴다. 오래 걸리고 도중에 연결이 끊길 수 있어, 화면은 시작만 부탁하고 진행은 따로 읽는다.
   메모리에만 두므로 Relay를 다시 켜면 사라진다. 그때 화면은 저장소의 상태를 새로 읽는다. */

/** 저장소마다 남겨 둘 실행의 수와, 실행마다 남길 출력(끝부분)의 길이. 목록에는 더 짧게 싣는다. */
const KEEP = 50, TAIL = 64 * 1024, LISTED = 4 * 1024;
export type Work = (job: Required<Omit<Job, "ask">>) => Promise<Pick<GitRun, "commit" | "count" | "unsent" | "discard" | "note">>;
type Entry = { run: GitRun; dir: string; stop: AbortController; ended: Promise<void> };

/** 끝내지 못했어도 알릴 것: 지워진 변경을 되살리는 번호와 까닭 */
const leftOf = (error: unknown): Pick<GitRun, "discard" | "note"> => { const { discard, note } = ((error as Partial<RelayError> | null)?.details ?? {}) as Partial<GitRun>; return { ...(discard ? { discard } : {}), ...(note ? { note } : {}) }; };
/** 실행에 적을 까닭 */
export function runError(error: unknown): GitRunError {
  const { code, message, details } = error instanceof RelayError ? error : gitFail("GIT_FAILED", { detail: error instanceof Error ? error.message : String(error) }), { detail, files } = (details ?? {}) as Partial<GitRunError>;
  return { code, message, ...(detail ? { detail } : {}), ...(files ? { files } : {}) };
}
/** 진행률은 줄을 넘기지 않고 같은 줄을 고쳐 쓴다(\r). 터미널처럼 마지막에 쓴 것만 남긴다. */
export function typed(before: string, text: string): string {
  const at = before.lastIndexOf("\n") + 1;
  return before.slice(0, at) + (before.slice(at) + text).split("\n").map((line) => line.slice(line.lastIndexOf("\r", line.length - 2) + 1)).join("\n");
}

export class GitRuns {
  private readonly entries = new Map<string, Entry>();

  /** 도는 실행이 있다. 그동안에는 업데이트가 Relay를 갈아 끼우지 않는다. */
  get busy(): boolean { return this.running() !== undefined; }
  private running(dir?: string) { return [...this.entries.values()].find((entry) => entry.run.state === "running" && (dir === undefined || entry.dir === dir)); }

  /** 같은 id를 다시 받으면 새로 하지 않고 그 실행을 돌려준다. 저장소 하나에서는 한 번에 하나만 한다. */
  start(id: string, repo: Repo, action: GitAction["do"], about: string, work: Work): GitRun {
    const known = this.get(id, repo);
    if (known) return known;
    if (this.entries.has(id)) throw new RelayError("INVALID_ARGUMENT", "이미 다른 저장소에서 쓴 실행 번호입니다.", 2, 409);
    if (this.running(repo.dir)) throw gitFail("GIT_BUSY");
    const stop = new AbortController(), run: GitRun = { id, path: repo.root, action, about, state: "running", startedAt: Date.now(), endedAt: null, output: "", error: null };
    const say = (text: string) => { run.output = typed(run.output, text).slice(-TAIL); };
    const ended = (async () => {
      try { Object.assign(run, await work({ signal: stop.signal, say }), { state: "done" }); } catch (error) {
        run.error = runError(error);
        Object.assign(run, leftOf(error), { state: run.error.code === "GIT_CANCELLED" ? "cancelled" : "failed" });
      }
      run.endedAt = Date.now();
      this.forget();
    })();
    this.entries.set(id, { run, dir: repo.dir, stop, ended });
    return run;
  }
  get(id: string, repo: Repo): GitRun | null { const found = this.entries.get(id); return found && found.dir === repo.dir ? found.run : null; }
  /** 최근에 시작한 것부터 */
  list(repo: Repo): GitRun[] { return [...this.entries.values()].filter((entry) => entry.dir === repo.dir).map(({ run }) => ({ ...run, output: run.output.slice(-LISTED) })).reverse(); }
  /** 멈추라고 이른다. 멈춘 결과는 조금 뒤에 실행에 적힌다. */
  cancel(id: string, repo: Repo): GitRun | null { const run = this.get(id, repo); if (run?.state === "running") this.entries.get(id)!.stop.abort(); return run; }
  /** 금방 끝나는 일이면 끝난 모습으로 답할 수 있게 잠깐 기다린다. */
  async settle(id: string, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.entries.get(id)?.ended, new Promise<void>((go) => { timer = setTimeout(go, ms); })]);
    clearTimeout(timer);
  }
  /** 저장소마다 최근 것만 남긴다. 지워진 변경을 되살릴 수 있는 실행은 되살릴 내용이 남아 있는 동안 함께 둔다. */
  private forget() {
    const counts = new Map<string, number>();
    for (const [id, { run, dir }] of [...this.entries].reverse()) {
      if (run.state === "running") continue;
      const undo = run.discard !== undefined && run.action !== "restore", key = `${undo}\0${dir}`, count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count > (undo ? UNDOS : KEEP)) this.entries.delete(id);
    }
  }
}
