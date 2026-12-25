import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { backTo, commitRow, count, fee, git, legacy, open, png, row, split, win } from "./git-helpers";
import { shot, useRelayServer } from "./web-helpers";

useRelayServer();

/* 충돌 풀기. git이 하는 일의 나머지 경우는 tests/vcs-merge.test.ts가, 합치는 규칙은 tests/git-merge.test.ts가 본다. */

const doing = (page: Page) => page.getByRole("region", { name: "하던 일" }), toast = (page: Page) => page.locator(".copy-toast"), ask = (page: Page) => page.getByRole("alertdialog"), done = (page: Page) => page.getByRole("button", { name: "풀기 완료" });
const solving = (page: Page, file: string) => page.getByRole("region", { name: `${path.basename(file)} 충돌 풀기`, exact: true }), side = (page: Page, at: 0 | 1 | 2) => page.locator(`${win} .idd-merge .cm-content`).nth(at), clash = (page: Page, at: number) => page.getByRole("article", { name: `충돌 ${at}/2` });
const read = (root: string, file: string) => readFileSync(path.join(root, file)), status = (root: string) => git(root, "status", "--porcelain"), head = (root: string) => git(root, "rev-parse", "HEAD").trim(), parents = (root: string) => git(root, "rev-list", "--parents", "-1", "HEAD").trim().split(" ").slice(1);
const wide = { width: 1380, height: 860 }, narrow = { width: 960, height: 760 };
/** 줄을 오른쪽 단추로 눌러 고른다. */
const choose = async (page: Page, name: string) => { await page.getByRole("menuitem", { name, exact: true }).click(); await expect(page.getByRole("menu")).toHaveCount(0); };
const branch = async (page: Page, item: string) => {
  await page.locator('button.git-chip[data-kind="branch"]').click();
  await page.locator('section[aria-label="브랜치"] .git-ref', { hasText: "feature/shipping" }).click({ button: "right" });
  await choose(page, item);
};

test("합치다 난 충돌을 파일마다 풀고 마친다. 풀다 만 것은 창을 새로 열어도 남는다", async ({ page }) => {
  const { root, mine, theirs } = split();
  await page.setViewportSize(wide);
  const errors = await open(page, root);
  await branch(page, "지금 브랜치에 합치기…");
  await expect(ask(page)).toContainText("지금 브랜치에 합칠까요?");
  await ask(page).getByRole("button", { name: "합치기", exact: true }).click();
  await expect(toast(page)).toContainText("같은 곳을 다르게 고친 파일이 있어 멈췄습니다.");
  await expect(doing(page)).toContainText("합치는 중");
  await expect(doing(page)).toContainText("충돌 4개 남음");
  await expect(page.getByRole("button", { name: "합치기 마치기" })).toHaveAttribute("aria-disabled", "true");

  // 첫 충돌은 그림이다. 어느 쪽을 쓸지만 고르고, 잘못 골랐으면 다시 푼다.
  const logo = solving(page, "assets/logo.png");
  await expect(logo).toContainText("글이 아니어서 합칠 수 없습니다");
  await expect(logo).toContainText("내 변경 · main");
  await expect(logo).toContainText("받은 변경 · feature/shipping");
  await shot(page, "merge-image");
  await logo.getByRole("button", { name: "받은 것 쓰기" }).click();
  await expect(toast(page)).toContainText("충돌을 풀었습니다. 3개 남았습니다.");
  expect(read(root, "assets/logo.png").equals(png(40, 24))).toBe(true);
  await expect(solving(page, "data/legacy.txt")).toBeVisible();
  await toast(page).getByRole("button", { name: "다시 풀기" }).click();
  await expect(doing(page)).toContainText("충돌 4개 남음");
  await logo.getByRole("button", { name: "내 것 쓰기" }).click();
  await expect(doing(page)).toContainText("충돌 3개 남음");
  expect(read(root, "assets/logo.png").equals(png(32, 32))).toBe(true);

  // CP949 파일은 그 인코딩 그대로 저장한다. 화살표로 한쪽을 받는다.
  await expect(solving(page, "data/legacy.txt")).toContainText("CP949");
  await expect(side(page, 0)).toContainText("가나라");
  await expect(side(page, 2)).toContainText("가나다");
  await page.locator(`${win} .idd-gutter-op[data-icon="diffArrow"]`).click();
  await page.locator(`${win} .idd-gutter-op[data-icon="diffRemove"]`).click();
  await expect(count(page)).toHaveText("모두 풀었습니다");
  await done(page).click();
  await expect(doing(page)).toContainText("충돌 2개 남음");
  expect(read(root, "data/legacy.txt").equals(legacy(0xb4, 0xd9))).toBe(true);

  // 내가 지운 파일
  await expect(solving(page, "docs/old.md")).toContainText("나는 지웠는데 받은 쪽에서는 고친 파일입니다.");
  await solving(page, "docs/old.md").getByRole("button", { name: "지우기" }).click();
  await expect(doing(page)).toContainText("충돌 1개 남음");

  // 한쪽만 고친 곳은 처음부터 들어가 있고, 간단한 충돌은 단추 하나로 합친다.
  await expect(count(page)).toHaveText("충돌 2곳 남음");
  await expect(side(page, 1)).toContainText("const only = 2;");
  await expect(side(page, 1)).toContainText("const own = 2;");
  await page.getByRole("button", { name: "간단한 충돌 1곳 자동으로 풀기" }).click();
  await expect(count(page)).toHaveText("충돌 1곳 남음");
  await expect(side(page, 1)).toContainText("const free = 200, base = 20;");
  await shot(page, "merge-panes");
  await done(page).click();
  await expect(ask(page)).toContainText("아직 정하지 않은 곳이 있습니다. 그대로 풀까요?");
  await page.keyboard.press("Escape");
  await expect(ask(page)).toHaveCount(0);
  await expect(done(page)).toBeFocused();
  // 결과에 바로 쓴다. 창을 새로 열어도 풀던 자리와 쓴 글이 남는다.
  await side(page, 1).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// 바로 쓴 줄");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("relay-git-merge-v1") ?? "")).toContain("바로 쓴 줄");
  await page.reload();
  await expect(count(page)).toHaveText("충돌 1곳 남음");
  await expect(side(page, 1)).toContainText("// 바로 쓴 줄");
  expect(read(root, "src/fee.ts").toString()).toContain("<<<<<<<");
  await page.locator(`${win} .idd-gutter-op[data-icon="diffArrowRight"]`).click();
  await page.locator(`${win} .idd-gutter-op[data-icon="diffRemove"]`).click();
  await expect(count(page)).toHaveText("모두 풀었습니다");
  await done(page).click();
  await expect(toast(page)).toContainText("충돌을 모두 풀었습니다.");
  const solved = fee({ free: 200, base: 20, far: 2, only: 2, own: 2 }) + "// 바로 쓴 줄";
  expect(read(root, "src/fee.ts").toString()).toBe(solved);
  await expect(doing(page)).toContainText("모두 풀었습니다");
  await shot(page, "merge-solved");
  await page.getByRole("button", { name: "합치기 마치기" }).click();
  await expect(toast(page)).toHaveText(/^모두 마쳤습니다 · [0-9a-f]{7}$/);
  await expect(doing(page)).toHaveCount(0);
  expect([parents(root), status(root), git(root, "show", "HEAD:src/fee.ts"), git(root, "ls-tree", "--name-only", "HEAD", "docs/").trim()]).toEqual([[mine, theirs], "", solved, "docs/new.md"]);
  expect(errors.filter((text) => !/Applying inline style violates/.test(text))).toEqual([]);
});

test("다시 얹을 때도 「내 변경」은 내 커밋이다. 그만두면 시작하기 전으로 돌아간다", async ({ page }) => {
  const { root, mine } = split();
  await page.setViewportSize(wide);
  await open(page, root);
  await branch(page, "내 커밋을 이 뒤에 다시 얹기…");
  await ask(page).getByRole("button", { name: "다시 얹기" }).click();
  await expect(doing(page)).toContainText("커밋을 다시 얹는 중");
  await expect(doing(page)).toContainText("충돌 4개 남음");
  await row(page, "src/fee.ts").click();
  const pane = solving(page, "src/fee.ts");
  await expect(pane).toContainText("내 변경 · 기본 요금을 올림");
  await expect(pane).toContainText("받은 변경 · feature/shipping");
  await expect(side(page, 0)).toContainText("const free = 100, base = 20;");
  await expect(side(page, 2)).toContainText("const free = 200, base = 10;");
  // 목록의 메뉴에서도 고른다. 다시 얹을 때 git의 ours는 받은 쪽이지만 여기서는 내 것이 내 커밋이다.
  await row(page, "assets/logo.png").click({ button: "right" });
  await choose(page, "내 것으로 풀기");
  await expect(doing(page)).toContainText("충돌 3개 남음");
  expect(read(root, "assets/logo.png").equals(png(32, 32))).toBe(true);
  await shot(page, "merge-rebase");
  await doing(page).getByRole("button", { name: "건너뛰기" }).click();
  await expect(ask(page)).toContainText("이 커밋을 건너뛸까요?");
  await ask(page).getByRole("button", { name: "취소" }).click();
  // 멈춘 동안 고친 상관없는 파일. git은 그만두면서 이 글까지 지운다.
  writeFileSync(path.join(root, "README.md"), "# 견본\n\n멈춘 동안 쓴 글\n");
  await doing(page).getByRole("button", { name: "그만두기" }).click();
  await ask(page).getByRole("button", { name: "그만두기" }).click();
  await expect(toast(page)).toContainText("멈춘 동안 고친 다른 파일의 변경도 지워졌습니다: README.md");
  await expect(doing(page)).toHaveCount(0);
  expect([head(root), status(root), git(root, "branch", "--show-current").trim()]).toEqual([mine, "", "main"]);
  await shot(page, "merge-abort");
  await toast(page).getByRole("button", { name: "되살리기" }).click();
  await expect(row(page, "README.md")).toBeVisible();
  expect(read(root, "README.md").toString()).toBe("# 견본\n\n멈춘 동안 쓴 글\n");
});

test("좁은 창에서는 충돌마다 카드로 풀고, 창을 넓히면 세 칸이 그대로 이어받는다", async ({ page }) => {
  const { root } = split(true);
  await page.setViewportSize(narrow);
  await open(page, root);
  await row(page, "src/fee.ts").click();
  await expect(page.locator(`${win} .git-clash`)).toHaveCount(2);
  await expect(clash(page, 1)).toContainText("내 변경 · main");
  await clash(page, 1).getByRole("button", { name: "자동으로 합치기" }).click();
  await expect(clash(page, 1)).toContainText("합친 글");
  await expect(clash(page, 1)).toContainText("const free = 200, base = 20;");
  await expect(clash(page, 2)).toBeFocused();
  await clash(page, 2).getByRole("button", { name: "직접 고치기" }).click();
  const text = clash(page, 2).getByRole("textbox", { name: "충돌 2/2 직접 고치기" });
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("const far = 2;\nconst far = 3;");
  await text.fill("const far = 5;");
  // 다른 충돌을 함께 고쳐도 쓰던 글이 그대로 있다.
  await clash(page, 1).getByRole("button", { name: "직접 고치기" }).click();
  await expect(clash(page, 1).getByRole("textbox")).toHaveValue("const free = 200, base = 20;");
  await expect(text).toHaveValue("const far = 5;");
  await clash(page, 1).getByRole("button", { name: "이대로 정하기" }).click();
  await expect(clash(page, 1).getByRole("textbox")).toHaveCount(0);
  // 고치던 글이 있으면 그것부터 정하게 한다.
  await done(page).click();
  await expect(toast(page)).toContainText("고치던 글을 먼저 정해 주세요.");
  await clash(page, 2).getByRole("button", { name: "이대로 정하기" }).click();
  await expect(count(page)).toHaveText("모두 풀었습니다");
  await shot(page, "merge-cards");
  await clash(page, 1).getByRole("button", { name: "다시 고르기" }).click();
  await expect(count(page)).toHaveText("충돌 1곳 남음");

  await page.setViewportSize(wide);
  await expect(side(page, 1)).toContainText("const far = 5;");
  await expect(side(page, 1)).toContainText("const free = 100, base = 10;");
  await expect(count(page)).toHaveText("충돌 1곳 남음");
  await page.locator(`${win} .idd-gutter-op[data-icon="diffMagicResolve"]`).click();
  await expect(count(page)).toHaveText("모두 풀었습니다");
  await page.setViewportSize(narrow);
  await expect(clash(page, 1)).toContainText("const free = 200, base = 20;");
  await expect(clash(page, 2)).toContainText("const far = 5;");
  await done(page).click();
  await expect(doing(page)).toContainText("충돌 3개 남음");
  expect(read(root, "src/fee.ts").toString()).toBe(fee({ free: 200, base: 20, only: 2, own: 2 }).replace("const far = 1;", "const far = 5;"));
});

test("커밋을 가져오다 난 충돌은 다른 편집기에서 고쳐도 이어받고, 커밋을 되돌린다", async ({ page }) => {
  const { root, mine } = split();
  await page.setViewportSize(wide);
  await open(page, root);
  await page.getByRole("tab", { name: /이력/ }).click();
  await commitRow(page, "무료 기준을 올림").click({ button: "right" });
  await choose(page, "지금 브랜치에 가져오기…");
  await ask(page).getByRole("button", { name: "가져오기" }).click();
  await expect(doing(page)).toContainText("충돌 4개 남음");
  await row(page, "src/fee.ts").click();
  await expect(count(page)).toHaveText("충돌 2곳 남음");
  const elsewhere = fee({ free: 200, base: 20, far: 4, only: 2, own: 2 });
  writeFileSync(path.join(root, "src/fee.ts"), elsewhere);
  await backTo(page, (soon) => expect(solving(page, "src/fee.ts")).toContainText("다른 곳에서 이 파일을 고쳤습니다.", soon));
  await page.getByRole("button", { name: "그 내용 불러오기" }).click();
  await expect(side(page, 1)).toContainText("const far = 4;");
  await done(page).click();
  await expect(doing(page)).toContainText("충돌 3개 남음");
  expect(read(root, "src/fee.ts").toString()).toBe(elsewhere);
  await doing(page).getByRole("button", { name: "그만두기" }).click();
  await ask(page).getByRole("button", { name: "그만두기" }).click();
  await expect(toast(page)).toHaveText("그만두고 시작하기 전으로 돌아갔습니다.");
  await expect(doing(page)).toHaveCount(0);
  expect([head(root), status(root)]).toEqual([mine, ""]);

  await page.getByRole("tab", { name: /이력/ }).click();
  await commitRow(page, "기본 요금을 올림").click({ button: "right" });
  await choose(page, "이 커밋 되돌리기…");
  await ask(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(toast(page)).toHaveText(/^커밋을 되돌렸습니다 · [0-9a-f]{7}$/);
  expect([parents(root), status(root), read(root, "src/fee.ts").toString()]).toEqual([[mine], "", fee()]);
  await expect(commitRow(page, 'Revert "기본 요금을 올림"')).toBeVisible();
});
