import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Ellipsis, FolderOpen, LoaderCircle, Monitor, RefreshCw, Search, X } from "lucide-react";
import { useSpaces, type ChatSpace } from "../../lib/chat-spaces";
import { openApp } from "../../lib/app-intent";
import { openLocalFolder } from "../../lib/chat-open";
import { marksOf, pathKey, useGitGlance } from "../../lib/git";
import { CHANGES } from "../../lib/git-rows";
import { useSpaceFolder } from "../../lib/pcs";
import {
  barePath, createFile, createFolder, fileType, getJson, listUrl, parentOf, sortEntries, systemLinked, useFiles, viewerKind,
  type FileEntry, type Listing, type Places,
} from "../../lib/files";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { savedSize, saveSize } from "../desktop/split-view";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import type { TreeEntry } from "./chat-attach";
import { useFileActions } from "./files-actions";
import { RenameField } from "./files-rename-field";
import { useSeen } from "./git-links";

type Menu = { entry: FileEntry | null; picked: FileEntry[]; left: number; top: number; anchor: HTMLElement; closing?: boolean };

type PanelProps = { open: boolean; available: number; overlay: boolean };
const SIZE_KEY = "chat-files";
export const CHAT_TREE_DRAG = "application/x-relay-chat-tree";

/** 드래그 중에는 트리 내용을 다시 그리지 않고 바깥 폭만 바꾼다. */
function FilePanel({ open, available, overlay, children }: PanelProps & { children: ReactNode }) {
  const [preferred, setPreferred] = useState(() => savedSize(SIZE_KEY));
  const drag = useRef<{ x: number; width: number; last?: number } | null>(null);
  // 나란히 볼 때는 대화에 최소 480px을 남긴다. 창이 줄어도 저장한 폭은 바꾸지 않는다.
  const max = Math.floor(overlay ? available * .94 : available - 480);
  const min = Math.min(220, max);
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const auto = overlay ? 310 : Math.min(340, Math.max(254, available * .28));
  const width = clamp(preferred ?? auto);
  function commit(value?: number) {
    setPreferred(value);
    saveSize(SIZE_KEY, value ?? null);
  }
  return <Collapsible open={open} className="chat-files-panel" data-overlay={overlay || undefined}
    style={{ "--tree-width": width + "px" } as CSSProperties}>
    {open && <div className="chat-files-handle" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-controls="chat-files" aria-label="파일 트리 너비 조절" aria-valuemin={min} aria-valuemax={max}
      aria-valuenow={width} aria-valuetext={width + "px"} data-tooltip="끌어서 너비 조절 · 두 번 눌러 기본 너비로"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const delta = from.x - event.clientX;
        if (from.last === undefined && Math.abs(delta) < 2) return;
        from.last = clamp(from.width + delta);
        setPreferred(from.last);
      }}
      onLostPointerCapture={() => {
        if (drag.current?.last !== undefined) commit(drag.current.last);
        drag.current = null;
      }}
      onDoubleClick={() => commit()}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        commit(event.key === "Home" ? undefined : clamp(width + (event.key === "ArrowLeft" ? 16 : -16)));
      }} />}
    {children}
  </Collapsible>;
}

type DragProps = { onTreeDrag: (items: TreeEntry[] | null) => void };

export function ChatFiles({ space, open, onClose, available, overlay, onTreeDrag }: PanelProps & DragProps & { space: ChatSpace; onClose: () => void }) {
  const { pc, root, loading, message, retry } = useSpaceFolder(space);
  return <FilePanel open={open} available={available} overlay={overlay}>
    <CollapsibleContent asChild>
      <aside id="chat-files" className="chat-files" aria-label="스페이스 파일" inert={!open}>
        <div className="chat-files-inner" onKeyDown={(event) => {
          if (event.currentTarget.contains(event.target as Node) && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            onClose();
            document.querySelector<HTMLButtonElement>('[aria-controls="chat-files"]')?.focus();
          }
        }}>
          <header><strong>파일</strong>
            {pc?.name && <span className="chat-files-pc" data-offline={!pc.online || undefined} data-tooltip={pc.online ? `${pc.name}의 파일` : `${pc.name} · 연결되지 않음`}><Monitor aria-hidden="true" /><span>{pc.name}</span></span>}
            {root &&
              <button type="button" className="chat-icon-button" aria-label="Relay 파일 탐색기로 열기" data-tooltip="Relay 파일 탐색기로 열기" onClick={() => openLocalFolder(root)}><FolderOpen /></button>}
            <button type="button" className="chat-icon-button" aria-label="파일 트리 닫기" data-tooltip="파일 트리 닫기" onClick={onClose}><X /></button>
          </header>
          {root ? <WorkspaceTree key={root} root={root} onTreeDrag={onTreeDrag} />
            : loading ? <Loading text={pc?.name ? `${pc.name}에서 불러오는 중…` : "불러오는 중…"} />
            : <div className="chat-files-message" role={pc ? "status" : undefined}>{message}
              {retry ? <button type="button" onClick={retry}>다시 시도</button>
                : <button type="button" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}>스페이스 설정</button>}</div>}
        </div>
      </aside>
    </CollapsibleContent>
  </FilePanel>;
}

function Loading({ text }: { text: string }) {
  return <div className="chat-files-message" role="status"><LoaderCircle className="chat-files-spin" />{text}</div>;
}

/** 펼친 폴더만 읽는다. 탐색기와 같은 캐시를 써서 어느 쪽에서 고쳐도 함께 바뀐다. */
function Directory({ path, render }: { path: string; render: (entry: FileEntry) => ReactNode }) {
  const hidden = useFiles((state) => state.hidden);
  const listing = useQuery({ queryKey: ["files", "list", path], retry: false, staleTime: 2000,
    queryFn: ({ signal }) => getJson<Listing>(listUrl(path), signal) });
  if (listing.isError) return <div className="chat-files-message" role="alert">{listing.error.message}
    <button type="button" onClick={() => void listing.refetch()}>다시 시도</button></div>;
  if (!listing.data) return <Loading text="폴더 불러오는 중…" />;
  const entries = sortEntries(listing.data.entries.filter((entry) => hidden || !entry.hidden), { key: "name", desc: false });
  return <>
    {entries.length ? entries.map(render) : <div className="chat-files-message">표시할 항목이 없습니다.</div>}
    {listing.data.truncated && <div className="chat-files-message">항목이 많아 일부만 표시합니다.</div>}
  </>;
}

function WorkspaceTree({ root, onTreeDrag }: DragProps & { root: string }) {
  const client = useQueryClient();
  const hidden = useFiles((state) => state.hidden);
  const clipboard = useFiles((state) => state.clipboard);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(new Set([root]));
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [selected, setSelected] = useState(new Set<string>());
  const anchorPath = useRef<string | null>(null);
  const entries = useRef(new WeakMap<HTMLButtonElement, FileEntry>());
  const tree = useRef<HTMLDivElement>(null);
  const places = useQuery({ queryKey: ["files", "places"], retry: false, staleTime: 30000,
    queryFn: ({ signal }) => getJson<Places>("/api/v1/files/places", signal) });
  const actions = useFileActions(places.data?.platform, () => tree.current?.focus({ preventScroll: true }));
  const { busy, say } = actions;
  const { repo, status, refresh } = useGitGlance(root, useSeen("chat")), marks = useMemo(() => status && marksOf(status), [status]);
  const search = text.trim();
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 220);
    return () => clearTimeout(timer);
  }, [search]);
  const results = useQuery({ queryKey: ["files", "search", root, query, hidden], enabled: Boolean(query) && search === query, retry: false,
    queryFn: ({ signal }) => getJson<Pick<Listing, "entries" | "truncated">>(listUrl(root) + "&q=" + encodeURIComponent(query) + (hidden ? "&hidden=1" : ""), signal) });

  // 펼친 하위 폴더와 검색 결과 모두 화면에 보이는 순서를 따른다. 닫히는 중인 가지는 뺀다.
  function rows() {
    return Array.from(tree.current!.querySelectorAll<HTMLButtonElement>(".chat-file-row")).flatMap((button) => {
      const entry = entries.current.get(button);
      return entry && !button.closest('[data-slot="collapsible-content"][data-state="closed"]') ? [{ button, entry }] : [];
    });
  }
  function select(path: string | null, range = false, add = false) {
    if (range && path && anchorPath.current) {
      const paths = rows().map(({ entry }) => entry.path);
      const from = paths.indexOf(anchorPath.current), to = paths.indexOf(path);
      if (from >= 0 && to >= 0) {
        const next = new Set(add ? selected : []);
        for (const item of paths.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(item);
        setSelected(next);
        return;
      }
    }
    anchorPath.current = path;
    const next = new Set(add ? selected : []);
    if (path && !next.delete(path)) next.add(path);
    setSelected(next);
  }
  function picked<T extends TreeEntry>(entry: T): (T | FileEntry)[] {
    if (!selected.has(entry.path) || selected.size < 2) return [entry];
    return rows().map((row) => row.entry).filter((item) => selected.has(item.path));
  }
  function toggle(path: string) {
    setExpanded((before) => {
      const next = new Set(before);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }
  function reveal(path: string) {
    setText("");
    setQuery("");
    select(path);
    const next = new Set(expanded).add(root);
    for (let at: string | null = path; at && at !== root; at = parentOf(at)) next.add(at);
    setExpanded(next);
  }
  /** 만들고 나면 그 자리에서 이름을 묻는다. 파일은 확장자까지 함께 적는다. */
  async function newItem(parent: string, create: typeof createFolder) {
    actions.setBusy(true);
    try {
      const made = await create(parent);
      await client.invalidateQueries({ queryKey: ["files", "list", parent] });
      void client.invalidateQueries({ queryKey: ["git", "status"] });
      reveal(parent);
      setRenaming(made.path);
    } catch (error) { say(error instanceof Error ? error.message : "만들지 못했습니다.", "error"); }
    finally { actions.setBusy(false); }
  }
  function showMenu(event: MouseEvent<HTMLElement>, entry: FileEntry | null) {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget;
    const box = anchor.getBoundingClientRect();
    if (!entry || !selected.has(entry.path)) select(entry?.path ?? null);
    setMenu({ entry, picked: entry ? picked(entry) : [], anchor, left: event.clientX || box.left, top: Math.max(4, Math.min(event.clientY || box.bottom, window.innerHeight - 428)) });
  }
  function items({ entry, picked }: Menu): MenuEntry[] {
    const path = entry?.path ?? root;
    const folder = !entry || entry.kind === "directory";
    const linked = systemLinked(path);
    const list: MenuEntry[] = [];
    const item = (id: string, label: string, onSelect: () => void, disabled = false) =>
      list.push({ kind: "item", id, label, onSelect, disabled, danger: id === "delete" });
    if (picked.length > 1) {
      // 함께 고른 상위 폴더가 이미 포함하는 항목은 두 번 옮기거나 지우지 않는다.
      const folders = new Set(picked.filter((file) => file.kind === "directory").map((file) => file.path));
      const targets = folders.size ? picked.filter((file) => {
        for (let at = parentOf(file.path); at; at = parentOf(at)) if (folders.has(at)) return false;
        return true;
      }) : picked;
      list.push({ kind: "label", id: "count", label: `${picked.length}개 선택` });
      item("cut", "잘라내기", () => actions.cutOrCopy(targets, "cut"), busy);
      item("copy", "복사", () => actions.cutOrCopy(targets, "copy"), busy);
      item("delete", "삭제", () => actions.requestRemove(targets), busy);
      return list;
    }
    if (folder) {
      if (!entry?.link) item("open", "열기", () => reveal(path));
      item("files", "Relay 파일 탐색기로 열기", () => openLocalFolder(path));
    } else {
      if (viewerKind(entry)) item("view", "뷰어로 열기", () => actions.openFile(entry));
      if (linked) item("system", "기본 앱으로 열기", () => actions.system(path, "open"));
      item("download", "내려받기", () => actions.download(path));
    }
    if (linked) item("reveal", "탐색기에서 보기", () => actions.system(path, "reveal"));
    if (repo && (!entry || marks?.changed.has(pathKey(path)))) item("changes", "변경 보기", () => void openApp("git", { path: repo.path, ...(entry ? { file: path } : {}) }));
    list.push({ kind: "separator", id: "edit" });
    if (entry) {
      item("cut", "잘라내기", () => actions.cutOrCopy([entry], "cut"), busy);
      item("copy", "복사", () => actions.cutOrCopy([entry], "copy"), busy);
    }
    if (folder) {
      item("paste", "붙여넣기", async () => { await actions.paste(path); reveal(path); }, !clipboard || busy || entry?.link);
      item("new", "새 폴더", () => newItem(path, createFolder), busy || entry?.link);
      item("new-file", "새 파일", () => newItem(path, createFile), busy || entry?.link);
    }
    if (entry) {
      item("rename", "이름 바꾸기", () => setRenaming(path), busy);
      item("delete", "삭제", () => actions.requestRemove([entry]), busy);
    } else {
      item("hidden", hidden ? "숨김 항목 감추기" : "숨김 항목 보기", useFiles.getState().toggleHidden);
      item("collapse", "모두 접기", () => setExpanded(new Set([root])));
    }
    list.push({ kind: "separator", id: "info" });
    item("path", "경로 복사", () => actions.copyPath(path));
    item("properties", "속성", () => actions.setProperties(path));
    return list;
  }

  function dragProps(entry: TreeEntry) {
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        // 경로는 이 창에만 남긴다. 외부에서 들어오는 드래그 데이터는 첨부로 해석하지 않는다.
        event.dataTransfer.setData(CHAT_TREE_DRAG, entry.kind);
        event.dataTransfer.effectAllowed = "copy";
        onTreeDrag(picked(entry));
      },
      onDragEnd: () => onTreeDrag(null),
    };
  }

  function row(entry: FileEntry, hit = false): ReactNode {
    const { path, name, kind } = entry;
    const folder = kind === "directory";
    const type = fileType(entry);
    const opened = !hit && expanded.has(path);
    const Icon = folder && opened ? FolderOpen : type.icon;
    const location = hit ? path.slice(root.replace(/[\\/]+$/, "").length + 1, -name.length).replaceAll("\\", "/") : "";
    if (renaming === path) return <RenameField key={path} entry={entry} onDone={async (value) => {
      const next = await actions.changeName(entry, value);
      if (!next) return false;
      setRenaming(null);
      select(next);
      return true;
    }} />;
    const branch = folder && !hit && !entry.link;
    const change = folder ? undefined : marks?.changed.get(pathKey(path))?.change, inside = folder && Boolean(marks?.folders.has(pathKey(path)) || marks?.changed.has(pathKey(path)));
    const button = <button type="button" key={path} className="chat-file-row" {...dragProps(entry)} aria-label={change ? `${name}, ${CHANGES[change][1]}` : name} data-tooltip={barePath(path)}
      data-change={change} aria-description={inside ? "바뀐 파일이 들어 있음" : undefined}
      ref={(button) => { if (button) entries.current.set(button, entry); }}
      aria-pressed={selected.has(path)} data-selected={selected.has(path) || undefined} data-cut={clipboard?.mode === "cut" && clipboard.paths.includes(path) || undefined}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const visible = rows();
        const at = visible.findIndex(({ button }) => button === event.currentTarget);
        const next = visible[at + (event.key === "ArrowUp" ? -1 : 1)];
        if (!next) return;
        select(next.entry.path, event.shiftKey, event.shiftKey && (event.ctrlKey || event.metaKey));
        next.button.focus();
      }}
      onDoubleClick={(event) => {
        if (!folder && !event.shiftKey && !event.ctrlKey && !event.metaKey) actions.openFile(entry);
      }}
      onContextMenu={(event) => showMenu(event, entry)} onClick={(event) => {
        select(path, event.shiftKey, event.ctrlKey || event.metaKey);
        if (event.shiftKey || event.ctrlKey || event.metaKey) { event.preventDefault(); return; }
        if (!folder) { if (event.detail === 0) actions.openFile(entry); }
        else if (entry.link) openLocalFolder(path);
        else if (hit) reveal(path);
      }}>
      {branch ? <ChevronRight className="chat-file-chevron" /> : <span className="chat-file-chevron" />}
      <Icon className="files-icon" data-tone={type.tone} />
      <span className="chat-file-name">{name}{location && <small>{location}</small>}</span>
      {change ? <span key={change} className="chat-file-mark" aria-hidden="true">{CHANGES[change][0]}</span> : inside && <span className="chat-file-mark" data-inside="" aria-hidden="true" />}
    </button>;
    if (!branch) return button;
    return <Collapsible key={path} open={opened} onOpenChange={() => toggle(path)}>
      <CollapsibleTrigger asChild>{button}</CollapsibleTrigger>
      <CollapsibleContent className="chat-file-children"><Directory path={path} render={(child) => row(child)} /></CollapsibleContent>
    </Collapsible>;
  }

  return <>
    <InputGroup className="chat-files-search">
      <InputGroupAddon><Search /></InputGroupAddon>
      <InputGroupInput aria-label="스페이스 파일 검색" placeholder="파일 및 폴더 검색" maxLength={256} value={text}
        onChange={(event) => { select(null); setText(event.target.value); }} onKeyDown={(event) => {
          if (event.key === "Escape" && text && !event.nativeEvent.isComposing) { event.stopPropagation(); select(null); setText(""); }
        }} />
      {text && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="검색 지우기" onClick={() => { select(null); setText(""); }}><X /></InputGroupButton></InputGroupAddon>}
    </InputGroup>
    <div className="chat-files-tree" ref={tree} tabIndex={-1} onContextMenu={(event) => showMenu(event, null)}>
      <div className="chat-files-root">
        <button type="button" className="chat-file-row" {...(!search && dragProps({ kind: "directory", path: root, name: root, size: null }))} data-tooltip={barePath(root)} aria-expanded={search ? undefined : expanded.has(root)}
          onClick={() => { select(null); if (search) setText(""); else toggle(root); }}>
          {!search && <ChevronRight className="chat-file-chevron" />}<span className="chat-file-name">{search ? "검색 결과" : root.split(/[\\/]/).filter(Boolean).pop() || root}</span>
        </button>
        <button type="button" className="chat-icon-button" aria-label="파일 새로 고침" data-tooltip="새로 고침" onClick={() => {
          if (search && search === query) void results.refetch();
          else void client.invalidateQueries({ queryKey: ["files", "list"], predicate: ({ queryKey }) => expanded.has(String(queryKey[2])) });
          refresh();
        }}><RefreshCw /></button>
        <button type="button" className="chat-icon-button" aria-label="작업 폴더 메뉴" aria-haspopup="menu" data-tooltip="작업 폴더 메뉴" onClick={(event) => showMenu(event, null)}><Ellipsis /></button>
      </div>
      {search ? query !== search || results.isFetching ? <Loading text="검색 중…" />
        : results.isError ? <div className="chat-files-message" role="alert">{results.error.message}</div>
        : <>
          {results.data?.entries.length ? results.data.entries.map((entry) => row(entry, true)) : <div role="status" className="chat-files-message">검색 결과가 없습니다.</div>}
          {results.data?.truncated && <div className="chat-files-message">검색 범위 또는 결과가 제한되었습니다.</div>}
        </>
        : <Collapsible open={expanded.has(root)}><CollapsibleContent><Directory path={root} render={(entry) => row(entry)} /></CollapsibleContent></Collapsible>}
    </div>
    {actions.dialogs}
    {menu && <DesktopMenu key={menu.left + ":" + menu.top} className="chat-file-menu" items={items(menu)} position={menu} leaving={Boolean(menu.closing)}
      onClose={(focus) => { setMenu({ ...menu, closing: true }); if (focus) menu.anchor.focus({ preventScroll: true }); }}
      onExited={() => setMenu((current) => current?.closing ? null : current)} />}
  </>;
}
