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

/** 채팅 시험용 가짜 Orca: 읽기·기다리기 응답을 차례로 내주고 부른 명령을 적는다. */
function fakeChatOrca(script: { reads?: Array<Record<string, unknown> | { error: { code: string; message: string } } | null>; waits?: Array<Record<string, unknown> | null>; send?: Record<string, unknown>; create?: Record<string, unknown>; chats?: unknown[] } = {}) {
  const calls: Array<{ args: string[]; stdin?: string }> = [];
  const reads = [...(script.reads ?? [])];
  const waits = [...(script.waits ?? [])];
  const ok = (result: unknown) => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const runner: CommandRunner = async (_cmd, args, options) => {
    calls.push({ args, stdin: options?.stdin });
    if (args[0] === "orchestration" && args[1] === "send") return ok(script.create ?? { message: { id: "msg_1", to_handle: "orca_session_id:chat-1" } });
    if (args[0] === "agent" && args[1] === "send") return script.send && "error" in script.send
      ? { exitCode: 0, stdout: JSON.stringify({ ok: false, error: script.send.error }), stderr: "" }
      : ok(script.send ?? { status: "accepted", receipt: { requestId: "req-1" } });
    if (args[0] === "agent" && args[1] === "read") {
      const next = reads.length > 1 ? reads.shift() : reads[0];
      if (next === null || next === undefined) return { exitCode: 1, stdout: "", stderr: "connect ECONNREFUSED" };
      if ("error" in next) return { exitCode: 0, stdout: JSON.stringify({ ok: false, error: next.error }), stderr: "" };
      return ok(next);
    }
    if (args[0] === "agent" && args[1] === "wait") {
      const next = waits.length > 1 ? waits.shift() : waits[0];
      if (!next) return { exitCode: 1, stdout: "", stderr: "unknown request" };
      return { exitCode: next.status === "done" ? 0 : next.status === "timed_out" ? 2 : 1, stdout: JSON.stringify({ ok: true, result: next }), stderr: "" };
    }
    if (args[0] === "bot" && args[1] === "chats" && args[2] === "open") return ok({ opened: true });
    if (args[0] === "bot" && args[1] === "chats") return ok({ chats: script.chats ?? [] });
    return ok({});
  };
  return { calls, runner, of: (name: string) => calls.filter((call) => call.args.slice(0, 2).join(" ") === name) };
}

const user = (text: string) => ({ kind: "message", role: "user", text });
const bot = (text: string) => ({ kind: "message", role: "assistant", text });
const tool = (name: string) => ({ kind: "tool", name, state: "completed" });
const envelope = (body: string) => `──── From: RELAY:CHT_1 (relay:cht_1) (handoff) ────\nSubject: 제목\n${body}\n\n[Payload: {"botRequest":{}}]\n[Reply: orca orchestration reply --id msg_1]`;

describe("OrcaBotAdapter 채팅", () => {
  const target = { targetId: "orca:bot-1", label: "Relay 봇" };
  const base = { threadId: "cht_1", messageId: "msg_a", target, title: "배포 절차 정리", history: [] };

  test("첫 말은 새 채팅을 만들고 채팅 ID와 보낸 글의 머리를 남긴다", async () => {
    const orca = fakeChatOrca();
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner, now: () => 5_000 });
    const receipt = await adapter.chatSend({ ...base, text: "배포 절차를   표로\n정리해 주세요", externalRef: null });
    expect(receipt).toEqual({
      state: "working",
      externalRef: { chatId: "chat-1", botId: "bot-1", botName: "Relay 봇", sender: "relay:cht_1", sentAt: 5_000, head: "배포 절차를 표로 정리해 주세요", messageId: "msg_1" },
    });
    expect(orca.calls).toHaveLength(1);
    expect(orca.calls[0]!.args).toEqual(["orchestration", "send", "--from", "relay:cht_1", "--to", "bot:bot-1", "--type", "handoff", "--subject", "배포 절차 정리", "--chat", "new", "--body-file", "-", "--json", "--full"]);
    expect(orca.calls[0]!.stdin).toBe("배포 절차를   표로\n정리해 주세요");
  });

  test("응답에 채팅 ID가 없으면 방금 생긴 채팅을 제목으로 찾고, 그래도 없으면 실패를 알린다", async () => {
    const found = fakeChatOrca({ create: { message: { id: "msg_2" } }, chats: [{ id: "chat-9", title: "배포 절차 정리", lastActivityAt: 5_100 }] });
    const receipt = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: found.runner, now: () => 5_000 }).chatSend({ ...base, text: "안녕", externalRef: null });
    expect(receipt.externalRef?.chatId).toBe("chat-9");

    const missing = fakeChatOrca({ create: {} });
    const failed = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: missing.runner }).chatSend({ ...base, text: "안녕", externalRef: null });
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("채팅 ID를 받지 못했습니다");
  });

  test("답을 쓰는 동안에는 진행 과정(도구·중간 글)만 돌려준다", async () => {
    const orca = fakeChatOrca({ reads: [{ state: "working", entries: [user(envelope("배포 절차를 표로 정리해 주세요")), tool("Skill"), bot("파일을 살펴보겠습니다."), { kind: "tool", name: "Bash", state: "running" }] }] });
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner });
    const update = await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "배포 절차를 표로 정리해 주세요" } });
    expect(update).toEqual({ state: "working", text: "", activity: {
      tools: 2, lastTool: "Bash", notes: ["파일을 살펴보겠습니다."], errors: [],
      // 도구와 중간 글은 일어난 순서대로 걸음에 남는다. 화면이 이것을 펼쳐 보인다.
      steps: [{ kind: "tool", name: "Skill", state: "done" }, { kind: "note", text: "파일을 살펴보겠습니다." }, { kind: "tool", name: "Bash", state: "running" }],
    } });
    expect(orca.calls[0]!.args).toEqual(["agent", "read", "orca_session_id:chat-1", "--limit", "60", "--json"]);
    expect(orca.of("agent wait")).toHaveLength(0);
  });

  test("내 말이 아직 채팅에 보이지 않으면 기다린다", async () => {
    const orca = fakeChatOrca({ reads: [{ state: "done", entries: [user("앞선 다른 말"), bot("앞선 답")] }] });
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner });
    const update = await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "배포 절차를 표로 정리해 주세요" } });
    expect(update).toEqual({ state: "working", text: "", activity: { tools: 0, notes: [], errors: [], steps: [] } });
  });

  test("첫 말은 내 말이 마지막 사용자 말이고 상태가 done이면 끝난다: 마지막 글이 답, 앞의 글은 진행 과정", async () => {
    const orca = fakeChatOrca({ reads: [{ state: "done", entries: [user(envelope("배포 절차를 표로 정리해 주세요")), bot("확인해 보겠습니다."), tool("Read"), bot("| 단계 | 명령 |\n|---|---|\n| 1 | build |")] }] });
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner });
    const update = await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "배포 절차를 표로 정리해 주세요" } });
    expect(update).toEqual({ state: "done", text: "| 단계 | 명령 |\n|---|---|\n| 1 | build |", activity: { tools: 1, lastTool: "Read", notes: ["확인해 보겠습니다."], errors: [], steps: [{ kind: "note", text: "확인해 보겠습니다." }, { kind: "tool", name: "Read", state: "done" }] } });
  });

  test("이어 말하기는 agent send로 보내고 요청 ID를 남긴다. 줄표로 시작하는 글도 --text 값으로 간다", async () => {
    const orca = fakeChatOrca({ send: { status: "accepted", receipt: { requestId: "req-7" } } });
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner, now: () => 9_000 });
    const receipt = await adapter.chatSend({ ...base, text: "- 첫째\n- 둘째", externalRef: { chatId: "chat-1", botId: "bot-1", botName: "Relay 봇", sender: "relay:cht_1", requestId: "req-old", mark: "3:1:0", markAt: 1 } });
    expect(receipt).toEqual({
      state: "working",
      externalRef: { chatId: "chat-1", botId: "bot-1", botName: "Relay 봇", sender: "relay:cht_1", sentAt: 9_000, head: "- 첫째 - 둘째", requestId: "req-7" },
    });
    expect(orca.calls[0]!.args).toEqual(["agent", "send", "--id", "orca_session_id:chat-1", "--text", "- 첫째\n- 둘째", "--json"]);
  });

  test("같은 글을 두 번 보내도 앞 차례의 답과 헷갈리지 않는다: 요청이 끝난 것을 확인한 뒤 다시 읽는다", async () => {
    const stale = { state: "done", entries: [user("계속"), bot("첫 번째 답")] };
    const fresh = { state: "done", entries: [user("계속"), bot("첫 번째 답"), user("계속"), tool("Bash"), bot("두 번째 답")] };
    const ref = { chatId: "chat-1", head: "계속", requestId: "req-2" };

    const waiting = fakeChatOrca({ reads: [stale], waits: [{ status: "timed_out" }] });
    const first = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: waiting.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref });
    expect(first?.state).toBe("working");
    expect(waiting.of("agent wait")[0]!.args).toEqual(["agent", "wait", "req-2", "--timeout", "1", "--json"]);

    const ended = fakeChatOrca({ reads: [stale, fresh], waits: [{ status: "done", outcome: "success" }] });
    const second = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: ended.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref });
    expect(second).toEqual({ state: "done", text: "두 번째 답", activity: { tools: 1, lastTool: "Bash", notes: [], errors: [], steps: [{ kind: "tool", name: "Bash", state: "done" }] } });
    expect(ended.of("agent read")).toHaveLength(2);
  });

  test("요청이 성공으로 끝나지 않았거나 봇이 받지 않았으면 실패로 남긴다", async () => {
    const ref = { chatId: "chat-1", head: "테스트 돌려 줘", requestId: "req-3" };
    const turn = { state: "done", entries: [user("테스트 돌려 줘"), { kind: "error", text: "Permission to use Bash has been denied." }] };
    const broken = fakeChatOrca({ reads: [turn], waits: [{ status: "done", outcome: "error" }] });
    const update = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: broken.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref });
    expect(update?.state).toBe("failed");
    expect(update?.error).toBe("봇이 답을 끝내지 못했습니다 (error). Permission to use Bash has been denied.");
    expect(update?.activity.steps).toEqual([{ kind: "error", text: "Permission to use Bash has been denied." }]);

    const refused = fakeChatOrca({ reads: [turn], waits: [{ status: "refused" }] });
    expect((await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: refused.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref }))?.error).toBe("봇이 이 말을 받지 않았습니다.");

    const fenced = fakeChatOrca({ reads: [turn], waits: [{ status: "fenced" }] });
    expect((await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: fenced.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref }))?.state).toBe("failed");

    // 요청을 확인할 수 없으면(unproven) 읽은 상태로 판단한다.
    const unproven = fakeChatOrca({ reads: [{ state: "done", entries: [user("테스트 돌려 줘"), bot("통과했습니다.")] }], waits: [{ status: "unproven" }] });
    expect(await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: unproven.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: ref }))
      .toEqual({ state: "done", text: "통과했습니다.", activity: { tools: 0, notes: [], errors: [], steps: [] } });
  });

  test("봇이 NO_REPLY로 끝내면 답 없이 끝난 것으로 남긴다", async () => {
    const orca = fakeChatOrca({ reads: [{ state: "done", entries: [user("고마워요"), bot("NO_REPLY")] }] });
    const update = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "고마워요" } });
    expect(update).toEqual({ state: "done", text: "", activity: { tools: 0, notes: [], errors: [], steps: [] } });
  });

  test("내 말이 읽은 창 밖으로 밀려난 긴 차례는 창 전체를 같은 차례로 본다", async () => {
    const window = { state: "done", limited: true, entries: [tool("Bash"), bot("중간 보고"), tool("Edit"), bot("모두 끝냈습니다.")] };
    const orca = fakeChatOrca({ reads: [window] });
    const update = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "큰 작업을 해 주세요" } });
    expect(update).toEqual({ state: "done", text: "모두 끝냈습니다.", activity: { tools: 2, lastTool: "Edit", notes: ["중간 보고"], errors: [], steps: [{ kind: "tool", name: "Bash", state: "done" }, { kind: "note", text: "중간 보고" }, { kind: "tool", name: "Edit", state: "done" }] } });
    expect(orca.of("agent read")).toHaveLength(1);
  });

  test("내 말 뒤에 다른 말이 이어졌으면 넓게 다시 읽어 내 차례의 답만 가져온다", async () => {
    const narrow = { state: "working", limited: true, entries: [bot("내 말의 답"), user("Orca에서 직접 친 말"), tool("Bash")] };
    const wide = { state: "working", limited: false, entries: [user("큰 작업을 해 주세요"), tool("Read"), bot("내 말의 답"), user("Orca에서 직접 친 말"), tool("Bash")] };
    const orca = fakeChatOrca({ reads: [narrow, wide] });
    const update = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "큰 작업을 해 주세요" } });
    expect(update).toEqual({ state: "done", text: "내 말의 답", activity: { tools: 1, lastTool: "Read", notes: [], errors: [], steps: [{ kind: "tool", name: "Read", state: "done" }] } });
    expect(orca.of("agent read").map((call) => call.args[4])).toEqual(["60", "100"]);
  });

  test("상태를 알 수 없는 채팅은 답이 있고 한동안 달라지지 않을 때 끝난 것으로 본다", async () => {
    let now = 100_000;
    const orca = fakeChatOrca({ reads: [{ entries: [user("상태 알려 줘"), bot("정상입니다.")] }] });
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner, now: () => now });
    const first = await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "상태 알려 줘" } });
    expect(first?.state).toBe("working");
    expect(first?.externalRef).toEqual({ chatId: "chat-1", head: "상태 알려 줘", mark: "1:1:0", markAt: 100_000 });
    now += 5_000;
    expect((await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: first!.externalRef! }))?.state).toBe("working");
    now += 10_000;
    expect(await adapter.chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: first!.externalRef! }))
      .toEqual({ state: "done", text: "정상입니다.", activity: { tools: 0, notes: [], errors: [], steps: [] } });
  });

  test("읽지 못하면 판단을 미루고, 채팅이 사라졌으면 실패로 남긴다", async () => {
    const down = fakeChatOrca({ reads: [null] });
    expect(await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: down.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "안녕" } })).toBeNull();

    const gone = fakeChatOrca({ reads: [{ error: { code: "agent_unknown", message: "No agent orca_session_id:chat-1 on this Orca." } }] });
    const update = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: gone.runner }).chatSync({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", head: "안녕" } });
    expect(update?.state).toBe("failed");
    expect(update?.error).toContain("찾을 수 없습니다");

    const refusedSend = fakeChatOrca({ send: { error: { code: "agent_unknown", message: "No agent orca_session_id:chat-1 on this Orca." } } });
    const receipt = await new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: refusedSend.runner }).chatSend({ ...base, text: "안녕", externalRef: { chatId: "chat-1" } });
    expect(receipt).toEqual({ state: "failed", error: "No agent orca_session_id:chat-1 on this Orca." });
  });

  test("명령 인자로 보내기에 긴 글은 파일로 남기고 경로와 앞부분만 보낸다", async () => {
    const orca = fakeChatOrca();
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner });
    const long = `긴 글의 첫 줄\n${"가".repeat(7_000)}`;
    const spilled: string[] = [];
    const receipt = await adapter.chatSend({ ...base, text: long, externalRef: { chatId: "chat-1" }, spill: (text) => { spilled.push(text); return "C:/relay/chat-uploads/messages/msg_a.md"; } });
    expect(spilled).toEqual([long]);
    const sent = orca.calls[0]!.args[5]!;
    expect(sent).toContain("- 파일: C:/relay/chat-uploads/messages/msg_a.md");
    expect(sent).toContain("긴 글의 첫 줄");
    expect(Array.from(sent).length).toBeLessThan(1_000);
    expect(receipt.externalRef?.head).toBe(Array.from(sent.replace(/\s+/g, " ")).slice(0, 80).join(""));
  });

  test("Orca에서 그 채팅을 연다", async () => {
    const orca = fakeChatOrca();
    const adapter = new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orca.runner });
    expect(await adapter.chatOpen({ threadId: "cht_1", targetName: "Relay 봇", externalRef: { chatId: "chat-1", botName: "Relay 봇" } })).toEqual({ ok: true });
    expect(orca.calls[0]!.args).toEqual(["bot", "chats", "open", "chat-1", "--bot", "Relay 봇", "--focus", "--json"]);
    expect((await adapter.chatOpen({ threadId: "cht_1", targetName: "Relay 봇", externalRef: null })).ok).toBe(false);
  });
});

describe("Webhook 채팅과 채팅 봇 목록", () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => { f = fixture(); });
  afterEach(() => { f.close(); });

  function setup(respond: (body: Record<string, unknown>) => Response) {
    const store = new BlueprintStore(f.db);
    const saved = store.saveProfile({ adapterId: "webhook", name: "hook-bot", url: "https://hooks.example.com/chat", authToken: "demo-secret" });
    const sent: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push({ headers: new Headers(init?.headers), body });
      return respond(body);
    }) as typeof fetch;
    return { store, saved, sent, adapter: new WebhookBotAdapter(store, mockFetch) };
  }

  test("말 한 번을 relay.chat.message로 보내고 응답의 reply를 곧바로 답으로 삼는다", async () => {
    const { saved, sent, adapter } = setup(() => Response.json({ reply: "  **확인**했습니다.  " }));
    const receipt = await adapter.chatSend({
      threadId: "cht_1", messageId: "msg_b", target: { targetId: `webhook:${saved.id}`, label: "hook-bot" }, title: "첫 채팅",
      text: "두 번째 말", externalRef: null, history: [{ role: "user", text: "첫 말" }, { role: "assistant", text: "첫 답" }],
    });
    expect(receipt).toEqual({ state: "done", reply: "**확인**했습니다.", externalRef: { profileId: saved.id, status: 200 } });
    expect(sent[0]!.headers.get("authorization")).toBe("Bearer demo-secret");
    expect(sent[0]!.body).toEqual({
      schemaVersion: 1, event: "relay.chat.message", chatId: "cht_1", messageId: "msg_b", title: "첫 채팅", text: "두 번째 말",
      history: [{ role: "user", text: "첫 말" }, { role: "assistant", text: "첫 답" }],
    });
  });

  test("글로 답하면 그 글이 답이고, reply 없는 JSON은 답 없음, HTTP 오류는 실패다", async () => {
    const request = (id: string) => ({ threadId: "cht_1", messageId: "msg_b", target: { targetId: `webhook:${id}`, label: "hook-bot" }, title: "첫 채팅", text: "안녕", externalRef: null, history: [] });
    const plain = setup(() => new Response("그냥 글로 답합니다."));
    expect((await plain.adapter.chatSend(request(plain.saved.id))).reply).toBe("그냥 글로 답합니다.");
    f.close(); f = fixture();
    const silent = setup(() => Response.json({ ok: true }));
    expect(await silent.adapter.chatSend(request(silent.saved.id))).toMatchObject({ state: "done", reply: "" });
    f.close(); f = fixture();
    const broken = setup(() => new Response("bad gateway", { status: 502 }));
    expect(await broken.adapter.chatSend(request(broken.saved.id))).toEqual({ state: "failed", error: "Webhook 응답 HTTP 502: bad gateway" });
    expect(await broken.adapter.chatSend(request("없는-봇"))).toEqual({ state: "failed", error: "등록된 Webhook 봇을 찾을 수 없습니다." });
  });

  test("채팅 봇 목록에는 말을 주고받을 수 있는 어댑터의 봇만 나오고, 레지스트리가 어댑터로 넘긴다", async () => {
    const { store, saved, adapter } = setup(() => Response.json({ reply: "네" }));
    const orca = fakeChatOrca({ reads: [{ state: "working", entries: [] }] });
    const orcaRunner: CommandRunner = async (cmd, args, options) => {
      if (args[0] === "status") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { reachable: true } } }), stderr: "" };
      if (args[0] === "bot" && args[1] === "list") return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { bots: [{ id: "o1", name: "orca-dev", agent: "claude", paused: true, specialty: "개발" }] } }), stderr: "" };
      return orca.runner(cmd, args, options);
    };
    const mute = { id: "mute", label: "말 없는 봇", health: async () => ({ ok: true }), discover: async () => [{ id: "mute:1", adapterId: "mute", providerTargetId: "1", name: "mute-bot", status: "online" as const, deviceId: "local", capabilities: [], defaultDeliveryStyle: "hybrid" as const }], deliver: async () => ({ state: "sent" as const }) };
    const registry = new BotRegistry([new OrcaBotAdapter({ config: { cli: "mock-orca" }, runner: orcaRunner }), adapter, mute], () => store.listProfiles());

    const bots = await registry.chatBots(true);
    expect(bots.adapters.map((item) => item.id)).toEqual(["orca", "webhook"]);
    expect(bots.items).toEqual([
      { id: "orca:o1", adapterId: "orca", name: "orca-dev", agent: "claude", description: "개발", status: "paused" },
      { id: `webhook:${saved.id}`, adapterId: "webhook", name: "hook-bot", description: expect.any(String), status: "online" },
    ]);

    const request = { threadId: "cht_1", messageId: "msg_c", target: { targetId: `webhook:${saved.id}`, label: "hook-bot" }, title: "채팅", text: "안녕", externalRef: null, history: [] };
    expect((await registry.chatSend("webhook", request)).reply).toBe("네");
    expect((await registry.chatSend("mute", request)).state).toBe("failed");
    expect(await registry.chatSync("webhook", { threadId: "cht_1", targetName: "hook-bot", externalRef: null })).toBeNull();
    expect((await registry.chatSync("orca", { threadId: "cht_1", targetName: "orca-dev", externalRef: { chatId: "chat-1", head: "안녕" } }))?.state).toBe("working");
    expect((await registry.chatOpen("webhook", { threadId: "cht_1", targetName: "hook-bot", externalRef: null })).ok).toBe(false);
  });
});
