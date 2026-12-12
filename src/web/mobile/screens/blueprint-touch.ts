import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { keepMenuFocus, openHeld } from "../long-press";

/* 모바일 블루프린트 캔버스의 손가락(설계 4.1절). 노드·핀·선은 데스크톱과 같은 렌더러(components/apps/blueprint-canvas.tsx)가 그리고,
   여기서는 화면을 움직이는 계산과 제스처를 나누는 일만 한다. 탐색은 그래프를 고치지 않으므로 저장 요청도 실행 취소 항목도 생기지 않는다. */

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
/** 월드 좌표 w는 화면(캔버스 왼쪽 위 기준)의 w × zoom + (x, y)에 보인다. */
export type View = { x: number; y: number; zoom: number };
export type Box = { left: number; top: number; right: number; bottom: number };

export const MIN_ZOOM = 0.45, MAX_ZOOM = 1.8;
/** 아주 큰 그래프도 전체 맞춤이 되도록 더 줄일 수 있는 하한. */
const FLOOR = 0.06;
/** 이만큼 안에서 흔들린 것은 탭이다(CSS px). */
export const TAP_SLOP = 6;
const HOLD_MS = 560, TWICE_MS = 300, TWICE_SLOP = 28;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export const worldAt = (view: View, at: Point): Point => ({ x: (at.x - view.x) / view.zoom, y: (at.y - view.y) / view.zoom });

/** 화면의 at에 보이던 월드 점이 to로 가고 배율이 zoom이 되는 자리: t = m − w × z. */
export function viewHolding(view: View, at: Point, to: Point, zoom: number): View {
  const world = worldAt(view, at);
  return { x: to.x - world.x * zoom, y: to.y - world.y * zoom, zoom };
}
export type PinchStart = { view: View; middle: Point; gap: number };
/** 두 손가락의 중점 아래 같은 지점을 따라가며 거리의 비율만큼 확대한다. */
export function pinched(start: PinchStart, middle: Point, gap: number, low: number): View {
  return viewHolding(start.view, start.middle, middle, clamp(start.view.zoom * (gap / Math.max(1, start.gap)), low, MAX_ZOOM));
}
export const centred = (size: Size, world: Point, zoom: number): View => ({ x: size.width / 2 - world.x * zoom, y: size.height / 2 - world.y * zoom, zoom });
/** 상자가 여백 안에 다 들어오는 배율. */
export function fitZoom(size: Size, box: Box, pad: { x: number; y: number }, most = 1.1): number {
  const width = Math.max(1, box.right - box.left), height = Math.max(1, box.bottom - box.top);
  return clamp(Math.min((size.width - pad.x * 2) / width, (size.height - pad.y * 2) / height), FLOOR, most);
}
export const fitted = (size: Size, box: Box, pad: { x: number; y: number }, most?: number): View =>
  centred(size, { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }, fitZoom(size, box, pad, most));

/* ── 보던 자리: 이 기기의 이 저장소에 설계도마다 화면 중심의 월드 좌표와 배율로 남긴다. 화면 크기가 달라져도 같은 지점이 가운데다. ── */
const STORE_KEY = "relay-bp-view", KEEP = 40;
type Saved = { x: number; y: number; zoom: number };
function readSaved(): Record<string, Saved> {
  try {
    const value = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, Saved> : {};
  } catch { return {}; }
}
function savedFor(id: string): Saved | null {
  const at = readSaved()[id];
  return at && [at.x, at.y, at.zoom].every(Number.isFinite) && at.zoom > 0 ? at : null;
}
function saveView(id: string, size: Size, view: View) {
  const { [id]: _old, ...rest } = readSaved();
  const centre = worldAt(view, { x: size.width / 2, y: size.height / 2 });
  const next = Object.fromEntries([...Object.entries(rest), [id, { x: Math.round(centre.x * 10) / 10, y: Math.round(centre.y * 10) / 10, zoom: view.zoom }]].slice(-KEEP));
  try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 저장 공간이 없어도 탐색은 된다. */ }
}

/** 지금 그려진 캔버스. 패널의 「노드 추가」·「연결된 노드」·「포트」가 쓴다. 캔버스는 한 번에 하나뿐이다. */
export interface CanvasHandle {
  centre(): Point;
  show(nodeId: string, zoom?: number): void;
  fit(): void;
  zoomBy(step: number): void;
  wire(port: { side: "in" | "out"; nodeId: string; portId: string }): void;
}
export const canvas: { current: CanvasHandle | null } = { current: null };

const GLIDE_MS = 260;
const PAD = { x: 24, y: 28 };

/** 캔버스의 보기 상태. 손가락이 움직이는 동안은 화면에 바로 칠하고(paint), 멈추면 React 상태에 맞춘다(commit). */
export function useCanvasView({ on, id, stage, world, pan, setPan }: {
  on: boolean; id: string; stage: RefObject<HTMLDivElement | null>; world: RefObject<HTMLDivElement | null>; pan: View; setPan(view: View): void;
}) {
  const view = useRef<View>(pan);
  const size = useRef<Size>({ width: 0, height: 0 });
  const placed = useRef(false);
  if (!on) view.current = pan;

  const paint = useCallback((next: View) => {
    view.current = next;
    const board = stage.current, inner = world.current;
    if (!board || !inner) return;
    board.style.backgroundPosition = `${next.x}px ${next.y}px`;
    board.style.backgroundSize = `${24 * next.zoom}px ${24 * next.zoom}px`;
    board.style.setProperty("--bp-zoom", String(next.zoom));
    inner.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
    const label = document.querySelector<HTMLElement>("[data-bp-zoom-label]");
    if (label) label.textContent = `${Math.round(next.zoom * 100)}%`;
  }, [stage, world]);
  const commit = useCallback((keep = true) => {
    setPan(view.current);
    if (keep && size.current.width) saveView(id, size.current, view.current);
  }, [id, setPan]);
  const box = useCallback((): Box | null => {
    const nodes = Array.from(world.current?.querySelectorAll<HTMLElement>(".bp-node") ?? []);
    if (!nodes.length) return null;
    return {
      left: Math.min(...nodes.map((node) => node.offsetLeft)), top: Math.min(...nodes.map((node) => node.offsetTop)),
      right: Math.max(...nodes.map((node) => node.offsetLeft + node.offsetWidth)), bottom: Math.max(...nodes.map((node) => node.offsetTop + node.offsetHeight)),
    };
  }, [world]);
  /** 손가락으로 줄일 수 있는 하한. 전체 맞춤이 45%보다 작은 그래프는 거기까지 줄인다. */
  const low = useCallback(() => { const all = box(); return all && size.current.width ? Math.min(MIN_ZOOM, fitZoom(size.current, all, PAD)) : MIN_ZOOM; }, [box]);

  /** 부드럽게 옮긴다. 움직임을 줄인 기기에서는 바로 바뀐다(CSS). */
  const glide = useCallback((next: View) => {
    const board = stage.current;
    if (!board) return;
    board.dataset.glide = "";
    paint(next);
    commit();
    setTimeout(() => { delete board.dataset.glide; }, GLIDE_MS);
  }, [commit, paint, stage]);
  const fit = useCallback(() => { const all = box(); if (all) glide(fitted(size.current, all, PAD)); }, [box, glide]);
  const zoomBy = useCallback((step: number) => {
    const middle = { x: size.current.width / 2, y: size.current.height / 2 };
    const next = Math.round((view.current.zoom + step) * 100) / 100;
    glide(viewHolding(view.current, middle, middle, clamp(next, low(), MAX_ZOOM)));
  }, [glide, low]);
  const show = useCallback((nodeId: string, zoom?: number) => {
    const node = world.current?.querySelector<HTMLElement>(`.bp-node[data-node-id="${CSS.escape(nodeId)}"]`);
    if (!node) return;
    // 노드 하나가 화면 너비의 4분의 3쯤 차지하는 배율. 좁은 화면에서도 글을 읽을 수 있다.
    const near = clamp((size.current.width - 96) / node.offsetWidth, 0.8, 1.4);
    glide(centred(size.current, { x: node.offsetLeft + node.offsetWidth / 2, y: node.offsetTop + node.offsetHeight / 2 }, zoom ?? near));
  }, [glide, world]);
  const centre = useCallback(() => worldAt(view.current, { x: size.current.width / 2, y: size.current.height / 2 }), []);

  // 처음에는 보던 자리, 없으면 전체. 회전하거나 글자판이 올라와 크기가 바뀌면 가운데 지점을 그대로 둔다.
  useLayoutEffect(() => {
    const board = stage.current;
    if (!on || !board) return;
    const place = () => {
      const next = { width: board.clientWidth, height: board.clientHeight };
      if (!next.width || !next.height || (placed.current && next.width === size.current.width && next.height === size.current.height)) return;
      const before = size.current;
      size.current = next;
      if (!placed.current) {
        placed.current = true;
        const at = savedFor(id), all = box();
        paint(at ? centred(next, at, clamp(at.zoom, FLOOR, MAX_ZOOM)) : all ? fitted(next, all, PAD) : { x: 36, y: 24, zoom: 1 });
      } else {
        paint(centred(next, worldAt(view.current, { x: before.width / 2, y: before.height / 2 }), view.current.zoom));
        // 쓰던 칸이 글자판에 가리면 그만큼 올린다.
        const field = document.activeElement;
        if (field instanceof HTMLElement && field.matches("input, textarea") && board.contains(field)) {
          const over = field.getBoundingClientRect().bottom - (board.getBoundingClientRect().bottom - 16);
          if (over > 0) paint({ ...view.current, y: view.current.y - over });
        }
      }
      setPan(view.current);
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(board);
    return () => watch.disconnect();
  }, [on, id, box, paint, setPan, stage]);

  return { view, paint, commit, glide, fit, zoomBy, show, centre, low };
}
export type CanvasView = ReturnType<typeof useCanvasView>;

/** 제스처를 나눈 결과를 받는 쪽. T는 잡은 것(이동 손잡이·포트)이다. */
export interface TouchTargets<T> {
  /** 손가락이 움직이기 시작한 자리에서 잡을 것. 없으면 화면을 옮긴다. */
  grab(target: Element, at: Point): T | null;
  move(held: T, at: Point, by: Point): void;
  drop(held: T, at: Point, by: Point): void;
  /** 확정하지 않고 되돌린다(두 번째 손가락·취소·화면 전환). */
  cancel(held: T): void;
  tap(target: Element, at: Point, twice: boolean): void;
}
type Finger = { at: Point; client: Point };
type Mode<T> =
  | { kind: "idle" } | { kind: "done" }
  | { kind: "press"; id: number; from: Finger; target: Element; timer: ReturnType<typeof setTimeout> }
  | { kind: "pan"; id: number; from: Point; view: View }
  | { kind: "hold"; id: number; from: Point; held: T }
  | { kind: "pinch"; ids: [number, number]; start: PinchStart; low: number };

const middleOf = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const gapOf = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function useCanvasTouch<T>({ on, stage, canvasView, targets }: { on: boolean; stage: RefObject<HTMLDivElement | null>; canvasView: CanvasView; targets: TouchTargets<T> }) {
  const latest = useRef(targets);
  latest.current = targets;
  const { view, paint, commit, low } = canvasView;

  useEffect(() => {
    const board = stage.current;
    if (!on || !board) return;
    const fingers = new Map<number, Finger>();
    let mode: Mode<T> = { kind: "idle" };
    let last: { time: number; at: Point } | null = null;
    /** 이때까지 오는 click은 화면을 옮기거나 확대한 손가락이 남긴 것이다. */
    let quietUntil = 0;

    const read = (event: PointerEvent): Finger => {
      const box = board.getBoundingClientRect();
      return { client: { x: event.clientX, y: event.clientY }, at: { x: event.clientX - box.left, y: event.clientY - box.top } };
    };
    /** 끝나지 않은 일을 되돌린다. 두 번째 손가락이 닿거나 브라우저가 손가락을 가져갔을 때. */
    const drop = () => {
      if (mode.kind === "press") clearTimeout(mode.timer);
      if (mode.kind === "hold") latest.current.cancel(mode.held);
      if (mode.kind === "pan" || mode.kind === "pinch") commit();
    };
    /** 남은 손가락으로 다시 시작한다. 지금 보이는 자리가 새 기준이라 튀지 않는다. */
    const rebase = () => {
      const left = [...fingers.entries()];
      if (left.length >= 2) {
        const [[a, one], [b, two]] = left as [[number, Finger], [number, Finger]];
        mode = { kind: "pinch", ids: [a, b], start: { view: view.current, middle: middleOf(one.at, two.at), gap: gapOf(one.at, two.at) }, low: low() };
        for (const [id] of left) try { board.setPointerCapture(id); } catch { /* 이미 떨어진 손가락이다. */ }
      } else if (left.length === 1) mode = { kind: "pan", id: left[0]![0], from: left[0]![1].at, view: view.current };
      else mode = { kind: "idle" };
    };
    const hush = () => { quietUntil = performance.now() + 350; };

    const down = (event: PointerEvent) => {
      const target = event.target as Element;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      // 고치고 있는 칸에서는 글자를 고르고 굴리는 본래 동작이 먼저다.
      const field = target.closest("input, textarea");
      if (field && field === document.activeElement && !fingers.size) return;
      delete board.dataset.glide;
      const finger = read(event);
      fingers.set(event.pointerId, finger);
      if (fingers.size > 1) {
        if (mode.kind === "done" || fingers.size > 2) return;
        drop();
        rebase();
        hush();
        return;
      }
      quietUntil = 0; // 새로 누른 손가락의 click은 앞선 동작이 남긴 것이 아니다.
      mode = { kind: "press", id: event.pointerId, from: finger, target, timer: setTimeout(() => {
        if (mode.kind !== "press") return;
        const { from } = mode;
        mode = { kind: "done" };
        if (target.isConnected) openHeld(target, from.client.x, from.client.y);
      }, HOLD_MS) };
    };
    const move = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) return;
      const finger = read(event);
      fingers.set(event.pointerId, finger);
      if (mode.kind === "press" && mode.id === event.pointerId) {
        if (gapOf(mode.from.at, finger.at) <= TAP_SLOP) return;
        clearTimeout(mode.timer);
        const held = latest.current.grab(mode.target, mode.from.client);
        mode = held ? { kind: "hold", id: event.pointerId, from: mode.from.client, held } : { kind: "pan", id: event.pointerId, from: finger.at, view: view.current };
        try { board.setPointerCapture(event.pointerId); } catch { /* 이미 떨어진 손가락이다. */ }
      }
      if (mode.kind === "pan" && mode.id === event.pointerId) paint({ ...mode.view, x: mode.view.x + finger.at.x - mode.from.x, y: mode.view.y + finger.at.y - mode.from.y });
      else if (mode.kind === "hold" && mode.id === event.pointerId) latest.current.move(mode.held, finger.client, { x: finger.client.x - mode.from.x, y: finger.client.y - mode.from.y });
      else if (mode.kind === "pinch") {
        const one = fingers.get(mode.ids[0]), two = fingers.get(mode.ids[1]);
        if (one && two) paint(pinched(mode.start, middleOf(one.at, two.at), gapOf(one.at, two.at), mode.low));
      }
    };
    const up = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) return;
      const finger = read(event);
      fingers.delete(event.pointerId);
      if (mode.kind === "press" && mode.id === event.pointerId) {
        clearTimeout(mode.timer);
        const { target, from } = mode, now = performance.now();
        mode = { kind: "idle" };
        const twice = Boolean(last && now - last.time < TWICE_MS && gapOf(last.at, from.at) < TWICE_SLOP);
        last = twice ? null : { time: now, at: from.at };
        latest.current.tap(target, from.client, twice);
        return;
      }
      hush();
      if (mode.kind === "hold" && mode.id === event.pointerId) {
        const { held, from } = mode;
        mode = { kind: "idle" };
        latest.current.drop(held, finger.client, { x: finger.client.x - from.x, y: finger.client.y - from.y });
      } else if (mode.kind === "pan" || mode.kind === "pinch") { commit(); rebase(); }
      if (!fingers.size) mode = { kind: "idle" };
    };
    const cancel = (event: PointerEvent) => {
      if (!fingers.delete(event.pointerId)) return;
      drop();
      hush();
      rebase();
    };
    // 캡처를 노드에서 캔버스로 옮길 때도 노드 쪽에서 이 이벤트가 온다. 캔버스가 잃었을 때만 취소다.
    const lost = (event: PointerEvent) => { if (event.target === board) cancel(event); };
    const reset = () => { drop(); fingers.clear(); mode = { kind: "idle" }; };
    const hidden = () => { if (document.hidden) reset(); };

    const click = (event: MouseEvent) => { if (performance.now() < quietUntil) { event.preventDefault(); event.stopPropagation(); } };
    // Android는 길게 누르면 스스로 contextmenu를 보낸다. 누르고 있을 때만 메뉴를 열고, 움직이는 중이면 무시한다.
    const menu = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      if (mode.kind === "press") { clearTimeout(mode.timer); mode = { kind: "done" }; keepMenuFocus(); hush(); }
      else if (mode.kind !== "idle") { event.preventDefault(); event.stopPropagation(); }
    };
    const wheel = (event: WheelEvent) => {
      const field = (event.target as Element).closest("input, textarea");
      if (field && field === document.activeElement) return;
      event.preventDefault();
      const box = board.getBoundingClientRect(), at = { x: event.clientX - box.left, y: event.clientY - box.top };
      paint(viewHolding(view.current, at, at, clamp(view.current.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1), low(), MAX_ZOOM)));
      commit();
    };
    const pinchPage = (event: Event) => event.preventDefault();
    // 빠르게 밀고 손을 떼면 브라우저가 관성 스크롤이 시작된 줄 알고, 다음 탭을 「관성을 멈추는 손가락」으로 여겨 click을 버린다.
    // 화면을 옮기는 손가락은 캔버스의 것이라고 알린다. 아직 누르고만 있을 때는 탭이 될 수 있으므로 그대로 둔다.
    const own = (event: TouchEvent) => { if (event.cancelable && mode.kind !== "idle" && mode.kind !== "press") event.preventDefault(); };

    board.addEventListener("pointerdown", down);
    board.addEventListener("pointermove", move);
    board.addEventListener("pointerup", up);
    board.addEventListener("pointercancel", cancel);
    board.addEventListener("lostpointercapture", lost);
    board.addEventListener("click", click, true);
    board.addEventListener("contextmenu", menu, true);
    board.addEventListener("wheel", wheel, { passive: false });
    board.addEventListener("gesturestart", pinchPage);
    board.addEventListener("touchmove", own, { passive: false });
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      board.removeEventListener("pointerdown", down);
      board.removeEventListener("pointermove", move);
      board.removeEventListener("pointerup", up);
      board.removeEventListener("pointercancel", cancel);
      board.removeEventListener("lostpointercapture", lost);
      board.removeEventListener("click", click, true);
      board.removeEventListener("contextmenu", menu, true);
      board.removeEventListener("wheel", wheel);
      board.removeEventListener("gesturestart", pinchPage);
      board.removeEventListener("touchmove", own);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("blur", reset);
    };
  }, [on, stage, view, paint, commit, low]);
}

/* ── 포트: 핀은 12px이라 손가락으로는 주변까지 잡아 준다. 손가락 아래에 여럿이 겹치면 고르게 한다. ── */
export type NearPort = { side: "in" | "out"; nodeId: string; portId: string; gap: number };
const CROWD = 9;
export function portsNear(board: HTMLElement, at: Point, zoom: number): NearPort[] {
  // 전체 맞춤으로 작게 줄인 화면에서는 노드를 누르려던 손가락이 포트를 잡지 않게 한다.
  if (zoom < MIN_ZOOM) return [];
  const reach = clamp(16 * zoom + 6, 10, 24);
  return Array.from(board.querySelectorAll<HTMLElement>("[data-bp-pin]")).flatMap((pin) => {
    const dot = (pin.querySelector(".bp-pin-dot") ?? pin).getBoundingClientRect();
    const gap = gapOf(at, { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 });
    return gap <= reach ? [{ side: pin.dataset.bpPinSide as "in" | "out", nodeId: pin.dataset.bpNodeId!, portId: pin.dataset.bpPortId!, gap }] : [];
  }).sort((a, b) => a.gap - b.gap);
}
/** 가장 가까운 것과 거리가 비슷해 어느 것을 눌렀는지 알 수 없는 포트들. */
export const crowded = (near: NearPort[]) => near.filter((port) => port.gap <= near[0]!.gap + CROWD);
