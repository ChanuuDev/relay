import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, useFakeAgents } from "./chat-helpers";
import { appView, fingers, openMobile, phone, seedChat } from "./mobile-helpers";
import { env, ready, shot } from "./web-helpers";

useFakeAgents();
test.use(phone());

async function conversation(page: Page, text: string) {
  const { id } = await seedChat(page, [text]);
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  const chat = appView(page, "chat");
  await expect(chat.locator(".chat-reply")).toBeVisible();
  return chat;
}

test("모바일 서브에이전트 표시를 눌러 대화를 바꾸고 닫아도 입력은 유지된다", async ({ page }) => {
  const chat = await conversation(page, "작업 준비");
  const input = chat.getByLabel("보낼 말");
  await input.fill("의상과 신발을 확인해 주세요 #agents");
  await chat.getByRole("button", { name: "보내기", exact: true }).tap();
  const bar = chat.locator(".subagent-bar");
  await expect(bar).toContainText("2명 작업 중", { timeout: 25_000 });
  await input.fill("이어서 확인할 내용");
  expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await bar.tap();
  const dialog = page.getByRole("dialog", { name: /서브에이전트/ });
  await expect(dialog).toContainText("의상 메시");
  await dialog.getByRole("button", { name: /Aristotle/ }).tap();
  await expect(dialog).toContainText("발목의 연결 부분");
  await shot(page, "subagent-mobile");
  await dialog.getByRole("button", { name: "작업 기록 닫기" }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(input).toContainText("이어서 확인할 내용");
  await chat.getByRole("button", { name: "말 더하기" }).tap();
  await expect(bar).toContainText("1명 실패");
});

async function zoom(page: Page, canvas: Locator) {
  const gesture = await fingers(page);
  const { x, y, width, height } = (await canvas.boundingBox())!;
  const cx = x + width / 2, cy = y + height / 2;
  const start = await page.evaluate(() => window.visualViewport!.scale);
  const image = canvas.locator("img");
  const before = (await image.boundingBox())!;
  await canvas.evaluate((node) => {
    node.addEventListener("pointercancel", () => node.setAttribute("data-cancel", ""));
    node.addEventListener("pointerdown", (event) => node.setAttribute("data-first", String((event as PointerEvent).pointerId)), { once: true });
  });
  await gesture.down(1, { x: cx - 32, y: cy });
  await gesture.down(2, { x: cx + 32, y: cy });
  await gesture.to({ 1: { x: cx - 122, y: cy }, 2: { x: cx + 122, y: cy } }, 10);
  await expect(canvas).toHaveCSS("touch-action", "none");
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(start);
  await expect(canvas).not.toHaveAttribute("data-cancel", "");
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(before.width * 3);
  const scroll = () => canvas.evaluate((node) => node.scrollLeft);
  const previous = await scroll();
  // CDP의 touchEnd는 두 손가락을 한꺼번에 뗀다. 하나만 뗄 때의 pointerup을 먼저 보낸다.
  await canvas.evaluate((node) => node.dispatchEvent(new PointerEvent("pointerup", {
    pointerId: Number(node.getAttribute("data-first")), pointerType: "touch", bubbles: true,
  })));
  await gesture.up(1);
  await gesture.to({ 2: { x: cx + 56, y: cy } }, 5);
  await gesture.up(2);
  await expect.poll(scroll).toBeGreaterThan(previous + 40);
}

async function tallImage(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200; canvas.height = 1800;
    return canvas.toDataURL().split(",")[1]!;
  });
}

test("chat-pinch: 이미지 첨부와 답변 그림의 포털에서만 사진을 확대하고 한 손으로 이동한다", async ({ page }) => {
  const chat = await conversation(page, "첨부할 그림을 확인합니다.");
  const input = chat.getByLabel("보낼 말");
  const buffer = await tallImage(page);
  await chat.locator('input[type="file"]').setInputFiles({ name: "그림.png", mimeType: "image/png", buffer: Buffer.from(buffer, "base64") });
  const thumb = chat.getByRole("button", { name: /그림\.png 크게 보기/ });
  await expect(thumb).toBeVisible();
  const src = await thumb.locator("img").getAttribute("src");
  await input.fill("아직 안 보낸 말");
  const dialog = page.locator(".lightbox");
  const canvas = dialog.locator(".viewer-canvas");
  await thumb.tap();
  await expect(canvas.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  await expect(page.locator(".mobile .lightbox")).toHaveCount(0);
  const close = dialog.getByRole("button", { name: "닫기" });
  const reset = dialog.getByRole("button", { name: /^배율/ });
  const fit = await reset.textContent();
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  const bounds = await close.boundingBox();
  await zoom(page, canvas);
  expect(await close.boundingBox()).toEqual(bounds);
  await reset.tap();
  await expect(reset).toHaveText(fit!);
  const saving = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "다운로드" }).tap();
  expect((await saving).suggestedFilename()).toMatch(/\.png$/);
  // 누른 단추의 도움말이 사라지는 사이에 뒤로 가면 도움말이 먼저 받는다.
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveText("아직 안 보낸 말");
  await input.fill(`그림\n\n![답변 그림](${src})`);
  await chat.getByRole("button", { name: "보내기" }).tap();
  await chat.locator(".chat-reply img.note-image").tap({ timeout: 20000 });
  await expect(reset).toHaveText(fit!);
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  await zoom(page, canvas);
  await close.tap();
  await expect(dialog).toHaveCount(0);
  await expect(chat.locator(".chat-scroll")).not.toHaveCSS("touch-action", "none");
  const hand = await fingers(page);
  await hand.down(1, { x: 150, y: 290 }); await hand.down(2, { x: 240, y: 290 });
  await hand.to({ 1: { x: 55, y: 290 }, 2: { x: 335, y: 290 } }, 8);
  await hand.up(1); await hand.up(2);
  const scale = () => page.evaluate(() => window.visualViewport!.scale);
  await expect.poll(scale).toBeGreaterThan(1);
  // 이미 확대한 페이지에서 다시 열어도 뷰어의 조작부가 보이고, 닫을 때 원래 배율을 유지한다.
  const previous = await scale();
  await chat.locator(".chat-reply img.note-image").evaluate((img) => (img as HTMLElement).click());
  await expect(canvas.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  const insideScreen = (el: Element) => {
    const box = el.getBoundingClientRect(), screen = window.visualViewport!;
    return box.left >= screen.offsetLeft && box.top >= screen.offsetTop &&
      box.right <= screen.offsetLeft + screen.width && box.bottom <= screen.offsetTop + screen.height;
  };
  await expect.poll(() => close.evaluate(insideScreen)).toBe(true);
  await expect.poll(() => reset.evaluate(insideScreen)).toBe(true);
  const initialFit = await reset.textContent();
  await dialog.getByRole("button", { name: "확대", exact: true }).press("Enter");
  await expect(reset).not.toHaveText(initialFit!);
  expect(await scale()).toBeCloseTo(previous, 2);
  await close.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await scale()).toBeCloseTo(previous, 2);
});

const results = [
  "[설계 자료](relay/folder/f-results)의 결과",
  "",
  "| 제목 | 수량 |", "|---|---:|",
  ...Array.from({ length: 6 }, (_, i) => `| [문서 ${i}](relay/memo/n-${i}) | ${i}장 |`),
  "",
  "`[예시](relay/memo/n-0)` [불일치](relay/memo/f-results) [쿼리](relay/memo/n-0?bad) [추가](relay/memo/n-6)",
].join("\n");

const stamp = { position: null, createdAt: Date.now(), updatedAt: Date.now() };
const note = (i: number) => ({ ...stamp, id: `n-${i}`, kind: "note", parentId: "f-results", title: "같은 제목", body: `내용 ${i}` });

test("viewer-pinch: 메모 첨부와 PC 파일에서도 그림만 확대하고 이동한다", async ({ page }) => {
  const data = await tallImage(page);
  const file = path.join(env.dir, "test.png");
  writeFileSync(file, Buffer.from(data, "base64"));
  const { id, type, size } = await api("/api/v1/notes/files", { data });
  await api("/api/v1/notes", { deletes: [], upserts: [
    { ...note(7), parentId: null, title: "그림.png", body: "", file: { format: "image", blob: id, type, size } },
  ] });
  const chat = await conversation(page, `[메모](relay/memo/n-7) [파일](${file})`);
  for (const [label, app] of [["메모", "notes"], ["파일", "viewer"]] as const) {
    await chat.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
    await chat.locator(".chat-reply a").filter({ hasText: label }).tap();
    const canvas = appView(page, app).locator(".viewer-canvas");
    await expect(canvas.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
    await zoom(page, canvas);
    await page.goBack();
    await expect(chat).toBeVisible();
  }
});

const seedResults = () => api("/api/v1/notes", { deletes: [], upserts: [
  { ...stamp, id: "f-results", kind: "folder", parentId: null, name: "설계 자료" },
  ...Array.from({ length: 6 }, (_, i) => note(i)),
] });

test("reply-links: 채팅 답변의 폴더와 여섯 제목을 열고 뒤로 돌아와 미전송 글을 유지한다", async ({ page }) => {
  await seedResults();
  const chat = await conversation(page, results);
  const links = chat.locator(".chat-reply a[data-internal-link]");
  await expect(links).toHaveCount(10);
  const input = chat.getByLabel("보낼 말");
  await input.fill("답장 초안");
  const notes = appView(page, "notes");
  const back = async () => {
    await page.goBack();
    await expect(chat).toBeVisible();
    await expect(input).toHaveText("답장 초안");
  };
  await expect(links.first()).toHaveAccessibleDescription("폴더 열기");
  await links.first().tap();
  await expect(notes.locator(".m-note-child")).toHaveCount(6);
  await back();
  for (let i = 0; i < 6; ++i) {
    const link = links.filter({ hasText: `문서 ${i}` });
    await expect(link).toHaveAccessibleDescription("메모 열기");
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await link.tap();
    await expect(notes.locator(".note-prose")).toContainText(`내용 ${i}`);
    await back();
  }
  await api("/api/v1/notes", { deletes: ["n-0"], upserts: [{ ...note(6), title: "새 이름", parentId: null }] });
  for (const label of ["불일치", "쿼리", "문서 0"]) {
    await links.filter({ hasText: label }).tap();
    await expect(chat.locator(".chat-link-failure")).toHaveText("이 메모를 열 수 없어요.");
    await expect(notes).toBeHidden();
  }
  await page.route("**/api/v1/notes", (route) => route.abort());
  await links.filter({ hasText: "추가" }).tap();
  await expect(chat.locator(".chat-link-failure")).toContainText("연결을 확인한 뒤");
  await page.unroute("**/api/v1/notes");
  await chat.locator(".chat-link-failure button").tap();
  await expect(notes.locator(".note-prose")).toContainText("내용 6");
  await back();
});

test.describe("데스크톱", () => {
  test.use({ viewport: { width: 1280, height: 880 }, hasTouch: false, isMobile: false });
  test("reply-keyboard: 키보드로 메모 링크를 열어 기존 창을 다시 사용하고 채팅을 유지한다", async ({ page }) => {
    await seedResults();
    const { id } = await seedChat(page, [results]);
    await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
    await ready(page);
    const bring = (app: string) => page.locator(`.dock-item[aria-label="${app}"]`).click();
    await bring("채팅");
    const chat = page.locator('.window[data-window="chat"]');
    const input = chat.getByLabel("보낼 말");
    await input.fill("입력한 말");
    for (const i of [1, 2]) {
      const row = chat.locator("a[data-internal-link]").filter({ hasText: `문서 ${i}` });
      await row.press("Enter");
      const notes = page.locator('.window[data-window="notes"]');
      await expect(notes).toHaveCount(1);
      await expect(notes.locator(".note-prose")).toContainText(`내용 ${i}`);
      await bring("채팅");
      await expect(input).toHaveText("입력한 말");
    }
  });
});
