/* 메모에 올리는 파일. 트리에 놓거나 「파일 올리기」로 고르면 파일마다 메모 하나가 된다.
 * - .txt·.md는 Markdown 메모로 바뀐다(본문 칸에 놓으면 그 내용만 커서 자리에 들어간다).
 * - 그 밖의 글·소스 코드 파일은 내용을 그대로 담은 글 파일 메모가 되어 고칠 수 있다.
 * - 그림·PDF는 내용을 서버에 올리고 읽기만 하는 파일 메모가 된다. */
import { MAX_FILE_BYTES, NOTE_FILES_PATH, blobFormat, blobTypeOf, noteFileUrl, type NoteBlob, type NoteFile, type NoteFileInfo } from "@relay/core";
import { base64Of, storable } from "./note-images";

const MAX_TITLE = 200;
/** 메모 본문 한도(@relay/core MAX_BODY와 같다). */
export const MAX_TEXT = 200_000;
const TEXT_NAME = /\.(?:txt|text|md|markdown|mdown|mkd)$/i;
const MARKDOWN_NAME = /\.(?:md|markdown|mdown|mkd)$/i;
const MB = MAX_FILE_BYTES / 1024 / 1024;

/** 끌고 들어오는 것이 바깥 파일인지. 끄는 동안에는 파일 이름을 볼 수 없어 형식(type)만 본다. */
export const isFileDrag = (data: DataTransfer | null) => Boolean(data && Array.from(data.types).includes("Files"));

/** 놓은 파일에서 메모로 읽을 글 파일(.txt·.md)만 고른다. */
export const textFilesOf = (files: FileList | File[] | null | undefined) => Array.from(files ?? []).filter((file) => TEXT_NAME.test(file.name));
export const isMarkdownFile = (file: File) => MARKDOWN_NAME.test(file.name);

/** 파일 내용을 글로 읽는다. BOM이 없으면 UTF-8로 읽고, UTF-8이 아니면 Windows 한국어 메모장 기본값(CP949)으로 읽는다. 줄 끝은 \n으로 맞춘다. */
export async function readTextFile(file: File): Promise<string> {
  // 본문 한도(글자 수)를 넘을 것이 뻔한 큰 파일은 읽지 않는다. UTF-8 한글은 한 글자가 3바이트다.
  if (file.size > MAX_TEXT * 3) throw new Error(`본문은 ${MAX_TEXT.toLocaleString("ko-KR")}자까지 넣을 수 있습니다.`);
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { throw new Error("파일을 읽지 못했습니다."); }
  let text: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  else {
    const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start)); }
    catch { text = new TextDecoder("euc-kr").decode(bytes); }
  }
  text = text.replace(/\r\n?/g, "\n");
  if (text.includes("\u0000")) throw new NotTextError();
  if (text.length > MAX_TEXT) throw new Error(`본문은 ${MAX_TEXT.toLocaleString("ko-KR")}자까지 넣을 수 있습니다.`);
  return text;
}
/** 글로 읽을 수 없는 파일(NUL이 든 이진 내용). */
class NotTextError extends Error { constructor() { super("글 파일이 아닙니다."); } }

/** 글 파일 하나로 만들 메모. 제목은 파일 이름(확장자 뺌)이고,
 *  Markdown 파일이 제목 1(# 제목) 한 줄로 시작하면 그 줄을 제목으로 삼아 본문에서 뺀다(메모 내려받기 파일을 다시 넣어도 제목이 겹치지 않는다). */
export function noteOfText(fileName: string, text: string): { title: string; body: string } {
  let title = fileName.replace(/\.[^.]+$/, "").trim();
  let body = text;
  if (MARKDOWN_NAME.test(fileName)) {
    const heading = /^\s*# +(.+?)\s*#*\s*(?:\n|$)/.exec(body);
    if (heading?.[1]) { title = heading[1]; body = body.slice(heading[0].length); }
  }
  return { title: title.slice(0, MAX_TITLE), body: body.replace(/^\n+/, "").replace(/\s+$/, "") };
}

/** 글 파일들을 차례로 읽는다. 읽지 못한 파일은 이름과 까닭을 따로 돌려준다. */
export async function readTextFiles(files: File[]) {
  const texts: Array<{ file: File; text: string }> = [];
  const failures: Array<{ name: string; reason: string }> = [];
  for (const file of files) {
    try { texts.push({ file, text: await readTextFile(file) }); }
    catch (error) { failures.push({ name: file.name, reason: error instanceof Error ? error.message : "알 수 없는 오류입니다." }); }
  }
  return { texts, failures };
}

/** 읽지 못한 파일 안내. */
export const textFailure = (failures: Array<{ name: string; reason: string }>) =>
  failures.length === 1 ? `‘${failures[0]!.name}’을(를) 넣지 못했습니다: ${failures[0]!.reason}` : `파일 ${failures.length}개를 넣지 못했습니다: ${failures[0]!.reason}`;
/** 본문 칸에 놓은 글 파일들의 내용. 파일 이름 없이 내용만 빈 줄로 잇는다. */
export const joinTexts = (texts: Array<{ text: string }>) => texts.map(({ text }) => text.replace(/^\n+/, "").replace(/\s+$/, "")).filter(Boolean).join("\n\n");

// ── 파일 메모 ───────────────────────────────────────────────

/** 「파일 올리기」가 고르게 할 형식. 글·소스 코드는 확장자가 너무 많아 모든 파일을 보이고, 올릴 때 내용으로 가린다. */
export const NOT_SUPPORTED = "올릴 수 없는 형식입니다. 글·소스 코드, 그림(PNG·JPEG·GIF·WebP·AVIF), PDF를 올릴 수 있습니다.";

/** 이름으로 보아 그림인 파일. 내용 서명이 맞지 않아도 글로 읽지 않고 그림으로 바꿔 본다(바꾸지 못하면 올리지 않는다). */
const BLOB_IMAGE_NAME = /\.(png|jpe?g|gif|webp|avif|bmp|ico|tiff?|heic)$/i;

let support: Promise<NoteFileInfo> | null = null;
/** 이 서버가 파일 메모를 아는지 묻는다. 모르는 서버(옛 판)에 파일 메모를 보내면 file 속성이 버려져 일반 메모로 남으므로, 올리기 전에 확인한다. 답은 기억하고 실패는 다음에 다시 묻는다. */
export function fileSupport(): Promise<NoteFileInfo> {
  support ??= (async () => {
    let response: Response;
    try { response = await fetch(NOTE_FILES_PATH, { cache: "no-store" }); } catch { throw new Error("Relay 서버에 연결할 수 없습니다."); }
    if (response.status === 404 || response.status === 405) throw new Error("이 서버는 아직 파일 올리기를 지원하지 않습니다. Relay 서버를 새 버전으로 올려 주세요.");
    if (!response.ok) throw new Error(`서버가 파일 올리기를 받지 않습니다(${response.status}).`);
    return await response.json() as NoteFileInfo;
  })();
  support.catch(() => { support = null; });
  return support;
}

/** 그림·PDF의 내용을 서버에 올린다. 같은 내용은 서버에 한 번만 남는다. */
async function uploadBlob(blob: Blob): Promise<NoteBlob> {
  let response: Response;
  try {
    response = await fetch(NOTE_FILES_PATH, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: await base64Of(blob) }) });
  } catch { throw new Error("Relay 서버에 연결할 수 없습니다."); }
  if (!response.ok) {
    let message = `서버가 파일을 받지 않았습니다(${response.status}).`;
    try { const data = await response.json() as { error?: { message?: unknown } }; if (typeof data.error?.message === "string") message = data.error.message; } catch { /* 기본 문구를 쓴다. */ }
    throw new Error(message);
  }
  return await response.json() as NoteBlob;
}

/** 파일 하나로 만들 메모. file이 없으면 Markdown 메모(.txt·.md)다. */
export type NoteInit = { title: string; body: string; file?: NoteFile };
export async function noteOfFile(file: File): Promise<NoteInit> {
  if (TEXT_NAME.test(file.name)) return noteOfText(file.name, await readTextFile(file));
  let head: Uint8Array;
  try { head = new Uint8Array(await file.slice(0, 32).arrayBuffer()); } catch { throw new Error("파일을 읽지 못했습니다."); }
  let blob: Blob = file, name = file.name;
  let type = blobTypeOf(head);
  // 서버가 받지 않는 그림(BMP·ICO 등)은 PNG로 바꿔 올린다. SVG는 글이므로 소스로 올려 고칠 수 있게 한다.
  if (!type && file.type !== "image/svg+xml" && (file.type.startsWith("image/") || BLOB_IMAGE_NAME.test(name))) {
    blob = await storable(file);
    type = "image/png";
    name = `${name.replace(/\.[^.]+$/, "")}.png`;
  }
  // 이름은 PDF인데 내용이 PDF가 아니면 글로 읽지 않는다(깨진 파일이 소스 코드처럼 올라가지 않도록).
  if (!type && (file.type === "application/pdf" || /\.pdf$/i.test(name))) throw new Error("PDF 파일이 아니거나 손상됐습니다.");
  if (type) {
    if (blob.size > MAX_FILE_BYTES) throw new Error(`파일은 ${MB}MB까지 올릴 수 있습니다.`);
    await fileSupport();
    const saved = await uploadBlob(blob);
    return { title: name.slice(0, MAX_TITLE), body: "", file: { format: blobFormat(saved.type), blob: saved.id, type: saved.type, size: saved.size } };
  }
  let text: string;
  try { text = await readTextFile(file); }
  catch (error) { throw error instanceof NotTextError ? new Error(NOT_SUPPORTED) : error; }
  await fileSupport();
  return { title: name.slice(0, MAX_TITLE), body: text, file: { format: "text" } };
}

/** 파일들을 차례로 메모로 바꾼다. 바꾸지 못한 파일은 이름과 까닭을 따로 돌려준다. */
export async function notesOfFiles(files: File[]) {
  const notes: NoteInit[] = [];
  const failures: Array<{ name: string; reason: string }> = [];
  for (const file of files) {
    try { notes.push(await noteOfFile(file)); }
    catch (error) { failures.push({ name: file.name, reason: error instanceof Error ? error.message : "알 수 없는 오류입니다." }); }
  }
  return { notes, failures };
}

/** 올린 그림·PDF의 내용 주소. */
export const blobUrl = (file: Extract<NoteFile, { blob: string }>) => noteFileUrl(file.blob);

/** 올린 그림·PDF의 내용을 읽는다(PDF 보기·내려받기). */
export async function readBlob(file: Extract<NoteFile, { blob: string }>, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  let response: Response;
  try { response = await fetch(blobUrl(file), { signal }); }
  catch (error) { if ((error as { name?: string })?.name === "AbortError") throw error; throw new Error("Relay 서버에 연결할 수 없습니다."); }
  if (!response.ok) throw new Error(response.status === 404 ? "파일 내용이 서버에 없습니다." : `파일을 읽지 못했습니다(${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** 파일 메모를 원래 이름으로 내려받는다. 글 파일은 지금 본문을, 그림·PDF는 올린 내용을 그대로 준다. */
export async function downloadFile(name: string, body: string, file: NoteFile) {
  const blob = file.format === "text" ? new Blob([body], { type: "text/plain;charset=utf-8" }) : new Blob([await readBlob(file)], { type: file.type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
