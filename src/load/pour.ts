import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import path from "node:path";

/** 1초에 옮기는 양의 상한. 같은 디스크와 회선을 쓰는 다른 일이 사이사이에 끼어들게 한다. */
export const POUR = { copy: 150 * 2 ** 20, download: 20 * 2 ** 20 };
const CHUNK = 4 * 2 ** 20;

export interface PourOptions { perSecond: number; signal?: AbortSignal; progress?: (bytes: number) => void }
/** 큰 파일을 조금씩 옮기며 쉬어 간다. 중간에 멈추면 쓰다 만 파일을 지운다. 옮긴 크기와 해시를 돌려준다. */
export async function pour(source: string | ReadableStream<Uint8Array>, to: string, options: PourOptions): Promise<{ size: number; sha256: string }> {
  mkdirSync(path.dirname(to), { recursive: true });
  const hash = createHash("sha256"), from = performance.now(), out = await open(to, "w");
  let size = 0, ok = false;
  const put = async (chunk: Uint8Array) => {
    options.signal?.throwIfAborted();
    await out.write(chunk); hash.update(chunk); size += chunk.length; options.progress?.(size);
    const ahead = size / options.perSecond * 1000 - (performance.now() - from);
    if (ahead > 5) await Bun.sleep(ahead);
  };
  try {
    if (typeof source === "string") {
      const file = await open(source, "r"), buffer = new Uint8Array(CHUNK);
      try { for (;;) { const { bytesRead } = await file.read(buffer, 0, CHUNK, null); if (!bytesRead) break; await put(buffer.subarray(0, bytesRead)); } } finally { await file.close(); }
    } else {
      const reader = source.getReader();
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; await put(value); } } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    }
    options.signal?.throwIfAborted();
    ok = true;
    return { size, sha256: hash.digest("hex") };
  } finally { await out.close(); if (!ok) await rm(to, { force: true }); }
}
