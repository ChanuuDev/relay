import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, GitBranch, RefreshCw } from "lucide-react";
import { useDesktop } from "../../lib/desktop-store";
import { aboutBranch, UNFINISHED, useGit, useGitStatus, type GitStatus } from "../../lib/git";
import { Heading, useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { GitChanges } from "./git-changes";
import { GitPlace, GitStart, GitTrouble, GitWait, RepoPanel, RepoPicker } from "./git-repos";

/** Git 저장소의 바뀐 파일을 골라 비교하는 창. 틀과 도구 줄만 두고, 목록과 비교는 git-changes.tsx가 그린다. */
export function GitWindow() {
  const repo = useGit((state) => state.repo), place = useGit((state) => state.place);
  const mobile = useMobileApp() !== null, focused = useDesktop((state) => state.focused === "git"), shown = useDesktop((state) => state.windows.git.open && !state.windows.git.minimized);
  // 휴대폰은 다른 앱을 보는 동안에도 다녀온 앱을 열어 둔다. 보이는 동안에만 읽는다.
  const live = mobile ? focused : shown;
  const path = place === null ? repo?.path ?? null : null, status = useGitStatus(path, live), { data, error, refetch, isFetching } = status;
  // 창을 다시 앞으로 가져오면 기다리지 않고 바로 읽는다.
  useEffect(() => { if (focused && live && path) void refetch(); }, [focused, live, path, refetch]);
  // 되풀이해 읽는 것까지 돌면 단추가 늘 깜빡인다. 사람이 눌렀을 때만 돈다.
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (!isFetching) setAsked(false); }, [isFetching]);

  const reload = () => { setAsked(true); void refetch(); };
  const tools = <WindowTitleBar id="git" icons={path && <Button type="button" variant="ghost" size="icon-sm" aria-label="새로 고침" title="새로 고침" onClick={reload}><RefreshCw data-spinning={asked ? "" : undefined} aria-hidden="true" /></Button>}>
    <RepoPicker />
    {path && data && <Standing status={data} />}
  </WindowTitleBar>;

  // 휴대폰의 도구 줄은 목록과 한 장이다. 비교가 올라오면 함께 가려 글에 자리를 준다.
  const ready = place === null && repo && data;
  return <Window id="git" bodyClassName="git-body" header={mobile ? null : tools}>
    {mobile && <RepoPanel />}
    {mobile && !ready && <><Heading title={repo?.name ?? "Git"} />{tools}</>}
    {place !== null ? <GitPlace key={place} path={place} />
      : !repo ? <GitStart />
      : data ? <GitChanges key={repo.path} repo={repo} status={data} stale={error} focused={focused} phone={mobile ? { tools, reload } : null} />
      : error ? <GitTrouble error={error} path={repo.path} onRetry={() => void refetch()} />
      : <GitWait>바뀐 파일을 찾고 있습니다</GitWait>}
  </Window>;
}

/** 지금 브랜치와 원격과의 차이, 하던 일, 일하는 봇. */
function Standing({ status }: { status: GitStatus }) {
  const { repo: { branch, head, state }, upstream, bots } = status, ahead = upstream?.ahead ?? 0, behind = upstream?.behind ?? 0;
  return <>
    <span className="git-chip" data-kind="branch" data-tooltip={aboutBranch(status)}>
      <GitBranch aria-hidden="true" /><span>{branch ?? head?.slice(0, 7) ?? "커밋 없음"}</span>
      {behind > 0 && <b aria-label={`원격보다 ${behind}개 뒤`}><ArrowDown aria-hidden="true" />{behind}</b>}
      {ahead > 0 && <b aria-label={`원격보다 ${ahead}개 앞`}><ArrowUp aria-hidden="true" />{ahead}</b>}
    </span>
    {state && <span className="git-chip" data-kind="state">{UNFINISHED[state]}</span>}
    {bots.length > 0 && <span className="git-chip" data-kind="bots" role="status" data-tooltip={`지금 이 폴더에서 일하는 봇: ${bots.join(", ")}`}><i aria-hidden="true" /><span>{bots[0]}{bots.length > 1 ? ` 외 ${bots.length - 1}개` : ""} 작업 중</span></span>}
  </>;
}
