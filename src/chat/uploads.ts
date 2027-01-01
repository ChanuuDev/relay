import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHAT_UPLOAD_ID_LENGTH, MAX_CHAT_UPLOAD_BYTES, chatTranscript, chatUploadName, imageTypeOf, isChatUploadId, type ChatMessage, type ChatThread, type ChatUploadInput, type ChatUploadResponse } from "@relay/core";
import { RelayError } from "../errors";

const EXTENSIONS: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/avif": ".avif" };
const safe = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "");
const VIEW_PREFIX = 16;
const viewFolder = (threadId: string) => createHash("sha256").update(threadId).digest("hex").slice(0, VIEW_PREFIX);

/** 채팅에 붙인 그림·파일과, 봇에게 파일로 건네는 긴 글·다른 채팅의 기록을 두는 폴더. 채팅의 원본이 어디 있든 이 파일들은 봇이 있는 PC에 둔다. */
export class ChatUploads {
  constructor(private readonly directory: string, private readonly now: () => number = Date.now) {}

  private messages(threadId: string) { return path.join(this.directory, "messages", safe(threadId)); }

  /** 우리가 올려 둔 파일인지. */
  owns(filePath: string): boolean {
    const relative = path.relative(this.directory, filePath);
    return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  /** 붙여 넣거나 끌어 놓은 그림·파일을 이 PC에 저장한다. 내용이 같으면 같은 파일을 가리킨다. */
  save(input: ChatUploadInput): ChatUploadResponse {
    const bytes = Buffer.from(input.data, "base64");
    if (!bytes.length) throw new RelayError("INVALID_ARGUMENT", "빈 파일은 붙일 수 없습니다.");
    if (bytes.length > MAX_CHAT_UPLOAD_BYTES) throw new RelayError("PAYLOAD_TOO_LARGE", `파일은 ${MAX_CHAT_UPLOAD_BYTES / 1024 / 1024}MB까지 붙일 수 있습니다.`, 2, 413);
    const id = createHash("sha256").update(bytes).digest("hex").slice(0, CHAT_UPLOAD_ID_LENGTH);
    // 화면이 알려 준 형식은 믿지 않는다. 그림인지는 파일 머리의 서명으로 정한다.
    const image = imageTypeOf(bytes);
    const type = image ?? (input.type.startsWith("image/") ? "application/octet-stream" : input.type);
    let name = chatUploadName(input.name);
    if (image && !/\.[A-Za-z0-9]{1,8}$/.test(name)) name += EXTENSIONS[image] ?? "";
    const directory = path.join(this.directory, id.slice(0, 2));
    const file = path.join(directory, `${id}-${name}`);
    try {
      mkdirSync(directory, { recursive: true });
      if (!existsSync(file)) writeFileSync(file, bytes);
    } catch { throw new RelayError("STORAGE_ERROR", "파일을 저장하지 못했습니다.", 5, 500); }
    return { schemaVersion: 1, id, name: input.name, path: file, size: bytes.length, type, image: Boolean(image) };
  }

  /** 도구가 본 시점의 그림을 채팅별로 보관한다. 원본 경로나 이미지 본문은 진행 기록에 싣지 않는다. */
  saveView(threadId: string, bytes: Buffer): string | null {
    if (!threadId || bytes.length > MAX_CHAT_UPLOAD_BYTES || !imageTypeOf(bytes)) return null;
    const folder = viewFolder(threadId);
    const id = folder + createHash("sha256").update(bytes).digest("hex").slice(0, CHAT_UPLOAD_ID_LENGTH - folder.length);
    const dir = path.join(this.directory, "views", folder), file = path.join(dir, id);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file)) writeFileSync(file, bytes, { flag: "wx" });
    return id;
  }

  /** 올린 파일과 도구가 확인한 그림은 같은 기기별 조회 경로를 쓴다. */
  find(id: string): { path: string; type: string; image: boolean; size: number } | null {
    if (!isChatUploadId(id)) return null;
    const directory = path.join(this.directory, id.slice(0, 2));
    let file = path.join(this.directory, "views", id.slice(0, VIEW_PREFIX), id);
    if (!existsSync(file)) {
      try {
        const name = readdirSync(directory).find((entry) => entry.startsWith(`${id}-`));
        if (!name) return null;
        file = path.join(directory, name);
      } catch { return null; }
    }
    try {
      const head = Buffer.alloc(32);
      const handle = openSync(file, "r");
      try { readSync(handle, head, 0, head.length, 0); } finally { closeSync(handle); }
      const image = imageTypeOf(head);
      return { path: file, type: image ?? "application/octet-stream", image: Boolean(image), size: statSync(file).size };
    } catch { return null; }
  }

  /** 다른 채팅을 지금의 대화 기록 파일로 내보낸다. 보내는 채팅의 폴더에 두어, 그 채팅을 지울 때 함께 치운다. 쓰지 못하면 null이다. */
  transcript(threadId: string, source: ChatThread, messages: ChatMessage[]): { path: string; size: number; type: string } | null {
    try {
      const text = chatTranscript(source, messages), directory = this.messages(threadId);
      mkdirSync(directory, { recursive: true });
      const file = path.join(directory, `chat-${safe(source.id).slice(0, 16)}-${this.now().toString(36)}.md`);
      writeFileSync(file, text, "utf8");
      return { path: file, size: Buffer.byteLength(text, "utf8"), type: "text/markdown" };
    } catch { return null; }
  }

  /** 명령 인자로 보내기에 긴 글을 파일로 남긴다. */
  spill(threadId: string, messageId: string, text: string): string {
    const directory = this.messages(threadId);
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${safe(messageId)}.md`);
    writeFileSync(file, text, "utf8");
    return file;
  }

  /** 아무도 쓰지 않게 된 올린 파일을 지운다. 우리 폴더 밖의 파일은 건드리지 않는다. 남은 파일은 해롭지 않으므로 실패는 넘어간다. */
  drop(filePath: string): void {
    if (this.owns(filePath)) try { rmSync(filePath, { force: true }); } catch { /* 위와 같다 */ }
  }

  /** 지운 채팅의 긴 글과 대화 기록을 치운다. */
  dropThread(threadId: string): void {
    if (safe(threadId)) try { rmSync(this.messages(threadId), { recursive: true, force: true }); } catch { /* 위와 같다 */ }
    if (threadId) try { rmSync(path.join(this.directory, "views", viewFolder(threadId)), { recursive: true, force: true }); } catch { /* 위와 같다 */ }
  }
}
