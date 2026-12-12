import { create } from "zustand";
import { onIntent, openApp, whenReady } from "./app-intent";
import { todayKey, usePlanner } from "./planner";

/** 캘린더에서 보고 있는 날·달·일정. 데스크톱 달력과 모바일 일정 화면이 함께 쓰고, 다른 앱에 다녀와도 그대로다. */
interface CalendarView {
  selected: string; month: string;
  /** 고른 일정. 모바일에서 강조하고 오른쪽에 상세를 보인다. */
  event: string | null;
  /** 이 자리를 잡은 날. 자정을 넘겨 다시 열면 오늘부터 보인다. */
  day: string;
  go(date: string): void; look(month: string): void; pick(event: string | null): void;
}
export const useCalendarView = create<CalendarView>((set, get) => {
  const at = (date: string) => ({ selected: date, month: date.slice(0, 7), day: todayKey() });
  return { ...at(todayKey()), event: null,
    go: (date) => set({ ...at(date), event: get().selected === date ? get().event : null }),
    look: (month) => set({ month, day: todayKey() }), pick: (event) => set({ event }) };
});
/** 어제 열어 둔 채 남은 자리면 오늘로 옮긴다. */
export function freshenCalendar() { if (useCalendarView.getState().day !== todayKey()) useCalendarView.getState().go(todayKey()); }

/** 다른 앱에서 일정 하나를 연다. 그 날짜가 보이고 일정이 골라진다. */
export const openEvent = (id: string) => openApp("calendar", { id });
onIntent("calendar", ({ id }) => whenReady(usePlanner, (state) => Boolean(state.events[id]), () => {
  const event = usePlanner.getState().events[id]!;
  useCalendarView.getState().go(event.start.slice(0, 10));
  useCalendarView.getState().pick(id);
}));
