import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Grid2x2, Menu, PanelRight, Settings, X } from "lucide-react";
import { APPS, APP_IDS, type AppId } from "../lib/app-config";
import { useBlueprints } from "../lib/blueprint";
import { useDesktop } from "../lib/desktop-store";
import { syncTitlebarColor } from "../lib/pwa";
import { glassTintColor, useViewMode } from "../lib/view-mode";
import { MobileHome } from "./home";
import { startLongPress } from "./long-press";
import { closePanel, openPanel, pickApp, showHome, startNav, topOverlay, useMobileNav, type Side } from "./nav";
import { Wallpaper } from "../components/desktop/wallpaper";
import type { Connection } from "../components/desktop/menu-bar";
import { MobileApp, setPlace, useHeading, usePanelTitle } from "./slots";

/* Relay Mobile의 껍데기(설계 3절): 상단 바 · 왼쪽 패널(현재 앱의 메뉴와 목록) · 본문 · 오른쪽 패널(고른 항목의 상세).
   왼쪽에서 찾고, 가운데에서 작업하고, 오른쪽에서 확인한다. 본문은 한 번에 한 앱만 보이고, 다녀온 앱은 그대로 남아 초안과 스크롤을 지킨다. */

/** 모바일에서 부르는 이름. 데스크톱의 창 이름과 같은 앱이다. */
export const APP_NAMES: Record<AppId, string> = { ...Object.fromEntries(APP_IDS.map((id) => [id, APPS[id].title])) as Record<AppId, string>, tasks: "태스크", calendar: "일정" };

export function MobileShell({ view, connection, children, dark }: { dark: boolean; view: (app: AppId) => ReactNode; connection: Connection; children?: ReactNode }) {
  const app = useDesktop((state) => state.focused);
  const windows = useDesktop((state) => state.windows);
  const panel = useMobileNav((state) => state.panel);
  const [homePanel, setHomePanel] = useState<HTMLDivElement | null>(null);
  const alive = APP_IDS.filter((id) => windows[id].open);

  // 루트에서 계산하는 유리 색·흐림을 메뉴와 패널에도 공유한다. 드래그할 때 앱 전체를 다시 그리지 않는다.
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    const apply = ({ glass }: ReturnType<typeof useViewMode.getState>) => {
      const tint = glassTintColor(glass.tint);
      style.setProperty("--m-transparency", String(glass.transparency / 100));
      style.setProperty("--m-blur", String(glass.blur / 100));
      style.setProperty("--m-bg-transparency", String(glass.background / 100));
      style.setProperty("--m-darkness", String(glass.darkness / 100));
      style.setProperty("--m-glass-tint", tint ?? "transparent");
      style.setProperty("--m-glass-tint-strength", tint ? String(glass.tintStrength / 100) : "0");
      requestAnimationFrame(syncTitlebarColor);
    };
    apply(useViewMode.getState());
    const stop = useViewMode.subscribe(apply);
    return () => {
      stop();
      style.removeProperty("--m-transparency");
      style.removeProperty("--m-blur");
      style.removeProperty("--m-bg-transparency");
      style.removeProperty("--m-darkness");
      style.removeProperty("--m-glass-tint");
      style.removeProperty("--m-glass-tint-strength");
    };
  }, []);
  useEffect(() => { syncTitlebarColor(); }, [app, dark]);
  useEffect(startNav, []);
  useEffect(() => startLongPress(), []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && useMobileNav.getState().panel && !topOverlay()) { event.preventDefault(); closePanel(); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  // 패널에서 앱이나 항목을 골라 닫혔으면 초점은 본문으로 간다. 닫기만 했으면 패널을 연 단추로 돌아간다(Panel).
  return <div className="mobile" data-app={app ?? "home"} data-panel={panel ?? undefined}>
    <Wallpaper dark={dark} mobile />
    <div className="m-stage" inert={panel !== null}>
      {app && <TopBar app={app} />}
      {connection === "offline" && <p className="m-offline" role="status">연결이 끊겨 다시 잇는 중입니다. 적던 내용은 그대로 남아 있습니다.</p>}
      <main id="workspace" className="m-main" tabIndex={-1}>
        {!app && <MobileHome names={APP_NAMES} portal={homePanel} />}
        {alive.map((id) => <div key={id} className="m-app" data-app={id} hidden={id !== app}><MobileApp.Provider value={id}>{view(id)}</MobileApp.Provider></div>)}
      </main>
    </div>
    <div className="m-scrim" data-open={panel ? "" : undefined} onClick={closePanel} aria-hidden="true" />
    <div ref={setHomePanel} />
    <Panel side="left" open={!!app && panel === "left"} app={app ?? "chat"} alive={alive} />
    <Panel side="right" open={!!app && panel === "right"} app={app ?? "chat"} alive={alive} />
    <div id="m-toasts" />
    {children}
  </div>;
}

function TopBar({ app }: { app: AppId }) {
  const heading = useHeading((state) => state[app]);
  const unread = useBlueprints((state) => state.inboxUnread);
  const name = APP_NAMES[app];
  const tools = useCallback((node: HTMLDivElement | null) => setPlace(app, "top", node), [app]);
  return <header className="m-top">
    <div className="m-nav-pair">
      <button type="button" id="m-open-left" aria-label="메뉴 열기" aria-haspopup="dialog" onClick={() => openPanel("left")}><Menu aria-hidden="true" /></button>
      <button type="button" aria-label="뒤로가기" onClick={() => history.back()}><ChevronLeft aria-hidden="true" /></button>
    </div>
    <div className="m-title">
      <h1 className="sr-only">{heading?.title || name}</h1>
      <button type="button" aria-label="Relay 홈" data-tooltip={heading?.title || name} onClick={() => showHome()}>{name}
        {unread > 0 && <span className="m-dot" role="img" aria-label={`새 회신 ${unread}건`} />}</button>
    </div>
    <div className="m-top-actions">
      <div ref={tools} />
      <button type="button" id="m-open-right" className="m-round" aria-label="상세 열기" aria-haspopup="dialog" onClick={() => openPanel("right")}><PanelRight aria-hidden="true" /></button>
    </div>
  </header>;
}

/** 패널 하나. 닫혀 있어도 붙어 있어 목록의 검색어와 스크롤이 남지만, 초점과 화면 낭독기는 닿지 않는다. */
function Panel({ side, open, app, alive }: { side: Side; open: boolean; app: AppId; alive: AppId[] }) {
  const title = usePanelTitle(app, side);
  const left = side === "left";
  const label = title ?? (left ? APP_NAMES[app] : "상세");
  const ref = useRef<HTMLElement>(null);
  const was = useRef(false);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    if (open) { ref.current?.focus({ preventScroll: true }); return; }
    // 다른 패널이나 항목으로 넘어갔으면 초점을 되돌리지 않는다.
    if (!useMobileNav.getState().panel && (ref.current?.contains(document.activeElement) || document.activeElement === document.body)) document.getElementById(`m-open-${side}`)?.focus({ preventScroll: true });
  }, [open, side]);
  return <aside ref={ref} className="m-panel" data-side={side} data-open={open ? "" : undefined} role="dialog" aria-modal="true" aria-label={label} aria-hidden={!open} tabIndex={-1} inert={!open}>
    <div className="m-panel-head">
      <h2>{label}</h2>
      <button type="button" className="m-close" aria-label="패널 닫기" onClick={closePanel}><X aria-hidden="true" /></button>
    </div>
    <div className={left ? "m-panel-scroll m-panel-list" : "m-panel-scroll"}>
      {alive.map((id) => <div key={id} className="m-slot" data-app={id} data-side={side} hidden={id !== app} ref={(element) => setPlace(id, side, element)} />)}
      {!left && !title && <p className="m-none">고른 항목이 없습니다.</p>}
    </div>
    {left && <nav className="m-panel-foot" aria-label="앱 전환">
      <button type="button" onClick={() => showHome("apps")}><Grid2x2 aria-hidden="true" />전체 앱</button>
      <button type="button" onClick={() => pickApp("settings")}><Settings aria-hidden="true" />설정</button>
    </nav>}
  </aside>;
}
