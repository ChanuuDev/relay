import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import {
  Bot, Compass, ClipboardCopy, Ellipsis, Eye, Inbox, KanbanSquare, Layers, LayoutGrid, Link2, ListChecks, Maximize2, Minus, Move, NotebookText, Plus, Send, Sparkles, Spline, Trash2, TriangleAlert, Undo2, Unlink, Workflow, X, Code2, type LucideIcon,
} from "lucide-react";
import { blueprintCommand, blueprintLabel, blueprintReference, NODE_PORTS, type Blueprint, type BlueprintEdge, type BlueprintNode, type CompiledBlueprint } from "@relay/core";
import { canvasMenu, NodeIcon, nodeSubtitle, PORT_COLORS, type Port } from "../../components/apps/blueprint-canvas";
import type { BlueprintPickerRequest } from "../../components/apps/blueprint-picker";
import { ConfirmDialog } from "../../components/desktop/confirm-dialog";
import { DesktopMenu, type MenuEntry } from "../../components/desktop/menu";
import { NODE_META, PALETTE_NODES, useBlueprints, type BlueprintView } from "../../lib/blueprint";
import { labelOf, type Items, type Note } from "../../lib/notes";
import { bundleKey, openBoard, openSession } from "../../lib/planner";
import type { BriefSession } from "../../lib/queries";
import { closePanel, stay } from "../nav";
import { InfoHead, InfoList, InfoRow, InfoSection } from "../panel";
import { canvas } from "./blueprint-touch";
import { MenuRows } from "./notes";

/* 모바일 블루프린트에서 캔버스 둘레에 놓는 것: 아래의 도구 막대, 고른 노드의 손잡이, 왼쪽의 설계도·노드·메모, 오른쪽의 원문·포트·연결, 출력 미리보기.
   그래프를 고치는 일은 모두 원본 스토어(useBlueprints)와 원본 메뉴(canvasMenu)가 한다. */

const ports = (node: BlueprintNode, side: Port["side"]) => (side === "in" ? NODE_PORTS[node.type].inputs : NODE_PORTS[node.type].outputs);
const isContext = (node: BlueprintNode) => node.type === "prompt" && node.data.kind === "context";
const portName = (node: BlueprintNode, side: Port["side"], id: string) => (side === "out" && isContext(node) ? "상위로" : ports(node, side).find((port) => port.id === id)?.label ?? id);
export const portLabel = (node: BlueprintNode, port: Port) => `${portName(node, port.side, port.portId)} ${port.side === "in" ? "입력" : "출력"}`;
const kindOf = (node: BlueprintNode) => (isContext(node) ? "컨텍스트" : NODE_META[node.type].label);

/* ── 캔버스 위 ─────────────────────────────────────── */

/** 화면 아래의 도구. 손가락 없이도 같은 곳을 볼 수 있다. 눈 단추는 보내지 않고 출력만 보여 준다. */
export function CanvasBar({ blueprint, zoom, selected, compiled, onPreview }: { blueprint: Blueprint; zoom: number; selected: string | null; compiled: CompiledBlueprint; onPreview(): void }) {
  const undoable = useBlueprints((state) => (state.undoStack[blueprint.id]?.length ?? 0) > 0);
  const output = blueprint.graph.nodes.find((node) => node.type === "output");
  const home = selected ?? output?.id ?? blueprint.graph.nodes[0]?.id;
  return <div className="m-canvas-bar" role="toolbar" aria-label="캔버스 도구">
    {undoable && <button type="button" className="m-round m-canvas-undo" aria-label="실행 취소" onClick={() => useBlueprints.getState().undo(blueprint.id)}><Undo2 aria-hidden="true" /></button>}
    <div className="m-canvas-zoom" role="group" aria-label="캔버스 확대·축소">
      <button type="button" aria-label="축소" onClick={() => canvas.current?.zoomBy(-0.15)}><Minus aria-hidden="true" /></button>
      <output data-bp-zoom-label="">{`${Math.round(zoom * 100)}%`}</output>
      <button type="button" aria-label="확대" onClick={() => canvas.current?.zoomBy(0.15)}><Plus aria-hidden="true" /></button>
      <button type="button" aria-label="화면에 맞추기" onClick={() => canvas.current?.fit()}><Maximize2 aria-hidden="true" /></button>
      <button type="button" aria-label={selected ? "선택한 노드로 가기" : "출력 노드로 가기"} disabled={!home} onClick={() => { if (home) canvas.current?.show(home); }}><Compass aria-hidden="true" /></button>
    </div>
    <button type="button" className="m-canvas-eye" aria-label={compiled.warnings.length ? `출력 미리보기, 확인할 것 ${compiled.warnings.length}개` : "출력 미리보기"} onClick={onPreview}><Eye aria-hidden="true" />
      {compiled.warnings.length > 0 && <span className="m-canvas-warn" aria-hidden="true">{compiled.warnings.length}</span>}</button>
  </div>;
}

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-24, 0], ArrowRight: [24, 0], ArrowUp: [0, -24], ArrowDown: [0, 24] };
/** 고른 노드 위의 이동 손잡이와 더보기. 확대율과 상관없이 손가락 크기를 지킨다. */
export function NodeTools({ node, width, moving, onMore, onNudge }: { node: BlueprintNode; width: number; moving: boolean; onMore(at: { x: number; y: number }): void; onNudge(x: number, y: number): void }) {
  const nudge = (event: KeyboardEvent) => { const by = NUDGE[event.key]; if (by) { event.preventDefault(); event.stopPropagation(); onNudge(...by); } };
  return <div className="m-node-tools" style={{ left: node.x + width / 2, top: node.y }} role="group" aria-label="고른 노드" data-moving={moving ? "" : undefined}>
    <button type="button" data-bp-grip="" aria-label="끌어서 노드 옮기기" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight" onKeyDown={nudge}><Move aria-hidden="true" /></button>
    <button type="button" aria-label="노드 더보기" aria-haspopup="menu" onClick={(event) => onMore({ x: event.clientX, y: event.clientY })}><Ellipsis aria-hidden="true" /></button>
  </div>;
}

/** 봇이 받을 글을 그대로 보여 준다. 여기서는 아무것도 보내지 않고, 전달은 오른쪽 패널에서 확인한 뒤에 한다. */
export function OutputPreview({ open, compiled, title, copy, onClose, onDeliver }: { open: boolean; compiled: CompiledBlueprint; title: string; copy(value: string): void | Promise<void>; onClose(): void; onDeliver(): void }) {
  const { notes, sessions, prompts } = compiled.manifest;
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="confirm-overlay" />
      <Dialog.Content className="m-sheet" aria-describedby={undefined}>
        <div className="m-sheet-head"><div><Dialog.Title>출력 미리보기</Dialog.Title><p>{title}</p></div>
          <Dialog.Close asChild><button type="button" className="m-close" aria-label="미리보기 닫기"><X aria-hidden="true" /></button></Dialog.Close></div>
        <div className="m-sheet-scroll">
          <p className="m-sheet-meta">메모 {notes.length} · 세션 {sessions.length} · 지시 {prompts} · 약 {compiled.tokens.toLocaleString()} / {compiled.budget.toLocaleString()} tok</p>
          {compiled.warnings.length > 0 && <ul className="m-sheet-warnings" aria-label="확인할 것">{compiled.warnings.map((warning, index) => <li key={index}><TriangleAlert aria-hidden="true" />{warning.message}</li>)}</ul>}
          <pre className="m-sheet-text">{compiled.markdown}</pre>
        </div>
        <div className="m-sheet-foot">
          <button type="button" className="m-secondary" onClick={() => void copy(compiled.markdown)}><ClipboardCopy aria-hidden="true" />복사</button>
          <button type="button" className="m-primary" onClick={onDeliver}><Send aria-hidden="true" />봇에게 전달…</button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/* ── 왼쪽 패널 ─────────────────────────────────────── */

const VIEWS: Array<{ id: BlueprintView; name: string; icon: LucideIcon }> = [{ id: "canvas", name: "설계도", icon: LayoutGrid }, { id: "inbox", name: "수신함", icon: Inbox }, { id: "bots", name: "봇 목록", icon: Bot }];
/** 설계도 · 받은 전달 · 봇. 목록만 바꾸는 것이라 패널은 열린 채다. 봇은 목록이 본문에 있으므로 패널을 닫는다. */
export function BlueprintViews({ view, unread, onView }: { view: BlueprintView; unread: number; onView(view: BlueprintView): void }) {
  return <div className="m-segments m-views" role="tablist" aria-label="블루프린트 화면 전환">
    {VIEWS.map(({ id, name, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => { if (id === "bots") { onView(id); closePanel(); } else stay(() => onView(id)); }}><Icon aria-hidden="true" />{name}
      {id === "inbox" && unread > 0 && <span className="m-count" aria-label={`안 읽은 응답 ${unread}건`}>{unread}</span>}</button>)}
  </div>;
}

export function BlueprintLists({ blueprints, active, rename, onSelect, onCreate, onRename, onRemove, onAdd, children }: {
  blueprints: Blueprint[]; active: Blueprint | null; rename(blueprint: Blueprint): ReactNode | null; onSelect(id: string): void; onCreate(): void; onRename(id: string): void; onRemove(id: string): void;
  onAdd(type: BlueprintNode["type"]): void; children: ReactNode;
}) {
  const [menu, setMenu] = useState<{ id: string; left: number; top: number; leaving: boolean } | null>(null);
  const [removing, setRemoving] = useState<Blueprint | null>(null);
  const entries: MenuEntry[] = menu ? [
    { kind: "item", id: "rename", label: "이름 바꾸기", onSelect: () => onRename(menu.id) },
    { kind: "item", id: "delete", label: "설계도 지우기", danger: true, onSelect: () => setRemoving(blueprints.find((item) => item.id === menu.id) ?? null) },
  ] : [];
  const openMenu = (id: string, left: number, top: number) => setMenu({ id, left, top, leaving: false });
  // 목록을 줄여 보일 때도 지금 설계도는 늘 보인다.
  const shown = useMemo(() => { const at = blueprints.findIndex((item) => item.id === active?.id); return at > 7 ? [blueprints[at]!, ...blueprints.filter((_, index) => index !== at)] : blueprints; }, [blueprints, active?.id]);
  return <div className="m-list"><div className="m-list-scroll">
    <section aria-label="설계도">
      <div className="m-info-label"><h3>설계도</h3><button type="button" className="m-text" onClick={() => { onCreate(); closePanel(); }}>새 설계도</button></div>
      <InfoList items={shown} empty="아직 설계도가 없습니다." render={(item) => rename(item) ?? <div className="m-bot">
        <button type="button" className="m-row" aria-current={item.id === active?.id ? "true" : undefined} onClick={() => onSelect(item.id)}
          onContextMenu={(event) => { event.preventDefault(); openMenu(item.id, event.clientX, event.clientY); }}>
          <Workflow aria-hidden="true" /><span>{blueprintLabel(item)}<small>노드 {item.graph.nodes.length} · 연결 {item.graph.edges.length}{item.project ? ` · ${item.project}` : ""}</small></span></button>
        <button type="button" className="m-icon" aria-label={`‘${blueprintLabel(item)}’ 더보기`} data-tooltip="더 보기" aria-haspopup="menu" onClick={(event) => openMenu(item.id, event.clientX, event.clientY)}><Ellipsis aria-hidden="true" /></button>
      </div>} />
    </section>
    {active && <section aria-label="노드 추가">
      <div className="m-info-label"><h3>노드 추가</h3></div>
      <div className="m-palette">{PALETTE_NODES.map((type) => <button key={type} type="button" style={{ ["--node-accent" as string]: NODE_META[type].color }} onClick={() => onAdd(type)}><NodeIcon type={type} />{NODE_META[type].short}</button>)}</div>
    </section>}
    {active && children}
    {menu && <DesktopMenu items={entries} position={menu} leaving={menu.leaving} onClose={() => setMenu((now) => now && { ...now, leaving: true })} onExited={() => setMenu((now) => (now?.leaving ? null : now))} />}
    <ConfirmDialog open={removing !== null} title="이 설계도를 지울까요?" description={<>「{removing ? blueprintLabel(removing) : ""}」의 노드와 연결이 모두 지워집니다. 연결했던 메모와 세션은 그대로 남습니다.</>} confirmLabel="지우기"
      onConfirm={() => { if (removing) onRemove(removing.id); }} onClose={() => setRemoving(null)} onCloseFocus={() => document.getElementById("m-open-left")?.focus()} />
  </div></div>;
}

/* ── 오른쪽 패널 ────────────────────────────────────── */

type Context = { blueprint: Blueprint; items: Items; sessions: Map<string, BriefSession>; onOpenNote(id: string): void; onOpenPicker(request: BlueprintPickerRequest): void };
/** 패널에서 고른 노드를 캔버스에서도 보여 준다. 패널은 열어 둔 채다. */
export function pickNode(id: string) { useBlueprints.getState().selectNode(id); canvas.current?.show(id); }

/** 고른 노드의 원문과 포트. 속성 편집기(NodeInspector)가 그 아래에 이어진다. */
export function NodeSource({ node, blueprint, items, sessions, onOpenNote }: { node: BlueprintNode } & Omit<Context, "onOpenPicker">) {
  const info = nodeSubtitle(node, items, sessions);
  const note = node.type === "note" ? items[node.data.noteId] : undefined;
  const session = node.type === "session" ? sessions.get(node.data.sessionId) : undefined;
  const inside = node.type === "folder" && node.data.sourceKind === "folder" && node.data.target ? Object.values(items).filter((item): item is Note => item.kind === "note" && item.parentId === node.data.target) : [];
  const byId = new Map(blueprint.graph.nodes.map((item) => [item.id, item]));
  const nameOf = (id: string) => { const other = byId.get(id); return other ? nodeSubtitle(other, items, sessions).title : "지워진 노드"; };
  const joined = (side: Port["side"], port: string): BlueprintEdge[] => blueprint.graph.edges.filter((edge) => (side === "in" ? edge.target === node.id && edge.targetPort === port : edge.source === node.id && edge.sourcePort === port));
  const all: Array<{ port: Port; edges: BlueprintEdge[]; color: string }> = (["in", "out"] as const).flatMap((side) => ports(node, side).map((port) => ({ port: { side, nodeId: node.id, portId: port.id }, edges: joined(side, port.id), color: PORT_COLORS[isContext(node) && side === "out" ? "context" : port.type] })));
  return <div className="m-node-source">
    <InfoHead icon={<NodeIcon type={node.type} />} title={info.title}>{kindOf(node)} · {info.detail}</InfoHead>
    {note?.kind === "note" && <InfoSection title="원문">
      {note.body.trim() ? <p className="m-source">{note.body.trim().slice(0, 900)}</p> : <p className="m-info-empty">내용이 없는 메모입니다.</p>}
      <ul className="m-rows"><li><InfoRow icon={NotebookText} title="메모에서 열기" onClick={() => onOpenNote(note.id)} /></li></ul>
    </InfoSection>}
    {session && <InfoSection title="원문">
      <p className="m-source">{session.summary || "요약이 없는 세션입니다."}</p>
      <ul className="m-rows"><li><InfoRow icon={Layers} title="세션에서 열기" onClick={() => openSession(session.id)} /></li></ul>
    </InfoSection>}
    {inside.length > 0 && <InfoSection title="들어 있는 메모"><InfoList items={inside} render={(item) => <InfoRow icon={NotebookText} title={labelOf(item)} onClick={() => onOpenNote(item.id)} />} /></InfoSection>}
    <InfoSection title="포트"><ul className="m-rows">{all.map(({ port, edges, color }) => <li key={`${port.side}-${port.portId}`}>
      <InfoRow mark={<span className="m-port" style={{ ["--pin-color" as string]: color }} data-linked={edges.length ? "" : undefined} aria-hidden="true" />} title={portLabel(node, port)} aria-label={`${portLabel(node, port)} 포트에서 잇기`}
        note={edges.length ? edges.map((edge) => nameOf(port.side === "in" ? edge.source : edge.target)).join(" · ") : "눌러서 이을 포트를 고릅니다"} go={false}
        onClick={() => { closePanel(); canvas.current?.show(node.id); canvas.current?.wire(port); }} /></li>)}</ul></InfoSection>
  </div>;
}

/** 원본 우클릭 메뉴의 항목을 줄로 보인다. */
const MENU_ICONS: Record<string, LucideIcon> = { "out-layout": Sparkles, "del-edge": Trash2, "disconnect-out": Unlink };
const iconsOf = (entries: MenuEntry[]) => Object.fromEntries(entries.map(({ id }) => [id, MENU_ICONS[id] ?? (/pick/.test(id) ? ListChecks : /add|ins/.test(id) ? Plus : Link2)]));
const restOf = (entries: MenuEntry[]) => entries.filter((entry) => !["del-node", "open-note", "out-fit", "fit"].includes(entry.id)).map((entry) => (entry.kind === "item" ? { ...entry, danger: entry.id === "del-edge" } : entry));
export function NodeActions({ node, ...context }: { node: BlueprintNode } & Context) {
  const entries = restOf(canvasMenu({ kind: "node", nodeId: node.id }, { ...context, fitView: () => canvas.current?.fit() }));
  return <InfoSection title="연결과 추가"><MenuRows entries={entries} icons={iconsOf(entries)} /></InfoSection>;
}

/** 고른 연결선: 어디에서 어디로 이어졌는지. */
export function EdgeInfo({ edge, ...context }: { edge: BlueprintEdge } & Context) {
  const { blueprint, items, sessions } = context;
  const from = blueprint.graph.nodes.find((node) => node.id === edge.source), to = blueprint.graph.nodes.find((node) => node.id === edge.target);
  if (!from || !to) return null;
  const end = (node: BlueprintNode, side: Port["side"], port: string) => <InfoRow mark={<NodeIcon type={node.type} />} title={nodeSubtitle(node, items, sessions).title} note={`${kindOf(node)} · ${portName(node, side, port)}`} onClick={() => pickNode(node.id)} />;
  const entries = restOf(canvasMenu({ kind: "edge", edgeId: edge.id }, { ...context, fitView: () => canvas.current?.fit() }));
  return <>
    <InfoHead icon={<Spline />} title="연결선">{nodeSubtitle(from, items, sessions).title} → {nodeSubtitle(to, items, sessions).title}</InfoHead>
    <InfoSection title="연결 출처"><ul className="m-rows"><li>{end(from, "out", edge.sourcePort)}</li><li>{end(to, "in", edge.targetPort)}</li></ul></InfoSection>
    <InfoSection title="연결 편집"><MenuRows entries={entries} icons={iconsOf(entries)} /></InfoSection>
  </>;
}

/** 고른 것이 없을 때: 설계도 자체와 도구. */
export function BlueprintInfo({ blueprint, shortId, progress, undoable, copy, children }: {
  blueprint: Blueprint; shortId: string; progress: { total: number; done: number; doing: number } | null; undoable: boolean; copy(value: string): void | Promise<void>; children?: ReactNode;
}) {
  return <>
    <InfoHead icon={<Workflow />} title={blueprintLabel(blueprint)}>노드 {blueprint.graph.nodes.length} · 연결 {blueprint.graph.edges.length}</InfoHead>
    <InfoSection title="설계도 도구"><ul className="m-rows">
      {progress && <li><InfoRow icon={KanbanSquare} title={`태스크 ${progress.done}/${progress.total} 완료`} note={progress.doing ? `진행 중 ${progress.doing}개 · 업무에서 보기` : "업무에서 보기"} onClick={() => openBoard({ bundle: bundleKey("blueprint", blueprint.id) })} /></li>}
      <li><InfoRow icon={Sparkles} title="자동 정렬" note="노드를 연결 차례대로 다시 놓습니다" go={false} onClick={() => { useBlueprints.getState().autoLayout(blueprint.id); closePanel(); requestAnimationFrame(() => canvas.current?.fit()); }} /></li>
      <li><InfoRow icon={Undo2} title="실행 취소" go={false} disabled={!undoable} onClick={() => useBlueprints.getState().undo(blueprint.id)} /></li>
      <li><InfoRow icon={Link2} title="참조 링크 복사" go={false} onClick={() => void copy(blueprintReference(blueprint, shortId))} /></li>
      <li><InfoRow icon={Code2} title="CLI 명령 복사" go={false} onClick={() => void copy(blueprintCommand(blueprint.slug || shortId))} /></li>
      {children}
    </ul></InfoSection>
  </>;
}
