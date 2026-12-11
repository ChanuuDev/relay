import { create } from "zustand";
import {
  autoLayoutGraph, blueprintCommand, blueprintLabel, blueprintReference, canConnect, compileBlueprint,
  createDefaultGraph, DEFAULT_BLUEPRINT_BUDGET, INBOX_STATE_LABELS, NODE_PORTS, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintGraph, type BlueprintList, type BlueprintNode,
  type BlueprintNodeType, type BotDelivery, type BotDeliveryInput, type BotListResponse,
  type BotProfile, type BotProfileInput, type CompiledBlueprint, type DeliveryStyle,
  type InboxListResponse, type InboxMessage, type InboxState,
} from "@relay/core";
import { useChat } from "./chat";
import { useDesktop } from "./desktop-store";

/* Relay Blueprint 화면 상태. 설계도는 `/api/v1/blueprints`로 동기화하고,
   봇 목록·전달 기록·수신함은 `/api/v1/bots`, `/api/v1/deliveries`, `/api/v1/inbox`로 읽고 쓴다. */

export type {
  Blueprint, BlueprintEdge, BlueprintGraph, BlueprintNode, BlueprintNodeType,
  BotDelivery, BotDeliveryInput, BotListResponse, BotProfile, BotProfileInput,
  CompiledBlueprint, DeliveryStyle, InboxListResponse, InboxMessage, InboxState,
};
export {
  autoLayoutGraph, blueprintCommand, blueprintLabel, blueprintReference, canConnect,
  compileBlueprint, createDefaultGraph, INBOX_STATE_LABELS, NODE_PORTS, shortBlueprintRefs,
};

const API = "/api/v1/blueprints";
const BOTS_API = "/api/v1/bots";
const PROFILES_API = "/api/v1/bots/profiles";
const DELIVERIES_API = "/api/v1/deliveries";
const INBOX_API = "/api/v1/inbox";
const PENDING_KEY = "relay-blueprints-pending-v1";
const SAVE_DELAY = 350;
const POLL_MS = 4000;
const INBOX_POLL_MS = 5000;
const MAX_UNDO = 30;

export type BlueprintSync = "saved" | "saving" | "offline" | "rejected";
export type BlueprintView = "canvas" | "bots" | "inbox";
export type InspectorTab = "node" | "deliver";

export const NODE_META: Record<BlueprintNodeType, { label: string; short: string; category: "source" | "directive" | "transform" | "output"; color: string; hint: string }> = {
  note: { label: "메모", short: "메모", category: "source", color: "#0a84ff", hint: "Relay 메모 1건을 ID로 참조" },
  folder: { label: "폴더 / 태그", short: "폴더·태그", category: "source", color: "#2bb573", hint: "폴더 또는 #태그 하위 메모 트리 참조" },
  session: { label: "작업 세션", short: "세션", category: "source", color: "#5e6ad2", hint: "Agent 작업 세션 요약·이력 참조" },
  prompt: { label: "지시문", short: "지시문", category: "directive", color: "#f59e0b", hint: "목표·제약·완료 조건 지시 블록" },
  group: { label: "그룹 (주제 박스)", short: "그룹", category: "transform", color: "#8b5cf6", hint: "폴더처럼 하위 메모·지시문·하위 그룹을 계층으로 묶는 컨텍스트 그룹" },
  filter: { label: "필터", short: "필터", category: "transform", color: "#06b6d4", hint: "문서 상태·유형·기간으로 걸러내기" },
  graph_expand: { label: "이웃 확장", short: "이웃 확장", category: "transform", color: "#ec4899", hint: "링크·의미 이웃 메모를 자동 확장" },
  query: { label: "동적 검색", short: "검색", category: "source", color: "#14b8a6", hint: "질의어로 관련 메모를 실행 시점에 수집" },
  output: { label: "설계도 출력", short: "출력", category: "output", color: "#10b981", hint: "최종 계층 트리 조립·봇 전달 출구" },
};

export const PALETTE_NODES: BlueprintNodeType[] = ["group", "prompt", "note", "folder", "session", "filter", "graph_expand", "query"];

export const newId = (prefix = "bp") =>
  `${prefix}_${typeof crypto.randomUUID === "function" ? crypto.randomUUID().slice(0, 12) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`}`;

export function makeNode(type: BlueprintNodeType, x: number, y: number, dataPatch: Record<string, unknown> = {}): BlueprintNode {
  const id = newId("n");
  switch (type) {
    case "note":
      return { id, type, x, y, data: { noteId: "", mode: "ref", ...dataPatch } as Extract<BlueprintNode, { type: "note" }>["data"] };
    case "folder":
      return { id, type, x, y, data: { sourceKind: "folder", target: "", recursive: true, sortBy: "tree", maxNotes: 30, ...dataPatch } as Extract<BlueprintNode, { type: "folder" }>["data"] };
    case "session":
      return { id, type, x, y, data: { sessionId: "", includeHistory: false, includeChain: false, ...dataPatch } as Extract<BlueprintNode, { type: "session" }>["data"] };
    case "prompt":
      return { id, type, x, y, data: { kind: "goal", title: "작업 목표", text: "", ...dataPatch } as Extract<BlueprintNode, { type: "prompt" }>["data"] };
    case "group":
      return { id, type, x, y, data: { heading: "새 그룹", priority: "must", description: "", ...dataPatch } as Extract<BlueprintNode, { type: "group" }>["data"] };
    case "filter":
      return { id, type, x, y, data: { excludeSuperseded: true, ...dataPatch } as Extract<BlueprintNode, { type: "filter" }>["data"] };
    case "graph_expand":
      return { id, type, x, y, data: { depth: 1, budgetTokens: 3000, semantic: true, ...dataPatch } as Extract<BlueprintNode, { type: "graph_expand" }>["data"] };
    case "query":
      return { id, type, x, y, data: { query: "", limit: 8, mode: "hybrid", ...dataPatch } as Extract<BlueprintNode, { type: "query" }>["data"] };
    case "output":
      return { id, type, x, y, data: { budgetTokens: DEFAULT_BLUEPRINT_BUDGET, redactSecrets: true, deliveryStyle: "hybrid", contentMode: "tree", ...dataPatch } as Extract<BlueprintNode, { type: "output" }>["data"] };
  }
}

interface BlueprintState {
  blueprints: Record<string, Blueprint>;
  status: "loading" | "ready" | "error";
  sync: BlueprintSync;
  selectedId: string | null;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  view: BlueprintView;
  inspectorTab: InspectorTab;
  selectedBotId: string | null;
  bots: BotListResponse | null;
  botsLoading: boolean;
  botsError: string | null;
  deliveries: BotDelivery[];
  deliveriesLoading: boolean;
  inbox: InboxMessage[];
  inboxUnread: number;
  inboxLoading: boolean;
  selectedInboxId: string | null;
  inboxToasts: InboxMessage[];
  undoStack: Record<string, BlueprintGraph[]>;

  selectBlueprint: (id: string | null) => void;
  selectNode: (id: string | null) => void;
  selectEdge: (id: string | null) => void;
  setView: (view: BlueprintView) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setSelectedBotId: (id: string | null) => void;
  pickBotForDelivery: (botId: string) => void;

  createBlueprint: (init?: { title?: string; slug?: string | null; project?: string; description?: string }) => string;
  updateBlueprintMeta: (id: string, patch: Partial<Pick<Blueprint, "title" | "slug" | "project" | "description">>) => void;
  removeBlueprint: (id: string) => void;

  addNode: (
    bpId: string,
    type: BlueprintNodeType,
    options?: { x?: number; y?: number; data?: Record<string, unknown>; autoWireToOutput?: boolean; attachTo?: { nodeId: string; portId?: string }; selectNew?: boolean },
  ) => string | null;
  insertNodeOnEdge: (bpId: string, edgeId: string, type: BlueprintNodeType, data?: Record<string, unknown>) => string | null;
  moveNode: (bpId: string, nodeId: string, x: number, y: number, recordUndo?: boolean) => void;
  snapshotUndo: (bpId: string) => void;
  updateNodeData: (bpId: string, nodeId: string, patch: Record<string, unknown>) => void;
  removeNode: (bpId: string, nodeId: string) => void;
  connectEdge: (bpId: string, source: string, sourcePort: string, target: string, targetPort: string) => { ok: boolean; reason?: string };
  retargetNodeOutput: (bpId: string, nodeId: string, targetId: string | null, targetPort?: string, options?: { snapBesideTarget?: boolean }) => { ok: boolean; reason?: string };
  removeEdge: (bpId: string, edgeId: string) => void;
  reorderEdge: (bpId: string, edgeId: string, delta: -1 | 1) => void;
  autoLayout: (bpId: string) => void;
  setViewport: (bpId: string, viewport: { x: number; y: number; zoom: number }) => void;
  undo: (bpId: string) => void;

  addItemToBlueprint: (item: { kind: "note" | "folder"; id: string; label?: string }) => void;

  fetchBots: (refresh?: boolean) => Promise<BotListResponse | null>;
  saveBotProfile: (input: BotProfileInput) => Promise<BotProfile>;
  deleteBotProfile: (id: string) => Promise<void>;
  fetchDeliveries: (blueprintId?: string, sync?: boolean) => Promise<BotDelivery[]>;
  deliverBlueprint: (bpId: string, req: BotDeliveryInput) => Promise<{ delivery: BotDelivery; compiled: CompiledBlueprint }>;
  replyDelivery: (deliveryId: string, body: string) => Promise<BotDelivery>;
  openDeliveryChat: (deliveryId: string) => Promise<void>;
  fetchInbox: () => Promise<InboxListResponse | null>;
  selectInboxMessage: (id: string | null) => void;
  openInboxMessage: (id: string) => Promise<void>;
  dismissInboxToast: (id: string) => void;
  markInboxRead: (target: string[] | "all", read?: boolean) => Promise<void>;
  deleteInboxMessage: (id: string) => Promise<void>;
}

type Entry = { value: Blueprint | null; stamp: number };
const pending = new Map<string, Entry>();
let serverMap: Record<string, Blueprint> = {};
let stamp = 0;
let revision = -1;
let flushing = false;
let polling = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 3000;
let botsSeq = 0;
let inboxSeeded = false;
const seenInboxIds = new Set<string>();
let permissionPrompted = false;

function inboxSnippet(body: string, max = 140): string {
  const flat = body
    .replace(/^#+\s*/gm, "")
    .replace(/```[\s\S]*?```/g, "[코드]")
    .replace(/[`*_~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 브라우저 실행 환경에서 Windows OS 알림 권한을 사용자 제스처 시점에 요청한다(데스크톱 앱은 네이티브 알림을 쓴다). */
export function requestOsNotificationPermission() {
  if (typeof document === "undefined" || document.documentElement.dataset.desktopNotify === "1") return;
  if (typeof Notification === "undefined" || Notification.permission !== "default" || permissionPrompted) return;
  permissionPrompted = true;
  try { void Notification.requestPermission().catch(() => {}); } catch { /* ignore */ }
}

/** 완료된 수신함 메시지가 새로 도착하면 Electron 데스크톱 또는 브라우저 Web Notification으로 Windows 알림을 띄운다. */
function dispatchOsNotification(msg: InboxMessage) {
  if (typeof window === "undefined") return;
  const sender = msg.senderName || "봇";
  const subject = msg.subject || msg.blueprintTitle || "작업 완료";
  const snippet = inboxSnippet(msg.body, 120);
  const title = `[Relay] ${sender} 작업 완료`;
  const body = snippet && snippet !== subject ? `${subject} — ${snippet}` : subject;

  // 데스크톱 앱(preload/shell.ts)은 이 이벤트를 가로채 preventDefault() 후 Electron 네이티브 Windows 알림을 띄운다.
  const ev = new CustomEvent("relay:os-notify", { cancelable: true, detail: { id: msg.id, title, body } });
  window.dispatchEvent(ev);
  if (ev.defaultPrevented) return;

  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      const note = new Notification(title, { body, tag: `relay-inbox-${msg.id}`, icon: "/icons/icon-192.png" });
      note.onclick = () => {
        window.focus();
        useDesktop.getState().open("blueprint");
        void useBlueprints.getState().openInboxMessage(msg.id);
        useBlueprints.getState().dismissInboxToast(msg.id);
        note.close();
      };
    } catch { /* ignore */ }
  }
}

function readPending() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null") as Record<string, Blueprint | null> | null;
    for (const [id, value] of Object.entries(raw ?? {})) pending.set(id, { value, stamp: ++stamp });
  } catch { /* ignore */ }
}

function writePending() {
  try {
    if (!pending.size) { localStorage.removeItem(PENDING_KEY); return; }
    localStorage.setItem(PENDING_KEY, JSON.stringify(Object.fromEntries([...pending].map(([id, e]) => [id, e.value]))));
  } catch { /* ignore */ }
}

function overlay(base: Record<string, Blueprint>): Record<string, Blueprint> {
  const result = { ...base };
  for (const [id, entry] of pending) {
    if (entry.value === null) delete result[id];
    else result[id] = entry.value;
  }
  return result;
}

function refresh() {
  const blueprints = overlay(serverMap);
  const state = useBlueprints.getState();
  let selectedId = state.selectedId;
  if (selectedId && !blueprints[selectedId]) {
    const first = Object.values(blueprints).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    selectedId = first?.id ?? null;
  } else if (!selectedId) {
    const first = Object.values(blueprints).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (first) selectedId = first.id;
  }
  useBlueprints.setState({ blueprints, selectedId });
}

const setSync = (sync: BlueprintSync) => { if (useBlueprints.getState().sync !== sync) useBlueprints.setState({ sync }); };

function queue(id: string, value: Blueprint | null) {
  pending.set(id, { value, stamp: ++stamp });
  refresh();
  writePending();
  schedule();
}

function schedule(delay = SAVE_DELAY) {
  if (useBlueprints.getState().sync === "rejected") setSync("saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushBlueprints(), delay);
}

export async function flushBlueprints() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (flushing || !pending.size) return;
  flushing = true;
  setSync("saving");
  let retry = false;
  let rejected = false;
  let missed = false;
  const sent = [...pending];
  try {
    const response = await fetch(API, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upserts: sent.filter(([, e]) => e.value !== null).map(([, e]) => e.value),
        deletes: sent.filter(([, e]) => e.value === null).map(([id]) => id),
      }),
    });
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      for (const [id, entry] of sent) if (pending.get(id)?.stamp === entry.stamp) pending.delete(id);
      rejected = true;
      missed = true;
    } else if (!response.ok) {
      throw new Error(String(response.status));
    } else {
      const data = await response.json() as { revision: number };
      for (const [id, entry] of sent) {
        if (entry.value === null) delete serverMap[id];
        else serverMap[id] = entry.value;
        if (pending.get(id)?.stamp === entry.stamp) pending.delete(id);
      }
      missed = revision >= 0 && data.revision !== revision + 1;
      revision = data.revision;
    }
    retryDelay = 3000;
    setSync(rejected ? "rejected" : pending.size ? "saving" : "saved");
  } catch {
    setSync("offline");
    retry = true;
  } finally {
    flushing = false;
    writePending();
    refresh();
    if (retry) { schedule(retryDelay); retryDelay = Math.min(retryDelay * 2, 30000); setSync("offline"); }
    else if (pending.size) schedule();
    if (missed) void poll(true);
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function poll(force = false) {
  if (polling || flushing || (!force && document.hidden)) return;
  polling = true;
  try {
    const res = await fetch(API, { cache: "no-store", headers: revision >= 0 && !force ? { "If-None-Match": `"${revision}"` } : {} });
    if (res.status === 304) return;
    if (!res.ok) throw new Error(String(res.status));
    const data = await res.json() as BlueprintList;
    if (flushing || data.revision < revision) return;
    revision = data.revision;
    serverMap = Object.fromEntries(data.items.map((item) => [item.id, serverMap[item.id] && same(serverMap[item.id], item) ? serverMap[item.id]! : item]));
    refresh();
    if (useBlueprints.getState().status !== "ready") useBlueprints.setState({ status: "ready" });
  } catch {
    if (useBlueprints.getState().status === "loading") useBlueprints.setState({ status: "error" });
  } finally {
    polling = false;
  }
}

function pushUndo(stack: Record<string, BlueprintGraph[]>, bpId: string, graph: BlueprintGraph): Record<string, BlueprintGraph[]> {
  const prev = stack[bpId] ?? [];
  return { ...stack, [bpId]: [...prev.slice(-(MAX_UNDO - 1)), graph] };
}

function mutateGraph(bpId: string, updater: (graph: BlueprintGraph) => BlueprintGraph, recordUndo = true) {
  const state = useBlueprints.getState();
  const bp = state.blueprints[bpId];
  if (!bp) return;
  const nextGraph = updater(bp.graph);
  if (nextGraph === bp.graph) return;
  if (recordUndo) useBlueprints.setState({ undoStack: pushUndo(state.undoStack, bpId, bp.graph) });
  queue(bpId, { ...bp, graph: nextGraph, updatedAt: Date.now() });
}

async function apiError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json() as { error?: { message?: string }; message?: string };
    return data.error?.message ?? data.message ?? fallback;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

/** 전달이 이어지는 채팅을 여는 단추의 글. 채팅이 없는 전달(웹훅 등)이면 null이다. */
export function deliveryChatLabel(delivery: Pick<BotDelivery, "adapterId" | "externalRef">): string | null {
  if (delivery.adapterId === "orca") return "Orca에서 채팅 열기";
  return delivery.adapterId === "native" && delivery.externalRef?.threadId ? "채팅에서 보기" : null;
}

export const useBlueprints = create<BlueprintState>((set, get) => ({
  blueprints: {},
  status: "loading",
  sync: "saved",
  selectedId: null,
  selectedNodeId: null,
  selectedEdgeId: null,
  view: "canvas",
  inspectorTab: "node",
  selectedBotId: null,
  bots: null,
  botsLoading: false,
  botsError: null,
  deliveries: [],
  deliveriesLoading: false,
  inbox: [],
  inboxUnread: 0,
  inboxLoading: false,
  selectedInboxId: null,
  inboxToasts: [],
  undoStack: {},

  selectBlueprint: (id) => set({ selectedId: id, selectedNodeId: null, selectedEdgeId: null }),
  selectNode: (id) => set({ selectedNodeId: id, selectedEdgeId: null, ...(id ? { inspectorTab: "node" as const } : {}) }),
  selectEdge: (id) => set({ selectedEdgeId: id, selectedNodeId: null }),
  setView: (view) => set({ view }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setSelectedBotId: (selectedBotId) => set({ selectedBotId }),
  pickBotForDelivery: (botId) => set({ selectedBotId: botId, view: "canvas", inspectorTab: "deliver" }),

  createBlueprint: (init = {}) => {
    const now = Date.now();
    const id = newId("bp");
    const graph = createDefaultGraph(() => newId("n"));
    const bp: Blueprint = {
      id,
      title: init.title?.trim() || "새 블루프린트",
      slug: init.slug ?? null,
      project: init.project ?? "",
      description: init.description ?? "",
      graph,
      createdAt: now,
      updatedAt: now,
    };
    queue(id, bp);
    const firstNode = graph.nodes.find((n) => n.type !== "output") ?? graph.nodes[0];
    set({ selectedId: id, selectedNodeId: firstNode?.id ?? null, selectedEdgeId: null, view: "canvas" });
    return id;
  },

  updateBlueprintMeta: (id, patch) => {
    const bp = get().blueprints[id];
    if (!bp) return;
    queue(id, { ...bp, ...patch, updatedAt: Date.now() });
  },

  removeBlueprint: (id) => {
    if (!get().blueprints[id]) return;
    queue(id, null);
    if (get().selectedId === id) set({ selectedNodeId: null, selectedEdgeId: null });
  },

  snapshotUndo: (bpId) => {
    const bp = get().blueprints[bpId];
    if (!bp) return;
    set((s) => ({ undoStack: pushUndo(s.undoStack, bpId, bp.graph) }));
  },

  addNode: (bpId, type, options = {}) => {
    const bp = get().blueprints[bpId];
    if (!bp || type === "output") return null;
    const output = bp.graph.nodes.find((n) => n.type === "output");
    const attachTarget = options.attachTo ? bp.graph.nodes.find((n) => n.id === options.attachTo!.nodeId) : undefined;
    const attachPort = attachTarget
      ? (options.attachTo?.portId
        ?? (attachTarget.type === "output"
          ? (type === "prompt" ? "directive" : type === "session" ? "sessions" : type === "group" ? "must" : "context")
          : (NODE_PORTS[attachTarget.type].inputs[0]?.id ?? "in")))
      : undefined;
    const existingCount = bp.graph.nodes.filter((n) => n.type !== "output").length;
    const col = Math.floor(existingCount / 3);
    const row = existingCount % 3;
    let defaultX = Math.max(40, (output?.x ?? 620) - 420 - (col % 2) * 280 + row * 20);
    let defaultY = 48 + row * 124;
    if (attachTarget && attachPort) {
      const siblingCount = bp.graph.edges.filter((e) => e.target === attachTarget.id).length;
      defaultX = attachTarget.x - 320;
      defaultY = attachTarget.y + siblingCount * 168;
    }
    const x = options.x ?? defaultX;
    const y = options.y ?? defaultY;
    const promptCount = bp.graph.nodes.filter((n) => n.type === "prompt").length;
    const defaultData = type === "prompt" && promptCount > 0 && !options.data?.title
      ? { title: "중간 지시문", ...(options.data ?? {}) }
      : (options.data ?? {});
    const node = makeNode(type, Math.round(x), Math.round(y), defaultData);
    mutateGraph(bpId, (graph) => {
      const nextNodes = [...graph.nodes, node];
      const nextEdges = [...graph.edges];
      const outPort = NODE_PORTS[type].outputs[0];
      if (attachTarget && attachPort && outPort && canConnect(nextNodes, nextEdges, node.id, outPort.id, attachTarget.id, attachPort).ok) {
        const order = nextEdges.filter((e) => e.target === attachTarget.id && e.targetPort === attachPort).length;
        nextEdges.push({ id: newId("e"), source: node.id, sourcePort: outPort.id, target: attachTarget.id, targetPort: attachPort, order });
      } else if (options.autoWireToOutput && output && outPort) {
        const targetPort = type === "prompt" ? "directive" : type === "session" ? "sessions" : type === "group" ? "must" : "context";
        if (canConnect(nextNodes, nextEdges, node.id, outPort.id, output.id, targetPort).ok) {
          const order = nextEdges.filter((e) => e.target === output.id && e.targetPort === targetPort).length;
          nextEdges.push({ id: newId("e"), source: node.id, sourcePort: outPort.id, target: output.id, targetPort, order });
        }
      }
      return { ...graph, nodes: nextNodes, edges: nextEdges };
    });
    if (options.selectNew !== false) {
      set({ selectedNodeId: node.id, selectedEdgeId: null, inspectorTab: "node" });
    }
    return node.id;
  },

  insertNodeOnEdge: (bpId, edgeId, type, data = {}) => {
    const bp = get().blueprints[bpId];
    if (!bp || type === "output") return null;
    const edge = bp.graph.edges.find((e) => e.id === edgeId);
    if (!edge) return null;
    const src = bp.graph.nodes.find((n) => n.id === edge.source);
    const dst = bp.graph.nodes.find((n) => n.id === edge.target);
    if (!src || !dst) return null;
    const midX = Math.round((src.x + dst.x) / 2);
    const midY = Math.round((src.y + dst.y) / 2);
    const promptData = type === "prompt" && !data.title ? { title: "중간 지시문", ...data } : data;
    const node = makeNode(type, midX, midY, promptData);
    const inPort = NODE_PORTS[type].inputs[0]?.id;
    const outPort = NODE_PORTS[type].outputs[0]?.id;
    if (!inPort || !outPort) return null;
    mutateGraph(bpId, (graph) => {
      // 가운데 끼운 노드가 겹치지 않도록 도착 노드가 가까우면 오른쪽으로 살짝 밀어 준다.
      const shiftDst = dst.x - src.x < 560;
      const placedX = shiftDst ? src.x + 310 : midX;
      const inserted: BlueprintNode = { ...node, x: placedX, y: midY };
      const nextNodes = [
        ...graph.nodes.map((n) => (shiftDst && n.id === dst.id ? { ...n, x: placedX + 310 } : n)),
        inserted,
      ];
      const nextEdges: BlueprintEdge[] = [
        ...graph.edges.filter((e) => e.id !== edgeId),
        { id: newId("e"), source: edge.source, sourcePort: edge.sourcePort, target: inserted.id, targetPort: inPort, order: 0 },
        { id: newId("e"), source: inserted.id, sourcePort: outPort, target: edge.target, targetPort: edge.targetPort, order: edge.order, ...(edge.label ? { label: edge.label } : {}) },
      ];
      return { ...graph, nodes: nextNodes, edges: nextEdges };
    });
    set({ selectedNodeId: node.id, selectedEdgeId: null, inspectorTab: "node" });
    return node.id;
  },

  moveNode: (bpId, nodeId, x, y, recordUndo = false) => {
    mutateGraph(bpId, (graph) => ({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === nodeId ? { ...n, x: Math.round(x), y: Math.round(y) } : n)),
    }), recordUndo);
  },

  updateNodeData: (bpId, nodeId, patch) => {
    mutateGraph(bpId, (graph) => ({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === nodeId ? ({ ...n, data: { ...n.data, ...patch } } as BlueprintNode) : n)),
    }), false);
  },

  removeNode: (bpId, nodeId) => {
    const bp = get().blueprints[bpId];
    const target = bp?.graph.nodes.find((n) => n.id === nodeId);
    if (!bp || !target || target.type === "output") return;
    mutateGraph(bpId, (graph) => ({
      ...graph,
      nodes: graph.nodes.filter((n) => n.id !== nodeId),
      edges: graph.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
    }));
    if (get().selectedNodeId === nodeId) set({ selectedNodeId: null });
  },

  connectEdge: (bpId, source, sourcePort, target, targetPort) => {
    const bp = get().blueprints[bpId];
    if (!bp) return { ok: false, reason: "블루프린트를 찾을 수 없습니다." };
    const check = canConnect(bp.graph.nodes, bp.graph.edges, source, sourcePort, target, targetPort);
    if (!check.ok) return check;
    mutateGraph(bpId, (graph) => {
      const targetNode = graph.nodes.find((n) => n.id === target);
      const spec = targetNode ? NODE_PORTS[targetNode.type].inputs.find((p) => p.id === targetPort) : undefined;
      // 단일 입력 포트면 기존 선을 교체한다.
      const kept = spec && !spec.multi
        ? graph.edges.filter((e) => !(e.target === target && e.targetPort === targetPort))
        : graph.edges;
      const order = kept.filter((e) => e.target === target && e.targetPort === targetPort).length;
      const edge: BlueprintEdge = { id: newId("e"), source, sourcePort, target, targetPort, order };
      return { ...graph, edges: [...kept, edge] };
    });
    return { ok: true };
  },

  retargetNodeOutput: (bpId, nodeId, targetId, targetPort, options) => {
    const bp = get().blueprints[bpId];
    if (!bp) return { ok: false, reason: "블루프린트를 찾을 수 없습니다." };
    const srcNode = bp.graph.nodes.find((n) => n.id === nodeId);
    if (!srcNode || srcNode.type === "output") return { ok: false, reason: "대상 노드를 찾을 수 없습니다." };
    if (targetId === null) {
      mutateGraph(bpId, (graph) => ({
        ...graph,
        edges: graph.edges.filter((e) => e.source !== nodeId),
      }));
      return { ok: true };
    }
    const dstNode = bp.graph.nodes.find((n) => n.id === targetId);
    if (!dstNode) return { ok: false, reason: "연결할 상위 노드를 찾을 수 없습니다." };
    const outPort = NODE_PORTS[srcNode.type].outputs[0]?.id ?? "out";
    const resolvedPort = targetPort ?? (dstNode.type === "output"
      ? (srcNode.type === "prompt" ? (srcNode.data.kind === "context" ? "context" : "directive") : srcNode.type === "session" ? "sessions" : srcNode.type === "group" ? "must" : "context")
      : (NODE_PORTS[dstNode.type].inputs[0]?.id ?? "in"));
    const withoutOld = bp.graph.edges.filter((e) => e.source !== nodeId);
    const check = canConnect(bp.graph.nodes, withoutOld, nodeId, outPort, targetId, resolvedPort);
    if (!check.ok) return check;
    mutateGraph(bpId, (graph) => {
      const kept = graph.edges.filter((e) => e.source !== nodeId);
      const order = kept.filter((e) => e.target === targetId && e.targetPort === resolvedPort).length;
      const nextNodes = options?.snapBesideTarget
        ? graph.nodes.map((n) => (n.id === nodeId ? { ...n, x: Math.round(dstNode.x - 320), y: Math.round(dstNode.y + order * 168) } : n))
        : graph.nodes;
      return {
        ...graph,
        nodes: nextNodes,
        edges: [...kept, { id: newId("e"), source: nodeId, sourcePort: outPort, target: targetId, targetPort: resolvedPort, order }],
      };
    });
    return { ok: true };
  },

  removeEdge: (bpId, edgeId) => {
    mutateGraph(bpId, (graph) => ({
      ...graph,
      edges: graph.edges.filter((e) => e.id !== edgeId),
    }));
    if (get().selectedEdgeId === edgeId) set({ selectedEdgeId: null });
  },

  reorderEdge: (bpId, edgeId, delta) => {
    mutateGraph(bpId, (graph) => {
      const targetEdge = graph.edges.find((e) => e.id === edgeId);
      if (!targetEdge) return graph;
      const group = graph.edges
        .filter((e) => e.target === targetEdge.target && e.targetPort === targetEdge.targetPort)
        .sort((a, b) => a.order - b.order);
      const idx = group.findIndex((e) => e.id === edgeId);
      const swap = idx + delta;
      if (idx < 0 || swap < 0 || swap >= group.length) return graph;
      const reordered = [...group];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(swap, 0, moved!);
      const orderMap = new Map(reordered.map((e, i) => [e.id, i]));
      return {
        ...graph,
        edges: graph.edges.map((e) => (orderMap.has(e.id) ? { ...e, order: orderMap.get(e.id)! } : e)),
      };
    });
  },

  autoLayout: (bpId) => {
    mutateGraph(bpId, (graph) => autoLayoutGraph(graph));
  },

  setViewport: (bpId, viewport) => {
    mutateGraph(bpId, (graph) => ({ ...graph, viewport }), false);
  },

  undo: (bpId) => {
    const state = get();
    const stack = state.undoStack[bpId];
    const bp = state.blueprints[bpId];
    if (!bp || !stack?.length) return;
    const prev = stack[stack.length - 1]!;
    set({ undoStack: { ...state.undoStack, [bpId]: stack.slice(0, -1) } });
    queue(bpId, { ...bp, graph: prev, updatedAt: Date.now() });
  },

  addItemToBlueprint: (item) => {
    useDesktop.getState().open("blueprint");
    let bpId = get().selectedId;
    if (!bpId || !get().blueprints[bpId]) {
      const existing = Object.values(get().blueprints).sort((a, b) => b.updatedAt - a.updatedAt)[0];
      bpId = existing ? existing.id : get().createBlueprint({ title: item.label ? `${item.label} 설계도` : "새 블루프린트" });
      set({ selectedId: bpId });
    }
    const bp = get().blueprints[bpId];
    const selectedId = get().selectedNodeId;
    const selectedNode = bp && selectedId ? bp.graph.nodes.find((n) => n.id === selectedId) : undefined;
    const attachTo = selectedNode?.type === "group" ? { nodeId: selectedNode.id } : undefined;
    if (item.kind === "note") {
      get().addNode(bpId, "note", { data: { noteId: item.id, mode: "ref" }, ...(attachTo ? { attachTo } : {}) });
    } else {
      get().addNode(bpId, "folder", { data: { sourceKind: "folder", target: item.id, recursive: true, sortBy: "tree", maxNotes: 30 }, ...(attachTo ? { attachTo } : {}) });
    }
    set({ view: "canvas" });
  },

  fetchBots: async (refreshFlag = false) => {
    const seq = ++botsSeq;
    set({ botsLoading: true, botsError: null });
    try {
      const res = await fetch(refreshFlag ? `${BOTS_API}/refresh` : BOTS_API, {
        method: refreshFlag ? "POST" : "GET",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(await apiError(res, "봇 목록을 불러올 수 없습니다."));
      const data = await res.json() as BotListResponse;
      if (seq !== botsSeq) return get().bots;
      const currentBot = get().selectedBotId;
      const keep = currentBot && data.items.some((b) => b.id === currentBot);
      set({
        bots: data,
        botsLoading: false,
        selectedBotId: keep ? currentBot : (data.items.find((b) => b.status === "online")?.id ?? data.items[0]?.id ?? null),
      });
      return data;
    } catch (error) {
      if (seq !== botsSeq) return get().bots;
      set({ botsLoading: false, botsError: error instanceof Error ? error.message : "봇 목록을 불러올 수 없습니다." });
      return null;
    }
  },

  saveBotProfile: async (input) => {
    const res = await fetch(PROFILES_API, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ upsert: input }),
    });
    if (!res.ok) throw new Error(await apiError(res, "봇 프로필을 저장할 수 없습니다."));
    const data = await res.json() as { profile: BotProfile; bots?: BotListResponse };
    botsSeq += 1;
    if (data.bots) set({ bots: data.bots, botsLoading: false });
    else void get().fetchBots(true);
    return data.profile;
  },

  deleteBotProfile: async (id) => {
    const res = await fetch(PROFILES_API, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delete: id }),
    });
    if (!res.ok) throw new Error(await apiError(res, "봇 프로필을 삭제할 수 없습니다."));
    const data = await res.json() as { bots?: BotListResponse };
    botsSeq += 1;
    if (data.bots) set({ bots: data.bots, botsLoading: false });
    else void get().fetchBots(true);
  },

  fetchDeliveries: async (blueprintId, sync = false) => {
    set({ deliveriesLoading: true });
    try {
      const params = new URLSearchParams({ limit: "40" });
      if (blueprintId) params.set("blueprintId", blueprintId);
      if (sync) params.set("sync", "1");
      const res = await fetch(`${DELIVERIES_API}?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json() as { items: BotDelivery[] };
      set({ deliveries: data.items, deliveriesLoading: false });
      if (sync) void get().fetchInbox();
      return data.items;
    } catch {
      set({ deliveriesLoading: false });
      return get().deliveries;
    }
  },

  deliverBlueprint: async (bpId, req) => {
    // 봇 전달은 사용자 제스처이므로 브라우저 OS 알림 권한을 함께 요청해 둔다.
    requestOsNotificationPermission();
    // 서버가 최신 설계도를 컴파일하도록 보류 중인 변경을 먼저 저장한다.
    await flushBlueprints();
    const res = await fetch(`${API}/${encodeURIComponent(bpId)}/deliver`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) throw new Error(await apiError(res, "봇에 전달할 수 없습니다."));
    const data = await res.json() as { delivery: BotDelivery; compiled: CompiledBlueprint };
    set((s) => ({ deliveries: [data.delivery, ...s.deliveries.filter((d) => d.id !== data.delivery.id)].slice(0, 60) }));
    void get().fetchInbox();
    return data;
  },

  replyDelivery: async (deliveryId, body) => {
    const res = await fetch(`${DELIVERIES_API}/${encodeURIComponent(deliveryId)}/reply`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    if (!res.ok) throw new Error(await apiError(res, "회신을 보낼 수 없습니다."));
    const data = await res.json() as { delivery: BotDelivery };
    set((s) => ({ deliveries: s.deliveries.map((d) => (d.id === deliveryId ? data.delivery : d)) }));
    return data.delivery;
  },

  openDeliveryChat: async (deliveryId) => {
    const res = await fetch(`${DELIVERIES_API}/${encodeURIComponent(deliveryId)}/open`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!res.ok) throw new Error(await apiError(res, "봇 채팅을 열 수 없습니다."));
    const { threadId } = await res.json() as { threadId?: string };
    // Relay 봇의 전달은 Relay Chat의 채팅 하나다. 다른 앱의 봇은 그 앱이 스스로 채팅을 연다.
    if (!threadId) return;
    await useChat.getState().refresh();
    useChat.getState().select(threadId);
    useDesktop.getState().open("chat");
  },

  fetchInbox: async () => {
    set({ inboxLoading: true });
    try {
      const res = await fetch(`${INBOX_API}?limit=100`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json() as InboxListResponse;
      const newlyFinished: InboxMessage[] = [];
      if (!inboxSeeded) {
        inboxSeeded = true;
        for (const item of data.items) {
          if (item.state === "finished" || item.readAt !== null) seenInboxIds.add(item.id);
        }
      } else {
        for (const item of data.items) {
          if (item.state !== "finished" || item.readAt !== null) continue;
          if (seenInboxIds.has(item.id)) continue;
          seenInboxIds.add(item.id);
          newlyFinished.push(item);
        }
      }
      const curSel = get().selectedInboxId;
      const keep = curSel && data.items.some((m) => m.id === curSel);
      set((s) => ({
        inbox: data.items,
        inboxUnread: data.unreadCount,
        inboxLoading: false,
        selectedInboxId: keep ? curSel : (data.items[0]?.id ?? null),
        ...(newlyFinished.length
          ? { inboxToasts: [...newlyFinished, ...s.inboxToasts.filter((t) => !newlyFinished.some((n) => n.id === t.id))].slice(0, 3) }
          : {}),
      }));
      for (const item of newlyFinished) dispatchOsNotification(item);
      return data;
    } catch {
      set({ inboxLoading: false });
      return null;
    }
  },

  selectInboxMessage: (id) => set({ selectedInboxId: id }),

  openInboxMessage: async (id) => {
    const item = get().inbox.find((m) => m.id === id);
    set((s) => ({
      view: "inbox",
      selectedInboxId: id,
      inboxToasts: s.inboxToasts.filter((t) => t.id !== id),
    }));
    if (item && item.readAt === null) {
      await get().markInboxRead([id], true);
    }
  },

  dismissInboxToast: (id) => set((s) => ({ inboxToasts: s.inboxToasts.filter((t) => t.id !== id) })),

  markInboxRead: async (target, read = true) => {
    const now = read ? Date.now() : null;
    const idSet = target === "all" ? null : new Set(target);
    set((s) => {
      const next = s.inbox.map((m) => (idSet === null || idSet.has(m.id) ? { ...m, readAt: now } : m));
      return { inbox: next, inboxUnread: next.filter((m) => m.readAt === null).length };
    });
    try {
      const res = await fetch(`${INBOX_API}/read`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target === "all" ? { all: true, read } : { ids: target, read }),
      });
      if (res.ok) {
        const data = await res.json() as { unreadCount: number };
        set({ inboxUnread: data.unreadCount });
      }
    } catch { /* 다음 폴링에서 동기화 */ }
  },

  deleteInboxMessage: async (id) => {
    set((s) => {
      const next = s.inbox.filter((m) => m.id !== id);
      return {
        inbox: next,
        inboxUnread: next.filter((m) => m.readAt === null).length,
        selectedInboxId: s.selectedInboxId === id ? (next[0]?.id ?? null) : s.selectedInboxId,
      };
    });
    try {
      const res = await fetch(`${INBOX_API}/${encodeURIComponent(id)}/delete`, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (res.ok) {
        const data = await res.json() as { unreadCount: number };
        set({ inboxUnread: data.unreadCount });
      }
    } catch { /* ignore */ }
  },
}));

// ── 시작 & 생명주기 ────────────────────────────────────────

readPending();
refresh();
async function start() {
  await poll(true);
  if (useBlueprints.getState().status !== "ready") { setTimeout(() => void start(), 3000); return; }
  if (pending.size) schedule(0);
  void useBlueprints.getState().fetchInbox();
  setInterval(() => void poll(), POLL_MS);
  // 탭이 숨겨져 있을 때는 불필요한 폴링을 멈추되, 진행 중인 봇 전달이 있으면 백그라운드에서도 완료 응답을 확인해 Windows 알림을 띄운다.
  setInterval(() => {
    const st = useBlueprints.getState();
    const awaiting = st.deliveries.some((d) => ["requested", "claimed", "sent", "working", "waiting"].includes(d.state));
    if (!document.hidden || awaiting) void st.fetchInbox();
  }, INBOX_POLL_MS);
}
window.addEventListener("relay:open-inbox", (event) => {
  const id = (event as CustomEvent<{ id?: unknown }>).detail?.id;
  if (typeof id !== "string" || !id) return;
  useDesktop.getState().open("blueprint");
  void useBlueprints.getState().openInboxMessage(id);
});
function leaveNow() {
  writePending();
  if (!pending.size || useBlueprints.getState().status !== "ready") return;
  const text = JSON.stringify({
    upserts: [...pending.values()].filter((e) => e.value !== null).map((e) => e.value),
    deletes: [...pending].filter(([, e]) => e.value === null).map(([id]) => id),
  });
  if (text.length < 60_000) void fetch(API, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: text }).catch(() => {});
}
window.addEventListener("pagehide", leaveNow);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void flushBlueprints();
  else { void poll(); void useBlueprints.getState().fetchInbox(); }
});
void start();
