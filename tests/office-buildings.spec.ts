import { test, expect, type Page } from "@playwright/test";
import { officeCrew, useFakeAgents } from "./chat-helpers";
import { ready } from "./web-helpers";

useFakeAgents();

const win = (page: Page) => page.locator('.window[data-window="office"]');
const choice = (page: Page, name: string) => win(page).getByRole("radio", { name });

/** 캔버스 가운데 띠의 평균 밝기(0–255). 밤 사옥보다 낮 사옥이 훨씬 밝다. */
const brightness = (page: Page) => win(page).locator(".office-canvas").evaluate((canvas: HTMLCanvasElement) => {
  const context = canvas.getContext("2d")!;
  const { data } = context.getImageData(0, Math.round(canvas.height * 0.3), canvas.width, Math.round(canvas.height * 0.4));
  let sum = 0, count = 0;
  for (let index = 0; index < data.length; index += 32) { sum += (data[index]! + data[index + 1]! + data[index + 2]!) / 3; count++; }
  return sum / count;
});

test("사무실: 왼쪽 아래 단추로 사옥을 바꾸면 그 사옥의 자리에 모두 다시 앉고, 고른 사옥은 다시 열어도 남는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const crew = await officeCrew(page, { asking: true });

  await ready(page);
  await page.locator('.dock-item[aria-label="사무실"]').click();
  await expect(win(page).locator(".office-stage[data-ready]")).toBeVisible();
  const group = win(page).getByRole("radiogroup", { name: "사옥" });
  await expect(group.getByRole("radio")).toHaveText(["야간 본사", "자작나무 사옥", "오크 사옥"]);
  await expect(choice(page, "야간 본사")).toHaveAttribute("aria-checked", "true");
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-building", "night");
  await expect.poll(() => brightness(page)).toBeGreaterThan(5);
  const night = await brightness(page);

  // 낮 사옥으로 바꾸면 그림이 밝아지고, 봇은 그 사옥에서도 자기 책상을 받는다.
  await choice(page, "자작나무 사옥").click();
  await expect(choice(page, "자작나무 사옥")).toHaveAttribute("aria-checked", "true");
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-building", "birch");
  await expect.poll(() => brightness(page)).toBeGreaterThan(night + 40);
  await expect(win(page).locator("[data-office-agent]")).toHaveCount(3);
  await expect(win(page).locator("[data-office-agent]", { hasText: "개발 봇" })).toContainText("작업 중", { timeout: 15_000 });
  await expect(win(page).locator("[data-office-agent]", { hasText: "기획 봇" })).toContainText("확인 필요", { timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("relay-office-seats:birch") ?? "{}")).length)).toBe(3);
  await expect(win(page).locator(".office-canvas")).toHaveAttribute("data-fade", /odd|even/);

  // 방향키로 다음 사옥을 고르고 초점도 따라간다.
  await choice(page, "자작나무 사옥").focus();
  await page.keyboard.press("ArrowRight");
  await expect(choice(page, "오크 사옥")).toHaveAttribute("aria-checked", "true");
  await expect(choice(page, "오크 사옥")).toBeFocused();
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-building", "oak");

  // 새로 열어도 고른 사옥이 남는다.
  await page.reload();
  await ready(page);
  if (!(await win(page).isVisible())) await page.locator('.dock-item[aria-label="사무실"]').click();
  await expect(win(page).locator(".office-stage[data-ready]")).toBeVisible();
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-building", "oak");
  await expect(choice(page, "오크 사옥")).toHaveAttribute("aria-checked", "true");
  await crew.rest();
  expect(errors).toEqual([]);
});

test("사무실: 첫 프레임의 시각이 방금 잰 시각보다 앞서도 반려동물을 그리다 멈추지 않는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 브라우저가 프레임에 넘기는 시각은 프레임이 시작된 때라 performance.now()보다 이르다. 그 차이를 크게 벌린다.
  await page.addInitScript(() => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + 5000;
  });
  await ready(page);
  await page.locator('.dock-item[aria-label="사무실"]').click();
  await expect(win(page).locator(".office-stage[data-ready]")).toBeVisible();
  await expect.poll(() => brightness(page)).toBeGreaterThan(5);
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});
