(() => {
  if (window !== top || location.href !== __TARGET__) return;
  const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
  const failed = () => console.error("Preview bridge request failed");
  // 브라우저에 남은 미전송함과 이미 서버로 나간 쓰기 요청은 별도로 확인한다.
  const request = window.fetch.bind(window);
  let saving = 0;
  Object.defineProperty(window, "__previewSaving", { get: () => saving > 0 });
  window.fetch = async (resource, options) => {
    const method = options?.method ?? (resource instanceof Request ? resource.method : "GET");
    if (/^(GET|HEAD)$/i.test(method)) return request(resource, options);
    saving++;
    try {
      return await request(resource, options);
    } finally {
      saving--;
    }
  };
  if (location.pathname === "/dock" || location.pathname === "/dock-settings") {
    addEventListener(
      "drop",
      (event) => {
        event.preventDefault();
        const { dockDrop, panelDrop } = document.documentElement.dataset;
        const place = location.pathname === "/dock" ? dockDrop : panelDrop;
        if (!event.isTrusted || place === undefined || !event.dataTransfer) return;
        const [group, at] = place.split("|");
        if (group) return;
        const files = Array.from(event.dataTransfer.files);
        const links = files.length
          ? []
          : event.dataTransfer
              .getData("text/uri-list")
              .split(/\r?\n/)
              .filter((s) => s && !s.startsWith("#"));
        if (!files.length && !links.length) return;
        const message = { event: crypto.randomUUID(), index: at ? Number(at) : null, links };
        window.__TAURI_INTERNALS__
          .invoke("receive_drop", message, { files })
          .then(() => invoke("commit_drop", { event: message.event }))
          .catch(failed);
      },
      true,
    );
  }
  if (location.pathname === "/dock") {
    const send = (action, data) => invoke("dock", { action, data, scale: devicePixelRatio });
    addEventListener("relay:dock-ready", ({ detail }) => {
      send("ready", detail)
        .then((state) => {
          dispatchEvent(new CustomEvent("relay:dock-items", { detail: state }));
          document.documentElement.dataset.previewReady = "dock";
        })
        .catch(failed);
    });
    addEventListener("relay:dock-activate", ({ detail }) => send("activate", detail).catch(failed));
    // 느린 프레임이 마지막 자동 숨김 영역을 덮지 않도록 한 번에 하나만 적용한다.
    let next,
      applying = false;
    addEventListener("relay:dock-shape", async ({ detail }) => {
      next = detail;
      if (applying) return;
      applying = true;
      while (next) {
        const current = next;
        next = null;
        await send("shape", current).catch(failed);
      }
      applying = false;
    });
  } else if (location.pathname === "/dock-settings") {
    addEventListener("relay:panel", async ({ detail }) => {
      if (detail.type !== "ready" && detail.type !== "close") return;
      try {
        const state = await invoke("panel", { action: detail.type });
        if (state) {
          dispatchEvent(new CustomEvent("relay:panel-state", { detail: state }));
          document.documentElement.dataset.previewReady = "panel";
        }
      } catch {
        failed();
      }
    });
  } else {
    if (location.search === "")
      addEventListener("keydown", (event) => {
        if (event.isTrusted && event.ctrlKey && event.shiftKey && event.code === "Comma") {
          event.preventDefault();
          invoke("show_port", {}).catch(failed);
        }
      });
    Object.defineProperty(window, "relayPreview", {
      value: Object.freeze({ version: 1, open: (id) => invoke("open_app", { id }) }),
    });
  }
})();
