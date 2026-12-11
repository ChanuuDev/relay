import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { env, launch, ready, root, spawnEnv, stop, useRelayServer } from "./web-helpers";

// Relay 내장 봇의 화면. 진짜 Claude Code 대신 가짜 에이전트(tests/fixtures/native-bot/fake-agent.ts)를 돌린다.
// 보낸 말에 #slow·#denied·#crash·#ask·#more가 있으면 그 장면을 흉내 낸다.
// 다른 에이전트(Codex·Antigravity·Grok)는 fake-engines.ts가 흉내 낸다.
const BUN = path.join(root, "node_modules", "bun", "bin", "bun.exe");
const fake = (file: string) => JSON.stringify([path.join(root, "tests", "fixtures", "native-bot", file)]);
const FAKE: Record<string, string> = {
  RELAY_CLAUDE_CLI: BUN, RELAY_CLAUDE_CLI_ARGS: fake("fake-agent.ts"),
  RELAY_CODEX_CLI: BUN, RELAY_CODEX_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_ANTIGRAVITY_CLI: BUN, RELAY_ANTIGRAVITY_CLI_ARGS: fake("fake-engines.ts"),
  RELAY_GROK_CLI: BUN, RELAY_GROK_CLI_ARGS: fake("fake-engines.ts"),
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

/** 공통 드롭다운(shadcn Select)을 펼쳐 고른다. */
async function choose(select: Locator, option: string | RegExp) {
  await select.click();
  await select.page().getByRole("option", { name: option, exact: typeof option === "string" }).click();
  await expect(select.page().getByRole("listbox")).toHaveCount(0);
}
/** 드롭다운을 펼쳐 선택지를 읽고 닫는다. */
async function choices(select: Locator) {
  await select.click();
  const texts = await select.page().getByRole("option").allTextContents();
  await select.page().keyboard.press("Escape");
  await expect(select.page().getByRole("listbox")).toHaveCount(0);
  return texts;
}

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

test("Relay 봇: 화면에서 허락·거절한 대로 돌고, 늘 허락한 명령은 설정에 남으며, 답하는 중에 말을 더한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, group, input } = await makeBot(page, async (dialog) => {
    const ask = dialog.getByRole("switch", { name: "화면에서 허락받기" });
    await expect(ask).not.toBeChecked();
    await dialog.locator(".planner-switch", { has: page.getByLabel("화면에서 허락받기") }).click();
    await expect(ask).toBeChecked();
    // 전부 수준은 묻지 않으므로 고를 것이 없다.
    await dialog.getByRole("radio", { name: /전부/ }).click();
    await expect(ask).toHaveCount(0);
    await dialog.getByRole("radio", { name: /작업/ }).click();
    await expect(ask).toBeChecked();
  });
  const card = chat.locator(".chat-ask");
  const answer = chat.locator('.chat-msg[data-role="assistant"]').last();

  // 거절: 무엇을 하려는지 보이고, 거절하면 봇이 하지 않는다.
  await input.fill("원격에 올려 주세요 #ask");
  await input.press("Enter");
  await expect(card).toContainText("허락이 필요합니다", { timeout: 20_000 });
  await expect(card.locator(".chat-ask-detail")).toHaveText("git push origin main");
  await expect(chat.locator(".chat-pending")).toContainText("허락을 기다리는 중");
  await expect(group.locator(".chat-thread .chat-asking")).toBeVisible({ timeout: 10_000 });
  await card.getByRole("button", { name: "거절", exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(chat.locator(".chat-denials")).toContainText("git push origin main", { timeout: 20_000 });

  // 늘 허락: 봇이 이어서 하고, 규칙이 봇 설정에 남는다.
  await input.fill("다시 올려 주세요 #ask");
  await input.press("Enter");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByRole("button", { name: /늘 허락/ }).click();
  await expect(answer.locator(".chat-prose")).toContainText("다시 올려 주세요", { timeout: 20_000 });
  await expect(answer.locator(".chat-denials")).toHaveCount(0);
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: `${BOT} 설정` }).click();
  await expect(settings(page).getByRole("list", { name: "허락한 명령" })).toContainText("Bash(git push *)");
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);

  // 답하는 중에 말을 더한다. 더한 말은 기다리는 답 위에 놓이고, 답이 그 말까지 다룬다.
  await input.fill("천천히 해 주세요 #more");
  await input.press("Enter");
  await expect(input).toHaveAttribute("placeholder", "하는 일에 말을 더할 수 있습니다", { timeout: 20_000 });
  await expect(chat.getByRole("button", { name: "답 멈추기" })).toBeVisible();
  await input.fill("표로 정리해 주세요");
  await expect(chat.getByRole("button", { name: "말 더하기" })).toBeVisible();
  await input.press("Enter");
  await expect(chat.locator(".chat-msg").nth(-2)).toContainText("표로 정리해 주세요");
  await expect(answer.locator(".chat-prose")).toContainText("천천히 해 주세요 #more + 표로 정리해 주세요", { timeout: 20_000 });
  await expect(chat.locator(".chat-msg")).toHaveCount(7);
  expect(errors).toEqual([]);
});

test("Relay 봇: 설정 창에서 폴더·성격·기억을 고치고, 끄고, 지운다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const folder = path.join(realpathSync(env.dir), "프로젝트");
  mkdirSync(path.join(folder, "안쪽"), { recursive: true });
  await ready(page);
  const { chat, group } = await makeBot(page, async (dialog) => {
    // 프로젝트 폴더는 적지 않고 파일 탐색기에서 고른다.
    const choose = dialog.getByRole("button", { name: "폴더 고르기" });
    await choose.click();
    const picker = page.getByRole("dialog", { name: "프로젝트 폴더 고르기" });
    const list = picker.getByRole("listbox", { name: "폴더" });
    await expect(list).toBeFocused();
    await expect(picker.getByRole("group", { name: "즐겨찾기" }).getByRole("button").first()).toBeVisible();
    await picker.getByRole("searchbox", { name: "폴더 찾기" }).fill(path.dirname(folder));
    await picker.getByRole("searchbox", { name: "폴더 찾기" }).press("Enter");
    const row = list.getByRole("option", { name: /^프로젝트/ });
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(picker.locator(".folder-picker-target")).toContainText(folder);
    // 두 번 누르면 안으로 들어가고, 위 폴더로 나온다.
    await row.dblclick();
    await expect(picker.locator(".folder-picker-crumbs [aria-current]")).toHaveText("프로젝트");
    await expect(list).toContainText("안쪽");
    await picker.getByRole("button", { name: "위 폴더로" }).click();
    // Esc는 고르기 창만 닫고, 초점은 단추로 돌아온다.
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(choose).toBeFocused();
    // 다시 열면 보던 폴더에서 시작한다.
    await choose.click();
    await row.click();
    await picker.getByRole("button", { name: "이 폴더 고르기" }).click();
    await expect(picker).toHaveCount(0);
    await expect(dialog.getByRole("list", { name: "프로젝트 폴더" })).toContainText(folder);
    // 이미 고른 폴더는 다시 고를 수 없다.
    await dialog.getByRole("button", { name: "폴더 더 고르기" }).click();
    await row.click();
    await expect(picker.getByRole("button", { name: "이미 고른 폴더" })).toBeDisabled();
    await picker.getByRole("button", { name: "취소" }).click();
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
  await dialog.locator(".planner-switch", { has: page.getByLabel("봇 켜기") }).click();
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

test("Relay 봇: 예약을 만들어 지금 돌리면 답이 예약의 채팅에 남고, 고치고 끄고 지운다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, group } = await makeBot(page);
  const open = async () => {
    await group.locator(".chat-bot-row").hover();
    await group.getByRole("button", { name: `${BOT} 설정` }).click();
    await settings(page).getByRole("tab", { name: "예약" }).click();
  };
  await open();
  const dialog = settings(page);
  await expect(dialog).toContainText("아직 예약이 없습니다");
  await dialog.getByRole("button", { name: "새 예약" }).click();
  const make = dialog.getByRole("button", { name: "예약 만들기" });
  await expect(make).toBeDisabled();
  await dialog.getByLabel("시킬 말").fill("밤새 온 것을 정리해 줘\n- 메모\n- 수신함");
  await dialog.getByRole("button", { name: "월요일" }).click();
  await dialog.getByRole("button", { name: "수요일" }).click();
  await expect(dialog.locator(".botset-when-next")).toContainText("매주 월·수 오전 9:00");
  await dialog.getByRole("radio", { name: "주기" }).click();
  await dialog.getByLabel("간격", { exact: true }).fill("2");
  await choose(dialog.getByLabel("간격의 단위"), "분마다");
  // 너무 잦은 예약은 만들지 못한다.
  await expect(dialog.locator(".botset-when-next")).toContainText("5분부터");
  await expect(make).toBeDisabled();
  await choose(dialog.getByLabel("간격의 단위"), "시간마다");
  await expect(dialog.locator(".botset-when-next")).toContainText("2시간마다");
  await make.click();

  const item = dialog.getByRole("article", { name: "밤새 온 것을 정리해 줘" });
  await expect(item).toContainText("2시간마다");
  await expect(item).toContainText("다음 ");
  await item.getByRole("button", { name: "지금 실행" }).click();
  await item.getByRole("button", { name: "채팅 보기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chat.locator('.chat-msg[data-role="user"]')).toContainText("밤새 온 것을 정리해 줘");
  await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose').last()).toContainText("받은 말: (Relay 예약 실행입니다.", { timeout: 20_000 });
  await expect(group.locator(".chat-thread", { hasText: "예약: 밤새 온 것을 정리해 줘" })).toHaveCount(1);

  await open();
  await item.getByRole("button", { name: "고치기" }).click();
  await dialog.getByLabel("이름").fill("아침 정리");
  await dialog.getByRole("radio", { name: "정한 시각" }).click();
  await dialog.getByRole("button", { name: "저장" }).click();
  const renamed = dialog.getByRole("article", { name: "아침 정리" });
  await expect(renamed).toContainText("매일 오전 9:00");
  await renamed.locator(".planner-switch").click();
  await expect(renamed).toContainText("꺼짐");
  await renamed.getByRole("button", { name: "지우기" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).click();
  await expect(dialog).toContainText("아직 예약이 없습니다");
  expect(errors).toEqual([]);
});

test("Relay 봇: 에이전트와 그 에이전트의 모델·추론 강도를 골라 봇을 만든다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page, async (dialog) => {
    const agents = dialog.getByRole("radiogroup", { name: "에이전트" });
    await expect(agents.getByRole("radio")).toHaveCount(4);
    await expect(agents.getByRole("radio", { name: /Claude Code/ })).toHaveAttribute("aria-checked", "true");
    // 추론 강도는 고른 모델이 받는 것만 보인다.
    const model = dialog.getByLabel("모델", { exact: true });
    const effort = dialog.getByLabel("추론 강도");
    await expect(model).toContainText("기본", { timeout: 20_000 });
    await expect.poll(() => choices(effort)).toEqual(["기본", "낮음 (low)", "보통 (medium)", "높음 (high)"]);
    await choose(model, /Opus Fake/);
    expect(await choices(effort)).toContain("최대 (max)");
    await choose(effort, "최대 (max)");
    await expect(effort).toHaveText("최대 (max)");
    await choose(model, /Haiku Fake/);
    await expect(effort).toBeDisabled();
    await expect(effort).toHaveText("이 모델은 정할 수 없음");
    // 목록에 없는 모델은 직접 적는다. 고르면 바로 적을 수 있다.
    await choose(model, "직접 입력…");
    await expect(model).toBeFocused();
    await dialog.getByRole("button", { name: "목록에서 고르기" }).click();
    // 비용 한도는 없다.
    await expect(dialog).not.toContainText("비용 한도");

    // 다른 에이전트를 고르면 그 에이전트의 모델로 바뀌고, 할 수 없는 설정은 사라진다.
    await expect(dialog.getByRole("switch", { name: "화면에서 허락받기" })).toHaveCount(1);
    await agents.getByRole("radio", { name: /Grok/ }).click();
    await expect(model).toHaveText("기본 (Grok Fake)");
    expect(await choices(effort)).toEqual(["기본", "낮음 (low)", "높음 (high)"]);
    await expect(dialog.getByRole("switch", { name: "화면에서 허락받기" })).toHaveCount(0);
    await agents.getByRole("radio", { name: /Antigravity/ }).click();
    await choose(model, /Gemini Fake/);
    expect(await choices(effort)).toEqual(["기본", "낮음 (low)", "높음 (high)"]);
    await choose(effort, "높음 (high)");
  });
  await input.fill("안녕하세요");
  await input.press("Enter");
  const answer = chat.locator('.chat-msg[data-role="assistant"]').first();
  await expect(answer.locator(".chat-prose")).toContainText("안티그래비티가 받은 말:", { timeout: 20_000 });
  await expect(chat.locator(".chat-bot", { hasText: BOT })).toContainText(BOT);

  // 만든 뒤에는 에이전트를 바꿀 수 없고, 모델과 추론 강도는 바꿀 수 있다.
  await chat.locator(".chat-bot", { hasText: BOT }).hover();
  await chat.locator('button[aria-label*="설정"]').first().click();
  await expect(settings(page).locator(".botset-head").getByRole("img", { name: "Antigravity" })).toBeVisible();
  await expect(settings(page).getByRole("radiogroup", { name: "에이전트" })).toHaveCount(0);
  await expect(settings(page).getByLabel("모델", { exact: true })).toHaveText(/Gemini Fake/, { timeout: 20_000 });
  await expect(settings(page).getByLabel("추론 강도")).toHaveText("높음 (high)");
  expect(errors).toEqual([]);
});

test("Relay 봇: 에이전트가 없으면 설정 창이 까닭을 알린다", async ({ page }) => {
  await stop();
  const names = ["RELAY_CLAUDE_CLI", "RELAY_CODEX_CLI", "RELAY_ANTIGRAVITY_CLI", "RELAY_GROK_CLI"];
  for (const name of names) shared[name] = path.join(env.dir, "없는-에이전트.exe");
  try {
    await launch();
    await ready(page);
    const chat = await openChat(page);
    await chat.locator('.chat-sidebar-tools button[aria-label="봇 만들기"]').click({ timeout: 20_000 });
    await expect(settings(page).locator('.botset-notice[data-tone="warn"]')).toContainText("Claude Code를 쓸 수 없습니다", { timeout: 20_000 });
    for (const agent of await settings(page).getByRole("radiogroup", { name: "에이전트" }).getByRole("radio").all()) await expect(agent).toContainText("쓸 수 없음");
  } finally { for (const name of names) shared[name] = BUN; }
});
