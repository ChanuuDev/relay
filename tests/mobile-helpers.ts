import { expect, type CDPSession, type Locator, type Page } from "@playwright/test";
import { api, finished } from "./chat-helpers";
import { cli, env, record } from "./web-helpers";

/* 모바일 화면(src/web/mobile) 시험의 공용 도구: 휴대폰 한 대와, 앱마다 조금씩 채운 자료. */

/** 휴대폰 문맥. 폭만 바꿔 쓴다. */
export const phone = (width = 390, height = 844) => ({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

const DAY = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");
export const dateKey = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const at = (hour: number, minute = 0, day = new Date()) => `${dateKey(day)}T${pad(hour)}:${pad(minute)}`;

/** 메모·태스크·일정·설계도·세션을 한 벌 넣는다. 일정의 첨부가 태스크와 메모를 가리킨다. */
export async function seed() {
  const now = Date.now();
  await api("/api/v1/notes", { deletes: [], upserts: [
    { id: "f-relay", kind: "folder", parentId: null, name: "Relay", position: 1, createdAt: now, updatedAt: now },
    { id: "f-design", kind: "folder", parentId: "f-relay", name: "설계", position: 1, createdAt: now, updatedAt: now },
    { id: "n-design", kind: "note", parentId: "f-design", title: "모바일 설계안", position: 1, createdAt: now - DAY, updatedAt: now,
      body: "## 화면의 중심은 지금 하는 일\n\n대화를 읽을 때는 메시지와 입력창만 남깁니다. 이전 대화는 왼쪽에서 찾고, 연결된 자료는 오른쪽에서 확인합니다.\n\n## 검토할 화면\n\n- 블루프린트: 노드 연결과 출력\n- 일정: 선택한 날의 시간표\n\n| 화면 | 왼쪽 | 오른쪽 |\n|---|---|---|\n| 채팅 | 최근 대화 | 대화 정보 |\n| 태스크 | 프로젝트 | 속성 |\n\n```ts\nexport const width = Math.min(window.innerWidth * 0.86, 360);\n```\n" },
    { id: "n-rule", kind: "note", parentId: "f-design", title: "검토 기준", body: "ID 참조 · 초안 유지 · 화면 복원\n\n[[모바일 설계안]]", position: 2, createdAt: now, updatedAt: now - 1000 },
    { id: "n-weekly", kind: "note", parentId: null, title: "주간 회의", body: "지난주에 정한 것과 이번 주에 할 일", position: 2, createdAt: now, updatedAt: now - 2000 },
  ] });
  const task = (id: string, title: string, status: string, more: Record<string, unknown> = {}) => ({ id, title, memo: "", project: "Relay Mobile", provider: null, status, board: true, notes: [], design: null, blueprint: null, log: [], position: now, createdAt: now, updatedAt: now, completedAt: status === "done" ? now : null, ...more });
  await api("/api/v1/tasks", { deletes: [], upserts: [
    task("t-flow", "화면 흐름 검토", "todo", { memo: "패널을 열고 닫아도 적던 내용이 남는지 본다.", notes: ["n-design"], provider: "anthropic", position: 1 }),
    task("t-color", "테마 색상 확인", "doing", { position: 2 }),
    task("t-chat", "채팅 시안 제작", "done", { position: 3 }),
    task("t-panel", "패널 설계", "done", { position: 4 }),
    task("t-note", "메모 정리", "done", { position: 5 }),
    task("t-other", "서버 점검", "review", { project: "운영", position: 6 }),
  ] });
  const event = (id: string, title: string, start: string, end: string, more: Record<string, unknown> = {}) => ({ id, title, start, end, allDay: false, memo: "", color: "blue", attachments: [], createdAt: now, updatedAt: now, ...more });
  await api("/api/v1/events", { deletes: [], upserts: [
    event("e-meet", "디자인 회의", at(9, 30), at(10)),
    event("e-review", "화면 검토", at(13), at(14), { memo: "첫 화면과 패널을 함께 본다.", attachments: [{ kind: "note", id: "n-design" }, { kind: "task", id: "t-flow" }] }),
    event("e-team", "팀 회의", at(16), at(17)),
  ] });
  await api("/api/v1/blueprints", { deletes: [], upserts: [{ id: "b-mobile", slug: "mobile", title: "Relay Mobile", description: "", project: "relay", createdAt: now, updatedAt: now, graph: { version: 1,
    nodes: [
      { id: "n1", type: "note", x: 40, y: 60, data: { noteId: "n-design", mode: "ref" } },
      { id: "n2", type: "note", x: 40, y: 320, data: { noteId: "n-weekly", mode: "ref" } },
      { id: "p1", type: "prompt", x: 420, y: 160, data: { kind: "goal", title: "화면 검토", text: "모바일 화면에서 패널 전환과 입력 상태를 검토해 줘." } },
      { id: "n3", type: "note", x: 420, y: 480, data: { noteId: "n-rule", mode: "ref" } },
      { id: "out", type: "output", x: 800, y: 160, data: { budgetTokens: 8000, redactSecrets: true, deliveryStyle: "hybrid" } },
    ],
    edges: [
      { id: "e1", source: "n1", sourcePort: "out", target: "p1", targetPort: "in", order: 0 },
      { id: "e2", source: "n2", sourcePort: "out", target: "p1", targetPort: "in", order: 1 },
      { id: "e3", source: "p1", sourcePort: "out", target: "out", targetPort: "directive", order: 0 },
      { id: "e4", source: "n3", sourcePort: "out", target: "out", targetPort: "must", order: 0 },
    ] } }] });
  record("11111111-aaaa-4aaa-8aaa-111111111111", "시안 제작", "openai", "codex", "앱별 화면을 구성했고 패널 흐름을 검토했다.\n\n- 변경: 시안 일곱 장\n- 검증: 390px에서 가로 넘침 없음\n- 남은 일: 좁은 화면에서 양쪽 패널을 열고 닫으며 입력 중인 내용이 유지되는지 확인합니다.");
  cli(["update", "--session-id", "11111111-aaaa-4aaa-8aaa-111111111111", "--status", "handoff", "--summary", "테마 색상을 비교했다.\n\n- 결정: 기본 주색은 블루\n- 남은 일: 좁은 화면에서 양쪽 패널을 열고 닫으며 입력 중인 내용이 유지되는지 확인합니다."]);
  record("22222222-bbbb-4bbb-8bbb-222222222222", "로그인 점검", "anthropic", "claude-code", "로그인 콜백을 확인했다.");
}

/** 봇 하나와 대화 몇 개. 가짜 에이전트가 답한다(useFakeAgents). */
export async function seedChat(page: Page, texts = ["첫 화면을 정리해 줘"], title?: string, engine?: "codex" | "grok") {
  const { bot } = await api("/api/v1/bots/native", { name: "Relay", engine, level: "work", projectPaths: [env.dir] });
  let thread: any = null;
  for (const deadline = Date.now() + 20_000; !thread;) {
    try { thread = (await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: texts[0] })).thread; } catch (error) { if (Date.now() > deadline) throw error; await page.waitForTimeout(200); }
  }
  await finished(page, thread.id);
  for (const text of texts.slice(1)) { await api(`/api/v1/chats/${thread.id}/messages`, { text }); await finished(page, thread.id); }
  return { id: thread.id as string, botId: bot.id as string, title };
}

/** 확인 창(radix)은 뒤쪽 스크롤을 잠그는 <style>을 넣는데 CSP가 막는다. 데스크톱도 같고, 화면은 본래 스크롤되지 않아 달라지는 것이 없다. */
const BLOCKED_STYLE = /Applying inline style violates the following Content Security Policy/;
export function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/status of (409|410|422)/.test(message.text()) && !BLOCKED_STYLE.test(message.text())) errors.push(message.text()); });
  return errors;
}

export const left = (page: Page) => page.locator('.m-panel[data-side="left"]');
export const right = (page: Page) => page.locator('.m-panel[data-side="right"]');
export const appView = (page: Page, id: string) => page.locator(`.m-app[data-app="${id}"]`);
export async function openMobile(page: Page, route = "/") {
  await page.goto(`${env.url}${route}`);
  await expect(page.locator(".mobile")).toBeVisible();
  // 기존 앱·패널 시나리오는 채팅에서 시작한다. 홈 자체는 mobile.spec.ts에서 직접 연다.
  if (route === "/") await page.locator(".mh-grid").getByRole("button", { name: "채팅", exact: true }).tap();
}
export async function openLeft(page: Page) { await page.getByRole("button", { name: "메뉴 열기" }).click(); await expect(left(page)).toHaveAttribute("data-open", ""); }
export async function openRight(page: Page) { await page.getByRole("button", { name: "상세 열기" }).click(); await expect(right(page)).toHaveAttribute("data-open", ""); }
/** 홈에서 바로가기를 고르거나 전체 앱에서 찾는다. */
export async function goApp(page: Page, name: string, id: string) {
  if (!await page.locator(".mh").isVisible()) await page.getByRole("button", { name: "Relay 홈" }).click();
  const home = page.locator(".mh");
  const button = home.locator(".mh-grid").getByRole("button").filter({ has: page.getByText(name, { exact: true }) });
  if (await button.isVisible()) await button.click();
  else {
    await home.getByRole("button", { name: "전체 앱", exact: true }).click();
    await page.locator(".mh-panel .mh-grid").getByRole("button", { name, exact: true }).click();
  }
  await expect(appView(page, id)).toBeVisible();
  await expect(left(page)).not.toHaveAttribute("data-open", "");
}
/** 손가락으로 길게 눌러 그 자리의 메뉴를 연다. */
export async function longPress(page: Page, target: Locator, position?: { x: number; y: number }) {
  await target.scrollIntoViewIfNeeded(); await page.waitForTimeout(150);
  const box = (await target.boundingBox())!, hand = await fingers(page);
  await hand.down(1, { x: box.x + (position?.x ?? Math.min(box.width / 2, 90)), y: box.y + (position?.y ?? box.height / 2) });
  const menu = page.locator(".desktop-menu:not([data-leaving])");
  await expect(menu).toBeVisible({ timeout: 3000 });
  await hand.up(1); await page.waitForTimeout(80);
  return menu;
}
/** 화면 어디에도 가로 넘침이 없다. */
export const overflow = (page: Page) => page.evaluate(() => {
  const root = document.querySelector(".mobile")!, wide = root.clientWidth;
  return { page: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: Array.from(document.querySelectorAll<HTMLElement>(".m-app:not([hidden]) .window-body, .m-app:not([hidden]) .m-split-main")).filter((element) => element.scrollWidth > element.clientWidth + 1 || element.clientWidth > wide).map((element) => element.className) };
});

export type Point = { x: number; y: number };
/** 손가락 여러 개. 앞에 있던 점이 빠지면 그 손가락만 뗀 것이다. */
export async function fingers(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", points: Array<Point & { id: number }>) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(({ x, y, id }) => ({ x, y, id })) });
  let on: Array<Point & { id: number }> = [];
  return {
    async down(id: number, at: Point) { on = [...on, { id, ...at }]; await send("touchStart", on); },
    async to(moves: Record<number, Point>, steps = 1) {
      const from = on;
      for (let step = 1; step <= steps; step += 1) {
        on = from.map((one) => { const to = moves[one.id]; return to ? { id: one.id, x: one.x + (to.x - one.x) * (step / steps), y: one.y + (to.y - one.y) * (step / steps) } : one; });
        await send("touchMove", on);
      }
    },
    async up(id: number) { on = on.filter((one) => one.id !== id); if (on.length) await send("touchMove", on); else await send("touchEnd", []); },
    async cancel() { on = []; await send("touchCancel", []); },
  };
}
/** 손가락으로 끌어 옮기는 화면(그래프·사무실)을 한 번 민다. 그 직후의 첫 탭을 브라우저가 관성을 멈추는 탭으로 여겨 버리지 않는지 볼 때 쓴다. down은 화면의 위에서 얼마나 내려온 자리인지다. 그 위에 뜬 카드는 실제로 스크롤하는 곳이라 피한다. */
export async function slide(page: Page, stage: Locator, down = .6) {
  const { x, y, width, height } = (await stage.boundingBox())!, from = { x: x + width / 2 - 30, y: y + height * down }, hand = await fingers(page);
  expect(await stage.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), from)).toBe(true);
  await hand.down(1, from); await hand.to({ 1: { x: from.x + 70, y: from.y - 20 } }, 5); await hand.up(1);
}
