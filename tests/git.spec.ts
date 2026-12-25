import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { backTo, count, edited, many, open, picked, png, row, sample, win } from "./git-helpers";
import { env, useRelayServer } from "./web-helpers";

useRelayServer();

/** 맨 위에 보이는 줄의 글과 그 자리 */
const topLine = (page: Page) => page.evaluate(() => {
  const pane = Array.from(document.querySelectorAll(".git-diff .cm-scroller")).at(-1)!, top = pane.getBoundingClientRect().top;
  const line = Array.from(pane.querySelectorAll(".cm-line")).find((el) => el.getBoundingClientRect().top >= top - 1)!;
  return `${line.textContent} @${Math.round(line.getBoundingClientRect().top - top)}`;
});

test("Dock에서 열면 저장소부터 고르게 한다", async ({ page }) => {
  const errors = await open(page, null, "/");
  await page.locator('.dock-item[aria-label="Git"]').click();
  await expect(page.locator(win)).toContainText("어느 저장소를 볼까요?");
  expect(errors).toEqual([]);
});

test("파일을 고르면 비교가 뜨고, F7이 파일 끝에서 다음 파일로 잇는다", async ({ page }) => {
  const { root } = sample(), errors = await open(page, root);
  await row(page, "src/a.ts").click();
  await expect(count(page)).toHaveText("변경 1곳");
  await expect(page.locator(".git-diff .cm-editor")).toHaveCount(2);
  await page.getByRole("radio", { name: "한 칸에 이어서" }).click();
  await expect(page.locator(".git-diff .cm-editor")).toHaveCount(1);
  await expect(page.locator(".git-diff .cm-line", { hasText: "const b" })).toHaveText(["const b = 2;", "const b = 3;"]);
  // 처음 고르면 첫 변경을 보이고 있으므로, 다음은 바로 다음 파일이다.
  await page.keyboard.press("F7");
  await expect(picked(page)).toHaveAttribute("data-file", "src/many.ts");
  await expect(count(page)).toHaveText("변경 15곳");
  await expect(page.locator(".git-diff .cm-content")).toBeFocused();
  await page.keyboard.press("F7");
  await expect(picked(page)).toHaveAttribute("data-file", "src/many.ts");
  // 거꾸로 가면 앞 파일의 마지막 변경에서 이어진다.
  await page.keyboard.press("Shift+F7");
  await page.keyboard.press("Shift+F7");
  await expect(picked(page)).toHaveAttribute("data-file", "src/a.ts");
  // 목록에서는 화살표로 고르고 Enter로 비교에 들어간다.
  await page.locator(".git-list").focus();
  await page.keyboard.press("End");
  await expect(picked(page)).toHaveAttribute("data-file", "새 글.txt");
  await expect(count(page)).toHaveText("새 파일");
  await page.keyboard.press("Enter");
  await expect(page.locator(".git-diff .cm-content")).toBeFocused();
  await page.keyboard.press("F7");
  await expect(page.getByText("마지막 변경입니다.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("보는 동안 파일이 바뀌거나 보기를 바꿔도 읽던 자리를 지킨다", async ({ page }) => {
  const { root, put } = sample();
  await open(page, root);
  // 고르지 않아 저절로 보인 첫 파일도, 봇이 그 앞에 새 파일을 만들었다고 바뀌지 않는다.
  await expect(picked(page)).toHaveAttribute("data-file", "assets/logo.png");
  put("a.txt", "맨 앞에 온다\n");
  // 보고만 있어도 스스로 다시 읽는다. 그 간격은 PC가 바쁠수록 길어진다(lib/git.ts).
  await expect(row(page, "a.txt")).toBeVisible({ timeout: 30_000 });
  await expect(picked(page)).toHaveAttribute("data-file", "assets/logo.png");
  await row(page, "src/many.ts").click();
  await expect(count(page)).toHaveText("변경 15곳");
  for (const mode of ["좌우로 나란히", "한 칸에 이어서"]) {
    await page.getByRole("radio", { name: mode }).click();
    const pane = page.locator(".git-diff .cm-scroller").last();
    await pane.evaluate((el) => { el.scrollTop = 900; });
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(900);
    const before = await topLine(page);
    // 에이전트가 보는 곳의 위와 아래를 한꺼번에 고쳤다.
    put("src/many.ts", many((line, at) => (at === 3 ? `${line}\n// 끼운 줄\n// 끼운 줄` : at === 590 ? `${line} // 아래` : edited(line, at))));
    await backTo(page, (soon) => expect(count(page)).toHaveText("변경 17곳", soon));
    await expect.poll(() => topLine(page)).toBe(before);
    put("src/many.ts", many(edited));
    await backTo(page, (soon) => expect(count(page)).toHaveText("변경 15곳", soon));
    await expect.poll(() => topLine(page)).toBe(before);
  }
  // 바꾸기 전에 화면 3분의 1 자리에 있던 줄이 새 보기에도 보인다.
  const line = await page.evaluate(() => { const pane = document.querySelector(".git-diff .cm-scroller")!, box = pane.getBoundingClientRect(); return Array.from(pane.querySelectorAll(".cm-line")).find((el) => el.getBoundingClientRect().bottom > box.top + box.height / 3)!.textContent!; });
  await page.getByRole("radio", { name: "좌우로 나란히" }).click();
  await expect(page.locator(".git-diff .cm-editor").last().locator(".cm-line", { hasText: line.split(" =")[0]! + " " })).toBeInViewport();
});

test("글이 아니거나 글은 그대로인 파일은 무엇이 달라졌는지 보인다", async ({ page }) => {
  const { root, put } = sample(), errors = await open(page, root), body = page.locator(".git-file-body");
  await row(page, "assets/logo.png").click();
  await expect(body.locator("figcaption")).toHaveText([/24×16/, /32×16/]);
  put("assets/logo.png", png(48, 16));
  await backTo(page, (soon) => expect(body.locator("figcaption").last()).toContainText("48×16", soon));
  await row(page, "data/table.bin").click();
  await expect(body).toContainText("내용을 비교할 수 없는 파일입니다");
  await expect(body.locator("dd")).toHaveText(["3 바이트", "5 바이트"]);
  await row(page, "data/lines.txt").click();
  await expect(body).toContainText("줄바꿈만 바뀌었습니다");
  await expect(body.locator("dd")).toHaveText(["LF · UTF-8", "CRLF · UTF-8"]);
  await row(page, "docs/new.md").click();
  await expect(body).toContainText("이름만 바뀌었습니다");
  expect(errors).toEqual([]);
});

test("비교에서 찾고, 접힌 줄에 있으면 펴서 보인다", async ({ page }) => {
  const { root } = sample();
  await open(page, root);
  await row(page, "src/many.ts").click();
  await expect(count(page)).toHaveText("변경 15곳");
  const bar = page.locator(".note-find"), right = page.locator(".git-diff .cm-editor").last();
  await expect(right.locator(".cm-line", { hasText: "line40 " })).toHaveCount(0);
  await page.keyboard.press("Control+f");
  await expect(bar.getByLabel("찾을 말")).toBeFocused();
  await page.keyboard.type("line40 ");
  await expect(bar.locator(".note-find-count")).toContainText("1/1");
  await expect(right.locator(".note-find-current")).toHaveText("line40 ");
  await expect(right.locator(".note-find-current")).toBeInViewport();
  await bar.getByLabel("찾을 말").fill("LINE5");
  await expect(bar.locator(".note-find-count")).toContainText("/111");
  await bar.getByRole("button", { name: "대소문자 구분" }).click();
  await expect(bar).toContainText("결과 없음");
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".git-diff .note-find-match")).toHaveCount(0);
});

test("폴더에서 저장소를 찾아 열고, 열지 못하면 까닭과 할 일을 보인다", async ({ page }) => {
  const { root } = sample(), plain = path.join(realpathSync(env.dir), "plain");
  mkdirSync(plain);
  await open(page, null);
  const browse = async (folder: string) => {
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("폴더 찾기").fill(folder);
    await dialog.getByLabel("폴더 찾기").press("Enter");
    await dialog.getByRole("button", { name: "이 폴더 고르기" }).click();
  };
  await page.getByRole("button", { name: "폴더 고르기", exact: true }).click();
  await browse(plain);
  await expect(page.locator(win)).toContainText("이 폴더에는 Git 저장소가 없습니다");
  await page.getByRole("button", { name: "다른 폴더 고르기" }).click();
  // 저장소 안의 폴더를 골라도 그 저장소가 열린다.
  await browse(path.join(root, "src"));
  await expect(row(page, "src/a.ts")).toBeVisible();
  await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample");
  await page.route("**/api/v1/git/status*", (route) => route.fulfill({ status: 409, json: { schemaVersion: 1, error: { code: "GIT_UNSAFE", message: "저장소의 주인이 다릅니다.", details: { detail: "fatal: detected dubious ownership" } } } }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("git config --global --add safe.directory");
  await page.getByText("Git이 낸 글").click();
  await expect(page.getByText("fatal: detected dubious ownership")).toBeVisible();
  await page.unroute("**/api/v1/git/status*");
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(row(page, "src/a.ts")).toBeVisible();
});

test("다른 PC의 저장소를 열지 못하면 까닭마다 할 일이 다른 안내를 보인다", async ({ page }) => {
  const pc = { id: "dev_home", name: "집 PC", platform: "win32", online: false, lastSeenAt: null, files: true, chat: true, git: true };
  let pcs = [pc], answer = { status: 503, code: "PC_OFFLINE" };
  await page.addInitScript(() => localStorage.setItem("relay-git-v1", JSON.stringify({ repo: { path: "peer:dev_home/C:\\\\workspace\\\\sample", name: "sample" } })));
  await page.route("**/api/v1/pcs", (route) => route.fulfill({ json: { schemaVersion: 1, items: pcs } }));
  await page.route("**/api/v1/git/status*", (route) => route.fulfill({ status: answer.status, json: { schemaVersion: 1, error: { code: answer.code, message: "서버가 준 글" } } }));
  await open(page, null);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("집 PC에 연결할 수 없습니다");
  await expect(alert).toContainText("Relay가 실행 중인지");
  for (const [status, code, title, about] of [
    [504, "PC_TIMEOUT", "집 PC에서 답이 오지 않습니다", "잠시 뒤 다시"],
    [503, "PC_NO_GIT", "집 PC의 Relay가 옛 버전입니다", "업데이트하면"],
    [503, "PC_NO_FILES", "집 PC의 파일 나누기가 꺼져 있습니다", "remote.shareFiles"],
    [404, "NOT_FOUND", "원격 서버를 업데이트해 주세요", "옛 버전"],
  ] as const) {
    answer = { status, code };
    await page.getByRole("button", { name: "다시 시도" }).click();
    await expect(alert).toContainText(title);
    await expect(alert).toContainText(about);
  }
  // 도구 줄의 저장소 이름 옆에 어느 PC인지 보인다.
  await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample집 PC");
  // 기기 목록에서 지운 PC면 서버가 아니라 그 PC의 일이다.
  pcs = [];
  await page.reload();
  await expect(alert).toContainText("이 저장소의 PC가 기기 목록에 없습니다");
  // 변경은 읽히는데 이력만 모르면 서버가 아니라 그 PC가 옛 버전이다.
  pcs = [{ ...pc, online: true }];
  await page.unroute("**/api/v1/git/status*");
  await page.route("**/api/v1/git/status*", (route) => route.fulfill({ json: { repo: { path: "peer:dev_home/C:\\workspace\\sample", name: "sample", branch: "main", head: "a".repeat(40), state: null }, upstream: null, files: [], total: 0, stashes: 0, bots: [], took: 5 } }));
  await page.route(/\/api\/v1\/git\/(?:log|commit|branches|stashes)\?/, (route) => route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "NOT_FOUND", message: "요청한 경로가 없습니다." } } }));
  await page.reload();
  await page.getByRole("tab", { name: "이력" }).click();
  await expect(alert.filter({ hasText: "집 PC의 Relay가 옛 버전입니다" })).toBeVisible();
  await expect(page.locator(".git-log")).not.toContainText("원격 서버");
});
