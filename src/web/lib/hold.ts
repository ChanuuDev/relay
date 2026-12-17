/* 새 빌드가 떠도 지금은 새로 고치지 말아야 하는 일. 끊기면 되찾을 수 없는 일을 맡은 쪽이 스스로 알린다(보내는 중, 올리는 중, 저장하지 않은 글). */

type Check = () => string | false;
const checks = new Set<Check>(), saves = new Set<Check>();
/** check가 까닭(「…이 있습니다」)을 돌려주는 동안 새로 고침을 미룬다. 돌려준 함수를 부르면 그만둔다. */
export function holdReload(check: Check) {
  checks.add(check);
  return () => { checks.delete(check); };
}
/** 새로 고침은 괜찮지만 서버가 멈추면 안 되는 일(서버에 아직 닿지 않은 저장). 업데이트만 미룬다. */
export function holdUpdate(check: Check) {
  saves.add(check);
  return () => { saves.delete(check); };
}

/** 쓰던 글을 받는 칸. 메모 본문과 채팅 입력 칸(contenteditable)은 저마다 남겨 두므로 여기서 보지 않는다. */
const FIELD = "textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit])";
const reasonOf = (from: Set<Check>) => { for (const check of from) { const reason = check(); if (reason) return reason; } return null; };
/** 지금 새로 고치면 사라지는 일의 까닭. 열린 대화상자의 입력 칸과, 쓰다 만 칸에 머문 글까지 본다. 없으면 null이다. */
function reloadReason(): string | null {
  const reason = reasonOf(checks);
  if (reason) return reason;
  if (document.querySelector(`:is([role=dialog]:not(.m-panel), [role=alertdialog]) :is(${FIELD})`)) return "열린 대화상자에 쓰던 글이 있습니다";
  const element = document.activeElement;
  return element?.matches(FIELD) && (element as HTMLInputElement).value.trim() ? "입력 칸에 쓰던 글이 있습니다" : null;
}
/** 지금 새로 고치면 하던 일이 사라지는가. */
export const held = () => reloadReason() !== null;
/** 지금 업데이트하면 안 되는 까닭. 새로 고치면 사라지는 일에 더해 아직 저장하지 못한 변경까지 본다. */
export const updateReason = () => reloadReason() ?? reasonOf(saves);
