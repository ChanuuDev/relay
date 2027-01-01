// 테스트용 가짜 에이전트 CLI. Codex·Grok·Antigravity의 줄 모양을 흉내 낸다(받은 인자로 어느 것인지 안다).
// 환경 변수 FAKE_AGENT_SCENARIO: ok | missing(이어 갈 세션이 없다) | denied(허락하지 않은 일을 하려 했다)
// `acp`로 띄우면 Antigravity의 ACP 서버를 흉내 낸다(agy 1.5.31에서 잡은 줄 모양). 그때의 FAKE_AGENT_SCENARIO:
// noacp(acp 명령이 없는 옛 CLI) | noinit(초기화 실패) | unreadable(이어 가지 못했으나 없는 세션인지는 모른다) | nomodel(고른 모델을 내놓지 않는다)
// FAKE_AGENT_LOG: app-server가 뜬 것(start <pid>)과 받은 차례(turn <pid> <말>)를 한 줄씩 적는 파일. 같은 말이 몇 번 실행됐는지 센다.
export {};
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { heardOf } from "./heard";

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
  let threadId = "", sandbox = "", said = "", cwd = "", model = "";
  // 한 프로세스가 여러 차례를 받을 수 있다(워밍). 차례마다 ID가 다르다.
  let turnId = "turn-live", turns = 0, previous = "";
  let goal: { threadId: string; objective: string; status: string } | null = null;
  const log = (line: string) => { if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, `${line}\n`); };
  log(`start ${process.pid}`);
  if (process.env.CODEX_HOME && process.env.CODEX_HOME === process.env.CODEX_SQLITE_HOME &&
      args.includes("sqlite_home=" + JSON.stringify(process.env.CODEX_HOME))) log("home " + process.env.CODEX_HOME);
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
    const proc = said.includes("#proc") ? ` [pid:${process.pid}/${turns}]` : "";
    item({ id: "item_2", type: "agentMessage", text: heardOf(said).endsWith("#mode") ? sandbox : '코덱스가 받은 말: ' + heardOf(said) + noted + counted + proc + (said.includes("#where") ? ` [cwd:${cwd}] [proc:${process.cwd()}]` : "") });
    emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: said.includes("#broken") ? "failed" : "completed", ...(said.includes("#broken") ? { error: { message: "model stopped" } } : {}) } } });
    // die: 답을 끝낸 뒤 쉬는 동안 CLI가 스스로 끝난다.
    if (said.includes("#die")) setTimeout(() => process.exit(0), 250);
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
      const relayKeys = ["RELAY_BOT_ID", "RELAY_RUN_ID", "RELAY_CHAT_ID", "RELAY_DATA_DIR", "RELAY_SKIP_HOOK_INSTALL"];
      const expected = process.env.RELAY_BOT_ID && process.env.RELAY_RUN_ID ? relayKeys.filter((key) => process.env[key]) : [];
      for (const key of expected) if (params.config?.["shell_environment_policy.set." + key] !== process.env[key]) fail("missing relay shell context");
      if (params.sandbox === "danger-full-access" && Object.keys(params.config ?? {}).some((key) => !expected.some((name) => key === "shell_environment_policy.set." + name))) fail("unexpected configuration override");
      if (params.sandbox !== "danger-full-access" && params.config?.["mcp_servers.docs.enabled"] !== false) fail("expected restricted configuration");
      if (scenario === "missing" && params.threadId) fail("no rollout found for thread id " + params.threadId);
      threadId = params.threadId ?? process.env.FAKE_AGENT_SESSION ?? "0c0de000-0000-4000-8000-000000000001";
      sandbox = params.sandbox === "danger-full-access" ? "full" : params.sandbox;
      policy = String(params.approvalPolicy ?? ""); reviewer = String(params.approvalsReviewer ?? "");
      cwd = params.cwd ?? "";
      model = params.model ?? "gpt-test";
      emit({ id, result: { thread: { id: threadId }, model } });
    }
    if (request.method === "thread/goal/set") {
      if (params.threadId !== threadId || params.origin !== "user" || !args.includes("goals")) fail("wrong goal scope");
      if (params.objective === "#unsupported") { emit({ id, error: { message: "goals feature is disabled" } }); continue; }
      if (typeof params.objective === "string") goal = { threadId, objective: params.objective, status: params.status };
      else if (goal) goal.status = params.status;
      else fail("missing goal");
      emit({ id, result: { goal } });
      emit({ method: "thread/goal/updated", params: { threadId, goal } });
      if (params.status === "active") {
        if (turns !== 1 || !said.includes("[현재 실행]") || said.includes("create_goal 도구")) fail("wrong goal start");
        item({ id: "partial", type: "agentMessage", text: "첫 단계만 마쳤습니다." });
        emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      }
    }
    if (request.method === "thread/goal/get") {
      emit({ id, result: { goal } });
      if (goal?.status === "active" && turns === 1) {
        turnId = "turn-auto"; turns++;
        emit({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        emit({ method: "thread/goal/cleared", params: { threadId: "foreign" } });
        item({ id: "auto", type: "agentMessage", text: "다음 단계 확인 중" });
      }
    }
    if (request.method === "thread/goal/clear") {
      if (params.threadId !== threadId || params.origin !== "user") fail("wrong clear");
      goal = null;
      emit({ id, result: { cleared: true } });
      emit({ method: "thread/goal/cleared", params: { threadId } });
    }
    if (request.method === "turn/interrupt") {
      if (params.turnId !== turnId || goal?.status === "active") fail("wrong interrupt");
      emit({ id, result: {} });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "interrupted" } } });
    }
    if (request.method === "review/start") {
      if (params.threadId !== threadId || params.delivery !== "inline" || !params.target.instructions.includes("[현재 요청]")) fail("wrong review");
      emit({ id, result: { turn: { id: turnId }, reviewThreadId: threadId } });
      item({ id: "review", type: "exitedReviewMode", review: "코드 검토가 끝났습니다." });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    }
    if (request.method === "thread/compact/start") {
      if (!threadId || params.threadId !== threadId || params.input) fail("wrong compact request");
      emit({ id, result: {} });
      emit({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      item({ id: "compact", type: "contextCompaction" });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    }
    if (request.method === "turn/start") {
      if (params.threadId !== threadId) fail("wrong thread");
      // late: 앞 차례의 글이 다음 차례가 시작된 뒤에야 온다. 다음 차례의 답에 섞이면 안 된다.
      const late = previous.includes("#late2") ? { method: "item/completed", params: { threadId, turnId, item: { id: "item_late", type: "agentMessage", text: "앞 차례의 늦은 글" } } } : null;
      if (late) emit(late);
      turns += 1; turnId = turns === 1 ? "turn-live" : `turn-live-${turns}`; noted = "";
      said = params.input[0].text.trim();
      if (said.includes("#effort")) noted = ` [${model} · ${params.effort ?? "default"}]`;
      if (params.collaborationMode?.mode === "plan") {
        if (params.collaborationMode.settings.model !== model) fail("wrong plan model");
        emit({ id, result: { turn: { id: turnId } } });
        item({ id: "plan", type: "plan", text: `작업 계획 · ${params.collaborationMode.settings.reasoning_effort}` });
        emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
        continue;
      }
      previous = said;
      log(`turn ${process.pid} ${said.replace(/\s+/g, " ").slice(-60)}`);
      const marker = process.env.RELAY_USER_HOME + "/refused";
      if (said.includes("#refuse") && process.env.RELAY_USER_HOME && !existsSync(marker)) { writeFileSync(marker, "1"); fail("Error: model is not available"); } // 사용량 한도 오류는 실패가 아니라 기다렸다 다시 시작하므로(1.59.0), 받아들이기 전의 실패는 다른 오류로 낸다.
      emit({ id, result: { turn: { id: turnId } } });
      if (goal) continue;
      if (late) emit(late);
      // 오류 출력은 답과 다른 관으로 가므로 답보다 늦게 닿을 수 있다. 실제 CLI처럼 일하는 중에 적고 답은 나중에 한다.
      if (said.includes("#stderr")) { process.stderr.write(`오류 출력 ${turns}\n`); await Bun.sleep(500); }
      item({ id: "item_0", type: "agentMessage", text: "살펴보겠습니다." });
      item({ id: "item_1", type: "commandExecution", command: "git status", exitCode: 0, status: "completed" });
      if (said.includes("#responses")) {
        emit({ method: "turn/plan/updated", params: { threadId, turnId, plan: [
          { step: "문서 확인", status: "completed" }, { step: "예시 실행", status: "inProgress" },
        ] } });
        item({ type: "webSearch", id: "web", query: "달력 아이콘" });
        writeFileSync("sample.png", readFileSync(import.meta.dir + "/../../../src/web/public/icons/calendar.png"));
        item({ type: "imageGeneration", id: "generated", status: "completed", savedPath: cwd + "/sample.png" });
      }
      if (said.includes("#views")) {
        const icon = (name: string) => readFileSync(import.meta.dir + "/../../../src/web/public/icons/" + name + ".png");
        writeFileSync("chat.png", icon("chat"));
        item({ type: "imageView", id: "view", path: cwd + "/chat.png" });
        item({ type: "functionCallOutput", id: "output", name: "exec", output: [
          { type: "input_text", text: "hidden result" },
          { type: "input_image", image_url: "data:image/png;base64," + icon("calendar").toString("base64") },
        ] });
        item({ type: "mcpToolCall", id: "mcp", server: "browser", tool: "screenshot", status: "completed",
          result: { content: [{ type: "image", data: icon("tasks").toString("base64"), mimeType: "image/png" }] } });
      }
      const scene = /#(approve|input|asyncinput|secret|patch|perms|stray|resolved|policy)\b/.exec(said)?.[1];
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
      else if (scene === "asyncinput") {
        const question = { id: "item_question", type: "agentMessage", delivery: "async", text: "어느 색으로 할까요?", questions: [{ title: "어느 색으로 할까요?", options: ["파랑", "빨강"] }] };
        item(question);
        item(question);
      }
      else if (scene === "input" || scene === "secret") void ask("ui-1", "item/tool/requestUserInput", { questions: [{ ...color, isSecret: scene === "secret" }], isBlocking: true, autoResolutionMs: null })
        .then((result) => { noted = ` [답:${(result.answers as Record<string, { answers: string[] }>)?.color?.answers?.join("|") ?? "없음"}]`; after(); });
      else if (heardOf(said).endsWith("#later")) setTimeout(finish, 5500);
      else if (!heardOf(said).endsWith("#steer")) finish();
    }
    if (request.method === "turn/steer") {
      if (params.threadId !== threadId || params.expectedTurnId !== turnId) fail("wrong turn");
      if (goal && turnId === "turn-auto") {
        emit({ id, result: { turnId } });
        goal.status = "complete";
        emit({ method: "thread/goal/updated", params: { threadId, goal } });
        item({ id: "verified", type: "agentMessage", text: "목표 확인 완료 · " + params.input[0].text });
        emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
        continue;
      }
      const waiting = heardOf(said).endsWith("#steer");
      const images = params.input
        .filter((item: { type?: string; path?: string }) => item.type === "localImage" && item.path)
        .map((item: { path: string }) => `[localImage:${item.path}]`);
      said += "\n" + params.input[0].text + (images.length ? " " + images.join(" ") : "");
      emit({ id, result: { turnId } });
      if (said.includes("#longprogress")) {
        if (params.input[0].text.includes("첫 결과")) {
          item({ id: "first-check", type: "agentMessage", text: "첫 파일을 확인했습니다." });
          item({ id: "check", type: "commandExecution", command: "git diff", exitCode: 0, status: "completed" });
        } else if (params.input[0].text.includes("계속")) {
          for (let i = 3; i <= 95; i++) {
            item({ id: "check-" + i, type: "commandExecution", command: "git status", exitCode: 0, status: "completed" });
            if (i % 6 === 0) item({ id: "note-" + i, type: "agentMessage", text: i + "개를 확인했습니다." });
          }
        } else finish();
      } else if (waiting) finish();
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
if (args[0] === "acp") {
  if (!value("--app_data_dir")?.startsWith("relay-") || args.includes("--no-server")) fail("ACP 대화 저장 위치 확인 실패");
  if (scenario === "noacp") fail("unknown command \"acp\" for \"agy\"");
  const send = (message: Record<string, unknown>) => emit({ jsonrpc: "2.0", ...message });
  const options = (model: string, effort: string) => [
    { id: "model", type: "select", currentValue: model, options: (scenario === "nomodel" ? ["gemini-other"] : ["gemini-fake", "gemini-other"]).map((value) => ({ value, name: value })) },
    { id: "thought_level", type: "select", currentValue: effort, options: ["low", "high"].map((value) => ({ value, name: value })) },
  ];
  let sessionId = "", model = "gemini-fake", effort = "high", said = "", noted = "";
  /** 받은 `session/prompt`의 요청 번호. 차례가 끝날 때 마지막 것에만 사용량을 실어 답한다. */
  const prompts: number[] = [];
  const replies = new Map<string, number>();
  const settled = new Map<string, (result: Record<string, unknown>) => void>();
  const update = (value: Record<string, unknown>) => send({ method: "session/update", params: { sessionId, update: value } });
  const ask = (id: string, method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
    settled.set(JSON.stringify(id), resolve);
    send({ id, method, params: { sessionId, ...params } });
  });
  const usage = { inputTokens: 3, outputTokens: 5, cachedReadTokens: 0, totalTokens: 8 };
  const finish = () => {
    const counted = said.includes("#count") ? ` [응답:${[...replies].map(([id, count]) => `${id}×${count}`).sort().join(",") || "없음"}]` : "";
    const where = said.includes("#where") ? ` [cwd:${process.cwd()}] [control:${process.env.RELAY_BOT_CONTROL ?? "없음"}]` : "";
    const config = said.includes("#config") ? ` [모델:${model}/${effort}]` : "";
    for (const part of ["안티그래비티(ACP)가 받은 말: ", heardOf(said) + noted + counted + where + config]) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part }, messageId: "step-3" });
    update({ sessionUpdate: "usage_update", used: 20_229, size: 1_048_576 });
    const last = prompts.pop()!;
    // 순서 역전: 뒤에 보낸 요청의 답이 먼저 오고, 앞선 요청의 답은 그 뒤에 두 번 온다.
    if (said.includes("#invert")) { send({ id: last, result: { stopReason: "end_turn", usage } }); for (const id of prompts) { send({ id, result: { stopReason: "end_turn" } }); send({ id, result: { stopReason: "end_turn" } }); } }
    else { for (const id of prompts) send({ id, result: { stopReason: "end_turn" } }); send({ id: last, result: { stopReason: "end_turn", usage } }); }
    prompts.length = 0;
  };
  const question = (callId: string, schema: Record<string, unknown>, known = true) => {
    const call = { toolCallId: callId, name: "ask_question", status: "pending", kind: "other", title: "Run ask_question", rawInput: { questions: [{ question: "어느 색으로 할까요?", options: ["파랑", "빨강"] }] } };
    if (known) update({ sessionUpdate: "tool_call", ...call, status: "in_progress" });
    return ask("1", "elicitation/create", { toolCallId: callId, mode: "form", message: "The agent has a question.", requestedSchema: { type: "object", properties: schema } }).then((result) => {
      if (known) update({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
      const content = result.content as Record<string, string> | undefined;
      noted += ` [답:${result.action === "accept" && content ? Object.entries(content).map(([key, value]) => `${key}=${value}`).join(",") : String(result.action ?? "없음")}]`;
    });
  };
  const color = { q1: { type: "string", title: "어느 색으로 할까요?", oneOf: [{ const: "1", title: "파랑" }, { const: "2", title: "빨강" }] }, q1_other: { type: "string", title: "Other", description: "Optional free-form answer" } };
  for await (const line of console) {
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    const { id, params } = request;
    if (!request.method && id !== undefined && settled.has(JSON.stringify(id))) {
      const key = JSON.stringify(id);
      replies.set(key, (replies.get(key) ?? 0) + 1);
      if (replies.get(key) === 1) settled.get(key)!(request.result ?? { error: request.error });
      continue;
    }
    if (request.method === "initialize") {
      if (scenario === "noinit") { send({ id, error: { code: -32603, message: "Authentication required" } }); continue; }
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} }, promptCapabilities: { image: true } }, agentInfo: { name: "Antigravity ACP Server", version: "9.8.7" } } });
    }
    if (request.method === "session/new") { sessionId = process.env.FAKE_AGENT_SESSION ?? "0acb0000-0000-4000-8000-000000000001"; send({ id, result: { sessionId, configOptions: options(model, effort) } }); }
    if (request.method === "session/resume") {
      if (scenario === "missing" || scenario === "unreadable") { send({ id, error: { code: -32603, message: `Failed to read session ${params.sessionId}; retry, or load it with session/load` } }); continue; }
      sessionId = params.sessionId;
      send({ id, result: { configOptions: options(model, effort) } });
    }
    if (request.method === "session/load") {
      send({ id, error: scenario === "missing" ? { code: -32002, message: `Session not found: ${params.sessionId}` } : { code: -32603, message: "Failed to rebuild agent" } });
    }
    if (request.method === "session/set_config_option") {
      if (params.configId === "model") model = params.value; else effort = params.value;
      send({ id, result: { configOptions: options(model, effort) } });
    }
    if (request.method === "session/prompt") {
      const text = String(params.prompt[0].text).trim();
      prompts.push(id);
      if (prompts.length > 1) {
        // 도는 중에 더한 말. 진짜 CLI처럼 앞선 요청을 사용량 없이 곧바로 끝내고, 이 요청이 차례를 잇는다.
        said += "\n" + text;
        if (said.includes("#drop")) process.exit(1);
        if (said.includes("#refuse")) { send({ id: prompts.pop()!, error: { code: -32000, message: "turn already completing" } }); finish(); continue; }
        if (!said.includes("#invert")) send({ id: prompts.shift()!, result: { stopReason: "end_turn" } });
        setTimeout(finish, Number(process.env.FAKE_AGENT_AFTER ?? 0));
        continue;
      }
      said = text;
      if (said.includes("#fail")) { send({ id: prompts.pop()!, error: { code: -32603, message: "⚠ agent executor error: model unavailable" } }); continue; }
      update({ sessionUpdate: "usage_update", used: 0, size: 1_048_576 });
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "생각 중" }, messageId: "step-1" });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "살펴보겠습니다." }, messageId: "step-1" });
      const read = { toolCallId: "call_read", name: "read_file", kind: "read", title: "Read SOUL.md", rawInput: { Path: "C:\\relay\\demo\\SOUL.md" } };
      update({ sessionUpdate: "tool_call", ...read, status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", ...read, status: "completed" });
      update({ sessionUpdate: "tool_call", toolCallId: "9c0de000-0000-4000-8000-00000000000a:call_inner", name: "run_command", status: "in_progress", rawInput: { CommandLine: "ls" } });
      const scene = /#(question|multi|stray|perm|steer|invert|drop|refuse|later)\b/.exec(said)?.[1];
      const after = () => setTimeout(finish, Number(process.env.FAKE_AGENT_AFTER ?? 0));
      if (scene === "question") void question("call_ask", color).then(after);
      // multi: 여럿을 고르는 양식 · stray: 본 적 없는 호출에 딸려 온 양식. 둘 다 화면에 열리지 않고 취소로 돌아온다.
      else if (scene === "multi") void question("call_ask", { q1: { type: "array", title: "모두 고르세요", items: { enum: ["a", "b"] } } }).then(after);
      else if (scene === "stray") void question("call_unknown", color, false).then(after);
      else if (scene === "perm") void ask("p1", "session/request_permission", { toolCall: { toolCallId: "call_write" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] })
        .then((result) => { noted += ` [결정:${String((result.outcome as { optionId?: string })?.optionId ?? (result.outcome as { outcome?: string })?.outcome)}]`; after(); });
      else if (scene === "later") setTimeout(finish, 5500);
      else if (!scene) finish();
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
  if (heardOf(said).endsWith("#later")) await Bun.sleep(5500);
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
  emit({ type: "assistant", message: { model: "grok-fake", content: [{ type: "text", text: `그록이 받은 말: ${heardOf(said)}${where}` }] } });
  emit({ type: "result", subtype: "success", is_error: false, result: `그록이 받은 말: ${heardOf(said)}${where}`, num_turns: 2, stop_reason: "end_turn", session_id: session });
} else {
  // Antigravity: 글은 표준 입력의 JSON 줄로 오고, 세션 ID는 CLI가 정한다.
  if (!value("--app_data_dir")?.startsWith("relay-") || !args.includes("--no-server")) fail("Antigravity 대화 저장 위치 확인 실패");
  const input = await Bun.stdin.text();
  const resumed = value("--conversation");
  if (scenario === "missing" && resumed) {
    emit({ event: "result", result: { status: "ERROR", response: "", error: `conversation "${resumed}" not found` } });
    process.exit(1);
  }
  if (value("--print") === "/compact") {
    if (!resumed || input || args.includes("--input-format") || value("--output-format") !== "stream-json") throw new Error("invalid compact invocation");
    emit({ event: "result", result: { conversation_id: resumed, status: "SUCCESS", response: "" } });
    process.exit(0);
  }
  let said = (JSON.parse(input.trim().split("\n")[0]!) as { message: { content: Array<{ text: string }> } }).message.content[0]!.text;
  if (said.includes("#plancheck")) said += ` [${value("--mode")}/${value("--model")}/${value("--effort")}]`;
  const id = resumed ?? "0a9e0000-0000-4000-8000-000000000001";
  const step = (update: Record<string, unknown>) => emit({ event: "step_update", step_update: { conversation_id: id, ...update } });
  emit({ event: "init", conversation_id: id, init: { permission_mode: "request-review" } });
  step({ step_index: 0, state: "DONE", step_type: "user_input" });
  if (said.startsWith("/goal ") && said.includes("#slow")) await Bun.sleep(60_000);
  const tool = { tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "C:\\relay\\demo\\SOUL.md" } } };
  step({ step_index: 1, state: "ACTIVE", step_type: "tool", ...tool });
  step({ step_index: 1, state: "DONE", step_type: "tool", ...tool });
  if (said.includes("#responses")) {
    step({ step_index: 2, state: "DONE", step_type: "plan", entries: [{ status: "completed", content: "문서 확인" }] });
    step({ step_index: 3, state: "DONE", step_type: "agent_response", text: "검토를 마쳤습니다." });
  }
  if (said.includes("#views")) {
    writeFileSync("board.png", readFileSync(import.meta.dir + "/../../../src/web/public/icons/board.png"));
    step({ step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "view_file", tool_info: { parameters: { AbsolutePath: process.cwd() + "/board.png" } } });
    step({ step_index: 2, state: "DONE", step_type: "tool" });
  }
  if (heardOf(said).endsWith("#steer")) {
    const roots = [process.cwd(), ...args.filter((_, i) => args[i - 1] === "--add-dir")];
    const file = roots.map(root => root + "/.agents/hooks.json").find(file => existsSync(file));
    const hook = JSON.parse(readFileSync(file!, "utf8"))["relay-steer"].PreInvocation[0].command;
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
  if (said.includes("#where")) said += " [cwd:" + process.cwd() + "]";
  for (const part of ["안티그래비티가 받은 말: ", heardOf(said)]) step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: part });
  step({ step_index: 2, state: "DONE", step_type: "agent_response" });
  emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: `안티그래비티가 받은 말: ${heardOf(said)}`, usage: { input_tokens: 3 } } });
}
