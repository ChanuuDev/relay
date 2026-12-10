// 수동 확인용: GFM 견본을 메모에 넣고 서식 보기·왕복 저장·화면을 확인한다(커밋하지 않음).
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const url = "http://127.0.0.1:7791";
const theme = process.argv[2] ?? "light";
const body = readFileSync(process.argv[3] ?? "output/gfm-sample.md", "utf8").replace(/\r\n/g, "\n");
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1600 } })).newPage();
const logs = [];
page.on("console", (m) => { if (m.type() !== "log") logs.push(`[${m.type()}] ${m.text()}`); });
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.evaluate((t) => localStorage.setItem("relay-theme", t), theme);
await page.reload();
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
const id = `gfm-${Date.now().toString(36)}`;
await page.evaluate(async ([id, body]) => {
  const now = Date.now();
  await fetch("/api/v1/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upserts: [{ id, kind: "note", parentId: null, title: "GFM 견본", body, position: -1e9, createdAt: now, updatedAt: now }], deletes: [] }) });
}, [id, body]);
await page.reload();
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.locator('.dock-item[aria-label="메모"]').click();
const notes = page.locator('.window[data-window="notes"]');
await notes.locator(".titlebar").dblclick({ position: { x: 300, y: 18 } }).catch(() => {});
await page.locator(`#notes-row-${id}`).click();
await page.waitForTimeout(2500);
const html = await page.evaluate(() => document.querySelector("#note-body")?.innerHTML.length);
console.log("html length", html);
await page.locator(".note-scroll").screenshot({ path: `output/shots/gfm-${theme}-1.png` });
await page.locator(".note-scroll").evaluate((el) => { el.scrollTop = 900; });
await page.waitForTimeout(500);
await page.locator(".note-scroll").screenshot({ path: `output/shots/gfm-${theme}-2.png` });
await page.locator(".note-scroll").evaluate((el) => { el.scrollTop = 99999; });
await page.waitForTimeout(500);
await page.locator(".note-scroll").screenshot({ path: `output/shots/gfm-${theme}-3.png` });
// 왕복: 편집기가 다시 쓴 Markdown
const markdown = await page.evaluate(() => {
  const view = document.querySelector("#note-body");
  return view?.editor?.getMarkdown?.() ?? null;
});
console.log("--- getMarkdown ---");
console.log(markdown);
console.log("--- logs ---");
console.log(logs.join("\n"));
await browser.close();
