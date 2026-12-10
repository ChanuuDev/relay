// 사옥마다 사무실 창을 최대화해 찍는다.  node output/office/hq/shot-hq.mjs <url> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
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
for (const name of ["야간 본사", "자작나무 사옥", "오크 사옥"]) {
  await win.getByRole("radio", { name }).click();
  await page.waitForTimeout(2500);
  const stage = await page.locator(".office-stage").boundingBox();
  await page.screenshot({ path: path.join(outDir, `hq-${name}.png`), clip: stage });
  const picker = await page.locator(".office-buildings").boundingBox();
  await page.screenshot({ path: path.join(outDir, `picker-${name}.png`), clip: { x: picker.x - 12, y: picker.y - 12, width: picker.width + 24, height: picker.height + 24 } });
}
// 좁은 창에서 아이콘만 남는지
await win.locator(".window-title").dblclick();
await page.setViewportSize({ width: 700, height: 700 });
await page.waitForTimeout(800);
const box = await win.boundingBox();
await page.screenshot({ path: path.join(outDir, "narrow.png"), clip: box });
console.log(JSON.stringify({ errors }, null, 1));
await browser.close();
