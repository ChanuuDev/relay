import { expect, test } from "@playwright/test";
import { api, prepare, useFakeAgents } from "./chat-helpers";
import { openMobile, phone } from "./mobile-helpers";
import { shot } from "./web-helpers";

useFakeAgents();

for (const engine of ["codex", "claude", "antigravity"]) {
  test(`${engine} 공개 응답을 최종 답 앞에 표시한다`, async ({ page }) => {
    const { chat, errors } = await prepare(page, { engine }, ["문서 확인 #responses"]);
    const reply = chat.locator('.chat-msg[data-role="assistant"]').last();
    const activity = reply.locator(".chat-steps");
    if (engine === "claude") {
      await expect(activity).toContainText("문서의 항목을 확인했습니다.");
    } else {
      await expect(activity).toContainText("완료 · 문서 확인");
    }
    if (engine === "antigravity") {
      await expect(activity).toContainText("검토를 마쳤습니다.");
    } else {
      const group = activity.locator(".chat-viewed");
      await expect(group.locator("summary")).toHaveText(engine === "codex" ? "이미지 1개 생성함" : "이미지 1개 첨부함");
      await expect.poll(() => group.locator("img").evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      if (engine === "codex") {
        const search = activity.locator(".chat-tool-group").filter({ hasText: "달력 아이콘" });
        await search.locator("summary").click();
        await expect(search.locator(".chat-tool-detail")).toBeVisible();
      }
    }
    await expect(activity).not.toContainText("받은 말");
    await shot(chat.locator(".chat-main"), "responses-" + engine);
    expect(errors).toEqual([]);
  });

  test(`${engine}가 확인한 이미지를 채팅에 보관하고 묶어서 크게 연다`, async ({ page, browser }) => {
    const { chat, id, errors } = await prepare(page, { engine }, ["아이콘 확인 #views"]);
    const count = engine === "codex" ? 3 : 1;
    const reply = chat.locator('.chat-msg[data-role="assistant"]').last();
    const group = reply.locator(".chat-viewed"), summary = group.locator("summary");
    const thumbs = group.locator("img");
    await expect(summary).toHaveText(`이미지 ${count}개 확인함`);
    await expect(thumbs).toHaveCount(count);
    await expect.poll(() => thumbs.evaluateAll(images => images.filter(i => (i as HTMLImageElement).naturalWidth > 0).length)).toBe(count);
    const report = JSON.stringify((await api(`/api/v1/chats/${id}`)).messages.at(-1).activity);
    expect(report).not.toMatch(/base64|hidden result|iVBORw0KGgo/);
    await shot(chat.locator(".chat-main"), "viewed-" + engine);
    expect(errors).toEqual([]);
    if (engine === "codex") {
      await summary.click();
      await expect(thumbs.first()).not.toBeVisible();
      await summary.click();
      await group.getByRole("button", { name: "확인한 이미지 2 크게 보기" }).click();
      const dialog = page.getByRole("dialog", { name: "확인한 이미지 2" });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      // 기존 Radix 확대 창이 배경 스크롤을 막는 스타일은 CSP에서 차단된다.
      expect(errors.filter(text => !text.startsWith("Applying inline style violates the following Content Security Policy"))).toEqual([]);
      const context = await browser.newContext(phone(360));
      try {
        const mobile = await context.newPage();
        await mobile.addInitScript(thread => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
        await openMobile(mobile);
        const restored = mobile.locator(".chat-viewed");
        await expect(restored).toBeVisible();
        await expect.poll(() => restored.locator("img").evaluateAll(images => images.map(i => (i as HTMLImageElement).naturalWidth > 0))).toEqual([true, true, true]);
        expect(await restored.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
        await shot(restored, "viewed-mobile");
      } finally { await context.close(); }
    }
  });
}
