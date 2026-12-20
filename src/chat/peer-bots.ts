import { NATIVE_BOT_ENGINE_LABELS, RelayError, type ChatBot, type NativeBotListResponse, type NativeBotView } from "@relay/core";
import type { ChatLink } from "./chat-link";

type Pc = { id: string; name: string; online: boolean; chat: boolean };
type PeerBot = NativeBotView & { peer: { id: string; name: string; ready: boolean } };
const loading = new WeakMap<ChatLink, Promise<PeerBot[]>>();

/** 채팅 공유를 켠 PC가 직접 돌려준 목록만 합친다. localOnly는 PC 사이에서 재귀 조회를 막는다. */
async function discover(link: ChatLink): Promise<PeerBot[]> {
  const pcs = await link.call<{ items: Pc[] }>("/api/v1/pcs", undefined, { timeoutMs: 3000 });
  const peers = pcs.items.filter((pc) => pc.id !== link.deviceId && pc.online && pc.chat);
  const lists = await Promise.all(peers.map(async (pc) => {
    try {
      const data = await link.call<NativeBotListResponse & { deviceId?: string }>(
        `/api/v1/pcs/${encodeURIComponent(pc.id)}/bots/native?localOnly=1`, undefined, { timeoutMs: 5000 });
      if (data.deviceId !== pc.id) return [];
      return data.items.map((bot) => ({ ...bot, peer: { id: pc.id, name: pc.name, ready: data.engines.some((item) => item.engine === bot.engine && item.ok) } }));
    } catch { return []; } // 한 PC가 끊겨도 다른 PC의 목록은 그대로 쓴다.
  }));
  const bots = lists.flat(), ids = new Set<string>(), duplicate = new Set<string>();
  for (const bot of bots) {
    if (ids.has(bot.id)) duplicate.add(bot.id);
    ids.add(bot.id);
  }
  return bots.filter((bot) => !duplicate.has(bot.id));
}

export function peerBots(link?: ChatLink): Promise<PeerBot[]> {
  if (!link || link.local) return Promise.resolve([]);
  let pending = loading.get(link);
  if (!pending) {
    pending = discover(link).catch(() => []).finally(() => loading.delete(link));
    loading.set(link, pending);
  }
  return pending;
}

export function peerTarget(bot: PeerBot): ChatBot {
  return {
    id: `native:${bot.id}`, adapterId: "native", name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine],
    description: bot.description, deviceName: bot.peer.name, status: !bot.enabled ? "paused" : bot.peer.ready ? "online" : "offline",
  };
}

/** 봇 ID가 붙은 요청만 해당 PC로 한 번 전달한다. 재시도하거나 다른 PC로 대체하지 않는다. */
export async function peerRequest(link: ChatLink, id: string, pathname: string, query: Record<string, string>, body: unknown) {
  const bot = (await peerBots(link)).find((item) => item.id === id);
  if (!bot || (query.owner && query.owner !== bot.peer.id)) throw new RelayError("NOT_FOUND", "봇이 있는 PC의 연결과 채팅 공유 설정을 확인해 주세요.", 3, 404);
  const search = new URLSearchParams({ ...query, owner: bot.peer.id, localOnly: "1" });
  const path = `/api/v1/pcs/${encodeURIComponent(bot.peer.id)}${pathname.slice("/api/v1".length)}?${search}`;
  const result = await link.call<{ bot?: NativeBotView }>(path, body, { timeoutMs: 20000 });
  if (result.bot?.id === id) result.bot.peer = bot.peer;
  return { status: 200, body: result };
}
