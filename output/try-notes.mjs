// 수동 확인용: 메모 창에서 그림 붙여넣기·Mermaid 다이어그램을 띄우고 화면을 찍는다(커밋하지 않음).
import { chromium } from "@playwright/test";

const url = process.argv[2] ?? "http://127.0.0.1:7791";
const out = process.argv[3] ?? "output/shots";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
const page = await context.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.evaluate(() => { localStorage.setItem("relay-theme", "light"); });
await page.reload();
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="메모"]').click();
const notes = page.locator('.window[data-window="notes"]');
await notes.waitFor();
// 창을 크게
await notes.getByRole("button", { name: "새 메모" }).first().click();
await page.locator("#note-title").fill("그림과 다이어그램");
await page.locator("#note-title").press("Enter");
await page.waitForTimeout(300);
await page.keyboard.type("화면 캡처를 붙여 넣어 봅니다.");
await page.keyboard.press("Enter");

// 캔버스로 화면 캡처 같은 그림을 만들어 실제 클립보드에 넣고 Ctrl+V
await page.evaluate(async () => {
  const canvas = document.createElement("canvas");
  canvas.width = 960; canvas.height = 540;
  const g = canvas.getContext("2d");
  const grad = g.createLinearGradient(0, 0, 960, 540);
  grad.addColorStop(0, "#0f9478"); grad.addColorStop(1, "#3a6ff7");
  g.fillStyle = grad; g.fillRect(0, 0, 960, 540);
  g.fillStyle = "rgba(255,255,255,.92)"; g.beginPath(); g.roundRect(80, 90, 800, 360, 28); g.fill();
  g.fillStyle = "#1d1d1f"; g.font = "600 44px 'Segoe UI', 'Malgun Gothic'"; g.fillText("Relay 화면 캡처", 130, 190);
  g.fillStyle = "#6e6e73"; g.font = "28px 'Segoe UI', 'Malgun Gothic'"; g.fillText("붙여 넣은 그림은 Relay DB에 저장됩니다", 130, 250);
  for (let i = 0; i < 3; i++) { g.fillStyle = ["#e2f4ee", "#e7edfb", "#fff5d1"][i]; g.beginPath(); g.roundRect(130 + i * 250, 300, 220, 100, 16); g.fill(); }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
});
await page.keyboard.press("Control+V");
await page.locator(".note-prose img.note-image").waitFor({ timeout: 10000 });
await page.keyboard.type("아래는 Mermaid 다이어그램입니다.");
await page.keyboard.press("Enter");
await notes.getByRole("button", { name: "Mermaid 다이어그램 넣기" }).click();
await page.locator(".note-diagram img").waitFor({ timeout: 30000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${out}/notes-editing-light.png` });
// 다이어그램 밖으로
await page.locator("#note-title").click();
await page.waitForTimeout(300);
await notes.screenshot({ path: `${out}/notes-light.png` });
await page.evaluate(() => { localStorage.setItem("relay-theme", "dark"); document.documentElement.classList.add("dark"); document.documentElement.classList.remove("light"); });
await page.waitForTimeout(1500);
await notes.screenshot({ path: `${out}/notes-dark.png` });
const body = await page.evaluate(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const data = await (await fetch("/api/v1/notes", { cache: "no-store" })).json();
  return data.items.filter((i) => i.kind === "note").map((i) => i.body);
});
console.log(JSON.stringify(body, null, 1));
// 새로 고쳐도 남는지, Markdown 보기를 오가도 그대로인지
await page.reload();
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
if (!(await notes.isVisible())) await page.locator('.dock-item[aria-label="메모"]').click();
await page.getByRole("treeitem", { name: "그림과 다이어그램" }).click();
await page.locator(".note-diagram img").waitFor({ timeout: 30000 });
await page.locator(".note-prose img.note-image").waitFor();
await notes.getByRole("button", { name: "Markdown", exact: true }).click();
await page.waitForTimeout(300);
await notes.screenshot({ path: `${out}/notes-source-dark.png` });
await notes.getByRole("button", { name: "서식", exact: true }).click();
await page.locator(".note-diagram img").waitFor({ timeout: 30000 });
console.log("after round trip:", await page.evaluate(() => document.querySelectorAll(".note-prose img.note-image").length));
console.log(logs.join("\n"));
await browser.close();
