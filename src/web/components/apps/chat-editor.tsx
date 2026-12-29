import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { Schema, Slice, type Node as Doc } from "@tiptap/pm/model";
import { EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { closeHistory, history, redo, undo } from "@tiptap/pm/history";
import { baseKeymap } from "@tiptap/pm/commands";
import { keydownHandler } from "@tiptap/pm/keymap";
import { chatLines, chatSpans, continueLine, indentLines, inOpenFence, toggleList, toggleMark, type ChatEdit, type ChatLine } from "../../lib/chat-format";
import { touchScreen } from "../../lib/touch";
import type { DroppedPath } from "../../lib/chat-drafts";
import { pathName, type PathToken } from "./chat-text";

/*
 * 채팅 입력칸. 문서는 줄(line)의 나열이고, 줄을 줄바꿈으로 이으면 그대로 Markdown 원문이다. 서식은 글을 바꾸지 않고 꾸밈으로만 보인다
 * (`코드`는 칩, `- `는 글머리점). 그래서 봇에게는 언제나 적은 글이 그대로 가고, `/`·`@` 토막과 캐럿의 자리도 글자 수로 다룬다.
 */

const schema = new Schema({
  nodes: {
    doc: { content: "line+" },
    line: { content: "(text | path)*", whitespace: "pre", parseDOM: [{ tag: "p" }, { tag: "div" }, { tag: "li" }, { tag: "pre" }, { tag: "br", ignore: true }], toDOM: () => ["p", 0] },
    path: {
      inline: true, atom: true, selectable: false, attrs: { raw: {}, path: {}, kind: {} },
      leafText: (node) => node.attrs.raw,
      toDOM: ({ attrs: { path, kind } }) => {
        const d = kind === "directory" ? "M3 5a2 2 0 0 1 2-2h5l3 4h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" : "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6";
        return ["span", { class: "chat-token chat-path", "data-kind": kind, "data-tooltip": path, "aria-label": path },
          ["http://www.w3.org/2000/svg svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linejoin": "round", "aria-hidden": "true" }, ["path", { d }]],
          ["span", pathName(path)]];
      },
    },
    text: {},
  },
});
const lineType = schema.nodes.line!;
const pathNode = (raw: string, path: string, kind: DroppedPath["kind"]) => schema.nodes.path!.create({ raw, path, kind });
function docOf(text: string, marks: readonly ChatMark[]) {
  const paths = marks.filter((mark): mark is PathToken => !!mark.path);
  let start = 0, index = 0;
  return schema.nodes.doc!.create(null, text.split("\n").map((line) => {
    const end = start + line.length, nodes: Doc[] = [];
    let at = start;
    while (index < paths.length && paths[index]!.start < end) {
      const p = paths[index++]!;
      if (p.start < at || p.end > end) continue;
      if (p.start > at) nodes.push(schema.text(text.slice(at, p.start)));
      nodes.push(pathNode(text.slice(p.start, p.end), p.path, p.kind));
      at = p.end;
    }
    if (end > at) nodes.push(schema.text(text.slice(at, end)));
    start = end + 1;
    return lineType.create(null, nodes);
  }));
}

// 편집기 안에서 한 칸인 경로도 복사·초안·전송·서식 계산에서는 원문 길이로 센다.
const contents = new WeakMap<Doc, { text: string; paths: PathToken[] }>();
function contentOf(doc: Doc) {
  const cached = contents.get(doc);
  if (cached) return cached;
  const paths: PathToken[] = [];
  let text = "";
  doc.forEach((line, _, index) => {
    if (index) text += "\n";
    line.forEach((node) => {
      const start = text.length;
      text += node.textContent;
      if (!node.isText) paths.push({ start, end: text.length, kind: node.attrs.kind, path: node.attrs.path });
    });
  });
  const result = { text, paths };
  contents.set(doc, result);
  return result;
}
const textOf = (doc: Doc) => contentOf(doc).text;
function compact(doc: Doc, offset: number) {
  let result = offset;
  for (const { start, end } of contentOf(doc).paths) {
    if (start >= offset) break;
    result -= Math.min(end, offset) - start - 1;
  }
  return result;
}
/** 글자 자리와 문서 자리를 오간다. 줄마다 여닫는 자리가 하나씩 더 있다. */
function posOf(doc: Doc, offset: number): number {
  let pos = 0, left = compact(doc, offset);
  for (let index = 0; index < doc.childCount; index += 1) {
    const line = doc.child(index);
    if (left <= line.content.size || index === doc.childCount - 1) return pos + 1 + Math.min(left, line.content.size);
    left -= line.content.size + 1;
    pos += line.nodeSize;
  }
  return pos;
}
function offsetOf(doc: Doc, pos: number) {
  const at = doc.resolve(pos);
  let offset = Math.max(0, pos - at.index(0) - (at.depth ? 1 : 0));
  for (const { start, end } of contentOf(doc).paths) {
    if (start >= offset) break;
    offset += end - start - 1;
  }
  return offset;
}
/** 붙여 넣은 글의 줄바꿈과 끊김 없는 공백을 고른다. */
const NBSP = String.fromCharCode(160);
const clean = (text: string) => text.replace(/\r\n?/g, "\n").replaceAll(NBSP, " ");

/** 바뀐 자리만 갈아 끼운다(되돌리기 기록과 스크롤이 유지된다). */
function replaceText(state: EditorState, next: ChatEdit): Transaction {
  const { text, from, to } = next, now = textOf(state.doc), tr = state.tr;
  if (text !== now) {
    let head = 0, tail = 0;
    const limit = Math.min(now.length, text.length);
    while (head < limit && now[head] === text[head]) head += 1;
    while (tail < limit - head && now[now.length - 1 - tail] === text[text.length - 1 - tail]) tail += 1;
    // 두 경로의 앞부분이 같아도 경로 한가운데에서 자르지 않는다. 서식으로 감싼 경로도 그대로 둔다.
    const paths = contentOf(state.doc).paths;
    for (const p of paths) {
      if (p.start < head && head < p.end) head = p.start;
      if (p.start < now.length - tail && now.length - tail < p.end) tail = now.length - p.end;
    }
    const body = text.slice(head, text.length - tail), kept: PathToken[] = [];
    for (const p of paths) {
      if (p.start < head || p.end > now.length - tail) continue;
      const raw = now.slice(p.start, p.end), start = body.indexOf(raw, kept.at(-1)?.end ?? 0);
      if (start >= 0) kept.push({ ...p, start, end: start + raw.length });
    }
    tr.replace(posOf(state.doc, head), posOf(state.doc, now.length - tail), body ? new Slice(docOf(body, kept).content, 1, 1) : Slice.empty);
  }
  return tr.setSelection(TextSelection.create(tr.doc, posOf(tr.doc, from), posOf(tr.doc, to)));
}

export type ChatMark = { start: number; end: number; kind: string; path?: string };
type Shown = { set: DecorationSet };
const shownKey = new PluginKey<Shown>("chat-shown");

/** 서식을 꾸밈으로 바꾼다. 캐럿이 닿아 있는 서식에서만 기호를 보인다. */
function decorate(state: EditorState, marks: readonly ChatMark[], focused: boolean): DecorationSet {
  const text = textOf(state.doc), lines = chatLines(text), list: Decoration[] = [];
  const from = focused ? offsetOf(state.doc, state.selection.from) : -1, to = focused ? offsetOf(state.doc, state.selection.to) : -1;
  let pos = 0;
  lines.forEach((line, index) => {
    const node = state.doc.child(index), base = pos + 1 - compact(state.doc, line.start);
    const place = (offset: number) => base + compact(state.doc, offset);
    const around = (item: ChatLine | undefined) => item?.kind === "code" || item?.kind === "fence";
    if (line.kind !== "text") {
      const edge = line.kind === "code" || line.kind === "fence" ? { ...(!around(lines[index - 1]) || (line.kind === "fence" && !line.closes) ? { "data-first": "" } : {}), ...(!around(lines[index + 1]) || line.closes ? { "data-last": "" } : {}) }
        : line.kind === "quote" ? { ...(lines[index - 1]?.kind !== "quote" ? { "data-first": "" } : {}), ...(lines[index + 1]?.kind !== "quote" ? { "data-last": "" } : {}) } : {};
      list.push(Decoration.node(pos, pos + node.nodeSize, { class: "cf-line", "data-kind": line.kind, style: `--depth:${line.depth}`, ...(line.checked === undefined ? {} : { "data-checked": String(line.checked) }), ...edge }));
      if (line.kind !== "rule" && line.body > line.start) list.push(Decoration.inline(place(line.start), place(line.body), { class: "cf-mark" }));
    }
    if (line.kind !== "code" && line.kind !== "fence" && line.kind !== "rule") for (const span of chatSpans(text, line.body, line.end)) {
      const inner = span.start + span.mark, outer = span.end - span.mark, near = to >= span.start && from <= span.end;
      list.push(Decoration.inline(place(inner), place(outer), { class: `cf-${span.kind}`, ...(near && span.kind === "code" ? { "data-open": "" } : {}) }));
      for (const [start, end] of [[span.start, inner], [outer, span.end]] as const) list.push(Decoration.inline(place(start), place(end), { class: "cf-sign", ...(near ? { "data-open": "" } : {}) }));
    }
    pos += node.nodeSize;
  });
  for (const mark of marks) if (!mark.path && mark.end <= text.length) list.push(Decoration.inline(posOf(state.doc, mark.start), posOf(state.doc, mark.end), { class: "chat-token", "data-kind": mark.kind }));
  return DecorationSet.create(state.doc, list);
}
export type ChatEditorHandle = {
  focus(): void;
  insertPath(path: string, kind: DroppedPath["kind"], mention?: { start: number; end: number; raw: string }): boolean;
  /** 글을 바꾸고 캐럿을 그 자리에 둔다. */
  rewrite(next: { text: string; caret: number }): void;
  /** 고른 글에 서식을 건다(도구의 단추). */
  format(kind: ChatFormatKind): void;
};
export type ChatFormatKind = "bold" | "code" | "strike" | "bullet" | "number" | "quote" | "fence";

type Props = {
  value: string;
  label: string;
  placeholder: string;
  /** 봇이 알아듣는 `/스킬`과 `@파일`의 자리. */
  marks: readonly ChatMark[];
  maxLength: number;
  attributes?: Record<string, string | undefined>;
  onChange(text: string, paths?: DroppedPath[]): void;
  /** 고른 글이 없으면 캐럿의 자리, 글을 골랐거나 초점이 없으면 null이다. */
  onCaret(caret: number | null): void;
  /** 팝오버가 먼저 받는 글쇠. 썼으면 true다. */
  onKey(event: globalThis.KeyboardEvent): boolean;
  onSubmit(): void;
  /** 클립보드의 파일. 붙였으면 true다. */
  onFiles(data: DataTransfer): boolean;
};

/** 조합 중인 글 노드를 건드리지 않고 입력칸 안에 굵은 삽입선을 겹친다. 스크롤은 본문과 함께 움직인다. */
function followCaret(editor: EditorView, field: HTMLElement, line: HTMLElement) {
  let frame = 0;
  const draw = () => {
    frame = 0;
    const selection = document.getSelection();
    if (!document.hasFocus() || !editor.hasFocus() || !selection?.isCollapsed || !selection.rangeCount || !editor.dom.contains(selection.focusNode)) {
      line.hidden = true;
      return;
    }
    // 조합 중에는 화면의 선택 위치가 편집기 상태보다 먼저 바뀐다. 빈 줄만 편집기의 좌표를 쓴다.
    const range = selection.getRangeAt(0).getClientRects()[0];
    const pos = range?.height ? range : editor.coordsAtPos(editor.state.selection.head);
    const box = field.getBoundingClientRect();
    if (!box.width || pos.bottom <= pos.top) { line.hidden = true; return; }
    const scale = field.offsetWidth / box.width;
    line.style.left = `${Math.round((pos.left - box.left) * scale + field.scrollLeft)}px`;
    line.style.top = `${Math.round((pos.top - box.top) * scale + field.scrollTop)}px`;
    line.style.height = `${Math.round((pos.bottom - pos.top) * scale)}px`;
    line.hidden = false;
    for (const animation of line.getAnimations()) animation.currentTime = 0;
  };
  const update = () => { if (!frame) frame = requestAnimationFrame(draw); };
  const resize = new ResizeObserver(update);
  resize.observe(editor.dom);
  document.addEventListener("selectionchange", update);
  window.addEventListener("focus", update);
  window.addEventListener("blur", update);
  return { update, destroy() {
    cancelAnimationFrame(frame);
    resize.disconnect();
    document.removeEventListener("selectionchange", update);
    window.removeEventListener("focus", update);
    window.removeEventListener("blur", update);
  } };
}

export const ChatEditor = forwardRef<ChatEditorHandle, Props>(function ChatEditor(props, ref) {
  const { value, placeholder } = props;
  const latest = useRef(props);
  latest.current = props;
  const field = useRef<HTMLDivElement>(null), mount = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const line = useRef<HTMLSpanElement>(null);
  const handle = useRef<ChatEditorHandle>(null), refreshShown = useRef(() => {});

  useLayoutEffect(() => {
    const element = mount.current!;
    let focused = false;
    const compute = (state: EditorState): Shown => ({ set: decorate(state, latest.current.marks, focused) });
    const shown = new Plugin<Shown>({
      key: shownKey,
      state: {
        init: (_, state) => compute(state),
        // 한글을 조합하는 동안에는 꾸밈을 새로 짜지 않고 자리만 옮긴다. 조합하는 글자 둘레의 DOM이 바뀌면 조합이 끊긴다.
        apply: (tr, before, _, state) => (tr.docChanged || tr.selectionSet || tr.getMeta(shownKey) ? (view.current?.composing ? { set: before.set.map(tr.mapping, tr.doc) } : compute(state)) : before),
      },
      props: { decorations: (state) => shownKey.getState(state)?.set },
    });
    const refresh = () => { const editor = view.current; if (editor && !editor.composing) editor.dispatch(editor.state.tr.setMeta(shownKey, true).setMeta("addToHistory", false)); };
    const apply = (next: ChatEdit | null): boolean => {
      const editor = view.current;
      if (!next || !editor || next.text.length > latest.current.maxLength) return false;
      editor.dispatch(replaceText(editor.state, next).scrollIntoView());
      return true;
    };
    /** 지금 글과 고른 자리. */
    const held = () => { const { doc, selection } = view.current!.state; return { text: textOf(doc), from: offsetOf(doc, selection.from), to: offsetOf(doc, selection.to) }; };
    const insert = (body: string) => {
      const { text, from, to } = held(), room = latest.current.maxLength - (text.length - (to - from)), next = body.slice(0, Math.max(0, room));
      return apply({ text: text.slice(0, from) + next + text.slice(to), from: from + next.length, to: from + next.length });
    };
    const newline = () => { const { text, from, to } = held(); return apply(continueLine(text, from, to)) || insert("\n"); };
    const mark = (sign: string) => () => { const { text, from, to } = held(); return apply(toggleMark(text, from, to, sign)); };
    const list = (kind: "bullet" | "number" | "quote") => () => { const { text, from, to } = held(); return apply(toggleList(text, from, to, kind)); };
    const keys = keydownHandler({
      "Mod-z": undo, "Mod-y": redo, "Shift-Mod-z": redo,
      "Mod-b": mark("**"), "Mod-i": mark("*"), "Mod-e": mark("`"), "Mod-Shift-x": mark("~~"), "Mod-Shift-7": list("number"), "Mod-Shift-8": list("bullet"), "Mod-Shift-9": list("quote"),
      Tab: () => { const { text, from, to } = held(); return apply(indentLines(text, from, to, false)); },
      "Shift-Tab": () => { const { text, from, to } = held(); return apply(indentLines(text, from, to, true)); },
      // 글머리 바로 뒤에서 지우면 기호를 한 번에 지운다.
      Backspace: () => {
        const { text, from, to } = held();
        const line = from === to ? chatLines(text).find((item) => from >= item.start && from <= item.end) : undefined;
        if (!line || from !== line.body || line.body === line.start || line.kind === "fence" || line.kind === "rule") return false;
        return apply({ text: text.slice(0, line.start) + text.slice(line.body), from: line.start, to: line.start });
      },
    });
    const base = keydownHandler(baseKeymap);
    const editor: EditorView = new EditorView({ mount: element }, {
      state: EditorState.create({ doc: docOf(latest.current.value, latest.current.marks), plugins: [history(), shown] }),
      attributes: () => {
        const { label, placeholder: hint, attributes } = latest.current;
        const set: Record<string, string> = { class: "chat-editor", role: "textbox", "aria-multiline": "true", "aria-label": label, "aria-placeholder": hint, ...(touchScreen ? { enterkeyhint: "enter" } : {}) };
        for (const [key, item] of Object.entries(attributes ?? {})) if (item !== undefined) set[key] = item;
        return set;
      },
      dispatchTransaction(tr) {
        const next = editor.state.apply(tr);
        editor.updateState(next);
        caret.update();
        const text = textOf(next.doc);
        if (tr.docChanged && text !== latest.current.value) {
          const dropped = contentOf(next.doc).paths.filter((p) => text.slice(p.start, p.end) === p.path).map(({ start, end, kind }) => ({ start, end, kind }));
          latest.current.onChange(text, dropped);
        }
        if (tr.docChanged || tr.selectionSet) latest.current.onCaret(next.selection.empty ? offsetOf(next.doc, next.selection.from) : null);
      },
      handleKeyDown(_, event) {
        // 조합을 끝내는 글쇠(229)는 글자를 확정하는 것이다. 보내기로 보지 않는다.
        if (event.isComposing || event.keyCode === 229) return false;
        if (latest.current.onKey(event)) return true;
        if (event.key === "Enter") {
          if (event.ctrlKey || event.metaKey) { latest.current.onSubmit(); return true; }
          const { text, from } = held();
          // 화면 키보드에는 Shift+Enter가 없으므로 Enter로 줄을 바꾸고 단추로 보낸다.
          if (touchScreen || event.shiftKey || inOpenFence(text, from)) newline(); else latest.current.onSubmit();
          return true;
        }
        return keys(editor, event) || (event.key !== "Enter" && base(editor, event));
      },
      handleTextInput(_, from, to, text) {
        // 글을 고르고 백틱을 치면 지우지 않고 감싼다.
        return text === "`" && from !== to && mark("`")();
      },
      clipboardTextSerializer: (slice) => { const rows: string[] = []; slice.content.forEach((line) => { rows.push(line.textContent); }); return rows.join("\n"); },
      handleDOMEvents: {
        // 여러 줄을 한꺼번에 넣거나(받아쓰기·키보드의 붙여넣기 제안) 고른 여러 줄을 바꾸고 지우는 일은 직접 한다.
        // 브라우저에 맡기면 줄을 합치면서 인라인 스타일을 붙이고(CSP가 막는다) 캐럿이 넣은 글의 중간에 놓인다.
        beforeinput: (_, event) => {
          const kind = event.inputType, range = event.getTargetRanges()[0];
          if (event.isComposing || !range || !(kind === "insertText" || kind === "insertReplacementText" || kind.startsWith("delete"))) return false;
          const { doc } = editor.state, from = offsetOf(doc, editor.posAtDOM(range.startContainer, range.startOffset)), to = offsetOf(doc, editor.posAtDOM(range.endContainer, range.endOffset));
          const text = textOf(doc), body = kind.startsWith("delete") ? "" : clean(event.data ?? event.dataTransfer?.getData("text/plain") ?? "").slice(0, Math.max(0, latest.current.maxLength - (text.length - (to - from))));
          // 한 줄 안의 글자 하나를 다루는 보통의 입력은 그대로 둔다. 화면 키보드와 조합이 끊기지 않는다.
          if (from > to || !(text.slice(from, to).includes("\n") || body.includes("\n"))) return false;
          event.preventDefault();
          if (body === "`" && mark("`")()) return true;
          apply({ text: text.slice(0, from) + body + text.slice(to), from: from + body.length, to: from + body.length });
          return true;
        },
        // 편집기가 클립보드의 HTML을 풀어 보기 전에 글만 꺼낸다(서식은 Markdown 글로만 다룬다). HTML을 풀면 그 안의 인라인 스타일을 CSP가 막으며 오류를 남긴다.
        paste: (_, event) => {
          const data = event.clipboardData;
          if (!data) return false;
          event.preventDefault();
          if (latest.current.onFiles(data)) return true;
          const text = data.getData("text/plain");
          if (text) insert(clean(text));
          return true;
        },
        focus: () => { focused = true; refresh(); caret.update(); return false; },
        blur: () => { focused = false; refresh(); caret.update(); latest.current.onCaret(null); return false; },
        compositionend: () => { setTimeout(refresh, 60); return false; },
      },
      // 글 쓰는 칸만 움직인다. 바깥의 대화 자리는 건드리지 않는다.
      handleScrollToSelection(current) {
        const box = field.current;
        if (!box) return true;
        const caret = current.coordsAtPos(current.state.selection.head), frame = box.getBoundingClientRect(), gap = 12;
        if (caret.bottom > frame.bottom - gap) box.scrollTop += caret.bottom - frame.bottom + gap;
        else if (caret.top < frame.top + gap) box.scrollTop -= frame.top + gap - caret.top;
        return true;
      },
    });
    view.current = editor;
    const caret = followCaret(editor, field.current!, line.current!);
    handle.current = {
      focus: () => editor.focus(),
      insertPath: (path, kind, mention) => {
        const current = held(), { text } = current;
        const from = mention?.start ?? current.from, to = mention?.end ?? current.to, raw = mention?.raw ?? path;
        const lead = !mention && from && !/\s/.test(text[from - 1]!) ? " " : "";
        const tail = (mention || to < text.length) && !/\s/.test(text[to] ?? "") ? " " : "";
        if (text.length - (to - from) + lead.length + raw.length + tail.length > latest.current.maxLength) return false;
        const { doc, tr } = editor.state;
        tr.replaceWith(posOf(doc, from), posOf(doc, to), [...(lead ? [schema.text(lead)] : []), pathNode(raw, path, kind), ...(tail ? [schema.text(tail)] : [])]);
        const caret = from + lead.length + raw.length + (mention ? 1 : tail.length);
        // 경로를 놓자마자 지워도 한 번의 실행 취소로 되살릴 수 있게 한다.
        editor.dispatch(closeHistory(tr).setSelection(TextSelection.create(tr.doc, posOf(tr.doc, caret))).scrollIntoView());
        editor.dispatch(closeHistory(editor.state.tr));
        editor.focus();
        return true;
      },
      rewrite: ({ text, caret }) => { apply({ text, from: caret, to: caret }); editor.focus(); },
      format: (kind) => {
        const signs = { bold: "**", code: "`", strike: "~~" } as const;
        if (kind === "fence") { const { text, from, to } = held(), body = text.slice(from, to), lead = from > 0 && text[from - 1] !== "\n" ? "\n" : ""; apply({ text: `${text.slice(0, from)}${lead}\`\`\`\n${body}\n\`\`\`${text.slice(to)}`, from: from + lead.length + 4, to: from + lead.length + 4 + body.length }); }
        else if (kind === "bullet" || kind === "number" || kind === "quote") list(kind)(); else mark(signs[kind])();
        editor.focus();
      },
    };
    refreshShown.current = refresh;
    return () => { caret.destroy(); view.current = null; editor.destroy(); };
  }, []);

  useImperativeHandle(ref, () => ({ focus: () => handle.current?.focus(), insertPath: (...args) => handle.current?.insertPath(...args) ?? false, rewrite: (next) => handle.current?.rewrite(next), format: (kind) => handle.current?.format(kind) }), []);

  // 밖에서 글이 바뀌었으면(보낸 뒤 비우기 등) 그대로 옮긴다.
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || textOf(editor.state.doc) === value) return;
    editor.dispatch(replaceText(editor.state, { text: value, from: value.length, to: value.length }));
  }, [value]);
  useEffect(() => { refreshShown.current(); }, [props.marks]);
  const { attributes, label } = props;
  useLayoutEffect(() => { view.current?.setProps({}); }, [label, placeholder, JSON.stringify(attributes ?? {})]);

  return <div className="chat-field" ref={field}>
    {!value && <span className="chat-placeholder" aria-hidden="true">{placeholder}</span>}
    <div ref={mount} />
    <span ref={line} className="chat-caret" aria-hidden="true" hidden />
  </div>;
});
