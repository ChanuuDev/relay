import { useDesktop } from "./desktop-store";
import { say } from "./feedback";
import { handOff } from "./notes";
import { useNoteAlert } from "./note-images";
import { useChat } from "./chat";
import { openPopout, popoutNotice, type PopoutApp, type PopoutResult } from "./popout";

/** app을 바탕화면 밖 별도 창으로 옮긴다(앱 상단바와 Dock 메뉴가 함께 쓴다).
 *  메모는 보던 메모와 보내지 못한 변경을 먼저 넘긴다. 열리면 바탕화면 안의 창은 닫아 두 곳에서 같은 메모를 고치지 않게 하고,
 *  열지 못하면(팝업 차단, 옛 Windows 앱) 바탕화면 안에 창을 열고 까닭을 알린다. */
export async function popOut(app: PopoutApp): Promise<PopoutResult> {
  // 휴대폰에는 다른 창이 없다. 그 앱으로 옮겨 가고, 뒤로 가기로 하던 일에 돌아온다.
  if (useDesktop.getState().shell === "mobile") { useDesktop.getState().open(app); return "opened"; }
  if (app === "notes") void handOff();
  const result = await openPopout(app);
  const notice = popoutNotice(result);
  if (notice) {
    useDesktop.getState().focus(app);
    if (app === "notes") useNoteAlert.getState().say(notice);
    else if (app === "chat") useChat.getState().say(notice);
    else say(notice);
  } else useDesktop.getState().close(app);
  return result;
}
