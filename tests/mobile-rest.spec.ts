import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Blueprint } from "@relay/core";
import { api, finished, officeCrew, shot, useFakeAgents } from "./chat-helpers";
import { appView, fingers, goApp, left, longPress, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, watchErrors } from "./mobile-helpers";
import { buildingOf } from "../src/web/lib/office/buildings";
import { cellCenter, seatNode } from "../src/web/lib/office/layout";
import { cli, env, launch, spawnEnv, stop } from "./web-helpers";

/* 앱마다의 나머지 기능 셋째 묶음: 자주 쓰지 않지만 데스크톱에서 할 수 있는 일. 시험 이름의 머리말이 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

useFakeAgents();
test.use(phone());

const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const showLeft = async (page: Page) => { if ((await left(page).getAttribute("data-open")) === null) await openLeft(page); };
const showRight = async (page: Page) => { if ((await right(page).getAttribute("data-open")) === null) await openRight(page); };
const hide = async (page: Page) => { if (await page.locator(".m-panel[data-open]").count()) await page.keyboard.press("Escape"); await closed(page); };
const pick = async (page: Page, name: string | RegExp) => { await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).first().tap(); await expect(page.locator(".desktop-menu")).toHaveCount(0); };
const row = (scope: Locator, name: string | RegExp) => scope.getByRole("button", { name });
const confirm = async (page: Page, name: string | RegExp) => { const ask = page.getByRole("alertdialog"); await ask.getByRole("button", { name }).tap(); await expect(ask).toHaveCount(0); };
const fits = async (page: Page) => expect(await overflow(page)).toEqual({ page: 0, body: [] });
const blueprint = async () => (await api<{ items: Blueprint[] }>("/api/v1/blueprints")).items.find((item) => item.id === "b-mobile")!;

/** 봇과의 대화 하나를 열어 둔다. */
async function openChat(page: Page, texts?: string[]) {
  const made = await seedChat(page, texts);
  await page.addInitScript((id) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread: id })), made.id);
  await openMobile(page);
  const chat = appView(page, "chat");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').first()).toBeVisible();
  return { ...made, chat, input: chat.getByLabel("보낼 말"), send: chat.getByRole("button", { name: "보내기", exact: true }) };
}

test("chat-check: 어떻게 끝났는지 모르는 답은 사람이 확인해야 이어 쓸 수 있다", async ({ page }) => {
  const { chat, id, input, send } = await openChat(page);
  await api(`/api/v1/chats/${id}/messages`, { text: "#slow 잃어버릴 일" });
  let pending: any = null;
  await expect.poll(async () => { pending = (await api(`/api/v1/chats/${id}`)).thread.pendingTurn; return pending?.state; }, { timeout: 20_000 }).toBe("accepted");
  // Relay가 꺼진 사이에 실행과 그 기록을 함께 잃는다.
  await stop();
  const local = path.join(env.dir, "local");
  try { process.kill(JSON.parse(readFileSync(path.join(local, "runs", `${pending.runId}.json`), "utf8")).pid); } catch { /* 이미 끝났다 */ }
  for (const file of [path.join("runs", `${pending.runId}.json`), path.join("execution", `${pending.runId}.json`)]) rmSync(path.join(local, file), { force: true, maxRetries: 20, retryDelay: 100 });
  await launch();
  const card = chat.locator(".chat-unsure");
  await expect(card).toContainText("결과를 확인해 주세요", { timeout: 30_000 });
  await expect(input).toHaveAttribute("aria-placeholder", "Check result above");
  await fits(page); await shot(page, "chat-unsure");
  await card.getByRole("button", { name: "다시 확인" }).tap();
  await expect(card.getByRole("button", { name: "확인했습니다" })).toBeEnabled(); await expect(card).toBeVisible();
  await card.getByRole("button", { name: "확인했습니다" }).tap(); await expect(card).toHaveCount(0);
  await input.tap(); await input.fill("이어서 해 줘"); await send.tap();
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("이어서 해 줘", { timeout: 20_000 });
  await finished(page, id);
});

test("chat-denied: 거부된 명령을 답 아래에서 허락하면 봇 설정에 남는다", async ({ page }) => {
  const errors = watchErrors(page);
  const { chat, id, botId, input, send } = await openChat(page);
  await input.tap(); await input.fill("작업 트리를 봐 주세요 #denied"); await send.tap();
  const denials = chat.locator(".chat-denials");
  await expect(denials).toContainText("git status --short", { timeout: 20_000 });
  await fits(page); await shot(page, "chat-denied");
  await denials.getByRole("button", { name: /이 명령 허락/ }).tap(); await expect(denials.locator(".chat-allowed")).toContainText("허락함");
  const bot = async () => (await api<{ items: Array<{ id: string; allowedTools: string[] }> }>("/api/v1/bots/native")).items.find((item) => item.id === botId)!;
  expect((await bot()).allowedTools).toContain("Bash(git status *)");
  await finished(page, id);
  expect(errors).toEqual([]);
});

test("chat-scope: 넘길 범위를 바꾸고 고정한 말을 넘기며, 넘기는 글을 읽어 본다", async ({ page }) => {
  const errors = watchErrors(page);
  const { chat, id, input, send } = await openChat(page, ["비밀 계획 하나", "둘째 이야기"]);
  const reply = chat.locator('.chat-msg[data-role="assistant"]').first();
  await reply.getByRole("button", { name: "꼭 넘길 말로 고정" }).tap();
  await expect(reply.getByRole("button", { name: "고정 풀기" })).toHaveAttribute("aria-pressed", "true");
  await reply.getByRole("button", { name: "고정 풀기" }).tap(); await expect(reply.getByRole("button", { name: "꼭 넘길 말로 고정" })).toBeVisible();
  // 에이전트를 고르는 자리에서 범위도 함께 정한다.
  await chat.locator(".chat-agent").tap();
  const sheet = page.locator(".chat-sheet");
  await sheet.getByRole("radio", { name: "Antigravity" }).tap(); await sheet.getByRole("radio", { name: /최근 대화 3번만/ }).tap(); await sheet.getByRole("button", { name: "고르기" }).tap(); await expect(sheet).toHaveCount(0);
  await expect(chat.locator(".chat-route")).toContainText("Antigravity"); await fits(page); await shot(page, "chat-strip");
  await input.tap(); await input.fill("새로 시작해 줘"); await send.tap();
  // 보내기 앞에서 다시 바꾸면 넘길 글이 새로 만들어진다.
  const handoff = page.locator(".chat-handoff");
  await handoff.getByRole("button", { name: /^앞 대화/ }).tap();
  await handoff.getByRole("radio", { name: /고른 말부터/ }).tap(); await handoff.getByRole("radio", { name: "둘째 이야기" }).tap();
  await expect(handoff).toContainText("말 2개");
  await handoff.getByRole("button", { name: /^넘기는 글/ }).tap();
  await expect(handoff.locator(".chat-handoff-excerpt")).toContainText("둘째 이야기"); await expect(handoff.locator(".chat-handoff-excerpt")).not.toContainText("비밀 계획 하나");
  await fits(page); await shot(page, "chat-scope");
  await handoff.getByRole("radio", { name: /넘기지 않음/ }).tap();
  await expect(handoff).toContainText("앞 대화를 넘기지 않고 Antigravity에서 새로 시작합니다");
  await page.waitForTimeout(350); await handoff.getByRole("button", { name: "보내기" }).tap();
  await expect(handoff).toHaveCount(0); await expect(chat.locator('.chat-msg[data-role="assistant"]')).toHaveCount(3, { timeout: 20_000 });
  const detail = await finished(page, id);
  expect(JSON.stringify(detail.messages.at(-1))).not.toContain("비밀 계획 하나");
  // 띠에서 고른 것을 거두면 쓰던 에이전트로 돌아간다.
  await chat.locator(".chat-agent").tap(); await sheet.getByRole("radio", { name: "Codex" }).tap(); await sheet.getByRole("button", { name: "고르기" }).tap(); await expect(sheet).toHaveCount(0);
  await chat.getByRole("button", { name: "선택 취소" }).tap(); await expect(chat.locator(".chat-route")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("chat-mcp: 꺼진 MCP 서버를 켜고 쓰고, 파일을 이름으로 찾아 넣는다", async ({ page }) => {
  const errors = watchErrors(page);
  writeFileSync(path.join((spawnEnv as Record<string, string | undefined>).RELAY_USER_HOME!, ".claude.json"), JSON.stringify({ mcpServers: { docs: { command: "docs-server" } } }));
  writeFileSync(path.join(env.dir, "보고서.md"), "# 보고서\n");
  const { chat, id, input, send } = await openChat(page);
  const list = chat.locator(".chat-complete"), options = list.getByRole("option");
  await input.tap(); await page.keyboard.type("/docs");
  await expect(options.first()).toContainText("켜고 쓰기", { timeout: 20_000 });
  await fits(page); await shot(page, "chat-mcp");
  await options.first().tap(); await expect(input).toContainText("/mcp:docs");
  const servers = async () => Object.keys((JSON.parse((await api<{ items: Array<{ mcp: string }> }>("/api/v1/bots/native")).items[0]!.mcp || "{}") as { mcpServers?: Record<string, unknown> }).mcpServers ?? {});
  await expect.poll(servers).toEqual(["docs"]);
  await page.keyboard.type("에서 @보고서");
  await expect(options.first()).toContainText("보고서.md", { timeout: 20_000 }); await options.first().tap();
  await expect(chat.locator(".chat-files, .chat-chips, .chat-attachments").first()).toContainText("보고서.md");
  await send.tap();
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("「docs」 MCP 서버의 도구를 써서 합니다", { timeout: 20_000 });
  await finished(page, id);
  expect(errors).toEqual([]);
});

test("chat-orca: 다른 봇 앱의 대화는 그 앱에서 연다", async ({ page }) => {
  const { id } = await seedChat(page);
  // 이 시험에는 Orca가 없다. 서버가 준 대화를 Orca의 것으로 바꿔 보이고, 여는 요청이 나가는지만 본다.
  const orca = (thread: any) => (thread?.id === id ? { ...thread, adapterId: "orca", externalRef: { ...(thread.externalRef ?? {}), chatId: "orca-1" } } : thread);
  await page.route(/\/api\/v1\/chats(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch(); if (response.status() !== 200) return route.fulfill({ response });
    const data = await response.json(); return route.fulfill({ response, json: { ...data, items: data.items?.map(orca) } });
  });
  await page.route(new RegExp(`/api/v1/chats/${id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch(); if (response.status() !== 200) return route.fulfill({ response });
    const data = await response.json(); return route.fulfill({ response, json: { ...data, thread: orca(data.thread) } });
  });
  const opened: string[] = [];
  await page.route(`**/api/v1/chats/${id}/open`, (route) => { opened.push(route.request().method()); return route.fulfill({ json: { ok: true } }); });
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page); await expect(appView(page, "chat").locator(".chat-msg").first()).toBeVisible();
  await openRight(page); await row(right(page), "Orca에서 열기").tap();
  await expect.poll(() => opened).toEqual(["POST"]);
});

test("chat-schedule: 예약을 고치고 지금 실행하고 지우며, 기억 파일을 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  const { id, botId } = await openChat(page);
  await api(`/api/v1/bots/native/${botId}/schedules`, { title: "아침 정리", text: "아침 정리", rule: { kind: "daily", time: "08:30" } });
  await openRight(page); await row(right(page), /^봇 설정/).tap();
  const dialog = page.locator(".planner-dialog.botset");
  await dialog.getByRole("tab", { name: "기억" }).tap();
  await dialog.getByLabel("새 기억 파일 이름").fill("규칙"); await dialog.getByRole("button", { name: "기억 파일 만들기" }).tap();
  await expect(dialog.getByRole("list", { name: "기억 파일" })).toContainText("규칙.md");
  await dialog.getByRole("button", { name: /지우기/ }).first().tap(); await confirm(page, "지우기");
  await expect(dialog.getByRole("list", { name: "기억 파일" })).toHaveCount(0);
  await dialog.getByRole("tab", { name: "예약" }).tap();
  const item = dialog.getByRole("article", { name: "아침 정리" });
  await expect(item).toContainText("다음 ");
  await item.locator(".planner-switch").tap(); await expect(item).toContainText("꺼짐");
  await item.getByRole("button", { name: "고치기" }).tap();
  await dialog.getByLabel("시킬 말").fill("저녁 정리"); await shot(page, "schedule-edit");
  await dialog.getByRole("button", { name: "저장" }).tap();
  const again = dialog.getByRole("article").first(); await expect(again).toContainText("저녁 정리"); await expect(again).toContainText("다음 ");
  await again.getByRole("button", { name: "지금 실행" }).tap();
  await expect(again.getByRole("button", { name: "채팅 보기" })).toBeVisible({ timeout: 20_000 });
  const chats = async () => (await api<{ items: Array<{ id: string }> }>("/api/v1/chats")).items.map((thread) => thread.id);
  const made = (await chats()).find((one) => one !== id)!; await finished(page, made);
  await fits(page); await shot(page, "schedule-run");
  await again.getByRole("button", { name: "지우기" }).tap(); await confirm(page, /지우기/); await expect(dialog.getByRole("article")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("notes-import: 내보낸 메모를 다시 가져오고, 폴더 안에 만들고, 블루프린트에 넣는다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "메모", "notes"); await openLeft(page);
  const tree = appView(page, "notes").locator(".m-note-list"), entry = (name: string) => tree.getByText(name, { exact: true });
  const titles = async () => (await api<{ items: Array<{ id: string; title?: string; name?: string; parentId: string | null }> }>("/api/v1/notes")).items;
  const all = page.waitForEvent("download"); await row(left(page), "내보내기·가져오기").tap(); await pick(page, "모든 메모 내보내기");
  const file = await (await all).path();
  await page.keyboard.press("Escape"); await closed(page); await longPress(page, entry("주간 회의")); await pick(page, "삭제"); await expect.poll(async () => (await titles()).some((item) => item.title === "주간 회의")).toBe(false);
  await showLeft(page);
  const chooser = page.waitForEvent("filechooser"); await row(left(page), "내보내기·가져오기").tap(); await pick(page, /메모 가져오기/);
  await (await chooser).setFiles({ name: "메모.json", mimeType: "application/json", buffer: readFileSync(file!) });
  await expect(page.locator(".mobile")).toContainText(/가져오기 완료/); await expect.poll(async () => (await titles()).some((item) => item.title === "주간 회의")).toBe(true);
  await fits(page); await shot(page, "notes-import");
  // 폴더 안에 새 폴더와 새 메모
  await page.keyboard.press("Escape"); await closed(page); await longPress(page, entry("Relay")); await pick(page, "이 폴더에 새 폴더");
  const field = appView(page, "notes").getByLabel("폴더 이름"); await field.fill("회의록 모음"); await field.press("Enter");
  await expect.poll(async () => (await titles()).find((item) => item.name === "회의록 모음")?.parentId).toBe("f-relay");
  await page.getByRole("button", { name: "메모 홈", exact: true }).tap();
  await longPress(page, entry("Relay")); await pick(page, "이 폴더에 새 메모"); await closed(page);
  await expect.poll(async () => (await titles()).filter((item) => item.parentId === "f-relay").length).toBe(3);
  // 열어 둔 메모의 차례를 바꾼다.
  await page.getByRole("button", { name: "상위 폴더" }).tap(); await entry("설계").tap(); await entry("검토 기준").tap();
  await page.getByRole("button", { name: "메모 홈", exact: true }).tap(); await entry("주간 회의").tap(); await closed(page);
  await openLeft(page); const open = left(page).locator(".m-open-notes .m-row"), order = () => open.evaluateAll((items) => items.map((item) => item.textContent)), was = await order();
  expect(was.length).toBeGreaterThan(1);
  await longPress(page, open.first()); await pick(page, "한 칸 아래로"); await expect.poll(order).toEqual([was[1], was[0], ...was.slice(2)]);
  await page.keyboard.press("Escape"); await closed(page);
  await page.getByRole("button", { name: "상위 폴더" }).tap();
  const last = (await entry("주간 회의").boundingBox())!, foot = (await page.locator(".m-note-actions").boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(foot.y);
  await longPress(page, entry("주간 회의")); await pick(page, "블루프린트에 노드 추가");
  await expect(appView(page, "blueprint")).toBeVisible(); await expect(appView(page, "blueprint").locator(".bp-node")).toHaveCount(6);
  await expect.poll(async () => (await blueprint()).graph.nodes.filter((node) => node.type === "note" && node.data.noteId === "n-weekly").length).toBe(2);
  expect(errors).toEqual([]);
});

test("notes-graph: 보일 연결과 점을 고르고, 메모 하나를 중심으로 본다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "메모", "notes"); await openLeft(page);
  await row(left(page), "그래프 보기").tap(); await hide(page);
  const app = appView(page, "notes"); await expect(app.locator("canvas").first()).toBeVisible();
  await app.getByRole("button", { name: "보일 연결과 점" }).tap();
  const card = page.locator(".graph-filters"), orphans = card.getByRole("switch", { name: /연결 없는 메모/ }).or(card.getByRole("checkbox", { name: /연결 없는 메모/ })).or(card.getByRole("button", { name: /연결 없는 메모/ })).first();
  const on = () => orphans.evaluate((element) => element.getAttribute("aria-checked") ?? element.getAttribute("aria-pressed") ?? String((element as HTMLInputElement).checked));
  // 켜진 스위치는 바탕색이 보인다(이 카드는 창 밖에 그려진다).
  expect(await card.locator('[aria-checked="true"] .graph-switch').first().evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  const before = await on(); await orphans.tap(); await expect.poll(on).not.toBe(before);
  const box = (await card.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390);
  await shot(page, "graph-filters");
  await card.getByRole("button", { name: "기본값으로" }).tap(); await expect.poll(on).toBe(before);
  await page.keyboard.press("Escape"); await expect(card).toHaveCount(0);
  for (const name of [/집중|중심/, /주제/]) { const tab = app.locator(".graph-views").getByRole("radio", { name }); if (await tab.count()) { await tab.first().tap(); await expect(tab.first()).toHaveAttribute("aria-checked", "true"); await fits(page); } }
  await shot(page, "graph-view");
  expect(errors).toEqual([]);
});

test("files-open: 앞의 PC에서 열고, 즐겨찾기의 차례를 바꾸고 되돌린다", async ({ page }) => {
  const errors = watchErrors(page);
  const asked: Array<{ path: string; action: string }> = [];
  await page.route("**/api/v1/files/open", (route) => { const body = route.request().postDataJSON(); asked.push(body); return route.fulfill({ json: { schemaVersion: 1, done: body.action } }); });
  const disk = path.join(realpathSync(env.dir), "열어 보기"); mkdirSync(path.join(disk, "모음"), { recursive: true }); writeFileSync(path.join(disk, "보고서.txt"), "내용\n");
  await openMobile(page); await goApp(page, "파일 탐색기", "files");
  const app = appView(page, "files"), file = (name: string) => app.locator("[role=option]", { hasText: name });
  await app.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).tap(); await app.getByRole("textbox", { name: "경로" }).fill(disk); await page.keyboard.press("Enter");
  await longPress(page, file("보고서.txt")); await pick(page, "기본 앱으로 열기");
  await longPress(page, file("보고서.txt")); await pick(page, "탐색기에서 보기");
  await expect.poll(() => asked.map((item) => item.action)).toEqual(["open", "reveal"]); expect(asked[0]!.path).toBe(path.join(disk, "보고서.txt"));
  // 오른쪽에서 정렬과 보기를 바꾸고 모두 고른다.
  writeFileSync(path.join(disk, "가나다.txt"), "조금 더 긴 내용\n".repeat(40)); await openRight(page); await row(right(page).getByRole("region", { name: "이 폴더" }), "새로 고침").tap(); await hide(page);
  const names0 = () => app.locator("[role=option]").evaluateAll((items) => items.map((item) => /모음|보고서|가나다/.exec(item.textContent!)?.[0]));
  await expect.poll(names0).toEqual(["모음", "가나다", "보고서"]);
  await openRight(page); const sort = right(page).getByRole("group", { name: "정렬" });
  await sort.getByRole("button", { name: /^이름/ }).tap(); await expect(sort.getByRole("button", { name: "이름, 내림차순" })).toHaveAttribute("aria-pressed", "true"); await expect.poll(names0).toEqual(["모음", "보고서", "가나다"]);
  await sort.scrollIntoViewIfNeeded(); await shot(page, "files-sort");
  await sort.getByRole("button", { name: "이름, 내림차순" }).tap();
  await right(page).getByRole("group", { name: "보기" }).getByRole("button", { name: "아이콘 보기" }).tap(); await expect(app.locator(".files-list")).toHaveAttribute("data-view", "grid");
  await right(page).getByRole("group", { name: "보기" }).getByRole("button", { name: "목록 보기" }).tap();
  await row(right(page), "모두 고르기").tap(); await closed(page); await expect(app.locator('[role=option][aria-selected="true"]')).toHaveCount(3);
  await longPress(page, file("보고서.txt")); await pick(page, "선택 해제"); await expect(app.locator('[role=option][aria-selected="true"]')).toHaveCount(0);
  // 뷰어에서도 같은 일을 한다.
  await file("보고서.txt").tap(); await showRight(page); await row(right(page), "뷰어로 열기").tap(); await expect(appView(page, "viewer")).toBeVisible();
  await openRight(page); await row(right(page), "기본 앱으로 열기").tap(); await expect.poll(() => asked.length).toBe(3); await hide(page);
  await goApp(page, "파일 탐색기", "files");
  // 즐겨찾기: 넣고, 위로 옮기고, 처음대로 되돌린다.
  await longPress(page, file("모음")); await pick(page, "즐겨찾기에 추가");
  await openLeft(page);
  const favorites = left(page).locator(".files-tree [role=group]").first(), names = () => favorites.locator("> [role=treeitem]").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  await expect.poll(names).toContain("모음"); const was = await names();
  await longPress(page, favorites.locator("[aria-label='모음'] .tree-row").first()); await pick(page, "위로 이동");
  if (was.length > 1) await expect.poll(async () => (await names()).indexOf("모음")).toBe(was.indexOf("모음") - 1);
  const root = left(page).locator(".files-tree [role=treeitem][aria-level='1'] > .tree-row").first();
  await longPress(page, root); await pick(page, "기본 즐겨찾기로 되돌리기"); await expect.poll(names).not.toContain("모음");
  await fits(page); expect(errors).toEqual([]);
});

test("settings-wallpaper: 바탕화면을 고르고 사진을 더하고 지우며, 데스크톱에도 그대로다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page); await goApp(page, "설정", "settings");
  await appView(page, "settings").getByRole("button", { name: /배경화면 변경/ }).tap();
  const picker = appView(page, "settings").getByRole("radiogroup", { name: "바탕화면" });
  await picker.getByRole("radio", { name: "오로라" }).tap();
  await expect(page.locator(".wallpaper-photo[data-active]")).toHaveAttribute("src", "/wallpapers/aurora.jpg");
  await page.getByRole("button", { name: "Relay 홈" }).tap();
  await page.getByRole("button", { name: "홈 옵션" }).tap();
  await page.getByRole("button", { name: "배경화면 변경", exact: true }).tap();
  await expect(picker.getByRole("radio", { name: "오로라" })).toHaveAttribute("aria-checked", "true");
  await picker.getByRole("radio", { name: "낮과 밤" }).tap(); await expect(picker.getByRole("radio", { name: "낮과 밤" })).toHaveAttribute("aria-checked", "true");
  await page.locator("#wallpaper-file").setInputFiles({ name: "바다.png", mimeType: "image/png", buffer: await page.screenshot() });
  const mine = picker.getByRole("radio", { name: "바다" }); await expect(mine).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
  await mine.scrollIntoViewIfNeeded(); await fits(page); await shot(page, "wallpaper");
  await picker.getByRole("button", { name: "바다 지우기" }).tap(); await expect(mine).toHaveCount(0);
  await picker.getByRole("radio", { name: "낮과 밤" }).tap();
  const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => /wallpaper/.test(key)).map(([, value]) => value).join()); expect(stored).toContain("dynamic");
  expect(errors).toEqual([]);
});

test("board-done: 업무 묶음으로 좁히고, 완료 칸을 비운다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  const tasks = async () => (await api<{ items: Array<{ id: string; status: string; board: boolean; design: string | null }> }>("/api/v1/tasks")).items;
  cli(["task", "add", "설계에서 나온 일", "--design", "n-design", "--project", "Relay Mobile", "--board"]);
  await openMobile(page); await goApp(page, "업무", "board");
  const app = appView(page, "board");
  await openLeft(page); await left(page).getByRole("list", { name: "업무 묶음" }).getByRole("button", { name: /모바일 설계안/ }).tap(); await hide(page);
  await app.getByRole("tab", { name: /할 일/ }).tap(); await expect(app.locator(".m-board-card")).toHaveCount(1); await expect(app.locator(".m-board-card")).toContainText("설계에서 나온 일");
  await openLeft(page); await left(page).getByRole("list", { name: "업무 묶음" }).getByRole("button", { name: /모든|전체/ }).tap(); await hide(page);
  await app.getByRole("tab", { name: /완료/ }).tap(); await expect(app.locator(".m-board-card")).toHaveCount(3);
  await fits(page); await shot(page, "board-done");
  await row(app, "완료 비우기").tap(); await expect(app.locator(".m-board-card")).toHaveCount(0);
  await expect.poll(async () => (await tasks()).filter((item) => item.status === "done").map((item) => item.board)).toEqual([false, false, false]);
  expect(errors).toEqual([]);
});

test("office-hands: 봇을 손가락으로 들어 다른 책상에 놓으면 그 책상이 자기 자리가 되고, 반려동물은 부르면 운다", async ({ page }) => {
  const errors = watchErrors(page);
  const crew = await officeCrew(page); await openMobile(page); await goApp(page, "사무실", "office");
  const app = appView(page, "office"), stage = app.locator(".office-stage"), hand = await fingers(page);
  await expect(app.locator(".office-stage[data-ready]")).toBeVisible();
  const desks = () => page.evaluate(() => JSON.parse(localStorage.getItem("relay-office-seats:night") ?? "{}") as Record<string, string>);
  const person = app.locator("[data-office-agent]", { hasText: "개발 봇" });
  await expect(person).toContainText("작업 중", { timeout: 15_000 });
  // 봇마다 작업 방에 자기 책상이 있다.
  await expect.poll(async () => Object.keys(await desks()).length).toBe(3);
  const before = await desks();
  const night = buildingOf("night").layout, area = (await stage.boundingBox())!, { width, height } = night.image, scale = Math.min(area.width / width, area.height / height);
  const free = night.zones.working.seats.find((seat) => seat.cell && !seat.stand && !seat.lounge && !Object.values(before).includes(seatNode(seat.id)))!;
  const [x, y] = cellCenter(night.grid!, free.cell![0], free.cell![1]), goal = { x: area.x + (area.width - width * scale) / 2 + x * scale, y: area.y + (area.height - height * scale) / 2 + (y - 56) * scale };
  // 책상에 앉을 때까지 기다린 뒤 발밑 이름표 바로 위의 봇을 잡는다.
  const tag = app.locator(`.office-name[data-name="${crew.dev.id}"]`); await expect(tag).toBeVisible();
  let at = (await tag.boundingBox())!;
  await expect.poll(async () => { const was = at; await page.waitForTimeout(300); at = (await tag.boundingBox())!; return Math.abs(at.x - was.x) + Math.abs(at.y - was.y) < 2; }, { timeout: 20_000 }).toBe(true);
  await fits(page); await shot(page, "office-names");
  // 전체 보기에서는 봇이 손톱보다 작다. 조금 비켜 눌러도 잡힌다.
  await hand.down(1, { x: at.x + at.width / 2 - 8, y: at.y - 12 }); await hand.to({ 1: goal }, 14);
  await expect(stage).toHaveAttribute("data-dragging", ""); await shot(page, "office-drag");
  await hand.up(1); await expect(stage).not.toHaveAttribute("data-dragging", "");
  await expect.poll(async () => (await desks())[crew.dev.id]).toBe(seatNode(free.id));
  await expect(person).toContainText("작업 중");
  const pets = app.locator("[data-office-pet]"); await expect.poll(() => pets.count()).toBeGreaterThan(0);
  await pets.first().focus(); await page.keyboard.press("Enter");
  await expect(app.locator('.office-talk[data-kind="pet"]').filter({ visible: true }).first()).toBeVisible();
  await crew.rest();
  expect(errors).toEqual([]);
});

test("blueprint-order: 연결선 사이에 끼워 넣고, 들어온 차례를 바꾸고, 설정해 둔 자리로 옮긴다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "블루프린트", "blueprint");
  const board = appView(page, "blueprint").locator(".bp-stage"), tools = page.getByRole("toolbar", { name: "캔버스 도구" });
  await expect(board.locator(".bp-node")).toHaveCount(5);
  await tools.getByRole("button", { name: "화면에 맞추기" }).tap(); await page.waitForTimeout(500);
  const tapNode = async (id: string) => { const box = (await board.locator(`.bp-node[data-node-id="${id}"]`).boundingBox())!; await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2); await expect(board.locator(`.bp-node[data-node-id="${id}"]`)).toHaveAttribute("data-selected", ""); };
  // 지시문으로 들어오는 메모의 차례
  await tapNode("p1"); await openRight(page);
  const order = async () => (await blueprint()).graph.edges.filter((edge) => edge.target === "p1").sort((one, two) => one.order - two.order).map((edge) => edge.source);
  expect(await order()).toEqual(["n1", "n2"]);
  const incoming = right(page).locator(".bp-incoming", { hasText: "하위 항목 순서" }); await incoming.scrollIntoViewIfNeeded(); await shot(page, "bp-order");
  await incoming.getByRole("button", { name: "아래로 이동" }).first().tap(); await expect.poll(order).toEqual(["n2", "n1"]);
  await hide(page);
  // 연결선 사이에 지시문을 끼워 넣는다.
  const middle = await board.locator(".bp-edge-group .bp-edge-line").first().evaluate((line: SVGPathElement) => {
    const point = line.getPointAtLength(line.getTotalLength() / 2), matrix = line.getScreenCTM()!;
    return { x: matrix.a * point.x + matrix.c * point.y + matrix.e, y: matrix.b * point.x + matrix.d * point.y + matrix.f };
  });
  await page.touchscreen.tap(middle.x, middle.y); await page.waitForTimeout(200); await openRight(page);
  await row(right(page).getByRole("region", { name: "연결 편집" }), /사이에 지시문/).tap();
  await expect.poll(async () => (await blueprint()).graph.nodes.length).toBe(6); await hide(page);
  // 출력의 다른 자리로 옮긴다: 필수 기준 → 참고 컨텍스트
  await tools.getByRole("button", { name: "화면에 맞추기" }).tap(); await page.waitForTimeout(500);
  await tapNode("n3"); await openRight(page);
  await row(right(page).getByRole("region", { name: "연결과 추가" }), /참고 컨텍스트/).tap();
  await expect.poll(async () => (await blueprint()).graph.edges.find((edge) => edge.source === "n3")?.targetPort).toBe("context");
  await hide(page); expect(errors).toEqual([]);
});

test("blueprint-pick: 세션과 필수 기준을 골라 넣고, 세션 노드에 세션을 정한다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "블루프린트", "blueprint");
  const board = appView(page, "blueprint").locator(".bp-stage"), tools = page.getByRole("toolbar", { name: "캔버스 도구" });
  await expect(board.locator(".bp-node")).toHaveCount(5);
  const fit = async () => { await tools.getByRole("button", { name: "화면에 맞추기" }).tap(); await page.waitForTimeout(500); };
  await fit();
  const box = (await board.locator('.bp-node[data-node-id="out"]').boundingBox())!; await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  const more = right(page).getByRole("region", { name: "연결과 추가" }), picker = page.locator(".bp-picker-dialog");
  await openRight(page); await row(more, "작업 세션 선택…").tap();
  await expect(picker).toBeVisible(); await picker.getByRole("option", { name: /시안 제작/ }).tap();
  const at = (await picker.boundingBox())!; expect(at.x).toBeGreaterThanOrEqual(0); expect(at.x + at.width).toBeLessThanOrEqual(390); await shot(page, "bp-picker");
  await picker.locator(".bp-picker-foot-right").getByRole("button").last().tap(); await expect(picker).toHaveCount(0);
  const graph = async () => (await blueprint()).graph;
  await expect.poll(async () => { const { nodes, edges } = await graph(), made = nodes.find((node) => node.type === "session"); return edges.find((edge) => edge.source === made?.id)?.targetPort; }).toBe("sessions");
  // 세션 노드에 다른 세션을 정한다.
  await hide(page); await openLeft(page); await left(page).getByRole("region", { name: "노드 추가" }).getByRole("button", { name: "세션" }).tap(); await closed(page); await expect(board.locator(".bp-node")).toHaveCount(7);
  await openRight(page); await row(more, /작업 세션 목록에서 선택/).tap(); await picker.getByRole("option", { name: /로그인 점검/ }).tap();
  if (await picker.count()) await picker.locator(".bp-picker-foot-right").getByRole("button").last().tap();
  await expect(picker).toHaveCount(0);
  await expect.poll(async () => (await graph()).nodes.filter((node) => node.type === "session").length).toBe(2);
  await expect.poll(async () => new Set((await graph()).nodes.filter((node) => node.type === "session").map((node) => JSON.stringify(node.data))).size).toBe(2);
  await fits(page); expect(errors).toEqual([]);
});

test("blueprint-chat: Relay 봇에 전달하고 그 채팅을 열며, 도착한 응답을 알림에서 본다", async ({ page }) => {
  await seed();
  await api("/api/v1/bots/native", { name: "Relay", level: "work", projectPaths: [env.dir] });
  await expect.poll(async () => (await api<{ items: Array<{ adapterId: string }> }>("/api/v1/bots?refresh=1")).items.some((item) => item.adapterId === "native"), { timeout: 20_000 }).toBe(true);
  await openMobile(page); await goApp(page, "블루프린트", "blueprint");
  await expect(appView(page, "blueprint").locator(".bp-node")).toHaveCount(5);
  await openRight(page); await right(page).getByRole("tab", { name: /봇 전달/ }).or(right(page).getByRole("button", { name: /봇 전달/ })).first().tap();
  await right(page).getByLabel("전달할 대상 봇").tap(); await page.getByRole("option", { name: /Relay/ }).first().tap();
  await right(page).getByRole("button", { name: "Relay에게 전달" }).tap();
  await page.getByRole("alertdialog").getByRole("button", { name: "전달", exact: true }).tap();
  await expect(right(page).locator(".bp-alert-ok")).toContainText("Relay에게 전달했습니다", { timeout: 20_000 });
  const chats = async () => (await api<{ items: Array<{ id: string }> }>("/api/v1/chats")).items;
  await expect.poll(async () => (await chats()).length).toBe(1); const id = (await chats())[0]!.id; await finished(page, id);
  // 도착한 응답의 알림
  const { items } = await api<{ items: Array<{ id: string }> }>("/api/v1/deliveries?limit=5");
  cli(["inbox", "reply", items[0]!.id, "--body", "다 했습니다."]);
  const toast = page.locator("[class*=inbox-toast]").first(); await expect(toast).toBeVisible({ timeout: 20_000 }); await fits(page); await shot(page, "bp-toast");
  await page.locator("[class*=inbox-toast]").getByRole("button", { name: /닫기/ }).first().tap(); await expect(page.locator("[class*=inbox-toast]").getByRole("button", { name: /닫기/ })).toHaveCount(0);
  await showRight(page); await shot(page, "bp-delivered");
  await right(page).getByRole("button", { name: "채팅", exact: true }).or(right(page).getByRole("button", { name: /채팅.*열기|채팅에서/ })).first().tap();
  await expect(appView(page, "chat")).toBeVisible(); await expect(appView(page, "chat").locator(".chat-msg").first()).toBeVisible();
});
