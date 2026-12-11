/* 독바 창의 모양(붙일 가장자리·크기·이름표 …). Windows 앱이 정해 알려 준다(desktop/src/main/dock-look.ts). */

export type DockSide = "bottom" | "top" | "left" | "right";
export type DockAlign = "start" | "center" | "end";
export interface DockLook {
  side: DockSide; align: DockAlign;
  /** 화면 끝과의 사이, 아이콘 크기(px) */
  gap: number; size: number;
  /** 포인터를 올렸을 때의 크기, 바탕의 진하기(%) */
  magnify: number; fill: number;
  labels: boolean; dots: boolean; bounce: boolean;
  speed: "slow" | "normal" | "fast";
  stack: "grid" | "list";
  /** 독바에 놓지 않는 앱 */
  hidden: string[];
}

export const DEFAULT_LOOK: DockLook = { side: "bottom", align: "center", gap: 12, size: 48, magnify: 167, fill: 84, labels: true, dots: true, bounce: true, speed: "normal", stack: "grid", hidden: [] };
export const isUpright = (side: DockSide) => side === "left" || side === "right";
/** 자동 숨김에서 나오고 숨는 시간(ms) */
export const SLIDE_MS: Record<DockLook["speed"], number> = { slow: 560, normal: 340, fast: 190 };

/** 모르는 값은 기본값으로 둔다. */
export function readLook(value: unknown): DockLook {
  const from = (value && typeof value === "object" ? value : {}) as Partial<Record<keyof DockLook, unknown>>;
  const look = { ...DEFAULT_LOOK } as Record<keyof DockLook, unknown>;
  for (const key of Object.keys(DEFAULT_LOOK) as (keyof DockLook)[]) if (from[key] !== undefined && typeof from[key] === typeof DEFAULT_LOOK[key]) look[key] = from[key];
  if (!["bottom", "top", "left", "right"].includes(look.side as string)) look.side = DEFAULT_LOOK.side;
  if (!["start", "center", "end"].includes(look.align as string)) look.align = DEFAULT_LOOK.align;
  if (!Object.hasOwn(SLIDE_MS, look.speed as string)) look.speed = DEFAULT_LOOK.speed;
  if (!Array.isArray(look.hidden)) look.hidden = [];
  return look as unknown as DockLook;
}

/** 마지막에 쓴 모양. 독바 창이 뜨자마자 그 모양으로 그린다(앱이 알려 주기 전에 다른 자리에 잠깐 보이지 않게). */
const KEY = "relay-dock-look";
export function storedLook(): DockLook {
  try { return readLook(JSON.parse(localStorage.getItem(KEY) ?? "null")); } catch { return DEFAULT_LOOK; }
}
export function storeLook(look: DockLook) {
  try { localStorage.setItem(KEY, JSON.stringify(look)); } catch { /* 저장하지 못하면 다음에 기본 모양에서 바뀌어 보인다. */ }
}
