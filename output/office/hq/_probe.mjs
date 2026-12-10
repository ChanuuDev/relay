import { chromium } from "@playwright/test";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto(process.argv[2]);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.waitForTimeout(1500);
await page.screenshot({ path: "output/office/hq/_probe.png" });
console.log(await page.locator('.dock-item[aria-label="사무실"]').evaluate((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return { r: [r.x, r.y, r.width, r.height], vis: s.visibility, op: s.opacity, disp: s.display }; }));
await browser.close();
