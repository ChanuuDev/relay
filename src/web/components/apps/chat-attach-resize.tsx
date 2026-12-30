import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { savedSize, saveSize } from "../desktop/split-view";
import { RESIZE_DIRS, type ResizeDir } from "../desktop/use-window-behavior";

type Box = { left: number; top: number; width: number; height: number };
const GAP = 12;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

function fit(box: Box): Box {
  const width = Math.min(box.width, window.innerWidth - GAP * 2);
  const height = Math.min(box.height, window.innerHeight - GAP * 2);
  return { width, height, left: clamp(box.left, GAP, window.innerWidth - GAP - width),
    top: clamp(box.top, GAP, window.innerHeight - GAP - height) };
}

/** 조절 전에는 +에 붙인다. 조절한 뒤에는 왼쪽 아래를 팝오버의 기준점으로 삼아 반대편이 움직이지 않게 한다. */
export function useAttachResize(open: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const anchor = useMemo(() => box ? { current: { getBoundingClientRect: () => new DOMRect(box.left, box.top + box.height, 0, 0) } } : trigger, [box]);
  const drag = useRef<{ start: DOMRect; x: number; y: number; last?: Box } | null>(null);
  const sized = box !== null;
  useEffect(() => {
    if (!open || !sized) return;
    const resize = () => setBox((current) => current && fit(current));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [open, sized]);

  function restore() {
    const width = savedSize("chat-attach-width"), height = savedSize("chat-attach-height");
    const at = trigger.current?.getBoundingClientRect();
    if (width && height && at) setBox(fit({ left: at.left - 6, top: at.top - 10 - height, width, height }));
  }
  function move(event: PointerEvent, dir: ResizeDir) {
    const from = drag.current;
    if (!from || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { start } = from;
    const dx = event.clientX - from.x, dy = event.clientY - from.y;
    const minW = Math.min(300, start.width), minH = Math.min(220, start.height);
    const left = dir.includes("w") ? clamp(start.left + dx, GAP, start.right - minW) : start.left;
    const top = dir.includes("n") ? clamp(start.top + dy, GAP, start.bottom - minH) : start.top;
    const right = dir.includes("e") ? clamp(start.right + dx, start.left + minW, window.innerWidth - GAP) : start.right;
    const bottom = dir.includes("s") ? clamp(start.bottom + dy, start.top + minH, window.innerHeight - GAP) : start.bottom;
    from.last = { left, top, width: right - left, height: bottom - top };
    setBox(from.last);
  }
  const handles = RESIZE_DIRS.map((dir) => <div key={dir} className="resize-handle chat-attach-resize" data-window-resize-handle={dir} data-corner={dir.length === 2 || undefined} aria-hidden="true"
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { start: event.currentTarget.parentElement!.getBoundingClientRect(), x: event.clientX, y: event.clientY };
    }}
    onPointerMove={(event) => move(event, dir)}
    onLostPointerCapture={() => {
      const last = drag.current?.last;
      drag.current = null;
      if (last) { saveSize("chat-attach-width", last.width); saveSize("chat-attach-height", last.height); }
    }}
    onDoubleClick={() => {
      saveSize("chat-attach-width", null);
      saveSize("chat-attach-height", null);
      setBox(null);
    }} />);
  return { trigger, anchor, box, handles, restore, reset: () => setBox(null) };
}
