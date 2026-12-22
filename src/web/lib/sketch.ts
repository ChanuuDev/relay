/** 그림판 좌표는 내보낼 PNG의 픽셀 기준이다. 선택선과 손잡이는 별도로 그린다. */
export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export type Tool = "select" | "pen" | "rect" | "ellipse" | "arrow" | "table" | "text";
export type Ink = { color: string; weight: number; cross: boolean; rows: number; cols: number };
export type Shape = Ink & Box & (
  | { kind: "pen" | "arrow"; points: Point[] }
  | { kind: "ellipse" | "rect" | "table" }
  | { kind: "text"; text: string }
  | { kind: "image"; image: HTMLCanvasElement }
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
    if (s.kind === "image") ctx.drawImage(s.image, s.x, s.y, s.w, s.h);
    else if (s.kind === "text") {
      const size = textSize(ctx, s.text);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.scale(s.w / size.w, s.h / size.h);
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

export function exportPng(base: HTMLCanvasElement, shapes: Shape[], name: string) {
  const canvas = paper(base.width, base.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(base, 0, 0);
  paint(ctx, shapes);
  return new Promise<File>((resolve, reject) => canvas.toBlob((blob) => {
    if (!blob) reject(new Error("그림을 PNG로 만들지 못했습니다."));
    else resolve(new File([blob], name + ".png", { type: "image/png" }));
  }, "image/png"));
}
