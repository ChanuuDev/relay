// CodeMirror extensions shared by every diff editor (IntelliJ-like editing defaults + theme).
import { EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  rectangularSelection,
} from '@codemirror/view';
import { bracketMatching, indentOnInput } from '@codemirror/language';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { highlightSelectionMatches } from '@codemirror/search';
import { ideEditorTheme, ideSyntaxHighlighting } from '../theme/editorTheme';

export function baseEditorExtensions(): Extension[] {
  return [
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), // Relay: 찾기는 앱의 막대가 맡는다
    ideEditorTheme,
    ideSyntaxHighlighting,
  ];
}

export function readOnlyExtension(readOnly: boolean): Extension {
  // Relay: 읽기 전용이어도 초점을 받아야 화살표로 읽고 글을 고를 수 있다.
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly), readOnly ? EditorView.contentAttributes.of({ tabindex: '0', 'aria-readonly': 'true' }) : []];
}
