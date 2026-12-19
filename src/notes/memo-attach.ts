import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { blobFormat, blobTypeOf, checkImage, checkNoteFile, imageIdsIn, invalid, MAX_BODY, MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_NAME, noteImageUrl,
  type NoteItem, type NoteList } from "@relay/core";
import { appendLink, linkTarget } from "../web/lib/note-graph";
import { MemoIndex } from "./memo";

type Note = Extract<NoteItem, { kind: "note" }>;
type Options = { note?: string; folder?: string; image?: string; alt?: string; file?: string; link?: string };
export type Upload = { bytes: Buffer; sha256: string; inline: boolean };
type Attachment = { item: Note; action: "created" | "appended" | "unchanged"; upload?: Upload; sha256?: string; linkedId?: string };

function readBytes(file: string, limit: number) {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) invalid("첨부할 파일을 찾을 수 없습니다.");
  if (stat.size > limit) invalid("첨부 용량을 초과했습니다. 최대 " + limit / 1024 / 1024 + "MB까지 올릴 수 있습니다.");
  const bytes = readFileSync(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { bytes, sha256 };
}

function textOf(bytes: Buffer) {
  if (bytes.includes(0)) invalid("그림·PDF·UTF-8 글 파일만 올릴 수 있습니다.");
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { invalid("글 파일은 UTF-8로 저장해 주세요."); }
}

function folderFile(items: NoteItem[], parentId: string, file: string): Attachment {
  const title = path.basename(file);
  if (title.length > MAX_NAME) invalid("파일 이름은 200자까지 쓸 수 있습니다.");
  const { bytes, sha256 } = readBytes(file, MAX_FILE_BYTES);
  const type = blobTypeOf(bytes);
  if (type || /\.(png|jpe?g|gif|webp|avif|pdf)$/i.test(title)) checkNoteFile(bytes);
  const body = type ? "" : textOf(bytes);
  const existing = items.filter((item): item is Note => item.kind === "note" && item.parentId === parentId &&
    item.title.trim().toLowerCase() === title.trim().toLowerCase());
  if (existing.length) {
    const [first] = existing;
    if (existing.length !== 1 || !first?.file || !(first.file.format === "text" ? !type && first.body === body : first.file.blob === sha256))
      invalid("같은 이름의 다른 항목이 있습니다. 파일 이름을 바꿔 주세요.");
    return { item: first, action: "unchanged", sha256 };
  }
  const now = Date.now();
  const item: Note = { kind: "note", id: crypto.randomUUID(), parentId, title, body, position: null, createdAt: now, updatedAt: now,
    file: type ? { format: blobFormat(type), blob: sha256, type, size: bytes.length } : { format: "text" } };
  return { item, action: "created", sha256, upload: type ? { bytes, sha256, inline: false } : undefined };
}

/** 권한으로 걸러진 목록에서 대상을 먼저 찾는다. 저장과 업로드는 묶음 검사를 통과한 뒤에 한다. */
export function prepareAttachment(list: NoteList, o: Options): Attachment {
  const index = new MemoIndex(list.items, list.revision, "");
  if ([o.image, o.file, o.link].filter((value) => value !== undefined).length !== 1 || (o.alt !== undefined && !o.image))
    invalid("--image [--alt 설명]·--file·--link 중 하나만 지정하세요.");
  if (o.file !== undefined) {
    if (!o.folder || o.note !== undefined) invalid("--file에는 --folder <폴더 ID>를 지정하세요.");
    const folder = index.resolve(o.folder);
    if (folder.kind !== "folder") invalid("파일을 넣을 폴더 ID를 지정하세요.");
    return folderFile(list.items, folder.id, o.file);
  }
  if (!o.note || o.folder !== undefined) invalid("--image·--link에는 --note <메모 ID>를 지정하세요.");
  const note = index.resolve(o.note);
  if (note.kind !== "note" || note.file) invalid("일반 메모 본문에만 그림이나 링크를 넣을 수 있습니다.");
  const append = (body: string): Attachment => body === note.body ? { item: note, action: "unchanged" }
    : { item: { ...note, body, updatedAt: Date.now() }, action: "appended" };
  if (o.link !== undefined) {
    const target = index.resolve(o.link);
    if (target.kind !== "note" || target.id === note.id) invalid("연결할 다른 메모 ID를 지정하세요.");
    const items = Object.fromEntries(list.items.map((item) => [item.id, item]));
    return { ...append(appendLink(note.body, linkTarget(items, target.id))), linkedId: target.id };
  }
  if (!o.image) invalid("그림 경로를 지정하세요.");
  const { bytes, sha256 } = readBytes(o.image, MAX_IMAGE_BYTES);
  checkImage(bytes);
  if (imageIdsIn(note.body).includes(sha256)) return { item: note, action: "unchanged", sha256 };
  const alt = (o.alt ?? path.basename(o.image)).replace(/\s+/g, " ").replace(/[\\[\]]/g, "\\$&");
  const body = note.body + (note.body ? "\n\n" : "") + "![" + alt + "](" + noteImageUrl(sha256) + ")\n";
  if (body.length > MAX_BODY) invalid("그림을 넣으면 본문이 20만 자를 넘습니다.");
  return { ...append(body), sha256, upload: { bytes, sha256, inline: true } };
}
