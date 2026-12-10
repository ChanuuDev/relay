// 사무실 창 확인: 서버를 연 브라우저에서 사무실 창을 최대화해 열고, 몇 초 동안 걷기·앉기를 지켜본 뒤
// 전체·확대·말풍선 스크린샷을 남긴다.  node output/office/shot.mjs <url> <outDir> [label] [waitMs]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir, label = "office", wait = "3500", width = "1600", height = "1000", zx = "0.5", zy = "0.35", steps = "6"] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(Number(wait));
await page.screenshot({ path: path.join(outDir, `${label}-full.png`) });
const stage = await page.locator(".office-stage").boundingBox();
await page.screenshot({ path: path.join(outDir, `${label}-stage.png`), clip: stage });
const agents = await page.locator("[data-office-agent]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-office-agent")));
if (agents.length) {
  await page.locator("[data-office-agent]").first().focus();
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, `${label}-bubble.png`), clip: stage });
  await page.locator("[data-office-agent]").first().blur();
}
// 가운데를 세 번 확대해 도트가 그대로 커지는지 본다.
await page.mouse.move(stage.x + stage.width * Number(zx), stage.y + stage.height * Number(zy));
for (let i = 0; i < Number(steps); i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(60); }
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, `${label}-zoom.png`), clip: stage });
console.log(JSON.stringify({ agents: agents.length, errors }, null, 1));
await browser.close();
