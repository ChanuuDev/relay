import { Copy, Minus, Square, X } from "lucide-react";
import { APPS, type AppId } from "../../lib/app-config";
import { useDesktop } from "../../lib/desktop-store";
import { useEffect, useState } from "react";
import { ButtonTooltip } from "../ui/tooltip";

type Caption = (action: "minimize" | "maximize" | "caption-close") => void;

export function TauriCaption() {
  const caption = (window as Window & { relayPreview?: { caption?: Caption } }).relayPreview?.caption;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!caption) return;
    const sync = (e: Event) => setMaximized((e as CustomEvent).detail === true);
    window.addEventListener("relay:caption-maximized", sync);
    window.dispatchEvent(new Event("relay:caption-mounted"));
    return () => window.removeEventListener("relay:caption-maximized", sync);
  }, [caption]);
  if (!caption) return null;
  const button = (label: string, action: Parameters<Caption>[0], path: string) =>
    <ButtonTooltip label={label}><button type="button" aria-label={label} onClick={() => caption(action)}>
      <svg width="12" height="12" aria-hidden="true"><path d={path} stroke="currentColor" fill="none" /></svg>
    </button></ButtonTooltip>;
  return <div className="relay-caption">
    {button("최소화", "minimize", "M1 6.5h10")}
    {button(maximized ? "이전 크기로 복원" : "최대화", "maximize", maximized
      ? "M1.5 3.5h7v7h-7ZM3.5 3.5v-2h7v7h-2" : "M1.5 1.5h9v9h-9Z")}
    {button("닫기", "caption-close", "M1 1l10 10M1 11L11 1")}
  </div>;
}

export function WindowControls({ id }: { id: AppId }) {
  const title = APPS[id].title;
  const mobile = useDesktop((state) => state.mobile);
  const maximized = useDesktop((state) => state.windows[id].maximized) || mobile;
  const close = useDesktop((state) => state.close);
  const minimize = useDesktop((state) => state.minimize);
  const toggleMaximize = useDesktop((state) => state.toggleMaximize);
  const zoomLabel = `${title} 창 ${maximized ? "복원" : "최대화"}`;
  return <div className="window-controls" role="group" aria-label={`${title} 창 조작`}>
    <ButtonTooltip label="최소화"><button type="button" className="window-control" data-window-action="minimize" aria-label={`${title} 창 최소화`} disabled={mobile} onClick={() => minimize(id)}><Minus aria-hidden="true" /></button></ButtonTooltip>
    <ButtonTooltip label={maximized ? "복원" : "최대화"}><button type="button" className="window-control" data-window-action="maximize" aria-label={zoomLabel} aria-pressed={maximized} disabled={mobile} onClick={() => toggleMaximize(id)}>{maximized ? <Copy aria-hidden="true" /> : <Square aria-hidden="true" />}</button></ButtonTooltip>
    <ButtonTooltip label="닫기"><button type="button" className="window-control" data-window-action="close" aria-label={`${title} 창 닫기`} onClick={() => close(id)}><X aria-hidden="true" /></button></ButtonTooltip>
  </div>;
}
