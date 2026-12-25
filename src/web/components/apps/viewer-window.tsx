import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  AArrowDown, AArrowUp, ChevronLeft, ChevronRight, Copy, FileDiff, FilePen, FileWarning, FolderOpen, Images, LoaderCircle, Pencil, Save, SquareArrowOutUpRight, WrapText, X,
} from "lucide-react";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { useFileChange, useSeen } from "./git-links";
import { SketchButton } from "./sketch";
import { documentPaper } from "../../lib/sketch-document";
import { PdfFile } from "./note-file-view";
import { ImageView } from "./image-view";
import { markdownExtensions } from "./markdown";
import { joinPath } from "./markdown/sanitize";
import { guardClose, useDesktop } from "../../lib/desktop-store";
import {
  barePath, codeLanguage, contentUrl, systemLinked, encodeText, ENCODING_LABELS, extensionOf, formatDate, formatSize, openOnSystem, readTextFile, SaveError, saveTextFile, type FileEntry, type TextEncoding,
} from "../../lib/files";
import { renderCode } from "../../lib/highlight";
import { holdReload } from "../../lib/hold";
import { guardLeave, useViewer, type ViewerDoc } from "../../lib/viewer";
import { TextTools, ViewerPanels } from "../../mobile/screens/small-apps";
import { Floating, MobileOnly, PanelSlot, useMobileApp } from "../../mobile/slots";

/** 서식 보기로 그리는 Markdown 상한. 더 크면 원문으로만 보인다. */
const RICH_MAX_CHARS = 1_000_000;
const FONT_STEPS = [11, 12, 13, 14, 16, 18, 20, 24];
type Notice = { text: string; tone: "info" | "error"; id: number };

/** 파일 탐색기에서 두 번 누른 그림·글을 여는 창. 그림은 확대·회전·이전/다음, 글은 서식(Markdown)·원문·줄 바꿈·글자 크기. */
export function ViewerWindow() {
  const doc = useViewer((state) => state.doc);
  const siblings = useViewer((state) => state.siblings);
  const isOpen = useDesktop((state) => state.windows.viewer.open);
  const focused = useDesktop((state) => state.focused === "viewer");
  const [notice, setNotice] = useState<Notice | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const mobile = useMobileApp() !== null;
  const at = doc ? siblings.findIndex((item) => item.path === doc.path) : -1;
  const compare = useFileChange(doc?.path ?? null, useSeen("viewer"));
  const say = (text: string, tone: Notice["tone"] = "info") => setNotice({ text, tone, id: Date.now() });
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice((now) => (now?.id === notice.id ? null : now)), 3200);
    return () => clearTimeout(timer);
  }, [notice]);
  // 앞에 있는 창이면 본문에 초점을 둬 화살표·확대 키가 바로 먹는다.
  useEffect(() => {
    if (!focused || !isOpen) return;
    const frame = requestAnimationFrame(() => { if (!document.activeElement?.closest(".window[data-window=viewer] input, .window[data-window=viewer] button, .window[data-window=viewer] textarea")) bodyRef.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [focused, isOpen, doc?.path]);

  async function system(target: string, action: "open" | "reveal") {
    try {
      const done = await openOnSystem(target, action);
      say(done === "reveal" ? "탐색기에서 보여 줍니다." : "기본 앱으로 엽니다.");
    } catch (error) { say(error instanceof Error ? error.message : "열지 못했습니다.", "error"); }
  }
  const nav = doc && siblings.length > 1 ? <div className="viewer-nav" role="group" aria-label="이전·다음">
    <Button type="button" variant="ghost" size="icon-sm" aria-label="이전 파일" title="이전 파일 (←)" disabled={at <= 0} onClick={() => useViewer.getState().step(-1)}><ChevronLeft aria-hidden="true" /></Button>
    <span className="viewer-count" aria-live="polite">{at + 1} / {siblings.length}</span>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="다음 파일" title="다음 파일 (→)" disabled={at < 0 || at >= siblings.length - 1} onClick={() => useViewer.getState().step(1)}><ChevronRight aria-hidden="true" /></Button>
  </div> : null;
  const systemTools = doc && !mobile && systemLinked(doc.path) ? <>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="기본 앱으로 열기" title="기본 앱으로 열기" onClick={() => void system(doc.path, "open")}><SquareArrowOutUpRight aria-hidden="true" /></Button>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="탐색기에서 보기" title="탐색기에서 보기" onClick={() => void system(doc.path, "reveal")}><FolderOpen aria-hidden="true" /></Button>
  </> : null;

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    // 제목 표시줄의 도구에서 누른 키도 여기로 온다. 모바일의 패널은 빼는데, 거기서 누른 Esc는 패널을 닫는 것이지 문서를 닫는 것이 아니다.
    if ((event.target as HTMLElement).closest(".m-slot, input, textarea, [contenteditable=true]")) return;
    if (event.key === "Escape") { event.preventDefault(); useDesktop.getState().close("viewer"); return; }
    if (event.key === "ArrowLeft" || event.key === "PageUp") { event.preventDefault(); useViewer.getState().step(-1); return; }
    if (event.key === "ArrowRight" || event.key === "PageDown") { event.preventDefault(); useViewer.getState().step(1); }
  }

  return <Window id="viewer" bodyClassName="viewer-body" header={
    <WindowTitleBar id="viewer" icons={<>{compare && !mobile && <Button type="button" variant="ghost" size="icon-sm" className="git-link" aria-label="변경 보기" title="변경 보기" onClick={compare}><FileDiff aria-hidden="true" /></Button>}{systemTools}</>} title={doc ? doc.name : undefined} right={<div className="viewer-tools" role="group" aria-label="보기 도구" id="viewer-tools" />}>
      {nav}
    </WindowTitleBar>}>
    <MobileOnly><ViewerPanels doc={doc} siblings={siblings} onCompare={compare} onSystem={(action) => doc && void system(doc.path, action)}
      onCopy={(value) => void navigator.clipboard.writeText(value).then(() => say("경로를 복사했습니다."), () => say("클립보드에 복사하지 못했습니다.", "error"))}
      facts={doc ? [["종류", doc.kind === "image" ? "그림" : doc.kind === "pdf" ? "PDF" : codeLanguage(doc.name)?.label ?? "글"], ["크기", doc.size !== null ? formatSize(doc.size) : "알 수 없음"], ["고친 때", formatDate(doc.modified) || "알 수 없음"]] : []} /></MobileOnly>
    <div ref={bodyRef} className="viewer-stage" tabIndex={0} aria-label={doc ? `${doc.name} 내용` : "뷰어"} onKeyDown={onKey} data-kind={doc?.kind ?? "empty"}>
      {!doc
        ? <div className="viewer-empty"><Images aria-hidden="true" /><strong>열린 파일이 없습니다</strong><span>파일 탐색기에서 그림·PDF·글·소스 코드 파일을 {mobile ? "누르면" : "두 번 누르면"} 여기에 열립니다.</span>
          {mobile && <Button type="button" onClick={() => useDesktop.getState().open("files")}><FolderOpen aria-hidden="true" />파일 탐색기 열기</Button>}</div>
        : doc.kind === "image"
          ? <ImageFile key={doc.path} doc={doc} say={say} />
          : doc.kind === "pdf" ? <PdfFile key={doc.path} name={doc.name} file={doc} bar={(buttons) => <Tools>{buttons}</Tools>} />
          : <TextView key={doc.path} doc={doc} say={say} />}
    </div>
    {notice && <Floating><div className="files-toast material-toast" role={notice.tone === "error" ? "alert" : "status"} data-tone={notice.tone}><span>{notice.text}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="알림 닫기" onClick={() => setNotice(null)}><X aria-hidden="true" /></Button></div></Floating>}
  </Window>;
}

/** 제목 표시줄 오른쪽 도구 자리에 보기별 도구를 그린다. */
function Tools({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHost(document.getElementById("viewer-tools")); }, []);
  return host ? createPortal(children, host) : null;
}

/** 디스크의 그림 한 장. 확대·회전은 메모 창과 같이 쓰는 ImageView가 맡고, 여기서는 도구 자리와 파일 정보만 잇는다. */
function ImageFile({ doc, say }: { doc: ViewerDoc; say: (text: string, tone?: "info" | "error") => void }) {
  return <ImageView src={contentUrl(doc.path)} name={doc.name} side={barePath(doc.path)}
    meta={[doc.size !== null ? formatSize(doc.size) : "", doc.modified ? formatDate(doc.modified) : ""].filter(Boolean).join(" · ")}
    toolbar={(buttons) => <Tools>{buttons}</Tools>}
    broken={systemLinked(doc.path) && <Button type="button" size="sm" variant="secondary" onClick={() => void openOnSystem(doc.path, "open").then(() => say("기본 앱으로 엽니다.")).catch(() => say("열지 못했습니다.", "error"))}><SquareArrowOutUpRight aria-hidden="true" />기본 앱으로 열기</Button>} />;
}

type TextState = {
  status: "loading" | "ready" | "binary" | "error"; text?: string; truncated?: boolean; message?: string;
  encoding?: TextEncoding; exact?: boolean; modified?: string | null; size?: number;
};
type TextMode = "rich" | "source";
type Ask = { kind: "discard"; proceed: () => void } | { kind: "conflict" } | null;

function TextView({ doc, say }: { doc: ViewerDoc; say: (text: string, tone?: "info" | "error") => void }) {
  const mobile = useMobileApp() !== null, client = useQueryClient();
  const content = useRef<HTMLDivElement>(null);
  const markdown = extensionOf(doc.name) === "md" || extensionOf(doc.name) === "markdown";
  const language = codeLanguage(doc.name);
  const [state, setState] = useState<TextState>({ status: "loading" });
  const [mode, setMode] = useState<TextMode>(markdown ? "rich" : "source");
  const [wrap, setWrap] = useState(true);
  const [fontAt, setFontAt] = useState(2);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState<Ask>(null);
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    readTextFile(doc.path, controller.signal)
      .then(({ decoded, truncated, modified }) => setState(decoded === null ? { status: "binary" }
        : { status: "ready", text: decoded.text, truncated, encoding: decoded.encoding, exact: decoded.exact, modified }))
      .catch((error: unknown) => { if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : "읽지 못했습니다." }); });
    return () => controller.abort();
  }, [doc.path, doc.modified]);
  const text = state.status === "ready" ? state.text ?? "" : "";
  // 입력칸(textarea)은 줄 끝을 LF로만 다루므로, 원래 CRLF였던 파일은 저장할 때 CRLF로 되돌린다.
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const original = useMemo(() => text.replace(/\r\n?/g, "\n"), [text]);
  const dirty = editing && draft !== original;
  const editable = state.status === "ready" && !state.truncated && Boolean(state.exact);
  const counted = useDeferredValue(editing ? draft : text);
  const richAllowed = markdown && text.length <= RICH_MAX_CHARS && !editing;
  const effective: TextMode = richAllowed && mode === "rich" ? "rich" : "source";
  const stats = useMemo(() => (state.status === "ready" ? { lines: counted.length ? counted.split("\n").length : 0, chars: counted.length } : null), [state.status, counted]);

  // 고친 글을 저장하지 않았으면 다른 파일로 넘어가거나 창을 닫기 전에 묻는다.
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  useEffect(() => {
    const guard = (proceed: () => void) => { if (!dirtyRef.current) return false; setAsk({ kind: "discard", proceed }); return true; };
    const unload = (event: BeforeUnloadEvent) => { if (dirtyRef.current) event.preventDefault(); };
    const offLeave = guardLeave(guard), offClose = guardClose("viewer", guard), offHold = holdReload(() => dirtyRef.current && "저장하지 않은 파일이 있습니다");
    window.addEventListener("beforeunload", unload);
    return () => { offLeave(); offClose(); offHold(); window.removeEventListener("beforeunload", unload); };
  }, []);

  async function copyAll() {
    try { await navigator.clipboard.writeText(editing ? draft : text); say("내용을 복사했습니다."); }
    catch { say("클립보드에 복사하지 못했습니다.", "error"); }
  }
  function startEditing() { setDraft(original); setEditing(true); }
  function stopEditing() {
    if (dirty) setAsk({ kind: "discard", proceed: () => setEditing(false) });
    else setEditing(false);
  }
  async function save(overwrite = false) {
    if (!editing || saving || state.status !== "ready" || !state.encoding) return;
    const written = eol === "\r\n" ? draft.replace(/\n/g, "\r\n") : draft;
    let bytes: Uint8Array;
    try { bytes = encodeText(written, state.encoding); }
    catch (error) { say(error instanceof Error ? error.message : "저장할 수 없는 글자가 있습니다.", "error"); return; }
    setSaving(true);
    try {
      const result = await saveTextFile(doc.path, bytes, overwrite ? null : state.modified ?? null);
      setState((now) => ({ ...now, text: written, modified: result.modified, size: result.size }));
      void client.invalidateQueries({ queryKey: ["git", "status"] });
      say("저장했습니다.");
    } catch (error) {
      if (error instanceof SaveError && error.code === "FILE_CHANGED") setAsk({ kind: "conflict" });
      else say(error instanceof Error ? error.message : "저장하지 못했습니다.", "error");
    } finally { setSaving(false); }
  }
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (editing && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") { event.preventDefault(); void save(); }
  }
  const editTitle = editable ? (editing ? "편집 끝내기" : "편집") : state.truncated ? "파일이 커서(8MB 넘음) 편집할 수 없습니다" : "인코딩을 정확히 읽지 못해 편집할 수 없습니다";
  // 저장한 뒤에는 서버가 돌려준 크기·수정 시각을 보인다.
  const size = state.size ?? doc.size;
  const modified = state.size !== undefined ? state.modified ?? null : doc.modified;
  return <>
    <Tools>
      <SketchButton name={doc.name} disabled={state.status !== "ready"} background={() => documentPaper(content.current!)} />
      {markdown && <div className="files-segment" role="radiogroup" aria-label="보기 방식">
        <button type="button" role="radio" aria-checked={effective === "rich"} disabled={!richAllowed} data-tooltip={editing ? "편집 중에는 원문으로 봅니다" : richAllowed ? "서식 보기" : "파일이 너무 커서 원문으로만 봅니다"} onClick={() => setMode("rich")}>서식</button>
        <button type="button" role="radio" aria-checked={effective === "source"} data-tooltip="원문 보기" onClick={() => setMode("source")}>원문</button>
      </div>}
      {!mobile && <>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="줄 바꿈" title="줄 바꿈" aria-pressed={wrap} disabled={effective === "rich"} onClick={() => setWrap((now) => !now)}><WrapText aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="글자 작게" title="글자 작게" disabled={fontAt <= 0} onClick={() => setFontAt((now) => Math.max(0, now - 1))}><AArrowDown aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="글자 크게" title="글자 크게" disabled={fontAt >= FONT_STEPS.length - 1} onClick={() => setFontAt((now) => Math.min(FONT_STEPS.length - 1, now + 1))}><AArrowUp aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="내용 복사" title="내용 복사" disabled={state.status !== "ready"} onClick={() => void copyAll()}><Copy aria-hidden="true" /></Button>
        <span className="viewer-tools-gap" aria-hidden="true" /></>}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="편집" title={editTitle} aria-pressed={editing} disabled={!editable} onClick={() => (editing ? stopEditing() : startEditing())}><Pencil aria-hidden="true" /></Button>
      {editing && <Button type="button" variant="ghost" size="icon-sm" className="viewer-save" aria-label="저장" title="저장 (Ctrl+S)" disabled={!dirty || saving} data-dirty={dirty ? "" : undefined}
        onClick={() => void save()}>{saving ? <LoaderCircle aria-hidden="true" className="viewer-spin" /> : <Save aria-hidden="true" />}</Button>}
    </Tools>
    {mobile && <PanelSlot side="right"><TextTools wrap={wrap} wrappable={effective !== "rich"} onWrap={() => setWrap((now) => !now)} smaller={fontAt > 0} larger={fontAt < FONT_STEPS.length - 1}
      onSize={(step) => setFontAt((now) => Math.min(FONT_STEPS.length - 1, Math.max(0, now + step)))} onCopy={state.status === "ready" ? () => void copyAll() : undefined} /></PanelSlot>}
    <div ref={content} className="viewer-document" data-mode={effective} data-editing={editing ? "" : undefined} style={{ ["--viewer-font" as string]: `${FONT_STEPS[fontAt]}px` }} onKeyDown={onKey}>
      {state.status === "loading" ? <div className="viewer-empty" role="status"><LoaderCircle aria-hidden="true" className="viewer-spin" /><span>불러오는 중…</span></div>
        : state.status === "binary" ? <div className="viewer-empty" role="alert"><FileWarning aria-hidden="true" /><strong>글자로 읽을 수 없는 파일입니다</strong><span>이진 파일이거나 알 수 없는 인코딩입니다.</span></div>
          : state.status === "error" ? <div className="viewer-empty" role="alert"><FileWarning aria-hidden="true" /><strong>파일을 열 수 없습니다</strong><span>{state.message}</span></div>
            : editing ? <EditView value={draft} onChange={setDraft} language={language?.language ?? "plaintext"} wrap={wrap} />
              : effective === "rich" ? <MarkdownView text={text} path={doc.path} />
                : language ? <CodeView text={text} language={language.language} wrap={wrap} />
                  : <pre className="viewer-source" data-wrap={wrap ? "" : undefined}>{text}</pre>}
      {state.status === "ready" && state.truncated && <p className="viewer-truncated" role="status">파일이 커서 앞 8MB까지만 보입니다.</p>}
    </div>
    <footer className="viewer-status" aria-live="polite">
      <span>{editing && <span className="viewer-editing" data-dirty={dirty ? "" : undefined}>{dirty ? "수정됨" : "편집 중"}</span>}{language ? `${language.label} · ` : ""}{stats ? `줄 ${stats.lines.toLocaleString("ko-KR")} · 글자 ${stats.chars.toLocaleString("ko-KR")}` : state.status === "loading" ? "불러오는 중…" : "읽을 수 없음"}{editing && state.encoding ? ` · ${ENCODING_LABELS[state.encoding]} · ${eol === "\r\n" ? "CRLF" : "LF"}` : ""}{size !== null ? ` · ${formatSize(size)}` : ""}{modified ? ` · ${formatDate(modified)}` : ""}</span>
      <span className="viewer-status-side" data-tooltip={barePath(doc.path)}>{barePath(doc.path)}</span>
    </footer>
    <ConfirmDialog open={ask !== null} icon={<FilePen />}
      title={ask?.kind === "conflict" ? "다른 곳에서 파일이 바뀌었습니다" : "저장하지 않은 변경 사항이 있습니다"}
      description={ask?.kind === "conflict" ? `‘${doc.name}’을(를) 연 뒤에 다른 프로그램이 고쳤습니다. 덮어쓰면 그 변경은 사라집니다.` : `‘${doc.name}’에서 고친 내용을 버리면 되돌릴 수 없습니다.`}
      confirmLabel={ask?.kind === "conflict" ? "덮어쓰기" : "버리기"}
      onConfirm={() => { if (ask?.kind === "conflict") void save(true); else if (ask) { dirtyRef.current = false; setEditing(false); ask.proceed(); } }}
      onClose={() => setAsk(null)}
      onCloseFocus={() => (document.querySelector<HTMLElement>(".window[data-window=viewer] .viewer-input") ?? document.querySelector<HTMLElement>(".window[data-window=viewer] .viewer-stage"))?.focus({ preventScroll: true })} />
  </>;
}

/** 편집: 구문 색을 입힌 코드(아래) 위에 글자가 투명한 입력칸(위)을 같은 글꼴·여백으로 겹친다. 둘은 같은 grid 칸에 놓여 높이를 함께 정한다. */
function EditView({ value, onChange, language, wrap }: { value: string; onChange: (value: string) => void; language: string; wrap: boolean }) {
  const deferred = useDeferredValue(value);
  const rendered = useMemo(() => renderCode(deferred, language), [deferred, language]);
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // 탭 문자를 넣는다. execCommand로 넣어야 되돌리기(Ctrl+Z)에 남는다.
      event.preventDefault();
      if (!document.execCommand("insertText", false, "\t")) {
        const area = event.currentTarget, at = area.selectionStart;
        onChange(`${area.value.slice(0, at)}\t${area.value.slice(area.selectionEnd)}`);
        requestAnimationFrame(() => area.setSelectionRange(at + 1, at + 1));
      }
    } else if (event.key === "Escape") {
      // 입력칸에서 빠져나온다. 한 번 더 누르면 뷰어의 Esc(닫기)가 된다.
      event.preventDefault();
      event.currentTarget.closest<HTMLElement>(".viewer-stage")?.focus({ preventScroll: true });
    }
  }
  return <div className="viewer-edit" data-wrap={wrap ? "" : undefined} style={{ ["--gutter" as string]: `${Math.max(2, String(rendered.lines).length)}ch` }}>
    <pre className="viewer-source viewer-code" aria-hidden="true" data-language={language} data-wrap={wrap ? "" : undefined} data-plain={rendered.highlighted ? undefined : ""}
      dangerouslySetInnerHTML={{ __html: rendered.html }} />
    <textarea className="viewer-input" aria-label="내용 편집" value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={onKey} wrap={wrap ? "soft" : "off"}
      spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off" autoFocus />
  </div>;
}

/** 소스 코드: 줄 번호와 구문 강조. 줄마다 `.viewer-line` 하나이고 번호 자리는 줄 수의 자릿수만큼이다. */
function CodeView({ text, language, wrap }: { text: string; language: string; wrap: boolean }) {
  const rendered = useMemo(() => renderCode(text, language), [text, language]);
  return <pre className="viewer-source viewer-code" data-language={language} data-wrap={wrap ? "" : undefined} data-plain={rendered.highlighted ? undefined : ""}
    style={{ ["--gutter" as string]: `${Math.max(2, String(rendered.lines).length)}ch` }} dangerouslySetInnerHTML={{ __html: rendered.html }} />;
}

/** 파일 이름으로 뷰어가 열 수 있는 항목을 만든다(상대 링크로 옆 파일을 열 때). */
const entryOf = (path: string): FileEntry => ({ name: path.split(/[\\/]/).pop() ?? path, path, kind: "file", size: null, modified: null, hidden: false, link: false });

/** Markdown을 메모 창과 같은 서식으로 그린다(읽기 전용 tiptap). GitHub처럼 상대 주소의 그림은 이 파일 옆에서 읽고, 상대 링크는 뷰어로 연다. */
function MarkdownView({ text, path }: { text: string; path: string }) {
  // 편집기마다 새 확장 묶음을 쓴다(문법 규칙이 편집기를 만들 때마다 쌓이지 않게).
  const extensions = useMemo(() => markdownExtensions({
    // 그림은 이 파일 옆의 파일 내용 주소로 바꾸고, 링크는 원래 주소를 두었다가 누를 때 openLink가 푼다.
    resolve: (url, kind) => {
      if (kind === "link") return url;
      const target = joinPath(path, url);
      return target ? contentUrl(target) : null;
    },
    openLink: (url) => {
      const target = joinPath(path, url);
      if (target) useViewer.getState().open(entryOf(target));
    },
  }, ""), [path, text]);
  const editor = useEditor({
    extensions, content: text, contentType: "markdown", editable: false, injectCSS: false, immediatelyRender: true, shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: "note-prose viewer-prose", "aria-label": "본문" } },
  }, [text, extensions]);
  return <EditorContent editor={editor} className="viewer-rich" />;
}
