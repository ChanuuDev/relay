/*
 * 개발 작업(빌드·시험·복원·색인)이 쓰는 PC를 느리게 하지 않게 하는 규칙. 재는 일과 돌리는 일은 다른 파일이 하고 여기서는 판정만 한다.
 * 값은 도입 시험에서 고칠 초깃값이다.
 */
export const LIMITS = {
  /** 개발 작업 전체가 쓰는 CPU(%). 느려지면 쉬게 할 수 없는 작업은 eased까지 낮춘다. */
  cpu: 25, eased: 10,
  /** 개발 작업이 쓸 수 있는 메모리(전체의 비율) */
  memory: 0.35,
  /** 남은 메모리·디스크가 이보다 적으면 새 작업을 시작하지 않는다. */
  freeMemory: 0.2, freeDisk: 0.15,
  /** 도는 중에 남은 메모리가 이보다 적으면 느려진 것으로 본다. */
  pressure: 0.1,
  /** 한 측정 구간: 1분이면서 20건 이상. 두 구간을 잇따라 넘으면 느려진 것이다. */
  window: 60_000, samples: 20, windows: 2,
  /** 이만큼 잇따라 괜찮으면 다시 잇는다. */
  stable: 120_000,
  /** 같은 작업이 이만큼 멈추면 더 되풀이하지 않는다. */
  strikes: 2,
};
export type Limits = typeof LIMITS;

export interface Room { memoryTotal: number; memoryFree: number; diskTotal: number; diskFree: number }
const gb = (value: number) => `${(value / 2 ** 30).toFixed(1)}GB`;
/** 새 작업을 시작할 자리가 없으면 그 까닭. need는 그 작업이 쓸 것으로 보는 디스크다. */
export function noRoom(room: Room, need = 0): string | null {
  if (room.memoryFree < room.memoryTotal * LIMITS.freeMemory) return `남은 메모리가 ${gb(room.memoryFree)}로 전체의 ${LIMITS.freeMemory * 100}%보다 적습니다.`;
  if (room.diskFree - need < room.diskTotal * LIMITS.freeDisk) return `디스크에 ${gb(room.diskFree)}가 남아, 작업에 ${gb(need)}를 쓰고 나면 전체의 ${LIMITS.freeDisk * 100}%보다 적습니다.`;
  return null;
}

/** 95백분위. 표본이 없으면 null. */
export function p95(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
}
/** 작업 전보다 20% 또는 50ms 가운데 큰 값만큼 느려지는 데까지는 괜찮다. */
export const slowerThan = (base: number) => base + Math.max(base * 0.2, 50);

export type Order = "ease" | "resume" | "cancel";
/**
 * 도는 동안 설치해 쓰는 Relay의 응답 시간을 지켜보고 무엇을 할지 정한다.
 * 느려짐 → ease(쉬거나 CPU를 낮춤) → 그래도 느리면 cancel(이 작업만 멈춤), 2분 동안 괜찮으면 resume.
 * 작업 전의 기준이 없으면(Relay가 꺼져 있었으면) 응답으로는 판정하지 않고 메모리만 본다.
 */
export class Watch {
  private values: number[] = []; private since: number | null = null; private slow = 0; private calm: number | null = null;
  eased = false;
  /** 마지막으로 잰 구간의 95백분위 */
  last: number | null = null;
  constructor(readonly base: number | null, private readonly limits: Limits = LIMITS) {}
  step(at: number, sample: number | null, freeMemory: number): Order | null {
    if (sample !== null) this.values.push(sample);
    this.since ??= at;
    if (at - this.since < this.limits.window || (this.base !== null && this.values.length > 0 && this.values.length < this.limits.samples)) return null;
    const measured = this.last = p95(this.values), start = this.since;
    this.values = []; this.since = at;
    const bad = freeMemory < this.limits.pressure || (this.base !== null && measured !== null && measured > slowerThan(this.base));
    if (bad) {
      this.calm = null;
      if (++this.slow < this.limits.windows) return null;
      this.slow = 0;
      if (this.eased) return "cancel";
      this.eased = true;
      return "ease";
    }
    this.slow = 0;
    if (!this.eased) return null;
    this.calm ??= start;
    if (at - this.calm < this.limits.stable) return null;
    this.eased = false; this.calm = null;
    return "resume";
  }
}
