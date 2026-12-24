import { NATIVE_BOT_ENGINE_LABELS, RelayError, type ChatBot, type NativeBotListResponse, type NativeBotPc, type NativeBotResponse, type NativeBotView } from "@relay/core";
import type { ChatLink } from "./chat-link";

type Pc = { id: string; name: string; online: boolean; chat: boolean };
type PeerBot = NativeBotView & { peer: { id: string; name: string; ready: boolean } };
/** 다른 PC의 봇과, 봇을 만들 수 있는 PC. here는 이 PC의 지금 이름이다. */
type Peers = { bots: PeerBot[]; pcs: NativeBotPc[]; here?: string };
const loading = new WeakMap<ChatLink, Promise<Peers>>();
const readyOn = (pc: Pick<NativeBotPc, "engines">, bot: Pick<NativeBotView, "engine">) => pc.engines.some((item) => item.engine === bot.engine && item.ok);

/** 채팅 공유를 켠 PC가 직접 돌려준 목록만 합친다. localOnly는 PC 사이에서 재귀 조회를 막는다. */
async function discover(link: ChatLink): Promise<Peers> {
  const pcs = await link.call<{ items: Pc[] }>("/api/v1/pcs", undefined, { timeoutMs: 3000 });
  const peers = pcs.items.filter((pc) => pc.id !== link.deviceId && pc.online && pc.chat);
  const lists = await Promise.all(peers.map(async (pc) => {
    try {
      const data = await link.call<NativeBotListResponse & { deviceId?: string }>(
        `/api/v1/pcs/${encodeURIComponent(pc.id)}/bots/native?localOnly=1`, undefined, { timeoutMs: 5000 });
      if (data.deviceId !== pc.id) return null;
      return { pc: { id: pc.id, name: pc.name, engines: data.engines }, bots: data.items.map((bot) => ({ ...bot, peer: { id: pc.id, name: pc.name, ready: readyOn(data, bot) } })) };
    } catch { return null; } // 한 PC가 끊겨도 다른 PC의 목록은 그대로 쓴다.
  }));
  const found = lists.filter((item) => item !== null);
  const bots = found.flatMap((item) => item.bots), ids = new Set<string>(), duplicate = new Set<string>();
  for (const bot of bots) {
    if (ids.has(bot.id)) duplicate.add(bot.id);
    ids.add(bot.id);
  }
  const here = pcs.items.find((pc) => pc.id === link.deviceId)?.name;
  return { bots: bots.filter((bot) => !duplicate.has(bot.id)), pcs: found.map((item) => item.pc), ...(here ? { here } : {}) };
}

export function peersOf(link?: ChatLink): Promise<Peers> {
  if (!link || link.local) return Promise.resolve({ bots: [], pcs: [] });
  let pending = loading.get(link);
  if (!pending) {
    pending = discover(link).catch((): Peers => ({ bots: [], pcs: [] })).finally(() => loading.delete(link));
    loading.set(link, pending);
  }
  return pending;
}
export const peerBots = async (link?: ChatLink): Promise<PeerBot[]> => (await peersOf(link)).bots;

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

/** 봇이 아니라 PC를 짚은 요청(모델 목록, 에이전트 전환 확인)을 그 PC로 한 번 전달한다. 옛 PC도 알아듣도록 받는 PC의 API 모양 그대로 보낸다. */
export async function peerPcRequest<T>(link: ChatLink | undefined, owner: string, pathname: string, query: Record<string, string> = {}, body?: unknown): Promise<{ data: T; pc: NativeBotPc }> {
  const pc = (await peersOf(link)).pcs.find((item) => item.id === owner);
  if (!link || !pc) throw new RelayError("NOT_FOUND", "고른 PC의 연결과 채팅 공유 설정을 확인해 주세요.", 3, 404);
  const search = new URLSearchParams(query).toString();
  const path = `/api/v1/pcs/${encodeURIComponent(pc.id)}${pathname.slice("/api/v1".length)}${search ? `?${search}` : ""}`;
  return { data: await link.call<T>(path, body, { timeoutMs: 20000 }), pc };
}

/** 고른 PC에 봇을 만든다. owner를 함께 보내 다른 PC가 받으면 만들지 않는다. */
export async function peerCreate(link: ChatLink, owner: string, pathname: string, body: unknown): Promise<NativeBotResponse> {
  const { data, pc } = await peerPcRequest<NativeBotResponse>(link, owner, pathname, { owner, localOnly: "1" }, body ?? null);
  // 만들기 전에 읽기 시작한 목록을 나눠 쓰지 않는다. 새 봇이 빠진 목록이 뒤늦게 보이지 않게 한다.
  loading.delete(link);
  return { ...data, bot: { ...data.bot, peer: { id: pc.id, name: pc.name, ready: readyOn(pc, data.bot) } } };
}
