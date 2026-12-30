import { expect, test, type Page } from "@playwright/test";
import { api, finished, useFakeAgents } from "./chat-helpers";
import { appView, fingers, goApp, left, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, watchErrors } from "./mobile-helpers";
import { env, ready, shot } from "./web-helpers";

/* 모바일 화면(src/web/mobile)의 껍데기: 양쪽 패널, 앱 전환과 뒤로 가기, 앱을 오가는 동선, 설정. 앱마다의 동작은 mobile-apps.spec.ts에 있다. */

useFakeAgents();
test.use(phone());

const title = (page: Page) => page.locator(".m-title h1");
const note = (page: Page) => appView(page, "notes").locator(".note-title");
const back = (page: Page) => page.evaluate(() => history.back());
const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);

test("inventory: 홈 고정, 이전 PC 안내와 재연결 후 도구 저장", async ({ page }) => {
  page.setDefaultTimeout(8000);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(env.url);
  await page.getByRole("button", { name: "전체 앱", exact: true }).tap();
  const panel = page.locator(".mh-panel");
  await panel.getByText("바로가기 편집").tap();
  await panel.getByLabel("1번 바로가기", { exact: true }).selectOption("inventory");
  await page.reload();
  await page.route("**/bots/native/inventory", route => route.fulfill({ status: 404, json: {} }), { times: 1 });
  await page.locator(".mh-dock").getByRole("button", { name: "Inventory" }).tap();
  const area = page.locator(".inventory");
  await expect(area.getByRole("alert")).toContainText("업데이트");
  await area.getByText("다시 시도").tap();
  await expect(area.getByRole("heading", { name: /^보관한 도구/ })).toBeVisible();
  await area.getByRole("button", { name: "가져오기", exact: true }).tap();
  const dialog = page.locator(".iv-modal");
  await dialog.getByRole("combobox", { name: "가져올 출처" }).tap();
  await page.getByRole("option", { name: "이 PC" }).tap();
  await expect(dialog.locator(".iv-scroll label").first()).toBeVisible();
  expect(await dialog.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThan(3);
  await dialog.locator(".iv-scroll label").first().tap();
  await expect(dialog.getByRole("button", { name: "인벤토리에 복사", exact: true })).toBeInViewport({ ratio: 1 });
  await shot(page, "inventory-small");
  await dialog.getByRole("button", { name: "인벤토리에 복사", exact: true }).tap();
  await expect(area.getByRole("status")).toContainText("저장했습니다");
});

test("home-chat: 채팅 카드 조회는 실행하지 않으며 말풍선과 새 채팅 시작을 구분한다", async ({ page }) => {
  const { id } = await seedChat(page, ["한 줄", "여러 줄\n확인", "긴 문장입니다.\n".repeat(50)]);
  const calls: string[] = [];
  page.on("request", (req) => { if (req.url().includes("/api/v1/chats") && req.method() === "POST") calls.push(req.method()); });
  await page.addInitScript((id) => localStorage.setItem("relay-mobile-visits", JSON.stringify([{ app: "chat", id, at: Date.now() }])), id);
  await page.goto(env.url);
  const card = page.locator(".mh-resume:not([inert])");
  await expect(card.locator("p")).not.toBeEmpty();
  await card.getByText("대화 이어가기").tap();
  const chat = appView(page, "chat");
  const bubbles = chat.locator(".chat-msg[data-role=user] .chat-bubble");
  await expect(bubbles).toHaveCount(3);
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 740 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        document.documentElement.classList.toggle("light", theme === "light");
      }, theme);
      await chat.locator(".chat-bubble-more").tap();
      expect(await bubbles.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderRadius))).toEqual(Array(3).fill("22px 22px 0px"));
    }
  }
  await page.getByRole("button", { name: "Relay 홈" }).tap();
  await page.getByRole("button", { name: "새로 만들기" }).tap();
  await page.locator(".mh-panel").getByText("새 채팅").tap();
  await expect(chat.getByText("무엇을 맡길까요?")).toBeVisible();
  expect(calls).toEqual([]);
});

test("resume: 늦게 온 메모와 동일 ID 태스크, 열두 건, 삭제, 저장 거부와 재시도", async ({ page }) => {
  await seed();
  const now = Date.now();
  const notes = Array.from({ length: 11 }, (_, i) => ({
    id: i ? "extra-" + i : "t-flow", kind: "note", title: "메모 " + i + " 긴 글".repeat(47), body: "본문".repeat(500),
    parentId: null, position: null, createdAt: now, updatedAt: now,
  }));
  await api("/api/v1/notes", { deletes: [], upserts: notes });
  await page.addInitScript((ids) => {
    const visits = ids.map((id, i) => ({ id, app: "notes", at: Date.now() - i }));
    visits.splice(1, 0, { id: "t-flow", app: "tasks", at: Date.now() - 100 });
    localStorage.setItem("relay-mobile-visits", JSON.stringify(visits));
  }, notes.map((n) => n.id));
  let release!: () => void;
  const pending = new Promise<void>((done) => { release = done; });
  await page.route("**/api/v1/notes", async (route) => { await pending; await route.continue(); });
  await page.goto(env.url, { waitUntil: "domcontentloaded" });
  const card = page.locator(".mh-resume:not([inert])");
  await expect(card).toContainText("화면 흐름 검토");
  await expect(page.locator(".mh-step")).toHaveCount(0);
  release();
  await expect(page.locator(".mh-step")).toHaveText("12 / 12");
  await page.locator(".mh-step button").first().press("Home");
  await expect(card).toContainText("메모 0");
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 680 });
    expect(await page.locator(".mh-content").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await api("/api/v1/notes", { deletes: ["t-flow"], upserts: [] });
  await expect(card).toContainText("메모 1");
  await expect(page.locator(".mh-step")).toHaveText("1 / 11");
  const check = page.locator(".mh-check").first();
  await page.route("**/api/v1/tasks", (route) => route.request().method() === "POST" ? route.fulfill({ status: 409, json: {} }) : route.continue());
  await check.click();
  await expect(page.locator(".mh-tasks [role=alert]")).toBeVisible();
  await expect(check).not.toBeChecked();
  await page.unroute("**/api/v1/tasks");
  await check.click();
  await expect(check).toBeChecked();
  await expect.poll(async () => (await api("/api/v1/tasks")).items.filter((t: { status: string }) => t.status === "done").length).toBe(4);
  await check.click();
  await expect(check).not.toBeChecked();
});

test("palette: 모바일 36가지 조합은 두 테마에서 채움과 링크를 구분한다", async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("relay-mobile-visits", JSON.stringify([{ app: "notes", id: "n-design", at: 1 }])));
  await page.goto(env.url);
  await expect(page.locator(".mh-connect")).toBeVisible();
  const mismatches = await page.evaluate(() => {
    const colors = {
      blue: ["#143ed7", "#2348d1", "#a5c1ff"], cyan: ["#005c80", "#006184", "#7bdbff"], rose: ["#a3204c", "#ac2553", "#ffabbf"],
      lilac: ["#7138af", "#6b3fba", "#d3b4ff"], mint: ["#00604c", "#006452", "#80e6cd"], peach: ["#884500", "#924708", "#ffc68d"],
    };
    const root = document.documentElement, ctx = document.createElement("canvas").getContext("2d")!;
    const hex = (color: string) => { ctx.fillStyle = color; return ctx.fillStyle; };
    const mismatches: string[] = [];
    for (const dark of [false, true]) for (const [primary, action] of Object.entries(colors)) for (const [highlight, link] of Object.entries(colors)) {
      root.classList.toggle("dark", dark); root.classList.toggle("light", !dark);
      Object.assign(root.dataset, { primary, highlight });
      const button = getComputedStyle(document.querySelector(".mh-actions .mh-primary")!);
      const source = getComputedStyle(document.querySelector(".mh-connect")!);
      const more = getComputedStyle(document.querySelector(".mh-link")!);
      if (hex(button.backgroundColor) !== action[dark ? 1 : 0] || hex(button.color) !== "#ffffff" ||
        hex(source.color) !== link[dark ? 2 : 0] || hex(more.color) !== action[dark ? 2 : 0] || button.borderTopWidth !== "0px") {
        mismatches.push([dark, primary, highlight, button.backgroundColor, source.color, more.color].join(" "));
      }
    }
    return mismatches;
  });
  expect(mismatches).toEqual([]);
});

test("carousel-motion: 드래그 추종, 취소, 연속 전환과 동작 줄이기", async ({ page }) => {
  await seed();
  await page.addInitScript(() => localStorage.setItem("relay-mobile-visits", JSON.stringify(
    ["n-design", "n-rule", "n-weekly"].map((id, i) => ({ app: "notes", id, at: Date.now() - i })),
  )));
  await page.goto(env.url);
  const track = page.locator(".mh-track"), step = page.locator(".mh-step");
  await expect(step).toHaveText("1 / 3");
  const x = () => track.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
  const active = () => page.locator(".mh-resume:not([inert])").evaluate((el) =>
    Math.abs(el.getBoundingClientRect().left - el.closest(".mh-viewport")!.getBoundingClientRect().left));
  const sample = () => track.evaluate(async (el) => {
    const next = document.querySelector<HTMLButtonElement>('[aria-label="다음 작업"]')!;
    const frames: number[] = [];
    next.click();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      frames.push(new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
    } while (performance.now() - start < 850);
    const end = frames.at(-1)!;
    return { moving: new Set(frames).size, first: frames.findIndex((v) => v === end), end,
      reversed: frames.some((v, i) => i > 0 && v > frames[i - 1]! + .5) };
  });
  const motion = await sample();
  await expect(step).toHaveText("2 / 3");
  const hand = await fingers(page);
  // CDP 입력 전송은 브라우저의 pointermove보다 먼저 끝날 수 있다. 같은 이벤트의 끝에서 실제 위치를 읽는다.
  const probe = await track.evaluateHandle((el, start) => {
    const samples: number[] = [];
    const sample = (event: PointerEvent) => {
      const offset = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 - start;
      samples.push(Math.abs(offset - (event.clientX - 235)));
    };
    window.addEventListener("pointermove", sample);
    window.addEventListener("pointercancel", () => window.removeEventListener("pointermove", sample), { once: true });
    return samples;
  }, motion.end);
  await hand.down(1, { x: 235, y: 200 });
  await hand.to({ 1: { x: 115, y: 200 } }, 8);
  await hand.cancel();
  const samples = await probe.jsonValue();
  expect(samples.length).toBeGreaterThan(0);
  const lag = Math.max(...samples);
  if (process.env.RELAY_SHOTS) console.log("carousel sample", motion, "drag lag px", lag);
  await expect(step).toHaveText("2 / 3");
  await expect.poll(active).toBeLessThan(1);
  expect(motion.moving).toBeGreaterThan(3);
  expect(motion.reversed).toBe(false);
  expect(lag).toBeLessThan(2);
  await step.getByRole("button", { name: "다음 작업" }).tap();
  await step.getByRole("button", { name: "이전 작업" }).tap();
  await expect(step).toHaveText("2 / 3");
  await expect.poll(active).toBeLessThan(1);
  // 카드의 실행 단추에서 밀어도 메모를 열지 않는다. 이동 도중 다시 잡아 반대로 밀 수 있다.
  const button = page.locator(".mh-resume:not([inert]) .mh-primary");
  const point = await button.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  await hand.down(1, point);
  await hand.to({ 1: { x: point.x - 100, y: point.y } }, 5);
  await hand.up(1);
  await expect(step).toHaveText("3 / 3");
  await hand.down(1, { x: 110, y: 200 });
  await hand.to({ 1: { x: 205, y: 200 } }, 5);
  await hand.up(1);
  await expect(step).toHaveText("2 / 3");
  await expect.poll(active).toBeLessThan(1);
  // 빠른 스와이프 직후 첫 탭은 관성 스크롤을 끊는 대신 실제로 이전 카드로 돌아와야 한다.
  await hand.down(1, { x: 225, y: 200 });
  await hand.to({ 1: { x: 105, y: 200 } }, 8);
  await hand.up(1);
  await expect(step).toHaveText("3 / 3");
  await expect.poll(active).toBeLessThan(1);
  await step.getByRole("button", { name: "이전 작업" }).tap();
  await expect(step).toHaveText("2 / 3");
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(active).toBeLessThan(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await step.getByRole("button", { name: "다음 작업" }).press("End");
  await expect(step).toHaveText("3 / 3");
  expect(await active()).toBeLessThan(1);
  await page.getByRole("button", { name: "Relay 홈" }).tap();
  await expect(step).toHaveText("1 / 3");
  expect(await x()).toBe(0);
  await hand.down(1, { x: 190, y: 240 });
  await hand.to({ 1: { x: 192, y: 120 } }, 6);
  await hand.up(1);
  await expect.poll(() => page.locator(".mh-content").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(step).toHaveText("1 / 3");
});

test("carousel: 터치·키보드·연결 패널은 방문을 쓰지 않고 실제 원본만 최신이 된다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await page.addInitScript(() => {
    const now = Date.now();
    localStorage.setItem("relay-mobile-visits", JSON.stringify([
      { app: "notes", id: "n-rule", at: now - 2 }, { app: "notes", id: "n-design", at: now },
      { app: "notes", id: "n-design", at: now - 4 }, { app: "tasks", id: "t-flow", at: now - 1 },
      { app: "notes", id: "f-relay", at: now }, { app: "chat", id: "draft:1", at: now },
    ]));
  });
  await page.goto(env.url);
  const visits = () => page.evaluate(() => localStorage.getItem("relay-mobile-visits"));
  const before = await visits(), card = page.locator(".mh-resume:not([inert])"), step = page.locator(".mh-step");
  await expect(step).toHaveText("1 / 3");
  await expect(card).toContainText("모바일 설계안");
  await expect(card).toContainText("연결 3");
  await expect(page.getByRole("article", { name: "1 / 3" })).toHaveCount(1);
  await expect(page.locator(".mh-track article[inert]")).toHaveCount(2);
  await shot(page, "home-filled");
  await step.getByRole("button", { name: "다음 작업" }).tap();
  await expect(step).toHaveText("2 / 3");
  const content = page.locator(".mh-content");
  await content.evaluate((el) => { el.scrollTop = 18; });
  await page.getByRole("button", { name: "Relay 홈" }).tap();
  await expect(step).toHaveText("1 / 3");
  await expect(content).toHaveJSProperty("scrollTop", 0);
  expect(await visits()).toBe(before);
  const hand = await fingers(page);
  for (const dx of [-15, -115, 110]) {
    await hand.down(1, { x: 205, y: 200 });
    await hand.to({ 1: { x: 205 + dx, y: 201 } }, 6);
    if (dx === -115) {
      await expect.poll(() => page.locator(".mh-track").evaluate((el) => el.getBoundingClientRect().x)).toBeLessThan(-35);
      await shot(page, "home-drag");
    }
    await hand.up(1);
    await expect(step).toHaveText(dx === -115 ? "2 / 3" : "1 / 3");
  }
  await step.getByRole("button", { name: "다음 작업" }).press("End");
  await expect(card).toContainText("검토 기준");
  await card.getByRole("button", { name: "연결 1" }).click();
  await expect(page.locator(".mh-panel")).toContainText("모바일 설계안");
  await shot(page, "home-links");
  await back(page);
  await expect(card.getByRole("button", { name: "연결 1" })).toBeFocused();
  await expect(step).toHaveText("3 / 3");
  expect(await visits()).toBe(before);
  await card.getByText("메모 열기").tap();
  await expect(note(page)).toHaveValue("검토 기준");
  expect(JSON.parse((await visits())!)[0].id).toBe("n-rule");
  await back(page);
  await expect(card).toContainText("검토 기준");
  await page.getByRole("button", { name: "검색", exact: true }).tap();
  await page.getByRole("searchbox").fill("화면 흐름");
  await page.locator(".mh-panel").getByText("화면 흐름 검토").tap();
  await expect(right(page)).toHaveAttribute("data-open", "");
  await back(page);
  await closed(page);
  await back(page);
  await expect(card).toContainText("화면 흐름 검토");
  expect(errors).toEqual([]);
});

test("home: 홈의 네 개 바로가기와 전체 앱, 메모 탐색과 검색 복귀", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await page.goto(env.url);
  const grid = page.getByRole("navigation", { name: "홈 바로가기" });
  await expect(grid.getByRole("button")).toHaveCount(5);
  await expect(grid.locator(".mh-icon svg")).toHaveCount(5);
  await expect(page.locator(".mh-tasks [role=checkbox]")).toHaveCount(2);
  await expect(page.locator(".mh-resume:not([inert])")).toContainText("첫 메모를 남겨 보세요");
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await grid.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
    expect(new Set(layout).size).toBe(1);
    expect(await grid.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(20);
    expect(layout.filter((y) => y === layout[0])).toHaveLength(5);
    expect(await page.locator(".mh").evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  }
  await shot(page, "home-buttons");
  await grid.getByText("전체 앱").tap();
  await expect(page.locator(".mh-panel .mh-grid button")).toHaveCount(19);
  await expect(page.locator(".mh-panel")).toHaveCSS("animation-name", "mh-enter");
  await page.getByText("바로가기 편집").tap();
  await page.getByLabel("1번 바로가기", { exact: true }).selectOption("tasks");
  await page.getByText("완료", { exact: true }).tap();
  await page.getByRole("button", { name: "패널 닫기", exact: true }).tap();
  await expect(grid.getByRole("button").first()).toContainText("태스크");
  await page.reload();
  await expect(grid.getByRole("button").first()).toContainText("태스크");
  await grid.getByText("메모").tap();
  const notes = appView(page, "notes"), list = notes.locator(".m-note-list");
  const pair = page.locator(".m-nav-pair button");
  await expect(pair.first()).toHaveAccessibleName("메뉴 열기");
  await expect(pair.last()).toHaveAccessibleName("뒤로가기");
  await expect(page.locator(".m-title button")).toHaveText("메모");
  await pair.last().tap();
  await expect(grid).toBeVisible();
  await grid.getByText("메모").tap();
  await expect(title(page)).toHaveText("메모 홈");
  await expect(left(page).locator(".notes-tree")).toHaveCount(0);
  for (const name of ["Relay", "설계", "모바일 설계안"]) await list.getByText(name, { exact: true }).tap();
  await expect(note(page)).toHaveValue("모바일 설계안");
  await notes.getByRole("button", { name: "상위 폴더" }).tap();
  await expect(title(page)).toHaveText("설계");
  await notes.getByRole("button", { name: "메모 홈", exact: true }).tap();
  const search = notes.getByLabel("메모 검색");
  await search.fill("검토 기준");
  await notes.locator(".notes-results").getByText("검토 기준", { exact: true }).first().tap();
  await expect(note(page)).toHaveValue("검토 기준");
  await back(page);
  await expect(search).toHaveValue("검토 기준");
  await notes.locator(".m-found-path").first().tap();
  await expect(title(page)).toHaveText("설계");
  await page.getByRole("button", { name: "Relay 홈" }).tap();
  await page.locator(".mh-resume:not([inert])").getByText("메모 열기").tap();
  await expect(note(page)).toHaveValue("검토 기준");
  expect(errors).toEqual([]);
});

test("brand: 홈 제목은 B4 Azure 로고이고, 좁은 화면과 가로 화면·밝고 어두운 화면에서 단추와 겹치지 않으며 Relay로 한 번만 읽힌다", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(env.url);
  const head = page.locator(".mh-head"), heading = head.getByRole("heading", { level: 1 });
  // 그림은 읽지 않고 이름만 한 번 읽는다.
  await expect(heading).toHaveAccessibleName("Relay");
  await expect(heading.getByRole("button", { name: "Relay 홈" })).toBeVisible();
  await expect(heading.locator("svg[aria-hidden='true']")).toHaveCount(2);
  const measure = () => head.evaluate((element) => {
    const box = (target: Element | null) => { const rect = target!.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }; };
    const logo = Array.from(element.querySelectorAll("h1 svg")).find((svg) => getComputedStyle(svg).display !== "none")!;
    return { menu: box(element.querySelector('button[aria-label="검색"]')), title: box(element.querySelector("h1")), options: box(element.querySelector('button[aria-label="새로 만들기"]')), logo: box(logo), kind: logo.getAttribute("class"), view: innerWidth };
  });
  for (const [width, height] of [[320, 640], [375, 812], [430, 932], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await expect(head.locator(".b4-horizontal")).toBeVisible();
    const found = await measure();
    expect(found.kind).toContain("b4-horizontal");
    // 03 가로형은 높이 32px에서 원본 비율(596 × 196) 그대로다.
    expect(found.logo.height).toBeCloseTo(32, 0);
    expect(found.logo.width / found.logo.height).toBeCloseTo(596 / 196, 1);
    // 로고 · 검색 · 새로 만들기이 서로 겹치지 않고 화면 안에 있다.
    expect(found.title.right).toBeLessThanOrEqual(found.menu.left);
    expect(found.menu.right).toBeLessThanOrEqual(found.options.left);
    expect(found.menu.left).toBeGreaterThanOrEqual(0); expect(found.options.right).toBeLessThanOrEqual(found.view);
    expect(found.logo.left).toBeGreaterThanOrEqual(found.title.left); expect(found.logo.right).toBeLessThanOrEqual(found.title.right);
    expect(await overflow(page)).toEqual({ body: [], page: 0 });
    await shot(page, `brand-home-${width}`);
  }
  // 양쪽 단추를 두고 남는 폭이 모자라면 02 워드마크(높이 24px)로 바꾼다.
  await page.setViewportSize({ width: 250, height: 640 });
  await expect(head.locator(".b4-wordmark")).toBeVisible();
  await expect(head.locator(".b4-horizontal")).toBeHidden();
  const narrow = await measure();
  expect(narrow.logo.height).toBeCloseTo(24, 0);
  expect(narrow.title.right).toBeLessThanOrEqual(narrow.menu.left); expect(narrow.menu.right).toBeLessThanOrEqual(narrow.options.left);
  await page.setViewportSize({ width: 390, height: 844 });
  // 별도 바탕 없이 테마별 로고 색을 표시한다.
  const colors = () => head.evaluate((element) => {
    const fill = (name: string) => getComputedStyle(element.querySelector(`.b4-horizontal .${name}`)!).fill;
    const title = getComputedStyle(element.querySelector("h1")!);
    return [title.backgroundColor, fill("b4-top"), fill("b4-bottom"), fill("b4-word"), title.boxShadow, title.borderTopWidth];
  });
  for (const [theme, expected] of [
    ["light", ["rgba(0, 0, 0, 0)", "rgb(20, 62, 215)", "rgb(56, 184, 255)", "rgb(6, 14, 27)", "none", "0px"]],
    ["dark", ["rgba(0, 0, 0, 0)", "rgb(102, 140, 255)", "rgb(102, 217, 255)", "rgb(255, 255, 255)", "none", "0px"]],
  ] as const) {
    await page.evaluate((value) => localStorage.setItem("relay-theme", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    expect(await colors()).toEqual([...expected]);
    await shot(page, `brand-home-${theme}`);
  }
  expect(errors).toEqual([]);
});

test("shell: 왼쪽은 현재 앱의 메뉴와 하단 전체 앱·설정을 보여 준다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page);
  await expect(page.locator(".dock, .menubar")).toHaveCount(0);
  await expect(page.locator(".mobile > .wallpaper")).toBeVisible();
  await expect(page.locator(".m-app:visible")).toHaveCount(1);
  await expect(appView(page, "chat")).toBeVisible();
  // 본문은 화면 바닥까지 닿는다. 독이 있던 자리를 비워 두지 않는다.
  const box = (await page.locator(".m-main").boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(page.viewportSize()!.height);
  await openLeft(page);
  await expect(left(page).getByRole("heading", { name: "채팅" })).toBeVisible();
  await expect(left(page).getByRole("tab", { name: "최근 대화" })).toHaveAttribute("aria-selected", "true");
  await expect(left(page).getByLabel("대화 검색")).toBeVisible();
  await expect(left(page).getByRole("navigation", { name: "자주 쓰는 앱" })).toHaveCount(0);
  const foot = left(page).getByRole("navigation", { name: "앱 전환" });
  await expect(foot.getByRole("button")).toHaveText(["전체 앱", "설정"]);
  await foot.getByText("전체 앱").tap();
  await expect(page.locator(".mh-panel .mh-grid button")).toHaveCount(19);
  await page.getByRole("button", { name: "패널 닫기", exact: true }).tap();
  await expect(appView(page, "chat")).toBeVisible(); await closed(page);
  await openLeft(page); await foot.getByText("설정").tap();
  await expect(appView(page, "settings")).toBeVisible(); await closed(page);
  for (const [name, id] of [["태스크", "tasks"], ["업무", "board"], ["계산기", "calculator"], ["설정", "settings"]] as const) { await goApp(page, name, id); await expect(page.locator(".m-app:visible")).toHaveCount(1); }
  expect(errors).toEqual([]);
});

test("chat-status: 좁은 화면에서도 작업 상태 점과 허락 대기 아이콘이 가로로 늘어나지 않는다", async ({ page }) => {
  const { id } = await seedChat(page, ["모바일 화면에서 긴 대화 제목과 작업 상태 표시 확인"]);
  const list = await api("/api/v1/chats");
  const thread = list.items[0];
  await page.route((url) => url.pathname === "/api/v1/chats", (route) => route.fulfill({ json: { ...list, items: [
    { ...thread, state: "working" },
    { ...thread, id: "failed", title: "지난 회의 메모 정리", state: "failed" },
    { ...thread, id: "asking", title: "프로젝트 설정 검토", state: "working", asking: true },
  ] } }));
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  await openLeft(page);
  const rows = left(page).getByRole("list", { name: "최근 대화" });
  await expect(rows.getByRole("img", { name: "생각 중..." })).toBeVisible();
  await shot(page, "mobile-chat-status");
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 720 });
    for (const [name, size] of [["생각 중...", 7], ["실패", 7], ["허락이나 답변을 기다리는 중", 16]] as const) {
      const icon = rows.getByRole("img", { name, exact: true });
      expect(await icon.evaluate((mark) => [mark.clientWidth, mark.clientHeight])).toEqual([size, size]);
    }
  }
});

test("panels: 패널은 하나만 열리고 닫기·바깥 탭·뒤로 가기·Esc로 닫히며, 초점은 연 단추로 돌아온다", async ({ page }) => {
  await openMobile(page);
  const menu = page.getByRole("button", { name: "메뉴 열기" }), detail = page.getByRole("button", { name: "상세 열기" });
  const size = async (side: "left" | "right") => (await page.locator(`.m-panel[data-side="${side}"]`).boundingBox())!;
  await openLeft(page);
  expect((await size("left")).width).toBeCloseTo(Math.min(390 * .86, 360), 0);
  await expect(page.locator(".m-stage")).toHaveAttribute("inert", "");
  await expect(right(page)).toHaveAttribute("inert", "");
  await left(page).getByRole("button", { name: "패널 닫기" }).tap();
  await closed(page); await expect(menu).toBeFocused();
  await openRight(page);
  await expect(page.locator(".m-panel[data-open]")).toHaveCount(1);
  await page.touchscreen.tap(14, 420);
  await closed(page); await expect(detail).toBeFocused();
  await openLeft(page); await back(page); await closed(page);
  await openRight(page); await page.keyboard.press("Escape"); await closed(page); await expect(detail).toBeFocused();
  // 닫힌 패널이 뒤로 가기로 다시 나타나지 않는다.
  await goApp(page, "메모", "notes"); await back(page);
  await expect(page.locator(".mh")).toBeVisible(); await closed(page);
  await back(page); await expect(appView(page, "chat")).toBeVisible();
});

test("keep: 채팅 초안 → 일정 → 태스크를 다녀와도 초안과 읽던 자리가 그대로다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  const { id } = await seedChat(page, ["첫 화면을 정리해 줘", Array.from({ length: 24 }, (_, index) => `${index + 1}번째 검토 항목을 자세히 적습니다.`).join("\n\n")]);
  await api(`/api/v1/chats/${id}/messages`, { text: "설계를 참고해 줘", attachments: [{ kind: "note", id: "n-design", name: "모바일 설계안" }] }); await finished(page, id);
  await page.addInitScript((thread) => { if (!localStorage.getItem("relay-chat-v1")) localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })); }, id);
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), scroll = chat.locator(".chat-scroll");
  await expect(title(page)).toHaveText("첫 화면을 정리해 줘");
  await expect(chat.locator(".chat-msg")).toHaveCount(6);
  await input.fill("패널을 정리한 뒤에");
  await page.waitForTimeout(300);
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight * .3; });
  await page.waitForTimeout(200);
  const read = await scroll.evaluate((element) => element.scrollTop);

  // 오른쪽에는 붙인 메모와, 그 메모를 실제로 첨부한 일정·태스크만 있다.
  await openRight(page);
  const linked = right(page).getByRole("region", { name: "연결된 항목" });
  await expect(linked.getByRole("button")).toHaveText([/모바일 설계안/, /화면 검토.*일정/, /화면 흐름 검토.*태스크/]);
  await linked.getByRole("button", { name: /화면 검토/ }).tap();
  await expect(appView(page, "calendar")).toBeVisible(); await closed(page);
  const event = appView(page, "calendar").locator(".m-agenda li", { hasText: "화면 검토" });
  await expect(event).toHaveAttribute("aria-current", "true");
  await shot(page, "route-event");
  await event.locator(".planner-chip-open", { hasText: "화면 흐름 검토" }).tap();
  await expect(appView(page, "tasks")).toBeVisible();
  await expect(appView(page, "tasks").locator(".m-tasks li", { hasText: "화면 흐름 검토" })).toBeVisible();
  await shot(page, "route-task");
  await back(page);
  await expect(appView(page, "calendar")).toBeVisible(); await expect(event).toHaveAttribute("aria-current", "true");
  await back(page);
  await expect(chat).toBeVisible(); await closed(page);
  await expect(input).toHaveText("패널을 정리한 뒤에");
  expect(Math.abs(await scroll.evaluate((element) => element.scrollTop) - read)).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test("back: 뒤로 가기는 확인창 → 패널 → 앞서 보던 항목 차례로 닫는다", async ({ page }) => {
  await seed();
  const { id } = await seedChat(page, ["지울 대화"]);
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  await expect(title(page)).toHaveText("지울 대화");
  await goApp(page, "메모", "notes");
  const tree = appView(page, "notes").locator(".m-note-list");
  await tree.getByText("주간 회의", { exact: true }).tap();
  await expect(note(page)).toHaveValue("주간 회의"); await closed(page);
  await page.getByRole("button", { name: "상위 폴더" }).tap();
  await tree.getByText("Relay", { exact: true }).tap(); await tree.getByText("설계", { exact: true }).tap();
  await tree.getByText("검토 기준", { exact: true }).tap();
  await expect(note(page)).toHaveValue("검토 기준");
  for (const heading of ["설계", "Relay", "메모 홈"]) { await back(page); await expect(title(page)).toHaveText(heading); }
  await back(page); await expect(note(page)).toHaveValue("주간 회의"); await closed(page);
  await goApp(page, "채팅", "chat");
  await openRight(page);
  await right(page).getByRole("button", { name: "대화 지우기" }).tap();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await back(page); await expect(confirm).toHaveCount(0); await expect(right(page)).toHaveAttribute("data-open", "");
  await back(page); await closed(page); await expect(title(page)).toHaveText("지울 대화");
  await back(page); await expect(page.locator(".mh")).toBeVisible();
  await back(page); await expect(appView(page, "notes")).toBeVisible(); await expect(note(page)).toHaveValue("주간 회의");
  // 사라진 항목으로 돌아가면 그 앱의 목록이 보인다.
  await api("/api/v1/notes", { deletes: ["n-weekly"], upserts: [] });
  await page.reload();
  await expect(appView(page, "notes")).toBeVisible();
  await expect(note(page)).toHaveCount(0);
});

test("hold: 길게 누르면 원래의 우클릭 메뉴가 열리고, 손을 떼도 그 줄이 눌리지 않는다", async ({ page }) => {
  await seed();
  await openMobile(page);
  await goApp(page, "메모", "notes");
  const row = appView(page, "notes").locator(".m-note-list").getByText("주간 회의", { exact: true });
  const box = (await row.boundingBox())!, x = Math.round(box.x + 20), y = Math.round(box.y + box.height / 2);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible({ timeout: 4000 });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(250);
  await expect(menu).toBeVisible();
  await closed(page);
  await expect(menu.getByRole("menuitem", { name: "제목 바꾸기" }).first()).toBeVisible();
});

test("settings-glass: 모바일 기본 유리는 무채색이고 유리 색상·농도·투명도·흐림·배경 조절이 반영·유지된다", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("relay-theme", "light"));
  await page.goto(env.url);
  const rgbOf = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const raw = getComputedStyle(el).backgroundColor;
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = raw;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return { raw, r, g, b, a };
  });

  // 홈 화면 기본 유리 카드가 파란 톤 없는 무채색인지 확인한다.
  await expect(page.locator(".mh-resume:not([inert])")).toBeVisible();
  const homeGlass = await rgbOf(".mh-resume");
  expect(homeGlass.a).toBeCloseTo(23, 0);
  expect(Math.abs(homeGlass.r - homeGlass.g)).toBeLessThanOrEqual(4);
  expect(Math.abs(homeGlass.g - homeGlass.b)).toBeLessThanOrEqual(4);

  await page.getByRole("navigation", { name: "홈 바로가기" }).getByText("채팅").tap();
  await goApp(page, "설정", "settings");
  const settings = appView(page, "settings");
  const tintGroup = settings.getByRole("radiogroup", { name: "유리 색상" });
  const tintStrength = settings.getByRole("slider", { name: "유리 색상 농도" });
  const glass = settings.getByRole("slider", { name: "유리 투명도" });
  const blur = settings.getByRole("slider", { name: "유리 흐림" });
  const bg = settings.getByRole("slider", { name: "배경 투명도" });
  const dim = settings.getByRole("slider", { name: "배경 어둡기" });
  const customTint = settings.getByLabel("유리 색상 직접 고르기");
  const color = () => settings.locator(".m-glass-controls").evaluate((el) => getComputedStyle(el).backgroundColor);
  const backdrop = () => settings.locator(".m-glass-controls").evaluate((el) => getComputedStyle(el).backdropFilter);
  const wallOpacity = () => page.locator(".mobile > .wallpaper").evaluate((el) => Number(getComputedStyle(el).opacity));
  const filter = () => page.locator(".mobile > .wallpaper").evaluate((el) => getComputedStyle(el).filter);
  const statusBar = () => page.locator('meta[name="theme-color"]').getAttribute("content");

  // 기본은 유리 색상 없음(무채색)이며, 색상 농도 슬라이더는 비활성화다.
  await expect(tintGroup.getByRole("radio", { name: "없음" })).toBeChecked();
  await expect(tintStrength).toBeDisabled();
  const neutralCard = await rgbOf(".m-glass-controls");
  expect(Math.abs(neutralCard.r - neutralCard.g)).toBeLessThanOrEqual(4);
  expect(Math.abs(neutralCard.g - neutralCard.b)).toBeLessThanOrEqual(4);

  const before = await color(), initialBackdrop = await backdrop(), initialWall = await wallOpacity(), initial = await filter();
  await expect.poll(statusBar).toMatch(/^rgb\(/);
  const initialStatus = await statusBar();

  // 유리 색상을 고르면 색상 농도가 활성화되고 유리에 틴트가 반영된다.
  await tintGroup.getByRole("radio", { name: "로즈" }).check({ force: true });
  await expect(tintStrength).toBeEnabled();
  await expect.poll(async () => {
    const c = await rgbOf(".m-glass-controls");
    return c.r - c.b;
  }).toBeGreaterThan(8);
  const roseColor = await color();
  await tintStrength.fill("80");
  await expect.poll(color).not.toBe(roseColor);

  // 직접 고르기(커스텀 hex)도 반영된다.
  await customTint.fill("#22aa66");
  await expect.poll(async () => {
    const c = await rgbOf(".m-glass-controls");
    return c.g - c.r;
  }).toBeGreaterThan(15);
  await tintGroup.getByRole("radio", { name: "로즈" }).check({ force: true });

  // 유리 투명도·유리 흐림·배경 투명도·배경 어둡기가 각각 독립적으로 반영된다.
  const tintedBefore = await color();
  await glass.fill("75");
  await expect.poll(color).not.toBe(tintedBefore);
  const changed = await color();
  expect(await wallOpacity()).toBe(initialWall);
  expect(await filter()).toBe(initial);

  await blur.fill("80");
  await expect.poll(backdrop).not.toBe(initialBackdrop);
  const changedBackdrop = await backdrop();

  await bg.fill("80");
  await expect.poll(wallOpacity).toBeGreaterThan(initialWall);
  const changedWall = await wallOpacity();
  expect(await color()).toBe(changed);
  expect(await filter()).toBe(initial);
  await bg.fill("20");
  await expect.poll(wallOpacity).toBeLessThan(initialWall);
  await bg.fill("80");
  await expect.poll(wallOpacity).toBeCloseTo(changedWall, 2);

  await dim.fill("70");
  await expect.poll(filter).not.toBe(initial);
  await expect.poll(statusBar).not.toBe(initialStatus);
  expect(await color()).toBe(changed);

  await page.reload();
  await expect(tintGroup.getByRole("radio", { name: "로즈" })).toBeChecked();
  await expect(tintStrength).toHaveValue("80");
  await expect(glass).toHaveValue("75");
  await expect(blur).toHaveValue("80");
  await expect(bg).toHaveValue("80");
  await expect(dim).toHaveValue("70");
  await expect.poll(color).toBe(changed);
  await expect.poll(backdrop).toBe(changedBackdrop);
  await expect.poll(wallOpacity).toBeCloseTo(changedWall, 2);

  await settings.getByRole("button", { name: "유리 효과 기본값 복원" }).tap();
  await expect(tintGroup.getByRole("radio", { name: "없음" })).toBeChecked();
  await expect(tintStrength).toBeDisabled();
  await expect.poll(color).toBe(before);
  await expect.poll(backdrop).toBe(initialBackdrop);
  await expect.poll(wallOpacity).toBeCloseTo(initialWall, 2);
  await expect.poll(filter).toBe(initial);

  await settings.getByRole("switch", { name: "투명도 줄이기" }).check({ force: true });
  await expect(tintGroup.getByRole("radio", { name: "없음" })).toBeDisabled();
  await expect(customTint).toBeDisabled();
  await expect(tintStrength).toBeDisabled();
  await expect(glass).toBeDisabled();
  await expect(blur).toBeDisabled();
  await expect(bg).toBeDisabled();
  await expect(dim).toBeDisabled();
});

test("color: 모바일에서 고른 색은 데스크톱 설정과 같고, 색상 복원은 투명도와 테마를 건드리지 않는다", async ({ page }) => {
  await openMobile(page);
  await goApp(page, "설정", "settings");
  await expect(title(page)).toHaveText("모양");
  const settings = appView(page, "settings"), html = page.locator("html");
  await settings.getByRole("radiogroup", { name: "주색" }).getByRole("radio", { name: "민트" }).check({ force: true });
  await settings.getByRole("radiogroup", { name: "강조색" }).getByRole("radio", { name: "피치" }).check({ force: true });
  await expect(html).toHaveAttribute("data-primary", "mint"); await expect(html).toHaveAttribute("data-highlight", "peach");
  await settings.getByRole("radio", { name: "라이트" }).check({ force: true });
  await settings.getByRole("switch", { name: "투명도 줄이기" }).check({ force: true });
  await expect(html).toHaveAttribute("data-solid", "");
  expect(await page.locator(".m-round").first().evaluate((element) => getComputedStyle(element).backdropFilter)).toBe("none");
  await shot(page, "settings-light-solid");

  // 같은 저장소의 데스크톱 화면에서 두 색을 확인하고 강조색을 바꾼다.
  const wide = await page.context().newPage();
  await wide.setViewportSize({ width: 1280, height: 860 });
  await wide.goto(env.url); await ready(wide);
  await wide.locator('.dock-item[aria-label="설정"]').click();
  const look = wide.locator("#appearance-settings");
  await expect(look.getByRole("radiogroup", { name: "주색" }).getByRole("radio", { name: "민트" })).toBeChecked();
  await expect(look.getByRole("radiogroup", { name: "강조색" }).getByRole("radio", { name: "피치" })).toBeChecked();
  await look.getByRole("radiogroup", { name: "강조색" }).getByRole("radio", { name: "라일락" }).check({ force: true });
  await expect(html).toHaveAttribute("data-highlight", "lilac");
  await wide.close();

  await settings.getByRole("button", { name: "색상 기본값 복원" }).tap();
  await expect(html).toHaveAttribute("data-primary", "blue"); await expect(html).toHaveAttribute("data-highlight", "cyan");
  await expect(html).toHaveAttribute("data-solid", ""); await expect(html).toHaveClass(/light/);
 
  await page.reload();
  await expect(html).toHaveAttribute("data-solid", ""); await expect(html).toHaveClass(/light/);
});

test("mode: 보기 방식은 자동·모바일·데스크톱 가운데 고르고, 데스크톱 창 배치는 모바일이 바꾸지 않는다", async ({ browser }) => {
  const layout = JSON.stringify({ version: 1, windows: { notes: { x: 120, y: 90, w: 700, h: 500, z: 1, open: true, minimized: false, maximized: false } } });
  const context = await browser.newContext({ viewport: { width: 761, height: 900 } });
  const page = await context.newPage();
  await page.addInitScript((saved) => { if (!localStorage.getItem("relay-desktop-v1")) localStorage.setItem("relay-desktop-v1", saved); }, layout);
  await page.goto(env.url);
  await expect(page.locator(".menubar")).toBeVisible(); await expect(page.locator(".mobile")).toHaveCount(0);
  const before = await page.evaluate(() => localStorage.getItem("relay-desktop-v1"));
  await page.setViewportSize({ width: 760, height: 900 });
  await expect(page.locator(".mobile")).toBeVisible(); await expect(page.locator(".menubar, .dock")).toHaveCount(0);
  for (const [name, id] of [["일정", "calendar"], ["계산기", "calculator"]] as const) await goApp(page, name, id);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => localStorage.getItem("relay-desktop-v1"))).toBe(before);
  await goApp(page, "설정", "settings"); await openLeft(page);
  await left(page).getByRole("button", { name: /^앱 설치 및 표시/ }).click();
  await appView(page, "settings").getByRole("radio", { name: "데스크톱" }).click();
  await expect(page.locator(".menubar")).toBeVisible(); await expect(page.locator(".mobile")).toHaveCount(0);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.locator("#settings-view").selectOption("mobile");
  await expect(page.locator(".mobile")).toBeVisible();
  await goApp(page, "설정", "settings");
  await context.close();
});

test("turn: 가로로 돌려도 모바일 화면과 적던 글이 그대로다", async ({ page }) => {
  await seedChat(page, ["가로 화면"]);
  await openMobile(page);
  await openLeft(page); await left(page).getByRole("button", { name: /가로 화면/ }).tap();
  const input = appView(page, "chat").getByLabel("보낼 말");
  await input.fill("돌리기 전에 적은 말");
  // 휴대폰을 가로로 들면 폭이 760px를 넘지만, 기기의 짧은 변은 그대로라 화면을 바꾸지 않는다.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 2, mobile: true, screenWidth: 844, screenHeight: 390, screenOrientation: { type: "landscapePrimary", angle: 90 } });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(844);
  await expect(page.locator(".mobile")).toBeVisible(); await expect(page.locator(".dock")).toHaveCount(0);
  await expect(input).toHaveText("돌리기 전에 적은 말");
  await expect(appView(page, "chat").getByRole("button", { name: "보내기" })).toBeInViewport();
  expect(await overflow(page)).toEqual({ page: 0, body: [] });
});
