import { invalid } from "./errors.js";

/**
 * 내장 봇의 예약: 정한 때에 봇에게 말을 보낸다. 시각은 모두 봇이 도는 PC의 시간대로 읽는다.
 */

/** once: 한 번 · daily: 고른 요일의 정한 시각(요일이 비면 매일) · every: 몇 분마다 */
export type BotScheduleRule =
  | { kind: "once"; at: number }
  | { kind: "daily"; time: string; days: number[] }
  | { kind: "every"; minutes: number };

export const MAX_BOT_SCHEDULES = 30;
export const MAX_BOT_SCHEDULE_TITLE = 60;
export const MAX_BOT_SCHEDULE_TEXT = 20_000;
/** 봇이 쉬지 않고 도는 예약을 막는다. */
export const MIN_BOT_SCHEDULE_MINUTES = 5;
export const MAX_BOT_SCHEDULE_MINUTES = 7 * 24 * 60;

/** 대화방 예약의 대상. host면 돌 때의 매니저가, bot이면 이 예약의 봇이 받는다. spaceId는 예약을 저장했을 때의 방의 스페이스이고, 방의 스페이스가 달라지면 다시 저장해 확인할 때까지 돌지 않는다. */
export type BotScheduleRoom = { id: string; name: string; target: "host" | "bot"; spaceId: string | null; workDir: string | null };

export type BotSchedule = {
  id: string;
  botId: string;
  /** 대화방 예약이면 그 방. 답은 채팅이 아니라 방에 쌓인다. */
  room?: BotScheduleRoom | null;
  title: string;
  /** 봇에게 시킬 말. */
  text: string;
  rule: BotScheduleRule;
  /** 앞선 세션을 이어 갈지. 아니면 실행할 때마다 새 세션이다(기억 폴더는 어느 쪽이든 같다). */
  keep: boolean;
  /** 답이 쌓이는 채팅. 아직 돌지 않았으면 null이다. */
  threadId: string | null;
  enabled: boolean;
  /** 다음에 돌 때(epoch 밀리초). 꺼 두었거나 더 돌지 않으면 null이다. */
  nextAt: number | null;
  lastAt: number | null;
  /** 마지막에 시작하지 못한 까닭. */
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};
/** 화면이 받는 예약 하나. running은 그 채팅에서 봇이 지금 답하는 중인지다. */
export type BotScheduleView = BotSchedule & { running: boolean };
export type BotScheduleInput = { title: string; text: string; rule: BotScheduleRule; keep: boolean; enabled: boolean; room?: BotScheduleRoom | null };
export type BotScheduleListResponse = { schemaVersion: 1; items: BotScheduleView[] };
export type BotScheduleResponse = { schemaVersion: 1; schedule: BotScheduleView };

export const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function parseBotScheduleRule(value: unknown): BotScheduleRule {
  if (!isRecord(value)) invalid("rule: 언제 돌지 정해 주세요.");
  const only = (...keys: string[]) => { for (const key of Object.keys(value)) if (key !== "kind" && !keys.includes(key)) invalid(`rule: 허용하지 않는 항목입니다: ${key}`); };
  if (value.kind === "once") {
    only("at");
    if (typeof value.at !== "number" || !Number.isSafeInteger(value.at) || value.at <= 0) invalid("rule.at: 시각이 올바르지 않습니다.");
    return { kind: "once", at: value.at as number };
  }
  if (value.kind === "daily") {
    only("time", "days");
    if (typeof value.time !== "string" || !TIME.test(value.time)) invalid("rule.time: 09:00 꼴의 시각을 적어 주세요.");
    const days = value.days ?? [];
    if (!Array.isArray(days) || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) invalid("rule.days: 요일은 0(일)부터 6(토)까지의 수입니다.");
    return { kind: "daily", time: value.time as string, days: [...new Set(days as number[])].sort((a, b) => a - b) };
  }
  if (value.kind === "every") {
    only("minutes");
    if (typeof value.minutes !== "number" || !Number.isInteger(value.minutes) || value.minutes < MIN_BOT_SCHEDULE_MINUTES || value.minutes > MAX_BOT_SCHEDULE_MINUTES) {
      invalid(`rule.minutes: ${MIN_BOT_SCHEDULE_MINUTES}분부터 7일까지로 적어 주세요.`);
    }
    return { kind: "every", minutes: value.minutes as number };
  }
  return invalid("rule.kind: once·daily·every 가운데 하나여야 합니다.");
}

/** 이름을 적지 않은 예약의 이름: 시킬 말의 첫 줄. */
export function botScheduleTitle(text: string): string {
  const line = Array.from(text.split(/\r?\n/).map((item) => item.trim()).find(Boolean) ?? "예약");
  return line.length > 40 ? `${line.slice(0, 39).join("")}…` : line.join("");
}

/** 예약 만들기·고치기의 본문. partial이면 준 항목만 돌려준다(고치기). */
export function parseBotScheduleInput(value: unknown, partial = false): Partial<BotScheduleInput> {
  if (!isRecord(value)) invalid("요청 본문이 객체여야 합니다.");
  for (const key of Object.keys(value)) if (!["title", "text", "rule", "keep", "enabled", "room"].includes(key)) invalid(`요청: 허용하지 않는 항목입니다: ${key}`);
  const result: Partial<BotScheduleInput> = {};
  if (!partial || value.text !== undefined) {
    if (typeof value.text !== "string" || !value.text.trim()) invalid("text: 봇에게 시킬 말을 적어 주세요.");
    const body = (value.text as string).replace(/\r\n?/g, "\n").trim();
    if (Array.from(body).length > MAX_BOT_SCHEDULE_TEXT) invalid(`text: ${MAX_BOT_SCHEDULE_TEXT.toLocaleString("en-US")}자 이내여야 합니다.`);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body)) invalid("text: 제어 문자는 쓸 수 없습니다.");
    result.text = body;
  }
  if (!partial || value.title !== undefined) {
    if (value.title !== undefined && (typeof value.title !== "string" || Array.from(value.title).length > MAX_BOT_SCHEDULE_TITLE || /[\x00-\x1f\x7f]/.test(value.title))) {
      invalid(`title: ${MAX_BOT_SCHEDULE_TITLE}자 이내 한 줄 텍스트를 입력하세요.`);
    }
    const title = typeof value.title === "string" ? value.title.trim() : "";
    // 이름을 비우면 시킬 말의 첫 줄이 이름이다. 고칠 때 시킬 말을 함께 주지 않았으면 부르는 쪽이 채운다.
    result.title = title || (result.text ? botScheduleTitle(result.text) : "");
  }
  if (!partial || value.rule !== undefined) result.rule = parseBotScheduleRule(value.rule);
  for (const key of ["keep", "enabled"] as const) {
    if (partial && value[key] === undefined) continue;
    if (value[key] !== undefined && typeof value[key] !== "boolean") invalid(`${key}: boolean이어야 합니다.`);
    result[key] = value[key] === undefined ? key === "enabled" : value[key] as boolean;
  }
  if (value.room !== undefined) result.room = parseBotScheduleRoom(value.room);
  return result;
}

const ROOM_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;
export function parseBotScheduleRoom(value: unknown): BotScheduleRoom | null {
  if (value === null) return null;
  if (!isRecord(value)) invalid("room: 객체이거나 null이어야 합니다.");
  if (typeof value.id !== "string" || !ROOM_ID.test(value.id)) invalid("room.id: ID 형식이 아닙니다.");
  if (value.target !== "host" && value.target !== "bot") invalid("room.target: host, bot 가운데 하나여야 합니다.");
  if (value.spaceId !== null && value.spaceId !== undefined && (typeof value.spaceId !== "string" || !ROOM_ID.test(value.spaceId))) invalid("room.spaceId: ID 형식이 아닙니다.");
  const name = typeof value.name === "string" ? Array.from(value.name.replace(/[\x00-\x1f\x7f]+/g, " ").trim()).slice(0, 60).join("") : "";
  return { id: value.id as string, name, target: value.target as "host", spaceId: (value.spaceId as string | null | undefined) ?? null, workDir: typeof value.workDir === "string" && value.workDir.length <= 2_000 ? value.workDir : null };
}

/**
 * after보다 뒤의 첫 실행 시각(epoch 밀리초). 더 돌지 않으면 null이다.
 * 몇 분마다 도는 예약은 anchor(앞선 예정 시각)에서 간격을 세어, 조금 늦게 돌아도 시각이 밀리지 않는다.
 */
export function nextBotScheduleTime(rule: BotScheduleRule, after: number, anchor: number = after): number | null {
  if (rule.kind === "once") return rule.at > after ? rule.at : null;
  if (rule.kind === "every") {
    const step = rule.minutes * 60_000;
    return anchor + Math.max(1, Math.floor((after - anchor) / step) + 1) * step;
  }
  const [hour, minute] = rule.time.split(":").map(Number) as [number, number];
  const base = new Date(after);
  for (let day = 0; day <= 7; day += 1) {
    const at = new Date(base.getFullYear(), base.getMonth(), base.getDate() + day, hour, minute, 0, 0);
    if (at.getTime() > after && (!rule.days.length || rule.days.includes(at.getDay()))) return at.getTime();
  }
  return null;
}

const clockText = (hour: number, minute: number) => `${hour < 12 ? "오전" : "오후"} ${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")}`;

/** 시각을 「오늘 오전 9:00」「내일 오후 3:00」「12월 24일 (목) 오전 9:00」으로. */
export function botScheduleTimeLabel(at: number, now: number = Date.now()): string {
  const date = new Date(at);
  const today = new Date(now);
  const days = Math.round((new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  const day = days === 0 ? "오늘" : days === 1 ? "내일" : days === -1 ? "어제"
    : `${date.getFullYear() === today.getFullYear() ? "" : `${date.getFullYear()}년 `}${date.getMonth() + 1}월 ${date.getDate()}일 (${WEEKDAY_LABELS[date.getDay()]})`;
  return `${day} ${clockText(date.getHours(), date.getMinutes())}`;
}

/** 언제 도는지 한 줄로: 「평일 오전 9:00」「2시간마다」「12월 24일 (목) 오전 9:00에 한 번」. */
export function botScheduleRuleLabel(rule: BotScheduleRule, now: number = Date.now()): string {
  if (rule.kind === "once") return `${botScheduleTimeLabel(rule.at, now)}에 한 번`;
  if (rule.kind === "every") {
    if (rule.minutes % 1_440 === 0) return `${rule.minutes / 1_440}일마다`;
    if (rule.minutes % 60 === 0) return `${rule.minutes / 60}시간마다`;
    return `${rule.minutes}분마다`;
  }
  const [hour, minute] = rule.time.split(":").map(Number) as [number, number];
  const days = rule.days.join("");
  // 요일은 월요일부터 적는다.
  const names = [...rule.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => WEEKDAY_LABELS[day]).join("·");
  const when = !days || days === "0123456" ? "매일" : days === "12345" ? "평일" : days === "06" ? "주말" : `매주 ${names}`;
  return `${when} ${clockText(hour, minute)}`;
}
