import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { api, finished, sentCopyButton, useFakeAgents, useFakeGoogle } from "./chat-helpers";
import { FAKE_CLIENT } from "./fixtures/fake-google";
import { appView, dateKey, goApp, left, longPress, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, slide, watchErrors } from "./mobile-helpers";
import { clipboardText, env, grantClipboard, shot } from "./web-helpers";

/* 앱마다의 나머지 기능. 앱의 주된 흐름은 mobile-apps·mobile-blueprint·mobile-small에 있고, 여기서는 데스크톱에서 할 수 있는 나머지 일을
   손가락으로 해 보고 그 결과를 확인한다. 시험 이름의 머리말이 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

const google = useFakeGoogle();
useFakeAgents();
test.use(phone());

const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const showLeft = async (page: Page) => { if ((await left(page).getAttribute("data-open")) === null) await openLeft(page); };
const showRight = async (page: Page) => { if ((await right(page).getAttribute("data-open")) === null) await openRight(page); };
const pick = async (page: Page, name: string | RegExp) => { await page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name })).first().tap(); await expect(page.locator(".desktop-menu")).toHaveCount(0); };
const row = (scope: Locator, name: string | RegExp) => scope.getByRole("button", { name });
const confirm = async (page: Page, name: string | RegExp) => { const ask = page.getByRole("alertdialog"); await ask.getByRole("button", { name }).tap(); await expect(ask).toHaveCount(0); };
const fits = async (page: Page) => expect(await overflow(page)).toEqual({ page: 0, body: [] });
/** 공통 드롭다운(shadcn Select)에서 고른다. */
const choose = async (page: Page, select: Locator, option: string | RegExp) => { await select.tap(); await page.getByRole("option", { name: option }).tap(); await expect(page.getByRole("listbox")).toHaveCount(0); };

type Note = { id: string; kind: string; title?: string; name?: string; body?: string; parentId: string | null };
const notes = async () => (await api<{ items: Note[] }>("/api/v1/notes")).items;
type Task = { id: string; title: string; status: string; board: boolean; project: string; notes: string[]; provider: string | null };
const tasks = async () => (await api<{ items: Task[] }>("/api/v1/tasks")).items;
const task = async (id: string) => (await tasks()).find((item) => item.id === id);
const session = async (name: string) => (await api<{ items: Array<{ sessionName: string; status: string | null; pinned: boolean; endedAt: string | null }> }>("/api/v1/sessions")).items.find((item) => item.sessionName === name);

test("chat-bot: 봇을 만들어 성격·기억·예약을 고치고, 끄고, 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page); await openLeft(page);
  await left(page).getByRole("tab", { name: "봇 목록" }).tap();
  await row(left(page), "봇 만들기").first().tap();
  const dialog = page.locator(".planner-dialog.botset");
  await dialog.locator("#botset-name").fill("휴대폰 조수");
  await dialog.getByRole("radio", { name: /작업/ }).tap();
  await shot(page, "bot-new");
  const within = async () => { const box = (await dialog.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); };
  await within(); await fits(page);
  await dialog.getByRole("button", { name: "봇 만들기" }).tap(); await expect(dialog).toHaveCount(0);
  const chat = appView(page, "chat");
  await expect(chat.locator(".chat-welcome")).toContainText("휴대폰 조수에게 무엇을 맡길까요?");
  await openRight(page); await row(right(page), /^봇 설정/).tap();
  await dialog.getByRole("tab", { name: "성격" }).tap();
  await expect(dialog.getByLabel("고정 영역")).toBeEnabled(); await dialog.getByLabel("고정 영역").fill("- 짧게 답합니다.");
  await dialog.getByRole("button", { name: "저장" }).tap(); await expect(dialog.locator(".botset-saved")).toContainText("저장했습니다");
  await dialog.getByRole("tab", { name: "기억" }).tap();
  await dialog.getByLabel("새 기억 파일 이름").fill("규칙"); await dialog.getByRole("button", { name: "기억 파일 만들기" }).tap();
  await dialog.getByLabel("규칙.md 내용").fill("커밋은 main에 한다"); await dialog.getByRole("button", { name: "저장" }).tap();
  await expect(dialog.getByRole("button", { name: "저장" })).toBeDisabled();
  await within();
  await dialog.getByRole("tab", { name: "예약" }).tap();
  await dialog.getByRole("button", { name: "새 예약" }).tap();
  await dialog.getByLabel("시킬 말").fill("아침 정리"); await dialog.getByRole("button", { name: "예약 만들기" }).tap();
  await expect(dialog.getByRole("article", { name: "아침 정리" })).toContainText("다음 ");
  await within(); await shot(page, "bot-schedule");
  const bot = async () => (await api<{ items: Array<{ id: string; name: string; enabled?: boolean }> }>("/api/v1/bots/native")).items.find((item) => item.name === "휴대폰 조수");
  await dialog.getByRole("tab", { name: "설정" }).tap();
  await dialog.locator(".planner-switch", { has: page.getByLabel("봇 켜기") }).tap();
  await dialog.getByRole("button", { name: "저장" }).tap(); await expect(dialog.locator(".botset-saved")).toContainText("저장했습니다");
  await expect.poll(async () => (await bot())?.enabled).toBe(false);
  await dialog.getByRole("button", { name: "봇 지우기" }).tap(); await confirm(page, "지우기"); await expect(dialog).toHaveCount(0);
  await expect.poll(async () => await bot() === undefined).toBe(true);
  expect(errors).toEqual([]);
});

test("chat-space: 스페이스를 만들어 봇을 배치하고, 질문마다 봇을 골라 보내고, 대화를 옮긴다", async ({ page }) => {
  const errors = watchErrors(page);
  await api("/api/v1/bots/native", { name: "개발 봇", description: "구현을 맡는다", level: "work", projectPaths: [] });
  await api("/api/v1/bots/native", { name: "검토 봇", level: "work", projectPaths: [] });
  type Space = { id: string; name: string; bots: Array<{ name: string }> };
  const spaces = async () => (await api<{ items: Space[] }>("/api/v1/chats/spaces")).items;
  const list = async () => (await api<{ items: Array<{ id: string; spaceId?: string; targetName: string }> }>("/api/v1/chats")).items;
  await openMobile(page); await openLeft(page);
  // 새 스페이스: 이름만 정해도 된다. 만들면 봇 배치부터 묻는다.
  await left(page).getByRole("tab", { name: "스페이스" }).tap();
  await row(left(page), "새 스페이스").tap();
  const form = page.locator('.chat-space-dialog[data-state="open"]');
  await expect(form).toContainText("비워 두면 봇 기본 설정을 사용합니다");
  await form.getByLabel("이름").fill("휴대폰 작업");
  const within = async (box: Locator) => { const at = (await box.boundingBox())!; expect(at.x).toBeGreaterThanOrEqual(0); expect(at.x + at.width).toBeLessThanOrEqual(390); };
  await within(form); await fits(page); await shot(page, "space-new");
  await form.getByRole("button", { name: "만들기" }).tap();
  await expect(form).toContainText("휴대폰 작업 · 봇 배치");
  await form.getByRole("checkbox", { name: /개발 봇/ }).tap(); await form.getByRole("checkbox", { name: /검토 봇/ }).tap();
  await within(form); await shot(page, "space-place");
  await form.getByRole("button", { name: "배치 저장 (2)" }).tap(); await expect(form).toHaveCount(0); await closed(page);
  expect((await spaces())[0]!.bots.map((bot) => bot.name)).toEqual(["개발 봇", "검토 봇"]);
  // 봇을 고르기 전에는 보낼 수 없다. 시트에서 고르고, 고르기만 해서는 보내지 않는다.
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), send = chat.getByRole("button", { name: "보내기", exact: true }), picker = chat.locator(".chat-bot-pick");
  await expect(chat.locator(".chat-main")).not.toContainText("배치된 봇");
  await input.tap(); await input.fill("설계부터 해 줘");
  await expect(send).toBeDisabled();
  await picker.tap();
  const sheet = page.locator(".chat-bot-sheet");
  await expect(sheet).toContainText("휴대폰 작업에 배치된 봇");
  await sheet.getByRole("radio", { name: /개발 봇/ }).tap();
  await expect(sheet.locator(".chat-bot-tune")).toContainText("프로바이더");
  await fits(page); await shot(page, "space-bots");
  await sheet.getByRole("button", { name: "완료" }).tap(); await expect(sheet).toHaveCount(0);
  expect(await list()).toEqual([]);
  await expect(picker).toContainText("개발 봇");
  await send.tap();
  await expect.poll(async () => (await list()).length).toBe(1);
  const [thread] = await list(); await finished(page, thread!.id);
  expect(thread).toMatchObject({ spaceId: (await spaces())[0]!.id, targetName: "개발 봇" });
  await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-msg-name')).toHaveText("개발 봇");
  // 다른 봇에게 넘기면 무엇이 넘어가는지 먼저 본다.
  await picker.tap(); await sheet.getByRole("radio", { name: /검토 봇/ }).tap(); await sheet.getByRole("button", { name: "완료" }).tap(); await expect(sheet).toHaveCount(0);
  await expect(chat.locator(".chat-route")).toContainText("다음 말은 검토 봇에게 보냅니다");
  await input.tap(); await input.fill("이제 검토해 줘"); await send.tap();
  const handoff = page.locator(".chat-handoff");
  await expect(handoff).toContainText("검토 봇에게 이어서 맡길까요?");
  await fits(page); await page.waitForTimeout(500); await handoff.getByRole("button", { name: "보내기" }).tap(); await expect(handoff).toHaveCount(0);
  await expect(chat.locator('.chat-msg[data-role="assistant"]')).toHaveCount(2, { timeout: 20_000 }); await finished(page, thread!.id);
  await expect(chat.locator('.chat-switch[data-kind="bot"]')).toContainText("검토 봇");
  await fits(page); await shot(page, "space-switched");
  // 오른쪽: 스페이스의 사정과 봇 배치, 대화 옮기기.
  await openRight(page);
  await expect(right(page)).toContainText("배치된 봇");
  await expect(row(right(page), "봇 배치")).toBeVisible();
  await shot(page, "space-info");
  await row(right(page), "스페이스로 옮기기").tap();
  await expect(form.getByRole("radio", { name: /휴대폰 작업/ })).toHaveAttribute("aria-checked", "true");
  await within(form);
  await form.getByRole("radio", { name: /미분류/ }).tap(); await expect(form).toHaveCount(0);
  await expect.poll(async () => (await list())[0]!.spaceId).toBeUndefined();
  // 왼쪽: 스페이스를 지운다. 대화는 남는다.
  await showLeft(page);
  await left(page).getByRole("tab", { name: "스페이스" }).tap();
  await row(left(page), "휴대폰 작업 스페이스 설정").tap();
  await form.getByRole("button", { name: "스페이스 지우기" }).tap(); await confirm(page, "지우기");
  await expect.poll(async () => (await spaces()).length).toBe(0);
  expect(await list()).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("chat-route: 에이전트를 바꾸면 넘길 내용을 먼저 보이고, 모델과 강도를 고르고, 허락을 묻고, 멈춘 답을 다시 보낸다", async ({ page }) => {
  const errors = watchErrors(page);
  const { bot } = await api("/api/v1/bots/native", { name: "Relay", level: "work", ask: true, projectPaths: [] });
  expect(bot.id).toBeTruthy();
  await openMobile(page); await openLeft(page);
  await left(page).getByRole("tab", { name: "봇 목록" }).tap();
  await row(left(page), "Relay와 새 채팅").tap(); await closed(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), send = chat.getByRole("button", { name: "보내기", exact: true });
  await input.tap(); await input.fill("DB는 바꾸지 말고 설계만 해 줘"); await send.tap();
  const list = async () => (await api<{ items: Array<{ id: string; model: string | null; effort: string | null }> }>("/api/v1/chats")).items;
  await expect.poll(async () => (await list()).length).toBe(1);
  const id = (await list())[0]!.id; await finished(page, id);
  await expect(chat.locator(".chat-msg")).toHaveCount(2);
  // 모델은 도구 줄에서, 강도는 「도구 더 보기」에서 고른다.
  await choose(page, chat.locator(".chat-model"), /Opus Fake/);
  await chat.getByRole("button", { name: "도구 더 보기" }).tap();
  const card = page.getByRole("dialog", { name: "도구 더 보기" });
  await card.getByRole("radio", { name: "높음", exact: true }).tap();
  await shot(page, "chat-more"); await page.keyboard.press("Escape"); await expect(card).toHaveCount(0);
  await expect(chat.locator(".chat-model")).toContainText("Opus Fake");
  // 허락: 하려는 일을 보고 거절한다.
  const bodies: string[] = []; page.on("request", (request) => { if (request.method() === "POST" && request.url().includes("/api/v1/chats/")) bodies.push(request.postData() ?? ""); });
  await input.tap(); await input.fill("올려 줘 #ask"); await send.tap();
  // 고른 모델과 강도가 다음 말과 함께 간다.
  await expect.poll(() => bodies.some((body) => body.includes("#ask") && body.includes('"effort":"high"'))).toBe(true);
  const ask = chat.locator(".chat-ask");
  await expect(ask.locator(".chat-ask-detail")).toHaveText("git push origin main", { timeout: 20_000 });
  await fits(page); await shot(page, "chat-ask");
  await ask.getByRole("button", { name: "거절", exact: true }).tap(); await expect(ask).toHaveCount(0);
  await finished(page, id);
  // 멈춘 답은 다시 보낸다.
  await input.fill("천천히 #slow"); await send.tap();
  await chat.getByRole("button", { name: "답 멈추기" }).tap();
  const again = chat.locator(".chat-error").last().getByRole("button", { name: "다시 보내기" });
  await expect(again).toBeVisible({ timeout: 20_000 }); await finished(page, id);
  await again.tap(); await chat.getByRole("button", { name: "답 멈추기" }).tap(); await finished(page, id);
  // 에이전트를 바꾸면 무엇이 넘어가는지 먼저 본다. 취소하면 쓰던 글이 그대로다.
  await chat.locator(".chat-agent").tap();
  const sheet = page.locator(".chat-sheet"); await shot(page, "chat-agents");
  await sheet.getByRole("radio", { name: "Codex" }).tap(); await sheet.getByRole("button", { name: "고르기" }).tap(); await expect(sheet).toHaveCount(0);
  await expect(chat.locator(".chat-route")).toContainText("Codex");
  await input.fill("이어서 구현해 줘"); await send.tap();
  const handoff = page.locator(".chat-handoff");
  await expect(handoff).toContainText("Codex에게 이어서 맡길까요?");
  await fits(page); await shot(page, "chat-handoff");
  await handoff.getByRole("button", { name: "취소" }).tap(); await expect(handoff).toHaveCount(0);
  await expect(input).toHaveText("이어서 구현해 줘");
  await page.waitForTimeout(350); await send.tap(); await page.waitForTimeout(350); await handoff.getByRole("button", { name: "보내기" }).tap();
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("코덱스가 받은 말", { timeout: 20_000 });
  await finished(page, id);
  expect(errors).toEqual([]);
});

test("chat-question: 봇의 질문에 선택지를 골라 답하고, 직접 적어 답하고, 건너뛴다", async ({ page }) => {
  const errors = watchErrors(page);
  const { bot } = await api("/api/v1/bots/native", { name: "Relay", level: "full", projectPaths: [] });
  expect(bot.id).toBeTruthy();
  await openMobile(page); await openLeft(page);
  await left(page).getByRole("tab", { name: "봇 목록" }).tap();
  await row(left(page), "Relay와 새 채팅").tap(); await closed(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), send = chat.getByRole("button", { name: "보내기", exact: true });
  const card = chat.locator('.chat-ask[data-kind="question"]'), reply = chat.locator('.chat-msg[data-role="assistant"]').last();
  const answer = card.getByRole("button", { name: "답변 보내기" });
  // 전체 액세스 봇도 질문은 화면에서 받는다. 선택지와 단추는 손가락으로 누를 만큼 크다.
  await input.tap(); await input.fill("색을 정해 줘 #question"); await send.tap();
  await expect(card.locator("legend")).toHaveText("어느 색으로 할까요?", { timeout: 20_000 });
  const id = (await api<{ items: Array<{ id: string }> }>("/api/v1/chats")).items[0]!.id;
  await expect(chat.locator(".chat-pending")).toContainText("답변을 기다리는 중");
  for (const target of [...await card.locator(".chat-question-option").all(), ...await card.locator(".chat-ask-actions button").all()]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await fits(page); await shot(page, "chat-question");
  await expect(answer).toBeDisabled();
  await card.locator(".chat-question-option", { hasText: "파랑" }).tap();
  await answer.tap(); await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:파랑]", { timeout: 20_000 }); await finished(page, id);
  // 직접 적어 답한다.
  await input.fill("다시 정해 줘 #question"); await send.tap();
  await card.locator(".chat-question-option", { hasText: "직접 입력" }).tap({ timeout: 20_000 });
  await expect(answer).toBeDisabled();
  await card.getByLabel("직접 입력한 답").fill("보라");
  await fits(page);
  await answer.tap(); await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:보라]", { timeout: 20_000 }); await finished(page, id);
  // 건너뛰면 봇이 지금 아는 것으로 잇는다.
  await input.fill("한 번 더 #question"); await send.tap();
  await card.getByRole("button", { name: "건너뛰기" }).tap({ timeout: 20_000 }); await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:없음]", { timeout: 20_000 }); await finished(page, id);
  await expect(reply.locator(".chat-denials")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("/goal 모바일의 긴 목표를 읽고 중단한다", async ({ page }) => {
  const errors = watchErrors(page);
  const { id } = await seedChat(page, ["검토할 문서를 확인해 주세요."], undefined, "codex");
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  await expect(chat.locator(".chat-msg")).toHaveCount(2);
  const objective = "문서의 모든 표에서 누락된 값이 없는지 확인하고 검토한 항목을 요약해 주세요.";
  await input.tap(); await page.keyboard.insertText("/goal " + objective);
  await chat.getByRole("button", { name: "보내기", exact: true }).tap();
  const bar = chat.getByRole("group", { name: "현재 목표" });
  await expect(bar.getByRole("button", { name: /목표:/ })).toBeVisible({ timeout: 20_000 });
  await bar.getByRole("button", { name: /목표:/ }).tap();
  await expect(bar.locator("p")).toHaveText(objective);
  const stop = bar.getByRole("button", { name: "목표 중단" });
  expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await fits(page);
  await shot(page, "goal-mobile");
  await stop.tap();
  await expect(bar).toHaveCount(0);
  expect((await finished(page, id)).messages.at(-1).activity.goal.status).toBe("cleared");
  expect(errors).toEqual([]);
});

test("chat-text: 명령을 골라 넣고, 그림을 크게 보고, 답을 복사한다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  const { id } = await seedChat(page, ["처음 보낸 말"]);
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  await expect(chat.locator(".chat-msg")).toHaveCount(2);
  const mine = chat.locator('.chat-msg[data-role="user"]');
  const copy = await sentCopyButton(mine);
  await expect(copy).toHaveCSS("height", "40px");
  await expect(copy).toHaveCSS("width", "40px");
  await shot(page, "sent-mobile");
  await copy.tap();
  await expect(mine.getByRole("button", { name: "복사했습니다" })).toBeVisible();
  await expect.poll(() => clipboardText(page)).toBe("처음 보낸 말");
  await input.tap(); await page.keyboard.type("/go");
  const list = chat.getByRole("listbox", { name: "스킬과 명령" });
  await expect(list.getByRole("option", { name: /\/goal/ })).toBeVisible();
  await fits(page); await shot(page, "chat-goal");
  await list.getByRole("option", { name: /\/goal/ }).first().tap();
  await expect(input.locator(".chat-token")).toHaveText("/goal");
  await page.keyboard.type("시험이 통과할 때까지");
  await chat.getByRole("button", { name: "보내기" }).tap();
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("받은 말: /goal 시험이 통과할 때까지", { timeout: 20_000 });
  await finished(page, id);
  await chat.locator('input[type="file"]').setInputFiles({ name: "화면.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await chat.getByRole("button", { name: /화면\.png 크게 보기/ }).tap();
  const box = page.locator(".lightbox"); await expect(box.locator("img")).toBeVisible();
  const downloadButton = box.getByRole("button", { name: "다운로드" });
  await expect(downloadButton).toBeVisible();
  const [mobileDownload] = await Promise.all([page.waitForEvent("download"), downloadButton.tap()]);
  expect(mobileDownload.suggestedFilename()).toBe("화면.png");
  await box.getByRole("button", { name: "닫기" }).tap(); await expect(box).toHaveCount(0);
  await chat.getByRole("button", { name: /화면\.png 빼기/ }).tap();
  await chat.getByRole("button", { name: "답 복사" }).last().tap();
  await expect.poll(() => clipboardText(page)).toContain("/goal 시험이 통과할 때까지");
  expect(errors).toEqual([]);
});

test("notes-more: 폴더를 만들고 이름과 차례를 바꾸고, 파일을 올리고, 탭을 닫고, ID를 복사한다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await openMobile(page); await goApp(page, "메모", "notes");
  const tree = appView(page, "notes").locator(".m-note-list"), entry = (name: string) => tree.getByText(name, { exact: true });
  await appView(page, "notes").getByRole("button", { name: "새 폴더" }).tap();
  const field = appView(page, "notes").getByLabel("폴더 이름"); await field.fill("현장"); await field.press("Enter");
  await expect.poll(async () => (await notes()).some((item) => item.kind === "folder" && item.name === "현장")).toBe(true);
  await page.getByRole("button", { name: "상위 폴더" }).tap();
  await longPress(page, entry("현장")); await pick(page, "이름 바꾸기"); await field.fill("현장 기록"); await field.press("Enter");
  await expect.poll(async () => (await notes()).some((item) => item.name === "현장 기록")).toBe(true);
  const order = async () => tree.locator(".m-note-child").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? item.textContent));
  const before = await order();
  await longPress(page, entry("현장 기록")); await pick(page, (await page.getByRole("menuitem", { name: "한 칸 위로" }).isEnabled()) ? "한 칸 위로" : "한 칸 아래로");
  await expect.poll(order).not.toEqual(before);
  await longPress(page, entry("주간 회의")); await pick(page, "메모 ID 복사");
  await expect.poll(() => clipboardText(page)).toContain("n-weekly");
  // 파일 올리기: 소스 코드는 글로 들어온다.
  const chooser = page.waitForEvent("filechooser"); await appView(page, "notes").getByRole("button", { name: "파일 올리기" }).tap();
  await (await chooser).setFiles({ name: "width.ts", mimeType: "text/plain", buffer: Buffer.from("export const width = 390;\n") });
  await expect.poll(async () => (await notes()).some((item) => item.title === "width.ts")).toBe(true);
  await page.getByRole("button", { name: "상위 폴더" }).tap();
  await expect(tree).toBeVisible();
  await entry("주간 회의").tap(); await closed(page); await openLeft(page);
  const open = left(page).locator(".m-open-notes .m-row");
  await expect(open).toHaveCount(2);
  await longPress(page, open.filter({ hasText: "주간 회의" })); await pick(page, "다른 탭 닫기"); await expect(open).toHaveCount(1);
  await fits(page); expect(errors).toEqual([]);
});

test("notes-view: 서식과 Markdown을 오가고, 본문에서 찾고, 내려받고, 그래프로 본다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "메모", "notes");
  const app = appView(page, "notes"), look = right(page).getByRole("group", { name: "보기" });
  await app.getByLabel("메모 검색").fill("모바일 설계안"); await app.getByRole("button", { name: /모바일 설계안/ }).first().tap(); await closed(page);
  await openRight(page); await look.getByRole("button", { name: "Markdown" }).tap(); await page.keyboard.press("Escape"); await closed(page);
  await expect(app.locator(".note-prose")).toHaveCount(0); await expect(app.locator(".note-sheet")).toContainText("## 화면의 중심은 지금 하는 일");
  await fits(page); await shot(page, "notes-source");
  await openRight(page); await look.getByRole("button", { name: "서식" }).tap();
  await right(page).getByLabel("줄간격").selectOption({ index: 0 });
  const saved = page.waitForEvent("download"); await row(right(page), "Markdown 파일로 저장").tap();
  expect(readFileSync((await (await saved).path())!, "utf8")).toContain("화면의 중심은 지금 하는 일");
  await showRight(page);
  await row(right(page), "본문에서 찾기").tap(); await closed(page);
  await app.locator(".note-find input").first().fill("왼쪽");
  await expect(app.locator(".note-find")).toContainText(/\d\s*\/\s*\d/); await shot(page, "notes-find");
  await page.keyboard.press("Escape");
  // 왼쪽의 「내보내기·가져오기」에서 모두 내보낸다.
  await showLeft(page);
  const all = page.waitForEvent("download"); await left(page).getByRole("button", { name: "내보내기·가져오기" }).tap(); await pick(page, "모든 메모 내보내기");
  expect(readFileSync((await (await all).path())!, "utf8")).toContain("n-weekly");
  await showLeft(page);
  await left(page).getByRole("button", { name: "그래프 보기" }).tap();
  await expect(app.locator("canvas").first()).toBeVisible();
  await expect(page.locator(".m-title h1")).toHaveText("메모 그래프");
  if ((await left(page).getAttribute("data-open")) !== null) await page.keyboard.press("Escape");
  await page.waitForTimeout(800); await fits(page); await shot(page, "notes-graph");
  // 아래에 뜬 메모 카드 위쪽에서 그래프를 민 직후의 첫 탭도 먹는다.
  const shape = app.getByRole("radio", { name: "구조" }); await slide(page, app.locator(".graph-stage"), .36); await shape.tap(); await expect(shape).toHaveAttribute("aria-checked", "true");
  expect(errors).toEqual([]);
});

test("sessions-more: 검색하고 거르고, 고정·종료·취소하고, 인계 문서와 명령을 복사하고, 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await openMobile(page); await goApp(page, "세션", "sessions");
  await expect(appView(page, "sessions").locator(".m-session")).toHaveCount(2);
  await openLeft(page);
  const links = left(page).getByRole("link"), find = left(page).getByRole("button", { name: "검색", exact: true });
  await left(page).getByPlaceholder("세션 이름, 요약, ID로 검색").fill("로그인"); await find.tap();
  await expect(links).toHaveCount(1);
  await left(page).getByRole("button", { name: "상세 필터" }).tap();
  await left(page).getByRole("button", { name: "초기화", exact: true }).tap(); await expect(links).toHaveCount(2);
  await left(page).getByLabel("작업 상태").selectOption("handoff"); await find.tap(); await expect(links).toHaveCount(1);
  await fits(page); await shot(page, "sessions-filter");
  await left(page).getByRole("link", { name: "시안 제작" }).tap(); await closed(page);
  await openRight(page);
  const manage = right(page).getByRole("region", { name: "세션 관리" });
  await row(manage, "고정").tap(); await expect.poll(async () => (await session("시안 제작"))?.pinned).toBe(true);
  await row(manage, "종료 처리").tap(); await expect.poll(async () => Boolean((await session("시안 제작"))?.endedAt)).toBe(true);
  await row(manage, "종료 취소").tap(); await expect.poll(async () => Boolean((await session("시안 제작"))?.endedAt)).toBe(false);
  const id = "11111111-aaaa-4aaa-8aaa-111111111111";
  for (const [name, text] of [["인계 문서 복사", "테마 색상을 비교했다."], ["조회 명령 복사", `show ${id}`], ["원본 세션 재개 명령 복사", `resume ${id}`], ["세션 ID 복사", id]] as const) {
    await row(right(page), name).tap(); await expect.poll(async () => (await clipboardText(page)).replace(/['"]/g, "")).toContain(text);
  }
  await row(manage, /^삭제/).tap(); await confirm(page, /삭제|지우기/);
  await expect.poll(async () => await session("시안 제작") === undefined).toBe(true);
  expect(errors).toEqual([]);
});

test("tasks-more: 찾고 거르고, 메모를 붙이고, ID를 복사하고, 지웠다 되돌린다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await openMobile(page); await goApp(page, "태스크", "tasks");
  const list = appView(page, "tasks").getByRole("list", { name: "태스크" }), agents = left(page).getByRole("list", { name: "에이전트" });
  await openLeft(page); await agents.getByRole("button", { name: "Claude Code" }).tap(); await closed(page);
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await openLeft(page); await agents.getByRole("button", { name: "모든 에이전트" }).tap(); await closed(page);
  await openLeft(page); await left(page).getByLabel("태스크 검색").fill("서버");
  await left(page).getByRole("list", { name: "찾은 태스크" }).getByRole("button").first().tap(); await closed(page);
  await appView(page, "tasks").locator('.m-task[data-id="t-other"] .m-task-open').tap();
  await expect(right(page).getByLabel("Task 제목")).toHaveValue("서버 점검");
  await right(page).getByRole("radio", { name: "진행 중" }).tap();
  await right(page).getByRole("button", { name: /메모 첨부/ }).first().tap();
  const picker = page.getByRole("dialog", { name: /메모/ }).last(); await picker.getByLabel("메모 검색").fill("검토 기준"); await picker.getByRole("option", { name: /검토 기준/ }).tap();
  await expect.poll(async () => { const item = await task("t-other"); return [item?.status, item?.notes]; }).toEqual(["doing", ["n-rule"]]);
  if (await picker.count()) { await picker.getByRole("button", { name: "닫기" }).tap(); await expect(picker).toHaveCount(0); }
  await fits(page); await shot(page, "tasks-detail");
  await right(page).getByRole("button", { name: /ID 복사/ }).first().tap(); await expect.poll(() => clipboardText(page)).toContain("t-other");
  await right(page).getByRole("button", { name: /삭제/ }).last().tap(); await closed(page);
  await expect.poll(async () => await task("t-other") === undefined).toBe(true);
  await page.getByRole("button", { name: /되돌리기|실행 취소/ }).tap();
  await expect.poll(async () => (await task("t-other"))?.title).toBe("서버 점검");
  expect(errors).toEqual([]);
});

test("calendar-more: 주와 달을 넘기고, 색과 첨부를 정하고, 첨부한 메모로 간다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page); await goApp(page, "일정", "calendar");
  const app = appView(page, "calendar"), day = page.locator(".m-day");
  const label = (offset: number) => new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(new Date(`${dateKey(new Date(Date.now() + offset * 86_400_000))}T00:00`));
  await app.getByRole("button", { name: "다음 주" }).tap(); await expect(day).toHaveAttribute("aria-label", label(7));
  await app.getByRole("button", { name: "오늘", exact: true }).tap(); await expect(day).toHaveAttribute("aria-label", label(0));
  await app.getByRole("button", { name: "이전 주" }).tap(); await expect(day).toHaveAttribute("aria-label", label(-7));
  await app.getByRole("button", { name: "오늘", exact: true }).tap();
  await openLeft(page);
  const shown = left(page).locator(".m-month-head strong"), month = await shown.textContent();
  await left(page).getByRole("button", { name: "다음 달" }).tap(); await expect(shown).not.toHaveText(month!);
  await left(page).getByRole("button", { name: "이전 달" }).tap(); await expect(shown).toHaveText(month!);
  await left(page).getByRole("button", { name: /화면 검토/ }).tap();
  await showRight(page);
  await right(page).getByRole("button", { name: /고치기/ }).tap();
  const dialog = page.getByRole("dialog", { name: /일정/ }).last();
  await dialog.getByRole("radiogroup", { name: "색" }).getByRole("radio").nth(2).tap();
  await dialog.getByRole("button", { name: /빼기$/ }).last().tap();
  await fits(page); await shot(page, "calendar-edit");
  await dialog.getByRole("button", { name: /저장/ }).tap();
  const event = async () => (await api<{ items: Array<{ id: string; color: string; attachments: unknown[] }> }>("/api/v1/events")).items.find((item) => item.id === "e-review");
  await expect.poll(async () => { const item = await event(); return [item?.color !== "blue", item?.attachments.length]; }).toEqual([true, 1]);
  await showRight(page);
  await row(right(page), /모바일 설계안/).first().tap();
  await expect(appView(page, "notes").locator(".note-title")).toHaveValue("모바일 설계안");
  expect(errors).toEqual([]);
});

test("board-more: 프로젝트로 좁히고, 칸에 더하고, 메뉴로 옮기고 내리고 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await openMobile(page); await goApp(page, "업무", "board");
  const app = appView(page, "board"), more = (name: string) => app.getByRole("button", { name: `‘${name}’ 더 보기` });
  await openLeft(page); await left(page).getByRole("list", { name: "프로젝트" }).getByRole("button", { name: /운영/ }).tap();
  if ((await left(page).getAttribute("data-open")) !== null) await page.keyboard.press("Escape");
  await closed(page);
  await app.getByRole("tab", { name: /검토/ }).tap(); await expect(app.locator(".m-board-card")).toHaveCount(1);
  await app.getByLabel("검토에 새 태스크", { exact: true }).fill("점검표 만들기"); await page.keyboard.press("Enter");
  await expect.poll(async () => { const item = (await tasks()).find((one) => one.title === "점검표 만들기"); return [item?.status, item?.project, item?.board]; }).toEqual(["review", "운영", true]);
  await more("서버 점검").tap(); await pick(page, "Task ID 복사"); await expect.poll(() => clipboardText(page)).toContain("t-other");
  await more("서버 점검").tap(); await pick(page, /진행 중 칸으로/); await expect.poll(async () => (await task("t-other"))?.status).toBe("doing");
  await app.getByRole("tab", { name: /진행 중/ }).tap();
  await more("서버 점검").tap(); await pick(page, "보드에서 내리기"); await expect.poll(async () => (await task("t-other"))?.board).toBe(false);
  await app.getByRole("tab", { name: /인벤토리/ }).tap(); await app.getByLabel("인벤토리 검색").fill("서버"); await expect(app.locator(".m-board-card")).toHaveCount(1);
  await more("서버 점검").tap(); await pick(page, "태스크에서 열기"); await expect(appView(page, "tasks")).toBeVisible();
  await expect(right(page).getByLabel("Task 제목").or(appView(page, "tasks").locator('.m-task[data-id="t-other"]')).first()).toBeVisible();
  for (let step = 0; step < 3 && !(await app.isVisible()); step += 1) { await page.goBack(); await page.waitForTimeout(400); }
  await expect(app).toBeVisible();
  await more("서버 점검").tap(); await pick(page, "삭제"); await expect.poll(async () => await task("t-other") === undefined).toBe(true);
  await page.getByRole("button", { name: /되돌리기|실행 취소/ }).tap(); await expect.poll(async () => (await task("t-other"))?.title).toBe("서버 점검");
  expect(errors).toEqual([]);
});

test("settings: 글자 크기와 셸을 바꾸고, 창 배치를 초기화하고, 연결 정보를 본다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page); await goApp(page, "설정", "settings");
  const app = appView(page, "settings");
  const part = async (name: RegExp) => { await openLeft(page); await left(page).getByRole("list", { name: "설정 묶음" }).getByRole("button", { name }).tap(); await closed(page); };
  const size = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize + getComputedStyle(document.body).fontSize), before = await size();
  await app.getByRole("combobox").first().tap(); await page.getByRole("option").last().tap(); await expect.poll(size).not.toBe(before);
  await app.locator("#theme-light").tap(); await expect(page.locator("html")).not.toHaveClass(/dark/);
  await fits(page); await shot(page, "settings-large");
  await part(/^배경화면과 창/);
  await app.getByRole("button", { name: /초기화/ }).tap(); if (await page.getByRole("alertdialog").count()) await confirm(page, /초기화/);
  await fits(page); await shot(page, "settings-desktop");
  await part(/^에이전트 계정/); await expect(app).toContainText("에이전트 계정");
  // 브라우저 탭에서는 켤 수 없으므로 까닭과 실행 기록으로 가는 길을 보인다.
  await part(/^알림/); await expect(app.getByRole("switch", { name: "이 기기에서 작업 알림 받기" })).toBeDisabled();
  await expect(app).toContainText("홈 화면에 추가한 Relay를 열어 이 설정에서 켜 주세요."); await expect(app.getByRole("button", { name: "채팅에서 보기" })).toBeVisible(); await fits(page);
  await part(/^명령/); await app.getByRole("combobox").first().selectOption("bash");
  await part(/^연결과 저장소/); await expect(app).toContainText("RELAY v"); await expect(app).toContainText("연결됨"); await fits(page); await shot(page, "settings-connect");
  await app.getByRole("button", { name: "라이선스 보기" }).tap(); await expect(app.getByLabel("라이선스 전문")).toContainText("GitNut by Flying Art"); await fits(page);
  await goApp(page, "명령", "command"); await openRight(page);
  await expect(right(page).getByRole("group", { name: "명령 셸" }).getByRole("button", { name: "Bash" })).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

test("bots: 봇을 만들어 성격의 두 영역을 적고, 왼쪽 패널에서 봇과 스킬 보관함을 오간다", async ({ page }) => {
  const errors = watchErrors(page);
  await openMobile(page); await goApp(page, "Bots", "bots");
  const view = appView(page, "bots"), pane = view.locator(".botset-pane");
  // 봇이 없으면 본문에 만드는 길이 보인다.
  await expect(view.locator(".m-split-main")).toContainText("아직 봇이 없습니다");
  await shot(page, "bots-empty"); await fits(page);
  await view.locator(".m-split-main .bots-empty-side").getByRole("button", { name: "봇 만들기" }).tap();
  await pane.locator("#botset-name").fill("휴대폰 봇");
  await pane.getByRole("radio", { name: /작업/ }).tap();
  await shot(page, "bots-new"); await fits(page);
  await pane.getByRole("button", { name: "봇 만들기" }).tap();
  await expect(pane.locator(".botset-title")).toHaveText("휴대폰 봇");
  await expect(pane.getByRole("tab")).toHaveText(["설정", "성격", "기억", "도구", "자료", "계정", "예약"]);
  // 성격: 고정 영역과 자율 영역을 따로 적는다.
  await pane.getByRole("tab", { name: "성격" }).tap();
  await expect(pane.getByLabel("고정 영역")).toBeEnabled();
  await pane.getByLabel("고정 영역").fill("- 한국어로 답합니다.");
  await pane.getByLabel("자율 영역").fill("- 짧게 말합니다.");
  await pane.getByRole("button", { name: "저장" }).tap();
  await expect(pane.locator(".botset-saved")).toContainText("저장했습니다");
  await pane.getByText("기본 스킬 보기").tap();
  const preview = pane.locator(".botset-base-skill pre");
  await expect(preview).toContainText("한국어로 답합니다.");
  await expect(preview).not.toContainText("짧게 말합니다.");
  expect(await preview.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, "bots-soul"); await fits(page);
  const [bot] = (await api("/api/v1/bots/native")).items;
  expect(await api(`/api/v1/bots/native/${bot.id}/soul`)).toMatchObject({ fixed: "- 한국어로 답합니다.\n", own: "- 짧게 말합니다." });
  // 왼쪽 패널에서 스킬 보관함과 봇을 오간다. 고르면 패널이 닫힌다.
  await openLeft(page);
  await expect(left(page)).toContainText("휴대폰 봇");
  await shot(page, "bots-left");
  await row(left(page), /Inventory/).tap(); await closed(page);
  await view.getByRole("button", {name: "도구 관리"}).tap();
  await page.getByRole("dialog").getByText("스킬 보관함 열기").tap();
  await expect(view.locator(".bots-skills .botset-title")).toHaveText("스킬 보관함");
  await expect(view.locator(".bots-skills")).toContainText("아직 스킬이 없습니다"); await fits(page);
  await openLeft(page); await row(left(page), /휴대폰 봇/).tap(); await closed(page);
  await expect(pane.locator(".botset-title")).toHaveText("휴대폰 봇");
  // 끄고 지운다.
  await pane.locator(".planner-switch", { has: page.getByLabel("봇 켜기") }).tap();
  await pane.getByRole("button", { name: "저장" }).tap();
  await expect(pane.locator(".botset-off")).toHaveText("꺼짐");
  await pane.getByRole("button", { name: "봇 지우기" }).tap(); await confirm(page, "지우기");
  await expect(view.locator(".m-split-main")).toContainText("아직 봇이 없습니다");
  expect(errors).toEqual([]);
});

test("connectors: 계정을 연결해 봇에 주고 허용할 일을 고른 뒤, 이름을 바꾸고 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  const bot = (await api("/api/v1/bots/native", { name: "휴대폰 봇", level: "work", projectPaths: [env.dir] })).bot;
  const grants = async () => (await api(`/api/v1/bots/native/${bot.id}/connectors`)).grants.map((grant: { actions: string[] }) => grant.actions.join(","));
  await openMobile(page); await goApp(page, "설정", "settings");
  const group = appView(page, "settings").locator("#connector-settings"), item = group.locator(".connector-row");
  await openLeft(page); await left(page).getByRole("list", { name: "설정 묶음" }).getByRole("button", { name: /^연결 계정/ }).tap(); await closed(page);
  // OAuth 클라이언트를 등록한다.
  await expect(group).toContainText("OAuth 클라이언트 없음");
  await group.getByRole("button", { name: "클라이언트 등록" }).tap();
  await group.getByLabel("클라이언트 ID", { exact: true }).fill(FAKE_CLIENT.id); await group.getByLabel("클라이언트 보안 비밀").fill(FAKE_CLIENT.secret);
  await fits(page); await shot(page, "connectors-m-app");
  await group.getByRole("button", { name: "저장" }).tap();
  // Gmail 계정을 연결한다. 동의 화면은 새 탭에서 열리고 이 PC의 Relay로 돌아온다.
  google().login = { email: "work@example.test" };
  await group.getByRole("button", { name: "Gmail 연결" }).tap();
  await group.getByLabel("계정에 붙일 이름").fill("업무");
  const opened = page.context().waitForEvent("page");
  await group.getByRole("button", { name: "연결 시작" }).tap();
  const popup = await opened; await expect(popup.locator("body")).toContainText("계정을 연결했습니다"); await popup.close();
  await expect(item).toHaveCount(1); await expect(item).toContainText("work@example.test");
  await fits(page); await shot(page, "connectors-m-settings");
  // Bots의 「계정」 탭에서 이 봇에 허용할 일을 고른다.
  await goApp(page, "Bots", "bots");
  const pane = appView(page, "bots").locator(".botset-pane");
  await showLeft(page); await row(left(page), /휴대폰 봇/).tap(); await closed(page);
  await pane.getByRole("tab", { name: "계정" }).tap();
  await pane.getByRole("checkbox", { name: "업무 조회 허용" }).tap(); await pane.getByRole("checkbox", { name: "업무 초안 작성 허용" }).tap();
  await expect(pane.getByRole("checkbox", { name: "업무 초안 작성 허용" })).toBeChecked();
  await expect.poll(grants).toEqual(["read,draft"]);
  await fits(page); await shot(page, "connectors-m-bot");
  // 「연결 계정 관리」는 설정의 그 묶음을 연다. 이름을 바꾸고 지우면 봇에서도 빠진다.
  await pane.getByRole("button", { name: "연결 계정 관리" }).tap();
  await expect(group).toBeVisible(); await expect(item).toContainText("봇 1개가 씀");
  await group.getByRole("button", { name: "업무 이름 바꾸기" }).tap(); await group.getByLabel("계정 이름").fill("회사"); await group.getByLabel("계정 이름").press("Enter");
  await expect(item.locator("strong")).toHaveText("회사");
  await group.getByRole("button", { name: "회사 지우기" }).tap(); await confirm(page, "지우기");
  await expect(item).toHaveCount(0); expect(await grants()).toEqual([]);
  // 계정이 없으면 등록한 클라이언트도 지울 수 있다.
  await group.getByRole("button", { name: "클라이언트 바꾸기" }).tap(); await group.getByRole("button", { name: "등록 지우기" }).tap();
  await expect(group).toContainText("OAuth 클라이언트 없음"); await fits(page);
  expect(errors).toEqual([]);
});

test("bots-skill: 성격을 지난 판으로 되돌리고, 스킬을 만들어 봇에 배정한다", async ({ page }) => {
  const errors = watchErrors(page);
  const bot = (await api("/api/v1/bots/native", { name: "휴대폰 봇", level: "work", projectPaths: [env.dir] })).bot;
  await api(`/api/v1/bots/native/${bot.id}/soul`, { fixed: "- 한국어로 답합니다.", own: "- 짧게 말합니다." });
  await api(`/api/v1/bots/native/${bot.id}/soul`, { fixed: "- 한국어로 답합니다.", own: "- 길게 설명합니다." });
  await openMobile(page); await goApp(page, "Bots", "bots");
  const view = appView(page, "bots"), pane = view.locator(".botset-pane");
  await view.getByRole("button", { name: "휴대폰 봇 설정" }).tap();
  await pane.getByRole("tab", { name: "성격" }).tap();
  await expect(pane.getByLabel("자율 영역")).toHaveValue("- 길게 설명합니다.");
  // 변경 이력에서 지난 판을 읽고 되돌린다.
  await pane.getByRole("button", { name: "변경 이력" }).tap();
  const history = pane.getByRole("list", { name: "변경 이력" });
  await expect(history.getByRole("button").first()).toContainText("주인");
  await history.getByRole("button").nth(1).tap();
  await expect(pane.locator(".botset-history-text")).toContainText("짧게 말합니다.");
  await shot(page, "bots-history"); await fits(page);
  await pane.getByRole("button", { name: "이 판으로 되돌리기" }).tap(); await confirm(page, "되돌리기");
  await expect(pane.getByLabel("자율 영역")).toHaveValue("- 짧게 말합니다.");
  // 스킬 보관함에서 만들고, 봇의 「스킬」 탭에서 켠다.
  await pane.getByRole("tab", { name: "도구" }).tap();
  await pane.getByRole("button", { name: /기존 스킬 배정 관리/ }).tap();
  await expect(pane).toContainText("아직 스킬이 없습니다");
  await pane.getByRole("button", { name: "스킬 보관함 열기" }).tap();
  await view.getByRole("button", {name: "도구 관리"}).tap();
  await page.getByRole("dialog").getByText("스킬 보관함 열기").tap();
  const shelf = view.locator(".bots-skills");
  await shelf.getByLabel("새 스킬 이름").fill("weekly-report");
  await shelf.getByRole("button", { name: "스킬 만들기" }).tap();
  await expect(shelf.getByLabel("weekly-report 지침")).toHaveValue(/name: weekly-report/);
  await shot(page, "bots-skill"); await fits(page);
  await openLeft(page); await row(left(page), /휴대폰 봇/).tap(); await closed(page);
  await pane.getByRole("tab", { name: "도구" }).tap();
  await pane.getByRole("button", { name: /기존 스킬 배정 관리/ }).tap();
  await pane.locator('[data-skill="weekly-report"] .planner-switch').tap();
  await expect(pane.locator('[data-skill="weekly-report"]')).toHaveAttribute("data-placed", "true");
  await expect.poll(async () => (await api("/api/v1/bots/native")).items[0].skills).toEqual(["weekly-report"]);
  await shot(page, "bots-skills"); await fits(page);
  // 보관함에서 지우면 배정에서도 빠진다.
  await openLeft(page); await row(left(page), /Inventory/).tap(); await closed(page);
  await view.getByRole("button", {name: "도구 관리"}).tap();
  await page.getByRole("dialog").getByText("스킬 보관함 열기").tap();
  await shelf.getByRole("button", { name: "weekly-report 지우기" }).tap(); await confirm(page, "지우기");
  await expect.poll(async () => (await api("/api/v1/bots/native")).items[0].skills ?? []).toEqual([]);
  expect(errors).toEqual([]);
});

test("bots-materials: 봇에게서 폴더와 Task를 제외하고, 고치기를 끄고, 모든 봇의 정함으로 바꿔 본다", async ({ page }) => {
  const errors = watchErrors(page), now = Date.now();
  const bot = (await api("/api/v1/bots/native", { name: "휴대폰 봇", level: "work", projectPaths: [env.dir] })).bot;
  await api("/api/v1/notes", { upserts: [{ id: "folder_hr", kind: "folder", parentId: null, name: "인사", position: null, createdAt: now, updatedAt: now },
    { id: "note_pay", kind: "note", parentId: "folder_hr", title: "연봉 협상", body: "비공개", position: null, createdAt: now, updatedAt: now }], deletes: [] });
  await api("/api/v1/tasks", { upserts: [{ id: "task_pay", title: "급여 정리", project: "인사", memo: "", provider: null, status: "todo", board: false, position: null, notes: [], design: null, blueprint: null, log: [], createdAt: now, updatedAt: now, completedAt: null }], deletes: [] });
  const access = () => api(`/api/v1/bots/native/${bot.id}/access`);
  await openMobile(page); await goApp(page, "Bots", "bots");
  const view = appView(page, "bots"), pane = view.locator(".botset-pane"), picker = page.locator(".planner-picker"), list = pane.getByRole("list", { name: "제외한 자료" });
  await view.getByRole("button", { name: "휴대폰 봇 설정" }).tap();
  await pane.getByRole("tab", { name: "자료" }).tap();
  await expect(pane).toContainText("제외한 자료가 없습니다");
  await pane.getByRole("button", { name: "자료 제외" }).tap();
  await picker.getByRole("option", { name: /인사/ }).tap();
  await expect(picker.getByRole("option", { name: /인사/ })).toBeDisabled();
  // 제외한 폴더 안의 메모는 이미 제외된 것으로 보인다.
  await picker.getByRole("radio", { name: "메모" }).tap();
  await expect(picker.getByRole("option", { name: /연봉 협상/ })).toContainText("제외한 폴더 안에 있음");
  await picker.getByRole("radio", { name: "Task" }).tap();
  await picker.getByRole("option", { name: /급여 정리/ }).tap();
  await expect(picker.getByRole("option", { name: /급여 정리/ })).toBeDisabled();
  await shot(page, "bots-materials-pick"); await fits(page);
  await picker.getByRole("button", { name: "닫기" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await pane.locator('[data-right="edit"] .planner-switch').tap();
  await expect.poll(async () => (await access()).bot).toEqual({ excluded: [{ kind: "folder", id: "folder_hr" }, { kind: "task", id: "task_pay" }], edit: false, remove: true });
  await shot(page, "bots-materials"); await fits(page);
  // 모든 봇의 정함은 봇마다의 화면에 함께 보이고, 거기서는 풀 수 없다.
  await pane.getByRole("button", { name: "급여 정리 다시 보이기" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await pane.getByRole("radio", { name: "모든 봇" }).tap();
  await pane.locator('[data-right="remove"] .planner-switch').tap();
  await expect.poll(async () => (await access()).all.remove).toBe(false);
  await pane.getByRole("radio", { name: "이 봇만" }).tap();
  await expect(pane.getByRole("switch", { name: "있는 자료 지우기" })).toBeDisabled();
  await expect(pane).toContainText("모든 봇에서 꺼 두었습니다");
  expect(errors).toEqual([]);
});

test("bots-memory: 기억의 범위를 골라 읽고, 봇의 기억을 프로젝트로 넘긴다", async ({ page }) => {
  const errors = watchErrors(page);
  const bot = (await api("/api/v1/bots/native", { name: "휴대폰 봇", level: "work", projectPaths: [env.dir] })).bot;
  await api(`/api/v1/bots/native/${bot.id}/memory`, { name: "빌드.md", text: "빌드는 npm run build" });
  await openMobile(page); await goApp(page, "Bots", "bots");
  const view = appView(page, "bots"), pane = view.locator(".botset-pane");
  await view.getByRole("button", { name: "휴대폰 봇 설정" }).tap();
  await pane.getByRole("tab", { name: "기억" }).tap();
  await expect(pane.getByLabel("빌드.md 내용")).toHaveValue("빌드는 npm run build");
  await pane.getByRole("button", { name: "빌드.md 다른 범위로 넘기기" }).tap();
  await pane.getByRole("combobox", { name: "넘길 범위" }).tap();
  await page.getByRole("option", { name: /프로젝트/ }).tap();
  await shot(page, "bots-memory-move"); await fits(page);
  await pane.getByRole("button", { name: "넘기기", exact: true }).tap();
  await expect(pane.locator(".botset-memory-moved")).toContainText("프로젝트");
  await pane.getByRole("combobox", { name: "기억의 범위" }).tap();
  await page.getByRole("option", { name: /프로젝트/ }).tap();
  await expect(pane.getByLabel("빌드.md 내용")).toHaveValue("빌드는 npm run build");
  await shot(page, "bots-memory-project"); await fits(page);
  expect(errors).toEqual([]);
});

type RoomBot = { id: string; name: string };
type RoomState = { room: { id: string; name: string; state: string }; agendas: Array<{ number: number; state: string; result: string | null }>; messages: Array<{ role: string; botName?: string; state?: string }> };
const roomBot = async (name: string): Promise<RoomBot> => (await api("/api/v1/bots/native", { name, level: "work", projectPaths: [env.dir] })).bot;
const roomOf = (id: string) => api<RoomState>(`/api/v1/chats/rooms/${id}`);
/** 봇이 저장소에 등록될 때까지 기다렸다가 방을 만든다. */
async function makeRoom(page: Page, name: string, host: RoomBot, bots: RoomBot[]) {
  const id = `room_${crypto.randomUUID()}`;
  for (const deadline = Date.now() + 20_000; ; ) {
    try { return (await api<RoomState>("/api/v1/chats/rooms", { id, name, spaceId: null, hostBotId: host.id, bots: bots.map((bot) => bot.id) })).room; }
    catch (error) { if (Date.now() > deadline) throw error; await page.waitForTimeout(200); }
  }
}
/** 방의 봇이 모두 답을 끝낼 때까지 기다린다. */
async function roomSettled(page: Page, id: string) {
  for (const deadline = Date.now() + 25_000; ; ) {
    const detail = await roomOf(id);
    if (detail.room.state !== "working") return detail;
    if (Date.now() > deadline) throw new Error("답이 끝나지 않았습니다");
    await page.waitForTimeout(80);
  }
}

test("messenger: 대화방을 만들어 매니저에게 말하고, 받을 봇을 고르고, 주제를 끝내고, 왼쪽 패널에서 방을 오간다", async ({ page }) => {
  const errors = watchErrors(page);
  const lead = await roomBot("기획 봇"), dev = await roomBot("개발 봇");
  await makeRoom(page, "주간 회의", lead, [dev]);
  await openMobile(page); await goApp(page, "Messenger", "messenger");
  const view = appView(page, "messenger"), main = view.locator(".m-split-main");
  // 방을 고르지 않았으면 본문이 대화방 목록이다.
  const list = main.getByRole("complementary", { name: "대화방 목록" });
  await expect(list.locator(".msgr-room")).toHaveText([/주간 회의/]);
  await shot(page, "messenger-list"); await fits(page);

  // 새 대화방: 이름, 매니저, 참여 봇.
  await list.getByRole("button", { name: "새 대화방" }).tap();
  const form = page.locator('.msgr-room-dialog[data-state="open"]');
  await form.getByLabel("대화방 이름").fill("결제 검토");
  await choose(page, form.getByRole("combobox", { name: "매니저" }), /기획 봇/);
  await form.getByRole("checkbox", { name: "개발 봇" }).tap();
  await shot(page, "messenger-new"); await fits(page);
  await form.getByRole("button", { name: "대화방 만들기" }).tap();
  await expect(form).toHaveCount(0);
  await expect(view.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇"]);
  const room = (await api<{ items: Array<{ id: string; name: string }> }>("/api/v1/chats/rooms")).items.find((item) => item.name === "결제 검토")!;
  await shot(page, "messenger-room"); await fits(page);

  // 첫 말은 대기 중인 봇들이 받고, 안건이 열린다.
  const input = view.getByLabel("방에 보낼 말"), send = view.getByRole("button", { name: "보내기", exact: true }), replies = view.locator('.chat-msg[data-role="assistant"]');
  await input.fill("결제 흐름을 정리해 줘"); await send.tap();
  await expect(replies).toHaveCount(2);
  await roomSettled(page, room.id);
  await expect(replies.first().locator(".chat-msg-name")).toHaveText("기획 봇");
  await expect(view.locator(".msgr-agenda")).toContainText("주제 #1");

  // 받을 봇을 골라 보낸다.
  await view.locator(".msgr-to").tap();
  const menu = page.locator(".chat-bot-menu");
  await expect(menu).toContainText("이 말을 받을 봇");
  await menu.getByRole("checkbox", { name: /개발 봇/ }).tap();
  await shot(page, "messenger-to"); await fits(page);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await input.fill("구현 범위는?"); await send.tap();
  await expect(replies).toHaveCount(3);
  await roomSettled(page, room.id);
  await expect(replies.nth(2).locator(".chat-msg-name")).toHaveText("개발 봇");
  await shot(page, "messenger-talk"); await fits(page);

  // 안건 종료: 결과가 대화에 남는다.
  await view.getByRole("button", { name: "주제 종료" }).tap();
  const closing = page.locator('.msgr-dialog[data-state="open"]');
  await closing.getByLabel(/결과/).fill("카드 결제부터 구현한다");
  await closing.getByRole("button", { name: "주제 종료" }).tap();
  await expect(closing).toHaveCount(0);
  await expect(view.locator('.msgr-notice[data-kind="agenda-closed"] .msgr-notice-result')).toHaveText("카드 결제부터 구현한다");
  await expect(view.locator(".msgr-agenda")).toContainText("열린 주제가 없습니다");
  expect((await roomOf(room.id)).agendas).toMatchObject([{ number: 1, state: "done", result: "카드 결제부터 구현한다" }]);
  await shot(page, "messenger-closed"); await fits(page);

  // 왼쪽 패널에서 다른 방으로 간다. 고르면 패널이 닫힌다.
  await openLeft(page);
  await expect(left(page).locator(".msgr-room")).toHaveText([/결제 검토/, /주간 회의/]);
  await shot(page, "messenger-left");
  await left(page).locator(".msgr-room", { hasText: "주간 회의" }).tap(); await closed(page);
  await expect(view.locator(".msgr-welcome")).toContainText("첫 메시지는 대기 중인 봇들이 받습니다");

  // 안건 띠의 톱니로 설정을 열어 이름을 바꾸고 방을 지운다.
  await view.getByRole("button", { name: "대화방 설정" }).tap();
  await expect(form.getByLabel("대화방 이름")).toHaveValue("주간 회의");
  await form.getByLabel("대화방 이름").fill("월간 회의");
  await form.getByRole("button", { name: "저장" }).tap();
  await expect(form).toHaveCount(0);
  await expect.poll(async () => (await api<{ items: Array<{ name: string }> }>("/api/v1/chats/rooms")).items.map((item) => item.name).sort()).toEqual(["결제 검토", "월간 회의"]);
  await view.getByRole("button", { name: "대화방 설정" }).tap();
  await form.getByRole("button", { name: "대화방 지우기" }).tap(); await confirm(page, "지우기");
  await expect(main.getByRole("complementary", { name: "대화방 목록" }).locator(".msgr-room")).toHaveText([/결제 검토/]);
  await fits(page);
  expect(errors).toEqual([]);
});

test("messenger-stop: 오래 걸리는 답을 그 답의 단추로 멈춘다", async ({ page }) => {
  const errors = watchErrors(page);
  const lead = await roomBot("기획 봇"), dev = await roomBot("개발 봇");
  const room = await makeRoom(page, "빠른 방", lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  await openMobile(page); await goApp(page, "Messenger", "messenger");
  const view = appView(page, "messenger"), replies = view.locator('.chat-msg[data-role="assistant"]');
  await expect(view.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇"]);
  await view.getByLabel("방에 보낼 말").fill("기획봇 #slow 오래 걸리는 일");
  await view.getByRole("button", { name: "보내기", exact: true }).tap();
  await expect(replies.first()).toHaveAttribute("data-state", "working");
  await expect(view.locator(".msgr-member[data-busy]")).toHaveText("기획 봇");
  const thinking = replies.first().locator(".chat-activity-toggle");
  await expect(thinking).toHaveText("생각 중...");
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await expect(replies.first().locator(".chat-steps, .chat-pending-note")).toHaveCount(0);
  await shot(page, "messenger-working"); await fits(page);
  await replies.first().getByRole("button", { name: "멈추기" }).tap();
  await expect(replies.first()).toHaveAttribute("data-state", "failed");
  expect((await roomSettled(page, room.id)).room.state).toBe("idle");
  await fits(page);
  expect(errors).toEqual([]);
});

test("messenger-plans: 대화방 예약을 만들어 지금 돌리면 방에 예약이 시킨 말과 답이 남는다", async ({ page }) => {
  const errors = watchErrors(page);
  const lead = await roomBot("기획 봇"), dev = await roomBot("개발 봇");
  const room = await makeRoom(page, "운영 점검", lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  await openMobile(page); await goApp(page, "Messenger", "messenger");
  const view = appView(page, "messenger");
  await expect(view.locator(".msgr-member")).toHaveText(["기획 봇", "개발 봇"]);
  await view.locator(".msgr-bar").getByRole("button", { name: "대화방 예약" }).tap();
  const plans = page.locator(".msgr-schedules");
  await expect(plans).toContainText("아직 예약이 없습니다");
  await shot(page, "messenger-plans-empty"); await fits(page);
  await plans.getByRole("button", { name: "새 예약" }).tap();
  await plans.getByLabel("시킬 말").fill("밤사이 실패한 결제를 정리해 줘");
  await plans.getByLabel("이름").fill("아침 점검");
  await shot(page, "messenger-plans-form"); await fits(page);
  await plans.getByRole("button", { name: "예약 만들기" }).tap();
  const plan = plans.locator(".botset-schedule");
  await expect(plan).toContainText("매니저 기획 봇에게");
  await shot(page, "messenger-plans-list"); await fits(page);
  // 시각 대신 일이 생기면 돌게 고친다.
  await plan.getByRole("button", { name: "고치기" }).tap();
  await plans.getByRole("radio", { name: "일이 생기면" }).tap();
  await plans.getByRole("button", { name: "진행 중" }).tap();
  await expect(plans.locator(".botset-when-next")).toContainText("Task가 진행 중·검토 칸으로 오면");
  await shot(page, "messenger-plans-event"); await fits(page);
  await choose(page, plans.getByRole("combobox", { name: "어떤 일" }), "주제가 열리거나 끝나면");
  await expect(plans.locator(".botset-when-next")).toContainText("주제가 끝나면"); await fits(page);
  await plans.getByRole("button", { name: "저장" }).tap();
  await expect(plan).toContainText("기다리는 중");
  await plan.getByRole("button", { name: "지금 실행" }).tap();
  await plans.getByRole("button", { name: "닫기" }).tap();
  await expect(plans).toHaveCount(0);
  const ordered = view.locator('.msgr-call[data-kind="schedule"]');
  await expect(ordered.getByRole("button")).toHaveAttribute("aria-expanded", "false", { timeout: 20_000 });
  await expect(ordered.locator(".msgr-call-text")).toHaveCount(0);
  await ordered.getByRole("button").tap();
  await expect(ordered.locator(".msgr-call-text")).toHaveText("밤사이 실패한 결제를 정리해 줘", { timeout: 20_000 });
  await expect(view.locator('.chat-msg[data-role="assistant"]')).toHaveCount(1, { timeout: 20_000 });
  expect((await roomSettled(page, room.id)).room.state).toBe("idle");
  await ordered.scrollIntoViewIfNeeded();
  await shot(page, "messenger-plans-ran"); await fits(page);
  expect(errors).toEqual([]);
});

test("messenger-rules: 공통 지침과 결정사항을 적고 뺀다", async ({ page }) => {
  const errors = watchErrors(page);
  const lead = await roomBot("기획 봇"), dev = await roomBot("개발 봇");
  const room = await makeRoom(page, "운영 점검", lead, [dev]);
  await page.addInitScript((id) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room: id })), room.id);
  await openMobile(page); await goApp(page, "Messenger", "messenger");
  const view = appView(page, "messenger"), dialog = page.locator(".msgr-rules");
  await view.locator(".msgr-bar").getByRole("button", { name: "공통 지침·결정사항" }).tap();
  await dialog.getByRole("button", { name: "공통 지침 적기" }).tap();
  await dialog.getByLabel("새 공통 지침").fill("답은 한국어로 합니다");
  await shot(page, "messenger-rules-form"); await fits(page);
  await dialog.getByRole("button", { name: "저장" }).tap();
  await dialog.getByRole("button", { name: "결정사항 적기" }).tap();
  await dialog.getByLabel("새 결정사항").fill("결제 재시도는 세 번까지만 합니다");
  await dialog.getByRole("button", { name: "저장" }).tap();
  await expect(dialog.locator(".msgr-rule")).toHaveCount(2);
  await shot(page, "messenger-rules-list"); await fits(page);
  await dialog.locator('[data-kind="decision"]').getByRole("button", { name: "빼기" }).tap(); await confirm(page, "빼기");
  await expect(dialog.locator(".msgr-rule")).toHaveCount(1);
  await dialog.getByRole("button", { name: "닫기" }).tap();
  await expect(view.locator('.msgr-notice[data-kind="rule"]')).toHaveCount(3);
  await shot(page, "messenger-rules-notices"); await fits(page);
  expect(errors).toEqual([]);
});

test("messenger-links: 태스크·일정·메모의 오른쪽 패널에서 관련 주제와 담당 봇을 보고, 주제에 잇고 푼다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  const lead = await roomBot("기획 봇"), dev = await roomBot("개발 봇");
  const room = await makeRoom(page, "운영 점검", lead, [dev]);
  await api(`/api/v1/chats/rooms/${room.id}/agendas`, { title: "패널 전환 다듬기" });
  const links = async () => (await api<{ items: Array<{ link: { kind: string; id: string; bot?: { name: string } } }> }>("/api/v1/chats/rooms/links")).items.map(({ link }) => [link.kind, link.id, link.bot?.name ?? null]);
  const field = right(page).locator(".agenda-links").filter({ visible: true }), picker = page.locator('.planner-picker[data-state="open"]');
  await openMobile(page); await goApp(page, "태스크", "tasks");
  await appView(page, "tasks").locator('.m-task[data-id="t-flow"] .m-task-open').tap();
  await field.getByRole("button", { name: "주제에 잇기" }).tap();
  // 방이 하나뿐이면 바로 그 방의 안건부터 보인다.
  await expect(picker.getByRole("option", { name: /패널 전환 다듬기/ })).toBeVisible();
  // 고르기 창의 목록도 listbox라, 드롭다운은 고른 값이 단추에 보이는 것으로 닫힘을 확인한다.
  await picker.getByRole("combobox", { name: "담당 봇" }).tap();
  await page.getByRole("option", { name: "개발 봇" }).tap();
  await expect(picker.getByRole("combobox", { name: "담당 봇" })).toContainText("개발 봇");
  await shot(page, "links-pick"); await fits(page);
  await picker.getByRole("option", { name: /패널 전환 다듬기/ }).tap();
  await expect(field.locator(".agenda-link")).toContainText("#1 패널 전환 다듬기");
  await field.scrollIntoViewIfNeeded(); await shot(page, "links-task"); await fits(page);
  expect(await links()).toEqual([["task", "t-flow", "개발 봇"]]);
  await right(page).getByRole("button", { name: "패널 닫기" }).tap(); await closed(page);
  await expect(appView(page, "tasks").locator('.m-task[data-id="t-flow"]')).toContainText("담당 개발 봇");

  await goApp(page, "업무", "board");
  await appView(page, "board").getByRole("tab", { name: /할 일/ }).tap();
  await expect(appView(page, "board").locator('.m-board-card[data-id="t-flow"] .agenda-mark')).toHaveText("개발 봇");
  await shot(page, "links-board"); await fits(page);

  await goApp(page, "일정", "calendar");
  await appView(page, "calendar").getByText("화면 검토").first().tap();
  await field.getByRole("button", { name: "주제에 잇기" }).tap();
  await picker.getByRole("option", { name: /패널 전환 다듬기/ }).tap();
  await expect(field.locator(".agenda-link")).toHaveCount(1);
  await choose(page, field.getByRole("combobox", { name: /담당 봇/ }), "기획 봇");
  await expect.poll(links).toEqual([["task", "t-flow", "개발 봇"], ["event", "e-review", "기획 봇"]]);
  await shot(page, "links-event"); await fits(page);
  await field.getByRole("button", { name: /에서 빼기$/ }).tap();
  await expect(field.locator(".agenda-link")).toHaveCount(0);
  await right(page).getByRole("button", { name: "패널 닫기" }).tap(); await closed(page);

  await goApp(page, "메모", "notes");
  await appView(page, "notes").getByText("주간 회의").first().tap();
  await openRight(page);
  await field.getByRole("button", { name: "주제에 잇기" }).tap();
  await picker.getByRole("option", { name: /패널 전환 다듬기/ }).tap();
  await expect(field.locator(".agenda-link")).toContainText("운영 점검");
  await shot(page, "links-note"); await fits(page);
  expect(await links()).toEqual([["task", "t-flow", "개발 봇"], ["note", "n-weekly", null]]);
  // 줄을 누르면 그 대화방이 열린다.
  await field.locator(".agenda-link-open").tap();
  await expect(appView(page, "messenger").locator(".msgr-agenda")).toContainText("패널 전환 다듬기");
  await shot(page, "links-room"); await fits(page);
  expect(errors).toEqual([]);
});
