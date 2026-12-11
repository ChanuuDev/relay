// 테스트용 가짜 에이전트 CLI. Claude Code의 stream-json 줄 모양을 흉내 내 천천히 쓴다.
// 인자: --scenario <ok|slow|crash|missing|silent> [--resume <id> | --session-id <id>] [--delay <ms>]
export {};

const args = process.argv.slice(2);
const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
// 어댑터 시험에서는 진짜 Claude Code 인자가 그대로 온다. 그때는 환경 변수로 장면을 고른다.
let scenario = value("--scenario") ?? process.env.FAKE_AGENT_SCENARIO ?? "ok";
const delay = Number(value("--delay") ?? process.env.FAKE_AGENT_DELAY ?? 60);
const resume = value("--resume");
const session = resume ?? value("--session-id") ?? "00000000-0000-4000-8000-000000000000";
const said = (await Bun.stdin.text()).trim();
// 화면 테스트에서는 보낸 말로 장면을 고른다: 말에 `#slow`·`#denied`·`#crash`가 들어 있으면 그 장면이다.
scenario = /#(slow|denied|crash|silent)\b/.exec(said)?.[1] ?? scenario;
const emit = (event: unknown) => process.stdout.write(`${JSON.stringify(event)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (scenario === "missing" && resume) {
  emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: session, errors: [`No conversation found with session ID: ${session}`], startup_failure_reason: "resume_target_not_found" });
  process.exit(1);
}
if (scenario === "silent") { process.stderr.write("fatal: could not start\n"); process.exit(3); }

emit({ type: "system", subtype: "init", session_id: session, model: "fake-model", apiKeySource: "none", claude_code_version: "0.0.0-fake" });
emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1796964600, unifiedWindows: { five_hour: { utilization: 0.1 } } } });
emit({ type: "assistant", message: { model: "fake-model", content: [{ type: "text", text: "살펴보겠습니다." }] }, parent_tool_use_id: null });
emit({ type: "assistant", message: { model: "fake-model", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "C:/relay/demo/SOUL.md" } }] }, parent_tool_use_id: null });
await sleep(delay);
if (scenario === "crash") { process.stderr.write("first line\nboom: agent crashed\n"); process.exit(3); }
if (scenario === "slow") await sleep(60_000);
emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }, parent_tool_use_id: null });
const denials: unknown[] = [];
if (scenario === "denied") {
  // 권한이 없어 거부된 명령 하나. 작업 수준의 봇이면 화면이 「이 명령 허락」을 보인다.
  const input = { command: "git status --short", description: "작업 트리 보기" };
  emit({ type: "assistant", message: { model: "fake-model", content: [{ type: "tool_use", id: "t2", name: "Bash", input }] }, parent_tool_use_id: null });
  emit({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "t2", session_id: session });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "Permission to use Bash has been denied." }] }, parent_tool_use_id: null });
  denials.push({ tool_name: "Bash", tool_use_id: "t2", tool_input: input });
}
// 여러 바이트 글자가 조각으로 나뉘어 와도 깨지지 않는지 보려고 한 줄을 둘로 나눠 쓴다.
const line = `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `받은 말: ${said}` }] }, parent_tool_use_id: null })}\n`;
const bytes = Buffer.from(line, "utf8");
const cut = bytes.indexOf(Buffer.from("받", "utf8")) + 1;
process.stdout.write(bytes.subarray(0, cut));
await sleep(delay);
process.stdout.write(bytes.subarray(cut));
emit({ type: "result", subtype: "success", is_error: false, result: `받은 말: ${said}`, num_turns: 2, total_cost_usd: 0.0012, duration_ms: 321, session_id: session, permission_denials: denials, usage: { input_tokens: 3, output_tokens: 5 } });
