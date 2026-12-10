p = 'src/web/components/apps/files-window.tsx'
s = open(p, encoding='utf-8').read()

def rep(old, new, count=1):
    global s
    if s.count(old) != count:
        raise SystemExit('NOT FOUND (%d): %s' % (s.count(old), old[:100]))
    s = s.replace(old, new)

rep('''import {
  ArrowUp, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, Eye, EyeOff, FileWarning, Folder, FolderOpen, HardDrive, LayoutGrid, List,
  LoaderCircle, Monitor, PanelRight, RotateCw, Search, SquareArrowOutUpRight, TriangleAlert, X,
} from "lucide-react";''', '''import {
  ArrowUp, ChevronLeft, ChevronRight, ChevronUp, Copy, Download, Eye, EyeOff, FileWarning, Folder, FolderOpen, HardDrive, LayoutGrid, List,
  LoaderCircle, Monitor, PanelRight, RotateCw, Search, SquareArrowOutUpRight, TriangleAlert, X,
} from "lucide-react";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { PdfPreview } from "./files-pdf-preview";
import { PropertiesDialog } from "./files-properties";
import { useViewer } from "../../lib/viewer";''')

rep('''import {
  contentUrl, driveName, fileType, formatDate, formatSize, getJson, listUrl, openOnSystem, parentOf, readTextPreview, sortEntries, TEXT_PREVIEW_BYTES, useFiles,
  type Drive, type FileEntry, type Listing, type Location, type Places, type SortKey,
} from "../../lib/files";''', '''import {
  contentUrl, deleteItems, driveName, fileType, formatDate, formatSize, getJson, listUrl, openOnSystem, parentOf, pasteItems, readTextPreview, sortEntries,
  TEXT_PREVIEW_BYTES, useFiles, viewerKind, type Clipboard, type Drive, type FileEntry, type Listing, type Location, type PasteMode, type Places, type SortKey,
} from "../../lib/files";''')

rep('''  const sort = useFiles((state) => state.sort);
  const { go, back, forward, select, setView, toggleHidden, togglePreview, sortBy } = useFiles.getState();''',
    '''  const sort = useFiles((state) => state.sort);
  const clipboard = useFiles((state) => state.clipboard);
  const { go, back, forward, select, setView, toggleHidden, togglePreview, sortBy, setClipboard } = useFiles.getState();''')

rep('''  const [notice, setNotice] = useState<Notice | null>(null);
  const listRef = useRef<HTMLDivElement>(null);''', '''  const [notice, setNotice] = useState<Notice | null>(null);
  // 휴지통으로 옮길 항목(확인 창)과 속성 창에 보일 경로. busy는 붙여넣기·삭제가 서버에서 끝나기를 기다리는 중이다.
  const [removing, setRemoving] = useState<FileEntry | null>(null);
  const [properties, setProperties] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);''')

rep('''  function openEntry(entry: FileEntry) {
    if (entry.kind === "directory") go(entry.path);
    else void system(entry.path, "open");
  }''', '''  function openEntry(entry: FileEntry) {
    if (entry.kind === "directory") go(entry.path);
    else if (viewerKind(entry)) useViewer.getState().open(entry, entries);
    else void system(entry.path, "open");
  }
  const inClipboard = (target: string, mode?: PasteMode) => Boolean(clipboard && (!mode || clipboard.mode === mode) && clipboard.paths.some((path) => path.toLowerCase() === target.toLowerCase()));
  function cutOrCopy(entry: FileEntry, mode: PasteMode) {
    const next: Clipboard = { paths: [entry.path], mode };
    setClipboard(next);
    say(mode === "cut" ? `‘${entry.name}’을(를) 잘라냈습니다. 붙여넣을 폴더에서 Ctrl+V를 누르세요.` : `‘${entry.name}’을(를) 복사했습니다.`);
  }
  /** 폴더 목록 캐시를 버린다. 붙여넣기·삭제 뒤 바뀐 폴더와 그 상위(트리의 하위 폴더 수)를 다시 읽는다. */
  const invalidate = (...folders: (string | null)[]) => {
    for (const folder of folders) if (folder) void queryClient.invalidateQueries({ queryKey: ["files", "list", folder] });
  };
  async function paste(destination: string) {
    if (!clipboard || busy) return;
    setBusy(true);
    try {
      const result = await pasteItems(clipboard.paths, destination, clipboard.mode);
      const sources = new Set(clipboard.paths.map((path) => parentOf(path)));
      invalidate(destination, ...sources);
      if (clipboard.mode === "cut") { setClipboard(null); if (result.done.length) useViewer.getState().forget(result.done.map((item) => item.from)); }
      if (result.done.length && destination.toLowerCase() === (location ?? "").toLowerCase()) select(result.done[0].to);
      if (result.failed.length) say(result.done.length ? `${result.done.length}개를 붙여 넣고 ${result.failed.length}개는 건너뛰었습니다: ${result.failed[0].message}` : result.failed[0].message, "error");
      else say(clipboard.mode === "cut" ? `${result.done.length}개를 옮겼습니다.` : `${result.done.length}개를 붙여 넣었습니다.`);
    } catch (error) { say(error instanceof Error ? error.message : "붙여 넣지 못했습니다.", "error"); }
    finally { setBusy(false); }
  }
  async function confirmRemove() {
    const entry = removing;
    setRemoving(null);
    if (!entry || busy) return;
    setBusy(true);
    try {
      const result = await deleteItems([entry.path]);
      invalidate(parentOf(entry.path));
      if (result.done.length) {
        useViewer.getState().forget(result.done);
        if (clipboard?.paths.some((path) => result.done.includes(path))) setClipboard(null);
        if (selected === entry.path) select(null);
        say(result.recycled ? `‘${entry.name}’을(를) 휴지통으로 옮겼습니다.` : `‘${entry.name}’을(를) 삭제했습니다.`);
      } else say(result.failed[0]?.message ?? "삭제하지 못했습니다.", "error");
    } catch (error) { say(error instanceof Error ? error.message : "삭제하지 못했습니다.", "error"); }
    finally { setBusy(false); }
  }''')

rep('''  const menuEntries = (target: Menu): MenuEntry[] => {
    if (target.tree) return treeEntries(target.tree);
    const entry = target.entry;
    if (entry) return [
      { kind: "item", id: "open", label: entry.kind === "directory" ? "열기" : "기본 앱으로 열기", onSelect: () => openEntry(entry) },
      ...(entry.kind === "directory" ? [favoriteEntry(entry.path)] : []),
      { kind: "item", id: "reveal", label: "탐색기에서 보기", onSelect: () => void system(entry.path, "reveal") },
      ...(entry.kind === "file" ? [{ kind: "item" as const, id: "download", label: "내려받기", onSelect: () => download(entry.path) }] : []),
      { kind: "separator", id: "sep" },
      { kind: "item", id: "copy", label: "경로 복사", onSelect: () => void copyPath(entry.path) },
    ];
    return [
      { kind: "item", id: "refresh", label: "새로 고침", onSelect: refresh },
      ...(location !== null ? [{ kind: "item" as const, id: "explorer", label: "탐색기에서 이 폴더 열기", onSelect: () => void system(location, "open") }, favoriteEntry(location)] : []),
      { kind: "separator", id: "sep" },
      { kind: "radio", id: "list", label: "목록 보기", checked: view === "list", onSelect: () => setView("list") },
      { kind: "radio", id: "grid", label: "아이콘 보기", checked: view === "grid", onSelect: () => setView("grid") },
      { kind: "separator", id: "sep2" },
      { kind: "item", id: "hidden", label: showHidden ? "숨김 항목 감추기" : "숨김 항목 보기", onSelect: toggleHidden },
    ];
  };''', '''  const pasteEntry = (destination: string): MenuEntry => ({ kind: "item", id: "paste", label: "붙여넣기", disabled: !clipboard || busy, onSelect: () => void paste(destination) });
  const menuEntries = (target: Menu): MenuEntry[] => {
    if (target.tree) return treeEntries(target.tree);
    const entry = target.entry;
    if (entry) {
      const viewer = viewerKind(entry);
      return [
        { kind: "item", id: "open", label: entry.kind === "directory" ? "열기" : viewer ? "뷰어로 열기" : "기본 앱으로 열기", onSelect: () => openEntry(entry) },
        ...(viewer ? [{ kind: "item" as const, id: "system", label: "기본 앱으로 열기", onSelect: () => void system(entry.path, "open") }] : []),
        ...(entry.kind === "directory" ? [favoriteEntry(entry.path)] : []),
        { kind: "item", id: "reveal", label: "탐색기에서 보기", onSelect: () => void system(entry.path, "reveal") },
        ...(entry.kind === "file" ? [{ kind: "item" as const, id: "download", label: "내려받기", onSelect: () => download(entry.path) }] : []),
        { kind: "separator", id: "sep" },
        { kind: "item", id: "cut", label: "잘라내기", onSelect: () => cutOrCopy(entry, "cut") },
        { kind: "item", id: "copy", label: "복사", onSelect: () => cutOrCopy(entry, "copy") },
        ...(entry.kind === "directory" ? [pasteEntry(entry.path)] : []),
        { kind: "item", id: "delete", label: "삭제", danger: true, disabled: busy, onSelect: () => setRemoving(entry) },
        { kind: "separator", id: "sep2" },
        { kind: "item", id: "path", label: "경로 복사", onSelect: () => void copyPath(entry.path) },
        { kind: "item", id: "properties", label: "속성", onSelect: () => setProperties(entry.path) },
      ];
    }
    return [
      { kind: "item", id: "refresh", label: "새로 고침", onSelect: refresh },
      ...(location !== null ? [pasteEntry(location), { kind: "item" as const, id: "explorer", label: "탐색기에서 이 폴더 열기", onSelect: () => void system(location, "open") }, favoriteEntry(location)] : []),
      { kind: "separator", id: "sep" },
      { kind: "radio", id: "list", label: "목록 보기", checked: view === "list", onSelect: () => setView("list") },
      { kind: "radio", id: "grid", label: "아이콘 보기", checked: view === "grid", onSelect: () => setView("grid") },
      { kind: "separator", id: "sep2" },
      { kind: "item", id: "hidden", label: showHidden ? "숨김 항목 감추기" : "숨김 항목 보기", onSelect: toggleHidden },
      ...(location !== null ? [{ kind: "separator" as const, id: "sep3" }, { kind: "item" as const, id: "properties", label: "속성", onSelect: () => setProperties(location) }] : []),
    ];
  };''')

rep('''  /** 화살표·Home·End로 고르고, Enter로 열고, Backspace·Alt+↑로 위로, Alt+←/→로 뒤로·앞으로. 글자를 치면 그 이름으로 건너뛴다. */
  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); back(); return; }
    if (event.altKey && event.key === "ArrowRight") { event.preventDefault(); forward(); return; }
    if ((event.altKey && event.key === "ArrowUp") || event.key === "Backspace") { event.preventDefault(); up(); return; }''',
    '''  /** 화살표·Home·End로 고르고, Enter로 열고, Backspace·Alt+↑로 위로, Alt+←/→로 뒤로·앞으로. 글자를 치면 그 이름으로 건너뛴다.
   *  Ctrl+C·X·V는 복사·잘라내기·붙여넣기, Delete는 삭제, Alt+Enter는 속성이다. */
  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey && event.key === "ArrowLeft") { event.preventDefault(); back(); return; }
    if (event.altKey && event.key === "ArrowRight") { event.preventDefault(); forward(); return; }
    if ((event.altKey && event.key === "ArrowUp") || event.key === "Backspace") { event.preventDefault(); up(); return; }
    if (event.altKey && event.key === "Enter") { event.preventDefault(); if (current) setProperties(current.path); else if (location !== null) setProperties(location); return; }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === "c" && current) { event.preventDefault(); cutOrCopy(current, "copy"); return; }
      if (key === "x" && current) { event.preventDefault(); cutOrCopy(current, "cut"); return; }
      if (key === "v" && location !== null) { event.preventDefault(); void paste(location); return; }
    }
    if (event.key === "Delete" && current && !event.ctrlKey && !event.altKey) { event.preventDefault(); setRemoving(current); return; }''')

rep('''                    : entries.map((entry, index) => view === "list"
                      ? <ListRow key={entry.path} entry={entry} index={index} selected={index === selectedIndex}
                          onSelect={() => select(entry.path)} onOpen={() => openEntry(entry)} onMenu={onItemMenu(entry)} />
                      : <GridTile key={entry.path} entry={entry} index={index} selected={index === selectedIndex}
                          onSelect={() => select(entry.path)} onOpen={() => openEntry(entry)} onMenu={onItemMenu(entry)} />)}''',
    '''                    : entries.map((entry, index) => view === "list"
                      ? <ListRow key={entry.path} entry={entry} index={index} selected={index === selectedIndex} cut={inClipboard(entry.path, "cut")}
                          onSelect={() => select(entry.path)} onOpen={() => openEntry(entry)} onMenu={onItemMenu(entry)} />
                      : <GridTile key={entry.path} entry={entry} index={index} selected={index === selectedIndex} cut={inClipboard(entry.path, "cut")}
                          onSelect={() => select(entry.path)} onOpen={() => openEntry(entry)} onMenu={onItemMenu(entry)} />)}''')

# 본문과 미리 보기 사이도 끌어서 폭을 바꾼다.
rep('''    <div className="files-content">
      <section className="files-main" aria-label="폴더 내용" onContextMenu=''', '''    <div className="files-content">
      {(() => { const main = <section className="files-main" aria-label="폴더 내용" onContextMenu=''')
rep('''        <footer className="files-status" aria-live="polite"><span>{status}</span>
          {current && <span className="files-status-selection">{current.name}{current.size !== null ? ` · ${formatSize(current.size)}` : ""}</span>}</footer>
      </section>
      {showPreview && location !== null && <PreviewPane entry={current} folder={data} onOpen={openEntry} onSystem={(target, action) => void system(target, action)}
        onDownload={download} onCopy={(target) => void copyPath(target)} />}
    </div>} />''', '''        <footer className="files-status" aria-live="polite"><span>{status}</span>
          {current && <span className="files-status-selection">{current.name}{current.size !== null ? ` · ${formatSize(current.size)}` : ""}</span>}</footer>
      </section>;
      if (!showPreview || location === null) return main;
      return <SplitView name="files-preview" label="미리 보기 창" className="files-preview-split" position="end" defaultWidth={272} minWidth={200} maxWidth={560} minMain={280}
        main={main} side={<PreviewPane entry={current} folder={data} onOpen={openEntry} onSystem={(target, action) => void system(target, action)}
          onDownload={download} onCopy={(target) => void copyPath(target)} onProperties={setProperties} />} />; })()}
    </div>} />
    <ConfirmDialog open={removing !== null} title={removing ? `‘${removing.name}’을(를) ${RECYCLE ? "휴지통으로 옮길까요?" : "삭제할까요?"}` : ""}
      description={<p>{RECYCLE ? "휴지통에서 되돌릴 수 있습니다. 휴지통이 없는 드라이브에서는 바로 지워집니다." : "이 작업은 되돌릴 수 없습니다."}</p>}
      confirmLabel={RECYCLE ? "휴지통으로 이동" : "삭제"} confirmDisabled={busy} onConfirm={() => void confirmRemove()} onClose={() => setRemoving(null)}
      onCloseFocus={() => listRef.current?.focus({ preventScroll: true })} />
    <PropertiesDialog path={properties} onClose={() => setProperties(null)} onCopy={(target) => void copyPath(target)} />''')

rep('''type ItemProps = { entry: FileEntry; index: number; selected: boolean; onSelect: () => void; onOpen: () => void; onMenu: (event: ReactMouseEvent) => void };

function ListRow({ entry, index, selected, onSelect, onOpen, onMenu }: ItemProps) {
  const type = fileType(entry);
  const Icon = type.icon;
  return <div id={optionId(index)} role="option" aria-selected={selected} className="files-row" data-hidden={entry.hidden ? "" : undefined}''',
    '''type ItemProps = { entry: FileEntry; index: number; selected: boolean; cut: boolean; onSelect: () => void; onOpen: () => void; onMenu: (event: ReactMouseEvent) => void };

function ListRow({ entry, index, selected, cut, onSelect, onOpen, onMenu }: ItemProps) {
  const type = fileType(entry);
  const Icon = type.icon;
  return <div id={optionId(index)} role="option" aria-selected={selected} className="files-row" data-hidden={entry.hidden ? "" : undefined} data-cut={cut ? "" : undefined}''')

rep('''function GridTile({ entry, index, selected, onSelect, onOpen, onMenu }: ItemProps) {
  const type = fileType(entry);
  const Icon = type.icon;
  const [broken, setBroken] = useState(false);
  const thumb = type.preview === "image" && !broken && (entry.size ?? 0) <= THUMB_MAX_BYTES;
  return <div id={optionId(index)} role="option" aria-selected={selected} className="files-tile" data-hidden={entry.hidden ? "" : undefined}''',
    '''function GridTile({ entry, index, selected, cut, onSelect, onOpen, onMenu }: ItemProps) {
  const type = fileType(entry);
  const Icon = type.icon;
  const [broken, setBroken] = useState(false);
  const thumb = type.preview === "image" && !broken && (entry.size ?? 0) <= THUMB_MAX_BYTES;
  return <div id={optionId(index)} role="option" aria-selected={selected} className="files-tile" data-hidden={entry.hidden ? "" : undefined} data-cut={cut ? "" : undefined}''')

# 미리 보기: PDF 첫 쪽, 뷰어로 열기, 속성
rep('''/** 오른쪽 미리 보기: 그림·영상·소리·글을 보이고, 정보와 열기·탐색기·내려받기·경로 복사 단추를 둔다. */
function PreviewPane({ entry, folder, onOpen, onSystem, onDownload, onCopy }: {
  entry: FileEntry | null; folder: Listing | undefined; onOpen: (entry: FileEntry) => void; onSystem: (target: string, action: "open" | "reveal") => void;
  onDownload: (target: string) => void; onCopy: (target: string) => void;
}) {
  const type = entry ? fileType(entry) : null;
  const [text, setText] = useState<TextState | null>(null);
  const [broken, setBroken] = useState<string | null>(null);''',
    '''/** 오른쪽 미리 보기: 그림·영상·소리·글·PDF 첫 쪽을 보이고, 정보와 열기·탐색기·내려받기·경로 복사·속성 단추를 둔다. */
function PreviewPane({ entry, folder, onOpen, onSystem, onDownload, onCopy, onProperties }: {
  entry: FileEntry | null; folder: Listing | undefined; onOpen: (entry: FileEntry) => void; onSystem: (target: string, action: "open" | "reveal") => void;
  onDownload: (target: string) => void; onCopy: (target: string) => void; onProperties: (target: string) => void;
}) {
  const type = entry ? fileType(entry) : null;
  const [text, setText] = useState<TextState | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  // PDF 첫 쪽은 창 안쪽 폭에 맞춰 그린다. 경계를 끌면 다시 그린다.
  const asideRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    const observer = new ResizeObserver(([item]) => setWidth(Math.max(0, Math.round(item.contentRect.width))));
    observer.observe(aside);
    return () => observer.disconnect();
  }, []);''')

rep('''  if (!entry || !type) {
    if (!folder) return <aside className="files-preview" aria-label="미리 보기" />;
    const folders = folder.entries.filter((item) => item.kind === "directory").length;
    return <aside className="files-preview" aria-label="미리 보기">''', '''  if (!entry || !type) {
    if (!folder) return <aside ref={asideRef} className="files-preview" aria-label="미리 보기" />;
    const folders = folder.entries.filter((item) => item.kind === "directory").length;
    return <aside ref={asideRef} className="files-preview" aria-label="미리 보기">''')

rep('''        <Button type="button" size="sm" variant="ghost" onClick={() => onCopy(folder.path)}><Copy aria-hidden="true" />경로 복사</Button>
      </div>
    </aside>;
  }''', '''        <Button type="button" size="sm" variant="ghost" onClick={() => onCopy(folder.path)}><Copy aria-hidden="true" />경로 복사</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onProperties(folder.path)}><Info aria-hidden="true" />속성</Button>
      </div>
    </aside>;
  }
  const viewer = viewerKind(entry);''')

rep('''  return <aside className="files-preview" aria-label="미리 보기">
    {type.preview === "text"
      ? <div className="files-preview-text">''', '''  return <aside ref={asideRef} className="files-preview" aria-label="미리 보기">
    {type.preview === "pdf" ? <PdfPreview key={entry.path} entry={entry} width={width} />
    : type.preview === "text"
      ? <div className="files-preview-text">''')

rep('''    <div className="files-preview-actions">
      <Button type="button" size="sm" onClick={() => onOpen(entry)}>{entry.kind === "directory" ? <><FolderOpen aria-hidden="true" />열기</> : <><SquareArrowOutUpRight aria-hidden="true" />기본 앱으로 열기</>}</Button>
      <Button type="button" size="sm" variant="secondary" onClick={() => onSystem(entry.path, "reveal")}><FolderOpen aria-hidden="true" />탐색기에서 보기</Button>
      {entry.kind === "file" && <Button type="button" size="sm" variant="ghost" onClick={() => onDownload(entry.path)}><Download aria-hidden="true" />내려받기</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={() => onCopy(entry.path)}><Copy aria-hidden="true" />경로 복사</Button>
    </div>
  </aside>;''', '''    <div className="files-preview-actions">
      <Button type="button" size="sm" onClick={() => onOpen(entry)}>{entry.kind === "directory" ? <><FolderOpen aria-hidden="true" />열기</> : viewer ? <><Eye aria-hidden="true" />뷰어로 열기</> : <><SquareArrowOutUpRight aria-hidden="true" />기본 앱으로 열기</>}</Button>
      {viewer && <Button type="button" size="sm" variant="secondary" onClick={() => onSystem(entry.path, "open")}><SquareArrowOutUpRight aria-hidden="true" />기본 앱으로 열기</Button>}
      <Button type="button" size="sm" variant="secondary" onClick={() => onSystem(entry.path, "reveal")}><FolderOpen aria-hidden="true" />탐색기에서 보기</Button>
      {entry.kind === "file" && <Button type="button" size="sm" variant="ghost" onClick={() => onDownload(entry.path)}><Download aria-hidden="true" />내려받기</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={() => onCopy(entry.path)}><Copy aria-hidden="true" />경로 복사</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => onProperties(entry.path)}><Info aria-hidden="true" />속성</Button>
    </div>
  </aside>;''')

# 상수: Windows 화면이면 휴지통 문구
rep('''const optionId = (index: number) => `files-item-${index}`;''', '''const optionId = (index: number) => `files-item-${index}`;
/** 서버가 Windows면 삭제는 휴지통으로 옮기기다. 화면은 places의 platform으로 알지만, 확인 창 문구는 열기 전에 정해야 하므로 브라우저 플랫폼으로 짐작한다. */
const RECYCLE = /Win/.test(navigator.platform);''')

# Info 아이콘
rep('''  LoaderCircle, Monitor, PanelRight, RotateCw, Search, SquareArrowOutUpRight, TriangleAlert, X,
} from "lucide-react";
import { ConfirmDialog }''', '''  Info, LoaderCircle, Monitor, PanelRight, RotateCw, Search, SquareArrowOutUpRight, TriangleAlert, X,
} from "lucide-react";
import { ConfirmDialog }''')

open(p, 'wb').write(s.encode('utf-8'))
print('patched files-window')
