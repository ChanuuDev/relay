import { createHash } from "node:crypto";
import { errorFromBody, imageTypeOf, MAX_CHAT_UPLOAD_BYTES, sharedChatImage, type ChatAttachment } from "@relay/core";
import type { Config } from "../config";
import { RelayError } from "../errors";
import { RemoteClient } from "../remote/client";

const CACHED = 24;

/** 채팅 저장소(이 PC의 데이터 서비스나 중앙 서버)로 가는 길. 어느 쪽이든 같은 API다. */
export class ChatLink {
  readonly deviceId: string;
  /** 이 PC의 데이터 서비스면 파일 경로를 그대로 저장해도 된다. 중앙 서버에는 경로를 보내지 않는다. */
  readonly local: boolean;
  private readonly cache = new Map<string, { etag: string; body: unknown }>();

  constructor(private readonly config: Config) {
    const { chat } = config;
    if (!chat) throw new RelayError("INVALID_CONFIG", "채팅 저장소가 설정되지 않았습니다.");
    if (!chat.deviceId) throw new RelayError("INVALID_CONFIG", "이 PC가 채팅 저장소에 등록되지 않았습니다. `relay remote`로 이 기기를 등록하세요.");
    this.deviceId = chat.deviceId;
    this.local = chat.local === true;
  }

  get deviceName() { return this.config.chat?.deviceName; }

  /** 원본 PC에서 공유한 채팅 그림만 읽는다. 파일 경로는 요청으로 보내지 않는다. */
  async readImage(item: ChatAttachment): Promise<Buffer | null> {
    const ref = item.kind === "image" && sharedChatImage(item.path);
    if (!ref || this.local || ref.device === this.deviceId) return null;
    const response = await this.client(15000).fetch(`/api/v1/pcs/${ref.device}/chats/uploads/${ref.id}`);
    if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > MAX_CHAT_UPLOAD_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += part.byteLength;
      if (total > MAX_CHAT_UPLOAD_BYTES) return null;
      parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    return imageTypeOf(bytes) && createHash("sha256").update(bytes).digest("hex").slice(0, 32) === ref.id ? bytes : null;
  }

  private client(timeoutMs: number) { return new RemoteClient(this.config, timeoutMs, this.config.chat); }

  /** body를 주면 POST, 아니면 GET이다. */
  async call<T>(route: string, body?: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const response = await this.client(options.timeoutMs ?? 10_000).fetch(route, {
      ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ...(options.signal ? { signal: options.signal } : {}),
    });
    return this.parse<T>(response);
  }

  /** 자주 묻는 조회. 바뀌지 않았으면(304) 앞서 받은 것을 돌려준다. */
  async read<T>(route: string): Promise<T> {
    const known = this.cache.get(route);
    const response = await this.client(10_000).fetch(route, known ? { headers: { "If-None-Match": known.etag } } : {});
    if (response.status === 304 && known) { await response.body?.cancel(); return known.body as T; }
    const body = await this.parse<T>(response), etag = response.headers.get("etag");
    this.cache.delete(route);
    if (etag) this.cache.set(route, { etag, body });
    for (const key of this.cache.keys()) { if (this.cache.size <= CACHED) break; this.cache.delete(key); }
    return body;
  }

  private async parse<T>(response: Response): Promise<T> {
    let data: unknown;
    try { data = await response.json(); } catch { throw new RelayError("REMOTE_UNREACHABLE", "채팅 저장소의 응답을 읽지 못했습니다.", 7, 502); }
    if (!response.ok) throw errorFromBody(data, response.status);
    return data as T;
  }
}

/** 다시 보내면 나아질 수 있는 실패: 닿지 못했거나, 저장소가 바쁘거나, 로그인이 풀렸다. 요청 자체가 틀린 것은 아니다. */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof RelayError)) return true;
  return error.code === "REMOTE_UNREACHABLE" || error.httpStatus >= 500 || [401, 403, 408, 429].includes(error.httpStatus);
}

/** 같은 요청 번호로 몇 번 더 보낸다. 저장소가 이미 받았으면 처음 만든 것을 돌려주므로 두 번 실행되지 않는다. */
export async function persist<T>(action: () => Promise<T>, waits: readonly number[] = [300, 1_000, 2_500]): Promise<T> {
  for (let turn = 0; ; turn += 1) {
    try { return await action(); } catch (error) {
      if (turn >= waits.length || !isTransient(error)) throw error;
      await Bun.sleep(waits[turn]!);
    }
  }
}
