import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import pkg from "../package.json" with { type: "json" };

if (process.env.RELAY_HIDDEN_DESKTOP !== "1") throw Error("Run via scripts/full-speed.ts");
const dir = await mkdtemp(join(tmpdir(), "relay-trial-"));
const data = join(dir, "data");
const home = join(dir, "home");
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(RELAY_|WEBVIEW2_|CODEX_|CLAUDE_|GROK_)/i.test(key)),
  ),
  RELAY_DATA_DIR: data,
  RELAY_HIDDEN_DESKTOP: "1",
  RELAY_SKIP_HOOK_INSTALL: "1",
  RELAY_USER_HOME: home,
  CODEX_HOME: join(home, ".codex"),
  GROK_HOME: join(home, ".grok"),
  ...Object.fromEntries(
    ["CLAUDE", "CODEX", "ANTIGRAVITY", "GROK"].map((name) => ["RELAY_" + name + "_CLI", join(home, "absent.exe")]),
  ),
};
async function port() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const value = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return value;
}
const children = [];
function launch(file, args, extra = {}) {
  const child = spawn(resolve(file), args, {
    env: { ...env, ...extra },
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.on("data", (data) => {
    if (data.toString().includes("panicked")) console.error("preview panic");
  });
  children.push(child);
  return child;
}
async function wait(fn, label) {
  for (let i = 0; i < 160; i++) {
    for (const child of children) if (child.exitCode !== null) throw Error(label + " process exited " + child.exitCode);
    const value = await fn();
    if (value) return value;
    await delay(200);
  }
  throw Error("timeout " + label);
}
async function stopChildren() {
  while (children.length) {
    const child = children.pop();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
}
async function drop(page, point, data) {
  const session = await page.context().newCDPSession(page);
  try {
    for (const type of ["dragEnter", "dragOver", "dragOver", "drop"]) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: point.x + 10,
        y: point.y + 10,
        data: { ...data, dragOperationsMask: 7 },
      });
      await delay(100);
    }
  } finally {
    await session.detach();
  }
}
async function savedDrop(page) {
  return page.evaluate(async () => {
    const { items } = await (await fetch("/api/v1/notes", { cache: "no-store" })).json();
    const matches = items.filter((item) => item.title === "sample" && item.body === "trial");
    return matches.length === 1 && localStorage.getItem("relay-notes-pending-v1") === null ? matches[0].id : null;
  });
}
async function check(previous, savedId) {
  const http = await port();
  const base = "http://127.0.0.1:" + http;
  const cli = join(dir, "relay.exe");
  if (!previous) await copyFile("dist/relay.exe", cli);
  const fullscreen = process.argv.includes("--dock-fullscreen");
  const sample = join(dir, "fullscreen.json");
  let releases, checks = 0;
  if (fullscreen) {
    await writeFile(sample, "false");
    await writeFile(join(dir, "relay-environment.json"), JSON.stringify({ schemaVersion: 1, environment: "build" }));
    releases = httpServer((_req, res) => {
      checks++;
      setTimeout(() => res.writeHead(503).end(), checks === 1 ? 0 : 1600);
    }).listen(0, "127.0.0.1");
    await once(releases, "listening");
  }
  const server = launch(cli, ["web", "--port", String(http), "--data-dir", data], releases ? {
    RELAY_TEST_RELEASE_BASE: "http://127.0.0.1:" + releases.address().port,
    RELAY_TEST_INSTALLED: JSON.stringify({ cli: pkg.version, app: pkg.version }),
  } : {});
  server.once("exit", () => releases?.close());
  const health = await wait(
    () => fetch(base + "/api/v1/health", { redirect: "manual", signal: AbortSignal.timeout(1500) }).catch(() => null),
    "server",
  );
  assert.equal(health.status, 200);
  assert.equal(Number(health.headers.get("Relay-Pid")), server.pid);
  const info = await health.json();
  assert(resolve(info.dataDirectory) === resolve(data));
  assert.equal(info.appVersion, pkg.version);
  assert.equal(info.status, "ok");
  console.log("isolated health", info.appVersion, info.build);
  const debug = await port();
  const endpoint = "http://127.0.0.1:" + debug;
  const hidden = fullscreen || process.argv.includes("--hidden-inbox");
  const displays = process.argv.includes("--displays");
  if (displays || process.argv.includes("--dock-frame")) {
    await writeFile(join(data, "preview-windows.json"),
      JSON.stringify({ places: {}, integrated: false, dock: { displayId: 0 } }));
  }
  const probeErase = process.argv.includes("--appearance") || process.argv.includes("--windows");
  const preview = launch("desktop-tauri/target/debug/relay-preview.exe", hidden ? ["--hidden"] : [], {
    RELAY_TRIAL_FIVE_WINDOWS: "1",
    ...(fullscreen ? { RELAY_TRIAL_FULLSCREEN: sample } : {}),
    ...(process.argv.includes("--menubar-drag") ? { RELAY_TRIAL_DRAG: "1" } : {}),
    ...(probeErase ? { RELAY_TRIAL_ERASE: "1" } : {}),
    ...(hidden || displays || process.argv.includes("--inbox") || process.argv.includes("--dock-frame") || process.argv.includes("--panels") ? { RELAY_TRIAL_BALLOON: "1" } : {}),
    ...(displays ? { RELAY_TRIAL_DISPLAYS: "1" } : {}),
    ...(process.argv.includes("--desktop-glass") ? { RELAY_TRIAL_NO_GLASS: "1" } : {}),
    RELAY_TRIAL_PORT: String(http),
    RELAY_TRIAL_PROFILE: join(dir, "profile-" + http),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
  });
  let eraseLog = "";
  if (probeErase) preview.stderr.on("data", (data) => { eraseLog += data; });
  const checkErase = (label) =>
    assert(eraseLog.includes("background cleared: " + label), "native background not cleared: " + label);
  await wait(() => fetch(endpoint + "/json/version").catch(() => null), "WebView2");
  // 포커스 전환 시험에서는 Playwright가 모든 탭을 활성 상태로 고정하지 않게 한다.
  const browser = await chromium.connectOverCDP(endpoint, { noDefaults: process.argv.includes("--appearance") });
  console.log("WebView2", browser.version());
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const find = (path) => pages().find((page) => page.url() === base + path);
  if (hidden) {
    const dock = await wait(() => find("/dock"), "background dock");
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock", undefined, {
      timeout: 5000,
    });
    assert.equal(pages().length, 2);
    if (fullscreen) {
      const native = (label, action) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
        ["desktop-tauri/close-window.ts", String(preview.pid), label, action], { windowsHide: true }).toString().trim();
      const top = () => JSON.parse(native("dock", "frame")).topmost;
      await wait(() => checks && top() && native("dock", "visible") === "1", "dock on top");
      assert.equal(native("main", "visible"), "0");
      await writeFile(sample, "true");
      await wait(() => !top(), "dock behind fullscreen");
      await writeFile(sample, "null");
      native("dock", "display-change");
      const before = checks;
      const update = dock.evaluate(async () => (await fetch("/api/v1/update", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check" }),
      })).ok);
      await wait(() => checks > before, "update check");
      for (let i = 0; i < 10; i++) {
        await delay(180);
        assert.equal(top(), false, "dock rose over fullscreen");
      }
      assert(await update);
      assert.equal(native("main", "visible"), "0");
      await writeFile(sample, "false");
      await wait(top, "dock restored after fullscreen");
      console.log("tray-only dock: yielded, stayed behind during delayed update and unknown state, restored OK");
      await browser.close();
      return;
    }
    await dock.evaluate(async () => {
      await window.__TAURI_INTERNALS__.invoke("inbox", { items: [] });
      dispatchEvent(new CustomEvent("relay:preview-inbox", { detail: [{ id: "cold", title: "완료", body: "새 창" }] }));
    });
    const inbox = await wait(() => find("/?window=blueprint"), "cold notification launch");
    await inbox.waitForFunction(() => document.documentElement.dataset.inboxReady === "1", undefined, {
      timeout: 5000,
    });
    assert.equal(pages().length, 3);
    console.log("background launch, simulated notification and cold blueprint subscription OK");
    await browser.close();
    return;
  }
  await wait(() => ["/", "/?window=notes", "/?window=chat", "/dock", "/dock-settings"].every(find), "five windows");
  console.log("windows", pages().length);
  const main = find("/"),
    notes = find("/?window=notes"),
    chat = find("/?window=chat"),
    dock = find("/dock"),
    panel = find("/dock-settings");
  assert(main && notes && chat && dock && panel);
  const errors = [];
  for (const page of pages()) {
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.type());
    });
    page.on("pageerror", () => errors.push("exception"));
  }
  await main.waitForFunction(() => window.relayPreview?.version === 1);
  if (process.argv.includes("--menubar-drag")) {
    await main.bringToFront();
    await main.locator('html[data-titlebar="tauri"] .menubar').waitFor({ timeout: 5000 });
    const x = await main.evaluate(() => (document.querySelector(".menubar-left").getBoundingClientRect().right
      + document.querySelector(".menubar-right").getBoundingClientRect().left) / 2);
    let log = "";
    preview.stderr.on("data", (data) => { log += data; });
    const drags = () => log.match(/native caption drag/g)?.length ?? 0;
    await main.mouse.move(x, 16);
    await main.mouse.down();
    await main.mouse.move(x + 30, 22, { steps: 5 });
    await main.mouse.up();
    await wait(() => drags() === 1, "native menubar drag", 3000);
    await main.locator(".menubar-mark").click();
    await main.getByRole("menu").first().waitFor({ timeout: 3000 });
    await main.keyboard.press("Escape");
    await main.mouse.dblclick(x, 16);
    await main.locator(".relay-caption [aria-label='이전 크기로 복원']").waitFor({ timeout: 3000 });
    await main.locator(".relay-caption [aria-label='이전 크기로 복원']").click();
    await main.locator(".relay-caption [aria-label='최대화']").waitFor({ timeout: 3000 });
    assert.equal(drags(), 1);
    console.log("main menubar drag, menu, double click maximize and restore OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--work-area")) {
    await chat.bringToFront();
    await chat.locator(".relay-caption [aria-label='최대화']").waitFor({ timeout: 5000 });
    const title = await chat.title();
    const bounds = () => JSON.parse(execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), title, "work-area"], { windowsHide: true }));
    const before = bounds();
    await chat.locator(".relay-caption [aria-label='최대화']").click();
    await wait(() => bounds().max, "chat maximized");
    await chat.locator(".relay-caption [aria-label='이전 크기로 복원']").waitFor({ timeout: 3000 });
    const maximized = bounds();
    console.log("maximized chat", maximized);
    assert.deepEqual(maximized.rect, maximized.work);
    await chat.locator("[data-popout-titlebar] .window-title").dblclick();
    await wait(() => !bounds().max, "chat restored");
    assert.deepEqual(bounds().rect, before.rect);
    console.log("chat work area and restore OK");
    await chat.locator(".relay-caption [aria-label='최대화']").click();
    await wait(() => bounds().max, "chat maximized before close");
    await chat.locator(".relay-caption [aria-label='닫기']").click();
    await wait(() => chat.isClosed(), "maximized chat closed");
    assert.equal(await main.evaluate(() => window.relayPreview.open("chat")), "opened");
    const reopened = await wait(() => find("/?window=chat"), "chat reopened");
    await reopened.locator(".relay-caption [aria-label='이전 크기로 복원']").waitFor({ timeout: 5000 });
    const restored = bounds();
    console.log("reopened chat", restored);
    assert.deepEqual(restored.rect, restored.work);
    await reopened.locator(".relay-caption [aria-label='이전 크기로 복원']").click();
    await wait(() => !bounds().max, "reopened chat restored");
    assert.deepEqual(bounds().rect, before.rect);
    await browser.close();
    return;
  }
  if (process.argv.includes("--panels")) {
    const native = (title, action) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), title, action], { windowsHide: true }).toString().trim();
    const visible = (label) => native(label, "visible") === "1";
    const edit = (action, data = {}) =>
      panel.evaluate(({ action, data }) => window.__TAURI_INTERNALS__.invoke("panel", { action, data }), {
        action,
        data,
      });
    const pins = async () => (await edit("ready")).pins;
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock");
    await panel.waitForFunction(() => document.documentElement.dataset.previewReady === "panel");

    // P01: ready (glass + state)
    await panel.locator(".dockset-main").waitFor({ state: "visible", timeout: 5000 });
    const initial = await edit("ready");
    assert.equal(initial.type, "state");
    const appear0 = await panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {}));
    if (appear0.glass) {
      assert.equal(await panel.evaluate(() => document.documentElement.dataset.nativeGlass), "1");
    }

    // P02: theme -> 버튼/제목 색 갱신 (DWMWA_USE_IMMERSIVE_DARK_MODE)
    await panel.evaluate(() => dispatchEvent(new CustomEvent("relay:panel", { detail: { type: "theme", dark: false } })));
    await wait(async () => (await panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {}))).dark === false, "panel light theme");
    await panel.evaluate(() => dispatchEvent(new CustomEvent("relay:panel", { detail: { type: "theme", dark: true } })));
    await wait(async () => (await panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {}))).dark === true, "panel dark theme");

    // P03 & P04: set 범위 밖 값 정제 & reset 복귀
    const clamped = await edit("set", {
      change: {
        gap: -10,
        size: 999,
        magnify: 10,
        fill: 500,
        side: "diagonal",
        align: "middle",
        speed: "warp",
        stack: "tree",
        alwaysOnTop: "yes",
        hidden: ["notes", "notes", "INVALID", "chat"],
        unknownKey: 42,
      },
    });
    assert.equal(clamped.settings.gap, 0);
    assert.equal(clamped.settings.size, 64);
    assert.equal(clamped.settings.magnify, 100);
    assert.equal(clamped.settings.fill, 100);
    assert.equal(clamped.settings.side, undefined);
    assert.equal(clamped.settings.align, undefined);
    assert.equal(clamped.settings.speed, undefined);
    assert.equal(clamped.settings.stack, undefined);
    assert.equal(clamped.settings.alwaysOnTop, undefined);
    assert.equal(clamped.settings.unknownKey, undefined);
    assert.deepEqual(clamped.settings.hidden, ["notes", "chat"]);
    await assert.rejects(edit("set", { change: { gap: "bad" } }));
    const reset = await edit("reset");
    assert.equal(reset.settings.gap, undefined);
    assert.equal(reset.settings.size, undefined);
    assert.equal(reset.settings.hidden, undefined);

    // P05: mode 양방향 전환
    await edit("mode", { mode: "dock" });
    assert(visible("dock") && !visible("main"));
    await edit("mode", { mode: "desktop" });
    assert(visible("main") && !visible("dock"));
    await assert.rejects(edit("mode", { mode: "invalid" }));
    await edit("mode", { mode: "dock" });

    // P06: pick 검증 및 파일 선택 대화상자 취소
    await assert.rejects(edit("pick", { kind: "other" }));
    await assert.rejects(edit("pick", { kind: "file", into: "missing-group" }));
    const picking = edit("pick", { kind: "file" });
    await wait(() => native("panel", "cancel-dialog") === "1", "pick dialog cancel");
    await picking;
    assert.deepEqual(await pins(), []);

    // P08: group 생성 후 편집 초점
    await panel.bringToFront();
    await panel.getByRole("button", { name: "바로 가기와 폴더" }).click();
    await panel.getByRole("button", { name: "새 폴더" }).click();
    await panel.waitForFunction(() => {
      const el = document.activeElement;
      return el?.tagName === "INPUT" && el.classList.contains("dockset-name") && el.value === "새 폴더";
    }, undefined, { timeout: 5000 });
    const [g1] = await pins();
    assert.equal(g1.kind, "group");

    // P09: rename 이름 검증과 저장
    await assert.rejects(edit("rename", { id: g1.id, name: "   " }));
    await assert.rejects(edit("rename", { id: g1.id, name: "a\nb" }));
    await assert.rejects(edit("rename", { id: g1.id, name: "가".repeat(61) }));
    const max60 = "가".repeat(60);
    await edit("rename", { id: g1.id, name: max60 });
    assert.equal((await pins())[0].name, max60);
    await edit("rename", { id: g1.id, name: "  작업   모음  " });
    assert.equal((await pins())[0].name, "작업 모음");

    // P07: 설정 창 그룹으로 드롭
    const droppedFile = join(dir, "panel-drop.txt");
    await writeFile(droppedFile, "keep-me");
    const groupRow = panel.locator(".dockset-pins > li").first();
    await groupRow.waitFor({ state: "visible", timeout: 5000 });
    const rowBox = await groupRow.boundingBox();
    assert(rowBox);
    await drop(panel, { x: rowBox.x + 20, y: rowBox.y + 10 }, { items: [], files: [droppedFile] });
    await wait(async () => (await pins())[0]?.items?.length === 1, "panel group drop");
    const filePin = (await pins())[0].items[0];
    assert.equal(filePin.name, "panel-drop.txt");

    // P12: app 중복 방지 & 앱 이름 변경 거부
    await edit("app", { app: "calculator", into: g1.id });
    await edit("app", { app: "calculator", into: g1.id });
    assert.equal((await pins())[0].items.filter((i) => i.app === "calculator").length, 1);
    await assert.rejects(edit("rename", { id: "app-calculator", name: "계산" }));
    await assert.rejects(edit("app", { app: "command", into: g1.id }));

    // P11: put 그룹 안팎 이동 (파일 꺼내기 + 앱 꺼내기 + 그룹 중첩과 순환 거부)
    await edit("group");
    const g2 = (await pins()).find((p) => p.id !== g1.id);
    await edit("put", { id: g1.id, into: g2.id });
    await assert.rejects(edit("put", { id: g2.id, into: g1.id }));
    await edit("put", { id: g1.id, into: null, index: 0 });
    await edit("put", { id: filePin.id, into: null, index: 0 });
    assert.equal((await pins())[0].id, filePin.id);
    await edit("put", { id: filePin.id, into: g1.id });
    assert.equal((await pins()).find((p) => p.id === g1.id).items.length, 2);

    // P13: ungroup 하위 항목 복귀 (파일은 최상위 복귀, 앱은 일반 앱 자리 복귀)
    await edit("ungroup", { id: g1.id });
    const afterUngroup = await pins();
    assert(!afterUngroup.some((p) => p.id === g1.id));
    assert(afterUngroup.some((p) => p.id === filePin.id));
    assert(!afterUngroup.some((p) => p.items?.some((i) => i.app === "calculator")));

    // P10: remove 원본 파일 보존
    await edit("remove", { id: filePin.id });
    assert(!((await pins()).some((p) => p.id === filePin.id)));
    assert.equal(await readFile(droppedFile, "utf8"), "keep-me");
    console.log("P01-P13 panel settings/pins checks OK");

    // P15-P21: 폴더 창(/dock-stack) 및 교차 권한 검사
    const pcDir = join(dir, "pc-root");
    await mkdir(join(pcDir, "sub-dir"), { recursive: true });
    await writeFile(join(pcDir, "alpha.txt"), "a");
    const pcTarget = dock.locator('[data-dock-item="notes"]').first();
    await pcTarget.waitFor({ state: "visible" });
    await drop(dock, await pcTarget.boundingBox(), { items: [], files: [pcDir] });
    await wait(async () => (await pins()).some((p) => p.kind === "folder"), "pc folder pin");
    const folderPin = (await pins()).find((p) => p.kind === "folder");
    await edit("rename", { id: folderPin.id, name: "내 폴더" });

    // P15 & P17: PC 폴더 열기 (커스텀 이름) -> 오래된 icon 무시 -> 하위 폴더 진입 -> back 복귀
    await dock.locator('[data-dock-pin][aria-label="내 폴더"]').click({ timeout: 5000 });
    const stack = await wait(() => find("/dock-stack"), "stack window");
    await stack.waitForFunction(() => document.documentElement.dataset.previewReady === "stack", undefined, { timeout: 5000 });
    await stack.bringToFront();
    await stack.locator(".stack-head h1").waitFor({ state: "visible", timeout: 4000 });
    assert.equal(await stack.locator(".stack-head h1").textContent(), "내 폴더");
    assert.equal(await stack.locator('button[aria-label="뒤로"]').count(), 0);
    // stack 창은 WS_CAPTION 없이 direct(no_redirection_bitmap) 합성한다.
    const stackFrame = JSON.parse(native("stack", "frame"));
    assert(!stackFrame.caption && stackFrame.direct, "stack frame must be popup without redirection bitmap");
    // 오래된 turn icon 무시 (P15): 실제 아이콘이 채워진 뒤 오래된 turn의 깨진 png를 보내도 덮어쓰지 않는다.
    await stack.waitForFunction(() => {
      const img = document.querySelector('.stack-item[title="alpha.txt"] img');
      return img?.src.startsWith("blob:") && img.complete && img.naturalWidth > 0;
    }, undefined, { timeout: 10000 });
    const iconBefore = await stack.locator('.stack-item[title="alpha.txt"] img').getAttribute("src");
    await stack.evaluate(() => dispatchEvent(new CustomEvent("relay:panel-state", { detail: { type: "icon", turn: 0, index: 1, png: "iVBORw0KGgo=" } })));
    await delay(150);
    assert.equal(await stack.locator('.stack-item[title="alpha.txt"] img').getAttribute("src"), iconBefore);
    // 교차 권한 거부 (I21 & P01-P21)
    await assert.rejects(panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("stack", { data: { type: "ready" } })));
    await assert.rejects(panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("open_app", { id: "notes" })));
    await assert.rejects(stack.evaluate(() => window.__TAURI_INTERNALS__.invoke("panel", { action: "ready" })));
    await assert.rejects(stack.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {})));
    await assert.rejects(stack.evaluate(() => window.__TAURI_INTERNALS__.invoke("open_app", { id: "notes" })));
    // PC 폴더에서는 rename 거부
    const folderTurn = await stack.evaluate(() => new Promise((resolve) => {
      addEventListener("relay:panel-state", (e) => { if (e.detail.type === "stack") resolve(e.detail.turn); }, { once: true });
      dispatchEvent(new CustomEvent("relay:panel", { detail: { type: "ready" } }));
    }));
    await assert.rejects(stack.evaluate((turn) => window.__TAURI_INTERNALS__.invoke("stack", { data: { type: "rename", name: "안됨", turn } }), folderTurn));
    // 세로가 긴 문서 썸네일(60x120)도 아이콘 영역(48x48)을 벗어나 이름과 겹치지 않아야 한다.
    await stack.waitForFunction(() => {
      const img = document.querySelector('.stack-item[title="alpha.txt"] img');
      return img?.src.startsWith("blob:") && img.complete && img.naturalWidth > 0;
    }, undefined, { timeout: 10000 });
    const layoutMetrics = await stack.evaluate(async (turn) => {
      const c = document.createElement("canvas");
      c.width = 60;
      c.height = 120;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 60, 120);
      const png = c.toDataURL("image/png").split(",")[1];
      dispatchEvent(new CustomEvent("relay:panel-state", { detail: { type: "icon", turn, index: 1, png } }));
      for (let i = 0; i < 40; i++) {
        const img = document.querySelector('.stack-item[title="alpha.txt"] .stack-icon img');
        if (img && img.complete && img.naturalWidth === 60 && img.naturalHeight === 120) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const item = document.querySelector('.stack-item[title="alpha.txt"]');
      const icon = item.querySelector(".stack-icon");
      const img = icon.querySelector("img");
      const name = item.querySelector(".stack-name");
      const ir = icon.getBoundingClientRect();
      const mr = img.getBoundingClientRect();
      const nr = name.getBoundingClientRect();
      return { ir, mr, nr, nw: img.naturalWidth, nh: img.naturalHeight };
    }, folderTurn);
    assert.equal(layoutMetrics.nw, 60);
    assert.equal(layoutMetrics.nh, 120);
    assert(layoutMetrics.mr.height <= 48.5, "portrait thumbnail overflowed icon height: " + layoutMetrics.mr.height);
    assert(layoutMetrics.mr.bottom <= layoutMetrics.ir.bottom + 0.5, "portrait thumbnail escaped icon box");
    assert(layoutMetrics.ir.bottom <= layoutMetrics.nr.top + 0.5, "icon overlapped filename");
    // 상하좌우 크기 조절, 저장·재열기 유지 및 더블클릭 기본 크기 복원
    const bounds0 = JSON.parse(native("stack", "bounds"));
    await stack.evaluate((turn) => window.__TAURI_INTERNALS__.invoke("stack", {
      data: { type: "resize", edge: "se", drag: 1, dx: 140, dy: 100, commit: true, turn },
    }), folderTurn);
    const bounds1 = JSON.parse(native("stack", "bounds"));
    assert(bounds1[2] > bounds0[2] && bounds1[3] > bounds0[3], "se resize did not grow stack");
    await stack.evaluate((turn) => window.__TAURI_INTERNALS__.invoke("stack", {
      data: { type: "resize", edge: "nw", drag: 2, dx: -30, dy: -20, commit: true, turn },
    }), folderTurn);
    const bounds2 = JSON.parse(native("stack", "bounds"));
    assert(bounds2[0] <= bounds1[0] && bounds2[1] <= bounds1[1]);
    assert.equal(bounds2[0] + bounds2[2], bounds1[0] + bounds1[2], "nw resize shifted right edge");
    assert.equal(bounds2[1] + bounds2[3], bounds1[1] + bounds1[3], "nw resize shifted bottom edge");
    await stack.keyboard.press("Escape");
    await wait(() => !visible("stack"), "stack folded before reopen");
    await delay(300);
    await dock.locator('[data-dock-pin][aria-label="내 폴더"]').click({ timeout: 5000 });
    await stack.locator(".stack-head h1").waitFor({ state: "visible", timeout: 4000 });
    await stack.bringToFront();
    const reopened = JSON.parse(native("stack", "bounds"));
    assert(Math.abs(reopened[2] - bounds2[2]) <= 4 && Math.abs(reopened[3] - bounds2[3]) <= 4, "resized stack dimensions not persisted");
    await stack.locator('.stack-resize[data-edge="e"]').dblclick({ timeout: 4000 });
    await wait(() => Math.abs(JSON.parse(native("stack", "bounds"))[2] - bounds0[2]) <= 4, "double-click reset stack size");
    // 하위 폴더 진입 & 뒤로 가기 (P17)
    await stack.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await stack.locator('.stack-item[title="sub-dir"]').click({ timeout: 4000 });
    await stack.locator(".stack-empty").waitFor({ state: "visible", timeout: 4000 });
    assert.equal(await stack.locator(".stack-head h1").textContent(), "sub-dir");
    await stack.locator('button[aria-label="뒤로"]').click({ timeout: 4000 });
    await stack.locator('.stack-item[title="sub-dir"]').waitFor({ state: "visible", timeout: 4000 });
    assert.equal(await stack.locator(".stack-head h1").textContent(), "내 폴더");
    assert.equal(await stack.locator('button[aria-label="뒤로"]').count(), 0);

    // P16: fold (Escape)
    await stack.keyboard.press("Escape");
    await wait(() => !visible("stack"), "stack folded");
    assert.equal(await stack.locator(".dock-stack").count(), 0);

    // P18, P19(group 거부), P20(폴더·앱 분기), P21(메뉴 중 포커스 유지)
    await edit("app", { app: "calculator", into: g2.id });
    await edit("put", { id: folderPin.id, into: g2.id });
    await delay(300);
    await dock.locator('[data-dock-group][aria-label="새 폴더 2"]').click({ timeout: 5000 });
    await stack.locator(".stack-title").waitFor({ state: "visible", timeout: 4000 });
    await stack.bringToFront();
    await stack.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    // P18: 그룹 이름 변경
    const titleInput = stack.locator(".stack-title");
    await titleInput.fill("도구함");
    await titleInput.press("Enter");
    await wait(async () => (await pins()).find((p) => p.id === g2.id)?.name === "도구함", "stack group rename");
    assert.equal(await titleInput.inputValue(), "도구함");
    // P19: 가상 그룹에서 explore 거부
    const groupTurn = await stack.evaluate(() => new Promise((resolve) => {
      addEventListener("relay:panel-state", (e) => { if (e.detail.type === "stack") resolve(e.detail.turn); }, { once: true });
      dispatchEvent(new CustomEvent("relay:panel", { detail: { type: "ready" } }));
    }));
    await assert.rejects(stack.evaluate((turn) => window.__TAURI_INTERNALS__.invoke("stack", { data: { type: "explore", turn } }), groupTurn));
    // P21: 메뉴 중 포커스 유지 (blur에 접히지 않고 닫힌 뒤 포커스 복구)
    await stack.locator(".stack-item").first().click({ button: "right", timeout: 4000 });
    await wait(() => JSON.parse(native("dock", "frame")).menu, "stack popup menu");
    assert(visible("stack"), "stack folded while menu open");
    native("dock", "dismiss");
    await wait(() => !JSON.parse(native("dock", "frame")).menu, "stack menu dismissed");
    assert(visible("stack"), "stack folded after menu dismiss");
    await stack.waitForFunction(() => document.hasFocus(), undefined, { timeout: 4000 });
    // P20: 그룹 내 폴더 열기 -> back -> 그룹 내 앱 열기
    await stack.locator('.stack-item[title="내 폴더"]').click({ timeout: 4000 });
    await stack.locator('.stack-item[title="sub-dir"]').waitFor({ state: "visible", timeout: 4000 });
    await stack.locator('button[aria-label="뒤로"]').click({ timeout: 4000 });
    await stack.locator(".stack-title").waitFor({ state: "visible", timeout: 4000 });
    await stack.locator('.stack-item[title="계산기"]').click({ timeout: 4000 });
    await wait(() => find("/?window=calculator"), "stack open app");
    await wait(() => !visible("stack"), "stack folded after open app");

    // P14: 설정 close — 설정 창만 닫기
    await panel.bringToFront();
    await panel.keyboard.press("Escape");
    await wait(() => !find("/dock-settings"), "panel closed");
    assert(find("/dock") && find("/"));
    console.log("P14-P21 stack, cross-origin rejection and panel close OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--dock-frame")) {
    let restored = false;
    preview.stderr.on("data", (data) => { if (data.toString().includes("dock caption restored")) restored = true; });
    const native = (action) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), "dock", action], { windowsHide: true }).toString();
    const frame = () => JSON.parse(native("frame"));
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock");
    const button = dock.locator('[data-dock-item="settings"]').first();
    await dock.bringToFront();
    const states = [frame()];
    await button.hover({ timeout: 4000 });
    await dock.mouse.down();
    states.push(frame());
    await dock.mouse.up();
    await wait(() => find("/?window=settings"), "settings click");
    states.push(frame());
    await dock.bringToFront();
    await dock.locator('[aria-label^="Relay 메뉴"]').first().click({ button: "right", timeout: 4000 });
    await wait(() => frame().menu, "native popup");
    states.push(frame());
    native("dismiss");
    await wait(() => !frame().menu, "native popup dismissed");
    await panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("panel", { action: "set", data: { change: { alwaysOnTop: false } } }));
    states.push(frame());
    console.log("caption at rest, mouse down, click, right-click menu, topmost change", states.map(s => s.caption));
    assert(states.every(s => !s.caption));
    assert(states.every(s => s.direct), "dock backing bitmap restored");
    assert.equal(restored, false);
    assert.deepEqual(errors, []);
    await browser.close();
    return;
  }
  if (displays) {
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock");
    const native = (action) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), "dock", action], { windowsHide: true }).toString();
    const bounds = () => JSON.parse(native("bounds"));
    const adjust = (action, change) => panel.evaluate(({ action, change }) =>
      window.__TAURI_INTERNALS__.invoke("panel", { action, data: { change } }), { action, change });
    const plug = async (on, signal) => {
      await writeFile(join(data, "test-display"), on ? "on" : "off");
      native(signal);
      await panel.waitForFunction((on) => window.lastDisplays?.some((d) => d.id === 77) === on, on, { timeout: 5000 });
    };
    await panel.evaluate(() => addEventListener("relay:panel-state", (e) => { window.lastDisplays = e.detail.displays; }));
    const legacy = await adjust("ready");
    assert.equal(legacy.settings.displayId, legacy.displays[0].id);
    assert(legacy.settings.displayId >= 64 && Number.isSafeInteger(legacy.settings.displayId));
    assert.equal(JSON.parse(await readFile(join(data, "preview-windows.json"), "utf8")).dock.displayId, legacy.settings.displayId);
    await adjust("set", { displayId: null });
    await adjust("reset");
    await delay(400);
    const home = bounds();
    await plug(true, "display-change");
    assert.deepEqual(bounds(), home);
    const second = [100, 402, 900, 148];
    await adjust("set", { displayId: 77 });
    assert.deepEqual(bounds(), second);
    await plug(false, "display-change");
    await wait(() => JSON.stringify(bounds()) === JSON.stringify(home), "primary display");
    assert.equal((await adjust("ready")).settings.displayId, 77);
    await plug(true, "resume");
    await wait(() => JSON.stringify(bounds()) === JSON.stringify(second), "restored display");
    await adjust("set", { side: "right", gap: 20 });
    assert.deepEqual(bounds(), [688, 50, 312, 500]);
    const reset = await adjust("reset");
    assert.equal(reset.settings.displayId, 77);
    assert.deepEqual(bounds(), second);
    // 화면 폭에 잘리지 않도록 앱 9개만 남겨 실제 재배치 폭을 확인한다.
    await adjust("set", { hidden: ["notes", "sessions", "activity", "office", "messenger", "bots", "inventory", "git", "sketch"], align: "start" });
    assert.deepEqual(bounds(), [100, 402, 780, 148]);
    const edit = (action, data) => panel.evaluate(({ action, data }) =>
      window.__TAURI_INTERNALS__.invoke("panel", { action, data }), { action, data });
    await edit("group", {});
    const group = (await adjust("ready")).pins[0].id;
    await wait(() => bounds()[2] === 855, "group and separator width");
    await edit("app", { app: "viewer", into: group });
    await wait(() => bounds()[2] === 795, "grouped app removed from width");
    await edit("remove", { id: group });
    await wait(() => bounds()[2] === 780, "group removed from width");
    await adjust("reset");
    await adjust("set", { displayId: null });
    assert.deepEqual(bounds(), home);
    await delay(500);
    const icon = await dock.locator('[data-dock-item="notes"]').first().boundingBox();
    assert(icon);
    const ratio = await dock.evaluate(() => devicePixelRatio);
    const center = [icon.x + icon.width / 2, icon.y + icon.height / 2].map((n) => Math.round(n * ratio));
    execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/hit-test.ts", ...[preview.pid, home[0], home[1], ...center].map(String)],
      { windowsHide: true, stdio: "inherit" });
    console.log("monitor ID migration, unplug, resume, side, reset, hidden apps, groups and primary selection OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--recover-dock")) {
    const mode = (mode) => panel.evaluate((mode) =>
      window.__TAURI_INTERNALS__.invoke("panel", { action: "mode", data: { mode } }), mode);
    const visible = (label) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), label, "visible"],
      { windowsHide: true }).toString().trim() === "1";
    const savedDesktop = async () => JSON.parse(await readFile(join(data, "preview-windows.json"), "utf8")).integrated;
    const ready = () => dock.waitForFunction(() =>
      document.documentElement.dataset.previewReady === "dock" && !!document.querySelector("nav.dock"),
      undefined, { timeout: 15000 });
    await ready();
    await mode("desktop");
    await main.evaluate(() => { window.retainedEditor = "draft"; });
    const cdp = await dock.context().newCDPSession(dock);
    await cdp.send("Network.setBypassServiceWorker", { bypass: true });
    await dock.route(base + "/dock", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "old" }));
    await dock.reload({ waitUntil: "domcontentloaded" });
    await assert.rejects(mode("dock"));
    assert(visible("main") && !visible("dock"));
    assert(await savedDesktop());
    await main.locator("[data-dock-notice]").waitFor({ timeout: 3000 });
    await dock.unroute(base + "/dock");
    await dock.route(base + "/dock", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "waiting" }));
    const start = Date.now();
    await assert.rejects(mode("dock"));
    assert(Date.now() - start >= 9900);
    await dock.unroute(base + "/dock");
    await dock.reload();
    await ready();
    assert(visible("main") && !visible("dock"));
    assert(await savedDesktop());
    console.log("10s timeout and late dock ready preserved desktop OK");
    await mode("dock");
    await ready();
    assert(visible("dock") && !visible("main"));
    console.log("unsupported dock preserved desktop and manual retry OK");
    for (let i = 1; i <= 4; i++) {
      const crashed = once(cdp, "Inspector.targetCrashed", { signal: AbortSignal.timeout(6000) });
      await cdp.send("Inspector.enable");
      void cdp.send("Page.crash").catch(() => {});
      await crashed;
      if (i <= 3) {
        await wait(async () => {
          try {
            const { result } = await cdp.send("Runtime.evaluate", {
              expression: "document.documentElement.dataset.previewReady==='dock' && !!document.querySelector('nav.dock')",
            });
            return result.value === true;
          } catch { return false; }
        }, "dock renderer restored");
        assert(visible("dock") && !visible("main"));
        console.log("dock renderer recovered", i);
      }
    }
    await wait(() => visible("main") && !visible("dock"), "desktop fallback");
    await panel.evaluate(() => window.__TAURI_INTERNALS__.invoke("panel", { action: "set", data: { change: { size: 50 } } }));
    assert.equal(await savedDesktop(), false);
    assert.equal(await main.evaluate(() => window.retainedEditor), "draft");
    await main.locator("[data-dock-notice]").waitFor({ timeout: 3000 });
    assert.equal(await main.evaluate(() => document.documentElement.dataset.desktopShell), "desktop");
    console.log("fourth crash returned to desktop, kept draft and saved dock mode OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--links")) {
    const external = [];
    preview.stderr.on("data", (chunk) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        const match = /^preview external: (.+)$/.exec(line.trim());
        if (match) external.push(match[1]);
      }
    });
    const mode = (value) =>
      panel.evaluate((mode) => window.__TAURI_INTERNALS__.invoke("panel", { action: "mode", data: { mode } }), value);
    const visible = (label) =>
      execFileSync(
        resolve("node_modules/bun/bin/bun.exe"),
        ["desktop-tauri/close-window.ts", String(preview.pid), label, "visible"],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      )
        .toString()
        .trim() === "1";
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock", undefined, {
      timeout: 6000,
    });
    await mode("desktop");
    await wait(() => visible("main"), "main visible");
    // E26: notes 팝아웃 창에서 사용자 클릭으로 연 외부 HTTP(S)만 위임하고 비사용자·하위 프레임·로컬·비HTTP 요청은 차단한다.
    const countBefore = pages().length;
    await notes.evaluate((port) => {
      const box = document.createElement("div");
      box.id = "trial-links";
      box.style.cssText = "position:fixed;left:8px;top:8px;z-index:99999;display:flex;gap:4px";
      const make = (id, url) => {
        const a = document.createElement("a");
        a.id = id;
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = id;
        return a;
      };
      box.append(
        make("ext-https", "https://example.com/docs"),
        make("ext-local", `http://127.0.0.1:${port}/`),
        make("ext-localhost", `http://localhost:${port}/youtube/player?v=dQw4w9WgXcQ`),
        make("ext-file", "file:///C:/Windows/win.ini"),
      );
      document.body.append(box);
      const sub = document.createElement("iframe");
      sub.id = "trial-subframe";
      sub.style.cssText = "position:fixed;left:8px;top:60px;z-index:99999;width:120px;height:40px";
      sub.srcdoc =
        '<a id="sub-ext" href="https://example.com/sub" target="_blank" rel="noopener noreferrer">sub</a>';
      document.body.append(sub);
    }, http);
    await notes.frameLocator("#trial-subframe").locator("#sub-ext").click();
    await notes.locator("#ext-local").click();
    await notes.locator("#ext-localhost").click();
    await notes.locator("#ext-file").click();
    await delay(250);
    assert.equal(external.length, 0);
    await notes.locator("#ext-https").click();
    await wait(() => external.length === 1, "notes external https");
    assert.deepEqual(external, ["https"]);
    assert.equal(pages().length, countBefore);
    // W02: YouTube 통합 창에서 localhost 플레이어 문서만 허용하고, 프레임 권한·비문서 fetch·타 창 접근은 차단한다.
    await main.locator('.dock-item[aria-label="YouTube"]').click();
    const address = main.locator("#youtube-address");
    await address.waitFor({ state: "visible", timeout: 5000 });
    await address.fill("dQw4w9WgXcQ");
    await address.press("Enter");
    const playerSrc = `http://localhost:${http}/youtube/player?v=dQw4w9WgXcQ`;
    const playerFrame = await wait(
      () => main.frames().find((frame) => frame.url() === playerSrc),
      "youtube player frame",
    );
    const embedSrc = await playerFrame.locator("iframe").getAttribute("src", { timeout: 5000 });
    assert.match(embedSrc ?? "", /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/);
    const framePrivileges = await playerFrame.evaluate(async () => {
      const denied = async (cmd, args) => {
        if (!window.__TAURI_INTERNALS__) return true;
        try {
          await window.__TAURI_INTERNALS__.invoke(cmd, args);
          return false;
        } catch {
          return true;
        }
      };
      return {
        preview: "relayPreview" in window,
        openAppDenied: await denied("open_app", { id: "notes" }),
        showPortDenied: await denied("show_port", {}),
        manageDenied: await denied("manage_server", { action: "status" }),
      };
    });
    assert.deepEqual(framePrivileges, {
      preview: false,
      openAppDenied: true,
      showPortDenied: true,
      manageDenied: true,
    });
    // localhost의 다른 경로 문서와 fetch 요청은 모두 차단된다.
    const apiBlocked = await playerFrame.evaluate(() =>
      fetch("/api/v1/health").then(
        (r) => r.status === 403,
        () => true,
      ),
    );
    assert.equal(apiBlocked, true);
    const apiSrc = `http://localhost:${http}/api/v1/health`;
    await main.evaluate((src) => {
      const iframe = document.createElement("iframe");
      iframe.id = "trial-api-blocked";
      iframe.src = src;
      document.body.append(iframe);
    }, apiSrc);
    const blockedApiFrame = await wait(
      () => main.frames().find((frame) => frame.url() === apiSrc),
      "blocked main api frame",
    );
    await wait(async () => (await blockedApiFrame.evaluate(() => document.readyState)) === "complete", "api ready");
    assert.equal(await blockedApiFrame.evaluate(() => document.body?.innerText.trim() ?? ""), "");
    // notes 창에서는 localhost 플레이어 문서도 차단한다.
    await notes.evaluate((src) => {
      const iframe = document.createElement("iframe");
      iframe.id = "trial-yt-blocked";
      iframe.src = src;
      document.body.append(iframe);
    }, playerSrc);
    const blockedFrame = await wait(
      () => notes.frames().find((frame) => frame.url() === playerSrc),
      "blocked notes player frame",
    );
    await wait(async () => (await blockedFrame.evaluate(() => document.readyState)) === "complete", "blocked ready");
    assert.equal(await blockedFrame.locator("iframe").count(), 0);
    // YouTube 창 상단 외부 열기 버튼 클릭은 기본 브라우저 위임으로 이어진다.
    await main.locator(".browser-external").click();
    await wait(() => external.length === 2, "youtube external https");
    assert.deepEqual(external, ["https", "https"]);
    // E08: 본 창에 미저장 편집이나 보류 작업이 있으면 독바 모드 전환을 취소하고 통합 화면을 유지한다.
    await main.evaluate(() => {
      window.__trialHold = (event) => event.preventDefault();
      addEventListener("relay:preview-freeze", window.__trialHold);
    });
    await assert.rejects(mode("dock"));
    assert.equal(visible("main"), true);
    await main.evaluate(() => {
      removeEventListener("relay:preview-freeze", window.__trialHold);
      delete window.__trialHold;
    });
    // I12: 서버 설정의 Relay 열기는 독바 모드에서는 본 창을 띄우지 않고 독바만 유지하며, 통합 모드에서는 본 창을 표시한다.
    await mode("dock");
    await wait(() => !visible("main"), "main hidden in dock mode");
    await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("show_port", {}));
    const portPage = await wait(
      () => pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
      "port settings",
    );
    await portPage.evaluate(() => {
      void window.__TAURI_INTERNALS__.invoke("manage_server", { action: "main" });
    });
    await wait(() => portPage.isClosed(), "port closed from dock mode");
    await delay(200);
    assert.equal(visible("main"), false);
    assert.equal(visible("dock"), true);
    await mode("desktop");
    await wait(() => visible("main"), "main restored in desktop mode");
    console.log("external links, youtube wrapper isolation and mode-aware open-main OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--caption")) {
    const native = (title, action = "caption") => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(preview.pid), title, action], { windowsHide: true });
    await notes.locator("[data-popout-titlebar]").waitFor({ timeout: 5000 });
    const title = await notes.title();
    const state = () => JSON.parse(native(title));
    assert(state().extra < 20, "native title bar still visible: " + state().extra);
    const singleCaption = async (page = notes, action = "caption") => {
      const frame = JSON.parse(native(await page.title(), action));
      assert.equal(frame.caption, false, "Windows caption under web controls: " + JSON.stringify(frame));
      assert.equal(frame.direct, false, "transparent window needs a redirection bitmap: " + await page.title());
      assert(frame.resizable);
      assert.equal(await page.locator(".relay-caption button").count(), 3);
    };
    for (const id of ["blueprint", "settings"]) {
      assert.equal(await main.evaluate((id) => window.relayPreview.open(id), id), "opened");
      await wait(() => find("/?window=" + id), id);
    }
    for (const page of [main, notes, chat, find("/?window=blueprint"), find("/?window=settings")]) {
      await page.bringToFront();
      await page.locator(".relay-caption").waitFor({ timeout: 4000 });
      await page.locator(".menubar, [data-popout-titlebar]").first().waitFor({ timeout: 5000 });
      const check = await page.evaluate(() => {
        const bar = document.querySelector(".menubar, [data-popout-titlebar]");
        const buttons = document.querySelector(".relay-caption").getBoundingClientRect();
        const overlap = [...bar.querySelectorAll("button")].some((b) => {
          const r = b.getBoundingClientRect();
          return r.right > buttons.left && r.top < buttons.bottom && r.width && getComputedStyle(b).visibility !== "hidden";
        });
        const center = (r) => r.top + r.height / 2;
        const tools = bar.querySelector(".notes-tools button") ?? bar;
        const offset = center(buttons) - center(tools.getBoundingClientRect());
        return [document.documentElement.dataset.titlebar, bar.getBoundingClientRect().top, overlap, offset];
      });
      assert.deepEqual(check.slice(0, 3), ["tauri", 0, false], await page.title() + " " + JSON.stringify(check));
      assert(Math.abs(check[3]) <= 1, await page.title() + " caption offset " + check[3]);
    }
    assert.equal(await dock.locator(".relay-caption").count(), 0);
    // 설정을 닫고 채팅으로 돌아와도 크기를 바꾸지 않고 웹 제목 표시줄만 남아야 한다.
    const settings = find("/?window=settings");
    await singleCaption(settings, "repaint");
    await settings.locator(".relay-caption [aria-label='닫기']").click({ timeout: 3000 });
    await wait(() => settings.isClosed(), "settings close");
    await singleCaption(chat, "repaint");
    const hint = async (page, selector, label) => {
      await page.bringToFront();
      const button = page.locator(selector);
      assert.equal(await button.getAttribute("title", { timeout: 4000 }), null);
      await button.hover({ timeout: 4000 });
      const tip = page.locator('[data-slot="tooltip-content"]');
      await tip.waitFor({ state: "visible", timeout: 4000 });
      assert.equal(await tip.getAttribute("role"), "tooltip");
      assert.equal(await tip.textContent(), label);
      assert.equal(await button.getAttribute("aria-describedby"), await tip.getAttribute("id"));
      assert(await tip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0;
      }));
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden", timeout: 2500 });
    };
    await hint(notes, '.notes-tools [aria-label="새 메모"]', "새 메모");
    assert.equal(await main.evaluate(() => window.relayPreview.open("calculator")), "opened");
    const calc = await wait(() => find("/?window=calculator"), "calculator tooltip");
    await hint(calc, '.calc-history-toggle', "기록 보기");
    await hint(calc, '.relay-caption [aria-label="닫기"]', "닫기");
    for (const page of [main, calc]) {
      const title = page.locator(".menubar, [data-popout-titlebar]").first();
      assert.equal(await title.evaluate(el => getComputedStyle(el).getPropertyValue("app-region")), "no-drag");
      for (const label of ["최소화", "최대화", "닫기"]) {
        const button = page.locator(`.relay-caption [aria-label="${label}"]`);
        await button.hover({ timeout: 4000 });
        await delay(220);
        assert(await button.evaluate(el => {
          const style = getComputedStyle(el);
          return el.matches(":hover") && style.getPropertyValue("app-region") === "no-drag"
            && style.backgroundColor !== "rgba(0, 0, 0, 0)"
            && (matchMedia("(prefers-reduced-motion: reduce)").matches || parseFloat(style.transitionDuration) > 0);
        }));
        if (label === "닫기") assert.equal(await button.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(196, 43, 28)");
      }
    }
    console.log("notes and calculator shadcn tooltips, viewport bounds and Escape OK");
    await main.bringToFront();
    await main.locator(".menubar-mark").click({ timeout: 4000 });
    await main.getByRole("menu").first().waitFor({ timeout: 3000 });
    await main.keyboard.press("Escape");
    await notes.bringToFront();
    await notes.locator(".relay-caption [aria-label='최대화']").click({ timeout: 3000 });
    await wait(() => state().max, "maximize");
    await notes.locator(".relay-caption [aria-label='이전 크기로 복원']").waitFor({ timeout: 3000 });
    await singleCaption();
    await notes.locator("[data-popout-titlebar] .window-title").dblclick({ timeout: 3000 });
    await wait(() => !state().max, "double click restore");
    await singleCaption(notes, "repaint");
    await notes.locator(".relay-caption [aria-label='최소화']").click({ timeout: 3000 });
    await wait(() => state().min, "minimize");
    native(title, "unminimize");
    await singleCaption();
    await notes.locator(".relay-caption [aria-label='닫기']").click({ timeout: 3000 });
    await wait(() => notes.isClosed(), "caption close");
    // 세션을 고르면 화면이 창의 주소를 바꾼다. 그 자리에서도, 거기서 새로 고친 뒤에도 창 조작이 먹어야 한다.
    execFileSync(cli, ["record", "--provider", "openai", "--agent", "codex", "--session-id", "caption-trial",
      "--session-name", "caption trial", "--summary", "trial", "--data-dir", data], { env, windowsHide: true, stdio: "ignore" });
    assert.equal(await main.evaluate(() => window.relayPreview.open("sessions")), "opened");
    const sessions = await wait(() => find("/?window=sessions"), "sessions");
    const caption = (label) => sessions.locator(`.relay-caption [aria-label='${label}']`).click({ timeout: 3000 });
    const framed = () => JSON.parse(native("세션"));
    await sessions.getByText("caption trial").first().click({ timeout: 8000 });
    await sessions.waitForURL((url) => url.pathname.startsWith("/sessions/"), { timeout: 4000 });
    await caption("최대화");
    await wait(() => framed().max, "maximize on a selected session");
    await caption("이전 크기로 복원");
    await wait(() => !framed().max, "restore on a selected session");
    await sessions.reload({ timeout: 8000 });
    assert(new URL(sessions.url()).pathname.startsWith("/sessions/"));
    await sessions.waitForFunction(() => document.documentElement.dataset.titlebar === "tauri", undefined, { timeout: 5000 });
    await caption("닫기");
    await wait(() => sessions.isClosed(), "caption close on a selected session");
    console.log("caption on a selected session, reload and close OK");
    assert.deepEqual(errors, []);
    console.log("single titlebar, menu, maximize, double click restore, minimize and close OK");
    await browser.close();
    return;
  }
  // 아크릴이 단색이 되는 PC에서도 WebView가 창 뒤를 가리지 않아야 한다.
  if (process.argv.includes("--desktop-glass")) {
    const read = (page) => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {}));
    const checkClear = async (page) => {
      await page.waitForFunction(() => document.documentElement.hasAttribute("data-clear-glass")
        || !!document.querySelector(".desktop-glass"), undefined, { timeout: 8000 });
      assert.equal(await page.locator(".desktop-glass").count(), 0, "desktop wallpaper must not cover the live window");
      const state = await read(page);
      assert(state.clear && !state.persistent && !state.glass);
      await page.waitForFunction(() => {
        const root = document.documentElement, wallpaper = document.querySelector(".wallpaper");
        return root.dataset.nativeGlass === "1" && !root.hasAttribute("data-system-active")
          && !root.hasAttribute("data-app-glass") && (!wallpaper || getComputedStyle(wallpaper).visibility === "hidden")
          && [root, document.body].every(el => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)");
      }, undefined, { timeout: 5000 });
    };
    for (const page of [notes, chat, panel]) await checkClear(page);
    assert.equal((await read(main)).clear, false);
    await assert.rejects(dock.evaluate(() => window.__TAURI_INTERNALS__.invoke("backdrop", {})));
    // WebView가 실제로 출력하는 알파를 확인한다. 본문(88%)은 제목 표시줄과 사이드바(72%)보다 짙다.
    await chat.locator(".chat-sidebar").waitFor({ state: "visible" });
    await chat.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished)));
    const shot = await chat.screenshot({ omitBackground: true, scale: "css" });
    const alpha = await chat.evaluate(async data => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: "image/png" }));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      return ["[data-popout-titlebar]", ".chat-sidebar", ".chat-main"].map(selector => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        const pixels = ctx.getImageData(x + 4, y + 4, width - 8, height - 8).data;
        let sum = 0;
        for (let i = 3; i < pixels.length; i += 4) sum += pixels[i];
        return sum * 4 / pixels.length / 255;
      });
    }, shot.toString("base64"));
    console.log("Mean alpha (title, sidebar, conversation)", alpha);
    assert(alpha[0] > 0.65 && alpha[0] < 0.85 && alpha[1] > 0.65 && alpha[1] < 0.85 && alpha[2] > 0.86);
    await main.evaluate(() => window.relayPreview.open("settings"));
    const settings = await wait(() => find("/?window=settings"), "glass settings");
    await settings.getByText("흐림 없이").waitFor({ timeout: 8000 });
    await settings.locator("#glass-system").check();
    await chat.waitForFunction(() => document.documentElement.hasAttribute("data-system-glass"));
    await checkClear(chat);
    await settings.locator("#glass-wallpaper").check();
    await chat.waitForFunction(() => getComputedStyle(document.querySelector(".wallpaper")).visibility === "visible");
    await settings.locator("#glass-default").check();
    await checkClear(chat);
    assert.deepEqual(errors, []);
    console.log("Transparent fallback and explicit Relay wallpaper OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--glass-modes")) {
    const read = page => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("appearance", {}));
    await main.evaluate(() => localStorage.setItem("relay-app-glass", "on"));
    await main.evaluate(() => window.relayPreview.open("settings"));
    const settings = await wait(() => find("/?window=settings"), "glass settings");
    assert(await settings.locator("#glass-system").isChecked({ timeout: 6000 }));
    await settings.locator("#glass-default").check();
    await settings.locator("#glass-system").check({ timeout: 6000 });
    for (const page of [settings, chat, notes, panel]) {
      await page.waitForFunction(() => document.documentElement.hasAttribute("data-system-glass"), undefined, { timeout: 5000 });
      const state = await read(page);
      assert(state.glass);
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-app-glass")
        && (!document.querySelector(".wallpaper") || getComputedStyle(document.querySelector(".wallpaper")).visibility === "hidden"),
        undefined, { timeout: 5000 });
    }
    await settings.locator("#glass-wallpaper").check();
    for (const page of [settings, chat, notes, panel]) {
      await page.waitForFunction(() => document.documentElement.hasAttribute("data-app-glass"), undefined, { timeout: 5000 });
    }
    await chat.waitForFunction(() => getComputedStyle(document.querySelector(".wallpaper")).visibility === "visible");
    assert(await chat.locator(".chat-main").evaluate(el => getComputedStyle(el).backdropFilter.includes("blur")));
    await settings.locator("#glass-default").check();
    await notes.waitForFunction(() => getComputedStyle(document.querySelector(".wallpaper")).visibility === "hidden", undefined, { timeout: 5000 });
    assert.equal((await read(notes)).persistent, true);
    console.log("Windows backdrop, Relay wallpaper and original acrylic restored OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--appearance")) {
    const read = (page, args = {}) =>
      page.evaluate((args) => window.__TAURI_INTERNALS__.invoke("appearance", args), args);
    await assert.rejects(read(dock));
    await assert.rejects(read(main, { color: "#123", dark: true }));
    assert.equal((await read(main)).glass, false);
    for (const page of [notes, panel]) {
      await page.waitForFunction(() => document.documentElement.dataset.nativeGlass === "1", undefined, {
        timeout: 5000,
      });
      assert.equal((await read(page)).glass, true);
      assert.equal((await read(page)).persistent, true);
    }
    const chrome = () => notes.locator("[data-popout-titlebar]").evaluate(el => getComputedStyle(el).backgroundColor);
    // 숨김 데스크톱에서는 웹 포커스를 직접 전환한다. HWND 전환은 --caption에서 검사한다.
    const focus = await notes.context().newCDPSession(notes);
    await main.evaluate(() => window.relayPreview.open("notes"));
    await focus.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await notes.waitForFunction(() => document.querySelector("[data-popout][data-focused]"), undefined, { timeout: 4000 });
    await delay(300);
    const active = await chrome();
    assert.match(active, /^rgba\(.+, 0\.\d+\)$/, "opaque title bar");
    await main.evaluate(() => window.relayPreview.open("chat"));
    await focus.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    await notes.waitForFunction(() => document.querySelector("[data-popout]:not([data-focused])"), undefined, { timeout: 4000 });
    await delay(300);
    assert.equal(await chrome(), active);
    assert.equal((await read(notes)).persistent, true);
    await focus.detach();
    console.log("notes active and inactive glass", active);
    for (const dark of [false, true]) {
      for (const page of [main, notes, panel]) {
        await page.evaluate((dark) => {
          document.documentElement.classList.toggle("dark", dark);
          const meta = document.querySelector('meta[name="theme-color"]');
          if (meta) meta.content = dark ? "#102030" : "rgb(187, 204, 221)";
        }, dark);
        await page.waitForFunction(
          async (dark) => {
            const state = await window.__TAURI_INTERNALS__.invoke("appearance", {});
            return (
              state.dark === dark &&
              state.text === (dark ? 0xf7f5f5 : 0x1f1d1d) &&
              (state.glass || state.caption === (dark ? 0x302010 : 0xddccbb))
            );
          },
          dark,
          { timeout: 4000 },
        );
      }
    }
    for (const label of ["app-notes", "app-chat", "dock", "panel"]) {
      checkErase(label);
    }
    console.log("native background erase, acrylic scope, dark mode, caption and text colors OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--folder")) {
    const folder = join(dir, "gallery");
    await mkdir(join(folder, "하위"), { recursive: true });
    const names = [
      ".hidden",
      "~$test",
      "Thumbs.db",
      "desktop.ini",
      ...Array.from({ length: 300 }, (_, n) => "파일" + (n + 1) + ".txt"),
    ];
    await Promise.all(names.map((name) => writeFile(join(folder, name), "")));
    const target = dock.locator('[data-dock-item="notes"]').first();
    await target.waitFor({ state: "visible" });
    await drop(dock, await target.boundingBox(), { items: [], files: [folder] });
    await dock.locator('[data-dock-pin][aria-label="gallery"]').click({ timeout: 4500 });
    const stack = await wait(() => find("/dock-stack"), "folder");
    await stack.bringToFront();
    await stack.locator(".stack-more").waitFor({ timeout: 4000 });
    const titles = await stack.locator(".stack-item").evaluateAll((nodes) => nodes.map((n) => n.title));
    assert.equal(titles.length, 300);
    assert.deepEqual(titles.slice(0, 3), ["하위", "파일1.txt", "파일2.txt"]);
    assert.match(await stack.locator(".stack-more").textContent(), /^1개/);
    await assert.rejects(
      stack.evaluate(() => window.__TAURI_INTERNALS__.invoke("stack", { data: { type: "open", index: 0, turn: 0 } })),
    );
    await stack.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await stack.locator(".stack-item").first().click({ timeout: 4000 });
    await stack.locator(".stack-empty").waitFor({ timeout: 4000 });
    console.log("301 visible entries, filter, Korean numerical order, stale request and navigation OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--icons")) {
    const file = join(dir, "sample.png");
    await copyFile("src/web/public/icons/mobile/app-192.png", file);
    const dst = dock.locator('[data-dock-item="notes"]').first();
    await dst.waitFor({ state: "visible" });
    await drop(dock, await dst.boundingBox(), { items: [], files: [file] });
    const image = async (page, selector) =>
      page.waitForFunction(
        (selector) => {
          const img = document.querySelector(selector);
          return img?.src.startsWith("blob:") && img.complete && img.naturalWidth > 0;
        },
        selector,
        { timeout: 14500 },
      );
    await image(dock, '[data-dock-pin][aria-label="sample.png"] img');
    console.log("Windows shell image decoded in dock");
    const pin = await dock.locator("[data-dock-pin]").first().getAttribute("data-dock-item");
    await dock.evaluate(
      (pin) => window.__TAURI_INTERNALS__.invoke("dock", { action: "into", data: { pin, group: "new" }, scale: 1 }),
      pin,
    );
    await dock.locator("[data-dock-group]").first().click({ timeout: 4000 });
    const stack = await wait(() => find("/dock-stack"), "folder");
    await image(stack, '.stack-item[title="sample.png"] img');
    console.log("new group and lazy icon decoded in stack");
    await browser.close();
    return;
  }
  if (process.argv.includes("--inbox")) {
    const observe = async (page) => {
      await page.waitForFunction(() => document.documentElement.dataset.inboxReady === "1", undefined, {
        timeout: 5000,
      });
      await page.evaluate(() => {
        window.received = [];
        addEventListener("relay:open-inbox", (e) => window.received.push(e.detail.id));
      });
    };
    const send = (page, items) =>
      page.evaluate((items) => window.__TAURI_INTERNALS__.invoke("inbox", { items }), items);
    const mode = (mode) =>
      panel.evaluate((mode) => window.__TAURI_INTERNALS__.invoke("panel", { action: "mode", data: { mode } }), mode);
    await observe(main);
    await send(main, []);
    await assert.rejects(send(notes, []));
    await mode("desktop");
    const first = [
      { id: "read", read: true },
      { id: "one", title: "완료", body: "첫 번째" },
    ];
    await Promise.all([send(main, first), send(dock, first)]);
    await main.waitForFunction(() => window.received.length, undefined, { timeout: 4000 });
    await mode("dock");
    await main.evaluate(() => window.relayPreview.open("blueprint"));
    const blueprint = await wait(() => find("/?window=blueprint"), "inbox listener");
    await observe(blueprint);
    const next = [...first, { id: "two", title: "완료", body: "두 번째" }];
    await Promise.all([send(dock, next), send(main, next)]);
    await blueprint.waitForFunction(() => window.received.length, undefined, { timeout: 4000 });
    assert.deepEqual(await main.evaluate(() => window.received), ["one"]);
    assert.deepEqual(await blueprint.evaluate(() => window.received), ["two"]);
    console.log("simulated tray click, duplicate suppression and per-mode inbox delivery OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--pins") || process.argv.includes("--drop-limits")) {
    await panel.waitForFunction(() => document.documentElement.dataset.previewReady === "panel");
    const edit = (action, data = {}) =>
      panel.evaluate(({ action, data }) => window.__TAURI_INTERNALS__.invoke("panel", { action, data }), {
        action,
        data,
      });
    const pins = async () => (await edit("ready")).pins;
    if (process.argv.includes("--drop-limits")) {
      const send = async (name, payload) => {
        const item = dock.locator('[data-dock-group][aria-label="' + name + '"]');
        await item.waitFor({ state: "visible", timeout: 5000 });
        await delay(600);
        const rect = await item.boundingBox();
        const count = (await items(name)).length;
        await drop(dock, { x: rect.x + rect.width / 2 - 10, y: rect.y + rect.height / 2 - 10 }, payload);
        // CDP finishes dispatch before WebView2 commits the drop and publishes the updated list.
        await wait(async () => (await items(name)).length > count, "group drop " + name + " after " + count);
      };
      const items = async (name) => (await pins()).find((p) => p.name === name).items;
      await edit("group");
      const first = "새 폴더";
      const second = "새 폴더 2";
      const files = Array.from({ length: 31 }, (_, i) => join(dir, "sample-" + i + ".txt"));
      await Promise.all(files.map((file) => writeFile(file, "fixture")));
      const urls = (n) => [{ mimeType: "text/uri-list", data: Array.from({ length: n }, (_, i) => "https://item" + i + ".example.test/").join("\r\n") }];
      await send(first, { files: files.slice(0, 30), items: [] });
      const original = await items(first);
      assert.equal(original.length, 30);
      const reversed = [...files.slice(1)].reverse().concat(join(dir, "overflow.txt"));
      await writeFile(reversed[30], "overflow");
      await send(first, { files: reversed, items: urls(1) });
      const changed = await items(first);
      assert.equal(changed.length, 31);
      assert.equal(changed.filter((p) => p.name === "sample-30.txt").length, 1);
      assert.equal(changed.filter((p) => original.some((o) => o.id === p.id)).length, 30);
      assert.equal(changed[0].name, "sample-0.txt");
      console.log("30/31 files, stable IDs and file priority OK");
      await edit("group");
      await send(second, { items: urls(10) });
      assert.equal((await items(second)).length, 10);
      await send(second, { items: urls(11) });
      const links = await items(second);
      assert.equal(links.length, 20);
      for (const [i, pin] of links.entries()) {
        const shortcut = await readFile(join(data, "dock-links", pin.id + ".url"), "utf8");
        assert.equal(shortcut, "[InternetShortcut]\r\nURL=https://item" + i % 10 + ".example.test/\r\n");
      }
      console.log("10/11 URI list and managed shortcuts OK");
      const folder = join(dir, "folder-target");
      const shortcut = join(dir, "folder.lnk");
      await mkdir(folder);
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TRIAL_LINK);$s.TargetPath=$env:TRIAL_FOLDER;$s.Save()"],
        { env: { ...env, TRIAL_LINK: shortcut, TRIAL_FOLDER: folder }, windowsHide: true });
      await send(second, { files: [files[0], files[0].toUpperCase(), shortcut], items: [] });
      const final = await items(second);
      assert.equal(final.length, 22);
      assert.equal(final.filter((p) => p.name.toLowerCase() === "sample-0.txt").length, 1);
      assert(final.some((p) => p.kind === "folder" && p.name === "folder-target"));
      assert.equal((await items(first)).length, 31);
      assert.equal((await pins()).length, 2);
      console.log("case-insensitive path within group, cross-group reuse and folder shortcut OK");
      await browser.close();
      return;
    }
    const source = join(dir, "original.url");
    const content = "[InternetShortcut]\r\nURL=https://example.test/\r\n";
    if (!previous) {
      await writeFile(source, content);
      const folder = join(dir, "PC-folder"), shortcut = join(dir, "editor.lnk");
      await mkdir(folder);
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TRIAL_LINK);$s.TargetPath=$env:TRIAL_TARGET;$s.Save()"],
        { env: { ...env, TRIAL_LINK: shortcut, TRIAL_TARGET: source }, windowsHide: true });
      const dockAction = (action, data) => dock.evaluate(({ action, data }) =>
        window.__TAURI_INTERNALS__.invoke("dock", { action, data, scale: devicePixelRatio }), { action, data });
      await edit("set", { change: { magnify: 100, fullEdge: true } });
      assert.equal((await edit("ready")).settings.fullEdge, true);
      const notesButton = dock.locator('[data-dock-item="notes"]');
      await notesButton.waitFor({ state: "visible" });
      await drop(dock, await notesButton.boundingBox(), { items: [], files: [shortcut, folder] });
      await wait(async () => (await pins()).length === 2, "Windows shortcut and directory");
      const [editor, directory] = await pins();
      assert.equal(editor.name, "editor");
      assert.equal(directory.kind, "folder");
      assert.equal(directory.name, "PC-folder");
      await dockAction("into", { pin: editor.id, group: "new", target: { pin: directory.id } });
      const inner = (await pins())[0];
      assert.deepEqual(inner.items.map((p) => p.name), ["PC-folder", "editor"]);
      await dockAction("into", { app: "chat", group: "new", target: { app: "notes" } });
      const outer = (await pins())[1];
      await dockAction("into", { pin: inner.id, group: outer.id });
      await dock.locator('[data-dock-group="' + outer.id + '"]').click({ timeout: 5000 });
      const nested = await wait(() => find("/dock-stack"), "nested group");
      await nested.waitForFunction(() => document.documentElement.dataset.previewReady === "stack");
      await nested.bringToFront();
      const settled = () => nested.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => {}));
      await nested.getByRole("dialog", { name: outer.name, exact: true }).waitFor({ timeout: 5000 });
      await settled();
      await nested.locator(".stack-item").filter({ hasText: inner.name }).click({ timeout: 5000 });
      await nested.getByRole("dialog", { name: inner.name, exact: true }).waitFor({ timeout: 5000 });
      await settled();
      assert.equal(await nested.locator(".stack-item").count(), 2);
      if (process.env.RELAY_SHOTS) {
        await delay(400);
        await nested.screenshot({ path: join(process.env.RELAY_SHOTS, "dock-nested.png") });
      }
      await nested.getByRole("button", { name: "뒤로" }).click();
      await nested.getByRole("dialog", { name: outer.name, exact: true }).waitFor();
      await dockAction("remove", { pin: outer.id });
      assert.equal((await pins()).length, 0);
      assert((await readFile(shortcut)).length > 0);
      await dockAction("remove", { app: "chat" });
      assert((await edit("ready")).settings.hidden.includes("chat"));
      console.log("Windows shortcut, directory, nested stack, back and removal OK");
      await edit("group");
      const group = (await pins())[0].id;
      await edit("rename", { id: group, name: "자료" });
      await edit("app", { app: "viewer", into: group });
      const target = dock.locator('[data-dock-item="notes"]').first();
      await target.waitFor({ state: "visible" });
      await drop(dock, await target.boundingBox(), { items: [], files: [source] });
      await dock.locator('[data-dock-pin][aria-label="original"]').waitFor({ timeout: 4000 });
      const file = (await pins()).find((p) => p.kind === "file");
      await edit("put", { id: file.id, into: group });
      assert.equal(await readFile(join(data, "dock-links", file.id + ".url"), "utf8"), content);
      await browser.close();
      return { http };
    }
    const [group] = await pins();
    assert.equal(group.name, "자료");
    assert.equal(group.items.length, 2);
    assert(!JSON.stringify(group).includes(dir));
    await dock.locator('[data-dock-pin][aria-label="자료"]').click({ timeout: 4000 });
    await wait(() => find("/dock-stack"), "open stack");
    const stack = find("/dock-stack");
    await stack.locator(".stack-item").first().waitFor({ timeout: 5000 });
    assert.equal(await stack.locator(".stack-item").count(), 2);
    const viewerIndex = group.items.findIndex((item) => item.app === "viewer");
    assert.equal(viewerIndex, 0);
    await stack.bringToFront();
    await stack.evaluate(async () => {
      await Promise.allSettled(document.getAnimations().map((a) => a.finished));
    });
    await stack.locator(".stack-item").nth(viewerIndex).click({ timeout: 4000 });
    await wait(() => find("/?window=viewer"), "group application");
    const savedPins = await readFile(join(data, "preview-dock.json"), "utf8");
    await edit("remove", { id: group.id });
    assert.equal(await readFile(join(data, "preview-dock.previous.json"), "utf8"), savedPins);
    assert.equal(await readFile(join(data, "dock-links", group.items[1].id + ".url"), "utf8"), content);
    await edit("group");
    assert.equal(await readFile(source, "utf8"), content);
    await assert.rejects(readFile(join(data, "dock-links", group.items[1].id + ".url")), { code: "ENOENT" });
    console.log("restart, group, app launch, managed shortcut removal and original retained OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--viewer-close")) {
    const file = join(dir, "viewer-test.txt");
    await writeFile(file, "original");
    await main.evaluate((path) => {
      const entry = {
        name: "viewer-test.txt",
        kind: "file",
        path,
        size: 8,
        modified: null,
        link: false,
        hidden: false,
      };
      localStorage.setItem(
        "relay-intent:viewer",
        JSON.stringify([{ id: crypto.randomUUID(), at: Date.now(), to: "viewer", what: { entry, around: [entry] } }]),
      );
      return window.relayPreview.open("viewer");
    }, file);
    const viewer = await wait(() => find("/?window=viewer"), "viewer");
    viewer.setDefaultTimeout(5000);
    await viewer.getByRole("button", { name: "편집", exact: true }).click();
    const input = viewer.locator(".viewer-input");
    await input.fill("unsaved");
    const title = await viewer.title();
    const close = () =>
      execFileSync(
        resolve("node_modules/bun/bin/bun.exe"),
        ["desktop-tauri/close-window.ts", String(preview.pid), title],
        { windowsHide: true },
      );
    await viewer.locator(".relay-caption [aria-label='닫기']").click({ timeout: 4000 });
    await viewer.getByRole("button", { name: "취소", exact: true }).click();
    assert.equal(await input.inputValue(), "unsaved");
    close();
    await viewer.getByRole("button", { name: "버리기", exact: true }).click();
    await wait(() => viewer.isClosed(), "discard and close");
    assert.equal(await readFile(file, "utf8"), "original");
    console.log("native close cancelled, draft preserved and explicit discard OK");
    await browser.close();
    return;
  }
  if (process.argv.includes("--windows")) {
    const native = (title, action) =>
      execFileSync(resolve("node_modules/bun/bin/bun.exe"),
        ["desktop-tauri/close-window.ts", String(preview.pid), title, action], { windowsHide: true });
    await notes.locator('[data-shell="popout"]').waitFor({ timeout: 7000 });
    const title = await notes.title();
    native(title, "move-max-close");
    await wait(() => notes.isClosed(), "maximized notes close");
    assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "opened");
    const reopened = await wait(() => find("/?window=notes"), "notes reopened");
    await reopened.locator('[data-shell="popout"]').waitFor({ timeout: 7000 });
    native(title, "restore");
    const places = async () => JSON.parse(await readFile(join(data, "preview-windows.json"), "utf8")).places;
    await wait(async () => (await places()).notes?.maximized === false, "restored size saved");
    assert.equal(await reopened.evaluate(() => window.relayPreview.open("calculator")), "opened");
    const calculator = await wait(() => find("/?window=calculator"), "calculator from notes");
    await calculator.locator('[data-shell="popout"]').waitFor({ timeout: 7000 });
    const child = await wait(async () => (await places()).calculator, "first popout hint saved");
    const scale = await reopened.evaluate(() => devicePixelRatio);
    assert.equal(child.x, 90 + Math.round(Math.max(24 * scale, (760 - child.width) / 2 + 48 * scale)));
    assert.equal(child.y, 85 + Math.round(Math.max(24 * scale, (580 - child.height) / 2 + 36 * scale)));
    console.log("maximized close, normal bounds restore, delayed save and caller placement OK");
    await windowChecks({ main, dock, panel, pages, find, base, checkErase });
    await browser.close();
    return;
  }
  if (previous) {
    assert.notEqual(previous, http);
    assert.equal(await savedDrop(notes), savedId);
    const navigation = await main.context().newCDPSession(main);
    const result = await navigation.send("Page.navigate", { url: "http://127.0.0.1:" + previous + "/" });
    assert(result.errorText);
    assert.equal(main.url(), base + "/");
    assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "focused");
    await browser.close();
    return;
  }
  await main.evaluate(() => localStorage.setItem("trial", "shared"));
  for (const page of [notes, chat]) assert.equal(await page.evaluate(() => localStorage.getItem("trial")), "shared");
  console.log("shared storage OK");
  const viewport = await main.context().newCDPSession(main);
  await viewport.send("Emulation.setDeviceMetricsOverride", {
    width: 760,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await main.waitForFunction(() => innerWidth === 760);
  await main.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert(await main.locator(".menubar-clock").isVisible());
  await viewport.send("Emulation.clearDeviceMetricsOverride");
  await viewport.detach();
  console.log("desktop shell at 760px OK");
  assert.equal(await chat.evaluate(() => window.relayPreview.open("notes")), "focused");
  for (const page of [dock, panel]) {
    assert(
      await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke("open_app", { id: "tasks" }).then(
          () => false,
          () => true,
        ),
      ),
    );
  }
  assert(
    await main.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("panel", { action: "ready" }).then(
        () => false,
        () => true,
      ),
    ),
  );
  console.log("role rejection OK");
  const invalid = await main.evaluate(async () => {
    const rejected = async (id) =>
      window.relayPreview.open(id).then(
        () => false,
        () => true,
      );
    return Promise.all(["Notes", "a&window=notes", "../chat", "x".repeat(33)].map(rejected));
  });
  assert(invalid.every(Boolean));
  await panel.locator(".dockset-main").waitFor({ state: "attached", timeout: 5000 });
  console.log("panel OK");
  const trace = await browser.newBrowserCDPSession();
  const marks = new Map();
  trace.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) if (event.name.startsWith("trial-")) marks.set(event.name, event.pid);
  });
  await trace.send("Tracing.start", { categories: "blink.user_timing" });
  for (const [index, page] of [main, notes, chat].entries())
    await page.evaluate((id) => performance.mark("trial-" + id), index);
  const done = new Promise((resolve) => trace.once("Tracing.tracingComplete", resolve));
  await trace.send("Tracing.end");
  await done;
  console.log("renderer PIDs", Object.fromEntries(marks));
  assert.equal(new Set(marks.values()).size, 3);
  // 한 렌더러가 멈춘 동안 다른 창의 입력과 저장소 전달이 계속되어야 한다.
  const pausedChat = await chat.context().newCDPSession(chat);
  await pausedChat.send("Debugger.enable");
  const paused = new Promise((resolve) => pausedChat.once("Debugger.paused", resolve));
  try {
    await pausedChat.send("Debugger.pause");
    await paused;
    await main.evaluate(() => {
      const input = document.createElement("input");
      input.id = "trial-input";
      input.addEventListener("input", () => localStorage.setItem("trial", input.value));
      document.body.append(input);
      input.focus();
    });
    await main.keyboard.insertText("active");
    await notes.waitForFunction(() => localStorage.getItem("trial") === "active", undefined, { timeout: 4000 });
    await main.locator("#trial-input").evaluate((input) => input.remove());
  } finally {
    await pausedChat.send("Debugger.resume");
    await pausedChat.detach();
  }
  await chat.waitForFunction(() => localStorage.getItem("trial") === "active", undefined, { timeout: 4000 });
  console.log("renderer pause and recovery OK");
  await main.evaluate(async () => {
    const at = new Date().toISOString(),
      headers = { "Content-Type": "application/json" };
    const save = async (path, entry) => {
      const response = await fetch("/api/v1/" + path, {
        method: "POST",
        headers,
        body: JSON.stringify({ upserts: [{ ...entry, createdAt: at, updatedAt: at }], deletes: [] }),
      });
      if (!response.ok) throw Error("seed " + path);
    };
    await save("notes", {
      id: "note-a",
      kind: "note",
      parentId: null,
      title: "시험 메모",
      body: "본문",
      position: null,
    });
    await save("tasks", {
      id: "task-1",
      title: "메모 잇기",
      project: "",
      provider: null,
      status: "doing",
      notes: ["note-a"],
    });
  });
  assert.equal(await main.evaluate(() => window.relayPreview.open("tasks")), "opened");
  const tasks = await wait(() => find("/?window=tasks"), "tasks");
  await tasks.locator(".tasks-row", { hasText: "메모 잇기" }).click({ timeout: 8000 });
  await tasks.locator(".planner-chip-open").first().click({ timeout: 5000 });
  await notes.locator('[role=treeitem][aria-selected="true"]', { hasText: "시험 메모" }).waitFor({ timeout: 8000 });
  console.log("app intent OK");
  const point = await dock.locator('[data-dock-item="notes"]').first().boundingBox({ timeout: 3000 });
  assert(point);
  const coords = await dock.evaluate(
    ({ x, y, width, height }) =>
      [screenX, screenY, x + width / 2, y + height / 2].map((n) => String(Math.round(n * devicePixelRatio))),
    point,
  );
  execFileSync(resolve("node_modules/bun/bin/bun.exe"), ["desktop-tauri/hit-test.ts", String(preview.pid), ...coords], {
    windowsHide: true,
    stdio: "inherit",
  });
  const fixture = join(dir, "sample.txt");
  await writeFile(fixture, "trial");
  for (const [data, name] of [
    [{ items: [{ mimeType: "text/uri-list", data: "https://example.test/" }] }, "example.test"],
    [{ items: [], files: [fixture] }, "sample.txt"],
  ]) {
    await delay(650);
    await drop(dock, point, data);
    await dock.locator('[data-dock-pin][aria-label="' + name + '"]').waitFor({ timeout: 3500 });
    console.log("WebView2 drop", name, "OK");
  }
  await dock.reload();
  await dock.waitForFunction(() => document.querySelectorAll("[data-dock-pin]").length === 2);
  console.log("dock reload OK");
  const row = await notes.locator('[role=treeitem][aria-selected="true"]').boundingBox();
  assert(row);
  await drop(notes, row, { items: [], files: [fixture] });
  await notes.locator("[role=treeitem]", { hasText: "sample" }).waitFor({ timeout: 5000 });
  console.log("HTML file drop OK");
  const noteId = await wait(() => savedDrop(notes), "pending note and stored body");
  assert.deepEqual(errors, []);
  await browser.close();
  return { http, noteId };
}
async function runtimeChecks() {
  const http = await port();
  const cli = join(dir, "relay.exe");
  const base = "http://127.0.0.1:" + http;
  const probe = async () => {
    const response = await fetch(base + "/api/v1/health", {
      redirect: "manual",
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (!response?.ok) return null;
    const info = await response.json();
    assert.equal(resolve(info.dataDirectory), resolve(data));
    assert.equal(info.appVersion, pkg.version);
    return Number(response.headers.get("Relay-Pid"));
  };
  const start = (extra = {}) => {
    const child = launch("desktop-tauri/target/debug/relay-preview.exe", [], {
      RELAY_TRIAL_PORT: String(http),
      RELAY_TRIAL_PROFILE: join(dir, "profile-" + crypto.randomUUID()),
      ...extra,
    });
    let output = "";
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    return { child, output: () => output };
  };
  async function reject(reason) {
    const { child, output } = start();
    const [code] = await once(child, "close", { signal: AbortSignal.timeout(10000) });
    assert.equal(code, 3);
    assert(output().includes("preview rejected: " + reason), reason);
    assert.equal(children.pop(), child);
  }
  const config = join(data, "config.json");
  for (const invalid of ["{", '{"mode":"remote"}', '{"retentionDays":3651}', '{"webPort":0}', '{"storage":{}}']) {
    await writeFile(config, invalid);
    await reject("Config");
    assert.equal(await readFile(config, "utf8"), invalid);
    assert.equal(await probe(), null);
  }
  await writeFile(config, JSON.stringify({ schemaVersion: 2, mode: "local", webPort: http, retentionDays: 0 }));
  const marker = join(data, "storage.json");
  await writeFile(marker, "{}");
  await reject("Config");
  assert.equal(await readFile(marker, "utf8"), "{}");
  assert.equal(await probe(), null);
  await rm(marker);
  console.log("invalid config and storage marker preserved OK");
  let kind;
  const fake = httpServer((req, res) => {
    if (kind === "redirect") return res.writeHead(302, { location: "/" }).end();
    if (kind !== "legacy") res.setHeader("Relay-Pid", process.pid);
    res.end(
      JSON.stringify({
        schemaVersion: kind === "schema" ? 2 : 1,
        status: "ok",
        appVersion: pkg.version,
        build: "fake",
        dataDirectory: kind === "directory" ? dir : data,
      }),
    );
  });
  fake.listen(http, "127.0.0.1");
  await once(fake, "listening");
  try {
    for (kind of ["legacy", "schema", "directory", "image", "redirect"]) {
      await reject({ legacy: "Legacy", schema: "Foreign", redirect: "Foreign" }[kind] ?? "Mismatch");
    }
  } finally {
    fake.close();
    await once(fake, "close");
  }
  console.log("foreign, legacy, mismatched store and executable rejected OK");
  const debug = await port();
  const endpoint = "http://127.0.0.1:" + debug;
  const { child, output } = start({ WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug });
  await wait(() => output().includes("preview ready: owned"), "owned startup");
  const first = await probe();
  assert(first > 0);
  await reject("Busy");
  assert.equal(await probe(), first);
  console.log("second shell blocked OK");
  await wait(() => fetch(endpoint + "/json/version").catch(() => null), "runtime debugging");
  const browser = await chromium.connectOverCDP(endpoint);
  const main = await wait(
    () =>
      browser
        .contexts()
        .flatMap((ctx) => ctx.pages())
        .find((p) => p.url() === base + "/"),
    "main",
  );
  await main.waitForFunction(() => window.relayPreview?.version === 1);
  assert(
    await main.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("start_local", { port: 1024 }).then(
        () => false,
        () => true,
      ),
    ),
  );
  assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "opened");
  const stopOwned = () =>
    execFileSync(cli, ["web", "--close", "--port", String(http), "--data-dir", data], {
      env,
      windowsHide: true,
      stdio: "ignore",
      timeout: 10000,
    });
  const stopped = Date.now();
  stopOwned();
  assert(
    await main.evaluate(() =>
      window.relayPreview.open("notes").then(
        () => false,
        () => true,
      ),
    ),
  );
  await wait(() => output().split("preview ready: owned").length === 3, "owned recovery");
  assert(Date.now() - stopped >= 3000);
  const second = await probe();
  assert(second > 0 && second !== first);
  assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "focused");
  stopOwned();
  const replacement = launch(cli, ["web", "--port", String(http), "--data-dir", data]);
  await wait(() => output().includes("preview ready: external"), "external handover");
  assert.equal(await probe(), replacement.pid);
  assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "focused");
  await browser.close();
  const exit = once(child, "exit");
  child.kill();
  await exit;
  assert.equal(await probe(), replacement.pid);
  await stopChildren();
  console.log("3s recovery, IPC suspension and external process preserved OK");
  const final = start();
  await wait(() => final.output().includes("preview ready: owned"), "job ownership");
  await stopChildren();
  await wait(async () => !(await probe()), "job release");
  console.log("owned process released OK");
  // 별도 새 데이터 디렉터리에서만 최초 설정을 연다.
  const initial = await mkdtemp(join(tmpdir(), "relay-trial-"));
  const setupPort = await port();
  const setupDebug = await port();
  const setupEndpoint = "http://127.0.0.1:" + setupDebug;
  await mkdir(join(initial, "data"), { recursive: true });
  await copyFile(cli, join(initial, "relay.exe"));
  const reserved = createServer().listen(setupPort, "127.0.0.1");
  await once(reserved, "listening");
  try {
    launch("desktop-tauri/target/debug/relay-preview.exe", [], {
      RELAY_TRIAL_SETUP: "1",
      RELAY_TRIAL_PORT: String(setupPort),
      RELAY_TRIAL_PROFILE: join(initial, "webview"),
      RELAY_DATA_DIR: join(initial, "data"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + setupDebug,
    });
    await wait(() => fetch(setupEndpoint + "/json/version").catch(() => null), "setup debugging");
    const setupBrowser = await chromium.connectOverCDP(setupEndpoint);
    const wizard = await wait(
      () =>
        setupBrowser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => p.url().startsWith("http://tauri.localhost")),
      "wizard",
    );
    await wizard.locator("#port").waitFor({ timeout: 4000 });
    assert.equal(await wizard.locator("#port").inputValue(), String(setupPort));
    await wizard.locator("#start").click();
    await wizard.locator("#error").waitFor({ timeout: 4000 });
    assert.match(await wizard.locator("#error").textContent(), /사용 중/);
    const created = join(initial, "data", "config.json");
    await assert.rejects(readFile(created), { code: "ENOENT" });
    const candidate = await port();
    await wizard.locator("#port").fill(String(candidate));
    const staging = join(initial, "data", "setup.tmp");
    await writeFile(staging, "existing");
    await wizard.locator("#start").click();
    await wizard.getByText(/임시 설정 파일/).waitFor({ timeout: 10000 });
    assert.equal(await readFile(staging, "utf8"), "existing");
    await assert.rejects(readFile(created), { code: "ENOENT" });
    await wait(
      async () => !(await fetch("http://127.0.0.1:" + candidate + "/api/v1/health").catch(() => null)),
      "failed setup released server",
    );
    await rm(staging);
    await wizard.locator("#start").click();
    await wait(() => fetch("http://127.0.0.1:" + candidate + "/api/v1/health").catch(() => null), "wizard server");
    await wait(() => wizard.isClosed(), "wizard finished");
    assert.equal(JSON.parse(await readFile(created, "utf8")).webPort, candidate);
    await setupBrowser.close();
    console.log("offline wizard and port conflict recovery OK");
  } finally {
    reserved.close();
    await stopChildren();
    await rm(initial, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
async function remoteChecks() {
  const root = await mkdtemp(join(tmpdir(), "relay-trial-"));
  const data = join(root, "data");
  await mkdir(data);
  await copyFile("dist/relay.exe", join(root, "relay.exe"));
  const fixture = spawn(process.execPath, ["tests/support/remote-server.mjs", root], {
    env,
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  let gate;
  let registrations = 0,
    uploads = 0;
  let lose = false;
  let proxy;
  try {
    const source = await wait(async () => {
      if (fixture.exitCode !== null) throw Error("fixture stopped");
      return readFile(join(root, "fixture.json"), "utf8").then(JSON.parse, () => null);
    }, "temporary NestJS");
    proxy = httpServer(async (req, res) => {
      try {
        const stream = req.method !== "GET" && req.method !== "HEAD";
        const response = await fetch(source.url + req.url, {
          method: req.method,
          headers: req.headers,
          redirect: "manual",
          ...(stream ? { body: req, duplex: "half" } : {}),
        });
        const body = Buffer.from(await response.arrayBuffer());
        if (req.url === "/api/v1/devices/register") {
          registrations++;
          if (lose) {
            lose = false;
            res.destroy();
            return;
          }
          if (gate) await gate.promise;
        }
        if (stream && /^\/api\/v1\/(import|sessions|notes|calculations|images)/.test(req.url)) uploads++;
        res.writeHead(response.status, { "content-type": "application/json" }).end(body);
      } catch {
        res.writeHead(502).end();
      }
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const remotePort = proxy.address().port;
    const base = "http://127.0.0.1:" + remotePort;
    const local = await port(),
      debug = await port();
    const debugUrl = "http://127.0.0.1:" + debug;
    const config = join(data, "config.json");
    const options = {
      RELAY_TRIAL_PORT: String(local),
      RELAY_TRIAL_PROFILE: join(root, "profile"),
      RELAY_DATA_DIR: data,
      RELAY_ALLOW_HTTP: "1",
      RELAY_TRIAL_REMOTE_PORT: String(remotePort),
    };
    const preview = "desktop-tauri/target/debug/relay-preview.exe";
    if (process.argv.includes("--storage")) {
      await writeFile(config, JSON.stringify({ mode: "local", webPort: local, retentionDays: 30 }));
      execFileSync(
        join(root, "relay.exe"),
        [
          "record",
          "--provider",
          "openai",
          "--agent",
          "codex",
          "--session-id",
          crypto.randomUUID(),
          "--session-name",
          "Preview",
          "--summary",
          "Migration fixture",
          "--data-dir",
          data,
        ],
        { env: { ...env, ...options }, windowsHide: true, stdio: "ignore" },
      );
      launch(preview, [], { ...options, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug });
      await wait(() => fetch(debugUrl + "/json/version").catch(() => null), "storage CDP");
      const browser = await chromium.connectOverCDP(debugUrl);
      const pages = () => browser.contexts().flatMap((c) => c.pages());
      const main = await wait(() => pages().find((p) => p.url() === "http://127.0.0.1:" + local + "/"), "local main");
      await main.locator("[data-shell=desktop]").waitFor({ timeout: 8000 });
      await main.keyboard.press("Control+Shift+Comma");
      const w = await wait(
        () => pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
        "storage settings",
      );
      w.setDefaultTimeout(10000);
      await w.locator("#storage summary").click();
      const invoke = (action) =>
        w.evaluate((action) => window.__TAURI_INTERNALS__.invoke("manage_server", { action }), action);
      const result = async (pattern) => {
        await w.waitForFunction(() => !document.querySelector("#storage-result").textContent.includes("처리 중"));
        assert.match(await w.locator("#storage-result").textContent(), pattern);
      };
      const marker = join(data, "storage.json");
      await writeFile(marker, "{}");
      await w.locator("#token").fill(source.token);
      await w.locator("#remote-form button").click();
      await result(/저장소/);
      assert.equal(registrations, 0);
      await rm(marker);
      await invoke("status");
      await w.locator("#token").fill(source.token);
      await w.locator("#remote-form button").click();
      await result(/원격 저장으로 전환했습니다/);
      assert.equal(registrations, 1);
      await assert.rejects(invoke("migrate"), /미리 보기/);
      await w.locator("[data-action=preview]").click();
      await result(/전송할 항목/);
      assert.match(await w.locator("#summary").textContent(), /세션 1건/);
      assert.equal(uploads, 0);
      await w.locator("#migrate").click();
      await result(/이관을 완료/);
      assert(uploads >= 2);
      const sent = uploads;
      await assert.rejects(invoke("migrate"), /미리 보기/);
      await invoke("preview");
      await writeFile(join(data, "migration.pending"), "");
      await assert.rejects(invoke("migrate"), /중복 전송/);
      assert.equal(uploads, sent);
      await rm(join(data, "migration.pending"));
      await main.locator("[data-shell=desktop]").waitFor();
      await w.locator("[data-action=local]").click();
      await result(/이 PC에 저장하도록 전환했습니다/);
      const saved = JSON.parse(await readFile(config, "utf8"));
      assert(saved.mode === "local" && !saved.remote && saved.retentionDays === 30);
      await browser.close();
      console.log("storage guard, local to remote, preview, import, duplicate guard and local restore OK");
      return;
    }
    launch(preview, [], {
      ...options,
      RELAY_TRIAL_SETUP: "1",
      COMPUTERNAME: "Preview-PC",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
    });
    await wait(() => fetch(debugUrl + "/json/version").catch(() => null), "remote wizard CDP");
    const browser = await chromium.connectOverCDP(debugUrl);
    const wizard = await wait(
      () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => p.url().startsWith("http://tauri.localhost")),
      "remote wizard",
    );
    wizard.setDefaultTimeout(8000);
    await wizard.locator("#remote").check();
    assert.equal(await wizard.locator("#device").inputValue(), "Preview-PC");
    for (const width of [400, 680]) {
      await wizard.setViewportSize({ width, height: 720 });
      assert(
        await wizard.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector("#start").getBoundingClientRect().right <= innerWidth,
        ),
      );
    }
    const verify = wizard.locator("#verify"),
      start = wizard.locator("#start");
    await wizard.locator("#url").fill(base);
    await wizard.locator("#device").fill("Preview PC");
    await wizard.locator("#token").fill("invalid");
    await verify.click();
    await wizard.getByText(/인증에 실패/).waitFor();
    assert(await start.isDisabled());
    await wizard.locator("#token").fill(source.token);
    const marker = join(data, "storage.json");
    await writeFile(marker, "{}");
    await verify.click();
    await wizard.getByText(/기기를 등록하지 않았습니다/).waitFor();
    assert.equal(registrations, 0);
    await rm(marker);
    for (const [id, changed] of [
      ["device", "other"],
      ["url", base + "/other"],
      ["token", "invalid"],
    ]) {
      gate = Promise.withResolvers();
      const count = registrations;
      await verify.click();
      await wait(() => registrations > count, "delayed registration");
      const control = wizard.locator("#" + id);
      const old = await control.inputValue();
      await control.fill(changed);
      await control.fill(old);
      gate.resolve();
      gate = null;
      await wait(() => verify.isEnabled(), "stale result");
      assert(await start.isDisabled());
      assert((await wizard.locator("#registration").textContent()).includes("바뀌"));
      await assert.rejects(readFile(config), { code: "ENOENT" });
    }
    console.log("stale address, token and device checks rejected OK");
    lose = true;
    await verify.click();
    await wizard.getByText(/등록 결과를 확인하지 못/).waitFor();
    assert(await start.isDisabled());
    await verify.click();
    await wizard.getByText(/이미 등록된/).waitFor();
    const devices = await (
      await fetch(source.url + "/api/v1/devices", { headers: { Authorization: "Bearer " + source.token } })
    ).json();
    assert.equal(devices.items.length, 1);
    assert(await start.isEnabled());
    await assert.rejects(readFile(config), { code: "ENOENT" });
    await writeFile(config, "{}");
    await start.click();
    await wizard.getByText(/기존 설정이 있어/).waitFor();
    assert.equal(await readFile(config, "utf8"), "{}");
    await rm(config);
    await start.click();
    await wait(() => wizard.isClosed(), "remote save");
    const saved = JSON.parse(await readFile(config, "utf8"));
    assert.equal(saved.mode, "remote");
    assert(saved.remote.deviceId === devices.items[0].id && saved.remote.token === source.token);
    const health = async () =>
      fetch("http://127.0.0.1:" + local + "/api/v1/health").then(
        (r) => r.json(),
        () => null,
      );
    const live = await health();
    assert(live?.mode === "remote" && live.remote.reachable && live.remote.url === base);
    await browser.close();
    await stopChildren();
    await wait(async () => !(await health()), "remote exit");
    proxy.close();
    proxy.closeAllConnections();
    const second = launch(preview, [], { ...options, RELAY_TRIAL_PROFILE: join(root, "second") });
    let ready = false;
    second.stderr.on("data", (chunk) => {
      if (chunk.toString().includes("preview ready: owned")) ready = true;
    });
    await wait(() => ready, "offline restart");
    const offline = await health();
    assert(offline?.mode === "remote" && offline.remote.reachable === false);
    assert.equal(uploads, 0);
    console.log("one device after response loss, saved remote, offline restart and no migration OK");
  } finally {
    gate?.resolve();
    await stopChildren();
    proxy?.close();
    proxy?.closeAllConnections();
    fixture.stdin.end();
    if (fixture.exitCode === null)
      await once(fixture, "exit", { signal: AbortSignal.timeout(8000) }).catch(() => fixture.kill());
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
async function recoveryCheck() {
  const holdDock = process.argv.includes("--dock-startup");
  const local = await port(),
    debug = await port(),
    base = "http://127.0.0.1:" + local + "/",
    endpoint = "http://127.0.0.1:" + debug;
  await mkdir(data, { recursive: true });
  await copyFile("dist/relay.exe", join(dir, "relay.exe"));
  await writeFile(join(data, "config.json"), JSON.stringify({ mode: "local", webPort: local }));
  await writeFile(join(data, "preview-windows.json"), JSON.stringify({ places: {}, dock: {}, integrated: !holdDock }));
  const preview = "desktop-tauri/target/debug/relay-preview.exe",
    options = {
      RELAY_TRIAL_PORT: String(local),
      RELAY_TRIAL_PORTABLE: "1",
      RELAY_TRIAL_PROFILE: join(dir, "preview-webview"),
    };
  const app = launch(preview, [], {
    ...options,
    ...(holdDock ? { RELAY_TRIAL_HOLD_DOCK: "1" } : {}),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
  });
  await wait(() => fetch(endpoint + "/json/version").catch(() => null), "recovery CDP");
  const browser = await chromium.connectOverCDP(endpoint);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await wait(() => pages().find((p) => p.url() === base), "main");
  main.setDefaultTimeout(8500);
  const ready = () => main.locator("[data-shell=desktop]").waitFor();
  await ready();
  if (holdDock) {
    const visible = (label) => execFileSync(resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(app.pid), label, "visible"],
      { windowsHide: true }).toString().trim() === "1";
    const dock = await wait(() => pages().find((p) => p.url() === base + "dock"), "startup dock");
    await dock.waitForFunction(() => !!window.releaseDock, undefined, { timeout: 6000 });
    assert(!visible("main") && !visible("dock"));
    const started = await dock.evaluate(() => performance.timeOrigin);
    await wait(() => visible("main"), "startup desktop fallback");
    const elapsed = Date.now() - started;
    assert(elapsed >= 28500 && elapsed < 33000, "startup fallback took " + elapsed + "ms");
    await dock.evaluate(() => window.releaseDock());
    await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock");
    assert(visible("main") && !visible("dock"));
    assert.equal(JSON.parse(await readFile(join(data, "preview-windows.json"), "utf8")).integrated, false);
    console.log("startup timeout, delayed ready and preserved dock preference OK");
    await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("app_window", { action: "shell", data: { mode: "dock" } }));
    assert(!visible("main") && visible("dock"));
    const pid = async () => (await fetch(base + "api/v1/health").catch(() => null))?.headers.get("Relay-Pid");
    const first = await pid();
    assert(first);
    execFileSync(join(dir, "relay.exe"), ["web", "--close", "--port", String(local), "--data-dir", data], {
      env: { ...env, RELAY_CLOSE_EXPECTED_PID: first }, windowsHide: true, stdio: "ignore", timeout: 9000,
    });
    await wait(async () => { const next = await pid(); return next && next !== first; }, "dock server restart");
    assert(visible("dock") && !visible("main"));
    assert(await dock.locator(".dock-item").count() > 0);
    console.log("owned server restarted with dock still active OK");
    await browser.close();
    return;
  }
  const network = await main.context().newCDPSession(main);
  await network.send("Network.setBypassServiceWorker", { bypass: true });
  let failures = 0;
  const unavailable = (route) => {
    failures++;
    return route.fulfill({ status: 503, contentType: "text/html", body: "<p>offline</p>" });
  };
  const match = (url) => url.origin + "/" === base && url.pathname === "/" && !url.search;
  await main.context().route(match, unavailable, { times: 1 });
  const response = await main.reload();
  assert.equal(response?.status(), 503);
  await ready();
  assert.equal(failures, 1);
  await main.context().route(match, unavailable);
  await main.reload();
  const wizard = await wait(
    () => pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
    "recovery settings",
  );
  assert.equal(failures, 3);
  await main.context().unroute(match, unavailable);
  await wizard.locator('[data-action="main"]').click();
  await ready();
  const reopen = async () => {
    const child = launch(preview, [], options);
    const [code] = await once(child, "exit", { signal: AbortSignal.timeout(5000) });
    children.splice(children.indexOf(child), 1);
    assert.equal(code, 0);
  };
  await main.evaluate(() => document.body.replaceChildren());
  await reopen();
  await ready();
  let suspended = false;
  app.stderr.on("data", (chunk) => {
    if (chunk.toString().includes("preview suspended:")) suspended = true;
  });
  const pid = async () => (await fetch(base + "api/v1/health").catch(() => null))?.headers.get("Relay-Pid");
  const first = await pid();
  assert(first);
  await main.evaluate(() => {
    window.retainedEditor = "unsaved";
  });
  execFileSync(join(dir, "relay.exe"), ["web", "--close", "--port", String(local), "--data-dir", data], {
    env: { ...env, RELAY_CLOSE_EXPECTED_PID: first },
    windowsHide: true,
    stdio: "ignore",
    timeout: 9000,
  });
  const occupied = httpServer((_, res) => res.writeHead(503).end()).listen(local, "127.0.0.1");
  await once(occupied, "listening");
  try {
    await wait(() => suspended, "automatic recovery suspended");
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
  await reopen();
  const replacement = await wait(pid, "manual server recovery");
  assert.notEqual(replacement, first);
  await wait(
    () =>
      main.evaluate(() =>
        window.relayPreview.open("notes").then(
          () => true,
          () => false,
        ),
      ),
    "bridge after recovery",
  );
  assert.equal(await main.evaluate(() => window.retainedEditor), "unsaved");
  console.log("single retry, repeated failure settings, manual recovery and blank window reopen OK");
  await browser.close();
}

async function activationCheck() {
  const preview = "desktop-tauri/target/debug/relay-preview.exe";
  const local = await port();
  const options = {
    RELAY_TRIAL_PORT: String(local),
    RELAY_TRIAL_PORTABLE: "1",
    RELAY_TRIAL_BALLOON: "1",
    RELAY_TRIAL_PROFILE: join(dir, "preview-webview"),
  };
  await mkdir(data, { recursive: true });
  await copyFile("dist/relay.exe", join(dir, "relay.exe"));
  await writeFile(join(data, "config.json"), JSON.stringify({ mode: "local", webPort: local }));
  const prefs = (integrated) =>
    writeFile(
      join(data, "preview-windows.json"),
      JSON.stringify({ places: {}, dock: {}, integrated, auto_launch: true }),
    );
  const pid = async () =>
    (await fetch("http://127.0.0.1:" + local + "/api/v1/health").catch(() => null))?.headers.get("Relay-Pid");
  const visible = (app, label) =>
    execFileSync(
      resolve("node_modules/bun/bin/bun.exe"),
      ["desktop-tauri/close-window.ts", String(app.pid), label, "visible"],
      { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    )
      .toString()
      .trim() === "1";
  const shown = (app, label) =>
    wait(() => {
      try {
        return visible(app, label);
      } catch {
        return false;
      }
    }, label + " visible");
  const duplicate = async (args) => {
    const child = launch(preview, args, options);
    const [code] = await once(child, "exit", { signal: AbortSignal.timeout(6000) });
    children.splice(children.indexOf(child), 1);
    assert.equal(code, 0);
  };
  await prefs(true);
  const app = launch(preview, ["--trial-login"], options);
  const first = await wait(pid, "login server");
  await duplicate(["--trial-login"]);
  await wait(() => {
    try {
      return !visible(app, "main");
    } catch {
      return false;
    }
  }, "hidden main");
  await duplicate([]);
  await shown(app, "main");
  assert.equal(await pid(), first);
  await stopChildren();
  await wait(async () => !(await pid()), "crash cleanup");
  await prefs(false);
  const dock = launch(preview, ["--hidden"], options);
  await shown(dock, "dock");
  await duplicate([]);
  assert(!visible(dock, "main"));
  assert(visible(dock, "dock"));
  await stopChildren();
  await wait(async () => !(await pid()), "dock login cleanup");
  const direct = launch(preview, [], options);
  await shown(direct, "dock");
  assert(!visible(direct, "main"), "direct dock startup must keep main hidden");
  console.log("login stays hidden, direct launch activates original window, lock recovered and dock mode preserved");
}

async function startupCheck() {
  const preview = "desktop-tauri/target/debug/relay-preview.exe";
  const local = await port(),
    base = "http://127.0.0.1:" + local;
  await mkdir(data, { recursive: true });
  await copyFile("dist/relay.exe", join(dir, "relay.exe"));
  await writeFile(join(data, "config.json"), JSON.stringify({ mode: "local", webPort: local }));
  const start = async (profile, login = false) => {
    const debug = await port();
    const endpoint = "http://127.0.0.1:" + debug;
    const child = launch(preview, login ? ["--trial-login"] : [], {
      RELAY_TRIAL_PROFILE: join(dir, profile),
      RELAY_TRIAL_PORT: String(local),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
    });
    if (profile === "disabled") {
      const [code] = await once(child, "exit", { signal: AbortSignal.timeout(5000) });
      assert.equal(code, 0);
      await assert.rejects(fetch(base + "/api/v1/health", { signal: AbortSignal.timeout(1500) }));
      return;
    }
    await wait(() => fetch(endpoint + "/json/version").catch(() => null), "login CDP");
    const browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap((c) => c.pages());
    const main = await wait(() => pages().find((p) => p.url() === base + "/"), "startup main");
    await wait(() => pages().find((p) => p.url() === base + "/dock"), "startup dock");
    await main.waitForFunction((on) => document.documentElement.dataset.desktopStartup === on, login ? "1" : "0", {
      timeout: 5000,
    });
    assert.equal(pages().length, 2);
    return { main, browser, pages };
  };
  const { main, browser, pages } = await start("interactive");
  await main.evaluate(() => window.relayPreview.open("notes"));
  const notes = await wait(() => pages().find((p) => p.url() === base + "/?window=notes"), "startup notes");
  const state = (page, on) =>
    page.waitForFunction((on) => document.documentElement.dataset.desktopStartup === on, on, { timeout: 4500 });
  await state(notes, "0");
  await notes.evaluate(() => dispatchEvent(new CustomEvent("relay:set-startup", { detail: { on: true } })));
  await Promise.all([state(main, "1"), state(notes, "1")]);
  await browser.close();
  await stopChildren();
  const login = await start("login", true);
  await login.main.evaluate(() => window.__TAURI_INTERNALS__.invoke("show_port", {}));
  const settings = await wait(
    () => login.pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
    "login settings",
  );
  await settings.waitForFunction(() => document.querySelector("#startup")?.checked, undefined, { timeout: 5000 });
  await settings.locator("#startup").uncheck();
  await state(login.main, "0");
  await login.browser.close();
  await stopChildren();
  await start("disabled", true);
  console.log("startup sync, enabled login, settings opt-out and disabled login OK");
}

async function remoteQueueCheck() {
  let sent = 0;
  const server = httpServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/health") return res.end(JSON.stringify({ kind: "relay-remote", apiVersion: 1 }));
    if (req.url === "/api/v1/preview-outbox" && req.method === "POST") sent++;
    else res.statusCode = 404;
    res.end("{}");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const remotePort = server.address().port;
    const url = "http://127.0.0.1:" + remotePort,
      token = crypto.randomUUID();
    const webPort = await port(),
      debug = await port();
    const endpoint = "http://127.0.0.1:" + debug;
    await mkdir(data, { recursive: true });
    await copyFile("dist/relay.exe", join(dir, "relay.exe"));
    await writeFile(
      join(data, "config.json"),
      JSON.stringify({
        mode: "remote",
        webPort,
        remote: { url, token, deviceId: crypto.randomUUID(), deviceName: "Preview" },
      }),
    );
    launch("desktop-tauri/target/debug/relay-preview.exe", [], {
      RELAY_TRIAL_PORT: String(webPort),
      RELAY_TRIAL_PROFILE: join(dir, "profile"),
      RELAY_TRIAL_REMOTE_PORT: String(remotePort),
      RELAY_ALLOW_HTTP: "1",
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
    });
    await wait(() => fetch(endpoint + "/json/version").catch(() => null), "queue CDP");
    const browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap((c) => c.pages());
    const main = await wait(() => pages().find((p) => p.url() === "http://127.0.0.1:" + webPort + "/"), "queue main");
    await main.locator("[data-shell=desktop]").waitFor({ timeout: 8000 });
    const destination = createHash("sha256")
      .update(url + "\n" + token)
      .digest("hex");
    await mkdir(join(data, "outbox"), { recursive: true });
    await writeFile(
      join(data, "outbox", "trial.json"),
      JSON.stringify({
        key: crypto.randomUUID(),
        destination,
        route: "/api/v1/preview-outbox",
        body: {},
        createdAt: new Date().toISOString(),
      }),
    );
    await main.keyboard.press("Control+Shift+Comma");
    const wizard = await wait(
      () => pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
      "queue settings",
    );
    wizard.setDefaultTimeout(8000);
    await wizard.getByText("전송 대기 1건").waitFor();
    const reply = await wizard.evaluate(async () =>
      JSON.stringify(await window.__TAURI_INTERNALS__.invoke("manage_server", { action: "status" })),
    );
    assert.ok([url, token, data, dir].every((value) => !reply.includes(JSON.stringify(value).slice(1, -1))));
    await wizard.locator("#flush").click();
    await wizard.getByText("전송 대기 0건 · 실패 0건").waitFor();
    assert.equal(sent, 1);
    await browser.close();
    console.log("Preview remote queue: one delivery, zero pending and failed");
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function portChecks() {
  const root = await mkdtemp(join(tmpdir(), "relay-trial-"));
  const data = join(root, "data"),
    config = join(data, "config.json");
  await mkdir(data);
  const cli = join(root, "relay.exe");
  await copyFile("dist/relay.exe", cli);
  const before = await port(),
    debug = await port(),
    base = "http://127.0.0.1:" + before;
  const endpoint = "http://127.0.0.1:" + debug;
  await writeFile(config, JSON.stringify({ mode: "local", webPort: before, retentionDays: 30 }));
  const work = process.argv.includes("--server-work");
  const lifecycle = process.argv.includes("--server-lifecycle") || work;
  const start = async (profile) => {
    const app = launch("desktop-tauri/target/debug/relay-preview.exe", [], {
      RELAY_TRIAL_PORT: String(before),
      RELAY_TRIAL_PROFILE: join(root, profile),
      ...(lifecycle ? { RELAY_TRIAL_BALLOON: "1", RELAY_TRIAL_PORTABLE: "1" } : { RELAY_TRIAL_FIVE_WINDOWS: "1" }),
      RELAY_DATA_DIR: data,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
    });
    await wait(() => fetch(endpoint + "/json/version").catch(() => null), "switch CDP");
    const browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap((c) => c.pages());
    const main = await wait(() => pages().find((p) => p.url() === base + "/"), "current port main");
    await main.locator("[data-shell=desktop]").waitFor({ timeout: 8000 });
    await main.keyboard.press("Control+Shift+Comma");
    const wizard = await wait(() => pages().find((p) => p.url() === "http://tauri.localhost/port.html"), "port wizard");
    wizard.setDefaultTimeout(6000);
    const change = async (next) => {
      await wizard.locator("#port").fill(String(next));
      await wizard.locator("#change").click();
      await wait(() => wizard.locator("#change").isEnabled(), "port change");
      return wizard.locator("#result").textContent();
    };
    return { app, main, pages, browser, change, wizard };
  };
  try {
    if (work) {
      const { wizard, browser } = await start("preview-webview");
      await wizard.locator('#health[data-state="ok"]').waitFor();
      const health = async () => {
        const res = await fetch(base + "/api/v1/health");
        return { pid: res.headers.get("Relay-Pid"), activity: res.headers.get("Relay-Activity") };
      };
      const original = await health();
      assert.equal(original.activity, "idle");
      const setWork = (busy) =>
        execFileSync(
          resolve("node_modules/bun/bin/bun.exe"),
          [
            "-e",
            `
        import { Database } from "bun:sqlite";
        const db = new Database(process.env.RELAY_DATA_DIR + "/relay.db", {readwrite:true});
        db.query("INSERT INTO chat_threads(id,adapter_id,target_id,state,created_at,updated_at,last_message_at) VALUES('trial','fixture','trial',?,1,1,1) ON CONFLICT(id) DO UPDATE SET state=excluded.state").run(process.env.FIXTURE_STATE);
        db.close();
      `,
          ],
          { windowsHide: true, env: { ...env, RELAY_DATA_DIR: data, FIXTURE_STATE: busy ? "working" : "idle" } },
        );
      setWork(true);
      assert.deepEqual(await health(), { ...original, activity: "busy" });
      const blocked = async (action) => {
        await wizard.locator('[data-action="' + action + '"]').click();
        await wizard.getByText("봇 작업이 끝났는지 확인한 뒤 다시 시도하세요.").waitFor();
        assert.deepEqual(await health(), { ...original, activity: "busy" });
      };
      await blocked("restart");
      await blocked("quit");
      assert.throws(
        () =>
          execFileSync(cli, ["web", "--reload", "--port", String(before), "--data-dir", data], {
            windowsHide: true,
            env: { ...env, RELAY_DATA_DIR: data },
            stdio: "ignore",
            timeout: 8000,
          }),
        (error) => error.status === 6,
      );
      assert.deepEqual(await health(), { ...original, activity: "busy" });
      setWork(false);
      await wizard.locator("#restart").click();
      await wizard.getByText("서버를 다시 시작했습니다.").waitFor({ timeout: 18000 });
      const updated = await health();
      assert.equal(updated.activity, "idle");
      assert.notEqual(updated.pid, original.pid);
      await browser.close();
      console.log("working thread holds Preview quit, restart and CLI reload; explicit idle retry OK");
      return;
    }
    if (lifecycle) {
      const pid = async () => (await fetch(base + "/api/v1/health").catch(() => null))?.headers.get("Relay-Pid");
      const close = (expected) =>
        execFileSync(cli, ["web", "--close", "--port", String(before), "--data-dir", data], {
          env: { ...env, RELAY_DATA_DIR: data, RELAY_CLOSE_EXPECTED_PID: expected },
          windowsHide: true,
          stdio: "ignore",
          timeout: 9000,
        });
      const quit = async ({ app, wizard }) => {
        const exit = once(app, "exit", { signal: AbortSignal.timeout(14000) });
        await wizard
          .locator('[data-action="quit"]')
          .click()
          .catch((e) => {
            if (!wizard.isClosed()) throw e;
          });
        assert.equal((await exit)[0], 0);
        children.splice(children.indexOf(app), 1);
        await wait(async () => !(await fetch(endpoint + "/json/version").catch(() => null)), "CDP stopped");
      };
      const first = await start("preview-webview");
      const original = await pid();
      assert(original);
      try {
        assert.throws(() => close("0"));
        assert.equal(await pid(), original);
        await first.wizard.locator('#health[data-state="ok"]').waitFor();
        await first.wizard.locator("#keepServerRunning").check();
        await first.wizard.getByText("종료 시 서버 설정을 저장했습니다.").waitFor();
        await quit(first);
        assert.equal(await pid(), original, "retained server");
        const second = await start("preview-webview");
        await second.wizard.locator('#health[data-state="ok"]').waitFor();
        assert(await second.wizard.locator("#keepServerRunning").isChecked());
        assert.match(await second.wizard.locator("#mode").textContent(), /외부에서/);
        await second.wizard.locator("#keepServerRunning").uncheck();
        await second.wizard.getByText("종료 시 서버 설정을 저장했습니다.").waitFor();
        await quit(second);
        assert.equal(await pid(), original, "external preserved");
      } finally {
        if ((await pid()) === original) close(original);
      }
      const third = await start("preview-webview");
      await third.wizard.locator('#health[data-state="ok"]').waitFor();
      assert(!(await third.wizard.locator("#keepServerRunning").isChecked()));
      await quit(third);
      assert(!(await pid()), "owned stopped");
      console.log("PID guard, keep server, external reconnect and owned shutdown OK");
      return;
    }
    if (process.argv.includes("--wallpaper")) {
      const { main, wizard, browser, change, pages } = await start("wallpaper-profile");
      wizard.setDefaultTimeout(18000);
      const next = await port();
      const selected = JSON.stringify({ kind: "custom", id: "img-original" });
      const image = (await readFile("src/web/public/icons/mobile/app-192.png")).toString("base64");
      await main.evaluate(
        async ({ selected, image }) => {
          localStorage.setItem("relay-wallpaper", selected);
          localStorage.setItem("unclassified", "source only");
          localStorage.setItem("relay-office-seats:oak", '{"desk":5}');
          localStorage.setItem("relay-chat-drafts-v1", "{");
          await new Promise((resolve, reject) => {
            const req = indexedDB.open("relay-desktop", 1);
            req.onupgradeneeded = () => req.result.createObjectStore("wallpaper");
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const tx = req.result.transaction("wallpaper", "readwrite");
              const data = Uint8Array.from(atob(image), (c) => c.charCodeAt(0));
              const store = tx.objectStore("wallpaper");
              const blob = new Blob([data, new Uint8Array(410000)], { type: "image/png" });
              store.put(new Blob([data], { type: "image/png" }), "custom");
              store.put({ blob, name: "시험 배경", addedAt: 123 }, "img-original");
              tx.oncomplete = () => {
                req.result.close();
                resolve();
              };
              tx.onabort = () => reject(tx.error);
            };
          });
        },
        { selected, image },
      );
      assert.match(await change(next), /미전송/);
      await main.evaluate(() => localStorage.removeItem("relay-chat-drafts-v1"));
      const stage = join(data, "port.tmp");
      await writeFile(stage, "busy");
      assert.match(await change(next), /설정 파일을 저장하지 못/);
      assert.equal(await main.evaluate(() => localStorage.getItem("unclassified")), "source only");
      await rm(stage);
      assert.match(await change(next), /변경했습니다/);
      const current = await wait(
        () => pages().find((p) => p.url() === "http://127.0.0.1:" + next + "/"),
        "image target",
      );
      const result = await current.evaluate(async () => {
        const db = await new Promise((resolve) => {
          const req = indexedDB.open("relay-desktop");
          req.onsuccess = () => resolve(req.result);
        });
        const store = db.transaction("wallpaper").objectStore("wallpaper");
        const values = await new Promise((resolve) => {
          const req = store.getAll();
          req.onsuccess = () => resolve(req.result);
        });
        db.close();
        return [
          localStorage.getItem("relay-wallpaper"),
          localStorage.getItem("unclassified"),
          localStorage.getItem("relay-office-seats:oak"),
          values[0] instanceof Blob,
          values[1].name,
          values[1].addedAt,
          values[1].blob.size - values[0].size,
        ];
      });
      assert.deepEqual(result, [selected, null, '{"desk":5}', true, "시험 배경", 123, 410000]);
      await browser.close();
      console.log("malformed drafts held, wallpaper rollback, legacy and chunked images, selection and allowlist OK");
      return;
    }
    if (process.argv.includes("--integrations")) {
      const { wizard, browser } = await start("integration-profile");
      const codex = join(root, "integrations", ".codex");
      const skill = join(codex, "skills", "relay-session", "SKILL.md");
      const hooks = join(codex, "hooks.json");
      const install = async (action, skipped) => {
        await wizard.locator('[data-action="' + action + '"]').click();
        await wizard
          .locator("#result")
          .filter({ hasText: "건너뜀 " + skipped + "건" })
          .waitFor();
      };
      await install("skills", 0);
      assert.match(await readFile(skill, "utf8"), /relay-session/);
      await install("hooks", 0);
      assert.match(await readFile(hooks, "utf8"), /relay-hook-codex/);
      await writeFile(skill, "custom");
      await writeFile(hooks, "{");
      await install("skills", 1);
      await install("hooks", 2);
      assert.equal(await readFile(skill, "utf8"), "custom");
      assert.equal(await readFile(hooks, "utf8"), "{");
      await browser.close();
      console.log("Preview isolated hooks and skills installed, conflicts retained and reported");
      return;
    }
    const other = launch(cli, ["web", "--port", String(before), "--data-dir", data], { RELAY_DATA_DIR: data });
    const health = () => fetch(base + "/api/v1/health").catch(() => null);
    await wait(health, "external");
    const external = await start("external");
    await external.wizard.locator('#health[data-state="ok"]').waitFor();
    assert(await external.wizard.locator("#port-form").isHidden());
    await assert.rejects(
      external.wizard.evaluate(
        (next) => window.__TAURI_INTERNALS__.invoke("change_port", { before: window.initialPort, next }),
        await port(),
      ),
      /이 앱이 시작/,
    );
    if (process.argv.includes("--manage")) {
      await external.wizard.locator("#restart").click();
      await external.wizard.getByText("외부 서버에 다시 연결했습니다.").waitFor();
    }
    assert.equal(Number((await health()).headers.get("Relay-Pid")), other.pid);
    await external.browser.close();
    await stopChildren();
    await wait(async () => !(await health()), "external stopped");
    await wait(async () => !(await fetch(endpoint + "/json/version").catch(() => null)), "external CDP stopped");
    console.log("external port unchanged OK");
    const { main, pages, browser, change, wizard } = await start("owned");
    if (process.argv.includes("--manage")) {
      const manage = (page, action) =>
        page.evaluate((action) => window.__TAURI_INTERNALS__.invoke("manage_server", { action }), action);
      await wizard.locator('#health[data-state="ok"]').waitFor();
      const pid = (await health()).headers.get("Relay-Pid");
      await assert.rejects(manage(main, "status"));
      await assert.rejects(manage(wizard, "flush"));
      await assert.rejects(manage(wizard, "arbitrary"));
      await wizard.locator("#tray").uncheck();
      await wizard.getByText("닫기 동작을 저장했습니다.").waitFor();
      await wizard.locator("#restart").click();
      await wizard.getByText("서버를 다시 시작했습니다.").waitFor({ timeout: 18000 });
      const updated = await health();
      assert.equal(updated.status, 200);
      assert.notEqual(updated.headers.get("Relay-Pid"), pid);
      const state = await manage(wizard, "status");
      assert.equal(state.tray, false);
      assert.equal(state.owned, true);
      assert(!JSON.stringify(state).includes(data));
      await wizard.locator('[data-action="main"]').click();
      await wait(() => wizard.isClosed(), "settings closed");
      console.log("management scope, local flush denied, preferences and owned restart OK");
      await browser.close();
      return;
    }
    const next = await port();
    assert(
      await main.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke("change_port", { before: 1111, next: 2222 }).then(
          () => false,
          () => true,
        ),
      ),
    );
    assert.match(await change(debug), /사용 중/);
    await main.evaluate(() => localStorage.setItem("relay-notes-pending-v1", "pending-test"));
    assert.match(await change(next), /미전송/);
    await main.evaluate(() => {
      localStorage.removeItem("relay-notes-pending-v1");
      localStorage.setItem("trial", "포트 전환 상태");
      localStorage.setItem(
        "relay-chat-drafts-v1",
        JSON.stringify({ trial: { text: "보내지 않은 글", files: [], links: [], at: Date.now() } }),
      );
    });
    console.log("port authority, occupied and unsent checks OK");
    const partial = await port();
    const block = "http://127.0.0.1:" + partial + "/dock-settings";
    let blocked = false;
    await main.context().route(block, (route) => {
      blocked = true;
      return route.abort();
    });
    const partialError = await change(partial);
    await main.context().unroute(block);
    assert(blocked);
    assert.match(partialError, /창을 준비하지 못/);
    assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "focused");
    assert.equal(JSON.parse(await readFile(config, "utf8")).webPort, before);
    console.log("one candidate page aborted, prior IPC restored OK");
    const stage = join(data, "port.tmp");
    await writeFile(stage, "busy");
    const failed = await change(next);
    assert.match(failed, /설정 파일을 저장하지 못/);
    assert.equal(await readFile(stage, "utf8"), "busy");
    await rm(stage);
    assert.equal(JSON.parse(await readFile(config, "utf8")).webPort, before);
    assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "focused");
    assert.equal(await main.evaluate(() => document.documentElement.inert), false);
    console.log("candidate save failure rollback OK");
    const changed = await change(next);
    assert.match(changed, /변경했습니다/);
    await wait(() => main.isClosed(), "old window retired");
    const current = "http://127.0.0.1:" + next;
    const updated = await wait(() => pages().find((p) => p.url() === current + "/"), "new main");
    assert.equal(pages().filter((p) => p.url().startsWith(current + "/")).length, 5);
    assert.equal(await updated.evaluate(() => localStorage.getItem("trial")), null);
    assert.equal(
      await updated.evaluate(() => JSON.parse(localStorage.getItem("relay-chat-drafts-v1")).trial.text),
      "보내지 않은 글",
    );
    assert.equal(await updated.evaluate(() => window.relayPreview.open("notes")), "focused");
    assert.equal(JSON.parse(await readFile(config, "utf8")).webPort, next);
    execFileSync(
      resolve("node_modules/bun/bin/bun.exe"),
      [
        "-e",
        `
      import {loadConfig} from "./src/config.ts";
      if(loadConfig().webPort!==${next}) process.exit(1);
    `,
      ],
      { env: { ...env, RELAY_DATA_DIR: data }, windowsHide: true, stdio: "ignore" },
    );
    assert.equal(await health(), null);
    let requests = 0;
    const previous = httpServer((_request, response) => {
      requests++;
      response.writeHead(403).end();
    });
    previous.listen(before, "127.0.0.1");
    await once(previous, "listening");
    try {
      await updated.evaluate((url) => fetch(url + "/").catch(() => null), base);
      await delay(400);
      assert.equal(requests, 0);
    } finally {
      previous.close();
    }
    await browser.close();
    console.log("five live windows, port settings, shared storage and retired HTTP OK");
  } finally {
    await stopChildren();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
async function windowChecks({ main, dock, panel, pages, find, base, checkErase }) {
  await dock.waitForFunction(() => document.documentElement.dataset.previewReady === "dock", undefined, {
    timeout: 6000,
  });
  await dock.evaluate(() => addEventListener("relay:dock-windows", (e) => (window.lastState = e.detail)));
  const activate = (app) =>
    dock.evaluate(
      (app) => window.__TAURI_INTERNALS__.invoke("dock", { action: "activate", data: { app }, scale: 1 }),
      app,
    );
  const open = (id) => main.evaluate((id) => window.relayPreview.open(id), id);
  const adjust = (action, data) =>
    panel.evaluate(({ action, data }) => window.__TAURI_INTERNALS__.invoke("panel", { action, data }), {
      action,
      data,
    });
  const ids = [
    "sessions",
    "activity",
    "office",
    "notes",
    "blueprint",
    "chat",
    "messenger",
    "bots",
    "tasks",
    "board",
    "calendar",
    "files",
    "calculator",
    "settings",
    "viewer",
  ];
  for (const id of ids) {
    const path = "/?window=" + id;
    if (!find(path)) assert.equal(await activate(id), "opened");
    if (id === "sessions") assert.equal(await activate(id), "ignored");
    const page = await wait(() => find(path), id);
    await page.locator('[data-shell="popout"]').waitFor({ timeout: 7000 });
    await page.locator("[data-popout-titlebar]").waitFor({ timeout: 4000 });
    await page.waitForFunction(() => document.documentElement.dataset.titlebar === "tauri", undefined, { timeout: 4000 });
    checkErase("app-" + id);
    for (const dark of [true, false]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), dark);
      await page.waitForFunction(async (dark) => {
        const state = await window.__TAURI_INTERNALS__.invoke("appearance", {});
        return state.glass && state.dark === dark && document.documentElement.dataset.nativeGlass === "1";
      }, dark, { timeout: 4000 });
    }
    assert.equal(await open(id), "focused");
    assert.equal(pages().filter((p) => p.url() === base + path).length, 1);
    if (id === "sessions") {
      await delay(650);
      assert.equal(await activate(id), "minimized");
      await dock.waitForFunction(() => window.lastState?.minimized.includes("sessions"), undefined, { timeout: 4000 });
      assert.equal(await activate(id), "focused");
      console.log("dock minimize and restore OK");
    }
    if (id === "viewer") continue;
    await page.evaluate(() => dispatchEvent(new Event("relay:preview-close", { cancelable: true })));
    await wait(() => page.isClosed(), id + " close");
  }
  console.log("13 windows opened, background erase, dark/light acrylic and reuse OK");
  const viewer = find("/?window=viewer");
  await viewer.keyboard.press("Escape");
  await wait(() => viewer.isClosed(), "viewer Escape");
  await dock.waitForFunction(() => window.lastState?.open.length === 0, undefined, { timeout: 4000 });
  console.log("app close and dock state OK");
  const changed = await adjust("set", { change: { side: "left", size: 200, autoHide: true } });
  assert.equal(changed.settings.size, 64);
  await dock.waitForFunction(() => innerHeight > innerWidth && window.lastState?.look.side === "left", undefined, {
    timeout: 4000,
  });
  await adjust("mode", { mode: "desktop" });
  await main.waitForFunction(() => document.documentElement.dataset.desktopShell === "desktop", undefined, {
    timeout: 4000,
  });
  await adjust("mode", { mode: "dock" });
  await adjust("reset", {});
  await dock.waitForFunction(() => innerHeight < innerWidth && !window.lastState?.autoHide, undefined, {
    timeout: 4000,
  });
  console.log("dock side, limits, desktop mode and reset OK");
}
async function centralChatCheck() {
  const server = httpServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/health") return res.end(JSON.stringify({ kind: "relay-remote", apiVersion: 1 }));
    res.writeHead(404).end("{}");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const remote = { url: "http://127.0.0.1:" + server.address().port, token: crypto.randomUUID(), deviceId: crypto.randomUUID(), deviceName: "PC2" };
    await liveCheck(remote);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function liveCheck(remote) {
  const local = await port();
  const base = "http://127.0.0.1:" + local;
  const upgrade = process.argv.includes("--live-update");
  const cli = join(dir, "relay.exe");
  const liveProfile = join(dir, "live-profile");
  await mkdir(data, { recursive: true });
  await copyFile(upgrade ? process.argv[process.argv.indexOf("--live-update") + 1] : "dist/relay.exe", cli);
  await writeFile(
    join(data, "config.json"),
    JSON.stringify({
      schemaVersion: 2,
      mode: remote ? "remote" : "local",
      remote,
      webHost: "127.0.0.1",
      webPort: local,
      retentionDays: 30,
      bots: { native: { enabled: false } },
      holidayApiKey: "trial-only",
    }),
  );
  const debug = await port();
  const endpoint = "http://127.0.0.1:" + debug;
  const args = upgrade ? ["--restore-apps=notes"] : [];
  const external = process.argv.includes("--external");
  if (external) {
    launch(cli, ["web", "--port", String(local), "--data-dir", data]);
    await wait(() => fetch(base + "/api/v1/health").catch(() => null), "external Relay");
  }
  const app = launch("desktop-tauri/target/debug/relay-preview.exe", args, {
    ...(remote ? { RELAY_ALLOW_HTTP: "1" } : {}),
    RELAY_DATA_DIR: data,
    RELAY_TAURI_PROFILE: liveProfile,
    RELAY_CLI_PATH: cli,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
  });
  const health = await wait(
    () => fetch(base + "/api/v1/health", { redirect: "manual", signal: AbortSignal.timeout(1500) }).catch(() => null),
    "live server",
  );
  assert.equal(health.status, 200);
  const serverPid = Number(health.headers.get("Relay-Pid"));
  const before = await health.json();
  assert(serverPid > 0);
  await wait(() => fetch(endpoint + "/json/version").catch(() => null), "live WebView2");
  // 기본 연결은 모든 화면을 늘 보이는 상태로 붙잡아 두므로, 숨은 창이 쉬는지 볼 수 없다.
  const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const find = (path) => pages().find((page) => page.url() === base + path);
  const main = await wait(() => find("/"), "live main");
  await main.waitForFunction(
    () => window.relayPreview?.version === 1 && document.documentElement.dataset.desktopShell === "desktop",
    undefined,
    { timeout: 8000 },
  );
  if (remote) {
    const config = async () => JSON.parse(await readFile(join(data, "config.json"), "utf8"));
    const original = await config();
    await main.evaluate(() => window.relayPreview.open("settings"));
    const settings = await wait(() => find("/?window=settings"), "chat settings");
    await settings.getByRole("button", { name: "채팅 저장소 설정" }).click({ timeout: 10000 });
    const wizard = await wait(() => pages().find((p) => p.url() === "http://tauri.localhost/port.html"), "chat storage");
    wizard.setDefaultTimeout(15000);
    await wizard.locator("#chat-location").filter({ hasText: "이 PC" }).waitFor();
    const button = wizard.locator("#chat-enable");
    const legacy = process.argv.includes("--local-chat");
    if (legacy) {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(join(data, "relay.db"));
      db.exec("INSERT INTO chat_threads(id,adapter_id,target_id,created_at,updated_at,last_message_at) VALUES('fixture','native','fixture',1,1,1)");
      db.close();
    } else if (process.argv.includes("--saved-chat")) {
      execFileSync(cli, ["storage", "activate", "--chat", "central-postgres", "--data-dir", data], {
        env: { ...env, RELAY_ALLOW_HTTP: "1" }, windowsHide: true, stdio: "ignore",
      });
      await wizard.locator('[data-action="status"]').click();
      await button.filter({ hasText: "다시 시작해 적용" }).waitFor();
    }
    await button.click();
    await wizard.locator("#chat-result[data-state]").filter({ hasText: legacy ? "이관" : "적용했습니다" }).waitFor();
    const after = await config();
    assert.deepEqual(after.remote, original.remote);
    const running = await (await fetch(base + "/api/v1/health")).json();
    if (legacy) {
      assert.deepEqual(after, original);
      assert.equal(running.storage, null);
    } else {
      assert.deepEqual(running.storage, { general: "central-postgres", chat: "central-postgres" });
      assert.equal(after.storage.chat, "central-postgres");
      assert.equal(await button.isHidden(), true);
      await settings.locator("#storage-info .settings-row").filter({ hasText: "채팅 저장소" }).filter({ hasText: "중앙 서버" }).waitFor({ timeout: 10000 });
    }
    await browser.close();
    console.log("Central chat settings OK", legacy ? "local data protected" : "active");
    return;
  }
  // 두 번째 운영 실행은 잠금을 감지하고 기존 인스턴스를 깨운 뒤 종료해야 한다.
  const second = spawn(resolve("desktop-tauri/target/debug/relay-preview.exe"), [], {
    env: { ...env, RELAY_DATA_DIR: data, RELAY_TAURI_PROFILE: liveProfile, RELAY_CLI_PATH: cli },
    windowsHide: true,
    stdio: "ignore",
  });
  const [secondCode] = await once(second, "exit");
  assert.equal(secondCode, 0);
  const afterHealth = await fetch(base + "/api/v1/health", { redirect: "manual" });
  assert.equal(Number(afterHealth.headers.get("Relay-Pid")), serverPid);
  // 팝아웃 창과 서버 설정(manage_server) 동작 확인
  if (upgrade) await wait(() => find("/?window=notes"), "restored notes");
  assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), upgrade ? "focused" : "opened");
  const notes = await wait(() => find("/?window=notes"), "live notes");
  await notes.locator('[data-shell="popout"]').waitFor({ timeout: 7000 });
  // 최소화한 창만 그리기를 멈춘다. 떠 있는 앱 창과, 숨은 채 알림을 맡는 독바는 그대로다.
  const seen = () => Promise.all([main, notes, find("/dock")].map((page) => page.evaluate(() => document.visibilityState)));
  const turn = (action, data = null) =>
    main.evaluate((args) => window.__TAURI_INTERNALS__.invoke("app_window", args), { action, data });
  await turn("minimize");
  await wait(async () => (await seen())[0] === "hidden", "minimized main stops drawing");
  assert.deepEqual(await seen(), ["hidden", "visible", "visible"]);
  await turn("shell", { mode: "desktop" });
  await wait(async () => (await seen())[0] === "visible", "restored main draws again");
  if (external) {
    await main.evaluate(() => window.relayPreview.open("settings"));
    const settings = await wait(() => find("/?window=settings"), "settings window");
    await settings.getByRole("button", { name: "서버 설정", exact: true }).click({ timeout: 8000 });
  } else await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("show_port", {}));
  const portPage = await wait(
    () => pages().find((p) => p.url() === "http://tauri.localhost/port.html"),
    "live port settings",
  );
  const status = await portPage.evaluate(() => window.__TAURI_INTERNALS__.invoke("manage_server", { action: "status" }));
  assert.equal(status.port, local);
  assert.equal(status.owned, !external);
  assert.equal(status.remote, false);
  if (!upgrade) {
    assert.equal(status.canRegister, true);
    assert.equal("token" in status.connection, false);
    const original = await readFile(join(data, "config.json"), "utf8");
    await portPage.locator('#pick-local[aria-pressed="true"]').waitFor({ timeout: 8000 });
    assert(await portPage.locator("#url").isHidden());
    await portPage.locator("#pick-remote").click();
    await portPage.locator("#url").fill("http://relay.example.com");
    await portPage.locator("#device").fill("Test PC");
    await portPage.locator("#token").fill("invalid");
    await portPage.locator("#connect").click();
    await portPage.locator("#storage-result").filter({ hasText: "HTTPS" }).waitFor({ timeout: 8000 });
    assert.equal(await portPage.locator("#token").inputValue(), "");
    assert.equal(await readFile(join(data, "config.json"), "utf8"), original);
  }
  if (upgrade) {
    const run = (action, pid) => execFileSync(cli, ["web", action, "--port", String(local), "--data-dir", data], {
      env: { ...env, RELAY_CLOSE_EXPECTED_PID: String(pid) }, windowsHide: true, stdio: "ignore", timeout: 30000,
    });
    await rename(cli, cli + ".old");
    await copyFile("dist/relay.exe", cli);
    run("--reload", serverPid);
    const response = await wait(() => fetch(base + "/api/v1/health", { redirect: "manual", signal: AbortSignal.timeout(1500) }).catch(() => null), "replacement health");
    const after = await response.json();
    const replacement = Number(response.headers.get("Relay-Pid"));
    assert(replacement > 0 && replacement !== serverPid && resolve(after.dataDirectory) === resolve(data));
    try {
      assert.notEqual(before.build, after.build, "supply a previous CLI build to --live-update");
      assert.equal(after.appVersion, pkg.version);
      console.log("isolated CLI replacement", before.appVersion, "->", after.appVersion);
      const connected = await portPage.evaluate(async () => {
        for (let i = 0; i < 60; i++) {
          const state = await window.__TAURI_INTERNALS__.invoke("manage_server", { action: "status" }).catch(() => null);
          if (state && !state.owned) return state.version;
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        return null;
      });
      assert.equal(connected, after.appVersion, "new CLI not reconnected as external");
      await notes.locator(".relay-caption [aria-label='닫기']").click({ timeout: 5000 });
      await wait(() => notes.isClosed(), "notes close after update");
      assert.equal(await main.evaluate(() => window.relayPreview.open("notes")), "opened");
      await wait(() => find("/?window=notes"), "notes reopen after update");
      const current = await fetch(base + "/api/v1/health");
      assert.equal(Number(current.headers.get("Relay-Pid")), replacement);
      console.log("external ownership, original notes close, reopen and unchanged replacement PID OK");
    } finally {
      run("--close", replacement);
    }
  }
  await browser.close();
  assert.equal(app.exitCode, null);
  console.log("live operational mode (config, server launch, lock, desktop default, popout, manage) OK");
}

const deadline = setTimeout(async () => {
  console.error("trial timed out");
  process.exitCode = 1;
  await stopChildren();
}, 180_000);
try {
  if (process.argv.includes("--live-chat")) {
    await centralChatCheck();
  } else if (process.argv.includes("--live") || process.argv.includes("--live-update")) {
    await liveCheck();
  } else if (process.argv.includes("--runtime")) {
    await mkdir(data, { recursive: true });
    await copyFile("dist/relay.exe", join(dir, "relay.exe"));
    await runtimeChecks();
  } else if (process.argv.includes("--recover-main") || process.argv.includes("--dock-startup")) {
    await recoveryCheck();
  } else if (process.argv.includes("--activation")) {
    await activationCheck();
  } else if (process.argv.includes("--startup")) {
    await startupCheck();
  } else if (process.argv.includes("--storage")) {
    await remoteChecks();
  } else if (process.argv.includes("--manage-remote")) {
    await remoteQueueCheck();
  } else if (
    process.argv.includes("--manage") ||
    process.argv.includes("--server-lifecycle") ||
    process.argv.includes("--server-work") ||
    process.argv.includes("--integrations") ||
    process.argv.includes("--wallpaper")
  ) {
    await portChecks();
  } else if (process.argv.includes("--pins")) {
    const { http } = await check();
    await stopChildren();
    await check(http);
  } else if (
    process.argv.includes("--drop-limits") ||
    process.argv.includes("--panels") ||
    process.argv.includes("--displays") ||
    process.argv.includes("--dock-frame") ||
    process.argv.includes("--dock-fullscreen") ||
    process.argv.includes("--recover-dock") ||
    process.argv.includes("--windows") ||
    process.argv.includes("--glass-modes") ||
    process.argv.includes("--desktop-glass") ||
    process.argv.includes("--appearance") ||
    process.argv.includes("--caption") ||
    process.argv.includes("--work-area") ||
    process.argv.includes("--menubar-drag") ||
    process.argv.includes("--viewer-close") ||
    process.argv.includes("--hidden-inbox") ||
    process.argv.includes("--icons") ||
    process.argv.includes("--folder") ||
    process.argv.includes("--inbox") ||
    process.argv.includes("--links")
  ) {
    await check();
  } else {
    await portChecks();
    const { http: previous, noteId } = await check();
    await stopChildren();
    let requests = 0;
    const old = httpServer((_request, response) => {
      requests++;
      response.writeHead(403).end();
    });
    old.listen(previous, "127.0.0.1");
    await once(old, "listening");
    try {
      await check(previous, noteId);
      assert.equal(requests, 0);
      console.log("previous port blocked, current port usable");
    } finally {
      old.close();
    }
    await stopChildren();
    await runtimeChecks();
    await remoteChecks();
  }
} finally {
  clearTimeout(deadline);
  await stopChildren();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
