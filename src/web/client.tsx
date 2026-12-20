// 브라우저 모드의 fetch 감싸기를 다른 화면 모듈보다 먼저 설치한다(메모·계산기 모듈은 불러올 때 첫 요청을 보낸다).
import { activateCredentials, browserMode, savedConflict, signOut, takeNotice, UNAUTHORIZED_EVENT } from "./lib/browser-mode";
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { UpdateNotice } from "./components/update-notice";
import { approvedBuild, refreshUpdate, useUpdate } from "./lib/update";
import { useScreenInstall } from "./lib/web-install";
import { Button } from "./components/ui/button";
import { TooltipProvider } from "./components/ui/tooltip";
import { TauriCaption } from "./components/desktop/window-controls";
import { Feedback } from "./components/feedback";
import { MenuBar, type Connection } from "./components/desktop/menu-bar";
import { Dock } from "./components/desktop/dock";
import { Wallpaper } from "./components/desktop/wallpaper";
import { SessionsWindow } from "./components/apps/sessions-window";
import { CommandWindow } from "./components/apps/command-window";
import { SettingsWindow } from "./components/apps/settings-window";
import { YouTubeWindow } from "./components/apps/youtube-window";
import { InventoryWindow } from "./components/apps/inventory";
import { BotsWindow } from "./components/apps/bots-window";
import { NotesWindow } from "./components/apps/notes-window";
import { BlueprintWindow } from "./components/apps/blueprint-window";
import { ChatWindow } from "./components/apps/chat-window";
import { MessengerWindow } from "./components/apps/messenger-window";
import { InboxToasts } from "./components/apps/blueprint-inbox";
import { FilesWindow } from "./components/apps/files-window";
import { ViewerWindow } from "./components/apps/viewer-window";
import { CalculatorWindow } from "./components/apps/calculator-window";
import { OfficeWindow } from "./components/apps/office-window";
import { TasksWindow } from "./components/apps/tasks-window";
import { BoardWindow } from "./components/apps/board-window";
import { CalendarWindow } from "./components/apps/calendar-window";
import { ActivityWindow } from "./components/apps/activity-window";
import { ConnectionError, resource, type BriefSession, type ChainData, type DetailData, type HealthData, type HistoryData, type ListData } from "./lib/queries";
import { isOutdated, reloadFor } from "./lib/build";
import { titled } from "./lib/environment";
import { AUTO_LAUNCH_INTERVAL, autoLaunchServer } from "./lib/launch";
import { listLocation, navigate, useUI } from "./lib/store";
import { isMobileWidth, useDesktop } from "./lib/desktop-store";
import { listenIntents } from "./lib/app-intent";
import { bootTaskNotify, listenNotices } from "./lib/task-notify";
import { copyText } from "./lib/feedback";
import { applyTheme, isDark, readTheme, watchSystemTheme } from "./lib/theme";
import { applyPalette, followLook, readPalette } from "./lib/palette";
import { applyFontSize, FONT_SIZE_KEY, readFontSize } from "./lib/font-size";
import { listCustomImages, readWallpaper, WALLPAPER_KEY } from "./lib/wallpaper";
import { useInstall } from "./lib/install";
import { setupPwa, syncTitlebarColor } from "./lib/pwa";
import { popoutApp, rememberBounds, type PopoutApp, POPOUT_APPS, popoutInfo } from "./lib/popout";
import { APPS, type AppId } from "./lib/app-config";
import { currentShell, followViewMode, useViewMode } from "./lib/view-mode";
import { claimBrowser } from "./lib/account";
import { loadCredentials, saveCredentials } from "./lib/credentials";
import { held, updateReason } from "./lib/hold";
import { watchKeyboard } from "./lib/touch";
import { BrowserLogin } from "./components/browser-login";
import { MobileShell } from "./mobile/shell";

const queryClient = new QueryClient();
const RECHECK_MS = 3000;
const editing = () => {
  const element = document.activeElement as HTMLElement | null;
  return Boolean(element && (element.isContentEditable || element.matches("input, textarea, select")));
};
// 제목 표시줄 영역이 바뀌면(설치한 앱에서 제목 표시줄을 숨기거나 보일 때) 창을 메뉴바 아래로 다시 맞춘다.
setupPwa(() => useDesktop.getState().clampAll(window.innerWidth, window.innerHeight));
// 저장한 글자 크기는 첫 렌더 전에 적용한다. 그 전에는 빈 바탕만 보이므로 테마처럼 선적용 스크립트가 필요 없다.
applyFontSize(useUI.getState().fontSize, false);
applyPalette(useUI.getState().palette, false);
// 휴대폰 키보드가 뜨면 창을 그 위까지만 채운다.
watchKeyboard();
// 별도 창은 닫거나 옮긴 자리를 기억해 다음에 같은 자리(다른 모니터 포함)에 열린다.
if ("relayPreview" in window) {
  window.dispatchEvent(new CustomEvent("relay:preview-apps", { detail: POPOUT_APPS.map(popoutInfo) }));
  window.addEventListener("relay:preview-freeze", (event) => { if (held()) event.preventDefault(); });
  window.addEventListener("relay:update-freeze", (event) => { if (updateReason()) event.preventDefault(); });
  const app = popoutApp;
  if (app) window.addEventListener("relay:preview-close", (event) => {
    event.preventDefault();
    useDesktop.getState().close(app);
  });
} else if (popoutApp) rememberBounds(popoutApp);
// 다른 창에서 이 앱에 시킨 일(이 메모를 열기, 이 파일을 보기 등)을 받는다.
listenIntents();
// 작업 상태 알림을 누르고 들어온 화면이면 그 결과를 연다. 설치한 앱은 구독이 바뀌었는지도 한 번 본다.
listenNotices();
if (!popoutApp) bootTaskNotify(true);

/** 사용자가 이 기기에서 업데이트해 서버가 다른 화면 빌드로 다시 떴으면 새 화면으로 바꾼다.
 *  공개된 파일로 바뀐 것인지는 서버가 확인해 알린다(lib/update.ts). 확인되지 않았으면 스스로 새로 고치지 않고 알리기만 한다.
 *  입력 중이거나 끊기면 안 되는 일(hold.ts)이 있으면 끊지 않고 알리며(true), 일이 끝나거나 탭이 가려지면 그때 새로 고친다.
 *  메모·채팅 초안은 pagehide에서 저장되므로 가려진 탭은 입력 칸에 초점이 있어도 새로 고친다. */
function useBuildReload(healthBuild: string | undefined) {
  const [updateReady, setUpdateReady] = useState(false);
  // 브라우저 모드에서는 다른 탭에서 「업데이트」를 눌러 고른 화면이 이 탭의 다음 화면이다.
  const switched = useScreenInstall((state) => state.switched), serverBuild = switched ?? healthBuild;
  const shown = useRef(false);
  shown.current = updateReady;
  const approved = useUpdate((state) => approvedBuild(state, serverBuild)) || switched !== null;
  useEffect(() => {
    if (!serverBuild || !isOutdated(serverBuild)) return;
    if (!approved) {
      // 서버가 방금 바뀌었으면 아직 답을 못 받은 것일 수 있다. 다시 묻고, 그래도 아니면 누를 때만 바꾼다.
      refreshUpdate();
      const timer = setTimeout(() => setUpdateReady(true), RECHECK_MS);
      return () => clearTimeout(timer);
    }
    const free = () => !held() && (document.hidden || !editing());
    if (free()) { reloadFor(serverBuild); return; }
    setUpdateReady(true);
    const later = () => { if (free()) reloadFor(serverBuild); };
    // 안내를 닫았으면 보고 있는 동안에는 건드리지 않는다.
    const timer = setInterval(() => { if (shown.current) later(); }, RECHECK_MS);
    document.addEventListener("visibilitychange", later);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", later); };
  }, [serverBuild, approved]);
  return [updateReady, setUpdateReady] as const;
}

function UpdateToast({ build: healthBuild, onClose }: { build: string | undefined; onClose: () => void }) {
  const switched = useScreenInstall((state) => state.switched), build = switched ?? healthBuild;
  return <div id="update-status" className="update-toast material-toast" role="status">
    <RotateCw aria-hidden="true" /><span>{switched ? "다른 탭에서 새 버전으로 바꿨습니다." : "Relay가 새 버전으로 다시 시작됐습니다."}</span>
    <Button type="button" size="xs" onClick={() => { if (build) reloadFor(build, true); }}>새로 고침</Button>
    <Button type="button" variant="ghost" size="icon-xs" aria-label="안내 닫기" onClick={onClose}><X aria-hidden="true" /></Button>
  </div>;
}

/** 테마·시스템 테마를 따라 어두운 화면인지 돌려준다. */
function useDark() {
  const theme = useUI((state) => state.theme);
  const [dark, setDark] = useState(() => isDark(theme));
  useEffect(() => {
    setDark(isDark(theme));
    if (theme !== "system") return;
    return watchSystemTheme(() => { applyTheme("system"); setDark(isDark("system")); });
  }, [theme]);
  return dark;
}

/** 내 사진 목록을 브라우저 저장소에서 읽어 둔다. 고른 사진이 없으면 기본 사진이 그대로 보인다. */
function loadCustomImages(isCancelled = () => false) {
  void listCustomImages().then((images) => {
    if (!isCancelled()) useUI.getState().setCustomImages(images.map((image) => ({ id: image.id, name: image.name, url: URL.createObjectURL(image.blob) })));
  });
}

/** 테마·주색·강조색·글자 크기·바탕화면은 창끼리 같다. 다른 창(설정 앱 창, 다른 탭)에서 바꾸면 이 창도 바로 따라간다. */
function useSharedAppearance() {
  useEffect(() => {
    let cancelled = false;
    loadCustomImages(() => cancelled);
    const follow = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (followLook(event)) useUI.setState({ theme: readTheme(), palette: readPalette() });
      else if (event.key === FONT_SIZE_KEY) { const fontSize = readFontSize(); applyFontSize(fontSize, false); useUI.setState({ fontSize }); }
      else if (event.key === WALLPAPER_KEY) { useUI.setState({ wallpaper: readWallpaper() }); loadCustomImages(() => cancelled); }
    };
    window.addEventListener("storage", follow);
    return () => { cancelled = true; window.removeEventListener("storage", follow); };
  }, []);
}

/** 바탕화면 밖 별도 창. 앱 하나가 운영체제 창 전체를 채우고, 바탕화면 창에서 바꾼 테마·글자 크기·바탕화면을 바로 따라간다.
 *  창이 운영체제 초점을 잃으면 상단바를 흐리게 보인다(다른 모니터의 어느 창이 입력을 받는지 알 수 있게). */
function PopoutShell({ app }: { app: PopoutApp }) {
  const dark = useDark();
  const health = useQuery(resource<HealthData>("/api/v1/health"));
  const [updateReady, setUpdateReady] = useBuildReload(health.data?.build);
  useSharedAppearance();
  // 창 제목(작업 표시줄 이름)은 앱 이름이다. 고른 메모 제목을 붙이면 작업 표시줄에서 무슨 창인지 알아보기 어렵다.
  useEffect(() => { document.title = titled(APPS[app].title); }, [app]);
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    // 초점이 창 안 iframe(다이어그램 등)으로 옮겨 가도 blur가 오므로, 한 박자 뒤 문서 전체의 초점으로 판단한다.
    const update = () => {
      useDesktop.setState({ focused: document.hasFocus() ? app : null });
      clearTimeout(settle);
      requestAnimationFrame(syncTitlebarColor);
      settle = setTimeout(syncTitlebarColor, 250);
    };
    const later = () => setTimeout(update, 0);
    window.addEventListener("focus", update);
    window.addEventListener("blur", later);
    update();
    return () => { clearTimeout(settle); window.removeEventListener("focus", update); window.removeEventListener("blur", later); };
  }, [app]);
  return <div className="desktop" data-shell="popout">
    <Wallpaper dark={dark} />
    <main id="desktop"><AppView app={app} health={health} /></main>
    <InboxToasts />
    <UpdateNotice />
    <Feedback />
    {updateReady && <UpdateToast build={health.data?.build} onClose={() => setUpdateReady(false)} />}
  </div>;
}

/** 세션 창이 쓰는 조회·주소·단축키. 바탕화면과 세션 앱 창이 함께 쓴다(같은 조회는 React Query가 나눠 쓴다). */
function useSessions(health: UseQueryResult<HealthData>) {
  useUI((state) => state.location);
  const params = new URL(listLocation(), location.origin).searchParams;
  const id = /^\/sessions\/([^/]+)$/.exec(location.pathname)?.[1];
  const detailParams = new URLSearchParams(location.search);
  const list = useQuery(resource<ListData>(`/api/v1/sessions?${params}`));
  const detail = useQuery(resource<DetailData>(`/api/v1/sessions/${id}`, Boolean(id)));
  const updates = useQuery(resource<HistoryData>(`/api/v1/sessions/${id}/updates?limit=50&offset=${encodeURIComponent(detailParams.get("historyOffset") ?? "0")}`, Boolean(id)));
  const relations = useQuery(resource<ListData<BriefSession>>(`/api/v1/sessions/${id}/children?limit=50&offset=${encodeURIComponent(detailParams.get("childrenOffset") ?? "0")}`, Boolean(id)));
  const chain = useQuery(resource<ChainData>(`/api/v1/sessions/${id}/chain`, Boolean(id)));
  const watched = [health, list, ...(id ? [detail, updates, relations, chain] : [])];
  const selectedRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const pop = () => {
      useUI.getState().syncLocation();
      // 모바일 화면은 뒤로 갈 자리마다 앱과 항목을 적어 두고 스스로 되돌린다(mobile/nav.ts).
      if (useDesktop.getState().shell === "mobile") return;
      if (/^\/sessions\/[^/]+$/.test(location.pathname)) useDesktop.getState().open("sessions");
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        target.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [role=listbox]")) return;
      if (event.key === "/") {
        event.preventDefault();
        useDesktop.getState().focus("sessions");
        requestAnimationFrame(() => {
          const search = document.getElementById("search");
          if (search?.getClientRects().length) search.focus();
        });
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  // 세션을 고르면 상세로, 목록으로 돌아오면 보던 세션의 이름으로 초점을 옮긴다.
  useEffect(() => {
    if (id === selectedRef.current) return;
    const previous = selectedRef.current;
    selectedRef.current = id;
    if (id) document.querySelector<HTMLElement>(".detail-panel")?.focus({ preventScroll: true });
    else if (previous) {
      const link = Array.from(document.querySelectorAll<HTMLAnchorElement>(".session-name"))
        .find((element) => new URL(element.href).pathname === `/sessions/${previous}`);
      (link ?? document.getElementById("workspace"))?.focus({ preventScroll: true });
    }
  }, [id]);

  function onPage(offset: number) {
    const next = new URLSearchParams(params); next.set("offset", String(offset));
    if (id) {
      const detailQuery = new URLSearchParams(location.search); detailQuery.set("back", `/?${next}`);
      navigate(`${location.pathname}?${detailQuery}`);
    } else navigate(`/?${next}`);
  }
  return {
    id, detail, connection: connectionOf(watched, health),
    view: {
      list, detail, updates, relations, chain, health: health.data, params, selectedId: id, onPage, copy: copyText,
      activeFilters: ["q", "provider", "agent", "cwd", "status", "pinned"].filter((key) => params.has(key)),
      successAt: Math.min(...watched.map((query) => query.dataUpdatedAt)),
    },
  };
}

/** 서버(원격 모드면 원격 서버까지)와 이어졌는지. */
function connectionOf(watched: Array<{ isError: boolean; isPending: boolean }>, health: UseQueryResult<HealthData>): Connection {
  if (health.data?.remote?.reachable === false || watched.some((query) => query.isError)) return "offline";
  return watched.some((query) => query.isPending) ? "pending" : "online";
}

/** 세션 앱 창. */
function SessionsHost({ health }: { health: UseQueryResult<HealthData> }) {
  return <SessionsWindow {...useSessions(health).view} />;
}

/** 세션 창 없이 명령 앱만 그릴 때. 고른 세션은 주소에서 읽는다. */
function CommandHost({ health }: { health: UseQueryResult<HealthData> }) {
  useUI((state) => state.location);
  const id = /^\/sessions\/([^/]+)$/.exec(location.pathname)?.[1];
  return <CommandWindow detail={useQuery(resource<DetailData>(`/api/v1/sessions/${id}`, Boolean(id)))} health={health.data} copy={copyText} />;
}

/** 앱 창 하나에 그릴 앱. */
function AppView({ app, health }: { app: AppId; health: UseQueryResult<HealthData> }) {
  switch (app) {
    case "sessions": return <SessionsHost health={health} />;
    case "activity": return <ActivityWindow />;
    case "office": return <OfficeWindow />;
    case "notes": return <NotesWindow />;
    case "blueprint": return <BlueprintWindow copy={copyText} />;
    case "chat": return <ChatWindow />;
    case "messenger": return <MessengerWindow />;
    case "bots": return <BotsWindow />;
    case "inventory": return <InventoryWindow />;
    case "tasks": return <TasksWindow copy={copyText} />;
    case "board": return <BoardWindow copy={copyText} />;
    case "calendar": return <CalendarWindow />;
    case "files": return <FilesWindow />;
    case "viewer": return <ViewerWindow />;
    case "calculator": return <CalculatorWindow copy={copyText} />;
    case "settings": return <SettingsWindow health={health.data} healthError={health.error} connection={connectionOf([health], health)} />;
    case "command": return <CommandHost health={health} />;
    case "youtube": return <YouTubeWindow />;
  }
}

/** 설치한 앱을 서버 없이 열었으면(보관본 화면) Windows에 등록한 relay:// 링크로 백그라운드 서버를 켠다. 서버가 뜨면 3초 폴링이 스스로 다시 잇는다.
 *  브라우저는 처음엔 사용자 조작 없이 외부 링크를 열지 않으므로, 그때는 `서버 켜기`를 눌러 `항상 허용`을 고른 뒤부터 자동으로 켜진다. 끊긴 동안은 1분마다 다시 시도한다.
 *  브라우저 모드는 이 PC의 서버가 아니라 원격 Relay에 붙으므로 켜지 않는다. */
function useServerLaunch(offline: boolean, error: Error | null) {
  const unreachable = !browserMode && offline && error instanceof ConnectionError;
  useEffect(() => {
    if (!unreachable) return;
    autoLaunchServer();
    const timer = setInterval(autoLaunchServer, AUTO_LAUNCH_INTERVAL);
    return () => clearInterval(timer);
  }, [unreachable]);
}

/** 휴대폰 화면. 앱의 화면과 상태는 바탕화면과 같은 것을 쓰고, 껍데기(상단 바와 양쪽 패널)만 다르다. */
function MobileRoot() {
  const health = useQuery(resource<HealthData>("/api/v1/health"));
  const dark = useDark();
  const [updateReady, setUpdateReady] = useBuildReload(health.data?.build);
  const connection = connectionOf([health], health);
  useSharedAppearance();
  useServerLaunch(connection === "offline", health.error);
  useEffect(() => { document.title = titled("Relay"); syncTitlebarColor(); }, [dark]);
  return <MobileShell dark={dark} connection={connection} view={(app) => <AppView app={app} health={health} />}>
    <InboxToasts />
    <UpdateNotice />
    {updateReady && <UpdateToast build={health.data?.build} onClose={() => setUpdateReady(false)} />}
    <Feedback />
  </MobileShell>;
}

/** 바탕화면과 모바일 화면 가운데 하나만 띄운다(설정 → 보기 방식). 폭이나 방식이 바뀌면 그 자리에서 바꾸고, 보던 앱은 그대로 이어진다. */
function Main() {
  const shell = useDesktop((state) => state.shell);
  const mode = useViewMode((state) => state.mode), solid = useViewMode((state) => state.solid);
  useLayoutEffect(() => { document.documentElement.toggleAttribute("data-mobile-shell", shell === "mobile"); }, [shell]);
  useLayoutEffect(() => { document.documentElement.toggleAttribute("data-solid", solid); }, [solid]);
  useEffect(() => {
    const fit = () => useDesktop.getState().setShell(currentShell(mode));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [mode]);
  return shell === "mobile" ? <MobileRoot /> : <App />;
}

function App() {
  const health = useQuery(resource<HealthData>("/api/v1/health"));
  const sessions = useSessions(health);
  const { id, detail, connection } = sessions;
  const mobile = useDesktop((state) => state.mobile);
  const standalone = useInstall((state) => state.standalone);
  const dark = useDark();
  const serverBuild = health.data?.build;
  const [updateReady, setUpdateReady] = useBuildReload(serverBuild);
  useSharedAppearance();

  useEffect(() => {
    const resize = () => {
      const desktop = useDesktop.getState();
      desktop.setMobile(isMobileWidth(window.innerWidth));
      desktop.clampAll(window.innerWidth, window.innerHeight);
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    // 설치한 앱 창은 운영체제 제목에 앱 이름을 앞에 붙이므로 세션 이름만 둔다.
    const name = detail.data?.session.sessionName ?? "세션 상세";
    document.title = titled(detail.data?.session && id ? (standalone ? name : `${name} · Relay`) : "Relay");
  }, [id, detail.data?.session.sessionName, standalone]);
  useServerLaunch(connection === "offline", health.error);

  return <div className="desktop" data-shell="desktop" data-mobile={mobile ? "" : undefined}>
    <a className="skip-link" href="#workspace">본문으로 건너뛰기</a>
    <Wallpaper dark={dark} />
    <MenuBar connection={connection} dark={dark} mode={health.data?.mode} />
    <main id="desktop">
      <SessionsWindow {...sessions.view} />
      <OfficeWindow />
      <CommandWindow detail={detail} health={health.data} copy={copyText} />
      <SettingsWindow health={health.data} healthError={health.error} connection={connection} />
      <YouTubeWindow />
      <NotesWindow />
      <BlueprintWindow copy={copyText} />
      <ChatWindow />
      <MessengerWindow />
      <BotsWindow />
      <InventoryWindow />
      <FilesWindow />
      <ViewerWindow />
      <CalculatorWindow copy={copyText} />
      <TasksWindow copy={copyText} />
      <BoardWindow copy={copyText} />
      <CalendarWindow />
      <ActivityWindow />
    </main>
    <Dock />
    <InboxToasts />
    <UpdateNotice />
    {updateReady && <UpdateToast build={serverBuild} onClose={() => setUpdateReady(false)} />}
    <Feedback />
  </div>;
}

/** 브라우저 모드의 관문. 저장한 로그인 정보를 풀어 쓰고, 없거나 토큰이 거절되면 로그인 화면을 보인다. */
function BrowserGate() {
  const [phase, setPhase] = useState<"loading" | "login" | "ready">("loading");
  const [notice] = useState(takeNotice);
  useEffect(() => {
    let cancelled = false;
    void loadCredentials().then(async (saved) => {
      const conflict = saved && await savedConflict(saved);
      if (cancelled) return;
      if (conflict) { void signOut(conflict); return; }
      if (saved) activateCredentials(saved);
      setPhase(saved ? "ready" : "login");
    });
    const expired = () => { void signOut("토큰이 만료되었거나 폐기되어 로그아웃했습니다. 다시 로그인하세요."); };
    window.addEventListener(UNAUTHORIZED_EVENT, expired);
    return () => { cancelled = true; window.removeEventListener(UNAUTHORIZED_EVENT, expired); };
  }, []);
  if (phase === "loading") return <div className="desktop" data-shell="loading"><Wallpaper dark={isDark(useUI.getState().theme)} /></div>;
  if (phase === "login") return <BrowserLogin notice={notice} onLogin={async (credentials) => {
    await saveCredentials(credentials);
    // 앞사람이 보던 화면은 이미 읽어 두었으므로, 다른 사람이 로그인하면 처음부터 새로 연다.
    if (await claimBrowser(credentials)) { location.reload(); return; }
    activateCredentials(credentials);
    setPhase("ready");
  }} />;
  return <Screen />;
}

/** 주소가 별도 창이면 그 앱만, 아니면 바탕화면 전체를 그린다. */
function Screen() {
  const appGlass = useViewMode((state) => state.appGlass);
  useLayoutEffect(() => { document.documentElement.toggleAttribute("data-app-glass", appGlass); }, [appGlass]);
  useEffect(() => { window.addEventListener("storage", followViewMode); return () => window.removeEventListener("storage", followViewMode); }, []);
  return popoutApp ? <PopoutShell app={popoutApp} /> : <Main />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><QueryClientProvider client={queryClient}><TooltipProvider delayDuration={250}>{browserMode ? <BrowserGate /> : <Screen />}<TauriCaption /></TooltipProvider></QueryClientProvider></StrictMode>);
