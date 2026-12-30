import { relayIcon } from "./lib/environment";
import { StrictMode, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useMotionValue } from "framer-motion";
import type { InboxListResponse } from "@relay/core";
import { DockView } from "./components/desktop/dock-view";
import { acceptDrop, isOutside } from "./components/dock/panel";
import { DockPins } from "./components/dock/pins";
import { DockSettingsPage } from "./components/dock/settings-page";
import { DockStackPage } from "./components/dock/stack-page";
import { DockIcon, DockItem, DockLabel } from "./components/ui/dock";
import type { AppId } from "./lib/app-config";
import { UPDATE_PATH, type UpdateView } from "../update/types";
import { isOutdated, reloadFor } from "./lib/build";
import { isUpright, readLook, SLIDE_MS, storedLook, storeLook, type DockLook } from "./lib/dock-look";
import { groupedApps, readPins, type DockPin } from "./lib/dock-pins";
import { DOCK_ORDER_KEY, readDockOrder, writeDockOrder, writeShown } from "./lib/dock-order";
import { finishedWatcher, notifyFinished, watchInbox } from "./lib/inbox-notify";
import { bootTaskNotify } from "./lib/task-notify";
import { canPopOut, popoutInfo } from "./lib/popout";
import { followLook } from "./lib/palette";
import { setupFontSize } from "./lib/font-size";
import { applyTheme, readTheme, watchSystemTheme } from "./lib/theme";

/* 독바 창(/dock). Windows 앱이 바탕화면에 위젯처럼 띄운다(desktop-tauri/src/shell.rs). 앱 창을 열고 줄이는 일은 앱이 하고,
   여기서는 그림을 그리고 무엇을 눌렀는지, 어디가 막대인지만 알린다(desktop-tauri/src/bridge.js).
   본 창이 없을 때 봇의 답을 알리는 일도 맡는다. 앱 화면(client.tsx)의 저장소는 읽지 않아 가볍다.
   독바에 딸린 「독바 설정」(/dock-settings)과 펼친 폴더(/dock-stack)도 이 묶음에 들어 있다. */

/** 떠 있는 앱 창과 독바 설정. 앱이 알려 준다. */
type AppWindows = { open: string[]; minimized: string[]; focused: string | null; autoHide: boolean; stack: string | null };
type Rect = { x: number; y: number; width: number; height: number };

/** 앱에 알린다. */
const tell = (what: "ready" | "shape" | "activate" | "menu" | "open" | "arrange" | "into" | "remove", detail: unknown) => window.dispatchEvent(new CustomEvent(`relay:dock-${what}`, { detail }));

/** 막대 둘레의 그림자. 쉴 때는 여기까지만 포인터를 받고 나머지는 뒤 창으로 넘긴다. */
const SHADOW = 12;
/** 아이콘이 커지면 막대가 양옆으로 이만큼까지 늘어난다. */
const REACH = 64;
/** 막대를 한쪽 끝에 붙일 때 모니터 모서리와의 가장 좁은 사이 */
const CORNER = 8;
/** 포인터가 떠난 뒤 커진 아이콘이 제 크기로 돌아올 시간 */
const SETTLE = 120;
/** 자동 숨김: 떠나고 이만큼 뒤 숨고, 화면 끝의 띠(STRIP)에 이만큼 머물면 나온다. */
const HIDE_AFTER = 600, SHOW_AFTER = 120, STRIP = 2;
function area(left: number, top: number, right: number, bottom: number): Rect {
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
  return { x, y, width: Math.min(window.innerWidth, Math.ceil(right)) - x, height: Math.min(window.innerHeight, Math.ceil(bottom)) - y };
}
type Bar = { left: number; right: number; top: number; bottom: number };
/** 막대가 쉬는 자리. 화면 가장자리에 붙어 있으므로 크기로 셈한다(숨었다 나오는 중에 재어도 같다). */
function restOf(bar: HTMLElement, { side, align, gap }: DockLook): Bar {
  const { innerWidth: W, innerHeight: H } = window, width = bar.offsetWidth, height = bar.offsetHeight, corner = Math.max(gap, CORNER);
  const along = (room: number, length: number) => (align === "start" ? corner : align === "end" ? room - corner - length : (room - length) / 2);
  const left = side === "left" ? gap : side === "right" ? W - gap - width : along(W, width);
  const top = side === "top" ? gap : side === "bottom" ? H - gap - height : along(H, height);
  return { left, right: left + width, top, bottom: top + height };
}
/** 막대 자리를 가장자리까지 늘린 네모. out은 막대에서 늘어선 방향으로, deep은 안쪽으로 더 나간 만큼이다. */
function reachFrom(bar: Bar, side: DockLook["side"], out: number, deep: number): Rect {
  const { innerWidth: W, innerHeight: H } = window;
  return isUpright(side)
    ? area(side === "left" ? 0 : Math.max(0, bar.left - deep), bar.top - out, side === "right" ? W : bar.right + deep, bar.bottom + out)
    : area(bar.left - out, side === "top" ? 0 : bar.top - deep, bar.right + out, side === "bottom" ? H : bar.bottom + deep);
}
const around = (bar: Bar, side: DockLook["side"]) => reachFrom(bar, side, SHADOW, SHADOW);
const reach = (bar: Bar, side: DockLook["side"]) => reachFrom(bar, side, REACH, 9999);
/** 숨었을 때 남는 화면 끝의 띠 */
function strip(bar: Bar, side: DockLook["side"]): Rect {
  const { innerWidth: W, innerHeight: H } = window, all = reachFrom(bar, side, SHADOW, 0);
  if (side === "bottom") return { ...all, y: H - STRIP, height: STRIP };
  if (side === "top") return { ...all, y: 0, height: STRIP };
  return { ...all, x: side === "left" ? 0 : W - STRIP, width: STRIP };
}

/** 작업 영역이 좁으면 아이콘을 줄여, 커진 아이콘까지 창 안에 들어가게 한다. count는 앱과 올려 둔 것의 수다(Relay 단추가 하나 더 있다).
 *  틈 12px × (count + 1), 막대 안쪽 여백·테두리·구분선 27px(구분선이 하나 더 있으면 13px 더), 창 가장자리 16px. 커지는 폭은 흔히 아이콘 크기의 두 배쯤이다. */
const iconSize = (room: number, count: number, look: DockLook, lines: number) =>
  Math.max(24, Math.min(look.size, Math.floor((room - 30 - 13 * lines - 12 * (count + 1)) / (count + 1 + (look.magnify / 100 - 1) * 170 / (look.size + 12)))));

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
  const [windows, setWindows] = useState<AppWindows>({ open: [], minimized: [], focused: null, autoHide: false, stack: null });
  const [look, setLook] = useState(storedLook);
  const [pins, setPins] = useState<DockPin[]>([]);
  const [unread, setUnread] = useState(0);
  const [online, setOnline] = useState(true);
  const [room, setRoom] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [hovered, setHovered] = useState(false);
  /** 포인터가 독바가 받는 자리 안에 있다(막대 아래의 틈까지). */
  const [near, setNear] = useState(false);
  /** 포인터가 화면 끝에 있다. 작업 표시줄이 그 끝에 있으면 독바 창은 그 안쪽에 있어 앱이 알려 준다. */
  const [edge, setEdge] = useState(false);
  /** 화면 밖으로 숨었다. */
  const [tucked, setTucked] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragPin, setDragPin] = useState(false);
  /** 탐색기에서 끌어온 것을 놓을 자리: 폴더(into) 또는 몇 번째(index) */
  const [drop, setDrop] = useState<{ into: string | null; index: number } | null>(null);
  /** 메뉴를 띄운 아이콘. 앱과 올려 둔 것은 그 id, Relay 단추나 빈 곳이면 "relay" */
  const [menu, setMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const mouseX = useMotionValue(Infinity);
  const shaped = useRef(false);
  const wide = hovered || dragging || dragPin || drop !== null || menu !== null || windows.stack !== null;
  const { side } = look, upright = isUpright(side);
  /** 설정에서 뺐거나 폴더에 담은 앱은 줄에 놓지 않는다. */
  const visible = useMemo(() => { const away = new Set<string>([...look.hidden, ...groupedApps(pins)]); return shown.filter((id) => !away.has(id)); }, [shown, look.hidden, pins]);

  useEffect(() => {
    const changed = (event: Event) => {
      const state = (event as CustomEvent<Partial<AppWindows> & { look?: unknown } | null>).detail;
      setWindows({ open: state?.open ?? [], minimized: state?.minimized ?? [], focused: state?.focused ?? null, autoHide: state?.autoHide === true, stack: state?.stack ?? null });
      if (!state?.look) return;
      const next = readLook(state.look);
      setLook((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      storeLook(next);
    };
    const arranged = (event: Event) => setPins(readPins((event as CustomEvent<{ pins?: unknown } | null>).detail?.pins));
    const edged = (event: Event) => setEdge((event as CustomEvent<unknown>).detail === true);
    const closed = () => setMenu(null);
    const resized = () => setRoom({ width: window.innerWidth, height: window.innerHeight });
    // 순서와 테마는 다른 창(통합 화면을 연 브라우저, 설정 앱 창)에서 바꿔도 따라간다.
    const stored = (event: StorageEvent) => {
      if (event.storageArea === localStorage && event.key === DOCK_ORDER_KEY) setOrder(readDockOrder());
      else followLook(event);
    };
    const noMenu = (event: Event) => event.preventDefault();
    const inside = () => setNear(true), outside = () => setNear(false);
    document.addEventListener("pointermove", inside);
    document.documentElement.addEventListener("pointerleave", outside);
    window.addEventListener("relay:dock-windows", changed);
    window.addEventListener("relay:dock-items", arranged);
    window.addEventListener("relay:dock-edge", edged);
    window.addEventListener("relay:dock-menu-closed", closed);
    window.addEventListener("resize", resized);
    window.addEventListener("storage", stored);
    document.addEventListener("contextmenu", noMenu);
    const stop = watchSystemTheme(() => { if (readTheme() === "system") applyTheme("system", false); });
    return () => {
      window.removeEventListener("relay:dock-windows", changed);
      window.removeEventListener("relay:dock-items", arranged);
      window.removeEventListener("relay:dock-edge", edged);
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
  }, [menu, side]);
  useEffect(() => { setHovered(false); setNear(false); }, [side]);
  useEffect(() => { if (menu === null && windows.stack === null && !hovered) mouseX.set(Infinity); }, [menu, windows.stack]);

  // 탐색기나 브라우저에서 끌어온 것. 놓은 파일의 경로는 preload가 앱에 바로 넘기고, 여기서는 놓을 자리만 <html data-dock-drop>에 적는다.
  useEffect(() => {
    const place = (next: { into: string | null; index: number } | null) => {
      const { dataset } = document.documentElement;
      if (next) dataset.dockDrop = `${next.into ?? ""}|${next.index}`; else delete dataset.dockDrop;
      setDrop((now) => (now?.into === next?.into && now?.index === next?.index ? now : next));
    };
    const over = (event: DragEvent) => {
      if (!isOutside(event)) return;
      acceptDrop(event);
      setNear(true);
      const at = upright ? event.clientY : event.clientX;
      mouseX.set(at);
      const spot = (element: Element) => { const rect = element.getBoundingClientRect(); return upright ? { from: rect.top, length: rect.height } : { from: rect.left, length: rect.width }; };
      const items = Array.from(barRef.current?.querySelectorAll<HTMLElement>("[data-dock-pin]") ?? []);
      const folder = items.find((item) => { const { from, length } = spot(item); return item.dataset.dockGroup !== undefined && Math.abs(at - from - length / 2) < length * 0.36; });
      place({ into: folder?.dataset.dockGroup ?? null, index: items.filter((item) => { const { from, length } = spot(item); return from + length / 2 < at; }).length });
    };
    const leave = (event: DragEvent) => { if (event.relatedTarget === null) { place(null); setNear(false); mouseX.set(Infinity); } };
    // preload가 자리를 읽은 뒤에 거둔다.
    const dropped = (event: DragEvent) => { event.preventDefault(); setTimeout(() => { place(null); mouseX.set(Infinity); }, 0); };
    document.addEventListener("dragover", over);
    document.addEventListener("dragleave", leave);
    document.addEventListener("drop", dropped);
    return () => { document.removeEventListener("dragover", over); document.removeEventListener("dragleave", leave); document.removeEventListener("drop", dropped); };
  }, [upright]);

  // 자동 숨김.
  const busy = near || edge || wide;
  useEffect(() => {
    if (!windows.autoHide) { setTucked(false); return; }
    if (busy !== tucked) return;
    const timer = setTimeout(() => setTucked(!busy), busy ? SHOW_AFTER : HIDE_AFTER);
    return () => clearTimeout(timer);
  }, [windows.autoHide, busy, tucked]);

  // 포인터를 받을 자리. 쉴 때의 막대 자리를 재어 두고, 커진 동안에는 그 위와 양옆까지 넓힌다(커지는 내내 다시 재면 창 모양이 떨린다).
  const rest = useRef<Bar | null>(null);
  const wasTucked = useRef(false);
  const slide = SLIDE_MS[look.speed];
  const spot = `${side} ${look.align} ${look.gap}`, restSpot = useRef(spot);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (restSpot.current !== spot) { restSpot.current = spot; rest.current = null; }
    rest.current ??= restOf(bar, look);
    const returning = wasTucked.current;
    wasTucked.current = tucked;
    if (tucked) {
      // 이 자리 밖은 그려지지도 않으므로 다 숨은 뒤에 줄인다.
      const timer = setTimeout(() => tell("shape", [strip(rest.current!, side)]), slide);
      return () => clearTimeout(timer);
    }
    if (wide) { tell("shape", [reach(rest.current, side)]); return; }
    const measure = () => { rest.current = restOf(bar, look); tell("shape", [around(rest.current, side)]); };
    let settled: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(settled); settled = setTimeout(measure, 250); };
    if (!shaped.current || returning) { shaped.current = true; tell("shape", [around(rest.current, side)]); }
    const timer = setTimeout(() => tell("shape", [around(rest.current!, side)]), SETTLE);
    const observer = new ResizeObserver(later);
    observer.observe(bar);
    window.addEventListener("resize", later);
    return () => { clearTimeout(timer); clearTimeout(settled); observer.disconnect(); window.removeEventListener("resize", later); };
  }, [wide, tucked, spot, slide]);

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
      // 사용자가 설치한(공개된) 빌드로 바뀌었을 때만 새로 고친다. 업데이트 확인을 모르는 옛 서버면 그대로 따른다.
      if (isOutdated(health.build)) {
        const answer = await fetch(UPDATE_PATH, { cache: "no-store", signal: AbortSignal.timeout(4000) });
        const server = answer.ok ? (await answer.json() as UpdateView).server : null;
        if (answer.status === 404 || (server?.approved && server.build === health.build)) reloadFor(health.build!);
      }
    } catch { setOnline(false); }
  });

  const reorder = (next: AppId[]) => {
    const full = writeShown(order, next);
    writeDockOrder(full);
    setOrder(full);
  };
  const dropItem = (source: { app: AppId } | { pin: string }, target: HTMLElement | null) => {
    if (!target) return tell("remove", source);
    const { dockGroup, dockItem, dockPin } = target.dataset;
    if (dockGroup) return tell("into", { ...source, group: dockGroup });
    tell("into", { ...source, group: "new", target: dockPin === undefined ? { app: dockItem } : { pin: dockItem } });
  };
  const openMenu = (id: AppId | "relay") => { setMenu(id); tell("menu", { app: id === "relay" ? null : id }); };
  const isOpen = (id: AppId) => windows.open.includes(id);
  const size = iconSize(upright ? room.height : room.width, visible.length + pins.length, look, pins.length ? 2 : 1);
  const { bounce, labels } = look;
  const vars = { "--dock-gap": `${look.gap}px`, "--dock-fill": `${look.fill}%`, "--dock-slide": `${slide}ms` } as CSSProperties;

  // 자리가 바뀌면(side) 막대를 새로 만든다: 커지던 아이콘과 이름표가 옛 방향으로 남지 않게.
  return <nav className="dock" key={side} aria-label="독바" data-side={side} data-align={look.align} data-nodots={look.dots ? undefined : ""} data-tucked={tucked ? "" : undefined}
    data-dropping={drop ? "" : undefined} style={vars} onContextMenu={() => openMenu("relay")}>
    <DockView order={visible} onReorder={reorder} bar={barRef} mouseX={mouseX} size={size} magnify={look.magnify / 100} side={side} labels={labels && drop === null} bounce={bounce}
      held={menu !== null || dragPin || windows.stack !== null} menuFor={menu as AppId | null}
      unread={unread} isOpen={isOpen} active={windows.focused as AppId | null} hasMenu={() => true}
      onLaunch={(id) => tell("activate", { app: id })} onMenu={openMenu} onDragging={setDragging} onDropItem={(app, target) => dropItem({ app }, target)}>
      <DockPins pins={pins} gap={drop && !drop.into ? drop.index : null} into={drop?.into ?? null} size={size} side={side} bounce={bounce} bar={barRef} mouseX={mouseX} openId={windows.stack} menuId={menu}
        onReorder={(ids) => { setPins(ids.flatMap((id) => pins.find((pin) => pin.id === id) ?? [])); tell("arrange", { ids }); }}
        onDropItem={(pin, target) => dropItem({ pin }, target)}
        onOpen={({ id }, target) => { const { x, y, width, height } = target.getBoundingClientRect(); tell("open", { id, rect: { x, y, width, height } }); }}
        onMenu={(id) => { setMenu(id); tell("menu", { pin: id }); }} onDragging={setDragPin} />
      <span className="dock-separator" aria-hidden="true" />
      <DockItem aria-label={online ? "Relay 메뉴" : "Relay 메뉴 (서버와 연결이 끊겼습니다)"} aria-haspopup="menu" data-menu={menu === "relay" ? "" : undefined} onClick={() => openMenu("relay")}>
        <DockLabel>{online ? "Relay" : "Relay · 연결 끊김"}</DockLabel>
        <DockIcon>
          <img className="app-icon" src={relayIcon} alt="" width={size} height={size} draggable={false} decoding="async" />
          {!online && <span className="dock-offline" aria-hidden="true" />}
        </DockIcon>
      </DockItem>
    </DockView>
  </nav>;
}

const pages: Record<string, () => ReactNode> = { "/dock-settings": DockSettingsPage, "/dock-stack": DockStackPage };
const Page = pages[location.pathname] ?? DockWindow;
setupFontSize();
// 독바는 늘 떠 있으므로 작업 상태 알림을 받아 와 앱에 넘긴다(바탕화면 창과 겹치면 한 창만 받는다). 숨은 바탕화면 창을 대신해 받은 편지함도 본다.
bootTaskNotify(true);
if (Page === DockWindow) watchInbox();
createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
