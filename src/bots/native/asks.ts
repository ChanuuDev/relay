import { randomUUID } from "node:crypto";
import {
  chatAnswerError, chatAskKind, MAX_CHAT_ASK_LABEL, MAX_CHAT_ASK_OPTIONS, MAX_CHAT_ASK_QUESTION, parseChatAnswer,
  type ChatAnswer, type ChatAnswerInput, type ChatAsk, type ChatAskQuestion, type ChatQuestionAnswer,
} from "@relay/core";

/**
 * 지킴이가 맡는 물음의 장부. 에이전트 CLI가 허락이나 답을 구하면 물음을 열고, 화면의 답이 줄 파일로 오면 CLI에 한 번만 전한 뒤 닫는다.
 *
 * - 화면에 보이는 물음 ID는 여기서 새로 짓는다. CLI가 준 요청 번호와 문항·선택지의 원문은 지킴이의 메모리에만 있다.
 * - 열림과 닫힘은 일지(`out.jsonl`)에 `relay.ask.open`·`relay.ask.closed` 줄로 남는다. 서버가 다시 떠서 일지를 처음부터 읽어도 아직 답하지 않은 물음만 남는다.
 * - 답할 시간은 여기서만 잰다. 넘으면 허락은 거절로, 질문은 건너뛴 것으로 CLI에 알린다.
 */

/** 답이 없을 때 물음을 닫는 시간. 허락은 5분, 질문은 30분이다. */
export const APPROVAL_MS = 5 * 60_000;
export const QUESTION_MS = 30 * 60_000;

/**
 * 물음이 닫힌 까닭. answered: 답을 CLI에 전했다 · cancelled: 사용자가 질문을 건너뛰었다 · expired: 답할 시간이 지났다 ·
 * cli_cancelled: CLI가 물음을 거뒀다 · send_failed: 답을 CLI에 전하지 못했다 · ended: 차례가 끝났다.
 */
export type AskOutcome = "answered" | "cancelled" | "expired" | "cli_cancelled" | "send_failed" | "ended";
export const ASK_OUTCOMES: readonly AskOutcome[] = ["answered", "cancelled", "expired", "cli_cancelled", "send_failed", "ended"];

/** 이 차례에서 지킴이가 물음을 다루는 법. 실행기가 `run.json`에 적는다. 이 항목이 있는 실행만 지킴이가 물음을 맡는다. */
export type RunAsks = {
  /** 허락을 화면에 묻는다. 아니면 fallback대로 바로 정한다. */
  permission: boolean;
  /** 에이전트의 질문을 화면에 연다. 아니면 질문을 열지 않고 CLI에 취소를 알린다. */
  question: boolean;
  /** 허락을 화면에 묻지 않는 차례에 CLI가 허락을 구하면 할 답. 전체 액세스면 allow, 그 밖에는 deny다. */
  fallback: "allow" | "deny";
  /** 「늘 허락」할 규칙을 물음에 붙일지(작업 수준). */
  rules: boolean;
  approvalMs: number;
  questionMs: number;
};

/** CLI에 전할 답. expired면 사용자가 답한 것이 아니라 시간이 지나 지킴이가 대신 정한 것이다. */
export type AskReply =
  | { kind: "approval"; decision: ChatAnswer; expired?: boolean }
  | { kind: "question"; answers: Record<string, ChatQuestionAnswer> }
  | { kind: "question"; cancelled: true; expired?: boolean };

/** 줄 파일에 적는 답 한 줄. 지킴이는 이 꼴의 줄만 물음의 답으로 읽는다. */
export const answerLine = (input: ChatAnswerInput): string => {
  const { ask, ...rest } = input;
  return `${JSON.stringify({ type: "relay_answer", askId: ask, ...(rest.kind === "question" ? rest : { kind: "approval", decision: rest.answer }) })}\n`;
};

/** 줄 파일의 한 줄이 답이면 그 답을, 아니면 null을 돌려준다. */
export function parseAnswerLine(line: string): ChatAnswerInput | null {
  if (!line.includes('"relay_answer"')) return null;
  try {
    const { type, askId, kind, decision, ...rest } = JSON.parse(line) as Record<string, unknown>;
    if (type !== "relay_answer") return null;
    return parseChatAnswer(kind === "question" ? { ask: askId, kind, ...rest } : { ask: askId, answer: decision });
  } catch { return null; }
}

const TEXT_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const clean = (value: unknown): string => (typeof value === "string" ? value.replace(TEXT_CONTROL, " ").trim() : "");
const clipped = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };

/** CLI가 보낸 질문 하나에서 읽은 것. */
export type RawQuestion = { header?: unknown; question?: unknown; options?: ReadonlyArray<{ label?: unknown; description?: unknown }> | null; allowOther: boolean };

/**
 * CLI의 문항 하나를 화면에 보일 문항으로 옮긴다. 선택지 ID는 여기서 짓고(`o1`…), 답은 그 ID로만 받는다.
 * 문항이 비었거나 길이·개수 한도를 넘으면 null이다(그 질문은 열지 않는다).
 */
export function askQuestion(raw: RawQuestion, id = "q1"): ChatAskQuestion | null {
  const question = clean(raw.question);
  const options = raw.options ?? [];
  if (!question || Array.from(question).length > MAX_CHAT_ASK_QUESTION || options.length > MAX_CHAT_ASK_OPTIONS) return null;
  const listed = options.map((option, index) => {
    const label = clean(option?.label), description = clean(option?.description);
    return { id: `o${index + 1}`, label, ...(description ? { description: clipped(description, 500) } : {}) };
  });
  if (listed.some((option) => !option.label || Array.from(option.label).length > MAX_CHAT_ASK_LABEL)) return null;
  if (!listed.length && !raw.allowOther) return null;
  const header = clean(raw.header);
  return { id, ...(header ? { header: clipped(header, 60) } : {}), question, options: listed, ...(raw.allowOther ? { allowOther: true } : {}) };
}

/** 한 문항의 답을 CLI가 준 원문의 글로 옮긴다: 고른 선택지의 이름이거나 직접 적은 글이다. */
export function answerText(question: ChatAskQuestion, labels: readonly string[], answer: ChatQuestionAnswer): string {
  if (answer.other !== undefined) return answer.other;
  const at = question.options.findIndex((option) => option.id === answer.optionIds[0]);
  return labels[at] ?? "";
}

type Open = { ask: ChatAsk; send: (reply: AskReply) => boolean; toolUseId?: string; timer: ReturnType<typeof setTimeout> | null };

export type AskDeskOptions = {
  /** 일지에 적을 열림·닫힘 줄. */
  emit: (event: Record<string, unknown>) => void;
  approvalMs: number;
  questionMs: number;
  /** 이 차례의 총 시간 제한이 끝나는 시각. 물음은 이 시각을 넘겨 열려 있지 않는다. */
  deadline: number | null;
  /** 열린 물음이 하나도 없게 됐을 때 불린다(무응답 시간을 그때부터 다시 잰다). */
  onClear?: () => void;
  now?: () => number;
};

export class AskDesk {
  private readonly open = new Map<string, Open>();

  constructor(private readonly options: AskDeskOptions) {}

  /** 답을 기다리는 물음 수. 하나라도 있으면 차례가 사람을 기다리며 멈춰 있다. */
  get size() { return this.open.size; }

  private now() { return (this.options.now ?? Date.now)(); }

  /**
   * 물음을 열고 화면에 보일 ID를 돌려준다. send는 CLI에 답을 전하는 함수로, 물음 하나에 많아야 한 번 불린다(전하지 못했으면 false).
   * toolUseId는 이 물음이 딸린 도구 호출이다. 질문이면 닫을 때 함께 적어, 그 호출이 「거부된 것」으로 보이지 않게 한다.
   */
  ask(input: Omit<ChatAsk, "id" | "at" | "expiresAt">, send: (reply: AskReply) => boolean, toolUseId?: string | null): string {
    const at = this.now();
    const kind = chatAskKind(input);
    const limit = at + Math.max(50, kind === "question" ? this.options.questionMs : this.options.approvalMs);
    const expiresAt = this.options.deadline === null ? limit : Math.min(limit, this.options.deadline);
    const ask: ChatAsk = { ...input, kind, id: `ask_${randomUUID().replaceAll("-", "")}`, at, expiresAt };
    const timer = setTimeout(() => this.settle(ask.id, kind === "question" ? { kind, cancelled: true, expired: true } : { kind, decision: "deny", expired: true }, "expired"), Math.max(0, expiresAt - at));
    this.open.set(ask.id, { ask, send, timer, ...(toolUseId ? { toolUseId } : {}) });
    this.options.emit({ type: "relay.ask.open", ask });
    return ask.id;
  }

  /** 줄 파일에 온 답 하나. 열려 있는 물음에 맞는 첫 답만 CLI에 전한다. 그 밖의 답(없는 물음, 다른 종류, 없는 선택지, 되풀이)은 버린다. */
  answer(input: ChatAnswerInput): boolean {
    const held = this.open.get(input.ask);
    if (!held || chatAnswerError(held.ask, input, this.now()) !== null) return false;
    if (input.kind === "question") return this.settle(input.ask, "cancelled" in input ? { kind: "question", cancelled: true } : { kind: "question", answers: input.answers }, "cancelled" in input ? "cancelled" : "answered");
    return this.settle(input.ask, { kind: "approval", decision: input.answer }, "answered");
  }

  private settle(askId: string, reply: AskReply, outcome: AskOutcome): boolean {
    const held = this.take(askId);
    if (!held) return false;
    let sent = false;
    try { sent = held.send(reply); } catch { sent = false; }
    this.close(askId, held, sent ? outcome : "send_failed", reply.kind === "approval" && sent && outcome === "answered" ? reply.decision : undefined);
    return sent;
  }

  /** CLI가 거뒀거나 차례가 끝나 답할 수 없게 된 물음을 닫는다. CLI에는 아무것도 보내지 않는다. */
  withdraw(askId: string, outcome: "cli_cancelled" | "ended" = "cli_cancelled"): void {
    const held = this.take(askId);
    if (held) this.close(askId, held, outcome);
  }

  /** 그 도구 호출에 딸린 물음을 닫는다(답 없이 그 호출의 결과가 먼저 왔다). */
  withdrawTool(toolUseId: string): void {
    for (const [askId, held] of this.open) if (held.toolUseId === toolUseId) this.withdraw(askId);
  }

  /** 차례가 끝났다. 남은 물음을 모두 닫는다. */
  end(): void {
    for (const askId of [...this.open.keys()]) this.withdraw(askId, "ended");
  }

  private take(askId: string): Open | null {
    const held = this.open.get(askId);
    if (!held) return null;
    this.open.delete(askId);
    if (held.timer) clearTimeout(held.timer);
    return held;
  }

  private close(askId: string, held: Open, outcome: AskOutcome, decision?: ChatAnswer) {
    this.options.emit({ type: "relay.ask.closed", askId, outcome, ...(decision ? { decision } : {}), ...(held.toolUseId && chatAskKind(held.ask) === "question" ? { toolUseId: held.toolUseId } : {}) });
    if (!this.open.size) this.options.onClear?.();
  }
}
