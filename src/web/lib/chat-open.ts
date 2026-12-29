import { onIntent, openApp } from "./app-intent";
import { openBlueprint } from "./blueprint";
import { getJson, parentOf, useFiles, viewerKind } from "./files";
import { openNote, useNotes } from "./notes";
import { openSession as openSessionWindow } from "./planner";
import type { ListData } from "./queries";
import { useViewer } from "./viewer";

/* 채팅에서 다른 앱을 여는 일. 바탕화면 안에서는 그 앱의 창을, 앱 창(운영체제 창)에서는 그 앱의 창을 새로 열거나 앞으로 가져온다(app-intent.ts). */

export { openBlueprint };

/** Relay 세션을 세션 창에서 연다. 기록이 지워졌으면 false. */
export async function openSession(provider: string, providerSessionId: string): Promise<boolean> {
  try {
    const data = await getJson<ListData>(`/api/v1/sessions?${new URLSearchParams({ provider, q: providerSessionId, limit: "20" })}`);
    const found = data.items.find((session) => session.providerSessionId === providerSessionId);
    if (!found) return false;
    openSessionWindow(found.id);
    return true;
  } catch { return false; }
}

/** 이 PC의 파일을 뷰어에서 연다. 뷰어가 못 여는 형식은 파일 탐색기에서 그 파일을 고른다. */
export function openLocalFile(filePath: string, name = filePath.split(/[\\/]/).pop() ?? filePath, size: number | null = null) {
  const entry = { name, path: filePath, kind: "file" as const, size, modified: null, hidden: false, link: false };
  if (viewerKind(entry)) { useViewer.getState().open(entry); return; }
  revealLocalFile(filePath);
}

/** 파일 형식과 관계없이 상위 폴더에서 해당 파일을 선택한다. */
export const revealLocalFile = (filePath: string) => openApp("files", { path: parentOf(filePath) ?? "/", select: filePath });

/** 이 PC의 폴더를 파일 탐색기에서 연다. */
export const openLocalFolder = (folder: string) => openApp("files", { path: folder });
onIntent("files", ({ path, select }) => useFiles.getState().go(path, select ?? null));

/** Relay 메모나 폴더를 메모 앱에서 고른다. 없는 메모면 false. */
export function openMemo(id: string): boolean {
  if (!useNotes.getState().items[id]) return false;
  openNote(id);
  return true;
}
