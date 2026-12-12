import { wikiTargets } from "../../lib/note-graph";
import { labelOf, type Item, type Items } from "../../lib/notes";

/* 메모 하나와 바로 이어진 메모: 이 메모가 가리킨 것과 이 메모를 가리킨 것. 지식 그래프(lib/note-graph.ts)의 link와 같은 규칙(`[[제목]]`과 적어 둔 ID)이지만,
   패널을 열 때마다 그래프 전체를 만들지 않도록 이 메모에 닿는 것만 센다. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const key = (name: string) => name.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("ko-KR");

export function linkedNotes(items: Items, id: string): { to: Item[]; from: Item[] } {
  const all = Object.values(items), self = items[id];
  if (!self) return { to: [], from: [] };
  const names = new Map<string, string>();
  for (const kind of ["note", "folder"] as const) for (const item of all) {
    if (item.kind !== kind) continue;
    for (const name of [item.kind === "note" ? item.title : item.name, labelOf(item)]) { const at = key(name); if (at && !names.has(at)) names.set(at, item.id); }
  }
  const targets = (item: Item): Set<string> => {
    const found = new Set<string>();
    if (item.kind !== "note") return found;
    if (!item.file) for (const name of wikiTargets(item.body)) { const at = names.get(key(name)); if (at) found.add(at); }
    for (const match of item.body.matchAll(UUID)) { const at = items[match[0]] ? match[0] : match[0].toLowerCase(); if (items[at]) found.add(at); }
    found.delete(item.id);
    return found;
  };
  const to = [...targets(self)].flatMap((at) => items[at] ?? []);
  return { to, from: all.filter((item) => item.id !== id && targets(item).has(id) && !to.some((other) => other.id === item.id)) };
}
