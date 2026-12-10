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
await page.waitForTimeout(2500);
const talk = page.locator('.office-talk[data-kind="work"]').filter({ visible: true }).first();
const box = await talk.boundingBox();
const point = { x: box.x + box.width / 2, y: box.y + box.height + 30 };
await page.evaluate(() => {
  for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, (event) => console.log(type, event.target.className, event.clientX, event.clientY), true);
});

await page.mouse.move(point.x, point.y);
await page.waitForTimeout(300);
console.log("hovering", await page.locator(".office-stage").getAttribute("data-hovering"));
await page.mouse.down();
await page.waitForTimeout(80);
await page.mouse.up();
await page.waitForTimeout(600);
console.log("menu count", await page.locator(".office-menu").count(), await page.locator("[role=menu]").count());
const stage = await page.locator(".office-stage").boundingBox();
await page.screenshot({ path: "output/office/shots/act2/7-menu.png", clip: { x: point.x - 60, y: point.y - 120, width: 420, height: 380 } });
await page.locator(".office-menu [role=menuitem]", { hasText: "퇴근" }).click();
for (let i = 0; i < 8; i++) { await page.waitForTimeout(500); await page.screenshot({ path: `output/office/shots/act2/8-home-${i}.png`, clip: stage }); }
console.log("toast", await page.locator(".office-toast").textContent().catch(() => null));
console.log("legend", await page.locator(".office-legend").textContent());
await browser.close();
