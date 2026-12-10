// 홀·로비 대화 확인: 20초 동안 1초마다 대화 말풍선이 보이는 순간을 찾아 찍는다.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir] = process.argv.slice(2);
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
const stage = await page.locator(".office-stage").boundingBox();
await page.mouse.move(stage.x + 5, stage.y + stage.height - 5);
let shots = 0;
for (let i = 0; i < 26 && shots < 4; i++) {
  await page.waitForTimeout(1000);
  const lines = await page.locator('.office-talk[data-kind="chat"]').evaluateAll((nodes) => nodes.filter((node) => getComputedStyle(node).visibility === "visible").map((node) => node.textContent));
  if (lines.length) {
    console.log(i, lines);
    await page.screenshot({ path: path.join(outDir, `chat-${shots++}.png`), clip: { x: stage.x + stage.width * 0.25, y: stage.y + stage.height * 0.3, width: stage.width * 0.5, height: stage.height * 0.7 } });
  }
}
console.log(JSON.stringify({ errors }));
await browser.close();
