/* 길게 누르기 → 원래의 우클릭 메뉴. Android는 길게 누르면 브라우저가 contextmenu를 보내지만 iOS Safari는 보내지 않는다.
   같은 이벤트를 대신 보내므로 메뉴의 항목과 조건은 데스크톱과 하나다. 캔버스는 자기 제스처를 따로 다룬다(screens/blueprint-touch.ts). */
const HOLD_MS = 560, SLOP = 10;
/** 글을 고르거나 쓰는 자리. 여기서는 길게 누르기가 글자 선택이다. */
const TEXT = "input, textarea, select, [contenteditable=true], .ProseMirror, .chat-log, .bp-stage";

/** 누른 채 메뉴가 열리면 브라우저가 손을 뗄 때 초점을 본문으로 되돌린다. 화살표 키와 화면 낭독기가 메뉴에서 이어지도록 다시 준다. */
export function keepMenuFocus(root: Document = document) {
  root.addEventListener("pointerup", () => setTimeout(() => {
    const menu = root.querySelector<HTMLElement>(".desktop-menu:not([data-leaving])");
    if (menu && !menu.contains(root.activeElement)) menu.focus({ preventScroll: true });
  }, 60), { capture: true, once: true });
}

/** 누른 자리의 우클릭 메뉴를 연다. 메뉴가 열렸으면 손을 뗄 때 오는 click은 그 줄을 누른 것이 아니므로 삼킨다. */
export function openHeld(target: Element, x: number, y: number, root: Document = document): boolean {
  const opened = !target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 2 }));
  if (!opened) return false;
  keepMenuFocus(root);
  const swallow = (click: Event) => { click.preventDefault(); click.stopPropagation(); };
  window.addEventListener("click", swallow, { capture: true, once: true });
  root.addEventListener("pointerup", () => setTimeout(() => window.removeEventListener("click", swallow, true), 60), { capture: true, once: true });
  root.addEventListener("pointercancel", () => window.removeEventListener("click", swallow, true), { capture: true, once: true });
  return true;
}

export function startLongPress(root: Document = document) {
  let timer: ReturnType<typeof setTimeout> | undefined, from: { id: number; x: number; y: number; target: Element } | null = null;
  const clear = () => { clearTimeout(timer); timer = undefined; from = null; };
  const down = (event: PointerEvent) => {
    clear();
    const target = event.target as Element | null;
    if (event.pointerType !== "touch" || !event.isPrimary || !target || target.closest(TEXT)) return;
    from = { id: event.pointerId, x: event.clientX, y: event.clientY, target };
    timer = setTimeout(() => {
      const at = from;
      clear();
      if (at && target.isConnected) openHeld(target, at.x, at.y, root);
    }, HOLD_MS);
  };
  const move = (event: PointerEvent) => { if (from && event.pointerId === from.id && Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP) clear(); };
  // 다른 곳이 스스로 굴러도(경로 표시줄, 새로 온 글) 누르고 있는 줄은 그대로다. 그 줄을 담은 목록이 움직일 때만 그만둔다.
  const scrolled = (event: Event) => { if (from && (event.target as Node).contains(from.target)) clear(); };
  const native = (event: MouseEvent) => { if (!event.isTrusted) return; if (from) keepMenuFocus(root); clear(); };
  const pairs: Array<[string, EventListener]> = [["pointerdown", down as EventListener], ["pointermove", move as EventListener], ["pointerup", clear], ["pointercancel", clear], ["scroll", scrolled], ["contextmenu", native as EventListener]];
  for (const [type, run] of pairs) root.addEventListener(type, run, { capture: true, passive: true });
  return () => { clear(); for (const [type, run] of pairs) root.removeEventListener(type, run, true); };
}
