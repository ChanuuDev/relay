// Small shared helpers for the diff viewers.
import type { DiffFragment, TextDiffType } from '../../core/index';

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

/** Relay: 앞뒤로 같은 곳을 빼고 달라진 가운데만 바꾸는 변경. 통합 보기(UnifiedViewer.apply)와 같은 방식이다. */
export function middleChange(before: string, after: string): { from: number; to: number; insert: string }[] {
  if (before === after) return [];
  let from = 0, endB = before.length, endA = after.length;
  while (from < endB && from < endA && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  while (endB > from && endA > from && before.charCodeAt(endB - 1) === after.charCodeAt(endA - 1)) { endB--; endA--; }
  return [{ from, to: endB, insert: after.slice(from, endA) }];
}
