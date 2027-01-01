import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectTyped, env, cli, launch, ready, root, shot, spawnEnv, stop, useRelayServer } from "./web-helpers";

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
  FAKE_AGENT_DELAY: "250", FAKE_AGENT_PLAIN: "1", RELAY_NO_AGENT_USAGE: "0",
};
const shared = spawnEnv as Record<string, string | undefined>;
const before: Record<string, string | undefined> = {};
test.beforeAll(() => {
  // 이 PC의 진짜 설정(~/.claude.json 등)을 읽지 않게 시험용 사용자 폴더를 쓴다.
  FAKE.RELAY_USER_HOME = mkdtempSync(path.join(tmpdir(), "relay-chat-home-"));
  writeFileSync(path.join(FAKE.RELAY_USER_HOME, ".claude.json"), JSON.stringify({ mcpServers: { docs: { command: "docs-server" } } }));
  for (const [key, value] of Object.entries(FAKE)) { before[key] = shared[key]; shared[key] = value; }
});
test.afterAll(() => {
  for (const key of Object.keys(FAKE)) { if (before[key] === undefined) delete shared[key]; else shared[key] = before[key]; }
  rmSync(FAKE.RELAY_USER_HOME!, { recursive: true, force: true });
});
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

/** 뜨고 사라지는 움직임이 끝나기를 기다린다. */
// 바뀐 레이아웃으로 전환이 취소되면 finished가 AbortError로 끝난다. 이어진 전환까지 기다린다.
const settled = (target: Locator) => target.evaluate(async (element) => {
  for (;;) {
    const running = element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running");
    if (!running.length) return;
    await Promise.all(running.map((animation) => animation.finished.catch((error) => {
      if (error.name !== "AbortError") throw error;
    })));
  }
});

async function clearEditor(input: Locator) {
  await input.press("Control+a");
  await input.press("Backspace");
  await expectTyped(input, "");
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

test("보내기와 말 더하기, 답 멈추기는 짧은 툴팁으로 이름을 알리고 입력한 글을 가리지 않는다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page);
  const hover = async (name: string) => {
    const button = chat.getByRole("button", { name, exact: true });
    await button.hover();
    const hint = page.locator(".button-tooltip");
    await expect(hint).toHaveText(name);
    await expect(button).not.toHaveAttribute("title");
    const [tip, text] = [(await hint.boundingBox())!, (await input.boundingBox())!];
    expect(tip.x >= text.x + text.width || tip.x + tip.width <= text.x || tip.y >= text.y + text.height || tip.y + tip.height <= text.y, `${name} 툴팁이 글을 가림`).toBe(true);
    await shot(chat.locator(".chat-stage"), `composer-tooltip-${name}`);
  };
  await input.fill("작업을 확인해 주세요 #more");
  await hover("보내기");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-placeholder", "Add a follow-up...", { timeout: 20_000 });
  await hover("답 멈추기");
  await input.fill("추가로 확인할 내용");
  await hover("말 더하기");
  await input.press("Enter");
  await expect(chat.locator(".chat-reply")).toContainText("추가로 확인할 내용");
});

test("서브에이전트의 진행과 기록은 작업별로 열리고 다음 답변과 섞이지 않는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  const bar = chat.locator(".subagent-bar");
  const dialog = page.getByRole("dialog", { name: /서브에이전트/ });
  await input.fill("의상과 신발을 각각 확인해 주세요 #agents");
  await input.press("Enter");
  await expect(bar).toContainText("2명 작업 중", { timeout: 25_000 });
  await expect(chat.locator(".chat-column")).not.toContainText("의상 메시");
  // 입력창 윗변에 붙고 양옆은 둥근 모서리만큼 안으로 들어간 탭이다.
  await expect.poll(async () => {
    const [tab, box] = [(await bar.boundingBox())!, (await chat.locator(".chat-input").boundingBox())!];
    return [box.y - tab.y - tab.height, tab.x - box.x, box.x + box.width - tab.x - tab.width].map(Math.round);
  }).toEqual([0, 24, 24]);
  await shot(chat.locator(".chat-stage"), "subagent-bar");
  await bar.click();
  await expect(dialog).toContainText("앞치마와 옆머리");
  await expect(dialog).toContainText("의상 메시");
  await expect(dialog).toContainText("character/apron.json");
  await expect(dialog).not.toContainText("raw output");
  await shot(dialog, "subagent-log");
  await dialog.getByRole("button", { name: /Aristotle/ }).click();
  await expect(dialog).toContainText("발목의 연결 부분");
  await expect(dialog).not.toContainText("의상 메시");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await input.fill("결과를 알려주세요");
  await input.press("Enter");
  await expect(bar).toContainText("1명 실패");
  await expect(chat.locator(".chat-pending")).toHaveCount(0);
  await page.reload();
  await expect(bar).toContainText("1명 실패");
  await input.fill("다음 작업");
  await input.press("Enter");
  await expect(bar).toHaveCount(0);
  await expect(chat.locator(".subagent-history")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await chat.locator(".subagent-history").click();
  await expect(dialog).toContainText("머리카락 사이에 간격");
  await dialog.getByRole("button", { name: /Aristotle/ }).click();
  await expect(dialog).toContainText("신발 파일을 열지 못했습니다.");
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(dialog, "subagent-narrow");
  await dialog.getByRole("button", { name: "작업 기록 닫기" }).click();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Relay 봇: 화면에서 봇을 만들어 채팅하고, 걸음과 비용을 본다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, group, input } = await makeBot(page, async (dialog) => {
    await expect(dialog.getByRole("radio", { name: /전체 액세스/ })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("radio", { name: /플랜/ }).click();
    // 허락한 명령은 작업 수준에서만 고른다.
    await expect(dialog.locator("#botset-tools")).toHaveCount(0);
  });
  await input.fill("저장소를 살펴봐 주세요");
  await input.press("Enter");

  // 답하는 동안에는 지금 하는 일이 한 줄로 보이고, 보내기 자리에 멈춤 단추가 있다.
  await expect(chat.locator(".chat-pending")).toBeVisible();
  await expect(chat.getByRole("button", { name: "답 멈추기" })).toBeVisible();
  const answer = chat.locator('.chat-msg[data-role="assistant"]').first();
  await expect(answer.locator(":scope > .chat-reply .chat-prose")).toContainText("저장소를 살펴봐 주세요", { timeout: 20_000 });
  await expect(answer.locator(".chat-stats")).toContainText("차례 2회");
  await expect(answer.locator(".chat-stats")).toContainText("fake-model");
  await expect(answer.locator(".chat-stats")).toContainText("추정 $0.01 미만");

  // 완료 뒤에도 설명은 그대로 남고, 도구 상세만 펼친다.
  await expect(answer.locator(".chat-activity-toggle")).toHaveCount(0);
  await expect(answer.locator(".chat-step-note").first()).toBeVisible();
  await expect(answer.locator(".chat-tool-detail").first()).toBeHidden();
  await answer.locator(".chat-tool-group summary").first().click();
  await expect(answer.locator(".chat-tool-detail").first()).toBeVisible();
  await expect(answer.locator(".chat-tool-detail").first()).toHaveText("C:/relay/demo/SOUL.md");

  // 이어 말하면 같은 채팅에 쌓인다.
  await input.fill("고맙습니다");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').nth(1).locator(":scope > .chat-reply .chat-prose")).toContainText("받은 말: 고맙습니다", { timeout: 20_000 });
  await expect(group.locator(".chat-thread")).toHaveCount(1);

  // 새로 고쳐도 봇과 대화가 남는다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  const again = page.locator('.window[data-window="chat"]');
  await expect(again.locator(".chat-msg")).toHaveCount(4);
  await expect(again.locator(".chat-bot-name", { hasText: BOT })).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("Relay 봇: 도구 1670회 뒤에도 추가 입력 사이의 중간 글을 실행 중과 재조회 때 한 번씩 보인다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  const send = async (text: string) => { await input.fill(text); await input.press("Enter"); };
  await send("검토를 시작해 주세요 #longprogress");
  const notes = chat.locator(".chat-step-note");
  await expect(notes).toHaveText(["살펴보겠습니다."]);
  await send("시연 페이지를 알려 주세요");
  await expect(chat.locator(".chat-pending")).toContainText("도구 1670회", { timeout: 30_000 });
  const expected = ["살펴보겠습니다.", "중간 검토를 마쳤습니다.", "시연 페이지는 demo.html입니다."];
  await expect(notes).toHaveText(expected);
  await expect(notes.last()).toBeVisible();
  await expect(chat.locator(".chat-activity-toggle")).toHaveCount(0);
  await expect(chat.locator(".chat-pending .chat-tool-group")).toHaveCount(2);
  await shot(chat.locator(".chat-stage"), "long-chat-working");
  await send("검토를 마쳐 주세요");
  const final = chat.locator('.chat-msg[data-role="assistant"] > .chat-reply');
  await expect(final).toContainText("검토를 마쳐 주세요");
  await page.reload();
  await expect(final).toContainText("검토를 마쳐 주세요");
  await expect(notes).toHaveText(expected);
  await expect(final).not.toContainText("시연 페이지는 demo.html입니다.");
  await expect(chat.locator('.chat-before-steer + [data-role="user"]')).toContainText(["시연 페이지를 알려 주세요", "검토를 마쳐 주세요"]);
  await shot(chat.locator(".chat-stage"), "long-chat-reopened");
  expect(errors).toEqual([]);
});

test("Codex 도구 95회와 연속 질문 뒤에도 앞의 두 답과 12개를 넘는 설명이 남는다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page, dialog => dialog.getByRole("radio", { name: /Codex/ }).click());
  const send = async (text: string) => { await input.fill(text); await input.press("Enter"); };
  const notes = chat.locator(".chat-step-note");
  const expected = ["살펴보겠습니다.", "첫 파일을 확인했습니다."];
  await send("변경 파일 검토 #longprogress #steer");
  await expect(notes).toHaveText([expected[0]!]);
  await send("첫 결과를 알려 주세요");
  await expect(notes).toHaveText(expected);
  await send("계속 확인해 주세요");
  await expect(chat.locator(".chat-status")).toContainText("도구 95회", { timeout: 20_000 });
  for (let n = 6; n <= 95; n += 6) expected.push(n + "개를 확인했습니다.");
  const check = async () => {
    await expect(notes).toHaveText(expected);
    await expect(chat.locator(".chat-before-steer .chat-step-note").nth(0)).toHaveText(expected[0]!);
    await expect(chat.locator(".chat-before-steer .chat-step-note").nth(1)).toHaveText(expected[1]!);
    await expect(chat.locator(".chat-before-steer + [data-role=user]").nth(0)).toContainText("첫 결과를 알려 주세요");
    await expect(chat.locator(".chat-before-steer + [data-role=user]").nth(1)).toContainText("계속 확인해 주세요");
  };
  await check();
  await page.reload();
  await check();
  await notes.first().scrollIntoViewIfNeeded();
  await shot(chat.locator(".chat-stage"), "codex-history");
  await send("확인을 마쳐 주세요");
  await expect(chat.locator('.chat-msg[data-role="assistant"] > .chat-reply')).toContainText("확인을 마쳐 주세요");
  await page.reload();
  await check();
});

test("모바일 인벤토리 질문으로 취소·등록하고 명시한 다음 도구는 바로 위임한다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page);
  await page.setViewportSize({ width: 390, height: 780 });
  const card = chat.locator('.chat-ask[data-kind="question"]');
  const list = () => cli(["inventory", "list"]);
  const submit = async (name: string, text: string) => {
    const folder = path.join(env.dir, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "SKILL.md"), "---\nname: " + name + "\ndescription: Test\n---\n");
    writeFileSync(path.join(env.dir, "chat-install.json"), JSON.stringify({
      baseRevision: list().revision, operations: [{ op: "manual", kind: "skill", name, value: folder }],
    }));
    await input.fill(text);
    await chat.getByRole("button", { name: "보내기", exact: true }).click();
  };
  for (const accept of [false, true]) {
    await submit("chat-tool", "등록해 줘 #inventory");
    await expect(card.locator("legend")).toContainText("chat-tool", { timeout: 15000 });
    expect(list().revision).toBe(0);
    const send = card.getByRole("button", { name: "답변 보내기" });
    await expect(send).toBeInViewport();
    await card.getByRole("radio", { name: accept ? "등록하기" : "취소" }).check();
    await send.click();
    await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText(accept ? "inventory-applied" : "inventory-cancelled");
    await expect(card).toHaveCount(0);
    expect(list().revision).toBe(accept ? 1 : 0);
  }
  expect(list().history[0].approval).toBe("chat");
  await submit("chat-draw", "chat-draw 알아서 설치해줘");
  await expect.poll(() => list().revision, { timeout: 12000 }).toBe(2);
  expect(list().history[0].approval).toBe("delegated");
  await expect(card).toHaveCount(0);
});

test("전체 액세스 Codex 비동기 질문에 선택하거나 직접 입력해 같은 차례에 답한다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page, (dialog) => dialog.getByRole("radio", { name: /Codex/ }).click());
  for (const text of ["빨강", "초록으로 해 주세요"]) {
    await input.fill("색을 골라 주세요 #asyncinput #steer");
    await input.press("Enter");
    const card = chat.locator('.chat-ask[data-kind="question"]');
    await expect(card).toHaveCount(1, { timeout: 20_000 });
    await expect(card.locator("legend")).toHaveText("어느 색으로 할까요?");
    await expect(chat.getByText("어느 색으로 할까요?", { exact: true })).toHaveCount(1);
    if (text === "빨강") {
      await page.locator('.dock-item[aria-label="Bots"]').click();
      const row = page.locator(".bots-card").filter({ hasText: BOT });
      await expect(row.locator(".bots-toggle")).toHaveText("진행 중 1곳");
      await row.locator(".bots-review").click();
      await expect(row.locator(".bots-toggle")).toHaveAttribute("aria-expanded", "false");
    }
    await card.locator(".chat-question-option", { hasText: text === "빨강" ? text : "직접 입력" }).click();
    if (text !== "빨강") await card.locator("textarea").fill(text);
    const send = card.getByRole("button", { name: "답변 보내기" });
    await expect(send).toBeInViewport();
    if (text === "빨강") await shot(page, "codex-async");
    await send.click();
    await expect(card).toHaveCount(0);
    await expect(chat.locator('.chat-msg[data-role="assistant"]').last().locator(":scope > .chat-reply .chat-prose")).toContainText("답변: " + text, { timeout: 20_000 });
  }
});

test("Codex 봇은 전체 액세스로 시작하고 같은 대화에서 모드를 바꾸면 다음 실행에 적용한다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page, (dialog) => dialog.getByRole("radio", { name: /Codex/ }).click());
  const mode = chat.getByRole("button", { name: /^봇 모드/ });
  const answers = chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose');
  for (const [index, [label, expected]] of ([["전체 액세스", "full"], ["플랜", "read-only"], ["작업", "workspace-write"], ["전체 액세스", "full"]] as const).entries()) {
    if (index) {
      await mode.click();
      const menu = page.getByRole("dialog", { name: "봇 모드" });
      // Codex는 작업 수준에서 샌드박스 밖의 명령을 한 번씩 물을 수 있어 「승인 요청」도 고를 수 있다.
      await expect(menu.getByRole("radio")).toHaveCount(4);
      if (index === 1) await shot(page, "codex-mode");
      await menu.getByRole("radio", { name: new RegExp(`^${label}`) }).click();
    }
    await expect(mode).toHaveText(label);
    await input.fill("#mode");
    await input.press("Enter");
    await expect(answers.nth(index)).toContainText(expected, { timeout: 20_000 });
  }

  // 승인 요청: 샌드박스 밖에서 돌리려는 명령을 원문·실행 폴더와 함께 보고 한 번만 허락한다. Codex에는 「늘 허락」이 없다.
  await mode.click();
  await page.getByRole("dialog", { name: "봇 모드" }).getByRole("radio", { name: /^승인 요청/ }).click();
  await expect(mode).toHaveText("승인 요청");
  await input.fill("올려 주세요 #approve #count");
  await input.press("Enter");
  const card = chat.locator('.chat-ask[data-kind="approval"]');
  await expect(card).toContainText("Codex에 허락이 필요합니다", { timeout: 20_000 });
  await expect(card.locator(".chat-ask-detail")).toContainText("git push origin main");
  await expect(card.locator(".chat-ask-detail")).toContainText("실행 폴더:");
  await expect(card.locator(".chat-ask-note")).toContainText("샌드박스 밖에서 한 번 실행");
  await expect(card.locator(".chat-ask-left")).toContainText("남은 시간");
  await expect(card.getByRole("button", { name: /늘 허락/ })).toHaveCount(0);
  await shot(page, "codex-approval");
  await card.getByRole("button", { name: "한 번 허락" }).click();
  await expect(card).toHaveCount(0);
  await expect(answers.last()).toContainText("[결정:accept]", { timeout: 20_000 });
  await expect(answers.last()).toContainText("[응답:0×1]");
});

test("Relay 봇: 거부된 명령을 답 아래에서 허락하고, 도는 답을 멈춘다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  const mode = chat.getByRole("button", { name: /^봇 모드/ });
  await expect(mode).toHaveText("전체 액세스");
  await mode.click();
  await page.getByRole("radio", { name: /^플랜/ }).click();
  await expect(mode).toHaveText("플랜");
  await mode.click();
  await page.getByRole("radio", { name: /^작업/ }).click();
  await expect(mode).toHaveText("작업");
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
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last().locator(":scope > .chat-reply .chat-prose")).toContainText("받은 말: 이어서 부탁합니다", { timeout: 20_000 });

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
    await dialog.getByRole("radio", { name: /작업/ }).click();
    const ask = dialog.getByRole("switch", { name: "화면에서 허락받기" });
    await expect(ask).not.toBeChecked();
    await dialog.locator(".planner-switch", { has: page.getByLabel("화면에서 허락받기") }).click();
    await expect(ask).toBeChecked();
    // 전부 수준은 묻지 않으므로 고를 것이 없다.
    await dialog.getByRole("radio", { name: /전체 액세스/ }).click();
    await expect(ask).toHaveCount(0);
    await dialog.getByRole("radio", { name: /작업/ }).click();
    await expect(ask).toBeChecked();
  });
  await expect(chat.getByRole("button", { name: "봇 모드: 승인 요청" })).toBeVisible();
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
  await expect(answer.locator(":scope > .chat-reply .chat-prose")).toContainText("다시 올려 주세요", { timeout: 20_000 });
  await expect(answer.locator(".chat-denials")).toHaveCount(0);
  await group.locator(".chat-bot-row").hover();
  await group.getByRole("button", { name: `${BOT} 설정` }).click();
  await expect(settings(page).getByRole("list", { name: "허락한 명령" })).toContainText("Bash(git push *)");
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);

  // 답하는 중에 말을 더한다. 더한 말은 기다리는 답 위에 놓이고, 답이 그 말까지 다룬다.
  await input.fill("천천히 해 주세요 #more");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-placeholder", "Add a follow-up...", { timeout: 20_000 });
  await expect(chat.getByRole("button", { name: "답 멈추기" })).toBeVisible();
  await expect(chat.locator(".chat-msg").last()).toContainText("살펴보겠습니다.");
  await input.fill("표로 정리해 주세요");
  await expect(chat.getByRole("button", { name: "말 더하기" })).toBeVisible();
  await input.press("Enter");
  await expect(chat.locator(".chat-msg").nth(-2)).toContainText("표로 정리해 주세요");
  await expect(answer.locator(":scope > .chat-reply .chat-prose")).toContainText("천천히 해 주세요 #more + 표로 정리해 주세요", { timeout: 20_000 });
  await expect(chat.locator(".chat-msg")).toHaveCount(7);
  const before = chat.locator(".chat-before-steer");
  await expect(before).toContainText("살펴보겠습니다.");
  await expect(chat.locator('.chat-before-steer + [data-role="user"]')).toContainText("표로 정리해 주세요");
  await expect(answer).not.toContainText("살펴보겠습니다.");
  expect(errors).toEqual([]);
});

test("Relay 봇: 전체 액세스에서도 에이전트의 질문이 화면에 뜨고, 선택지·직접 입력·건너뛰기로 답한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, group, input } = await makeBot(page);
  const card = chat.locator('.chat-ask[data-kind="question"]');
  const answer = chat.locator('.chat-msg[data-role="assistant"]').last();
  const reply = answer.locator(":scope > .chat-reply .chat-prose");
  const send = card.getByRole("button", { name: "답변 보내기" });

  // 선택지 하나를 고른다. 고르기 전에는 보낼 수 없고, 답은 에이전트에 한 번만 닿는다.
  await input.fill("색을 정해 주세요 #question #count");
  await input.press("Enter");
  await expect(card).toContainText("Claude Code가 확인을 요청했습니다", { timeout: 20_000 });
  await expect(card.locator("legend")).toHaveText("어느 색으로 할까요?");
  await expect(card.locator(".chat-question-tag")).toHaveText("색");
  await expect(card.locator(".chat-ask-left")).toContainText("남은 시간");
  await expect(chat.locator(".chat-pending")).toContainText("답변을 기다리는 중");
  await expect(group.locator(".chat-thread .chat-asking")).toBeVisible({ timeout: 10_000 });
  await expect(group.getByRole("img", { name: "허락이나 답변을 기다리는 중" }).first()).toBeVisible();
  await expect(send).toBeDisabled();
  // 물음이 뜨면 답하는 단추까지 화면 안에 보인다(입력창에 가리지 않는다).
  await expect(send).toBeInViewport({ ratio: 1 });
  await card.getByRole("radio", { name: /빨강/ }).check();
  await shot(page, "question-card");
  await send.click();
  await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:빨강]", { timeout: 20_000 });
  await expect(reply).toContainText("[응답:req_q×1]");
  await expect(answer.locator(".chat-denials")).toHaveCount(0);

  // 직접 적는다. 적기 전에는 보낼 수 없다.
  await input.fill("다시 정해 주세요 #question");
  await input.press("Enter");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByRole("radio", { name: "직접 입력" }).check();
  await expect(send).toBeDisabled();
  await card.getByLabel("직접 입력한 답").fill("보라");
  await send.click();
  await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:보라]", { timeout: 20_000 });

  // 건너뛰면 답 없이 이어 가고, 거부된 일로 적지 않는다.
  await input.fill("한 번 더 정해 주세요 #question");
  await input.press("Enter");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByRole("button", { name: "건너뛰기" }).click();
  await expect(card).toHaveCount(0);
  await expect(reply).toContainText("[답:없음]", { timeout: 20_000 });
  await expect(answer.locator(".chat-denials")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Relay 봇: 다른 앱의 봇 목록이 늦게 와도 답은 제때 보인다", async ({ page }) => {
  let asked = 0;
  await page.route("**/api/v1/chats/bots*", async (route) => {
    asked += 1;
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    await route.abort().catch(() => { /* 시험이 먼저 끝났다 */ });
  });
  await ready(page);
  const { chat, input } = await makeBot(page);
  await input.fill("기다리지 말아 주세요");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').first().locator(":scope > .chat-reply .chat-prose")).toContainText("기다리지 말아 주세요", { timeout: 10_000 });
  expect(asked).toBeGreaterThan(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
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
  const soul = dialog.getByLabel("고정 영역");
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
  await expect(dialog.getByLabel("고정 영역")).toHaveValue(/- 한국어로 답합니다\./);
  await expect(dialog.getByRole("tab", { name: "도구" })).toBeVisible();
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
  await expect(chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose').last()).toContainText("받은 말: (Relay 예약 실행입니다.", { timeout: 20_000 });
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

test("Antigravity 컨텍스트 정리는 사용량이 없어도 열리고 초안을 유지한다", async ({ page }) => {
  await ready(page);
  const { chat, input } = await makeBot(page, async (dialog) => {
    await dialog.getByRole("radio", { name: /Antigravity/ }).click();
    await dialog.getByRole("radio", { name: /작업/ }).click();
  });
  const ring = chat.getByRole("button", { name: /컨텍스트 윈도우/ });
  const compact = page.getByRole("button", { name: "컨텍스트 정리" });
  await ring.click();
  await expect(compact).toBeDisabled();
  await page.keyboard.press("Escape");
  await input.fill("안녕하세요");
  await input.press("Enter");
  const replies = chat.locator('.chat-msg[data-role="assistant"]');
  await expect(replies.first()).toContainText("안티그래비티가 받은 말:", { timeout: 20_000 });
  await input.fill("남길 초안");
  await ring.click();
  await expect(page.getByRole("dialog", { name: "컨텍스트 윈도우" })).toContainText("현재 사용량을 확인할 수 없습니다.");
  await expect(compact).toBeEnabled();
  await settled(page.getByRole("dialog", { name: "컨텍스트 윈도우" }));
  await shot(page, "agy-compact");
  await compact.click();
  await expect(replies.nth(1)).toContainText("컨텍스트 정리 요청을 처리했습니다.", { timeout: 20_000 });
  await expectTyped(input, "남길 초안");
  await page.setViewportSize({ width: 430, height: 850 });
  await chat.getByRole("button", { name: "도구 더 보기" }).click();
  await expect(compact).toBeEnabled();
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
    await dialog.getByRole("radio", { name: /작업/ }).click();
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
  await expect(answer.locator(":scope > .chat-reply .chat-prose")).toContainText("안티그래비티가 받은 말:", { timeout: 20_000 });
  await expect(chat.locator(".chat-bot", { hasText: BOT })).toContainText(BOT);

  // 만든 뒤에도 에이전트·모델·추론 강도를 바꿀 수 있다.
  await chat.locator(".chat-bot", { hasText: BOT }).hover();
  await chat.locator('button[aria-label*="설정"]').first().click();
  await expect(settings(page).locator(".botset-head").getByRole("img", { name: "Antigravity" })).toBeVisible();
  await expect(settings(page).getByRole("radiogroup", { name: "에이전트" })).toBeVisible();
  await expect(settings(page).getByLabel("모델", { exact: true })).toHaveText(/Gemini Fake/, { timeout: 20_000 });
  await expect(settings(page).getByLabel("추론 강도")).toHaveText("높음 (high)");
  expect(errors).toEqual([]);
});

test("Relay 봇: 입력창에서 추론 강도를 바꾸고, 컨텍스트와 구독 사용량을 본다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const effortOf = () => page.evaluate(async () => {
    const { items } = await (await fetch("/api/v1/chats")).json() as { items: Array<{ effort?: string | null }> };
    return items[0]?.effort ?? null;
  });
  await ready(page);
  const { chat, input } = await makeBot(page);
  const effort = chat.getByRole("combobox", { name: /추론 강도/ });
  const ring = chat.getByRole("button", { name: /컨텍스트 윈도우/ });
  const usage = chat.getByRole("button", { name: /구독 사용량/ });
  const composer = chat.locator(".chat-composer");

  // 권한과 구독 사용량은 입력창 아래 한 줄에 있고, 누르면 언제 다시 차는지 보인다.
  await expect(usage).toHaveAccessibleName("Claude Code 구독 사용량: 5시간 41%, 7일 92%", { timeout: 20_000 });
  const box = async (target: Locator) => (await target.boundingBox())!;
  const field = await box(chat.locator(".chat-input"));
  const meter = await box(usage);
  expect(meter.y).toBeGreaterThanOrEqual(field.y + field.height);
  expect(meter.x).toBeGreaterThan(field.x + field.width / 2);
  const level = await box(chat.getByRole("button", { name: /^봇 모드/ }));
  expect(Math.abs(level.y + level.height / 2 - (meter.y + meter.height / 2))).toBeLessThanOrEqual(1);
  expect(level.x).toBeLessThan(field.x + 40);
  await shot(page, "composer-foot");
  await usage.click();
  const card = page.getByRole("dialog", { name: "Claude Code 구독 사용량" });
  await expect(card).toContainText("Max");
  await expect(card.getByRole("meter", { name: "7일 한도", exact: true })).toHaveAttribute("aria-valuenow", "92");
  // 모델에 따로 둔 한도는 그 이름을 앞에 적고, 한도마다 남은 시간을 같은 줄에 보인다.
  await expect(card.locator(".chat-meter-line")).toHaveText([/^5시간 · 1시간 59분 후 초기화41%$/, /^7일 · 2일 후 초기화92%$/, /^Fable · 7일 · 2일 후 초기화14%$/]);
  await expect(card.getByRole("meter", { name: "Fable · 7일 한도" })).toHaveAttribute("aria-valuenow", "14");
  await settled(card);
  await shot(page, "usage");
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  // 새 채팅에서 고른 추론 강도는 첫 말에 실려 그 채팅에 남는다.
  await expect(effort).toHaveText("기본");
  expect(await choices(effort)).toEqual(["기본", "낮음", "보통", "높음"]);
  await choose(effort, "높음");
  await expect(effort).toHaveText("높음");
  await expect(input).toBeFocused();
  await expect(ring).toHaveAccessibleName("컨텍스트 윈도우: 첫 답이 오면 보입니다");
  await input.fill("저장소를 살펴봐 주세요");
  await input.press("Enter");
  const answer = chat.locator('.chat-msg[data-role="assistant"]');
  await expect(answer.first().locator(":scope > .chat-reply .chat-prose")).toContainText("저장소를 살펴봐 주세요", { timeout: 20_000 });
  expect(await effortOf()).toBe("high");
  await expect(effort).toHaveText("높음");

  // 답이 오면 링이 찬다. 큰 모델의 윈도우(200,000)로 잰다.
  await expect(ring).toHaveAccessibleName("컨텍스트 윈도우: 38% 사용 (75,000 / 200,000토큰)");
  await ring.click();
  const context = page.getByRole("dialog", { name: "컨텍스트 윈도우" });
  await expect(context).toContainText("200,000토큰 중 75,000토큰");
  await settled(context);
  await shot(page, "context");
  await context.getByRole("button", { name: "컨텍스트 정리" }).click();
  await expect(answer.nth(1).locator(":scope > .chat-reply .chat-prose")).toHaveText("받은 말: /compact", { timeout: 20_000 });

  // 이미 있는 채팅에서도 바꾸고, 봇 설정으로 되돌린다. 새로 고쳐도 남는다.
  await effort.click();
  await settled(page.getByRole("listbox"));
  await shot(page, "effort");
  await page.getByRole("option", { name: "낮음" }).click();
  await expect.poll(effortOf).toBe("low");
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(effort).toHaveText("낮음", { timeout: 20_000 });
  await expect(ring).toHaveAccessibleName(/38% 사용/);
  await choose(effort, "기본");
  await expect.poll(effortOf).toBe(null);

  // 좁은 창에서도 한 줄에 들어간다.
  await page.setViewportSize({ width: 520, height: 800 });
  await expect(usage).toBeVisible();
  await expect.poll(() => composer.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, "narrow");
  expect(errors).toEqual([]);
});

test("Relay 봇: 입력창에서 모델을 고르면 그 모델로 답하고, 그 모델이 받는 추론 강도만 고른다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const tuneOf = () => page.evaluate(async () => {
    const { items } = await (await fetch("/api/v1/chats")).json() as { items: Array<{ model?: string; effort?: string }> };
    return [items[0]?.model ?? null, items[0]?.effort ?? null];
  });
  await ready(page);
  const { chat, input } = await makeBot(page);
  const model = chat.getByRole("combobox", { name: /^모델/ });
  const effort = chat.getByRole("combobox", { name: /추론 강도/ });
  const replies = chat.locator('.chat-msg[data-role="assistant"]');

  // 새 채팅에서 고른 모델은 첫 말에 실려 그 채팅에 남는다.
  await expect(model).toHaveText("기본 모델", { timeout: 20_000 });
  expect(await choices(model)).toEqual(["기본 모델", "Opus Fake", "Haiku Fake"]);
  await choose(model, "Opus Fake");
  await expect(model).toHaveText("Opus Fake");
  await expect(input).toBeFocused();
  expect(await choices(effort)).toContain("최대");
  await choose(effort, "최대");
  await input.fill("저장소를 살펴봐 주세요");
  await input.press("Enter");
  await expect(replies.first().locator(".chat-stats")).toContainText("opus", { timeout: 20_000 });
  expect(await tuneOf()).toEqual(["opus", "max"]);

  // 추론 강도를 받지 않는 모델로 바꾸면 고른 강도가 풀리고 고르는 칸이 사라진다.
  await model.click();
  await settled(page.getByRole("listbox"));
  await shot(page, "model");
  await page.getByRole("option", { name: "Haiku Fake" }).click();
  await expect.poll(tuneOf).toEqual(["haiku", null]);
  await expect(effort).toHaveCount(0);
  await input.fill("이어서 해 주세요");
  await input.press("Enter");
  await expect(replies.nth(1).locator(".chat-stats")).toContainText("haiku", { timeout: 20_000 });

  // 새로 고쳐도 남고, 봇 설정으로 되돌릴 수 있다.
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await expect(model).toHaveText("Haiku Fake", { timeout: 20_000 });
  await choose(model, "기본 모델");
  await expect.poll(tuneOf).toEqual([null, null]);
  await expect(effort).toHaveText("기본");

  // 휴대폰만 한 창에서는 글 쓰는 자리가 한 줄을 다 쓰고, 모델과 보내기는 그 아래에 놓인다.
  await page.setViewportSize({ width: 390, height: 780 });
  const field = chat.locator(".chat-input");
  await expect.poll(async () => (await input.boundingBox())!.width).toBeGreaterThan(280);
  expect((await model.boundingBox())!.y).toBeGreaterThanOrEqual((await input.boundingBox())!.y + (await input.boundingBox())!.height - 1);
  expect(await field.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, "phone");
  expect(errors).toEqual([]);
});

test("Relay 봇: 스페이스 없는 채팅에서 구독 조회가 비어도 실행 중 사용량을 본다", async ({ page }) => {
  await stop();
  shared.FAKE_EMPTY_USAGE = "1";
  try { await launch(); } finally { delete shared.FAKE_EMPTY_USAGE; }
  await ready(page);
  const { chat, input } = await makeBot(page);
  const check = chat.getByRole("button", { name: "Claude Code 구독 사용량 확인" });
  await check.click();
  await expect(page.getByRole("dialog", { name: "Claude Code 구독 사용량" })).toContainText("읽지 못했습니다");
  await page.keyboard.press("Escape");
  await input.fill("진행 상황을 확인해 주세요 #slow");
  await input.press("Enter");
  await expect(chat.locator(".chat-pending")).toContainText("Read", { timeout: 20_000 });
  const usage = chat.getByRole("button", { name: "Claude Code 구독 사용량: 5시간 10%" });
  await expect(usage).toBeVisible({ timeout: 15_000 });
  await shot(chat.locator(".chat-composer"), "usage-unclassified");
  await usage.click();
  await expect(page.getByRole("dialog", { name: "Claude Code 구독 사용량" })).toContainText("앞서 읽은 값");
  await page.keyboard.press("Escape");
  const opening = page.waitForEvent("popup");
  await chat.getByRole("button", { name: "새 창으로 열기" }).click();
  const popup = await opening;
  await popup.setViewportSize({ width: 760, height: 420 });
  const compact = popup.getByRole("button", { name: "Claude Code 구독 사용량: 5시간 10%" });
  await expect(compact).toBeInViewport({ ratio: 1 });
  await shot(popup.locator(".chat-composer"), "usage-unclassified-compact");
  await popup.getByRole("button", { name: "답 멈추기" }).click({ timeout: 10_000 });
  await expect(popup.locator('.chat-error[data-tone="stopped"]')).toBeVisible({ timeout: 20_000 });
});

test("Relay 봇: Antigravity 사용량은 모델 묶음마다 구간과 남은 시간을 한 줄로 보인다", async ({ page }) => {
  await ready(page);
  const { chat } = await makeBot(page, (dialog) => dialog.getByRole("radio", { name: /Antigravity/ }).click());
  await chat.getByRole("button", { name: "Antigravity 구독 사용량: 5시간 1%, 7일 32%" }).click({ timeout: 20_000 });
  const card = page.getByRole("dialog", { name: "Antigravity 구독 사용량" });
  const left = " · (59분|1시간) 후 초기화";
  await expect(card.locator(".chat-meter-line")).toHaveText([`Gemini · 5시간${left}1%`, `Gemini · 7일${left}32%`, `Claude/GPT · 5시간${left}0%`, `Claude/GPT · 7일${left}0%`].map((line) => new RegExp(`^${line}$`)));
  // 한 줄에 다 들어가고 잘리거나 넘치지 않는다.
  for (const line of await card.locator(".chat-meter-line").all()) expect((await line.boundingBox())!.height).toBeLessThan(24);
  await settled(card);
  await shot(page, "usage-antigravity");
});

test("Relay 봇: 구독 사용량을 알 수 없는 에이전트에서는 사용량을 보이지 않는다", async ({ page }) => {
  await ready(page);
  const { chat } = await makeBot(page, (dialog) => dialog.getByRole("radio", { name: /Grok/ }).click());
  await expect(chat.getByRole("combobox", { name: /추론 강도/ })).toBeVisible({ timeout: 20_000 });
  await expect(chat.getByRole("button", { name: /컨텍스트 윈도우/ })).toBeVisible();
  await expect(chat.getByRole("button", { name: /구독 사용량/ })).toHaveCount(0);
});

test("Relay 봇: 대화의 그림을 누르면 크게 보고, Ctrl+휠과 오른쪽 아래 단추로 확대한다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  await input.evaluate(async (element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2400; canvas.height = 1500;
    const context = canvas.getContext("2d")!;
    const sky = context.createLinearGradient(0, 0, 0, 1500);
    for (const [at, color] of [[0, "#1d2b64"], [0.45, "#f8a27c"], [0.62, "#ffd7a1"], [1, "#22365a"]] as const) sky.addColorStop(at, color);
    context.fillStyle = sky; context.fillRect(0, 0, 2400, 1500);
    context.fillStyle = "#fff4d6"; context.beginPath(); context.arc(1500, 800, 120, 0, Math.PI * 2); context.fill();
    context.fillStyle = "#16233f"; context.beginPath(); context.moveTo(0, 1500); context.lineTo(0, 1050); context.lineTo(700, 700); context.lineTo(1300, 1100); context.lineTo(1800, 820); context.lineTo(2400, 1180); context.lineTo(2400, 1500); context.fill();
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), "image/png"));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "노을.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  const thumb = chat.locator(".chat-composer .chat-chip-thumb");
  await expect(thumb).toBeVisible();
  const source = (await thumb.getAttribute("src"))!;
  await input.fill(`이 그림을 봐 주세요\n\n![노을 그림](${source})`);
  await input.press("Enter");
  const image = chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose img.note-image');
  await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth), { timeout: 20_000 }).toBe(2400);

  // 데스크톱: 채팅 이미지를 오른쪽 클릭하면 팝오버가 뜨고, 다운로드로 저장한다.
  await image.click({ button: "right" });
  const popover = page.getByRole("menu", { name: "이미지 작업" });
  await expect(popover).toBeVisible();
  const [replyDownload] = await Promise.all([
    page.waitForEvent("download"),
    popover.getByRole("menuitem", { name: "다운로드" }).click(),
  ]);
  expect(replyDownload.suggestedFilename()).toBe("노을 그림.png");
  await expect(popover).toHaveCount(0);

  const lightbox = page.getByRole("dialog", { name: "노을 그림" });
  const zoom = lightbox.getByRole("button", { name: /^배율/ });
  const scale = async () => Number.parseInt((await zoom.textContent())!, 10);
  await image.click();
  await expect(lightbox).toBeVisible();
  await settled(lightbox);
  // 처음에는 화면에 맞춘다. 배율 단추는 그림과 겹치지 않고 오른쪽 아래에 있다.
  const viewport = page.viewportSize()!;
  await expect(lightbox.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  await expect.poll(async () => (await lightbox.locator("img").boundingBox())!.width).toBeGreaterThan(viewport.width * 0.6);
  const fit = await scale();
  expect(fit).toBeLessThan(100);
  const buttons = (await lightbox.getByRole("group", { name: "배율" }).boundingBox())!;
  expect(buttons.x + buttons.width).toBeGreaterThan(viewport.width - 40);
  expect(buttons.y + buttons.height).toBeGreaterThan(viewport.height - 40);
  await shot(page, "lightbox-fit");

  // Ctrl+휠: 그림만 커지고 화면 전체의 배율은 그대로다.
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -400);
  await page.keyboard.up("Control");
  await expect.poll(scale).toBeGreaterThan(fit);
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);
  await shot(page, "lightbox-zoomed");

  // 단추: + 로 키우고 − 로 줄이고, 배율을 누르면 다시 맞춘다.
  const wheeled = await scale();
  await lightbox.getByRole("button", { name: "확대" }).click();
  await expect.poll(scale).toBeGreaterThan(wheeled);
  await lightbox.getByRole("button", { name: "축소" }).click();
  await expect.poll(scale).toBe(wheeled);
  await zoom.click();
  await expect.poll(scale).toBe(fit);

  // Esc로 닫으면 입력창으로 돌아오고, 채팅 창은 그대로다.
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);
  await expect(chat).toBeVisible();
  await expect(input).toBeFocused();

  // 보낸 말에 붙인 그림도 오른쪽 클릭 팝오버로 내려받고, 누르면 크게 본다.
  const attachedChip = chat.locator('.chat-msg[data-role="user"]').getByRole("button", { name: /노을\.png 크게 보기/ });
  await attachedChip.click({ button: "right" });
  await expect(popover).toBeVisible();
  const [chipDownload] = await Promise.all([
    page.waitForEvent("download"),
    popover.getByRole("menuitem", { name: "다운로드" }).click(),
  ]);
  expect(chipDownload.suggestedFilename()).toBe("노을.png");
  await attachedChip.click();
  const attached = page.getByRole("dialog", { name: "노을.png" });
  await expect(attached.locator(".viewer-image-box")).toHaveAttribute("data-ready", "");
  // 데스크톱 상세화면에서도 오른쪽 클릭 팝오버로 저장할 수 있고, 모바일 전용 다운로드 버튼은 보이지 않는다.
  await expect(attached.getByRole("button", { name: "다운로드" })).toHaveCount(0);
  await attached.locator("img").click({ button: "right" });
  await expect(popover).toBeVisible();
  const [lightboxDownload] = await Promise.all([
    page.waitForEvent("download"),
    popover.getByRole("menuitem", { name: "다운로드" }).click(),
  ]);
  expect(lightboxDownload.suggestedFilename()).toBe("노을.png");
  await attached.locator("img").click();
  await expect(attached).toBeVisible();
  await page.mouse.click(20, viewport.height / 2);
  await expect(attached).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** 작업 폴더가 있는 봇을 만들어 새 채팅을 연다. 폴더는 화면이 아니라 API로 정한다. */
async function botWithFolder(page: Page) {
  const folder = path.join(realpathSync(env.dir), "relay-demo");
  for (const inside of ["src/web/components", "docs", "회의 자료"]) mkdirSync(path.join(folder, inside), { recursive: true });
  for (const file of ["README.md", "package.json", "src/index.ts", "src/web/chat-window.tsx", "src/web/chat-complete.tsx", "src/web/styles.css", "src/web/components/button.tsx", "docs/설계.md", "docs/표.xlsx", "회의 자료/12월 회의록.docx"]) writeFileSync(path.join(folder, file), "");
  await ready(page);
  const made = await makeBot(page);
  await page.evaluate(async (projectPath) => {
    const { items } = await (await fetch("/api/v1/bots/native")).json() as { items: Array<{ id: string }> };
    const saved = await fetch(`/api/v1/bots/native/${items[0]!.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectPaths: [projectPath] }) });
    if (!saved.ok) throw new Error(await saved.text());
  }, folder);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await made.group.locator(".chat-bot-row").hover();
  await made.chat.getByRole("button", { name: `${BOT}와 새 채팅` }).click();
  await expect(made.input).toBeVisible();
  return { ...made, folder };
}

test("Relay 봇: `/`를 치면 스킬·MCP 서버·명령이 입력창 위에 뜨고, 골라 보낸다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  const { chat, input } = await makeBot(page);
  const popover = chat.locator(".chat-complete");
  const options = popover.getByRole("option");
  const active = popover.locator('[aria-selected="true"]');
  const replies = chat.locator('.chat-msg[data-role="assistant"]');

  // 입력창과 같은 폭으로 그 위에 뜬다.
  await input.press("/");
  await expect(popover).toBeVisible();
  await expect(options.first()).toBeVisible({ timeout: 20_000 });
  await settled(popover);
  const box = async (target: Locator) => (await target.boundingBox())!;
  const field = await box(chat.locator(".chat-input"));
  const card = await box(popover);
  expect(Math.abs(card.x - field.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(card.width - field.width)).toBeLessThanOrEqual(2);
  expect(card.y + card.height).toBeLessThanOrEqual(field.y);
  expect(card.y).toBeGreaterThanOrEqual((await box(chat)).y);
  // 프로젝트의 스킬이 앞에 오고, 창을 여는 명령처럼 채팅에서 쓸 수 없는 것은 나오지 않는다.
  await expect(popover.locator(".chat-complete-section")).toHaveText(["스킬", "MCP 서버", "명령"]);
  await expect(options.first()).toContainText("/배포-점검");
  await expect(options.filter({ hasText: "/clear" })).toHaveCount(0);
  await shot(page, "slash");

  // 종류로 거른다. 초점은 입력 칸에 남는다.
  await popover.getByRole("button", { name: /^MCP/ }).click();
  await expect(options).toHaveCount(1);
  await expect(options.first()).not.toContainText("켜고 쓰기");
  await expect(input).toBeFocused();
  await popover.getByRole("button", { name: /^전체/ }).click();

  // 이어 치면 거르고, Enter로 고르면 이름이 들어간다. 다 고른 이름은 색이 입혀진다.
  await input.pressSequentially("회의");
  await expect(options).toHaveCount(1);
  await expect(active).toContainText("/회의록");
  await shot(page, "slash-filter");
  await input.press("Enter");
  await expectTyped(input, "/회의록 ");
  await expect(popover).toHaveCount(0);
  await expect(chat.locator(".chat-editor .chat-token")).toHaveText("/회의록");
  await input.pressSequentially("오늘 회의를 정리해 주세요");
  await input.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="user"] .chat-token')).toHaveText("/회의록");
  // 이 봇의 지침이 글 앞에 붙는 차례라 CLI가 맨 앞의 `/`를 알아보지 못한다. 그래서 맨 앞에 쓴 스킬도 부르는 법을 함께 보낸다(3.15.0).
  await expect(replies.first().locator(":scope > .chat-reply .chat-prose")).toContainText("받은 말: /회의록 오늘 회의를 정리해 주세요", { timeout: 20_000 });
  await expect(replies.first().locator(":scope > .chat-reply .chat-prose")).toContainText("/회의록: Skill 도구로 「회의록」 스킬을 불러");

  // 글 가운데에서도 부른다. 화살표로 고르고, Tab으로도 넣는다. 최근에 쓴 것이 맨 위에 온다.
  await input.fill("이 내용을 ");
  await input.press("/");
  await expect(popover.locator(".chat-complete-section").first()).toHaveText("최근에 쓴 것");
  await expect(active).toContainText("/회의록");
  await input.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(active).toContainText("/회의록");
  await input.pressSequentially("pd");
  await expect(active).toContainText("/pdf");
  await input.press("Tab");
  await expectTyped(input, "이 내용을 /pdf ");
  await input.pressSequentially("파일로 만들어 주세요");
  await shot(page, "slash-token");
  await input.press("Enter");
  await expect(replies.nth(1).locator(":scope > .chat-reply .chat-prose")).toContainText("/pdf: Skill 도구로 「pdf」 스킬을 불러", { timeout: 20_000 });

  // 전체 액세스에서는 사용자 MCP를 바로 쓰고 봇 설정에 복사하지 않는다.
  await input.press("/");
  await input.pressSequentially("docs");
  await expect(active).not.toContainText("켜고 쓰기");
  await input.press("Enter");
  await expectTyped(input, "/mcp:docs ");
  expect(await page.evaluate(async () => {
    const { items } = await (await fetch("/api/v1/bots/native")).json() as { items: Array<{ mcp: string }> };
    return items[0]!.mcp;
  })).toBe("");
  await input.pressSequentially("에서 찾아 주세요");
  await input.press("Enter");
  await expect(replies.nth(2).locator(":scope > .chat-reply .chat-prose")).toContainText("「docs」 MCP 서버의 도구를 써서 합니다", { timeout: 20_000 });

  // Esc로 닫으면 그 글자에서는 다시 뜨지 않고, 채팅 창은 그대로다. 경로를 치면 뜨지 않는다.
  await input.press("/");
  await expect(popover).toBeVisible();
  await input.press("Escape");
  await expect(popover).toHaveCount(0);
  await input.pressSequentially("pdf");
  await expect(popover).toHaveCount(0);
  await expect(chat).toBeVisible();
  await clearEditor(input);
  await input.pressSequentially("/usr/bin");
  await expect(popover).toHaveCount(0);
  await clearEditor(input);

  // 없는 이름을 치면 없다고 알리고, Enter는 그대로 보낸다.
  await input.pressSequentially("/없는것");
  await expect(popover).toContainText("「없는것」에 맞는 스킬이나 명령이 없습니다.");
  await input.press("Escape");
  await clearEditor(input);

  // 휴대폰만 한 창에서도 화면 안에 들어온다.
  await page.setViewportSize({ width: 390, height: 780 });
  await input.press("/");
  await expect(popover).toBeVisible();
  await settled(popover);
  const narrow = await box(popover);
  expect(narrow.x).toBeGreaterThanOrEqual(0);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(390);
  expect(narrow.y).toBeGreaterThanOrEqual(0);
  await shot(page, "slash-phone");
  expect(errors).toEqual([]);
});

test("Relay 봇: `@`를 치면 작업 폴더의 파일과 폴더를 찾아 붙인다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { chat, input, folder } = await botWithFolder(page);
  const popover = chat.locator(".chat-complete");
  const options = popover.getByRole("option");
  const active = popover.locator('[aria-selected="true"]');
  const chips = chat.locator(".chat-composer .chat-chip");

  // 아무것도 치지 않으면 작업 폴더의 첫 층이 보인다(폴더가 먼저).
  await input.press("@");
  await expect(options.first()).toBeVisible({ timeout: 20_000 });
  await expect(popover.locator(".chat-complete-section")).toHaveText(["작업 폴더", "이 PC"]);
  expect((await options.allTextContents()).slice(0, 5)).toEqual(["회의 자료", "docs", "src", "package.json", "README.md"]);
  await expect(popover.locator(".chat-complete-where")).toHaveText(folder);
  await settled(popover);
  await shot(page, "at");

  // 이름으로 찾아 고르면 글에 상대 경로가 들어가고 첨부로도 붙는다.
  await input.pressSequentially("chatwin");
  await expect(active).toContainText("chat-window.tsx");
  await expect(active).toContainText("src/web");
  await input.press("Enter");
  await expectTyped(input, "chat-window.tsx ");
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText("chat-window.tsx");
  const paths = input.locator(".chat-path");
  await expect(paths).toHaveAttribute("data-tooltip", path.join(folder, "src", "web", "chat-window.tsx"));
  await expect(paths.locator("svg")).toBeVisible();

  // 폴더는 Tab으로 들어가고, 그 폴더를 통째로 붙일 수도 있다.
  await input.pressSequentially("와 @src/we");
  await expect(active).toContainText("web");
  await input.press("Tab");
  await expectTyped(input, "chat-window.tsx 와 @src/web/");
  await expect(options.first()).toContainText("이 폴더 붙이기");
  await expect(options).toHaveText([/이 폴더 붙이기/, /components/, /chat-complete\.tsx/, /chat-window\.tsx/, /styles\.css/]);
  await settled(popover);
  await shot(page, "at-folder");
  await input.press("Enter");
  await expectTyped(input, "chat-window.tsx 와 web ");
  await expect(paths.last()).toHaveAttribute("data-kind", "directory");
  await expect(chips).toHaveCount(2);

  // 첨부를 빼면 글에서도 지우고, 글에서 지우면 첨부도 빠진다.
  await chips.first().getByRole("button").last().click();
  await expectTyped(input, "와 web ");
  await expect(chips).toHaveCount(1);
  await clearEditor(input);
  await expect(chips).toHaveCount(0);

  // 공백이 든 이름은 따옴표로 감싼다.
  await input.pressSequentially("@12월");
  await expect(active).toContainText("12월 회의록.docx");
  await input.press("Enter");
  await expectTyped(input, "12월 회의록.docx ");
  await input.pressSequentially("을 요약해 주세요");
  await shot(page, "at-token");
  await input.press("Enter");
  const answer = chat.locator('.chat-msg[data-role="assistant"]').first();
  await expect(answer.locator(":scope > .chat-reply .chat-prose")).toContainText(path.join(folder, "회의 자료", "12월 회의록.docx"), { timeout: 20_000 });
  const sent = chat.locator('.chat-msg[data-role="user"] .chat-path');
  await expect(sent).toHaveText("12월 회의록.docx");
  await expect(sent).toHaveAttribute("data-tooltip", path.join(folder, "회의 자료", "12월 회의록.docx"));
  await expect(chips).toHaveCount(0);

  // 작업 폴더 밖도 절대 경로로 찾는다.
  await input.pressSequentially(`@${folder.replaceAll("\\", "/")}/doc`);
  await expect(active).toContainText("docs", { timeout: 10_000 });
  await input.press("Escape");
  await clearEditor(input);

  // 전자우편 주소처럼 글자 뒤에 온 `@`에는 뜨지 않는다.
  await input.pressSequentially("name@example");
  await expect(popover).toHaveCount(0);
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
