import { chatStepsOf, type ChatMessage, type ChatStep } from "@relay/core";

type Segment = { reply: ChatMessage; steps: ChatStep[] };

/** 각 추가 메시지 직전에 보일 진행 글과 마지막 답에 남을 걸음. 원본 메시지와 ID는 바꾸지 않는다. */
export function progressSegments(messages: readonly ChatMessage[]) {
  const segments = new Map<string, Segment>();
  const cuts = new Map<string, { id: string; end: number }[]>();
  for (const message of messages) {
    const steer = message.activity?.steer;
    if (message.role === "user" && steer) {
      const group = cuts.get(steer.replyId) ?? [];
      group.push({ id: message.id, end: steer.afterSteps });
      cuts.set(steer.replyId, group);
      continue;
    }
    const group = cuts.get(message.id);
    if (!group || message.role !== "assistant") continue;
    const steps = chatStepsOf(message.activity);
    const offset = message.activity?.stepOffset ?? 0;
    let start = 0;
    for (const cut of group) {
      const end = Math.min(steps.length, cut.end - offset);
      if (end <= start) continue;
      segments.set(cut.id, { reply: message, steps: steps.slice(start, end) });
      start = end;
    }
    segments.set(message.id, { reply: message, steps: steps.slice(start) });
  }
  return segments;
}
