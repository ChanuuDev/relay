import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { ready, useRelayServer } from "./web-helpers";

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

    // 좌측 메모 목록에서 메모 '+' 클릭 → 캔버스에 메모 노드 자동 연결
    await bpWin.getByRole("button", { name: "릴리스 체크리스트 노드로 추가" }).click();
    await expect(bpWin.locator(".bp-node")).toHaveCount(3);
    await expect(bpWin.locator(".bp-edge-line")).toHaveCount(2);

    // 3. 우측 '조립 · 봇 전달' 탭에서 실시간 컴파일 미리 보기 확인
    await bpWin.getByRole("tab", { name: "조립 · 봇 전달" }).click();
    await expect(bpWin.locator(".bp-preview-md")).toContainText("체크리스트를 순서대로 점검해 주세요.");
    await expect(bpWin.locator(".bp-preview-md")).toContainText("마이그레이션 검증");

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
    await expect(bpWin.locator(".bp-reply-thread")).toContainText("감사합니다, 진행해 주세요.");
    expect(mock.payloads).toHaveLength(2);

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

  // 3. 노드 안에서 지시문·추가 메모를 직접 입력 + 선 클릭으로 중간 지시문 끼워 넣기 + 메모↔메모 연결
  const promptNode = bpWin.locator('.bp-node[data-node-type="prompt"]').first();
  await promptNode.getByLabel("캔버스 지시 제목").fill("최초 지시문");
  await promptNode.getByLabel("캔버스 지시문").fill("1단계: API 스펙을 먼저 검토하세요.");

  // 기존 선(지시문 → 출력)을 클릭해 중간 지시문 끼워 넣기
  await bpWin.locator(".bp-edge-hit").first().click({ force: true });
  await bpWin.locator(".bp-edge-toolbar").getByRole("button", { name: "지시문" }).click();
  await expect(bpWin.locator('.bp-node[data-node-type="prompt"]')).toHaveCount(2);
  const midPrompt = bpWin.locator('.bp-node[data-node-type="prompt"]').nth(1);
  await midPrompt.getByLabel("캔버스 지시 제목").fill("중간 지시문");
  await midPrompt.getByLabel("캔버스 지시문").fill("2단계: 배포 규칙을 적용하세요.");

  // 펼쳐 둔 트리에서 개별 메모 2개 추가 → 메모 A에 인라인 추가 메모 입력 → 메모 A → 메모 B 체인 연결
  await tree.getByRole("button", { name: "API 스펙 노드로 추가" }).click();
  await tree.getByRole("button", { name: "배포 규칙 노드로 추가" }).click();
  const noteNodes = bpWin.locator('.bp-node[data-node-type="note"]');
  await expect(noteNodes).toHaveCount(2);
  await noteNodes.nth(0).getByLabel("캔버스 추가 메모").fill("기준 스펙");

  // 메모 A의 out 핀 → 메모 B의 in 핀 클릭-투-커넥트
  await noteNodes.nth(0).locator('[data-bp-pin-side="out"]').click();
  await noteNodes.nth(1).locator('[data-bp-pin-side="in"]').click();

  // 조립 미리 보기에서 최초 지시문 → 중간 지시문, 메모 2건, 추가 메모(role="기준 스펙") 모두 확인
  await bpWin.getByRole("tab", { name: "조립 · 봇 전달" }).click();
  const preview = bpWin.locator(".bp-preview-md");
  await expect(preview).toContainText("1단계: API 스펙을 먼저 검토하세요.");
  await expect(preview).toContainText("2단계: 배포 규칙을 적용하세요.");
  await expect(preview).toContainText('role="기준 스펙"');
  await expect(preview).toContainText("응답은 UTF-8 JSON이다");
  await expect(preview).toContainText("무중단 롤링 배포 필수");
  expect(errors).toEqual([]);
});
