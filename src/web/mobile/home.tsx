import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bell, CalendarDays, ChevronLeft, ChevronRight, Ellipsis, Flame, Image, Menu, MoonStar, Settings, Sun } from "lucide-react";
import { activityStreaks, addDays, weekdayOf, type ActivityResult } from "@relay/core";
import { APP_IDS, type AppId } from "../lib/app-config";
import { useBlueprints } from "../lib/blueprint";
import { openEvent, useCalendarView } from "../lib/calendar-view";
import { useChat } from "../lib/chat";
import { labelOf, openNote, pathOf, useNotes } from "../lib/notes";
import { useNoteGraph } from "../lib/note-graph-prefs";
import { dateKey, eventLabel, openTask, taskLabel, timeZone, usePlanner } from "../lib/planner";
import { showSettings } from "./screens/settings";
import { BrandHorizontal, BrandWordmark } from "./brand";
import { HomeIcon } from "./home-icon";
import { pickApp, showHome, useMobileNav } from "./nav";

const defaults: AppId[] = ["chat", "notes", "tasks", "blueprint", "calendar", "sessions", "files", "board", "office"];
const orderKey = "relay-mobile-favorites";
function loadApps(): AppId[] {
  try {
    const saved = JSON.parse(localStorage.getItem(orderKey) ?? "null");
    if (Array.isArray(saved) && saved.length === defaults.length && new Set(saved).size === saved.length && saved.every((id) => APP_IDS.includes(id))) return saved;
  } catch { /* 저장 공간을 쓸 수 없으면 기본 순서로 시작한다. */ }
  return defaults;
}
const weekday = new Intl.DateTimeFormat("ko-KR", { weekday: "long" });
const two = (value: number) => String(value).padStart(2, "0");

function Clock({ now }: { now: Date }) {
  const events = usePlanner((state) => state.events);
  const today = dateKey(now), hour = now.getHours(), minute = two(now.getMinutes());
  const stamp = today + "T" + two(hour) + ":" + minute;
  const next = useMemo(() => Object.values(events).filter((event) => event.allDay ? event.start.slice(0, 10) >= today : event.start >= stamp)
    .sort((a, b) => a.start.localeCompare(b.start))[0], [events, stamp, today]);
  const date = next?.start.slice(0, 10);
  const when = !date || date === today ? "" : date === addDays(today, 1) ? "내일 " : Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일 ";
  const Light = hour >= 6 && hour < 18 ? Sun : MoonStar;
  return <button type="button" className="mh-clock"
    onClick={() => { if (next) openEvent(next.id); else { useCalendarView.getState().go(today); pickApp("calendar"); } }}>
    <strong><Light aria-hidden="true" />{hour % 12 || 12}:{minute}<small>{hour < 12 ? "오전" : "오후"}</small></strong>
    <span className="mh-date">{weekday.format(now)}<b>{now.getDate()}</b>{now.getMonth() + 1}월</span>
    <span className="mh-next"><CalendarDays aria-hidden="true" /><span>{next ? when + (next.allDay ? "종일" : next.start.slice(11, 16)) + "　" + eventLabel(next) : "오늘 일정 보기"}</span></span>
  </button>;
}

function TaskOverview() {
  const tasks = usePlanner((state) => state.tasks);
  const all = Object.values(tasks);
  const active = all.filter((task) => task.status !== "done").sort((a, b) => b.updatedAt - a.updatedAt);
  const done = all.length - active.length;
  const percent = all.length ? Math.round(100 * done / all.length) : 0;
  return <div className="mh-overview">
    <section className="mh-tasks">
      <button type="button" onClick={() => pickApp("tasks")}>할 일<ChevronRight aria-hidden="true" /></button>
      {active.length ? active.slice(0, 3).map((task) => <button type="button" key={task.id} onClick={() => openTask(task.id)}>{taskLabel(task)}</button>)
        : <button type="button" onClick={() => pickApp("tasks")}>{all.length ? "모두 완료했습니다" : "태스크 추가하기"}</button>}
    </section>
    <button type="button" className="mh-progress" onClick={() => pickApp("tasks")} aria-label={`태스크 완료율 ${percent}%, 전체 ${all.length}개 중 ${done}개 완료`}>
      <span><svg viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="36" />
        {percent > 0 && <circle cx="40" cy="40" r="36" pathLength="100" strokeDasharray={`${percent} 100`} />}
      </svg>{all.length ? percent + "%" : "—"}</span>
      완료율
    </button>
  </div>;
}

function Grass({ today }: { today: string }) {
  const tz = timeZone(), sunday = addDays(today, -weekdayOf(today)), start = addDays(sunday, -52 * 7);
  const activity = useQuery({ queryKey: ["relay", "activity", start, today, tz, ""], refetchInterval: 30_000, retry: false,
    queryFn: async () => {
      const response = await fetch("/api/v1/activity?from=" + start + "&to=" + today + "&tz=" + encodeURIComponent(tz), { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      return await response.json() as ActivityResult;
    } });
  const days = activity.data?.days ?? [];
  const counts = new Map(days.map((day) => [day.date, day.count]));
  const max = Math.max(1, ...counts.values());
  const first = addDays(sunday, -21 * 7);
  return <button type="button" className="mh-grass" onClick={() => pickApp("activity")}>
    <span className="mh-row"><strong>세션 잔디</strong>{activity.data && <span><Flame aria-hidden="true" />{activityStreaks(days, today).current}일 연속</span>}<ChevronRight aria-hidden="true" /></span>
    {activity.data ? <span className="mh-weeks" aria-hidden="true">{Array.from({ length: 22 }, (_, i) => {
      const date = addDays(first, i * 7);
      const mark = !i || (i > 1 && i < 20 && Number(date.slice(8)) <= 7);
      return <span key={date}><small>{mark ? Number(date.slice(5, 7)) + "월" : ""}</small>
        {Array.from({ length: 7 }, (_, j) => {
          const key = addDays(date, j);
          return key > today ? null : <i key={key} data-today={key === today ? "" : undefined} data-level={Math.ceil((counts.get(key) ?? 0) * 4 / max)} />;
        })}</span>;
    })}</span> : <small>{activity.isError ? "기록을 불러오지 못했습니다. 잔디 열기" : "기록을 불러오는 중…"}</small>}
  </button>;
}

function Recent({ now }: { now: Date }) {
  const [more, setMore] = useState(false);
  const visits = useMobileNav((state) => state.visits);
  const items = useNotes((state) => state.items);
  const threads = useChat((state) => state.threads);
  const tasks = usePlanner((state) => state.tasks);
  const rows = visits.map(({ app, id, at }) => {
    const item = items[id], task = tasks[id], thread = threads.find((t) => t.id === id);
    const row = app === "notes" && item?.kind === "note" ? { title: labelOf(item), context: "메모 · " + (pathOf(items, item.parentId).map((folder) => folder.name).join(" / ") || "메모 홈"), open: () => { useNoteGraph.getState().setOpen(false); openNote(id); } }
      : app === "tasks" && task ? { title: taskLabel(task), context: ["태스크", task.project].filter(Boolean).join(" · "), open: () => openTask(id) }
      : app === "chat" && thread ? { title: thread.title, context: "채팅 · " + thread.targetName, open: () => { void useChat.getState().select(id); pickApp("chat"); } } : null;
    if (!row) return null;
    const minutes = Math.floor((now.getTime() - at) / 60000);
    return <button key={app + id} type="button" onClick={row.open} className="mh-recent-row"><HomeIcon id={app} />
      <span>{row.title}<small>{row.context}</small></span>
      <small>{minutes < 1 ? "방금" : minutes < 60 ? minutes + "분 전" : minutes < 1440 ? Math.floor(minutes / 60) + "시간 전" : Math.floor(minutes / 1440) + "일 전"}</small></button>;
  }).filter(Boolean);
  return <section className="mh-recent"><div className="mh-row"><h2>이어서 보기</h2>{rows.length > 2 && <button type="button" onClick={() => setMore(!more)} aria-expanded={more}>{more ? "접기" : "더 보기"}</button>}</div>
    {rows.length ? rows.slice(0, more ? rows.length : 2) : <p>열어 본 메모, 채팅, 태스크가 여기에 표시됩니다.</p>}</section>;
}

export function MobileHome({ names }: { names: Record<AppId, string> }) {
  const [now, setNow] = useState(() => new Date());
  const [apps, setApps] = useState(loadApps);
  const page = useMobileNav((state) => state.page);
  const unread = useBlueprints((state) => state.inboxUnread);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      setNow(new Date());
      timer = setTimeout(tick, 60_000 - Date.now() % 60_000);
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  function replace(index: number, id: AppId) {
    const next = [...apps], old = next.indexOf(id);
    if (old >= 0) next[old] = apps[index]!;
    next[index] = id;
    setApps(next);
    try { localStorage.setItem(orderKey, JSON.stringify(next)); } catch { /* 이번 화면에서만 적용한다. */ }
  }
  const tile = (id: AppId | "all-apps") => <button type="button" key={id} onClick={() => id === "all-apps" ? showHome("apps") : pickApp(id)}>
    <HomeIcon id={id} /><span>{id === "all-apps" ? "전체 앱" : names[id]}</span>
    {id === "blueprint" && unread > 0 && <span className="m-count">{unread}</span>}</button>;
  return <div className="mh" key={page}>
    {page === "home" ? <>
      <header className="mh-head">
        <button type="button" aria-label="앱 메뉴" onClick={() => showHome("apps")}><Menu /></button>
        <h1><span className="sr-only">Relay</span><BrandHorizontal /><BrandWordmark /></h1>
        <button type="button" aria-label="홈 옵션" popoverTarget="mh-options"><Ellipsis />{unread > 0 && <span className="m-dot" />}</button>
        <div id="mh-options" popover="auto">
          <button type="button" aria-label={"블루프린트 수신함, 새 회신 " + unread + "건"} onClick={() => { useBlueprints.getState().setView("inbox"); pickApp("blueprint"); }}><Bell />수신함 {unread || ""}</button>
          <button type="button" onClick={() => { showSettings("wallpaper-settings"); pickApp("settings"); }}><Image />배경화면 변경</button>
          <button type="button" aria-label="설정" onClick={() => pickApp("settings")}><Settings />설정</button>
        </div>
      </header>
      <Clock now={now} />
      <TaskOverview />
      <nav aria-label="홈 바로가기" className="mh-grid">{apps.map(tile)}{tile("all-apps")}</nav>
      <Grass today={dateKey(now)} />
      <Recent now={now} />
    </> : <>
      <header><button type="button" aria-label="뒤로" onClick={() => history.back()}><ChevronLeft /></button><h1>{page === "apps" ? "전체 앱" : "바로가기 편집"}</h1>
        <button type="button" className="m-text" onClick={() => page === "apps" ? showHome("edit") : history.back()}>{page === "apps" ? "바로가기 편집" : "완료"}</button></header>
      {page === "apps" ? <nav className="mh-grid">{APP_IDS.map(tile)}</nav> : <>
        <p>이미 배치한 앱을 고르면 두 앱의 자리가 바뀝니다.</p>
        {apps.map((id, i) => <label className="mh-edit" key={i}>{i + 1}<HomeIcon id={id} />
          <select aria-label={String(i + 1) + "번 바로가기"} value={id} onChange={(event) => replace(i, event.target.value as AppId)}>
            {APP_IDS.map((app) => <option key={app} value={app}>{names[app]}</option>)}</select></label>)}
      </>}
    </>}
  </div>;
}
