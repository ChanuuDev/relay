import { useEffect, useRef, useState } from "react";
import { useGSAP } from "@gsap/react";
import { Check, Info, X } from "lucide-react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { useFeedback } from "../lib/feedback";
import { enter, enterToast, exit, exitToast } from "../lib/motion";

const SHOWN_MS = { done: 3000, note: 8000 }, ACTION_MS = 10_000;

/** 복사했다는 알림과 복사하지 못했을 때의 원문 상자. 바탕화면과 앱 창이 하나씩 둔다. */
export function Feedback() {
  return <><ToastLine /><CopyFallbackBox /></>;
}

/** D3 토스트: 등장은 back.out으로 튀어오르고, 잠시 뒤 종료 트윈이 끝나면 언마운트한다. */
function ToastLine() {
  const toast = useFeedback((state) => state.toast);
  /** 사라지는 알림의 번호. 사라지는 사이에 새 알림이 오면 새것은 처음부터 들어온다. */
  const [left, setLeft] = useState<number | null>(null);
  /** 단추에 손이 가 있는 알림의 번호 */
  const [held, setHeld] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null), leaving = toast !== null && left === toast.id, holding = toast !== null && held === toast.id;
  useEffect(() => {
    if (!toast || holding) return;
    const timer = setTimeout(() => setLeft(toast.id), toast.action ? ACTION_MS : SHOWN_MS[toast.tone]);
    return () => clearTimeout(timer);
  }, [toast, holding]);
  useGSAP(() => {
    const element = ref.current;
    if (!toast || !element) return;
    if (!leaving) { enterToast(element); return; }
    void exitToast(element).then(() => {
      if (useFeedback.getState().toast?.id === toast.id) useFeedback.setState({ toast: null });
    });
  }, { dependencies: [toast?.id, leaving] });
  if (!toast) return null;
  const { action } = toast, hold = () => setHeld(toast.id), letGo = () => setHeld(null);
  // 할 일이 있는 알림은 오래 떠 있어 아래의 것을 가린다. 글자를 눌러도 걷힌다.
  return <div id="copy-status" className="copy-toast material-toast" role="status" ref={ref} data-tone={toast.tone} data-leaving={leaving ? "" : undefined}
    {...(action ? { onPointerEnter: hold, onPointerLeave: letGo, onFocus: hold, onBlur: letGo, onClick: () => { setHeld(null); setLeft(toast.id); } } : {})}>
    {toast.tone === "done" ? <Check aria-hidden="true" /> : <Info aria-hidden="true" />}<span>{toast.text}</span>
    {action && <button type="button" className="toast-action" disabled={leaving} onClick={action.run}>{action.label}</button>}
  </div>;
}

/** D4 복사 폴백: 오른쪽에서 들어오고, Esc 종료 트윈 뒤 언마운트한다. */
function CopyFallbackBox() {
  const fallback = useFeedback((state) => state.fallback);
  const [leaving, setLeaving] = useState(false);
  const boxRef = useRef<HTMLElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!fallback) return;
    setLeaving(false);
    textRef.current?.focus();
    textRef.current?.select();
  }, [fallback]);
  useGSAP(() => {
    const element = boxRef.current;
    if (!fallback || !element) return;
    if (!leaving) { enter(element, { x: 16, y: 0 }); return; }
    void exit(element).then(() => {
      if (useFeedback.getState().fallback === fallback) useFeedback.setState({ fallback: null });
      setLeaving(false);
    });
  }, { dependencies: [fallback, leaving] });
  if (!fallback) return null;
  const close = () => {
    if (leaving) return;
    setLeaving(true);
    // 초점은 애니메이션과 무관하게 즉시 돌려준다(§4-1).
    fallback.trigger?.focus({ preventScroll: true });
  };
  return <section id="copy-fallback" className="copy-fallback material-menu" aria-labelledby="copy-label" ref={boxRef} data-leaving={leaving ? "" : undefined}
    onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
    <div><label id="copy-label" htmlFor="copy-text">자동 복사 실패 — 아래 원문을 선택하여 복사하세요.</label><Button variant="ghost" size="icon-sm" aria-label="복사 원문 닫기" onClick={close}><X /></Button></div>
    <Textarea id="copy-text" ref={textRef} value={fallback.text} readOnly />
  </section>;
}
