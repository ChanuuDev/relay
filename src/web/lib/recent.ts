/** 말 전체를 들고 있는 채팅·대화방의 수. 넘으면 오래전에 받은 것부터 내려놓고, 다시 열 때 서버에서 새로 받는다. */
const HELD = 8;

/** 받은 것을 맨 뒤에 놓고, 넘치면 앞에서부터 뺀다. seen(보고 있는 것)은 빼지 않는다. */
export function keepRecent<T>(held: Record<string, T>, id: string, value: T, seen: string | null, limit = HELD): Record<string, T> {
  const { [id]: _old, ...rest } = held;
  const spare = Object.keys(rest).filter((key) => key !== seen);
  for (const key of spare.slice(0, Math.max(0, Object.keys(rest).length + 1 - limit))) delete rest[key];
  return { ...rest, [id]: value };
}
