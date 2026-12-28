import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { CHAT_MEMO_LINKS } from "@relay/core";
import { sentCopyButton } from "./chat-helpers";
import { clipboardText, expectTyped, cli, grantClipboard, ready, record, shot, useRelayServer } from "./web-helpers";

useRelayServer();

const dock = (name: string) => `.dock-item[aria-label="${name}"]`;
const BOT = "E2E 봇";

type ChatPayload = { event: string; chatId: string; text: string; history: Array<{ role: string; text: string }> };

/** 받은 말을 되받아 답하는 가짜 Webhook 봇. respond가 답(또는 HTTP 상태)을 정한다. */
async function startBot(respond: (payload: ChatPayload, count: number) => { status?: number; reply?: string; delay?: number }) {
  const payloads: ChatPayload[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const payload = JSON.parse(raw) as ChatPayload;
      payloads.push(payload);
      const answer = respond(payload, payloads.length);
      setTimeout(() => {
        res.writeHead(answer.status ?? 200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(answer.reply === undefined ? { ok: false } : { reply: answer.reply }));
      }, answer.delay ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/chat-hook`, payloads };
}

async function registerBot(page: Page, url: string) {
  const status = await page.evaluate(async ({ url, name }) => (await fetch("/api/v1/bots/profiles", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upsert: { adapterId: "webhook", name, url } }),
  })).status, { url, name: BOT });
  expect(status).toBe(200);
}

async function openChat(page: Page) {
  await page.locator(dock("채팅")).click();
  const chat = page.locator('.window[data-window="chat"]');
  await expect(chat).toBeVisible();
  await expect(chat.locator(".chat-bot-name", { hasText: BOT })).toBeVisible({ timeout: 20_000 });
  return chat;
}

test("채팅: 봇의 새 채팅으로 말을 주고받고, 지난 채팅을 펼쳐 골라 본다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bot = await startBot((payload, count) => ({ reply: `답 ${count}: 「${payload.text.replace("\n\n" + CHAT_MEMO_LINKS, "").split("\n\n").pop()}」을 받았습니다.`, delay: 400 }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    const group = chat.locator(".chat-bot", { hasText: BOT });

    // 처음에는 지난 채팅이 접혀 있고, 대화 자리는 안내를 보인다.
    await expect(group.locator(".chat-threads")).toHaveCount(0);
    await expect(chat.locator(".chat-main")).toContainText("봇과 채팅하며 일해 보세요");

    // 봇 오른쪽의 「새 채팅」으로 시작한다.
    await group.getByRole("button", { name: `${BOT}과 새 채팅` }).click();
    await expect(chat.locator(".chat-welcome")).toContainText(`${BOT}에게 무엇을 맡길까요?`);
    await expect(chat.locator(".chat-title")).toHaveText("새 채팅");
    const input = chat.getByLabel("보낼 말");
    await expect(input).toBeFocused();
    const send = chat.getByRole("button", { name: "보내기" });
    await expect(send).toBeDisabled();

    // Shift+Enter는 줄을 바꾸고 Enter는 보낸다.
    await input.fill("배포 절차를 정리해 주세요");
    await input.press("Shift+Enter");
    await input.pressSequentially("표로 부탁합니다");
    await expect(send).toBeEnabled();
    await input.press("Enter");

    const messages = chat.locator(".chat-msg");
    await expect(messages.first().locator(".chat-bubble")).toHaveText("배포 절차를 정리해 주세요\n표로 부탁합니다");
    await expectTyped(input, "");
    // 답을 기다리는 동안 기다림 표시가 보이고, 답이 오면 사라진다.
    await expect(chat.locator(".chat-pending")).toBeVisible();
    // 답은 Markdown으로 그리며, 줄 바꿈은 그대로 줄이 바뀐다.
    await expect(messages.nth(1).locator(".chat-prose")).toHaveText("답 1: 「배포 절차를 정리해 주세요\n표로 부탁합니다」을 받았습니다.", { useInnerText: true });
    await expect(chat.locator(".chat-pending")).toHaveCount(0);
    await expect(chat.locator(".chat-title")).toHaveText("배포 절차를 정리해 주세요");
    await expect(chat.locator(".chat-subtitle")).toContainText(BOT);

    // 새 채팅은 봇 아래 지난 채팅에 올라가고, 고른 것으로 표시된다.
    const threads = group.locator(".chat-thread");
    await expect(threads).toHaveCount(1);
    await expect(threads.first()).toHaveAttribute("aria-current", "true");
    await expect(threads.first().locator(".chat-thread-title")).toHaveText("배포 절차를 정리해 주세요");

    // 첫 말에는 머리말이 붙고 앞선 대화는 없다.
    expect(bot.payloads[0]!.event).toBe("relay.chat.message");
    expect(bot.payloads[0]!.text).toContain("Relay Chat에서 사용자가 직접 보낸 대화입니다");
    expect(bot.payloads[0]!.history).toEqual([]);

    // 이어 말하기: 앞선 대화를 함께 보낸다.
    await input.fill("고맙습니다");
    await send.click();
    await expect(messages).toHaveCount(4);
    await expect(messages.nth(3)).toContainText("답 2: 「고맙습니다」을 받았습니다.");
    expect(bot.payloads[1]!.text).toBe("고맙습니다\n\n" + CHAT_MEMO_LINKS);
    expect(bot.payloads[1]!.chatId).toBe(bot.payloads[0]!.chatId);
    expect(bot.payloads[1]!.history.map((entry) => entry.role)).toEqual(["user", "assistant"]);

    // 두 번째 채팅을 만들고, 지난 채팅을 골라 돌아간다.
    await group.getByRole("button", { name: `${BOT}과 새 채팅` }).click();
    await expect(chat.locator(".chat-welcome")).toBeVisible();
    await input.fill("다른 주제입니다");
    await input.press("Enter");
    await expect(messages.nth(1)).toContainText("답 3: 「다른 주제입니다」을 받았습니다.");
    await expect(threads).toHaveCount(2);
    await expect(threads.first().locator(".chat-thread-title")).toHaveText("다른 주제입니다");
    await threads.nth(1).click();
    await expect(chat.locator(".chat-title")).toHaveText("배포 절차를 정리해 주세요");
    await expect(messages).toHaveCount(4);
    await expect(messages.nth(3)).toContainText("답 2");

    // 봇 이름을 누르면 지난 채팅이 접히고, 다시 누르면 펼쳐진다.
    const toggle = group.locator(".chat-bot-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(group.locator(".chat-threads")).toHaveCount(0);
    await toggle.click();
    await expect(threads).toHaveCount(2);

    // 보내지 않은 글은 채팅마다 남는다.
    await input.fill("쓰다 만 글");
    await threads.first().click();
    await expectTyped(input, "");
    await threads.nth(1).click();
    await expectTyped(input, "쓰다 만 글");

    // 새로 고쳐도 보던 채팅과 펼친 봇이 그대로다.
    await page.reload();
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    const reopened = page.locator('.window[data-window="chat"]');
    await expect(reopened.locator(".chat-title")).toHaveText("배포 절차를 정리해 주세요");
    await expect(reopened.locator(".chat-msg")).toHaveCount(4);
    // 「최근 대화」에도 같은 채팅이 보인다. 펼친 봇의 목록만 센다.
    await expect(reopened.locator(".chat-bot", { hasText: BOT }).locator(".chat-thread")).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally { bot.server.close(); }
});

test("채팅: 실패한 답은 다시 보낼 수 있고, 이름을 바꾸거나 지울 수 있다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let broken = true;
  const bot = await startBot((payload) => (broken ? { status: 502 } : { reply: `받았습니다: ${payload.text.replace("\n\n" + CHAT_MEMO_LINKS, "").split("\n\n").pop()}` }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    const group = chat.locator(".chat-bot", { hasText: BOT });
    await group.getByRole("button", { name: `${BOT}과 새 채팅` }).click();
    const input = chat.getByLabel("보낼 말");
    await input.fill("들리나요");
    await input.press("Enter");

    // 봇이 오류로 답하면 실패를 알리고 다시 보내기를 준다.
    const failure = chat.locator(".chat-error");
    await expect(failure).toContainText("Webhook 응답 HTTP 502");
    await expect(group.locator('.chat-dot[data-state="failed"]')).toBeVisible();
    broken = false;
    await failure.getByRole("button", { name: "다시 보내기" }).click();
    await expect(chat.locator(".chat-msg").nth(1)).toContainText("받았습니다: 들리나요");
    await expect(failure).toHaveCount(0);
    await expect(chat.locator(".chat-msg")).toHaveCount(2);
    expect(bot.payloads).toHaveLength(2);

    // 이름 바꾸기: 제목이 입력 칸으로 바뀌고 Enter로 저장한다.
    await chat.getByRole("button", { name: "이름 바꾸기" }).click();
    const title = chat.getByLabel("채팅 이름");
    await title.fill("연결 확인");
    await title.press("Enter");
    await expect(chat.locator(".chat-title")).toHaveText("연결 확인");
    await expect(group.locator(".chat-thread-title")).toHaveText("연결 확인");

    // 지우기: 묻고 나서 지우며, 대화 자리는 안내로 돌아간다.
    await chat.getByRole("button", { name: "채팅 지우기" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("이 채팅을 지울까요?");
    await dialog.getByRole("button", { name: "지우기" }).click();
    await expect(group.locator(".chat-thread")).toHaveCount(0);
    await expect(chat.locator(".chat-main")).toContainText("봇과 채팅하며 일해 보세요");
    expect(errors).toEqual([]);
  } finally { bot.server.close(); }
});

test("채팅: 보낸 말 아래에 시각과 복사 버튼이 항상 보이고 줄바꿈과 서식을 그대로 복사한다", async ({ page, context }) => {
  const bot = await startBot(() => ({ reply: "네, 확인하겠습니다." }));
  try {
    await grantClipboard(context);
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const text = "배포 전 **확인 사항**을 정리해 주세요.\n첫 항목은 `npm run check`입니다.";
    const input = chat.getByLabel("보낼 말");
    await input.fill(text);
    await input.press("Enter");
    await expect(chat.locator(".chat-prose")).toHaveText("네, 확인하겠습니다.");
    await page.mouse.move(0, 0);
    const mine = chat.locator('.chat-msg[data-role="user"]');
    const copy = await sentCopyButton(mine);
    await shot(page, "sent-desktop");
    await copy.click();
    await expect(mine.getByRole("button", { name: "복사했습니다" })).toBeVisible();
    await expect.poll(() => clipboardText(page)).toBe(text);
    await expect(copy).toBeVisible();
  } finally { bot.server.close(); }
});

test("채팅: 코드 복사는 주고받은 블록별로 들여쓰기와 빈 줄을 보존한다", async ({ page, context }) => {
  const code = 'if (ready) {\n  console.log("준비 완료");\n\n  start();\n}';
  const reply = ["실행 예시입니다. `start`를 호출합니다.", "", "```ts", code, "```", "", "```", "npm run start", "```"].join("\n");
  const bot = await startBot(() => ({ reply }));
  try {
    await grantClipboard(context);
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const input = chat.getByLabel("보낼 말");
    await input.fill("사용 예시를 보여주세요.\n```ts\nstart();\n```");
    await input.press("Enter");
    const prose = chat.locator(".chat-prose");
    const buttons = prose.getByRole("button", { name: "코드 복사" });
    await expect(buttons).toHaveCount(2);
    await expect(prose.locator('pre[data-language="ts"] .hljs-keyword')).toHaveText("if");
    await shot(prose, "code-copy");
    await buttons.first().click();
    await expect.poll(() => clipboardText(page)).toBe(code);
    await expect(prose.getByRole("button", { name: "복사했습니다" })).toBeVisible();
    await shot(prose, "code-copied");
    await expect(buttons).toHaveCount(2);
    await buttons.last().press("Enter");
    await expect.poll(() => clipboardText(page)).toBe("npm run start");
    await chat.locator(".chat-bubble").getByRole("button", { name: "코드 복사" }).click();
    await expect.poll(() => clipboardText(page)).toBe("start();");
  } finally { bot.server.close(); }
});

test("채팅: 전달되지 못한 스티어링(missedSteers)과 전달 미확인(delivered: false) 안내가 화면에 보인다", async ({ page }) => {
  const bot = await startBot(() => ({ reply: "첫 답입니다." }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const input = chat.getByLabel("보낼 말");
    await input.fill("진행 상태 알려 줘");
    await input.press("Enter");
    await expect(chat.locator(".chat-prose")).toHaveText("첫 답입니다.");
    const list = await page.evaluate(async () => (await fetch("/api/v1/chats")).json());
    const id = list.items[0].id as string;

    await page.route(`**/api/v1/chats/${id}*`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.revision = (body.revision ?? 1) + 100;
      const now = Date.now();
      body.messages.splice(1, 0, {
        id: "msg_uncertain_steer", threadId: id, seq: 2, role: "user", state: "done", text: "확인 안 된 추가 말",
        attachments: [], activity: null, error: "PC의 Relay가 다시 시작되어 전해졌는지 알 수 없습니다.", delivered: false, createdAt: now, updatedAt: now,
      });
      const reply = body.messages[body.messages.length - 1];
      reply.seq = 3;
      reply.activity = { tools: 1, notes: [], errors: [], steps: [], missedSteers: 1 };
      await route.fulfill({ response, body: JSON.stringify(body), headers: { ...response.headers(), etag: `"${body.revision}"` } });
    });
    await page.evaluate(async (threadId) => {
      await fetch(`/api/v1/chats/${threadId}`);
    }, id);
    await page.reload();
    const reloaded = await openChat(page);
    await reloaded.locator(".chat-thread").first().click();
    await expect(reloaded.locator('.chat-send-state[data-tone="warn"]')).toContainText("전달 미확인 · PC의 Relay가 다시 시작되어 전해졌는지 알 수 없습니다.");
    await expect(reloaded.locator('.chat-error[data-tone="warn"]')).toContainText("추가 메시지를 전달하지 못했습니다");
  } finally { bot.server.close(); }
});

test("채팅: 답의 Markdown을 표·코드 강조·mermaid·수식·그림으로 그리고, 원문을 복사한다", async ({ page, context }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // 봇이 이 PC에 만든 그림을 절대 경로로 알려 준다.
  const picture = testInfo.outputPath("결과 그림 (1).png");
  mkdirSync(path.dirname(picture), { recursive: true });
  writeFileSync(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7cPsYAAAAASUVORK5CYII=", "base64"));
  const reply = [
    "배포는 **네 단계**입니다.", "",
    "| 단계 | 명령 |", "|---|---|", "| 검증 | `npm run check` |", "| 푸시 | `git push` |", "",
    "```ts", "const done = true;", "```", "",
    "```mermaid", "flowchart LR", "  A[검증] --> B[푸시]", "```", "",
    "걸리는 시간은 $T = a + b$ 입니다.", "",
    "> [!NOTE]", "> 설치 뒤에 health를 봅니다.", "",
    `![결과](${picture})`, "",
    `[그림 파일 열기](${picture})`,
  ].join("\n");
  const bot = await startBot(() => ({ reply }));
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const input = chat.getByLabel("보낼 말");
    await input.fill("배포 절차를 정리해 주세요");
    await input.press("Enter");

    const answer = chat.locator('.chat-msg[data-role="assistant"]').first();
    const prose = answer.locator(".chat-prose");
    await expect(prose.locator("strong")).toHaveText("네 단계");
    await expect(prose.locator("table tr")).toHaveCount(3);
    await expect(prose.locator("table code").first()).toHaveText("npm run check");
    await expect(prose.locator('pre[data-language="ts"] .hljs-keyword')).toHaveText("const");
    await expect(prose.locator(".note-diagram")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await expect(prose.locator(".note-diagram img")).toHaveAttribute("alt", "Mermaid 다이어그램 (flowchart LR)");
    await expect(prose.locator(".katex").first()).toBeVisible();
    await expect(prose).toContainText("설치 뒤에 health를 봅니다.");
    await expect(prose).not.toContainText("[!NOTE]");
    // 이 PC의 절대 경로는 파일 내용 주소로 바뀌어 그림이 실제로 그려진다.
    const image = prose.locator('img[alt="결과"]');
    await expect(image).toHaveAttribute("src", /^\/api\/v1\/files\/content\?path=/);
    await expect.poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(2);

    // 답 복사는 Markdown 원문을 준다.
    await answer.hover();
    await answer.getByRole("button", { name: "답 복사" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reply);

    // 파일 링크를 누르면 뷰어 창이 그 파일을 연다.
    await prose.getByText("그림 파일 열기").click();
    const viewer = page.locator('.window[data-window="viewer"]');
    await expect(viewer).toBeVisible();
    await expect(viewer).toContainText("결과 그림 (1).png");
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});

test("채팅: 결과 링크 우클릭 메뉴에서 파일 형식에 맞는 앱을 고르고 경로와 원본을 받는다", async ({ page, context }, testInfo) => {
  const html = testInfo.outputPath("전체 미리 보기 (1).HTML");
  const deck = testInfo.outputPath("편집용.pptx");
  mkdirSync(path.dirname(html), { recursive: true });
  writeFileSync(html, "<h1>결과</h1>");
  const reply = [`[**미리 보기**](${html})`, `[발표 자료](${deck})`, `[스크립트](${deck}.cmd)`,
    "[메모](relay/memo/n-results)", "[웹 문서](https://example.org/index.html)"].join("\n\n");
  const bot = await startBot(() => ({ reply }));
  const opened: unknown[] = [];
  try {
    await grantClipboard(context);
    await page.route("**/api/v1/files/open", async (route) => {
      const body = route.request().postDataJSON();
      opened.push(body);
      await route.fulfill({ json: body });
    });
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    await chat.getByLabel("보낼 말").fill("결과를 보여 주세요");
    await chat.getByLabel("보낼 말").press("Enter");
    const menu = page.locator(".chat-link-menu");
    const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
    async function right(label: string) {
      await expect(menu).toHaveCount(0);
      await chat.locator(".chat-prose").getByText(label, { exact: true }).click({ button: "right" });
      await expect(menu).toBeVisible();
    }
    await right("미리 보기");
    await expect(item("Relay로 열기 (소스)")).toBeVisible();
    await shot(menu, "html-menu");
    await item("브라우저에서 보기").click();
    await right("발표 자료");
    await expect(item("브라우저에서 보기")).toHaveCount(0);
    await expect(item("기본 앱으로 보기")).toBeVisible();
    await item("파일 탐색기로 열기").click();
    await expect.poll(() => opened).toEqual([{ path: html, action: "open" }, { path: deck, action: "reveal" }]);
    await right("스크립트");
    await expect(item("기본 앱으로 보기")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await right("메모");
    await expect(menu.getByRole("menuitem")).toHaveText(["Relay로 열기", "링크 복사"]);
    await item("링크 복사").click();
    await expect.poll(() => clipboardText(page)).toBe("relay/memo/n-results");
    await right("웹 문서");
    await expect(menu.getByRole("menuitem")).toHaveText(["브라우저에서 보기", "링크 복사"]);
    await page.keyboard.press("Escape");
    await right("미리 보기");
    await item("경로 복사").click();
    await expect.poll(() => clipboardText(page)).toBe(html);
    await right("미리 보기");
    const saving = page.waitForEvent("download");
    await item("다운로드").click();
    const saved = await saving;
    expect(saved.suggestedFilename()).toBe(path.basename(html));
    expect(readFileSync(await saved.path(), "utf8")).toBe("<h1>결과</h1>");
    await right("미리 보기");
    await item("파일 정보 보기").click();
    await expect(page.locator(".properties-grid")).toContainText("HTML 문서");
    await page.getByRole("button", { name: "속성 닫기" }).click();
    await right("미리 보기");
    await item("Relay로 열기 (소스)").click();
    await expect(page.locator('.window[data-window="viewer"]')).toContainText(path.basename(html));
  } finally { bot.server.close(); }
});

test("채팅: +에서 메모와 파일을 고르고 그림을 붙여 넣거나 끌어 놓으면, 봇에게 메모 ID와 경로가 간다", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const folder = testInfo.outputPath("자료");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "요구사항.md"), "# 요구사항\n");
  writeFileSync(path.join(folder, "notes.txt"), "메모");
  const bot = await startBot(() => ({ reply: "확인했습니다." }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const noteId = "11111111-2222-4333-8444-555555555555";
    const folderId = "66666666-7777-4888-8999-aaaaaaaaaaaa";
    const saved = await page.evaluate(async ({ noteId, folderId }) => {
      const now = Date.now();
      return (await fetch("/api/v1/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deletes: [], upserts: [
        { id: folderId, kind: "folder", parentId: null, name: "배포 자료", position: null, createdAt: now, updatedAt: now },
        { id: noteId, kind: "note", parentId: folderId, title: "배포 설계", body: "비밀 본문은 봇에게 가지 않는다", position: null, createdAt: now, updatedAt: now },
      ] }) })).status;
    }, { noteId, folderId });
    expect(saved).toBe(200);

    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const input = chat.getByLabel("보낼 말");
    const send = chat.getByRole("button", { name: "보내기" });
    await expect(send).toBeDisabled();

    // + 를 누르면 입력창 위로 팝오버가 뜨고, 메모와 파일 탐색기를 고른다.
    const plus = chat.getByRole("button", { name: "첨부" });
    await plus.click();
    const popover = page.locator(".chat-attach");
    await expect(popover).toBeVisible();
    const plusBox = (await plus.boundingBox())!;
    const popBox = (await popover.boundingBox())!;
    expect(popBox.y + popBox.height).toBeLessThanOrEqual(plusBox.y);
    await expect(popover.getByRole("menuitem")).toHaveText([/Relay 메모/, /블루프린트/, /Relay 세션/, /다른 채팅/, /스케치 추가/, /파일 탐색기/, /그림·파일 올리기/]);

    // 메모: 폴더를 펼쳐 메모를 고르고, 폴더도 통째로 붙인다.
    await popover.getByRole("menuitem", { name: /Relay 메모/ }).click();
    const folderRow = popover.locator(".chat-pick-row", { hasText: "배포 자료" });
    await expect(folderRow).toBeVisible({ timeout: 15_000 });
    await folderRow.locator(".chat-pick-main").click();
    await popover.getByRole("option", { name: "배포 설계" }).click();
    await expect(popover.getByRole("option", { name: "배포 설계" })).toHaveAttribute("aria-selected", "true");
    await popover.getByRole("button", { name: "배포 자료 폴더 붙이기" }).click();
    await expect(popover.locator(".chat-attach-count")).toHaveText("2개 붙임");
    // 찾기로도 고른 메모를 뺄 수 있다.
    await popover.getByLabel("메모 찾기").fill("배포 설계");
    await expect(popover.locator(".chat-pick-row")).toHaveCount(1);
    await popover.getByLabel("메모 찾기").fill("");

    // 파일 탐색기: 경로를 붙여 넣어 폴더로 가서 파일과 폴더를 고른다.
    await popover.getByRole("button", { name: "붙일 것 고르기로 돌아가기" }).click();
    await popover.getByRole("menuitem", { name: /파일 탐색기/ }).click();
    await expect(popover.locator(".chat-pick-row").first()).toBeVisible({ timeout: 15_000 });
    const finder = popover.getByRole("searchbox");
    await finder.fill(folder);
    await finder.press("Enter");
    await expect(popover.locator(".chat-pick-here")).toHaveText("자료");
    await expect(popover.getByRole("option")).toHaveCount(2);
    await expect(popover.getByRole("option", { name: "notes.txt" })).toBeVisible();
    await popover.getByRole("searchbox").fill("요구");
    await expect(popover.getByRole("option")).toHaveText(["요구사항.md"]);
    await popover.getByRole("option", { name: "요구사항.md" }).click();
    await popover.getByRole("button", { name: /이 폴더/ }).click();
    await popover.getByRole("button", { name: "완료" }).click();
    await expect(popover).toHaveCount(0);

    const chips = chat.locator(".chat-composer .chat-chip");
    await expect(chips).toHaveText(["배포 설계", "배포 자료", "요구사항.md", "자료"]);
    // 칩의 빼기 단추로 뺀다.
    await chips.nth(1).getByRole("button", { name: "배포 자료 빼기" }).click();
    await expect(chips).toHaveText(["배포 설계", "요구사항.md", "자료"]);

    // 클립보드의 그림을 붙여 넣고, 파일을 끌어 놓는다.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7cPsYAAAAASUVORK5CYII=";
    await input.evaluate((element, data) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], "image.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, png);
    await expect(chips).toHaveCount(4);
    await expect(chips.nth(3).locator("img.chat-chip-thumb")).toHaveAttribute("src", /^\/api\/v1\/chats\/uploads\/[0-9a-f]{32}$/);
    await chat.locator(".chat-main").evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["a,b\n1,2\n"], "표.csv", { type: "text/csv" }));
      for (const type of ["dragenter", "dragover", "drop"]) element.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    });
    await expect(chips).toHaveText(["배포 설계", "요구사항.md", "자료", "image.png", "표.csv"]);
    // 글을 붙여 넣으면 평소처럼 입력 칸에 들어간다(첨부가 늘지 않는다).
    await expect(send).toBeEnabled();

    await input.fill("첨부한 자료로 배포 절차를 정리해 주세요");
    await input.press("Enter");
    await expect.poll(() => bot.payloads.length).toBe(1);
    const sent = bot.payloads[0]!.text;
    expect(sent).toContain("첨부한 자료로 배포 절차를 정리해 주세요");
    expect(sent).toContain("[첨부 — Relay Chat]");
    expect(sent).toContain(`- Relay 메모 「배포 설계」 · 메모 ID: ${noteId} (\`relay memo --find ${noteId}\`로 읽습니다. /relay-memo 스킬)`);
    expect(sent).toContain(`- 파일: ${path.join(folder, "요구사항.md")}`);
    expect(sent).toContain(`- 폴더: ${folder}`);
    expect(sent).toMatch(/- 그림: .*chat-uploads.*image\.png \(붙여 넣은 그림입니다/);
    expect(sent).toMatch(/- 올린 파일: .*chat-uploads.*표\.csv/);
    // 메모는 본문이 아니라 ID만 간다.
    expect(sent).not.toContain("비밀 본문");

    // 보낸 말에 첨부 칩이 남고, 입력창의 첨부는 비워진다.
    await expect(chips).toHaveCount(0);
    const mine = chat.locator('.chat-msg[data-role="user"]').first();
    await expect(mine.locator(".chat-chip")).toHaveText(["배포 설계", "요구사항.md", "자료", "image.png", "표.csv"]);
    await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose')).toHaveText("확인했습니다.");

    // 메모 칩을 누르면 메모 창이 그 메모를 연다.
    await mine.getByRole("button", { name: "Relay 메모 배포 설계 열기" }).click();
    await expect(page.locator('.window[data-window="notes"]')).toBeVisible();
    await expect(page.locator('.window[data-window="notes"]')).toContainText("배포 설계");
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});

test("채팅: +에서 블루프린트·Relay 세션·다른 채팅을 골라 붙이면, 봇에게 ID와 대화 기록 파일의 경로가 간다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bot = await startBot((_payload, count) => ({ reply: count === 1 ? "1. build\n2. push" : "이어서 정리했습니다." }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    record("ses-chat-attach.01", "배포 스크립트 정리", "openai", "codex", "install 스크립트의 잠긴 파일 교체를 고쳤다.");
    record("ses-other-02", "사무실 스프라이트 검수", "xai", "grok");
    const blueprint = (cli(["blueprint", "create", "--title", "배포 자동화 설계도", "--goal", "배포 절차를 스크립트 하나로 묶는다", "--project", "relay"]) as { item: { id: string } }).item;

    const chat = await openChat(page);
    const group = chat.locator(".chat-bot", { hasText: BOT });
    const input = chat.getByLabel("보낼 말");
    await group.getByRole("button", { name: /새 채팅/ }).click();
    await input.fill("배포 절차를 정리해 주세요");
    await input.press("Enter");
    await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose')).toContainText("build");

    await group.getByRole("button", { name: /새 채팅/ }).click();
    const plus = chat.getByRole("button", { name: "첨부", exact: true });
    await plus.click();
    const popover = page.locator(".chat-attach");
    const back = popover.getByRole("button", { name: "붙일 것 고르기로 돌아가기" });

    // 블루프린트: 설계도의 ID가 간다.
    await popover.getByRole("menuitem", { name: /블루프린트/ }).click();
    await popover.getByLabel("블루프린트 찾기").fill("없는 설계도");
    await expect(popover.locator(".chat-pick-empty")).toHaveText("찾는 블루프린트가 없습니다.");
    await popover.getByLabel("블루프린트 찾기").fill("배포");
    const blueprintRow = popover.getByRole("option", { name: /배포 자동화 설계도/ });
    await blueprintRow.click();
    await expect(blueprintRow).toHaveAttribute("aria-selected", "true");
    await back.click();

    // Relay 세션: 서버에서 찾고, 회사 식별자와 세션 ID가 간다.
    await popover.getByRole("menuitem", { name: /Relay 세션/ }).click();
    await expect(popover.getByRole("option")).toHaveCount(2);
    await popover.getByLabel("세션 찾기").fill("잠긴 파일");
    await expect(popover.getByRole("option")).toHaveCount(1);
    await expect(popover.getByRole("option")).toContainText("codex");
    await popover.getByRole("option", { name: /배포 스크립트 정리/ }).click();
    await back.click();

    // 다른 채팅: 지금 쓰는 채팅은 목록에 없고, 고른 채팅의 대화가 기록 파일로 간다.
    await popover.getByRole("menuitem", { name: /다른 채팅/ }).click();
    await expect(popover.getByRole("option")).toHaveText([/배포 절차를 정리해 주세요/]);
    await popover.getByRole("option", { name: /배포 절차를 정리해 주세요/ }).click();
    await expect(popover.locator(".chat-attach-count")).toHaveText("3개 붙임");
    await popover.getByRole("button", { name: "완료" }).click();
    await expect(chat.locator(".chat-composer .chat-chip")).toHaveText(["배포 자동화 설계도", "배포 스크립트 정리", "배포 절차를 정리해 주세요"]);

    await input.fill("붙인 자료를 이어서 롤백 절차도 정리해 주세요");
    await input.press("Enter");
    await expect.poll(() => bot.payloads.length).toBe(2);
    const sent = bot.payloads[1]!.text;
    expect(sent).toContain(`- Relay 블루프린트 「배포 자동화 설계도」 · Blueprint ID: ${blueprint.id} (\`relay blueprint ${blueprint.id}\`로 설계도를 읽습니다. /relay-blueprint 스킬)`);
    expect(sent).toContain("- Relay 세션 「배포 스크립트 정리」 · Session ID: ses-chat-attach.01 (`relay show ses-chat-attach.01 --provider openai --history`로 요약과 이력을 읽습니다. /relay-session 스킬)");
    const record_ = /- 다른 채팅 「배포 절차를 정리해 주세요」의 대화 기록: (.+\.md) \(Relay Chat에서 나눈 다른 대화입니다/.exec(sent);
    expect(record_).not.toBeNull();
    const file = record_![1]!;
    expect(existsSync(file)).toBe(true);
    const transcript = readFileSync(file, "utf8");
    expect(transcript).toContain("# 채팅 기록: 배포 절차를 정리해 주세요");
    expect(transcript).toContain("1. build\n2. push");

    // 보낸 말의 칩을 누르면 그 세션·블루프린트·채팅이 열린다. 다른 창이 채팅 창을 가릴 수 있어 칩에 직접 누름을 보낸다.
    const mine = chat.locator('.chat-msg[data-role="user"]').first();
    await expect(mine.locator(".chat-chip")).toHaveText(["배포 자동화 설계도", "배포 스크립트 정리", "배포 절차를 정리해 주세요"]);
    await mine.getByRole("button", { name: "Relay 세션 배포 스크립트 정리 열기" }).dispatchEvent("click");
    await expect(page).toHaveURL(/\/sessions\/ses_/);
    await mine.getByRole("button", { name: "블루프린트 배포 자동화 설계도 열기" }).dispatchEvent("click");
    await expect(page.locator('.window[data-window="blueprint"]')).toBeVisible();
    await mine.getByRole("button", { name: "다른 채팅 배포 절차를 정리해 주세요 열기" }).dispatchEvent("click");
    await expect(chat.locator('.chat-msg[data-role="user"] .chat-bubble')).toHaveText(["배포 절차를 정리해 주세요"]);
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});

test("채팅: 답을 기다리는 동안 진행 과정을 펼쳐 도구와 중간 글을 순서대로 보고, 답이 온 뒤에도 다시 펼쳐 본다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bot = await startBot(() => ({ reply: "장표를 만들었습니다.", delay: 3_500 }));
  // Webhook 봇은 진행 과정을 알려 주지 않으므로, 기다리는 답에 Orca 봇이 알려 주는 것과 같은 걸음을 끼워 넣는다.
  let from = 0;
  const steps = [
    { kind: "tool", name: "Read", state: "done" },
    { kind: "tool", name: "Bash", state: "done" },
    { kind: "tool", name: "Bash", state: "done" },
    { kind: "note", text: "요청서를 읽었습니다. **장표 한 장**으로 옮기겠습니다.\n\n![중간 캡처](C:/work/shot.png)" },
    { kind: "tool", name: "Grep", state: "failed" },
    { kind: "tool", name: "Write", state: "running" },
  ];
  await page.route("**/api/v1/files/content?path=*&device=pc_source", route =>
    route.fulfill({ path: "src/web/public/icons/mobile/app-192.png", contentType: "image/png" }));
  await page.route(/\/api\/v1\/chats\/cht_[^/?]+(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    const response = await route.fetch({ headers });
    if (response.status() !== 200) return route.fulfill({ response });
    const body = await response.json() as { messages: Array<{ role: string; state: string; activity: unknown; deviceId?: string }> };
    const last = body.messages[body.messages.length - 1];
    if (last?.role === "assistant") {
      last.deviceId = "pc_source";
      const working = last.state === "working";
      last.activity = { tools: 5, lastTool: "Write", notes: [], errors: [], steps: (working ? steps : steps.map((step) => (step.state === "running" ? { ...step, state: "done" } : step))).slice(from), ...(from ? { stepOffset: from } : {}) };
    }
    const out = { ...response.headers() };
    delete out.etag;
    await route.fulfill({ status: 200, headers: out, body: JSON.stringify(body) });
  });
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    const input = chat.getByLabel("보낼 말");
    await input.fill("요청서를 장표 한 장으로 만들어 주세요");
    await input.press("Enter");

    // 중간 글은 처음부터 보이고, 앞뒤의 도구는 따로 펼칠 수 있다.
    const pending = chat.locator(".chat-pending");
    const live = pending.getByRole("button", { name: /작업 중 · 도구 5회 \(Write\)/ });
    await expect(live).toHaveAttribute("aria-expanded", "true");
    const groups = pending.locator(".chat-tool-group");
    await expect(groups.locator("summary")).toHaveText(["도구 3회", "도구 2회실패 1회"]);
    await expect(pending.locator("strong")).toHaveText("장표 한 장");
    await expect(pending.getByAltText("중간 캡처")).toHaveJSProperty("naturalWidth", 192);
    await expect(pending.locator(".chat-tool:visible")).toHaveCount(0);
    await groups.first().locator("summary").click();
    await expect(groups.first().locator(".chat-tool").first()).toBeVisible();
    await expect(groups.last().locator(".chat-tool").first()).toBeHidden();
    await groups.first().locator("summary").click();
    await expect(pending.locator("strong")).toBeVisible();
    await live.click();
    await expect(live).toHaveAttribute("aria-expanded", "false");
    await expect(pending.locator(".chat-pending-note")).toContainText("요청서를 읽었습니다.");
    await expect(chat.locator(".chat-steps")).toHaveCount(0);

    // 펼치면 일어난 순서대로: 잇단 도구는 한 줄에, 같은 도구는 횟수로, 중간 글은 Markdown으로.
    await live.click();
    await expect(live).toHaveAttribute("aria-expanded", "true");
    const list = chat.getByRole("list", { name: "진행 과정" });
    await expect(list.locator(".chat-step")).toHaveCount(3);
    await expect(list.locator(".chat-step").nth(0).locator(".chat-tool")).toHaveText(["Read", "Bash×2"]);
    await expect(list.locator(".chat-step").nth(1).locator("strong")).toHaveText("장표 한 장");
    await expect(list.locator(".chat-step").nth(2).locator(".chat-tool")).toHaveText(["Grep실패", "Write"]);
    await list.locator("summary").last().click();
    await expect(list.locator('.chat-tool[data-state="running"]').getByRole("img", { name: "실행 중" })).toBeVisible();
    await expect(pending.locator(".chat-pending-note")).toHaveCount(0);

    // 답이 오면 접히고, 「진행 과정」을 눌러 다시 펼친다. 실행 중이던 도구는 끝난 것으로 보인다.
    await expect(chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose')).toHaveText("장표를 만들었습니다.", { timeout: 15_000 });
    await expect(pending).toHaveCount(0);
    await expect(chat.locator(".chat-steps")).toHaveCount(0);
    const after = chat.getByRole("button", { name: "진행 과정 · 도구 5회 · 중간 글 1개" });
    await expect(after).toHaveAttribute("aria-expanded", "false");
    await after.click();
    await expect(list.getByAltText("중간 캡처")).toHaveJSProperty("naturalWidth", 192);
    await expect(list.locator(".chat-tool")).toHaveText(["Read", "Bash×2", "Grep실패", "Write"]);
    await expect(list.getByRole("img", { name: "실행 중" })).toHaveCount(0);
    await after.click();
    await expect(chat.locator(".chat-steps")).toHaveCount(0);

    // 기다리는 동안 펼쳐 두었으면, 다음 답을 기다릴 때도 펼쳐서 보인다.
    await input.fill("한 장 더 만들어 주세요");
    await input.press("Enter");
    await expect(pending.getByRole("button", { name: /작업 중/ })).toHaveAttribute("aria-expanded", "true");
    await expect(pending.getByRole("list", { name: "진행 과정" }).locator(".chat-tool")).toHaveCount(4);
    // 앞 걸음이 보관 범위에서 밀려나도 남은 글은 다시 그리지 않고, 펼쳐 둔 도구 묶음도 펼친 채로 둔다.
    await groups.last().locator("summary").click();
    const note = await pending.locator(".chat-step-note .chat-prose").elementHandle();
    from = 3;
    await expect(groups.locator("summary")).toHaveText(["도구 2회실패 1회"]);
    await expect(groups).toHaveAttribute("open", "");
    expect(await pending.locator(".chat-step-note .chat-prose").evaluate((node, before) => node === before, note)).toBe(true);
    await expect(chat.locator('.chat-msg[data-role="assistant"] > .chat-reply .chat-prose')).toHaveCount(2, { timeout: 15_000 });
    // 본문마다 처리기가 따로다. 나눠 쓰면 편집기를 만들 때마다 문법 규칙이 쌓여 오래 볼수록 느려진다.
    const parsers = await chat.locator(".chat-prose").evaluateAll((nodes) => nodes.map((node) => (node as unknown as { editor: { markdown: { instance: { defaults: { extensions: { inline: unknown[] } } } } } }).editor.markdown.instance)
      .map((parser, index, all) => ({ own: all.indexOf(parser) === index, rules: parser.defaults.extensions.inline.length })));
    expect(parsers.every((parser) => parser.own && parser.rules === parsers[0]!.rules)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});

test("채팅: 새 창으로 열면 채팅만 담은 별도 창이 뜨고, 보던 채팅을 이어서 주고받는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bot = await startBot((_payload, count) => ({ reply: `답 ${count}` }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    await chat.getByLabel("보낼 말").fill("별도 창 시험");
    await chat.getByLabel("보낼 말").press("Enter");
    await expect(chat.locator('.chat-msg[data-role="assistant"] .chat-prose')).toHaveText("답 1");

    // Dock의 오른쪽 메뉴에도 「새 창으로 열기」가 있다.
    await page.locator(dock("채팅")).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "새 창으로 열기" })).toBeVisible();
    await page.keyboard.press("Escape");

    // 상단바의 단추로 연다. 바탕화면 안의 채팅 창은 닫히고, 별도 창이 보던 채팅을 그대로 보인다.
    const opening = page.waitForEvent("popup");
    await chat.getByRole("button", { name: "새 창으로 열기" }).click();
    const popup = await opening;
    popup.on("pageerror", (error) => errors.push(`별도 창: ${error.message}`));
    await expect(chat).toBeHidden();
    expect(new URL(popup.url()).search).toBe("?window=chat");
    const popped = popup.locator('.window[data-window="chat"]');
    await expect(popped).toHaveAttribute("data-popout", "");
    await expect(popup).toHaveTitle("채팅");
    await expect(popup.locator(".dock")).toHaveCount(0);
    await expect(popped.getByRole("button", { name: "새 창으로 열기" })).toHaveCount(0);
    await expect(popped.locator(".chat-title")).toHaveText("별도 창 시험");
    await expect(popped.locator('.chat-msg[data-role="assistant"] .chat-prose')).toHaveText("답 1");

    // 별도 창에서 이어 말하고, + 팝오버도 그 창 안에 뜬다.
    await popped.getByLabel("보낼 말").fill("이어서 보냅니다");
    await popped.getByLabel("보낼 말").press("Enter");
    await expect(popped.locator('.chat-msg[data-role="assistant"] .chat-prose')).toHaveText(["답 1", "답 2"]);
    expect(bot.payloads[1]!.text).toContain("이어서 보냅니다");
    await popped.getByRole("button", { name: "첨부", exact: true }).click();
    await expect(popup.locator(".chat-attach").getByRole("menuitem", { name: /Relay 메모/ })).toBeVisible();
    await popup.keyboard.press("Escape");
    await expect(popup.locator(".chat-attach")).toHaveCount(0);

    // 좁은 별도 창에서는 목록과 대화가 한 번에 하나씩 보인다.
    await popup.setViewportSize({ width: 460, height: 640 });
    await expect(popped.locator(".chat-main")).toBeVisible();
    await expect(popped.locator(".chat-sidebar")).toBeHidden();
    await shot(popup, "chat-popout-narrow");
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});

test("채팅: 줄바꿈이 든 이름표와 따옴표를 빠뜨린 이름표의 다이어그램도 그리고, 그릴 수 없으면 몇 번째 줄인지 알린다", async ({ page }) => {
  const reply = [
    "```mermaid", "flowchart LR", '  B["화면<br/>브라우저 STT"] <-->|"REST + WebSocket"| M["미들웨어 (트레이 상주)"]', '  M --> D["카드·얼굴·프린터<br/>TTS·음량·LED"]', "```", "",
    "```mermaid", "stateDiagram-v2", "  [*] --> 대기", "  note right of 대기", "    첫 줄<br>둘째 줄", "  end note", "```", "",
    "```mermaid", "flowchart LR", "  A[서버 (원격)<br/>8194] -->|조회 (GET)| B[/api/v1/health]", "```", "",
    "```mermaid", "flowchart LR", "  A --> B", "  B ==> ==> C", "```",
  ].join("\n");
  const bot = await startBot(() => ({ reply }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    await chat.locator(".chat-bot", { hasText: BOT }).getByRole("button", { name: /새 채팅/ }).click();
    await chat.getByLabel("보낼 말").fill("구조를 그려 주세요");
    await chat.getByLabel("보낼 말").press("Enter");
    const diagrams = chat.locator('.chat-msg[data-role="assistant"] .note-diagram');
    await expect(diagrams).toHaveCount(4);
    for (const index of [0, 1, 2]) {
      await expect(diagrams.nth(index)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      // 그림이 실제로 그려진다(바르지 않은 SVG면 크기가 0이다).
      await expect.poll(() => diagrams.nth(index).locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(100);
    }
    await expect(diagrams.nth(3)).toHaveAttribute("data-state", "error");
    await expect(diagrams.nth(3).locator(".note-diagram-message")).toContainText("3번째 줄의 문법이 맞지 않아 그리지 못했습니다.");
    // 그림이 차례로 그려져 답이 길어져도 맨 아래를 계속 보인다. 위로 올리면 따라가지 않는다.
    const scroller = chat.locator(".chat-scroll");
    const below = () => scroller.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
    await expect.poll(below).toBeLessThan(2);
    await shot(chat, "chat-diagrams");
    await scroller.evaluate((element) => { element.scrollTop -= 300; });
    await expect(chat.locator(".chat-jump")).toBeVisible();
    expect(await below()).toBeGreaterThan(200);
  } finally {
    bot.server.close();
  }
});

test.describe("지원하지 않는 Windows 앱 브리지", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { Object.assign(window, { relayPreview: { version: 0 } }); });
  });

  test("채팅을 별도 창으로 띄울 수 없으면 브라우저로 넘기지 않고 새 버전을 설치하라고 알린다", async ({ page, context }) => {
    await ready(page);
    await page.locator(dock("채팅")).click({ button: "right" });
    await page.getByRole("menuitem", { name: "새 창으로 열기" }).click();
    const chat = page.locator('.window[data-window="chat"]');
    await expect(chat).toBeVisible();
    await expect(chat.locator(".chat-notice")).toContainText("설치한 Relay 앱이 옛 버전이라");
    expect(context.pages()).toHaveLength(1);

    await page.evaluate(() => { Object.assign(window, { relayPreview: { version: 1, open: async () => "opened" } }); });
    await chat.getByRole("button", { name: "새 창으로 열기" }).click();
    await expect(chat).toBeHidden();
    expect(context.pages()).toHaveLength(1);
  });
});
