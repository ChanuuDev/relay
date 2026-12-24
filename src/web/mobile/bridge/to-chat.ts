import type { ChatAttachment } from "@relay/core";
import { addPath, addText, useComposer } from "../../components/apps/chat-composer";
import { browserMode } from "../../lib/browser-mode";
import { agentProvider, draftKeyOf, useChat, type ChatBot } from "../../lib/chat";
import { useDesktop } from "../../lib/desktop-store";
import { peerPath } from "../../lib/files";

/** 지금 말을 걸 수 있는 봇 하나. provider를 주면 그 회사의 에이전트를 먼저 고른다. */
function pickBot(provider?: string): ChatBot | undefined {
  const ready = useChat.getState().bots.filter((bot) => bot.status !== "paused" && bot.status !== "offline");
  return ready.find((bot) => provider && agentProvider(bot.agent) === provider) ?? ready[0];
}

/** 새 대화를 열고 그 입력창의 열쇠를 준다. 말을 걸 봇이 없으면 null이다. */
async function startDraft(provider?: string): Promise<string | null> {
  // 이번에 채팅을 아직 열지 않았으면 봇 목록이 없다. 받아 온 뒤에 고른다.
  if (!useChat.getState().botsLoaded) await useChat.getState().refreshBots();
  const bot = pickBot(provider);
  if (!bot) return null;
  useChat.getState().draft(bot);
  return draftKeyOf({ kind: "draft", bot });
}

/** 다른 앱이 넘긴 파일을 보고 있는 대화의 입력창에 붙인다. 보고 있는 대화가 없으면 새 대화를 연다.
 *  붙일 수 있는 것은 채팅이 도는 PC의 파일이다. 다른 PC의 파일은 그 PC의 봇이 바로 여는 경로를 글에 넣는다. */
export async function attachHere(files: readonly ChatAttachment[]): Promise<void> {
  const key = draftKeyOf(useChat.getState().view) ?? await startDraft();
  if (key === null) return;
  const here = browserMode ? useChat.getState().pc?.id : undefined;
  for (const file of files) {
    const peer = peerPath(file.path);
    if (peer && peer.device !== here) addPath(key, peer.path);
    else useComposer.getState().add(key, [peer ? { ...file, path: peer.path } : file]);
  }
}

/** 다른 앱이 넘긴 글(커밋의 해시와 제목)을 보고 있는 대화의 입력창에 넣는다. 보고 있는 대화가 없으면 새 대화를 연다. */
export async function tellHere(text: string): Promise<void> {
  const key = draftKeyOf(useChat.getState().view) ?? await startDraft();
  if (key !== null) addText(key, text);
}

/** 이 항목을 붙인 새 대화를 연다. 보내기 전이라 봇은 채팅 화면에서 바꿀 수 있고, 적어 둔 초안은 그대로다.
 *  말을 걸 봇이 없으면 채팅만 열어 봇을 만들게 하고 false를 돌려준다. */
export async function takeToChat(item: ChatAttachment): Promise<boolean> {
  const key = await startDraft(item.provider);
  if (key !== null) useComposer.getState().add(key, [item]);
  useDesktop.getState().open("chat");
  return key !== null;
}
