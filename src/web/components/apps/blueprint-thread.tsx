import { useEffect, useRef, useState } from "react";
import { Marked } from "marked";
import { Bot, ChevronDown, ChevronUp, UserRound } from "lucide-react";
import type { BotDelivery } from "../../lib/blueprint";
import { renderSafeHtml } from "./markdown/sanitize";

type Reply = BotDelivery["replies"][number];

const mdParser = new Marked({ gfm: true, breaks: true });
const timeFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

/** 접어 둔 회신이 보여 주는 높이(px). 이보다 조금만 긴 글은 접지 않는다. */
const CLIP = { comfortable: 232, compact: 132 } as const;
const CLIP_SLACK = 48;

/** 봇이 보낸 Markdown을 안전한 HTML로 그린다. */
export function MarkdownBody({ body, className = "bp-inbox-md" }: { body: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const html = mdParser.parse(body, { async: false }) as string;
    el.replaceChildren(renderSafeHtml(html, {}, document.documentElement.classList.contains("dark")));
  }, [body]);
  return <div ref={ref} className={className} />;
}

function ThreadMessage({
  reply, botName, current, clip,
}: {
  reply: Reply;
  botName: string;
  current: boolean;
  clip: number;
}) {
  const itemRef = useRef<HTMLLIElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const mine = reply.from === "user";

  useEffect(() => {
    const el = clipRef.current;
    const inner = el?.firstElementChild;
    if (!el || !inner) return;
    const measure = () => setLong(inner.scrollHeight > clip + CLIP_SLACK);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [reply.text, clip, current]);

  const toggle = () => {
    // 긴 글을 읽고 접으면 화면이 엉뚱한 곳에 남지 않게 그 카드의 머리로 돌아간다.
    if (open) requestAnimationFrame(() => itemRef.current?.scrollIntoView({ block: "nearest" }));
    setOpen(!open);
  };

  const clamped = long && !open;
  return (
    <li ref={itemRef} className="bp-thread-msg" data-from={reply.from} data-current={current ? "" : undefined}>
      <div className="bp-thread-head">
        <span className="bp-thread-avatar" aria-hidden="true">{mine ? <UserRound /> : <Bot />}</span>
        <strong className="bp-thread-name">{mine ? "나" : botName}</strong>
        <time className="bp-thread-time" dateTime={new Date(reply.at).toISOString()}>{timeFmt.format(reply.at)}</time>
        {current && <span className="bp-thread-tag">위에 표시된 메시지</span>}
      </div>
      {!current && (
        <>
          <div
            ref={clipRef}
            className="bp-thread-clip"
            data-clamped={clamped ? "" : undefined}
            style={clamped ? { maxHeight: clip } : undefined}
          >
            {mine
              ? <p className="bp-thread-text">{reply.text}</p>
              : <MarkdownBody body={reply.text} className="bp-inbox-md bp-thread-md" />}
          </div>
          {long && (
            <button type="button" className="bp-thread-more" aria-expanded={open} onClick={toggle}>
              {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
              {open ? "접기" : "전체 보기"}
            </button>
          )}
        </>
      )}
    </li>
  );
}

/** 전달 한 건에서 봇과 주고받은 말을 순서대로 보여 준다. 봇의 말은 Markdown으로 그리고, 긴 글은 접어 둔다.
    `currentText`와 같은 회신은 이미 위에 전문이 보이므로 누가·언제 보냈는지만 남긴다. */
export function ReplyThread({
  replies, botName, currentText, density = "comfortable",
}: {
  replies: Reply[];
  botName: string;
  currentText?: string;
  density?: keyof typeof CLIP;
}) {
  const shown = currentText?.trim();
  // 같은 글이 두 번 왔더라도 「위에 표시된 메시지」는 한 번만 표시한다.
  const currentIndex = shown ? replies.findIndex((r) => r.from === "bot" && r.text.trim() === shown) : -1;
  return (
    <ul className="bp-thread" data-density={density}>
      {replies.map((reply, i) => (
        <ThreadMessage
          key={`${reply.at}-${i}`}
          reply={reply}
          botName={botName}
          current={i === currentIndex}
          clip={CLIP[density]}
        />
      ))}
    </ul>
  );
}
