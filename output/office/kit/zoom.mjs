// 장면 점을 확대해 찍는다. node zoom.mjs <url> <building> <outPrefix> <W> <H> <name:x:y>...
import { chromium } from "@playwright/test";
const [url, building, prefix, W, H, ...points] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.locator(`.office-buildings [data-building="${building}"]`).click();
await page.waitForTimeout(3500);
const stage = await page.locator(".office-stage").boundingBox();
for (const spec of points) {
  const [name, sx, sy] = spec.split(":");
  await page.locator('.office-zoom [aria-label="전체 보기"]').click({ force: true }).catch(() => {});
  await page.waitForTimeout(200);
  const fit = Math.min(stage.width / Number(W), stage.height / Number(H));
  const x = stage.x + (stage.width - Number(W) * fit) / 2 + Number(sx) * fit;
  const y = stage.y + (stage.height - Number(H) * fit) / 2 + Number(sy) * fit;
  await page.mouse.move(x, y);
  for (let i = 0; i < 9; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(40); }
  await page.mouse.move(stage.x + 2, stage.y + stage.height - 2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${prefix}-${name}.png`, clip: stage });
}
await browser.close();
