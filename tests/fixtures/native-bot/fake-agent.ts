// 테스트용 가짜 에이전트 CLI. Claude Code의 stream-json 줄 모양을 흉내 내 천천히 쓴다.
// 인자: --scenario <ok|slow|pulse|crash|missing|silent> [--resume <id> | --session-id <id>] [--delay <ms>]
import { askedOf, heardOf } from "./heard";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write("2.1.341 (Fake Code)\n"); process.exit(0); }
const value = (flag: string) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
// 어댑터 시험에서는 진짜 Claude Code 인자가 그대로 온다. 그때는 환경 변수로 장면을 고른다.
let scenario = value("--scenario") ?? process.env.FAKE_AGENT_SCENARIO ?? "ok";
const delay = Number(value("--delay") ?? process.env.FAKE_AGENT_DELAY ?? 60);
/** 고른 모델. 고르지 않았으면 이 에이전트의 기본 모델이다. */
const using = value("--model") ?? "fake-model";
const resume = value("--resume");
const session = resume ?? value("--session-id") ?? "00000000-0000-4000-8000-000000000000";
// 진짜 인자(`--input-format stream-json`)로 오면 표준 입력은 줄마다 JSON이다: 첫 말, 도는 중에 더한 말, 권한을 묻는 줄의 답.
const live = value("--input-format") === "stream-json";
const asks = value("--permission-prompt-tool") === "stdio";
/** 모델 목록을 묻는 줄(`initialize`)의 답. */
const models = [
  { value: "default", displayName: "Default", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high"] },
  { value: "opus", displayName: "Opus Fake", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
  { value: "haiku", displayName: "Haiku Fake", supportsEffort: false },
];
/** 쓸 수 있는 스킬과 명령(`initialize`의 답에 함께 온다). 화면에 보이지 않아야 할 명령(`clear`)도 섞여 있다. */
const commands = [
  { name: "회의록", description: "회의 메모와 녹음을 다시 쓸 수 있는 문서로 정리합니다 (user)", descriptionEnding: "(user)", argumentHint: "[메모 파일]" },
  { name: "pdf", description: "PDF를 만들고 합치고 나눕니다. 표와 글도 뽑아냅니다 (user)", descriptionEnding: "(user)" },
  { name: "frontend-design", description: "눈에 띄는 화면을 만듭니다. 흔한 틀에서 벗어난 배치와 글꼴, 색을 고릅니다 (user)", descriptionEnding: "(user)" },
  { name: "relay-session", description: "Relay에 세션의 맥락을 기록하고 이어받습니다 (user)", descriptionEnding: "(user)" },
  { name: "배포-점검", description: "배포하기 전에 빠진 것이 없는지 살펴봅니다 (project)", descriptionEnding: "(project)" },
  { name: "design:taste", description: "화면의 완성도를 높입니다" },
  { name: "goal", description: "Set a goal", builtin: true, argumentHint: "<condition>" },
  { name: "compact", description: "Clear history", builtin: true },
  { name: "code-review", description: "Review code", builtin: true, aliases: ["review"] },
  { name: "security-review", description: "Review security", builtin: true },
  { name: "clear", description: "Start over", builtin: true },
];
type Reply = { behavior?: string; message?: string; updatedInput?: { answers?: Record<string, string>; questions?: unknown[] } };
type Line = { type?: string; request_id?: string; request?: { subtype?: string }; message?: { content?: Array<{ text?: string }> }; response?: { request_id?: string; response?: Reply } };
const words: string[] = [];
let followUpHint = "";
let goal = "", interrupted = false;
const answers = new Map<string, string>();
/** 요청마다 받은 답의 수와 첫 답. 진짜 CLI는 첫 답만 쓴다. 답이 두 번 오면 여기 수로 드러난다. */
const replies = new Map<string, number>();
const firstReply = new Map<string, Reply>();
let ended = false;
let wake = () => {};
const arrived = () => new Promise<void>((resolve) => { wake = resolve; });
/** 조건이 맞을 때까지 새 줄을 기다린다. 표준 입력이 닫혔거나 시간이 다하면 그만둔다. */
const waitFor = async (done: () => boolean, limit = 60_000) => {
  const deadline = Date.now() + limit;
  while (!done() && !ended && Date.now() < deadline) await Promise.race([arrived(), new Promise((resolve) => setTimeout(resolve, 50))]);
};
if (live) {
  void (async () => {
    let buffer = "";
    const decoder = new TextDecoder();
    for await (const chunk of Bun.stdin.stream() as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = JSON.parse(buffer.slice(0, newline)) as Line;
        buffer = buffer.slice(newline + 1);
        if (line.type === "user") {
          const blocks = line.message?.content ?? [];
          const last = blocks.at(-1)?.text ?? "";
          if (!words.length && blocks.length === 2 && last.startsWith("/goal ")) {
            if (!blocks[0]?.text?.includes("[현재 실행]")) throw new Error("missing goal context");
            goal = last.slice(6);
          }
          if (interrupted && last === "/goal clear") {
            process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "Goal cleared: " + goal }) + "\n");
            return;
          }
          words.push(!words.length && goal ? last : blocks[0]?.text ?? "");
          followUpHint = line.message?.content?.[1]?.text ?? "";
        }
        else if (line.type === "control_request" && line.request?.subtype === "interrupt") {
          interrupted = true;
          process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }) + "\n");
        }
        else if (line.type === "control_request" && line.request?.subtype === "initialize") process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: { models, commands } } })}\n`);
        else if (line.type === "control_request" && line.request?.subtype === "get_usage") process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: {
          subscription_type: "max", rate_limits_available: true, rate_limits: process.env.FAKE_EMPTY_USAGE ? null : { five_hour: { utilization: 41, resets_at: new Date(Date.now() + 2 * 3_600_000).toISOString() }, seven_day: { utilization: 92, resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString() }, seven_day_opus: null,
            limits: [{ kind: "weekly_scoped", percent: 14, resets_at: new Date(Date.now() + 3 * 86_400_000).toISOString(), scope: { model: { display_name: "Fable", id: null } } }] } } } })}\n`);
        else if (line.type === "control_response") {
          const id = line.response?.request_id ?? "";
          replies.set(id, (replies.get(id) ?? 0) + 1);
          if (!firstReply.has(id)) { firstReply.set(id, line.response?.response ?? {}); answers.set(id, line.response?.response?.behavior ?? ""); }
        }
        wake();
      }
    }
    ended = true;
    wake();
  })();
  await waitFor(() => words.length > 0);
} else words.push((await Bun.stdin.text()).trim());
const said = words[0] ?? "";
// 화면 테스트에서는 보낸 말로 장면을 고른다: 말에 `#slow`·`#denied`·`#crash`·`#limit`·`#ask`·`#more`·`#later`·`#question`·`#multi`·`#both`·`#cancel`이 들어 있으면 그 장면이다.
scenario = /#(slow|denied|crash|limit|silent|ask|more|later|question|multi|both|cancel)\b/.exec(askedOf(said))?.[1] ?? scenario;
const emit = (event: unknown) => process.stdout.write(`${JSON.stringify(event)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (scenario === "missing" && resume) {
  emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, session_id: session, errors: [`No conversation found with session ID: ${session}`], startup_failure_reason: "resume_target_not_found" });
  process.exit(1);
}
if (scenario === "silent") { process.stderr.write("fatal: could not start\n"); process.exit(3); }

if (said.includes("#notice")) {
  // 앞 차례가 남긴 백그라운드 작업이 있으면 진짜 CLI(2.1.354)는 그 알림을 답 없는 차례로 먼저 끝낸 뒤 사용자의 말을 읽는다.
  emit({ type: "system", subtype: "init", session_id: session, model: using, apiKeySource: "none", claude_code_version: "0.0.0-fake" });
  emit({ type: "result", subtype: "success", is_error: false, result: "", num_turns: 0, total_cost_usd: 0, duration_ms: 0, session_id: session, permission_denials: [], origin: { kind: "task-notification" } });
  await sleep(500);
}
emit({ type: "system", subtype: "init", session_id: session, model: using, apiKeySource: "none", claude_code_version: "0.0.0-fake" });
if (goal) emit({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "Goal set: " + goal }] } });
emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", resetsAt: 1796964600, unifiedWindows: { five_hour: { utilization: 0.1 } } } });
emit({ type: "assistant", message: { model: using, usage: { input_tokens: 2, cache_read_input_tokens: 70_000, cache_creation_input_tokens: 4_998 }, content: [{ type: "text", text: "살펴보겠습니다." }] }, parent_tool_use_id: null });
emit({ type: "assistant", message: { model: using, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "C:/relay/demo/SOUL.md" } }] }, parent_tool_use_id: null });
await sleep(delay);
if (said.includes("#responses")) {
  const data = readFileSync(import.meta.dir + "/../../../src/web/public/icons/notes.png").toString("base64");
  emit({ type: "tool_use_summary", summary: "문서의 항목을 확인했습니다." });
  emit({ type: "assistant", message: { content: [{ type: "image", source: { type: "base64", data } }] } });
}
if (said.includes("#views")) {
  const data = readFileSync(import.meta.dir + "/../../../src/web/public/icons/files.png").toString("base64");
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "image", name: "Read", input: { file_path: "files.png" } }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "image", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }] } });
}
if (said.includes("#edit")) {
  // `#edit`: 작업 폴더의 저장소에 `.git/fake-edit.json`(경로마다 새 글, 지울 파일은 null)이 놓이기를 기다려 그대로 고친다. 차례마다 바뀐 파일을 세는 시험에 쓴다.
  const { existsSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const order = ".git/fake-edit.json", deadline = Date.now() + 90_000, ready = () => [process.cwd(), ...args.filter((_, index) => args[index - 1] === "--add-dir")].filter((folder) => existsSync(`${folder}/${order}`));
  while (!ready().length && Date.now() < deadline) await sleep(20);
  for (const folder of ready()) {
    for (const [file, text] of Object.entries(JSON.parse(readFileSync(`${folder}/${order}`, "utf8")) as Record<string, string | null>)) { if (text === null) rmSync(`${folder}/${file}`); else writeFileSync(`${folder}/${file}`, text); }
    rmSync(`${folder}/${order}`);
  }
}
if (scenario === "limit") {
  emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } });
  emit({ type: "result", subtype: "error", is_error: true, result: "You've hit your limit", session_id: session });
  process.exit(1);
}
if (scenario === "crash") { process.stderr.write("first line\nboom: agent crashed\n"); process.exit(3); }
if (scenario === "slow") await sleep(60_000);
if (askedOf(said).includes("#agents")) {
  emit({ type: "assistant", message: { content: [
    { type: "tool_use", id: "coat", name: "Agent", input: { name: "Harvey", description: "의상 확인", prompt: "앞치마와 옆머리 선이 겹치는 곳을 확인해 주세요." } },
    { type: "tool_use", id: "shoe", name: "Agent", input: { name: "Aristotle", description: "신발 확인", prompt: "신발과 발목의 연결을 확인해 주세요." } },
  ] } });
  emit({ type: "assistant", parent_tool_use_id: "coat", message: { model: "demo-model", content: [
    { type: "text", text: "정면과 측면의 의상 메시를 비교하고 있습니다." },
    { type: "tool_use", id: "check", name: "Read", input: { file_path: "character/apron.json" } },
  ] } });
  emit({ type: "user", parent_tool_use_id: "coat", message: { content: [{ type: "tool_result", tool_use_id: "check", content: "raw output" }] } });
  emit({ type: "assistant", parent_tool_use_id: "shoe", message: { content: [{ type: "text", text: "발목의 연결 부분을 확인했습니다." }] } });
  await waitFor(() => words.length > 1, 30_000);
  emit({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "coat", content: "앞치마 끈과 머리카락 사이에 간격이 있습니다." },
    { type: "tool_result", tool_use_id: "shoe", is_error: true, content: "신발 파일을 열지 못했습니다." },
  ] } });
}
if (scenario === "pulse") {
  // 무응답 제한보다 총 실행 시간이 길어도 주기적으로 진행 출력이 있으면 끊기지 않아야 한다.
  for (let i = 0; i < 8; i += 1) {
    await sleep(delay);
    emit({ type: "assistant", message: { model: using, content: [{ type: "text", text: `진행 ${i + 1}` }] }, parent_tool_use_id: null });
  }
}
emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }, parent_tool_use_id: null });
const denials: unknown[] = [];
if (scenario === "denied") {
  // 권한이 없어 거부된 명령 하나. 작업 수준의 봇이면 화면이 「이 명령 허락」을 보인다.
  const input = { command: "git status --short", description: "작업 트리 보기" };
  emit({ type: "assistant", message: { model: using, content: [{ type: "tool_use", id: "t2", name: "Bash", input }] }, parent_tool_use_id: null });
  emit({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "t2", session_id: session });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", is_error: true, content: "Permission to use Bash has been denied." }] }, parent_tool_use_id: null });
  denials.push({ tool_name: "Bash", tool_use_id: "t2", tool_input: input });
}
if (scenario === "ask") {
  // 허락 목록에 없는 명령. 화면에서 허락받는 차례면 묻고 기다리고, 아니면 거부된다.
  const input = { command: "git push origin main", description: "원격에 올리기" };
  emit({ type: "assistant", message: { model: using, content: [{ type: "tool_use", id: "t3", name: "Bash", input }] }, parent_tool_use_id: null });
  if (asks) emit({ type: "control_request", request_id: "req_1", request: { subtype: "can_use_tool", tool_name: "Bash", input, tool_use_id: "t3", description: "원격에 올리기" } });
  if (asks) await waitFor(() => answers.has("req_1"));
  const allowed = answers.get("req_1") === "allow";
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", ...(allowed ? {} : { is_error: true }), content: allowed ? "올렸습니다" : "거절되었습니다" }] }, parent_tool_use_id: null });
  if (!allowed) denials.push({ tool_name: "Bash", tool_use_id: "t3", tool_input: input });
}
let answered = "";
if (said.includes("relay self title") && askedOf(said).includes("글자와 버튼을 함께 키우고 싶어요")) {
  const path = await import("node:path");
  const relay = path.resolve(import.meta.dir, "../../../dist", process.platform === "win32" ? "relay.exe" : "relay");
  const proc = Bun.spawn([relay, "self", "title", "글자와 버튼 크기 조절", "--json"], { stdout: "pipe", stderr: "pipe" });
  if (await proc.exited !== 0) throw new Error(await new Response(proc.stderr).text());
}
if (said.includes("#inventory") || said.includes("chat-draw 알아서 설치해줘")) {
  const path = await import("node:path");
  const file = path.join(process.env.RELAY_DATA_DIR!, "chat-install.json");
  const relay = path.resolve(import.meta.dir, "../../../dist", process.platform === "win32" ? "relay.exe" : "relay");
  const proc = Bun.spawn([relay, "inventory", "install", "--file", file, "--delegated", "--json"], { stdout: "pipe", stderr: "pipe" });
  const output = await new Response(proc.stdout).text();
  answered = (await proc.exited) === 0 ? " inventory-" + JSON.parse(output).status : " inventory-error " + await new Response(proc.stderr).text();
}
if (scenario === "question" || scenario === "multi" || scenario === "both" || scenario === "cancel") {
  // 에이전트가 사람에게 묻는다(AskUserQuestion). 진짜 CLI는 전체 액세스에서도 이 도구만은 허락을 구하는 줄로 묻는다.
  // multi: 여럿을 고르는 질문 · both: 명령의 허락과 질문을 함께 연다 · cancel: 묻고 나서 CLI가 스스로 거둔다.
  const question = "어느 색으로 할까요?";
  const input = { questions: [{ question, header: "색", options: [{ label: "파랑", description: "차분한 색" }, { label: "빨강", description: "눈에 띄는 색" }], multiSelect: scenario === "multi" }] };
  const command = { command: "git push origin main", description: "원격에 올리기" };
  emit({ type: "assistant", message: { model: using, content: [{ type: "tool_use", id: "t4", name: "AskUserQuestion", input }] }, parent_tool_use_id: null });
  if (scenario === "both") emit({ type: "assistant", message: { model: using, content: [{ type: "tool_use", id: "t3", name: "Bash", input: command }] }, parent_tool_use_id: null });
  if (asks) {
    emit({ type: "control_request", request_id: "req_q", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", display_name: "AskUserQuestion", input, tool_use_id: "t4", requires_user_interaction: true } });
    if (scenario === "both") emit({ type: "control_request", request_id: "req_1", request: { subtype: "can_use_tool", tool_name: "Bash", input: command, tool_use_id: "t3", description: "원격에 올리기" } });
    if (scenario === "cancel") { await sleep(Number(process.env.FAKE_AGENT_CANCEL ?? 400)); emit({ type: "control_cancel_request", request_id: "req_q" }); }
    else await waitFor(() => answers.has("req_q") && (scenario !== "both" || answers.has("req_1")));
  } else emit({ type: "system", subtype: "permission_denied", tool_name: "AskUserQuestion", tool_use_id: "t4", session_id: session });
  const reply = firstReply.get("req_q");
  const chosen = reply?.behavior === "allow" ? reply.updatedInput?.answers?.[question] : undefined;
  // 받은 답에 처음 물은 문항이 그대로 들어 있어야 진짜 CLI가 받아들인다.
  const whole = Array.isArray(reply?.updatedInput?.questions);
  answered = ` [답:${chosen !== undefined ? `${chosen}${whole ? "" : "(문항 빠짐)"}` : scenario === "cancel" ? "거둠" : "없음"}]`;
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t4", ...(chosen !== undefined ? {} : { is_error: true }), content: chosen !== undefined ? `The user answered: ${chosen}` : reply?.message ?? "Permission denied" }] }, parent_tool_use_id: null });
  if (chosen === undefined && scenario !== "cancel") denials.push({ tool_name: "AskUserQuestion", tool_use_id: "t4", tool_input: input });
  if (scenario === "both") {
    const allowed = answers.get("req_1") === "allow";
    answered += ` [허락:${allowed ? "예" : "아니오"}]`;
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", ...(allowed ? {} : { is_error: true }), content: allowed ? "올렸습니다" : "거절되었습니다" }] }, parent_tool_use_id: null });
    if (!allowed) denials.push({ tool_name: "Bash", tool_use_id: "t3", tool_input: command });
  }
  // 답한 뒤에도 잠깐 더 일한다. 그사이 되풀이해 온 답이 있으면 아래의 수에 잡힌다.
  await sleep(Number(process.env.FAKE_AGENT_AFTER ?? 0));
}
// 말을 더 받을 때까지 기다린다.
if (scenario === "more") await waitFor(() => words.length > 1);
if (askedOf(said).includes("#longprogress")) {
  await waitFor(() => words.length > 1);
  // 같은 실행에서 옛 글이 최근 80걸음 밖으로 밀려난 뒤 다시 말을 더한다.
  for (let i = 2; i <= 1670; i++) {
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: {} }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}` }] } });
    if (i === 1500) emit({ type: "assistant", message: { content: [{ type: "text", text: "중간 검토를 마쳤습니다." }] } });
    if (i === 1650 && words[1]?.includes("시연")) {
      emit({ type: "result", subtype: "success", result: followUpHint.includes("채팅 본문") ? "시연 페이지는 demo.html입니다." : "추가 질문 안내 누락", session_id: session });
      emit({ type: "system", subtype: "init", session_id: session });
    }
  }
  await waitFor(() => words.length > 2);
}
// 조금 있다가 답한다. 그사이 사용자가 지난 말을 읽는 장면에 쓴다.
if (scenario === "later") await new Promise((done) => setTimeout(done, 3000));
// `#where`: 어느 폴더에서 떴고 어떤 폴더와 설정을 받았는지 답에 적는다(스페이스의 작업 디렉토리 시험).
const added = args.filter((_, index) => args[index - 1] === "--add-dir").join("|");
const where = said.includes("#where") ? ` [cwd:${process.cwd()}] [add-dir:${added}] [sources:${value("--setting-sources") ?? "all"}] [md:${process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD ?? "0"}] [note:${value("--append-system-prompt") ? "yes" : "no"}]` : "";
// `#count`: 요청마다 받은 답의 수를 답에 적는다(한 요청에 답은 한 번만 와야 한다).
const counted = said.includes("#count") ? ` [응답:${[...replies].map(([id, count]) => `${id}×${count}`).sort().join(",") || "없음"}]` : "";
const heard = heardOf(words.join(" + ")) + where + answered + counted + (words.join("").includes("#plancheck") ? ` [${value("--permission-mode")}/${value("--model")}/${value("--effort")}]` : "");
const result = said.includes("[Relay Git] 커밋 메시지 생성") ? JSON.stringify({ message: "계산식 변경 이유를 주석으로 설명" })
  : said.includes("[Relay Git] 스마트 푸시 검토") ? JSON.stringify({ push: true, reason: "문서 변경과 로컬 커밋을 확인했습니다." })
  : said.includes("[Relay Git] 자동 병합 검토") ? JSON.stringify({ merge: true, reason: "서로 다른 파일을 고쳤습니다." }) : `받은 말: ${heard}`;
// 여러 바이트 글자가 조각으로 나뉘어 와도 깨지지 않는지 보려고 한 줄을 둘로 나눠 쓴다.
const line = `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: result }] }, parent_tool_use_id: null })}\n`;
const bytes = Buffer.from(line, "utf8");
const cut = bytes.indexOf(Buffer.from("받", "utf8")) + 1;
process.stdout.write(bytes.subarray(0, cut));
await sleep(delay);
process.stdout.write(bytes.subarray(cut));
emit({ type: "result", subtype: "success", is_error: false, result, num_turns: 2, total_cost_usd: 0.0012, duration_ms: 321, session_id: session, permission_denials: denials, usage: { input_tokens: 3, output_tokens: 5 }, modelUsage: { [using]: { contextWindow: 200_000 }, "fake-small": { contextWindow: 100_000 } } });
// 답이 나온 뒤에 온 말은 새 차례로 이어진다. 표준 입력이 닫히면 끝난다.
let spoken = words.length;
while (live && (!ended || words.length > spoken)) {
  await waitFor(() => words.length > spoken);
  if (words.length <= spoken) continue;
  const more = words.slice(spoken).join(" + ");
  spoken = words.length;
  emit({ type: "system", subtype: "init", session_id: session, model: using, apiKeySource: "none", claude_code_version: "0.0.0-fake" });
  emit({ type: "assistant", message: { content: [{ type: "text", text: `더한 말: ${more}` }] }, parent_tool_use_id: null });
  emit({ type: "result", subtype: "success", is_error: false, result: `더한 말: ${more}`, num_turns: 1, total_cost_usd: 0.0024, duration_ms: 100, session_id: session });
}
