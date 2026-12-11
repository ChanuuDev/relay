import { create } from "zustand";
import type { ChatCommand, ChatCommandsResponse, ChatFileHit, ChatFilesResponse, NativeBotResponse } from "@relay/core";
import { absoluteQuery, listingHits, placeHits } from "./chat-complete";
import { getJson, listUrl, type Listing, type Places } from "./files";
import { useNativeBots, errorText } from "./native-bots";

/* 채팅 입력창의 `/`(봇이 쓸 수 있는 스킬·MCP 서버·명령)와 `@`(파일·폴더)에 보일 것을 읽는다. */

const FRESH_MS = 60_000;
const botUrl = (id: string) => `/api/v1/bots/native/${encodeURIComponent(id)}`;

export type CommandList = { items: ChatCommand[]; error: string | null; loading: boolean; at: number };
const EMPTY: CommandList = { items: [], error: null, loading: false, at: 0 };

interface CommandsState {
  lists: Record<string, CommandList>;
  /** 그 봇의 목록을 읽는다. 방금 읽었으면 다시 읽지 않는다. */
  load(botId: string, force?: boolean): Promise<void>;
  /** 이 PC의 설정에 있는 MCP 서버를 그 봇에 켠다. */
  enable(botId: string, name: string): Promise<void>;
}

export const useChatCommands = create<CommandsState>((set, get) => {
  const put = (botId: string, patch: Partial<CommandList>) => set((state) => ({ lists: { ...state.lists, [botId]: { ...EMPTY, ...state.lists[botId], ...patch } } }));
  return {
    lists: {},
    async load(botId, force = false) {
      const held = get().lists[botId];
      if (held?.loading || (!force && held && !held.error && Date.now() - held.at < FRESH_MS)) return;
      put(botId, { loading: true });
      try {
        const data = await getJson<ChatCommandsResponse>(`${botUrl(botId)}/commands`);
        put(botId, { items: data.items, error: data.error ?? null, loading: false, at: Date.now() });
      } catch (error) {
        // 앞서 읽은 목록이 있으면 그대로 둔다.
        put(botId, { error: errorText(error), loading: false, at: Date.now() });
      }
    },
    async enable(botId, name) {
      const response = await fetch(`${botUrl(botId)}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const data = await response.json().catch(() => null) as (NativeBotResponse & { error?: { message?: string } }) | null;
      if (!response.ok || !data?.bot) throw new Error(data?.error?.message ?? "MCP 서버를 켜지 못했습니다.");
      const { bot } = data;
      useNativeBots.setState((state) => ({ items: state.items.map((item) => (item.id === bot.id ? bot : item)) }));
      const list = get().lists[botId];
      if (list) put(botId, { items: list.items.map((item) => (item.name === `mcp:${name}` ? { ...item, off: undefined, origin: "이 봇" } : item)) });
      // 바뀐 설명과 순서는 뒤에서 다시 읽는다(에이전트에게 다시 묻느라 몇 초 걸릴 수 있다).
      void get().load(botId, true);
    },
  };
});

let places: Promise<Places> | null = null;
/** 사용자 폴더와 드라이브. 자주 바뀌지 않아 한 번만 읽는다. */
function readPlaces(): Promise<Places> {
  places ??= getJson<Places>("/api/v1/files/places").catch((error: unknown) => { places = null; throw error; });
  return places;
}

/** `@`에 보일 것. spots는 이 PC의 자리들(첫 화면에만), inside는 지금 보고 있는 폴더다. */
export type FileResult = { items: ChatFileHit[]; spots: ChatFileHit[]; inside: ChatFileHit | null; truncated: boolean };

/** 작업 폴더에서 찾거나(Relay 봇), 절대 경로면 그 폴더를 본다. */
export async function findFiles(botId: string | null, query: string, signal: AbortSignal): Promise<FileResult> {
  const home = query.startsWith("~") ? (await readPlaces()).places.find((place) => place.id === "home")?.path ?? null : null;
  const absolute = absoluteQuery(query, home);
  if (absolute) {
    const listing = await getJson<Listing>(listUrl(absolute.folder), signal);
    const at = listing.path.replaceAll("\\", "/").replace(/\/$/, "");
    return { items: listingHits(listing, absolute.filter), spots: [], inside: absolute.filter ? null : { kind: "directory", name: listing.name, path: listing.path, at }, truncated: listing.truncated };
  }
  const spots = query ? Promise.resolve([]) : readPlaces().then(placeHits).catch(() => []);
  if (!botId) {
    const low = query.toLowerCase();
    const all = query ? await readPlaces().then(placeHits) : await spots;
    return { items: [], spots: all.filter((hit) => hit.name.toLowerCase().includes(low)), inside: null, truncated: false };
  }
  const data = await getJson<ChatFilesResponse>(`${botUrl(botId)}/files?q=${encodeURIComponent(query)}`, signal);
  return { items: data.items, spots: await spots, inside: data.inside ?? null, truncated: data.truncated };
}
