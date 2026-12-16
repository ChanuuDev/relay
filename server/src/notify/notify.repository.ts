import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { CHAT_GAVE_UP_TEXT, NOTIFY_TTL_MS, notifyName, notifyStageOf, notifyWanted, scheduleOccurrence, turnOccurrence, type NotifyKind, type NotifyPrefs } from "@relay/core";
import { schema, type Db } from "../db/database.js";

const { apiTokens, botSchedules, notifyDeliveries, notifyEndpoints, notifyEvents } = schema;

/*
 * 알림을 남기는 곳. 차례의 상태를 바꾸는 트랜잭션 안에서 불리므로 상태와 알림이 함께 남거나 함께 남지 않는다.
 * 사용자·회차·단계마다 한 줄뿐이라 같은 일이 다시 재생돼도(재전송·복구·PC 재시작) 알림은 늘지 않는다.
 * 보내는 일은 여기서 하지 않는다. 받을 기기마다 「보낼 것」 한 줄을 남기고, 발송은 NotifyService가 따로 한다.
 */

export type EndpointRow = typeof notifyEndpoints.$inferSelect;
export type EventRow = typeof notifyEvents.$inferSelect;

/** Windows 앱이 이만큼 안에 받으러 왔으면 떠 있는 것으로 본다(받으러 오는 간격보다 넉넉하게 둔다). */
export const LIVE_MS = 45_000;

/** 알림에 싣는 값. 차례나 채팅을 짐작할 수 없는 무작위 값이다. */
const newNoticeId = () => `ntf_${randomBytes(18).toString("base64url")}`;

export const prefsOf = (row: Pick<EndpointRow, "onStart" | "onDone" | "onFail" | "showTitle">): NotifyPrefs => ({ onStart: row.onStart, onDone: row.onDone, onFail: row.onFail, showTitle: row.showTitle });

/**
 * 받을 곳을 고른다. PC를 거쳐 등록한 Windows 앱과 PWA는 같은 기기이므로 한 곳으로만 보낸다:
 * 앱이 떠 있으면 앱으로, 꺼져 있고 그 PC의 PWA 구독이 있으면 PWA로 보낸다. 다른 기기(휴대폰)는 저마다 받는다.
 */
export function routeEndpoints(endpoints: readonly EndpointRow[], now: number): EndpointRow[] {
  const chosen: EndpointRow[] = [], devices = new Map<string, EndpointRow[]>();
  for (const item of endpoints) {
    if (!item.deviceId) chosen.push(item);
    else devices.set(item.deviceId, [...(devices.get(item.deviceId) ?? []), item]);
  }
  for (const group of devices.values()) {
    const apps = group.filter((item) => item.kind === "desktop"), pushes = group.filter((item) => item.kind === "webpush");
    const live = apps.filter((item) => item.seenAt !== null && now - item.seenAt.getTime() <= LIVE_MS);
    chosen.push(...(live.length ? live : pushes.length ? pushes : apps));
  }
  return chosen;
}

export type NoticeInput = {
  userId: string; occurrence: string; kind: NotifyKind; name: string;
  threadId: string | null; turnId: string | null; scheduleId: string | null; botId: string | null; deviceId: string | null; plannedAt: Date | null; at?: Date;
};

/** 알림 한 건을 남기고 받을 기기마다 보낼 것을 만든다. 이미 남긴 회차·단계면 아무것도 하지 않는다(null). */
export async function recordNotice(tx: Db, input: NoticeInput): Promise<string | null> {
  const stage = notifyStageOf(input.kind), at = input.at ?? new Date(), { userId } = input;
  const made = await tx.insert(notifyEvents).values({
    userId, id: newNoticeId(), occurrence: input.occurrence, stage, kind: input.kind, name: notifyName(input.name), threadId: input.threadId, turnId: input.turnId, scheduleId: input.scheduleId, botId: input.botId,
    deviceId: input.deviceId, plannedAt: input.plannedAt, occurredAt: at,
  }).onConflictDoNothing().returning({ id: notifyEvents.id });
  const id = made[0]?.id;
  if (!id) return null;
  // 끝이 정해졌으면 아직 보내지 못한 시작 알림은 보내지 않는다.
  if (stage === "terminal") {
    await tx.update(notifyDeliveries).set({ state: "cancelled" }).where(and(eq(notifyDeliveries.userId, userId), eq(notifyDeliveries.state, "pending"),
      sql`${notifyDeliveries.eventId} IN (SELECT e.id FROM notify_events e WHERE e.user_id = ${userId} AND e.occurrence = ${input.occurrence} AND e.stage IN ('start', 'ask'))`));
  }
  const rows = await tx.select({ endpoint: notifyEndpoints }).from(notifyEndpoints).leftJoin(apiTokens, eq(apiTokens.id, notifyEndpoints.tokenId))
    .where(and(eq(notifyEndpoints.userId, userId), isNull(apiTokens.revokedAt)));
  const targets = routeEndpoints(rows.map((row) => row.endpoint).filter((row) => notifyWanted(prefsOf(row), input.kind)), at.getTime());
  if (targets.length) {
    await tx.insert(notifyDeliveries).values(targets.map((target) => ({ userId, eventId: id, endpointId: target.id, state: "pending", nextAt: at, expiresAt: new Date(at.getTime() + NOTIFY_TTL_MS[stage]) })));
  }
  return id;
}

type Thread = { userId: string; id: string; title: string; executionDeviceId: string; botId: string | null };
type Turn = { id: string; kind: string; scheduleId: string | null; plannedAt: Date | null; botId: string | null };

const autoRun = (turn: Turn): turn is Turn & { scheduleId: string; plannedAt: Date } => turn.kind === "schedule" && Boolean(turn.scheduleId) && turn.plannedAt !== null;

async function startNoted(tx: Db, userId: string, occurrence: string): Promise<boolean> {
  const [row] = await tx.select({ id: notifyEvents.id }).from(notifyEvents).where(and(eq(notifyEvents.userId, userId), eq(notifyEvents.occurrence, occurrence), eq(notifyEvents.stage, "start"))).limit(1);
  return Boolean(row);
}

/** 작업명. 예약은 예약의 제목을, 그 밖에는 채팅의 제목을 쓴다. */
async function nameOf(tx: Db, thread: Thread, turn: Turn): Promise<string> {
  if (turn.scheduleId) {
    const [row] = await tx.select({ title: botSchedules.title }).from(botSchedules).where(and(eq(botSchedules.userId, thread.userId), eq(botSchedules.id, turn.scheduleId))).limit(1);
    if (row?.title.trim()) return row.title;
  }
  return thread.title;
}

/**
 * 예약 회차의 실행기가 실제로 떴다(받아들였거나, 줄 서기가 아닌 진행을 알렸다). 접수·대기·시작 허가만으로는 부르지 않는다.
 * 직접 누른 「지금 실행」과 예약이 아닌 차례는 시작을 알리지 않는다.
 */
export async function noteStarted(tx: Db, thread: Thread, turn: Turn): Promise<void> {
  if (!autoRun(turn)) return;
  const occurrence = scheduleOccurrence(turn.scheduleId, turn.plannedAt.getTime());
  if (await startNoted(tx, thread.userId, occurrence)) return;
  await recordNotice(tx, {
    userId: thread.userId, occurrence, kind: "schedule_start", name: await nameOf(tx, thread, turn), threadId: thread.id, turnId: turn.id, scheduleId: turn.scheduleId, botId: turn.botId ?? thread.botId,
    deviceId: thread.executionDeviceId, plannedAt: turn.plannedAt,
  });
}

/**
 * 봇이 답하다가 사용자의 허락이나 답을 기다리기 시작했다. 회차마다 한 번만 알린다(같은 차례에서 다시 물어도 더 알리지 않는다).
 * 끝이 정해지면 아직 보내지 못한 이 알림은 보내지 않는다.
 */
export async function noteAsking(tx: Db, thread: Thread, turn: Turn): Promise<void> {
  const auto = autoRun(turn);
  await recordNotice(tx, {
    userId: thread.userId, occurrence: auto ? scheduleOccurrence(turn.scheduleId, turn.plannedAt.getTime()) : turnOccurrence(turn.id), kind: "asking", name: await nameOf(tx, thread, turn), threadId: thread.id, turnId: turn.id,
    scheduleId: auto ? turn.scheduleId : null, botId: turn.botId ?? thread.botId, deviceId: thread.executionDeviceId, plannedAt: auto ? turn.plannedAt : null,
  });
}

/**
 * 차례의 끝이 정해졌다. 끝을 모르는 차례(확인 필요)는 부르지 않는다. 그 차례가 풀려 끝이 정해질 때 한 번 남는다.
 * ran은 실행기가 일을 받아들인 적이 있는지다. 시작도 못 한 예약 회차의 실패는 「예약 실행 실패」로 알린다.
 */
export async function noteEnded(tx: Db, thread: Thread, turn: Turn, ending: { state: "done" | "failed" | "stopped"; error: string | null; ran?: boolean }): Promise<void> {
  // 다른 앱의 봇을 기다리기만 그만둔 것이다. 그 일이 실제로 멈췄는지는 알지 못한다.
  if (ending.state === "stopped" && ending.error === CHAT_GAVE_UP_TEXT) return;
  const auto = autoRun(turn);
  const occurrence = auto ? scheduleOccurrence(turn.scheduleId, turn.plannedAt.getTime()) : turnOccurrence(turn.id);
  const unstarted = auto && ending.state === "failed" && !ending.ran && !(await startNoted(tx, thread.userId, occurrence));
  await recordNotice(tx, {
    userId: thread.userId, occurrence, kind: unstarted ? "schedule_failed" : ending.state, name: await nameOf(tx, thread, turn), threadId: thread.id, turnId: turn.id, scheduleId: auto ? turn.scheduleId : null,
    botId: turn.botId ?? thread.botId, deviceId: thread.executionDeviceId, plannedAt: auto ? turn.plannedAt : null,
  });
}
