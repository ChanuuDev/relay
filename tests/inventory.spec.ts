import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { api, shot, useFakeAgents } from "./chat-helpers";
import { goApp, openMobile, phone } from "./mobile-helpers";
import { binary, env, ready, spawnEnv } from "./web-helpers";

useFakeAgents();
const endpoint = "/api/v1/bots/native";

test("Inventory 로딩과 재시도, 새로고침 중 기존 목록 유지", async ({ page }) => {
  const first = Promise.withResolvers<void>(), retry = Promise.withResolvers<void>(), refresh = Promise.withResolvers<void>();
  let calls = 0;
  await page.route("**/api/v1/bots/native/inventory", async (route) => {
    const attempt = ++calls;
    if (attempt === 1) {
      await first.promise;
      return route.abort();
    }
    await (attempt === 2 ? retry : refresh).promise;
    await route.continue();
  });
  await page.goto(env.url + "/?window=inventory");
  const win = page.locator('[data-window="inventory"]');
  const loading = win.locator(".iv-loading");
  await expect(loading.getByRole("status")).toContainText("도구 목록");
  await expect(loading.locator("aside")).toBeVisible();
  await expect(loading.locator('[role="status"] svg')).toHaveCSS("animation-name", "browser-spin");
  await expect(loading.locator('[data-slot="skeleton"]').first()).toHaveCSS("animation-name", "pulse");
  await shot(page, "inventory-loading");
  first.resolve();
  await win.getByRole("button", { name: "다시 시도" }).click();
  await expect(loading).toBeVisible();
  await expect(win.getByRole("alert")).toHaveCount(0);
  retry.resolve();
  const grid = win.locator(".iv-ready .iv-grid");
  await expect(grid).toBeVisible();
  const reload = win.getByRole("button", { name: "새로고침" });
  await reload.click();
  await expect(reload).toBeDisabled();
  await expect(grid).toHaveAttribute("aria-busy", "true");
  await expect(grid).toBeVisible();
  await expect(loading).toHaveCount(0);
  refresh.resolve();
  await expect(reload).toBeEnabled();
  await expect(grid).toHaveAttribute("aria-busy", "false");
});

test.describe("mobile shortcuts", () => {
  test.use(phone());
  test("Inventory 로딩은 작은 화면과 동작 줄이기를 따른다", async ({ page }) => {
    const list = Promise.withResolvers<void>();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/v1/bots/native/inventory", async (route) => {
      await list.promise;
      await route.continue();
    });
    await openMobile(page);
    await goApp(page, "Inventory", "inventory");
    const loading = page.locator(".iv-loading");
    await expect(loading.getByRole("status")).toContainText("도구 목록");
    await expect(loading.locator("aside")).toBeHidden();
    expect(await loading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await loading.locator(".iv-row").first().evaluate(row => {
      const [left, right] = Array.from(row.children, child => child.getBoundingClientRect());
      return Math.abs(left!.top + left!.height / 2 - right!.top - right!.height / 2);
    })).toBeLessThan(1);
    await expect(loading.locator('[role="status"] svg')).toHaveCSS("animation-name", "none");
    await expect(loading.locator('[data-slot="skeleton"]').first()).toHaveCSS("animation-name", "none");
    await shot(page, "inventory-loading-mobile");
    list.resolve();
    await expect(page.locator(".iv-ready.m-inventory")).toBeVisible();
  });
  test("Inventory mobile spacing for long import lists", async ({ page }) => {
    const home = (spawnEnv as Record<string, string | undefined>).RELAY_USER_HOME!;
    const names = ["accessibility-review", "api-docs", "browser-tests", "build-tools", "design-system", "frontend-design", "git-workflow"];
    for (let i = 0; i < 153; i++) {
      const name = names[i] ?? `tool-${i}`;
      const dir = path.join(home, ".codex", "skills", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: UI 검증\n---\n` + (i === 0 ? "scripts/check.py" : ""));
    }
    await page.setViewportSize({ width: 412, height: 854 });
    await openMobile(page);
    await goApp(page, "Inventory", "inventory");
    await page.evaluate(() => document.documentElement.classList.replace("dark", "light"));
    const area = page.locator(".m-inventory");
    await expect(area.getByText("첫 도구 추가")).toBeVisible();
    await shot(page, "empty-light");
    await area.getByRole("button", { name: "가져오기", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "가져오기" });
    const rows = sheet.locator(".iv-candidates label");
    await expect(rows).toHaveCount(153);
    await shot(page, "import-light");
    await sheet.getByRole("checkbox", { name: /전체 선택/ }).check();
    await expect(sheet.getByText("153개 선택")).toBeVisible();
    for (const width of [412, 320]) {
      if (width === 320) await page.setViewportSize({ width, height: 568 });
      const origin = await sheet.getByRole("combobox", { name: "가져올 출처" }).boundingBox();
      const scope = await sheet.getByRole("combobox", { name: "범위" }).boundingBox();
      const gap = await sheet.evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue("--gap-inline")));
      expect(scope!.y - origin!.y - origin!.height).toBeCloseTo(gap, 0);
      const title = await rows.first().locator("b").boundingBox();
      const meta = await rows.first().locator(":scope > small").boundingBox();
      expect(meta!.x).toBeCloseTo(title!.x, 0);
      expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
      await expect(sheet.getByText("보관만")).toBeInViewport({ ratio: 1 });
      await shot(page, "import-selected-" + width);
    }
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last()).toBeInViewport({ ratio: 1 });
  });

  test("Inventory public installation and removal", async ({ page }) => {
    test.skip(!process.env.RELAY_TEST_PUBLIC_INVENTORY, "공개 레지스트리 연결 시험");
    test.setTimeout(120000);
    const bot = (await api(endpoint, { name: "설치 시험 봇", engine: "codex", level: "full", projectPaths: [] })).bot;
    await page.goto(env.url);
    await page.getByRole("button", { name: "전체 앱", exact: true }).tap();
    await page.locator(".mh-panel").getByRole("button", { name: "Inventory", exact: true }).tap();
    const area = page.locator('[data-window="inventory"] .inventory');
    for (const [kind, query, name] of [
      ["스킬", "https://github.com/anthropics/skills/tree/main/skills/frontend-design", "frontend-design"],
      ["CLI", "prettier", "prettier"],
      ["MCP", "https://www.npmjs.com/package/@modelcontextprotocol/server-everything", "mcp-server-everything"],
    ] as const) {
      await area.getByRole("button", { name: "설치", exact: true }).tap();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: kind, exact: true }).tap();
      await dialog.getByLabel("검색어 또는 주소").fill(query);
      await dialog.getByRole("button", { name: "검색", exact: true }).tap();
      await dialog.locator(".iv-package").first().tap({ timeout: 15000 });
      await shot(page, "install-" + name);
      await dialog.getByText("이 PC에 설치").tap();
      await expect(dialog).toHaveCount(0, { timeout: 35000 });
      const row = area.locator("button.iv-row").filter({ hasText: name });
      await expect(row).toBeVisible();
    }
    await shot(page, "inventory-installed");
    await page.setViewportSize({ width: 320, height: 568 });
    expect(await area.locator(".mi-items").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
    await shot(page, "inventory-compact");
    await page.setViewportSize({ width: 390, height: 844 });
    await area.getByRole("button", { name: "도구 관리" }).tap();
    await shot(page, "inventory-menu");
    await page.getByRole("dialog").getByRole("button", { name: "닫기" }).tap();
    await area.getByRole("tab", {name: "CLI"}).tap();
    await expect(area.locator("button.iv-row")).toHaveCount(1);
    await area.getByRole("tab", {name:"전체"}).tap();
    await area.getByLabel("이름 검색").fill("prettier");
    await expect(area.locator("button.iv-row")).toHaveCount(1);
    await area.getByLabel("검색어 지우기").tap();
    await page.evaluate(() => { document.documentElement.classList.replace("dark","light"); });
    await shot(page, "inventory-light");
    await page.evaluate(() => { document.documentElement.classList.replace("light","dark"); });
    await page.getByRole("combobox", { name: "출처" }).click();
    await page.getByRole("option", { name: "npm" }).click();
    await expect(area.locator("button.iv-row")).toHaveCount(2);
    await page.getByRole("combobox", { name: "출처" }).click();
    await page.getByRole("option", { name: "모든 출처" }).click();
    await area.locator("button.iv-row").filter({ hasText: "prettier" }).tap();
    await area.getByRole("button", { name: "봇에 배정", exact: true }).tap();
    await page.locator(".iv-modal label").filter({ hasText: bot.name }).tap();
    await page.locator(".iv-modal").getByText("배정 검토").tap();
    await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).tap();
    await expect(area.getByRole("button", { name: "삭제", exact: true })).toBeDisabled();
    await area.getByText("배정 해제", { exact: true }).tap();
    await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).tap();
    await area.getByRole("button", { name: "삭제", exact: true }).tap();
    await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).tap();
    await expect(area.locator("button.iv-row")).toHaveCount(2);
  });
  test("Inventory from Bots overview", async ({ page }) => {
    await api(endpoint, { name: "시험 봇", engine: "codex", level: "full", projectPaths: [] });
    await openMobile(page);
    await goApp(page, "Bots", "bots");
    await page.getByRole("button", { name: /Inventory · 스킬/ }).tap();
    await expect(page.locator('[data-window="inventory"] .inventory h2')).toContainText("보관한 도구");
  });
});

for (const mobile of [false, true])
  test.describe(mobile ? "mobile" : "desktop", () => {
    if (mobile) test.use(phone());
    test("Inventory import, assignment and reviewed exception", async ({ page }) => {
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const home = (spawnEnv as Record<string, string | undefined>).RELAY_USER_HOME!;
      const folder = path.join(home, ".claude", "skills", "frontend-design");
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "SKILL.md"), "---\nname: frontend-design\ndescription: 디자인 가이드\n---\n");
      const extra = path.join(folder, "..", "another-tool");
      mkdirSync(extra, { recursive: true });
      writeFileSync(path.join(extra, "SKILL.md"), "---\nname: another-tool\ndescription: 시험\n---\n");
      mkdirSync(path.join(home, ".codex"), { recursive: true });
      writeFileSync(path.join(home, ".codex", "config.toml"), '[mcp_servers.docs]\ncommand="node"');
      const bot = (await api(endpoint, { name: "기획 설계 봇", engine: "codex", level: "full", projectPaths: [] })).bot;
      if (mobile) {
        await page.goto(env.url);
        await page.getByRole("button", { name: "전체 앱", exact: true }).tap();
        await shot(page, "inventory-apps");
        await page.locator(".mh-panel").getByRole("button", { name: "Inventory", exact: true }).tap();
      } else {
        await ready(page);
        await page.locator('.dock-item[aria-label="Inventory"]').click();
      }
      const area = page.locator('[data-window="inventory"] .inventory');
      await expect(area).toBeVisible();
      await expect(area.getByRole("heading",{name:mobile ? /^보관한 도구/ : "아직 보관한 도구가 없습니다"})).toBeVisible();
      if (mobile) await expect(area).toHaveClass(/m-inventory/);
      else {
        await expect(area.getByRole("heading", { name: "Inventory" })).toHaveCount(0);
        await expect(area.locator(".iv-label, nav")).toHaveCount(0);
        const body = page.locator(".inventory-body");
        await expect(body).toHaveCSS("backdrop-filter", /blur/);
        await expect(area).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        const center = await area.locator('[data-slot="empty"]').evaluate((el) => {
          const a = el.getBoundingClientRect(), b = el.closest(".iv-grid")!.getBoundingClientRect();
          return Math.max(Math.abs(a.left + a.width / 2 - b.left - b.width / 2), Math.abs(a.top + a.height / 2 - b.top - b.height / 2));
        });
        expect(center).toBeLessThan(2);
        const reference = page.locator('[data-window="sessions"] [data-slot="empty"]').first();
        for (const slot of ["empty-icon", "empty-title", "empty-description", "empty-header"]) {
          const selector = '[data-slot="' + slot + '"]';
          const expected = await reference.locator(selector).evaluate(el => {
            const style = getComputedStyle(el);
            return { height: style.height, fontSize: style.fontSize, fontWeight: style.fontWeight, gap: style.gap };
          });
          const part = area.locator(selector);
          if (slot === "empty-icon") await expect(part).toHaveCSS("height", expected.height);
          else if (slot === "empty-header") await expect(part).toHaveCSS("gap", expected.gap);
          else {
            await expect(part).toHaveCSS("font-size", expected.fontSize);
            await expect(part).toHaveCSS("font-weight", expected.fontWeight);
          }
        }
        await page.locator("html").evaluate(el => el.setAttribute("data-solid", ""));
        await expect(body).toHaveCSS("backdrop-filter", "none");
        await expect(body).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await page.locator("html").evaluate(el => el.removeAttribute("data-solid"));
      }
      await shot(page, mobile ? "inventory-empty-mobile" : "inventory-empty");
      await area.getByRole("button", { name: "가져오기", exact: true }).click();
      const dialog = page.locator(".iv-modal").last();
      if (mobile) {
        await dialog.getByRole("combobox", { name: "가져올 출처" }).tap();
        await page.getByRole("option", { name: "Claude Code" }).tap();
      } else await dialog.getByRole("button", { name: /Claude Code/ }).click();
      const all = dialog.getByRole("checkbox", {name:/전체 선택/});
      await expect(dialog.locator(".iv-scroll label").filter({hasText:"another-tool"})).toBeVisible();
      await dialog.getByRole("combobox", { name: "범위" }).click();
      await expect(page.getByRole("listbox")).toBeVisible();
      await shot(page, mobile ? "inventory-select-mobile" : "inventory-select");
      await page.getByRole("option", {name:"개인 설정"}).click();
      const search = dialog.getByLabel("도구 검색");
      await search.fill("frontend-design");
      await all.check();
      await search.clear();
      await expect(all).toBeChecked({indeterminate:true});
      await all.check();
      await expect(all).toBeChecked();
      await shot(page, mobile ? "inventory-all-mobile" : "inventory-all");
      await search.fill("another-tool");
      await all.uncheck();
      await search.clear();
      await expect(dialog.getByText("1개 선택")).toBeVisible();
      await expect(dialog.locator("label").filter({hasText:"frontend-design"}).getByRole("checkbox")).toBeChecked();
      await dialog.getByText("보관 후 봇 선택").click();
      await dialog.getByRole("checkbox", {name:/전체 선택/}).check();
      await expect(dialog.locator("label").filter({hasText:bot.name}).getByRole("checkbox")).toBeChecked();
      await dialog.getByText("배정 검토").click();
      await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).click();
      const row = area.locator("button.iv-row").filter({ hasText: "frontend-design" });
      await expect(row).toContainText("1개");
      expect(await area.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(3);
      await shot(page, mobile ? "inventory-mobile" : "inventory-desktop");
      if (!mobile) {
        const win = page.locator('[data-window="inventory"]');
        const width = await win.evaluate(el => el.style.width);
        await win.evaluate(el => { el.style.width = "480px"; });
        await expect(win.locator(".titlebar").getByRole("button", { name: "가져오기", exact: true })).toBeInViewport();
        expect(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
        await shot(page, "inventory-small");
        await win.evaluate((el, value) => { el.style.width = value; }, width);
        await area.getByLabel("이름 검색").fill("not-in-catalog");
        await expect(area.locator(".iv-label")).toHaveCount(0);
        await area.getByRole("button", { name: "필터 초기화" }).click();
        await expect(row).toBeVisible();
      }
      await row.click();
      for (const [action,state] of [["끄기","꺼짐"],["켜기","켜짐"]] as const) {
        await area.locator(".iv-control").getByRole("button", {name:action,exact:true}).click();
        await page.locator(".iv-modal").getByText("변경안 적용", {exact:true}).click();
        await expect(area.locator(".iv-control")).toContainText(state);
        const view=await api(endpoint+"/inventory",{action:"effective",botId:bot.id});
        expect(view.rows.find((r:{tool:{name:string}})=>r.tool.name==="frontend-design").status).toBe(action==="끄기"?"제외":"추가");
      }
      await shot(page, mobile ? "inventory-control-mobile" : "inventory-control");
      await area
        .locator("aside")
        .getByRole("button", { name: /기획 설계 봇/ })
        .click();
      const settings=page.locator('[data-window="bots"] .inventory');
      await page.getByRole("combobox", { name: "docs 선택" }).click();
      await page.getByRole("option", { name: "제외" }).click();
      if (mobile) await page.route("**/api/v1/bots/native/inventory", (route) => route.abort(), { times: 1 });
      await settings.getByText("변경 저장").click();
      if (mobile) {
        await expect(settings.getByText(/오프라인 초안 1건/)).toBeVisible();
        const before = await api(endpoint + "/inventory", { action: "list" });
        expect(before.state.rules).toHaveLength(1);
        await settings.getByText("다시 검토", { exact: true }).click();
      }
      await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).click();
      await expect(settings.getByRole("status")).toContainText("저장했습니다");
      const effective = await api(endpoint + "/inventory", { action: "effective", botId: bot.id });
      expect(effective.rows.some((r: { status: string }) => r.status === "제외")).toBe(true);
      await shot(page, mobile ? "inventory-tools-mobile" : "inventory-tools");
      if (!mobile) {
        const cli = spawnSync(binary, ["inventory", "list", "--json", "--data-dir", env.dir], {
          env: spawnEnv,
          encoding: "utf8",
          timeout: 12000,
          windowsHide: true,
        });
        expect(cli.status, cli.stderr).toBe(0);
        expect(JSON.parse(cli.stdout).state.rules).toHaveLength(2);
        await settings.getByText("이번 변경 되돌리기").click();
        await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).click();
        await expect(settings.getByLabel("docs 선택")).toHaveText("기본 따르기");
      }
      expect(errors).toEqual([]);
    });
  });

test("Inventory AI proposal, Chat draft and bot engine switch", async ({ page }) => {
  page.setDefaultTimeout(9500);
  const bot = (await api(endpoint, { name: "도구 관리 봇", engine: "codex", level: "full", projectPaths: [] })).bot;
  await ready(page);
  await page.locator('.dock-item[aria-label="Bots"]').click();
  const win = page.locator('.window[data-window="bots"]');
  await win.locator(".bots-row[data-bot]").click();
  page.once("dialog", (d) => d.accept());
  await win.locator(".botset-engines").getByText("Claude Code").click();
  await win.getByRole("button", { name: "저장", exact: true }).click();
  await expect.poll(async () => (await api(endpoint)).items[0].engine).toBe("claude");
  const cli = (args: string[]) =>
    spawnSync(binary, ["inventory", ...args, "--json", "--data-dir", env.dir], {
      env: { ...spawnEnv, RELAY_BOT_ID: bot.id },
      encoding: "utf8",
      timeout: 12000,
      windowsHide: true,
    });
  const scan = cli(["scan", "--engine", "pc"]);
  expect(scan.status, scan.stderr).toBe(0);
  const targetId = JSON.parse(scan.stdout).candidates[0].id;
  const file = path.join(env.dir, "proposal.json");
  writeFileSync(
    file,
    JSON.stringify({
      baseRevision: 0,
      operations: [
        { op: "import", targetId },
        { op: "pin", targetId, botId: bot.id },
      ],
    })
  );
  const proposed = cli(["plan", "--file", file]);
  expect(proposed.status, proposed.stderr).toBe(0);
  const id = JSON.parse(proposed.stdout).id;
  expect(cli(["apply", "--plan", id, "--approve", id]).status).not.toBe(0);
  await win.locator(".bots-row[data-shelf=skills]").click();
  await win.getByRole("button", { name: /이력.*검토/ }).click();
  await page.locator(".iv-modal").getByRole("button", { name: /AI 제안/ }).click();
  await page.locator(".iv-modal").getByText("변경안 적용", { exact: true }).click();
  await expect(win.locator("button.iv-row")).toContainText("1개");
  await win.locator(".titlebar").getByRole("button", { name: "AI로 구성", exact: true }).click();
  await page.getByRole("combobox", { name: "변경안을 작성할 봇" }).click();
  await page.getByRole("option", { name: /도구 관리 봇/ }).click();
  await page.locator(".iv-modal textarea").fill("기획 도구를 검토해 줘");
  await expect(page.locator(".iv-modal")).not.toContainText("비밀값은 적지 마세요");
  await page.locator(".iv-modal").getByText("Chat에서 요청 확인").click();
  const input = page.locator('.window[data-window="chat"] .chat-input');
  await expect.poll(async () => input.evaluate((e) => e.querySelector("textarea")?.value || e.textContent)).toContain("기획 도구를 검토해 줘");
});
