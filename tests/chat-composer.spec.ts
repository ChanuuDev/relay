import { writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { env, expectTyped, shot } from "./web-helpers";
import { api, finished, pick, prepare, useFakeAgents } from "./chat-helpers";

// 대화 위에 떠 있는 입력부(설계 4.2절)와 1열 2행 입력창(4.3절). 봇과 저장소는 진짜이고 에이전트 CLI만 가짜다.
useFakeAgents();

/** 밝은 그림 한 장(PNG). 어두운 화면에서 입력부와의 경계가 가장 잘 드러난다. */
function brightPicture(file: string, width = 640, height = 300) {
  const row = Buffer.alloc(1 + width * 3, 0xf8), bar = Buffer.from(row);
  row[0] = 0; bar[0] = 0;
  for (let at = 0; at < 7; at += 1) bar.fill(Buffer.from([0x3b, 0x78, 0xe7]), 1 + (40 + at * 82) * 3, 1 + (92 + at * 82) * 3);
  const raw = Buffer.concat(Array.from({ length: height }, (_, y) => (y > 70 && y < height - 40 ? bar : row)));
  const crc = (data: Buffer) => { let value = ~0; for (const byte of data) { value ^= byte; for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0); } return ~value >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([size, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
  return file.replaceAll("\\", "/");
}
/** 그림·표·코드·목록이 든 긴 답을 받게 하는 말. 가짜 에이전트는 들은 말을 그대로 되돌려 준다. */
const longTalk = () => { const picture = brightPicture(path.join(env.dir, "bright.png")); return ["입력부를 다시 놓았습니다", `![밝은 그림](${picture})`,
  ...Array.from({ length: 5 }, (_, part) => `## ${part + 1}번째 정리\n\n- 대화는 헤더 아래부터 채팅 칸의 맨 아래까지 한 번에 구릅니다.\n- 입력창 양옆으로도 대화가 이어집니다.\n- \`scroll-padding\`과 끝 여백은 같은 값에서 계산합니다.\n\n| 상태 | 흐림 |\n|---|---|\n| 중간 | 있음 |\n| 끝 | 없음 |\n\n\`\`\`ts\nconst room = dock.offsetHeight + gap;\n\`\`\``),
  `![밝은 그림](${picture})`, "마지막 줄입니다. 이 줄은 입력부에 가려지지 않아야 합니다."].join("\n\n"); };

/** 답에 든 그림. 편집기가 줄 끝에 두는 빈 그림은 아니다. */
const PICTURE = "img:not(.ProseMirror-separator)";
const box = async (target: Locator) => (await target.boundingBox())!;
/** 글 파일 두 개를 첨부한다. */
async function attach(_page: Page, chat: Locator, names = ["화면 설계서.md", "측정 결과.csv"]) {
  const files = names.map((name) => { const file = path.join(env.dir, name); writeFileSync(file, "내용"); return file; });
  const before = await chat.locator(".chat-composer .chat-chip:not([data-kind=pending])").count();
  await chat.locator('input[type="file"]').setInputFiles(files);
  await expect(chat.locator(".chat-composer .chat-chip:not([data-kind=pending])")).toHaveCount(before + names.length);
}
const scrollTo = (chat: Locator, share: number) => chat.locator(".chat-scroll").evaluate((element, at) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * at; }, share);
/** 긴 답의 그림·수식까지 그려져 대화의 높이가 더 바뀌지 않을 때까지 기다린다. 그 전에 잰 자리는 저절로 어긋난다. */
const drawn = (chat: Locator) => chat.locator(".chat-scroll").evaluate(async (element) => {
  await document.fonts.ready;
  for (let height = -1, same = 0; same < 20;) { await new Promise(requestAnimationFrame); same = element.scrollHeight === height ? same + 1 : 0; height = element.scrollHeight; }
});

/** 지금 대화의 자리와 입력부의 자리. */
const stageOf = (chat: Locator) => chat.locator(".chat-stage").evaluate((stage) => {
  const scroller = stage.querySelector(".chat-scroll")!, dock = stage.querySelector(".chat-dock")!, fade = stage.querySelector<HTMLElement>(".chat-fade")!, input = stage.querySelector(".chat-input")!;
  const rect = (element: Element) => { const { top, bottom, left, right, height } = element.getBoundingClientRect(); return { top, bottom, left, right, height }; };
  return { stage: rect(stage), scroller: rect(scroller), dock: rect(dock), input: rect(input), distance: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    reach: Number(getComputedStyle(fade.firstElementChild!).opacity), hidden: getComputedStyle(fade).visibility === "hidden", rise: rect(dock).top - rect(fade).top, dockHeight: (dock as HTMLElement).offsetHeight };
});
/** 화면 위쪽에 처음 보이는 문단의 글과 자리. */
const reading = (chat: Locator) => chat.locator(".chat-scroll").evaluate((scroller) => {
  const top = scroller.getBoundingClientRect().top + 1;
  const seen = Array.from(scroller.querySelectorAll(".chat-prose > *")).find((item) => item.getBoundingClientRect().bottom > top && item.textContent?.trim())!;
  return { text: (seen.textContent ?? "").slice(0, 40), top: seen.getBoundingClientRect().top - top };
});
/** 읽던 줄이 그 자리에 있다. 소수 자리 때문에 1px은 어긋날 수 있다. */
const stayed = async (chat: Locator, before: { text: string; top: number }) => { const now = await reading(chat); expect(now.text).toBe(before.text); expect(Math.abs(now.top - before.top)).toBeLessThanOrEqual(1); };

test("대화가 입력부 뒤로 이어지고, 끝에서는 흐림이 걷혀 마지막 줄이 입력부 위에 또렷하게 보인다", async ({ page }) => {
  const { errors, chat, input } = await prepare(page, {}, [longTalk()]);
  const last = chat.locator('.chat-msg[data-role="assistant"]').last();
  await expect(last.locator(PICTURE).last()).toBeVisible();
  await drawn(chat);
  // 끝: 대화는 칸의 맨 아래까지 차지하지만 마지막 줄은 입력부에서 16px 넘게 떨어져 있고, 흐림은 꺼져 있다.
  await expect.poll(async () => (await stageOf(chat)).distance).toBeLessThan(1);
  const end = await stageOf(chat);
  expect(Math.abs(end.scroller.bottom - end.stage.bottom)).toBeLessThanOrEqual(1);
  expect(end.input.bottom).toBeLessThan(end.scroller.bottom);
  expect(end.hidden).toBe(true);
  const foot = await box(last);
  expect(end.dock.top - (foot.y + foot.height)).toBeGreaterThanOrEqual(16);
  await shot(page, "composer-end");

  // 첨부가 붙고 글이 길어져 입력부가 높아져도 끝을 보고 있었으면 끝이 그대로 보인다.
  await attach(page, chat);
  await input.fill("첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n다섯째 줄");
  await expect.poll(async () => { const now = await stageOf(chat), line = await box(last); return now.dockHeight > end.dockHeight + 60 && now.distance < 1 && now.dock.top - (line.y + line.height) >= 16; }).toBe(true);
  await shot(page, "composer-end-tall");

  // 중간: 밝은 그림이 입력부 뒤를 지나가고, 경계가 88px 위에서부터 흐려진다.
  await chat.locator(`.chat-prose ${PICTURE}`).last().evaluate((image) => { const scroller = image.closest(".chat-scroll")!; scroller.scrollTop += image.getBoundingClientRect().top - scroller.getBoundingClientRect().bottom + 300; });
  await expect.poll(async () => (await stageOf(chat)).reach).toBe(1);
  const middle = await stageOf(chat), picture = await box(chat.locator(`.chat-prose ${PICTURE}`).last());
  expect(middle.hidden).toBe(false);
  expect(Math.round(middle.rise)).toBe(88);
  expect(picture.y + picture.height).toBeGreaterThan(middle.input.top);
  await shot(page, "composer-middle");
  // 「맨 아래로」는 첨부 줄까지 포함한 입력부의 위 8~12px에 있다.
  const lift = async () => { const jump = await box(chat.locator(".chat-jump")); return Math.round(middle.dock.top - (jump.y + jump.height)); };
  await expect.poll(lift).toBeGreaterThanOrEqual(8);
  expect(await lift()).toBeLessThanOrEqual(12);
  // 입력창의 빈 바깥은 뒤의 대화가 받는다. 그 자리에서 굴려도 대화가 구른다.
  const beside = await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".chat-scroll")), { x: middle.stage.left + 5, y: middle.input.top + 20 });
  expect(beside).toBe(true);
  await page.mouse.move(middle.stage.left + 5, middle.input.top + 20);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await stageOf(chat)).distance).toBeGreaterThan(middle.distance + 100);
  // 마지막 72px에서는 남은 거리에 비례해 흐림이 약해진다.
  await chat.locator(".chat-scroll").evaluate((element) => { element.scrollTop = element.scrollHeight - element.clientHeight - 36; });
  await expect.poll(async () => (await stageOf(chat)).reach).toBeCloseTo(.5, 1);
  expect(errors).toEqual([]);
});

test("지난 말을 읽는 동안에는 첨부·여러 줄·새 답이 와도 읽던 자리가 그대로이고, 새 답은 단추로 알린다", async ({ page }) => {
  const { chat, input, id, errors } = await prepare(page, {}, [longTalk()]);
  await drawn(chat);
  await scrollTo(chat, .3);
  const down = chat.getByRole("button", { name: "맨 아래로" });
  await expect(down).toBeVisible();
  await expect(down.locator(".chat-jump-reply")).toBeHidden();
  await drawn(chat);
  const before = await reading(chat);
  expect(before.text).not.toBe("");
  await attach(page, chat);
  await stayed(chat, before);
  await input.fill("가\n나\n다\n라\n마\n바");
  await stayed(chat, before);
  await input.fill("");
  await stayed(chat, before);
  // 다른 화면에서 보낸 말의 답이 온다. 내가 이 화면에서 보낸 것이 아니어도 읽던 자리는 지키지 않고 끝으로 간다(말이 새로 오면 그 말을 본다).
  await api(`/api/v1/chats/${id}/messages`, { text: "짧은 물음" });
  await finished(page, id);
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(2);
  await expect.poll(async () => (await stageOf(chat)).distance).toBeLessThan(1);
  // 답하는 동안 위로 올려 두면 끌려 내려가지 않고 「새 답」이 뜬다.
  await api(`/api/v1/chats/${id}/messages`, { text: "한 번 더 #later" });
  // 앞 답의 「답하는 중」이 아직 남아 있을 수 있으므로, 새 말이 화면에 온 뒤의 것을 본다.
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(3);
  await expect(chat.locator('.chat-msg[data-state="working"]')).toBeVisible();
  await page.waitForTimeout(400);
  await scrollTo(chat, .2);
  const held = await reading(chat);
  await finished(page, id);
  const jump = chat.getByRole("button", { name: "새 답 보기" });
  await expect(jump).toHaveAttribute("data-tooltip", "새 답 보기");
  await expect(jump).toHaveText("");
  await expect(jump.locator(".chat-jump-reply")).toHaveCSS("opacity", "1");
  await expect(jump.locator("svg:visible")).toHaveCount(2);
  await stayed(chat, held);
  await shot(page, "composer-fresh");
  await jump.click();
  await expect.poll(async () => (await stageOf(chat)).distance).toBeLessThan(1);
  await expect(chat.locator(".chat-jump")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("가려진 링크에 초점이 가면 보이는 자리로 올라오고, 짧은 대화와 빈 대화에는 띠가 없다", async ({ page }) => {
  const { chat } = await prepare(page, {}, [`${"첫 문단\n\n".repeat(30)}[살펴볼 링크](https://example.com/guide)\n\n${"끝 문단\n\n".repeat(12)}`]);
  const link = chat.locator(".chat-prose a").first();
  // 링크가 입력창 바로 뒤에 오게 굴려 둔다.
  await link.evaluate((element) => { const scroller = element.closest(".chat-scroll")!, input = document.querySelector(".chat-input")!; scroller.scrollTop += element.getBoundingClientRect().top - input.getBoundingClientRect().top - 30; });
  await page.keyboard.press("Tab");
  await link.evaluate((element) => (element as HTMLElement).focus());
  await expect.poll(async () => { const at = await box(link), stage = await stageOf(chat); return at.y + at.height <= stage.dock.top && at.y >= stage.stage.top; }).toBe(true);
  await page.locator(".chat-sidebar .chat-new").first().click();
  await expect(chat.locator(".chat-welcome")).toBeVisible();
  const empty = await stageOf(chat);
  expect(empty.hidden).toBe(true);
  expect(empty.distance).toBeLessThan(1);
});

test("입력 본문은 늘 전체 폭이고 도구는 바닥에 머물며, 긴 글은 본문 안에서만 구른다", async ({ page }) => {
  const { chat, input } = await prepare(page, {}, [longTalk()]);
  const rows = () => chat.locator(".chat-input").evaluate((element) => {
    const rect = (item: Element) => { const { left, right, top, bottom } = item.getBoundingClientRect(); return { left, right, top, bottom }; };
    const field = element.querySelector(".chat-field")!, tools = element.querySelector(".chat-tools")!;
    return { field: rect(field), tools: rect(tools), input: rect(element), wide: field.scrollWidth - field.clientWidth, deep: field.scrollHeight - field.clientHeight, order: Array.from(element.querySelectorAll(".chat-editor, .chat-tools button, .chat-tools [role=combobox]"), (item) => item.getAttribute("aria-label") ?? "") };
  });
  const check = async () => {
    const now = await rows();
    expect(Math.abs(now.field.left - now.tools.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(now.field.right - now.tools.right)).toBeLessThanOrEqual(1);
    expect(Math.round(now.tools.top - now.field.bottom)).toBeGreaterThanOrEqual(8);
    expect(Math.round(now.tools.top - now.field.bottom)).toBeLessThanOrEqual(12);
    expect(now.wide).toBeLessThanOrEqual(0);
    return now;
  };
  // DOM 순서가 곧 탭 순서다: 본문 → 첨부 → 에이전트 → 모델 → … → 보내기.
  const short = await check();
  expect(short.order[0]).toBe("보낼 말");
  expect(short.order[1]).toBe("첨부");
  expect(short.order.at(-1)).toBe("보내기");
  await input.fill("가".repeat(1500));
  await check();
  await input.fill(`https://example.com/${"a".repeat(1500)}`);
  await check();

  // 긴 글: 아홉 줄쯤에서 멈추고 본문만 구른다. 굴려도 도구와 뒤의 대화는 움직이지 않는다.
  await input.fill(Array.from({ length: 40 }, (_, index) => `${index + 1}번째 줄`).join("\n"));
  const long = await check();
  expect(long.deep).toBeGreaterThan(300);
  expect(long.field.bottom - long.field.top).toBeLessThanOrEqual(220);
  // 캐럿이 있는 마지막 줄이 온전히 보인다.
  const tail = await input.locator("p").last().evaluate((line) => line.getBoundingClientRect().bottom);
  expect(tail).toBeLessThanOrEqual(long.field.bottom + 1);
  await scrollTo(chat, .5);
  const talk = (await stageOf(chat)).distance;
  await page.mouse.move((long.field.left + long.field.right) / 2, long.field.top + 40);
  await page.mouse.wheel(0, -4000);
  await expect.poll(() => chat.locator(".chat-field").evaluate((field) => field.scrollTop)).toBe(0);
  expect((await check()).tools).toEqual(long.tools);
  expect((await stageOf(chat)).distance).toBe(talk);
  await shot(page, "composer-long");

  // 새 채팅에서도 에이전트를 고를 수 있고, 본문의 폭은 같다.
  await page.locator(".chat-sidebar .chat-new").first().click();
  await expect(chat.locator(".chat-agent")).toHaveCount(1);
  const draft = await check();
  expect(Math.abs((draft.field.right - draft.field.left) - (short.field.right - short.field.left))).toBeLessThanOrEqual(1);
});

test("답하는 중에는 말 더하기와 멈추기가 함께 보이고, 좁으면 강도와 컨텍스트가 더보기로 옮겨 간다", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  const { chat, input, id } = await prepare(page);
  await input.fill("기다려 줘 #slow");
  await input.press("Enter");
  await expect(chat.getByRole("button", { name: "답 멈추기" })).toBeVisible();
  await expect(input).toHaveAttribute("aria-placeholder", "Add a follow-up...");
  await input.fill("이것도 함께");
  const fits = async () => {
    const at = await chat.locator(".chat-tools").evaluate((tools) => { const box = tools.getBoundingClientRect(); return Array.from(tools.querySelectorAll("button"), (item) => item.getBoundingClientRect()).filter((item) => item.width > 0).every((item) => item.left >= box.left - 1 && item.right <= box.right + 1 && item.top >= box.top - 1 && item.bottom <= box.bottom + 1); });
    return at;
  };
  for (const name of ["첨부", "말 더하기", "답 멈추기"]) await expect(chat.getByRole("button", { name })).toBeVisible();
  await expect.poll(fits).toBe(true);
  await chat.getByRole("button", { name: "답 멈추기" }).click();
  await finished(page, id);
  await page.setViewportSize({ width: 430, height: 900 });
  await expect.poll(fits).toBe(true);
  await expect(chat.locator(".chat-tools .chat-effort")).toBeHidden();
  await chat.getByRole("button", { name: "도구 더 보기" }).click();
  const card = page.getByRole("dialog", { name: "도구 더 보기" });
  await expect(card).toContainText("컨텍스트 윈도우");
  await card.getByRole("radio", { name: "높음", exact: true }).click();
  await expect(card.getByRole("radio", { name: "높음", exact: true })).toHaveAttribute("aria-checked", "true");
  await card.getByRole("button", { name: "글머리 목록" }).click();
  await expectTyped(input, "- 이것도 함께");
  await shot(page, "composer-narrow");
});

test("백틱·하이픈·번호·인용·코드 블록을 치면 서식으로 보이고, 봇에게는 적은 글이 그대로 간다", async ({ page }) => {
  const { errors, chat, input, id } = await prepare(page);
  await input.click();
  // 목록: 줄을 바꾸면 기호가 이어지고, 빈 항목에서 바꾸면 끝난다.
  await page.keyboard.type("- 첫째");
  await expect(input.locator('[data-kind="bullet"]')).toHaveCount(1);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("`npm test` 돌리기");
  await expect(input.locator(".cf-code")).toHaveText("npm test");
  await expect(input.locator(".cf-sign").first()).toBeHidden();
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("**꼭** 확인");
  await expectTyped(input, "- 첫째\n- `npm test` 돌리기\n  - **꼭** 확인");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Backspace");
  await expectTyped(input, "- 첫째\n- `npm test` 돌리기\n  - **꼭** 확인\n");
  // 코드 블록 안에서는 Enter가 줄을 바꾸고, 닫은 뒤에는 보낸다.
  await page.keyboard.type("```ts");
  await page.keyboard.press("Enter");
  await page.keyboard.type("const a = 1;");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await shot(page, "format-typing");
  // 되돌리기. 쉬지 않고 이어 친 것은 한 묶음으로 되돌려지므로 한 박자 쉰다.
  await page.waitForTimeout(700);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expectTyped(input, "");
  await page.keyboard.press("Control+z");
  const raw = "- 첫째\n- `npm test` 돌리기\n  - **꼭** 확인\n```ts\nconst a = 1;\n```";
  await expectTyped(input, raw);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  const bubble = chat.locator('.chat-msg[data-role="user"]').last().locator(".chat-bubble");
  await expect(bubble.locator('.chat-line[data-kind="bullet"]')).toHaveCount(3);
  await expect(bubble.locator("code").first()).toHaveText("npm test");
  await expect(bubble.locator("strong")).toHaveText("꼭");
  await expect(bubble.locator(".chat-code")).toHaveText("const a = 1;");
  await finished(page, id);
  expect((await api(`/api/v1/chats/${id}`)).messages.findLast((item: any) => item.role === "user").text).toBe(raw);
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("첫째");
  await shot(page, "format-sent");

  // 여러 줄을 붙여 넣으면 줄 그대로 들어가고, 고른 글에 백틱을 치면 감싼다.
  await input.click();
  await page.evaluate(() => { const data = new DataTransfer(); data.setData("text/plain", "1. 하나\r\n2. 둘\n\n> 인용"); data.setData("text/html", "<ol><li>하나</li></ol>"); document.querySelector(".chat-editor")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); });
  await expectTyped(input, "1. 하나\n2. 둘\n\n> 인용");
  await expect(input.locator('[data-kind="number"]')).toHaveCount(2);
  await expect(input.locator('[data-kind="quote"]')).toHaveCount(1);
  await input.fill("감쌀 말");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("`");
  await expectTyped(input, "`감쌀 말`");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+b");
  await expectTyped(input, "**`감쌀 말`**");
  expect(errors).toEqual([]);
});

/** 실제 선택 지점에서 삽입선 중심까지의 거리. */
async function caretError(chat: Locator) {
  return chat.locator(".chat-caret").evaluate(line => {
    const range = document.getSelection()?.getRangeAt(0).getClientRects()[0];
    if (!range || line.hasAttribute("hidden")) return Infinity;
    const box = line.getBoundingClientRect();
    return Math.max(Math.abs(box.left + box.width / 2 - range.left), Math.abs(box.top - range.top), Math.abs(box.bottom - range.bottom));
  });
}

for (const theme of ["dark", "light"]) test("채팅 입력 커서는 본문색으로 두껍게 표시되고 선택·줄바꿈·초점을 따른다 " + theme, async ({ page }) => {
  await page.addInitScript(theme => localStorage.setItem("relay-theme", theme), theme);
  if (theme === "light") await page.emulateMedia({ reducedMotion: "reduce" });
  const { chat, input, errors } = await prepare(page);
  const line = chat.locator(".chat-caret");
  await input.click();
  await expect(line).toBeVisible();
  await expect(line).toHaveCSS("background-color", await input.evaluate(el => getComputedStyle(el).color));
  expect((await box(line)).width).toBeGreaterThanOrEqual(2);
  if (theme === "light") await expect(line).toHaveCSS("animation-name", "none");
  const first = (await box(line)).y;
  await input.fill("시연 페이지를 확인해 주세요.");
  await input.press("End");
  await input.press("Shift+Enter");
  await page.keyboard.insertText("결과도 알려 주세요.");
  await expect.poll(() => caretError(chat)).toBeLessThanOrEqual(1);
  expect((await box(line)).y).toBeGreaterThan(first + 8);
  await shot(chat.locator(".chat-input"), "chat-caret-" + theme);
  const end = (await box(line)).x;
  await input.press("ArrowLeft");
  await expect.poll(() => caretError(chat)).toBeLessThanOrEqual(1);
  expect((await box(line)).x).toBeLessThan(end);
  await input.press("Shift+ArrowLeft");
  await expect(line).toBeHidden();
  await input.press("ArrowRight");
  await expect(line).toBeVisible();
  await input.fill("자동 줄바꿈도 확인합니다. ".repeat(80));
  await input.press("Control+End");
  await expect.poll(() => caretError(chat)).toBeLessThanOrEqual(1);
  await input.blur();
  await expect(line).toBeHidden();
  expect(errors).toEqual([]);
});

test("한글을 조합하는 동안의 Enter는 보내지 않고, 서식 줄에서도 조합이 끊기지 않는다", async ({ page, context }) => {
  const { chat, input, id } = await prepare(page);
  const keyboard = await context.newCDPSession(page);
  await input.click();
  await page.keyboard.type("- ");
  for (const text of ["ㅎ", "하", "한"]) await keyboard.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await expectTyped(input, "- 한");
  await expect.poll(() => caretError(chat)).toBeLessThanOrEqual(1);
  // 조합 중의 Enter는 글자를 확정할 뿐이다(브라우저는 229로 알린다).
  await input.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true })));
  await keyboard.send("Input.insertText", { text: "한" });
  for (const text of ["ㄱ", "그", "글"]) await keyboard.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await keyboard.send("Input.insertText", { text: "글" });
  await expectTyped(input, "- 한글");
  await expect.poll(() => caretError(chat)).toBeLessThanOrEqual(1);
  await expect(input.locator('[data-kind="bullet"]')).toHaveCount(1);
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(1);
  // 다 쓴 뒤의 Enter는 보낸다.
  await page.keyboard.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="user"]')).toHaveCount(2);
  await expectTyped(input, "");
  // 봇이 작업 폴더를 사용하는 동안 테스트 서버와 폴더가 정리되지 않도록 답까지 확인한다.
  const reply = (await finished(page, id)).messages.at(-1);
  expect(reply).toMatchObject({ role: "assistant", state: "done", text: expect.stringContaining("한글") });
});

test("/goal을 치면 목록에 나오고, Claude Code가 명령 블록으로 받는다", async ({ page }) => {
  const { chat, input, agent } = await prepare(page);
  await input.click();
  await page.keyboard.type("/go");
  const list = chat.getByRole("listbox", { name: "스킬과 명령" });
  await expect(list.getByRole("option", { name: /\/goal/ })).toContainText("적은 조건이 이루어질 때까지");
  await shot(page, "goal-list");
  await page.keyboard.press("Enter");
  await expectTyped(input, "/goal ");
  await expect(input.locator(".chat-token")).toHaveText("/goal");
  await page.keyboard.type("시험이 모두 통과할 때까지 고친다");
  await page.keyboard.press("Enter");
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("받은 말: /goal 시험이 모두 통과할 때까지 고친다", { timeout: 20_000 });
  // 다른 에이전트로 바꿔도 목록에 있다.
  await pick(page, agent, "Codex");
  await input.click();
  await page.keyboard.type("/goal");
  await expect(list.getByRole("option", { name: /\/goal/ })).toBeVisible();
});

for (const [engine, command, status] of [
  ["codex", "pause", "paused"], ["claude", "clear", "cleared"], ["antigravity", "stop", "stopped"],
] as const) test(`/goal ${engine} 실행 중 ${command} 명령은 해당 목표만 제어한다`, async ({ page }) => {
  const { chat, input, id, errors } = await prepare(page, { engine }, ["검토할 자료를 정리해 주세요."]);
  const objective = "검토가 끝나면 변경된 항목을 정리해 주세요. #slow";
  const send = async (text: string) => {
    await input.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter");
  };
  await send("/goal " + objective);
  const bar = chat.getByRole("group", { name: "현재 목표" });
  await expect(bar.getByRole("button", { name: /목표:/ })).toContainText(objective, { timeout: 20_000 });
  await send("/goal " + command);
  await expect(bar).toHaveCount(0);
  const detail = await finished(page, id);
  expect(detail.messages.at(-1).activity.goal).toEqual({ status, objective });
  expect(errors).toEqual([]);
});

test("/goal 자동 후속 차례의 조건을 펼치고 접은 뒤 중단한다", async ({ page }) => {
  const { chat, input, id, errors } = await prepare(page, { engine: "codex" }, ["보고서의 검토 순서를 정리해 주세요."]);
  const objective = "보고서의 수치와 합계를 대조하고 모든 표에서 같은 기준을 사용했는지 확인해 주세요.";
  await input.click(); await page.keyboard.insertText("/goal " + objective); await page.keyboard.press("Enter");
  const bar = chat.getByRole("group", { name: "현재 목표" });
  await expect(chat.locator('.chat-msg[data-role="assistant"]').last()).toContainText("다음 단계 확인 중", { timeout: 20_000 });
  const title = bar.getByRole("button", { name: /목표:/ });
  await expect(title).toContainText(objective);
  await expect(bar).not.toContainText("[현재 실행]");
  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(bar.locator("p")).toHaveText(objective);
  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "false");
  await shot(chat.locator(".chat-stage"), "goal-active");
  await bar.getByRole("button", { name: "목표 중단" }).click();
  await expect(bar).toHaveCount(0);
  const detail = await finished(page, id);
  expect(detail.messages.at(-1).activity.goal).toEqual({ status: "cleared", objective });
  await expect(chat.getByRole("button", { name: "보내기", exact: true })).toBeVisible();
  await shot(chat.locator(".chat-stage"), "goal-stopped");
  expect(errors).toEqual([]);
});

test("투명도를 줄이면 흐림 없이도 경계와 입력창이 읽기 쉽게 보인다", async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
  const { chat } = await prepare(page, {}, [longTalk()]);
  await scrollTo(chat, .5);
  await expect(chat.locator(".chat-fade > i").first()).toBeHidden();
  expect(await chat.locator(".chat-input").evaluate((element) => { const style = getComputedStyle(element, "::before"); return [style.backdropFilter, style.backgroundColor]; })).toEqual(["none", "rgb(36, 36, 38)"]);
  await shot(page, "composer-opaque");
});

test("채팅 본문과 입력창의 여백을 맞추고 투명도 줄이기를 따른다", async ({ page }) => {
  const { chat } = await prepare(page, {}, ["채팅 여백"]);
  const pane = chat.locator(".chat-main");
  const edge = await pane.evaluate((el) => parseFloat(getComputedStyle(el.querySelector(".chat-column")!).paddingLeft));
  expect(edge).toBeGreaterThanOrEqual(24);
  await expect(chat.locator(".chat-head")).toHaveCSS("padding-left", edge + "px");
  await expect(chat.locator(".chat-composer")).toHaveCSS("padding-left", edge + "px");
  await expect(pane).toHaveCSS("backdrop-filter", /blur/);
  await page.locator("html").evaluate((el) => el.setAttribute("data-solid", ""));
  await expect(pane).toHaveCSS("backdrop-filter", "none");
});

test("Page Up·Down: 긴 초안을 이동해도 채팅 칸 자체가 밀리지 않는다", async ({ page }) => {
  const { chat, input } = await prepare(page, {}, [longTalk()]);
  await input.fill(Array.from({ length: 60 }, (_, i) => "긴 초안 " + i).join("\n"));
  const pane = chat.locator(".chat-main");
  const top = (await box(pane)).y;
  for (const key of ["Control+End", "PageUp", "PageUp", "PageDown", "PageDown", "Control+Home", "PageDown"]) {
    await input.press(key);
    await drawn(chat);
    expect((await box(pane)).y).toBeCloseTo(top, 0);
  }
});
