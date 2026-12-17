import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pcChatRequest, type ConnectorAccount, type ConnectorConnectResponse, type ConnectorGrantsResponse, type ConnectorsResponse, type NativeBotResponse } from "@relay/core";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/db/database";
import { NativeBotAdapter } from "../src/bots/native.adapter";
import { AccountManager } from "../src/bots/native/accounts";
import { CONNECTOR_CALLBACK_PATH, NATIVE_BOT_API } from "../src/bots/native/api";
import { connectorGuide, Connectors } from "../src/bots/native/connectors";
import { botHome } from "../src/bots/native/home";
import { BotRunner } from "../src/bots/native/runner";
import { BotScheduler } from "../src/bots/native/scheduler";
import { NativeBotStore } from "../src/bots/native/store";
import { handler } from "../src/web/server";
import { DRIVE_SCOPES, FAKE_CLIENT, GMAIL_SCOPES, startFakeGoogle, type FakeGoogle } from "./fixtures/fake-google";
import { cleanup, fixture, root, temporary } from "./helpers";

let google: FakeGoogle;
beforeAll(async () => { google = await startFakeGoogle(); });
afterAll(async () => { await google.close(); });
beforeEach(() => { google.login = { email: "work@example.test" }; google.sendMode = "ok"; google.sent.length = 0; google.calls.length = 0; google.inbox.clear(); google.drafts.clear(); google.files.clear(); });

const REDIRECT = "http://127.0.0.1:7999/callback";
const APP = { provider: "google" as const, clientId: FAKE_CLIENT.id, clientSecret: FAKE_CLIENT.secret };
const error = async (action: () => unknown) => { try { await action(); } catch (caught) { return caught as { code: string; message: string; details?: Record<string, unknown> }; } throw new Error("오류가 나야 합니다"); };

/** 동의 화면을 지나 돌아온 주소에서 state와 code를 읽는다(브라우저가 하는 일). */
async function consent(url: string) {
  const response = await fetch(url, { redirect: "manual" });
  const back = new URL(response.headers.get("location")!);
  return { back, state: back.searchParams.get("state")!, code: back.searchParams.get("code") ?? undefined, error: back.searchParams.get("error") ?? undefined };
}
async function connect(connectors: Connectors, input: Parameters<Connectors["begin"]>[0], login: FakeGoogle["login"]): Promise<ConnectorAccount> {
  google.login = login;
  const { state, code, error: denied } = await consent(connectors.begin(input, REDIRECT).url);
  return connectors.finish(state, { ...(code ? { code } : {}), ...(denied ? { error: denied } : {}) });
}

describe("연결 계정: 등록과 봇마다의 허용", () => {
  let dir: string, connectors: Connectors;
  const BOT = "bot_aaaaaaaaaaaa", OTHER = "bot_bbbbbbbbbbbb";
  beforeEach(() => { dir = temporary(); connectors = new Connectors(dir, { env: { RELAY_CONNECTOR_GOOGLE_BASE: google.url } }); });
  afterEach(() => cleanup(dir));

  test("OAuth 클라이언트를 등록해야 연결하고, 같은 서비스의 계정 여러 개를 이름으로 가른다", async () => {
    expect((await error(() => connectors.begin({ service: "gmail" }, REDIRECT))).code).toBe("CONFLICT");
    connectors.setApp(APP);
    expect(connectors.view().apps.google).toEqual({ configured: true, hint: "…y-test" });
    // 이 PC의 화면이 아닌 곳으로는 돌아오게 하지 않는다.
    expect((await error(() => connectors.begin({ service: "gmail" }, "https://example.test/callback"))).code).toBe("INVALID_ARGUMENT");

    const work = await connect(connectors, { service: "gmail", label: "업무" }, { email: "work@example.test" });
    const personal = await connect(connectors, { service: "gmail", label: "개인" }, { email: "me@example.test" });
    expect(work).toMatchObject({ service: "gmail", address: "work@example.test", label: "업무", actions: ["read", "draft", "send"], state: "ready" });
    expect(personal).toMatchObject({ address: "me@example.test", label: "개인" });
    expect(work.id).toMatch(/^con_[a-f0-9]{12}$/);
    // 같은 서비스에서 이름이 겹치면 번호를 붙이고, Drive는 같은 주소여도 다른 계정이다.
    const third = await connect(connectors, { service: "gmail", label: "업무" }, { email: "team@example.test" });
    expect(third.label).toBe("업무 2");
    const drive = await connect(connectors, { service: "google-drive" }, { email: "work@example.test" });
    expect(drive).toMatchObject({ service: "google-drive", label: "work@example.test", actions: ["read", "write"] });
    expect(connectors.accounts().map((account) => account.label)).toEqual(["업무", "개인", "업무 2", "work@example.test"]);

    // 토큰은 계정 목록과 따로, 이 PC의 local 폴더에만 둔다.
    const registry = readFileSync(path.join(dir, "local", "connectors", "registry.json"), "utf8");
    expect(registry).not.toContain("refresh_");
    expect(JSON.parse(readFileSync(path.join(dir, "local", "connectors", "tokens", `${work.id}.json`), "utf8")).refreshToken).toMatch(/^refresh_/);
    expect(JSON.stringify(connectors.view())).not.toContain(FAKE_CLIENT.secret);

    // 같은 주소로 다시 연결하면 계정이 늘지 않고, 다시 연결에 다른 사람으로 로그인하면 받지 않는다.
    await connect(connectors, { service: "gmail" }, { email: "work@example.test" });
    expect(connectors.accounts()).toHaveLength(4);
    expect((await error(() => connect(connectors, { service: "gmail", account: work.id }, { email: "me@example.test" }))).message).toContain("다른 계정");
    expect((await error(() => connect(connectors, { service: "gmail" }, { email: "x@example.test", deny: true }))).message).toContain("동의하지 않아");
    // 돌아온 주소는 한 번만 쓴다.
    google.login = { email: "y@example.test" };
    const once = await consent(connectors.begin({ service: "gmail" }, REDIRECT).url);
    await connectors.finish(once.state, { code: once.code });
    expect((await error(() => connectors.finish(once.state, { code: once.code }))).code).toBe("FORBIDDEN");
    expect((await error(() => connectors.finish("모르는-state", { code: "x" }))).code).toBe("FORBIDDEN");

    // 이름을 바꾼다. 같은 서비스의 다른 계정과 겹치는 이름은 받지 않는다.
    expect(connectors.rename(third.id, "팀").label).toBe("팀");
    expect((await error(() => connectors.rename(third.id, "개인"))).code).toBe("CONFLICT");
    // 계정이 남아 있으면 클라이언트를 지우지 못한다.
    expect((await error(() => connectors.clearApp("google"))).code).toBe("CONFLICT");
  });

  test("클라이언트 비밀이 틀리면 연결하지 못한다", async () => {
    connectors.setApp({ ...APP, clientSecret: "wrong" });
    expect((await error(() => connect(connectors, { service: "gmail" }, { email: "work@example.test" }))).message).toContain("OAuth 클라이언트를 받지 않습니다");
    expect(connectors.accounts()).toEqual([]);
  });

  test("계정이 동의한 일 안에서만 봇에 주고, 봇은 받은 계정에서 허용한 일만 한다", async () => {
    connectors.setApp(APP);
    const work = await connect(connectors, { service: "gmail", label: "업무" }, { email: "work@example.test" });
    const personal = await connect(connectors, { service: "gmail", label: "개인" }, { email: "me@example.test" });
    // 조회만 동의한 계정에는 초안·발송을 줄 수 없다.
    const reader = await connect(connectors, { service: "gmail", label: "열람" }, { email: "read@example.test", scopes: [GMAIL_SCOPES[0]!] });
    expect(reader.actions).toEqual(["read"]);
    expect((await error(() => connectors.setGrants(BOT, [{ accountId: reader.id, actions: ["read", "send"] }]))).message).toContain("「발송」에 동의하지 않았습니다");
    expect((await error(() => connectors.setGrants(BOT, [{ accountId: work.id, actions: ["write"] }]))).code).toBe("INVALID_ARGUMENT");
    expect((await error(() => connectors.setGrants(BOT, [{ accountId: "con_000000000000", actions: ["read"] }]))).code).toBe("NOT_FOUND");

    // 비서 봇: 업무는 조회·초안, 개인은 조회·초안·발송. 계정마다 허용한 일이 다르다.
    expect(connectors.setGrants(BOT, [{ accountId: work.id, actions: ["draft", "read"] }, { accountId: personal.id, actions: ["read", "draft", "send"] }]))
      .toEqual([{ accountId: work.id, actions: ["read", "draft"] }, { accountId: personal.id, actions: ["read", "draft", "send"] }]);
    expect(connectors.view().grants).toEqual({ [BOT]: connectors.grantsOf(BOT) });

    // 보낼 수 있는 계정이 하나면 그 계정으로 간다.
    expect(connectors.pick(BOT, "gmail", "send").id).toBe(personal.id);
    // 밝힌 계정을 먼저 본다: 이름·주소 어느 것이든.
    expect(connectors.pick(BOT, "gmail", "read", "업무").id).toBe(work.id);
    expect(connectors.pick(BOT, "gmail", "read", "ME@example.test").id).toBe(personal.id);
    // 허용하지 않은 일은 밝힌 계정이어도 하지 못한다.
    const denied = await error(() => connectors.pick(BOT, "gmail", "send", "업무"));
    expect(denied).toMatchObject({ code: "CONNECTOR_DENIED" });
    expect(denied.message).toContain("「발송」을 허용하지 않았습니다");
    // 계정을 밝히지 않았고 고를 수 있는 계정이 여럿이면 고르지 않는다.
    const unclear = await error(() => connectors.pick(BOT, "gmail", "read"));
    expect(unclear).toMatchObject({ code: "CONNECTOR_ACCOUNT_REQUIRED", details: { accounts: [{ label: "업무", address: "work@example.test", actions: ["read", "draft"] }, { label: "개인", address: "me@example.test", actions: ["read", "draft", "send"] }] } });
    // 받지 않은 계정과 다른 봇.
    expect((await error(() => connectors.pick(BOT, "gmail", "read", "열람"))).code).toBe("CONNECTOR_DENIED");
    expect((await error(() => connectors.pick(OTHER, "gmail", "read"))).message).toContain("이 봇에 준 Gmail 계정이 없습니다");
    expect((await error(() => connectors.pick(BOT, "google-drive", "read"))).code).toBe("CONNECTOR_DENIED");

    // 두 계정 모두 보낼 수 있게 되면 발신 계정을 사용자에게 확인하게 한다.
    connectors.setGrants(BOT, [{ accountId: work.id, actions: ["read", "draft", "send"] }, { accountId: personal.id, actions: ["read", "draft", "send"] }]);
    const sender = await error(() => connectors.pick(BOT, "gmail", "send"));
    expect(sender.code).toBe("CONNECTOR_ACCOUNT_REQUIRED");
    expect(sender.message).toContain("발신 계정이 분명하지 않습니다");
    expect(connectors.pick(BOT, "gmail", "send", "개인").id).toBe(personal.id);

    // 지침에는 계정과 허용한 일만 싣고 토큰은 싣지 않는다.
    const guide = connectorGuide(connectors.grantedTo(BOT));
    expect(guide).toContain("- Gmail 「업무」 work@example.test — 조회·초안 작성·발송");
    expect(guide).toContain("relay connector gmail search");
    expect(guide).not.toContain("drive search");
    expect(guide).not.toMatch(/refresh_|access_/);

    // 동의가 끊기면 그 계정은 다시 연결할 때까지 쓰지 못한다.
    google.revoke("work@example.test");
    expect((await error(() => connectors.accessToken(work.id, true))).code).toBe("CONNECTOR_EXPIRED");
    expect(connectors.accounts().find((account) => account.id === work.id)!.state).toBe("expired");
    expect((await error(() => connectors.pick(BOT, "gmail", "send", "업무"))).code).toBe("CONNECTOR_EXPIRED");
    // 조회만 다시 동의하면 봇에 준 일도 그만큼 줄어든다.
    await connect(connectors, { service: "gmail", account: work.id }, { email: "work@example.test", scopes: [GMAIL_SCOPES[0]!] });
    expect(connectors.accounts().find((account) => account.id === work.id)).toMatchObject({ state: "ready", actions: ["read"] });
    expect(connectors.grantsOf(BOT)[0]).toEqual({ accountId: work.id, actions: ["read"] });

    // 계정을 지우면 봇에 준 것도 걷고 Google에 준 동의를 거둔다. 봇을 지우면 그 봇에 준 것이 사라진다.
    expect(await connectors.remove(personal.id)).toMatchObject({ removed: { id: personal.id }, bots: [BOT] });
    expect(google.calls).toContain("REVOKE me@example.test");
    expect(existsSync(path.join(dir, "local", "connectors", "tokens", `${personal.id}.json`))).toBe(false);
    expect(connectors.grantsOf(BOT)).toEqual([{ accountId: work.id, actions: ["read"] }]);
    connectors.forgetBot(BOT);
    expect(connectors.view().grants).toEqual({});
  });
});

describe("연결 계정 API", () => {
  let f: ReturnType<typeof fixture>, handle: ReturnType<typeof handler>, botId: string, botsDirectory: string;
  const host = () => `127.0.0.1:${f.config.webPort}`;
  const call = (method: string, pathname: string, body?: unknown, headers: Record<string, string> = {}) => Promise.resolve(handle(new Request(`http://${host()}${pathname}`, {
    method, headers: { Host: host(), Origin: `http://${host()}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined,
  })));

  beforeEach(() => {
    f = fixture();
    botsDirectory = path.join(f.dir, "bots");
    const store = new NativeBotStore(f.db), runner = new BotRunner({ store, botsDirectory, dataDirectory: f.dir });
    const adapter = new NativeBotAdapter({ store, runner, botsDirectory, resolveCli: () => ({ path: "claude-for-test" }), readVersion: async () => "2.1.341", userHome: path.join(f.dir, "home"),
      readCommands: async () => [], readUsage: async () => null, readModels: async () => ({ models: [], base: { efforts: [] } }) });
    const accounts = new AccountManager({ dataDirectory: f.dir, userHome: path.join(f.dir, "home"), readAntigravityStatus: () => ({ signedIn: false }) });
    handle = handler(f.service, f.config, { nativeBots: { store, runner, adapter, scheduler: new BotScheduler({ store, adapter }), accounts, botsDirectory, dataDirectory: f.dir, connectors: new Connectors(f.dir, { env: { RELAY_CONNECTOR_GOOGLE_BASE: google.url } }) } });
    botId = store.create({ engine: "codex", name: "비서", description: "", level: "work", model: null, effort: null, projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true }).id;
  });
  afterEach(() => f.close());

  test("화면에서 클라이언트를 등록하고 계정을 연결해 봇에 준다. 동의 화면은 이 PC의 주소로 돌아온다", async () => {
    const empty = await (await call("GET", "/api/v1/bots/native/connectors")).json() as ConnectorsResponse;
    expect(empty).toMatchObject({ apps: { google: { configured: false, hint: null } }, accounts: [], grants: {} });
    expect((await call("POST", "/api/v1/bots/native/connectors/connect", { service: "gmail" })).status).toBe(409);
    expect((await (await call("POST", "/api/v1/bots/native/connectors/app", APP)).json() as ConnectorsResponse).apps.google.configured).toBe(true);
    expect((await call("POST", "/api/v1/bots/native/connectors/app", { ...APP, extra: 1 })).status).toBe(400);

    google.login = { email: "work@example.test" };
    const started = await call("POST", "/api/v1/bots/native/connectors/connect", { service: "gmail", label: "업무" });
    expect(started.status).toBe(202);
    const { url } = await started.json() as ConnectorConnectResponse;
    const { back } = await consent(url);
    expect(`${back.origin}${back.pathname}`).toBe(`http://${host()}${CONNECTOR_CALLBACK_PATH}`);
    // 브라우저가 Google에서 넘어오는 이동이다: 출처가 다르다고 표시돼도 받는다.
    const landed = await Promise.resolve(handle(new Request(back.toString(), { headers: { Host: host(), "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" } })));
    expect(landed.status).toBe(200);
    expect(landed.headers.get("content-type")).toContain("text/html");
    const html = await landed.text();
    expect(html).toContain("계정을 연결했습니다");
    expect(html).toContain("work@example.test");
    // 같은 주소로 다시 오면 받지 않고, 다른 Host로 온 것도 받지 않는다.
    const again = await Promise.resolve(handle(new Request(back.toString(), { headers: { Host: host() } })));
    expect(again.status).toBe(403);
    expect(await again.text()).toContain("계정을 연결하지 못했습니다");
    expect((await Promise.resolve(handle(new Request(back.toString(), { headers: { Host: "evil.example.test" } })))).status).toBe(403);

    const listed = await (await call("GET", "/api/v1/bots/native/connectors")).json() as ConnectorsResponse;
    expect(listed.accounts).toMatchObject([{ service: "gmail", address: "work@example.test", label: "업무", actions: ["read", "draft", "send"] }]);
    const account = listed.accounts[0]!;

    // 봇에 주기: 통째로 바꾼다. 지침에 연결 계정 안내가 실린다.
    const granted = await call("POST", `/api/v1/bots/native/${botId}/connectors`, { grants: [{ accountId: account.id, actions: ["read", "draft"] }] });
    expect(await granted.json() as ConnectorGrantsResponse).toMatchObject({ grants: [{ accountId: account.id, actions: ["read", "draft"] }], accounts: [{ id: account.id }] });
    expect(readFileSync(path.join(botHome(botsDirectory, botId), "AGENTS.md"), "utf8")).toContain("- Gmail 「업무」 work@example.test — 조회·초안 작성");
    expect((await call("POST", `/api/v1/bots/native/${botId}/connectors`, { grants: [{ accountId: account.id, actions: ["write"] }] })).status).toBe(400);
    expect((await (await call("GET", `/api/v1/bots/native/${botId}/connectors`)).json() as ConnectorGrantsResponse).grants).toHaveLength(1);

    // 이름을 바꾸면 그 계정을 받은 봇의 지침도 바뀐다.
    expect((await (await call("POST", "/api/v1/bots/native/connectors/rename", { account: account.id, label: "회사" })).json() as ConnectorsResponse).accounts[0]!.label).toBe("회사");
    expect(readFileSync(path.join(botHome(botsDirectory, botId), "AGENTS.md"), "utf8")).toContain("- Gmail 「회사」 work@example.test");
    // 계정을 지우면 봇에 준 것과 지침의 안내가 함께 사라진다.
    expect(await (await call("POST", "/api/v1/bots/native/connectors/delete", { account: account.id })).json()).toMatchObject({ accounts: [], grants: {} });
    expect(readFileSync(path.join(botHome(botsDirectory, botId), "AGENTS.md"), "utf8")).not.toContain("## 연결 계정");
    expect((await (await call("POST", "/api/v1/bots/native/connectors/app/delete", { provider: "google" })).json() as ConnectorsResponse).apps.google.configured).toBe(false);
  });

  test("다른 기기의 화면에는 보기·이름 바꾸기·지우기·봇에 주기만 넘기고, 클라이언트 등록과 연결은 넘기지 않는다", () => {
    const base = "/api/v1/bots/native";
    for (const [method, route, allowed] of [
      ["GET", `${base}/connectors`, true], ["POST", `${base}/connectors`, false],
      ["POST", `${base}/connectors/rename`, true], ["POST", `${base}/connectors/delete`, true],
      ["POST", `${base}/connectors/app`, false], ["POST", `${base}/connectors/app/delete`, false], ["POST", `${base}/connectors/connect`, false], ["GET", `${base}/connectors/callback`, false],
      ["GET", `${base}/bot_aaaaaaaaaaaa/connectors`, true], ["POST", `${base}/bot_aaaaaaaaaaaa/connectors`, true],
    ] as const) {
      expect({ method, route, allowed: pcChatRequest(method, route) }).toEqual({ method, route, allowed });
      if (route !== `${base}/connectors/callback`) expect(NATIVE_BOT_API.test(route)).toBe(true);
    }
  });
});

describe("relay connector: 봇이 받은 계정을 쓴다", () => {
  let dir: string;
  beforeEach(() => { dir = temporary(); });
  afterEach(() => cleanup(dir));

  const clean = (extra: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
    ...process.env, RELAY_DATA_DIR: dir, RELAY_BOT_ID: undefined, RELAY_RUN_ID: undefined, RELAY_CHAT_ID: undefined, RELAY_CONNECTOR_GOOGLE_BASE: google.url,
    CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined, GROK_SESSION_ID: undefined, RELAY_CLAUDE_CLI: undefined, ...extra,
  });
  // 가짜 Google이 이 프로세스에서 돌므로 CLI를 기다리는 동안 멈추지 않게 비동기로 띄운다.
  const spawn = (args: string[], env: Record<string, string | undefined> = {}) => Bun.spawn([process.execPath, path.join(root, "src/index.ts"), ...args, "--data-dir", dir, "--json"], { cwd: root, env: clean(env), stdout: "pipe", stderr: "pipe" });
  const relay = async (args: string[], env: Record<string, string | undefined> = {}) => {
    const child = spawn(args, env);
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, data: JSON.parse(stdout || stderr) };
  };
  /** `relay connector add`: 명령이 보인 주소를 브라우저 대신 따라가면 명령이 잠깐 연 주소로 돌아온다. */
  const add = async (service: string, label: string, login: FakeGoogle["login"]) => {
    google.login = login;
    const child = spawn(["connector", "add", service, "--label", label, "--no-open", "--timeout", "30"]);
    const reader = child.stderr.getReader(), decoder = new TextDecoder();
    let seen = "", url: string | undefined;
    while (!url) { const { done, value } = await reader.read(); if (done) break; seen += decoder.decode(value); url = /^(http:\/\/127\.0\.0\.1:\d+\/o\/oauth2\/v2\/auth\?\S+)$/m.exec(seen)?.[1]; }
    reader.releaseLock();
    if (!url) throw new Error(`동의 주소가 나오지 않았습니다: ${seen}`);
    expect((await fetch(url)).status).toBe(200);
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    expect(code).toBe(0);
    return (JSON.parse(stdout) as { account: ConnectorAccount }).account;
  };
  const file = (name: string, text: string) => { const target = path.join(dir, name); writeFileSync(target, text, "utf8"); return target; };
  /** 그 봇의 차례가 돌고 있는 것으로 만든다. */
  const runs = <T,>(action: (store: NativeBotStore) => T): T => { const db = openDatabase(loadConfig(dir)); try { return action(new NativeBotStore(db)); } finally { db.close(); } };
  const queued = (botId: string, threadId: string | null = null) => runs((store) => store.createRun({ botId, threadId, sessionId: "session-test", resume: false, limitMs: 60_000 }).id);
  const live = (botId: string, threadId: string | null = null) => { const id = queued(botId, threadId); runs((store) => store.claimRun(id, Date.now())); return id; };
  const end = (runId: string) => runs((store) => store.updateRun(runId, { state: "done", endedAt: Date.now() }));

  test("주인이 계정을 연결해 봇에 주고, 봇은 허용한 일만 하며 발신 계정이 불분명하면 보내지 않는다", async () => {
    const bot = (await relay(["bot", "add", "비서", "--engine", "codex"])).data.bot as NativeBotResponse["bot"];
    expect((await relay(["connector", "add", "gmail"])).data.error.message).toContain("OAuth 클라이언트를 먼저 등록");
    expect((await relay(["connector", "app", "google", "--client-id", FAKE_CLIENT.id, "--client-secret-file", file("secret.txt", `${FAKE_CLIENT.secret}\n`)])).data.apps.google.configured).toBe(true);
    const work = await add("gmail", "업무", { email: "work@example.test" });
    const personal = await add("gmail", "개인", { email: "me@example.test" });
    expect([work.label, personal.label]).toEqual(["업무", "개인"]);
    google.inbox.set("work@example.test", [
      { id: "m1", threadId: "t1", from: "고객 <client@example.test>", to: "work@example.test", subject: "견적 요청", body: "다음 주까지 견적을 보내 주세요.", date: Date.UTC(2026, 11, 14, 1), unread: true },
      { id: "m2", threadId: "t2", from: "news@example.test", to: "work@example.test", subject: "주간 소식", body: "이번 주 소식입니다.", date: Date.UTC(2026, 11, 13, 1) },
    ]);

    // 봇에 주기: 업무는 조회·초안, 개인은 조회·초안·발송.
    expect((await relay(["connector", "grant", "비서", "업무", "--actions", "read,draft"])).data.grants).toEqual([{ accountId: work.id, actions: ["read", "draft"] }]);
    expect((await relay(["connector", "grant", "비서", "개인", "--actions", "read,draft,send"])).data.grants).toHaveLength(2);
    expect((await relay(["connector", "grant", "비서", "업무", "--actions", "write"])).code).toBe(2);
    const all = (await relay(["connector", "list"])).data as ConnectorsResponse;
    expect(all.grants[bot.id]).toEqual([{ accountId: work.id, actions: ["read", "draft"] }, { accountId: personal.id, actions: ["read", "draft", "send"] }]);
    expect(readFileSync(path.join(bot.home, "AGENTS.md"), "utf8")).toContain("- Gmail 「개인」 me@example.test — 조회·초안 작성·발송");

    // 봇의 차례 밖에서는 계정을 쓰지 못한다: 환경 변수만으로는 안 되고, 부른 실행이 그 봇의 지금 도는 실행이어야 한다.
    const inside = { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: "run_test", RELAY_CHAT_ID: "chat_test" };
    expect((await relay(["connector", "gmail", "search", "견적"])).data.error).toMatchObject({ code: "FORBIDDEN" });
    expect((await relay(["connector", "gmail", "search", "견적"], inside)).data.error.message).toContain("지금 도는 실행을 확인할 수 없습니다");
    const runId = live(bot.id);
    const turn = { ...inside, RELAY_RUN_ID: runId };
    // 같은 봇의 다른 차례가 돌고 있어도, 끝난 실행·줄 선 실행·다른 봇의 실행·실행 ID가 없는 명령은 받지 않는다.
    const other = (await relay(["bot", "add", "다른 봇", "--engine", "codex"])).data.bot as NativeBotResponse["bot"];
    const ended = live(bot.id);
    end(ended);
    for (const wrong of [ended, queued(bot.id), live(other.id), undefined]) {
      for (const args of [["connector", "gmail", "search", "견적", "--account", "개인"], ["connector", "list"]]) {
        expect((await relay(args, { ...inside, RELAY_RUN_ID: wrong })).data.error).toMatchObject({ code: "FORBIDDEN" });
      }
    }
    // 봇은 자신에게 준 계정과 범위를 넓히지 못한다.
    for (const args of [["connector", "grant", "비서", "업무", "--actions", "read,draft,send"], ["connector", "revoke", "비서", "개인"], ["connector", "rm", "개인"], ["connector", "app", "google", "--clear"], ["connector", "add", "gmail"]]) {
      expect((await relay(args, turn)).data.error).toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await relay(["connector", "list"], turn)).data.accounts).toMatchObject([{ label: "업무", actions: ["read", "draft"] }, { label: "개인", actions: ["read", "draft", "send"] }]);

    // 조회: 계정이 둘이라 밝혀야 한다. 밝히면 그 계정에서 찾고 읽는다.
    const unclear = await relay(["connector", "gmail", "search", "견적"], turn);
    expect(unclear.code).toBe(2);
    expect(unclear.data.error).toMatchObject({ code: "CONNECTOR_ACCOUNT_REQUIRED", details: { accounts: [{ label: "업무" }, { label: "개인" }] } });
    const found = await relay(["connector", "gmail", "search", "견적", "--account", "업무"], turn);
    expect(found.data).toMatchObject({ account: { label: "업무", address: "work@example.test" }, messages: [{ id: "m1", subject: "견적 요청", from: "고객 <client@example.test>", unread: true }] });
    expect((await relay(["connector", "gmail", "read", "m1", "--account", "work@example.test"], turn)).data.message).toMatchObject({ subject: "견적 요청", body: "다음 주까지 견적을 보내 주세요.", threadId: "t1" });

    // 초안: 업무 계정에 만든다. 보내지 않는다.
    const body = file("mail.txt", "안녕하세요.\n견적서를 보내 드립니다.\n");
    const draft = await relay(["connector", "gmail", "draft", "--account", "업무", "--reply-to", "m1", "--body-file", body], turn);
    expect(draft.data).toMatchObject({ account: { label: "업무" }, draft: { to: ["client@example.test"] } });
    expect(google.drafts.get("work@example.test")).toHaveLength(1);
    expect(google.drafts.get("work@example.test")![0]).toMatchObject({ threadId: "t1" });
    expect(google.drafts.get("work@example.test")![0]!.raw).toContain("In-Reply-To: <m1@mail.example.test>");
    expect(google.sent).toEqual([]);
    // 업무 계정에는 발송을 허용하지 않았다: 만든 초안도 보내지 못한다.
    const denied = await relay(["connector", "gmail", "send", "--account", "업무", "--draft", draft.data.draft.id], turn);
    expect(denied.data.error).toMatchObject({ code: "CONNECTOR_DENIED" });
    expect(denied.data.error.message).toContain("「발송」을 허용하지 않았습니다");
    expect(google.sent).toEqual([]);

    // 발송: 보낼 수 있는 계정이 하나(개인)면 그 계정으로 간다. 제목과 본문의 한글이 그대로 간다.
    const mail = ["connector", "gmail", "send", "--to", "friend@example.test", "--subject", "주말 약속", "--body-file", file("hello.txt", "토요일 3시에 봐요.\n")];
    const sent = await relay(mail, turn);
    expect(sent.data).toMatchObject({ account: { label: "개인", address: "me@example.test" }, sent: { to: ["friend@example.test"], subject: "주말 약속" } });
    expect(google.sent).toMatchObject([{ from: "me@example.test", to: "friend@example.test", subject: "주말 약속", body: "토요일 3시에 봐요.\n" }]);
    // 같은 차례에 같은 메일을 다시 보내라고 하면 다시 보내지 않는다.
    expect((await relay(mail, turn)).data).toMatchObject({ replayed: true, sent: { subject: "주말 약속" } });
    expect(google.sent).toHaveLength(1);

    // 두 계정 모두 보낼 수 있게 되면: 발신 계정을 밝히지 않은 발송은 Google에 아무것도 보내지 않고 사용자 확인을 청한다.
    await relay(["connector", "grant", "비서", "업무", "--actions", "read,draft,send"]);
    google.calls.length = 0;
    const which = await relay(["connector", "gmail", "send", "--to", "client@example.test", "--subject", "견적서", "--body", "첨부합니다."], turn);
    expect(which.code).toBe(2);
    expect(which.data.error.code).toBe("CONNECTOR_ACCOUNT_REQUIRED");
    expect(which.data.error.message).toContain("어느 계정으로 보낼지 사용자에게 확인");
    expect(google.calls).toEqual([]);
    expect(google.sent).toHaveLength(1);
    // 사용자가 밝힌 계정으로 보낸다. 첨부도 간다.
    const attached = await relay(["connector", "gmail", "send", "--account", "업무", "--to", "client@example.test", "--subject", "견적서", "--body", "첨부합니다.", "--attach", file("견적.csv", "항목,금액\n설치,100\n")], turn);
    expect(attached.data).toMatchObject({ account: { address: "work@example.test" }, sent: { subject: "견적서" } });
    expect(google.sent[1]).toMatchObject({ from: "work@example.test", to: "client@example.test", subject: "견적서", body: "첨부합니다." });
    expect(google.sent[1]!.raw).toContain("Content-Disposition: attachment");
    // 받는 사람이 주소가 아니면 Google에 가기 전에 거절한다(머리에 줄바꿈을 끼워 넣지 못한다).
    expect((await relay(["connector", "gmail", "send", "--account", "업무", "--to", "a@example.test\r\nBcc: x@example.test", "--subject", "s", "--body", "b"], turn)).data.error.code).toBe("INVALID_ARGUMENT");
  }, 180_000);

  test("보낸 결과를 받지 못했으면 다시 부를 때 먼저 보냈는지 확인해 두 번 보내지 않는다", async () => {
    const bot = (await relay(["bot", "add", "비서", "--engine", "codex"])).data.bot as NativeBotResponse["bot"];
    await relay(["connector", "app", "google", "--client-id", FAKE_CLIENT.id, "--client-secret-file", file("secret.txt", FAKE_CLIENT.secret)]);
    await add("gmail", "업무", { email: "work@example.test" });
    await relay(["connector", "grant", "비서", "업무", "--actions", "read,draft,send"]);
    const turn = { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: live(bot.id), RELAY_CHAT_ID: "chat_test" };
    const mail = (subject: string) => ["connector", "gmail", "send", "--to", "client@example.test", "--subject", subject, "--body", "본문"];

    // Google은 보냈지만 답이 오지 않았다: 다시 부르면 보낸 것을 확인하고 또 보내지 않는다.
    google.sendMode = "lost";
    const lost = await relay(mail("첫 메일"), turn);
    expect(lost.code).toBe(4);
    expect(lost.data.error).toMatchObject({ code: "CONNECTOR_UNCERTAIN" });
    expect(google.sent).toHaveLength(1);
    expect((await relay(mail("첫 메일"), turn)).data).toMatchObject({ replayed: true, sent: { subject: "첫 메일" } });
    expect(google.sent).toHaveLength(1);

    // Google이 보내지 못했다: 다시 부르면 초안이 남아 있는 것을 보고 그때 한 번 보낸다.
    google.sendMode = "down";
    expect((await relay(mail("둘째 메일"), turn)).data.error.code).toBe("CONNECTOR_UNCERTAIN");
    expect(google.sent).toHaveLength(1);
    const retried = await relay(mail("둘째 메일"), turn);
    expect(retried.code).toBe(0);
    expect(retried.data.replayed).toBeUndefined();
    expect(google.sent.map((item) => item.subject)).toEqual(["첫 메일", "둘째 메일"]);
    expect(google.drafts.get("work@example.test")).toEqual([]);

    // 분명히 거절된 발송은 초안을 남기지 않고, 고쳐서 다시 보낼 수 있다.
    google.sendMode = "reject";
    expect((await relay(mail("셋째 메일"), turn)).data.error.code).toBe("INVALID_ARGUMENT");
    expect(google.drafts.get("work@example.test")).toEqual([]);
    expect((await relay(mail("셋째 메일"), turn)).code).toBe(0);
    expect(google.sent).toHaveLength(3);
    // 이름을 붙인 요청은 차례가 달라도 같은 요청이다.
    const named = [...mail("넷째 메일"), "--request", "quote-2026-12"];
    expect((await relay(named, turn)).code).toBe(0);
    expect((await relay(named, { ...turn, RELAY_RUN_ID: live(bot.id) })).data.replayed).toBe(true);
    expect(google.sent).toHaveLength(4);
  }, 180_000);

  test("프로세스를 이어 쓰는 차례는 지킴이가 적어 둔 지금 실행으로 확인한다", async () => {
    const bot = (await relay(["bot", "add", "이어 쓰는 봇", "--engine", "codex"])).data.bot as NativeBotResponse["bot"];
    // 처음 띄운 실행은 끝났고, 같은 프로세스가 같은 채팅의 다음 차례를 돌린다. 환경 변수에는 처음 실행이 남아 있다.
    const first = live(bot.id, "chat_a");
    end(first);
    const list = () => relay(["connector", "list"], { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: first, RELAY_CHAT_ID: "chat_a" });
    const warm = path.join(dir, "bots", ".warm", first);
    mkdirSync(warm, { recursive: true });
    const lease = (state: string, run: string | null) => writeFileSync(path.join(warm, "lease.json"), JSON.stringify({ state, shim: 1, child: 2, run, last: first, sessionId: "s", idleUntil: null, at: Date.now() }));
    const next = live(bot.id, "chat_a");
    lease("idle", null);
    expect((await list()).data.error).toMatchObject({ code: "FORBIDDEN" });
    lease("active", next);
    expect((await list()).data.accounts).toEqual([]);
    // 다른 채팅의 실행을 가리키는 임대는 받지 않는다.
    lease("active", live(bot.id, "chat_b"));
    expect((await list()).data.error).toMatchObject({ code: "FORBIDDEN" });
    end(next);
    lease("active", next);
    expect((await list()).data.error).toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  test("Drive 계정은 조회와 올리기를 따로 허용한다", async () => {
    const bot = (await relay(["bot", "add", "자료 봇", "--engine", "codex"])).data.bot as NativeBotResponse["bot"];
    await relay(["connector", "app", "google", "--client-id", FAKE_CLIENT.id, "--client-secret-file", file("secret.txt", FAKE_CLIENT.secret)]);
    const drive = await add("google-drive", "회사 드라이브", { email: "work@example.test", scopes: DRIVE_SCOPES });
    expect(drive).toMatchObject({ service: "google-drive", actions: ["read", "write"] });
    google.files.set("work@example.test", [{ id: "f1", name: "회의록.txt", mimeType: "text/plain", content: "12월 회의록\n결정: 출시일 확정" }, { id: "f2", name: "로고.png", mimeType: "image/png", content: "PNGDATA" }]);
    await relay(["connector", "grant", "자료 봇", "회사 드라이브", "--actions", "read"]);
    const turn = { RELAY_BOT_ID: bot.id, RELAY_RUN_ID: live(bot.id), RELAY_CHAT_ID: "chat_test" };

    expect((await relay(["connector", "drive", "search", "회의록"], turn)).data.files).toMatchObject([{ id: "f1", name: "회의록.txt", type: "text/plain" }]);
    expect((await relay(["connector", "drive", "read", "f1"], turn)).data).toMatchObject({ file: { name: "회의록.txt" }, text: "12월 회의록\n결정: 출시일 확정" });
    // 글이 아닌 파일은 저장할 자리를 줘야 한다.
    expect((await relay(["connector", "drive", "read", "f2"], turn)).data.error.message).toContain("--out");
    const out = path.join(dir, "logo.png");
    expect((await relay(["connector", "drive", "read", "f2", "--out", out], turn)).data.saved).toMatchObject({ path: out, bytes: 7 });
    expect(readFileSync(out, "utf8")).toBe("PNGDATA");

    // 올리기는 허용하지 않았다.
    const report = file("보고서.md", "# 주간 보고\n\n- 완료 3건\n");
    expect((await relay(["connector", "drive", "upload", report], turn)).data.error).toMatchObject({ code: "CONNECTOR_DENIED" });
    expect(google.files.get("work@example.test")).toHaveLength(2);
    await relay(["connector", "grant", "자료 봇", "회사 드라이브", "--actions", "read,write"]);
    const uploaded = await relay(["connector", "drive", "upload", report, "--name", "주간 보고.md"], turn);
    expect(uploaded.data.file).toMatchObject({ name: "주간 보고.md" });
    expect(google.files.get("work@example.test")![2]).toMatchObject({ name: "주간 보고.md", content: "# 주간 보고\n\n- 완료 3건\n" });
    expect((await relay(["connector", "drive", "update", uploaded.data.file.id, file("새 보고서.md", "# 고친 보고\n")], turn)).code).toBe(0);
    expect(google.files.get("work@example.test")![2]!.content).toBe("# 고친 보고\n");
    // 거둔 뒤에는 쓰지 못한다.
    await relay(["connector", "revoke", "자료 봇", "회사 드라이브"]);
    expect((await relay(["connector", "drive", "search", "회의록"], turn)).data.error.message).toContain("이 봇에 준 Google Drive 계정이 없습니다");
  }, 180_000);
});
