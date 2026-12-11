import { create } from "zustand";
import type {
  BotAdapterStatus, ChatAnswer, ChatAttachment, ChatBot, ChatBotsResponse, ChatDetailResponse, ChatListResponse, ChatMessage, ChatThread, ChatUploadResponse, NativeBotEffort,
} from "@relay/core";
import { onIntent } from "./app-intent";
import { browserMode } from "./browser-mode";

/* Relay Chat 화면 상태. 채팅은 봇이 있는 PC의 Relay가 맡는다(`/api/v1/chats*`). 브라우저 모드(휴대폰·다른 PC)에서는 원격 서버가 그 PC로 이어 준다.
   말을 보내면 서버가 곧바로 답하고 봇에게는 뒤에서 보내므로, 화면은 조회(sync=1)로 진행과 답을 본다. */

export type { ChatAttachment, ChatBot, ChatMessage, ChatThread };

const API = "/api/v1/chats";
const PREFS_KEY = "relay-chat-v1";

/** ready: 쓸 수 있음 · loading: 처음 불러오는 중 · offline: 서버에 닿지 못함 · away: 봇이 있는 PC에 닿지 못함(브라우저 모드) · unavailable: 이 서버에는 채팅이 없음(옛 서버) */
export type ChatStatus = "loading" | "ready" | "offline" | "away" | "unavailable";
/** 채팅하고 있는 PC(브라우저 모드). */
export type ChatPc = { id: string; name: string };
/** 보고 있는 것. draft는 봇만 정하고 아직 만들지 않은 새 채팅이다. */
export type ChatView = { kind: "none" } | { kind: "thread"; id: string } | { kind: "draft"; bot: ChatBot };

type Prefs = { expanded: string[]; thread: string | null };
function readPrefs(): Prefs {
  try {
    const value = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
    return {
      expanded: Array.isArray(value?.expanded) ? value.expanded.filter((id): id is string => typeof id === "string") : [],
      thread: typeof value?.thread === "string" ? value.thread : null,
    };
  } catch { return { expanded: [], thread: null }; }
}
function writePrefs(state: Pick<ChatState, "expanded" | "view">) {
  const prefs: Prefs = { expanded: Object.keys(state.expanded).filter((id) => state.expanded[id]), thread: state.view.kind === "thread" ? state.view.id : null };
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
}

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

/** PC에 닿지 못했다는 답. 채팅이 없어진 것이 아니라 그 PC가 꺼졌거나 잠깐 답하지 못하는 것이다. */
const AWAY = new Set(["PC_OFFLINE", "PC_TIMEOUT", "PC_BUSY", "PC_NO_CHAT"]);
/** 다른 PC를 거치면 서버가 「PC가 답하지 않는다」고 알려 줄 때까지 더 기다린다. */
const PATIENCE_MS = browserMode ? 25_000 : 15_000;

/** 어느 PC가 답했는지(remote-api.ts가 붙인다). 이 PC의 Relay가 바로 답했으면 null. */
function pcOf(response: Response): ChatPc | null {
  const [id, name] = (response.headers.get("X-Relay-Pc") ?? "").split(" ");
  try { return id ? { id: decodeURIComponent(id), name: decodeURIComponent(name ?? "") } : null; } catch { return null; }
}

async function request<T>(url: string, init: { body?: unknown; etag?: string | null; timeoutMs?: number } = {}): Promise<{ data: T | null; status: number; pc: ChatPc | null }> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.body === undefined ? "GET" : "POST", cache: "no-store", signal: AbortSignal.timeout(Math.max(init.timeoutMs ?? 0, PATIENCE_MS)),
      headers: { ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...(init.etag ? { "If-None-Match": init.etag } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (error) {
    if (browserMode && (error as Error | null)?.name === "TimeoutError") throw new ApiError("PC가 답하지 않습니다. PC가 잠들었거나 연결이 끊겼는지 확인하세요.", 504, "PC_TIMEOUT");
    throw new ApiError("Relay 서버에 연결할 수 없습니다.", 0);
  }
  const pc = pcOf(response);
  if (response.status === 304) return { data: null, status: 304, pc };
  let data: unknown = null;
  try { data = await response.json(); } catch { /* 본문 없는 오류 */ }
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(error?.message ?? `요청을 처리하지 못했습니다 (HTTP ${response.status}).`, response.status, error?.code);
  }
  return { data: data as T, status: response.status, pc };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");

/** 이 채팅에서만 쓰는 모델과 추론 강도. null이면 봇 설정을 따른다. */
export type ChatTune = { model: string | null; effort: NativeBotEffort | null };

interface ChatState {
  status: ChatStatus;
  /** 봇이 있는 PC에 닿지 못하는 까닭(away). */
  away: string | null;
  /** 채팅하고 있는 PC. 이 PC의 Relay를 바로 쓰고 있으면 null이다. */
  pc: ChatPc | null;
  bots: ChatBot[];
  adapters: BotAdapterStatus[];
  botsLoaded: boolean;
  threads: ChatThread[];
  listRevision: number | null;
  details: Record<string, ChatDetailResponse>;
  view: ChatView;
  /** 지난 채팅을 펼쳐 둔 봇. */
  expanded: Record<string, boolean>;
  /** 보내는 중(응답을 기다리는 짧은 동안). */
  posting: boolean;
  notice: string | null;

  refresh(): Promise<void>;
  refreshBots(force?: boolean): Promise<void>;
  load(id: string, sync?: boolean): Promise<void>;
  select(id: string): void;
  draft(bot: ChatBot): void;
  toggle(botId: string): void;
  /** tune(모델·추론 강도)은 새 채팅을 시작할 때만 쓴다(이미 있는 채팅은 setModel·setEffort로 바꿔 둔다). */
  send(text: string, attachments: ChatAttachment[], tune?: ChatTune): Promise<boolean>;
  /** 이 채팅의 모델. null이면 봇 설정을 따른다. 다음 말부터 적용된다. */
  setModel(id: string, model: string | null): Promise<boolean>;
  /** 이 채팅의 추론 강도. null이면 봇 설정을 따른다. 다음 말부터 적용된다. */
  setEffort(id: string, effort: NativeBotEffort | null): Promise<boolean>;
  retry(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  /** 봇이 허락을 묻는 도구 호출에 답한다. */
  answer(id: string, ask: string, answer: ChatAnswer): Promise<boolean>;
  rename(id: string, title: string): Promise<boolean>;
  remove(id: string): Promise<void>;
  openInBot(id: string): Promise<void>;
  upload(file: File): Promise<ChatUploadResponse>;
  say(notice: string | null): void;
  /** 다른 PC의 채팅을 처음부터 다시 읽는다. */
  reset(): Promise<void>;
}

/** PC가 바뀌면 걷어 내는 것. 저장 번호가 우연히 같아도 앞 PC의 채팅과 섞이지 않는다. */
const BLANK = { bots: [], adapters: [], botsLoaded: false, threads: [], listRevision: null, details: {} };

const initial = readPrefs();

export const useChat = create<ChatState>((set, get) => {
  /** 서버가 돌려준 채팅 하나를 상세와 목록에 함께 반영한다. */
  const accept = (detail: ChatDetailResponse) => set((state) => {
    const known = state.threads.some((thread) => thread.id === detail.thread.id);
    const threads = (known ? state.threads.map((thread) => (thread.id === detail.thread.id ? detail.thread : thread)) : [detail.thread, ...state.threads])
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt || (a.id < b.id ? 1 : -1));
    return { details: { ...state.details, [detail.thread.id]: detail }, threads };
  });
  /** 닿지 못한 오류면 그 상태로 바꾼다. */
  const lost = (error: unknown) => {
    if (!(error instanceof ApiError)) return;
    if (error.code && AWAY.has(error.code)) set({ status: "away", away: error.message });
    else if (error.status === 0 || (!error.code && error.status >= 502)) set({ status: get().status === "unavailable" ? "unavailable" : "offline" });
  };
  const fail = (error: unknown) => { lost(error); set({ notice: messageOf(error) }); };
  const act = async (id: string, action: string, body: unknown = {}): Promise<ChatDetailResponse | null> => {
    try {
      const { data } = await request<ChatDetailResponse>(`${API}/${encodeURIComponent(id)}/${action}`, { body });
      if (data) accept(data);
      return data;
    } catch (error) { fail(error); return null; }
  };

  return {
    status: "loading", away: null, pc: null, ...BLANK,
    view: initial.thread ? { kind: "thread", id: initial.thread } : { kind: "none" },
    expanded: Object.fromEntries(initial.expanded.map((id) => [id, true])),
    posting: false, notice: null,

    async refresh() {
      const state = get();
      const working = state.threads.some((thread) => thread.state === "working");
      try {
        const { data, pc } = await request<ChatListResponse>(`${API}${working ? "?sync=1" : ""}`, { etag: state.listRevision === null ? null : `"${state.listRevision}"` });
        if (pc && pc.id !== state.pc?.id) {
          const moved = state.pc !== null;
          set({ pc, ...(moved ? BLANK : {}) });
          if (moved && !data) return await get().refresh();
        }
        if (data) {
          set((current) => {
            // 고른 채팅이 사라졌으면(다른 창에서 지움) 빈 화면으로 돌아간다.
            const gone = current.view.kind === "thread" && current.status !== "loading" && !data.items.some((thread) => thread.id === (current.view as { id: string }).id);
            const next = { threads: data.items, listRevision: data.revision, status: "ready" as const, ...(gone ? { view: { kind: "none" } as ChatView } : {}) };
            if (gone) writePrefs({ expanded: current.expanded, view: { kind: "none" } });
            return next;
          });
        } else if (state.status !== "ready") set({ status: "ready" });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) set({ status: "unavailable" });
        else lost(error);
      }
    },

    async refreshBots(force = false) {
      try {
        const { data } = await request<ChatBotsResponse>(`${API}/bots${force ? "?refresh=1" : ""}`, { timeoutMs: 30_000 });
        if (data) set({ bots: data.items, adapters: data.adapters, botsLoaded: true });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) set({ status: "unavailable", botsLoaded: true });
        else if (force) fail(error);
      }
    },

    async load(id, sync = false) {
      const known = get().details[id];
      try {
        const { data } = await request<ChatDetailResponse>(`${API}/${encodeURIComponent(id)}${sync ? "?sync=1" : ""}`, { etag: known ? `"${known.revision}"` : null });
        if (data) accept(data);
      } catch (error) {
        // 지운 채팅을 보고 있었다면 빈 화면으로 돌아간다.
        if (error instanceof ApiError && error.status === 404) set((state) => {
          const { [id]: _removed, ...details } = state.details;
          const view: ChatView = state.view.kind === "thread" && state.view.id === id ? { kind: "none" } : state.view;
          writePrefs({ expanded: state.expanded, view });
          return { details, view, threads: state.threads.filter((thread) => thread.id !== id) };
        });
        else lost(error);
      }
    },

    select(id) {
      const thread = get().threads.find((item) => item.id === id);
      set((state) => {
        const expanded = thread ? { ...state.expanded, [thread.targetId]: true } : state.expanded;
        const view: ChatView = { kind: "thread", id };
        writePrefs({ expanded, view });
        return { view, expanded, notice: null };
      });
      void get().load(id, thread?.state === "working");
    },

    draft(bot) {
      set((state) => {
        const expanded = { ...state.expanded, [bot.id]: true };
        const view: ChatView = { kind: "draft", bot };
        writePrefs({ expanded, view });
        return { view, expanded, notice: null };
      });
    },

    toggle(botId) {
      set((state) => {
        const expanded = { ...state.expanded, [botId]: !state.expanded[botId] };
        writePrefs({ expanded, view: state.view });
        return { expanded };
      });
    },

    async send(text, attachments, tune) {
      const { view, posting } = get();
      if (posting || view.kind === "none") return false;
      set({ posting: true, notice: null });
      try {
        const { data } = view.kind === "draft"
          ? await request<ChatDetailResponse>(API, { body: { target: { adapterId: view.bot.adapterId, targetId: view.bot.id }, text, attachments, ...(tune?.model ? { model: tune.model } : {}), ...(tune?.effort ? { effort: tune.effort } : {}) } })
          : await request<ChatDetailResponse>(`${API}/${encodeURIComponent(view.id)}/messages`, { body: { text, attachments } });
        if (!data) return false;
        accept(data);
        set((state) => {
          const next: ChatView = { kind: "thread", id: data.thread.id };
          const expanded = { ...state.expanded, [data.thread.targetId]: true };
          writePrefs({ expanded, view: next });
          return { view: next, expanded, listRevision: null };
        });
        return true;
      } catch (error) { fail(error); return false; }
      finally { set({ posting: false }); }
    },

    async retry(id) { await act(id, "retry"); },
    async stop(id) { await act(id, "stop"); },
    async answer(id, ask, answer) { return Boolean(await act(id, "answer", { ask, answer })); },
    async setModel(id, model) { return Boolean(await act(id, "model", { model })); },
    async setEffort(id, effort) { return Boolean(await act(id, "effort", { effort })); },
    async rename(id, title) { return Boolean(await act(id, "rename", { title })); },

    async remove(id) {
      try {
        await request(`${API}/${encodeURIComponent(id)}/delete`, { body: {} });
        set((state) => {
          const { [id]: _removed, ...details } = state.details;
          const view: ChatView = state.view.kind === "thread" && state.view.id === id ? { kind: "none" } : state.view;
          writePrefs({ expanded: state.expanded, view });
          return { details, view, threads: state.threads.filter((thread) => thread.id !== id), listRevision: null };
        });
      } catch (error) { fail(error); }
    },

    async openInBot(id) {
      try {
        const { data } = await request<{ ok: boolean; error?: string }>(`${API}/${encodeURIComponent(id)}/open`, { body: {} });
        if (data && !data.ok) set({ notice: data.error || "봇 앱에서 채팅을 열지 못했습니다." });
      } catch (error) { fail(error); }
    },

    async upload(file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      const { data } = await request<ChatUploadResponse>(`${API}/uploads`, { body: { name: file.name || "붙여 넣은 파일", type: file.type || "application/octet-stream", data: btoa(binary) }, timeoutMs: 120_000 });
      if (!data) throw new Error("파일을 올리지 못했습니다.");
      return data;
    },

    say(notice) { set({ notice }); },

    async reset() {
      set({ ...BLANK, status: "loading", away: null, pc: null, notice: null });
      await get().refresh();
    },
  };
});

// 다른 앱이 막 시작한 채팅이면 목록에 아직 없다. 목록을 받고 고른다.
onIntent("chat", async ({ thread }) => {
  await useChat.getState().refresh();
  useChat.getState().select(thread);
});

/** 봇을 돌리는 에이전트 이름을 회사 식별자로 바꾼다(아이콘을 고르는 데 쓴다). 모르면 null. */
export function agentProvider(agent: string | null | undefined): "anthropic" | "openai" | "xai" | "cursor" | "google" | null {
  const name = (agent ?? "").toLowerCase();
  if (/claude|anthropic/.test(name)) return "anthropic";
  if (/codex|openai|gpt/.test(name)) return "openai";
  if (/grok|xai/.test(name)) return "xai";
  if (/cursor/.test(name)) return "cursor";
  if (/gemini|antigravity|google/.test(name)) return "google";
  return null;
}

/** 봇마다 묶은 사이드바의 한 줄. 봇 목록에 없는 봇의 지난 채팅도 이름으로 묶어 보인다. */
export type ChatGroup = { bot: ChatBot; threads: ChatThread[]; missing: boolean };

export function groupThreads(bots: readonly ChatBot[], threads: readonly ChatThread[], botsLoaded: boolean): ChatGroup[] {
  const groups = new Map<string, ChatGroup>();
  for (const bot of bots) groups.set(`${bot.adapterId}\n${bot.id}`, { bot, threads: [], missing: false });
  for (const thread of threads) {
    const key = `${thread.adapterId}\n${thread.targetId}`;
    let group = groups.get(key);
    if (!group) {
      // 봇 목록을 아직 받지 못했으면 없어진 봇으로 단정하지 않는다.
      group = { bot: { id: thread.targetId, adapterId: thread.adapterId, name: thread.targetName, ...(thread.agent ? { agent: thread.agent } : {}), status: "offline" }, threads: [], missing: botsLoaded };
      groups.set(key, group);
    }
    group.threads.push(thread);
  }
  return [...groups.values()];
}
