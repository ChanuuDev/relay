import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  pcChatRequest, SYSTEM_ACCOUNT_ID,
  type AgentAccountsResponse, type AgentAccountSelectResponse, type AgentAccountSnapshotResponse, type RateLimitResumeResponse,
} from "@relay/core";
import {
  AccountManager, ensureCodexFileCredStore, parseAntigravityStatus, parseLoginHints, probeClaudeDir, probeCodexDir, probeGrokDir,
  type OsCredentialStore,
} from "../src/bots/native/accounts";
import { createNativeBots } from "../src/bots/native/index";
import { parseRateLimitReset, saysRateLimited } from "../src/bots/native/progress";
import { BotRunner } from "../src/bots/native/runner";
import { NativeBotStore } from "../src/bots/native/store";
import { handler } from "../src/web/server";
import { cleanup, fixture, temporary } from "./helpers";

function jwt(payload: Record<string, unknown>): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.sig`;
}

function makeFakeOsStore() {
  let activeBlob: string | null = null;
  let activeEmail: string | undefined;
  const store: OsCredentialStore = {
    snapshotAntigravity(file: string): boolean {
      if (activeBlob === null) return false;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, activeBlob, "utf8");
      return true;
    },
    restoreAntigravity(file: string): void {
      const content = readFileSync(file, "utf8");
      activeBlob = content;
      const parsed = JSON.parse(content) as { email?: string };
      activeEmail = parsed.email;
    },
  };
  return {
    store,
    setOs(email: string, token = "tok") {
      activeEmail = email;
      activeBlob = JSON.stringify({ email, token });
    },
    readStatus: () => ({ signedIn: Boolean(activeEmail), ...(activeEmail ? { email: activeEmail } : {}) }),
    currentBlob: () => activeBlob,
  };
}

describe("다중 계정 관리 (4종 에이전트)", () => {
  let dir: string;
  let home: string;

  beforeEach(() => {
    dir = temporary();
    home = path.join(dir, "home");
    mkdirSync(path.join(home, ".claude", "skills"), { recursive: true });
    mkdirSync(path.join(home, ".codex", "skills"), { recursive: true });
    mkdirSync(path.join(home, ".grok", "skills"), { recursive: true });
  });

  afterEach(() => cleanup(dir));

  test("4종 에이전트의 계정 메타데이터와 로그인 힌트를 안전하게 파싱한다", () => {
    writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "secret", accountUuid: "u-1", organizationUuid: "o-1", subscriptionType: "max" },
    }));
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({
      oauthAccount: { emailAddress: "work@example.com", accountUuid: "u-1", organizationUuid: "o-1" },
    }));
    expect(probeClaudeDir(path.join(home, ".claude"), home)).toEqual({
      signedIn: true, email: "work@example.com", plan: "max", accountKey: "u-1/o-1",
    });

    writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        account_id: "acct-codex-1",
        id_token: jwt({ email: "dev@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } }),
      },
    }));
    expect(probeCodexDir(path.join(home, ".codex"))).toEqual({
      signedIn: true, email: "dev@example.com", plan: "pro", accountKey: "acct-codex-1",
    });

    writeFileSync(path.join(home, ".grok", "auth.json"), JSON.stringify({
      "https://auth.x.ai::1": { user_id: "gx-1", team_id: "t-1", email: "grok@example.com", auth_mode: "oauth", key: "k" },
    }));
    expect(probeGrokDir(path.join(home, ".grok"))).toEqual({
      signedIn: true, email: "grok@example.com", plan: "oauth", accountKey: "gx-1/t-1",
    });

    expect(parseAntigravityStatus("Signed in as user@example.com (Google OAuth).")).toEqual({
      signedIn: true, email: "user@example.com",
    });
    expect(parseLoginHints("Open https://auth.openai.com/activate and enter code ABCD-1234")).toEqual({
      url: "https://auth.openai.com/activate", code: "ABCD-1234",
    });
    expect(ensureCodexFileCredStore('model = "gpt-5"\n')).toContain('cli_auth_credentials_store = "file"');
    expect(ensureCodexFileCredStore('cli_auth_credentials_store = "keyring"\n')).toBe('cli_auth_credentials_store = "file"\n');
  });

  test("Claude·Codex·Grok 스냅샷 저장·격리 환경·전환·이름 변경·삭제가 동작한다", () => {
    mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
    mkdirSync(path.join(home, ".codex", "sessions"), { recursive: true });
    writeFileSync(path.join(home, ".claude", "settings.json"), '{"theme":"dark"}');
    writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "tok-a", accountUuid: "u-a", organizationUuid: "o-a", subscriptionType: "max" },
    }));
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@example.com" } }));

    writeFileSync(path.join(home, ".codex", "config.toml"), 'model = "gpt-5"\n');
    writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({
      tokens: { account_id: "c-1", id_token: jwt({ email: "c1@example.com" }) },
    }));

    writeFileSync(path.join(home, ".grok", "auth.json"), JSON.stringify({
      "k": { user_id: "g-1", email: "g1@example.com", auth_mode: "oauth" },
    }));

    const mgr = new AccountManager({ dataDirectory: dir, userHome: home, readAntigravityStatus: () => ({ signedIn: false }) });

    // Claude 스냅샷 → 격리 폴더에 설정 복사, CLAUDE_CONFIG_DIR 주입
    const c1 = mgr.snapshotCurrent("claude", { label: "회사 클로드" });
    expect(c1.account.active).toBe(true);
    expect(c1.account.email).toBe("a@example.com");
    const claudeEnv = mgr.envFor("claude");
    expect(claudeEnv.CLAUDE_CONFIG_DIR).toBe(mgr.accountDir("claude", c1.account.id));
    expect(existsSync(path.join(claudeEnv.CLAUDE_CONFIG_DIR!, "settings.json"))).toBe(true);
    expect(existsSync(path.join(claudeEnv.CLAUDE_CONFIG_DIR!, "projects"))).toBe(false);

    // 두 번째 Claude 계정 스냅샷
    writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "tok-b", accountUuid: "u-b", organizationUuid: "o-b", subscriptionType: "pro" },
    }));
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "b@example.com" } }));
    const c2 = mgr.snapshotCurrent("claude", { label: "개인 클로드" });
    expect(mgr.selectedId("claude")).toBe(c2.account.id);
    expect(mgr.accountScope("claude").scope).not.toBeNull();

    // 이메일로 전역 전환
    const switched = mgr.select("claude", "a@example.com");
    expect(switched.selectedId).toBe(c1.account.id);

    // 이름 변경 및 system 복귀
    mgr.rename("claude", c1.account.id, "메인 클로드");
    expect(mgr.view("claude").accounts.find((a) => a.id === c1.account.id)?.label).toBe("메인 클로드");
    mgr.select("claude", SYSTEM_ACCOUNT_ID);
    expect(mgr.envFor("claude")).toEqual({});

    // Codex config.toml에 file 저장소 강제 및 CODEX_HOME 격리
    const x1 = mgr.snapshotCurrent("codex", { label: "코덱스1" });
    const codexEnv = mgr.envFor("codex");
    expect(codexEnv.CODEX_HOME).toBe(mgr.accountDir("codex", x1.account.id));
    expect(existsSync(path.join(codexEnv.CODEX_HOME!, "sessions"))).toBe(false);
    expect(readFileSync(path.join(codexEnv.CODEX_HOME!, "config.toml"), "utf8")).toContain('cli_auth_credentials_store = "file"');

    // Grok GROK_HOME 격리
    const g1 = mgr.snapshotCurrent("grok", { label: "그록1" });
    expect(mgr.envFor("grok").GROK_HOME).toBe(mgr.accountDir("grok", g1.account.id));

    // 삭제 및 system 삭제 거부
    expect(() => mgr.remove("claude", SYSTEM_ACCOUNT_ID)).toThrow("시스템 기본 계정");
    mgr.remove("claude", c2.account.id);
    expect(mgr.view("claude").accounts.some((a) => a.id === c2.account.id)).toBe(false);
  });

  test("Antigravity는 OS 자격 증명을 스냅샷하고 전환 시 OS 전역 로그인을 교체한다", () => {
    const fakeOs = makeFakeOsStore();
    const mgr = new AccountManager({
      dataDirectory: dir, userHome: home, osStore: fakeOs.store, readAntigravityStatus: fakeOs.readStatus,
    });

    fakeOs.setOs("one@gmail.com", "tok-1");
    const a1 = mgr.snapshotCurrent("antigravity", { label: "구글1" });
    expect(a1.account.email).toBe("one@gmail.com");
    expect(a1.engine.globalSwitch).toBe(true);

    fakeOs.setOs("two@gmail.com", "tok-2");
    const a2 = mgr.snapshotCurrent("antigravity", { label: "구글2" });
    expect(a2.account.email).toBe("two@gmail.com");

    // 현재 OS에서 two@gmail.com 토큰이 갱신되었다고 가정하고 one@gmail.com으로 전환
    fakeOs.setOs("two@gmail.com", "tok-2-refreshed");
    mgr.select("antigravity", a1.account.id);
    expect(fakeOs.readStatus().email).toBe("one@gmail.com");
    // 전환 전에 two@gmail.com의 갱신된 토큰이 스냅샷에 반영되었는지 확인
    expect(readFileSync(path.join(mgr.accountDir("antigravity", a2.account.id), "credential.dat"), "utf8")).toContain("tok-2-refreshed");

    // 현재 OS 활성 계정은 삭제 불가, 다른 계정은 삭제 가능
    expect(() => mgr.remove("antigravity", a1.account.id)).toThrow("현재 OS에 로그인된 Antigravity 계정");
    mgr.remove("antigravity", a2.account.id);
    expect(mgr.view("antigravity").accounts.some((a) => a.id === a2.account.id)).toBe(false);
  });
});

describe("한도 도달 자동 대기·재시작 및 계정 전환 재개", () => {
  let f: ReturnType<typeof fixture>;

  beforeEach(() => { f = fixture(); });
  afterEach(() => f.close());

  test("오류 글에서 한도 여부와 리셋 시각을 파싱한다", () => {
    const now = Date.parse("2026-12-15T06:00:00Z");
    expect(saysRateLimited("API Error: 429 Too Many Requests")).toBe(true);
    expect(saysRateLimited("사용량 한도에 도달했습니다")).toBe(true);
    expect(saysRateLimited("차례 수 한도에 닿아 멈췄습니다.")).toBe(false);
    expect(parseRateLimitReset("Claude AI usage limit reached|1797319200", now)).toBe(1797319200);
    expect(parseRateLimitReset("Please try again in 15 minutes", now)).toBe(Math.floor(now / 1000) + 900);
    expect(parseRateLimitReset("30분 후 다시 시도하세요", now)).toBe(Math.floor(now / 1000) + 1800);
    expect(parseRateLimitReset("Rate limited until 2026-12-15T08:30:00Z", now)).toBe(Math.floor(Date.parse("2026-12-15T08:30:00Z") / 1000));
  });

  test("한도에 걸리면 실패로 끝내지 않고 대기하다가 토큰 충전 시 자동으로 재시작한다", async () => {
    const store = new NativeBotStore(f.db);
    const bot = store.create({ name: "테스터", description: "", engine: "claude", model: "claude-opus-5-6", effort: null, level: "read", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true });
    const flag = path.join(f.dir, "phase.txt");
    writeFileSync(flag, "limit");
    const fakeCli = path.join(f.dir, "fake-claude.mjs");
    const userHome = path.join(f.dir, "user");
    const settings = (dir: string, account: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ account }));
    };
    settings(path.join(userHome, ".claude"), "system");
    writeFileSync(fakeCli, `
      import { readFileSync } from "node:fs";
      import path from "node:path";
      const phase = readFileSync(${JSON.stringify(flag)}, "utf8").trim();
      const home = process.env.CLAUDE_CONFIG_DIR;
      if (path.dirname(home) !== path.join(process.env.RELAY_DATA_DIR, "local", "claude")) throw Error("개인 폴더 사용");
      const cfg = JSON.parse(readFileSync(path.join(home, "settings.json"), "utf8")).account;
      if (phase === "limit") {
        console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } }));
        console.log(JSON.stringify({ type: "result", subtype: "error", is_error: true, result: "You've hit your limit" }));
        process.exit(1);
      } else {
        console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", model: "claude-opus" }));
        console.log(JSON.stringify({ type: "assistant", message: { model: "claude-opus", content: [{ type: "text", text: "복구됨:" + cfg }] } }));
        console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "복구됨:" + cfg, num_turns: 1 }));
        process.exit(0);
      }
    `);

    let currentAccount = "system";
    let tokensReplenished = false;
    const runner = new BotRunner({
      store,
      botsDirectory: path.join(f.dir, "bots"),
      dataDirectory: f.dir,
      tickMs: 40,
      idleMs: 60,
      rateLimitPollMs: 80,
      env: { ...process.env, RELAY_USER_HOME: userHome, CLAUDE_CONFIG_DIR: undefined },
      shimCommand: [process.execPath, "run", path.resolve("src/index.ts"), "bot-run"],
      accountEnv: (): Record<string, string> => (currentAccount === "system" ? {} : { CLAUDE_CONFIG_DIR: currentAccount }),
      accountMeta: () => ({ id: currentAccount, label: currentAccount === "system" ? "시스템 기본" : "전환 계정" }),
      probeUsage: async () => ({
        engine: "claude",
        // 다른 모델의 7일 한도가 차 있어도 이 봇의 차례는 기다리지 않는다.
        windows: [{ label: "5시간", ratio: tokensReplenished ? 0.1 : 1, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, { label: "7일", ratio: 1, resetsAt: Math.floor(Date.now() / 1000) + 86_400, group: "Fable" }],
        at: Date.now(),
      }),
    });
    runner.start();
    try {
      const created = runner.enqueue({
        bot, threadId: "cht_rl_1", sessionId: "00000000-0000-4000-8000-000000000001", resume: false,
        plan: () => ({ command: process.execPath, cwd: f.dir, attempts: [{ args: [fakeCli], text: "안녕", sessionId: "00000000-0000-4000-8000-000000000001" }] }),
      });

      // 1) 한도 도달 → queued + activity.rateLimit 상태로 대기 (failed 아님)
      const deadline1 = Date.now() + 8_000;
      let waitingRun = store.run(created.id);
      while (Date.now() < deadline1 && !(waitingRun?.state === "queued" && waitingRun.activity?.rateLimit)) {
        await Bun.sleep(50);
        waitingRun = store.run(created.id);
      }
      expect(waitingRun?.state).toBe("queued");
      expect(waitingRun?.activity?.rateLimit?.engine).toBe("claude");
      expect(waitingRun?.activity?.waiting).toContain("사용량 한도에 도달했습니다");

      // 2) 토큰이 충전되었다고 응답하면 자동으로 재시작되어 done으로 끝난다
      writeFileSync(flag, "ok");
      tokensReplenished = true;
      const deadline2 = Date.now() + 8_000;
      let doneRun = store.run(created.id);
      while (Date.now() < deadline2 && doneRun?.state !== "done") {
        await Bun.sleep(50);
        doneRun = store.run(created.id);
      }
      expect(doneRun?.state).toBe("done");
      expect(doneRun?.reply).toBe("복구됨:system");

      // 3) 계정 전환 후 즉시 재개(resumeRateLimited)하면 새 계정 환경변수로 재시작된다
      writeFileSync(flag, "limit");
      tokensReplenished = false;
      const run2 = runner.enqueue({
        bot, threadId: "cht_rl_2", sessionId: "00000000-0000-4000-8000-000000000002", resume: false,
        plan: () => ({ command: process.execPath, cwd: f.dir, attempts: [{ args: [fakeCli], text: "안녕2", sessionId: "00000000-0000-4000-8000-000000000002" }] }),
      });
      const deadline3 = Date.now() + 8_000;
      let waiting2 = store.run(run2.id);
      while (Date.now() < deadline3 && !(waiting2?.state === "queued" && waiting2.activity?.rateLimit)) {
        await Bun.sleep(50);
        waiting2 = store.run(run2.id);
      }
      expect(waiting2?.activity?.rateLimit?.engine).toBe("claude");

      currentAccount = path.join(f.dir, "acc-switched");
      settings(currentAccount, "switched");
      writeFileSync(flag, "ok");
      expect(runner.resumeRateLimited({ threadId: "cht_rl_2" })).toBe(1);
      const deadline4 = Date.now() + 8_000;
      let done2 = store.run(run2.id);
      while (Date.now() < deadline4 && done2?.state !== "done") {
        await Bun.sleep(50);
        done2 = store.run(run2.id);
      }
      expect(done2?.state).toBe("done");
      expect(done2?.reply).toBe("복구됨:switched");
    } finally {
      runner.close();
    }
  });

  test("계정 API와 PC 브리지 경로가 정상 동작한다", async () => {
    expect(pcChatRequest("GET", "/api/v1/bots/native/accounts")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts")).toBe(false);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/select")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/snapshot")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/login")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/login/cancel")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/rename")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/accounts/delete")).toBe(true);
    expect(pcChatRequest("POST", "/api/v1/bots/native/rate-limit/resume")).toBe(true);
    // 스페이스: 목록·만들기, 고치기·지우기(POST), 고를 봇 읽기(GET), 채팅 옮기기(POST).
    for (const [method, route, allowed] of [
      ["GET", "/api/v1/chats/spaces", true], ["POST", "/api/v1/chats/spaces", true], ["POST", "/api/v1/chats/spaces/spc_1", true], ["GET", "/api/v1/chats/spaces/spc_1", false],
      ["POST", "/api/v1/chats/spaces/spc_1/delete", true], ["GET", "/api/v1/chats/spaces/spc_1/targets", true], ["POST", "/api/v1/chats/spaces/spc_1/targets", false],
      ["POST", "/api/v1/chats/cht_1/space", true], ["GET", "/api/v1/chats/cht_1/space", false], ["POST", "/api/v1/chats/spaces/spc_1/open", false],
    ] as const) expect([method, route, pcChatRequest(method, route)]).toEqual([method, route, allowed]);
    // 대화방: 목록·만들기, 읽기(GET)·고치기(POST), 지우기·말하기·안건(POST). 봇의 `/self`는 그 PC의 CLI만 쓴다.
    for (const [method, route, allowed] of [
      ["GET", "/api/v1/chats/rooms", true], ["POST", "/api/v1/chats/rooms", true], ["GET", "/api/v1/chats/rooms/room_1", true], ["POST", "/api/v1/chats/rooms/room_1", true],
      ["POST", "/api/v1/chats/rooms/room_1/delete", true], ["POST", "/api/v1/chats/rooms/room_1/messages", true], ["GET", "/api/v1/chats/rooms/room_1/messages", false],
      ["POST", "/api/v1/chats/rooms/room_1/agendas", true], ["POST", "/api/v1/chats/rooms/room_1/agendas/agd_1/close", true], ["GET", "/api/v1/chats/rooms/room_1/agendas/agd_1/close", false],
      ["POST", "/api/v1/chats/rooms/self", false], ["GET", "/api/v1/chats/rooms/self", false], ["POST", "/api/v1/chats/rooms/room_1/agendas/agd_1", false], ["POST", "/api/v1/chats/rooms/room_1/open", false],
    ] as const) expect([method, route, pcChatRequest(method, route)]).toEqual([method, route, allowed]);

    const home = path.join(f.dir, "home");
    mkdirSync(path.join(home, ".claude"), { recursive: true });
    writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "t", accountUuid: "u1", organizationUuid: "o1" },
    }));
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "api@example.com" } }));

    const native = createNativeBots(f.config, f.db, {
      launch: false, userHome: home, readAntigravityStatus: () => ({ signedIn: false }),
      resolveCli: () => ({ path: "fake" }), readVersion: async () => "2.1.341",
    });
    const handle = handler(f.service, f.config, { nativeBots: native });
    const host = `127.0.0.1:${f.config.webPort}`;
    const origin = `http://${host}`;
    const call = (method: string, pathname: string, body?: unknown) => Promise.resolve(handle(new Request(`${origin}${pathname}`, {
      method, headers: { Host: host, Origin: origin, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })));

    const listRes = await call("GET", "/api/v1/bots/native/accounts");
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as AgentAccountsResponse;
    expect(list.engines.map((e) => e.engine)).toEqual(["claude", "codex", "antigravity", "grok"]);

    const snapRes = await call("POST", "/api/v1/bots/native/accounts/snapshot", { engine: "claude", label: "API계정" });
    expect(snapRes.status).toBe(201);
    const snap = await snapRes.json() as AgentAccountSnapshotResponse;
    expect(snap.account.label).toBe("API계정");

    const selRes = await call("POST", "/api/v1/bots/native/accounts/select", { engine: "claude", account: "system" });
    expect(selRes.status).toBe(200);
    expect((await selRes.json() as AgentAccountSelectResponse).engine.selectedId).toBe("system");

    const resumeRes = await call("POST", "/api/v1/bots/native/rate-limit/resume", { engine: "claude" });
    expect(resumeRes.status).toBe(200);
    expect((await resumeRes.json() as RateLimitResumeResponse).resumed).toBe(0);

    const delRes = await call("POST", "/api/v1/bots/native/accounts/delete", { engine: "claude", account: snap.account.id });
    expect(delRes.status).toBe(200);
  });
});
