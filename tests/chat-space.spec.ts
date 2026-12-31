import { existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api, finished, seedBotProfile, useFakeAgents } from "./chat-helpers";
import { env, ready, shot } from "./web-helpers";
import { barePath, barePaths, peerPath, peerPaths } from "../src/remote/paths";

// 스페이스: 채팅을 묶고, 봇을 배치하고, 질문마다 봇을 골라 보낸다. 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다.
useFakeAgents();

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 확인 창(radix)은 뒤쪽 스크롤을 잠그는 <style>을 넣는데 CSP가 막는다. 화면은 본래 스크롤되지 않아 달라지는 것이 없다(mobile-helpers.ts와 같다).
  page.on("console", (message) => { if (message.type() === "error" && !/status of (400|409|410|422)/.test(message.text()) && !/Applying inline style violates the following Content Security Policy/.test(message.text())) errors.push(message.text()); });
  await ready(page);
  await page.locator('.dock-item[aria-label="채팅"]').click();
  const chat = page.locator('.window[data-window="chat"]');
  await expect(chat.locator(".chat-sidebar")).toBeVisible();
  return { errors, chat, input: chat.getByLabel("보낼 말"), picker: chat.locator(".chat-bot-pick"), menu: page.locator(".chat-bot-menu") };
}
const threads = async () => (await api<{ items: Array<{ id: string; spaceId?: string; targetName: string; title: string }> }>("/api/v1/chats")).items;
const spaces = async () => (await api<{ supported?: boolean; items: Array<{ id: string; name: string; workDir: string | null; workDirName: string | null; bots: Array<{ name: string }>; workDirIssue?: { kind: string } }> }>("/api/v1/chats/spaces")).items;

test("왼쪽 목록의 새 채팅 버튼은 아이콘만 보이고, 아이콘 버튼마다 툴팁이 뜬다", async ({ page }) => {
  await api("/api/v1/bots/native", { name: "개발 봇", engine: "codex", level: "full", projectPaths: [env.dir] });
  await api("/api/v1/chats/spaces", { name: "문서", workDir: null, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  const side = chat.locator(".chat-sidebar"), hint = page.getByRole("tooltip");
  for (const name of ["문서 스페이스에서 새 채팅", "개발 봇과 새 채팅"]) {
    const button = side.getByRole("button", { name });
    await expect(button).toHaveText("");
    await expect(button.locator("svg")).toBeVisible();
    await button.hover();
    await expect(hint).toHaveText("새 채팅");
    await shot(page, name.startsWith("문서") ? "new-chat-icon-space" : "new-chat-icon-bot");
    await page.mouse.move(0, 0);
    await expect(hint).toHaveCount(0);
  }
  // 글자가 없는 버튼은 이름을 툴팁으로만 알 수 있다.
  expect(await side.locator("button").evaluateAll((items) => items.filter((item) => !item.textContent?.trim() && !item.dataset.tooltip).map((item) => item.getAttribute("aria-label")))).toEqual([]);
  await side.getByRole("button", { name: "문서 스페이스에서 새 채팅" }).click();
  await expect(chat.locator(".chat-title")).toHaveText("새 채팅");
  expect(errors).toEqual([]);
});

test("스페이스와 봇 줄은 상태별 개수를 배지로 보이고, 진행 중이면 배지가 숨 쉬고 줄에 바탕을 깔며, 펼침 표시는 줄마다 같은 자리에 있다", async ({ page }) => {
  const bot = (await api("/api/v1/bots/native", { name: "개발 봇", engine: "claude", level: "work", ask: true, projectPaths: [env.dir] })).bot;
  const space = async (name: string) => (await api("/api/v1/chats/spaces", { name, workDir: null, workDirName: null, bots: [bot.id] })).space.id as string;
  const busy = await space("릴레이 프로젝트");
  await space("cosa");
  const start = async (text: string) => {
    let id = "";
    await expect(async () => { id = (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text, spaceId: busy })).thread.id; }).toPass({ timeout: 20_000 });
    return id;
  };
  const stopped = await start("#slow 옛 기록 검토");
  await expect.poll(async () => (await api(`/api/v1/chats/${stopped}`)).thread.state).toBe("working");
  await api(`/api/v1/chats/${stopped}/stop`, {});
  await finished(page, stopped);
  await finished(page, await start("#crash 배포 점검"));
  const working = [await start("#slow 로그 정리"), await start("#slow 문서 정리")];
  const asking = await start("원격에 올려 줘 #ask");

  const { chat, errors } = await open(page), side = chat.locator(".chat-sidebar"), hint = page.getByRole("tooltip");
  const row = (name: string) => side.locator(".chat-space", { hasText: name }).locator(".chat-bot-row"), badges = row("릴레이 프로젝트").locator(".chat-work-badge");
  await expect(badges).toHaveText(["+2", "1", "1", "1"], { timeout: 20_000 });
  expect(await badges.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")))).toEqual(["진행 중 2개", "승인·답변 대기 1개", "멈춤 1개", "오류 1개"]);
  await expect(row("cosa").locator(".chat-work-badge")).toHaveCount(0);
  // 이름의 글자색은 그대로 두고 줄의 바탕으로 알린다.
  const look = (name: string) => row(name).evaluate((item) => [getComputedStyle(item).backgroundColor, getComputedStyle(item.querySelector(".chat-bot-name")!).color]);
  const [busyFill, busyText] = await look("릴레이 프로젝트"), [restFill, restText] = await look("cosa");
  expect(busyFill).not.toBe(restFill);
  expect(busyText).toBe(restText);
  // 숨 쉬는 것은 진행 중 배지뿐이고, 다른 상태는 가만히 있다.
  expect(await badges.evaluateAll((items) => items.map((item) => item.getAnimations().filter((one) => one instanceof CSSAnimation).length))).toEqual([1, 0, 0, 0]);
  const opacity = () => badges.first().evaluate((item) => Number(getComputedStyle(item).opacity));
  await expect.poll(opacity, { intervals: [100] }).toBeLessThan(.6);
  await expect.poll(opacity, { intervals: [100] }).toBeGreaterThan(.85);
  // 배지가 많아도 이름을 자르거나 줄의 단추와 겹치지 않는다.
  expect(await row("릴레이 프로젝트").evaluate((item) => {
    const name = item.querySelector<HTMLElement>(".chat-bot-name")!, right = Math.max(...Array.from(item.querySelectorAll(".chat-work-badge"), (badge) => badge.getBoundingClientRect().right));
    return [name.scrollWidth <= name.clientWidth, right <= item.querySelector(".chat-bot-gear")!.getBoundingClientRect().left];
  })).toEqual([true, true]);
  await badges.first().hover();
  await expect(hint).toContainText("진행 중 2개");
  await expect(hint).toContainText("로그 정리");
  await shot(page, "space-status");
  // 최근 대화는 스페이스별로 묶이지 않으므로 툴팁의 첫 줄에서 어느 스페이스의 어느 봇인지 알려 준다.
  await side.locator(".chat-recent .chat-thread", { hasText: "로그 정리" }).hover();
  await expect(hint).toContainText("릴레이 프로젝트 · 개발 봇");
  await shot(page, "recent-space");
  await page.mouse.move(0, 0);

  // 폴더 확인 같은 꼬리표나 단추 수가 달라도 펼침 표시는 같은 세로줄에 있고, 그 자리를 눌러도 펼쳐진다.
  const chevrons = side.locator(".chat-bot-row .chat-bot-chevron");
  expect(await chevrons.count()).toBeGreaterThan(2);
  const centers = await chevrons.evaluateAll((items) => items.map((item) => { const box = item.getBoundingClientRect(); return Math.round(box.x + box.width / 2); }));
  expect(new Set(centers).size).toBe(1);
  await row("cosa").scrollIntoViewIfNeeded();
  const toggle = row("cosa").locator(".chat-bot-toggle"), was = await toggle.getAttribute("aria-expanded"), box = (await row("cosa").boundingBox())!;
  await page.mouse.click(centers[0]!, box.y + box.height / 2);
  await expect(toggle).not.toHaveAttribute("aria-expanded", was!);

  // 진행 중인 것이 없어지면 배지와 바탕이 함께 사라진다.
  for (const id of working) await api(`/api/v1/chats/${id}/stop`, {});
  await expect(badges).toHaveText(["1", "3", "1"], { timeout: 20_000 });
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await look("릴레이 프로젝트"))[0] === (await look("cosa"))[0]).toBe(true);
  expect(errors).toEqual([]);
  // 허락을 기다리는 에이전트까지 끝내야 시험 폴더를 지울 수 있다.
  await api(`/api/v1/chats/${asking}/stop`, {});
  await finished(page, asking);
});

test("스페이스는 첫 글자를 아바타로 보이고, 설정에서 이미지를 지정하거나 다시 첫 글자로 돌린다", async ({ page }) => {
  await api("/api/v1/chats/spaces", { name: "cosa", workDir: null, workDirName: null, bots: [] });
  await api("/api/v1/chats/spaces", { name: "릴레이 프로젝트", workDir: null, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  const row = (name: string) => chat.locator(".chat-space", { hasText: name }), face = (name: string) => row(name).locator('.chat-bot-row [data-slot="avatar"]');
  await expect(face("cosa")).toHaveText("C");
  await expect(face("릴레이 프로젝트")).toHaveText("릴");
  const dialog = page.locator(".planner-dialog.chat-space-dialog"), crop = page.locator(".bot-profile-dialog");
  const edit = async () => { await row("cosa").locator(".chat-bot-row").hover(); await row("cosa").getByRole("button", { name: "cosa 스페이스 설정" }).click(); await expect(dialog).toBeVisible(); };
  await edit();
  await shot(page, "space-face-letter");
  await dialog.locator('input[type="file"]').setInputFiles(path.resolve("src/web/public/icons/providers/openai.png"));
  await crop.getByRole("button", { name: "적용" }).click();
  await expect(dialog.locator('[data-slot="avatar-image"]')).toBeVisible();
  await shot(page, "space-face-picked");
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(face("cosa").locator("img")).toBeVisible();
  await expect(face("릴레이 프로젝트").locator("img")).toHaveCount(0);
  await shot(page, "space-face-saved");
  await page.reload();
  await expect(face("cosa").locator("img")).toBeVisible();

  // 툴팁이 떠 있어도 Esc 한 번에 창이 닫힌다.
  await edit();
  const close = dialog.getByRole("button", { name: "닫기" }), hint = page.getByRole("tooltip");
  await expect(async () => { await page.mouse.move(5, 5); await close.hover(); await expect(hint).toHaveText("닫기", { timeout: 1_000 }); }).toPass();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0, { timeout: 2_000 });

  await edit();
  await dialog.getByRole("button", { name: "첫 글자로 표시" }).click();
  await crop.getByRole("button", { name: "첫 글자로 표시" }).click();
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(face("cosa").locator("img")).toHaveCount(0);
  await expect(face("cosa")).toHaveText("C");
  expect(errors).toEqual([]);
});

test("채팅 파일 트리의 클릭·범위·개별 선택과 여러 파일 첨부, 더블클릭 열기", async ({ page }) => {
  const root = path.join(env.dir, "작업 자료"), docs = path.join(root, "문서");
  mkdirSync(docs, { recursive: true });
  const names = ["01-계획.md", "02-초안.md", "03-검토.md", "04-확정.md", "05-배포.md"];
  names.forEach((name, i) => writeFileSync(path.join(i < 2 ? docs : root, name), "파일 내용 " + i));
  await api("/api/v1/chats/spaces", { name: "문서", workDir: root, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  await chat.getByRole("button", { name: "문서 스페이스에서 새 채팅" }).click();
  const panel = chat.getByRole("complementary", { name: "스페이스 파일" });
  const file = (index: number) => panel.getByRole("button", { name: names[index], exact: true });
  const selected = panel.locator(".chat-file-row[data-selected] .chat-file-name");
  const viewer = page.locator('.window[data-window="viewer"]');
  const folder = panel.getByRole("button", { name: "문서", exact: true });
  await folder.click();
  await file(3).click();
  await expect(selected).toHaveText([names[3]]);
  await file(0).click({ modifiers: ["Shift"] });
  await expect(selected).toHaveText(names.slice(0, 4));
  await file(1).click({ modifiers: ["Control"] });
  await file(4).click({ modifiers: ["Control"] });
  const chosen = [names[0], names[2], names[3], names[4]];
  await expect(selected).toHaveText(chosen);
  await expect(viewer).toHaveCount(0);
  await shot(panel, "tree-multi");
  await file(2).click({ button: "right" });
  await expect(page.locator(".chat-file-menu")).toContainText("4개 선택");
  await page.keyboard.press("Escape");
  await file(2).dragTo(chat.locator(".chat-scroll"));
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveText(chosen);
  await file(0).click();
  await file(2).click({ modifiers: ["Shift"] });
  await expect(selected).toHaveText(names.slice(0, 3));
  await page.keyboard.press("Shift+ArrowUp");
  await expect(selected).toHaveText(names.slice(0, 2));
  await folder.click({ modifiers: ["Control"] });
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(selected).toHaveText(["문서", ...names.slice(0, 2)]);
  await panel.getByRole("textbox").fill(".md");
  await expect(panel.getByRole("button", { name: /\.md$/ })).toHaveCount(5);
  await expect(selected).toHaveCount(0);
  await file(0).click();
  await file(4).click({ modifiers: ["Control"] });
  await expect(selected).toHaveCount(2);
  await expect(viewer).toHaveCount(0);
  await file(1).dblclick();
  await expect(viewer).toContainText("파일 내용 1");
  expect(errors).toEqual([]);
});

test("채팅 첨부 창의 여덟 방향 크기 조절과 파일·폴더 즐겨찾기", async ({ page }) => {
  const root = path.join(env.dir, "작업 자료");
  mkdirSync(path.join(root, "사진"), { recursive: true });
  writeFileSync(path.join(root, "검토.md"), "초안");
  await api("/api/v1/chats/spaces", { name: "첨부", workDir: root, workDirName: null, bots: [] });
  const { chat, errors } = await open(page);
  await chat.getByRole("button", { name: "첨부 스페이스에서 새 채팅" }).click();
  const plus = chat.locator(".chat-composer").getByRole("button", { name: "첨부", exact: true });
  const panel = page.locator(".chat-attach");
  const choose = async (name: RegExp) => {
    await plus.click();
    await panel.getByRole("menuitem", { name }).click();
    await expect(panel.locator(".chat-attach-resize")).toHaveCount(8);
  };
  await choose(/Relay 메모/);
  const box = async () => (await panel.boundingBox())!;
  for (const dir of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
    const handle = panel.locator(`[data-window-resize-handle="${dir}"]`);
    await handle.hover();
    const from = await box(), h = (await handle.boundingBox())!;
    const dx = dir.includes("w") ? -30 : dir.includes("e") ? 30 : 0;
    const dy = dir.includes("n") ? -30 : dir.includes("s") ? 12 : 0;
    await page.mouse.down();
    await page.mouse.move(h.x + h.width / 2 + dx, h.y + h.height / 2 + dy, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => {
      const to = await box();
      return [to.x - from.x, to.y - from.y, to.width - from.width, to.height - from.height].map(Math.round);
    }, { message: dir }).toEqual([Math.min(dx, 0), Math.min(dy, 0), Math.abs(dx), Math.abs(dy)]);
  }
  const resized = await box();
  await panel.getByRole("button", { name: "완료" }).click();
  await choose(/파일 탐색기/);
  await expect.poll(async () => (await box()).width).toBe(Math.round(resized.width));
  await expect.poll(async () => (await box()).height).toBe(Math.round(resized.height));
  const search = panel.getByRole("searchbox");
  await search.fill(root);
  await search.press("Enter");
  const file = panel.getByRole("option", { name: "검토.md" });
  const folder = panel.getByRole("button", { name: "사진", exact: true });
  for (const target of [file, folder]) {
    await target.click({ button: "right" });
    await page.getByRole("menuitem", { name: "즐겨찾기에 추가" }).click();
    await expect(target.locator(".chat-pick-star")).toHaveAttribute("data-pinned", "true");
  }
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveCount(0);
  await page.mouse.move(1, 1);
  await shot(panel, "attach-favorites");
  await panel.getByRole("button", { name: "즐겨찾기 및 위치 목록" }).click();
  await panel.getByRole("button", { name: "완료" }).click();
  await choose(/파일 탐색기/);
  const favorites = panel.getByRole("listbox", { name: "즐겨찾기" });
  await expect(favorites.locator(".chat-pick-name")).toHaveText(["검토.md", "사진"]);
  await favorites.getByRole("option").click();
  await favorites.getByRole("button", { name: "사진 폴더 붙이기" }).click();
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveText(["검토.md", "사진"]);
  await favorites.getByRole("option").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "즐겨찾기에서 제거" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".chat-link-menu")).toHaveCount(0);
  await expect(favorites).toBeVisible();
  await favorites.getByRole("option").click({ button: "right" });
  await page.getByRole("menuitem", { name: "즐겨찾기에서 제거" }).click();
  await expect(favorites.locator(".chat-pick-name")).toHaveText(["사진"]);
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveText(["검토.md", "사진"]);
  expect(readFileSync(path.join(root, "검토.md"), "utf8")).toBe("초안");
  await favorites.getByRole("button", { name: "사진", exact: true }).click();
  await expect(panel.locator(".chat-pick-here")).toHaveText("사진");
  await page.setViewportSize({ width: 480, height: 360 });
  await expect.poll(async () => {
    const r = await box();
    return r.x >= 11 && r.y >= 11 && r.x + r.width <= 469 && r.y + r.height <= 349;
  }).toBe(true);
  await panel.getByRole("button", { name: "완료" }).click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("채팅 파일 트리의 왼쪽 경계를 조절하고 폴더 경로와 파일을 대화로 끌어 놓는다", async ({ page }) => {
  const root = path.join(env.dir, "드롭 작업");
  const folder = path.join(root, "기획 자료");
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "문서.md");
  writeFileSync(file, "테스트");
  const bot = (await api("/api/v1/bots/native", { name: "개발 봇", engine: "codex", level: "full", projectPaths: [root] })).bot;
  for (const name of ["드롭 작업", "다른 작업"]) await api("/api/v1/chats/spaces", { name, workDir: root, workDirName: null, bots: [bot.id] });
  await page.setViewportSize({ width: 1380, height: 840 });
  const { chat, errors, input, picker, menu } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  const selectSpace = (name: string) => chat.getByRole("button", { name: name + " 스페이스에서 새 채팅" }).click();
  await selectSpace("드롭 작업");
  const tree = chat.getByRole("complementary", { name: "스페이스 파일" });
  const handle = chat.getByRole("separator", { name: "파일 트리 너비 조절" });
  const row = (name: string) => tree.getByRole("button", { name, exact: true });
  const width = () => tree.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  async function resize(dx: number) {
    await handle.hover();
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    expect(Math.abs(x - (await tree.boundingBox())!.x)).toBeLessThan(2);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 6 });
    await page.mouse.up();
  }
  await row("기획 자료").click();
  await expect(row("문서.md")).toBeVisible();
  await input.fill("검토 요청");
  await input.press("End");
  const initial = await width();
  await resize(-90);
  await expect.poll(width).toBe(initial + 90);
  await expect(row("문서.md")).toBeVisible();
  await selectSpace("다른 작업");
  await expect.poll(width).toBe(initial + 90);
  await selectSpace("드롭 작업");
  await expect(input).toHaveText("검토 요청");
  await expect.poll(width).toBe(initial + 90);
  await handle.press("ArrowRight");
  await expect.poll(width).toBe(initial + 74);
  await handle.dblclick();
  await expect.poll(width).toBe(initial);
  await input.press("End");
  await row("기획 자료").dragTo(input);
  const paths = input.locator(".chat-path");
  await expect(input).toHaveText("검토 요청 기획 자료");
  await expect(paths).toHaveAttribute("data-tooltip", folder);
  await expect(paths.locator("svg")).toBeVisible();
  await input.press("Backspace");
  await expect(input).toHaveText("검토 요청");
  await input.press("Control+z");
  await expect(paths).toHaveText("기획 자료");
  await selectSpace("다른 작업");
  await selectSpace("드롭 작업");
  await expect(paths).toHaveAttribute("data-tooltip", folder);
  await input.press("End");
  const chips = chat.locator(".chat-composer .chat-chip");
  await expect(chips).toHaveCount(0);
  await row("기획 자료").click();
  await row("문서.md").dragTo(chat.locator(".chat-scroll"), { targetPosition: { x: 40, y: 40 } });
  await expect(chips).toHaveAttribute("data-kind", "file");
  await expect(chips).toHaveAttribute("data-tooltip", "파일 · " + file);
  await tree.getByRole("textbox").fill("문서.md");
  await expect(row("문서.md")).toContainText("기획 자료/");
  await row("문서.md").dragTo(input);
  await expect(chips).toHaveCount(1);
  await expect(input).toHaveText("검토 요청 기획 자료");
  await expect(chat.locator(".chat-tree-drop")).toHaveCount(0);
  await shot(page, "tree-dropped");
  await row("검색 지우기").click();
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(handle).toBeHidden();
  await chat.getByRole("button", { name: "스페이스 파일", exact: true }).click();
  await expect.poll(width).toBe(310);
  await resize(60);
  await expect.poll(width).toBe(250);
  const source = row("기획 자료");
  const stage = (await chat.locator(".chat-stage").boundingBox())!;
  await source.hover();
  await page.mouse.down();
  await page.mouse.move(stage.x + 50, stage.y + 50, { steps: 8 });
  await expect(chat.locator(".chat-tree-drop")).toHaveText("폴더 경로 넣기");
  await page.mouse.up();
  await expect(handle).toBeHidden();
  await expect(paths).toHaveText(["기획 자료", "기획 자료"]);
  await expect(input).toHaveText("검토 요청 기획 자료 기획 자료");
  await picker.click();
  await menu.getByRole("radio", { name: /개발 봇/ }).click();
  await page.keyboard.press("Escape");
  await input.press("End");
  await input.pressSequentially(" 확인");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="user"] .chat-path')).toHaveText(["기획 자료", "기획 자료"]);
  const [thread] = await threads();
  const detail = await api(`/api/v1/chats/${thread!.id}`);
  expect(detail.messages[0].text).toBe(`검토 요청 ${folder} ${folder} 확인`);
  expect(errors).toEqual([]);
});

test("채팅 파일 트리는 스페이스 안에서 검색하고 복사·이름 변경·삭제·속성을 처리한다", async ({ page }) => {
  const root = path.join(env.dir, "작업 자료");
  const docs = path.join(root, "문서");
  const other = path.join(env.dir, "별도 작업");
  const output = path.join(root, "결과");
  for (const dir of [docs, other, output]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(docs, "기획안.md"), "# 작업 초안");
  writeFileSync(path.join(other, "기획안-비공개.md"), "다른 스페이스");
  writeFileSync(path.join(root, "README.md"), "# 안내");
  for (const workDir of [root, other]) await api("/api/v1/chats/spaces", { name: path.basename(workDir), workDir, workDirName: null, bots: [] });
  await page.route("**/api/v1/files/clipboard", (route) => route.fulfill({ json: { schemaVersion: 1, count: 1 } }));
  await page.setViewportSize({ width: 1380, height: 840 });
  const { chat, errors } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  const selectSpace = (name: string) => chat.getByRole("button", { name: name + " 스페이스에서 새 채팅" }).click();
  await selectSpace("작업 자료");
  const panel = chat.getByRole("complementary", { name: "스페이스 파일" });
  const toggle = chat.getByRole("button", { name: "스페이스 파일", exact: true });
  const row = (name: string) => panel.getByRole("button", { name, exact: true });
  const command = async (name: string, action: string) => {
    await row(name).click({ button: "right" });
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await expect(row("문서")).toBeVisible();
  await expect(row("기획안.md")).toHaveCount(0);
  const search = panel.getByRole("textbox", { name: "스페이스 파일 검색" });
  await search.fill("기획안");
  await expect(row("기획안.md")).toContainText("문서/");
  await expect(panel).not.toContainText("비공개");
  await command("기획안.md", "속성");
  await expect(page.locator(".properties-title")).toHaveText("기획안.md");
  await page.keyboard.press("Escape");
  await expect(page.locator(".properties-dialog")).toHaveCount(0);
  await row("검색 지우기").click();
  await row("문서").click();
  await expect(row("기획안.md")).toBeVisible();
  await shot(page, "chat-files");
  await row("기획안.md").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "탐색기에서 보기" })).toBeVisible();
  await shot(page, "chat-files-menu");
  await page.getByRole("menuitem", { name: "복사", exact: true }).click();
  await command("결과", "붙여넣기");
  await expect(row("기획안.md")).toHaveCount(2);
  await row("문서").click();
  await expect(row("기획안.md")).toHaveCount(1);
  await command("기획안.md", "이름 바꾸기");
  const edit = panel.getByRole("textbox", { name: /새 이름/ });
  await edit.fill("최종.md");
  await edit.press("Enter");
  await expect(row("최종.md")).toBeVisible();
  const copy = path.join(output, "최종.md");
  expect(readFileSync(copy, "utf8")).toBe("# 작업 초안");
  await command("최종.md", "삭제");
  const confirm = page.locator(".confirm-dialog");
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(confirm).toHaveCount(0);
  expect(existsSync(copy)).toBe(true);
  await command("최종.md", "삭제");
  await confirm.locator("[data-variant=destructive]").click();
  await expect.poll(() => existsSync(copy)).toBe(false);
  await expect(confirm).toHaveCount(0);
  await expect(row("최종.md")).toHaveCount(0);
  expect(existsSync(path.join(docs, "기획안.md"))).toBe(true);
  await toggle.click();
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(row("문서")).toBeVisible();
  await selectSpace("별도 작업");
  await expect(row("기획안-비공개.md")).toBeVisible();
  await expect(row("문서")).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(row("기획안-비공개.md")).toBeVisible();
  await row("작업 폴더 메뉴").click();
  await expect(page.getByRole("menuitem", { name: "삭제" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await row("파일 트리 닫기").click();
  await expect(panel).toBeHidden();
  expect(errors).toEqual([]);
});

test("채팅 파일 트리에서 새 파일을 만들어 이름을 짓고, 빈 파일을 열어 바로 적는다", async ({ page }) => {
  const root = path.join(env.dir, "새 작업");
  mkdirSync(path.join(root, "문서"), { recursive: true });
  await api("/api/v1/chats/spaces", { name: "새 작업", workDir: root, workDirName: null, bots: [] });
  await page.setViewportSize({ width: 1380, height: 840 });
  const { chat, errors } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  await chat.getByRole("button", { name: "새 작업 스페이스에서 새 채팅" }).click();
  const panel = chat.getByRole("complementary", { name: "스페이스 파일" });
  const row = (name: string) => panel.getByRole("button", { name, exact: true });
  const edit = panel.getByRole("textbox", { name: /새 이름/ });
  // 접힌 폴더에서 만들면 그 폴더가 펼쳐지고 이름 칸이 뜬다.
  await row("문서").click({ button: "right" });
  await shot(page, "chat-files-new-menu");
  await page.getByRole("menuitem", { name: "새 파일", exact: true }).click();
  await expect(edit).toHaveValue("새 파일");
  await expect(edit).toBeFocused();
  await shot(page, "chat-files-new-name");
  await page.keyboard.type("AGENTS.md");
  await page.keyboard.press("Enter");
  await expect(row("AGENTS.md")).toBeVisible();
  const target = path.join(root, "문서", "AGENTS.md");
  expect(readFileSync(target, "utf8")).toBe("");
  // 빈 곳에서 만들면 작업 폴더에 생기고, Esc로 그만두면 `새 파일`로 남는다.
  await panel.locator(".chat-files-tree").click({ button: "right", position: { x: 120, y: 420 } });
  await page.getByRole("menuitem", { name: "새 파일", exact: true }).click();
  await expect(edit).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row("새 파일")).toBeVisible();
  expect(existsSync(path.join(root, "새 파일"))).toBe(true);
  await row("AGENTS.md").dblclick();
  const viewer = page.locator('.window[data-window="viewer"]');
  await expect(viewer.locator(".viewer-status")).toContainText("줄 0 · 글자 0");
  await expect(viewer.getByRole("alert")).toHaveCount(0);
  await viewer.getByRole("button", { name: "편집", exact: true }).click();
  await viewer.locator(".viewer-document").getByRole("textbox").click();
  await page.keyboard.type("# 지침");
  await shot(page, "chat-files-empty-edit");
  await page.keyboard.press("Control+s");
  await expect(viewer.getByRole("status")).toContainText("저장했습니다.");
  expect(readFileSync(target, "utf8")).toBe("# 지침");
  expect(errors).toEqual([]);
});

test("다른 PC의 스페이스는 PC 이름과 파일을 그대로 보이고, 꺼져 있으면 까닭을 알린다", async ({ page }) => {
  const root = path.join(env.dir, "다른 PC 작업");
  mkdirSync(path.join(root, "문서"), { recursive: true });
  writeFileSync(path.join(root, "문서", "기획안.md"), "# 다른 PC의 초안");
  writeFileSync(path.join(root, "README.md"), "# 안내");
  await api("/api/v1/chats/spaces", { name: "먼 작업", workDir: root, workDirName: null, bots: [] });
  // 다른 PC와 중앙 서버 대신, 이 서버의 스페이스와 파일을 다른 PC의 것처럼 돌려준다(중계 자체는 remote.test.ts가 본다).
  const device = "dev-desk";
  let online = false;
  const away = (data: { items: Array<{ deviceId: string; workDir: string }> }, workDir: string) => ({ ...data, items: data.items.map((item) => ({ ...item, deviceId: device, workDir })) });
  await page.route("**/api/v1/chats/spaces", async (route) => route.fulfill({ json: away(await (await route.fetch()).json(), `relay-device://${device}/key`) }));
  await page.route("**/api/v1/pcs", (route) => route.fulfill({ json: { schemaVersion: 1, items: [{ id: device, name: "작업실 PC", platform: "win32", lastSeenAt: null, online, chat: true }] } }));
  await page.route(`**/api/v1/pcs/${device}/chats/spaces`, async (route) => route.fulfill({ json: away(await api("/api/v1/chats/spaces"), root) }));
  await page.route((url) => /^\/api\/v1\/files(\/(stat|rename|content))?$/.test(url.pathname), async (route) => {
    const request = route.request(), url = new URL(request.url());
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    const asked = url.searchParams.get("path") ?? body?.path;
    expect(peerPath(asked)?.device).toBe(device);
    if (url.searchParams.has("path")) url.searchParams.set("path", barePath(asked));
    const response = await route.fetch({ url: url.href, ...(body ? { postData: JSON.stringify(barePaths(body)) } : {}) });
    if (!response.headers()["content-type"]?.includes("json")) return route.fulfill({ response });
    return route.fulfill({ response, json: peerPaths(await response.json(), device) });
  });
  // 이 폴더는 저장소가 아니다. 다른 PC의 저장소로 이어지는 길은 git-links.spec.ts가 본다.
  await page.route("**/api/v1/git/repos", (route) => route.fulfill({ json: { schemaVersion: 1, items: (route.request().postDataJSON().paths as string[]).map((at) => ({ path: at, inside: false, repos: [] })) } }));
  await page.setViewportSize({ width: 1380, height: 840 });
  const { chat, errors, input } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  await chat.getByRole("button", { name: "먼 작업 스페이스에서 새 채팅" }).click();
  const panel = chat.getByRole("complementary", { name: "스페이스 파일" });
  const row = (name: string) => panel.getByRole("button", { name, exact: true });
  await expect(panel.locator(".chat-files-pc")).toHaveText("작업실 PC");
  await expect(panel).toContainText("작업실 PC에 연결할 수 없습니다.");
  await shot(page, "chat-files-away-offline");
  online = true;
  await row("다시 시도").click();
  await row("문서").click();
  await expect(row("기획안.md")).toBeVisible();
  await expect(row("기획안.md")).toHaveAttribute("data-tooltip", path.join(root, "문서", "기획안.md"));
  await shot(page, "chat-files-away");
  // 다른 PC의 파일에는 이 PC의 Windows 연동이 없다.
  await row("기획안.md").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "내려받기" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "탐색기에서 보기" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "이름 바꾸기", exact: true }).click();
  const edit = panel.getByRole("textbox", { name: /새 이름/ });
  await edit.fill("최종.md");
  await edit.press("Enter");
  await expect(row("최종.md")).toBeVisible();
  expect(existsSync(path.join(root, "문서", "최종.md"))).toBe(true);
  // 이 PC에서 읽어 붙일 수 없으므로 파일도 그 PC의 봇이 여는 경로로 들어간다.
  await row("최종.md").dragTo(input);
  await expect(input).toHaveText("최종.md");
  await expect(input.locator(".chat-path")).toHaveAttribute("data-tooltip", path.join(root, "문서", "최종.md"));
  await expect(input.locator(".chat-path")).toHaveAttribute("data-kind", "file");
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveCount(0);
  await row("최종.md").click();
  const viewer = page.locator('.window[data-window="viewer"]');
  await expect(row("최종.md")).toHaveAttribute("aria-pressed", "true");
  await expect(viewer).toHaveCount(0);
  await row("최종.md").dblclick();
  await expect(viewer).toContainText("다른 PC의 초안");
  await expect(viewer.locator(".viewer-status-side")).toHaveText(path.join(root, "문서", "최종.md"));
  await shot(page, "chat-files-away-viewer");
  await page.locator('.window[data-window="viewer"] .window-control[aria-label*="닫기"], .window[data-window="viewer"] [aria-label="닫기"]').first().click();
  await row("Relay 파일 탐색기로 열기").click();
  const files = page.locator('.window[data-window="files"]');
  await expect(files.locator(".files-path")).toContainText("작업실 PC");
  await expect(files.getByText("README.md").first()).toBeVisible();
  await shot(page, "files-away");
  expect(errors).toEqual([]);
});

test("스페이스의 컨텍스트 정리는 초안을 남기고 같은 대화를 잇는다", async ({ page }) => {
  const work = path.join(env.dir, "문서");
  mkdirSync(work);
  for (let i = 1; i <= 40; i++) writeFileSync(path.join(work, `기획안-${i}.md`), "");
  const bot = (await api("/api/v1/bots/native", { name: "개발 봇", engine: "codex", level: "full", projectPaths: [work] })).bot;
  await api("/api/v1/chats/spaces", { name: "문서", workDir: work, workDirName: null, bots: [bot.id] });
  const { chat, input, picker, menu, errors } = await open(page);
  const maximize = chat.getByRole("button", { name: /최대화/ }).first();
  if (await maximize.isVisible()) await maximize.click();
  await chat.getByRole("button", { name: "문서 스페이스에서 새 채팅" }).click();
  await picker.click();
  await menu.getByRole("radio", { name: /개발 봇/ }).click();
  await page.keyboard.press("Escape");
  const ring = chat.getByRole("button", { name: /컨텍스트 윈도우/ });
  const compact = page.getByRole("button", { name: "컨텍스트 정리" });
  await ring.click();
  await expect(compact).toBeDisabled();
  await page.keyboard.press("Escape");
  await input.fill("기획안을 확인해 주세요");
  await input.press("Enter");
  const replies = chat.locator('.chat-msg[data-role="assistant"]');
  await expect(replies.first()).toContainText("코덱스가 받은 말", { timeout: 25_000 });
  const [thread] = await threads();
  await input.fill("이어 쓸 내용");
  await ring.click();
  await expect(compact).toBeEnabled();
  await shot(page, "context-compact");
  await compact.click();
  await expect(replies.nth(1)).toContainText("컨텍스트를 정리했습니다.", { timeout: 25_000 });
  await expect(input).toContainText("이어 쓸 내용");
  await input.press("Enter");
  await expect(replies.nth(2)).toContainText("이어 쓸 내용", { timeout: 25_000 });
  expect((await threads()).map((row) => row.id)).toEqual([thread!.id]);
  const bars = chat.locator(".chat-space .chat-threads, .chat-recent, .chat-scroll, .chat-files-tree");
  await expect(bars).toHaveCount(4);
  const styles = await bars.evaluateAll((els) => els.map((el) => {
    const thumb = getComputedStyle(el, "::-webkit-scrollbar-thumb");
    return [getComputedStyle(el).scrollbarWidth, getComputedStyle(el, "::-webkit-scrollbar").width, thumb.borderRadius, thumb.backgroundColor];
  }));
  expect(styles[0]!.slice(0, 3)).toEqual(["auto", "10px", "999px"]);
  expect(new Set(styles.map((style) => style.join())).size).toBe(1);
  expect(errors).toEqual([]);
});

test("채팅 영역은 양방향으로 움직이고 접힌 제목과 도구가 가운데 정렬된다", async ({ page }) => {
  const { chat, errors } = await open(page);
  const sections = chat.locator(".chat-sections");
  const bots = sections.getByRole("button", { name: "봇 목록", exact: true });
  const recent = sections.getByRole("button", { name: "최근 대화", exact: true });
  await expect(sections.locator("section")).toHaveCount(3);
  await recent.click();
  await bots.click();
  const closed = sections.locator('section[data-state="closed"]');
  await expect(closed).toHaveCount(2);
  await expect(closed.locator('[data-slot="collapsible-content"]:visible')).toHaveCount(0);
  const layout = await closed.evaluateAll((rows) => rows.map((row) => {
    const box = row.getBoundingClientRect();
    const offsets = Array.from(row.querySelectorAll(".chat-sidebar-head button"), (button) => {
      const rect = button.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - box.top - box.height / 2);
    });
    return { height: box.height, offset: Math.max(...offsets) };
  }));
  expect(layout[0]!.height).toBe(layout[1]!.height);
  expect(Math.max(...layout.map((row) => row.offset))).toBeLessThan(1);
  for (const show of [true, false]) {
    const frames = await bots.evaluate(async (button: HTMLButtonElement) => {
      const row = button.closest("section")!;
      const heights = [row.clientHeight];
      button.click();
      await new Promise(requestAnimationFrame);
      const animations = row.parentElement!.getAnimations({ subtree: true });
      await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
      heights.push(row.clientHeight);
      return { heights, grid: animations.some((a) => a instanceof CSSTransition && a.transitionProperty === "grid-template-rows") };
    });
    expect(frames.grid).toBe(true);
    expect(frames.heights[1]! > frames.heights[0]!).toBe(show);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recent.click();
  await expect(sections.locator(".chat-recent")).toBeVisible();
  const motion = await sections.evaluate((el) => el.getAnimations({ subtree: true }).map((animation) =>
    animation instanceof CSSTransition ? animation.transitionProperty : (animation as CSSAnimation).animationName));
  expect(motion.filter((name) => ["grid-template-rows", "rotate", "relay-collapse", "relay-expand"].includes(name))).toEqual([]);
  expect(errors).toEqual([]);
});

test("사이드바에서 스페이스별 8행을 스크롤하고 목록 순서와 접힘을 기억한다", async ({ page }) => {
  for (const name of ["개발", "기획"]) {
    await api("/api/v1/bots/native", { name: name + " 봇", level: "work", projectPaths: [] });
    await api("/api/v1/chats/spaces", { name, workDir: null, workDirName: null, bots: [] });
  }
  const items = (await spaces()).flatMap((space) => Array.from({ length: 12 }, (_, i) => ({
    id: space.id + "-" + i, spaceId: space.id, title: space.name + " 대화 " + (i + 1), state: "idle",
    adapterId: "native", targetId: "test", targetName: "개발 봇", preview: "", messageCount: 1,
    createdAt: 1, updatedAt: i + 1, lastMessageAt: i + 1,
  })));
  await page.route("**/api/v1/chats", (route) => route.fulfill({ json: { schemaVersion: 1, revision: 1, items } }));
  const { chat, errors } = await open(page);
  const toggle = (name: string) => chat.getByRole("button", { name, exact: true });
  const lists = chat.locator(".chat-space .chat-threads");
  await toggle("봇 목록").click();
  await toggle("최근 대화").click();
  await expect(lists).toHaveCount(2);
  for (const list of await lists.all()) {
    await expect(list.locator(".chat-thread-title").first()).toHaveText(/대화 12$/);
    expect(await list.evaluate((el) => Math.round(el.clientHeight / el.firstElementChild!.getBoundingClientRect().height))).toBe(8);
  }
  await lists.first().locator(".chat-thread").first().hover();
  await page.mouse.wheel(0, 110);
  await expect.poll(() => lists.first().evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await lists.last().evaluate((el) => el.scrollTop)).toBe(0);
  await shot(page, "space-scroll");
  for (const row of await chat.locator(".chat-space .chat-bot-toggle").all()) await row.click();
  await toggle("봇 목록").click();
  const spaceRows = chat.locator(".chat-space .chat-bot-toggle");
  const botRows = chat.locator(".chat-bot:not(.chat-space) .chat-bot-toggle").filter({ hasText: /^(개발|기획) 봇/ });
  await expect(botRows).toHaveCount(2);
  const spaceNames = await spaceRows.allTextContents(), botNames = await botRows.allTextContents();
  await spaceRows.first().dragTo(spaceRows.last());
  await expect(spaceRows).toHaveText(spaceNames.reverse());
  await botRows.last().dragTo(botRows.first());
  await expect(botRows).toHaveText(botNames.reverse());
  await toggle("스페이스").click();
  await toggle("봇 목록").click();
  await expect(chat.locator(".chat-sidebar ul")).toHaveCount(0);
  await page.reload();
  await expect(toggle("최근 대화")).toHaveAttribute("aria-expanded", "false");
  for (const name of ["스페이스", "봇 목록", "최근 대화"]) await toggle(name).click();
  await expect(spaceRows).toHaveText(spaceNames);
  await expect(botRows).toHaveText(botNames);
  await expect(chat.locator(".chat-recent")).toBeVisible();
  await shot(page, "space-order");
  expect(errors).toEqual([]);
});

test("스페이스를 만들고 봇을 배치한 뒤, 질문마다 봇을 골라 같은 채팅을 작업 디렉토리에서 이어 간다", async ({ page }) => {
  const work = path.join(env.dir, "웹 개편");
  mkdirSync(work, { recursive: true });
  const dev = (await api("/api/v1/bots/native", { name: "개발 봇", description: "구현을 맡는다", level: "work", projectPaths: [env.dir] })).bot;
  await seedBotProfile(dev.id);
  await api("/api/v1/bots/native", { name: "검토 봇", description: "읽고 따진다", level: "work", projectPaths: [env.dir] });
  await api("/api/v1/bots/native", { name: "바깥 봇", level: "work", projectPaths: [] });
  const { errors, chat, input, picker, menu } = await open(page);

  // 새 스페이스: 이름과 작업 디렉토리. 없는 폴더는 받지 않는다.
  await chat.getByRole("button", { name: "새 스페이스" }).click();
  const form = page.locator('.chat-space-dialog[data-state="open"]');
  await expect(form).toContainText("비워 두면 봇 기본 설정을 사용합니다");
  await form.getByLabel("이름").fill("웹 개편");
  await form.getByLabel(/작업 디렉토리/).fill(path.join(env.dir, "없는 폴더"));
  await form.getByRole("button", { name: "만들기" }).click();
  await expect(form.getByRole("alert")).toContainText("없는 폴더");
  expect(await spaces()).toEqual([]);
  await form.getByLabel(/작업 디렉토리/).fill(work);
  await shot(page, "space-01-new");
  await form.getByRole("button", { name: "만들기" }).click();

  // 만들면 그 스페이스의 새 채팅과 봇 배치 창이 열린다.
  await expect(form).toContainText("웹 개편 · 봇 배치");
  await expect(form).toContainText("같은 봇은 어느 스페이스에서든 같은 기억을 씁니다");
  await form.getByRole("checkbox", { name: /개발 봇/ }).click();
  await form.getByRole("checkbox", { name: /검토 봇/ }).click();
  await form.getByRole("checkbox", { name: /바깥 봇/ }).click();
  await shot(page, "space-02-place");
  await form.getByRole("button", { name: "배치 저장 (3)" }).click();
  await expect(form).toHaveCount(0);
  const [space] = await spaces();
  expect(space).toMatchObject({ name: "웹 개편", workDir: work, workDirName: "웹 개편" });
  expect(space!.bots.map((bot) => bot.name)).toEqual(["개발 봇", "검토 봇", "바깥 봇"]);

  // 왼쪽 목록. 대화 위에는 제목 한 줄만 두고, 스페이스 이름은 제목 아래에 적는다.
  const group = chat.locator(".chat-space").filter({ hasText: "웹 개편" });
  await expect(group).toBeVisible();
  await expect(chat.locator(".chat-subtitle")).toContainText("웹 개편");
  await expect(chat.locator(".chat-main")).not.toContainText("배치된 봇");
  await expect(chat.locator(".chat-welcome")).toContainText("웹 개편에서 무엇을 할까요?");
  await expect(chat.locator(".chat-workdir")).toContainText("웹 개편");

  // 봇을 고르기 전에는 보낼 수 없다. 고르기만 해서는 보내지 않는다.
  await expect(picker).toContainText("봇 선택");
  await input.fill("#where 어디에서 일하나요");
  await expect(chat.getByRole("button", { name: "보내기", exact: true })).toBeDisabled();
  await picker.click();
  await expect(menu).toContainText("웹 개편에 배치된 봇");
  await expect(menu.getByRole("button", { name: "봇 배치" })).toBeVisible();
  await expect(menu.getByRole("radio")).toHaveCount(3);
  await expect(menu.getByRole("radio", { name: /개발 봇/ }).locator("img[data-profile]")).toBeVisible();
  // 프로젝트 폴더 밖에서 일할 수 없는 봇은 까닭과 함께 보이고, 눌러도 골라지지 않는다.
  const outside = menu.getByRole("radio", { name: /바깥 봇/ });
  await expect(outside).toHaveAttribute("aria-disabled", "true");
  await outside.click({ force: true });
  await expect(picker).toContainText("봇 선택");
  await menu.getByRole("radio", { name: /개발 봇/ }).click();
  await expect(menu.getByRole("radio", { name: /개발 봇/ })).toHaveAttribute("aria-checked", "true");
  // 고른 봇의 줄이 펼쳐져 프로바이더·모델·Effort를 이 채팅에서만 바꿀 수 있다.
  const tune = menu.locator(".chat-bot-tune");
  await expect(tune).toContainText("프로바이더");
  await expect(tune.getByRole("button", { name: "봇 기본값으로 복원" })).toBeDisabled();
  await shot(page, "space-03-picker");
  expect(await threads()).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(picker).toContainText("개발 봇");

  // 보내면 작업 디렉토리에서 시작한다(지침과 기억은 봇의 집 폴더에 둔다).
  await input.press("Enter");
  const replies = chat.locator('.chat-msg[data-role="assistant"]');
  await expect(replies.first()).toContainText(`[cwd:${realpathSync(work)}]`, { timeout: 25_000 });
  await expect(replies.first()).toContainText(`[add-dir:${path.join(env.dir, "bots")}`);
  await expect(replies.first().locator(".chat-msg-name")).toHaveText("개발 봇");
  await expect(replies.first().locator("img[data-profile]")).toBeVisible();
  const [thread] = await threads();
  expect(thread).toMatchObject({ spaceId: space!.id, targetName: "개발 봇" });
  await finished(page, thread!.id);
  // 스페이스의 채팅은 봇으로 나누지 않고 스페이스 아래에 보인다. 미분류에는 나오지 않는다.
  await expect(group.locator(".chat-thread")).toHaveCount(1);
  await expect(chat.locator(".chat-bots:not(.chat-spaces) .chat-thread")).toHaveCount(0);
  await expect(picker).toContainText("개발 봇");

  // 다른 봇을 고르면 같은 채팅에서 그 봇에게 넘긴다. 처음에는 최근 대화만 넘기자고 권하고, 무엇이 넘어가는지 먼저 보인다.
  await picker.click();
  await expect(menu.getByRole("radio", { name: /개발 봇/ })).toContainText("지금 쓰는 중");
  await menu.getByRole("radio", { name: /검토 봇/ }).click();
  await page.keyboard.press("Escape");
  const strip = chat.locator(".chat-route").filter({ hasText: "다음 말은" });
  await expect(strip).toContainText("다음 말은 검토 봇에게 보냅니다");
  await expect(strip.locator(".chat-route-scope")).toContainText("최근 대화 3번만");
  await input.fill("#where 검토해 주세요");
  await input.press("Enter");
  const handoff = page.locator(".chat-handoff");
  await expect(handoff).toContainText("검토 봇에게 이어서 맡길까요?");
  await shot(page, "space-04-handoff");
  // 창을 띄운 Enter가 이어서 눌려 곧바로 보내지지 않게, 창은 잠깐 뒤부터 「보내기」를 받는다.
  await page.waitForTimeout(500);
  await handoff.getByRole("button", { name: "보내기" }).click();
  await expect(replies).toHaveCount(2, { timeout: 25_000 });
  await finished(page, thread!.id);
  await expect(replies.nth(1)).toContainText(`[cwd:${realpathSync(work)}]`);
  await expect(replies.nth(1).locator(".chat-msg-name")).toHaveText("검토 봇");
  await expect(replies.nth(1).locator("img[data-profile]")).toHaveCount(0);
  await expect(replies.first().locator("img[data-profile]")).toBeVisible();
  const line = chat.locator('.chat-switch[data-kind="bot"]');
  await expect(line).toContainText("개발 봇");
  await expect(line).toContainText("검토 봇");
  expect((await threads())[0]).toMatchObject({ id: thread!.id, targetName: "검토 봇" });
  await expect(picker).toContainText("검토 봇");
  await expect(strip).toHaveCount(0);
  await shot(page, "space-05-switched");

  // 쓰던 봇으로 돌아가면 그 봇이 이 채팅에서 마지막으로 쓴 설정으로 고른다.
  await picker.click();
  await menu.getByRole("radio", { name: /개발 봇/ }).click();
  await page.keyboard.press("Escape");
  await expect(strip).toContainText("다음 말은 개발 봇에게 보냅니다");
  await strip.getByRole("button", { name: "선택 취소" }).click();
  await expect(picker).toContainText("검토 봇");

  // 작업 디렉토리가 사라지면 다른 폴더에서 돌리지 않고 보내기를 막는다.
  rmSync(work, { recursive: true, force: true });
  const issue = chat.locator(".chat-workdir-issue");
  await expect(issue).toContainText("다른 폴더에서는 실행하지 않았습니다", { timeout: 15_000 });
  await expect(group.locator(".chat-bot-tag")).toHaveText("폴더 확인");
  await input.fill("보내지지 않는 말");
  await expect(chat.getByRole("button", { name: "보내기", exact: true })).toBeDisabled();
  await shot(page, "space-06-missing");
  // 스페이스 설정에서 작업 디렉토리를 풀면 봇의 기본 위치에서 이어 간다.
  await issue.getByRole("button", { name: "스페이스 설정" }).click();
  await expect(form).toContainText("스페이스 설정");
  await form.getByRole("button", { name: "해제" }).click();
  await form.getByRole("button", { name: "저장" }).click();
  await expect(form).toHaveCount(0);
  await expect(issue).toHaveCount(0);
  await expect(chat.locator(".chat-workdir")).toHaveCount(0);
  expect((await spaces())[0]).toMatchObject({ workDir: null });
  await expect(chat.getByRole("button", { name: "보내기", exact: true })).toBeEnabled();

  // 채팅을 미분류로 옮기면 그 봇의 채팅으로 돌아간다.
  const moveButton = chat.getByRole("button", { name: "스페이스로 옮기기" });
  const hint = page.getByRole("tooltip");
  await expect(moveButton).not.toHaveAttribute("title");
  await moveButton.hover();
  await expect(hint).toHaveText("다른 스페이스나 미분류로 옮기기");
  await shot(page, "space-move-tooltip");
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await page.mouse.move(0, 0);
  await chat.getByRole("button", { name: "이름 바꾸기", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(moveButton).toBeFocused();
  await expect(moveButton).toHaveAccessibleDescription("다른 스페이스나 미분류로 옮기기");
  await expect(hint).toBeVisible();
  await moveButton.click();
  await expect(hint).toHaveCount(0);
  await expect(form.getByRole("radio", { name: /웹 개편/ })).toHaveAttribute("aria-checked", "true");
  await form.getByRole("radio", { name: /미분류/ }).click();
  await expect(form).toHaveCount(0);
  await expect(chat.locator(".chat-subtitle")).not.toContainText("웹 개편");
  await expect(group.locator(".chat-thread")).toHaveCount(0);
  expect((await threads())[0]!.spaceId).toBeUndefined();
  await expect(chat.locator(".chat-agent:not(.chat-bot-pick)")).toBeVisible();
  // 다시 스페이스로 옮기고, 스페이스를 지우면 채팅은 남아 미분류로 돌아간다.
  await chat.getByRole("button", { name: "스페이스로 옮기기" }).click();
  await form.getByRole("radio", { name: /웹 개편/ }).click();
  await expect(form).toHaveCount(0);
  await expect(group.locator(".chat-thread")).toHaveCount(1);
  await group.getByRole("button", { name: "웹 개편 스페이스 설정" }).click();
  await form.getByRole("button", { name: "스페이스 지우기" }).click();
  const confirm = page.locator(".confirm-dialog");
  await expect(confirm).toContainText("안의 채팅 1개는 지워지지 않고 미분류로 돌아갑니다");
  await confirm.getByRole("button", { name: "지우기" }).click();
  await expect(group).toHaveCount(0);
  expect(await spaces()).toEqual([]);
  await expect.poll(async () => (await threads()).map((item) => item.spaceId)).toEqual([undefined]);
  expect(dev.id).toBeTruthy();
  expect(errors).toEqual([]);
});

test("봇 설정의 「배치된 스페이스」에서 켜고 끄면 그 스페이스의 배치가 바로 바뀐다", async ({ page }) => {
  const bot = (await api("/api/v1/bots/native", { name: "문서 봇", description: "문서를 쓴다", level: "work", projectPaths: [env.dir] })).bot;
  const other = (await api("/api/v1/bots/native", { name: "검토 봇", level: "work", projectPaths: [env.dir] })).bot;
  await api("/api/v1/chats/spaces", { name: "기획", workDir: null, workDirName: null, bots: [other.id] });
  await api("/api/v1/chats/spaces", { name: "운영", workDir: null, workDirName: null, bots: [bot.id, other.id] });
  const placed = async () => Object.fromEntries((await spaces()).map((space) => [space.name, space.bots.map((item) => item.name)]));
  const { errors, chat } = await open(page);

  const group = chat.locator(".chat-bot:not(.chat-space)", { hasText: "문서 봇" });
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: "문서 봇 설정" }).click();
  const dialog = page.locator(".planner-dialog.botset");
  const list = dialog.getByRole("list", { name: "배치된 스페이스" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(dialog.locator(".botset-places")).toContainText("여러 스페이스에 배치해도 지침과 기억은 하나입니다");
  const plan = dialog.getByRole("switch", { name: "기획에 배치" }), run = dialog.getByRole("switch", { name: "운영에 배치" });
  await expect(plan).not.toBeChecked();
  await expect(run).toBeChecked();

  // 켜면 그 스페이스에 배치되고, 먼저 있던 봇은 그대로다.
  await plan.click({ force: true });
  await expect(plan).toBeChecked();
  await expect.poll(placed).toEqual({ 기획: ["검토 봇", "문서 봇"], 운영: ["문서 봇", "검토 봇"] });
  // 끄면 그 스페이스에서만 빠진다.
  await run.click({ force: true });
  await expect(run).not.toBeChecked();
  await expect.poll(placed).toEqual({ 기획: ["검토 봇", "문서 봇"], 운영: ["검토 봇"] });
  await shot(page, "space-bot-places");
  expect(errors).toEqual([]);
});
