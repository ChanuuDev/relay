import { invalid } from "./errors.js";

/*
 * 작업 상태 알림. 맡긴 일 한 건(회차)마다 시작 한 번과 끝 한 번까지만 알린다.
 * 예약의 자동 실행은 `예약 ID + 원래 예정 시각`으로, 그 밖의 일은 차례 ID로 회차를 가린다. 내부 재시도와 복구는 같은 회차다.
 * 상태를 정하는 저장소가 회차·단계마다 한 줄만 남기고, 받는 기기마다 한 번씩 보낸다.
 */

/** 알림의 종류. schedule_start는 시작 단계, asking은 봇이 허락이나 답을 기다리기 시작한 때(회차마다 한 번), 나머지는 끝 단계다. */
export const NOTIFY_KINDS = ["schedule_start", "done", "stopped", "failed", "schedule_failed", "asking"] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
export type NotifyStage = "start" | "ask" | "terminal";
export const notifyStageOf = (kind: NotifyKind): NotifyStage => (kind === "schedule_start" ? "start" : kind === "asking" ? "ask" : "terminal");

/** 푸시 서비스가 붙잡아 둘 시간. 늦게 닿은 시작 알림은 새 소식이 아니므로 짧게 둔다. */
export const NOTIFY_TTL_MS: Record<NotifyStage, number> = { start: 60_000, ask: 60 * 60_000, terminal: 24 * 60 * 60_000 };

/** 기기마다 고르는 것. 처음에는 세 가지를 모두 받고, 작업명은 잠금 화면에 보이지 않게 꺼 둔다. */
export type NotifyPrefs = { onStart: boolean; onDone: boolean; onFail: boolean; showTitle: boolean };
export const NOTIFY_DEFAULT_PREFS: NotifyPrefs = { onStart: true, onDone: true, onFail: true, showTitle: false };

/** 이 종류를 이 기기가 받기로 했는지. 중단·실패와, 사람의 확인을 기다리는 일은 한 설정으로 묶는다. */
export const notifyWanted = (prefs: NotifyPrefs, kind: NotifyKind): boolean =>
  kind === "schedule_start" ? prefs.onStart : kind === "done" ? prefs.onDone : prefs.onFail;

/** desktop은 Windows 앱(떠 있는 동안 받아 간다), webpush는 설치한 PWA(브라우저 푸시 서비스로 보낸다). */
export type NotifyEndpointKind = "desktop" | "webpush";

export type NotifyEndpoint = {
  id: string; kind: NotifyEndpointKind;
  /** 설치 단위. 화면이 만들어 그 기기에 남겨 두는 값이다. */
  installId: string;
  /** 같은 PC의 Relay를 거쳐 등록했으면 그 PC다. 같은 PC의 Windows 앱과 PWA를 한 기기로 묶는 데 쓴다. */
  deviceId: string | null;
  label: string; timeZone: string; prefs: NotifyPrefs; createdAt: number; updatedAt: number;
};

export type NotifySubscription = { endpoint: string; p256dh: string; auth: string };
export type NotifyEndpointInput = { kind: NotifyEndpointKind; installId: string; label: string; timeZone: string; prefs: NotifyPrefs; subscription: NotifySubscription | null };

/** publicKey는 PWA가 구독할 때 쓰는 VAPID 공개키다. 푸시를 보낼 수 없는 저장소(이 PC만 쓰는 자료)에서는 null이다. */
export type NotifyConfigResponse = { schemaVersion: 1; publicKey: string | null; endpoint: NotifyEndpoint | null };
export type NotifyEndpointResponse = { schemaVersion: 1; endpoint: NotifyEndpoint };

/** 기기에 보이는 알림 한 건. id는 뜻을 담지 않은 값이고, 누르면 이 값으로 갈 곳을 다시 묻는다. */
export type NotifyNotice = { id: string; kind: NotifyKind; title: string; body: string; tag: string; at: number };
export type NotifyFeedResponse = { schemaVersion: 1; items: NotifyNotice[] };

/** 알림을 눌렀을 때 열 곳. 채팅이 지워졌으면 gone이다(목록으로 안내한다). */
export type NotifyTargetResponse = { schemaVersion: 1; id: string; kind: NotifyKind; threadId: string | null; turnId: string | null; scheduleId: string | null; botId: string | null; gone: boolean; at: number;
  /** 그 채팅이 대화방(Messenger)의 실행 채팅이면 그 방. 그때는 채팅이 아니라 방을 연다. */
  roomId?: string | null };

/** 접수하기도 전에 PC에서 실패로 정해진 예약 회차. PC가 보관했다가 같은 회차 키로 알린다. */
export type NotifyOccurrenceInput = { scheduleId: string; plannedAt: number; botId: string | null; title: string; threadId: string | null; error: string | null; at: number };

export const NOTIFY_TITLES: Record<NotifyKind, string> = {
  schedule_start: "예약 작업 시작", done: "작업 완료", stopped: "작업 중단", failed: "작업 실패", schedule_failed: "예약 실행 실패", asking: "확인 필요",
};

export const NOTIFY_DEFAULT_ZONE = "Asia/Seoul";
export const MAX_NOTIFY_NAME = 40;

/** 예약 회차의 키. 예정 시각은 UTC 시각 그대로 적어 같은 대화의 다음 회차와 겹치지 않는다. */
export const scheduleOccurrence = (scheduleId: string, plannedAt: number) => `sch:${scheduleId}:${new Date(plannedAt).toISOString()}`;
export const turnOccurrence = (turnId: string) => `trn:${turnId}`;

/** 한 회차의 시작 카드를 결과가 갈아 끼우도록 두 단계가 같은 태그를 쓴다. 회차 키를 드러내지 않게 짧게 섞는다. */
export function notifyTag(occurrence: string): string {
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let index = 0; index < occurrence.length; index += 1) {
    const code = occurrence.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `relay-task-${a.toString(36)}${b.toString(36)}`;
}

/** 작업명으로 쓸 짧은 한 줄. 예약·전달 채팅 제목의 머리말은 뗀다. */
export function notifyName(value: string | null | undefined): string {
  const flat = (value ?? "").replace(/\s+/g, " ").trim().replace(/^(?:예약|전달):\s*/, "");
  const chars = Array.from(flat);
  return chars.length > MAX_NOTIFY_NAME ? `${chars.slice(0, MAX_NOTIFY_NAME - 1).join("")}…` : flat;
}

export function notifyClock(at: number, timeZone: string): string {
  const format = (zone: string) => new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone }).format(at);
  try { return format(timeZone); } catch { return format(NOTIFY_DEFAULT_ZONE); }
}

/**
 * 알림의 제목과 본문. 제목에는 상태를 글자로 적고, 본문에는 발생 시각을 넣는다(늦게 닿아도 언제 일인지 알 수 있다).
 * name은 「작업명 표시」를 켠 기기에만 넘긴다. 대화 원문·명령 출력·경로·오류 전문은 넣지 않는다.
 */
export function notifyText(kind: NotifyKind, input: { name: string | null; at: number; plannedAt: number | null; timeZone: string }): { title: string; body: string } {
  const name = input.name ? `「${input.name}」 ` : "";
  const planned = input.plannedAt === null ? "" : `${notifyClock(input.plannedAt, input.timeZone)} `;
  const line =
    kind === "schedule_start" ? `${planned}예약 ${name}작업을 시작했어요.`
    : kind === "done" ? (name ? `${name}작업이 끝났어요.` : "맡긴 작업이 끝났어요.")
    : kind === "stopped" ? `요청에 따라 ${name}작업을 멈췄어요.`
    : kind === "failed" ? `${name}작업을 완성하지 못했어요. 원인을 확인해 주세요.`
    : kind === "asking" ? `${name}작업이 허락이나 답을 기다리고 있어요.`
    : `${planned}예약 ${name}작업을 시작하지 못했어요.`;
  return { title: NOTIFY_TITLES[kind], body: `${line} · ${notifyClock(input.at, input.timeZone)}` };
}

const record = (value: unknown, where = "요청"): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${where}: 객체여야 합니다.`);
  return value as Record<string, unknown>;
};
const INSTALL = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

export function parseNotifyInstall(value: unknown): string {
  if (typeof value !== "string" || !INSTALL.test(value)) invalid("installId: 설치 식별자 형식이 아닙니다.");
  return value as string;
}

export function parseNotifyEndpointKind(value: unknown): NotifyEndpointKind {
  if (value !== "desktop" && value !== "webpush") invalid("kind: desktop·webpush 가운데 하나여야 합니다.");
  return value as NotifyEndpointKind;
}

/** 푸시 서비스 주소는 https만 받는다. 서버가 그 주소로 요청을 보내므로 사설 주소처럼 보이는 것은 서버가 한 번 더 거른다. */
function parseSubscription(value: unknown): NotifySubscription {
  const item = record(value, "subscription");
  const keys = item.keys === undefined ? item : record(item.keys, "subscription.keys");
  const { endpoint } = item, { p256dh, auth } = keys;
  if (typeof endpoint !== "string" || endpoint.length > 2000) invalid("subscription.endpoint: 푸시 주소가 아닙니다.");
  let url: URL;
  try { url = new URL(endpoint as string); } catch { invalid("subscription.endpoint: 푸시 주소가 아닙니다."); }
  if (url!.protocol !== "https:" || url!.username || url!.password) invalid("subscription.endpoint: https 주소만 받습니다.");
  if (typeof p256dh !== "string" || !B64URL.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) invalid("subscription.p256dh: 공개키 형식이 아닙니다.");
  if (typeof auth !== "string" || !B64URL.test(auth) || auth.length < 16 || auth.length > 64) invalid("subscription.auth: 인증값 형식이 아닙니다.");
  return { endpoint: endpoint as string, p256dh: p256dh as string, auth: auth as string };
}

export function parseNotifyEndpointInput(value: unknown): NotifyEndpointInput {
  const body = record(value), kind = parseNotifyEndpointKind(body.kind);
  const prefs = body.prefs === undefined || body.prefs === null ? {} : record(body.prefs, "prefs");
  const flag = (key: keyof NotifyPrefs) => (typeof prefs[key] === "boolean" ? (prefs[key] as boolean) : NOTIFY_DEFAULT_PREFS[key]);
  const label = typeof body.label === "string" ? Array.from(body.label.replace(/\s+/g, " ").trim()).slice(0, 80).join("") : "";
  const timeZone = typeof body.timeZone === "string" && /^[A-Za-z0-9_+\-/]{1,64}$/.test(body.timeZone) ? body.timeZone : NOTIFY_DEFAULT_ZONE;
  if (kind === "webpush" && (body.subscription === undefined || body.subscription === null)) invalid("subscription: 푸시 구독이 필요합니다.");
  return {
    kind, installId: parseNotifyInstall(body.installId), label, timeZone,
    prefs: { onStart: flag("onStart"), onDone: flag("onDone"), onFail: flag("onFail"), showTitle: flag("showTitle") },
    subscription: kind === "webpush" ? parseSubscription(body.subscription) : null,
  };
}

export function parseNotifyOccurrence(value: unknown): NotifyOccurrenceInput {
  const body = record(value);
  const idOf = (field: string, need: boolean): string | null => {
    const found = body[field];
    if (found === undefined || found === null) { if (need) invalid(`${field}: ID가 필요합니다.`); return null; }
    if (typeof found !== "string" || !ID.test(found)) invalid(`${field}: ID 형식이 아닙니다.`);
    return found as string;
  };
  const time = (field: string): number => {
    const found = body[field];
    if (typeof found !== "number" || !Number.isSafeInteger(found) || found <= 0 || found > 8_640_000_000_000_000) invalid(`${field}: 시각이 아닙니다.`);
    return found as number;
  };
  const text = (field: string, max: number) => (typeof body[field] === "string" ? Array.from(body[field] as string).slice(0, max).join("") : "");
  return { scheduleId: idOf("scheduleId", true)!, plannedAt: time("plannedAt"), botId: idOf("botId", false), title: text("title", 400), threadId: idOf("threadId", false), error: text("error", 2000) || null, at: time("at") };
}
