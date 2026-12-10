// 상태를 바꾼 세션이 일어나 걸어서 다른 구역에 앉는 과정을 연속으로 찍는다.
// node output/office/walk.mjs <url> <outDir> <dataDir> <providerSessionId> <status>
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir, dataDir, sessionId, status] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(1500);
const result = spawnSync("node_modules/bun/bin/bun.exe", ["run", "src/index.ts", "update", "--session-id", sessionId, "--status", status, "--summary", `상태를 ${status}로 바꿈`, "--data-dir", dataDir], { encoding: "utf8" });
console.log(result.status, result.stderr.slice(0, 300));
const stage = await page.locator(".office-stage").boundingBox();
for (let i = 0; i < 16; i++) {
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(outDir, `walk-${String(i).padStart(2, "0")}.png`), clip: stage });
}
console.log(JSON.stringify({ errors }));
await browser.close();
