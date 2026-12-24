// Small shared helpers for the diff viewers.
import { ChangeSet, type StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { compareTexts, type DiffFragment, type TextDiffType } from '../../core/index';

/** DiffUtil.getDiffType for an inner fragment */
export function innerType(f: DiffFragment): TextDiffType {
  const empty1 = f.startOffset1 === f.endOffset1;
  const empty2 = f.startOffset2 === f.endOffset2;
  return empty1 ? 'INSERTED' : empty2 ? 'DELETED' : 'MODIFIED';
}

let modifierListenerInstalled = false;

/** Tracks Ctrl/Cmd on <html> (class idd-mod-down) so gutter operations can show their "append" variant. */
export function installModifierListener(): void {
  if (modifierListenerInstalled || typeof window === 'undefined') return;
  modifierListenerInstalled = true;
  const update = (e: KeyboardEvent | MouseEvent) =>
    document.documentElement.classList.toggle('idd-mod-down', e.ctrlKey || e.metaKey);
  window.addEventListener('keydown', update, true);
  window.addEventListener('keyup', update, true);
  window.addEventListener('mousemove', update, true);
  window.addEventListener('blur', () => document.documentElement.classList.remove('idd-mod-down'));
}

type Edit = { from: number; to: number; insert: string };

/** Relay: 앞글을 뒷글로 바꾸는 변경들. 달라진 줄만 바꿔야 그 사이의 읽던 자리와 펼친 자리가 남는다. */
export function lineChanges(before: string, after: string): Edit[] {
  if (before === after) return [];
  try {
    const found = compareTexts(before, after, { ignorePolicy: 'DEFAULT', highlightPolicy: 'BY_LINE' }).map((f) => ({
      from: f.startOffset1,
      to: f.endOffset1,
      insert: after.slice(f.startOffset2, f.endOffset2),
    }));
    let at = 0;
    let made = '';
    for (const edit of found) {
      made += before.slice(at, edit.from) + edit.insert;
      at = edit.to;
    }
    // 마지막 줄에 줄바꿈이 없으면 줄 단위의 자리가 어긋날 수 있다. 맞을 때만 쓴다.
    if (made + before.slice(at) === after) return found;
  } catch {
    // 너무 커서 줄로 견줄 수 없으면 아래처럼 가운데를 통째로 바꾼다.
  }
  return middleChange(before, after);
}

/** 앞뒤로 같은 곳을 빼고 달라진 가운데만 바꾸는 변경 */
function middleChange(before: string, after: string): Edit[] {
  let from = 0, endB = before.length, endA = after.length;
  while (from < endB && from < endA && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  while (endB > from && endA > from && before.charCodeAt(endB - 1) === after.charCodeAt(endA - 1)) { endB--; endA--; }
  return [{ from, to: endB, insert: after.slice(from, endA) }];
}

/**
 * Relay: 보던 자리를 기억해 두고, 글과 접힌 줄을 모두 바꾼 뒤에 부르면 맨 윗줄을 그 자리에 되돌린다. CodeMirror도 스스로 붙잡아 주지만
 * 화면을 재기 전에 글과 접힌 줄을 나눠 바꾸면 기준이 어긋난다. 맨 위를 보고 있었으면 위에 끼운 줄이 보이게 맨 위에 둔다.
 */
export function keepPlace(view: EditorView): (edits: Edit[]) => void {
  const place = view.scrollSnapshot();
  const top = view.scrollDOM.scrollTop < 1;
  const length = view.state.doc.length;
  return (edits) => {
    const effect: StateEffect<unknown> | undefined = top ? place : place.map(ChangeSet.of(edits, length));
    if (effect) view.dispatch({ effects: effect });
    view.lineBlockAtHeight(0); // 바로 재어 옮긴다
  };
}
