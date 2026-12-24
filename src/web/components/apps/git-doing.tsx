import { useRef, type ReactNode } from "react";
import { ArrowDownToLine, CircleCheck, GitMerge, ListEnd, LoaderCircle, TriangleAlert, Undo2, type LucideIcon } from "lucide-react";
import type { GitAction, GitState } from "@relay/core";
import { say } from "../../lib/feedback";
import { tornOf, UNFINISHED, type GitStatus } from "../../lib/git";
import { useDraftCare } from "../../lib/git-merge";
import { useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { collapseHeight, expandHeight } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { Button } from "../ui/button";
import { Route } from "./git-sync";

/* 하다가 멈춘 일의 막대. 어느 보기에서나 위에 있어, 창을 닫았다가 다시 열어도 하던 자리에서 잇거나 그만둘 수 있다. */

const ICON: Record<GitState, LucideIcon> = { merge: GitMerge, rebase: ListEnd, "cherry-pick": ArrowDownToLine, revert: Undo2 };

/** 일이 도는 동안 읽은 목록에는 지나가는 모습이 담긴다(커밋을 여럿 다시 얹는 도중). 일이 끝난 뒤에 읽은 것만 보인다. */
function useSteady<T>(now: T, busy: boolean, readAt: number): T {
  const kept = useRef(now), last = useRef({ busy, ended: 0 });
  if (last.current.busy !== busy) last.current = { busy, ended: busy ? 0 : Date.now() };
  if (!busy && readAt >= last.current.ended) kept.current = now;
  return kept.current;
}

export function GitDoingBar({ repo, status, readAt }: { repo: string; status: GitStatus; /** 목록을 읽은 때 */ readAt: number }) {
  const { repo: { state }, doing } = status, going = useGoing(repo), sync = useSync(repo), left = tornOf(status).length;
  useDraftCare(repo, status);
  const { box, value, leaving } = usePresence(useSteady(doing !== undefined && (state !== null || left > 0) ? { state, doing, left } : null, going !== null, readAt), expandHeight, collapseHeight);
  if (!value) return null;
  const busy = going ? "다른 Git 작업이 끝나면 할 수 있습니다." : null;
  const one = (action: GitAction["do"], label: string, about: string, why: string | null, run: () => void, main = false) => <Button type="button" size="xs" variant={main ? "default" : "secondary"} data-main={main ? "" : undefined} aria-disabled={why !== null || undefined} title={why ?? about}
    onClick={() => { if (why === null) run(); else say(why); }}>{going === action && <LoaderCircle className="git-spin" aria-hidden="true" />}{label}</Button>;
  const at = value.state, { mine = "", theirs = "", step, steps } = value.doing ?? {}, Icon = at ? ICON[at] : TriangleAlert;
  // 다시 얹기는 내 커밋이 그 브랜치 뒤로, 나머지는 받은 것이 지금 브랜치로 온다.
  const [from, to] = at === "rebase" ? [mine, theirs] : at === "revert" ? [theirs, ""] : [theirs, mine];
  const remain: ReactNode = value.left ? <button type="button" className="git-doing-left" data-tooltip="풀지 않은 파일 보기" onClick={() => sync.toConflict(true)}>충돌 {value.left.toLocaleString()}개 남음</button>
    : <span className="git-doing-left" data-clear=""><CircleCheck aria-hidden="true" />모두 풀었습니다</span>;
  return <div ref={box} className="git-doing-box" inert={leaving}><section className="git-doing" aria-label="하던 일" data-calm={value.left ? undefined : ""}>
    <Icon className="git-doing-icon" aria-hidden="true" />
    {at ? <>
      <strong>{UNFINISHED[at]}{steps !== undefined && steps > 1 && <b>{step}/{steps}</b>}</strong>
      {from && <Route from={from} to={to} />}{remain}
      <div>
        {one("abort", "그만두기", "시작하기 전으로 돌아갑니다", busy, () => sync.ask({ kind: "abort", state: at }))}
        {at !== "merge" && one("skip", "건너뛰기", "이 커밋을 넣지 않고 다음으로 넘어갑니다", busy, () => sync.ask({ kind: "skip", state: at }))}
        {one("continue", at === "merge" ? "합치기 마치기" : "계속", at === "merge" ? "합친 내용으로 커밋을 만들고 끝냅니다" : "푼 내용으로 커밋을 만들고 이어 갑니다", busy ?? (value.left ? "충돌을 모두 풀어야 이어서 할 수 있습니다." : null), () => sync.proceed(at), true)}
      </div>
    </> : <><strong>충돌한 파일이 있습니다</strong><small>풀어야 그 파일을 커밋할 수 있습니다.</small>{remain}</>}
  </section></div>;
}
