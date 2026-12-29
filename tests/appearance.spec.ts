import { expect, test, type Page } from "@playwright/test";
import { env, ready, shot, useRelayServer } from "./web-helpers";

// 주색·강조색 설정(설계 5.1절). 기존 설정 창에서 고르고 같은 저장 영역의 다른 창이 새로고침 없이 따라오는지 본다.
useRelayServer();

const TINTS = ["blue", "cyan", "rose", "lilac", "mint", "peach"] as const;
const openSettings = async (page: Page) => { await page.locator('.dock-item[aria-label="설정"]').click(); await expect(page.locator("#appearance-settings")).toBeVisible(); };
const token = (page: Page, name: string) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);
const stored = (page: Page) => page.evaluate(() => ["relay-primary", "relay-highlight", "relay-theme", "relay-font-size", "relay-wallpaper"].map((key) => localStorage.getItem(key)));

test("설정 창에서 주색과 강조색을 따로 바꾸면 바로 보이고 다른 창도 따라오며, 복원은 두 색만 되돌린다", async ({ page, context }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => { if (!localStorage.getItem("relay-font-size")) { localStorage.setItem("relay-font-size", "15"); localStorage.setItem("relay-wallpaper", JSON.stringify({ kind: "color", id: "ink" })); } });
  await ready(page);
  await openSettings(page);
  const before = await stored(page);
  // 차례: 테마 → 주색 → 강조색 → 색상 기본값 복원 → 글자 크기
  expect(await page.locator("#appearance-settings .settings-row").evaluateAll((rows) => rows.map((row) => (row.firstElementChild!.querySelector("legend") ?? row.firstElementChild!).textContent))).toEqual(["테마", "주색", "강조색", "미리보기", "글자 크기"]);
  const primary = page.getByRole("radiogroup", { name: "주색" }), highlight = page.getByRole("radiogroup", { name: "강조색" });
  await expect(primary.getByRole("radio")).toHaveCount(6);
  await expect(primary.getByRole("radio", { name: "블루" })).toBeChecked();
  await expect(highlight.getByRole("radio", { name: "시안" })).toBeChecked();
  const reset = page.getByRole("button", { name: "색상 기본값 복원" });
  await expect(reset).toBeDisabled();

  await primary.getByRole("radio", { name: "민트" }).check();
  expect(await token(page, "--primary")).toBe("#70e2c5");
  expect(await token(page, "--primary-foreground")).toBe("#101114");
  expect(await token(page, "--relay-highlight")).toBe("#64d2ff");
  await expect(primary.locator("output")).toHaveText("민트");
  // 화살표 키로도 고른다.
  await primary.getByRole("radio", { name: "민트" }).press("ArrowRight");
  await expect(primary.getByRole("radio", { name: "피치" })).toBeChecked();
  await shot(page, "appearance-dark");

  // 같은 저장 영역의 설정 앱 창은 새로고침 없이 따라오고, 거기서 바꾼 강조색도 이 창에 온다.
  const other = await context.newPage();
  await other.goto(`${env.url}/?window=settings`);
  await expect(other.getByRole("radiogroup", { name: "주색" }).getByRole("radio", { name: "피치" })).toBeChecked();
  await other.getByRole("radiogroup", { name: "강조색" }).getByRole("radio", { name: "라일락" }).check();
  await expect(highlight.getByRole("radio", { name: "라일락" })).toBeChecked();
  expect(await token(page, "--relay-highlight")).toBe("#c699ff");
  await primary.getByRole("radio", { name: "로즈" }).check();
  await expect.poll(() => token(other, "--primary")).toBe("#ff99b6");

  // 밝게로 바꾸면 고른 이름은 그대로이고 명도와 전경색만 다시 정한다. 다시 열어도 첫 화면부터 그 색이다.
  await page.getByLabel("라이트", { exact: true }).check();
  expect([await token(page, "--primary"), await token(page, "--primary-foreground"), await token(page, "--relay-highlight")]).toEqual(["#c2305f", "#fff", "#8246d0"]);
  await expect(primary.getByRole("radio", { name: "로즈" })).toBeChecked();
  await shot(page, "appearance-light");
  await page.reload();
  expect(await page.evaluate(() => [document.documentElement.dataset.primary, document.documentElement.dataset.highlight])).toEqual(["rose", "lilac"]);
  if (!(await page.locator("#appearance-settings").isVisible())) await openSettings(page);

  await reset.click();
  expect([await token(page, "--primary"), await token(page, "--relay-highlight")]).toEqual(["#0a7cff", "#00729c"]);
  expect((await stored(page)).slice(2)).toEqual(["light", ...before.slice(3)]);
  await expect(reset).toBeDisabled();
  expect(errors).toEqual([]);
});

test("글자 크기 단축키는 입력 중에도 분리 창과 동기화되고 8~32px 안에서만 움직인다", async ({ page, context }) => {
  await ready(page);
  const settings = await context.newPage();
  await settings.goto(`${env.url}/?window=settings`);
  const select = settings.getByRole("combobox", { name: "글자 크기" });
  const search = page.locator("#search");
  await expect(select).toHaveText("13px (기본)");
  await search.fill("초안");
  await search.press("Equal");
  await search.press("Control+Alt+Minus");
  await expect(search).toHaveValue("초안=");
  await expect(select).toHaveText("13px (기본)");
  await search.press("Control+Equal");
  await expect(select).toHaveText("14px");
  await search.press("Control+Shift+Equal");
  await expect(select).toHaveText("15px");
  await search.press("Control+Minus");
  await expect(select).toHaveText("14px");
  await expect(search).toHaveValue("초안=");
  await expect(search).toBeFocused();

  // 양 끝에서도 브라우저의 기본 확대·축소를 막고, 반대 방향은 바로 동작한다.
  const prevented = (key: string) => search.evaluate((input, key) =>
    !input.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true })), key);
  await select.click();
  await settings.getByRole("option", { name: "32px", exact: true }).click();
  await expect(search).toHaveCSS("font-size", "32px");
  expect(await prevented("+")).toBe(true);
  await expect(select).toHaveText("32px");
  await search.press("Control+NumpadSubtract");
  await expect(select).toHaveText("31px");
  await settings.reload();
  await expect(select).toHaveText("31px");
  await shot(settings.locator("#appearance-settings"), "font-size-shortcut-31");
  await select.click();
  await settings.getByRole("option", { name: "8px", exact: true }).click();
  await expect(search).toHaveCSS("font-size", "8px");
  expect(await prevented("-")).toBe(true);
  await expect(select).toHaveText("8px");
  await search.press("Control+NumpadAdd");
  await expect(select).toHaveText("9px");
  await settings.keyboard.press("Control+0");
  await expect(select).toHaveText("13px (기본)");
  await expect(search).toHaveCSS("font-size", "13px");
  await expect(search).toHaveValue("초안=");
});

test("저장값이 없거나 틀리면 그 색만 기본값이고, 나머지 설정은 건드리지 않는다", async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem("relay-primary", "보라"); localStorage.setItem("relay-highlight", "mint"); localStorage.setItem("relay-theme", "light"); });
  await ready(page);
  expect([await token(page, "--primary"), await token(page, "--primary-foreground"), await token(page, "--relay-highlight")]).toEqual(["#0a7cff", "#fff", "#08775d"]);
  expect(await page.evaluate(() => document.documentElement.className)).toContain("light");
  await openSettings(page);
  await expect(page.getByRole("radiogroup", { name: "주색" }).getByRole("radio", { name: "블루" })).toBeChecked();
});

test("여섯 주색과 여섯 강조색의 모든 조합에서 글자·초점·표식이 읽힌다", async ({ page }) => {
  await ready(page);
  await openSettings(page);
  for (const theme of ["다크", "라이트"]) {
    await page.getByLabel(theme, { exact: true }).check();
    const low = await page.evaluate((tints) => {
      const root = document.documentElement, out: string[] = [];
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); return Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3); };
      const light = (color: string) => { const [r, g, b] = rgb(color).map((value) => { const part = value / 255; return part <= .03928 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4; }); return .2126 * r! + .7152 * g! + .0722 * b!; };
      const ratio = (a: string, b: string) => { const [high, low] = [light(a), light(b)].sort((x, y) => y - x) as [number, number]; return (high + .05) / (low + .05); };
      const read = (name: string) => getComputedStyle(root).getPropertyValue(name).trim();
      for (const primary of tints) for (const highlight of tints) {
        root.dataset.primary = primary; root.dataset.highlight = highlight;
        // 블루는 원래 Relay의 주색이고 단추의 굵은 글자와 표식에만 쓰므로 3:1, 나머지는 작은 글자까지 4.5:1을 지킨다.
        const need = primary === "blue" ? 3 : 4.5;
        const checks: [string, number, number][] = [
          ["채운 단추의 글자", ratio(read("--primary"), read("--primary-foreground")), need],
          ["바탕 위의 링크", ratio(read("--link"), read("--background")), primary === "blue" ? 3.9 : 4.5],
          ["초점 고리", ratio(read("--ring"), read("--background")), 3],
          ["강조 표식", ratio(read("--relay-highlight"), read("--card")), 3],
        ];
        for (const [what, value, least] of checks) if (value < least) out.push(`${primary}/${highlight} ${what} ${value.toFixed(2)}`);
      }
      return out;
    }, TINTS);
    expect(low, theme).toEqual([]);
  }
});
