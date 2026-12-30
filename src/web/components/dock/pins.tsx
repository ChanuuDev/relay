import { useEffect, type ReactNode, type RefObject } from "react";
import type { MotionValue } from "framer-motion";
import { File, Folder } from "lucide-react";
import { appIcon, APPS, APP_IDS, type AppId } from "../../lib/app-config";
import type { DockSide } from "../../lib/dock-look";
import { iconUrl, type DockPin } from "../../lib/dock-pins";
import { bounceIcon } from "../../lib/motion";
import { useDockReorder } from "../desktop/use-dock-reorder";
import { DockIcon, DockItem, DockLabel } from "../ui/dock";

const isApp = (id: string): id is AppId => (APP_IDS as string[]).includes(id);
/** 올려 둔 것의 이름 */
export const pinName = (pin: DockPin) => (pin.kind === "app" ? (isApp(pin.app) ? APPS[pin.app].title : pin.app) : pin.name);
/** 앱 아이콘의 주소. 이 화면이 모르는 앱이면 null */
export const appIconOf = (id: string) => (isApp(id) ? appIcon(id) : null);

/** 올려 둔 것의 그림. 파일의 아이콘을 아직 받지 못했으면 종류만 보인다. */
export function PinIcon({ pin, className = "app-icon" }: { pin: DockPin; className?: string }) {
  if (pin.kind === "group") return <span className={`dock-folder ${className}`}>{pin.items.slice(0, 4).map((leaf) => <Face key={leaf.id} leaf={leaf} />)}</span>;
  return <Face leaf={pin} className={className} />;
}
function Face({ leaf, className }: { leaf: DockPin; className?: string }): ReactNode {
  if (leaf.kind === "group") return <span className="dock-blank"><Folder aria-hidden="true" /></span>;
  const url = leaf.kind === "app" ? appIconOf(leaf.app) : leaf.icon ? iconUrl(leaf.icon) : null;
  if (url) return <img className={className} src={url} alt="" draggable={false} decoding="async" />;
  return <span className={`dock-blank ${className ?? ""}`}>{leaf.kind === "folder" ? <Folder aria-hidden="true" /> : <File aria-hidden="true" />}</span>;
}

/** 독바에 올려 둔 바로 가기와 폴더. 앱 아이콘과 같은 막대 안에서 저희끼리 순서를 바꾼다. */
export function DockPins({ pins, gap, into, size, side, bounce, bar, mouseX, openId, menuId, onReorder, onDropItem, onOpen, onMenu, onDragging }: {
  pins: DockPin[];
  /** 탐색기에서 끌어온 것이 들어갈 자리. 없으면 null */
  gap: number | null;
  /** 탐색기에서 끌어온 것이 담길 폴더 */
  into: string | null;
  size: number; side: DockSide; bounce: boolean;
  bar: RefObject<HTMLDivElement | null>; mouseX: MotionValue<number>;
  /** 펼쳐 둔 폴더, 메뉴를 띄운 것 */
  openId: string | null; menuId: string | null;
  onReorder: (ids: string[]) => void; onDropItem: (id: string, target: HTMLElement | null) => void;
  onOpen: (pin: DockPin, target: HTMLElement) => void; onMenu: (id: string) => void; onDragging: (dragging: boolean) => void;
}) {
  const reorder = useDockReorder({ order: pins.map(({ id }) => id), commit: onReorder, bar, mouseX, enabled: true, side, onDropItem });
  const dragging = reorder.dragging !== null;
  useEffect(() => { onDragging(dragging); }, [dragging]);
  const slots: ReactNode[] = reorder.order.flatMap((id) => {
    const pin = pins.find((item) => item.id === id);
    if (!pin) return [];
    const name = pinName(pin), folder = pin.kind === "group" || pin.kind === "folder";
    return [<DockItem key={id} aria-label={name} data-dock-item={id} data-dock-pin="" {...reorder.bind(id)} data-dock-group={pin.kind === "group" ? id : undefined}
      data-dragging={reorder.dragging === id ? "" : undefined} data-menu={menuId === id ? "" : undefined} data-unfolded={openId === id ? "" : undefined} data-into={into === id ? "" : undefined}
      aria-haspopup={folder ? "dialog" : "menu"} aria-expanded={folder ? openId === id : undefined}
      onClick={(event) => {
        const target = event.currentTarget;
        if (!folder && bounce) bounceIcon(target.querySelector(".app-icon"), side);
        onOpen(pin, target.querySelector<HTMLElement>(".dock-icon") ?? target);
      }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(id); }}>
      <DockLabel>{name}</DockLabel>
      <DockIcon><PinIcon pin={pin} /></DockIcon>
    </DockItem>];
  });
  if (gap !== null) slots.splice(Math.max(0, Math.min(slots.length, gap)), 0, <span key="dock-gap" className="dock-gap" style={{ width: size, height: size }} aria-hidden="true" />);
  if (!slots.length) return null;
  return <>
    <span className="dock-separator" aria-hidden="true" />
    {slots}
  </>;
}
