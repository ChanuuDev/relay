import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { Archive, ArrowDownToLine, CircleUser, Copy, FileText, FolderGit2, FolderOpen, FolderTree, GitBranch, GitBranchPlus, GitCommitHorizontal, GitCompare, GitMerge, History, Inbox, ListChecks, ListEnd, MessageCircle, PackageOpen, PencilLine, RefreshCw, RotateCcw, Search, SquareArrowOutUpRight, SquareMinus, SquarePlus, Trash2, Undo2, WandSparkles, X, type LucideIcon } from "lucide-react";
import type { GitCommit } from "@relay/core";
import type { CommitLayout } from "../../components/apps/git-commit-box";
import { andThen } from "../../components/apps/git-files";
import type { MenuEntry } from "../../components/desktop/menu";
import { openApp } from "../../lib/app-intent";
import { copyText } from "../../lib/feedback";
import { barePath, formatDate } from "../../lib/files";
import { aboutBranch, UNFINISHED, type GitStatus, type RepoRef } from "../../lib/git";
import { shortId } from "../../lib/git-log";
import { useSync } from "../../lib/git-sync";
import { enter, exit } from "../../lib/motion";
import { usePcOf } from "../../lib/pcs";
import { closePanel } from "../nav";
import { InfoFacts, InfoHead, InfoRow, InfoSection } from "../panel";
import { Heading, MobileApp, PanelSlot, useMobileApp } from "../slots";
import { MenuRows } from "./notes";

/* 모바일 Git. 본문은 바뀐 파일이나 커밋의 목록이고, 고르면 커밋과 비교가 차례로 그 위로 들어온다. 왼쪽 패널의 저장소·브랜치 목록은 git-repos.tsx와 git-branches.tsx의 것이고,
   여기에는 화면의 자리와 오른쪽 패널의 정보(고른 파일이나 커밋, 고르지 않았으면 저장소)가 있다. */

/** 휴대폰의 목록 위에 얹을 도구 줄과, 오른쪽 패널에 둘 것 */
export type GitPhone = { tools: ReactNode; reload: () => void; /** 이 저장소에서 한 일. 없으면 null */ runs: ReactNode };

/** 목록과 그 위로 들어오는 화면. 목록은 붙여 둔 채 가리기만 해서 돌아오면 보던 자리가 그대로다. 데스크톱의 이력도 비교를 이렇게 덮어 연다. */
export function GitScreens({ list, compare }: { list: ReactNode; compare: ReactNode | null }) {
  const app = useMobileApp(), [phase, setPhase] = useState<"open" | "leaving" | "shut">(compare ? "open" : "shut"), under = useRef<HTMLDivElement>(null), over = useRef<HTMLDivElement>(null), last = useRef(compare), settled = useRef(false);
  if (compare) last.current = compare;
  // 들어오고 나가는 도중에 반대로 눌러도 마지막에 고른 쪽으로 간다.
  if (compare ? phase !== "open" : phase === "open") setPhase(compare ? "open" : "leaving");
  useLayoutEffect(() => {
    if (!settled.current) { settled.current = true; return; }
    if (phase === "open") { enter(over.current, { x: 28, y: 0 }); over.current?.focus({ preventScroll: true }); }
    if (phase !== "leaving") return;
    under.current?.focus({ preventScroll: true });
    let live = true;
    void exit(over.current, { x: 28 }).then(() => { if (live) setPhase("shut"); });
    return () => { live = false; };
  }, [phase]);
  return <div className="git-screens">
    <div ref={under} className="git-screen" tabIndex={-1} data-under={phase === "open" ? "" : undefined} inert={phase === "open"}>{list}</div>
    {/* 나가는 비교는 앱에서 떼어 그린다. 오른쪽 패널을 저장소 정보에 바로 내주기 위해서다. */}
    {phase !== "shut" && <div ref={over} className="git-screen" data-over="" tabIndex={-1} inert={phase === "leaving"}><MobileApp.Provider value={phase === "leaving" ? null : app}>{compare ?? last.current}</MobileApp.Provider></div>}
  </div>;
}

/** 고른 일을 먼저 하고 패널을 닫는다. 다른 자리로 가는 일이면 패널의 자리가 그 목적지로 바뀌므로, 뒤로 가면 패널을 열기 전의 화면이다(nav.ts). */
const closing = (entries: MenuEntry[]) => andThen(entries, closePanel);
export const ICONS: Record<string, LucideIcon> = {
  "resolve-mine": CircleUser, "resolve-theirs": Inbox, "solve-simple": WandSparkles, "take-rest": ListChecks, "start-over": RotateCcw, merge: GitMerge, rebase: ListEnd, "cherry-pick": ArrowDownToLine, revert: Undo2,
  switch: GitBranch, "branch-new": GitBranchPlus, "branch-here": GitBranchPlus, look: History, "copy-name": Copy, rename: PencilLine, "branch-delete": Trash2, "stash-apply": PackageOpen, "stash-keep": Archive, "stash-drop": Trash2,
  "commit-in": SquarePlus, "commit-out": SquareMinus, discard: Undo2, trace: History, "open-now": FileText, whole: GitCommitHorizontal, between: GitCompare, "chat-commit": MessageCircle, "copy-hash": Copy, "copy-subject": Copy, open: FileText, folder: FolderTree, reveal: SquareArrowOutUpRight, chat: MessageCircle, find: Search, "copy-path": Copy, "copy-inner": Copy,
};

/** 고른 파일의 정보와 보기 설정, 할 수 있는 일. 항목은 데스크톱의 메뉴와 같다. */
export function GitFileInfo({ icon, name, folder, facts, look, actions }: { icon: ReactNode; name: string; folder: string; facts: Array<[string, ReactNode]>; look: MenuEntry[]; actions: MenuEntry[] }) {
  return <>
    <Heading title={name} {...(folder ? { subtitle: folder } : {})} />
    <PanelSlot side="right" title="파일 정보">
      <InfoHead icon={icon} title={name}>{folder || "저장소 최상위"}</InfoHead>
      <InfoSection title="정보"><InfoFacts items={facts} /></InfoSection>
      {look.length > 0 && <InfoSection title="보기"><Look entries={look} /></InfoSection>}
      <InfoSection title="할 수 있는 일"><MenuRows entries={closing(actions)} icons={ICONS} /></InfoSection>
    </PanelSlot>
  </>;
}

/** 이름이 있는 묶음은 하나를 고르는 목록, 이름이 없는 것은 켜고 끄는 단추다. */
function Look({ entries }: { entries: MenuEntry[] }) {
  type Choice = Extract<MenuEntry, { onSelect: () => void }>;
  const groups: { label: string | null; items: Choice[] }[] = [];
  for (const entry of entries) {
    if (entry.kind === "separator" || entry.kind === "label") groups.push({ label: entry.kind === "label" ? entry.label : null, items: [] });
    else groups.at(-1)?.items.push(entry);
  }
  return <>{groups.filter((group) => group.items.length).map(({ label, items }) => label
    ? <label key={label} className="m-field-row"><span>{label}</span><select value={items.find((item) => item.checked)?.id} onChange={(event) => items.find((item) => item.id === event.target.value)?.onSelect()}>{items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
    : <div key="switches" className="m-segments" role="group" aria-label="보기">{items.map((item) => <button key={item.id} type="button" aria-pressed={item.checked} onClick={item.onSelect}>{item.label}</button>)}</div>)}</>;
}

/** 보고 있는 커밋의 정보와 할 수 있는 일. */
export function GitCommitInfo({ commit, stash, items }: { commit: GitCommit; stash: boolean; items: MenuEntry[] }) {
  return <>
    <Heading title={`커밋 ${shortId(commit.id)}`} subtitle={commit.subject} />
    <PanelSlot side="right" title="커밋 정보">
      <InfoHead icon={<GitCommitHorizontal />} title={commit.subject}>{shortId(commit.id)}</InfoHead>
      <InfoSection title="정보"><InfoFacts items={[["쓴 사람", commit.author], ["때", formatDate(new Date(commit.time * 1000).toISOString())], stash ? ["기준 커밋", shortId(commit.parents[0] ?? "")] : ["부모", commit.parents.map(shortId).join(", ") || "없음"]]} /></InfoSection>
      <InfoSection title="할 수 있는 일"><MenuRows entries={closing(items)} icons={ICONS} /></InfoSection>
    </PanelSlot>
  </>;
}

/** 목록 아래의 막대. 누르면 커밋 칸이 아래에서 올라온다. 커밋을 시작하면 한 장은 내려가고, 진행과 결과는 카드와 알림이 보인다. */
export function GitCommitSheet({ count, children }: { count: string; children: (layout: CommitLayout, close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <footer className="git-steps"><button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}><GitCommitHorizontal aria-hidden="true" />커밋<small>{count}</small></button></footer>
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-overlay" />
        <Dialog.Content className="m-sheet git-sheet" aria-describedby={undefined}>
          {children(({ field, count, commit, push }) => <>
            <div className="m-sheet-head"><div><Dialog.Title>커밋</Dialog.Title><p>{count}</p></div>
              <Dialog.Close asChild><button type="button" className="m-close" aria-label="커밋 닫기"><X aria-hidden="true" /></button></Dialog.Close></div>
            <div className="m-sheet-scroll">{field}</div>
            <div className="m-sheet-foot">{push("m-secondary")}{commit("m-primary")}</div>
          </>, () => setOpen(false))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}

/** 파일을 고르지 않았을 때: 저장소의 정보. */
export function GitRepoInfo({ repo, status, phone: { runs, reload } }: { repo: RepoRef; status: GitStatus; phone: GitPhone }) {
  const { repo: { branch, head, state }, total, stashes, bots, remotes } = status, pc = usePcOf(repo.path), sync = useSync(repo.path);
  return <>
    <Heading title={repo.name} subtitle={branch ?? head?.slice(0, 7) ?? "커밋 없음"} />
    <PanelSlot side="right" title="저장소 정보">
      <InfoHead icon={<FolderGit2 />} title={repo.name}>{barePath(repo.path)}</InfoHead>
      <InfoSection title="정보"><InfoFacts items={[["PC", pc?.name], ["브랜치", branch ?? "없음"], ["지금 커밋", head?.slice(0, 7) ?? "아직 없음"], ["원격", aboutBranch(status)], ["하던 일", state && UNFINISHED[state]], ["바뀐 파일", `${total.toLocaleString()}개`], ["스태시", stashes ? `${stashes}개` : null], ["일하는 봇", bots.join(", ")]]} /></InfoSection>
      <InfoSection title="할 수 있는 일"><ul className="m-rows">
        <li><InfoRow icon={RefreshCw} title="새로 고침" go={false} onClick={() => { closePanel(); reload(); }} /></li>
        {remotes !== undefined && total > 0 && !state && <li><InfoRow icon={Archive} title="모든 변경을 스태시에 넣기…" go={false} onClick={() => { sync.ask({ kind: "stash" }); closePanel(); }} /></li>}
        <li><InfoRow icon={FolderOpen} title="Relay 파일 탐색기에서 보기" onClick={() => openApp("files", { path: repo.path })} /></li>
        <li><InfoRow icon={Copy} title="경로 복사" go={false} onClick={() => void copyText(barePath(repo.path))} /></li>
      </ul></InfoSection>
      {runs && <InfoSection title="실행 기록">{runs}</InfoSection>}
    </PanelSlot>
  </>;
}
