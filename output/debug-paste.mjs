import { chromium } from "@playwright/test";

const url = "http://127.0.0.1:7791";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
const page = await context.newPage();
page.on("console", (m) => console.log(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
page.on("request", (r) => { if (r.url().includes("/notes/images")) console.log("REQ", r.method(), r.url().slice(-30)); });
page.on("response", (r) => { if (r.url().includes("/notes/images")) console.log("RES", r.status(), r.url().slice(-30)); });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="메모"]').click();
const notes = page.locator('.window[data-window="notes"]');
await notes.getByRole("button", { name: "새 메모" }).first().click();
await page.locator("#note-title").fill("붙여넣기 확인");
await page.locator("#note-title").press("Enter");
await page.locator("#note-body").waitFor();
await page.waitForTimeout(200);
await page.keyboard.type("첫 줄");
await page.keyboard.press("Enter");
await page.evaluate(async () => {
  const canvas = document.createElement("canvas"); canvas.width = 300; canvas.height = 160;
  const g = canvas.getContext("2d"); g.fillStyle = "#0f9478"; g.fillRect(0, 0, 300, 160);
  const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
});
console.log("active before paste:", await page.evaluate(() => document.activeElement?.id || document.activeElement?.className));
await page.keyboard.press("Control+V");
for (let i = 0; i < 10; i++) {
  await page.waitForTimeout(150);
  const state = await page.evaluate(() => ({
    html: document.querySelector("#note-body")?.innerHTML.slice(0, 400),
  }));
  console.log(i, state.html);
}
await browser.close();
