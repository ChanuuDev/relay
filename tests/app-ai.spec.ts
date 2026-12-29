import { expect, test, type Page } from "@playwright/test";
import { APPS } from "../src/web/lib/app-config";
import { api, useFakeAgents } from "./chat-helpers";
import { goApp, openMobile, phone } from "./mobile-helpers";
import { env, ready, record, shot } from "./web-helpers";

useFakeAgents();
const addBot = (name: string) => api("/api/v1/bots/native", { name, engine: "codex", level: "full", projectPaths: [] });
const draft = (page: Page) => page.locator('[data-window="chat"] .chat-input').evaluate((e) => e.querySelector("textarea")?.value || e.textContent);
const ai = { name: "AI로 구성", exact: true };

test("8개 메뉴의 예시와 선택 정보를 채팅 초안에만 추가한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  record("session-ai-test", "구성 시험 기록");
  await addBot("정리 봇");
  await addBot("검토 봇");
  await ready(page);
  const examples = [
    ["sessions", "메모로 남기기"], ["activity", "활동 통계"], ["notes", "중복 삭제"], ["blueprint", "파이프라인 초안"],
    ["messenger", "새 방 구성"], ["bots", "역할 점검"], ["tasks", "완료 대조"], ["calendar", "작업일지"],
  ] as const;
  for (const [id, label] of examples) {
    await page.locator(`.dock-item[aria-label="${APPS[id].title}"]`).click();
    const win = page.locator(`.window[data-window="${id}"]`);
    if (id === "sessions") {
      await win.locator(".session-row").filter({ hasText: "구성 시험 기록" }).click();
      await expect(win.locator(".detail-header")).toContainText("구성 시험 기록");
    }
    await win.locator(".titlebar").getByRole("button", ai).click();
    const dialog = page.getByRole("dialog", { name: /AI로 구성/ });
    const review = dialog.getByText("Chat에서 요청 확인");
    await dialog.getByRole("button", { name: label }).click();
    await expect(review).toBeDisabled();
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: /정리 봇/ }).click();
    const example = await dialog.locator("textarea").inputValue();
    expect(example).toBeTruthy();
    if (id === "calendar") await dialog.getByRole("checkbox").uncheck();
    if (id === "sessions") await shot(page, "ai-sessions");
    await review.click();
    await expect.poll(() => draft(page)).toContain(example);
    expect(await draft(page)).toContain("session-ai-test");
  }
  expect(await draft(page)).not.toContain("표시 월");
  await expect(page.locator('[data-window="chat"] .titlebar').getByRole("button", ai)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("도구가 많은 창의 최소 폭에서도 AI 버튼과 제목이 들어간다", async ({ page }) => {
  await ready(page);
  for (const id of ["notes", "activity", "calendar", "blueprint"] as const) {
    await page.locator(`.dock-item[aria-label="${APPS[id].title}"]`).click();
    const win = page.locator(`.window[data-window="${id}"]`);
    await win.evaluate((el, width) => { el.style.width = width + "px"; }, APPS[id].min.w);
    const bar = win.locator(".titlebar");
    for (const size of [18, 32]) {
      await page.evaluate(px => document.documentElement.style.setProperty("--font-scale", String(px / 13)), size);
      await expect(bar.locator(".window-title")).toHaveCSS("font-size", size + "px");
      await expect(bar.getByRole("button", ai)).toBeVisible();
      expect(await bar.evaluate(el => {
        const caption = el.querySelector(".window-caption")!;
        return el.scrollWidth <= el.clientWidth && caption.scrollWidth <= caption.clientWidth;
      }), id + " " + size).toBe(true);
    }
  }
});

test("봇이 없으면 전송을 막고 별도 창에서 작성한 요청은 채팅 창에 전달한다", async ({ page }) => {
  await page.goto(env.url + "/?window=notes");
  const button = page.locator(".titlebar").getByRole("button", ai);
  await button.click();
  const dialog = page.getByRole("dialog", { name: /AI로 구성/ });
  await expect(dialog.getByText("봇 관리 열기")).toBeVisible();
  await dialog.getByText("메모 취합").click();
  await expect(dialog.getByText("Chat에서 요청 확인")).toBeDisabled();
  await expect(dialog).not.toContainText("채팅에서 내용을 확인");
  await dialog.getByRole("button", { name: "닫기" }).click();
  await addBot("취합 봇");
  await button.click();
  await shot(page, "ai-notes");
  await dialog.getByText("메모 취합").click();
  const popup = page.waitForEvent("popup");
  await dialog.getByText("Chat에서 요청 확인").click();
  const chat = await popup;
  await expect.poll(() => draft(chat)).toContain("원문 링크");
});

test.describe("모바일", () => {
  test.use(phone(320, 568));
  test("상단 버튼에서 직접 쓴 요청과 선택일을 채팅으로 넘긴다", async ({ page }) => {
    await addBot("일정 봇");
    await openMobile(page);
    const top = page.locator(".m-top");
    await expect(top.getByRole("button", ai)).toHaveCount(0);
    await goApp(page, "일정", "calendar");
    await top.getByRole("button", ai).tap();
    const dialog = page.getByRole("dialog", { name: /AI로 구성/ });
    await dialog.locator("textarea").fill("회의만 정리해 줘");
    await shot(page, "ai-phone");
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
    await dialog.getByText("Chat에서 요청 확인").tap();
    await expect.poll(() => draft(page)).toContain("회의만 정리해 줘");
    expect(await draft(page)).toContain("선택일");
    await expect(top.getByRole("button", ai)).toHaveCount(0);
  });
});
