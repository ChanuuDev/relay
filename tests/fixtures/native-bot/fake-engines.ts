// 테스트용 가짜 에이전트 CLI. Codex·Grok·Antigravity의 줄 모양을 흉내 낸다(받은 인자로 어느 것인지 안다).
// 환경 변수 FAKE_AGENT_SCENARIO: ok | missing(이어 갈 세션이 없다) | denied(허락하지 않은 일을 하려 했다)
export {};
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
const scenario = process.env.FAKE_AGENT_SCENARIO ?? "ok";
const emit = (event: unknown) => process.stdout.write(`${JSON.stringify(event)}\n`);
const fail = (text: string): never => { process.stderr.write(`${text}\n`); process.exit(1); };

if (args[0] === "--version") { process.stdout.write("fake-cli 9.8.7 (test)\n"); process.exit(0); }
if (args[0] === "models") { process.stdout.write("gemini-fake-high\tGemini Fake (High)\ngemini-fake-low\tGemini Fake (Low)\n"); process.exit(0); }
if (args[0] === "usage") {
  const bucket = (window: string, left: number) => ({ window, remaining_fraction: left, reset_time: new Date(Date.now() + 3_600_000).toISOString() });
  emit({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [bucket("weekly", 0.68), bucket("5h", 0.99)] }, { name: "Claude and GPT models", buckets: [bucket("weekly", 1), bucket("5h", 1)] }] } } });
  process.exit(0);
}
if (args[0] === "app-server") {
  for await (const line of console) {
    const request = JSON.parse(line) as { id?: string; method?: string };
    if (request.method === "initialize") emit({ id: request.id, result: {} });
    if (request.method === "skills/list") {
      emit({ id: request.id, result: { data: [{ skills: [
        { name: "doc", description: "문서를 다룹니다", scope: "user", enabled: true, path: "C:\\skills\\doc\\SKILL.md" },
        { name: "imagegen", shortDescription: "그림을 그립니다", scope: "system", enabled: true },
      ] }] } });
      process.exit(0);
    }
    if (request.method === "account/rateLimits/read") {
      emit({ id: request.id, result: { rateLimits: { primary: { usedPercent: 6, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3_600 }, secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 400_000 }, planType: "plus" } } });
      process.exit(0);
    }
  }
}
if (args[0] === "agent" && args[1] === "stdio") {
  emit({ jsonrpc: "2.0", id: 1, result: { _meta: { modelState: { currentModelId: "grok-fake", availableModels: [{ modelId: "grok-fake", name: "Grok Fake", _meta: { supportsReasoningEffort: true, reasoningEfforts: [{ value: "low" }, { value: "high" }] } }] } } } });
  process.exit(0);
}

if (args[0] === "inspect") {
  process.stdout.write(`${JSON.stringify({ skills: [{ name: "check", description: "고친 것을 확인합니다", source: { type: "user", path: "C:\\skills\\check\\SKILL.md" } }], mcpServers: [{ name: "search", source: { type: "configToml" } }] })}\n`);
  process.exit(0);
}

if (args[0] === "exec") {
  // Codex: 글은 표준 입력으로 오고, 세션 ID는 CLI가 정한다.
  const said = (await Bun.stdin.text()).trim();
  const resumed = value("resume");
  // 화면 시험: 말에 `#refuse`가 있으면 처음 한 번은 말을 받지 못하고 끝난다(시작하기 전의 실패).
  const marker = `${process.env.RELAY_USER_HOME}/refused`;
  if (said.includes("#refuse") && process.env.RELAY_USER_HOME && !existsSync(marker)) { writeFileSync(marker, "1"); fail("Error: usage limit reached"); }
  if (scenario === "missing" && resumed) fail(`Error: thread/resume: thread/resume failed: no rollout found for thread id ${resumed} (code -32600)`);
  emit({ type: "thread.started", thread_id: resumed ?? process.env.FAKE_AGENT_SESSION ?? "0c0de000-0000-4000-8000-000000000001" });
  emit({ type: "turn.started" });
  emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "살펴보겠습니다." } });
  emit({ type: "item.started", item: { id: "item_1", type: "command_execution", command: "\"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -Command 'git status'", aggregated_output: "", exit_code: null, status: "in_progress" } });
  emit({ type: "item.completed", item: { id: "item_1", type: "command_execution", command: "\"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe\" -Command 'git status'", aggregated_output: "ok", exit_code: 0, status: "completed" } });
  if (said.endsWith("#later")) await Bun.sleep(5500);
  emit({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: said.endsWith("#mode") ? value("-s") ?? (args.includes("--dangerously-bypass-approvals-and-sandbox") ? "full" : "unknown") : `코덱스가 받은 말: ${said}` } });
  emit({ type: "turn.completed", usage: { input_tokens: 3, output_tokens: 5 } });
} else if (value("--prompt-file")) {
  // Grok: 글은 파일로 오고, 세션 ID는 Relay가 정한다. 줄 모양은 Claude Code와 같다.
  const said = readFileSync(value("--prompt-file")!, "utf8").trim();
  const resumed = value("-r");
  if (scenario === "missing" && resumed) fail("Error: Failed to restore session from remote: session not found");
  const session = resumed ?? value("-s");
  emit({ type: "system", subtype: "init", session_id: session, apiKeySource: "oauth", model: "grok-fake", permissionMode: value("--permission-mode") });
  emit({ type: "assistant", message: { model: "grok-fake", content: [{ type: "tool_use", id: "call-1", name: "read_file", input: { target_file: "C:/relay/demo/SOUL.md" } }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: "ok" }] } });
  if (scenario === "denied") {
    emit({ type: "assistant", message: { model: "grok-fake", content: [{ type: "tool_use", id: "call-2", name: "run_terminal_command", input: { command: "git status" } }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-2", is_error: true, content: "User cancelled the execution for tool `run_terminal_command`" }] } });
    emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, stop_reason: "cancelled", errors: ["cancelled"], session_id: session });
    process.exit(1);
  }
  emit({ type: "assistant", message: { model: "grok-fake", content: [{ type: "text", text: `그록이 받은 말: ${said}` }] } });
  emit({ type: "result", subtype: "success", is_error: false, result: `그록이 받은 말: ${said}`, num_turns: 2, stop_reason: "end_turn", session_id: session });
} else {
  // Antigravity: 글은 표준 입력의 JSON 줄로 오고, 세션 ID는 CLI가 정한다.
  const said = (JSON.parse((await Bun.stdin.text()).trim().split("\n")[0]!) as { message: { content: Array<{ text: string }> } }).message.content[0]!.text;
  const resumed = value("--conversation");
  if (scenario === "missing" && resumed) {
    emit({ event: "result", result: { status: "ERROR", response: "", error: `conversation "${resumed}" not found` } });
    process.exit(1);
  }
  const id = resumed ?? "0a9e0000-0000-4000-8000-000000000001";
  const step = (update: Record<string, unknown>) => emit({ event: "step_update", step_update: { conversation_id: id, ...update } });
  emit({ event: "init", conversation_id: id, init: { permission_mode: "request-review" } });
  step({ step_index: 0, state: "DONE", step_type: "user_input" });
  const tool = { tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "C:\\relay\\demo\\SOUL.md" } } };
  step({ step_index: 1, state: "ACTIVE", step_type: "tool", ...tool });
  step({ step_index: 1, state: "DONE", step_type: "tool", ...tool });
  if (scenario === "denied") {
    step({ step_index: 2, state: "ERROR", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "git status" }, error: { message: "permission check failed" } } });
    emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } });
    process.exit(0);
  }
  for (const part of ["안티그래비티가 받은 말: ", said]) step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: part });
  step({ step_index: 2, state: "DONE", step_type: "agent_response" });
  emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: `안티그래비티가 받은 말: ${said}`, usage: { input_tokens: 3 } } });
}
