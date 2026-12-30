import { readFileSync } from "node:fs";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { cli, env, grantClipboard, ready, realClipboard, shot, useRelayServer } from "./web-helpers";
import { api } from "./chat-helpers";
import { appView, goApp, phone, watchErrors } from "./mobile-helpers";

useRelayServer();

const KEY = "relay-notes-v1";
const VIEW_KEY = "relay-notes-view-v1";
const dock = (name: string) => `.dock-item[aria-label="${name}"]`;
const win = (id: string) => `.window[data-window="${id}"]`;
const item = (page: Page, name: string) => page.getByRole("treeitem", { name, exact: true });
/** DB에 저장된 메모(화면이 보내 둔 것). */
const saved = (page: Page) => page.evaluate(async () => (await fetch("/api/v1/notes", { cache: "no-store" })).json());

type Seed = { id: string; kind: "folder" | "note"; parentId: string | null; name?: string; title?: string; body?: string };
/** 브라우저 저장소에 메모를 넣고 다시 불러온 뒤 메모 창을 연다. */
async function seed(page: Page, items: Seed[], extra: Record<string, unknown> = {}) {
  await ready(page);
  const now = Date.parse("2026-10-22T09:30:00+09:00");
  const full = items.map((entry, index) => ({ createdAt: now + index, updatedAt: now + index * 60000, title: "", body: "", name: "", ...entry }));
  // 첫 화면은 뜬 뒤 조금 있다가 보기 상태(선택 없음)를 따로 저장하고, 새로 고친 화면은 그 값을 넣어 둔 선택보다 앞세운다.
  // 그 저장이 끝난 뒤에 지워야 PC가 느릴 때도 넣어 둔 선택·펼침이 쓰인다.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key) !== null, VIEW_KEY)).toBe(true);
  await page.evaluate(([key, value, view]) => { localStorage.setItem(key, value); localStorage.removeItem(view); },
    [KEY, JSON.stringify({ version: 1, items: full, ...extra }), VIEW_KEY] as const);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("메모")).click();
  await expect(page.locator(win("notes"))).toBeVisible();
}

const SAMPLE: Seed[] = [
  { id: "f-work", kind: "folder", parentId: null, name: "업무" },
  { id: "f-meet", kind: "folder", parentId: "f-work", name: "회의" },
  { id: "f-idea", kind: "folder", parentId: null, name: "아이디어" },
  { id: "n-weekly", kind: "note", parentId: "f-meet", title: "주간 회의", body: "Relay 메모장 출시 일정 정리\n- 폴더 트리 정리\n- 끌어서 옮기기" },
  { id: "n-retro", kind: "note", parentId: "f-meet", title: "회고", body: "잘된 점: 세션 인계가 빨라짐\n아쉬운 점: 검색 범위" },
  { id: "n-plan", kind: "note", parentId: "f-work", title: "분기 계획", body: "1. 웹 화면 정리\n2. 훅 안정화" },
  { id: "n-app", kind: "note", parentId: "f-idea", title: "", body: "메모 앱 아이콘 아이디어\n민트색 타일과 연필" },
  { id: "n-root", kind: "note", parentId: null, title: "장보기", body: "우유, 달걀, 커피 원두" },
];

test("메모 창: 폴더를 만들고 그 안에 메모를 여러 개 써서 저장한다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await page.locator(dock("메모")).click();
  const notes = page.locator(win("notes"));
  await expect(notes).toBeVisible();
  await expect(notes).toHaveAttribute("data-focused", "");
  await expect(page.locator(".menubar-app")).toHaveText("메모");
  await expect(notes.locator(".notes-empty")).toBeVisible();
  await expect(notes.getByRole("button", { name: "삭제" })).toBeDisabled();

  // 새 폴더는 바로 이름을 고칠 수 있다.
  await notes.getByRole("button", { name: "새 폴더" }).first().click();
  const rename = notes.getByLabel("폴더 이름");
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue("새 폴더");
  await rename.fill("업무");
  await rename.press("Enter");
  await expect(item(page, "업무")).toHaveAttribute("aria-selected", "true");
  await expect(item(page, "업무")).toBeFocused();
  await expect(notes.locator(".folder-head h3")).toHaveText("업무");

  // 고른 폴더 안에 메모가 생기고, 제목에서 Enter를 누르면 본문으로 간다.
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(page.getByLabel("제목", { exact: true })).toBeFocused();
  await page.keyboard.type("회의록");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await page.keyboard.type("첫 줄\n둘째 줄");
  await expect(item(page, "회의록")).toHaveAttribute("aria-level", "2");
  await expect(item(page, "업무")).toHaveAttribute("aria-expanded", "true");
  await expect(notes.locator(".notes-crumbs")).toContainText("모든 메모");
  await expect(notes.locator(".notes-crumbs")).toContainText("업무");

  // 두 번째 메모와 하위 폴더.
  await item(page, "업무").click();
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(page.getByLabel("제목", { exact: true })).toBeFocused();
  await page.keyboard.type("할 일");
  await item(page, "업무").click();
  await notes.getByRole("button", { name: "새 폴더" }).first().click();
  await notes.getByLabel("폴더 이름").fill("2026");
  await notes.getByLabel("폴더 이름").press("Enter");
  await expect(item(page, "2026")).toHaveAttribute("aria-level", "2");
  // 새 메모·폴더는 그 폴더의 맨 위에 생긴다(나중에 만든 것이 위).
  await expect(notes.getByRole("treeitem")).toHaveText(["업무2", "2026", "할 일", "회의록"].map((text) => new RegExp(`^${text}$`)));
  await expect(notes.locator(".notes-footer")).toContainText("메모 2개 · 폴더 2개");

  // 빈 메모는 다른 항목으로 옮겨 가면 남지 않는다.
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(notes.getByRole("treeitem", { name: "새 메모" })).toHaveCount(1);
  await item(page, "회의록").click();
  await expect(notes.getByRole("treeitem", { name: "새 메모" })).toHaveCount(0);

  await expect.poll(async () => (await saved(page))?.items?.length).toBe(4);
  const data = await saved(page);
  expect(data.schemaVersion).toBe(1);
  expect(data.items.find((entry: { title?: string }) => entry.title === "회의록").body).toBe("첫 줄\n\n둘째 줄");

  // 다시 불러와도 창·트리·고른 메모가 그대로다.
  await page.reload();
  await expect(notes).toBeVisible();
  await expect(item(page, "회의록")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#note-body p")).toHaveText(["첫 줄", "둘째 줄"]);
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("회의록");
  // 창을 닫아도 메모는 지워지지 않는다.
  await notes.locator('[data-window-action="close"]').click();
  await expect(notes).toHaveCount(0);
  await page.locator(dock("메모")).click();
  await expect(item(page, "회의록")).toBeVisible();
  expect(errors).toEqual([]);
});

test("메모 창: 끌어서·Alt+화살표로 순서를 바꾸면 다시 열어도 남고, 새 메모는 그 폴더 맨 위에 생긴다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"] });
  const notes = page.locator(win("notes"));
  const order = () => notes.getByRole("treeitem").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  // 순서를 정하기 전에는 예전처럼 폴더가 먼저, 같은 종류끼리는 이름 순이다.
  await expect.poll(order).toEqual(["아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "주간 회의", "회고", "분기 계획", "장보기"]);
  const edge = async (name: string, where: "top" | "bottom") => {
    const box = (await item(page, name).boundingBox())!;
    return { x: 60, y: where === "top" ? 2 : box.height - 2 };
  };
  // 행의 위쪽 가장자리에 놓으면 그 앞에, 아래쪽 가장자리에 놓으면 그 뒤에 끼운다. 끄는 동안 놓일 자리에 선이 보인다.
  const source = item(page, "장보기");
  await source.hover();
  await page.mouse.down();
  await item(page, "아이디어").hover({ position: await edge("아이디어", "top") });
  await item(page, "아이디어").hover({ position: { x: 61, y: 2 } });
  await expect(item(page, "아이디어")).toHaveAttribute("data-drop-line", "before");
  await page.mouse.up();
  await expect.poll(order).toEqual(["장보기", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "주간 회의", "회고", "분기 계획"]);
  await item(page, "회고").dragTo(item(page, "주간 회의"), { targetPosition: await edge("주간 회의", "top") });
  await expect.poll(order).toEqual(["장보기", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "회고", "주간 회의", "분기 계획"]);
  // 다른 폴더의 행 경계에 놓으면 그 폴더로 옮겨 그 자리에 들어간다.
  await item(page, "분기 계획").dragTo(item(page, "장보기"), { targetPosition: await edge("장보기", "bottom") });
  await expect.poll(order).toEqual(["장보기", "분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "회고", "주간 회의"]);
  await expect(item(page, "분기 계획")).toHaveAttribute("aria-level", "1");
  // 폴더 가운데에 놓으면 그 폴더의 맨 위로 들어간다.
  await item(page, "장보기").dragTo(item(page, "회의"));
  await expect.poll(order).toEqual(["분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "장보기", "회고", "주간 회의"]);
  // Alt+↑/↓는 같은 폴더 안에서 한 칸씩 옮긴다.
  await item(page, "주간 회의").click();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "주간 회의", "장보기", "회고"]);
  await expect(item(page, "주간 회의")).toBeFocused();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "회의", "주간 회의", "장보기", "회고"]);
  // 고른 폴더 안의 새 메모는 그 폴더 맨 위에 생긴다.
  await item(page, "업무").click();
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(page.getByLabel("제목", { exact: true })).toBeFocused();
  await page.keyboard.type("새 계획");
  await expect.poll(order).toEqual(["분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "새 계획", "회의", "주간 회의", "장보기", "회고"]);
  // 순서는 DB에 남아 다시 열어도 그대로다.
  await expect.poll(async () => ((await saved(page)).items as Array<{ title: string; position: number | null }>).find((entry) => entry.title === "새 계획")?.position ?? null).not.toBeNull();
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect.poll(order).toEqual(["분기 계획", "아이디어", "메모 앱 아이콘 아이디어", "업무", "새 계획", "회의", "주간 회의", "장보기", "회고"]);
  expect(errors).toEqual([]);
});

test("메모 창: 끌어서·메뉴로 다른 폴더로 옮기고, 지운 폴더를 되살린다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"] });
  const notes = page.locator(win("notes"));
  await expect(item(page, "주간 회의")).toHaveAttribute("aria-level", "3");
  // 제목이 없는 메모는 본문 첫 줄이 이름이 된다.
  await expect(item(page, "메모 앱 아이콘 아이디어")).toHaveAttribute("aria-level", "2");

  // 끌어서 폴더에 놓는다.
  await item(page, "장보기").dragTo(item(page, "아이디어"));
  await expect(item(page, "장보기")).toHaveAttribute("aria-level", "2");
  // 폴더 안의 메모 위에 놓으면 그 메모 옆(그 메모가 있는 폴더)으로 들어간다.
  await item(page, "분기 계획").dragTo(item(page, "회고"));
  await expect(item(page, "분기 계획")).toHaveAttribute("aria-level", "3");
  // 폴더를 제 하위 폴더로는 옮길 수 없다.
  await item(page, "업무").dragTo(item(page, "회의"));
  await expect(item(page, "업무")).toHaveAttribute("aria-level", "1");
  await expect(item(page, "회의")).toHaveAttribute("aria-level", "2");

  // 오른쪽 클릭 메뉴 → 다른 폴더로 이동… → 최상위.
  await item(page, "회고").click({ button: "right" });
  await page.getByRole("menuitem", { name: "다른 폴더로 이동…" }).click();
  const target = page.getByRole("menuitemradio", { name: "최상위" });
  await expect(target).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "회의" })).toHaveAttribute("aria-checked", "true");
  await target.click();
  await expect(item(page, "회고")).toHaveAttribute("aria-level", "1");
  await expect(item(page, "회고")).toBeFocused();
  // 폴더를 옮길 때 제 안의 폴더는 고를 수 없다.
  await item(page, "업무").click({ button: "right" });
  await page.getByRole("menuitem", { name: "다른 폴더로 이동…" }).click();
  await expect(page.getByRole("menuitemradio", { name: "회의" })).toBeDisabled();
  await page.getByRole("menuitemradio", { name: "아이디어" }).click();
  await expect(item(page, "업무")).toHaveAttribute("aria-level", "2");
  await expect(item(page, "주간 회의")).toHaveAttribute("aria-level", "4");

  // 폴더를 지우면 안의 메모도 함께 지워지고, 실행 취소로 되살린다.
  await item(page, "아이디어").click();
  await page.keyboard.press("Delete");
  await expect(notes.getByRole("treeitem")).toHaveText([/^회고$/]);
  const undo = notes.locator(".notes-undo");
  await expect(undo).toContainText("‘아이디어’ 폴더와 메모 4개를 삭제했습니다.");
  await undo.getByRole("button", { name: "실행 취소" }).click();
  await expect(undo).toHaveCount(0);
  await expect(item(page, "주간 회의")).toHaveAttribute("aria-level", "4");
  await expect(item(page, "아이디어")).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => (await saved(page))?.items?.length).toBe(SAMPLE.length);
  expect(errors).toEqual([]);
});

test("메모 창: 키보드로 트리를 다루고 검색한다", async ({ page }) => {
  await seed(page, SAMPLE);
  const notes = page.locator(win("notes"));
  // 처음에는 폴더가 접혀 있다.
  await expect(notes.getByRole("treeitem")).toHaveCount(3);
  await item(page, "업무").focus();
  await page.keyboard.press("ArrowRight");
  await expect(item(page, "업무")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowRight");
  await expect(item(page, "회의")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "분기 계획")).toBeFocused();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("분기 계획");
  await page.keyboard.press("ArrowLeft");
  await expect(item(page, "업무")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(item(page, "업무")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("End");
  await expect(item(page, "장보기")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  // F2로 이름을 고치고 Esc로 취소한다.
  await item(page, "아이디어").click();
  await page.keyboard.press("F2");
  await expect(notes.getByLabel("폴더 이름")).toBeFocused();
  await page.keyboard.type("버릴 이름");
  await page.keyboard.press("Escape");
  await expect(item(page, "아이디어")).toBeFocused();
  await page.keyboard.press("F2");
  await notes.getByLabel("폴더 이름").fill("생각");
  await page.keyboard.press("Enter");
  await expect(item(page, "생각")).toBeFocused();

  // 검색은 제목·본문·폴더 이름에서 찾고 위치를 함께 보인다.
  const search = notes.getByLabel("메모 검색");
  await search.fill("끌어서");
  const results = notes.locator(".notes-result");
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText("주간 회의");
  await expect(results.first()).toContainText("업무 › 회의");
  await results.first().click();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("주간 회의");
  await search.fill("없는 낱말");
  await expect(notes.locator(".notes-tree-empty")).toContainText("일치하는 메모가 없습니다");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(item(page, "주간 회의")).toHaveAttribute("aria-selected", "true");
});

test("메모 창: 깨진 저장본도 열린다(순환·없는 부모·모양이 틀린 항목)", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, [
    { id: "a", kind: "folder", parentId: "b", name: "가" },
    { id: "b", kind: "folder", parentId: "a", name: "나" },
    { id: "lost", kind: "note", parentId: "missing", title: "길 잃은 메모" },
    { id: "under-note", kind: "note", parentId: "lost", title: "메모 아래 메모" },
    { id: "", kind: "note", parentId: null, title: "아이디 없음" },
    { id: "odd", kind: "folder" as "note", parentId: null, name: "" },
  ], { selected: "nope", expanded: ["a", "lost", 3] });
  const notes = page.locator(win("notes"));
  // 순환은 끊겨 하나가 최상위로 오르고, 부모가 없거나 메모인 항목도 최상위로 온다.
  await expect(item(page, "길 잃은 메모")).toHaveAttribute("aria-level", "1");
  await expect(item(page, "메모 아래 메모")).toHaveAttribute("aria-level", "1");
  await expect(notes.getByRole("treeitem", { name: "아이디 없음" })).toHaveCount(0);
  await expect(item(page, "새 폴더")).toHaveAttribute("aria-level", "1");
  const levels = await notes.locator('.tree-item[data-kind="folder"]').evaluateAll((rows) => rows.map((row) => `${row.getAttribute("aria-label")}:${row.getAttribute("aria-level")}`));
  expect(levels.filter((entry) => entry.endsWith(":1")).length).toBeGreaterThanOrEqual(2);
  await expect(notes.locator(".notes-footer")).toContainText("메모 2개 · 폴더 3개");
  expect(errors).toEqual([]);
});

test("메모 창: 위쪽 서식 도구로 서식을 넣으면 아래 입력 창에 보이고 Markdown으로 저장된다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // CSP 위반(편집기가 인라인 <style>을 넣는 등)도 콘솔 오류로 잡는다.
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await seed(page, [
    { id: "n", kind: "note", parentId: null, title: "서식 연습", body: "" },
    { id: "untitled", kind: "note", parentId: null, title: "", body: "## 굵은 **제목** 메모\n\n- [ ] 첫 할 일" },
  ], { selected: "n" });
  const notes = page.locator(win("notes"));
  const toolbar = notes.getByRole("toolbar", { name: "서식" });
  const body = page.locator("#note-body");
  const stored = async () => (await saved(page))?.items?.find((entry: { id: string }) => entry.id === "n")?.body as string | undefined;
  // 트리 이름은 Markdown 기호를 걷어 낸 첫 줄이다.
  await expect(item(page, "굵은 제목 메모")).toBeVisible();
  // 서식 도구는 입력 창 위에 있다.
  await expect(toolbar).toBeVisible();
  const bar = await toolbar.boundingBox();
  const input = await body.boundingBox();
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(input!.y);
  // 툴팁은 화살표 없는 유리 말풍선이라 글자를 덮는 것이 없고, 단추와 겹치지 않게 떨어져 뜬다.
  const tableTool = toolbar.getByRole("button", { name: "표 넣기" });
  await tableTool.hover();
  const tip = page.locator('[data-slot="tooltip-content"]');
  await expect(tip).toHaveText("표 넣기");
  await expect(tip.locator("svg")).toHaveCount(0);
  // 툴팁이 나타나며 움직이는 동안의 좌표 대신, 단추와 떨어진 최종 위치를 확인한다.
  await expect.poll(async () => {
    const [tipBox, toolBox] = await Promise.all([tip.boundingBox(), tableTool.boundingBox()]);
    return !!tipBox && !!toolBox && (tipBox.y + tipBox.height <= toolBox.y || tipBox.y >= toolBox.y + toolBox.height);
  }).toBe(true);
  const toolBox = await tableTool.boundingBox();
  // Radix는 트리거를 떠난 뒤의 포인터 이동으로 닫으므로 실제 마우스처럼 여러 번에 나눠 옮긴다.
  await page.mouse.move(toolBox!.x, toolBox!.y + 200, { steps: 8 });
  await expect(tip).toHaveCount(0);

  await body.click();
  const heading = toolbar.getByRole("button", { name: "제목 1" });
  await expect(toolbar.getByRole("button", { name: "본문 텍스트" })).toHaveAttribute("aria-pressed", "true");
  await heading.click();
  await page.keyboard.type("회의 요약");
  await expect(body.locator("h1")).toHaveText("회의 요약");
  await expect(heading).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  const bold = toolbar.getByRole("button", { name: "굵게" });
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.type("중요");
  await bold.click();
  await page.keyboard.type(" 그리고 ");
  await page.keyboard.press("Control+i");
  await page.keyboard.type("기울임");
  await page.keyboard.press("Control+i");
  await expect(body.locator("strong")).toHaveText("중요");
  await expect(body.locator("em")).toHaveText("기울임");
  await page.keyboard.press("Enter");
  await toolbar.getByRole("button", { name: "체크리스트" }).click();
  await page.keyboard.type("할 일");
  await expect(body.locator('ul[data-type="taskList"] > li')).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  // 글자를 고르고 링크를 넣는다. 프로토콜이 없으면 https를 붙인다.
  await page.keyboard.type("문서");
  await page.keyboard.press("Shift+Home");
  await toolbar.getByRole("button", { name: "링크" }).click();
  const url = page.getByLabel("링크 주소");
  await expect(url).toBeFocused();
  await url.fill("tiptap.dev");
  await url.press("Enter");
  await expect(body.locator("a")).toHaveAttribute("href", "https://tiptap.dev");
  await expect(url).toHaveCount(0);
  await expect(body).toBeFocused();
  // Ctrl+K도 링크 칸을 연다.
  await page.keyboard.press("Control+k");
  await expect(url).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(url).toHaveCount(0);
  // 링크 칸이 닫히고 편집기가 초점을 되찾은 뒤에 이어서 친다(그 전에 친 키는 링크 칸으로 간다).
  await expect(body).toBeFocused();
  await expect.poll(stored).toContain("[문서](https://tiptap.dev)");
  const markdown = (await stored())!;
  expect(markdown).toContain("# 회의 요약");
  expect(markdown).toContain("**중요** 그리고 *기울임*");
  expect(markdown).toContain("- [ ] 할 일");

  // 표 넣기 → 표 안에서는 행·열 편집 목록.
  // 편집기는 커서 이동을 selectionchange로 늦게 받으므로, 선택(링크 글자)이 접힌 것을 확인한 뒤 줄을 바꾼다.
  await page.keyboard.press("End");
  await expect.poll(() => page.evaluate(() => document.getSelection()?.isCollapsed)).toBe(true);
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await expect(body.locator("a")).toHaveText("문서");
  await toolbar.getByRole("button", { name: "표 넣기" }).click();
  await expect(body.locator("table tr")).toHaveCount(3);
  await toolbar.getByRole("button", { name: "표 편집" }).click();
  await page.getByRole("menuitem", { name: "아래에 행 추가" }).click();
  await expect(body.locator("table tr")).toHaveCount(4);
  await toolbar.getByRole("button", { name: "표 편집" }).click();
  await page.getByRole("menuitem", { name: "표 삭제" }).click();
  await expect(body.locator("table")).toHaveCount(0);

  // Markdown 보기: 원문을 직접 고치고 서식 보기로 돌아오면 그대로 보인다. 보기만 바꿔서는 원문이 바뀌지 않는다.
  await toolbar.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = page.locator("textarea#note-body");
  await expect(source).toHaveValue(/\[문서\]\(https:\/\/tiptap\.dev\)/);
  await expect(bold).toBeDisabled();
  const raw = "## 원문에서 고침\n\n- [x] 끝난 일\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst a = 1;\n```";
  await source.fill(raw);
  await expect.poll(stored).toBe(raw);
  await toolbar.getByRole("button", { name: "서식", exact: true }).click();
  await expect(body.locator("h2")).toHaveText("원문에서 고침");
  await expect(body.locator('ul[data-type="taskList"] input[type="checkbox"]')).toBeChecked();
  await expect(body.locator("table th")).toHaveText(["가", "나"]);
  await expect(body.locator("pre code")).toHaveText("const a = 1;");
  expect(await stored()).toBe(raw);
  // 체크 상자를 누르면 원문도 바뀐다.
  await body.locator('ul[data-type="taskList"] input[type="checkbox"]').click();
  await expect.poll(stored).toContain("- [ ] 끝난 일");

  // .md 파일로 내려받으면 제목이 맨 위 제목 1로 들어간다.
  const [download] = await Promise.all([page.waitForEvent("download"), toolbar.getByRole("button", { name: "Markdown 파일로 저장" }).click()]);
  expect(download.suggestedFilename()).toBe("서식 연습.md");
  const file = readFileSync((await download.path())!, "utf8");
  expect(file.startsWith("# 서식 연습\n\n## 원문에서 고침\n")).toBe(true);
  // 편집기가 인라인 <style>을 넣지 않는다(CSP style-src 'self').
  expect(await page.locator("style[data-tiptap-style]").count()).toBe(0);
  expect(errors).toEqual([]);
});

type DropFile = { name: string; text?: string; bytes?: number[]; type?: string };
/** 탐색기에서 파일을 끌어 놓듯 element의 (fx, fy) 비율 자리에 dragenter·dragover·drop을 차례로 보낸다. fy가 "line1"이면 글 칸의 첫 줄 높이다.
 *  stop이 "over"면 놓기 전에 멈춘다. */
async function dropFiles(target: Locator, files: DropFile[], at: { fx?: number; fy?: number | "line1" } = {}, stop: "over" | "drop" = "drop") {
  await target.evaluate((element, [list, fx, fy, end]) => {
    const data = new DataTransfer();
    for (const file of list) data.items.add(new File([file.bytes ? new Uint8Array(file.bytes) : file.text ?? ""], file.name, { type: file.type ?? "" }));
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const y = fy === "line1" ? rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2 : rect.top + rect.height * fy;
    const init = { bubbles: true, cancelable: true, dataTransfer: data, clientX: rect.left + rect.width * fx, clientY: y };
    element.dispatchEvent(new DragEvent("dragenter", init));
    element.dispatchEvent(new DragEvent("dragover", init));
    if (end === "drop") element.dispatchEvent(new DragEvent("drop", init));
  }, [files, at.fx ?? 0.5, at.fy ?? 0.5, stop] as const);
}

test("메모 창: 트리에 끌어 놓은 txt·md 파일은 그 자리에 메모가 되고, 본문 칸에 놓으면 내용만 들어간다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"] });
  const notes = page.locator(win("notes"));
  const order = () => notes.getByRole("treeitem").evaluateAll((rows) => rows.map((row) => `${row.getAttribute("aria-level")}:${row.getAttribute("aria-label")}`));
  const stored = async (title: string) => ((await saved(page)).items as Array<{ title: string; body: string; parentId: string | null }>).find((entry) => entry.title === title);

  // 폴더 가운데로 끌고 오면 그 폴더가 놓을 곳으로 보이고, 놓으면 파일마다 메모가 그 폴더 맨 위에 파일 순서대로 생긴다.
  // txt는 파일 이름이 제목이고, md가 제목 1로 시작하면 그 줄이 제목이 된다. 첫 메모가 열린다.
  const files: DropFile[] = [
    { name: "할 일.txt", text: "﻿출시 전 점검\r\n- 아이콘 확인\r\n", type: "text/plain" },
    { name: "agenda.md", text: "# 3분기 회의\n\n- 주제 **정리**\n" },
  ];
  await dropFiles(item(page, "회의"), files, {}, "over");
  await expect(item(page, "회의")).toHaveAttribute("data-drop", "");
  await dropFiles(item(page, "회의"), files);
  await expect.poll(order).toEqual(["1:아이디어", "2:메모 앱 아이콘 아이디어", "1:업무", "2:회의", "3:할 일", "3:3분기 회의", "3:주간 회의", "3:회고", "2:분기 계획", "1:장보기"]);
  await expect(item(page, "회의")).not.toHaveAttribute("data-drop", "");
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("할 일");
  await expect(notes.locator(".notes-undo")).toContainText("메모 2개를 만들었습니다");
  await expect.poll(async () => await stored("할 일")).toMatchObject({ parentId: "f-meet", body: "출시 전 점검\n- 아이콘 확인" });
  await expect.poll(async () => await stored("3분기 회의")).toMatchObject({ parentId: "f-meet", body: "- 주제 **정리**" });

  // 메모 행의 아래쪽 가장자리에 놓으면 그 뒤에 끼운다. BOM 없는 CP949(Windows 메모장) 파일도 읽고, 깨진 그림은 까닭을 알리고 나머지만 넣는다.
  await dropFiles(item(page, "장보기"), [
    { name: "메모장.txt", bytes: [0xc7, 0xd1, 0xb1, 0xdb, 0x20, 0xb8, 0xde, 0xb8, 0xf0] },
    { name: "사진.png", bytes: [0x89, 0x50, 0x4e, 0x47], type: "image/png" },
  ], { fx: 0.3, fy: 0.9 });
  await expect.poll(order).toEqual(["1:아이디어", "2:메모 앱 아이콘 아이디어", "1:업무", "2:회의", "3:할 일", "3:3분기 회의", "3:주간 회의", "3:회고", "2:분기 계획", "1:장보기", "1:메모장"]);
  await expect(notes.locator(".notes-undo")).toContainText("‘사진.png’을(를) 넣지 못했습니다");
  await expect(notes.locator(".notes-undo")).toContainText("나머지 1개는 넣었습니다.");
  await expect.poll(async () => (await stored("메모장"))?.body).toBe("한글 메모");
  // 어떤 파일을 끌고 와도 놓을 곳을 보이고(끄는 동안에는 내용을 볼 수 없다), 내용이 PDF가 아닌 .pdf는 글로 읽지 않고 안내만 한다.
  await dropFiles(item(page, "업무"), [{ name: "사진.png", bytes: [0x89, 0x50], type: "image/png" }], {}, "over");
  await expect(item(page, "업무")).toHaveAttribute("data-drop", "");
  await dropFiles(item(page, "업무"), [{ name: "보고서.pdf", bytes: [0x25, 0x50, 0x44, 0x46], type: "" }]);
  await expect(notes.locator(".notes-undo")).toContainText("PDF 파일이 아니거나 손상됐습니다.");
  await expect(item(page, "업무")).not.toHaveAttribute("data-drop", "");
  await expect(notes.getByRole("treeitem")).toHaveCount(11);

  // 서식 보기의 본문 칸에 놓으면 파일이 아니라 내용만 놓은 자리에 들어가고, md는 서식으로 보인다.
  await item(page, "장보기").click();
  const prose = notes.locator(".note-prose");
  await expect(prose).toContainText("우유, 달걀, 커피 원두");
  await dropFiles(prose.locator("p").last(), [{ name: "추가.md", text: "# 주말\n\n- **빵**\n- 과일\n" }], { fx: 0.99 });
  await expect(prose.locator("h1")).toHaveText("주말");
  await expect(prose.locator("li strong")).toHaveText("빵");
  await expect(notes.getByRole("treeitem")).toHaveCount(11);
  await expect.poll(async () => (await stored("장보기"))?.body).toMatch(/^우유, 달걀, 커피 원두\n\n# 주말\n\n- \*\*빵\*\*\n- 과일\s*$/);
  await expect(prose).not.toContainText("추가.md");

  // Markdown 보기에서는 놓은 자리(여기서는 첫 줄 끝)에 내용이 글자 그대로 들어간다.
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = notes.locator("textarea#note-body");
  await source.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(0, 0); });
  await dropFiles(source, [{ name: "덧붙임.txt", text: " · **두부**\n\n" }], { fx: 0.97, fy: "line1" });
  await expect(source).toHaveValue(/^우유, 달걀, 커피 원두 · \*\*두부\*\*\n\n# 주말/);
  await expect.poll(async () => (await stored("장보기"))?.body).toMatch(/^우유, 달걀, 커피 원두 · \*\*두부\*\*\n\n# 주말/);
  expect(errors).toEqual([]);
});

/** 탐색기에서 파일을 복사해 target에 초점을 두고 Ctrl+V 한 것처럼 paste를 보낸다. */
async function pasteFiles(target: Locator, files: DropFile[]) {
  await target.evaluate((element, list) => {
    const data = new DataTransfer();
    for (const file of list) data.items.add(new File([file.bytes ? new Uint8Array(file.bytes) : file.text ?? ""], file.name, { type: file.type ?? "" }));
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  }, files);
}

test("메모 창: 탐색기에서 복사한 txt·md 파일을 트리에서 붙여 넣으면 메모가 되고, 본문 칸에서 붙여 넣으면 내용만 들어간다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"] });
  const notes = page.locator(win("notes"));
  const order = () => notes.getByRole("treeitem").evaluateAll((rows) => rows.map((row) => `${row.getAttribute("aria-level")}:${row.getAttribute("aria-label")}`));
  const stored = async (title: string) => ((await saved(page)).items as Array<{ title: string; body: string; parentId: string | null }>).find((entry) => entry.title === title);

  // 폴더를 누르고 붙여 넣으면 그 폴더 맨 위에 파일 순서대로 메모가 생기고 첫 메모가 열린다.
  await item(page, "회의").click();
  await expect(item(page, "회의")).toBeFocused();
  await pasteFiles(item(page, "회의"), [
    { name: "점검.txt", text: "출시 전 점검\r\n- 아이콘\r\n", type: "text/plain" },
    { name: "agenda.md", text: "# 3분기 회의\n\n- 주제\n" },
  ]);
  await expect.poll(order).toEqual(["1:아이디어", "2:메모 앱 아이콘 아이디어", "1:업무", "2:회의", "3:점검", "3:3분기 회의", "3:주간 회의", "3:회고", "2:분기 계획", "1:장보기"]);
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("점검");
  await expect.poll(async () => await stored("점검")).toMatchObject({ parentId: "f-meet", body: "출시 전 점검\n- 아이콘" });
  await expect.poll(async () => await stored("3분기 회의")).toMatchObject({ parentId: "f-meet", body: "- 주제" });

  // 메모를 누르고 붙여 넣으면 그 메모 바로 다음에 생긴다. 올릴 수 없는 파일은 안내만 한다.
  await item(page, "분기 계획").click();
  await pasteFiles(item(page, "분기 계획"), [{ name: "예산.md", text: "예산 초안" }]);
  await expect.poll(order).toEqual(["1:아이디어", "2:메모 앱 아이콘 아이디어", "1:업무", "2:회의", "3:점검", "3:3분기 회의", "3:주간 회의", "3:회고", "2:분기 계획", "2:예산", "1:장보기"]);
  await expect.poll(async () => await stored("예산")).toMatchObject({ parentId: "f-work", body: "예산 초안" });
  await item(page, "장보기").click();
  await pasteFiles(item(page, "장보기"), [{ name: "사진.png", bytes: [0x89, 0x50], type: "image/png" }]);
  await expect(notes.locator(".notes-undo")).toContainText("‘사진.png’을(를) 넣지 못했습니다");
  await expect(notes.getByRole("treeitem")).toHaveCount(11);

  // 서식 보기의 본문 칸에서 붙여 넣으면 파일이 아니라 내용만 커서 자리에 들어가고, md는 서식으로 보인다.
  const prose = notes.locator(".note-prose");
  await expect(prose).toContainText("우유, 달걀, 커피 원두");
  await prose.locator("p").last().click();
  await page.keyboard.press("End");
  await pasteFiles(prose, [{ name: "추가.md", text: "\n- **빵**\n- 과일\n" }]);
  await expect(prose.locator("li strong")).toHaveText("빵");
  await expect.poll(async () => (await stored("장보기"))?.body).toMatch(/^우유, 달걀, 커피 원두\n+- \*\*빵\*\*\n- 과일\s*$/);
  await expect(notes.getByRole("treeitem")).toHaveCount(11);

  // Markdown 보기에서도 커서 자리에 글자 그대로 들어간다.
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = notes.locator("textarea#note-body");
  await source.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(0, 0); });
  await pasteFiles(source, [{ name: "머리말.txt", text: "**장보기 목록**\n\n" }]);
  await expect(source).toHaveValue(/^\*\*장보기 목록\*\*우유, 달걀/);
  await expect.poll(async () => (await stored("장보기"))?.body).toMatch(/^\*\*장보기 목록\*\*우유, 달걀, 커피 원두/);
  await expect(notes.getByRole("treeitem")).toHaveCount(11);
  expect(errors).toEqual([]);
});

/** 한 쪽짜리 최소 PDF. xref 오프셋을 계산해 pdf.js가 복구 없이 읽는다. */
function tinyPdf(pages = 1): Buffer {
  const kids = Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`).join(" ");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] >>")];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("스케치: 메모 본문은 흰 종이로 열고 취소하면 원문을 유지하며 PDF만 배경으로 쓴다", async ({ page }) => {
  await seed(page, SAMPLE, { expanded: ["f-work", "f-idea"] });
  const notes = page.locator(win("notes")), canvas = page.locator(".sketch canvas");
  await item(page, "분기 계획").click();
  await notes.getByRole("button", { name: "스케치", exact: true }).click();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-output-width", "1440");
  await expect(page.locator(win("sketch")).getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "스케치 창 닫기" }).click();
  await expect(canvas).toBeHidden();
  expect((await saved(page)).items.find((entry: Seed) => entry.id === "n-plan").body).toBe(SAMPLE.find((entry) => entry.id === "n-plan")!.body);
  await item(page, "아이디어").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), notes.locator("#notes-upload").click()]);
  await chooser.setFiles({ name: "배경.pdf", mimeType: "application/pdf", buffer: tinyPdf(4) });
  await expect(notes.locator(".note-pdf-page canvas").first()).toBeVisible();
  await notes.locator(".note-pdf").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(notes.locator(".viewer-status")).not.toContainText("1 / 4쪽");
  const pageNo = (await notes.locator(".viewer-status").innerText()).split(" ")[0];
  await notes.getByRole("button", { name: "스케치", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-output-height", "240");
  await expect(page.locator('[data-window="sketch"] .titlebar')).toContainText(pageNo + "쪽");
  await page.getByRole("button", { name: "스케치 창 닫기" }).click();
  await expect(notes.getByLabel("파일 이름")).toHaveValue("배경.pdf");
});

for (const mode of ["서식", "Markdown"]) test("메모 본문 스케치: " + mode + " 커서 위치에 그림 한 장을 저장하고 파일은 만들지 않는다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(page, [
    { id: "n-map", kind: "note", parentId: null, title: "이동 경로", body: "출발도착" },
    { id: "n-other", kind: "note", parentId: null, title: "참고", body: "다른 메모" },
  ]);
  const notes = page.locator(win("notes")), sketch = page.locator(win("sketch"));
  const button = (name: string) => sketch.getByRole("button", { name, exact: true });
  await item(page, "이동 경로").click();
  if (mode === "Markdown") await notes.getByRole("button", { name: mode, exact: true }).click();
  const body = notes.locator("#note-body");
  await body.press("Control+Home");
  await body.press("ArrowRight");
  await body.press("ArrowRight");
  await notes.getByRole("button", { name: "스케치", exact: true }).click();
  await expect(sketch.locator("canvas")).toHaveAttribute("data-output-height", "900");
  await expect(button("첨부")).toHaveCount(0);
  await expect(button("저장")).toBeDisabled();
  if (mode === "서식") await shot(sketch, "note-sketch-blank");
  await button("화살표").click();
  const box = (await sketch.locator(".sketch-output").boundingBox())!;
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * .7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .8, box.y + box.height * .3, { steps: 8 });
  await page.mouse.up();
  await expect(button("저장")).toBeEnabled();
  if (mode === "Markdown") {
    // 다른 탭을 보다가 저장해도 스케치를 시작한 원문에 들어간다. 서버 거절 후 재시도해도 중복되지 않는다.
    await item(page, "참고").dispatchEvent("click");
    await expect(body).toHaveValue("다른 메모");
    let reject = true;
    await page.route("**/api/v1/notes", (route) => {
      if (!reject || route.request().method() !== "POST") return route.continue();
      reject = false;
      return route.fulfill({ status: 422, json: {} });
    });
    await button("저장").click();
    await expect(sketch.getByRole("alert")).toContainText("다시 저장");
    await expect(button("별도 파일로 저장")).toBeEnabled();
  } else {
    await page.route("**/api/v1/notes/images", (route) => route.fulfill({ status: 422 }), { times: 1 });
    await page.keyboard.press("Control+s");
    await expect(sketch.getByRole("alert")).toContainText("422");
    await expect(body.locator("img")).toHaveCount(0);
  }
  await button("저장").click();
  await expect(sketch).toBeHidden();
  const stored: Seed[] = (await saved(page)).items;
  expect(stored).toHaveLength(2);
  expect(stored.find((entry) => entry.id === "n-other")!.body).toBe("다른 메모");
  const savedBody = stored.find((entry) => entry.id === "n-map")!.body!;
  expect(savedBody.replace(IMAGE, "그림").replace(/\n/g, "")).toBe("출발그림도착");
  if (mode === "Markdown") {
    await expect(body).toHaveValue("다른 메모");
    await item(page, "이동 경로").click();
    await expect(body).toHaveValue(savedBody);
  } else {
    const image = body.locator("img.note-image");
    await expect(image).toBeVisible();
    expect(await image.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      return [canvas.width, canvas.height, ...rgba.slice(0, 4), rgba.some((value) => value < 200)];
    })).toEqual([1440, 900, 255, 255, 255, 255, true]);
    await shot(notes, "note-sketch-insert");
  }
  expect(errors).toEqual([]);
});

test("메모 창: 올린 소스 코드는 편집기에서 고치고, 그림과 PDF는 읽기 전용으로 본다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"] });
  const notes = page.locator(win("notes"));
  type Stored = { title: string; body: string; parentId: string | null; file?: { format: string; blob?: string; type?: string; size?: number } };
  const stored = async (title: string) => ((await saved(page)).items as Stored[]).find((entry) => entry.title === title);

  // 폴더를 고르고 「파일 올리기」로 고르면 그 폴더 맨 위에 파일마다 메모가 생기고 첫 파일이 열린다.
  await item(page, "아이디어").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), notes.locator("#notes-upload").click()]);
  await chooser.setFiles([
    { name: "app.js", mimeType: "text/javascript", buffer: Buffer.from("// 인사\nconst greet = (name) => `안녕, ${name}`;\n", "utf8") },
    { name: "점.png", mimeType: "image/png", buffer: PIXEL },
    { name: "설계.pdf", mimeType: "application/pdf", buffer: tinyPdf(2) },
  ]);
  await expect(notes.locator(".notes-undo")).toContainText("파일 3개를 올렸습니다.");
  await expect(item(page, "app.js")).toHaveAttribute("aria-level", "2");
  await expect(item(page, "app.js")).toHaveAttribute("data-format", "text");
  await expect(item(page, "점.png")).toHaveAttribute("data-format", "image");
  await expect(item(page, "설계.pdf")).toHaveAttribute("data-format", "pdf");
  await expect.poll(async () => await stored("app.js")).toMatchObject({ parentId: "f-idea", file: { format: "text" } });
  await expect.poll(async () => await stored("점.png")).toMatchObject({ parentId: "f-idea", body: "", file: { format: "image", type: "image/png", size: PIXEL.length } });
  await expect.poll(async () => await stored("설계.pdf")).toMatchObject({ parentId: "f-idea", body: "", file: { format: "pdf", type: "application/pdf" } });

  // 소스 코드: 구문 색과 줄 번호가 있는 편집기에서 고치면 저절로 저장된다. 서식 도구(Markdown 편집기)는 없다.
  const file = notes.locator(".note-file");
  await expect(notes.getByRole("region", { name: "파일 편집" })).toBeVisible();
  await expect(file.getByLabel("파일 이름")).toHaveValue("app.js");
  await expect(file.locator(".note-file-kind")).toHaveText("JavaScript");
  await expect(file.locator(".note-file-lock")).toHaveCount(0);
  // 파일 끝의 줄 바꿈까지 그대로 둔다(마지막 빈 줄이 셋째 줄이다).
  await expect(file.locator(".viewer-code .viewer-line")).toHaveCount(3);
  await expect(file.locator(".viewer-code .hljs-keyword").first()).toHaveText("const");
  await expect(notes.locator(".note-prose")).toHaveCount(0);
  const source = file.locator("textarea#note-body");
  await source.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(element.value.length, element.value.length); });
  await page.keyboard.type("greet('Relay');");
  await expect(file.locator(".viewer-code .viewer-line")).toHaveCount(3);
  await expect.poll(async () => (await stored("app.js"))?.body).toBe("// 인사\nconst greet = (name) => `안녕, ${name}`;\ngreet('Relay');");
  // 이름을 바꾸면 형식 표시와 트리 이름이 따라 바뀌고, 내려받으면 그 이름과 지금 내용으로 받는다.
  await file.getByLabel("파일 이름").fill("greet.ts");
  await expect(file.locator(".note-file-kind")).toHaveText("TypeScript");
  await expect(item(page, "greet.ts")).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), file.getByRole("button", { name: "내려받기" }).click()]);
  expect(download.suggestedFilename()).toBe("greet.ts");
  expect(readFileSync((await download.path())!, "utf8")).toContain("greet('Relay');");

  // 그림: 읽기 전용 표시와 확대·축소 도구만 있고 입력칸은 이름뿐이다.
  await item(page, "점.png").click();
  await expect(notes.getByRole("region", { name: "파일 보기" })).toBeVisible();
  await expect(file.locator(".note-file-lock")).toHaveText("읽기 전용");
  await expect(file.locator(".note-file-kind")).toHaveText("PNG 이미지");
  await expect(file.locator(".viewer-image-box[data-ready] img")).toBeVisible();
  await expect(file.locator("textarea")).toHaveCount(0);
  const blob = (await stored("점.png"))!.file!.blob!;
  expect(await file.locator(".viewer-image-box img").getAttribute("src")).toBe(`/api/v1/notes/files/${blob}`);

  // PDF: 쪽마다 그려 세로로 잇고, 아래에 쪽 수를 보인다.
  await item(page, "설계.pdf").click();
  await expect(file.locator(".note-file-lock")).toHaveText("읽기 전용");
  await expect(file.locator(".note-pdf-page")).toHaveCount(2);
  await expect(file.locator(".note-pdf-page canvas").first()).toBeVisible();
  await expect(file.locator(".viewer-status")).toContainText("2쪽");

  // 폴더 보기에는 파일 카드(그림은 축소 그림)가 보이고, 새로 고쳐도 파일 메모로 남는다.
  await item(page, "아이디어").click();
  await expect(notes.locator('.note-card[data-kind="file"]')).toHaveCount(3);
  await expect(notes.locator('.note-card[data-format="image"] .note-card-thumb img')).toBeVisible();
  await expect(notes.locator(".folder-head p")).toHaveText("메모 1개 · 파일 3개");
  await page.reload();
  await expect(page.locator(win("notes"))).toBeVisible();
  await expect(item(page, "greet.ts")).toHaveAttribute("data-format", "text");
  await expect(item(page, "점.png")).toHaveAttribute("data-format", "image");
  await expect(item(page, "설계.pdf")).toHaveAttribute("data-format", "pdf");
  expect(errors).toEqual([]);
});

test("메모 창: 예전 평문 메모는 줄바꿈을 지키고, 열어 보기만 해서는 원문이 바뀌지 않는다", async ({ page }) => {
  const plain = "잘된 점: 세션 인계가 빨라짐\n아쉬운 점: 검색 범위\n- 다음에 할 일";
  await seed(page, [{ id: "old", kind: "note", parentId: null, title: "회고", body: plain }], { selected: "old" });
  const body = page.locator("#note-body");
  await expect(body.locator("br")).toHaveCount(1);
  await expect(body.locator("p").first()).toContainText("잘된 점: 세션 인계가 빨라짐");
  await expect(body.locator("ul li")).toHaveText(["다음에 할 일"]);
  await expect.poll(async () => (await saved(page)).items[0]?.body).toBe(plain);
  await page.waitForTimeout(600);
  expect((await saved(page)).items[0].body).toBe(plain);
});

test("메모 창: 메모는 Relay DB에 저장되어 다른 브라우저에서도 같고, 예전 브라우저 저장본은 DB로 옮긴다", async ({ page, browser }) => {
  // 예전 저장본(브라우저에만 있던 메모)은 처음 연결될 때 DB로 올라가고 원본은 백업으로 남는다.
  await seed(page, SAMPLE.slice(0, 3), { selected: "f-work" });
  await expect.poll(async () => (await saved(page)).items.length).toBe(3);
  expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("relay-notes-v1-backup"))).toContain("f-work");
  await expect(page.locator(win("notes")).locator(".notes-sync")).toHaveText("Relay DB에 저장됨");
  // 다른 브라우저(저장소가 다른 새 컨텍스트)에서도 같은 메모가 보인다.
  const other = await browser.newContext();
  const second = await other.newPage();
  try {
    await ready(second);
    await second.locator(dock("메모")).click();
    await expect(second.getByRole("treeitem", { name: "업무", exact: true })).toBeVisible();
    // 그 브라우저에서 만든 메모가 처음 창에도 나타난다(3초마다 저장 번호를 확인한다).
    await second.locator(win("notes")).getByRole("button", { name: "새 메모" }).first().click();
    await expect(second.getByLabel("제목", { exact: true })).toBeFocused();
    await second.keyboard.type("다른 창에서 쓴 메모");
    await expect(second.locator(win("notes")).locator(".notes-sync")).toHaveText("Relay DB에 저장됨");
    await expect(item(page, "다른 창에서 쓴 메모")).toBeVisible({ timeout: 10000 });
  } finally { await other.close(); }
  // 서버를 다시 띄워도(같은 저장소) 그대로다.
  await page.reload();
  await expect(item(page, "다른 창에서 쓴 메모")).toBeVisible();
});

test("메모 창: 메모·폴더 ID를 복사해 AI 에이전트에 넘기고, 에이전트가 relay memo로 읽어 메모 API로 고친 내용이 열린 편집기에 보인다", async ({ page, context, request }) => {
  await grantClipboard(context);
  await seed(page, SAMPLE, { selected: "n-weekly", expanded: ["f-work", "f-meet"] });
  await expect.poll(async () => (await saved(page)).items.length).toBe(SAMPLE.length);
  const notes = page.locator(win("notes"));
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  // 왼쪽 트리에서 메모를 우클릭하면 「메모 ID 복사」, 폴더는 「폴더 ID 복사」가 있다. 클립보드에는 참조해 달라는 한 줄과 ID가 들어간다.
  await item(page, "회고").click({ button: "right" });
  await page.getByRole("menuitem", { name: "메모 ID 복사" }).click();
  await expect.poll(clipboard).toBe("Relay 메모를 참조해 주세요. 메모 ID: n-retro");
  await expect(notes.locator(".notes-undo")).toContainText("메모 ID를 복사했습니다");
  await item(page, "회의").click({ button: "right" });
  await page.getByRole("menuitem", { name: "폴더 ID 복사" }).click();
  await expect.poll(clipboard).toBe("Relay 메모 폴더를 참조해 주세요. 폴더 ID: f-meet");
  // 오른쪽 내용 막대의 「ID 복사」 단추와, 막대를 우클릭해 여는 메뉴도 같다.
  await item(page, "주간 회의").click();
  await notes.getByRole("button", { name: "메모 ID 복사" }).click();
  await expect.poll(clipboard).toBe("Relay 메모를 참조해 주세요. 메모 ID: n-weekly");
  await item(page, "업무").click();
  await notes.locator(".folder-view .notes-content-bar").click({ button: "right", position: { x: 8, y: 8 } });
  await page.getByRole("menuitem", { name: "폴더 ID 복사" }).click();
  await expect.poll(clipboard).toBe("Relay 메모 폴더를 참조해 주세요. 폴더 ID: f-work");
  await item(page, "주간 회의").click();

  // 에이전트는 받은 ID로 읽는다. 폴더는 그 아래 메모를 본문까지 함께 받는다.
  const found = cli(["memo", "--find", "n-weekly"]);
  expect(found.item).toMatchObject({ id: "n-weekly", kind: "note", parentId: "f-meet", title: "주간 회의" });
  expect(found.path.map((folder: { name: string }) => folder.name)).toEqual(["업무", "회의"]);
  expect(cli(["memo", "--find", "f-meet"]).items.map((entry: { item: { id: string } }) => entry.item.id).sort()).toEqual(["n-retro", "n-weekly"]);
  expect(cli(["memo", "--search", "세션 인계", "--mode", "exact"]).items.map((hit: { id: string }) => hit.id)).toEqual(["n-retro"]);
  // relay-memo 스킬이 안내하는 요청 그대로 고친다. 열어 둔 편집기는 저장 번호를 보고 몇 초 안에 새 본문을 그린다.
  const response = await request.post(`${env.url}/api/v1/notes`, { headers: { Origin: env.url, "Content-Type": "application/json" },
    data: JSON.stringify({ upserts: [{ ...found.item, body: `${found.item.body}\n- 에이전트가 더한 줄`, updatedAt: Date.now() }], deletes: [] }) });
  expect(response.status()).toBe(200);
  await expect(notes.locator(".note-prose")).toContainText("에이전트가 더한 줄", { timeout: 10000 });
  await expect(notes.locator(".notes-sync")).toHaveText("Relay DB에 저장됨");
  expect((await saved(page)).items.find((entry: { id: string }) => entry.id === "n-weekly").body).toBe(`${found.item.body}\n- 에이전트가 더한 줄`);
});

test("메모 창: 모든 메모를 JSON 파일로 내보내고, 다른 PC에서 고친 파일을 가져와 합친다", async ({ page }) => {
  await seed(page, SAMPLE.slice(0, 4), { expanded: ["f-work", "f-meet"] });
  await expect.poll(async () => (await saved(page)).items.length).toBe(4);
  const notes = page.locator(win("notes"));
  const toast = notes.locator(".notes-undo");
  const menu = async () => {
    await notes.getByRole("button", { name: "내보내기·가져오기" }).click();
    await expect(page.getByRole("menuitem", { name: "모든 메모 내보내기" })).toBeVisible();
  };
  await menu();
  await shot(page, "notes-transfer-menu");
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "모든 메모 내보내기" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^relay-notes-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(readFileSync((await file.path())!, "utf8")) as { format: string; items: Array<Record<string, unknown>> };
  expect(exported).toMatchObject({ format: "relay-notes", schemaVersion: 1 });
  expect(exported.items.map((entry) => entry.id).sort()).toEqual(["f-idea", "f-meet", "f-work", "n-weekly"]);
  await expect(toast).toContainText(`‘${file.suggestedFilename()}’ 내보내기 완료 · 메모 1개 · 폴더 3개`);
  await expect(notes.getByRole("button", { name: "내보내기·가져오기" })).toBeFocused();

  // 다른 PC에서 주간 회의를 더 나중에 고치고 새 메모를 하나 더한 파일. 폴더 셋은 그대로다.
  const changed = { ...exported, items: [
    ...exported.items.map((entry) => (entry.id === "n-weekly" ? { ...entry, body: "다른 PC에서 고친 본문", updatedAt: Number(entry.updatedAt) + 3_600_000 } : entry)),
    { id: "n-moved", kind: "note", parentId: "f-idea", title: "다른 PC 메모", body: "옮겨 온 메모", createdAt: Date.now(), updatedAt: Date.now() },
  ] };
  await menu();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "메모 가져오기…" }).click();
  await (await chooser).setFiles({ name: "relay-notes-other.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
  await expect(toast).toContainText("‘relay-notes-other.json’ 가져오기 완료 · 추가 1 · 갱신 1 · 그대로 3");
  await item(page, "아이디어").click();
  await expect(item(page, "다른 PC 메모")).toBeVisible();
  await item(page, "주간 회의").click();
  await expect(page.getByLabel("본문", { exact: true })).toContainText("다른 PC에서 고친 본문");
  await shot(page, "notes-import");

  // 같은 파일을 다시 가져오면 바뀌는 것이 없다. 형식이 틀린 파일은 아무것도 바꾸지 않고 이유를 알린다.
  await page.locator("#notes-import-file").setInputFiles({ name: "again.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
  await expect(toast).toContainText("‘again.json’의 항목이 이미 모두 있습니다 · 그대로 5");
  await page.locator("#notes-import-file").setInputFiles({ name: "sessions.json", mimeType: "application/json", buffer: Buffer.from('{"schemaVersion":1,"items":[]}') });
  await expect(notes.locator(".notes-undo[data-tone=error]")).toContainText("가져오지 못했습니다: Relay에서 내보낸 메모 파일이 아닙니다.");
  await page.locator("#notes-import-file").setInputFiles({ name: "memo.txt", mimeType: "text/plain", buffer: Buffer.from("그냥 글") });
  await expect(notes.locator(".notes-undo[data-tone=error]")).toContainText("JSON 파일이 아닙니다");
  await shot(page, "notes-import-error");
  expect((await saved(page)).items).toHaveLength(5);
});

test("메모 창: 빈 메모장에서 다른 PC의 메모 파일을 가져온다", async ({ page }) => {
  await ready(page);
  await page.locator(dock("메모")).click();
  const notes = page.locator(win("notes"));
  await expect(notes.getByRole("button", { name: "가져오기", exact: true })).toBeVisible();
  const now = Date.now();
  const file = { format: "relay-notes", schemaVersion: 1, exportedAt: new Date(now).toISOString(), items: [
    { id: "f-home", kind: "folder", parentId: null, name: "집", createdAt: now, updatedAt: now },
    { id: "n-list", kind: "note", parentId: "f-home", title: "할 일", body: "- [ ] 화분 물 주기", createdAt: now, updatedAt: now },
  ] };
  const chooser = page.waitForEvent("filechooser");
  await notes.getByRole("button", { name: "가져오기", exact: true }).click();
  await (await chooser).setFiles({ name: "home.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await expect(notes.locator(".notes-undo")).toContainText("‘home.json’ 가져오기 완료 · 추가 2 · 갱신 0 · 그대로 0");
  await item(page, "집").click();
  await expect(item(page, "할 일")).toBeVisible();
  expect((await saved(page)).items).toHaveLength(2);
});

test("메모 창: 본문이 창보다 길면 내용 패널은 창 안에 머물고 본문 영역이 스크롤된다", async ({ page }) => {
  const body = Array.from({ length: 80 }, (_, index) => `${index + 1}번째 줄: 긴 메모의 본문`).join("\n\n");
  await seed(page, [{ id: "long", kind: "note", parentId: null, title: "긴 메모", body }], { selected: "long" });
  const notes = page.locator(win("notes"));
  const scroll = notes.locator(".note-scroll");
  const last = notes.locator("#note-body p").last();
  await expect(last).toContainText("80번째 줄");
  for (const mode of ["서식", "Markdown"]) {
    await notes.getByRole("button", { name: mode, exact: true }).click();
    // 내용 패널이 본문 높이만큼 늘어나 창 밖으로 잘리지 않는다.
    const [main, content] = await Promise.all([notes.locator("#notes-main").boundingBox(), notes.locator(".notes-content").boundingBox()]);
    expect(content!.y + content!.height).toBeLessThanOrEqual(main!.y + main!.height + 1);
    expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight + 200)).toBe(true);
    await scroll.hover();
    await page.mouse.wheel(0, 20000);
    await expect.poll(() => scroll.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1)).toBe(true);
    await scroll.evaluate((el) => { el.scrollTop = 0; });
  }
  await expect(page.getByLabel("본문", { exact: true })).toHaveValue(/80번째 줄/);
});

test("메모 창: 좁은 화면에서는 목록과 내용을 번갈아 보인다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, SAMPLE, { expanded: ["f-work"] });
  const notes = page.locator(win("notes"));
  await expect(notes.locator(".notes-sidebar")).toBeVisible();
  await expect(notes.locator(".notes-content")).toBeHidden();
  await item(page, "분기 계획").click();
  await expect(notes.locator(".notes-sidebar")).toBeHidden();
  await expect(page.getByLabel("본문", { exact: true })).toBeVisible();
  await notes.getByRole("button", { name: "목록", exact: true }).click();
  await expect(notes.locator(".notes-sidebar")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, "notes-mobile");
});

test("메모 창: 새 창으로 열면 메모만 담은 별도 창이 뜨고, 고친 내용·테마가 바탕화면 창과 바로 맞으며 다시 누르면 그 창을 앞으로 가져온다", async ({ page, context }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work"], selected: "n-plan" });
  const notes = page.locator(win("notes"));
  await expect(notes.locator("#note-title")).toHaveValue("분기 계획");

  // 보던 메모가 별도 창에 그대로 열리고, 바탕화면 안의 메모 창은 닫힌다(두 곳에서 같은 메모를 고치지 않게).
  const opening = page.waitForEvent("popup");
  await notes.getByRole("button", { name: "새 창으로 열기" }).click();
  const popup = await opening;
  popup.on("pageerror", (error) => errors.push(`별도 창: ${error.message}`));
  await expect(notes).toBeHidden();
  expect(new URL(popup.url()).search).toBe("?window=notes");
  const popped = popup.locator(win("notes"));
  await expect(popped).toHaveAttribute("data-popout", "");
  await expect(popped).toHaveAttribute("data-focused", "");
  await expect(popped.locator("#note-title")).toHaveValue("분기 계획");
  // 작업 표시줄·창 제목은 메모 제목이 아니라 앱 이름이다.
  await expect(popup).toHaveTitle("메모");
  await expect(item(popup, "분기 계획")).toHaveAttribute("aria-selected", "true");

  // 별도 창에는 메모 하나만 있다: 메뉴바·Dock·창 안 조작 버튼(닫기 등)이 없고, 창 전체를 채운다.
  await expect(popup.locator(".menubar")).toHaveCount(0);
  await expect(popup.locator(".dock")).toHaveCount(0);
  await expect(popped.locator(".window-controls")).toHaveCount(0);
  await expect(popped.getByRole("button", { name: "새 창으로 열기" })).toHaveCount(0);
  const [frame, viewport] = [await popped.locator(".window-frame").boundingBox(), popup.viewportSize()!];
  expect(frame).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  // 상단바를 끌어도 창이 화면 안에서 움직이지 않는다(옮기기는 운영체제 창이 맡는다).
  await popped.locator(".titlebar").hover({ position: { x: 240, y: 20 } });
  await popup.mouse.down(); await popup.mouse.move(400, 300, { steps: 4 }); await popup.mouse.up();
  expect(await popped.locator(".window-frame").boundingBox()).toEqual(frame);

  // 별도 창에서 고친 내용은 서버에 저장되고, 바탕화면 창은 다시 열자마자 그 내용을 보인다.
  await popped.locator("#note-body").click();
  await popup.keyboard.press("Control+End");
  await popup.keyboard.type(" 별도 창에서 씀");
  await expect.poll(async () => (await saved(page)).items.find((entry: { id: string }) => entry.id === "n-plan")?.body).toContain("별도 창에서 씀");
  await page.locator(dock("메모")).click();
  await expect(notes).toBeVisible();
  await expect(notes.locator("#note-body")).toContainText("별도 창에서 씀", { timeout: 2500 });
  // 바탕화면 창에서 새로 만든 메모도 별도 창 트리에 곧 보인다.
  await item(page, "업무").click();
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(notes.getByLabel("제목", { exact: true })).toBeFocused();
  await page.keyboard.type("바탕화면에서 만든 메모");
  await expect(item(popup, "바탕화면에서 만든 메모")).toBeVisible({ timeout: 2500 });

  // 다시 누르면 새 창을 열지 않고 떠 있는 창을 쓴다.
  await notes.getByRole("button", { name: "새 창으로 열기" }).click();
  await expect(notes).toBeHidden();
  expect(context.pages()).toHaveLength(2);

  // 바탕화면 창에서 테마를 바꾸면 별도 창도 따라간다.
  const dark = await popup.evaluate(() => document.documentElement.classList.contains("dark"));
  await page.getByRole("button", { name: dark ? "라이트 모드로 전환" : "다크 모드로 전환" }).click();
  await expect(popup.locator("html")).toHaveClass(dark ? /\blight\b/ : /\bdark\b/);

  // 좁은 별도 창은 목록과 내용을 번갈아 보이고, 가로로 넘치지 않는다.
  await popup.setViewportSize({ width: 520, height: 640 });
  await expect(popped.locator(".notes-sidebar")).toBeVisible();
  await expect(popped.locator(".notes-content")).toBeHidden();
  await item(popup, "분기 계획").click();
  await expect(popped.locator(".notes-sidebar")).toBeHidden();
  await expect(popped.locator("#note-body")).toContainText("별도 창에서 씀");
  await popped.getByRole("button", { name: "목록", exact: true }).click();
  await expect(popped.locator(".notes-sidebar")).toBeVisible();
  expect(await popup.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await popup.setViewportSize({ width: 1000, height: 720 });

  // 창을 닫으면 자리와 크기를 남겨 다음에 같은 자리에 연다. 바탕화면 배치에는 별도 창이 끼어들지 않는다.
  await popup.close({ runBeforeUnload: true });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("relay-popout-notes-v1") ?? "null")?.width)).toBe(1000);
  expect(errors).toEqual([]);
});

test("Dock: 메모 아이콘을 우클릭하면 Relay 안에서 열기·새 창으로 열기를 고르고, 메뉴 키로도 연다", async ({ page, context }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const notes = page.locator(win("notes"));
  const icon = page.locator(dock("메모"));
  const menu = page.getByRole("menu");
  await expect(notes).toBeHidden();
  await expect(icon).toHaveAttribute("aria-haspopup", "menu");

  // 우클릭하면 아이콘 바로 위에 메뉴가 열린다. 아이콘이 커지는 중에 눌러도 다 커진 아이콘 위로 따라 올라간다.
  await icon.click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Relay 안에서 열기", "새 창으로 열기"]);
  const gap = async () => { const [m, i] = [await menu.boundingBox(), await icon.boundingBox()]; return i!.y - (m!.y + m!.height); };
  await expect.poll(gap, { timeout: 2000 }).toBeGreaterThanOrEqual(0);
  // 따라가기가 멈춘 뒤에도 겹치지 않고, 아이콘에서 멀리 떨어지지 않는다.
  await page.waitForTimeout(300);
  expect(await gap()).toBeGreaterThanOrEqual(0);
  expect(await gap()).toBeLessThan(24);
  const [menuBox, iconBox] = [await menu.boundingBox(), await icon.boundingBox()];
  expect(Math.abs(menuBox!.x + menuBox!.width / 2 - (iconBox!.x + iconBox!.width / 2))).toBeLessThan(menuBox!.width / 2);
  await shot(page, "dock-menu", { clip: { x: iconBox!.x - 240, y: menuBox!.y - 40, width: 560, height: iconBox!.y + iconBox!.height - menuBox!.y + 60 } });
  await menu.getByRole("menuitem", { name: "Relay 안에서 열기" }).click();
  await expect(menu).toHaveCount(0);
  await expect(notes).toBeVisible();
  await expect(notes).toHaveAttribute("data-focused", "");

  // 새 창으로 열면 별도 창이 뜨고 바탕화면 안의 메모 창은 닫힌다.
  await icon.click({ button: "right" });
  const opening = page.waitForEvent("popup");
  await menu.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  const popup = await opening;
  expect(new URL(popup.url()).search).toBe("?window=notes");
  await expect(popup.locator(win("notes"))).toHaveAttribute("data-popout", "");
  await expect(notes).toBeHidden();
  // 이미 떠 있으면 새로 열지 않고 그 창을 쓴다.
  await icon.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "새 창으로 열기" }).click();
  await expect(menu).toHaveCount(0);
  expect(context.pages()).toHaveLength(2);

  // 별도 창으로 띄울 수 없는 앱은 Dock 메뉴가 없다.
  await expect(page.locator(dock("명령"))).not.toHaveAttribute("aria-haspopup", "menu");
  await page.locator(dock("명령")).click({ button: "right" });
  await expect(menu).toHaveCount(0);

  // 키보드: 메뉴 키로 열면 첫 항목에 초점이 가고, Esc로 닫으면 아이콘으로 돌아온다.
  await icon.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "Relay 안에서 열기" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(icon).toBeFocused();
  expect(errors).toEqual([]);
});

test("메모 창: 서버에 저장하지 못하면 내용 아래쪽 띠로 알리고, 다시 닿으면 저장하고 띠를 걷는다", async ({ page }) => {
  await seed(page, SAMPLE, { expanded: ["f-work"], selected: "n-plan" });
  const notes = page.locator(win("notes"));
  await page.route("**/api/v1/notes", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await notes.locator("#note-body").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" 끊긴 동안 씀");
  const status = notes.locator(".notes-status");
  await expect(status).toContainText("서버에 저장하지 못했습니다. 변경은 이 브라우저에 남겨 두었다가 연결되면 다시 저장합니다.");
  await expect(notes.locator(".notes-sync")).toHaveText("저장 대기 · 다시 시도 중");
  // 위가 아니라 내용 맨 아래에 붙고, 왼쪽 목록 아래 상태 줄과 같은 줄에 놓인다.
  const [band, content, footer, bar] = await Promise.all([status.boundingBox(), notes.locator(".notes-content").boundingBox(),
    notes.locator(".notes-footer").boundingBox(), notes.locator(".notes-content-bar").boundingBox()]);
  expect(Math.abs(band!.y + band!.height - (content!.y + content!.height))).toBeLessThanOrEqual(1);
  expect(band!.y).toBeGreaterThan(bar!.y + bar!.height);
  expect(Math.abs(band!.y - footer!.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(band!.height - footer!.height)).toBeLessThanOrEqual(1);
  await shot(page, "notes-status-bottom");

  await page.unroute("**/api/v1/notes");
  await expect(status).toHaveCount(0, { timeout: 15000 });
  await expect(notes.locator(".notes-sync")).toHaveText("Relay DB에 저장됨");
  expect((await saved(page)).items.find((entry: { id: string }) => entry.id === "n-plan")?.body).toContain("끊긴 동안 씀");
});

test("메모 창: 서버가 끊긴 동안 고친 창을 차례로 닫아도, 고친 내용이 남아 있다가 저장된다", async ({ page, context }) => {
  await seed(page, SAMPLE, { expanded: ["f-work"], selected: "n-plan" });
  const body = async () => (await saved(page)).items.find((entry: { id: string }) => entry.id === "n-plan")?.body as string | undefined;
  await expect.poll(body).toContain("훅 안정화");
  const popup = await context.newPage();
  await popup.goto(new URL("/?window=notes", page.url()).href);
  const popped = popup.locator(win("notes"));
  await expect(popped.locator("#note-title")).toHaveValue("분기 계획");
  await context.route("**/api/v1/notes", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await popped.locator("#note-body").click();
  await popup.keyboard.press("Control+End");
  await popup.keyboard.type(" 별도 창에서 씀");
  await expect(popped.locator(".notes-sync")).toHaveText("저장 대기 · 다시 시도 중");

  // 고친 창을 닫으면 떠 있던 창이 이어받아 보인다. 그 창은 보낼 것이 없었지만 남은 변경을 지우지 않는다.
  await popup.close({ runBeforeUnload: true });
  await expect(page.locator(win("notes")).locator("#note-body")).toContainText("별도 창에서 씀");
  await page.goto("about:blank");
  await context.unroute("**/api/v1/notes");
  await ready(page);
  await expect.poll(body).toContain("별도 창에서 씀");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("relay-notes-pending-v1"))).toBeNull();
});

/** 캔버스로 그린 PNG를 실제 클립보드에 넣는다. 색이 다르면 다른 그림(다른 id)이다. */
async function copyPicture(page: Page, color: string) {
  await page.evaluate(async (fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = 320; canvas.height = 180;
    const context = canvas.getContext("2d")!;
    context.fillStyle = fill; context.fillRect(0, 0, 320, 180);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob! })]);
  }, color);
}
const IMAGE = /!\[\]\(\/api\/v1\/notes\/images\/[0-9a-f]{64}\)/;

for (const mobile of [false, true]) test.describe(mobile ? "모바일 메모" : "데스크톱 메모", () => {
  if (mobile) test.use(phone());
  test("본문 이미지 뷰어: 그림만 확대하고 닫은 뒤 읽던 자리와 원문을 유지한다", async ({ page }) => {
    const errors = watchErrors(page);
    const data = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 960; canvas.height = 540;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#f2f6ff"; ctx.fillRect(0, 0, 960, 540);
      ctx.fillStyle = "#153056"; ctx.font = "bold 40px sans-serif"; ctx.fillText("월별 방문자 수", 64, 86);
      ctx.font = "24px sans-serif";
      [152, 210, 240, 196, 285, 310].forEach((height, i) => {
        ctx.fillStyle = "#3569c4"; ctx.fillRect(72 + 144 * i, 436 - height, 96, height);
        ctx.fillText(`${i + 1}월`, 102 + 144 * i, 480);
      });
      return canvas.toDataURL().split(",")[1];
    });
    const { url } = await api("/api/v1/notes/images", { data });
    const body = "월별 집계 내역을 확인합니다.\n\n".repeat(32) + `![상반기 방문자 수](${url})\n\n집계 완료`;
    await api("/api/v1/notes", { deletes: [], upserts: [{ id: "n-visit", kind: "note", parentId: null, position: 1,
      title: "방문 기록", body, createdAt: Date.now(), updatedAt: Date.now() }] });
    if (mobile) {
      await page.goto(env.url);
      await expect(page.locator(".mh")).toBeVisible();
      await goApp(page, "메모", "notes");
      await appView(page, "notes").getByText("방문 기록", { exact: true }).tap();
    } else {
      await ready(page);
      await page.locator(dock("메모")).click();
      await item(page, "방문 기록").click();
    }
    const image = page.locator(".note-rich img.note-image");
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(960);
    await image.scrollIntoViewIfNeeded();
    const offset = () => page.locator(".note-scroll").evaluate((el) => el.scrollTop);
    const before = await offset();
    expect(before).toBeGreaterThan(0);
    if (mobile) await image.tap(); else await image.click();
    const viewer = page.getByRole("dialog", { name: "상반기 방문자 수" });
    await expect(viewer.locator(".viewer-image-box[data-ready] img")).toHaveAttribute("src", new URL(url, env.url).href);
    const zoom = viewer.locator(".viewer-zoom");
    const fit = await zoom.innerText();
    await viewer.getByRole("button", { name: "확대", exact: true }).click();
    await expect(zoom).not.toHaveText(fit);
    await shot(page, mobile ? "note-image-mobile" : "note-image-desktop");
    if (mobile) await viewer.getByRole("button", { name: "닫기" }).tap(); else await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect.poll(offset).toBe(before);
    if (!mobile) await expect(page.locator("#note-body")).toBeFocused();
    expect((await saved(page)).items.find((note: Seed) => note.id === "n-visit").body).toBe(body);
    expect(errors).toEqual([]);
  });
});

test("메모 이미지 우클릭: 같은 그림 중 선택한 한 장의 너비만 저장하고 복사·다운로드·삭제한다", async ({ page, context }) => {
  const errors = watchErrors(page);
  await realClipboard(context);
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 960; canvas.height = 240;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#e8f1ff"; ctx.fillRect(0, 0, 960, 240);
    ctx.fillStyle = "#2358aa"; ctx.font = "bold 46px sans-serif"; ctx.fillText("분기별 방문자 수", 48, 135);
    [60, 95, 160, 180].forEach((h, i) => ctx.fillRect(550 + 96 * i, 210 - h, 64, h));
    return canvas.toDataURL().split(",")[1];
  });
  const { url } = await api("/api/v1/notes/images", { data });
  const line = `![방문자](${url})`;
  await seed(page, [{ id: "chart", kind: "note", parentId: null, title: "방문 통계", body: `${line}\n\n비교 자료\n\n${line}` }], { selected: "chart" });
  const images = page.locator(".note-rich img.note-image");
  const image = images.nth(1);
  const menu = page.locator(".note-image-menu");
  const action = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  const open = async () => { await image.click({ button: "right" }); await expect(menu).toBeVisible(); };
  const body = async () => (await saved(page)).items.find((note: Seed) => note.id === "chart").body;
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(960);
  await open();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(action("가로폭 늘리기")).toBeDisabled();
  await action("가로폭 줄이기").click();
  await action("가로폭 줄이기").click();
  await action("가로폭 늘리기").click();
  await expect(image).toHaveAttribute("width", "90%");
  await expect.poll(() => image.evaluate((img) => Math.round(100 * img.offsetWidth / img.parentElement!.clientWidth))).toBe(90);
  await expect(menu).toContainText("90%");
  const chart = (await images.first().boundingBox())!;
  const popup = (await menu.boundingBox())!;
  await shot(page, "note-image-menu", { clip: { x: chart.x - 12, y: chart.y - 12, width: chart.width + 24, height: popup.y + popup.height - chart.y + 24 } });
  await action("속성").click();
  const dialog = page.getByRole("dialog", { name: "이미지 속성" });
  await expect(dialog).toContainText("960 × 240 px");
  await expect(dialog).toContainText("90%");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(body).toContain('width="90%"');
  expect(await body()).toContain(line);
  await page.reload();
  await page.locator(dock("메모")).click();
  await item(page, "방문 통계").click();
  await expect(image).toHaveAttribute("width", "90%");
  await expect(images.first()).not.toHaveAttribute("width", /.+/);
  await open();
  await action("가로폭 늘리기").click();
  await expect(image).toHaveAttribute("width", "100%");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(image).toHaveAttribute("width", "90%");
  await open();
  const download = page.waitForEvent("download");
  await action("다운로드").click();
  expect(readFileSync(await (await download).path()).toString("base64")).toBe(data);
  await expect(menu).toHaveCount(0);
  await page.evaluate(() => navigator.clipboard.writeText("복사 전"));
  await open();
  await action("복사").click();
  await expect.poll(() => page.evaluate(async () => {
    const entry = (await navigator.clipboard.read()).find((item) => item.types.includes("image/png"));
    if (!entry) return null;
    const bitmap = await createImageBitmap(await entry.getType("image/png"));
    return [bitmap.width, bitmap.height];
  })).toEqual([960, 240]);
  await expect(menu).toHaveCount(0);
  await open();
  await action("삭제").click();
  await expect(images).toHaveCount(1);
  await expect.poll(body).not.toContain("<img");
  expect(await body()).toContain(line);
  await page.keyboard.press("Control+z");
  await expect(image).toHaveAttribute("width", "90%");
  expect(errors).toEqual([]);
});

test("메모 창: 붙여 넣은 그림은 서버에 올려 본문에 넣고, Mermaid 코드 블록은 다이어그램으로 그린다", async ({ page, context }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await realClipboard(context);
  await ready(page);
  await page.locator(dock("메모")).click();
  const notes = page.locator(win("notes"));
  await notes.getByRole("button", { name: "새 메모" }).first().click();
  await expect(page.getByLabel("제목", { exact: true })).toBeFocused();
  await page.keyboard.type("그림과 다이어그램");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await page.keyboard.type("캡처");
  await page.keyboard.press("Enter");

  // 화면 캡처처럼 그림만 든 클립보드를 붙여 넣으면 그 자리에 그림이 들어가고, 커서는 그림 다음 줄에 남는다.
  await copyPicture(page, "#0f9478");
  await page.keyboard.press("Control+V");
  const image = notes.locator(".note-prose img.note-image");
  await expect(image).toHaveAttribute("src", /^\/api\/v1\/notes\/images\/[0-9a-f]{64}$/);
  await expect(notes.locator(".note-image-uploading")).toHaveCount(0);
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(320);
  await page.keyboard.type("다음 줄");
  const body = async () => ((await saved(page)).items as Array<{ title: string; body: string }>).find((entry) => entry.title === "그림과 다이어그램")?.body ?? "";
  await expect.poll(body).toMatch(new RegExp(`^캡처\\n\\n${IMAGE.source}\\n\\n다음 줄`));
  const src = (await image.getAttribute("src"))!;
  const served = await page.request.get(env.url + src);
  expect(served.status()).toBe(200);
  expect(served.headers()["content-type"]).toBe("image/png");
  expect(served.headers()["content-security-policy"]).toBe("default-src 'none'; sandbox");

  // 도구 단추로 넣은 다이어그램은 코드가 열린 채 그려지고, Esc로 코드를 닫는다.
  await page.keyboard.press("Enter");
  await notes.getByRole("button", { name: "Mermaid 다이어그램 넣기" }).click();
  const diagram = notes.locator(".note-diagram");
  await expect(diagram).toHaveAttribute("data-state", "ready", { timeout: 30000 });
  await expect(diagram.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect(diagram.locator("img")).toHaveAttribute("alt", "Mermaid 다이어그램 (flowchart LR)");
  await expect(diagram).toHaveClass(/is-editing/);
  await expect(diagram.locator(".note-diagram-source")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(diagram).not.toHaveClass(/is-editing/);
  await expect(diagram.locator(".note-diagram-source")).toBeHidden();
  await expect.poll(body).toContain("```mermaid\nflowchart LR\n  A[아이디어] --> B{검토}");

  // 다이어그램을 누르면 코드가 다시 열리고, 문법이 틀리면 오류를 보이며 고치면 다시 그린다.
  await diagram.locator(".note-diagram-preview").click();
  await expect(diagram).toHaveClass(/is-editing/);
  await page.keyboard.type(" -->");
  await expect(diagram).toHaveAttribute("data-state", "error", { timeout: 15000 });
  await expect(diagram.getByRole("alert")).toContainText("6번째 줄의 문법이 맞지 않아");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  await expect(diagram).toHaveAttribute("data-state", "ready", { timeout: 15000 });

  // Markdown 보기에서도 그림을 붙여 넣으면 커서 자리에 그림 한 줄이 들어가고, 서식 보기로 돌아오면 그림 둘과 다이어그램이 보인다.
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = notes.locator("textarea#note-body");
  await source.focus();
  await source.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
  await copyPicture(page, "#3a6ff7");
  await page.keyboard.press("Control+V");
  await expect(source).toHaveValue(new RegExp(`\`\`\`\\n+${IMAGE.source}\\n$`));
  await notes.getByRole("button", { name: "서식", exact: true }).click();
  await expect(image).toHaveCount(2);
  await expect(diagram).toHaveAttribute("data-state", "ready", { timeout: 30000 });

  // 새로 고쳐도 그림과 다이어그램이 남는다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("메모")).click();
  await item(page, "그림과 다이어그램").click();
  await expect(image).toHaveCount(2);
  await expect(diagram).toHaveAttribute("data-state", "ready", { timeout: 30000 });
  await expect.poll(() => image.first().evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(320);
  expect(errors).toEqual([]);
});

test("메모 창: 그림 한 장만 있는 줄이 든 메모도 다시 열어 이어 쓴다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const picture = `![그림](/api/v1/notes/images/${"0".repeat(64)})`;
  await seed(page, [{ id: "n", kind: "note", parentId: null, title: "그림 메모", body: `첫 줄\n\n${picture}` }], { selected: "n" });
  await expect(page.locator(".note-prose img.note-image")).toHaveCount(1);
  // 편집기는 커서 이동을 selectionchange로 늦게 받으므로 커서를 편집기에 바로 놓는다.
  const caret = async (at: number | "end") => {
    await page.evaluate((position) => (document.querySelector("#note-body") as HTMLElement & { editor: { commands: { focus: (at: number | "end") => void } } }).editor.commands.focus(position), at);
    await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  };
  await caret(1 + "첫 줄".length);
  await page.keyboard.press("Enter");
  await page.keyboard.type("둘째 줄");
  await caret("end");
  await page.keyboard.press("Enter");
  await page.keyboard.type("이어 쓴 줄");
  await expect.poll(async () => ((await saved(page)).items as Array<{ id: string; body: string }>).find((entry) => entry.id === "n")?.body).toBe(`첫 줄\n\n둘째 줄\n\n${picture}\n\n이어 쓴 줄`);
  expect(errors).toEqual([]);
});

test("메모 창: 글과 그림이 함께 든 클립보드는 글을 붙이고, 그림 단추로 고른 파일은 커서 자리에 넣는다", async ({ page, context }) => {
  await realClipboard(context);
  await seed(page, [{ id: "n", kind: "note", parentId: null, title: "표", body: "첫 줄" }], { selected: "n" });
  const notes = page.locator(win("notes"));
  await page.locator(".note-prose").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  // 엑셀처럼 글과 그 글을 찍은 그림을 함께 넣으면 글이 들어간다.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas"); canvas.width = 10; canvas.height = 10;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob!, "text/plain": new Blob(["가\t나"], { type: "text/plain" }) })]);
  });
  await page.keyboard.press("Control+V");
  await expect(notes.locator(".note-prose")).toContainText("가");
  await expect(notes.locator(".note-prose img.note-image")).toHaveCount(0);
  // 그림 넣기 단추는 파일 고르기 창을 연다.
  const chooser = page.waitForEvent("filechooser");
  await notes.getByRole("button", { name: "그림 넣기" }).click();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await (await chooser).setFiles({ name: "dot.png", mimeType: "image/png", buffer: png });
  await expect(notes.locator(".note-prose img.note-image")).toHaveCount(1);
  await expect.poll(async () => ((await saved(page)).items as Array<{ id: string; body: string }>).find((entry) => entry.id === "n")?.body).toMatch(IMAGE);
  // 받지 않는 파일(글)은 안내만 보인다.
  const again = page.waitForEvent("filechooser");
  await notes.getByRole("button", { name: "그림 넣기" }).click();
  await (await again).setFiles({ name: "note.png", mimeType: "image/png", buffer: Buffer.from("not really a picture") });
  await expect(notes.locator(".notes-undo[role=alert]")).toContainText("그림을 넣지 못했습니다");
  await expect(notes.locator(".note-prose img.note-image")).toHaveCount(1);
});

/** GitHub Markdown 양식을 고루 담은 본문. 바깥 그림(배지)은 테스트에서 가짜 응답으로 채운다. */
const GFM = [
  "# 양식 견본",
  "",
  "[![CI](https://badge.example/ci.svg)](https://github.com) ![License](https://badge.example/license.svg)",
  "",
  "## 글자",
  "",
  "<kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O, x<sup>2</sup>, <mark>형광</mark>, <ins>밑줄</ins> :rocket: 색 `#0969DA`",
  "",
  "> [!WARNING]",
  "> 경고 알림입니다.",
  "",
  "### 정렬한 표",
  "",
  "| 왼쪽 | 가운데 | 오른쪽 |",
  "| :--- | :---: | ---: |",
  "| a | b | c |",
  "",
  "수식 $E = mc^2$ 와 $`\\sqrt{2}`$ 그리고 돈 $5 와 $10",
  "",
  "$$",
  "\\frac{1}{3}",
  "$$",
  "",
  "각주가 있는 문장[^note].",
  "",
  "<details>",
  "<summary>펼쳐 보기</summary>",
  "",
  "접힌 **내용**",
  "",
  "</details>",
  "",
  "<p align=\"center\"><b>가운데</b></p>",
  "",
  "<div align=\"center\">",
  "",
  "#### 감싼 제목",
  "",
  "</div>",
  "",
  "<!-- 숨은 주석 -->",
  "",
  "```geojson",
  "{\"type\":\"Point\",\"coordinates\":[126.97,37.56]}",
  "```",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "[^note]: 각주 설명 [표로 가기](#정렬한-표)",
].join("\n");

test("메모 창: GitHub Markdown 양식(알림·정렬 표·수식·각주·접기·HTML·이모지·지도·배지)을 그리고 원문 그대로 저장한다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><rect width="60" height="20" fill="#4c1"/></svg>';
  await page.route("https://badge.example/**", (route) => route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg }));
  await seed(page, [{ id: "g", kind: "note", parentId: null, title: "GFM", body: GFM }], { selected: "g" });
  const prose = page.locator(".note-prose");
  // 링크 건 배지와 바깥(https) 그림
  await expect(prose.locator('a[href="https://github.com"] img.note-image')).toHaveAttribute("src", "https://badge.example/ci.svg");
  await expect.poll(() => prose.locator("img.note-image").nth(1).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(60);
  // 글자 서식·이모지·색상 견본
  await expect(prose.locator("kbd").first()).toHaveText("Ctrl");
  await expect(prose.locator("sub")).toHaveText("2");
  await expect(prose.locator("sup").filter({ hasText: "2" })).toHaveCount(1);
  await expect(prose.locator("mark")).toHaveText("형광");
  await expect(prose.locator("ins")).toHaveText("밑줄");
  await expect(prose.locator(".md-emoji")).toHaveText("🚀");
  await expect(prose.locator(".md-swatch")).toHaveCount(1);
  // 알림 상자·정렬한 표·제목 앵커
  await expect(prose.locator('.md-alert[data-alert="warning"] .md-alert-title')).toHaveText("경고");
  await expect(prose.locator('td[align="center"]')).toHaveText("b");
  await expect(prose.locator('th[align="right"]')).toHaveText("오른쪽");
  await expect(prose.locator("h3")).toHaveAttribute("id", "md-정렬한-표");
  // 수식(돈 표시는 수식이 아니다)·각주·접기·HTML
  await expect(prose.locator(".md-math math")).toHaveCount(2);
  await expect(prose.locator(".md-math-display math")).toHaveCount(1);
  await expect(prose).toContainText("돈 $5 와 $10");
  await expect(prose.locator('.md-fnref[data-index="1"]')).toHaveCount(1);
  await expect(prose.locator('.md-footnote[data-index="1"]')).toContainText("각주 설명");
  await expect(prose.locator('[data-type="details"] summary')).toHaveText("펼쳐 보기");
  await expect(prose.locator('[data-type="detailsContent"]')).toBeHidden();
  await prose.locator('[data-type="details"] > button').click();
  await expect(prose.locator('[data-type="detailsContent"] strong')).toHaveText("내용");
  await expect(prose.locator('.md-html p[align="center"] b')).toHaveText("가운데");
  await expect(prose.locator(".md-html-chip")).toHaveText("HTML 주석");
  // <div align="center"> 안의 Markdown은 그 정렬을 따른다.
  await expect(prose.locator('.md-container-body[align="center"] h4')).toHaveText("감싼 제목");
  await expect.poll(() => prose.locator(".md-container-body h4").evaluate((node) => getComputedStyle(node).textAlign)).toMatch(/center$/);
  await expect(prose.locator('.note-diagram[data-kind="geojson"] svg circle')).toHaveCount(1);
  await expect(prose.locator('pre[data-language="ts"] .hljs-keyword')).toHaveText("const");

  // 각주 번호를 누르면 설명으로, 설명 안의 #링크를 Ctrl과 함께 누르면 그 제목으로 옮긴다.
  await prose.locator(".md-fnref").click();
  await expect(prose.locator(".md-footnote")).toBeInViewport();
  await expect(prose.locator("h3")).not.toBeInViewport();
  await prose.locator(".md-footnote").getByRole("link", { name: "표로 가기" }).click({ modifiers: ["Control"] });
  await expect(prose.locator("h3")).toBeInViewport();
  // 부드럽게 옮기는 동안 누르지 않도록 멈출 때까지 기다린다.
  await expect.poll(async () => { const top = await prose.locator("h3").evaluate((node) => node.getBoundingClientRect().top); await page.waitForTimeout(120); return top === await prose.locator("h3").evaluate((node) => node.getBoundingClientRect().top); }).toBe(true);

  // 저장한 원문은 같은 양식 그대로 남고, 다시 읽어 다시 써도 같다.
  await prose.locator("h1").click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  const body = async () => ((await saved(page)).items as Array<{ id: string; body: string }>).find((entry) => entry.id === "g")?.body ?? "";
  await expect.poll(body).toContain("# 양식 견본!");
  const first = await body();
  for (const piece of ["[![CI](https://badge.example/ci.svg)](https://github.com)", "<kbd>Ctrl</kbd>", "H<sub>2</sub>O", "<mark>형광</mark>", ":rocket:", "> [!WARNING]", "| :", ":---:",
    "$E = mc^2$", "$`\\sqrt{2}`$", "$$\n\\frac{1}{3}\n$$", "[^note]", "[^note]: 각주 설명 [표로 가기](#정렬한-표)", "<details open>\n<summary>펼쳐 보기</summary>", "<p align=\"center\"><b>가운데</b></p>", "<div align=\"center\">\n\n#### 감싼 제목\n\n</div>", "<!-- 숨은 주석 -->", "```geojson", "```ts"]) {
    expect(first, piece).toContain(piece);
  }
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("메모")).click();
  await item(page, "GFM").click();
  await expect(page.locator(".md-alert")).toHaveCount(1);
  await page.locator(".note-prose h1").click();
  await page.keyboard.press("End");
  await page.keyboard.type("?");
  await expect.poll(body).toBe(first.replace("# 양식 견본!", "# 양식 견본!?"));
  expect(errors).toEqual([]);
});

test("메모 창: 더 넣기 메뉴로 알림 상자·수식·접기·각주를 넣고, 표 열을 정렬한다", async ({ page }) => {
  await seed(page, [{ id: "m", kind: "note", parentId: null, title: "넣기", body: "첫 줄" }], { selected: "m" });
  const notes = page.locator(win("notes"));
  const prose = notes.locator(".note-prose");
  // 문서 끝(맨 끝의 빈 줄)으로 커서를 옮긴다.
  const toEnd = () => page.evaluate(() => (document.querySelector("#note-body") as HTMLElement & { editor: { commands: { focus: (at: string) => void } } }).editor.commands.focus("end"));
  await prose.locator("p").first().click();
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(prose.locator("p")).toHaveCount(2);
  const insert = async (label: string) => {
    await notes.getByRole("button", { name: "더 넣기" }).click();
    await page.getByRole("menuitem", { name: label }).click();
  };
  await insert("알림 상자 · 참고");
  await page.keyboard.type("참고할 내용");
  await expect(prose.locator('.md-alert[data-alert="note"]')).toContainText("참고할 내용");
  // 제목을 누르면 종류가 차례로 바뀐다.
  await prose.locator(".md-alert-title").click();
  await expect(prose.locator(".md-alert")).toHaveAttribute("data-alert", "tip");
  await prose.locator(".md-alert-body p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await insert("각주");
  await page.keyboard.type("설명");
  await expect(prose.locator('.md-footnote[data-footnote="1"]')).toContainText("설명");
  await toEnd();
  await insert("인라인 수식");
  const input = prose.locator(".md-math-input");
  await expect(input).toBeFocused();
  await input.fill("\\alpha^2");
  await input.press("Enter");
  await expect(prose.locator(".md-math math")).toHaveCount(1);
  await insert("접기 블록");
  await page.keyboard.type("요약");
  await page.keyboard.press("Enter");
  await page.keyboard.type("안쪽");
  await expect(prose.locator('[data-type="detailsContent"]')).toContainText("안쪽");
  // 글을 치다 $…$로 닫으면 수식, :이름:은 이모지가 된다.
  await toEnd();
  await page.keyboard.type("값 $x_1$ 과 :tada: 끝");
  await expect(prose.locator(".md-math")).toHaveCount(2);
  await expect(prose.locator(".md-emoji")).toHaveText("🎉");
  await page.keyboard.press("Enter");
  await notes.getByRole("button", { name: "표 넣기" }).click();
  await page.keyboard.type("머리");
  await notes.getByRole("button", { name: "표 편집" }).click();
  await page.getByRole("menuitem", { name: "열 오른쪽 정렬" }).click();
  await expect(prose.locator('th[align="right"]')).toHaveText("머리");
  const body = async () => ((await saved(page)).items as Array<{ id: string; body: string }>).find((entry) => entry.id === "m")?.body ?? "";
  await expect.poll(body).toContain("---:");
  const text = await body();
  for (const piece of ["> [!TIP]\n> 참고할 내용", "[^1]", "[^1]: 설명", "$\\alpha^2$", "<details open>\n<summary>요약</summary>", "안쪽", "값 $x_1$ 과 :tada: 끝"]) expect(text, piece).toContain(piece);
  // Markdown 보기에서도 같은 메뉴가 원문을 넣는다.
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = notes.locator("textarea#note-body");
  await source.focus();
  await source.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
  await insert("알림 상자 · 주의");
  await expect(source).toHaveValue(/> \[!CAUTION\]\n> 내용을 입력하세요\n$/);
});

test("메모 창: 표 열 너비는 내용에 맞춰 나뉘고, 줄간격(110~400%, 기본 200%)은 본문·표·Markdown 원문에 함께 쓰이며 다시 열어도 남는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  const markdown = "우선순위 기준은 다음과 같다.\n\n"
    + "| ID | 우선 | 계층 | 개선점 | 개선 후 차이(요약) |\n| --- | --- | --- | --- | --- |\n"
    + "| A1 | P0 | BE | 모든 `@Scheduled`가 단일 스레드를 공유한다 | 발언자 이벤트 최악 지연이 \"100ms + 다른 작업 시간(최대 수 초)\"에서 \"100ms + 자기 처리 시간\"으로 줄어든다 |\n"
    + "| A2 | P1 | BE+앱 | path 재조정이 닫힌 채널을 영구 검사하고, 재시작마다 전체 DELETE를 재발행한다 | 닫힌 채널 22개 기준 분당 SQL 540 → 12, 재시작 DELETE 22 → 0 |";
  await seed(page, [{ id: "t", kind: "note", parentId: null, title: "개선점", body: markdown }], { selected: "t" });
  const notes = page.locator(win("notes"));
  const prose = notes.locator(".note-prose");
  const toolbar = notes.getByRole("toolbar", { name: "서식" });
  await expect(prose.locator("table th")).toHaveCount(5);

  // 짧은 칸(ID·우선·계층)은 좁고 긴 글 칸이 넓다. 예전처럼 다섯 칸이 똑같이 나뉘지 않는다.
  const [id, priority, layer, change, result] = await prose.locator("table tr").first().locator("th")
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  for (const short of [id!, priority!, layer!]) expect(short).toBeLessThan(Math.min(change!, result!) / 2);
  // 짧은 칸의 글자는 한 줄에 선다(한글 낱말이 칸 안에서 쪼개지지 않는다).
  const lines = await prose.locator("table tr").evaluateAll((rows) => rows.flatMap((row) => Array.from(row.children).slice(0, 3).map((cell) => {
    const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    if (text) range.selectNodeContents(text);
    return range.getClientRects().length;
  })));
  expect(lines).toEqual(Array(9).fill(1));
  // 표는 본문 너비 안에 머문다(가로 스크롤 없음).
  expect(await prose.locator(".tableWrapper").evaluate((wrapper) => wrapper.scrollWidth <= wrapper.clientWidth + 1)).toBe(true);

  // 줄간격: 기본 200%. 서식 도구에서 고르면 본문과 표 글줄이 함께 바뀐다(표는 본문의 0.9배).
  const ratio = (locator: Locator) => locator.evaluate((element) => { const style = getComputedStyle(element); return parseFloat(style.lineHeight) / parseFloat(style.fontSize); });
  const paragraph = prose.locator("p").first();
  const cell = prose.locator("td").first();
  expect(await ratio(paragraph)).toBeCloseTo(2, 2);
  expect(await ratio(cell)).toBeCloseTo(1.8, 2);
  const tool = toolbar.getByRole("button", { name: "줄간격" });
  const menu = page.getByRole("menu", { name: "줄간격" });
  await tool.click();
  // 110~400%를 10%씩 고른다. 목록이 길어 굴려 보며, 열면 지금 고른 값이 보인다.
  const values = Array.from({ length: 30 }, (_, index) => 110 + index * 10);
  await expect(menu.getByRole("menuitemradio")).toHaveText(values.map((value) => value === 200 ? /^200%\s*기본$/ : `${value}%`));
  await expect(menu.getByRole("menuitemradio", { name: /^200%/ })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemradio", { name: /^200%/ })).toBeInViewport({ ratio: 1 });
  expect(await menu.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await menu.getByRole("menuitemradio", { name: "400%" }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => ratio(paragraph)).toBeCloseTo(4, 2);
  expect(await ratio(cell)).toBeCloseTo(3.6, 2);
  await tool.click();
  await expect(menu.getByRole("menuitemradio", { name: "400%" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemradio", { name: "400%" })).toBeInViewport({ ratio: 1 });
  // 읽기만 하던 중에 고르면 본문에 커서를 넣지 않는다(원문을 건드리지 않는다).
  await menu.getByRole("menuitemradio", { name: "130%" }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByLabel("본문", { exact: true })).not.toBeFocused();
  await expect.poll(() => ratio(paragraph)).toBeCloseTo(1.3, 2);
  expect(await ratio(cell)).toBeCloseTo(1.17, 2);
  // 가장 좁게 골라도 표 글줄은 1.1 밑으로 줄지 않는다. 목록은 ↑↓·Home·End로 옮겨 Enter로 고른다.
  await tool.click();
  await expect(menu.getByRole("menuitemradio", { name: "130%" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Home");
  await expect(menu.getByRole("menuitemradio", { name: "110%" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitemradio", { name: "400%" })).toBeFocused();
  await expect(menu.getByRole("menuitemradio", { name: "400%" })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "110%" })).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitemradio", { name: "110%" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect.poll(() => ratio(paragraph)).toBeCloseTo(1.1, 2);
  expect(await ratio(cell)).toBeCloseTo(1.1, 2);

  // Markdown 보기의 원문 칸도 같은 줄간격이다. 줄간격은 보기 설정이라 원문은 바뀌지 않는다.
  await toolbar.getByRole("button", { name: "Markdown", exact: true }).click();
  expect(await ratio(notes.locator("textarea#note-body"))).toBeCloseTo(1.1, 2);
  await toolbar.getByRole("button", { name: "서식", exact: true }).click();
  await page.waitForTimeout(600);
  expect((await saved(page)).items.find((entry: { id: string }) => entry.id === "t")?.body).toBe(markdown);

  // 쓰던 중에 고르면 본문으로 돌아가 이어서 쓴다.
  await notes.locator(".note-prose p").first().click();
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await tool.click();
  await menu.getByRole("menuitemradio", { name: "150%" }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await expect.poll(() => ratio(notes.locator(".note-prose p").first())).toBeCloseTo(1.5, 2);

  // 다시 열어도 고른 줄간격이 남는다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("메모")).click();
  await item(page, "개선점").click();
  await expect.poll(() => ratio(notes.locator(".note-prose p").first())).toBeCloseTo(1.5, 2);
  await toolbar.getByRole("button", { name: "줄간격" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "150%" })).toHaveAttribute("aria-checked", "true");
  expect(errors).toEqual([]);
});

/** 본문 위 오른쪽에 뜨는 찾기 막대와 그 안의 개수. */
const findBar = (page: Page) => page.getByRole("search", { name: "본문에서 찾기" });
const findCount = (page: Page) => findBar(page).locator(".note-find-count [aria-hidden]");
/** 굴리는 본문 칸 안에서 찾기 막대에 가리지 않고 보이는지. */
const shownInScroll = (target: Locator) => target.evaluate((element) => {
  const scroll = element.closest(".note-scroll")!.getBoundingClientRect();
  const bar = document.querySelector(".note-find")?.getBoundingClientRect();
  const rect = element.getClientRects()[0] ?? element.getBoundingClientRect();
  return rect.height > 0 && rect.top >= (bar ? bar.bottom : scroll.top) - 1 && rect.bottom <= scroll.bottom + 1;
});
const filler = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => `${from + index + 1}번째 문단: 본문을 길게 채우는 글`).join("\n\n");

test("메모 창: Ctrl+F로 긴 본문 안에서 찾고, 결과 사이를 옮기며 Esc로 그 결과에 커서를 둔다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const body = ["# 긴 회의록", filler(0, 4), "여기에 **목표** 지점이 있다.", filler(4, 40), "두 번째 목표 지점은 중간에 있다.", filler(40, 70),
    "<details>\n<summary>접어 둔 내용</summary>\n\n세 번째 목표 지점은 접기 안에 있다.\n\n</details>", filler(70, 90), "Relay와 relay, RELAY"].join("\n\n");
  await seed(page, [{ id: "long", kind: "note", parentId: null, title: "회의록", body }], { selected: "long" });
  const notes = page.locator(win("notes"));
  const scroll = notes.locator(".note-scroll");
  const input = findBar(page).getByRole("textbox", { name: "찾을 말" });
  const current = notes.locator(".note-prose .note-find-current");
  await expect(notes.locator(".note-prose h1")).toHaveText("긴 회의록");

  // 제목 칸에서 Ctrl+F를 눌러도 본문 찾기가 열린다. 굵게 쓴 낱말에 걸친 말도 찾고, 보고 있던 곳(맨 위)부터 고른다.
  await notes.getByRole("textbox", { name: "제목" }).click();
  await page.keyboard.press("Control+f");
  await expect(findBar(page)).toBeVisible();
  await expect(input).toBeFocused();
  await page.keyboard.type("목표 지점");
  await expect(findCount(page)).toHaveText("1/3");
  await expect(findBar(page).locator(".sr-only")).toHaveText("3개 중 1번째");
  expect((await current.allTextContents()).join("")).toBe("목표 지점");
  await expect(notes.locator(".note-prose .note-find-match")).toHaveCount(4);
  expect(await shownInScroll(current.first())).toBe(true);
  await shot(page, "note-find-rich");

  // Enter는 다음, Shift+Enter는 이전 결과로 가며, 결과가 보이도록 본문만 굴린다.
  await page.keyboard.press("Enter");
  await expect(findCount(page)).toHaveText("2/3");
  await expect(current).toHaveText("목표 지점");
  expect(await scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(300);
  expect(await shownInScroll(current)).toBe(true);
  // 접힌 접기 안의 결과는 찾는 동안만 펼쳐 보이고, 원문(접힘 상태)은 바꾸지 않는다.
  await page.keyboard.press("Enter");
  await expect(findCount(page)).toHaveText("3/3");
  await expect(notes.locator("[data-type=details].note-find-reveal [data-type=detailsContent]")).toBeVisible();
  expect(await shownInScroll(current)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(findCount(page)).toHaveText("1/3");
  await expect(notes.locator("[data-type=detailsContent]")).toBeHidden();
  await page.keyboard.press("Shift+Enter");
  await expect(findCount(page)).toHaveText("3/3");
  await findBar(page).getByRole("button", { name: "이전 결과" }).click();
  await expect(findCount(page)).toHaveText("2/3");
  await expect(input).toBeFocused();
  await page.waitForTimeout(600);
  expect((await saved(page)).items[0].body).toBe(body);

  // Esc는 막대를 닫고 지금 결과를 본문에서 골라 그 자리에서 이어 쓰게 한다.
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await expect(notes.locator(".note-find-match")).toHaveCount(0);
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("목표 지점");
  // 본문에서 고른 글이 있으면 그 말로 다시 찾고, 그 자리부터 센다.
  await page.keyboard.press("Control+f");
  await expect(input).toHaveValue("목표 지점");
  await expect(findCount(page)).toHaveText("2/3");

  // 찾는 동안 본문을 고치면 결과가 따라 바뀐다. 본문의 Esc는 커서를 그대로 둔 채 막대만 닫는다.
  await notes.locator(".note-prose p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" 목표 지점");
  await expect(findCount(page)).toHaveText(/\/4$/);
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await expect(page.getByLabel("본문", { exact: true })).toBeFocused();
  await expect(notes.locator(".note-prose p").first()).toHaveText("1번째 문단: 본문을 길게 채우는 글 목표 지점");

  // 대소문자는 기본으로 가리지 않고, 단추로 가린다. 없는 말은 「결과 없음」이다.
  await page.keyboard.press("Control+f");
  await expect(input).toHaveValue("목표 지점");
  await page.keyboard.type("relay");
  await expect(findCount(page)).toHaveText("1/3");
  const matchCase = findBar(page).getByRole("button", { name: "대소문자 구분" });
  await matchCase.click();
  await expect(matchCase).toHaveAttribute("aria-pressed", "true");
  await expect(findCount(page)).toHaveText("1/1");
  await expect(current).toHaveText("relay");
  await matchCase.click();
  await expect(findCount(page)).toHaveText(/\/3$/);
  await input.fill("없는 말");
  await expect(findCount(page)).toHaveText("결과 없음");
  await expect(findBar(page)).toHaveAttribute("data-none", "");
  await expect(notes.locator(".note-find-match")).toHaveCount(0);
  await findBar(page).getByRole("button", { name: "찾기 닫기" }).click();
  await expect(findBar(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("메모 창: Markdown 보기에서도 원문 칸 안에서 찾고, 칠한 자리가 원문 글자와 맞는다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const long = "아주 긴 줄은 칸 너비에서 접힌다 wrap-test-0123456789 ".repeat(12);
  const body = [filler(0, 30), `${long}찾을말 하나`, "\tTab으로 들여 쓴 줄", filler(30, 70), "**찾을말** 둘 — Markdown 기호 안", filler(70, 80), "끝 줄의 찾을말"].join("\n\n");
  await seed(page, [{ id: "src", kind: "note", parentId: null, title: "원문", body }], { selected: "src" });
  const notes = page.locator(win("notes"));
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = notes.locator("textarea#note-body");
  const scroll = notes.locator(".note-scroll");
  const current = notes.locator(".note-source-mirror mark[data-current]");
  await expect(source).toHaveValue(body);

  // 원문 칸에서 고른 글로 찾는다(서식 도구의 찾기 단추도 Ctrl+F와 같다).
  const at = body.indexOf("찾을말");
  await source.evaluate((element: HTMLTextAreaElement, from) => { element.focus(); element.setSelectionRange(from, from + 3); }, at);
  await notes.getByRole("button", { name: "본문에서 찾기" }).click();
  await expect(findBar(page).getByRole("textbox", { name: "찾을 말" })).toHaveValue("찾을말");
  await expect(findCount(page)).toHaveText("1/3");
  await expect(notes.locator(".note-source-mirror mark")).toHaveCount(3);
  await expect(current).toHaveText("찾을말");
  expect(await shownInScroll(current)).toBe(true);
  // 거울 층은 원문 칸과 같은 자리에서 같은 줄로 접힌다(줄 수가 어긋나면 높이가 다르다).
  const [mirrorBox, sourceBox] = await Promise.all([notes.locator(".note-source-mirror").boundingBox(), source.boundingBox()]);
  expect(mirrorBox).toEqual(sourceBox);
  const heights = await source.evaluate((element) => [element.scrollHeight, element.previousElementSibling!.scrollHeight]);
  expect(Math.abs(heights[0]! - heights[1]!)).toBeLessThanOrEqual(1);
  await shot(page, "note-find-source");

  await page.keyboard.press("Enter");
  await expect(findCount(page)).toHaveText("2/3");
  expect(await scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(300);
  expect(await shownInScroll(current)).toBe(true);
  await page.keyboard.press("F3");
  await expect(findCount(page)).toHaveText("3/3");
  await page.keyboard.press("Shift+F3");
  await expect(findCount(page)).toHaveText("2/3");

  // Esc는 원문 칸으로 돌아가 지금 결과를 골라 둔다. 찾기만 해서는 원문이 바뀌지 않는다.
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await expect(source).toBeFocused();
  const second = body.indexOf("찾을말", at + 1);
  expect(await source.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([second, second + 3]);
  await page.waitForTimeout(600);
  expect((await saved(page)).items[0].body).toBe(body);

  // 찾는 중에 서식 보기로 바꾸면 그 보기에서 처음부터 다시 찾는다.
  await page.keyboard.press("Control+f");
  await expect(findCount(page)).toHaveText("2/3");
  await notes.getByRole("button", { name: "서식", exact: true }).click();
  await expect(notes.locator(".note-prose .note-find-match")).toHaveCount(3);
  await expect(findCount(page)).toHaveText("1/3");
  expect(errors).toEqual([]);
});

/** 내용 위의 탭 줄과 그 안의 탭. */
const tabBar = (page: Page) => page.getByRole("tablist", { name: "열어 둔 메모" });
const tab = (page: Page, name: string) => tabBar(page).getByRole("tab", { name, exact: true });

test("메모 창: 여러 메모를 탭으로 열어 오가고, 끌어서 순서를 바꾸며, 마지막 탭을 닫으면 모든 메모로 간다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await seed(page, SAMPLE, { expanded: ["f-work", "f-meet", "f-idea"], selected: "n-weekly" });
  const notes = page.locator(win("notes"));
  const title = notes.getByRole("textbox", { name: "제목" });
  const tabs = tabBar(page).getByRole("tab");
  // 고른 메모가 첫 탭이고, 목록에서 연 메모는 지금 탭 바로 오른쪽에 더해진다. 이미 연 메모는 그 탭으로 간다.
  await expect(tabs).toHaveText(["주간 회의"]);
  await expect(tab(page, "주간 회의")).toHaveAttribute("aria-selected", "true");
  await item(page, "분기 계획").click();
  await item(page, "회고").click();
  await expect(tabs).toHaveText(["주간 회의", "분기 계획", "회고"]);
  await tab(page, "주간 회의").click();
  await expect(title).toHaveValue("주간 회의");
  await item(page, "장보기").click();
  await expect(tabs).toHaveText(["주간 회의", "장보기", "분기 계획", "회고"]);
  await item(page, "회고").click();
  await expect(tabs).toHaveCount(4);
  await expect(tab(page, "회고")).toHaveAttribute("aria-selected", "true");
  await expect(title).toHaveValue("회고");
  // 폴더를 고르면 보는 탭이 없고, 탭을 누르면 그 메모로 돌아간다.
  await item(page, "업무").click();
  await expect(notes.locator(".folder-head h3")).toHaveText("업무");
  await expect(tabBar(page).locator('[aria-selected="true"]')).toHaveCount(0);
  await shot(page, "note-tabs");

  // 끌어서 순서를 바꾼다(탭의 왼쪽 반에 놓으면 그 앞).
  await tab(page, "회고").dragTo(tab(page, "주간 회의"), { targetPosition: { x: 6, y: 12 } });
  await expect(tabs).toHaveText(["회고", "주간 회의", "장보기", "분기 계획"]);
  // 보는 탭을 닫으면 오른쪽 탭으로 간다. 가운데 단추로도 닫는다.
  await tab(page, "장보기").click();
  await notes.getByRole("button", { name: "‘장보기’ 탭 닫기" }).click();
  await expect(tabs).toHaveText(["회고", "주간 회의", "분기 계획"]);
  await expect(tab(page, "분기 계획")).toHaveAttribute("aria-selected", "true");
  await expect(title).toHaveValue("분기 계획");
  await tab(page, "주간 회의").click({ button: "middle" });
  await expect(tabs).toHaveText(["회고", "분기 계획"]);
  await expect(title).toHaveValue("분기 계획");
  // 우클릭 메뉴의 「다른 탭 닫기」. 지운 메모의 탭은 함께 닫힌다.
  await tab(page, "분기 계획").click({ button: "right" });
  await page.getByRole("menuitem", { name: "다른 탭 닫기" }).click();
  await expect(tabs).toHaveText(["분기 계획"]);
  await expect(tab(page, "분기 계획")).toBeFocused();
  await item(page, "회고").click();
  await expect(tabs).toHaveText(["분기 계획", "회고"]);
  await notes.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(tabs).toHaveText(["분기 계획"]);

  // 탭은 다시 열어도 남는다. 키보드로 마지막 탭을 닫으면 모든 메모(홈)로 간다.
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("메모")).click();
  await expect(notes).toHaveAttribute("data-focused", "");
  await expect(tabs).toHaveText(["분기 계획"]);
  await tab(page, "분기 계획").click();
  await expect(title).toHaveValue("분기 계획");
  await page.keyboard.press("Delete");
  await expect(tabBar(page)).toHaveCount(0);
  await expect(notes.locator(".folder-head h3")).toHaveText("모든 메모");
  expect(errors).toEqual([]);
});

test("메모 창: 목록을 모두 접고, 탭을 바꿔도 목록은 접힌 채이며, 위치 보기로 열린 메모의 폴더를 펼쳐 그 행에 초점을 둔다", async ({ page }) => {
  const archive: Seed[] = [{ id: "f-archive", kind: "folder", parentId: null, name: "보관" },
    ...Array.from({ length: 60 }, (_, index): Seed => ({ id: `a${index + 1}`, kind: "note", parentId: "f-archive", title: `보관 ${String(index + 1).padStart(2, "0")}`, body: "지난 메모" }))];
  await seed(page, [...SAMPLE, ...archive], { expanded: ["f-work", "f-meet", "f-idea", "f-archive"], selected: "a60" });
  const notes = page.locator(win("notes"));
  const rows = notes.getByRole("treeitem");
  const collapse = notes.getByRole("button", { name: "모두 접기" });
  const locate = notes.getByRole("button", { name: "목록에서 위치 보기" });
  await item(page, "주간 회의").click();
  await expect(tabBar(page).getByRole("tab")).toHaveText(["보관 60", "주간 회의"]);

  // 모두 접으면 최상위 항목만 남는다.
  await collapse.click();
  await expect(rows).toHaveCount(4);
  await expect(collapse).toBeDisabled();
  // 탭을 바꿔도 목록은 접힌 채다.
  await tab(page, "보관 60").click();
  await expect(notes.getByRole("textbox", { name: "제목" })).toHaveValue("보관 60");
  await expect(rows).toHaveCount(4);

  // 위치 보기는 열린 메모가 든 폴더만 펼치고, 그 행을 목록 안에 보이게 굴려 초점을 둔다.
  await locate.click();
  await expect(item(page, "보관 60")).toBeFocused();
  await expect(item(page, "보관 60")).toHaveAttribute("aria-selected", "true");
  await expect(item(page, "보관 60")).toBeInViewport({ ratio: 1 });
  await expect(item(page, "보관")).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, "업무")).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(64);
  await shot(page, "note-locate");
  // 거듭 눌러도 행 바탕색은 그대로이고(위에 얹는 층만 깜박인다) 깜박임이 끝나면 층을 걷는다.
  // 예전에는 바탕색을 트윈해 깜박이는 도중의 색에서 다시 시작하며 서로 다른 색 형식을 섞어 진한 초록이 남았다.
  const located = notes.locator("#notes-row-a60 > .tree-row");
  const base = await located.evaluate((element) => getComputedStyle(element).backgroundColor);
  for (let index = 0; index < 4; index++) await locate.click();
  await expect(located).toHaveAttribute("data-located", "");
  expect(await located.evaluate((element) => [element.getAttribute("style"), getComputedStyle(element).backgroundColor])).toEqual([null, base]);
  await expect(located).not.toHaveAttribute("data-located", { timeout: 3000 });
  expect(await located.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(base);

  // 찾기 중이면 찾기를 지우고 목록으로 돌아가 위치를 보인다. 탭 메뉴에서도 같다.
  await collapse.click();
  await notes.getByLabel("메모 검색").fill("장보기");
  await expect(notes.getByRole("list", { name: "검색 결과" })).toBeVisible();
  await tab(page, "주간 회의").click({ button: "right" });
  await page.getByRole("menuitem", { name: "목록에서 위치 보기" }).click();
  await expect(notes.getByLabel("메모 검색")).toHaveValue("");
  await expect(item(page, "주간 회의")).toBeFocused();
  await expect(item(page, "주간 회의")).toHaveAttribute("aria-selected", "true");
  await expect(item(page, "회의")).toHaveAttribute("aria-expanded", "true");
  await expect(item(page, "보관")).toHaveAttribute("aria-expanded", "false");
});
