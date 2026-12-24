import { create } from "zustand";

/** 화면 아래에 잠깐 뜨는 알림 한 줄. done은 끝난 일, note는 알아 두어야 해서 조금 더 오래 보이는 말이다. */
export type Toast = {
  id: number; text: string; tone: "done" | "note";
  /** 이어서 할 일. 누를 시간을 주려고 더 오래 보이고, 마우스나 초점이 올라가 있으면 사라지지 않는다. */
  action?: { label: string; run: () => void };
};
/** 클립보드에 넣지 못해 손으로 복사해야 하는 글. trigger는 상자를 닫으면 초점을 돌려줄 곳이다. */
export type CopyFallback = { text: string; trigger: HTMLElement | null };

/** 바탕화면과 앱 창이 함께 쓰는 알림. 그리기는 components/feedback.tsx가 맡는다. */
export const useFeedback = create<{ toast: Toast | null; fallback: CopyFallback | null }>(() => ({ toast: null, fallback: null }));

let serial = 0;
export function say(text: string, tone: Toast["tone"] = "note", action?: Toast["action"]) {
  useFeedback.setState({ toast: { id: ++serial, text, tone, ...(action ? { action } : {}) } });
}

/** 글을 클립보드에 넣는다. 막혀 있으면 원문을 보여 손으로 복사하게 한다. */
export async function copyText(text: string) {
  const trigger = document.activeElement as HTMLElement | null;
  try {
    await navigator.clipboard.writeText(text);
    useFeedback.setState({ fallback: null });
    say("복사했습니다.", "done");
  } catch { useFeedback.setState({ fallback: { text, trigger } }); }
}
