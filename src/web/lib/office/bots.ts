import { NATIVE_BOT_ENGINE_LABELS, type ChatRoom, type ChatThread, type NativeBotEngine, type NativeBotView } from "@relay/core";
import { hash } from "./look";
import type { OfficeSession, Tally } from "./sim";

/*
 * 사무실에 앉는 것은 세션이 아니라 Relay 봇이다. 봇마다 캐릭터 하나와 자기 책상 하나를 갖고, 지금 하는 일에 따라 방을 옮긴다.
 *   working  채팅이나 대화방에서 답하는 중        → 작업 방의 자기 책상
 *   blocked  허락이나 답을 기다리는 중(확인 필요) → 입력 대기 방
 *   handoff  전달받은 블루프린트를 처리하는 중     → 인계 방
 *   done     방금 일을 마침                       → 로비에서 잠깐 쉰다
 *   hall     쉬는 중                              → 홀
 *   home     꺼 둔 봇                             → 보이지 않고 수만 센다
 * 여러 방에서 함께 일해도 캐릭터는 하나이고, 방마다의 일은 works에 모아 고르면 보인다.
 */

export type BotState = Tally;
export const BOT_STATE_LABELS: Record<BotState, string> = { working: "작업 중", blocked: "확인 필요", handoff: "전달 작업", done: "방금 마침", hall: "쉬는 중", home: "꺼짐" };
export const BOT_STATE_HINTS: Record<BotState, string> = {
  working: "채팅이나 대화방에서 답하는 봇", blocked: "허락이나 답을 기다리는 봇", handoff: "전달받은 블루프린트를 처리하는 봇",
  done: "방금 일을 마치고 쉬는 봇", hall: "맡은 일이 없는 봇", home: "꺼 둔 봇",
};
/** 일을 마친 뒤 로비에서 쉬는 시간. 그 뒤에는 홀로 돌아간다. */
export const RECENT_MS = 3 * 60_000;

export type BotWorkKind = "room" | "chat" | "delivery" | "schedule";
/** 봇이 지금 하는 일 하나: 대화방 하나 또는 채팅 하나. */
export interface BotWork {
  key: string;
  kind: BotWorkKind;
  /** 대화방 ID 또는 채팅 ID */
  id: string;
  /** 어디서: 대화방 이름, 채팅은 「채팅」·「예약」·「전달」 */
  place: string;
  /** 무슨 일: 채팅 제목, 대화방은 열린 안건 수 */
  title: string;
  /** 마지막으로 오간 말의 앞부분 */
  note: string;
  state: "working" | "asking";
  /** 마지막으로 움직인 때(ms) */
  at: number;
}
/** 봇이 들어가 있는 대화방. 일하지 않는 방도 고르면 보인다. */
export interface BotRoom { id: string; name: string; manager: boolean; state: "working" | "asking" | "idle"; openAgendas: number; queued: number; preview: string; at: number }
export interface OfficeBot {
  id: string; name: string; description: string; engine: NativeBotEngine; enabled: boolean; createdAt: number;
  state: BotState;
  works: BotWork[];
  rooms: BotRoom[];
  /** 마지막으로 일한 때(ms). 일한 적이 없으면 null. */
  lastAt: number | null;
}

const WORK_PLACES: Record<Exclude<BotWorkKind, "room">, string> = { chat: "채팅", schedule: "예약", delivery: "전달" };
const botOf = (thread: Pick<ChatThread, "adapterId" | "targetId">) => (thread.adapterId === "native" && thread.targetId.startsWith("native:") ? thread.targetId.slice(7) : null);
const kindOf = (thread: Pick<ChatThread, "origin">): Exclude<BotWorkKind, "room"> => (thread.origin === "delivery" ? "delivery" : thread.origin === "schedule" ? "schedule" : "chat");

/** 봇 목록에 채팅과 대화방의 진행을 얹어, 봇마다 지금 어디서 무슨 일을 하는지 정한다. 만든 순서로 돌려준다. */
export function officeBots(bots: readonly NativeBotView[], threads: readonly ChatThread[], rooms: readonly ChatRoom[], now: number, finished?: ReadonlyMap<string, number>): OfficeBot[] {
  // finished: 보는 동안 일을 마친 봇 → 마친 때. 대화방의 일은 목록의 시각만으로는 누가 마쳤는지 알 수 없어 화면이 넘겨준다.
  const works = new Map<string, BotWork[]>(), member = new Map<string, BotRoom[]>(), last = new Map<string, number>(finished);
  const push = <T,>(map: Map<string, T[]>, id: string, item: T) => { const list = map.get(id); if (list) list.push(item); else map.set(id, [item]); };
  const seen = (id: string, at: number) => { if (at > (last.get(id) ?? 0)) last.set(id, at); };
  for (const thread of threads) {
    const id = botOf(thread);
    if (!id) continue;
    if (thread.messageCount > 0) seen(id, thread.lastMessageAt);
    if (thread.state !== "working") continue;
    const kind = kindOf(thread);
    push(works, id, { key: `thread:${thread.id}`, kind, id: thread.id, place: WORK_PLACES[kind], title: thread.title || "제목 없는 채팅", note: thread.preview, state: thread.asking ? "asking" : "working", at: thread.lastMessageAt });
  }
  for (const room of rooms) for (const bot of room.bots) {
    if (bot.missing) continue;
    const state = bot.asking ? "asking" : bot.busy ? "working" : "idle";
    push(member, bot.botId, { id: room.id, name: room.name, manager: bot.host, state, openAgendas: room.openAgendas, queued: room.queued ?? 0, preview: room.preview, at: room.lastMessageAt });
    if (state === "idle") continue;
    seen(bot.botId, room.lastMessageAt);
    push(works, bot.botId, { key: `room:${room.id}`, kind: "room", id: room.id, place: room.name, title: room.openAgendas ? `열린 안건 ${room.openAgendas}개` : "대화 중", note: room.preview, state, at: room.lastMessageAt });
  }
  return [...bots].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((bot): OfficeBot => {
    const mine = (works.get(bot.id) ?? []).sort((a, b) => Number(b.state === "asking") - Number(a.state === "asking") || b.at - a.at);
    const lastAt = last.get(bot.id) ?? null;
    // 목록이 아직 따라오지 못했어도 PC가 답하는 중이라고 알리면 일하는 것으로 본다.
    const busy = mine.length > 0 || bot.running > 0;
    const state: BotState = !bot.enabled && !busy ? "home"
      : mine.some((work) => work.state === "asking") ? "blocked"
      : busy ? (mine.length > 0 && mine.every((work) => work.kind === "delivery") ? "handoff" : "working")
      : lastAt !== null && now - lastAt < RECENT_MS ? "done" : "hall";
    return { id: bot.id, name: bot.name, description: bot.description ?? "", engine: bot.engine, enabled: bot.enabled, createdAt: bot.createdAt, state, works: mine,
      rooms: (member.get(bot.id) ?? []).sort((a, b) => Number(b.state !== "idle") - Number(a.state !== "idle") || b.at - a.at), lastAt };
  });
}

/** 머리 위 말풍선과 목록에 적을 한 줄: 「대화방 · 하는 일」. 일이 여럿이면 가장 급한 것과 나머지 수. */
export function workLine(bot: Pick<OfficeBot, "works" | "state">) {
  const [first, ...rest] = bot.works;
  if (!first) return bot.state === "working" || bot.state === "handoff" ? "답하는 중" : BOT_STATE_LABELS[bot.state];
  return `${first.place}${rest.length ? ` 외 ${rest.length}곳` : ""}`;
}
export const workStateLabel = (state: BotWork["state"] | "idle") => (state === "asking" ? "확인 필요" : state === "working" ? "답하는 중" : "쉬는 중");

/**
 * 봇마다 캐릭터 몸체를 하나씩 준다. 봇 ID에서 정해 어느 기기에서나 같고, 먼저 만든 봇부터 고르며 겹치면 다음 빈 몸체로 넘어가
 * 몸체 수만큼은 서로 다른 캐릭터가 된다.
 */
export function castBodies(bots: readonly Pick<OfficeBot, "id">[], bodies: number): Map<string, number> {
  const cast = new Map<string, number>(), used = new Set<number>();
  if (bodies < 1) return cast;
  for (const bot of bots) {
    if (used.size >= bodies) used.clear();
    let body = hash(bot.id) % bodies;
    while (used.has(body)) body = (body + 1) % bodies;
    used.add(body);
    cast.set(bot.id, body);
  }
  return cast;
}

/**
 * 봇마다 작업 방의 자기 책상을 정한다. 이미 정한 자리(끌어 놓아 고른 자리 포함)는 그대로 두고, 새 봇만 빈 책상을 받는다.
 * 자리를 새로 정한 봇이 있으면 true(이 브라우저에 남길 때).
 */
export function assignDesks(bots: readonly Pick<OfficeBot, "id">[], desks: readonly string[], pins: Map<string, string>): boolean {
  if (!desks.length) return false;
  const known = new Set(desks), taken = new Set<string>();
  for (const bot of bots) { const seat = pins.get(bot.id); if (seat && known.has(seat) && !taken.has(seat)) taken.add(seat); }
  const kept = new Set<string>();
  let changed = false;
  for (const bot of bots) {
    const seat = pins.get(bot.id);
    if (seat && known.has(seat) && !kept.has(seat)) { kept.add(seat); continue; }
    if (taken.size >= desks.length) continue; // 책상보다 봇이 많으면 남는 봇은 그때그때 빈자리에 앉는다.
    let index = hash(`${bot.id}:desk`) % desks.length;
    while (taken.has(desks[index]!)) index = (index + 1) % desks.length;
    taken.add(desks[index]!); kept.add(desks[index]!);
    pins.set(bot.id, desks[index]!);
    changed = true;
  }
  return changed;
}

/** 시뮬레이션은 세션 꼴의 자료를 받는다. 봇의 지금 상태를 그 꼴로 옮긴다. */
export function memberOf(bot: OfficeBot, body: number | undefined, now: number): OfficeSession {
  const at = new Date(bot.lastAt ?? bot.createdAt).toISOString();
  const home = bot.state === "home";
  return {
    id: bot.id, provider: bot.engine, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], providerSessionId: bot.id, sessionName: bot.name,
    summary: workLine(bot), status: bot.state === "home" ? "done" : bot.state === "hall" ? null : bot.state,
    createdAt: new Date(bot.createdAt).toISOString(),
    // 방금 마친 봇은 로비에서 쉬는 동안 스스로 퇴근하지 않게 지금을 마지막 기록으로 둔다(홀로 돌아가는 때는 officeBots가 정한다).
    updatedAt: bot.state === "done" ? new Date(now).toISOString() : at,
    endedAt: home ? new Date(0).toISOString() : null, endReason: null,
    ...(body === undefined ? {} : { body }),
  };
}
