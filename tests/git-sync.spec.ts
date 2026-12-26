import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { backTo, commitRow, git, open, remote, row, win } from "./git-helpers";
import { shot, useRelayServer } from "./web-helpers";

useRelayServer();

/* 원격·브랜치·스태시. 원격은 임시 폴더의 빈 저장소다. git이 하는 일의 나머지 경우는 tests/vcs-sync.test.ts가 본다. */

const chip = (page: Page) => page.locator('button.git-chip[data-kind="branch"]'), list = (page: Page) => page.getByRole("dialog", { name: "브랜치", exact: true }), card = (page: Page) => page.getByRole("group", { name: "Git 작업" }), toast = (page: Page) => page.locator(".copy-toast"), ask = (page: Page) => page.getByRole("alertdialog");
const pull = (page: Page) => page.getByRole("button", { name: /^가져오기: / }), push = (page: Page) => page.getByRole("button", { name: /^보내기: / });
const form = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true }), inList = (page: Page, name: string) => list(page).locator(".git-ref-row", { hasText: name });
const now = (root: string) => git(root, "branch", "--show-current").trim(), at = (root: string, name = "HEAD") => git(root, "rev-parse", name).trim(), subjects = (root: string, name = "HEAD") => git(root, "log", "--format=%s", name).trim().split("\n");
/** 메뉴를 누른 뒤 사라질 때까지 기다린다. */
const choose = async (page: Page, name: string) => { await page.getByRole("menuitem", { name, exact: true }).click(); await expect(page.getByRole("menu")).toHaveCount(0); };

test("브랜치 단추에서 찾아 옮기고, 만들고, 이름을 바꾸고, 지운 것을 되살린다", async ({ page }) => {
  const { root, save } = remote();
  await open(page, root);
  await chip(page).click();
  await expect(list(page).locator(".git-ref[aria-current]")).toContainText("main");
  await list(page).getByRole("textbox", { name: "브랜치 찾기" }).fill("login");
  await expect(list(page).locator(".git-ref")).toHaveText(["feature/login", "feature/login"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toHaveText("feature/login 브랜치로 옮겼습니다.돌아가기");
  await expect(chip(page)).toHaveAccessibleName("브랜치: feature/login");
  await toast(page).getByRole("button", { name: "돌아가기" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: main");
  expect(now(root)).toBe("main");

  // 찾는 이름이 없으면 그 이름으로 만든다. 쓸 수 없는 이름은 까닭을 바로 적는다.
  await chip(page).click();
  await list(page).getByRole("textbox", { name: "브랜치 찾기" }).fill("새 기능");
  await list(page).getByRole("button", { name: "새 브랜치 「새 기능」…" }).click();
  const name = form(page, "새 브랜치").getByRole("textbox", { name: "이름" }), make = form(page, "새 브랜치").getByRole("button", { name: "만들고 옮기기" });
  await expect(name).toHaveValue("새-기능");
  for (const [typed, why] of [["main", "같은 이름의 브랜치가 이미 있습니다."], ["feature", "feature/login 브랜치가 있어 이 이름은 쓸 수 없습니다."], ["끝에 점.", "브랜치에 쓸 수 없는 이름입니다."]] as const) {
    await name.fill(typed);
    await expect(form(page, "새 브랜치").getByRole("alert")).toContainText(why);
    await expect(make).toBeDisabled();
  }
  await name.fill("기능/목록");
  await expect(form(page, "새 브랜치").getByRole("alert")).toHaveCount(0);
  await shot(page, "branch-new");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("기능/목록 브랜치를 만들고 옮겼습니다.");
  expect([now(root), at(root, "기능/목록")]).toEqual(["기능/목록", at(root, "main")]);
  await expect(chip(page)).toBeFocused();

  // 줄의 메뉴를 닫아도 목록은 남는다.
  await chip(page).click();
  await inList(page, "기능/목록").hover();
  await list(page).getByRole("button", { name: "할 수 있는 일: 기능/목록" }).click();
  await expect(page.getByRole("menuitem", { name: "지우기…" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(list(page)).toBeVisible();
  await inList(page, "기능/목록").click({ button: "right" });
  await choose(page, "이름 바꾸기…");
  await form(page, "브랜치 이름 바꾸기").getByRole("textbox", { name: "이름" }).fill("기능/표");
  await form(page, "브랜치 이름 바꾸기").getByRole("button", { name: "바꾸기" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: 기능/표");

  // 합치지 않은 커밋이 있으면 한 번 더 묻는다. 지운 뒤에는 마지막 커밋을 알리고 되살릴 수 있다.
  const lost = save("only.md", "여기만\n", "합치지 않은 커밋");
  git(root, "switch", "-q", "main");
  await expect(chip(page)).toHaveAccessibleName("브랜치: main");
  await chip(page).click();
  await inList(page, "기능/표").click({ button: "right" });
  await choose(page, "지우기…");
  await expect(ask(page)).toContainText("기능/표 브랜치를 지울까요?");
  await ask(page).getByRole("button", { name: "지우기" }).click();
  await expect(ask(page)).toContainText("합치지 않은 커밋이 있습니다. 그래도 지울까요?");
  await expect(ask(page)).toContainText(lost.slice(0, 7));
  expect(at(root, "기능/표")).toBe(lost);
  await shot(page, "branch-unmerged");
  await ask(page).getByRole("button", { name: "그래도 지우기" }).click();
  await expect(toast(page)).toContainText(`기능/표 브랜치를 지웠습니다. 마지막 커밋은 ${lost.slice(0, 7)}입니다.`);
  expect(git(root, "branch", "--list", "기능/표")).toBe("");
  await expect(card(page)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "되살리기" }).click();
  await expect(toast(page)).toHaveText("기능/표 브랜치를 되살렸습니다.");
  expect(at(root, "기능/표")).toBe(lost);
});

test("갈라진 가져오기는 합칠 방법을 묻고, 거절된 보내기는 가져오기로 잇는다", async ({ page }) => {
  const { root, bare, other, save } = remote();
  await open(page, root);
  await expect(pull(page)).toHaveAccessibleName("가져오기: 커밋 2개");
  await expect(push(page)).toHaveAccessibleName("보내기: 커밋 1개");
  await pull(page).click();
  const how = form(page, "어떻게 합칠까요?");
  await expect(how).toContainText("내 커밋 1개와 원격의 커밋 2개가 따로 쌓였습니다.");
  await expect(how.locator(".git-choice strong")).toHaveText(["합치기merge", "내 커밋을 뒤에 다시 얹기rebase"]);
  await shot(page, "pull-diverged");
  await how.getByRole("button", { name: "취소" }).click();
  await expect(how).toHaveCount(0);
  expect(subjects(root)[0]).toBe("내 커밋");
  await pull(page).click();
  await how.getByRole("button", { name: "합치기" }).click();
  await expect(toast(page)).toHaveText("커밋 2개를 합쳤습니다.");
  expect(git(root, "rev-list", "--parents", "-1", "HEAD").trim().split(" ")).toHaveLength(3);
  await expect(pull(page)).toHaveCount(0);
  await push(page).click();
  await expect(toast(page)).toHaveText("커밋 2개를 보냈습니다.");
  await expect(push(page)).toHaveCount(0);
  expect(at(bare, "main")).toBe(at(root));

  // 그 사이 다른 곳에서 먼저 보냈다. 덮지 않고 가져오기로 잇는다.
  git(other, "pull", "-q", "--ff-only"); const theirs = save("late.md", "먼저\n", "먼저 보낸 커밋", other); git(other, "push", "-q");
  save("mine.md", "내 것 둘\n", "늦게 만든 커밋");
  await backTo(page, (soon) => expect(push(page)).toHaveAccessibleName("보내기: 커밋 1개", soon));
  await push(page).click();
  await expect(card(page)).toContainText("보내지 못했습니다");
  await expect(card(page)).toContainText("원격에 아직 받지 않은 커밋이 있습니다.");
  expect(at(bare, "main")).toBe(theirs);
  await shot(page, "push-refused");
  await card(page).getByRole("button", { name: "가져오기" }).click();
  await how.getByRole("button", { name: "내 커밋을 뒤에 다시 얹기" }).click();
  await expect(toast(page)).toHaveText("커밋 1개를 가져와 내 커밋을 그 뒤에 다시 얹었습니다.");
  expect(subjects(root).slice(0, 2)).toEqual(["늦게 만든 커밋", "먼저 보낸 커밋"]);
  await expect(card(page)).toHaveCount(0);
  await push(page).click();
  await expect(toast(page)).toHaveText("커밋 1개를 보냈습니다.");
  expect(at(bare, "main")).toBe(at(root));

  // 새로 확인하면 가져올 것이 있는지 알리고, 갈라지지 않았으면 묻지 않고 가져온다.
  git(other, "pull", "-q", "--ff-only"); save("later.md", "나중\n", "나중에 보낸 커밋", other); git(other, "push", "-q");
  await chip(page).click();
  await list(page).getByRole("button", { name: "새로 확인" }).click();
  await expect(toast(page)).toContainText("가져올 커밋이 1개 있습니다.");
  await toast(page).getByRole("button", { name: "가져오기" }).click();
  await expect(toast(page)).toHaveText("커밋 1개를 가져왔습니다.");
  expect([at(root), subjects(root)[0]]).toEqual([at(bare, "main"), "나중에 보낸 커밋"]);
  // 다음에 물을 때는 마지막에 고른 방법이 앞에 온다.
  git(other, "commit", "-q", "--allow-empty", "-m", "원격 셋"); git(other, "push", "-q"); git(root, "commit", "-q", "--allow-empty", "-m", "내 셋"); git(root, "fetch", "-q");
  await backTo(page, (soon) => expect(pull(page)).toBeVisible(soon));
  await pull(page).click();
  await expect(how.locator(".git-choice strong")).toHaveText(["내 커밋을 뒤에 다시 얹기rebase", "합치기merge"]);
});

test("첫 보내기는 원격에 같은 이름으로 만들어 잇고, 보내지 못해도 커밋은 남는다", async ({ page }) => {
  const { root, bare, put } = remote(), text = page.getByRole("textbox", { name: "커밋 메시지", exact: true }), both = page.getByRole("button", { name: "커밋하고 보내기" });
  git(root, "switch", "-q", "-c", "기능/첫 보내기".replace(" ", "-"));
  put("src/a.ts", "const a = 1;\nconst b = 20;\nconst c = 3;\n");
  await open(page, root);
  await expect(push(page)).toHaveAccessibleName("보내기: 아직 보내지 않은 브랜치");
  await text.fill("값을 고침");
  await shot(page, "commit-and-push");
  await both.click();
  await expect(toast(page)).toHaveText(/^커밋하고 보냈습니다 · [0-9a-f]{7}$/);
  expect([subjects(bare, "기능/첫-보내기")[0], git(root, "rev-parse", "--abbrev-ref", "@{u}").trim()]).toEqual(["값을 고침", "origin/기능/첫-보내기"]);
  await expect(push(page)).toHaveCount(0);

  // 보내기 전의 훅이 막았다. 커밋은 됐으므로 글을 비우고, 남은 것은 보내기뿐이다.
  mkdirSync(path.join(root, ".git/hooks"), { recursive: true });
  writeFileSync(path.join(root, ".git/hooks/pre-push"), "#!/bin/sh\necho '시험이 끝나야 보낼 수 있습니다' >&2\nexit 1\n", { mode: 0o755 });
  put("src/a.ts", "const a = 1;\nconst b = 200;\nconst c = 3;\n");
  await backTo(page, (soon) => expect(row(page, "src/a.ts")).toBeVisible(soon));
  await text.fill("보내지 못할 커밋");
  await page.keyboard.press("Control+Shift+Enter");
  await expect(card(page)).toContainText("커밋했지만 보내지 못했습니다");
  await expect(card(page).locator("pre")).toContainText("시험이 끝나야 보낼 수 있습니다");
  await expect(text).toHaveCount(0);
  expect([subjects(root)[0], subjects(bare, "기능/첫-보내기")[0]]).toEqual(["보내지 못할 커밋", "값을 고침"]);
  await shot(page, "commit-not-pushed");
  writeFileSync(path.join(root, ".git/hooks/pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await push(page).click();
  await expect(toast(page)).toHaveText("커밋 1개를 보냈습니다.");
  await expect(card(page)).toHaveCount(0);
  expect(at(bare, "기능/첫-보내기")).toBe(at(root));
});

test("덮이게 되는 변경은 스태시에 넣고 옮긴다. 꺼내다 충돌해도 스태시가 남고, 다른 것을 버리지 않는다", async ({ page }) => {
  const { root, put, save } = remote(), stashes = () => git(root, "stash", "list", "--format=%gs").trim().split("\n").filter(Boolean);
  git(root, "switch", "-q", "정리"); save("src/a.ts", "const a = 1;\nconst b = 2000;\nconst c = 3;\n", "같은 줄을 다르게"); git(root, "switch", "-q", "main");
  put("src/a.ts", "const a = 1;\nconst b = 9;\nconst c = 3;\n"); put("새 글.txt", "아직 넣지 않음\n");
  await open(page, root);
  await chip(page).click();
  await list(page).locator(".git-ref", { hasText: "정리" }).click();
  await expect(card(page)).toContainText("옮기면 커밋하지 않은 변경이 덮입니다.");
  await expect(card(page).getByRole("listitem")).toHaveText(["src/a.ts"]);
  expect(now(root)).toBe("main");
  await card(page).getByRole("button", { name: "스태시에 넣고 다시 하기" }).click();
  const put_ = form(page, "변경을 스태시에 넣을까요?");
  await expect(put_.getByRole("checkbox", { name: "새 파일 1개도 함께 넣기" })).toBeChecked();
  await put_.getByRole("textbox", { name: "적어 둘 말" }).fill("하던 변경");
  await put_.getByRole("button", { name: "넣고 이어서 하기" }).click();
  await expect(toast(page)).toHaveText("정리 브랜치로 옮겼습니다.스태시 꺼내기");
  await expect(card(page)).toHaveCount(0);
  expect([now(root), stashes(), git(root, "status", "--porcelain")]).toEqual(["정리", ["On main: 하던 변경"], ""]);
  await shot(page, "stash-moved");
  // 같은 줄이 달라 충돌한다. 스태시는 그대로 있고, 실패가 아니라 풀 일로 이어진다. 충돌하지 않은 파일은 그대로 커밋할 수 있다.
  await toast(page).getByRole("button", { name: "스태시 꺼내기" }).click();
  await expect(toast(page)).toHaveText("꺼낸 변경이 지금 내용과 충돌했습니다. 스태시는 그대로 남아 있습니다.");
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "하던 일" })).toContainText("충돌한 파일이 있습니다");
  await expect(page.getByRole("region", { name: "a.ts 충돌 풀기" })).toBeVisible();
  await expect(page.locator(`${win} .git-row[data-kind="group"]`, { hasText: "충돌" })).toBeVisible();
  expect(stashes()).toEqual(["On main: 하던 변경"]);
  expect(readFileSync(path.join(root, "src/a.ts"), "utf8")).toContain("<<<<<<<");

  // 이력의 왼쪽에서 다시 꺼내고 버린다. 그 사이 다른 곳에서 스태시를 더해 번호가 밀려도 고른 것만 버린다.
  git(root, "checkout", "-q", "-f", "HEAD"); git(root, "clean", "-fdq"); git(root, "switch", "-q", "main");
  await page.getByRole("tab", { name: /이력/ }).click();
  const held = page.locator('section[aria-label="스태시"]');
  await expect(held.locator(".git-ref")).toHaveText(["On main: 하던 변경"]);
  await held.locator(".git-ref").click();
  await expect(page.locator(`${win} .git-commit-tools`).getByRole("button")).toHaveText(["꺼내기", "꺼내고 남겨 두기", "버리기…"]);
  await shot(page, "stash-picked");
  await page.locator(`${win} .git-commit-tools`).getByRole("button", { name: "꺼내고 남겨 두기" }).click();
  await expect(toast(page)).toHaveText("스태시의 변경을 꺼냈습니다. 스태시는 남아 있습니다.변경 보기");
  expect([stashes(), readFileSync(path.join(root, "새 글.txt"), "utf8")]).toEqual([["On main: 하던 변경"], "아직 넣지 않음\n"]);
  await held.locator(".git-ref").click({ button: "right" });
  await choose(page, "버리기…");
  await expect(ask(page)).toContainText("이 스태시를 버릴까요?");
  git(root, "stash", "push", "-q", "-u", "-m", "다른 곳에서 넣은 것");
  await ask(page).getByRole("button", { name: "버리기" }).click();
  await expect(toast(page)).toHaveText("스태시를 버렸습니다.");
  expect(stashes()).toEqual(["On main: 다른 곳에서 넣은 것"]);
  await expect(held.locator(".git-ref")).toHaveText(["On main: 다른 곳에서 넣은 것"]);

  // 묶음 머리의 「+」로도 넣는다. 넣을 변경이 있을 때만 있다.
  await expect(page.getByRole("button", { name: "모든 변경을 스태시에 넣기" })).toHaveCount(0);
  put("README.md", "# 견본\n\n고침\n");
  await page.getByRole("button", { name: "모든 변경을 스태시에 넣기" }).click();
  await put_.getByRole("button", { name: "넣기" }).click();
  await expect(toast(page)).toHaveText("변경을 스태시에 넣었습니다.꺼내기");
  await expect(held.locator(".git-ref")).toHaveCount(2);
  await toast(page).getByRole("button", { name: "꺼내기" }).click();
  await expect(toast(page)).toHaveText("스태시를 꺼냈습니다.변경 보기");
  await toast(page).getByRole("button", { name: "변경 보기" }).click();
  await expect(row(page, "README.md")).toBeVisible();
  expect(stashes()).toEqual(["On main: 다른 곳에서 넣은 것"]);
});

test("무시하는 파일이 덮이게 되면 옮기지 않고 그 파일을 알린다", async ({ page }) => {
  const { root, put, save } = remote(), mine = () => readFileSync(path.join(root, ".env"), "utf8");
  git(root, "switch", "-q", "정리"); save(".env", "보기 값\n", "설정을 올림"); git(root, "switch", "-q", "main"); save(".gitignore", ".env\n", "설정을 무시"); put(".env", "나만 아는 값\n");
  await open(page, root);
  await chip(page).click();
  await list(page).locator('section[aria-label="브랜치"] .git-ref', { hasText: "정리" }).click();
  await expect(card(page)).toContainText("Git이 무시하는 파일이 덮이게 됩니다.");
  await expect(card(page).getByRole("listitem")).toHaveText([".env"]);
  expect([now(root), mine()]).toEqual(["main", "나만 아는 값\n"]);
  await shot(page, "switch-ignored");
  renameSync(path.join(root, ".env"), path.join(root, "나만의.env"));
  await card(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: 정리");
  expect(mine()).toBe("보기 값\n");
});

test("브랜치를 벗어나 만든 커밋은 옮긴 뒤에 브랜치로 남길 수 있고, 커밋에서도 브랜치를 만든다", async ({ page }) => {
  const { root, save } = remote();
  git(root, "switch", "-q", "--detach"); const lost = save("loose.md", "떠도는 글\n", "떠도는 커밋");
  await open(page, root);
  await expect(chip(page)).toHaveAccessibleName(`브랜치: ${lost.slice(0, 7)}`);
  await expect(push(page)).toHaveCount(0);
  await chip(page).click();
  for (const name of ["가져오기", "보내기"]) await expect(list(page).getByRole("button", { name, exact: true })).toHaveAttribute("aria-disabled", "true");
  await list(page).locator('section[aria-label="브랜치"] .git-ref', { hasText: "main" }).click();
  await expect(toast(page)).toContainText(`main 브랜치로 옮겼습니다. 있던 커밋(${lost.slice(0, 7)})은 어느 브랜치에도 없습니다.`);
  await toast(page).getByRole("button", { name: "브랜치로 남기기" }).click();
  const keep = form(page, "새 브랜치");
  await expect(keep).toContainText(`커밋 ${lost.slice(0, 7)}에서 갈라집니다.`);
  await expect(keep.getByRole("checkbox", { name: "만들고 바로 옮기기" })).not.toBeChecked();
  await keep.getByRole("textbox", { name: "이름" }).fill("떠돌던-것");
  await keep.getByRole("button", { name: "만들기" }).click();
  await expect(toast(page)).toContainText("떠돌던-것 브랜치를 만들었습니다.");
  expect([now(root), at(root, "떠돌던-것")]).toEqual(["main", lost]);

  // 원격 브랜치를 고르면 그것을 따라가는 내 브랜치로 옮긴다. 이력의 커밋에서도 갈라진다.
  await page.getByRole("tab", { name: /이력/ }).click();
  await commitRow(page, "원격의 커밋 하나").click({ button: "right" });
  await choose(page, "여기서 새 브랜치…");
  await keep.getByRole("textbox", { name: "이름" }).fill("하나에서");
  await page.keyboard.press("Enter");
  await expect(chip(page)).toHaveAccessibleName("브랜치: 하나에서");
  expect(subjects(root)[0]).toBe("원격의 커밋 하나");
  git(root, "branch", "-D", "feature/login");
  await chip(page).click();
  await expect(list(page).locator('section[aria-label="브랜치"] .git-ref', { hasText: "feature/login" })).toHaveCount(0);
  await list(page).locator('section[aria-label="원격 · origin"] .git-ref', { hasText: "feature/login" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: feature/login");
  expect(git(root, "rev-parse", "--abbrev-ref", "@{u}").trim()).toBe("origin/feature/login");
  // 원격의 main은 이미 있는 내 main이 따라간다.
  await chip(page).click();
  await list(page).locator('section[aria-label="원격 · origin"] .git-ref', { hasText: "main" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: main");
});

test("봇이 일하는 폴더면 브랜치를 옮기기 전에 묻고, 옛 버전의 PC면 이름과 차이만 보인다", async ({ page }) => {
  const { root, put } = remote();
  let more: object = { bots: ["개발 봇"] };
  put("src/a.ts", "const a = 1;\nconst b = 9;\nconst c = 3;\n");
  await page.route("**/api/v1/git/status?*", async (route) => { const response = await route.fetch({ maxRetries: 3, headers: { ...route.request().headers(), "if-none-match": "" } }); await route.fulfill({ json: { ...await response.json(), ...more } }); });
  await open(page, root);
  await chip(page).click();
  await list(page).locator('section[aria-label="브랜치"] .git-ref', { hasText: "정리" }).click();
  await expect(ask(page)).toContainText("정리 브랜치로 옮길까요?");
  await expect(ask(page)).toContainText("지금 이 폴더에서 일하는 봇: 개발 봇");
  await ask(page).getByRole("button", { name: "취소" }).click();
  await expect(ask(page)).toHaveCount(0);
  expect(now(root)).toBe("main");
  // 이름을 적은 뒤에 물으면, 그만뒀을 때 적은 그대로 돌아온다.
  await chip(page).click();
  await list(page).getByRole("textbox", { name: "브랜치 찾기" }).fill("새 기능");
  await list(page).getByRole("button", { name: "새 브랜치 「새 기능」…" }).click();
  const name = form(page, "새 브랜치").getByRole("textbox", { name: "이름" });
  await name.fill("기능/고민해서-지은-이름");
  await page.keyboard.press("Enter");
  await expect(ask(page)).toContainText("지금 이 폴더에서 일하는 봇: 개발 봇");
  // 이름을 적던 창이 사라지는 사이에 그만둬도 초점까지 돌아온다.
  await page.keyboard.press("Escape");
  await expect(name).toHaveValue("기능/고민해서-지은-이름");
  await expect(name).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(form(page, "새 브랜치")).toHaveCount(0);
  await expect(chip(page)).toBeFocused();
  await chip(page).click();
  await list(page).locator('section[aria-label="브랜치"] .git-ref', { hasText: "정리" }).click();
  await ask(page).getByRole("button", { name: "옮기기" }).click();
  await expect(chip(page)).toHaveAccessibleName("브랜치: 정리");
  git(root, "switch", "-q", "main");

  // 3.29까지의 Relay는 원격의 이름을 보내지 않는다. 할 수 없는 일의 단추를 두지 않는다.
  more = { remotes: undefined };
  await page.reload();
  const plain = page.locator('span.git-chip[data-kind="branch"]');
  await expect(plain).toContainText("main");
  await expect(plain.locator("b")).toHaveText(["2", "1"]);
  await expect(chip(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "커밋", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "커밋하고 보내기" })).toHaveCount(0);
  await page.getByRole("tab", { name: /이력/ }).click();
  await expect(page.locator('section[aria-label="브랜치"] .git-ref')).toHaveCount(3);
  await expect(page.getByRole("button", { name: /^할 수 있는 일/ })).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
