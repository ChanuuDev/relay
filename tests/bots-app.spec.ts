import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { api, shot, useFakeAgents } from "./chat-helpers";
import { binary, env, ready, spawnEnv } from "./web-helpers";

// Bots 앱: 봇의 원본을 만들고, 성격의 두 영역·기억·스킬을 고치고, 봇이 스스로 고친 것(relay self)과 부딪힐 때를 본다.
useFakeAgents();

const BOT = "개발 봇";
const bots = (page: Page) => page.locator('.window[data-window="bots"]');
const pane = (page: Page) => bots(page).locator(".botset-pane");
type Bot = { id: string; name: string; skills?: string[] };
const listed = async () => (await api<{ items: Bot[] }>("/api/v1/bots/native")).items;

/** 봇이 차례 안에서 부르는 `relay self`. Relay가 봇 프로세스에 주는 RELAY_BOT_ID로 누구인지 안다. */
function self(botId: string, args: string[]) {
  const result = spawnSync(binary, ["self", ...args, "--data-dir", env.dir, "--json"], { cwd: env.dir, encoding: "utf8", timeout: 20_000, env: { ...spawnEnv, RELAY_BOT_ID: botId, RELAY_RUN_ID: "run-test" } });
  return { status: result.status, out: result.stdout, err: result.stderr };
}

async function openBots(page: Page) {
  await page.locator('.dock-item[aria-label="Bots"]').click();
  await expect(bots(page)).toBeVisible();
  return bots(page);
}

test("Bots: 봇을 만들고 성격의 두 영역을 고치며, 봇이 먼저 고친 글은 덮어쓰지 않고 지난 판으로 되돌린다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const app = await openBots(page);

  // 봇이 없으면 만드는 길을 보인다.
  await expect(app.locator(".bots-sidebar")).toContainText("아직 봇이 없습니다");
  await shot(page, "bots-empty");
  await app.locator(".bots-sidebar").getByRole("button", { name: "봇 만들기" }).first().click();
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
  await expect(pane(page).getByRole("tab")).toHaveText(["설정", "성격", "기억", "스킬", "자료", "계정", "예약"]);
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
  expect(self(bot!.id, ["soul", "add", "결론부터 말합니다."]).status).toBe(0);
  const refused = self(bot!.id, ["soul", "set", "--text", "<!-- relay:self -->\n- 무엇이든 합니다."]);
  expect(refused.status).not.toBe(0);
  expect(refused.err).toContain("고정 영역은 주인만");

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
  expect(self(bot!.id, ["soul", "add", "표로 정리합니다."]).status).toBe(0);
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
  const read = JSON.parse(self(made.id, ["memory", "show", "규칙.md"]).out) as { version: string };
  expect(self(made.id, ["memory", "write", "규칙.md", "--text", "커밋은 브랜치에 한다", "--base", read.version]).status).toBe(0);
  // 옛 버전으로는 봇도 덮어쓰지 못한다.
  expect(self(made.id, ["memory", "write", "규칙.md", "--text", "다시", "--base", read.version]).status).not.toBe(0);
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
  await pane(page).getByRole("tab", { name: "스킬" }).click();
  await expect(pane(page)).toContainText("아직 스킬이 없습니다");
  await shot(page, "bots-skills-empty");
  await pane(page).getByRole("button", { name: "스킬 보관함 열기" }).click();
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
  await pane(page).getByRole("tab", { name: "스킬" }).click();
  const item = pane(page).locator('[data-skill="weekly-report"]');
  await expect(item).toContainText("주간 보고서를 쓸 때 쓴다.");
  await item.locator(".planner-switch").click();
  await expect(item).toHaveAttribute("data-placed", "true");
  await expect.poll(async () => (await listed())[0]?.skills).toEqual(["weekly-report"]);
  await shot(page, "bots-skills");
  await app.locator('.bots-row[data-shelf="skills"]').click();
  await shelf.locator(".bots-skill-users").getByRole("button", { name: BOT }).click();
  await expect(pane(page).getByRole("tab", { name: "스킬" })).toHaveAttribute("aria-selected", "true");

  // 봇이 만든 스킬 폴더는 `relay self skill add`로 보관함에 들어오고 그 봇에 배정된다.
  const folder = path.join(env.dir, "daily-note");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "SKILL.md"), "---\nname: daily-note\ndescription: 하루 기록을 남길 때 쓴다.\n---\n\n# 하루 기록\n");
  expect(self(made.id, ["skill", "add", folder]).status).toBe(0);
  await app.getByRole("button", { name: "봇 목록 새로 고침" }).click();
  await expect(pane(page).locator('[data-skill="daily-note"]')).toHaveAttribute("data-placed", "true");

  // 보관함에서 지우면 봇의 배정에서도 빠진다.
  await app.locator('.bots-row[data-shelf="skills"]').click();
  await expect(shelf.getByRole("list", { name: "스킬 목록" }).getByRole("button")).toHaveText([/daily-note/, /weekly-report/]);
  await shelf.locator('[data-skill="weekly-report"]').click();
  await shelf.getByRole("button", { name: "weekly-report 지우기" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("이 스킬을 쓰던 봇 1개에서도 빠집니다");
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).click();
  await expect(shelf.getByRole("list", { name: "스킬 목록" }).getByRole("button")).toHaveText([/daily-note/]);
  await expect.poll(async () => (await listed())[0]?.skills ?? []).toEqual(["daily-note"]);
  expect(errors).toEqual([]);
});
