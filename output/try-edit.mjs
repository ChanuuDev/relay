// 수동 확인용: GFM 편집 동작(커밋하지 않음).
import { chromium } from "@playwright/test";

const url = "http://127.0.0.1:7791";
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1100 } })).newPage();
const logs = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") logs.push(`[${m.type()}] ${m.text()}`); });
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.evaluate(() => localStorage.setItem("relay-theme", "light"));
await page.reload();
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="메모"]').click();
const notes = page.locator('.window[data-window="notes"]');
await notes.getByRole("button", { name: "최대화" }).click().catch(() => {});
await notes.getByRole("button", { name: "새 메모" }).first().click();
await page.locator("#note-title").fill(`편집 ${Date.now().toString(36)}`);
await page.locator("#note-title").press("Enter");
await page.waitForTimeout(300);
const md = () => page.evaluate(() => document.querySelector("#note-body").editor.getMarkdown());
const step = async (name) => console.log(`\n## ${name}\n${await md()}`);

// 입력 규칙
await page.keyboard.type("에너지 $E=mc^2$ 그리고 :smile: 끝");
await page.waitForTimeout(300);
await step("입력 규칙");
await page.keyboard.press("Enter");
// 더 넣기 메뉴의 항목들
const insert = async (label) => {
  await notes.getByRole("button", { name: "더 넣기" }).click();
  await page.getByRole("menuitem", { name: label }).click();
  await page.waitForTimeout(400);
};
await insert("알림 상자 · 팁");
await page.keyboard.type("팁 내용");
await step("알림 상자");
// 알림 제목을 누르면 종류가 바뀐다
await page.locator(".md-alert-title").first().click();
await page.waitForTimeout(200);
await step("알림 종류 바꾸기(팁→중요)");
await page.locator(".md-alert-body p").first().click();
await page.keyboard.press("End");
await page.keyboard.press("Enter");
await page.keyboard.press("Enter");
await page.keyboard.press("Enter");
await insert("각주");
await page.keyboard.type("각주 설명");
await step("각주");
await page.locator(".md-fnref").first().click();
await page.waitForTimeout(400);
await page.keyboard.press("Control+End");
await page.keyboard.press("Enter");
await insert("접기 블록");
await page.keyboard.type("요약 제목");
await page.keyboard.press("Enter");
await page.keyboard.type("접힌 내용");
await step("접기");
await page.keyboard.press("Control+End");
await insert("인라인 수식");
await page.waitForTimeout(300);
const input = page.locator(".md-math-input");
console.log("math input visible:", await input.isVisible());
await input.fill("\\alpha + \\beta");
await input.press("Enter");
await page.waitForTimeout(500);
await step("인라인 수식 고치기");
await page.keyboard.press("Control+End");
await page.keyboard.press("Enter");
await insert("수식 블록");
await page.keyboard.press("Escape");
await page.keyboard.press("ArrowDown");
await insert("HTML 블록");
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await step("수식 블록·HTML 블록");
// 표: 열 가운데 정렬
await page.keyboard.press("Control+End");
await notes.getByRole("button", { name: "표 넣기" }).click();
await page.keyboard.type("머리");
await notes.getByRole("button", { name: "표 편집" }).click();
await page.getByRole("menuitem", { name: "열 가운데 정렬" }).click();
await page.waitForTimeout(300);
await step("표 열 정렬");
await page.locator(".note-scroll").screenshot({ path: "output/shots/edit-light.png" });
console.log("\n--- logs ---\n" + logs.join("\n"));
await browser.close();
