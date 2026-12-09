import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { FileWarning, LoaderCircle, Maximize, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "../ui/button";

const ZOOM_MIN = 0.05;
const ZOOM_MAX = 32;
const ZOOM_STEP = 1.25;
type ImageState = { fit: boolean; scale: number; turn: number };

/** 그림 한 장을 창에 맞춤·확대·축소·실제 크기·회전으로 본다. 뷰어 창(디스크의 파일)과 메모 창(메모에 올린 그림)이 같이 쓴다.
 *  toolbar는 확대·회전 단추를 놓을 자리를 정한다. meta는 아래 줄에서 그림 크기 뒤에 붙는 글(파일 크기·시각), side는 오른쪽 글(경로)이고,
 *  broken은 그림을 읽지 못했을 때 안내 아래에 둘 단추다. focusable이면 그림 자리가 초점을 받아 +·-·0·1·R 키가 먹는다. */
export function ImageView({ src, name, toolbar, meta, side, broken, focusable }: {
  src: string; name: string; toolbar: (buttons: ReactNode) => ReactNode; meta?: string; side?: string; broken?: ReactNode; focusable?: boolean;
}) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<ImageState>({ fit: true, scale: 1, turn: 0 });
  const [box, setBox] = useState({ w: 0, h: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ x: number; y: number; ratio: number; from: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setBox({ w: Math.round(entry!.contentRect.width), h: Math.round(entry!.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const rotated = view.turn % 2 === 1;
  const shown = natural ? (rotated ? { w: natural.h, h: natural.w } : natural) : null;
  // 맞춤 배율: 창에 들어가도록 줄이되, 작은 그림은 키우지 않는다.
  const fitScale = shown && box.w && box.h ? Math.min(1, (box.w - 32) / shown.w, (box.h - 32) / shown.h) : 1;
  const scale = view.fit ? fitScale : view.scale;
  const origin = (content: number, viewport: number) => Math.max(0, (viewport - content) / 2);
  // 배율을 바꾼 뒤 가리키던 점이 같은 자리에 있도록 스크롤을 맞춘다.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const change = pending.current;
    if (!element || !change || !shown) return;
    pending.current = null;
    const width = shown.w * scale, height = shown.h * scale;
    const oldWidth = width / change.ratio, oldHeight = height / change.ratio;
    const contentX = change.x + element.scrollLeft - origin(oldWidth, box.w);
    const contentY = change.y + element.scrollTop - origin(oldHeight, box.h);
    element.scrollLeft = contentX * change.ratio + origin(width, box.w) - change.x;
    element.scrollTop = contentY * change.ratio + origin(height, box.h) - change.y;
  }, [scale]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomTo = (next: number, x?: number, y?: number) => {
    const target = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    const element = scrollRef.current;
    if (element && x !== undefined && y !== undefined) pending.current = { x, y, ratio: target / scale, from: scale };
    else if (element) pending.current = { x: box.w / 2, y: box.h / 2, ratio: target / scale, from: scale };
    setView((now) => ({ ...now, fit: false, scale: target }));
  };
  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!natural) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015));
    zoomTo(scale * factor, event.clientX - rect.left, event.clientY - rect.top);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!element || event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
    element.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!element || !drag.current) return;
    element.scrollLeft = drag.current.left - (event.clientX - drag.current.x);
    element.scrollTop = drag.current.top - (event.clientY - drag.current.y);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    drag.current = null;
    try { scrollRef.current?.releasePointerCapture(event.pointerId); } catch { /* 이미 풀렸을 수 있다. */ }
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
  return <>
    {toolbar(<>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="축소" title="축소 (-)" disabled={!natural || scale <= ZOOM_MIN} onClick={() => zoomTo(scale / ZOOM_STEP)}><ZoomOut aria-hidden="true" /></Button>
      <button type="button" className="viewer-zoom" aria-label="배율. 누르면 창에 맞춤" title="창에 맞춤 (0)" disabled={!natural} onClick={() => setView((now) => ({ ...now, fit: true }))}>{Math.round(scale * 100)}%</button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="확대" title="확대 (+)" disabled={!natural || scale >= ZOOM_MAX} onClick={() => zoomTo(scale * ZOOM_STEP)}><ZoomIn aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="실제 크기" title="실제 크기 (1)" aria-pressed={!view.fit && scale === 1} disabled={!natural} onClick={() => zoomTo(1)}><Maximize aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="오른쪽으로 회전" title="오른쪽으로 회전 (R)" disabled={!natural} onClick={() => setView((now) => ({ ...now, turn: (now.turn + 1) % 4 }))}><RotateCw aria-hidden="true" /></Button>
    </>)}
    <div ref={scrollRef} className="viewer-canvas" data-drag={overflow ? "" : undefined} onWheel={onWheel} onKeyDown={onKey} tabIndex={focusable ? 0 : undefined} aria-label={focusable ? `${name} 그림` : undefined}
      onPointerDown={overflow ? onPointerDown : undefined} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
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
      {side && <span className="viewer-status-side" title={side}>{side}</span>}
    </footer>
  </>;
}
