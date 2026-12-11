import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { ready, record, useRelayServer } from "./web-helpers";

useRelayServer();

const dock = (name: string) => `.dock-item[aria-label="${name}"]`;
const win = (id: string) => `.window[data-window="${id}"]`;

async function startMockBotServer(): Promise<{ server: Server; url: string; payloads: unknown[] }> {
  const payloads: unknown[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      payloads.push(raw ? JSON.parse(raw) : null);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, id: "e2e-msg-1", reply: "설계도를 잘 받았습니다." }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/bot-hook`, payloads };
}

test("블루프린트 독립 Dock 앱: 노드 조립 → 봇 목록에서 Webhook 봇 등록 → 전달 및 간단 회신", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const mock = await startMockBotServer();

  try {
    await ready(page);

    // 테스트용 메모 1건 시드
    await page.evaluate(async () => {
      await fetch("/api/v1/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upserts: [{
            id: "note-bp-e2e",
            kind: "note",
            parentId: null,
            title: "릴리스 체크리스트",
            body: "1. 마이그레이션 검증\n2. 헬스체크 200 확인",
            position: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }],
          deletes: [],
        }),
      });
    });
    await page.reload();
    await expect(page.locator("#connection-state")).toContainText("연결됨");

    // 1. 독립 Dock 앱 '블루프린트' 열기
    await page.locator(dock("블루프린트")).click();
    const bpWin = page.locator(win("blueprint"));
    await expect(bpWin).toBeVisible();

    // 2. 새 설계도 만들기 + 제목/슬러그 입력 + 지시문 입력 + 메모 노드 추가
    await bpWin.getByRole("button", { name: "새 블루프린트 만들기" }).click();
    await expect(bpWin.locator(".bp-node")).toHaveCount(2);

    await bpWin.getByLabel("제목", { exact: true }).fill("릴리스 자동화 설계도");
    await bpWin.getByLabel("슬러그 (선택)").fill("release-flow");
    await bpWin.getByLabel("지시 내용").fill("체크리스트를 순서대로 점검해 주세요.");

    // 좌측 메모 목록에서 메모 '+' 클릭 시 선택된 노드('작업 목표') 하위로 연결되거나, 선택 해제 상태면 강제 연결 없이 독립 배치
    // 먼저 선택 해제 후 추가해 참고 컨텍스트로 강제 연결되지 않음을 확인하고, 주제 박스로 조립해 출력에 연결한다.
    await bpWin.locator(".bp-stage").click({ position: { x: 180, y: 20 } });
    await bpWin.getByRole("button", { name: "릴리스 체크리스트 노드로 추가" }).click();
    await expect(bpWin.locator(".bp-node")).toHaveCount(3);
    // 참고 컨텍스트로 자동 연결되지 않으므로 기존 지시문→출력 선 1개만 유지된다.
    await expect(bpWin.locator(".bp-edge-line")).toHaveCount(1);

    // 인스펙터의 shadcn Select('상위 연결 변경')로 출력의 필수 기준에 연결한다.
    await bpWin.getByRole("combobox", { name: "상위 연결 변경" }).click();
    await page.getByRole("option", { name: "출력 › 필수 기준" }).click();
    await expect(bpWin.locator(".bp-edge-line")).toHaveCount(2);

    // 3. 우측 '조립 · 봇 전달' 탭에서 계층 ID 트리 미리 보기 확인(본문 전체 대신 ID 참조)
    await bpWin.getByRole("tab", { name: "조립 · 봇 전달" }).click();
    await expect(bpWin.locator(".bp-preview-md")).toContainText("체크리스트를 순서대로 점검해 주세요.");
    await expect(bpWin.locator(".bp-preview-md")).toContainText("릴리스 체크리스트 (note-bp-)");
    await expect(bpWin.locator(".bp-preview-md")).toContainText("relay memo --find <ID>");
    await expect(bpWin.locator(".bp-preview-md")).not.toContainText("마이그레이션 검증");

    // 4. 전용 '봇 목록' 화면으로 전환해 Webhook 봇 등록
    await bpWin.getByRole("tab", { name: /봇 목록/ }).click();
    await expect(bpWin.getByRole("heading", { name: "연결된 봇 어댑터" })).toBeVisible();

    await bpWin.getByRole("button", { name: "Webhook 봇 추가" }).click();
    await bpWin.getByLabel("봇 이름 *").fill("E2E 테스트 봇");
    await bpWin.getByLabel("Webhook URL *").fill(mock.url);
    await bpWin.getByLabel("설명 / 역할").fill("블루프린트 자동 검증 봇");
    await bpWin.getByRole("button", { name: "Webhook 봇 등록" }).click();

    const botCard = bpWin.locator(".bp-bot-card", { hasText: "E2E 테스트 봇" });
    await expect(botCard).toBeVisible();
    await expect(botCard).toContainText("온라인");

    // 5. '이 봇으로 전달' 클릭 → 캔버스 전달 탭으로 이동 후 전달
    await botCard.getByRole("button", { name: "이 봇으로 전달" }).click();
    await expect(bpWin.getByLabel("전달할 대상 봇")).toBeVisible();
    await bpWin.getByLabel("봇에게 덧붙일 한 마디 (선택)").fill("E2E 자동 전달입니다.");
    await bpWin.getByRole("button", { name: "E2E 테스트 봇에게 전달" }).click();

    await expect(bpWin.locator(".bp-alert-ok")).toContainText("E2E 테스트 봇에게 전달했습니다");
    expect(mock.payloads).toHaveLength(1);
    const firstPayload = mock.payloads[0] as { message?: string; blueprintId?: string };
    expect(firstPayload.message).toContain("Blueprint ID: release-flow");
    expect(firstPayload.message).toContain("E2E 자동 전달입니다.");

    // 6. 간단 회신 전송 확인
    const replyInput = bpWin.locator(".bp-reply-form input").first();
    await replyInput.fill("감사합니다, 진행해 주세요.");
    await bpWin.locator(".bp-reply-form button[type='submit']").first().click();
    await expect(bpWin.locator(".bp-thread-msg[data-from='user']").first()).toContainText("감사합니다, 진행해 주세요.");
    expect(mock.payloads).toHaveLength(2);

    // 7. 캔버스 하단 글래스모피즘 대화형 전달 바: 보이는 네이티브 select 없이 shadcn Select 유리 드롭다운 + 첨부 칩 미리 보기 + 종이비행기 전송
    await expect(bpWin.locator("select:not([aria-hidden='true'])")).toHaveCount(0);
    const chatDock = bpWin.locator(".bp-chat-dock");
    await expect(chatDock).toBeVisible();
    const chatGlass = await chatDock.locator(".bp-chat-card").evaluate((el) => getComputedStyle(el).backdropFilter);
    expect(chatGlass).toContain("blur(");
    await expect(chatDock.locator(".bp-chat-attachments")).toContainText("릴리스 자동화 설계도");
    await expect(chatDock.locator(".bp-chat-attachments")).toContainText("릴리스 체크리스트");
    await chatDock.locator(".bp-attach-chip-main").click();
    await expect(chatDock.locator(".bp-chat-preview")).toContainText("릴리스 체크리스트 (note-bp-)");
    await chatDock.getByRole("button", { name: "미리 보기 닫기" }).click();
    await expect(chatDock.locator(".bp-chat-preview")).toHaveCount(0);

    // 대화창 대상 봇 선택기도 shadcn 유리 Select를 사용한다.
    await chatDock.getByRole("combobox", { name: "대화할 대상 봇" }).click();
    const botMenu = page.locator('[data-slot="select-content"]');
    await expect(botMenu).toBeVisible();
    const menuGlass = await botMenu.evaluate((el) => getComputedStyle(el).backdropFilter);
    expect(menuGlass).toContain("blur(");
    await botMenu.getByRole("option", { name: "E2E 테스트 봇" }).click();
    await expect(botMenu).toHaveCount(0);

    await chatDock.getByLabel("봇에게 보낼 메시지").fill("대화창에서 바로 전달합니다.");
    await chatDock.getByRole("button", { name: "설계도와 메시지 전송" }).click();
    await expect.poll(() => mock.payloads.length).toBe(3);
    const chatPayload = mock.payloads[2] as { message?: string };
    expect(chatPayload.message).toContain("Blueprint ID: release-flow");
    expect(chatPayload.message).toContain("대화창에서 바로 전달합니다.");
    const liveBanner = bpWin.locator(".bp-chat-live.bp-live-top");
    await expect(liveBanner).toContainText("전달됨");
    await expect(liveBanner).toContainText("E2E 테스트 봇");
    // 진행 상태 캡슐이 캔버스 상단 가운데에 떠 있는지 확인
    const livePos = await bpWin.evaluate((el) => {
      const c = el.querySelector(".bp-center")!.getBoundingClientRect();
      const l = el.querySelector(".bp-chat-live.bp-live-top")!.getBoundingClientRect();
      const d = el.querySelector(".bp-chat-dock")!.getBoundingClientRect();
      return { topOffset: Math.round(l.top - c.top), aboveDock: l.bottom < d.top };
    });
    expect(livePos.topOffset).toBeGreaterThanOrEqual(8);
    expect(livePos.topOffset).toBeLessThanOrEqual(30);
    expect(livePos.aboveDock).toBe(true);

    // 8. 봇이 Relay Inbox로 완료 Markdown 전문 결과를 회신 → 토스트 + Windows 알림 이벤트 발생 → 토스트 클릭으로 수신함 전문 열기
    const deliveryId = (chatPayload as { deliveryId?: string }).deliveryId!;
    expect(deliveryId).toBeTruthy();
    // 별도 창도 하나 띄워 둔다. 창마다 수신함을 확인하지만 Windows 알림은 바탕화면만 띄운다.
    const side = await page.context().newPage();
    const seeded = side.waitForResponse((response) => response.url().includes("/api/v1/inbox?"));
    await side.goto(new URL("/?window=chat", page.url()).href);
    await seeded;
    await side.evaluate(() => {
      const scope = window as unknown as { __osNotifs: number };
      scope.__osNotifs = 0;
      window.addEventListener("relay:os-notify", () => { scope.__osNotifs++; });
    });
    expect(chatPayload.message).toContain(`relay inbox reply ${deliveryId}`);
    await page.evaluate(async (dlvId) => {
      (window as unknown as { __osNotifs?: Array<{ id?: string; title?: string; body?: string }> }).__osNotifs = [];
      window.addEventListener("relay:os-notify", (e) => {
        const detail = (e as CustomEvent<{ id?: string; title?: string; body?: string }>).detail;
        (window as unknown as { __osNotifs: Array<{ id?: string; title?: string; body?: string }> }).__osNotifs.push(detail);
      });
      await fetch("/api/v1/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deliveryId: `relay:${dlvId}`,
          state: "finished",
          subject: "릴리스 점검 완료 보고",
          body: "## 릴리스 점검 결과\n\n- `마이그레이션 검증` 통과\n- `헬스체크 200` 정상 확인",
        }),
      });
    }, deliveryId);

    // 상단 상태 새로고침 클릭으로 완료 응답 수신 → 인앱 토스트 + Windows OS 알림 이벤트 동시 검증
    await liveBanner.getByRole("button", { name: "전달 상태 새로고침" }).click();
    const inboxToast = page.locator(".inbox-toast").first();
    await expect(inboxToast).toBeVisible();
    await expect(inboxToast).toContainText("E2E 테스트 봇");
    await expect(inboxToast).toContainText("릴리스 점검 완료 보고");
    const osNotifs = await page.evaluate(() => (window as unknown as { __osNotifs?: Array<{ title?: string; body?: string }> }).__osNotifs ?? []);
    expect(osNotifs.some((item) => item.title?.includes("E2E 테스트 봇") && item.body?.includes("릴리스 점검 완료 보고"))).toBe(true);

    // 별도 창은 토스트만 띄우고 OS 알림은 보내지 않는다. 어느 창에서든 읽고 나면 새로 알리지 않으므로 누르기 전에 본다.
    await expect(side.locator(".inbox-toast").first()).toContainText("릴리스 점검 완료 보고", { timeout: 15_000 });
    expect(await side.evaluate(() => (window as unknown as { __osNotifs: number }).__osNotifs)).toBe(0);
    await side.close();

    // 토스트를 클릭하면 수신함 탭으로 바로 이동해 봇 응답 Markdown 전문을 보여 주고, 헤더 뷰 전환 탭이 가운데에 놓인다.
    await inboxToast.locator(".inbox-toast-main").click();
    const headerCentered = await bpWin.evaluate((el) => {
      const bar = el.querySelector(".titlebar")!.getBoundingClientRect();
      const tabs = el.querySelector(".bp-mode-tabs")!.getBoundingClientRect();
      return Math.abs((tabs.left + tabs.width / 2) - (bar.left + bar.width / 2));
    });
    expect(headerCentered).toBeLessThan(8);
    const inboxList = bpWin.getByRole("listbox", { name: "수신함 메시지 목록" });
    await expect(inboxList).toContainText("릴리스 점검 완료 보고");
    const reader = bpWin.locator(".bp-inbox-reader");
    await expect(reader.locator(".bp-inbox-md h2")).toContainText("릴리스 점검 결과");
    await expect(reader.locator(".bp-inbox-md code").first()).toContainText("마이그레이션 검증");

    // 9. 주고받은 대화: 한 마디가 카드 하나이고, 지금 읽는 보고서는 되풀이하지 않고 「위에 표시된 메시지」로만 남긴다.
    const thread = reader.locator(".bp-inbox-thread");
    await expect(thread.locator(".bp-thread-msg")).toHaveCount(2);
    await expect(thread.locator(".bp-thread-msg").first()).toContainText("설계도를 잘 받았습니다.");
    const currentCard = thread.locator(".bp-thread-msg[data-current]");
    await expect(currentCard).toHaveCount(1);
    await expect(currentCard).toContainText("위에 표시된 메시지");
    await expect(currentCard.locator(".bp-thread-md")).toHaveCount(0);

    // 긴 후속 보고는 Markdown으로 그리되 접어 두고, 「전체 보기」로 펼친다.
    await page.evaluate(async (dlvId) => {
      const steps = Array.from({ length: 24 }, (_, i) => `${i + 1}. 롤백 ${i + 1}단계를 확인한다`).join("\n");
      await fetch("/api/v1/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deliveryId: `relay:${dlvId}`,
          state: "finished",
          subject: "롤백 절차 보고",
          body: `## 롤백 절차\n\n${steps}\n\n마지막으로 \`헬스체크\`를 다시 본다.`,
        }),
      });
    }, deliveryId);
    await bpWin.getByRole("button", { name: "수신함 새로 고침" }).click();
    await bpWin.getByRole("option", { name: /릴리스 점검 완료 보고/ }).click();
    await expect(thread.locator(".bp-thread-msg")).toHaveCount(3);
    const longCard = thread.locator(".bp-thread-msg", { hasText: "롤백 절차" });
    await expect(longCard.locator(".bp-thread-md h2")).toContainText("롤백 절차");
    await expect(longCard.locator(".bp-thread-md ol li")).toHaveCount(24);
    const more = longCard.getByRole("button", { name: "전체 보기" });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    const clippedHeight = await longCard.locator(".bp-thread-clip").evaluate((el) => el.getBoundingClientRect().height);
    expect(clippedHeight).toBeLessThan(260);
    await more.click();
    await expect(longCard.getByRole("button", { name: "접기" })).toHaveAttribute("aria-expanded", "true");
    const openHeight = await longCard.locator(".bp-thread-clip").evaluate((el) => el.getBoundingClientRect().height);
    expect(openHeight).toBeGreaterThan(clippedHeight + 200);

    // 내가 보낸 후속 회신은 오른쪽 말풍선으로 붙는다.
    await bpWin.getByLabel("봇에게 후속 회신 입력").fill("롤백은 3단계까지만 진행해 주세요.");
    await bpWin.getByRole("button", { name: "후속 회신 전송" }).click();
    const mine = thread.locator(".bp-thread-msg[data-from='user']");
    await expect(mine).toHaveCount(1);
    await expect(mine).toContainText("롤백은 3단계까지만 진행해 주세요.");
    await expect(mine.locator(".bp-thread-name")).toHaveText("나");
    const sides = await thread.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const bot = el.querySelector(".bp-thread-msg[data-from='bot']")!.getBoundingClientRect();
      const me = el.querySelector(".bp-thread-msg[data-from='user']")!.getBoundingClientRect();
      return { botLeft: Math.round(bot.left - box.left), meRight: Math.round(box.right - me.right), meLeft: Math.round(me.left - box.left) };
    });
    expect(sides.botLeft).toBe(0);
    expect(sides.meRight).toBe(0);
    expect(sides.meLeft).toBeGreaterThan(40);

    expect(errors).toEqual([]);
  } finally {
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
  }
});

test("메모 앱에서 우클릭으로 '블루프린트에 노드 추가'하면 블루프린트 창에 바로 연결된다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);

  await page.evaluate(async () => {
    await fetch("/api/v1/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upserts: [{
          id: "note-from-notes",
          kind: "note",
          parentId: null,
          title: "서버 아키텍처 메모",
          body: "포트 7474 로컬 웹 서버",
          position: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }],
        deletes: [],
      }),
    });
  });
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");

  await page.locator(dock("메모")).click();
  await expect(page.locator(win("notes"))).toBeVisible();
  const treeItem = page.getByRole("treeitem", { name: "서버 아키텍처 메모" });
  await expect(treeItem).toBeVisible();
  await treeItem.click({ button: "right" });
  await page.getByRole("menuitem", { name: "블루프린트에 노드 추가" }).click();

  const bpWin = page.locator(win("blueprint"));
  await expect(bpWin).toBeVisible();
  await expect(bpWin.locator(".bp-node", { hasText: "서버 아키텍처 메모" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("블루프린트: 사이드바 너비 드래그 조절, 폴더 트리 펼침·검색, 노드 인라인 입력 및 다단 체인(지시문↔메모↔중간 지시문↔메모→출력)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);

  await page.evaluate(async () => {
    const now = Date.now();
    await fetch("/api/v1/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upserts: [
          { id: "f-guide", kind: "folder", parentId: null, name: "개발 가이드", position: 0, createdAt: now, updatedAt: now },
          { id: "f-sub", kind: "folder", parentId: "f-guide", name: "하위 문서", position: 0, createdAt: now + 1, updatedAt: now + 1 },
          { id: "n-rule", kind: "note", parentId: "f-sub", title: "배포 규칙", body: "무중단 롤링 배포 필수", position: 0, createdAt: now + 2, updatedAt: now + 2 },
          { id: "n-spec", kind: "note", parentId: "f-guide", title: "API 스펙", body: "응답은 UTF-8 JSON이다", position: 1, createdAt: now + 3, updatedAt: now + 3 },
        ],
        deletes: [],
      }),
    });
  });
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");

  await page.locator(dock("블루프린트")).click();
  const bpWin = page.locator(win("blueprint"));
  await expect(bpWin).toBeVisible();
  await bpWin.getByRole("button", { name: "새 블루프린트 만들기" }).click();

  // 1. 왼쪽 사이드바 경계선을 오른쪽으로 드래그해 넓히고, 새로 고침 후에도 유지되며, 더블클릭으로 기본 폭 복귀
  const side = bpWin.locator(".bp-sidebar");
  const handle = bpWin.locator(".bp-split > .split-handle").first();
  const beforeW = (await side.boundingBox())!.width;
  const hBox = (await handle.boundingBox())!;
  await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(hBox.x + 120, hBox.y + hBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeGreaterThan(beforeW + 80);
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");
  await page.locator(dock("블루프린트")).click();
  await expect(bpWin).toBeVisible();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeGreaterThan(beforeW + 80);
  await handle.dblclick();
  await expect.poll(async () => Math.abs((await side.boundingBox())!.width - beforeW)).toBeLessThan(12);

  // 2. 폴더 트리 펼침·접기 및 검색으로 중첩된 개별 메모 찾기
  const tree = bpWin.getByRole("tree", { name: "블루프린트 메모 트리" });
  const guideRow = tree.getByRole("treeitem", { name: "개발 가이드" });
  await expect(guideRow).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: "API 스펙" })).toHaveCount(0);
  await guideRow.click();
  await expect(tree.getByRole("treeitem", { name: "API 스펙" })).toBeVisible();
  await tree.getByRole("treeitem", { name: "하위 문서" }).click();
  await expect(tree.getByRole("treeitem", { name: "배포 규칙" })).toBeVisible();

  // 검색으로 경로(개발 가이드 › 하위 문서)와 함께 찾고 검색 지우기
  const searchInput = bpWin.getByLabel("캔버스에 넣을 메모 검색");
  await searchInput.fill("무중단");
  const searchList = bpWin.getByRole("list", { name: "메모 검색 결과" });
  await expect(searchList).toContainText("배포 규칙");
  await expect(searchList).toContainText("개발 가이드 › 하위 문서");
  await bpWin.getByRole("button", { name: "검색어 지우기" }).click();
  await expect(tree).toBeVisible();

  // 3. 보드 우클릭 '빈 그룹 추가' + 그룹 계층 연결 + 메모 우클릭 '그룹에 넣기' / '블루프린트에서 삭제' 검증
  const promptNode = bpWin.locator('.bp-node[data-node-type="prompt"]').first();
  await promptNode.getByLabel("캔버스 지시 제목").fill("최초 지시문");
  await promptNode.getByLabel("캔버스 지시문").fill("트리의 메모 ID를 따라가며 작업하세요.");

  // 보드 빈 공간을 우클릭 → '빈 그룹 추가'로 최상위 그룹 'A' 생성
  await bpWin.locator(".bp-stage").click({ button: "right", position: { x: 420, y: 260 } });
  await page.getByRole("menuitem", { name: "빈 그룹 추가" }).click();
  const boxA = bpWin.locator('.bp-node[data-node-type="group"]').first();
  await expect(boxA).toBeVisible();
  await boxA.getByLabel("그룹 제목").fill("A");
  await boxA.getByLabel("그룹 설명").fill("핵심 설계 묶음");

  // 그룹 'A' 헤더 우클릭 → '출력(필수 기준)에 연결'
  await boxA.locator(".bp-node-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "출력(필수 기준)에 연결" }).click();

  // 그룹 'A'가 선택된 상태에서 'API 스펙'을 + 추가 → A 하위로 자동 연결
  await tree.getByRole("button", { name: "API 스펙 노드로 추가" }).click();
  await expect(boxA).toContainText("하위 1");

  // 그룹 'A' 우클릭 → '이 그룹에 하위 그룹 추가'로 하위 그룹 'A-2' 생성 (자동으로 A에 연결)
  await boxA.locator(".bp-node-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "이 그룹에 하위 그룹 추가" }).click();
  const boxA2 = bpWin.locator('.bp-node[data-node-type="group"]').nth(1);
  await boxA2.getByLabel("그룹 제목").fill("A-2");
  await tree.getByRole("button", { name: "배포 규칙 노드로 추가" }).click();
  await expect(boxA).toContainText("하위 2");
  await expect(boxA2).toContainText("하위 1");

  // 독립 메모 1건 추가 → 메모 박스 우클릭 → '블루프린트에서 삭제'로 보드에서만 삭제되고 원본 메모는 유지되는지 확인
  await bpWin.locator(".bp-stage").click({ position: { x: 180, y: 20 } });
  await tree.getByRole("button", { name: "API 스펙 노드로 추가" }).click();
  const noteNodes = bpWin.locator('.bp-node[data-node-type="note"]');
  await expect(noteNodes).toHaveCount(3);
  await noteNodes.nth(2).locator(".bp-node-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "블루프린트에서 삭제" }).click();
  await expect(noteNodes).toHaveCount(2);
  // 원본 메모는 좌측 Relay 메모 트리에 그대로 남아 있어야 한다.
  await expect(tree.getByRole("treeitem", { name: "API 스펙" })).toBeVisible();

  // 메모 노드에 인라인 추가 메모 입력
  await noteNodes.nth(0).getByLabel("캔버스 추가 메모").fill("기준 스펙");

  // 조립 미리 보기에서 계층형 ID 트리(A / └ API 스펙 (n-spec) — 기준 스펙 / └ A-2 /  └ 배포 규칙 (n-rule)) 확인 (본문 미포함)
  await bpWin.getByRole("tab", { name: "조립 · 봇 전달" }).click();
  const preview = bpWin.locator(".bp-preview-md");
  await expect(preview).toContainText("트리의 메모 ID를 따라가며 작업하세요.");
  await expect(preview).toContainText("A — 핵심 설계 묶음");
  await expect(preview).toContainText(" └ API 스펙 (n-spec) — 기준 스펙");
  await expect(preview).toContainText(" └ A-2");
  await expect(preview).toContainText("  └ 배포 규칙 (n-rule)");
  await expect(preview).not.toContainText("응답은 UTF-8 JSON이다");
  await expect(preview).not.toContainText("무중단 롤링 배포 필수");
  expect(errors).toEqual([]);
});

test("블루프린트: 필수 기준·작업 세션 선택 다이얼로그, 보드 우클릭 빈 컨텍스트 작성, 글래스모피즘 일관성 검증", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  record("sess-bp-e2e-1", "결제 모듈 리팩터링 세션", "openai", "codex", "결제 승인 API 트랜잭션 정리 완료");

  await ready(page);
  await page.evaluate(async () => {
    const now = Date.now();
    await fetch("/api/v1/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upserts: [
          { id: "n-must-1", kind: "note", parentId: null, title: "보안 필수 기준", body: "모든 엔드포인트에 인증 필요", position: 0, createdAt: now, updatedAt: now },
        ],
        deletes: [],
      }),
    });
  });
  await page.reload();
  await expect(page.locator("#connection-state")).toContainText("연결됨");

  await page.locator(dock("블루프린트")).click();
  const bpWin = page.locator(win("blueprint"));
  await expect(bpWin).toBeVisible();
  await bpWin.getByRole("button", { name: "새 블루프린트 만들기" }).click();

  // 1. 글래스모피즘 디자인 일관성 + 좌측 플로팅 1열 노드 팔레트 배치 + 설계도 더블클릭 이름 변경 검증
  const glass = await bpWin.evaluate((el) => {
    const bodyBg = getComputedStyle(el.querySelector(".bp-window-body")!).backgroundColor;
    const sideStyle = getComputedStyle(el.querySelector(".bp-sidebar")!);
    const inspStyle = getComputedStyle(el.querySelector(".bp-inspector")!);
    const centerRect = el.querySelector(".bp-center")!.getBoundingClientRect();
    const palette = el.querySelector(".bp-center > .bp-floating-palette")!;
    const paletteRect = palette.getBoundingClientRect();
    const btns = Array.from(palette.querySelectorAll(".bp-palette-btn")).map((b) => b.getBoundingClientRect());
    const singleColumn = btns.length >= 6 && btns.every((r, idx) => Math.abs(r.left - btns[0]!.left) < 2 && (idx === 0 || r.top > btns[idx - 1]!.top));
    return {
      bodyBg,
      sideFilter: sideStyle.backdropFilter,
      sideBg: sideStyle.backgroundColor,
      inspFilter: inspStyle.backdropFilter,
      inspBg: inspStyle.backgroundColor,
      inSidebar: Boolean(el.querySelector(".bp-sidebar .bp-palette-btn")),
      paletteOffsetLeft: Math.round(paletteRect.left - centerRect.left),
      singleColumn,
    };
  });
  expect(glass.bodyBg).toBe("rgba(0, 0, 0, 0)");
  expect(glass.sideFilter).toContain("blur(");
  expect(glass.inspFilter).toContain("blur(");
  expect(glass.sideBg).toMatch(/^rgba\(/);
  expect(glass.inspBg).toMatch(/^rgba\(/);
  expect(glass.inSidebar).toBe(false);
  expect(glass.paletteOffsetLeft).toBeGreaterThanOrEqual(8);
  expect(glass.paletteOffsetLeft).toBeLessThanOrEqual(24);
  expect(glass.singleColumn).toBe(true);

  // 좌측 위 설계도 목록에서 더블클릭 → 인라인 이름 변경(Enter 저장, Esc 취소)
  const bpRow = bpWin.getByRole("listbox", { name: "블루프린트 목록" }).getByRole("option").first();
  await bpRow.dblclick();
  const renameInput = bpWin.getByLabel("설계도 이름 변경");
  await expect(renameInput).toBeVisible();
  await renameInput.fill("취소할 이름");
  await renameInput.press("Escape");
  await expect(renameInput).toHaveCount(0);
  await expect(bpRow).toContainText("새 작업 설계도");

  await bpRow.dblclick();
  await expect(renameInput).toBeVisible();
  await renameInput.fill("결제 시스템 설계도");
  await renameInput.press("Enter");
  await expect(renameInput).toHaveCount(0);
  await expect(bpRow).toContainText("결제 시스템 설계도");
  await expect(bpWin.getByLabel("제목", { exact: true })).toHaveValue("결제 시스템 설계도");

  // 2. 출력 카드의 '필수 기준 선택' 버튼으로 다이얼로그 열기 → '보안 필수 기준' 선택해 연결
  await bpWin.getByRole("button", { name: "필수 기준 선택" }).click();
  const mustDialog = page.getByRole("dialog");
  await expect(mustDialog).toBeVisible();
  await mustDialog.getByRole("option", { name: /보안 필수 기준/ }).click();
  await mustDialog.getByRole("button", { name: /선택한 1건 추가/ }).click();
  await expect(mustDialog).toHaveCount(0);
  await expect(bpWin.locator('.bp-node[data-node-type="note"]', { hasText: "보안 필수 기준" })).toBeVisible();

  // 3. 상단 '작업 세션' 버튼으로 다이얼로그 열기 → 시드한 세션 선택해 연결
  await bpWin.locator(".bp-title-tools").getByRole("button", { name: "작업 세션", exact: true }).click();
  const sessDialog = page.getByRole("dialog");
  await expect(sessDialog).toBeVisible();
  await sessDialog.getByRole("option", { name: /결제 모듈 리팩터링 세션/ }).click();
  await sessDialog.getByRole("button", { name: /선택한 1건 추가/ }).click();
  await expect(sessDialog).toHaveCount(0);
  await expect(bpWin.locator('.bp-node[data-node-type="session"]', { hasText: "결제 모듈 리팩터링 세션" })).toBeVisible();

  // 4. 캔버스 빈 곳 우클릭 → '빈 컨텍스트 추가' → 인라인 제목·메모 입력 후 출력에 연결
  await bpWin.locator(".bp-stage").click({ button: "right", position: { x: 420, y: 260 } });
  await page.getByRole("menuitem", { name: "빈 컨텍스트 추가" }).click();
  const ctxNode = bpWin.locator('.bp-node[data-prompt-kind="context"]').first();
  await expect(ctxNode).toBeVisible();
  await ctxNode.getByLabel("컨텍스트 제목").fill("임시 제약 메모");
  await ctxNode.getByLabel("컨텍스트 내용").fill("외부 라이브러리 추가 없이 구현할 것");
  await ctxNode.locator(".bp-node-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "출력(참고 컨텍스트)에 연결" }).click();

  // 5. 조립 미리 보기에서 필수 기준 메모·작업 세션·직접 작성한 컨텍스트 메모가 모두 반영됐는지 확인
  await bpWin.getByRole("tab", { name: "조립 · 봇 전달" }).click();
  const preview = bpWin.locator(".bp-preview-md");
  await expect(preview).toContainText("보안 필수 기준 (n-must-1)");
  await expect(preview).toContainText("결제 모듈 리팩터링 세션");
  await expect(preview).toContainText("## 작성한 컨텍스트 메모");
  await expect(preview).toContainText("외부 라이브러리 추가 없이 구현할 것");
  expect(errors).toEqual([]);
});
