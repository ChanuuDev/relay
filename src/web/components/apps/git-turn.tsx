import { useMemo, useRef, useState } from "react";
import { History, X } from "lucide-react";
import { say } from "../../lib/feedback";
import { formatDate } from "../../lib/files";
import { GitError, useGit, useGitTurn, type GitFile, type GitStatus, type RepoRef } from "../../lib/git";
import { stepFile } from "../../lib/git-rows";
import { durationText } from "../../lib/native-bots";
import { GitRepoInfo, GitScreens, type GitPhone } from "../../mobile/screens/git";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { GitFilePane, type FilePaneHandle } from "./git-file";
import { FileList, pastItems, useCompareKeys, useFileRows, useItemMenu, useListFocus } from "./git-files";
import { LineCounts } from "./git-links";
import { GitNotice, GitTrouble, GitWait } from "./git-repos";

/* 봇의 차례 보기: 채팅의 답에서 들어와, 그 답을 하는 동안 바뀐 파일을 견준다. 왼쪽은 그 차례와 파일의 목록, 오른쪽은 고른 파일의 비교다. 휴대폰은 목록 → 비교로 들어간다. */

const NO_FILES: readonly GitFile[] = [], NAMES = ["고치기 전", "고친 뒤"] as const, TOP = { at: 0, focus: false } as const;

export function GitTurn({ repo, status, run, focused, phone }: { repo: RepoRef; status: GitStatus; /** 실행의 번호 */ run: string; focused: boolean; /** 데스크톱이면 null */ phone: GitPhone | null }) {
  const mobile = phone !== null, { data, error, refetch } = useGitTurn(repo.path, run), turned = useGit((state) => state.turned), { turnTo, endTurn, follow, show } = useGit.getState();
  const files = useMemo((): readonly GitFile[] => data?.files.map((file) => ({ ...file, stamp: "" })) ?? NO_FILES, [data]), { rows, list, toggle, foldersButton } = useFileRows(files, { groups: false });
  const pane = useRef<FilePaneHandle>(null), /** 고른 파일에서 처음 보일 변경. 뒤로 가서 다른 파일이 되면 처음부터 보인다. */ [from, setFrom] = useState<{ file: string | null; at: 0 | -1; focus: boolean }>({ file: null, ...TOP });

  // 고르지 않았으면 첫 파일을 보인다. 휴대폰은 목록이 첫 화면이다.
  const file = files.find((item) => item.file === turned) ?? (mobile ? null : files.find((item) => item.file === stepFile(rows, null, 1)) ?? null);
  const open = (next: string, start: { at: 0 | -1; focus: boolean } = TOP) => { setFrom({ file: next, ...start }); turnTo(next); };
  /** 다음·이전 변경. 파일의 끝이면 다음·이전 파일로 이어진다. */
  const step = (to: 1 | -1) => {
    if (pane.current?.step(to)) return;
    const next = stepFile(rows, file?.file ?? null, to);
    if (next !== null) open(next, { at: to === 1 ? 0 : -1, focus: !mobile });
    else if (file) say(to === 1 ? "마지막 변경입니다." : "첫 변경입니다.");
  };
  useCompareKeys(focused, step, () => pane.current?.find() ?? false);
  useListFocus(list, focused && !mobile && data !== undefined);
  const items = (item: GitFile) => pastItems(repo.path, item, !mobile && file ? () => requestAnimationFrame(() => pane.current?.find()) : null, () => follow(item.file)), menu = useItemMenu(items);

  const took = data && durationText(data.endedAt - data.startedAt), counts = data && (data.added > 0 || data.deleted > 0);
  const side = <section className="git-commit git-turn" aria-label="봇의 차례">
    <header className="git-commit-head">
      <div className="git-turn-name"><h3>{data ? `${data.bot}의 차례` : "봇의 차례"}</h3><Button type="button" variant="ghost" size="icon-xs" aria-label="봇의 차례 닫기" title="닫고 지금 변경 보기" onClick={endTurn}><X aria-hidden="true" /></Button></div>
      {data && <dl className="git-commit-facts">
        <div><dt>때</dt><dd>{formatDate(new Date(data.startedAt).toISOString())}{took && ` · ${took} 동안`}</dd></div>
        {counts && <div><dt>바뀐 줄</dt><dd><LineCounts added={data.added} deleted={data.deleted} /></dd></div>}
      </dl>}
    </header>
    {data ? <>
      <div className="git-side-head git-commit-files"><h4>바뀐 파일<b>{data.total.toLocaleString("ko-KR")}</b></h4>{foldersButton}</div>
      <div className="git-commit-list"><FileList ref={list} rows={rows} label="이 차례 동안 바뀐 파일" current={file?.file ?? null} mobile={mobile} onSelect={(next) => open(next)} onToggle={toggle} onMenu={menu.open} onEnter={() => pane.current?.focus()} /></div>
      {data.total > data.files.length && <p className="git-side-note">파일이 많아 앞의 {data.files.length.toLocaleString("ko-KR")}개만 보입니다.</p>}
      <p className="git-side-note">같은 때에 이 폴더에서 사람이나 다른 봇이 고친 것도 들어 있습니다.</p>
    </> : error instanceof GitError && error.code === "GIT_TURN_GONE" ? <GitNotice icon={<History />} title="이 차례의 기록이 남아 있지 않습니다">
        <p>바뀐 파일의 기록은 7일이 지나거나 대화를 지우면 없어집니다. 커밋한 것은 이력에서 볼 수 있습니다.</p>
        <div className="git-notice-actions"><Button type="button" size="sm" variant="secondary" onClick={() => { endTurn(); show("log", mobile); }}>이력 보기</Button></div>
      </GitNotice>
      : error ? <GitTrouble error={error} path={repo.path} onRetry={() => void refetch()} />
      : <GitWait>바뀐 파일을 찾고 있습니다</GitWait>}
  </section>;

  const compare = file && <GitFilePane ref={pane} repo={repo.path} file={file} versions={{ turn: run }} names={NAMES} start={from.file === file.file ? from : TOP} onStep={step} onMenu={menu.open} actions={phone && items(file)} />;
  return <>
    {phone ? <GitScreens list={<>{phone.tools}{side}</>} compare={compare} />
      : data ? <SplitView name="git-turn" label="봇의 차례" className="git-layout" defaultWidth={280} minWidth={190} maxWidth={560} minMain={320} side={side} main={compare} /> : <div className="git-layout git-turn-only">{side}</div>}
    {phone && !file && <GitRepoInfo repo={repo} status={status} phone={phone} />}
    {menu.node}
  </>;
}
