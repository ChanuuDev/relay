import { create } from "zustand";
import type { ChatAnswerInput, ChatAttachment, ChatDetailResponse, ChatRoom, ChatRoomDeleted, ChatRoomDetail, ChatRoomInput, ChatRoomMessage, ChatRoomPatch, ChatRoomRuleInput, ChatRoomRulePatch, ChatRoomSay, ChatRoomsResponse } from "@relay/core";
import { onIntent } from "./app-intent";
import { ChatError, chatRequest, useChat } from "./chat";
import { holdReload } from "./hold";

/* Messenger: 매니저 봇과 참여 봇이 한 방에서 안건을 처리하는 대화방. 채팅과 같은 길(`/api/v1/chats/rooms`)로 봇이 있는 PC의 Relay가 맡는다.
   방의 봇은 저마다 이 방만의 실행 채팅을 갖는다. 멈추기·허락·질문의 답은 그 채팅의 API로 보내고, 그 채팅은 채팅 앱의 목록에 보이지 않는다.
   채팅을 PostgreSQL에 두지 않는 PC(와 옛 서버)에는 대화방이 없다. */

const API = "/api/v1/chats/rooms";
const CHATS = "/api/v1/chats";
const PREFS_KEY = "relay-messenger-v1";

export type { ChatRoom, ChatRoomDetail, ChatRoomMessage };
/** 열려 있는 창: 새 대화방, 대화방 설정. */
export type RoomDialog = { mode: "create" } | { mode: "settings"; id: string };
/** 방에 보낼 말. to가 비면 글의 `@이름`을, 그것도 없으면 매니저가 받는다. */
export type RoomSend = { text: string; attachments: ChatAttachment[]; to: string[]; agenda?: ChatRoomSay["agenda"] };

function readPrefs(): string | null {
  try { const value = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as { room?: unknown } | null; return typeof value?.room === "string" ? value.room : null; } catch { return null; }
}
function writePrefs(room: string | null) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ room })); } catch { /* 기억하지 못해도 화면은 동작한다. */ }
}

interface MessengerState {
  /** null: 아직 모름 · false: 이 저장소에는 대화방이 없다. */
  supported: boolean | null;
  /** 목록을 한 번이라도 받았다. */
  loaded: boolean;
  /** 서버에 닿지 않는다. 받아 둔 것은 그대로 보인다. */
  offline: boolean;
  rooms: ChatRoom[];
  listTag: string | null;
  details: Record<string, ChatRoomDetail>;
  failedRoom: string | null;
  selected: string | null;
  dialog: RoomDialog | null;
  posting: boolean;
  notice: string | null;
  refresh(): Promise<void>;
  load(id: string): Promise<void>;
  select(id: string | null): void;
  show(dialog: RoomDialog | null): void;
  say(text: string | null): void;
  /** 만들거나 고치지 못하면 ChatError를 던진다(창이 까닭을 보인다). */
  create(input: ChatRoomInput): Promise<ChatRoom>;
  update(id: string, patch: ChatRoomPatch): Promise<ChatRoom>;
  remove(id: string): Promise<boolean>;
  send(id: string, input: RoomSend): Promise<boolean>;
  openAgenda(id: string, title: string): Promise<boolean>;
  closeAgenda(id: string, agendaId: string, result: string | null): Promise<boolean>;
  /** 공통 지침·결정사항을 적고 고치고 뺀다. 실패하면 ChatError를 던진다(창이 까닭을 보인다). */
  addRule(id: string, input: ChatRoomRuleInput): Promise<void>;
  updateRule(id: string, ruleId: string, patch: ChatRoomRulePatch): Promise<void>;
  removeRule(id: string, ruleId: string, expectedVersion: number): Promise<void>;
  /** 그 답을 멈춘다. 지금까지 한 일은 남는다. */
  stop(message: Pick<ChatRoomMessage, "chatId" | "pending">): Promise<void>;
  answer(chatId: string, input: ChatAnswerInput): Promise<boolean>;
  resolve(chatId: string, action: "recheck" | "acknowledge"): Promise<boolean>;
  /** 다른 PC로 바뀌었다. 앞 PC의 대화방을 걷는다. */
  forget(): void;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
const pcId = () => useChat.getState().pc?.id;
const roomUrl = (id: string, rest = "") => `${API}/${encodeURIComponent(id)}${rest}`;
/** 보낸 말이 닿았는지 알 수 없는 실패. 같은 말을 다시 보낼 때 같은 요청 번호를 써야 두 번 실행되지 않는다. */
const isLost = (error: unknown) => error instanceof ChatError && (error.status === 0 || error.status === 502 || error.status === 504 || error.code === "PC_TIMEOUT");
const lostSends = new Map<string, { body: string; requestId: string }>();
/** 늦게 온 옛 답이 새 답을 덮지 않게, 방마다 마지막으로 받아들인 요청의 순서를 둔다. */
const received = new Map<string, number>();

export const useMessenger = create<MessengerState>((set, get) => {
  const accept = (detail: ChatRoomDetail | null, sent = Number.MAX_SAFE_INTEGER) => {
    if (!detail) return;
    set((state) => {
      const held = state.details[detail.room.id];
      if (held && detail.revision < held.revision && sent < (received.get(detail.room.id) ?? 0)) return {};
      received.set(detail.room.id, sent);
      const known = state.rooms.some((room) => room.id === detail.room.id);
      const rooms = (known ? state.rooms.map((room) => (room.id === detail.room.id ? detail.room : room)) : [detail.room, ...state.rooms])
        .sort((a, b) => b.lastMessageAt - a.lastMessageAt || (a.id < b.id ? 1 : -1));
      return { details: { ...state.details, [detail.room.id]: detail }, rooms, supported: true };
    });
  };
  const fail = (error: unknown) => set({ notice: messageOf(error), ...(error instanceof ChatError && error.status === 0 ? { offline: true } : {}) });
  /** 방을 바꾸는 요청 하나. 답으로 온 방을 화면에 반영한다. */
  const act = async (url: string, body: unknown, timeoutMs?: number): Promise<ChatRoomDetail | null> => {
    try {
      const answer = await chatRequest<ChatRoomDetail>(url, { body, pc: pcId(), ...(timeoutMs ? { timeoutMs } : {}) });
      accept(answer.data, answer.sent);
      return answer.data;
    } catch (error) { fail(error); return null; }
  };
  const drop = (id: string) => set((state) => {
    const { [id]: _gone, ...details } = state.details;
    const selected = state.selected === id ? null : state.selected;
    if (selected !== state.selected) writePrefs(selected);
    return { details, rooms: state.rooms.filter((room) => room.id !== id), selected, dialog: state.dialog?.mode === "settings" && state.dialog.id === id ? null : state.dialog };
  });

  return {
    supported: null, loaded: false, offline: false, rooms: [], listTag: null, details: {}, failedRoom: null, selected: readPrefs(), dialog: null, posting: false, notice: null,

    async refresh() {
      const pc = pcId();
      try {
        const { data, etag, sent } = await chatRequest<ChatRoomsResponse>(API, { etag: get().loaded ? get().listTag : null, pc });
        if (pcId() !== pc) return;
        if (!data) { if (get().offline) set({ offline: false }); return; }
        set((state) => {
          if (sent < (received.get("") ?? 0)) return {};
          received.set("", sent);
          const supported = data.supported !== false;
          // 고른 방이 사라졌으면(다른 화면에서 지움) 빈 화면으로 돌아간다.
          const gone = state.selected !== null && state.loaded && !data.items.some((room) => room.id === state.selected);
          if (gone) writePrefs(null);
          return { supported, loaded: true, offline: false, rooms: data.items, listTag: etag ?? `"${data.revision}"`, ...(gone ? { selected: null } : {}) };
        });
      } catch (error) {
        // 대화방을 모르는 옛 서버나 옛 PC는 그 경로를 채팅 ID로 읽어 「없다」고 답한다.
        if (error instanceof ChatError && (error.status === 404 || error.status === 403 || error.status === 405)) { if (get().supported === null) set({ supported: false, loaded: true }); }
        else if (error instanceof ChatError && (error.status === 0 || error.status >= 502)) set({ offline: true });
      }
    },

    async load(id) {
      const held = get().details[id], pc = pcId();
      try {
        const answer = await chatRequest<ChatRoomDetail>(roomUrl(id), { etag: held ? `"${held.revision}"` : null, pc });
        if (pc !== pcId()) return;
        accept(answer.data, answer.sent);
        if (get().failedRoom === id) set({ failedRoom: null });
      } catch (error) {
        if (pc !== pcId()) return;
        if (error instanceof ChatError && error.status === 404) drop(id);
        else if (get().selected === id) set({ failedRoom: id });
      }
    },

    select(id) { writePrefs(id); set({ selected: id }); if (id) void get().load(id); },
    show(dialog) { set({ dialog }); },
    say(text) { set({ notice: text }); },

    async create(input) {
      const { data, sent } = await chatRequest<ChatRoomDetail>(API, { body: input, pc: pcId(), timeoutMs: 30_000 });
      if (!data) throw new ChatError("대화방을 만들지 못했습니다.", 500);
      accept(data, sent);
      get().select(data.room.id);
      return data.room;
    },

    async update(id, patch) {
      const { data, sent } = await chatRequest<ChatRoomDetail>(roomUrl(id), { body: patch, pc: pcId(), timeoutMs: 30_000 });
      if (!data) throw new ChatError("대화방을 고치지 못했습니다.", 500);
      accept(data, sent);
      return data.room;
    },

    async remove(id) {
      try {
        await chatRequest<ChatRoomDeleted>(roomUrl(id, "/delete"), { body: {}, pc: pcId(), timeoutMs: 60_000 });
        drop(id);
        set({ listTag: null });
        void get().refresh();
        return true;
      } catch (error) { fail(error); return false; }
    },

    async send(id, input) {
      if (get().posting) return false;
      const body = { text: input.text, attachments: input.attachments, ...(input.to.length ? { to: input.to } : {}), ...(input.agenda ? { agenda: input.agenda } : {}) };
      const key = JSON.stringify(body), lost = lostSends.get(id);
      const requestId = lost?.body === key ? lost.requestId : `rsay_${crypto.randomUUID().replaceAll("-", "")}`;
      set({ posting: true, notice: null });
      try {
        const answer = await chatRequest<ChatRoomDetail>(roomUrl(id, "/messages"), { body: { ...body, requestId }, pc: pcId(), timeoutMs: 30_000 });
        lostSends.delete(id);
        accept(answer.data, answer.sent);
        return Boolean(answer.data);
      } catch (error) {
        if (isLost(error)) { lostSends.set(id, { body: key, requestId }); set({ notice: "보냈는지 확인하지 못했습니다. 그대로 다시 보내면 같은 요청으로 처리되어 두 번 실행되지 않습니다." }); void get().load(id); }
        else { lostSends.delete(id); fail(error); if (error instanceof ChatError && error.status === 409) void get().load(id); }
        return false;
      } finally { set({ posting: false }); }
    },

    async openAgenda(id, title) { return Boolean(await act(roomUrl(id, "/agendas"), { title })); },
    async closeAgenda(id, agendaId, result) { return Boolean(await act(roomUrl(id, `/agendas/${encodeURIComponent(agendaId)}/close`), { result })); },

    async addRule(id, input) { const { data, sent } = await chatRequest<ChatRoomDetail>(roomUrl(id, "/rules"), { body: input, pc: pcId() }); accept(data, sent); },
    async updateRule(id, ruleId, patch) { const { data, sent } = await chatRequest<ChatRoomDetail>(roomUrl(id, `/rules/${encodeURIComponent(ruleId)}`), { body: patch, pc: pcId() }); accept(data, sent); },
    async removeRule(id, ruleId, expectedVersion) { const { data, sent } = await chatRequest<ChatRoomDetail>(roomUrl(id, `/rules/${encodeURIComponent(ruleId)}/delete`), { body: { expectedVersion }, pc: pcId() }); accept(data, sent); },

    async stop(message) {
      if (!message.chatId) return;
      try { await chatRequest<ChatDetailResponse>(`${CHATS}/${encodeURIComponent(message.chatId)}/stop`, { body: message.pending ? { turnId: message.pending.turnId, runId: message.pending.runId } : {}, pc: pcId() }); }
      catch (error) { fail(error); }
      const room = get().selected;
      if (room) void get().load(room);
    },

    async answer(chatId, input) {
      const room = get().selected;
      const pending = room ? get().details[room]?.messages.findLast((message) => message.chatId === chatId && message.pending)?.pending : null;
      try {
        await chatRequest<ChatDetailResponse>(`${CHATS}/${encodeURIComponent(chatId)}/answer`, { body: { ...input, ...(pending ? { turnId: pending.turnId, runId: pending.runId } : {}) }, pc: pcId() });
        if (room) void get().load(room);
        return true;
      } catch (error) {
        // 닫힌 물음이었으면(만료·이미 답함) 화면을 다시 읽어 카드를 걷는다.
        fail(error);
        if (room) void get().load(room);
        return false;
      }
    },

    async resolve(chatId, action) {
      const room = get().selected;
      try {
        // 그 실행 채팅의 지금 경로 판을 알아야 확인을 받아 준다.
        const { data } = await chatRequest<ChatDetailResponse>(`${CHATS}/${encodeURIComponent(chatId)}`, { pc: pcId() });
        const turn = data?.thread.pendingTurn;
        if (!data || !turn) { if (room) void get().load(room); return false; }
        await chatRequest<ChatDetailResponse>(`${CHATS}/${encodeURIComponent(chatId)}/resolve`, { body: { turnId: turn.turnId, runId: turn.runId, expectedRouteVersion: data.thread.routeVersion ?? 0, action }, pc: pcId() });
        if (room) void get().load(room);
        return true;
      } catch (error) { fail(error); if (room) void get().load(room); return false; }
    },

    forget() { received.clear(); lostSends.clear(); set({ supported: null, loaded: false, offline: false, rooms: [], listTag: null, details: {}, failedRoom: null, dialog: null, notice: null }); },
  };
});

// 보내는 중에 새로 고치면 받아들여졌는지 알 수 없게 된다.
holdReload(() => useMessenger.getState().posting && "보내는 중인 메시지가 있습니다");

// 채팅하는 PC가 바뀌면 앞 PC의 대화방을 걷고 새로 읽는다.
useChat.subscribe((state, before) => {
  if ((state.pc?.id ?? null) === (before.pc?.id ?? null) || before.pc === null) return;
  useMessenger.getState().forget();
  void useMessenger.getState().refresh();
});

/** 뒤로 가기가 돌아올 자리의 이름. */
export const messengerPlace = () => useMessenger.getState().selected;
export function showMessengerPlace(item: string | null) {
  const state = useMessenger.getState();
  if (!item) { state.select(null); return; }
  if (!state.loaded || state.rooms.some((room) => room.id === item)) state.select(item);
}

// 다른 앱이 대화방을 열라고 한다.
onIntent("messenger", (intent) => useMessenger.getState().select(intent.room));
