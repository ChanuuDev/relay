import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, prepare, shot, useFakeAgents } from "./chat-helpers";

useFakeAgents();

const button = (root: Locator, name: string) => root.getByRole("button", { name, exact: true });
async function drag(page: Page, canvas: Locator, x: number, y: number, dx: number, dy: number) {
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await page.mouse.move(box.x + x + dx, box.y + y + dy, { steps: 6 });
  await page.mouse.up();
}

test("스케치: 개체 편집·붙여넣기 후 채팅 초안과 선택한 메모 경로에 PNG를 남긴다", async ({ page }) => {
  await api("/api/v1/notes", { upserts: [{ id: "sketch-folder", kind: "folder", name: "디자인", parentId: null, position: null, createdAt: Date.now() }], deletes: [] });
  const { chat, errors } = await prepare(page);
  await chat.locator(".chat-plus").click();
  await page.getByRole("menuitem", { name: /스케치 추가/ }).click();
  const editor = page.locator(".sketch"), canvas = editor.locator("canvas");
  const choose = (label: string) => button(editor, label).click();
  await expect(canvas).toBeVisible();
  await choose("빨강");
  await choose("사각형");
  await choose("도형에 X 표시");
  await drag(page, canvas, 60, 50, 200, 120);
  await choose("선택");
  await drag(page, canvas, 40, 30, 250, 175);
  const frame = editor.locator(".sketch-frame");
  await expect(frame).toBeVisible();
  await drag(page, canvas, 160, 110, 30, 20);
  await drag(page, canvas, 290, 190, 60, 40);
  const box = (await frame.boundingBox())!;
  expect(Math.abs(box.width - 260)).toBeLessThan(2);
  expect(Math.abs(box.height - 160)).toBeLessThan(2);
  await choose("펜");
  await editor.getByLabel("직접 색상 선택").fill("#7020ee");
  await drag(page, canvas, 380, 100, 60, 25);
  await choose("표");
  await editor.getByLabel("행", { exact: true }).fill("4");
  await drag(page, canvas, 380, 190, 210, 140);
  await choose("원");
  await drag(page, canvas, 90, 315, 110, 110);
  await choose("화살표");
  await drag(page, canvas, 260, 360, 90, -60);
  await choose("텍스트");
  await canvas.click({ position: { x: 400, y: 400 } });
  await editor.getByLabel("스케치 텍스트").fill("화면 구성");
  await page.keyboard.press("Enter");
  await expect(editor.locator("textarea")).toHaveCount(0);

  // 실제 시스템 클립보드를 건드리지 않고 캡처 붙여넣기와 같은 PNG 이벤트를 보낸다.
  await canvas.evaluate(async (el) => {
    const image = document.createElement("canvas");
    const ctx = image.getContext("2d")!;
    ctx.fillStyle = "#20b060"; ctx.fillRect(0, 0, 300, 150);
    const png = await new Promise<Blob>((resolve) => image.toBlob((b) => resolve(b!)));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], "capture.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => frame.evaluate((el) => el.clientWidth)).toBeGreaterThan(400);
  await choose("선택 삭제");
  await choose("실행 취소");
  await choose("다시 실행");
  await shot(page, "sketch-editor");
  await choose("저장");
  const save = page.locator(".sketch-save");
  await expect(save).toBeVisible();
  await save.getByLabel("파일 이름").fill("화면 설계");
  await save.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => undefined));
  const initial = (await save.boundingBox())!;
  await drag(page, save, initial.width - 12, initial.height - 12, 65, 36);
  const resized = (await save.boundingBox())!;
  expect(resized.width).toBeCloseTo(initial.width + 130, 0);
  expect(resized.height).toBeCloseTo(initial.height + 72, 0);
  await button(save, "디자인").click();
  await shot(page, "sketch-save");
  await button(save, "저장").click();
  await expect(editor.getByRole("status")).toContainText("메모에 저장했습니다.");
  const note = (await api("/api/v1/notes")).items.find((n: { title?: string }) => n.title === "화면 설계.png");
  expect(note).toMatchObject({ parentId: "sketch-folder", file: { format: "image", type: "image/png" } });
  await choose("첨부");
  const thumb = chat.locator(".chat-composer .chat-chip-thumb");
  await expect(thumb).toBeVisible();
  expect(await thumb.evaluate(async (img: HTMLImageElement, blob) => {
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const saved = new Image();
    saved.src = "/api/v1/notes/files/" + blob;
    await saved.decode();
    const before = c.toDataURL();
    ctx.drawImage(saved, 0, 0);
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    return [before === c.toDataURL(), pixels.some((v, i) => i % 4 === 0 && v === 233 && pixels[i + 1] === 52), pixels.some((v, i) => i % 4 === 0 && v === 112 && pixels[i + 1] === 32)];
  }, note.file.blob)).toEqual([true, true, true]);
  await thumb.click();
  await button(page.locator(".lightbox"), "스케치").click();
  await expect(canvas).toBeVisible();
  await expect(button(editor, "첨부")).toBeEnabled();
  await expect(canvas).toHaveAttribute("width", "1440");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, "sketch-narrow");
  await choose("펜");
  await drag(page, canvas, 20, 20, 40, 40);
  await choose("첨부");
  await expect(chat.locator(".chat-composer .chat-chip-thumb")).toHaveCount(2);
  await expect(editor).toBeHidden();
  // 다른 Radix 대화상자와 같은 스크롤 잠금 스타일 경고만 제외한다(mobile-helpers.ts).
  expect(errors.filter((msg) => !msg.includes("Applying inline style violates the following Content Security Policy"))).toEqual([]);
});
