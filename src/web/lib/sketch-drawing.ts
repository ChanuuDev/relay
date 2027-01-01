import { blobUrl, noteOfFile, type NoteInit } from "./note-files";
import type { Items, Note } from "./notes";
import { bitmapPng, type Box, type Shape } from "./sketch";
import type { Sheet } from "./sketch-window";

/* 도면: 다시 고칠 수 있는 스케치. 그림으로도 보이도록 PNG 안에 개체 정보를 함께 담는다.
 * PNG는 모르는 보조 조각을 건너뛰므로 메모·뷰어·다른 프로그램에서는 그대로 그림이고, Relay 스케치로 열면 개체가 살아난다.
 * 조각 내용: JSON 길이(4바이트) · JSON · 그 안의 images 길이만큼 이어 붙인 PNG들(첫 장은 바탕). */

/** 보조·비공개·복사해도 되는 조각이라는 뜻을 대소문자에 담은 이름(PNG 명세 5.4). */
const CHUNK = "rlSk";
/** 메모 목록에서 도면만 고르는 표지. 그림 메모는 본문을 화면에 보이지 않는다. */
const MARK = "Relay 도면";
export const isDrawing = (note: Note) => note.file?.format === "image" && note.body === MARK;
export const drawingName = (title: string) => title.replace(/\.png$/i, "");
/** 같은 폴더에 같은 이름으로 저장한 도면. 있으면 새로 만들지 않고 덮어쓴다. 폴더를 주지 않으면 모든 폴더에서 찾는다. */
export const findDrawing = (items: Items, folder: string | null | undefined, name: string) => Object.values(items)
  .find((item): item is Note => item.kind === "note" && (folder === undefined || item.parentId === folder) && isDrawing(item) && drawingName(item.title) === name);

type Stored = { version: 1; background: boolean; area: Box; shapes: unknown[]; images: number[] };
const NOT_READ = "도면을 읽지 못했습니다. 더 새로운 Relay에서 저장했거나 파일이 손상됐을 수 있습니다.";

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes: Uint8Array) {
  let crc = ~0;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** PNG의 마지막 조각(IEND) 앞에 도면 정보를 넣는다. */
export function embed(png: Uint8Array, data: Uint8Array) {
  const chunk = new Uint8Array(data.length + 12);
  chunk.set(new TextEncoder().encode(CHUNK), 4);
  chunk.set(data, 8);
  viewOf(chunk).setUint32(0, data.length);
  viewOf(chunk).setUint32(data.length + 8, crc32(chunk.subarray(4, data.length + 8)));
  const end = png.length - 12;
  return new Blob([png.slice(0, end), chunk, png.slice(end)], { type: "image/png" });
}
/** PNG에서 도면 정보를 찾는다. 평범한 그림이면 null이다. */
export function extract(png: Uint8Array): Uint8Array | null {
  const view = viewOf(png);
  if (png.length < 20 || view.getUint32(0) !== 0x89504e47) return null;
  for (let at = 8; at + 12 <= png.length;) {
    const size = view.getUint32(at);
    if (at + 12 + size > png.length) return null;
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === CHUNK) return png.subarray(at + 8, at + 8 + size);
    at += size + 12;
  }
  return null;
}

/** 스케치를 도면 메모로 만든다. 같은 그림을 여러 번 썼어도 한 번만 담는다. */
export async function drawingNote(sheet: Sheet, preview: File): Promise<NoteInit> {
  const bitmaps = [sheet.base];
  const shapes = sheet.shapes.map((shape) => {
    if (shape.kind !== "image") return shape;
    if (!bitmaps.includes(shape.image)) bitmaps.push(shape.image);
    return { ...shape, image: bitmaps.indexOf(shape.image) };
  });
  const images = await Promise.all(bitmaps.map(bitmapPng));
  const stored: Stored = { version: 1, background: sheet.background, area: sheet.area, shapes, images: images.map((blob) => blob.size) };
  const json = new TextEncoder().encode(JSON.stringify(stored));
  const size = new Uint8Array(4);
  viewOf(size).setUint32(0, json.length);
  const data = new Uint8Array(await new Blob([size, json, ...images]).arrayBuffer());
  const png = embed(new Uint8Array(await preview.arrayBuffer()), data);
  return { ...await noteOfFile(new File([png], preview.name, { type: png.type })), body: MARK };
}

const box = (value: unknown): value is Box => !!value && typeof value === "object"
  && ["x", "y", "w", "h"].every((key) => Number.isFinite((value as Record<string, unknown>)[key]));

/** 그림 주소에서 도면을 되살린다. 도면이 아니거나 내용을 받을 수 없는 그림이면 null이고, 도면인데 읽지 못하면 오류다. */
export async function readDrawing(src: string): Promise<Sheet | null> {
  // 바깥 주소의 그림은 내용을 읽을 수 없다.
  const url = new URL(src, location.href);
  if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin) return null;
  const response = await fetch(src).catch(() => null);
  if (!response?.ok) return null;
  const data = extract(new Uint8Array(await response.arrayBuffer()));
  if (!data) return null;
  try {
    let at = 4 + viewOf(data).getUint32(0);
    const stored = JSON.parse(new TextDecoder().decode(data.subarray(4, at))) as Stored;
    if (stored.version !== 1 || !box(stored.area) || !Array.isArray(stored.shapes) || !stored.shapes.every(box)) throw new Error();
    const images = await Promise.all(stored.images.map((size) => {
      const bytes = data.slice(at, at += size);
      return createImageBitmap(new Blob([bytes], { type: "image/png" }));
    }));
    const shapes = stored.shapes.map((value) => {
      const shape = value as Shape & { image?: unknown };
      if ("points" in shape && !(Array.isArray(shape.points) && shape.points.length && shape.points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)))) throw new Error();
      if (shape.kind !== "image") return shape;
      const image = images[shape.image as unknown as number];
      if (!image) throw new Error();
      return { ...shape, image };
    });
    if (!images[0]) throw new Error();
    return { base: images[0], background: stored.background, area: stored.area, shapes };
  } catch { throw new Error(NOT_READ); }
}

/** 메모에 저장한 도면을 연다. */
export async function openDrawing(id: string | null, items: Items): Promise<Sheet> {
  const note = id ? items[id] : undefined;
  const sheet = note?.kind === "note" && note.file && note.file.format !== "text" ? await readDrawing(blobUrl(note.file)) : null;
  if (!sheet) throw new Error(NOT_READ);
  return { ...sheet, title: drawingName((note as Note).title) };
}
