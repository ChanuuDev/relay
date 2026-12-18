import { chatStepsOf, type ChatMessage, type ChatRoomMessage, type ChatStep } from "@relay/core";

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

type RoomLine = { message: ChatRoomMessage; at: number; steps: ChatStep[]; history: boolean; key: string };

/** 방의 seq는 요청 순서다. 실제 답은 완료 시각에 놓고, 사이에 다른 말이 끼면 진행 기록을 나눈다. */
export function roomTimeline(messages: readonly ChatRoomMessage[]): RoomLine[] {
  const events: { message: ChatRoomMessage; at: number; step?: ChatStep; index?: number }[] = [];
  for (const message of messages) {
    const { createdAt, updatedAt, activity } = message;
    if (message.role !== "bot") {
      events.push({ message, at: createdAt });
      continue;
    }
    const end = Math.max(createdAt, updatedAt);
    let at = createdAt;
    for (const [index, step] of chatStepsOf(activity).entries()) {
      // PC와 서버의 시계가 달라도 요청 전이나 답 뒤로 넘어가지 않는다. 옛 기록은 답과 함께 둔다.
      at = Math.max(at, Math.min(end, step.at ?? end));
      events.push({ message, at, step, index: (activity?.stepOffset ?? 0) + index });
    }
    events.push({ message, at: message.state === "working" ? at : end });
  }
  events.sort((a, b) => a.at - b.at || a.message.seq - b.message.seq);
  const lines: RoomLine[] = [];
  for (const { message, at, step, index } of events) {
    let line = lines.at(-1);
    if (line?.message !== message) {
      line = { message, at, steps: [], history: true, key: message.id + ":" + index };
      lines.push(line);
    }
    if (step) line.steps.push(step);
    else {
      line.history = false;
      line.key = message.id;
      line.at = at;
    }
  }
  return lines;
}
