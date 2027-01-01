import { expect, test, type Locator } from "@playwright/test";
import { api, prepare, useFakeAgents } from "./chat-helpers";
import { expectTyped, shot } from "./web-helpers";

useFakeAgents();

async function submit(input: Locator, text: string) {
  await input.fill(text);
  await expectTyped(input, text);
  await input.press("Enter");
}

test("Codex 지속 모드와 플랜·검토 명령을 일반 대화와 구분한다", async ({ page }) => {
  // 모델 목록만 고정한다. 추론 강도는 실제 채팅 저장소와 실행기를 거쳐 가짜 app-server에서 되읽는다.
  await page.route("**/api/v1/bots/native/engines?engine=codex*", route => route.fulfill({ json: { schemaVersion: 1, engines: [{
    engine: "codex", base: { efforts: ["high"] }, models: [
      { id: "gpt-basic", label: "GPT Basic", efforts: ["high"] },
      { id: "gpt-pro", label: "GPT Pro", efforts: ["high", "persistent"] },
    ],
  }] } }));
  const { errors, chat, input, id } = await prepare(page, { engine: "codex", model: "gpt-basic" }, ["명령 시험"]);
  const effort = chat.locator(".chat-effort"), replies = chat.locator('.chat-msg[data-role="assistant"]');
  await expect(chat.locator(".chat-model")).toHaveText("GPT Basic");
  await input.fill("/persistant");
  await expect(chat.getByRole("option", { name: /\/persistent/ })).toBeVisible();
  await input.press("Enter");
  const picker = page.getByRole("dialog", { name: "지속 모드를 지원하는 모델" });
  await expect(picker.getByRole("button", { name: "GPT Basic" })).toHaveCount(0);
  await picker.getByRole("button", { name: "GPT Pro" }).click();
  await expect(effort).toHaveText("지속 모드");
  await expectTyped(input, "");
  await expect(replies).toHaveCount(1);
  await submit(input, "전달값 확인 #effort");
  await expect(replies.last()).toContainText("gpt-pro · persistent", { timeout: 20_000 });
  expect((await api(`/api/v1/chats/${id}`)).thread).toMatchObject({ model: "gpt-pro", effort: "persistent" });
  await submit(input, "/status");
  const status = page.getByRole("dialog", { name: "채팅 상태" });
  await expect(status).toContainText("지속 모드 (persistent)");
  await shot(status, "slash-persistent-status");
  await status.getByRole("button", { name: "닫기" }).click();
  await submit(input, "/plan 구조 확인");
  await expect(replies.last()).toContainText("작업 계획 · persistent", { timeout: 20_000 });
  await submit(input, "/review");
  await expect(replies.last()).toContainText("코드 검토가 끝났습니다.", { timeout: 20_000 });
  await shot(chat.locator(".chat-main"), "slash-codex");
  await submit(input, "/effort high");
  await expect(effort).toHaveText("높음");
  await submit(input, "/persistent 다시 확인 #effort");
  await expect(replies.last()).toContainText("다시 확인 #effort [gpt-pro · persistent]", { timeout: 20_000 });
  await submit(input, "/persistent off");
  await expect(effort).toHaveText("높음");
  await submit(input, "예시 /persistent #effort");
  await expect(replies.last()).toContainText("gpt-pro · high", { timeout: 20_000 });
  expect(errors).toEqual([]);
});

test("공통 명령은 모델 호출 없이 목록·권한·새 채팅을 열고 첫 말에 설정을 적용한다", async ({ page }) => {
  const { chat, input, id, errors } = await prepare(page, { engine: "claude" });
  await submit(input, "/help");
  const popup = chat.locator(".chat-complete");
  await expect(popup.getByRole("button", { name: /^명령/ })).toHaveAttribute("aria-pressed", "true");
  await expect(popup.getByRole("option", { name: /\/plan/ })).toBeVisible();
  await expect(popup.getByRole("option", { name: /\/pdf/ })).toHaveCount(0);
  await input.press("Escape");
  await submit(input, "/permissions");
  await expect(page.getByRole("radiogroup", { name: "봇 모드" })).toBeVisible();
  await page.keyboard.press("Escape");
  await submit(input, "/new");
  await expect(chat.locator(".chat-msg")).toHaveCount(0);
  expect((await api(`/api/v1/chats/${id}`)).messages).toHaveLength(2);
  await submit(input, "/model");
  await page.getByRole("dialog", { name: "모델 선택" }).getByRole("button", { name: "Opus Fake" }).click();
  await expectTyped(input, "");
  await submit(input, "/effort");
  await page.getByRole("dialog", { name: "추론 강도 선택" }).getByRole("button", { name: "높음 (high)", exact: true }).click();
  await expectTyped(input, "");
  await submit(input, "/plan 첫 계획 #plancheck");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("[plan/opus/high]", { timeout: 20_000 });
  expect(errors).toEqual([]);
});

for (const [engine, model] of [["claude", "opus"], ["antigravity", "gemini-fake"]] as const) {
  test(`${engine} 전용 목록과 모델·강도·플랜 실행`, async ({ page }) => {
    const { errors, chat, input } = await prepare(page, { engine });
    await input.fill("/");
    const list = chat.getByRole("listbox", { name: "스킬과 명령" });
    await expect(list.getByRole("option", { name: engine === "claude" ? /\/code-review/ : /\/grill-me/ })).toBeVisible();
    await expect(list.getByRole("option", { name: /\/persistent/ })).toHaveCount(0);
    await submit(input, "/persistant");
    await expectTyped(input, "/persistant");
    await expect(page.getByText(/지속 모드는 지원하는 GPT 모델/)).toBeVisible();
    await submit(input, `/model ${model} --reasoning=high`);
    await expect(chat.locator(".chat-effort")).toHaveText("높음");
    await expectTyped(input, "");
    await submit(input, "/plan 변경 계획 #plancheck");
    await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText(`[plan/${model}/high]`, { timeout: 20_000 });
    await shot(chat.locator(".chat-main"), `slash-${engine}`);
    expect(errors).toEqual([]);
  });
}
