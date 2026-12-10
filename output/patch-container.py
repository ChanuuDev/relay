import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/web/components/apps/markdown/nodes.ts')
P.rep('''// ── 원문 인라인 HTML ─────────────────────────────────────────''', '''// ── HTML로 감싼 Markdown: <div align="center"> (빈 줄) … (빈 줄) </div> ──
// README에서 흔한 모양이다. GitHub은 빈 줄 뒤의 안쪽을 Markdown으로 읽고 바깥 태그의 정렬을 따른다.

const CONTAINER_TAGS = "div|center|section|article|aside|header|footer|figure|p";

/** 여는 태그가 제 줄에 홀로 있고 바로 빈 줄이 오며, 짝이 맞는 닫는 태그가 제 줄에 홀로 있을 때만 감싼 블록으로 읽는다. */
function readContainer(src: string) {
  const open = new RegExp(`^ {0,3}(<(${CONTAINER_TAGS})(\\s[^>]*)?>)[ \\t]*\\n[ \\t]*\\n`, "i").exec(src);
  if (!open) return null;
  const tag = open[2]!.toLowerCase();
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>|</${tag}\\s*>`, "gi");
  pattern.lastIndex = open[0].length;
  let depth = 1;
  for (let match = pattern.exec(src); match; match = pattern.exec(src)) {
    depth += match[0][1] === "/" ? -1 : 1;
    if (depth !== 0) continue;
    const lineStart = src.lastIndexOf("\n", match.index - 1) + 1;
    const lineEnd = src.indexOf("\n", pattern.lastIndex);
    const line = src.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (line.trim() !== match[0].trim()) return null;
    return { raw: lineEnd === -1 ? src : src.slice(0, lineEnd + 1), tag, opening: open[1]!, inner: src.slice(open[0].length, lineStart) };
  }
  return null;
}

class ContainerView implements NodeView {
  dom = document.createElement("div");
  contentDOM = document.createElement("div");
  private label = document.createElement("span");
  constructor(private node: ProseNode, private context: MarkdownContext, editable: boolean) {
    this.dom.className = "md-container";
    this.contentDOM.className = "md-container-body";
    this.label.className = "md-container-label";
    this.label.contentEditable = "false";
    if (editable) this.dom.append(this.label);
    this.dom.append(this.contentDOM);
    this.paint();
  }
  /** 바깥 태그의 허용한 속성(정렬·방향·언어)만 옮긴다. */
  private paint() {
    const opening = String(this.node.attrs.opening ?? "<div>");
    const tag = String(this.node.attrs.tag ?? "div");
    const element = renderSafeHtml(`${opening}</${tag}>`, this.context).firstElementChild;
    for (const name of ["align", "dir", "lang", "title"]) {
      const value = element?.getAttribute(name) ?? (tag === "center" && name === "align" ? "center" : null);
      if (value) this.contentDOM.setAttribute(name, value); else this.contentDOM.removeAttribute(name);
    }
    this.label.textContent = opening;
  }
  update(node: ProseNode) { if (node.type !== this.node.type) return false; this.node = node; this.paint(); return true; }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) { return mutation.type !== "selection" && !this.contentDOM.contains(mutation.target); }
}

export const HtmlContainer = TiptapNode.create<{ context: MarkdownContext }>({
  name: "htmlContainer",
  group: "block",
  content: "block+",
  defining: true,
  addOptions() { return { context: {} }; },
  addAttributes() { return { opening: { default: "<div>" }, tag: { default: "div" } }; },
  parseHTML() { return [{ tag: "div[data-html-container]" }]; },
  renderHTML({ node }) { return ["div", { "data-html-container": node.attrs.tag }, 0]; },
  markdownTokenName: "htmlContainer",
  markdownTokenizer: {
    name: "htmlContainer",
    level: "block",
    start: (src: string) => { const match = new RegExp(`^ {0,3}<(?:${CONTAINER_TAGS})[\\s>]`, "im").exec(src); return match ? match.index : -1; },
    tokenize: (src: string, _tokens: MarkdownToken[], helpers: MarkdownLexerConfiguration) => {
      const found = readContainer(src);
      return found ? { type: "htmlContainer", raw: found.raw, tag: found.tag, opening: found.opening, tokens: helpers.blockTokens(`${found.inner.trim()}\n`) } : undefined;
    },
  },
  parseMarkdown: (token: Token, helpers) => {
    const content = helpers.parseBlockChildren!((token.tokens ?? []) as never);
    return { type: "htmlContainer", attrs: { opening: token.opening, tag: token.tag }, content: content.length ? content : [{ type: "paragraph" }] };
  },
  renderMarkdown: (node, helpers) => {
    const body = (node.content ?? []).map((child, index) => helpers.renderChild?.(child, index) ?? helpers.renderChildren([child])).join("\n\n");
    return `${node.attrs?.opening ?? "<div>"}\n\n${body}\n\n</${node.attrs?.tag ?? "div"}>`;
  },
  addNodeView() {
    const context = this.options.context;
    return ({ node, editor }) => new ContainerView(node, context, editor.isEditable);
  },
});

// ── 원문 인라인 HTML ─────────────────────────────────────────''')
P.save()
P = Patch('src/web/components/apps/markdown/index.ts')
P.rep('''  Alert, Emoji, FootnoteDefinition, FootnoteReference, Highlight, HtmlInline,''', '''  Alert, Emoji, FootnoteDefinition, FootnoteReference, Highlight, HtmlContainer, HtmlInline,''')
P.rep('''    HtmlBlock.configure({ context }),''', '''    HtmlBlock.configure({ context }),
    HtmlContainer.configure({ context }),''')
P.save()
P = Patch('src/web/styles.css')
P.rep('''/* 인라인 수식: 누르면 그 자리에서 TeX을 고친다 */''', '''/* HTML로 감싼 Markdown(<div align="center"> …): 안쪽은 바깥 태그의 정렬을 따르고, 편집할 때만 태그를 작게 보인다 */
.md-container { position: relative; margin: .9em 0; }
.md-container-body > :first-child { margin-top: 0; }
.md-container-body > * + * { margin-top: .55em; }
.md-container-label { position: absolute; top: -9px; left: 8px; padding: 0 6px; border-radius: 4px; background: var(--background); font-family: var(--font-mono); font-size: 10px;
  line-height: 16px; color: var(--muted-foreground); opacity: 0; transition: opacity .15s ease-out; pointer-events: none; }
.ProseMirror[contenteditable="true"] .md-container { border-radius: 8px; box-shadow: 0 0 0 1px transparent; transition: box-shadow .15s ease-out; }
.ProseMirror[contenteditable="true"] .md-container:hover { box-shadow: 0 0 0 1px var(--border); }
.ProseMirror[contenteditable="true"] .md-container:hover .md-container-label { opacity: 1; }

/* 인라인 수식: 누르면 그 자리에서 TeX을 고친다 */''')
P.save()
