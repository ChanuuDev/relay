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
