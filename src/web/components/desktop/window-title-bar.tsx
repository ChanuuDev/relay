import type { ReactNode } from "react";
import { SquareArrowOutUpRight } from "lucide-react";
import { APPS, type AppId } from "../../lib/app-config";
import { Button } from "../ui/button";
import { AppIcon } from "./app-icons";
import { WindowControls } from "./window-controls";
import { useDragHandle } from "./use-window-behavior";
import { canPopOut, popoutApp } from "../../lib/popout";
import { popOut } from "../../lib/popout-open";
import { useMobileApp } from "../../mobile/slots";

export function WindowTitleBar({ id, title, icons, children, right }: {
  id: AppId; title?: ReactNode;
  /** 제목 표시줄에는 아이콘 단추만 둔다. 검색·탭·상태는 아래 도구 줄(children, right)에 둔다. */
  icons?: ReactNode; children?: ReactNode; right?: ReactNode;
}) {
  const drag = useDragHandle(id);
  // 별도 창에서는 운영체제 창이 옮기기·닫기를 맡는다. 제목 표시줄을 숨긴 앱 창이면 이 막대를 잡아 창을 옮긴다(CSS app-region).
  const popout = popoutApp === id;
  // 모바일 화면은 이름을 상단 바에, 창 조작은 두지 않으므로 앱의 도구만 남는다.
  if (useMobileApp()) return children || right || icons ? <div className="titlebar m-tools">
    {children ? <div className="window-toolbar">{children}</div> : null}
    {right || icons ? <div className="titlebar-right">{icons}{right}</div> : null}
  </div> : null;
  return <>
    <div className="titlebar material-chrome" {...(popout ? { "data-popout-titlebar": "" } : { "data-window-drag-handle": "", ...drag })}>
      <div className="window-title"><AppIcon app={id} size={20} /><span className="window-caption">{title ?? APPS[id].title}</span></div>
      <div className="titlebar-actions">
        {icons ? <div className="titlebar-icons">{icons}</div> : null}
        {popout || !canPopOut(id) ? null : <Button type="button" variant="ghost" size="icon-sm" id={`${id}-popout`} className="window-popout" aria-label="새 창으로 열기"
          title="새 창으로 열기: 다른 모니터로 옮길 수 있는 별도 창으로 엽니다" onClick={() => popOut(id)}><SquareArrowOutUpRight aria-hidden="true" /></Button>}
        {popout ? null : <WindowControls id={id} />}
      </div>
    </div>
    {children || right ? <div className="window-tools material-chrome">
      {children ? <div className="window-toolbar">{children}</div> : null}
      {right ? <div className="titlebar-right">{right}</div> : null}
    </div> : null}
  </>;
}
