import { useMemo, useState } from "react";
import { CalendarDays, Check, ChevronRight, Plus } from "lucide-react";
import { addDays } from "@relay/core";
import { openEvent, useCalendarView } from "../lib/calendar-view";
import { dateKey, eventLabel, flush, openTask, taskLabel, usePlanner, type TaskStatus } from "../lib/planner";
import { openPanel, pickApp } from "./nav";

const dateFormat = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long" });

export function showTask(id: string) {
  void openTask(id);
  openPanel("right");
}

export function Today({ now, add }: { now: Date; add(): void }) {
  const { events, tasks, status, sync, setTaskStatus } = usePlanner();
  const today = dateKey(now);
  const stamp = today + "T" + String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  const next = useMemo(() => Object.values(events).filter((event) => event.allDay ? event.end >= today : event.start >= stamp)
    .sort((a, b) => a.start.localeCompare(b.start))[0], [events, stamp, today]);
  const date = next?.start.slice(0, 10);
  const when = !date || date <= today ? "" : date === addDays(today, 1) ? "내일 " : Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일 ";
  // 이 화면에서 체크한 줄만 위치를 고정한다. 상태 자체는 플래너에서 읽는다.
  const [held, setHeld] = useState<{ ids: string[]; previous: Record<string, TaskStatus> }>({ ids: [], previous: {} });
  const active = Object.values(tasks).filter((task) => task.status !== "done").sort((a, b) => b.updatedAt - a.updatedAt);
  const ids = [...new Set([...held.ids.filter((id) => tasks[id]), ...active.map((task) => task.id)])].slice(0, 2);
  return <section className="mh-tasks">
    <div className="mh-heading"><h2>오늘</h2><small>{dateFormat.format(now)}</small></div>
    <div className="mh-box">
      <button className="mh-line" onClick={() => { if (next) openEvent(next.id); else { useCalendarView.getState().go(today); pickApp("calendar"); } }}>
        <CalendarDays />{next && <strong>{when}{next.allDay ? "종일" : next.start.slice(11, 16)}</strong>}
        <span>{next ? eventLabel(next) : status === "loading" ? "일정을 불러오는 중…" : "캘린더 열기"}</span><ChevronRight />
      </button>
      {ids.map((id) => {
        const task = tasks[id]!, done = task.status === "done";
        return <div key={id} className="mh-line" data-done={done || undefined}>
          <button className="mh-check" role="checkbox" aria-checked={done} aria-label={taskLabel(task) + (done ? " 완료 취소" : " 완료로 표시")} data-tooltip={done ? "완료 취소" : "완료로 표시"} onClick={() => {
            if (!done) setHeld({ ids, previous: { ...held.previous, [id]: task.status } });
            setTaskStatus(id, done ? held.previous[id] ?? "todo" : "done");
          }}><i>{done && <Check />}</i></button>
          <button className="mh-task" onClick={() => showTask(id)}>{taskLabel(task)}</button>
        </div>;
      })}
      {!ids.length && status === "ready" && <button className="mh-line" onClick={add}><Plus /><span>{Object.keys(tasks).length ? "모두 완료했어요 · 태스크 추가" : "태스크 추가"}</span></button>}
    </div>
    {sync === "rejected" && <p role="alert">저장하지 못했어요. 상태를 확인하고 다시 선택해 주세요.</p>}
    {sync === "offline" && <button className="mh-link" onClick={() => void flush()}>연결 대기 중 · 저장 다시 시도</button>}
  </section>;
}
