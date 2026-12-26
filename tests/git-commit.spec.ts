import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { backTo, count, edited, git, many, open, picked, row, sample, win } from "./git-helpers";
import { shot, useRelayServer } from "./web-helpers";

useRelayServer();

/* 커밋과 되돌리기. 저장소는 모두 임시 폴더에 만든다. git이 하는 일의 나머지 경우는 tests/vcs.test.ts와 vcs-runs.test.ts가 본다. */

const box = (page: Page, file: string) => row(page, file).getByRole("checkbox"), group = (page: Page, name: string) => page.locator(`${win} .git-row[data-kind="group"]`, { hasText: name }), inside = (page: Page) => page.locator(".git-diff .git-pick");
const text = (page: Page) => page.getByRole("textbox", { name: "커밋 메시지", exact: true }), commit = (page: Page) => page.getByRole("button", { name: "커밋", exact: true }), card = (page: Page) => page.getByRole("group", { name: "Git 작업" }), toast = (page: Page) => page.locator(".copy-toast");
const last = (root: string) => git(root, "-c", "core.quotepath=false", "show", "--format=%B", "--name-only", "HEAD").trim().split("\n").filter(Boolean), total = (root: string) => Number(git(root, "rev-list", "--count", "HEAD"));
const hook = (root: string, body: string) => { mkdirSync(path.join(root, ".git/hooks"), { recursive: true }); writeFileSync(path.join(root, ".git/hooks/pre-commit"), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); };
/** 화면에 남은 메뉴를 닫지 않아도 되도록, 누른 뒤 사라질 때까지 기다린다. */
const choose = async (page: Page, name: string) => { await page.getByRole("menuitem", { name, exact: true }).click(); await expect(page.getByRole("menu")).toHaveCount(0); };

test("고른 파일과 줄만 커밋하고, 미리 스테이징한 것과 나머지는 그대로 둔다", async ({ page }) => {
  const { root } = sample();
  git(root, "add", "data/table.bin");
  await open(page, root);
  await expect(page.locator(`${win} .git-write footer`)).toContainText("파일 6개");
  await expect(box(page, "새 글.txt")).not.toBeChecked();
  // 묶음의 상자로 모두 빼고 둘만 고른다. 상자를 눌러도 보던 비교는 바뀌지 않는다.
  await row(page, "src/many.ts").click();
  await expect(count(page)).toHaveText("변경 15곳");
  await group(page, "변경").getByRole("checkbox").click();
  await box(page, "src/a.ts").click();
  await expect(picked(page)).toHaveAttribute("data-file", "src/many.ts");
  await expect(inside(page).first()).toHaveAttribute("aria-checked", "false");
  await inside(page).nth(1).click();
  await expect(box(page, "src/many.ts")).toHaveJSProperty("indeterminate", true);
  // 머리줄의 단추와 Space도 커서가 있는 변경을 넣고 뺀다.
  await page.locator(".git-diff .cm-line", { hasText: "line60 = 60; // 고침" }).click();
  await page.getByRole("button", { name: "이 변경 빼기" }).click();
  await expect(box(page, "src/many.ts")).toHaveJSProperty("indeterminate", false);
  await expect(box(page, "src/many.ts")).not.toBeChecked();
  await page.locator(".git-diff .cm-content").last().focus();
  await page.keyboard.press("Space");
  await expect(inside(page).nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(`${win} .git-write footer`)).toContainText("파일 2개(일부 1개)");
  await text(page).fill("둘만 커밋\n\n까닭은 여기에 적는다");
  await shot(page, "commit-part");
  await page.keyboard.press("Control+Enter");
  await expect(text(page)).toHaveValue("");
  await expect(toast(page)).toHaveText(`커밋했습니다 · ${git(root, "rev-parse", "HEAD").slice(0, 7)}`);

  expect(last(root)).toEqual(["둘만 커밋", "까닭은 여기에 적는다", "src/a.ts", "src/many.ts"]);
  // 넣은 줄은 두 번째 변경뿐이다.
  expect(git(root, "show", "HEAD:src/many.ts")).toBe(many((line, at) => (at === 60 ? edited(line, at) : line)));
  expect(readFileSync(path.join(root, "src/many.ts"), "utf8")).toBe(many(edited));
  expect(git(root, "diff", "--cached", "--name-only").trim()).toBe("data/table.bin");
  // 커밋한 파일은 목록에서 빠지고, 줄이 남은 파일은 뺀 채로 남는다.
  await expect(row(page, "src/a.ts")).toHaveCount(0);
  await expect(count(page)).toHaveText("변경 14곳");
  await expect(box(page, "src/many.ts")).not.toBeChecked();
});

test("훅이 막으면 쓴 글이 남고 까닭이 보인다. 앞 커밋 고치기는 앞의 글을 채운다", async ({ page }) => {
  const { root } = sample();
  hook(root, "echo '형식을 맞춰 주세요: npm run format'\nexit 1");
  await open(page, root);
  await text(page).fill("막힐 커밋");
  await commit(page).click();
  await expect(card(page)).toContainText("커밋하지 못했습니다");
  await expect(card(page).locator("pre")).toContainText("형식을 맞춰 주세요: npm run format");
  await expect(text(page)).toHaveValue("막힐 커밋");
  await shot(page, "commit-hook");
  await card(page).getByRole("button", { name: "알림 닫기" }).click();
  await expect(card(page)).toHaveCount(0);

  // 쓰던 글이 있으면 덮지 않는다. 비어 있을 때만 채우고, 끄면 걷는다.
  hook(root, "exit 0");
  const amend = page.getByRole("checkbox", { name: "앞 커밋 고치기" });
  await amend.check();
  await expect(text(page)).toHaveValue("막힐 커밋");
  await amend.uncheck();
  await text(page).fill("");
  await amend.check();
  await expect(text(page)).toHaveValue("처음");
  await amend.uncheck();
  await expect(text(page)).toHaveValue("");
  await amend.check();
  await text(page).fill("처음\n\n고쳐 쓴 글");
  // 고른 파일이 없어도 글만 고칠 수 있다.
  await group(page, "변경").getByRole("checkbox").click();
  await expect(page.locator(`${win} .git-write footer`)).toContainText("메시지만 고침");
  // 큰 저장소나 다른 PC에서는 커밋한 뒤 변경 목록이 늦게 온다. 그 사이에 켜도 방금 만든 커밋을 고친다.
  const status = "**/api/v1/git/status?*", late = page.waitForResponse(status);
  await page.route(status, async (route) => { await new Promise((go) => setTimeout(go, 1_200)); await route.continue(); });
  await commit(page).click();
  await expect(toast(page)).toContainText("커밋했습니다");
  expect([total(root), git(root, "log", "-1", "--format=%B").trim()]).toEqual([1, "처음\n\n고쳐 쓴 글"]);
  await expect(amend).not.toBeChecked();
  await amend.check();
  await expect(text(page)).toHaveValue("처음\n\n고쳐 쓴 글");
  await late;
  await page.unroute(status);
  await page.waitForTimeout(300);
  await expect(amend).toBeChecked();
  await expect(text(page)).toHaveValue("처음\n\n고쳐 쓴 글");
  // 고치려던 커밋 위에 다른 곳에서 커밋했다. 채워 준 글을 두면 새 커밋에 앞 커밋의 글이 붙는다.
  git(root, "commit", "-q", "--allow-empty", "-m", "밖에서 커밋");
  await backTo(page, (soon) => expect(page.locator(`${win} .git-write`)).toContainText("지금 커밋이 바뀌어 「앞 커밋 고치기」를 껐습니다.", soon));
  await expect(amend).not.toBeChecked();
  await expect(text(page)).toHaveValue("");
  await shot(page, "amend-dropped");
});

test("줄을 고른 뒤 파일이 바뀌면 고른 것을 풀고 알린다. 글이 그대로면 잇는다", async ({ page }) => {
  const { root, put } = sample();
  await open(page, root);
  await row(page, "src/many.ts").click();
  await inside(page).first().click();
  await expect(box(page, "src/many.ts")).toHaveJSProperty("indeterminate", true);
  // 같은 글로 다시 저장한 것은 바뀐 것이 아니다.
  put("src/many.ts", many(edited));
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(page.locator(".titlebar-icons [data-spinning]")).toHaveCount(0);
  await expect(box(page, "src/many.ts")).toHaveJSProperty("indeterminate", true);
  put("src/many.ts", `// 맨 위에 넣은 줄\n${many(edited)}`);
  await backTo(page, (soon) => expect(toast(page)).toHaveText("파일이 바뀌어 줄 선택을 풀고 커밋에서 뺐습니다: many.ts", soon));
  await expect(count(page)).toHaveText("변경 16곳");
  await expect(inside(page).first()).toHaveAttribute("aria-checked", "false");
  await expect(box(page, "src/many.ts")).not.toBeChecked();
});

test("되돌리기 전에 묻고, 되돌린 내용은 줄바꿈까지 되살린다", async ({ page }) => {
  const { root, put } = sample(), at = (file: string) => path.join(root, file), was = readFileSync(at("data/lines.txt"));
  await open(page, root);
  await row(page, "data/lines.txt").click({ button: "right" });
  await choose(page, "되돌리기…");
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("lines.txt의 변경을 되돌릴까요?");
  await ask.getByRole("button", { name: "취소" }).click();
  await expect(ask).toHaveCount(0);
  expect(readFileSync(at("data/lines.txt"))).toEqual(was);

  await row(page, "data/lines.txt").click({ button: "right" });
  await choose(page, "되돌리기…");
  await ask.getByRole("button", { name: "되돌리기" }).click();
  await expect(toast(page)).toContainText("변경을 되돌렸습니다.");
  await expect(row(page, "data/lines.txt")).toHaveCount(0);
  expect(readFileSync(at("data/lines.txt"), "utf8")).toBe("하나\n둘\n");
  await shot(page, "discard-toast");
  await toast(page).getByRole("button", { name: "되살리기" }).click();
  await expect(row(page, "data/lines.txt")).toBeVisible();
  expect(readFileSync(at("data/lines.txt"))).toEqual(was);

  // 변경 하나만 되돌린다. 상자의 메뉴에 있다. 골라 둔 줄은 번호가 달라져 풀리는데, 한 알림에 함께 말한다.
  await row(page, "src/many.ts").click();
  await inside(page).nth(1).click();
  await inside(page).first().click({ button: "right" });
  await choose(page, "이 변경 되돌리기…");
  await expect(ask).toContainText("이 변경을 되돌릴까요?");
  await ask.getByRole("button", { name: "되돌리기" }).click();
  await expect(count(page)).toHaveText("변경 14곳");
  await expect(box(page, "src/many.ts")).not.toBeChecked();
  await expect(toast(page)).toHaveText("변경을 되돌리고, 커밋하려고 고른 줄을 풀었습니다.되살리기");
  expect(readFileSync(at("src/many.ts"), "utf8")).toBe(many((line, at) => (at === 20 ? line : edited(line, at))));
  // 되돌린 뒤에 바뀐 파일은 덮지 않는다. 실행 기록에서도 되살릴 수 있다.
  put("src/many.ts", "다른 글\n");
  await page.getByRole("button", { name: "실행 기록" }).click();
  const runs = page.getByRole("dialog", { name: "실행 기록" });
  await expect(runs.locator(".git-runs > li")).toHaveCount(3);
  await shot(page, "run-history");
  await runs.getByRole("button", { name: "되살리기" }).click();
  await expect(toast(page)).toContainText("그대로 둔 파일이 있습니다: src/many.ts");
  expect(readFileSync(at("src/many.ts"), "utf8")).toBe("다른 글\n");
});

test("저장소에서만 뺀 파일은 지운 것으로 보이고 그대로 커밋된다. 되돌릴 자리에 새로 만든 파일이 있으면 알리고 멈춘다", async ({ page }) => {
  const { root, put } = sample(), read = (file: string) => readFileSync(path.join(root, file), "utf8");
  put(".gitignore", "README.md\n"); git(root, "rm", "-q", "--cached", "README.md"); git(root, "add", "docs"); put("docs/old.md", "같은 이름으로 다시 만든 글\n");
  await open(page, root);
  await row(page, "README.md").click();
  await expect(count(page)).toHaveText("지운 파일");
  await expect(page.locator(".git-diff .cm-line", { hasText: "# 견본" })).toBeVisible();
  await group(page, "변경").getByRole("checkbox").click();
  await box(page, "README.md").click();
  await text(page).fill("README를 저장소에서 뺌");
  await commit(page).click();
  await expect(toast(page)).toContainText("커밋했습니다");
  expect(git(root, "show", "--format=", "--name-status", "HEAD").trim()).toBe("D\tREADME.md");
  expect(read("README.md")).toBe("# 견본\n");
  await expect(row(page, "README.md")).toHaveCount(0);

  await row(page, "docs/new.md").click({ button: "right" });
  await choose(page, "되돌리기…");
  await page.getByRole("alertdialog").getByRole("button", { name: "되돌리기" }).click();
  await expect(card(page)).toContainText("되돌릴 자리에 새로 만든 파일이 있어");
  await expect(card(page).locator("li")).toHaveText(["docs/old.md"]);
  await shot(page, "discard-blocked");
  expect([read("docs/old.md"), read("docs/new.md")]).toEqual(["같은 이름으로 다시 만든 글\n", "# 옮길 글\n\n" + "같은 줄\n".repeat(9)]);
});

test("답이 끊겨 같은 부탁을 다시 보내도 한 번만 커밋하고, 오래 걸리면 진행을 보이며 멈출 수 있다", async ({ page }) => {
  const { root } = sample();
  let cut = 0;
  // 서버는 일을 시작했지만 답이 화면에 닿지 못한 경우
  await page.route("**/api/v1/git/runs", async (route) => { if (route.request().method() !== "POST" || cut++) return route.continue(); await route.fetch({ maxRetries: 3 }); await route.abort("connectionreset"); });
  await open(page, root);
  await text(page).fill("한 번만");
  await commit(page).click();
  await expect(toast(page)).toContainText("커밋했습니다");
  expect([cut, total(root), last(root)[0]]).toEqual([2, 2, "한 번만"]);

  hook(root, "echo '검사를 시작합니다'\nsleep 20");
  await box(page, "새 글.txt").click();
  await text(page).fill("멈출 커밋");
  await commit(page).click();
  await expect(card(page)).toContainText("커밋하는 중");
  await expect(commit(page)).toHaveCount(0);
  await card(page).getByRole("button", { name: "출력 보기" }).click();
  await expect(card(page).locator("pre")).toContainText("검사를 시작합니다");
  await card(page).getByRole("button", { name: "멈추기" }).click();
  await expect(toast(page)).toHaveText("멈췄습니다.");
  await expect(card(page)).toHaveCount(0);
  expect(total(root)).toBe(2);
  await expect(text(page)).toHaveValue("멈출 커밋");
  await expect(box(page, "새 글.txt")).toBeChecked();
});

test("봇이 일하는 폴더면 한 번 묻고, 여기서 커밋할 수 없으면 까닭을 적는다", async ({ page }) => {
  const { root } = sample();
  let more: object = { bots: ["개발 봇"] }, old = false;
  await page.route("**/api/v1/git/status?*", async (route) => { const response = await route.fetch({ maxRetries: 3, headers: { ...route.request().headers(), "if-none-match": "" } }), body = await response.json(); await route.fulfill({ json: { ...body, ...more, repo: { ...body.repo, ...("state" in more ? more : {}) } } }); });
  await page.route("**/api/v1/git/runs?*", (route) => (old ? route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "없는 주소입니다." } } }) : route.continue()));
  await open(page, root);
  await text(page).fill("물어본 뒤 커밋");
  await commit(page).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("지금 이 폴더에서 일하는 봇: 개발 봇");
  await ask.getByRole("button", { name: "취소" }).click();
  await expect(ask).toHaveCount(0);
  expect(total(root)).toBe(1);
  await commit(page).click();
  await ask.getByRole("button", { name: "커밋" }).click();
  await expect(toast(page)).toContainText("커밋했습니다");
  expect(total(root)).toBe(2);

  const doing = page.getByRole("region", { name: "하던 일" }), chip = page.locator('.git-chip[data-kind="state"]');
  more = { state: "merge", doing: { mine: "main", theirs: "feature/one" } };
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(page.locator(".git-side-note")).toHaveText("합치는 중에는 여기서 커밋하거나 되돌릴 수 없습니다. 위의 단추로 마무리해 주세요.");
  await expect(doing).toContainText("feature/one");
  await expect(chip).toHaveCount(0);
  await expect(page.locator(`${win} .git-list input`)).toHaveCount(0);
  await expect(text(page)).toHaveCount(0);
  // 3.30까지의 Relay는 하던 일을 잇거나 그만둘 줄 모른다. 할 수 없는 일의 단추를 두지 않는다.
  more = { state: "merge", doing: undefined };
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(page.locator(".git-side-note")).toHaveText("합치는 중에는 여기서 커밋하거나 되돌릴 수 없습니다. 터미널에서 마무리해 주세요.");
  await expect(doing).toHaveCount(0);
  await expect(chip).toHaveText("합치는 중");
  more = {}; old = true;
  await page.getByRole("button", { name: "새로 고침" }).click();
  await expect(page.locator(".git-side-note")).toContainText("Relay가 옛 버전이라 여기서 커밋할 수 없습니다");
  await expect(page.locator(`${win} .git-list input`)).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
