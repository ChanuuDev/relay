import {
  parseNotifyEndpointInput, parseNotifyEndpointKind, parseNotifyInstall,
  type NotifyConfigResponse, type NotifyEndpointInput, type NotifyEndpointKind, type NotifyEndpointResponse, type NotifyFeedResponse, type NotifyTargetResponse,
} from "@relay/core";
import type { ChatLink } from "../chat/chat-link";
import { RelayError } from "../errors";

/* 화면이 부르는 작업 상태 알림 API. 채팅 저장소를 쓰는 설정에서는 그 저장소로 넘기고(HostedNotify), 로컬 전용 설정에서는 이 PC가 답한다(LocalNotify). */

/** 화면에 여는 경로만 적는다. PC가 저장소에 알리는 `occurrences`는 화면에서 부를 수 없다. */
export const NOTIFY_API = /^\/api\/v1\/notifications\/(?:config|endpoints(?:\/remove)?|feed|events\/(ntf_[A-Za-z0-9_-]{8,64})\/open)$/;

export type NotifyFrom = { kind: NotifyEndpointKind; installId: string } | null;

export interface NotifyBackend {
  config(kind: NotifyEndpointKind, installId: string): Promise<NotifyConfigResponse>;
  register(input: NotifyEndpointInput): Promise<NotifyEndpointResponse>;
  remove(kind: NotifyEndpointKind, installId: string): Promise<{ schemaVersion: 1; removed: boolean }>;
  feed(installId: string, waitMs: number): Promise<NotifyFeedResponse>;
  open(id: string, from: NotifyFrom): Promise<NotifyTargetResponse>;
}

const BASE = "/api/v1/notifications";

/** 채팅 저장소(이 PC의 데이터 서비스나 중앙 서버)에 그대로 넘긴다. 이 PC의 기기 ID가 함께 가므로 저장소는 이 PC의 Windows 앱과 PWA를 한 기기로 안다. */
export class HostedNotify implements NotifyBackend {
  constructor(private readonly link: Pick<ChatLink, "call">) {}

  config(kind: NotifyEndpointKind, installId: string) { return this.link.call<NotifyConfigResponse>(`${BASE}/config?kind=${kind}&install=${encodeURIComponent(installId)}`); }
  register(input: NotifyEndpointInput) {
    const { subscription, ...rest } = input;
    return this.link.call<NotifyEndpointResponse>(`${BASE}/endpoints`, { ...rest, ...(subscription ? { subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } } } : {}) });
  }
  remove(kind: NotifyEndpointKind, installId: string) { return this.link.call<{ schemaVersion: 1; removed: boolean }>(`${BASE}/endpoints/remove`, { kind, installId }); }
  feed(installId: string, waitMs: number) {
    const wait = Math.max(0, Math.min(25, Math.floor(waitMs / 1000)));
    return this.link.call<NotifyFeedResponse>(`${BASE}/feed?install=${encodeURIComponent(installId)}&wait=${wait}`, undefined, { timeoutMs: wait * 1000 + 8_000 });
  }
  open(id: string, from: NotifyFrom) { return this.link.call<NotifyTargetResponse>(`${BASE}/events/${encodeURIComponent(id)}/open`, from ?? {}); }
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export async function serveNotify(backend: NotifyBackend, method: string, pathname: string, query: Record<string, string>, body: unknown): Promise<{ status: number; body: unknown } | null> {
  const match = NOTIFY_API.exec(pathname);
  if (!match) return null;
  const tail = pathname.slice(BASE.length + 1);
  const get = () => { if (method !== "GET") throw new RelayError("METHOD_NOT_ALLOWED", "GET만 허용합니다.", 2, 405); };
  const post = () => { if (method !== "POST") throw new RelayError("METHOD_NOT_ALLOWED", "POST만 허용합니다.", 2, 405); };
  if (tail === "config") { get(); return { status: 200, body: await backend.config(parseNotifyEndpointKind(query.kind), parseNotifyInstall(query.install)) }; }
  if (tail === "feed") {
    get();
    const wait = Number(query.wait ?? 0);
    if (!Number.isFinite(wait) || wait < 0 || wait > 60) throw new RelayError("INVALID_ARGUMENT", "wait: 0~60초여야 합니다.");
    return { status: 200, body: await backend.feed(parseNotifyInstall(query.install), wait * 1000) };
  }
  post();
  if (tail === "endpoints") return { status: 200, body: await backend.register(parseNotifyEndpointInput(body)) };
  const input = record(body);
  if (tail === "endpoints/remove") return { status: 200, body: await backend.remove(parseNotifyEndpointKind(input.kind), parseNotifyInstall(input.installId)) };
  const from = input.kind === undefined || input.installId === undefined ? null : { kind: parseNotifyEndpointKind(input.kind), installId: parseNotifyInstall(input.installId) };
  return { status: 200, body: await backend.open(match[1]!, from) };
}
