import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, ChevronRight, Image, Plus, Search, X } from "lucide-react";
import { APP_IDS, type AppId } from "../lib/app-config";
import { useBlueprints } from "../lib/blueprint";
import { openEvent } from "../lib/calendar-view";
import { useBotsApp } from "../lib/bots-app";
import { useChat } from "../lib/chat";
import { say } from "../lib/feedback";
import { openNote, refreshNotes, useNotes } from "../lib/notes";
import { useNoteGraph } from "../lib/note-graph-prefs";
import { refreshPlanner, usePlanner } from "../lib/planner";
import { showSettings } from "./screens/settings";
import { BrandHorizontal, BrandWordmark } from "./brand";
import { HomeIcon } from "./home-icon";
import { ago, useRecent, type Target } from "./home-data";
import { Carousel } from "./home-carousel";
import { showTask, Today } from "./home-today";
import { closePanel, openPanel, pickApp, showHome, useMobileNav } from "./nav";

type Shortcut = AppId | "inventory";
const shortcuts: Shortcut[] = [...APP_IDS];
shortcuts.splice(shortcuts.indexOf("bots") + 1, 0, "inventory");
const defaults: Shortcut[] = ["chat", "notes", "tasks", "sessions", "calendar", "blueprint", "files", "board", "office"];
const orderKey = "relay-mobile-favorites";
function loadApps(): Shortcut[] {
  try {
    const saved = JSON.parse(localStorage.getItem(orderKey) ?? "null");
    if (Array.isArray(saved) && saved.length === defaults.length && new Set(saved).size === saved.length && saved.every((id) => shortcuts.includes(id))) return saved;
  } catch { /* 이번 화면에서만 적용한다. */ }
  return defaults;
}

function open({ app, id }: Pick<Target, "app" | "id">) {
  if (app === "notes" && useNotes.getState().items[id]?.kind === "note") { useNoteGraph.getState().setOpen(false); openNote(id); }
  else if (app === "tasks" && usePlanner.getState().tasks[id]) showTask(id);
  else if (app === "calendar" && usePlanner.getState().events[id]) openEvent(id);
  else if (app === "chat" && useChat.getState().threads.some((t) => t.id === id)) { useChat.getState().select(id); pickApp("chat"); }
  else say("이 항목을 열 수 없어요.");
}
const addNote = () => open({ app: "notes", id: useNotes.getState().createNote(null) });
const addTask = () => showTask(usePlanner.getState().createTask());
const titles = { search: "검색", recent: "최근 항목", links: "연결 자료", apps: "전체 앱", edit: "바로가기 편집", create: "새로 만들기" };
type Mode = keyof typeof titles;

export function MobileHome({ names, portal }: { names: Record<AppId, string>; portal: HTMLElement | null }) {
  const [now, setNow] = useState(() => new Date());
  const [apps, setApps] = useState(loadApps);
  const panel = useMobileNav((s) => s.panel);
  const unread = useBlueprints((s) => s.inboxUnread);
  const { rows, loading, failed } = useRecent();
  const [selection, setSelection] = useState({ key: "", index: 0 });
  const found = rows.findIndex((row) => row.key === selection.key);
  const index = found >= 0 ? found : Math.max(0, Math.min(rows.length - 1, selection.index));
  const active = rows[index];
  const [mode, setMode] = useState<Mode>("apps");
  const [mounted, setMounted] = useState(false);
  const [query, setQuery] = useState("");
  const content = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const dialog = useRef<HTMLElement>(null);
  const noteReady = useNotes((s) => s.status === "ready");
  const taskReady = usePlanner((s) => s.status === "ready");
  const pc = useChat((s) => s.pc?.id);
  const previousPc = useRef(pc);
  useLayoutEffect(() => {
    // 처음 도착한 PC 목록은 이미 고른 메모나 태스크를 밀어내지 않는다.
    if (previousPc.current !== undefined && previousPc.current !== pc) {
      setSelection({ key: "", index: 0 });
      setQuery("");
    } else if (active && (selection.key !== active.key || selection.index !== index)) {
      setSelection({ key: active.key, index });
    }
    previousPc.current = pc;
  }, [pc, active, index, selection]);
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
  function home() {
    showHome();
    setSelection({ key: "", index: 0 });
    content.current?.scrollTo({ top: 0 });
  }
  function show(next: Mode) {
    if (!panel) trigger.current = document.activeElement as HTMLElement | null;
    setMode(next);
    setQuery("");
    openPanel(next === "links" ? "right" : "left");
  }
  useLayoutEffect(() => {
    if (panel) setMounted(true);
    if (panel) dialog.current?.querySelector<HTMLElement>(mode === "search" ? "input" : ".m-close")?.focus({ preventScroll: true });
    else trigger.current?.focus({ preventScroll: true });
  }, [panel, mode, portal]);

  function replace(index: number, id: Shortcut) {
    const next = [...apps], old = next.indexOf(id);
    if (old >= 0) next[old] = apps[index]!;
    next[index] = id;
    setApps(next);
    try { localStorage.setItem(orderKey, JSON.stringify(next)); } catch { say("바로가기는 이번 화면에만 적용됩니다."); }
  }
  const openInventory = () => { useBotsApp.getState().show({ kind: "skills" }); pickApp("bots"); };
  const label = (id: Shortcut) => id === "inventory" ? "Inventory" : names[id];
  const tile = (id: Shortcut | "all-apps") => {
    const badge = unread > 0 && (id === "blueprint" || (id === "all-apps" && !apps.slice(0, 4).includes("blueprint")));
    return <button type="button" key={id} onClick={() => id === "all-apps" ? show("apps") : id === "inventory" ? openInventory() : pickApp(id)}
      aria-description={badge ? `블루프린트 읽지 않은 알림 ${unread}개` : undefined}>
      <HomeIcon id={id} /><span>{id === "all-apps" ? "전체 앱" : label(id)}</span>
      {badge && <span className="m-count" aria-hidden="true">{unread}</span>}
    </button>;
  };
  const line = (row: Target, at?: number) => <button key={row.app + ":" + row.id} onClick={() => open(row)} className="mh-recent-row">
    <HomeIcon id={row.app} /><span>{row.title}<small>{row.source}</small></span>
    {at ? <small>{ago(now, at)}</small> : <ChevronRight />}</button>;
  const search = new Map<string, Target>();
  if ((panel || mounted) && mode === "search") for (const row of rows) for (const item of [row, ...row.links]) {
    if ((item.title + " " + item.source).toLowerCase().includes(query.trim().toLowerCase())) search.set(item.app + ":" + item.id, item);
  }
  const retry = <button className="mh-link" onClick={() => { void refreshNotes(); void refreshPlanner(); void useChat.getState().refresh(); }}>불러오지 못한 자료 다시 시도</button>;
  return <div className="mh">
    <div className="mh-content" ref={content}>
      <header className="mh-head">
        <h1 aria-label="Relay"><button type="button" aria-label="Relay 홈" onClick={home}><BrandHorizontal /><BrandWordmark /></button></h1>
        <button aria-label="검색" onClick={() => show("search")}><Search /></button>
        <button className="mh-primary" aria-label="새로 만들기" onClick={() => show("create")}><Plus /></button>
      </header>
      <Carousel rows={rows} index={index} choose={(i) => setSelection({ key: rows[i]!.key, index: i })} showLinks={() => show("links")} open={open} now={now}>
        {loading || failed ? <h3 role="status">{loading ? "최근 작업을 불러오는 중…" : "최근 작업을 불러오지 못했어요."}</h3> : <>
          <h3>첫 메모를 남겨 보세요</h3><p>열어 본 메모와 채팅, 태스크를 여기에서 이어갈 수 있어요.</p>
          <div className="mh-actions"><button onClick={addTask}><span>태스크 추가</span></button><button className="mh-primary" onClick={addNote}><span>메모 쓰기</span><Plus /></button></div>
        </>}
      </Carousel>
      {failed && retry}
      <Today now={now} add={addTask} />
      <section className="mh-recent">
        <div className="mh-heading"><h2>최근 항목</h2><button className="mh-link" onClick={() => show("recent")}><span>모두 보기</span><ChevronRight /></button></div>
        {rows.slice(1, 3).map((row) => line(row, row.at))}
        {rows.length < 2 && <small>{loading ? "불러오는 중…" : "다른 작업을 열면 여기에 표시됩니다."}</small>}
      </section>
    </div>
    <nav aria-label="홈 바로가기" className="mh-grid mh-dock">{apps.slice(0, 4).map(tile)}{tile("all-apps")}</nav>
    {(panel || mounted) && portal && createPortal(<aside ref={dialog} className="m-panel mh-panel" role="dialog" aria-modal="true" aria-label={titles[mode]}
      data-side={mode === "links" ? "right" : "left"} data-open={panel ? "" : undefined} data-mode={mode}
      aria-hidden={!panel} inert={!panel}
      onAnimationEnd={(event) => { if (!panel && event.target === event.currentTarget) setMounted(false); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, input:enabled, select:enabled"));
        const end = event.shiftKey ? targets[0] : targets.at(-1);
        if (document.activeElement === end) { event.preventDefault(); (event.shiftKey ? targets.at(-1) : targets[0])?.focus(); }
      }}>
      <div className="m-panel-head"><h2>{titles[mode]}</h2>
        {mode === "apps" && <button className="mh-link" onClick={() => show("edit")}>바로가기 편집</button>}
        {mode === "edit" && <button className="mh-link" onClick={() => show("apps")}>완료</button>}
        <button className="m-close" aria-label="패널 닫기" onClick={closePanel}><X /></button>
      </div>
      <div key={mode} className="m-panel-scroll">
        {mode === "apps" && <>
          <nav className="mh-grid">{shortcuts.map(tile)}</nav>
          <button className="mh-line" onClick={() => { useBlueprints.getState().setView("inbox"); pickApp("blueprint"); }}><Bell />블루프린트 수신함 {unread || ""}</button>
          <button className="mh-line" onClick={() => { showSettings("wallpaper-settings"); pickApp("settings"); }}><Image />배경화면 변경</button>
        </>}
        {mode === "edit" && <>
          <p>앞의 네 개가 홈에 표시됩니다. 이미 배치한 앱을 고르면 두 앱의 자리가 바뀝니다.</p>
          {apps.map((id, i) => <label className="mh-edit" key={i}>{i + 1}<HomeIcon id={id} />
            <select aria-label={String(i + 1) + "번 바로가기"} value={id} onChange={(event) => replace(i, event.target.value as Shortcut)}>
              {shortcuts.map((app) => <option key={app} value={app}>{label(app)}</option>)}</select></label>)}
        </>}
        {mode === "search" && <>
          <label className="mh-search"><Search /><input type="search" aria-label="최근 항목과 연결 자료 검색" placeholder="최근 항목과 연결 자료" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          {query.trim() && "inventory 인벤토리".includes(query.trim().toLowerCase()) && <button className="mh-recent-row" onClick={openInventory}><HomeIcon id="inventory"/>Inventory<ChevronRight/></button>}
          {[...search.values()].map((item) => line(item))}
          {!search.size && !(query.trim() && "inventory 인벤토리".includes(query.trim().toLowerCase())) && !failed && <p role="status">{loading ? "불러오는 중…" : "검색 결과가 없어요."}</p>}
          {failed && retry}
        </>}
        {mode === "recent" && <>{rows.map((row) => line(row, row.at))}{!rows.length && !failed && <p>{loading ? "불러오는 중…" : "최근 항목이 없어요."}</p>}{failed && retry}</>}
        {mode === "links" && <><h3>{active?.title}</h3>{active?.links.map((item) => line(item))}{!active?.links.length && <p role="status">이 항목을 열 수 없어요.</p>}</>}
        {mode === "create" && <>
          <button className="mh-line" disabled={!noteReady} onClick={addNote}><HomeIcon id="notes" />새 메모</button>
          <button className="mh-line" onClick={() => { useChat.setState({ view: { kind: "none" } }); pickApp("chat"); }}><HomeIcon id="chat" />새 채팅</button>
          <button className="mh-line" disabled={!taskReady} onClick={addTask}><HomeIcon id="tasks" />새 태스크</button>
        </>}
      </div>
    </aside>, portal)}
  </div>;
}
