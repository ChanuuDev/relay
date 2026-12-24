// Public option/handle types (see docs/CONTRACT.md).
import type { Extension } from '@codemirror/state';
import type { HighlightPolicy, IgnorePolicy, LineFragment } from '../core/index';

export interface DiffViewerOptions {
  original: string;
  modified: string;
  /** CodeMirror language support, e.g. php() from @codemirror/lang-php */
  language?: Extension;
  /** header above each pane (file name / revision) */
  originalTitle?: string;
  modifiedTitle?: string;
  /** default 'side-by-side' */
  mode?: 'side-by-side' | 'unified';
  /** IntelliJ New UI Islands Dark / Light; default 'dark' */
  theme?: 'dark' | 'light';
  ignorePolicy?: IgnorePolicy;
  highlightPolicy?: HighlightPolicy;
  /** default: original read-only, modified editable */
  readOnly?: boolean | { original?: boolean; modified?: boolean };
  /** default true */
  collapseUnchanged?: boolean;
  /** default 4 (IntelliJ default) */
  contextLines?: number;
  /** default true */
  syncScroll?: boolean;
  /** default true */
  showToolbar?: boolean;
  /** extra CodeMirror extensions for both editors */
  extensions?: Extension[];
  /** Relay: 칸마다 다른 확장(0 = 왼쪽, 1 = 오른쪽, 'unified' = 통합 보기). 보기를 바꿀 때마다 다시 부른다. */
  sideExtensions?: (side: 0 | 1 | 'unified') => Extension[];
  /** Relay: 도구 줄을 감춰도 정할 수 있게 밖으로 뺀 모양 설정 */
  softWraps?: boolean;
  showWhitespaces?: boolean;
  showLineNumbers?: boolean;
}

export interface DiffViewer {
  getOriginal(): string;
  getModified(): string;
  setOriginal(text: string): void;
  setModified(text: string): void;
  /** Relay: 두 글을 한 번에 바꾼다. 보던 자리는 그대로 둔다. */
  setTexts(original: string, modified: string): void;
  setOptions(options: Partial<DiffViewerOptions>): void;
  onDidChange(cb: (modified: string) => void): () => void;
  onDidUpdateDiff(cb: (changes: LineFragment[]) => void): () => void;
  getChanges(): LineFragment[];
  /** Relay: 옮길 변경이 없으면 false */
  goToNextChange(): boolean;
  goToPreviousChange(): boolean;
  /** Relay: index번째 변경으로 간다. 음수면 뒤에서 센다. focus가 false면 초점은 그대로 둔다. */
  goToChange(index: number, focus?: boolean): boolean;
  /** Relay: 캐럿이 든 변경. 변경이 아닌 줄에 있으면 null */
  getChange(): LineFragment | null;
  layout(): void;
  dispose(): void;
}
