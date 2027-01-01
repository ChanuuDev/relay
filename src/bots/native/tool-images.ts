import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { MAX_CHAT_UPLOAD_BYTES } from "@relay/core";
import { ChatUploads } from "../../chat/uploads";
import { localPath } from "../../files/files.service";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const MAX_BASE64 = Math.ceil(MAX_CHAT_UPLOAD_BYTES / 3) * 4;

/** 도구 결과의 이미지 블록만 읽는다. 임의의 글·원격 URL·모델의 생각은 열어 보지 않는다. */
function imageData(item: unknown): string | null {
  if (!record(item)) return null;
  const block = item.type === "content" && record(item.content) ? item.content : item;
  if (block.type === "image") {
    const source = record(block.source) ? block.source : block;
    return typeof source.data === "string" ? source.data : null;
  }
  const url = block.type === "input_image" ? block.image_url : block.type === "inputImage" ? block.imageUrl : null;
  return typeof url === "string" && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.test(url) ? url.slice(url.indexOf(",") + 1) : null;
}

/** 한 실행에서 확인한 그림. 미리보기를 만들 수 없어도 도구 자체의 성공 여부는 바꾸지 않는다. */
export class ToolImages {
  private readonly uploads: ChatUploads;
  private remaining = 4 * MAX_CHAT_UPLOAD_BYTES;
  constructor(directory: string, private readonly threadId: string, private readonly cwd?: string, private readonly roots?: string[]) {
    this.uploads = new ChatUploads(path.join(directory, "chat-uploads"));
  }

  private save(bytes: Buffer) {
    if (bytes.length > this.remaining) return null;
    const id = this.uploads.saveView(this.threadId, bytes);
    if (id) this.remaining -= bytes.length;
    return id;
  }

  blocks(content: unknown): string[] {
    const ids: string[] = [];
    if (!Array.isArray(content)) return ids;
    for (const block of content) {
      if (ids.length >= 16 || !this.remaining) break;
      const data = imageData(block);
      if (!data || data.length > MAX_BASE64 || data.length > Math.ceil(this.remaining / 3) * 4) continue;
      try {
        const id = this.save(Buffer.from(data, "base64"));
        if (id) ids.push(id);
      } catch { /* 저장 실패 */ }
    }
    return ids;
  }

  /** 이미지 본문 없이 파일 이름만 온 경우. 잘린 화면 설명 대신 호출의 경로로 읽는다. */
  file(input: unknown): string[] {
    if (!record(input) || typeof input.file_path !== "string" || !IMAGE.test(input.file_path)) return [];
    try {
      const file = input.file_path;
      const target = localPath(path.isAbsolute(file) || !this.cwd ? file : path.resolve(this.cwd, file));
      const resolved = localPath(realpathSync(target));
      if (this.roots && !this.roots.some(root => {
        try {
          const relative = path.relative(realpathSync(root), resolved);
          return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
        } catch { return false; }
      })) return [];
      const stat = statSync(resolved);
      if (!stat.isFile() || stat.size > Math.min(MAX_CHAT_UPLOAD_BYTES, this.remaining)) return [];
      const id = this.save(readFileSync(resolved));
      return id ? [id] : [];
    } catch { return []; }
  }
}

/** 지킴이가 중계하는 결과는 파일에 적기 전에 이미지 본문을 ID로 바꾼다. */
export function workerImages() {
  const { RELAY_DATA_DIR, RELAY_CHAT_ID } = process.env;
  return RELAY_DATA_DIR && RELAY_CHAT_ID ? new ToolImages(RELAY_DATA_DIR, RELAY_CHAT_ID) : undefined;
}
