import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { LoaderCircle } from "lucide-react";
import type { LineRange } from "@relay/core";
import type { HighlightPolicy, IgnorePolicy } from "../../../vendor/ide-diff/core";
import type { DiffViewerHost } from "../../../vendor/ide-diff/viewer";
import { useDiffBundle } from "../../lib/diff";
import { codeLanguage } from "../../lib/files";
import { ALL_PICKED, boxAt, changeAt, changeOf, changeState, nonePicked, rangesOf, splitChange, toggleAt, toggleChange, type Change, type Picks, type PickState, type Side } from "../../lib/git-picks";
import { codeTokens } from "../../lib/highlight";
import { enter, glideScroll, reduced, stopGlide } from "../../lib/motion";
import { DiffFind } from "./git-find";

/* 두 글의 비교. 좌우·통합 보기와 줄 고르기 상자를 보인다. 뷰어 묶음(/diff.js)은 처음 그릴 때 받는다. */

export type DiffLook = { mode: "side-by-side" | "unified"; ignorePolicy: IgnorePolicy; highlightPolicy: HighlightPolicy; collapseUnchanged: boolean; softWraps: boolean; showWhitespaces: boolean };
/** 옮길 변경이 없으면 false. 그때 화면이 다음·이전 파일로 넘어간다. */
export type DiffHandle = { next(): boolean; previous(): boolean; focus(): void; /** 찾기 막대를 연다. 열려 있으면 찾을 말로 초점을 옮긴다. */ find(): void; /** 캐럿이 든 변경을 커밋에서 빼거나 넣는다. 고를 것이 없으면 false */ toggle(): boolean };
/** 뷰어를 다음 자리로 옮기며, 떠난 자리에서 미끄러져 오게 보인다. go가 옮기고, 옮길 곳이 없으면 false를 돌려준다. */
export function travel(views: readonly { scrollDOM: HTMLElement }[], go: () => boolean): boolean {
  const panes = views.map((view) => view.scrollDOM);
  panes.forEach(stopGlide);
  const from = panes.map((pane) => pane.scrollTop);
  if (!go()) return false;
  // 뷰어는 다음 프레임에 스크롤을 옮긴다. 같은 프레임에서 떠난 자리로 되돌려 놓고 미끄러뜨린다. 다른 칸은 뷰어가 따라오게 한다.
  if (!reduced()) requestAnimationFrame(() => {
    const lead = Math.max(0, panes.findIndex((pane) => pane.contains(document.activeElement)));
    panes.forEach((pane, i) => { if (i !== lead) pane.scrollTop = from[i]!; });
    glideScroll(panes[lead]!, from[lead]!);
  });
  return true;
}
/** 뷰어 묶음을 기다리는 동안이나 받지 못했을 때 */
export const BundleWait = ({ failed, retry }: Pick<ReturnType<typeof useDiffBundle>, "failed" | "retry">) => <div className="git-diff-wait" role="status">{failed
  ? <>비교 화면을 불러오지 못했습니다.<button type="button" onClick={retry}>다시 시도</button></>
  : <><LoaderCircle className="spin" aria-hidden="true" />비교 화면을 준비하고 있습니다</>}</div>;

/** 상자의 우클릭(길게 누르기). ranges는 그 변경 전체이고, split이면 줄마다 상자가 있다. */
export type PickMenu = { x: number; y: number; ranges: LineRange[]; split: boolean; onSplit: () => void };

export function DiffView({ name, names, before, after, look, dark, compact = false, titles, start, picks, onPicks, onPickMenu, onSpot, onChanges, ref }: {
  /** 언어를 고를 파일 이름. 이름이 바뀌면 다른 파일로 보고 처음부터 그린다. */
  name: string;
  /** 두 쪽의 이름. 화면을 읽어 주는 프로그램과 찾기 막대가 쓴다. */
  names: readonly [before: string, after: string];
  /** 줄바꿈을 LF로 맞춘 글 */
  before: string; after: string;
  look: DiffLook; dark: boolean;
  /** 좁은 화면(휴대폰). 줄 번호를 하나만 두고 상자를 손가락에 맞게 키운다. */
  compact?: boolean;
  /** 두 칸의 제목 줄에 적을 글. 없으면 제목 줄을 두지 않는다. */
  titles?: readonly [before: string, after: string];
  /** 처음 그릴 때 보일 변경(-1이면 마지막). focus면 초점도 비교로 옮긴다. */
  start?: { at: 0 | -1; focus: boolean };
  /** 커밋에 넣기로 한 줄. 파일을 통째로 넣거나 뺐으면 "on"·"off"다. 없으면 상자를 두지 않는다. 공백을 무시하는 보기에서는 줄이 빠지므로 스스로 감춘다. */
  picks?: Picks | "on" | "off"; onPicks?: (next: Picks, changes: readonly Change[]) => void;
  onPickMenu?: (menu: PickMenu) => void;
  /** 캐럿이 든 변경이 커밋에 들어 있는지. 변경이 아닌 줄에 있거나 고를 수 없으면 null이다. */
  onSpot?: (state: PickState | null) => void;
  onChanges?: (count: number) => void;
  ref?: Ref<DiffHandle>;
}) {
  const host = useRef<HTMLDivElement>(null), viewer = useRef<DiffViewerHost | null>(null);
  const { bundle, failed, retry } = useDiffBundle(), [finding, setFinding] = useState(0);

  const picking = Boolean(picks && onPicks) && look.ignorePolicy === "DEFAULT";
  const changes = useMemo<readonly Change[]>(() => (bundle && picking ? bundle.compareTexts(before, after, {}) : []), [bundle, picking, before, after]);
  const chosen = useMemo(() => (!picking || !picks ? null : picks === "on" ? ALL_PICKED : picks === "off" ? nonePicked(changes) : picks), [picking, picks, changes]);
  // 뷰어는 한 번 만들어 두고 쓰므로, 뷰어가 부르는 함수는 늘 지금 값을 여기서 읽는다.
  const now = useRef({ before, after, changes, start, picks: chosen, onPicks, onPickMenu, onChanges, unified: look.mode === "unified" });
  now.current = { before, after, changes, start, picks: chosen, onPicks, onPickMenu, onChanges, unified: look.mode === "unified" };

  // 캐럿이 든 변경. 머리줄의 단추와 Space가 이것을 넣고 뺀다.
  const [spot, setSpot] = useState(-1), spotOf = () => { const found = viewer.current?.getChange(); return found ? changeOf(now.current.changes, found) : -1; };
  const here = chosen && changes[spot] ? changeState(changes[spot], chosen) : null;
  const flip = () => { const { picks, changes, onPicks } = now.current, index = spotOf(); if (!picks || !onPicks || index < 0) return false; onPicks(toggleChange(changes, picks, index), changes); return true; };
  useEffect(() => { onSpot?.(here); }, [here]);

  useLayoutEffect(() => {
    if (!bundle || !host.current) return;
    const language = codeLanguage(name)?.language ?? null;
    const tokenize = (text: string) => codeTokens(text, language);
    const model = {
      box: (side: Side, line: number) => { const { picks, changes, unified } = now.current; return picks ? boxAt(changes, picks, side, line, unified) : null; },
      press: (side: Side, line: number) => { const { picks, changes, onPicks } = now.current; if (picks) onPicks?.(toggleAt(changes, picks, side, line), changes); },
      menu: (side: Side, line: number, at: { x: number; y: number }) => {
        const { picks, changes, onPickMenu } = now.current, index = changeAt(changes, side, line);
        if (!picks || index < 0) return;
        const split = picks.split.has(index);
        onPickMenu?.({ ...at, split, ranges: rangesOf([changes[index]!], ALL_PICKED), onSplit: () => { const { picks, changes, onPicks } = now.current; if (picks) onPicks?.(splitChange(picks, index, !split), changes); } });
      },
    };
    const made = bundle.createDiffViewer(host.current, {
      original: now.current.before, modified: now.current.after, theme: dark ? "dark" : "light", readOnly: true, showToolbar: false, contextLines: 4, ...look,
      ...(titles ? { originalTitle: titles[0], modifiedTitle: titles[1] } : {}),
      sideExtensions: (side) => [
        side === "unified" ? bundle.unifiedColors(() => [now.current.before, now.current.after], tokenize) : bundle.codeColors(tokenize),
        bundle.pickGutter(side, model), bundle.watchCaret(() => setSpot(spotOf())), bundle.findMarks, bundle.paneLabel(side === "unified" ? "비교" : names[side === 0 ? 0 : 1]),
      ],
    });
    viewer.current = made;
    now.current.onChanges?.(made.getChanges().length);
    const { start } = now.current;
    if (start && !made.goToChange(start.at, start.focus) && start.focus) made.getEditors().at(-1)?.focus();
    const off = made.onDidUpdateDiff((found) => now.current.onChanges?.(found.length));
    return () => { off(); made.dispose(); viewer.current = null; setFinding(0); };
    // 글·모양은 아래 효과가 바꾼다. 여기서 다시 만들면 읽던 자리를 잃는다.
  }, [bundle, name]);

  // 같은 파일이 바뀌면(에이전트가 계속 고치는 중) 읽던 자리를 지킨 채 글만 바꾼다.
  useLayoutEffect(() => {
    const shown = viewer.current;
    if (shown && (shown.getOriginal() !== before || shown.getModified() !== after)) shown.setTexts(before, after);
  }, [before, after]);
  useLayoutEffect(() => { viewer.current?.setOptions({ ...look, theme: dark ? "dark" : "light", ...(titles ? { originalTitle: titles[0], modifiedTitle: titles[1] } : {}) }); },
    [dark, look.mode, look.ignorePolicy, look.highlightPolicy, look.collapseUnchanged, look.softWraps, look.showWhitespaces, titles?.[0], titles?.[1]]);
  // 좌우와 통합을 오가면 화면이 통째로 바뀐다. 보던 곳은 뷰어가 잇고, 여기서는 짧게 스며들게 한다.
  const mode = useRef(look.mode);
  useLayoutEffect(() => { if (mode.current !== look.mode) enter(host.current?.firstElementChild, { y: 0, duration: "fast" }); mode.current = look.mode; }, [look.mode]);
  useLayoutEffect(() => { if (bundle && viewer.current) bundle.redrawPicks(viewer.current); setSpot(spotOf()); }, [bundle, name, chosen, changes, look.mode]);
  useImperativeHandle(ref, () => {
    // 아직 그리는 중이면 옮긴 것으로 친다. 거듭 눌러도 파일을 건너뛰지 않는다.
    const move = (to: 1 | -1) => { const shown = viewer.current; return !shown || travel(shown.getEditors(), () => (to === 1 ? shown.goToNextChange() : shown.goToPreviousChange())); };
    return { next: () => move(1), previous: () => move(-1), focus: () => viewer.current?.getEditors().at(-1)?.focus(), find: () => { if (viewer.current) setFinding((n) => n + 1); },
      toggle: flip };
  }, []);
  // 파일이 바뀌었거나 보기를 바꿨으면 새 글에서 다시 찾는다.
  const panes = useCallback(() => viewer.current!.getEditors(), []), renewed = useCallback((again: () => void) => { const offs = [viewer.current!.onDidUpdateDiff(again), viewer.current!.onDidChangeMode(again)]; return () => offs.forEach((off) => off()); }, []);

  // 색 변수(--code-*)는 .viewer-code 안에서만 정해지므로 그 클래스를 함께 쓴다.
  return <div className="git-diff" data-compact={compact ? "" : undefined} data-picking={picking ? "" : undefined}>
    <div ref={host} className="git-diff-host viewer-code" key={name} onKeyDown={(event) => { if (event.key === " " && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && flip()) event.preventDefault(); }} />
    {bundle && finding > 0 && viewer.current && <DiffFind bundle={bundle} panes={panes} onRenew={renewed} names={names} ticket={finding} onClosed={() => setFinding(0)} />}
    {!bundle && <BundleWait failed={failed} retry={retry} />}
  </div>;
}
