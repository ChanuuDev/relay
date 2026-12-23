import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { around, bounds, contains, corners, hitTest, paint, textSize, transform, zoomLimit, type Box, type Ink, type Point, type Shape, type Tool, type View } from "../../lib/sketch";
import { RESIZE_DIRS, type ResizeDir } from "../desktop/use-window-behavior";

type Drag = { pointer: number; start: Point; group: Shape[]; handle: number; points: Point[]; tool: Tool };
const limit = (n: number, max: number) => Math.max(0, Math.min(n, max));
const edges = { n: "위", s: "아래", e: "오른쪽", w: "왼쪽", nw: "왼쪽 위", ne: "오른쪽 위", sw: "왼쪽 아래", se: "오른쪽 아래" };

function resized(area: Box, dir: ResizeDir, dx: number, dy: number): Box {
  const west = dir.includes("w"), north = dir.includes("n");
  const w = Math.max(1, area.w + (west ? -dx : dir.includes("e") ? dx : 0));
  const h = Math.max(1, area.h + (north ? -dy : dir.includes("s") ? dy : 0));
  return { x: west ? area.x + area.w - w : area.x, y: north ? area.y + area.h - h : area.y, w, h };
}

export function SketchStage({ base, shapes, selected, tool, ink, view, setView, area, framing, commit, select, setTool, crop, setCrop, resizeOutput }: {
  base: ImageBitmap; shapes: Shape[]; selected: Shape[]; tool: Tool; ink: Ink; view: View; setView: (view: View) => void;
  area: Box; framing: boolean; resizeOutput: (area: Box | null, end?: boolean) => void;
  crop: Box | null; setCrop: (area: Box) => void;
  commit: (next: Shape[], selection?: Shape[]) => void; select: (items: Shape[]) => void; setTool: (tool: Tool) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{ shapes: Shape[]; box?: Box } | null>(null);
  const [editing, setEditing] = useState<{ point: Point; shape?: Shape & { kind: "text" } } | null>(null);
  const [size, resize] = useState({ w: 1, h: 1, dpr: 1 });
  const pan = useRef<{ pointer: number; start: Point; view: View } | null>(null);
  const scale = Math.max(.00001, Math.min((size.w - 48) / view.w, (size.h - 48) / view.h) * view.zoom);
  const left = size.w / 2 - (view.x + view.w / 2) * scale;
  const top = size.h / 2 - (view.y + view.h / 2) * scale;
  const place = (b: Box) => ({ left: left + b.x * scale, top: top + b.y * scale, width: b.w * scale, height: b.h * scale });
  const box = selected.length ? around(selected) : undefined;
  const extent = box ?? { x: 0, y: 0, w: base.width, h: base.height };
  const trimming = useRef<{ id: number; area: Box; start: Point; handle: number } | null>(null);
  const sizing = useRef<{ id: number; area: Box; start: Point; dir: ResizeDir } | null>(null);
  useLayoutEffect(() => {
    const element = stage.current!;
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry.contentRect;
      if (rect.width && rect.height) resize({ w: rect.width, h: rect.height, dpr: window.devicePixelRatio || 1 });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // 보이는 부분만 그린다. 개체와 내보내기 영역은 화면 밖과 음수 좌표에도 놓을 수 있다.
  useLayoutEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.save();
    ctx.scale(size.dpr, size.dpr);
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    ctx.drawImage(base, 0, 0);
    paint(ctx, preview?.shapes ?? shapes);
    ctx.restore();
  }, [base, shapes, preview, size, left, top, scale]);

  function point(e: { clientX: number; clientY: number }): Point {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: (e.clientX - rect.left - left) / scale, y: (e.clientY - rect.top - top) / scale };
  }
  useLayoutEffect(() => {
    const el = stage.current!;
    function wheel(e: WheelEvent) {
      if (editing || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      if (!e.deltaY || drag.current || pan.current || trimming.current || sizing.current) return;
      const anchor = point(e);
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.h : 1);
      const zoom = zoomLimit(view.zoom * Math.exp(-delta * .002));
      const factor = 1 - view.zoom / zoom;
      setView({ ...view, zoom, x: view.x + (anchor.x - view.x - view.w / 2) * factor,
        y: view.y + (anchor.y - view.y - view.h / 2) * factor });
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [view, scale, left, top, editing]);

  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (drag.current || editing || pan.current || sizing.current) return;
    if ((tool === "hand" && e.button === 0) || e.button === 1) {
      e.preventDefault();
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
      pan.current = { pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, view };
      return;
    }
    if (e.button !== 0) return;
    const start = point(e);
    const target = e.currentTarget;
    target.focus({ preventScroll: true });
    if (tool === "text") { e.preventDefault(); setEditing({ point: start }); return; }
    let group: Shape[] = [], handle = -1;
    if (tool === "select") {
      const pad = (e.pointerType === "touch" ? 15 : 8) / scale;
      if (box) handle = corners(box).findIndex((p) => Math.hypot(p.x - start.x, p.y - start.y) <= pad);
      if (handle >= 0) group = selected;
      else {
        const hit = hitTest(target.getContext("2d")!, shapes, start, pad * .7);
        if (hit && e.shiftKey) { select(selected.includes(hit) ? selected.filter((s) => s !== hit) : [...selected, hit]); return; }
        if (hit && !selected.includes(hit)) group = [hit];
        else if (hit || (box && contains(box, start))) group = selected;
      }
    }
    select(group);
    target.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, start, group, handle, points: [start], tool };
  }

  function update(e: PointerEvent<HTMLCanvasElement>, end = false) {
    const move = pan.current;
    if (move && move.pointer === e.pointerId) {
      setView({ ...move.view, x: move.view.x - (e.clientX - move.start.x) / scale, y: move.view.y - (e.clientY - move.start.y) / scale });
      if (end) pan.current = null;
      return;
    }
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const { start, handle, group, tool: active } = d;
    const p = point(e);
    const dx = p.x - start.x, dy = p.y - start.y;
    const tiny = Math.hypot(dx, dy) * scale < 2;
    let next = shapes, outline: Box | undefined, picked: Shape[] = [];
    if (end) { drag.current = null; setPreview(null); }
    if (active === "select") {
      if (!group.length) {
        outline = bounds([start, p]);
        if (end && !tiny) select(shapes.filter((s) => corners(s).every((corner) => contains(outline!, corner, 3 / scale))));
      } else {
        if (tiny) { setPreview(null); return; }
        const before = around(group);
        const after = handle < 0
          ? { ...before, x: before.x + dx, y: before.y + dy }
          : bounds([corners(before)[(handle + 2) % 4], p]);
        next = shapes.map((s) => {
          if (!group.includes(s)) return s;
          const moved = transform(s, before, after);
          picked.push(moved);
          return moved;
        });
        outline = after;
      }
    } else if (active !== "text" && active !== "hand") {
      if (active === "pen") d.points.push(p);
      else if (tiny) { setPreview(null); return; }
      if (e.shiftKey && (active === "ellipse" || active === "rect")) {
        const n = Math.min(Math.abs(dx), Math.abs(dy));
        p.x = start.x + Math.sign(dx) * n; p.y = start.y + Math.sign(dy) * n;
      }
      const points = active === "pen" ? d.points : [start, p];
      const shape = { ...ink, ...bounds(points) };
      next = [...shapes, active === "pen" || active === "arrow" ? { ...shape, kind: active, points } : { ...shape, kind: active }];
    }
    if (!end) setPreview({ shapes: next, box: outline });
    else if (next !== shapes) commit(next, picked);
  }

  function finishText(value: string) {
    if (!editing) return;
    const { point, shape } = editing;
    setEditing(null);
    const text = value.trim();
    if (!text || shape?.text === text) return;
    const size = textSize(canvas.current!.getContext("2d")!, text);
    const item: Shape = { ...ink, ...point, w: Math.max(240, size.w), h: Math.max(100, size.h), ...shape, kind: "text", text };
    setTool("select");
    commit(shape ? shapes.map((s) => s === shape ? item : s) : [...shapes, item], [item]);
  }

  function trimPoint(e: PointerEvent) {
    const p = point(e);
    return framing ? p : { x: extent.x + limit(p.x - extent.x, extent.w), y: extent.y + limit(p.y - extent.y, extent.h) };
  }
  function trim(e: PointerEvent) {
    const d = trimming.current;
    if (!d || d.id !== e.pointerId) return;
    const p = trimPoint(e), a = d.area;
    if (d.handle === -2) {
      if (framing) { setCrop({ ...a, x: a.x + p.x - d.start.x, y: a.y + p.y - d.start.y }); return; }
      setCrop({ ...a, x: extent.x + limit(a.x + p.x - d.start.x - extent.x, extent.w - a.w),
        y: extent.y + limit(a.y + p.y - d.start.y - extent.y, extent.h - a.h) });
    } else {
      const start = d.handle < 0 ? d.start : corners(a)[(d.handle + 2) % 4];
      if (Math.abs(p.x - start.x) >= 1 && Math.abs(p.y - start.y) >= 1) setCrop(bounds([start, p]));
    }
  }

  function resizeMove(e: PointerEvent, end = false) {
    const d = sizing.current;
    if (!d || d.id !== e.pointerId) return;
    const p = point(e);
    if (end) sizing.current = null;
    resizeOutput(resized(d.area, d.dir, Math.round(p.x - d.start.x), Math.round(p.y - d.start.y)), end);
  }
  function cancelResize() {
    sizing.current = null;
    resizeOutput(null);
  }
  const frame = framing ? area : crop ?? (preview ? preview.box : box);
  return <div ref={stage} className="sketch-stage">
    <div className="sketch-page" style={{ backgroundPosition: left + "px " + top + "px" }}>
      <div className="sketch-output" style={place(area)}>
        {(!crop || framing) && !editing && RESIZE_DIRS.map((dir) => {
          const x = dir.includes("w") ? 0 : dir.includes("e") ? 1 : .5;
          const y = dir.includes("n") ? 0 : dir.includes("s") ? 1 : .5;
          // 선택한 개체의 모서리와 겹치면 개체 손잡이를 먼저 잡을 수 있게 한다.
          if (!framing && box && tool === "select" && !sizing.current && corners(box).some((p) =>
            Math.hypot(p.x - area.x - area.w * x, p.y - area.y - area.h * y) * scale < 12)) return null;
          return <button key={dir} type="button" data-output-handle={dir} aria-label={`내보낼 영역 ${edges[dir]} 크기 조절`}
            style={{ left: x * 100 + "%", top: y * 100 + "%", cursor: dir + "-resize" }}
            onPointerDown={(e) => {
              if (e.button !== 0 || sizing.current || drag.current || pan.current || trimming.current) return;
              e.preventDefault();
              e.currentTarget.focus({ preventScroll: true });
              e.currentTarget.setPointerCapture(e.pointerId);
              sizing.current = { id: e.pointerId, start: point(e), area, dir };
              resizeOutput(area);
            }}
            onPointerMove={(e) => resizeMove(e)} onPointerUp={(e) => resizeMove(e, true)}
            onLostPointerCapture={(e) => { if (sizing.current?.id === e.pointerId) cancelResize(); }}
            onKeyDown={(e) => {
              if (sizing.current) {
                if (e.key === "Escape") { e.preventDefault(); cancelResize(); }
                return;
              }
              const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              const dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
              if (dx || dy) { e.preventDefault(); resizeOutput(resized(area, dir, dx, dy), true); }
            }} />;
        })}
      </div>
      <canvas ref={canvas} width={Math.round(size.w * size.dpr)} height={Math.round(size.h * size.dpr)} data-output-width={area.w} data-output-height={area.h} tabIndex={0} aria-label="스케치 캔버스" data-tool={tool}
        onPointerDown={begin} onPointerMove={(e) => update(e)} onPointerUp={(e) => update(e, true)}
        onLostPointerCapture={(e) => { if (pan.current?.pointer === e.pointerId) pan.current = null; if (drag.current?.pointer === e.pointerId) { drag.current = null; setPreview(null); } }}
        onDoubleClick={() => {
          const s = selected[0];
          if (tool === "select" && selected.length === 1 && s.kind === "text") setEditing({ point: s, shape: s });
        }} />
      {crop && <div className="sketch-trim" aria-label={framing ? "내보낼 영역" : "자를 영역"} role="group"
        onPointerDown={(e) => {
          if (e.button !== 0 || trimming.current || sizing.current) return;
          const start = trimPoint(e);
          const handle = corners(crop).findIndex((p) => Math.hypot(p.x - start.x, p.y - start.y) * scale < (e.pointerType === "touch" ? 20 : 10));
          trimming.current = { id: e.pointerId, area: crop, start, handle: handle < 0 && contains(crop, start) ? -2 : handle };
          e.currentTarget.setPointerCapture(e.pointerId);
          canvas.current?.focus({ preventScroll: true });
        }}
        onPointerMove={trim} onPointerUp={trim} onLostPointerCapture={() => { trimming.current = null; }}>
        <div style={place(framing ? area : crop)} />
      </div>}
      {frame && <div className="sketch-frame" data-crop={crop ? "" : undefined} style={place(frame)}>
        {!framing && (crop || selected.length > 0) && <><i /><i /><i /><i /></>}
      </div>}
      {editing && <textarea autoFocus aria-label="스케치 텍스트" placeholder="텍스트 입력" maxLength={2000} defaultValue={editing.shape?.text}
        style={{ left: limit(left + editing.point.x * scale, Math.max(0, size.w - 220)), top: limit(top + editing.point.y * scale, Math.max(0, size.h - 82)) }}
        onBlur={(e) => finishText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            setEditing(null);
            requestAnimationFrame(() => canvas.current?.focus({ preventScroll: true }));
          }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); canvas.current?.focus({ preventScroll: true }); }
        }} />}
    </div>
  </div>;
}
