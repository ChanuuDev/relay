import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, GitBranch, RefreshCw } from "lucide-react";
import { useDesktop } from "../../lib/desktop-store";
import { useGit, useGitStatus, type GitRepo, type GitStatus } from "../../lib/git";
import { useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { GitChanges } from "./git-changes";
import { GitPlace, GitStart, GitTrouble, GitWait, RepoPicker } from "./git-repos";

const STATES: Record<NonNullable<GitRepo["state"]>, string> = { merge: "합치는 중", rebase: "리베이스 중", "cherry-pick": "커밋을 가져오는 중", revert: "커밋을 되돌리는 중" };

/** Git 저장소의 바뀐 파일을 골라 비교하는 창. 틀과 도구 줄만 두고, 목록과 비교는 git-changes.tsx가 그린다. */
export function GitWindow() {
  const repo = useGit((state) => state.repo), place = useGit((state) => state.place);
  const live = useDesktop((state) => state.windows.git.open && !state.windows.git.minimized), focused = useDesktop((state) => state.focused === "git");
  const mobile = useMobileApp() !== null;
  const path = place === null ? repo?.path ?? null : null, status = useGitStatus(path, live), { data, error, refetch, isFetching } = status;
  // 창을 다시 앞으로 가져오면 기다리지 않고 바로 읽는다.
  useEffect(() => { if (focused && live && path) void refetch(); }, [focused, live, path, refetch]);
  // 되풀이해 읽는 것까지 돌면 단추가 늘 깜빡인다. 사람이 눌렀을 때만 돈다.
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (!isFetching) setAsked(false); }, [isFetching]);

  return <Window id="git" bodyClassName="git-body" header={
    <WindowTitleBar id="git" icons={path && <Button type="button" variant="ghost" size="icon-sm" aria-label="새로 고침" title="새로 고침" onClick={() => { setAsked(true); void refetch(); }}><RefreshCw data-spinning={asked ? "" : undefined} aria-hidden="true" /></Button>}>
      <RepoPicker />
      {path && data && <Standing status={data} />}
    </WindowTitleBar>}>
    {place !== null ? <GitPlace key={place} path={place} />
      : !repo ? <GitStart />
      : data ? <GitChanges key={repo.path} repo={repo} status={data} stale={error} focused={focused} mobile={mobile} />
      : error ? <GitTrouble error={error} path={repo.path} onRetry={() => void refetch()} />
      : <GitWait>바뀐 파일을 찾고 있습니다</GitWait>}
  </Window>;
}

/** 지금 브랜치와 원격과의 차이, 하던 일, 일하는 봇. */
function Standing({ status: { repo, upstream, bots } }: { status: GitStatus }) {
  const { branch, head, state } = repo, ahead = upstream?.ahead ?? 0, behind = upstream?.behind ?? 0;
  const about = !branch ? "브랜치를 벗어나 커밋 하나를 보고 있습니다(detached HEAD)" : !upstream ? "아직 원격과 이어지지 않은 브랜치" : upstream.gone ? `원격 브랜치(${upstream.name})가 없습니다`
    : ahead || behind ? `원격 브랜치(${upstream.name})보다 ${[behind && `${behind}개 뒤`, ahead && `${ahead}개 앞`].filter(Boolean).join(", ")}` : `원격 브랜치(${upstream.name})와 같습니다`;
  return <>
    <span className="git-chip" data-kind="branch" data-tooltip={about}>
      <GitBranch aria-hidden="true" /><span>{branch ?? head?.slice(0, 7) ?? "커밋 없음"}</span>
      {behind > 0 && <b aria-label={`원격보다 ${behind}개 뒤`}><ArrowDown aria-hidden="true" />{behind}</b>}
      {ahead > 0 && <b aria-label={`원격보다 ${ahead}개 앞`}><ArrowUp aria-hidden="true" />{ahead}</b>}
    </span>
    {state && <span className="git-chip" data-kind="state">{STATES[state]}</span>}
    {bots.length > 0 && <span className="git-chip" data-kind="bots" role="status" data-tooltip={`지금 이 폴더에서 일하는 봇: ${bots.join(", ")}`}><i aria-hidden="true" /><span>{bots[0]}{bots.length > 1 ? ` 외 ${bots.length - 1}개` : ""} 작업 중</span></span>}
  </>;
}
