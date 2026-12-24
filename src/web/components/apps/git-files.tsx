import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { ChevronRight, Folder, FolderTree, Search, X } from "lucide-react";
import { openApp } from "../../lib/app-intent";
import { openLocalFile } from "../../lib/chat-open";
import { copyText, say } from "../../lib/feedback";
import { barePath, fileType, openOnSystem, parentOf, systemLinked } from "../../lib/files";
import { fileAt, folderOf, nameOf, useGit, type GitFile } from "../../lib/git";
import { CHANGES, rowsOf, stepFile, type Row } from "../../lib/git-rows";
import { captureRows, flipRows, pulse, type FlipSnapshot } from "../../lib/motion";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import { letterOf } from "./note-find";
import { PathText } from "./git-repos";

/* 바뀐 파일의 목록. 변경 보기와 이력의 커밋이 함께 쓴다. 여기에 파일의 메뉴와 비교를 넘기는 단축키도 둔다. */

/** 이보다 줄이 많으면 보이는 줄만 그린다. */
const WHOLE = 500, SPARE = 12;

/** 커밋하지 않은 파일에 할 수 있는 일. 목록의 우클릭과 비교 머리의 「더 보기」, 휴대폰의 오른쪽 패널이 함께 쓴다. find는 비교가 열려 있을 때만 있다. */
export function changeItems(repo: string, { file, oldFile, change, special }: GitFile, find: (() => void) | null): MenuEntry[] {
  const path = fileAt(repo, file), gone = change === "deleted", system = (action: "open" | "reveal") => void openOnSystem(path, action).catch((error: Error) => say(error.message));
  return [
    { kind: "item", id: "open", label: "파일 열기", disabled: gone || special !== undefined, onSelect: () => openLocalFile(path) },
    { kind: "item", id: "folder", label: "Relay 파일 탐색기에서 보기", disabled: gone, onSelect: () => void openApp("files", { path: parentOf(path) ?? repo, select: path }) },
    ...(systemLinked(path) ? [{ kind: "item" as const, id: "reveal", label: "탐색기에서 보기", disabled: gone, onSelect: () => system("reveal") }] : []),
    { kind: "item", id: "chat", label: "채팅에 붙이기", disabled: gone || special !== undefined, onSelect: () => void openApp("chat", { attach: [{ kind: "file", name: nameOf(file), path }] }) },
    { kind: "item", id: "trace", label: "이 파일의 이력", disabled: change === "untracked", onSelect: () => useGit.getState().follow(oldFile ?? file) },
    ...findItem(special === undefined ? find : null), { kind: "separator", id: "paths" }, ...pathItems(path, file),
  ];
}
/** 커밋이 바꾼 파일에 할 수 있는 일. follow는 그 파일의 이력으로 가는 것으로, 이미 보고 있으면 없다. */
export function pastItems(repo: string, { file, special }: GitFile, find: (() => void) | null, follow: (() => void) | null): MenuEntry[] {
  const path = fileAt(repo, file);
  return [
    ...(follow ? [{ kind: "item" as const, id: "trace", label: "이 파일의 이력", onSelect: follow }] : []),
    { kind: "item", id: "open-now", label: "지금 파일 열기", disabled: special !== undefined, onSelect: () => openLocalFile(path) },
    ...findItem(special === undefined ? find : null), { kind: "separator", id: "paths" }, ...pathItems(path, file),
  ];
}
const findItem = (find: (() => void) | null): MenuEntry[] => (find ? [{ kind: "item", id: "find", label: "비교에서 찾기", onSelect: find }] : []);
const pathItems = (path: string, file: string): MenuEntry[] => [
  { kind: "item", id: "copy-path", label: "경로 복사", onSelect: () => void copyText(barePath(path)) },
  { kind: "item", id: "copy-inner", label: "저장소 안의 경로 복사", onSelect: () => void copyText(file) },
];

export type OpenMenu<T> = (item: T, anchor: HTMLElement, x: number, y: number) => void;
/** 줄 하나의 우클릭 메뉴. 닫으면 초점은 anchor로 돌아간다. height는 화면 아래에서 넘치지 않게 잡아 둘 높이다. */
export function useItemMenu<T>(itemsOf: (item: T) => MenuEntry[], height = 260) {
  const [menu, setMenu] = useState<{ item: T; left: number; top: number; anchor: HTMLElement; closing?: boolean } | null>(null);
  const open: OpenMenu<T> = (item, anchor, x, y) => { const box = anchor.getBoundingClientRect(); setMenu({ item, anchor, left: x || box.left, top: Math.max(4, Math.min(y || box.bottom, window.innerHeight - height)) }); };
  const node = menu && <DesktopMenu key={`${menu.left}:${menu.top}`} items={itemsOf(menu.item)} position={menu} leaving={Boolean(menu.closing)}
    onClose={(focus) => { setMenu({ ...menu, closing: true }); if (focus) menu.anchor.focus({ preventScroll: true }); }} onExited={() => setMenu((now) => (now?.closing ? null : now))} />;
  return { open, node, /** 메뉴를 연 줄 */ item: menu && !menu.closing ? menu.item : null };
}

/** F7·Shift+F7로 변경을 넘기고 Ctrl+F로 찾는다. 비교 화면도 F7을 받지만 파일 끝에서 멈추므로, 먼저 받아 다음 파일로 잇는다. */
export function useCompareKeys(focused: boolean, step: (to: 1 | -1) => void, find: () => boolean) {
  const latest = useRef({ step, find });
  latest.current = { step, find };
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (event.isComposing || event.altKey || document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) return;
      if (event.key === "F7" && !mod) latest.current.step(event.shiftKey ? -1 : 1);
      else if (!mod || event.shiftKey || letterOf(event) !== "f" || !latest.current.find()) return;
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [focused]);
}
/** 창을 앞으로 가져오면 화살표로 바로 고를 수 있게 목록에 초점을 둔다. 다른 것에 초점이 있으면 그대로 둔다. */
export function useListFocus(list: RefObject<HTMLElement | null>, live: boolean) {
  useEffect(() => {
    if (!live) return;
    const frame = requestAnimationFrame(() => { if (document.activeElement === document.body || document.activeElement?.closest(".dock")) list.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [list, live]);
}

/** 목록에 그릴 줄과 접은 묶음. groups가 거짓이면 「변경」·「새 파일」로 묶지 않는다. */
export function useFileRows(files: readonly GitFile[], { filter = "", groups = true }: { filter?: string; groups?: boolean } = {}) {
  const folders = useGit((state) => state.folders), [closed, setClosed] = useState<ReadonlySet<string>>(new Set()), list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => rowsOf(files, { folders, closed, filter, groups }), [files, folders, closed, filter, groups]);
  // 사람이 묶는 법을 바꾸거나 접고 펼 때만 줄이 움직여 자리를 잇는다. 저절로 새로 읽은 것은 움직이지 않는다.
  const moved = useRef<FlipSnapshot | null>(null);
  const reshape = (change: () => void) => { moved.current = rows.length > WHOLE ? null : captureRows(list.current); change(); };
  useLayoutEffect(() => { const from = moved.current; moved.current = null; flipRows(from, list.current); }, [folders, closed]);
  return {
    rows, list,
    toggle: (key: string) => reshape(() => setClosed((now) => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next; })),
    foldersButton: <Button type="button" variant="ghost" size="icon-xs" aria-label="폴더로 묶어 보기" title="폴더로 묶어 보기" aria-pressed={folders} onClick={() => reshape(() => useGit.getState().setFolders(!folders))}><FolderTree aria-hidden="true" /></Button>,
  };
}

/** 목록 위의 찾기 칸. 아래 화살표는 목록으로 내려가고(onDown), Esc는 찾는 말을 지운다. */
export function FindBox({ value, label, placeholder, onChange, onDown, ref }: { value: string; label: string; placeholder: string; onChange: (text: string) => void; onDown?: () => void; ref?: RefObject<HTMLInputElement | null> }) {
  return <InputGroup className="git-filter">
    <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
    <InputGroupInput ref={ref} value={value} aria-label={label} placeholder={placeholder} spellCheck={false} onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "ArrowDown" && onDown) { event.preventDefault(); onDown(); } else if (event.key === "Escape" && value) { event.preventDefault(); event.stopPropagation(); onChange(""); } }} />
    {value && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="찾는 말 지우기" onClick={() => onChange("")}><X aria-hidden="true" /></InputGroupButton></InputGroupAddon>}
  </InputGroup>;
}

/** 줄의 높이가 모두 같은 목록에서 그릴 줄의 범위. 줄 높이는 글자 크기 설정을 따라 달라지므로 재어서 쓴다. row는 줄 하나를 찾는 선택자다. */
export function useLines(box: RefObject<HTMLElement | null>, count: number, row: string, { whole = 0, spare = SPARE }: { /** 줄이 이만큼까지면 모두 그린다 */ whole?: number; spare?: number } = {}) {
  const [view, setView] = useState({ top: 0, height: 600, line: 27 }), big = count > whole;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => { const line = el.querySelector<HTMLElement>(row)?.offsetHeight || 27; setView((now) => (now.height === el.clientHeight && now.line === line && now.top === el.scrollTop ? now : { top: el.scrollTop, height: el.clientHeight, line })); };
    const watch = new ResizeObserver(measure);
    watch.observe(el); measure();
    return () => watch.disconnect();
  }, [box, row, big, count > 0]);
  return {
    line: view.line,
    from: big ? Math.max(0, Math.min(count, Math.floor(view.top / view.line) - spare)) : 0, to: big ? Math.min(count, Math.ceil((view.top + view.height) / view.line) + spare) : count,
    onScroll: big ? () => { const el = box.current; if (el) setView((now) => (now.top === el.scrollTop && now.height === el.clientHeight ? now : { ...now, top: el.scrollTop, height: el.clientHeight })); } : undefined,
  };
}
/** 고른 줄이 늘 보이게 한다. 위로는 lead줄만큼 여유를 둔다. */
export function useInView(box: RefObject<HTMLElement | null>, index: number, line: number, lead: number, key: unknown) {
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || index < 0) return;
    const top = index * line, bottom = top + line;
    if (top - lead * line < el.scrollTop) el.scrollTop = top - lead * line;
    else if (bottom + 4 > el.scrollTop + el.clientHeight) el.scrollTop = bottom + 4 - el.clientHeight;
  }, [box, index, line, lead, key]);
}

/** 바뀐 파일의 표. 초점은 표가 갖고 화살표로 줄을 고른다. 줄이 아주 많으면 보이는 줄만 그린다. */
export function FileList({ rows, label, current, mobile, onSelect, onToggle, onMenu, onEnter, ref: box }: {
  rows: readonly Row[]; label: string; current: string | null; mobile: boolean; onSelect: (file: string) => void; onToggle: (key: string) => void;
  onMenu: OpenMenu<GitFile>; onEnter: () => void; ref: RefObject<HTMLDivElement | null>;
}) {
  const { from, to, line, onScroll } = useLines(box, rows.length, ".git-row", { whole: WHOLE }), index = rows.findIndex((row) => row.kind === "file" && row.key === current);
  // 묶음 머리 한 줄만큼 여유를 둔다.
  useInView(box, index, line, 1, current);

  // 저절로 새로 읽어 달라진 파일은 색만 잠깐 밝힌다.
  const known = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const before = known.current, now = new Map(rows.flatMap((row) => (row.kind === "file" ? [[row.key, row.file.stamp] as const] : [])));
    // 접거나 걸러서 안 보이게 된 파일까지 기억해 두어, 다시 펼 때 새로 바뀐 것으로 보이지 않게 한다.
    known.current = new Map([...(before ?? []), ...now]);
    if (!before || !box.current) return;
    const changed = [...now].filter(([key, stamp]) => before.get(key) !== stamp);
    if (changed.length <= 20) for (const [key] of changed) pulse(box.current.querySelector<HTMLElement>(`[data-file="${CSS.escape(key)}"]`));
  }, [box, rows]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const go = (file: string | null) => { event.preventDefault(); if (file !== null) onSelect(file); };
    if (event.key === "ArrowDown") go(stepFile(rows, current, 1));
    else if (event.key === "ArrowUp") go(stepFile(rows, current, -1));
    else if (event.key === "Home") go(stepFile(rows, null, 1));
    else if (event.key === "End") go(stepFile(rows, null, -1));
    else if (event.key === "Enter") { event.preventDefault(); onEnter(); }
  }
  function onContextMenu(event: MouseEvent<HTMLDivElement>) {
    const key = (event.target as HTMLElement).closest<HTMLElement>("[data-file]")?.dataset.file ?? (event.target === event.currentTarget && event.button !== 2 ? current : null);
    const row = rows.find((row) => row.kind === "file" && row.key === key);
    if (row?.kind !== "file") return;
    event.preventDefault();
    // 휴대폰에서는 고르는 것이 곧 비교를 여는 것이다. 메뉴만 연다.
    if (!mobile) onSelect(row.key);
    onMenu(row.file, event.currentTarget, event.clientX, event.clientY);
  }

  return <div ref={box} className="git-list" role="grid" aria-label={label} aria-rowcount={rows.length} tabIndex={0} aria-activedescendant={index >= from && index < to ? `git-row-${index}` : undefined}
    onKeyDown={onKeyDown} onContextMenu={onContextMenu} onScroll={onScroll}>
    {rows.length === 0 && <p className="git-list-empty">찾는 파일이 없습니다.</p>}
    {from > 0 && <div style={{ height: from * line }} aria-hidden="true" />}
    {rows.slice(from, to).map((row, i) => row.kind === "file"
      ? <FileRow key={row.key} id={`git-row-${from + i}`} line={from + i + 1} file={row.file} inside={row.inside} selected={row.key === current} onSelect={onSelect} />
      : <HeadRow key={row.key} line={from + i + 1} row={row} onToggle={onToggle} />)}
    {to < rows.length && <div style={{ height: (rows.length - to) * line }} aria-hidden="true" />}
  </div>;
}

function HeadRow({ row, line, onToggle }: { row: Extract<Row, { kind: "group" | "folder" }>; line: number; onToggle: (key: string) => void }) {
  const name = row.kind === "group" ? row.label : row.folder || "저장소 최상위";
  return <div className="git-row" data-kind={row.kind} data-flip-id={row.key} role="row" aria-rowindex={line}><div role="gridcell">
    <button type="button" className="git-row-head" aria-expanded={row.open} data-tooltip={row.kind === "folder" ? row.folder || undefined : undefined} onClick={() => onToggle(row.key)}>
      <ChevronRight aria-hidden="true" />{row.kind === "folder" && <Folder className="files-icon" data-tone="folder" aria-hidden="true" />}<span>{name}</span><b>{row.count.toLocaleString()}</b>
    </button>
  </div></div>;
}

function FileRow({ id, line, file, inside, selected, onSelect }: { id: string; line: number; file: GitFile; inside: boolean; selected: boolean; onSelect: (file: string) => void }) {
  const name = nameOf(file.file), folder = folderOf(file.file), type = fileType({ name, kind: file.special ? "directory" : "file" }), [mark, about] = CHANGES[file.change], from = file.oldFile ? nameOf(file.oldFile) : null;
  return <div id={id} className="git-row" data-kind="file" data-file={file.file} data-flip-id={file.file} data-inside={inside ? "" : undefined} data-change={file.change} role="row" aria-rowindex={line} aria-selected={selected}
    onClick={() => onSelect(file.file)} data-tooltip={file.oldFile ? `${file.oldFile} → ${file.file}` : file.file}>
    <div role="gridcell" className="git-row-file">
      <type.icon className="files-icon" data-tone={type.tone} aria-hidden="true" />
      <span className="git-row-name">{from && from !== name ? <><s>{from}</s> → </> : null}{name}</span>
      {!inside && folder && <span className="git-row-folder"><PathText path={folder} /></span>}
    </div>
    <div role="gridcell" className="git-row-mark" aria-label={about}>{mark}</div>
  </div>;
}
