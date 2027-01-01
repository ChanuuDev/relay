import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { chatStepsOf, type NativeBot } from "@relay/core";
import { claudeCommand, permissionLine, reduceLine, sessionName } from "../src/bots/native/claude.engine";
import { attachmentRules, botPermissions, rulePath, suggestRule } from "../src/bots/native/permissions";
import { activityOf, botEnvironment, createEngineState, isRateLimited, replyOf, saysRateLimited, toolDetail } from "../src/bots/native/progress";
import { effortsOf, mainRows, rateUsage, usageRows } from "../src/web/lib/native-bots";

// Claude Code 2.1.341이 실제로 낸 줄 묶음이다. 경로와 ID는 중립 값으로 바꾸고, 쓰지 않는 큰 칸(도구 목록·서명 등)은 뺐다.
const fixture = (name: string) => readFileSync(path.join(import.meta.dir, "fixtures/native-bot/claude-2.1.341", `${name}.jsonl`), "utf8").split("\n");

const bot = (extra: Partial<NativeBot> = {}): Pick<NativeBot, "name" | "level" | "projectPaths" | "allowedTools" | "model" | "effort" | "mcp"> => ({
  name: "조수", level: "work", projectPaths: [], allowedTools: [], model: null, effort: null, mcp: "", ...extra,
});

const command = (extra: Partial<NativeBot> = {}, more: Partial<Parameters<typeof claudeCommand>[0]> = {}) => claudeCommand({
  bot: bot(extra), home: "C:/relay/bots/bot_1", settingsPath: "C:/relay/bots/bot_1/runs/run_1/settings.json",
  sessionId: "11111111-1111-4111-8111-111111111111", resume: false, title: "첫 채팅", ...more,
});

describe("Claude 엔진: 인자와 권한", () => {
  test("작업 수준은 acceptEdits로 돌고, 권한을 묻지 않으며, 규칙은 설정 파일에 적는다", () => {
    const { args, settings } = command({ projectPaths: ["C:/work/relay"], allowedTools: ["Bash(git status *)"], model: "claude-sonnet-5-5", effort: "high" });
    expect(args).toEqual([
      "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--session-id", "11111111-1111-4111-8111-111111111111", "--name", "조수 · 첫 채팅",
      "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--add-dir", "C:/work/relay",
      "--strict-mcp-config", "--settings", "C:/relay/bots/bot_1/runs/run_1/settings.json", "--model", "claude-sonnet-5-5", "--effort", "high",
    ]);
    const permissions = (settings.permissions as { allow: string[]; deny: string[] });
    expect(settings.autoMemoryDirectory).toBe(path.join("C:/relay/bots/bot_1/runs/run_1", "engine-memory"));
    expect(permissions.allow).toContain("Bash(git status *)");
    expect(permissions.allow).toContain("Bash(relay)");
    expect(permissions.allow).toContain("Bash(relay *)");
    expect(permissions.allow).not.toContain("Read");
    expect(permissions.deny.join()).not.toContain("Bash(relay");
  });

  test("스페이스의 작업 디렉토리에서 띄우면 집 폴더를 더해 지침을 읽고, 그 폴더의 프로젝트 설정이 권한을 넓히지 못하게 한다", () => {
    const work = command({ projectPaths: ["C:/work/relay"] }, { cwd: "C:/work/relay" });
    expect(work.args.join(" ")).toContain("--add-dir C:/relay/bots/bot_1 --add-dir C:/work/relay --setting-sources user --append-system-prompt Relay 안내:");
    expect(work.env).toEqual({ CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" });
    expect(work.settings.autoMemoryEnabled).toBe(false);
    expect(work.settings.autoMemoryDirectory).toBe(path.join("C:/relay/bots/bot_1/runs/run_1", "engine-memory"));
    const full = command({ level: "full" }, { cwd: "C:/work/relay" });
    expect(full.args).toContain("--add-dir");
    expect(full.args).not.toContain("--setting-sources");
    // 집 폴더에서 띄우는 차례는 그대로다.
    const home = command({}, { cwd: "C:/relay/bots/bot_1" });
    expect(home.args).not.toContain("--append-system-prompt");
    expect(home.env).toBeUndefined();
  });

  test("읽기 수준은 dontAsk로 돌고, 도구를 줄이며, Read를 이름만 허락하지 않고, Relay 외의 추가 명령은 열지 않는다", () => {
    const { args, settings } = command({ level: "read", allowedTools: ["Bash(git status *)"] });
    expect(args.slice(args.indexOf("--permission-mode"), args.indexOf("--strict-mcp-config"))).toEqual(["--permission-mode", "dontAsk", "--tools", "Read,Glob,Grep,Bash,Skill,Write,Edit"]);
    expect(args).not.toContain("--permission-prompts");
    const permissions = (settings.permissions as { allow: string[]; deny: string[] });
    expect(permissions.allow).toContain("Bash(relay *)");
    expect(permissions.allow).toContain("Bash(relay.exe *)");
    expect(permissions.deny.join()).not.toContain("Bash(relay");
    for (const closed of ["Read", "Bash(git status *)", "Bash(*)"]) expect(permissions.allow).not.toContain(closed);
  });

  test("전체 액세스에서는 CLI에 도구·MCP 제한을 추가하지 않는다", () => {
    const { args, settings } = command({ level: "full" });
    expect(args).toContain("bypassPermissions");
    expect(args).not.toContain("--tools");
    expect(args).not.toContain("--strict-mcp-config");
    expect(settings.permissions).toBeUndefined();
    expect(settings.autoMemoryDirectory).toBe(path.join("C:/relay/bots/bot_1/runs/run_1", "engine-memory"));
  });

  test("화면에서 허락받기: 작업 수준은 그대로, 읽기 수준은 기본 방식으로 돌며 표준 입력으로 묻는다. 전부 수준은 물을 것이 없다", () => {
    const work = command({}, { ask: true }).args;
    expect(work).toEqual(expect.arrayContaining(["acceptEdits", "--permission-prompt-tool", "stdio"]));
    expect(work).not.toContain("--permission-prompts");
    const read = command({ level: "read" }, { ask: true }).args;
    expect(read).toEqual(expect.arrayContaining(["default", "--permission-prompt-tool"]));
    expect(read).not.toContain("dontAsk");
    expect(command({ level: "full" }, { ask: true }).args).not.toContain("--permission-prompt-tool");
    // 제 차례의 설정을 고치거나, 창이 있어야 하는 도구를 쓰지 못한다.
    const deny = (command().settings.permissions as { deny: string[] }).deny;
    expect(deny).toEqual(expect.arrayContaining(["Edit(//c/relay/bots/bot_1/runs/**)", "Edit(//c/relay/bots/bot_1/.claude/**)", "Edit(//c/relay/bots/bot_1/.mcp.json)", "AskUserQuestion"]));
  });

  test("질문을 받는 차례: 전체 액세스에서도 표준 입력으로 묻게 띄우고, 질문 도구를 막지 않는다. 읽기 수준은 기본 방식으로 돌며 그 도구를 더한다", () => {
    // 전체 액세스: 방식은 그대로이고, 질문 도구의 요청만 표준 입력으로 온다.
    const full = command({ level: "full" }, { question: true });
    expect(full.args).toEqual(expect.arrayContaining(["bypassPermissions", "--permission-prompt-tool", "stdio"]));
    expect(full.settings.permissions).toBeUndefined();
    // 작업 수준에서 허락을 묻지 않아도 질문은 받는다. 질문 밖의 요청은 지킴이가 그 자리에서 거절한다.
    const work = command({}, { question: true });
    expect(work.args).toEqual(expect.arrayContaining(["acceptEdits", "--permission-prompt-tool", "stdio"]));
    expect(work.args).not.toContain("--permission-prompts");
    const deny = (work.settings.permissions as { deny: string[] }).deny;
    expect(deny).not.toContain("AskUserQuestion");
    expect(deny).toEqual(expect.arrayContaining(["EnterPlanMode", "ExitPlanMode"]));
    // 읽기 수준의 dontAsk는 질문 도구도 막는다. 기본 방식으로 돌고 쓸 도구에 질문 도구를 더한다.
    const read = command({ level: "read" }, { question: true }).args;
    expect(read.slice(read.indexOf("--permission-mode"), read.indexOf("--strict-mcp-config"))).toEqual(["--permission-mode", "default", "--permission-prompt-tool", "stdio", "--tools", "Read,Glob,Grep,Bash,Skill,Write,Edit,AskUserQuestion"]);
    // 질문을 받지 않는 차례(예약·전달)에는 예전처럼 그 도구를 막는다.
    expect((command().settings.permissions as { deny: string[] }).deny).toContain("AskUserQuestion");
    expect(command({ level: "read" }).args.join(" ")).not.toContain("AskUserQuestion");
  });

  test("전체 액세스에서는 사용자 MCP에 봇의 설정을 더하고, 작업 수준이면 그 도구를 허락한다. 읽기 수준에는 붙이지 않는다", () => {
    const mcp = JSON.stringify({ mcpServers: { docs: { command: "npx" }, "my-api": { type: "http", url: "https://example.com/mcp" } } });
    const mcpPath = "C:/relay/bots/.live/run_1.mcp.json";
    const work = command({ mcp }, { mcpPath });
    expect(work.mcp).toBe(mcp);
    expect(work.args.slice(work.args.indexOf("--mcp-config"))).toEqual(["--mcp-config", mcpPath, "--strict-mcp-config", "--settings", "C:/relay/bots/bot_1/runs/run_1/settings.json"]);
    expect((work.settings.permissions as { allow: string[] }).allow).toEqual(expect.arrayContaining(["mcp__docs", "mcp__my-api"]));
    const full = command({ mcp, level: "full" }, { mcpPath });
    expect(full.args).toContain("--mcp-config");
    expect(full.args).not.toContain("--strict-mcp-config");
    expect(full.settings.permissions).toBeUndefined();
    for (const none of [command({ mcp, level: "read" }, { mcpPath }), command({}, { mcpPath })]) {
      expect(none.args).not.toContain("--mcp-config");
      expect(none.args).toContain("--strict-mcp-config");
      expect(none.mcp).toBeUndefined();
    }
  });

  test("이어 가는 차례는 --resume으로 같은 세션을 잇고, 세션 이름은 옵션으로 읽히지 않는다", () => {
    const { args } = command({}, { resume: true });
    expect(args.slice(6, 9)).toEqual(["--resume", "11111111-1111-4111-8111-111111111111", "--allow-account-switch"]);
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
      PATH: "C:/bin", CLAUDE_CODE_SESSION_ID: "abc", CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "C:/claude", CLAUDE_CODE_USE_BEDROCK: "1", ORCA_CLI_COMMAND: "orca", ORCA_BOT_ID: "1", CODEX_THREAD_ID: "t",
      RELAY_BOT_ID: "old", RELAY_DATA_DIR: "C:/data", ANTHROPIC_API_KEY: "k", EMPTY: undefined,
    }, { RELAY_BOT_ID: "bot_1", RELAY_CHAT_ID: "cht_1" });
    expect(env).toEqual({ PATH: "C:/bin", CLAUDE_CONFIG_DIR: "C:/claude", CLAUDE_CODE_USE_BEDROCK: "1", ORCA_CLI_COMMAND: "orca", RELAY_DATA_DIR: "C:/data", ANTHROPIC_API_KEY: "k", RELAY_BOT_ID: "bot_1", RELAY_CHAT_ID: "cht_1" });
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

  test("허락을 묻는 줄은 물음이 되고, 답하거나 거둬지거나 결과가 오면 사라진다. 이미 답한 물음은 다시 묻지 않는다", () => {
    const state = createEngineState({ suggestRules: true });
    const line = (value: unknown) => reduceLine(state, JSON.stringify(value));
    const ask = (id: string, tool: string, input: unknown) => line({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: `t_${id}`, description: "설명\n둘째 줄" } });
    state.answered.add("r0");
    ask("r0", "Bash", { command: "git push" });
    ask("r1", "Bash", { command: "git push origin main" });
    ask("r1", "Bash", { command: "git push origin main" });
    ask("r2", "Write", { file_path: "C:/a.txt", content: "본문" });
    ask("r3", "mcp__x", { a: 1 });
    line({ type: "control_request", request_id: "r9", request: { subtype: "hook_callback" } });
    const { asks } = activityOf(state.progress);
    expect(asks).toEqual([
      { id: "r1", tool: "Bash", detail: "git push origin main", reason: "설명 둘째 줄", rule: "Bash(git push *)", at: expect.any(Number) },
      { id: "r2", tool: "Write", detail: "C:/a.txt\n\n본문", reason: "설명 둘째 줄", at: expect.any(Number) },
      { id: "r3", tool: "mcp__x", detail: "{\"a\":1}", reason: "설명 둘째 줄", rule: "mcp__x", at: expect.any(Number) },
    ]);
    const always = JSON.parse(permissionLine(state.progress.asks[0]!, "always"));
    expect(always.response).toEqual({ subtype: "success", request_id: "r1", response: { behavior: "allow", updatedInput: { command: "git push origin main" },
      updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git push *" }], behavior: "allow", destination: "session" }] } });
    expect(JSON.parse(permissionLine(state.progress.asks[1]!, "allow")).response.response).toEqual({ behavior: "allow", updatedInput: { file_path: "C:/a.txt", content: "본문" } });
    expect(JSON.parse(permissionLine(state.progress.asks[1]!, "deny")).response.response).toMatchObject({ behavior: "deny" });
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t_r1", content: "ok" }] } });
    line({ type: "control_cancel_request", request_id: "r2" });
    expect(state.progress.asks.map((item) => item.id)).toEqual(["r3"]);
    line({ type: "result", subtype: "success", result: "끝" });
    expect(activityOf(state.progress).asks).toBeUndefined();
  });

  test("공개 응답 · Claude 할 일의 제목과 실제로 성공한 상태 변경만 표시한다", () => {
    const state = createEngineState();
    const call = (id: string, name: string, input: object, result: object) => {
      reduceLine(state, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } }));
      reduceLine(state, JSON.stringify({ type: "user", tool_use_result: result, message: { content: [{ type: "tool_result", tool_use_id: id }] } }));
    };
    call("a", "TaskCreate", { subject: "문서 검토", description: "숨김" }, { task: { id: "1", subject: "문서 검토" } });
    call("b", "TaskUpdate", { taskId: "1", status: "in_progress" }, { success: false });
    call("c", "TaskUpdate", { taskId: "1" }, { success: true, statusChange: { from: "pending", to: "completed" } });
    expect(state.progress.notes).toEqual(["예정 · 문서 검토", "완료 · 문서 검토"]);
  });

  test("공개 응답 · Claude 서버 검색, 도구 요약, 할 일과 자동 정리를 최종 답과 분리한다", () => {
    const state = createEngineState();
    const line = (event: object) => reduceLine(state, JSON.stringify(event));
    line({ type: "assistant", message: { content: [
      { type: "server_tool_use", id: "search", name: "web_search", input: { query: "결과 대조" } },
      { type: "web_search_tool_result", tool_use_id: "search", content: [{ type: "web_search_result", encrypted_content: "숨김" }] },
      { type: "tool_use", name: "TodoWrite", id: "list", input: { todos: [{ content: "결과 확인", status: "completed" }] } },
    ] } });
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "list", content: "숨김" }] } });
    line({ type: "tool_use_summary", summary: "공개 검색을 마쳤습니다." });
    line({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto" } });
    line({ type: "result", subtype: "success", result: "", structured_output: { count: 2 } });
    const steps = activityOf(state.progress, { final: true }).steps!;
    expect(steps[0]).toMatchObject({ name: "WebSearch", detail: "결과 대조", state: "done" });
    expect(JSON.stringify(steps)).toContain("완료 · 결과 확인");
    expect(steps.slice(-2)).toMatchObject([{ text: "공개 검색을 마쳤습니다." }, { text: "컨텍스트를 자동으로 정리했습니다." }]);
    expect(state.progress.reply).toContain('"count": 2');
    expect(JSON.stringify(steps)).not.toContain("숨김");
  });

  test("도구 사이의 긴 공개 설명과 추가 질문 답변은 자르지 않고 도구 출력과 내부 블록은 표시하지 않는다", () => {
    const state = createEngineState();
    const line = (value: unknown) => reduceLine(state, JSON.stringify(value));
    const say = (text: string) => line({ type: "assistant", message: { content: [{ type: "text", text }] } });
    const details = "검토한 내용입니다.\n".repeat(500) + "시연 파일은 demo.html입니다.";
    say(details);
    line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "비공개" }, { type: "tool_use", name: "Read", id: "one", input: {} }] } });
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "one", content: "도구 원문" }] } });
    line({ type: "assistant", message: { content: "결과 확인" } });
    line({ type: "result", subtype: "success", parent_tool_use_id: "one", result: "하위 도구 응답" });
    line({ type: "result", subtype: "success", result: "결과 확인 후 수정했습니다." });
    const notes = (final: boolean) => chatStepsOf(activityOf(state.progress, { final })).flatMap(step => step.kind === "note" ? [step.text] : []);
    expect(notes(false).map(text => text.length)).toEqual([details.length, 5, "결과 확인 후 수정했습니다.".length]);
    expect(notes(true)).toEqual([details, "결과 확인"]);
  });

  test("도는 중에 더한 말로 답이 둘로 나뉘면 이어 붙이고, 차례 수를 더한다", () => {
    const state = createEngineState();
    const line = (value: unknown) => reduceLine(state, JSON.stringify(value));
    line({ type: "system", subtype: "init", session_id: "s" });
    line({ type: "result", subtype: "success", result: "첫 답", num_turns: 2, total_cost_usd: 0.1 });
    expect(activityOf(state.progress).steps).toEqual([{ kind: "note", text: "첫 답" }]);
    line({ type: "system", subtype: "init", session_id: "s" });
    expect(state.progress.finished).toBe(false);
    line({ type: "result", subtype: "success", result: "둘째 답", num_turns: 1, total_cost_usd: 0.15 });
    expect(replyOf(state.progress)).toBe("첫 답\n\n둘째 답");
    const done = activityOf(state.progress, { final: true });
    expect(chatStepsOf(done)).toEqual([{ kind: "note", text: "첫 답" }]);
    expect(replyOf(state.progress).slice(done.shownReplyChars)).toBe("둘째 답");
    expect(state.progress).toMatchObject({ finished: true, turns: 3, costUsd: 0.15 });
  });

  test("이어 가려던 세션이 없으면 실패와 함께 세션 없음을 알린다", () => {
    const state = createEngineState();
    for (const line of fixture("missing-session")) reduceLine(state, line);
    expect(state.progress).toMatchObject({ finished: true, failed: true, sessionMissing: true, reply: "" });
    expect(state.progress.error).toContain("No conversation found");
  });

  test("서브에이전트의 속 걸음을 분리하고, 실패한 차례의 글은 오류가 된다", () => {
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
    expect(activityOf(state.progress).subagents).toMatchObject([{ name: "코드 찾기", state: "running", steps: [
      { kind: "request", text: "..." }, { kind: "tool", name: "Grep", detail: "x", state: "done" },
    ] }]);
    feed({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796964600, unifiedWindows: { five_hour: { utilization: 1, status: "rejected" } } } });
    expect(isRateLimited(state.progress.rate)).toBe(true);
    feed({ type: "result", subtype: "success", is_error: true, result: "API Error: 429 한도에 걸렸습니다", num_turns: 1, permission_denials: [{ tool_name: "Bash", tool_use_id: "t9", tool_input: { command: "npm test" } }] });
    expect(state.progress).toMatchObject({ finished: true, failed: true, reply: "", error: "API Error: 429 한도에 걸렸습니다", sessionMissing: false });
    expect(state.progress.denials).toEqual([{ tool: "Bash", detail: "npm test", rule: "Bash(npm test *)" }]);
    expect(activityOf(state.progress, { final: true }).steps).toEqual([{ kind: "tool", name: "Task", state: "failed", detail: "코드 찾기" }]);
  });

  test("서브에이전트로 부른 Codex와 Claude 하위 작업의 대화·실패·재시작을 분리한다", () => {
    const state = createEngineState();
    const feed = (event: object) => reduceLine(state, JSON.stringify(event));
    feed({ type: "assistant", message: { model: "parent", content: [
      { type: "tool_use", name: "Bash", id: "cmd", input: { command: 'codex exec "검토해 주세요"' } },
      { type: "tool_use", name: "Agent", id: "task", input: { name: "검수", prompt: "문구 확인" } },
    ] } });
    feed({ type: "assistant", parent_tool_use_id: "task", message: { model: "child", content: [
      { type: "thinking", text: "private" }, { type: "text", text: "확인 중" },
    ] } });
    feed({ type: "result", parent_tool_use_id: "task", subtype: "error", is_error: true, result: "파일 없음" });
    feed({ type: "user", message: { content: [
      { type: "tool_result", tool_use_id: "cmd", content: '{"type":"item.completed","item":{"type":"reasoning","text":"private"}}\n{"type":"item.completed","item":{"type":"agent_message","text":"검토 완료"}}' },
      { type: "tool_result", tool_use_id: "task", is_error: true, content: "파일 없음" },
    ] } });
    const saved = activityOf(state.progress);
    expect(state.progress).toMatchObject({ finished: false, failed: false, model: "parent", notes: [], tools: 2 });
    expect(JSON.stringify(saved)).not.toContain("private");
    expect(saved.subagents).toMatchObject([
      { name: "Codex", state: "done", steps: [{ text: "검토해 주세요" }, { text: "검토 완료" }] },
      { name: "검수", model: "child", state: "failed", steps: [{ text: "문구 확인" }, { text: "확인 중" }, { kind: "error", text: "파일 없음" }] },
    ]);
    feed({ type: "relay_retry" });
    expect(activityOf(state.progress).subagents).toBeUndefined();
  });

  test("서브에이전트 기록은 원격 보고 한도 안에 첫 지시와 최신 글을 남긴다", () => {
    const state = createEngineState();
    for (let i = 0; i < 12; i++) {
      const id = "child" + i;
      reduceLine(state, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Agent", input: { prompt: "처음" } }] } }));
      for (let j = 0; j < 10; j++) reduceLine(state, JSON.stringify({ type: "assistant", parent_tool_use_id: id, message: { content: String(j) + "중".repeat(6000) } }));
    }
    const saved = activityOf(state.progress);
    expect(JSON.stringify(saved.subagents).length).toBeLessThan(160_000);
    expect(saved.subagents?.every(agent => agent.truncated && agent.steps[0]?.kind === "request" && JSON.stringify(agent.steps.at(-1)).includes("9중"))).toBe(true);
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

describe("컨텍스트 윈도우", () => {
  const said = (usage: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-5", content: [{ type: "text", text: "글" }], usage }, parent_tool_use_id: null, ...extra });

  test("마지막 호출에 보낸 토큰을 세고, 차례가 끝나면 제 모델의 한도를 붙인다. 서브에이전트의 것은 세지 않는다", () => {
    const state = createEngineState();
    expect(activityOf(state.progress).context).toBeUndefined();
    reduceLine(state, said({ input_tokens: 3, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 9_997, output_tokens: 700 }));
    expect(activityOf(state.progress).context).toEqual({ used: 50_000 });
    reduceLine(state, said({ input_tokens: 900 }, { parent_tool_use_id: "toolu_1" }));
    reduceLine(state, said({ input_tokens: 10, cache_read_input_tokens: 59_990 }));
    reduceLine(state, JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "글", modelUsage: { "claude-haiku-5-5": { contextWindow: 200_000 }, "claude-opus-5-5[1m]": { contextWindow: 1_000_000 } } }));
    expect(activityOf(state.progress, { final: true }).context).toEqual({ used: 60_000, window: 1_000_000 });
  });
});

describe("한도", () => {
  test("구독 사용량: 다시 찬 구간은 쓰지 않은 것으로 보고, 한도가 모델마다 따로면 지금 모델의 것을 고른다", () => {
    const now = Date.parse("2026-12-11T12:00:00");
    const usage = { engine: "claude" as const, at: now, windows: [
      { label: "5시간", ratio: 0.9, resetsAt: now / 1000 - 60 }, { label: "7일", ratio: 0.42, resetsAt: now / 1000 + 3_600 }, { label: "7일", ratio: 0.1, group: "Opus" }, { label: "7일", ratio: 0.14, group: "Fable" },
    ] };
    const rows = usageRows(usage, now);
    expect(rows).toEqual([
      { label: "5시간", ratio: 0, group: null, resetsAt: null, left: null }, { label: "7일", ratio: 0.42, group: null, resetsAt: "오후 1:00", left: "1시간" },
      { label: "7일", ratio: 0.1, group: "Opus", resetsAt: null, left: null }, { label: "7일", ratio: 0.14, group: "Fable", resetsAt: null, left: null },
    ]);
    const left = (minutes: number) => usageRows({ engine: "antigravity", at: now, windows: [{ label: "7일", ratio: 0, resetsAt: now / 1000 + minutes * 60 }] }, now)[0]!.left;
    expect([left(0.5), left(59), left(170), left(1_440), left(4 * 1_440 + 700)]).toEqual(["1분", "59분", "2시간 50분", "1일", "4일"]);
    // 모델을 가리지 않는 한도에, 지금 모델에 따로 둔 것만 더한다.
    expect(mainRows(rows, "claude-opus-5-5")).toEqual(rows.slice(0, 3));
    expect(mainRows(rows, "claude-sonnet-5-6")).toEqual(rows.slice(0, 2));
    expect(mainRows(rows, null)).toEqual(rows.slice(0, 2));
    expect(usageRows(undefined)).toEqual([]);
    const split = [{ label: "5시간", ratio: 0.1, group: "Gemini", resetsAt: null, left: null }, { label: "5시간", ratio: 0.2, group: "Claude/GPT", resetsAt: null, left: null }];
    expect(mainRows(split, "claude-fake")).toEqual([split[1]!]);
    expect(mainRows(split, null)).toEqual([split[0]!]);
    expect(mainRows([], null)).toEqual([]);
  });

  test("추론 강도는 그 모델이 받는 것만 고른다", () => {
    const listed = { engine: "claude" as const, models: [{ id: "opus", label: "Opus", efforts: ["low" as const, "max" as const] }, { id: "haiku", label: "Haiku", efforts: [] }], base: { efforts: ["low" as const, "high" as const] } };
    expect(effortsOf(listed, null)).toEqual(["low", "high"]);
    expect(effortsOf(listed, "opus")).toEqual(["low", "max"]);
    expect(effortsOf(listed, "haiku")).toEqual([]);
    expect(effortsOf(listed, "직접 적은 모델")).toEqual(["low", "max"]);
    expect(effortsOf(undefined, null)).toContain("xhigh");
  });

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
