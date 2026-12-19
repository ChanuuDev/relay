import { useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import type { ChatListResponse, ChatRoomDetail, ChatRoomsResponse, NativeBotView } from "@relay/core";
import { useDesktop } from "../../lib/desktop-store";
import { useNativeBots } from "../../lib/native-bots";
import { officeBots, workStateLabel, type BotWork } from "../../lib/office/bots";
import { resource } from "../../lib/queries";
import { openWork } from "./office-bot-card";

// Office와 같은 조회를 공유하되, PC나 계정이 바뀐 뒤에는 이전 응답을 재사용하지 않는다.
function watch<T>(url: string, active: boolean, generation: number) {
  const query = resource<T>(url, active);
  return { ...query, queryKey: generation ? [...query.queryKey, String(generation)] : query.queryKey, refetchInterval: 4000 };
}

function agendaTitle(detail: ChatRoomDetail, botId: string) {
  const live = detail.messages.filter((message) => message.role === "bot" && message.botId === botId && message.state === "working");
  if (live.length !== 1) return;
  const agenda = detail.agendas.find((item) => item.id === live[0]!.agendaId && item.state === "open");
  return agenda && `#${agenda.number} ${agenda.title}`;
}

export function useBotsActivity(items: NativeBotView[], home: boolean, mobile: boolean) {
  const generation = useNativeBots((state) => state.generation);
  const visible = useDesktop((state) => state.windows.bots.open && !state.windows.bots.minimized && (!mobile || state.focused === "bots"));
  const active = home && visible && items.length > 0;
  const [expanded, expand] = useState<string | null>(null);
  const [excluded, exclude] = useState<string[]>([]);
  useEffect(() => { expand(null); exclude([]); }, [generation, home]);

  const chats = useQuery(watch<ChatListResponse>("/api/v1/chats", active, generation));
  const rooms = useQuery(watch<ChatRoomsResponse>("/api/v1/chats/rooms", active, generation));
  const crew = officeBots(items, chats.isError ? [] : chats.data?.items ?? [], rooms.isError ? [] : rooms.data?.items ?? [], Date.now());
  const places = crew.find((bot) => bot.id === expanded)?.works.filter((work) => work.kind === "room" && !excluded.includes(work.id)).slice(0, 4) ?? [];
  const details = useQueries({ queries: places.map((work) => watch<ChatRoomDetail>(`/api/v1/chats/rooms/${encodeURIComponent(work.id)}`, active, generation)) });
  const titles = new Map<string, string>();
  const denied: string[] = [];
  details.forEach((result, i) => {
    const work = places[i]!;
    if (result.isError) {
      if (result.error instanceof Error && [401, 403, 404, 410].includes(Number(result.error.cause))) denied.push(work.id);
    } else if (result.data && expanded) {
      const title = agendaTitle(result.data, expanded);
      if (title) titles.set(work.id, title);
    }
  });
  // 상세에서 먼저 삭제·접근 거절을 알게 된 방은 목록이 뒤따라오기 전에도 숨긴다.
  useEffect(() => {
    if (denied.length) exclude((last) => [...last, ...denied]);
  }, [denied]);

  const works = new Map<string, BotWork[]>(), questions = new Set<string>();
  const asking = new Set<string>(), writing = new Set<string>();
  for (const bot of crew) {
    const current = bot.works.filter((work) => work.kind !== "room" || (!excluded.includes(work.id) && !denied.includes(work.id)));
    works.set(bot.id, current);
    for (const work of current) if (work.state === "asking") { questions.add(work.key); asking.add(bot.id); }
    if (current.length && !asking.has(bot.id)) writing.add(bot.id);
  }
  const failed = chats.isError || rooms.isError || details.some((result) => result.isError) || excluded.some((id) => rooms.data?.items.some((room) => room.id === id));
  async function retry() {
    await Promise.all([chats.refetch(), rooms.refetch(), ...details.filter((result) => result.isError).map((result) => result.refetch())]);
    exclude([]);
  }
  return { generation, expanded, expand, works, titles, questions, asking, writing, failed, retry };
}

export type BotsActivity = ReturnType<typeof useBotsActivity>;

export function WorkList({ works, titles }: { works: BotWork[]; titles: Map<string, string> }) {
  return <ul className="bots-works" aria-label="진행 중인 대화">
    {works.map((work) => {
      const room = work.kind === "room";
      return <li key={work.key}><button type="button" data-work={work.key} data-state={work.state} onClick={() => void openWork(work)}>
        <img src={room ? "/icons/messenger.png" : "/icons/chat.png"} width={28} height={28} alt="" />
        <span><strong>{room ? work.place : work.title}</strong><small>{room ? titles.get(work.id) ?? work.title : work.kind === "chat" ? "개인 채팅" : work.place}</small></span>
        <em>{workStateLabel(work.state)}</em><ChevronRight aria-hidden="true" />
      </button></li>;
    })}
  </ul>;
}
