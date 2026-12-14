import { chromium } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  const server = launch(cli, ["web", "--port", String(http), "--data-dir", data]);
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
  const preview = launch("desktop-tauri/target/debug/relay-preview.exe", [], {
    RELAY_TRIAL_PORT: String(http),
    RELAY_TRIAL_PROFILE: join(dir, "profile-" + http),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + debug,
  });
  await wait(() => fetch(endpoint + "/json/version").catch(() => null), "WebView2");
  const browser = await chromium.connectOverCDP(endpoint);
  console.log("WebView2", browser.version());
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const find = (path) => pages().find((page) => page.url() === base + path);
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
    await wizard.locator("button").click();
    await wizard.locator("#error").waitFor({ timeout: 4000 });
    assert.match(await wizard.locator("#error").textContent(), /사용 중/);
    const created = join(initial, "data", "config.json");
    await assert.rejects(readFile(created), { code: "ENOENT" });
    const candidate = await port();
    await wizard.locator("#port").fill(String(candidate));
    const staging = join(initial, "data", "setup.tmp");
    await writeFile(staging, "existing");
    await wizard.locator("button").click();
    await wizard.getByText(/임시 설정 파일/).waitFor({ timeout: 10000 });
    assert.equal(await readFile(staging, "utf8"), "existing");
    await assert.rejects(readFile(created), { code: "ENOENT" });
    await wait(
      async () => !(await fetch("http://127.0.0.1:" + candidate + "/api/v1/health").catch(() => null)),
      "failed setup released server",
    );
    await rm(staging);
    await wizard.locator("button").click();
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
const deadline = setTimeout(async () => {
  console.error("trial timed out");
  process.exitCode = 1;
  await stopChildren();
}, 120_000);
try {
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
} finally {
  clearTimeout(deadline);
  await stopChildren();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
