import { useMemo, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import {
  AlertTriangle, Compass, FileText, Filter, Folder as FolderIcon, FolderTree, Maximize2, MessageSquareText,
  Minus, Network, Plus, Search, Send, Sparkles, Terminal, Trash2, X,
} from "lucide-react";
import {
  canConnect, NODE_PORTS, PROMPT_KIND_LABELS, GROUP_PRIORITY_LABELS, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintNode, type BlueprintNodeType,
  type BlueprintPortType, type BlueprintWarning, type CompiledBlueprint,
} from "@relay/core";
import { Button } from "../ui/button";
import { NODE_META, useBlueprints } from "../../lib/blueprint";
import { labelOf, previewOf, type Items } from "../../lib/notes";
import type { BriefSession } from "../../lib/queries";

export const NODE_WIDTH = 268;
const PIN_TOP = 48;
const PIN_STEP = 24;

const PORT_COLORS: Record<BlueprintPortType, string> = {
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

function NodeIcon({ type }: { type: BlueprintNodeType }) {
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

function nodeSubtitle(node: BlueprintNode, items: Items, sessions: Map<string, BriefSession>): { title: string; detail: string } {
  switch (node.type) {
    case "note": {
      const item = node.data.noteId ? items[node.data.noteId] : undefined;
      const title = item ? labelOf(item) : "메모 선택 필요";
      const excerpt = item?.kind === "note" ? previewOf(item) : "";
      const mode = node.data.mode === "ref" ? "ID 참조" : node.data.mode === "full" ? "본문" : node.data.mode === "summary" ? "요약" : `절: ${node.data.heading || "?"}`;
      return { title, detail: item ? (excerpt ? `${mode} · ${excerpt}` : mode) : "좌측 트리에서 끌거나 우측에서 고르세요" };
    }
    case "folder": {
      const maxLabel = node.data.maxNotes ? `최대 ${node.data.maxNotes}건` : "전체";
      if (node.data.sourceKind === "tag") {
        const tag = node.data.target ? (node.data.target.startsWith("#") ? node.data.target : `#${node.data.target}`) : "#태그 미지정";
        return { title: tag, detail: maxLabel };
      }
      const folder = node.data.target ? items[node.data.target] : undefined;
      return { title: folder ? labelOf(folder) : "폴더 선택 필요", detail: `${node.data.recursive ? "하위 포함" : "직속만"} · ${maxLabel}` };
    }
    case "session": {
      const s = node.data.sessionId ? sessions.get(node.data.sessionId) : undefined;
      return { title: s?.sessionName || (node.data.sessionId ? node.data.sessionId.slice(0, 12) : "세션 선택 필요"), detail: s ? `${s.agent}${node.data.includeHistory ? " · 이력 포함" : ""}${node.data.includeChain ? " · 체인" : ""}` : "세션을 선택하세요" };
    }
    case "prompt":
      return {
        title: node.data.title.trim() || PROMPT_KIND_LABELS[node.data.kind],
        detail: node.data.text.trim().slice(0, 56) || "지시문을 입력하세요",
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
        detail: `${node.data.contentMode === "full" ? "트리 + 본문" : "계층 ID 트리"} · 예산 ${node.data.budgetTokens.toLocaleString()} tok`,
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

export function BlueprintCanvas({
  blueprint,
  items,
  sessions,
  compiled,
  onOpenNote,
}: {
  blueprint: Blueprint;
  items: Items;
  sessions: Map<string, BriefSession>;
  compiled: CompiledBlueprint;
  onOpenNote: (noteId: string) => void;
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
  const removeEdge = useBlueprints((s) => s.removeEdge);
  const addNode = useBlueprints((s) => s.addNode);
  const insertNodeOnEdge = useBlueprints((s) => s.insertNodeOnEdge);
  const setViewport = useBlueprints((s) => s.setViewport);

  const stageRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState(() => ({
    x: blueprint.graph.viewport?.x ?? 24,
    y: blueprint.graph.viewport?.y ?? 24,
    zoom: blueprint.graph.viewport?.zoom ?? 1,
  }));
  const [wire, setWire] = useState<DragWire | null>(null);
  const [wireMessage, setWireMessage] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const panDrag = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const nodeDrag = useRef<{ nodeId: string; startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);

  const nodeMap = useMemo(() => new Map(blueprint.graph.nodes.map((n) => [n.id, n])), [blueprint.graph.nodes]);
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
    return {
      x: (clientX - rect.left - pan.x) / pan.zoom,
      y: (clientY - rect.top - pan.y) / pan.zoom,
    };
  };

  function showWireNotice(msg: string) {
    setWireMessage(msg);
    setTimeout(() => setWireMessage((cur) => (cur === msg ? null : cur)), 2400);
  }

  function finishWire(targetSide: "in" | "out", targetNodeId: string, targetPortId: string) {
    if (!wire) return;
    if (wire.fromSide === targetSide) { setWire(null); return; }
    const source = wire.fromSide === "out" ? wire.nodeId : targetNodeId;
    const sourcePort = wire.fromSide === "out" ? wire.portId : targetPortId;
    const target = wire.fromSide === "in" ? wire.nodeId : targetNodeId;
    const targetPort = wire.fromSide === "in" ? wire.portId : targetPortId;
    const res = connectEdge(blueprint.id, source, sourcePort, target, targetPort);
    if (!res.ok && res.reason) showWireNotice(res.reason);
    setWire(null);
  }

  function onStagePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest(".bp-node, .bp-edge-hit, .bp-edge-toolbar, .bp-canvas-controls")) return;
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
      if (d.moved) moveNode(blueprint.id, d.nodeId, d.origX + dx, d.origY + dy, false);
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
      nodeDrag.current = null;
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
    if (!rect || !blueprint.graph.nodes.length) { setPan({ x: 24, y: 24, zoom: 1 }); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of blueprint.graph.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + NODE_WIDTH);
      maxY = Math.max(maxY, n.y + 170);
    }
    const bw = Math.max(300, maxX - minX + 80);
    const bh = Math.max(240, maxY - minY + 80);
    const zoom = Math.max(0.55, Math.min(1.15, Math.min(rect.width / bw, rect.height / bh)));
    const x = Math.round((rect.width - (maxX - minX) * zoom) / 2 - minX * zoom);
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

  const pinCompatible = (side: "in" | "out", nodeId: string, portId: string): boolean => {
    if (!wire || wire.fromSide === side) return false;
    const source = wire.fromSide === "out" ? wire.nodeId : nodeId;
    const sourcePort = wire.fromSide === "out" ? wire.portId : portId;
    const target = wire.fromSide === "in" ? wire.nodeId : nodeId;
    const targetPort = wire.fromSide === "in" ? wire.portId : portId;
    return canConnect(blueprint.graph.nodes, blueprint.graph.edges, source, sourcePort, target, targetPort).ok;
  };

  /** 인라인 입력 칸에서 조작할 때 캔버스 끌기·줌·노드 삭제 단축키로 새지 않게 막는다. */
  const inlineGuard = (nodeId: string) => ({
    onPointerDown: (e: PointerEvent) => { e.stopPropagation(); if (selectedNodeId !== nodeId) selectNode(nodeId); },
    onKeyDown: (e: React.KeyboardEvent) => { e.stopPropagation(); },
    onDoubleClick: (e: MouseEvent) => { e.stopPropagation(); },
  });

  return (
    <div
      ref={stageRef}
      className="bp-stage"
      data-drop-active={dropActive ? "" : undefined}
      data-connecting={wire ? "" : undefined}
      tabIndex={0}
      aria-label="블루프린트 노드 캔버스"
      onPointerDown={onStagePointerDown}
      onPointerMove={onStagePointerMove}
      onPointerUp={onStagePointerUp}
      onWheel={onWheel}
      onDragOver={onDragOver}
      onDragLeave={() => setDropActive(false)}
      onDrop={onDrop}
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
      }}
    >
      <div className="bp-world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${pan.zoom})` }}>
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
              title="이 연결 사이에 주제 박스 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "group")}
            >
              <Plus aria-hidden="true" />주제
            </button>
            <button
              type="button"
              className="bp-edge-act"
              title="이 연결 사이에 중간 지시문 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "prompt")}
            >
              <Plus aria-hidden="true" />지시문
            </button>
            <button
              type="button"
              className="bp-edge-act"
              title="이 연결 사이에 메모 노드 끼워 넣기"
              onClick={() => insertNodeOnEdge(blueprint.id, selectedEdgeGeom.edge.id, "note")}
            >
              <Plus aria-hidden="true" />메모
            </button>
            <button
              type="button"
              className="bp-edge-act bp-edge-act-del"
              aria-label="연결 끊기"
              title="연결 끊기 (Delete)"
              onClick={() => removeEdge(blueprint.id, selectedEdgeGeom.edge.id)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        )}

        {blueprint.graph.nodes.map((node) => {
          const meta = NODE_META[node.type];
          const ports = NODE_PORTS[node.type];
          const info = nodeSubtitle(node, items, sessions);
          const warnings = warningsByNode.get(node.id) ?? [];
          const isSelected = selectedNodeId === node.id;
          const pinRows = Math.max(ports.inputs.length, ports.outputs.length);
          const isOutput = node.type === "output";
          const childCount = childCountByNode.get(node.id) ?? 0;
          const isDropTarget = dropTargetId === node.id;
          const refShort = node.type === "note" && node.data.noteId ? (noteShorts.get(node.data.noteId) ?? node.data.noteId.slice(0, 8))
            : node.type === "folder" && node.data.sourceKind === "folder" && node.data.target ? (noteShorts.get(node.data.target) ?? node.data.target.slice(0, 8))
            : null;

          return (
            <article
              key={node.id}
              className="bp-node"
              data-node-id={node.id}
              data-node-type={node.type}
              data-selected={isSelected ? "" : undefined}
              data-warn={warnings.length ? "" : undefined}
              data-drop-target={isDropTarget ? "" : undefined}
              style={{ left: node.x, top: node.y, width: NODE_WIDTH, ["--node-accent" as string]: meta.color }}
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
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest(".bp-pin-btn, .bp-node-del, .bp-inline-input, .bp-inline-textarea")) return;
                e.stopPropagation();
                selectNode(node.id);
                nodeDrag.current = { nodeId: node.id, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y, moved: false };
              }}
              onDoubleClick={() => {
                if (node.type === "note" && node.data.noteId && items[node.data.noteId]) onOpenNote(node.data.noteId);
              }}
            >
              {isDropTarget && (
                <div className="bp-drop-badge" aria-hidden="true">
                  {isOutput ? "여기에 놓으면 출력에 연결" : "여기에 놓으면 하위로 연결"}
                </div>
              )}
              <header className="bp-node-head">
                <span className="bp-node-icon"><NodeIcon type={node.type} /></span>
                <span className="bp-node-kind">{meta.short}</span>
                {refShort && <span className="bp-node-badge" title={`Relay ID: ${refShort}`}>{refShort}</span>}
                {!isOutput && (node.type === "group" || childCount > 0) && (
                  <span className="bp-node-badge" title={`하위 연결 ${childCount}개`}>하위 {childCount}</span>
                )}
                {warnings.length > 0 && (
                  <span className="bp-node-warn" title={warnings.map((w) => w.message).join("\n")}>
                    <AlertTriangle aria-hidden="true" />
                  </span>
                )}
                {!isOutput && (
                  <button
                    type="button"
                    className="bp-node-del"
                    aria-label={`${meta.label} 노드 삭제`}
                    title="노드 삭제"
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
                  return (
                    <button
                      key={port.id}
                      type="button"
                      className="bp-pin-btn bp-pin-in"
                      style={{ top, ["--pin-color" as string]: PORT_COLORS[port.type] }}
                      data-bp-pin=""
                      data-bp-pin-side="in"
                      data-bp-node-id={node.id}
                      data-bp-port-id={port.id}
                      data-compatible={compatible ? "" : undefined}
                      data-active={active ? "" : undefined}
                      title={`${port.label} 입력 (${port.type})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        if (wire && wire.fromSide === "out") { finishWire("in", node.id, port.id); return; }
                        const pt = pinPoint(node, "in", port.id);
                        setWire({ fromSide: "in", nodeId: node.id, portId: port.id, portType: port.type, startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
                      }}
                    >
                      <span className="bp-pin-dot" />
                      <span className="bp-pin-label">{port.label}</span>
                    </button>
                  );
                })}
                {ports.outputs.map((port, idx) => {
                  const compatible = pinCompatible("out", node.id, port.id);
                  const active = wire?.fromSide === "out" && wire.nodeId === node.id && wire.portId === port.id;
                  const top = idx * PIN_STEP + 14;
                  return (
                    <button
                      key={port.id}
                      type="button"
                      className="bp-pin-btn bp-pin-out"
                      style={{ top, ["--pin-color" as string]: PORT_COLORS[port.type] }}
                      data-bp-pin=""
                      data-bp-pin-side="out"
                      data-bp-node-id={node.id}
                      data-bp-port-id={port.id}
                      data-compatible={compatible ? "" : undefined}
                      data-active={active ? "" : undefined}
                      title={`${port.label} 출력 (${port.type})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        if (wire && wire.fromSide === "in") { finishWire("out", node.id, port.id); return; }
                        const pt = pinPoint(node, "out", port.id);
                        setWire({ fromSide: "out", nodeId: node.id, portId: port.id, portType: port.type, startX: pt.x, startY: pt.y, currX: pt.x, currY: pt.y });
                      }}
                    >
                      <span className="bp-pin-label">{port.label}</span>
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
                      aria-label="캔버스 지시 제목"
                      value={node.data.title}
                      placeholder={PROMPT_KIND_LABELS[node.data.kind]}
                      maxLength={160}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { title: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <textarea
                      className="bp-inline-textarea"
                      aria-label="캔버스 지시문"
                      value={node.data.text}
                      placeholder="지시 사항이나 추가 메모를 바로 입력…"
                      rows={3}
                      maxLength={50000}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { text: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                  </>
                ) : node.type === "note" ? (
                  <>
                    <div className="bp-node-title" title={info.title}>{info.title}</div>
                    <div className="bp-node-detail" title={info.detail}>{info.detail}</div>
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
                      aria-label="주제 박스 제목"
                      value={node.data.heading}
                      placeholder="주제 이름 (예: 결제 시스템)"
                      maxLength={160}
                      onChange={(e) => updateNodeData(blueprint.id, node.id, { heading: e.target.value })}
                      {...inlineGuard(node.id)}
                    />
                    <textarea
                      className="bp-inline-textarea"
                      aria-label="주제 박스 설명"
                      value={node.data.description ?? ""}
                      placeholder="이 주제의 목적·지시 요약 (선택)"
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
                    <div className="bp-node-title" title={info.title}>{info.title}</div>
                    <div className="bp-node-detail" title={info.detail}>{info.detail}</div>
                  </>
                )}
              </div>
            </article>
          );
        })}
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
          <span>연결할 핀을 클릭하거나 드래그해 놓으세요 (Esc 취소)</span>
        </div>
      )}

      <div className="bp-canvas-controls material-chrome" role="group" aria-label="캔버스 확대·축소">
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
          onClick={() => setPan({ x: 24, y: 24, zoom: 1 })}>
          <Compass aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
