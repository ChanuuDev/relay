import type { BotSchedule } from "@relay/core";
import type { NativeBotAdapter } from "../native.adapter";
import type { BotStorage } from "./store";

type Started = { threadId: string } | { error: string };

export type BotSchedulerOptions = {
  store: BotStorage;
  adapter: Pick<NativeBotAdapter, "runSchedule" | "scheduleRunning">;
  /** 다음 시각이나 결과가 바뀔 때마다 불린다. */
  changed?: () => void;
  /** 제때 스스로 돈 회차가 시작하지 못했을 때 불린다(직접 누른 「지금 실행」에는 불리지 않는다). plannedAt은 그 회차의 원래 예정 시각이다. */
  failed?: (schedule: BotSchedule, plannedAt: number, error: string) => void;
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
        // 잡기 전의 다음 시각이 이 회차의 원래 예정 시각이다. 늦게 돌아도 회차를 가리는 값은 그대로다.
        void Promise.resolve(this.run(schedule, schedule.nextAt)).catch(() => { /* 아래와 같다 */ });
      } catch { /* 예약 하나의 오류로 다른 예약이 멈추지 않는다 */ }
    }
  }

  /** 예약을 지금 시작하고 결과를 예약에 적는다. 시작하지 못했으면 error가 있다. plannedAt은 제때 스스로 돈 회차에만 준다. */
  run(schedule: BotSchedule, plannedAt: number | null = null): Started | Promise<Started> {
    const note = (result: Started) => {
      if ("error" in result && plannedAt !== null) { try { this.options.failed?.(schedule, plannedAt, result.error); } catch { /* 알리지 못해도 예약에는 까닭이 남는다 */ } }
      this.options.store.noteSchedule(schedule.id, "error" in result
        ? { lastAt: this.now(), lastError: result.error }
        : { threadId: result.threadId, lastAt: this.now(), lastError: null });
      this.options.changed?.();
      return result;
    };
    const result = this.options.adapter.runSchedule(schedule, plannedAt);
    return result instanceof Promise ? result.then(note) : note(result);
  }
}
