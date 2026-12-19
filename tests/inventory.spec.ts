import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { api, shot, useFakeAgents } from "./chat-helpers";
import { goApp, openMobile, phone } from "./mobile-helpers";
import { binary, env, ready, spawnEnv } from "./web-helpers";

useFakeAgents();
const endpoint = "/api/v1/bots/native";
test.describe("mobile shortcuts", () => {
  test.use(phone());
  test("Inventory from Bots overview", async ({ page }) => {
    await api(endpoint, { name: "시험 봇", engine: "codex", level: "full", projectPaths: [] });
    await openMobile(page);
    await goApp(page, "Bots", "bots");
    await page.getByRole("button", { name: /Inventory · 스킬/ }).tap();
    await expect(page.locator(".inventory h2")).toHaveText("Inventory");
  });
  test("Inventory pinned shortcut, old PC and reconnect", async ({ page }) => {
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(env.url);
    await page.getByRole("button", { name: "전체 앱", exact: true }).tap();
    const panel = page.locator(".mh-panel");
    await panel.getByText("바로가기 편집").tap();
    await panel.getByLabel("1번 바로가기", { exact: true }).selectOption("inventory");
    await page.reload();
    await page.route("**/bots/native/inventory", route => route.fulfill({ status: 404, json: {} }), { times: 1 });
    await page.locator(".mh-dock").getByRole("button", { name: "Inventory" }).tap();
    const area = page.locator(".inventory");
    await expect(area.getByRole("alert")).toContainText("업데이트");
    await area.getByText("다시 시도").tap();
    await expect(area.getByRole("heading", { name: "Inventory" })).toBeVisible();
    await area.getByRole("button", { name: "가져오기", exact: true }).tap();
    const dialog = area.locator("dialog[open]");
    await dialog.getByRole("button", { name: "이 PC" }).tap();
    await expect(dialog.locator("label").first()).toBeVisible();
    expect(await dialog.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThan(3);
    await dialog.locator("label").first().tap();
    await expect(dialog.getByText("보관만")).toBeInViewport({ ratio: 1 });
    await shot(page, "inventory-small");
    await dialog.getByText("보관만").tap();
    await area.getByText("변경안 적용", { exact: true }).tap();
    await expect(area.getByRole("status")).toContainText("저장했습니다");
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
        await page.locator('.dock-item[aria-label="Bots"]').click();
        await page.locator(".bots-row[data-shelf=skills]").click();
      }
      const area = page.locator(".inventory");
      await area.getByRole("button", { name: "가져오기", exact: true }).click();
      const dialog = area.locator("dialog[open]").last();
      await dialog.getByRole("button", { name: /Claude Code/ }).click();
      await dialog.locator("label").filter({ hasText: "frontend-design" }).click();
      await dialog.getByText("보관 후 봇 선택").click();
      await dialog.locator("label").filter({ hasText: bot.name }).click();
      await dialog.getByText("배정 검토").click();
      await area.getByText("변경안 적용", { exact: true }).click();
      const row = area.locator("button.iv-row").filter({ hasText: "frontend-design" });
      await expect(row).toContainText("1개");
      expect(await area.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(3);
      await shot(page, mobile ? "inventory-mobile" : "inventory-desktop");
      await row.click();
      await area
        .locator("aside")
        .getByRole("button", { name: /기획 설계 봇/ })
        .click();
      await area.getByLabel("docs 선택").selectOption("exclude");
      if (mobile) await page.route("**/api/v1/bots/native/inventory", (route) => route.abort(), { times: 1 });
      await area.getByText("변경 저장").click();
      if (mobile) {
        await expect(area.getByText(/오프라인 초안 1건/)).toBeVisible();
        const before = await api(endpoint + "/inventory", { action: "list" });
        expect(before.state.rules).toHaveLength(1);
        await area.getByText("다시 검토", { exact: true }).click();
      }
      await area.getByText("변경안 적용", { exact: true }).click();
      await expect(area.getByRole("status")).toContainText("저장했습니다");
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
        await area.getByText("이번 변경 되돌리기").click();
        await area.getByText("변경안 적용", { exact: true }).click();
        await expect(area.getByLabel("docs 선택")).toHaveValue("inherit");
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
  await win.getByRole("button", { name: /AI 제안/ }).click();
  await win.getByText("변경안 적용", { exact: true }).click();
  await expect(win.locator("button.iv-row")).toContainText("1개");
  await win.getByText("AI로 구성", { exact: true }).click();
  await win.getByLabel("변경안을 작성할 봇").selectOption(bot.id);
  await win.locator("dialog textarea").fill("기획 도구를 검토해 줘");
  await win.getByText("Chat에서 요청 확인").click();
  const input = page.locator('.window[data-window="chat"] .chat-input');
  await expect.poll(async () => input.evaluate((e) => e.querySelector("textarea")?.value || e.textContent)).toContain("기획 도구를 검토해 줘");
});
