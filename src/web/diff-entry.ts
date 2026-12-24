import { RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { lineMapsOf, revealFold, setLineMaps, type DiffViewerHost } from "../vendor/ide-diff/viewer";

/* 비교·병합 화면 묶음(/diff.js). 처음 비교할 때만 받는다(lib/diff.ts). app.js에는 이 파일의 타입만 들어간다.
   CodeMirror의 CSS는 고친 style-mod(src/vendor/style-mod)로 넣으므로 반드시 scripts/build-web.ts의 DIFF_PLUGIN과 함께 묶는다. */

export { compareTexts } from "../vendor/ide-diff/core";
export { createDiffViewer, createMergeViewer } from "../vendor/ide-diff/viewer";
export { openMerge } from "./lib/merge-model";

/** 색 한 조각(글자 자리, 끝 제외). app.js의 codeTokens(lib/highlight.ts)가 만든 것을 그대로 받아 언어 묶음을 또 넣지 않는다. */
export type CodeToken = { from: number; to: number; className: string };
export type Tokenize = (text: string) => readonly CodeToken[];

const marks = new Map<string, Decoration>();
const markOf = (className: string) => {
  let mark = marks.get(className);
  if (!mark) marks.set(className, (mark = Decoration.mark({ class: className })));
  return mark;
};
const colorField = (paint: (state: EditorView["state"]) => DecorationSet, again: (effect: StateEffect<unknown>) => boolean = () => false) => StateField.define<DecorationSet>({
  create: paint,
  update: (value, tr) => (tr.docChanged || tr.effects.some(again) ? paint(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

/** 한 칸에 한 글이 있는 보기(좌우 비교·병합)의 코드 색 */
export const codeColors = (tokenize: Tokenize): Extension => colorField((state) => {
  const out = new RangeSetBuilder<Decoration>();
  for (const { from, to, className } of tokenize(state.doc.toString())) if (to > from) out.add(from, to, markOf(className));
  return out.finish();
});

const RECOLOR = StateEffect.define<null>(), AT_ONCE = 40_000;
/** 고칠 수 있는 칸의 코드 색. 긴 글은 한 글자마다 다시 읽으면 늦으므로, 있던 색을 옮겨 두고 손을 멈춘 뒤에 다시 칠한다. */
export const typedColors = (tokenize: Tokenize): Extension => {
  const paint = (state: EditorView["state"]) => Decoration.set(tokenize(state.doc.toString()).flatMap(({ from, to, className }) => (to > from ? [markOf(className).range(from, to)] : [])));
  let timer: ReturnType<typeof setTimeout> | undefined;
  return [
    StateField.define<DecorationSet>({
      create: paint,
      update: (value, tr) => ((tr.docChanged && tr.newDoc.length <= AT_ONCE) || tr.effects.some((effect) => effect.is(RECOLOR)) ? paint(tr.state) : tr.docChanged ? value.map(tr.changes) : value),
      provide: (field) => EditorView.decorations.from(field),
    }),
    ViewPlugin.define((view) => ({
      update(update) { if (!update.docChanged || update.state.doc.length <= AT_ONCE) return; clearTimeout(timer); timer = setTimeout(() => view.dispatch({ effects: RECOLOR.of(null) }), 300); },
      destroy() { clearTimeout(timer); },
    })),
  ];
};

/** 통합 보기의 코드 색. 지운 줄과 새 줄이 섞인 글을 그대로 읽으면 여러 줄 주석·문자열이 어긋나므로, 두 글을 따로 읽어 줄마다 옮긴다. */
export const unifiedColors = (texts: () => readonly [original: string, modified: string], tokenize: Tokenize): Extension => {
  const byLine = (text: string) => {
    const starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    const lines: CodeToken[][] = [];
    let line = 0;
    for (const token of tokenize(text)) {
      while (line + 1 < starts.length && starts[line + 1]! <= token.from) line++;
      for (let i = line, from = token.from; from < token.to && i < starts.length; i++) {
        const start = starts[i]!, end = i + 1 < starts.length ? starts[i + 1]! - 1 : text.length, to = Math.min(token.to, end);
        if (to > from) (lines[i] ??= []).push({ from: from - start, to: to - start, className: token.className });
        from = end + 1;
      }
    }
    return lines;
  };
  return colorField((state) => {
    const maps = lineMapsOf(state), out = new RangeSetBuilder<Decoration>();
    if (!maps?.map1.length) return Decoration.none;
    const [left, right] = texts().map(byLine) as [CodeToken[][], CodeToken[][]];
    for (let n = 1; n <= state.doc.lines; n++) {
      const a = maps.map1[n - 1] ?? -1, b = maps.map2[n - 1] ?? -1, line = state.doc.line(n);
      for (const { from, to, className } of (b >= 0 ? right[b] : left[a]) ?? []) if (line.from + to <= line.to) out.add(line.from + from, line.from + to, markOf(className));
    }
    return out.finish();
  }, (effect) => effect.is(setLineMaps));
};

/** 줄 고르기 상자. line은 그쪽 글에서 0부터 센 줄 번호다. 상자가 없는 줄은 null. */
export type PickModel = {
  box(side: 0 | 1, line: number): "on" | "off" | "mixed" | null;
  press(side: 0 | 1, line: number): void;
  menu(side: 0 | 1, line: number, at: { x: number; y: number }): void;
};
const redraw = StateEffect.define<null>();
class Box extends GutterMarker {
  constructor(readonly state: "on" | "off" | "mixed") { super(); }
  override eq(other: Box) { return this.state === other.state; }
  override toDOM() {
    const box = document.createElement("span");
    box.className = "git-pick";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", this.state === "mixed" ? "mixed" : String(this.state === "on"));
    return box;
  }
}
export function pickGutter(side: 0 | 1 | "unified", model: PickModel): Extension {
  const spot = (view: EditorView, from: number): { side: 0 | 1; line: number } | null => {
    const line = view.state.doc.lineAt(from).number - 1;
    if (side !== "unified") return { side, line };
    const maps = lineMapsOf(view.state), a = maps?.map1[line] ?? -1, b = maps?.map2[line] ?? -1;
    return a >= 0 && b < 0 ? { side: 0, line: a } : b >= 0 && a < 0 ? { side: 1, line: b } : null;
  };
  const hit = (view: EditorView, from: number) => { const at = spot(view, from); return at && model.box(at.side, at.line) !== null ? at : null; };
  return gutter({
    class: "git-picks", side: side === 0 ? "after" : "before",
    lineMarker(view, block) { const at = spot(view, block.from), box = at && model.box(at.side, at.line); return box ? new Box(box) : null; },
    lineMarkerChange: (update) => update.transactions.some((tr) => tr.effects.some((effect) => effect.is(redraw) || effect.is(setLineMaps))),
    domEventHandlers: {
      click(view, block) { const at = hit(view, block.from); if (!at) return false; model.press(at.side, at.line); return true; },
      contextmenu(view, block, event) {
        const at = hit(view, block.from);
        if (!at) return false;
        event.preventDefault();
        model.menu(at.side, at.line, { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY });
        return true;
      },
    },
  });
}
/** 고른 것이 바뀌었을 때 상자만 다시 그린다. */
export const redrawPicks = (viewer: DiffViewerHost) => { for (const view of viewer.getEditors()) view.dispatch({ effects: redraw.of(null) }); };

/** 캐럿이 옮겨질 때마다 부른다. */
export const watchCaret = (moved: () => void): Extension => EditorView.updateListener.of((update) => { if (update.selectionSet || update.focusChanged) moved(); });

/** 글이 바뀌거나 뷰어가 상태를 바꿀 때마다 부른다. 한쪽만 무시한 것처럼 글과 수가 그대로인 것도 알 수 있다. */
export const watchEdits = (edited: () => void): Extension => EditorView.updateListener.of((update) => { if (update.docChanged || update.transactions.some((tr) => tr.effects.length > 0)) edited(); });

/** 칸의 이름(화면 읽기 프로그램) */
export const paneLabel = (label: string): Extension => EditorView.contentAttributes.of({ "aria-label": label });

/* 찾기. 막대는 git-find.tsx가 그리고, 여기서는 찾은 곳을 칠하고 그 자리로 간다. */
type Spot = { from: number; to: number };
const setFound = StateEffect.define<{ matches: readonly Spot[]; at: number }>();
const spotMark = Decoration.mark({ class: "note-find-match" }), hereMark = Decoration.mark({ class: "note-find-match note-find-current" });
export const findMarks: Extension = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setFound)) return Decoration.set(effect.value.matches.map(({ from, to }, i) => (i === effect.value.at ? hereMark : spotMark).range(from, to)));
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
/** 찾은 곳을 칠한다. go면 at번째를 고르고, 접힌 줄에 가려졌으면 펴서 보인다. */
export function showFound(view: EditorView, matches: readonly Spot[], at: number, go: boolean) {
  const here = go ? matches[at] : undefined, effects: StateEffect<unknown>[] = [setFound.of({ matches, at })];
  if (!here) { view.dispatch({ effects }); return; }
  revealFold(view, here.from);
  view.dispatch({ effects: [...effects, EditorView.scrollIntoView(here.from, { y: "center" })], selection: { anchor: here.from, head: here.to } });
}
