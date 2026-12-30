import { expect, test, type Page } from "@playwright/test";
import { withdraw } from "../src/release/manifest";
import { api, finished, prepare, useFakeAgents } from "./chat-helpers";
import { openMobile, overflow, phone, seedChat } from "./mobile-helpers";
import { announced, INSTALLED, key, lookAgain, notice, NOTES, release, releaseSite, site } from "./update-helpers";
import { at, seal, testKey } from "./release-fixture";
import { env, launch, ready, record, shot, stop } from "./web-helpers";

/* 새 운영 버전 알림과 설정의 버전 항목. 공개 목록은 시험 서버가 내주고, 깔린 버전은 환경 변수로 정한다. */

useFakeAgents({ prepare: releaseSite });

const settings = (page: Page) => page.locator("#update-settings");
test("Windows 설정에서 확인은 설치하지 않고 업데이트를 누른 릴리스만 재시도한다", async ({ page }) => {
  const calls: string[] = [];
  await page.addInitScript(() => {
    window.relayCancelUpdate = async () => { window.dispatchEvent(new Event("test-cancel")); };
  });
  const direct: unknown[] = [];
  await page.exposeFunction("relayInstallUpdate", (release: string, manual: unknown) => {
    calls.push(release); direct.push(manual);
    if (calls.length === 1) throw new Error("busy");
    return new Promise<void>(() => {});
  });
  await ready(page);
  await page.locator('.dock-item[aria-label="설정"]').click();
  const panel = settings(page), button = panel.locator("#update-install");
  await expect(panel.locator("#update-state")).toHaveText("최신 버전입니다");
  release("2.12.0");
  await panel.locator("#update-check").click();
  await expect(button).toHaveText("업데이트");
  await expect(button).toBeEnabled();
  expect(calls).toEqual([]);
  await shot(panel, "windows-update");
  await button.click();
  await expect(panel.locator("#update-state")).toHaveText("업데이트 대기 중");
  await expect(panel.locator("#update-auto")).not.toBeChecked();
  await panel.getByRole("button", { name: "대기 취소" }).click();
  await expect(button).toHaveText("업데이트");
  await button.click();
  await expect(button).toBeDisabled();
  await expect(panel.locator("#update-state")).toContainText("설치 파일");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("relay:update-progress", { detail: 52 })));
  await expect(panel.locator("#update-state")).toContainText("52%");
  await panel.locator("#update-cancel").click();
  await expect(panel.locator("#update-state")).toContainText("취소");
  expect(calls).toEqual(["r-2.12.0", "r-2.12.0"]);
  expect(direct).toEqual([true, true]);
});
test("직접 누른 업데이트는 봇이 답하는 중에도 바로 시작하고, 자동 업데이트는 그 봇을 기다린다", async ({ page }) => {
  const calls: unknown[] = [];
  await page.exposeFunction("relayInstallUpdate", (release: string, manual: unknown) => {
    calls.push([release, manual]);
    // 첫 번째는 앱이 끊기는 일 때문에 미룬 것으로 답한다. 그 뒤로는 봇이 돌고 있어도 다시 시도한다.
    if (calls.length === 1) throw new Error("busy");
    return new Promise<void>(() => {});
  });
  const { id, chat, input } = await prepare(page);
  await input.fill("오래 걸리는 일 #slow");
  await input.press("Enter");
  await expect(chat.locator(".chat-pending")).toContainText("Read", { timeout: 20_000 });
  await page.locator('.dock-item[aria-label="설정"]').click();
  const panel = settings(page), note = panel.locator("#update-auto-note");
  await panel.locator('label[for="update-auto"]').click();
  release("2.12.0");
  await panel.locator("#update-check").click();
  await expect(note).toContainText("봇이 작업을 마칠 때까지", { timeout: 12_000 });
  expect(calls).toEqual([]);
  await shot(panel, "manual-while-working");
  await panel.locator("#update-install").click();
  await expect.poll(() => calls.length).toBe(1);
  await expect(panel.locator("#update-state")).toHaveText("업데이트 대기 중");
  await expect.poll(() => calls.length, { timeout: 40_000 }).toBe(2);
  await expect(panel.locator("#update-state")).toContainText("설치 파일");
  expect(calls).toEqual([["r-2.12.0", true], ["r-2.12.0", true]]);
  const health = await page.request.get(env.url + "/api/v1/health");
  expect([health.headers()["relay-activity"], health.headers()["relay-restart"]]).toEqual(["busy", "safe"]);
  await api("/api/v1/chats/" + id + "/stop", {});
});
test("Windows 자동 업데이트는 봇이 멈추고 전송이 끝난 뒤에만 실행하고 취소한 버전을 다시 받지 않는다", async ({ page }) => {
  const calls: string[] = [];
  await page.exposeFunction("relayInstallUpdate", (release: string) => {
    calls.push(release);
    throw new Error("cancelled");
  });
  const { id, chat, input } = await prepare(page);
  await input.fill("오래 걸리는 일 #slow");
  await input.press("Enter");
  await expect(chat.locator(".chat-pending")).toContainText("Read", { timeout: 20_000 });
  await page.locator('.dock-item[aria-label="설정"]').click();
  const panel = settings(page), toggle = panel.getByRole("switch", { name: "이 PC에서 자동 업데이트" });
  await expect(toggle).not.toBeChecked();
  await panel.locator('label[for="update-auto"]').click();
  await expect(toggle).toBeChecked();
  release("2.12.0");
  await panel.locator("#update-check").click();
  const state = panel.locator("#update-auto-note");
  await expect(state).toContainText("봇이 작업을 마칠 때까지", { timeout: 12_000 });
  await shot(panel, "automatic");
  let pending = 1;
  await page.route("**/api/v1/health", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), remote: { reachable: true, outbox: { pending, failed: 0 } } } });
  });
  await api("/api/v1/chats/" + id + "/stop", {});
  await finished(page, id);
  await expect(state).toContainText("전송이 끝나면", { timeout: 15_000 });
  expect(calls).toEqual([]);
  pending = 0;
  await expect(state).toContainText("15초", { timeout: 12_000 });
  await expect(state).toContainText("이번 버전", { timeout: 28_000 });
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  if (!await panel.isVisible()) await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(toggle).toBeChecked();
  await expect(state).toContainText("이번 버전");
  expect(calls).toEqual(["r-2.12.0"]);
});

test("Windows 자동 업데이트는 별도 설정 창을 닫아도 계속하고 설치 직전 새 작업이 시작되면 다시 기다린다", async ({ page, context }) => {
  const calls: string[] = [];
  await page.exposeFunction("relayInstallUpdate", (release: string) => {
    calls.push(release);
    if (calls.length === 1) throw new Error("busy");
    return new Promise<void>(() => {});
  });
  await ready(page);
  const other = await context.newPage();
  await other.exposeFunction("relayInstallUpdate", () => { calls.push("unexpected popout install"); });
  await other.goto(env.url + "/?window=settings");
  const panel = settings(other);
  await panel.locator('label[for="update-auto"]').click();
  release("2.12.0");
  await lookAgain(page);
  // 별도 창에서 저장하지 않은 입력을 보호한다. 열린 대화상자는 초점이 빠져도 유지된다.
  await other.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div role="dialog"><textarea>작성 중</textarea></div>'));
  await expect(panel.locator("#update-auto-note")).toContainText("열린 창", { timeout: 16_000 });
  expect(calls).toEqual([]);
  await other.close();
  await expect.poll(() => calls.length, { timeout: 48_000 }).toBe(1);
  await expect.poll(() => calls.length, { timeout: 32_000 }).toBe(2);
  await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(settings(page).locator("#update-install")).toBeDisabled();
  expect(calls).toEqual(["r-2.12.0", "r-2.12.0"]);
});

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const bottomOf = (page: Page) => notice(page).evaluate((element) => window.innerHeight - element.getBoundingClientRect().bottom);
/** 창이 가려지거나(트레이, 최소화) 다시 보인 것처럼 알린다. */
const hide = (page: Page, hidden: boolean) => page.evaluate((hidden) => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);

test("알림은 왼쪽 아래에 뜨고 한글 조합과 초점을 뺏지 않으며, 설정 열기는 버전 항목으로 보낼 뿐 설치하지 않는다", async ({ page }) => {
  record("update-1", "업데이트 확인");
  // 독바와 겹치지 않는 너비. 겹칠 때는 아래 시험에서 본다.
  await page.setViewportSize({ width: 1920, height: 1000 });
  await ready(page);
  const search = page.locator("#search"), cdp = await page.context().newCDPSession(page);
  await search.focus();
  await cdp.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
  release("2.12.0");
  await lookAgain(page);
  await announced(page, "2.12.0");
  // 조합하던 글자는 그대로 이어지고 초점도 그대로다.
  await expect(search).toBeFocused();
  await cdp.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "한" });
  await page.keyboard.insertText("글");
  await expect(search).toHaveValue("한글");

  await expect(notice(page)).toContainText("Relay 새 버전이 나왔습니다");
  await expect(notice(page)).toContainText("지금은 기존 버전으로 계속 쓸 수 있어요.");
  await expect(notice(page).getByRole("button")).toHaveText(["설정 열기", ""]);
  await expect(page.locator("#update-announce")).toHaveText("Relay 새 버전이 나왔습니다. 2.11.1에서 2.12.0으로 바꿀 수 있습니다. 자세한 내용은 설정에 있습니다.");
  const place = await box(page, "#update-notice");
  expect(Math.round(place.x)).toBe(16);
  expect(Math.round(await bottomOf(page))).toBe(16);
  // 화면을 막지 않고, 스스로 사라지지 않는다.
  await expect(page.locator("[role=dialog], [role=alertdialog]")).toHaveCount(0);
  await notice(page).locator("strong").click();
  await expect(search).toBeFocused();
  await shot(page, "notice-dark");
  const theme = (name: string) => page.evaluate((name) => { document.documentElement.classList.toggle("dark", name === "dark"); document.documentElement.classList.toggle("light", name === "light"); }, name);
  await theme("light");  await shot(page, "notice-light"); await theme("dark");
  await page.waitForTimeout(8000);
  await expect(notice(page)).toBeVisible();

  const asked: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST") asked.push(`${new URL(request.url()).pathname} ${request.postData() ?? ""}`); });
  await notice(page).getByRole("button", { name: "설정 열기" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(settings(page)).toBeFocused();
  await expect(settings(page)).toBeInViewport();
  await expect(settings(page).locator("#update-current")).toHaveText(`RELAY v${INSTALLED}`);
  await expect(settings(page).locator("#update-new")).toHaveText("새 버전 2.12.0");
  await expect(settings(page).locator("#update-state")).toHaveText("새 버전이 나왔습니다");
  for (const note of NOTES) await expect(settings(page)).toContainText(note);
  await shot(page, "settings-dark");
  await theme("light");  await shot(page, "settings-light");
  expect(asked.filter((line) => /install|apply|start/.test(line))).toEqual([]);
});

test("닫은 릴리스는 다시 켜도 알리지 않고 설정에는 남으며, 더 새 버전은 다시 알린다", async ({ page }) => {
  release("2.12.0");
  await ready(page); await lookAgain(page); await announced(page, "2.12.0");
  await notice(page).getByRole("button", { name: "알림 닫기" }).click();
  await expect(notice(page)).toHaveCount(0);
  await stop(); await launch();
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await lookAgain(page); await page.waitForTimeout(6000);
  await expect(notice(page)).toHaveCount(0);
  await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(settings(page).locator("#update-new")).toHaveText("새 버전 2.12.0");
  // 긴급 패치는 더 높은 버전이므로 닫은 기록과 상관없이 까닭과 함께 알린다.
  release("2.12.1", "저장한 메모가 사라질 수 있던 오류를 고쳤습니다.");
  await lookAgain(page); await announced(page, "2.12.1");
  await expect(notice(page)).toContainText("긴급 수정 버전 2.12.1이 나왔습니다");
  await expect(notice(page)).toContainText("저장한 메모가 사라질 수 있던 오류를 고쳤습니다.");
  await shot(page, "notice-hotfix");
});

test("자동 확인 간격은 기본 5분이고, 고른 간격은 다른 창과 다시 켠 뒤에도 남는다", async ({ page, context }) => {
  await ready(page);
  await page.locator('.dock-item[aria-label="설정"]').click();
  const every = settings(page).locator("#update-every");
  await expect(every).toHaveText("5분");
  await expect(settings(page)).toContainText("켜져 있는 동안 5분마다 다시 봅니다");
  await every.click();
  await expect(page.getByRole("option")).toHaveText(["5분", "10분", "15분", "30분", "1시간"]);
  await page.getByRole("option", { name: "1시간" }).click();
  await expect(every).toHaveText("1시간");
  await expect(settings(page)).toContainText("켜져 있는 동안 1시간마다 다시 봅니다");
  await shot(settings(page), "every");
  const other = await context.newPage();
  await other.goto(`${env.url}/?window=settings`);
  await expect(settings(other).locator("#update-every")).toHaveText("1시간");
  await other.close();
  await stop(); await launch();
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  if (!await every.isVisible()) await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(every).toHaveText("1시간");
  // 저장하지 못하면 쓰던 간격으로 되돌리고 알린다.
  await page.route("**/api/v1/update", (route) => (route.request().postDataJSON()?.action === "every" ? route.fulfill({ status: 500, json: { error: { message: "저장 실패" } } }) : route.continue()));
  await every.click(); await page.getByRole("option", { name: "10분" }).click();
  await expect(settings(page).getByRole("alert")).toHaveText("자동 확인 간격을 저장하지 못했습니다. 다시 골라 주세요.");
  await expect(every).toHaveText("1시간");
});

test("시험용 목록, 서명이 틀린 목록, 철회한 버전, 이미 설치한 버전은 알리지 않고 확인 실패는 다시 눌러 볼 수 있다", async ({ page }) => {
  await ready(page);
  await page.locator('.dock-item[aria-label="설정"]').click();
  const state = settings(page).locator("#update-state"), check = settings(page).locator("#update-check");
  await expect(state).toHaveText("최신 버전입니다");
  const same = site.index!;
  const press = async () => { await check.click(); await expect(check).toBeEnabled(); };
  release("2.12.0"); const next = site.index!;
  site.raw = seal({ ...next, environment: "staging" as "production" }, key);
  await press(); await expect(settings(page)).toContainText("운영용 목록이 아닙니다.");
  await expect(state).toHaveText("버전을 확인할 수 없습니다");
  site.raw = seal(next, { ...testKey(), id: key.id });
  await press(); await expect(settings(page)).toContainText("운영 목록의 서명이 맞지 않습니다.");
  site.raw = null; site.index = null;
  await press(); await expect(settings(page)).toContainText("공개 목록을 받지 못했습니다.");
  await expect(check).toHaveText("다시 확인");
  await shot(page, "settings-problem");
  expect(await settings(page).textContent()).not.toContain("127.0.0.1");
  // 철회한 릴리스만 있으면 앞 릴리스가 지금 운영이고, 이미 깔려 있다.
  site.index = withdraw(next, "r-2.12.0", "오류", at);
  await press(); await expect(state).toHaveText("최신 버전입니다");
  await expect(settings(page).locator("#update-new")).toHaveCount(0);
  site.index = same;
  await press(); await expect(settings(page)).toContainText("이미 본 것보다 오래된 운영 목록입니다.");
  await page.waitForTimeout(6000);
  await expect(notice(page)).toHaveCount(0);
  // 확인이 되지 않아도 화면은 그대로 쓴다.
  await expect(page.locator("#connection-state")).toContainText("연결됨");
});

test("여러 창에서는 하나만 보이고, 통합 창이 가려지면 가장 최근에 쓴 앱 창이 이어받는다", async ({ page, context }) => {
  await ready(page);
  const open = async (app: string) => { const other = await context.newPage(); await other.goto(`${env.url}/?window=${app}`); await expect(other.locator(".window")).toBeVisible(); return other; };
  const memo = await open("notes"), tasks = await open("tasks");
  release("2.12.0");
  await page.bringToFront(); await lookAgain(page); await announced(page, "2.12.0");
  const pages = [page, memo, tasks], count = async () => (await Promise.all(pages.map((one) => notice(one).count()))).reduce((sum, one) => sum + one, 0);
  expect(await count()).toBe(1);
  await hide(page, true); await memo.evaluate(() => window.dispatchEvent(new Event("focus"))); await tasks.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(notice(tasks)).toBeVisible({ timeout: 15_000 });
  await expect(notice(page)).toHaveCount(0);
  expect(await count()).toBe(1);
  // 옮겨 온 창에서는 화면 읽기 도구에 다시 읽어 주지 않는다.
  await expect(tasks.locator("#update-announce")).toHaveText("");
  await hide(page, false); await announced(page, "2.12.0");
  await expect(notice(tasks)).toHaveCount(0);
  // 모두 가려지면 어디에도 띄우지 않고 기다린다.
  for (const one of pages) await hide(one, true);
  await expect.poll(count, { timeout: 15_000 }).toBe(0);
});

test("좁은 창에서는 독바 위로, 채팅을 크게 열면 입력창 위로 올라간다", async ({ page }) => {
  release("2.12.0");
  await page.setViewportSize({ width: 760, height: 720 });
  await ready(page); await lookAgain(page); await announced(page, "2.12.0");
  const clear = async (selector: string) => { const mine = await box(page, "#update-notice"), other = await box(page, selector); return mine.y + mine.height <= other.y || mine.x >= other.x + other.width || mine.x + mine.width <= other.x || mine.y >= other.y + other.height; };
  await expect.poll(() => clear(".dock-bar")).toBe(true);
  expect(await bottomOf(page)).toBeGreaterThan(16);
  await shot(page, "notice-above-dock");
  const { id } = await seedChat(page);
  await page.evaluate((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await page.goto(`${env.url}/?window=chat`);
  await announced(page, "2.12.0");
  await expect(page.locator(".chat-composer")).toBeVisible();
  await expect.poll(() => clear(".chat-composer")).toBe(true);
  await shot(page, "notice-above-composer");
});

test.describe("휴대폰", () => {
  test.use(phone());
  test("입력창과 하단 막대를 가리지 않고, 설정 열기는 연결과 저장소의 버전 항목으로 간다", async ({ page }) => {
    release("2.12.0");
    const { id } = await seedChat(page);
    await page.addInitScript((thread) => { if (!localStorage.getItem("relay-chat-v1")) localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })); }, id);
    await openMobile(page); await lookAgain(page); await announced(page, "2.12.0");
    const composer = async () => { const mine = await box(page, "#update-notice"), other = await box(page, ".chat-composer"); return mine.y + mine.height <= other.y; };
    await expect.poll(composer).toBe(true);
    expect((await box(page, "#update-notice")).x).toBeGreaterThanOrEqual(16);
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await shot(page, "phone-chat");
    await notice(page).getByRole("button", { name: "설정 열기" }).tap();
    await expect(settings(page)).toBeInViewport();
    await expect(settings(page).locator("#update-new")).toHaveText("새 버전 2.12.0");
    await expect(settings(page).locator("#update-every")).toHaveText("5분");
    await shot(page, "phone-settings");
  });
});
