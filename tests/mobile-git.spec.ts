import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { api, useFakeAgents } from "./chat-helpers";
import { backTo, botTurn, commitRow, count, edited, fee, git, many, open, past, png, remote, row, sample, split } from "./git-helpers";
import { appView, goApp, left, longPress, openLeft, openMobile, openRight, overflow, phone, right, watchErrors } from "./mobile-helpers";
import { shot, useRelayServer } from "./web-helpers";

test.use(phone(390));
const compare = (page: Page) => page.locator(".git-screen[data-over]"), name = (page: Page) => compare(page).locator(".git-file-name strong"), back = (page: Page) => page.getByRole("button", { name: "뒤로가기" }).tap();

test.describe(() => {
  useRelayServer();

  test("git: 목록에서 고르면 비교가 그 위에 열리고, 다음 파일로 넘긴 뒤에도 뒤로 한 번이면 보던 목록이다", async ({ page }) => {
    const { root } = sample(), errors = await open(page, root, "/");
    await goApp(page, "Git", "git");
    await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    // 길게 누르면 메뉴만 열린다.
    const menu = await longPress(page, row(page, "src/a.ts"));
    await expect(menu.getByRole("menuitem", { name: "저장소 안의 경로 복사" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(compare(page)).toHaveCount(0);

    await row(page, "src/a.ts").tap();
    await expect(name(page)).toHaveText("a.ts");
    await expect(page.locator(".git-list")).toBeHidden();
    await expect(count(page)).toHaveText("변경 1곳");
    await expect(page.locator(".git-diff .cm-editor")).toHaveCount(1);
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await page.getByRole("button", { name: "다음 변경" }).tap();
    await expect(name(page)).toHaveText("many.ts");
    await expect(count(page)).toHaveText("변경 15곳");
    await back(page);
    await expect(compare(page)).toHaveCount(0);
    await expect(row(page, "src/many.ts")).toBeInViewport();
    await page.goForward();
    await expect(name(page)).toHaveText("many.ts");
    await back(page);
    // 보던 파일의 변경이 없어지면 목록으로 물러난다. 없어진 자리로 되돌아가지 않으므로, 거기서도 뒤로 한 번이면 Git을 나간다.
    await row(page, "src/a.ts").tap();
    await expect(name(page)).toHaveText("a.ts");
    git(root, "checkout", "-q", "--", "src/a.ts");
    await backTo(page, (soon) => expect(page.getByText("보던 파일에 남은 변경이 없습니다.")).toBeVisible(soon));
    await expect(compare(page)).toHaveCount(0);
    await back(page);
    await expect(page.locator(".mh")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("git-panels: 왼쪽 패널에서 저장소를 고르고, 오른쪽 패널에서 저장소나 파일의 정보와 보기를 다룬다", async ({ page }) => {
    const { root, put } = sample(), panel = (name: string) => right(page).getByRole("heading", { name, exact: true }), close = () => page.locator(".m-panel[data-open]").getByRole("button", { name: "패널 닫기" }).tap();
    await open(page, null, "/");
    await goApp(page, "Git", "git");
    await page.getByRole("button", { name: "폴더 고르기", exact: true }).tap();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("폴더 찾기").fill(root);
    await dialog.getByLabel("폴더 찾기").press("Enter");
    await dialog.getByRole("button", { name: "이 폴더 고르기" }).tap();
    await expect(row(page, "src/many.ts")).toBeVisible();
    await openLeft(page);
    await expect(left(page).locator(".git-place-open[aria-current]")).toContainText("sample");
    await left(page).locator(".git-place-open").first().tap();
    await expect(left(page)).not.toHaveAttribute("data-open", "");
    await openRight(page);
    await expect(panel("저장소 정보")).toBeVisible();
    await expect(right(page)).toContainText("아직 원격과 이어지지 않은 브랜치");
    await close();

    await row(page, "src/many.ts").tap();
    await expect(count(page)).toHaveText("변경 15곳");
    await openRight(page);
    await expect(panel("파일 정보")).toBeVisible();
    await expect(right(page)).toContainText("15곳");
    await right(page).getByLabel("달라진 곳 강조").selectOption("highlight-char");
    await right(page).getByRole("button", { name: "긴 줄 바꿔 보이기" }).tap();
    await expect(page.locator(".git-diff .cm-lineWrapping")).toHaveCount(0);
    // 줄을 바꿔 보일지는 휴대폰과 데스크톱이 따로 기억한다.
    expect(await page.evaluate(() => { const { look, phoneWrap } = JSON.parse(localStorage.getItem("relay-git-v1")!); return [look.highlightPolicy, look.softWraps, phoneWrap]; })).toEqual(["BY_CHAR", false, false]);
    await right(page).getByRole("button", { name: "비교에서 찾기" }).tap();
    await page.getByLabel("찾을 말").fill("line40 ");
    await expect(page.locator(".note-find-current")).toBeInViewport();
    expect(await overflow(page)).toEqual({ page: 0, body: [] });

    // 보던 파일의 변경이 없어지면 다른 파일로 바꿔치지 않고 목록으로 돌아간다.
    put("src/many.ts", many());
    await backTo(page, (soon) => expect(page.getByText("보던 파일에 남은 변경이 없습니다.")).toBeVisible(soon));
    await expect(compare(page)).toHaveCount(0);
    await openRight(page);
    await expect(panel("저장소 정보")).toBeVisible();
  });

  test("git-commit: 고른 파일과 줄을 아래에서 올라온 한 장에서 커밋하고, 되돌린 것은 저장소 정보에서 되살린다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page), sheet = page.getByRole("dialog", { name: "커밋" }), ask = page.getByRole("alertdialog"), toast = page.locator(".copy-toast"), bar = page.locator(".git-steps button", { hasText: "커밋" });
    // 봇이 이 폴더에서 일하는 것처럼 답을 꾸민다.
    await page.route("**/api/v1/git/status?*", async (route) => { const response = await route.fetch({ maxRetries: 3, headers: { ...route.request().headers(), "if-none-match": "" } }); await route.fulfill({ json: { ...await response.json(), bots: ["개발 봇"] } }); });
    await open(page, root, "/");
    await goApp(page, "Git", "git");
    // 상자를 누르면 고르기만 하고 비교는 열리지 않는다.
    await row(page, "src/a.ts").locator(".git-row-pick").tap();
    await expect(row(page, "src/a.ts").getByRole("checkbox")).not.toBeChecked();
    await expect(compare(page)).toHaveCount(0);
    await row(page, "src/many.ts").tap();
    await page.locator(".git-diff .git-pick").first().tap();
    await back(page);
    await expect(bar).toContainText("파일 5개(일부 1개)");
    await bar.tap();
    await sheet.getByRole("textbox", { name: "커밋 메시지", exact: true }).fill("휴대폰에서 커밋");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await shot(page, "phone-commit-sheet");
    await sheet.getByRole("button", { name: "커밋", exact: true }).tap();
    // 묻는 창은 한 장 위에 뜬다. 그만두면 쓰던 글이 그대로다.
    await expect(ask).toContainText("지금 이 폴더에서 일하는 봇: 개발 봇");
    await ask.getByRole("button", { name: "취소" }).tap();
    await expect(ask).toHaveCount(0);
    await expect(sheet.getByRole("textbox", { name: "커밋 메시지", exact: true })).toHaveValue("휴대폰에서 커밋");
    await sheet.getByRole("button", { name: "커밋", exact: true }).tap();
    await ask.getByRole("button", { name: "커밋" }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(toast).toContainText("커밋했습니다");
    expect(git(root, "log", "-1", "--format=%s").trim()).toBe("휴대폰에서 커밋");
    expect(git(root, "show", "HEAD:src/many.ts")).toBe(many((line, at) => (at === 20 ? line : edited(line, at))));
    expect(git(root, "show", "HEAD:src/a.ts")).toContain("const b = 2;");

    const menu = await longPress(page, row(page, "src/a.ts"));
    await menu.getByRole("menuitem", { name: "되돌리기…" }).tap();
    await ask.getByRole("button", { name: "되돌리기" }).tap();
    await expect(row(page, "src/a.ts")).toHaveCount(0);
    // 알림에도 「되살리기」가 있다. 아래의 것을 가리면 글자를 눌러 걷는다.
    await expect(toast.getByRole("button", { name: "되살리기" })).toBeVisible();
    await toast.locator("span").tap();
    await expect(toast).toHaveCount(0);
    await openRight(page);
    await expect(right(page).locator(".git-runs > li")).toHaveCount(2);
    await shot(page, "phone-runs");
    await right(page).getByRole("button", { name: "되살리기" }).tap();
    await expect(row(page, "src/a.ts")).toBeVisible();
    await expect(right(page)).not.toHaveAttribute("data-open", "");
    expect(errors).toEqual([]);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("git-sync: 브랜치를 누르면 올라오는 한 장에서 만들고 가져오고 보내며, 스태시는 왼쪽 패널에서 꺼낸다", async ({ page }) => {
    const { root, bare, put } = remote(), errors = watchErrors(page), toast = page.locator(".copy-toast"), chip = page.locator('button.git-chip[data-kind="branch"]'), sheet = (name: string) => page.getByRole("dialog", { name, exact: true });
    const list = sheet("브랜치"), can = (name: string) => list.locator('section[aria-label="브랜치"]').getByRole("button", { name: `할 수 있는 일: ${name}` });
    await open(page, root, "/");
    await goApp(page, "Git", "git");
    await expect(chip).toHaveAccessibleName("브랜치: main · 원격 브랜치(origin/main)보다 2개 뒤, 1개 앞");
    await expect(chip).toBeInViewport({ ratio: 1 });
    await chip.tap();
    // 할 수 있는 일은 그 줄 아래에 편다. 다른 줄을 펴면 접힌다.
    await can("feature/login").tap();
    await expect(can("feature/login")).toHaveAttribute("aria-expanded", "true");
    await can("정리").tap();
    await expect(can("feature/login")).toHaveAttribute("aria-expanded", "false");
    await expect(list.getByRole("button", { name: "여기서 새 브랜치…" })).toHaveCount(1);
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await shot(page, "phone-branches");
    await list.getByRole("button", { name: "여기서 새 브랜치…" }).tap();
    await expect(list).toHaveCount(0);
    await sheet("새 브랜치").getByRole("textbox", { name: "이름" }).fill("휴대폰에서");
    await sheet("새 브랜치").getByRole("button", { name: "만들고 옮기기" }).tap();
    await expect(toast).toContainText("휴대폰에서 브랜치를 만들고 옮겼습니다.");
    expect(git(root, "branch", "--show-current").trim()).toBe("휴대폰에서");
    await toast.getByRole("button", { name: "돌아가기" }).tap();
    await expect(chip).toHaveAccessibleName(/^브랜치: main/);

    // 뒤로 가기는 한 장만 닫는다.
    await chip.tap();
    await expect(list).toBeVisible();
    await page.goBack();
    await expect(list).toHaveCount(0);
    await expect(appView(page, "git")).toBeVisible();
    await chip.tap();
    await list.getByRole("button", { name: /^가져오기/ }).tap();
    await expect(sheet("어떻게 합칠까요?")).toContainText("내 커밋 1개와 원격의 커밋 2개가 따로 쌓였습니다.");
    await sheet("어떻게 합칠까요?").getByRole("button", { name: /^합치기/ }).tap();
    await expect(toast).toHaveText("커밋 2개를 합쳤습니다.");
    await chip.tap();
    await list.getByRole("button", { name: /^푸시/ }).tap();
    await expect(toast).toHaveText("커밋 2개를 푸시했습니다.");
    expect(git(bare, "rev-parse", "main")).toBe(git(root, "rev-parse", "HEAD"));

    // 스태시는 저장소 정보에서 넣고, 이력의 왼쪽 패널에서 꺼낸다.
    put("src/a.ts", "const a = 10;\nconst b = 2;\nconst c = 3;\n");
    await backTo(page, (soon) => expect(row(page, "src/a.ts")).toBeVisible(soon));
    await openRight(page);
    await right(page).getByRole("button", { name: "모든 변경을 스태시에 넣기…" }).tap();
    await sheet("변경을 스태시에 넣을까요?").getByRole("textbox", { name: "적어 둘 말" }).fill("하던 것");
    await sheet("변경을 스태시에 넣을까요?").getByRole("button", { name: "넣기" }).tap();
    await expect(toast).toContainText("변경을 스태시에 넣었습니다.");
    expect(git(root, "status", "--porcelain")).toBe("");
    await toast.locator("span").tap();
    await page.getByRole("tab", { name: "이력" }).tap();
    await openLeft(page);
    await left(page).getByRole("button", { name: "할 수 있는 일: On main: 하던 것" }).tap();
    await expect(left(page).getByRole("button", { name: "버리기…" })).toBeInViewport();
    await shot(page, "phone-stash");
    await left(page).getByRole("button", { name: "꺼내기", exact: true }).tap();
    await expect(left(page)).not.toHaveAttribute("data-open", "");
    await toast.getByRole("button", { name: "변경 보기" }).tap();
    await expect(row(page, "src/a.ts")).toBeVisible();
    expect(git(root, "stash", "list")).toBe("");
    expect(errors).toEqual([]);
  });

  test("git-merge: 충돌을 하나씩 카드로 풀고, 풀 때마다 목록의 막대에서 다음 파일로 간다", async ({ page }) => {
    const { root, mine, theirs } = split(), errors = watchErrors(page), read = (file: string) => readFileSync(path.join(root, file)), left = page.locator(".git-doing-left"), doing = page.getByRole("region", { name: "하던 일" }), ask = page.getByRole("alertdialog"), toast = page.locator(".copy-toast"), card = (at: number) => page.getByRole("article", { name: `충돌 ${at}/2` });
    let slow = false;
    // 목록을 천천히 읽는다. 방금 푼 파일이 아직 충돌로 남아 있을 때 눌러도 다음 파일로 가야 한다.
    await page.route("**/api/v1/git/status?*", async (route) => { if (slow) await new Promise((go) => setTimeout(go, 900)); await route.continue(); });
    await open(page, root, "/");
    await goApp(page, "Git", "git");
    // 커밋을 되돌리는 것은 커밋 정보에 있다.
    await page.getByRole("tab", { name: "이력" }).tap();
    await commitRow(page, "기본 요금을 올림").tap();
    await openRight(page);
    await right(page).getByRole("button", { name: "이 커밋 되돌리기…" }).tap();
    await ask.getByRole("button", { name: "되돌리기" }).tap();
    await expect(toast).toHaveText(/^커밋을 되돌렸습니다 · [0-9a-f]{7}$/);
    expect(read("src/fee.ts").toString()).toBe(fee());
    git(root, "reset", "-q", "--hard", mine);
    await back(page);

    await page.locator('button.git-chip[data-kind="branch"]').tap();
    const list = page.getByRole("dialog", { name: "브랜치", exact: true });
    await list.getByRole("button", { name: "할 수 있는 일: feature/shipping" }).tap();
    await list.getByRole("button", { name: "지금 브랜치에 합치기…" }).tap();
    await ask.getByRole("button", { name: "합치기", exact: true }).tap();
    await expect(toast).toContainText("같은 곳을 다르게 고친 파일이 있어 멈췄습니다.");
    await expect(doing).toContainText("합치는 중");
    await expect(left).toHaveText("충돌 4개 남음");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await left.tap();
    await expect(name(page)).toHaveText("logo.png");
    slow = true;
    await compare(page).getByRole("button", { name: "받은 것 쓰기" }).tap();
    await expect(compare(page)).toHaveCount(0);
    await expect(left).toHaveText("충돌 4개 남음");
    await left.tap();
    await expect(name(page)).toHaveText("legacy.txt");
    slow = false;
    expect(read("assets/logo.png").equals(png(40, 24))).toBe(true);
    const only = page.getByRole("article", { name: "충돌 1/1" });
    await only.getByRole("button", { name: "둘 다" }).tap();
    await expect(count(page)).toHaveText("모두 풀었습니다");
    await page.getByRole("button", { name: "풀기 완료" }).tap();
    await expect(compare(page)).toHaveCount(0);
    await expect(left).toHaveText("충돌 2개 남음");
    expect(read("data/legacy.txt").toString("hex")).toBe("b0a1b3aab6f30ab0a1b3aab4d90ab4d9b6f30a");
    await left.tap();
    await expect(name(page)).toHaveText("old.md");
    await compare(page).getByRole("button", { name: "남기기" }).tap();
    await expect(left).toHaveText("충돌 1개 남음");

    // 카드마다 고르면 접히고 다음 카드로 간다. 뒤로 갔다 와도 고른 것이 남는다.
    await left.tap();
    await expect(name(page)).toHaveText("fee.ts");
    await card(1).getByRole("button", { name: "받은 것" }).tap();
    await expect(card(1)).toHaveAttribute("data-mode", "done");
    await expect(card(2)).toBeInViewport();
    await shot(page, "phone-git-merge");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await back(page);
    await expect(compare(page)).toHaveCount(0);
    await left.tap();
    await expect(count(page)).toHaveText("충돌 1곳 남음");
    await expect(card(1)).toHaveAttribute("data-mode", "done");
    await openRight(page);
    await expect(right(page)).toContainText("받은 변경");
    await right(page).getByRole("button", { name: "간단한 충돌 자동으로 풀기" }).scrollIntoViewIfNeeded();
    await expect(right(page).getByRole("button", { name: "간단한 충돌 자동으로 풀기" })).toBeDisabled();
    await right(page).getByRole("button", { name: "처음부터 다시 풀기" }).tap();
    await expect(count(page)).toHaveText("충돌 2곳 남음");
    await card(1).getByRole("button", { name: "내 것" }).tap();
    // 하나를 정하면 목록이 저절로 다음 카드로 굴러간다. 그 전에 누르면 굴러가는 사이에 옆 단추가 눌린다.
    await expect(card(2)).toBeFocused();
    await card(2).getByRole("button", { name: "내 것" }).tap();
    for (const at of [1, 2]) await expect(card(at)).toHaveAttribute("data-mode", "done");
    await page.getByRole("button", { name: "풀기 완료" }).tap();
    await expect(doing).toContainText("모두 풀었습니다");
    await expect(compare(page)).toHaveCount(0);
    await shot(page, "phone-git-merge-solved");
    await doing.getByRole("button", { name: "합치기 마치기" }).tap();
    await expect(toast).toContainText("모두 마쳤습니다");
    await expect(doing).toHaveCount(0);
    expect(git(root, "rev-list", "--parents", "-1", "HEAD").trim().split(" ").slice(1)).toEqual([mine, theirs]);
    expect([git(root, "status", "--porcelain"), read("src/fee.ts").toString()]).toEqual(["", fee({ base: 20, far: 2, only: 2, own: 2 })]);
    expect(errors).toEqual([]);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("git-log: 이력에서 커밋, 파일, 비교로 차례로 들어가고 뒤로 가면 하나씩 돌아온다", async ({ page }) => {
    const { root } = past(12), errors = await open(page, root, "/"), title = page.locator(".git-commit h3"), log = page.locator(".git-log-list");
    await goApp(page, "Git", "git");
    await page.getByRole("tab", { name: "이력" }).tap();
    await expect(commitRow(page, "목록을 다듬음 12")).toBeVisible();
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await log.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await commitRow(page, "찾기에 강조를 추가").tap();
    await expect(title).toHaveText("찾기에 강조를 추가");
    await expect(log).toBeHidden();
    await shot(page, "phone-commit");
    await row(page, "src/search.ts").tap();
    await expect(name(page)).toHaveText("search.ts");
    await expect(count(page)).toHaveText("변경 1곳");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await openRight(page);
    await right(page).getByRole("button", { name: "이 파일의 이력" }).tap();
    // 그 뒤에 이름을 바꾼 파일이라 물은 커밋부터 거슬러 간다.
    await expect(page.locator(".git-chip[data-kind=trace]")).toHaveText("search.ts");
    await expect(page.locator(".git-commit-row")).toContainText(["찾기에 강조를 추가", "처음"]);
    await commitRow(page, "처음").tap();
    await expect(count(page)).toHaveText("새 파일");
    // 비교 → 파일의 이력 → 앞서 보던 비교 → 커밋 → 이력(보던 자리) → 변경
    await back(page);
    await expect(commitRow(page, "처음")).toBeVisible();
    await back(page);
    await expect(count(page)).toHaveText("변경 1곳");
    await back(page);
    await expect(title).toHaveText("찾기에 강조를 추가");
    await expect(compare(page).locator(".git-diff")).toHaveCount(0);
    await back(page);
    await expect(commitRow(page, "찾기에 강조를 추가")).toBeInViewport();
    await back(page);
    await expect(page.getByRole("tab", { name: "변경" })).toHaveAttribute("aria-selected", "true");
    expect(errors).toEqual([]);
  });

  test("git-log-panels: 왼쪽 패널의 브랜치로 거르고, 커밋 정보에서 다른 커밋과 견준다", async ({ page }) => {
    const { root } = past(3), errors = await open(page, root, "/"), chip = page.locator(".git-chip[data-kind=tip]");
    await goApp(page, "Git", "git");
    await page.getByRole("tab", { name: "이력" }).tap();
    await openLeft(page);
    await left(page).getByRole("button", { name: "feature/search", exact: true }).tap();
    await expect(left(page)).not.toHaveAttribute("data-open", "");
    await expect(chip).toHaveText("feature/search");
    await expect(page.locator(".git-commit-row")).toContainText(["찾기에 강조를 추가", "처음"]);
    await chip.getByRole("button", { name: "브랜치 거르기 끄기" }).tap();
    await commitRow(page, "설명을 고침").tap();
    await openRight(page);
    await expect(right(page).getByRole("heading", { name: "커밋 정보", exact: true })).toBeVisible();
    await expect(right(page)).toContainText("김하나");
    await right(page).getByRole("button", { name: "지금 커밋과 비교" }).tap();
    await expect(page.locator(".git-commit h3")).toHaveText("두 커밋의 차이");
    await expect(row(page, "src/list.ts")).toBeVisible();
    await back(page);
    await expect(page.locator(".git-commit h3")).toHaveText("설명을 고침");
    expect(errors).toEqual([]);
  });
});

test.describe(() => {
  useFakeAgents();

  test("git-links: 대화 정보의 「변경 보기」로 들어가고, 고른 파일을 대화에 붙인다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page), { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [root] });
    await api("/api/v1/chats/spaces", { name: "저장소 작업", workDir: root, workDirName: null, bots: [bot.id] });
    await openMobile(page);
    await openLeft(page);
    await left(page).getByRole("tab", { name: "스페이스" }).tap();
    await left(page).getByRole("button", { name: "저장소 작업 스페이스에서 새 채팅" }).tap();
    await openRight(page);
    const link = right(page).getByRole("button", { name: /^변경 보기/ });
    await expect(link).toContainText("바뀐 파일 7개");
    await shot(page, "phone-chat-info");
    await link.tap();
    await row(page, "src/a.ts").tap();
    await expect(count(page)).toHaveText("변경 1곳");
    await openRight(page);
    await right(page).getByRole("button", { name: "채팅에 붙이기" }).tap();
    await expect(appView(page, "chat").locator(".chat-composer .chat-chip")).toHaveText(/a\.ts/);
    await shot(page, "phone-attached");
    // 뒤로 가면 보던 비교다.
    await page.getByRole("button", { name: "뒤로가기" }).tap();
    await expect(name(page)).toHaveText("a.ts");
    // 커밋은 해시와 제목을 글로 넣는다.
    await page.getByRole("button", { name: "뒤로가기" }).tap();
    await page.getByRole("tab", { name: "이력" }).tap();
    await commitRow(page, "처음").tap();
    await openRight(page);
    await right(page).getByRole("button", { name: "채팅에 붙이기" }).tap();
    await expect(appView(page, "chat").locator(".chat-composer [contenteditable], .chat-composer textarea").first()).toContainText(/커밋 [0-9a-f]{40} 「처음」/);
    expect(errors).toEqual([]);
  });

  test("git-turn: 답 아래에서 그 차례에 바뀐 파일로 들어가고, 뒤로 가면 목록을 지나 대화로 돌아온다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page), turn = page.getByRole("tab", { name: "봇의 차례" });
    await botTurn(page, root, { "src/a.ts": "const a = 1;\nconst b = 3;\nconst c = 4;\n", "docs/봇.md": "# 봇이 씀\n" });
    await openMobile(page);
    await goApp(page, "채팅", "chat");
    const link = appView(page, "chat").getByRole("button", { name: "파일 2개 바뀜 2줄 더함" });
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await link.tap();
    await expect(turn).toHaveAttribute("aria-selected", "true");
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await shot(page, "phone-turn");
    await row(page, "docs/봇.md").tap();
    await expect(name(page)).toHaveText("봇.md");
    await expect(count(page)).toHaveText("새 파일");
    await page.getByRole("button", { name: "다음 변경" }).tap();
    await expect(name(page)).toHaveText("a.ts");
    await expect(page.locator(".git-diff .cm-line", { hasText: "const c" })).toHaveText(["const c = 4;"]);
    await openRight(page);
    await right(page).getByRole("button", { name: "이 파일의 이력" }).tap();
    await expect(page.locator(".git-chip[data-kind=trace]")).toHaveText("a.ts");
    await back(page);
    await expect(name(page)).toHaveText("a.ts");
    await back(page);
    await expect(compare(page)).toHaveCount(0);
    await expect(row(page, "src/a.ts")).toBeInViewport();
    await back(page);
    await expect(link).toBeVisible();
    // 닫으면 지금 변경이다.
    await link.tap();
    await page.getByRole("button", { name: "봇의 차례 닫기" }).tap();
    await expect(turn).toHaveCount(0);
    await expect(row(page, "src/many.ts")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("git-files: 파일 탐색기와 뷰어에서 바뀐 파일의 비교를 연다", async ({ page }) => {
    const { root } = sample();
    await page.addInitScript((location) => localStorage.setItem("relay-files-v1", JSON.stringify({ location })), root);
    await openMobile(page);
    await goApp(page, "파일 탐색기", "files");
    const files = appView(page, "files"), item = (name: string) => files.getByRole("option", { name: new RegExp(`^${name}`) });
    await expect(item("README.md")).toBeVisible();
    // 바뀌지 않은 파일에는 「변경 보기」가 없다.
    let menu = await longPress(page, item("README.md"));
    await expect(menu.getByRole("menuitem", { name: "변경 보기" })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "파일 이력" }).tap();
    await expect(page.locator(".git-chip[data-kind=trace]")).toHaveText("README.md");
    await expect(commitRow(page, "처음")).toBeVisible();
    await page.getByRole("button", { name: "뒤로가기" }).tap();
    await expect(item("README.md")).toBeVisible();
    menu = await longPress(page, item("src"));
    await menu.getByRole("menuitem", { name: "Git으로 열기" }).tap();
    await expect(row(page, "src/many.ts")).toBeVisible();
    await page.getByRole("button", { name: "뒤로가기" }).tap();
    await item("src").tap();
    await item("a.ts").tap();
    await right(page).getByRole("button", { name: "뷰어로 열기" }).tap();
    await expect(appView(page, "viewer").locator(".viewer-stage")).toContainText("const b = 3;");
    await openRight(page);
    await right(page).getByRole("button", { name: /^변경 보기/ }).tap();
    await expect(name(page)).toHaveText("a.ts");
  });
});
