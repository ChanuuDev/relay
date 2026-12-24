import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import type { DiffViewerHost } from "../../../vendor/ide-diff/viewer";
import type { DiffBundle } from "../../lib/diff";
import { enterMenu, exitMenu } from "../../lib/motion";
import { FindButton, findInText, letterOf } from "./note-find";

/* 비교와 충돌 풀기 위에 뜨는 찾기 막대. 모양과 단축키는 메모의 찾기 막대와 같다. 칸이 여럿이면 초점이 있던 칸 하나에서 찾는다. */

type Query = { /** 몇 번째 칸 */ side: number; text: string; caseSensitive: boolean; /** 몇 번째 결과 */ at: number };
type Pane = ReturnType<DiffViewerHost["getEditors"]>[number];
/** 다시 열면 앞서 찾던 말을 이어 쓴다. */
let lastText = "";
/** 초점이 어느 칸에도 없으면 찾을 칸. 비교는 새 글, 충돌 풀기는 결과다. */
const HOME = 1;
/** 한 줄 안에서 고른 글이 있으면 그 말로 찾는다. */
function pickedIn(pane: Pane) {
  const { from, to } = pane.state.selection.main, text = to - from <= 200 ? pane.state.sliceDoc(from, to) : "";
  return text.trim() && !text.includes("\n") ? text : "";
}

export function DiffFind({ bundle, panes, onRenew, names, ticket, onClosed }: { bundle: DiffBundle; panes: () => readonly Pane[]; /** 글이나 칸이 달라질 때마다 부르게 걸고, 거는 것을 푸는 함수를 돌려준다 */ onRenew: (again: () => void) => () => void; /** 칸마다의 이름 */ names: readonly string[]; /** 찾기를 부를 때마다 늘어난다 */ ticket: number; onClosed: () => void }) {
  const bar = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), closing = useRef(false), go = useRef(false), select = useRef(false);
  const [query, setQuery] = useState<Query>({ side: HOME, text: lastText, caseSensitive: false, at: 0 }), [version, renew] = useReducer((n: number) => n + 1, 0);
  const paneOf = (side: number): Pane => { const all = panes(); return all[Math.min(side, all.length - 1)]!; };
  const { side, text, caseSensitive } = query, view = paneOf(side), many = panes().length > 1;
  const { matches, capped } = useMemo(() => findInText(view.state.doc.toString(), text, caseSensitive), [view, version, text, caseSensitive]);
  const total = matches.length, at = Math.min(query.at, total - 1);

  /** 그 칸에서 지금 고른 자리부터 뒤로 처음 맞는 곳을 보인다. */
  function look(side: number, text: string, caseSensitive: boolean) {
    const pane = paneOf(side), from = pane.state.selection.main.from;
    lastText = text; go.current = text !== "";
    setQuery({ side, text, caseSensitive, at: Math.max(0, findInText(pane.state.doc.toString(), text, caseSensitive).matches.findIndex((match) => match.from >= from)) });
  }
  function step(to: 1 | -1) { if (total) { go.current = true; setQuery({ ...query, at: (at + to + total) % total }); } }
  function close() {
    if (closing.current) return;
    closing.current = true;
    bundle.showFound(view, [], -1, false);
    view.focus();
    void exitMenu(bar.current).then(() => { if (closing.current) onClosed(); });
  }

  // 다시 찾을 때는 화면을 옮기지 않는다.
  useEffect(() => onRenew(renew), [onRenew]);
  useLayoutEffect(() => { if (!closing.current) bundle.showFound(view, matches, at, go.current); go.current = false; }, [bundle, view, matches, at]);
  // 바뀐 말이 칸에 들어간 뒤에 전체를 고른다.
  useLayoutEffect(() => { if (select.current) { select.current = false; input.current?.focus(); input.current?.select(); } });
  useLayoutEffect(() => {
    if (ticket === 1 || closing.current) enterMenu(bar.current);
    closing.current = false; select.current = true;
    if (bar.current!.contains(document.activeElement)) { setQuery({ ...query }); return; }
    const at = many ? panes().findIndex((pane) => pane.dom.contains(document.activeElement)) : -1, side = at < 0 ? HOME : at;
    look(side, pickedIn(paneOf(side)) || text, caseSensitive);
  }, [ticket]);

  const latest = useRef({ step, close });
  latest.current = { step, close };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || !bar.current?.closest("[data-window]")?.contains(event.target as Node)) return;
      const again = event.key === "F3" || ((event.ctrlKey || event.metaKey) && !event.altKey && letterOf(event) === "g");
      if (!again && event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation();
      if (again) latest.current.step(event.shiftKey ? -1 : 1); else latest.current.close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const none = text !== "" && total === 0, where = `${many ? names[side] : "비교"}에서 찾기`;
  return <div ref={bar} className="note-find material-menu" role="search" aria-label={where} data-none={none ? "" : undefined}
    onMouseDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); input.current?.focus(); } }}>
    <Search className="note-find-icon" aria-hidden="true" />
    <input ref={input} type="text" value={text} placeholder={where} aria-label="찾을 말" autoComplete="off" spellCheck={false} enterKeyHint="search" maxLength={200}
      onChange={(event) => look(side, event.target.value, caseSensitive)}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); step(event.shiftKey ? -1 : 1); } }} />
    <span className="note-find-count" role="status">{total ? <><span aria-hidden="true">{at + 1}/{total}{capped ? "+" : ""}</span><span className="sr-only">{total}{capped ? "개 넘게" : "개"} 중 {at + 1}번째</span></> : none ? "결과 없음" : ""}</span>
    <FindButton icon={CaseSensitive} label="대소문자 구분" pressed={caseSensitive} className="note-find-case" onClick={() => look(side, text, !caseSensitive)} />
    <span className="note-find-sep" aria-hidden="true" />
    <FindButton icon={ChevronUp} label="이전 결과" keys="Shift+Enter" disabled={!total} onClick={() => step(-1)} />
    <FindButton icon={ChevronDown} label="다음 결과" keys="Enter" disabled={!total} onClick={() => step(1)} />
    <FindButton icon={X} label="찾기 닫기" keys="Esc" onClick={close} />
  </div>;
}
