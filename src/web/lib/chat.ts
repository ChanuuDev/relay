import { create } from "zustand";
import type {
  BotAdapterStatus, ChatAnswerInput, ChatAttachment, ChatBot, ChatBotsResponse, ChatDetailResponse, ChatListResponse, ChatMessage, ChatPreviewResponse, ChatReceipt, ChatResolveInput, ChatTargetChoice, ChatTargetsResponse, ChatThread,
  ChatUploadResponse, HandoffScope, NativeBotEffort, NativeBotEngine,
} from "@relay/core";
import { browserMode } from "./browser-mode";
import { validPaths, type DroppedPath } from "./chat-drafts";
import { useNativeBots } from "./native-bots";
import { keepRecent } from "./recent";

/* Relay Chat 화면 상태. 채팅은 봇이 있는 PC의 Relay가 맡는다(`/api/v1/chats*`). 브라우저 모드(휴대폰·다른 PC)에서는 원격 서버가 그 PC로 이어 준다.
   말을 보내면 서버가 곧바로 답하고 봇에게는 뒤에서 보내므로, 화면은 조회(sync=1)로 진행과 답을 본다. */

export type { ChatAttachment, ChatBot, ChatMessage, ChatTargetChoice, ChatTargetsResponse, ChatThread };

const API = "/api/v1/chats";
const PREFS_KEY = "relay-chat-v1";

/** ready: 쓸 수 있음 · loading: 처음 불러오는 중 · offline: 서버에 닿지 못함 · away: 봇이 있는 PC에 닿지 못함(브라우저 모드) · unavailable: 이 서버에는 채팅이 없음(옛 서버) */
export type ChatStatus = "loading" | "ready" | "offline" | "away" | "unavailable";
/** 채팅하고 있는 PC(브라우저 모드). */
export type ChatPc = { id: string; name: string };
/** 보고 있는 것. draft는 봇만 정하고 아직 만들지 않은 새 채팅이고, space는 스페이스에서 여는 새 채팅이다(봇은 입력창에서 고른다). */
export type ChatView = { kind: "none" } | { kind: "thread"; id: string } | { kind: "draft"; bot: ChatBot } | { kind: "space"; id: string; bot: ChatBot | null };
/** 보내지 않은 글과 첨부를 기억하는 자리. 스페이스의 새 채팅은 봇을 바꿔도 같은 자리다. */
export const draftKeyOf = (view: ChatView): string | null => (view.kind === "thread" ? view.id : view.kind === "draft" ? `draft:${view.bot.id}` : view.kind === "space" ? `space:${view.id}` : null);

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

export class ChatError extends Error {
  /** details에는 다시 해 볼 수 있게 하는 값(최신 routeVersion, 막고 있는 차례)만 온다. */
  constructor(message: string, readonly status: number, readonly code?: string, readonly details: Record<string, unknown> = {}) { super(message); }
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

/** 요청을 보낸 순서. 늦게 온 옛 답이 새로 받은 채팅을 덮지 않게 견준다. */
let clock = 0;
export type Answer<T> = { data: T | null; status: number; pc: ChatPc | null; etag: string | null; sent: number };
/** pc는 이 요청을 받아야 하는 PC다. 채팅하던 PC가 바뀌었으면 다른 PC에 보내지 않고 실패한다(브라우저 모드). */
type Asked = { body?: unknown; etag?: string | null; timeoutMs?: number; pc?: string | undefined };

export async function chatRequest<T>(url: string, init: Asked = {}): Promise<Answer<T>> { return request<T>(url, init); }

async function request<T>(url: string, init: Asked = {}): Promise<Answer<T>> {
  const sent = clock += 1;
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.body === undefined ? "GET" : "POST", cache: "no-store", signal: AbortSignal.timeout(Math.max(init.timeoutMs ?? 0, PATIENCE_MS)),
      headers: { ...(init.body === undefined ? {} : { "Content-Type": "application/json" }), ...(init.etag ? { "If-None-Match": init.etag } : {}), ...(browserMode && init.pc ? { "X-Relay-Pc-Only": init.pc } : {}) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (error) {
    if (browserMode && (error as Error | null)?.name === "TimeoutError") throw new ChatError("PC가 답하지 않습니다. PC가 잠들었거나 연결이 끊겼는지 확인하세요.", 504, "PC_TIMEOUT");
    throw new ChatError("Relay 서버에 연결할 수 없습니다.", 0);
  }
  const pc = pcOf(response), etag = response.headers.get("ETag");
  if (response.status === 304) return { data: null, status: 304, pc, etag, sent };
  let data: unknown = null;
  try { data = await response.json(); } catch { /* 본문 없는 오류 */ }
  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    const details = error?.details && typeof error.details === "object" ? error.details as Record<string, unknown> : {};
    throw new ChatError(error?.message ?? `요청을 처리하지 못했습니다 (HTTP ${response.status}).`, response.status, error?.code, details);
  }
  return { data: data as T, status: response.status, pc, etag, sent };
}

/** 보낸 말이 닿았는지 알 수 없는 실패. 다시 보낼 때 같은 요청 번호를 써야 두 번 실행되지 않는다. */
const isLost = (error: unknown) => error instanceof ChatError && (error.status === 0 || error.status === 502 || error.status === 504 || error.code === "PC_TIMEOUT");
const UNSURE = "보냈는지 확인하지 못했습니다. 그대로 다시 보내면 같은 요청으로 처리되어 두 번 실행되지 않습니다.";
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
/** 보냈는지 확인하지 못한 요청. 같은 자리에서 같은 내용을 다시 보내면 이 번호를 그대로 쓴다. */
const lostRequests = new Map<string, { same: string; ids: { requestId: string; id: string } }>();

/**
 * 말 하나를 한 번만 접수하게 한다. 답을 잃으면 같은 번호로 몇 번 더 물어 접수됐는지 확인하고(접수됐으면 서버가 그때의 결과를 준다),
 * 그래도 모르면 번호를 남겨 둔 채 실패한다. key는 보내는 자리, same은 같은 요청인지 견줄 내용이다.
 */
async function once<T>(key: string, same: string, url: string, body: (ids: { requestId: string; id: string }) => unknown, options: Asked = {}): Promise<Answer<T>> {
  const held = lostRequests.get(key);
  const ids = held?.same === same ? held.ids : { requestId: newId("req"), id: newId("cht") };
  const began = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      const answer = await request<T>(url, { ...options, body: body(ids) });
      lostRequests.delete(key);
      return answer;
    } catch (error) {
      if (!isLost(error)) { lostRequests.delete(key); throw error; }
      lostRequests.set(key, { same, ids });
      if (attempt >= 3 || Date.now() - began > 20_000) throw new ChatError(UNSURE, (error as ChatError).status, (error as ChatError).code);
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
}

/** 다른 앱의 요청은 지금 보고 있거나 쓰던 채팅을 바꾸지 않고 새 대화로 보낸다. */
export function startToolChat(key: string, bot: string, text: string, pc?: string) {
  const body = { target: { adapterId: "native", targetId: `native:${bot}` }, text };
  return once<ChatDetailResponse>(key, JSON.stringify([pc, body]), API, (ids) => ({ ...body, ...ids }), { pc });
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");

/** 이 채팅에서만 쓰는 에이전트·모델·추론 강도. null이면 봇 설정을 따른다. */
export type ChatTune = { engine?: NativeBotEngine | null; model: string | null; effort: NativeBotEffort | null };
/** 에이전트와 넘길 범위를 정해 보내는 말. retryOf가 있으면 실패한 그 차례의 말을 다시 보낸다(글은 비워 둔다). */
export type ChatTurnRequest = { text: string; attachments: ChatAttachment[]; target: ChatTargetChoice; scope: HandoffScope; retryOf?: string; paths?: DroppedPath[] };
/** 서버에는 원문을 보낸다. 이 기기에는 보낸 말의 ID와 경로 위치만 남긴다. */
const PATHS_KEY = "relay-chat-paths-v1";
function readPaths(): Map<string, DroppedPath[]> {
  try { return new Map(JSON.parse(localStorage.getItem(PATHS_KEY) ?? "[]")); }
  catch { return new Map(); }
}
const sentPaths = readPaths();
export const pathsOf = (message: ChatMessage) => sentPaths.has(message.id) ? validPaths(sentPaths.get(message.id), message.text.length) : undefined;
function rememberPaths(detail: ChatDetailResponse, text: string, paths?: DroppedPath[]) {
  if (!paths?.length) return;
  const message = detail.messages.findLast((item) => item.role === "user" && item.text === text);
  if (!message) return;
  const stored = readPaths();
  for (const [id, ranges] of stored) if (!sentPaths.has(id)) sentPaths.set(id, ranges);
  sentPaths.set(message.id, paths);
  while (sentPaths.size > 200) sentPaths.delete(sentPaths.keys().next().value!);
  try { localStorage.setItem(PATHS_KEY, JSON.stringify([...sentPaths])); } catch { /* 이 창에서만 표시한다. */ }
}
/** 그 채팅이 고를 수 있는 에이전트. error가 있으면 읽지 못한 것이다. */
export type ChatTargets = { data: ChatTargetsResponse | null; error: string | null; at: number };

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
  listTag: string | null;
  /** 봇이 있는 PC가 꺼져 있어 중앙 서버에 남은 기록만 보고 있다. */
  offline: boolean;
  /** 채팅을 PostgreSQL에 둔다. 요청마다 번호를 붙일 수 있다. */
  hosted: boolean;
  memoLinks: boolean;
  targets: Record<string, ChatTargets>;
  details: Record<string, ChatDetailResponse>;
  view: ChatView;
  /** 지난 채팅을 펼쳐 둔 봇. */
  expanded: Record<string, boolean>;
  /** 보내는 중(응답을 기다리는 짧은 동안). */
  posting: boolean;
  notice: string | null;

  refresh(readOnly?: boolean): Promise<void>;
  refreshBots(force?: boolean): Promise<void>;
  load(id: string, sync?: boolean): Promise<void>;
  select(id: string): void;
  draft(bot: ChatBot): void;
  /** 스페이스에서 새 채팅을 연다. 봇은 입력창에서 고르고, 고를 때마다 다시 부른다. */
  openSpace(id: string, bot?: ChatBot | null): void;
  toggle(botId: string): void;
  /** tune(모델·추론 강도)은 새 채팅을 시작할 때만 쓴다(이미 있는 채팅은 setModel·setEffort로 바꿔 둔다). */
  send(text: string, attachments: ChatAttachment[], tune?: ChatTune, intent?: "steer" | "queue", paths?: DroppedPath[]): Promise<boolean>;
  /** 이 채팅의 모델. null이면 봇 설정을 따른다. 다음 말부터 적용된다. */
  setModel(id: string, model: string | null): Promise<boolean>;
  /** 이 채팅의 추론 강도. null이면 봇 설정을 따른다. 다음 말부터 적용된다. */
  setEffort(id: string, effort: NativeBotEffort | null): Promise<boolean>;
  /** 이 채팅이 고를 수 있는 에이전트를 읽는다. 방금 읽었으면 다시 읽지 않는다. */
  loadTargets(id: string, force?: boolean): Promise<void>;
  /** 보내면 무엇이 넘어가는지 미리 본다. 실패하면 ChatError를 던진다. */
  preview(id: string, input: ChatTurnRequest): Promise<ChatPreviewResponse>;
  /** 에이전트와 범위를 정해 보낸다. 실패하면 ChatError를 던진다(다시 해 볼 길은 부르는 쪽이 정한다). */
  submit(id: string, input: ChatTurnRequest, previewId?: string): Promise<ChatReceipt>;
  /** 끝을 모르는 답을 푼다: 다시 확인하거나, 확인했다고 알려 이어서 보낼 수 있게 한다. */
  resolve(id: string, action: ChatResolveInput["action"]): Promise<boolean>;
  /** 다음에 에이전트를 바꿀 때 꼭 넘길 말로 고정하거나 푼다. */
  pin(id: string, messageId: string, pinned: boolean): Promise<void>;
  /** 요청이 되지 않은 까닭을 알린다. */
  failed(error: unknown): void;
  retry(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  /** 봇이 허락을 묻는 도구 호출에 답한다. */
  /** 허락 물음이나 질문에 답한다. 닫힌 물음이었으면(만료·이미 답함) 화면을 다시 읽어 카드를 걷는다. */
  answer(id: string, input: ChatAnswerInput): Promise<boolean>;
  rename(id: string, title: string): Promise<boolean>;
  remove(id: string): Promise<void>;
  openInBot(id: string): Promise<void>;
  upload(file: File): Promise<ChatUploadResponse>;
  say(notice: string | null): void;
  /** 다른 PC의 채팅을 처음부터 다시 읽는다. */
  reset(): Promise<void>;
}

/** PC가 바뀌면 걷어 내는 것. 저장 번호가 우연히 같아도 앞 PC의 채팅과 섞이지 않는다. */
const BLANK = { bots: [], adapters: [], botsLoaded: false, threads: [], listRevision: null, listTag: null, offline: false, hosted: false, memoLinks: false, targets: {}, details: {} };
/** 채팅마다 지금 들고 있는 상세를 언제 보낸 요청으로 받았는지. */
const received = new Map<string, number>();
const TARGETS_FRESH_MS = 20_000;

const initial = readPrefs();

export const useChat = create<ChatState>((set, get) => {
  const pcId = () => get().pc?.id;
  /**
   * 서버가 돌려준 채팅 하나를 상세와 목록에 함께 반영한다.
   * 다른 PC의 답이거나, 더 새로운 것을 받은 뒤에 늦게 온 옛 답이면 쓰지 않는다.
   */
  const accept = ({ data: detail, pc, sent }: Answer<ChatDetailResponse>) => set((state) => {
    if (!detail || (pc && state.pc && pc.id !== state.pc.id)) return {};
    const held = state.details[detail.thread.id];
    if (held && detail.revision < held.revision && sent < (received.get(detail.thread.id) ?? 0)) return {};
    received.set(detail.thread.id, sent);
    const known = state.threads.some((thread) => thread.id === detail.thread.id);
    const threads = (known ? state.threads.map((thread) => (thread.id === detail.thread.id ? detail.thread : thread)) : [detail.thread, ...state.threads])
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt || (a.id < b.id ? 1 : -1));
    return { details: keepRecent(state.details, detail.thread.id, detail, state.view.kind === "thread" ? state.view.id : null), threads };
  });
  /** 닿지 못한 오류면 그 상태로 바꾼다. */
  const lost = (error: unknown) => {
    if (!(error instanceof ChatError)) return;
    if (error.code && AWAY.has(error.code)) set({ status: "away", away: error.message });
    else if (error.status === 0 || (!error.code && error.status >= 502)) set({ status: get().status === "unavailable" ? "unavailable" : "offline" });
  };
  const fail = (error: unknown) => { lost(error); set({ notice: messageOf(error) }); };
  const act = async (id: string, action: string, body: unknown = {}): Promise<ChatDetailResponse | null> => {
    try {
      const answer = await request<ChatDetailResponse>(`${API}/${encodeURIComponent(id)}/${action}`, { body, pc: pcId() });
      accept(answer);
      return answer.data;
    } catch (error) { fail(error); return null; }
  };
  const threadOf = (id: string) => get().details[id]?.thread ?? get().threads.find((thread) => thread.id === id);
  const replyOptions = () => get().memoLinks ? { memoLinks: true as const } : {};
  /** 멈추기와 허락은 지금 도는 실행에만 한다. 지난 실행의 단추가 다음 실행에 닿지 않는다. */
  const runOf = (id: string) => { const turn = threadOf(id)?.pendingTurn; return turn ? { turnId: turn.turnId, runId: turn.runId } : {}; };
  const routed = (id: string, input: ChatTurnRequest) => {
    const { scope, retryOf, paths: _paths, ...rest } = input;
    return { ...rest, expectedRouteVersion: threadOf(id)?.routeVersion ?? 0, handoff: scope, ...(retryOf ? { retryOf } : {}) };
  };

  return {
    status: "loading", away: null, pc: null, ...BLANK,
    view: initial.thread ? { kind: "thread", id: initial.thread } : { kind: "none" },
    expanded: Object.fromEntries(initial.expanded.map((id) => [id, true])),
    posting: false, notice: null,

    async refresh(readOnly = false) {
      const state = get();
      const working = !readOnly && state.threads.some((thread) => thread.state === "working");
      try {
        const { data, pc, etag, sent } = await request<ChatListResponse>(`${API}${working ? "?sync=1" : ""}`, { etag: state.listRevision === null ? null : state.listTag });
        if (pc && pc.id !== state.pc?.id) {
          const moved = state.pc !== null;
          if (moved) { received.clear(); lostRequests.clear(); useNativeBots.getState().forget(); }
          set({ pc, ...(moved ? BLANK : {}) });
          if (moved && !data) return await get().refresh(readOnly);
        }
        if (data) {
          set((current) => {
            if (current.listRevision !== null && data.revision < current.listRevision && sent < (received.get("") ?? 0)) return {};
            received.set("", sent);
            // 고른 채팅이 사라졌으면(다른 창에서 지움) 빈 화면으로 돌아간다.
            const gone = current.view.kind === "thread" && current.status !== "loading" && !data.items.some((thread) => thread.id === (current.view as { id: string }).id);
            const next = {
              memoLinks: data.memoLinks === true,
              threads: data.items, listRevision: data.revision, listTag: etag ?? `"${data.revision}"`, offline: data.offline === true, hosted: current.hosted || data.items.some((thread) => thread.routeVersion !== undefined),
              ...(data.offline ? { status: "away" as const, away: "봇이 있는 PC가 꺼져 있어 저장된 기록만 보입니다." } : { status: "ready" as const }), ...(gone ? { view: { kind: "none" } as ChatView } : {}) };
            if (gone) writePrefs({ expanded: current.expanded, view: { kind: "none" } });
            return next;
          });
        } else if (state.status !== "ready" && !state.offline) set({ status: "ready" });
      } catch (error) {
        if (error instanceof ChatError && error.status === 404) set({ status: "unavailable" });
        else lost(error);
      }
    },

    async refreshBots(force = false) {
      try {
        const { data } = await request<ChatBotsResponse>(`${API}/bots${force ? "?refresh=1" : ""}`, { timeoutMs: 30_000 });
        if (data) set((state) => ({ bots: data.items, adapters: data.adapters, botsLoaded: true, hosted: data.routingVersion !== undefined || state.threads.some((thread) => thread.routeVersion !== undefined) }));
      } catch (error) {
        if (error instanceof ChatError && error.status === 404) set({ status: "unavailable", botsLoaded: true });
        else if (force) fail(error);
      }
    },

    async load(id, sync = false) {
      const known = get().details[id];
      try {
        accept(await request<ChatDetailResponse>(`${API}/${encodeURIComponent(id)}${sync ? "?sync=1" : ""}`, { etag: known ? `"${known.revision}"` : null, pc: pcId() }));
      } catch (error) {
        // 지운 채팅을 보고 있었다면 빈 화면으로 돌아간다.
        if (error instanceof ChatError && error.status === 404) set((state) => {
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
        const expanded = thread && !thread.spaceId ? { ...state.expanded, [thread.targetId]: true } : state.expanded;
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

    openSpace(id, bot = null) {
      set((state) => {
        const view: ChatView = { kind: "space", id, bot };
        writePrefs({ expanded: state.expanded, view });
        // 같은 스페이스에서 봇만 바꾼 것이면 알림은 그대로 둔다.
        return { view, ...(state.view.kind === "space" && state.view.id === id ? {} : { notice: null }) };
      });
    },

    toggle(botId) {
      set((state) => {
        const expanded = { ...state.expanded, [botId]: !state.expanded[botId] };
        writePrefs({ expanded, view: state.view });
        return { expanded };
      });
    },

    async send(text, attachments, tune, intent = "steer", paths) {
      const { view, posting, hosted } = get();
      if (posting || view.kind === "none") return false;
      if (view.kind === "space" && !view.bot) { set({ notice: "보낼 봇을 먼저 골라 주세요." }); return false; }
      set({ posting: true, notice: null });
      try {
        const plain = (url: string, body: object) => request<ChatDetailResponse>(url, { body, pc: pcId() });
        let answer: Answer<ChatDetailResponse>;
        if (view.kind === "draft" || view.kind === "space") {
          const bot = view.bot!;
          const body = {
            target: { adapterId: bot.adapterId, targetId: bot.id }, text, attachments, ...replyOptions(),
            ...(tune?.engine ? { engine: tune.engine } : {}), ...(tune?.model ? { model: tune.model } : {}), ...(tune?.effort ? { effort: tune.effort } : {}),
            ...(view.kind === "space" ? { spaceId: view.id } : {}),
          };
          answer = hosted ? await once(`start:${view.kind === "space" ? `space:${view.id}` : bot.id}`, JSON.stringify(body), API, (ids) => ({ ...body, ...ids }), { pc: pcId() }) : await plain(API, body);
        } else {
          const { id } = view, thread = threadOf(id), url = `${API}/${encodeURIComponent(id)}/messages`;
          // 답하는 중에 더하는 말은 지금 도는 실행을 짚는다. 그사이 끝났으면 다음 차례로 넘어가지 않고 실패한다.
          const body = { text, attachments, ...replyOptions(), ...(thread?.state === "working" && thread.pendingTurn ? { intent, ...runOf(id) } : {}) };
          answer = thread?.routeVersion !== undefined ? await once(`send:${id}`, JSON.stringify(body), url, ({ requestId }) => ({ ...body, requestId }), { pc: pcId() }) : await plain(url, body);
        }
        const { data } = answer;
        if (!data) return false;
        rememberPaths(data, text, paths);
        accept(answer);
        set((state) => {
          const expanded = data.thread.spaceId ? state.expanded : { ...state.expanded, [data.thread.targetId]: true };
          // 보내는 동안 다른 채팅으로 옮겨 갔으면 보던 화면을 바꾸지 않는다.
          const here = view.kind === "draft" ? state.view.kind === "draft" && state.view.bot.id === view.bot.id
            : view.kind === "space" ? state.view.kind === "space" && state.view.id === view.id : state.view.kind === "thread" && state.view.id === view.id;
          const next: ChatView = here ? { kind: "thread", id: data.thread.id } : state.view;
          writePrefs({ expanded, view: next });
          return { view: next, expanded, listRevision: null };
        });
        return true;
      } catch (error) {
        fail(error);
        if (view.kind === "thread" && error instanceof ChatError && (error.code === "STALE_RUN" || error.status === 409)) void get().load(view.id, true);
        return false;
      }
      finally { set({ posting: false }); }
    },

    async loadTargets(id, force = false) {
      const held = get().targets[id], thread = threadOf(id);
      if (!force && held && !held.error && Date.now() - held.at < TARGETS_FRESH_MS && held.data?.activeEngine === thread?.activeEngine) return;
      const pc = pcId();
      const put = (patch: Partial<ChatTargets>) => { if (pcId() === pc) set((state) => ({ targets: { ...state.targets, [id]: { data: state.targets[id]?.data ?? null, error: null, at: Date.now(), ...patch } } })); };
      try { put({ data: (await request<ChatTargetsResponse>(`${API}/${encodeURIComponent(id)}/targets`, { pc })).data }); } catch (error) { lost(error); put({ error: messageOf(error) }); }
    },

    async preview(id, input) {
      const { data } = await request<ChatPreviewResponse>(`${API}/${encodeURIComponent(id)}/preview`, { body: routed(id, input), pc: pcId(), timeoutMs: 30_000 });
      if (!data) throw new ChatError("넘길 내용을 읽지 못했습니다.", 500);
      return data;
    },

    async submit(id, input, previewId) {
      const body = { ...routed(id, input), ...replyOptions() };
      const answer = await once<ChatReceipt>(`send:${id}`, JSON.stringify([input.text, input.attachments, input.target, input.scope, input.retryOf ?? null]), `${API}/${encodeURIComponent(id)}/turns`,
        ({ requestId }) => ({ ...body, requestId, handoff: { ...body.handoff, ...(previewId ? { previewId } : {}) } }), { pc: pcId() });
      if (!answer.data) throw new ChatError(UNSURE, answer.status);
      rememberPaths(answer.data.detail, input.text, input.paths);
      accept({ ...answer, data: answer.data.detail });
      set({ listRevision: null });
      return answer.data;
    },

    async resolve(id, action) {
      const thread = threadOf(id);
      if (!thread?.pendingTurn) return false;
      return Boolean(await act(id, "resolve", { ...runOf(id), expectedRouteVersion: thread.routeVersion ?? 0, action }));
    },

    async pin(id, messageId, pinned) { await act(id, "pin", { messageId, pinned, expectedRouteVersion: threadOf(id)?.routeVersion ?? 0 }); },

    failed(error) { fail(error); },

    async retry(id) { await act(id, "retry"); },
    async stop(id) { await act(id, "stop", runOf(id)); },
    async answer(id, input) {
      if (await act(id, "answer", { ...input, ...runOf(id) })) return true;
      void get().load(id, true);
      return false;
    },
    async setModel(id, model) { return Boolean(await act(id, "model", { model })); },
    async setEffort(id, effort) { return Boolean(await act(id, "effort", { effort })); },
    async rename(id, title) { return Boolean(await act(id, "rename", { title })); },

    async remove(id) {
      try {
        await request(`${API}/${encodeURIComponent(id)}/delete`, { body: {}, pc: pcId() });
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
        const { data } = await request<{ ok: boolean; error?: string }>(`${API}/${encodeURIComponent(id)}/open`, { body: {}, pc: pcId() });
        if (data && !data.ok) set({ notice: data.error || "봇 앱에서 채팅을 열지 못했습니다." });
      } catch (error) { fail(error); }
    },

    async upload(file) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      const { data } = await request<ChatUploadResponse>(`${API}/uploads`, { body: { name: file.name || "붙여 넣은 파일", type: file.type || "application/octet-stream", data: btoa(binary) }, timeoutMs: 120_000, pc: pcId() });
      if (!data) throw new Error("파일을 올리지 못했습니다.");
      return data;
    },

    say(notice) { set({ notice }); },

    async reset() {
      received.clear(); lostRequests.clear(); useNativeBots.getState().forget();
      set({ ...BLANK, status: "loading", away: null, pc: null, notice: null });
      await get().refresh();
    },
  };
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
