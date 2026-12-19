import { test, expect } from "@playwright/test";
import { APPS, APP_IDS } from "../src/web/lib/app-config";
import { ready, useRelayServer } from "./web-helpers";
import { shot } from "./chat-helpers";

useRelayServer();

test("데스크톱 앱 제목 표시줄은 채팅과 같은 높이와 간격을 쓴다", async ({ page }) => {
  test.setTimeout(120000);
  await ready(page);
  for (const id of ["chat" as const, ...APP_IDS.filter(id => id !== "chat")]) {
    const win = page.locator('.window[data-window="' + id + '"]');
    const button = page.locator('.dock-item[aria-label="' + APPS[id].title + '"]');
    await button.click();
    await page.mouse.move(0, 0);
    const bar = win.locator(".titlebar");
    await expect(bar).toBeVisible();
    if (id === "inventory") await expect(bar.getByRole("button", { name: "AI로 구성" })).toBeVisible();
    await shot(page, "bar-" + id);
    await expect(bar.locator('input, [role="tablist"]:visible, [data-slot="badge"], [title]')).toHaveCount(0);
    if (["inventory", "calendar", "activity", "office", "command"].includes(id)) {
      await expect(win.locator(".window-tools, .iv-toolbar")).toHaveCount(0);
    }
    if (id === "office") await expect(bar.locator(".office-legend")).toBeVisible();
    if (id === "calendar" || id === "activity") await expect(bar.locator(".cal-nav-pill")).toBeVisible();
    if (id === "blueprint") {
      await expect(bar.locator(".bp-title-tools button")).toHaveCount(6);
      await expect(win.locator(".window-tools .bp-mode-tabs")).toBeVisible();
    }
    if (id === "files") await expect(bar.getByRole("button", { name: "미리 보기 창" })).toBeVisible();
    const sizes = await bar.evaluate(el => {
      const css = getComputedStyle(el);
      const title = getComputedStyle(el.querySelector(".window-title")!);
      return {
        height: parseFloat(css.height), gap: css.columnGap, left: css.paddingLeft, right: css.paddingRight,
        titleGap: title.columnGap, font: title.fontSize, weight: title.fontWeight,
        app: el.querySelector<HTMLElement>(".app-icon")!.offsetWidth,
        actions: getComputedStyle(el.querySelector(".titlebar-actions")!).columnGap,
        icons: Array.from(el.querySelectorAll<HTMLButtonElement>(".titlebar-icons button, .window-popout, .window-control")).every(button =>
          button.innerText.trim() === "" && button.hasAttribute("aria-label") && button.offsetHeight === 28 && button.querySelector("svg")),
      };
    });
    expect(sizes, id).toEqual({
      height: 52, gap: "12px", left: "16px", right: "12px", titleGap: "6px", font: "13px", weight: "600",
      app: 20, actions: "12px", icons: true,
    });
    if (["inventory", "calendar", "activity", "office", "command", "blueprint", "files"].includes(id)) {
      await win.evaluate((el, min) => {
        el.style.width = min + "px";
        document.documentElement.style.setProperty("--font-scale", String(18 / 13));
      }, APPS[id].min.w);
      await expect(bar.locator(".window-title")).toHaveCSS("font-size", "18px");
      await shot(page, "narrow-" + id);
      const compact = await bar.evaluate(el => {
        const title = el.querySelector(".window-caption")!;
        const actions = el.querySelector(".titlebar-actions")!;
        return { clipped: title.scrollWidth > title.clientWidth, gap: actions.getBoundingClientRect().left - title.getBoundingClientRect().right };
      });
      expect(compact.clipped, id).toBe(false);
      expect(compact.gap, id).toBeGreaterThanOrEqual(10);
      await page.evaluate(() => document.documentElement.style.setProperty("--font-scale", "1"));
    }
  }
});
