import type { DockGroup, DockLeaf, DockPin } from "../shared/types";
import { isPopoutApp } from "./popout";

/* 독바에 올려 둔 것(바로 가기·PC 폴더·폴더)을 다루는 순수 함수. 파일과 아이콘은 dock-shelf.ts가 다룬다.
   폴더(group)는 앱과 바로 가기를 담고, 폴더 안에는 폴더를 넣지 않는다. 앱은 폴더에 담긴 동안만 여기에 있고 꺼내면 제자리(앱 아이콘 줄)로 돌아간다. */

const MAX_PINS = 40, MAX_IN_GROUP = 60;
const ID = /^[\w-]{1,64}$/;

const readName = (value: unknown, fallback: string) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 60) : "") || fallback;

function readLeaf(value: unknown): DockLeaf | null {
  const leaf = value as Partial<Record<"id" | "kind" | "app" | "name" | "path", unknown>> | null;
  if (!leaf || typeof leaf !== "object" || typeof leaf.id !== "string" || !ID.test(leaf.id)) return null;
  if (leaf.kind === "app") return isPopoutApp(leaf.app) ? { id: leaf.id, kind: "app", app: leaf.app } : null;
  if ((leaf.kind === "file" || leaf.kind === "folder") && typeof leaf.path === "string" && leaf.path.trim()) return { id: leaf.id, kind: leaf.kind, name: readName(leaf.name, "이름 없음"), path: leaf.path };
  return null;
}

/** 저장해 둔 목록을 읽는다. 모르는 꼴과 겹친 것은 버린다. */
export function readPins(value: unknown): DockPin[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>(), apps = new Set<string>();
  const fresh = (leaf: DockLeaf) => {
    if (ids.has(leaf.id) || (leaf.kind === "app" && apps.has(leaf.app))) return false;
    ids.add(leaf.id);
    if (leaf.kind === "app") apps.add(leaf.app);
    return true;
  };
  return value.slice(0, MAX_PINS).flatMap((part: Record<string, unknown> | null): DockPin[] => {
    if (part?.kind === "group" && typeof part.id === "string" && ID.test(part.id) && !ids.has(part.id)) {
      ids.add(part.id);
      const items = (Array.isArray(part.items) ? part.items.slice(0, MAX_IN_GROUP) : []).map(readLeaf).filter((leaf): leaf is DockLeaf => leaf !== null && fresh(leaf));
      return [{ id: part.id, kind: "group", name: readName(part.name, "폴더"), items }];
    }
    const leaf = readLeaf(part);
    // 앱은 폴더 안에서만 산다.
    return leaf && leaf.kind !== "app" && fresh(leaf) ? [leaf] : [];
  });
}

export const groupsOf = (pins: readonly DockPin[]) => pins.filter((pin): pin is DockGroup => pin.kind === "group");
/** 폴더에 담긴 앱 */
export const groupedApps = (pins: readonly DockPin[]) => groupsOf(pins).flatMap((group) => group.items.flatMap((leaf) => (leaf.kind === "app" ? [leaf.app] : [])));

/** id로 찾는다. 폴더 안까지 본다. */
export function findPin(pins: readonly DockPin[], id: string): DockPin | null {
  for (const pin of pins) {
    if (pin.id === id) return pin;
    const inner = pin.kind === "group" ? pin.items.find((leaf) => leaf.id === id) : undefined;
    if (inner) return inner;
  }
  return null;
}

/** 뺀다. 폴더를 빼면 안에 든 것도 함께 빠진다. */
export const dropPin = (pins: readonly DockPin[], id: string): DockPin[] =>
  pins.filter((pin) => pin.id !== id).map((pin) => (pin.kind === "group" ? { ...pin, items: pin.items.filter((leaf) => leaf.id !== id) } : pin));

/** 올린다. into가 있으면 그 폴더에, 없으면 index 자리(없으면 맨 뒤)에 놓는다. 이미 있던 것이면 그 자리로 옮긴다.
 *  자리가 없거나 넣을 수 없으면 그대로 둔다. */
export function placePin(pins: readonly DockPin[], pin: DockPin, at: { into?: string | null; index?: number | null } = {}): DockPin[] {
  const before = pins.findIndex((other) => other.id === pin.id);
  const rest = dropPin(pins, pin.id);
  if (at.into) {
    const group = groupsOf(rest).find(({ id }) => id === at.into);
    if (!group || pin.kind === "group" || group.items.length >= MAX_IN_GROUP) return [...pins];
    return rest.map((other) => (other === group ? { ...group, items: [...group.items, pin] } : other));
  }
  if (pin.kind === "app") return rest;
  if (rest.length >= MAX_PINS) return [...pins];
  // 앞에서 빠져나온 만큼 자리가 당겨진다.
  const wanted = at.index ?? rest.length, index = Math.max(0, Math.min(rest.length, before >= 0 && before < wanted ? wanted - 1 : wanted));
  return [...rest.slice(0, index), pin, ...rest.slice(index)];
}

/** 앱을 폴더에 담는다. */
export function placeApp(pins: readonly DockPin[], app: string, id: string, into: string): DockPin[] {
  if (!isPopoutApp(app)) return [...pins];
  const existing = groupsOf(pins).flatMap((group) => group.items).find((leaf) => leaf.kind === "app" && leaf.app === app);
  return placePin(pins, existing ?? { id, kind: "app", app }, { into });
}

/** 맨 바깥의 순서를 바꾼다. 목록에 없는 것은 뒤에 남는다. */
export function orderPins(pins: readonly DockPin[], ids: readonly unknown[]): DockPin[] {
  const left = new Map(pins.map((pin) => [pin.id, pin] as const));
  const ordered = ids.flatMap((id) => { const pin = typeof id === "string" ? left.get(id) : undefined; if (!pin) return []; left.delete(pin.id); return [pin]; });
  return [...ordered, ...left.values()];
}

export function renamePin(pins: readonly DockPin[], id: string, name: unknown): DockPin[] {
  const renamed = <T extends DockPin>(pin: T): T => (pin.id === id && pin.kind !== "app" ? { ...pin, name: readName(name, pin.name) } : pin);
  return pins.map((pin) => (pin.kind === "group" ? { ...renamed(pin), items: pin.items.map(renamed) } : renamed(pin)));
}

/** 폴더를 푼다. 든 것은 폴더가 있던 자리에 늘어놓고, 앱은 제자리로 돌아간다. */
export const ungroup = (pins: readonly DockPin[], id: string): DockPin[] =>
  pins.flatMap((pin): DockPin[] => (pin.id === id && pin.kind === "group" ? pin.items.filter((leaf) => leaf.kind !== "app") : [pin])).slice(0, MAX_PINS);

/** 같은 파일이나 폴더가 이미 그곳(맨 바깥 또는 그 폴더)에 있으면 그것 */
export function samePath(pins: readonly DockPin[], path: string, into?: string | null): DockLeaf | null {
  const place = into ? groupsOf(pins).find(({ id }) => id === into)?.items ?? [] : pins;
  const lower = path.toLowerCase();
  return (place as readonly DockPin[]).find((pin): pin is Exclude<DockLeaf, { kind: "app" }> => (pin.kind === "file" || pin.kind === "folder") && pin.path.toLowerCase() === lower) ?? null;
}
