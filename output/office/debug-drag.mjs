import { chromium } from "@playwright/test";

const [url, name] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (error) => console.log("pageerror", error.message));
page.on("console", (message) => console.log("console", message.text()));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2500);
const button = win.locator("[data-office-agent]", { hasText: name });
console.log("buttons", await win.locator("[data-office-agent]").allTextContents());
await button.focus();
const box = await win.locator(".office-bubble").boundingBox();
await button.blur();
const start = { x: box.x + box.width / 2, y: box.y + box.height + 30 };
await page.evaluate(() => {
  for (const type of ["pointerdown", "pointermove", "pointerup"]) document.addEventListener(type, (event) => { if (type !== "pointermove" || Math.random() < 0.3) console.log(type, event.target.className, Math.round(event.clientX), Math.round(event.clientY), event.pointerId); }, true);
});
await page.mouse.move(start.x, start.y);
await page.waitForTimeout(200);
console.log("hovering", await page.locator(".office-stage").getAttribute("data-hovering"));
await page.mouse.down();
for (let step = 1; step <= 6; step++) { await page.mouse.move(start.x + step * 20, start.y - step * 10); await page.waitForTimeout(30); }
console.log("dragging", await page.locator(".office-stage").getAttribute("data-dragging"));
await page.mouse.up();
await browser.close();
