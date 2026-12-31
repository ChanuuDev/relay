import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Dialog, Popover } from "radix-ui";
import { Archive, ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Cloud, Ellipsis, GitBranch as BranchIcon, GitBranchPlus, Layers, Plus, Tag, X, type LucideIcon } from "lucide-react";
import { relativeTime, type GitBranches as Branches, type GitRef, type GitStash } from "@relay/core";
import { copyText } from "../../lib/feedback";
import { aboutBranch, splitRemote, UNFINISHED, useGit, useGitBranches, useGitStashes, type GitStatus, type RepoRef } from "../../lib/git";
import { aboutRef } from "../../lib/git-log";
import { useGoing } from "../../lib/git-run";
import { useSync, type Sync } from "../../lib/git-sync";
import { collapseHeight, expandHeight } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { ICONS } from "../../mobile/screens/git";
import { MenuRows } from "../../mobile/screens/notes";
import { useMobileApp } from "../../mobile/slots";
import type { MenuEntry } from "../desktop/menu";
import { andThen, FindBox, useItemMenu, type OpenMenu } from "./git-files";
import { GitWait, roam } from "./git-repos";
import { RemoteBar } from "./git-sync";
import { sizable } from "../desktop/panel-size";

/* 브랜치의 목록 둘. 이력의 왼쪽(휴대폰은 왼쪽 패널)에서는 고른 브랜치의 이력만 보고, 도구 줄의 브랜치 단추에서는 고른 브랜치로 옮긴다. 줄마다 할 수 있는 일은 같다. */

/** 묶음마다 보일 수. 더 많으면 찾아서 좁힌다. */
const SHOWN = 200;
type Item = {
  key: string; name: string; about: string; icon: LucideIcon; /** 찾을 때 견줄 글 */ words: string; on: boolean; ref?: GitRef; /** 누를 수 없는 까닭 */ off?: string | null;
  go: () => void; /** 할 수 있는 일. 저장소가 있는 PC의 Relay가 옛 버전이면 없다 */ can?: () => MenuEntry[];
};
type Group = { id: string; label: string; items: Item[]; /** 머리에 두는 더하기 단추 */ add?: { label: string; off: string | null; run: () => void } };

const roaming = roam(".git-ref, .git-refs-head");
const wordsOf = (find: string) => find.toLowerCase().split(/\s+/).filter(Boolean), when = (time?: number) => (time ? ` · ${relativeTime(new Date(time * 1000).toISOString())}` : "");

/** 브랜치나 태그 하나로 할 수 있는 일. off는 지금 옮길 수 없는 까닭이고, join은 지금 브랜치와 합칠 수 있는지다(null이면 두지 않는다). look은 그 이력을 보러 가는 것이다(이미 이력의 목록이면 없다). */
function refItems(ref: GitRef, short: string, sync: Sync, off: string | null, join: boolean | null, look: (() => void) | null): MenuEntry[] {
  const { kind, name, commit, current, elsewhere } = ref, given = { branch: name, remote: kind === "remote" };
  return [
    ...(kind === "tag" || current ? [] : [{ kind: "item" as const, id: "switch", label: "이 브랜치로 옮기기", disabled: off !== null, onSelect: () => (kind === "remote" ? sync.checkout(name, short) : sync.switchTo(name)) }]),
    { kind: "item", id: "branch-new", label: "여기서 새 브랜치…", onSelect: () => sync.ask({ kind: "new", start: commit, from: name }) },
    ...(kind === "tag" || current || join === null ? [] : [
      { kind: "item" as const, id: "merge", label: "지금 브랜치에 합치기…", disabled: !join, onSelect: () => sync.ask({ kind: "merge", ...given }) },
      { kind: "item" as const, id: "rebase", label: "내 커밋을 이 뒤에 다시 얹기…", disabled: !join, onSelect: () => sync.ask({ kind: "rebase", ...given }) }]),
    ...(look ? [{ kind: "item" as const, id: "look", label: "이력 보기", onSelect: look }] : []),
    { kind: "item", id: "copy-name", label: "이름 복사", onSelect: () => void copyText(name) },
    ...(kind === "branch" ? [{ kind: "separator" as const, id: "own" },
      { kind: "item" as const, id: "rename", label: "이름 바꾸기…", onSelect: () => sync.ask({ kind: "rename", branch: ref }) },
      { kind: "item" as const, id: "branch-delete", label: "지우기…", danger: true, disabled: !!current || !!elsewhere, onSelect: () => sync.ask({ kind: "delete", branch: ref, force: false }) }] : []),
  ];
}
/** 스태시 하나로 할 수 있는 일. 고른 스태시의 단추와 함께 쓴다. */
export const stashItems = (stash: GitStash, sync: Sync, off: boolean): MenuEntry[] => [
  { kind: "item", id: "stash-apply", label: "꺼내기", disabled: off, onSelect: () => sync.apply(stash.id) },
  { kind: "item", id: "stash-keep", label: "꺼내고 남겨 두기", disabled: off, onSelect: () => sync.apply(stash.id, true) },
  { kind: "separator", id: "drop" }, { kind: "item", id: "stash-drop", label: "버리기…", danger: true, disabled: off, onSelect: () => sync.ask({ kind: "drop", stash }) },
];

/** 지금 브랜치를 옮길 수 없는 까닭 */
const stuckOf = ({ repo: { state } }: GitStatus, doing: boolean) => (state ? `${UNFINISHED[state]}에는 브랜치를 옮길 수 없습니다.` : doing ? "다른 Git 작업이 끝나면 옮길 수 있습니다." : null);

/** 지금 브랜치에 다른 브랜치를 합칠 수 있는지. 하던 일이나 도는 일이 끝나야 하면 false이고, 합칠 줄 모르는 옛 버전의 PC이거나 브랜치를 벗어나 있으면 null이다. */
const joinable = ({ doing, repo: { state, branch, head } }: GitStatus, going: boolean) => (doing === undefined || !branch || !head ? null : state === null && !going);

/** 내 브랜치와 원격마다의 브랜치. 최근에 커밋한 것부터이고 지금 브랜치가 맨 앞이다. */
function branchGroups({ refs, remotes }: Branches, make: (ref: GitRef, short: string) => Partial<Item> & Pick<Item, "on" | "go">): Group[] {
  const of = (kind: GitRef["kind"]) => refs.filter((ref) => ref.kind === kind).sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const item = (ref: GitRef, short = ref.name): Item => ({ key: `${ref.kind}:${ref.name}`, name: short, about: `${aboutRef(ref)}${when(ref.time)}`, icon: ref.kind === "remote" ? Cloud : BranchIcon, words: ref.name.toLowerCase(), ref, ...make(ref, short) });
  const theirs = Map.groupBy(of("remote"), (ref) => splitRemote(ref.name, remotes)[0]);
  return [
    { id: "branch", label: "브랜치", items: of("branch").sort((a, b) => Number(b.current ?? false) - Number(a.current ?? false)).map((ref) => item(ref)) },
    ...[...theirs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([remote, own]) => ({ id: `remote:${remote}`, label: `원격 · ${remote}`, items: own.map((ref) => item(ref, ref.name.slice(remote.length + 1))) })),
  ];
}

/** 찾는 말로 거른 묶음 */
const found = (groups: Group[], words: string[]) => (words.length ? groups.map((group) => ({ ...group, items: group.items.filter((item) => words.every((word) => item.words.includes(word))) })).filter((group) => group.items.length) : groups.filter((group) => group.items.length || group.add));

/** 묶음을 접고 펴는 목록. 데스크톱은 우클릭과 「더 보기」로 메뉴를 열고(onMenu), 휴대폰은 할 수 있는 일을 그 줄 아래에 편다. */
function RefList({ groups, searching, shut = [], label, first, note, box, onMenu, onPick }: {
  groups: Group[]; searching: boolean; /** 처음에 접어 둘 묶음 */ shut?: readonly string[]; label: string; first?: ReactNode; note?: ReactNode; box?: RefObject<HTMLElement | null>; onMenu: OpenMenu<Item>; onPick?: () => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set(shut)), [spread, setSpread] = useState<string | null>(null);
  const toggle = (id: string) => setClosed((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  return <nav ref={box} className="git-refs-list" aria-label={label} onKeyDown={roaming}>
    {first}{note}
    {groups.map(({ id, label, items, add }) => {
      const open = searching || !closed.has(id);
      return <section key={id} aria-label={label}>
        <div className="git-refs-bar">
          <button type="button" className="git-refs-head" aria-expanded={open} onClick={() => toggle(id)}><ChevronRight aria-hidden="true" /><span>{label}</span>{items.length > 0 && <b>{items.length.toLocaleString()}</b>}</button>
          {add && <button type="button" className="git-ref-more" aria-label={add.label} data-tooltip={add.off ?? add.label} aria-disabled={add.off !== null || undefined} onClick={() => { if (add.off === null) { add.run(); onPick?.(); } }}><Plus aria-hidden="true" /></button>}
        </div>
        {open && items.slice(0, SHOWN).map((item) => <RefRow key={item.key} item={item} spread={spread === item.key} onSpread={() => setSpread(spread === item.key ? null : item.key)} onMenu={onMenu} onPick={onPick} />)}
        {open && items.length > SHOWN && <p className="git-refs-note">{(items.length - SHOWN).toLocaleString()}개가 더 있습니다. 찾기로 좁혀 보세요.</p>}
      </section>;
    })}
  </nav>;
}

function RefRow({ item, spread, onSpread, onMenu, onPick }: { item: Item; /** 휴대폰: 할 수 있는 일을 폈다 */ spread: boolean; onSpread: () => void; onMenu: OpenMenu<Item>; onPick: (() => void) | undefined }) {
  const mobile = useMobileApp() !== null, { ref, off, can } = item, { box, value } = usePresence(mobile && spread && can ? can() : null, (el) => expandHeight(el, el?.closest<HTMLElement>(".m-list-scroll, .m-sheet-scroll")), collapseHeight);
  const menu = (event: MouseEvent<HTMLElement>, anchor: HTMLElement, x = event.clientX, y = event.clientY) => { event.preventDefault(); if (mobile) onSpread(); else onMenu(item, anchor, x, y); };
  return <div className="git-ref-row" data-spread={spread ? "" : undefined} onContextMenu={can && ((event) => menu(event, event.currentTarget.querySelector<HTMLElement>(".git-ref")!))}>
    <button type="button" className="git-ref" aria-current={item.on || undefined} aria-disabled={!!off || undefined} data-current={ref?.current ? "" : undefined} data-tooltip={off ?? item.about} onClick={() => { if (!off) { item.go(); onPick?.(); } }}>
      {ref?.current && ref.kind === "branch" ? <Check aria-label="지금 브랜치" /> : <item.icon aria-hidden="true" />}<span>{item.name}</span>
      {ref?.elsewhere && <small>다른 폴더</small>}{ref?.gone && <small>원격 없음</small>}
      {!!ref?.behind && <b aria-label={`원격보다 ${ref.behind}개 뒤`}><ArrowDown aria-hidden="true" />{ref.behind}</b>}
      {!!ref?.ahead && <b aria-label={`원격보다 ${ref.ahead}개 앞`}><ArrowUp aria-hidden="true" />{ref.ahead}</b>}
    </button>
    {can && <button type="button" className="git-ref-more" aria-label={`할 수 있는 일: ${item.name}`} {...(mobile ? { "aria-expanded": spread } : { "aria-haspopup": "menu" as const, "data-tooltip": "할 수 있는 일" })} onClick={(event) => { const { left, bottom } = event.currentTarget.getBoundingClientRect(); menu(event, event.currentTarget, left, bottom + 2); }}><Ellipsis aria-hidden="true" /></button>}
    {value && <div ref={box} className="git-ref-can"><MenuRows entries={onPick ? andThen(value, onPick) : value} icons={ICONS} /></div>}
  </div>;
}

/** 이력을 거를 브랜치·태그와 스태시. onPick은 고른 뒤에 부른다. 휴대폰은 이때 패널을 닫는다. */
export function GitBranches({ repo, status, live, onPick }: { repo: string; status: GitStatus; live: boolean; onPick?: () => void }) {
  const { data, error } = useGitBranches(repo, live), stashes = useGitStashes(repo, live).data, tip = useGit((state) => state.tip), commit = useGit((state) => state.commit), sync = useSync(repo), doing = useGoing(repo) !== null;
  const [find, setFind] = useState(""), words = wordsOf(find), able = status.remotes !== undefined, stuck = stuckOf(status, doing), join = joinable(status, doing), dirty = status.total > 0, hold = doing || status.repo.state !== null;
  const groups = useMemo((): Group[] => {
    if (!data) return [];
    const { narrow, pick } = useGit.getState();
    const make = (ref: GitRef, short: string) => ({ on: tip?.kind === ref.kind && tip.name === ref.name, go: () => narrow({ kind: ref.kind, name: ref.name }), ...(able ? { can: () => refItems(ref, short, sync, ref.elsewhere ? ELSEWHERE : stuck, join, null) } : {}) });
    return [
      ...branchGroups(data, make),
      { id: "tag", label: "태그", items: data.refs.filter((ref) => ref.kind === "tag").sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).map((ref) => ({ key: `tag:${ref.name}`, name: ref.name, about: `${aboutRef(ref)}${when(ref.time)}`, icon: Tag, words: ref.name.toLowerCase(), ref, ...make(ref, ref.name) })) },
      { id: "stash", label: "스태시", items: (stashes ?? []).map((stash): Item => ({ key: `stash:${stash.id}`, name: stash.subject, about: `스태시 ${stash.index + 1}${when(stash.time)}`, icon: Archive, words: stash.subject.toLowerCase(), on: commit === stash.id, go: () => pick(stash.id), ...(able ? { can: () => stashItems(stash, sync, hold) } : {}) })),
        ...(able && dirty ? { add: { label: "모든 변경을 스태시에 넣기", off: hold ? stuck ?? "다른 Git 작업이 끝나면 넣을 수 있습니다." : null, run: () => sync.ask({ kind: "stash" }) } } : {}) },
    ];
  }, [data, stashes, tip, commit, sync, able, stuck, join, dirty, hold]);
  const shown = found(groups, words), menu = useItemMenu((item: Item) => (onPick ? andThen(item.can!(), onPick) : item.can!()));

  return <div className="git-refs">
    <div className="git-side-head"><FindBox value={find} label="브랜치 찾기" placeholder="브랜치·태그 찾기" onChange={setFind} /></div>
    <RefList groups={shown} searching={words.length > 0} shut={["tag"]} label="브랜치와 태그" onMenu={menu.open} onPick={onPick}
      first={!words.length && <button type="button" className="git-ref" aria-current={tip === null && !commit ? "true" : undefined} data-all="" onClick={() => { useGit.getState().narrow(null); onPick?.(); }}><Layers aria-hidden="true" /><span>모든 브랜치</span></button>}
      note={<Reading data={data} error={error} none={words.length > 0 && !shown.length} />} />
    {menu.node}
  </div>;
}
const ELSEWHERE = "다른 작업 폴더(worktree)에 열려 있어 여기서 옮길 수 없습니다.";
/** 목록 대신이나 그 위에 두는 말 */
function Reading({ data, error, none }: { data: Branches | undefined; error: Error | null; /** 찾는 것이 없다 */ none: boolean }) {
  if (!data) return error ? <p className="git-refs-note" role="alert">{error.message}</p> : <GitWait>브랜치를 읽고 있습니다</GitWait>;
  return none ? <p className="git-refs-note">찾는 브랜치가 없습니다.</p> : null;
}

/** 도구 줄의 브랜치 단추. 누르면 브랜치를 옮기고 만들며, 원격의 새 커밋을 확인한다. 저장소가 있는 PC의 Relay가 옛 버전이면 이름만 보인다. */
export function BranchMenu({ repo, status }: { repo: RepoRef; status: GitStatus }) {
  const mobile = useMobileApp() !== null, [open, setOpen] = useState(false), { branch, head } = status.repo, name = branch ?? head?.slice(0, 7) ?? "커밋 없음", about = aboutBranch(status), shut = () => setOpen(false);
  const menu = useItemMenu((item: Item) => andThen(item.can!(), shut));
  if (status.remotes === undefined) return <span className="git-chip" data-kind="branch" data-tooltip={about}><BranchIcon aria-hidden="true" /><span>{name}</span><Apart status={status} /></span>;
  // 좁은 휴대폰에서는 ↓·↑ 단추를 따로 두지 않는다. 차이를 이 단추에 함께 적고, 가져오고 보내는 일은 여는 한 장의 아래에서 한다.
  const chip = <button type="button" className="git-chip" data-kind="branch" aria-label={`브랜치: ${name}${mobile ? ` · ${about}` : ""}`} data-tooltip={open ? undefined : about} {...(mobile ? { "aria-haspopup": "dialog", onClick: () => setOpen(true) } : {})}><BranchIcon aria-hidden="true" /><span>{name}</span>{mobile && <Apart status={status} />}<ChevronDown className="git-chip-open" aria-hidden="true" /></button>;
  const choice = <BranchChoice repo={repo} status={status} onMenu={menu.open} onPick={shut} layout={mobile ? ({ find, list, make, remote }) => <>
    <div className="m-sheet-head"><div><Dialog.Title>브랜치</Dialog.Title><p>지금 {name}</p></div><Dialog.Close asChild><button type="button" className="m-close" aria-label="닫기"><X aria-hidden="true" /></button></Dialog.Close></div>
    <div className="m-sheet-scroll">{find}{list}{make}</div><div className="m-sheet-foot">{remote}</div>
  </> : ({ find, list, make, remote }) => <>{find}{list}{make}{remote}</>} />;
  if (mobile) return <>{chip}<Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Portal>
    <Dialog.Overlay className="confirm-overlay" /><Dialog.Content className="m-sheet git-sheet" aria-describedby={undefined}>{choice}</Dialog.Content>
  </Dialog.Portal></Dialog.Root></>;
  // 줄의 메뉴는 목록 밖에 뜬다. 메뉴를 쓰는 동안에는 목록을 닫지 않는다.
  const inMenu = (target: EventTarget | null) => target instanceof Element && target.closest(".desktop-menu, .menu-overlay") !== null;
  return <>
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{chip}</Popover.Trigger>
      <Popover.Portal><Popover.Content {...sizable("git-branches")} className="git-menu git-branch-menu material-menu" align="start" sideOffset={6} collisionPadding={12} aria-label="브랜치"
        onInteractOutside={(event) => { if (inMenu(event.detail.originalEvent.target)) event.preventDefault(); }} onEscapeKeyDown={(event) => { if (document.querySelector(".desktop-menu:not([data-leaving])")) event.preventDefault(); }}>{choice}</Popover.Content></Popover.Portal>
    </Popover.Root>
    {menu.node}
  </>;
}
/** 이름 옆에 적는 원격과의 차이. 아직 푸시하지 않은 브랜치는 수 없이 화살표만 둔다. */
function Apart({ status: { upstream, remotes, repo: { branch, head, state } } }: { status: GitStatus }) {
  return <>
    {upstream === null && branch && head && state !== "rebase" && !!remotes?.length && <b aria-label="아직 푸시하지 않은 브랜치"><ArrowUp aria-hidden="true" /></b>}
    {!!upstream?.behind && <b aria-label={`원격보다 ${upstream.behind}개 뒤`}><ArrowDown aria-hidden="true" />{upstream.behind}</b>}
    {!!upstream?.ahead && <b aria-label={`원격보다 ${upstream.ahead}개 앞`}><ArrowUp aria-hidden="true" />{upstream.ahead}</b>}
  </>;
}

/** 옮길 브랜치를 고르는 목록과 그 아래의 단추들. layout이 조각을 자리에 놓는다. */
function BranchChoice({ repo, status, onMenu, onPick, layout }: { repo: RepoRef; status: GitStatus; onMenu: OpenMenu<Item>; onPick: () => void; layout: (parts: { find: ReactNode; list: ReactNode; make: ReactNode; remote: ReactNode }) => ReactNode }) {
  const { data, error, refetch } = useGitBranches(repo.path, true), sync = useSync(repo.path), doing = useGoing(repo.path) !== null, [find, setFind] = useState(""), words = wordsOf(find), list = useRef<HTMLElement>(null), { branch, head } = status.repo;
  // 터미널에서 만든 브랜치도 보이게 열 때마다 새로 읽는다.
  useEffect(() => { void refetch({ cancelRefetch: false }); }, [refetch]);
  const stuck = stuckOf(status, doing), join = joinable(status, doing), look = (ref: GitRef) => () => { const { show, narrow } = useGit.getState(); show("log", true); narrow({ kind: ref.kind, name: ref.name }); };
  const groups = useMemo(() => (data ? branchGroups(data, (ref, short) => {
    const off = ref.current ? null : ref.elsewhere ? ELSEWHERE : stuck;
    return { on: ref.current ?? false, off, go: () => { if (ref.kind === "remote") sync.checkout(ref.name, short); else if (!ref.current) sync.switchTo(ref.name); }, can: () => refItems(ref, short, sync, off, join, look(ref)) };
  }) : []), [data, sync, stuck, join]);
  const shown = found(groups, words), none = words.length > 0 && !shown.length;
  return layout({
    find: <div className="git-side-head"><FindBox value={find} label="브랜치 찾기" placeholder="브랜치 찾기" onChange={setFind} onDown={() => list.current?.querySelector<HTMLElement>(".git-ref")?.focus()} /></div>,
    list: <RefList box={list} groups={shown} searching={words.length > 0} label="옮길 브랜치" note={<Reading data={data} error={error} none={none} />} onMenu={onMenu} onPick={onPick} />,
    make: head && <button type="button" className="git-menu-foot" onClick={() => { sync.ask({ kind: "new", start: head, from: branch ?? `커밋 ${head.slice(0, 7)}`, ...(none ? { name: find.trim().replace(/\s+/g, "-") } : {}) }); onPick(); }}><GitBranchPlus aria-hidden="true" />{none ? `새 브랜치 「${find.trim()}」…` : "새 브랜치…"}</button>,
    remote: <RemoteBar repo={repo.path} status={status} fetchedAt={data?.fetchedAt} onPick={onPick} />,
  });
}
