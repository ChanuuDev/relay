// Dock 순서 바꾸기 화면 점검용 스크린샷. 저장소 루트에서 `node output/dock-reorder/shots.mjs`.
import { chromium } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.cwd();
const out = path.join(root, "output", "dock-reorder");
mkdirSync(out, { recursive: true });
const binary = path.join(root, "dist", "relay.exe");
const env = { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" };
const dir = mkdtempSync(path.join(tmpdir(), "relay-shots-"));
const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const url = `http://127.0.0.1:${port}`;
spawnSync(binary, ["record", "--provider", "openai", "--agent", "codex", "--session-id", "shots", "--session-name", "Dock 점검", "--cwd", dir, "--summary", "첫 기록", "--data-dir", dir, "--json"], { env, cwd: dir });
const server = spawn(binary, ["web", "--data-dir", dir, "--port", String(port)], { env, cwd: dir, windowsHide: true, stdio: "ignore" });
for (let i = 0; i < 100; i++) { try { if ((await fetch(`${url}/api/v1/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
await page.goto(url);
await page.locator("#connection-state").filter({ hasText: "연결됨" }).waitFor();
await page.waitForTimeout(600);

const dock = (name) => `.dock-item[aria-label="${name}"]`;
const center = async (selector) => { const b = await page.locator(selector).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const clip = { x: 380, y: 800, width: 680, height: 200 };
const shot = (name, options = {}) => page.screenshot({ path: path.join(out, `${name}.png`), clip, ...options });
const wait = (ms) => page.waitForTimeout(ms);

await shot("01-rest");
const notes = await center(dock("메모"));
await page.mouse.move(notes.x, notes.y);
await wait(500);
await shot("02-hover");
await page.mouse.down();
await page.mouse.move(notes.x + 30, notes.y - 4, { steps: 6 });
await wait(400);
await shot("03-lifted");
// 오른쪽 이웃을 넘는 순간과 직후 프레임
await page.mouse.move(notes.x + 62, notes.y - 4, { steps: 4 });
await shot("04-crossing-0ms");
await wait(60);
await shot("05-crossing-60ms");
await wait(400);
await shot("06-crossed-rest");
await page.mouse.move(notes.x + 200, notes.y - 6, { steps: 20 });
await wait(450);
await shot("07-far-right");
// Dock 밖으로
await page.mouse.move(notes.x + 200, notes.y - 230, { steps: 12 });
await wait(450);
await shot("08-outside", { clip: { x: 380, y: 600, width: 680, height: 400 } });
await page.mouse.up();
await wait(70);
await shot("09-cancel-70ms", { clip: { x: 380, y: 600, width: 680, height: 400 } });
await wait(500);
await shot("10-cancel-rest");
// 안에서 놓기
const youtube = await center(dock("YouTube"));
await page.mouse.move(youtube.x, youtube.y);
await page.mouse.down();
await page.mouse.move(youtube.x - 260, youtube.y - 10, { steps: 26 });
await wait(450);
await shot("11-drag-left");
await page.mouse.up();
await wait(60);
await shot("12-drop-60ms");
await wait(500);
await shot("13-dropped-rest");
await page.mouse.move(700, 400);
await wait(500);
await shot("14-after-leave");
// 라이트 테마
await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
await wait(500);
const calc = await center(dock("계산기"));
await page.mouse.move(calc.x, calc.y);
await page.mouse.down();
await page.mouse.move(calc.x - 140, calc.y - 8, { steps: 16 });
await wait(450);
await shot("15-light-drag");
await page.screenshot({ path: path.join(out, "16-light-full.png") });
await page.mouse.up();
await wait(500);
await shot("17-light-dropped");

await browser.close();
server.kill();
await new Promise((r) => setTimeout(r, 500));
try { rmSync(dir, { recursive: true, force: true }); } catch {}
console.log("shots in", out);
