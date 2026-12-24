/** 그림판 좌표는 내보낼 PNG의 픽셀 기준이다. 선택선과 손잡이는 별도로 그린다. */
export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export type Tool = "select" | "hand" | "pen" | "rect" | "ellipse" | "arrow" | "table" | "text";
export type View = Box & { zoom: number };
export const zoomLimit = (zoom: number) => Math.max(.05, Math.min(32, zoom));
export type Ink = { color: string; weight: number; cross: boolean; rows: number; cols: number };
export type Shape = Ink & Box & (
  | { kind: "pen" | "arrow"; points: Point[] }
  | { kind: "ellipse" | "rect" | "table" }
  | { kind: "text"; text: string; align?: "left" | "center" | "right"; vertical?: "top" | "middle" | "bottom" }
  | { kind: "image"; image: ImageBitmap; crop?: Box }
);

export function bounds(points: Point[]): Box {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    right = Math.max(right, p.x); bottom = Math.max(bottom, p.y);
  }
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

export const around = (items: Box[]) => bounds(items.flatMap((p) => [p, { x: p.x + p.w, y: p.y + p.h }]));
export const contains = (b: Box, p: Point, pad = 0) => p.x >= b.x - pad && p.y >= b.y - pad && p.x <= b.x + b.w + pad && p.y <= b.y + b.h + pad;
export const corners = (b: Box) => [b, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }];

export function transform(shape: Shape, from: Box, to: Box): Shape {
  const sx = to.w / from.w, sy = to.h / from.h;
  const point = (p: Point) => ({ x: to.x + (p.x - from.x) * sx, y: to.y + (p.y - from.y) * sy });
  const box = { ...point(shape), w: shape.w * sx, h: shape.h * sy };
  if ("points" in shape) return { ...shape, ...box, points: shape.points.map(point) };
  return { ...shape, ...box };
}

/** 선택 전체를 한 덩어리로 옮긴다. 자석의 감도와 인접 범위는 화면 픽셀 기준이다. */
export function snapMove(box: Box, targets: Box[], scale: number) {
  const guides: Box[] = [];
  function offset(axis: "x" | "y") {
    const size = axis === "x" ? "w" : "h";
    const cross = axis === "x" ? "y" : "x", extent = axis === "x" ? "h" : "w";
    let best: { delta: number; gap: number; line: number; target: Box } | undefined;
    for (const target of targets) {
      const gap = Math.max(0, box[cross] - target[cross] - target[extent], target[cross] - box[cross] - box[extent]);
      if (gap * scale > 240) continue;
      for (const factor of [0, .5, 1]) {
        const line = target[axis] + target[size] * factor;
        const delta = line - (box[axis] + box[size] * factor);
        const distance = Math.abs(delta);
        if (distance * scale > 5) continue;
        if (!best || distance < Math.abs(best.delta) || (distance === Math.abs(best.delta) && gap < best.gap)) {
          best = { delta, gap, line, target };
        }
      }
    }
    if (!best) return 0;
    const { target, line, delta } = best;
    const start = Math.min(box[cross], target[cross]) - 8 / scale;
    const end = Math.max(box[cross] + box[extent], target[cross] + target[extent]) + 8 / scale;
    guides.push(axis === "x" ? { x: line, y: start, w: 0, h: end - start } : { x: start, y: line, w: end - start, h: 0 });
    return delta;
  }
  return { box: { ...box, x: box.x + offset("x"), y: box.y + offset("y") }, guides };
}

export type Arrangement = "left" | "center" | "right" | "top" | "middle" | "bottom" | "horizontal" | "vertical";
/** 선택한 개체의 바깥 경계를 유지하고, 크기가 다른 개체도 가장자리 사이의 간격을 맞춘다. */
export function arrange(items: Shape[], mode: Arrangement) {
  const box = around(items);
  if (mode === "horizontal" || mode === "vertical") {
    const axis = mode === "horizontal" ? "x" : "y", size = axis === "x" ? "w" : "h";
    const gap = (box[size] - items.reduce((sum, s) => sum + s[size], 0)) / (items.length - 1);
    let cursor = box[axis];
    const positions = new Map<Shape, number>();
    for (const s of [...items].sort((a, b) => a[axis] - b[axis])) {
      positions.set(s, cursor);
      cursor += s[size] + gap;
    }
    return items.map((s) => transform(s, s, { ...s, [axis]: positions.get(s)! }));
  }
  const axis = mode === "left" || mode === "center" || mode === "right" ? "x" : "y";
  const size = axis === "x" ? "w" : "h";
  const factor = mode === "left" || mode === "top" ? 0 : mode === "right" || mode === "bottom" ? 1 : .5;
  return items.map((s) => transform(s, s, { ...s, [axis]: box[axis] + (box[size] - s[size]) * factor }));
}

/** 원본 픽셀을 보존해 연속 자르기와 실행 취소에서 다시 인코딩하지 않는다. */
export function cropImage(s: Shape & { kind: "image" }, area: Box): Shape {
  const src = s.crop ?? { x: 0, y: 0, w: s.image.width, h: s.image.height };
  const sx = src.w / s.w, sy = src.h / s.h;
  return { ...s, ...area, crop: {
    x: src.x + (area.x - s.x) * sx, y: src.y + (area.y - s.y) * sy, w: area.w * sx, h: area.h * sy,
  } };
}

function outline(s: Shape) {
  const { x, y, w, h } = s;
  const path = new Path2D();
  if ("points" in s) {
    const [a, b] = s.points;
    path.moveTo(a.x, a.y);
    for (const p of s.points) path.lineTo(p.x, p.y);
    if (s.kind === "arrow" && b) {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const len = Math.min(Math.hypot(b.y - a.y, b.x - a.x) * .48, s.weight * 3 + 12);
      for (const turn of [-.5, .5]) {
        path.moveTo(b.x, b.y);
        path.lineTo(b.x - Math.cos(angle + turn) * len, b.y - Math.sin(angle + turn) * len);
      }
    }
  } else {
    if (s.kind === "ellipse") path.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
    else path.rect(x, y, w, h);
    if (s.kind === "table") {
      for (let i = 1; i < s.rows; i++) { path.moveTo(x, y + h * i / s.rows); path.lineTo(x + w, y + h * i / s.rows); }
      for (let i = 1; i < s.cols; i++) { path.moveTo(x + w * i / s.cols, y); path.lineTo(x + w * i / s.cols, y + h); }
    } else if (s.cross) {
      const dx = s.kind === "ellipse" ? (1 - Math.SQRT1_2) / 2 : 0;
      for (const left of [dx, 1 - dx]) {
        path.moveTo(x + w * left, y + h * dx);
        path.lineTo(x + w * (1 - left), y + h * (1 - dx));
      }
    }
  }
  return path;
}

export function hitTest(ctx: CanvasRenderingContext2D, shapes: Shape[], p: Point, tolerance: number) {
  let inside: Shape | undefined;
  ctx.save();
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (!contains(s, p, tolerance + s.weight) && s.kind !== "arrow") continue;
    if (s.kind === "image" || s.kind === "text") { inside ??= s; break; }
    const path = outline(s);
    ctx.lineWidth = s.weight + 2 * tolerance;
    ctx.lineCap = "round";
    if (ctx.isPointInStroke(path, p.x, p.y)) { inside = s; break; }
    if (!("points" in s) && ctx.isPointInPath(path, p.x, p.y)) inside ??= s;
  }
  ctx.restore();
  return inside;
}

const FONT = '500 32px "Pretendard", system-ui, sans-serif';
export function textSize(ctx: CanvasRenderingContext2D, text: string) {
  ctx.font = FONT;
  const lines = text.split("\n");
  return { w: Math.ceil(Math.max(1, ...lines.map((line) => ctx.measureText(line).width))), h: lines.length * 42 };
}

export function paint(ctx: CanvasRenderingContext2D, shapes: Shape[]) {
  ctx.lineJoin = ctx.lineCap = "round";
  for (const s of shapes) {
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineWidth = s.weight;
    if (s.kind === "image") {
      const c = s.crop;
      if (c) ctx.drawImage(s.image, c.x, c.y, c.w, c.h, s.x, s.y, s.w, s.h);
      else ctx.drawImage(s.image, s.x, s.y, s.w, s.h);
    }
    else if (s.kind === "text") {
      const size = textSize(ctx, s.text);
      ctx.save();
      const scale = Math.min(1, s.w / size.w, s.h / size.h);
      const left = s.align === "right" ? s.w : s.align === "center" ? s.w / 2 : 0;
      const gap = s.h - size.h * scale;
      const top = s.vertical === "bottom" ? gap : s.vertical === "middle" ? gap / 2 : 0;
      ctx.textAlign = s.align ?? "left";
      ctx.translate(s.x + left, s.y + top);
      ctx.scale(scale, scale);
      s.text.split("\n").forEach((line, i) => ctx.fillText(line, 0, 32 + 42 * i));
      ctx.restore();
    } else ctx.stroke(outline(s));
  }
}

export function paper(w = 1440, h = 900) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w)); canvas.height = Math.max(1, Math.round(h));
  return canvas;
}

/** 대형 원본에서 편집·내보내기용 캔버스가 무한정 커지지 않도록 한다. */
export function imagePaper(image: HTMLImageElement, turn = 0) {
  const w = image.naturalWidth, h = image.naturalHeight;
  if (!w || !h) throw new Error("그림을 읽지 못했습니다.");
  const scale = Math.min(4096 / Math.max(w, h), Math.sqrt(10_000_000 / (w * h)), Math.max(1, 1200 / Math.max(w, h)));
  const canvas = paper((turn % 2 ? h : w) * scale, (turn % 2 ? w : h) * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(turn * Math.PI / 2);
  ctx.drawImage(image, -w * scale / 2, -h * scale / 2, w * scale, h * scale);
  return canvas;
}

export function outputSize(area: Box) {
  const scale = Math.min(1, 8192 / Math.max(area.w, area.h), Math.sqrt(16_000_000 / (area.w * area.h)));
  return { w: Math.max(1, Math.round(area.w * scale)), h: Math.max(1, Math.round(area.h * scale)) };
}

export function exportPng(base: ImageBitmap, shapes: Shape[], area: Box, name: string) {
  const { w, h } = outputSize(area);
  const canvas = paper(w, h);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(w / area.w, h / area.h);
  ctx.translate(-area.x, -area.y);
  ctx.drawImage(base, 0, 0);
  paint(ctx, shapes);
  return new Promise<File>((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) reject(new Error("그림을 PNG로 만들지 못했습니다."));
    else resolve(new File([blob], name + ".png", { type: "image/png" }));
  }, "image/png"));
}
