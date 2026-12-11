import { chatMentionText, chatMentionTokens, type ChatCommand, type ChatCommandKind, type ChatFileHit, type ChatTrigger } from "@relay/core";
import type { Listing, Places } from "./files";

/* 채팅 입력창의 `/`·`@` 팝오버가 쓰는 셈. 화면과 서버에 기대지 않아 따로 시험한다. */

export const COMMAND_LABELS: Record<ChatCommandKind, string> = { skill: "스킬", mcp: "MCP", command: "명령" };

/** 글자가 차례로 들어 있는지(`cr` → `code-review`). 흩어진 정도를 돌려주고, 들어 있지 않으면 null이다. */
function scattered(query: string, target: string): number | null {
  let at = -1; let first = -1;
  for (const char of query) { at = target.indexOf(char, at + 1); if (at < 0) return null; if (first < 0) first = at; }
  return at - first + 1 - query.length;
}

/** 이름이 얼마나 잘 맞는지. 작을수록 잘 맞고, 맞지 않으면 null이다. */
function nameScore(query: string, name: string): number | null {
  if (name === query) return 0;
  // `플러그인:스킬`과 `mcp:서버`는 뒤의 이름만 쳐도 맞는다.
  const own = name.slice(name.indexOf(":") + 1);
  if (own === query) return 1;
  if (name.startsWith(query)) return 2 + name.length / 100;
  if (own.startsWith(query)) return 3 + own.length / 100;
  const at = name.indexOf(query);
  if (at > 0) return (/[-_.:]/.test(name[at - 1]!) ? 5 : 8) + name.length / 100;
  if (query.length < 2) return null;
  const spread = scattered(query, name);
  return spread === null || spread > query.length * 4 ? null : 12 + spread / 4;
}

export function commandScore(query: string, item: ChatCommand): number | null {
  const low = query.toLowerCase();
  if (!low) return 0;
  const scores = [item.name, ...(item.aliases ?? [])].map((name) => nameScore(low, name.toLowerCase())).filter((score): score is number => score !== null);
  if (scores.length) return Math.min(...scores) + (item.off ? 0.5 : 0);
  // 이름으로 찾지 못하면 설명에서 찾는다. 짧은 글자는 어디에나 들어 있어 찾지 않는다.
  return low.length >= 2 && item.description.toLowerCase().includes(low) ? 30 : null;
}

export type CommandSection = { id: string; title: string; items: ChatCommand[] };
const RECENT = 4;

/**
 * 팝오버에 보일 목록. 아무것도 치지 않았으면 최근에 쓴 것과 종류별로 나누고, 치는 중이면 잘 맞는 순서로 한 줄로 세운다.
 * filter는 종류 고르기(전체면 null)다.
 */
export function commandSections(items: readonly ChatCommand[], query: string, filter: ChatCommandKind | null, recent: readonly string[]): CommandSection[] {
  const shown = filter ? items.filter((item) => item.kind === filter) : items;
  if (query) {
    const found = shown.flatMap((item) => { const score = commandScore(query, item); return score === null ? [] : [{ item, score }]; }).sort((a, b) => a.score - b.score).map(({ item }) => item);
    return found.length ? [{ id: "found", title: "", items: found }] : [];
  }
  const lately = filter ? [] : recent.map((name) => shown.find((item) => item.name === name && !item.off)).filter((item): item is ChatCommand => item !== undefined).slice(0, RECENT);
  const rest = shown.filter((item) => !lately.includes(item));
  return [
    ...(lately.length ? [{ id: "recent", title: "최근에 쓴 것", items: lately }] : []),
    ...(["skill", "mcp", "command"] as const).map((kind) => ({ id: kind, title: kind === "mcp" ? "MCP 서버" : COMMAND_LABELS[kind], items: rest.filter((item) => item.kind === kind) })).filter((section) => section.items.length > 0),
  ];
}

/** 토막을 고른 것으로 바꾼다. 뒤에 공백을 두고 캐럿을 그 뒤에 놓는다. */
export function insertToken(text: string, trigger: Pick<ChatTrigger, "start" | "end">, token: string, space = true): { text: string; caret: number } {
  const after = text.slice(trigger.end);
  const gap = space && !/^\s/.test(after) ? " " : "";
  const caret = trigger.start + token.length + (space ? 1 : 0);
  return { text: `${text.slice(0, trigger.start)}${token}${gap}${after}`, caret };
}

export const commandToken = (item: Pick<ChatCommand, "name">) => `/${item.name}`;
export const fileToken = (hit: Pick<ChatFileHit, "at">) => chatMentionText(hit.at);
/** 폴더 안으로 들어갈 때의 글. 공백이 든 이름이면 따옴표를 열어 둔다. */
export const folderToken = (hit: Pick<ChatFileHit, "at">) => { const at = `${hit.at.replace(/\/+$/, "")}/`; return chatMentionText(at).startsWith("@\"") ? `@"${at}` : `@${at}`; };

/** 글에서 그 파일의 토막을 지운다(첨부 칩을 뺐을 때). 앞뒤 공백이 겹치지 않게 한다. */
export function withoutMention(text: string, at: string): string {
  let result = text;
  for (const token of chatMentionTokens(text).filter((entry) => entry.value === at).reverse()) {
    const before = result.slice(0, token.start);
    const after = result.slice(token.end);
    result = before === "" || /\s$/.test(before) ? before + after.replace(/^ /, "") : before + after;
  }
  return result;
}

const slashed = (value: string) => value.replaceAll("\\", "/");

/** `@`에 친 것이 절대 경로면 볼 폴더와 거를 글자. 아니면 null이다. home은 `~`가 가리키는 폴더다. */
export function absoluteQuery(query: string, home: string | null): { folder: string; filter: string } | null {
  let target = slashed(query);
  if (target === "~" || target.startsWith("~/")) { if (!home) return null; target = `${slashed(home).replace(/\/$/, "")}/${target.slice(2)}`; }
  if (/^[A-Za-z]:$/.test(target)) return { folder: `${target}/`, filter: "" };
  if (!/^(?:[A-Za-z]:\/|\/)/.test(target)) return null;
  const slash = target.lastIndexOf("/");
  return { folder: target.slice(0, slash + 1), filter: target.slice(slash + 1) };
}

const collator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
const MAX_ROWS = 60;

/** 파일 탐색기 목록을 `@` 목록으로 옮긴다. 숨은 것은 이름을 칠 때만 보인다. */
export function listingHits(listing: Pick<Listing, "entries">, filter: string): ChatFileHit[] {
  const low = filter.toLowerCase();
  return listing.entries
    .filter((entry) => !/^remote:/i.test(entry.path) && (low ? entry.name.toLowerCase().includes(low) : !entry.hidden))
    .sort((a, b) => (a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : 0) || Number(b.name.toLowerCase().startsWith(low)) - Number(a.name.toLowerCase().startsWith(low)) || collator.compare(a.name, b.name))
    .slice(0, MAX_ROWS)
    .map((entry) => ({ kind: entry.kind, name: entry.name, path: entry.path, at: slashed(entry.path) }));
}

/** 이 PC의 자리들(사용자 폴더와 드라이브). 고르면 그 안을 본다. */
export function placeHits(places: Pick<Places, "places" | "drives">): ChatFileHit[] {
  const home = places.places.filter((place) => place.id === "home" || place.id === "desktop" || place.id === "documents" || place.id === "downloads");
  return [
    ...home.map((place) => ({ kind: "directory" as const, name: place.id === "home" ? "내 폴더" : place.label, path: place.path, at: slashed(place.path) })),
    ...places.drives.map((drive) => ({ kind: "directory" as const, name: `${drive.label} (${drive.path.replace(/[\\/]$/, "")})`, path: drive.path, at: slashed(drive.path).replace(/\/$/, "") })),
  ].filter((hit) => !/^remote:/i.test(hit.path));
}

const RECENT_KEY = "relay-chat-commands";
/** 최근에 쓴 것의 이름(새것부터). 에이전트마다 따로 기억한다. */
export function recentCommands(engine: string, storage: Pick<Storage, "getItem"> = localStorage): string[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(RECENT_KEY) ?? "{}");
    const list = saved && typeof saved === "object" ? (saved as Record<string, unknown>)[engine] : null;
    return Array.isArray(list) ? list.filter((name): name is string => typeof name === "string").slice(0, 12) : [];
  } catch { return []; }
}
export function rememberCommand(engine: string, name: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): void {
  try {
    const saved: unknown = JSON.parse(storage.getItem(RECENT_KEY) ?? "{}");
    const all = saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
    storage.setItem(RECENT_KEY, JSON.stringify({ ...all, [engine]: [name, ...recentCommands(engine, storage).filter((item) => item !== name)].slice(0, 12) }));
  } catch { /* 저장하지 못해도 고르는 데는 문제없다. */ }
}

/** 이름에서 친 글자와 맞은 부분(굵게 보일 자리). 흩어져 맞았으면 없다. */
export function matchRange(name: string, query: string): [number, number] | null {
  if (!query) return null;
  const at = name.toLowerCase().indexOf(query.toLowerCase());
  return at < 0 ? null : [at, at + query.length];
}
