// 홀 세션 하나를 끌어 WORKING 빈 칸 위에 들고 있는 모습과 놓은 뒤를 찍는다. node drag.mjs <url> <W> <H> <tx> <ty>
import { chromium } from "@playwright/test";
const [url, W, H, tx, ty] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.locator('.office-buildings [data-building="night"]').click();
await page.waitForTimeout(3000);
const stage = await page.locator(".office-stage").boundingBox();
const fit = Math.min(stage.width / Number(W), stage.height / Number(H));
const screen = (x, y) => ({ x: stage.x + (stage.width - Number(W) * fit) / 2 + x * fit, y: stage.y + (stage.height - Number(H) * fit) / 2 + y * fit });
// 홀 세션: 기록 말풍선 아래가 몸이다.
const button = page.locator("[data-office-agent]", { hasText: "handoff 작업 2" });
await button.focus();
await page.waitForTimeout(400);
const bubble = await page.locator(".office-bubble").boundingBox();
await button.blur();
const start = { x: bubble.x + bubble.width / 2, y: bubble.y + bubble.height + 30 };
await page.mouse.move(start.x, start.y);
await page.mouse.down();
const target = screen(Number(tx), Number(ty) - 56);
for (let i = 1; i <= 15; i++) { await page.mouse.move(start.x + (target.x - start.x) * i / 15, start.y + (target.y - start.y) * i / 15); await page.waitForTimeout(30); }
await page.waitForTimeout(300);
await page.screenshot({ path: "output/office/kit/shots/drag-hold.png", clip: stage });
await page.mouse.up();
await page.waitForTimeout(600); console.log("toast:", await page.locator(".office-toast").textContent().catch(() => "none")); await page.waitForTimeout(3500);
await page.screenshot({ path: "output/office/kit/shots/drag-after.png", clip: stage });
console.log(await button.textContent(), JSON.stringify(errors));
await browser.close();
