import { useLayoutEffect, useRef, type ReactNode } from "react";
import useEmblaCarousel from "embla-carousel-react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Paperclip } from "lucide-react";
import { ago, type Recent } from "./home-data";
import { HomeIcon } from "./home-icon";
import { BrandHorizontal } from "./brand";

export function Carousel({ rows, index, choose, showLinks, open, now, children }: {
  rows: Recent[]; index: number; choose(index: number): void; showLinks(): void; open(row: Recent): void; now: Date; children: ReactNode;
}) {
  const count = rows.length;
  const drag = useRef<{ id: number; x: number; y: number; from: number; step: number } | null>(null);
  // shadcn Carousel의 Embla 트랙을 사용한다. 방문 순서가 바뀔 때는 같은 작업으로 즉시 맞춘다.
  const [viewport, api] = useEmblaCarousel({ align: "start", duration: 23, dragThreshold: 7, watchSlides: false, watchFocus: false,
    breakpoints: { "(prefers-reduced-motion: reduce)": { duration: 0 } } });
  const order = JSON.stringify(rows.map((row) => row.key));
  useLayoutEffect(() => { drag.current = null; api?.reInit(); }, [api, order]);
  useLayoutEffect(() => {
    if (!api) return;
    if (api.selectedScrollSnap() !== index) api.scrollTo(index, true);
    // Embla의 속도 판정과 무관하게 천천히 밀어도 한 장씩, 취소하면 출발한 카드로 돌아간다.
    const release = () => {
      const d = drag.current;
      if (!d) return;
      api.scrollTo(Math.max(0, Math.min(count - 1, d.from + d.step)));
      drag.current = null;
      selected();
    };
    const selected = () => {
      if (drag.current) return;
      const i = api.selectedScrollSnap();
      if (rows[i] && i !== index) choose(i);
    };
    api.on("select", selected).on("pointerUp", release);
    return () => { api.off("select", selected).off("pointerUp", release); };
  }, [api, choose, count, index, rows]);
  const move = (next: number) => {
    if (next < 0 || next >= count) return;
    drag.current = null;
    if (api) api.scrollTo(next);
    else choose(next);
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
    <div className="mh-viewport" ref={viewport} data-slide={count > 1 ? "" : undefined}
      onPointerDownCapture={(event) => {
        drag.current = event.isPrimary && event.button === 0 && count > 1
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, from: index, step: 0 } : null;
      }}
      onPointerMoveCapture={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const dx = event.clientX - d.x, dy = event.clientY - d.y;
        const threshold = Math.min(event.currentTarget.clientWidth * .15, 52);
        d.step = Math.abs(dx) > Math.abs(dy) && Math.abs(dx) >= threshold ? -Math.sign(dx) : 0;
      }}
      onPointerCancelCapture={() => { if (drag.current) drag.current.step = 0; }}>
      <div className="mh-track" data-slot="carousel-content">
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
