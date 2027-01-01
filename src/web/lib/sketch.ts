/** 그림판 좌표는 내보낼 PNG의 픽셀 기준이다. 선택선과 손잡이는 별도로 그린다. */
export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export type Tool = "select" | "hand" | "pen" | "line" | "rect" | "ellipse" | "arrow" | "table" | "text";
export type View = Box & { zoom: number };
export const zoomLimit = (zoom: number) => Math.max(.05, Math.min(32, zoom));
export type Ink = { color: string; weight: number; cross: boolean; rows: number; cols: number };
export type Shape = Ink & Box & (
  | { kind: "pen" | "line" | "arrow"; points: Point[] }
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

/** 크기 조절 손잡이. x·y는 움직이는 변(-1은 왼쪽·위, 1은 오른쪽·아래, 0은 그대로)이고 앞의 네 개가 모서리다. */
export type Grip = { dir: "nw" | "ne" | "se" | "sw" | "n" | "e" | "s" | "w"; x: -1 | 0 | 1; y: -1 | 0 | 1 };
export const GRIPS: readonly Grip[] = [
  { dir: "nw", x: -1, y: -1 }, { dir: "ne", x: 1, y: -1 }, { dir: "se", x: 1, y: 1 }, { dir: "sw", x: -1, y: 1 },
  { dir: "n", x: 0, y: -1 }, { dir: "e", x: 1, y: 0 }, { dir: "s", x: 0, y: 1 }, { dir: "w", x: -1, y: 0 },
];
export const gripPoint = (b: Box, g: Grip): Point => ({ x: b.x + b.w * (g.x + 1) / 2, y: b.y + b.h * (g.y + 1) / 2 });
/** 화면에서 짧은 변에는 가운데 손잡이를 두지 않아 모서리와 겹치지 않게 한다. */
export const gripsOf = (b: Box, scale: number) => GRIPS.filter((g) => (g.x || b.w * scale >= 36) && (g.y || b.h * scale >= 36));

type Axis = "x" | "y";
const sizes = { x: "w", y: "h" } as const, crosses = { x: "y", y: "x" } as const;
/** same이면 대상의 선이 아니라 크기에 맞춘 것이다. */
type Magnet = { delta: number; line: number; same?: boolean };
/** 한 축에서 가장 가까운 자석을 찾는다. 감도와 인접 범위는 화면 픽셀 기준이다. */
function nearest(axis: Axis, box: Box, targets: Box[], scale: number, magnets: (target: Box) => Magnet[]) {
  const cross = crosses[axis], extent = sizes[cross];
  let best: Magnet & { gap: number; target: Box } | undefined;
  for (const target of targets) {
    const gap = Math.max(0, box[cross] - target[cross] - target[extent], target[cross] - box[cross] - box[extent]);
    if (gap * scale > 240) continue;
    for (const magnet of magnets(target)) {
      const distance = Math.abs(magnet.delta);
      if (distance * scale > 5) continue;
      const closer = best ? Math.abs(best.delta) - distance : Infinity;
      if (!best || closer > 1e-6 || (closer > -1e-6 && gap < best.gap)) best = { ...magnet, gap, target };
    }
  }
  return best;
}
/** 맞춘 선을 두 개체에 걸쳐 긋는다. */
function guideLine(axis: Axis, line: number, a: Box, b: Box, scale: number): Box {
  const cross = crosses[axis], extent = sizes[cross];
  const start = Math.min(a[cross], b[cross]) - 8 / scale;
  const end = Math.max(a[cross] + a[extent], b[cross] + b[extent]) + 8 / scale;
  return axis === "x" ? { x: line, y: start, w: 0, h: end - start } : { x: start, y: line, w: end - start, h: 0 };
}
/** 크기가 같은 두 개체의 너비나 높이를 각각 표시한다. */
const guideSize = (axis: Axis, b: Box): Box => axis === "x" ? { x: b.x, y: b.y + b.h / 2, w: b.w, h: 0 } : { x: b.x + b.w / 2, y: b.y, w: 0, h: b.h };

/** 선택 전체를 한 덩어리로 옮긴다. */
export function snapMove(box: Box, targets: Box[], scale: number) {
  const guides: Box[] = [];
  function offset(axis: Axis) {
    const size = sizes[axis];
    const best = nearest(axis, box, targets, scale, (target) => [0, .5, 1].map((factor) => {
      const line = target[axis] + target[size] * factor;
      return { line, delta: line - (box[axis] + box[size] * factor) };
    }));
    if (!best) return 0;
    guides.push(guideLine(axis, best.line, box, best.target, scale));
    return best.delta;
  }
  return { box: { ...box, x: box.x + offset("x"), y: box.y + offset("y") }, guides };
}

/** 잡은 변만 옮긴다. 인접 개체의 양 끝·가운데 선이나 같은 너비·높이에 가까워지면 거기에 맞춘다. */
export function snapResize(from: Box, grip: Grip, dx: number, dy: number, targets: Box[], scale: number) {
  const box = { ...from };
  const stretch = (axis: Axis, fixed: number, edge: number) => {
    box[axis] = Math.min(fixed, edge);
    box[sizes[axis]] = Math.max(1, Math.abs(edge - fixed));
  };
  const sides = (["x", "y"] as const).filter((axis) => grip[axis]).map((axis) => {
    const start = from[axis], end = start + from[sizes[axis]], by = axis === "x" ? dx : dy;
    const side = grip[axis] < 0 ? { axis, fixed: end, edge: start + by } : { axis, fixed: start, edge: end + by };
    stretch(axis, side.fixed, side.edge);
    return side;
  });
  const found = sides.map(({ axis, fixed, edge }) => {
    const size = sizes[axis];
    const best = nearest(axis, box, targets, scale, (target) => [
      ...[0, .5, 1].map((factor) => target[axis] + target[size] * factor).map((line) => ({ line, delta: line - edge })),
      { line: 0, delta: fixed + (edge < fixed ? -1 : 1) * target[size] - edge, same: true },
      // 개체를 납작하게 만드는 선에는 붙지 않는다.
    ].filter(({ delta }) => Math.abs(edge + delta - fixed) > 1));
    if (best) stretch(axis, fixed, edge + best.delta);
    return { axis, best };
  });
  return { box, guides: found.flatMap(({ axis, best }) => !best ? [] : best.same
    ? [guideSize(axis, best.target), guideSize(axis, box)] : [guideLine(axis, best.line, box, best.target, scale)]) };
}

const SLOPE = Math.tan(5 * Math.PI / 180);
/** 수평이나 수직에서 5도 안으로 기운 선을 곧게 편다. */
export function straighten(from: Point, to: Point): Point {
  const dx = Math.abs(to.x - from.x), dy = Math.abs(to.y - from.y);
  return dy <= dx * SLOPE ? { x: to.x, y: from.y } : dx <= dy * SLOPE ? { x: from.x, y: to.y } : to;
}
/** 곧게 편 선의 안내선. 선보다 조금 길게 그어 붙은 것을 알린다. */
export function straightGuide(a: Point, b: Point, scale: number): Box[] {
  if (a.x !== b.x && a.y !== b.y) return [];
  const pad = 16 / scale, x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return [a.y === b.y ? { x: x - pad, y, w: Math.abs(a.x - b.x) + 2 * pad, h: 0 } : { x, y: y - pad, w: 0, h: Math.abs(a.y - b.y) + 2 * pad }];
}
/** 두 끝점으로 고치는 개체(선·화살표). */
export const isSegment = (s: Shape): s is Shape & { points: Point[] } => s.kind === "line" || s.kind === "arrow";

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
  return canvasPng(canvas).then((blob) => new File([blob], name + ".png", { type: "image/png" }));
}

const canvasPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
  if (blob) resolve(blob);
  else reject(new Error("그림을 PNG로 만들지 못했습니다."));
}, "image/png"));
/** 바탕이나 붙인 그림을 투명한 곳까지 그대로 PNG로 만든다. */
export function bitmapPng(image: ImageBitmap) {
  const canvas = paper(image.width, image.height);
  canvas.getContext("2d")!.drawImage(image, 0, 0);
  return canvasPng(canvas);
}
