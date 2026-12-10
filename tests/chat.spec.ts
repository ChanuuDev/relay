import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { ready, useRelayServer } from "./web-helpers";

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
  const bot = await startBot((payload, count) => ({ reply: `답 ${count}: 「${payload.text.split("\n\n").pop()}」을 받았습니다.`, delay: 400 }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    const group = chat.locator(".chat-bot", { hasText: BOT });

    // 처음에는 지난 채팅이 접혀 있고, 대화 자리는 안내를 보인다.
    await expect(group.locator(".chat-threads")).toHaveCount(0);
    await expect(chat.locator(".chat-main")).toContainText("봇과 채팅하며 일해 보세요");

    // 봇 오른쪽의 「새 채팅」으로 시작한다.
    await group.getByRole("button", { name: `${BOT}와 새 채팅` }).click();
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
    await expect(input).toHaveValue("");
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
    expect(bot.payloads[1]!.text).toBe("고맙습니다");
    expect(bot.payloads[1]!.chatId).toBe(bot.payloads[0]!.chatId);
    expect(bot.payloads[1]!.history.map((entry) => entry.role)).toEqual(["user", "assistant"]);

    // 두 번째 채팅을 만들고, 지난 채팅을 골라 돌아간다.
    await group.getByRole("button", { name: `${BOT}와 새 채팅` }).click();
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
    await expect(input).toHaveValue("");
    await threads.nth(1).click();
    await expect(input).toHaveValue("쓰다 만 글");

    // 새로 고쳐도 보던 채팅과 펼친 봇이 그대로다.
    await page.reload();
    await expect(page.locator("#connection-state")).toContainText("연결됨");
    const reopened = page.locator('.window[data-window="chat"]');
    await expect(reopened.locator(".chat-title")).toHaveText("배포 절차를 정리해 주세요");
    await expect(reopened.locator(".chat-msg")).toHaveCount(4);
    await expect(reopened.locator(".chat-thread")).toHaveCount(2);
    expect(errors).toEqual([]);
  } finally { bot.server.close(); }
});

test("채팅: 실패한 답은 다시 보낼 수 있고, 이름을 바꾸거나 지울 수 있다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let broken = true;
  const bot = await startBot((payload) => (broken ? { status: 502 } : { reply: `받았습니다: ${payload.text.split("\n\n").pop()}` }));
  try {
    await ready(page);
    await registerBot(page, bot.url);
    const chat = await openChat(page);
    const group = chat.locator(".chat-bot", { hasText: BOT });
    await group.getByRole("button", { name: `${BOT}와 새 채팅` }).click();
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
    await expect(popover.getByRole("menuitem")).toHaveText([/Relay 메모/, /파일 탐색기/, /그림·파일 올리기/]);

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
    await expect(popup.locator(".chat-attach").getByRole("menuitem")).toHaveCount(3);
    await popup.keyboard.press("Escape");
    await expect(popup.locator(".chat-attach")).toHaveCount(0);

    // 좁은 별도 창에서는 목록과 대화가 한 번에 하나씩 보인다.
    await popup.setViewportSize({ width: 460, height: 640 });
    await expect(popped.locator(".chat-main")).toBeVisible();
    await expect(popped.locator(".chat-sidebar")).toBeHidden();
    await popup.screenshot({ path: test.info().outputPath("chat-popout-narrow.png") });
    expect(errors).toEqual([]);
  } finally {
    bot.server.close();
  }
});
