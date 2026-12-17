import { expect, test, type Page } from "@playwright/test";
import { api, prepare, useFakeAgents } from "./chat-helpers";
import { appView, phone } from "./mobile-helpers";
import { env } from "./web-helpers";

useFakeAgents();

async function picture(page: Page, width: number, height: number, format = "png") {
  const bytes = await page.evaluate(({ width, height, format }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#1349cd"; ctx.fillRect(0, 0, width / 2, height);
    ctx.fillStyle = "#ed8b00"; ctx.fillRect(width / 2, 0, width / 2, height / 2);
    return canvas.toDataURL("image/" + format).split(",")[1]!;
  }, { width, height, format });
  return { name: "profile." + format, mimeType: "image/" + format, buffer: Buffer.from(bytes, "base64") };
}

test("채팅에서 봇 사진을 맞추고 저장하면 과거 답과 목록에 같이 반영된다", async ({ page }) => {
  const { chat, botId, errors } = await prepare(page);
  const saved = async () => (await api("/api/v1/bots/native/" + botId)).bot.profile;
  const settings = page.locator(".planner-dialog.botset");
  const input = settings.locator('.bot-profile-editor input[type="file"]');
  const crop = page.locator(".bot-profile-dialog");
  const save = settings.getByRole("button", { name: "저장", exact: true });
  const reply = chat.locator(".chat-msg-head img[data-profile]");
  await chat.getByRole("button", { name: "봇 설정", exact: true }).click();

  await input.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("<svg/>") });
  await expect(settings.getByText(/이미지를 읽을 수 없어요/)).toBeVisible();
  await input.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
  await expect(settings.getByText(/5MB 이하/)).toBeVisible();
  await input.setInputFiles(await picture(page, 40, 100, "jpeg"));
  await expect(crop.locator("canvas")).toHaveAttribute("width", "40");
  await page.keyboard.press("Escape");
  await expect(crop).toHaveCount(0);
  await expect(save).toBeDisabled();

  await input.setInputFiles(await picture(page, 900, 620));
  const canvas = crop.locator("canvas");
  await expect(canvas).toHaveAttribute("width", "512");
  await crop.getByRole("slider").press("End");
  await canvas.press("ArrowRight");
  await crop.getByRole("button", { name: "적용" }).click();
  await expect(settings.locator(".bot-profile-pick [data-profile]")).toBeVisible();
  expect(await saved()).toBeNull();
  await expect(reply).toHaveCount(0);
  await save.click();
  await expect(save).toBeDisabled();
  await expect(reply).toBeVisible();
  await expect(chat.locator(".chat-bot-toggle img[data-profile]")).toBeVisible();
  const version = await saved();
  expect(version).toBeTruthy();

  await input.setInputFiles(await picture(page, 50, 100, "webp"));
  await crop.getByRole("button", { name: "적용" }).click();
  await save.click();
  await expect.poll(saved).not.toBe(version);
  await settings.getByRole("button", { name: "기본 아이콘", exact: true }).click();
  await crop.getByRole("button", { name: "기본값으로 변경" }).click();
  await expect(reply).toBeVisible();
  await save.click();
  await expect(reply).toHaveCount(0);
  expect(await saved()).toBeNull();
  expect(errors).toEqual([]);
});

test.describe("모바일 프로필", () => {
  test.use(phone(320, 660));
  test("새 봇에 사진을 연결하고 변경 실패 시 이전 사진과 초안을 유지한다", async ({ page }) => {
    await page.goto(env.url);
    await page.getByRole("button", { name: "전체 앱", exact: true }).tap();
    await page.getByRole("button", { name: "Bots", exact: true }).tap();
    const view = appView(page, "bots"), pane = view.locator(".botset-pane");
    await view.locator(".m-split-main .bots-empty-side").getByRole("button", { name: "봇 만들기" }).tap();
    await pane.locator("#botset-name").fill("프로필 봇");
    const select = pane.locator('.bot-profile-editor input[type="file"]');
    const crop = page.locator(".bot-profile-dialog");
    await select.setInputFiles(await picture(page, 900, 720));
    await expect(crop.locator("canvas")).toBeVisible();
    await page.goBack();
    await expect(crop).toHaveCount(0);
    await expect(pane.locator("#botset-name")).toHaveValue("프로필 봇");
    await select.setInputFiles(await picture(page, 550, 540));
    await crop.getByRole("button", { name: "적용" }).tap();
    await pane.getByRole("button", { name: "봇 만들기" }).tap();
    const header = pane.locator(".botset-head img[data-profile]");
    await expect(header).toBeVisible();
    const src = await header.getAttribute("src");
    const get = async () => (await api("/api/v1/bots/native")).items;
    const initial = await get();
    expect(initial).toHaveLength(1);
    expect(initial[0].profile).toBeTruthy();
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 740 });
      expect(await pane.locator(".botset-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await select.setInputFiles(await picture(page, 100, 180));
    await crop.getByRole("button", { name: "적용" }).tap();
    await page.route("**/profile", (route) => route.request().method() === "POST" ? route.abort() : route.continue());
    const save = pane.getByRole("button", { name: "저장", exact: true });
    await save.tap();
    await expect(pane.getByText(/이미지를 저장하지 못했어요/)).toBeVisible();
    await expect(header).toHaveAttribute("src", src!);
    expect((await get())[0].profile).toBe(initial[0].profile);
    await page.unroute("**/profile");
    await save.tap();
    await expect.poll(async () => (await get())[0].profile).not.toBe(initial[0].profile);
  });
});
