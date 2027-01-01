import type { Readable, Writable } from "node:stream";
import { createInterface, type Interface } from "node:readline";
import { MAX_CHAT_ASK_QUESTIONS, type ChatGoal, type ChatGoalCommand } from "@relay/core";
import { answerText, askQuestion, type AskDesk, type AskReply, type RunAsks } from "./asks";
import { GOAL_PAUSE, GOAL_STOP, isRecord, planText, textOf } from "./progress";
import { codexAgents } from "./codex-agents";

type Json = Record<string, unknown>;
/** 지킴이가 물음을 맡는 실행에서만 준다. 없으면 app-server의 요청을 모두 받지 않는다(옛 실행). */
export type CodexAsks = { desk: AskDesk; policy: RunAsks };
/** 답이 끝난 뒤에도 열어 둔 app-server. 다음 차례는 같은 줄 읽개와 같은 세션, 이어지는 요청 번호로 보낸다. */
export type CodexKept = { reader: Interface; threadId: string; seq: number };
/**
 * 워밍 지킴이만 준다. 답이 온전히 끝나면 표준 입력을 닫지 않고 `onKeep`으로 프로세스를 넘긴다.
 * opened가 있으면 이미 열린 세션에 다음 차례만 보낸다(초기화와 세션 열기를 다시 하지 않는다).
 */
export type CodexKeep = { opened?: CodexKept; onKeep: (kept: CodexKept) => void };

const ASK_TEXT = 4_000;
const NO_CARD = "(Relay 안내) 방금 연 질문은 이 화면에 띄울 수 없어 닫았습니다. 한 번에 한 문항, 하나만 고르는 질문만 띄울 수 있고 비밀 값은 받지 않습니다. 필요한 것은 답에 적어 일반 채팅으로 물어 주세요.";
type SteerPayload = { text: string; images: string[] };

const goalLabels = { active: "진행 중", paused: "일시정지", blocked: "진행 불가", usageLimited: "사용 한도 도달", budgetLimited: "목표 예산 도달", complete: "완료" };
type CodexGoal = ChatGoal & { status: keyof typeof goalLabels };
function goalOf(value: unknown, threadId: string): CodexGoal | null {
  if (!isRecord(value) || value.threadId !== threadId || !textOf(value.objective) ||
      typeof value.status !== "string" || !Object.hasOwn(goalLabels, value.status)) return null;
  return { objective: String(value.objective), status: value.status as CodexGoal["status"] };
}

function parseSteer(line: string): SteerPayload | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { message?: { content?: Array<{ text?: unknown }> }; images?: unknown };
    const text = parsed?.message?.content?.[0]?.text;
    if (typeof text !== "string") return null;
    const images = Array.isArray(parsed.images) ? parsed.images.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
    return { text, images };
  } catch {
    return null;
  }
}

/**
 * app-server의 같은 thread/turn에만 추가 입력을 보낸다. 원본 설정·도구 출력은 일지에 남기지 않는다.
 *
 * app-server가 보내는 요청 가운데 화면에 여는 것은 둘뿐이다(Codex 0.177.4에서 확인한 것은 명령 승인이다):
 * - `item/commandExecution/requestApproval`: 샌드박스 밖에서 돌리려는 명령. 명령 원문·실행 폴더·까닭이 모두 있을 때만 열고, 한 번 허락하거나 거절한다.
 *   네트워크·추가 권한이 얽힌 요청과 알 수 없는 꼴은 열지 않고 거절한다.
 * - `item/tool/requestUserInput`: 에이전트의 질문. 단일 선택 한 문항만 연다. 비밀 문항과 그 밖의 꼴은 열지 않고 빈 답으로 닫는다.
 * 파일 변경과 추가 권한의 승인은 거절로 답한다.
 */
export function codexLive(stdin: Writable, stdout: Readable, first: string, emit: (event: Json) => void, seal: () => string[], asks?: CodexAsks, keep?: CodexKeep, images?: import("./tool-images").ToolImages) {
  const { thread, input, effort, inventory, compact, mode, goal } = JSON.parse(first) as { thread: Json; input: Json[]; effort?: string; inventory?: import("./inventory-run").Checks; compact?: boolean; mode?: "plan" | "review"; goal?: ChatGoalCommand };
  const send = (message: Json) => stdin.write(JSON.stringify(message) + "\n");
  const opened = keep?.opened;
  let threadId = opened?.threadId ?? "", turnId = "", seq = opened?.seq ?? 10, finished = false, sealed = false;
  const agents = codexAgents(send, emit, () => ++seq);
  /** 이 차례를 시작한 요청의 번호. 열어 둔 세션에서는 앞 차례의 번호 뒤로 이어 센다. */
  let startId = 4;
  let compacted = false;
  let model = textOf(thread.model);
  let currentGoal: CodexGoal | { status: "starting"; objective: string } | null =
    goal?.action === "set" ? { status: "starting", objective: goal.objective } : null;
  let prepared = false, betweenTurns = false, stopping: "pause" | "clear" | null = null;
  const goalRequests = new Map<number, (result: Json) => void>();
  const requestGoal = (method: "get" | "set" | "clear", params: Json, receive: (result: Json) => void) => {
    const id = ++seq;
    goalRequests.set(id, receive);
    send({ id, method: "thread/goal/" + method, params: { threadId, ...(method === "get" ? {} : { origin: "user" }), ...params } });
  };
  const showGoal = (next: CodexGoal | null) => {
    if (next?.status === currentGoal?.status && next?.objective === currentGoal?.objective) return;
    const previous = currentGoal;
    currentGoal = next;
    emit({ type: "relay.goal", status: next?.status ?? "cleared", objective: next?.objective ?? previous?.objective });
  };
  const goalAnswer = (text: string) => {
    emit({ type: "item.completed", item: { type: "agent_message", text } });
    endTurn({ type: "turn.completed" });
  };
  const goalStatus = (value: CodexGoal) => `목표(${goalLabels[value.status]}): ${value.objective}`;
  const activate = () => requestGoal("set", { status: "active" }, result => {
    const value = goalOf(result.goal, threadId);
    if (!value || value.status !== "active") return fail("Codex가 목표 실행을 확인하지 않았습니다.");
    showGoal(value);
  });
  const prepareGoal = (command: ChatGoalCommand) => {
    if (command.action === "set") {
      // 유휴 스레드에 active로 등록하면 봇 지침·그림보다 먼저 자동 차례가 시작된다.
      // 등록 성공을 먼저 확인하고, 첫 입력을 받은 그 차례에서만 실행을 켠다.
      return requestGoal("set", { objective: command.objective, status: "paused" }, result => {
        const value = goalOf(result.goal, threadId);
        if (value?.status !== "paused" || value.objective !== command.objective) return fail("Codex에 목표를 등록하지 못했습니다.");
        prepared = true;
        verifyOrStart();
      });
    }
    if (command.action === "clear") return requestGoal("clear", {}, result => {
      if (typeof result.cleared !== "boolean") return fail("Codex의 목표 해제 결과를 확인하지 못했습니다.");
      showGoal(null);
      goalAnswer(result.cleared ? "목표를 해제했습니다." : "설정된 목표가 없습니다.");
    });
    requestGoal("get", {}, result => {
      if (result.goal === null) return goalAnswer("설정된 목표가 없습니다.");
      const value = goalOf(result.goal, threadId);
      if (!value) return fail("Codex의 목표 상태를 확인하지 못했습니다.");
      showGoal(value);
      if (command.action === "resume" && value.status !== "complete") {
        betweenTurns = true;
        activate();
      } else if (command.action === "pause" && value.status === "active") {
        requestGoal("set", { status: "paused" }, response => {
          const paused = goalOf(response.goal, threadId);
          if (paused?.status !== "paused") return fail("목표를 일시정지하지 못했습니다.");
          showGoal(paused);
          goalAnswer(goalStatus(paused));
        });
      } else goalAnswer(goalStatus(value));
    });
  };
  const toVerify = [...(inventory?.off ?? []), ...(inventory?.on ?? [])];
  const verifyOrStart = (): void => {
    if (toVerify.length) send({ id: 7, method: "mcpServerStatus/list", params: { threadId, serverName: toVerify[0] } });
    else if (goal && !prepared) prepareGoal(goal);
    else if (compact) send({ id: startId, method: "thread/compact/start", params: { threadId } });
    else if (mode === "review") {
      // 검토에도 봇 지침과 앞 대화, 검토할 범위를 포함한다. review/start는 그림을 받지 않는다.
      if (input.length !== 1 || !input[0]?.text) return fail("Codex 검토에는 그림을 첨부할 수 없습니다.");
      send({ id: startId, method: "review/start", params: { threadId, delivery: "inline", target: { type: "custom", instructions: input[0].text } } });
    } else if (mode === "plan") {
      if (!model) return fail("플랜 모드에 사용할 모델을 확인하지 못했습니다. 모델을 골라 다시 보내 주세요.");
      const collaborationMode = { mode, settings: { model, reasoning_effort: effort ?? null, developer_instructions: null } };
      send({ id: startId, method: "turn/start", params: { threadId, input, collaborationMode } });
    } else send({ id: startId, method: "turn/start", params: { threadId, input, effort } });
  };
  /** 앞 차례에 쓴 요청 번호의 끝. 그 번호로 뒤늦게 온 답은 이 차례의 것이 아니다. */
  const floor = opened?.seq ?? 0;
  /** 닿지 못한 말이 있었다. 그런 차례 뒤에는 프로세스를 넘기지 않는다. */
  let missed = false;
  const waiting: SteerPayload[] = [];
  const pending = new Set<number>();
  let terminal: Json | undefined;
  /** app-server가 준 요청 번호(글이거나 수다)로 화면의 물음을 찾는다. app-server가 요청을 거둘 때 쓴다. */
  const byRequest = new Map<string, string>();
  const requestKey = (id: unknown) => `${typeof id}:${String(id)}`;
  /** 우리가 보낸 안내의 요청 번호. 그 결과는 더한 말의 결과로 세지 않는다. */
  const notes = new Set<number>();
  const own = (params: Json) => Boolean(threadId) && Boolean(turnId) && params.threadId === threadId && params.turnId === turnId;
  /** app-server의 요청 하나에 답한다. 화면에 물을 수 있는 것만 열고, 나머지는 그 자리에서 거절한다. */
  const serve = (id: unknown, method: unknown, params: Json, { desk, policy }: CodexAsks) => {
    const reply = (result: Json) => { if (finished || stdin.destroyed || stdin.writableEnded) return false; send({ id, result }); return true; };
    if (method === "item/commandExecution/requestApproval") {
      const command = textOf(params.command), cwd = textOf(params.cwd), reason = textOf(params.reason);
      const offered = Array.isArray(params.availableDecisions) ? params.availableDecisions : null;
      const plain = (params.kind === undefined || params.kind === null || params.kind === "command") && !params.networkApprovalContext && !params.additionalPermissions
        && !(Array.isArray(params.proposedNetworkPolicyAmendments) && params.proposedNetworkPolicyAmendments.length);
      if (!policy.permission || !own(params) || !plain || !command || !cwd || !reason || (offered && !offered.includes("accept"))) { reply({ decision: "decline" }); return; }
      // 다 보이지 않는 것을 허락하게 두지 않는다. 줄였으면 줄였다고 적는다.
      const shown = command.length > ASK_TEXT ? `${command.slice(0, ASK_TEXT)}\n… (${command.length - ASK_TEXT}자 더 있음)` : command;
      byRequest.set(requestKey(id), desk.ask({ kind: "approval", tool: "Bash", detail: `${shown}\n\n실행 폴더: ${cwd}`, reason: reason.replace(/\s+/g, " ").trim().slice(0, 300) },
        (answer: AskReply) => answer.kind === "approval" && reply({ decision: answer.decision === "allow" ? "accept" : "decline" })));
      return;
    }
    if (method === "item/fileChange/requestApproval") { reply({ decision: "decline" }); return; }
    if (method === "item/permissions/requestApproval") { reply({ permissions: {}, scope: "turn" }); return; }
    if (method === "item/tool/requestUserInput") {
      const raw = Array.isArray(params.questions) ? params.questions.filter(isRecord) : [];
      const only = raw.length === MAX_CHAT_ASK_QUESTIONS && Array.isArray(params.questions) && params.questions.length === raw.length && raw[0]!.isSecret !== true ? raw[0]! : null;
      const choices = only && Array.isArray(only.options) ? only.options.filter(isRecord) : [];
      const questionId = only ? textOf(only.id) : null;
      const question = policy.question && own(params) && only && questionId ? askQuestion({ header: only.header, question: only.question, options: choices, allowOther: only.isOther === true || !choices.length }) : null;
      if (!question || !questionId) {
        reply({ answers: {} });
        // 닫은 까닭을 에이전트가 알 길이 응답에는 없다. 같은 차례에 한 줄로 일러 준다.
        if (policy.question && own(params) && !finished && !terminal) { const note = ++seq; notes.add(note); send({ id: note, method: "turn/steer", params: { threadId, expectedTurnId: turnId, input: [{ type: "text", text: NO_CARD, text_elements: [] }] } }); }
        return;
      }
      const labels = choices.map((option) => String(option.label ?? ""));
      byRequest.set(requestKey(id), desk.ask({ kind: "question", tool: "request_user_input", questions: [question] },
        (answer: AskReply) => reply({ answers: answer.kind === "question" && "answers" in answer ? { [questionId]: { answers: [answerText(question, labels, answer.answers[question.id]!)] } } : {} })));
      return;
    }
    send({ id, error: { code: -32601, message: "Unsupported request" } });
  };
  const flushMissed = () => {
    const leftover = sealed ? [] : (sealed = true, seal().map(parseSteer).filter((item): item is SteerPayload => item !== null));
    const count = waiting.length + leftover.length;
    waiting.length = 0;
    if (count > 0) { missed = true; emit({ type: "steer.failed", count }); }
  };
  const finish = (event: Json) => {
    if (finished) return;
    finished = true;
    agents.stop();
    asks?.desk.end();
    flushMissed();
    emit(event);
    // 답이 온전히 끝났고 놓친 말도 없으면 프로세스를 닫지 않고 넘긴다. 그 밖에는 늘 닫는다.
    if (keep && !goal && !currentGoal && event.type === "turn.completed" && !missed && !notes.size && !stdin.destroyed && !stdin.writableEnded) {
      reader.off("line", onLine);
      reader.off("close", onClose);
      keep.onKeep({ reader, threadId, seq });
      return;
    }
    stdin.end();
  };
  const fail = (message: string) => finish({ type: "turn.failed", error: { message } });
  const endTurn = (event: Json) => {
    flushMissed();
    terminal = event;
    if (!pending.size) finish(event);
  };
  const stopGoal = (action: "pause" | "clear") => {
    if (stopping || finished || terminal || (!goal && !currentGoal)) return;
    if (!threadId || (currentGoal?.status === "starting" && !prepared && !goalRequests.size))
      return fail("목표를 시작하기 전에 중단했습니다.");
    stopping = action;
    // 등록·활성화·조회 응답이 중단과 엇갈려도 새 차례를 시작하거나 해제 결과를 덮어쓰지 않는다.
    for (const id of goalRequests.keys()) notes.add(id);
    goalRequests.clear();
    requestGoal(action === "pause" ? "set" : "clear", action === "pause" ? { status: "paused" } : {}, result => {
      const paused = goalOf(result.goal, threadId);
      if (action === "pause" ? paused?.status !== "paused" : typeof result.cleared !== "boolean") return fail("목표 중단을 확인하지 못했습니다.");
      showGoal(paused);
      if (turnId) {
        const id = ++seq;
        notes.add(id);
        send({ id, method: "turn/interrupt", params: { threadId, turnId } });
      } else goalAnswer(paused ? goalStatus(paused) : "목표를 해제했습니다.");
    });
  };
  const forward = (lines: string[]) => {
    for (const line of lines) {
      if (line === GOAL_STOP) { stopGoal("clear"); continue; }
      if (line === GOAL_PAUSE) { stopGoal("pause"); continue; }
      const parsed = parseSteer(line);
      if (parsed) waiting.push(parsed);
    }
    while (!compact && turnId && waiting.length && !finished && !terminal && !stopping) {
      const next = waiting.shift()!;
      const id = ++seq;
      pending.add(id);
      const steerInput: unknown[] = [
        { type: "text", text: next.text, text_elements: [] },
        ...next.images.map((imagePath) => ({ type: "localImage", path: imagePath })),
      ];
      send({ id, method: "turn/steer", params: { threadId, expectedTurnId: turnId, input: steerInput } });
    }
  };
  // 비동기 질문은 서버 요청이 아니라 완료된 메시지다. 답은 같은 차례의 추가 입력으로 보낸다.
  const askedItems = new Set<string>();
  const askAsync = (item: Json) => {
    const id = textOf(item.id);
    if (!asks?.policy.question || !id || !Array.isArray(item.questions) || !item.questions.length || terminal) return false;
    if (askedItems.has(id)) return true;
    let shown = 0;
    askedItems.add(id);
    for (const raw of item.questions) {
      if (!isRecord(raw) || raw.isSecret === true || (raw.options != null && !Array.isArray(raw.options))) continue;
      const labels: unknown[] = Array.isArray(raw.options) ? raw.options : [];
      const question = askQuestion({ question: raw.title, options: labels.map((label) => ({ label })), allowOther: true });
      if (!question) continue;
      shown++;
      asks.desk.ask({ kind: "question", tool: "request_user_input_async", questions: [question] }, (answer) => {
        if (finished || terminal || stdin.destroyed || stdin.writableEnded || answer.kind !== "question") return false;
        const text = "answers" in answer ? answerText(question, question.options.map((option) => option.label), answer.answers[question.id]!)
          : answer.expired ? "응답 시간 만료 (선택하지 않음)" : "건너뜀 (선택하지 않음)";
        waiting.push({ text: `(Relay 질문에 대한 답변)\n질문: ${question.question}\n답변: ${text}`, images: [] });
        forward([]);
        return true;
      });
    }
    return shown === item.questions.length;
  };
  // inherit=core에서도 이 지킴이의 Relay 명령만 현재 봇·차례·저장소를 찾게 한다.
  // 전역 설정이나 부모 환경 전체를 넘기지 않는다. 워밍 재사용 시 실행 ID는 turnRun이 lease로 확인한다.
  const openThread = (params: Json) => {
    const config: Json = isRecord(params.config) ? { ...params.config } : {};
    if (process.env.RELAY_BOT_ID && process.env.RELAY_RUN_ID) {
      for (const key of ["RELAY_BOT_ID", "RELAY_RUN_ID", "RELAY_CHAT_ID", "RELAY_DATA_DIR", "RELAY_SKIP_HOOK_INSTALL"]) {
        const value = process.env[key];
        if (value) config[`shell_environment_policy.set.${key}`] = value;
      }
    }
    send({ id: 3, method: thread.threadId ? "thread/resume" : "thread/start", params: Object.keys(config).length ? { ...params, config } : params });
  };
  // 완료 항목이 차례 종료 목록에도 실릴 수 있다. 글 조각은 완성본에 본문이 없을 때만 쓴다.
  const completedItems = new Set<string>();
  const drafts = new Map<string, string>();
  const relayItem = (item: Json, completed: boolean) => {
    const id = textOf(item.id);
    const key = id && `${item.type}:${id}`;
    if (key && completedItems.has(key)) return;
    if (completed && key) completedItems.add(key);
    const output = (value: Json) => emit({ type: completed ? "item.completed" : "item.started", item: { id: item.id, ...value } });
    if (item.type === "agentMessage" || item.type === "plan" || item.type === "exitedReviewMode") {
      if (!completed) return;
      const text = textOf(item.type === "exitedReviewMode" ? item.review : item.text) ?? (id ? drafts.get(id) : null);
      if (id) drafts.delete(id);
      if (item.type === "agentMessage" && item.delivery === "async" && askAsync(item)) return;
      if (text) output({ type: "agent_message", text });
      return;
    }
    if (item.type === "contextCompaction" || item.type === "enteredReviewMode") {
      if (!completed) return;
      if (item.type === "contextCompaction" && compact) compacted = true;
      else output({ type: "notice", text: item.type === "contextCompaction" ? "컨텍스트를 자동으로 정리했습니다." : "검토를 시작했습니다." });
      return;
    }
    const result = isRecord(item.result) ? item.result : null;
    const failed = item.status === "failed" || item.success === false || !!item.error || !!item.failure || result?.isError === true;
    const status = failed ? "failed" : item.status;
    const content = item.type === "mcpToolCall" ? result?.content : item.type === "functionCallOutput" ? item.output
      : item.type === "dynamicToolCall" ? item.contentItems : null;
    const ids = completed && !failed && Array.isArray(content) ? images?.blocks(content) : undefined;
    switch (item.type) {
      case "imageView": if (completed) output({ type: "image_view", path: item.path, status }); break;
      case "imageGeneration": output({ type: "image_generation", path: item.savedPath, status }); break;
      case "functionCallOutput": if (ids?.length) output({ type: "image_view", image_ids: ids }); break;
      case "commandExecution": output({ type: "command_execution", command: item.command, status, exit_code: item.exitCode }); break;
      case "fileChange": output({ type: "file_change", status, changes: Array.isArray(item.changes)
        ? item.changes.filter(isRecord).map(c => ({ path: c.path, kind: isRecord(c.kind) ? c.kind.type : c.kind })) : undefined }); break;
      case "dynamicToolCall": case "mcpToolCall":
        output({ type: item.type === "dynamicToolCall" ? "dynamic_tool_call" : "mcp_tool_call", server: item.server, tool: item.tool, status,
          ...(ids?.length ? { image_ids: ids } : {}) });
        break;
      case "webSearch": {
        const action = isRecord(item.action) ? item.action : {};
        const queries = Array.isArray(action.queries) ? action.queries.filter(q => typeof q === "string").join(" · ") : "";
        if (action.type === "openPage") output({ type: "web_fetch", url: action.url, status });
        else output({ type: "web_search", query: textOf(item.query) ?? textOf(action.query) ?? textOf(action.pattern) ?? queries, status });
        break;
      }
      case "sleep": output({ type: "sleep", duration_ms: item.durationMs, status }); break;
    }
  };
  const reader = opened?.reader ?? createInterface({ input: stdout });
  const onLine = (line: string) => {
    if (finished) return;
    let msg: Json;
    try { msg = JSON.parse(line); } catch { return; }
    const { method, id, error } = msg;
    const result = isRecord(msg.result) ? msg.result : {};
    const params = isRecord(msg.params) ? msg.params : {};
    if (method && id != null) {
      if (!asks) { send({ id, error: { code: -32601, message: "Unsupported request" } }); return; }
      try { serve(id, method, params, asks); } catch { send({ id, error: { code: -32603, message: "Request failed" } }); }
      return;
    }
    if (typeof id === "number" && id <= floor) return;
    if (typeof id === "number" && notes.delete(id)) return;
    if (typeof id === "number" && goalRequests.has(id)) {
      const receive = goalRequests.get(id)!;
      goalRequests.delete(id);
      if (isRecord(error)) return fail(`Codex 목표 요청이 거절되었습니다. ${textOf(error.message) ?? "CLI 지원 버전을 확인해 주세요."}`);
      receive(result);
      return;
    }
    if (agents.receive(id, method, params, result)) return;
    if (threadId && params.threadId === threadId && (method === "thread/goal/updated" || method === "thread/goal/cleared")) {
      const value = goalOf(params.goal, threadId);
      if (method === "thread/goal/updated" && !value) return;
      if (currentGoal?.status === "starting" && value?.status === "paused") return;
      showGoal(value);
      if (betweenTurns && !stopping && !goalRequests.size && value?.status !== "active") {
        if (value && value.status !== "complete") goalAnswer(goalStatus(value));
        else endTurn({ type: "turn.completed" });
      }
      return;
    }
    if (method === "serverRequest/resolved") {
      // 우리가 답한 요청도 이 알림으로 온다. 아직 열려 있는 물음만 app-server가 거둔 것이다.
      const askId = byRequest.get(requestKey(params.requestId));
      if (askId && params.threadId === threadId) asks?.desk.withdraw(askId);
      return;
    }
    if (isRecord(error)) {
      if (typeof id === "number" && pending.delete(id)) {
        missed = true;
        emit({ type: "steer.failed", count: 1 });
        if (terminal && !pending.size) finish(terminal);
      } else fail(String(error.message ?? "Codex 요청 실패"));
      return;
    }
    if (id === 1) {
      send({ method: "initialized" });
      // 전체 액세스에서는 CLI가 읽은 사용자 설정과 MCP·플러그인·하위 에이전트를 그대로 사용한다.
      if (inventory) send({ id: 5, method: "config/read", params: { cwd: thread.cwd, includeLayers: false } });
      else if (thread.sandbox === "danger-full-access") openThread(thread);
      else send({ id: 2, method: "config/read", params: { cwd: thread.cwd, includeLayers: false } });
    } else if (id === 5 && inventory) {
      const config = isRecord(result.config) ? result.config : {};
      const servers = isRecord(config.mcp_servers) ? config.mcp_servers : {};
      const enabled = (name: string) => { const s = servers[name]; return isRecord(s) && s.enabled !== false; };
      if (((inventory.off.length || inventory.on.length) && !isRecord(config.mcp_servers)) || inventory.off.some(enabled) || inventory.on.some(name => !enabled(name)))
        return fail("Inventory · MCP 설정이 계획과 달라 요청을 중단했습니다.");
      if (inventory.skills.length) send({ id: 6, method: "skills/list", params: { cwds: [thread.cwd] } });
      else openThread(thread);
    } else if (id === 6 && inventory) {
      const groups = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
      const normalize = (file: string) => process.platform === "win32" ? file.replaceAll("\\","/").toLowerCase() : file;
      const listed = groups.flatMap(g => Array.isArray(g.skills) ? g.skills.filter(isRecord) : []);
      if (!groups.length || groups.some(g => !Array.isArray(g.skills) || (Array.isArray(g.errors) && g.errors.length)) ||
          listed.some(s => s.enabled !== false && inventory.skills.some(file => normalize(file) === normalize(String(s.path)))))
        return fail("Inventory · 스킬 제외를 확인하지 못해 요청을 중단했습니다.");
      if (thread.sandbox === "danger-full-access") openThread(thread);
      else send({ id: 2, method: "config/read", params: { cwd: thread.cwd, includeLayers: false } });
    } else if (id === 2) {
      const config = isRecord(result.config) ? result.config : {};
      const overrides: Json = { "features.apps": false, "features.plugins": false, "features.multi_agent": false };
      for (const name of Object.keys(isRecord(config.mcp_servers) ? config.mcp_servers : {})) overrides["mcp_servers." + name + ".enabled"] = false;
      openThread({ ...thread, config: overrides });
    } else if (id === 3) {
      if (!isRecord(result.thread) || typeof result.thread.id !== "string") return fail("Codex 세션을 열지 못했습니다.");
      if (compact && result.thread.id !== thread.threadId) return fail("정리할 세션이 일치하지 않습니다.");
      if (goal && thread.threadId && result.thread.id !== thread.threadId) return fail("목표를 관리할 세션이 일치하지 않습니다.");
      threadId = result.thread.id;
      model = textOf(result.model) ?? model;
      if (compact) flushMissed(); // 정리 차례에는 추가 입력을 받지 않는다.
      emit({ type: "thread.started", thread_id: threadId });
      verifyOrStart();
    } else if (id === 7 && inventory && toVerify.length) {
      const name = toVerify.shift()!;
      if (!Array.isArray(result.data) || result.nextCursor) return fail("Inventory · MCP 목록이 불완전합니다.");
      const actual = result.data.filter(isRecord).find(server => server.name === name);
      // Codex may keep a disabled server in the status list with an empty tool map.
      const count = actual && isRecord(actual.tools) ? Object.keys(actual.tools).length : undefined;
      const excluded = !actual || (actual.runtimeStatus === "disabled" && count === 0);
      if (inventory.off.includes(name) ? !excluded : actual?.runtimeStatus === "disabled" || !count)
        return fail("Inventory · " + name + " MCP의 실제 도구 목록이 계획과 다릅니다.");
      verifyOrStart();
    } else if (id === startId) {
      if (compact) return; // 정리 요청은 빈 응답 뒤 turn/started 알림에서 작업 번호를 받는다.
      if (mode === "review" && result.reviewThreadId !== threadId) return fail("검토할 세션이 일치하지 않습니다.");
      if (!isRecord(result.turn) || typeof result.turn.id !== "string") return fail("Codex 작업을 시작하지 못했습니다.");
      turnId = result.turn.id;
      agents.start(threadId, turnId, result.turn.startedAt);
      emit({ type: "turn.started" });
      if (prepared && !stopping) activate();
      forward([]);
    } else if (typeof id === "number" && pending.delete(id)) {
      if (terminal && !pending.size) finish(terminal);
    } else if ((compact || betweenTurns) && threadId && params.threadId === threadId && !turnId && method === "turn/started" && isRecord(params.turn) && typeof params.turn.id === "string") {
      turnId = params.turn.id;
      betweenTurns = false;
      agents.start(threadId, turnId, params.turn.startedAt);
      emit({ type: "turn.started" });
      forward([]);
    } else if (threadId && params.threadId === threadId && turnId) {
      if (method === "turn/completed" && isRecord(params.turn) && params.turn.id === turnId) {
        const items = Array.isArray(params.turn.items) ? params.turn.items.filter(isRecord) : [];
        const announced = new Set(items.map(item => item.id));
        for (const [id, text] of drafts) {
          if (!announced.has(id) && text.trim()) emit({ type: "item.completed", item: { type: "agent_message", id, text } });
        }
        for (const item of items) {
          if (item.id && item.status !== "inProgress" && item.status !== "in_progress") relayItem(item, true);
        }
        drafts.clear();
        if (compact && params.turn.status === "completed") {
          if (!compacted) return fail("컨텍스트 정리 완료를 확인하지 못했습니다.");
          emit({ type: "item.completed", item: { type: "agent_message", text: "컨텍스트를 정리했습니다." } });
        }
        turnId = "";
        if (stopping) {
          if (!goalRequests.size) goalAnswer(currentGoal?.status === "paused" ? goalStatus(currentGoal) : "목표를 해제했습니다.");
          return;
        }
        if (params.turn.status !== "completed") return endTurn({ type: "turn.failed", error: params.turn.error });
        if (!compact && (currentGoal?.status === "active" || prepared || goal?.action === "resume")) {
          // turn/completed는 한 차례의 끝이다. 목표가 살아 있으면 입력을 봉인하지 않고 다음 turn/started를 받는다.
          betweenTurns = true;
          requestGoal("get", {}, result => {
            if (!betweenTurns || stopping) return;
            const value = goalOf(result.goal, threadId);
            if (!value && result.goal !== null) return fail("Codex의 목표 상태를 확인하지 못했습니다.");
            showGoal(value);
            if (value?.status === "active") return;
            if (value && value.status !== "complete") return goalAnswer(goalStatus(value));
            endTurn({ type: "turn.completed" });
          });
          return;
        }
        endTurn({ type: "turn.completed" });
      } else if (params.turnId === turnId && (method === "item/started" || method === "item/completed") && isRecord(params.item)) {
        relayItem(params.item, method === "item/completed");
      } else if (params.turnId === turnId && method === "turn/plan/updated") {
        const text = planText(params.plan, params.explanation);
        if (text) emit({ type: "turn.plan", text });
      } else if (params.turnId === turnId && (method === "item/agentMessage/delta" || method === "item/plan/delta")
          && typeof params.itemId === "string" && typeof params.delta === "string") {
        const key = (method === "item/plan/delta" ? "plan:" : "agentMessage:") + params.itemId;
        if (!completedItems.has(key)) drafts.set(params.itemId, (drafts.get(params.itemId) ?? "") + params.delta);
      }
    }
  };
  const onClose = () => {
    agents.stop();
    asks?.desk.end();
    if (!finished) {
      flushMissed();
      if (pending.size) { emit({ type: "steer.failed", count: pending.size }); pending.clear(); }
    }
  };
  reader.on("line", onLine);
  reader.on("close", onClose);
  if (!opened) {
    stdin.on("error", () => reader.close());
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "relay", title: "Relay", version: "1" }, ...(inventory || mode === "plan" ? { capabilities: { experimentalApi: true } } : {}) } });
  } else if (thread.threadId !== threadId) {
    fail("이어 갈 세션이 열어 둔 세션과 다릅니다.");
  } else {
    // 이미 열린 세션이다. 앞 차례와 겹치지 않는 번호로 다음 차례만 시작한다.
    startId = ++seq;
    emit({ type: "thread.started", thread_id: threadId });
    verifyOrStart();
  }
  return forward;
}
