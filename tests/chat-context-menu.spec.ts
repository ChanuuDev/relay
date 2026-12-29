import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, finished, prepare, useFakeAgents } from "./chat-helpers";
import { clipboardText, env, grantClipboard, root, shot } from "./web-helpers";

useFakeAgents();

const action = (page: Page, name: string) => page.getByRole("menu").getByRole("menuitem", { name, exact: true });

async function right(target: Locator) {
  // 앱이 전파를 멈추더라도 실제 우클릭 이벤트에서 브라우저 메뉴까지 막았는지 확인한다.
  const observed = await target.evaluateHandle(() => {
    const state: { event?: Event } = {};
    window.addEventListener("contextmenu", (event) => { state.event = event; }, { capture: true, once: true });
    return state;
  });
  await target.click({ button: "right" });
  expect(await observed.evaluate((state) => state.event?.defaultPrevented)).toBe(true);
  await observed.dispose();
  await expect(target.page().getByRole("menu")).toHaveCount(1);
}

test("첫 답변의 한 줄 주제를 최근 대화에 표시하고 작성 도중 글자와 도구를 함께 키운다", async ({ page }) => {
  const { chat, input, errors } = await prepare(page, {}, ["설정에서 글자와 버튼을 함께 키우고 싶어요"]);
  await expect(chat.locator(".chat-title")).toHaveText("글자와 버튼 크기 조절");
  await expect(chat.locator(".chat-recent .chat-thread-title")).toHaveText("글자와 버튼 크기 조절");
  await shot(chat.locator(".chat-recent"), "chat-title");
  await input.fill("작성 중인 내용");
  const sizes = () => chat.evaluate(el => {
    const css = (selector: string) => getComputedStyle(el.querySelector(selector)!);
    return [css(".chat-editor").fontSize, css(".chat-input").paddingLeft, css(".chat-send").width].map(parseFloat);
  });
  const normal = await sizes();
  for (let i = 13; i < 32; i++) await input.press("Control+Equal");
  await expect.poll(async () => (await sizes()).every((value, i) => value > normal[i])).toBe(true);
  await expect(input).toBeFocused();
  await expect(input).toHaveText("작성 중인 내용");
  await expect(chat.locator(".chat-send")).toBeInViewport({ ratio: 1 });
  await shot(chat.locator(".chat-input"), "chat-scale-32");
  await input.press("Control+0");
  await expect.poll(sizes).toEqual(normal);
  expect(errors).toEqual([]);
});

test("채팅 우클릭: 최근 대화·스페이스·봇 목록에서 가리킨 채팅만 열고 이름을 바꾸거나 지운다", async ({ page }) => {
  const { chat, botId, id } = await prepare(page, {}, ["초안 검토"]);
  const { space } = await api("/api/v1/chats/spaces", { name: "자료실", workDir: null, bots: [botId] });
  const { thread } = await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${botId}` }, text: "발표 준비", spaceId: space.id });
  await finished(page, thread.id);
  await page.reload();
  const title = chat.locator(".chat-title");
  const recent = chat.locator(".chat-recent .chat-thread");
  const inSpace = chat.locator(".chat-spaces .chat-thread");
  const bot = chat.locator(".chat-bots:not(.chat-spaces) .chat-bot", { hasText: "개발 봇" });
  const loose = bot.locator(".chat-thread");
  await expect(title).toHaveText("초안 검토");
  await right(recent.filter({ hasText: "발표 준비" }));
  await expect(title).toHaveText("초안 검토");
  await action(page, "채팅 열기").click();
  await expect(title).toHaveText("발표 준비");
  await expect(inSpace).toHaveAttribute("aria-current", "true");
  const toggle = bot.locator(".chat-bot-toggle");
  await right(chat.locator(".chat-space .chat-bot-toggle"));
  await expect(action(page, "봇 배치")).toBeVisible();
  await action(page, "접기").click();
  await expect(inSpace).toBeHidden();
  await chat.locator(".chat-space .chat-bot-toggle").press("Shift+F10");
  await action(page, "펼치기").click();
  await expect(inSpace).toBeVisible();
  await right(toggle);
  await expect(action(page, "봇 설정")).toBeVisible();
  await expect(action(page, "채팅 지우기")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await right(loose);
  await expect(action(page, "이름 바꾸기")).toBeVisible();
  await shot(chat, "chat-context-thread");
  await action(page, "이름 바꾸기").click();
  const rename = page.getByRole("dialog", { name: "채팅 이름 바꾸기" });
  const name = rename.getByRole("textbox", { name: "채팅 이름" });
  await expect(name).toHaveValue("초안 검토");
  await expect(name).toBeFocused();
  await shot(chat, "chat-rename");
  const width = await rename.evaluate(panel => {
    const style = getComputedStyle(panel);
    return { inner: panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      input: panel.querySelector("input")!.offsetWidth };
  });
  expect(width.input).toBe(width.inner);
  const row = (await loose.boundingBox())!;
  await expect.poll(async () => {
    const box = (await rename.boundingBox())!;
    return Math.min(Math.abs(box.y - row.y - row.height), Math.abs(row.y - box.y - box.height));
  }).toBeLessThan(12);
  await name.fill("취소할 이름");
  await name.press("Escape");
  await expect(rename).toBeHidden();
  await expect(loose).toBeFocused();
  await loose.press("Shift+F10");
  await action(page, "이름 바꾸기").click();
  await expect(name).toHaveValue("초안 검토");
  await name.fill("수정본 검토");
  await name.press("Enter");
  await expect(rename).toBeHidden();
  await expect(loose).toContainText("수정본 검토");
  await expect(recent.filter({ hasText: "수정본 검토" })).toHaveCount(1);
  await expect(title).toHaveText("발표 준비");
  await shot(chat.locator(".chat-sidebar"), "chat-rename-saved");
  await right(inSpace);
  await action(page, "이름 바꾸기").click();
  await expect(name).toHaveValue("발표 준비");
  await name.fill("저장하지 않을 이름");
  await loose.click();
  await expect(rename).toBeHidden();
  await expect(inSpace).toContainText("발표 준비");
  await expect(title).toHaveText("수정본 검토");
  await expect(chat.locator(".chat-bubble")).toHaveText("초안 검토");

  const confirm = page.getByRole("alertdialog", { name: "이 채팅을 지울까요?" });
  for (const choice of ["취소", "지우기"]) {
    await right(inSpace);
    await action(page, "채팅 지우기").click();
    await expect(confirm).toContainText("발표 준비");
    await confirm.getByRole("button", { name: choice, exact: true }).click();
    await expect(confirm).toBeHidden();
    await expect(inSpace).toHaveCount(choice === "취소" ? 1 : 0);
  }
  await expect(recent).toHaveCount(1);
  await expect(title).toHaveText("수정본 검토");
  expect((await api("/api/v1/chats")).items).toMatchObject([{ id, title: "수정본 검토" }]);
});

test("채팅 우클릭: 열린 메뉴의 대상을 바꾸고 메시지 원문·선택 영역·코드·링크를 구별해 복사한다", async ({ page, context }) => {
  await grantClipboard(context);
  const code = "if (ready) {\n  start();\n}";
  const link = "https://example.org/guide";
  const text = ["**준비 단계**를 검토해 주세요", "", "```ts", code, "```", "", `[안내서](${link})`].join("\n");
  const { chat, id, input } = await prepare(page, {}, [text]);
  const reply = chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose');
  const sent = chat.locator(".chat-bubble strong");
  const received = reply.locator("strong", { hasText: "준비 단계" });
  const menu = page.getByRole("menu");
  async function copy(item: string, expected: string) {
    await action(page, item).click();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => clipboardText(page)).toBe(expected);
  }
  await right(received);
  await expect(action(page, "메시지 복사")).toBeVisible();
  await right(sent);
  await copy("메시지 복사", text);
  await right(received);
  await copy("메시지 복사", (await api(`/api/v1/chats/${id}`)).messages.at(-1).text);
  await sent.evaluate((node) => window.getSelection()!.selectAllChildren(node));
  await right(sent);
  await expect(action(page, "선택 영역 복사")).toBeVisible();
  await shot(chat, "chat-context-message");
  await copy("선택 영역 복사", "준비 단계");
  await right(reply.locator("pre code"));
  await copy("코드 복사", code);
  await right(reply.getByText("안내서", { exact: true }));
  await copy("링크 복사", link);
  await right(sent);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await right(received);
  await input.click();
  await expect(menu).toHaveCount(0);
  await expect(input).toBeFocused();
});

test("채팅 우클릭: 보낸 파일의 경로와 원본을 받고, 첨부 그림을 확대해 같은 이미지로 내려받는다", async ({ page, context }) => {
  await grantClipboard(context);
  const { chat, id } = await prepare(page);
  const file = path.join(env.dir, "검토안.md");
  writeFileSync(file, "# 검토안\n");
  const png = readFileSync(path.join(root, "src/web/public/icons/providers/openai.png"));
  const image = await api("/api/v1/chats/uploads", { name: "표지.png", type: "image/png", data: png.toString("base64") });
  await api(`/api/v1/chats/${id}/messages`, { text: "자료 확인", attachments: [
    { kind: "file", name: "검토안.md", path: file },
    { kind: "image", name: image.name, path: image.path, size: image.size, type: image.type },
  ] });
  await finished(page, id);
  await page.reload();
  const sent = chat.locator('.chat-msg[data-role="user"]');
  const fileChip = sent.getByRole("button", { name: "파일 검토안.md 열기" });
  await right(fileChip);
  await expect(action(page, "Relay로 열기")).toBeVisible();
  await action(page, "경로 복사").click();
  await expect.poll(() => clipboardText(page)).toBe(file);
  await right(fileChip);
  const download = async () => {
    const saving = page.waitForEvent("download");
    await action(page, "다운로드").click();
    const saved = await saving;
    return readFileSync(await saved.path());
  };
  expect(await download()).toEqual(readFileSync(file));
  await right(sent.getByRole("button", { name: "그림 표지.png 크게 보기" }));
  await action(page, "이미지 크게 보기").click();
  const lightbox = page.getByRole("dialog", { name: "표지.png" });
  await expect(lightbox.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  // 그림 쓰기는 브라우저 안에서 받아서 해독한다. PC의 실제 클립보드는 건드리지 않는다.
  const copied = await page.evaluateHandle(() => {
    const result: { size?: number[] } = {};
    Object.defineProperty(navigator.clipboard, "write", { value: async (items: ClipboardItem[]) => {
      const image = await createImageBitmap(await items[0]!.getType("image/png"));
      result.size = [image.width, image.height];
      image.close();
    } });
    return result;
  });
  await right(lightbox.locator("img"));
  await action(page, "이미지 복사").click();
  await expect.poll(() => copied.evaluate((result) => result.size)).toEqual([png.readUInt32BE(16), png.readUInt32BE(20)]);
  await copied.dispose();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await right(lightbox.locator("img"));
  const imageMenu = page.getByRole("menu", { name: "이미지 작업" });
  await expect(imageMenu.getByRole("menuitem", { name: "다운로드" })).toBeVisible();
  await shot(imageMenu, "chat-context-image");
  expect(await download()).toEqual(png);
  await expect(lightbox).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lightbox).toBeHidden();

  await right(fileChip);
  await action(page, "Relay로 열기").click();
  const viewer = page.locator('.window[data-window="viewer"]');
  await expect(viewer.locator(".viewer-status-side")).toHaveText(file);
  await viewer.locator('.window-control[aria-label*="닫기"], [aria-label="닫기"]').first().click();
  await right(fileChip);
  await action(page, "Relay 파일 탐색기로 열기").click();
  const selected = page.locator('.window[data-window="files"] [role=option][aria-selected=true]');
  await expect(selected).toContainText("검토안.md");
});
