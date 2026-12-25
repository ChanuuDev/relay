import { expect, test, type Locator, type Page } from "@playwright/test";
import { api, useFakeAgents, useFakeGoogle } from "./chat-helpers";
import { FAKE_CLIENT } from "./fixtures/fake-google";
import { env, ready, shot } from "./web-helpers";

// 연결 계정: 설정에서 내 외부 서비스 계정을 등록하고(같은 서비스의 계정 여럿), Bots의 「계정」 탭에서 봇마다 줄 계정과 허용할 일을 정한다.
// Google은 가짜(tests/fixtures/fake-google.ts)이고 동의 화면은 곧바로 Relay의 콜백으로 돌아온다.
const google = useFakeGoogle();
useFakeAgents();

type Account = { id: string; service: string; address: string; label: string; actions: string[]; state: string };
type Grants = { grants: Array<{ accountId: string; actions: string[] }>; accounts: Account[] };
const group = (page: Page) => page.locator("#connector-settings");
const rows = (page: Page) => group(page).locator(".connector-row");
const pane = (page: Page) => page.locator('.window[data-window="bots"] .botset-pane');

/** 서비스 단추 → 이름 → 「연결 시작」. 새 창에서 동의하고 돌아온 화면을 확인한 뒤 닫는다. */
async function connect(page: Page, service: "Gmail" | "Google Drive", label: string, email: string) {
  google().login = { email };
  await group(page).getByRole("button", { name: `${service} 연결` }).click();
  await group(page).getByLabel("계정에 붙일 이름").fill(label);
  const opened = page.context().waitForEvent("page");
  await group(page).getByRole("button", { name: "연결 시작" }).click();
  const popup = await opened;
  await expect(popup.locator("body")).toContainText("계정을 연결했습니다");
  await popup.close();
  await expect(group(page).locator(".connector-notice")).toContainText(`계정(${email})을 연결했습니다`);
}
const allow = (scope: Locator, name: string) => scope.getByRole("checkbox", { name: `${name} 허용` });

test("연결 계정: 같은 서비스의 계정 둘을 연결해 봇마다 허용할 일을 정하고, 이름을 바꾸고 지우면 봇에서도 빠진다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bot = (await api("/api/v1/bots/native", { name: "메일 봇", level: "work", projectPaths: [env.dir] })).bot as { id: string };
  await ready(page);
  await page.locator('.dock-item[aria-label="설정"]').click();
  await expect(group(page)).toBeVisible();

  // OAuth 클라이언트가 없으면 연결 단추 대신 등록하는 길을 보인다.
  await expect(group(page)).toContainText("OAuth 클라이언트 없음");
  await expect(group(page)).toContainText("먼저 Google OAuth 클라이언트를 등록해 주세요");
  await expect(group(page).getByRole("button", { name: "Gmail 연결" })).toHaveCount(0);
  await group(page).getByRole("button", { name: "클라이언트 등록" }).click();
  const save = group(page).getByRole("button", { name: "저장" });
  await expect(save).toBeDisabled();
  await group(page).getByLabel("클라이언트 ID", { exact: true }).fill(FAKE_CLIENT.id);
  await group(page).getByLabel("클라이언트 보안 비밀").fill(FAKE_CLIENT.secret);
  await shot(page, "connectors-app");
  await save.click();
  await expect(group(page)).toContainText("클라이언트 …");
  // 보안 비밀은 화면으로 돌아오지 않는다.
  expect(JSON.stringify(await api("/api/v1/bots/native/connectors"))).not.toContain(FAKE_CLIENT.secret);

  // Gmail 계정 둘과 Drive 계정 하나.
  await connect(page, "Gmail", "업무", "work@example.test");
  await connect(page, "Gmail", "개인", "me@example.test");
  await connect(page, "Google Drive", "", "work@example.test");
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText("업무");
  await expect(rows(page).nth(0)).toContainText("Gmail · work@example.test · 조회·초안 작성·발송 · 준 봇 없음");
  await expect(rows(page).nth(2)).toContainText("Google Drive · 조회·올리기·고치기");
  await shot(page, "connectors-settings");

  // Bots → 봇 → 「계정」 탭: 아무것도 주지 않은 채 시작하고, 고르면 바로 저장한다.
  await page.locator('.dock-item[aria-label="Bots"]').click();
  await page.locator('.window[data-window="bots"]').getByRole("button", { name: "메일 봇 설정" }).click();
  await pane(page).getByRole("tab", { name: "계정" }).click();
  const panel = pane(page).locator("#botset-panel-connectors");
  await expect(panel.locator("h3")).toHaveText("이 봇이 쓰는 계정 0/3");
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await allow(panel, "업무 조회").check();
  await allow(panel, "업무 발송").check();
  await allow(panel, "개인 조회").check();
  await expect(panel.locator("h3")).toHaveText("이 봇이 쓰는 계정 2/3");
  // 같은 일을 허용한 계정이 둘이면 봇이 어느 계정인지 묻는다고 알린다.
  await expect(panel).toContainText("어느 계정인지 먼저 묻습니다");
  await shot(page, "connectors-bot");
  const granted = async () => {
    const data = await api<Grants>(`/api/v1/bots/native/${bot.id}/connectors`);
    return data.grants.map((grant) => `${data.accounts.find((account) => account.id === grant.accountId)?.label}:${[...grant.actions].sort().join(",")}`).sort();
  };
  await expect.poll(granted).toEqual(["개인:read", "업무:read,send"]);
  // 켠 것을 끄면 그 일만 빠진다.
  await allow(panel, "업무 발송").uncheck();
  await expect.poll(granted).toEqual(["개인:read", "업무:read"]);

  // 「연결 계정 관리」로 설정의 그 자리로 간다. 이름을 바꾸면 봇 화면도 따라온다.
  await pane(page).getByRole("button", { name: "연결 계정 관리" }).click();
  await expect(rows(page).nth(0)).toContainText("봇 1개가 씀");
  await group(page).getByRole("button", { name: "개인 이름 바꾸기" }).click();
  await group(page).getByLabel("계정 이름").fill("사적");
  await group(page).getByLabel("계정 이름").press("Enter");
  await expect(rows(page).nth(1).locator("strong")).toHaveText("사적");
  await expect(allow(panel, "사적 조회")).toBeChecked();

  // 지우면 한 번 묻고, 그 계정을 받은 봇에서도 빠진다.
  await group(page).getByRole("button", { name: "업무 지우기" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("이 계정을 받은 봇 1개에서도 빠집니다");
  await ask.getByRole("button", { name: "지우기" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(granted).toEqual(["사적:read"]);
  await expect(panel.locator("h3")).toHaveText("이 봇이 쓰는 계정 1/2");
  expect(errors).toEqual([]);
});

test("연결 계정: 동의하지 않으면 계정이 생기지 않고, 연결한 계정이 없는 봇에게는 설정으로 가는 길을 보인다", async ({ page }) => {
  await api("/api/v1/bots/native", { name: "메일 봇", level: "work", projectPaths: [env.dir] });
  await api("/api/v1/bots/native/connectors/app", { provider: "google", clientId: FAKE_CLIENT.id, clientSecret: FAKE_CLIENT.secret });
  await ready(page);
  await page.locator('.dock-item[aria-label="Bots"]').click();
  await page.locator('.window[data-window="bots"]').getByRole("button", { name: "메일 봇 설정" }).click();
  await pane(page).getByRole("tab", { name: "계정" }).click();
  await expect(pane(page)).toContainText("연결한 계정이 없습니다");
  await shot(page, "connectors-bot-empty");
  await pane(page).getByRole("button", { name: "연결 계정 관리" }).click();
  await expect(group(page)).toBeVisible();

  google().login = { email: "work@example.test", deny: true };
  await group(page).getByRole("button", { name: "Gmail 연결" }).click();
  const opened = page.context().waitForEvent("page");
  await group(page).getByRole("button", { name: "연결 시작" }).click();
  const popup = await opened;
  await expect(popup.locator("body")).toContainText("연결하지 못했습니다");
  await popup.close();
  // 기다리는 상자에서 그만두면 다시 연결을 시작할 수 있다.
  await group(page).getByRole("button", { name: "그만두기" }).click();
  await expect(group(page).getByRole("button", { name: "Gmail 연결" })).toBeEnabled();
  await expect(rows(page)).toHaveCount(0);
  expect((await api<{ accounts: Account[] }>("/api/v1/bots/native/connectors")).accounts).toEqual([]);
});
