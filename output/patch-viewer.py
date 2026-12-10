import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/web/components/apps/note-extensions.ts')
P.rep('''    const above = $at.parent.type.name !== "codeBlock" && $at.index(-1) > 0 || $at.node(-1).type.name === "doc" || $at.node(-1).canReplaceWith($at.index(-1), $at.index(-1), schema.nodes.paragraph!) && !["listItem", "taskItem"].includes($at.node(-1).type.name);''',
      '''    const container = $at.node(-1);
    const above = !(["listItem", "taskItem"].includes(container.type.name) && $at.index(-1) === 0) && container.canReplaceWith($at.index(-1), $at.index(-1), schema.nodes.paragraph!);''')
P.save()

P = Patch('src/web/components/apps/markdown/index.ts')
P.rep('''import { Marked } from "marked";''', '''import { Marked, type marked } from "marked";''')
P.rep('''    NoteCodeBlock.configure({ context }),''', '''    NoteCodeBlock.configure({ context } as never),''')
P.rep('''    Markdown.configure({ marked: new Marked(), markedOptions: { gfm: true, breaks: true }, indentation: { style: "space", size: 2 } }),''',
      '''    Markdown.configure({ marked: new Marked() as unknown as typeof marked, markedOptions: { gfm: true, breaks: true }, indentation: { style: "space", size: 2 } }),''')
P.save()

P = Patch('src/web/components/apps/viewer-window.tsx')
P.rep('''import { extensions } from "./note-editor";''', '''import { markdownExtensions } from "./markdown";
import { joinPath } from "./markdown/sanitize";''')
P.rep('''              : effective === "rich" ? <MarkdownView text={text} />''', '''              : effective === "rich" ? <MarkdownView text={text} path={doc.path} />''')
P.rep('''/** Markdown을 메모 창과 같은 서식으로 그린다(읽기 전용 tiptap). */
function MarkdownView({ text }: { text: string }) {
  const editor = useEditor({
    extensions, content: text, contentType: "markdown", editable: false, injectCSS: false, immediatelyRender: true, shouldRerenderOnTransaction: false,''', '''/** 파일 이름으로 뷰어가 열 수 있는 항목을 만든다(상대 링크로 옆 파일을 열 때). */
const entryOf = (path: string): FileEntry => ({ name: path.split(/[\\\\/]/).pop() ?? path, path, kind: "file", size: null, modified: null, hidden: false, link: false });

/** Markdown을 메모 창과 같은 서식으로 그린다(읽기 전용 tiptap). GitHub처럼 상대 주소의 그림은 이 파일 옆에서 읽고, 상대 링크는 뷰어로 연다. */
function MarkdownView({ text, path }: { text: string; path: string }) {
  const extensions = useMemo(() => markdownExtensions({
    resolve: (url, kind) => {
      const target = joinPath(path, url);
      return target ? (kind === "image" ? contentUrl(target) : target) : null;
    },
    openLink: (url) => {
      const target = joinPath(path, url);
      if (target) useViewer.getState().open(entryOf(target));
    },
  }, ""), [path]);
  const editor = useEditor({
    extensions, content: text, contentType: "markdown", editable: false, injectCSS: false, immediatelyRender: true, shouldRerenderOnTransaction: false,''')
P.rep('''  }, [text]);''', '''  }, [text, extensions]);''')
P.save()
