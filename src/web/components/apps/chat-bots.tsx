import { useMemo } from "react";
import { create } from "zustand";
import { AnimatePresence, motion } from "framer-motion";
import { Pause, ShieldQuestion, TriangleAlert } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_OBJECTS, relativeTime } from "@relay/core";
import { useChat, type ChatBot, type ChatThread } from "../../lib/chat";
import { countWork, WORK_LABELS, workState } from "../../lib/chat-status";
import { MOTION, reduced } from "../../lib/motion";
import { NATIVE_ADAPTER, nativeBotId, useNativeBots } from "../../lib/native-bots";
export { BotProfile as BotMark } from "./bot-profile";
import type { BotSettingsTarget } from "./chat-bot-settings";

/* 데스크톱 채팅 창과 모바일 채팅 화면이 함께 쓰는 봇 목록의 부품. */

/** Relay 봇 만들기·설정 창. 사이드바, 대화 머리, 거부된 것 안내가 함께 연다. */
export const useBotDialog = create<{ target: BotSettingsTarget | null; open(target: BotSettingsTarget): void; close(): void }>((set) => ({
  target: null,
  open(target) { set({ target }); },
  close() { set({ target: null }); },
}));
export const openBotSettings = (targetId: string) => { const id = nativeBotId(targetId); if (id) useBotDialog.getState().open({ mode: "edit", id }); };

/** 목록에 보일 봇. 에이전트 CLI를 쓸 수 없으면 서버가 Relay 봇을 채팅 목록에서 빼고, 다른 앱의 봇을 찾는 동안에는 목록이 늦게 온다.
 *  설정을 고치고 바로 채팅할 수 있게 여기서 다시 보인다. */
export function useListedBots() {
  const bots = useChat((state) => state.bots);
  const owned = useNativeBots((state) => state.items);
  const engines = useNativeBots((state) => state.engines);
  const listed = useMemo(() => {
    const unusable = new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine));
    const known = new Set(bots.filter((bot) => bot.adapterId === NATIVE_ADAPTER).map((bot) => bot.id));
    const hidden = owned.filter((bot) => !known.has(`${NATIVE_ADAPTER}:${bot.id}`)).map((bot): ChatBot => ({
      id: `${NATIVE_ADAPTER}:${bot.id}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], ...(bot.description ? { description: bot.description } : {}), ...(bot.peer ? { deviceName: bot.peer.name } : {}), status: !bot.enabled ? "paused" : (bot.peer ? !bot.peer.ready : unusable.has(bot.engine)) ? "offline" : "online",
    }));
    return hidden.length ? [...hidden, ...bots] : bots;
  }, [bots, owned, engines]);
  return { listed, owned, engines };
}

/** 봇을 쓸 수 없는 까닭들. 없으면 빈 배열이다. */
export function useBotTrouble(owned: ReturnType<typeof useListedBots>["owned"], engines: ReturnType<typeof useListedBots>["engines"]) {
  const broken: string[] = [];
  const idle = (engines ?? []).find((item) => !item.ok && owned.some((bot) => !bot.peer && bot.engine === item.engine && bot.enabled));
  if (idle) broken.unshift(idle.reason ?? `${NATIVE_BOT_ENGINE_OBJECTS[idle.engine]} 쓸 수 없습니다.`);
  return broken;
}

/** 봇이 화면의 허락을 기다린다는 표시. */
/* 목록은 물음이 있는지만 안다. 허락인지 질문인지는 채팅을 열어야 보이므로 둘을 아우르는 말로 적는다. */
export const ASKING_LABEL = "허락이나 답변을 기다리는 중";
export const AskingMark = () => <span className="chat-asking" role="img" aria-label={ASKING_LABEL} data-tooltip={ASKING_LABEL}><ShieldQuestion aria-hidden="true" /></span>;

const WORK_ICONS = { working: null, asking: ShieldQuestion, stopped: Pause, failed: TriangleAlert };

/** 채팅 한 줄의 상태 표시. 알릴 것이 없으면 그리지 않는다. */
export function ThreadMark({ thread }: { thread: ChatThread }) {
  const state = workState(thread);
  if (state === "asking") return <AskingMark />;
  if (state === "working") return <span className="chat-dot" data-state="working" role="img" aria-label="생각 중..." />;
  if (!state) return null;
  const Icon = WORK_ICONS[state];
  return <span className="chat-thread-mark" data-state={state} role="img" aria-label={WORK_LABELS[state]}><Icon aria-hidden="true" /></span>;
}

/** 스페이스나 봇의 채팅을 상태별로 센 배지. 하나도 없는 상태는 보이지 않고, 툴팁에서 어느 채팅인지 알려 준다. */
export function WorkBadges({ threads }: { threads: readonly ChatThread[] }) {
  const counts = countWork(threads), still = reduced(), away = still ? { opacity: 0 } : { opacity: 0, scale: .6 };
  return <span className="chat-work" data-empty={counts.length ? undefined : ""}><AnimatePresence initial={false}>
    {counts.map(({ state, count, label, hint }) => { const Icon = WORK_ICONS[state];
      return <motion.span key={state} className="chat-work-badge" data-state={state} role="img" aria-label={label} data-tooltip={hint}
        initial={away} animate={still ? { opacity: 1 } : { opacity: 1, scale: 1 }} exit={away} transition={{ duration: still ? 0 : MOTION.fast }}>
        {Icon ? <><Icon aria-hidden="true" />{count}</> : `+${count}`}</motion.span>; })}
  </AnimatePresence></span>;
}

/** 「3분 전」처럼 지금부터의 거리. */
export const agoOf = (at: number) => relativeTime(new Date(at).toISOString());
