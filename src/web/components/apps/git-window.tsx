import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileDiff, History, RefreshCw, type LucideIcon } from "lucide-react";
import type { GitView } from "../../lib/app-intent";
import { useDesktop } from "../../lib/desktop-store";
import { GitError, reloadRepo, UNFINISHED, useGit, useGitRunList, useGitStatus, useRepoReading, type GitStatus, type RepoRef } from "../../lib/git";
import { closePanel } from "../../mobile/nav";
import { Heading, useMobileApp } from "../../mobile/slots";
import { Button } from "../ui/button";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { BranchMenu, GitBranches } from "./git-branches";
import { GitChanges } from "./git-changes";
import { GitDoingBar } from "./git-doing";
import { useSeen } from "./git-links";
import { GitLog } from "./git-log";
import { GitPlace, GitStart, GitTrouble, GitWait, RepoPanel, RepoPicker } from "./git-repos";
import { GitRunCard, GitRunHistory, GitRunList, useRunCare } from "./git-run";
import { GitAsks, SyncButtons } from "./git-sync";

/** Git 저장소의 바뀐 파일을 보고 커밋하며, 지난 커밋을 보고, 브랜치를 옮기고 원격과 주고받는 창. 틀과 도구 줄만 두고, 두 보기는 git-changes.tsx와 git-log.tsx가 그린다. */
export function GitWindow() {
  const repo = useGit((state) => state.repo), place = useGit((state) => state.place), asked = useGit((state) => state.asked), view = useGit((state) => state.view);
  const mobile = useMobileApp() !== null, focused = useDesktop((state) => state.focused === "git"), live = useSeen("git");
  const path = place === null ? repo?.path ?? null : null, { data, error, refetch, dataUpdatedAt } = useGitStatus(path, live), client = useQueryClient(), reading = useRepoReading(path);
  const { data: runs, error: runsError } = useGitRunList(path, live), old = runsError instanceof GitError && runsError.code === "NOT_FOUND";
  useRunCare(path, runs);
  // 창을 다시 앞으로 가져오거나 다른 앱에서 열면 기다리지 않고 바로 읽는다.
  useEffect(() => { if (focused && live && path) void refetch(); }, [focused, live, path, asked, refetch]);
  // 되풀이해 읽는 것까지 돌면 단추가 늘 깜빡인다. 사람이 눌렀을 때만 돈다.
  const [spinning, setSpinning] = useState(false);
  useEffect(() => { if (!reading) setSpinning(false); }, [reading]);

  const reload = () => { if (path) { setSpinning(true); void reloadRepo(client, path); } };
  const ready = place === null && repo && data, views = ready && <Views changes={data.total} mobile={mobile} />;
  const tools = <WindowTitleBar id="git" right={mobile ? null : views} icons={path && <>
    {!mobile && runs && runs.length > 0 && <GitRunHistory repo={path} runs={runs} />}
    <Button type="button" variant="ghost" size="icon-sm" aria-label="새로 고침" title="새로 고침" onClick={reload}><RefreshCw data-spinning={spinning ? "" : undefined} aria-hidden="true" /></Button>
  </>}>
    <RepoPicker />
    {path && repo && data && <Standing key={path} repo={repo} status={data} />}
  </WindowTitleBar>;

  const bar = path && data && <GitDoingBar key={`doing:${path}`} repo={path} status={data} readAt={dataUpdatedAt} />;
  // 휴대폰의 도구 줄은 목록과 한 장이다. 커밋이나 비교가 올라오면 함께 가려 글에 자리를 준다.
  const phone = mobile ? { tools: <>{tools}{views}{bar}</>, reload, runs: path && runs && runs.length > 0 ? <GitRunList repo={path} runs={runs} onRestore={closePanel} /> : null } : null;
  return <Window id="git" bodyClassName="git-body" header={mobile ? null : tools}>
    {mobile && <RepoPanel>{ready && view === "log" && <GitBranches repo={repo.path} status={data} live={live} onPick={closePanel} />}</RepoPanel>}
    {mobile && !ready && <><Heading title={repo?.name ?? "Git"} />{tools}</>}
    {!mobile && bar}
    {place !== null ? <GitPlace key={place} path={place} />
      : !repo ? <GitStart />
      : data ? view === "log" ? <GitLog key={repo.path} repo={repo} status={data} focused={focused} live={live} phone={phone} />
        : <GitChanges key={repo.path} repo={repo} status={data} readAt={dataUpdatedAt} stale={error} old={old} focused={focused} phone={phone} />
      : error ? <GitTrouble error={error} path={repo.path} onRetry={() => void refetch()} />
      : <GitWait>바뀐 파일을 찾고 있습니다</GitWait>}
    {path && <GitRunCard key={`run:${path}`} repo={path} />}
    {path && data && <GitAsks key={`ask:${path}`} repo={path} status={data} />}
  </Window>;
}

/** 커밋하지 않은 변경과 지난 커밋을 오가는 단추. 휴대폰은 보기의 목록부터 보인다. */
function Views({ changes, mobile }: { changes: number; mobile: boolean }) {
  const view = useGit((state) => state.view);
  const one = (id: GitView, name: string, Icon: LucideIcon, count = 0) => <button type="button" role="tab" aria-selected={view === id} onClick={() => { if (view !== id) useGit.getState().show(id, mobile); }}><Icon aria-hidden="true" />{name}{count > 0 && <b>{count.toLocaleString()}</b>}</button>;
  return <div className={mobile ? "m-segments m-views" : "files-segment git-views"} role="tablist" aria-label="Git 보기">{one("changes", "변경", FileDiff, changes)}{one("log", "이력", History)}</div>;
}

/** 지금 브랜치와 원격과의 차이, 일하는 봇. 하던 일은 막대(git-doing.tsx)가 보이고, 충돌을 풀 줄 모르는 옛 버전의 PC면 여기에 이름만 둔다. */
function Standing({ repo, status }: { repo: RepoRef; status: GitStatus }) {
  const { repo: { state }, bots, doing } = status, mobile = useMobileApp() !== null;
  return <>
    <BranchMenu repo={repo} status={status} />{!mobile && <SyncButtons repo={repo.path} status={status} />}
    {state && doing === undefined && <span className="git-chip" data-kind="state">{UNFINISHED[state]}</span>}
    {bots.length > 0 && <span className="git-chip" data-kind="bots" role="status" data-tooltip={`지금 이 폴더에서 일하는 봇: ${bots.join(", ")}`}><i aria-hidden="true" /><span>{bots[0]}{bots.length > 1 ? ` 외 ${bots.length - 1}개` : ""} 작업 중</span></span>}
  </>;
}
