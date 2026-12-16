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
  let threadId = "", sandbox = "", said = "", cwd = "";
  const turnId = "turn-live";
  const item = (value: object) => emit({ method: "item/completed", params: { threadId, turnId, item: value } });
  /** 우리가 보낸 요청(승인·질문)마다 받은 답의 수와 첫 답. 한 요청에 답은 한 번만 와야 한다. */
  const replies = new Map<string, number>();
  const settled = new Map<string, (result: Record<string, unknown>) => void>();
  let policy = "", reviewer = "", noted = "";
  /** app-server가 클라이언트에 묻는다. 답이 오면 app-server처럼 그 요청이 풀렸다고 알린다. */
  const ask = (id: number | string, method: string, params: object) => new Promise<Record<string, unknown>>((resolve) => {
    settled.set(JSON.stringify(id), (result) => { emit({ method: "serverRequest/resolved", params: { threadId, requestId: id } }); resolve(result); });
    emit({ id, method, params: { threadId, turnId, itemId: "item_ask", ...params } });
  });
  const finish = () => {
    const counted = said.includes("#count") ? ` [응답:${[...replies].map(([id, count]) => `${id}×${count}`).sort().join(",") || "없음"}]` : "";
    item({ id: "item_2", type: "agentMessage", text: said.endsWith("#mode") ? sandbox : '코덱스가 받은 말: ' + said + noted + counted + (said.includes("#where") ? ` [cwd:${cwd}] [proc:${process.cwd()}]` : "") });
    emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  };
  for await (const line of console) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    const { id, params } = request;
    if (!request.method && id !== undefined && settled.has(JSON.stringify(id))) {
      // 우리가 물은 것의 답. 첫 답만 쓰고, 되풀이해 온 답은 수만 센다.
      const key = JSON.stringify(id);
      replies.set(key, (replies.get(key) ?? 0) + 1);
      if (replies.get(key) === 1) settled.get(key)!(request.result ?? { error: request.error });
      continue;
    }
    if (request.method === "initialize") emit({ id, result: {} });
    if (request.method === "config/read") emit({ id, result: { config: { mcp_servers: { docs: { env: { KEY: "private-value" } }, offline: { enabled: false } } } } });
    if (request.method === "thread/start" || request.method === "thread/resume") {
      if (params.sandbox === "danger-full-access" && params.config) fail("unexpected configuration override");
      if (params.sandbox !== "danger-full-access" && params.config?.["mcp_servers.docs.enabled"] !== false) fail("expected restricted configuration");
      if (scenario === "missing" && params.threadId) fail("no rollout found for thread id " + params.threadId);
      threadId = params.threadId ?? process.env.FAKE_AGENT_SESSION ?? "0c0de000-0000-4000-8000-000000000001";
      sandbox = params.sandbox === "danger-full-access" ? "full" : params.sandbox;
      policy = String(params.approvalPolicy ?? ""); reviewer = String(params.approvalsReviewer ?? "");
      cwd = params.cwd ?? "";
      emit({ id, result: { thread: { id: threadId } } });
    }
    if (request.method === "turn/start") {
      said = params.input[0].text.trim();
      const marker = process.env.RELAY_USER_HOME + "/refused";
      if (said.includes("#refuse") && process.env.RELAY_USER_HOME && !existsSync(marker)) { writeFileSync(marker, "1"); fail("Error: model is not available"); } // 사용량 한도 오류는 실패가 아니라 기다렸다 다시 시작하므로(1.59.0), 받아들이기 전의 실패는 다른 오류로 낸다.
      emit({ id, result: { turn: { id: turnId } } });
      item({ id: "item_0", type: "agentMessage", text: "살펴보겠습니다." });
      item({ id: "item_1", type: "commandExecution", command: "git status", exitCode: 0, status: "completed" });
      const scene = /#(approve|input|secret|patch|perms|stray|resolved|policy)\b/.exec(said)?.[1];
      const after = () => setTimeout(finish, Number(process.env.FAKE_AGENT_AFTER ?? 0));
      const command = { kind: "command", reason: "샌드박스 밖에서 실행해야 합니다", command: "git push origin main", cwd, availableDecisions: ["accept", { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["git", "push"] } }, "cancel"] };
      const color = { id: "color", header: "색", question: "어느 색으로 할까요?", isOther: true, isSecret: false, options: [{ label: "파랑", description: "차분한 색" }, { label: "빨강", description: "눈에 띄는 색" }] };
      if (scene === "policy") { noted = ` [정책:${policy}/${reviewer}]`; finish(); }
      // approve: 샌드박스 밖에서 돌리려는 명령의 승인(요청 번호는 수 0이다) · stray: 다른 차례의 것이라며 온 승인 · resolved: 묻고 나서 app-server가 스스로 거둔다.
      else if (scene === "approve" || scene === "stray") void ask(0, "item/commandExecution/requestApproval", { ...command, ...(scene === "stray" ? { turnId: "turn-other" } : {}) }).then((result) => { noted = ` [결정:${String(result.decision)}]`; after(); });
      else if (scene === "resolved") { void ask(0, "item/commandExecution/requestApproval", command); setTimeout(() => { emit({ method: "serverRequest/resolved", params: { threadId, requestId: 0 } }); noted = " [결정:거둠]"; after(); }, Number(process.env.FAKE_AGENT_CANCEL ?? 400)); }
      else if (scene === "patch") void ask("patch-1", "item/fileChange/requestApproval", { reason: "파일을 고칩니다" }).then((result) => { noted = ` [결정:${String(result.decision)}]`; after(); });
      else if (scene === "perms") void ask("perm-1", "item/permissions/requestApproval", { cwd, reason: "권한이 더 필요합니다", permissions: { network: { enabled: true } } }).then((result) => { noted = ` [권한:${JSON.stringify(result.permissions)}/${String(result.scope)}]`; after(); });
      // input: 에이전트의 질문(요청 번호는 글이다) · secret: 비밀 값을 묻는 질문
      else if (scene === "input" || scene === "secret") void ask("ui-1", "item/tool/requestUserInput", { questions: [{ ...color, isSecret: scene === "secret" }], isBlocking: true, autoResolutionMs: null })
        .then((result) => { noted = ` [답:${(result.answers as Record<string, { answers: string[] }>)?.color?.answers?.join("|") ?? "없음"}]`; after(); });
      else if (said.endsWith("#later")) setTimeout(finish, 5500);
      else if (!said.endsWith("#steer")) finish();
    }
    if (request.method === "turn/steer") {
      if (params.threadId !== threadId || params.expectedTurnId !== turnId) fail("wrong turn");
      const waiting = said.endsWith("#steer");
      const images = params.input
        .filter((item: { type?: string; path?: string }) => item.type === "localImage" && item.path)
        .map((item: { path: string }) => `[localImage:${item.path}]`);
      said += "\n" + params.input[0].text + (images.length ? " " + images.join(" ") : "");
      emit({ id, result: { turnId } });
      if (waiting) finish();
    }
    if (request.method === "skills/list") {
      emit({ id: request.id, result: { data: [{ skills: [
        { name: "doc", description: "문서를 다룹니다", scope: "user", enabled: true, path: "C:\\skills\\doc\\SKILL.md" },
        { name: "imagegen", shortDescription: "그림을 그립니다", scope: "system", enabled: true },
        { name: "inspect", pluginId: "inspector", enabled: true },
      ] }] } });
    }
    if (request.method === "account/rateLimits/read") {
      emit({ id: request.id, result: { rateLimits: { primary: { usedPercent: 6, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3_600 }, secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 400_000 }, planType: "plus" } } });
      process.exit(0);
    }
  }
  process.exit(0);
}
if (args[0] === "agent" && args[1] === "stdio") {
  emit({ jsonrpc: "2.0", id: 1, result: { _meta: { modelState: { currentModelId: "grok-fake", availableModels: [{ modelId: "grok-fake", name: "Grok Fake", _meta: { supportsReasoningEffort: true, reasoningEfforts: [{ value: "low" }, { value: "high" }] } }] } } } });
  process.exit(0);
}

if (args[0] === "inspect") {
  process.stdout.write(`${JSON.stringify({ skills: [{ name: "check", description: "고친 것을 확인합니다", source: { type: "user", path: "C:\\skills\\check\\SKILL.md" } }], mcpServers: [{ name: "search", source: { type: "configToml" } }] })}\n`);
  process.exit(0);
}

if (value("--prompt-file")) {
  // Grok: 글은 파일로 오고, 세션 ID는 Relay가 정한다. 줄 모양은 Claude Code와 같다.
  const said = readFileSync(value("--prompt-file")!, "utf8").trim();
  if (said.endsWith("#later")) await Bun.sleep(5500);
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
  const where = said.includes("#where") ? ` [cwd:${process.cwd()}]` : "";
  emit({ type: "assistant", message: { model: "grok-fake", content: [{ type: "text", text: `그록이 받은 말: ${said}${where}` }] } });
  emit({ type: "result", subtype: "success", is_error: false, result: `그록이 받은 말: ${said}${where}`, num_turns: 2, stop_reason: "end_turn", session_id: session });
} else {
  // Antigravity: 글은 표준 입력의 JSON 줄로 오고, 세션 ID는 CLI가 정한다.
  let said = (JSON.parse((await Bun.stdin.text()).trim().split("\n")[0]!) as { message: { content: Array<{ text: string }> } }).message.content[0]!.text;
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
  if (said.endsWith("#steer")) {
    const hook = JSON.parse(readFileSync(".agents/hooks.json", "utf8"))["relay-steer"].PreInvocation[0].command;
    const command = [...hook.matchAll(/"([^"]+)"|(\S+)/g)].map(m => m[1] ?? m[2]!);
    while (!readFileSync(process.env.RELAY_BOT_CONTROL!, "utf8").includes("\n")) await Bun.sleep(50);
    const invoke = () => JSON.parse(Bun.spawnSync(command, { stdin: Buffer.from(JSON.stringify({ hookEventName: "PreInvocation", conversationId: id })) }).stdout.toString());
    said += "\n" + invoke().injectSteps[0].userMessage;
    if (invoke().injectSteps) fail("duplicate steer");
  }
  if (scenario === "denied") {
    step({ step_index: 2, state: "ERROR", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "git status" }, error: { message: "permission check failed" } } });
    emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } });
    process.exit(0);
  }
  for (const part of ["안티그래비티가 받은 말: ", said]) step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: part });
  step({ step_index: 2, state: "DONE", step_type: "agent_response" });
  emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: `안티그래비티가 받은 말: ${said}`, usage: { input_tokens: 3 } } });
}
