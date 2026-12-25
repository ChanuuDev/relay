import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpCircle, ShieldAlert, X } from "lucide-react";
import type { Offer } from "../../release/offer";
import { whileShown } from "../lib/awake";
import { EDGE, noticeBottom } from "../lib/update-place";
import { closeNotice, openUpdateSettings, startUpdates, useUpdate } from "../lib/update";
import { useDeviceInstall } from "../lib/device-install";
import { Button } from "./ui/button";

/** 버전의 끝 숫자를 읽는 소리에 맞춘 조사: 2.11.1이 · 2.11.2가, 2.11.1로 · 2.11.3으로 */
const ends = (version: string, digits: string) => digits.includes(version.at(-1) ?? "");
const subject = (version: string) => `${version}${ends(version, "2459") ? "가" : "이"}`;
export const toward = (version: string) => `${version}${ends(version, "036") ? "으로" : "로"}`;
export const noticeTitle = (offer: Offer) => (offer.kind === "hotfix" ? `긴급 수정 버전 ${subject(offer.version)} 나왔습니다` : "Relay 새 버전이 나왔습니다");

/** 피해야 할 것: 독바, 채팅·메신저 입력창, 모바일 하단 막대와 단추. 지금 쓰고 있는 작은 입력 칸도 가리지 않는다. */
const KEEP_CLEAR = ".dock-bar, .chat-composer, .m-cta, .note-toolbar, .copy-toast, .copy-fallback, [data-keep-clear]";
function obstacles() {
  const found = Array.from(document.querySelectorAll(KEEP_CLEAR)), active = document.activeElement;
  if (active?.matches("input, textarea, select, [contenteditable=true]") && !active.closest("#update-notice")) found.push(active);
  return found.map((element) => element.getBoundingClientRect());
}

/** 새 운영 버전을 알리는 작은 알림. 화면 왼쪽 아래에 머물며 초점과 마우스를 뺏지 않고, 스스로 사라지지 않는다. 자동 설치가 켜져 있으면 대기 상태도 알린다. */
export function UpdateNotice() {
  const { view, notice, announced } = useUpdate();
  const offer = notice ? view?.offer ?? null : null;
  useEffect(() => { startUpdates(); }, []);
  return <>
    {/* 읽어 줄 자리는 미리 있어야 하고, 릴리스마다 한 번만 채운다. 창을 옮겨 보여도 다시 읽지 않는다. */}
    <div id="update-announce" className="sr-only" role="status">{offer && announced === offer.release ? `${noticeTitle(offer)}. ${offer.from}에서 ${toward(offer.version)} 바꿀 수 있습니다. 자세한 내용은 설정에 있습니다.` : ""}</div>
    {offer && <Notice key={offer.release} offer={offer} />}
  </>;
}

function Notice({ offer }: { offer: Offer }) {
  const box = useRef<HTMLElement>(null);
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const element = box.current;
      if (!element) return;
      // 안전 영역(홈 표시줄, 둥근 모서리)의 크기는 CSS가 scroll-margin-bottom에 적어 둔다. 겹칠 때만 그 위로 올린다.
      const base = parseFloat(getComputedStyle(element).scrollMarginBottom) || 0;
      const { width, height, left } = element.getBoundingClientRect();
      // 휴대폰 키보드가 화면 아래를 덮으면 그 위를 바닥으로 본다.
      const view = window.visualViewport, keyboard = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
      setBottom(noticeBottom({ width, height }, { width: window.innerWidth, height: window.innerHeight }, obstacles(), { left, bottom: EDGE + base + keyboard }));
    };
    place();
    const watch = new ResizeObserver(place);
    if (box.current) watch.observe(box.current);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    document.addEventListener("focusin", place);
    // 앱 창을 옮기거나 입력창이 자라는 것까지 따라간다.
    const rest = whileShown(place, 500);
    return () => { watch.disconnect(); rest(); window.removeEventListener("resize", place); window.visualViewport?.removeEventListener("resize", place); document.removeEventListener("focusin", place); };
  }, []);
  const urgent = offer.kind === "hotfix";
  const { automatic, queued, installing, waiting, paused } = useDeviceInstall();
  const auto = window.relayInstallUpdate && !offer.blocked && (installing || queued === offer.release || (automatic && paused !== offer.release));
  // 쓰던 칸의 초점을 뺏지 않는다. 단추는 그대로 눌리고, 키보드로는 Tab으로 올 수 있다.
  return <section ref={box} id="update-notice" className="update-notice material-toast" aria-label="업데이트 알림" data-kind={offer.kind}
    style={bottom === null ? undefined : { bottom }} onMouseDown={(event) => event.preventDefault()}>
    {urgent ? <ShieldAlert aria-hidden="true" /> : <ArrowUpCircle aria-hidden="true" />}
    <div>
      <strong>{noticeTitle(offer)}</strong>
      <span className="update-versions">{offer.from} → {offer.version}</span>
      {urgent && offer.reason && <p>{offer.reason}</p>}
      {auto ? <p>{installing ? "업데이트 준비 중입니다. 설치 후 Relay가 다시 시작됩니다." : waiting ?? "작업이 끝나면 자동으로 업데이트합니다."}</p>
        : !(urgent && offer.reason) && <p>지금은 기존 버전으로 계속 쓸 수 있어요.</p>}
      <Button type="button" size="xs" onClick={() => openUpdateSettings(offer.release)}>설정 열기</Button>
    </div>
    <Button type="button" variant="ghost" size="icon-xs" aria-label="알림 닫기" onClick={() => closeNotice(offer.release)}><X aria-hidden="true" /></Button>
  </section>;
}
