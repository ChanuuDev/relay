// 끌어 옮기기·메뉴 퇴근 확인. node output/office/act2.mjs <url> <outDir>
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

const [url, outDir] = process.argv.slice(2);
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
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2500);
const stage = await page.locator(".office-stage").boundingBox();
const shot = (name, clip = stage) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip });
// 배경 좌표 → 화면 좌표(전체 보기 배율)
const fit = Math.min(stage.width / 1676, stage.height / 938);
const ox = stage.x + (stage.width - 1676 * fit) / 2, oy = stage.y + (stage.height - 938 * fit) / 2;
const screen = (x, y) => ({ x: ox + x * fit, y: oy + y * fit });
await page.mouse.move(stage.x + 5, stage.y + stage.height - 5);
await shot("1-overview");

// 말풍선이 떠 있는 작업 중 캐릭터를 잡아 BLOCKED 방에 놓는다.
const talk = page.locator('.office-talk[data-kind="work"]').filter({ visible: true }).first();
const id = await talk.getAttribute("data-talk");
const box = await talk.boundingBox();
const body = { x: box.x + box.width / 2, y: box.y + box.height + 30 };
await page.mouse.move(body.x, body.y);
await page.mouse.down();
const target = screen(300, 480);
const steps = 24;
for (let i = 1; i <= steps; i++) {
  await page.mouse.move(body.x + ((target.x - body.x) * i) / steps, body.y + ((target.y - body.y) * i) / steps);
  await page.waitForTimeout(30);
  if (i === 6 || i === 14) await shot(`2-drag-${i}`, { x: Math.max(stage.x, page.mouse ? body.x + ((target.x - body.x) * i) / steps - 120 : 0), y: Math.max(stage.y, body.y + ((target.y - body.y) * i) / steps - 120), width: 240, height: 200 });
}
await page.waitForTimeout(400);
await shot("3-held-over-blocked", { x: target.x - 150, y: target.y - 140, width: 300, height: 240 });
await page.mouse.up();
for (let i = 0; i < 8; i++) { await page.waitForTimeout(400); await shot(`4-after-drop-${i}`); }
console.log("dropped", id, "toast:", await page.locator(".office-toast").textContent().catch(() => null));
console.log("roster", await page.locator(`[data-office-agent="${id}"]`).textContent());

// 다른 작업 중 캐릭터를 눌러 메뉴에서 퇴근시킨다.
const other = page.locator('.office-talk[data-kind="work"]').filter({ visible: true }).last();
const otherId = await other.getAttribute("data-talk");
const otherBox = await other.boundingBox();
await page.mouse.click(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height + 30);
await page.waitForTimeout(500);
await shot("5-menu");
await page.locator(".office-menu [role=menuitem]", { hasText: "퇴근" }).click();
for (let i = 0; i < 10; i++) { await page.waitForTimeout(500); await shot(`6-to-lobby-${i}`); }
console.log("home", otherId, "roster", await page.locator(`[data-office-agent="${otherId}"]`).textContent().catch(() => "gone"));
console.log("legend", await page.locator(".office-legend").textContent());
console.log(JSON.stringify({ errors }));
await browser.close();
