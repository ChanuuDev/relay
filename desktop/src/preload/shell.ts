/// <reference lib="dom" />
import { ipcRenderer } from "electron";

// 본 화면에는 API를 노출하지 않고, 메뉴바 색 반영, 안전한 OS 알림 중계, 「PC를 켤 때 Relay 켜기」와 화면 모드(독바 분리) 설정만 잇는다.
// 별도 창의 유리 너머로 실제 뒤 배경이 비치는 창이면 <html data-native-glass>를 적는다(src/web/styles.css). 배경화면이 먼저 보이지 않게 문서를 읽기 전에 묻는다.
ipcRenderer.on("window:glass", () => {
  const mark = () => { document.documentElement.dataset.nativeGlass = "1"; };
  if (document.documentElement) mark(); else window.addEventListener("DOMContentLoaded", mark);
});
ipcRenderer.send("window:glass");

/** 화면에서 고른 테마(src/web/lib/theme.ts). 화면처럼 정한 것이 없으면 어둡게다. */
function pickedTheme() {
  try { return localStorage.getItem("relay-theme") ?? "dark"; } catch { return "dark"; }
}

window.addEventListener("DOMContentLoaded", () => {
  document.documentElement.dataset.desktopNotify = "1";
  // 화면이 정한 앱이면 무엇이든 앱 창으로 띄운다(src/web/lib/popout.ts).
  document.documentElement.dataset.desktopPopout = "1";
  ipcRenderer.send("desktop:startup");
  ipcRenderer.send("desktop:shell");
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const sync = () => {
    const value = meta?.content ?? "#1e1e20";
    const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
    const color = rgb ? `#${rgb.slice(1).map(part => Math.min(255, Number(part)).toString(16).padStart(2, "0")).join("")}` : value;
    ipcRenderer.send("window:appearance", { color, dark: document.documentElement.classList.contains("dark"), theme: pickedTheme() });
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

// 지금 값은 <html data-desktop-startup>에 적고, 화면이 바꿔 달라고 하면 앱에 넘긴다(src/web/lib/startup.ts).
ipcRenderer.on("desktop:startup", (_event, on: unknown) => {
  if (typeof on === "boolean") document.documentElement.dataset.desktopStartup = on ? "1" : "0";
});
window.addEventListener("relay:set-startup", (event) => {
  const on = (event as CustomEvent<{ on?: unknown }>).detail?.on;
  if (typeof on === "boolean") ipcRenderer.send("desktop:startup", on);
});

// 화면 모드와 독바 설정. 지금 값은 <html data-desktop-shell data-desktop-dock>에 적는다(src/web/lib/desktop-shell.ts).
ipcRenderer.on("desktop:shell", (_event, state: { mode?: unknown; alwaysOnTop?: unknown; autoHide?: unknown } | null) => {
  if (state?.mode !== "desktop" && state?.mode !== "dock") return;
  const { dataset } = document.documentElement;
  dataset.desktopDock = [state.alwaysOnTop === true ? "top" : "", state.autoHide === true ? "hide" : "", "panel"].filter(Boolean).join(" ");
  dataset.desktopShell = state.mode;
});
window.addEventListener("relay:set-shell", (event) => { ipcRenderer.send("desktop:shell", (event as CustomEvent<unknown>).detail); });
window.addEventListener("relay:reset-windows", (event) => { ipcRenderer.send("desktop:reset-windows", (event as CustomEvent<unknown>).detail); });

ipcRenderer.on("desktop:open-inbox", (_event, id: unknown) => {
  if (typeof id !== "string" || !id.trim()) return;
  window.dispatchEvent(new CustomEvent("relay:open-inbox", { detail: { id: id.trim() } }));
});
