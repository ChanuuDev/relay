import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Paperclip, Plus } from "lucide-react";
import { addDays, compareEvents, daysBetween, eventDays, holidaysBetween, weekdayOf, type Holiday } from "@relay/core";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { freshenCalendar, useCalendarView } from "../../lib/calendar-view";
import { useDesktop } from "../../lib/desktop-store";
import { eventLabel, parseDate, todayKey, usePlanner, type CalendarEvent } from "../../lib/planner";
import { MobileCalendar } from "../../mobile/screens/calendar";
import { useMobileApp } from "../../mobile/slots";
import { draftFor, draftOf, EventDialog, holidayTitle, shifted, sourceText, timeText, useHolidays, useToday, type Draft } from "./calendar-event";
import { AttachmentChip, PlannerNotice, PlannerSync, PlannerUndo } from "./planner-common";

const DRAG_TYPE = "application/x-relay-event";
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const monthTitle = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long" });
const dayTitle = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long" });
const fullDay = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
/** 날 칸에 쓰는 이름. 대체공휴일은 그대로 「대체공휴일」이다. */
const holidayLabel = (items: Holiday[]) => [...new Set(items.map((item) => item.name))].join(" · ");
/** 아주 좁은 달력(모바일)에 쓰는 짧은 이름 */
const shortName = (item: Holiday) => (item.kind === "substitute" ? "대체휴일" : item.name.includes("선거") ? "선거일" : item.name === "임시공휴일" ? "임시휴일" : item.name);
const holidayShort = (items: Holiday[]) => [...new Set(items.map(shortName))].join("·");

/** 캘린더: 월 달력과 고른 날의 일정. 일정은 종일·시간 단위이며 메모와 Task를 첨부한다. */
function CalendarAi() {
  const selected = useCalendarView((s) => s.selected);
  const month = useCalendarView((s) => s.month);
  return <AppAi app="calendar" context={{ label: "선택일 · " + selected, info: `선택일 ${selected}, 표시 월 ${month}` }} />;
}

export function CalendarWindow() { return useMobileApp() ? <Window id="calendar" bodyClassName="planner-body"><CalendarAi /><MobileCalendar /></Window> : <DesktopCalendar />; }

function DesktopCalendar() {
  const events = usePlanner((state) => state.events);
  const today = useToday();
  const selected = useCalendarView((state) => state.selected);
  const month = useCalendarView((state) => state.month);
  const setSelected = (date: string) => useCalendarView.setState({ selected: date });
  const setMonth = (next: string) => useCalendarView.setState({ month: next });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [pane, setPane] = useState<"month" | "agenda">("month");
  const gridRef = useRef<HTMLDivElement>(null);
  // 창을 닫았다 열면 오늘부터 보인다.
  useEffect(() => {
    freshenCalendar();
    return () => { if (!useDesktop.getState().windows.calendar.open) useCalendarView.getState().go(todayKey()); };
  }, []);

  const first = `${month}-01`;
  const start = addDays(first, -weekdayOf(first));
  const days = useMemo(() => Array.from({ length: 42 }, (_, index) => addDays(start, index)), [start]);
  const last = days[41]!;
  const byDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const event of Object.values(events).sort(compareEvents)) {
      const span = eventDays(event);
      const from = span.first < start ? start : span.first;
      const to = span.last > last ? last : span.last;
      for (let day = from; day <= to; day = addDays(day, 1)) { const list = map.get(day) ?? []; list.push(event); map.set(day, list); }
    }
    return map;
  }, [events, start, last]);
  const { holidays, sources } = useHolidays(start, last);
  const selectedHolidays = holidays.get(selected) ?? (selected < start || selected > last ? holidaysBetween(selected, selected) : []);
  const selectedSource = sources.find((source) => source.year === Number(selected.slice(0, 4)));
  const agenda = useMemo(() => Object.values(events).filter((event) => { const span = eventDays(event); return span.first <= selected && span.last >= selected; }).sort(compareEvents),
    [events, selected]);

  const go = (date: string, focus = false) => {
    setSelected(date);
    if (date.slice(0, 7) !== month) setMonth(date.slice(0, 7));
    if (focus) requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus());
  };
  const shiftMonth = (delta: number) => {
    const date = parseDate(`${month}-01`);
    date.setMonth(date.getMonth() + delta);
    const next = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    setMonth(next);
    const day = Math.min(Number(selected.slice(8, 10)), new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate());
    setSelected(`${next}-${String(day).padStart(2, "0")}`);
  };
  function onGridKey(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (steps[event.key] !== undefined) { event.preventDefault(); go(addDays(selected, steps[event.key]!), true); return; }
    if (event.key === "PageUp" || event.key === "PageDown") { event.preventDefault(); shiftMonth(event.key === "PageUp" ? -1 : 1); return; }
    if (event.key === "Home") { event.preventDefault(); go(today, true); return; }
    if (event.key === "Enter") { event.preventDefault(); setDraft(draftFor(selected, false)); }
  }
  function onDrop(event: DragEvent<HTMLElement>, day: string) {
    const id = event.dataTransfer.getData(DRAG_TYPE);
    event.preventDefault();
    setDropDay(null);
    const target = id ? usePlanner.getState().events[id] : undefined;
    if (!target) return;
    const delta = daysBetween(target.start.slice(0, 10), day);
    if (delta) usePlanner.getState().updateEvent(id, shifted(target, delta));
    setSelected(day);
  }

  const chip = (event: CalendarEvent, day: string) => <li key={event.id} className="cal-chip" data-color={event.color} data-all-day={event.allDay ? "" : undefined}
    data-id={event.id} draggable data-tooltip={`${eventLabel(event)} · ${timeText(event, day)}`}
    onDragStart={(drag) => { drag.dataTransfer.setData(DRAG_TYPE, event.id); drag.dataTransfer.effectAllowed = "move"; drag.stopPropagation(); }}
    onClick={(click) => { click.stopPropagation(); setSelected(day); setDraft(draftOf(event)); }}>
    {!event.allDay && <span className="cal-chip-time">{eventDays(event).first === day ? event.start.slice(11, 16) : ""}</span>}
    <span className="cal-chip-title">{eventLabel(event)}</span>
  </li>;

  const monthEventCount = useMemo(
    () => new Set(days.filter((day) => day.startsWith(month)).flatMap((day) => (byDay.get(day) ?? []).map((event) => event.id))).size,
    [days, month, byDay],
  );

  return <Window id="calendar" bodyClassName="planner-body" header={
    <WindowTitleBar id="calendar" compact={<div className="cal-tools" role="group" aria-label="달력 이동">
      <div className="planner-segment planner-pane-toggle" role="tablist" aria-label="보기">
        <button type="button" role="tab" aria-selected={pane === "month"} onClick={() => setPane("month")}>달력</button>
        <button type="button" role="tab" aria-selected={pane === "agenda"} onClick={() => setPane("agenda")}>일정</button>
      </div>
      <div className="cal-nav-pill">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="이전 달" title="이전 달" onClick={() => shiftMonth(-1)}><ChevronLeft aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="sm" className="cal-today" title="오늘로 이동" onClick={() => go(today, true)}>오늘</Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="다음 달" title="다음 달" onClick={() => shiftMonth(1)}><ChevronRight aria-hidden="true" /></Button>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" className="cal-add-btn" aria-label="새 일정" title="새 일정" onClick={() => setDraft(draftFor(selected, false))}><CalendarPlus aria-hidden="true" /></Button>
    </div>} />}>
    <CalendarAi />
    <PlannerNotice />
    <SplitView name="calendar" label="고른 날 일정" position="end" className="cal-layout" data-pane={pane} defaultWidth={292} minWidth={232} maxWidth={420} minMain={420} side={
      <aside className="cal-agenda material-chrome" aria-label="고른 날 일정">
        <header className="cal-agenda-head">
          <div><h3>{dayTitle.format(parseDate(selected))}</h3><span className="cal-agenda-badge" data-today={selected === today ? "" : undefined}>{selected === today ? "오늘" : `${parseDate(selected).getFullYear()}년`}</span></div>
          <Button type="button" variant="outline" size="icon-xs" aria-label="이날 새 일정" title="이날 새 일정" onClick={() => setDraft(draftFor(selected, false))}><Plus aria-hidden="true" /></Button>
        </header>
        {agenda.length || selectedHolidays.length ? <ol className="cal-agenda-list">
          {selectedHolidays.map((item) => <li key={`${item.kind}:${item.name}`} className="cal-agenda-holiday" data-kind={item.kind}
            data-source={selectedSource?.source ?? "computed"} data-tooltip={sourceText(selectedSource)}>
            <span className="cal-agenda-time">휴일</span>
            <span className="cal-agenda-title">{holidayTitle(item)}</span>
          </li>)}
          {agenda.map((event) => <li key={event.id}>
            <button type="button" className="cal-agenda-item" data-color={event.color} data-id={event.id} onClick={() => setDraft(draftOf(event))}>
              <span className="cal-agenda-time">{timeText(event, selected)}</span>
              <span className="cal-agenda-text">
                <span className="cal-agenda-title">{eventLabel(event)}</span>
                {event.memo.trim() && <span className="cal-agenda-memo">{event.memo.trim().split("\n")[0]}</span>}
              </span>
              {event.attachments.length > 0 && <span className="board-card-flag" data-tooltip={`첨부 ${event.attachments.length}개`}><Paperclip aria-hidden="true" />{event.attachments.length}</span>}
            </button>
            {event.attachments.length > 0 && <div className="cal-agenda-attachments">
              {event.attachments.map((item) => <AttachmentChip key={`${item.kind}:${item.id}`} kind={item.kind} id={item.id} />)}
            </div>}
          </li>)}
        </ol> : <div className="planner-empty">
          <span className="planner-empty-icon"><CalendarDays aria-hidden="true" /></span>
          <strong>일정이 없습니다</strong>
          <span>날짜를 두 번 누르면 종일 일정을, + 단추로 시간 일정을 만듭니다.</span>
        </div>}
        <div className="notes-footer"><span>{monthTitle.format(parseDate(`${month}-01`))} 일정 {monthEventCount}개</span><PlannerSync /></div>
      </aside>} main={
      <section className="cal-month" aria-label="월 달력">
        <div className="cal-month-head">
          <h2 className="cal-month-title">{monthTitle.format(parseDate(`${month}-01`))}</h2>
          <span className="cal-month-pill" aria-hidden="true">일정 {monthEventCount}개</span>
        </div>
        <div className="cal-weekdays" aria-hidden="true">{WEEKDAYS.map((name, index) => <span key={name} data-weekday={index}>{name}</span>)}</div>
        <div className="cal-grid" role="grid" aria-label={`${monthTitle.format(parseDate(`${month}-01`))} 달력`} ref={gridRef} onKeyDown={onGridKey}>
          {Array.from({ length: 6 }, (_, week) => <div key={week} className="cal-week" role="row">
            {days.slice(week * 7, week * 7 + 7).map((day) => {
              const list = byDay.get(day) ?? [];
              const more = list.length - 3;
              const off = holidays.get(day);
              return <div key={day} role="gridcell" className="cal-day" data-date={day} tabIndex={day === selected ? 0 : -1}
                aria-selected={day === selected} aria-label={`${fullDay.format(parseDate(day))}${off ? `, ${holidayLabel(off)}` : ""}${list.length ? `, 일정 ${list.length}개` : ""}`}
                data-out={day.slice(0, 7) !== month ? "" : undefined} data-today={day === today ? "" : undefined} data-weekday={weekdayOf(day)}
                data-drop={dropDay === day ? "" : undefined} data-holiday={off ? "" : undefined}
                onClick={() => setSelected(day)} onDoubleClick={() => setDraft(draftFor(day, true))}
                onDragOver={(event) => { if (!event.dataTransfer.types.includes(DRAG_TYPE)) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; if (dropDay !== day) setDropDay(day); }}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropDay === day) setDropDay(null); }}
                onDrop={(event) => onDrop(event, day)}>
                <div className="cal-day-head">
                  {off && <span className="cal-holiday" data-tooltip={off.map(holidayTitle).join(" · ")}>
                    <span className="cal-holiday-full">{holidayLabel(off)}</span><span className="cal-holiday-short" aria-hidden="true">{holidayShort(off)}</span>
                  </span>}
                  <span className="cal-day-num">{Number(day.slice(8, 10))}</span>
                </div>
                {list.length > 0 && <ul className="cal-chips">{list.slice(0, more > 0 ? 2 : 3).map((event) => chip(event, day))}</ul>}
                {more > 0 && <span className="cal-more">+{more + 1}개</span>}
              </div>;
            })}
          </div>)}
        </div>
      </section>} />
    <EventDialog draft={draft} onClose={() => setDraft(null)} />
    <PlannerUndo kind="event" />
  </Window>;
}
