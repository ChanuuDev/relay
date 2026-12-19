import type { ChatRoomLinkKind, ChatRoomLinked, ChatRoomLinksResponse } from "@relay/core";
import { turnGuard } from "../bots/native/materials";
import type { Config } from "../config";
import { ChatLink } from "./chat-link";

/**
 * Task나 일정을 보일 때 함께 보일 관련 안건과 담당 봇. 대화방이 없는 저장소나 닿지 않는 저장소에서는 그 자료만 보인다(null).
 * 봇의 차례에서는 다른 방의 일이 드러나지 않게 묻지 않는다. 그 봇은 `relay room`으로 자기 방의 안건을 본다.
 */
export async function agendasOf(config: Config, kind: ChatRoomLinkKind, id: string): Promise<ChatRoomLinked[] | null> {
  if (!config.chat || turnGuard(config)) return null;
  try { return (await new ChatLink(config).call<ChatRoomLinksResponse>(`/api/v1/chats/rooms/links?${new URLSearchParams({ kind, id })}`, undefined, { timeoutMs: 4_000 })).items; }
  catch { return null; }
}

export const agendaLinkLines = (linked: readonly ChatRoomLinked[] | null): string[] => (linked?.length ? ["", "## 관련 주제 (Messenger)", "",
  ...linked.map(({ room, agenda, link }) => `- 「${room.name}」 주제 #${agenda.number} ${agenda.title} · ${agenda.state === "open" ? "진행 중" : "끝남"}${link.bot ? ` · 담당 봇 ${link.bot.name}` : ""}`)] : []);
