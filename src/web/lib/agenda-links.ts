import { useEffect } from "react";
import { create } from "zustand";
import type { ChatRoomDetail, ChatRoomLinkKind, ChatRoomLinked, ChatRoomLinksResponse } from "@relay/core";
import { ChatError, chatRequest, useChat } from "./chat";
import { useMessenger } from "./messenger";

/* Task·메모·일정에서 본 관련 안건과 담당 봇. 연결은 Messenger의 안건이 갖고 있고(`/api/v1/chats/rooms/links`), 여기서는 자료마다 모아 나눠 쓴다.
   대화방이 없는 저장소나 이 경로를 모르는 옛 서버에서는 아무것도 보이지 않는다. */

const API = "/api/v1/chats/rooms";
const POLL_MS = 15_000;
const NONE: ChatRoomLinked[] = [];
const keyOf = (kind: ChatRoomLinkKind, id: string) => `${kind}:${id}`;

interface AgendaLinksState {
  /** null: 아직 모름 · false: 이 저장소에는 대화방이 없다. */
  supported: boolean | null;
  tag: string | null;
  of: Record<string, ChatRoomLinked[]>;
  refresh(): Promise<void>;
  /** 안건에 잇거나 담당을 바꾼다. bot이 null이면 담당을 비운다. 실패하면 ChatError를 던진다(부른 화면이 까닭을 보인다). */
  link(room: string, agenda: string, input: { kind: ChatRoomLinkKind; id: string; title: string; bot: string | null }): Promise<void>;
  unlink(room: string, agenda: string, input: { kind: ChatRoomLinkKind; id: string }): Promise<void>;
  forget(): void;
}

/** 늦게 온 옛 답이 새 답을 덮지 않게 한다. */
let received = 0;
const pcId = () => useChat.getState().pc?.id;

export const useAgendaLinks = create<AgendaLinksState>((set, get) => {
  const change = async (room: string, agenda: string, rest: string, body: unknown) => {
    await chatRequest<ChatRoomDetail>(`${API}/${encodeURIComponent(room)}/agendas/${encodeURIComponent(agenda)}/links${rest}`, { body, pc: pcId() });
    await get().refresh();
    if (useMessenger.getState().details[room]) void useMessenger.getState().load(room);
  };
  return {
    supported: null, tag: null, of: {},
    async refresh() {
      const pc = pcId();
      try {
        const { data, etag, sent } = await chatRequest<ChatRoomLinksResponse>(`${API}/links`, { etag: get().tag, pc });
        if (pcId() !== pc || !data || sent < received) return;
        received = sent;
        const of: Record<string, ChatRoomLinked[]> = {};
        for (const item of data.items) (of[keyOf(item.link.kind, item.link.id)] ??= []).push(item);
        set({ supported: data.supported !== false, tag: etag, of });
      } catch (error) {
        // 이 경로를 모르는 옛 서버나 옛 PC는 「links」를 방 ID로 읽어 「없다」고 답한다.
        if (error instanceof ChatError && [403, 404, 405].includes(error.status) && get().supported === null) set({ supported: false });
      }
    },
    link: (room, agenda, input) => change(room, agenda, "", input),
    unlink: (room, agenda, input) => change(room, agenda, "/remove", input),
    forget() { received = 0; set({ supported: null, tag: null, of: {} }); },
  };
});

useChat.subscribe((state, before) => {
  if ((state.pc?.id ?? null) === (before.pc?.id ?? null) || before.pc === null) return;
  useAgendaLinks.getState().forget();
  if (watchers) void useAgendaLinks.getState().refresh();
});

let watchers = 0, timer = 0;
const tick = () => { if (document.visibilityState === "visible") void useAgendaLinks.getState().refresh(); };
/** 연결을 보이는 화면이 열려 있는 동안 맞춘다. 여러 화면이 함께 불러도 묻기는 한 번씩이다. */
export function useAgendaWatch() {
  useEffect(() => {
    watchers += 1;
    if (watchers === 1) {
      // 봇이 있는 PC를 아직 모르면 채팅 목록으로 먼저 알아 온다.
      void (useChat.getState().pc ? Promise.resolve() : useChat.getState().refresh()).then(tick);
      timer = window.setInterval(tick, POLL_MS);
      document.addEventListener("visibilitychange", tick);
    }
    return () => {
      watchers -= 1;
      if (!watchers) { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); }
    };
  }, []);
}

/** 이 자료에 이어진 안건들(열린 안건이 앞). */
export const useAgendasOf = (kind: ChatRoomLinkKind, id: string | undefined): ChatRoomLinked[] => useAgendaLinks((state) => (id ? state.of[keyOf(kind, id)] ?? NONE : NONE));
/** 담당 봇의 이름(겹치지 않게, 열린 안건의 것부터). */
export const botNamesOf = (linked: readonly ChatRoomLinked[]): string[] => [...new Set(linked.flatMap((item) => (item.link.bot ? [item.link.bot.name] : [])))];
