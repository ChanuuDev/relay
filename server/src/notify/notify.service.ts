import { Inject, Injectable, Logger } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { and, asc, eq, gt, inArray, lte, ne, sql } from "drizzle-orm";
import {
  RelayError, notifyStageOf, notifyTag, notifyText, scheduleOccurrence, NOTIFY_TTL_MS,
  type NotifyConfigResponse, type NotifyEndpoint, type NotifyEndpointInput, type NotifyEndpointKind, type NotifyEndpointResponse, type NotifyFeedResponse, type NotifyKind, type NotifyNotice, type NotifyOccurrenceInput,
  type NotifyTargetResponse,
} from "@relay/core";
import { CONFIG } from "../app.tokens.js";
import { ChatSignals } from "../chat/chat.signals.js";
import type { AuthContext } from "../common/decorators.js";
import { allowsOutbound, type ServerConfig } from "../config.js";
import { DB, schema, type Db } from "../db/database.js";
import { prefsOf, recordNotice, type EndpointRow, type EventRow } from "./notify.repository.js";
import { createVapidKeys, pushHostAllowed, pushTopic, sendPush, type PushTransport, type VapidKeys } from "./web-push.js";

const { chatThreads, notifyDeliveries, notifyEndpoints, notifyEvents, notifyKeys } = schema;

const MAX_ENDPOINTS = 40;
const MAX_WAIT_MS = 25_000;
/** 일시 오류로 다시 보낼 때의 간격. 유효 시간 안에서만 늘려 가며 되풀이한다. */
const RETRY_MS = [15_000, 60_000, 5 * 60_000, 30 * 60_000];
/** 보내는 동안 다른 발송이 같은 줄을 집지 않게 잠시 미뤄 둔다. */
const CLAIM_MS = 60_000;
const BATCH = 20;
/** 받아 가려고 기다리는 Windows 앱이 저장소를 다시 보는 간격과, 떠 있다는 표시를 새로 적는 간격. */
const IDLE_POLL_MS = 5_000;
const SEEN_EVERY_MS = 15_000;

const view = (row: EndpointRow): NotifyEndpoint => ({
  id: row.id, kind: row.kind as NotifyEndpointKind, installId: row.installId, deviceId: row.deviceId, label: row.label, timeZone: row.timeZone, prefs: prefsOf(row), createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(),
});

/** 기기에 보일 글. 작업명은 「작업명 표시」를 켠 기기에만 싣는다. */
function noticeOf(event: EventRow, endpoint: Pick<EndpointRow, "showTitle" | "timeZone">): NotifyNotice {
  const kind = event.kind as NotifyKind;
  return {
    id: event.id, kind, tag: notifyTag(event.occurrence), at: event.occurredAt.getTime(),
    ...notifyText(kind, { name: endpoint.showTitle && event.name ? event.name : null, at: event.occurredAt.getTime(), plannedAt: event.plannedAt?.getTime() ?? null, timeZone: endpoint.timeZone }),
  };
}

/**
 * 알림을 받을 기기를 등록하고, 남겨진 알림을 기기마다 한 번씩 보낸다.
 * Windows 앱은 떠 있는 동안 받아 가고(feed), 설치한 PWA에는 Web Push로 보낸다. 발송의 성패는 작업의 상태를 바꾸지 않는다.
 */
@Injectable()
export class NotifyService {
  private readonly logger = new Logger("notify");
  private keys: VapidKeys | null = null;
  private sweeping = false;
  /** 푸시 서비스에 보내는 길. 비워 두면 실제로 보내고, 시험은 이 자리에 가짜를 끼운다. */
  transport: PushTransport | undefined;

  constructor(@Inject(DB) private readonly db: Db, @Inject(CONFIG) private readonly config: ServerConfig, private readonly signals: ChatSignals) {}

  /** 서버의 푸시 키. 처음 쓸 때 만들어 저장소에 두고, 비공개키는 서버 밖으로 내보내지 않는다. */
  private async vapid(): Promise<VapidKeys> {
    if (this.keys) return this.keys;
    const made = createVapidKeys();
    await this.db.insert(notifyKeys).values({ id: true, ...made }).onConflictDoNothing();
    const [row] = await this.db.select().from(notifyKeys).limit(1);
    return (this.keys = { publicKey: row!.publicKey, privateKey: row!.privateKey });
  }

  /** Windows 앱은 PC마다 하나다. 화면의 저장소가 바뀌어도(포트 변경) 같은 곳으로 보이게 PC의 기기 ID로 가린다. */
  private installOf(auth: AuthContext, kind: NotifyEndpointKind, installId: string): string {
    if (kind !== "desktop") return installId;
    if (!auth.deviceId) throw new RelayError("INVALID_ARGUMENT", "Windows 앱의 알림은 PC의 Relay를 거쳐 등록합니다.", 2, 400);
    return `pc-${auth.deviceId}`;
  }

  private async find(userId: string, kind: NotifyEndpointKind, installId: string): Promise<EndpointRow | null> {
    const [row] = await this.db.select().from(notifyEndpoints).where(and(eq(notifyEndpoints.userId, userId), eq(notifyEndpoints.kind, kind), eq(notifyEndpoints.installId, installId))).limit(1);
    return row ?? null;
  }

  async configOf(auth: AuthContext, kind: NotifyEndpointKind, installId: string): Promise<NotifyConfigResponse> {
    const row = await this.find(auth.userId, kind, this.installOf(auth, kind, installId));
    return { schemaVersion: 1, publicKey: (await this.vapid()).publicKey, endpoint: row ? view(row) : null };
  }

  /** 이 기기에서 알림을 받는다(이미 받고 있으면 고른 것과 구독을 바꾼다). */
  async register(auth: AuthContext, input: NotifyEndpointInput): Promise<NotifyEndpointResponse> {
    const { userId } = auth, installId = this.installOf(auth, input.kind, input.installId), push = input.subscription;
    if (push && !pushHostAllowed(push.endpoint)) throw new RelayError("INVALID_ARGUMENT", "subscription.endpoint: 푸시 서비스의 주소가 아닙니다.");
    const at = new Date();
    const values = {
      tokenId: auth.tokenId, deviceId: auth.deviceId, label: input.label, timeZone: input.timeZone, pushEndpoint: push?.endpoint ?? null, p256dh: push?.p256dh ?? null, auth: push?.auth ?? null,
      onStart: input.prefs.onStart, onDone: input.prefs.onDone, onFail: input.prefs.onFail, showTitle: input.prefs.showTitle, updatedAt: at,
    };
    const row = await this.db.transaction(async (tx) => {
      // 같은 구독이 다른 설치 값으로 남아 있으면(앱 자료를 지우고 다시 켠 기기) 그것을 물린다. 한 구독에 두 번 보내지 않는다.
      if (push) await tx.delete(notifyEndpoints).where(and(eq(notifyEndpoints.pushEndpoint, push.endpoint), sql`NOT (${notifyEndpoints.userId} = ${userId} AND ${notifyEndpoints.kind} = ${input.kind} AND ${notifyEndpoints.installId} = ${installId})`));
      const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(notifyEndpoints).where(eq(notifyEndpoints.userId, userId));
      const known = (await tx.select({ id: notifyEndpoints.id }).from(notifyEndpoints).where(and(eq(notifyEndpoints.userId, userId), eq(notifyEndpoints.kind, input.kind), eq(notifyEndpoints.installId, installId))).limit(1))[0];
      if (!known && (count?.n ?? 0) >= MAX_ENDPOINTS) throw new RelayError("CONFLICT", `알림을 받는 기기는 ${MAX_ENDPOINTS}대까지 둘 수 있습니다. 쓰지 않는 기기의 알림을 끄고 다시 해 주세요.`, 2, 409);
      const [saved] = await tx.insert(notifyEndpoints).values({ userId, id: `nep_${crypto.randomUUID().replace(/-/g, "")}`, kind: input.kind, installId, ...values, createdAt: at })
        .onConflictDoUpdate({ target: [notifyEndpoints.userId, notifyEndpoints.kind, notifyEndpoints.installId], set: values }).returning();
      return saved!;
    });
    return { schemaVersion: 1, endpoint: view(row) };
  }

  /** 이 기기의 알림을 끈다. 아직 보내지 못한 것도 함께 사라진다. */
  async remove(auth: AuthContext, kind: NotifyEndpointKind, installId: string): Promise<{ schemaVersion: 1; removed: boolean }> {
    const gone = await this.db.delete(notifyEndpoints).where(and(eq(notifyEndpoints.userId, auth.userId), eq(notifyEndpoints.kind, kind), eq(notifyEndpoints.installId, this.installOf(auth, kind, installId)))).returning({ id: notifyEndpoints.id });
    return { schemaVersion: 1, removed: gone.length > 0 };
  }

  /**
   * Windows 앱이 받아 간다. 받아 간 알림은 다시 주지 않으므로 창이 여럿이어도 한 번만 뜬다.
   * 받을 것이 없으면 waitMs까지 기다린다. 받으러 온 시각이 그 앱이 떠 있다는 근거다.
   */
  async feed(auth: AuthContext, installId: string, waitMs: number): Promise<NotifyFeedResponse> {
    const endpoint = await this.find(auth.userId, "desktop", this.installOf(auth, "desktop", installId));
    if (!endpoint) return { schemaVersion: 1, items: [] };
    const own = and(eq(notifyDeliveries.userId, auth.userId), eq(notifyDeliveries.endpointId, endpoint.id), eq(notifyDeliveries.state, "pending"));
    const seen = () => this.db.update(notifyEndpoints).set({ seenAt: new Date() }).where(and(eq(notifyEndpoints.userId, auth.userId), eq(notifyEndpoints.id, endpoint.id)));
    const take = async (): Promise<NotifyNotice[]> => {
      // 유효 시간이 지난 것은 주지 않는다(늦게 닿은 시작 알림). 그런 줄은 발송 쪽이 만료로 적는다.
      const taken = await this.db.update(notifyDeliveries).set({ state: "sent", sentAt: new Date(), attempts: sql`${notifyDeliveries.attempts} + 1` }).where(and(own, gt(notifyDeliveries.expiresAt, new Date()))).returning({ id: notifyDeliveries.eventId });
      if (!taken.length) return [];
      const events = await this.db.select().from(notifyEvents).where(and(eq(notifyEvents.userId, auth.userId), inArray(notifyEvents.id, taken.map((row) => row.id)))).orderBy(asc(notifyEvents.occurredAt));
      return events.map((event) => noticeOf(event, endpoint));
    };
    // 그 사용자의 채팅에 일이 있을 때마다 깨어나 보고, 조용하면 띄엄띄엄 본다. 기다리는 동안에도 앱이 떠 있다는 표시를 이어 간다.
    const end = Date.now() + Math.min(MAX_WAIT_MS, Math.max(0, waitMs));
    for (let marked = 0; ;) {
      if (Date.now() - marked >= SEEN_EVERY_MS) { await seen(); marked = Date.now(); }
      const woke = this.signals.wait(ChatSignals.user(auth.userId), Math.min(IDLE_POLL_MS, Math.max(0, end - Date.now())));
      const items = await take();
      if (items.length || Date.now() >= end || this.signals.closing) return { schemaVersion: 1, items };
      await woke;
    }
  }

  /** 알림을 눌렀다. 내 알림인지 본 뒤 열 곳을 알려 준다. 채팅이 지워졌으면 gone이다. */
  async open(auth: AuthContext, id: string, from: { kind: NotifyEndpointKind; installId: string } | null): Promise<NotifyTargetResponse> {
    const [event] = await this.db.select().from(notifyEvents).where(and(eq(notifyEvents.userId, auth.userId), eq(notifyEvents.id, id))).limit(1);
    if (!event) throw new RelayError("NOT_FOUND", "이 알림을 찾을 수 없습니다. 오래되어 지워졌을 수 있습니다.", 3, 404);
    if (from) {
      const endpoint = await this.find(auth.userId, from.kind, from.kind === "desktop" && !auth.deviceId ? from.installId : this.installOf(auth, from.kind, from.installId));
      if (endpoint) await this.db.update(notifyDeliveries).set({ openedAt: new Date() }).where(and(eq(notifyDeliveries.userId, auth.userId), eq(notifyDeliveries.eventId, id), eq(notifyDeliveries.endpointId, endpoint.id)));
    }
    const thread = event.threadId ? (await this.db.select({ id: chatThreads.id, roomId: chatThreads.roomId }).from(chatThreads).where(and(eq(chatThreads.userId, auth.userId), eq(chatThreads.id, event.threadId))).limit(1))[0] : null;
    return { schemaVersion: 1, id: event.id, kind: event.kind as NotifyKind, threadId: thread?.id ?? null, roomId: thread?.roomId ?? null, turnId: thread ? event.turnId : null, scheduleId: event.scheduleId, botId: event.botId, gone: Boolean(event.threadId) && !thread, at: event.occurredAt.getTime() };
  }

  /** 접수하기 전에 PC에서 실패로 정해진 예약 회차. 같은 회차를 다시 알려도 한 번만 남는다. */
  async occurrence(auth: AuthContext, input: NotifyOccurrenceInput): Promise<{ schemaVersion: 1; recorded: boolean }> {
    if (!auth.deviceId) throw new RelayError("INVALID_ARGUMENT", "예약을 돌리는 PC만 알릴 수 있습니다(X-Relay-Device).", 2, 400);
    const id = await this.db.transaction((tx) => recordNotice(tx, {
      userId: auth.userId, occurrence: scheduleOccurrence(input.scheduleId, input.plannedAt), kind: "schedule_failed", name: input.title, threadId: input.threadId, turnId: null, scheduleId: input.scheduleId, botId: input.botId,
      deviceId: auth.deviceId, plannedAt: new Date(input.plannedAt), at: new Date(Math.min(Date.now(), input.at)),
    }));
    return { schemaVersion: 1, recorded: id !== null };
  }

  /** 보낼 때가 된 푸시를 보낸다. 주기적으로 불리고, 시험은 직접 부른다. */
  @Interval(2_000)
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try { return await this.flush(); } catch (error) { this.logger.warn(`알림 발송 실패: ${(error as Error).message}`); return 0; } finally { this.sweeping = false; }
  }

  private async flush(): Promise<number> {
    const now = new Date();
    await this.db.update(notifyDeliveries).set({ state: "expired" }).where(and(eq(notifyDeliveries.state, "pending"), lte(notifyDeliveries.expiresAt, now)));
    if (!allowsOutbound(this.config, "push")) {
      // 시험 서버는 만든 알림을 발송 없이 닫는다. 나중에 켜도 그동안 쌓인 것이 한꺼번에 나가지 않는다.
      await this.db.update(notifyDeliveries).set({ state: "cancelled", error: "시험 서버에서는 푸시를 보내지 않습니다." })
        .where(and(eq(notifyDeliveries.state, "pending"), inArray(notifyDeliveries.endpointId, this.db.select({ id: notifyEndpoints.id }).from(notifyEndpoints).where(eq(notifyEndpoints.kind, "webpush")))));
      return 0;
    }
    const due = await this.db.select({ delivery: notifyDeliveries, endpoint: notifyEndpoints, event: notifyEvents }).from(notifyDeliveries)
      .innerJoin(notifyEndpoints, and(eq(notifyEndpoints.userId, notifyDeliveries.userId), eq(notifyEndpoints.id, notifyDeliveries.endpointId)))
      .innerJoin(notifyEvents, and(eq(notifyEvents.userId, notifyDeliveries.userId), eq(notifyEvents.id, notifyDeliveries.eventId)))
      .where(and(eq(notifyDeliveries.state, "pending"), lte(notifyDeliveries.nextAt, now), eq(notifyEndpoints.kind, "webpush"))).orderBy(asc(notifyDeliveries.nextAt)).limit(BATCH);
    let sent = 0;
    for (const { delivery, endpoint, event } of due) {
      const one = and(eq(notifyDeliveries.userId, delivery.userId), eq(notifyDeliveries.eventId, delivery.eventId), eq(notifyDeliveries.endpointId, delivery.endpointId));
      // 이 줄을 집는다. 그사이 취소됐거나 다른 발송이 집었으면 보내지 않는다.
      const claimed = await this.db.update(notifyDeliveries).set({ attempts: delivery.attempts + 1, nextAt: new Date(Date.now() + CLAIM_MS) })
        .where(and(one, eq(notifyDeliveries.state, "pending"), eq(notifyDeliveries.attempts, delivery.attempts))).returning({ id: notifyDeliveries.eventId });
      if (!claimed.length) continue;
      const result = await this.push(endpoint, event, delivery.expiresAt);
      if (result.state === "gone") {
        // 구독이 사라졌다(앱을 지웠거나 권한을 거뒀다). 그 기기를 정리한다.
        await this.db.delete(notifyEndpoints).where(and(eq(notifyEndpoints.userId, endpoint.userId), eq(notifyEndpoints.id, endpoint.id)));
        continue;
      }
      if (result.state === "retry") {
        const next = new Date(Date.now() + RETRY_MS[Math.min(delivery.attempts, RETRY_MS.length - 1)]!);
        await this.db.update(notifyDeliveries).set(next >= delivery.expiresAt ? { state: "expired", status: result.status, error: result.error } : { nextAt: next, status: result.status, error: result.error }).where(and(one, eq(notifyDeliveries.state, "pending")));
        continue;
      }
      await this.db.update(notifyDeliveries).set({ state: result.state, status: result.status, error: result.error, ...(result.state === "sent" ? { sentAt: new Date() } : {}) }).where(and(one, ne(notifyDeliveries.state, "cancelled")));
      if (result.state === "sent") sent += 1;
    }
    return sent;
  }

  private async push(endpoint: EndpointRow, event: EventRow, expiresAt: Date): Promise<{ state: "sent" | "failed" | "retry" | "gone"; status: number | null; error: string | null }> {
    if (!endpoint.pushEndpoint || !endpoint.p256dh || !endpoint.auth) return { state: "failed", status: null, error: "구독 정보가 없습니다." };
    const stage = notifyStageOf(event.kind as NotifyKind);
    const ttl = Math.min(NOTIFY_TTL_MS[stage], Math.max(0, expiresAt.getTime() - Date.now())) / 1000;
    try {
      const { status } = await sendPush({ endpoint: endpoint.pushEndpoint, p256dh: endpoint.p256dh, auth: endpoint.auth }, JSON.stringify({ v: 1, ...noticeOf(event, endpoint) }),
        { keys: await this.vapid(), subject: this.config.pushSubject ?? "mailto:relay@example.com", ttl, topic: pushTopic(event.occurrence), urgency: stage === "start" ? "normal" : "high" }, this.transport);
      if (status >= 200 && status < 300) return { state: "sent", status, error: null };
      if (status === 404 || status === 410) return { state: "gone", status, error: null };
      if (status === 429 || status >= 500) return { state: "retry", status, error: `푸시 서비스 응답 ${status}` };
      return { state: "failed", status, error: `푸시 서비스 응답 ${status}` };
    } catch (error) {
      // 닿았는지 알 수 없다. 다른 길로 곧바로 다시 보내지 않고, 같은 길로 간격을 두고 다시 보낸다(같은 태그라 겹쳐 뜨지 않는다).
      return { state: "retry", status: null, error: (error as Error).name === "TimeoutError" ? "푸시 서비스가 답하지 않았습니다." : "푸시 서비스에 닿지 못했습니다." };
    }
  }

  /** 오래된 알림 기록을 치운다(매일 유지 작업). 기록은 누른 알림이 갈 곳을 찾는 데만 쓴다. */
  async purge(days = 30): Promise<number> {
    const gone = await this.db.delete(notifyEvents).where(lte(notifyEvents.createdAt, new Date(Date.now() - days * 24 * 60 * 60_000))).returning({ id: notifyEvents.id });
    return gone.length;
  }
}
