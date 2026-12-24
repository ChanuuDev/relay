import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 나타나고 사라지는 조각. 사라지는 동안에는 마지막 내용을 그대로 보이고, 그 사이 다시 나타나면 이어서 돌아온다.
 *  value가 null이면 그리지 않는다. 처음부터 있던 것은 움직이지 않는다. */
export function usePresence<T>(now: T | null, show: (el: HTMLDivElement | null) => unknown, hide: (el: HTMLDivElement | null) => Promise<void>): { box: RefObject<HTMLDivElement | null>; value: T | null; leaving: boolean } {
  const box = useRef<HTMLDivElement>(null), last = useRef(now), settled = useRef(false), [mounted, setMounted] = useState(now !== null), open = now !== null;
  if (open) { last.current = now; if (!mounted) setMounted(true); }
  useLayoutEffect(() => {
    const first = !settled.current;
    settled.current = true;
    if (first || !mounted) return;
    if (open) { show(box.current); return; }
    let live = true;
    void hide(box.current).then(() => { if (live) setMounted(false); });
    return () => { live = false; };
  }, [open, mounted]);
  return { box, value: mounted ? last.current : null, leaving: mounted && !open };
}
