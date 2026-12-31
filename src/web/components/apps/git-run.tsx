import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { Check, ChevronRight, CircleAlert, CircleSlash2, LoaderCircle, ScrollText, X } from "lucide-react";
import { relativeTime, type GitAction, type GitRun } from "@relay/core";
import { copyText } from "../../lib/feedback";
import { barePath } from "../../lib/files";
import { GitError, pathKey, useGit } from "../../lib/git";
import { shortId } from "../../lib/git-log";
import { cutOff, dismiss, going, resume, stop, undoOf, useFollow, useGitRuns, useGoing, type Follow } from "../../lib/git-run";
import { useSync, type Sync } from "../../lib/git-sync";
import { collapseHeight, enter, exit, expandHeight } from "../../lib/motion";
import { usePcOf } from "../../lib/pcs";
import { usePresence } from "../../lib/presence";
import { Button } from "../ui/button";
import { sizable } from "../desktop/panel-size";

/* 저장소를 바꾸는 일의 진행과 결과. 도는 동안과 실패했을 때는 창 아래의 카드가, 지난 일은 실행 기록이 보인다. 잘 끝난 일은 알림 한 줄로 족하다. */

const WORDS: Partial<Record<GitAction["do"], readonly [name: string, doing: string, failed: string]>> = {
  commit: ["커밋", "커밋하는 중", "커밋하지 못했습니다"], discard: ["되돌리기", "변경을 되돌리는 중", "변경을 되돌리지 못했습니다"], restore: ["되살리기", "되돌린 내용을 되살리는 중", "되살리지 못했습니다"],
  fetch: ["새로 확인", "원격을 확인하는 중", "원격을 확인하지 못했습니다"], pull: ["가져오기", "원격의 커밋을 가져오는 중", "가져오지 못했습니다"], push: ["푸시", "커밋을 푸시하는 중", "푸시하지 못했습니다"],
  switch: ["브랜치 옮기기", "브랜치를 옮기는 중", "브랜치를 옮기지 못했습니다"], branch: ["새 브랜치", "브랜치를 만드는 중", "브랜치를 만들지 못했습니다"],
  "branch-rename": ["브랜치 이름 바꾸기", "브랜치의 이름을 바꾸는 중", "브랜치의 이름을 바꾸지 못했습니다"], "branch-delete": ["브랜치 지우기", "브랜치를 지우는 중", "브랜치를 지우지 못했습니다"],
  merge: ["합치기", "브랜치를 합치는 중", "합치지 못했습니다"], rebase: ["다시 얹기", "내 커밋을 다시 얹는 중", "다시 얹지 못했습니다"],
  "cherry-pick": ["커밋 가져오기", "커밋을 가져오는 중", "커밋을 가져오지 못했습니다"], revert: ["커밋 되돌리기", "커밋을 되돌리는 중", "커밋을 되돌리지 못했습니다"],
  resolve: ["충돌 풀기", "충돌을 푸는 중", "충돌을 풀지 못했습니다"], unresolve: ["다시 풀기", "충돌한 모습으로 되돌리는 중", "다시 풀 수 있게 되돌리지 못했습니다"],
  continue: ["이어서 하기", "이어서 하는 중", "마치지 못했습니다"], skip: ["건너뛰기", "커밋을 건너뛰는 중", "건너뛰지 못했습니다"], abort: ["그만두기", "시작하기 전으로 돌아가는 중", "그만두지 못했습니다"],
  stash: ["스태시에 넣기", "변경을 스태시에 넣는 중", "스태시에 넣지 못했습니다"], "stash-apply": ["스태시 꺼내기", "스태시를 꺼내는 중", "스태시를 꺼내지 못했습니다"], "stash-drop": ["스태시 버리기", "스태시를 버리는 중", "스태시를 버리지 못했습니다"],
};
/** 멈출 수 있는 일. 나머지는 금방 끝나고, 도중에 끊으면 파일이 반만 바뀐 채 남는다. */
const STOPS: ReadonlySet<GitAction["do"]> = new Set(["commit", "discard", "restore", "fetch", "pull", "push"]);
/** 하던 일을 마무리하는 셋. 치워 둘 변경이 아니라 멈춰 있는 자리의 일이다. */
const ENDS: ReadonlySet<GitAction["do"]> = new Set(["continue", "skip", "abort"]);
const wordsOf = (action: GitAction["do"]) => WORDS[action] ?? ["Git 작업", "Git 작업을 하는 중", "Git 작업을 끝내지 못했습니다"];

type Todo = { label: string; run: () => void };
type Failure = { title: string; about: ReactNode; files?: readonly string[]; output: string; /** 까닭이 출력에만 있어 펼쳐 둔다 */ spread?: boolean; /** 터미널에서 할 일 */ fix?: string; /** 이어서 할 일 */ todo?: Todo };
/** 왜 안 됐고 무엇을 하면 되는지. ask는 끝났는지 다시 물어 보는 것이다. */
function failureOf({ action: asked, run, error, retry }: Follow, away: boolean, sync: Sync, ask: () => void): Failure {
  // 「커밋하고 푸시」에서 커밋은 됐으면 남은 것은 푸시뿐이다. 다시 시도해도 커밋을 되풀이하지 않는다.
  const unsent = run?.unsent, action = unsent ? "push" : asked, why = unsent ?? run?.error;
  const title = unsent ? "커밋했지만 푸시하지 못했습니다" : wordsOf(action)[2], unsure = "결과를 확인하지 못했습니다";
  if (error && cutOff(error)) return { title: unsure, about: "연결이 끊겼습니다. 작업은 저장소가 있는 PC에서 끝났을 수 있습니다.", output: "", todo: { label: "다시 확인", run: ask } };
  const code = why?.code ?? (error instanceof GitError ? error.code : ""), message = why?.message ?? error?.message ?? "", files = why?.files, output = run?.output.trim() || why?.detail || (error instanceof GitError ? error.output : null) || "";
  const once: Follow["retry"] = unsent ? () => sync.push() : retry, again = once && { todo: { label: "다시 시도", run: () => once() } }, stash = action.startsWith("stash");
  if (code === "RUN_GONE") return { title: unsure, about: "Relay가 다시 켜져 이 작업의 기록이 사라졌습니다. 변경 목록과 이력에서 되었는지 확인해 주세요.", output };
  if (code === "NOT_FOUND") return { title, about: away ? "그 PC의 Relay가 이 일을 모르는 옛 버전입니다. 업데이트한 뒤 다시 시도해 주세요." : message, output };
  if (code === "GIT_HOOK") return { title, about: action === "commit" ? "저장소의 훅이 커밋을 막았습니다. 아래 글을 보고 고친 뒤 다시 커밋해 주세요." : action === "push" ? "저장소의 훅이 막았습니다. 아래 글을 보고 고친 뒤 다시 푸시해 주세요." : "저장소의 훅이 막아 하던 자리에서 멈췄습니다. 아래 글을 보고 고친 뒤 이어서 해 주세요.", output, spread: true };
  if (code === "GIT_REFUSED") return { title, about: "원격 저장소의 규칙이 막았습니다. 보호하는 브랜치이거나 권한이 모자랄 수 있습니다. 아래 글에서 까닭을 확인해 주세요.", output, spread: true };
  if (code === "GIT_REJECTED") return { title, about: "원격에 아직 받지 않은 커밋이 있습니다. 먼저 가져온 뒤 다시 푸시해 주세요.", output, todo: { label: "가져오기", run: sync.pull } };
  if (code === "GIT_DIVERGED" && action === "merge") return { title, about: "두 브랜치가 갈라져 있는데, 이 저장소는 한 줄로 이어질 때만 합치게 설정돼 있습니다(merge.ff=only). 내 커밋을 그 브랜치 뒤에 다시 얹거나 설정을 바꿔 주세요.", output: "" };
  if (code === "GIT_DIVERGED") return { title, about: "내 커밋과 원격의 커밋이 갈라졌습니다.", output: "", todo: { label: "합칠 방법 고르기", run: () => sync.ask({ kind: "pull" }) } };
  if (code === "GIT_TARGET") return { title, about: message, output: "", todo: { label: "푸시할 곳 고르기", run: () => sync.ask({ kind: "push" }) } };
  if (code === "GIT_AUTH") return { title, about: away ? "저장소가 있는 PC가 원격 저장소에 로그인하지 못했습니다. 다른 기기에서 부른 일로는 그 PC에 로그인 창을 띄우지 않습니다. 그 PC의 Relay에서 한 번 가져오거나 푸시해 로그인해 두면 여기서도 됩니다." : "원격 저장소에 로그인하지 못했습니다. 이 저장소에 권한이 있는 계정인지 확인하고 다시 시도해 주세요.", output, ...again };
  if (code === "GIT_OFFLINE") return { title, about: `${message} 네트워크와 원격 저장소의 주소를 확인해 주세요.`, output, ...again };
  if (code === "GIT_TIMEOUT") return { title, about: message, output, ...again };
  // 커밋은 읽기만 하면 되므로, 막힌 파일을 빼면 나머지는 할 수 있다.
  if (code === "GIT_LOCKED" && action === "commit") return { title, about: "다른 프로그램이 쓰고 있어 읽을 수 없는 파일이 있습니다. 그 프로그램에서 닫거나, 고른 것에서 빼고 다시 커밋해 주세요.", output: "", ...(files ? { files } : {}), ...again };
  if (code === "GIT_LOCKED" || code === "GIT_IGNORED") return { title, about: message, output, ...(files ? { files } : {}), ...again };
  if (code === "GIT_LONG_PATH") return { title, about: `${message} ${away ? "그 PC의 " : ""}저장소 폴더에서 아래 명령으로 긴 경로를 켠 뒤 다시 시도해 주세요.`, output: "", fix: "git config core.longpaths true", ...(files ? { files } : {}), ...again };
  if (code === "GIT_DIRTY" && ENDS.has(action)) return { title, about: "새로 만든 파일이 덮이게 됩니다. 그 파일을 다른 곳으로 옮긴 뒤 다시 해 주세요.", output: files ? "" : output, ...(files ? { files } : {}) };
  if (code === "GIT_DIRTY" && action === "discard") return { title, about: "되돌릴 자리에 새로 만든 파일이 있어, 되돌리면 그 파일이 사라집니다. 먼저 그 파일을 지우거나 다른 곳으로 옮긴 뒤 다시 해 주세요.", output: "", ...(files ? { files } : {}) };
  // 고치던 파일이 덮이게 된다. 치워 두고 하던 일을 이어서 한 뒤, 끝난 알림에서 도로 꺼낼 수 있다.
  if (code === "GIT_DIRTY") return { title, about: `${!files ? "커밋하지 않은 변경이 있으면 할 수 없습니다." : action === "stash-apply" ? "꺼내면 지금 있는 파일이 덮입니다." : `${action === "switch" ? "옮기면" : action === "pull" || action === "cherry-pick" ? "가져오면" : action === "merge" ? "합치면" : action === "revert" ? "되돌리면" : "이대로 하면"} 커밋하지 않은 변경이 덮입니다.`} 커밋하거나 스태시에 넣은 뒤 다시 해 주세요.`, output: "", ...(files ? { files } : {}), ...(once ? { todo: { label: "스태시에 넣고 다시 하기", run: () => sync.ask({ kind: "stash", then: (held) => once(action === "stash-apply" ? undefined : { label: "스태시 꺼내기", run: () => sync.apply(held) }) }) } } : {}) };
  // 하던 일이 있어 시작하지 않았다. 충돌한 것이면 파일이나 git이 낸 글이 함께 온다.
  if (code === "GIT_CONFLICT" && !files && !output) return { title, about: "합치기처럼 하다가 멈춘 일이 있습니다. 먼저 마치거나 그만둔 뒤 다시 해 주세요.", output: "" };
  if (code === "GIT_CONFLICT") {
    const solves = sync.solves(), kept = action === "stash-apply";
    return {
      title: action === "continue" ? "아직 풀지 않은 파일이 있습니다" : kept ? "꺼낸 변경이 충돌했습니다" : "같은 곳을 다르게 고쳐 충돌했습니다",
      about: [action === "continue" ? "모두 풀어야 이어서 할 수 있습니다." : solves ? "충돌을 풀면 이어서 할 수 있습니다." : `충돌한 파일을 고친 뒤 ${kept ? "커밋해" : "터미널에서 마무리해"} 주세요.`, kept && "스태시는 그대로 남아 있습니다."].filter(Boolean).join(" "), output, ...(files ? { files } : {}),
      ...(solves ? { todo: { label: "충돌 풀기", run: () => sync.toConflict(true) } } : useGit.getState().view === "log" ? { todo: { label: "변경 보기", run: () => useGit.getState().show("changes", true) } } : {}),
    };
  }
  if (code === "GIT_NOTHING" && action === "cherry-pick") return { title, about: "이 커밋이 바꾼 것은 지금 브랜치에 이미 모두 들어 있습니다.", output: "" };
  if (code === "GIT_NOTHING" && action === "revert") return { title, about: "이 커밋이 바꾼 것이 지금 브랜치에 남아 있지 않습니다. 이미 되돌렸을 수 있습니다.", output: "" };
  if (code === "GIT_NOTHING" && stash) return { title, about: "스태시에 넣을 변경이 없습니다. 새 파일뿐이면 새 파일도 함께 넣어야 합니다.", output: "" };
  if (code === "GIT_CHANGED" && stash) return { title, about: "그 스태시가 이제 없습니다. 다른 곳에서 꺼냈거나 버렸습니다.", output: "" };
  if (code === "GIT_CHANGED" && ENDS.has(action)) return { title, about: "하던 일이 이미 끝났거나 다른 곳에서 바뀌었습니다. 지금 모습을 확인해 주세요.", output: "" };
  if (code === "GIT_CHANGED" && action === "unresolve") return { title, about: "푼 뒤에 이 파일을 고쳤거나 커밋했습니다. 그 내용이 사라지지 않게 그대로 두었습니다.", output: "" };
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

/** 원격과 주고받는 양. git은 단계마다 0%부터 다시 세므로 오래 걸리는 단계만 보인다. */
const progressOf = (output: string) => [...output.matchAll(/(?:Receiving|Writing) objects:\s+(\d+%)/g)].at(-1)?.[1] ?? null;

/** 창 아래에 뜨는 카드. 금방 끝나는 일에는 나타나지 않는다. */
export function GitRunCard({ repo }: { repo: string }) {
  const follow = useFollow(repo), client = useQueryClient(), sync = useSync(repo), away = usePcOf(repo) !== null, id = follow && going(follow) ? follow.id : null;
  const [late, setLate] = useState<string | null>(null), [stopping, setStopping] = useState<string | null>(null), [spread, setSpread] = useState<{ at: string; open: boolean } | null>(null);
  useEffect(() => { if (!id) return; const timer = setTimeout(() => setLate(id), 400); return () => clearTimeout(timer); }, [id]);
  const { box, value, leaving } = usePresence(follow && (id === null || late === id) ? follow : null, (el) => enter(el, { y: 14 }), (el) => exit(el, { y: 10 }));
  if (!value) return null;
  const busy = going(value), failure = busy ? null : failureOf(value, away, sync, () => resume(client, repo, value)), output = failure?.output ?? value.run?.output.trim() ?? "", { files, todo } = failure ?? {}, { run } = value, undo = failure && run ? undoOf(client, repo, run) : undefined, part = busy ? progressOf(output) : null;
  // 도는 동안에는 접어 두고, 실패한 까닭이 출력에만 있으면 펼친다. 사람이 펴거나 접었으면 그대로 둔다.
  const at = `${value.id}:${busy}`, open = spread?.at === at ? spread.open : failure?.spread ?? false;
  return <div ref={box} className="git-run material-menu" role="group" aria-label="Git 작업" data-tone={failure ? "error" : undefined} inert={leaving}>
    <header>{failure ? <CircleAlert aria-hidden="true" /> : <LoaderCircle className="git-spin" aria-hidden="true" />}
      <strong role={failure ? "alert" : "status"}>{failure?.title ?? wordsOf(value.action)[1]}</strong>{part && <b aria-hidden="true">{part}</b>}
      {failure ? <Button type="button" variant="ghost" size="icon-xs" aria-label="알림 닫기" title="닫기" onClick={() => dismiss(repo, value.id)}><X aria-hidden="true" /></Button>
        : STOPS.has(value.action) && <Button type="button" size="xs" variant="secondary" disabled={stopping === value.id} onClick={() => { setStopping(value.id); stop(repo, value.id); }}>{stopping === value.id ? "멈추는 중" : "멈추기"}</Button>}
    </header>
    {(failure || value.cut) && <p>{failure?.about ?? "연결이 끊겨 다시 묻고 있습니다."}</p>}
    {failure && run?.note && <p>{run.note}</p>}
    {files && <ul>{files.slice(0, 5).map((file) => <li key={file}>{file}</li>)}{files.length > 5 && <li>외 {files.length - 5}개</li>}</ul>}
    {failure?.fix && <code className="git-fix">{failure.fix}</code>}
    {output && <button type="button" className="git-run-more" aria-expanded={open} onClick={() => setSpread({ at, open: !open })}><ChevronRight aria-hidden="true" />{open ? "출력 접기" : "출력 보기"}</button>}
    {output && <Output text={output} open={open} />}
    {(failure?.fix || undo || todo) && <footer>
      {failure?.fix && <Button type="button" size="xs" variant="secondary" onClick={() => void copyText(failure.fix!)}>명령 복사</Button>}
      {undo && <Button type="button" size="xs" variant="secondary" onClick={undo.run}>{undo.label}</Button>}
      {todo && <Button type="button" size="xs" onClick={todo.run}>{todo.label}</Button>}
    </footer>}
  </div>;
}

/** 화면을 다시 열었는데 앞서 시킨 일이 아직 돌고 있으면 이어서 따라간다. */
export function useRunCare(repo: string | null, runs: readonly GitRun[] | undefined) {
  const client = useQueryClient(), running = runs?.find((run) => run.state === "running");
  useEffect(() => { if (repo && running && !useGitRuns.getState().repos[pathKey(repo)]) resume(client, repo, running); }, [client, repo, running?.id]);
}

/** 그 일이 남긴 것: 커밋의 해시나 주고받은 수 */
const madeOf = ({ action, commit, count }: GitRun) => (commit && action !== "pull" ? `${action === "branch-delete" ? "마지막 커밋 " : action === "switch" ? "두고 온 커밋 " : ""}${shortId(commit)}` : count ? `커밋 ${count.toLocaleString()}개` : null);
/** 이 저장소에서 한 일. 되돌린 것과 지운 브랜치는 여기서도 되살린다. */
export function GitRunList({ repo, runs, onRestore }: { repo: string; runs: readonly GitRun[]; onRestore?: () => void }) {
  const client = useQueryClient(), sync = useSync(repo), busy = useGoing(repo) !== null, [open, setOpen] = useState<string | null>(null);
  /** 없던 일로 할 수 있으면 그 단추. 이미 되살렸으면 말로 적는다. runs는 최근 것부터이므로 앞에 있는 것이 나중에 한 일이다. */
  const backOf = (run: GitRun, at: number): "되살림" | Todo | null => {
    const since = runs.slice(0, at).filter((one) => one.state === "done");
    if (run.action !== "restore" && run.discard) return runs.some((one) => one.action === "restore" && one.discard === run.discard) ? "되살림" : undoOf(client, repo, run)!;
    if (run.action === "branch-delete" && run.commit) return since.some((one) => one.action === "branch" && one.about === run.about) ? "되살림" : { label: "되살리기", run: () => sync.revive(run.about, run.commit!) };
    // 푼 것은 하던 일을 잇거나 커밋하기 전까지만 되돌릴 수 있다.
    if (run.action === "resolve" && run.state === "done" && since.every((one) => one.action === "fetch" || (["resolve", "unresolve"].includes(one.action) && one.about !== run.about))) return { label: "다시 풀기", run: () => sync.unresolve(run.about) };
    return null;
  };
  return <ul className="git-runs">{runs.map((run, at) => { const output = run.output.trim(), spread = open === run.id, back = backOf(run, at); return <li key={run.id} data-state={run.state}>
    <div className="git-runs-head">
      {run.state === "running" ? <LoaderCircle className="git-spin" aria-label="도는 중" /> : run.state === "done" ? <Check aria-label="끝남" /> : run.state === "failed" ? <CircleAlert aria-label="실패" /> : <CircleSlash2 aria-label="멈춤" />}
      <span className="git-runs-text"><strong>{wordsOf(run.action)[0]}{run.about && <span>{run.about}</span>}</strong>
        <small>{[relativeTime(new Date(run.startedAt).toISOString()), madeOf(run), run.error?.message ?? (run.unsent && `푸시 실패: ${run.unsent.message}`), run.note, back === "되살림" && back].filter(Boolean).join(" · ")}</small></span>
      {back !== null && back !== "되살림" && <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={() => { onRestore?.(); back.run(); }}>{back.label}</Button>}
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
    <Popover.Portal><Popover.Content {...sizable("git-runs")} className="git-menu material-menu" align="end" sideOffset={6} collisionPadding={12} aria-label="실행 기록">
      <p className="git-runs-about">{barePath(repo)}에서 한 일입니다. Relay를 켜 둔 동안만 남습니다.</p>
      <GitRunList repo={repo} runs={runs} onRestore={() => setOpen(false)} />
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}
