/// <reference lib="dom" />
import { ipcRenderer, webFrame } from "electron";

// 독바 창(src/web/dock.tsx)과 앱(main/dock.ts)을 잇는다. 본 화면의 프리로드(shell.ts)처럼 API를 노출하지 않고 DOM 이벤트로만 주고받는다.
// 샌드박스 프리로드는 다른 파일을 불러오지 못하므로, 알림을 넘기는 코드는 shell.ts와 겹쳐 적는다.
window.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.desktopNotify = "1"; });

for (const what of ["ready", "shape", "activate", "menu"]) {
  // 화면을 확대해 두었으면 화면의 px과 창의 px이 다르므로 비율을 함께 보낸다.
  window.addEventListener(`relay:dock-${what}`, (event) => ipcRenderer.send(`dock:${what}`, (event as CustomEvent<unknown>).detail, webFrame.getZoomFactor()));
}
ipcRenderer.on("dock:windows", (_event, detail: unknown) => { window.dispatchEvent(new CustomEvent("relay:dock-windows", { detail })); });
ipcRenderer.on("dock:menu-closed", () => { window.dispatchEvent(new CustomEvent("relay:dock-menu-closed")); });

window.addEventListener("relay:os-notify", (event) => {
  const detail = (event as CustomEvent<{ id?: unknown; title?: unknown; body?: unknown }>).detail;
  if (!detail || typeof detail.title !== "string" || !detail.title.trim()) return;
  event.preventDefault();
  ipcRenderer.send("desktop:notify", {
    id: typeof detail.id === "string" ? detail.id.slice(0, 120) : "",
    title: detail.title.trim().slice(0, 160),
    body: typeof detail.body === "string" ? detail.body.trim().slice(0, 400) : "",
  });
});
