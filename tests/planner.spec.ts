import { test, expect, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { cli, env, grantClipboard, ready, record, useRelayServer } from "./web-helpers";

useRelayServer();

const win = (page: Page, id: string) => page.locator(`.window[data-window="${id}"]`);
const api = <T,>(page: Page, route: string) => page.evaluate(async (route) => (await (await fetch(route, { cache: "no-store" })).json()), route) as Promise<T>;
type Task = { id: string; title: string; project: string; memo: string; provider: string | null; status: string; board: boolean; notes: string[] };
type Event = { id: string; title: string; allDay: boolean; start: string; end: string; attachments: Array<{ kind: string; id: string }> };
const tasks = (page: Page) => api<{ items: Task[] }>(page, "/api/v1/tasks").then((data) => data.items);
const events = (page: Page) => api<{ items: Event[] }>(page, "/api/v1/events").then((data) => data.items);
const pad = (value: number) => String(value).padStart(2, "0");
const local = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

async function openApp(page: Page, title: string, id: string) {
  await page.locator(`.dock-item[aria-label="${title}"]`).click();
  await expect(win(page, id)).toBeVisible();
}
/** 메모 하나를 API로 만든다(첨부 고르기 대상). */
async function seedNote(page: Page, id: string, title: string) {
  await page.evaluate(async ({ id, title, origin }) => {
    const now = Date.now();
    await fetch("/api/v1/notes", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ upserts: [{ id, kind: "note", parentId: null, title, body: "본문", position: null, createdAt: now, updatedAt: now }], deletes: [] }) });
  }, { id, title, origin: env.url });
}

test("Tasks: 추가하고 프로젝트·에이전트·메모·첨부 메모를 적으면 Relay DB에 남고, 완료 체크는 완료 보기로 옮긴다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await ready(page);
  await seedNote(page, "memo-spec", "설계 메모");
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await openApp(page, "Tasks", "tasks");
  const tasksWindow = win(page, "tasks");
  await expect(tasksWindow.locator(".notes-sync")).toHaveText("Relay DB에 저장됨");
  await expect(tasksWindow.locator(".planner-empty").first()).toContainText("Task가 없습니다");

  await tasksWindow.locator("#tasks-new").fill("로그인 오류 고치기");
  await tasksWindow.locator("#tasks-new").press("Enter");
  const form = tasksWindow.locator(".planner-form");
  await expect(form.getByLabel("Task 제목")).toHaveValue("로그인 오류 고치기");
  await form.getByRole("radio", { name: "Claude Code" }).click();
  await form.getByLabel("프로젝트", { exact: true }).fill("relay");
  await form.getByLabel("메모", { exact: true }).fill("재현 절차와 완료 조건");
  await form.getByRole("radio", { name: "진행 중" }).click();
  await form.getByRole("button", { name: "메모 첨부" }).click();
  const picker = page.locator(".planner-picker");
  await picker.getByPlaceholder("메모 검색").fill("설계");
  await picker.locator('[data-id="memo-spec"]').click();
  await page.keyboard.press("Escape");
  await expect(form.locator(".planner-chip")).toContainText("설계 메모");
  await expect.poll(async () => (await tasks(page))[0]).toMatchObject({ title: "로그인 오류 고치기", project: "relay", memo: "재현 절차와 완료 조건",
    provider: "anthropic", status: "doing", notes: ["memo-spec"] });

  // 첨부 메모를 누르면 메모 앱에서 그 메모가 열린다.
  await form.locator(".planner-chip-open").click();
  await expect(win(page, "notes")).toBeVisible();
  await expect(win(page, "notes").locator('[aria-selected="true"]').first()).toContainText("설계 메모");

  // 새로 고쳐도 서버에서 다시 온다. 완료로 표시하면 진행 중 보기에서 빠지고 완료 보기에 보인다.
  await page.reload();
  await openApp(page, "Tasks", "tasks");
  const row = tasksWindow.locator(".tasks-row").first();
  await expect(row).toContainText("로그인 오류 고치기");
  await expect(row.locator(".planner-project")).toHaveText("relay");
  await row.getByRole("checkbox", { name: "완료로 표시" }).click();
  await expect(tasksWindow.locator(".tasks-row")).toHaveCount(0);
  await tasksWindow.getByRole("tab", { name: /완료/ }).click();
  await expect(tasksWindow.locator(".tasks-row")).toHaveCount(1);
  await expect.poll(async () => (await tasks(page))[0]?.status).toBe("done");
  expect(errors).toEqual([]);
});

test("업무: 인벤토리의 Task를 보드 칸으로 끌어 놓고, 칸 사이로 옮기며, 보드에서 내리면 인벤토리로 돌아온다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await openApp(page, "업무", "board");
  const board = win(page, "board");
  const inventory = board.locator(".board-inventory");
  for (const title of ["첫째 할 일", "둘째 할 일"]) {
    await inventory.getByPlaceholder("새 Task 추가").fill(title);
    await inventory.getByPlaceholder("새 Task 추가").press("Enter");
  }
  await expect(inventory.locator(".board-card")).toHaveCount(2);
  const column = (label: string) => board.locator(`.board-column[aria-label^="${label} 칸"]`);

  // 인벤토리 → 진행 중 칸
  await inventory.locator(".board-card", { hasText: "첫째 할 일" }).dragTo(column("진행 중").locator(".board-cards"));
  await expect(column("진행 중").locator(".board-card")).toHaveText(["첫째 할 일"]);
  await expect(inventory.locator(".board-card")).toHaveCount(1);
  // 둘째를 진행 중 칸의 맨 위로 끼운다.
  await inventory.locator(".board-card", { hasText: "둘째 할 일" }).dragTo(column("진행 중").locator(".board-card", { hasText: "첫째 할 일" }), { targetPosition: { x: 20, y: 4 } });
  await expect(column("진행 중").locator(".board-card")).toHaveText(["둘째 할 일", "첫째 할 일"]);
  await expect(inventory.locator(".board-card")).toHaveCount(0);
  await expect(inventory).toContainText("인벤토리가 비었습니다");
  // 칸 사이: 첫째를 완료 칸으로
  await column("진행 중").locator(".board-card", { hasText: "첫째 할 일" }).dragTo(column("완료").locator(".board-cards"));
  await expect(column("완료").locator(".board-card")).toHaveText(["첫째 할 일"]);
  await expect.poll(async () => (await api<{ columns: Array<{ status: string; items: Task[] }> }>(page, "/api/v1/board")).columns
    .map((item) => `${item.status}:${item.items.map((task) => task.title).join(",")}`)).toEqual(["todo:", "doing:둘째 할 일", "review:", "done:첫째 할 일"]);
  // 키보드: Alt+→로 검토 칸으로
  await column("진행 중").locator(".board-card").focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(column("검토").locator(".board-card")).toHaveText(["둘째 할 일"]);
  // 보드 카드를 인벤토리로 끌면 보드에서 내린다.
  await column("검토").locator(".board-card").dragTo(inventory);
  await expect(inventory.locator(".board-card")).toHaveText(["둘째 할 일"]);
  // 완료 비우기: 완료 Task는 보드에서 내려가도 인벤토리에 오지 않는다.
  await column("완료").getByRole("button", { name: "완료 비우기" }).click();
  await expect(column("완료").locator(".board-card")).toHaveCount(0);
  await expect(inventory.locator(".board-card")).toHaveCount(1);
  // 칸 머리의 + 로 그 칸에 바로 만든다. 카드를 누르면 편집 창이 열린다.
  await column("할 일").getByRole("button", { name: "할 일 칸에 Task 추가" }).click();
  await column("할 일").getByPlaceholder("할 일에 추가").fill("바로 만든 카드");
  await column("할 일").getByPlaceholder("할 일에 추가").press("Enter");
  await expect(column("할 일").locator(".board-card")).toHaveText(["바로 만든 카드"]);
  await column("할 일").locator(".board-card").click();
  const dialog = page.locator(".planner-dialog");
  await expect(dialog.getByLabel("Task 제목")).toHaveValue("바로 만든 카드");
  await dialog.getByRole("radio", { name: "Codex" }).click();
  await page.keyboard.press("Escape");
  await expect(column("할 일").locator(".board-card .planner-provider")).toHaveAttribute("data-provider", "openai");
  expect(errors).toEqual([]);
});

test("캘린더: 종일·시간 일정을 만들고 메모와 Task를 첨부하며, 끝이 시작보다 앞이면 저장하지 않는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await seedNote(page, "memo-meeting", "회의 주제");
  await page.evaluate(async (origin) => {
    const now = Date.now();
    await fetch("/api/v1/tasks", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ upserts: [{ id: "task-review", title: "코드 리뷰", status: "todo", createdAt: now, updatedAt: now }], deletes: [] }) });
  }, env.url);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await openApp(page, "캘린더", "calendar");
  const calendar = win(page, "calendar");
  const today = local();
  await expect(calendar.locator(`.cal-day[data-date="${today}"]`)).toHaveAttribute("data-today", "");

  // 날짜를 두 번 누르면 그날 종일 일정
  await calendar.locator(`.cal-day[data-date="${today}"]`).dblclick();
  const dialog = page.locator(".cal-dialog");
  await expect(dialog.getByRole("switch", { name: "종일" })).toBeChecked();
  await dialog.getByLabel("일정 제목").fill("릴리스");
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(calendar.locator(`.cal-day[data-date="${today}"] .cal-chip`)).toHaveText(["릴리스"]);

  // 새 일정: 시간 단위, 메모·Task 첨부
  await calendar.getByRole("button", { name: "새 일정", exact: true }).click();
  await expect(dialog.getByRole("switch", { name: "종일" })).not.toBeChecked();
  await dialog.getByLabel("일정 제목").fill("주간 회의");
  await dialog.getByLabel("시작 시각").fill("10:00");
  await dialog.getByLabel("끝 시각").fill("09:00");
  await expect(dialog.getByRole("alert")).toHaveText("끝이 시작보다 앞입니다.");
  await expect(dialog.getByRole("button", { name: "저장" })).toBeDisabled();
  await dialog.getByLabel("끝 시각").fill("11:30");
  await dialog.getByRole("radio", { name: "초록" }).click();
  await dialog.getByRole("button", { name: "메모 첨부" }).click();
  await page.locator('.planner-picker [data-id="memo-meeting"]').click();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Task 첨부" }).click();
  await page.locator('.planner-picker [data-id="task-review"]').click();
  await page.keyboard.press("Escape");
  await expect(dialog.locator(".planner-chip")).toHaveText(["회의 주제", "코드 리뷰"]);
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect.poll(async () => (await events(page)).map((event) => ({ title: event.title, allDay: event.allDay, start: event.start, end: event.end, attachments: event.attachments })))
    .toEqual([
      { title: "릴리스", allDay: true, start: today, end: today, attachments: [] },
      { title: "주간 회의", allDay: false, start: `${today}T10:00`, end: `${today}T11:30`, attachments: [{ kind: "note", id: "memo-meeting" }, { kind: "task", id: "task-review" }] },
    ]);
  // 고른 날 목록: 종일이 먼저, 시간 일정은 시각과 첨부를 보인다. 첨부 Task를 누르면 Tasks에서 열린다.
  const agenda = calendar.locator(".cal-agenda-item");
  await expect(agenda).toHaveCount(2);
  await expect(agenda.nth(0)).toContainText("종일");
  await expect(agenda.nth(1)).toContainText("10:00–11:30");
  await calendar.locator(".cal-agenda-attachments .planner-chip", { hasText: "코드 리뷰" }).locator(".planner-chip-open").click();
  await expect(win(page, "tasks")).toBeVisible();
  await expect(win(page, "tasks").getByLabel("Task 제목")).toHaveValue("코드 리뷰");
  expect(errors).toEqual([]);
});

test("캘린더: 법정 공휴일·대체공휴일을 날 칸과 고른 날 목록에 보인다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await openApp(page, "캘린더", "calendar");
  const calendar = win(page, "calendar");
  // 2026년 10월로 옮긴다(오늘이 언제든 같은 달을 본다).
  const title = calendar.locator(".cal-month-title");
  for (let step = 0; step < 240 && (await title.textContent()) !== "2026년 10월"; step++) {
    const [year, month] = ((await title.textContent()) ?? "").match(/\d+/g)!.map(Number) as [number, number];
    await calendar.getByRole("button", { name: year * 12 + month > 2026 * 12 + 10 ? "이전 달" : "다음 달" }).click();
  }
  await expect(title).toHaveText("2026년 10월");
  const day = (date: string) => calendar.locator(`.cal-day[data-date="${date}"]`);
  await expect(day("2026-10-03").locator(".cal-holiday-full")).toHaveText("개천절");
  await expect(day("2026-10-05").locator(".cal-holiday-full")).toHaveText("대체공휴일");
  await expect(day("2026-10-09").locator(".cal-holiday-full")).toHaveText("한글날");
  await expect(day("2026-10-05")).toHaveAttribute("data-holiday", "");
  await expect(day("2026-10-06")).not.toHaveAttribute("data-holiday", "");
  await expect(day("2026-10-05")).toHaveAttribute("aria-label", /대체공휴일/);
  await day("2026-10-05").click();
  await expect(calendar.locator(".cal-agenda-holiday")).toHaveText(["휴일대체공휴일 (개천절)"]);
  await day("2026-10-12").click();
  await expect(calendar.locator(".cal-agenda-holiday")).toHaveCount(0);
  await expect(calendar.locator(".cal-agenda .planner-empty")).toContainText("일정이 없습니다");
  // 음력 공휴일: 9월의 추석 연휴
  await calendar.getByRole("button", { name: "이전 달" }).click();
  await expect(title).toHaveText("2026년 9월");
  await expect(calendar.locator(".cal-day[data-holiday]:not([data-out]) .cal-holiday-full")).toHaveText(["추석 연휴", "추석", "추석 연휴"]);
  // 모바일 폭에서는 짧은 이름을 날짜 아래 줄에 보인다.
  await page.setViewportSize({ width: 390, height: 844 });
  await calendar.getByRole("button", { name: "다음 달" }).click();
  await expect(day("2026-10-05").locator(".cal-holiday-short")).toBeVisible();
  await expect(day("2026-10-05").locator(".cal-holiday-short")).toHaveText("대체휴일");
  await expect(day("2026-10-05").locator(".cal-holiday-full")).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(errors).toEqual([]);
});

test("캘린더: 공공 API로 받아 둔 공휴일(임시공휴일 포함)을 쓰고 출처를 알린다", async ({ page }) => {
  // 서버가 매일 00시에 받아 두는 holidays.json을 미리 둔다. 10/30 임시공휴일은 계산에 없는 날이다.
  writeFileSync(path.join(env.dir, "holidays.json"), JSON.stringify({ schemaVersion: 1, state: {}, years: { "2026": { year: 2026, syncedAt: "2026-11-11T00:00:00.000Z", items: [
    { date: "2026-10-03", name: "개천절", kind: "holiday" }, { date: "2026-10-05", name: "대체공휴일", kind: "substitute", of: "개천절" },
    { date: "2026-10-09", name: "한글날", kind: "holiday" }, { date: "2026-10-30", name: "임시공휴일", kind: "temporary" }] } } }));
  await ready(page);
  await openApp(page, "캘린더", "calendar");
  const calendar = win(page, "calendar");
  const title = calendar.locator(".cal-month-title");
  for (let step = 0; step < 240 && (await title.textContent()) !== "2026년 10월"; step++) {
    const [year, month] = ((await title.textContent()) ?? "").match(/\d+/g)!.map(Number) as [number, number];
    await calendar.getByRole("button", { name: year * 12 + month > 2026 * 12 + 10 ? "이전 달" : "다음 달" }).click();
  }
  const day = calendar.locator('.cal-day[data-date="2026-10-30"]');
  await expect(day.locator(".cal-holiday-full")).toHaveText("임시공휴일");
  await day.click();
  const row = calendar.locator(".cal-agenda-holiday");
  await expect(row).toHaveText("휴일임시공휴일");
  await expect(row).toHaveAttribute("data-source", "kasi");
  await expect(row).toHaveAttribute("data-tooltip", /한국천문연구원 특일 정보/);
});

test("캘린더: 서버가 옛 판이라 공휴일 응답에 출처가 없거나 형식이 달라도 화면이 멈추지 않는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 원격 서버가 화면보다 늦게 배포되면 sources 없이 답한다(실제 브라우저 모드 시험에서 찾은 문제).
  let shape: "old" | "broken" = "old";
  await page.route("**/api/v1/holidays?**", (route) => {
    const url = new URL(route.request().url());
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    const isNov2026 = from <= "2026-11-20" && to >= "2026-11-20" && to < "2026-12-25";
    return route.fulfill({ json: shape === "old" && isNov2026
      ? { schemaVersion: 1, from: "2026-01-01", to: "2026-12-31", items: [{ date: "2026-11-20", name: "옛 서버 공휴일", kind: "holiday" }] }
      : { unexpected: true } });
  });
  await ready(page);
  await openApp(page, "캘린더", "calendar");
  const calendar = win(page, "calendar");
  const title = calendar.locator(".cal-month-title");
  for (let step = 0; step < 240 && (await title.textContent()) !== "2026년 11월"; step++) {
    const [year, month] = ((await title.textContent()) ?? "").match(/\d+/g)!.map(Number) as [number, number];
    await calendar.getByRole("button", { name: year * 12 + month > 2026 * 12 + 11 ? "이전 달" : "다음 달" }).click();
  }
  await expect(calendar.locator('.cal-day[data-date="2026-11-20"] .cal-holiday-full')).toHaveText("옛 서버 공휴일");
  await calendar.locator('.cal-day[data-date="2026-11-20"]').click();
  await expect(calendar.locator(".cal-agenda-holiday")).toHaveAttribute("data-source", "computed");
  // 형식이 아예 다르면 계산한 공휴일로 돌아간다(12월 25일 기독탄신일).
  shape = "broken";
  await calendar.getByRole("button", { name: "다음 달" }).click();
  await expect(calendar.locator('.cal-day[data-date="2026-12-25"] .cal-holiday-full')).toHaveText("기독탄신일");
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  expect(errors).toEqual([]);
});

test("잔디: 에이전트 기록이 오늘 칸을 칠하고, 칸을 누르면 그날 세션이 보이며 세션 창으로 연다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  record("grass-a", "잔디 확인 세션", "anthropic", "claude-code");
  // 그날 세션 목록이 창보다 길어도 잔디 칸이 눌리지 않아야 한다(실제 데이터에서 찾은 문제).
  for (let index = 0; index < 11; index++) record(`grass-${index}`, `세션 ${index}`);
  await ready(page);
  await openApp(page, "잔디", "activity");
  const activity = win(page, "activity");
  const today = local();
  const cell = activity.locator(`.activity-cell[data-date="${today}"]`);
  await expect(cell).toHaveAttribute("data-level", "4");
  await expect(cell).toHaveAttribute("aria-label", /기록 12회, 세션 12개/);
  await expect(activity.locator(".activity-stats")).toContainText("총 기록12회");
  await expect(activity.locator(".activity-session")).toHaveCount(12);
  const grid = (await activity.locator(".activity-grid").boundingBox())!;
  const card = (await activity.locator(".activity-card").boundingBox())!;
  expect(grid.height).toBeGreaterThan(60);
  expect(card.height).toBeGreaterThan(grid.height);
  await expect(cell).toBeInViewport();
  // Provider로 거르면 그 에이전트 기록만 센다.
  await activity.getByRole("radio", { name: "Claude Code" }).click();
  await expect(cell).toHaveAttribute("aria-label", /기록 1회, 세션 1개/);
  await expect(activity.locator(".activity-session")).toHaveCount(1);
  await activity.locator(".activity-session").click();
  await expect(win(page, "sessions")).toBeVisible();
  await expect(page).toHaveURL(/\/sessions\//);
  expect(errors).toEqual([]);
});

test("일정 관리 4종(Tasks·업무·캘린더·잔디)은 글래스모피즘 블러 재질과 유리 Select 필터를 유지한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await page.evaluate(async (origin) => {
    const now = Date.now();
    await fetch("/api/v1/tasks", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ upserts: [
        { id: "glass-1", title: "유리 필터 A", project: "alpha", provider: "anthropic", status: "todo", createdAt: now, updatedAt: now },
        { id: "glass-2", title: "유리 필터 B", project: "beta", provider: "openai", status: "todo", createdAt: now + 1, updatedAt: now + 1 },
      ], deletes: [] }) });
  }, env.url);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");

  const stylesOf = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, blur: cs.backdropFilter };
  });

  const opaqueBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--background").trim());
  const rgbOf = async (hex: string) => page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.appendChild(probe);
    const out = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return out;
  }, hex);
  const expectedOpaque = await rgbOf(opaqueBg);
  const expectedGlass = await rgbOf(`color-mix(in srgb, ${opaqueBg} 88%, transparent)`);
  const checkGlass = async (selector: string) => {
    const surface = await stylesOf(selector);
    expect(surface.bg).toBe(expectedGlass);
    expect(surface.blur).toContain("blur(");
  };

  // Tasks(세션 창 조합): .planner-body 투명, 좌측 사이드바 유리 blur, 우측 편집기 반투명 유리, shadcn 유리 Select 필터 동작
  await openApp(page, "Tasks", "tasks");
  expect((await stylesOf('.window[data-window="tasks"] .planner-body')).bg).toBe("rgba(0, 0, 0, 0)");
  expect((await stylesOf('.window[data-window="tasks"] .tasks-sidebar')).blur).toContain("blur(");
  await checkGlass('.window[data-window="tasks"] .tasks-detail');
  const tasksWin = win(page, "tasks");
  await expect(tasksWin.locator(".tasks-row")).toHaveCount(2);
  await tasksWin.locator('[aria-label="프로젝트"]').click();
  const selectMenu = page.locator('[data-slot="select-content"]');
  await expect(selectMenu).toBeVisible();
  expect((await stylesOf('[data-slot="select-content"]')).blur).toContain("blur(");
  await selectMenu.getByRole("option", { name: "alpha" }).click();
  await expect(tasksWin.locator(".tasks-row")).toHaveCount(1);
  await expect(tasksWin.locator(".tasks-row").first()).toContainText("유리 필터 A");
  await tasksWin.locator('[aria-label="프로젝트"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "모든 프로젝트" }).click();
  await tasksWin.locator('[aria-label="에이전트"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "Codex" }).click();
  await expect(tasksWin.locator(".tasks-row")).toHaveCount(1);
  await expect(tasksWin.locator(".tasks-row").first()).toContainText("유리 필터 B");

  // 업무(칸반, 세션 창 조합): .planner-body 투명, 우측 인벤토리 유리 blur, 좌측 보드 반투명 유리
  await openApp(page, "업무", "board");
  expect((await stylesOf('.window[data-window="board"] .planner-body')).bg).toBe("rgba(0, 0, 0, 0)");
  await checkGlass('.window[data-window="board"] .board-columns');
  expect((await stylesOf('.window[data-window="board"] .board-inventory')).blur).toContain("blur(");

  // 캘린더(세션 창 조합): .planner-body 투명, 우측 고른 날 패널 유리 blur, 좌측 달력 반투명 유리
  await openApp(page, "캘린더", "calendar");
  expect((await stylesOf('.window[data-window="calendar"] .planner-body')).bg).toBe("rgba(0, 0, 0, 0)");
  await checkGlass('.window[data-window="calendar"] .cal-month');
  expect((await stylesOf('.window[data-window="calendar"] .cal-agenda')).blur).toContain("blur(");

  // 잔디(설정 창 조합): 바깥 본문(.material-chrome) 유리 blur + 반투명 틴트, 안쪽 카드(.activity-card) 반투명 82% 바탕
  await openApp(page, "잔디", "activity");
  const activityBody = await stylesOf('.window[data-window="activity"] .activity-body');
  expect(activityBody.blur).toContain("blur(");
  expect(activityBody.bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(activityBody.bg).not.toBe(expectedOpaque);
  expect((await stylesOf('.window[data-window="activity"] .activity-card')).bg).not.toBe("rgba(0, 0, 0, 0)");
  expect(errors).toEqual([]);
});

test("업무 묶음: 에이전트가 CLI로 등록한 설계 묶음이 Tasks·업무 보드·블루프린트에 보이고, 묶음으로 좁혀 본다", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await grantClipboard(context);
  // 에이전트의 절차 그대로: 설계 메모 → Task 묶음 등록 → 시작·기록·완료, 블루프린트에서 나온 Task.
  const actor = ["--session-id", "session-abcdef12", "--session-provider", "anthropic"];
  const design = cli(["memo", "write", "--path", "Relay/설계", "--title", "업무 절차 설계", "--type", "design", "--body", "목표와 결정"]).noteId as string;
  const planFile = path.join(env.dir, "plan.json");
  writeFileSync(planFile, JSON.stringify({ project: "relay", design, provider: "anthropic",
    tasks: [{ title: "코어 고치기", memo: "완료 조건: 테스트" }, { title: "CLI 만들기" }, { title: "화면 고치기" }] }), "utf8");
  const [first, second] = (cli(["task", "plan", planFile]).items as Task[]).map((item) => item.id) as [string, string, string];
  cli(["task", "start", first, "--note", "코어부터", ...actor]);
  cli(["task", "note", first, "결정: 필드 셋만", ...actor]);
  cli(["task", "done", first, "--result", "테스트 통과", ...actor]);
  cli(["task", "start", second, ...actor]);
  cli(["task", "add", "묶음 밖의 일", "--project", "ops", "--board"]);
  const blueprint = cli(["blueprint", "create", "--title", "결제 설계도", "--goal", "결제를 고친다", "--must", design, "--slug", "pay-plan"]).item.id as string;
  const bpFile = path.join(env.dir, "bp.json");
  writeFileSync(bpFile, JSON.stringify({ blueprint: "pay-plan", tasks: [{ title: "결제 코어" }] }), "utf8");
  cli(["task", "plan", bpFile]);

  await ready(page);
  await openApp(page, "Tasks", "tasks");
  const tasksWin = win(page, "tasks");
  // Tasks: 업무 묶음으로 좁히면 그 설계의 Task만 남고, 줄마다 설계 이름이 보인다.
  await tasksWin.locator('[aria-label="업무 묶음"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "설계 · 업무 절차 설계 (1/3)" }).click();
  await expect(tasksWin.locator(".tasks-row")).toHaveCount(2);
  await tasksWin.getByRole("tab", { name: "전체" }).click();
  await expect(tasksWin.locator(".tasks-row")).toHaveCount(3);
  await expect(tasksWin.locator(".tasks-row .planner-bundle-tag").first()).toHaveText("업무 절차 설계");
  // 편집기: 설계 메모 칩, 작업 기록(최근 것이 위), 지시문은 CLI 명령을 적는다.
  await tasksWin.locator(`.tasks-row[data-id="${first}"]`).click();
  const form = tasksWin.locator(".planner-form");
  await expect(form.locator('[data-field="design"] .planner-chip')).toHaveText("업무 절차 설계");
  await expect(form.locator(".planner-log-item .planner-log-kind")).toHaveText(["완료", "기록", "시작"]);
  await expect(form.locator(".planner-log-item").first()).toContainText("테스트 통과");
  await expect(form.locator(".planner-log-item").first().locator(".planner-log-session")).toHaveText("세션 session-");
  await form.getByRole("button", { name: "지시문 복사" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`설계 메모(먼저 읽으세요): 업무 절차 설계 · 메모 ID: ${design}`);
  expect(copied).toContain(`- 시작: relay task start ${first.slice(0, 8)}`);
  expect(copied).toContain(`relay task done ${first.slice(0, 8)} --result`);
  expect(copied).not.toContain("/api/v1/board");

  // 「묶음 1/3」을 누르면 업무 보드가 그 묶음으로 좁혀 열린다. 진행 막대도 그 범위만 센다.
  await form.locator(".planner-bundle-link").click();
  const board = win(page, "board");
  await expect(board).toBeVisible();
  const column = (label: string) => board.locator(`.board-column[aria-label^="${label} 칸"]`);
  await expect(board.locator('[aria-label="업무 묶음"]')).toContainText("업무 절차 설계");
  await expect(board.locator(".board-columns .board-card")).toHaveCount(3);
  await expect(column("진행 중").locator(".board-card-title")).toHaveText(["CLI 만들기"]);
  await expect(column("완료").locator(".board-card .board-card-log")).toHaveText("완료테스트 통과");
  await expect(board.locator(".board-title-summary")).toContainText("완료 1/3");
  // 좁혀 둔 채 만든 Task는 그 묶음에 들어간다.
  await board.locator(".board-inventory").getByPlaceholder("새 Task 추가").fill("묶음에 더한 일");
  await board.locator(".board-inventory").getByPlaceholder("새 Task 추가").press("Enter");
  await expect.poll(async () => (await tasks(page) as Array<Task & { design: string | null }>).find((item) => item.title === "묶음에 더한 일")?.design).toBe(design);
  // 제목 줄의 드롭다운으로 범위를 푼다(제목 줄을 끌어 창을 옮기는 동작이 드롭다운을 가로채지 않는다).
  const box = await board.boundingBox();
  await board.locator('[aria-label="업무 묶음"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "모든 업무 묶음" }).click();
  await expect(board.locator(".board-columns .board-card")).toHaveCount(5);
  expect(await board.boundingBox()).toEqual(box);
  await expect(column("할 일").locator(".board-card", { hasText: "화면 고치기" }).locator(".planner-bundle-tag")).toHaveText("업무 절차 설계");
  await board.locator('[aria-label="프로젝트"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "ops" }).click();
  await expect(board.locator(".board-columns .board-card-title")).toHaveText(["묶음 밖의 일"]);

  // 블루프린트: 이 설계도에서 나온 Task의 진행을 보이고, 누르면 업무 보드를 그 설계도로 좁힌다. 출력 노드는 작업 절차를 고른다.
  await openApp(page, "블루프린트", "blueprint");
  const bpWin = win(page, "blueprint");
  await expect(bpWin.locator(".bp-task-pill")).toHaveText("Task 0/1");
  await bpWin.locator('.bp-node[data-node-type="output"]').click();
  await expect(bpWin.locator('[aria-label="작업 절차"]')).toContainText("바로 작업");
  await bpWin.locator('[aria-label="작업 절차"]').click();
  await page.locator('[data-slot="select-content"]').getByRole("option", { name: "설계 → Task → 업무 보드" }).click();
  await expect.poll(async () => (await api<{ items: Array<{ id: string; graph: { nodes: Array<{ type: string; data: Record<string, unknown> }> } }> }>(page, "/api/v1/blueprints"))
    .items.find((item) => item.id === blueprint)?.graph.nodes.find((node) => node.type === "output")?.data.workflow).toBe("plan");
  await bpWin.locator(".bp-task-pill").click();
  await expect(board.locator('[aria-label="업무 묶음"]')).toContainText("결제 설계도");
  await expect(board.locator('[aria-label="프로젝트"]')).toContainText("모든 프로젝트");
  await expect(board.locator(".board-columns .board-card-title")).toHaveText(["결제 코어"]);
  expect(errors).toEqual([]);
});
