// 수동 확인용: 메모 트리 우클릭 「메모 ID 복사」와 내용 막대 「ID 복사」를 눌러 클립보드와 화면을 본다(커밋하지 않음).
import { chromium } from "@playwright/test";

const url = process.argv[2] ?? "http://127.0.0.1:7791";
const out = process.argv[3] ?? "output/shots";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
const page = await context.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.evaluate(() => { localStorage.setItem("relay-theme", process?.env?.THEME ?? "light"); }).catch(() => {});
await page.locator('.dock-item[aria-label="메모"]').click();
const notes = page.locator('.window[data-window="notes"]');
await notes.waitFor();
await notes.locator('.tree-item[aria-label="프로젝트"]').click();
await page.waitForTimeout(300);
// 트리의 메모를 우클릭
const row = notes.locator('.tree-item[aria-label="회의록"]');
await row.click({ button: "right" });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/memo-id-menu.png` });
await page.getByRole("menuitem", { name: "메모 ID 복사" }).click();
await page.waitForTimeout(300);
console.log("clipboard(tree):", await page.evaluate(() => navigator.clipboard.readText()));
await page.screenshot({ path: `${out}/memo-id-toast.png` });
// 내용 막대 단추
await row.click();
await page.waitForTimeout(300);
await notes.getByRole("button", { name: "메모 ID 복사" }).click();
console.log("clipboard(bar):", await page.evaluate(() => navigator.clipboard.readText()));
await page.screenshot({ path: `${out}/memo-id-bar.png` });
// 폴더
await notes.locator('.tree-item[aria-label="프로젝트"]').click();
await page.waitForTimeout(300);
await notes.locator(".folder-view .notes-content-bar").click({ button: "right", position: { x: 400, y: 10 } });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/memo-id-folder-menu.png` });
await page.getByRole("menuitem", { name: "폴더 ID 복사" }).click();
console.log("clipboard(folder):", await page.evaluate(() => navigator.clipboard.readText()));
await page.screenshot({ path: `${out}/memo-id-folder.png` });
console.log(logs.filter((l) => !l.startsWith("[debug]")).join("\n"));
await browser.close();
