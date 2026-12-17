import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { officeCrew, useFakeAgents } from "./chat-helpers";
import { clipboardText, env, grantClipboard } from "./web-helpers";
import { appView, fingers, goApp, left, openLeft, openMobile, openRight, overflow, phone, right, seed, watchErrors } from "./mobile-helpers";

/* 모바일의 나머지 앱: 잔디·사무실·명령·파일 탐색기·뷰어·계산기·YouTube. 본문은 데스크톱과 같은 구성 요소이므로
   손가락과 좌우 패널로 같은 일을 끝까지 할 수 있는지를 본다. 시험 이름의 머리말은 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

useFakeAgents();
test.use(phone());

const CODEX = "11111111-aaaa-4aaa-8aaa-111111111111", CLAUDE = "22222222-bbbb-4bbb-8bbb-222222222222";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const title = (page: Page) => page.locator(".m-top h1");
const fits = async (page: Page) => expect(await overflow(page)).toEqual({ page: 0, body: [] });

/** 사진으로 견줄 때만 남긴다: RELAY_SHOTS=<폴더>. */
async function shot(page: Page, name: string) {
  if (!process.env.RELAY_SHOTS) return;
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(process.env.RELAY_SHOTS, `${name}.png`) });
}

test("activity: 기록한 날을 왼쪽에서 고르고 그날의 세션을 오른쪽에서 연다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await openMobile(page); await goApp(page, "잔디", "activity");
  const app = appView(page, "activity");
  await expect(app.getByRole("region", { name: "고른 날 기록" })).toContainText("시안 제작");
  await fits(page);
  // 에이전트를 거르면 그 회사의 기록만 남는다.
  await app.getByRole("radiogroup", { name: "에이전트" }).getByRole("radio").nth(1).tap();
  await expect(app.getByRole("region", { name: "고른 날 기록" })).not.toContainText("시안 제작");
  await app.getByRole("radiogroup", { name: "에이전트" }).getByRole("radio").first().tap();
  await openLeft(page);
  const days = left(page).getByRole("list", { name: "기록한 날" });
  await expect(days.getByRole("button")).toHaveCount(1);
  await shot(page, "activity-left");
  await days.getByRole("button").first().tap(); await closed(page);
  await openRight(page);
  const today = right(page).getByRole("region", { name: "이날 기록한 세션" });
  await expect(today).toContainText("로그인 점검");
  await shot(page, "activity-right");
  await today.getByRole("button", { name: /시안 제작/ }).tap();
  await expect(appView(page, "sessions")).toBeVisible();
  await expect(appView(page, "sessions").getByRole("heading", { name: "시안 제작" })).toBeVisible();
  await page.goBack();
  await expect(app).toBeVisible();
  expect(errors).toEqual([]);
});

test("office: 사무실의 봇을 골라 대화방·채팅마다 하는 일을 보고, 두 손가락으로 넓힌다", async ({ page }) => {
  const errors = watchErrors(page);
  const crew = await officeCrew(page);
  await openMobile(page); await goApp(page, "사무실", "office");
  const app = appView(page, "office"), stage = app.locator(".office-stage"), card = app.locator(".office-card");
  await expect(app.locator(".office-stage[data-ready]")).toBeVisible();
  await fits(page);
  // 두 손가락을 벌리면 넓어지고, 「전체 보기」로 돌아온다.
  const fit = app.getByRole("button", { name: "전체 보기" });
  await expect(fit).toBeDisabled();
  const box = (await stage.boundingBox())!, cx = box.x + box.width / 2, cy = box.y + box.height / 2, hand = await fingers(page);
  await hand.down(1, { x: cx - 30, y: cy }); await hand.down(2, { x: cx + 30, y: cy });
  await hand.to({ 1: { x: cx - 110, y: cy }, 2: { x: cx + 110, y: cy } }, 6);
  await hand.up(1); await hand.up(2);
  await expect(fit).toBeEnabled();
  await fit.tap(); await expect(fit).toBeDisabled();
  // 두 손가락을 쓴 뒤에도 봇 카드가 열리지 않는다.
  await expect(card).toHaveCount(0);

  // 왼쪽 목록에는 봇마다 지금 상태와 일하는 곳이 나온다.
  await openLeft(page);
  const seats = left(page).getByRole("list", { name: "사무실의 봇" });
  await expect(seats.getByRole("button")).toHaveCount(3);
  await expect(seats.getByRole("button", { name: /개발 봇/ })).toContainText("작업 중", { timeout: 15_000 });
  await expect(seats.getByRole("button", { name: /문서 봇/ })).toContainText("쉬는 중");
  await shot(page, "office-left");
  await seats.getByRole("button", { name: /개발 봇/ }).tap(); await closed(page);
  // 고른 봇의 카드가 아래에서 올라온다. 한 봇이 두 곳에서 일해도 캐릭터는 하나다.
  await expect(card).toContainText("지금 하는 일 2곳");
  await expect(card.locator(`.office-work[data-work="room:${crew.room.id}"]`)).toContainText("운영 점검");
  await expect(card.locator(`.office-work[data-work="thread:${crew.thread.id}"]`)).toContainText("답하는 중");
  await fits(page); await shot(page, "office-card");
  await card.getByRole("button", { name: "봇 카드 닫기" }).tap(); await expect(card).toHaveCount(0);
  // 오른쪽 패널에도 같은 일이 나온다.
  await openLeft(page); await seats.getByRole("button", { name: /개발 봇/ }).tap(); await closed(page);
  await openRight(page);
  await expect(right(page).getByRole("region", { name: "지금 하는 일" }).locator(".office-work")).toHaveCount(2);
  await shot(page, "office-right");
  await page.keyboard.press("Escape"); await closed(page);

  // 다른 앱으로 가면 사무실은 쉰다.
  await goApp(page, "계산기", "calculator");
  let asked = 0;
  page.on("request", (request) => { if (/\/api\/v1\/(bots\/native|chats\/rooms)$/.test(new URL(request.url()).pathname)) asked += 1; });
  await page.waitForTimeout(4500);
  expect(asked).toBe(0);
  await crew.rest();
  expect(errors).toEqual([]);
});

test("command: 세션을 고르면 그 세션의 조회·재개 명령을 복사한다", async ({ page, context }) => {
  const errors = watchErrors(page);
  await seed(); await grantClipboard(context);
  await openMobile(page); await goApp(page, "명령", "command");
  const app = appView(page, "command");
  await openLeft(page);
  await shot(page, "command-left");
  await left(page).getByRole("list", { name: "최근 세션" }).getByRole("button", { name: /로그인 점검/ }).tap(); await closed(page);
  await expect(app).toContainText(CLAUDE);
  await fits(page); await shot(page, "command");
  await openRight(page);
  await shot(page, "command-right");
  const copies = right(page).getByRole("region", { name: "복사" });
  await copies.getByRole("button", { name: /재개/ }).first().tap();
  await expect.poll(() => clipboardText(page)).toContain(`claude --resume '${CLAUDE}'`);
  // 셸을 바꾸면 명령의 따옴표와 환경변수 꼴이 함께 바뀐다.
  const shell = right(page).getByRole("group", { name: "명령 셸" });
  await shell.getByRole("button", { name: "Bash" }).tap();
  await expect(shell.getByRole("button", { name: "Bash" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape"); await closed(page);
  // 다른 세션을 고른 뒤 뒤로 가면 앞의 세션으로 돌아온다.
  await openLeft(page);
  await left(page).getByRole("list", { name: "최근 세션" }).getByRole("button", { name: /시안 제작/ }).tap(); await closed(page);
  await expect(app).toContainText(CODEX);
  await page.goBack();
  await expect(app).toContainText(CLAUDE); await expect(app).toBeVisible();
  expect(errors).toEqual([]);
});

/** 둘러볼 폴더를 만들고 경로를 넣어 연다. 시스템 클립보드는 건드리지 않는다. */
async function openFolder(page: Page) {
  await page.route("**/api/v1/files/clipboard", (route) => route.fulfill({ json: { schemaVersion: 1, copied: route.request().postDataJSON().paths.length } }));
  const disk = path.join(realpathSync(env.dir), "둘러보기");
  mkdirSync(path.join(disk, "하위 폴더"), { recursive: true });
  writeFileSync(path.join(disk, "보고서.txt"), "첫 줄 내용\n둘째 줄\n");
  writeFileSync(path.join(disk, "그림.png"), PNG);
  writeFileSync(path.join(disk, "정리.md"), "# 정리한 글\n\n- 하나\n- 둘\n\n| 화면 | 폭 |\n|---|---|\n| 채팅 | 390 |\n");
  writeFileSync(path.join(disk, "하위 폴더", "안쪽.md"), "# 안쪽 제목\n\n- 하나\n- 둘\n");
  await openMobile(page); await goApp(page, "파일 탐색기", "files");
  const app = appView(page, "files");
  await expect(app.locator(".files-home")).toContainText("장치 및 드라이브");
  await app.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).tap();
  await app.getByRole("textbox", { name: "경로" }).fill(disk);
  await page.keyboard.press("Enter");
  await expect(row(page, "보고서.txt")).toBeVisible();
  return disk;
}
const row = (page: Page, name: string) => appView(page, "files").locator("[role=option]", { hasText: name });

test("files: 한 번 눌러 폴더에 들어가고 파일은 오른쪽에서 보며, 여러 개를 골라 다룬다", async ({ page }) => {
  const errors = watchErrors(page);
  const disk = await openFolder(page);
  await expect(title(page)).toHaveText("둘러보기");
  await fits(page); await shot(page, "files");
  await row(page, "하위 폴더").tap();
  await expect(row(page, "안쪽.md")).toBeVisible(); await expect(title(page)).toHaveText("하위 폴더");
  // 휴대폰의 뒤로 가기는 앞서 보던 폴더로, 「위로」는 상위 폴더로 간다.
  await page.goBack();
  await expect(row(page, "보고서.txt")).toBeVisible();
  await row(page, "하위 폴더").tap(); await expect(row(page, "안쪽.md")).toBeVisible();
  await appView(page, "files").getByRole("button", { name: "위로" }).tap();
  await expect(row(page, "보고서.txt")).toBeVisible();
  await openLeft(page);
  await expect(left(page).locator('.files-tree [role=treeitem][aria-selected="true"]')).toHaveAttribute("aria-label", "둘러보기", { timeout: 30_000 });
  await shot(page, "files-left");
  await page.keyboard.press("Escape"); await closed(page);

  // 파일을 누르면 오른쪽에 미리 보기와 할 수 있는 일이 나온다.
  await row(page, "보고서.txt").tap();
  await expect(right(page)).toHaveAttribute("data-open", "");
  await expect(right(page).getByRole("complementary", { name: "미리 보기" })).toContainText("첫 줄 내용");
  await shot(page, "files-right");
  await right(page).getByRole("region", { name: "할 수 있는 일" }).getByRole("button", { name: "이름 바꾸기" }).tap(); await closed(page);
  const name = appView(page, "files").locator("[role=option] input");
  await name.fill("결과 보고서.txt"); await name.press("Enter");
  await expect(row(page, "결과 보고서.txt")).toBeVisible();
  expect(readFileSync(path.join(disk, "결과 보고서.txt"), "utf8")).toContain("첫 줄 내용");

  // 길게 눌러 여러 개 고르기로 들어가면 누르는 대로 더하고 뺀다.
  const box = (await row(page, "그림.png").boundingBox())!, hand = await fingers(page);
  await hand.down(1, { x: box.x + 80, y: box.y + box.height / 2 }); await page.waitForTimeout(650); await hand.up(1);
  await page.getByRole("menuitem", { name: "여러 개 고르기" }).tap();
  await expect(appView(page, "files").locator(".files-main[data-checking]")).toBeVisible();
  await row(page, "결과 보고서.txt").tap();
  await expect(appView(page, "files").locator('[role=option][aria-selected="true"]')).toHaveCount(2);
  await closed(page); await shot(page, "files-check");
  await openRight(page);
  await expect(right(page).getByRole("heading", { name: "고른 항목 2개" })).toBeVisible();
  await page.keyboard.press("Escape"); await closed(page);
  await row(page, "결과 보고서.txt").tap();
  await expect(appView(page, "files").locator('[role=option][aria-selected="true"]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

async function visitCalculator(page: Page) {
  await goApp(page, "계산기", "calculator");
  await page.goBack();
  // 전체 앱은 임시 패널이므로 앱에서 돌아왔을 때 다시 열리지 않는다.
  await expect(page.locator(".mh-panel")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "홈 바로가기" })).toBeVisible();
  await page.goBack();
  await expect(page.locator(".mh")).toBeHidden();
}

test("viewer: 파일을 열어 고치고 저장하며, 저장하지 않은 글은 묻고 떠난다", async ({ page }) => {
  const errors = watchErrors(page);
  const disk = await openFolder(page);
  await row(page, "보고서.txt").tap();
  await right(page).getByRole("button", { name: "뷰어로 열기" }).tap();
  const app = appView(page, "viewer");
  await expect(app).toBeVisible(); await closed(page);
  await expect(title(page)).toHaveText("보고서.txt");
  await fits(page); await shot(page, "viewer");
  // 글 보기 도구는 오른쪽에 있다.
  await openRight(page);
  const size = async () => parseFloat(await app.locator(".viewer-source").evaluate((element) => getComputedStyle(element).fontSize)), small = await size();
  await right(page).getByRole("button", { name: "글자 크게" }).tap();
  await expect.poll(size).toBeGreaterThan(small);
  await right(page).getByRole("button", { name: "줄 바꿈" }).tap();
  await expect(app.locator(".viewer-source")).not.toHaveAttribute("data-wrap", "");
  await shot(page, "viewer-text");
  await page.keyboard.press("Escape"); await closed(page);
  await app.getByRole("button", { name: "편집" }).tap();
  const input = app.getByRole("textbox", { name: "내용 편집" });
  await input.fill("첫 줄 내용\n고친 줄\n");
  await app.getByRole("button", { name: "저장" }).tap();
  await expect.poll(() => readFileSync(path.join(disk, "보고서.txt"), "utf8")).toBe("첫 줄 내용\n고친 줄\n");
  // 더 고친 채 다른 파일로 가려 하면 묻고, 취소하면 적던 글이 그대로 있다.
  await input.fill("첫 줄 내용\n고친 줄\n적던 줄\n");
  await openLeft(page);
  await shot(page, "viewer-left");
  const beside = left(page).getByRole("list", { name: "같은 폴더의 글" });
  await beside.getByRole("button", { name: "정리.md" }).tap();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("보고서.txt");
  await shot(page, "viewer-ask");
  await ask.getByRole("button", { name: "취소" }).tap();
  await expect(input).toHaveValue("첫 줄 내용\n고친 줄\n적던 줄\n"); await closed(page);
  // 다른 앱에 다녀와도 적던 글이 남는다.
  await visitCalculator(page);
  await expect(input).toHaveValue("첫 줄 내용\n고친 줄\n적던 줄\n");
  await openLeft(page);
  await beside.getByRole("button", { name: "정리.md" }).tap();
  await ask.getByRole("button", { name: "버리기" }).tap();
  await expect(title(page)).toHaveText("정리.md");
  await expect(app.getByRole("heading", { name: "정리한 글" })).toBeVisible();
  await fits(page); await shot(page, "viewer-md");
  expect(readFileSync(path.join(disk, "보고서.txt"), "utf8")).toBe("첫 줄 내용\n고친 줄\n");

  // 그림은 두 손가락으로 넓힌다.
  await openLeft(page); await left(page).getByRole("button", { name: "파일 탐색기 열기" }).tap();
  await row(page, "그림.png").tap();
  await right(page).getByRole("button", { name: "뷰어로 열기" }).tap();
  await expect(title(page)).toHaveText("그림.png"); await closed(page);
  const image = app.locator("img").first(), width = async () => (await image.boundingBox())!.width;
  await expect(image).toBeVisible();
  const before = await width(), box = (await app.locator(".viewer-stage").boundingBox())!, cx = box.x + box.width / 2, cy = box.y + box.height / 2, hand = await fingers(page);
  await hand.down(1, { x: cx - 30, y: cy }); await hand.down(2, { x: cx + 30, y: cy });
  await hand.to({ 1: { x: cx - 120, y: cy }, 2: { x: cx + 120, y: cy } }, 6);
  await hand.up(1); await hand.up(2);
  await expect.poll(width).toBeGreaterThan(before * 2);
  await shot(page, "viewer-image");
  await openRight(page);
  await expect(right(page).getByRole("region", { name: "정보" })).toContainText("그림");
  await shot(page, "viewer-right");
  expect(errors).toEqual([]);
});

test("calculator: 손가락으로 계산하고 왼쪽 기록에서 결과를 다시 쓴다", async ({ page, context }) => {
  const errors = watchErrors(page);
  await grantClipboard(context);
  await openMobile(page); await goApp(page, "계산기", "calculator");
  const app = appView(page, "calculator"), tap = async (...names: string[]) => { for (const name of names) await app.getByRole("button", { name, exact: true }).tap(); };
  await tap("1", "2", "곱하기", "3", "계산");
  await expect(app.locator(".calc-main")).toContainText("36");
  await fits(page); await shot(page, "calculator");
  await tap("7", "더하기");
  await openLeft(page);
  await shot(page, "calculator-left");
  await left(page).locator(".calc-history").getByText("12 × 3").tap(); await closed(page);
  await tap("계산");
  await expect(app.locator(".calc-main")).toContainText("43");
  await openRight(page);
  await shot(page, "calculator-right");
  await right(page).getByRole("button", { name: "식과 결과 복사" }).tap();
  await expect.poll(() => clipboardText(page)).toMatch(/7 \+ 36.*= 43$/);
  expect(errors).toEqual([]);
});

test("youtube: 주소를 넣어 재생하고 왼쪽에서 다시 열며, 들어가자마자 자판이 올라오지 않는다", async ({ page }) => {
  const errors = watchErrors(page);
  await page.route(/https:\/\/(www\.)?(youtube(-nocookie)?\.com|i\.ytimg\.com)\//, (route) => {
    const url = route.request().url();
    if (url.includes("/oembed?")) return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ title: url.includes("aqz") ? "두 번째 영상" : "첫 번째 영상" }) });
    if (url.includes("i.ytimg.com")) return route.fulfill({ status: 200, contentType: "image/png", body: PNG });
    return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<!doctype html><title>player stub</title><body>player</body>" });
  });
  await openMobile(page); await goApp(page, "YouTube", "youtube");
  const app = appView(page, "youtube"), address = app.getByLabel("주소", { exact: true }), frame = app.locator(".browser-frame");
  await expect(app.locator(".start-page")).toBeVisible(); await expect(address).not.toBeFocused();
  await address.fill("youtu.be/dQw4w9WgXcQ"); await address.press("Enter");
  await expect(frame).toHaveAttribute("src", /v=dQw4w9WgXcQ/); await expect(title(page)).toHaveText("첫 번째 영상");
  await fits(page); await shot(page, "youtube");
  await address.fill("youtu.be/aqz-KE-bpKQ"); await address.press("Enter");
  await expect(title(page)).toHaveText("두 번째 영상");
  await openLeft(page);
  const recent = left(page).getByRole("list", { name: "최근 본 항목" });
  await expect(recent.getByRole("button", { name: "두 번째 영상" })).toHaveAttribute("aria-current", "true");
  await shot(page, "youtube-left");
  await recent.getByRole("button", { name: "첫 번째 영상" }).tap(); await closed(page);
  await expect(frame).toHaveAttribute("src", /v=dQw4w9WgXcQ/);
  // 다른 앱에 다녀와도 같은 재생 창이 남는다.
  await frame.evaluate((element) => { (element as HTMLElement & { mark?: boolean }).mark = true; });
  await visitCalculator(page);
  expect(await frame.evaluate((element) => (element as HTMLElement & { mark?: boolean }).mark)).toBe(true);
  await openRight(page);
  await shot(page, "youtube-right");
  await right(page).getByRole("button", { name: "시작 페이지로" }).tap(); await closed(page);
  await expect(app.locator(".start-page")).toBeVisible(); await expect(title(page)).toHaveText("YouTube");
  expect(errors).toEqual([]);
});
