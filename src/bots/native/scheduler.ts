import type { BotSchedule } from "@relay/core";
import type { NativeBotAdapter } from "../native.adapter";
import type { NativeBotStore } from "./store";

export type BotSchedulerOptions = {
  store: NativeBotStore;
  adapter: Pick<NativeBotAdapter, "runSchedule" | "scheduleRunning">;
  now?: () => number;
  tickMs?: number;
};

/**
 * 예약을 돌린다. Relay 서버 안에서만 돈다. 서버가 꺼져 있던 동안 지난 예약은 서버가 뜰 때 한 번 돈다.
 * 다음 시각은 DB에 있으므로 서버가 다시 떠도 이어진다.
 */
export class BotScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: BotSchedulerOptions) {}

  private now() { return (this.options.now ?? Date.now)(); }

  start(): void {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? 15_000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 돌 때가 된 예약을 모두 시작한다. 앞서 시작한 답이 끝나지 않은 예약은 다음 틱으로 미룬다. */
  tick(): void {
    let due: BotSchedule[];
    try { due = this.options.store.dueSchedules(this.now()); } catch { return; /* 저장소가 잠시 잠겼거나 닫혔다 */ }
    for (const schedule of due) {
      try {
        if (this.options.adapter.scheduleRunning(schedule) || !this.options.store.claimSchedule(schedule, this.now())) continue;
        this.run(schedule);
      } catch { /* 예약 하나의 오류로 다른 예약이 멈추지 않는다 */ }
    }
  }

  /** 예약을 지금 시작하고 결과를 예약에 적는다. 시작하지 못했으면 error가 있다. */
  run(schedule: BotSchedule): { threadId: string } | { error: string } {
    const result = this.options.adapter.runSchedule(schedule);
    this.options.store.noteSchedule(schedule.id, "error" in result
      ? { lastAt: this.now(), lastError: result.error }
      : { threadId: result.threadId, lastAt: this.now(), lastError: null });
    return result;
  }
}
