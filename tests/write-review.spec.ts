import { test, expect } from "@playwright/test";
import { env, useRelayServer } from "./web-helpers";

useRelayServer();

test("계산 기록 거절 후 대기열이 비어도 설정에서 원본을 확인하고 서버와 대조한다", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "relayPreview", { value: { version: 1 } }));
  let item: unknown;
  let restored = false;
  await page.route("**/api/v1/calculator/history", (route) => {
    if (route.request().method() === "POST") {
      item = route.request().postDataJSON().item;
      return route.fulfill({ status: 429, json: {} });
    }
    return route.fulfill({ json: { items: restored ? [item] : [] } });
  });
  await page.goto(env.url + "/?window=calculator");
  for (const key of ["2", "+", "3", "="])
    await page.locator('.calc-key[data-key="' + key + '"]').click({ timeout: 4000 });
  await page.waitForFunction(
    () =>
      !localStorage.getItem("relay-calculator-pending-v1") &&
      Object.keys(localStorage).some(
        (k) => k.startsWith("relay-write-pending-v1:") && JSON.parse(localStorage.getItem(k)!).state === "rejected",
      ),
    undefined,
    { timeout: 4000 },
  );
  await page.goto(env.url + "/?window=settings");
  await page.getByText(/계산 기록 · 저장 거절 429/).click({ timeout: 5000 });
  await expect(page.getByLabel("저장 요청 원본")).toHaveValue(/"result":"5"/);
  await page.getByRole("button", { name: "서버와 대조" }).click();
  await expect(page.getByText(/서버와 일치하는/)).toBeVisible();
  restored = true;
  await page.getByRole("button", { name: "서버와 대조" }).click();
  await expect(page.getByText(/저장 확인 필요/)).toHaveCount(0);
});
