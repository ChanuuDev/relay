import { devices, expect, test, type Page } from "@playwright/test";
import { api, finished, shot, useFakeAgents } from "./chat-helpers";
import { appView, goApp, left, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, watchErrors } from "./mobile-helpers";
import { env, launch, stop } from "./web-helpers";

/* 휴대폰 홈 화면 설치와 전체화면, 앱을 떠났다 돌아왔을 때의 초안 보호(설계 6.1절). 실제 설치 창과 OS 표시줄은 헤드리스에서 볼 수 없어
   브라우저가 주는 신호(beforeinstallprompt·display-mode)를 흉내 낸다. 실기기 확인은 따로 한다. */

useFakeAgents();
test.use({ ...phone(), userAgent: devices["Pixel 7"].userAgent });

const prompted = (page: Page) => page.evaluate(() => (window as unknown as { prompted?: number }).prompted ?? 0);
const offer = (page: Page, outcome: "accepted" | "dismissed") => page.evaluate((outcome) => {
  const counter = window as unknown as { prompted?: number };
  window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: async () => { counter.prompted = (counter.prompted ?? 0) + 1; }, userChoice: Promise.resolve({ outcome }),
  }));
}, outcome);
/** 이 화면이 설치한 앱 창에서 열린 것처럼 보이게 한다. */
const runAs = (page: Page, mode: "standalone" | "fullscreen") => page.addInitScript((mode) => {
  const original = window.matchMedia.bind(window);
  window.matchMedia = (query: string) => (query !== `(display-mode: ${mode})` ? original(query)
    : Object.assign(new EventTarget(), { matches: true, media: query, onchange: null, addListener() {}, removeListener() {} }) as unknown as MediaQueryList);
}, mode);
const openDisplay = async (page: Page) => { await goApp(page, "설정", "settings"); await openLeft(page); await left(page).getByRole("button", { name: /^앱 설치 및 표시/ }).tap(); await expect(appView(page, "settings").locator("#app-settings")).toBeVisible(); };
const draft = (page: Page) => appView(page, "chat").getByLabel("보낼 말");
/** 이 대화를 보던 채로 연다. */
const reading = (page: Page, id: string) => page.addInitScript((thread) => { if (!localStorage.getItem("relay-chat-v1")) localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })); }, id);
/** 새로 고치면 사라지는 표시. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { alive?: boolean }).alive = true; });
const alive = (page: Page) => page.evaluate(() => Boolean((window as unknown as { alive?: boolean }).alive)).catch(() => false);
/** 서버가 새 빌드로 다시 뜬 것처럼 알린다. */
async function rebuild(page: Page) {
  const state = { build: null as string | null };
  await page.route("**/api/v1/health", async (route) => {
    const response = await route.fetch(), body = await response.json();
    await route.fulfill({ response, json: state.build ? { ...body, build: state.build } : body });
  });
  return state;
}

test("install: 전체화면 매니페스트는 설치 안내 페이지에만 있고, 앱은 하나다", async ({ page, context }) => {
  const errors = watchErrors(page), cdp = await context.newCDPSession(page);
  await page.goto(`${env.url}/mobile/install`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const phoneManifest = await cdp.send("Page.getAppManifest"), installed = JSON.parse(phoneManifest.data!);
  expect(phoneManifest.url).toBe(`${env.url}/mobile.webmanifest`);
  expect(phoneManifest.errors).toEqual([]);
  expect(await cdp.send("Page.getInstallabilityErrors")).toEqual({ installabilityErrors: [] });
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  // 휴대폰 매니페스트의 아이콘은 모바일 전용(B4 Azure)뿐이고, 설치 안내의 Apple 아이콘도 모바일 전용이다.
  expect((installed.icons as { src: string; purpose: string }[]).map((icon) => `${icon.purpose} ${icon.src}`)).toEqual(["any /icons/mobile/app-192.png", "any /icons/mobile/app-512.png", "maskable /icons/mobile/maskable-192.png", "maskable /icons/mobile/maskable-512.png"]);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/icons/mobile/apple-touch-180.png");
  // 설치 안내 위쪽은 04 아이콘 조합형이다. 폭 144px에 원본 비율이고 그림자를 더하지 않으며, 제목과 겹쳐 읽히지 않게 화면 읽기 도구에서 숨긴다.
  const logo = page.locator(".m-install-hero svg.b4-combo");
  await expect(logo).toHaveAttribute("aria-hidden", "true");
  expect(await logo.evaluate((svg) => { const rect = svg.getBoundingClientRect(), style = getComputedStyle(svg); return [Math.round(rect.width), Math.round(rect.height), style.filter, style.stroke]; })).toEqual([144, 44, "none", "none"]);
  await expect(page.locator(".m-install-hero img")).toHaveCount(0);
  const icons = await page.evaluate(() => Promise.all(["mobile/maskable-192", "mobile/maskable-512", "mobile/apple-touch-180"].map(async (name) => {
    const bitmap = await createImageBitmap(await (await fetch(`/icons/${name}.png`)).blob()), canvas = new OffscreenCanvas(bitmap.width, bitmap.height), pen = canvas.getContext("2d")!;
    pen.drawImage(bitmap, 0, 0);
    // 네 모서리까지 칠해야 기기가 어떤 모양으로 잘라도 빈 곳이 보이지 않는다.
    return `${bitmap.width}:${pen.getImageData(0, 0, 1, 1).data[3]}`;
  })));
  expect(icons).toEqual(["192:255", "512:255", "180:255"]);
  // 평소 화면은 데스크톱과 같은 매니페스트를 쓴다. 식별자와 시작 주소가 같아 두 번째 앱이 생기지 않는다.
  await openMobile(page);
  const common = JSON.parse((await cdp.send("Page.getAppManifest")).data!);
  expect([common.display, installed.display]).toEqual(["standalone", "standalone"]);
  for (const key of ["id", "start_url", "scope", "short_name"]) expect(installed[key]).toBe(common[key]);
  expect(installed.display_override).toBeUndefined();
  expect(await prompted(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("install: 설정에서 들어가 단추를 누를 때만 설치 창을 띄우고, 취소해도 하던 일로 돌아간다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page);
  await openDisplay(page);
  const app = appView(page, "settings").locator("#app-settings");
  await expect(app).toContainText("브라우저에서 실행 중");
  await app.getByRole("button", { name: /^앱 설치/ }).tap();
  await expect(page).toHaveURL(/\/mobile\/install$/);
  // 제안이 오기 전에는 브라우저 메뉴로 설치하는 길을 보인다.
  const main = page.getByRole("main"), run = page.getByRole("button", { name: "앱 설치" });
  await expect(main).toHaveAttribute("data-state", "android");
  await expect(run).toBeHidden();
  await offer(page, "dismissed");
  await expect(main).toHaveAttribute("data-state", "ready");
  expect(await prompted(page)).toBe(0);
  await run.tap();
  await expect(page.locator("#install-note")).toHaveText("설치하지 않았습니다. 언제든 다시 할 수 있습니다.");
  await expect(main).toHaveAttribute("data-state", "android");
  expect(await prompted(page)).toBe(1);
  // 다시 제안이 오면 다시 할 수 있다.
  await offer(page, "accepted");
  await run.tap();
  await expect(main).toHaveAttribute("data-state", "done");
  expect(await prompted(page)).toBe(2);
  await page.locator(".m-install-back").tap();
  await expect(page).toHaveURL(`${env.url}/`);
  await expect(appView(page, "settings")).toBeVisible();
  // 기기의 뒤로 가기로 돌아와도 같고, 주소로 새로 들어오면 홈이다.
  await page.goto(`${env.url}/mobile/install`);
  await page.goBack();
  await expect(appView(page, "settings")).toBeVisible();
  await page.goto(env.url);
  await expect(page.locator(".mh")).toBeVisible();
  expect(errors).toEqual([]);
});

test("install: 기기마다 맞는 안내를 보이고 320~430px과 가로에서 넘치지 않는다", async ({ browser }) => {
  const ios = devices["iPhone 14"].userAgent, android = devices["Pixel 7"].userAgent;
  for (const [state, userAgent, width, height] of [["ios", ios, 320, 640], ["ios", ios, 844, 390], ["android", android, 360, 740], ["inapp", `${android} KAKAOTALK`, 430, 932], ["desktop", devices["Desktop Chrome"].userAgent, 390, 844]] as const) {
    const context = await browser.newContext({ ...phone(width, height), userAgent }), page = await context.newPage(), errors = watchErrors(page);
    await page.goto(`${env.url}/mobile/install`);
    await expect(page.getByRole("main")).toHaveAttribute("data-state", state);
    await expect(page.locator(".m-install-card:visible")).toHaveCount(1);
    await expect(page.locator("#install-mode")).toHaveText("브라우저에서 실행 중");
    expect(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.querySelector("main")!.scrollWidth - innerWidth])).toEqual([0, 0]);
    // 화면이 낮아도 끝까지 내려 돌아가는 길에 닿는다.
    const back = page.locator(".m-install-back");
    await back.scrollIntoViewIfNeeded();
    await expect(back).toBeInViewport();
    await expect(page.locator("#install-copy")).toBeVisible({ visible: state === "inapp" });
    expect(errors).toEqual([]);
    await context.close();
  }
  // 로고의 아이콘은 늘 코발트 바탕이고, 글자는 밝은 화면에서 코발트, 어두운 화면에서 흰색이다.
  const context = await browser.newContext({ ...phone(375, 812), userAgent: android }), page = await context.newPage();
  for (const [theme, word] of [["light", "rgb(20, 62, 215)"], ["dark", "rgb(255, 255, 255)"]] as const) {
    await page.goto(`${env.url}/mobile/install`);
    await page.evaluate((value) => localStorage.setItem("relay-theme", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    expect(await page.locator(".m-install-hero svg.b4-combo").evaluate((svg) => [getComputedStyle(svg.querySelector("rect")!).fill, ...new Set(Array.from(svg.querySelectorAll(".b4-word"), (path) => getComputedStyle(path).fill))])).toEqual(["rgb(20, 62, 215)", word]);
    await shot(page, `brand-install-${theme}`);
  }
  await context.close();
  // 일반 주소를 바로 홈 화면에 추가하는 iPhone에도 모바일 아이콘을 잇고, 데스크톱 화면의 링크는 그대로 둔다.
  for (const [userAgent, href] of [[ios, "/icons/mobile/apple-touch-180.png"], [devices["Desktop Chrome"].userAgent, "/icons/apple-touch-180.png"]] as const) {
    const plain = await browser.newContext({ ...phone(390, 844), userAgent }), home = await plain.newPage();
    await home.goto(env.url);
    await expect(home.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", href);
    await plain.close();
  }
});

for (const [mode, text] of [["standalone", "독립 창에서 실행 중"], ["fullscreen", "전체화면으로 실행 중"]] as const) {
  test(`install: 설치한 앱(${mode})에서는 설치 단추 대신 실행 상태를 보인다`, async ({ page }) => {
    await runAs(page, mode);
    await openMobile(page);
    await openDisplay(page);
    const app = appView(page, "settings").locator("#app-settings");
    await expect(app).toContainText(text);
    await expect(app.getByRole("button", { name: /^앱 설치/ })).toHaveCount(0);
    // 매니페스트로 시작한 전체화면은 화면이 끌 수 없으므로 듣지 않는 단추를 두지 않는다.
    await expect(app.getByRole("button", { name: /전체화면/ })).toHaveCount(mode === "standalone" ? 1 : 0);
    await page.goto(`${env.url}/mobile/install`);
    await expect(page.getByRole("main")).toHaveAttribute("data-state", "app");
    await expect(page.locator("#install-mode")).toHaveText(text);
  });
}

test("fullscreen: 설정과 설계도 도구에서 켜고 끄며, 켰다고 설치로 보지 않고, 못 켜면 알린다", async ({ page }) => {
  await seed();
  await openMobile(page);
  await openDisplay(page);
  const app = appView(page, "settings").locator("#app-settings"), full = () => page.evaluate(() => document.fullscreenElement === document.documentElement);
  await app.getByRole("button", { name: /^전체화면 보기/ }).tap();
  await expect.poll(full).toBe(true);
  await expect(app).toContainText("브라우저에서 실행 중");
  await expect(app.getByRole("button", { name: /^앱 설치/ })).toBeVisible();
  // 문서 전체를 키우므로 패널도 그 안에서 열린다. 앱을 옮겨도 풀리지 않는다.
  await goApp(page, "블루프린트", "blueprint");
  await expect.poll(full).toBe(true);
  await openRight(page);
  await right(page).getByRole("button", { name: /^전체화면 종료/ }).tap();
  await expect.poll(full).toBe(false);
  await page.evaluate(() => { Element.prototype.requestFullscreen = () => Promise.reject(new TypeError("denied")); });
  await right(page).getByRole("button", { name: /^전체화면 보기/ }).tap();
  await expect(page.getByRole("status").filter({ hasText: "전체화면을 켤 수 없습니다" })).toBeVisible();
  await expect(appView(page, "blueprint")).toBeVisible();
});

test("resume: 화면이 버려졌다 다시 열려도 쓰던 글과 첨부가 남고, 보내면 사라진다", async ({ page }) => {
  await seed();
  const { id } = await seedChat(page);
  await reading(page, id);
  await openMobile(page);
  const chat = appView(page, "chat"), chips = chat.locator(".chat-composer .chat-chip:not([data-kind=pending])"), mine = chat.locator('.chat-msg[data-role="user"]');
  await expect(mine).toHaveCount(1);
  await draft(page).tap(); await draft(page).fill("설치한 앱에서 `초안`을 쓴다");
  await chat.locator('input[type="file"]').setInputFiles({ name: "기록.txt", mimeType: "text/plain", buffer: Buffer.from("첨부 내용") });
  await expect(chips).toContainText("기록.txt");
  await page.reload();
  await expect(draft(page)).toHaveText("설치한 앱에서 `초안`을 쓴다");
  await expect(chips).toContainText("기록.txt");
  // 저장하는 것은 글과 파일 경로뿐이고, 파일 내용은 담지 않는다.
  const saved = await page.evaluate(() => localStorage.getItem("relay-chat-drafts-v1")!);
  expect(Object.keys(JSON.parse(saved))).toEqual([id]);
  expect(saved).not.toContain("첨부 내용");
  await chat.getByRole("button", { name: "보내기" }).tap();
  await expect(mine).toHaveCount(2);
  await expect(mine.last()).toContainText("기록.txt");
  await expect(draft(page)).toHaveText("");
  await page.reload();
  await expect(draft(page)).toHaveText("");
  expect(await page.evaluate(() => localStorage.getItem("relay-chat-drafts-v1"))).toBeNull();
  await finished(page, id);
});

test("resume: 새 버전이 떠도 보내는 중과 쓰다 만 칸은 끊지 않고, 끝나면 스스로 새로 고친다", async ({ page }) => {
  await seed();
  const { id } = await seedChat(page), server = await rebuild(page);
  await reading(page, id);
  await openMobile(page);
  const chat = appView(page, "chat"), mine = chat.locator('.chat-msg[data-role="user"]');
  await expect(mine).toHaveCount(1);
  // 보내는 중: 요청을 붙들어 둔 사이에 새 빌드가 뜬다.
  let release = () => {}; const gate = new Promise<void>((resolve) => { release = resolve; });
  let posts = 0;
  await page.route(/\/api\/v1\/chats\/[^/]+\/(messages|turns)$/, async (route) => { if (route.request().method() !== "POST") { await route.continue(); return; } posts += 1; await gate; await route.continue(); });
  await draft(page).tap(); await draft(page).fill("새 버전 확인");
  await chat.getByRole("button", { name: "보내기" }).tap();
  await expect.poll(() => posts).toBe(1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await mark(page);
  server.build = "next-1";
  await expect(page.locator("#update-status")).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(3500);
  expect(await alive(page)).toBe(true);
  release();
  await expect.poll(() => alive(page), { timeout: 20_000 }).toBe(false);
  await expect(page.locator(".mobile")).toBeVisible();
  // 붙들었던 말은 한 번만 갔다.
  expect(posts).toBe(1);
  await expect(mine.filter({ hasText: "새 버전 확인" })).toHaveCount(1);
  await finished(page, id);

  // 쓰다 만 칸: 다른 앱을 보고 오느라 화면이 가려져도 그대로 둔다.
  await goApp(page, "태스크", "tasks");
  const quick = appView(page, "tasks").getByRole("textbox").first();
  await quick.tap(); await page.keyboard.type("아직 더하지 않은 일");
  await mark(page);
  server.build = "next-2";
  await expect(page.locator("#update-status")).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(3500);
  expect(await alive(page)).toBe(true);
  await expect(quick).toHaveValue("아직 더하지 않은 일");
});

test("resume: 서버가 꺼져도 설치한 앱은 모바일 화면과 설치 안내를 열고, 이어지면 다시 쓴다", async ({ page }) => {
  await seed();
  await openMobile(page);
  await page.waitForFunction(async () => Boolean(navigator.serviceWorker.controller && (await navigator.serviceWorker.getRegistration())?.active?.state === "activated"), null, { timeout: 15_000 });
  const kept = await page.evaluate(async () => (await (await caches.open("relay-shell-v1")).keys()).map((request) => new URL(request.url).pathname));
  expect(kept).toEqual(expect.arrayContaining(["/", "/mobile/install", "/mobile.webmanifest", "/install.js"]));
  expect(kept.filter((path) => path.startsWith("/api/"))).toEqual([]);
  await stop();
  await page.reload();
  await expect(page.locator(".mobile")).toBeVisible();
  await expect(page.locator(".m-offline")).toBeVisible({ timeout: 15_000 });
  expect((await overflow(page)).page).toBeLessThanOrEqual(0);
  await page.goto(`${env.url}/mobile/install`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("홈 화면에서 바로 여세요");
  await page.goto(`${env.url}/`);
  await launch();
  await expect(page.locator(".m-offline")).toHaveCount(0, { timeout: 20_000 });
  expect((await api("/api/v1/tasks")).items.length).toBeGreaterThan(0);
});
