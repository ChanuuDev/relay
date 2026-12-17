import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { useGSAP } from "@gsap/react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Paperclip } from "lucide-react";
import { carouselMotion } from "../lib/motion";
import { ago, type Recent } from "./home-data";
import { HomeIcon } from "./home-icon";
import { BrandHorizontal } from "./brand";

export function Carousel({ rows, index, choose, showLinks, open, now, children }: {
  rows: Recent[]; index: number; choose(index: number): void; showLinks(): void; open(row: Recent): void; now: Date; children: ReactNode;
}) {
  const count = rows.length;
  const track = useRef<HTMLDivElement>(null);
  const motion = useRef<ReturnType<typeof carouselMotion> | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; origin: number; threshold: number; dx: number } | null>(null);
  const suppressClick = useRef(false);
  const released = useRef(false);
  const order = JSON.stringify(rows.map((row) => row.key));
  useGSAP(() => {
    const slider = carouselMotion(track.current!, index);
    motion.current = slider;
    // 가로로 밀었을 때만 브라우저 관성 스크롤을 막아 다음 탭이 스크롤 정지로 소비되지 않게 한다.
    const viewport = track.current!.parentElement!;
    const preventFling = (event: TouchEvent) => {
      if (drag.current && suppressClick.current && event.touches.length === 1 && event.cancelable) event.preventDefault();
    };
    if (count > 1) viewport.addEventListener("touchmove", preventFling, { passive: false });
    return () => {
      viewport.removeEventListener("touchmove", preventFling);
      slider.dispose();
      motion.current = null;
      drag.current = null;
    };
  }, { dependencies: [order], revertOnUpdate: true });
  useLayoutEffect(() => {
    drag.current = null;
    motion.current?.snap(index, released.current);
    released.current = false;
  }, [index]);
  const move = (next: number) => {
    if (next >= 0 && next < count && next !== index) choose(next);
  };
  const finish = (event: PointerEvent<HTMLDivElement>, cancel = false) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    const next = !cancel && Math.abs(d.dx) >= d.threshold ? index - Math.sign(d.dx) : index;
    if (next === index || next < 0 || next >= count) motion.current?.snap(index, true);
    else { released.current = true; move(next); }
  };
  return <section aria-label="이어서 하기" aria-roledescription="캐러셀" tabIndex={count > 1 ? 0 : undefined}
    onKeyDown={(event) => {
      if (count < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: count - 1 }[event.key];
      if (next !== undefined) { event.preventDefault(); move(next); }
    }}>
    <div className="mh-heading"><h2>이어서 하기</h2>
      {count > 1 && <div className="mh-step">
        <button aria-label="이전 작업" disabled={!index} onClick={() => move(index - 1)}><ChevronLeft /></button>
        <span aria-live="polite" aria-atomic="true">{index + 1} / {count}</span>
        <button aria-label="다음 작업" disabled={index === count - 1} onClick={() => move(index + 1)}><ChevronRight /></button>
      </div>}
    </div>
    <div className="mh-viewport" data-slide={count > 1 ? "" : undefined}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        suppressClick.current = false;
        if (count < 2 || !motion.current) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0,
          threshold: Math.min(event.currentTarget.clientWidth * .15, 52), origin: motion.current.grab() };
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const dx = event.clientX - d.x, dy = event.clientY - d.y;
        if (!suppressClick.current) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
          if (Math.abs(dx) <= Math.abs(dy)) { finish(event, true); return; }
          event.currentTarget.setPointerCapture(event.pointerId);
          suppressClick.current = true;
        }
        d.dx = dx;
        motion.current?.drag(d.origin + dx);
      }}
      onPointerLeave={(event) => { if (!suppressClick.current) finish(event, true); }}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      onLostPointerCapture={(event) => { if (event.target === event.currentTarget) finish(event, true); }}
      onClickCapture={(event) => {
        if (suppressClick.current && event.detail) { event.preventDefault(); event.stopPropagation(); }
      }}>
      <div className="mh-track" ref={track} data-slot="carousel-content">
        {!count && <article className="mh-box mh-resume" role="status">{children}</article>}
        {rows.map((row, i) => <article key={row.key} className="mh-box mh-resume" data-slot="carousel-item"
          aria-roledescription="슬라이드" aria-label={String(i + 1) + " / " + count} aria-hidden={i !== index} inert={i !== index}>
          <div className="mh-source"><HomeIcon id={row.app} /><span>{row.source}</span><small>·　{ago(now, row.at)}</small></div>
          <div className="mh-watermark"><BrandHorizontal /></div>
          <h3>{row.title}</h3><p>{row.preview}</p>
          <div className="mh-actions">
            {row.links.length > 0 && <button className="mh-connect" onClick={showLinks}><Paperclip /><span>연결 {row.links.length}</span></button>}
            <button className="mh-primary" onClick={() => open(row)}><span>{row.app === "chat" ? "대화 이어가기" : row.app === "notes" ? "메모 열기" : "태스크 열기"}</span><ArrowUpRight /></button>
          </div>
        </article>)}
      </div>
    </div>
  </section>;
}
