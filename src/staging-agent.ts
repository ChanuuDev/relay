import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

/*
 * 시험 환경의 기본 봇. 에이전트 CLI 넷의 줄 모양으로 답하지만 모델을 부르지 않고 바깥으로 아무것도 보내지 않으며 파일도 고치지 않는다.
 * 채팅·예약·승인·질문·실패의 화면과 저장 흐름을 계정과 사용량 없이 보려고 쓴다. 보낸 말에 아래 낱말이 있으면 그 장면이 된다.
 *   #실패 오류로 끝낸다 · #천천히 30초 동안 작업한다 · #승인 명령의 허락을 묻는다(Claude) · #질문 사람에게 묻는다(Claude) · #그림 첨부 이미지 확인(Codex)
 */

const MODEL = "relay-trial";
const LONG_MS = 30_000;
const emit = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (text: string) => { const said = text.trim().replace(/\s+/g, " "); return said.length > 200 ? `${said.slice(0, 200)}…` : said; };
/** 맥락을 앞에 붙인 글에서 사용자가 쓴 말은 끝에 있다. Relay가 봇에게 덧붙인 안내와 첨부 목록은 사용자의 말이 아니므로 되읽지 않는다. */
const last = (text: string) => text.trim().split(/\n{2,}/).filter((part) => !/^\(Relay [\s\S]*\)$/.test(part) && !part.startsWith("[첨부 — Relay Chat]")).at(-1) ?? "";
const answerOf = (text: string, more = "") => `시험 봇의 답입니다. 모델을 부르지 않았습니다.${more}\n\n받은 말: ${clip(last(text))}`;
const scene = (text: string) => /#(실패|천천히|승인|질문)(?=\s|$)/.exec(last(text))?.[1] ?? null;
const FAILED = "시험 실패: 보낸 말의 #실패에 따라 오류로 끝냈습니다.";
const flag = (args: string[], name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
async function* lines() { for await (const line of createInterface({ input: process.stdin })) if (line.trim()) { try { yield JSON.parse(line) as Record<string, any>; } catch { /* 모르는 줄 */ } } }

async function claude(args: string[]) {
  const session = flag(args, "--resume") ?? flag(args, "--session-id") ?? crypto.randomUUID(), asks = flag(args, "--permission-prompt-tool") === "stdio";
  const block = (content: unknown) => emit({ type: "assistant", message: { model: MODEL, content: [content] }, parent_tool_use_id: null });
  const replies = new Map<string, (reply: any) => void>();
  const ask = (id: string, tool: string, input: object) => new Promise<any>((resolve) => { replies.set(id, resolve); emit({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: tool, input, tool_use_id: id, description: "시험 환경의 물음입니다" } }); });
  let begun = false, turn = Promise.resolve();
  const say = async (said: string) => {
    if (!begun) { begun = true; emit({ type: "system", subtype: "init", session_id: session, model: MODEL, apiKeySource: "none", claude_code_version: "0.0.0" }); }
    const what = scene(said);
    let more = "";
    if (what === "승인" || what === "질문") {
      const input = what === "승인" ? { command: "echo relay-trial", description: "시험 명령" } : { questions: [{ question: "어느 쪽으로 할까요?", header: "시험", options: [{ label: "첫째", description: "첫 번째 선택" }, { label: "둘째", description: "두 번째 선택" }], multiSelect: false }] };
      const tool = what === "승인" ? "Bash" : "AskUserQuestion";
      block({ type: "tool_use", id: "trial_ask", name: tool, input });
      const reply = asks ? await ask("trial_ask", tool, input) : { behavior: "deny" };
      const allowed = reply?.behavior === "allow";
      emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "trial_ask", content: allowed ? "확인" : "거절", ...(allowed ? {} : { is_error: true }) }] }, parent_tool_use_id: null });
      more = what === "승인" ? ` 허락: ${allowed ? "받음" : "받지 못함"}(명령은 실행하지 않았습니다).` : ` 고른 답: ${allowed ? Object.values(reply.updatedInput?.answers ?? {}).join(", ") || "없음" : "없음"}.`;
    }
    if (what === "천천히") { block({ type: "text", text: "천천히 하는 중입니다." }); await sleep(LONG_MS); }
    const failed = what === "실패", text = answerOf(said, more);
    if (!failed) block({ type: "text", text });
    emit({ type: "result", subtype: failed ? "error_during_execution" : "success", is_error: failed, ...(failed ? { errors: [FAILED] } : { result: text }), num_turns: 1, stop_reason: "end_turn", session_id: session, usage: { input_tokens: 0, output_tokens: 0 } });
    if (failed) process.exitCode = 1;
  };
  for await (const line of lines()) {
    if (line.type === "control_request" && line.request?.subtype === "initialize") emit({ type: "control_response", response: { subtype: "success", request_id: line.request_id, response: { models: [{ value: "default", displayName: "시험 봇", supportsEffort: false }], commands: [] } } });
    else if (line.type === "control_request" && line.request?.subtype === "interrupt") emit({ type: "control_response", response: { subtype: "success", request_id: line.request_id } });
    else if (line.type === "control_request") emit({ type: "control_response", response: { subtype: "error", request_id: line.request_id, error: "시험 봇은 이 요청을 받지 않습니다." } });
    else if (line.type === "control_response") replies.get(line.response?.request_id)?.(line.response?.response);
    else if (line.type === "user") {
      const blocks = line.message?.content, command = String(blocks?.at(-1)?.text ?? "");
      if (command === "/goal clear") {
        emit({ type: "result", subtype: "success", result: begun ? "Goal cleared: 시험 목표" : "No goal set", session_id: session });
        return;
      }
      const goal = blocks?.length === 2 && command.startsWith("/goal ");
      if (goal) emit({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "Goal set: " + command.slice(6) }] } });
      turn = turn.then(() => say(goal ? command : String(blocks?.[0]?.text ?? "")));
    }
  }
  await turn;
}

async function codex() {
  let threadId = "", turnId = "", turns = 0;
  let goal: { threadId: string; objective: string; status: string } | null = null;
  let startGoal: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  for await (const { id, method, params } of lines()) {
    if (method === "thread/start" || method === "thread/resume") { threadId = params?.threadId ?? crypto.randomUUID(); emit({ id, result: { thread: { id: threadId }, model: params?.model ?? MODEL } }); }
    else if (method === "thread/goal/set") {
      if (params.objective) goal = { threadId, objective: params.objective, status: params.status };
      else if (goal) goal.status = params.status;
      emit({ id, result: { goal } });
      if (goal?.status === "active") { startGoal?.(); startGoal = undefined; }
    }
    else if (method === "thread/goal/get") emit({ id, result: { goal } });
    else if (method === "thread/goal/clear") { emit({ id, result: { cleared: !!goal } }); goal = null; }
    else if (method === "turn/interrupt") {
      clearTimeout(timer);
      emit({ id, result: {} });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "interrupted" } } });
    }
    else if (method === "review/start") {
      turnId = `trial-${turns += 1}`;
      emit({ id, result: { turn: { id: turnId }, reviewThreadId: threadId } });
      emit({ method: "item/completed", params: { threadId, turnId, item: { id: "trial_review", type: "exitedReviewMode", review: "시험 봇이 검토 요청을 받았습니다. 실제 코드는 검토하지 않았습니다." } } });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    }
    else if (method === "thread/compact/start") {
      turnId = `trial-${turns += 1}`;
      emit({ id, result: {} });
      emit({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      emit({ method: "item/completed", params: { threadId, turnId, item: { type: "contextCompaction" } } });
      emit({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    } else if (method === "turn/start") {
      const said = goal?.objective ?? String(params?.input?.[0]?.text ?? ""), what = scene(said);
      turnId = `trial-${turns += 1}`;
      emit({ id, result: { turn: { id: turnId } } });
      const own = turnId;
      if (last(said).includes("#그림")) {
        emit({ method: "turn/plan/updated", params: { threadId, turnId: own, plan: [{ step: "첨부 이미지 확인", status: "inProgress" }] } });
        for (const [index, input] of params.input.entries()) if (input.type === "localImage") {
          emit({ method: "item/completed", params: { threadId, turnId: own, item: { id: `view-${index}`, type: "imageView", path: input.path } } });
        }
      }
      const finish = () => {
        if (goal) goal.status = what === "실패" ? "blocked" : "complete";
        const plan = params?.collaborationMode?.mode === "plan";
        const persistent = (params?.effort ?? params?.collaborationMode?.settings?.reasoning_effort) === "persistent";
        const mode = (plan ? " · 플랜 모드" : "") + (persistent ? " · 지속 모드" : "");
        if (what !== "실패") emit({ method: "item/completed", params: { threadId, turnId: own, item: { id: "trial_answer", type: plan ? "plan" : "agentMessage", text: answerOf(said, mode) } } });
        emit({ method: "turn/completed", params: { threadId, turn: { id: own, status: what === "실패" ? "failed" : "completed", ...(what === "실패" ? { error: { message: FAILED } } : {}) } } });
      };
      const start = () => { if (what === "천천히") timer = setTimeout(finish, LONG_MS); else finish(); };
      if (goal) startGoal = start;
      else start();
    } else if (method === "turn/steer") emit({ id, result: { turnId } });
    else if (method === "config/read") emit({ id, result: { config: {} } });
    else if (method === "skills/list") emit({ id, result: { data: [] } });
    else if (id !== undefined) emit({ id, result: {} });
  }
}

async function grok(args: string[]) {
  const file = flag(args, "--prompt-file");
  if (!file) { emit({ jsonrpc: "2.0", id: 1, result: { _meta: { modelState: { availableModels: [] } } } }); return; }
  const said = readFileSync(file, "utf8"), what = scene(said), session = flag(args, "-r") ?? flag(args, "-s");
  emit({ type: "system", subtype: "init", session_id: session, model: MODEL });
  if (what === "천천히") await sleep(LONG_MS);
  if (what === "실패") { emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 1, errors: [FAILED], session_id: session }); process.exitCode = 1; return; }
  emit({ type: "assistant", message: { model: MODEL, content: [{ type: "text", text: answerOf(said) }] } });
  emit({ type: "result", subtype: "success", is_error: false, result: answerOf(said), num_turns: 1, stop_reason: "end_turn", session_id: session });
}

async function antigravity(args: string[]) {
  const id = flag(args, "--conversation") ?? crypto.randomUUID();
  if (flag(args, "--print") === "/compact" && flag(args, "--conversation")) {
    emit({ event: "result", result: { conversation_id: id, status: "SUCCESS", response: "" } });
    return;
  }
  const step = (value: object) => emit({ event: "step_update", step_update: { conversation_id: id, ...value } });
  for await (const line of lines()) {
    const input = String(line.message?.content?.[0]?.text ?? "");
    const said = input.startsWith("/goal ") ? input.split("\n\n")[0]! : input, what = scene(said);
    emit({ event: "init", conversation_id: id, init: { permission_mode: "request-review" } });
    step({ step_index: 0, state: "DONE", step_type: "user_input" });
    if (what === "천천히") await sleep(LONG_MS);
    if (what === "실패") { emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "ERROR", response: "", error: FAILED } }); process.exitCode = 1; return; }
    const text = answerOf(said);
    step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: text });
    step({ step_index: 1, state: "DONE", step_type: "agent_response" });
    emit({ event: "result", conversation_id: id, result: { conversation_id: id, status: "SUCCESS", response: text } });
    return;
  }
}

export async function runTrialAgent(engine: string, args: string[]): Promise<number> {
  if (args[0] === "--version") { process.stdout.write("0.0.0 (Relay 시험 봇)\n"); return 0; }
  if (args[0] === "models" || args[0] === "usage" || args[0] === "login") return 0;
  if (engine === "claude") await claude(args);
  else if (engine === "codex") await codex();
  else if (engine === "grok") await grok(args);
  else if (engine === "antigravity" && args[0] !== "acp") await antigravity(args);
  else return 2;
  return Number(process.exitCode ?? 0);
}
