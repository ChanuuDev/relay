import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import {
  ArrowUp, House, ChevronLeft, ChevronRight, Copy, Crosshair, Ellipsis, FileText, FileUp, Folder as FolderIcon, FolderOpen, FolderPlus, ListChevronsDownUp, Search, SquarePen, Trash, TriangleAlert, Upload,
  Waypoints, X, Sparkles,
} from "lucide-react";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import { AgendaButton } from "./agenda-links";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { AppIcon } from "../desktop/app-icons";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { SketchButton } from "./sketch";
import { NoteDocument } from "./note-editor";
import { ChatPictures } from "./chat-lightbox";
import { NoteFileView, fileLabel, isFileNote, noteIcon, type FileNote } from "./note-file-view";
import { SplitView, saveSize, savedSize } from "../desktop/split-view";
import {
  childMap, exportNotes, importNotes, isWithin, labelOf, memoReference, noteCounts, pathOf, previewOf, search, targetFolder, useNotes, visibleRows,
  type Folder, type Item, type Items, type Note, type NotesStatus, type NotesSync, type Row,
} from "../../lib/notes";
import { bodyExcerpt, FALLBACK_TEXT, matchedPassage, useNoteSearch, type NotePassage } from "../../lib/semantic";
import { useNoteAlert } from "../../lib/note-images";
import { blobUrl, isFileDrag, notesOfFiles, textFailure } from "../../lib/note-files";
import { formatSize } from "../../lib/files";
import { openSession } from "../../lib/planner";
import { reduced } from "../../lib/motion";
import { useNoteGraph } from "../../lib/note-graph-prefs";
import { NotesGraph, type GraphReturn } from "./notes-graph";
import { addToBlueprint } from "../../lib/blueprint";
import { closePanel, setNoteQuery, stay, useMobileNav } from "../../mobile/nav";
import { NoteInfo, NoteKind, NoteView, NoteWhere, OpenNotes, useEditing } from "../../mobile/screens/notes";
import { Floating, useMobileApp } from "../../mobile/slots";

const DRAG_TYPE = "application/x-relay-note";
const UNDO_MS = 8000;
const dateFormat = new Intl.DateTimeFormat("ko-KR", { dateStyle: "long", timeStyle: "short" });
const shortDate = new Intl.DateTimeFormat("ko-KR", { month: "short", day: "numeric" });
const timeOnly = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
/** 카드에는 오늘이면 시각만, 아니면 날짜만 보인다. */
const cardDate = (time: number) => (new Date(time).toDateString() === new Date().toDateString() ? timeOnly : shortDate).format(time);

/** 검색 결과 아래 「뜻이 가까운 메모」 칸: 높이를 기억하는 이름, 칸과 위 목록이 지키는 가장 작은 높이, 화살표 키 한 번에 옮기는 높이. */
const RELATED_SIZE = "notes-related", RELATED_ID = "notes-related", RELATED_MIN = 80, RESULTS_MIN = 104, RELATED_STEP = 24;
const rowId = (id: string) => `notes-row-${id}`;
const tabId = (id: string) => `notes-tab-${id}`;
const focusRow = (id: string | null) => {
  const row = id ? document.getElementById(rowId(id)) : null;
  (row ?? document.querySelector<HTMLElement>(".notes-tree [role=treeitem]"))?.focus({ preventScroll: false });
};
const focusField = (field: "title" | "body") => requestAnimationFrame(() => document.getElementById(`note-${field}`)?.focus());
/** 찾은 행을 한 번 깜박인다(styles.css의 tree-located). 깜박이는 중에 다시 부르면 겹치지 않고 처음부터 다시 깜박인다.
 *  GSAP으로 바탕색을 트윈하던 pulse는 color-mix 색을 서로 다른 색 형식 사이에서 섞어, 거듭 누르면 진한 초록이 남았다. */
const flashRow = (row: HTMLElement | null) => {
  if (!row) return;
  row.removeAttribute("data-located");
  void row.offsetWidth;
  row.setAttribute("data-located", "");
  row.onanimationend = (event) => { if (event.animationName === "tree-located") row.removeAttribute("data-located"); };
};
/** 탭에 초점을 둔다. 그 탭이 닫혔으면 보이는 탭(없으면 첫 탭)으로. */
const focusTab = (id: string | null) => {
  const selected = useNotes.getState().selected;
  (document.getElementById(tabId(id ?? "")) ?? document.getElementById(tabId(selected ?? "")) ?? document.querySelector<HTMLElement>(".notes-tabs [role=tab]"))?.focus();
};

type Menu = { kind: "item" | "move" | "root" | "tools" | "tab"; id: string | null; left: number; top: number };
/** 내보내기·가져오기 안내. progress는 끝날 때까지, done은 잠시 뒤 스스로, error는 닫을 때까지 보인다. */
type Notice = { tone: "progress" | "done" | "error"; text: string };
/** 메뉴가 화면 아래로 넘치지 않게 위로 올린다(항목 26px, 구분선 9px). */
const menuTop = (top: number, entries: MenuEntry[]) => {
  const height = Math.min(entries.reduce((sum, entry) => sum + (entry.kind === "separator" ? 9 : 26), 8), window.innerHeight * .6);
  return Math.max(8, Math.min(top, window.innerHeight - height - 8));
};

/** 폴더 트리로 정리하는 여러 메모. 내용은 Relay 저장소에 남고, 내보낸 JSON 파일로 다른 환경에 옮긴다. */
export function NotesWindow() {
  // 모바일에서는 본문에서 탐색하고 왼쪽에는 열린 탭을 둔다.
  const mobile = useMobileApp() !== null;
  const items = useNotes((state) => state.items);
  const selected = useNotes((state) => state.selected);
  const expanded = useNotes((state) => state.expanded);
  const trash = useNotes((state) => state.trash);
  const status = useNotes((state) => state.status);
  const sync = useNotes((state) => state.sync);
  const tabs = useNotes((state) => state.tabs);
  const { select, createNote, createFolder, remove, startRename, move, place, undoRemove, dismissTrash, setExpanded, collapseAll, revealItem, closeTabs, moveTab } = useNotes.getState();
  const [desktopQuery, setDesktopQuery] = useState("");
  const mobileQuery = useMobileNav((state) => state.query);
  const query = mobile ? mobileQuery : desktopQuery;
  const setQuery = mobile ? setNoteQuery : setDesktopQuery;
  const scroll = useRef(new Map<string | null, number>());
  const renaming = useNotes((state) => mobile ? state.renaming : null);
  const [pane, setPane] = useState<"tree" | "content">("tree");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuLeaving, setMenuLeaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 「파일 올리기」로 고른 파일이 들어갈 폴더. 단추를 누른 순간에 정해 둔다(고르는 사이 선택이 바뀔 수 있다).
  const uploadRef = useRef<HTMLInputElement>(null);
  const uploadTo = useRef<string | null>(null);
  const uploading = useRef(false);
  // 지식 그래프는 내용 자리를 대신한다. 닫을 때는 잠깐 흐려지며 물러나고, 그 뒤 편집기·폴더 보기가 떠오른다(arrive).
  const graphOpen = useNoteGraph((state) => state.open);
  const [graphLeaving, setGraphLeaving] = useState(false);
  const [arrive, setArrive] = useState(false);
  const graphTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 그래프에서 연 메모·폴더라면 「그래프」 단추로 떠나기 직전의 그래프(카메라·고른 점·찾기·도구)로 돌아간다.
  // 그래프를 다시 여는 동안에는 그 상태로 열도록 넘겨 주고, 다른 항목으로 옮겨 가면 버린다.
  const [graphReturn, setGraphReturn] = useState<GraphReturn | null>(null);
  // 닫히는 메뉴의 종료 트윈이 끝나기 전에 새 메뉴를 열면, 늦게 오는 종료 알림은 무시한다.
  const leavingRef = useRef(false);
  const menuNext = useRef<{ focus: string | null | false; then?: Menu }>({ focus: null });
  const current = selected ? items[selected] : undefined;
  // 부모별 자식 목록과 폴더별 메모 수는 항목이 바뀔 때 한 번만 구해 트리·카드가 함께 쓴다.
  const tree = useMemo(() => { const map = childMap(items); return { map, notes: noteCounts(items, map) }; }, [items]);
  const counts = useMemo(() => {
    let notes = 0, folders = 0;
    for (const item of Object.values(items)) if (item.kind === "note") notes++; else folders++;
    return { notes, folders };
  }, [items]);

  // 되살리기 안내는 잠시 뒤 스스로 사라진다.
  useEffect(() => {
    if (!trash) return;
    const timer = setTimeout(dismissTrash, UNDO_MS);
    return () => clearTimeout(timer);
  }, [trash, dismissTrash]);
  // 편집기에서 생긴 안내(그림을 올리지 못함 등)는 아래 안내로 보인다. 내보내기·가져오기가 진행 중이면 그 안내를 가리지 않는다.
  const alert = useNoteAlert((state) => state.alert);
  useEffect(() => {
    if (!alert) return;
    useNoteAlert.getState().clear();
    setNotice((current) => (current?.tone === "progress" ? current : { tone: "error", text: alert.text }));
  }, [alert]);
  useEffect(() => {
    if (notice?.tone !== "done") return;
    const timer = setTimeout(() => setNotice(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!arrive) return;
    const timer = setTimeout(() => setArrive(false), 520);
    return () => clearTimeout(timer);
  }, [arrive]);
  useEffect(() => () => clearTimeout(graphTimer.current), []);
  /** 그래프를 닫는다. instant가 아니면 물러나는 움직임이 끝난 뒤 닫는다. */
  function closeGraph(instant = false) {
    clearTimeout(graphTimer.current);
    if (!useNoteGraph.getState().open) return;
    if (instant || reduced()) { useNoteGraph.getState().setOpen(false); setGraphLeaving(false); setArrive(!reduced()); return; }
    setGraphLeaving(true);
    graphTimer.current = setTimeout(() => { useNoteGraph.getState().setOpen(false); setGraphLeaving(false); setArrive(true); }, 230);
  }
  function toggleGraph() {
    if (mobile) closePanel();
    setGraphReturn(null);
    if (graphOpen && !graphLeaving) { closeGraph(); return; }
    clearTimeout(graphTimer.current);
    setGraphLeaving(false);
    useNoteGraph.getState().setOpen(true);
    setPane("content");
  }
  /** 그래프에서 연 메모에서 그 그래프로 돌아간다. */
  function backToGraph() {
    clearTimeout(graphTimer.current);
    setGraphLeaving(false);
    useNoteGraph.getState().setOpen(true);
    setPane("content");
  }
  useEffect(() => {
    if (graphReturn && !graphOpen && selected !== graphReturn.node) setGraphReturn(null);
  }, [graphReturn, graphOpen, selected]);
  const toGraph = graphReturn && !graphOpen && selected === graphReturn.node ? backToGraph : undefined;

  function newNote(parentId = targetFolder(items, selected)) {
    closeGraph(true);
    createNote(parentId);
    setQuery("");
    setPane("content");
    focusField("title");
  }
  function newFolder(parentId = targetFolder(items, selected)) {
    closeGraph(true);
    createFolder(parentId);
    setQuery("");
    setPane("tree");
  }
  // 클릭한 시점에만 이동한다. 다른 탭에서 돌아올 때나 본문을 수정할 때는 다시 움직이지 않는다.
  const [passage, setPassage] = useState<NotePassage>();
  useEffect(() => { if (passage) setPassage(undefined); }, [passage]);
  function open(id: string, match?: NotePassage) {
    setPassage(match);
    if (match) closeGraph(true);
    if (mobile && id === selected) setQuery("");
    select(id);
    if (useNotes.getState().items[id]?.kind === "note") setPane("content");
  }
  /** 탭을 누르면 그 메모로 간다. 목록은 그대로 둔다(모두 접어 둔 목록을 탭을 바꿀 때마다 펼치지 않는다. 위치는 「목록에서 위치 보기」로 본다). */
  function openTab(id: string) {
    select(id, false);
    setPane("content");
  }
  /** 탭을 닫는다. 탭 줄에 초점이 있었으면 이어서 보이는 탭에 둔다. */
  function closeTab(ids: string[]) {
    const focused = Boolean(document.activeElement?.closest(".notes-tabs"));
    closeTabs(ids);
    if (focused) requestAnimationFrame(() => focusTab(null));
  }
  /** 목록에서 그 항목(기본은 고른 항목)까지 폴더를 펼치고, 그 행을 목록 가운데로 굴려 초점을 두고 한 번 깜박인다. 찾기 중이면 찾기를 지우고 목록으로 돌아간다. */
  function locate(id = selected) {
    if (!id || !useNotes.getState().items[id]) return;
    setQuery("");
    if (mobile) {
      closeGraph(true);
      const parent = items[id]!.parentId;
      select(parent);
      if (useMobileNav.getState().panel) closePanel();
      requestAnimationFrame(() => document.getElementById(rowId(id))?.scrollIntoView({ block: "center" }));
      return;
    }
    revealItem(id);
    setPane("tree");
    requestAnimationFrame(() => {
      const row = document.getElementById(rowId(id));
      const list = row?.closest<HTMLElement>(".notes-tree");
      if (!row || !list) return;
      const box = list.getBoundingClientRect(), rect = row.getBoundingClientRect();
      if (rect.top < box.top || rect.bottom > box.bottom) list.scrollTop += rect.top - box.top - (box.height - rect.height) / 2;
      row.focus({ preventScroll: true });
      flashRow(row.querySelector<HTMLElement>(".tree-row"));
    });
  }
  function removeItem(id: string | null) {
    if (!id) return;
    if (mobile && useMobileNav.getState().panel === "left") stay(() => remove(id)); else remove(id);
    // 좁은 창에서 보던 메모를 지우면 목록으로 돌아간다.
    const { items: next, selected: now } = useNotes.getState();
    if (!now || next[now]?.kind !== "note") setPane("tree");
  }

  /** 트리에 끌어 놓거나 붙여 넣거나 「파일 올리기」로 고른 파일을 parentId 폴더의 index 자리부터 파일마다 메모로 만들고, 첫 메모를 연다.
   *  .txt·.md는 Markdown 메모가 되고, 그 밖의 글·소스 코드는 고칠 수 있는 파일 메모, 그림·PDF는 읽기 전용 파일 메모가 된다. 올리는 동안에는 다른 올리기를 받지 않는다. */
  async function addFiles(dropped: File[], parentId: string | null, index: number) {
    if (!dropped.length || uploading.current) return;
    uploading.current = true;
    dismissTrash();
    setNotice((current) => (current?.tone === "progress" ? current : { tone: "progress", text: dropped.length > 1 ? `파일 ${dropped.length}개를 올리는 중…` : `‘${dropped[0]!.name}’ 올리는 중…` }));
    try {
      const { notes, failures } = await notesOfFiles(dropped);
      const created: string[] = [];
      for (const init of notes) {
        // 읽는 사이 폴더가 지워졌으면 최상위 맨 위에 둔다.
        const parent = parentId !== null && useNotes.getState().items[parentId]?.kind === "folder" ? parentId : null;
        const id = createNote(parent, init);
        place(id, parent, parent === parentId ? index + created.length : created.length);
        created.push(id);
      }
      if (created[0]) { closeGraph(true); setQuery(""); open(created[0]); }
      // .txt·.md만 넣었으면 「메모를 만들었습니다」, 파일 메모가 섞였으면 「올렸습니다」라고 알린다.
      const first = created[0] ? useNotes.getState().items[created[0]] : undefined;
      const plain = notes.every((init) => !init.file);
      const made = created.length > 1 || !first ? `${plain ? "메모" : "파일"} ${created.length}개를 ${plain ? "만들었습니다" : "올렸습니다"}`
        : `‘${labelOf(first)}’ ${plain ? "메모를 만들었습니다" : "파일을 올렸습니다"}`;
      setNotice(failures.length ? { tone: "error", text: `${textFailure(failures)}${created.length ? ` 나머지 ${created.length}개는 넣었습니다.` : ""}` } : created.length ? { tone: "done", text: `${made}.` } : null);
    } finally { uploading.current = false; }
  }
  /** 「파일 올리기」: parentId 폴더(기본은 고른 폴더·고른 메모가 든 폴더)에 올릴 파일을 고르게 한다. */
  function pickUpload(parentId = targetFolder(items, selected)) {
    uploadTo.current = parentId;
    uploadRef.current?.click();
  }
  function uploadPicked(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) void addFiles(files, uploadTo.current, 0);
  }

  /** 내보내기·가져오기는 한 번에 하나만 하고, 진행과 결과를 아래 안내로 보인다. 지우기 안내가 떠 있으면 걷는다. */
  async function transfer(progress: string, failed: string, run: () => Promise<string>) {
    if (notice?.tone === "progress") return;
    dismissTrash();
    setNotice({ tone: "progress", text: progress });
    try { setNotice({ tone: "done", text: await run() }); }
    catch (error) {
      const reason = error instanceof TypeError ? "Relay 서버에 연결할 수 없습니다." : error instanceof Error ? error.message : "알 수 없는 오류입니다.";
      setNotice({ tone: "error", text: `${failed}: ${reason}` });
    }
  }
  const exportAll = () => void transfer("내보내는 중…", "내보내지 못했습니다", async () => {
    const result = await exportNotes();
    return `‘${result.name}’ 내보내기 완료 · 메모 ${result.notes}개 · 폴더 ${result.folders}개`;
  });
  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    void transfer("가져오는 중…", "가져오지 못했습니다", async () => {
      const result = await importNotes(file);
      return result.added + result.updated ? `‘${file.name}’ 가져오기 완료 · 추가 ${result.added} · 갱신 ${result.updated} · 그대로 ${result.kept}`
        : `‘${file.name}’의 항목이 이미 모두 있습니다 · 그대로 ${result.kept}`;
    });
  }

  /** AI 에이전트에 붙여 넣을 한 줄(참조해 달라는 문구와 ID)을 복사한다. 에이전트는 relay memo --find <ID>로 읽는다. */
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

  function openMenu(kind: Menu["kind"], id: string | null, left: number, top: number) {
    menuNext.current = { focus: id ?? selected };
    leavingRef.current = false;
    setMenuLeaving(false);
    setMenu({ kind, id, left, top });
  }
  function closeMenu(returnFocus: boolean) {
    if (!menu || leavingRef.current) return;
    leavingRef.current = true;
    setMenuLeaving(true);
    const { focus } = menuNext.current;
    if (returnFocus && focus !== false) {
      if (menu.kind === "tools") document.getElementById("notes-more")?.focus();
      else if (menu.kind === "tab") focusTab(focus ?? null);
      else focusRow(focus ?? null);
    }
  }
  function menuExited() {
    if (!leavingRef.current) return;
    leavingRef.current = false;
    const then = menuNext.current.then;
    setMenu(null);
    setMenuLeaving(false);
    // "다른 폴더로 이동…"은 첫 메뉴가 닫힌 뒤 같은 자리에 폴더 목록을 연다.
    if (then) { menuNext.current = { focus: then.id }; setMenu(then); }
  }
  /** 메뉴 항목이 초점을 직접 옮기면 메뉴가 닫힐 때 초점을 행으로 되돌리지 않는다. */
  const keepFocus = (action: () => void) => () => { menuNext.current.focus = false; action(); };

  function menuItems(target: Menu): MenuEntry[] {
    const idle = status === "ready" && notice?.tone !== "progress";
    const transfers: MenuEntry[] = [
      { kind: "item", id: "export", label: "모든 메모 내보내기", disabled: !idle || counts.notes + counts.folders === 0, onSelect: exportAll },
      { kind: "item", id: "import", label: "메모 가져오기…", disabled: !idle, onSelect: () => fileRef.current?.click() },
    ];
    if (target.kind === "tools") return transfers;
    if (target.kind === "root") return [
      { kind: "item", id: "note", label: "새 메모", onSelect: keepFocus(() => newNote(null)) },
      { kind: "item", id: "folder", label: "새 폴더", onSelect: keepFocus(() => newFolder(null)) },
      { kind: "item", id: "upload", label: "파일 올리기…", disabled: status !== "ready", onSelect: () => pickUpload(null) },
      ...(!mobile ? [
        { kind: "separator", id: "sep-collapse" },
        { kind: "item", id: "collapse", label: "모두 접기", disabled: !Object.keys(expanded).length, onSelect: collapseAll },
      ] satisfies MenuEntry[] : []),
      { kind: "separator", id: "sep-transfer" },
      ...transfers,
    ];
    if (target.kind === "tab") {
      const id = target.id!;
      const at = tabs.indexOf(id);
      return [
        { kind: "item", id: "close", label: "탭 닫기", onSelect: () => closeTabs([id]) },
        { kind: "item", id: "close-others", label: "다른 탭 닫기", disabled: tabs.length < 2, onSelect: () => closeTabs(tabs.filter((tab) => tab !== id)) },
        { kind: "item", id: "close-right", label: "오른쪽 탭 닫기", disabled: at === -1 || at === tabs.length - 1, onSelect: () => closeTabs(tabs.slice(at + 1)) },
        { kind: "item", id: "close-all", label: "모든 탭 닫기", onSelect: () => closeTabs(tabs) },
        // 탭을 끌어 차례를 바꾸는 일(데스크톱)을 손가락으로 한다.
        ...(mobile ? [
          { kind: "item", id: "up", label: "한 칸 위로", disabled: at <= 0, onSelect: () => moveTab(id, at - 1) }, { kind: "item", id: "down", label: "한 칸 아래로", disabled: at === -1 || at >= tabs.length - 1, onSelect: () => moveTab(id, at + 1) },
        ] satisfies MenuEntry[] : []),
        { kind: "separator", id: "sep-locate" },
        { kind: "item", id: "locate", label: "목록에서 위치 보기", onSelect: keepFocus(() => { if (!mobile) select(id, false); locate(id); }) },
        { kind: "item", id: "copy-id", label: "메모 ID 복사", onSelect: () => void copyReference(id) },
        { kind: "item", id: "add-bp", label: "블루프린트에 노드 추가", onSelect: () => { const it = items[id]; if (it?.kind === "note") addToBlueprint({ kind: "note", id: it.id, label: labelOf(it) }); } },
      ];
    }
    const item = target.id ? items[target.id] : undefined;
    if (!item) return [];
    if (target.kind === "move") {
      const folders: Array<{ folder: Folder; depth: number }> = [];
      const walk = (parentId: string | null, depth: number) => {
        for (const child of tree.map.get(parentId) ?? []) if (child.kind === "folder") { folders.push({ folder: child, depth }); walk(child.id, depth + 1); }
      };
      walk(null, 0);
      const to = (parentId: string | null) => () => { move(item.id, parentId); menuNext.current.focus = item.id; };
      return [
        { kind: "radio", id: "move-root", label: "최상위", checked: item.parentId === null, onSelect: to(null) },
        ...(folders.length ? [{ kind: "separator", id: "move-sep" } satisfies MenuEntry] : []),
        ...folders.map(({ folder, depth }): MenuEntry => ({
          kind: "radio", id: `move-${folder.id}`, label: `${" ".repeat(depth)}${folder.name}`, checked: item.parentId === folder.id,
          disabled: item.kind === "folder" && isWithin(items, folder.id, item.id), onSelect: to(folder.id),
        })),
      ];
    }
    const moveTo = () => { menuNext.current.then = { ...target, kind: "move" }; };
    const rename = keepFocus(() => {
      if (!mobile) { select(item.id); startRename(item.id); return; }
      closeGraph(true);
      closePanel();
      if (item.id === selected && item.kind === "note" && !isFileNote(item)) { focusField("title"); return; }
      requestAnimationFrame(() => startRename(item.id));
    });
    const siblings = tree.map.get(item.parentId) ?? [], at = siblings.findIndex((entry) => entry.id === item.id);
    const step = (by: number) => () => { place(item.id, item.parentId, at + by); menuNext.current.focus = item.id; };
    return [
      ...(mobile && item.kind === "folder" && item.id !== selected ? [{ kind: "item", id: "open", label: "폴더 내용 보기", onSelect: keepFocus(() => open(item.id)) }] satisfies MenuEntry[] : []),
      ...(item.kind === "folder" ? [
        { kind: "item", id: "note", label: "이 폴더에 새 메모", onSelect: keepFocus(() => newNote(item.id)) },
        { kind: "item", id: "folder", label: "이 폴더에 새 폴더", onSelect: keepFocus(() => newFolder(item.id)) },
        { kind: "item", id: "upload", label: "이 폴더에 파일 올리기…", disabled: status !== "ready", onSelect: () => pickUpload(item.id) },
        { kind: "separator", id: "sep-new" },
      ] satisfies MenuEntry[] : []),
      { kind: "item", id: "rename", label: item.kind === "folder" || isFileNote(item) ? "이름 바꾸기" : "제목 바꾸기", onSelect: rename },
      { kind: "item", id: "move", label: "다른 폴더로 이동…", onSelect: moveTo },
      // 끌어 옮기기(데스크톱)와 같은 일을 손가락으로 한다.
      ...(mobile ? [
        { kind: "item", id: "up", label: "한 칸 위로", disabled: at <= 0, onSelect: step(-1) }, { kind: "item", id: "down", label: "한 칸 아래로", disabled: at === -1 || at >= siblings.length - 1, onSelect: step(1) },
      ] satisfies MenuEntry[] : []),
      { kind: "separator", id: "sep-copy" },
      { kind: "item", id: "copy-id", label: item.kind === "folder" ? "폴더 ID 복사" : "메모 ID 복사", onSelect: () => void copyReference(item.id) },
      { kind: "item", id: "add-bp", label: "블루프린트에 노드 추가", onSelect: () => addToBlueprint({ kind: item.kind, id: item.id, label: labelOf(item) }) },
      { kind: "separator", id: "sep-del" },
      { kind: "item", id: "delete", label: "삭제", onSelect: () => { menuNext.current.focus = item.parentId ?? null; removeItem(item.id); } },
    ];
  }
  const entries = menu ? menuItems(menu) : [];
  // 오른쪽 패널의 「이동」은 메뉴를 거치지 않으므로 폴더 목록을 바로 연다.
  const actions = mobile && current ? menuItems({ kind: "item", id: current.id, left: 0, top: 0 }).map((entry) => (entry.kind === "item" && entry.id === "move" ? { ...entry, onSelect: () => openMenu("move", current.id, 0, 0) } : entry)) : [];

  const tools = <div className="notes-tools" role="group" aria-label="메모 도구">
      {!mobile && <>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="새 폴더" title="새 폴더" onClick={() => newFolder()}><FolderPlus aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="새 메모" title="새 메모" onClick={() => newNote()}><SquarePen aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" id="notes-upload" aria-label="파일 올리기" title="파일 올리기: 소스 코드·그림·PDF를 메모로 올립니다" disabled={status !== "ready"}
        onClick={() => pickUpload()}><FileUp aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="삭제" title="삭제" disabled={!current} onClick={() => removeItem(selected)}><Trash aria-hidden="true" /></Button>
      </>}
      <Button type="button" variant="ghost" size="icon-sm" id="notes-graph-toggle" className="notes-graph-toggle" aria-label="그래프 보기" aria-pressed={graphOpen && !graphLeaving}
        title={graphOpen ? "그래프 닫기: 편집기로 돌아갑니다" : "그래프 보기: 메모 사이의 연결을 지식 그래프로 봅니다"} onClick={toggleGraph}><Waypoints aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon-sm" id="notes-more" aria-label="내보내기·가져오기" title={mobile ? undefined : "내보내기·가져오기"} aria-haspopup="menu"
        aria-expanded={menu?.kind === "tools" && !menuLeaving} onClick={(event) => {
          // 창 오른쪽 끝의 단추라 메뉴(최소 폭 200px)의 오른쪽 끝을 단추에 맞춰 창 안쪽으로 연다.
          const rect = event.currentTarget.getBoundingClientRect();
          openMenu("tools", null, rect.right - 200, rect.bottom + 4);
        }}><Ellipsis aria-hidden="true" /></Button>
    </div>;

  return <Window id="notes" bodyClassName="notes-body" header={mobile ? null : <WindowTitleBar id="notes" icons={tools} />}>
    <ChatPictures menu={!mobile} />
    <AppAi app="notes" context={current && {
      label: (current.kind === "folder" ? "폴더 · " : "메모 · ") + labelOf(current),
      info: (current.kind === "folder" ? "선택한 폴더 ID " : "선택한 메모 ID ") + current.id,
    }} />
    <input ref={fileRef} id="notes-import-file" type="file" accept=".json,application/json" hidden onChange={importFile} />
    <input ref={uploadRef} id="notes-upload-file" type="file" multiple hidden onChange={uploadPicked} />
    {mobile && <NoteInfo items={items} current={current} entries={actions} graph={graphOpen} onOpen={(id) => { closeGraph(true); open(id); }} />}
    <SplitView name="notes" label="메모 목록" mobile={{ panel: "left", title: "메모" }} className="notes-layout" data-pane={pane} defaultWidth={256} minWidth={200} maxWidth={480} minMain={320} side={
      <aside className="notes-sidebar material-chrome" aria-label="메모 목록"
        onContextMenu={(event) => { if (event.defaultPrevented) return; event.preventDefault(); openMenu("root", null, event.clientX, event.clientY); }}>
        {!mobile && <div className="notes-search">
          <InputGroup>
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput id="notes-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="메모 검색" aria-label="메모 검색"
              onKeyDown={(event) => { if (event.key === "Escape" && query) { event.stopPropagation(); setQuery(""); } }} autoComplete="off" spellCheck={false} maxLength={200} />
            {query && <InputGroupAddon align="inline-end">
              <InputGroupButton size="icon-xs" aria-label="검색어 지우기" onClick={() => { setQuery(""); document.getElementById("notes-search")?.focus(); }}><X aria-hidden="true" /></InputGroupButton>
            </InputGroupAddon>}
          </InputGroup>
          {/* 목록 도구: 열린 메모의 자리를 펼쳐 보이기, 폴더를 모두 접기. */}
          <Button type="button" variant="ghost" size="icon-sm" className="notes-side-tool" aria-label="목록에서 위치 보기" disabled={!current}
            title="목록에서 위치 보기: 열린 메모가 든 폴더를 펼치고 그 행으로 갑니다" onClick={() => locate()}><Crosshair aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon-sm" className="notes-side-tool" aria-label="모두 접기" disabled={!Object.keys(expanded).length}
            title="모두 접기: 목록의 폴더를 모두 접습니다" onClick={collapseAll}><ListChevronsDownUp aria-hidden="true" /></Button>
        </div>}
        {mobile && tools}
        {mobile && <OpenNotes items={items} tabs={tabs} selected={selected} onOpen={(id) => { if (id === selected && !graphOpen) closePanel(); else { closeGraph(true); openTab(id); } }}
          onClose={(ids) => stay(() => closeTab(ids))} onMenu={(id, left, top) => openMenu("tab", id, left, top)} />}
        {!mobile && (query.trim()
          ? <SearchResults items={items} query={query} selected={selected} onOpen={open} />
          : <NotesTree items={items} map={tree.map} counts={tree.notes} expanded={expanded} selected={selected} onOpen={open}
              onMenu={(id, left, top) => openMenu("item", id, left, top)} onDelete={removeItem} onToggle={setExpanded}
              onFiles={(files, parentId, index) => void addFiles(files, parentId, index)} />)}
        <div className="notes-footer"><span>메모 {counts.notes}개{counts.folders ? ` · 폴더 ${counts.folders}개` : ""}</span><span className="notes-sync" data-sync={status === "ready" ? sync : status}>{status === "loading" ? "불러오는 중…" : status === "error" ? "서버 연결 대기"
          : sync === "saving" ? "저장 중…" : sync === "offline" ? "저장 대기 · 다시 시도 중" : sync === "rejected" ? "저장 실패" : "Relay DB에 저장됨"}</span></div>
      </aside>} main={
      <section className="notes-content" aria-label={graphOpen ? "메모 그래프" : isFileNote(current) ? (current.file.format === "text" ? "파일 편집" : "파일 보기") : current?.kind === "note" ? "메모 편집" : "폴더 내용"} data-arrive={arrive ? "" : undefined}>
        {mobile && !graphOpen && current && <MobilePath current={current} items={items} />}
        {mobile && !graphOpen && renaming && items[renaming] && <div className="m-note-rename"><RenameField key={renaming} item={items[renaming]} /></div>}
        {!mobile && !graphOpen && tabs.length > 0 && <NoteTabs items={items} tabs={tabs} selected={selected} onOpen={openTab} onClose={closeTab} onMove={moveTab}
          onMenu={(id, left, top) => openMenu("tab", id, left, top)} />}
        {graphOpen
          ? <NotesGraph items={items} selected={selected} leaving={graphLeaving} resume={graphReturn} onSelect={select} onBack={() => setPane("tree")}
              onOpen={(id, back) => { closeGraph(true); open(id); setGraphReturn(back ?? null); setArrive(true); }}
              onOpenSession={openSession} />
          : current?.kind === "note"
          ? <NoteEditor key={current.id} note={current} passage={passage} items={items} onBack={() => setPane("tree")} onGraph={toGraph} onOpen={open}
              onCopyId={() => void copyReference(current.id)} onMenu={(left, top) => openMenu("item", current.id, left, top)} />
          : mobile
          ? <MobileFolder id={selected} items={items} childrenHere={tree.map.get(selected) ?? []} counts={tree.notes} scroll={scroll.current}
              query={query} loading={status !== "ready"} onOpen={open} onGraph={toGraph} onBack={() => setPane("tree")}
              onMenu={(id, x, y) => openMenu(id ? "item" : "root", id, x, y)}
              onNewNote={() => newNote(selected)} onNewFolder={() => newFolder(selected)} onUpload={() => pickUpload(selected)} />
          : <FolderView folder={current?.kind === "folder" ? current : null} items={items} map={tree.map} counts={tree.notes} onOpen={open} onBack={() => setPane("tree")} onGraph={toGraph}
              onCopyId={(id) => void copyReference(id)} onMenu={(id, left, top) => openMenu("item", id, left, top)}
              onNewNote={(id) => newNote(id)} onNewFolder={(id) => newFolder(id)} onUpload={(id) => pickUpload(id)} onImport={() => fileRef.current?.click()}
              empty={counts.notes + counts.folders === 0} loading={status !== "ready"} />}
        <SyncStatus status={status} sync={sync} />
      </section>} />
    <Floating>{trash ? <div className="notes-undo material-toast" role="status">
      <span>{trash.kind === "folder" ? `‘${trash.label}’ 폴더${trash.notes ? `와 메모 ${trash.notes}개` : ""}를 삭제했습니다.` : `‘${trash.label}’ 메모를 삭제했습니다.`}</span>
      <Button type="button" size="xs" variant="secondary" onClick={() => { undoRemove(); requestAnimationFrame(() => focusRow(useNotes.getState().selected)); }}>실행 취소</Button>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="안내 닫기" onClick={dismissTrash}><X aria-hidden="true" /></Button>
    </div> : notice && <div className="notes-undo material-toast" role={notice.tone === "error" ? "alert" : "status"} data-tone={notice.tone}>
      {notice.tone === "error" && <TriangleAlert aria-hidden="true" />}
      <span>{notice.text}</span>
      {notice.tone !== "progress" && <Button type="button" variant="ghost" size="icon-xs" aria-label="안내 닫기" onClick={() => setNotice(null)}><X aria-hidden="true" /></Button>}
    </div>}</Floating>
    {menu && entries.length > 0 && <DesktopMenu items={entries} position={{ left: menu.left, top: menuTop(menu.top, entries) }} leaving={menuLeaving}
      onClose={closeMenu} onExited={menuExited} className={menu.kind === "move" ? "notes-move-menu" : undefined} />}
  </Window>;
}

const TAB_DRAG = "application/x-relay-note-tab";

/** 내용 위의 탭 줄. 열어 둔 메모를 왼쪽부터 보이고, 누르면 그 메모로, ×·가운데 단추로 닫으며, 끌어서 순서를 바꾼다.
 *  키보드는 ←→·Home·End로 탭 사이를 옮기고 Enter·Space로 열며 Delete로 닫는다. 우클릭은 탭 메뉴(다른 탭 닫기 등)다. */
function NoteTabs({ items, tabs, selected, onOpen, onClose, onMove, onMenu }: {
  items: Items; tabs: string[]; selected: string | null; onOpen: (id: string) => void; onClose: (ids: string[]) => void;
  onMove: (id: string, index: number) => void; onMenu: (id: string, left: number, top: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  // 끌어 놓을 자리: 이 번호의 탭 앞(tabs.length면 맨 끝).
  const [dropAt, setDropAt] = useState<number | null>(null);
  const shown = tabs.filter((id) => items[id]?.kind === "note");
  const focusable = selected && shown.includes(selected) ? selected : shown[0];

  /** 넘친 쪽 가장자리만 흐리게 해 더 굴릴 탭이 있음을 보인다. */
  function edges() {
    const list = listRef.current;
    if (!list) return;
    list.toggleAttribute("data-more-left", list.scrollLeft > 1);
    list.toggleAttribute("data-more-right", list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
  }
  // 보는 탭이 줄 밖에 있으면 탭 줄만 굴려 보이게 한다.
  useLayoutEffect(() => {
    const list = listRef.current;
    const tab = selected ? document.getElementById(tabId(selected))?.parentElement : null;
    if (list && tab && list.contains(tab)) {
      const box = list.getBoundingClientRect(), rect = tab.getBoundingClientRect();
      if (rect.left < box.left) list.scrollLeft -= box.left - rect.left + 12;
      else if (rect.right > box.right) list.scrollLeft += rect.right - box.right + 12;
    }
    edges();
  }, [selected, shown.length]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(edges);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (at === -1) return;
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); buttons[(next + buttons.length) % buttons.length]?.focus(); return; }
    if (event.key === "Delete") { event.preventDefault(); onClose([shown[at]!]); }
  }
  /** 끌고 있는 탭을 놓을 자리: 탭의 왼쪽 반이면 그 앞, 오른쪽 반이면 그 뒤. */
  function placeOver(event: DragEvent<HTMLElement>, index: number) {
    if (!dragging || !event.dataTransfer.types.includes(TAB_DRAG)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const at = event.clientX < rect.left + rect.width / 2 ? index : index + 1;
    setDropAt((now) => (now === at ? now : at));
  }
  function drop(event: DragEvent<HTMLElement>) {
    if (!dragging || dropAt === null) return;
    event.preventDefault();
    const from = shown.indexOf(dragging);
    onMove(dragging, dropAt > from ? dropAt - 1 : dropAt);
    setDragging(null); setDropAt(null);
  }

  return <div className="notes-tabbar"><div ref={listRef} className="notes-tabs" role="tablist" aria-label="열어 둔 메모" onKeyDown={onKeyDown} onScroll={edges}
    onDragOver={(event) => placeOver(event, shown.length - 1)} onDrop={drop}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null); }}>
    {shown.map((id, index) => {
      const note = items[id] as Note;
      const label = labelOf(note);
      const active = id === selected;
      const path = [...pathOf(items, note.parentId).map((folder) => folder.name), label].join(" › ");
      return <div key={id} className="notes-tab" data-active={active ? "" : undefined} data-dragging={dragging === id ? "" : undefined}
        data-drop={dropAt === index ? "before" : dropAt === index + 1 && index === shown.length - 1 ? "after" : undefined} data-tooltip={path} draggable
        onDragStart={(event) => { event.dataTransfer.setData(TAB_DRAG, id); event.dataTransfer.setData("text/plain", label); event.dataTransfer.effectAllowed = "move"; setDragging(id); }}
        onDragEnd={() => { setDragging(null); setDropAt(null); }} onDragOver={(event) => placeOver(event, index)} onDrop={drop}
        // 가운데 단추로 닫는다(누르는 순간의 자동 스크롤은 막는다).
        onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
        onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose([id]); } }}
        onContextMenu={(event) => { event.preventDefault(); onMenu(id, event.clientX, event.clientY); }}>
        <button type="button" role="tab" id={tabId(id)} className="notes-tab-open" aria-selected={active} tabIndex={id === focusable ? 0 : -1}
          onClick={() => onOpen(id)}><span className="notes-tab-label">{label}</span></button>
        <button type="button" className="notes-tab-close" aria-label={`‘${label}’ 탭 닫기`} data-tooltip="탭 닫기" tabIndex={-1}
          onClick={() => onClose([id])}><X aria-hidden="true" /></button>
      </div>;
    })}
  </div></div>;
}

/** 불러오기·저장이 막힌 상태. 내용 아래쪽 띠로 보여 쓰는 자리를 가리지 않고, 왼쪽 목록 아래 상태 줄과 같은 높이에 놓인다. */
function SyncStatus({ status, sync }: { status: NotesStatus; sync: NotesSync }) {
  const text = status === "error" ? "메모를 불러오지 못했습니다. Relay 서버에 다시 연결하는 중입니다."
    : status !== "ready" ? null
    : sync === "offline" ? "서버에 저장하지 못했습니다. 변경은 이 브라우저에 남겨 두었다가 연결되면 다시 저장합니다."
    : sync === "rejected" ? "서버가 마지막 변경을 받지 않았습니다. 다시 고치면 다시 저장을 시도합니다." : null;
  if (!text) return null;
  return <div className="notes-status" role="alert" data-tooltip={text}><TriangleAlert aria-hidden="true" /><span>{text}</span></div>;
}

/** 끌어 놓을 자리. zone은 행의 위쪽(before)·아래쪽(after) 가장자리 또는 폴더 가운데(inside)이고, parentId·index가 실제로 들어갈 곳이다. */
type DropAt = { row: string | null; zone: "before" | "after" | "inside"; parentId: string | null; index: number; depth: number };

/** 폴더와 메모의 트리. 끌어서 순서를 바꾸거나 폴더로 옮기고, 화살표·Alt+화살표(순서)·F2·Delete·메뉴 키로 다룬다.
 *  바깥에서 끌어 온 파일(글·소스 코드·그림·PDF)은 같은 자리 표시로 놓을 곳을 보이고, 놓으면 그 자리에 파일마다 메모로 만든다(onFiles).
 *  탐색기에서 복사한 파일을 트리에서 붙여 넣으면 초점 둔 폴더의 맨 위(메모면 그 메모 다음)에 같은 방식으로 만든다. */
function NotesTree({ items, map, counts, expanded, selected, onOpen, onMenu, onDelete, onToggle, onFiles }: {
  items: Items; map: Map<string | null, Item[]>; counts: Map<string, number>; expanded: Record<string, true>; selected: string | null;
  onOpen: (id: string) => void; onMenu: (id: string, left: number, top: number) => void; onDelete: (id: string) => void; onToggle: (id: string, open: boolean) => void;
  onFiles: (files: File[], parentId: string | null, index: number) => void;
}) {
  const renaming = useNotes((state) => state.renaming);
  const { select, startRename, place } = useNotes.getState();
  const rows = useMemo(() => visibleRows(items, expanded, map), [items, expanded, map]);
  const treeRef = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropAt | null>(null);
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  // 고른 항목이 접힌 폴더 안에 있으면 보이는 가장 가까운 조상이 초점을 받는다.
  const visible = new Set(rows.map((row) => row.item.id));
  let tabbable: string | null = selected;
  while (tabbable && !visible.has(tabbable)) tabbable = items[tabbable]?.parentId ?? null;
  tabbable ??= rows[0]?.item.id ?? null;

  // 키보드로 고른 항목을 따라 초점을 옮긴다(클릭은 브라우저가 옮긴다).
  useEffect(() => {
    if (!selected || !treeRef.current?.contains(document.activeElement) || document.activeElement?.tagName === "INPUT") return;
    document.getElementById(rowId(selected))?.focus();
  }, [selected]);

  /** 끌고 있는 항목(files면 바깥 파일)을 놓을 자리. 행의 위·아래 4분의 1(메모는 반)은 그 사이에 끼우고, 폴더 가운데는 그 폴더 맨 위로 넣는다. 놓을 수 없으면 null. */
  function dropAt(event: DragEvent, row: Row | null, files = false): DropAt | null {
    const item = files ? null : dragging ? items[dragging] : undefined;
    if (item === undefined) return null;
    const siblingsOf = (parentId: string | null) => (map.get(parentId) ?? []).filter((entry) => entry.id !== item?.id);
    let at: DropAt;
    if (!row) at = { row: null, zone: "after", parentId: null, index: siblingsOf(null).length, depth: 0 };
    else {
      if (row.item.id === item?.id) return null;
      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
      const y = (event.clientY - rect.top) / Math.max(1, rect.height);
      const folder = row.item.kind === "folder";
      const zone = folder ? (y < 0.25 ? "before" : y > 0.75 ? "after" : "inside") : (y < 0.5 ? "before" : "after");
      const index = siblingsOf(row.item.parentId).findIndex((entry) => entry.id === row.item.id);
      if (zone === "inside" || (zone === "after" && folder && row.hasChildren && expanded[row.item.id])) {
        // 폴더 가운데, 또는 펼친 폴더 바로 아래 선은 그 폴더의 맨 위다.
        at = { row: row.item.id, zone, parentId: row.item.id, index: 0, depth: row.depth + 1 };
      } else at = { row: row.item.id, zone, parentId: row.item.parentId, index: zone === "before" ? index : index + 1, depth: row.depth };
    }
    if (item?.kind === "folder" && at.parentId !== null && isWithin(items, at.parentId, item.id)) return null;
    return at;
  }
  function clearHover() { if (hover.current) clearTimeout(hover.current.timer); hover.current = null; }
  function onDragOver(event: DragEvent, row: Row | null) {
    const files = !dragging && isFileDrag(event.dataTransfer);
    if (!files && (!dragging || !event.dataTransfer.types.includes(DRAG_TYPE))) return;
    event.stopPropagation();
    // 끄는 동안에는 파일 이름을 볼 수 없으므로 어떤 파일이든 놓을 자리를 보이고, 올릴 수 없는 형식은 놓은 뒤에 알린다.
    const at = dropAt(event, row, files);
    if (!at) { if (files) event.preventDefault(); setDrop(null); event.dataTransfer.dropEffect = "none"; return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = files ? "copy" : "move";
    setDrop((now) => (now && now.row === at.row && now.zone === at.zone && now.parentId === at.parentId && now.index === at.index ? now : at));
    // 닫힌 폴더 가운데에 잠시 머무르면 펼친다.
    const folder = at.zone === "inside" && row?.hasChildren && !expanded[row.item.id] ? row.item.id : null;
    if (hover.current?.id === folder) return;
    clearHover();
    if (folder) hover.current = { id: folder, timer: setTimeout(() => onToggle(folder, true), 650) };
  }
  function onDrop(event: DragEvent, row: Row | null) {
    event.preventDefault();
    event.stopPropagation();
    if (!dragging && isFileDrag(event.dataTransfer)) {
      const at = dropAt(event, row, true);
      const files = Array.from(event.dataTransfer.files);
      endDrag();
      if (at && files.length) onFiles(files, at.parentId, at.index);
      return;
    }
    const at = dropAt(event, row);
    if (dragging && at) { place(dragging, at.parentId, at.index); requestAnimationFrame(() => focusRow(dragging)); }
    endDrag();
  }
  function endDrag() { clearHover(); setDragging(null); setDrop(null); }

  /** 붙여 넣은 파일을 넣을 자리: 초점 둔 행(없으면 고른 항목)이 폴더면 그 폴더 맨 위, 메모면 그 메모 바로 다음, 아무것도 없으면 최상위 맨 위. */
  function onPaste(event: ClipboardEvent<HTMLElement>) {
    if ((event.target as HTMLElement).tagName === "INPUT") return;
    const files = Array.from(event.clipboardData.files);
    if (!files.length) return;
    event.preventDefault();
    const id = (event.target as HTMLElement).closest<HTMLElement>("[role=treeitem]")?.dataset.id ?? selected;
    const item = id ? items[id] : undefined;
    if (!item) onFiles(files, null, 0);
    else if (item.kind === "folder") onFiles(files, item.id, 0);
    else onFiles(files, item.parentId, (map.get(item.parentId) ?? []).findIndex((entry) => entry.id === item.id) + 1);
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if ((event.target as HTMLElement).tagName === "INPUT" || event.ctrlKey || event.metaKey) return;
    // 초점이 있는 행을 기준으로 움직인다(클릭 없이 초점만 옮겨 온 경우 포함).
    const focused = (event.target as HTMLElement).closest<HTMLElement>("[role=treeitem]")?.dataset.id ?? tabbable;
    const index = rows.findIndex((row) => row.item.id === focused);
    const row = rows[index];
    const go = (next: Row | undefined) => { event.preventDefault(); if (next) { select(next.item.id); requestAnimationFrame(() => focusRow(next.item.id)); } };
    // Alt+↑/↓: 같은 폴더 안에서 한 칸 위·아래로 옮긴다.
    if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown") && row) {
      event.preventDefault();
      const target = row.index + (event.key === "ArrowUp" ? -1 : 1);
      if (target < 0 || target >= row.size) return;
      select(row.item.id);
      place(row.item.id, row.item.parentId, target);
      requestAnimationFrame(() => focusRow(row.item.id));
      return;
    }
    if (event.altKey) return;
    switch (event.key) {
      case "ArrowDown": return go(rows[index + 1]);
      case "ArrowUp": return go(rows[Math.max(0, index - 1)]);
      case "Home": return go(rows[0]);
      case "End": return go(rows[rows.length - 1]);
      case "ArrowRight":
        if (row?.item.kind !== "folder") return;
        event.preventDefault();
        if (!expanded[row.item.id] && row.hasChildren) onToggle(row.item.id, true);
        else if (row.hasChildren) go(rows[index + 1]);
        return;
      case "ArrowLeft":
        event.preventDefault();
        if (row?.item.kind === "folder" && expanded[row.item.id]) onToggle(row.item.id, false);
        else if (row?.item.parentId) go(rows.find((entry) => entry.item.id === row.item.parentId));
        return;
      case "Enter":
        if (!row) return;
        event.preventDefault();
        if (row.item.kind === "folder") onToggle(row.item.id, !expanded[row.item.id]);
        else { onOpen(row.item.id); focusField("body"); }
        return;
      case "F2":
        if (!row) return;
        event.preventDefault();
        select(row.item.id); startRename(row.item.id);
        return;
      case "Delete":
        if (!row) return;
        event.preventDefault();
        onDelete(row.item.id);
        requestAnimationFrame(() => focusRow(useNotes.getState().selected));
        return;
      case "ContextMenu":
        if (!row) return;
        event.preventDefault();
        openRowMenu(row.item.id);
        return;
      default:
        if (event.key === "F10" && event.shiftKey && row) { event.preventDefault(); openRowMenu(row.item.id); }
    }
  }
  function openRowMenu(id: string) {
    const rect = document.getElementById(rowId(id))?.getBoundingClientRect();
    if (rect) onMenu(id, rect.left + 24, rect.bottom + 4);
  }

  if (!rows.length) return <div className="notes-tree-empty" data-drop-root={drop ? "" : undefined} tabIndex={0} aria-label="메모 목록 (비어 있음)" onPaste={onPaste}
    onDragOver={(event) => {
      if (!isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDrop((now) => now ?? { row: null, zone: "after", parentId: null, index: 0, depth: 0 });
    }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null); }}
    onDrop={(event) => {
      if (!isFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      setDrop(null);
      onFiles(Array.from(event.dataTransfer.files), null, 0);
    }}>폴더나 메모가 없습니다.<br />위의 단추로 만들거나 파일을 끌어다 놓거나 붙여 넣으세요.</div>;
  return <ul ref={treeRef} role="tree" aria-label="메모 폴더" className="notes-tree" onKeyDown={onKeyDown} onPaste={onPaste}
    data-drop-root={drop?.row === null ? "" : undefined}
    onDragOver={(event) => onDragOver(event, null)} onDrop={(event) => onDrop(event, null)}
    onDragLeave={(event) => { if (!treeRef.current?.contains(event.relatedTarget as Node | null)) { setDrop(null); clearHover(); } }}>
    {rows.map((row) => {
      const { item, depth, hasChildren } = row;
      const open = item.kind === "folder" && Boolean(expanded[item.id]);
      const Icon = item.kind === "note" ? noteIcon(item) : FileText;
      return <li key={item.id} id={rowId(item.id)} role="treeitem" className="tree-item" data-id={item.id} data-kind={item.kind} data-format={item.kind === "note" ? item.file?.format : undefined} aria-label={labelOf(item)}
        aria-level={depth + 1} aria-setsize={row.size} aria-posinset={row.index + 1}
        aria-selected={item.id === selected} aria-expanded={item.kind === "folder" && hasChildren ? open : undefined}
        tabIndex={item.id === tabbable ? 0 : -1} draggable={renaming !== item.id}
        data-dragging={dragging === item.id ? "" : undefined} data-drop={drop?.row === item.id && drop.zone === "inside" ? "" : undefined}
        data-drop-line={drop?.row === item.id && drop.zone !== "inside" ? drop.zone : undefined}
        onClick={(event) => {
          if (renaming === item.id) return;
          // 폴더는 고르면서 펼치고, 이미 고른 폴더를 다시 누르면 접는다. 더블클릭(이름 바꾸기)의 둘째 클릭은 접지 않는다.
          if (item.kind === "folder" && hasChildren && event.detail < 2) onToggle(item.id, item.id === selected ? !open : true);
          onOpen(item.id);
        }}
        onDoubleClick={(event) => { if (renaming !== item.id) { event.preventDefault(); startRename(item.id); } }}
        onContextMenu={(event: ReactMouseEvent) => { event.preventDefault(); select(item.id); onMenu(item.id, event.clientX, event.clientY); }}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, item.id);
          event.dataTransfer.setData("text/plain", labelOf(item));
          event.dataTransfer.effectAllowed = "move";
          setDragging(item.id);
        }}
        onDragEnd={endDrag} onDragOver={(event) => onDragOver(event, row)} onDrop={(event) => onDrop(event, row)}
        style={{ "--depth": depth, ...(drop?.row === item.id ? { "--drop-depth": drop.depth } : {}) } as CSSProperties}>
        <div className="tree-row">
          <span className="tree-chevron" aria-hidden="true" data-hidden={item.kind === "folder" && hasChildren ? undefined : ""}
            onClick={(event) => { event.stopPropagation(); if (hasChildren) onToggle(item.id, !open); }}><ChevronRight /></span>
          {item.kind === "folder" ? (open ? <FolderOpen className="tree-icon" aria-hidden="true" /> : <FolderIcon className="tree-icon" aria-hidden="true" />)
            : <Icon className="tree-icon" aria-hidden="true" />}
          {renaming === item.id ? <RenameField item={item} /> : <span className="tree-label">{labelOf(item)}</span>}
          {item.kind === "folder" && renaming !== item.id && <span className="tree-count" aria-hidden="true">{counts.get(item.id) || ""}</span>}
          {renaming !== item.id && <span className="tree-more" aria-hidden="true" data-tooltip="더 보기"
            onClick={(event) => { event.stopPropagation(); select(item.id); const rect = event.currentTarget.getBoundingClientRect(); onMenu(item.id, rect.left, rect.bottom + 4); }}><Ellipsis /></span>}
        </div>
      </li>;
    })}
  </ul>;
}

/** 트리 안에서 이름을 고치는 입력. Enter·바깥 클릭은 저장, Esc는 취소. */
function RenameField({ item }: { item: Item }) {
  const { rename, startRename } = useNotes.getState();
  const done = useRef(false);
  const initial = item.kind === "folder" ? item.name : item.title;
  const finish = (value: string | null, refocus: boolean) => {
    if (done.current) return;
    done.current = true;
    if (value === null) startRename(null); else rename(item.id, value);
    if (refocus) requestAnimationFrame(() => focusRow(item.id));
  };
  return <input className="tree-rename" defaultValue={initial} placeholder={item.kind === "note" ? labelOf(item) : undefined}
    aria-label={item.kind === "folder" ? "폴더 이름" : item.file ? "파일 이름" : "메모 제목"} maxLength={200} autoFocus spellCheck={false}
    onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") { event.preventDefault(); finish(event.currentTarget.value, true); }
      else if (event.key === "Escape") { event.preventDefault(); finish(null, true); }
    }}
    onBlur={(event) => finish(event.currentTarget.value, false)} />;
}

function Excerpt({ text, terms }: { text: string; terms: string[] }) {
  const lower = text.toLocaleLowerCase("ko-KR");
  const term = terms.find((word) => word && lower.includes(word.toLocaleLowerCase("ko-KR")));
  const at = term ? lower.indexOf(term.toLocaleLowerCase("ko-KR")) : -1;
  return <span className="notes-result-snippet">{term
    ? <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>
    : text}</span>;
}

function SearchResults({ items, query, selected, onOpen }: { items: Items; query: string; selected: string | null; onOpen: (id: string, passage?: NotePassage) => void }) {
  const mobile = useMobileApp() !== null;
  const direct = useMemo(() => search(items, query).map((item) => ({ item, match: item.kind === "note" ? bodyExcerpt(item.body, query) : undefined })), [items, query]);
  // 글자가 그대로 든 메모는 바로 보이고, 낱말 순위와 뜻으로 찾은 다른 메모는 입력이 멎으면 서버에 물어 그 아래에 보탠다.
  const { result: response, loading } = useNoteSearch(query);
  const result = response?.query === query.trim().replace(/\s+/g, " ") ? response : null;
  const found = useMemo(() => new Set(direct.map(({ item }) => item.id)), [direct]);
  const results = useMemo(() => {
    if (!result) return direct;
    const rank = new Map(result.items.map((item, at) => [item.noteId, at]));
    // 폴더는 맨 앞에 남기고, 서버가 매긴 순위가 없는 메모끼리는 원래 순서(최근순)를 지킨다.
    const order = (item: Item) => item.kind === "folder" ? -1 : rank.get(item.id) ?? rank.size;
    return [...direct].sort((a, b) => order(a.item) - order(b.item));
  }, [direct, result]);
  const related = (result?.items ?? []).filter((item) => !found.has(item.noteId) && items[item.noteId]?.kind === "note").slice(0, 20);
  const heading = result?.searchMode === "hybrid" || result?.searchMode === "semantic" ? "뜻이 가까운 메모" : "관련 메모";
  // 두 목록이 함께 있으면 그 사이 경계를 위아래로 끌어 아래 칸의 높이를 바꾼다. 끌기 전(null)에는 아래 칸이 내용만큼만 차지한다.
  const split = results.length > 0 && related.length > 0;
  const [height, setHeight] = useState<number | null>(() => savedSize(RELATED_SIZE) ?? null);
  const list = useRef<HTMLUListElement>(null), pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [query]);
  // 같은 검색어에 대해 서버 순위가 도착하면 화면에 보이는 행만 새 자리로 옮긴다.
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const before = positions.current, next = new Map<string, number>();
    positions.current = next;
    const root = list.current;
    if (!root || reduced() || root.scrollTop) return;
    for (const row of Array.from(root.querySelectorAll("li"))) {
      if (row.offsetTop - root.offsetTop > root.scrollTop + root.clientHeight) break;
      const id = row.dataset.id!;
      const y = row.offsetTop;
      next.set(id, y);
      const previous = before.get(id);
      if (result && previous !== undefined && previous !== y) row.animate([{ transform: `translateY(${previous - y}px)` }, { transform: "none" }], { duration: 180, easing: "ease-out" });
    }
  }, [results, result]);
  return <>
    <span className="sr-only" role="status">{loading ? "관련 메모를 찾고 있습니다." : `일치 ${results.length}개, 관련 메모 ${related.length}개`}</span>
    {results.length > 0
      ? <ul ref={list} className="notes-results" aria-label="검색 결과" style={split ? { minHeight: RESULTS_MIN } : undefined}>
        {results.map(({ item, match }) => {
          const path = pathOf(items, item.parentId).map((folder) => folder.name).join(" › ");
          return <li key={item.id} data-id={item.id}>
            <button type="button" className="notes-result" aria-current={item.id === selected || undefined}
              onClick={() => onOpen(item.id, match)}>
              {item.kind === "folder" ? <FolderIcon className="tree-icon" data-kind="folder" aria-hidden="true" /> : (() => { const Icon = noteIcon(item); return <Icon className="tree-icon" aria-hidden="true" />; })()}
              <span className="notes-result-text"><span className="tree-label">{labelOf(item)}</span>{!mobile && <span className="notes-result-path">{path || "최상위"}</span>}
                {match && <Excerpt text={match.snippet} terms={[match.text]} />}</span>
            </button>
            {mobile && <button type="button" className="m-found-path" onClick={() => {
              if (selected === item.parentId) setNoteQuery(""); else useNotes.getState().select(item.parentId);
            }}><FolderIcon />{path || "메모 홈"}</button>}
          </li>;
        })}
      </ul>
      : !related.length && !loading && <div className="notes-tree-empty" role="status">‘{query.trim()}’와 일치하는 메모가 없습니다.</div>}
    {split && <RelatedHandle label={heading} list={list} pane={pane} height={height} onResize={setHeight} />}
    {related.length > 0 && <section ref={pane} id={RELATED_ID} className="notes-related" aria-label="관련 메모" data-fill={split ? undefined : ""}
      style={split ? { minHeight: RELATED_MIN, ...(height !== null ? { height } : related.length > 6 || mobile ? { maxHeight: "55%" } : {}) } : undefined}>
      <h3><Sparkles aria-hidden="true" />{heading}</h3>
      <ul className="notes-results">
        {related.map((item) => <li key={item.noteId}>
          <button type="button" className="notes-result" data-related="" aria-current={item.noteId === selected || undefined} onClick={() => {
            const note = items[item.noteId];
            if (note?.kind === "note") onOpen(item.noteId, matchedPassage(note.body, item.matches[0]));
          }}>
            <FileText className="tree-icon" aria-hidden="true" />
            <span className="notes-result-text">
              <span className="tree-label">{item.title}</span>
              <span className="notes-result-path">{item.path || "최상위"}{item.matches[0]?.headingPath ? ` · ${item.matches[0].headingPath.split(" > ").pop()}` : ""}{item.weak ? " · 관련이 낮을 수 있음" : ""}</span>
              {item.matches[0]?.snippet && <Excerpt text={item.matches[0].snippet} terms={[query.trim(), ...item.terms]} />}
            </span>
          </button>
        </li>)}
      </ul>
    </section>}
    {result?.searchMode === "lexical_fallback" && result.fallbackReason !== "no_index" && <p className="notes-related-note" role="status">{FALLBACK_TEXT[result.fallbackReason ?? ""] ?? "낱말로만 찾았습니다."}</p>}
  </>;
}

/** 검색 결과(위)와 「뜻이 가까운 메모」(아래) 사이의 경계. 위아래로 끌어 아래 칸의 높이를 바꾼다(가로 경계 SplitView와 같은 모양, 같은 곳에 기억).
 *  끌기 전에는 아래 칸이 내용만큼만 차지하고, 끈 뒤에는 정한 높이를 지킨다. 두 번 누르거나 Enter를 누르면 다시 내용에 맞춘다.
 *  위 목록은 RESULTS_MIN, 아래 칸은 RELATED_MIN 아래로 줄지 않는다. 창이 작아져 정한 높이가 들어가지 않으면 CSS(flex)가 줄여 보이고 기억한 값은 그대로 둔다. */
function RelatedHandle({ label, list, pane, height, onResize }: {
  label: string; list: RefObject<HTMLUListElement | null>; pane: RefObject<HTMLElement | null>; height: number | null; onResize: (height: number | null) => void;
}) {
  const [shown, setShown] = useState({ now: RELATED_MIN, max: RELATED_MIN });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ y: number; height: number; max: number; last: number | null } | null>(null);
  /** 지금 보이는 높이와, 위 목록이 RESULTS_MIN을 지키는 한에서 가장 큰 높이. */
  const measure = () => {
    const now = pane.current?.offsetHeight ?? RELATED_MIN;
    return { now, max: Math.max(RELATED_MIN, now + (list.current?.offsetHeight ?? RESULTS_MIN) - RESULTS_MIN) };
  };
  const within = (value: number, max: number) => Math.round(Math.min(max, Math.max(RELATED_MIN, value)));
  const fit = () => { onResize(null); saveSize(RELATED_SIZE, null); };
  // 보조 기술에 알릴 값(지금 높이·가장 큰 높이)은 두 목록의 크기가 바뀔 때마다 다시 잰다.
  useLayoutEffect(() => {
    const update = () => { const next = measure(); setShown((before) => (before.now === next.now && before.max === next.max ? before : next)); };
    const observer = new ResizeObserver(update);
    for (const element of [pane.current, list.current]) if (element) observer.observe(element);
    update();
    return () => observer.disconnect();
  }, []);
  const end = () => {
    const from = drag.current;
    if (!from) return;
    drag.current = null;
    setDragging(false);
    if (from.last !== null) saveSize(RELATED_SIZE, from.last);
  };
  return <div className="notes-related-handle" role="separator" tabIndex={0} aria-orientation="horizontal" aria-controls={RELATED_ID} aria-label={`${label} 높이 조절`}
    aria-valuemin={RELATED_MIN} aria-valuemax={shown.max} aria-valuenow={shown.now} aria-valuetext={height === null ? "내용에 맞춤" : `${shown.now}px`}
    data-tooltip="끌어서 높이 조절 · 두 번 눌러 내용에 맞춤" data-dragging={dragging ? "" : undefined}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      const { now, max } = measure();
      drag.current = { y: event.clientY, height: now, max, last: null };
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }}
    onPointerMove={(event) => {
      const from = drag.current;
      if (!from) return;
      const moved = from.y - event.clientY;
      // 눌렀다 떼기만 한 것(두 번 누르기 포함)은 높이를 정하지 않는다.
      if (from.last === null && Math.abs(moved) < 2) return;
      from.last = within(from.height + moved, from.max);
      onResize(from.last);
    }}
    onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onDoubleClick={fit}
    onKeyDown={(event) => {
      const { now, max } = measure();
      const next = event.key === "ArrowUp" ? now + RELATED_STEP : event.key === "ArrowDown" ? now - RELATED_STEP : event.key === "Home" ? RELATED_MIN : event.key === "End" ? max : null;
      if (next === null && event.key !== "Enter") return;
      event.preventDefault(); event.stopPropagation();
      if (next === null) { fit(); return; }
      const value = within(next, max);
      onResize(value); saveSize(RELATED_SIZE, value);
    }} />;
}

/** 위치(폴더 경로) 표시. 누르면 그 폴더로 간다. */
function Crumbs({ items, parentId, onOpen, current }: { items: Items; parentId: string | null; onOpen: (id: string) => void; current?: string }) {
  const path = pathOf(items, parentId);
  return <nav className="notes-crumbs" aria-label="위치">
    <button type="button" onClick={() => useNotes.getState().select(null)}>모든 메모</button>
    {path.map((folder) => <span key={folder.id} className="notes-crumb"><ChevronRight aria-hidden="true" /><button type="button" onClick={() => onOpen(folder.id)}>{folder.name}</button></span>)}
    {current && <span className="notes-crumb"><ChevronRight aria-hidden="true" /><span aria-current="page">{current}</span></span>}
  </nav>;
}

/** 내용 막대 오른쪽 끝의 「ID 복사」. AI 에이전트에 이 메모·폴더를 ID 하나로 넘긴다. */
function CopyIdButton({ kind, onCopy }: { kind: Item["kind"]; onCopy: () => void }) {
  const label = kind === "folder" ? "폴더 ID 복사" : "메모 ID 복사";
  return <Button type="button" variant="ghost" size="xs" className="notes-copy-id" aria-label={label}
    title={`${label}: AI 에이전트에 붙여 넣어 이 ${kind === "folder" ? "폴더" : "메모"}를 참조하게 합니다`} onClick={onCopy}>
    <Copy aria-hidden="true" /><span>ID 복사</span>
  </Button>;
}
/** 내용 막대를 우클릭하면 트리의 항목 메뉴(ID 복사 포함)를 그 자리에 연다. 단추·경로 위에서는 브라우저 메뉴를 두지 않는다. */
const barMenu = (open: (left: number, top: number) => void) => (event: ReactMouseEvent) => { event.preventDefault(); open(event.clientX, event.clientY); };

/** 내용 막대 왼쪽의 뒤로 가기. 그래프에서 열었으면 그 그래프로(모든 너비), 아니면 좁은 창에서 목록으로 돌아간다. */
function BackButton({ onBack, onGraph }: { onBack: () => void; onGraph?: () => void }) {
  return onGraph
    ? <Button type="button" variant="ghost" size="xs" className="notes-back notes-back-graph" title="그래프로 돌아가기: 이 메모를 열기 직전의 그래프로 돌아갑니다" onClick={onGraph}>
        <ChevronLeft aria-hidden="true" />그래프
      </Button>
    : <Button type="button" variant="ghost" size="xs" className="notes-back" onClick={onBack}><ChevronLeft aria-hidden="true" />목록</Button>;
}

interface NoteEditorProps { note: Note; passage?: NotePassage; items: Items; onBack: () => void; onGraph?: () => void; onOpen: (id: string) => void; onCopyId: () => void; onMenu: (left: number, top: number) => void }
function NoteEditor(props: NoteEditorProps) { return useMobileApp() ? <MobileNoteEditor {...props} /> : <DesktopNoteEditor {...props} />; }

/** 모바일의 메모: 유형·제목·수정일이 본문과 함께 구르고, 서식 도구는 고치는 동안에만 아래에 나온다. */
function MobileNoteEditor({ note, passage, onBack, onGraph }: NoteEditorProps) {
  const editing = useEditing();
  const sketch = useRef<() => void>(null);
  return <div className="note-editor" data-editing={editing ? "" : undefined}>
    {onGraph && <div className="notes-content-bar"><BackButton onBack={onBack} onGraph={onGraph} /></div>}
    {isFileNote(note) ? <NoteFileView note={note} passage={passage} />
      : <NoteDocument note={note} passage={passage} sketchRef={sketch} lead={<NoteKind note={note} />} under={<NoteWhere note={note} />}
          tools={(tools) => <NoteView tools={{ ...tools, find: () => { closePanel(); tools.find(); } }}
            onSketch={() => { closePanel(); sketch.current?.(); }} />} />}
  </div>;
}

function DesktopNoteEditor({ note, passage, items, onBack, onGraph, onOpen, onCopyId, onMenu }: NoteEditorProps) {
  const sketch = useRef<() => void>(null);
  return <div className="note-editor">
    <div className="notes-content-bar" onContextMenu={barMenu(onMenu)}>
      <BackButton onBack={onBack} onGraph={onGraph} />
      <Crumbs items={items} parentId={note.parentId} onOpen={onOpen} />
      <time className="note-time" dateTime={new Date(note.updatedAt).toISOString()}>{dateFormat.format(note.updatedAt)}</time>
      {!isFileNote(note) && <SketchButton onOpen={() => sketch.current?.()} />}
      <AgendaButton key={note.id} target={{ kind: "note", id: note.id, title: labelOf(note) }} />
      <CopyIdButton kind="note" onCopy={onCopyId} />
    </div>
    {isFileNote(note) ? <NoteFileView note={note} passage={passage} /> : <NoteDocument note={note} passage={passage} sketchRef={sketch} />}
  </div>;
}

/** 폴더 보기의 파일 카드: 위에는 미리 보기(그림은 축소 그림, 글·소스 코드는 앞부분, PDF는 형식 아이콘), 아래에는 이름과 형식·크기를 보인다. */
function FileCard({ note, onOpen }: { note: FileNote; onOpen: (id: string) => void }) {
  const Icon = noteIcon(note);
  const { file } = note;
  // 코드 모양이 보이도록 앞 몇 줄을 들여쓰기째 그대로 보인다.
  const preview = file.format === "text" ? note.body.split("\n", 8).map((line) => line.slice(0, 120)).join("\n").trimEnd() : "";
  return <button type="button" className="note-card" data-kind="file" data-format={file.format} onClick={() => onOpen(note.id)}>
    <span className="note-card-thumb" aria-hidden="true">
      {file.format === "image" ? <img src={blobUrl(file)} alt="" loading="lazy" decoding="async" draggable={false} />
        : preview ? <code>{preview}</code>
        : <Icon />}
    </span>
    <span className="note-card-title">{labelOf(note)}</span>
    <span className="note-card-meta">
      <span>{fileLabel(note)}{file.format === "text" ? "" : ` · ${formatSize(file.size)}`}</span>
      <time dateTime={new Date(note.updatedAt).toISOString()}>{cardDate(note.updatedAt)}</time>
    </span>
  </button>;
}

function MobilePath({ current, items }: { current: Item; items: Items }) {
  const path = pathOf(items, current.kind === "folder" ? current.id : current.parentId);
  function go(id: string | null) {
    if (id === current.id) setNoteQuery(""); else useNotes.getState().select(id);
  }
  return <nav className="m-note-path" aria-label="메모 위치">
    <button type="button" className="m-note-up" aria-label="상위 폴더" onClick={() => go(current.parentId)}><ArrowUp />상위</button>
    <button type="button" className="m-note-home" onClick={() => go(null)}><House />메모 홈</button>
    {path.length > 2 && <label><Ellipsis /><select aria-label="중간 폴더로 이동" value="" onChange={(event) => go(event.target.value)}>
      <option value="" disabled>폴더 선택</option>{path.slice(0, -2).map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>}
    {path.slice(-2).map((folder) => <button key={folder.id} type="button" aria-current={folder.id === current.id ? "page" : undefined} onClick={() => go(folder.id)}>
      <ChevronRight /><span>{folder.name}</span></button>)}
  </nav>;
}

function MobileFolder({ id, items, childrenHere, counts, scroll, query, loading, onOpen, onGraph, onBack, onMenu, onNewNote, onNewFolder, onUpload }: {
  id: string | null; items: Items; childrenHere: Item[]; counts: Map<string, number>; scroll: Map<string | null, number>;
  query: string; loading: boolean; onOpen(id: string, passage?: NotePassage): void; onGraph?: () => void; onBack(): void;
  onMenu(id: string | null, left: number, top: number): void; onNewNote(): void; onNewFolder(): void; onUpload(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const searching = Boolean(query.trim());
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    element.scrollTop = scroll.get(id) ?? 0;
    return () => { scroll.set(id, element.scrollTop); };
  }, [id, searching, scroll]);
  const folders = childrenHere.filter((item) => item.kind === "folder");
  const notes = childrenHere.filter((item) => item.kind === "note");
  return <div className="folder-view">
    {onGraph && <div className="notes-content-bar"><BackButton onGraph={onGraph} onBack={onBack} /></div>}
    <div className="m-note-search">
      <label><Search /><input type="search" aria-label="메모 검색" placeholder="전체 메모 검색" value={query} maxLength={200} autoComplete="off"
        onChange={(event) => setNoteQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setNoteQuery(""); }} /></label>
      {query && <button className="m-text" type="button" onClick={() => setNoteQuery("")}>취소</button>}
    </div>
    {searching ? <SearchResults items={items} query={query} selected={id} onOpen={onOpen} />
      : <div key={id} className="m-note-list" ref={list} onContextMenu={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        onMenu(id, event.clientX, event.clientY);
      }}>
        {!childrenHere.length && <p className="m-info-empty">{loading ? "메모를 불러오는 중…" : id ? "이 폴더는 비어 있습니다." : "메모나 폴더를 만들어 보세요."}</p>}
        {folders.length > 0 && <h3>폴더 <span>{folders.length}</span></h3>}
        {folders.map((item) => <button type="button" className="m-note-child" id={rowId(item.id)} key={item.id}
          onClick={() => onOpen(item.id)} onContextMenu={barMenu((x, y) => onMenu(item.id, x, y))}>
          <FolderIcon /><span>{item.name}</span><small>메모 {counts.get(item.id) ?? 0}개</small><ChevronRight />
        </button>)}
        {notes.length > 0 && <h3>메모 <span>{notes.length}</span></h3>}
        {notes.map((item) => {
          const Icon = noteIcon(item);
          return <button type="button" className="m-note-child" data-document="" id={rowId(item.id)} key={item.id}
            onClick={() => onOpen(item.id)} onContextMenu={barMenu((x, y) => onMenu(item.id, x, y))}>
            <Icon /><span>{labelOf(item)}</span><time>{cardDate(item.updatedAt)}</time>
            <small>{isFileNote(item) ? fileLabel(item) : previewOf(item) || "추가 텍스트 없음"}</small>
          </button>;
        })}
      </div>}
    {!searching && <div className="m-note-actions">
      <button type="button" onClick={onNewFolder}><FolderPlus />새 폴더</button>
      <button type="button" aria-label="파일 올리기" disabled={loading} onClick={onUpload}><FileUp />업로드</button>
      <button type="button" onClick={onNewNote}><SquarePen />새 메모</button>
    </div>}
  </div>;
}

function FolderView({ folder, items, map, counts, empty, loading, onOpen, onBack, onGraph, onNewNote, onNewFolder, onUpload, onImport, onCopyId, onMenu }: {
  folder: Folder | null; items: Items; map: Map<string | null, Item[]>; counts: Map<string, number>; empty: boolean; loading: boolean; onOpen: (id: string) => void; onBack: () => void;
  onGraph?: () => void;
  onCopyId: (id: string) => void; onMenu: (id: string, left: number, top: number) => void;
  onNewNote: (parentId: string | null) => void; onNewFolder: (parentId: string | null) => void; onUpload: (parentId: string | null) => void; onImport: () => void;
}) {
  const id = folder?.id ?? null;
  const children = map.get(id) ?? [];
  const notes = children.filter((item): item is Note => item.kind === "note");
  const folders = children.filter((item): item is Folder => item.kind === "folder");
  const files = notes.filter(isFileNote).length;
  if (empty && loading) return <div className="notes-empty" role="status"><div className="start-hero"><AppIcon app="notes" size={72} /><h3>메모</h3><p>메모를 불러오는 중…</p></div></div>;
  if (empty) return <div className="notes-empty">
    <div className="start-hero">
      <AppIcon app="notes" size={72} />
      <h3>메모</h3>
      <p>메모를 여러 개 쓰고 폴더와 하위 폴더로 정리할 수 있습니다. 메모는 끌어서 다른 폴더로 옮기고, 내용은 Relay 저장소(relay.db)에 저장되어 어느 브라우저에서 열어도 같습니다. 다른 PC에서 내보낸 메모 파일은 가져오기로 옮겨 옵니다.</p>
      <div className="notes-empty-actions">
        <Button type="button" size="sm" onClick={() => onNewNote(null)}><SquarePen aria-hidden="true" />새 메모</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => onNewFolder(null)}><FolderPlus aria-hidden="true" />새 폴더</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => onUpload(null)}><FileUp aria-hidden="true" />파일 올리기</Button>
        <Button type="button" size="sm" variant="outline" onClick={onImport}><Upload aria-hidden="true" />가져오기</Button>
      </div>
    </div>
  </div>;
  return <div className="folder-view">
    <div className="notes-content-bar" onContextMenu={folder ? barMenu((left, top) => onMenu(folder.id, left, top)) : undefined}>
      <BackButton onBack={onBack} onGraph={onGraph} />
      {folder && <Crumbs items={items} parentId={folder.parentId} onOpen={onOpen} current={folder.name} />}
      {folder && <CopyIdButton kind="folder" onCopy={() => onCopyId(folder.id)} />}
    </div>
    <div className="folder-sheet">
      <header className="folder-head">
        <div>
          <h3>{folder ? folder.name : "모든 메모"}</h3>
          <p>{[folders.length ? `폴더 ${folders.length}개` : "", `메모 ${notes.length - files}개`, files ? `파일 ${files}개` : ""].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="folder-actions">
          <Button type="button" size="xs" variant="outline" onClick={() => onNewFolder(id)}><FolderPlus aria-hidden="true" />새 폴더</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => onNewNote(id)}><SquarePen aria-hidden="true" />새 메모</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => onUpload(id)}><FileUp aria-hidden="true" />파일 올리기</Button>
        </div>
      </header>
      {children.length === 0
        ? <p className="folder-empty">이 폴더는 비어 있습니다. 새 메모를 만들거나 파일을 올리거나 왼쪽 목록에서 메모를 끌어다 놓으세요.</p>
        : <ul className="folder-grid">
          {folders.map((child) => <li key={child.id}>
            <button type="button" className="note-card" data-kind="folder" onClick={() => onOpen(child.id)}>
              <FolderIcon aria-hidden="true" />
              <span className="note-card-title">{child.name}</span>
              <span className="note-card-meta">메모 {counts.get(child.id) ?? 0}개</span>
            </button>
          </li>)}
          {notes.map((note) => <li key={note.id}>
            {isFileNote(note) ? <FileCard note={note} onOpen={onOpen} />
              : <button type="button" className="note-card" data-kind="note" onClick={() => onOpen(note.id)}>
                <span className="note-card-title">{labelOf(note)}</span>
                <span className="note-card-preview">{previewOf(note) || "추가 텍스트 없음"}</span>
                <time className="note-card-meta" dateTime={new Date(note.updatedAt).toISOString()}>{cardDate(note.updatedAt)}</time>
              </button>}
          </li>)}
        </ul>}
    </div>
  </div>;
}
