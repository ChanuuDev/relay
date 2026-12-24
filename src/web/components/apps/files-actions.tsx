import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Floating } from "../../mobile/slots";
import { PropertiesDialog } from "./files-properties";
import type { RenameEntry } from "./files-rename-field";
import { forgetFiles, useViewer } from "../../lib/viewer";
import {
  barePath, BATCH_MAX, copyToSystemClipboard, deleteItems, downloadPath, openOnSystem, parentOf, pasteItems, peerPath, renameItem,
  systemLinked, useFiles, viewerKind, type Clipboard, type FileEntry, type PasteMode, type Places,
} from "../../lib/files";

type Notice = { text: string; tone: "info" | "error"; id: number; pending?: boolean };

/** 파일 탐색기와 채팅 트리가 클립보드, 변경 후 목록 갱신, 확인 창을 공유한다. */
export function useFileActions(platform: Places["platform"] | undefined, restoreFocus: () => void, location: string | null = null) {
  const queryClient = useQueryClient();
  const clipboard = useFiles((state) => state.clipboard);
  const { setClipboard, selectMany, select } = useFiles.getState();
  const [notice, setNotice] = useState<Notice | null>(null);
  // 휴지통으로 옮길 항목(확인 창)과 속성 창에 보일 경로. busy는 붙여넣기·삭제가 서버에서 끝나기를 기다리는 중이다.
  const [removing, setRemoving] = useState<FileEntry[] | null>(null);
  const [properties, setProperties] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 서버가 Windows면 삭제는 휴지통으로 옮기기다. 서버 정보가 아직 없으면 브라우저 플랫폼으로 짐작한다. 다른 PC의 파일은 그 PC가 지우므로 경로의 꼴로 안다.
  const away = peerPath(removing?.[0]?.path);
  const RECYCLE = away ? /^(?:[a-z]:|\\\\)/i.test(away.path) : platform ? platform === "win32" : /Win/.test(navigator.platform);
  useEffect(() => {
    if (!notice || notice.pending) return;
    const timer = setTimeout(() => setNotice((now) => (now?.id === notice.id ? null : now)), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  const say = (text: string, tone: Notice["tone"] = "info") => setNotice({ text, tone, id: Date.now() });
  async function system(target: string, action: "open" | "reveal") {
    try {
      const done = await openOnSystem(target, action);
      say(done === "reveal" ? (action === "open" ? "실행 파일은 바로 열지 않고 탐색기에서 선택해 보여 줍니다." : "탐색기에서 보여 줍니다.") : "기본 앱으로 엽니다.");
    } catch (error) { say(error instanceof Error ? error.message : "열지 못했습니다.", "error"); }
  }
  function openFile(entry: FileEntry, entries?: FileEntry[]) {
    if (viewerKind(entry)) useViewer.getState().open(entry, entries);
    else if (!systemLinked(entry.path)) download(entry.path);
    else void system(entry.path, "open");
  }
  /** 여럿을 다룰 때 알림에 쓰는 말: 하나면 이름, 여럿이면 개수. */
  const nameOf = (items: FileEntry[]) => (items.length === 1 ? `‘${items[0].name}’을(를)` : `항목 ${items.length.toLocaleString("ko-KR")}개를`);
  async function cutOrCopy(items: FileEntry[], mode: PasteMode) {
    if (!items.length) return;
    if (items.length > BATCH_MAX) { say(`한 번에 ${BATCH_MAX}개까지만 ${mode === "cut" ? "잘라낼" : "복사할"} 수 있습니다.`, "error"); return; }
    const next: Clipboard = { paths: items.map((item) => item.path), mode };
    setClipboard(next);
    if (mode === "copy" && next.paths.every(systemLinked) && (platform ? platform === "win32" : /Win/.test(navigator.platform))) {
      const id = Date.now();
      setNotice({ id, tone: "info", text: "Windows 클립보드에 복사하는 중…", pending: true });
      try {
        await copyToSystemClipboard(next.paths);
        setNotice((now) => now?.id === id ? { id: Date.now(), tone: "info", text: `${nameOf(items)} 복사했습니다. Windows 탐색기에서도 붙여넣을 수 있습니다.` } : now);
      } catch (error) { say(`${error instanceof Error ? error.message : "Windows 클립보드에 복사하지 못했습니다."} Relay 안에서는 붙여넣을 수 있습니다.`, "error"); }
    } else say(mode === "cut" ? `${nameOf(items)} 잘라냈습니다. 대상 폴더에서 붙여넣기를 선택하세요.` : `${nameOf(items)} 복사했습니다.`);
  }
  function requestRemove(items: FileEntry[]) {
    if (!items.length) return;
    if (items.length > BATCH_MAX) { say(`한 번에 ${BATCH_MAX}개까지만 삭제할 수 있습니다.`, "error"); return; }
    setRemoving(items);
  }
  /** 폴더 목록 캐시를 버린다. 붙여넣기·삭제 뒤 바뀐 폴더와 그 상위(트리의 하위 폴더 수)를 다시 읽는다. 보이고 있는 Git 변경도 함께 읽는다. */
  const invalidate = (...folders: (string | null)[]) => {
    void queryClient.invalidateQueries({ queryKey: ["files", "search"] });
    void queryClient.invalidateQueries({ queryKey: ["git", "status"] });
    for (const folder of folders) if (folder) void queryClient.invalidateQueries({ queryKey: ["files", "list", folder] });
  };
  async function paste(destination: string) {
    if (!clipboard || busy) return;
    setBusy(true);
    try {
      const result = await pasteItems(clipboard.paths, destination, clipboard.mode);
      const sources = new Set(clipboard.paths.map((path) => parentOf(path)));
      invalidate(destination, ...sources);
      if (clipboard.mode === "cut") { setClipboard(null); if (result.done.length) forgetFiles(result.done.map((item) => item.from)); }
      if (result.done.length && destination.toLowerCase() === (location ?? "").toLowerCase()) selectMany(result.done.map((item) => item.to));
      if (result.failed.length) say(result.done.length ? `${result.done.length}개를 붙여 넣고 ${result.failed.length}개는 건너뛰었습니다: ${result.failed[0].message}` : result.failed[0].message, "error");
      else say(clipboard.mode === "cut" ? `${result.done.length}개를 옮겼습니다.` : `${result.done.length}개를 붙여 넣었습니다.`);
    } catch (error) { say(error instanceof Error ? error.message : "붙여 넣지 못했습니다.", "error"); }
    finally { setBusy(false); }
  }
  async function confirmRemove() {
    const items = removing;
    setRemoving(null);
    if (!items?.length || busy) return;
    setBusy(true);
    try {
      const result = await deleteItems(items.map((item) => item.path));
      invalidate(...new Set(items.map((item) => parentOf(item.path))));
      if (result.done.length) {
        const done = new Set(result.done);
        forgetFiles(result.done);
        if (clipboard?.paths.some((path) => done.has(path))) setClipboard(null);
        if (useFiles.getState().picked.some((path) => done.has(path))) select(null);
        const what = items.length === 1 ? nameOf(items) : `항목 ${result.done.length.toLocaleString("ko-KR")}개를`;
        const text = `${what} ${result.recycled ? "휴지통으로 옮겼습니다." : "삭제했습니다."}`;
        if (result.failed.length) say(`${text} ${result.failed.length.toLocaleString("ko-KR")}개는 지우지 못했습니다: ${result.failed[0].message}`, "error");
        else say(text);
      } else say(result.failed[0]?.message ?? "삭제하지 못했습니다.", "error");
    } catch (error) { say(error instanceof Error ? error.message : "삭제하지 못했습니다.", "error"); }
    finally { setBusy(false); }
  }
  /** 목록과 트리가 같은 이름 변경 API와 경로 갱신을 쓴다. 실패하면 입력을 유지하도록 null을 돌려준다. */
  async function changeName(entry: RenameEntry, name: string | null): Promise<string | null> {
    if (name === null || !name.trim() || name.trim() === entry.name) return entry.path;
    try {
      const result = await renameItem(entry.path, name);
      useFiles.getState().followRename(result.from, result.to);
      await queryClient.invalidateQueries({ queryKey: ["files", "list", parentOf(entry.path)] });
      invalidate();
      return result.to;
    } catch (error) { say(error instanceof Error ? error.message : "이름을 바꾸지 못했습니다.", "error"); return null; }
  }
  async function copyPath(target: string) {
    try { await navigator.clipboard.writeText(barePath(target)); say("경로를 복사했습니다."); }
    catch { say("클립보드에 복사하지 못했습니다.", "error"); }
  }
  async function download(target: string) {
    try { await downloadPath(target); } catch (error) {
      say(error instanceof Error ? error.message : "파일을 내려받지 못했습니다.", "error");
    }
  }
  const dialogs = <>
    <ConfirmDialog open={removing !== null} title={removing ? `${nameOf(removing)} ${RECYCLE ? "휴지통으로 옮길까요?" : "삭제할까요?"}` : ""}
      description={<p>{RECYCLE ? "휴지통에서 되돌릴 수 있습니다. 휴지통이 없는 드라이브에서는 바로 지워집니다." : "이 작업은 되돌릴 수 없습니다."}</p>}
      confirmLabel={RECYCLE ? "휴지통으로 이동" : "삭제"} confirmDisabled={busy} onConfirm={() => void confirmRemove()} onClose={() => setRemoving(null)}
      onCloseFocus={restoreFocus} />
    <PropertiesDialog path={properties} onClose={() => setProperties(null)} onCopy={(target) => void copyPath(target)} />
    {notice && <Floating><div className="files-toast material-toast" role={notice.tone === "error" ? "alert" : "status"} data-tone={notice.tone}><span>{notice.text}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="알림 닫기" onClick={() => setNotice(null)}><X aria-hidden="true" /></Button></div></Floating>}
  </>;
  return { busy, setBusy, say, system, openFile, cutOrCopy, requestRemove, paste, changeName, copyPath, download, setProperties, dialogs };
}
