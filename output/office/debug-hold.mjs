import { chromium } from "@playwright/test";

const [url] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (error) => console.log("pageerror", error.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2000);
const stage = await page.locator(".office-stage").boundingBox();
// 홀 가운데를 세 단계 확대한다.
await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height * 0.55);
for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(60); }
await page.waitForTimeout(500);
await page.screenshot({ path: "output/office/shots/act2/9-zoom-before.png", clip: stage });
// 확대한 화면에서 캐릭터를 찾는다: 격자로 훑어 커서가 grab이 되는 곳.
let found = null;
for (let y = stage.y + 100; y < stage.y + stage.height - 100 && !found; y += 14) {
  for (let x = stage.x + 200; x < stage.x + stage.width - 200; x += 14) {
    await page.mouse.move(x, y);
    if ((await page.locator(".office-stage").getAttribute("data-hovering")) !== null) { found = { x, y }; break; }
  }
}
console.log("found", found);
await page.mouse.down();
for (let i = 1; i <= 10; i++) { await page.mouse.move(found.x + i * 6, found.y - i * 4); await page.waitForTimeout(40); }
for (let i = 0; i < 4; i++) {
  await page.waitForTimeout(110);
  await page.screenshot({ path: `output/office/shots/act2/10-held-${i}.png`, clip: { x: found.x + 60 - 200, y: found.y - 40 - 200, width: 400, height: 330 } });
}
await page.mouse.up();
await page.waitForTimeout(150);
await page.screenshot({ path: "output/office/shots/act2/11-landing.png", clip: { x: found.x + 60 - 200, y: found.y - 40 - 200, width: 400, height: 330 } });
await browser.close();
