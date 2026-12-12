import { agentProvider, useChat, type ChatBot } from "../../lib/chat";
import type { ChatAttachment } from "@relay/core";
import { useComposer } from "../../components/apps/chat-composer";
import { useDesktop } from "../../lib/desktop-store";

/** 지금 말을 걸 수 있는 봇 하나. provider를 주면 그 회사의 에이전트를 먼저 고른다. */
function pickBot(provider?: string): ChatBot | undefined {
  const ready = useChat.getState().bots.filter((bot) => bot.status !== "paused" && bot.status !== "offline");
  return ready.find((bot) => provider && agentProvider(bot.agent) === provider) ?? ready[0];
}

/** 이 항목을 붙인 새 대화를 연다. 보내기 전이라 봇은 채팅 화면에서 바꿀 수 있고, 적어 둔 초안은 그대로다.
 *  말을 걸 봇이 없으면 채팅만 열어 봇을 만들게 하고 false를 돌려준다. */
export async function takeToChat(item: ChatAttachment): Promise<boolean> {
  // 이번에 채팅을 아직 열지 않았으면 봇 목록이 없다. 받아 온 뒤에 고른다.
  if (!useChat.getState().botsLoaded) await useChat.getState().refreshBots();
  const bot = pickBot(item.provider);
  if (bot) { useComposer.getState().add(`draft:${bot.id}`, [item]); useChat.getState().draft(bot); }
  useDesktop.getState().open("chat");
  return bot !== undefined;
}
