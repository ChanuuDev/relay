import { useState } from "react";

/** 카운터 컴포넌트
 *  두 줄 주석 */
export function Counter({ start = 0 }: { start?: number }) {
  const [count, setCount] = useState<number>(start);
  const label = `현재 값: ${count}`;
  return <button onClick={() => setCount(count + 1)} title="누르면 1 증가">{label}</button>;
}
