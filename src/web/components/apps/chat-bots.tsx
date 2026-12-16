import { useMemo } from "react";
import { create } from "zustand";
import { Bot, ShieldQuestion } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_OBJECTS, relativeTime } from "@relay/core";
import { agentProvider, useChat, type ChatBot } from "../../lib/chat";
import { NATIVE_ADAPTER, nativeBotId, useNativeBots } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import type { BotSettingsTarget } from "./chat-bot-settings";

/* 데스크톱 채팅 창과 모바일 채팅 화면이 함께 쓰는 봇 목록의 부품. */

/** Relay 봇 만들기·설정 창. 사이드바, 대화 머리, 거부된 것 안내가 함께 연다. */
export const useBotDialog = create<{ target: BotSettingsTarget | null; open(target: BotSettingsTarget): void; close(): void }>((set) => ({
  target: null,
  open(target) { set({ target }); },
  close() { set({ target: null }); },
}));
export const openBotSettings = (targetId: string) => { const id = nativeBotId(targetId); if (id) useBotDialog.getState().open({ mode: "edit", id }); };

/** 봇의 얼굴: 봇을 돌리는 에이전트의 표식. 모르는 에이전트는 봇 그림이다. */
export function BotMark({ agent, size = 20 }: { agent?: string | null; size?: number }) {
  const provider = agentProvider(agent);
  return provider
    ? <img className="chat-mark" src={providerIcon(provider)} alt="" width={size} height={size} draggable={false} decoding="async" />
    : <span className="chat-mark chat-mark-plain" style={{ width: size, height: size }} aria-hidden="true"><Bot /></span>;
}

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
      id: `${NATIVE_ADAPTER}:${bot.id}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], ...(bot.description ? { description: bot.description } : {}), status: !bot.enabled ? "paused" : unusable.has(bot.engine) ? "offline" : "online",
    }));
    return hidden.length ? [...hidden, ...bots] : bots;
  }, [bots, owned, engines]);
  return { listed, owned, engines };
}

/** 봇을 쓸 수 없는 까닭들. 없으면 빈 배열이다. */
export function useBotTrouble(owned: ReturnType<typeof useListedBots>["owned"], engines: ReturnType<typeof useListedBots>["engines"]) {
  const adapters = useChat((state) => state.adapters);
  const broken = adapters.filter((adapter) => !adapter.ok && adapter.reason && adapter.id === "orca").map((adapter) => adapter.reason!);
  const idle = (engines ?? []).find((item) => !item.ok && owned.some((bot) => bot.engine === item.engine && bot.enabled));
  if (idle) broken.unshift(idle.reason ?? `${NATIVE_BOT_ENGINE_OBJECTS[idle.engine]} 쓸 수 없습니다.`);
  return broken;
}

/** 봇이 화면의 허락을 기다린다는 표시. */
/* 목록은 물음이 있는지만 안다. 허락인지 질문인지는 채팅을 열어야 보이므로 둘을 아우르는 말로 적는다. */
export const ASKING_LABEL = "허락이나 답변을 기다리는 중";
export const AskingMark = () => <span className="chat-asking" role="img" aria-label={ASKING_LABEL} title={ASKING_LABEL}><ShieldQuestion aria-hidden="true" /></span>;

/** 「3분 전」처럼 지금부터의 거리. */
export const agoOf = (at: number) => relativeTime(new Date(at).toISOString());
