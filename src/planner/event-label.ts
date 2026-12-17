import { eventDays, type CalendarEvent } from "@relay/core";

/* 일정의 제목과 때를 글로. `relay event`와 이벤트 예약이 함께 쓴다. 일정의 시각은 시간대 없이 적혀 있어 이 PC의 시간대로 읽는다. */

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const dayAt = (key: string) => { const [year, month, day] = key.split("-").map(Number); return new Date(year!, month! - 1, day!); };
export const dayName = (key: string) => `${key} (${WEEK[dayAt(key).getDay()]})`;
const clock = (at: string) => at.slice(11);
export const eventLabel = (event: Pick<CalendarEvent, "title">) => event.title.trim() || "제목 없는 일정";

/** 일정의 때: 종일이면 날짜만, 아니면 시각까지. 하루를 넘으면 끝 날짜도 적는다. */
export function eventWhen(event: Pick<CalendarEvent, "allDay" | "start" | "end">): string {
  const { first, last } = eventDays(event);
  if (event.allDay) return first === last ? `${dayName(first)} 종일` : `${dayName(first)} ~ ${dayName(last)} 종일`;
  return first === last ? `${dayName(first)} ${clock(event.start)}~${clock(event.end)}` : `${dayName(first)} ${clock(event.start)} ~ ${dayName(last)} ${clock(event.end)}`;
}

/** 일정이 시작하고 끝나는 때(epoch 밀리초). 종일 일정은 첫날 0시부터 마지막 날의 자정까지다. */
export function eventSpan(event: Pick<CalendarEvent, "allDay" | "start" | "end">): { start: number; end: number } {
  const at = (value: string) => { const day = dayAt(value.slice(0, 10)); day.setHours(Number(value.slice(11, 13)) || 0, Number(value.slice(14, 16)) || 0); return day.getTime(); };
  if (!event.allDay) return { start: at(event.start), end: at(event.end) };
  const last = dayAt(event.end.slice(0, 10));
  last.setDate(last.getDate() + 1);
  return { start: dayAt(event.start.slice(0, 10)).getTime(), end: last.getTime() };
}
