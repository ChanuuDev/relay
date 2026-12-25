import { useEffect, useRef, useState } from "react";
import { CircleCheck, GitCommitHorizontal, SearchX } from "lucide-react";
import { relativeTime } from "@relay/core";
import { say } from "../../lib/feedback";
import { changeAt, insideRepo, nameOf, useGit, useGitLog, WORK, type GitFile, type GitStatus, type RepoRef } from "../../lib/git";
import { stepFile } from "../../lib/git-rows";
import { useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { filesState, pickFiles, pickLines, picksOf, useChosen, useWorkCare } from "../../lib/git-work";
import { usePcOf } from "../../lib/pcs";
import { stepBack } from "../../lib/step-back";
import { GitCommitSheet, GitRepoInfo, GitScreens, type GitPhone } from "../../mobile/screens/git";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { CommitBox, countOf, noCommit } from "./git-commit-box";
import { discardable, useDiscard } from "./git-discard";
import { GitFilePane, type FilePaneHandle, type LinePicking } from "./git-file";
import { changeItems, FileList, FindBox, groupItems, useCompareKeys, useFileRows, useItemMenu, useListFocus, type Boxes, type Head, type Work } from "./git-files";
import { GitMergePane } from "./git-merge";
import { GitNotice } from "./git-repos";
import type { MenuEntry } from "../desktop/menu";

/* 변경 보기: 왼쪽은 바뀐 파일과 커밋 칸, 오른쪽은 고른 파일의 비교. 충돌한 파일이면 비교 대신 푸는 화면(git-merge.tsx)이다. */

export function GitChanges({ repo, status, readAt, stale, old, focused, phone }: {
  repo: RepoRef; status: GitStatus; /** 목록을 읽은 때 */ readAt: number; /** 앞의 목록을 보이는 동안 난 오류 */ stale: Error | null; /** 저장소가 있는 PC의 Relay가 커밋을 모르는 옛 버전이다 */ old: boolean; focused: boolean;
  /** 데스크톱이면 null */
  phone: GitPhone | null;
}) {
  const mobile = phone !== null;
  const { files, total } = status, file = useGit((state) => state.file), wanted = useGit((state) => state.wanted), asked = useGit((state) => state.asked);
  const [filter, setFilter] = useState(""), { rows, list, toggle, foldersButton } = useFileRows(files, { filter }), pane = useRef<FilePaneHandle>(null);
  /** 고른 파일에서 처음 보일 변경. 다른 곳에서 파일을 바꿨으면(다음 충돌로 넘어감) 처음부터 보인다. */
  const [from, setFrom] = useState<{ file: string | null; at: 0 | -1; focus: boolean }>({ file: null, at: 0, focus: false });

  // 고른 파일이 목록에서 사라지면(커밋했거나 되돌림) 그 자리에 온 파일을 잇는다. 휴대폰은 목록이 첫 화면이므로 저절로 고르지 않는다.
  // 저절로 보인 파일(auto)은 읽는 동안 그대로 둔다. 봇이 앞자리에 새 파일을 만들어도 보던 비교가 바뀌지 않는다.
  const spot = useRef(0), auto = useRef<string | null>(null), names = rows.flatMap((row) => (row.kind === "file" ? [row.file.file] : [])), fileOf = (name: string | null | undefined) => files.find((item) => item.file === name);
  const shown = fileOf(file) ?? (mobile ? null : fileOf(!filter.trim() || names.includes(auto.current ?? "") ? auto.current : null) ?? fileOf(names[Math.min(spot.current, names.length - 1)]) ?? null), at = shown ? names.indexOf(shown.file) : -1;
  if (at >= 0) spot.current = at;
  auto.current = shown?.file ?? null;

  const select = (next: string, from: { at: 0 | -1; focus: boolean } = { at: 0, focus: false }) => { setFrom({ file: next, ...from }); useGit.getState().select(next); }, start = from.file === shown?.file ? from : TOP;
  /** 여기서 풀 수 있는 충돌인지 */
  const torn = (item: GitFile) => item.change === "conflict" && status.doing !== undefined;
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
  useEffect(() => { if (gone) { stepBack(() => useGit.getState().select(null)); say("보던 파일에 남은 변경이 없습니다."); } }, [gone]);

  /** 다음·이전 변경. 파일의 끝이면 다음·이전 파일로 이어진다. */
  const step = (to: 1 | -1) => {
    if (pane.current?.step(to)) return;
    const next = stepFile(rows, shown?.file ?? null, to);
    if (next === null) say(to === 1 ? "마지막 변경입니다." : "첫 변경입니다.");
    else select(next, { at: to === 1 ? 0 : -1, focus: !mobile });
  };
  useCompareKeys(focused, step, () => pane.current?.find() ?? false);
  // 비교가 없는 파일로 넘어가면 앞의 비교에 있던 초점이 갈 곳을 잃는다. 목록에 두어 이어서 고르게 한다(비교가 오면 스스로 가져간다).
  useEffect(() => { if (focused && !mobile && document.activeElement === document.body) list.current?.focus({ preventScroll: true }); }, [shown?.file, shown?.change]);
  useListFocus(list, focused && !mobile);

  // 커밋에 넣을 것 고르기와 되돌리기. 여기서 커밋할 수 없으면(하던 일이 있거나 옛 버전) 상자와 메뉴를 두지 않고 까닭을 적는다.
  useWorkCare(repo.path, status);
  const chosen = useChosen(repo.path), doing = useGoing(repo.path) !== null, barred = noCommit(status, old, usePcOf(repo.path)), picks = picksOf(chosen, files);
  const discard = useDiscard(repo.path, status, (lines) => { if (lines) pane.current?.focus(); else list.current?.focus({ preventScroll: true }); });
  const workOn = (own: readonly GitFile[]): Work | null => { const able = discardable(own); return barred ? null : { state: filesState(chosen, own), pick: (on) => pickFiles(repo.path, own, on), discard: doing || !able.length ? null : () => discard.ask({ files: able }) }; };
  const sync = useSync(repo.path), headMenu = useItemMenu((row: Head) => { const work = workOn(row.files); return work ? groupItems(work, row.kind === "group" && status.remotes !== undefined && !doing ? () => sync.ask({ kind: "stash" }) : null) : []; });
  const boxes: Boxes | null = barred ? null : { state: (own) => filesState(chosen, own), set: (own, on) => pickFiles(repo.path, own, on), onMenu: headMenu.open };
  const picked = shown && !barred ? filesState(chosen, [shown]) : null, picking: LinePicking | null = shown && picked ? {
    state: picked, part: chosen.lines[shown.file], onPick: (next, changes, seen) => pickLines(repo.path, shown, { head: status.repo.head, ...seen }, changes, next),
    onDiscard: doing ? null : (lines) => discard.ask({ files: [shown], lines }),
  } : null;

  const solveItems = (item: GitFile): MenuEntry[] => (!torn(item) ? [] : [
    { kind: "item", id: "resolve-mine", label: "내 것으로 풀기", disabled: doing, onSelect: () => sync.resolve(item.file, item.stamp, "mine") },
    { kind: "item", id: "resolve-theirs", label: "받은 것으로 풀기", disabled: doing, onSelect: () => sync.resolve(item.file, item.stamp, "theirs") }, { kind: "separator", id: "resolve" },
  ]);
  const find = () => requestAnimationFrame(() => pane.current?.find()), itemsOf = (item: GitFile, find: (() => void) | null) => [...solveItems(item), ...changeItems(repo.path, item, find, workOn([item]))], menu = useItemMenu((item: GitFile) => itemsOf(item, mobile ? null : find));
  const info = phone && !shown && <GitRepoInfo repo={repo} status={status} phone={phone} />;
  const unread = stale && <p className="git-side-note" role="status" data-tone="error">새로 읽지 못했습니다. {stale.message}</p>;
  if (!files.length) return <>{phone?.tools}{status.repo.state && status.doing !== undefined ? <GitNotice icon={<CircleCheck />} title="풀고 나니 지금 커밋과 같습니다"><p>남은 변경이 없습니다. 위의 단추로 마치면 됩니다.</p></GitNotice>
    : <GitNotice icon={<CircleCheck />} title="커밋하지 않은 변경이 없습니다"><p>파일이 바뀌면 여기에 바로 나타납니다.</p><LastCommit repo={repo.path} head={status.repo.head} fresh={mobile} /></GitNotice>}{unread}{info}{discard.node}</>;
  const side = <div className="git-side">
      <div className="git-side-head">
        <FindBox value={filter} label="파일 거르기" placeholder={`바뀐 파일 ${total.toLocaleString()}개`} onChange={setFilter} onDown={() => list.current?.focus()} />
        {foldersButton}
      </div>
      <FileList ref={list} rows={rows} label="바뀐 파일" current={shown?.file ?? null} mobile={mobile} boxes={boxes} onSelect={(next) => select(next)} onToggle={toggle} onMenu={menu.open} onEnter={() => pane.current?.focus()} />
      {total > files.length && <p className="git-side-note">파일이 많아 앞의 {files.length.toLocaleString()}개만 보입니다.</p>}
      {unread}
      {barred ? <p className="git-side-note">{barred}</p>
        : mobile ? <GitCommitSheet count={picks.length ? countOf(picks) : "고른 파일 없음"}>{(layout, close) => <CommitBox repo={repo.path} status={status} picks={picks} onSend={close} layout={layout} />}</GitCommitSheet>
        : <CommitBox repo={repo.path} status={status} picks={picks} layout={({ field, count, commit, push }) => <section className="git-write" aria-label="커밋">{field}<footer><span>{count}</span>{push()}{commit()}</footer></section>} />}
    </div>;
  const compare = shown && (torn(shown) ? <GitMergePane ref={pane} repo={repo.path} file={shown} start={start} mobile={mobile} items={itemsOf(shown, find)} onStep={step} /> : <GitFilePane ref={pane} repo={repo.path} file={shown} versions={{ before: status.repo.head, after: WORK }} names={["커밋된 파일", "지금 파일"]} start={start} picking={picking} onStep={step} onMenu={menu.open} actions={phone && itemsOf(shown, find)} />);
  return <>
    {phone ? <GitScreens list={<>{phone.tools}{side}</>} compare={compare} />
      : <SplitView name="git" label="바뀐 파일" className="git-layout" defaultWidth={280} minWidth={200} maxWidth={560} minMain={320} side={side}
        main={compare ?? <GitNotice icon={<SearchX />} title="찾는 파일이 없습니다"><p>거르는 말을 지우면 바뀐 파일이 모두 보입니다.</p></GitNotice>} />}
    {info}
    {menu.node}{headMenu.node}{discard.node}
  </>;
}

const TOP = { at: 0, focus: false } as const;

/** 변경이 없을 때는 마지막 커밋이 무엇이었는지 보인다. 봇이 방금 커밋했는지 알 수 있다. */
function LastCommit({ repo, head, fresh }: { repo: string; head: string | null; /** 휴대폰은 이력의 목록부터 보인다 */ fresh: boolean }) {
  const last = useGitLog(repo, { max: 1, file: null, tip: head }, head !== null).data?.commits[0];
  return last ? <div className="git-last"><GitCommitHorizontal aria-hidden="true" /><span>{last.subject}</span><small>{relativeTime(new Date(last.time * 1000).toISOString())}</small>
    <Button type="button" size="sm" variant="secondary" onClick={() => useGit.getState().show("log", fresh)}>이력 보기</Button></div> : null;
}
