import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { MAX_CHAT_ASK_QUESTIONS } from "@relay/core";
import { answerText, askQuestion, parseAnswerLine, type AskDesk, type AskReply, type RunAsks } from "./asks";
import { askDetail, controlResponse, noticeResult, permissionResponse, userLine } from "./claude.engine";
import { QUESTION_TOOL, suggestRule } from "./permissions";
import { clip, GOAL_STOP, isRecord, oneLine, textOf } from "./progress";

/**
 * 지킴이가 Claude Code의 표준 입력과 출력 사이에 서서 물음을 맡는다(지킴이가 물음을 맡는 실행에서만 쓴다).
 *
 * - 출력의 줄은 그대로 일지에 옮기되, 허락을 구하는 줄(`control_request`)은 옮기지 않고 물음으로 바꿔 연다. 원문과 물음을 함께 적으면 같은 물음을 두 번 세게 된다.
 * - 줄 파일의 줄은 가려서 넘긴다: 사용자의 말은 그대로 CLI에, 답(`relay_answer`)은 물음의 장부에 준다. 그 밖의 줄은 버린다.
 *   옛 꼴의 답(`control_response`)을 그대로 넘기면 허락의 꼴로 질문을 닫을 수 있게 된다.
 * - 질문 도구(`AskUserQuestion`)는 단일 선택 한 문항만 연다. 그 밖의 꼴은 열지 않고 CLI에 거절로 알리며, 답에 적어 물으라고 일러 준다.
 */

const DENIED = "주인이 이 일을 허락하지 않았습니다. 다른 길로 돌아가지 말고, 무엇을 왜 하려 했는지 답에 적으세요.";
const UNANSWERED = "주인이 제때 답하지 않아 거절했습니다. 다른 길로 돌아가지 말고, 무엇을 왜 하려 했는지 답에 적으세요.";
const NOT_ASKED = "이 봇은 화면에서 허락받지 않습니다. 허락되지 않은 일이니 다른 길로 돌아가지 말고, 무엇이 왜 필요했는지 답에 적으세요.";
const SKIPPED = "사용자가 이 질문에 답하지 않고 건너뛰었습니다. 같은 질문을 되풀이하지 말고, 지금까지 아는 것으로 진행하거나 답에 필요한 것을 적으세요.";
const NO_ANSWER = "사용자가 제때 답하지 않아 질문을 닫았습니다. 같은 질문을 되풀이하지 말고, 지금까지 아는 것으로 진행하거나 답에 필요한 것을 적으세요.";
const NO_CARD = "이 화면은 한 번에 한 문항, 하나만 고르는 질문만 띄울 수 있고, 예약이나 전달로 도는 차례에는 질문을 띄우지 않습니다. 이 질문은 띄우지 못했습니다. 필요한 것은 답에 적어 일반 채팅으로 물으세요.";

export type ClaudeLiveOptions = {
  stdin: Writable;
  stdout: Readable;
  /** 표준 입력에 먼저 줄 첫 말. */
  first: string;
  /** 일지에 한 줄을 적는다. */
  write: (line: string) => void;
  desk: AskDesk;
  asks: RunAsks;
  /** 줄 파일에 새로 붙은 줄. */
  read: () => string[];
  /** 줄 파일의 이름을 바꿔 닫는다. 그 뒤로는 아무도 줄을 붙이지 못한다. */
  seal: () => void;
  /** 닫은 줄 파일에서 아직 읽지 않은 줄. */
  rest: () => string[];
  feedMs: number;
  /** 답이 나온 뒤, 더한 말로 새 차례가 이어지는지 지켜보는 시간. */
  lingerMs: number;
  /** 백그라운드 작업의 알림만 끝난 뒤, 사용자의 말을 읽기 시작하는지 지켜보는 시간. */
  noticeMs: number;
  onActivity?: () => void;
};

type Question = { question?: unknown; header?: unknown; options?: unknown; multiSelect?: unknown };

export function claudeLive(options: ClaudeLiveOptions): { stop: () => void; unconsumed: (rest: string[]) => number } {
  const { stdin, desk, asks } = options;
  let talked = false, broken = false, closed = false, dropped = 0;
  let clearingGoal = false;
  let closeAt: number | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  /** CLI가 준 요청 번호로 화면의 물음을 찾는다. CLI가 요청을 거둘 때 쓴다. */
  const byRequest = new Map<string, string>();
  stdin.on("error", () => { broken = true; /* CLI가 먼저 끝났다 */ });
  const gone = () => broken || stdin.destroyed || stdin.writableEnded;
  const put = (line: string): boolean => { if (gone()) return false; stdin.write(line); return true; };
  stdin.write(options.first);

  const isUser = (line: string) => line.includes('"type":"user"');
  const forward = (lines: string[]) => {
    for (const line of lines) {
      if (!line.trim()) continue;
      if (line === GOAL_STOP && !clearingGoal) {
        // interrupt만 보내면 --resume 때 목표가 되살아난다. 같은 세션에서 해제 응답까지 기다린다.
        clearingGoal = true;
        closeAt = null;
        put(JSON.stringify({ type: "control_request", request_id: "relay-goal-stop", request: { subtype: "interrupt" } }) + "\n");
        put(userLine("/goal clear"));
        continue;
      }
      const answer = parseAnswerLine(line);
      if (answer) { desk.answer(answer); continue; }
      if (!isUser(line)) continue;
      if (gone()) { dropped += 1; continue; }
      talked = true;
      options.onActivity?.();
      stdin.write(`${line}\n`);
    }
  };

  const canUse = (requestId: string, request: Record<string, unknown>) => {
    const tool = textOf(request.tool_name) ?? "도구", input = request.input, toolUseId = textOf(request.tool_use_id);
    const respond = (response: Record<string, unknown>) => put(controlResponse(requestId, response));
    if (tool === QUESTION_TOOL) {
      const raw = isRecord(input) && Array.isArray(input.questions) ? input.questions as Question[] : [];
      const first = raw.length === MAX_CHAT_ASK_QUESTIONS && isRecord(raw[0]) && raw[0].multiSelect !== true ? raw[0] : null;
      const choices = first && Array.isArray(first.options) ? first.options.filter(isRecord) : [];
      const question = asks.question && first && typeof first.question === "string" ? askQuestion({ header: first.header, question: first.question, options: choices, allowOther: true }) : null;
      if (!first || !question) {
        respond({ behavior: "deny", message: NO_CARD });
        options.write(JSON.stringify({ type: "relay.ask.unsupported", tool, ...(toolUseId ? { toolUseId } : {}) }));
        return;
      }
      // 답은 선택지의 ID로 받고, CLI에는 CLI가 준 원문의 이름을 돌려준다. 화면에 보인 글은 믿지 않는다.
      const labels = choices.map((option) => String(option.label ?? ""));
      const send = (reply: AskReply) => respond(reply.kind === "question" && "answers" in reply
        ? { behavior: "allow", updatedInput: { ...(input as Record<string, unknown>), answers: { [first.question as string]: answerText(question, labels, reply.answers[question.id]!) } } }
        : { behavior: "deny", message: "expired" in reply && reply.expired ? NO_ANSWER : SKIPPED });
      byRequest.set(requestId, desk.ask({ kind: "question", tool, questions: [question] }, send, toolUseId));
      return;
    }
    if (!asks.permission) {
      if (asks.fallback === "allow") { respond(permissionResponse({ input }, "allow")); return; }
      respond(permissionResponse({ input }, "deny", NOT_ASKED));
      options.write(JSON.stringify({ type: "system", subtype: "permission_denied", tool_name: tool, ...(toolUseId ? { tool_use_id: toolUseId } : {}) }));
      return;
    }
    const detail = askDetail(input), reason = textOf(request.description), rule = asks.rules ? suggestRule(clip(tool, 80), input) : null;
    const send = (reply: AskReply) => reply.kind === "approval" && respond(permissionResponse({ input, ...(rule ? { rule } : {}) }, reply.decision, reply.decision === "deny" ? (reply.expired ? UNANSWERED : DENIED) : undefined));
    byRequest.set(requestId, desk.ask({ kind: "approval", tool: clip(tool, 80), ...(detail ? { detail } : {}), ...(reason ? { reason: clip(oneLine(reason), 300) } : {}), ...(rule ? { rule } : {}) }, send, toolUseId));
  };

  const reader = createInterface({ input: options.stdout });
  reader.on("line", (line) => {
    options.onActivity?.();
    let event: unknown = null;
    if (line.includes('"type":"')) { try { event = JSON.parse(line); } catch { event = null; } }
    if (!isRecord(event)) { if (line) options.write(line); return; }
    const type = event.type;
    if (clearingGoal && type === "result" && !event.parent_tool_use_id) {
      if (event.subtype === "success" && typeof event.result === "string" && /^(Goal cleared:|No goal set\b)/.test(event.result)) {
        options.write(JSON.stringify({ type: "relay.goal.cleared" }));
        closeAt = Date.now();
      }
      return;
    }
    try {
      if (type === "control_request" && isRecord(event.request) && event.request.subtype === "can_use_tool" && typeof event.request_id === "string") { canUse(event.request_id, event.request); return; }
      if (type === "control_cancel_request" && typeof event.request_id === "string") { const askId = byRequest.get(event.request_id); if (askId) desk.withdraw(askId); return; }
    } catch { return; /* 읽지 못한 요청 하나로 지킴이가 멈추지 않는다 */ }
    options.write(line);
    if (type === "user" && desk.size && isRecord(event.message) && Array.isArray(event.message.content)) {
      // 답 없이 그 호출의 결과가 먼저 왔다(CLI가 스스로 정했다). 그 물음은 더 답할 수 없다.
      for (const block of event.message.content) if (isRecord(block) && block.type === "tool_result" && typeof block.tool_use_id === "string") desk.withdrawTool(block.tool_use_id);
    }
    // 더한 말이 답이 나온 뒤에 닿았으면 새 차례가 이어진다. 그 답까지 기다린다.
    if (type === "result" && !event.parent_tool_use_id) { desk.end(); closeAt = Date.now() + (noticeResult(event) ? options.noticeMs : talked ? options.lingerMs : 0); }
    else if (type === "assistant" || (type === "system" && event.subtype === "init")) closeAt = null;
  });
  reader.on("close", () => desk.end());

  const close = () => {
    closed = true;
    clearInterval(timer);
    // 바꾸는 순간에 붙던 줄까지 넘긴 뒤 닫는다.
    options.seal();
    closeTimer = setTimeout(() => { closeTimer = null; forward(options.rest()); stdin.end(); }, options.feedMs);
  };
  const timer = setInterval(() => {
    forward(options.read());
    if (!closed && closeAt !== null && Date.now() >= closeAt) close();
  }, options.feedMs);

  return {
    stop: () => { clearInterval(timer); if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } desk.end(); },
    unconsumed: (rest) => dropped + rest.filter(isUser).length,
  };
}
