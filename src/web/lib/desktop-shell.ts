import { useSyncExternalStore } from "react";
import { POPOUT_WINDOWS, popoutInfo } from "./popout";

/* Windows 앱의 화면 모드(통합 화면·독바 분리)와 독바 설정을 잇는 자리(desktop-tauri/src/bridge.js).
   앱은 <html data-desktop-shell="desktop|dock" data-desktop-dock="top hide panel">로 지금 값을 적고, 화면은 relay:set-shell 이벤트로 바꿔 달라고 한다.
   브라우저에서 열었거나 이 자리를 모르는 옛 앱이면 값이 없다. */

export interface DesktopShell {
  mode: "desktop" | "dock";
  /** 독바를 늘 다른 창 위에 둔다 */
  alwaysOnTop: boolean;
  /** 쓰지 않을 때 독바를 화면 아래로 숨긴다 */
  autoHide: boolean;
  /** 「독바 설정」 창을 열 수 있는 앱인지(1.25.0부터) */
  panel: boolean;
}

const read = () => {
  const { desktopShell, desktopDock } = document.documentElement.dataset;
  return desktopShell === "desktop" || desktopShell === "dock" ? `${desktopShell} ${desktopDock ?? ""}` : "";
};

function subscribe(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-desktop-shell", "data-desktop-dock"] });
  return () => observer.disconnect();
}

/** 앱의 화면 모드와 독바 설정. 앱 밖이면 null이다. */
export function useDesktopShell(): DesktopShell | null {
  const value = useSyncExternalStore(subscribe, read);
  if (!value) return null;
  const [mode, ...flags] = value.split(" ");
  return { mode: mode as DesktopShell["mode"], alwaysOnTop: flags.includes("top"), autoHide: flags.includes("hide"), panel: flags.includes("panel") };
}

export function setDesktopShell(change: Partial<Omit<DesktopShell, "panel">>) {
  window.dispatchEvent(new CustomEvent("relay:set-shell", { detail: change }));
}

/** 「독바 설정」 창을 연다. */
export const openDockSettings = () => { window.dispatchEvent(new CustomEvent("relay:set-shell", { detail: { settings: true } })); };

/** 앱이 적어 둔 앱 창 자리를 지운다(창 배치 초기화). 앱 밖에서는 아무 일도 하지 않는다. */
export function resetDesktopWindows() {
  if (read()) window.dispatchEvent(new CustomEvent("relay:reset-windows", { detail: POPOUT_WINDOWS.map(popoutInfo) }));
}
