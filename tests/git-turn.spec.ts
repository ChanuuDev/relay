import { expect, test, type Page } from "@playwright/test";
import { rmSync } from "node:fs";
import path from "node:path";
import { api, finished, shot, useFakeAgents } from "./chat-helpers";
import { botTurn, commitRow, count, editInTurn, git, png, row, sample, win } from "./git-helpers";
import { env, ready } from "./web-helpers";

// 봇의 답 아래에서 그 차례에 바뀐 파일을 여는 길. 답은 가짜 에이전트가 하고, 세는 일은 vcs-turns.test.ts와 native-adapter.test.ts가 본다.
useFakeAgents();

const dock = (page: Page, name: string) => page.locator(`.dock-item[aria-label="${name}"]`).click();
function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}
const app = (page: Page) => page.locator(win), tab = (page: Page, name: string | RegExp) => app(page).getByRole("tab", { name }), lines = (page: Page, text: string) => app(page).locator(".git-diff .cm-line", { hasText: text });

test("답 아래에서 그 차례에 바뀐 파일만 비교한다. 커밋한 뒤에도 그대로이고, 닫으면 지금 변경으로 돌아온다", async ({ page }) => {
  const { root, put } = sample(), errors = watch(page);
  // 봇이 오기 전에 고쳐 둔 줄(b = 3)과 그림(32×16)은 「고치기 전」에 들어 있다.
  const id = await botTurn(page, root, { "src/a.ts": "const a = 1;\nconst b = 3;\nconst c = 4;\n", "README.md": null, "docs/봇.md": "# 봇이 씀\n" }, () => put("assets/logo.png", png(48, 20)));
  await api(`/api/v1/chats/${id}/messages`, { text: "그대로 둬" }); await finished(page, id);
  await page.setViewportSize({ width: 1380, height: 860 });
  await ready(page);
  await dock(page, "채팅");
  const chat = page.locator('.window[data-window="chat"]'), replies = chat.locator('.chat-msg[data-role="assistant"]'), link = chat.getByRole("button", { name: "파일 4개 바뀜 2줄 더함 1줄 지움" });
  await expect(replies).toHaveCount(2);
  await expect(replies.first().locator(".chat-turn")).toHaveCount(1);
  await expect(replies.last().locator(".chat-turn")).toHaveCount(0);
  await shot(page, "turn-chat");
  // 다른 프로그램이 잡고 있어 남기지 못한 작은 파일을 크다고 하지 않는다(vcs-turns.test.ts).
  await page.route((url) => url.pathname === "/api/v1/git/content" && url.searchParams.get("file") === "README.md", async (route) => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), after: { kind: "large", size: 12 } } }); });
  await link.click();
  await expect(tab(page, "봇의 차례")).toHaveAttribute("aria-selected", "true");
  await expect(app(page).getByRole("heading", { name: "개발 봇의 차례" })).toBeVisible();
  await expect(app(page).locator(".git-row[data-file]")).toHaveCount(4);
  await row(page, "src/a.ts").click();
  await expect(count(page)).toHaveText("변경 1곳");
  await expect(lines(page, "const b")).toHaveText(["const b = 3;", "const b = 3;"]);
  await expect(lines(page, "const c")).toHaveText(["const c = 4;"]);
  await shot(page, "turn-file");
  // 마지막 파일의 마지막 변경에서 더 가면 그렇게 알리고, 앞으로 가면 앞 파일로 이어진다.
  await page.keyboard.press("F7");
  await expect(page.locator(".copy-toast")).toContainText("마지막 변경입니다");
  await page.keyboard.press("Shift+F7");
  await expect(row(page, "docs/봇.md")).toHaveAttribute("aria-selected", "true");
  await row(page, "assets/logo.png").click();
  await expect(app(page).locator(".git-pictures figcaption")).toHaveText([/^고치기 전.*32×16/, /^고친 뒤.*48×20/]);
  await row(page, "README.md").click();
  await expect(app(page).locator(".git-file-body")).toContainText("비교할 내용이 남아 있지 않습니다");
  await expect(app(page).locator(".git-file-body dd")).toHaveText(["글 · 1줄", "12 바이트"]);

  // 커밋하고 더 고쳐도 그 차례에 바뀐 것은 그대로다.
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "모두 커밋"); put("src/a.ts", "나중에 고침\n");
  await tab(page, /^변경/).click();
  await expect(app(page).locator(".git-row[data-file]")).toHaveCount(1);
  await tab(page, "봇의 차례").click();
  await row(page, "src/a.ts").click();
  await expect(lines(page, "const c")).toHaveText(["const c = 4;"]);
  await expect(lines(page, "나중에")).toHaveCount(0);
  await app(page).getByRole("button", { name: "봇의 차례 닫기" }).click();
  await expect(tab(page, "봇의 차례")).toHaveCount(0);
  await expect(tab(page, /^변경/)).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);

  // 기록이 없어졌으면 그렇게 알리고 이력으로 잇는다.
  rmSync(path.join(env.dir, "bots", ".turns"), { recursive: true });
  await page.reload();
  await app(page).getByRole("button", { name: "Git 창 닫기" }).click();
  await link.click();
  await expect(app(page).getByText("이 차례의 기록이 남아 있지 않습니다")).toBeVisible();
  await shot(page, "turn-gone");
  await app(page).getByRole("button", { name: "이력 보기" }).click();
  await expect(commitRow(page, "모두 커밋")).toBeVisible();
  await expect(tab(page, "봇의 차례")).toHaveCount(0);
});

test("대화방의 답에서도 그 차례에 바뀐 파일을 연다", async ({ page }) => {
  const { root } = sample(), errors = watch(page), make = async (name: string) => (await api("/api/v1/bots/native", { name, level: "work", projectPaths: [root] })).bot.id as string;
  const host = await make("기획 봇"), dev = await make("개발 봇"), id = `room_${crypto.randomUUID()}`;
  // 봇이 저장소에 등록될 때까지 되풀이한다.
  await expect(async () => { await api("/api/v1/chats/rooms", { id, name: "개발 논의", spaceId: null, hostBotId: host, bots: [dev] }); }).toPass({ timeout: 20_000 });
  await api(`/api/v1/chats/rooms/${id}/messages`, { text: "@개발 봇 #edit 고쳐 줘", requestId: `rsay_${crypto.randomUUID().replaceAll("-", "")}` });
  await editInTurn(root, { "src/a.ts": "const a = 1;\nconst b = 9;\n" });
  await page.addInitScript((room) => localStorage.setItem("relay-messenger-v1", JSON.stringify({ room })), id);
  await ready(page);
  await dock(page, "Messenger");
  await page.locator('.window[data-window="messenger"]').getByRole("button", { name: "파일 1개 바뀜 1줄 더함 1줄 지움" }).click();
  await expect(app(page).getByRole("heading", { name: "개발 봇의 차례" })).toBeVisible();
  await expect(lines(page, "const b")).toHaveText(["const b = 3;", "const b = 9;"]);
  expect(errors).toEqual([]);
});
