import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { FileWarning, LoaderCircle, Maximize, Minus, Plus, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { SketchButton } from "./sketch";
import { imagePaper } from "../../lib/sketch";
import { readDrawing } from "../../lib/sketch-drawing";
import { keepNextTap } from "../../lib/touch";
import { Button } from "../ui/button";

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 32;
const ZOOM_STEP = 1.25;
type Point = { x: number; y: number };
const origin = (content: number, viewport: number) => Math.max(0, (viewport - content) / 2);
type ImageState = { fit: boolean; scale: number; turn: number };

/** 그림 한 장을 창에 맞춤·확대·축소·실제 크기·회전으로 본다. 뷰어 창(디스크의 파일)과 메모 창(메모에 올린 그림), 채팅의 크게 보기가 같이 쓴다.
 *  toolbar는 확대·회전 단추를 놓을 자리를 정한다. meta는 아래 줄에서 그림 크기 뒤에 붙는 글(파일 크기·시각), side는 오른쪽 글(경로)이고,
 *  broken은 그림을 읽지 못했을 때 안내 아래에 둘 단추다. focusable이면 그림 자리가 초점을 받아 +·-·0·1·R 키가 먹는다.
 *  simple이면 단추를 「− 100% +」만 두고, gap은 맞춤일 때 그림 둘레에 비울 자리(양쪽 합), onBackdrop은 그림 바깥을 눌렀을 때 할 일이다. */
export function ImageView({ src, name, toolbar, meta, side, broken, focusable, simple, gap = 32, onBackdrop, attach }: {
  src: string; name: string; toolbar: (buttons: ReactNode) => ReactNode; meta?: string; side?: string; broken?: ReactNode; focusable?: boolean;
  attach?: (file: File) => Promise<void>;
  simple?: boolean; gap?: number; onBackdrop?: () => void;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<ImageState>({ fit: true, scale: 1, turn: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ anchor: Point; screen: Point } | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const pressed = useRef<Point | null>(null);
  const fingers = useRef(new Map<number, Point>());
  const pinch = useRef<{ gap: number; scale: number; anchor: Point } | null>(null);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const reset = () => {
      for (const id of fingers.current.keys()) if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
      if (drag.current && element.hasPointerCapture(drag.current.id)) element.releasePointerCapture(drag.current.id);
      fingers.current.clear();
      pressed.current = drag.current = pinch.current = pending.current = null;
    };
    const observer = new ResizeObserver(([entry]) => {
      reset();
      setBox({ w: Math.round(entry!.contentRect.width), h: Math.round(entry!.contentRect.height) });
    });
    observer.observe(element);
    window.addEventListener("blur", reset);
    document.addEventListener("visibilitychange", reset);
    // 그림 바깥을 누르고만 있을 때는 닫는 탭이 될 수 있으므로 그대로 둔다.
    const release = keepNextTap(element, () => fingers.current.size > 0 && !pressed.current);
    return () => {
      release();
      observer.disconnect();
      window.removeEventListener("blur", reset);
      document.removeEventListener("visibilitychange", reset);
      reset();
    };
  }, []);
  const rotated = view.turn % 2 === 1;
  const shown = natural ? (rotated ? { w: natural.h, h: natural.w } : natural) : null;
  // 맞춤 배율: 창에 들어가도록 줄이되, 작은 그림은 키우지 않는다.
  const fitScale = shown && box.w && box.h ? Math.min(1, Math.max(ZOOM_MIN, (box.w - gap) / shown.w), Math.max(ZOOM_MIN, (box.h - gap) / shown.h)) : 1;
  const scale = view.fit ? fitScale : view.scale;
  // 확대 시작 때의 이미지 좌표를 저장한다. 가장자리에서 스크롤이 잘려도 다음 이동의 기준은 변하지 않는다.
  const anchorAt = (element: HTMLDivElement, screen: Point) => ({
    x: (screen.x + element.scrollLeft - origin((shown?.w ?? 0) * scale, box.w)) / scale,
    y: (screen.y + element.scrollTop - origin((shown?.h ?? 0) * scale, box.h)) / scale,
  });
  useLayoutEffect(() => {
    const element = scrollRef.current, change = pending.current;
    pending.current = null;
    if (!element || !change || !shown || view.fit) return;
    element.scrollLeft = change.anchor.x * scale + origin(shown.w * scale, box.w) - change.screen.x;
    element.scrollTop = change.anchor.y * scale + origin(shown.h * scale, box.h) - change.screen.y;
  }, [view, scale, box, shown]);

  const zoomTo = (next: number, x = box.w / 2, y = box.h / 2, anchor?: Point) => {
    const target = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    const element = scrollRef.current;
    if (element) pending.current = { screen: { x, y }, anchor: anchor ?? anchorAt(element, { x, y }) };
    setView((now) => ({ ...now, fit: false, scale: target }));
  };
  // 휠(Ctrl을 누른 것 포함)은 가리킨 곳을 중심으로 확대한다. React가 거는 휠 처리는 기본 동작을 막지 못해 화면 전체가 확대되므로 직접 건다.
  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  wheel.current = (event) => {
    const element = scrollRef.current;
    if (!natural || !element) return;
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    // 트랙패드로 벌리고 오므리는 것은 Ctrl을 누른 아주 작은 휠로 온다.
    const pinch = event.ctrlKey && event.deltaMode === 0 && Math.abs(event.deltaY) < 40;
    const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : pinch ? 0.01 : 0.0015));
    zoomTo(scale * factor, event.clientX - rect.left, event.clientY - rect.top);
  };
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => wheel.current(event);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);
  // 바깥에서 눌러 바깥에서 뗀 것만 바깥을 누른 것이다(그림을 끌다가 바깥에서 놓은 것은 아니다).
  const spread = (element: HTMLDivElement) => {
    const [a, b] = fingers.current.values();
    if (!a || !b || !shown) return null;
    const gap = Math.hypot(a.x - b.x, a.y - b.y);
    if (gap < 1) return null;
    const rect = element.getBoundingClientRect();
    return { gap, x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top };
  };
  const rebase = (element: HTMLDivElement) => {
    const first = fingers.current.entries().next().value;
    const now = spread(element);
    pinch.current = now && { gap: now.gap, anchor: anchorAt(element, now), scale };
    drag.current = first && fingers.current.size === 1 ? { id: first[0], ...first[1], left: element.scrollLeft, top: element.scrollTop } : null;
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const point = { x: event.clientX, y: event.clientY };
    pressed.current = event.target === element && !fingers.current.size ? point : null;
    if (event.pointerType === "touch" && natural) {
      element.setPointerCapture(event.pointerId);
      fingers.current.set(event.pointerId, point);
      if (fingers.current.size <= 2) rebase(element);
    } else if (overflow && event.button === 0) {
      drag.current = { id: event.pointerId, ...point, left: element.scrollLeft, top: element.scrollTop };
      element.setPointerCapture(event.pointerId);
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = event.currentTarget, start = pressed.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) pressed.current = null;
    if (fingers.current.has(event.pointerId)) {
      fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.current.size >= 2) {
        const from = pinch.current, now = spread(element);
        if (!from) rebase(element);
        else if (now) zoomTo(from.scale * now.gap / from.gap, now.x, now.y, from.anchor);
        return;
      }
    }
    if (drag.current?.id !== event.pointerId) return;
    element.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
    element.scrollTop = drag.current.top - (event.clientY - drag.current.y);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.type === "pointercancel") pressed.current = null;
    if (fingers.current.delete(event.pointerId)) rebase(event.currentTarget);
    else if (drag.current?.id === event.pointerId) drag.current = null;
  };
  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case "+": case "=": event.preventDefault(); zoomTo(scale * ZOOM_STEP); return;
      case "-": event.preventDefault(); zoomTo(scale / ZOOM_STEP); return;
      case "0": event.preventDefault(); setView((now) => ({ ...now, fit: true })); return;
      case "1": event.preventDefault(); zoomTo(1); return;
      case "r": case "R": event.preventDefault(); setView((now) => ({ ...now, turn: (now.turn + (event.shiftKey ? 3 : 1)) % 4 })); return;
    }
  }
  const width = shown ? shown.w * scale : 0, height = shown ? shown.h * scale : 0;
  const overflow = Boolean(shown) && (width > box.w || height > box.h);
  const [Out, In] = simple ? [Minus, Plus] : [ZoomOut, ZoomIn];
  return <>
    {toolbar(<>
      <SketchButton name={name} disabled={!natural} attach={attach}
        drawing={view.turn ? undefined : () => readDrawing(src)}
        background={() => imagePaper(scrollRef.current!.querySelector("img")!, view.turn)} />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="축소" title="축소 (-)" disabled={!natural || scale <= ZOOM_MIN} onClick={() => zoomTo(scale / ZOOM_STEP)}><Out aria-hidden="true" /></Button>
      <button type="button" className="viewer-zoom" aria-label="배율. 누르면 창에 맞춤" data-tooltip="창에 맞춤 (0)" disabled={!natural} onClick={() => setView((now) => ({ ...now, fit: true }))}>{Math.round(scale * 100)}%</button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="확대" title="확대 (+)" disabled={!natural || scale >= ZOOM_MAX} onClick={() => zoomTo(scale * ZOOM_STEP)}><In aria-hidden="true" /></Button>
      {!simple && <><Button type="button" variant="ghost" size="icon-sm" aria-label="실제 크기" title="실제 크기 (1)" aria-pressed={!view.fit && scale === 1} disabled={!natural} onClick={() => zoomTo(1)}><Maximize aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="오른쪽으로 회전" title="오른쪽으로 회전 (R)" disabled={!natural} onClick={() => setView((now) => ({ ...now, turn: (now.turn + 1) % 4 }))}><RotateCw aria-hidden="true" /></Button></>}
    </>)}
    <div ref={scrollRef} className="viewer-canvas" data-drag={overflow ? "" : undefined} onKeyDown={onKey} tabIndex={focusable ? 0 : undefined} aria-label={focusable ? `${name} 그림` : undefined}
      onClick={onBackdrop && ((event) => { if (pressed.current && event.target === event.currentTarget) onBackdrop(); })}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onLostPointerCapture={(event) => { if (event.target === event.currentTarget) onPointerUp(event); }}
      onDoubleClick={(event) => { if (!natural) return; const rect = event.currentTarget.getBoundingClientRect(); if (view.fit || scale !== 1) zoomTo(1, event.clientX - rect.left, event.clientY - rect.top); else setView((now) => ({ ...now, fit: true })); }}>
      {failed
        ? <div className="viewer-empty" role="alert"><FileWarning aria-hidden="true" /><strong>그림을 읽을 수 없습니다</strong><span>파일이 손상됐거나 브라우저가 지원하지 않는 형식입니다.</span>{broken}</div>
        : <div className="viewer-image-box" style={shown ? { width, height } : undefined} data-ready={natural ? "" : undefined}>
          <img src={src} alt={name} draggable={false} decoding="async"
            style={natural ? { width: natural.w * scale, height: natural.h * scale, transform: `translate(-50%, -50%) rotate(${view.turn * 90}deg)` } : undefined}
            onLoad={(event) => setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
          {!natural && <span className="viewer-loading"><LoaderCircle aria-hidden="true" /></span>}
        </div>}
    </div>
    <footer className="viewer-status" aria-live="polite">
      <span>{natural ? `${natural.w.toLocaleString("ko-KR")} × ${natural.h.toLocaleString("ko-KR")}` : failed ? "읽을 수 없음" : "불러오는 중…"}{meta ? ` · ${meta}` : ""}</span>
      {side && <span className="viewer-status-side" data-tooltip={side}>{side}</span>}
    </footer>
  </>;
}
