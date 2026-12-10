import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('src/web/components/apps/notes-window.tsx')
P.rep('''import { ChevronLeft, ChevronRight, Ellipsis, FileText,''', '''import { ChevronLeft, ChevronRight, Copy, Ellipsis, FileText,''')
P.rep('''  childMap, exportNotes, importNotes, isWithin, labelOf, noteCounts, pathOf, previewOf, search, targetFolder, useNotes, visibleRows,''',
      '''  childMap, exportNotes, importNotes, isWithin, labelOf, memoReference, noteCounts, pathOf, previewOf, search, targetFolder, useNotes, visibleRows,''')

# 복사 동작: 짧은 한 줄 문구와 ID를 클립보드에 넣고 아래 안내로 알린다.
P.rep('''  function openMenu(kind: Menu["kind"], id: string | null, left: number, top: number) {''', '''  /** AI 에이전트에 붙여 넣을 한 줄(참조해 달라는 문구와 ID)을 복사한다. 에이전트는 relay memo --find <ID>로 읽는다. */
  async function copyReference(id: string) {
    const item = useNotes.getState().items[id];
    if (!item) return;
    const kind = item.kind === "folder" ? "폴더" : "메모";
    let next: Notice;
    try {
      await navigator.clipboard.writeText(memoReference(item));
      next = { tone: "done", text: `${kind} ID를 복사했습니다. AI 에이전트에 붙여 넣으면 이 ${kind}를 참조합니다.` };
    } catch { next = { tone: "error", text: `${kind} ID를 복사하지 못했습니다. 브라우저의 클립보드 권한을 확인하세요.` }; }
    dismissTrash();
    setNotice((current) => (current?.tone === "progress" ? current : next));
  }

  function openMenu(kind: Menu["kind"], id: string | null, left: number, top: number) {''')
P.rep('''      { kind: "item", id: "move", label: "다른 폴더로 이동…", onSelect: moveTo },
      { kind: "separator", id: "sep-del" },''', '''      { kind: "item", id: "move", label: "다른 폴더로 이동…", onSelect: moveTo },
      { kind: "separator", id: "sep-copy" },
      { kind: "item", id: "copy-id", label: item.kind === "folder" ? "폴더 ID 복사" : "메모 ID 복사", onSelect: () => void copyReference(item.id) },
      { kind: "separator", id: "sep-del" },''')
P.rep('''          ? <NoteEditor key={current.id} note={current} items={items} onBack={() => setPane("tree")} onOpen={open} />
          : <FolderView folder={current?.kind === "folder" ? current : null} items={items} map={tree.map} counts={tree.notes} onOpen={open} onBack={() => setPane("tree")}''',
      '''          ? <NoteEditor key={current.id} note={current} items={items} onBack={() => setPane("tree")} onOpen={open}
              onCopyId={() => void copyReference(current.id)} onMenu={(left, top) => openMenu("item", current.id, left, top)} />
          : <FolderView folder={current?.kind === "folder" ? current : null} items={items} map={tree.map} counts={tree.notes} onOpen={open} onBack={() => setPane("tree")}
              onCopyId={(id) => void copyReference(id)} onMenu={(id, left, top) => openMenu("item", id, left, top)}''')

# 오른쪽 내용 막대: ID 복사 단추, 막대를 우클릭하면 트리와 같은 메뉴.
P.rep('''function NoteEditor({ note, items, onBack, onOpen }: { note: Note; items: Items; onBack: () => void; onOpen: (id: string) => void }) {
  return <div className="note-editor">
    <div className="notes-content-bar">
      <Button type="button" variant="ghost" size="xs" className="notes-back" onClick={onBack}><ChevronLeft aria-hidden="true" />목록</Button>
      <Crumbs items={items} parentId={note.parentId} onOpen={onOpen} />
      <time className="note-time" dateTime={new Date(note.updatedAt).toISOString()}>{dateFormat.format(note.updatedAt)}</time>
    </div>''', '''/** 내용 막대 오른쪽 끝의 「ID 복사」. AI 에이전트에 이 메모·폴더를 ID 하나로 넘긴다. */
function CopyIdButton({ kind, onCopy }: { kind: Item["kind"]; onCopy: () => void }) {
  const label = kind === "folder" ? "폴더 ID 복사" : "메모 ID 복사";
  return <Button type="button" variant="ghost" size="xs" className="notes-copy-id" aria-label={label}
    title={`${label}: AI 에이전트에 붙여 넣어 이 ${kind === "folder" ? "폴더" : "메모"}를 참조하게 합니다`} onClick={onCopy}>
    <Copy aria-hidden="true" /><span>ID 복사</span>
  </Button>;
}
/** 내용 막대를 우클릭하면 트리의 항목 메뉴(ID 복사 포함)를 그 자리에 연다. 단추·경로 위에서는 브라우저 메뉴를 두지 않는다. */
const barMenu = (open: (left: number, top: number) => void) => (event: ReactMouseEvent) => { event.preventDefault(); open(event.clientX, event.clientY); };

function NoteEditor({ note, items, onBack, onOpen, onCopyId, onMenu }: {
  note: Note; items: Items; onBack: () => void; onOpen: (id: string) => void; onCopyId: () => void; onMenu: (left: number, top: number) => void;
}) {
  return <div className="note-editor">
    <div className="notes-content-bar" onContextMenu={barMenu(onMenu)}>
      <Button type="button" variant="ghost" size="xs" className="notes-back" onClick={onBack}><ChevronLeft aria-hidden="true" />목록</Button>
      <Crumbs items={items} parentId={note.parentId} onOpen={onOpen} />
      <time className="note-time" dateTime={new Date(note.updatedAt).toISOString()}>{dateFormat.format(note.updatedAt)}</time>
      <CopyIdButton kind="note" onCopy={onCopyId} />
    </div>''')
P.rep('''function FolderView({ folder, items, map, counts, empty, loading, onOpen, onBack, onNewNote, onNewFolder, onImport }: {
  folder: Folder | null; items: Items; map: Map<string | null, Item[]>; counts: Map<string, number>; empty: boolean; loading: boolean; onOpen: (id: string) => void; onBack: () => void;''',
      '''function FolderView({ folder, items, map, counts, empty, loading, onOpen, onBack, onNewNote, onNewFolder, onImport, onCopyId, onMenu }: {
  folder: Folder | null; items: Items; map: Map<string | null, Item[]>; counts: Map<string, number>; empty: boolean; loading: boolean; onOpen: (id: string) => void; onBack: () => void;
  onCopyId: (id: string) => void; onMenu: (id: string, left: number, top: number) => void;''')
P.rep('''    <div className="notes-content-bar">
      <Button type="button" variant="ghost" size="xs" className="notes-back" onClick={onBack}><ChevronLeft aria-hidden="true" />목록</Button>
      {folder && <Crumbs items={items} parentId={folder.parentId} onOpen={onOpen} current={folder.name} />}
    </div>''', '''    <div className="notes-content-bar" onContextMenu={folder ? barMenu((left, top) => onMenu(folder.id, left, top)) : undefined}>
      <Button type="button" variant="ghost" size="xs" className="notes-back" onClick={onBack}><ChevronLeft aria-hidden="true" />목록</Button>
      {folder && <Crumbs items={items} parentId={folder.parentId} onOpen={onOpen} current={folder.name} />}
      {folder && <CopyIdButton kind="folder" onCopy={() => onCopyId(folder.id)} />}
    </div>''')
P.save()

P = Patch('src/web/styles.css')
P.rep('''.note-time { flex-shrink: 0; }
''', '''.note-time { flex-shrink: 0; }
/* 내용 막대 끝의 「ID 복사」: 막대 글씨와 같은 크기·색으로 조용히 두고, 올리면 또렷해진다. */
.notes-copy-id { flex-shrink: 0; margin-right: -8px; color: inherit; font-size: inherit; }
.notes-copy-id svg { width: 12px; height: 12px; }
.folder-view .notes-copy-id { margin-left: auto; }
''')
P.save()
