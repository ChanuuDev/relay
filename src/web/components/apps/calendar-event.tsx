import { useEffect, useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import { useQuery } from "@tanstack/react-query";
import { FileText, ListTodo, Trash2, X } from "lucide-react";
import { addDays, EVENT_COLORS, eventDays, holidaysBetween, type EventAttachment, type EventColor, type Holiday, type HolidaySource } from "@relay/core";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { todayKey, usePlanner, type CalendarEvent } from "../../lib/planner";
import { useMobileApp } from "../../mobile/slots";
import { AgendaField } from "./agenda-links";
import { AttachmentChip, NotePicker, TaskPicker } from "./planner-common";
import { sizable } from "../desktop/panel-size";

/* 일정 하나를 만들고 고치는 창과, 달력이 함께 쓰는 계산. 데스크톱 캘린더(calendar-window.tsx)와 모바일 일정(mobile/screens/calendar.tsx)이 같은 것을 쓴다. */

export const COLOR_LABELS: Record<EventColor, string> = { blue: "파랑", green: "초록", orange: "주황", red: "빨강", purple: "보라", gray: "회색" };
const syncTime = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
/** 그해 공휴일을 어디서 가져왔는지 */
export const sourceText = (source: HolidaySource | undefined) => (source?.source === "kasi"
  ? `출처: 한국천문연구원 특일 정보${source.syncedAt ? ` · ${syncTime.format(new Date(source.syncedAt))} 받음` : ""}`
  : "출처: 「관공서의 공휴일에 관한 규정」에 따른 계산");
type HolidayResponse = { items: Holiday[]; sources: HolidaySource[] };
/** 고른 날 목록에 쓰는 이름: 대체공휴일은 무엇을 대신하는지, 선거일·임시공휴일은 그 이름을 쓴다. */
export const holidayTitle = (item: Holiday) => (item.kind === "substitute" ? `대체공휴일 (${item.of})` : item.name);

/** 일정 편집 창에서 다루는 값. 날짜와 시각을 따로 둔다. */
export type Draft = { id: string | null; title: string; allDay: boolean; startDate: string; startTime: string; endDate: string; endTime: string;
  color: EventColor; memo: string; attachments: EventAttachment[] };

const nextHour = () => {
  const hour = Math.min(22, new Date().getHours() + 1);
  return { start: `${String(hour).padStart(2, "0")}:00`, end: `${String(hour + 1).padStart(2, "0")}:00` };
};
export const draftFor = (date: string, allDay: boolean): Draft => {
  const hours = nextHour();
  return { id: null, title: "", allDay, startDate: date, startTime: hours.start, endDate: date, endTime: hours.end, color: "blue", memo: "", attachments: [] };
};
export const draftOf = (event: CalendarEvent): Draft => ({ id: event.id, title: event.title, allDay: event.allDay, startDate: event.start.slice(0, 10),
  startTime: event.allDay ? "09:00" : event.start.slice(11, 16), endDate: event.end.slice(0, 10), endTime: event.allDay ? "10:00" : event.end.slice(11, 16),
  color: event.color, memo: event.memo, attachments: event.attachments });
const rangeOf = (draft: Draft) => (draft.allDay ? { start: draft.startDate, end: draft.endDate }
  : { start: `${draft.startDate}T${draft.startTime}`, end: `${draft.endDate}T${draft.endTime}` });
/** 같은 길이를 지키며 days일 옮긴다. */
export const shifted = (event: CalendarEvent, days: number) => ({
  start: `${addDays(event.start.slice(0, 10), days)}${event.start.slice(10)}`,
  end: `${addDays(event.end.slice(0, 10), days)}${event.end.slice(10)}`,
});
export const timeText = (event: CalendarEvent, day: string) => {
  if (event.allDay) return "종일";
  const { first, last } = eventDays(event);
  const start = first === day ? event.start.slice(11, 16) : "00:00";
  const end = last === day ? event.end.slice(11, 16) : "24:00";
  return `${start}–${end}`;
};

/** 일정 만들기·고치기 창 */
export function EventDialog({ draft, onClose }: { draft: Draft | null; onClose: () => void }) {
  // 손으로 쓰는 화면에서 있는 일정을 열 때는 화면 키보드가 저절로 뜨지 않는다.
  const quiet = useMobileApp() !== null && Boolean(draft?.id);
  const [value, setValue] = useState<Draft | null>(draft);
  const [picking, setPicking] = useState<"note" | "task" | null>(null);
  useEffect(() => setValue(draft), [draft]);
  const range = value ? rangeOf(value) : null;
  const invalid = Boolean(range && range.end < range.start);
  const set = (patch: Partial<Draft>) => setValue((current) => {
    if (!current) return current;
    const next = { ...current, ...patch };
    // 시작을 끝보다 뒤로 옮기면 끝도 같이 민다(시간 일정은 한 시간 뒤).
    if ((patch.startDate || patch.startTime) && rangeOf(next).end < rangeOf(next).start) {
      next.endDate = next.startDate;
      if (!next.allDay) { const hour = Math.min(23, Number(next.startTime.slice(0, 2)) + 1); next.endTime = `${String(hour).padStart(2, "0")}:${next.startTime.slice(3, 5)}`; }
    }
    return next;
  });
  function save() {
    if (!value || invalid) return;
    const { start, end } = rangeOf(value);
    const fields = { title: value.title.trim(), allDay: value.allDay, start, end, memo: value.memo, color: value.color, attachments: value.attachments };
    if (value.id) usePlanner.getState().updateEvent(value.id, fields);
    else usePlanner.getState().createEvent(fields);
    onClose();
  }
  const attach = (kind: "note" | "task", id: string) => set({ attachments: value!.attachments.some((item) => item.kind === kind && item.id === id) ? value!.attachments : [...value!.attachments, { kind, id }] });
  return <Dialog.Root open={Boolean(draft)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("calendar-event")} className="planner-dialog cal-dialog material-menu" aria-describedby={undefined} onOpenAutoFocus={quiet ? (event) => event.preventDefault() : undefined}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); save(); } }}>
        {value && <form onSubmit={(event) => { event.preventDefault(); save(); }}>
          <div className="planner-dialog-head">
            <span className="cal-dialog-swatch" data-color={value.color} aria-hidden="true" />
            <Dialog.Title className="properties-title">{value.id ? "일정 고치기" : "새 일정"}</Dialog.Title>
            <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
          </div>
          <input className="planner-title-input cal-title-input" autoFocus={!quiet} value={value.title} onChange={(event) => set({ title: event.target.value })}
            placeholder="새 일정" aria-label="일정 제목" maxLength={200} />
          <div className="cal-form planner-prop-card">
            <span className="cal-form-label">종일</span>
            <label className="planner-switch"><input type="checkbox" role="switch" checked={value.allDay} aria-label="종일" onChange={(event) => set({ allDay: event.target.checked })} /><span aria-hidden="true" /></label>
            <label className="cal-form-label" htmlFor="cal-start-date">시작</label>
            <div className="cal-when">
              <Input id="cal-start-date" type="date" value={value.startDate} required onChange={(event) => event.target.value && set({ startDate: event.target.value })} />
              {!value.allDay && <Input type="time" aria-label="시작 시각" value={value.startTime} required onChange={(event) => event.target.value && set({ startTime: event.target.value })} />}
            </div>
            <label className="cal-form-label" htmlFor="cal-end-date">끝</label>
            <div className="cal-when">
              <Input id="cal-end-date" type="date" value={value.endDate} required aria-invalid={invalid || undefined} onChange={(event) => event.target.value && set({ endDate: event.target.value })} />
              {!value.allDay && <Input type="time" aria-label="끝 시각" value={value.endTime} required aria-invalid={invalid || undefined} onChange={(event) => event.target.value && set({ endTime: event.target.value })} />}
            </div>
            {invalid && <p className="cal-error" role="alert">끝이 시작보다 앞입니다.</p>}
            <span className="cal-form-label">색</span>
            <div className="cal-colors" role="radiogroup" aria-label="색">
              {EVENT_COLORS.map((color) => <button key={color} type="button" role="radio" aria-checked={value.color === color} aria-label={COLOR_LABELS[color]}
                data-tooltip={COLOR_LABELS[color]} data-color={color} onClick={() => set({ color })} />)}
            </div>
            <label className="cal-form-label" htmlFor="cal-memo">메모</label>
            <Textarea id="cal-memo" className="planner-memo" value={value.memo} onChange={(event) => set({ memo: event.target.value })} placeholder="장소, 준비물, 참고 사항" maxLength={20000} />
            <span className="cal-form-label">첨부</span>
            <div className="planner-attachments">
              {value.attachments.map((item) => <AttachmentChip key={`${item.kind}:${item.id}`} kind={item.kind} id={item.id}
                onRemove={() => set({ attachments: value.attachments.filter((other) => other !== item) })} />)}
              <Button type="button" size="xs" variant="outline" className="planner-attach" onClick={() => setPicking("note")}><FileText aria-hidden="true" />메모 첨부</Button>
              <Button type="button" size="xs" variant="outline" className="planner-attach" onClick={() => setPicking("task")}><ListTodo aria-hidden="true" />Task 첨부</Button>
            </div>
            {value.id && <AgendaField key={value.id} target={{ kind: "event", id: value.id, title: value.title.trim() }} frame={(field) => <><span className="cal-form-label">관련 주제</span>{field}</>} />}
          </div>
          <div className="planner-dialog-foot">
            {value.id && <Button type="button" size="sm" variant="ghost" className="planner-danger" onClick={() => { usePlanner.getState().removeEvent(value.id!); onClose(); }}>
              <Trash2 aria-hidden="true" />삭제</Button>}
            <span className="planner-dialog-spacer" />
            <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
            <Button type="submit" size="sm" disabled={invalid}>저장</Button>
          </div>
          <NotePicker open={picking === "note"} attached={value.attachments.filter((item) => item.kind === "note").map((item) => item.id)} onClose={() => setPicking(null)} onPick={(id) => attach("note", id)} />
          <TaskPicker open={picking === "task"} attached={value.attachments.filter((item) => item.kind === "task").map((item) => item.id)} onClose={() => setPicking(null)} onPick={(id) => attach("task", id)} />
        </form>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 오늘. 자정이 지나면 바뀐다. */
export function useToday() {
  const [today, setToday] = useState(todayKey);
  useEffect(() => { const timer = setInterval(() => setToday(todayKey()), 60_000); return () => clearInterval(timer); }, []);
  return today;
}

/** 법정 공휴일·대체공휴일·선거일·임시공휴일. 서버가 공공 API(한국천문연구원)로 매일 00시에 받아 둔 자료를 쓰고,
 *  서버에 닿지 않거나 받기 전에는 같은 규정으로 계산한 공휴일을 보인다. */
export function useHolidays(from: string, to: string) {
  const remote = useQuery({ queryKey: ["relay", "holidays", from, to], staleTime: 30 * 60_000, retry: 1,
    queryFn: async ({ signal }): Promise<HolidayResponse> => {
      const response = await fetch(`/api/v1/holidays?from=${from}&to=${to}`, { cache: "no-store", signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // 서버가 화면보다 옛 판이면 sources가 없을 수 있다. 모양이 다르면 받은 것만 쓰고 나머지는 비운다(화면 전체가 멈추지 않게).
      const data = await response.json() as Partial<HolidayResponse> | null;
      if (!data || !Array.isArray(data.items)) throw new Error("공휴일 응답 형식이 다릅니다.");
      return { items: data.items, sources: Array.isArray(data.sources) ? data.sources : [] };
    } });
  const items = useMemo(() => remote.data?.items ?? holidaysBetween(from, to), [remote.data, from, to]);
  const holidays = useMemo(() => {
    const map = new Map<string, Holiday[]>();
    for (const item of items) map.set(item.date, [...(map.get(item.date) ?? []), item]);
    return map;
  }, [items]);
  return { holidays, sources: remote.data?.sources ?? [] };
}
