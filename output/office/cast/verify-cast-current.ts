import { chromium, expect } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { SPRITES } from "../../../src/web/lib/office/office-data";
import { lookFor } from "../../../src/web/lib/office/look";

const root = path.resolve(import.meta.dir, "../../..");
const output = path.join(import.meta.dir, "qa-current");
const store = path.join(output, `store-${Date.now()}`);
mkdirSync(store, { recursive: true });
const binary = path.join(root, "dist/relay.exe");
const env = { ...process.env, RELAY_SKIP_HOOK_INSTALL: "1" };
const cli = (args: string[]) => {
  const result = spawnSync(binary, [...args, "--data-dir", store, "--json"], { encoding: "utf8", env, windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || String(result.error));
  return JSON.parse(result.stdout);
};
const selected = new Map<string, { id: string; providerSessionId: string; body: string; status: string; name: string }>();
for (let index = 0; selected.size < 12 && index < 400; index++) {
  const providerSessionId = `cast-current-${index}`;
  const session = cli(["record", "--provider", "openai", "--agent", "codex", "--session-id", providerSessionId,
    "--session-name", `아바타 검수 ${index}`, "--summary", "동작과 색상 확인"]).session;
  const body = SPRITES.bodies[lookFor(session.id, SPRITES.bodies.length).body]!.name;
  const status = selected.has(`${body}-working`) ? "done" : "working";
  const key = `${body}-${status}`;
  if (!body.startsWith("a0") && !body.startsWith("a10") || Number(body.slice(1, 3)) < 5 || selected.has(key)) {
    cli(["delete", providerSessionId, "--provider", "openai"]);
    continue;
  }
  const name = `${body} ${status}`;
  cli(["update", "--session-id", providerSessionId, "--session-name", name, "--status", status, "--summary", "앉기·대기·색상 검수"]);
  selected.set(key, { id: session.id, providerSessionId, body, status, name });
}
expect(SPRITES.bodies).toHaveLength(12);
expect(selected.size).toBe(12);
const reservation = net.createServer();
await new Promise<void>(resolve => reservation.listen(0, "127.0.0.1", resolve));
const port = (reservation.address() as net.AddressInfo).port;
await new Promise<void>(resolve => reservation.close(() => resolve()));
const url = `http://127.0.0.1:${port}`;
const server = spawn(binary, ["web", "--port", String(port), "--data-dir", store], { env, windowsHide: true, stdio: "pipe" });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 1 });
const errors: string[] = [];
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
try {
  await expect.poll(async () => { try { return (await fetch(`${url}/api/v1/health`)).status; } catch { return 0; } }, { timeout: 20000 }).toBe(200);
  await page.goto(url);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator('.dock-item[aria-label="사무실"]').click();
  const office = page.locator('.window[data-window="office"]');
  await office.locator(".window-title").dblclick();
  await expect(office.locator(".office-stage[data-ready]")).toBeVisible();
  await expect(office.locator("[data-office-agent]")).toHaveCount(12);
  await expect.poll(() => page.evaluate(async () => {
    const image = new Image(); image.src = "/office/worker.png?v=6"; await image.decode();
    return image.naturalHeight;
  })).toBeGreaterThan(1500);
  await page.waitForTimeout(1500);
  const stage = office.locator(".office-stage");
  await stage.screenshot({ path: path.join(output, "office-all.png") });
  for (const building of ["birch", "oak"]) {
    await office.locator(`.office-buildings [data-building="${building}"]`).click();
    await page.waitForTimeout(1000);
    await stage.screenshot({ path: path.join(output, `office-${building}.png`) });
  }
  await office.locator('.office-buildings [data-building="night"]').click();
  await page.waitForTimeout(1000);
  const target = [...selected.values()].find(item => item.body === "a09-labcoat" && item.status === "working")!;
  const agent = office.locator("[data-office-agent]", { hasText: target.name });
  await agent.focus();
  const bubble = office.locator(".office-bubble");
  await expect(bubble).toBeVisible();
  const box = (await bubble.boundingBox())!;
  await agent.blur();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 30);
  await page.mouse.down();
  const area = (await stage.boundingBox())!;
  await page.mouse.move(area.x + area.width * .5, area.y + area.height * .53, { steps: 15 });
  await expect(stage).toHaveAttribute("data-dragging", "");
  await page.waitForTimeout(200);
  await stage.screenshot({ path: path.join(output, "labcoat-held.png") });
  await page.mouse.up();
  await expect(stage).not.toHaveAttribute("data-dragging", "");
  await page.waitForTimeout(600);
  await stage.screenshot({ path: path.join(output, "labcoat-landed.png") });
  expect(errors).toEqual([]);
  const report = { bodies: SPRITES.bodies.map(body => body.name), selected: [...selected.values()], errors };
  writeFileSync(path.join(output, "browser-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  server.kill("SIGTERM");
}
