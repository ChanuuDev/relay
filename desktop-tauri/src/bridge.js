(() => {
  if (window !== top || location.href !== __TARGET__) return;
  const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
  const failed = () => console.error("Preview bridge request failed");
  if (location.pathname === "/" || location.pathname === "/dock-settings") {
    const mark = ({ glass }) => {
      if (glass && document.documentElement) document.documentElement.dataset.nativeGlass = "1";
    };
    if (location.search || location.pathname === "/dock-settings") {
      invoke("appearance", {})
        .then(mark)
        .catch(() => {});
    }
    addEventListener(
      "DOMContentLoaded",
      () => {
        const root = document.documentElement;
        const meta = document.querySelector('meta[name="theme-color"]');
        const sync = () => {
          const dark = root.classList.contains("dark");
          const raw = meta?.content || (dark ? "#1e1e20" : "#f5f5f7");
          const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(raw);
          const color = rgb
            ? "#" +
              rgb
                .slice(1)
                .map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0"))
                .join("")
            : raw;
          if (/^#[\da-f]{6}$/i.test(color)) invoke("appearance", { color, dark }).then(mark).catch(failed);
        };
        const observer = new MutationObserver(sync);
        if (meta) observer.observe(meta, { attributeFilter: ["content"] });
        observer.observe(root, { attributeFilter: ["class"] });
        sync();
      },
      { once: true },
    );
  }
  if (location.pathname === "/dock" || (location.pathname === "/" && !location.search)) {
    const mark = () => {
      document.documentElement.dataset.desktopNotify = "1";
      document.documentElement.dataset.previewInbox = "1";
    };
    if (document.documentElement) mark();
    else addEventListener("DOMContentLoaded", mark, { once: true });
    addEventListener("relay:preview-inbox", ({ detail }) => invoke("inbox", { items: detail }).catch(failed));
    addEventListener("relay:os-notify", (event) => event.preventDefault());
  }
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

        const files = Array.from(event.dataTransfer.files);
        const links = files.length
          ? []
          : event.dataTransfer
              .getData("text/uri-list")
              .split(/\r?\n/)
              .filter((s) => s && !s.startsWith("#"));
        if (!files.length && !links.length) return;
        const message = { event: crypto.randomUUID(), group: group || null, index: at ? Number(at) : null, links };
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
    for (const action of ["arrange", "into", "open"]) {
      addEventListener("relay:dock-" + action, ({ detail }) => send(action, detail).catch(failed));
    }
    addEventListener("relay:dock-activate", ({ detail }) => send("activate", detail).catch(failed));
    addEventListener("relay:dock-menu", ({ detail }) => {
      send("menu", detail)
        .catch(failed)
        .finally(() => dispatchEvent(new Event("relay:dock-menu-closed")));
    });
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
  } else if (location.pathname === "/dock-stack") {
    let turn = 0;
    addEventListener("relay:panel-state", ({ detail }) => {
      if (detail.type === "stack") turn = detail.turn;
    });
    let menu = false;
    addEventListener("relay:panel", async ({ detail }) => {
      if (detail.type === "menu") menu = true;
      try {
        await invoke("stack", { data: { ...detail, turn } });
        if (detail.type === "ready") document.documentElement.dataset.previewReady = "stack";
      } catch {
        failed();
      } finally {
        if (detail.type === "menu") menu = false;
      }
    });
    addEventListener("blur", () => {
      if (!menu) invoke("stack", { data: { type: "fold", turn } }).catch(failed);
    });
  } else if (location.pathname === "/dock-settings") {
    addEventListener("relay:panel", async ({ detail }) => {
      if (
        !["ready", "close", "mode", "reset", "set", "group", "remove", "app", "put", "rename", "pick"].includes(
          detail.type,
        )
      )
        return;
      try {
        const state = await invoke("panel", { action: detail.type, data: detail });
        if (state) {
          dispatchEvent(new CustomEvent("relay:panel-state", { detail: state }));
          document.documentElement.dataset.previewReady = "panel";
        }
      } catch {
        failed();
      }
    });
  } else {
    const command = (action, data = null) => invoke("app_window", { action, data }).catch(failed);
    addEventListener("DOMContentLoaded", async () => {
      const root = document.documentElement;
      const controls = document.createElement("div");
      controls.className = "relay-caption";
      const button = (label, action, path) => {
        const el = document.createElement("button");
        el.type = "button";
        el.title = el.ariaLabel = label;
        const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("width", "12");
        icon.setAttribute("height", "12");
        icon.setAttribute("aria-hidden", "true");
        const line = document.createElementNS(icon.namespaceURI, "path");
        line.setAttribute("stroke", "currentColor");
        line.setAttribute("fill", "none");
        line.setAttribute("d", path);
        icon.append(line);
        el.append(icon);
        el.onclick = () => command(action);
        controls.append(el);
        return el;
      };
      button("최소화", "minimize", "M1 6.5h10");
      const square = "M1.5 1.5h9v9h-9Z";
      const maximize = button("최대화", "maximize", square);
      button("닫기", "caption-close", "M1 1l10 10M1 11L11 1");
      document.body.append(controls);
      // 이전 CLI가 제공하는 화면에서는 OS 제목 표시줄을 그대로 둔다.
      if (getComputedStyle(controls).position !== "fixed") return controls.remove();
      try {
        await invoke("app_window", { action: "caption-ready", data: null });
      } catch {
        return controls.remove();
      }
      root.dataset.titlebar = "tauri";
      root.style.setProperty("--menubar-height", "32px");
      root.style.setProperty("--titlebar-left", "0px");
      root.style.setProperty("--titlebar-right", controls.offsetWidth + "px");
      const sync = () => invoke("appearance", {}).then(({ maximized }) => {
        maximize.title = maximize.ariaLabel = maximized ? "이전 크기로 복원" : "최대화";
        maximize.querySelector("path").setAttribute("d", maximized
          ? "M1.5 3.5h7v7h-7ZM3.5 3.5v-2h7v7h-2" : square);
      }).catch(failed);
      addEventListener("resize", sync);
      dispatchEvent(new Event("resize"));
      let start;
      addEventListener("mousedown", (e) => {
        start = null;
        if (!e.isTrusted || e.button !== 0) return;
        const bar = e.target.closest(".menubar,[data-popout-titlebar]");
        if (!bar || bar.contains(e.target.closest("button,input,select,textarea,a,label,[role],[contenteditable],.menu-overlay"))) return;
        if (e.detail === 2) command("maximize");
        else start = [e.screenX, e.screenY];
      });
      addEventListener("mouseup", () => { start = null; });
      addEventListener("mousemove", (e) => {
        if (!start || !e.isTrusted || e.buttons !== 1 || Math.hypot(e.screenX - start[0], e.screenY - start[1]) < 3) return;
        start = null;
        command("drag");
      });
    }, { once: true });
    addEventListener("relay:preview-apps", ({ detail }) => command("ready", detail));
    addEventListener("relay:preview-closed", () => command("close"));
    addEventListener("relay:reset-windows", ({ detail }) => command("reset", detail));
    addEventListener("relay:set-shell", ({ detail }) => command("shell", detail));
    addEventListener("relay:set-startup", ({ detail }) => {
      if (typeof detail?.on === "boolean") command("startup", detail.on);
    });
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
