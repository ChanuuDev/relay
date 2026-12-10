// 사옥마다 일하는 책상과 로비를 확대해 찍는다.  node shot-sit.mjs <url> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
const [url, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.waitForTimeout(1500); await page.locator('.dock-item[aria-label="사무실"]').click({ force: true });
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
const spots = { "야간 본사": [[0.56, 0.84]], "자작나무 사옥": [[0.17, 0.66]], "오크 사옥": [[0.5, 0.9]] };
for (const [name, points] of Object.entries(spots)) {
  await win.getByRole("radio", { name }).click();
  await page.waitForTimeout(2500);
  const stage = await page.locator(".office-stage").boundingBox();
  await page.screenshot({ path: path.join(outDir, `sit-${name}-full.png`), clip: stage });
  for (const [index, [fx, fy]] of points.entries()) {
    await page.mouse.move(stage.x + stage.width * fx, stage.y + stage.height * fy);
    for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(60); }
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(outDir, `sit-${name}-${index}.png`), clip: stage });
    await win.getByRole("button", { name: "전체 보기" }).click();
    await page.waitForTimeout(300);
  }
}
console.log(JSON.stringify({ errors }));
await browser.close();
