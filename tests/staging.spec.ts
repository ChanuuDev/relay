import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { finished, prepare } from "./chat-helpers";
import { phone } from "./mobile-helpers";
import { env, ready, shot, stop, trialInstall, useRelayServer } from "./web-helpers";

/* 시험 환경의 화면. 시험 표식을 단 실행 파일로 진짜 서버를 띄워 본다. */
useRelayServer(trialInstall);

test("/goal 시험 환경의 Codex는 목표를 해제한 뒤 다음 목표의 완료도 표시한다", async ({ page }) => {
  const { chat, input, id, errors } = await prepare(page, { engine: "codex", projectPaths: [] }, ["자료를 확인해 주세요."]);
  await expect(page.locator("html")).toHaveAttribute("data-environment", "staging");
  const bar = chat.getByRole("group", { name: "현재 목표" });
  await input.fill("/goal 표의 수치를 확인해 주세요. #천천히");
  await input.press("Enter");
  await expect(bar.getByRole("button", { name: /목표:/ })).toContainText("표의 수치를 확인");
  await bar.getByRole("button", { name: "목표 중단" }).click();
  await expect(bar).toHaveCount(0);
  expect((await finished(page, id)).messages.at(-1).activity.goal.status).toBe("cleared");
  await input.fill("/goal 문서 검토");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("받은 말: 문서 검토");
  expect((await finished(page, id)).messages.at(-1).activity.goal.status).toBe("complete");
  expect(errors).toEqual([]);
});

test("설정에 시험 후보와 자료 세대, 검증 상태가 보인다", async ({ page }) => {
  await ready(page);
  await page.locator('.dock-item[aria-label="설정"]').click();
  const info = page.locator("#stage-info");
  await expect(info).toContainText("시험 후보");
  await expect(info).toContainText("빈 자료로 시작");
  await expect(info).toContainText("검증");
});

test("시험 화면은 표시와 이름이 다르고, 시험 봇이 답하며, 서버를 꺼도 운영 Relay를 부르지 않는다", async ({ page }) => {
  const launched: string[] = [];
  page.on("request", (request) => { if (request.url().startsWith("relay:")) launched.push(request.url()); });
  await ready(page);
  await expect(page).toHaveTitle("시험 · Relay");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/icons/stage/app-192.png");
  await expect(page.locator("html")).toHaveAttribute("data-environment", "staging");
  expect(await page.evaluate(() => getComputedStyle(document.body, "::before").content)).toBe('"시험"');
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href)).json());
  expect(manifest).toMatchObject({ name: "Relay 시험", id: expect.not.stringMatching(/^\/$/) });
  for (const icon of manifest.icons as { src: string }[]) expect((await page.request.get(new URL(icon.src, env.url).toString())).ok()).toBe(true);

  // 봇을 만들어 말을 걸면 바깥으로 나가지 않는 시험 봇이 답한다.
  await page.locator('.dock-item[aria-label="채팅"]').click();
  const chat = page.locator('.window[data-window="chat"]');
  await chat.locator('.chat-sidebar-tools button[aria-label="봇 만들기"]').click({ timeout: 20_000 });
  const dialog = page.locator(".planner-dialog.botset");
  await dialog.locator("#botset-name").fill("점검 봇");
  await dialog.getByRole("button", { name: "봇 만들기" }).click();
  await expect(dialog).toHaveCount(0);
  const input = chat.getByLabel("보낼 말");
  await input.fill("안녕하세요");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose').first()).toContainText("안녕하세요", { timeout: 20_000 });
  await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose').first()).toContainText("시험 봇");
  await shot(page, "staging-desktop");

  // 화면을 열어 둔 채 서버를 끈다. 운영 화면이라면 relay:// 로 서버를 되살리는 자리다.
  await stop();
  await expect(page.locator("#connection-state")).not.toContainText("연결됨", { timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => document.documentElement.dataset.serverLaunch ?? null)).toBeNull();
  expect(launched).toEqual([]);
  // 운영 홈 노릇을 하는 폴더에는 아무것도 생기지 않았다.
  expect(readdirSync(path.join(env.dir, "everyday"))).toEqual([".relay"]);
  expect(readdirSync(path.join(env.dir, "everyday", ".relay"))).toEqual([]);
});

test("휴대폰 화면과 설치 안내도 시험이라고 알린다", async ({ browser }) => {
  const context = await browser.newContext(phone()), page = await context.newPage();
  try {
    await page.goto(env.url);
    await expect(page.locator("html")).toHaveAttribute("data-environment", "staging");
    expect(await page.evaluate(() => document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')!.href)).toContain("/icons/stage/");
    expect(await page.evaluate(() => getComputedStyle(document.body, "::before").content)).toBe('"시험"');
    await shot(page, "staging-phone");
    await page.goto(`${env.url}/mobile/install`);
    await expect(page.locator("html")).toHaveAttribute("data-environment", "staging");
    await shot(page, "staging-install");
  } finally { await context.close(); }
});
