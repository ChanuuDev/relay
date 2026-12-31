import { create } from "zustand";
import type { ChatDetailResponse, ChatSpace, ChatSpaceDeleted, ChatSpaceImage, ChatSpaceInput, ChatSpacePatch, ChatSpaceResponse, ChatSpacesResponse, ChatTargetsResponse, ChatThread } from "@relay/core";
import { ChatError, chatRequest, useChat, type ChatTargets } from "./chat";

/* 스페이스: 채팅을 묶는 자리와 그 안에 배치한 봇. 채팅과 같은 길(`/api/v1/chats/spaces`)로 봇이 있는 PC의 Relay가 맡는다.
   채팅을 PostgreSQL에 두지 않는 PC(와 옛 서버)에는 스페이스가 없다. 그때는 미분류만 보인다. */

const API = "/api/v1/chats/spaces";
const PREFS_KEY = "relay-chat-spaces-v1";

export type { ChatSpace };
/** 열려 있는 스페이스 창: 새로 만들기, 이름·작업 디렉토리 고치기, 봇 배치, 채팅 옮기기. */
export type SpaceDialog = { mode: "create"; /** 만든 뒤 채팅 화면을 그 스페이스로 옮기지 않는다(Messenger의 「새 스페이스」). */ stay?: boolean } | { mode: "edit"; id: string } | { mode: "bots"; id: string } | { mode: "move"; threadId: string };

type Prefs = { closed: string[] };
function readPrefs(): Prefs {
  try {
    const value = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
    return { closed: Array.isArray(value?.closed) ? value.closed.filter((id): id is string => typeof id === "string") : [] };
  } catch { return { closed: [] }; }
}
function writePrefs(closed: Record<string, boolean>) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ closed: Object.keys(closed).filter((id) => closed[id]) })); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
}

interface SpacesState {
  /** null: 아직 모름 · false: 이 저장소에는 스페이스가 없다. */
  supported: boolean | null;
  items: ChatSpace[];
  /** 접어 둔 스페이스. 새로 만든 스페이스는 펼쳐 보인다. */
  closed: Record<string, boolean>;
  /** 스페이스마다 새 채팅에서 고를 수 있는 봇. */
  targets: Record<string, ChatTargets>;
  dialog: SpaceDialog | null;
  refresh(): Promise<void>;
  /** 만들거나 고치지 못하면 ChatError를 던진다(창이 까닭을 보인다). */
  create(input: ChatSpaceInput): Promise<ChatSpace>;
  update(id: string, patch: ChatSpacePatch): Promise<ChatSpace>;
  /** 스페이스를 지운다. 안의 채팅은 미분류로 돌아간다. */
  remove(id: string): Promise<boolean>;
  /** 채팅을 스페이스로 옮기거나(null이면 미분류로) 뺀다. */
  move(threadId: string, spaceId: string | null): Promise<boolean>;
  loadTargets(id: string, force?: boolean): Promise<void>;
  toggle(id: string): void;
  show(dialog: SpaceDialog | null): void;
  /** 다른 PC로 바뀌었다. 앞 PC의 스페이스를 걷는다. */
  forget(): void;
}

const TARGETS_FRESH_MS = 15_000;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
const pcId = () => useChat.getState().pc?.id;
const initial = readPrefs();

export const useSpaces = create<SpacesState>((set, get) => {
  const put = (space: ChatSpace) => set((state) => ({ supported: true, items: state.items.some((item) => item.id === space.id) ? state.items.map((item) => (item.id === space.id ? space : item)) : [...state.items, space] }));
  return {
    supported: null, items: [], closed: Object.fromEntries(initial.closed.map((id) => [id, true])), targets: {}, dialog: null,

    async refresh() {
      const pc = pcId();
      try {
        const { data } = await chatRequest<ChatSpacesResponse>(API, { pc });
        if (!data || pcId() !== pc) return;
        const supported = data.supported !== false;
        set((state) => (state.supported === supported && JSON.stringify(state.items) === JSON.stringify(data.items) ? {} : { supported, items: data.items }));
      } catch (error) {
        // 스페이스를 모르는 옛 서버나 옛 PC는 그 경로를 채팅 ID로 읽어 「없다」고 답한다.
        if (error instanceof ChatError && (error.status === 404 || error.status === 403 || error.status === 405) && get().supported === null) set({ supported: false });
      }
    },

    async create(input) {
      const { data } = await chatRequest<ChatSpaceResponse>(API, { body: input, pc: pcId(), timeoutMs: 30_000 });
      if (!data) throw new ChatError("스페이스를 만들지 못했습니다.", 500);
      put(data.space);
      set((state) => { const { [data.space.id]: _open, ...closed } = state.closed; writePrefs(closed); return { closed }; });
      return data.space;
    },

    async update(id, patch) {
      const { data } = await chatRequest<ChatSpaceResponse>(`${API}/${encodeURIComponent(id)}`, { body: patch, pc: pcId(), timeoutMs: 30_000 });
      if (!data) throw new ChatError("스페이스를 고치지 못했습니다.", 500);
      put(data.space);
      set((state) => { const { [id]: _stale, ...targets } = state.targets; return { targets }; });
      // 이 스페이스의 채팅이 보던 봇 목록도 새로 읽게 한다.
      const chat = useChat.getState();
      for (const thread of chat.threads) if (thread.spaceId === id && chat.targets[thread.id]) void chat.loadTargets(thread.id, true);
      return data.space;
    },

    async remove(id) {
      try {
        await chatRequest<ChatSpaceDeleted>(`${API}/${encodeURIComponent(id)}/delete`, { body: {}, pc: pcId() });
        set((state) => { const { [id]: _gone, ...targets } = state.targets; return { items: state.items.filter((item) => item.id !== id), targets }; });
        const chat = useChat.getState();
        if (chat.view.kind === "space" && chat.view.id === id) useChat.setState({ view: { kind: "none" } });
        useChat.setState({ listRevision: null });
        void chat.refresh();
        return true;
      } catch (error) { useChat.getState().failed(error); return false; }
    },

    async move(threadId, spaceId) {
      try {
        const { data } = await chatRequest<ChatDetailResponse>(`/api/v1/chats/${encodeURIComponent(threadId)}/space`, { body: { spaceId }, pc: pcId() });
        if (!data) return false;
        const moved: ChatThread = data.thread;
        useChat.setState((state) => ({ details: { ...state.details, [threadId]: data }, threads: state.threads.map((thread) => (thread.id === threadId ? moved : thread)), listRevision: null }));
        void useChat.getState().loadTargets(threadId, true);
        void get().refresh();
        return true;
      } catch (error) { useChat.getState().failed(error); return false; }
    },

    async loadTargets(id, force = false) {
      const held = get().targets[id];
      if (!force && held && !held.error && Date.now() - held.at < TARGETS_FRESH_MS) return;
      const pc = pcId();
      const keep = (patch: Partial<ChatTargets>) => { if (pcId() === pc) set((state) => ({ targets: { ...state.targets, [id]: { data: state.targets[id]?.data ?? null, error: null, at: Date.now(), ...patch } } })); };
      try { keep({ data: (await chatRequest<ChatTargetsResponse>(`${API}/${encodeURIComponent(id)}/targets`, { pc })).data }); } catch (error) { keep({ error: messageOf(error) }); }
    },

    toggle(id) { set((state) => { const closed = { ...state.closed, [id]: !state.closed[id] }; writePrefs(closed); return { closed }; }); },
    show(dialog) { set({ dialog }); },
    forget() { set({ supported: null, items: [], targets: {}, dialog: null }); },
  };
});

// 채팅하는 PC가 바뀌면 앞 PC의 스페이스를 걷고 새로 읽는다.
useChat.subscribe((state, before) => {
  if ((state.pc?.id ?? null) === (before.pc?.id ?? null)) return;
  useSpaces.getState().forget();
  void useSpaces.getState().refresh();
});

/** 지정한 이미지를 읽는다. */
export const loadSpaceImage = async (id: string) => (await chatRequest<ChatSpaceImage>(`${API}/${encodeURIComponent(id)}/image`, { pc: pcId() })).data;

/** 이미지가 없는 스페이스에 보일 첫 글자. 결합 문자와 이모지를 자르지 않게 보이는 글자 하나로 센다. */
export function initialOf(name: string): string {
  for (const { segment } of new Intl.Segmenter("ko", { granularity: "grapheme" }).segment(name.trim())) return segment.toLocaleUpperCase();
  return "";
}

/** 스페이스의 채팅을 최근 순으로. */
export const threadsOf = (threads: readonly ChatThread[], spaceId: string) => threads.filter((thread) => thread.spaceId === spaceId).sort((a, b) => b.lastMessageAt - a.lastMessageAt || (a.id < b.id ? 1 : -1));
