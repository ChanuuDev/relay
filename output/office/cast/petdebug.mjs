// 반려동물을 부른 뒤 울음 말풍선이 보이는지 0.1초마다 적는다.  node petdebug.mjs <url>
import { chromium } from "@playwright/test";

const [url] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2500);
await page.locator("[data-office-pet]").first().focus();
await page.keyboard.press("Enter");
for (let i = 0; i < 12; i++) {
  const state = await page.locator('.office-talk[data-kind="pet"]').evaluateAll((nodes) => nodes.map((node) => `${node.style.visibility}:${node.textContent}`).filter((text) => !text.startsWith("hidden")));
  console.log(i, JSON.stringify(state));
  await page.waitForTimeout(150);
}
console.log(JSON.stringify(errors));
await browser.close();
