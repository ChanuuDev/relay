import { chatStepsOf, isChatUploadId, type ChatActivity, type ChatMessage, type ChatRoomMessage, type ChatStep, type ChatStepState } from "@relay/core";

export type ToolRun = { name: string; count: number; state?: ChatStepState; detail?: string };
/** 함께 보이는 걸음 묶음. key는 묶음을 처음 그릴 때의 첫 걸음 번호, end는 묶음 다음 걸음의 번호다. */
export type StepRun = { key: number; end: number } & ({ kind: "tools"; items: ToolRun[] } | { kind: "images"; ids: string[]; action: string } | { kind: "note"; text: string } | { kind: "error"; text: string });

/**
 * 걸음을 보이는 묶음으로 바꾼다: 잇달아 쓴 도구는 한 줄에 모으고, 같은 도구를 같은 상태로 거듭 쓴 것은 횟수로 줄인다.
 * 긴 작업에서는 앞 걸음이 보관 범위에서 밀려난다. 자리 대신 처음부터 센 번호(from은 첫 걸음의 번호)로 묶음을 알아봐야 남은 글을 다시 그리지 않는다.
 * 앞쪽 도구만 밀려난 묶음은 앞서 그린 것(before)의 key를 이어받는다. 펼쳐 둔 묶음이 저절로 접히지 않는다.
 */
export function stepRuns(steps: readonly ChatStep[], from = 0, before: readonly StepRun[] = []): StepRun[] {
  const runs: StepRun[] = [];
  for (const [index, step] of steps.entries()) {
    const at = step.index ?? from + index;
    if (step.kind !== "tool") { runs.push({ ...step, key: at, end: at + 1 }); continue; }
    let run = runs.at(-1);
    const ids = step.state === "done" && Array.isArray(step.images) ? step.images.filter(isChatUploadId) : [];
    // 실행 중인 도구 묶음 가운데 이미지가 생기면 뒤쪽은 새 묶음이다. 첫 묶음만 이전 키를 이어받는다.
    const first = index === 0 ? before.find(old => old.key <= at && at < old.end) : undefined;
    if (ids.length) {
      const action = step.name === "ImageGeneration" ? "생성" : step.name === "ResponseImage" ? "첨부" : "확인";
      if (run?.kind !== "images" || run.end !== at || run.action !== action) {
        run = { kind: "images", ids: [], action, key: first?.kind === "images" && first.action === action ? first.key : at, end: at };
        runs.push(run);
      }
      run.ids.push(...ids);
      run.end = at + 1;
      continue;
    }
    if (run?.kind !== "tools") {
      run = { kind: "tools", items: [], key: first?.kind === "tools" ? first.key : at, end: at };
      runs.push(run);
    }
    run.end = at + 1;
    const last = run.items.at(-1);
    // 무엇을 했는지 아는 걸음(실행한 명령, 읽은 파일)은 줄이지 않고 하나씩 보인다.
    if (last && !last.detail && !step.detail && last.name === step.name && last.state === step.state) last.count += 1;
    else run.items.push({ name: step.name, count: 1, ...(step.state ? { state: step.state } : {}), ...(step.detail ? { detail: step.detail } : {}) });
  }
  return runs;
}

/** from은 steps의 첫 걸음이 처음부터 몇 번째인지다. */
export type Segment = { reply: ChatMessage; steps: ChatStep[]; from: number; saved?: string[] };

/** 3.34.2 전에는 최근 80걸음과 별도로 중간 글 12개를 더 길게 저장했다. 빠진 글에 임의의 순번을 붙이지 않는다. */
export function chatProgress(activity: ChatActivity | null | undefined): { steps: ChatStep[]; saved?: string[] } {
  const steps = chatStepsOf(activity);
  if (!activity?.steps || !activity.notes.length || activity.earlierNotes) return { steps };
  let next = activity.notes.length;
  let restored = steps;
  // 같은 문장이 반복될 수 있으므로 끝에서부터 한 건씩 맞춘다.
  for (let i = steps.length - 1; i >= 0 && next; i--) {
    const step = steps[i]!;
    if (step.kind !== "note") continue;
    const text = activity.notes[--next]!;
    if (step.text === text) continue;
    if (!step.text.endsWith("…") || Array.from(step.text).length !== 2_000 || !text.startsWith(step.text.slice(0, -1))) return { steps };
    if (restored === steps) restored = steps.slice();
    restored[i] = { ...step, text };
  }
  return next && activity.stepOffset ? { steps: restored, saved: activity.notes.slice(0, next) } : { steps: restored };
}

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
    const { steps, saved } = chatProgress(message.activity);
    const offset = message.activity?.stepOffset ?? 0;
    const position = (index: number) => steps[index]?.index ?? offset + index;
    let start = 0;
    for (const cut of group) {
      let end = start;
      while (end < steps.length && position(end) < cut.end) end++;
      if (end === start) continue;
      segments.set(cut.id, { reply: message, steps: steps.slice(start, end), from: position(start), ...(start === 0 && saved ? { saved } : {}) });
      start = end;
    }
    segments.set(message.id, { reply: message, steps: steps.slice(start), from: position(start), ...(start === 0 && saved ? { saved } : {}) });
  }
  return segments;
}

/** from은 steps의 첫 걸음이 처음부터 몇 번째인지다. */
export type RoomLine = { message: ChatRoomMessage; at: number; steps: ChatStep[]; from: number; history: boolean; key: string };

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
      events.push({ message, at, step, index: step.index ?? (activity?.stepOffset ?? 0) + index });
    }
    events.push({ message, at: message.state === "working" ? at : end });
  }
  events.sort((a, b) => a.at - b.at || a.message.seq - b.message.seq);
  const lines: RoomLine[] = [];
  for (const { message, at, step, index } of events) {
    let line = lines.at(-1);
    if (line?.message !== message) {
      line = { message, at, steps: [], from: index ?? 0, history: true, key: message.id };
      lines.push(line);
    }
    // 나뉜 진행 기록은 마지막 걸음의 번호로 알아본다. 앞 걸음이 밀려나도 바뀌지 않는다.
    if (step) { line.steps.push(step); line.key = message.id + ":" + index; }
    else {
      line.history = false;
      line.key = message.id;
      line.at = at;
    }
  }
  return lines;
}
