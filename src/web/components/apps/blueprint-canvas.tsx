import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import {
  AlertTriangle, Compass, Ellipsis, FileText, Filter, Folder as FolderIcon, FolderTree, Maximize2, MessageSquareText,
  Minus, Network, Plus, Search, Send, Sparkles, StickyNote, Terminal, Trash2, X,
} from "lucide-react";
import {
  canConnect, NODE_PORTS, PROMPT_KIND_LABELS, GROUP_PRIORITY_LABELS, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintNode, type BlueprintNodeType,
  type BlueprintPortType, type BlueprintWarning, type CompiledBlueprint,
} from "@relay/core";
import { Button } from "../ui/button";
import { DesktopMenu, type MenuEntry } from "../desktop/menu";
import { NODE_META, useBlueprints } from "../../lib/blueprint";
import { labelOf, previewOf, type Items } from "../../lib/notes";
import type { BriefSession } from "../../lib/queries";
import type { BlueprintPickerRequest } from "./blueprint-picker";
import { useMobileApp } from "../../mobile/slots";
import { canvas, crowded, portsNear, useCanvasTouch, useCanvasView, worldAt, type Point } from "../../mobile/screens/blueprint-touch";
import { CanvasBar, NodeTools, portLabel } from "../../mobile/screens/blueprint-parts";

export const NODE_WIDTH = 268;
const PIN_TOP = 48;
const PIN_STEP = 24;

export const PORT_COLORS: Record<BlueprintPortType, string> = {
  context: "#38bdf8",
  directive: "#f59e0b",
  blueprint: "#10b981",
};

function pinPoint(node: BlueprintNode, side: "in" | "out", portId: string): { x: number; y: number } {
  const layout = NODE_PORTS[node.type];
  const list = side === "in" ? layout.inputs : layout.outputs;
  const idx = Math.max(0, list.findIndex((p) => p.id === portId));
  return {
    x: side === "in" ? node.x : node.x + NODE_WIDTH,
    y: node.y + PIN_TOP + idx * PIN_STEP,
  };
}

function bezierPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(54, Math.min(220, Math.abs(x2 - x1) * 0.52));
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function NodeIcon({ type }: { type: BlueprintNodeType }) {
  switch (type) {
    case "note": return <FileText aria-hidden="true" />;
    case "folder": return <FolderIcon aria-hidden="true" />;
    case "session": return <Terminal aria-hidden="true" />;
    case "prompt": return <MessageSquareText aria-hidden="true" />;
    case "group": return <FolderTree aria-hidden="true" />;
    case "filter": return <Filter aria-hidden="true" />;
    case "graph_expand": return <Network aria-hidden="true" />;
    case "query": return <Search aria-hidden="true" />;
    case "output": return <Send aria-hidden="true" />;
  }
}

export function nodeSubtitle(node: BlueprintNode, items: Items, sessions: Map<string, BriefSession>): { title: string; detail: string } {
  switch (node.type) {
    case "note": {
      const item = node.data.noteId ? items[node.data.noteId] : undefined;
      // 가리키던 메모가 지워진 노드는 아직 고르지 않은 노드와 다르게 알린다.
      const lost = !item && Boolean(node.data.noteId) && Object.keys(items).length > 0;
      const title = item ? labelOf(item) : lost ? "찾을 수 없는 메모" : "메모 선택 필요";
      const excerpt = item?.kind === "note" ? previewOf(item) : "";
      const mode = node.data.mode === "ref" ? "ID 참조" : node.data.mode === "full" ? "본문" : node.data.mode === "summary" ? "요약" : `절: ${node.data.heading || "?"}`;
      return { title, detail: item ? (excerpt ? `${mode} · ${excerpt}` : mode) : lost ? "지워졌습니다. 오른쪽에서 다시 고르세요" : "오른쪽에서 메모를 고르세요" };
    }
    case "folder": {
      const maxLabel = node.data.maxNotes ? `최대 ${node.data.maxNotes}건` : "전체";
      if (node.data.sourceKind === "tag") {
        const tag = node.data.target ? (node.data.target.startsWith("#") ? node.data.target : `#${node.data.target}`) : "#태그 미지정";
        return { title: tag, detail: maxLabel };
      }
      const folder = node.data.target ? items[node.data.target] : undefined;
      return { title: folder ? labelOf(folder) : node.data.target && Object.keys(items).length ? "찾을 수 없는 폴더" : "폴더 선택 필요", detail: `${node.data.recursive ? "하위 포함" : "직속만"} · ${maxLabel}` };
    }
    case "session": {
      const s = node.data.sessionId ? sessions.get(node.data.sessionId) : undefined;
      return { title: s?.sessionName || (node.data.sessionId ? node.data.sessionId.slice(0, 12) : "세션 선택 필요"), detail: s ? `${s.agent}${node.data.includeHistory ? " · 이력 포함" : ""}${node.data.includeChain ? " · 체인" : ""}` : "세션을 선택하세요" };
    }
    case "prompt":
      return {
        title: node.data.title.trim() || PROMPT_KIND_LABELS[node.data.kind],
        detail: node.data.text.trim().slice(0, 56) || (node.data.kind === "context" ? "간단한 컨텍스트 메모를 입력하세요" : "지시문을 입력하세요"),
      };
    case "group":
      return {
        title: node.data.heading.trim() || "주제 박스",
        detail: `${GROUP_PRIORITY_LABELS[node.data.priority]}${node.data.budgetTokens ? ` · ${node.data.budgetTokens} tok` : ""}`,
      };
    case "filter": {
      const parts: string[] = [];
      if (node.data.excludeSuperseded) parts.push("대체 제외");
      if (node.data.docStatuses?.length) parts.push(node.data.docStatuses.join(","));
      if (node.data.docTypes?.length) parts.push(node.data.docTypes.join(","));
      if (node.data.recentDays) parts.push(`${node.data.recentDays}일 이내`);
      return { title: "조건 필터", detail: parts.join(" · ") || "모든 문서 통과" };
    }
    case "graph_expand":
      return { title: `${node.data.depth}단계 이웃 확장`, detail: `${node.data.semantic ? "의미+링크" : "링크만"} · ${node.data.budgetTokens} tok` };
    case "query":
      return { title: node.data.query.trim() || "검색어 입력 필요", detail: `동적 검색 · 최대 ${node.data.limit}건` };
    case "output":
      return {
        title: "설계도 출력",
        detail: `${node.data.contentMode === "full" ? "트리 + 본문" : "계층 ID 트리"} · 예산 ${node.data.budgetTokens.toLocaleString()} tok${node.data.workflow === "plan" ? " · Task 절차" : ""}`,
      };
  }
}

type DragWire = {
  fromSide: "in" | "out";
  nodeId: string;
  portId: string;
  portType: BlueprintPortType;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
};

type MenuTarget =
  | { kind: "board"; worldX: number; worldY: number }
  | { kind: "node"; nodeId: string }
  | { kind: "edge"; edgeId: string };
/** 핀 하나. side는 노드에서 본 방향이다. */
export type Port = { side: "in" | "out"; nodeId: string; portId: string };
type CanvasMenu = { id: number; left: number; top: number } & (MenuTarget
  /** 손가락 아래에 포트가 여럿 겹쳤을 때 고르는 목록(모바일). from이면 출발 포트, to면 도착 포트다. */
  | { kind: "ports"; ports: Port[]; role: "from" | "to" });

/** 손가락으로 잡은 것: 고른 노드의 이동 손잡이 또는 포트. */
type Held = { kind: "node"; node: BlueprintNode } | { kind: "port"; port: Port };

/** 우클릭(모바일은 길게 누르기·더보기·오른쪽 패널) 메뉴 항목 구성: 보드 빈 곳 · 노드 · 연결선 */
export function canvasMenu(menu: MenuTarget, { blueprint, items, sessions, fitView, onOpenNote, onOpenPicker }: {
  blueprint: Blueprint; items: Items; sessions: Map<string, BriefSession>; fitView(): void; onOpenNote: (noteId: string) => void; onOpenPicker: (request: BlueprintPickerRequest) => void;
}): MenuEntry[] {
  const { addNode, autoLayout, insertNodeOnEdge, removeEdge, removeNode, retargetNodeOutput } = useBlueprints.getState();
  const outputNode = blueprint.graph.nodes.find((n) => n.type === "output");

  if (menu.kind === "board") {
    const x = Math.round(menu.worldX - NODE_WIDTH / 2);
    const y = Math.round(menu.worldY - 40);
    const itemsList: MenuEntry[] = [
      { kind: "item", id: "add-group", label: "빈 그룹 추가", onSelect: () => addNode(blueprint.id, "group", { x, y }) },
      { kind: "item", id: "add-blank-ctx", label: "빈 컨텍스트 추가", onSelect: () => addNode(blueprint.id, "prompt", { x, y, data: { kind: "context", title: "새 컨텍스트", text: "" } }) },
      { kind: "item", id: "add-prompt", label: "지시문 추가", onSelect: () => addNode(blueprint.id, "prompt", { x, y }) },
    ];
    if (outputNode) {
      itemsList.push(
        { kind: "separator", id: "sep-board-pick" },
        { kind: "item", id: "pick-must", label: "필수 기준 선택…", onSelect: () => onOpenPicker({ kind: "must", targetNodeId: outputNode.id, targetPort: "must" }) },
        { kind: "item", id: "pick-sessions", label: "작업 세션 선택…", onSelect: () => onOpenPicker({ kind: "sessions", targetNodeId: outputNode.id, targetPort: "sessions" }) },
        { kind: "item", id: "pick-context", label: "참고 컨텍스트 선택…", onSelect: () => onOpenPicker({ kind: "context", targetNodeId: outputNode.id, targetPort: "context" }) },
      );
    }
    itemsList.push(
      { kind: "separator", id: "sep-board-nodes" },
      { kind: "item", id: "add-note", label: "메모 노드 추가", onSelect: () => addNode(blueprint.id, "note", { x, y }) },
      { kind: "item", id: "add-folder", label: "폴더·태그 노드 추가", onSelect: () => addNode(blueprint.id, "folder", { x, y }) },
      { kind: "item", id: "add-session", label: "세션 노드 추가", onSelect: () => addNode(blueprint.id, "session", { x, y }) },
      { kind: "separator", id: "sep-board" },
      { kind: "item", id: "layout", label: "자동 정렬", onSelect: () => autoLayout(blueprint.id) },
      { kind: "item", id: "fit", label: "화면에 맞추기", onSelect: () => fitView() },
    );
    return itemsList;
  }

  if (menu.kind === "edge") {
    return [
      { kind: "item", id: "ins-group", label: "사이에 빈 그룹 끼워 넣기", onSelect: () => insertNodeOnEdge(blueprint.id, menu.edgeId, "group") },
      { kind: "item", id: "ins-ctx", label: "사이에 빈 컨텍스트 끼워 넣기", onSelect: () => insertNodeOnEdge(blueprint.id, menu.edgeId, "prompt", { kind: "context", title: "새 컨텍스트", text: "" }) },
      { kind: "item", id: "ins-prompt", label: "사이에 지시문 끼워 넣기", onSelect: () => insertNodeOnEdge(blueprint.id, menu.edgeId, "prompt") },
      { kind: "item", id: "ins-note", label: "사이에 메모 끼워 넣기", onSelect: () => insertNodeOnEdge(blueprint.id, menu.edgeId, "note") },
      { kind: "separator", id: "sep-edge" },
      { kind: "item", id: "del-edge", label: "연결 끊기", danger: true, onSelect: () => removeEdge(blueprint.id, menu.edgeId) },
    ];
  }

  const node = blueprint.graph.nodes.find((n) => n.id === menu.nodeId);
  if (!node) return [];
  const info = nodeSubtitle(node, items, sessions);
  const meta = NODE_META[node.type];
  const kindShort = node.type === "prompt" && node.data.kind === "context" ? "컨텍스트" : meta.short;

  if (node.type === "output") {
    return [
      { kind: "label", id: "lbl-out", label: "설계도 출력" },
      { kind: "item", id: "out-pick-must", label: "필수 기준 선택…", onSelect: () => onOpenPicker({ kind: "must", targetNodeId: node.id, targetPort: "must" }) },
      { kind: "item", id: "out-pick-sessions", label: "작업 세션 선택…", onSelect: () => onOpenPicker({ kind: "sessions", targetNodeId: node.id, targetPort: "sessions" }) },
      { kind: "item", id: "out-pick-context", label: "참고 컨텍스트 선택…", onSelect: () => onOpenPicker({ kind: "context", targetNodeId: node.id, targetPort: "context" }) },
      { kind: "separator", id: "sep-out-add" },
      { kind: "item", id: "out-add-group", label: "여기에 빈 그룹 추가", onSelect: () => addNode(blueprint.id, "group", { attachTo: { nodeId: node.id, portId: "must" } }) },
      { kind: "item", id: "out-add-ctx", label: "여기에 빈 컨텍스트 추가", onSelect: () => addNode(blueprint.id, "prompt", { data: { kind: "context", title: "새 컨텍스트", text: "" }, attachTo: { nodeId: node.id, portId: "context" } }) },
      { kind: "separator", id: "sep-out" },
      { kind: "item", id: "out-layout", label: "자동 정렬", onSelect: () => autoLayout(blueprint.id) },
      { kind: "item", id: "out-fit", label: "화면에 맞추기", onSelect: () => fitView() },
    ];
  }

  const entries: MenuEntry[] = [{ kind: "label", id: `lbl-${node.id}`, label: `${kindShort}: ${info.title}` }];
  if (node.type === "note" && node.data.noteId && items[node.data.noteId]) {
    entries.push({ kind: "item", id: "open-note", label: "메모 앱에서 열기", onSelect: () => onOpenNote(node.data.noteId) });
  }
  if (node.type === "session") {
    entries.push({ kind: "item", id: "pick-sess-node", label: "작업 세션 목록에서 선택…", onSelect: () => onOpenPicker({ kind: "assign-session", sessionNodeId: node.id }) });
  }
  if (node.type === "group") {
    const grpLabel = node.data.heading.trim() || "새 그룹";
    entries.push(
      { kind: "item", id: "grp-pick", label: "이 그룹에 메모·세션 선택해 넣기…", onSelect: () => onOpenPicker({ kind: "group", targetNodeId: node.id, targetLabel: grpLabel }) },
      { kind: "item", id: "grp-add-ctx", label: "이 그룹에 빈 컨텍스트 추가", onSelect: () => addNode(blueprint.id, "prompt", { data: { kind: "context", title: "새 컨텍스트", text: "" }, attachTo: { nodeId: node.id } }) },
      { kind: "item", id: "grp-add-sub", label: "이 그룹에 하위 그룹 추가", onSelect: () => addNode(blueprint.id, "group", { attachTo: { nodeId: node.id } }) },
      { kind: "item", id: "grp-add-prompt", label: "이 그룹에 지시문 추가", onSelect: () => addNode(blueprint.id, "prompt", { attachTo: { nodeId: node.id } }) },
      { kind: "item", id: "grp-add-note", label: "이 그룹에 메모 노드 추가", onSelect: () => addNode(blueprint.id, "note", { attachTo: { nodeId: node.id } }) },
    );
  }

  const withoutOwn = blueprint.graph.edges.filter((e) => e.source !== node.id);
  const outPort = NODE_PORTS[node.type].outputs[0]?.id ?? "out";
  const groupTargets = blueprint.graph.nodes
    .filter((n): n is Extract<BlueprintNode, { type: "group" }> => n.type === "group" && n.id !== node.id)
    .filter((g) => canConnect(blueprint.graph.nodes, withoutOwn, node.id, outPort, g.id, "in").ok);

  const hasOutgoing = blueprint.graph.edges.some((e) => e.source === node.id);

  if (groupTargets.length || outputNode || hasOutgoing) {
    entries.push({ kind: "separator", id: "sep-conn" });
    for (const g of groupTargets.slice(0, 8)) {
      const gName = g.data.heading.trim() || "새 그룹";
      entries.push({
        kind: "item",
        id: `to-grp-${g.id}`,
        label: `그룹 「${gName}」에 넣기`,
        onSelect: () => retargetNodeOutput(blueprint.id, node.id, g.id, "in"),
      });
    }
    if (outputNode) {
      if (node.type === "session") {
        entries.push({
          kind: "item",
          id: "to-out-sessions",
          label: "출력(작업 세션)에 연결",
          onSelect: () => retargetNodeOutput(blueprint.id, node.id, outputNode.id, "sessions"),
        });
      }
      entries.push({
        kind: "item",
        id: "to-out-must",
        label: "출력(필수 기준)에 연결",
        onSelect: () => retargetNodeOutput(blueprint.id, node.id, outputNode.id, "must"),
      });
      entries.push({
        kind: "item",
        id: "to-out-ctx",
        label: "출력(참고 컨텍스트)에 연결",
        onSelect: () => retargetNodeOutput(blueprint.id, node.id, outputNode.id, "context"),
      });
    }
    if (hasOutgoing) {
      entries.push({
        kind: "item",
        id: "disconnect-out",
        label: "상위 연결 끊기",
        onSelect: () => retargetNodeOutput(blueprint.id, node.id, null),
      });
    }
  }

  entries.push(
    { kind: "separator", id: "sep-del" },
    { kind: "item", id: "del-node", label: "블루프린트에서 삭제", danger: true, onSelect: () => removeNode(blueprint.id, node.id) },
  );
  return entries;
}

export function BlueprintCanvas({
  blueprint,
  items,
  sessions,
  compiled,
  onOpenNote,
  onOpenPicker,
  onPreview,
}: {
  blueprint: Blueprint;
  items: Items;
  sessions: Map<string, BriefSession>;
  compiled: CompiledBlueprint;
  onOpenNote: (noteId: string) => void;
  onOpenPicker: (request: BlueprintPickerRequest) => void;
  /** 모바일 하단의 출력 미리보기 단추. */
  onPreview: () => void;
}) {
  const selectedNodeId = useBlueprints((s) => s.selectedNodeId);
  const selectedEdgeId = useBlueprints((s) => s.selectedEdgeId);
  const selectNode = useBlueprints((s) => s.selectNode);
  const selectEdge = useBlueprints((s) => s.selectEdge);
  const moveNode = useBlueprints((s) => s.moveNode);
  const snapshotUndo = useBlueprints((s) => s.snapshotUndo);
  const updateNodeData = useBlueprints((s) => s.updateNodeData);
  const removeNode = useBlueprints((s) => s.removeNode);
  const connectEdge = useBlueprints((s) => s.connectEdge);
  const retargetNodeOutput = useBlueprints((s) => s.retargetNodeOutput);
  const removeEdge = useBlueprints((s) => s.removeEdge);
  const addNode = useBlueprints((s) => s.addNode);
  const insertNodeOnEdge = useBlueprints((s) => s.insertNodeOnEdge);
  const setViewport = useBlueprints((s) => s.setViewport);

  // 모바일 화면에서는 같은 노드와 선을 그리고 손가락 입력과 도구의 자리만 바꾼다(src/web/mobile/screens/blueprint-touch.ts).
  const touch = useMobileApp() !== null;
  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState(() => ({
    x: blueprint.graph.viewport?.x ?? 36,
    y: blueprint.graph.viewport?.y ?? 24,
    zoom: blueprint.graph.viewport?.zoom ?? 1,
  }));
  const [wire, setWire] = useState<DragWire | null>(null);
  const [wireMessage, setWireMessage] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dragAttachTargetId, setDragAttachTargetId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<CanvasMenu | null>(null);
  const [ctxLeaving, setCtxLeaving] = useState(false);
  const ctxLeavingRef = useRef(false);

  const view = useCanvasView({ on: touch, id: blueprint.id, stage: stageRef, world: worldRef, pan, setPan });
  /** 손가락으로 끌고 있는 노드의 자리. 놓을 때 한 번 확정하므로 그래프는 그때까지 그대로다. */
  const [ghost, setGhost] = useState<Point & { nodeId: string } | null>(null);
  /** 안쪽 칸과 단추를 쓸 수 있는 노드. 고르고 한 박자 뒤에 열어, 두 번 탭이 입력 칸에 걸리지 않게 한다. */
  const [liveNodeId, setLiveNodeId] = useState<string | null>(null);
  useEffect(() => {
    if (!touch) return;
    setLiveNodeId(null);
    const timer = setTimeout(() => setLiveNodeId(selectedNodeId), 320);
    return () => clearTimeout(timer);
  }, [touch, selectedNodeId]);

  const panDrag = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodeDrag = useRef<{ nodeId: string; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const nodes = useMemo(() => (ghost ? blueprint.graph.nodes.map((n) => (n.id === ghost.nodeId ? { ...n, x: ghost.x, y: ghost.y } : n)) : blueprint.graph.nodes), [blueprint.graph.nodes, ghost]);
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const noteShorts = useMemo(() => shortBlueprintRefs(Object.keys(items)), [items]);
  const childCountByNode = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of blueprint.graph.edges) counts.set(e.target, (counts.get(e.target) ?? 0) + 1);
    return counts;
  }, [blueprint.graph.edges]);
  const warningsByNode = useMemo(() => {
    const map = new Map<string, BlueprintWarning[]>();
    for (const w of compiled.warnings) {
      if (!w.nodeId) continue;
      map.set(w.nodeId, [...(map.get(w.nodeId) ?? []), w]);
    }
    return map;
  }, [compiled.warnings]);

  const toWorld = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return worldAt(view.view.current, { x: clientX - rect.left, y: clientY - rect.top });
  };

  function showWireNotice(msg: string) {
    setWireMessage(msg);
    setTimeout(() => setWireMessage((cur) => (cur === msg ? null : cur)), 2400);
  }

  function openCtxMenu(next: CanvasMenu) {
    ctxLeavingRef.current = false;
    setCtxLeaving(false);
    setCtxMenu(next);
  }
  function closeCtxMenu() {
    if (!ctxMenu || ctxLeavingRef.current) return;
    ctxLeavingRef.current = true;
    setCtxLeaving(true);
    // 도착 포트를 고르지 않고 닫으면 잇던 선도 거둔다.
    if (ctxMenu.kind === "ports" && ctxMenu.role === "to") setWire(null);
  }
  function ctxMenuExited() {
    if (!ctxLeavingRef.current) return;
    ctxLeavingRef.current = false;
    setCtxMenu(null);
    setCtxLeaving(false);
  }

  function findDropGroupUnderPointer(draggedNodeId: string, clientX: number, clientY: number): string | null {
    const srcNode = nodeMap.get(draggedNodeId);
    if (!srcNode || srcNode.type === "output") return null;
    const stage = stageRef.current;
    if (!stage) return null;
    const withoutOwn = blueprint.graph.edges.filter((e) => e.source !== draggedNodeId);
    const outPort = NODE_PORTS[srcNode.type].outputs[0]?.id ?? "out";
    for (const el of Array.from(stage.querySelectorAll<HTMLElement>(".bp-node[data-node-id]"))) {
      const targetId = el.dataset.nodeId;
      if (!targetId || targetId === draggedNodeId) continue;
      const targetNode = nodeMap.get(targetId);
      if (!targetNode || (targetNode.type !== "group" && targetNode.type !== "output")) continue;
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        const portId = targetNode.type === "output"
          ? (srcNode.type === "prompt" ? (srcNode.data.kind === "context" ? "context" : "directive") : srcNode.type === "session" ? "sessions" : srcNode.type === "group" ? "must" : "context")
          : "in";
        if (canConnect(blueprint.graph.nodes, withoutOwn, draggedNodeId, outPort, targetId, portId).ok) return targetId;
      }
    }
    return null;
  }

  const spanOf = (a: Port, b: Port) => (a.side === "out" ? { from: a, to: b } : { from: b, to: a });
  function link(a: Port, b: Port) {
    setWire(null);
    if (a.side === b.side) return;
    const { from, to } = spanOf(a, b);
    const res = connectEdge(blueprint.id, from.nodeId, from.portId, to.nodeId, to.portId);
    if (!res.ok && res.reason) showWireNotice(res.reason);
  }
  const fits = (a: Port, b: Port): boolean => {
    if (a.side === b.side) return false;
    const { from, to } = spanOf(a, b);
    return canConnect(blueprint.graph.nodes, blueprint.graph.edges, from.nodeId, from.portId, to.nodeId, to.portId).ok;
  };
  const wirePort = (from: DragWire): Port => ({ side: from.fromSide, nodeId: from.nodeId, portId: from.portId });
  function finishWire(side: "in" | "out", nodeId: string, portId: string) {
    if (wire) link(wirePort(wire), { side, nodeId, portId });
  }
  /** 이 포트에서 선을 잇기 시작한다. 끌고 있지 않으면(to 없음) 다음에 누르는 포트가 도착이다. */
  function startWire({ side, nodeId, portId }: Port, to?: Point) {
    const node = nodeMap.get(nodeId);
    const type = node && (side === "in" ? NODE_PORTS[node.type].inputs : NODE_PORTS[node.type].outputs).find((port) => port.id === portId)?.type;
    if (!node || !type) return;
    const pt = pinPoint(node, side, portId), end = to ?? pt;
    setWire({ fromSide: side, nodeId, portId, portType: type, startX: pt.x, startY: pt.y, currX: end.x, currY: end.y });
  }

  const portsAt = (at: Point) => (stageRef.current ? portsNear(stageRef.current, at, view.view.current.zoom) : []);
  const samePort = (a: Port, b: Port) => a.side === b.side && a.nodeId === b.nodeId && a.portId === b.portId;
  const askPort = (ports: Port[], role: "from" | "to", at: Point) => openCtxMenu({ id: Date.now(), kind: "ports", ports, role, left: at.x, top: at.y });
  /** 손가락이 닿은 포트로 잇는다. 겹쳤으면 이을 수 있는 것만 물어보고, 이을 수 없으면 원본 검증의 까닭을 보인다. 닿은 포트가 없으면 false. */
  function landOn(from: Port, at: Point): boolean {
    const near = portsAt(at).filter((port) => !samePort(port, from));
    if (!near.length) return false;
    const open = near.filter((port) => fits(from, port));
    if (!open.length) link(from, near.find((port) => port.side !== from.side) ?? near[0]!);
    else if (crowded(open).length > 1) { startWire(from, toWorld(at.x, at.y)); askPort(crowded(open), "to", at); }
    else link(from, open[0]!);
    return true;
  }
  const moved = (node: BlueprintNode, by: Point): Point => ({ x: node.x + by.x / view.view.current.zoom, y: node.y + by.y / view.view.current.zoom });
  useCanvasTouch<Held>({ on: touch, stage: stageRef, canvasView: view, targets: {
    grab(target, at) {
      const node = target.closest("[data-bp-grip]") && selectedNodeId ? nodeMap.get(selectedNodeId) : undefined;
      if (node) return { kind: "node", node };
      const port = portsAt(at)[0];
      if (!port) return null;
      startWire(port, toWorld(at.x, at.y));
      return { kind: "port", port };
    },
    move(held, at, by) {
      if (held.kind === "port") { const to = toWorld(at.x, at.y); setWire((cur) => (cur ? { ...cur, currX: to.x, currY: to.y } : null)); return; }
      setGhost({ nodeId: held.node.id, ...moved(held.node, by) });
      setDragAttachTargetId(findDropGroupUnderPointer(held.node.id, at.x, at.y));
    },
    drop(held, at, by) {
      if (held.kind === "port") { if (!landOn(held.port, at)) setWire(null); return; }
      const into = findDropGroupUnderPointer(held.node.id, at.x, at.y), to = moved(held.node, by);
      setGhost(null);
      setDragAttachTargetId(null);
      // 어느 쪽이든 그래프를 한 번만 고치므로 실행 취소도 한 번이다.
      if (into) retargetNodeOutput(blueprint.id, held.node.id, into, undefined, { snapBesideTarget: true });
      else moveNode(blueprint.id, held.node.id, to.x, to.y, true);
    },
    cancel(held) {
      if (held.kind === "port") setWire(null);
      else { setGhost(null); setDragAttachTargetId(null); }
    },
    tap(target, at, twice) {
      if (wire) {
        const from = wirePort(wire);
        if (!landOn(from, at)) setWire(null);
        return;
      }
      const button = target.closest("button:not([data-bp-pin])");
      const near = button ? [] : portsAt(at);
      if (near.length && !twice) { if (crowded(near).length > 1) askPort(crowded(near), "from", at); else startWire(near[0]!); return; }
      // 단추·선·입력 칸은 이어서 오는 click이 처리한다.
      if (button || target.closest(".bp-edge-hit, .bp-edge-toolbar, .bp-inline-input, .bp-inline-textarea")) return;
      const id = target.closest<HTMLElement>(".bp-node")?.dataset.nodeId;
      if (!id) { selectNode(null); selectEdge(null); } else if (twice) view.show(id); else if (selectedNodeId !== id) selectNode(id);
    },
  } });
  useEffect(() => {
    if (!touch) return;
    const handle = { centre: view.centre, show: view.show, fit: view.fit, zoomBy: view.zoomBy, wire: (port: Port) => startWire(port) };
    canvas.current = handle;
    return () => { if (canvas.current === handle) canvas.current = null; };
  });

  function onStagePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest(".bp-node, .bp-edge-hit, .bp-edge-toolbar, .bp-canvas-controls, .desktop-menu, .menu-overlay")) return;
    if (wire) { setWire(null); return; }
    selectNode(null);
    selectEdge(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    panDrag.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
  }

  function onStagePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (nodeDrag.current) {
      const d = nodeDrag.current;
      const dx = (e.clientX - d.startX) / pan.zoom;
      const dy = (e.clientY - d.startY) / pan.zoom;
      if (!d.moved && Math.hypot(dx, dy) > 2) {
        d.moved = true;
        snapshotUndo(blueprint.id);
      }
      if (d.moved) {
        moveNode(blueprint.id, d.nodeId, d.origX + dx, d.origY + dy, false);
        const hit = findDropGroupUnderPointer(d.nodeId, e.clientX, e.clientY);
        if (hit !== dragAttachTargetId) setDragAttachTargetId(hit);
      }
      return;
    }
    if (wire) {
      const pt = toWorld(e.clientX, e.clientY);
      setWire((cur) => (cur ? { ...cur, currX: pt.x, currY: pt.y } : null));
      return;
    }
    if (panDrag.current) {
      const d = panDrag.current;
      setPan((cur) => ({ ...cur, x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) }));
    }
  }

  function onStagePointerUp(e: PointerEvent<HTMLDivElement>) {
    if (nodeDrag.current) {
      const d = nodeDrag.current;
      nodeDrag.current = null;
      const attachId = d.moved ? findDropGroupUnderPointer(d.nodeId, e.clientX, e.clientY) : null;
      setDragAttachTargetId(null);
      if (attachId) {
        retargetNodeOutput(blueprint.id, d.nodeId, attachId, undefined, { snapBesideTarget: true });
      }
      return;
    }
    if (wire) {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-bp-pin]");
      if (el) {
        const side = el.dataset.bpPinSide as "in" | "out" | undefined;
        const nodeId = el.dataset.bpNodeId;
        const portId = el.dataset.bpPortId;
        if (side && nodeId && portId && !(side === wire.fromSide && nodeId === wire.nodeId && portId === wire.portId)) {
          finishWire(side, nodeId, portId);
          return;
        }
      }
      if (Math.hypot(wire.currX - wire.startX, wire.currY - wire.startY) > 14) setWire(null);
      return;
    }
    if (panDrag.current) {
      panDrag.current = null;
      setViewport(blueprint.id, { x: Math.round(pan.x), y: Math.round(pan.y), zoom: Number(pan.zoom.toFixed(2)) });
    }
  }

  function onWheel(e: WheelEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest(".bp-inline-textarea")) return;
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.45, Math.min(1.8, Number((pan.zoom * factor).toFixed(2))));
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const nextX = mx - ((mx - pan.x) / pan.zoom) * nextZoom;
    const nextY = my - ((my - pan.y) / pan.zoom) * nextZoom;
    setPan({ x: nextX, y: nextY, zoom: nextZoom });
  }

  function fitView() {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || !blueprint.graph.nodes.length) { setPan({ x: 36, y: 24, zoom: 1 }); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of blueprint.graph.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + NODE_WIDTH);
      maxY = Math.max(maxY, n.y + 170);
    }
    const leftDock = 136;
    const availW = Math.max(240, rect.width - leftDock);
    const bw = Math.max(300, maxX - minX + 80);
    const bh = Math.max(240, maxY - minY + 80);
    const zoom = Math.max(0.55, Math.min(1.15, Math.min(availW / bw, rect.height / bh)));
    const x = Math.round(leftDock + (availW - (maxX - minX) * zoom) / 2 - minX * zoom);
    const y = Math.round((rect.height - (maxY - minY) * zoom) / 2 - minY * zoom);
    setPan({ x, y, zoom });
    setViewport(blueprint.id, { x, y, zoom: Number(zoom.toFixed(2)) });
  }

  function parseDropPayload(e: DragEvent): { kind: "node"; type: BlueprintNodeType } | { kind: "note"; id: string } | { kind: "folder"; id: string } | null {
    const raw = e.dataTransfer.getData("application/x-relay-bp");
    if (!raw) return null;
    try { return JSON.parse(raw) as { kind: "node"; type: BlueprintNodeType } | { kind: "note"; id: string } | { kind: "folder"; id: string }; }
    catch { return null; }
  }

  function dropIntoTarget(payload: { kind: "node"; type: BlueprintNodeType } | { kind: "note"; id: string } | { kind: "folder"; id: string }, targetNodeId: string) {
    if (payload.kind === "note") {
      addNode(blueprint.id, "note", { data: { noteId: payload.id, mode: "ref" }, attachTo: { nodeId: targetNodeId } });
    } else if (payload.kind === "folder") {
      addNode(blueprint.id, "folder", { data: { sourceKind: "folder", target: payload.id, recursive: true, sortBy: "tree", maxNotes: 30 }, attachTo: { nodeId: targetNodeId } });
    } else if (payload.kind === "node") {
      addNode(blueprint.id, payload.type, { attachTo: { nodeId: targetNodeId } });
    }
  }

  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (e.dataTransfer.types.includes("application/x-relay-bp")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!dropActive) setDropActive(true);
      if (dropTargetId) setDropTargetId(null);
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDropActive(false);
    setDropTargetId(null);
    const payload = parseDropPayload(e);
    if (!payload) return;
    const pt = toWorld(e.clientX, e.clientY);
    const x = Math.round(pt.x - NODE_WIDTH / 2);
    const y = Math.round(pt.y - 40);
    // 빈 캔버스에 끌어 놓으면 강제 연결 없이 독립 노드로 둔다(주제 박스·다른 노드 위에 놓으면 하위로 자동 연결).
    if (payload.kind === "note") {
      addNode(blueprint.id, "note", { x, y, data: { noteId: payload.id, mode: "ref" }, autoWireToOutput: false });
    } else if (payload.kind === "folder") {
      addNode(blueprint.id, "folder", { x, y, data: { sourceKind: "folder", target: payload.id, recursive: true, sortBy: "tree", maxNotes: 30 }, autoWireToOutput: false });
    } else if (payload.kind === "node") {
      addNode(blueprint.id, payload.type, { x, y, autoWireToOutput: false });
    }
  }

  const edgeGeoms = useMemo(() => {
    const out: Array<{ edge: BlueprintEdge; path: string; color: string; midX: number; midY: number }> = [];
    for (const edge of blueprint.graph.edges) {
      const src = nodeMap.get(edge.source);
      const dst = nodeMap.get(edge.target);
      if (!src || !dst) continue;
      const p1 = pinPoint(src, "out", edge.sourcePort);
      const p2 = pinPoint(dst, "in", edge.targetPort);
      const portSpec = NODE_PORTS[src.type].outputs.find((p) => p.id === edge.sourcePort);
      const color = PORT_COLORS[portSpec?.type ?? "context"];
      out.push({
        edge,
        path: bezierPath(p1.x, p1.y, p2.x, p2.y),
        color,
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
      });
    }
    return out;
  }, [blueprint.graph.edges, nodeMap]);

  const selectedEdgeGeom = useMemo(
    () => (selectedEdgeId ? edgeGeoms.find((g) => g.edge.id === selectedEdgeId) ?? null : null),
    [edgeGeoms, selectedEdgeId],
  );

  const pinCompatible = (side: "in" | "out", nodeId: string, portId: string): boolean => Boolean(wire) && fits(wirePort(wire!), { side, nodeId, portId });
  const menuItems = (menu: CanvasMenu): MenuEntry[] => {
    if (menu.kind !== "ports") return canvasMenu(menu, { blueprint, items, sessions, fitView: touch ? view.fit : fitView, onOpenNote, onOpenPicker });
    return [
      { kind: "label", id: "ports", label: menu.role === "from" ? "어느 포트에서 이을까요?" : "어느 포트에 이을까요?" },
      ...menu.ports.map((port): MenuEntry => {
        const node = nodeMap.get(port.nodeId);
        return { kind: "item", id: `${port.side}-${port.nodeId}-${port.portId}`, label: node ? `${nodeSubtitle(node, items, sessions).title} · ${portLabel(node, port)}` : port.portId, disabled: !node,
          onSelect: () => { if (menu.role === "from") startWire(port); else finishWire(port.side, port.nodeId, port.portId); } };
      }),
    ];
  };

  /** 인라인 입력 칸에서 조작할 때 캔버스 끌기·줌·노드 삭제 단축키로 새지 않게 막는다. */
  const inlineGuard = (nodeId: string) => ({
    onPointerDown: (e: PointerEvent) => { e.stopPropagation(); if (selectedNodeId !== nodeId) selectNode(nodeId); },
    onKeyDown: (e: React.KeyboardEvent) => { e.stopPropagation(); },
    onDoubleClick: (e: MouseEvent) => { e.stopPropagation(); },
  });

  return (
    <>
    <div
      ref={stageRef}
      className="bp-stage"
      data-drop-active={dropActive ? "" : undefined}
      data-connecting={wire ? "" : undefined}
      tabIndex={0}
      aria-label="블루프린트 노드 캔버스"
      {...(touch ? {} : { onPointerDown: onStagePointerDown, onPointerMove: onStagePointerMove, onPointerUp: onStagePointerUp, onWheel })}
      data-touch={touch ? "" : undefined}
      data-near={touch && pan.zoom >= 0.6 ? "" : undefined}
      onDragOver={onDragOver}
      onDragLeave={() => setDropActive(false)}
      onDrop={onDrop}
      onContextMenu={(e) => {
        if (e.defaultPrevented) return;
        if ((e.target as HTMLElement).closest("input, textarea, select")) return;
        e.preventDefault();
        const pt = toWorld(e.clientX, e.clientY);
        openCtxMenu({ id: Date.now(), kind: "board", left: e.clientX, top: e.clientY, worldX: pt.x, worldY: pt.y });
      }}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest("input, textarea, select")) return;
        if (e.key === "Escape" && wire) { setWire(null); return; }
        if ((e.key === "Delete" || e.key === "Backspace")) {
          if (selectedEdgeId) { e.preventDefault(); removeEdge(blueprint.id, selectedEdgeId); }
          else if (selectedNodeId) { e.preventDefault(); removeNode(blueprint.id, selectedNodeId); }
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          useBlueprints.getState().undo(blueprint.id);
        }
      }}
      style={{
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        backgroundSize: `${24 * pan.zoom}px ${24 * pan.zoom}px`,
        ["--bp-zoom" as string]: String(pan.zoom),
      }}
    >
      <div ref={worldRef} className="bp-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${pan.zoom})` }}>
        <svg className="bp-wires" width="1" height="1" overflow="visible" aria-hidden="true">
          {edgeGeoms.map(({ edge, path, color }) => {
            const isSelected = selectedEdgeId === edge.id;
            return (
              <g key={edge.id} className="bp-edge-group" data-selected={isSelected ? "" : undefined}>
                <path className="bp-edge-glow" d={path} stroke={color} />
                <path className="bp-edge-line" d={path} stroke={color} />
                <path
                  className="bp-edge-hit"
                  d={path}
                  onClick={(e: MouseEvent) => { e.stopPropagation(); selectEdge(edge.id); }}
                  onContextMenu={(e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    selectEdge(edge.id);
                    openCtxMenu({ id: Date.now(), kind: "edge", edgeId: edge.id, left: e.clientX, top: e.clientY });
                  }}
                />
              </g>
            );
          })}
          {wire && (
            <path
              className="bp-edge-draft"
              stroke={PORT_COLORS[wire.portType]}
              d={wire.fromSide === "out"
                ? bezierPath(wire.startX, wire.startY, wire.currX, wire.currY)
                : bezierPath(wire.currX, wire.currY, wire.startX, wire.startY)}
            />
          )}
        </svg>

        {selectedEdgeGeom && (
          <div
            className="bp-edge-toolbar material-chrome"
            style={{ left: selectedEdgeGeom.midX, top: selectedEdgeGeom.midY }}
            role="group"
            aria-label="선택한 연결 편집"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="bp-edge-act"
              data-tooltip="이 연결 사이에 빈 그룹 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "group")}
            >
              <Plus aria-hidden="true" />그룹
            </button>
            <button
              type="button"
              className="bp-edge-act"
              data-tooltip="이 연결 사이에 중간 지시문 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "prompt")}
            >
              <Plus aria-hidden="true" />지시문
            </button>
            <button
              type="button"
              className="bp-edge-act"
              data-tooltip="이 연결 사이에 메모 노드 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "note")}
            >
              <Plus aria-hidden="true" />메모
            </button>
            <button
              type="button"
              className="bp-edge-act bp-edge-act-del"
              aria-label="연결 끊기"
              data-tooltip="연결 끊기 (Delete)"
              onClick={() => removeEdge(blueprint.id, selectedEdgeGeom.edge.id)}
            >
              <X aria-hidden="true" />
            </button>
            {touch && <button type="button" className="bp-edge-act" aria-label="연결 더보기" aria-haspopup="menu"
              onClick={(e) => openCtxMenu({ id: Date.now(), kind: "edge", edgeId: selectedEdgeGeom.edge.id, left: e.clientX, top: e.clientY })}><Ellipsis aria-hidden="true" /></button>}
          </div>
        )}

        {nodes.map((node) => {
          const meta = NODE_META[node.type];
          const isContextMemo = node.type === "prompt" && node.data.kind === "context";
          const accent = isContextMemo ? "#0ea5e9" : meta.color;
          const headShort = isContextMemo ? "컨텍스트" : meta.short;
          const ports = NODE_PORTS[node.type];
          const info = nodeSubtitle(node, items, sessions);
          const warnings = warningsByNode.get(node.id) ?? [];
          const isSelected = selectedNodeId === node.id;
          const pinRows = Math.max(ports.inputs.length, ports.outputs.length);
          const isOutput = node.type === "output";
          const childCount = childCountByNode.get(node.id) ?? 0;
          const isDropTarget = dropTargetId === node.id || dragAttachTargetId === node.id;
          const isDragAttach = dragAttachTargetId === node.id;
          const refShort = node.type === "note" && node.data.noteId ? (noteShorts.get(node.data.noteId) ?? node.data.noteId.slice(0, 8))
            : node.type === "folder" && node.data.sourceKind === "folder" && node.data.target ? (noteShorts.get(node.data.target) ?? node.data.target.slice(0, 8))
            : null;

          return (
            <article
              key={node.id}
              className="bp-node"
              data-node-id={node.id}
              data-node-type={node.type}
              data-prompt-kind={node.type === "prompt" ? node.data.kind : undefined}
              data-selected={isSelected ? "" : undefined}
              data-live={liveNodeId === node.id ? "" : undefined}
              data-moving={ghost?.nodeId === node.id ? "" : undefined}
              data-warn={warnings.length ? "" : undefined}
              data-drop-target={isDropTarget ? "" : undefined}
              style={{ left: node.x, top: node.y, width: NODE_WIDTH, ["--node-accent" as string]: accent }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes("application/x-relay-bp")) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "copy";
                if (dropActive) setDropActive(false);
                if (dropTargetId !== node.id) setDropTargetId(node.id);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dropTargetId === node.id) {
                  setDropTargetId(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDropTargetId(null);
                setDropActive(false);
                const payload = parseDropPayload(e);
                if (payload) dropIntoTarget(payload, node.id);
              }}
              onContextMenu={(e) => {
                if ((e.target as HTMLElement).closest("input, textarea, select")) return;
                e.preventDefault();
                e.stopPropagation();
                selectNode(node.id);
                openCtxMenu({ id: Date.now(), kind: "node", nodeId: node.id, left: e.clientX, top: e.clientY });
              }}
              onPointerDown={touch ? undefined : (e) => {
                if (e.button !== 0) return;
                if ((e.target as HTMLElement).closest(".bp-pin-btn, .bp-port-pick-btn, .bp-card-pick-btn, .bp-node-del, .bp-inline-input, .bp-inline-textarea")) return;
                e.stopPropagation();
                selectNode(node.id);
                nodeDrag.current = { nodeId: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y, moved: false };
              }}
              onDoubleClick={touch ? undefined : () => {
                if (node.type === "note" && node.data.noteId && items[node.data.noteId]) onOpenNote(node.data.noteId);
              }}
            >
              {isDropTarget && (
                <div className="bp-drop-badge" aria-hidden="true">
                  {isOutput
                    ? "놓으면 출력에 연결"
                    : isDragAttach && node.type === "group"
                      ? `놓으면 「${node.data.heading.trim() || "새 그룹"}」에 넣기`
                      : "여기에 놓으면 하위로 연결"}
                </div>
              )}
              <header className="bp-node-head">
                <span className="bp-node-icon">{isContextMemo ? <StickyNote aria-hidden="true" /> : <NodeIcon type={node.type} />}</span>
                <span className="bp-node-kind">{headShort}</span>
                {refShort && <span className="bp-node-badge" data-tooltip={`Relay ID: ${refShort}`}>{refShort}</span>}
                {!isOutput && (node.type === "group" || childCount > 0) && (
                  <span className="bp-node-badge" data-tooltip={`하위 연결 ${childCount}개`}>하위 {childCount}</span>
                )}
                {warnings.length > 0 && (
                  <span className="bp-node-warn" data-tooltip={warnings.map((w) => w.message).join("\n")}>
                    <AlertTriangle aria-hidden="true" />
                  </span>
                )}
                {!isOutput && (
                  <button
                    type="button"
                    className="bp-node-del"
                    aria-label={`${meta.label} 노드 삭제`}
                    data-tooltip="노드 삭제"
                    onClick={(e) => { e.stopPropagation(); removeNode(blueprint.id, node.id); }}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                )}
              </header>

              <div className="bp-node-pins" style={{ height: pinRows * PIN_STEP + 8 }}>
                {ports.inputs.map((port, idx) => {
                  const compatible = pinCompatible("in", node.id, port.id);
                  const active = wire?.fromSide === "in" && wire.nodeId === node.id && wire.portId === port.id;
                  const top = idx * PIN_STEP + 14;
                  const pickKind = isOutput && (port.id === "must" || port.id === "context" || port.id === "sessions") ? port.id : null;
                  return (
                    <div key={port.id}>
                      <button
                        type="button"
                        className="bp-pin-btn bp-pin-in"
                        style={{ top, ["--pin-color" as string]: PORT_COLORS[port.type] }}
                        data-bp-pin=""
                        data-bp-pin-side="in"
                        data-bp-node-id={node.id}
                        data-bp-port-id={port.id}
                        data-compatible={compatible ? "" : undefined}
                        data-active={active ? "" : undefined}
                        data-tooltip={`${port.label} 입력 (${port.type})`}
                        onPointerDown={touch ? undefined : (e) => {
                          e.stopPropagation();
                          if (wire && wire.fromSide === "out") { finishWire("in", node.id, port.id); return; }
                          const pt = pinPoint(node, "in", port.id);
                          setWire({ fromSide: "in", nodeId: node.id, portId: port.id, portType: port.type, startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
                        }}
                      >
                        <span className="bp-pin-dot" />
                        <span className="bp-pin-label">{port.label}</span>
                      </button>
                      {pickKind && (
                        <button
                          type="button"
                          className="bp-port-pick-btn"
                          style={{ top }}
                          aria-label={`${port.label} 선택`}
                          data-tooltip={`목록에서 ${port.label} 항목 선택해 연결`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenPicker({ kind: pickKind, targetNodeId: node.id, targetPort: pickKind });
                          }}
                        >
                          <Plus aria-hidden="true" />선택
                        </button>
                      )}
                    </div>
                  );
                })}
                {ports.outputs.map((port, idx) => {
                  const compatible = pinCompatible("out", node.id, port.id);
                  const active = wire?.fromSide === "out" && wire.nodeId === node.id && wire.portId === port.id;
                  const top = idx * PIN_STEP + 14;
                  const outLabel = isContextMemo ? "상위로" : port.label;
                  return (
                    <button
                      key={port.id}
                      type="button"
                      className="bp-pin-btn bp-pin-out"
                      style={{ top, ["--pin-color" as string]: isContextMemo ? PORT_COLORS.context : PORT_COLORS[port.type] }}
                      data-bp-pin=""
                      data-bp-pin-side="out"
                      data-bp-node-id={node.id}
                      data-bp-port-id={port.id}
                      data-compatible={compatible ? "" : undefined}
                      data-active={active ? "" : undefined}
                      data-tooltip={`${outLabel} 출력 (${port.type})`}
                      onPointerDown={touch ? undefined : (e) => {
                        e.stopPropagation();
                        if (wire && wire.fromSide === "in") { finishWire("out", node.id, port.id); return; }
                        const pt = pinPoint(node, "out", port.id);
                        setWire({ fromSide: "out", nodeId: node.id, portId: port.id, portType: port.type, startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
                      }}
                    >
                      <span className="bp-pin-label">{outLabel}</span>
                      <span className="bp-pin-dot" />
                    </button>
                  );
                })}
              </div>

              <div className="bp-node-body">
                {node.type === "prompt" ? (
                  <>
                    <input
                      type="text"
                      className="bp-inline-input bp-inline-title"
                      aria-label={isContextMemo ? "컨텍스트 제목" : "캔버스 지시 제목"}
                      value={node.data.title}
                      placeholder={isContextMemo ? "컨텍스트 제목 (예: 인증 규칙 요약)" : PROMPT_KIND_LABELS[node.data.kind]}
                      maxLength={160}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { title: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <textarea
                      className="bp-inline-textarea"
                      aria-label={isContextMemo ? "컨텍스트 내용" : "캔버스 지시문"}
                      value={node.data.text}
                      placeholder={isContextMemo ? "짧은 메모·제약·참고 내용을 바로 적으세요…" : "지시 사항이나 추가 메모를 바로 입력…"}
                      rows={3}
                      maxLength={50000}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { text: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                  </>
                ) : node.type === "session" ? (
                  <>
                    <div className="bp-node-title" data-tooltip={info.title}>{info.title}</div>
                    <div className="bp-node-detail" data-tooltip={info.detail}>{info.detail}</div>
                    <button
                      type="button"
                      className="bp-card-pick-btn"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenPicker({ kind: "assign-session", sessionNodeId: node.id });
                      }}
                    >
                      <Terminal aria-hidden="true" />{node.data.sessionId ? "다른 세션으로 변경…" : "세션 목록에서 선택…"}
                    </button>
                  </>
                ) : node.type === "note" ? (
                  <>
                    <div className="bp-node-title" data-tooltip={info.title}>{info.title}</div>
                    <div className="bp-node-detail" data-tooltip={info.detail}>{info.detail}</div>
                    <input
                      type="text"
                      className="bp-inline-input bp-inline-note"
                      aria-label="캔버스 추가 메모"
                      value={node.data.roleLabel ?? ""}
                      placeholder="추가 메모 · 역할 입력 (선택)"
                      maxLength={80}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { roleLabel: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                  </>
                ) : node.type === "group" ? (
                  <>
                    <input
                      type="text"
                      className="bp-inline-input bp-inline-title"
                      aria-label="그룹 제목"
                      value={node.data.heading}
                      placeholder="그룹 이름 (예: 결제 시스템)"
                      maxLength={160}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { heading: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <textarea
                      className="bp-inline-textarea"
                      aria-label="그룹 설명"
                      value={node.data.description ?? ""}
                      placeholder="이 그룹의 목적·지시 요약 (선택)"
                      rows={2}
                      maxLength={1000}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { description: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <div className="bp-node-detail">{info.detail}</div>
                  </>
                ) : node.type === "query" ? (
                  <>
                    <input
                      type="text"
                      className="bp-inline-input"
                      aria-label="검색어"
                      value={node.data.query}
                      placeholder="검색어 입력…"
                      maxLength={500}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { query: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <div className="bp-node-detail">{info.detail}</div>
                  </>
                ) : (
                  <>
                    <div className="bp-node-title" data-tooltip={info.title}>{info.title}</div>
                    <div className="bp-node-detail" data-tooltip={info.detail}>{info.detail}</div>
                  </>
                )}
              </div>
            </article>
          );
        })}
        {touch && selectedNodeId && nodeMap.has(selectedNodeId) && !wire && (
          <NodeTools
            node={nodeMap.get(selectedNodeId)!}
            width={NODE_WIDTH}
            moving={ghost !== null}
            onMore={(at) => openCtxMenu({ id: Date.now(), kind: "node", nodeId: selectedNodeId, left: at.x, top: at.y })}
            onNudge={(x, y) => { const node = nodeMap.get(selectedNodeId)!; moveNode(blueprint.id, node.id, node.x + x, node.y + y, true); }}
          />
        )}
      </div>

      {wireMessage && (
        <div className="bp-wire-toast" role="status">
          <AlertTriangle aria-hidden="true" />
          <span>{wireMessage}</span>
          <button type="button" onClick={() => setWireMessage(null)} aria-label="알림 닫기"><X aria-hidden="true" /></button>
        </div>
      )}

      {wire && (
        <div className="bp-wire-hint" role="status">
          <Sparkles aria-hidden="true" />
          <span>{touch ? "이을 포트를 누르거나 끌어다 놓으세요" : "연결할 핀을 클릭하거나 드래그해 놓으세요 (Esc 취소)"}</span>
          {touch && <button type="button" aria-label="연결 그만두기" onClick={() => setWire(null)}><X aria-hidden="true" /></button>}
        </div>
      )}

      {!touch && <div className="bp-canvas-controls material-chrome" role="group" aria-label="캔버스 확대·축소">
        <Button type="button" variant="ghost" size="icon-xs" aria-label="축소" title="축소"
          onClick={() => setPan((p) => ({ ...p, zoom: Math.max(0.45, Number((p.zoom - 0.15).toFixed(2))) }))}>
          <Minus aria-hidden="true" />
        </Button>
        <span className="bp-zoom-pct">{Math.round(pan.zoom * 100)}%</span>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="확대" title="확대"
          onClick={() => setPan((p) => ({ ...p, zoom: Math.min(1.8, Number((p.zoom + 0.15).toFixed(2))) }))}>
          <Plus aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="화면에 맞추기" title="화면에 맞추기" onClick={fitView}>
          <Maximize2 aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="위치 초기화" title="위치 초기화"
          onClick={() => setPan({ x: 36, y: 24, zoom: 1 })}>
          <Compass aria-hidden="true" />
        </Button>
      </div>}
    </div>
    {touch && <CanvasBar blueprint={blueprint} zoom={pan.zoom} selected={selectedNodeId && nodeMap.has(selectedNodeId) ? selectedNodeId : null} compiled={compiled} onPreview={onPreview} />}
    {ctxMenu && (
      <DesktopMenu
        key={ctxMenu.id}
        items={menuItems(ctxMenu)}
        position={{ left: ctxMenu.left, top: Math.max(8, Math.min(ctxMenu.top, window.innerHeight - 360)) }}
        leaving={ctxLeaving}
        onClose={closeCtxMenu}
        onExited={ctxMenuExited}
      />
    )}
    </>
  );
}
