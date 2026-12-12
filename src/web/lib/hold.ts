/* 새 빌드가 떠도 지금은 새로 고치지 말아야 하는 일. 끊기면 되찾을 수 없는 일을 맡은 쪽이 스스로 알린다(보내는 중, 올리는 중, 저장하지 않은 글). */

const checks = new Set<() => boolean>();
/** check가 참인 동안 새로 고침을 미룬다. 돌려준 함수를 부르면 그만둔다. */
export function holdReload(check: () => boolean) {
  checks.add(check);
  return () => { checks.delete(check); };
}

/** 쓰던 글을 받는 칸. 메모 본문과 채팅 입력 칸(contenteditable)은 저마다 남겨 두므로 여기서 보지 않는다. */
const FIELD = "textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit])";
/** 지금 새로 고치면 하던 일이 사라지는가. 열린 대화상자의 입력 칸과, 쓰다 만 칸에 머문 글까지 본다. */
export function held() {
  if ([...checks].some((check) => check())) return true;
  if (document.querySelector(`:is([role=dialog]:not(.m-panel), [role=alertdialog]) :is(${FIELD})`)) return true;
  const element = document.activeElement;
  return Boolean(element?.matches(FIELD) && (element as HTMLInputElement).value.trim());
}
