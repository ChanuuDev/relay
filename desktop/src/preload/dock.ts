/// <reference lib="dom" />
import { ipcRenderer, webFrame, webUtils } from "electron";

// 독바 창(src/web/dock.tsx)과 앱(main/dock.ts)을 잇는다. 본 화면의 프리로드(shell.ts)처럼 API를 노출하지 않고 DOM 이벤트로만 주고받는다.
// 샌드박스 프리로드는 다른 파일을 불러오지 못하므로, 알림을 넘기는 코드는 shell.ts와 겹쳐 적는다.
window.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.desktopNotify = "1"; });

for (const what of ["ready", "shape", "activate", "menu", "open", "arrange", "into"]) {
  // 화면을 확대해 두었으면 화면의 px과 창의 px이 다르므로 비율을 함께 보낸다.
  window.addEventListener(`relay:dock-${what}`, (event) => ipcRenderer.send(`dock:${what}`, (event as CustomEvent<unknown>).detail, webFrame.getZoomFactor()));
}
for (const what of ["windows", "items", "edge", "menu-closed"]) {
  ipcRenderer.on(`dock:${what}`, (_event, detail: unknown) => { window.dispatchEvent(new CustomEvent(`relay:dock-${what}`, { detail })); });
}

// 탐색기나 브라우저에서 끌어다 놓으면 경로를 앱에 바로 넘긴다. 화면은 경로를 알지 못하고, 놓을 자리만 <html data-dock-drop="폴더 id|자리">로 알린다.
window.addEventListener("drop", (event) => {
  event.preventDefault();
  const place = document.documentElement.dataset.dockDrop;
  if (!event.isTrusted || place === undefined || !event.dataTransfer) return;
  const [into = "", index = ""] = place.split("|");
  const paths = Array.from(event.dataTransfer.files).map((file) => webUtils.getPathForFile(file)).filter(Boolean);
  const links = paths.length ? [] : event.dataTransfer.getData("text/uri-list").split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
  if (paths.length || links.length) ipcRenderer.send("dock:drop", { paths, links, into: into || null, index: index === "" ? null : Number(index) });
});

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
