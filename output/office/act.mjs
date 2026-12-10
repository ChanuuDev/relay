// 사무실 상호작용 확인: 작업 말풍선, 캐릭터를 눌러 연 메뉴, 상태 변경 후 빠른 이동, 퇴근을 차례로 찍는다.
// node output/office/act.mjs <url> <outDir>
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
const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`), clip: stage });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="사무실"]').click();
const win = page.locator('.window[data-window="office"]');
await win.locator(".window-title").dblclick();
await page.locator(".office-stage[data-ready]").waitFor();
await page.waitForTimeout(2500);
const stage = await page.locator(".office-stage").boundingBox();
await page.mouse.move(stage.x + 5, stage.y + stage.height - 5);
await shot("1-talk");
const talks = await page.locator(".office-talk").evaluateAll((nodes) => nodes.map((node) => ({ id: node.dataset.talk, visible: getComputedStyle(node).visibility, text: node.textContent })));
console.log("talk bubbles", JSON.stringify(talks));

// 작업 중인 캐릭터 하나를 마우스로 누른다: 초점으로 띄운 기록 말풍선 아래가 캐릭터 몸이다.
const working = talks.find((talk) => talk.visible === "visible")?.id;
const button = page.locator(`[data-office-agent="${working}"]`);
await button.focus();
await page.waitForTimeout(400);
const bubble = await page.locator(".office-bubble").boundingBox();
await button.blur();
const target = { x: bubble.x + bubble.width / 2, y: bubble.y + bubble.height + 34 };
await page.mouse.move(target.x, target.y);
await page.waitForTimeout(300);
await page.mouse.click(target.x, target.y);
await page.waitForTimeout(500);
await shot("2-menu");
console.log("menu", await page.locator(".office-menu").textContent());
await page.locator(".office-menu [role=menuitemradio]", { hasText: "막힘" }).click();
for (let i = 0; i < 10; i++) { await page.waitForTimeout(450); await shot(`3-move-${i}`); }
console.log("toast", await page.locator(".office-toast").textContent().catch(() => null));

// 다른 작업 중 캐릭터를 키보드로 골라 퇴근시킨다.
const other = talks.filter((talk) => talk.id !== working).at(-1)?.id;
await page.locator(`[data-office-agent="${other}"]`).focus();
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
await shot("4-menu-keyboard");
await page.locator(".office-menu [role=menuitem]", { hasText: "퇴근" }).click();
for (let i = 0; i < 12; i++) { await page.waitForTimeout(500); await shot(`5-home-${String(i).padStart(2, "0")}`); }
console.log("legend", await page.locator(".office-legend").textContent());
console.log(JSON.stringify({ errors }));
await browser.close();
