// 큰 화면으로 사무실을 찍는다. node big.mjs <url> <out.png> [building] [wait] [w] [h]
import { chromium } from "@playwright/test";
const [url, out, building = "", wait = "3500", w = "2400", h = "1500"] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
if (building) { await page.locator(`.office-buildings [data-building="${building}"]`).click(); await page.waitForTimeout(800); }
await page.waitForTimeout(Number(wait));
const stage = await page.locator(".office-stage").boundingBox();
await page.screenshot({ path: out, clip: stage });
console.log(JSON.stringify({ errors }));
await browser.close();
