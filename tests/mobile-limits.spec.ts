import { expect, test, type Page } from "@playwright/test";
import { api, finished, useFakeAgents } from "./chat-helpers";
import { appView, goApp, left, openLeft, openMobile, openRight, overflow, phone, right, seed, seedChat, watchErrors } from "./mobile-helpers";
import { env, shot } from "./web-helpers";

/* 모바일 화면의 한계: 좁은 폭, 큰 글자, 화면 키보드, 투명도 감소, 느린 기기, 빈 자료, 지워진 참조. 760/761 경계와 가로 회전은 mobile.spec.ts에,
   끊긴 연결은 mobile-install.spec.ts에, 색 여섯 쌍은 appearance.spec.ts에 있다. */

useFakeAgents();
test.use(phone());

/** 홈에서 닿는 모든 앱. */
const APPS = [["채팅", "chat"], ["블루프린트", "blueprint"], ["태스크", "tasks"], ["일정", "calendar"], ["메모", "notes"], ["세션", "sessions"], ["업무", "board"], ["잔디", "activity"], ["파일 탐색기", "files"], ["Git", "git"], ["뷰어", "viewer"], ["YouTube", "youtube"], ["명령", "command"], ["계산기", "calculator"], ["사무실", "office"], ["설정", "settings"]] as const;
const closed = (page: Page) => expect(page.locator(".m-panel[data-open]")).toHaveCount(0);
const hide = async (page: Page) => { if (await page.locator(".m-panel[data-open]").count()) await page.keyboard.press("Escape"); await closed(page); await page.waitForTimeout(260); };
const showInfo = async (page: Page) => { if ((await right(page).getAttribute("data-open")) === null) await openRight(page); };
const fontSize = (page: Page, size: number) => page.addInitScript((value) => localStorage.setItem("relay-font-size", String(value)), size);

/** 화면이나 패널 밖으로 나간 단추·칸·글. 가로로 굴리는 낮은 줄(칩·표·코드)과 캔버스 안, 줄임표로 자른 글은 뺀다.
   화면을 채우는 목록이 옆으로 구르는 것은 넘친 것이다. */
const spill = (page: Page) => page.evaluate(() => {
  const panel = document.querySelector<HTMLElement>(".m-panel[data-open]");
  const roots = panel ? [panel] : Array.from(document.querySelectorAll<HTMLElement>(".m-top, .m-app:not([hidden])"));
  const found: string[] = [];
  for (const root of Array.from(roots)) {
    const limit = root.getBoundingClientRect();
    const excused = (element: Element, control: boolean) => {
      if (element.closest(".bp-stage, .office-stage, .graph-stage, canvas, svg")) return true;
      for (let up = element.parentElement; up && up !== root; up = up.parentElement) {
        const style = getComputedStyle(up);
        if (/auto|scroll/.test(style.overflowX) && up.scrollWidth > up.clientWidth + 1 && (up.clientHeight < innerHeight * .4 || up.matches("pre, table"))) return true;
        if (!control && style.overflowX !== "visible" && style.textOverflow === "ellipsis") return true;
      }
      return false;
    };
    for (const element of Array.from(root.querySelectorAll<HTMLElement>("button, input, select, textarea, a, [role=button], [role=radio], [role=switch], [contenteditable=true], h1, h2, h3, h4, p, small, label, span"))) {
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const box = element.getBoundingClientRect(), control = !element.matches("h1, h2, h3, h4, p, small, label, span");
      if (box.width < 2 || box.height < 2 || element.closest(".sr-only, .visually-hidden")) continue;
      if ((box.right > limit.right + 1 || box.left < limit.left - 1) && !excused(element, control)) found.push(`${element.tagName.toLowerCase()}.${element.className}「${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 24)}」 ${Math.round(box.left)}~${Math.round(box.right)} / ${Math.round(limit.right)}`);
    }
  }
  return [...new Set(found)].slice(0, 6);
});

const resize = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: width < 380 ? 640 : 844 });
  // 크기를 지켜보는 코드는 모두 다음 프레임 안에 따라온다.
  await page.evaluate(() => new Promise<void>((resolve) => { let frames = 3; const next = () => { if (frames--) requestAnimationFrame(next); else resolve(); }; next(); }));
};
/** 앱마다 본문과 양쪽 패널을 열어 넘친 것을 모은다. 시간은 거의 앱과 패널을 여는 데 들므로, 폭이 여럿이면 다시 돌지 않고 연 자리마다 폭을 바꿔 가며 잰다. */
async function tour(page: Page, key: string, pictures: readonly string[], widths: readonly number[] = []) {
  const bad: string[] = [];
  const spilled = async () => { const wide = await overflow(page); return [...(wide.page > 0 || wide.body.length ? [`가로 넘침 ${wide.page} ${wide.body.join(" ")}`] : []), ...await spill(page)]; };
  const look = async (place: string, where: string) => {
    for (const width of widths.length ? widths : [0]) {
      const tag = width ? `${key}-${width}` : key;
      if (width) await resize(page, width);
      let out = await spilled();
      // 움직임이 있는 자리는 폭을 따라오는 중일 수 있다. 남아 있는 것만 넘친 것이다.
      if (out.length) { await page.waitForTimeout(300); out = await spilled(); }
      bad.push(...out.map((one) => `${tag} ${where}: ${one}`));
      if (pictures.includes(place) && (!width || width === 320 || key === "large")) await shot(page, `${tag}-${place.replace(":", "-")}`);
    }
    if (widths.length) await resize(page, widths[0]!);
  };
  for (const [name, id] of APPS) {
    await goApp(page, name, id); await page.waitForTimeout(350); await look(id, name);
    await openLeft(page); await page.waitForTimeout(300); await look(`${id}:left`, `${name} 왼쪽`); await hide(page);
    if (await page.getByRole("button", { name: "상세 열기" }).count()) { await openRight(page); await page.waitForTimeout(300); await look(`${id}:right`, `${name} 오른쪽`); await hide(page); }
  }
  return bad;
}

const LONG = "공백이없는아주긴낱말은칸안에서줄을바꾼다".repeat(6);
async function fill(page: Page) {
  await seed();
  await api("/api/v1/tasks", { deletes: [], upserts: [{ id: "t-long", title: `${LONG.slice(0, 60)} https://example.com/${"path/".repeat(12)}`, memo: LONG, project: "이름이 아주 긴 프로젝트 하나와 그 옆의 다른 이름", provider: "openai", status: "todo", board: true, notes: ["n-design", "n-rule", "n-weekly"], design: null, blueprint: null, log: [], position: 0, createdAt: Date.now(), updatedAt: Date.now() }] });
  await seedChat(page, [`${LONG} \`${"code_without_space_".repeat(8)}\``]);
}

/** 글자 크기마다 모든 앱을 한 번 돈다. 넘치기 가장 쉬운 폭에서 연다. */
async function measure(page: Page, key: string, widths: readonly number[], size: number) {
  test.setTimeout(300_000);
  const errors = watchErrors(page);
  await fill(page); if (size !== 13) await fontSize(page, size);
  await page.setViewportSize({ width: widths[0]!, height: 700 }); await openMobile(page);
  expect(await tour(page, key, ["chat", "blueprint", "tasks", "calendar", "notes", "sessions", "board", "files", "settings", "chat:left", "tasks:right", "calendar:right", "files:right", "blueprint:right"], widths)).toEqual([]);
  expect(errors).toEqual([]);
}
test("widths: 320·360·390·430px에서 모든 앱과 양쪽 패널에 가로로 넘치는 것이 없다", ({ page }) => measure(page, "widths", [320, 360, 390, 430], 13));
test("large: 가장 큰 글자(18px)로 320·390px에서도 모든 앱과 양쪽 패널에 가로로 넘치는 것이 없다", ({ page }) => measure(page, "large", [320, 390], 18));

test("composer-tone: 다크 모드 입력창은 포커스와 입력 중에도 어두운 배경을 유지한다", async ({ page }) => {
  await page.setViewportSize({ width: 493, height: 1064 });
  await page.addInitScript(() => localStorage.setItem("relay-theme", "dark"));
  await seedChat(page, ["색상 확인"]);
  await openMobile(page);
  await openLeft(page);
  await left(page).getByRole("button", { name: /색상 확인/ }).tap();
  await closed(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말");
  const tone = () => chat.locator(".chat-input").evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = getComputedStyle(el, "::before").backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  await expect(input).toBeVisible();
  await shot(page, "composer-dark");
  const initial = await tone();
  expect(Math.max(...initial.slice(0, 3))).toBeLessThan(95);
  expect(initial[3]).toBeGreaterThan(160);
  await input.tap();
  expect(await tone()).toEqual(initial);
  await input.fill("메시지 입력 중");
  expect(await tone()).toEqual(initial);
  await page.evaluate(() => { document.documentElement.classList.replace("dark", "light"); });
  expect(Math.min(...(await tone()).slice(0, 3))).toBeGreaterThan(200);
});

test("keyboard: 화면 키보드가 떠도 입력창과 보내기가 보이고, 긴 글은 입력창 안에서 구른다", async ({ page }) => {
  const errors = watchErrors(page);
  await seedChat(page, ["키보드 확인"]); await openMobile(page);
  await openLeft(page); await left(page).getByRole("button", { name: /키보드 확인/ }).tap(); await closed(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), send = chat.getByRole("button", { name: "보내기" });
  await input.tap();
  // Android는 키보드만큼 창을 줄여 준다. 주소 표시줄이 접히는 정도로는 바뀌지 않는다.
  await page.setViewportSize({ width: 390, height: 790 }); await expect(page.locator("html")).not.toHaveAttribute("data-keyboard", "");
  for (const height of [480, 330]) {
    await page.setViewportSize({ width: 390, height }); await expect(page.locator("html")).toHaveAttribute("data-keyboard", "");
    await input.fill(Array.from({ length: 24 }, (_, index) => `${index + 1}번째 줄`).join("\n"));
    await expect(send).toBeInViewport({ ratio: 1 });
    const box = (await chat.locator(".chat-composer").boundingBox())!, top = (await page.locator(".m-top").boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(top.y + top.height - 1); expect(box.y + box.height).toBeLessThanOrEqual(height);
    // 커서가 있는 마지막 줄이 도구 줄에 가리지 않는다.
    const caret = await page.evaluate(() => { const range = getSelection()!.getRangeAt(0), rect = range.getBoundingClientRect(); return rect.height ? rect.bottom : (range.startContainer as Element).getBoundingClientRect?.().bottom ?? 0; });
    expect(caret).toBeLessThanOrEqual((await send.boundingBox())!.y + 1);
    expect(await overflow(page)).toEqual({ page: 0, body: [] });
    await shot(page, `keyboard-${height}`);
  }
  await page.setViewportSize({ width: 390, height: 844 }); await expect(page.locator("html")).not.toHaveAttribute("data-keyboard", "");
  await input.fill("키보드를 닫고 보낸다"); await send.tap();
  const { items } = await api<{ items: Array<{ id: string }> }>("/api/v1/chats"); await finished(page, items[0].id);
  await expect(chat.getByText("키보드를 닫고 보낸다").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("solid: 투명도를 줄이면 흐림 없이 불투명한 면으로 바뀌고 글이 그대로 읽힌다", async ({ page }) => {
  await seed(); await seedChat(page, ["투명도 확인"]);
  for (const theme of ["dark", "light"] as const) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
    await openMobile(page); await page.evaluate((value) => localStorage.setItem("relay-theme", value), theme); await page.reload(); await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await openLeft(page); await left(page).getByRole("button", { name: /투명도 확인/ }).tap(); await closed(page);
    const blurred = () => page.evaluate(() => Array.from(document.querySelectorAll(".mobile, .mobile *")).filter((element) => element.checkVisibility() && getComputedStyle(element).backdropFilter !== "none").map((element) => element.className));
    expect(await blurred()).toEqual([]);
    const alpha = (selector: string, part?: string) => page.locator(selector).first().evaluate((element, part) => { const color = getComputedStyle(element, part).backgroundColor; return /rgba\(/.test(color) ? Number(color.split(",").at(-1)!.replace(")", "")) : /\/ ([\d.]+)\)/.test(color) ? Number(/\/ ([\d.]+)\)/.exec(color)![1]) : 1; }, part);
    expect(await alpha(".chat-input", "::before")).toBe(1);
    await openLeft(page); expect(await alpha('.m-panel[data-side="left"]')).toBe(1); expect(await blurred()).toEqual([]);
    await shot(page, `solid-${theme}-left`); await hide(page); await shot(page, `solid-${theme}`);
    // 설정의 「투명도 줄이기」로 켜도 같다.
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    expect(await alpha(".chat-input", "::before")).toBeLessThan(1);
    await page.evaluate(() => document.documentElement.setAttribute("data-solid", "")); expect(await alpha(".chat-input", "::before")).toBe(1); expect(await blurred()).toEqual([]);
    await cdp.detach();
  }
});

test("slow: 여섯 배 느린 기기에서도 패널과 앱 전환, 글 쓰기가 이어진다", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await seed(); await seedChat(page, ["느린 기기"]);
  const { items } = await api<{ items: Array<{ id: string }> }>("/api/v1/chats");
  for (let index = 0; index < 6; index += 1) { await api(`/api/v1/chats/${items[0].id}/messages`, { text: `${index}번째 말. ${LONG}` }); await finished(page, items[0].id); }
  await openMobile(page);
  const cdp = await page.context().newCDPSession(page); await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await openLeft(page); await left(page).getByRole("button", { name: /느린 기기/ }).tap(); await closed(page);
  const chat = appView(page, "chat"), input = chat.getByLabel("보낼 말"), words = "느린 기기에서 적는 말입니다.";
  await input.tap(); const from = Date.now(); await page.keyboard.type(words); await expect(input).toHaveText(words); expect(Date.now() - from).toBeLessThan(words.length * 120);
  for (const [name, id] of [["메모", "notes"], ["블루프린트", "blueprint"], ["채팅", "chat"]] as const) {
    const start = Date.now(); await goApp(page, name, id); expect(Date.now() - start, `${name} 전환`).toBeLessThan(3500);
  }
  await expect(input).toHaveText(words);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  expect(errors).toEqual([]);
});

test("empty: 자료가 하나도 없어도 모든 앱과 패널이 다음에 할 일을 보인다", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watchErrors(page);
  await openMobile(page);
  expect(await tour(page, "empty", ["chat", "blueprint", "tasks", "calendar", "notes", "sessions", "board", "viewer", "chat:left", "tasks:right"])).toEqual([]);
  for (const [name, id, text] of [["채팅", "chat", /봇/], ["블루프린트", "blueprint", /설계도|블루프린트/], ["태스크", "tasks", /태스크|Task/], ["메모", "notes", /메모/], ["세션", "sessions", /세션/], ["업무", "board", /비어 있/]] as const) {
    await goApp(page, name, id); await expect(appView(page, id)).toContainText(text);
    // 빈 화면에도 누를 것이 있거나 왼쪽 패널에 만드는 길이 있다.
    const here = await appView(page, id).getByRole("button").count(); await openLeft(page); const there = await left(page).getByRole("button", { name: /새 |만들기|추가/ }).count(); await hide(page);
    // 세션은 에이전트가 남기는 것이라 만드는 단추 대신 언제 생기는지 적는다.
    if (id === "sessions") await expect(appView(page, id)).toContainText(/에이전트가 첫 작업을 기록하면/); else expect(here + there, name).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
});

test("gone: 가리키던 메모와 태스크가 지워져도 일정·태스크·설계도가 열리고 그렇게 알린다", async ({ page }) => {
  const errors = watchErrors(page);
  await seed(); await openMobile(page);
  for (const [name, id] of [["일정", "calendar"], ["태스크", "tasks"], ["블루프린트", "blueprint"]] as const) await goApp(page, name, id);
  await api("/api/v1/notes", { upserts: [], deletes: ["n-design", "n-weekly"] }); await api("/api/v1/tasks", { upserts: [], deletes: ["t-color"] });
  await page.reload(); await expect(page.locator(".mobile")).toBeVisible();
  // 설계도: 노드와 선은 남고 찾을 수 없다고 적는다.
  await goApp(page, "블루프린트", "blueprint"); const canvas = appView(page, "blueprint");
  if (!(await canvas.locator(".bp-node").count())) { await openLeft(page); await left(page).getByRole("button", { name: /Relay Mobile/ }).first().tap(); await closed(page); }
  await expect(canvas.locator(".bp-node")).toHaveCount(5); await expect(canvas).toContainText(/찾을 수 없|지워진|없는 메모/); await shot(page, "gone-blueprint");
  // 일정의 첨부
  await goApp(page, "일정", "calendar"); await appView(page, "calendar").getByRole("button", { name: /화면 검토/ }).first().tap();
  await showInfo(page); await expect(right(page).getByText("찾을 수 없는 메모").filter({ visible: true })).toHaveCount(1); await expect(right(page).getByRole("button", { name: /화면 흐름 검토/ })).toBeEnabled(); await shot(page, "gone-calendar");
  await hide(page);
  // 태스크의 첨부와 지워진 태스크
  await goApp(page, "태스크", "tasks"); const tasks = appView(page, "tasks"); await expect(tasks.getByText("테마 색상 확인")).toHaveCount(0);
  await tasks.getByText("화면 흐름 검토").first().tap(); await showInfo(page); await expect(right(page).getByText("찾을 수 없는 메모").filter({ visible: true })).toHaveCount(1); await shot(page, "gone-tasks"); await hide(page);
  expect(await overflow(page)).toEqual({ page: 0, body: [] }); expect(errors).toEqual([]);
});

test("lost: 보던 중에 연결이 끊기면 알리고, 적던 글을 지킨 채 이어지면 다시 쓴다", async ({ page }) => {
  await seed(); await seedChat(page, ["잠깐 멈춤"]); await openMobile(page);
  await openLeft(page); await left(page).getByRole("button", { name: /잠깐 멈춤/ }).tap(); await closed(page);
  const input = appView(page, "chat").getByLabel("보낼 말"); await input.fill("끊기기 전에 적은 말");
  await page.context().setOffline(true);
  await appView(page, "chat").getByRole("button", { name: "보내기" }).tap();
  await expect(page.locator(".mobile").getByText(/서버에 연결할 수 없습니다|연결이 끊겨/).first()).toBeVisible({ timeout: 15_000 }); await shot(page, "lost");
  await expect(input).toHaveText("끊기기 전에 적은 말");
  for (const [name, id] of [["메모", "notes"], ["채팅", "chat"]] as const) await goApp(page, name, id);
  expect(await overflow(page)).toEqual({ page: 0, body: [] });
  await page.context().setOffline(false);
  await expect(page.locator(".m-offline")).toHaveCount(0, { timeout: 25_000 });
  // 못 보낸 말은 사라지지 않는다: 입력창에 남아 있거나 다시 보낼 수 있다.
  await expect(appView(page, "chat")).toContainText("끊기기 전에 적은 말");
  await page.goto(env.url); await expect(page.locator(".mobile")).toBeVisible(); await expect(right(page)).not.toHaveAttribute("data-open", "");
});
