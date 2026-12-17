import { expect, test, type Page } from "@playwright/test";
import { useFakeAgents } from "./chat-helpers";
import { seedChat } from "./mobile-helpers";
import { chatPanel, env } from "./web-helpers";

/* 채팅 왼쪽 패널: 대화를 읽을 때는 접혀 있고, 제목 왼쪽의 단추로 펼친다. 좁은 창에서는 대화 위로 나오는 서랍이다. */

test.beforeEach(() => { chatPanel.untouched = true; });
test.afterEach(() => { chatPanel.untouched = false; });
useFakeAgents();

const list = (page: Page) => page.locator(".chat-sidebar");
const button = (page: Page) => page.locator(".chat-panel-button");
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
const width = (page: Page, selector: string) => page.locator(selector).evaluate((element) => Math.round(element.getBoundingClientRect().width));
/** 미끄러지는 동안(0.26초)이 끝나기를 기다린다. */
const still = (page: Page) => expect(page.locator(".chat-layout")).not.toHaveAttribute("data-moving", "");
async function open(page: Page) {
  const { id } = await seedChat(page, ["첫 화면을 정리해 줘", "목록도 다듬어 줘"]);
  await page.goto(`${env.url}/?window=chat`);
  await expect(list(page)).toBeVisible();
  return id;
}

test("고르기 전에는 목록이 보이고, 대화를 고르면 접히며, 단추로 펼치면 다음에도 펼쳐 있다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1180, height: 820 });
  await open(page);
  // 아직 대화를 고르지 않았으면 고를 목록이 보인다.
  await shot(page, "panel-blank");
  const whole = await width(page, ".chat-layout");
  await list(page).locator(".chat-bot-toggle", { hasText: "Relay" }).first().click();
  await list(page).locator(".chat-thread").first().click();
  await expect(page.locator(".chat-title")).not.toHaveText("불러오는 중…");
  await expect(list(page)).toBeHidden(); await still(page);
  expect(await width(page, ".chat-main")).toBe(whole);
  await expect(button(page)).toHaveAttribute("aria-expanded", "false");
  // 단추는 봇 표식의 왼쪽에 있다.
  const mark = (await page.locator(".chat-head .agent-avatar, .chat-head img, .chat-head svg").nth(1).boundingBox())!, place = (await button(page).boundingBox())!;
  expect(place.x + place.width).toBeLessThanOrEqual(mark.x);
  await shot(page, "panel-closed");

  await button(page).click();
  await expect(list(page)).toBeVisible(); await still(page);
  await expect(button(page)).toHaveAccessibleName("봇 목록 접기");
  expect(await width(page, ".chat-sidebar")).toBe(272);
  expect(await width(page, ".chat-main")).toBeLessThan(whole - 260);
  await shot(page, "panel-open");
  // 펼쳐 둔 동안에는 다른 대화를 골라도 그대로 있다.
  await list(page).locator(".chat-new").first().click();
  await expect(page.locator(".chat-title")).toHaveText("새 채팅");
  await expect(list(page)).toBeVisible();
  // 끌어서 정한 폭은 접었다 펼쳐도 남는다.
  const handle = (await page.locator(".split-handle").boundingBox())!;
  await page.mouse.move(handle.x + 1, 400); await page.mouse.down(); await page.mouse.move(handle.x + 61, 400, { steps: 6 }); await page.mouse.up();
  const dragged = await width(page, ".chat-sidebar");
  expect(dragged).toBeGreaterThan(320);
  await button(page).click(); await expect(list(page)).toBeHidden(); await still(page);
  await button(page).click(); await expect(list(page)).toBeVisible(); await still(page);
  expect(Math.abs(await width(page, ".chat-sidebar") - dragged)).toBeLessThanOrEqual(1);
  await page.reload();
  await list(page).locator(".chat-thread").first().click();
  await expect(list(page)).toBeVisible();
  await button(page).click(); await expect(list(page)).toBeHidden();
  await page.reload();
  await expect(page.locator(".chat-title")).toBeVisible();
  await expect(list(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test("좁은 창에서는 대화 위로 나오는 서랍이고, 고르거나 바깥을 누르거나 Esc를 누르면 들어간다", async ({ page }) => {
  await page.setViewportSize({ width: 460, height: 720 });
  await open(page);
  await list(page).locator(".chat-bot-toggle", { hasText: "Relay" }).first().click();
  await list(page).locator(".chat-thread").first().click();
  await expect(list(page)).toBeHidden();
  const whole = await width(page, ".chat-main");
  const editor = page.getByLabel("보낼 말"); await editor.click(); await page.keyboard.type("쓰던 글");

  await button(page).click();
  await expect(list(page)).toBeInViewport({ ratio: 1 });
  await expect(button(page)).toHaveAttribute("aria-expanded", "true");
  expect(await width(page, ".chat-main")).toBe(whole);
  await page.waitForTimeout(320);
  await shot(page, "drawer-open");
  await page.keyboard.press("Escape");
  await expect(list(page)).toBeHidden();
  await expect(button(page)).toBeFocused();
  await button(page).click(); await page.waitForTimeout(320);
  await page.mouse.click(440, 400);
  await expect(list(page)).toBeHidden();
  await button(page).click(); await page.waitForTimeout(320);
  await list(page).locator(".chat-new").first().click();
  await expect(list(page)).toBeHidden();
  await expect(page.locator(".chat-title")).toHaveText("새 채팅");
  await button(page).click(); await page.waitForTimeout(320);
  await list(page).locator(".chat-thread").first().click();
  await expect(editor).toHaveText("쓰던 글");
  // 서랍을 열었던 것은 넓은 창에 남기지 않는다.
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect(list(page)).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
