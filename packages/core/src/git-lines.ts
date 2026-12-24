/* 고른 줄만 커밋하기. 화면은 고른 줄을 구간(LineRange)으로 보내고, 서버는 HEAD의 글과 작업 파일의 글에서 커밋할 글을 만든다.
   줄은 글을 "\n"으로 나눈 것이고 0부터 센다. 두 글 모두 줄바꿈을 LF로 맞춘 뒤에 쓴다. */

/** HEAD의 [from, from+fromCount)을 작업 파일의 [to, to+toCount)으로 바꾼다. */
export type LineRange = { from: number; fromCount: number; to: number; toCount: number };

export function parseLineRanges(value: unknown): LineRange[] | null {
  if (!Array.isArray(value) || value.length > 20_000) return null;
  const out: LineRange[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { from, fromCount, to, toCount } = item as Record<string, unknown>;
    if (![from, fromCount, to, toCount].every((n) => Number.isSafeInteger(n) && (n as number) >= 0)) return null;
    out.push({ from, fromCount, to, toCount } as LineRange);
  }
  return out;
}

/** 고른 구간만 옮긴 글. 구간이 겹치거나 순서가 어긋나거나 글을 벗어나면 null이다. */
export function applySelection(base: string, work: string, ranges: readonly LineRange[]): string | null {
  const a = base.split("\n"), b = work.split("\n"), out: string[] = [];
  let at = 0, bt = 0;
  const take = (lines: readonly string[], start: number, end: number) => { for (let i = start; i < end; i++) out.push(lines[i]!); };
  for (const r of ranges) {
    if (r.from < at || r.to < bt || r.from + r.fromCount > a.length || r.to + r.toCount > b.length) return null;
    take(a, at, r.from);
    take(b, r.to, r.to + r.toCount);
    at = r.from + r.fromCount;
    bt = r.to + r.toCount;
  }
  take(a, at, a.length);
  return out.join("\n");
}
