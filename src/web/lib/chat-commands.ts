import { create } from "zustand";
import type { ChatCommand, ChatCommandsResponse, ChatFileHit, ChatFilesResponse, NativeBotResponse } from "@relay/core";
import { browserMode } from "./browser-mode";
import { useChat } from "./chat";
import { absoluteQuery, listingHits, placeHits } from "./chat-complete";
import { getJson, listUrl, type Listing, type Places } from "./files";
import { useNativeBots, errorText, type NativeBotView } from "./native-bots";

/* 채팅 입력창의 `/`(봇이 쓸 수 있는 스킬·MCP 서버·명령)와 `@`(파일·폴더)에 보일 것을 읽는다. */

const FRESH_MS = 60_000;
const botUrl = (id: string) => `/api/v1/bots/native/${encodeURIComponent(id)}`;

export type CommandList = { items: ChatCommand[]; error: string | null; loading: boolean; at: number };
const EMPTY: CommandList = { items: [], error: null, loading: false, at: 0 };

/** 누구의 목록인지. engine은 말을 받을 에이전트로, 봇의 원래 에이전트와 다를 수 있다. */
export type CommandOwner = Pick<NativeBotView, "id" | "engine" | "updatedAt">;
/** 같은 봇이라도 PC·에이전트·설정이 다르면 다른 목록이다. 늦게 온 답이 다른 목록을 덮지 않는다. */
export const commandsKey = (bot: CommandOwner) => [useChat.getState().pc?.id ?? "", bot.id, bot.engine, bot.updatedAt].join("\n");
/** 봇의 원래 에이전트가 아니면 그 에이전트의 목록을 짚어 묻는다. */
const ownEngine = (id: string) => useNativeBots.getState().items.find((item) => item.id === id)?.engine;

interface CommandsState {
  /** commandsKey로 찾는다. */
  lists: Record<string, CommandList>;
  /** 그 봇의 목록을 읽는다. 방금 읽었으면 다시 읽지 않는다. */
  load(bot: CommandOwner, force?: boolean): Promise<void>;
  /** 이 PC의 설정에 있는 MCP 서버를 그 봇에 켠다. */
  enable(botId: string, name: string): Promise<void>;
}

export const useChatCommands = create<CommandsState>((set, get) => {
  const put = (key: string, patch: Partial<CommandList>) => set((state) => ({ lists: { ...state.lists, [key]: { ...EMPTY, ...state.lists[key], ...patch } } }));
  return {
    lists: {},
    async load(bot, force = false) {
      const key = commandsKey(bot), held = get().lists[key];
      if (held?.loading || (!force && held && !held.error && Date.now() - held.at < FRESH_MS)) return;
      put(key, { loading: true });
      try {
        const data = await getJson<ChatCommandsResponse>(`${botUrl(bot.id)}/commands${bot.engine === ownEngine(bot.id) ? "" : `?engine=${bot.engine}`}`);
        put(key, { items: data.items, error: data.error ?? null, loading: false, at: Date.now() });
      } catch (error) {
        // 앞서 읽은 목록이 있으면 그대로 둔다.
        put(key, { error: errorText(error), loading: false, at: Date.now() });
      }
    },
    async enable(botId, name) {
      const pc = browserMode ? useChat.getState().pc?.id : undefined;
      const owner = useNativeBots.getState().items.find((item) => item.id === botId)?.peer?.id;
      const response = await fetch(`${botUrl(botId)}/mcp${owner ? `?owner=${encodeURIComponent(owner)}` : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(pc ? { "X-Relay-Pc-Only": pc } : {}) },
        body: JSON.stringify({ name }),
      });
      const data = await response.json().catch(() => null) as (NativeBotResponse & { error?: { message?: string } }) | null;
      if (!response.ok || !data?.bot) throw new Error(data?.error?.message ?? "MCP 서버를 켜지 못했습니다.");
      const { bot } = data, before = useNativeBots.getState().items.find((item) => item.id === bot.id);
      const list = before && get().lists[commandsKey(before)];
      useNativeBots.setState((state) => ({ items: state.items.map((item) => (item.id === bot.id ? bot : item)) }));
      if (list) put(commandsKey(bot), { items: list.items.map((item) => (item.name === `mcp:${name}` ? { ...item, off: undefined, origin: "이 봇" } : item)) });
      // 바뀐 설명과 순서는 뒤에서 다시 읽는다(에이전트에게 다시 묻느라 몇 초 걸릴 수 있다).
      void get().load(bot, true);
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
