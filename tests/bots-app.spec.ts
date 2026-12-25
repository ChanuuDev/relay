import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { goApp, openMobile, phone } from "./mobile-helpers";
import { api, insideTurn, useFakeAgents } from "./chat-helpers";
import { peerPath, peerPaths } from "../src/remote/paths";
import { binary, env, ready, shot, spawnEnv } from "./web-helpers";

// Bots 앱: 봇의 원본을 만들고, 성격의 두 영역·기억·스킬을 고치고, 봇이 스스로 고친 것(relay self)과 부딪힐 때를 본다.
useFakeAgents();

const BOT = "개발 봇";
const bots = (page: Page) => page.locator('.window[data-window="bots"]');
const pane = (page: Page) => bots(page).locator(".botset-pane");
type Bot = { id: string; name: string; skills?: string[] };
const listed = async () => (await api<{ items: Bot[] }>("/api/v1/bots/native")).items;

/** 봇이 차례 안에서 부르는 `relay self`. 봇의 차례 하나를 돌려 두고 work가 부르는 만큼 부른 뒤 멈춘다. */
type Self = (...args: string[]) => { status: number | null; out: string; err: string };
const asSelf = <T,>(botId: string, work: (self: Self) => T) => insideTurn(botId, (inside) => work((...args) => {
  const result = spawnSync(binary, ["self", ...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 20_000, env: { ...spawnEnv, ...inside } });
  return { status: result.status, out: result.stdout, err: result.stderr };
}));

async function openBots(page: Page) {
  await page.locator('.dock-item[aria-label="Bots"]').click();
  await expect(bots(page)).toBeVisible();
  return bots(page);
}

for (const mobile of [false, true]) test.describe(mobile ? "휴대폰" : "데스크톱", () => {
  if (mobile) test.use(phone());
  test("Bots: 진행 대화와 고유 질문 수, 필터, 주제, 펼침과 초점", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const make = async (name: string) => (await api("/api/v1/bots/native", { name, level: "full", projectPaths: [] })).bot as Bot;
    const a = await make("기획 설계 봇"), b = await make("개발 봇"), idle = await make("영상 분석");
    const member = (bot: Bot, asking: boolean, busy = true) => ({ botId: bot.id, asking, busy });
    let pending = true, failed = false;
    const rooms = () => [
      { id: "shared", name: "프로젝트 방", lastMessageAt: 1, openAgendas: 2, bots: [member(a, pending), member(b, pending), member(idle, false, false)] },
      { id: "other", name: "모바일 개선", lastMessageAt: 2, openAgendas: 1, bots: [member(a, pending)] },
    ];
    await page.route("**/api/v1/chats/rooms", (route) => route.fulfill({ json: { schemaVersion: 1, items: rooms() } }));
    await page.route("**/api/v1/chats/rooms/*", (route) => route.fulfill({ json: { schemaVersion: 1,
      messages: [{ role: "bot", botId: a.id, state: "working", agendaId: route.request().url().endsWith("shared") ? "linked" : null }],
      agendas: [{ id: "linked", number: 4, title: "봇 목록 표시 항목", state: "open" }, { id: "other", number: 5, title: "관련 없는 주제", state: "open" }],
    } }));
    await page.route("**/api/v1/chats", (route) => route.fulfill({ status: failed ? 503 : 200, json: { schemaVersion: 1, items: [
      { adapterId: "native", targetId: "native:" + a.id, targetName: a.name, agent: "codex", preview: "", messageCount: 1, createdAt: 1, updatedAt: 3, id: "shared", title: "긴제목".repeat(18), state: "working", lastMessageAt: 3 },
    ] } }));
    await page.addInitScript(() => localStorage.setItem("relay-font-size", "18"));
    if (mobile) { await openMobile(page); await goApp(page, "Bots", "bots"); }
    else { await ready(page); await openBots(page); }
    const home = page.locator(".bots-home"), card = home.locator(".bots-card").filter({ hasText: a.name });
    await expect(home.locator(".bots-home-head")).toContainText("대화가 2개");
    await expect(home.locator(".bots-card").filter({ hasText: idle.name })).toContainText("대기 중");
    const filter = home.getByRole("button", { name: "확인 필요 2" });
    await filter.click();
    await expect(home.locator(".bots-card")).toHaveCount(2);
    await card.locator(".bots-review").click();
    await expect(card.locator("[data-work]").first()).toBeFocused();
    await expect(card.locator("[data-work]")).toHaveCount(3);
    await expect(card).toContainText("#4 봇 목록 표시 항목");
    await expect(card).not.toContainText("관련 없는 주제");
    await expect(card.locator(".bots-toggle")).toHaveAttribute("aria-expanded", "true");
    await shot(card, "bots-activity");
    expect(await card.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    if (mobile) expect((await card.locator(".bots-toggle").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    else expect(await card.locator(".bots-card-name strong").evaluate((node) => getComputedStyle(node).fontSize)).toBe("18px");
    await page.keyboard.press("Escape");
    await expect(card.locator(".bots-toggle")).toBeFocused();
    await card.locator(".bots-toggle").click();
    failed = true;
    await home.getByRole("button", { name: "새로 고침" }).click();
    await expect(home).toContainText("일부 대화를 불러오지 못했습니다");
    await expect(card.locator("[data-work]")).toHaveCount(2);
    pending = failed = false;
    await home.locator('[role="alert"]').getByRole("button").click();
    await expect(home).toContainText("이 상태의 봇이 없습니다");
    await home.getByRole("button", { name: "답하는 중 2" }).click();
    await expect(card.locator(".bots-toggle")).toHaveText("진행 중 3곳");
    expect(errors).toEqual([]);
  });
});

test("Bots: 열면 봇 전부와 예약·스킬·에이전트가 보이는 메인이 나오고, 봇을 고르면 상세로 갔다가 돌아온다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const make = async (name: string, extra: Record<string, unknown> = {}) => (await api("/api/v1/bots/native", { name, level: "work", projectPaths: [env.dir], ...extra })).bot as Bot;
  const crew = [
    await make("키오스크 개발", { description: "키오스크 프로젝트를 개발하고 관리한다", level: "full" }),
    await make("날씨 알림", { engine: "antigravity", description: "아침마다 오늘 날씨와 옷차림을 알려 준다" }),
    await make("오늘의 뉴스", { engine: "codex", description: "IT 소식을 모아 다섯 줄로 간추리고, 원문 주소를 함께 적어 하루에 한 번 보낸다. 같은 소식은 다시 보내지 않는다" }),
    await make("Relay 개발", { description: "Relay 저장소의 코드를 읽고 고친다", level: "full" }),
    await make("영상 분석", { engine: "antigravity" }),
    await make("일상 질문", { engine: "antigravity", level: "read" }),
    await make("코드 검토", { engine: "codex", description: "바뀐 코드를 읽고 위험한 곳을 짚는다", level: "read" }),
    await make("야간 정리", { description: "밤마다 받은 파일을 정리한다", enabled: false }),
    await make("문서 다듬기", { engine: "codex", description: "설계 문서의 문장을 다듬는다" }),
  ];
  const [kiosk, weather, news] = crew as [Bot, Bot, Bot];
  const schedule = (bot: Bot, title: string, rule: Record<string, unknown>) => api(`/api/v1/bots/native/${bot.id}/schedules`, { title, text: `${title}을 해 줘`, rule, enabled: true });
  await schedule(news, "아침 뉴스", { kind: "daily", time: "08:30", days: [1, 2, 3, 4, 5] });
  await schedule(weather, "오늘 날씨", { kind: "every", minutes: 120 });
  await api("/api/v1/bots/native/skills", { name: "weekly-report", text: "---\nname: weekly-report\ndescription: 주간 보고서를 쓸 때 쓴다.\n---\n\n# 주간 보고\n", base: "new" });
  await api(`/api/v1/bots/native/${kiosk.id}/skills`, { names: ["weekly-report"] });
  await ready(page);
  const app = await openBots(page), home = app.locator(".bots-home"), cards = home.locator(".bots-card");

  // 봇이 있어도 저절로 고르지 않는다. 왼쪽 목록은 첫 화면에서도 유지한다.
  await expect(cards).toHaveCount(9);
  await expect(app.locator(".bots-sidebar")).toBeVisible();
  const side = app.locator(".bots-sidebar");
  const width = await side.evaluate((el) => el.clientWidth);
  const search = side.getByRole("searchbox", { name: "봇 검색" });
  await search.fill("날씨");
  await expect(side.locator("[data-bot]")).toHaveCount(1);
  await expect(cards).toHaveCount(9);
  await search.clear();
  await expect(cards.filter({ hasText: "야간 정리" }).locator(".bots-card-chat")).toBeDisabled();
  await expect(home.locator(".bots-home-head")).toContainText("봇 9개 · 1개 꺼짐");
  await expect(cards.filter({ hasText: "야간 정리" })).toContainText("꺼짐");
  await expect(cards.filter({ hasText: "영상 분석" })).toContainText("맡은 일을 적지 않았습니다");
  await expect(cards.filter({ hasText: "날씨 알림" }).locator(".bots-card-next")).toBeVisible();
  // 먼저 올 예약이 위에 온다.
  await expect(home.locator(".bots-home-row[data-schedule]")).toHaveCount(2);
  await expect(home.locator('[data-skill="weekly-report"]')).toContainText("봇 1개");
  await expect(home.locator('.bots-home-agent[data-engine="grok"]')).toHaveAttribute("data-off", "");
  const control = await home.getByRole("button", { name: "봇 만들기" }).evaluate(el => {
    const style = getComputedStyle(el);
    return { height: style.height, radius: style.getPropertyValue("--radius-control").trim() };
  });
  await expect(cards.first().locator(".bots-card-chat")).toHaveCSS("border-radius", control.radius);
  await expect(home.getByRole("button", { name: "봇 만들기" })).toHaveCSS("border-radius", control.radius);
  await shot(page, "bots-home");
  // 본문은 다른 앱처럼 뒤를 옅게 비추는 유리다.
  expect(await app.locator(".bots-main").evaluate((element) => getComputedStyle(element).backdropFilter)).toContain("blur");

  // 카드 → 상세 → 메인. 돌아오면 보던 카드에 초점이 있다.
  await cards.filter({ hasText: "오늘의 뉴스" }).getByRole("button", { name: "오늘의 뉴스 설정" }).click();
  await expect(pane(page).locator(".botset-title")).toHaveText("오늘의 뉴스");
  await expect(app.locator(".bots-sidebar .bots-row", { hasText: "오늘의 뉴스" })).toHaveAttribute("aria-current", "true");
  await expect(pane(page).locator("#botset-name")).toHaveCSS("height", control.height);
  await expect(pane(page).getByRole("tablist")).toHaveCSS("border-radius", control.radius);
  await shot(page, "bots-detail");
  expect(await side.evaluate((el) => el.clientWidth)).toEqual(width);
  await search.fill("날씨");
  await expect(pane(page).locator(".botset-title")).toHaveText("오늘의 뉴스");
  await search.clear();
  const name = pane(page).getByLabel("이름", { exact: true });
  await name.fill("임시 이름");
  await side.getByRole("button", { name: "전체 현황" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "취소" }).click();
  await expect(name).toHaveValue("임시 이름");
  await pane(page).getByRole("button", { name: "취소" }).click();
  await expect(name).toHaveValue("오늘의 뉴스");
  await pane(page).getByRole("tab", { name: "설정" }).press("End");
  await expect(pane(page).getByRole("tab", { name: "예약" })).toHaveAttribute("aria-selected", "true");
  await app.getByRole("button", { name: "전체 현황" }).click();
  await expect(cards).toHaveCount(9);
  await expect(home.getByRole("button", { name: "오늘의 뉴스 설정" })).toBeFocused();

  // 예약과 스킬은 그 자리로 바로 간다.
  await home.locator(".bots-home-row", { hasText: "오늘 날씨" }).click();
  await expect(pane(page).locator(".botset-title")).toHaveText("날씨 알림");
  await expect(pane(page).getByRole("tab", { name: "예약" })).toHaveAttribute("aria-selected", "true");
  await app.getByRole("button", { name: "전체 현황" }).click();
  await home.locator('[data-skill="weekly-report"]').click();
  await expect(app.getByLabel("weekly-report 지침")).toHaveValue(/주간 보고/);

  // 봇을 지우거나 창을 닫았다 열어도 메인으로 돌아온다.
  await app.locator(".bots-row", { hasText: "문서 다듬기" }).click();
  await pane(page).getByRole("button", { name: "봇 지우기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).click();
  await expect(cards).toHaveCount(8);
  await home.getByRole("button", { name: "코드 검토 설정" }).click();
  await app.locator('[data-window-action="close"]').click();
  await expect(app).toHaveCount(0);
  await openBots(page);
  await expect(cards).toHaveCount(8);

  // 카드의 「채팅」은 상세를 거치지 않고 그 봇과 새 채팅을 연다.
  await cards.filter({ hasText: "키오스크 개발" }).getByRole("button", { name: "키오스크 개발 채팅" }).click();
  await expect(page.locator('.window[data-window="chat"] .chat-welcome')).toContainText("키오스크 개발에게 무엇을 맡길까요?");
  expect(errors).toEqual([]);
});

test("Bots: 기본 스킬과 MCP 서버를 키보드로 펼치고 접어도 입력이 유지된다", async ({ page }) => {
  await api("/api/v1/bots/native", { name: BOT, engine: "claude", level: "full", projectPaths: [] });
  await ready(page);
  const app = await openBots(page);
  await app.locator(".bots-row", { hasText: BOT }).click();
  const panel = pane(page);
  const skill = panel.getByRole("button", { name: "기본 스킬 보기" });
  await panel.getByRole("tab", { name: "성격" }).click();
  await expect(skill).toHaveAttribute("aria-expanded", "false");
  const motion = await skill.evaluateHandle((button) => {
    const states: string[] = [];
    button.parentElement!.addEventListener("animationstart", (event) => {
      const content = event.target as HTMLElement;
      if (content.dataset.slot === "collapsible-content") states.push(content.dataset.state!);
    });
    return states;
  });
  await skill.press("Enter");
  await expect(panel.locator(".botset-base-skill pre")).toBeVisible();
  // 펼치는 움직임이 시작되기 전에 접으면 움직임 하나가 생략된다.
  await expect.poll(() => motion.jsonValue()).toEqual(["open"]);
  await shot(page, "bots-skill-open");
  await skill.press("Space");
  await expect(panel.locator(".botset-base-skill pre")).toBeHidden();
  await expect.poll(() => motion.jsonValue()).toEqual(["open", "closed"]);
  await expect(skill).toBeFocused();

  await panel.getByRole("tab", { name: "설정" }).click();
  const mcp = panel.getByRole("button", { name: /^MCP 서버/ });
  const input = panel.getByLabel("MCP 서버 설정(JSON)");
  await mcp.click();
  const draft = '{"mcpServers":{"docs":{"command":"example"}}}';
  await input.fill(draft);
  await mcp.press("Space");
  await expect(input).toBeHidden();
  await expect(mcp).toContainText("docs");
  await mcp.press("Enter");
  await expect(input).toHaveValue(draft);
});

test("Bots: 봇을 만들고 성격의 두 영역을 고치며, 봇이 먼저 고친 글은 덮어쓰지 않고 지난 판으로 되돌린다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const app = await openBots(page);

  // 봇이 없으면 만드는 길을 보인다.
  await expect(app.locator(".bots-home-empty")).toContainText("아직 봇이 없습니다");
  await shot(page, "bots-empty");
  // 만들기를 그만두면 메인으로 돌아온다.
  await app.getByRole("button", { name: "봇 만들기", exact: true }).click();
  await pane(page).getByRole("button", { name: "취소" }).click();
  await app.locator(".bots-home-empty").getByRole("button", { name: "봇 만들기" }).click();
  const create = pane(page).getByRole("button", { name: "봇 만들기" });
  await expect(create).toBeDisabled();
  await pane(page).locator("#botset-name").fill(BOT);
  await pane(page).locator("#botset-description").fill("Relay 저장소의 코드를 읽고 고친다");
  await shot(page, "bots-create");
  await create.click();

  // 만든 봇이 목록에 생기고 바로 그 봇의 설정이 보인다.
  const row = app.locator(".bots-row", { hasText: BOT });
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(pane(page).locator(".botset-title")).toHaveText(BOT);
  await expect(pane(page).getByRole("tab")).toHaveText(["설정", "성격", "기억", "도구", "자료", "계정", "예약"]);
  const [bot] = await listed();
  expect(bot!.name).toBe(BOT);
  await shot(page, "bots-settings");

  // 자료: 제외할 것을 고르면 봇의 relay에서 바로 사라진다.
  const asBot = (args: string[]) => spawnSync(binary, [...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 20_000, env: { ...spawnEnv, RELAY_BOT_ID: bot!.id } });
  await api("/api/v1/notes", { upserts: [{ id: "note_private", kind: "note", parentId: null, title: "주인만 보는 메모", body: "비공개", position: null, createdAt: Date.now(), updatedAt: Date.now() }], deletes: [] });
  expect(asBot(["memo", "--find", "note_private"]).status).toBe(0);
  await pane(page).getByRole("tab", { name: "자료" }).click();
  await pane(page).getByRole("button", { name: "자료 제외" }).click();
  const picker = page.locator(".planner-picker");
  await picker.getByRole("radio", { name: "메모" }).click();
  await picker.getByRole("option", { name: /주인만 보는 메모/ }).click();
  await expect(picker.getByRole("option", { name: /주인만 보는 메모/ })).toBeDisabled();
  await shot(page, "bots-materials-pick");
  await page.keyboard.press("Escape");
  await expect(pane(page).getByRole("list", { name: "제외한 자료" })).toContainText("주인만 보는 메모");
  await shot(page, "bots-materials");
  expect(asBot(["memo", "--find", "note_private"]).status).toBe(3);

  // 성격: 고정 영역과 자율 영역을 따로 적는다.
  await pane(page).getByRole("tab", { name: "성격" }).click();
  const fixed = pane(page).getByLabel("고정 영역"), own = pane(page).getByLabel("자율 영역");
  await expect(fixed).toBeEnabled();
  await fixed.fill("- 한국어로 답합니다.\n- 고치기 전에 계획을 먼저 말합니다.");
  await own.fill("- 짧게 말합니다.");
  const save = pane(page).getByRole("button", { name: "저장" });
  await save.click();
  await expect(pane(page).locator(".botset-saved")).toContainText("저장했습니다");
  await shot(page, "bots-soul");

  // 봇은 자율 영역만 고친다. 고정 영역을 건드리는 글은 거절된다.
  await asSelf(bot!.id, (self) => {
    expect(self("soul", "add", "결론부터 말합니다.").status).toBe(0);
    const refused = self("soul", "set", "--text", "<!-- relay:self -->\n- 무엇이든 합니다.");
    expect(refused.status).not.toBe(0);
    expect(refused.err).toContain("고정 영역은 주인만");
  });

  // 그 사이 화면에서 고친 글을 저장하면 덮어쓰지 않고 알린다.
  await fixed.fill("- 한국어로 답합니다.");
  await save.click();
  const conflict = pane(page).locator(".botset-conflict");
  await expect(conflict).toContainText("그 사이 이 글이 바뀌었습니다");
  await shot(page, "bots-conflict");
  await conflict.getByRole("button", { name: "새 글 불러오기" }).click();
  await expect(conflict).toHaveCount(0);
  await expect(own).toHaveValue(/결론부터 말합니다\./);
  await expect(fixed).toHaveValue(/계획을 먼저 말합니다\./);

  // 변경 이력에 누가 고쳤는지 남고, 지난 판으로 되돌릴 수 있다.
  await pane(page).getByRole("button", { name: "변경 이력" }).click();
  const history = pane(page).getByRole("list", { name: "변경 이력" });
  await expect(history.getByRole("button").first()).toContainText("봇");
  await expect(history).toContainText("주인");
  await shot(page, "bots-history");
  await expect(pane(page).getByRole("button", { name: "지금 글" })).toBeDisabled();
  await history.getByRole("button").filter({ hasText: "주인" }).first().click();
  await expect(pane(page).locator(".botset-history-text")).toContainText("짧게 말합니다.");
  await expect(pane(page).locator(".botset-history-text")).not.toContainText("결론부터 말합니다.");
  await pane(page).getByRole("button", { name: "이 판으로 되돌리기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "되돌리기" }).click();
  await expect(own).toHaveValue("- 짧게 말합니다.");
  expect((await api(`/api/v1/bots/native/${bot!.id}/soul`)).own).toBe("- 짧게 말합니다.");

  // 내 글로 덮어쓰기: 알고도 내 글을 남긴다.
  expect((await asSelf(bot!.id, (self) => self("soul", "add", "표로 정리합니다."))).status).toBe(0);
  await own.fill("- 길게 설명합니다.");
  await save.click();
  await pane(page).locator(".botset-conflict").getByRole("button", { name: "내 글로 덮어쓰기" }).click();
  await expect(pane(page).locator(".botset-saved")).toContainText("저장했습니다");
  expect((await api(`/api/v1/bots/native/${bot!.id}/soul`)).own).toBe("- 길게 설명합니다.");

  // 머리의 「채팅」은 그 봇과 새 채팅을 연다.
  await pane(page).getByRole("button", { name: "채팅" }).click();
  await expect(page.locator('.window[data-window="chat"] .chat-welcome')).toContainText(`${BOT}에게 무엇을 맡길까요?`);
  expect(errors).toEqual([]);
});

test("Bots: 기억의 지난 판을 되돌리고, 스킬 보관함에서 만든 스킬을 봇에 배정한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const made = (await api("/api/v1/bots/native", { name: BOT, level: "work", projectPaths: [env.dir] })).bot as Bot;
  await ready(page);
  const app = await openBots(page);
  // 봇이 하나뿐이어도 저절로 고르지 않고 메인을 보인다.
  await expect(app.locator(".bots-card")).toHaveCount(1);
  await expect(pane(page)).toHaveCount(0);
  await shot(page, "bots-home-one");
  await app.getByRole("button", { name: `${BOT} 설정` }).click();
  await expect(app.locator(".bots-row", { hasText: BOT })).toHaveAttribute("aria-current", "true");

  // 기억: 만들고 고친 뒤, 봇이 고친 판에서 주인의 판으로 되돌린다.
  await pane(page).getByRole("tab", { name: "기억" }).click();
  await expect(pane(page)).toContainText("아직 기억이 없습니다");
  await pane(page).getByLabel("새 기억 파일 이름").fill("규칙");
  await pane(page).getByRole("button", { name: "기억 파일 만들기" }).click();
  const memory = pane(page).getByLabel("규칙.md 내용");
  await memory.fill("커밋은 main에 한다");
  const save = pane(page).getByRole("button", { name: "저장" });
  await save.click();
  await expect(save).toBeDisabled();
  await asSelf(made.id, (self) => {
    const read = JSON.parse(self("memory", "show", "규칙.md").out) as { version: string };
    expect(self("memory", "write", "규칙.md", "--text", "커밋은 브랜치에 한다", "--base", read.version).status).toBe(0);
    // 옛 버전으로는 봇도 덮어쓰지 못한다.
    expect(self("memory", "write", "규칙.md", "--text", "다시", "--base", read.version).status).not.toBe(0);
  });
  await memory.fill("커밋은 main에 하고 푸시한다");
  await save.click();
  await expect(pane(page).locator(".botset-conflict")).toContainText("그 사이 이 글이 바뀌었습니다");
  await pane(page).locator(".botset-conflict").getByRole("button", { name: "새 글 불러오기" }).click();
  await expect(memory).toHaveValue("커밋은 브랜치에 한다");
  await pane(page).getByRole("button", { name: "규칙.md 변경 이력" }).click();
  const history = pane(page).getByRole("list", { name: "변경 이력" });
  await expect(history.getByRole("button").first()).toContainText("봇");
  await history.getByRole("button").filter({ hasText: "주인" }).first().click();
  await expect(pane(page).locator(".botset-history-text")).toContainText("커밋은 main에 한다");
  await pane(page).getByRole("button", { name: "이 판으로 되돌리기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "되돌리기" }).click();
  await expect(memory).toHaveValue("커밋은 main에 한다");
  await shot(page, "bots-memory");

  // 스킬: 아직 없으면 보관함으로 가는 길을 보인다.
  await pane(page).getByRole("tab", { name: "도구" }).click();
  await pane(page).getByRole("button", { name: /기존 스킬 배정 관리/ }).click();
  await expect(pane(page)).toContainText("아직 스킬이 없습니다");
  await shot(page, "bots-skills-empty");
  await pane(page).getByRole("button", { name: "스킬 보관함 열기" }).click();
  await app.locator(".inventory").getByText("스킬 보관함 열기").click();
  const shelf = app.locator(".bots-skills");
  await expect(shelf.locator(".botset-title")).toHaveText("스킬 보관함");
  await expect(app.locator('.bots-row[data-shelf="skills"]')).toHaveAttribute("aria-current", "true");
  // 이름은 영문 소문자·숫자·하이픈이다.
  await shelf.getByLabel("새 스킬 이름").fill("주간 보고");
  await shelf.getByRole("button", { name: "스킬 만들기" }).click();
  await expect(shelf.getByRole("alert")).toBeVisible();
  await shelf.getByLabel("새 스킬 이름").fill("weekly-report");
  await shelf.getByRole("button", { name: "스킬 만들기" }).click();
  const text = shelf.getByLabel("weekly-report 지침");
  await expect(text).toHaveValue(/name: weekly-report/);
  await text.fill("---\nname: weekly-report\ndescription: 주간 보고서를 쓸 때 쓴다.\n---\n\n# 주간 보고\n\n1. 지난 주 커밋을 모은다.\n");
  await shelf.getByRole("button", { name: "저장" }).click();
  await expect(shelf.locator(".botset-saved")).toContainText("저장했습니다");
  await expect(shelf.getByRole("list", { name: "스킬 목록" })).toContainText("weekly-report");
  await expect(shelf).toContainText("아직 이 스킬을 쓰는 봇이 없습니다");
  await shot(page, "bots-skill-library");

  // 봇의 「스킬」 탭에서 켜면 그 봇에 배정되고, 보관함에 쓰는 봇이 보인다.
  await app.locator(".bots-row", { hasText: BOT }).click();
  await pane(page).getByRole("tab", { name: "도구" }).click();
  await pane(page).getByRole("button", { name: /기존 스킬 배정 관리/ }).click();
  const item = pane(page).locator('[data-skill="weekly-report"]');
  await expect(item).toContainText("주간 보고서를 쓸 때 쓴다.");
  await item.locator(".planner-switch").click();
  await expect(item).toHaveAttribute("data-placed", "true");
  await expect.poll(async () => (await listed())[0]?.skills).toEqual(["weekly-report"]);
  await shot(page, "bots-skills");
  await app.locator('.bots-row[data-shelf="skills"]').click();
  await app.locator(".inventory").getByText("스킬 보관함 열기").click();
  await shelf.locator(".bots-skill-users").getByRole("button", { name: BOT }).click();
  await expect(pane(page).getByRole("tab", { name: "도구" })).toHaveAttribute("aria-selected", "true");
  await pane(page).getByRole("button", { name: /기존 스킬 배정 관리/ }).click();

  // 봇이 만든 스킬 폴더는 `relay self skill add`로 보관함에 들어오고 그 봇에 배정된다.
  const folder = path.join(env.dir, "daily-note");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "SKILL.md"), "---\nname: daily-note\ndescription: 하루 기록을 남길 때 쓴다.\n---\n\n# 하루 기록\n");
  expect((await asSelf(made.id, (self) => self("skill", "add", folder))).status).toBe(0);
  await app.getByRole("button", { name: "봇 목록 새로 고침" }).click();
  await expect(pane(page).locator('[data-skill="daily-note"]')).toHaveAttribute("data-placed", "true");

  // 보관함에서 지우면 봇의 배정에서도 빠진다.
  await app.locator('.bots-row[data-shelf="skills"]').click();
  await app.locator(".inventory").getByText("스킬 보관함 열기").click();
  await expect(shelf.getByRole("list", { name: "스킬 목록" }).getByRole("button")).toHaveText([/daily-note/, /weekly-report/]);
  await shelf.locator('[data-skill="weekly-report"]').click();
  await shelf.getByRole("button", { name: "weekly-report 지우기" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("이 스킬을 쓰던 봇 1개에서도 빠집니다");
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).click();
  await expect(shelf.getByRole("list", { name: "스킬 목록" }).getByRole("button")).toHaveText([/daily-note/]);
  await expect.poll(async () => (await listed())[0]?.skills ?? []).toEqual(["daily-note"]);
  expect(errors).toEqual([]);
});

test("Bots: 좁은 창의 목록과 전체 현황·설정의 양 끝을 유지하고 다른 창의 변경을 확인한다", async ({ page }) => {
  const long = "상세한 이름의 검토 봇 ".repeat(4).trim();
  const bot = (await api("/api/v1/bots/native", { name: long, description: "한 줄이 넘는 긴 설명 ".repeat(12), level: "work", projectPaths: [env.dir] })).bot as Bot;
  await ready(page);
  const app = await openBots(page);
  const detail = pane(page);
  const side = app.locator(".bots-sidebar");
  const toggle = app.getByRole("button", { name: "봇 목록", exact: true });
  const layout = async (selector: string) => app.locator(selector).evaluate((el) => {
    const frame = el.closest(".bots-main")!;
    const box = el.getBoundingClientRect();
    return { left: Math.round(box.left), right: Math.round(box.right), extra: Math.max(frame.scrollWidth - frame.clientWidth, el.scrollWidth - el.clientWidth) };
  });
  for (const width of [600, 720, 800, 960, 1120, 1440]) {
    await app.evaluate((el, w) => { el.style.width = w + "px"; el.style.transform = "translate(0, 40px)"; }, width);
    await expect(side).toBeVisible({ visible: width > 720 });
    if (width <= 720) {
      await toggle.click();
      await expect(side.getByRole("searchbox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(side).toBeHidden();
    }
    await app.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const table = await layout(".bots-table");
    expect(table.extra, String(width)).toBe(0);
    await app.locator(".bots-card-open").click();
    await expect(detail.getByRole("tablist")).toBeVisible();
    const head = await layout(".botset-head");
    if (width === 1440) await shot(page, "bots-wide");
    expect(Math.abs(head.left - table.left), String(width)).toBeLessThanOrEqual(1);
    expect(Math.abs(head.right - table.right), String(width)).toBeLessThanOrEqual(1);
    expect(head.extra, String(width)).toBe(0);
    expect((await layout(".botset-config")).extra, String(width)).toBe(0);
    if (width <= 720) await toggle.click();
    await side.getByRole("button", { name: "전체 현황" }).click();
  }
  const handle = app.getByRole("separator");
  const originalWidth = await side.evaluate((el) => el.clientWidth);
  await handle.press("ArrowRight");
  await expect.poll(() => side.evaluate((el) => el.clientWidth)).toBeGreaterThan(originalWidth);
  await app.locator(".bots-card-open").click();
  const name = detail.getByLabel("이름", { exact: true });
  await name.fill("이 창의 초안");
  await api(`/api/v1/bots/native/${bot.id}`, { name: "다른 창의 변경" });
  await side.getByRole("button", { name: "봇 목록 새로 고침" }).click();
  await expect(detail.getByRole("alert")).toContainText("다른 화면에서 설정이 바뀌었습니다");
  await expect(name).toHaveValue("이 창의 초안");
  await expect(detail.getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await detail.getByRole("button", { name: /최신 설정/ }).click();
  await expect(name).toHaveValue("다른 창의 변경");
  await name.fill("저장하지 않은 변경");
  await app.locator('[data-window-action="close"]').click();
  await page.getByRole("alertdialog").getByRole("button", { name: "변경 버리기" }).click();
  await expect(app).toHaveCount(0);
});

test("Bots: 같은 엔진의 두 봇 중 한 봇의 사진만 저장하고, 지우기 초안은 취소한다", async ({ page }) => {
  const created = (await api("/api/v1/bots/native", { name: "설계 봇", level: "read" })).bot as Bot;
  await api("/api/v1/bots/native", { name: "구현 봇", level: "work" });
  await page.addInitScript(() => localStorage.setItem("relay-theme", "light"));
  await ready(page);
  const app = await openBots(page);
  await app.getByRole("button", { name: "설계 봇 설정" }).click();
  const edit = pane(page);
  const side = app.locator(".bots-sidebar");
  await edit.locator('.bot-profile-editor input[type="file"]').setInputFiles(path.resolve("src/web/public/icons/providers/openai.png"));
  await page.locator(".bot-profile-dialog").getByRole("button", { name: "적용" }).click();
  await expect(edit.locator("[data-profile]")).toHaveCount(1);
  await expect(side.locator("[data-profile]")).toHaveCount(0);
  await edit.getByLabel("이름", { exact: true }).fill("기획 설계 봇");
  await edit.getByRole("button", { name: "저장", exact: true }).click();
  await expect(side.locator("[data-profile]")).toHaveCount(1);
  await expect(side.locator(`[data-bot="${created.id}"]`)).toContainText("기획 설계 봇");
  await edit.getByRole("button", { name: "기본 아이콘", exact: true }).click();
  await page.locator(".bot-profile-dialog").getByRole("button", { name: "기본값으로 변경" }).click();
  await expect(edit.locator("[data-profile]")).toHaveCount(0);
  await edit.getByRole("button", { name: "취소", exact: true }).click();
  await expect(edit.locator("[data-profile]")).toHaveCount(1);
  await side.getByRole("button", { name: "전체 현황" }).click();
  await expect(app.locator(".bots-card [data-profile]")).toHaveCount(1);
  await expect(app.locator(".bots-home-agent [data-profile]")).toHaveCount(0);
  await expect(app.locator('.bots-home-agent[data-engine="codex"] [role="meter"]').first()).toBeVisible({ timeout: 20000 });
  await shot(page, "bots-profile-light");
  await page.route("**/api/v1/bots/native", (route) => route.abort());
  await app.getByRole("button", { name: "새로 고침", exact: true }).click();
  await expect(app.getByRole("alert")).toContainText("목록을 갱신하지 못했어요");
  await expect(app.locator(".bots-card")).toHaveCount(2);
  await page.unroute("**/api/v1/bots/native");
  await app.getByRole("alert").getByRole("button", { name: "다시 시도" }).click();
  await expect(app.getByRole("alert")).toHaveCount(0);
});

test("Bots: 다른 PC를 골라 봇을 만들고, 그 PC의 모델과 폴더로 고친다", async ({ page }) => {
  // 다른 PC와 중앙 서버 대신, 이 서버의 봇과 폴더를 다른 PC의 것처럼 돌려준다(중계 자체는 chat-hosted.test.ts가 본다).
  const pc = { id: "dev-desk", name: "작업실 PC" }, native = "/api/v1/bots/native";
  const root = path.join(env.dir, "먼 작업");
  mkdirSync(path.join(root, "키오스크"), { recursive: true });
  const here = (await api(native, { name: "이 PC 봇", level: "read" })).bot as Bot;
  const { engines } = await api<{ engines: Array<{ engine: string }> }>(native);
  const theirs = engines.map((item) => (item.engine === "claude" ? { ...item, ok: false, reason: "작업실 PC에 Claude Code가 없습니다." } : { ...item, ok: true, version: "9.9.9" }));
  const away = (bot: Bot) => (bot.id === here.id ? bot : { ...bot, peer: { ...pc, ready: true } });
  const asked: string[] = [];
  let online = true;
  await page.route((url) => url.pathname.startsWith(native), async (route) => {
    const request = route.request(), url = new URL(request.url()), owner = url.searchParams.get("owner");
    if (owner) { asked.push(`${request.method()} ${url.pathname.slice(native.length)}`); expect(owner).toBe(pc.id); url.searchParams.delete("owner"); }
    if (url.pathname === `${native}/engines`) {
      const engine = url.searchParams.get("engine")!, side = owner ? "작업실" : "이 PC";
      return route.fulfill({ json: { schemaVersion: 1, engines: [{ engine, models: [{ id: owner ? "desk-model" : "here-model", label: `${side} 모델`, efforts: ["low", "high"] }], base: { label: `${side} 기본`, efforts: ["low"] } }] } });
    }
    if (url.pathname === `${native}/inventory` && owner) return route.fulfill({ json: { rows: [], blocked: [], warnings: [], digest: "" } });
    const response = await route.fetch({ url: url.href });
    const data = await response.json().catch(() => null);
    if (url.pathname === native && request.method() === "GET") return route.fulfill({ response, json: { ...data, items: data.items.map(away), pcName: "거실 PC", pcs: online ? [{ ...pc, engines: theirs }] : [] } });
    return route.fulfill({ response, json: data?.bot ? { ...data, bot: away(data.bot) } : data });
  });
  const places = { schemaVersion: 1, platform: "win32", separator: path.sep, home: root, places: [{ id: "home", label: "작업실 사용자", path: root }], drives: [] };
  await page.route(`**/api/v1/pcs/${pc.id}/files/places`, (route) => route.fulfill({ json: places }));
  await page.route((url) => url.pathname === "/api/v1/files" && (url.searchParams.get("path") ?? "").startsWith("peer:"), async (route) => {
    const url = new URL(route.request().url()), target = peerPath(url.searchParams.get("path"))!;
    expect(target.device).toBe(pc.id);
    url.searchParams.set("path", target.path);
    const response = await route.fetch({ url: url.href });
    return route.fulfill({ response, json: peerPaths(await response.json(), pc.id) });
  });

  await ready(page);
  const app = await openBots(page);
  await app.getByRole("button", { name: "내 봇 추가" }).click();
  const form = pane(page), choose = async (label: string, option: string | RegExp) => { await form.getByLabel(label, { exact: true }).click(); await page.getByRole("option", { name: option }).click(); };
  const card = (name: string) => form.getByRole("radio", { name: new RegExp(name) });
  await expect(form.getByLabel("실행 PC")).toHaveText("거실 PC (이 PC)");
  await form.getByLabel("이름").fill("먼 개발 봇");
  await choose("모델", "이 PC 모델");

  // PC를 바꾸면 그 PC에서 쓸 수 있는 에이전트와 모델로 바뀌고, 앞 PC에서 고른 모델은 남지 않는다.
  await choose("실행 PC", pc.name);
  await expect(card("Claude Code")).toBeDisabled();
  await expect(card("Claude Code")).toHaveAttribute("aria-checked", "false");
  await expect(form.getByLabel("모델", { exact: true })).toHaveText("기본 (작업실 기본)");
  await card("Codex").click();
  await choose("모델", "작업실 모델");
  await form.getByRole("button", { name: "폴더 고르기" }).click();
  const picker = page.getByRole("dialog", { name: `${pc.name}의 프로젝트 폴더 고르기` });
  await expect(picker.getByRole("navigation", { name: "위치" })).toContainText("작업실 사용자");
  await picker.getByRole("option", { name: /키오스크/ }).click();
  await expect(picker.locator(".folder-picker-target")).toHaveText(path.join(root, "키오스크"));
  await picker.getByRole("button", { name: "이 폴더 고르기" }).click();
  await shot(page, "bots-create-away");

  // 고른 PC가 끊기면 이 PC에 대신 만들지 않는다.
  const submit = form.getByRole("button", { name: "봇 만들기" });
  online = false;
  await expect(submit).toBeDisabled({ timeout: 12_000 });
  await expect(form.getByLabel("실행 PC")).toHaveText(`${pc.name} · 연결 끊김`);
  online = true;
  await expect(submit).toBeEnabled({ timeout: 12_000 });
  await submit.click();
  await expect(form.locator(".botset-byline")).toContainText(pc.name);
  expect(asked).toContain("POST ");
  const made = (await listed()).find((bot) => bot.name === "먼 개발 봇") as Bot & { engine: string; model: string; projectPaths: string[] };
  expect(made).toMatchObject({ engine: "codex", model: "desk-model", projectPaths: [path.join(root, "키오스크")] });

  // 만든 뒤에도 그 PC의 모델과 에이전트로 바꾼다.
  await expect(form.getByLabel("실행 PC")).toHaveCount(0);
  await choose("추론 강도", /높음/);
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect(form.getByRole("status").filter({ hasText: "저장했습니다" })).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await card("Grok").click();
  await expect(card("Grok")).toHaveAttribute("aria-checked", "true");
  await form.getByRole("button", { name: "저장", exact: true }).click();
  await expect.poll(async () => (await listed()).find((bot) => bot.id === made.id)).toMatchObject({ engine: "grok", model: null });
  await shot(page, "bots-edit-away");
});
