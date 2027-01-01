import { describe, expect, test } from "bun:test";
import type { NativeBot } from "@relay/core";
import { antigravityArguments, antigravityRule, antigravitySettings, reduceAntigravity } from "../src/bots/native/antigravity.engine";
import { antigravityModels, claudeModels, codexModels, EngineCatalog, findCli, grokModels } from "../src/bots/native/catalog";
import { contextOfRollout } from "../src/bots/native/codex-session";
import { codexCommand, plainCommand, reduceCodex } from "../src/bots/native/codex.engine";
import { BOT_ENGINES } from "../src/bots/native/engines";
import { grokArguments, grokPermissions, reduceGrok } from "../src/bots/native/grok.engine";
import { botInstructions } from "../src/bots/native/home";
import { activityOf, createEngineState, type EngineState } from "../src/bots/native/progress";
import { antigravityUsage, claudeUsage, codexUsage, windowLabel } from "../src/bots/native/usage";

const SESSION = "11111111-1111-4111-8111-111111111111";
const bot = (extra: Partial<NativeBot> = {}): NativeBot => ({
  id: "bot_0123456789ab", name: "조수", description: "", engine: "codex", model: null, effort: null, level: "work", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true,
  createdAt: 0, updatedAt: 0, ...extra,
});
const files = { text: "C:/runs/in.txt", settings: "C:/runs/settings.json", mcp: "C:/live/mcp.json" };
const feed = (reduce: (state: EngineState, line: string) => void, state: EngineState, events: unknown[]) => {
  for (const event of events) reduce(state, typeof event === "string" ? event : JSON.stringify(event));
  return state;
};

test("플랜과 요청형 명령은 실제 CLI 인자와 첫 단어로 전달한다", () => {
  const turn = { bot: bot({ engine: "claude", level: "full" }), home: "C:/bot", title: "", text: "지침\n[현재 요청]\n계획", ask: false, question: true, files, sessionId: SESSION, resume: false, attachments: [] };
  const claude = BOT_ENGINES.claude.command({ ...turn, mode: "plan" });
  expect(claude.args[claude.args.indexOf("--permission-mode") + 1]).toBe("plan");
  const review = BOT_ENGINES.claude.command({ ...turn, promptCommand: "code-review" });
  expect(JSON.parse(review.stdin).message.content[0].text).toBe("/code-review " + turn.text);
  const agy = BOT_ENGINES.antigravity.command({ ...turn, bot: bot({ engine: "antigravity", level: "full" }), mode: "plan" });
  expect(agy.args[agy.args.indexOf("--mode") + 1]).toBe("plan");
  expect(agy.args).not.toContain("--dangerously-skip-permissions");
  const pro = codexModels({ models: [{ slug: "pro", supported_reasoning_levels: [{ effort: "persistent" }] }] });
  expect(pro?.models[0]?.efforts).toEqual(["persistent"]);
});

describe("Codex 엔진", () => {
  test("app-server에서 같은 세션과 첨부를 넘기고 권한을 고정한다", () => {
    const command = (level: NativeBot["level"]) => codexCommand({
      bot: bot({ level, projectPaths: ["C:/work", "C:/work"], model: "gpt-fake", effort: "xhigh" }),
      home: "C:/bot", title: "", text: "질문", ask: false, question: false, files, sessionId: SESSION, resume: true,
      attachments: [{ kind: "image", name: "a.png", path: "C:/자료/a b.png" }],
    });
    const work = command("work");
    expect(work.args[0]).toBe("app-server");
    expect(work.args).toContain('sandbox_workspace_write.writable_roots=["C:/work"]');
    expect(JSON.parse(work.stdin)).toMatchObject({ thread: { threadId: SESSION, sandbox: "workspace-write", approvalPolicy: "never", model: "gpt-fake" }, effort: "xhigh" });
    expect(JSON.parse(work.stdin).input[1]).toEqual({ type: "localImage", path: "C:/자료/a b.png" });
    expect(JSON.parse(command("read").stdin).thread.sandbox).toBe("read-only");
    expect(command("read").args.join(" ")).not.toContain("C:/work");
    expect(command("full").args.join(" ")).not.toContain("network_access=false");
    expect(JSON.parse(command("full").stdin).thread.sandbox).toBe("danger-full-access");
    expect(JSON.parse(work.stdin).thread.cwd).toBe("C:/bot");
  });

  test("화면에서 허락받는 작업 수준의 차례만 승인을 요청하게 띄운다. 명령 인자와 thread의 값이 같다", () => {
    const command = (level: NativeBot["level"], ask: boolean) => codexCommand({ bot: bot({ level }), home: "C:/bot", title: "", text: "질문", ask, question: true, files, sessionId: SESSION, resume: false, attachments: [] });
    const asking = command("work", true);
    expect(asking.args).toEqual(expect.arrayContaining(['approval_policy="on-request"', 'approvals_reviewer="user"']));
    expect(JSON.parse(asking.stdin).thread).toMatchObject({ approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write" });
    // 묻지 않는 차례, 읽기 전용(플랜), 전체 액세스는 승인을 요청하지 않는다.
    for (const quiet of [command("work", false), command("read", true), command("full", true)]) {
      expect(quiet.args).toContain('approval_policy="never"');
      expect(quiet.args.join(" ")).not.toContain("approvals_reviewer");
      expect(JSON.parse(quiet.stdin).thread.approvalPolicy).toBe("never");
      expect(JSON.parse(quiet.stdin).thread.approvalsReviewer).toBeUndefined();
    }
  });

  test("스페이스의 작업 디렉토리에서 열면 그 폴더가 세션의 자리이고, 기억을 적을 집 폴더를 쓸 수 있는 자리에 더한다", () => {
    const apart = codexCommand({ bot: bot({ level: "work", projectPaths: ["C:/work"] }), home: "C:/bot", cwd: "C:/work/app", title: "", text: "질문", ask: false, question: false, files, sessionId: SESSION, resume: false, attachments: [] });
    expect(JSON.parse(apart.stdin).thread.cwd).toBe("C:/work/app");
    expect(apart.args).toContain('sandbox_workspace_write.writable_roots=["C:/work","C:/bot"]');
  });

  test("셸로 감싼 명령에서 속의 명령만 보인다", () => {
    expect(plainCommand(`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'git status'`)).toBe("git status");
    expect(plainCommand(`bash -lc "ls -la"`)).toBe("ls -la");
    expect(plainCommand("/bin/zsh -lc 'echo hi'")).toBe("echo hi");
    expect(plainCommand("git status")).toBe("git status");
  });

  test("줄을 걸음과 답으로 옮긴다: 명령·파일·검색, 실패한 명령, 마지막 글이 답", () => {
    const state = feed(reduceCodex, createEngineState(), [
      "Reading prompt from stdin...",
      { type: "thread.started", thread_id: SESSION },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "먼저 확인하겠습니다." } },
      { type: "item.completed", item: { id: "item_r", type: "reasoning", text: "생각" } },
      { type: "item.started", item: { id: "item_1", type: "command_execution", command: `"C:\\Windows\\pwsh.exe" -Command 'npm test'`, exit_code: null, status: "in_progress" } },
    ]);
    expect(state.progress.sessionId).toBe(SESSION);
    expect(activityOf(state.progress).steps).toEqual([{ kind: "note", text: "먼저 확인하겠습니다." }, { kind: "tool", name: "Bash", state: "running", detail: "npm test" }]);
    feed(reduceCodex, state, [
      { type: "item.completed", item: { id: "item_1", type: "command_execution", command: "npm test", exit_code: 1, status: "failed" } },
      { type: "item.completed", item: { id: "item_2", type: "file_change", changes: [{ path: "C:\\a\\b.ts", kind: "update" }, { path: "C:\\a\\c.ts", kind: "add" }], status: "completed" } },
      { type: "item.completed", item: { id: "item_3", type: "web_search", query: "relay" } },
      { type: "item.completed", item: { id: "item_4", type: "agent_message", text: "다 했습니다." } },
      { type: "turn.completed", usage: { input_tokens: 1 } },
    ]);
    expect(state.progress).toMatchObject({ finished: true, failed: false, reply: "다 했습니다.", tools: 3, usage: { input_tokens: 1 } });
    expect(activityOf(state.progress, { final: true }).steps).toEqual([
      { kind: "note", text: "먼저 확인하겠습니다." },
      { kind: "tool", name: "Bash", state: "failed", detail: "npm test" },
      { kind: "tool", name: "Edit", state: "done", detail: "C:/a/b.ts 외 1개" },
      { kind: "tool", name: "WebSearch", state: "done", detail: "relay" },
    ]);
  });

  test("컨텍스트 사용량은 세션 기록의 마지막 token_count에서 읽는다", () => {
    const line = (info: unknown) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info } });
    const usage = (last: number) => ({ total_token_usage: { input_tokens: 900_000 }, last_token_usage: { input_tokens: last, output_tokens: 10 }, model_context_window: 272_000 });
    const text = ['{"type":"잘린 줄', line(usage(10_000)), JSON.stringify({ type: "response_item", payload: { text: '"token_count"라는 글' } }), line(usage(61_200)), line(null), ""].join("\n");
    expect(contextOfRollout(text)).toEqual({ used: 61_200, window: 272_000 });
    expect(contextOfRollout("")).toBeNull();
  });

  test("끝내지 못한 차례는 까닭을 남긴다. 다시 이어 붙이는 알림은 끝난 것으로 치지 않는다", () => {
    const state = feed(reduceCodex, createEngineState(), [{ type: "error", message: "Reconnecting... 1/5" }]);
    expect(state.progress.finished).toBe(false);
    feed(reduceCodex, state, [{ type: "turn.failed", error: { message: JSON.stringify({ error: { message: "You've hit your usage limit." } }) } }]);
    expect(state.progress).toMatchObject({ finished: true, failed: true, error: "You've hit your usage limit.", reply: "" });
  });
});

describe("Grok 엔진", () => {
  const home = "C:\\relay\\bots\\bot_0123456789ab\\";

  test("수준은 dontAsk와 허락·금지 규칙으로 옮긴다", () => {
    const work = grokPermissions(bot({ level: "work", projectPaths: ["C:\\work\\relay"], allowedTools: ["Bash(git status *)"] }), home);
    expect(work.mode).toBe("dontAsk");
    for (const rule of ["Edit(C:/relay/bots/bot_0123456789ab/**)", "Write(C:/work/relay/**)", "Bash(relay *)", "Bash(git status *)"]) expect(work.allow).toContain(rule);
    for (const rule of ["Write(C:/relay/bots/bot_0123456789ab/runs/**)", "Edit(C:/relay/bots/bot_0123456789ab/.grok/**)"]) expect(work.deny).toContain(rule);
    // 저장소의 설정과 훅에 적은 명령은 나중에 도는 git이 봇의 권한 밖에서 돌린다.
    for (const rule of ["Write(C:/work/relay/.git/**)", "Edit(C:/work/relay/.git)", "Write(C:/relay/bots/bot_0123456789ab/.git/**)"]) expect(work.deny).toContain(rule);
    const read = grokPermissions(bot({ level: "read", projectPaths: ["C:/work/relay"], allowedTools: ["Bash(git status *)"] }), home);
    expect(read.allow).toContain("Write(C:/relay/bots/bot_0123456789ab/memory/**)");
    expect(read.allow).not.toContain("Write(C:/work/relay/**)");
    expect(read.allow).not.toContain("Bash(git status *)");
    expect(read.allow).toContain("Bash(relay *)");
    for (const rules of [read, work, grokPermissions(bot({ level: "full" }), home)]) expect(rules.deny.join()).not.toContain("Bash(relay");
    const full = bot({ level: "full" });
    expect(grokPermissions(full, home)).toEqual({ mode: "bypassPermissions", allow: [], deny: [] });
    // 작업 디렉토리에서 띄우면 그 폴더의 설정 파일도 고치지 못하게 한다(일지는 집 폴더에만 있다).
    const apart = grokPermissions(bot({ level: "work", projectPaths: ["C:\\work\\relay"] }), home, "C:\\work\\relay\\app");
    for (const rule of ["Edit(C:/work/relay/app/.grok/**)", "Write(C:/work/relay/app/.mcp.json)", "Write(C:/relay/bots/bot_0123456789ab/runs/**)", "Edit(C:/work/relay/.git/**)", "Edit(C:/work/relay/app/.git/**)"]) expect(apart.deny).toContain(rule);
    expect(apart.deny).not.toContain("Write(C:/work/relay/app/runs/**)");
    expect(BOT_ENGINES.grok.env?.(full)).toBeUndefined();
    expect(BOT_ENGINES.grok.env?.(bot())?.GROK_CLAUDE_MCPS_ENABLED).toBe("false");
  });

  test("새 차례는 세션 ID를 정해 주고, 이어 가는 차례는 -r로 잇는다. 글은 파일로 준다", () => {
    const turn = { home, sessionId: SESSION, files };
    const fresh = grokArguments({ ...turn, bot: bot({ model: "grok-fake", effort: "low" }), resume: false });
    expect(fresh.slice(0, 8)).toEqual(["--prompt-file", "C:/runs/in.txt", "-s", SESSION, "--output-format", "streaming-messages-json", "--permission-mode", "dontAsk"]);
    expect(fresh.slice(fresh.indexOf("-m"), fresh.indexOf("-m") + 4)).toEqual(["-m", "grok-fake", "--reasoning-effort", "low"]);
    expect(grokArguments({ ...turn, bot: bot(), resume: true }).slice(2, 4)).toEqual(["-r", SESSION]);
  });

  test("Claude Code와 같은 줄을 읽되 도구 이름을 옮기고, 로그인 종류는 요금 안내에 쓰지 않는다", () => {
    const state = feed(reduceGrok, createEngineState(), [
      { type: "system", subtype: "init", session_id: SESSION, apiKeySource: "oauth", model: "grok-4.7" },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "…" }, { type: "tool_use", id: "c1", name: "run_terminal_command", input: { command: "relay memo --list" } }, { type: "tool_use", id: "c2", name: "read_file", input: { target_file: "C:\\a\\b.ts" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "ok" }, { type: "tool_result", tool_use_id: "c2", content: "ok" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "끝냈습니다." }] } },
      { type: "result", subtype: "success", result: "끝냈습니다.", num_turns: 2, stop_reason: "end_turn", session_id: SESSION },
    ]);
    expect(state.progress).toMatchObject({ finished: true, failed: false, reply: "끝냈습니다.", apiKeySource: null, model: "grok-4.7" });
    expect(activityOf(state.progress, { final: true }).steps).toEqual([
      { kind: "tool", name: "Bash", state: "done", detail: "relay memo --list" }, { kind: "tool", name: "Read", state: "done", detail: "C:/a/b.ts" },
    ]);
  });

  test("허락하지 않은 일로 멈춘 차례는 무엇이 막혔는지 알리고, 작업 수준이면 허락할 규칙을 권한다", () => {
    const state = feed(reduceGrok, createEngineState({ suggestRules: true }), [
      { type: "system", subtype: "init", session_id: SESSION },
      { type: "assistant", message: { content: [{ type: "tool_use", id: "c1", name: "run_terminal_command", input: { command: "git status --short" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", is_error: true, content: "User cancelled the execution for tool `run_terminal_command`" }] } },
      { type: "result", subtype: "error_during_execution", is_error: true, stop_reason: "cancelled", errors: ["cancelled"], session_id: SESSION },
    ]);
    expect(state.progress).toMatchObject({ finished: true, failed: true, reply: "", errors: [] });
    expect(state.progress.error).toContain("git status --short");
    expect(state.progress.denials).toEqual([{ tool: "Bash", detail: "git status --short", rule: "Bash(git status *)" }]);
  });
});

describe("Antigravity 엔진", () => {
  test("허락한 명령은 그 명령만 돌게 옮기고, 이은 명령은 허락하지 않는다", () => {
    const allows = (rule: string, command: string) => new RegExp(/^command\(regex:([\s\S]*)\)$/.exec(antigravityRule(rule)!)![1]!).test(command);
    expect(allows("Bash(git status *)", "git status --short")).toBe(true);
    expect(allows("Bash(git status *)", "git push")).toBe(false);
    expect(allows("Bash(git status *)", "git status -s && rm -rf x")).toBe(false);
    expect(allows("Bash(git status *)", "git status $(rm x)")).toBe(false);
    expect(allows("Bash(relay board)", "relay board place x")).toBe(false);
    expect(antigravityRule("WebFetch")).toBeNull();
  });

  test("수준마다 허락·금지 규칙을 설정 파일에 적는다. 사용자의 자동 실행 설정은 덮어쓴다", () => {
    type Settings = { agentMode: string; toolPermission: string; permissions: { allow: string[]; deny: string[] } };
    const permits = (settings: Settings, command: string) => settings.permissions.allow.some((rule) => { const found = /^command\(regex:([\s\S]*)\)$/.exec(rule); return found && new RegExp(found[1]!).test(command); });
    const read = antigravitySettings(bot({ level: "read", allowedTools: ["Bash(git status *)"] }), [{ kind: "file", name: "a", path: "C:/자료/a.txt" }]) as Settings;
    expect(read).toMatchObject({ agentMode: "", toolPermission: "request-review" });
    expect(read.permissions.allow).toContain("read_file(C:/자료/a.txt)");
    expect(read.permissions.allow.some((rule) => /^read_file\(.*\/\.gemini\/skills\)$/.test(rule))).toBe(true);
    expect(read.permissions.allow.join("\n")).not.toContain("git");
    expect(read.permissions.deny).toContain("write_file(*)");
    const work = antigravitySettings(bot({ allowedTools: ["Bash(git status *)", "WebFetch"] })) as Settings;
    expect(work.permissions.allow.join("\n")).toContain("git status");
    expect(work.permissions.deny).not.toContain("write_file(*)");
    expect(antigravitySettings(bot({ level: "full" }))).toBeUndefined();
    for (const settings of [read, work]) expect(settings.permissions.deny.join()).not.toContain("command(");
    for (const settings of [read, work]) {
      for (const command of ["relay", "relay bot edit x --level full", "relay.exe  bot list", "relay blueprint send x --bot y", "relay update --session-id x"]) expect(permits(settings, command)).toBe(true);
      for (const command of ["cd x; relay web --stop", "relay list && whoami", "relay list | cat", "relay memo $(pwd)", "relay.exe; whoami"]) expect(permits(settings, command)).toBe(false);
    }
  });

  test("모델을 골랐을 때만 추론 강도를 넘기고, 이어 가는 차례는 대화를 잇는다", () => {
    const args = (extra: Partial<NativeBot>, resume = false) => antigravityArguments({ bot: bot(extra), sessionId: SESSION, resume, files });
    expect(args({ model: "gemini-fake", effort: "high", projectPaths: ["C:/work"] })).toEqual(["--input-format", "stream-json", "--output-format", "stream-json", "--settings", "C:/runs/settings.json", "--add-dir", "C:/work", "--model", "gemini-fake", "--effort", "high"]);
    expect(args({ effort: "high" })).not.toContain("--effort");
    expect(args({}, true)).toEqual(expect.arrayContaining(["--conversation", SESSION]));
    expect(args({ level: "full" })).not.toContain("--settings");
    expect(args({ level: "full" })).toContain("--dangerously-skip-permissions");
    expect(args({})).not.toContain("--dangerously-skip-permissions");
  });

  const step = (step_index: number, state: string, step_type: string, extra: Record<string, unknown> = {}) => ({ event: "step_update", step_update: { conversation_id: SESSION, step_index, state, step_type, ...extra } });
  const tool = (name: string, parameters: Record<string, unknown>) => ({ tool_name: name, tool_info: { name, parameters } });

  test("공개 응답 · Antigravity가 마지막 글을 완료 단계에만 주면 답으로 쓰고 거부·실패는 구별한다", () => {
    const complete = (state: string, result: object) => feed(reduceAntigravity, createEngineState(), [
      step(1, state, "agent_response", { text: "답변" }), { event: "result", result: { status: "SUCCESS", response: "", ...result } },
    ]).progress;
    expect(complete("DONE", {})).toMatchObject({ failed: false, reply: "답변" });
    expect(complete("ERROR", {})).toMatchObject({ failed: true, reply: "" });
    expect(complete("DONE", { denied_actions: [{ action: "command" }] })).toMatchObject({ failed: true, reply: "" });
  });

  test("조각으로 오는 글을 모아 걸음과 답으로 옮긴다", () => {
    const state = feed(reduceAntigravity, createEngineState(), [
      "log line",
      { event: "init", conversation_id: SESSION, init: {} },
      step(0, "DONE", "user_input"),
      step(1, "ACTIVE", "agent_response", { text_delta: "살펴" }),
      step(1, "DONE", "agent_response", { text_delta: "보겠습니다." }),
      step(2, "ACTIVE", "tool", tool("run_command", { CommandLine: "git status" })),
    ]);
    expect(state.progress.sessionId).toBe(SESSION);
    expect(activityOf(state.progress).steps).toEqual([{ kind: "note", text: "살펴보겠습니다." }, { kind: "tool", name: "Bash", state: "running", detail: "git status" }]);
    feed(reduceAntigravity, state, [
      step(2, "DONE", "tool", tool("run_command", { CommandLine: "git status" })),
      step(3, "ACTIVE", "tool", tool("read_file", { Path: "C:\\a\\b.ts" })),
      step(3, "ERROR", "tool", tool("read_file", { Path: "C:\\a\\b.ts" })),
      step(4, "DONE", "agent_response", { text_delta: "끝냈습니다." }),
      { event: "result", result: { conversation_id: SESSION, status: "SUCCESS", response: "끝냈습니다.", usage: { input_tokens: 2 } } },
    ]);
    expect(state.progress).toMatchObject({ finished: true, failed: false, reply: "끝냈습니다.", tools: 2 });
    expect(activityOf(state.progress, { final: true }).steps!.slice(1)).toEqual([{ kind: "tool", name: "Bash", state: "done", detail: "git status" }, { kind: "tool", name: "Read", state: "failed", detail: "C:/a/b.ts" }]);
  });

  test("허락하지 않은 명령으로 답 없이 끝난 차례는 실패로 알리고, 없는 대화는 새로 시작하게 한다", () => {
    const denied = feed(reduceAntigravity, createEngineState({ suggestRules: true }), [
      { event: "init", conversation_id: SESSION },
      step(1, "DONE", "tool", tool("run_command", { CommandLine: "relay memo --list" })),
      step(2, "ERROR", "tool", tool("run_command", { CommandLine: "npm test" })),
      { event: "result", result: { conversation_id: SESSION, status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } },
    ]);
    expect(denied.progress).toMatchObject({ finished: true, failed: true, denials: [{ tool: "Bash", detail: "npm test", rule: "Bash(npm test *)" }] });
    expect(denied.progress.error).toContain("npm test");
    const reading = feed(reduceAntigravity, createEngineState(), [
      step(1, "ERROR", "tool", tool("read_file", { Path: "C:\\밖\\a.txt" })),
      { event: "result", result: { status: "SUCCESS", response: "", denied_actions: [{ action: "read_file", display_name: "ReadFile" }] } },
    ]);
    expect(reading.progress.denials).toEqual([{ tool: "Read", detail: "C:/밖/a.txt" }]);
    const missing = feed(reduceAntigravity, createEngineState(), [{ event: "result", result: { status: "ERROR", response: "", error: `conversation "${SESSION}" not found` } }]);
    expect(missing.progress).toMatchObject({ failed: true, sessionMissing: true });
  });
});

describe("봇의 지침", () => {
  test("실행 조건에는 엔진별 한계를 적고 성격·기억은 중복하지 않는다", () => {
    const codex = botInstructions(bot({ engine: "codex" }));
    expect(codex).not.toContain("memory/MEMORY.md");
    expect(codex).toContain("샌드박스");
    expect(codex).not.toContain("@SOUL.md");
    expect(codex).toContain("relay-session");
    for (const engine of ["claude", "codex", "antigravity", "grok"] as const) {
      const full = botInstructions(bot({ engine, level: "full" }));
      expect(full).not.toContain("집 폴더만");
      // 작업 권한으로 막힌다는 안내는 없다(감춘 Relay 자료에 대한 한 줄은 어느 수준에서나 싣는다).
      expect(full).not.toMatch(/(막힌|거부된|거절된) 일은 다른 길로/);
      expect(full).toContain("사용자가 요청한 경로");
      const plan = botInstructions(bot({ engine, level: "read" }));
      expect(plan).toContain("플랜");
      expect(plan).toContain("모든 `relay` 명령");
      expect(plan).toContain("`relay continue`로 기록합니다");
      expect(plan).toContain("구현하지 않고");
    }
    const grok = botInstructions(bot({ engine: "grok", allowedTools: ["Bash(git status *)"] }));
    expect(grok).toContain("차례가 그 자리에서 끝나");
    expect(grok).toContain("`git status *`");
    expect(botInstructions(bot({ engine: "claude" }))).not.toContain("@SOUL.md");
    expect(BOT_ENGINES.claude.env?.(bot({ engine: "claude", level: "full", projectPaths: ["C:/project"] }))).toEqual({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" });
  });
});

describe("에이전트 목록", () => {
  test("CLI가 알려 준 모델과 추론 강도를 읽는다", () => {
    expect(claudeModels({ type: "control_response", response: { subtype: "success", response: { models: [
      { value: "default", displayName: "Default", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
      { value: "opus", displayName: "Opus 5.5", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max", "새로운"] },
      { value: "haiku", displayName: "Haiku 5.5", supportsEffort: false },
    ] } } })).toEqual({ models: [{ id: "opus", label: "Opus 5.5", efforts: ["low", "medium", "high", "max"] }, { id: "haiku", label: "Haiku 5.5", efforts: [] }], base: { efforts: ["low", "high"] } });
    expect(claudeModels({ type: "system" })).toBeNull();

    expect(codexModels({ models: [
      { slug: "gpt-a", display_name: "GPT A", visibility: "list", supported_reasoning_levels: [{ effort: "low" }, { effort: "xhigh" }] },
      { slug: "gpt-b", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] },
      { slug: "secret", visibility: "hide", supported_reasoning_levels: [] },
    ] })).toEqual({ models: [{ id: "gpt-a", label: "GPT A", efforts: ["low", "xhigh"] }, { id: "gpt-b", label: "gpt-b", efforts: ["low"] }], base: { efforts: ["low"] } });
    expect(codexModels({})).toBeNull();

    expect(grokModels({ id: 1, result: { _meta: { modelState: { currentModelId: "g2", availableModels: [
      { modelId: "g1", name: "Grok 1", _meta: { supportsReasoningEffort: false } }, { modelId: "g2", name: "Grok 2", _meta: { supportsReasoningEffort: true, reasoningEfforts: [{ value: "high" }, { value: "low" }] } },
    ] } } } })).toEqual({ models: [{ id: "g1", label: "Grok 1", efforts: [] }, { id: "g2", label: "Grok 2", efforts: ["low", "high"] }], base: { label: "Grok 2", efforts: ["low", "high"] } });

    expect(antigravityModels("Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\r\ngemini-4-neon-low\tGemini 4 Neon (Low)\nflash\tFlash\n"))
      .toEqual({ models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "high"] }, { id: "flash", label: "Flash", efforts: [] }], base: { efforts: [] } });
    expect(antigravityModels("error\n")).toBeNull();
  });

  test("구독 사용량을 에이전트마다 다른 모양에서 읽는다", () => {
    const answer = (response: unknown, request_id = "usage") => ({ type: "control_response", response: { subtype: "success", request_id, response } });
    expect(claudeUsage(answer({ subscription_type: "max", rate_limits: {
      five_hour: { utilization: 41, resets_at: "2026-12-11T12:00:00Z" }, seven_day: { utilization: 130, resets_at: null }, seven_day_opus: { utilization: 7 }, seven_day_sonnet: null, seven_day_other: { utilization: 9 }, extra_usage: { utilization: 5 },
    } }))).toEqual({ plan: "max", windows: [{ label: "5시간", ratio: 0.41, resetsAt: Date.parse("2026-12-11T12:00:00Z") / 1000 }, { label: "7일", ratio: 1 }, { label: "7일", ratio: 0.07, group: "Opus" }] });
    // 새 CLI는 모델마다 따로 둔 7일 한도를 목록으로 알려 준다. 전체 한도와 이미 읽은 모델은 겹쳐 싣지 않는다.
    const scoped = (name: string | null, percent: number, kind = "weekly_scoped") => ({ kind, percent, resets_at: null, scope: name && { model: { display_name: name, id: null } } });
    expect(claudeUsage(answer({ rate_limits: { five_hour: { utilization: 20 }, seven_day_opus: { utilization: 7 },
      limits: [scoped(null, 20, "session"), scoped(null, 8, "weekly_all"), scoped("Opus", 7), scoped("Fable", 14), scoped("<b>", 3)] } })))
      .toEqual({ windows: [{ label: "5시간", ratio: 0.2 }, { label: "7일", ratio: 0.07, group: "Opus" }, { label: "7일", ratio: 0.14, group: "Fable" }] });
    // API 키로 쓰는 계정에는 한도가 없다.
    expect(claudeUsage(answer({ rate_limits: null }))).toEqual({ windows: [] });
    expect(claudeUsage(answer({}, "init"))).toBeNull();

    expect(codexUsage({ id: "usage", result: { rateLimits: { planType: "plus", primary: { usedPercent: 6, windowDurationMins: 300, resetsAt: 1_796_964_600 }, secondary: { usedPercent: 2, windowDurationMins: 10_080 } } } }))
      .toEqual({ plan: "plus", windows: [{ label: "5시간", ratio: 0.06, resetsAt: 1_796_964_600 }, { label: "7일", ratio: 0.02 }] });
    expect(codexUsage({ id: "init", result: {} })).toBeNull();
    expect([300, 10_080, 45].map(windowLabel)).toEqual(["5시간", "7일", "45분"]);

    expect(antigravityUsage({ command: { data: { groups: [
      { name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.75 }, { window: "5h", remaining_fraction: 0.5 }, { window: "monthly", remaining_fraction: 0 }] },
      { name: "Claude and GPT models", buckets: [{ window: "5h", remaining_fraction: 1 }] },
    ] } } })).toEqual({ windows: [{ label: "5시간", ratio: 0.5, group: "Gemini" }, { label: "7일", ratio: 0.25, group: "Gemini" }, { label: "5시간", ratio: 0, group: "Claude/GPT" }] });
    expect(antigravityUsage({ status: "ERROR" })).toBeNull();
  });

  test("구독 사용량은 잠시 붙들어 두고, 읽지 못하면 앞서 읽은 값을 보이다가 까닭을 알린다", async () => {
    let clock = 0; let reads = 0; let ratio: number | null = 0.5;
    const catalog = new EngineCatalog({
      now: () => clock, resolveCli: () => ({ path: "C:/cli.exe" }), readVersion: async () => "1.2.3",
      readUsage: async () => { reads += 1; return ratio === null ? null : { plan: "pro", windows: ratio ? [{ label: "5시간", ratio }] : [] }; },
    });
    const first = { engine: "codex", plan: "pro", windows: [{ label: "5시간", ratio: 0.5 }], at: 0 };
    expect(await catalog.usage("codex")).toEqual(first as never);
    expect(await catalog.usage("codex")).toEqual(first as never);
    expect(reads).toBe(1);
    ratio = null; clock += 2 * 60_000;
    expect(await catalog.usage("codex")).toEqual(first as never);
    clock += 31 * 60_000;
    expect(await catalog.usage("codex")).toMatchObject({ windows: [], reason: expect.stringContaining("읽지 못했습니다") });
    // 로그인은 했지만 한도가 없는 계정.
    ratio = 0; clock += 2 * 60_000;
    expect(await catalog.usage("codex")).toMatchObject({ windows: [], reason: expect.stringContaining("한도를 알려 주지 않습니다") });
    // Grok은 묻지 않는다.
    const before = reads;
    expect(await catalog.usage("grok")).toMatchObject({ engine: "grok", windows: [], reason: expect.any(String) });
    expect(reads).toBe(before);
  });

  test("상태와 모델은 잠시 붙들어 두고, 실패는 곧 다시 묻는다", async () => {
    let clock = 0; let versions = 0; let lists = 0; let working = false;
    const catalog = new EngineCatalog({
      now: () => clock, resolveCli: () => ({ path: "C:/cli.exe" }),
      readVersion: async () => { versions += 1; return working ? "1.2.3" : null; },
      readModels: async () => { lists += 1; return { models: [], base: { efforts: ["low"] } }; },
    });
    expect((await catalog.status("grok")).reason).toContain("grok --version");
    expect(await catalog.models("grok")).toMatchObject({ models: [], error: expect.stringContaining("Grok") });
    expect([versions, lists]).toEqual([1, 0]);
    working = true; clock += 61_000;
    expect(await catalog.models("grok")).toEqual({ engine: "grok", models: [], base: { efforts: ["low"] } });
    await catalog.models("grok");
    expect([versions, lists]).toEqual([2, 1]);
    clock += 10 * 60_000;
    expect(await catalog.status("grok")).toMatchObject({ ok: true, version: "1.2.3" });
    expect([versions, lists]).toEqual([3, 1]);
  });

  test("봇을 꺼 둔 설정이면 어느 에이전트도 쓰지 않고, 설정에 적은 실행 파일을 먼저 쓴다", async () => {
    const off = new EngineCatalog({ config: { enabled: false } });
    expect((await off.statuses()).every((status) => !status.ok && status.reason!.includes("꺼져 있습니다"))).toBe(true);
    const held = process.env.RELAY_GROK_CLI;
    delete process.env.RELAY_GROK_CLI;
    try { expect(findCli("grok", { grokCli: " C:/tools/grok.exe " })).toEqual({ path: "C:/tools/grok.exe" }); } finally { if (held !== undefined) process.env.RELAY_GROK_CLI = held; }
  });

  if (process.platform === "win32") test("셸 스크립트 묶음은 쓰지 않는다", () => {
    expect(findCli("claude", { claudeCli: "C:/npm/claude.cmd" })).toMatchObject({ path: null, reason: expect.stringContaining("스크립트 묶음") });
  });
});
