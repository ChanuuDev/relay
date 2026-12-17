import type { BotScheduleRoom } from "@relay/core";
import type { ChatRoom } from "./messenger";
import { useNativeBots, type BotScheduleView } from "./native-bots";

/* 대화방 예약: 정한 때에 방의 매니저나 방의 한 봇에게 말을 보낸다. 예약은 봇의 예약에 방을 적어 둔 것이라, 봇이 있는 PC의 예약기가 돌린다.
   방의 스페이스나 작업 디렉토리가 예약을 저장한 뒤에 바뀌면 돌지 않고, 여기서 지금 위치를 확인해 다시 저장해야 돈다. */

/** 방이 지금 쓰는 위치. 예약에 함께 적어 두었다가 돌 때 견준다. */
export const roomPlace = (room: Pick<ChatRoom, "space">) => ({ spaceId: room.space?.id ?? null, workDir: room.space?.workDir ?? null });
export const scheduleRoom = (room: ChatRoom, target: BotScheduleRoom["target"]): BotScheduleRoom => ({ id: room.id, name: room.name, target, ...roomPlace(room) });

/** 예약을 저장한 뒤에 방의 스페이스나 작업 디렉토리가 바뀌었다. 지금 위치를 확인하기 전에는 돌지 않는다. */
export function scheduleMoved(schedule: BotScheduleView, room: Pick<ChatRoom, "space">): boolean {
  const place = roomPlace(room);
  return Boolean(schedule.room) && ((schedule.room!.spaceId ?? null) !== place.spaceId || (schedule.room!.workDir ?? null) !== place.workDir);
}

/** 이 PC에 있는 모든 봇의 예약. 예약은 봇마다 따로 있다. 읽지 못한 봇의 것은 건너뛴다. */
export async function everySchedule(): Promise<BotScheduleView[]> {
  const api = useNativeBots.getState();
  return (await Promise.all(api.items.map((bot) => api.schedules(bot.id).catch(() => [] as BotScheduleView[])))).flat();
}

/** 이 방의 예약. 이 PC의 봇을 모두 훑는다(매니저가 바뀌어도 앞 매니저의 예약이 빠지지 않게). */
export async function roomSchedules(roomId: string): Promise<BotScheduleView[]> {
  return (await everySchedule()).filter((item) => item.room?.id === roomId).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/** 방을 지운 뒤에 그 방의 예약을 걷는다. 걷지 못한 예약은 돌 때 「방을 찾을 수 없다」로 멈춘다. */
export async function dropRoomSchedules(roomId: string): Promise<void> {
  const api = useNativeBots.getState();
  for (const item of await roomSchedules(roomId).catch(() => [])) await api.removeSchedule(item.botId, item.id).catch(() => undefined);
}
