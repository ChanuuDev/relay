import { test, expect, type Page } from "@playwright/test";
import { clipboardText, env, fakeBuild, grantClipboard, ready, record, useRelayServer } from "./web-helpers";

useRelayServer();

const dock = (name: string) => `.dock-item[aria-label="${name}"]`;
const win = (id: string) => `.window[data-window="${id}"]`;
const themeClass = (page: Page) => page.evaluate(() => document.documentElement.className);
const box = async (page: Page, selector: string) => {
  const rect = await page.locator(selector).boundingBox();
  if (!rect) throw new Error(`no box for ${selector}`);
  return rect;
};
/** 여는 애니메이션이 끝나 위치가 멈출 때까지 기다린다. 부하가 크면 애니메이션 도중 잰 자리를 누르다 빗나간다. */
const settled = async (page: Page, selector: string) => {
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await box(page, selector));
    const same = now === last; last = now; return same;
  }, { intervals: [100] }).toBe(true);
};

test("기본 테마는 다크, 토글과 시스템 모드가 저장된다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("theme", "테마 확인");
  await ready(page);
  expect(await themeClass(page)).toContain("dark");
  expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe("dark");
  const luminance = await page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector(".menubar")!).backgroundColor.match(/[\d.]+/g)!.map(Number);
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  });
  expect(luminance).toBeLessThan(90);
  await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
  await expect.poll(() => themeClass(page)).toContain("light");
  expect(await page.evaluate(() => localStorage.getItem("relay-theme"))).toBe("light");
  await page.reload();
  await expect.poll(() => themeClass(page)).toContain("light");
  // 설정 창의 시스템 옵션은 운영체제 설정을 따른다.
  await page.locator(dock("설정")).click();
  await page.getByLabel("시스템", { exact: true }).check();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => themeClass(page)).toContain("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => themeClass(page)).toContain("light");
  expect(errors).toEqual([]);
});

test("배경화면·Dock 아이콘·서체가 실행 파일에서 제공된다", async ({ page }) => {
  record("assets", "자산 확인");
  await ready(page);
  for (const [path, type] of [["/wallpaper-dark.jpg", "image/jpeg"], ["/wallpaper-light.jpg", "image/jpeg"], ["/wallpapers/aurora.jpg", "image/jpeg"],
    ["/icons/sessions.png", "image/png"], ["/icons/office.png", "image/png"], ["/office/kit-night.png", "image/png"], ["/office/floors-night.png", "image/png"], ["/office/backdrop-night.webp", "image/webp"], ["/office/worker.png", "image/png"], ["/office/badges.png", "image/png"], ["/office/pets.png", "image/png"],
    ["/fonts/PretendardVariable.woff2", "font/woff2"], ["/fonts/JetBrainsMono-latin.woff2", "font/woff2"], ["/fonts/JetBrainsMono-latin-italic.woff2", "font/woff2"]] as const) {
    const response = await page.request.get(env.url + path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["content-type"], path).toBe(type);
  }
  expect(await page.evaluate(() => document.fonts.check('13px "Pretendard Variable"'))).toBe(true);
  // 기본 바탕화면은 그래파이트 색상이라 사진을 켜지 않는다. 낮과 밤을 고르면 테마에 따라 사진이 바뀐다.
  await expect(page.locator(".wallpaper")).toHaveAttribute("data-color", "graphite");
  await expect(page.locator(".wallpaper-image[data-active]")).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("relay-wallpaper", JSON.stringify({ kind: "dynamic" })));
  await page.reload();
  const active = page.locator(".wallpaper-image[data-active]");
  await expect(active).toHaveAttribute("src", "/wallpaper-dark.jpg");
  await expect.poll(() => active.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
  await expect(active).toHaveAttribute("src", "/wallpaper-light.jpg");
  await expect.poll(() =>
    page.locator(".dock-item img").evaluateAll((images) => images.length === 17 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0))
  ).toBe(true);
});

test("Dock은 포인터 주변 아이콘을 확대하고 원래 크기로 복귀하며 키보드로 앱을 연다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("dock", "Dock 확대 확인");
  await ready(page);
  const initial = await box(page, dock("명령"));
  expect(initial.width).toBe(48);
  await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
  await expect.poll(async () => (await box(page, dock("명령"))).width).toBeGreaterThan(76);
  await expect.poll(async () => (await box(page, dock("잔디"))).width).toBeGreaterThan(52);
  expect((await box(page, dock("설정"))).width).toBeLessThan((await box(page, dock("잔디"))).width);
  const label = page.locator(".dock-tip").filter({ hasText: /^명령$/ });
  await expect(label).toBeVisible();
  await expect.poll(async () => {
    const icon = await box(page, dock("명령"));
    const tip = await label.boundingBox();
    return tip ? Math.abs(tip.x + tip.width / 2 - icon.x - icon.width / 2) : Infinity;
  }).toBeLessThan(2);
  await page.screenshot({ path: test.info().outputPath("dock-magnified-dark.png") });
  await page.mouse.move(0, 0);
  await expect.poll(async () => Math.abs((await box(page, dock("명령"))).width - 48)).toBeLessThan(.1);
  await expect(label).toHaveCount(0);
  await page.locator(dock("계산기")).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(dock("설정"))).toBeFocused();
  await expect(page.locator(".dock-tip").filter({ hasText: /^설정$/ })).toBeVisible();
  await expect.poll(async () => (await box(page, dock("설정"))).width).toBeGreaterThan(76);
  await page.keyboard.press("Enter");
  await expect(page.locator(win("settings"))).toBeVisible();
  expect(errors).toEqual([]);
});

test("Dock 위에서 움직이는 동안 라벨은 하나로 끊기지 않고, 커진 아이콘은 최대화한 창을 덮지 않는다", async ({ page }) => {
  record("dock-label", "라벨 확인");
  await ready(page);
  await page.locator(`${win("sessions")} .window-title`).dblclick();
  await expect(page.locator(win("sessions"))).toHaveAttribute("data-maximized", "");
  const windowBottom = await page.locator(win("sessions")).evaluate((element) => element.getBoundingClientRect().bottom);
  const bar = await box(page, ".dock-bar");
  const y = bar.y + bar.height / 2;
  await page.mouse.move(bar.x + 20, y);
  await expect(page.locator(".dock-tip")).toHaveCount(1);
  // 아이콘 사이 틈을 지나도 라벨은 사라지거나 둘로 겹치지 않고, 가장 가까운 아이콘 이름으로 바뀐다.
  const seen = new Set<string>();
  let highest = Infinity;
  for (let x = bar.x + 20; x <= bar.x + bar.width - 20; x += 9) {
    await page.mouse.move(x, y);
    const state = await page.evaluate(() => ({
      tips: Array.from(document.querySelectorAll<HTMLElement>(".dock-tip")).map((tip) => ({ text: tip.textContent ?? "", opacity: Number(getComputedStyle(tip).opacity) })),
      top: Math.min(...Array.from(document.querySelectorAll(".dock-item img")).map((image) => image.getBoundingClientRect().top)),
    }));
    expect(state.tips).toHaveLength(1);
    seen.add(state.tips[0]!.text);
    highest = Math.min(highest, state.top);
  }
  expect([...seen].sort()).toEqual([...DOCK_NAMES].sort());
  expect(highest).toBeGreaterThanOrEqual(windowBottom);
  // 라벨은 아래 창 글자가 비치는 유리가 아니다.
  expect(await page.locator(".dock-tip").evaluate((tip) => getComputedStyle(tip).backdropFilter)).toBe("none");
  // 눌러서 생긴 초점은 포인터가 떠나면 라벨을 남기지 않는다.
  await page.locator(dock("설정")).click();
  await page.mouse.move(0, 400);
  await expect(page.locator(".dock-tip")).toHaveCount(0);
});

test("동작 줄이기 설정을 켜면 확대 중인 Dock도 즉시 고정 크기로 돌아간다", async ({ page }) => {
  record("dock-reduced", "Dock 접근성 확인");
  await ready(page);
  const initial = await box(page, dock("명령"));
  await page.mouse.move(initial.x + initial.width / 2, initial.y + initial.height / 2);
  await expect.poll(async () => (await box(page, dock("명령"))).width).toBeGreaterThan(76);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => page.locator(".dock-item").evaluateAll(items => items.every(item => item.getBoundingClientRect().width === 48))).toBe(true);
  expect((await box(page, ".dock-row")).height).toBe(64);
  await page.locator(dock("설정")).hover();
  expect((await box(page, dock("설정"))).width).toBe(48);
  await page.locator(dock("설정")).click();
  await expect(page.locator(win("settings"))).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator(".dock-item img").evaluateAll(images => images.map(image => image.getBoundingClientRect().width))).toEqual(Array(19).fill(32));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(() => page.locator(".dock-item img").evaluateAll(images => images.map(image => image.getBoundingClientRect().width))).toEqual(Array(19).fill(48));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator(".dock-row")).not.toHaveAttribute("data-static", "");
  const restored = await box(page, dock("명령"));
  await page.mouse.move(restored.x + restored.width / 2, restored.y + restored.height / 2);
  await expect.poll(async () => (await box(page, dock("명령"))).width).toBeGreaterThan(76);
});

const DOCK_NAMES = ["세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "뷰어", "계산기", "설정", "YouTube"];
const dockNames = (page: Page) => page.locator(".dock-item").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
const storedDock = async (page: Page) => JSON.parse(await page.evaluate(() => localStorage.getItem("relay-dock-order") ?? "null")) as string[] | null;
const centerOf = async (page: Page, selector: string) => {
  const rect = await box(page, selector);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};
/** 미끄러지거나 내려앉는 아이콘이 하나도 없다. */
const dockAtRest = (page: Page) => page.locator(".dock-item").evaluateAll((items) => items.every((item) => !(item as HTMLElement).style.transform));
/** 이웃이 모두 비켜 섰다: 끄는 아이콘의 빈자리(레이아웃 자리)와 다른 아이콘이 서로 겹치지 않고 간격을 지킨다. */
const gapIsClear = (page: Page) => page.locator(".dock-item").evaluateAll((items) => {
  const spans = items.map((item) => {
    const rect = item.getBoundingClientRect();
    const x = new DOMMatrixReadOnly(getComputedStyle(item).transform).m41;
    return item.hasAttribute("data-dragging") ? { left: rect.left - x, right: rect.right - x, moving: false } : { left: rect.left, right: rect.right, moving: Math.abs(x) > 0.1 };
  });
  return spans.every((span, index) => !span.moving && (index === 0 || span.left >= spans[index - 1]!.right + 8));
});
/** 놓기 직전부터 1.2초 동안 아이콘 중심을 프레임마다 적는다. 놓기 전 프레임이 몇 장 쌓인 뒤에 돌아온다. */
const recordPath = async (page: Page, selector: string) => {
  await page.evaluate((selector) => {
    const item = document.querySelector(selector)!;
    const trace = { done: false, points: [] as { x: number; y: number; t: number }[] };
    (window as unknown as { __dockPath: typeof trace }).__dockPath = trace;
    const start = performance.now();
    requestAnimationFrame(function tick() {
      const rect = item.getBoundingClientRect();
      trace.points.push({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, t: performance.now() });
      if (performance.now() - start < 1200) requestAnimationFrame(tick); else trace.done = true;
    });
  }, selector);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dockPath: { points: unknown[] } }).__dockPath.points.length)).toBeGreaterThan(2);
};
const recordedPath = async (page: Page) => {
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dockPath: { done: boolean } }).__dockPath.done)).toBe(true);
  return page.evaluate(() => (window as unknown as { __dockPath: { points: { x: number; y: number; t: number }[] } }).__dockPath.points);
};

test("Dock 아이콘을 끌면 이웃이 비켜 서고, 놓은 순서가 새로 고침 뒤에도 남으며, 짧게 누르면 그대로 연다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("dock-order", "Dock 순서 확인");
  await ready(page);
  expect(await dockNames(page)).toEqual(DOCK_NAMES);
  // 문턱(4px) 안에서 떼면 클릭이다: 앱이 열리고 순서는 그대로다.
  const calculator = await centerOf(page, dock("계산기"));
  await page.mouse.move(calculator.x, calculator.y);
  await page.mouse.down();
  await page.mouse.move(calculator.x + 3, calculator.y);
  await page.mouse.up();
  await expect(page.locator(win("calculator"))).toBeVisible();
  expect(await dockNames(page)).toEqual(DOCK_NAMES);
  expect(await storedDock(page)).toBeNull();

  // 설정을 맨 앞으로 끈다(막대 왼쪽 끝을 지나쳐도 Dock 높이면 안이다). 끄는 동안 순서가 바로 바뀌어 빈자리가 생기고,
  // 아이콘은 잡은 점이 포인터 밑에 있으며 라벨은 내려간다.
  const bar = await box(page, ".dock-bar");
  const start = await centerOf(page, dock("설정"));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 2, start.y);
  await expect(page.locator(".dock-item[data-dragging]")).toHaveCount(0);
  const to = { x: bar.x - 50, y: start.y - 8 };
  await page.mouse.move(to.x, to.y, { steps: 30 });
  await expect(page.locator(".dock-item[data-dragging]")).toHaveAttribute("aria-label", "설정");
  await expect(page.locator(".dock-tip")).toHaveCount(0);
  const moved = ["설정", ...DOCK_NAMES.filter((name) => name !== "설정")];
  expect(await dockNames(page)).toEqual(moved);
  await expect.poll(() => gapIsClear(page)).toBe(true);
  const held = await box(page, dock("설정"));
  expect(to.x).toBeGreaterThan(held.x); expect(to.x).toBeLessThan(held.x + held.width);
  expect(to.y).toBeGreaterThan(held.y); expect(to.y).toBeLessThan(held.y + held.height);
  const clip = { x: Math.max(0, bar.x - 120), y: bar.y - 120, width: bar.width + 200, height: 1000 - (bar.y - 120) };
  await page.screenshot({ path: test.info().outputPath("dock-reorder-dragging.png") });
  await page.screenshot({ path: test.info().outputPath("dock-reorder-dragging-zoom.png"), clip });

  // 놓으면 그 자리에 내려앉고 순서를 저장한다. 끈 뒤에는 click이 나지 않아 설정 창이 열리지 않는다.
  await page.mouse.up();
  await expect(page.locator(".dock-item[data-dragging]")).toHaveCount(0);
  await expect.poll(() => dockAtRest(page)).toBe(true);
  await expect(page.locator(win("settings"))).toHaveCount(0);
  expect(await dockNames(page)).toEqual(moved);
  expect(await storedDock(page)).toEqual(["settings", "sessions", "activity", "office", "command", "notes", "blueprint", "chat", "messenger", "bots", "inventory", "tasks", "board", "calendar", "files", "git", "viewer", "calculator", "youtube"]);
  await page.screenshot({ path: test.info().outputPath("dock-reorder-dropped-zoom.png"), clip });
  // 다음 포인터 움직임에 라벨이 다시 붙는다.
  const first = await centerOf(page, dock("설정"));
  await page.mouse.move(first.x, first.y);
  await expect(page.locator(".dock-tip")).toHaveText("설정");
  await page.reload();
  await expect(page.locator(".dock-item")).toHaveCount(19);
  expect(await dockNames(page)).toEqual(moved);
  expect(errors).toEqual([]);
});

test("Dock 밖에서 놓거나 Esc를 누르면 제자리로 돌아가고, Alt+←/→로도 옮기며, 저장된 순서는 지금 앱 목록에 맞춰 합친다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("dock-cancel", "Dock 취소 확인");
  await ready(page);
  const bar = await box(page, ".dock-bar");
  // 명령을 오른쪽으로 끌다가 Dock 위로 멀리 들어 올리면 빈자리가 제자리로 돌아가고 아이콘이 흐려진다.
  const command = await centerOf(page, dock("명령"));
  await page.mouse.move(command.x, command.y);
  await page.mouse.down();
  await page.mouse.move(command.x + 150, command.y, { steps: 15 });
  await expect.poll(() => dockNames(page)).not.toEqual(DOCK_NAMES);
  await page.mouse.move(command.x + 150, bar.y - 220, { steps: 12 });
  await expect.poll(() => dockNames(page)).toEqual(DOCK_NAMES);
  const face = page.locator(`${dock("명령")} .dock-icon`);
  await expect.poll(() => face.evaluate((icon) => Number(getComputedStyle(icon).opacity))).toBeLessThan(0.7);
  await expect.poll(() => gapIsClear(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("dock-reorder-outside.png") });
  // 놓으면 그 자리에서 제자리까지 끊김 없이 다가간다(커밋 순간 튀지 않는다): 멀어지지 않고, 놓은 뒤 첫 프레임은
  // 그 프레임 간격(+GSAP 시계 차이 25ms)만큼의 감속 곡선(base 220ms·power3.out)까지만 간다. 사이 프레임도 보인다.
  await recordPath(page, dock("명령"));
  await page.mouse.up();
  const path = await recordedPath(page);
  const end = path.at(-1)!;
  const distance = path.map((point) => Math.hypot(point.x - end.x, point.y - end.y));
  const trace = JSON.stringify(path.map((point, index) => [Math.round(point.t - path[0]!.t), Math.round(distance[index]!)]));
  expect(distance[0], trace).toBeGreaterThan(150);
  const held = distance.findLastIndex((value) => value >= distance[0]! - 0.5);
  for (let index = 1; index < distance.length; index++) expect(distance[index]!, trace).toBeLessThanOrEqual(distance[index - 1]! + 1);
  const firstStep = Math.min(1, (path[held + 1]!.t - path[held]!.t + 25) / 220);
  expect(1 - distance[held + 1]! / distance[0]!, trace).toBeLessThan(1 - (1 - firstStep) ** 3 + 0.05);
  expect(distance.filter((value) => value > distance[0]! * 0.05 && value < distance[0]! * 0.95).length, trace).toBeGreaterThanOrEqual(2);
  await expect.poll(() => dockAtRest(page)).toBe(true);
  expect(await face.evaluate((icon) => Number(getComputedStyle(icon).opacity))).toBe(1);
  await expect(page.locator(win("command"))).toHaveCount(0);
  expect(await dockNames(page)).toEqual(DOCK_NAMES);
  expect(await storedDock(page)).toBeNull();

  // Esc는 끄는 중에 취소한다. 버튼을 뗄 때까지 다시 끌리지 않고, 제자리에서 떼도 앱이 열리지 않는다.
  const notes = await centerOf(page, dock("메모"));
  await page.mouse.move(notes.x, notes.y);
  await page.mouse.down();
  await page.mouse.move(notes.x - 130, notes.y, { steps: 12 });
  await expect.poll(() => dockNames(page)).not.toEqual(DOCK_NAMES);
  await page.keyboard.press("Escape");
  await expect(page.locator(".dock-item[data-dragging]")).toHaveCount(0);
  expect(await dockNames(page)).toEqual(DOCK_NAMES);
  await expect.poll(() => dockAtRest(page)).toBe(true);
  const home = await centerOf(page, dock("메모"));
  await page.mouse.move(home.x, home.y, { steps: 6 });
  await expect(page.locator(".dock-item[data-dragging]")).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator(win("notes"))).toHaveCount(0);
  await expect(page.locator(win("sessions"))).toBeVisible();
  expect(await dockNames(page)).toEqual(DOCK_NAMES);

  // 실행 중 표시점은 끄는 동안 감췄다가, 내려앉은 뒤 다시 켠다. 제자리에 놓으면 저장하지 않는다.
  const sessions = await centerOf(page, dock("세션"));
  const dot = page.locator(`${dock("세션")} .dock-dot`);
  await page.mouse.move(sessions.x, sessions.y);
  await page.mouse.down();
  await page.mouse.move(sessions.x + 30, sessions.y - 6, { steps: 6 });
  await expect.poll(() => dot.evaluate((node) => Number(getComputedStyle(node).opacity))).toBe(0);
  await page.mouse.move(sessions.x, sessions.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => dockAtRest(page)).toBe(true);
  await expect.poll(() => dot.evaluate((node) => Number(getComputedStyle(node).opacity))).toBeCloseTo(0.6, 2);
  expect(await dockNames(page)).toEqual(DOCK_NAMES);
  expect(await storedDock(page)).toBeNull();

  // 키보드: 초점 둔 아이콘을 Alt+←/→로 한 칸씩 옮긴다. 초점은 따라가고 브라우저 뒤로 가기로 새지 않는다.
  const url = page.url();
  await page.locator(dock("계산기")).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect.poll(() => dockNames(page)).toEqual(["세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "계산기", "뷰어", "설정", "YouTube"]);
  await expect(page.locator(dock("계산기"))).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  await page.keyboard.press("Alt+ArrowRight");
  await expect.poll(() => dockNames(page)).toEqual(["세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "뷰어", "설정", "계산기", "YouTube"]);
  await expect(page.locator(dock("계산기"))).toBeFocused();
  expect(page.url()).toBe(url);
  await expect.poll(() => dockAtRest(page)).toBe(true);
  expect(await storedDock(page)).toEqual(["sessions", "activity", "office", "command", "notes", "blueprint", "chat", "messenger", "bots", "inventory", "tasks", "board", "calendar", "files", "git", "viewer", "settings", "calculator", "youtube"]);

  // 없어진 앱·중복·이상한 값은 버리고, 저장에 없던 앱은 기본 순서의 바로 앞 앱 뒤에 끼운다.
  await page.evaluate(() => localStorage.setItem("relay-dock-order", JSON.stringify(["youtube", "bogus", "calculator", "youtube", 7])));
  await page.reload();
  await expect(page.locator(".dock-item")).toHaveCount(19);
  expect(await dockNames(page)).toEqual(["세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "뷰어", "YouTube", "계산기", "설정"]);

  // 동작 줄이기에서도 끌기는 그대로 되고, 놓으면 남는 이동 없이 곧바로 자리 잡는다.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const youtube = await centerOf(page, dock("YouTube"));
  await page.mouse.move(youtube.x, youtube.y);
  await page.mouse.down();
  await page.mouse.move(bar.x + 24, youtube.y, { steps: 20 });
  await expect(page.locator(".dock-item[data-dragging]")).toHaveAttribute("aria-label", "YouTube");
  await page.mouse.up();
  await expect.poll(() => dockAtRest(page)).toBe(true);
  expect(await dockNames(page)).toEqual(["YouTube", "세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "뷰어", "계산기", "설정"]);
  await expect(page.locator(win("youtube"))).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("업데이트한 서버가 새 빌드로 다시 뜨면 열린 화면이 스스로 새로 고치고, 입력 중이면 끊지 않고 알린다", async ({ page }) => {
  const server = await fakeBuild(page);
  await ready(page);
  const original = await page.locator('meta[name="relay-build"]').getAttribute("content");
  expect(original).toMatch(/^[0-9a-z]+$/);
  // 입력 중에는 새로 고치지 않고 안내만 띄운다.
  await page.locator("#search").focus();
  server.build = "next-build-1";
  const notice = page.locator("#update-status");
  await expect(notice).toContainText("새 버전으로 다시 시작됐습니다", { timeout: 10000 });
  await expect(page.locator("#search")).toBeFocused();
  await page.screenshot({ path: test.info().outputPath("update-toast.png"), clip: { x: 360, y: 0, width: 720, height: 120 } });
  // 새로 고침 단추를 누르면 새 화면을 받는다.
  const reloaded = page.waitForEvent("load");
  await notice.getByRole("button", { name: "새로 고침" }).click();
  await reloaded;
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  // 입력 중이 아니면 곧바로 새로 고친다. 같은 빌드로는 한 번만 새로 고친다.
  server.build = "next-build-2";
  await page.locator("#search").blur();
  await page.waitForEvent("load", { timeout: 10000 });
  let loads = 0; page.on("load", () => { loads += 1; });
  await page.waitForTimeout(4000);
  expect(loads).toBe(0);
  await expect(page.locator("#update-status")).toHaveCount(0);
});

test("공개된 파일로 바뀐 것이 아니면 스스로 새로 고치지 않고, 누를 때만 새 화면을 받는다", async ({ page }) => {
  const server = await fakeBuild(page);
  server.approved = false;
  await ready(page);
  let loads = 0; page.on("load", () => { loads += 1; });
  server.build = "someone-elses-build";
  const notice = page.locator("#update-status");
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(3500);
  expect(loads).toBe(0);
  const reloaded = page.waitForEvent("load");
  await notice.getByRole("button", { name: "새로 고침" }).click();
  await reloaded;
});

test("데스크톱 기본 배치: Dock 열아홉 앱, 세션 창만 열린다", async ({ page }) => {
  record("layout", "기본 배치");
  await ready(page);
  await expect(page.locator(".dock-item")).toHaveCount(19);
  for (const name of ["세션", "잔디", "사무실", "명령", "메모", "블루프린트", "채팅", "Messenger", "Bots", "Inventory", "Tasks", "업무", "캘린더", "파일 탐색기", "Git", "뷰어", "계산기", "설정", "YouTube"]) await expect(page.locator(dock(name))).toBeVisible();
  await expect(page.locator(win("sessions"))).toBeVisible();
  await expect(page.locator(win("sessions"))).toHaveAttribute("data-focused", "");
  await expect(page.locator(".menubar-app")).toHaveText("세션");
  await expect(page.locator(dock("세션"))).toHaveAttribute("data-open", "");
  await expect(page.locator(".window")).toHaveCount(1);
  await expect(page.locator(dock("명령"))).not.toHaveAttribute("data-open", "");
  const sessions = await box(page, win("sessions"));
  expect(Math.round(sessions.x)).toBe(40);
  expect(Math.round(sessions.y)).toBe(44);
});

test("창 열기·최소화·최대화·닫기가 Dock 표시와 함께 동작한다", async ({ page }) => {
  record("windows", "창 조작");
  await ready(page);
  await page.locator(dock("설정")).click();
  await expect(page.locator(win("settings"))).toHaveAttribute("data-focused", "");
  await expect(page.locator(".menubar-app")).toHaveText("설정");
  await page.getByRole("button", { name: "설정 창 최소화" }).click();
  await expect(page.locator(win("settings"))).toBeHidden();
  await expect(page.locator(dock("설정"))).toHaveAttribute("data-open", "");
  await page.locator(dock("설정")).click();
  await expect(page.locator(win("settings"))).toBeVisible();
  const restored = await box(page, win("settings"));
  await page.getByRole("button", { name: "설정 창 최대화" }).click();
  const viewport = page.viewportSize()!;
  const maximized = await box(page, win("settings"));
  expect(Math.abs(maximized.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(maximized.y - 28)).toBeLessThanOrEqual(1);
  expect(Math.abs(maximized.x + maximized.width - viewport.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(maximized.y + maximized.height - (viewport.height - 104))).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "설정 창 복원" }).click();
  const back = await box(page, win("settings"));
  expect(Math.round(back.x)).toBe(Math.round(restored.x));
  expect(Math.round(back.width)).toBe(Math.round(restored.width));
  await page.getByRole("button", { name: "설정 창 닫기" }).click();
  await expect(page.locator(win("settings"))).toHaveCount(0);
  await expect(page.locator(dock("설정"))).not.toHaveAttribute("data-open", "");
});

test("상단바 드래그로 창을 옮기면 위치가 저장되고, 입력에서는 움직이지 않는다", async ({ page }) => {
  record("drag", "드래그 확인");
  await ready(page);
  const before = await box(page, win("sessions"));
  const title = await box(page, `${win("sessions")} .window-title`);
  const from = { x: title.x + title.width / 2, y: title.y + title.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 120, from.y + 80, { steps: 12 });
  await page.mouse.up();
  const moved = await box(page, win("sessions"));
  expect(Math.round(moved.x - before.x)).toBe(120);
  expect(Math.round(moved.y - before.y)).toBe(80);
  await page.waitForTimeout(400); // 배치 저장 디바운스
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await settled(page, "#search");
  const reloaded = await box(page, win("sessions"));
  expect(Math.round(reloaded.x)).toBe(Math.round(moved.x));
  expect(Math.round(reloaded.y)).toBe(Math.round(moved.y));
  // 도구 줄의 검색 입력에서 끌면 창은 그대로다.
  const search = await box(page, "#search");
  await page.mouse.move(search.x + 20, search.y + search.height / 2);
  await page.mouse.down();
  await page.mouse.move(search.x + 140, search.y + search.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  const still = await box(page, win("sessions"));
  expect(Math.round(still.x)).toBe(Math.round(reloaded.x));
  // 상단바 더블클릭은 최대화 토글이다.
  await page.locator(`${win("sessions")} .window-title`).dblclick();
  await expect(page.locator(win("sessions"))).toHaveAttribute("data-maximized", "");
  await page.locator(`${win("sessions")} .window-title`).dblclick();
  await expect(page.locator(win("sessions"))).not.toHaveAttribute("data-maximized", "");
});

test("상세 패널이 있어도 우측 테두리 안팎에서 창 너비를 조절하고 저장한다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  record("resize", "우측 크기 조절 확인");
  await ready(page);
  await page.getByRole("link", { name: "우측 크기 조절 확인", exact: true }).click();
  await expect(page.locator(".detail-header h2")).toHaveText("우측 크기 조절 확인");
  for (const offset of [-2, 8]) {
    const before = await box(page, win("sessions"));
    const x = before.x + before.width + offset, y = before.y + before.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await box(page, win("sessions"))).width - before.width)).toBe(60);
    const after = await box(page, win("sessions"));
    expect({ x: after.x, y: after.y, height: after.height }).toEqual({ x: before.x, y: before.y, height: before.height });
  }
  const resized = await box(page, win("sessions"));
  await page.waitForTimeout(400); // 배치 저장 디바운스
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  expect(Math.round((await box(page, win("sessions"))).width)).toBe(Math.round(resized.width));
});

test("닫거나 최소화한 세션 창은 새로고침해도 다시 뜨지 않고, 앞에 두었던 창이 앞에 남는다", async ({ page }) => {
  const { session } = record("stay-closed", "닫아 둔 창 확인");
  await ready(page);
  // 저장된 배치가 없는 첫 화면에는 세션 창이 열려 있다.
  await expect(page.locator(win("sessions"))).toBeVisible();
  await page.locator(dock("계산기")).click();
  await expect(page.locator(win("calculator"))).toBeVisible();
  await page.locator(dock("세션")).click();
  // 세션을 보다가 닫고 곧바로 새로고침한다. 주소에는 보던 세션이 남아 있다.
  await page.locator(".session-name", { hasText: "닫아 둔 창 확인" }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${session.id}`));
  await page.getByRole("button", { name: "세션 창 닫기" }).click();
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(page.locator(win("calculator"))).toBeVisible();
  await expect(page.locator(win("sessions"))).toBeHidden();
  await expect(page.locator(dock("계산기"))).toHaveAttribute("data-active", "");

  // 최소화한 것도 그대로다. 앞에 두었던 창이 앞에 있다.
  await page.locator(dock("세션")).click();
  await expect(page.locator(win("sessions"))).toBeVisible();
  await page.getByRole("button", { name: "세션 창 최소화" }).click();
  await expect(page.locator(win("sessions"))).toBeHidden();
  await page.reload();
  await expect(page.locator(win("calculator"))).toBeVisible();
  await expect(page.locator(win("sessions"))).toBeHidden();
  await page.locator(dock("세션")).click();
  await page.locator(dock("계산기")).click();
  await page.waitForTimeout(400); // 배치 저장 디바운스
  await page.reload();
  await expect(page.locator(win("sessions"))).toBeVisible();
  await expect(page.locator(dock("계산기"))).toHaveAttribute("data-active", "");

  // 모두 닫으면 빈 바탕화면으로 시작하고, 세션 주소로 들어오면 그 세션이 보인다.
  await page.getByRole("button", { name: "계산기 창 닫기" }).click();
  await page.getByRole("button", { name: "세션 창 닫기" }).click();
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(page.locator(".window:visible")).toHaveCount(0);
  await page.goto(`${env.url}/sessions/${session.id}`);
  await expect(page.locator(win("sessions"))).toBeVisible();
});

test("/ 단축키가 최소화한 세션 창을 앞으로 가져와 검색 칸에 초점을 둔다", async ({ page }) => {
  record("slash", "단축키 확인");
  await ready(page);
  await page.getByRole("button", { name: "세션 창 최소화" }).click();
  await expect(page.locator(win("sessions"))).toBeHidden();
  await page.keyboard.press("/");
  await expect(page.locator(win("sessions"))).toBeVisible();
  await expect(page.locator("#search")).toBeFocused();
});

test("명령 창은 선택한 세션의 조회 명령을 보여 주고 셸 설정을 공유한다", async ({ page, context }) => {
  record("cmd-session", "명령 창 확인");
  await grantClipboard(context);
  await ready(page);
  await page.getByRole("link", { name: "명령 창 확인" }).click();
  await page.locator(dock("명령")).click();
  const terminal = page.locator(".terminal-body");
  await expect(terminal).toContainText("relay show 'cmd-session'");
  await expect(terminal).toContainText("--provider");
  await page.getByRole("button", { name: "이 명령 복사" }).click();
  const copied = await clipboardText(page);
  expect(copied).toContain("relay show 'cmd-session'");
  await page.locator(dock("세션")).click();
  await page.getByRole("button", { name: "조회 명령 복사" }).click();
  expect(await clipboardText(page)).toBe(copied);
  await page.locator(dock("명령")).click();
  await page.locator("#command-shell-kind").selectOption("bash");
  await page.locator(dock("세션")).click();
  await expect(page.getByLabel("조회 명령 셸")).toHaveValue("bash");
});

test("메뉴바 메뉴로 테마·창·배치를 키보드로 다룰 수 있다", async ({ page }) => {
  record("menu", "메뉴 확인");
  await ready(page);
  await page.locator(".menubar-mark").click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  for (const label of ["Relay 정보…", "설정…", "다크", "라이트", "시스템", "창 배치 초기화"]) await expect(menu).toContainText(label);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".menubar-mark")).toBeFocused();
  await page.locator(".menubar-mark").click();
  await page.getByRole("menuitemradio", { name: "라이트" }).click();
  await expect.poll(() => themeClass(page)).toContain("light");
  // 창 메뉴의 닫기는 포커스 창을 닫는다.
  await page.locator(".menubar-app").click();
  await page.getByRole("menuitem", { name: "닫기" }).click();
  await expect(page.locator(win("sessions"))).toHaveCount(0);
  await page.locator(dock("세션")).click();
  await settled(page, `${win("sessions")} .window-title`);
  const title = await box(page, `${win("sessions")} .window-title`);
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + title.width / 2 + 90, title.y + title.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  expect(Math.round((await box(page, win("sessions"))).x)).not.toBe(40);
  await page.locator(".menubar-mark").click();
  await page.getByRole("menuitem", { name: "창 배치 초기화" }).click();
  const reset = await box(page, win("sessions"));
  expect(Math.round(reset.x)).toBe(40);
  expect(Math.round(reset.y)).toBe(44);
});

test("모바일에서는 창이 하나씩 최대화되고 Dock이 탭바가 된다", async ({ page }) => {
  record("mobile", "모바일 확인", "openai", "codex", "긴 한국어 요약 ".repeat(40));
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await expect(page.locator(".desktop")).toHaveAttribute("data-mobile", "");
  const sessions = await box(page, win("sessions"));
  expect(Math.round(sessions.x)).toBe(0);
  expect(Math.round(sessions.width)).toBe(390);
  expect(Math.round(sessions.y)).toBe(28);
  expect(Math.round(sessions.y + sessions.height)).toBe(844 - 64);
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(page.locator(".dock-label")).toHaveCount(19);
  expect(await page.locator(".dock-item img").evaluateAll(images => images.map(image => image.getBoundingClientRect().width))).toEqual(Array(19).fill(32));
  await page.locator(dock("설정")).click();
  await expect(page.locator(win("settings"))).toBeVisible();
  await expect(page.locator(win("sessions"))).toBeHidden();
  await page.locator(dock("세션")).click();
  await expect(page.locator(win("sessions"))).toBeVisible();
  await expect(page.locator(win("settings"))).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Resizing an already mounted dock must update its icon size in both directions.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(() => page.locator(".dock-item img").evaluateAll(images => images.map(image => image.getBoundingClientRect().width))).toEqual(Array(19).fill(48));
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator(".dock-item img").evaluateAll(images => images.map(image => image.getBoundingClientRect().width))).toEqual(Array(19).fill(32));
});

test("감사용 스크린샷: 다크·라이트·상세·모바일", async ({ page }) => {
  record("shot-1", "스크린샷 세션", "anthropic", "claude-code", "다음 대화에 넘길 작업 맥락 요약");
  record("shot-2", "두 번째 세션", "openai", "codex", "터미널에서 이어가는 작업");
  await ready(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("desktop-dark.png") });
  await page.getByRole("link", { name: "스크린샷 세션" }).click();
  await expect(page.locator(".summary")).toContainText("다음 대화에 넘길");
  await page.screenshot({ path: test.info().outputPath("desktop-detail-1440.png") });
  await page.getByRole("button", { name: "라이트 모드로 전환" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("desktop-light.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("mobile-light.png") });
  await page.getByRole("button", { name: "다크 모드로 전환" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: test.info().outputPath("mobile-dark.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("설정의 바탕화면에서 사진·색상·내 사진을 고르면 즉시 바뀌고 다시 열어도 유지된다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("wallpaper", "바탕화면 확인");
  await ready(page);
  // 창 배치 저장은 200ms 뒤에 이뤄지므로, 새로고침 뒤에는 메뉴로 설정 창을 다시 연다.
  const openPicker = async () => {
    await page.locator(".menubar-mark").click();
    await page.getByRole("menuitem", { name: "바탕화면 변경…" }).click();
    await expect(picker).toBeVisible();
  };
  const picker = page.getByRole("radiogroup", { name: "바탕화면" });
  await openPicker();
  await expect(picker.getByRole("radio", { name: "그래파이트" })).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".wallpaper")).toHaveAttribute("data-color", "graphite");
  await picker.getByRole("radio", { name: "오로라" }).click();
  await expect(page.locator(".wallpaper-photo[data-active]")).toHaveAttribute("src", "/wallpapers/aurora.jpg");
  await expect(page.locator(".wallpaper-image[data-layer][data-active]")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("relay-wallpaper"))).toBe('{"kind":"preset","id":"aurora"}');
  await page.reload();
  await expect(page.locator(".wallpaper-photo[data-active]")).toHaveAttribute("src", "/wallpapers/aurora.jpg");
  await openPicker();
  await picker.getByRole("radio", { name: "미드나이트" }).click();
  await expect(page.locator(".wallpaper")).toHaveAttribute("data-color", "midnight");
  await expect(page.locator(".wallpaper-photo")).toHaveCount(0);
  // 1×1 PNG 두 장을 내 사진으로 올리면 마지막 장이 blob: 주소로 보이고, 브라우저 저장소에 남아 새로 열어도 둘 다 유지된다.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await page.locator("#wallpaper-file").setInputFiles([{ name: "first.png", mimeType: "image/png", buffer: png }, { name: "second.png", mimeType: "image/png", buffer: png }]);
  await expect(picker.getByRole("radio", { name: "second" })).toHaveAttribute("aria-checked", "true");
  await expect(picker.getByRole("radio", { name: "first" })).toHaveAttribute("aria-checked", "false");
  // 크로스페이드 중에는 이전 사진도 잠시 켜져 있으므로 맨 위 레이어만 본다.
  await expect(page.locator(".wallpaper-photo[data-active]").last()).toHaveAttribute("src", /^blob:/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("relay-wallpaper")!))).toMatchObject({ kind: "custom", id: expect.stringMatching(/^img-/) });
  await page.reload();
  await expect(page.locator(".wallpaper-photo[data-active]")).toHaveAttribute("src", /^blob:/);
  await openPicker();
  await expect(picker.getByRole("radio", { name: "first" })).toHaveCount(1);
  await expect(picker.getByRole("radio", { name: "second" })).toHaveAttribute("aria-checked", "true");
  await picker.getByRole("radio", { name: "first" }).click();
  await expect(picker.getByRole("radio", { name: "first" })).toHaveAttribute("aria-checked", "true");
  await page.locator("#wallpaper-file").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await expect(page.locator(".settings-error")).toContainText("이미지 파일만");
  // 보고 있던 사진을 지우면 기본(그래파이트)으로 돌아가고, 다른 사진은 남는다.
  await page.getByRole("button", { name: "first 지우기" }).click();
  await expect(picker.getByRole("radio", { name: "first" })).toHaveCount(0);
  await expect(picker.getByRole("radio", { name: "second" })).toHaveCount(1);
  await expect(page.locator(".wallpaper")).toHaveAttribute("data-color", "graphite");
  await expect(picker.getByRole("radio", { name: "그래파이트" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: "second 지우기" }).click();
  await expect(picker.getByRole("radio", { name: "second" })).toHaveCount(0);
  await page.reload();
  await openPicker();
  await expect(picker.getByRole("radio", { name: /first|second/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("설정의 글자 크기는 창 안의 글자·줄 높이·줄바꿈 기준을 함께 키우고, 메뉴바·메뉴는 그대로 두며 다시 열어도 유지된다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  record("font-size", "글자 크기 확인", "anthropic", "claude-code", "두 줄로 넘어가는 긴 요약 ".repeat(8));
  await ready(page);
  const metrics = (selector: string) => page.locator(selector).first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { size: parseFloat(style.fontSize), line: parseFloat(style.lineHeight), height: element.getBoundingClientRect().height };
  });
  const toolbarWrap = () => page.locator(`${win("sessions")} .window-tools`).evaluate((element) => getComputedStyle(element).flexWrap);
  // 창 배치 저장은 200ms 뒤에 이뤄지므로, 새로고침 뒤에는 메뉴로 설정 창을 다시 연다.
  const openSettings = async () => {
    await page.locator(".menubar-mark").click();
    expect((await metrics(".menu-item")).size).toBe(13);
    await page.getByRole("menuitem", { name: "설정…" }).click();
  };
  // 글자 크기는 shadcn Select로 고른다. 목록은 body 포털에 뜨는 listbox다.
  const select = page.getByRole("combobox", { name: "글자 크기" });
  const listbox = page.getByRole("listbox");
  await openSettings();
  await expect(select).toHaveText("13px (기본)");
  await select.click();
  await expect(listbox.getByRole("option")).toHaveText(["12px", "13px (기본)", "14px", "15px", "16px", "17px", "18px"]);
  await expect(listbox.getByRole("option", { name: "13px (기본)" })).toHaveAttribute("data-state", "checked");
  expect(await metrics(".session-name")).toMatchObject({ size: 13, line: 20 });
  await listbox.getByRole("option", { name: "18px" }).click();
  await expect(listbox).toHaveCount(0);
  await expect(select).toHaveText("18px");
  await expect.poll(async () => (await metrics(".session-name")).size).toBe(18);
  expect(await page.evaluate(() => localStorage.getItem("relay-font-size"))).toBe("18");
  // 미리보기는 줄 높이와 함께 커져 두 줄 고정을 지키고, 한 줄짜리 버튼은 위아래 여백을 지킨 채 자란다.
  expect((await metrics(".session-name")).line).toBeCloseTo(20 * 18 / 13, 1);
  const summary = await metrics(".row-summary");
  expect(summary.size).toBeCloseTo(12 * 18 / 13, 1);
  expect(summary.height).toBeCloseTo(summary.line * 2, 0);
  const button = await metrics(`${win("settings")} [data-slot="button"][data-size="sm"]`);
  expect(button.height).toBeCloseTo(button.size + 15, 0);
  // 메뉴바는 운영체제 화면처럼 크기를 고정한다.
  expect((await metrics(".menubar-app")).size).toBe(13);
  expect((await metrics("#connection-state")).size).toBe(11);
  await page.screenshot({ path: test.info().outputPath("font-size-18.png") });
  // 툴바 줄바꿈 기준도 글자를 따라 넓어진다: 760px 창이 18px에서는 두 줄, 13px에서는 한 줄이다.
  await page.setViewportSize({ width: 760, height: 900 });
  await page.locator(dock("세션")).click();
  await expect.poll(toolbarWrap).toBe("wrap");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await expect.poll(async () => (await metrics(".session-name")).size).toBe(18);
  await openSettings();
  await expect(select).toHaveText("18px");
  // 키보드로도 연다. 목록 글자도 커지고, 열린 목록에서는 / 검색 단축키가 동작하지 않으며, Esc로 닫으면 버튼으로 초점이 돌아온다.
  await select.focus();
  await page.keyboard.press("Enter");
  await expect(listbox).toBeVisible();
  expect((await metrics('[data-slot="select-item"]')).size).toBe(18);
  await page.keyboard.press("/");
  await expect(page.locator("#search")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(select).toBeFocused();
  await select.click();
  await listbox.getByRole("option", { name: "13px (기본)" }).click();
  await expect.poll(async () => (await metrics(".session-name")).size).toBe(13);
  await page.setViewportSize({ width: 760, height: 900 });
  await page.locator(dock("세션")).click();
  await expect.poll(toolbarWrap).toBe("nowrap");
  expect(errors).toEqual([]);
});

test("세션·메모·파일 탐색기의 왼쪽 패널은 경계를 끌어 넓히고, 다시 열어도 남으며, 두 번 누르면 기본 폭으로 돌아간다", async ({ page }) => {
  record("split", "패널 폭 확인");
  await ready(page);
  const cases = [
    { app: "세션", id: "sessions", side: ".list-panel", base: 340 },
    { app: "메모", id: "notes", side: ".notes-sidebar", base: 256 },
    { app: "파일 탐색기", id: "files", side: ".files-sidebar", base: 240 },
  ];
  const width = async (id: string, side: string) => Math.round((await box(page, `${win(id)} ${side}`)).width);
  // 픽셀 반올림 차이는 1px까지 같은 폭으로 본다.
  const near = async (id: string, side: string, value: number) => Math.abs((await width(id, side)) - value) <= 1;
  for (const { app, id, side, base } of cases) {
    await page.locator(dock(app)).click();
    await expect(page.locator(win(id))).toHaveAttribute("data-focused", "");
    // 창이 떠오르는 동안은 크기가 작으므로 다 뜰 때까지 기다린다.
    await expect.poll(() => near(id, side, base)).toBe(true);
    const handle = page.locator(`${win(id)} .split-handle`);
    await expect(handle).toHaveAttribute("role", "separator");
    const edge = await box(page, `${win(id)} .split-handle`);
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + 60, edge.y + edge.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => near(id, side, base + 60)).toBe(true);
  }
  // 창마다 따로 기억한다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  for (const { app, id, side, base } of cases) {
    await page.locator(dock(app)).click();
    await expect.poll(() => near(id, side, base + 60)).toBe(true);
  }
  // 창 크기를 바꿔도 왼쪽 폭은 그대로다.
  await page.locator(`${win("files")} .window-title`).dblclick();
  await expect(page.locator(win("files"))).toHaveAttribute("data-maximized", "");
  await expect.poll(() => near("files", ".files-sidebar", 300)).toBe(true);
  // 키보드로도 옮기고, 두 번 누르면 기본 폭
  await page.locator(`${win("files")} .split-handle`).focus();
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => width("files", ".files-sidebar")).toBeLessThan(300);
  await page.locator(`${win("files")} .split-handle`).dblclick();
  await expect.poll(() => near("files", ".files-sidebar", 240)).toBe(true);
  // 최소 폭 아래로는 줄지 않는다.
  const edge = await box(page, `${win("files")} .split-handle`);
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x - 300, edge.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => near("files", ".files-sidebar", 168)).toBe(true);
});
