import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { env, launch, ready, root, spawnEnv, stop, useRelayServer } from "./web-helpers";

// Relay 내장 봇의 화면. 진짜 Claude Code 대신 가짜 에이전트(tests/fixtures/native-bot/fake-agent.ts)를 돌린다.
// 보낸 말에 #slow·#denied·#crash가 있으면 그 장면을 흉내 낸다.
const FAKE: Record<string, string> = {
  RELAY_CLAUDE_CLI: path.join(root, "node_modules", "bun", "bin", "bun.exe"),
  RELAY_CLAUDE_CLI_ARGS: JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", "fake-agent.ts")]),
  FAKE_AGENT_DELAY: "250",
};
const shared = spawnEnv as Record<string, string | undefined>;
const before: Record<string, string | undefined> = {};
test.beforeAll(() => { for (const [key, value] of Object.entries(FAKE)) { before[key] = shared[key]; shared[key] = value; } });
test.afterAll(() => { for (const key of Object.keys(FAKE)) { if (before[key] === undefined) delete shared[key]; else shared[key] = before[key]; } });
useRelayServer();

const BOT = "코드 조수";

async function openChat(page: Page) {
  await page.locator('.dock-item[aria-label="채팅"]').click();
  const chat = page.locator('.window[data-window="chat"]');
  await expect(chat).toBeVisible();
  return chat;
}

const settings = (page: Page) => page.locator(".planner-dialog.botset");

/** 화면으로 봇을 만든다. 만들면 그 봇의 새 채팅이 열린다. */
async function makeBot(page: Page, fill?: (dialog: ReturnType<typeof settings>) => Promise<void>) {
  const chat = await openChat(page);
  await chat.locator('.chat-sidebar-tools button[aria-label="봇 만들기"]').click({ timeout: 20_000 });
  const dialog = settings(page);
  await expect(dialog).toBeVisible();
  const create = dialog.getByRole("button", { name: "봇 만들기" });
  await expect(create).toBeDisabled();
  await dialog.locator("#botset-name").fill(BOT);
  await fill?.(dialog);
  await create.click();
  await expect(dialog).toHaveCount(0);
  await expect(chat.locator(".chat-welcome")).toContainText(`${BOT}에게 무엇을 맡길까요?`);
  return { chat, group: chat.locator(".chat-bot", { hasText: BOT }), input: chat.getByLabel("보낼 말") };
}

test("Relay 봇: 화면에서 봇을 만들어 채팅하고, 걸음과 비용을 본다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, group, input } = await makeBot(page, async (dialog) => {
    await expect(dialog.getByRole("radio", { name: /작업/ })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("radio", { name: /읽기/ }).click();
    // 허락한 명령은 작업 수준에서만 고른다.
    await expect(dialog.locator("#botset-tools")).toHaveCount(0);
  });
  await input.fill("저장소를 살펴봐 주세요");
  await input.press("Enter");

  // 답하는 동안에는 지금 하는 일이 한 줄로 보이고, 보내기 자리에 멈춤 단추가 있다.
  await expect(chat.locator(".chat-pending")).toBeVisible();
  await expect(chat.getByRole("button", { name: "답 멈추기" })).toBeVisible();
  const answer = chat.locator('.chat-msg[data-role="assistant"]').first();
  await expect(answer.locator(".chat-prose")).toContainText("저장소를 살펴봐 주세요", { timeout: 20_000 });
  await expect(answer.locator(".chat-stats")).toContainText("차례 2회");
  await expect(answer.locator(".chat-stats")).toContainText("fake-model");
  await expect(answer.locator(".chat-stats")).toContainText("추정 $0.01 미만");

  // 진행 과정을 펼치면 걸음마다 무엇을 했는지 보인다.
  await answer.locator(".chat-activity button").first().click();
  await expect(answer.locator(".chat-tool-detail").first()).toHaveText("C:/relay/demo/SOUL.md");

  // 이어 말하면 같은 채팅에 쌓인다.
  await input.fill("고맙습니다");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').nth(1).locator(".chat-prose")).toContainText("받은 말: 고맙습니다", { timeout: 20_000 });
  await expect(group.locator(".chat-thread")).toHaveCount(1);

  // 새로 고쳐도 봇과 대화가 남는다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  const again = page.locator('.window[data-window="chat"]');
  await expect(again.locator(".chat-msg")).toHaveCount(4);
  await expect(again.locator(".chat-bot-name", { hasText: BOT })).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("Relay 봇: 거부된 명령을 답 아래에서 허락하고, 도는 답을 멈춘다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  await input.fill("작업 트리를 봐 주세요 #denied");
  await input.press("Enter");
  const denials = chat.locator(".chat-denials");
  await expect(denials).toContainText("이번에 거부된 것", { timeout: 20_000 });
  await expect(denials).toContainText("git status --short");
  await denials.getByRole("button", { name: /이 명령 허락/ }).click();
  await expect(denials.locator(".chat-allowed")).toContainText("허락함");

  // 허락한 규칙은 봇 설정에 들어간다.
  await denials.getByRole("button", { name: "봇 설정" }).click();
  await expect(settings(page).getByRole("list", { name: "허락한 명령" })).toContainText("Bash(git status *)");
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);

  // 오래 걸리는 답을 멈춘다. 오류가 아니라 멈춘 것으로 보인다.
  await input.fill("오래 걸리는 일 #slow");
  await input.press("Enter");
  await expect(chat.locator(".chat-pending")).toContainText("Read", { timeout: 20_000 });
  await chat.getByRole("button", { name: "답 멈추기" }).click();
  const stopped = chat.locator('.chat-error[data-tone="stopped"]');
  await expect(stopped).toContainText("답을 멈췄습니다", { timeout: 20_000 });
  await expect(stopped.getByRole("button", { name: "다시 보내기" })).toBeVisible();

  // 멈춘 뒤에도 같은 대화에서 이어 말한다.
  await input.fill("이어서 부탁합니다");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last().locator(".chat-prose")).toContainText("받은 말: 이어서 부탁합니다", { timeout: 20_000 });

  // 에이전트가 죽으면 까닭을 알린다.
  await input.fill("이번에는 죽어 주세요 #crash");
  await input.press("Enter");
  const failed = chat.locator('.chat-error[role="alert"]');
  await expect(failed).toContainText("boom: agent crashed", { timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("Relay 봇: 설정 창에서 폴더·성격·기억을 고치고, 끄고, 지운다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const folder = path.join(realpathSync(env.dir), "프로젝트");
  mkdirSync(folder);
  await ready(page);
  const { chat, group } = await makeBot(page, async (dialog) => {
    const folders = dialog.locator("#botset-folders");
    await folders.fill("상대/경로");
    await folders.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("절대 경로");
    await folders.fill(folder);
    await folders.press("Enter");
    await expect(dialog.getByRole("list", { name: "프로젝트 폴더" })).toContainText("프로젝트");
  });
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: `${BOT} 설정` }).click();
  const dialog = settings(page);
  await expect(dialog.getByRole("list", { name: "프로젝트 폴더" })).toContainText("프로젝트");

  // 성격(SOUL.md): 저장하고 창을 다시 열어도 남는다.
  await dialog.getByRole("tab", { name: "성격" }).click();
  const soul = dialog.getByLabel("SOUL.md");
  await expect(soul).toBeEnabled();
  await soul.fill("- 한국어로 답합니다.");
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog.locator(".botset-saved")).toContainText("저장했습니다");

  // 기억: 파일을 만들고 쓴다.
  await dialog.getByRole("tab", { name: "기억" }).click();
  await expect(dialog).toContainText("아직 기억이 없습니다");
  await dialog.getByLabel("새 기억 파일 이름").fill("규칙");
  await dialog.getByRole("button", { name: "기억 파일 만들기" }).click();
  const memory = dialog.getByLabel("규칙.md 내용");
  await memory.fill("커밋은 main에 한다");
  const save = dialog.getByRole("button", { name: "저장" });
  await save.click();
  await expect(save).toBeDisabled();

  await dialog.getByRole("button", { name: "닫기" }).first().click();
  await expect(dialog).toHaveCount(0);
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: `${BOT} 설정` }).click();
  await dialog.getByRole("tab", { name: "성격" }).click();
  await expect(dialog.getByLabel("SOUL.md")).toHaveValue(/- 한국어로 답합니다\./);
  await dialog.getByRole("tab", { name: "기억" }).click();
  await expect(dialog.getByLabel("규칙.md 내용")).toHaveValue("커밋은 main에 한다");

  // 끄면 봇 목록에 「꺼짐」으로 보인다.
  await dialog.getByRole("tab", { name: "설정" }).click();
  await dialog.locator(".planner-switch").click();
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog.locator(".botset-saved")).toContainText("저장했습니다");
  await dialog.getByRole("button", { name: "닫기" }).first().click();
  await expect(group.locator(".chat-bot-tag")).toHaveText("꺼짐");

  // 지우면 목록에서 사라진다.
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: `${BOT} 설정` }).click();
  await dialog.getByRole("button", { name: "봇 지우기" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(`「${BOT}」 봇을 지울까요?`);
  await confirm.getByRole("button", { name: "지우기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chat.locator(".chat-bot-name", { hasText: BOT })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Relay 봇: Claude Code가 없으면 설정 창이 까닭을 알린다", async ({ page }) => {
  await stop();
  const good = shared.RELAY_CLAUDE_CLI;
  shared.RELAY_CLAUDE_CLI = path.join(env.dir, "없는-claude.exe");
  try {
    await launch();
    await ready(page);
    const chat = await openChat(page);
    await chat.locator('.chat-sidebar-tools button[aria-label="봇 만들기"]').click({ timeout: 20_000 });
    await expect(settings(page).locator('.botset-notice[data-tone="warn"]')).toContainText("Claude Code를 쓸 수 없습니다", { timeout: 20_000 });
  } finally { shared.RELAY_CLAUDE_CLI = good; }
});
