// 기본 창 크기로 사옥마다 찍고, 프레임 간격(rAF)과 긴 작업을 잰다. node perf.mjs <url>
import { chromium } from "@playwright/test";
const [url] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
await page.locator(".office-stage[data-ready]").waitFor();
for (const b of ["night", "birch", "oak"]) {
  await page.locator(`.office-buildings [data-building="${b}"]`).click();
  await page.waitForTimeout(2500);
  const stats = await page.evaluate(() => new Promise((resolve) => {
    const gaps = []; let last = performance.now(); const end = last + 3000;
    const tick = (now) => { gaps.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else resolve(gaps); };
    requestAnimationFrame(tick);
  }));
  stats.sort((a, b) => a - b);
  const avg = stats.reduce((s, v) => s + v, 0) / stats.length;
  console.log(b, "frames", stats.length, "avg", avg.toFixed(1), "p95", stats[Math.floor(stats.length * 0.95)].toFixed(1), "max", stats.at(-1).toFixed(1));
  const stage = await page.locator(".office-stage").boundingBox();
  await page.screenshot({ path: `output/office/kit/shots/default-${b}.png`, clip: stage });
}
// 렌더 함수 자체 비용: 캔버스 drawImage 호출 수를 세어 본다.
console.log(JSON.stringify(errors));
await browser.close();
