import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { MotionValue } from "framer-motion";
import { isUpright, type DockSide } from "../../lib/dock-look";
import { moveDockItem, sameOrder } from "../../lib/dock-order";
import { dimDockItem, everyFrame, followDockItem, liftDockItem, settleDockItem, shiftOf, slideDockItem } from "../../lib/motion";

/** 이만큼(px) 움직여야 끌기가 시작된다. 그 전에 떼면 그대로 클릭이다. */
const THRESHOLD = 4;
/** Dock 막대 안쪽(아래 Dock이면 위)으로 이만큼(커진 아이콘 하나쯤)까지는 Dock 안으로 친다. 나머지 방향은 끝이 없다:
 *  맨 앞·맨 뒤로 놓으려다 막대 끝을 지나쳐도 빈자리는 끝에 머문다. 안쪽으로 들어 올릴 때만 밖이다. */
const ZONE_TOP = 64;
/** 중앙에 깊게 겹쳐야 묶는다. 이미 만든 폴더는 조금 더 넓게 받는다. */
const zone = (item: HTMLElement) => item.hasAttribute("data-dock-group") ? 0.68 : 0.44;

type Drag<T> = {
  id: T; item: HTMLElement; pointer: number;
  downX: number; downY: number; x: number; y: number;
  /** 잡은 점: 왼쪽에서의 너비 비율, 아래에서의 높이 비율. 확대로 크기가 바뀌어도 같은 점이 포인터 밑에 있다. */
  fx: number; fy: number;
  /** pending: 문턱 전 · active: 끄는 중 · done: Esc로 취소했고 버튼을 뗄 때까지 click만 버린다. */
  phase: "pending" | "active" | "done";
  inside: boolean;
  /** 놓으면 담길 폴더 */
  into: HTMLElement | null;
  origin: T[];
};
/** 순서가 바뀌기 직전 각 아이콘의 화면 중심(세로 Dock이면 y). 커밋 뒤 레이아웃 효과가 이 자리에서 새 자리로 미끄러뜨린다. */
type Flip<T> = { before: Map<T, number>; settle?: T; focus?: T };

const swap = <T>(ids: T[], a: number, b: number) => { const keep = ids[a]!; ids[a] = ids[b]!; ids[b] = keep; };

/** Dock 아이콘을 끌어(또는 Alt+화살표로) 순서를 바꾼다. 끄는 동안 순서를 바로 바꿔 실제 레이아웃이 빈자리를 만들고,
 *  이웃은 이전 화면 위치에서 새 자리로 미끄러진다. 독바 창은 가운데 겹침과 완전 이탈도 받는다. */
export function useDockReorder<T extends string>({ order, commit, bar, mouseX, enabled, side = "bottom", onDropItem }: {
  order: T[]; commit: (order: T[]) => void; bar: RefObject<HTMLElement | null>; mouseX: MotionValue<number>; enabled: boolean;
  side?: DockSide; onDropItem?: (id: T, target: HTMLElement | null) => void;
}) {
  const upright = isUpright(side), axis = upright ? "y" : "x";
  const first = upright ? "top" : "left", last = upright ? "bottom" : "right", extent = upright ? "height" : "width";
  const centerOf = (el: HTMLElement) => { const rect = el.getBoundingClientRect(); return rect[first] + rect[extent] / 2; };
  const slotOf = (el: HTMLElement) => centerOf(el) - shiftOf(el)[axis];
  const [draft, setDraft] = useState<T[] | null>(null);
  const [dragging, setDragging] = useState<T | null>(null);
  const shown = draft ?? order;
  const live = useRef(shown);
  live.current = shown;
  const drag = useRef<Drag<T> | null>(null);
  const flip = useRef<Flip<T> | null>(null);
  const swallow = useRef(false);
  const detach = useRef<(() => void) | null>(null);
  const stopFrames = useRef<(() => void) | null>(null);

  const item = (id: T) => bar.current?.querySelector<HTMLElement>(`[data-dock-item="${id}"]`) ?? null;
  const capture = (extra: Omit<Flip<T>, "before"> = {}) => {
    const before = new Map<T, number>();
    for (const id of live.current) { const el = item(id); if (el) before.set(id, centerOf(el)); }
    flip.current = { before, ...extra };
  };

  /** 끄는 아이콘의 잡은 점을 포인터 밑에 둔다. 확대 스프링이 레이아웃을 미는 동안에도 매 프레임 따라잡는다. */
  const follow = () => {
    const d = drag.current;
    if (d?.phase !== "active") return;
    const rect = d.item.getBoundingClientRect();
    const shift = shiftOf(d.item);
    followDockItem(d.item, d.x - d.fx * rect.width - (rect.left - shift.x), d.y + d.fy * rect.height - (rect.bottom - shift.y));
  };

  /** 끄는 아이콘의 화면 중심이 이웃 자리의 가까운 가장자리를 넘으면(반쯤 겹치면) 한 칸씩 자리를 바꾼다.
   *  중심끼리 비교하면 이웃이 끄는 아이콘 밑에 완전히 가려진 뒤에야 비킨다. 되돌아가려면 대략 간격(12px)만큼 물러나야 해 떨리지 않는다.
   *  이웃은 미끄러지는 중이어도 도착할 자리로 잰다. 여러 칸을 한 번에 넘어도 뒤 이웃의 자리는 그대로라 차례로 견주면 된다. */
  const middle = (d: Drag<T>) => {
    const rect = d.item.getBoundingClientRect();
    return upright ? d.y + rect.height * (d.fy - 0.5) : d.x + rect.width * (0.5 - d.fx);
  };
  const target = (d: Drag<T>, dropping = false) => {
    const ids = [...live.current];
    const from = ids.indexOf(d.id);
    let index = from;
    const at = middle(d);
    const edge = (id: T, end: typeof first | typeof last) => {
      const el = item(id), head = end === first;
      if (!el) return head ? Infinity : -Infinity;
      const rect = el.getBoundingClientRect();
      // 미리보기에서 이웃이 먼저 비키면 중앙에 겹칠 수 없다. 가장자리에 놓았을 때는 바로 교환한다.
      const deep = onDropItem && !dropping ? rect[extent] * (0.5 + zone(el) / 2) * (head ? 1 : -1) : 0;
      return rect[end] - shiftOf(el)[axis] + deep;
    };
    while (index < ids.length - 1 && at > edge(ids[index + 1]!, first)) { swap(ids, index, index + 1); index += 1; }
    // 한 번에 한 방향만 본다. 오른쪽(아래)으로 넘은 이웃은 아직 옛 자리에 있어, 반대쪽 검사가 방금 바꾼 자리를 되돌린다.
    if (index === from) while (index > 0 && at < edge(ids[index - 1]!, last)) { swap(ids, index, index - 1); index -= 1; }
    return ids;
  };
  const folderUnder = (d: Drag<T>) => {
    if (!onDropItem) return null;
    const at = middle(d);
    for (const el of Array.from(bar.current?.querySelectorAll<HTMLElement>("[data-dock-item]") ?? [])) {
      if (d.item === el) continue;
      const rect = el.getBoundingClientRect();
      const across = upright ? d.x - rect.left : d.y - rect.top;
      const width = upright ? rect.width : rect.height;
      if (Math.abs(at - slotOf(el)) < rect[extent] * zone(el) / 2 && Math.abs(across - width / 2) <= width * 0.5) return el;
    }
    return null;
  };
  const enterFolder = (d: Drag<T>, into: HTMLElement | null) => {
    if (d.into === into) return;
    d.into?.removeAttribute("data-into");
    into?.setAttribute("data-into", "");
    d.item.toggleAttribute("data-combining", !!into);
    d.into = into;
  };

  const within = (d: Drag<T>) => {
    const { x, y } = d;
    const rect = bar.current?.getBoundingClientRect();
    if (!rect) return false;
    if (onDropItem) {
      const { width, height } = d.item.getBoundingClientRect();
      const left = x - d.fx * width, bottom = y + d.fy * height;
      return left < rect.right && left + width > rect.left && bottom > rect.top && bottom - height < rect.bottom;
    }
    return side === "bottom" ? y >= rect.top - ZONE_TOP : side === "top" ? y <= rect.bottom + ZONE_TOP : side === "left" ? x <= rect.right + ZONE_TOP : x >= rect.left - ZONE_TOP;
  };

  const begin = (d: Drag<T>) => {
    d.phase = "active";
    d.origin = [...live.current];
    swallow.current = true;
    // 포인터가 빠르게 움직여 아이콘 밖으로 잠깐 벗어나도 쥔 손 커서를 유지하고 글자 선택을 막는다.
    document.body.dataset.dockDragging = "";
    if (onDropItem) bar.current?.setPointerCapture(d.pointer);
    liftDockItem(d.item);
    stopFrames.current = everyFrame(follow);
    setDraft(d.origin);
    setDragging(d.id);
  };

  const finish = (keep: boolean) => {
    const d = drag.current;
    if (d?.phase !== "active") return;
    d.phase = "done";
    stopFrames.current?.(); stopFrames.current = null;
    delete document.body.dataset.dockDragging;
    const into = keep && d.inside ? d.into : null;
    const next = keep && d.inside && !into ? (onDropItem ? target(d, true) : live.current) : d.origin;
    d.item.removeAttribute("data-removing");
    enterFolder(d, null);
    capture({ settle: d.id });
    live.current = next;
    if (!sameOrder(next, d.origin)) commit(next);
    if (keep && (!d.inside || into)) onDropItem?.(d.id, into);
    setDraft(null);
    setDragging(null);
    // 포인터가 막대 위에 없으면 확대를 내린다. 막대 위면 다음 움직임부터 Dock이 다시 추적한다.
    const rect = bar.current?.getBoundingClientRect();
    if (!rect || d.x < rect.left || d.x > rect.right || d.y < rect.top || d.y > rect.bottom) mouseX.set(Infinity);
  };

  const end = () => {
    detach.current?.(); detach.current = null;
    const d = drag.current;
    drag.current = null;
    // 끈 뒤 같은 작업으로 이어지는 click은 버리고, 다음 작업에서 푼다.
    if (d && d.phase !== "pending") setTimeout(() => { swallow.current = false; }, 0);
  };

  const onMove = (event: PointerEvent) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer || d.phase === "done") return;
    d.x = event.clientX; d.y = event.clientY;
    if (d.phase === "pending") {
      if (Math.hypot(d.x - d.downX, d.y - d.downY) < THRESHOLD) return;
      begin(d);
    }
    const inside = within(d);
    if (onDropItem) d.item.toggleAttribute("data-removing", !inside);
    if (inside !== d.inside) { d.inside = inside; dimDockItem(d.item, !inside); }
    mouseX.set(inside ? (upright ? d.y : d.x) : Infinity);
    enterFolder(d, inside ? folderUnder(d) : null);
    // 밖에서는 빈자리가 원래 자리로 돌아가 있어, 놓으면 어디로 돌아가는지 보인다.
    const next = !inside ? d.origin : d.into ? live.current : target(d);
    // 바로 그려 둔다: 다음 움직임이 커밋 전의 옛 자리로 재면 방금 바꾼 자리를 되돌릴 수 있다.
    if (!sameOrder(next, live.current)) { capture(); live.current = next; flushSync(() => setDraft(next)); }
    follow();
  };
  const onUp = (event: PointerEvent) => {
    const d = drag.current;
    if (!d || event.pointerId !== d.pointer) return;
    if (onDropItem && d.phase === "active" && (d.x !== event.clientX || d.y !== event.clientY)) onMove(event);
    finish(true);
    end();
  };
  const onCancel = (event: PointerEvent) => { if (event.pointerId === drag.current?.pointer) { finish(false); end(); } };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || drag.current?.phase !== "active") return;
    event.preventDefault(); event.stopImmediatePropagation();
    finish(false);
  };
  const onBlur = () => { finish(false); end(); };

  const onPointerDown = (id: T, event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || event.button !== 0 || event.pointerType === "touch" || drag.current) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    drag.current = { id, item: el, pointer: event.pointerId, downX: event.clientX, downY: event.clientY, x: event.clientX, y: event.clientY,
      fx: (event.clientX - rect.left) / rect.width, fy: (rect.bottom - event.clientY) / rect.height, phase: "pending", inside: true, into: null, origin: live.current };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    detach.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  };

  const [back, forth] = upright ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  const onKeyDown = (id: T, event: ReactKeyboardEvent<HTMLElement>) => {
    if (!enabled || drag.current || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== back && event.key !== forth) return;
    // 끝에서도 막는다: 브라우저의 Alt+← 뒤로 가기로 새지 않게.
    event.preventDefault();
    const index = live.current.indexOf(id);
    const next = moveDockItem(live.current, id, index + (event.key === back ? -1 : 1));
    if (sameOrder(next, live.current)) return;
    capture({ focus: id });
    live.current = next;
    commit(next);
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (swallow.current) { event.preventDefault(); event.stopPropagation(); }
  };

  // 순서가 바뀐 커밋 직후, 그리기 전에 이웃을 이전 화면 위치로 되돌려 놓고 새 자리로 미끄러뜨린다.
  const key = shown.join();
  useLayoutEffect(() => {
    const pending = flip.current;
    flip.current = null;
    if (pending) {
      for (const id of live.current) {
        const el = item(id);
        const before = pending.before.get(id);
        if (!el || before === undefined || (drag.current?.phase === "active" && drag.current.id === id)) continue;
        const from = before - slotOf(el);
        if (id === pending.settle) settleDockItem(el, from, axis);
        else if (Math.abs(from - shiftOf(el)[axis]) > 0.5) slideDockItem(el, from, axis);
        // 오른쪽으로 옮기면 React가 이 버튼을 다시 끼워 초점이 빠진다. 키보드로 옮겼으면 되돌려 준다.
        if (id === pending.focus && document.activeElement !== el) el.focus({ preventScroll: true });
      }
    }
    follow();
  }, [key, dragging]);

  // 모바일로 바뀌거나 Dock이 사라지면 끌기를 거둔다.
  useEffect(() => { if (!enabled && drag.current) { finish(false); end(); } }, [enabled]);
  useEffect(() => () => { detach.current?.(); stopFrames.current?.(); delete document.body.dataset.dockDragging; }, []);

  return {
    order: shown,
    dragging,
    bind: (id: T) => enabled ? {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => onPointerDown(id, event),
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => onKeyDown(id, event),
      onClickCapture,
      "aria-keyshortcuts": `Alt+${back} Alt+${forth}`,
    } : { onClickCapture },
  };
}
