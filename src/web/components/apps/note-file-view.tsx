import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { AArrowDown, AArrowUp, Copy, Download, FileCode, FileImage, FileText, FileType, FileWarning, LoaderCircle, Lock, WrapText, ZoomIn, ZoomOut, type LucideIcon } from "lucide-react";
import { Button } from "../ui/button";
import { SketchButton } from "./sketch";
import { documentPaper } from "../../lib/sketch-document";
import { paper } from "../../lib/sketch";
import { isDrawing } from "../../lib/sketch-drawing";
import { ImageView } from "./image-view";
import { loadPdf } from "./files-pdf-preview";
import { codeLanguage, extensionOf, formatSize, readBytes } from "../../lib/files";
import { renderCode } from "../../lib/highlight";
import { MAX_TEXT, blobUrl, downloadFile, readBlob } from "../../lib/note-files";
import { useNoteAlert } from "../../lib/note-images";
import { fileNameOf, useNotes, type Note, type NoteFile } from "../../lib/notes";
import type { NotePassage } from "../../lib/semantic";
import { reduced } from "../../lib/motion";

/** 올린 파일 메모. */
export type FileNote = Note & { file: NoteFile };
type BlobFile = Extract<NoteFile, { blob: string }>;
export const isFileNote = (item: { kind: string } | undefined): item is FileNote => item?.kind === "note" && Boolean((item as Note).file);

const IMAGE_LABELS: Record<string, string> = { "image/png": "PNG 이미지", "image/jpeg": "JPEG 이미지", "image/gif": "GIF 이미지", "image/webp": "WebP 이미지", "image/avif": "AVIF 이미지" };
/** 트리·탭·카드에 보일 아이콘: Markdown 메모, 소스 코드, 그 밖의 글, 그림, PDF. */
export function noteIcon(note: Note): LucideIcon {
  if (!note.file) return FileText;
  if (note.file.format === "image") return FileImage;
  if (note.file.format === "pdf") return FileType;
  return codeLanguage(note.title) ? FileCode : FileText;
}
/** 사람이 읽을 형식 이름. 글 파일은 이름의 확장자로 언어를 알아본다. */
export function fileLabel(note: FileNote): string {
  if (note.file.format === "pdf") return "PDF 문서";
  if (isDrawing(note)) return "도면";
  if (note.file.format === "image") return IMAGE_LABELS[note.file.type] ?? "그림";
  const ext = extensionOf(note.title);
  return codeLanguage(note.title)?.label ?? (ext ? `${ext.toUpperCase()} 파일` : "텍스트 파일");
}

/** 메모에 올린 파일의 내용. 글·소스 코드는 고칠 수 있는 코드 편집기, 그림과 PDF는 읽기 전용 보기다. 파일 이름(메모 제목)은 어느 형식이든 고칠 수 있다. */
export function NoteFileView({ note, passage }: { note: FileNote; passage?: NotePassage }) {
  const { update } = useNotes.getState();
  const Icon = noteIcon(note);
  const readonly = note.file.format !== "text";
  const [busy, setBusy] = useState(false);
  async function download() {
    if (busy) return;
    setBusy(true);
    try { await downloadFile(fileNameOf(note), note.body, note.file); }
    catch (error) { useNoteAlert.getState().say(`내려받지 못했습니다: ${error instanceof Error ? error.message : "알 수 없는 오류입니다."}`); }
    finally { setBusy(false); }
  }
  /** 이름·형식·도구를 한 줄에 놓는다. 형식마다 제 도구(tools)를 넘긴다. */
  const bar = (tools: ReactNode) => <div className="note-file-bar" data-format={note.file.format}>
    <Icon className="note-file-icon" aria-hidden="true" />
    <input id="note-title" className="note-file-name" value={note.title} placeholder="파일 이름" aria-label="파일 이름" maxLength={200} autoComplete="off" spellCheck={false}
      onChange={(event) => update(note.id, { title: event.target.value })}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); document.getElementById("note-body")?.focus(); } }} />
    <span className="note-file-kind">{fileLabel(note)}</span>
    {readonly && <span className="note-file-lock" data-tooltip="그림과 PDF는 읽기만 합니다. 이름은 바꿀 수 있습니다."><Lock aria-hidden="true" />읽기 전용</span>}
    <div className="viewer-tools note-file-tools" role="group" aria-label="파일 도구">
      {tools}
      <span className="viewer-tools-gap" aria-hidden="true" />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="내려받기" title={`내려받기: ‘${fileNameOf(note)}’`} disabled={busy} onClick={() => void download()}>
        {busy ? <LoaderCircle aria-hidden="true" className="viewer-spin" /> : <Download aria-hidden="true" />}</Button>
    </div>
  </div>;
  return <div className="note-file" data-format={note.file.format}>
    {note.file.format === "text" ? <CodeFile note={note} bar={bar} passage={passage} />
      : note.file.format === "image" ? <ImageView key={note.file.blob} src={blobUrl(note.file)} name={note.title} toolbar={bar} meta={formatSize(note.file.size)} focusable />
      : <PdfFile key={note.file.blob} name={note.title} file={note.file} bar={bar} />}
  </div>;
}

// ── 글·소스 코드 ────────────────────────────────────────────

const FONT_STEPS = [11, 12, 13, 14, 16, 18, 20, 24];
const CODE_KEY = "relay-notes-code";
type CodePrefs = { wrap: boolean; font: number };
function loadCodePrefs(): CodePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(CODE_KEY) ?? "null") as Partial<CodePrefs> | null;
    return { wrap: raw?.wrap !== false, font: typeof raw?.font === "number" && FONT_STEPS[raw.font] !== undefined ? raw.font : 2 };
  } catch { return { wrap: true, font: 2 }; }
}

/** 구문 색을 입힌 코드(아래) 위에 글자가 투명한 입력칸(위)을 같은 글꼴·여백으로 겹친다(파일 탐색기 뷰어의 편집 화면과 같다).
 *  고친 내용은 메모처럼 저장 단추 없이 곧바로 저장소에 남는다. */
function CodeFile({ note, bar, passage }: { note: FileNote; bar: (tools: ReactNode) => ReactNode; passage?: NotePassage }) {
  const { update } = useNotes.getState();
  const content = useRef<HTMLDivElement>(null);
  const language = codeLanguage(note.title);
  const [prefs, setPrefs] = useState(loadCodePrefs);
  const change = (patch: Partial<CodePrefs>) => setPrefs((now) => {
    const next = { ...now, ...patch };
    try { localStorage.setItem(CODE_KEY, JSON.stringify(next)); } catch { /* 저장하지 못해도 지금 창에서는 바뀐다. */ }
    return next;
  });
  const deferred = useDeferredValue(note.body);
  const rendered = useMemo(() => renderCode(deferred, language?.language ?? "plaintext"), [deferred, language?.language]);
  useLayoutEffect(() => {
    const scroller = content.current;
    if (!passage || !scroller) return;
    const row = scroller.querySelector<HTMLElement>(`.viewer-line:nth-child(${passage.line})`);
    if (!row) return;
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
    const color = getComputedStyle(row).getPropertyValue("--find-current").trim();
    row.animate([{ backgroundColor: color }, { backgroundColor: color, offset: .6 }, { backgroundColor: "transparent" }], { duration: 2000, easing: reduced() ? "steps(1, end)" : "linear" });
  }, [passage]);
  const stats = useMemo(() => ({ lines: deferred.length ? deferred.split("\n").length : 0, chars: deferred.length }), [deferred]);
  async function copyAll() {
    try { await navigator.clipboard.writeText(note.body); useNoteAlert.getState().say("내용을 복사했습니다."); }
    catch { useNoteAlert.getState().say("클립보드에 복사하지 못했습니다."); }
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Tab" || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    // 탭 문자를 넣는다. execCommand로 넣어야 되돌리기(Ctrl+Z)에 남는다.
    event.preventDefault();
    if (!document.execCommand("insertText", false, "\t")) {
      const area = event.currentTarget, at = area.selectionStart;
      update(note.id, { body: `${area.value.slice(0, at)}\t${area.value.slice(area.selectionEnd)}` });
      requestAnimationFrame(() => area.setSelectionRange(at + 1, at + 1));
    }
  }
  return <>
    {bar(<>
      <SketchButton name={note.title} background={() => documentPaper(content.current!)} />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="줄 바꿈" title="줄 바꿈" aria-pressed={prefs.wrap} onClick={() => change({ wrap: !prefs.wrap })}><WrapText aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="글자 작게" title="글자 작게" disabled={prefs.font <= 0} onClick={() => change({ font: Math.max(0, prefs.font - 1) })}><AArrowDown aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="글자 크게" title="글자 크게" disabled={prefs.font >= FONT_STEPS.length - 1} onClick={() => change({ font: Math.min(FONT_STEPS.length - 1, prefs.font + 1) })}><AArrowUp aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="내용 복사" title="내용 복사" onClick={() => void copyAll()}><Copy aria-hidden="true" /></Button>
    </>)}
    <div ref={content} className="viewer-document note-code" style={{ ["--viewer-font" as string]: `${FONT_STEPS[prefs.font]}px` }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); document.getElementById("note-body")?.focus(); } }}>
      <div className="viewer-edit" data-wrap={prefs.wrap ? "" : undefined} style={{ ["--gutter" as string]: `${Math.max(2, String(rendered.lines).length)}ch` }}>
        <pre className="viewer-source viewer-code" aria-hidden="true" data-language={language?.language ?? "plaintext"} data-wrap={prefs.wrap ? "" : undefined}
          dangerouslySetInnerHTML={{ __html: rendered.html }} />
        <textarea id="note-body" className="viewer-input" aria-label="파일 내용" value={note.body} maxLength={MAX_TEXT} wrap={prefs.wrap ? "soft" : "off"}
          spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off" placeholder="내용을 입력하세요"
          onChange={(event) => update(note.id, { body: event.target.value })} onKeyDown={onKey} />
      </div>
    </div>
    <footer className="viewer-status" aria-live="polite">
      <span>{language ? `${language.label} · ` : ""}줄 {stats.lines.toLocaleString("ko-KR")} · 글자 {stats.chars.toLocaleString("ko-KR")}{stats.chars >= MAX_TEXT ? " · 글자 수 한도에 닿았습니다" : ""}</span>
      <span className="viewer-status-side">UTF-8 · LF</span>
    </footer>
  </>;
}

// ── PDF ─────────────────────────────────────────────────────

const PDF_ZOOM_MIN = 0.25;
const PDF_ZOOM_MAX = 4;
const PDF_ZOOM_STEP = 1.2;
/** 쪽 사이·가장자리 여백(px). styles.css의 .note-pdf-pages와 같다. */
const PDF_GAP = 16;
type Size = { w: number; h: number };
type PdfState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; doc: PDFDocumentProxy; sizes: Size[] };

/** PDF를 쪽마다 세로로 이어 보인다. 화면 가까이에 온 쪽만 그리고 멀어진 쪽의 그림은 버려, 쪽이 많은 문서도 메모리를 넘기지 않는다.
 *  배율은 기본이 폭 맞춤이고, 단추·Ctrl+휠·+·-·0 키로 바꾼다. */
export function PdfFile({ name, file, bar }: { name: string; file: BlobFile | { path: string; size: number | null }; bar: (tools: ReactNode) => ReactNode }) {
  const source = "blob" in file ? file.blob : file.path;
  const [state, setState] = useState<PdfState>({ status: "loading" });
  const [zoom, setZoom] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let task: { destroy: () => Promise<void> } | null = null;
    setState({ status: "loading" });
    (async () => {
      const [pdf, data] = await Promise.all([loadPdf(), "blob" in file ? readBlob(file, controller.signal) : readBytes(file.path, controller.signal)]);
      const loading = pdf.getDocument({ data });
      task = loading;
      const doc = await loading.promise;
      const first = (await doc.getPage(1)).getViewport({ scale: 1 });
      if (controller.signal.aborted) return;
      // 쪽 크기는 첫 쪽과 같다고 보고 자리를 잡은 뒤, 그릴 때 그 쪽의 실제 크기로 고친다.
      setState({ status: "ready", doc, sizes: Array.from({ length: doc.numPages }, () => ({ w: first.width, h: first.height })) });
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const kind = (error as { name?: string })?.name;
      setState({ status: "error", message: kind === "PasswordException" ? "암호가 걸린 PDF입니다. 내려받아 여세요." : kind === "InvalidPDFException" ? "PDF 형식이 아니거나 손상된 파일입니다."
        : error instanceof Error ? error.message : "PDF를 읽지 못했습니다." });
    });
    return () => { controller.abort(); void task?.destroy(); };
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const ready = state.status === "ready" ? state : null;
  const widest = ready ? Math.max(...ready.sizes.map((size) => size.w)) : 0;
  // 폭 맞춤: 가장 넓은 쪽이 창에 들어가게 하되 두 배보다 키우지는 않는다.
  // 폭에 맞추되 넓은 창에서 글자가 지나치게 커지지 않도록 150%에서 멈춘다.
  const fit = widest && width ? Math.min(1.5, Math.max(PDF_ZOOM_MIN, (width - PDF_GAP * 2) / widest)) : 1;
  const scale = zoom ?? fit;
  // 배율이 바뀌어도 보던 곳(스크롤 높이의 비율)이 그대로 보이게 한다.
  const anchor = useRef<number | null>(null);
  const zoomTo = (next: number | null) => {
    const element = scrollRef.current;
    if (element) anchor.current = element.scrollHeight > 0 ? element.scrollTop / element.scrollHeight : 0;
    setZoom(next === null ? null : Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, next)));
  };
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || anchor.current === null) return;
    element.scrollTop = anchor.current * element.scrollHeight;
    anchor.current = null;
  }, [scale]);
  // Ctrl+휠은 브라우저 확대 대신 이 문서의 배율을 바꾼다(React의 onWheel은 passive라 막지 못한다).
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomTo(scaleRef.current * Math.exp(-event.deltaY * 0.0015));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 지금 보는 쪽: 화면 가운데를 지나는 쪽. */
  function track() {
    const element = scrollRef.current;
    if (!element) return;
    const middle = element.scrollTop + element.clientHeight / 2;
    const pages = element.querySelectorAll<HTMLElement>(".note-pdf-page");
    let at = 1;
    for (let index = 0; index < pages.length; index++) { if (pages[index]!.offsetTop <= middle) at = index + 1; else break; }
    setPage((now) => (now === at ? now : at));
  }
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "+": case "=": event.preventDefault(); zoomTo(scale * PDF_ZOOM_STEP); return;
      case "-": event.preventDefault(); zoomTo(scale / PDF_ZOOM_STEP); return;
      case "0": event.preventDefault(); zoomTo(null); return;
    }
  }
  const resize = (index: number, size: Size) => setState((now) => {
    if (now.status !== "ready") return now;
    const before = now.sizes[index]!;
    if (Math.abs(before.w - size.w) < 0.5 && Math.abs(before.h - size.h) < 0.5) return now;
    const sizes = [...now.sizes]; sizes[index] = size;
    return { ...now, sizes };
  });
  return <>
    {bar(<>
      <SketchButton name={name + " · " + page + "쪽"} disabled={!ready} background={async () => {
        const current = await ready!.doc.getPage(page);
        const { width, height } = current.getViewport({ scale: 1 });
        const viewport = current.getViewport({ scale: Math.min(2, 4096 / Math.max(width, height), Math.sqrt(10_000_000 / (width * height))) });
        const canvas = paper(viewport.width, viewport.height);
        await current.render({ canvas, viewport }).promise;
        return canvas;
      }} />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="축소" title="축소 (-)" disabled={!ready || scale <= PDF_ZOOM_MIN} onClick={() => zoomTo(scale / PDF_ZOOM_STEP)}><ZoomOut aria-hidden="true" /></Button>
      <button type="button" className="viewer-zoom" aria-label="배율. 누르면 폭에 맞춤" data-tooltip="폭에 맞춤 (0)" disabled={!ready} onClick={() => zoomTo(null)}>{Math.round(scale * 100)}%</button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="확대" title="확대 (+)" disabled={!ready || scale >= PDF_ZOOM_MAX} onClick={() => zoomTo(scale * PDF_ZOOM_STEP)}><ZoomIn aria-hidden="true" /></Button>
    </>)}
    <div ref={(element) => { scrollRef.current = element; setRoot(element); }} className="note-pdf" tabIndex={0} aria-label={`${name} 내용`} aria-busy={state.status === "loading"} onScroll={track} onKeyDown={onKey}>
      {state.status === "loading" ? <div className="viewer-empty" role="status"><LoaderCircle aria-hidden="true" className="viewer-spin" /><span>PDF 여는 중…</span></div>
        : state.status === "error" ? <div className="viewer-empty" role="alert"><FileWarning aria-hidden="true" /><strong>PDF를 열 수 없습니다</strong><span>{state.message}</span></div>
        : <div className="note-pdf-pages">
          {state.sizes.map((size, index) => <PdfPage key={index} doc={state.doc} index={index} scale={scale} size={size} root={root} onSize={resize} />)}
        </div>}
    </div>
    <footer className="viewer-status" aria-live="polite">
      <span>{ready ? `${page.toLocaleString("ko-KR")} / ${ready.sizes.length.toLocaleString("ko-KR")}쪽` : state.status === "loading" ? "불러오는 중…" : "읽을 수 없음"}{file.size !== null && " · " + formatSize(file.size)}</span>
    </footer>
  </>;
}

/** PDF 한 쪽. 화면 가까이(위아래 한 화면쯤)에 오면 그리고, 멀어지면 그림을 버리고 자리만 남긴다. 배율이 바뀌면 새 그림이 준비될 때까지 앞의 그림을 늘려 보인다. */
function PdfPage({ doc, index, scale, size, root, onSize }: {
  doc: PDFDocumentProxy; index: number; scale: number; size: Size; root: HTMLElement | null; onSize: (index: number, size: Size) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = holder.current;
    if (!element || !root) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry!.isIntersecting), { root, rootMargin: "900px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    if (!near) { element.replaceChildren(); return; }
    let cancelled = false;
    let task: RenderTask | null = null;
    (async () => {
      const page = await doc.getPage(index + 1);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      onSize(index, { w: base.width, h: base.height });
      // 선명하게 그리되(devicePixelRatio) 캔버스 한 장이 너무 커지지 않게 한다.
      const ratio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(16_000_000 / Math.max(1, base.width * base.height * scale * scale)));
      const viewport = page.getViewport({ scale: scale * ratio });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width)); canvas.height = Math.max(1, Math.floor(viewport.height));
      task = page.render({ canvas, viewport });
      await task.promise;
      if (cancelled) return;
      element.replaceChildren(canvas);
      setFailed(false);
    })().catch((error: unknown) => { if (!cancelled && (error as { name?: string })?.name !== "RenderingCancelledException") setFailed(true); });
    return () => { cancelled = true; task?.cancel(); };
  }, [near, scale, doc, index]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="note-pdf-page" data-page={index + 1} data-failed={failed ? "" : undefined} role="img" aria-label={`${index + 1}쪽`}
    style={{ width: Math.round(size.w * scale), height: Math.round(size.h * scale) }}>
    <div ref={holder} className="note-pdf-canvas" />
    {failed && <span className="note-pdf-failed">이 쪽을 그리지 못했습니다.</span>}
  </div>;
}
