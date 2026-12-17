import { useRef, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Paperclip } from "lucide-react";
import { ago, type Recent } from "./home-data";
import { HomeIcon } from "./home-icon";
import { BrandHorizontal } from "./brand";

export function Carousel({ rows, index, choose, showLinks, open, now, children }: {
  rows: Recent[]; index: number; choose(index: number): void; showLinks(): void; open(row: Recent): void; now: Date; children: ReactNode;
}) {
  const drag = useRef<{ id: number; x: number; y: number; horizontal: boolean } | null>(null);
  const suppress = useRef(false);
  const row = rows[index], count = rows.length;
  const move = (next: number) => { if (next >= 0 && next < count) choose(next); };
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
        suppress.current = false;
        drag.current = count > 1 && event.isPrimary && event.button === 0 ? { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false } : null;
      }}
      onPointerMove={(event) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const dx = event.clientX - d.x, dy = event.clientY - d.y;
        if (!d.horizontal) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 7) return;
          if (Math.abs(dx) <= Math.abs(dy)) { drag.current = null; return; }
          event.currentTarget.setPointerCapture(d.id);
          d.horizontal = suppress.current = true;
        }
        event.currentTarget.style.setProperty("--drag", Math.max(-72, Math.min(dx * .5, 72)) + "px");
      }}
      onLostPointerCapture={(event) => {
        // 자식에서 뷰포트로 캡처를 넘길 때도 자식의 lostpointercapture가 올라온다.
        if (event.target !== event.currentTarget) return;
        event.currentTarget.style.removeProperty("--drag");
        drag.current = null;
      }}
      onPointerCancel={(event) => { event.currentTarget.style.removeProperty("--drag"); drag.current = null; }}
      onPointerUp={(event) => {
        const d = drag.current;
        drag.current = null;
        event.currentTarget.style.removeProperty("--drag");
        if (!d?.horizontal || d.id !== event.pointerId) return;
        const dx = event.clientX - d.x;
        if (Math.abs(dx) >= Math.min(event.currentTarget.clientWidth * .15, 52)) move(index + (dx < 0 ? 1 : -1));
      }}
      onClickCapture={(event) => { if (suppress.current && event.detail) { event.preventDefault(); event.stopPropagation(); } }}>
      <article className="mh-box mh-resume" aria-live="polite" aria-atomic="true">
        {row ? <>
          <div className="mh-source"><HomeIcon id={row.app} /><span>{row.source}</span><small>·　{ago(now, row.at)}</small></div>
          <div className="mh-watermark"><BrandHorizontal /></div>
          <h3>{row.title}</h3><p>{row.preview}</p>
          <div className="mh-actions">
            {row.links.length > 0 && <button className="mh-connect" onClick={showLinks}><Paperclip />연결 {row.links.length}</button>}
            <button className="mh-primary" onClick={() => open(row)}>{row.app === "chat" ? "대화 이어가기" : row.app === "notes" ? "메모 열기" : "태스크 열기"}<ArrowUpRight /></button>
          </div>
        </> : children}
      </article>
    </div>
  </section>;
}
