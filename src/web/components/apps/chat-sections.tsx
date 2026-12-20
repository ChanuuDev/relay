import { useRef, useState, type ReactNode } from "react";

const key = "relay.chat.sectionSizes";
const defaults = [26, 40, 34];
function initialSizes(): number[] {
  try {
    const sizes = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(sizes) && sizes.length === 3 && sizes.every((n) => Number.isFinite(n) && n >= 0 && n <= 100)
      && Math.abs(sizes[0] + sizes[1] + sizes[2] - 100) < 0.01) return sizes;
  } catch { /* 저장할 수 없는 창은 기본값을 쓴다. */ }
  return defaults;
}

/** 위아래 두 영역의 높이만 바꾼다. 스페이스가 없는 저장소에서도 두 목록의 비율을 유지한다. */
export function ChatSections({ spaces, bots, recent }: { spaces: ReactNode; bots: ReactNode; recent: ReactNode }) {
  const [sizes, setSizes] = useState(initialSizes);
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ y: number; sizes: number[]; height: number } | null>(null);
  const first = spaces ? 0 : 1;
  function save(next: number[]) {
    setSizes(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* 현재 창에만 적용 */ }
  }
  function divider(index: number, label: string) {
    const move = (base: number[], pixels: number, height: number) => {
      const total = base[index]! + base[index + 1]!;
      const scale = base.slice(first).reduce((a, b) => a + b) / Math.max(1, height - 8 * (2 - first));
      const min = Math.min(total / 2, 72 * scale);
      const next = [...base];
      next[index] = Math.max(min, Math.min(total - min, base[index]! + pixels * scale));
      next[index + 1] = total - next[index]!;
      return next;
    };
    return <div className="chat-divider" role="separator" tabIndex={0} aria-label={label} aria-orientation="horizontal"
      aria-valuenow={Math.round(100 * sizes[index]! / (sizes[index]! + sizes[index + 1]!))}
      onPointerDown={(e) => {
        if (e.button !== 0 || !root.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { y: e.clientY, sizes, height: root.current.clientHeight };
      }}
      onPointerMove={(e) => {
        const drag = start.current;
        if (drag && e.currentTarget.hasPointerCapture(e.pointerId)) setSizes(move(drag.sizes, e.clientY - drag.y, drag.height));
      }}
      onLostPointerCapture={() => { start.current = null; save(sizes); }}
      onDoubleClick={() => save(defaults)}
      onKeyDown={(e) => {
        if (!root.current || !["ArrowUp", "ArrowDown", "Home"].includes(e.key)) return;
        e.preventDefault();
        save(e.key === "Home" ? defaults : move(sizes, e.key === "ArrowUp" ? -16 : 16, root.current.clientHeight));
      }} />;
  }
  return <div ref={root} className="chat-sections" style={{ gridTemplateRows: sizes.slice(first).map((n) => `minmax(72px, ${n}fr)`).join(" 8px ") }}>
    {spaces && <><section>{spaces}</section>{divider(0, "스페이스와 봇 목록 크기 조절")}</>}
    <section>{bots}</section>
    {divider(1, "봇 목록과 최근 대화 크기 조절")}
    <section>{recent}</section>
  </div>;
}
