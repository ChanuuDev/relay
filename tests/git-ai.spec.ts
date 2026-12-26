import { expect, test, type Page } from "@playwright/test";
import { api, useFakeAgents } from "./chat-helpers";
import { count, git, open, remote, row, sample, win } from "./git-helpers";
import { goApp, phone, watchErrors } from "./mobile-helpers";
import { shot } from "./web-helpers";

useFakeAgents();
const add = async (root: string, name: string) => (await api("/api/v1/bots/native", { name, engine: "claude", level: "read", projectPaths: [root] })).bot.id;
const tools = (page: Page) => page.getByRole("button", { name: "Git AI 도구" });
const fieldTools = (page: Page) => page.getByRole("button", { name: "커밋 메시지 AI 도구" });
const progress = (page: Page) => page.getByRole("status", { name: "커밋 메시지 생성 중" });
const generate = (page: Page) => page.getByRole("button", { name: /커밋 메시지 생성/ });
const merge = (page: Page) => page.getByRole("button", { name: /스마트 병합/ });
const push = (page: Page) => page.getByRole("button", { name: /스마트 푸시/ });
const text = (page: Page) => page.getByRole("textbox", { name: "커밋 메시지", exact: true });

test("Git AI 도구에서 고른 봇에 선택한 파일과 줄만 요청하고 기존 글은 확인 후 바꾼다", async ({ page }) => {
  const { root } = sample(), head = git(root, "rev-parse", "HEAD");
  await add(root, "검토 봇");
  const id = await add(root, "개발 봇"), errors = watchErrors(page);
  await open(page, root);
  await row(page, "src/many.ts").click();
  await expect(count(page)).toHaveText("변경 15곳");
  await page.locator(`${win} .git-row[data-kind="group"]`, { hasText: "변경" }).getByRole("checkbox").click();
  await page.locator(".git-diff .git-pick").nth(1).click();
  await expect(text(page)).toHaveAttribute("placeholder", "커밋 메시지");
  expect(await text(page).evaluate((el) => el.clientHeight)).toBeGreaterThan(100);
  await tools(page).click();
  await expect(generate(page)).toBeDisabled();
  await page.getByRole("combobox", { name: "요청할 봇" }).click();
  await page.getByRole("option", { name: /개발 봇/ }).click();
  await expect(merge(page)).toBeDisabled();
  await expect(push(page)).toBeDisabled();
  const panel = page.locator(".git-ai");
  await expect(panel).toHaveAttribute("data-side", "bottom");
  await expect(page.locator(".confirm-overlay")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(tools(page)).toBeFocused();
  await fieldTools(page).click();
  await expect(page.getByRole("combobox", { name: "요청할 봇" })).toContainText("개발 봇");
  await expect(panel).toHaveAttribute("data-side", "top");
  await shot(page, "git-ai-tools");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() === "POST") await wait;
    await route.continue();
  });
  const sent = page.waitForRequest((request) => request.url().endsWith("/api/v1/chats") && request.method() === "POST");
  await generate(page).click();
  const body = (await sent).postDataJSON();
  await expect(progress(page)).toBeVisible();
  await expect(progress(page).locator("svg")).toHaveCSS("animation-name", "browser-spin");
  await shot(page, "git-ai-progress");
  release();
  expect(body.target.targetId).toBe(`native:${id}`);
  expect(JSON.parse(body.text.split("\n").at(-1)).files).toEqual([{ file: "src/many.ts", ranges: [{ from: 60, fromCount: 1, to: 60, toCount: 1 }] }]);
  await expect(text(page)).toHaveValue("계산식 변경 이유를 주석으로 설명", { timeout: 30000 });
  await expect(progress(page)).toHaveCount(0);
  await shot(page.locator(".git-side"), "git-ai-message");
  await text(page).fill("직접 쓴 글");
  await tools(page).click();
  await generate(page).click();
  await expect(page.getByLabel("생성한 커밋 메시지")).toBeVisible({ timeout: 30000 });
  await expect(page.locator(".git-write textarea")).toHaveValue("직접 쓴 글");
  await page.getByLabel("생성한 커밋 메시지").fill("검토한 메시지");
  await page.getByRole("button", { name: "커밋 메시지 바꾸기" }).click();
  await expect(text(page)).toHaveValue("검토한 메시지");
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(errors).toEqual([]);
});

test("상단에서 생성을 시작한 뒤 바깥을 누르면 진행 표시가 사라지고 늦은 답은 무시한다", async ({ page }) => {
  const { root } = sample(), id = await add(root, "개발 봇");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await wait;
    await route.fulfill({ json: { thread: { id: "test", targetId: `native:${id}`, state: "idle" },
      messages: [{ role: "user" }, { role: "assistant", state: "done", text: JSON.stringify({ message: "늦은 답" }) }] } });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, root);
  await tools(page).click();
  const sent = page.waitForRequest((req) => req.url().endsWith("/api/v1/chats") && req.method() === "POST");
  await generate(page).click();
  await sent;
  await expect(progress(page)).toBeVisible();
  await expect(progress(page).locator("svg")).toHaveCSS("animation-name", "none");
  await text(page).click();
  await expect(progress(page)).toHaveCount(0);
  await expect(page.locator(".git-ai")).toHaveCount(0);
  await text(page).fill("계속 작성한 글");
  const answered = page.waitForResponse((res) => res.url().endsWith("/api/v1/chats") && res.request().method() === "POST");
  release();
  await answered;
  await fieldTools(page).click();
  await expect(generate(page)).toBeEnabled();
  await expect(page.locator(".git-ai textarea")).toHaveCount(0);
  await expect(text(page)).toHaveValue("계속 작성한 글");
});

test("변경이 없는 창에서도 선택한 봇 검토 후 원격 커밋을 합치고 푸시하지 않는다", async ({ page }) => {
  const { root, bare } = remote(), before = git(root, "rev-parse", "HEAD").trim(), tip = git(bare, "rev-parse", "main").trim();
  await add(root, "검토 봇");
  const errors = watchErrors(page);
  await open(page, root);
  await tools(page).click();
  await expect(generate(page)).toBeDisabled();
  await merge(page).click();
  await expect(page.locator(".git-ai .git-route")).toContainText("origin/main");
  await shot(page.locator(".git-ai"), "git-ai-review");
  await page.getByRole("button", { name: "검토 후 병합" }).click();
  await expect(page.locator(".copy-toast")).toContainText("커밋 2개를 합쳤습니다", { timeout: 40000 });
  expect(git(root, "show", "-s", "--format=%P").trim()).toBe(`${before} ${tip}`);
  expect(git(root, "show", "-s", "--format=%s").trim()).toBe("Merge remote-tracking branch 'origin/main'");
  expect(git(bare, "rev-parse", "main").trim()).toBe(tip);
  await shot(page, "git-ai-merged");
  expect(errors).toEqual([]);
});

test("스마트 푸시는 원격 변경을 먼저 병합한 뒤 최종 커밋을 검토하고 확인을 기다린다", async ({ page }) => {
  const { root, bare } = remote(), errors = watchErrors(page);
  const before = git(root, "rev-parse", "HEAD").trim(), tip = () => git(bare, "rev-parse", "main").trim(), upstream = tip();
  const requests: { head: string; tip: string }[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/v1/chats") && req.method() === "POST") requests.push(JSON.parse(req.postDataJSON().text.split("\n").at(-1)));
  });
  await add(root, "검토 봇");
  await open(page, root);
  await tools(page).click();
  const panel = page.locator(".git-ai");
  await expect(push(page)).toBeEnabled();
  await shot(panel, "smart-push-tools");
  await push(page).click();
  await expect(panel.locator(".git-route")).toContainText("origin/main");
  await panel.getByRole("button", { name: "병합 및 푸시 검토" }).click();
  const confirm = panel.getByRole("button", { name: "푸시", exact: true });
  await expect(confirm).toBeEnabled({ timeout: 50000 });
  const merged = git(root, "rev-parse", "HEAD").trim();
  expect(git(root, "show", "-s", "--format=%P").trim()).toBe(`${before} ${upstream}`);
  expect(requests.map(({ head, tip }) => [head, tip])).toEqual([[before, upstream], [merged, upstream]]);
  expect(tip()).toBe(upstream);
  await expect(panel).toContainText("커밋 2개를 푸시할까요?");
  await expect(panel).toContainText(merged.slice(0, 7));
  await expect(panel).toContainText("문서 변경과 로컬 커밋을 확인했습니다.");
  await shot(panel, "smart-push-confirm");
  await confirm.click();
  await expect(page.locator(".copy-toast")).toContainText("커밋 2개를 푸시했습니다.", { timeout: 20000 });
  expect(tip()).toBe(merged);
  await shot(page, "smart-push-done");
  expect(errors).toEqual([]);
});

test("스마트 푸시는 원격이 뒤에 있으면 병합하지 않고 검토 거절과 확인 취소를 존중한다", async ({ page }) => {
  const { root, bare, save } = remote(), tip = git(bare, "rev-parse", "main").trim();
  git(root, "merge", "--no-edit", "origin/main");
  const head = git(root, "rev-parse", "HEAD").trim(), id = await add(root, "개발 봇");
  let calls = 0;
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON().text).toContain("[Relay Git] 스마트 푸시 검토");
    const reply = ++calls === 1 ? { push: false, reason: "검토가 더 필요합니다." } : { push: true, reason: "검토를 마쳤습니다." };
    await route.fulfill({ json: { thread: { id: "test", targetId: `native:${id}`, state: "idle" },
      messages: [{ role: "user" }, { role: "assistant", state: "done", text: JSON.stringify(reply) }] } });
  });
  await open(page, root);
  await tools(page).click();
  await push(page).click();
  const panel = page.locator(".git-ai"), go = panel.getByRole("button", { name: "병합 및 푸시 검토" });
  const confirm = panel.getByRole("button", { name: "푸시", exact: true });
  await go.click();
  await expect(panel.getByRole("alert")).toHaveText("검토가 더 필요합니다.");
  await expect(confirm).toHaveCount(0);
  await go.click();
  await expect(confirm).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  expect(git(root, "rev-parse", "HEAD").trim()).toBe(head);
  expect(git(bare, "rev-parse", "main").trim()).toBe(tip);
  await tools(page).click();
  await push(page).click();
  await go.click();
  await expect(confirm).toBeEnabled();
  save("other.md", "새 변경\n", "검토 뒤 추가한 커밋");
  await confirm.click();
  await expect(panel.getByRole("alert").first()).toContainText("달라졌습니다");
  expect(git(bare, "rev-parse", "main").trim()).toBe(tip);
});

test("검토를 거절하거나 대기 중에 창을 닫으면 병합하지 않는다", async ({ page }) => {
  const { root } = remote(), before = git(root, "rev-parse", "HEAD"), id = await add(root, "검토 봇");
  let calls = 0, release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (++calls === 2) await wait;
    const reply = { merge: calls === 2, reason: "충돌 위험이 있습니다." };
    await route.fulfill({ json: { thread: { id: "test", targetId: `native:${id}`, state: "idle" },
      messages: [{ role: "user" }, { role: "assistant", state: "done", text: JSON.stringify(reply) }] } });
  });
  await open(page, root);
  await tools(page).click();
  await merge(page).click();
  const go = page.getByRole("button", { name: "검토 후 병합" });
  await go.click();
  await expect(page.locator(".git-ai [role=alert]")).toHaveText("충돌 위험이 있습니다.");
  expect(git(root, "rev-parse", "HEAD")).toBe(before);
  await go.click();
  await expect.poll(() => calls).toBe(2);
  await page.locator(".git-ai").getByRole("button", { name: "닫기" }).click();
  const answered = page.waitForResponse((res) => res.url().endsWith("/api/v1/chats") && res.request().method() === "POST");
  release();
  await answered;
  await expect(page.locator(".git-ai")).toHaveCount(0);
  expect(git(root, "rev-parse", "HEAD")).toBe(before);
});

test.describe("모바일", () => {
  test.use(phone(320, 568));
  test("커밋 칸의 팝오버를 닫아도 쓰던 글과 커밋 화면이 남는다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page);
    await add(root, "개발 봇");
    await open(page, root, "/");
    await goApp(page, "Git", "git");
    await page.locator(".git-steps button").tap();
    await text(page).fill("쓰던 글");
    await fieldTools(page).tap();
    await expect(generate(page)).toBeEnabled();
    await expect(page.locator(".git-ai")).toBeInViewport({ ratio: 1 });
    await expect(merge(page)).toBeInViewport({ ratio: 1 });
    await shot(page, "git-ai-mobile-field");
    await page.locator(".git-ai").getByRole("button", { name: "닫기" }).tap();
    await expect(page.locator(".git-ai")).toHaveCount(0);
    await expect(text(page)).toHaveValue("쓰던 글");
    expect(errors).toEqual([]);
  });

  test("봇이 없으면 요청을 막고 관리 화면을 안내한다", async ({ page }) => {
    const { root } = sample(), errors = watchErrors(page);
    await open(page, root, "/");
    await goApp(page, "Git", "git");
    await tools(page).tap();
    await expect(page.getByRole("button", { name: "봇 관리 열기" })).toBeVisible();
    await expect(generate(page)).toBeDisabled();
    await expect(merge(page)).toBeDisabled();
    await expect(push(page)).toBeDisabled();
    await expect(page.locator(".git-ai")).toBeInViewport({ ratio: 1 });
    await shot(page, "git-ai-mobile");
    await page.getByRole("button", { name: "닫기", exact: true }).tap();
    await expect(page.locator(".git-ai")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
