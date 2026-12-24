import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { LoaderCircle } from "lucide-react";
import type { HighlightPolicy, IgnorePolicy } from "../../../vendor/ide-diff/core";
import type { DiffViewerHost } from "../../../vendor/ide-diff/viewer";
import { loadDiff, type DiffBundle } from "../../lib/diff";
import { codeLanguage } from "../../lib/files";
import { boxAt, changeAt, toggleAt, type Change, type Picks, type Side } from "../../lib/git-picks";
import { codeTokens } from "../../lib/highlight";

/* 두 글의 비교. 좌우·통합 보기와 줄 고르기 상자를 보인다. 뷰어 묶음(/diff.js)은 처음 그릴 때 받는다. */

export type DiffLook = { mode: "side-by-side" | "unified"; ignorePolicy: IgnorePolicy; highlightPolicy: HighlightPolicy; collapseUnchanged: boolean; softWraps: boolean; showWhitespaces: boolean };
/** 옮길 변경이 없으면 false. 그때 화면이 다음·이전 파일로 넘어간다. */
export type DiffHandle = { next(): boolean; previous(): boolean };

export function DiffView({ name, before, after, look, dark, compact = false, titles, picks, onPicks, onPickMenu, onChanges, ref }: {
  /** 언어를 고를 파일 이름. 이름이 바뀌면 다른 파일로 보고 처음부터 그린다. */
  name: string;
  /** 줄바꿈을 LF로 맞춘 글 */
  before: string; after: string;
  look: DiffLook; dark: boolean;
  /** 좁은 화면(휴대폰). 줄 번호를 하나만 두고 상자를 손가락에 맞게 키운다. */
  compact?: boolean;
  /** 두 칸의 제목(예: 「커밋된 글」과 「지금 파일」). 없으면 제목 줄을 두지 않는다. */
  titles?: readonly [before: string, after: string];
  /** 줄 고르기. 없으면 상자를 두지 않는다. 공백을 무시하는 보기에서는 줄이 빠지므로 스스로 감춘다. */
  picks?: Picks; onPicks?: (next: Picks) => void;
  onPickMenu?: (index: number, at: { x: number; y: number }) => void;
  onChanges?: (count: number) => void;
  ref?: Ref<DiffHandle>;
}) {
  const host = useRef<HTMLDivElement>(null), viewer = useRef<DiffViewerHost | null>(null);
  const [bundle, setBundle] = useState<DiffBundle | null>(null), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    loadDiff().then((found) => { if (live) setBundle(found); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);

  const picking = Boolean(picks && onPicks) && look.ignorePolicy === "DEFAULT";
  const changes = useMemo<readonly Change[]>(() => (bundle && picking ? bundle.compareTexts(before, after, {}) : []), [bundle, picking, before, after]);
  // 뷰어는 한 번 만들어 두고 쓰므로, 뷰어가 부르는 함수는 늘 지금 값을 여기서 읽는다.
  const now = useRef({ before, after, changes, picks, picking, onPicks, onPickMenu, onChanges, unified: look.mode === "unified" });
  now.current = { before, after, changes, picks, picking, onPicks, onPickMenu, onChanges, unified: look.mode === "unified" };

  useLayoutEffect(() => {
    if (!bundle || !host.current) return;
    const language = codeLanguage(name)?.language ?? null;
    const tokenize = (text: string) => codeTokens(text, language);
    const model = {
      box: (side: Side, line: number) => { const { picks, picking, changes, unified } = now.current; return picks && picking ? boxAt(changes, picks, side, line, unified) : null; },
      press: (side: Side, line: number) => { const { picks, changes, onPicks } = now.current; if (picks) onPicks?.(toggleAt(changes, picks, side, line)); },
      menu: (side: Side, line: number, at: { x: number; y: number }) => { const { changes, onPickMenu } = now.current; onPickMenu?.(changeAt(changes, side, line), at); },
    };
    const made = bundle.createDiffViewer(host.current, {
      original: now.current.before, modified: now.current.after, theme: dark ? "dark" : "light", readOnly: true, showToolbar: false, contextLines: 4, ...look,
      ...(titles ? { originalTitle: titles[0], modifiedTitle: titles[1] } : {}),
      sideExtensions: (side) => [
        side === "unified" ? bundle.unifiedColors(() => [now.current.before, now.current.after], tokenize) : bundle.codeColors(tokenize),
        bundle.pickGutter(side, model),
      ],
    });
    viewer.current = made;
    now.current.onChanges?.(made.getChanges().length);
    const off = made.onDidUpdateDiff((found) => now.current.onChanges?.(found.length));
    return () => { off(); made.dispose(); viewer.current = null; };
    // 글·모양은 아래 효과가 바꾼다. 여기서 다시 만들면 읽던 자리를 잃는다.
  }, [bundle, name]);

  // 같은 파일이 바뀌면(에이전트가 계속 고치는 중) 읽던 자리를 지킨 채 글만 바꾼다.
  useLayoutEffect(() => {
    const shown = viewer.current;
    if (!shown) return;
    if (shown.getOriginal() !== before) shown.setOriginal(before);
    if (shown.getModified() !== after) shown.setModified(after);
  }, [before, after]);
  useLayoutEffect(() => { viewer.current?.setOptions({ ...look, theme: dark ? "dark" : "light", ...(titles ? { originalTitle: titles[0], modifiedTitle: titles[1] } : {}) }); },
    [dark, look.mode, look.ignorePolicy, look.highlightPolicy, look.collapseUnchanged, look.softWraps, look.showWhitespaces, titles?.[0], titles?.[1]]);
  useLayoutEffect(() => { if (bundle && viewer.current) bundle.redrawPicks(viewer.current); }, [bundle, picks, picking, changes, look.mode]);
  useImperativeHandle(ref, () => ({ next: () => viewer.current?.goToNextChange() ?? false, previous: () => viewer.current?.goToPreviousChange() ?? false }), []);

  // 색 변수(--code-*)는 .viewer-code 안에서만 정해지므로 그 클래스를 함께 쓴다.
  return <div className="git-diff" data-compact={compact ? "" : undefined} data-picking={picking ? "" : undefined}>
    <div ref={host} className="git-diff-host viewer-code" key={name} />
    {!bundle && <div className="git-diff-wait" role="status">{failed
      ? <>비교 화면을 불러오지 못했습니다.<button type="button" onClick={() => setAttempt((n) => n + 1)}>다시 시도</button></>
      : <><LoaderCircle className="spin" aria-hidden="true" />비교 화면을 준비하고 있습니다</>}</div>}
  </div>;
}
