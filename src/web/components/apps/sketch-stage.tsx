import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { around, bounds, contains, corners, hitTest, paint, textSize, transform, type Box, type Ink, type Point, type Shape, type Tool } from "../../lib/sketch";

type Drag = { pointer: number; start: Point; group: Shape[]; handle: number; points: Point[]; tool: Tool };
const limit = (n: number, max: number) => Math.max(0, Math.min(n, max));

export function SketchStage({ base, shapes, selected, tool, ink, zoom, commit, select, setTool }: {
  base: HTMLCanvasElement; shapes: Shape[]; selected: Shape[]; tool: Tool; ink: Ink; zoom: number;
  commit: (next: Shape[], selection?: Shape[]) => void; select: (items: Shape[]) => void; setTool: (tool: Tool) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{ shapes: Shape[]; box?: Box } | null>(null);
  const [editing, setEditing] = useState<{ point: Point; shape?: Shape & { kind: "text" } } | null>(null);
  const [fit, setFit] = useState(1);
  const scale = fit * zoom;
  const width = base.width, height = base.height;
  const box = selected.length ? around(selected) : undefined;
  useLayoutEffect(() => {
    const element = stage.current!;
    const observer = new ResizeObserver(([entry]) => {
      const rect = entry.contentRect;
      setFit(Math.max(.01, Math.min(rect.width / width, rect.height / height)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width, height]);
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(base, 0, 0);
    paint(ctx, preview?.shapes ?? shapes);
  }, [base, shapes, preview, width, height]);

  function point(e: PointerEvent<HTMLCanvasElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: limit((e.clientX - rect.left) * width / rect.width, width), y: limit((e.clientY - rect.top) * height / rect.height, height) };
  }
  function begin(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 || drag.current || editing) return;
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
          ? { ...before, x: limit(before.x + dx, width - before.w), y: limit(before.y + dy, height - before.h) }
          : bounds([corners(before)[(handle + 2) % 4], p]);
        next = shapes.map((s) => {
          if (!group.includes(s)) return s;
          const moved = transform(s, before, after);
          picked.push(moved);
          return moved;
        });
        outline = after;
      }
    } else if (active !== "text") {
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
    const ratio = Math.min(1, width / size.w, height / size.h);
    const w = size.w * ratio, h = size.h * ratio;
    const item: Shape = { ...ink, x: limit(point.x, width - w), y: limit(point.y, height - h), w, h, ...shape, kind: "text", text };
    setTool("select");
    commit(shape ? shapes.map((s) => s === shape ? item : s) : [...shapes, item], [item]);
  }

  const frame = preview ? preview.box : box;
  return <div ref={stage} className="sketch-stage">
    <div className="sketch-page" style={{ width: width * scale, height: height * scale }}>
      <canvas ref={canvas} width={width} height={height} tabIndex={0} aria-label="스케치 캔버스" data-tool={tool}
        onPointerDown={begin} onPointerMove={(e) => update(e)} onPointerUp={(e) => update(e, true)}
        onLostPointerCapture={(e) => { if (drag.current?.pointer === e.pointerId) { drag.current = null; setPreview(null); } }}
        onDoubleClick={() => {
          const s = selected[0];
          if (tool === "select" && selected.length === 1 && s.kind === "text") setEditing({ point: s, shape: s });
        }} />
      {frame && <div className="sketch-frame" style={{ left: frame.x * scale, top: frame.y * scale, width: frame.w * scale, height: frame.h * scale }}>
        {selected.length > 0 && <><i /><i /><i /><i /></>}
      </div>}
      {editing && <textarea autoFocus aria-label="스케치 텍스트" placeholder="텍스트 입력" maxLength={2000} defaultValue={editing.shape?.text}
        style={{ left: limit(editing.point.x * scale, width * scale - 220), top: limit(editing.point.y * scale, height * scale - 82) }}
        onBlur={(e) => finishText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") { e.preventDefault(); setEditing(null); }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
        }} />}
    </div>
  </div>;
}
