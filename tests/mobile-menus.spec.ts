import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { api, useFakeAgents } from "./chat-helpers";
import { appView, fingers, goApp, left, longPress, openLeft, openMobile, openRight, phone, right, seed } from "./mobile-helpers";
import { env, ready } from "./web-helpers";

/* 데스크톱의 우클릭 메뉴와 모바일의 길게 누르기·「더 보기」·오른쪽 패널에 같은 항목이 있는지 견준다(설계 2.1절).
   항목의 동작은 한 구성 요소에서 나오므로, 여기서는 빠진 것이 없는지를 보고 실제로 해 보는 것은 앱마다의 시험이 한다. 시험 ID는 menus다. */

useFakeAgents();
test.use(phone());

/** 화면마다 달라도 되는 이름. 모바일의 앱 이름은 「태스크」다. */
const SAME: Record<string, string> = { "태스크에서 열기": "Tasks에서 열기" };
/** 마우스로 끌거나 Ctrl을 누르고 고르던 일, 폴더를 눌러 바로 열던 일을 손가락으로 하는 길. 데스크톱 메뉴에는 없다. */
const ONLY_MOBILE = new Set(["여러 개 고르기", "폴더 내용 보기", "한 칸 위로", "한 칸 아래로"]);
type Item = { label: string; off: boolean; on: boolean };
const read = (menu: Locator) => menu.locator("[role=menuitem], [role=menuitemradio]").evaluateAll((items) => items.map((item) => ({
  label: item.textContent!.trim(), off: (item as HTMLButtonElement).disabled, on: item.getAttribute("aria-checked") === "true",
})));
const plain = (items: Item[]) => items.filter((item) => !ONLY_MOBILE.has(item.label)).map((item) => ({ ...item, label: SAME[item.label] ?? item.label }));
const shown = async (page: Page) => {
  const menu = page.locator(".desktop-menu:not([data-leaving])");
  await expect(menu).toHaveCount(1);
  // 초점은 메뉴나 손가락 아래의 항목에 있다.
  await expect.poll(() => menu.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  const items = await read(menu);
  await page.keyboard.press("Escape"); await expect(page.locator(".desktop-menu")).toHaveCount(0);
  expect(items.length).toBeGreaterThan(0);
  return plain(items);
};
const desktop = async (page: Page, target: Locator, position?: { x: number; y: number }) => { await target.click({ button: "right", ...(position ? { position } : {}) }); return shown(page); };
/** 손가락으로 길게 누른다. */
async function held(page: Page, target: Locator, position?: { x: number; y: number }) {
  await longPress(page, target, position);
  return shown(page);
}
const rows = (panel: Locator) => panel.locator(".m-row").evaluateAll((items) => items.map((item) => ({ label: item.querySelector("span")!.childNodes[0]!.textContent!.trim(), off: (item as HTMLButtonElement).disabled, on: false })));
const labels = (items: Item[]) => items.map((item) => item.label);

/** 같은 서버를 보는 데스크톱 창 하나. 열 앱만 띄운다. */
async function wideFor(page: Page, app: string) {
  const wide = await (await page.context().browser()!.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await wide.goto(env.url); await ready(wide);
  await wide.locator(`.dock-item[aria-label="${app}"]`).click();
  return wide;
}

test("menus notes-window: 메모·폴더·빈 곳·열어 둔 메모의 메뉴가 같다", async ({ page }) => {
  await seed();
  const wide = await wideFor(page, "메모"), tree = wide.locator(".notes-tree");
  await openMobile(page); await goApp(page, "메모", "notes");
  const list = appView(page, "notes").locator(".m-note-list");
  for (const name of ["주간 회의", "Relay"]) expect(await held(page, list.getByText(name, { exact: true }))).toEqual(await desktop(wide, tree.getByText(name, { exact: true })));
  const bottom = async (target: Locator) => { const box = (await target.boundingBox())!; return { x: 60, y: box.height - 12 }; };
  expect(await held(page, list, await bottom(list))).toEqual((await desktop(wide, tree, await bottom(tree))).filter((item) => item.label !== "모두 접기"));
  // 탭은 왼쪽의 「열어 둔 메모」다.
  await list.getByText("주간 회의", { exact: true }).tap(); await openLeft(page);
  await tree.getByText("주간 회의", { exact: true }).click();
  expect(await held(page, left(page).locator(".m-open-notes .m-row").first())).toEqual(await desktop(wide, wide.locator(".notes-tabs [role=tab]").first()));
  // 오른쪽 「메모 관리」에도 같은 항목이 줄로 있다.
  await page.keyboard.press("Escape"); await openRight(page);
  expect(labels(plain(await rows(right(page).getByRole("region", { name: "메모 관리" }))))).toEqual(labels(await desktop(wide, tree.getByText("주간 회의", { exact: true }))));
  await wide.context().close();
});

test("menus files-window: 파일·폴더·빈 곳·여러 개·즐겨찾기의 메뉴가 같다", async ({ page }) => {
  const disk = path.join(realpathSync(env.dir), "둘러보기");
  mkdirSync(path.join(disk, "하위 폴더"), { recursive: true });
  for (const name of ["보고서.txt", "정리.md"]) writeFileSync(path.join(disk, name), "글\n");
  const go = async (target: Page, scope: Locator) => {
    await scope.getByRole("button", { name: "경로 직접 입력 (Ctrl+L)" }).click();
    await scope.getByRole("textbox", { name: "경로" }).fill(disk); await target.keyboard.press("Enter");
    await expect(scope.locator("[role=option]")).toHaveCount(3);
  };
  const wide = await wideFor(page, "파일 탐색기"), window = wide.locator('.window[data-window="files"]'), one = (scope: Locator, name: string) => scope.locator("[role=option]", { hasText: name });
  await go(wide, window);
  await openMobile(page); await goApp(page, "파일 탐색기", "files");
  const app = appView(page, "files");
  await go(page, app);
  for (const name of ["보고서.txt", "하위 폴더"]) expect(await held(page, one(app, name))).toEqual(await desktop(wide, one(window, name)));
  const blank = async (list: Locator) => { const box = (await list.boundingBox())!; return { x: 60, y: box.height - 24 }; };
  const lists = [app.locator(".files-list"), window.locator(".files-list")] as const;
  expect(await held(page, lists[0], await blank(lists[0]))).toEqual(await desktop(wide, lists[1], await blank(lists[1])));
  // 왼쪽: 즐겨찾기와 폴더 트리
  await openLeft(page);
  const favorite = (scope: Locator) => scope.locator('.files-tree [role=group] [role=treeitem] > .tree-row, .files-tree [role=treeitem] [role=treeitem] > .tree-row').first();
  expect(await held(page, favorite(left(page)))).toEqual(await desktop(wide, favorite(window)));
  expect(await held(page, left(page).locator(".files-tree .tree-row").first())).toEqual(await desktop(wide, window.locator(".files-tree .tree-row").first()));
  await page.keyboard.press("Escape");
  // 여러 개: 데스크톱은 Ctrl+클릭, 모바일은 길게 눌러 「여러 개 고르기」
  await one(window, "보고서.txt").click(); await one(window, "정리.md").click({ modifiers: ["Control"] });
  const hand = await fingers(page), box = (await one(app, "보고서.txt").boundingBox())!;
  await hand.down(1, { x: box.x + 80, y: box.y + box.height / 2 }); await page.waitForTimeout(700); await hand.up(1);
  await page.getByRole("menuitem", { name: "여러 개 고르기" }).tap();
  await one(app, "정리.md").tap();
  await expect(app.locator('[role=option][aria-selected="true"]')).toHaveCount(2);
  expect(await held(page, one(app, "정리.md"))).toEqual(await desktop(wide, one(window, "정리.md")));
  await wide.context().close();
});

test("menus board-window: 카드의 메뉴가 같다", async ({ page }) => {
  await seed();
  const wide = await wideFor(page, "업무");
  await openMobile(page); await goApp(page, "업무", "board");
  const app = appView(page, "board");
  await app.getByRole("button", { name: "‘테마 색상 확인’ 더 보기" }).tap();
  // 모바일은 카드를 누르면 바로 열리므로 메뉴에 「열기」를 두지 않는다.
  const listed = await desktop(wide, wide.locator('.window[data-window="board"]').locator("[data-id='t-color'], .board-card", { hasText: "테마 색상 확인" }).first());
  expect(await shown(page)).toEqual(listed.filter((item) => item.label !== "열기"));
  await wide.context().close();
});

test("menus session-actions: 세션 목록의 메뉴가 오른쪽 「세션 관리」와 왼쪽 목록에 있다", async ({ page }) => {
  await seed();
  const wide = await wideFor(page, "메모");
  const listed = await desktop(wide, wide.locator('.window[data-window="sessions"]').getByRole("link", { name: "시안 제작" }));
  await openMobile(page); await goApp(page, "세션", "sessions");
  await openLeft(page);
  expect(await held(page, left(page).getByRole("link", { name: "시안 제작" }))).toEqual(listed);
  await page.keyboard.press("Escape");
  await appView(page, "sessions").locator(".m-session", { hasText: "시안 제작" }).tap(); await openRight(page);
  const states = await right(page).getByRole("group", { name: "작업 상태" }).getByRole("button").allTextContents();
  const panel = [...states, ...labels(await rows(right(page).getByRole("region", { name: "세션 관리" }))), "세션 컨텍스트 복사"];
  await expect(right(page).getByRole("button", { name: /^세션 컨텍스트 복사/ })).toBeVisible();
  expect([...panel].sort()).toEqual([...labels(listed)].sort());
  await wide.context().close();
});

test("menus calculator-window: 계산 기록의 메뉴가 같다", async ({ page }) => {
  await openMobile(page); await goApp(page, "계산기", "calculator");
  for (const name of ["1", "2", "곱하기", "3", "계산"]) await appView(page, "calculator").getByRole("button", { name, exact: true }).tap();
  await openLeft(page);
  const mine = left(page).locator(".calc-history").getByText("12 × 3");
  await expect(mine).toBeVisible();
  await expect.poll(async () => (await api<{ items: unknown[] }>("/api/v1/calculator/history")).items.length).toBe(1);
  const wide = await wideFor(page, "계산기");
  expect(await held(page, mine)).toEqual(await desktop(wide, wide.locator('.window[data-window="calculator"]').getByText("12 × 3").last()));
  await wide.context().close();
});

test("menus blueprint-canvas: 빈 곳·노드·출력·포트의 메뉴가 같다", async ({ page }) => {
  await seed();
  const wide = await wideFor(page, "블루프린트"), window = wide.locator('.window[data-window="blueprint"]');
  await expect(window.locator(".bp-node")).toHaveCount(5);
  await openMobile(page); await goApp(page, "블루프린트", "blueprint");
  const app = appView(page, "blueprint");
  await expect(app.locator(".bp-node")).toHaveCount(5);
  await app.getByRole("button", { name: "화면에 맞추기" }).first().tap(); await page.waitForTimeout(500);
  await window.getByRole("button", { name: /화면에 맞추기|맞춤/ }).first().click(); await wide.waitForTimeout(500);
  // 노드도 도구도 없는 자리
  const empty = (stage: Locator) => stage.evaluate((element) => {
    const box = element.getBoundingClientRect();
    for (let y = 40; y < box.height - 40; y += 20) for (let x = 40; x < box.width - 40; x += 20) {
      if ([[0, 0], [-16, 0], [16, 0], [0, -16], [0, 16]].every(([dx, dy]) => { const hit = document.elementFromPoint(box.x + x + dx!, box.y + y + dy!); return hit && element.contains(hit) && !hit.closest(".bp-node, button, [role=toolbar], path, aside, form"); })) return { x, y };
    }
    throw new Error("빈 자리가 없습니다");
  });
  const stages = [app.locator(".bp-stage"), window.locator(".bp-stage")] as const;
  expect(await held(page, stages[0], await empty(stages[0]))).toEqual(await desktop(wide, stages[1], await empty(stages[1])));
  for (const id of ["n1", "p1", "out"]) {
    const node = `.bp-node[data-node-id="${id}"]`;
    expect(await held(page, app.locator(node))).toEqual(await desktop(wide, window.locator(`${node} .bp-node-head`)));
  }
  await wide.context().close();
});
