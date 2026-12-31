import path from "node:path";
import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, useFakeAgents } from "./chat-helpers";
import { env, ready, shot } from "./web-helpers";

// 다이얼로그와 팝오버를 끝을 끌어 키운다(src/web/components/desktop/panel-size.ts).
useFakeAgents();

type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const box = async (panel: Locator) => (await panel.boundingBox())!;
const rounded = async (panel: Locator) => { const at = await box(panel); return { width: Math.round(at.width), height: Math.round(at.height) }; };
/** 열리는 애니메이션이 끝나 크기가 멈출 때까지 기다린다. */
async function still(panel: Locator) {
  await expect(panel).toBeVisible();
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((one) => one.finished.catch(() => null))));
}
/** 창의 끝(바깥 2px)을 짚는다. */
async function grip(panel: Locator, edge: Edge) {
  const at = await box(panel);
  return { x: edge.includes("w") ? at.x - 2 : edge.includes("e") ? at.x + at.width + 2 : at.x + at.width / 2,
    y: edge.includes("n") ? at.y - 2 : edge.includes("s") ? at.y + at.height + 2 : at.y + at.height / 2 };
}
async function pull(page: Page, panel: Locator, edge: Edge, dx: number, dy: number) {
  const from = await grip(panel, edge);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
}

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await page.locator('.dock-item[aria-label="채팅"]').click();
  const chat = page.locator('.window[data-window="chat"]');
  await expect(chat.locator(".chat-sidebar")).toBeVisible();
  return { chat, errors };
}

test("스페이스 설정 창은 넓게 열리고, 끝을 끌어 키운 크기를 기억하며, 끝을 두 번 누르면 기본으로 돌아간다", async ({ page }) => {
  const root = path.join(env.dir, "통합 돌봄 서비스 작업 자료");
  mkdirSync(root, { recursive: true });
  await api("/api/v1/chats/spaces", { name: "통합돌봄", workDir: root, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  const dialog = page.locator(".chat-space-dialog");
  const show = async () => { await chat.getByRole("button", { name: "통합돌봄 스페이스 설정" }).click(); await still(dialog); };
  await show();
  const base = await rounded(dialog);
  expect(base.width).toBe(680);
  await shot(page, "space-form-default");

  // 끝에 올리면 커서가 바뀌고, 벗어나면 되돌아온다.
  const right = await grip(dialog, "e"), cursor = (at: { x: number; y: number }) => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, at);
  await page.mouse.move(right.x, right.y);
  expect(await cursor(right)).toBe("ew-resize");
  await page.mouse.move(right.x + 60, right.y);
  expect(await cursor(right)).not.toBe("ew-resize");

  // 가운데 정렬이라 양쪽으로 커지고, 끈 끝은 포인터를 따라온다. 바깥을 누른 것으로 보아 닫히지 않는다.
  const before = await box(dialog);
  await pull(page, dialog, "e", 90, 0);
  await expect.poll(async () => (await rounded(dialog)).width).toBe(base.width + 180);
  const wide = await box(dialog);
  expect(Math.abs(wide.x + wide.width - (before.x + before.width + 90))).toBeLessThanOrEqual(1);
  for (const [edge, dx, dy] of [["n", 0, -20], ["s", 0, 20], ["w", -20, 0], ["nw", -10, -10], ["ne", 10, -10], ["sw", -10, 10], ["se", 10, 10]] as const) {
    const from = await rounded(dialog);
    await pull(page, dialog, edge, dx, dy);
    await expect.poll(() => rounded(dialog), { message: edge }).toEqual({ width: from.width + Math.abs(dx) * 2, height: from.height + Math.abs(dy) * 2 });
  }
  await shot(page, "space-form-grown");
  // 늘어난 높이는 본문이 받고 저장 단추는 창 아래에 붙어 있다.
  const foot = await box(dialog.locator(".planner-dialog-foot")), grown = await box(dialog);
  expect(Math.abs(foot.y + foot.height - (grown.y + grown.height))).toBeLessThanOrEqual(2);

  // 다시 열어도, 새로 고쳐도 그 크기다.
  const kept = await rounded(dialog);
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect(dialog).toHaveCount(0);
  await show();
  expect(await rounded(dialog)).toEqual(kept);
  await page.reload();
  await expect(chat.locator(".chat-sidebar")).toBeVisible();
  await show();
  expect(await rounded(dialog)).toEqual(kept);
  // 스페이스 창마다 크기를 따로 기억한다.
  await dialog.getByRole("button", { name: "취소" }).click();

  // 기본보다 작아지지 않고, 끝을 두 번 누르면 기본 크기로 돌아가 기억도 지워진다.
  await show();
  await pull(page, dialog, "se", -500, -400);
  await expect.poll(() => rounded(dialog)).toEqual(base);
  await pull(page, dialog, "se", 40, 40);
  await expect.poll(() => rounded(dialog)).toEqual({ width: base.width + 80, height: base.height + 80 });
  const corner = await grip(dialog, "se");
  await page.mouse.dblclick(corner.x, corner.y);
  await expect.poll(() => rounded(dialog)).toEqual(base);
  expect(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("relay-split-v1") ?? "{}")).filter((key) => key.startsWith("panel-")))).toEqual([]);

  // 화면보다 커지지 않는다. 끝이 아닌 바깥을 누르면 전처럼 닫힌다.
  await pull(page, dialog, "se", 900, 900);
  const most = await box(dialog);
  expect(most.x).toBeGreaterThanOrEqual(16);
  expect(most.y).toBeGreaterThanOrEqual(24);
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect.poll(async () => { const at = await box(dialog); return at.x >= 16 && at.y >= 24 && at.x + at.width <= 984 && at.y + at.height <= 676; }).toBe(true);
  await page.mouse.click(5, 350);
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("팝오버는 끈 쪽만 커지고 반대쪽은 제자리이며, 다시 열면 그 크기로 단추에 붙는다", async ({ page }) => {
  const { bot } = await api<{ bot: { id: string } }>("/api/v1/bots/native", { name: "개발 봇", engine: "codex", level: "full", projectPaths: [env.dir] });
  await api("/api/v1/chats/spaces", { name: "웹 개편", workDir: null, workDirName: null, bots: [bot.id] });
  const { chat, errors } = await open(page);
  await chat.getByRole("button", { name: "웹 개편 스페이스에서 새 채팅" }).click();
  const pick = chat.locator(".chat-bot-pick"), menu = page.locator(".chat-bot-menu");
  await pick.click();
  await still(menu);
  const base = await rounded(menu);
  for (const [edge, dx, dy] of [["n", 0, -40], ["e", 60, 0], ["ne", 30, -30], ["w", -20, 0], ["s", 0, 16]] as const) {
    const from = await box(menu);
    await pull(page, menu, edge, dx, dy);
    await expect.poll(async () => {
      const to = await box(menu);
      return [to.x - from.x, to.y - from.y, to.width - from.width, to.height - from.height].map(Math.round);
    }, { message: edge }).toEqual([Math.min(dx, 0), Math.min(dy, 0), Math.abs(dx), Math.abs(dy)]);
  }
  await shot(page, "bot-menu-grown");
  const kept = await rounded(menu);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await pick.click();
  await still(menu);
  expect(await rounded(menu)).toEqual(kept);
  const at = await box(menu), button = await box(pick);
  expect(Math.round(button.y - (at.y + at.height))).toBe(10);
  // 두 번 누르면 기본 크기로, 바깥을 누르면 닫힌다.
  const corner = await grip(menu, "ne");
  await page.mouse.dblclick(corner.x, corner.y);
  await expect.poll(() => rounded(menu)).toEqual(base);
  await page.mouse.click(at.x + at.width + 200, at.y);
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("겹쳐 뜬 창은 위의 것만 커지고, 묻는 창의 크기는 기억하지 않는다", async ({ page }) => {
  await api("/api/v1/chats/spaces", { name: "문서", workDir: null, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  await chat.getByRole("button", { name: "문서 스페이스 설정" }).click();
  const dialog = page.locator(".chat-space-dialog"), confirm = page.locator(".confirm-dialog");
  const ask = async () => { await dialog.getByRole("button", { name: "스페이스 지우기" }).click(); await still(confirm); };
  await still(dialog);
  await ask();
  const base = await rounded(confirm), below = await rounded(dialog);
  await pull(page, confirm, "se", 80, 40);
  await expect.poll(() => rounded(confirm)).toEqual({ width: base.width + 160, height: base.height + 80 });
  await shot(page, "confirm-grown");
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await ask();
  expect(await rounded(confirm)).toEqual(base);
  // 묻는 동안 아래 창의 끝을 끌면 배경을 누른 것과 같다. 묻는 창만 닫히고 아래 창은 그대로다.
  await pull(page, dialog, "e", 60, 0);
  await expect(confirm).toHaveCount(0);
  expect(await rounded(dialog)).toEqual(below);
  expect(errors).toEqual([]);
});
