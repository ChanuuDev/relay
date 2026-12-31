import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown, ArrowUp, Copy, Download, FileUp, Folder as FolderIcon, FolderInput, FolderOpen, FolderPlus, ListTodo, PencilRuler, PenLine, Search, SquarePen, Trash2, Workflow, X, type LucideIcon,
} from "lucide-react";
import { DOC_STATUS_NAME, DOC_TYPE_NAME, type NoteMeta } from "@relay/core";
import type { MenuEntry } from "../../components/desktop/menu";
import { AgendaField } from "../../components/apps/agenda-links";
import { fileLabel, isFileNote, noteIcon } from "../../components/apps/note-file-view";
import { formatSize } from "../../lib/files";
import { labelOf, pathOf, type Item, type Items, type Note, type NoteMode } from "../../lib/notes";
import { openTask, taskLabel, TASK_STATUS_LABELS, usePlanner } from "../../lib/planner";
import { linkedNotes } from "../bridge/note-links";
import { useMobileNav } from "../nav";
import { InfoFacts, InfoHead, InfoList, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";

/* 모바일 메모. 트리·편집기·파일 보기는 데스크톱 메모 창과 같은 것이고(components/apps/notes-window.tsx), 여기에는 왼쪽의 열어 둔 메모와 본문 머리, 오른쪽의 메모 정보가 있다. */

/** 문서 유형과 상태(초안·채택 등). 옛 서버라 모르면 보이지 않는다. */
function useNoteMeta(id: string | null): NoteMeta | null {
  const query = useQuery({ queryKey: ["relay", "note-meta"], enabled: id !== null, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const response = await fetch("/api/v1/notes/meta", { cache: "no-store" });
      return response.ok ? ((await response.json()) as { items: NoteMeta[] }).items : [];
    } });
  return useMemo(() => (id ? query.data?.find((item) => item.noteId === id) ?? null : null), [query.data, id]);
}
const metaLabel = (meta: NoteMeta | null) => (meta ? [DOC_TYPE_NAME[meta.docType], meta.docStatus && DOC_STATUS_NAME[meta.docStatus]].filter(Boolean).join(" · ") : "");
const dayOf = (time: number) => new Intl.DateTimeFormat("ko-KR", { ...(new Date(time).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" as const }), month: "long", day: "numeric" }).format(time);
const fullDate = (time: number) => new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" }).format(time);
const iconOf = (item: Item) => (item.kind === "folder" ? FolderIcon : noteIcon(item));

/** 왼쪽 위: 열어 둔 메모. 데스크톱의 탭과 같은 목록이라 어느 쪽에서 닫아도 함께 닫힌다. */
export function OpenNotes({ items, tabs, selected, onOpen, onClose, onMenu }: {
  items: Items; tabs: string[]; selected: string | null; onOpen(id: string): void; onClose(ids: string[]): void; onMenu(id: string, left: number, top: number): void;
}) {
  const shown = tabs.filter((id) => items[id]?.kind === "note");
  if (!shown.length) return null;
  return <section className="m-open-notes" aria-label="열어 둔 메모">
    <div className="m-info-label"><h3>열어 둔 메모</h3>{shown.length > 1 && <button type="button" className="m-text" onClick={() => onClose(shown)}>모두 닫기</button>}</div>
    <ul className="m-rows">{shown.map((id) => { const note = items[id] as Note, Icon = noteIcon(note); return <li key={id} className="m-bot">
      <button type="button" className="m-row" aria-current={id === selected ? "true" : undefined} onClick={() => onOpen(id)} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(id, event.clientX, event.clientY); }}>
        <Icon aria-hidden="true" /><span>{labelOf(note)}<small>{pathOf(items, note.parentId).map((folder) => folder.name).join(" / ") || "모든 메모"}</small></span></button>
      <button type="button" className="m-icon" aria-label={`‘${labelOf(note)}’ 닫기`} data-tooltip="닫기" onClick={() => onClose([id])}><X aria-hidden="true" /></button>
    </li>; })}</ul>
  </section>;
}

/** 본문 제목 위의 유형·상태. */
export function NoteKind({ note }: { note: Note }) {
  const label = metaLabel(useNoteMeta(note.id));
  return label ? <p className="m-chips"><span className="m-chip">{label}</span></p> : null;
}
export function NoteWhere({ note }: { note: Note }) {
  return <div className="m-where"><time dateTime={new Date(note.updatedAt).toISOString()}>{dayOf(note.updatedAt)} 수정</time></div>;
}

/** 본문을 고치는 동안에만 서식 도구를 편다. 서식 목록(팝오버)이나 찾기 칸으로 초점이 옮겨 가도 고치는 중이다. */
export function useEditing() {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const within = (element: Element | null) => Boolean(element?.closest('.m-app[data-app="notes"] :is(.note-sheet, .note-toolbar, .note-find), .format-popover'));
    const enter = (event: FocusEvent) => setEditing(within(event.target as Element));
    const leave = () => setTimeout(() => { if (!within(document.activeElement)) setEditing(false); }, 0);
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", leave);
    return () => { document.removeEventListener("focusin", enter); document.removeEventListener("focusout", leave); };
  }, []);
  return editing;
}

const ACTIONS: Record<string, LucideIcon> = {
  open: FolderOpen, note: SquarePen, folder: FolderPlus, upload: FileUp, rename: PenLine, move: FolderInput, up: ArrowUp, down: ArrowDown, "copy-id": Copy, "add-bp": Workflow, delete: Trash2,
};
/** 데스크톱의 우클릭 메뉴와 같은 항목을 줄로 보인다. */
export function MenuRows({ entries, icons = ACTIONS }: { entries: MenuEntry[]; icons?: Record<string, LucideIcon> }) {
  return <ul className="m-rows">{entries.map((entry) => (entry.kind === "separator" || entry.kind === "label" ? null
    : <li key={entry.id}><InfoRow icon={icons[entry.id]} title={entry.label} go={false} disabled={entry.disabled} tone={entry.danger || entry.id === "delete" ? "danger" : undefined} onClick={entry.onSelect} /></li>))}</ul>;
}

/** 오른쪽: 보기 설정. 편집기(note-editor.tsx)가 제 상태를 넘긴다. */
export type NoteTools = { mode: NoteMode; setMode(mode: NoteMode): void; find(): void; download(): void; leading: number; leadings: readonly number[]; setLeading(value: number): void };
export function NoteView({ tools, onSketch }: { tools: NoteTools; onSketch(): void }) {
  return <PanelSlot side="right"><div className="m-after"><InfoSection title="보기">
    <div className="m-segments" role="group" aria-label="보기">
      <button type="button" aria-pressed={tools.mode === "rich"} onClick={() => tools.setMode("rich")}>서식</button>
      <button type="button" aria-pressed={tools.mode === "source"} onClick={() => tools.setMode("source")}>Markdown</button>
    </div>
    <label className="m-field-row"><span>줄간격</span><select value={tools.leading} onChange={(event) => tools.setLeading(Number(event.target.value))}>{tools.leadings.map((value) => <option key={value} value={value}>{value}%</option>)}</select></label>
    <ul className="m-rows">
      <li><InfoRow icon={Search} title="본문에서 찾기" go={false} onClick={tools.find} /></li>
      <li><InfoRow icon={PencilRuler} title="스케치로 열기" go={false} onClick={onSketch} /></li>
      <li><InfoRow icon={Download} title="Markdown 파일로 저장" go={false} onClick={tools.download} /></li>
    </ul>
  </InfoSection></div></PanelSlot>;
}

/** 상단 제목과 오른쪽의 메모·폴더 정보. */
export function NoteInfo({ items, current, entries, graph, onOpen }: { items: Items; current: Item | undefined; entries: MenuEntry[]; graph: boolean; onOpen(id: string): void }) {
  const open = useMobileNav((state) => state.panel === "right");
  const meta = useNoteMeta(current?.kind === "note" ? current.id : null);
  const path = current ? pathOf(items, current.parentId) : [];
  const id = current?.id;
  // 이어진 메모는 모든 본문을 훑으므로 패널을 열었을 때만 찾는다.
  const links = useMemo(() => (open && id ? linkedNotes(items, id) : { to: [], from: [] }), [open, id, items]);
  const tasks = usePlanner((state) => state.tasks);
  const used = useMemo(() => (id ? Object.values(tasks).filter((task) => task.design === id || task.notes.includes(id)).sort((a, b) => b.updatedAt - a.updatedAt) : []), [tasks, id]);
  const inside = useMemo(() => (current?.kind === "folder" ? Object.values(items).filter((item) => item.parentId === current.id) : []), [items, current]);
  const where = path.map((folder) => folder.name).join(" / ") || "모든 메모";
  const query = useMobileNav((state) => state.query);
  const heading = <Heading title={graph ? "메모 그래프" : query.trim() ? "메모 검색" : current?.kind === "folder" ? current.name : current ? "메모" : "메모 홈"} subtitle="" />;
  if (!current) return heading;
  const Icon = iconOf(current);
  const row = (item: Item, note: string) => { const Mark = iconOf(item); return <InfoRow mark={<Mark aria-hidden="true" />} title={labelOf(item)} note={note} onClick={() => onOpen(item.id)} />; };
  const linked = [...links.to.map((item) => ({ item, note: "이 메모가 가리킴" })), ...links.from.map((item) => ({ item, note: "이 메모를 가리킴" }))];
  return <>
    {heading}
    <PanelSlot side="right" title={current.kind === "folder" ? "폴더 정보" : "메모 정보"}>
      <InfoHead icon={<Icon />} title={labelOf(current)}>{where}</InfoHead>
      {current.kind === "note" && <InfoSection title="연결된 항목">
        <InfoList items={[...linked.map(({ item, note }) => () => row(item, note)), ...used.map((task) => () => <InfoRow icon={ListTodo} title={taskLabel(task)} note={`태스크 · ${TASK_STATUS_LABELS[task.status]}`} onClick={() => openTask(task.id)} />)]}
          render={(draw) => draw()} empty="이어진 메모나 태스크가 없습니다." />
      </InfoSection>}
      {current.kind === "note" && open && <AgendaField key={current.id} target={{ kind: "note", id: current.id, title: labelOf(current) }} frame={(field) => <InfoSection title="관련 주제">{field}</InfoSection>} />}
      <InfoSection title="정보"><InfoFacts items={[
        ["위치", where],
        current.kind === "note" && ["형식", isFileNote(current) ? fileLabel(current) : "Markdown 메모"],
        meta && ["유형", DOC_TYPE_NAME[meta.docType]], meta?.docStatus && ["상태", DOC_STATUS_NAME[meta.docStatus]], meta?.project ? ["프로젝트", meta.project] : null,
        current.kind === "folder" && ["들어 있는 것", `폴더 ${inside.filter((item) => item.kind === "folder").length}개 · 메모 ${inside.filter((item) => item.kind === "note").length}개`],
        current.kind === "note" && (current.file && current.file.format !== "text" ? ["크기", formatSize(current.file.size)] : ["글자 수", current.body.length.toLocaleString("ko-KR")]),
        current.kind === "note" && ["고친 때", fullDate(current.updatedAt)], ["만든 때", fullDate(current.createdAt)],
      ]} /></InfoSection>
      <InfoSection title={current.kind === "folder" ? "폴더 관리" : "메모 관리"}><MenuRows entries={entries} /></InfoSection>
    </PanelSlot>
  </>;
}
