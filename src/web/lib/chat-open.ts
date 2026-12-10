import { useBlueprints } from "./blueprint";
import { useDesktop } from "./desktop-store";
import { contentUrl, getJson, useFiles, viewerKind } from "./files";
import type { ListData } from "./queries";
import { navigate, sessionUrl } from "./store";
import { handOff, useNotes } from "./notes";
import { openPopout, popoutApp } from "./popout";
import { useViewer } from "./viewer";

/* 채팅에서 다른 창을 여는 일. 바탕화면 안에서는 그 앱의 창을 열고,
   별도 창(운영체제 창)에서는 옆에 띄울 바탕화면이 없으므로 메모는 메모의 별도 창으로, 파일은 새 창(브라우저 탭·기본 브라우저)으로 연다.
   블루프린트와 세션은 바탕화면의 창에서만 연다. */

/** 별도 창에서는 블루프린트·세션 창을 띄울 곳이 없다. */
export const opensOnDesktop = !popoutApp;

/** Relay 블루프린트를 블루프린트 창에서 고른다. 없는 설계도이거나 별도 창이면 false. */
export function openBlueprint(id: string): boolean {
  if (popoutApp || !useBlueprints.getState().blueprints[id]) return false;
  useBlueprints.getState().selectBlueprint(id);
  useDesktop.getState().open("blueprint");
  return true;
}

/** Relay 세션을 세션 창에서 연다. 기록이 지워졌거나 별도 창이면 false. */
export async function openSession(provider: string, providerSessionId: string): Promise<boolean> {
  if (popoutApp) return false;
  try {
    const data = await getJson<ListData>(`/api/v1/sessions?${new URLSearchParams({ provider, q: providerSessionId, limit: "20" })}`);
    const found = data.items.find((session) => session.providerSessionId === providerSessionId);
    if (!found) return false;
    navigate(sessionUrl(found.id));
    useDesktop.getState().open("sessions");
    return true;
  } catch { return false; }
}

/** 이 PC의 파일을 연다: 바탕화면에서는 뷰어 창(뷰어가 못 여는 형식은 파일 탐색기에서 그 파일을 고른다), 별도 창에서는 파일 내용 주소를 새 창으로. */
export function openLocalFile(filePath: string, name = filePath.split(/[\\/]/).pop() ?? filePath, size: number | null = null) {
  if (popoutApp) { window.open(contentUrl(filePath), "_blank", "noopener,noreferrer"); return; }
  const entry = { name, path: filePath, kind: "file" as const, size, modified: null, hidden: false, link: false };
  if (viewerKind(entry)) { useViewer.getState().open(entry); return; }
  const parent = filePath.replace(/[\\/][^\\/]*$/, "");
  useFiles.getState().go(/^[a-z]:$/i.test(parent) ? `${parent}\\` : parent || "/", filePath);
  useDesktop.getState().open("files");
}

/** 이 PC의 폴더를 파일 탐색기 창에서 연다. 별도 창에서는 열 곳이 없어 false. */
export function openLocalFolder(folder: string): boolean {
  if (popoutApp) return false;
  useFiles.getState().go(folder);
  useDesktop.getState().open("files");
  return true;
}

/** Relay 메모나 폴더를 메모 앱에서 고른다. 없는 메모면 false. */
export function openMemo(id: string): boolean {
  if (!useNotes.getState().items[id]) return false;
  useNotes.getState().select(id);
  if (popoutApp) { void handOff(); openPopout("notes"); }
  else useDesktop.getState().open("notes");
  return true;
}
