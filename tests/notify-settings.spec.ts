import { expect, test, type Page } from "@playwright/test";
import { api, finished, prepare, useFakeAgents } from "./chat-helpers";
import { ready } from "./web-helpers";

// 설정 → 알림 → 이 기기에서 작업 알림 받기(설계 5절). 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다.
// Windows 앱은 흉내만 낸다: 앱이 붙이는 표시를 달고, 앱에 넘기는 알림(relay:task-notices)을 모아 본다. 실제 Windows 알림은 여기서 보지 않는다.
useFakeAgents();

type Notice = { id: string; title: string; body: string };
const asWindowsApp = (page: Page) => page.addInitScript(() => {
  const mark = () => Object.assign(document.documentElement.dataset, { taskNotify: "1", desktopNotify: "1" });
  if (document.documentElement) mark(); else addEventListener("DOMContentLoaded", mark, { once: true });
  const seen: unknown[] = [];
  Object.assign(window, { relayNotices: seen });
  addEventListener("relay:task-notices", (event) => { seen.push(...(event as CustomEvent<unknown[]>).detail); });
});
const notices = (page: Page) => page.evaluate(() => (window as unknown as { relayNotices: Notice[] }).relayNotices);
const flip = (page: Page, name: string) => page.locator("#notify-settings .planner-switch", { has: page.getByRole("switch", { name }) }).click();
const openSettings = async (page: Page) => { await page.locator('.dock-item[aria-label="설정"]').click(); await expect(page.locator("#notify-settings")).toBeVisible(); };

test("브라우저 탭에서는 작업 알림을 켤 수 없고, 까닭과 실행 기록으로 가는 길을 보인다", async ({ page }) => {
  await ready(page);
  await openSettings(page);
  const group = page.locator("#notify-settings");
  await expect(group.getByRole("switch", { name: "이 기기에서 작업 알림 받기" })).toBeDisabled();
  await expect(group.getByRole("switch")).toHaveCount(1);
  await expect(group).toContainText("설치한 앱에서 켤 수 있습니다.");
  await group.getByRole("button", { name: "채팅에서 보기" }).click();
  await expect(page.locator('.window[data-window="chat"]')).toBeVisible();
});

test("Windows 앱에서 켜면 맡긴 일이 끝날 때 한 번 알리고, 끈 종류는 알리지 않으며, 설정은 다시 열어도 남는다", async ({ page }) => {
  await asWindowsApp(page);
  const { errors, id } = await prepare(page);
  await openSettings(page);
  const group = page.locator("#notify-settings"), on = group.getByRole("switch", { name: "이 기기에서 작업 알림 받기" });
  await expect(on).toBeEnabled();
  await expect(on).not.toBeChecked();
  await flip(page, "이 기기에서 작업 알림 받기");
  // 켜면 세 종류가 모두 켜져 있고 작업명 표시는 꺼져 있다.
  for (const name of ["예약 실행 시작", "작업 완료", "중단·실패"]) await expect(group.getByRole("switch", { name })).toBeChecked();
  await expect(group.getByRole("switch", { name: "작업명 표시" })).not.toBeChecked();
  // 켜기 전에 끝난 일은 알리지 않는다.
  expect(await notices(page)).toEqual([]);

  await api(`/api/v1/chats/${id}/messages`, { text: "이어서 정리해 줘" });
  await finished(page, id);
  await expect.poll(() => notices(page), { timeout: 15_000 }).toHaveLength(1);
  const [first] = await notices(page);
  expect(first!.id).toMatch(/^task:ntf_[A-Za-z0-9_-]{8,64}$/);
  expect(first!.title).toBe("작업 완료");
  // 작업명 표시를 켜지 않았으면 채팅 제목과 대화 내용이 실리지 않는다.
  expect(first!.body).toMatch(/^맡긴 작업이 끝났어요\. · /);

  // 알림을 누르면 그 값으로 갈 곳을 저장소에 다시 묻고 그 채팅을 연다.
  const asked = page.waitForResponse((response) => /\/api\/v1\/notifications\/events\/ntf_[^/]+\/open$/.test(new URL(response.url()).pathname));
  await page.evaluate((notice) => window.dispatchEvent(new CustomEvent("relay:open-notify", { detail: { id: notice } })), first!.id.slice(5));
  expect(await (await asked).json()).toMatchObject({ threadId: id, gone: false });
  await expect(page.locator('.window[data-window="chat"]')).toBeVisible();

  // 작업명 표시를 켜고 작업 완료를 끄면 다음 완료는 오지 않는다. 잇달아 눌러도 둘 다 저장된다.
  await page.locator('.dock-item[aria-label="설정"]').click();
  await flip(page, "작업명 표시");
  await flip(page, "작업 완료");
  await expect(group.getByRole("switch", { name: "작업 완료" })).not.toBeChecked();
  await api(`/api/v1/chats/${id}/messages`, { text: "한 번 더" });
  await finished(page, id);
  await page.waitForTimeout(2_500);
  expect(await notices(page)).toHaveLength(1);

  await page.reload();
  await openSettings(page);
  await expect(on).toBeChecked();
  await expect(group.getByRole("switch", { name: "작업 완료" })).not.toBeChecked();
  await expect(group.getByRole("switch", { name: "작업명 표시" })).toBeChecked();
  await flip(page, "이 기기에서 작업 알림 받기");
  await expect(group.getByRole("switch")).toHaveCount(1);
  expect(errors).toEqual([]);
});
