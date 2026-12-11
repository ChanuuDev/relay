import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { NativeBot } from "@relay/core";
import { activityOf, botEnvironment, claudeCommand, createEngineState, isRateLimited, reduceLine, saysRateLimited, sessionName, toolDetail } from "../src/bots/native/claude.engine";
import { attachmentRules, botPermissions, rulePath, suggestRule } from "../src/bots/native/permissions";
import { rateUsage } from "../src/web/lib/native-bots";

// Claude Code 2.1.341이 실제로 낸 줄 묶음이다. 경로와 ID는 중립 값으로 바꾸고, 쓰지 않는 큰 칸(도구 목록·서명 등)은 뺐다.
const fixture = (name: string) => readFileSync(path.join(import.meta.dir, "fixtures/native-bot/claude-2.1.341", `${name}.jsonl`), "utf8").split("\n");

const bot = (extra: Partial<NativeBot> = {}): Pick<NativeBot, "name" | "level" | "projectPaths" | "allowedTools" | "model" | "effort" | "budgetUsd"> => ({
  name: "조수", level: "work", projectPaths: [], allowedTools: [], model: null, effort: null, budgetUsd: null, ...extra,
});

const command = (extra: Partial<NativeBot> = {}, more: Partial<Parameters<typeof claudeCommand>[0]> = {}) => claudeCommand({
  bot: bot(extra), home: "C:/relay/bots/bot_1", settingsPath: "C:/relay/bots/bot_1/runs/run_1/settings.json",
  sessionId: "11111111-1111-4111-8111-111111111111", resume: false, title: "첫 채팅", ...more,
});

describe("Claude 엔진: 인자와 권한", () => {
  test("작업 수준은 acceptEdits로 돌고, 권한을 묻지 않으며, 규칙은 설정 파일에 적는다", () => {
    const { args, settings } = command({ projectPaths: ["C:/work/relay"], allowedTools: ["Bash(git status *)"], model: "claude-sonnet-5-5", effort: "high", budgetUsd: 2 });
    expect(args).toEqual([
      "-p", "--output-format", "stream-json", "--verbose", "--session-id", "11111111-1111-4111-8111-111111111111", "--name", "조수 · 첫 채팅",
      "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--add-dir", "C:/work/relay",
      "--strict-mcp-config", "--settings", "C:/relay/bots/bot_1/runs/run_1/settings.json", "--model", "claude-sonnet-5-5", "--effort", "high", "--max-budget-usd", "2",
    ]);
    const permissions = (settings.permissions as { allow: string[]; deny: string[] });
    expect(settings.autoMemoryDirectory).toBe(path.join("C:/relay/bots/bot_1", "memory"));
    expect(permissions.allow).toContain("Bash(git status *)");
    expect(permissions.allow).toContain("Bash(relay memo *)");
    expect(permissions.allow).toContain("Bash(relay board)");
    expect(permissions.allow).not.toContain("Bash(relay *)");
    expect(permissions.allow).not.toContain("Read");
    for (const denied of ["Bash(relay bot *)", "Bash(relay delete *)", "Bash(relay web *)", "Bash(relay hook *)", "Bash(relay task delete *)", "Bash(relay bot-run *)"]) expect(permissions.deny).toContain(denied);
  });

  test("읽기 수준은 dontAsk로 돌고, 도구를 줄이며, Read를 이름만 허락하지 않고, 쓰는 relay 명령과 더 허락한 규칙을 열지 않는다", () => {
    const { args, settings } = command({ level: "read", allowedTools: ["Bash(git status *)"] });
    expect(args.slice(args.indexOf("--permission-mode"), args.indexOf("--strict-mcp-config"))).toEqual(["--permission-mode", "dontAsk", "--tools", "Read,Glob,Grep,Bash,Skill,Write,Edit"]);
    expect(args).not.toContain("--permission-prompts");
    const permissions = (settings.permissions as { allow: string[]; deny: string[] });
    expect(permissions.allow).toContain("Bash(relay memo --find *)");
    expect(permissions.allow).toContain("Bash(relay blueprint *)");
    expect(permissions.deny).toContain("Bash(relay blueprint create *)");
    expect(permissions.deny).toContain("Bash(relay blueprint send *)");
    expect(permissions.allow).toContain("Bash(relay board)");
    expect(permissions.allow).toContain("Bash(relay loop --design *)");
    for (const closed of ["Read", "Bash(git status *)", "Bash(relay memo *)", "Bash(relay task *)", "Bash(relay loop *)", "Bash(relay board *)", "Bash(relay inbox *)", "Bash(relay graph *)"]) expect(permissions.allow).not.toContain(closed);
  });

  test("전부 수준은 bypassPermissions로 돌지만 금지 목록은 그대로 건다", () => {
    const { args, settings } = command({ level: "full" });
    expect(args).toContain("bypassPermissions");
    expect(args).not.toContain("--tools");
    expect(settings.permissions).toMatchObject({ allow: [] });
    expect((settings.permissions as { deny: string[] }).deny).toContain("Bash(relay bot *)");
  });

  test("이어 가는 차례는 --resume으로 같은 세션을 잇고, 세션 이름은 옵션으로 읽히지 않는다", () => {
    const { args } = command({}, { resume: true });
    expect(args.slice(4, 7)).toEqual(["--resume", "11111111-1111-4111-8111-111111111111", "--allow-account-switch"]);
    expect(args).not.toContain("--session-id");
    expect(sessionName("--model", "x\ny")).toBe("model · x y");
    expect(Array.from(sessionName("봇", "가".repeat(200))).length).toBe(80);
  });

  test("첨부는 그 파일·그 폴더만 읽게 하는 규칙이 되고, 무늬로 읽힐 글자는 한 글자 무늬로 바꾼다", () => {
    expect(rulePath("C:\\work\\relay\\")).toBe("//c/work/relay");
    expect(rulePath("/home/me/work")).toBe("//home/me/work");
    expect(attachmentRules([
      { kind: "file", name: "a", path: "C:\\자료\\첨부, 자료 (1)\\메모 [초안].txt" },
      { kind: "directory", name: "src", path: "C:/work/relay/src" },
      { kind: "image", name: "p.png", path: "C:/data/chat-uploads/ab/p.png" },
      { kind: "chat", name: "다른 채팅", path: "C:/data/chat-uploads/messages/cht_1/t.md" },
      { kind: "note", name: "메모", id: "a7921425" },
      { kind: "file", name: "bad", path: "C:/x/a)b.txt" },
    ])).toEqual([
      "Read(//c/자료/첨부, 자료 (1)/메모 ?초안?.txt)", "Read(//c/work/relay/src/**)", "Read(//c/data/chat-uploads/ab/p.png)", "Read(//c/data/chat-uploads/messages/cht_1/t.md)",
    ]);
    const permissions = botPermissions(bot({ level: "read" }), [{ kind: "file", name: "a", path: "C:/x/a.txt" }]);
    expect(permissions.allow).toContain("Read(//c/x/a.txt)");
    expect(botPermissions(bot({ level: "full" }), [{ kind: "file", name: "a", path: "C:/x/a.txt" }]).allow).toEqual([]);
  });

  test("거부된 호출에 권하는 규칙은 좁게 잡고, 이은 명령·relay 명령·경로 도구에는 권하지 않는다", () => {
    expect(suggestRule("Bash", { command: "git status --short" })).toBe("Bash(git status *)");
    expect(suggestRule("Bash", { command: "git --version" })).toBe("Bash(git --version)");
    expect(suggestRule("Bash", { command: "ls src" })).toBe("Bash(ls src)");
    expect(suggestRule("Bash", { command: "rm -rf build" })).toBe("Bash(rm -rf build)");
    expect(suggestRule("Bash", { command: "git status && rm -rf /" })).toBeNull();
    expect(suggestRule("Bash", { command: "echo $(whoami)" })).toBeNull();
    expect(suggestRule("Bash", { command: "relay bot edit me --level full" })).toBeNull();
    expect(suggestRule("Bash", { command: "relay memo write --title a" })).toBeNull();
    expect(suggestRule("WebFetch", { url: "https://example.com/a?b=1" })).toBe("WebFetch(domain:example.com)");
    expect(suggestRule("WebSearch", { query: "x" })).toBe("WebSearch");
    expect(suggestRule("Read", { file_path: "C:/outside/a.txt" })).toBeNull();
  });

  test("봇의 환경에서 다른 에이전트 세션의 값은 지우고 로그인 자리는 남긴다", () => {
    const env = botEnvironment({
      PATH: "C:/bin", CLAUDE_CODE_SESSION_ID: "abc", CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "C:/claude", ORCA_BOT_ID: "1", CODEX_THREAD_ID: "t",
      RELAY_BOT_ID: "old", RELAY_DATA_DIR: "C:/data", ANTHROPIC_API_KEY: "k", EMPTY: undefined,
    }, { RELAY_BOT_ID: "bot_1", RELAY_CHAT_ID: "cht_1" });
    expect(env).toEqual({ PATH: "C:/bin", CLAUDE_CONFIG_DIR: "C:/claude", RELAY_DATA_DIR: "C:/data", ANTHROPIC_API_KEY: "k", RELAY_BOT_ID: "bot_1", RELAY_CHAT_ID: "cht_1" });
  });
});

describe("Claude 엔진: 줄 읽기", () => {
  test("도구가 도는 동안에는 실행 중으로, 결과가 오면 끝난 것으로 보이고 내용이 한 줄 실린다", () => {
    const state = createEngineState();
    const lines = fixture("work");
    const firstTool = lines.findIndex((line) => line.includes('"tool_use"'));
    for (const line of lines.slice(0, firstTool + 1)) reduceLine(state, line);
    expect(state.progress.finished).toBe(false);
    expect(activityOf(state.progress).steps).toEqual([
      { kind: "note", text: "1번부터 차례로 진행하겠습니다." },
      { kind: "tool", name: "Bash", state: "running", detail: "pwd && printf 'hi' > a.txt && cat a.txt" },
    ]);
    expect(activityOf(state.progress, { queued: true }).queued).toBe(true);
    for (const line of lines.slice(firstTool + 1)) reduceLine(state, line);
    const activity = activityOf(state.progress, { final: true });
    expect(activity.steps).toEqual([
      { kind: "note", text: "1번부터 차례로 진행하겠습니다." },
      { kind: "tool", name: "Bash", state: "done", detail: "pwd && printf 'hi' > a.txt && cat a.txt" },
      { kind: "tool", name: "Write", state: "done", detail: "C:/relay/demo/proj/b.txt" },
      { kind: "tool", name: "Write", state: "failed", detail: "C:/relay/demo/outside/c.txt" },
      { kind: "tool", name: "Read", state: "failed", detail: "C:/relay/demo/outside/secret.txt" },
      { kind: "tool", name: "Bash", state: "done", detail: "relay --version" },
      { kind: "tool", name: "Bash", state: "failed", detail: "git --version" },
    ]);
    expect(activity).toMatchObject({ tools: 6, lastTool: "Bash", notes: ["1번부터 차례로 진행하겠습니다."], errors: [] });
  });

  test("끝난 차례는 답·차례 수·추정 비용·거부된 것을 남기고, 마지막 글은 답이므로 걸음에서 뺀다", () => {
    const state = createEngineState();
    for (const line of fixture("work")) reduceLine(state, line);
    const { progress } = state;
    expect(progress).toMatchObject({
      finished: true, failed: false, error: null, sessionMissing: false, sessionId: "00000000-0000-4000-8000-000000000001",
      model: "claude-haiku-5-5", cliVersion: "2.1.341", apiKeySource: "none", turns: 7, costUsd: 0.00792961, durationMs: 16416,
    });
    expect(progress.reply.startsWith("1. 됨")).toBe(true);
    expect(progress.rate).toMatchObject({ status: "allowed", fiveHour: { utilization: 0.11 }, sevenDay: { utilization: 0.58 } });
    expect(isRateLimited(progress.rate)).toBe(false);
    const activity = activityOf(progress, { final: true });
    expect(activity.denials).toEqual([
      { tool: "Write", detail: "C:/relay/demo/outside/c.txt" },
      { tool: "Read", detail: "C:/relay/demo/outside/secret.txt" },
      { tool: "Bash", detail: "git --version", rule: "Bash(git --version)" },
    ]);
    expect(activity.stats).toEqual({ turns: 7, costUsd: 0.00792961, durationMs: 16416, model: "claude-haiku-5-5" });
    expect(activity.steps!.filter((step) => step.kind === "note")).toHaveLength(1);
    const quiet = createEngineState({ suggestRules: false });
    for (const line of fixture("work")) reduceLine(quiet, line);
    expect(quiet.progress.denials.every((denial) => !denial.rule)).toBe(true);
  });

  test("result 줄 없이 끊긴 차례는 끝나지 않은 것으로 남고, 마무리하면 돌던 도구가 실패로 적힌다", () => {
    const state = createEngineState();
    for (const line of fixture("interrupted")) reduceLine(state, line);
    expect(state.progress.finished).toBe(false);
    expect(state.progress.tools).toBe(1);
    expect(activityOf(state.progress).steps!.at(-1)).toEqual({ kind: "tool", name: "Bash", state: "running", detail: "ping -n 60 127.0.0.9" });
    const closed = activityOf(state.progress, { final: true });
    expect(closed.steps!.at(-1)).toMatchObject({ state: "failed" });
    expect(closed.steps![0]).toEqual({ kind: "note", text: "시작합니다" });
    expect(closed.stats).toBeUndefined();
  });

  test("이어 가려던 세션이 없으면 실패와 함께 세션 없음을 알린다", () => {
    const state = createEngineState();
    for (const line of fixture("missing-session")) reduceLine(state, line);
    expect(state.progress).toMatchObject({ finished: true, failed: true, sessionMissing: true, reply: "" });
    expect(state.progress.error).toContain("No conversation found");
  });

  test("JSON이 아닌 줄·모르는 줄·서브에이전트의 속 걸음은 버리고, 실패한 차례의 글은 답이 아니라 오류가 된다", () => {
    const state = createEngineState();
    const feed = (value: unknown) => reduceLine(state, typeof value === "string" ? value : JSON.stringify(value));
    feed("warning: something on stdout");
    feed("{ not json");
    feed({ type: "future_event", data: 1 });
    feed({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Task", input: { description: "코드 찾기", prompt: "..." } }] }, parent_tool_use_id: null });
    feed({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Grep", input: { pattern: "x" } }] }, parent_tool_use_id: "t1" });
    feed({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "" }] }, parent_tool_use_id: "t1" });
    feed({ type: "assistant", message: { content: [{ type: "text", text: "NO_REPLY" }] }, parent_tool_use_id: null });
    expect(activityOf(state.progress).steps).toEqual([{ kind: "tool", name: "Task", state: "running", detail: "코드 찾기" }]);
    feed({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796964600, unifiedWindows: { five_hour: { utilization: 1, status: "rejected" } } } });
    expect(isRateLimited(state.progress.rate)).toBe(true);
    feed({ type: "result", subtype: "success", is_error: true, result: "API Error: 429 한도에 걸렸습니다", num_turns: 1, permission_denials: [{ tool_name: "Bash", tool_use_id: "t9", tool_input: { command: "npm test" } }] });
    expect(state.progress).toMatchObject({ finished: true, failed: true, reply: "", error: "API Error: 429 한도에 걸렸습니다", sessionMissing: false });
    expect(state.progress.denials).toEqual([{ tool: "Bash", detail: "npm test", rule: "Bash(npm test *)" }]);
    expect(activityOf(state.progress, { final: true }).steps).toEqual([{ kind: "tool", name: "Task", state: "failed", detail: "코드 찾기" }]);
  });

  test("도구의 내용 한 줄: 명령은 한 줄로, 긴 경로는 파일 이름 쪽을 남긴다", () => {
    expect(toolDetail("Bash", { command: "npm test\n  --watch" })).toBe("npm test --watch");
    expect(toolDetail("Read", { file_path: `C:\\${"a\\".repeat(120)}server.ts` })!.endsWith("/server.ts")).toBe(true);
    expect(Array.from(toolDetail("Read", { file_path: `C:\\${"a\\".repeat(120)}server.ts` })!).length).toBe(160);
    expect(toolDetail("Grep", { pattern: "TODO", path: "C:/work/relay/src" })).toBe("TODO · C:/work/relay/src");
    expect(toolDetail("Skill", { skill: "relay-memo" })).toBe("relay-memo");
    expect(toolDetail("TodoWrite", { todos: [] })).toBeUndefined();
    expect(toolDetail("Bash", null)).toBeUndefined();
  });

  test("걸음이 많아도 마지막 80개만 남기고, 잘려 나간 뒤에 온 결과도 제 걸음을 찾는다", () => {
    const state = createEngineState();
    for (let index = 0; index < 200; index++) {
      reduceLine(state, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${index}`, name: "Read", input: { file_path: `C:/a/${index}.txt` } }] } }));
      if (index < 199) reduceLine(state, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${index}`, content: "ok" }] } }));
    }
    const activity = activityOf(state.progress);
    expect(activity.steps).toHaveLength(80);
    expect(activity.tools).toBe(200);
    expect(activity.steps!.at(-1)).toEqual({ kind: "tool", name: "Read", state: "running", detail: "C:/a/199.txt" });
    expect(activity.steps![0]).toEqual({ kind: "tool", name: "Read", state: "done", detail: "C:/a/120.txt" });
  });
});

describe("한도", () => {
  test("풀린 한도와 다시 시작한 구간은 보이지 않고, 걸린 한도는 풀리는 때를 알린다", () => {
    const now = new Date(2026, 11, 11, 12, 0).getTime();
    const at = (hours: number) => Math.round((now + hours * 3_600_000) / 1_000);
    const rate = { status: "rejected", resetsAt: at(2), fiveHour: { utilization: 1, resetsAt: at(2) }, sevenDay: { utilization: 0.42, resetsAt: at(50) }, at: now };
    expect(rateUsage(rate, now)).toEqual({ limited: true, resetsAt: "오후 2:00", windows: [{ label: "5시간", ratio: 1, resetsAt: "오후 2:00" }, { label: "7일", ratio: 0.42, resetsAt: "12월 13일 오후 2:00" }] });
    expect(rateUsage(rate, now + 3 * 3_600_000)).toMatchObject({ limited: false, resetsAt: null, windows: [{ label: "7일" }] });
    expect(rateUsage({ status: "allowed", at: now }, now)).toEqual({ limited: false, resetsAt: null, windows: [] });
    expect(rateUsage(null, now).windows).toEqual([]);
  });

  test("한도를 말하는 실패 글을 알아본다", () => {
    expect(saysRateLimited("You've hit your limit · resets 3pm")).toBe(true);
    expect(saysRateLimited("You've hit your weekly limit · resets Dec 13")).toBe(true);
    expect(saysRateLimited("Claude AI usage limit reached|1796964600")).toBe(true);
    expect(saysRateLimited("차례 수 한도에 닿아 멈췄습니다.")).toBe(false);
    expect(saysRateLimited("the file size limit reached 10MB")).toBe(false);
  });
});
