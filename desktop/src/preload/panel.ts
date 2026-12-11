/// <reference lib="dom" />
import { ipcRenderer, webFrame, webUtils } from "electron";

// 「독바 설정」과 펼친 폴더의 화면(src/web/components/dock/)을 앱(main/dock-panel.ts)과 잇는다. API를 노출하지 않고 DOM 이벤트로만 주고받는다.
const send = (message: unknown) => ipcRenderer.send("panel", message, webFrame.getZoomFactor());
window.addEventListener("relay:panel", (event) => send((event as CustomEvent<unknown>).detail));
ipcRenderer.on("panel", (_event, detail: unknown) => { window.dispatchEvent(new CustomEvent("relay:panel-state", { detail })); });

// 파일을 끌어다 놓으면 경로를 앱에 바로 넘긴다. 화면은 경로를 알지 못하고, 놓을 수 있는 곳인지만 <html data-panel-drop="폴더 id">로 알린다.
// 샌드박스 프리로드는 다른 파일을 불러오지 못하므로 dock.ts와 겹쳐 적는다.
window.addEventListener("drop", (event) => {
  event.preventDefault();
  const into = document.documentElement.dataset.panelDrop;
  if (!event.isTrusted || into === undefined || !event.dataTransfer) return;
  const paths = Array.from(event.dataTransfer.files).map((file) => webUtils.getPathForFile(file)).filter(Boolean);
  const links = paths.length ? [] : event.dataTransfer.getData("text/uri-list").split(/\r?\n/).filter((line) => line && !line.startsWith("#"));
  if (paths.length || links.length) send({ type: "drop", paths, links, into: into || null });
});
