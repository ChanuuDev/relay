// 반려동물 끌기 확인: 키보드로 부른 동물의 울음 말풍선 아래(머리)를 잡아 다른 칸으로 끌어 놓고, 끄는 중·놓은 뒤 화면을 남긴다.
// node petdrag.mjs <url> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2000);
const stage = await page.locator(".office-stage").boundingBox();
let grabbed = null;
for (let attempt = 0; attempt < 4 && !grabbed; attempt++) {
  const button = page.locator("[data-office-pet]").nth(attempt);
  if (!(await button.count())) break;
  await button.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(120);
  const bubble = page.locator('.office-talk[data-kind="pet"]').filter({ visible: true }).first();
  if (!(await bubble.count())) continue;
  const box = await bubble.boundingBox();
  await button.blur();
  const start = { x: box.x + box.width / 2, y: box.y + box.height + 14 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const target = { x: stage.x + stage.width * 0.5, y: stage.y + stage.height * 0.62 };
  for (let step = 1; step <= 14; step++) await page.mouse.move(start.x + ((target.x - start.x) * step) / 14, start.y + ((target.y - start.y) * step) / 14);
  const dragging = await page.locator(".office-stage").getAttribute("data-dragging");
  if (dragging === null) { await page.mouse.up(); continue; }
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, "drag-held.png"), clip: stage });
  await page.mouse.up();
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(outDir, "drag-landed.png"), clip: stage });
  grabbed = { species: await button.getAttribute("data-office-pet"), from: start, to: target };
}
console.log(JSON.stringify({ grabbed, errors }, null, 1));
await browser.close();
