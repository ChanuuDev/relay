import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  AlignCenterVertical, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartVertical, AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceBetween, ArrowUpRight, Check, Circle, Crop, FolderDown, Frame, Hand,
  ImagePlus, Minus, MousePointer2, Paperclip, Pencil, PencilRuler, Plus, Redo2, Square, SquareArrowOutUpRight, SquareX,
  Table2, TextAlignCenter, TextAlignEnd, TextAlignStart, Trash2, Type, Undo2, X, type LucideIcon,
} from "lucide-react";
import { arrange, around, cropImage, exportPng, imagePaper, outputSize, transform, zoomLimit, type Box, type Ink, type Shape, type Tool, type View } from "../../lib/sketch";
import { openSketch, sendSketch, useSketch, type Sheet, type SketchRequest, type SketchSource } from "../../lib/sketch-window";
import { guardClose, useDesktop } from "../../lib/desktop-store";
import { popoutApp } from "../../lib/popout";
import { holdReload } from "../../lib/hold";
import { flush, useNotes } from "../../lib/notes";
import { noteOfFile } from "../../lib/note-files";
import { imageFilesOf } from "../../lib/note-images";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { Button } from "../ui/button";
import { SketchStage } from "./sketch-stage";
import { SketchSave } from "./sketch-save";

export { openSketch };

export function SketchButton({ disabled, ...request }: SketchSource & { disabled?: boolean }) {
  return <Button type="button" size="icon-sm" variant="ghost" aria-label="스케치" title="스케치" disabled={disabled}
    onClick={() => openSketch(request)}><PencilRuler aria-hidden="true" /></Button>;
}

// 바탕화면과 모바일 화면을 오갈 때에도 편집기와 실행 취소 이력은 그대로 둔다.
export function SketchWindow() {
  const request = useSketch((s) => s.request);
  const shell = useDesktop((s) => s.shell);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!request) return;
    setHost(shell === "mobile" ? null : document.getElementById("desktop"));
    if (shell === "desktop" && !useDesktop.getState().windows.sketch.open) useDesktop.getState().open("sketch");
  }, [request, shell]);
  useEffect(() => useDesktop.subscribe((state, prev) => {
    if (prev.closing.sketch && !state.windows.sketch.open) useSketch.setState({ request: null });
    else if (prev.windows.sketch.open && !state.windows.sketch.open && state.shell === "desktop" && useSketch.getState().request) state.open("sketch");
  }), []);
  if (!request) return popoutApp === "sketch" ? <Window id="sketch">
    <div className="viewer-empty"><PencilRuler /><strong>스케치</strong>
      <span>채팅이나 뷰어에서 연 스케치가 여기에 표시됩니다.</span>
    </div>
  </Window> : null;
  return <Editor key={request.id} request={request} host={host} />;
}

const tools: [Tool, string, LucideIcon][] = [
  ["select", "선택", MousePointer2], ["hand", "손 도구", Hand], ["pen", "펜", Pencil], ["rect", "사각형", Square], ["ellipse", "원", Circle],
  ["arrow", "화살표", ArrowUpRight], ["table", "표", Table2], ["text", "텍스트", Type],
];
const palette = [
  ["검정", "#24262b"], ["빨강", "#e93448"], ["주황", "#f58b16"], ["녹색", "#16a361"],
  ["파랑", "#196fea"], ["보라", "#9051d7"], ["흰색", "#ffffff"],
];
const message = (err: unknown) => err instanceof Error ? err.message : "그림을 처리하지 못했습니다.";
const limit = (value: number) => Math.min(20, Math.max(1, Math.round(value) || 1));

function Editor({ request, host }: { request: SketchRequest; host: HTMLElement | null }) {
  const draft = request.draft;
  const [sheet, setSheet] = useState<Sheet | null>(draft?.sheet ?? null);
  const base = sheet?.base;
  const shapes = sheet?.shapes ?? [];
  const [tool, setTool] = useState<Tool>(draft?.tool ?? "pen");
  const [ink, setInk] = useState<Ink>(draft?.ink ?? { color: palette[request.background ? 1 : 0][1], weight: 4, rows: 3, cols: 3, cross: false });
  const [camera, setView] = useState<View | null>(draft?.view ?? null);
  const view = camera ?? { ...(sheet?.area ?? { x: 0, y: 0, w: 1440, h: 900 }), zoom: 1 };
  const zoom = view.zoom;
  const [selected, select] = useState<Shape[]>(draft?.selected ?? []);
  const past = useRef<Sheet[]>(draft?.past ?? []), future = useRef<Sheet[]>(draft?.future ?? []);
  const [saved, setSaved] = useState<Sheet | null>(draft?.saved ?? null);
  const [crop, setCrop] = useState<Box | null>(null);
  const [framing, setFraming] = useState(false);
  const region = framing && crop ? crop : sheet?.area;
  const size = region && outputSize(region);
  const sizeLabel = size ? size.w + " × " + size.h + " px" : "";
  function cancelCrop() { setCrop(null); setFraming(false); }
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const proceed = useRef<(() => void) | null>(null);
  const mobile = useDesktop((s) => s.shell === "mobile");
  const focused = useDesktop((s) => s.focused === "sketch");
  const [name] = useState(() => draft?.name ?? (request.name ? request.name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 182) + " 스케치" : "스케치 " + new Date().toLocaleString("sv-SE").replaceAll(":", "-")));
  const ready = !!base && !busy && !discard;
  const drawing = !!(shapes.length || request.background);
  const first = selected[0];
  const style = first ?? ink;
  const table = tool === "table" || selected.some((s) => s.kind === "table");
  const text = first?.kind === "text" && selected.length === 1 ? first : null;
  const image = first?.kind === "image" && selected.length === 1 ? first : null;
  const dirty = sheet !== saved && !!(shapes.length || saved?.shapes.length || sheet?.base !== saved?.base || sheet?.area !== saved?.area);
  const finish = () => {
    if (mobile) useSketch.setState({ request: null });
    else useDesktop.getState().close("sketch");
  };
  const approved = useRef(false);

  useEffect(() => {
    if (draft) return;
    let active = true;
    request.sheet.then((initial) => {
      if (active) { setSheet(initial); setSaved(initial); }
    }).catch((err) => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [request, draft]);
  useEffect(() => {
    if (!focused && !mobile) return;
    const frame = requestAnimationFrame(() => {
      if (!editor.current?.contains(document.activeElement)) editor.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, mobile, host]);
  useEffect(() => holdReload(() => (dirty || busy) && "저장하지 않은 스케치가 있습니다"), [dirty, busy]);
  useLayoutEffect(() => guardClose("sketch", (close) => {
    if (approved.current) return false;
    if (busy || saving || discard) return true;
    if (!dirty) return false;
    proceed.current = close;
    setDiscard(true);
    return true;
  }), [dirty, busy, saving, discard]);
  useEffect(() => {
    if (!dirty || !popoutApp) return;
    const guard = (event: BeforeUnloadEvent) => { if (!approved.current) event.preventDefault(); };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  function commit(next: Shape[], selection: Shape[] = [], background = base, area = sheet?.area) {
    if (!sheet || !background || !area) return;
    past.current = [...past.current.slice(-49), sheet];
    future.current = [];
    setSheet({ base: background, shapes: next, area });
    select(selection);
    setNotice("");
  }
  function undo(redo = false) {
    const next = (redo ? future : past).current.pop();
    if (!next || !sheet) return;
    (redo ? past : future).current.push(sheet);
    setSheet(next); select([]); setNotice("");
  }
  function replace(items: Shape[]) {
    const changes = new Map(selected.map((s, i) => [s, items[i]]));
    commit(shapes.map((s) => changes.get(s) ?? s), items);
  }
  function change(patch: Partial<Ink>) {
    setInk({ ...ink, ...patch });
    if (selected.length) replace(selected.map((s) => ({ ...s, ...patch })));
  }
  function remove() { if (selected.length) commit(shapes.filter((s) => !selected.includes(s))); }
  function dismiss() {
    if (busy || saving || discard) return;
    if (crop) { cancelCrop(); return; }
    if (mobile && dirty) { proceed.current = finish; setDiscard(true); }
    else finish();
  }

  async function applyCrop() {
    if (!base || !crop || !ready) return;
    setBusy(true);
    try {
      if (framing) {
        setView(view);
        commit(shapes, selected, base, { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) });
      } else if (image) replace([cropImage(image, crop)]);
      else {
        const x = Math.floor(crop.x), y = Math.floor(crop.y);
        const trimmed = await createImageBitmap(base, x, y, Math.ceil(crop.x + crop.w) - x, Math.ceil(crop.y + crop.h) - y);
        commit(shapes.map((s) => transform(s, s, { ...s, x: s.x - x, y: s.y - y })), [], trimmed, { x: 0, y: 0, w: trimmed.width, h: trimmed.height });
        setView(null);
      }
      cancelCrop();
    } catch { setError("그림을 자르지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function detach() {
    if (!sheet || !saved || !ready) return;
    setBusy(true);
    try {
      if (await sendSketch(request, { sheet, saved, past: past.current, future: future.current, selected, tool, ink, view: camera, name })) {
        approved.current = true;
        finish();
      }
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  async function paste(source: File) {
    if (!base || !ready || saving) return;
    setBusy(true); setError("");
    const url = URL.createObjectURL(source);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const image = await createImageBitmap(imagePaper(img));
      const ratio = Math.min(1, base.width * .85 / image.width, base.height * .85 / image.height);
      const w = image.width * ratio, h = image.height * ratio;
      const item: Shape = { ...ink, kind: "image", image, w, h, x: view.x + (view.w - w) / 2, y: view.y + (view.h - h) / 2 };
      setTool("select");
      commit([...shapes, item], [item]);
    } catch { setError("그림을 열지 못했습니다. 다른 그림을 선택하세요."); }
    finally { URL.revokeObjectURL(url); setBusy(false); }
  }
  async function output(folder?: string | null, title = name) {
    if (!base || !ready) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const png = await exportPng(base, shapes, sheet.area, title);
      if (folder === undefined) {
        if (!request.attach) return;
        await request.attach(png);
        approved.current = true;
        finish();
      } else {
        const init = await noteOfFile(png);
        const notes = useNotes.getState();
        if (notes.status !== "ready" || (folder && notes.items[folder]?.kind !== "folder")) throw new Error("저장할 폴더를 다시 선택하세요.");
        notes.createNote(folder, init, false);
        await flush();
        setSaving(false);
        const { sync } = useNotes.getState();
        if (sync === "saved") { setSaved(sheet); setNotice(png.name + " · 메모에 저장했습니다."); }
        else setError(sync === "rejected" ? "서버에서 메모 저장을 거절했습니다." : "이 기기에 기록했습니다. 메모 동기화가 끝나지 않았습니다.");
      }
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  function key(e: KeyboardEvent) {
    if (e.defaultPrevented || discard || saving) return;
    e.stopPropagation();
    if (busy || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); dismiss(); return; }
    if (crop) { if (e.key === "Enter") { e.preventDefault(); void applyCrop(); } return; }
    if (!ready || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(); }
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === "z" || k === "y") { e.preventDefault(); undo(k === "y" || e.shiftKey); }
      if (k === "a") { e.preventDefault(); setTool("select"); select(shapes); }
      if (k === "s") { e.preventDefault(); if (drawing) setSaving(true); }
    }
  }
  const action = (label: string, Icon: LucideIcon, run: () => void, disabled = false, on?: boolean) =>
    <Button key={label} type="button" size="icon-sm" variant="ghost" title={label} aria-label={label} aria-pressed={on}
      disabled={!ready || disabled} onClick={run}><Icon aria-hidden="true" /></Button>;
  const actions = <>
    <Button type="button" size="icon-sm" variant="ghost" title="메모에 저장" aria-label="저장" disabled={!ready || !drawing || !!crop} onClick={() => { setError(""); setSaving(true); }}><FolderDown /></Button>
    {request.attach && <Button type="button" size="icon-sm" title="채팅에 첨부" aria-label="첨부" disabled={!ready || !drawing || !!crop} onClick={() => void output()}><Paperclip /></Button>}
    {!mobile && !popoutApp && action("새 창으로 열기", SquareArrowOutUpRight, () => void detach(), !!crop)}
    {mobile && <Button type="button" size="icon-sm" variant="ghost" title="닫기" aria-label="스케치 닫기" onClick={dismiss}><X /></Button>}
  </>;
  const options = crop ? <>
    <span>{framing ? "내보낼 영역 · " + sizeLabel : "모서리를 끌어 자를 영역을 정하세요"}</span>
    {action(framing ? "영역 변경 취소" : "자르기 취소", X, cancelCrop)}
    {action(framing ? "내보낼 영역 적용" : "자르기 적용", Check, () => void applyCrop())}
  </> : text ? <>
    {action("텍스트 왼쪽 정렬", TextAlignStart, () => replace([{ ...text, align: "left" }]), false, !text.align || text.align === "left")}
    {action("텍스트 가운데 정렬", TextAlignCenter, () => replace([{ ...text, align: "center" }]), false, text.align === "center")}
    {action("텍스트 오른쪽 정렬", TextAlignEnd, () => replace([{ ...text, align: "right" }]), false, text.align === "right")}
    <i />
    {action("텍스트 위쪽 정렬", AlignVerticalJustifyStart, () => replace([{ ...text, vertical: "top" }]), false, !text.vertical || text.vertical === "top")}
    {action("텍스트 세로 가운데 정렬", AlignVerticalJustifyCenter, () => replace([{ ...text, vertical: "middle" }]), false, text.vertical === "middle")}
    {action("텍스트 아래쪽 정렬", AlignVerticalJustifyEnd, () => replace([{ ...text, vertical: "bottom" }]), false, text.vertical === "bottom")}
  </> : selected.length > 1 ? <>
    {action("왼쪽 정렬", AlignStartVertical, () => replace(arrange(selected, "left")))}
    {action("가운데 정렬", AlignCenterVertical, () => replace(arrange(selected, "center")))}
    {action("오른쪽 정렬", AlignEndVertical, () => replace(arrange(selected, "right")))}
    <i />
    {action("가로 간격 동일하게", AlignHorizontalSpaceBetween, () => replace(arrange(selected, "horizontal")), selected.length < 3)}
    {action("세로 간격 동일하게", AlignVerticalSpaceBetween, () => replace(arrange(selected, "vertical")), selected.length < 3)}
  </> : image || (!first && request.background) ? action("이미지 자르기", Crop, () => {
    if (!base) return;
    const b = image ? around([image]) : { x: 0, y: 0, w: base.width, h: base.height };
    setCrop({ x: b.x + b.w * .1, y: b.y + b.h * .1, w: b.w * .8, h: b.h * .8 });
  }) : null;
  const content = <div className="sketch-editor" ref={editor} tabIndex={-1} onKeyDown={key}
    onPaste={(e) => {
      if (saving || crop) return;
      const image = imageFilesOf(e.clipboardData, false)[0];
      if (image) { e.stopPropagation(); e.preventDefault(); void paste(image); }
    }}>
    <fieldset className="sketch-tools material-chrome" aria-label="스케치 도구" disabled={!ready || !!crop}>
      <div>{tools.map(([id, label, Icon]) => action(label, Icon, () => { setTool(id); if (id !== "select") select([]); }, false, tool === id))}
        {action("그림 추가", ImagePlus, () => file.current?.click())}
        <input hidden type="file" accept="image/*" ref={file} onChange={(e) => {
          const source = e.target.files?.[0]; e.target.value = ""; if (source) void paste(source);
        }} />
      </div>
      <div>{action("도형에 X 표시", SquareX, () => change({ cross: !style.cross }), false, style.cross)}
        {table && (["rows", "cols"] as const).map((k) => <label key={k}>{k === "rows" ? "행" : "열"}
          <input type="number" min={1} max={20} value={style[k]} onChange={(e) => change({ [k]: limit(+e.target.value) })} /></label>)}
      </div>
      <div className="sketch-colors">{palette.map(([label, value]) =>
        <button type="button" key={value} data-tooltip={label} aria-label={label} aria-pressed={style.color === value} style={{ backgroundColor: value }} onClick={() => change({ color: value })} />)}
        <input type="color" aria-label="직접 색상 선택" data-tooltip="직접 색상 선택" value={style.color} onChange={(e) => change({ color: e.target.value })} />
      </div>
      <div>{action("내보낼 영역 설정", Frame, () => { if (sheet) { setFraming(true); setCrop(sheet.area); } })}
        {action("실행 취소", Undo2, () => undo(), !past.current.length)}
        {action("다시 실행", Redo2, () => undo(true), !future.current.length)}
        {action("선택 삭제", Trash2, remove, !selected.length)}</div>
    </fieldset>
    <div className="sketch-work" inert={busy || discard}>
      <label className="sketch-weight material-menu" data-tooltip={`선 굵기 ${style.weight}px`}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
          <rect x="2" y="2" width="16" height="5" rx="2.5" /><rect x="2" y="10" width="16" height="3" rx="1.5" /><rect x="2" y="16" width="16" height="1.5" rx=".75" />
        </svg>
        <input type="range" aria-label="선 굵기" aria-orientation="vertical" min="1" max="18" value={style.weight}
          disabled={!ready || !!crop} onChange={(e) => change({ weight: +e.target.value })} />
        <i style={{ width: style.weight, height: style.weight, backgroundColor: style.color }} />
      </label>
      {base && sheet ? <SketchStage area={sheet.area} {...{ base, shapes, selected, tool, ink, view, setView, commit, select, setTool, crop, setCrop, framing }} /> : !error && "그림을 준비하는 중…"}
    </div>
    <footer className="material-chrome">
      {options && <div role="group" className="sketch-options" aria-label="선택 도구">{options}</div>}
      {error ? <span role="alert" title={error}>{error}</span> : <span role="status">
        {notice || (busy ? "처리 중…" : crop || text ? "" : selected.length ? `${selected.length}개 선택 · 모서리를 끌어 크기 조절`
          : tool === "hand" ? "드래그로 이동 · 휠로 확대 및 축소" : tool === "select" ? "클릭하거나 드래그해서 선택하세요" : tool === "text" ? "글자를 넣을 위치를 누르세요" : "Ctrl+V로 캡처한 그림을 붙여 넣을 수 있습니다")}
      </span>}
      {!crop && <small data-tooltip="내보낼 이미지 크기">{sizeLabel}</small>}
      {action("축소", Minus, () => setView({ ...view, zoom: zoomLimit(zoom / 1.25) }), zoom <= .05)}
      <button type="button" className="viewer-zoom" data-tooltip="창에 맞춤" disabled={!ready} onClick={() => setView(null)}>{Math.round(zoom * 100)}%</button>
      {action("확대", Plus, () => setView({ ...view, zoom: zoomLimit(zoom * 1.25) }), zoom >= 32)}
    </footer>
  </div>;
  const title = request.name ? "스케치 · " + request.name : "스케치";
  return <>
    {mobile ? <section className="sketch sketch-mobile" aria-label="스케치 화면">
      <header className="material-chrome"><PencilRuler size={18} /><span>{title}</span>{actions}</header>{content}
    </section> : host && createPortal(<Window id="sketch" bodyClassName="sketch"
      header={<WindowTitleBar id="sketch" title={title} icons={actions} />}>{content}</Window>, host)}
    <ConfirmDialog open={discard} title="저장하지 않은 스케치를 닫을까요?" description="버리면 마지막으로 저장한 이후의 변경 사항이 사라집니다."
      cancelLabel="계속 그리기" confirmLabel="버리기" onClose={() => setDiscard(false)}
      onConfirm={() => { approved.current = true; proceed.current?.(); }} onCloseFocus={() => editor.current?.focus()} />
    <SketchSave name={name} open={saving} busy={busy} error={error} onClose={() => { setError(""); setSaving(false); }} onSave={(id, title) => void output(id, title)} />
  </>;
}
