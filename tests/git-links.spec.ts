import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { api, finished, useFakeAgents } from "./chat-helpers";
import { backTo, count, picked, row, sample, win } from "./git-helpers";
import { cli, env, ready, shot } from "./web-helpers";
import { barePath, barePaths, peerPath, peerPaths } from "../src/remote/paths";

// 다른 앱에서 Git 창으로 들어오는 길. 채팅은 가짜 에이전트가 답한다.
useFakeAgents();

const close = (page: Page) => page.getByRole("button", { name: "Git 창 닫기" }).click();
const dock = (page: Page, name: string) => page.locator(`.dock-item[aria-label="${name}"]`).click();
/** 저장소를 작업 폴더로 둔 스페이스와 저장소가 아닌 폴더를 둔 스페이스를 만들고 채팅을 연다. */
async function chatIn(page: Page, root: string) {
  const plain = path.join(realpathSync(env.dir), "plain"), errors: string[] = [];
  mkdirSync(plain, { recursive: true });
  const { bot } = await api("/api/v1/bots/native", { name: "개발 봇", level: "work", projectPaths: [root, plain] });
  for (const [name, workDir] of [["저장소 작업", root], ["글 작업", plain]]) await api("/api/v1/chats/spaces", { name, workDir, workDirName: null, bots: [bot.id] });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.setViewportSize({ width: 1380, height: 860 });
  await ready(page);
  await dock(page, "채팅");
  const chat = page.locator('.window[data-window="chat"]');
  return { chat, bot, errors, changes: chat.getByRole("button", { name: /^변경 / }), enter: (name: string) => chat.getByRole("button", { name: `${name} 스페이스에서 새 채팅` }).click() };
}

test("채팅의 「변경」에서 바로 첫 파일의 비교를 보고, 봇의 차례가 끝나면 수를 다시 센다", async ({ page }) => {
  const { root, put } = sample(), { chat, bot, errors, changes, enter } = await chatIn(page, root);
  // 저장소가 아닌 스페이스에는 단추가 없다.
  const asked = page.waitForResponse(/\/api\/v1\/git\/repos$/);
  await enter("글 작업");
  await asked;
  await expect(chat.getByRole("button", { name: "스페이스 파일", exact: true })).toBeVisible();
  await expect(changes).toHaveCount(0);
  await enter("저장소 작업");
  await expect(changes).toHaveAccessibleName("변경 7개 보기");
  await shot(page, "chat-changes");
  await changes.click();
  await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample");
  // 한 번 눌러 첫 파일의 비교까지 온다.
  await expect(picked(page)).toHaveAttribute("data-file", "assets/logo.png");
  await expect(page.locator(".git-pictures img")).toHaveCount(2);
  await shot(page, "chat-to-git");
  await close(page);
  await expect(page.locator(win)).toHaveCount(0);
  put("src/more.ts", "export {};\n");
  const { thread } = await api("/api/v1/chats", { target: { adapterId: "native", targetId: `native:${bot.id}` }, text: "정리해 줘", spaceId: (await api("/api/v1/chats/spaces")).items.find((item: { name: string }) => item.name === "저장소 작업").id });
  await chat.locator(".chat-thread", { hasText: "정리해 줘" }).first().click();
  await finished(page, thread.id);
  await expect(changes).toHaveAccessibleName("변경 8개 보기", { timeout: 12_000 });
  expect(errors).toEqual([]);
});

test("채팅의 파일 트리에 바뀐 파일이 표시되고, 거기서 비교를 열고 파일을 다시 붙인다", async ({ page }) => {
  const { root } = sample(), { chat, errors, enter } = await chatIn(page, root);
  await enter("저장소 작업");
  await chat.getByRole("button", { name: "스페이스 파일", exact: true }).click();
  const tree = chat.getByRole("complementary", { name: "스페이스 파일" }), file = (name: string) => tree.getByRole("button", { name, exact: true });
  await expect(file("새 글.txt, 아직 Git에 넣지 않은 새 파일")).toBeVisible();
  await expect(file("src")).toHaveAttribute("aria-description", "바뀐 파일이 들어 있음");
  await expect(file("README.md")).toBeVisible();
  await file("src").click();
  await expect(file("a.ts, 고침").locator(".chat-file-mark")).toHaveText("M");
  await shot(page, "chat-tree");
  await file("README.md").click({ button: "right" });
  const menu = page.locator(".chat-file-menu:not([data-leaving])");
  await expect(menu.getByRole("menuitem", { name: "경로 복사" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "변경 보기" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".chat-file-menu")).toHaveCount(0);
  await file("a.ts, 고침").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "변경 보기" }).click();
  await expect(picked(page)).toHaveAttribute("data-file", "src/a.ts");
  await expect(count(page)).toHaveText("변경 1곳");
  // 보던 저장소에서 다른 파일을 짚어 열어도 비교를 그대로 이어 쓴다.
  await row(page, "src/many.ts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "채팅에 붙이기" }).click();
  await expect(page.locator('.window[data-window="chat"][data-focused]')).toBeVisible();
  await expect(chat.locator(".chat-composer .chat-chip")).toHaveAttribute("data-tooltip", `파일 · ${path.join(root, "src", "many.ts")}`);
  await shot(page, "attached");
  expect(errors).toEqual([]);
});

test("다른 PC의 스페이스에서도 「변경」으로 그 PC의 저장소를 열고, 꺼져 있으면 단추가 없다", async ({ page }) => {
  const { root } = sample(), device = "dev-desk", stray: string[] = [];
  let online = false;
  // 다른 PC와 중앙 서버 대신 이 서버의 스페이스·파일·저장소를 다른 PC의 것처럼 돌려준다. 중계 자체는 browser-mode.spec.ts가 본다.
  const away = (data: { items: Array<{ deviceId: string; workDir: string }> }, workDir: string) => ({ ...data, items: data.items.map((item) => ({ ...item, deviceId: device, workDir })) });
  await page.route("**/api/v1/chats/spaces", async (route) => route.fulfill({ json: away(await (await route.fetch()).json(), `relay-device://${device}/key`) }));
  await page.route("**/api/v1/pcs", (route) => route.fulfill({ json: { schemaVersion: 1, items: [{ id: device, name: "작업실 PC", platform: "win32", lastSeenAt: null, online, chat: true, git: true }] } }));
  await page.route(`**/api/v1/pcs/${device}/chats/spaces`, async (route) => route.fulfill({ json: away(await api("/api/v1/chats/spaces"), root) }));
  await page.route((url) => /^\/api\/v1\/(?:git\/.+|files(?:\/content)?)$/.test(url.pathname), async (route) => {
    const request = route.request(), url = new URL(request.url()), body = request.method() === "POST" ? request.postDataJSON() : null, asked = url.searchParams.get("path");
    for (const at of [asked, ...(body?.paths ?? [])]) if (typeof at === "string" && peerPath(at)?.device !== device) stray.push(at);
    if (asked) url.searchParams.set("path", barePath(asked));
    const response = await route.fetch({ url: url.href, ...(body ? { postData: JSON.stringify(barePaths(body)) } : {}) });
    return response.headers()["content-type"]?.includes("json") ? route.fulfill({ response, json: peerPaths(await response.json(), device) }) : route.fulfill({ response });
  });
  const { chat, errors, changes, enter } = await chatIn(page, root);
  await enter("저장소 작업");
  await chat.getByRole("button", { name: "스페이스 파일", exact: true }).click();
  await expect(chat.getByRole("complementary", { name: "스페이스 파일" })).toContainText("작업실 PC에 연결할 수 없습니다.");
  await expect(changes).toHaveCount(0);
  online = true;
  await chat.getByRole("complementary", { name: "스페이스 파일" }).getByRole("button", { name: "다시 시도" }).click();
  await expect(changes).toHaveAccessibleName("변경 7개 보기");
  await changes.click();
  await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample작업실 PC");
  await row(page, "src/a.ts").click();
  await expect(count(page)).toHaveText("변경 1곳");
  await shot(page, "chat-away");
  expect(stray).toEqual([]);
  expect(errors).toEqual([]);
});

test("파일 탐색기·뷰어·세션 기록에서 그 저장소와 파일을 연다", async ({ page }) => {
  const { root, put } = sample(), asked = new Set<string>();
  page.on("request", (request) => { const found = /\/api\/v1\/git\/(\w+)/.exec(request.url()); if (found) asked.add(found[1]!); });
  cli(["record", "--provider", "openai", "--agent", "codex", "--session-id", "origin", "--session-name", "저장소 작업", "--cwd", root, "--summary", "첫 기록"]);
  cli(["record", "--provider", "openai", "--agent", "codex", "--session-id", "plain", "--session-name", "글 작업", "--cwd", env.dir, "--summary", "첫 기록"]);
  await page.setViewportSize({ width: 1380, height: 860 });
  await page.addInitScript((location) => localStorage.setItem("relay-files-v1", JSON.stringify({ location })), root);
  await ready(page);
  await dock(page, "파일 탐색기");
  const files = page.locator('.window[data-window="files"]'), item = (name: string) => files.getByRole("option", { name: new RegExp(`^${name}`) }), menu = page.locator(".desktop-menu:not([data-leaving])"), entry = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  await expect(item("README.md")).toBeVisible();
  await item("README.md").click({ button: "right" });
  await expect(entry("속성")).toBeVisible();
  await expect(entry("변경 보기")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await item("src").click({ button: "right" });
  await shot(page, "files-menu");
  // 저장소의 설정에는 git이 돌리는 명령이 적혀 있을 수 있다. 들여다보기만 한 저장소에서는 자리만 찾고 git을 돌리지 않는다.
  expect([...asked]).toEqual(["repos"]);
  await entry("Git으로 열기").click();
  await expect(page.locator(".git-chip[data-kind=repo]")).toHaveText("sample");
  await close(page);
  await item("src").dblclick();
  await item("many.ts").click({ button: "right" });
  await entry("변경 보기").click();
  await expect(picked(page)).toHaveAttribute("data-file", "src/many.ts");
  await close(page);
  // 뷰어에서는 바뀐 파일에만 단추가 있다. 고쳐서 바뀐 것이 없어지면 단추도 없어진다.
  await item("a.ts").dblclick();
  const viewer = page.locator('.window[data-window="viewer"]'), compare = viewer.getByRole("button", { name: "변경 보기" });
  await expect(compare).toBeVisible();
  await shot(page, "viewer");
  await compare.click();
  await expect(picked(page)).toHaveAttribute("data-file", "src/a.ts");
  await expect(count(page)).toHaveText("변경 1곳");
  put("src/a.ts", "const a = 1;\nconst b = 2;\n");
  await backTo(page, (soon) => expect(row(page, "src/a.ts")).toHaveCount(0, soon));
  await close(page);
  await expect(compare).toHaveCount(0);
  // 저장소에서 기록한 세션에만 길이 있다.
  await dock(page, "세션");
  const sessions = page.locator('.window[data-window="sessions"]');
  await sessions.locator(".session-row", { hasText: "글 작업" }).click();
  await expect(sessions.getByText("작업 경로")).toBeVisible();
  await expect(sessions.getByRole("button", { name: "Git으로 열기" })).toHaveCount(0);
  await sessions.locator(".session-row", { hasText: "저장소 작업" }).click();
  await sessions.getByRole("button", { name: "Git으로 열기" }).click();
  await expect(row(page, "src/many.ts")).toBeVisible();
  await shot(page, "session-to-git");
});
