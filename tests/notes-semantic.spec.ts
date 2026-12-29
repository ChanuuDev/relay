import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dock, graph, openGraph, settled, win } from "./graph-helpers";
import { cli, env, freePort, launch, ready, root, shot, stop, useRelayServer } from "./web-helpers";
import { appView, goApp, phone, watchErrors } from "./mobile-helpers";

// 메모 의미 검색을 화면에서 본다. 임베딩 서버는 뜻을 흉내 내는 테스트용 서버(tests/support/fake-embedder.ts)를 쓴다.
useRelayServer();

let embedder: ChildProcess | undefined;
test.afterEach(() => { embedder?.kill(); embedder = undefined; });

const old = Date.now() - 600_000;
const note = (id: string, title: string, body: string, at: number) => ({ id, kind: "note", parentId: null, title, body, position: null, createdAt: old + at, updatedAt: old + at });
const NOTES = [
  note("n-sync", "증분 동기화 설계", "# 증분 동기화 설계\n\n## 누락된 작업 재처리\n\n기기가 다시 깨어나면 밀린 변경을 다시 받아 순서대로 적용한다.", 1),
  note("n-wake", "노트북을 열면 메모가 늦게 뜬다", "sleep에서 resume한 뒤 sync가 밀린다.", 2),
  note("n-deploy", "서버 배포 절차", "이미지를 레지스트리에 올리고 컨테이너를 다시 띄운다.", 3),
  note("n-cook", "김치찌개", "두부를 넣고 끓인다.", 4),
  note("n-trip", "부산 여행", "기차와 숙소를 예약한다.", 5),
];

const bundled = path.join(root, "node_modules", "bun", "bin", process.platform === "win32" ? "bun.exe" : "bun");
const bun = existsSync(bundled) ? bundled : "bun";
const fake = path.join(root, "tests", "support", "fake-embedder.ts");

const checkpoints = Array.from({ length: 36 }, (_, at) => `### 점검 ${at + 1}\n\n회전축의 위치와 좌우 대칭을 확인합니다.`).join("\n\n");
const rotations = [
  note("n-angle", "고개 회전 점검", `${checkpoints}\n\n## 회전 간격\n\n좌우로 **10도씩** 돌려 옷깃과 머리 모양을 비교합니다.`, 1),
  note("n-camera", "카메라 위치", "카메라는 10도씩 위로 옮겨서 촬영합니다.", 2),
];

test("본문 발췌: 일치어를 강조하고 서식·Markdown에서 해당 문단으로 이동한다", async ({ page }) => {
  const errors = watchErrors(page);
  const file = { ...note("n-log", "점검.txt", `${checkpoints}\n\n장치 등록 비밀번호: 예시문구`, 30), file: { format: "text" } };
  await indexed([...rotations, file, note("n-literal", "갱신 순서", "먼저 sync를 실행합니다.", 3),
    ...Array.from({ length: 12 }, (_, i) => note(`n-related-${i}`, `변경 기록 ${i + 1}`, "밀린 작업을 재처리하고 동기화합니다.", 4 + i))]);
  await ready(page);
  await page.locator(dock("메모")).click();
  const notes = page.locator(win("notes"));
  const input = notes.locator("#notes-search");
  await input.fill("10도씩");
  const hit = notes.getByRole("list", { name: "검색 결과" }).getByRole("button", { name: /고개 회전 점검/ });
  await expect(hit.locator("mark")).toHaveText("10도씩");
  await expect(hit.locator(".notes-result-snippet")).toContainText("돌려 옷깃");
  await hit.click();
  const rich = notes.locator(".note-find-current");
  await expect(rich).toHaveText("10도씩");
  await expect(rich).toBeInViewport({ ratio: 1 });
  await expect(notes.getByLabel("찾을 말")).not.toBeFocused();
  await shot(notes, "body-search");
  await notes.getByRole("button", { name: "찾기 닫기" }).click();
  await expect(rich).toHaveCount(0);
  await notes.getByRole("button", { name: "Markdown", exact: true }).click();
  await notes.locator(".note-scroll").evaluate((element) => { element.scrollTop = 0; });
  await hit.click();
  await expect(notes.locator(".note-source-mirror mark[data-current]")).toBeInViewport({ ratio: 1 });
  await expect(notes.locator("#note-body")).toHaveValue(rotations[0]!.body);
  await input.fill("sync");
  const related = notes.getByRole("region", { name: "관련 메모" });
  await expect(related.locator(".notes-result")).toHaveCount(12);
  await expect(related.locator(".notes-result", { hasText: "갱신 순서" })).toHaveCount(0);
  await related.locator(".notes-result").first().click();
  await expect(notes.locator(".note-source-mirror mark[data-current]")).toHaveText(/밀린 작업/);
  await input.fill("장치 등록");
  const log = notes.getByRole("list", { name: "검색 결과" }).getByRole("button", { name: /점검\.txt/ });
  await expect(log).toContainText("[가림]");
  await expect(log).not.toContainText("예시문구");
  await log.click();
  await expect(notes.locator(".note-code .viewer-line").last()).toBeInViewport({ ratio: 1 });
  await expect(notes.getByLabel("파일 내용")).not.toBeFocused();
  expect(errors).toEqual([]);
});

test.describe("모바일 메모", () => {
  test.use(phone(360, 760));
  test("본문 발췌: 검색어와 일치한 문단으로 이동하고 뒤로 가면 검색어를 복원한다", async ({ page }) => {
    const errors = watchErrors(page);
    await indexed(rotations);
    await page.goto(env.url);
    await expect(page.locator(".mh")).toBeVisible();
    await goApp(page, "메모", "notes");
    const notes = appView(page, "notes");
    const input = notes.getByLabel("메모 검색");
    await input.fill("10도씩");
    const hit = notes.getByRole("button", { name: /고개 회전 점검/ });
    await expect(hit.locator("mark")).toHaveText("10도씩");
    await shot(page, "body-search-mobile");
    await hit.tap();
    await expect(notes.locator(".note-find-current")).toBeInViewport({ ratio: 1 });
    await expect(notes.getByLabel("찾을 말")).not.toBeFocused();
    await shot(page, "body-search-mobile-passage");
    await page.evaluate(() => history.back());
    await expect(input).toHaveValue("10도씩");
    expect(errors).toEqual([]);
  });
});

/** 임베딩 서버를 띄우고, 메모와 임베딩 설정을 저장소에 넣은 뒤 Relay 서버를 다시 띄운다. 색인 워커가 모든 메모를 색인할 때까지 기다린다. */
async function indexed(items = NOTES) {
  const port = await freePort();
  embedder = spawn(bun, [fake, String(port)], { cwd: root, stdio: "ignore", windowsHide: true });
  await expect.poll(async () => { try { return (await fetch(`http://127.0.0.1:${port}/calls`, { signal: AbortSignal.timeout(500) })).ok; } catch { return false; } }, { timeout: 15000 }).toBe(true);
  await stop();
  const file = path.join(env.dir, "notes.json");
  writeFileSync(file, JSON.stringify({ format: "relay-notes", schemaVersion: 1, items }));
  cli(["notes", "import", file]);
  // 자가 진단을 거쳐 설정을 저장한다(뜻을 담는 서버인지 확인한다).
  expect(cli(["embed", "setup", "--url", `http://127.0.0.1:${port}`, "--model", "fake-embed", "--dimensions", "16"])).toMatchObject({ saved: true, diagnosis: { ok: true } });
  await launch();
  // relay web이 뜨면 색인 워커가 스스로 돈다.
  await expect.poll(async () => (await (await fetch(`${env.url}/api/v1/notes/index-status`)).json() as { summary: { ready: number; total: number } }).summary, { timeout: 30000 })
    .toEqual({ total: items.length, ready: items.length, pending: 0, failed: 0 });
}

test("의미 검색: 낱말이 달라도 뜻이 가까운 메모를 검색 결과 아래에 보이고, 그래프는 뜻이 가까운 메모를 잇고 「관련 없음」으로 물릴 수 있다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await indexed();
  await ready(page);
  await page.locator(dock("메모")).click();
  const notes = page.locator(win("notes"));
  await expect(notes).toBeVisible();
  await expect(notes.locator(".notes-tree")).toContainText("증분 동기화 설계");

  // 검색: 「wake up」은 어느 메모에도 그대로 들어 있지 않다. 글자로 찾은 것은 없고, 뜻으로 찾은 메모가 아래에 뜬다.
  const search = notes.locator("#notes-search");
  await search.fill("wake up sync");
  const related = notes.getByRole("region", { name: "관련 메모" });
  await expect(related).toBeVisible();
  await expect(related.locator("h3")).toHaveText("뜻이 가까운 메모");
  await expect(related.locator(".notes-result .tree-label").first()).toHaveText(/증분 동기화 설계|노트북을 열면 메모가 늦게 뜬다/);
  const hit = related.locator(".notes-result", { hasText: "증분 동기화 설계" });
  await expect(hit.locator(".notes-result-path")).toContainText("누락된 작업 재처리");
  await expect(hit.locator(".notes-result-snippet")).toContainText("밀린 변경을 다시 받아");
  await expect(notes.locator(".notes-tree-empty")).toHaveCount(0);
  await shot(page, "semantic-search-dark");
  // 글자가 그대로 든 메모는 위(바로 뜨는 목록)에만 나오고 아래에 거듭 나오지 않는다.
  await search.fill("sync");
  await expect(notes.getByRole("list", { name: "검색 결과" }).locator(".notes-result")).toHaveText([/노트북을 열면 메모가 늦게 뜬다/]);
  await expect(related.locator(".notes-result", { hasText: "노트북을 열면" })).toHaveCount(0);
  await expect(related.locator(".notes-result", { hasText: "증분 동기화 설계" })).toBeVisible();
  // 뜻으로는 닿지 않는데 낱말로만 걸린 메모(「이미지」「올리고」)는 남기되 관련이 낮을 수 있다고 알린다.
  await search.fill("sync 이미지 올리고");
  await expect(related.locator(".notes-result", { hasText: "서버 배포 절차" }).locator(".notes-result-path")).toContainText("관련이 낮을 수 있음");
  await expect(related.locator(".notes-result", { hasText: "증분 동기화 설계" }).locator(".notes-result-path")).not.toContainText("관련이 낮을 수 있음");
  await search.fill("sync");
  // 눌러서 연다.
  await related.locator(".notes-result", { hasText: "증분 동기화 설계" }).click();
  await expect(page.getByLabel("제목", { exact: true })).toHaveValue("증분 동기화 설계");
  await expect(notes.locator(".note-find-current")).toContainText("밀린 변경을 다시 받아");
  await search.fill("");

  // 그래프: 뜻이 가까운 두 메모가 「뜻이 가까움」 선으로 이어지고, 발견 패널이 근거 절과 함께 제안한다.
  await notes.locator(".titlebar").dblclick({ position: { x: 200, y: 20 } });
  await openGraph(page);
  await notes.locator(".graph-rail-button[data-tool=insight]").click();
  const panel = notes.getByRole("complementary", { name: "발견" });
  const index = panel.getByRole("region", { name: "의미 색인" });
  await expect(index.locator("h4")).toContainText(`${NOTES.length}/${NOTES.length}`);
  await expect(index).toContainText("색인 워커 켜짐");
  const suggestion = panel.locator(".graph-suggest li", { hasText: "증분 동기화 설계" });
  await expect(suggestion).toHaveCount(1);
  await expect(suggestion).toContainText("노트북을 열면");
  await expect(suggestion.locator("p")).toContainText("낱말은 달라도 뜻이 가깝습니다");
  await expect(suggestion.locator("p")).toContainText("「누락된 작업 재처리」");
  // 고른 메모의 카드에 그 연결이 「뜻이 가까움」으로 적힌다.
  await suggestion.locator(".graph-suggest-pair button", { hasText: "증분 동기화 설계" }).click();
  const card = notes.locator(".graph-card");
  await expect(card.locator(".graph-card-links")).toContainText("뜻이 가까움");
  await expect(card.locator(".graph-card-links")).toContainText("노트북을 열면");
  await settled(page);
  // 패널 안의 단추를 누르거나 초점을 옮겨도 그래프 영역이 밀리지 않는다(바탕의 빛이 영역 밖으로 번져 있어, 스크롤을 막지 않으면 패널과 카드가 통째로 밀려 잘린다).
  expect(await page.evaluate(() => { const area = document.querySelector(".notes-graph") as HTMLElement; area.scrollTop = 40; area.scrollLeft = 40; return [area.scrollTop, area.scrollLeft]; })).toEqual([0, 0]);
  await shot(page, "semantic-graph-dark");

  // 「관련 없음」: 그 쌍을 다시 제안하지 않고 선도 걷는다. 서버에 남아 다시 열어도 그대로다.
  await suggestion.getByRole("button", { name: /관련 없음/ }).click();
  await expect(notes.locator(".graph-notice")).toContainText("이 쌍은 다시 제안하지 않습니다.");
  await expect(panel.locator(".graph-suggest li", { hasText: "증분 동기화 설계" })).toHaveCount(0);
  await expect(card.locator(".graph-card-links")).not.toContainText("뜻이 가까움");
  const left = await page.evaluate(async () => (await (await fetch("/api/v1/notes/semantic-links", { cache: "no-store" })).json() as { items: unknown[] }).items.length);
  expect(left).toBe(0);
  // 보일 연결 설정에 「뜻이 가까움」이 있다.
  await expect(graph(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test("쉬다 꺼진 임베딩 서버: 처음에는 낱말로 답하고, 서버가 뜨면 다시 치지 않아도 뜻으로 찾은 결과로 바뀐다", async ({ page }) => {
  await indexed();
  // 임베딩 서버를 끄고, 필요할 때 띄우는 명령을 설정에 적는다(쓰지 않으면 꺼지는 로컬 서버와 같은 상태).
  await stop();
  embedder!.kill(); embedder = undefined;
  const file = path.join(env.dir, "embedding.json");
  const config = JSON.parse(readFileSync(file, "utf8")) as { url: string };
  const port = Number(new URL(config.url).port);
  await expect.poll(async () => { try { return (await fetch(`http://127.0.0.1:${port}/calls`, { signal: AbortSignal.timeout(300) })).ok; } catch { return false; } }, { timeout: 10000 }).toBe(false);
  writeFileSync(file, JSON.stringify({ ...config, launch: [bun, fake, String(port)], idleMinutes: 1 }));
  await launch();
  try {
    await ready(page);
    await page.locator(dock("메모")).click();
    const notes = page.locator(win("notes"));
    await expect(notes.locator(".notes-tree")).toContainText("증분 동기화 설계");
    const asked = (response: { url(): string; request(): { postDataJSON(): unknown } }) => response.url().endsWith("/api/v1/notes/search") && (response.request().postDataJSON() as { query?: string })?.query === "wake up sync";
    const first = page.waitForResponse(asked);
    await notes.locator("#notes-search").fill("wake up sync");
    // 첫 답은 낱말 검색이다(서버는 이 질의를 받고 임베딩 서버를 띄우기 시작한다).
    expect(await (await first).json()).toMatchObject({ searchMode: "lexical_fallback", fallbackReason: "embedder_offline" });
    // 잠시 뒤 화면이 한 번 더 물어, 뜻으로 찾은 결과로 바꾼다.
    const related = notes.getByRole("region", { name: "관련 메모" });
    await expect(related.locator("h3")).toHaveText("뜻이 가까운 메모", { timeout: 15000 });
    await expect(related.locator(".notes-result", { hasText: "증분 동기화 설계" }).locator(".notes-result-snippet")).toContainText("밀린 변경을 다시 받아");
    await expect(notes.locator(".notes-related-note")).toHaveCount(0);
  } finally { await fetch(`http://127.0.0.1:${port}/exit`, { signal: AbortSignal.timeout(2000) }).catch(() => {}); }
});

test("뜻이 가까운 메모 칸은 경계를 위아래로 끌어 높이를 바꾸고, 다시 찾거나 다시 열어도 남으며, 두 번 누르면 내용에 맞춘다", async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  // 「sync」가 글자 그대로 든 메모 둘(위 목록)과, 낱말은 다르고 뜻만 가까운 메모 여섯(아래 칸).
  await indexed([
    note("l-1", "sync 점검표", "아침마다 sync 상태를 본다.", 1),
    note("l-2", "sync 로그 보는 법", "sync 로그는 날짜별로 쌓인다.", 2),
    ...Array.from({ length: 6 }, (_unused, at) => note(`r-${at + 1}`, `동기화 기록 ${at + 1}`, `밀린 갱신을 다시 받아 재처리한 ${at + 1}번째 기록이다.`, 10 + at)),
    note("n-cook", "김치찌개", "두부를 넣고 끓인다.", 30),
  ]);
  await ready(page);
  const notes = page.locator(win("notes"));
  const search = notes.locator("#notes-search");
  const results = notes.getByRole("list", { name: "검색 결과" });
  const related = notes.getByRole("region", { name: "관련 메모" });
  const handle = notes.getByRole("separator", { name: "뜻이 가까운 메모 높이 조절" });
  const footer = notes.locator(".notes-footer");
  const open = async () => {
    await page.locator(dock("메모")).click();
    await expect(notes.locator(".notes-tree")).toContainText("동기화 기록 1");
    if (await notes.getAttribute("data-maximized") === null) await notes.locator(".titlebar").dblclick({ position: { x: 200, y: 20 } });
    await expect(notes).toHaveAttribute("data-maximized", "");
    await search.fill("sync");
    await expect(related.locator(".notes-result")).toHaveCount(6);
  };
  const height = async (locator: typeof related) => Math.round((await locator.boundingBox())!.height);
  // 픽셀 반올림 차이는 1px까지 같은 높이로 본다.
  const near = (locator: typeof related, value: number) => expect.poll(async () => Math.abs((await height(locator)) - value) <= 1).toBe(true);
  const drag = async (by: number) => {
    const edge = (await handle.boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 + by, { steps: 6 });
    await page.mouse.up();
  };
  const inline = () => related.evaluate((element) => (element as HTMLElement).style.height);
  await open();

  // 끌기 전: 아래 칸은 내용만큼만 차지하고(굴릴 것이 없다) 위 목록이 남는 자리를 쓴다. 아래 칸의 끝은 바닥 줄에 닿는다.
  await expect(results.locator(".notes-result")).toHaveCount(2);
  await expect(handle).toHaveAttribute("aria-valuetext", "내용에 맞춤");
  await expect(handle).toHaveAttribute("aria-controls", "notes-related");
  expect(await inline()).toBe("");
  const fitted = await height(related);
  const scroller = related.locator(".notes-results");
  expect(await scroller.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
  const area = fitted + await height(results);
  const bottom = async () => { const box = (await related.boundingBox())!; return Math.round(box.y + box.height - (await footer.boundingBox())!.y); };
  expect(Math.abs(await bottom())).toBeLessThanOrEqual(1);
  await shot(page, "related-fit");

  // 경계를 아래로 끌면 아래 칸이 그만큼 줄고 위 목록이 늘며, 아래 칸은 제목을 둔 채 목록만 굴린다.
  await drag(160);
  await near(related, fitted - 160);
  await near(results, area - fitted + 160);
  expect(await inline()).toBe(`${fitted - 160}px`);
  await expect(handle).toHaveAttribute("aria-valuenow", String(fitted - 160));
  await expect(handle).toHaveAttribute("aria-valuetext", `${fitted - 160}px`);
  expect(await scroller.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
  await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(related.locator("h3")).toBeInViewport({ ratio: 1 });
  await expect(related.locator(".notes-result").last()).toBeInViewport({ ratio: 1 });
  await shot(page, "related-small");
  // 위로 끌면 내용보다 넓게도 늘어난다(경계가 포인터를 따라온다).
  await drag(-260);
  await near(related, fitted + 100);
  await near(results, area - fitted - 100);
  await shot(page, "related-large");

  // 다시 찾아도, 페이지를 다시 열어도 정한 높이가 남는다.
  await search.fill("");
  await expect(related).toHaveCount(0);
  await search.fill("sync");
  await near(related, fitted + 100);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await open();
  await near(related, fitted + 100);

  // 키보드: 위·아래 화살표로 24px씩, End는 위 목록이 두 줄(104px)을 지키는 데까지, Home은 제목과 한 줄(80px)까지.
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  await near(related, fitted + 124);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await near(related, fitted + 76);
  await page.keyboard.press("End");
  await near(results, 104);
  await page.keyboard.press("Home");
  await near(related, 80);
  // 끌어도 그 끝을 넘지 않는다.
  await drag(300);
  await near(related, 80);
  await drag(-2000);
  await near(results, 104);
  await expect(footer).toBeInViewport({ ratio: 1 });

  // 두 번 누르면 내용에 맞춘 높이로 돌아가고, 기억한 높이도 지운다. Enter도 같다.
  await handle.dblclick();
  await near(related, fitted);
  expect(await inline()).toBe("");
  await expect(handle).toHaveAttribute("aria-valuetext", "내용에 맞춤");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("relay-split-v1") ?? "{}")["notes-related"])).toBeUndefined();
  await drag(-40);
  await near(related, fitted + 40);
  await handle.focus();
  await page.keyboard.press("Enter");
  await near(related, fitted);

  // 글자로 찾은 결과가 없으면 경계 없이 아래 칸이 목록 자리를 다 쓴다(정한 높이와 무관하게).
  await drag(160);
  await near(related, fitted - 160);
  const found = page.waitForResponse((response) => response.url().endsWith("/api/v1/notes/search") && response.request().postData()?.includes("밀린 변경 wake") === true);
  await search.fill("밀린 변경 wake");
  await found;
  await expect(related.locator(".notes-result").first()).toBeVisible();
  await expect(results).toHaveCount(0);
  await expect(handle).toHaveCount(0);
  await near(related, area - 6);
  expect(Math.abs(await bottom())).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});
