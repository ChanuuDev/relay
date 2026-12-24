/* 운영 목록을 언제 다시 볼지. 서버와 브라우저 모드가 같은 규칙을 쓴다. */

/** 실행 중 정기 확인 간격(분). 설정에서 고른다. */
export const EVERY_CHOICES: readonly number[] = [5, 10, 15, 30, 60];
export const EVERY_DEFAULT = 5;
/** 저장된 간격. 고를 수 없는 값이거나 고른 적이 없으면 기본값이다. */
export const everyOf = (value: unknown): number => (EVERY_CHOICES.includes(value as number) ? value as number : EVERY_DEFAULT);
/** 절전 복귀·다시 연결이 겹쳐도 이 간격 안에는 한 번만 본다. */
export const GAP_MS = 60_000;
/** 시계를 보는 간격. 이보다 크게 건너뛰었으면 절전에서 돌아온 것이다. */
export const TICK_MS = 30_000;
const LONGEST_MS = 60 * 60_000;

export interface Checks { checkedAt: number; triedAt: number; failures: number }
/** 실패하면 1분부터 두 배씩 늘려 길게는 1시간마다 다시 본다. */
export const backoff = (failures: number) => Math.min(LONGEST_MS, 60_000 * 2 ** Math.max(0, failures - 1));
export const dueAt = ({ checkedAt, triedAt, failures }: Checks, every: number) => (failures ? triedAt + backoff(failures) : checkedAt + every * 60_000);
/** 절전 복귀나 다시 연결로 보려 할 때, 방금 보았으면 건너뛴다. */
export const justTried = ({ triedAt }: Checks, now: number) => now - triedAt < GAP_MS && now >= triedAt;
export const woke = (previous: number, now: number) => now - previous > TICK_MS * 3;
