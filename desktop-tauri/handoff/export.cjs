// 격리된 Electron 사용자 데이터만 연다. 운영 앱 프로필 경로를 인수로 받지 않는다.
const { app, BrowserWindow } = require("electron");
const { readFileSync, lstatSync, realpathSync } = require("node:fs");
const { join, dirname, resolve, basename } = require("node:path");
const { tmpdir } = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const root = dirname(resolve(process.env.RELAY_DATA_DIR || "."));
const port = Number(process.env.RELAY_TRIAL_PORT);
const profile = join(root, "electron-profile");
if (
  process.env.RELAY_HIDDEN_DESKTOP !== "1" ||
  !/^relay-trial-[\w-]+$/.test(basename(root)) ||
  realpathSync(dirname(root)) !== realpathSync(tmpdir()) ||
  [root, profile, join(root, "data")].some((p) => lstatSync(p).isSymbolicLink()) ||
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535
)
  throw Error("trial only");
app.setPath("userData", profile);
app.setPath("sessionData", profile);
if (!app.requestSingleInstanceLock()) app.exit(3);
const url = "http://127.0.0.1:" + port + "/api/v1/health";
const script = (name) => readFileSync(join(__dirname, "..", "src", name), "utf8");

async function exportTrial() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const page = window.webContents;
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-navigate", (event) => event.preventDefault());
  page.on("will-redirect", (event) => event.preventDefault());
  const probe = async () => {
    const res = await fetch(url, { redirect: "error" });
    const health = await res.json();
    if (!res.ok || !Number(res.headers.get("Relay-Pid"))) throw Error();
    if ((health.mode ?? "local") !== "local" || health.remote) throw Error();
    if (
      realpathSync.native(health.dataDirectory).toLowerCase() !== realpathSync.native(join(root, "data")).toLowerCase()
    )
      throw Error("scope");
    return Number(res.headers.get("Relay-Pid"));
  };
  const pid = await probe();
  await window.loadURL(url);
  if (page.getURL() !== url || (await probe()) !== pid) throw Error("origin");
  if (process.argv.includes("--seed-fixture")) {
    await page.executeJavaScript(readFileSync(join(__dirname, "seed.js"), "utf8"));
    page.session.flushStorageData();
    window.destroy();
    return 0;
  }
  if (process.argv.includes("--restore-fixture")) {
    const fixture = require("./restore-fixture.cjs");
    await fixture(page, process.argv.at(-1));
    page.session.flushStorageData();
    window.destroy();
    return 0;
  }
  const settings = await page.executeJavaScript(script("switch/snapshot.js"));
  if (!settings) throw Error("unsettled");
  await page.executeJavaScript(script("wallpaper.js"));
  const images = await page.executeJavaScript(`(async()=>{
    const api=window.__relayWallpapers, rows=await api.inspect();
    if(rows.reduce((n,item)=>n+item.size,0)>48*1024*1024) throw Error("size");
    const images=[];
    for(const [index,meta] of rows.entries()){
      const chunks=[];
      for(let offset=0;offset<meta.size;offset+=393216) chunks.push(await api.chunk(index,offset,393216));
      images.push({meta,chunks});
    }
    if(!await api.verify()) throw Error("changed");
    return images;
  })()`);
  if (
    (await probe()) !== pid ||
    JSON.stringify(settings) !== JSON.stringify(await page.executeJavaScript(script("switch/snapshot.js")))
  )
    throw Error("changed");
  const returning = process.argv.includes("--return");
  const reenter = process.argv.includes("--reenter");
  if (returning && reenter) throw Error("direction");
  if (!returning) window.destroy();
  const child = spawn(
    join(__dirname, "..", "target", "debug", "relay-preview.exe"),
    [returning ? "--trial-return" : reenter ? "--trial-reenter" : "--trial-handoff"],
    {
      windowsHide: true,
      stdio: ["pipe", returning || reenter ? "pipe" : "ignore", "ignore"],
      env: { ...process.env, RELAY_TRIAL_PORTABLE: "1", RELAY_TRIAL_PROFILE: join(root, "preview-webview") },
    },
  );
  child.stdin.on("error", () => {});
  const exit = once(child, "exit");
  const data = JSON.stringify({ format: 1, source: "electron", scope: basename(root), pid, port, settings, images });
  if (returning) {
    try {
      child.stdin.write(data + "\n");
      const restore = require("./restore.cjs");
      const applied = await restore(child.stdout, page, settings, script("switch/snapshot.js"));
      if (applied && (await probe()) === pid) {
        page.session.flushStorageData();
        window.destroy();
        child.stdin.end("ok");
      } else child.stdin.end();
    } finally {
      if (!child.stdin.writableEnded) child.stdin.end();
    }
  } else child.stdin.end(data);
  return (await exit)[0] ?? 7;
}
app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(exportTrial)
  .then(
    (code) => app.exit(code),
    () => app.exit(7),
  );
