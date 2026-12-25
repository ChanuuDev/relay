import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { shot } from "./chat-helpers";
import { commitRow, count, git, open, past, row, win } from "./git-helpers";
import { env, useRelayServer } from "./web-helpers";

// Git 창의 이력 보기: 그래프 표, 고른 커밋, 비교, 파일의 이력.
useRelayServer();

const rows = (page: Page) => page.locator(`${win} .git-commit-row`), list = (page: Page) => page.locator(`${win} .git-log-list`), chosen = (page: Page) => page.locator(`${win} .git-commit-row[aria-selected="true"]`);
const total = (page: Page, value: number) => expect(list(page)).toHaveAttribute("aria-rowcount", String(value));
const toLog = async (page: Page) => { await page.getByRole("tab", { name: "이력" }).click(); await expect(rows(page).first()).toBeVisible(); };
const bottom = (page: Page) => list(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });

/** 그린 줄마다 그 줄의 가운데에 찍힌 점의 자리. 줄기는 1.5px이라 5px보다 넓게 칠해진 곳만 점으로 본다. */
const dots = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>(".git-graph")!, ctx = canvas.getContext("2d")!, box = canvas.getBoundingClientRect(), dpr = canvas.width / box.width;
  return Array.from(document.querySelectorAll<HTMLElement>(".git-commit-row")).map((row) => {
    const at = row.getBoundingClientRect(), line = ctx.getImageData(0, Math.round((at.top + at.height / 2 - box.top) * dpr), canvas.width, 1).data, found: number[] = [];
    for (let x = 0, run = 0; x <= canvas.width; x++) { if (x < canvas.width && line[x * 4 + 3]! > 128) run += 1; else { if (run >= 5 * dpr) found.push(Math.round((x - run / 2) / dpr)); run = 0; } }
    return { subject: row.querySelector(".git-commit-subject")!.textContent!, found };
  });
});
async function aligned(page: Page, least: number) {
  const all = await dots(page);
  expect(all.length).toBeGreaterThanOrEqual(least);
  expect(all.filter((row) => row.found.length !== 1)).toEqual([]);
  return (subject: string) => all.find((row) => row.subject.includes(subject))!.found[0]!;
}

test("이력의 줄마다 그래프의 점이 하나씩 있고, 찾거나 브랜치로 거른 뒤에도 맞는다", async ({ page }) => {
  const { root, total: all } = past(), errors = await open(page, root);
  // 바뀐 파일이 없으면 마지막 커밋에서 이력으로 들어간다.
  await expect(page.locator(".git-last")).toContainText("목록을 다듬음 40");
  await page.getByRole("button", { name: "이력 보기" }).click();
  await total(page, all);
  await expect(chosen(page)).toContainText("목록을 다듬음 40");
  await expect(rows(page).first().locator('.git-label[data-current]')).toHaveText("main");
  await aligned(page, 15);
  await bottom(page);
  await expect(commitRow(page, "처음")).toBeInViewport();
  const at = await aligned(page, 15);
  // 곁가지의 점은 본줄기의 오른쪽에 있고, 합친 뒤에는 다시 한 줄이다.
  expect(at("찾기에 강조를 추가")).toBeGreaterThan(at("설명을 고침"));
  expect(at("찾기 브랜치를 합침")).toBe(at("처음"));
  await shot(page, "log-graph");

  await page.keyboard.press("Control+f");
  await expect(page.getByLabel("커밋 찾기")).toBeFocused();
  await page.keyboard.type("찾기");
  await total(page, 3);
  await aligned(page, 3);
  await page.keyboard.press("Escape");
  await total(page, all);
  await page.locator(".git-ref", { hasText: "feature/search" }).click();
  await total(page, 2);
  await expect(rows(page)).toContainText(["찾기에 강조를 추가", "처음"]);
  await aligned(page, 2);
  await page.getByRole("button", { name: "브랜치 거르기 끄기" }).click();
  await total(page, all);
  expect(errors).toEqual([]);
});

test("커밋이 바꾼 파일을 비교하고 Esc로 돌아와 이어서 고른다", async ({ page }) => {
  const { root, put } = past(4), errors = await open(page, root), detail = page.locator(".git-commit"), body = page.locator(".git-file-body");
  await toLog(page);
  // 합치기 커밋은 첫 부모와 견준다.
  await commitRow(page, "찾기 브랜치를 합침").click();
  await expect(detail.locator(".git-commit-body")).toHaveText("강조한 글자를 보인다.");
  await expect(detail).toContainText("첫 부모와 견준 파일입니다");
  await expect(detail.locator(".git-label")).toHaveText("v1.0.0");
  await row(page, "src/search.ts").click();
  await expect(count(page)).toHaveText("변경 1곳");
  await expect(page.locator(".git-diff .cm-editor")).toHaveCount(2);
  await expect(list(page)).toBeHidden();
  await expect(detail).toBeVisible();
  await shot(page, "log-compare");
  await page.keyboard.press("Escape");
  await expect(list(page)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(chosen(page)).toContainText("찾기 파일의 이름을 바꿈");
  await expect(row(page, "src/find.ts")).toContainText("search.ts → find.ts");
  // 첫 커밋의 파일은 모두 새 파일이다. F7은 첫 파일부터 열고 다음 파일로 잇는다.
  await page.keyboard.press("End");
  await expect(detail.locator("h3")).toHaveText("처음");
  await expect(row(page, "README.md")).toBeVisible();
  await page.keyboard.press("F7");
  await expect(count(page)).toHaveText("새 파일");
  await expect(page.locator(".git-file-name strong")).toHaveText("README.md");
  await page.keyboard.press("F7");
  await expect(page.locator(".git-file-name strong")).toHaveText("search.ts");
  await expect(body).toContainText("find23");
  await page.getByRole("button", { name: "커밋 목록으로 돌아가기" }).click();
  await expect(list(page)).toBeVisible();
  // 둘을 고르면 그 사이의 차이다. 아래에 있는 쪽이 오래된 쪽이다.
  await commitRow(page, "설명을 고침").click({ modifiers: ["Control"] });
  await expect(detail.locator("h3")).toHaveText("두 커밋의 차이");
  await expect(detail.locator("dd")).toHaveText([/처음/, /설명을 고침/]);
  await expect(row(page, "README.md")).toBeVisible();
  await expect(chosen(page)).toHaveCount(2);
  // 스태시는 넣은 자리와 견준다. 함께 넣은 새 파일은 따로 볼 수 있다.
  put("README.md", "# 고치던 글\n"); put("새 글.md", "적던 글\n"); git(root, "stash", "push", "-q", "-u", "-m", "하던 일");
  await page.locator(".git-ref", { hasText: "하던 일" }).click();
  await expect(detail.locator("h3")).toHaveText("On main: 하던 일");
  await expect(row(page, "README.md")).toBeVisible();
  await expect(detail).toContainText("기준 커밋");
  await expect(detail).not.toContainText("합치기 커밋");
  await detail.locator(".git-side-note .git-hash").click();
  await expect(row(page, "새 글.md")).toBeVisible();
  await expect(detail.locator(".git-side-note")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("앞의 알림이 사라지는 사이에 온 새 알림도 보인다", async ({ page }) => {
  const { root } = past(), toast = page.locator(".copy-toast");
  await open(page, root);
  await toLog(page);
  await page.locator(`${win} .git-hash`).first().click();
  await expect(toast).toHaveText("복사했습니다.");
  // 사라지기 시작하는 바로 그때 한 번 더 복사한다.
  await page.evaluate(() => new Promise<void>((done) => new MutationObserver((_, seen) => {
    if (!document.querySelector(".copy-toast[data-leaving]")) return;
    seen.disconnect(); document.querySelector<HTMLElement>(".git-hash")!.click(); done();
  }).observe(document.body, { subtree: true, attributes: true })));
  await page.waitForTimeout(600);
  await expect(toast).toHaveText("복사했습니다.");
  await expect(toast).toHaveCSS("opacity", "1");
});

test("파일의 이력은 이름을 바꾸기 전까지 이어지고, 커밋이 쌓여도 읽던 자리를 지킨다", async ({ page }) => {
  const { root, put, total: all } = past(), errors = await open(page, root), chip = page.locator('.git-chip[data-kind="trace"]');
  await toLog(page);
  // 읽던 줄을 그대로 두고 새 커밋을 위에 얹는다.
  await list(page).evaluate((el) => { el.scrollTop = 300; });
  const top = () => page.evaluate(() => { const list = document.querySelector(".git-log-list")!, from = list.getBoundingClientRect().top, row = Array.from(list.querySelectorAll(".git-commit-row")).find((el) => el.getBoundingClientRect().bottom > from + 1)!; return `${row.textContent} @${Math.round(row.getBoundingClientRect().top - from)}`; });
  const before = await top();
  put("src/list.ts", "export const list = 0;\n"); git(root, "commit", "-qam", "밖에서 커밋");
  // 바쁜 PC에서는 목록을 뜸하게 다시 읽는다.
  await expect(list(page)).toHaveAttribute("aria-rowcount", String(all + 1), { timeout: 30_000 });
  await expect.poll(top).toBe(before);
  await list(page).evaluate((el) => { el.scrollTop = 0; });
  await expect(rows(page).first()).toContainText("밖에서 커밋");
  await expect(chosen(page)).toContainText("밖에서 커밋");

  // 파일의 이력에서 저절로 보인 비교도, 그 파일을 고친 커밋이 위에 쌓였다고 바뀌지 않는다.
  await row(page, "src/list.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 파일의 이력" }).click();
  await expect(chip).toHaveText("list.ts");
  await expect(page.locator(".git-diff .cm-line", { hasText: "list = 0;" })).toBeVisible();
  put("src/list.ts", "export const list = 100;\n"); git(root, "commit", "-qam", "또 밖에서 고침");
  await expect(rows(page).first()).toContainText("또 밖에서 고침", { timeout: 30_000 });
  await expect(chosen(page)).toContainText("밖에서 커밋");
  await expect(page.locator(".git-diff .cm-line", { hasText: "list = 0;" })).toBeVisible();
  await page.getByRole("button", { name: "파일 이력 닫기" }).click();

  await bottom(page);
  await commitRow(page, "찾기에 강조를 추가").click();
  await row(page, "src/search.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 파일의 이력" }).click();
  // 지금은 다른 이름이라 물은 커밋부터 거슬러 간다.
  await expect(chip).toHaveText("search.ts");
  await expect(rows(page)).toContainText(["찾기에 강조를 추가", "처음"]);
  await expect(count(page)).toHaveText("변경 1곳");
  await page.getByRole("button", { name: "파일 이력 닫기" }).click();
  await bottom(page);
  await commitRow(page, "찾기 파일의 이름을 바꿈").click();
  await row(page, "src/find.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 파일의 이력" }).click();
  await expect(rows(page)).toContainText(["search.ts에서 이름 바꿈", "찾기에 강조를 추가", "처음"]);
  await expect(page.locator(".git-file-body")).toContainText("이름만 바뀌었습니다");
  await page.keyboard.press("ArrowDown");
  await expect(count(page)).toHaveText("변경 1곳");
  await expect(page.locator(".git-file-name strong")).toHaveText("search.ts");
  await shot(page, "log-trace");
  // 이력에서 그 커밋 전체로 간다.
  await commitRow(page, "찾기에 강조를 추가").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 커밋 전체 보기" }).click();
  await expect(chip).toHaveCount(0);
  await expect(chosen(page)).toContainText("찾기에 강조를 추가");
  await expect(chosen(page)).toBeInViewport();
  expect(errors).toEqual([]);
});

test("얕은 복제, 태그만 있는 저장소, 첫 커밋 전의 저장소에서도 이력을 연다", async ({ page }) => {
  const { root } = past(4), shallow = path.join(realpathSync(env.dir), "shallow"), empty = path.join(realpathSync(env.dir), "empty");
  git(env.dir, "clone", "-q", "--depth", "2", pathToFileURL(root).href, shallow);
  mkdirSync(empty); git(empty, "init", "-q", "-b", "main");
  const errors = await open(page, shallow);
  await toLog(page);
  await total(page, 2);
  await aligned(page, 2);
  await rows(page).last().click();
  await expect(page.locator(".git-commit h3")).toHaveText("목록을 다듬음 3");
  await expect(row(page, "src/list.ts")).toBeVisible();

  git(root, "switch", "-q", "--detach", "v1.0.0"); git(root, "branch", "-q", "-D", "main", "feature/search");
  const go = async (path: string) => { await page.evaluate((path) => localStorage.setItem("relay-git-v1", JSON.stringify({ repo: { path, name: "sample" } })), path); await page.reload(); };
  await go(root);
  await toLog(page);
  await total(page, 4);
  await expect(rows(page).first().locator(".git-label")).toHaveText(["HEAD", "v1.0.0"]);
  await aligned(page, 4);
  await go(empty);
  await page.getByRole("tab", { name: "이력" }).click();
  await expect(page.locator(win)).toContainText("아직 커밋이 없습니다");
  expect(errors).toEqual([]);
});
