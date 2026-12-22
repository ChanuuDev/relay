import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUpRight, Circle, FolderDown, ImagePlus, Minus, MousePointer2, Paperclip, Pencil, PencilRuler, Plus, Redo2, Square, SquareX, Table2, Trash2, Type, Undo2, X, type LucideIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { create } from "zustand";
import { exportPng, imagePaper, paper, type Ink, type Shape, type Tool } from "../../lib/sketch";
import { flush, useNotes } from "../../lib/notes";
import { noteOfFile } from "../../lib/note-files";
import { imageFilesOf } from "../../lib/note-images";
import { Button } from "../ui/button";
import { SketchStage } from "./sketch-stage";
import { SketchSave } from "./sketch-save";

type Request = {
  name?: string;
  background?: () => HTMLCanvasElement | Promise<HTMLCanvasElement>;
  attach?: (file: File) => Promise<void>;
};
const useSketch = create<{ request: Request | null }>(() => ({ request: null }));
export const openSketch = (request: Request) => useSketch.setState({ request });

export function SketchButton({ disabled, ...request }: Request & { disabled?: boolean }) {
  return <Button type="button" size="icon-sm" variant="ghost" aria-label="스케치" title="스케치" disabled={disabled}
    onClick={() => openSketch(request)}><PencilRuler aria-hidden="true" /></Button>;
}

export function SketchDialog() {
  const request = useSketch((s) => s.request);
  const last = useRef<Request | null>(null);
  if (request) last.current = request;
  return <Dialog.Root open={!!request}>
    <Dialog.Portal>
      <Dialog.Overlay className="sketch-shade" />
      <Dialog.Content className="sketch material-menu" aria-describedby={undefined}
        onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()}>
        {last.current && <Editor request={last.current} close={() => useSketch.setState({ request: null })} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

const tools: [Tool, string, LucideIcon][] = [
  ["select", "선택", MousePointer2], ["pen", "펜", Pencil], ["rect", "사각형", Square], ["ellipse", "원", Circle],
  ["arrow", "화살표", ArrowUpRight], ["table", "표", Table2], ["text", "텍스트", Type],
];
const palette = [
  ["검정", "#24262b"], ["빨강", "#e93448"], ["주황", "#f58b16"], ["녹색", "#16a361"],
  ["파랑", "#196fea"], ["보라", "#9051d7"], ["흰색", "#ffffff"],
];
const message = (err: unknown) => err instanceof Error ? err.message : "그림을 처리하지 못했습니다.";
const limit = (value: number) => Math.min(20, Math.max(1, Math.round(value) || 1));

function Editor({ request, close }: { request: Request; close: () => void }) {
  const [base, setBase] = useState<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [ink, setInk] = useState<Ink>({ color: palette[request.background ? 1 : 0][1], weight: 4, rows: 3, cols: 3, cross: false });
  const [zoom, setZoom] = useState(1);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [selected, select] = useState<Shape[]>([]);
  const past = useRef<Shape[][]>([]), future = useRef<Shape[][]>([]);
  const [saved, setSaved] = useState(shapes);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [name] = useState(() => request.name ? request.name.replace(/[\\/:*?"<>|]/g, "-").slice(0, 182) + " 스케치" : "스케치 " + new Date().toLocaleString("sv-SE").replaceAll(":", "-"));
  const ready = !!base && !busy && !discard;
  const drawing = !!(shapes.length || request.background);
  const first = selected[0];
  const style = first ?? ink;
  const table = tool === "table" || selected.some((s) => s.kind === "table");

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => request.background?.() ?? paper()).then((canvas) => {
      if (active) setBase(canvas);
    }).catch((err) => { if (active) setError(message(err)); });
    return () => { active = false; };
  }, [request]);

  function commit(next: Shape[], selection: Shape[] = []) {
    past.current = [...past.current.slice(-49), shapes];
    future.current = [];
    setShapes(next);
    select(selection);
    setNotice("");
  }
  function undo(redo = false) {
    const next = (redo ? future : past).current.pop();
    if (!next) return;
    (redo ? past : future).current.push(shapes);
    setShapes(next); select([]); setNotice("");
  }
  function change(patch: Partial<Ink>) {
    setInk({ ...ink, ...patch });
    if (selected.length) {
      const next = shapes.map((s) => selected.includes(s) ? { ...s, ...patch } : s);
      commit(next, next.filter((_, i) => selected.includes(shapes[i])));
    }
  }
  function remove() { if (selected.length) commit(shapes.filter((s) => !selected.includes(s))); }
  function dismiss() {
    if (busy || saving) return;
    if (discard) setDiscard(false);
    else if (shapes !== saved && shapes.length) setDiscard(true);
    else close();
  }
  async function paste(source: File) {
    if (!base || !ready || saving) return;
    setBusy(true); setError("");
    const url = URL.createObjectURL(source);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const image = imagePaper(img);
      const ratio = Math.min(1, base.width * .85 / image.width, base.height * .85 / image.height);
      const w = image.width * ratio, h = image.height * ratio;
      const item: Shape = { ...ink, kind: "image", image, w, h, x: (base.width - w) / 2, y: (base.height - h) / 2 };
      setTool("select");
      commit([...shapes, item], [item]);
    } catch { setError("그림을 열지 못했습니다. 다른 그림을 선택하세요."); }
    finally { URL.revokeObjectURL(url); setBusy(false); }
  }
  async function output(folder?: string | null, title = name) {
    if (!base || !ready) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const png = await exportPng(base, shapes, title);
      if (folder === undefined) {
        if (!request.attach) return;
        await request.attach(png);
        close();
      } else {
        const init = await noteOfFile(png);
        const notes = useNotes.getState();
        if (notes.status !== "ready" || (folder && notes.items[folder]?.kind !== "folder")) throw new Error("저장할 폴더를 다시 선택하세요.");
        notes.createNote(folder, init, false);
        await flush();
        setSaving(false);
        const { sync } = useNotes.getState();
        if (sync === "saved") { setSaved(shapes); setNotice(png.name + " · 메모에 저장했습니다."); }
        else setError(sync === "rejected" ? "서버에서 메모 저장을 거절했습니다." : "이 기기에 기록했습니다. 메모 동기화가 끝나지 않았습니다.");
      }
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }
  function key(e: KeyboardEvent) {
    e.stopPropagation();
    if (saving || busy || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); dismiss(); return; }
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
  return <div className="sketch-editor" onKeyDown={key}
    onPaste={(e) => {
      if (saving) return;
      const image = imageFilesOf(e.clipboardData, false)[0];
      if (image) { e.stopPropagation(); e.preventDefault(); void paste(image); }
    }}>
    <header>
      <PencilRuler size={18} /><Dialog.Title>스케치</Dialog.Title>
      <span title={request.name}>{request.name}</span>
      <Button type="button" size="sm" variant={request.attach ? "outline" : "default"} disabled={!ready || !drawing} onClick={() => { setError(""); setSaving(true); }}><FolderDown />저장</Button>
      {request.attach && <Button type="button" size="sm" disabled={!ready || !drawing} onClick={() => void output()}><Paperclip />첨부</Button>}
      <Button type="button" size="icon-sm" variant="ghost" aria-label="스케치 닫기" disabled={busy} onClick={dismiss}><X /></Button>
    </header>
    <fieldset className="sketch-tools" aria-label="스케치 도구" disabled={!ready}>
      <div>{tools.map(([id, label, Icon]) => action(label, Icon, () => { setTool(id); if (id !== "select") select([]); }, false, tool === id))}
        {action("그림 추가", ImagePlus, () => file.current?.click())}
        <input hidden type="file" accept="image/*" ref={file} onChange={(e) => {
          const source = e.target.files?.[0]; e.target.value = ""; if (source) void paste(source);
        }} />
      </div>
      <div>{action("도형에 X 표시", SquareX, () => change({ cross: !style.cross }), false, style.cross)}
        {table ? (["rows", "cols"] as const).map((k) => <label key={k}>{k === "rows" ? "행" : "열"}
          <input type="number" min={1} max={20} value={style[k]} onChange={(e) => change({ [k]: limit(+e.target.value) })} /></label>)
          : <label>굵기<input type="range" min="1" max="18" value={style.weight} onChange={(e) => change({ weight: +e.target.value })} /></label>}
      </div>
      <div className="sketch-colors">{palette.map(([label, value]) =>
        <button type="button" key={value} title={label} aria-label={label} aria-pressed={style.color === value} style={{ backgroundColor: value }} onClick={() => change({ color: value })} />)}
        <input type="color" aria-label="직접 색상 선택" title="직접 색상 선택" value={style.color} onChange={(e) => change({ color: e.target.value })} />
      </div>
      <div>{action("실행 취소", Undo2, () => undo(), !past.current.length)}
        {action("다시 실행", Redo2, () => undo(true), !future.current.length)}
        {action("선택 삭제", Trash2, remove, !selected.length)}</div>
    </fieldset>
    {base ? <div className="sketch-work" inert={busy || discard}>
      <SketchStage {...{ base, shapes, selected, tool, ink, zoom, commit, select, setTool }} />
    </div> : <div className="sketch-work">{!error && "그림을 준비하는 중…"}</div>}
    <footer>
      {error ? <span role="alert" title={error}>{error}</span> : <span role="status">
        {notice || (busy ? "처리 중…" : selected.length ? `${selected.length}개 선택 · 모서리를 끌어 크기 조절`
          : tool === "select" ? "클릭하거나 드래그해서 선택하세요" : tool === "text" ? "글자를 넣을 위치를 누르세요" : "Ctrl+V로 캡처한 그림을 붙여 넣을 수 있습니다")}
      </span>}
      {action("축소", Minus, () => setZoom(Math.max(.5, zoom / 1.25)), zoom <= .5)}
      <button type="button" className="viewer-zoom" title="창에 맞춤" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
      {action("확대", Plus, () => setZoom(Math.min(5, zoom * 1.25)), zoom >= 5)}
    </footer>
    {discard && <div role="alert" className="sketch-discard material-menu">저장하지 않은 스케치를 닫을까요?
      <Button type="button" size="sm" variant="outline" autoFocus onClick={() => setDiscard(false)}>계속 그리기</Button>
      <Button type="button" size="sm" variant="destructive" onClick={close}>버리기</Button>
    </div>}
    <SketchSave name={name} open={saving} busy={busy} error={error} onClose={() => { setError(""); setSaving(false); }} onSave={(id, title) => void output(id, title)} />
  </div>;
}
