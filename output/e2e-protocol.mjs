// 실제 Chromium 프로필에 "127.0.0.1:7593이 relay://를 항상 열어도 됨"을 미리 적어 두고,
// 서버를 끈 채 화면을 열면 relay:// 링크가 설치된 relay.exe를 깨워 서버가 다시 뜨는지 본다.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const PORT = 7593;
const origin = `http://127.0.0.1:${PORT}`;
const profile = path.resolve("output/e2e-profile");
rmSync(profile, { recursive: true, force: true });
mkdirSync(path.join(profile, "Default"), { recursive: true });
writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ protocol_handler: { allowed_origin_protocol_pairs: { [origin]: { relay: true } } } }));

const relay = (...args) => spawnSync("relay", args, { shell: true, encoding: "utf8" });
const health = async () => { try { return (await fetch(`${origin}/api/v1/health`, { signal: AbortSignal.timeout(1500) })).status; } catch { return 0; } };

const context = await chromium.launchPersistentContext(profile, { headless: false, viewport: { width: 1200, height: 800 } });
const page = await context.newPage();
const console_ = [];
page.on("console", (m) => { if (/relay:\/\//.test(m.text())) console_.push(m.text()); });
try {
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 });
  console.log("service worker controls the page; health", await health());
  console.log(relay("web", "--close", "--port", String(PORT)).stderr.trim());
  console.log("health after close", await health());
  await page.reload();
  await page.waitForSelector("html[data-server-launch]", { timeout: 15000 });
  console.log("launch attribute", await page.getAttribute("html", "data-server-launch"));
  let status = 0;
  for (let i = 0; i < 60 && !(status === 200); i++) { await page.waitForTimeout(500); status = await health(); }
  console.log("health after launch", status);
  await page.waitForFunction(() => document.querySelector("#connection-state")?.textContent === "연결됨", null, { timeout: 15000 }).then(() => console.log("page reconnected")).catch(() => console.log("page did not reconnect"));
  console.log("console:", console_);
} finally {
  await context.close();
  console.log(relay("web", "--close", "--port", String(PORT)).stderr.trim());
}
