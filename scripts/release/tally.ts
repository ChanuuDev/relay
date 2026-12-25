import type { ReleaseIndex } from "../../src/release/manifest";

/* 후보를 통과로 적어도 되는지 가린다. 종료 코드만 보면 시험이 한 건도 돌지 않았거나 결과가 사라진 것도 통과로 보이므로, 맡긴 파일마다 남은 결과를 센다. */

export interface Outcome {
  name: string;
  passed: number;
  failed: number;
  skipped: number;
  /** 처음에는 실패했다가 다시 돌려 통과한 건수. passed에도 들어 있다. */
  retried?: number;
  /** 결과를 믿을 수 없는 까닭(시간 초과, 결과 파일 없음, 종료 코드). */
  error?: string;
}

const attribute = (tag: string, name: string) => Number(new RegExp(` ${name}="(\\d+)"`).exec(tag)?.[1] ?? NaN);

/** bun test가 남긴 JUnit 기록. 읽지 못하면 null이다. */
export function fromJunit(xml: string): Omit<Outcome, "name"> | null {
  const tag = /<testsuites [^>]*>/.exec(xml)?.[0];
  if (!tag) return null;
  const [tests, failed, skipped] = [attribute(tag, "tests"), attribute(tag, "failures"), attribute(tag, "skipped")];
  return [tests, failed, skipped].some(Number.isNaN) ? null : { passed: tests - failed - skipped, failed, skipped };
}

/** Playwright가 남긴 JSON 기록. 다시 돌려 통과한 것(flaky)은 통과로 세되 몇 건인지 따로 알린다. */
export function fromPlaywright(json: string): Omit<Outcome, "name"> | null {
  try {
    const { stats, errors } = JSON.parse(json) as { stats: { expected: number; unexpected: number; flaky: number; skipped: number }; errors?: unknown[] };
    const counts = { passed: stats.expected + stats.flaky, failed: stats.unexpected, skipped: stats.skipped, retried: stats.flaky };
    if (Object.values(counts).some((count) => !Number.isInteger(count))) return null;
    return errors?.length ? { ...counts, error: `시험 밖에서 오류가 ${errors.length}건 났습니다.` } : counts;
  } catch { return null; }
}

/** 맡긴 시험 파일이 저마다 한 번씩 실제로 돌아 모두 통과했는가. 하나라도 돌려주면 통과로 적지 않는다. */
export function shortfalls(expected: readonly string[], outcomes: readonly Outcome[]): string[] {
  const problems = expected.flatMap((name) => {
    const found = outcomes.filter((item) => item.name === name);
    if (found.length !== 1) return [found.length ? `${name}: 결과가 ${found.length}번 왔습니다.` : `${name}: 결과가 없습니다.`];
    const { passed, failed, skipped, error } = found[0]!;
    return [
      ...(error ? [`${name}: ${error}`] : []),
      ...(failed ? [`${name}: ${failed}건이 실패했습니다.`] : []),
      ...(skipped ? [`${name}: ${skipped}건을 건너뛰었습니다.`] : []),
      ...(!passed && !failed && !error ? [`${name}: 돈 시험이 없습니다.`] : []),
    ];
  });
  return [...problems, ...outcomes.filter((item) => !expected.includes(item.name)).map((item) => `${item.name}: 맡기지 않은 시험입니다.`)];
}

/** 확인을 시작할 때의 운영과 지금 운영이 다르면 그 까닭. 옛 운영을 기준으로 본 결과를 새 운영을 본 것처럼 적지 않는다. */
export function movedBase(started: Pick<ReleaseIndex, "current">, now: Pick<ReleaseIndex, "current">): string | null {
  const [from, to] = [started.current ?? "없음", now.current ?? "없음"];
  return from === to ? null : `확인하는 동안 운영이 ${from}에서 ${to}로 바뀌었습니다. manage.ts verify로 다시 확인하세요.`;
}
