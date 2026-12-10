// 반려동물 확인: 사무실을 최대화해 열고 반려동물을 모두 불러(뛰며 울기) 말풍선을 띄운 뒤, 전체와 확대 화면을 남긴다.
// node petshot.mjs <url> <outDir> <label> [zx] [zy] [steps] [building]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir, label = "pets", zx = "0.42", zy = "0.66", steps = "7", building = ""] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.waitFor();
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
if (building) { await page.locator(`.office-buildings [data-building="${building}"]`).click(); await page.waitForTimeout(1500); }
await page.waitForTimeout(4000);
const pets = await page.locator("[data-office-pet]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-office-pet")));
await page.locator("[data-office-pet]").evaluateAll((nodes) => nodes.forEach((node) => node.click()));
await page.waitForTimeout(350);
const stage = await page.locator(".office-stage").boundingBox();
await page.screenshot({ path: path.join(outDir, `${label}-stage.png`), clip: stage });
await page.mouse.move(stage.x + stage.width * Number(zx), stage.y + stage.height * Number(zy));
for (let i = 0; i < Number(steps); i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(60); }
await page.waitForTimeout(9000);
await page.screenshot({ path: path.join(outDir, `${label}-zoom.png`), clip: stage });
await page.waitForTimeout(6000);
await page.screenshot({ path: path.join(outDir, `${label}-zoom2.png`), clip: stage });
console.log(JSON.stringify({ pets, errors }, null, 1));
await browser.close();
