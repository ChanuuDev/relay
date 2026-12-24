import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { goApp, left, longPress, openLeft, openRight, overflow, phone, right } from "./mobile-helpers";
import { env, useRelayServer } from "./web-helpers";

useRelayServer();

const win = '.window[data-window="git"]', dock = '.dock-item[aria-label="Git"]';
const row = (page: Page, file: string) => page.locator(`${win} .git-row[data-file="${file}"]`);
const picked = (page: Page) => page.locator(`${win} .git-row[aria-selected="true"]`);
const count = (page: Page) => page.locator(`${win} .git-file-count`);
const git = (root: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.invalid", ...args], { cwd: root, encoding: "utf8", windowsHide: true });

/** 한 가지 색으로 채운 그림 */
function png(width: number, height: number) {
  const part = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", deflateSync(Buffer.alloc((width * 3 + 1) * height, 90))), part("IEND", Buffer.alloc(0))]);
}
const many = (edit = (line: string, _at: number) => line) => Array.from({ length: 600 }, (_, i) => edit(`const line${i} = ${i};`, i)).join("\n") + "\n";
const edited = (line: string, at: number) => (at % 40 === 20 ? `${line} // 고침` : line);

/** 여러 종류의 변경이 든 저장소. 목록의 차례는 경로 순이다. */
function sample() {
  const root = path.join(realpathSync(env.dir), "sample"), put = (file: string, data: string | Buffer) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), data); };
  put("assets/logo.png", png(24, 16)); put("data/lines.txt", "하나\n둘\n"); put("data/table.bin", Buffer.from([0, 1, 2])); put("docs/old.md", "# 옮길 글\n\n" + "같은 줄\n".repeat(9)); put("src/a.ts", "const a = 1;\nconst b = 2;\n"); put("src/many.ts", many());
  git(root, "init", "-q", "-b", "main"); git(root, "config", "core.autocrlf", "false"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "처음");
  put("assets/logo.png", png(32, 16)); put("data/lines.txt", "하나\r\n둘\r\n"); put("data/table.bin", Buffer.from([0, 1, 2, 3, 4])); renameSync(path.join(root, "docs/old.md"), path.join(root, "docs/new.md")); put("src/a.ts", "const a = 1;\nconst b = 3;\n"); put("src/many.ts", many(edited)); put("새 글.txt", "첫 줄\n");
  return { root, put };
}

/** 시험 스위치를 켜고 저장소를 고른 채 연다. 콘솔 오류를 모아 돌려준다. */
async function open(page: Page, root: string | null, at = "/?window=git") {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript((root) => {
    localStorage.setItem("relay-try-git", "1");
    if (root && !localStorage.getItem("relay-git-v1")) localStorage.setItem("relay-git-v1", JSON.stringify({ repo: { path: root, name: "sample" } }));
  }, root);
  await page.goto(env.url + at);
  return errors;
}
/** 맨 위에 보이는 줄의 글과 그 자리 */
const topLine = (page: Page) => page.evaluate(() => {
  const pane = Array.from(document.querySelectorAll(".git-diff .cm-scroller")).at(-1)!, top = pane.getBoundingClientRect().top;
  const line = Array.from(pane.querySelectorAll(".cm-line")).find((el) => el.getBoundingClientRect().top >= top - 1)!;
  return `${line.textContent} @${Math.round(line.getBoundingClientRect().top - top)}`;
});

test("시험 스위치를 켠 브라우저에서만 Dock에 보이고, 누르면 창이 열린다", async ({ page, browser }) => {
  const off = await browser.newPage();
  await off.goto(env.url);
  await expect(off.locator(".dock-item").first()).toBeVisible();
  await expect(off.locator(dock)).toHaveCount(0);
  await off.close();
  const errors = await open(page, null, "/");
  await page.locator(dock).click();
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
    await expect(count(page)).toHaveText("변경 17곳");
    await expect.poll(() => topLine(page)).toBe(before);
    put("src/many.ts", many(edited));
    await expect(count(page)).toHaveText("변경 15곳");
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
  await expect(body.locator("figcaption").last()).toContainText("48×16");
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
});

test.describe("휴대폰", () => {
  test.use(phone(390));
  const compare = (page: Page) => page.locator(".git-screen[data-over]"), name = (page: Page) => compare(page).locator(".git-file-name strong"), back = (page: Page) => page.getByRole("button", { name: "뒤로가기" }).tap();

  test("목록에서 고르면 비교가 그 위에 열리고, 다음 파일로 넘긴 뒤에도 뒤로 한 번이면 보던 목록이다", async ({ page }) => {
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

  test("왼쪽 패널에서 저장소를 고르고, 오른쪽 패널에서 저장소나 파일의 정보와 보기를 다룬다", async ({ page }) => {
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
