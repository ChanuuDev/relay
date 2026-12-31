import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Recent } from "./chat-recent";
import { reduced } from "./motion";

/*
 * 대화와 그 위에 떠 있는 입력부의 배치. 대화는 채팅 칸의 맨 아래까지 구르고, 입력부의 실제 높이를 재서 끝 여백·맨 아래 단추·경계의 흐림을 맞춘다.
 *   --chat-dock    입력부(첨부·안내·입력창·아래 여백)의 높이
 *   --chat-gutter  대화 스크롤바의 폭. 입력부와 대화 글이 같은 세로선에 놓이게 한다
 *   --chat-room    채팅 칸의 높이. 낮은 화면에서 입력 본문이 차지할 몫을 정한다
 *   --chat-reach   대화의 끝까지 남은 거리(0이면 끝). 끝에 다가가면 흐림이 걷힌다
 */

/** 끝에서 이만큼 안에 있으면 끝을 보고 있는 것이다. */
const NEAR = 80;
/** 이만큼 멀어지면 「맨 아래로」를 보인다. */
const AWAY = 240;
/** 흐림이 걷히기 시작하는 거리. */
const FADE = 72;
/** 가려진 링크를 올릴 때 입력부와 두는 틈. */
const CLEAR = 16;
/** 위로 남은 자리가 화면의 이만큼보다 적으면 앞의 대화를 이어 그린다. */
const AHEAD = 2.5;

/** 자리를 기억할 때 안으로 들어가 볼 묶음. 앞의 걸음은 이 안에서 늘어나므로 바깥만 기억하면 읽던 줄이 밀린다. */
const LAYERS = ".chat-msg, .chat-activity, .chat-steps, .chat-step, .chat-step-note, .chat-reply, .chat-prose";
/** 앞을 이어 그려도 늘 맨 위에 남는 것. 이것을 기준으로 삼으면 그 아래가 밀린다. */
const FIXED = ".chat-earlier, .chat-msg-head";

/** 쉬는 틈에 한 번 부른다. 스크롤이 이어져 틈이 없어도 0.1초 안에는 부른다. */
function whenIdle(run: () => void) {
  if (typeof requestIdleCallback === "function") { const id = requestIdleCallback(run, { timeout: 100 }); return () => cancelIdleCallback(id); }
  const id = setTimeout(run, 30);
  return () => clearTimeout(id);
}

/** 말과 걸음이 나타나며 움직이는 동안(chat-rise·chat-steps-in)에도 다 움직인 뒤의 자리를 잰다. 앱을 다녀와 다시 보일 때마다 읽던 줄이 밀리지 않게 한다. */
function restingTop(element: Element, column: Element) {
  let shift = 0;
  for (let layer: Element | null = element; layer && layer !== column; layer = layer.parentElement) {
    const { transform } = getComputedStyle(layer);
    if (transform !== "none") shift += new DOMMatrixReadOnly(transform).m42;
  }
  return element.getBoundingClientRect().top - shift;
}
/** 화면 위쪽에 처음 보이는 말(답이면 그 안의 걸음이나 문단)과 그 자리. */
type Anchor = { element: Element; message: Element; id: string | null; top: number; messageTop: number };

export function useChatStage({ signature, asked, mark, recent }: {
  /** 대화가 바뀌었음을 알리는 값. */
  signature: string;
  /** 마지막으로 내가 보낸 말. 새로 보내면 어디를 보고 있었든 끝으로 간다. */
  asked: string | undefined;
  /** 새 답이 왔음을 알리는 값. 위를 읽는 동안 바뀌면 「새 답」을 보인다. */
  mark: string;
  /** 지금 그린 범위. 앞쪽이 남았으면 이어 그린다. */
  recent: Recent;
}) {
  const stage = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), dock = useRef<HTMLDivElement>(null);
  const pinned = useRef(true), lastTop = useRef(0), anchor = useRef<Anchor | null>(null), atEnd = useRef<boolean | null>(null);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);

  /** 처음 보이는 말과 그 자리를 기억한다. */
  const hold = useCallback(() => {
    const element = scroller.current, column = element?.firstElementChild;
    if (!element || !column) return;
    const top = element.getBoundingClientRect().top + 1;
    const first = (parent: Element) => Array.from(parent.children).find((child) => child.getBoundingClientRect().bottom > top && !child.matches(FIXED));
    const message = first(column);
    if (!message) { anchor.current = null; return; }
    let seen = message;
    for (let inner: Element | undefined = message; inner; inner = seen.matches(LAYERS) ? first(seen) : undefined) seen = inner;
    anchor.current = { element: seen, message, id: message.getAttribute("data-message-id"), top: restingTop(seen, column) - top, messageTop: restingTop(message, column) - top };
  }, []);

  /** 남은 거리에 맞춰 흐림과 「맨 아래로」를 고친다. */
  const measure = useCallback(() => {
    const element = scroller.current, box = stage.current;
    if (!element || !box) return;
    const distance = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
    const reach = Math.min(1, distance / FADE), end = distance < 1;
    box.style.setProperty("--chat-reach", reach.toFixed(3));
    if (end !== atEnd.current) { atEnd.current = end; box.toggleAttribute("data-end", end); }
    setAway(distance > AWAY);
    if (pinned.current) setFresh(false);
  }, []);

  /** 대화나 입력부의 크기가 바뀐 뒤: 끝을 보고 있었으면 끝으로, 위를 읽고 있었으면 읽던 줄을 그 자리에 둔다. */
  const settle = useCallback(() => {
    const element = scroller.current, column = element?.firstElementChild;
    if (!element || !column) return;
    if (pinned.current) element.scrollTop = element.scrollHeight;
    else if (anchor.current) {
      const { element: seen, message, id, top, messageTop } = anchor.current;
      // 말을 새로 그렸으면 같은 말을 찾아 그 자리를 지킨다. 문단만 바뀌었으면 지금 보이는 것으로 다시 잡는다.
      const kept = seen.isConnected ? seen : seen === message && id ? element.querySelector(`[data-message-id="${CSS.escape(id)}"]`) : null;
      const moved = kept ? restingTop(kept, column) - element.getBoundingClientRect().top - 1 - (kept === seen ? top : messageTop) : 0;
      if (Math.abs(moved) > .5) element.scrollTop += moved;
      if (kept !== seen) hold();
    }
    lastTop.current = element.scrollTop;
    measure();
  }, [hold, measure]);

  const sentBefore = useRef(asked);
  useLayoutEffect(() => {
    if (asked !== sentBefore.current) { sentBefore.current = asked; if (asked) pinned.current = true; }
    settle();
  }, [signature, asked, recent.drawn, settle]);
  const markBefore = useRef(mark);
  useEffect(() => { if (mark === markBefore.current) return; markBefore.current = mark; if (!pinned.current) setFresh(true); }, [mark]);

  // 앞의 대화를 이어 그린다: 기본으로 보일 만큼 채울 때까지, 그 뒤에는 위로 올라가 그려 둔 것이 모자랄 때.
  const { more, filling } = recent;
  useEffect(() => {
    const element = scroller.current;
    if (!element || !more) return;
    let cancel: (() => void) | null = null;
    const plan = () => { if (!cancel && (filling || element.scrollTop < element.clientHeight * AHEAD)) cancel = whenIdle(more); };
    plan();
    element.addEventListener("scroll", plan, { passive: true });
    return () => { element.removeEventListener("scroll", plan); cancel?.(); };
  }, [more, filling]);

  // 그림·다이어그램은 나중에 그려져 답이 길어지고, 첨부·여러 줄·안내로 입력부가 높아지고, 키보드와 회전으로 칸이 줄어든다.
  useLayoutEffect(() => {
    const box = stage.current, element = scroller.current, floating = dock.current, column = element?.firstElementChild;
    if (!box || !element || !floating || !column) return;
    const size = () => {
      const set = (name: string, value: number) => { const next = `${value}px`; if (box.style.getPropertyValue(name) !== next) box.style.setProperty(name, next); };
      set("--chat-dock", Math.ceil(floating.getBoundingClientRect().height));
      set("--chat-gutter", element.offsetWidth - element.clientWidth);
      set("--chat-room", box.clientHeight);
      settle();
    };
    size();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(size);
    observer.observe(floating, { box: "border-box" });
    observer.observe(element);
    observer.observe(column, { box: "border-box" });
    return () => observer.disconnect();
  }, [settle]);

  function onScroll() {
    const element = scroller.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    // 자리를 지키느라 스스로 굴린 것이면 기억한 자리를 그대로 둔다. 다시 재면 반올림이 쌓여 읽던 줄이 조금씩 밀린다.
    const own = Math.abs(element.scrollTop - lastTop.current) < 1 && anchor.current !== null;
    // 다이어그램이 그려져 답이 길어진 것은 위로 올린 것이 아니다. 실제로 위로 올렸을 때만 따라가기를 멈춘다.
    if (distance < NEAR) pinned.current = true;
    else if (element.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = element.scrollTop;
    if (!own) hold();
    measure();
  }

  /** 키보드로 옮긴 초점이 입력부 뒤에 가려지면 보이는 자리로 올린다. */
  function onFocus(event: FocusEvent<HTMLElement>) {
    const element = scroller.current, target = event.target as HTMLElement;
    if (!element || target === element || !target.matches(":focus-visible")) return;
    const limit = element.getBoundingClientRect().bottom - (dock.current?.offsetHeight ?? 0) - CLEAR, rect = target.getBoundingClientRect();
    if (rect.bottom > limit) element.scrollTop += Math.min(rect.bottom - limit, Math.max(0, rect.top - element.getBoundingClientRect().top - CLEAR));
  }

  const toEnd = useCallback(() => { const element = scroller.current; if (!element) return; pinned.current = true; setFresh(false); element.scrollTo({ top: element.scrollHeight, behavior: reduced() ? "instant" : "smooth" }); }, []);
  return { stage, scroller, dock, away, fresh, onScroll, onFocus, toEnd };
}
