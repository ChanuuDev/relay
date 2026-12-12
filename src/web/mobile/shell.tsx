import { useEffect, useRef, type ReactNode } from "react";
import { Activity, Building2, Calculator, CalendarDays, ChevronRight, FolderOpen, Grid2x2, ImagePlay, KanbanSquare, Layers, ListTodo, Menu, MessageCircle, NotebookText, PanelRight, Settings, SquareTerminal, Workflow, X, SquarePlay, type LucideIcon } from "lucide-react";
import { APPS, APP_IDS, type AppId } from "../lib/app-config";
import { useBlueprints } from "../lib/blueprint";
import { useDesktop } from "../lib/desktop-store";
import { MobileHome } from "./home";
import { startLongPress } from "./long-press";
import { closePanel, openPanel, pickApp, showHome, startNav, topOverlay, useMobileNav, type Side } from "./nav";
import type { Connection } from "../components/desktop/menu-bar";
import { MobileApp, setPlace, useHeading, usePanelTitle } from "./slots";

/* Relay Mobile의 껍데기(설계 3절): 상단 바 · 왼쪽 패널(앱 전환과 목록) · 본문 · 오른쪽 패널(고른 항목의 상세).
   왼쪽에서 찾고, 가운데에서 작업하고, 오른쪽에서 확인한다. 본문은 한 번에 한 앱만 보이고, 다녀온 앱은 그대로 남아 초안과 스크롤을 지킨다. */

const ICONS: Record<AppId, LucideIcon> = {
  chat: MessageCircle, blueprint: Workflow, tasks: ListTodo, calendar: CalendarDays, notes: NotebookText, sessions: Layers,
  board: KanbanSquare, activity: Activity, office: Building2, command: SquareTerminal, files: FolderOpen, viewer: ImagePlay, calculator: Calculator, youtube: SquarePlay, settings: Settings,
};
/** 모바일에서 부르는 이름. 데스크톱의 창 이름과 같은 앱이다. */
export const APP_NAMES: Record<AppId, string> = { ...Object.fromEntries(APP_IDS.map((id) => [id, APPS[id].title])) as Record<AppId, string>, tasks: "태스크", calendar: "일정" };
/** 왼쪽 패널의 첫 2×3. */
const PINNED: AppId[] = ["chat", "blueprint", "tasks", "calendar", "notes", "sessions"];
const OTHERS = APP_IDS.filter((id) => !PINNED.includes(id) && id !== "settings");

export function MobileShell({ view, connection, children }: { view: (app: AppId) => ReactNode; connection: Connection; children?: ReactNode }) {
  const app = useDesktop((state) => state.focused);
  const windows = useDesktop((state) => state.windows);
  const panel = useMobileNav((state) => state.panel);
  const alive = APP_IDS.filter((id) => windows[id].open);

  useEffect(startNav, []);
  useEffect(() => startLongPress(), []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && useMobileNav.getState().panel && !topOverlay()) { event.preventDefault(); closePanel(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  // 패널에서 앱이나 항목을 골라 닫혔으면 초점은 본문으로 간다. 닫기만 했으면 패널을 연 단추로 돌아간다(Panel).
  return <div className="mobile" data-app={app ?? "home"} data-panel={panel ?? undefined}>
    <div className="m-aurora" aria-hidden="true" />
    <div className="m-stage" inert={panel !== null}>
      {app && <TopBar app={app} />}
      {connection === "offline" && <p className="m-offline" role="status">연결이 끊겨 다시 잇는 중입니다. 적던 내용은 그대로 남아 있습니다.</p>}
      <main id="workspace" className="m-main" tabIndex={-1}>
        {!app && <MobileHome names={APP_NAMES} />}
        {alive.map((id) => <div key={id} className="m-app" data-app={id} hidden={id !== app}><MobileApp.Provider value={id}>{view(id)}</MobileApp.Provider></div>)}
      </main>
    </div>
    <div className="m-scrim" data-open={panel ? "" : undefined} onClick={closePanel} aria-hidden="true" />
    <Panel side="left" open={panel === "left"} label="앱과 목록"><LeftPanel app={app ?? "chat"} alive={alive} /></Panel>
    <Panel side="right" open={panel === "right"} label="상세"><RightPanel app={app ?? "chat"} alive={alive} /></Panel>
    <div id="m-toasts" />
    {children}
  </div>;
}

function TopBar({ app }: { app: AppId }) {
  const heading = useHeading((state) => state[app]);
  const unread = useBlueprints((state) => state.inboxUnread);
  const name = APP_NAMES[app];
  return <header className="m-top">
    <div className="m-nav-pair">
    <button type="button" aria-label="Relay 홈" onClick={() => showHome()}><img src="/icons/app-192.png" alt="" width="28" height="28" /></button>
    <button type="button" id="m-open-left" className="m-round" aria-label="메뉴 열기" aria-haspopup="dialog" onClick={() => openPanel("left")}><Menu aria-hidden="true" />
      {unread > 0 && <span className="m-dot" role="img" aria-label={`새 회신 ${unread}건`} />}</button>
    </div>
    <div className="m-title">
      <h1>{heading?.title || name}</h1>
      <p>{heading?.subtitle ?? (heading?.title && heading.title !== name ? name : "Relay")}</p>
    </div>
    <button type="button" id="m-open-right" className="m-round" aria-label="상세 열기" aria-haspopup="dialog" onClick={() => openPanel("right")}><PanelRight aria-hidden="true" /></button>
  </header>;
}

/** 패널 하나. 닫혀 있어도 붙어 있어 목록의 검색어와 스크롤이 남지만, 초점과 화면 낭독기는 닿지 않는다. */
function Panel({ side, open, label, children }: { side: Side; open: boolean; label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (open) { ref.current?.focus({ preventScroll: true }); return; }
    // 다른 패널이나 항목으로 넘어갔으면 초점을 되돌리지 않는다.
    if (!useMobileNav.getState().panel && (ref.current?.contains(document.activeElement) || document.activeElement === document.body)) document.getElementById(`m-open-${side}`)?.focus({ preventScroll: true });
  }, [open, side]);
  return <aside ref={ref} className="m-panel" data-side={side} data-open={open ? "" : undefined} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} inert={!open}>{children}</aside>;
}

function LeftPanel({ app, alive }: { app: AppId; alive: AppId[] }) {
  const allApps = useMobileNav((state) => state.allApps);
  const title = usePanelTitle(app, "left");
  return <>
    <div className="m-panel-head"><h2 className="m-brand">Relay</h2><CloseButton /></div>
    <nav className="m-apps" aria-label="자주 쓰는 앱">
      {PINNED.map((id) => <AppTile key={id} id={id} active={id === app} />)}
    </nav>
    <div className="m-panel-scroll" hidden={!allApps}>
      <h3 className="m-panel-label">전체 앱</h3>
      <ul className="m-rows" aria-label="전체 앱">
        {OTHERS.map((id) => { const Icon = ICONS[id]; return <li key={id}><button type="button" className="m-row" aria-current={id === app ? "page" : undefined} onClick={() => pickApp(id)}><Icon aria-hidden="true" /><span>{APP_NAMES[id]}</span><ChevronRight className="m-row-go" aria-hidden="true" /></button></li>; })}
      </ul>
    </div>
    <div className="m-panel-scroll m-panel-list" hidden={allApps}>
      {title && <h3 className="m-panel-label">{title}</h3>}
      {alive.map((id) => <div key={id} className="m-slot" data-app={id} data-side="left" hidden={id !== app} ref={(element) => setPlace(id, "left", element)} />)}
    </div>
    <div className="m-panel-foot">
      <button type="button" className="m-row" aria-expanded={allApps} onClick={() => useMobileNav.setState({ allApps: !allApps })}><Grid2x2 aria-hidden="true" /><span>{allApps ? "지금 앱의 목록" : "전체 앱"}</span><ChevronRight className="m-row-go" aria-hidden="true" /></button>
      <button type="button" className="m-row" aria-current={app === "settings" ? "page" : undefined} onClick={() => pickApp("settings")}><Settings aria-hidden="true" /><span>설정<small>모양 · 테마 색상</small></span><ChevronRight className="m-row-go" aria-hidden="true" /></button>
    </div>
  </>;
}

function AppTile({ id, active }: { id: AppId; active: boolean }) {
  const Icon = ICONS[id];
  // 다른 에이전트가 보낸 회신. 데스크톱 독의 배지와 같은 수다.
  const unread = useBlueprints((state) => (id === "blueprint" ? state.inboxUnread : 0));
  return <button type="button" className="m-tile" aria-current={active ? "page" : undefined} onClick={() => pickApp(id)}><Icon aria-hidden="true" /><span>{APP_NAMES[id]}</span>
    {unread > 0 && <span className="m-count" aria-label={`새 회신 ${unread}건`}>{unread > 99 ? "99+" : unread}</span>}</button>;
}

function RightPanel({ app, alive }: { app: AppId; alive: AppId[] }) {
  const title = usePanelTitle(app, "right");
  return <>
    <div className="m-panel-head"><h2>{title ?? "상세"}</h2><CloseButton /></div>
    <div className="m-panel-scroll">
      {alive.map((id) => <div key={id} className="m-slot" data-app={id} data-side="right" hidden={id !== app} ref={(element) => setPlace(id, "right", element)} />)}
      {!title && <p className="m-none">고른 항목이 없습니다.</p>}
    </div>
  </>;
}

const CloseButton = () => <button type="button" className="m-close" aria-label="패널 닫기" onClick={closePanel}><X aria-hidden="true" /></button>;
