import { useState } from "react";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";

/** 대화 목록, 말풍선, 첨부에서 공통으로 쓰는 우클릭 메뉴. */
export function ChatContextMenu({ items, position, anchor, close }: {
  items: MenuEntry[]; position: { left: number; top: number }; anchor: HTMLElement; close: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const height = items.reduce((sum, item) => sum + (item.kind === "separator" ? 9 : 26), 14);
  const top = Math.max(4, Math.min(position.top, window.innerHeight - height));
  return <DesktopMenu contextMenu items={items} className="chat-link-menu" leaving={leaving} onExited={close}
    position={{ left: position.left, top }} onClose={(restore) => {
      setLeaving(true);
      if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
    }} />;
}
