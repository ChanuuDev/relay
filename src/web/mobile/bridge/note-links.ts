import { wikiTargets } from "../../lib/note-graph";
import { labelOf, type Item, type Items } from "../../lib/notes";

/* 메모 하나와 바로 이어진 메모: 이 메모가 가리킨 것과 이 메모를 가리킨 것. 지식 그래프(lib/note-graph.ts)의 link와 같은 규칙(`[[제목]]`과 적어 둔 ID)이지만,
   패널을 열 때마다 그래프 전체를 만들지 않도록 이 메모에 닿는 것만 센다. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const key = (name: string) => name.normalize("NFC").replace(/\s+/g, " ").trim().toLocaleLowerCase("ko-KR");

export function linkedNotes(items: Items, id: string): { to: Item[]; from: Item[] } {
  const links = noteLinksFor(items, [id]).get(id);
  return links ?? { to: [], from: [] };
}

/** 홈 카드가 여러 장이어도 전체 본문과 역링크는 한 번만 읽는다. */
export function noteLinksFor(items: Items, ids: string[]) {
  const links = new Map<string, { to: Item[]; from: Item[] }>();
  for (const id of ids) if (items[id]) links.set(id, { to: [], from: [] });
  if (!links.size) return links;
  const all = Object.values(items);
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
  for (const item of all) {
    for (const target of targets(item)) {
      if (items[target]) links.get(item.id)?.to.push(items[target]!);
      links.get(target)?.from.push(item);
    }
  }
  for (const link of links.values()) {
    const outgoing = new Set(link.to.map((item) => item.id));
    link.from = link.from.filter((item) => !outgoing.has(item.id));
  }
  return links;
}
