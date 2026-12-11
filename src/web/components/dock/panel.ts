import { useEffect } from "react";
import { applyTheme, readTheme, THEME_KEY, watchSystemTheme } from "../../lib/theme";

/* 「독바 설정」과 펼친 폴더의 화면을 Windows 앱(desktop/src/main/dock-panel.ts)과 잇는 자리. 앱은 preload/panel.ts로 듣는다. */

/** 앱에 알린다. */
export const tellApp = (message: { type: string } & Record<string, unknown>) => window.dispatchEvent(new CustomEvent("relay:panel", { detail: message }));

/** 앱이 보낸 것을 듣는다. 들을 준비가 되면 앱에 ready를 알린다. */
export function usePanel(hear: (message: { type: string } & Record<string, unknown>) => void) {
  useEffect(() => {
    const listen = (event: Event) => {
      const message = (event as CustomEvent<({ type?: unknown } & Record<string, unknown>) | null>).detail;
      if (message && typeof message.type === "string") hear(message as { type: string });
    };
    window.addEventListener("relay:panel-state", listen);
    tellApp({ type: "ready" });
    return () => window.removeEventListener("relay:panel-state", listen);
  }, []);
}

/** 테마를 다른 창에서 바꿔도 따라간다. changed는 바뀔 때마다 부른다. */
export function useTheme(changed?: () => void) {
  useEffect(() => {
    const stored = (event: StorageEvent) => { if (event.storageArea === localStorage && event.key === THEME_KEY) { applyTheme(readTheme(), false); changed?.(); } };
    window.addEventListener("storage", stored);
    const stop = watchSystemTheme(() => { if (readTheme() === "system") { applyTheme("system", false); changed?.(); } });
    changed?.();
    return () => { window.removeEventListener("storage", stored); stop(); };
  }, []);
}

/** 탐색기나 브라우저에서 끌어온 것인지 */
export const isOutside = (event: { dataTransfer: DataTransfer | null }) => {
  const types = event.dataTransfer?.types ?? [];
  return types.includes("Files") || types.includes("text/uri-list");
};
/** 끌어온 쪽이 허락하는 모양으로 받는다(복사가 아니라 바로 가기를 만드는 것임을 포인터로 보인다). */
export const acceptDrop = (event: DragEvent) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = /link|all|uninitialized/i.test(event.dataTransfer.effectAllowed) ? "link" : "copy";
};
