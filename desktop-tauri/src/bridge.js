(() => {
  // 창의 역할은 처음 연 주소로 정한다. 세션을 고르면 화면이 주소를 바꾸므로 그 자리에서 새로 고쳐도 같은 창으로 잇는다.
  const { origin, pathname, search, href } = new URL(__TARGET__);
  const moved = pathname === "/" && location.origin === origin && /^\/(?:sessions\/[^/]+)?$/.test(location.pathname);
  if (window !== top || (location.href !== href && !moved)) return;
  const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
  const failed = () => console.error("Preview bridge request failed");
  // 이 앱은 작업 상태 알림을 Windows 알림으로 띄울 수 있다. 설정의 「알림」과 받아 오는 창이 이 표시를 본다.
  const able = () => {
    document.documentElement.dataset.taskNotify = "1";
  };
  if (document.documentElement) able();
  else addEventListener("DOMContentLoaded", able, { once: true });
  if (pathname === "/" || pathname === "/dock-settings") {
    // Windows가 창 뒤를 흐려 주지 않고 단색으로 칠하는 PC에서는, 이 PC의 바탕화면을 창 자리에 맞춰 흐리게 깐다(src/backdrop.rs).
    let layer = null,
      key = null,
      place = null,
      asking = false,
      asked = -Infinity;
    // 그림은 화면의 물리 좌표에 두고, 판만 창 위치만큼 거꾸로 옮긴다.
    const settle = () => {
      if (!layer || !place) return;
      const scale = 1 / devicePixelRatio;
      layer.firstChild.style.transform = `translate(${-place[0] * scale}px, ${-place[1] * scale}px) scale(${scale})`;
    };
    const retire = (old) => {
      if (!old) return;
      old.dataset.leaving = "";
      setTimeout(() => old.remove(), 400);
    };
    const tell = (on) => {
      const root = document.documentElement;
      if (root.hasAttribute("data-desktop-glass") === on) return;
      root.toggleAttribute("data-desktop-glass", on);
      dispatchEvent(new Event("relay:desktop-glass"));
    };
    async function paint(screens) {
      const next = document.createElement("div");
      next.className = "desktop-glass";
      next.setAttribute("aria-hidden", "true");
      const plane = next.appendChild(document.createElement("div"));
      await Promise.all(
        screens.map(async ({ x, y, width, height, image }) => {
          const url = URL.createObjectURL(
            new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))], { type: "image/png" }),
          );
          const img = new Image();
          Object.assign(img.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
          img.src = url;
          await img.decode().finally(() => URL.revokeObjectURL(url));
          plane.append(img);
        }),
      );
      const old = layer;
      layer = next;
      settle();
      document.documentElement.append(next);
      retire(old);
    }
    async function backdrop() {
      if (asking || performance.now() - asked < 2000 || document.readyState === "loading") return;
      if (!document.documentElement.dataset.nativeGlass) return;
      if (matchMedia("(prefers-reduced-transparency: reduce), (forced-colors: active)").matches) return;
      asking = true;
      try {
        const state = await invoke("backdrop", { key });
        if (state.refused) {
          if (state.x !== null) place = [state.x, state.y];
          if (state.screens) await paint(state.screens);
          else settle();
          key = state.key;
          tell(true);
        } else {
          retire(layer);
          layer = key = null;
          tell(false);
        }
      } catch {
        // 바탕화면을 읽지 못하면 Windows가 칠한 단색을 그대로 둔다.
      } finally {
        asking = false;
        asked = performance.now();
      }
    }
    addEventListener("relay:backdrop-move", ({ detail }) => {
      place = detail;
      settle();
    });
    addEventListener("resize", settle);
    addEventListener("focus", () => void backdrop());
    addEventListener("DOMContentLoaded", () => void backdrop(), { once: true });
    const mark = ({ glass, persistent }) => {
      const root = document.documentElement;
      if (!root) return;
      if (glass) root.dataset.nativeGlass = "1";
      else delete root.dataset.nativeGlass;
      root.toggleAttribute("data-system-active", glass && !persistent);
      if (glass && !layer) void backdrop();
    };
    if (search || pathname === "/dock-settings") {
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
          const system = root.hasAttribute("data-system-glass");
          if (/^#[\da-f]{6}$/i.test(color)) invoke("appearance", { color, dark, system }).then(mark).catch(failed);
        };
        const observer = new MutationObserver(sync);
        if (meta) observer.observe(meta, { attributeFilter: ["content"] });
        observer.observe(root, { attributeFilter: ["class", "data-system-glass", "data-titlebar"] });
        sync();
      },
      { once: true },
    );
  }
  if (pathname === "/dock" || (pathname === "/" && !search)) {
    const mark = () => {
      document.documentElement.dataset.desktopNotify = "1";
      document.documentElement.dataset.previewInbox = "1";
    };
    if (document.documentElement) mark();
    else addEventListener("DOMContentLoaded", mark, { once: true });
    addEventListener("relay:preview-inbox", ({ detail }) => invoke("inbox", { items: detail }).catch(failed));
    addEventListener("relay:task-notices", ({ detail }) => invoke("notices", { items: detail }).catch(failed));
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
  if (pathname === "/dock" || pathname === "/dock-settings") {
    addEventListener(
      "drop",
      (event) => {
        event.preventDefault();
        const { dockDrop, panelDrop } = document.documentElement.dataset;
        const place = pathname === "/dock" ? dockDrop : panelDrop;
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
  if (pathname === "/dock") {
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
  } else if (pathname === "/dock-stack") {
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
  } else if (pathname === "/dock-settings") {
    addEventListener("relay:panel", async ({ detail }) => {
      if (detail.type === "theme" && typeof detail.dark === "boolean") {
        invoke("appearance", { color: detail.dark ? "#1e1e20" : "#f5f5f7", dark: detail.dark,
          system: document.documentElement.hasAttribute("data-system-glass") }).catch(failed);
        return;
      }
      if (
        ![
          "ready",
          "close",
          "mode",
          "reset",
          "set",
          "group",
          "remove",
          "app",
          "put",
          "rename",
          "ungroup",
          "pick",
        ].includes(detail.type)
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
    Object.defineProperty(window, "relayCancelUpdate", {
      value: () => invoke("app_window", { action: "update-cancel" }),
    });
    Object.defineProperty(window, "relayInstallUpdate", {
      value: (release) => invoke("app_window", { action: "update", data: release }),
    });
    addEventListener("relay:caption-mounted", async () => {
      const root = document.documentElement;
      const controls = document.querySelector(".relay-caption");
      if (!controls || getComputedStyle(controls).position !== "fixed") return;
      try {
        await invoke("app_window", { action: "caption-ready", data: null });
      } catch {
        controls.hidden = true;
        return;
      }
      root.dataset.titlebar = "tauri";
      root.style.setProperty("--menubar-height", "32px");
      root.style.setProperty("--titlebar-left", "0px");
      root.style.setProperty("--titlebar-right", controls.offsetWidth + "px");
      const sync = () => invoke("appearance", {}).then(({ maximized }) => {
        dispatchEvent(new CustomEvent("relay:caption-maximized", { detail: maximized }));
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
    // WebView2는 트레이로 숨긴 창도 보이는 것으로 알린다. 업데이트 알림을 어느 창에 띄울지 정할 때 화면이 묻는다.
    addEventListener("relay:ask-shown", (event) => {
      event.preventDefault();
      invoke("appearance", {}).then(({ shown }) => event.detail(shown !== false)).catch(() => event.detail(true));
    });
    addEventListener("relay:set-startup", ({ detail }) => {
      if (typeof detail?.on === "boolean") command("startup", detail.on);
    });
    if (search === "")
      addEventListener("keydown", (event) => {
        if (event.isTrusted && event.ctrlKey && event.shiftKey && event.code === "Comma") {
          event.preventDefault();
          invoke("show_port", {}).catch(failed);
        }
      });
    Object.defineProperty(window, "relayPreview", {
      value: Object.freeze({
        version: 1,
        open: (id) => invoke("open_app", { id }),
        serverSettings: () => invoke("show_port", {}).catch(failed),
        caption: (action) => {
          if (["minimize", "maximize", "caption-close"].includes(action)) command(action);
        },
      }),
    });
  }
})();
