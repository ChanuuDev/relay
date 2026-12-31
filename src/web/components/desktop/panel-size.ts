import type { RefCallback } from "react";
import { savedSize, saveSize } from "./split-view";
import type { ResizeDir } from "./use-window-behavior";
import { settleSize } from "../../lib/motion";

/* 다이얼로그와 팝오버를 끝을 끌어 키운다. Radix의 Content에 `{...sizable("이름")}`만 펼치면 된다.
   손잡이 요소를 두지 않고 포인터 자리로 끝을 알아본다. 창 자체가 굴러가는 것(overflow: auto)이 많아 안에 둔 손잡이는 내용과 함께 밀리고,
   밖에 둔 손잡이를 누르면 Radix가 바깥을 누른 것으로 보고 창을 닫는다.
   크기는 min-width·min-height로만 준다. 그래서 기본 크기보다 작아지지 않고, 내용이 늘면 전처럼 더 커진다. */

/** 창 밖·안으로 끝을 잡아 주는 폭과, 모서리로 치는 길이(px). */
const OUTSIDE = 6, INSIDE = 3, ALONG = 14, INNER_CORNER = 8;
/** 화면 끝과 남겨 두는 거리. 팝오버는 collisionPadding과 같다. */
const POPOVER_GAP = 12, DIALOG_GAP = { x: 16, y: 24 };
const CURSORS: Record<ResizeDir, string> = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize" };
/** 끝에 걸친 포인터가 실제로는 위에 뜬 다른 것을 가리키는지 볼 때 쓰는, 떠 있는 것들. */
const LAYERS = '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="select-content"]';

type Size = { w: number; h: number };
type Panel = { el: HTMLElement; name: string; /** 끌어서 정한 높이 */ tall?: number | null; settling?: { kill: () => void } };
type Drag = { panel: Panel; dir: ResizeDir; pointer: number; x: number; y: number; box: DOMRect; start: Size; least: Size; most: Size; want?: Size };

/** 지금 떠 있는 창. 뒤에 있을수록 나중에 열린 것이라 위에 있다. */
const panels: Panel[] = [];
let drag: Drag | null = null;
let aimed: { el: HTMLElement | SVGElement; value: string; priority: string } | null = null;

const popperOf = (el: HTMLElement) => (el.parentElement?.hasAttribute("data-radix-popper-content-wrapper") ? el.parentElement : null);
const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(value, Math.max(least, most)));
const keyOf = (panel: Panel, axis: "width" | "height") => `panel-${panel.name}-${axis}`;

/** 최소 크기를 준다. null은 기본 크기다. 화면이 줄어도 넘치지 않게 CSS가 화면 크기로 막는다. */
function apply(panel: Panel, { w, h }: { w?: number | null; h?: number | null }) {
  const { el } = panel, popper = popperOf(el), room = popper ? POPOVER_GAP : DIALOG_GAP.y;
  if (w !== undefined) el.style.minWidth = w === null ? "" : `min(${w}px, calc(100vw - ${(popper ? POPOVER_GAP : DIALOG_GAP.x) * 2}px))`;
  if (h === undefined) return;
  panel.tall = h;
  // 붙은 자리에서 열린 팝오버는 그쪽에 남은 높이까지, 끌어서 자리를 정한 팝오버는 화면까지 커진다.
  const most = popper && !popper.hasAttribute("data-placed") ? `var(--radix-popover-content-available-height, calc(100vh - ${room * 2}px))` : `calc(100vh - ${room * 2}px)`;
  el.style.minHeight = h === null ? "" : `min(${h}px, ${most})`;
  // 늘어난 높이를 어느 칸이 받는지는 styles.css의 [data-grown]이 정한다.
  el.toggleAttribute("data-grown", h !== null);
}

/** 끌어서 키운 팝오버는 반대쪽 끝이 움직이지 않게 자리를 붙잡아 둔다. null이면 다시 단추에 붙는다. */
function place(popper: HTMLElement, at: { x: number; y: number } | null) {
  popper.toggleAttribute("data-placed", at !== null);
  for (const axis of ["x", "y"] as const) at ? popper.style.setProperty(`--placed-${axis}`, `${at[axis]}px`) : popper.style.removeProperty(`--placed-${axis}`);
}

/** 키우기 전의 크기. 높이는 지금 폭에서 잰다(폭이 넓어지면 글이 덜 접힌다). */
function leastOf({ el }: Panel): Size {
  const { minWidth, minHeight } = el.style, grown = el.hasAttribute("data-grown");
  el.style.minHeight = "";
  el.removeAttribute("data-grown");
  const h = el.offsetHeight;
  el.style.minWidth = "";
  const w = el.offsetWidth;
  Object.assign(el.style, { minWidth, minHeight });
  el.toggleAttribute("data-grown", grown);
  return { w, h };
}

/** 포인터가 어느 창의 어느 끝에 있는지. 위에 있는 창부터 보고, 창 안쪽이면 그 아래 창은 보지 않는다. */
function edgeAt({ clientX: x, clientY: y, target }: MouseEvent): { panel: Panel; dir: ResizeDir } | null {
  if (!(target instanceof Element)) return null;
  for (let index = panels.length - 1; index >= 0; index--) {
    const panel = panels[index]!, { el } = panel;
    if (el.dataset.state === "closed") continue;
    const box = el.getBoundingClientRect();
    const left = x - box.left, right = box.right - x, top = y - box.top, bottom = box.bottom - y;
    if (Math.min(left, right, top, bottom) < -OUTSIDE) {
      // 다이얼로그가 떠 있는 동안에는 그 아래 창을 만질 수 없다.
      if (popperOf(el)) continue;
      return null;
    }
    if (!el.contains(target)) {
      const layer = target.closest(LAYERS);
      if (layer && !layer.contains(el) && !panels.slice(0, index).some((below) => layer.contains(below.el))) return null;
    }
    let vertical = top < INSIDE ? "n" : bottom < INSIDE ? "s" : "", side = left < INSIDE ? "w" : right < INSIDE ? "e" : "";
    // 둥근 모서리는 네모의 꼭짓점보다 안쪽에 보이므로 안쪽도 조금 잡아 준다.
    const reach = vertical || side ? ALONG : INNER_CORNER, corner = Math.min(left, right) < reach && Math.min(top, bottom) < reach;
    if (corner) { vertical ||= top < bottom ? "n" : "s"; side ||= left < right ? "w" : "e"; }
    return vertical || side ? { panel, dir: `${vertical}${side}` as ResizeDir } : null;
  }
  return null;
}

/** 포인터가 가리키는 요소에만 커서를 준다. 원래 값은 벗어날 때 돌려준다. */
function aim(target: EventTarget | null, cursor = "") {
  if (aimed && aimed.el !== target) { aimed.el.style.setProperty("cursor", aimed.value, aimed.priority); aimed = null; }
  if (!cursor || !(target instanceof HTMLElement || target instanceof SVGElement)) return;
  aimed ??= { el: target, value: target.style.getPropertyValue("cursor"), priority: target.style.getPropertyPriority("cursor") };
  target.style.setProperty("cursor", cursor, "important");
}

const hush = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };

function onDown(event: PointerEvent) {
  // 손가락은 끝을 정확히 짚기 어렵고 굴리기와 겹친다. 마우스와 펜만 받는다.
  if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch" || drag) return;
  const hit = edgeAt(event);
  if (!hit) return;
  // 여기서 멈춰야 Radix가 바깥을 누른 것으로 보지 않는다.
  hush(event);
  const { panel, dir } = hit, { el } = panel;
  panel.settling?.kill();
  const box = el.getBoundingClientRect(), popover = popperOf(el) !== null, least = leastOf(panel);
  const most = popover
    ? { w: dir.includes("w") ? box.right - POPOVER_GAP : window.innerWidth - POPOVER_GAP - box.left, h: dir.includes("n") ? box.bottom - POPOVER_GAP : window.innerHeight - POPOVER_GAP - box.top }
    : { w: window.innerWidth - DIALOG_GAP.x * 2, h: window.innerHeight - DIALOG_GAP.y * 2 };
  drag = { panel, dir, pointer: event.pointerId, x: event.clientX, y: event.clientY, box, start: { w: el.offsetWidth, h: el.offsetHeight }, least, most };
  el.setPointerCapture(event.pointerId);
  document.body.dataset.windowDragging = "";
  aim(el, CURSORS[dir]);
}

function onMove(event: PointerEvent) {
  if (!drag) {
    const hit = event.pointerType === "touch" || event.buttons ? null : edgeAt(event);
    aim(hit && event.target, hit ? CURSORS[hit.dir] : "");
    return;
  }
  if (event.pointerId !== drag.pointer) return;
  event.stopImmediatePropagation();
  const { panel, dir, box, start, least, most } = drag, { el } = panel, popper = popperOf(el);
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!drag.want && !dx && !dy) return;
  // 다이얼로그는 가운데 정렬이라 양쪽으로 커진다. 끝이 포인터를 따라오게 움직인 거리의 두 배로 늘린다.
  const times = popper ? 1 : 2, want = drag.want ??= { ...start };
  if (/[ew]/.test(dir)) want.w = Math.round(clamp(start.w + dx * times * (dir.includes("w") ? -1 : 1), least.w, most.w));
  if (/[ns]/.test(dir)) want.h = Math.round(clamp(start.h + dy * times * (dir.includes("n") ? -1 : 1), least.h, most.h));
  if (popper) place(popper, { x: box.left, y: box.top });
  apply(panel, { ...(/[ew]/.test(dir) ? { w: want.w } : {}), ...(/[ns]/.test(dir) ? { h: want.h } : {}) });
  if (popper) place(popper, { x: dir.includes("w") ? box.right - el.offsetWidth : box.left, y: dir.includes("n") ? box.bottom - el.offsetHeight : box.top });
}

function onUp(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  event.stopImmediatePropagation();
  // 끝을 놓은 자리의 단추나 배경이 눌리지 않게, 이어서 오는 click 하나를 삼킨다.
  window.addEventListener("click", hush, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", hush, { capture: true }));
  finish();
}

function finish() {
  if (!drag) return;
  const { panel, dir, want, least } = drag;
  drag = null;
  delete document.body.dataset.windowDragging;
  aim(null);
  if (!want) return;
  if (/[ew]/.test(dir)) keep(panel, "width", want.w > least.w ? want.w : null);
  if (/[ns]/.test(dir)) keep(panel, "height", want.h > least.h ? want.h : null);
}

/** 정한 크기를 남긴다. 기본까지 줄였으면 기억을 지워 다시 내용에 맞춘다. 이름이 없는 창은 여는 동안만 기억한다. */
function keep(panel: Panel, axis: "width" | "height", size: number | null) {
  if (size === null) apply(panel, axis === "width" ? { w: null } : { h: null });
  if (panel.name) saveSize(keyOf(panel, axis), size);
}

/** 끝을 두 번 누르면 기본 크기로 돌아간다. */
function onDoubleClick(event: MouseEvent) {
  const hit = edgeAt(event);
  if (!hit) return;
  hush(event);
  const { panel } = hit, { el } = panel, popper = popperOf(el), from = { w: el.offsetWidth, h: el.offsetHeight };
  if (panel.name) { saveSize(keyOf(panel, "width"), null); saveSize(keyOf(panel, "height"), null); }
  if (popper) place(popper, null);
  panel.settling?.kill();
  panel.settling = settleSize(el, from, leastOf(panel), () => apply(panel, { w: null, h: null }));
}

/** 화면 크기가 바뀌면 붙잡아 둔 팝오버를 단추 곁으로 돌려보낸다. */
function onResize() {
  for (const panel of panels) {
    const popper = popperOf(panel.el);
    if (!popper?.hasAttribute("data-placed")) continue;
    place(popper, null);
    apply(panel, { h: panel.tall ?? null });
  }
}

const LISTENERS = { pointerdown: onDown, pointermove: onMove, pointerup: onUp, pointercancel: onUp, dblclick: onDoubleClick, resize: onResize } as const;
function listen(on: boolean) {
  for (const [type, listener] of Object.entries(LISTENERS)) window[on ? "addEventListener" : "removeEventListener"](type, listener as EventListener, true);
}

function attach(name: string): RefCallback<HTMLElement> {
  return (el) => {
    // 모바일 화면의 창은 아래에서 올라온 시트라 크기를 화면이 정한다.
    if (!el || document.documentElement.hasAttribute("data-mobile-shell")) return;
    const panel: Panel = { el, name };
    apply(panel, { w: (name && savedSize(keyOf(panel, "width"))) || null, h: (name && savedSize(keyOf(panel, "height"))) || null });
    if (panels.push(panel) === 1) listen(true);
    return () => {
      if (drag?.panel === panel) finish();
      panel.settling?.kill();
      panels.splice(panels.indexOf(panel), 1);
      if (!panels.length) { aim(null); listen(false); }
    };
  };
}

const known = new Map<string, { ref: RefCallback<HTMLElement>; "data-sizable": string }>();
/** 끝을 끌어 키우는 Dialog.Content·Popover.Content에 펼치는 속성. 크기는 name마다 기억한다.
 *  내용이 그때그때 다른 창(묻는 창)은 이름 없이 쓴다. 그러면 닫을 때 크기를 잊는다. */
export function sizable(name = "") {
  let props = known.get(name);
  if (!props) known.set(name, props = { ref: attach(name), "data-sizable": name });
  return props;
}
