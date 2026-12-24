import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, ChevronDown, ChevronUp, GitMerge, LoaderCircle, WandSparkles } from "lucide-react";
import { hasMarks, type GitAction, type GitConflict, type GitSide } from "@relay/core";
import { useDiffBundle, type DiffBundle } from "../../lib/diff";
import { say } from "../../lib/feedback";
import { codeLanguage } from "../../lib/files";
import { folderOf, nameOf, useGit, useGitConflict, type GitFile } from "../../lib/git";
import { draftOf, keepDraft, mergeTexts } from "../../lib/git-merge";
import { useGoing } from "../../lib/git-run";
import { useSync } from "../../lib/git-sync";
import { codeTokens } from "../../lib/highlight";
import type { MergeBoard, MergeDraft, MergeSweep, MergeTexts } from "../../lib/merge-model";
import { collapseHeight, expandHeight } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { useDarkScreen } from "../../lib/theme";
import { GitFileInfo } from "../../mobile/screens/git";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import type { MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { BundleWait, DiffView, travel, type DiffHandle, type DiffLook } from "./git-diff";
import { cellOf, ENCODINGS, FileHead, lookItems, LookMenu, MoreButton, Pair, Pictures, StepButtons, typeOf, useNarrow, type FilePaneHandle } from "./git-file";
import { useItemMenu } from "./git-files";
import { DiffFind } from "./git-find";
import { MergeCards } from "./git-merge-cards";
import { GitTrouble, GitWait } from "./git-repos";

/* 충돌한 파일 하나를 푼다. 넓으면 내 변경 | 결과 | 받은 변경의 세 칸, 좁거나 휴대폰이면 충돌마다 카드 하나(git-merge-cards.tsx)다. 두 화면은 같은 모델과 같은 초안을 써서 오가도 이어진다.
   글이 아니거나 한쪽이 지운 파일은 어느 쪽을 쓸지만 고른다. */

export type MergeStart = { /** 처음 보일 충돌(-1이면 마지막) */ at: 0 | -1; focus: boolean };
type Given = { repo: string; file: GitFile; start: MergeStart; mobile: boolean; /** 이 파일로 할 수 있는 일. 데스크톱은 「더 보기」에, 휴대폰은 오른쪽 패널에 둔다. */ items: MenuEntry[]; /** 다음·이전 충돌. 끝이면 옆 파일로 이어진다. */ onStep: (to: 1 | -1) => void };
/** 푸는 화면(세 칸이나 카드)에 시키는 일 */
export type SolveHandle = FilePaneHandle & { /** 화면에 있는 그대로 */ now(): MergeDraft; /** 고치던 칸을 아직 정하지 않았으면 그리로 가고 true */ held(): boolean };

const withName = (side: string, name: string) => (name ? `${side} · ${name}` : side);
const sideNames = ({ names }: GitConflict) => [withName("내 변경", names.mine), withName("받은 변경", names.theirs)] as const;
const sidesOf = ({ base, mine, theirs }: GitConflict): GitSide[] => [base, mine, theirs];
const BUSY = "다른 Git 작업이 끝나면 할 수 있습니다.";

export function GitMergePane({ ref, ...given }: Given & { ref?: Ref<FilePaneHandle> }) {
  const { repo, file, mobile, items } = given, box = useRef<HTMLElement>(null), narrow = useNarrow(box), inner = useRef<FilePaneHandle>(null);
  const conflict = useGitConflict(repo, file), { data, error } = conflict, { bundle, failed, retry } = useDiffBundle();
  const texts = useMemo(() => (data ? mergeTexts(data) : null), [data?.key]);
  // 너무 많이 달라 줄마다 견주지 못하면 던진다. 그때는 어느 쪽을 쓸지만 고른다.
  const board = useMemo(() => { if (!bundle || !texts) return null; try { return bundle.openMerge(texts); } catch { return null; } }, [bundle, texts]);
  const waiting = narrow === null || !data || (texts !== null && !bundle);
  // 읽는 중에 거듭 누르면 파일을 건너뛰지 않게, 다 읽을 때까지는 옮긴 것으로 친다.
  useImperativeHandle(ref, () => ({ step: (to) => (waiting && !error) || (inner.current?.step(to) ?? false), focus: () => inner.current?.focus(), find: () => inner.current?.find() ?? false }), [waiting, error]);
  return <section ref={box} className="git-file" aria-label={`${nameOf(file.file)} 충돌 풀기`}>
    {waiting ? <>
        <FileHead file={file} />
        <div className="git-file-body">{!data ? error ? <GitTrouble error={error} path={repo} onRetry={() => void conflict.refetch()} /> : <GitWait>충돌한 내용을 읽고 있습니다</GitWait> : <BundleWait failed={failed} retry={retry} />}</div>
        {mobile && <Info file={file} data={data} actions={items} />}
      </>
      : board && texts ? <Solve key={`${file.file}:${data.key}`} ref={inner} {...given} data={data} texts={texts} bundle={bundle!} board={board} cards={mobile || narrow} />
      : <Choose key={`${file.file}:${data.key}`} ref={inner} {...given} data={data} far={texts !== null} />}
  </section>;
}

/** 휴대폰의 제목과 오른쪽 패널 */
function Info({ file, data, look = [], actions }: { file: GitFile; data: GitConflict | undefined; look?: MenuEntry[]; actions: MenuEntry[] }) {
  const type = typeOf(file), encoding = data && encodingOf(data);
  return <GitFileInfo icon={<type.icon />} name={nameOf(file.file)} folder={folderOf(file.file)} look={look} actions={actions}
    facts={[["상태", "충돌"], ["내 변경", data?.names.mine], ["받은 변경", data?.names.theirs], ["인코딩", encoding && ENCODINGS[encoding]]]} />;
}
const encodingOf = (data: GitConflict) => [data.mine, data.theirs, data.base].find((side) => side.kind === "text")?.encoding;

type NoteOf = { text: string; label?: string; run?: () => void };
/** 머리줄 아래의 알림. 한 번에 하나만 둔다. */
function Note({ note }: { note: NoteOf | null }) {
  const { box, value } = usePresence(note, expandHeight, collapseHeight);
  return value && <div ref={box} className="git-merge-note-box"><div className="git-merge-note" role="status"><p>{value.text}</p>{value.label && <Button type="button" size="xs" variant="secondary" onClick={value.run}>{value.label}</Button>}</div></div>;
}

// ── 줄마다 합칠 수 있는 파일 ──

function Solve({ repo, file, data, texts, bundle, board, cards, start, mobile, items, onStep, ref }: Given & { data: GitConflict; texts: MergeTexts; bundle: DiffBundle; board: MergeBoard; cards: boolean; ref: Ref<FilePaneHandle> }) {
  const sync = useSync(repo), going = useGoing(repo), saved = useGit((state) => state.look), phoneWrap = useGit((state) => state.phoneWrap), name = nameOf(file.file), titles = sideNames(data);
  // 표시를 모두 지운 작업 파일은 다른 편집기에서 다 고친 것이다. 표시가 남았으면 이어받을 수 없다.
  const elsewhere = data.edited?.kind === "text" && !hasMarks(data.edited.text, sidesOf(data)) ? data.edited.text : null;
  const [opened] = useState(() => {
    const kept = draftOf(repo, file.file, data.key);
    return kept && board.fits(kept.draft) ? { draft: kept.draft, stamp: kept.stamp, taken: false } : { draft: elsewhere === null ? board.start() : board.take(elsewhere), stamp: data.stamp, taken: elsewhere !== null };
  });
  /** 지금까지 푼 것과, 그때 본 작업 파일 */
  const [work, setWork] = useState<{ draft: MergeDraft; stamp: string }>(opened), latest = useRef(work), [taken, setTaken] = useState(opened.taken), [asking, setAsking] = useState(false);
  const view = useRef<SolveHandle>(null), finish = useRef<HTMLButtonElement>(null), left = useMemo(() => board.left(work.draft), [board, work.draft]), count = left.conflicts + left.changes, overlaps = useMemo(() => board.spots(opened.draft).length > 0, [board]);
  const put = (draft: MergeDraft, stamp = latest.current.stamp) => { latest.current = { draft, stamp }; setWork(latest.current); keepDraft(repo, file.file, { key: data.key, ...latest.current }); };
  const again = () => { put(board.start()); setTaken(false); }, load = () => { put(board.take(elsewhere!), data.stamp); setTaken(true); };
  const sweep = (what: MergeSweep) => put(board.sweep(view.current?.now() ?? latest.current.draft, what));

  const moved = data.edited !== null && data.stamp !== work.stamp;
  const note: NoteOf | null = moved && elsewhere !== null && elsewhere !== work.draft.result ? { text: "다른 곳에서 이 파일을 고쳤습니다.", label: "그 내용 불러오기", run: load }
    : data.edited !== null && elsewhere === null ? { text: "작업 파일에 다른 곳에서 고치던 내용이 있습니다. 여기서 풀면 그 내용을 덮습니다." }
    : cards && left.changes ? { text: `충돌이 아닌 변경 ${left.changes.toLocaleString()}곳을 아직 받지 않았습니다.`, label: "모두 받기", run: () => sweep("rest") }
    : taken ? { text: "편집기에서 고친 내용을 이어받았습니다.", label: "처음부터 다시 풀기", run: again }
    : !overlaps ? { text: "겹치는 곳이 없어 모두 합쳤습니다. 확인하고 풀기를 마치세요." } : null;

  const send = () => sync.resolve(file.file, data.stamp, "text", latest.current.draft.result);
  const done = () => {
    if (going) { say(BUSY); return; }
    if (view.current?.held()) { say("고치던 글을 먼저 정해 주세요."); return; }
    const draft = view.current?.now() ?? latest.current.draft, { conflicts, changes } = board.left(draft);
    if (draft !== latest.current.draft) put(draft);
    if (conflicts + changes) setAsking(true); else send();
  };
  useImperativeHandle(ref, () => ({ step: (to) => view.current?.step(to) ?? false, focus: () => view.current?.focus(), find: () => view.current?.find() ?? false }), []);

  // 세 칸은 늘 공백까지 견준다. 견주는 법을 바꾸면 카드와 초안이 어긋난다.
  const look: DiffLook = { ...saved, softWraps: mobile ? phoneWrap : saved.softWraps, highlightPolicy: saved.highlightPolicy === "BY_LINE" ? "BY_LINE" : "BY_WORD" };
  const lookFor = cards ? CARD_LOOK : PANE_LOOK, looks = lookItems(look, ({ softWraps, ...next }) => { const { setPhoneWrap, setLook } = useGit.getState(); if (softWraps === undefined) setLook(next); else if (mobile) setPhoneWrap(softWraps); else setLook({ softWraps }); }).filter(({ id }) => lookFor.has(id));
  const actions: MenuEntry[] = [
    { kind: "item", id: "solve-simple", label: "간단한 충돌 자동으로 풀기", disabled: !left.simple, onSelect: () => sweep("simple") },
    ...(left.changes ? [{ kind: "item" as const, id: "take-rest", label: "충돌이 아닌 변경 모두 받기", onSelect: () => sweep("rest") }] : []),
    { kind: "item", id: "start-over", label: "처음부터 다시 풀기", onSelect: again },
    { kind: "separator", id: "solving" }, ...(cards ? items.filter(({ id }) => id !== "find") : items),
  ];
  const menu = useItemMenu(() => actions), ending = <>{going === "resolve" ? <LoaderCircle className="git-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}풀기 완료</>;
  const amount = count ? `${[left.conflicts && `충돌 ${left.conflicts.toLocaleString()}곳`, left.changes && `변경 ${left.changes.toLocaleString()}곳`].filter(Boolean).join(", ")} 남음` : "모두 풀었습니다";
  return <>
    <FileHead file={file} encoding={encodingOf(data)} count={amount}>{!mobile && <div className="git-file-tools">
      {left.simple > 0 && <Button type="button" variant="ghost" size="xs" className="git-merge-simple" aria-label={`간단한 충돌 ${left.simple}곳 자동으로 풀기`} title="서로 다른 낱말을 고친 충돌을 한꺼번에 합칩니다" onClick={() => sweep("simple")}><WandSparkles aria-hidden="true" /><span>자동으로 풀기 {left.simple.toLocaleString()}</span></Button>}
      <StepButtons what="충돌" onStep={onStep} />
      <LookMenu items={looks} />
      <MoreButton onOpen={(...at) => menu.open(null, ...at)} />
      <Button ref={finish} type="button" size="xs" className="git-merge-done" aria-disabled={going !== null || undefined} title={going ? BUSY : "이 파일의 충돌을 다 풀었다고 표시합니다"} onClick={done}>{ending}</Button>
    </div>}</FileHead>
    <Note note={note} />
    <div className="git-file-body">
      {!cards ? <Panes ref={view} name={name} titles={titles} texts={texts} bundle={bundle} draft={work.draft} look={look} start={start} onDraft={put} />
        : overlaps ? <MergeCards ref={view} name={name} titles={titles} board={board} draft={work.draft} wrap={look.softWraps} start={start} onDraft={put} />
        // 고를 것이 없으면 무엇이 합쳐졌는지 보인다.
        : <Merged name={name} mine={titles[0]} before={texts.mine} after={work.draft.result} look={look} mobile={mobile} ref={ref} />}
    </div>
    {mobile && <>
      <footer className="git-steps"><button type="button" data-small="" aria-label="이전 충돌" onClick={() => onStep(-1)}><ChevronUp aria-hidden="true" /></button><button type="button" data-small="" aria-label="다음 충돌" onClick={() => onStep(1)}><ChevronDown aria-hidden="true" /></button>
        <button ref={finish} type="button" data-main="" aria-disabled={going !== null || undefined} onClick={done}>{ending}</button></footer>
      <Info file={file} data={data} look={looks} actions={actions} />
    </>}
    {menu.node}
    <ConfirmDialog open={asking} tone="plain" icon={<GitMerge />} title="아직 정하지 않은 곳이 있습니다. 그대로 풀까요?" confirmLabel="그대로 풀기" onConfirm={send} onClose={() => setAsking(false)} onCloseFocus={() => finish.current?.focus({ preventScroll: true })}
      description={<p>정하지 않은 {count.toLocaleString()}곳은 지금 결과에 있는 글 그대로 저장합니다.{left.conflicts > 0 && " 손대지 않은 충돌은 양쪽이 고치기 전의 글로 남습니다."}</p>} />
  </>;
}
/** 충돌 풀기에서 쓰는 보기 설정 */
const CARD_LOOK: ReadonlySet<string> = new Set(["s2", "wrap"]), PANE_LOOK: ReadonlySet<string> = new Set(["highlight", "highlight-line", "highlight-word", "s2", "collapse", "wrap", "space-marks"]);

function Merged({ name, mine, before, after, look, mobile, ref }: { name: string; mine: string; before: string; after: string; look: DiffLook; mobile: boolean; ref: Ref<FilePaneHandle> }) {
  const diff = useRef<DiffHandle>(null);
  useImperativeHandle(ref, () => ({ step: (to) => (to === 1 ? diff.current?.next() : diff.current?.previous()) ?? false, focus: () => diff.current?.focus(), find: () => { diff.current?.find(); return diff.current !== null; } }), []);
  return <DiffView ref={diff} name={name} names={[mine, "결과"]} before={before} after={after} look={{ ...look, mode: "unified" }} dark={useDarkScreen()} compact={mobile} />;
}

/** 내 변경 | 결과 | 받은 변경. 결과는 바로 고쳐 쓸 수 있다. 들여온 뷰어가 상태를 갖고, 바뀔 때마다 초안으로 넘긴다. */
function Panes({ name, titles, texts, bundle, draft, look, start, onDraft, ref }: { name: string; titles: readonly [mine: string, theirs: string]; texts: MergeTexts; bundle: DiffBundle; draft: MergeDraft; look: DiffLook; start: MergeStart; onDraft: (draft: MergeDraft) => void; ref: Ref<SolveHandle> }) {
  const host = useRef<HTMLDivElement>(null), viewer = useRef<ReturnType<DiffBundle["createMergeViewer"]> | null>(null), dark = useDarkScreen(), [finding, setFinding] = useState(0), tell = useRef(onDraft), told = useRef(draft);
  tell.current = onDraft;
  const options = { theme: dark ? "dark" as const : "light" as const, highlightPolicy: look.highlightPolicy, collapseUnchanged: look.collapseUnchanged, softWraps: look.softWraps, showWhitespaces: look.showWhitespaces, leftTitle: titles[0], rightTitle: titles[1] };
  /** 뷰어에서 달라진 것을 넘기고, 지금 모습을 돌려준다. */
  const now = () => {
    const found = viewer.current?.getState();
    if (found && (found.result !== told.current.result || JSON.stringify(found.states) !== JSON.stringify(told.current.states))) { told.current = found; tell.current(found); }
    return told.current;
  };
  useLayoutEffect(() => {
    const language = codeLanguage(name)?.language ?? null, tokenize = (text: string) => codeTokens(text, language);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const made = viewer.current = bundle.createMergeViewer(host.current!, {
      left: texts.mine, base: texts.base, right: texts.theirs, ...told.current, ...options, baseTitle: "결과", showToolbar: false, contextLines: 4,
      sideExtensions: (side) => [
        side === 1 ? bundle.typedColors(tokenize) : bundle.codeColors(tokenize), bundle.findMarks, bundle.paneLabel(side === 1 ? "결과" : titles[side === 0 ? 0 : 1]),
        ...(side === 1 ? [bundle.watchEdits(() => { clearTimeout(timer); timer = setTimeout(now, 250); })] : []),
      ],
    });
    // 남은 수가 달라지면 바로, 글만 고치는 동안에는 잠깐 모아서 넘긴다.
    const off = made.onDidUpdateStatus(() => void now());
    if (!made.revealChange(start.at, start.focus) && start.focus) made.getEditors()[1].focus();
    return () => { clearTimeout(timer); off(); now(); made.dispose(); viewer.current = null; setFinding(0); };
  }, [bundle, texts]);
  useLayoutEffect(() => { if (draft !== told.current) { told.current = draft; viewer.current?.setState(draft); } }, [draft]);
  useLayoutEffect(() => { viewer.current?.setOptions(options); }, Object.values(options));
  useImperativeHandle(ref, () => ({
    now, held: () => false, focus: () => viewer.current?.getEditors()[1].focus(), find: () => { if (viewer.current) setFinding((n) => n + 1); return true; },
    step: (to) => { const made = viewer.current; return !made || travel(made.getEditors(), () => (to === 1 ? made.goToNextChange() : made.goToPreviousChange())); },
  }), []);
  const panes = useCallback(() => viewer.current!.getEditors(), []), renewed = useCallback((again: () => void) => viewer.current!.onDidChange(again), []);
  return <div className="git-diff" data-merge="">
    <div ref={host} className="git-diff-host viewer-code" />
    {finding > 0 && viewer.current && <DiffFind bundle={bundle} panes={panes} onRenew={renewed} names={[titles[0], "결과", titles[1]]} ticket={finding} onClosed={() => setFinding(0)} />}
  </div>;
}

// ── 어느 쪽을 쓸지만 고르는 파일 ──

type Way = { how: Extract<GitAction, { do: "resolve" }>["how"]; label: string };
/** 왜 줄마다 합칠 수 없는지와, 고를 수 있는 것 */
function waysOf(data: GitConflict, far: boolean): { about: string; ways: Way[] } {
  const { base, mine, theirs, edited } = data, gone = (side: GitSide) => side.kind === "none";
  const own: Way[] = edited && !gone(edited) && !(edited.kind === "text" && hasMarks(edited.text, sidesOf(data))) ? [{ how: "work", label: "지금 파일 그대로 쓰기" }] : [];
  if (gone(mine) && gone(theirs)) return { about: "양쪽에서 지웠거나 다른 이름으로 옮긴 파일입니다.", ways: [{ how: "delete", label: "지우기" }, ...own] };
  if (gone(mine)) return { about: gone(base) ? "받은 쪽에만 있는 파일입니다. 남길까요?" : "나는 지웠는데 받은 쪽에서는 고친 파일입니다. 남길까요?", ways: [{ how: "theirs", label: "남기기" }, { how: "delete", label: "지우기" }, ...own] };
  if (gone(theirs)) return { about: gone(base) ? "내 쪽에만 있는 파일입니다. 남길까요?" : "나는 고쳤는데 받은 쪽에서는 지운 파일입니다. 남길까요?", ways: [{ how: "mine", label: "남기기" }, { how: "delete", label: "지우기" }, ...own] };
  return { about: far ? "너무 많이 달라 줄마다 견주지 못했습니다. 어느 쪽을 쓸까요?" : "양쪽에서 고쳤는데 글이 아니어서 합칠 수 없습니다. 어느 쪽을 쓸까요?", ways: [{ how: "mine", label: "내 것 쓰기" }, { how: "theirs", label: "받은 것 쓰기" }, ...own] };
}

function Choose({ repo, file, data, far, start, mobile, items, onStep, ref }: Given & { data: GitConflict; far: boolean; ref: Ref<FilePaneHandle> }) {
  const sync = useSync(repo), going = useGoing(repo) !== null, look = useGit((state) => state.look), phoneWrap = useGit((state) => state.phoneWrap), dark = useDarkScreen(), diff = useRef<DiffHandle>(null);
  const { base, mine, theirs } = data, names = sideNames(data), { about, ways } = waysOf(data, far), one = mine.kind === "none" ? theirs : theirs.kind === "none" ? mine : null;
  useImperativeHandle(ref, () => ({ step: (to) => (to === 1 ? diff.current?.next() : diff.current?.previous()) ?? false, focus: () => diff.current?.focus(), find: () => { diff.current?.find(); return diff.current !== null; } }), []);
  const press = (how: Way["how"]) => { if (going) say(BUSY); else sync.resolve(file.file, data.stamp, how); };
  const actions = one?.kind === "text" ? items : items.filter(({ id }) => id !== "find"), menu = useItemMenu(() => actions);
  const body: ReactNode = one?.kind === "text" && (base.kind === "text" || base.kind === "none")
    ? <DiffView ref={diff} name={file.file} names={["갈라지기 전", one === mine ? names[0] : names[1]]} before={base.kind === "text" ? base.text : ""} after={one.text} look={{ ...look, softWraps: mobile ? phoneWrap : look.softWraps, mode: "unified" }} dark={dark} compact={mobile} start={start} />
    : mine.kind === "image" || theirs.kind === "image" ? <Pictures repo={repo} file={file} sides={[mine, theirs]} names={names} />
    : <Pair apart title={far ? "줄이 너무 많이 다릅니다" : "내용을 비교할 수 없는 파일입니다"} about="" cells={[cellOf(mine), cellOf(theirs)]} names={names} />;
  return <>
    <FileHead file={file} encoding={encodingOf(data)}>{!mobile && <div className="git-file-tools"><StepButtons what="충돌" onStep={onStep} /><MoreButton onOpen={(...at) => menu.open(null, ...at)} /></div>}</FileHead>
    <div className="git-merge-choice"><p>{about}{data.edited !== null && " 작업 파일에 다른 곳에서 고친 내용이 있어, 고르면 그 내용을 덮습니다."}</p>
      {!mobile && <div>{ways.map(({ how, label }) => <Button key={how} type="button" size="sm" variant="secondary" aria-disabled={going || undefined} title={going ? BUSY : undefined} onClick={() => press(how)}>{label}</Button>)}</div>}</div>
    <div className="git-file-body">{body}</div>
    {mobile && <>
      <footer className="git-steps">{ways.map(({ how, label }) => <button key={how} type="button" aria-disabled={going || undefined} onClick={() => press(how)}>{label}</button>)}</footer>
      <Info file={file} data={data} actions={actions} />
    </>}
    {menu.node}
  </>;
}
