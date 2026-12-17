import { useSyncExternalStore } from "react";
import { pageEnvironment } from "./environment";

/* Windows 앱이 「PC를 켤 때 Relay 켜기」 설정을 화면에 알리는 자리(desktop-tauri/src/bridge.js).
   앱은 <html data-desktop-startup="1|0">로 지금 값을 적고, 화면은 relay:set-startup 이벤트로 바꿔 달라고 한다.
   브라우저에서 열었거나 이 자리를 모르는 옛 앱이면 값이 없다. */

// 시험 앱은 PC를 켤 때 저절로 뜨지 않으므로 고를 것이 없다.
const read = (): string | null => pageEnvironment === "staging" ? null : document.documentElement.dataset.desktopStartup ?? null;

function subscribe(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-desktop-startup"] });
  return () => observer.disconnect();
}

/** PC를 켤 때 Relay가 켜지는지. 앱 밖이면 null이다. */
export function useStartup(): boolean | null {
  const value = useSyncExternalStore(subscribe, read);
  return value === null ? null : value === "1";
}

export function setStartup(on: boolean) {
  window.dispatchEvent(new CustomEvent("relay:set-startup", { detail: { on } }));
}
