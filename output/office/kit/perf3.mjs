import { chromium } from "@playwright/test";
const [url] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2000);
const found = await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => { const s = getComputedStyle(e); return (s.backdropFilter && s.backdropFilter !== "none"); })
  .map((e) => ({ tag: e.tagName, cls: String(e.className).slice(0, 60), filter: getComputedStyle(e).backdropFilter, visible: e.getBoundingClientRect().width > 0 })));
console.log(JSON.stringify(found, null, 0));
const measure = () => page.evaluate(() => new Promise((resolve) => { const g = []; let last = performance.now(); const end = last + 2500; const tick = (now) => { g.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else resolve(g); }; requestAnimationFrame(tick); }));
const avg = (g) => (g.reduce((a, b) => a + b, 0) / g.length).toFixed(1);
console.log("all", avg(await measure()));
for (const sel of [".window[data-window=office]", ".menubar, #menubar, header", ".dock"]) {
  await page.evaluate((sel) => document.querySelectorAll(sel).forEach((e) => { e.style.backdropFilter = "none"; e.style.webkitBackdropFilter = "none"; }), sel);
  console.log("without", sel, avg(await measure()));
}
await browser.close();
