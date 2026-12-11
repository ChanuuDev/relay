import type { Point, Rectangle, Size } from "electron";
import type { DockSettings, DockSide } from "../shared/types";
import { DOCK_DEFAULTS } from "./dock-look";
import { isPopoutApp, type PopoutApp, type PopoutHint } from "./popout";

/* 독바 창과 펼친 폴더의 자리와 모양을 셈하는 곳. 화면이 보낸 값은 믿지 않고 여기서 거른다. */

/** 독바에 놓인 앱 하나. 목록·이름·크기는 화면이 정해 알려 준다(src/web/lib/popout.ts의 popoutInfo). */
export interface DockApp extends PopoutHint { id: PopoutApp; title: string }

/** 막대 안쪽 여백, 막대 위의 그림자, 아이콘 위의 이름표(세로 독바에서는 옆으로 뻗는 이름표) */
const PADDING = 7, SHADOW = 15, LABEL = 34, SIDE_LABEL = 190;
const MAX_APPS = 32;

export type DockPlace = Pick<Required<DockSettings>, "side" | "align" | "gap" | "size" | "magnify">;
export const isUpright = (side: DockSide) => side === "left" || side === "right";

/** 아이콘이 count개(Relay 단추 빼고)인 독바 창의 자리: 작업 영역에서 정한 가장자리에 붙인다. 처음에는 아래 가운데다.
 *  아이콘이 커져도 넘치지 않게 막대보다 넉넉히 잡고, 화면을 확대해 두었으면(zoom) 그만큼 키운다. */
export function dockBounds(count: number, area: Rectangle, zoom = 1, place: DockPlace = DOCK_DEFAULTS): Rectangle {
  const { side, align, gap, size } = place, upright = isUpright(side);
  const icon = Math.round(size * place.magnify / 100), pitch = size + 12;
  const long = pitch * (count + 1) + 100 + Math.round((icon - size) * 150 / pitch), thick = gap + PADDING + icon + (upright ? SIDE_LABEL : LABEL) + SHADOW;
  const width = Math.min(area.width, Math.round((upright ? thick : long) * zoom)), height = Math.min(area.height, Math.round((upright ? long : thick) * zoom));
  const along = (start: number, room: number, length: number) => (align === "start" ? start : align === "end" ? start + room - length : Math.round(start + (room - length) / 2));
  return {
    x: upright ? (side === "left" ? area.x : area.x + area.width - width) : along(area.x, area.width, width),
    y: upright ? along(area.y, area.height, height) : side === "top" ? area.y : area.y + area.height - height,
    width, height,
  };
}

/** 자동으로 숨은 독바를 부르는 자리에 포인터가 있는지: 독바가 있는 쪽 화면의 맨 끝. 작업 표시줄이 그 끝에 있어도 된다.
 *  이미 불렀으면(called) 그 끝에서 작업 표시줄을 지나 독바로 올라오는 길에서도 참이다. */
export function atDockEdge(point: Point, dock: Rectangle, display: Rectangle, side: DockSide, called = false): boolean {
  const upright = isUpright(side);
  const along = upright ? point.y >= dock.y && point.y < dock.y + dock.height : point.x >= dock.x && point.x < dock.x + dock.width;
  const inside = point.x >= display.x && point.x < display.x + display.width && point.y >= display.y && point.y < display.y + display.height;
  if (!along || !inside) return false;
  const fromEdge = { bottom: display.y + display.height - 1 - point.y, top: point.y - display.y, left: point.x - display.x, right: display.x + display.width - 1 - point.x }[side];
  const corridor = { bottom: display.y + display.height - dock.y - dock.height, top: dock.y - display.y, left: dock.x - display.x, right: display.x + display.width - dock.x - dock.width }[side];
  return fromEdge <= 1 || (called && fromEdge <= corridor + 4);
}

/** 펼친 폴더를 띄울 자리: 아이콘(anchor) 옆, 독바의 안쪽. 작업 영역을 넘지 않게 한다. */
export function stackBounds(anchor: Rectangle, size: Size, area: Rectangle, side: DockSide, gap = 8): Rectangle {
  const width = Math.min(size.width, area.width), height = Math.min(size.height, area.height);
  const middleX = anchor.x + (anchor.width - width) / 2, middleY = anchor.y + (anchor.height - height) / 2;
  const x = side === "left" ? anchor.x + anchor.width + gap : side === "right" ? anchor.x - width - gap : middleX;
  const y = side === "bottom" ? anchor.y - height - gap : side === "top" ? anchor.y + anchor.height + gap : middleY;
  const within = (value: number, start: number, room: number, length: number) => Math.round(Math.max(start, Math.min(start + room - length, value)));
  return { x: within(x, area.x, area.width, width), y: within(y, area.y, area.height, height), width, height };
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 화면이 알린, 포인터를 받을 네모들(화면 px). 창 안으로 자르고 빈 것은 버린다. 남는 것이 없으면 빈 목록이다. */
export function dockShape(value: unknown, size: Size, zoom = 1): Rectangle[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 2).flatMap((part: Partial<Record<keyof Rectangle, unknown>> | null) => {
    if (!part || !finite(part.x) || !finite(part.y) || !finite(part.width) || !finite(part.height)) return [];
    const left = Math.max(0, Math.floor(part.x * zoom)), top = Math.max(0, Math.floor(part.y * zoom));
    const right = Math.min(size.width, Math.ceil((part.x + part.width) * zoom)), bottom = Math.min(size.height, Math.ceil((part.y + part.height) * zoom));
    return right > left && bottom > top ? [{ x: left, y: top, width: right - left, height: bottom - top }] : [];
  });
}

/** 화면이 알린 앱 목록. 모르는 꼴은 버리고 같은 앱은 하나만 남긴다. */
export function dockApps(value: unknown): DockApp[] {
  if (!Array.isArray(value)) return [];
  const apps = new Map<PopoutApp, DockApp>();
  const within = (size: unknown, low: number, high: number) => (finite(size) ? Math.round(Math.min(high, Math.max(low, size))) : undefined);
  const pick = (width: number | undefined, height: number | undefined): Partial<Size> => ({ ...(width ? { width } : {}), ...(height ? { height } : {}) });
  for (const part of value.slice(0, MAX_APPS) as (Record<string, unknown> | null)[]) {
    if (!part || !isPopoutApp(part.id) || apps.has(part.id)) continue;
    const title = typeof part.title === "string" ? part.title.trim().slice(0, 40) : "";
    apps.set(part.id, { id: part.id, title: title || part.id,
      bounds: pick(within(part.width, 200, 8000), within(part.height, 150, 8000)), min: pick(within(part.minWidth, 200, 1600), within(part.minHeight, 150, 1200)) });
  }
  return [...apps.values()];
}

/** 화면을 확대한 비율. 이상한 값이면 1이다. */
export const dockZoom = (value: unknown) => (finite(value) && value >= 0.5 && value <= 3 ? value : 1);
