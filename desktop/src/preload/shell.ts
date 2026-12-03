/// <reference lib="dom" />
import { ipcRenderer } from "electron";

// 본 화면에는 API를 노출하지 않고, 메뉴바 색 반영과 안전한 OS 알림 중계만 수행한다.
window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.desktopNotify = "1";
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const sync = () => {
    const value = meta?.content ?? "#1e1e20";
    const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
    const color = rgb ? `#${rgb.slice(1).map(part => Math.min(255, Number(part)).toString(16).padStart(2, "0")).join("")}` : value;
    ipcRenderer.send("window:appearance", { color, dark: document.documentElement.classList.contains("dark") });
  };
  if (meta) new MutationObserver(sync).observe(meta, { attributes: true, attributeFilter: ["content"] });
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  sync();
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

ipcRenderer.on("desktop:open-inbox", (_event, id: unknown) => {
  if (typeof id !== "string" || !id.trim()) return;
  window.dispatchEvent(new CustomEvent("relay:open-inbox", { detail: { id: id.trim() } }));
});
