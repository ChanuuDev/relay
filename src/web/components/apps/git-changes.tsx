import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, CircleCheck, Folder, FolderTree, Search, SearchX, X } from "lucide-react";
import { openApp } from "../../lib/app-intent";
import { openLocalFile } from "../../lib/chat-open";
import { copyText, say } from "../../lib/feedback";
import { barePath, fileType, openOnSystem, parentOf, systemLinked } from "../../lib/files";
import { changeAt, fileAt, folderOf, insideRepo, nameOf, useGit, type GitFile, type GitStatus, type RepoRef } from "../../lib/git";
import { CHANGES, rowsOf, stepFile, type Row } from "../../lib/git-rows";
import { captureRows, flipRows, pulse, type FlipSnapshot } from "../../lib/motion";
import { GitRepoInfo, GitScreens } from "../../mobile/screens/git";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import { GitFilePane, type FilePaneHandle } from "./git-file";
import { letterOf } from "./note-find";
import { GitNotice, PathText } from "./git-repos";

/* 변경 보기: 왼쪽은 바뀐 파일, 오른쪽은 고른 파일의 비교. */

/** 이보다 줄이 많으면 보이는 줄만 그린다. */
const WHOLE = 500, SPARE = 12;

type Menu = { file: GitFile; left: number; top: number; anchor: HTMLElement; closing?: boolean };

/** 파일에 할 수 있는 일. 목록의 우클릭과 비교 머리의 「더 보기」, 휴대폰의 오른쪽 패널이 함께 쓴다. find는 비교가 열려 있을 때만 있다. */
function itemsOf(repo: string, { file, change, special }: GitFile, find: (() => void) | null): MenuEntry[] {
  const path = fileAt(repo, file), gone = change === "deleted", system = (action: "open" | "reveal") => void openOnSystem(path, action).catch((error: Error) => say(error.message));
  return [
    { kind: "item", id: "open", label: "파일 열기", disabled: gone || special !== undefined, onSelect: () => openLocalFile(path) },
    { kind: "item", id: "folder", label: "Relay 파일 탐색기에서 보기", disabled: gone, onSelect: () => void openApp("files", { path: parentOf(path) ?? repo, select: path }) },
    ...(systemLinked(path) ? [{ kind: "item" as const, id: "reveal", label: "탐색기에서 보기", disabled: gone, onSelect: () => system("reveal") }] : []),
    { kind: "item", id: "chat", label: "채팅에 붙이기", disabled: gone || special !== undefined, onSelect: () => void openApp("chat", { attach: [{ kind: "file", name: nameOf(file), path }] }) },
    ...(find ? [{ kind: "item" as const, id: "find", label: "비교에서 찾기", disabled: special !== undefined, onSelect: find }] : []),
    { kind: "separator", id: "paths" },
    { kind: "item", id: "copy-path", label: "경로 복사", onSelect: () => void copyText(barePath(path)) },
    { kind: "item", id: "copy-inner", label: "저장소 안의 경로 복사", onSelect: () => void copyText(file) },
  ];
}

export function GitChanges({ repo, status, readAt, stale, focused, phone }: {
  repo: RepoRef; status: GitStatus; /** 목록을 읽은 때 */ readAt: number; /** 앞의 목록을 보이는 동안 난 오류 */ stale: Error | null; focused: boolean;
  /** 휴대폰이면 목록 위에 얹을 도구 줄과 새로 고침 */
  phone: { tools: ReactNode; reload: () => void } | null;
}) {
  const mobile = phone !== null;
  const { files, total } = status, file = useGit((state) => state.file), folders = useGit((state) => state.folders), wanted = useGit((state) => state.wanted), asked = useGit((state) => state.asked);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set()), [filter, setFilter] = useState(""), [menu, setMenu] = useState<Menu | null>(null);
  const rows = useMemo(() => rowsOf(files, { folders, closed, filter }), [files, folders, closed, filter]);
  const pane = useRef<FilePaneHandle>(null), list = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<{ at: 0 | -1; focus: boolean }>({ at: 0, focus: false });

  // 고른 파일이 목록에서 사라지면(커밋했거나 되돌림) 그 자리에 온 파일을 잇는다. 휴대폰은 목록이 첫 화면이므로 저절로 고르지 않는다.
  const spot = useRef(0), names = useMemo(() => rows.flatMap((row) => (row.kind === "file" ? [row.file.file] : [])), [rows]);
  const at = file === null ? -1 : names.indexOf(file);
  if (at >= 0) spot.current = at;
  const shown = files.find((item) => item.file === file) ?? (mobile ? null : files.find((item) => item.file === names[Math.min(spot.current, names.length - 1)]) ?? null);

  const select = (next: string, from: { at: 0 | -1; focus: boolean } = { at: 0, focus: false }) => { setStart(from); useGit.getState().select(next); };
  // 다른 앱에서 파일을 짚어 열었다. 앞서 읽어 둔 목록에 없으면 새로 읽을 때까지 기다린다.
  useEffect(() => {
    if (wanted === null) return;
    const found = changeAt(status, wanted), inner = insideRepo(repo.path, wanted);
    if (!found && readAt < asked) return;
    useGit.setState({ wanted: null });
    if (found) select(found.file);
    else if (inner) say(`${nameOf(inner)}에는 커밋하지 않은 변경이 없습니다.`);
  }, [wanted, repo.path, status, readAt, asked]);

  // 휴대폰에서 보던 파일의 변경이 없어지면(커밋했거나 되돌림) 다른 파일로 바꿔치지 않고 목록으로 돌아간다.
  const gone = mobile && file !== null && wanted === null && !shown;
  useEffect(() => { if (gone) { useGit.getState().select(null); say("보던 파일에 남은 변경이 없습니다."); } }, [gone]);

  /** 다음·이전 변경. 파일의 끝이면 다음·이전 파일로 이어진다. */
  const step = (to: 1 | -1) => {
    if (pane.current?.step(to)) return;
    const next = stepFile(rows, shown?.file ?? null, to);
    if (next === null) say(to === 1 ? "마지막 변경입니다." : "첫 변경입니다.");
    else select(next, { at: to === 1 ? 0 : -1, focus: !mobile });
  };
  const latest = useRef(step);
  latest.current = step;
  // 비교 화면도 F7을 받지만 파일 끝에서 멈춘다. 먼저 받아 다음 파일로 잇는다.
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (event.isComposing || event.altKey || document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) return;
      if (event.key === "F7" && !mod) latest.current(event.shiftKey ? -1 : 1);
      else if (!mod || event.shiftKey || letterOf(event) !== "f" || !pane.current?.find()) return;
      event.preventDefault(); event.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [focused]);
  // 비교가 없는 파일로 넘어가면 앞의 비교에 있던 초점이 갈 곳을 잃는다. 목록에 두어 이어서 고르게 한다(비교가 오면 스스로 가져간다).
  useEffect(() => { if (focused && !mobile && document.activeElement === document.body) list.current?.focus({ preventScroll: true }); }, [shown?.file]);
  // 창을 앞으로 가져오면 화살표로 바로 고를 수 있게 목록에 초점을 둔다.
  useEffect(() => {
    if (!focused || mobile) return;
    const frame = requestAnimationFrame(() => { if (document.activeElement === document.body || document.activeElement?.closest(".dock")) list.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [focused, mobile]);

  // 사람이 묶는 법을 바꾸거나 접고 펼 때만 줄이 움직여 자리를 잇는다. 저절로 새로 읽은 것은 움직이지 않는다.
  const moved = useRef<FlipSnapshot | null>(null);
  const reshape = (change: () => void) => { moved.current = rows.length > WHOLE ? null : captureRows(list.current); change(); };
  useLayoutEffect(() => { const from = moved.current; moved.current = null; flipRows(from, list.current); }, [folders, closed]);
  const toggle = (key: string) => reshape(() => setClosed((now) => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next; }));

  function openMenu(file: GitFile, anchor: HTMLElement, x: number, y: number) {
    const box = anchor.getBoundingClientRect();
    setMenu({ file, anchor, left: x || box.left, top: Math.max(4, Math.min(y || box.bottom, window.innerHeight - 230)) });
  }

  const find = () => requestAnimationFrame(() => pane.current?.find()), info = phone && !shown && <GitRepoInfo repo={repo} status={status} onReload={phone.reload} />;
  if (!files.length) return <>{phone?.tools}<GitNotice icon={<CircleCheck />} title="커밋하지 않은 변경이 없습니다"><p>파일이 바뀌면 여기에 바로 나타납니다.</p></GitNotice>{info}</>;
  const side = <div className="git-side">
      <div className="git-side-head">
        <InputGroup className="git-filter">
          <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
          <InputGroupInput value={filter} aria-label="파일 거르기" placeholder={`바뀐 파일 ${total.toLocaleString()}개`} spellCheck={false} onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "ArrowDown") { event.preventDefault(); list.current?.focus(); } else if (event.key === "Escape" && filter) { event.preventDefault(); event.stopPropagation(); setFilter(""); } }} />
          {filter && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="거르는 말 지우기" onClick={() => setFilter("")}><X aria-hidden="true" /></InputGroupButton></InputGroupAddon>}
        </InputGroup>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="폴더로 묶어 보기" title="폴더로 묶어 보기" aria-pressed={folders} onClick={() => reshape(() => useGit.getState().setFolders(!folders))}><FolderTree aria-hidden="true" /></Button>
      </div>
      <FileList ref={list} rows={rows} current={shown?.file ?? null} mobile={mobile} onSelect={(next) => select(next)} onToggle={toggle} onMenu={openMenu} onEnter={() => pane.current?.focus()} />
      {total > files.length && <p className="git-side-note">파일이 많아 앞의 {files.length.toLocaleString()}개만 보입니다.</p>}
      {stale && <p className="git-side-note" role="status" data-tone="error">새로 읽지 못했습니다. {stale.message}</p>}
    </div>;
  const compare = shown && <GitFilePane ref={pane} repo={repo.path} file={shown} head={status.repo.head} start={start} onStep={step} onMenu={openMenu} actions={phone && itemsOf(repo.path, shown, find)} />;
  return <>
    {phone ? <GitScreens list={<>{phone.tools}{side}</>} compare={compare} />
      : <SplitView name="git" label="바뀐 파일" className="git-layout" defaultWidth={280} minWidth={200} maxWidth={560} minMain={320} side={side}
        main={compare ?? <GitNotice icon={<SearchX />} title="찾는 파일이 없습니다"><p>거르는 말을 지우면 바뀐 파일이 모두 보입니다.</p></GitNotice>} />}
    {info}
    {menu && <DesktopMenu key={`${menu.left}:${menu.top}`} items={itemsOf(repo.path, menu.file, mobile ? null : find)} position={menu} leaving={Boolean(menu.closing)}
      onClose={(focus) => { setMenu({ ...menu, closing: true }); if (focus) menu.anchor.focus({ preventScroll: true }); }} onExited={() => setMenu((now) => (now?.closing ? null : now))} />}
  </>;
}

/** 바뀐 파일의 표. 초점은 표가 갖고 화살표로 줄을 고른다. 줄이 아주 많으면 보이는 줄만 그린다. */
function FileList({ rows, current, mobile, onSelect, onToggle, onMenu, onEnter, ref: box }: {
  rows: readonly Row[]; current: string | null; mobile: boolean; onSelect: (file: string) => void; onToggle: (key: string) => void;
  onMenu: (file: GitFile, anchor: HTMLElement, x: number, y: number) => void; onEnter: () => void; ref: React.RefObject<HTMLDivElement | null>;
}) {
  const [view, setView] = useState({ top: 0, height: 600, line: 27 }), big = rows.length > WHOLE;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // 줄 높이는 글자 크기 설정을 따라 달라지므로 재어서 쓴다.
    const measure = () => { const line = el.querySelector<HTMLElement>(".git-row")?.offsetHeight || 27; setView((now) => (now.height === el.clientHeight && now.line === line && now.top === el.scrollTop ? now : { top: el.scrollTop, height: el.clientHeight, line })); };
    const watch = new ResizeObserver(measure);
    watch.observe(el); measure();
    return () => watch.disconnect();
  }, [box, big]);
  const from = big ? Math.max(0, Math.floor(view.top / view.line) - SPARE) : 0, to = big ? Math.min(rows.length, Math.ceil((view.top + view.height) / view.line) + SPARE) : rows.length;
  const index = rows.findIndex((row) => row.kind === "file" && row.key === current);

  // 고른 줄이 늘 보이게 한다. 묶음 머리 한 줄만큼 여유를 둔다.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || index < 0) return;
    const top = index * view.line, bottom = top + view.line;
    if (top - view.line < el.scrollTop) el.scrollTop = top - view.line;
    else if (bottom + 4 > el.scrollTop + el.clientHeight) el.scrollTop = bottom + 4 - el.clientHeight;
  }, [box, current, index, view.line]);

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

  return <div ref={box} className="git-list" role="grid" aria-label="바뀐 파일" aria-rowcount={rows.length} tabIndex={0} aria-activedescendant={index >= from && index < to ? `git-row-${index}` : undefined}
    onKeyDown={onKeyDown} onContextMenu={onContextMenu} onScroll={big ? (event) => { const { scrollTop, clientHeight } = event.currentTarget; setView((now) => ({ ...now, top: scrollTop, height: clientHeight })); } : undefined}>
    {rows.length === 0 && <p className="git-list-empty">찾는 파일이 없습니다.</p>}
    {from > 0 && <div style={{ height: from * view.line }} aria-hidden="true" />}
    {rows.slice(from, to).map((row, i) => row.kind === "file"
      ? <FileRow key={row.key} id={`git-row-${from + i}`} line={from + i + 1} file={row.file} inside={row.inside} selected={row.key === current} onSelect={onSelect} />
      : <HeadRow key={row.key} line={from + i + 1} row={row} onToggle={onToggle} />)}
    {to < rows.length && <div style={{ height: (rows.length - to) * view.line }} aria-hidden="true" />}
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
