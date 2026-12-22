import { Fragment, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";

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

function useSavedIds(name: string) {
  const [ids, setIds] = useState<string[]>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(name) ?? "[]");
      if (Array.isArray(value)) return value.filter((id) => typeof id === "string");
    } catch { /* 저장된 값이 없으면 기본 순서로 보인다. */ }
    return [];
  });
  return [ids, (next: string[]) => {
    setIds(next);
    try { localStorage.setItem(name, JSON.stringify(next)); } catch { /* 현재 창에만 적용 */ }
  }] as const;
}

/** 같은 목록의 이름을 끌거나 Alt+방향키로 이동한다. 새 항목은 저장된 항목 뒤에 둔다. */
export function useChatOrder<T>(kind: "spaces" | "bots", items: T[], idOf: (item: T) => string) {
  const [order, save] = useSavedIds("relay.chat.order." + kind);
  const [source, setSource] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const rank = new Map(order.map((id, i) => [id, i]));
  const sorted = [...items].sort((a, b) => (rank.get(idOf(a)) ?? rank.size) - (rank.get(idOf(b)) ?? rank.size));
  const ids = sorted.map(idOf);
  const from = source === null ? -1 : ids.indexOf(source);
  function move(start: number, end: number) {
    if (start < 0 || end < 0 || end >= ids.length || start === end) return;
    const next = ids.slice();
    next.splice(end, 0, ...next.splice(start, 1));
    save(next);
  }
  function clear() { setSource(null); setOver(null); }
  return sorted.map((item, index) => {
    const id = ids[index]!;
    return { item, id, drag: {
      row: {
        "data-drop": over === id && from !== index ? (from < index ? "after" : "before") : undefined,
        onDragOver(event: DragEvent) {
          if (from < 0) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setOver(id);
        },
        onDragLeave(event: DragEvent) {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
        },
        onDrop(event: DragEvent) {
          if (from < 0) return;
          event.preventDefault();
          move(from, index);
          clear();
        },
      },
      handle: {
        draggable: ids.length > 1,
        "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        onDragStart(event: DragEvent) {
          event.dataTransfer.setData("application/x-relay-chat-" + kind, id);
          event.dataTransfer.effectAllowed = "move";
          setSource(id);
        },
        onDragEnd: clear,
        onKeyDown(event: KeyboardEvent) {
          if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          move(index, index + (event.key === "ArrowUp" ? -1 : 1));
        },
      },
    } };
  });
}
export type ChatDrag = ReturnType<typeof useChatOrder>[number]["drag"];

export function ChatSections({ spaces, spaceTools, bots, botTools, recent }: {
  spaces: ReactNode; spaceTools: ReactNode; bots: ReactNode; botTools: ReactNode; recent: ReactNode;
}) {
  const [sizes, setSizes] = useState(initialSizes);
  const [closed, setClosed] = useSavedIds("relay.chat.closedSections");
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ y: number; sizes: number[]; height: number } | null>(null);
  const sections = [
    { id: "spaces", label: "스페이스", content: spaces, tools: spaceTools },
    { id: "bots", label: "봇 목록", content: bots, tools: botTools },
    { id: "recent", label: "최근 대화", content: recent, tools: null },
  ];
  const visible = spaces ? [0, 1, 2] : [1, 2];
  const open = visible.filter((i) => !closed.includes(sections[i]!.id));
  function save(next: number[]) {
    setSizes(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* 현재 창에만 적용 */ }
  }
  function divider(index: number) {
    const below = open.find((i) => i > index);
    if (!open.includes(index) || below === undefined) return <div className="chat-divider" aria-hidden="true" />;
    const label = sections[index]!.label + (index === 0 ? "와 " : "과 ") + sections[below]!.label + " 크기 조절";
    const height = () => open.reduce((sum, i) => sum + (root.current?.querySelector<HTMLElement>("#chat-section-" + sections[i]!.id)?.offsetHeight ?? 0), 0);
    const move = (base: number[], pixels: number, height: number) => {
      const total = base[index]! + base[below]!;
      const scale = open.reduce((sum, i) => sum + base[i]!, 0) / Math.max(1, height);
      const min = Math.min(total / 2, 72 * scale);
      const next = [...base];
      next[index] = Math.max(min, Math.min(total - min, base[index]! + pixels * scale));
      next[below] = total - next[index]!;
      return next;
    };
    return <div className="chat-divider" role="separator" tabIndex={0} aria-label={label} aria-orientation="horizontal"
      aria-valuenow={Math.round(100 * sizes[index]! / (sizes[index]! + sizes[below]!))}
      onPointerDown={(e) => {
        if (e.button !== 0 || !root.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { y: e.clientY, sizes, height: height() };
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
        save(e.key === "Home" ? defaults : move(sizes, e.key === "ArrowUp" ? -16 : 16, height()));
      }} />;
  }
  // 마지막 영역까지 접을 때도 같은 수의 트랙 사이에서 높이를 보간한다.
  const rows = visible.map((i) => open.includes(i)
    ? `minmax(72px, ${sizes[i]}fr)`
    : "minmax(var(--chat-head-height), 0fr)");
  const rest = open.length ? "0fr" : "100fr";
  return <div ref={root} className="chat-sections" style={{ gridTemplateRows: rows.join(" 0px ") + " " + rest }}>
    {visible.map((i) => {
      const { id, label, tools, content } = sections[i]!;
      return <Fragment key={id}>
        <Collapsible asChild open={open.includes(i)} onOpenChange={(show) => setClosed(show ? closed.filter((key) => key !== id) : [...closed, id])}>
          <section id={"chat-section-" + id}>
            <div className="chat-sidebar-head">
              <CollapsibleTrigger><ChevronRight aria-hidden="true" />{label}</CollapsibleTrigger>
              {tools && <div className="chat-sidebar-tools">{tools}</div>}
            </div>
            <CollapsibleContent>{content}</CollapsibleContent>
          </section>
        </Collapsible>
        {i < 2 && divider(i)}
      </Fragment>;
    })}
  </div>;
}
