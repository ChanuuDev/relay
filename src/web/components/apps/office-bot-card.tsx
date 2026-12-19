import { useQueries } from "@tanstack/react-query";
import { Bot, CalendarClock, ChevronRight, Crown, MessageSquare, MessagesSquare, Send, SlidersHorizontal, X, type LucideIcon } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, type ChatRoomDetail } from "@relay/core";
import { Button } from "../ui/button";
import { openApp } from "../../lib/app-intent";
import { relativeTime } from "../../lib/format";
import { providerIcon } from "../../lib/planner";
import { resource } from "../../lib/queries";
import { BOT_STATE_LABELS, workStateLabel, type BotRoom, type BotWork, type OfficeBot } from "../../lib/office/bots";

/* 사무실에서 고른 봇: 캐릭터는 하나지만 여러 대화방·채팅에서 함께 일할 수 있으므로, 어디서 무슨 일을 어디까지 했는지를 곳마다 한 줄씩 보인다.
   줄을 누르면 그 대화방이나 채팅이 열린다. 세션 기록과 세션 조작은 여기에 없다(Sessions 앱이 맡는다). */

const WORK_ICONS: Record<BotWork["kind"], LucideIcon> = { room: MessagesSquare, chat: MessageSquare, schedule: CalendarClock, delivery: Send };
export const openWork = (work: Pick<BotWork, "kind" | "id">) => (work.kind === "room" ? openApp("messenger", { room: work.id }) : openApp("chat", { thread: work.id }));
const iso = (at: number) => new Date(at).toISOString();

/** 대화방에서 이 봇이 지금 어디까지 했는지: 열린 안건과, 답하는 중인 말의 진행(쓴 도구·기다리는 까닭). */
function roomProgress(detail: ChatRoomDetail | undefined, botId: string) {
  if (!detail) return null;
  const live = [...detail.messages].reverse().find((message) => message.role === "bot" && message.botId === botId && message.state === "working");
  const agenda = detail.agendas.find((item) => item.id === live?.agendaId && item.state === "open") ?? [...detail.agendas].reverse().find((item) => item.state === "open");
  const activity = live?.activity;
  const step = !activity ? null
    : activity.asks?.length ? "화면의 답을 기다립니다"
    : activity.queued ? activity.waiting ?? "앞선 답이 끝나기를 기다립니다"
    : activity.tools > 0 ? `도구 ${activity.tools}번${activity.lastTool ? ` · ${activity.lastTool}` : ""}` : "답을 쓰는 중";
  return { agenda: agenda ? `#${agenda.number} ${agenda.title}` : null, step };
}

/** 미리보기가 제목을 되풀이할 뿐이면(첫 말이 곧 제목·안건인 때) 한 번만 보인다. */
const plain = (text: string) => text.replace(/(…|\.{3})$/, "").replace(/[^\p{L}\p{N}]/gu, "");
const echoes = (note: string, title: string) => { const a = plain(note), b = plain(title); return !a || b.includes(a) || a.includes(b); };

/** 지금 하는 일과 참여하는 대화방의 목록. 데스크톱의 카드와 모바일의 오른쪽 패널이 함께 쓴다. */
export function BotWorkList({ bot, active }: { bot: OfficeBot; active: boolean }) {
  const roomWorks = bot.works.filter((work) => work.kind === "room").slice(0, 4);
  const details = useQueries({ queries: roomWorks.map((work) => resource<ChatRoomDetail>(`/api/v1/chats/rooms/${encodeURIComponent(work.id)}`, active)) });
  const progressOf = (work: BotWork) => { const index = roomWorks.indexOf(work); return index < 0 ? null : roomProgress(details[index]?.data, bot.id); };
  const idle = bot.rooms.filter((room) => room.state === "idle");
  const roomNote = (room: BotRoom) => [room.manager ? "매니저" : "참여", room.openAgendas ? `열린 주제 ${room.openAgendas}개` : "열린 주제 없음", relativeTime(iso(room.at))].join(" · ");
  return <>
    <section className="office-card-section" aria-label="지금 하는 일">
      <h4>지금 하는 일{bot.works.length > 0 ? ` ${bot.works.length}곳` : ""}</h4>
      {bot.works.length > 0 ? <ul className="office-works">
        {bot.works.map((work) => {
          const Icon = WORK_ICONS[work.kind], progress = progressOf(work), title = progress?.agenda ?? work.title;
          return <li key={work.key}><button type="button" className="office-work" data-work={work.key} data-state={work.state} onClick={() => openWork(work)}>
            <span className="office-work-mark" aria-hidden="true"><Icon /></span>
            <span className="office-work-text">
              <strong>{work.place}<em data-state={work.state}>{workStateLabel(work.state)}</em></strong>
              <span>{title}</span>
              <small>{[progress?.step, echoes(work.note, title) ? "" : work.note].filter(Boolean).join(" · ") || relativeTime(iso(work.at))}</small>
            </span>
            <ChevronRight aria-hidden="true" />
          </button></li>;
        })}
      </ul> : <p className="office-card-empty">{bot.state === "home" ? "꺼 둔 봇입니다. Bots에서 켜면 다시 출근합니다."
        : bot.state === "working" || bot.state === "handoff" ? "답하는 중입니다. 어느 대화인지 곧 보입니다."
        : bot.lastAt ? `지금 맡은 일이 없습니다. 마지막으로 일한 때는 ${relativeTime(iso(bot.lastAt))}입니다.` : "아직 맡은 일이 없습니다."}</p>}
    </section>
    {idle.length > 0 && <section className="office-card-section" aria-label="참여하는 대화방">
      <h4>참여하는 대화방 {idle.length}곳</h4>
      <ul className="office-works">
        {idle.map((room) => <li key={room.id}><button type="button" className="office-work" data-room={room.id} data-state="idle" onClick={() => openApp("messenger", { room: room.id })}>
          <span className="office-work-mark" aria-hidden="true">{room.manager ? <Crown /> : <MessagesSquare />}</span>
          <span className="office-work-text"><strong>{room.name}</strong><small>{roomNote(room)}</small></span>
          <ChevronRight aria-hidden="true" />
        </button></li>)}
      </ul>
    </section>}
  </>;
}

/** 봇과 새 채팅 열기·봇 설정 열기. 세션을 바꾸는 일은 없다. */
export function BotCardActions({ bot }: { bot: OfficeBot }) {
  return <div className="office-card-actions">
    <Button type="button" variant="outline" size="sm" disabled={!bot.enabled} onClick={() => openApp("chat", { bot: bot.id, name: bot.name, agent: bot.engine })}><MessageSquare aria-hidden="true" />채팅</Button>
    <Button type="button" variant="outline" size="sm" onClick={() => openApp("bots", { act: "bot", id: bot.id })}><SlidersHorizontal aria-hidden="true" />봇 설정</Button>
  </div>;
}

export function BotMark({ bot, size = 28 }: { bot: Pick<OfficeBot, "engine">; size?: number }) {
  const provider = NATIVE_BOT_ENGINE_PROVIDERS[bot.engine];
  return provider ? <img className="office-card-mark" src={providerIcon(provider)} alt="" width={size} height={size} draggable={false} decoding="async" /> : <Bot aria-hidden="true" />;
}
export const botMeta = (bot: OfficeBot) => `${NATIVE_BOT_ENGINE_LABELS[bot.engine]} · ${BOT_STATE_LABELS[bot.state]}`;

/** 사무실 한쪽에 뜨는 봇 카드(데스크톱과 모바일 본문). */
export function OfficeBotCard({ bot, active, onClose }: { bot: OfficeBot; active: boolean; onClose(): void }) {
  return <aside className="office-card material-menu" data-bot={bot.id} data-state={bot.state} aria-label={`${bot.name}의 자리와 하는 일`} onPointerDown={(event) => event.stopPropagation()}
    onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
    <header className="office-card-head">
      <BotMark bot={bot} />
      <div className="office-card-title"><strong>{bot.name}</strong><span><i data-state={bot.state} aria-hidden="true" />{botMeta(bot)}</span></div>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="봇 카드 닫기" onClick={onClose}><X aria-hidden="true" /></Button>
    </header>
    {bot.description && <p className="office-card-note">{bot.description}</p>}
    <div className="office-card-scroll"><BotWorkList bot={bot} active={active} /></div>
    <BotCardActions bot={bot} />
  </aside>;
}
