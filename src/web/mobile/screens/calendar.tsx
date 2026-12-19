import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, FileText, ListTodo, PenLine, Plus, Trash2 } from "lucide-react";
import { addDays, compareEvents, daysBetween, eventDays, weekdayOf } from "@relay/core";
import { COLOR_LABELS, draftFor, draftOf, EventDialog, holidayTitle, shifted, sourceText, timeText, useHolidays, useToday, type Draft } from "../../components/apps/calendar-event";
import { AgendaField } from "../../components/apps/agenda-links";
import { AttachmentChip, PlannerNotice, PlannerSync, PlannerUndo } from "../../components/apps/planner-common";
import { Button } from "../../components/ui/button";
import { freshenCalendar, useCalendarView } from "../../lib/calendar-view";
import { useNotes, labelOf } from "../../lib/notes";
import { eventLabel, openNote, openTask, parseDate, TASK_STATUS_LABELS, taskLabel, usePlanner, type CalendarEvent } from "../../lib/planner";
import { closePanel, openPanel, stay } from "../nav";
import { InfoFacts, InfoHead, InfoList, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";

/* 모바일 일정. 왼쪽의 월 달력에서 날짜를 찾고, 가운데에서 한 주와 고른 날의 시간표를 보고, 오른쪽에서 일정 하나를 확인한다.
   만들고 고치는 창과 공휴일·날짜 계산은 데스크톱 캘린더와 같은 것이다(components/apps/calendar-event.tsx). */

const NAMES = ["일", "월", "화", "수", "목", "금", "토"];
const ORDER = [1, 2, 3, 4, 5, 6, 0];
/** 그 날이 든 주의 월요일. */
const mondayOf = (day: string) => addDays(day, -((weekdayOf(day) + 6) % 7));
const month = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long" });
const dayName = new Intl.DateTimeFormat("ko-KR", { day: "numeric", weekday: "long" });
const longDay = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long" });
const shortDay = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric" });
const rowDay = new Intl.DateTimeFormat("ko-KR", { day: "numeric", weekday: "short" });
const monthName = (key: string, today: string) => (key.slice(0, 4) === today.slice(0, 4) ? `${Number(key.slice(5, 7))}월` : month.format(parseDate(`${key}-01`)));

/** 시간표에 쓰는 시각. 자정을 넘거나 여러 날이면 끝나는 날짜도 쓴다. */
export function whenText(event: CalendarEvent, day: string) {
  const { first, last } = eventDays(event);
  if (first === last) return event.allDay ? "종일" : `${event.start.slice(11, 16)} – ${event.end.slice(11, 16)}`;
  if (event.allDay) return `종일 · ${shortDay.format(parseDate(first))} – ${shortDay.format(parseDate(last))}`;
  const start = first === day ? event.start.slice(11, 16) : `${shortDay.format(parseDate(first))} ${event.start.slice(11, 16)}`;
  return `${start} – ${last === day ? "" : `${shortDay.format(parseDate(last))} `}${event.end.slice(11, 16)}`;
}

/** 다른 앱에서 일정을 가리킬 때: 12월 9일 · 13:00 – 14:00. */
export function eventWhen(event: CalendarEvent) { const day = event.start.slice(0, 10); return `${shortDay.format(parseDate(day))} · ${whenText(event, day)}`; }

export function MobileCalendar() {
  const events = usePlanner((state) => state.events);
  const { selected, event: picked, go, pick } = useCalendarView();
  const today = useToday();
  const [draft, setDraft] = useState<Draft | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useEffect(freshenCalendar, []);

  const days = useMemo(() => { const monday = mondayOf(selected); return Array.from({ length: 7 }, (_, index) => addDays(monday, index)); }, [selected]);
  const sorted = useMemo(() => Object.values(events).sort(compareEvents), [events]);
  const on = (day: string) => sorted.filter((event) => { const span = eventDays(event); return span.first <= day && span.last >= day; });
  const agenda = on(selected);
  const { holidays, sources } = useHolidays(days[0]!, days[6]!);
  const off = holidays.get(selected) ?? [];
  const current = picked ? events[picked] : undefined;
  const add = () => setDraft(draftFor(selected, false));

  useEffect(() => { if (picked) requestAnimationFrame(() => list.current?.querySelector(`[data-id="${CSS.escape(picked)}"]`)?.scrollIntoView({ block: "nearest" })); }, [picked, selected]);

  // 주간 날짜는 옆으로 밀어 앞뒤 주로 넘긴다. 세로로 움직인 손가락은 화면을 굴리려는 것이다.
  const from = useRef<{ id: number; x: number; y: number } | null>(null);
  const swipe = {
    onPointerDown: (event: PointerEvent) => { from.current = { id: event.pointerId, x: event.clientX, y: event.clientY }; },
    onPointerUp: (event: PointerEvent) => {
      const start = from.current;
      from.current = null;
      if (!start || start.id !== event.pointerId) return;
      const x = event.clientX - start.x;
      if (Math.abs(x) > 44 && Math.abs(x) > Math.abs(event.clientY - start.y) * 1.5) { moved.current = performance.now(); go(addDays(selected, x < 0 ? 7 : -7)); }
    },
    onPointerCancel: () => { from.current = null; },
  };
  /** 막 밀었으면 손을 뗀 자리의 날짜를 누른 것으로 치지 않는다. */
  const moved = useRef(-1000);

  return <div className="m-doc">
    <Heading title="일정" subtitle={month.format(parseDate(`${selected.slice(0, 7)}-01`))} />
    <div className="m-page">
      <PlannerNotice />
      <header className="m-cal-head"><h2>{monthName(selected.slice(0, 7), today)}</h2>
        <div role="group" aria-label="주 이동">
          <button type="button" className="m-icon" aria-label="이전 주" onClick={() => go(addDays(selected, -7))}><ChevronLeft aria-hidden="true" /></button>
          <button type="button" className="m-pill" onClick={() => go(today)}>오늘</button>
          <button type="button" className="m-icon" aria-label="다음 주" onClick={() => go(addDays(selected, 7))}><ChevronRight aria-hidden="true" /></button>
        </div></header>
      <div className="m-week" role="group" aria-label="이번에 보는 주" {...swipe}>{days.map((day) => {
        const count = on(day).length, rest = holidays.get(day);
        return <button key={day} type="button" data-date={day} data-weekday={weekdayOf(day)} data-rest={rest ? "" : undefined} data-today={day === today ? "" : undefined} data-busy={count ? "" : undefined} aria-pressed={day === selected}
          aria-label={`${longDay.format(parseDate(day))}${day === today ? ", 오늘" : ""}${rest ? `, ${rest.map(holidayTitle).join(" · ")}` : ""}${count ? `, 일정 ${count}개` : ""}`}
          onClick={() => { if (performance.now() - moved.current > 300) go(day); }}><span>{NAMES[weekdayOf(day)]}</span><b>{Number(day.slice(8, 10))}</b></button>;
      })}</div>
      <section className="m-day" aria-label={longDay.format(parseDate(selected))}>
        <h3>{dayName.format(parseDate(selected))}{off.length > 0 && <small>{off.map(holidayTitle).join(" · ")}</small>}</h3>
        {agenda.length ? <ol ref={list} className="m-timeline m-agenda">{agenda.map((event) => <li key={event.id} data-id={event.id} data-color={event.color} aria-current={event.id === picked ? "true" : undefined}>
          <article className="m-card">
            <button type="button" onClick={() => { pick(event.id); openPanel("right"); }}><time>{whenText(event, selected)}</time><strong>{eventLabel(event)}</strong>{event.memo.trim() && <span>{event.memo.trim().split("\n")[0]}</span>}</button>
            {event.attachments.length > 0 && <div className="planner-attachments">{event.attachments.map((item) => <AttachmentChip key={`${item.kind}:${item.id}`} kind={item.kind} id={item.id} />)}</div>}
          </article></li>)}</ol>
          : <div className="m-blank" data-small=""><p>일정이 없습니다.</p><Button type="button" variant="outline" onClick={add}><CalendarPlus aria-hidden="true" />{shortDay.format(parseDate(selected))}에 일정 만들기</Button></div>}
      </section>
    </div>
    <button type="button" className="m-fab" aria-label="새 일정" onClick={add}><Plus aria-hidden="true" /></button>

    <PanelSlot side="left" title="일정"><MonthPanel events={sorted} today={today} /></PanelSlot>
    <PanelSlot side="right" title={current ? "일정 정보" : "날짜 정보"}>
      {current ? <EventInfo event={current} onEdit={() => setDraft(draftOf(current))} />
        : <><InfoHead icon={<CalendarDays />} title={longDay.format(parseDate(selected))}>{selected === today ? "오늘" : `일정 ${agenda.length}개`}</InfoHead>
          <InfoSection title="일정"><InfoList items={agenda} empty="이날의 일정이 없습니다." render={(event) => <InfoRow icon={CalendarDays} title={eventLabel(event)} note={whenText(event, selected)} onClick={() => pick(event.id)} />} />
            <ul className="m-rows"><li><InfoRow icon={CalendarPlus} title="이날에 새 일정" go={false} onClick={add} /></li></ul></InfoSection>
          {off.length > 0 && <InfoSection title="공휴일"><InfoFacts items={off.map((item) => [holidayTitle(item), "쉬는 날"] as [string, string])} /><p className="m-info-empty">{sourceText(sources.find((source) => source.year === Number(selected.slice(0, 4))))}</p></InfoSection>}</>}
      <p className="m-panel-status"><PlannerSync /></p>
    </PanelSlot>
    <EventDialog draft={draft} onClose={() => setDraft(null)} />
    <PlannerUndo kind="event" />
  </div>;
}

/** 왼쪽: 한 달 달력과 그 달의 일정. 달을 넘겨도 고른 날은 그대로이고, 날짜를 눌러야 본문이 바뀐다. */
function MonthPanel({ events, today }: { events: readonly CalendarEvent[]; today: string }) {
  const { selected, month: shown, event: picked, go, look, pick } = useCalendarView();
  const first = mondayOf(`${shown}-01`);
  const days = useMemo(() => Array.from({ length: 42 }, (_, index) => addDays(first, index)), [first]);
  const last = days[41]!;
  const { holidays } = useHolidays(first, last);
  const busy = useMemo(() => {
    const set = new Set<string>();
    for (const event of events) { const span = eventDays(event); for (let day = span.first < first ? first : span.first; day <= span.last && day <= last; day = addDays(day, 1)) set.add(day); }
    return set;
  }, [events, first, last]);
  const inMonth = useMemo(() => events.filter((event) => { const span = eventDays(event); return span.first.slice(0, 7) <= shown && span.last.slice(0, 7) >= shown; }), [events, shown]);
  const move = (delta: number) => { const date = parseDate(`${shown}-01`); date.setMonth(date.getMonth() + delta); look(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`); };
  const choose = (day: string) => { if (day === selected) closePanel(); else go(day); };
  // 마지막 줄이 통째로 다음 달이면 그리지 않는다.
  const weeks = days.slice(35).some((day) => day.slice(0, 7) === shown) ? 6 : 5;

  return <div className="m-list">
    <div className="m-list-scroll">
      <header className="m-month-head"><button type="button" className="m-icon" aria-label="이전 달" onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></button>
        <strong aria-live="polite">{month.format(parseDate(`${shown}-01`))}</strong>
        <button type="button" className="m-icon" aria-label="다음 달" onClick={() => move(1)}><ChevronRight aria-hidden="true" /></button></header>
      <div className="m-month" role="group" aria-label={`${month.format(parseDate(`${shown}-01`))} 달력`}>
        {ORDER.map((weekday) => <span key={weekday} data-weekday={weekday} aria-hidden="true">{NAMES[weekday]}</span>)}
        {days.slice(0, weeks * 7).map((day) => { const rest = holidays.get(day); return <button key={day} type="button" data-date={day} data-weekday={weekdayOf(day)} data-out={day.slice(0, 7) !== shown ? "" : undefined} data-rest={rest ? "" : undefined}
          data-today={day === today ? "" : undefined} data-busy={busy.has(day) ? "" : undefined} aria-pressed={day === selected}
          aria-label={`${longDay.format(parseDate(day))}${day === today ? ", 오늘" : ""}${rest ? `, ${rest.map(holidayTitle).join(" · ")}` : ""}${busy.has(day) ? ", 일정 있음" : ""}`} onClick={() => choose(day)}><b>{Number(day.slice(8, 10))}</b></button>; })}
      </div>
      {selected !== today && <button type="button" className="m-more" onClick={() => go(today)}>오늘로 가기</button>}
      <div className="m-info-label"><h3>{Number(shown.slice(5, 7))}월 일정</h3></div>
      <InfoList key={shown} items={inMonth} empty="이달의 일정이 없습니다." render={(event) => {
        const day = eventDays(event).first;
        return <button type="button" className="m-row" aria-current={event.id === picked ? "true" : undefined} onClick={() => { if (event.id === picked && day === selected) closePanel(); else { const same = day === selected; go(day); pick(event.id); if (same) closePanel(); } }}>
          <i className="m-event-dot" data-color={event.color} aria-hidden="true" /><span>{eventLabel(event)}<small>{rowDay.format(parseDate(day))} · {whenText(event, day)}</small></span></button>;
      }} />
    </div>
    <p className="m-panel-status"><span>{Number(shown.slice(5, 7))}월 일정 {inMonth.length}개</span><PlannerSync /></p>
  </div>;
}

/** 오른쪽: 일정 하나. 날짜를 바꾸면 길이를 지킨 채 옮겨진다(데스크톱에서 다른 날로 끌어 놓는 것과 같다). */
function EventInfo({ event, onEdit }: { event: CalendarEvent; onEdit(): void }) {
  const notes = useNotes((state) => state.items);
  const tasks = usePlanner((state) => state.tasks);
  const { first, last } = eventDays(event);
  const point = (value: string) => (event.allDay ? longDay.format(parseDate(value.slice(0, 10))) : `${shortDay.format(parseDate(value.slice(0, 10)))} ${value.slice(11, 16)}`);
  const moveTo = (day: string) => {
    const delta = daysBetween(first, day);
    if (!delta) return;
    usePlanner.getState().updateEvent(event.id, shifted(event, delta));
    // 본문은 옮긴 날을 따라가지만, 하던 일은 이 패널에서 이어 간다.
    stay(() => { useCalendarView.getState().go(day); useCalendarView.getState().pick(event.id); });
  };
  return <>
    <InfoHead icon={<CalendarDays />} title={eventLabel(event)}>{timeText(event, first)}{first !== last ? ` · ${daysBetween(first, last) + 1}일 동안` : ""}</InfoHead>
    <InfoSection title="첨부"><InfoList items={event.attachments} empty="첨부한 메모나 태스크가 없습니다." render={(item) => {
      if (item.kind === "note") { const note = notes[item.id]; return <InfoRow icon={FileText} title={note ? labelOf(note) : "찾을 수 없는 메모"} note="메모" disabled={!note} go={Boolean(note)} onClick={() => openNote(item.id)} />; }
      const task = tasks[item.id];
      return <InfoRow icon={ListTodo} title={task ? taskLabel(task) : "찾을 수 없는 태스크"} note={task ? `태스크 · ${TASK_STATUS_LABELS[task.status]}` : "태스크"} disabled={!task} go={Boolean(task)} onClick={() => openTask(item.id)} />;
    }} /></InfoSection>
    <AgendaField key={event.id} target={{ kind: "event", id: event.id, title: event.title.trim() }} frame={(field) => <InfoSection title="관련 주제">{field}</InfoSection>} />
    <InfoSection title="시간"><InfoFacts items={[["시작", point(event.start)], ["끝", point(event.end)], ["종일", event.allDay ? "예" : "아니요"], ["색", <><i className="m-event-dot" data-color={event.color} aria-hidden="true" />{COLOR_LABELS[event.color]}</>]]} />
      <label className="m-field-row"><span>날짜 옮기기</span><input type="date" value={first} required onChange={(change) => { if (change.target.value) moveTo(change.target.value); }} /></label></InfoSection>
    {event.memo.trim() && <InfoSection title="메모"><p className="m-prose">{event.memo.trim()}</p></InfoSection>}
    <InfoSection title="일정 관리"><ul className="m-rows">
      <li><InfoRow icon={PenLine} title="고치기" note="제목 · 시간 · 색 · 메모 · 첨부" go={false} onClick={onEdit} /></li>
      <li><InfoRow icon={Trash2} tone="danger" title="삭제" onClick={() => { usePlanner.getState().removeEvent(event.id); useCalendarView.getState().pick(null); closePanel(); }} /></li></ul></InfoSection>
  </>;
}
