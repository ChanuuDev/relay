import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useGSAP } from "@gsap/react";
import type { MotionValue } from "framer-motion";
import { APPS, APP_IDS, type AppId } from "../../lib/app-config";
import type { DockSide } from "../../lib/dock-look";
import { bounceIcon, fadeDot } from "../../lib/motion";
import { Dock as MagnifyingDock, DockIcon, DockItem, DockLabel } from "../ui/dock";
import { AppIcon } from "./app-icons";
import { useDockReorder } from "./use-dock-reorder";

/** Dock을 그린다. 무엇이 열려 있고 누르면 무엇을 할지는 부르는 쪽이 정한다: 바탕화면의 Dock(dock.tsx)과 독바 창(src/web/dock.tsx). */
export function DockView({ order, onReorder, bar, mouseX, size = 48, magnify = 80 / 48, side = "bottom", labels = true, bounce = true, mobile = false, held = false, menuFor = null, unread, isOpen, active, hasMenu, onLaunch, onMenu, onDragging, onInto, children }: {
  order: AppId[]; onReorder: (order: AppId[]) => void;
  bar: RefObject<HTMLDivElement | null>; mouseX: MotionValue<number>; size?: number;
  /** 포인터를 올렸을 때 커지는 배율. 1이면 커지지 않는다. */
  magnify?: number;
  /** 붙어 있는 화면 가장자리 */
  side?: DockSide;
  /** 이름표를 보일지, 앱을 열 때 아이콘을 튀길지 */
  labels?: boolean; bounce?: boolean;
  /** 모바일 탭바: 커지지 않고, 이름을 아이콘 아래에 늘 보이며, 순서를 바꾸지 않는다. */
  mobile?: boolean;
  /** 메뉴가 떠 있는 동안 Dock은 커진 채 멈추고 이름표를 내린다. */
  held?: boolean; menuFor?: AppId | null;
  unread: number; isOpen: (id: AppId) => boolean; active: AppId | null; hasMenu: (id: AppId) => boolean;
  onLaunch: (id: AppId) => void; onMenu: (id: AppId, target: HTMLElement) => void; onDragging?: (dragging: boolean) => void;
  /** 앱을 폴더([data-dock-group]) 위에 놓았다. */
  onInto?: (id: AppId, group: string) => void;
  /** 앱 아이콘 뒤에 붙는 것 */
  children?: ReactNode;
}) {
  const reorder = useDockReorder({ order, commit: onReorder, bar, mouseX, enabled: !mobile, side, onInto });
  const dragging = reorder.dragging !== null;
  useEffect(() => { onDragging?.(dragging); }, [dragging]);

  // E2 표시점: 새로 켜지는 점만 페이드인.
  const openFlags = APP_IDS.map((id) => (isOpen(id) ? "1" : "0")).join("");
  const wasOpen = useRef(openFlags);
  useGSAP(() => {
    const previous = wasOpen.current;
    wasOpen.current = openFlags;
    if (!bar.current || previous === openFlags) return;
    APP_IDS.forEach((id, index) => {
      if (openFlags[index] === "1" && previous[index] === "0") fadeDot(bar.current!.querySelector(`[data-dock-item="${id}"] .dock-dot`));
    });
  }, { dependencies: [openFlags] });

  // E1 닫힌 창을 열 때만 바운스. 앞으로 가져오기는 조용히.
  const launch = (id: AppId, target: HTMLElement) => {
    if (bounce && !isOpen(id)) bounceIcon(target.querySelector(".app-icon"), side);
    onLaunch(id);
  };

  return <MagnifyingDock className="material-dock" ref={bar} disabled={mobile || magnify <= 1} side={side} labels={labels} baseSize={size} magnification={Math.round(size * magnify)} panelHeight={mobile ? 64 : size + 16}
    mouseX={mouseX} dragging={dragging || held}>
    {reorder.order.map((id) =>
      <DockItem key={id} aria-label={APPS[id].title} data-dock-item={id} {...reorder.bind(id)}
        data-open={isOpen(id) ? "" : undefined} data-active={active === id ? "" : undefined}
        data-dragging={reorder.dragging === id ? "" : undefined} data-menu={menuFor === id ? "" : undefined}
        aria-haspopup={hasMenu(id) ? "menu" : undefined}
        onClick={(event) => launch(id, event.currentTarget)}
        onContextMenu={hasMenu(id) ? (event) => { event.preventDefault(); event.stopPropagation(); onMenu(id, event.currentTarget); } : undefined}>
        {!mobile && <DockLabel>{APPS[id].title}</DockLabel>}
        <DockIcon>
          <AppIcon app={id} size={size} />
          {id === "blueprint" && unread > 0 && (
            <span className="dock-badge" aria-label={`안 읽은 봇 응답 ${unread}건`}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </DockIcon>
        {mobile ? <span className="dock-label">{APPS[id].title}</span> : <span className="dock-dot" />}
      </DockItem>)}
    {children}
  </MagnifyingDock>;
}
