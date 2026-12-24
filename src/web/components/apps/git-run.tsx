import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { Check, ChevronRight, CircleAlert, CircleSlash2, LoaderCircle, ScrollText, X } from "lucide-react";
import { relativeTime, type GitAction, type GitRun } from "@relay/core";
import { copyText } from "../../lib/feedback";
import { barePath } from "../../lib/files";
import { GitError, pathKey } from "../../lib/git";
import { shortId } from "../../lib/git-log";
import { cutOff, dismiss, going, restore, resume, stop, useFollow, useGitRuns, useGoing, type Follow } from "../../lib/git-run";
import { collapseHeight, enter, exit, expandHeight } from "../../lib/motion";
import { usePcOf } from "../../lib/pcs";
import { usePresence } from "../../lib/presence";
import { Button } from "../ui/button";

/* 저장소를 바꾸는 일의 진행과 결과. 도는 동안과 실패했을 때는 창 아래의 카드가, 지난 일은 실행 기록이 보인다. 잘 끝난 일은 알림 한 줄로 족하다. */

const WORDS: Partial<Record<GitAction["do"], readonly [name: string, doing: string, failed: string]>> = {
  commit: ["커밋", "커밋하는 중", "커밋하지 못했습니다"], discard: ["되돌리기", "변경을 되돌리는 중", "변경을 되돌리지 못했습니다"], restore: ["되살리기", "되돌린 내용을 되살리는 중", "되살리지 못했습니다"],
};
const wordsOf = (action: GitAction["do"]) => WORDS[action] ?? ["Git 작업", "Git 작업을 하는 중", "Git 작업을 끝내지 못했습니다"];

type Failure = { title: string; about: ReactNode; files?: readonly string[]; output: string; /** 까닭이 출력에만 있어 펼쳐 둔다 */ spread?: boolean; /** 터미널에서 할 일 */ fix?: string; /** 끝났는지 다시 물어 볼 수 있다 */ again?: boolean };
/** 왜 안 됐고 무엇을 하면 되는지 */
function failureOf({ action, run, error }: Follow, away: boolean): Failure {
  const title = wordsOf(action)[2], unsure = "결과를 확인하지 못했습니다";
  if (error && cutOff(error)) return { title: unsure, about: "연결이 끊겼습니다. 작업은 저장소가 있는 PC에서 끝났을 수 있습니다.", output: "", again: true };
  const code = run?.error?.code ?? (error instanceof GitError ? error.code : ""), message = run?.error?.message ?? error?.message ?? "", files = run?.error?.files, output = run?.output.trim() || run?.error?.detail || (error instanceof GitError ? error.output : null) || "";
  if (code === "RUN_GONE") return { title: unsure, about: "Relay가 다시 켜져 이 작업의 기록이 사라졌습니다. 변경 목록과 이력에서 되었는지 확인해 주세요.", output };
  if (code === "NOT_FOUND") return { title, about: away ? "그 PC의 Relay가 이 일을 모르는 옛 버전입니다. 업데이트한 뒤 다시 시도해 주세요." : message, output };
  if (code === "GIT_HOOK") return { title, about: "저장소의 훅이 커밋을 막았습니다. 아래 글을 보고 고친 뒤 다시 커밋해 주세요.", output, spread: true };
  if (code === "GIT_CHANGED") return { title, about: files ? "그 사이 파일이 바뀌었습니다. 새 내용을 확인하고 다시 해 주세요." : "그 사이 다른 커밋이 생겼습니다. 바뀐 내용을 확인하고 다시 해 주세요.", output: "", ...(files ? { files } : {}) };
  if (code === "GIT_IDENTITY") return { title, about: `커밋에 적을 이름과 이메일이 정해져 있지 않습니다. ${away ? "그 PC의 " : ""}터미널에서 아래 명령으로 정한 뒤 다시 커밋해 주세요.`, output: "", fix: 'git config --global user.name "이름"\ngit config --global user.email "이메일"' };
  if (code === "GIT_BUSY") return { title, about: `${message} 다른 Git 작업이 없는데도 되풀이되면 저장소의 .git 폴더에 index.lock 파일이 남은 것입니다.`, output };
  return { title, about: message, output, spread: code === "GIT_FAILED" };
}

/** git과 훅이 낸 글. 도는 동안에는 끝을 따라간다. */
function Output({ text, open }: { text: string; open: boolean }) {
  const { box, value } = usePresence(open ? text : null, expandHeight, collapseHeight), pre = useRef<HTMLPreElement>(null), stick = useRef(true);
  useLayoutEffect(() => { const el = pre.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [value]);
  return value === null ? null : <div ref={box} className="git-run-output"><pre ref={pre} tabIndex={0} aria-label="Git이 낸 글" onScroll={(event) => { const { scrollHeight, scrollTop, clientHeight } = event.currentTarget; stick.current = scrollHeight - scrollTop - clientHeight < 8; }}>{value}</pre></div>;
}

/** 창 아래에 뜨는 카드. 금방 끝나는 일에는 나타나지 않는다. */
export function GitRunCard({ repo }: { repo: string }) {
  const follow = useFollow(repo), client = useQueryClient(), away = usePcOf(repo) !== null, id = follow && going(follow) ? follow.id : null;
  const [late, setLate] = useState<string | null>(null), [stopping, setStopping] = useState<string | null>(null), [spread, setSpread] = useState<{ at: string; open: boolean } | null>(null);
  useEffect(() => { if (!id) return; const timer = setTimeout(() => setLate(id), 400); return () => clearTimeout(timer); }, [id]);
  const { box, value, leaving } = usePresence(follow && (id === null || late === id) ? follow : null, (el) => enter(el, { y: 14 }), (el) => exit(el, { y: 10 }));
  if (!value) return null;
  const busy = going(value), failure = busy ? null : failureOf(value, away), output = failure?.output ?? value.run?.output.trim() ?? "", { files } = failure ?? {};
  // 도는 동안에는 접어 두고, 실패한 까닭이 출력에만 있으면 펼친다. 사람이 펴거나 접었으면 그대로 둔다.
  const at = `${value.id}:${busy}`, open = spread?.at === at ? spread.open : failure?.spread ?? false;
  return <div ref={box} className="git-run material-menu" role="group" aria-label="Git 작업" data-tone={failure ? "error" : undefined} inert={leaving}>
    <header>{failure ? <CircleAlert aria-hidden="true" /> : <LoaderCircle className="git-spin" aria-hidden="true" />}
      <strong role={failure ? "alert" : "status"}>{failure?.title ?? wordsOf(value.action)[1]}</strong>
      {failure ? <Button type="button" variant="ghost" size="icon-xs" aria-label="알림 닫기" title="닫기" onClick={() => dismiss(repo, value.id)}><X aria-hidden="true" /></Button>
        : <Button type="button" size="xs" variant="secondary" disabled={stopping === value.id} onClick={() => { setStopping(value.id); stop(repo, value.id); }}>{stopping === value.id ? "멈추는 중" : "멈추기"}</Button>}
    </header>
    {(failure || value.cut) && <p>{failure?.about ?? "연결이 끊겨 다시 묻고 있습니다."}</p>}
    {files && <ul>{files.slice(0, 5).map((file) => <li key={file}>{file}</li>)}{files.length > 5 && <li>외 {files.length - 5}개</li>}</ul>}
    {failure?.fix && <code className="git-fix">{failure.fix}</code>}
    {output && <button type="button" className="git-run-more" aria-expanded={open} onClick={() => setSpread({ at, open: !open })}><ChevronRight aria-hidden="true" />{open ? "출력 접기" : "출력 보기"}</button>}
    {output && <Output text={output} open={open} />}
    {(failure?.fix || failure?.again) && <footer>
      {failure?.fix && <Button type="button" size="xs" variant="secondary" onClick={() => void copyText(failure.fix!)}>명령 복사</Button>}
      {failure?.again && <Button type="button" size="xs" onClick={() => resume(client, repo, value)}>다시 확인</Button>}
    </footer>}
  </div>;
}

/** 화면을 다시 열었는데 앞서 시킨 일이 아직 돌고 있으면 이어서 따라간다. */
export function useRunCare(repo: string | null, runs: readonly GitRun[] | undefined) {
  const client = useQueryClient(), running = runs?.find((run) => run.state === "running");
  useEffect(() => { if (repo && running && !useGitRuns.getState().repos[pathKey(repo)]) resume(client, repo, running); }, [client, repo, running?.id]);
}

/** 이 저장소에서 한 일. 되돌린 것은 여기서도 되살린다. */
export function GitRunList({ repo, runs, onRestore }: { repo: string; runs: readonly GitRun[]; onRestore?: () => void }) {
  const client = useQueryClient(), busy = useGoing(repo) !== null, back = new Set(runs.flatMap((run) => (run.action === "restore" && run.discard ? [run.discard] : []))), [open, setOpen] = useState<string | null>(null);
  return <ul className="git-runs">{runs.map((run) => { const output = run.output.trim(), spread = open === run.id; return <li key={run.id} data-state={run.state}>
    <div className="git-runs-head">
      {run.state === "running" ? <LoaderCircle className="git-spin" aria-label="도는 중" /> : run.state === "done" ? <Check aria-label="끝남" /> : run.state === "failed" ? <CircleAlert aria-label="실패" /> : <CircleSlash2 aria-label="멈춤" />}
      <span className="git-runs-text"><strong>{wordsOf(run.action)[0]}{run.about && <span>{run.about}</span>}</strong>
        <small>{[relativeTime(new Date(run.startedAt).toISOString()), run.commit && shortId(run.commit), run.error?.message ?? run.note, run.discard && back.has(run.discard) && run.action === "discard" && "되살림"].filter(Boolean).join(" · ")}</small></span>
      {run.action === "discard" && run.discard && !back.has(run.discard) && <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => { onRestore?.(); restore(client, repo, run.discard!); }}>되살리기</Button>}
      {output && <button type="button" className="git-runs-more" aria-expanded={spread} aria-label={`${spread ? "출력 접기" : "출력 보기"}: ${run.about || wordsOf(run.action)[0]}`} data-tooltip={spread ? "출력 접기" : "출력 보기"} onClick={() => setOpen(spread ? null : run.id)}><ChevronRight aria-hidden="true" /></button>}
    </div>
    {output && <Output text={output} open={spread} />}
  </li>; })}</ul>;
}

/** 도구 줄의 「실행 기록」 */
export function GitRunHistory({ repo, runs }: { repo: string; runs: readonly GitRun[] }) {
  const [open, setOpen] = useState(false);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><Button type="button" variant="ghost" size="icon-sm" className="git-runs-open" aria-label="실행 기록" title={open ? undefined : "실행 기록"}><ScrollText aria-hidden="true" /></Button></Popover.Trigger>
    <Popover.Portal><Popover.Content className="git-menu material-menu" align="end" sideOffset={6} collisionPadding={12} aria-label="실행 기록">
      <p className="git-runs-about">{barePath(repo)}에서 한 일입니다. Relay를 켜 둔 동안만 남습니다.</p>
      <GitRunList repo={repo} runs={runs} onRestore={() => setOpen(false)} />
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
