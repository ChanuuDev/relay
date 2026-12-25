import { test, expect, type Page } from "@playwright/test";
import { api, officeCrew, useFakeAgents } from "./chat-helpers";
import { cli, ready, record, shot } from "./web-helpers";
import { buildingOf } from "../src/web/lib/office/buildings";
import { cellCenter, seatNode } from "../src/web/lib/office/layout";

// 사무실은 Relay 봇이 일하는 곳이다. 봇마다 캐릭터 하나와 자기 책상이 있고, 고르면 대화방·채팅마다 하는 일이 보인다.
// 저장소는 메모리 PGlite를 쓰는 진짜 데이터 서비스이고 에이전트 CLI만 가짜다(#slow는 1분쯤 답하고, #ask는 허락을 기다린다).
useFakeAgents();

const win = (page: Page) => page.locator('.window[data-window="office"]');
const agent = (page: Page, name: string) => win(page).locator("[data-office-agent]", { hasText: name });
const desks = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("relay-office-seats:night") ?? "{}") as Record<string, string>);

/** 캔버스에서 배경색(#0b1020)과 다른 픽셀의 비율. 사무실 그림이 그려졌는지 본다. */
const painted = (page: Page) => win(page).locator(".office-canvas").evaluate((canvas: HTMLCanvasElement) => {
  const context = canvas.getContext("2d")!;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let index = 0; index < data.length; index += 16) if (Math.abs(data[index]! - 11) + Math.abs(data[index + 1]! - 16) + Math.abs(data[index + 2]! - 32) > 24) count++;
  return count / (data.length / 16);
});

test("사무실: 봇마다 캐릭터와 자기 책상이 있고, 고르면 대화방·채팅마다 하는 일이 보이며, 세션은 다루지 않는다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  // 세션 기록이 있어도 사무실에는 나오지 않는다.
  record("office-session", "예전 세션", "anthropic", "claude-code", "세션은 Sessions 앱에서 본다");
  cli(["update", "--session-id", "office-session", "--status", "working", "--summary", "작업 중"]);
  const crew = await officeCrew(page, { asking: true, off: true });

  await ready(page);
  await page.locator('.dock-item[aria-label="사무실"]').click();
  await expect(win(page).locator(".office-stage[data-ready]")).toBeVisible();
  // 봇 넷: 두 곳에서 일하는 봇, 허락을 기다리는 봇, 쉬는 봇, 꺼 둔 봇. 세션은 없다.
  await expect(win(page).locator("[data-office-agent]")).toHaveCount(4);
  await expect(agent(page, "개발 봇")).toContainText("작업 중", { timeout: 15_000 });
  await expect(agent(page, "기획 봇")).toContainText("확인 필요", { timeout: 15_000 });
  await expect(agent(page, "문서 봇")).toContainText("쉬는 중");
  await expect(agent(page, "야간 봇")).toContainText("꺼짐");
  await expect(win(page).locator("[data-office-agent]", { hasText: "예전 세션" })).toHaveCount(0);
  const legend = win(page).locator(".office-legend");
  await expect(legend).toContainText("작업 중1");
  await expect(legend).toContainText("확인 필요1");
  await expect(legend).toContainText("쉬는 중1");
  await expect(legend).toContainText("꺼짐1");
  await expect.poll(() => painted(page)).toBeGreaterThan(0.5);

  // 출근한 봇마다 이름표가 발밑에 달린다. 꺼 둔 봇은 자리에 없다.
  const names = win(page).locator(".office-name");
  await expect(names).toHaveCount(3);
  await expect(names.filter({ hasText: "개발 봇" })).toBeVisible();
  // 봇마다 작업 방의 자기 책상이 정해져 이 브라우저에 남는다(서로 다른 자리).
  const seats = await desks(page);
  expect(Object.keys(seats).sort()).toEqual([crew.lead.id, crew.dev.id, crew.doc.id, crew.off!.id].sort());
  expect(new Set(Object.values(seats)).size).toBe(4);

  // 일하는 봇은 머리 위로 어디서 일하는지 말하고(두 곳이면 한 줄로 묶어), 확인을 기다리는 봇은 따로 알린다.
  const talk = win(page).locator('.office-talk[data-kind="work"]');
  await expect(talk).toHaveCount(1);
  await expect(talk).toBeVisible({ timeout: 20_000 });
  await expect(talk).toContainText("외 1곳");
  expect(await talk.evaluate((element) => getComputedStyle(element).animationName)).toBe("office-float");
  await expect(win(page).locator('.office-talk[data-kind="ask"]')).toHaveText("확인이 필요해요");

  // 키보드로 봇에 초점을 두면 말풍선이 머리 위에 뜨고, 일하는 곳이 한 줄씩 보인다.
  await agent(page, "개발 봇").focus();
  const bubble = win(page).locator(".office-bubble");
  await expect(bubble).toBeVisible();
  await expect(bubble.locator(".office-bubble-title")).toHaveText("개발 봇");
  await expect(bubble).toContainText("Claude Code · 작업 중");
  await expect(bubble.locator(".office-bubble-lines li")).toHaveCount(2);
  await expect(bubble.locator(".office-bubble-lines")).toContainText("운영 점검");
  const stage = await win(page).locator(".office-stage").boundingBox();
  // 책상에 닿아 말풍선이 멈출 때까지 기다린다(숨쉬듯 3px 오르내리므로 그보다 크게 움직일 때만 걷는 중이다).
  let bubbleBox = await bubble.boundingBox();
  await expect.poll(async () => {
    const previous = bubbleBox;
    await page.waitForTimeout(300);
    bubbleBox = await bubble.boundingBox();
    return Math.abs(bubbleBox!.x - previous!.x) + Math.abs(bubbleBox!.y - previous!.y) < 8;
  }, { timeout: 15_000 }).toBe(true);
  expect(bubbleBox!.y).toBeGreaterThanOrEqual(stage!.y - 1);
  await shot(page, "office-bubble");

  // 고르면(Enter) 카드가 뜬다: 캐릭터는 하나지만 대화방과 채팅의 일이 따로 보이고, 대화방은 안건과 진행이 함께 나온다.
  await page.keyboard.press("Enter");
  const card = win(page).locator(".office-card");
  await expect(card).toBeVisible();
  await expect(bubble).toHaveCount(0);
  await expect(card.locator(".office-card-title")).toContainText("개발 봇");
  await expect(card).toContainText("지금 하는 일 2곳");
  const roomWork = card.locator(`.office-work[data-work="room:${crew.room.id}"]`), chatWork = card.locator(`.office-work[data-work="thread:${crew.thread.id}"]`);
  await expect(roomWork).toContainText("운영 점검");
  await expect(roomWork).toContainText("답하는 중");
  await expect(roomWork).toContainText(/#1 /, { timeout: 10_000 });
  await expect(chatWork).toContainText("채팅");
  await expect(chatWork).toContainText("로그를 정리해 줘");
  // 세션을 다루는 것은 없다: 상태 메뉴·퇴근·세션 상세가 없고 채팅과 봇 설정으로 가는 길만 있다.
  await expect(page.locator(".desktop-menu")).toHaveCount(0);
  await expect(card).not.toContainText("퇴근");
  await expect(card).not.toContainText("세션");
  await expect(card.getByRole("button", { name: "봇 설정" })).toBeVisible();
  await shot(page, "office-card");

  // 다른 봇을 고르면 카드가 바뀐다. 매니저는 일하지 않는 방도 「참여하는 대화방」으로 보인다.
  await agent(page, "기획 봇").focus();
  await page.keyboard.press("Enter");
  await expect(card.locator(".office-card-title")).toContainText("기획 봇");
  await expect(card.locator(".office-card-title")).toContainText("확인 필요");
  await expect(card.locator(`.office-work[data-work="thread:${crew.asking!.id}"]`)).toContainText("확인 필요");
  const joined = card.getByRole("region", { name: "참여하는 대화방" });
  await expect(joined.locator(".office-work")).toContainText("운영 점검");
  await expect(joined.locator(".office-work")).toContainText("매니저");
  await shot(page, "office-card-asking");
  // Esc로 닫으면 초점이 그 봇으로 돌아온다.
  await card.getByRole("button", { name: "봇 카드 닫기" }).focus();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  // 확대하면 전체 보기 단추가 켜지고, 누르면 처음 배율로 돌아온다.
  const fit = win(page).getByRole("button", { name: "전체 보기" });
  await expect(fit).toBeDisabled();
  await win(page).getByRole("button", { name: "확대" }).click();
  await expect(fit).toBeEnabled();
  await fit.click();
  await expect(fit).toBeDisabled();

  // 책상에 앉은 봇을 끌어 작업 방의 다른 빈 책상에 놓으면 그 책상이 자기 자리가 된다. 봇의 상태는 바뀌지 않는다.
  const night = buildingOf("night").layout;
  const { width, height } = night.image;
  const area = await win(page).locator(".office-stage").boundingBox();
  const fitScale = Math.min(area!.width / width, area!.height / height);
  const screen = (x: number, y: number) => ({ x: area!.x + (area!.width - width * fitScale) / 2 + x * fitScale, y: area!.y + (area!.height - height * fitScale) / 2 + y * fitScale });
  const free = night.zones.working.seats.find((seat) => seat.cell && !seat.stand && !seat.lounge && !Object.values(seats).includes(seatNode(seat.id)))!;
  const floor = cellCenter(night.grid!, free.cell![0], free.cell![1]);
  // 이름표는 발밑에 달리므로 그 위 몸통을 잡는다. 배율을 되돌린 것이 이름표에는 다음 프레임에야 따라오므로, 실제로 닿을 때까지 다시 잰다.
  const start = { x: 0, y: 0 };
  await expect(async () => {
    const tag = (await win(page).locator(`.office-name[data-name="${crew.dev.id}"]`).boundingBox())!;
    Object.assign(start, { x: tag.x + tag.width / 2, y: tag.y - 33 });
    await page.mouse.move(start.x, start.y);
    await expect(win(page).locator(".office-stage")).toHaveAttribute("data-hovering", "", { timeout: 500 });
  }).toPass();
  await page.mouse.down();
  // 잡은 손에서 발밑 바닥까지 56px(옷깃 30 + 들린 높이 26)이다.
  const target = screen(floor[0], floor[1] - 56);
  for (let step = 1; step <= 12; step++) await page.mouse.move(start.x + ((target.x - start.x) * step) / 12, start.y + ((target.y - start.y) * step) / 12);
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-dragging", "");
  await page.mouse.up();
  await expect(win(page).locator(".office-stage")).not.toHaveAttribute("data-dragging", "");
  await expect.poll(async () => (await desks(page))[crew.dev.id]).toBe(seatNode(free.id));
  await expect(agent(page, "개발 봇")).toContainText("작업 중");
  await expect(card).toHaveCount(0);

  // 꺼 둔 봇을 켜면 출근해 홀에서 쉰다.
  await api(`/api/v1/bots/native/${crew.off!.id}`, { enabled: true });
  await expect(agent(page, "야간 봇")).toContainText("쉬는 중", { timeout: 15_000 });
  await expect(legend).toContainText("꺼짐0");
  await expect(names).toHaveCount(4);

  // 카드의 줄을 누르면 그 대화방이 Messenger에서 열린다.
  await agent(page, "개발 봇").focus();
  await page.keyboard.press("Enter");
  await card.locator(`.office-work[data-work="room:${crew.room.id}"]`).click();
  await expect(page.locator('.window[data-window="messenger"]')).toBeVisible();
  await expect(page.locator(`.window[data-window="messenger"] .msgr-room[data-room="${crew.room.id}"]`)).toHaveAttribute("aria-current", "true");
  await crew.rest();
  expect(errors).toEqual([]);
});

test("사무실: 반려동물이 돌아다니고 부르면 울며, 봇이 없으면 만드는 길을 보인다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await ready(page);
  await page.locator('.dock-item[aria-label="사무실"]').click();
  await expect(win(page).locator(".office-stage[data-ready]")).toBeVisible();
  await expect(win(page).locator(".office-overlay")).toContainText("아직 봇이 없습니다");
  await expect(win(page).locator("[data-office-agent]")).toHaveCount(0);

  // 반려동물 몇 마리가 서로 다른 종으로 돌아다니고, 부르면 제자리에서 뛰며 울음소리 말풍선을 띄운다.
  const pets = win(page).locator("[data-office-pet]");
  await expect.poll(() => pets.count()).toBeGreaterThanOrEqual(3);
  const species = await pets.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-office-pet")));
  expect(new Set(species).size).toBe(species.length);
  await pets.first().focus();
  await page.keyboard.press("Enter");
  const cry = win(page).locator('.office-talk[data-kind="pet"]').filter({ visible: true }).first();
  await expect(cry).toBeVisible();
  // 부른 동물은 제자리에서 뛰므로, 울음 말풍선 바로 아래(머리)를 잡아 끌면 들려 따라오고 놓으면 내려앉는다.
  const cryBox = (await cry.boundingBox())!;
  await pets.first().blur();
  const petAt = { x: cryBox.x + cryBox.width / 2, y: cryBox.y + cryBox.height + 14 };
  await page.mouse.move(petAt.x, petAt.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) await page.mouse.move(petAt.x + step * 6, petAt.y + step * 3);
  await expect(win(page).locator(".office-stage")).toHaveAttribute("data-dragging", "");
  await page.mouse.up();
  await expect(win(page).locator(".office-stage")).not.toHaveAttribute("data-dragging", "");

  // 「Bots 열기」로 봇을 만들러 간다.
  await win(page).locator(".office-overlay").getByRole("button", { name: "Bots 열기" }).click();
  await expect(page.locator('.window[data-window="bots"]')).toBeVisible();
  expect(errors).toEqual([]);
});
