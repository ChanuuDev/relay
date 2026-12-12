import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEVICE_PATH, type ChatAttachment } from "@relay/core";
import { localDirectory, writeJson } from "../storage/profile";

/**
 * 첨부가 가리키는 이 PC의 파일. 중앙 서버에는 경로 대신 `relay-device://<PC>/<키>`만 두고, 그 키가 어느 파일인지는 이 PC만 안다.
 * 이 PC의 데이터 서비스에 저장할 때는 경로를 그대로 둔다.
 */
export class DeviceFiles {
  private readonly file: string;
  private known: Record<string, string> | null = null;
  constructor(dataDirectory: string, private readonly deviceId: string, private readonly plain: boolean) { this.file = path.join(localDirectory(dataDirectory), "files.json"); }

  private paths(): Record<string, string> {
    if (!this.known) { try { this.known = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, string>; } catch { this.known = {}; } }
    return this.known;
  }

  /** 저장소로 보낼 첨부. */
  hide(items: readonly ChatAttachment[]): ChatAttachment[] {
    if (this.plain) return [...items];
    let added = false;
    const hidden = items.map((item) => {
      if (!item.path || item.path.startsWith(DEVICE_PATH)) return item;
      const key = createHash("sha256").update(item.path).digest("hex").slice(0, 24), paths = this.paths();
      if (paths[key] !== item.path) { paths[key] = item.path; added = true; }
      return { ...item, path: `${DEVICE_PATH}${this.deviceId}/${key}` };
    });
    if (added) writeJson(this.file, this.paths());
    return hidden;
  }

  /** 저장소에서 온 첨부를 이 PC에서 쓸 꼴로 푼다. 다른 PC의 파일이거나 어디인지 모르면 경로를 그대로 둔다. */
  show(items: readonly ChatAttachment[]): ChatAttachment[] {
    const head = `${DEVICE_PATH}${this.deviceId}/`;
    return items.map((item) => {
      const found = item.path?.startsWith(head) ? this.paths()[item.path.slice(head.length)] : undefined;
      return found ? { ...item, path: found } : item;
    });
  }

  /** 봇에게 건넬 첨부. 이 PC에서 열 수 없는 파일은 그 까닭을 붙여 경로를 뺀다. */
  open(items: readonly ChatAttachment[]): { items: ChatAttachment[]; missing: string[] } {
    const missing: string[] = [];
    const shown = this.show(items).map((item) => {
      if (!item.path?.startsWith(DEVICE_PATH)) return item;
      missing.push(item.name);
      const { path: _path, ...rest } = item;
      return rest;
    });
    return { items: shown, missing };
  }
}
