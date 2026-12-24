import { expect, test, type Page } from "@playwright/test";
import { api, shot, useFakeAgents } from "./chat-helpers";
import { count, many, open, row, sample } from "./git-helpers";
import { appView, goApp, left, longPress, openLeft, openMobile, openRight, overflow, phone, right, watchErrors } from "./mobile-helpers";
import { useRelayServer } from "./web-helpers";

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
    await expect(page.getByText("보던 파일에 남은 변경이 없습니다.")).toBeVisible();
    await expect(compare(page)).toHaveCount(0);
    await openRight(page);
    await expect(panel("저장소 정보")).toBeVisible();
  });
});

test.describe(() => {
  useFakeAgents();

  test("git-links: 대화 정보의 「변경 보기」로 들어가고, 고른 파일을 대화에 붙인다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page), { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [root] });
    await api("/api/v1/chats/spaces", { name: "저장소 작업", workDir: root, workDirName: null, bots: [bot.id] });
    await openMobile(page);
    await openLeft(page);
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
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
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
