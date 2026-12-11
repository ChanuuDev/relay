import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { APPS, type AppId } from "../src/web/lib/app-config";
import { cli, env, ready, record, useRelayServer } from "./web-helpers";

useRelayServer();

/** 앱 창(바탕화면 밖 별도 창)으로 띄울 수 있는 앱. */
const POPOUT: AppId[] = ["sessions", "activity", "office", "notes", "blueprint", "chat", "tasks", "board", "calendar", "files", "viewer", "calculator", "settings"];
const dock = (id: AppId) => `.dock-item[aria-label="${APPS[id].title}"]`;
const win = (id: AppId) => `.window[data-window="${id}"]`;

/** 화면의 오류와 서버가 거절한 요청을 모은다. */
function watch(page: Page) {
  const troubles: string[] = [];
  page.on("pageerror", (error) => troubles.push(error.message));
  page.on("response", (response) => { if (response.status() >= 400 && response.url().startsWith(env.url)) troubles.push(`${response.status()} ${response.url()}`); });
  return troubles;
}
/** 같은 일을 모든 창에서 한다. */
function watchAll(context: BrowserContext) {
  const troubles: string[] = [];
  context.on("weberror", (error) => troubles.push(error.error().message));
  context.on("response", (response) => { if (response.status() >= 400 && response.url().startsWith(env.url)) troubles.push(`${response.status()} ${response.url()}`); });
  return troubles;
}
/** press를 하면 새로 뜨는 app의 앱 창. 떠 있던 창을 다시 쓰면 여기서 기다리다 실패한다. */
async function opens(page: Page, app: AppId, press: () => Promise<unknown>) {
  const opening = page.waitForEvent("popup");
  await press();
  const popup = await opening;
  await expect(popup.locator(win(app))).toHaveAttribute("data-popout", "");
  expect(new URL(popup.url()).searchParams.get("window")).toBe(app);
  return popup;
}
/** 창을 처음부터 다시 불러오면 지워지는 표시를 남긴다. 돌려준 함수는 표시가 남아 있는지 알려 준다. */
async function mark(page: Page) {
  await page.evaluate(() => { (window as unknown as { stillHere?: boolean }).stillHere = true; });
  return () => page.evaluate(() => (window as unknown as { stillHere?: boolean }).stillHere === true);
}
async function send(page: Page, route: string, data: unknown) {
  const response = await page.request.post(`${env.url}${route}`, { headers: { Origin: env.url }, data });
  expect(response.ok(), `${route}: ${await response.text()}`).toBe(true);
  return response.json();
}
const seedNotes = (page: Page, notes: Record<string, string>) => send(page, "/api/v1/notes", {
  upserts: Object.entries(notes).map(([id, title], index) => ({ id, kind: "note", parentId: null, title, body: `${title} 본문`, position: null, createdAt: Date.now() + index, updatedAt: Date.now() + index })), deletes: [],
});
const newBlueprint = (title: string) => (cli(["blueprint", "create", "--title", title, "--goal", `${title}의 목표`]) as { item: { id: string } }).item.id;
/** 메모 앱에서 고른 메모의 행 */
const chosenNote = (page: Page) => page.locator('[role=treeitem][aria-selected="true"]');

/** 운영체제 창의 조작 버튼이 상단바 오른쪽 끝에 얹힌 앱 창처럼 만든다(Windows 앱·설치한 앱). */
const overlayTitlebar = (page: Page) => page.evaluate(() => {
  document.documentElement.dataset.titlebar = "overlay";
  document.documentElement.style.setProperty("--titlebar-left", "0px");
  document.documentElement.style.setProperty("--titlebar-right", "138px");
});
/** 상단바에 놓인 것끼리 겹치거나 창 조작 버튼 자리로 들어간 곳. 없어야 한다. */
const collisions = (page: Page) => page.locator(".titlebar").evaluate((bar) => {
  const limit = bar.getBoundingClientRect().right - 138;
  const parts = Array.from(bar.querySelectorAll<HTMLElement>(".window-title, .window-toolbar > *, .titlebar-right > *")).map((element) => ({ name: element.className || element.tagName, box: element.getBoundingClientRect() }))
    .filter((part) => part.box.width > 0 && part.box.height > 0);
  const found: string[] = [];
  parts.forEach((a, index) => {
    if (a.box.right > limit + 1 && a.box.top < bar.getBoundingClientRect().top + 48) found.push(`${a.name}: 창 조작 버튼과 겹침`);
    for (const b of parts.slice(index + 1)) {
      if (a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 && a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1) found.push(`${a.name} ↔ ${b.name}`);
    }
  });
  if (document.documentElement.scrollWidth > window.innerWidth) found.push("가로로 넘침");
  return found;
});

test("앱 창: 13개 앱이 저마다 창 하나를 채우고, 가장 작은 크기에서도 상단바가 넘치지 않는다", async ({ page }) => {
  test.setTimeout(180_000);
  record("s-1", "앱 창 시험 세션");
  const troubles = watch(page);
  for (const id of POPOUT) {
    const { box, min, title } = APPS[id];
    const size = box(1920, 1080);
    await page.setViewportSize({ width: size.w, height: size.h });
    await page.goto(`${env.url}/?window=${id}`);
    const view = page.locator(win(id));
    await expect(view).toHaveAttribute("data-popout", "");
    await expect(view).toHaveAttribute("data-focused", "");
    await expect(page).toHaveTitle(title);
    // 앱 하나만 있다. 메뉴바·Dock과 창 안의 조작 버튼은 운영체제 창에 맡긴다.
    await expect(page.locator(".window")).toHaveCount(1);
    await expect(page.locator(".menubar, .dock, .window-controls, .window-popout")).toHaveCount(0);
    expect(await view.locator(".window-frame").boundingBox(), id).toEqual({ x: 0, y: 0, width: size.w, height: size.h });
    if (id === "blueprint") await view.getByRole("button", { name: "첫 설계도 만들기" }).click();
    const bad: string[] = [];
    for (const [name, width, height] of [["", size.w, size.h], ["-min", min.w, min.h]] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(200);
      await overlayTitlebar(page);
      await page.waitForTimeout(300);
      await page.screenshot({ path: test.info().outputPath(`${id}${name}.png`) });
      bad.push(...(await collisions(page)).map((what) => `${id}${name}: ${what}`));
    }
    // 블루프린트의 상단바는 폭에 따라 단추 글자·분량·탭 그림을 접는다. 접히는 폭마다, 세 화면 모두에서 확인한다.
    if (id === "blueprint") for (const tab of ["수신함", "봇 목록", "캔버스"]) {
      await view.getByRole("tab", { name: tab }).click();
      for (let width = min.w; width <= 1800; width += 40) {
        await page.setViewportSize({ width, height: 600 });
        await page.waitForTimeout(40);
        await overlayTitlebar(page);
        bad.push(...(await collisions(page)).map((what) => `${id} ${tab} ${width}px: ${what}`));
      }
    }
    expect.soft(bad).toEqual([]);
  }
  expect(troubles).toEqual([]);
});

test("세션 앱 창: 찾고 고르고 새로 고쳐도 세션 창으로 남고, 서버가 거절하는 요청이 없다", async ({ page }) => {
  const troubles = watch(page);
  record("s-1", "첫째 세션");
  record("s-2", "둘째 세션");
  await page.goto(`${env.url}/?window=sessions`);
  const view = page.locator(win("sessions"));
  const rows = view.locator(".session-name");
  await expect(rows).toHaveCount(2);
  const address = () => new URL(page.url());

  // 세션을 골라도 주소에 어느 앱의 창인지 남아, 새로 고치면 통합 화면이 아니라 그 세션이 뜬다.
  await rows.filter({ hasText: "첫째 세션" }).click();
  await expect(view.locator(".detail-panel")).toContainText("첫째 세션");
  expect(address().pathname).toMatch(/^\/sessions\//);
  expect(address().searchParams.get("window")).toBe("sessions");
  expect(address().searchParams.get("back")).toBe("/");
  await page.reload();
  await expect(view).toHaveAttribute("data-popout", "");
  await expect(view.locator(".detail-panel")).toContainText("첫째 세션");
  await expect(page.locator(".dock")).toHaveCount(0);
  await expect(page).toHaveTitle("세션");
  await page.goBack();
  await expect(view.locator(".detail-panel")).toHaveCount(0);
  expect(address().pathname + address().search).toBe("/?window=sessions");

  // 찾기도 같다. `/`를 누르면 검색 칸으로 간다.
  await view.locator("#workspace").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("/");
  await expect(page.locator("#search")).toBeFocused();
  await page.keyboard.type("둘째");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveText(["둘째 세션"]);
  expect(address().searchParams.get("q")).toBe("둘째");
  expect(address().searchParams.get("window")).toBe("sessions");
  await page.reload();
  await expect(view).toHaveAttribute("data-popout", "");
  await expect(rows).toHaveText(["둘째 세션"]);
  expect(troubles).toEqual([]);
});

test("Dock: 앱 창이 있는 앱은 모두 오른쪽 메뉴로 새 창을 열고, 뷰어에서 Esc를 누르면 빈 창을 남기지 않고 창이 닫힌다", async ({ page }) => {
  const troubles = watch(page);
  await ready(page);
  for (const id of POPOUT) await expect(page.locator(dock(id))).toHaveAttribute("aria-haspopup", "menu");
  for (const id of ["command", "youtube"] as const) await expect(page.locator(dock(id))).not.toHaveAttribute("aria-haspopup", "menu");

  const opening = page.waitForEvent("popup");
  await page.locator(dock("viewer")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  const viewer = await opening;
  expect(new URL(viewer.url()).search).toBe("?window=viewer");
  await viewer.locator(".viewer-stage").focus();
  const closed = viewer.waitForEvent("close");
  // 누르는 순간 창이 사라지므로 떼는 동작은 실패한다.
  await viewer.keyboard.press("Escape").catch(() => {});
  await closed;

  // 상단바의 단추로도 연다. 바탕화면 안의 창은 닫힌다.
  await page.locator(dock("calculator")).click();
  const again = page.waitForEvent("popup");
  await page.locator(win("calculator")).getByRole("button", { name: "새 창으로 열기" }).click();
  expect(new URL((await again).url()).search).toBe("?window=calculator");
  await expect(page.locator(win("calculator"))).toBeHidden();
  expect(troubles).toEqual([]);
});

test("설정 앱 창: 테마를 바꾸거나 창 배치를 초기화하면 바탕화면 창이 따라간다", async ({ page }) => {
  await ready(page);
  await page.locator(win("sessions")).getByRole("button", { name: "세션 창 닫기" }).click();
  await expect(page.locator(win("sessions"))).toBeHidden();
  const opening = page.waitForEvent("popup");
  await page.locator(dock("settings")).click({ button: "right" });
  await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  const settings = await opening;
  const panel = settings.locator(win("settings"));
  await expect(panel).toBeVisible();

  await panel.getByLabel("라이트").check();
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  // 닫은 배치가 저장된 뒤에 초기화한다.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("relay-desktop-v1") ?? "null")?.windows?.sessions?.open)).toBe(false);
  await panel.getByRole("button", { name: "창 배치 초기화" }).click();
  await expect(page.locator(win("sessions"))).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-popout", "");
});

test("앱 창 사이: 업무에서 Tasks로, Tasks에서 메모·업무 묶음·블루프린트로 건너가고, 떠 있는 창은 다시 불러오지 않는다", async ({ page, context }) => {
  const troubles = watchAll(context);
  await seedNotes(page, { "note-design": "설계 메모", "note-extra": "참고 메모", "note-other": "딴 메모" });
  const blueprint = newBlueprint("배포 설계도");
  newBlueprint("나중 설계도");
  const task = { provider: null, status: "doing", board: true, createdAt: Date.now(), updatedAt: Date.now() };
  await send(page, "/api/v1/tasks", { upserts: [
    { ...task, id: "task-link", title: "앱 창 잇기", project: "relay", design: "note-design", blueprint, notes: ["note-extra"] },
    { ...task, id: "task-other", title: "다른 일", project: "other" },
  ], deletes: [] });

  // 업무 → Tasks: 이제 뜨는 창도 시킨 Task를 고른다.
  await page.goto(`${env.url}/?window=board`);
  const card = page.locator(".board-card", { hasText: "앱 창 잇기" });
  const tasks = await opens(page, "tasks", async () => {
    await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Tasks에서 열기" }).click();
  });
  await expect(tasks.getByLabel("Task 제목")).toHaveValue("앱 창 잇기");
  const form = tasks.locator(".planner-form");

  // Tasks → 메모. 그다음 메모는 떠 있는 창에서 바로 바뀐다.
  const notes = await opens(tasks, "notes", () => form.locator('.planner-chip[data-kind="note"]', { hasText: "참고 메모" }).locator(".planner-chip-open").click());
  await expect(chosenNote(notes)).toContainText("참고 메모");
  const notesStays = await mark(notes);
  const before = context.pages().length;
  await form.locator('[data-field="design"] .planner-chip-open').click();
  await expect(chosenNote(notes)).toContainText("설계 메모");
  // 바탕화면 밖 다른 창에서 열어도 같은 창이다.
  await page.locator(".board-card", { hasText: "다른 일" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Tasks에서 열기" }).click();
  await expect(tasks.getByLabel("Task 제목")).toHaveValue("다른 일");
  await page.keyboard.press("Escape");
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Tasks에서 열기" }).click();
  await expect(tasks.getByLabel("Task 제목")).toHaveValue("앱 창 잇기");
  expect(context.pages()).toHaveLength(before);
  expect(await notesStays()).toBe(true);

  // Tasks → 업무 묶음: 이 설계의 Task만 보인다. Tasks → 블루프린트: 그 설계도가 열린다.
  const board = await opens(tasks, "board", () => form.locator(".planner-bundle-link").click());
  await expect(board.locator(".board-card")).toHaveText([/앱 창 잇기/]);
  const canvas = await opens(tasks, "blueprint", () => form.locator('.planner-chip[data-kind="blueprint"] .planner-chip-open').click());
  await expect(canvas.locator(".bp-node", { hasText: "배포 설계도의 목표" })).toBeVisible();
  expect(troubles).toEqual([]);
});

test("앱 창 사이: 잔디와 사무실에서 누른 세션이 세션 앱 창 하나에서 열린다", async ({ page, context }) => {
  const troubles = watchAll(context);
  record("s-1", "첫째 세션");
  record("s-2", "둘째 세션");
  await page.goto(`${env.url}/?window=activity`);
  const today = page.locator(".activity-session");
  await expect(today).toHaveCount(2);
  const sessions = await opens(page, "sessions", () => today.filter({ hasText: "둘째 세션" }).click());
  await expect(sessions.locator(".detail-panel")).toContainText("둘째 세션");
  const stays = await mark(sessions);
  await today.filter({ hasText: "첫째 세션" }).click();
  await expect(sessions.locator(".detail-panel")).toContainText("첫째 세션");

  // 다른 앱 창으로 옮겨 가 처음 여는 것이어도 떠 있는 세션 창을 다시 쓴다.
  await page.goto(`${env.url}/?window=office`);
  await page.locator("[data-office-agent]", { hasText: "둘째 세션" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "세션 상세 열기" }).click();
  await expect(sessions.locator(".detail-panel")).toContainText("둘째 세션");
  expect(await stays()).toBe(true);
  expect(context.pages()).toHaveLength(2);
  expect(troubles).toEqual([]);
});

test("앱 창 사이: 메모를 블루프린트에 더하고, 수신함 알림을 누르면 블루프린트 창이 열리며, 응답을 메모로 저장해 연다", async ({ page, context }) => {
  const troubles = watchAll(context);
  await seedNotes(page, { "note-server": "서버 구조 메모" });
  await page.goto(`${env.url}/?window=notes`);
  const canvas = await opens(page, "blueprint", async () => {
    await page.getByRole("treeitem", { name: "서버 구조 메모" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "블루프린트에 노드 추가" }).click();
  });
  await expect(canvas.locator(".bp-node", { hasText: "서버 구조 메모" })).toBeVisible();
  const stays = await mark(canvas);

  // 봇의 응답이 오면 메모 창에도 알림이 뜬다. 누르면 떠 있는 블루프린트 창이 수신함에서 그 응답을 보인다.
  await send(page, "/api/v1/inbox", { senderName: "점검 봇", subject: "점검을 마쳤습니다", body: "모두 **정상**입니다.", state: "finished" });
  const toast = page.locator(".inbox-toast", { hasText: "점검을 마쳤습니다" });
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await toast.locator(".inbox-toast-main").click();
  const reader = canvas.locator(".bp-inbox-reader");
  await expect(reader.locator("h2").first()).toHaveText("점검을 마쳤습니다");
  await expect(toast).toHaveCount(0);

  // 응답을 메모로 저장하면 막 만든 메모가 메모 창에서 열린다(서버에 저장되기 전이어도).
  const notes = await opens(canvas, "notes", () => canvas.getByRole("button", { name: "메모로 저장" }).click());
  await expect(chosenNote(notes)).toContainText("점검을 마쳤습니다");
  await expect(notes.locator(".notes-editor, .ProseMirror").first()).toContainText("모두 정상입니다.");
  expect(await stays()).toBe(true);
  expect(troubles).toEqual([]);
});

test("앱 창 사이: 채팅에 붙인 메모·파일·폴더·세션·블루프린트를 누르면 저마다의 앱 창에서 열린다", async ({ page, context }) => {
  test.setTimeout(90_000);
  const troubles = watchAll(context);
  const bot = createServer((request, response) => { request.resume(); request.on("end", () => { response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ reply: "확인했습니다." })); }); });
  await new Promise<void>((resolve) => bot.listen(0, "127.0.0.1", resolve));
  try {
    const folder = path.join(realpathSync(env.dir), "자료");
    mkdirSync(folder);
    const guide = path.join(folder, "안내.md"), archive = path.join(folder, "묶음.zip");
    writeFileSync(guide, "# 안내 글\n");
    writeFileSync(archive, "PK");
    await seedNotes(page, { "note-plan": "배포 계획" });
    const blueprint = newBlueprint("배포 설계도");
    record("s-chat", "배포 스크립트 정리");
    await send(page, "/api/v1/bots/profiles", { upsert: { adapterId: "webhook", name: "시험 봇", url: `http://127.0.0.1:${(bot.address() as AddressInfo).port}/hook` } });
    const { items } = await (await page.request.get(`${env.url}/api/v1/chats/bots?refresh=1`)).json() as { items: Array<{ id: string; adapterId: string; name: string }> };
    const target = items.find((item) => item.name === "시험 봇")!;
    const start = (text: string, attachments: unknown[] = []) => send(page, "/api/v1/chats", { target: { adapterId: target.adapterId, targetId: target.id }, text, attachments }) as Promise<{ thread: { id: string } }>;
    const { thread } = await start("자료를 보고 정리해 주세요", [
      { kind: "note", name: "배포 계획", id: "note-plan" }, { kind: "file", name: "안내.md", path: guide }, { kind: "file", name: "묶음.zip", path: archive },
      { kind: "directory", name: "자료", path: folder }, { kind: "session", name: "배포 스크립트 정리", id: "s-chat", provider: "openai" }, { kind: "blueprint", name: "배포 설계도", id: blueprint },
    ]);
    await start("나중에 시작한 채팅");

    // 다른 창이 채팅 창에 그 채팅을 보라고 했다.
    await page.goto(`${env.url}/?window=calculator`);
    await page.evaluate((id) => localStorage.setItem("relay-intent:chat", JSON.stringify([{ id: "letter", at: Date.now(), to: "chat", what: { thread: id } }])), thread.id);
    await page.goto(`${env.url}/?window=chat`);
    const mine = page.locator('.chat-msg[data-role="user"]');
    await expect(mine).toContainText("자료를 보고 정리해 주세요");
    expect(await page.evaluate(() => localStorage.getItem("relay-intent:chat"))).toBeNull();
    const chip = (name: string) => mine.getByRole("button", { name: `${name} 열기` });

    const notes = await opens(page, "notes", () => chip("Relay 메모 배포 계획").click());
    await expect(chosenNote(notes)).toContainText("배포 계획");
    const viewer = await opens(page, "viewer", () => chip("안내.md").click());
    await expect(viewer.locator(".viewer-prose h1")).toHaveText("안내 글");
    const files = await opens(page, "files", () => chip("묶음.zip").click());
    await expect(files.locator('[role=option][aria-selected="true"]')).toContainText("묶음.zip");
    await expect(files.locator(".files-crumb[aria-current=location]")).toHaveText("자료");
    // 떠 있는 탐색기를 다른 폴더로 보냈다가 폴더 칩으로 되돌린다.
    await files.getByRole("button", { name: "위로" }).first().click();
    await expect(files.locator(".files-crumb[aria-current=location]")).not.toHaveText("자료");
    const filesStays = await mark(files);
    await chip("자료").click();
    await expect(files.locator(".files-crumb[aria-current=location]")).toHaveText("자료");
    expect(await filesStays()).toBe(true);
    const sessions = await opens(page, "sessions", () => chip("배포 스크립트 정리").click());
    await expect(sessions.locator(".detail-panel")).toContainText("배포 스크립트 정리");
    const canvas = await opens(page, "blueprint", () => chip("배포 설계도").click());
    await expect(canvas.locator(".bp-node", { hasText: "배포 설계도의 목표" })).toBeVisible();

    // 메모 창에서 지운 메모는 열 수 없다고 채팅 창이 알린다.
    await send(page, "/api/v1/notes", { upserts: [], deletes: ["note-plan"] });
    await expect(async () => {
      await chip("Relay 메모 배포 계획").click();
      await expect(page.getByText("메모를 찾지 못했습니다. 지워졌을 수 있습니다.").first()).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    expect(troubles).toEqual([]);
  } finally { bot.close(); }
});

test("앱 창 사이: 파일 탐색기에서 연 그림이 뷰어 앱 창에 뜨고, 앞뒤 그림을 오가며, 옮긴 그림은 뷰어에서 빠진다", async ({ page, context }) => {
  const troubles = watchAll(context);
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const folder = path.join(realpathSync(env.dir), "그림 폴더");
  mkdirSync(path.join(folder, "보관"), { recursive: true });
  for (const name of ["하나.png", "둘.png", "셋.png"]) writeFileSync(path.join(folder, name), PNG);
  writeFileSync(path.join(folder, "메모.txt"), "글\n");
  // 시험은 이 PC의 파일 클립보드를 바꾸지 않는다.
  await context.route("**/api/v1/files/clipboard", (route) => route.fulfill({ json: { schemaVersion: 1, copied: route.request().postDataJSON().paths.length } }));
  await page.goto(`${env.url}/?window=files`);
  await page.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
  await page.getByRole("textbox", { name: "경로" }).fill(folder);
  await page.keyboard.press("Enter");
  const row = (name: string) => page.locator(".files-list [role=option]", { hasText: name });
  const viewer = await opens(page, "viewer", () => row("둘.png").dblclick());
  const bar = viewer.locator(".titlebar");
  await expect(bar).toContainText("둘.png");
  await expect(viewer.locator(".viewer-count")).toHaveText(/ \/ 3$/);
  const stays = await mark(viewer);
  await row("셋.png").dblclick();
  await expect(bar).toContainText("셋.png");
  await row("하나.png").dblclick();
  await expect(bar).toContainText("하나.png");

  // 열어 둔 그림을 다른 폴더로 옮기면 뷰어가 그 그림을 닫고 앞뒤 목록에서도 뺀다.
  await row("하나.png").click();
  await page.keyboard.press("Control+x");
  await row("보관").dblclick();
  await expect(page.locator(".files-crumb[aria-current=location]")).toHaveText("보관");
  await page.locator(".files-list").focus();
  await page.keyboard.press("Control+v");
  await expect(page.locator(".files-toast")).toContainText("1개를 옮겼습니다.");
  expect(existsSync(path.join(folder, "보관", "하나.png"))).toBe(true);
  await expect(viewer.locator(".viewer-empty")).toContainText("열린 파일이 없습니다");
  expect(await stays()).toBe(true);
  expect(troubles).toEqual([]);
});

test("앱 창 사이: 설정은 시킨 자리로 가고, 오래된 쪽지는 버리며, 새 창이 막히면 까닭을 알리고 쪽지를 남기지 않는다", async ({ page }) => {
  await send(page, "/api/v1/tasks", { upserts: [{ id: "task-1", title: "막힌 창", project: "", provider: null, status: "todo", board: true, createdAt: Date.now(), updatedAt: Date.now() }], deletes: [] });
  await page.setViewportSize({ width: 560, height: 360 });
  const letter = (app: string, what: unknown, age = 0) => page.evaluate(([app, what, age]) => {
    localStorage.setItem(`relay-intent:${app as string}`, JSON.stringify([{ id: crypto.randomUUID(), at: Date.now() - (age as number), to: app, what }]));
  }, [app, what, age] as const);
  await page.goto(`${env.url}/?window=calculator`);
  await letter("settings", { anchor: "settings-shell" });
  await page.goto(`${env.url}/?window=settings`);
  await expect(page.locator("#settings-shell")).toBeFocused();
  await expect(page.locator("#settings-shell")).toBeInViewport();
  await letter("settings", { anchor: "settings-shell" }, 31_000);
  await page.reload();
  await expect(page.getByLabel("다크")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator("#settings-shell")).not.toBeFocused();

  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`${env.url}/?window=board`);
  await page.evaluate(() => { window.open = () => null; });
  await page.locator(".board-card", { hasText: "막힌 창" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Tasks에서 열기" }).click();
  await expect(page.locator("#copy-status")).toContainText("브라우저가 새 창을 막았습니다");
  expect(await page.evaluate(() => localStorage.getItem("relay-intent:tasks"))).toBeNull();
});

test.describe("옛 Windows 앱에서", () => {
  // 메모와 채팅만 앱 창으로 띄울 줄 아는 1.20.0~1.21.1.
  test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Relay/1.20.0 Electron/38.8.6 Safari/537.36" });

  test("앱 창으로 띄울 수 없는 앱은 브라우저로 넘기지 않고 Relay 안에서 열며 까닭을 알린다", async ({ page, context }) => {
    await page.addInitScript(() => { document.documentElement.dataset.desktopStartup = "1"; });
    await ready(page);
    await page.evaluate(() => { document.documentElement.dataset.desktopStartup = "1"; });
    await page.locator(dock("calculator")).click({ button: "right" });
    await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
    await expect(page.locator(win("calculator"))).toBeVisible();
    await expect(page.locator("#copy-status")).toContainText("설치한 Relay 앱이 옛 버전이라");
    expect(context.pages()).toHaveLength(1);
    await page.screenshot({ path: test.info().outputPath("popout-outdated.png") });
  });
});
