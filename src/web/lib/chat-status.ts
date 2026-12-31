import type { ChatThread } from "@relay/core";

/* 채팅 목록에서 채팅이 지금 어떤 상태인지 가리고, 스페이스나 봇마다 상태별로 센다. */

/** 보이는 차례대로. */
export const WORK_STATES = ["working", "asking", "stopped", "failed"] as const;
export type WorkState = (typeof WORK_STATES)[number];
export const WORK_LABELS: Record<WorkState, string> = { working: "진행 중", asking: "승인·답변 대기", stopped: "멈춤", failed: "오류" };

type Thread = Pick<ChatThread, "title" | "state" | "asking" | "stopped" | "pendingTurn">;

/** 알릴 것이 없는 채팅(답이 끝났거나 아직 말하지 않은 채팅)은 null이다. 답이 끊겨 결과를 모르는 차례는 오류가 아니라 멈춤이다. */
export function workState(thread: Thread): WorkState | null {
  if (thread.state === "working") return thread.asking ? "asking" : "working";
  if (thread.stopped || thread.pendingTurn?.state === "uncertain") return "stopped";
  return thread.state === "failed" ? "failed" : null;
}

const MAX_TITLES = 5;
export type WorkCount = { state: WorkState; count: number; label: string; hint: string };
/** 상태마다 몇 개인지. 하나도 없는 상태는 빠진다. hint에는 어느 채팅인지 제목을 적는다. */
export function countWork(threads: readonly Thread[]): WorkCount[] {
  return WORK_STATES.flatMap((state) => {
    const titles = threads.filter((thread) => workState(thread) === state).map((thread) => thread.title), count = titles.length;
    if (!count) return [];
    const label = `${WORK_LABELS[state]} ${count}개`, rest = count - MAX_TITLES;
    return [{ state, count, label, hint: [label, ...titles.slice(0, MAX_TITLES).map((title) => `· ${title}`), ...(rest > 0 ? [`· 외 ${rest}개`] : [])].join("\n") }];
  });
}
