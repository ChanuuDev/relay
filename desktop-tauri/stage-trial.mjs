// 운영 앱과 시험 앱을 숨김 데스크톱에 함께 띄워 서로 건드리지 않는지 본다: bun scripts/full-speed.ts node desktop-tauri/stage-trial.mjs [스크린샷 폴더]
// 운영은 임시 홈에 설치한 것처럼 꾸민 사본이다. 이 PC에 설치해 쓰는 Relay와 자료는 열지 않는다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";

if (process.env.RELAY_HIDDEN_DESKTOP !== "1") throw Error("Run via scripts/full-speed.ts");
const root = path.resolve(import.meta.dirname, "..");
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(path.join(tmpdir(), "relay-stage-trial-"));
const home = path.join(dir, "everyday"), local = path.join(home, "AppData", "Local"), roaming = path.join(home, "AppData", "Roaming");
const installed = path.join(local, "Programs", "RelayTauri"), bin = path.join(home, ".local", "bin"), data = path.join(home, ".relay"), candidate = path.join(dir, "candidate");
for (const folder of [installed, bin, data, roaming, candidate]) mkdirSync(folder, { recursive: true });
const cli = path.join(bin, "relay.exe"), app = path.join(installed, "Relay.exe"), release = path.join(root, "desktop-tauri", "target", "release");
for (const [from, to] of [["dist/relay.exe", cli], ["dist/relay.exe", path.join(candidate, "relay.exe")]]) copyFileSync(path.join(root, from), to);
for (const folder of [installed, candidate]) copyFileSync(path.join(release, "WebView2Loader.dll"), path.join(folder, "WebView2Loader.dll"));
copyFileSync(path.join(release, "relay-preview.exe"), app);
copyFileSync(path.join(release, "relay-preview.exe"), path.join(candidate, "Relay-App.exe"));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function wait(check, what, ms = 30_000) {
  for (const until = Date.now() + ms; Date.now() < until; await sleep(150)) { const value = await check(); if (value) return value; }
  throw Error(`기다리다 그만둠: ${what}`);
}
const freePort = async () => { const server = net.createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening"); const { port } = server.address(); server.close(); await once(server, "close"); return port; };
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(RELAY|CLAUDE|CODEX)/.test(key) || key === "RELAY_HIDDEN_DESKTOP"));
const env = { ...clean, USERPROFILE: home, HOME: home, LOCALAPPDATA: local, APPDATA: roaming, RELAY_SKIP_HOOK_INSTALL: "1" };
const relay = (args, more = {}) => {
  try { return JSON.parse(execFileSync(cli, [...args, "--json"], { env: { ...env, ...more }, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 })); }
  catch (error) { throw Error(`relay ${args.join(" ")}: ${error.stderr || error.message}`); }
};
const bun = path.join(root, "node_modules", "bun", "bin", "bun.exe");
const windows = () => JSON.parse(execFileSync(bun, [path.join(root, "desktop-tauri", "window-titles.ts")], { windowsHide: true, encoding: "utf8" }));
const health = async (port) => { const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(1500) }).catch(() => null); return response && { pid: Number(response.headers.get("Relay-Pid")), environment: response.headers.get("Relay-Environment"), started: response.headers.get("Relay-Started"), body: await response.json() }; };
const query = (key) => { try { return execFileSync("reg.exe", ["query", key, "/s"], { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return ""; } };
/** 이 PC의 자동 실행·링크 등록과, 꾸민 운영 홈의 파일. 시험 환경을 다룬 앞뒤로 같아야 한다. */
function everyday() {
  const files = [];
  const walk = (folder) => { for (const name of readdirSync(folder)) { const at = path.join(folder, name);
    // 화면 저장소·그래픽 캐시와 로그·자료 DB는 운영 앱이 스스로 쓴다. 앱 자료 폴더에서는 설치한 프로그램만 본다.
    if ((path.dirname(at) === local && name !== "Programs") || /relay\.db|[\\/]logs[\\/]?|\.lock$|tauri-windows/.test(at)) continue;
    if (statSync(at).isDirectory()) walk(at); else files.push(`${path.relative(home, at)}:${createHash("sha256").update(readFileSync(at)).digest("hex").slice(0, 16)}`); } };
  walk(home);
  return { files: files.sort(), run: query("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"), protocol: query("HKCU\\Software\\Classes\\relay") };
}

const children = [];
let failed = true;
try {
  const productionPort = await freePort(), stagePort = await freePort(), debug = [await freePort(), await freePort()];
  writeFileSync(path.join(data, "config.json"), JSON.stringify({ schemaVersion: 2, mode: "local", webPort: productionPort, retentionDays: 30 }));
  const production = spawn(app, [], { env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debug[0]}` }, stdio: "ignore" });
  children.push(production);
  const before = await wait(() => health(productionPort), "운영 서버");
  assert.equal(before.environment, "production");
  await wait(() => windows().some((item) => item.pid === production.pid && item.title === "Relay"), "운영 창");
  const snapshot = everyday();

  // 설치하고 연다. 평소 쓰는 relay 명령으로 부른다.
  const placed = relay(["stage", "install", candidate]);
  assert.equal(placed.active, true);
  assert(placed.shortcut && existsSync(placed.shortcut) && placed.shortcut.startsWith(roaming), "시작 메뉴 바로가기");
  rmSync(placed.shortcut); // 아래 앞뒤 비교에서 뺀다. 지우는 일은 stage remove가 다시 본다.
  relay(["stage", "data", "new", "gen-1"]);
  const stage = path.join(local, "RelayStage");
  const config = path.join(stage, "data", "gen-1", "config.json");
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), webPort: stagePort }));
  const opened = relay(["stage", "open"], { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debug[1]}` });
  assert.equal(opened.port, stagePort);
  assert.equal(opened.desktop, true);
  const trial = await health(stagePort);
  assert.match(trial.environment, /^staging:stage-/);
  assert.equal(path.resolve(trial.body.dataDirectory), path.join(stage, "data", "gen-1"));
  const status = relay(["stage", "status"]);
  assert.equal(status.running.desktop.length, 1);
  const stagePid = status.running.desktop[0];
  await wait(() => windows().some((item) => item.pid === stagePid && item.title === "Relay 시험"), "시험 창의 제목");
  assert(windows().some((item) => item.pid === production.pid && item.title === "Relay"));
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debug[1]}`);
  const page = await wait(() => browser.contexts().flatMap((context) => context.pages()).find((item) => item.url() === `http://127.0.0.1:${stagePort}/`), "시험 본 창");
  await page.waitForFunction(() => document.documentElement.dataset.environment === "staging" && document.documentElement.dataset.desktopShell);
  if (shots) await page.screenshot({ path: path.join(shots, "stage-main.png") });
  // 시작 설정은 시험 앱에서 켤 수 없다.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("relay:set-startup", { detail: { on: true } })));
  await page.evaluate(() => window.relayPreview.open("notes"));
  await wait(() => windows().some((item) => item.pid === stagePid && /· Relay 시험$/.test(item.title)), "시험 메모 창의 제목");
  await browser.close();

  // 파일을 바로 열어도 운영 자리로 가지 않고 같은 시험 앱이 앞으로 온다.
  const exe = path.join(stage, "releases", placed.candidate.id, "desktop", "RelayStage.exe");
  const direct = spawn(exe, [], { env, stdio: "ignore" });
  const [code] = await once(direct, "exit");
  assert.equal(code, 0);
  assert.deepEqual(relay(["stage", "status"]).running.desktop, [stagePid]);
  // 값이 어긋나면 열지 않는다. 안내 창만 뜨고 운영 자료에는 닿지 않는다.
  const wrong = spawn(exe, [], { env: { ...env, RELAY_STAGE_LAUNCH: "1", RELAY_DATA_DIR: data, RELAY_TAURI_PROFILE: path.join(local, "RelayTauri", "webview"), RELAY_CLI_PATH: cli, RELAY_USER_HOME: home }, stdio: "ignore" });
  children.push(wrong);
  await wait(() => windows().some((item) => item.pid === wrong.pid && /시작 확인/.test(item.title)), "안내 창");
  assert.match(JSON.parse(readFileSync(path.join(stage, "last-start.json"), "utf8")).message, /자리 밖/);
  wrong.kill();
  // 쓰는 동안에는 후보를 바꾸거나 지울 수 없다.
  assert.throws(() => relay(["stage", "remove", "--all"]), /돌고 있습니다/);

  const closed = relay(["stage", "close"]);
  assert(closed.closed >= 1);
  assert.equal(await health(stagePort), null);
  // 다시 열고 닫는다.
  const again = relay(["stage", "open"]);
  assert.equal(again.port, stagePort);
  relay(["stage", "close"]);
  assert.equal(relay(["stage", "status"]).running.server, null);

  // 그동안 운영 앱과 서버는 같은 프로세스 그대로이고 파일·자동 실행·링크 등록도 같다.
  const after = await health(productionPort);
  assert.deepEqual([after.pid, after.started, after.environment], [before.pid, before.started, "production"]);
  assert.equal(production.exitCode, null);
  assert.deepEqual(everyday(), snapshot);
  relay(["stage", "use", placed.candidate.id]);
  relay(["stage", "remove", "--all"]);
  assert(!existsSync(stage) && !existsSync(placed.shortcut));
  assert.deepEqual(everyday(), snapshot);
  assert.equal((await health(productionPort)).pid, before.pid);

  // 업데이트가 쓰는 종료 부탁(--quit)은 운영 앱도 듣는다.
  const quit = spawn(app, ["--quit"], { env, stdio: "ignore" });
  await once(quit, "exit");
  await wait(() => production.exitCode !== null, "운영 앱 종료");
  assert.equal(await health(productionPort), null);
  failed = false;
  console.log("운영과 시험 앱 함께 실행, 설치·열기·직접 실행·잘못된 값·닫기·다시 열기·삭제 앞뒤로 운영 프로세스·파일·자동 실행·링크 같음 OK");
} finally {
  if (failed) console.error("창:", JSON.stringify(windows().filter((item) => /Relay/.test(item.title))));
  try { relay(["stage", "close", "--force"]); } catch { /* 이미 없다 */ }
  for (const child of children) if (child.exitCode === null) child.kill();
  await sleep(1500);
  for (let attempt = 0; ; attempt++) { try { rmSync(dir, { recursive: true, force: true }); break; } catch (error) { if (attempt > 20) { console.error(`남은 폴더: ${dir} (${error.code})`); break; } await sleep(300); } }
}
