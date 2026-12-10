import { chromium } from "@playwright/test";

const [url] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (error) => console.log("pageerror", error.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2500);
const id = await win.locator("[data-office-agent]", { hasText: "인계 대기" }).first().getAttribute("data-office-agent");
console.log("target", id);
for (let round = 0; round < 8; round++) {
  const button = win.locator(`[data-office-agent="${id}"]`);
  await button.focus();
  const detail = win.locator(".office-bubble");
  await detail.waitFor({ state: "visible" });
  await page.waitForTimeout(120);
  const box = await detail.boundingBox();
  await button.blur();
  const start = { x: box.x + box.width / 2, y: box.y + box.height + 30 };
  await page.mouse.move(start.x, start.y);
  await page.waitForTimeout(50);
  const hovering = await page.locator(".office-stage").getAttribute("data-hovering");
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) await page.mouse.move(start.x - step * 15, start.y - step * 8);
  await page.waitForTimeout(60);
  const dragging = await page.locator(".office-stage").getAttribute("data-dragging");
  // 같은 방에 다시 놓아 제자리로 돌려보낸다.
  await page.mouse.move(start.x, start.y + 10);
  await page.mouse.up();
  console.log(round, "hovering", hovering, "dragging", dragging, "start", Math.round(start.x), Math.round(start.y));
  await page.waitForTimeout(1500);
}
await browser.close();
