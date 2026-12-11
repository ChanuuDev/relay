import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMotionValue } from "framer-motion";
import type { InboxListResponse } from "@relay/core";
import { DockView } from "./components/desktop/dock-view";
import { DockIcon, DockItem, DockLabel } from "./components/ui/dock";
import type { AppId } from "./lib/app-config";
import { isOutdated, reloadFor } from "./lib/build";
import { DOCK_ORDER_KEY, readDockOrder, writeDockOrder, writeShown } from "./lib/dock-order";
import { finishedWatcher, notifyFinished } from "./lib/inbox-notify";
import { canPopOut, popoutInfo } from "./lib/popout";
import { applyTheme, readTheme, THEME_KEY, watchSystemTheme } from "./lib/theme";

/* 독바 창(/dock). Windows 앱이 바탕화면에 위젯처럼 띄운다(desktop/src/main/dock.ts). 앱 창을 열고 줄이는 일은 앱이 하고,
   여기서는 그림을 그리고 무엇을 눌렀는지, 어디가 막대인지만 알린다(desktop/src/preload/dock.ts).
   본 창이 없을 때 봇의 답을 알리는 일도 맡는다. 앱 화면(client.tsx)의 저장소는 읽지 않아 가볍다. */

/** 떠 있는 앱 창과 독바 설정. 앱이 알려 준다. */
type AppWindows = { open: string[]; minimized: string[]; focused: string | null; autoHide: boolean };
type Rect = { x: number; y: number; width: number; height: number };

/** 앱에 알린다. */
const tell = (what: "ready" | "shape" | "activate" | "menu", detail: unknown) => window.dispatchEvent(new CustomEvent(`relay:dock-${what}`, { detail }));

/** 막대와 화면 아래 끝 사이(styles.css의 .dock) */
const BOTTOM = 12;
/** 막대 둘레의 그림자. 쉴 때는 여기까지만 포인터를 받고 나머지는 뒤 창으로 넘긴다. */
const SHADOW = 12;
/** 아이콘이 커지면 막대가 양옆으로 이만큼까지 늘어난다. */
const REACH = 64;
/** 포인터가 떠난 뒤 커진 아이콘이 제 크기로 돌아올 시간 */
const SETTLE = 120;
/** 자동 숨김: 떠나고 이만큼 뒤 숨고, 아래 끝의 띠(STRIP)에 이만큼 머물면 나온다. SLIDE는 오르내리는 시간이다(styles.css의 .dock). */
const HIDE_AFTER = 600, SHOW_AFTER = 150, SLIDE = 240, STRIP = 2;
function area(left: number, top: number, right: number, bottom: number): Rect {
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
  return { x, y, width: Math.min(window.innerWidth, Math.ceil(right)) - x, height: Math.min(window.innerHeight, Math.ceil(bottom)) - y };
}
type Bar = { left: number; right: number; top: number };
/** 막대가 쉬는 자리. 화면 아래 가운데에 있으므로 크기로 셈한다(숨었다 나오는 중에 재어도 같다). */
function restOf(bar: HTMLElement): Bar {
  const left = (window.innerWidth - bar.offsetWidth) / 2;
  return { left, right: left + bar.offsetWidth, top: window.innerHeight - BOTTOM - bar.offsetHeight };
}
const around = (bar: Bar) => area(bar.left - SHADOW, bar.top - SHADOW, bar.right + SHADOW, window.innerHeight);
const reach = (bar: Bar) => area(bar.left - REACH, 0, bar.right + REACH, window.innerHeight);
const strip = (bar: Bar) => area(bar.left - SHADOW, window.innerHeight - STRIP, bar.right + SHADOW, window.innerHeight);

/** 작업 영역이 좁으면 아이콘을 줄여, 커진 아이콘까지 창 안에 들어가게 한다. count는 앱 수다(Relay 단추가 하나 더 있다).
 *  틈 12px × (count + 1), 막대 안쪽 여백·테두리·구분선 27px, 창 가장자리 16px. 커지는 폭은 아이콘 크기의 두 배쯤이다. */
const iconSize = (width: number, count: number) => Math.max(28, Math.min(48, Math.floor((width - 43 - 12 * (count + 1)) / (count + 3))));

const newlyFinished = finishedWatcher();

/** 일을 ms마다 되풀이한다. 앞의 일이 끝난 뒤에 센다. */
function useEvery(ms: number, run: () => Promise<void>) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined, stopped = false;
    const turn = async () => { await run().catch(() => {}); if (!stopped) timer = setTimeout(turn, ms); };
    void turn();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
}

function DockWindow() {
  const [order, setOrder] = useState(readDockOrder);
  const shown = useMemo(() => order.filter(canPopOut), [order]);
  const [windows, setWindows] = useState<AppWindows>({ open: [], minimized: [], focused: null, autoHide: false });
  const [unread, setUnread] = useState(0);
  const [online, setOnline] = useState(true);
  const [width, setWidth] = useState(window.innerWidth);
  const [hovered, setHovered] = useState(false);
  /** 포인터가 독바가 받는 자리 안에 있다(막대 아래의 틈까지). */
  const [near, setNear] = useState(false);
  /** 화면 아래로 숨었다. */
  const [tucked, setTucked] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** 메뉴를 띄운 아이콘. Relay 단추나 빈 곳이면 "relay" */
  const [menu, setMenu] = useState<AppId | "relay" | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const mouseX = useMotionValue(Infinity);
  const shaped = useRef(false);
  const wide = hovered || dragging || menu !== null;

  useEffect(() => {
    const changed = (event: Event) => {
      const state = (event as CustomEvent<Partial<AppWindows> | null>).detail;
      setWindows({ open: state?.open ?? [], minimized: state?.minimized ?? [], focused: state?.focused ?? null, autoHide: state?.autoHide === true });
    };
    const closed = () => setMenu(null);
    const resized = () => setWidth(window.innerWidth);
    // 순서와 테마는 다른 창(통합 화면을 연 브라우저, 설정 앱 창)에서 바꿔도 따라간다.
    const stored = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (event.key === DOCK_ORDER_KEY) setOrder(readDockOrder());
      if (event.key === THEME_KEY) applyTheme(readTheme(), false);
    };
    const noMenu = (event: Event) => event.preventDefault();
    const inside = () => setNear(true), outside = () => setNear(false);
    document.addEventListener("pointermove", inside);
    document.documentElement.addEventListener("pointerleave", outside);
    window.addEventListener("relay:dock-windows", changed);
    window.addEventListener("relay:dock-menu-closed", closed);
    window.addEventListener("resize", resized);
    window.addEventListener("storage", stored);
    document.addEventListener("contextmenu", noMenu);
    const stop = watchSystemTheme(() => { if (readTheme() === "system") applyTheme("system", false); });
    return () => {
      window.removeEventListener("relay:dock-windows", changed);
      window.removeEventListener("relay:dock-menu-closed", closed);
      window.removeEventListener("resize", resized);
      window.removeEventListener("storage", stored);
      document.removeEventListener("contextmenu", noMenu);
      document.removeEventListener("pointermove", inside);
      document.documentElement.removeEventListener("pointerleave", outside);
      stop();
    };
  }, []);

  // 막대에 포인터가 들어오고 나가는 때. 커진 아이콘은 막대 밖으로 솟아도 막대의 자식이라 나간 것이 아니다.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const enter = () => setHovered(true), leave = () => setHovered(false);
    // 메뉴가 떠 있으면 포인터는 메뉴가 쥔다. 막대 위에서 다시 움직이면 메뉴가 닫힌 것이다.
    const opened = performance.now();
    const move = () => { if (performance.now() - opened > 400) setMenu(null); };
    bar.addEventListener("pointerenter", enter);
    bar.addEventListener("pointerleave", leave);
    if (menu !== null) bar.addEventListener("pointermove", move);
    return () => { bar.removeEventListener("pointerenter", enter); bar.removeEventListener("pointerleave", leave); bar.removeEventListener("pointermove", move); };
  }, [menu]);
  useEffect(() => { if (menu === null && !hovered) mouseX.set(Infinity); }, [menu]);

  // 자동 숨김.
  const busy = near || wide;
  useEffect(() => {
    if (!windows.autoHide) { setTucked(false); return; }
    if (busy !== tucked) return;
    const timer = setTimeout(() => setTucked(!busy), busy ? SHOW_AFTER : HIDE_AFTER);
    return () => clearTimeout(timer);
  }, [windows.autoHide, busy, tucked]);

  // 포인터를 받을 자리. 쉴 때의 막대 자리를 재어 두고, 커진 동안에는 그 위와 양옆까지 넓힌다(커지는 내내 다시 재면 창 모양이 떨린다).
  const rest = useRef<Bar | null>(null);
  const wasTucked = useRef(false);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    rest.current ??= restOf(bar);
    const returning = wasTucked.current;
    wasTucked.current = tucked;
    if (tucked) {
      // 이 자리 밖은 그려지지도 않으므로 다 내려간 뒤에 줄인다.
      const timer = setTimeout(() => tell("shape", [strip(rest.current!)]), SLIDE);
      return () => clearTimeout(timer);
    }
    if (wide) { tell("shape", [reach(rest.current)]); return; }
    const measure = () => { rest.current = restOf(bar); tell("shape", [around(rest.current)]); };
    let settled: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(settled); settled = setTimeout(measure, 250); };
    if (!shaped.current || returning) { shaped.current = true; tell("shape", [around(rest.current)]); }
    const timer = setTimeout(() => tell("shape", [around(rest.current!)]), SETTLE);
    const observer = new ResizeObserver(later);
    observer.observe(bar);
    window.addEventListener("resize", later);
    return () => { clearTimeout(timer); clearTimeout(settled); observer.disconnect(); window.removeEventListener("resize", later); };
  }, [wide, tucked]);

  // 앱은 이 목록으로 창 폭을 정하고 트레이의 「앱 열기」를 채운다.
  useEffect(() => { tell("ready", shown.map(popoutInfo)); }, [shown]);

  useEvery(5000, async () => {
    const response = await fetch("/api/v1/inbox?limit=100", { cache: "no-store" });
    if (!response.ok) return;
    const data = await response.json() as InboxListResponse;
    setUnread(data.unreadCount);
    for (const message of newlyFinished(data.items)) notifyFinished(message);
  });
  useEvery(5000, async () => {
    try {
      const response = await fetch("/api/v1/health", { cache: "no-store", signal: AbortSignal.timeout(4000) });
      const health = await response.json() as { build?: string; remote?: { reachable?: boolean } };
      setOnline(response.ok && health.remote?.reachable !== false);
      if (isOutdated(health.build)) reloadFor(health.build!);
    } catch { setOnline(false); }
  });

  const reorder = (next: AppId[]) => {
    const full = writeShown(order, next);
    writeDockOrder(full);
    setOrder(full);
  };
  const openMenu = (id: AppId | "relay") => { setMenu(id); tell("menu", { app: id === "relay" ? null : id }); };
  const isOpen = (id: AppId) => windows.open.includes(id);
  const size = iconSize(width, shown.length);

  return <nav className="dock" aria-label="독바" data-tucked={tucked ? "" : undefined} onContextMenu={() => openMenu("relay")}>
    <DockView order={shown} onReorder={reorder} bar={barRef} mouseX={mouseX} size={size} held={menu !== null} menuFor={menu === "relay" ? null : menu}
      unread={unread} isOpen={isOpen} active={windows.focused as AppId | null} hasMenu={() => true}
      onLaunch={(id) => tell("activate", { app: id })} onMenu={openMenu} onDragging={setDragging}>
      <span className="dock-separator" aria-hidden="true" />
      <DockItem aria-label={online ? "Relay 메뉴" : "Relay 메뉴 (서버와 연결이 끊겼습니다)"} aria-haspopup="menu" data-menu={menu === "relay" ? "" : undefined} onClick={() => openMenu("relay")}>
        <DockLabel>{online ? "Relay" : "Relay · 연결 끊김"}</DockLabel>
        <DockIcon>
          <img className="app-icon" src="/icons/app-192.png" alt="" width={size} height={size} draggable={false} decoding="async" />
          {!online && <span className="dock-offline" aria-hidden="true" />}
        </DockIcon>
      </DockItem>
    </DockView>
  </nav>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><DockWindow /></StrictMode>);
