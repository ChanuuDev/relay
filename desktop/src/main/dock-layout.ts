import type { Rectangle, Size } from "electron";
import { isPopoutApp, type PopoutApp, type PopoutHint } from "./popout";

/* 독바 창의 자리와 모양을 셈하는 곳. 화면이 보낸 값은 믿지 않고 여기서 거른다. */

/** 독바에 놓인 앱 하나. 목록·이름·크기는 화면이 정해 알려 준다(src/web/lib/popout.ts의 popoutInfo). */
export interface DockApp extends PopoutHint { id: PopoutApp; title: string }

/** 아래 여백 12 + 막대 안쪽 7 + 커진 아이콘 80 + 이름표 34 + 그림자 15 */
const HEIGHT = 148;
const MAX_APPS = 32;

/** 앱이 count개인 독바의 자리: 작업 영역 아래 가운데. 아이콘이 커져도 넘치지 않게 막대보다 넉넉히 잡는다.
 *  화면을 확대해 두었으면(zoom) 독바도 그만큼 커진다. */
export function dockBounds(count: number, area: Rectangle, zoom = 1): Rectangle {
  const width = Math.min(area.width, Math.round((60 * count + 240) * zoom)), height = Math.min(area.height, Math.round(HEIGHT * zoom));
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + area.height - height, width, height };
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
