import { chromium } from "@playwright/test";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.setContent("<html><body>blank</body></html>");
const gaps = await page.evaluate(() => new Promise((resolve) => { const g = []; let last = performance.now(); const end = last + 2000; const tick = (now) => { g.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else resolve(g); }; requestAnimationFrame(tick); }));
console.log("blank avg", (gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1), "frames", gaps.length);
await browser.close();
