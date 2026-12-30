import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, finished, useFakeAgents } from "./chat-helpers";
import { appView, dateKey, goApp, left, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, watchErrors } from "./mobile-helpers";
import { grantClipboard, shot } from "./web-helpers";

/* 모바일 화면에서 앱마다 하는 일. 데스크톱과 같은 저장소와 API를 쓰므로, 손가락으로 한 일이 서버에 똑같이 남는지를 본다.
   시험 이름의 머리말(chat:·notes: …)은 기능 대응표(tests/mobile-parity.ts)의 시험 ID다. */

useFakeAgents({ grok: true });
test.use(phone());

type Task = { id: string; title: string; status: string; board: boolean; project: string; memo: string; notes: string[]; provider: string | null };
type CalendarItem = { id: string; title: string; start: string; end: string; allDay: boolean; memo: string; attachments: Array<{ kind: string; id: string }> };
const tasks = async () => (await api<{ items: Task[] }>("/api/v1/tasks")).items;
const task = async (id: string) => (await tasks()).find((item) => item.id === id);
const events = async () => (await api<{ items: CalendarItem[] }>("/api/v1/events")).items;
const note = async (id: string) => (await api<{ items: Array<{ id: string; title?: string; name?: string; body?: string; parentId: string | null }> }>("/api/v1/notes")).items.find((item) => item.id === id);
const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const menu = (page: Page, name: string | RegExp) => page.getByRole("menuitem", { name }).or(page.getByRole("menuitemradio", { name }));

test("chat: 봇과 새 대화를 시작해 보내고, 이름을 바꾸고 고정하고 지운다", async ({ page }) => {
  const errors = watchErrors(page);
  const { id } = await seedChat(page, ["먼저 나눈 대화"]);
  await openMobile(page);
  const chat = appView(page, "chat");
  await openLeft(page);
  await left(page).getByRole("tab", { name: "봇 목록" }).tap();
  await left(page).getByRole("button", { name: "Relay와 새 채팅" }).tap(); await closed(page);
  const input = chat.getByLabel("보낼 말");
  await input.tap(); await input.fill("`npm test`를 **돌려** 줘");
  await expect(input.locator(".cf-code")).toHaveText("npm test");
  await chat.getByRole("button", { name: "보내기" }).tap();
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(1);
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("npm test", { timeout: 20_000 });
  // 보내면서 새 대화가 저장된 대화로 바뀌어도 뒤로 갈 자리는 늘지 않는다.
  await openRight(page);
  await right(page).getByRole("button", { name: "이름 바꾸기" }).tap();
  await right(page).getByLabel("채팅 이름").fill("시험 돌리기"); await right(page).getByRole("button", { name: "저장" }).tap();
  await expect(page.locator(".m-title h1")).toHaveText("시험 돌리기");
  await page.keyboard.press("Escape"); await closed(page);
  await chat.locator('.chat-msg[data-role="assistant"]').last().getByRole("button", { name: /고정/ }).tap();
  await openRight(page);
  await expect(right(page).getByRole("region", { name: "고정한 말" }).getByRole("button")).toHaveCount(1);
  await right(page).getByRole("button", { name: "대화 지우기" }).tap();
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).tap();
  await expect.poll(async () => (await api<{ items: Array<{ id: string }> }>("/api/v1/chats")).items.map((item) => item.id)).toEqual([id]);
  await page.keyboard.press("Escape");
  await openLeft(page);
  await left(page).getByRole("tab", { name: "최근 대화" }).tap();
  await left(page).getByLabel("대화 검색").fill("먼저");
  await left(page).getByRole("button", { name: /먼저 나눈 대화/ }).tap(); await closed(page);
  await expect(chat.locator(".chat-msg")).toHaveCount(2);
  expect(errors).toEqual([]);
});

test("chat-new: 목록을 탭별로 검색하고 스페이스나 봇을 확정한 뒤에만 새 대화를 연다", async ({ page }) => {
  const errors = watchErrors(page);
  const { botId } = await seedChat(page, ["화면 구성 검토"]);
  await api("/api/v1/chats/spaces", { name: "모바일 작업", bots: [botId] });
  await api("/api/v1/chats/spaces", { name: "주간 회의", bots: [] });
  await openMobile(page); await openLeft(page);
  const side = left(page), chat = appView(page, "chat");
  const tabs = side.getByRole("tab");
  const trigger = side.getByRole("button", { name: "새 대화", exact: true });
  await expect(tabs).toHaveText(["최근 대화", "스페이스", "봇 목록"]);
  await expect(side.getByRole("list", { name: "최근 대화" })).toContainText("화면 구성 검토");
  const bar = side.getByRole("tablist", { name: "채팅 보기" });
  await expect(bar).toHaveCSS("box-shadow", "none");
  await expect(bar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const field = side.locator(".m-search");
  const icon = field.locator("svg");
  await icon.tap();
  await expect(side.getByLabel("대화 검색")).toBeFocused();
  await shot(page, "chat-recent");
  await side.getByLabel("대화 검색").fill("다른 대화");
  await expect(side).toContainText("찾는 대화가 없습니다.");
  await side.getByRole("button", { name: "검색어 지우기" }).tap();
  await expect(side.getByRole("list", { name: "최근 대화" })).toBeVisible();
  await side.getByLabel("대화 검색").fill("검토");
  await side.getByRole("tab", { name: "스페이스" }).tap();
  await expect(side.getByLabel("스페이스 검색")).toHaveValue("");
  await side.getByLabel("스페이스 검색").fill("모바일");
  await expect(side.getByRole("listitem")).toHaveCount(1);
  await expect(side.getByRole("listitem")).toContainText("모바일 작업");
  await shot(page, "chat-space-search");
  await side.getByRole("tab", { name: "봇 목록" }).tap();
  await page.setViewportSize({ width: 320, height: 640 });
  const [row, add, search, glass] = await Promise.all([bar, trigger, field, icon].map(async (item) => (await item.boundingBox())!));
  expect(row!.y).toBeCloseTo(add!.y, 0);
  expect(row!.x + row!.width).toBeLessThan(add!.x);
  expect(search!.y).toBeGreaterThan(add!.y + add!.height);
  expect(search!.x).toBeCloseTo(row!.x, 0);
  expect(search!.x + search!.width).toBeCloseTo(add!.x + add!.width, 0);
  expect(glass!.x).toBeGreaterThan(search!.x + search!.width * .8);
  expect(await tabs.evaluateAll((buttons) => buttons.every((b) => b.scrollWidth <= b.clientWidth && b.clientHeight >= 44 && b.offsetTop === buttons[0]!.offsetTop))).toBe(true);
  await shot(page, "chat-tabs-narrow");
  await side.getByLabel("봇 검색").fill("없음");
  await expect(side).toContainText("찾는 봇이 없습니다.");
  await side.getByLabel("봇 검색").fill("relay");
  await expect(side.getByRole("button", { name: "Relay와 새 채팅" })).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "새 대화", exact: true });
  const start = dialog.getByRole("button", { name: "새 대화", exact: true });
  // 취소하면 이전 목록과 검색어가 남는다.
  const relay = dialog.getByRole("radio", { name: /^Relay / });
  await trigger.tap(); await expect(start).toBeDisabled();
  await relay.tap();
  await expect(start).toBeEnabled(); await page.goBack();
  await expect(dialog).toHaveCount(0); await expect(side.getByLabel("봇 검색")).toHaveValue("relay");
  await trigger.tap(); await expect(start).toBeDisabled();
  await relay.tap();
  await dialog.getByRole("tab", { name: "스페이스" }).tap();
  await expect(start).toBeDisabled();
  await dialog.getByRole("radio", { name: /모바일 작업/ }).tap();
  await expect(start).toBeInViewport();
  await shot(page, "chat-space-selected");
  await start.tap(); await closed(page); await expect(dialog).toHaveCount(0);
  await expect(chat.locator(".chat-welcome")).toContainText("모바일 작업에서 무엇을 할까요?");
  await expect(chat.getByLabel("보낼 말")).toBeVisible();
  await shot(page, "chat-space-draft");

  await page.setViewportSize({ width: 390, height: 844 });
  await openLeft(page); await trigger.tap();
  await dialog.getByRole("tab", { name: "봇", exact: true }).tap();
  await relay.tap();
  await shot(page, "chat-bot-selected");
  await start.tap(); await closed(page); await expect(dialog).toHaveCount(0);
  await expect(chat.locator(".chat-welcome")).toContainText("Relay에게 무엇을 맡길까요?");
  await expect(chat.getByLabel("보낼 말")).toBeVisible();
  await shot(page, "chat-bot-draft");
  expect((await api("/api/v1/chats")).items).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("chat-single: 봇이 하나여도 선택 창에서 확인하고 빈 스페이스 목록에서 돌아온다", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("relay-theme", "light"));
  await seedChat(page, ["모바일 화면 검토"]);
  const bots = await api("/api/v1/chats/bots");
  await page.route((url) => url.pathname === "/api/v1/chats/bots", (route) => route.fulfill({ json: {
    ...bots, items: bots.items.filter((item: { adapterId: string }) => item.adapterId === "native"),
  } }));
  await openMobile(page); await openLeft(page);
  await expect(left(page).getByRole("list", { name: "최근 대화" })).toBeVisible();
  await shot(page, "chat-recent-light");
  await left(page).getByRole("button", { name: "새 대화", exact: true }).tap();
  const dialog = page.getByRole("dialog", { name: "새 대화", exact: true });
  const start = dialog.getByRole("button", { name: "새 대화", exact: true });
  await expect(dialog.getByRole("radio")).toHaveCount(1);
  await expect(start).toBeDisabled();
  await dialog.getByRole("tab", { name: "스페이스" }).tap();
  await expect(dialog).toContainText("아직 스페이스가 없습니다.");
  await dialog.getByRole("tab", { name: "봇" }).tap();
  await dialog.getByText(/^Relay/).tap();
  await expect(start).toBeEnabled();
  await shot(page, "chat-single-light");
  await dialog.getByRole("button", { name: "새 대화 닫기" }).tap();
  await expect(left(page).getByRole("tab", { name: "최근 대화" })).toHaveAttribute("aria-selected", "true");
});

test("chat-queue: 실시간 입력이 없는 Grok은 대기열로 보낸다", async ({ page }) => {
  const { id } = await seedChat(page, ["준비"], undefined, "grok");
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  await input.fill("확인 #later");
  await chat.getByRole("button", { name: "보내기" }).tap();
  await expect(chat.locator(".chat-pending")).toBeVisible();
  await input.fill("테스트 결과도 알려 줘");
  await chat.getByRole("button", { name: "대기열에 보내기" }).tap();
  await expect(chat.locator(".chat-send-state")).toContainText("전송 대기");
  await openMobile(page);
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("그록이 받은 말: 테스트 결과도 알려 줘", { timeout: 25_000 });
  await expect(chat.locator(".chat-send-state")).toHaveCount(0);
});

test("chat-steer: Codex 작업 도중에 같은 차례로 질문하고 화면을 다시 열어 답을 확인한다", async ({ page }) => {
  const errors = watchErrors(page);
  const { id } = await seedChat(page, ["준비"], undefined, "codex");
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  await input.fill("변경 사항을 확인해 줘 #later");
  await chat.getByRole("button", { name: "보내기" }).tap();
  const note = chat.locator(".chat-pending .chat-step-note"), group = chat.locator(".chat-pending .chat-tool-group");
  await expect(note).toContainText("살펴보겠습니다.");
  await expect(group.locator("summary")).toBeVisible();
  await expect(group.locator(".chat-tool")).toBeHidden();
  await input.fill("테스트 결과도 알려 줘");
  await chat.getByRole("button", { name: "말 더하기" }).tap();
  await expect(chat.locator('.chat-msg[data-role="user"]').last()).toContainText("테스트 결과도 알려 줘");
  await shot(page, "working-steer");
  await expect(chat.locator(".chat-pending")).toHaveCount(1);
  const before = chat.locator(".chat-before-steer");
  await expect(before.locator(".chat-step-note")).toContainText("살펴보겠습니다.");
  await expect(before.locator(".chat-steps")).toHaveCSS("border-left-width", "0px");
  await expect(before.locator(".chat-tool")).toBeHidden();
  await before.locator("summary").tap();
  await expect(before.locator(".chat-tool")).toBeVisible();
  await expect(before.locator(".chat-step-note")).toBeVisible();
  await openMobile(page);
  await expect(chat.locator('.chat-before-steer + [data-role="user"]')).toContainText("테스트 결과도 알려 줘");
  await expect(chat.locator('.chat-msg[data-role="user"]').last()).toContainText("테스트 결과도 알려 줘");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("테스트 결과도 알려 줘", { timeout: 25_000 });
  await expect(before.locator(".chat-step-note")).toBeVisible();
  await expect(chat.locator(".chat-activity-toggle")).toHaveCount(0);
  await expect(chat.locator(".chat-send-state")).toHaveCount(0);
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test("chat-work: 답하는 중에 멈추고 말을 잇고, 파일과 메모를 붙여 보내고, 320~430px에서 넘치지 않는다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  const { id } = await seedChat(page, ["아주긴낱말하나와주소 https://example.com/" + "a".repeat(90) + "\n\n| 화면 | 왼쪽 | 오른쪽 | 상태 | 담당 |\n|---|---|---|---|---|\n| 채팅 화면 | 최근 대화 목록 | 대화 정보와 연결 | 검토 중인 상태 | 아직 없음 |\n\n```ts\nconst width = Math.min(window.innerWidth * 0.86, 360); // " + "긴 줄 ".repeat(20) + "\n```"]);
  await page.addInitScript((thread) => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  await expect(chat.locator(".chat-msg")).toHaveCount(2);
  // 답하는 중: 말을 더 적을 수 있고, 멈추면 그 대화가 끝난 상태가 된다.
  await input.tap(); await input.fill("기다려 줘 #slow"); await chat.getByRole("button", { name: "보내기" }).tap();
  const stop = chat.getByRole("button", { name: "답 멈추기" });
  await expect(stop).toBeVisible();
  await input.fill("이어서 볼 것을 적어 둔다");
  await expect(chat.getByRole("button", { name: "말 더하기" })).toBeVisible();
  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => chat.locator(".chat-tools").evaluate((tools) => { const box = tools.getBoundingClientRect(); return Array.from(tools.querySelectorAll("button"), (item) => item.getBoundingClientRect()).filter((item) => item.width > 0).every((item) => item.left >= box.left - 1 && item.right <= box.right + 1); })).toBe(true);
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    // 글과 표와 코드는 저마다 제 칸 안에서 구르거나 줄을 바꾼다.
    expect(await chat.locator(".chat-scroll").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ["첨부", "말 더하기", "답 멈추기"]) await expect(chat.getByRole("button", { name })).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await stop.tap(); await finished(page, id);
  await expect(stop).toHaveCount(0);
  // 적던 글은 멈춘 뒤에도 그대로이고, 파일과 메모를 붙여 함께 보낸다.
  await expect(input).toHaveText("이어서 볼 것을 적어 둔다");
  await chat.locator('input[type="file"]').setInputFiles({ name: "측정.csv", mimeType: "text/csv", buffer: Buffer.from("화면,폭\n채팅,390") });
  const chips = chat.locator(".chat-composer .chat-chip:not([data-kind=pending])");
  await expect(chips).toHaveCount(1);
  await chat.getByRole("button", { name: "첨부", exact: true }).tap();
  const picker = page.locator(".chat-attach");
  await picker.getByRole("menuitem", { name: /Relay 메모/ }).tap();
  await picker.getByLabel("메모 찾기").fill("검토 기준"); await picker.getByRole("option", { name: "검토 기준" }).tap();
  await picker.getByRole("button", { name: "완료" }).tap(); await expect(picker).toHaveCount(0);
  await expect(chips).toHaveCount(2);
  await expect(input).toHaveText("이어서 볼 것을 적어 둔다");
  await chat.locator(".chat-send").tap();
  await expect(chips).toHaveCount(0);
  const sent = chat.locator('.chat-msg[data-role="user"]').last();
  await expect(sent).toContainText("이어서 볼 것을 적어 둔다"); await expect(sent).toContainText("측정.csv"); await expect(sent).toContainText("검토 기준");
  await finished(page, id);
  expect(errors).toEqual([]);
});

test("notes: 폴더와 메모를 만들고 쓰고 옮기고 지웠다 되돌린다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await openMobile(page);
  await goApp(page, "메모", "notes");
  const notes = appView(page, "notes");
  await notes.getByRole("button", { name: /^새 메모/ }).first().tap();
  await expect(notes.locator(".note-title")).toBeVisible();
  if (await page.locator(".m-panel[data-open]").count()) await page.keyboard.press("Escape");
  await notes.locator(".note-title").fill("현장에서 적은 메모");
  await notes.locator(".note-prose").tap(); await page.keyboard.type("휴대폰에서 적습니다.");
  const all = async () => (await api<{ items: Array<{ id: string; kind: string; title?: string; body?: string; parentId: string | null }> }>("/api/v1/notes")).items;
  await expect.poll(async () => (await all()).find((item) => item.title === "현장에서 적은 메모")?.body ?? "").toContain("휴대폰에서 적습니다.");
  const id = (await all()).find((item) => item.title === "현장에서 적은 메모")!.id;
  // 오른쪽에서 다른 폴더로 옮긴다.
  await openRight(page);
  await right(page).getByRole("button", { name: /다른 폴더로 이동/ }).tap();
  await menu(page, /Relay/).first().tap();
  await expect.poll(async () => (await note(id))?.parentId).toBe("f-relay");
  await page.keyboard.press("Escape"); await closed(page);
  await openRight(page);
  await expect(right(page).getByText("Relay", { exact: true }).first()).toBeVisible();
  await right(page).getByRole("button", { name: "삭제" }).tap();
  const confirm = page.getByRole("alertdialog");
  if (await confirm.count()) await confirm.getByRole("button", { name: /삭제|지우기/ }).tap();
  await expect.poll(async () => (await note(id)) === undefined).toBe(true);
  await page.getByRole("button", { name: /되돌리기|실행 취소/ }).first().tap();
  await expect.poll(async () => (await note(id))?.title).toBe("현장에서 적은 메모");
  // 검색한 메모를 열고, 이어진 메모로 옮겨 간다.
  await page.keyboard.press("Escape");
  await notes.getByRole("button", { name: "상위 폴더" }).tap();
  await notes.getByLabel("메모 검색").fill("ID 참조");
  await notes.getByRole("button", { name: /검토 기준/ }).first().tap(); await closed(page);
  await expect(notes.locator(".note-title")).toHaveValue("검토 기준");
  await openRight(page);
  await right(page).getByRole("region", { name: "연결된 항목" }).getByRole("button", { name: /모바일 설계안/ }).tap(); await closed(page);
  await expect(notes.locator(".note-title")).toHaveValue("모바일 설계안");
  expect(errors).toEqual([]);
});

test("sessions: 거르고 열어 요약과 기록을 읽고, 상태를 바꾸고 컨텍스트를 복사하고 채팅으로 잇는다", async ({ page }) => {
  const errors = watchErrors(page);
  await grantClipboard(page.context());
  await seed(); await seedChat(page, ["이어받을 봇"]);
  await openMobile(page);
  await goApp(page, "세션", "sessions");
  const sessions = appView(page, "sessions");
  await expect(sessions.locator(".m-session")).toHaveCount(2);
  await sessions.locator(".m-session", { hasText: "시안 제작" }).tap();
  await expect(sessions.getByRole("region", { name: "다음 작업" })).toBeVisible();
  await expect(sessions.getByTestId("history-entry")).toHaveCount(2);
  await openRight(page);
  await right(page).getByRole("button", { name: /세션 컨텍스트 복사/ }).tap();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("11111111-aaaa-4aaa-8aaa-111111111111");
  await right(page).getByRole("group", { name: "작업 상태" }).getByRole("button", { name: "완료" }).tap();
  await expect.poll(async () => (await api<{ items: Array<{ sessionName: string; status: string }> }>("/api/v1/sessions")).items.find((item) => item.sessionName === "시안 제작")?.status).toBe("done");
  await page.keyboard.press("Escape"); await closed(page);
  await sessions.getByRole("button", { name: "채팅에서 이어보기" }).tap();
  await expect(appView(page, "chat")).toBeVisible();
  await expect(appView(page, "chat").locator(".chat-composer")).toContainText("시안 제작");
  await page.evaluate(() => history.back());
  await expect(sessions.locator(".m-page-title")).toHaveText("시안 제작");
  expect(errors).toEqual([]);
});

test("tasks: 더하고 끝내고 되돌리며, 걸러도 완료율의 분모는 그대로고, 오른쪽에서 고친다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await openMobile(page);
  await goApp(page, "태스크", "tasks");
  const app = appView(page, "tasks"), list = app.getByRole("list", { name: "태스크" });
  await openLeft(page);
  await left(page).getByRole("list", { name: "프로젝트" }).getByRole("button", { name: /Relay Mobile/ }).tap(); await closed(page);
  await expect(app.locator(".m-progress h2")).toHaveText("3 / 5 완료");
  await app.getByRole("tab", { name: "완료" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(app.locator(".m-progress h2")).toHaveText("3 / 5 완료");
  await app.getByRole("tab", { name: "전체" }).tap();
  await app.getByLabel("새 태스크", { exact: true }).fill("손가락으로 더한 일"); await page.keyboard.press("Enter");
  await expect(app.locator(".m-progress h2")).toHaveText("3 / 6 완료");
  await expect.poll(async () => (await tasks()).find((item) => item.title === "손가락으로 더한 일")?.project).toBe("Relay Mobile");
  // 체크와 줄 열기는 다른 자리다.
  await app.getByRole("checkbox", { name: "‘화면 흐름 검토’ 완료로 표시" }).tap(); await closed(page);
  await expect.poll(async () => (await task("t-flow"))?.status).toBe("done");
  await app.getByRole("checkbox", { name: "‘화면 흐름 검토’ 완료 취소" }).tap();
  await expect.poll(async () => (await task("t-flow"))?.status).toBe("todo");
  await app.locator('.m-task[data-id="t-flow"] .m-task-open').tap();
  await expect(right(page)).toHaveAttribute("data-open", "");
  await right(page).getByLabel("메모", { exact: true }).fill("왼쪽과 오른쪽을 번갈아 연다.");
  await right(page).getByRole("radio", { name: "Codex" }).tap();
  await expect.poll(async () => { const item = await task("t-flow"); return [item?.memo, item?.provider]; }).toEqual(["왼쪽과 오른쪽을 번갈아 연다.", "openai"]);
  await page.evaluate(() => history.back()); await closed(page);
  expect(errors).toEqual([]);
});

test("calendar: 날짜를 골라 일정을 만들고 고치고 옮기고 지웠다 되돌린다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await openMobile(page);
  await goApp(page, "일정", "calendar");
  const app = appView(page, "calendar");
  await expect(app.locator(".m-agenda > li")).toHaveCount(3);
  await app.getByRole("button", { name: "새 일정" }).tap();
  const dialog = page.getByRole("dialog", { name: /일정/ }).last();
  await dialog.getByLabel("일정 제목").fill("현장 점검");
  // 시각이 잘리지 않고 다 보인다.
  for (const label of ["시작 시각", "끝 시각"]) expect((await dialog.getByLabel(label).boundingBox())!.width).toBeGreaterThanOrEqual(120);
  await dialog.getByRole("switch", { name: "종일" }).check({ force: true });
  await shot(page, "calendar-new");
  await dialog.getByRole("button", { name: /저장|추가|만들기/ }).last().tap();
  const find = async () => (await events()).find((item) => item.title === "현장 점검");
  await expect.poll(async () => (await find())?.allDay).toBe(true);
  const item = app.locator(".m-agenda > li", { hasText: "현장 점검" });
  await item.getByRole("button").first().tap();
  await expect(right(page)).toHaveAttribute("data-open", "");
  const tomorrow = dateKey(new Date(Date.now() + 86_400_000));
  await right(page).getByLabel("날짜 옮기기").fill(tomorrow);
  await expect.poll(async () => { const event = await find(); return [event?.start, event?.end]; }).toEqual([tomorrow, tomorrow]);
  await right(page).getByRole("button", { name: /고치기/ }).tap();
  await dialog.getByLabel("메모", { exact: true }).fill("장비를 챙긴다."); await dialog.getByRole("button", { name: /저장/ }).tap();
  await expect.poll(async () => (await find())?.memo).toBe("장비를 챙긴다.");
  await right(page).getByRole("button", { name: "삭제" }).tap(); await closed(page);
  await expect.poll(async () => (await find()) === undefined).toBe(true);
  await page.getByRole("button", { name: /되돌리기|실행 취소/ }).tap();
  await expect.poll(async () => (await find())?.title).toBe("현장 점검");
  // 왼쪽 달력에서 다른 날을 고르면 시간표만 바뀐다.
  await openLeft(page);
  await left(page).locator(`.m-month [data-date="${dateKey()}"]`).tap(); await closed(page);
  await expect(app.locator(".m-agenda > li")).toHaveCount(3);
  expect(errors).toEqual([]);
});

test("board: 한 칸씩 보며 상태를 바꾸고 순서를 옮기고 인벤토리로 내린다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed();
  await openMobile(page);
  await goApp(page, "업무", "board");
  const app = appView(page, "board"), card = (id: string): Locator => app.locator(`.m-board-card[data-id="${id}"]`);
  await expect(card("t-color")).toBeVisible();
  await app.getByLabel("‘테마 색상 확인’ 상태").selectOption("review");
  await expect.poll(async () => (await task("t-color"))?.status).toBe("review");
  await app.getByRole("tab", { name: /완료/ }).tap();
  await expect(app.locator(".m-board-card strong")).toHaveText(["채팅 시안 제작", "패널 설계", "메모 정리"]);
  await app.getByRole("button", { name: "‘메모 정리’ 더 보기" }).tap();
  await menu(page, "한 칸 위로").tap();
  await expect(app.locator(".m-board-card strong")).toHaveText(["채팅 시안 제작", "메모 정리", "패널 설계"]);
  await app.getByRole("button", { name: "완료 비우기" }).tap();
  await expect.poll(async () => (await tasks()).filter((item) => item.status === "done" && item.board).length).toBe(0);
  await app.getByRole("tab", { name: /인벤토리/ }).tap();
  await expect(card("t-flow")).toHaveCount(0);
  await app.getByRole("tab", { name: /할 일/ }).tap();
  await app.getByLabel("‘화면 흐름 검토’ 상태").selectOption("inventory");
  await expect.poll(async () => (await task("t-flow"))?.board).toBe(false);
  await app.getByRole("tab", { name: /인벤토리/ }).tap();
  await card("t-flow").locator(".m-board-open").tap();
  await expect(right(page).getByLabel("Task 제목")).toHaveValue("화면 흐름 검토");
  await page.keyboard.press("Escape"); await closed(page);
  await app.getByLabel("‘화면 흐름 검토’ 상태").selectOption("doing");
  await expect.poll(async () => { const item = await task("t-flow"); return [item?.status, item?.board]; }).toEqual(["doing", true]);
  expect(errors).toEqual([]);
});
