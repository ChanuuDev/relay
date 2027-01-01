import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, prepare, useFakeAgents } from "./chat-helpers";
import { appView, fingers, goApp, openMobile, openRight, phone, right, seedChat, watchErrors } from "./mobile-helpers";
import { shot } from "./web-helpers";

useFakeAgents();

test.describe("모바일 스케치", () => {
  test.use(phone(412, 856));

  test("세로 종이와 하단 도구, 두 손가락 이동·확대 후 PNG 첨부", async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => localStorage.setItem("relay-theme", "light"));
    const { id } = await seedChat(page);
    await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
    await openMobile(page);
    const chat = appView(page, "chat");
    await chat.locator(".chat-plus").tap();
    await page.getByRole("menuitem", { name: /스케치 추가/ }).tap();
    const editor = page.locator(".sketch-mobile"), canvas = editor.locator("canvas");
    await expect(canvas).toBeVisible();
    await expect.poll(() => editor.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    await shot(page, "sketch-phone");
    const paper = editor.locator(".sketch-output");
    const initial = (await paper.boundingBox())!;
    expect(initial.width).toBeGreaterThan(360);
    expect(initial.height).toBeGreaterThan(550);
    await expect(canvas).toHaveAttribute("data-output-width", "900");
    await expect(canvas).toHaveAttribute("data-output-height", "1440");
    const tap = (name: string) => button(editor, name).tap();
    const hand = await fingers(page);
    await hand.down(1, { x: 150, y: 390 });
    await hand.down(2, { x: 250, y: 390 });
    await hand.to({ 1: { x: 130, y: 430 }, 2: { x: 330, y: 430 } }, 6);
    await hand.up(2);
    await hand.up(1);
    await expect(button(editor, "창에 맞춤")).toHaveText("200%");
    const enlarged = (await paper.boundingBox())!;
    expect(enlarged.width).toBeCloseTo(initial.width * 2, 0);
    expect(enlarged.x).toBeCloseTo(230 - (200 - initial.x) * 2, 0);
    expect(enlarged.y).toBeCloseTo(430 - (390 - initial.y) * 2, 0);
    await expect(button(editor, "실행 취소")).toBeDisabled();
    await tap("창에 맞춤");
    await expect(editor.locator(".sketch-fit")).toHaveCount(0);
    await tap("색상 및 선 굵기");
    const menu = page.locator(".sketch-menu");
    await button(menu, "빨강").tap();
    await menu.getByLabel("선 굵기", { exact: true }).tap();
    await shot(page, "sketch-phone-ink");
    await tap("색상 및 선 굵기");
    await expect(menu).toHaveCount(0);
    await hand.down(1, { x: 90, y: 240 });
    await hand.to({ 1: { x: 295, y: 415 } }, 6);
    await hand.up(1);
    await expect(button(editor, "첨부")).toBeEnabled();
    await tap("실행 취소");
    await expect(button(editor, "첨부")).toBeDisabled();
    await tap("다시 실행");
    await tap("텍스트");
    await canvas.tap({ position: { x: 48, y: 112 } });
    const text = editor.getByLabel("스케치 텍스트");
    await expect(text).toBeFocused();
    await text.fill("모바일 메모");
    await text.press("Enter");
    await expect(button(editor, "텍스트 가운데 정렬")).toBeVisible();
    await tap("선택 삭제");
    await page.setViewportSize({ width: 320, height: 640 });
    await tap("도형");
    await menu.locator(".planner-switch").tap();
    await expect(menu.getByRole("switch", { name: "도형에 X 표시" })).toBeChecked();
    await shot(page, "sketch-phone-shapes");
    await button(menu, "사각형").tap();
    await expect(canvas).toHaveAttribute("data-tool", "rect");
    await expect(menu).toHaveCount(0);
    await hand.down(1, { x: 87, y: 330 });
    await hand.to({ 1: { x: 233, y: 465 } }, 4);
    await hand.up(1);
    await tap("도형");
    await button(menu, "표").tap();
    await menu.getByLabel("행", { exact: true }).fill("4");
    await expect(menu.getByLabel("행", { exact: true })).toHaveValue("4");
    await tap("도형");
    await expect(menu).toHaveCount(0);
    await tap("스케치 더보기");
    await shot(page, "sketch-phone-more");
    await button(menu, "내보낼 영역 설정").tap();
    await expect(editor.locator(".sketch-trim")).toBeVisible();
    await tap("영역 변경 취소");
    for (const [width, height] of [[320, 640], [856, 412]]) {
      await page.setViewportSize({ width, height });
      await expect(canvas).toHaveAttribute("data-output-width", "900");
      await expect.poll(() => editor.locator(".sketch-dock").evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight === 44)).toBe(true);
      await shot(page, "sketch-phone-" + width);
    }
    await tap("첨부");
    const thumb = chat.locator(".chat-composer .chat-chip-thumb");
    await expect(thumb).toBeVisible();
    expect(await thumb.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
      return [c.width, c.height, rgba.some((v, i) => i % 4 === 0 && v === 233 && rgba[i + 1] === 52)];
    })).toEqual([900, 1440, true]);
    expect(errors).toEqual([]);
  });

  test("메모 제목 위에 버튼을 넣지 않고 상세에서 스케치로 열어 본문에 저장한다", async ({ page }) => {
    const errors = watchErrors(page);
    await openMobile(page);
    await goApp(page, "메모", "notes");
    const notes = appView(page, "notes");
    await notes.getByRole("button", { name: /^새 메모/ }).first().tap();
    await expect(notes.locator(".note-title")).toBeVisible();
    if (await page.locator(".m-panel[data-open]").count()) await page.keyboard.press("Escape");
    await shot(page, "sketch-phone-note");
    await expect(button(notes.locator(".note-scroll"), "스케치")).toHaveCount(0, { timeout: 1000 });
    await notes.locator(".note-title").fill("모바일 메모");
    const body = notes.locator("#note-body");
    await body.fill("앞뒤");
    await body.press("Home");
    await body.press("ArrowRight");
    await openRight(page);
    await right(page).getByRole("button", { name: "스케치로 열기" }).scrollIntoViewIfNeeded();
    await shot(page, "sketch-phone-detail");
    await right(page).getByRole("button", { name: "스케치로 열기" }).tap();
    const sketch = page.locator(".sketch-mobile");
    await expect(sketch.locator("canvas")).toHaveAttribute("data-output-height", "1440");
    await expect(right(page)).not.toHaveAttribute("data-open", "");
    await expect(button(sketch, "저장")).toBeDisabled();
    await expect.poll(() => sketch.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    const hand = await fingers(page);
    await hand.down(1, { x: 92, y: 365 });
    await hand.to({ 1: { x: 172, y: 464 } }, 8);
    await hand.to({ 1: { x: 315, y: 284 } }, 12);
    await hand.up(1);
    await button(sketch, "저장").tap();
    await expect(sketch).toBeHidden();
    await expect(notes.locator(".note-title")).toHaveValue("모바일 메모");
    await expect(body.locator("img.note-image")).toBeVisible();
    const { items } = await api("/api/v1/notes");
    expect(items).toHaveLength(1);
    expect(items[0].body).toMatch(/^앞\s+!\[\]\(\/api\/v1\/notes\/images\/[0-9a-f]{64}\)\s+뒤$/);
    await shot(page, "sketch-phone-note-insert");
    expect(errors).toEqual([]);
  });
});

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
  const editor = page.locator('[data-window="sketch"], .sketch-mobile'), canvas = editor.locator("canvas");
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
  await expect(canvas).toHaveAttribute("data-output-width", "1440");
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

async function sketch(page: Page) {
  const prepared = await prepare(page);
  await prepared.chat.locator(".chat-plus").click();
  await page.getByRole("menuitem", { name: /스케치 추가/ }).click();
  const editor = page.locator('[data-window="sketch"]'), canvas = editor.locator("canvas");
  await expect(canvas).toBeVisible();
  await expect.poll(() => editor.locator(".window-frame").evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  return { ...prepared, editor, canvas, choose: (name: string) => button(editor, name).click() };
}

test("스케치 창: 뒤 창 입력·복원, 무한 작업 영역과 점선 안의 PNG", async ({ page }) => {
  const { editor, canvas, chat, input, choose, errors } = await sketch(page);
  const before = (await editor.boundingBox())!;
  await drag(page, editor.locator(".titlebar"), 150, 20, 100, 0);
  expect((await editor.boundingBox())!.x).toBeGreaterThan(before.x + 80);
  await drag(page, editor.locator('[data-window-resize-handle="se"]'), 4, 6, -120, -90);
  expect((await editor.boundingBox())!.width).toBeLessThan(before.width - 90);
  const slider = editor.getByRole("slider", { name: "선 굵기" });
  const bar = (await slider.boundingBox())!, paper = editor.locator(".sketch-output");
  expect(bar.x).toBeLessThan((await canvas.boundingBox())!.x);
  expect(bar.height).toBeGreaterThan(bar.width);
  await slider.press("ArrowUp");
  await expect(slider).toHaveValue("5");
  await button(editor, "손 도구").hover();
  await expect(page.getByRole("tooltip")).toContainText("손 도구");
  await choose("손 도구");
  const start = (await paper.boundingBox())!;
  await drag(page, canvas, 160, 220, 270, 20);
  expect((await paper.boundingBox())!.x).toBeCloseTo(start.x + 270, 0);
  const view = (await canvas.boundingBox())!;
  const px = view.x + 420;
  await page.mouse.move(px, view.y + 210);
  await page.mouse.wheel(0, -150);
  await expect(editor.locator(".viewer-zoom")).toHaveText("135%");
  const scaled = (await paper.boundingBox())!;
  expect((px - scaled.x) / scaled.width).toBeCloseTo((px - start.x - 270) / start.width, 3);
  await page.mouse.wheel(0, 150);
  await expect(editor.locator(".viewer-zoom")).toHaveText("100%");
  await choose("빨강");
  await choose("펜");
  await drag(page, canvas, 90, 180, 70, 50);
  await choose("녹색");
  await drag(page, canvas, 390, 180, 70, 50);
  await shot(page, "sketch-infinite");
  await choose("스케치 창 닫기");
  const confirm = page.getByRole("alertdialog");
  await expect(button(confirm, "계속 그리기")).toBeFocused();
  await shot(page, "sketch-confirm");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await chat.click({ position: { x: 90, y: 24 } });
  await expect(chat).toHaveAttribute("data-focused", "");
  await expect(editor).toBeVisible();
  await page.locator('[data-dock-item="sketch"]').click();
  await choose("스케치 창 최소화");
  await expect(editor).toBeHidden();
  await input.fill("뒤 창에서도 입력");
  await page.locator('[data-dock-item="sketch"]').click();
  await expect(canvas).toBeVisible();
  await choose("내보낼 영역 설정");
  await drag(page, editor.locator(".sketch-trim"), 65, 100, 150, 180);
  await choose("내보낼 영역 적용");
  const width = Number(await canvas.getAttribute("data-output-width"));
  expect(width).toBeLessThan(400);
  await choose("첨부");
  const thumb = chat.locator(".chat-chip-thumb");
  await expect(thumb).toBeVisible();
  const output = await thumb.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const p = ctx.getImageData(0, 0, c.width, c.height).data;
    return { width: c.width, red: p.some((v, i) => i % 4 === 0 && v === 233 && p[i+1] === 52),
      green: p.some((v, i) => i % 4 === 0 && v === 22 && p[i+1] === 163) };
  });
  expect(output).toEqual({ width, red: true, green: false });
  expect(errors.filter((msg) => !msg.includes("Applying inline style violates"))).toEqual([]);
});

test("스케치 내보내기: 점선의 여덟 지점에서 크기를 조절하고 한 번에 되돌린다", async ({ page }) => {
  const { editor, canvas, chat, choose } = await sketch(page);
  const paper = editor.locator(".sketch-output");
  await choose("축소");
  const start = (await paper.boundingBox())!;
  const scale = start.width / 1440;
  const dimensions = () => canvas.evaluate((el) => [Number(el.dataset.outputWidth), Number(el.dataset.outputHeight)]);
  for (const dir of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
    const x = dir.includes("w") ? 0 : dir.includes("e") ? 1 : .5;
    const y = dir.includes("n") ? 0 : dir.includes("s") ? 1 : .5;
    // 펜을 선택한 채 점선을 직접 잡는다. 변 중앙에서는 수직 방향으로만 움직인다.
    await drag(page, paper, x * start.width, y * start.height, 24, 16);
    const after = (await paper.boundingBox())!;
    expect(after.x).toBeCloseTo(start.x + (x === 0 ? 24 : 0), 0);
    expect(after.y).toBeCloseTo(start.y + (y === 0 ? 16 : 0), 0);
    expect(after.width).toBeCloseTo(start.width + (2 * x - 1) * 24, 0);
    expect(after.height).toBeCloseTo(start.height + (2 * y - 1) * 16, 0);
    expect(await dimensions()).toEqual([1440 + (2 * x - 1) * Math.round(24 / scale), 900 + (2 * y - 1) * Math.round(16 / scale)]);
    await expect(button(editor, "첨부")).toBeDisabled();
    await choose("실행 취소");
    expect(await dimensions()).toEqual([1440, 900]);
    await expect(button(editor, "실행 취소")).toBeDisabled();
  }
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 50, start.y + 45);
  await expect(editor.locator("footer small")).not.toHaveText("1440 × 900 px");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(editor.locator("footer small")).toHaveText("1440 × 900 px");
  await expect(button(editor, "실행 취소")).toBeDisabled();
  await drag(page, paper, start.width / 2, start.height / 2, 45, 20);
  await drag(page, paper, 0, 0, -20, 30);
  const [w, h] = await dimensions();
  expect(w).toBeGreaterThan(1440);
  expect(h).toBeLessThan(900);
  await expect(editor.locator("footer small")).toHaveText(`${w} × ${h} px`);
  await choose("실행 취소");
  await choose("다시 실행");
  await choose("첨부");
  const thumb = chat.locator(".chat-chip-thumb");
  await expect(thumb).toBeVisible();
  expect(await thumb.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  })).toEqual([w, h]);
});

test("스케치 단축키: 도구·색·굵기·영역·이력·저장과 글자 입력을 구분한다", async ({ page }) => {
  const { editor, canvas, input } = await sketch(page);
  const press = (keys: string) => page.keyboard.press(keys);
  const paper = editor.locator(".sketch-output");
  for (const [keys, label] of [["h", "손 도구"], ["v", "선택"], ["r", "사각형"], ["a", "화살표"], ["Shift+t", "표"], ["p", "펜"]]) {
    await press(keys);
    await expect(button(editor, label)).toHaveAttribute("aria-pressed", "true");
  }
  await button(editor, "표").hover();
  await expect(page.getByRole("tooltip")).toContainText("Shift+T");
  const colors = editor.locator(".sketch-colors button");
  await expect(colors).toHaveCount(9);
  for (let i = 0; i < 9; i++) {
    await press(String(i + 1));
    await expect(colors.nth(i)).toHaveAttribute("aria-pressed", "true");
  }
  const weight = editor.getByRole("slider", { name: "선 굵기" });
  await weight.focus();
  await press("]");
  await expect(weight).toHaveValue("5");
  await press("[");
  await expect(weight).toHaveValue("4");
  await press("1");
  await press("t");
  await canvas.click({ position: { x: 240, y: 200 } });
  const text = editor.getByLabel("스케치 텍스트");
  await text.pressSequentially("test");
  await press("Escape");
  await expect(canvas).toBeFocused();
  await expect(button(editor, "실행 취소")).toBeDisabled();
  await canvas.click({ position: { x: 240, y: 200 } });
  await text.pressSequentially("vhprat123[]");
  await expect(text).toHaveValue("vhprat123[]");
  await press("Enter");
  await press("Shift+e");
  await expect(editor.locator(".sketch-trim")).toBeVisible();
  const box = (await paper.boundingBox())!;
  await drag(page, paper, box.width, box.height / 2, -60, 25);
  await press("Enter");
  const width = await canvas.getAttribute("data-output-width");
  expect(Number(width)).toBeLessThan(1440);
  await expect(canvas).toHaveAttribute("data-output-height", "900");
  for (const redo of ["Control+y", "Control+Shift+z"]) {
    await press("Control+z");
    await expect(canvas).toHaveAttribute("data-output-width", "1440");
    await press(redo);
    await expect(canvas).toHaveAttribute("data-output-width", width!);
  }
  const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 5000 }), press("Shift+p")]);
  await chooser.setFiles([]);
  await press("Control+Enter");
  const save = page.locator(".sketch-save");
  await expect(save).toBeVisible();
  await save.getByLabel("파일 이름").fill("vhprat123[]");
  await button(save, "취소").click();
  await expect(save).toBeHidden();
  await input.focus();
  await input.pressSequentially("p123[");
  await expect(input).toHaveText("p123[");
  await expect(weight).toHaveValue("4");
  await expect(button(editor, "선택")).toHaveAttribute("aria-pressed", "true");
});

test("스케치 자석: 드래그 중에만 안내선을 표시하고 위·중앙·아래와 좌우를 맞춘다", async ({ page }) => {
  const { editor, canvas, choose, errors } = await sketch(page);
  await choose("사각형");
  await drag(page, canvas, 100, 120, 120, 100);
  await drag(page, canvas, 320, 280, 80, 60);
  await page.keyboard.press("v");
  const origin = (await canvas.boundingBox())!;
  const frame = editor.locator(".sketch-frame"), guide = editor.locator(".sketch-guide");
  const move = (x: number, y: number) => page.mouse.move(origin.x + x + 40, origin.y + y + 30);
  const check = async (x: number, y: number) => {
    const rect = (await frame.boundingBox())!;
    expect(rect.x - origin.x).toBeCloseTo(x, 0);
    expect(rect.y - origin.y).toBeCloseTo(y, 0);
  };
  await move(320, 280);
  await page.mouse.down();
  await move(320, 124);
  await check(320, 120);
  await expect(guide).toHaveCount(1);
  await move(320, 130);
  await check(320, 130);
  await expect(guide).toHaveCount(0);
  await move(320, 137);
  await check(320, 140);
  await shot(page, "sketch-snap");
  await move(320, 164);
  await check(320, 160);
  await move(104, 280);
  await check(100, 280);
  await move(137, 280);
  await page.mouse.up();
  await check(140, 280);
  await expect(guide).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await canvas.click({ position: { x: 360, y: 310 } });
  await check(320, 280);
  expect(errors).toEqual([]);
});

test("스케치 묶음 이동: 축소·확대해도 화면에서 같은 거리로 붙고 내부 간격을 유지한다", async ({ page }) => {
  const { editor, canvas, choose } = await sketch(page);
  const frame = editor.locator(".sketch-frame");
  const origin = (await canvas.boundingBox())!;
  for (const zoom of ["축소", "확대"]) {
    await choose("창에 맞춤");
    await choose(zoom);
    await choose(zoom);
    await choose("사각형");
    await drag(page, canvas, 100, 140, 120, 100);
    await drag(page, canvas, 320, 280, 80, 60);
    await drag(page, canvas, 430, 280, 70, 40);
    await choose("선택");
    await drag(page, canvas, 300, 260, 220, 100);
    await drag(page, canvas, 360, 310, 3, -133);
    const free = (await frame.boundingBox())!;
    expect(free.y - origin.y).toBeCloseTo(147, 0);
    await drag(page, canvas, 363, 177, 0, -3);
    const snapped = (await frame.boundingBox())!;
    expect(snapped.y - origin.y).toBeCloseTo(140, 0);
    expect(snapped.width).toBeCloseTo(180, 0);
    expect(snapped.x - origin.x).toBeCloseTo(323, 0);
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Delete");
  }
});

test("스케치 정렬 단축키: V로 선택한 개체의 네 방향과 가로·세로 간격을 맞춘다", async ({ page }) => {
  const { editor, canvas, choose } = await sketch(page);
  await choose("사각형");
  await drag(page, canvas, 80, 100, 70, 50);
  await drag(page, canvas, 215, 195, 120, 65);
  await drag(page, canvas, 540, 400, 150, 75);
  await page.keyboard.press("v");
  await drag(page, canvas, 40, 50, 380, 260);
  await expect(button(editor, "가로 간격 동일하게")).toBeDisabled();
  await page.keyboard.press("Alt+v");
  await expect(editor.locator(".sketch-frame")).toBeVisible();
  await page.keyboard.press("Control+a");
  await shot(page, "sketch-arrange");
  const edge = async (x: number, y: number) => {
    const alpha = await canvas.evaluate((el: HTMLCanvasElement, p) => el.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data[3], { x, y });
    expect(alpha).toBeGreaterThan(0);
  };
  for (const [key, x, y] of [["ArrowLeft", 80, 220], ["ArrowRight", 690, 220], ["ArrowUp", 265, 100], ["ArrowDown", 265, 475]] as const) {
    await page.keyboard.press("Control+" + key);
    await edge(x, y);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+a");
  }
  await page.keyboard.press("Alt+w");
  await page.keyboard.press("Alt+v");
  await edge(285, 258);
  await edge(305, 242);
  await choose("위쪽 정렬");
  await edge(305, 100);
  await choose("세로 가운데 정렬");
  await edge(305, 105);
  await choose("아래쪽 정렬");
  await edge(305, 175);
});

test("스케치 편집: 다중 개체 정렬·간격과 글상자 안의 가로·세로 정렬", async ({ page }) => {
  const { editor, canvas, choose } = await sketch(page);
  await choose("사각형");
  await drag(page, canvas, 80, 100, 70, 50);
  await drag(page, canvas, 215, 195, 120, 65);
  await drag(page, canvas, 540, 400, 150, 75);
  await choose("선택");
  await drag(page, canvas, 40, 50, 680, 450);
  const frame = editor.locator(".sketch-frame");
  await choose("가로 간격 동일하게");
  await choose("세로 간격 동일하게");
  const pixel = (x: number, y: number) => canvas.evaluate((el: HTMLCanvasElement, p) => el.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data[3], { x, y });
  // 간격은 (610-70-120-150)/2=135, (375-50-65-75)/2=92.5.
  expect(await pixel(285, 258)).toBeGreaterThan(0);
  expect(await pixel(305, 242)).toBeGreaterThan(0);
  await choose("왼쪽 정렬");
  expect(await pixel(80, 265)).toBeGreaterThan(0);
  await choose("가운데 정렬");
  expect(await pixel(95, 265)).toBeGreaterThan(0);
  await choose("오른쪽 정렬");
  expect(await pixel(110, 265)).toBeGreaterThan(0);
  await choose("선택 삭제");
  await choose("텍스트");
  await canvas.click({ position: { x: 300, y: 170 } });
  await editor.getByLabel("스케치 텍스트").fill("한글");
  await page.keyboard.press("Enter");
  const box = (await frame.boundingBox())!;
  const ink = () => canvas.evaluate((el: HTMLCanvasElement) => {
    const p = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
    let x = el.width, y = el.height;
    for (let i = 3; i < p.length; i += 4) if (p[i]) {
      x = Math.min(x, (i >> 2) % el.width);
      y = Math.min(y, Math.floor((i >> 2) / el.width));
    }
    return { x, y };
  });
  const start = await ink();
  await choose("텍스트 가운데 정렬");
  await choose("텍스트 세로 가운데 정렬");
  const center = await ink();
  await choose("텍스트 오른쪽 정렬");
  await choose("텍스트 아래쪽 정렬");
  const end = await ink();
  expect(end.x - start.x).toBeGreaterThan(box.width / 2);
  expect(end.y - start.y).toBeGreaterThan(box.height / 3);
  expect(Math.abs((end.x + start.x) / 2 - center.x)).toBeLessThan(2);
  expect(Math.abs((end.y + start.y) / 2 - center.y)).toBeLessThan(2);
  await shot(page, "sketch-text");
  await choose("텍스트 왼쪽 정렬");
  await choose("텍스트 위쪽 정렬");
  expect(await ink()).toEqual(start);
  await choose("스케치 창 닫기");
  await button(page.getByRole("alertdialog"), "버리기").click();
  await expect(editor).toHaveCount(0);
});

test("스케치 분리: 자른 이미지·실행 취소 이력과 원래 초안 첨부를 유지한다", async ({ page }) => {
  const { editor, canvas, chat, choose } = await sketch(page);
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 240; c.height = 120;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ff0000"; ctx.fillRect(0, 0, 120, 120);
    ctx.fillStyle = "#0000ff"; ctx.fillRect(120, 0, 120, 120);
    return c.toDataURL().split(",")[1];
  });
  await editor.locator('input[type="file"]').setInputFiles({ name: "자르기.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") });
  const frame = editor.locator(".sketch-frame");
  await expect(frame).toBeVisible();
  const original = (await frame.boundingBox())!;
  await choose("이미지 자르기");
  await shot(page, "sketch-crop");
  await choose("자르기 취소");
  await choose("이미지 자르기");
  const b = (await canvas.boundingBox())!;
  await drag(page, editor.locator(".sketch-trim"), original.x - b.x + 4, original.y - b.y + 5, original.width * .4, original.height * .9);
  await choose("자르기 적용");
  expect((await frame.boundingBox())!.width).toBeCloseTo(original.width * .4, -1);
  const popup = page.waitForEvent("popup");
  await choose("새 창으로 열기");
  const child = await popup;
  const win = child.locator('[data-window="sketch"][data-popout]');
  await expect(win.locator("canvas")).toBeVisible({ timeout: 15000 });
  await expect(editor).toBeHidden();
  const blue = () => win.locator("canvas").evaluate((el: HTMLCanvasElement) => {
    const pixels = el.getContext("2d")!.getImageData(0, 0, el.width, el.height).data;
    return pixels.some((v, i) => i % 4 === 2 && v === 255);
  });
  expect(await blue()).toBe(false);
  await button(win, "실행 취소").click();
  expect(await blue()).toBe(true);
  await button(win, "다시 실행").click();
  expect(await blue()).toBe(false);
  await button(win, "첨부").click();
  await expect(chat.locator(".chat-chip-thumb")).toBeVisible();
  await expect.poll(() => child.isClosed()).toBe(true);
});

test("스케치 크기 자석: 변과 모서리를 인접 개체의 선과 크기에 맞추고 Alt로 끈다", async ({ page }) => {
  const { editor, canvas, choose, errors } = await sketch(page);
  await choose("사각형");
  await drag(page, canvas, 100, 100, 180, 120);
  await drag(page, canvas, 106, 260, 260, 180);
  await page.keyboard.press("v");
  await canvas.click({ position: { x: 236, y: 350 } });
  const origin = (await canvas.boundingBox())!;
  const frame = editor.locator(".sketch-frame"), guide = editor.locator(".sketch-guide");
  await expect(frame.locator("i")).toHaveCount(8);
  const move = (x: number, y: number) => page.mouse.move(origin.x + x, origin.y + y);
  const check = async (x: number, y: number, w: number, h: number) => {
    const rect = (await frame.boundingBox())!;
    for (const [value, expected] of [[rect.x - origin.x, x], [rect.y - origin.y, y], [rect.width, w], [rect.height, h]]) expect(value).toBeCloseTo(expected, 0);
  };
  // 오른쪽 변: 위 사각형의 오른쪽 선(280)에 붙고, 세로 크기는 그대로다.
  await move(366, 350);
  await expect(canvas).toHaveCSS("cursor", "e-resize");
  await page.mouse.down();
  await move(300, 380);
  await check(106, 260, 194, 180);
  await expect(guide).toHaveCount(0);
  await move(283, 380);
  await check(106, 260, 174, 180);
  await expect(guide).toHaveCount(1);
  await shot(page, "sketch-resize-snap");
  // 포인터를 멈춘 채 Alt를 눌러도 바로 풀리고, 떼면 다시 붙는다.
  await page.keyboard.down("Alt");
  await check(106, 260, 177, 180);
  await expect(guide).toHaveCount(0);
  await page.keyboard.up("Alt");
  await check(106, 260, 174, 180);
  // 너비가 같아지는 자리(106+180)에도 붙고 두 개체의 너비를 함께 표시한다.
  await move(288, 350);
  await check(106, 260, 180, 180);
  await expect(guide).toHaveCount(2);
  await page.mouse.up();
  await expect(guide).toHaveCount(0);
  // 왼쪽 위 모서리는 가로세로를 따로 맞춘다. 아래쪽 변은 높이(120)에 맞춘다.
  await drag(page, canvas, 106, 260, -4, 22);
  await check(100, 282, 186, 158);
  await drag(page, canvas, 193, 440, 0, -35);
  await check(100, 282, 186, 120);
  await page.keyboard.down("Alt");
  await drag(page, canvas, 286, 342, -4, 0);
  await page.keyboard.up("Alt");
  await check(100, 282, 182, 120);
  await page.keyboard.press("Control+z");
  await canvas.click({ position: { x: 190, y: 340 } });
  await check(100, 282, 186, 120);
  expect(errors).toEqual([]);
});

test("스케치 선: L로 긋고 5도 안에서 수평·수직으로 펴며 Alt와 끝점 손잡이를 쓴다", async ({ page }) => {
  const { editor, canvas, errors } = await sketch(page);
  await page.keyboard.press("l");
  await expect(button(editor, "선")).toHaveAttribute("aria-pressed", "true");
  const origin = (await canvas.boundingBox())!;
  const guide = editor.locator(".sketch-guide"), dots = editor.locator(".sketch-frame i");
  const move = (x: number, y: number) => page.mouse.move(origin.x + x, origin.y + y);
  const ends = () => dots.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect(), c = document.querySelector('[data-window="sketch"] canvas')!.getBoundingClientRect();
    return [Math.round(r.x + r.width / 2 - c.x), Math.round(r.y + r.height / 2 - c.y)];
  }));
  const draw = async (from: [number, number], to: [number, number], alt = false) => {
    await page.keyboard.press("l");
    if (alt) await page.keyboard.down("Alt");
    await move(...from); await page.mouse.down(); await move(...to);
    const snapped = await guide.count();
    await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
    await page.keyboard.press("v");
    await canvas.click({ position: { x: from[0] + (to[0] - from[0]) * .05, y: from[1] + (to[1] - from[1]) * .05 } });
    await expect(dots).toHaveCount(2);
    return { snapped, ends: await ends() };
  };
  // 300px에서 20px은 3.8도, 32px은 6.1도다.
  expect(await draw([100, 100], [400, 120])).toEqual({ snapped: 1, ends: [[100, 100], [400, 100]] });
  expect(await draw([100, 200], [400, 232])).toEqual({ snapped: 0, ends: [[100, 200], [400, 232]] });
  expect(await draw([500, 100], [515, 300])).toEqual({ snapped: 1, ends: [[500, 100], [500, 300]] });
  expect(await draw([600, 100], [615, 300], true)).toEqual({ snapped: 0, ends: [[600, 100], [615, 300]] });
  // 끝점만 옮겨 기울이고 다시 곧게 편다.
  await drag(page, canvas, 615, 300, 105, -100);
  expect(await ends()).toEqual([[600, 100], [720, 200]]);
  await drag(page, canvas, 720, 200, 0, -92);
  expect(await ends()).toEqual([[600, 100], [720, 100]]);
  await shot(page, "sketch-line");
  expect(errors).toEqual([]);
});

const pixelsOf = (image: Locator) => image.evaluate(async (img: HTMLImageElement) => {
  await img.decode();
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  const p = ctx.getImageData(0, 0, c.width, c.height).data;
  const has = (r: number, g: number) => p.some((v, i) => i % 4 === 0 && v === r && p[i + 1] === g);
  return { width: c.width, red: has(233, 52), green: has(22, 163) };
});

test("스케치 우클릭: 채팅과 고른 메모에 바로 첨부한다", async ({ page }) => {
  const now = Date.now();
  await api("/api/v1/notes", { upserts: [
    { id: "sketch-target", kind: "note", title: "회의 메모", body: "첫 줄", parentId: null, position: null, createdAt: now, updatedAt: now },
    { id: "sketch-other", kind: "note", title: "다른 메모", body: "그대로", parentId: null, position: null, createdAt: now, updatedAt: now },
  ], deletes: [] });
  const { editor, canvas, chat, choose, errors } = await sketch(page);
  const menu = page.getByRole("menu").filter({ hasText: "채팅에 첨부" });
  const entry = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  await canvas.click({ button: "right", position: { x: 300, y: 200 } });
  await expect(entry("채팅에 첨부")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await choose("빨강");
  await choose("사각형");
  await drag(page, canvas, 100, 100, 180, 120);
  await canvas.click({ button: "right", position: { x: 300, y: 200 } });
  await expect(menu).toBeVisible();
  await shot(page, "sketch-context");
  await entry("메모에 첨부").click();
  const picker = page.locator(".sketch-save");
  await picker.getByLabel("메모 찾기").fill("회의");
  await button(picker, "회의 메모").click();
  await shot(page, "sketch-attach-note");
  await button(picker, "첨부").click();
  await expect(editor.getByRole("status")).toContainText("회의 메모 · 메모에 첨부했습니다.");
  const { items } = await api("/api/v1/notes");
  const body = (id: string) => items.find((item: { id: string }) => item.id === id).body;
  expect(body("sketch-target")).toMatch(/^첫 줄\n\n!\[\]\(\/api\/v1\/notes\/images\/[0-9a-f]{64}\)\n$/);
  expect(body("sketch-other")).toBe("그대로");
  // 실제 시스템 클립보드는 건드리지 않고 넘긴 PNG만 확인한다.
  await page.evaluate(() => { navigator.clipboard.write = async ([item]) => { document.body.dataset.copied = (await item!.getType("image/png")).type; }; });
  await canvas.click({ button: "right", position: { x: 300, y: 200 } });
  await entry("이미지 복사").click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "image/png");
  await expect(menu).toHaveCount(0);
  await canvas.click({ button: "right", position: { x: 300, y: 200 } });
  const [download] = await Promise.all([page.waitForEvent("download"), entry("이미지 다운로드").click()]);
  expect(download.suggestedFilename()).toMatch(/^스케치 .+\.png$/);
  await expect(menu).toHaveCount(0);
  await canvas.click({ button: "right", position: { x: 300, y: 200 } });
  await entry("채팅에 첨부").click();
  await expect(editor).toBeHidden();
  const thumb = chat.locator(".chat-composer .chat-chip-thumb");
  await expect(thumb).toBeVisible();
  expect(await pixelsOf(thumb)).toMatchObject({ width: 1440, red: true });
  expect(errors.filter((msg) => !msg.includes("Applying inline style violates"))).toEqual([]);
});

test("스케치 도면: 저장한 개체를 메모에서 다시 편집하고, 덮어쓰고, 새 스케치에 불러온다", async ({ page }) => {
  const { editor, canvas, chat, choose, errors } = await sketch(page);
  const drawings = async () => (await api("/api/v1/notes")).items.filter((item: { body: string }) => item.body === "Relay 도면");
  const frame = editor.locator(".sketch-frame"), picker = page.locator(".sketch-save");
  // 도면으로 저장하기는 첨부 바로 왼쪽에 있다.
  const [left, right] = await Promise.all([button(editor, "도면으로 저장").boundingBox(), button(editor, "첨부").boundingBox()]);
  expect(right!.x - left!.x - left!.width).toBeLessThan(12);
  await choose("빨강");
  await choose("사각형");
  await drag(page, canvas, 100, 100, 180, 120);
  await editor.locator('input[type="file"]').setInputFiles({ name: "사진.png", mimeType: "image/png", buffer: Buffer.from(await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 120; c.height = 90;
    c.getContext("2d")!.fillRect(0, 0, 120, 90);
    return c.toDataURL().split(",")[1];
  }), "base64") });
  await expect(frame).toBeVisible();
  const photo = (await frame.boundingBox())!;
  await choose("도면으로 저장");
  await picker.getByLabel("도면 이름").fill("회의실 배치");
  await shot(page, "sketch-drawing-save");
  await button(picker, "저장").click();
  await expect(editor.getByRole("status")).toContainText("회의실 배치 · 도면으로 저장했습니다.");
  const [first] = await drawings();
  expect(first).toMatchObject({ title: "회의실 배치.png", file: { format: "image", type: "image/png" } });
  await choose("스케치 창 닫기");
  await expect(editor).toHaveCount(0);

  // 메모의 그림 보기에서 스케치를 열면 그림 한 장이 아니라 개체로 열린다.
  await page.locator('[data-dock-item="notes"]').click();
  const notes = page.locator('[data-window="notes"]');
  await notes.getByText("회의실 배치.png").first().click();
  await expect(notes.locator(".note-file-kind")).toHaveText("도면");
  await expect(notes.locator(".viewer-image-box img")).toBeVisible();
  await button(notes, "스케치").click();
  await expect(canvas).toBeVisible();
  await page.keyboard.press("Control+a");
  await expect(editor.getByRole("status")).toHaveText("2개 선택");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await button(notes, "스케치").click();
  await expect(canvas).toBeVisible();
  await page.keyboard.press("v");
  const spot = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: photo.x - spot.x + photo.width / 2, y: photo.y - spot.y + photo.height / 2 } });
  expect((await frame.boundingBox())!.width).toBeCloseTo(photo.width, 0);
  await page.keyboard.press("Delete");
  await choose("녹색");
  await choose("원");
  await drag(page, canvas, 400, 300, 100, 100);
  await choose("도면으로 저장");
  await expect(picker.getByLabel("도면 이름")).toHaveValue("회의실 배치");
  await button(picker, "덮어쓰기").click();
  await expect(editor.getByRole("status")).toContainText("도면으로 저장했습니다.");
  const saved = await drawings();
  expect(saved).toHaveLength(1);
  expect(saved[0].id).toBe(first.id);
  expect(saved[0].file.blob).not.toBe(first.file.blob);
  // 메모에서 연 스케치도 지금 보는 채팅에 바로 붙이고, 편집하던 창은 그대로 둔다.
  await canvas.click({ button: "right", position: { x: 300, y: 250 } });
  await page.getByRole("menuitem", { name: "채팅에 첨부", exact: true }).click();
  await expect(chat.locator(".chat-composer .chat-chip-thumb")).toHaveCount(1);
  await expect(chat).toHaveAttribute("data-focused", "");
  await page.locator('[data-dock-item="sketch"]').click();
  await choose("스케치 창 닫기");
  await expect(editor).toHaveCount(0);

  // 새 스케치에서 불러오고, 그리던 것이 있으면 그 위에 얹는다.
  await page.locator('[data-dock-item="chat"]').click();
  await chat.locator(".chat-plus").click();
  await page.getByRole("menuitem", { name: /스케치 추가/ }).click();
  await expect(canvas).toBeVisible();
  for (const count of [2, 4]) {
    await choose("도면 불러오기");
    await button(picker, "회의실 배치").click();
    await shot(page, "sketch-drawing-load");
    await button(picker, "불러오기").click();
    await expect(picker).toHaveCount(0);
    await page.keyboard.press("Control+a");
    await expect(editor.getByRole("status")).toHaveText(count + "개 선택");
  }
  await choose("실행 취소");
  await page.keyboard.press("Control+a");
  await expect(editor.getByRole("status")).toHaveText("2개 선택");
  await shot(page, "sketch-drawing");
  await choose("첨부");
  await expect(chat.locator(".chat-composer .chat-chip-thumb")).toHaveCount(2);
  const thumb = chat.locator(".chat-composer .chat-chip-thumb").last();
  expect(await pixelsOf(thumb)).toEqual({ width: 1440, red: true, green: true });
  expect(errors.filter((msg) => !msg.includes("Applying inline style violates"))).toEqual([]);
});
