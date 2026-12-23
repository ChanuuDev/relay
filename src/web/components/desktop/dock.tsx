import { useEffect, useRef, useState } from "react";
import { useMotionValue } from "framer-motion";
import type { AppId } from "../../lib/app-config";
import { useBlueprints } from "../../lib/blueprint";
import { useDesktop } from "../../lib/desktop-store";
import { bounceIcon } from "../../lib/motion";
import { canPopOut, type PopoutApp } from "../../lib/popout";
import { popOut } from "../../lib/popout-open";
import { DockView } from "./dock-view";
import { DesktopMenu, type MenuEntry } from "./menu";

/** 별도 창으로 띄울 수 있는 앱만 Dock 우클릭 메뉴를 연다. 메뉴는 아이콘 위 가운데에 연다(최소 폭 200px, 항목 26px, 위아래 여백 8px). */
const MENU_WIDTH = 200;
const menuHeight = (count: number) => count * 26 + 8;
type DockMenu = { id: PopoutApp; left: number; top: number };
/** 아이콘 위 가운데 자리. */
const menuAt = (target: HTMLElement, count: number) => {
  const rect = target.getBoundingClientRect();
  return { left: Math.round(rect.left + rect.width / 2 - MENU_WIDTH / 2), top: Math.round(rect.top - menuHeight(count) - 10) };
};

export function Dock() {
  const windows = useDesktop((state) => state.windows);
  const closing = useDesktop((state) => state.closing);
  const focused = useDesktop((state) => state.focused);
  const mobile = useDesktop((state) => state.mobile);
  const focus = useDesktop((state) => state.focus);
  const dockOrder = useDesktop((state) => state.dockOrder);
  const setDockOrder = useDesktop((state) => state.setDockOrder);
  const inboxUnread = useBlueprints((state) => state.inboxUnread);
  const barRef = useRef<HTMLDivElement>(null);
  const mouseX = useMotionValue(Infinity);
  const [menu, setMenu] = useState<DockMenu | null>(null);
  const [menuLeaving, setMenuLeaving] = useState(false);
  // 항목을 고르면 그 동작이 초점을 정하므로, 메뉴가 닫힐 때 아이콘으로 되돌리지 않는다.
  const chose = useRef(false);

  const isOpen = (id: AppId) => windows[id].open && !closing[id];
  const itemOf = (id: AppId) => barRef.current?.querySelector<HTMLElement>(`[data-dock-item="${id}"]`) ?? null;

  // 우클릭(또는 메뉴 키·Shift+F10): 바탕화면 안에서 열기와 별도 창으로 열기를 고른다. 메뉴가 떠 있는 동안 Dock은 커진 채 멈추고 이름표를 내린다.
  const menuEntries = (id: PopoutApp): MenuEntry[] => [
    { kind: "item", id: "open", label: "Relay 안에서 열기", onSelect: () => {
      chose.current = true;
      if (!isOpen(id)) bounceIcon(itemOf(id)?.querySelector(".app-icon") ?? null);
      focus(id);
    } },
    { kind: "item", id: "popout", label: "새 창으로 열기", onSelect: () => { chose.current = true; popOut(id); } },
  ];
  const openMenu = (id: AppId, target: HTMLElement) => {
    if (!canPopOut(id)) return;
    chose.current = false;
    setMenuLeaving(false);
    setMenu({ id, ...menuAt(target, menuEntries(id).length) });
  };
  // 마우스가 막 올라와 아이콘이 아직 커지는 중에 우클릭하면, 다 커진 아이콘이 메뉴 아래를 덮는다.
  // 메뉴가 떠 있는 동안 Dock은 그 크기로 멈추므로, 아이콘이 멈출 때까지 몇 프레임 따라가 바로 위에 둔다.
  const menuId = menu && !menuLeaving ? menu.id : null;
  useEffect(() => {
    if (!menuId) return;
    let frame = 0, still = 0, count = 0, last = "";
    const follow = () => {
      const target = itemOf(menuId);
      if (!target) return;
      const next = menuAt(target, menuEntries(menuId).length);
      const key = `${next.left},${next.top}`;
      still = key === last ? still + 1 : 0;
      last = key;
      setMenu((current) => (!current || current.id !== menuId || (current.left === next.left && current.top === next.top) ? current : { ...current, ...next }));
      // 멈춘 채 여섯 프레임이 지나거나 1초가 지나면 그만둔다.
      if (still < 6 && ++count < 60) frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
    // menuEntries·itemOf는 렌더마다 새로 만들어지지만 메뉴 하나가 떠 있는 동안 결과는 같다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuId]);
  const closeMenu = (returnFocus: boolean) => {
    if (!menu || menuLeaving) return;
    setMenuLeaving(true);
    if (returnFocus && !chose.current) itemOf(menu.id)?.focus({ preventScroll: true });
  };
  const menuExited = () => { setMenu(null); setMenuLeaving(false); mouseX.set(Infinity); };

  return <nav className="dock" aria-label="Dock">
    <DockView order={windows.sketch.open ? [...dockOrder, "sketch"] : dockOrder} onReorder={(order) => setDockOrder(order.filter((id) => id !== "sketch"))} bar={barRef} mouseX={mouseX} size={mobile ? 32 : 48} mobile={mobile} held={menu !== null} menuFor={menuId}
      unread={inboxUnread} isOpen={isOpen} active={focused} hasMenu={(id) => canPopOut(id) && !mobile} onLaunch={focus} onMenu={openMenu} />
    {menu && <DesktopMenu items={menuEntries(menu.id)} position={{ left: menu.left, top: menu.top }} leaving={menuLeaving} onClose={closeMenu} onExited={menuExited} className="dock-menu" />}
  </nav>;
}
