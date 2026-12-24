import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleCheck, GitCommitHorizontal, SearchX } from "lucide-react";
import { relativeTime } from "@relay/core";
import { say } from "../../lib/feedback";
import { changeAt, insideRepo, nameOf, useGit, useGitLog, WORK, type GitFile, type GitStatus, type RepoRef } from "../../lib/git";
import { stepFile } from "../../lib/git-rows";
import { GitRepoInfo, GitScreens } from "../../mobile/screens/git";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { GitFilePane, type FilePaneHandle } from "./git-file";
import { changeItems, FileList, FindBox, useCompareKeys, useFileRows, useItemMenu, useListFocus } from "./git-files";
import { GitNotice } from "./git-repos";

/* 변경 보기: 왼쪽은 바뀐 파일, 오른쪽은 고른 파일의 비교. */

export function GitChanges({ repo, status, readAt, stale, focused, phone }: {
  repo: RepoRef; status: GitStatus; /** 목록을 읽은 때 */ readAt: number; /** 앞의 목록을 보이는 동안 난 오류 */ stale: Error | null; focused: boolean;
  /** 휴대폰이면 목록 위에 얹을 도구 줄과 새로 고침 */
  phone: { tools: ReactNode; reload: () => void } | null;
}) {
  const mobile = phone !== null;
  const { files, total } = status, file = useGit((state) => state.file), wanted = useGit((state) => state.wanted), asked = useGit((state) => state.asked);
  const [filter, setFilter] = useState(""), { rows, list, toggle, foldersButton } = useFileRows(files, { filter }), pane = useRef<FilePaneHandle>(null);
  const [start, setStart] = useState<{ at: 0 | -1; focus: boolean }>({ at: 0, focus: false });

  // 고른 파일이 목록에서 사라지면(커밋했거나 되돌림) 그 자리에 온 파일을 잇는다. 휴대폰은 목록이 첫 화면이므로 저절로 고르지 않는다.
  const spot = useRef(0), names = rows.flatMap((row) => (row.kind === "file" ? [row.file.file] : []));
  const at = file === null ? -1 : names.indexOf(file);
  if (at >= 0) spot.current = at;
  const shown = files.find((item) => item.file === file) ?? (mobile ? null : files.find((item) => item.file === names[Math.min(spot.current, names.length - 1)]) ?? null);

  const select = (next: string, from: { at: 0 | -1; focus: boolean } = { at: 0, focus: false }) => { setStart(from); useGit.getState().select(next); };
  // 다른 앱에서 파일을 짚어 열었다. 앞서 읽어 둔 목록에 없으면 새로 읽을 때까지 기다린다.
  useEffect(() => {
    if (wanted === null) return;
    const found = changeAt(status, wanted), inner = insideRepo(repo.path, wanted);
    if (!found && readAt < asked) return;
    useGit.setState({ wanted: null });
    if (found) select(found.file);
    else if (inner) say(`${nameOf(inner)}에는 커밋하지 않은 변경이 없습니다.`);
  }, [wanted, repo.path, status, readAt, asked]);

  // 휴대폰에서 보던 파일의 변경이 없어지면(커밋했거나 되돌림) 다른 파일로 바꿔치지 않고 목록으로 돌아간다.
  const gone = mobile && file !== null && wanted === null && !shown;
  useEffect(() => { if (gone) { useGit.getState().select(null); say("보던 파일에 남은 변경이 없습니다."); } }, [gone]);

  /** 다음·이전 변경. 파일의 끝이면 다음·이전 파일로 이어진다. */
  const step = (to: 1 | -1) => {
    if (pane.current?.step(to)) return;
    const next = stepFile(rows, shown?.file ?? null, to);
    if (next === null) say(to === 1 ? "마지막 변경입니다." : "첫 변경입니다.");
    else select(next, { at: to === 1 ? 0 : -1, focus: !mobile });
  };
  useCompareKeys(focused, step, () => pane.current?.find() ?? false);
  // 비교가 없는 파일로 넘어가면 앞의 비교에 있던 초점이 갈 곳을 잃는다. 목록에 두어 이어서 고르게 한다(비교가 오면 스스로 가져간다).
  useEffect(() => { if (focused && !mobile && document.activeElement === document.body) list.current?.focus({ preventScroll: true }); }, [shown?.file]);
  useListFocus(list, focused && !mobile);

  const find = () => requestAnimationFrame(() => pane.current?.find()), menu = useItemMenu((item: GitFile) => changeItems(repo.path, item, mobile ? null : find)), info = phone && !shown && <GitRepoInfo repo={repo} status={status} onReload={phone.reload} />;
  if (!files.length) return <>{phone?.tools}<GitNotice icon={<CircleCheck />} title="커밋하지 않은 변경이 없습니다"><p>파일이 바뀌면 여기에 바로 나타납니다.</p><LastCommit repo={repo.path} head={status.repo.head} fresh={mobile} /></GitNotice>{info}</>;
  const side = <div className="git-side">
      <div className="git-side-head">
        <FindBox value={filter} label="파일 거르기" placeholder={`바뀐 파일 ${total.toLocaleString()}개`} onChange={setFilter} onDown={() => list.current?.focus()} />
        {foldersButton}
      </div>
      <FileList ref={list} rows={rows} label="바뀐 파일" current={shown?.file ?? null} mobile={mobile} onSelect={(next) => select(next)} onToggle={toggle} onMenu={menu.open} onEnter={() => pane.current?.focus()} />
      {total > files.length && <p className="git-side-note">파일이 많아 앞의 {files.length.toLocaleString()}개만 보입니다.</p>}
      {stale && <p className="git-side-note" role="status" data-tone="error">새로 읽지 못했습니다. {stale.message}</p>}
    </div>;
  const compare = shown && <GitFilePane ref={pane} repo={repo.path} file={shown} versions={{ before: status.repo.head, after: WORK }} names={["커밋된 파일", "지금 파일"]} start={start} onStep={step} onMenu={menu.open} actions={phone && changeItems(repo.path, shown, find)} />;
  return <>
    {phone ? <GitScreens list={<>{phone.tools}{side}</>} compare={compare} />
      : <SplitView name="git" label="바뀐 파일" className="git-layout" defaultWidth={280} minWidth={200} maxWidth={560} minMain={320} side={side}
        main={compare ?? <GitNotice icon={<SearchX />} title="찾는 파일이 없습니다"><p>거르는 말을 지우면 바뀐 파일이 모두 보입니다.</p></GitNotice>} />}
    {info}
    {menu.node}
  </>;
}

/** 변경이 없을 때는 마지막 커밋이 무엇이었는지 보인다. 봇이 방금 커밋했는지 알 수 있다. */
function LastCommit({ repo, head, fresh }: { repo: string; head: string | null; /** 휴대폰은 이력의 목록부터 보인다 */ fresh: boolean }) {
  const last = useGitLog(repo, { max: 1, file: null, tip: head }, head !== null).data?.commits[0];
  return last ? <div className="git-last"><GitCommitHorizontal aria-hidden="true" /><span>{last.subject}</span><small>{relativeTime(new Date(last.time * 1000).toISOString())}</small>
    <Button type="button" size="sm" variant="secondary" onClick={() => useGit.getState().show("log", fresh)}>이력 보기</Button></div> : null;
}
