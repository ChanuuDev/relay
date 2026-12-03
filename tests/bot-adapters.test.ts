import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileBlueprint, createDefaultGraph, type Blueprint, type BotDelivery } from "@relay/core";
import { BlueprintStore } from "../src/blueprint/blueprint.store";
import { defaultRunner, OrcaBotAdapter, type CommandRunner } from "../src/bots/orca.adapter";
import { BotRegistry } from "../src/bots/registry";
import { WebhookBotAdapter } from "../src/bots/webhook.adapter";
import { fixture, root } from "./helpers";

function sampleCompiled() {
  const bp: Blueprint = {
    id: "bp_adapter_test",
    slug: "adapter-test",
    title: "어댑터 검증 설계도",
    description: "",
    project: "my-app",
    graph: createDefaultGraph(() => `n_${Math.random().toString(36).slice(2, 8)}`),
    createdAt: 100,
    updatedAt: 200,
  };
  return compileBlueprint(bp, { notes: [], sessions: [] });
}

describe("OrcaBotAdapter", () => {
  test("status · bot list · bot chats · orchestration send(--body-file -) · reply를 정상 호출한다", async () => {
    const calls: Array<{ args: string[]; stdin?: string }> = [];
    const runner: CommandRunner = async (_cmd, args, options) => {
      calls.push({ args, stdin: options?.stdin });
      if (args[0] === "status") {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { reachable: true, appVersion: "1.4.285" } } }), stderr: "" };
      }
      if (args[0] === "bot" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ok: true,
            result: {
              bots: [
                { id: "bot-dev", name: "dev-bot", agent: "codex", paused: false, specialty: "백엔드 담당" },
                { id: "bot-paused", name: "review-bot", agent: "claude", paused: true, specialty: "리뷰 담당" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (args[0] === "bot" && args[1] === "chats" && args[2] === "open") {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { opened: true } }), stderr: "" };
      }
      if (args[0] === "bot" && args[1] === "chats") {
        const botName = args[args.indexOf("--bot") + 1];
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ok: true,
            result: {
              chats: [
                { id: `chat-${botName}`, title: "Home", home: true, closed: false, lastActivityAt: 1000, lastAsked: null, lastSaid: null },
                { id: "chat-new-1", title: "설계도 전달", home: false, closed: false, lastActivityAt: Date.now(), lastAsked: "체크리스트 확인", lastSaid: "모든 점검을 완료했습니다." },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "inbox") {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { messages: [] } }), stderr: "" };
      }
      if (args[0] === "orchestration" && args[1] === "send") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ ok: true, result: { chatId: "chat-new-1", messageId: "msg-42" } }),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "reply") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ ok: true, result: { messageId: "msg-43" } }),
          stderr: "",
        };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected" };
    };

    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner, deviceId: "dev_test", deviceName: "TestPC" });
    const health = await adapter.health();
    expect(health).toEqual({ ok: true, version: "1.4.285" });

    const bots = await adapter.discover();
    expect(bots).toHaveLength(2);
    expect(bots[0]).toMatchObject({ id: "orca:bot-dev", name: "dev-bot", status: "online", deviceName: "TestPC" });
    expect(bots[1]).toMatchObject({ id: "orca:bot-paused", name: "review-bot", status: "paused" });
    expect(bots[0]!.chats?.[0]?.title).toBe("Home");

    const compiled = sampleCompiled();
    const receipt = await adapter.deliver({
      deliveryId: "dlv_100",
      blueprintId: compiled.blueprintId,
      blueprintTitle: compiled.title,
      target: { adapterId: "orca", targetId: "orca:bot-dev", label: "dev-bot", options: { chat: "new", type: "handoff" } },
      subject: "설계도 전달",
      extraNote: "우선 검토 부탁드립니다.",
      deliveryStyle: "hybrid",
      compiled,
      options: { chat: "new", type: "handoff" },
    });
    expect(receipt.state).toBe("sent");
    expect(receipt.externalRef).toMatchObject({ chatId: "chat-new-1", messageId: "msg-42", sender: "relay:dlv_100" });

    const sendCall = calls.find((c) => c.args[0] === "orchestration" && c.args[1] === "send")!;
    expect(sendCall.args).toContain("--from");
    expect(sendCall.args).toContain("relay:dlv_100");
    expect(sendCall.args).not.toContain("--retry-request");
    expect(sendCall.args).toContain("--body-file");
    expect(sendCall.args).toContain("-");
    expect(sendCall.args).toContain("--chat");
    expect(sendCall.args).toContain("new");
    expect(sendCall.stdin).toContain("Relay Blueprint를 참조해 주세요.");
    expect(sendCall.stdin).toContain("우선 검토 부탁드립니다.");
    // 새 채팅 생성 시 Orca 탭에 바로 열도록 bot chats open을 호출한다.
    expect(calls.some((c) => c.args[0] === "bot" && c.args[1] === "chats" && c.args[2] === "open" && c.args[3] === "chat-new-1")).toBe(true);

    const delivery: BotDelivery = {
      id: "dlv_100", blueprintId: compiled.blueprintId, blueprintTitle: compiled.title, compiledHash: compiled.compiledHash,
      deliveryStyle: "hybrid", adapterId: "orca", targetId: "orca:bot-dev", targetName: "dev-bot", deviceId: "dev_test",
      subject: "설계도 전달", extraNote: "", options: { chat: "new" }, state: "sent",
      externalRef: receipt.externalRef ?? null, summary: receipt.summary ?? null, error: null, replies: [],
      createdAt: 1, updatedAt: 1,
    };
    const replyReceipt = await adapter.reply(delivery, "확인했습니다.");
    expect(replyReceipt.state).toBe("working");
    const replyCall = calls.at(-1)!;
    expect(replyCall.args).toContain("reply");
    expect(replyCall.args).toContain("--from");
    expect(replyCall.args).toContain("relay:dlv_100");
    expect(replyCall.args).toContain("--id");
    expect(replyCall.args).toContain("msg-42");
    expect(replyCall.stdin).toContain("확인했습니다.");
    expect(replyCall.stdin).toContain("relay inbox reply dlv_100");

    // checkDelivery: Orca 채팅의 lastSaid 응답을 감지해 finished 상태와 봇 답장을 기록한다.
    const checked = await adapter.checkDelivery(delivery);
    expect(checked).not.toBeNull();
    expect(checked!.state).toBe("finished");
    expect(checked!.reply?.from).toBe("bot");
    expect(checked!.reply?.text).toContain("모든 점검을 완료했습니다.");

    // openChat: --focus로 Orca 채팅 탭을 직접 연다.
    const opened = await adapter.openChat(delivery);
    expect(opened.ok).toBe(true);
    expect(calls.at(-1)!.args).toEqual(["bot", "chats", "open", "chat-new-1", "--bot", "dev-bot", "--focus", "--json"]);
  });

  test("allowedBots 필터와 실행 실패 처리", async () => {
    const runner: CommandRunner = async (_cmd, args) => {
      if (args[0] === "status") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { reachable: true } } }), stderr: "" };
      if (args[0] === "bot" && args[1] === "list") {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "b1", name: "alpha-bot" }, { id: "b2", name: "beta-bot" }] } }), stderr: "" };
      }
      if (args[0] === "bot" && args[1] === "chats") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { chats: [] } }), stderr: "" };
      return { exitCode: 1, stdout: "", stderr: "bot unreachable" };
    };
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca", allowedBots: ["alpha-bot"] }, runner });
    const bots = await adapter.discover();
    expect(bots.map((b) => b.name)).toEqual(["alpha-bot"]);

    const receipt = await adapter.deliver({
      deliveryId: "dlv_fail", blueprintId: "bp_1", blueprintTitle: "t",
      target: { adapterId: "orca", targetId: "orca:b1" },
      subject: "s", extraNote: "", deliveryStyle: "link", compiled: sampleCompiled(), options: {},
    });
    expect(receipt.state).toBe("failed");
    expect(receipt.error).toContain("bot unreachable");
  });

  test("defaultRunner는 존재하지 않는 실행 파일에서 예외 대신 실패 코드를 돌려주고, Windows 콘솔 없는 부모에서도 새 콘솔 창을 띄우지 않는다", async () => {
    const missing = await defaultRunner("nonexistent-orca-binary-relay-test-9999", ["status", "--json"]);
    expect(missing.exitCode).toBe(-1);

    if (process.platform !== "win32") return;
    // 콘솔이 없는 백그라운드 프로세스(detached + windowsHide)에서 defaultRunner로 콘솔 프로그램(powershell.exe)을 실행해도
    // CREATE_NO_WINDOW가 적용되어 GetConsoleWindow() == 0(Windows Terminal 팝업 없음)이어야 한다.
    const outFile = path.join(tmpdir(), `relay-orca-hide-${process.pid}-${Date.now()}.json`);
    const psCheck = 'Add-Type -Name K -Namespace W -MemberDefinition "[DllImport(""kernel32.dll"")] public static extern IntPtr GetConsoleWindow(); [DllImport(""kernel32.dll"")] public static extern uint GetConsoleProcessList(uint[] list, uint count);"; $arr = New-Object uint[] 8; $n = [W.K]::GetConsoleProcessList($arr, 8); $hwnd = [W.K]::GetConsoleWindow().ToInt64(); Write-Output "hwnd=$hwnd count=$n"';
    const adapterPath = path.join(root, "src", "bots", "orca.adapter.ts").replace(/\\/g, "/");
    const script = `import { writeFileSync } from "node:fs"; import { defaultRunner } from ${JSON.stringify(adapterPath)}; const res = await defaultRunner("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", process.env.RELAY_TEST_PS!]); writeFileSync(process.env.RELAY_TEST_OUT!, JSON.stringify(res));`;
    try {
      const child = spawn(process.execPath, ["-e", script], {
        detached: true,
        windowsHide: true,
        stdio: "ignore",
        env: { ...process.env, RELAY_TEST_PS: psCheck, RELAY_TEST_OUT: outFile },
      });
      child.unref();
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline && (!existsSync(outFile) || readFileSync(outFile, "utf8").length === 0)) {
        await Bun.sleep(100);
      }
      expect(existsSync(outFile)).toBe(true);
      const res = JSON.parse(readFileSync(outFile, "utf8")) as { exitCode: number; stdout: string };
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe("hwnd=0 count=0");
    } finally {
      rmSync(outFile, { force: true });
    }
  });
});

describe("WebhookBotAdapter & BotRegistry", () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(() => { f.close(); });

  test("다중 어댑터를 병렬 통합하고 대상 어댑터로 전달한다", async () => {
    const store = new BlueprintStore(f.db);
    const saved = store.saveProfile({
      adapterId: "webhook", name: "hook-bot", url: "https://hooks.example.com/receive",
      authHeader: "X-Bot-Key", authToken: "demo-secret",
    });

    const sentPayloads: Array<{ url: string; headers: Headers; body: string }> = [];
    const mockFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sentPayloads.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ ok: true, id: "wh-1", reply: "확인됨" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    const orcaRunner: CommandRunner = async (_c, args) => {
      if (args[0] === "status") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { reachable: true, appVersion: "1.4.285" } } }), stderr: "" };
      if (args[0] === "bot" && args[1] === "list") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "o1", name: "orca-dev", paused: false }] } }), stderr: "" };
      return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { chats: [] } }), stderr: "" };
    };

    const registry = new BotRegistry(
      [new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orcaRunner }), new WebhookBotAdapter(store, mockFetch)],
      () => store.listProfiles(),
    );

    const list = await registry.list(true);
    expect(list.adapters.map((a) => a.id)).toEqual(["orca", "webhook"]);
    expect(list.items.map((b) => b.name)).toEqual(["orca-dev", "hook-bot"]);

    const receipt = await registry.deliver({
      deliveryId: "dlv_wh", blueprintId: "bp_adapter_test", blueprintTitle: "어댑터 검증 설계도",
      target: { adapterId: "webhook", targetId: `webhook:${saved.id}` },
      subject: "훅 전달", extraNote: "메모 참고", deliveryStyle: "hybrid", compiled: sampleCompiled(), options: {},
    });
    expect(receipt.state).toBe("sent");
    expect(receipt.reply?.text).toBe("확인됨");
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]!.headers.get("x-bot-key")).toBe("demo-secret");
  });
});
