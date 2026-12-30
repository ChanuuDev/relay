import { expect, test, type Page } from "@playwright/test";
import { api, finished, prepare, useFakeAgents } from "./chat-helpers";
import { appView, openMobile, phone, seedChat } from "./mobile-helpers";
import { cli, shot } from "./web-helpers";

useFakeAgents();

async function mobileChat(page: Page) {
  const { id, botId } = await seedChat(page, ["검토 준비"]);
  await api("/api/v1/bots/native/" + botId, { level: "full" });
  await page.addInitScript(thread => localStorage.setItem("relay-chat-v1", JSON.stringify({ expanded: [], thread })), id);
  await openMobile(page);
  return { id, chat: appView(page, "chat") };
}

for (const mobile of [false, true]) test.describe(mobile ? "모바일" : "PC", () => {
  if (mobile) test.use(phone());

  test("첨부가 한 줄을 넘으면 서브에이전트 위에서 접고 팝오버에서 뺀 항목은 전송하지 않는다", async ({ page }) => {
    const note = "의상 검토 기준";
    const noteId = cli(["memo", "write", "--path", "검토", "--title", note, "--body", "치수 대조"]).noteId;
    const { id, chat } = mobile ? await mobileChat(page) : await prepare(page, { level: "full" }, ["검토 준비"]);
    const input = chat.getByLabel("보낼 말"), bar = chat.locator(".subagent-bar");
    const row = chat.locator(".chat-composer-top"), visible = row.locator(".chat-chip:visible");
    const more = row.getByRole("button", { name: /개 더 보기/ });
    const list = page.getByRole("dialog", { name: "추가 첨부" });
    const capture = (name: string) => shot(mobile ? page : chat.locator(".chat-stage"), `attachments-${mobile ? "mobile" : "pc"}-${name}`);
    await input.fill("의상과 신발을 나누어 확인해 주세요 #agents");
    await chat.getByRole("button", { name: "보내기", exact: true }).click();
    await expect(bar).toContainText("2명 작업 중", { timeout: 25_000 });
    await input.fill("첨부한 검토 기준과 치수도 반영해 주세요.");
    await chat.getByRole("button", { name: "첨부", exact: true }).click();
    const picker = page.locator(".chat-attach");
    await picker.getByRole("menuitem", { name: /Relay 메모/ }).click();
    await picker.getByLabel("메모 찾기").fill(note);
    await picker.getByRole("option", { name: note }).click();
    await picker.getByRole("button", { name: "완료" }).click();
    await expect(visible).toHaveText([note]);
    await expect(more).toHaveCount(0);

    const upload = (names: string[]) => chat.locator('input[type="file"]').setInputFiles(names.map(name =>
      ({ name, mimeType: "text/csv", buffer: Buffer.from("길이,너비\n20,10") })));
    const files = ["신발 치수", "앞치마 패턴", "원단 색상표", "작업 목록", "소매 길이", "단추 위치", "옆머리 간격", "발목 연결부", "신발 밑창", "허리끈 길이", "수정 이력"].map(name => name + ".csv");
    await upload(files);
    await expect(more).toBeVisible();
    const count = await visible.count();
    await expect(more).toHaveText(`${files.length + 1 - count}+`);
    await capture("row");
    if (mobile) await more.tap(); else await more.click();
    await expect(list.locator(".chat-chip")).toHaveText(files.slice(count - 1));
    await expect(list.locator(".chat-chip[data-tooltip]")).toHaveCount(0);
    await capture("list");
    const removed = files.pop()!;
    await list.getByRole("button", { name: removed + " 빼기" }).click();
    await expect(more).toHaveText(`${files.length + 1 - count}+`);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(input).toContainText("첨부한 검토 기준");

    const long = Array.from({ length: 9 }, (_, i) => `신발과 의상 연결부 확인용 측정 내역 ${i + 1}.csv`);
    await upload(long);
    await expect(row.locator('[data-kind="upload"]')).toHaveCount(19);
    if (mobile) {
      await page.setViewportSize({ width: 640, height: 844 });
      await expect.poll(() => visible.count()).toBeGreaterThan(count);
      await page.setViewportSize({ width: 320, height: 640 });
      await expect.poll(() => visible.count()).toBeLessThanOrEqual(count);
    }
    await input.fill(Array.from({ length: 9 }, (_, i) => `${i + 1}. 확인해 주세요.`).join("\n"));
    await expect.poll(() => chat.locator(".chat-stage").evaluate(stage => {
      const box = (selector: string) => stage.querySelector(selector)!.getBoundingClientRect();
      const row = box(".chat-composer-top"), bar = box(".subagent-bar"), input = box(".chat-input");
      return row.top >= stage.getBoundingClientRect().top && row.bottom <= bar.top && bar.bottom <= input.top &&
        box(".chat-chip-more").right <= row.right + 1 && row.height < 45;
    })).toBe(true);
    await expect(more).toHaveText(`${20 - await visible.count()}+`);
    await bar.click();
    const dialog = page.getByRole("dialog", { name: /서브에이전트/ });
    await expect(dialog).toContainText("의상 메시");
    await dialog.getByRole("button", { name: "작업 기록 닫기" }).click();
    await chat.getByRole("button", { name: "말 더하기", exact: true }).click();
    await expect(row).toHaveCount(0);
    const { messages } = await finished(page, id);
    const sent = messages.findLast((m: { role: string }) => m.role === "user");
    expect(sent.attachments.map((a: { name: string }) => a.name)).toEqual([note, ...files, ...long]);
    expect(messages.at(-1).text).toContain(noteId);
    expect(messages.at(-1).text).not.toContain(removed);
  });
});
