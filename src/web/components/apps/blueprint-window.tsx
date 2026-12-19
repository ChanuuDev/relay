import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowDown, ArrowUp, Bot, Check, CheckCircle2, ChevronRight, ClipboardCopy, Code2, ExternalLink, FileText,
  Folder as FolderIcon, FolderOpen, FolderTree, Inbox, KanbanSquare, LayoutGrid, Link2, ListChevronsDownUp, MessageSquareText, MessagesSquare, Paperclip, Plus,
  RefreshCw, Search, Send, ShieldCheck, Sparkles, Terminal, Trash2, Undo2, Unlink, X,
} from "lucide-react";
import {
  blueprintCommand, blueprintLabel, blueprintReference, BLUEPRINT_WORKFLOW_LABELS, BLUEPRINT_WORKFLOWS, BOT_STATUS_LABELS, canConnect, compileBlueprint,
  CONTENT_MODE_LABELS, CONTENT_MODES, DELIVERY_STATE_LABELS, DELIVERY_STYLE_LABELS, DELIVERY_STYLES,
  GROUP_PRIORITIES, GROUP_PRIORITY_LABELS, NODE_PORTS, PROMPT_KIND_LABELS, PROMPT_KINDS, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintNode, type BlueprintWorkflow, type BotDelivery, type CompiledBlueprint,
  type ContentMode, type DeliveryStyle, type GroupPriority, type NoteItem, type PromptKind, type Session,
} from "@relay/core";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { SplitView } from "../desktop/split-view";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { useDesktop } from "../../lib/desktop-store";
import { childMap, labelOf, noteCounts, pathOf, search as searchNotes, useNotes, visibleRows, type Folder, type Item, type Items, type Note } from "../../lib/notes";
import { resource, type BriefSession, type ListData } from "../../lib/queries";
import { deliveryChatLabel, NODE_META, PALETTE_NODES, useBlueprints } from "../../lib/blueprint";
import { bundleKey, openBoard, openNote, usePlanner } from "../../lib/planner";
import { BlueprintCanvas } from "./blueprint-canvas";
import { BlueprintBotsView } from "./blueprint-bots";
import { BlueprintInboxView } from "./blueprint-inbox";
import { ReplyThread } from "./blueprint-thread";
import { BlueprintPickerDialog, type BlueprintPickerRequest, type BlueprintPickerResult } from "./blueprint-picker";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { FullscreenRow } from "../../mobile/fullscreen";
import { closePanel, openPanel } from "../../mobile/nav";
import { Heading, PanelSlot, useMobileApp } from "../../mobile/slots";
import { BlueprintInfo, BlueprintLists, BlueprintViews, EdgeInfo, NodeActions, NodeSource, OutputPreview, pickNode } from "../../mobile/screens/blueprint-parts";
import { canvas } from "../../mobile/screens/blueprint-touch";

const NONE_SELECT = "__none__";

/** 블루프린트 전용 shadcn 유리 드롭다운(Radix Select). 빈 값("")을 안전하게 처리한다. */
export function BpSelect({
  value,
  onValueChange,
  options,
  placeholder = "선택…",
  allowEmptyLabel,
  ariaLabel,
  className,
  disabled,
  prefix,
  side,
}: {
  value: string;
  onValueChange: (next: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
  allowEmptyLabel?: string;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
  prefix?: ReactNode;
  side?: "top" | "bottom";
}) {
  const hasMatch = Boolean(value) && options.some((o) => o.value === value);
  const controlledValue = hasMatch ? value : allowEmptyLabel ? NONE_SELECT : "";
  return (
    <Select
      value={controlledValue}
      onValueChange={(next) => onValueChange(next === NONE_SELECT ? "" : next)}
      disabled={disabled}
    >
      <SelectTrigger size="sm" aria-label={ariaLabel} className={className ? `bp-select-trigger ${className}` : "bp-select-trigger"}>
        {prefix}
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" side={side} sideOffset={6} className="bp-select-content">
        {allowEmptyLabel && <SelectItem value={NONE_SELECT}>{allowEmptyLabel}</SelectItem>}
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const timeFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

const toNoteItem = (item: Item): NoteItem => (item.kind === "note" ? item : { ...item, updatedAt: item.createdAt });

function deliveryFallbackSummary(d: BotDelivery): string {
  switch (d.state) {
    case "requested": return "로컬 PC 봇 워커의 전달을 기다리고 있습니다…";
    case "claimed": return `${d.targetName}에게 메시지를 전송하고 있습니다…`;
    case "sent": return `${d.targetName}에 전달되었습니다. 봇 응답을 기다리는 중…`;
    case "working": return `${d.targetName}이(가) 작업을 진행 중입니다…`;
    case "waiting": return `${d.targetName}의 응답을 기다리고 있습니다…`;
    case "finished": return `${d.targetName}의 응답이 도착했습니다.`;
    case "failed": return "전달에 실패했습니다.";
    case "cancelled": return "전달이 취소되었습니다.";
  }
}

export function BlueprintWindow({ copy }: { copy: (value: string) => void | Promise<void> }) {
  const isOpen = useDesktop((s) => s.windows.blueprint.open);
  // 모바일 화면은 같은 캔버스와 편집기를 쓰고, 도구와 목록을 패널과 하단 막대로 옮긴다(src/web/mobile/screens/blueprint-parts.tsx).
  const mobile = useMobileApp() !== null;

  const blueprintsMap = useBlueprints((s) => s.blueprints);
  const status = useBlueprints((s) => s.status);
  const sync = useBlueprints((s) => s.sync);
  const selectedId = useBlueprints((s) => s.selectedId);
  const selectedNodeId = useBlueprints((s) => s.selectedNodeId);
  const selectedEdgeId = useBlueprints((s) => s.selectedEdgeId);
  const view = useBlueprints((s) => s.view);
  const inspectorTab = useBlueprints((s) => s.inspectorTab);
  const selectedBotId = useBlueprints((s) => s.selectedBotId);
  const bots = useBlueprints((s) => s.bots);
  const botsLoading = useBlueprints((s) => s.botsLoading);
  const deliveries = useBlueprints((s) => s.deliveries);
  const deliveriesLoading = useBlueprints((s) => s.deliveriesLoading);
  const inbox = useBlueprints((s) => s.inbox);
  const inboxUnread = useBlueprints((s) => s.inboxUnread);
  const undoStack = useBlueprints((s) => s.undoStack);

  const selectBlueprint = useBlueprints((s) => s.selectBlueprint);
  const selectNode = useBlueprints((s) => s.selectNode);
  const setView = useBlueprints((s) => s.setView);
  const setInspectorTab = useBlueprints((s) => s.setInspectorTab);
  const setSelectedBotId = useBlueprints((s) => s.setSelectedBotId);
  const createBlueprint = useBlueprints((s) => s.createBlueprint);
  const updateBlueprintMeta = useBlueprints((s) => s.updateBlueprintMeta);
  const removeBlueprint = useBlueprints((s) => s.removeBlueprint);
  const addNode = useBlueprints((s) => s.addNode);
  const updateNodeData = useBlueprints((s) => s.updateNodeData);
  const removeNode = useBlueprints((s) => s.removeNode);
  const removeEdge = useBlueprints((s) => s.removeEdge);
  const retargetNodeOutput = useBlueprints((s) => s.retargetNodeOutput);
  const reorderEdge = useBlueprints((s) => s.reorderEdge);
  const autoLayout = useBlueprints((s) => s.autoLayout);
  const undo = useBlueprints((s) => s.undo);
  const fetchBots = useBlueprints((s) => s.fetchBots);
  const fetchDeliveries = useBlueprints((s) => s.fetchDeliveries);
  const fetchInbox = useBlueprints((s) => s.fetchInbox);
  const openInboxMessage = useBlueprints((s) => s.openInboxMessage);
  const deliverBlueprint = useBlueprints((s) => s.deliverBlueprint);
  const replyDelivery = useBlueprints((s) => s.replyDelivery);
  const openDeliveryChat = useBlueprints((s) => s.openDeliveryChat);

  const items = useNotes((s) => s.items);
  const sessionsQuery = useQuery(resource<ListData<Session>>("/api/v1/sessions?limit=80", isOpen));

  const [memoSearch, setMemoSearch] = useState("");
  const [treeExpanded, setTreeExpanded] = useState<Record<string, true>>({});
  const [renamingBpId, setRenamingBpId] = useState<string | null>(null);
  const [picker, setPicker] = useState<BlueprintPickerRequest | null>(null);
  const [deliveryStyle, setDeliveryStyle] = useState<DeliveryStyle>("hybrid");
  const [orcaChatMode, setOrcaChatMode] = useState<string>("new");
  const [orcaKind, setOrcaKind] = useState<"handoff" | "question">("handoff");
  const [subject, setSubject] = useState("");
  const [extraNote, setExtraNote] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [showAttachPreview, setShowAttachPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusy, setReplyBusy] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const sendingNow = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    void fetchBots();
    void fetchDeliveries(undefined, true);
    void fetchInbox();
  }, [isOpen, fetchBots, fetchDeliveries, fetchInbox]);

  const hasActiveDelivery = useMemo(
    () => deliveries.some((d) => ["requested", "claimed", "sent", "working", "waiting"].includes(d.state)),
    [deliveries],
  );

  // 창이 열려 있는 동안 수신함(봇 회신)과 진행 중인 전달 상태를 4초마다 자동 동기화한다.
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (hasActiveDelivery) void fetchDeliveries(undefined, true);
      else void fetchInbox();
    }, 4000);
    return () => clearInterval(timer);
  }, [isOpen, hasActiveDelivery, fetchDeliveries, fetchInbox]);

  const blueprints = useMemo(
    () => Object.values(blueprintsMap).sort((a, b) => b.updatedAt - a.updatedAt),
    [blueprintsMap],
  );
  const active = selectedId ? blueprintsMap[selectedId] ?? null : (blueprints[0] ?? null);
  const shortRefs = useMemo(() => shortBlueprintRefs(blueprints.map((b) => b.id)), [blueprints]);
  const shortId = active ? (shortRefs.get(active.id) ?? active.id.slice(0, 8)) : "";

  const notesList = useMemo(
    () => Object.values(items).filter((i): i is Note => i.kind === "note").sort((a, b) => b.updatedAt - a.updatedAt),
    [items],
  );
  const foldersList = useMemo(
    () => Object.values(items).filter((i): i is Folder => i.kind === "folder").sort((a, b) => a.name.localeCompare(b.name, "ko")),
    [items],
  );
  const sessionList = sessionsQuery.data?.items ?? [];
  const sessionMap = useMemo(() => new Map(sessionList.map((s) => [s.id, s])), [sessionList]);

  const compiled: CompiledBlueprint | null = useMemo(() => {
    if (!active) return null;
    return compileBlueprint(
      active,
      { notes: Object.values(items).map(toNoteItem), sessions: sessionList },
      { shortId },
    );
  }, [active, items, sessionList, shortId]);

  // 이 설계도에서 나온 Task(받은 에이전트가 relay task plan --blueprint로 등록한 것)의 진행
  const plannerTasks = usePlanner((state) => state.tasks);
  const taskProgress = useMemo(() => {
    if (!active) return null;
    const mine = Object.values(plannerTasks).filter((task) => task.blueprint === active.id);
    return mine.length ? { total: mine.length, done: mine.filter((task) => task.status === "done").length, doing: mine.filter((task) => task.status === "doing").length } : null;
  }, [plannerTasks, active]);

  const selectedNode = useMemo(
    () => active?.graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [active, selectedNodeId],
  );

  const selectedEdge = useMemo(() => active?.graph.edges.find((e) => e.id === selectedEdgeId) ?? null, [active, selectedEdgeId]);

  const outputNode = useMemo(
    () => active?.graph.nodes.find((n) => n.type === "output"),
    [active],
  );

  useEffect(() => {
    if (outputNode?.type === "output") setDeliveryStyle(outputNode.data.deliveryStyle);
  }, [active?.id, outputNode]);

  useEffect(() => {
    setOrcaChatMode("new");
  }, [selectedBotId]);

  const memoTree = useMemo(() => {
    const map = childMap(items);
    return { map, counts: noteCounts(items, map) };
  }, [items]);

  const memoHits = useMemo(
    () => (memoSearch.trim() ? searchNotes(items, memoSearch) : []),
    [items, memoSearch],
  );

  const selectedAttachTarget = selectedNode && selectedNode.type !== "output" ? selectedNode : null;
  const selectedAttachName = selectedAttachTarget
    ? (selectedAttachTarget.type === "group" ? (selectedAttachTarget.data.heading.trim() || "주제 박스")
      : selectedAttachTarget.type === "note" && selectedAttachTarget.data.noteId && items[selectedAttachTarget.data.noteId] ? labelOf(items[selectedAttachTarget.data.noteId]!)
      : selectedAttachTarget.type === "prompt" ? (selectedAttachTarget.data.title.trim() || PROMPT_KIND_LABELS[selectedAttachTarget.data.kind])
      : NODE_META[selectedAttachTarget.type].short)
    : null;

  const toggleTreeFolder = (id: string, open?: boolean) => {
    setTreeExpanded((cur) => {
      const nextOpen = open ?? !cur[id];
      if (Boolean(cur[id]) === nextOpen) return cur;
      const next = { ...cur };
      if (nextOpen) next[id] = true; else delete next[id];
      return next;
    });
  };
  const collapseAllTree = () => setTreeExpanded({});
  const addSidebarItem = (item: Item) => {
    if (!active) return;
    // 주제 박스 등 상위 노드가 선택돼 있으면 그 하위로 바로 붙이고, 아니면 강제 연결 없이 독립 노드로 배치한다.
    const attach = selectedAttachTarget ? { attachTo: { nodeId: selectedAttachTarget.id }, selectNew: false } : { autoWireToOutput: false, ...(mobile ? spotInView() : {}) };
    const added = item.kind === "note"
      ? addNode(active.id, "note", { data: { noteId: item.id, mode: "ref" }, ...attach })
      : addNode(active.id, "folder", { data: { sourceKind: "folder", target: item.id, recursive: true, sortBy: "tree", maxNotes: 30 }, ...attach });
    if (mobile) reveal(added);
  };
  /** 모바일에서 새 노드를 둘 자리: 보고 있는 곳의 가운데에서 가장 가까운 빈자리. 다른 노드를 덮지 않는다. */
  function spotInView() {
    const WIDE = 268, TALL = 190, GAP = 28, STEP = 40;
    const centre = canvas.current?.centre() ?? { x: 200, y: 160 };
    const start = { x: Math.round(centre.x - WIDE / 2), y: Math.round(centre.y - TALL / 2) };
    // 노드의 높이는 내용마다 달라 그려진 크기를 읽는다. 배율은 offset 크기에 들지 않는다.
    const taken = (active?.graph.nodes ?? []).map((node) => {
      const drawn = document.querySelector<HTMLElement>(`.bp-node[data-node-id="${CSS.escape(node.id)}"]`);
      return { x: node.x, y: node.y, wide: drawn?.offsetWidth ?? WIDE, tall: drawn?.offsetHeight ?? TALL };
    });
    const free = (x: number, y: number) => taken.every((box) => x >= box.x + box.wide + GAP || box.x >= x + WIDE + GAP || y >= box.y + box.tall + GAP || box.y >= y + TALL + GAP);
    let best = { ...start, far: Infinity };
    for (let down = -24; down <= 24; down += 1) for (let over = -24; over <= 24; over += 1) {
      const far = Math.hypot(down, over), x = start.x + over * STEP, y = start.y + down * STEP;
      if (far < best.far && free(x, y)) best = { x, y, far };
    }
    return { x: best.x, y: best.y };
  }
  /** 패널을 닫고 막 더한 노드를 보여 준다. */
  function reveal(id: string | null) {
    closePanel();
    if (id) requestAnimationFrame(() => canvas.current?.show(id));
  }

  const botItems = bots?.items ?? [];
  const adapterLabels = useMemo(() => new Map((bots?.adapters ?? []).map((a) => [a.id, a.label])), [bots?.adapters]);
  const selectedBot = botItems.find((b) => b.id === selectedBotId) ?? botItems[0] ?? null;
  const activeDeliveries = useMemo(
    () => (active ? deliveries.filter((d) => d.blueprintId === active.id).slice(0, 6) : []),
    [deliveries, active],
  );

  const panelContext = (blueprint: Blueprint) => ({ blueprint, items, sessions: sessionMap, onOpenNote: openNote, onOpenPicker: setPicker });
  const canUndo = Boolean(active && (undoStack[active.id]?.length ?? 0) > 0);
  const onlineBotsCount = botItems.filter((b) => b.status === "online").length;

  function openOutputPicker(kind: "must" | "context" | "sessions") {
    if (!outputNode) return;
    setPicker({ kind, targetNodeId: outputNode.id, targetPort: kind });
  }

  function handlePickerConfirm(req: BlueprintPickerRequest, res: BlueprintPickerResult) {
    if (!active) return;
    if (req.kind === "assign-session") {
      if (res.sessions[0]) updateNodeData(active.id, req.sessionNodeId, { sessionId: res.sessions[0] });
      return;
    }
    const attach = req.kind === "group"
      ? { nodeId: req.targetNodeId }
      : { nodeId: req.targetNodeId, portId: req.targetPort };
    for (const noteId of res.notes) {
      addNode(active.id, "note", { data: { noteId, mode: "ref" }, attachTo: attach, selectNew: false });
    }
    for (const folderId of res.folders) {
      addNode(active.id, "folder", { data: { sourceKind: "folder", target: folderId, recursive: true, sortBy: "tree", maxNotes: 30 }, attachTo: attach, selectNew: false });
    }
    for (const sessionId of res.sessions) {
      addNode(active.id, "session", { data: { sessionId, includeHistory: res.includeHistory, includeChain: res.includeChain }, attachTo: attach, selectNew: false });
    }
  }

  function handleCreateBlankContext(req: BlueprintPickerRequest) {
    setPicker(null);
    if (!active || req.kind === "assign-session") return;
    const attach = req.kind === "group"
      ? { nodeId: req.targetNodeId }
      : { nodeId: req.targetNodeId, portId: req.targetPort };
    addNode(active.id, "prompt", { data: { kind: "context", title: "새 컨텍스트", text: "" }, attachTo: attach });
  }

  function startDragPayload(e: DragEvent, payload: unknown) {
    e.dataTransfer.setData("application/x-relay-bp", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "copy";
  }

  async function handleDeliver(overrideNote?: string) {
    // 두 번 눌러도 한 번만 보낸다. 상태(sending)는 다음에 그릴 때야 바뀐다.
    if (!active || !selectedBot || sendingNow.current) return;
    sendingNow.current = true;
    const noteText = (overrideNote !== undefined ? overrideNote : extraNote).trim();
    setSending(true);
    setSendFeedback(null);
    try {
      const options: Record<string, unknown> = {};
      if (selectedBot.adapterId === "orca") {
        options.type = orcaKind;
        options.chat = orcaChatMode || "new";
      }
      const { delivery } = await deliverBlueprint(active.id, {
        target: {
          adapterId: selectedBot.adapterId,
          targetId: selectedBot.id,
          deviceId: selectedBot.deviceId,
          label: selectedBot.name,
          options,
        },
        subject: subject.trim() || blueprintLabel(active),
        extraNote: noteText,
        deliveryStyle,
        options,
      });
      if (delivery.state === "failed") {
        setSendFeedback({ ok: false, text: delivery.error || "전달에 실패했습니다." });
      } else {
        setSendFeedback({ ok: true, text: `${delivery.targetName}에게 전달했습니다 (${DELIVERY_STATE_LABELS[delivery.state]}).` });
        if (overrideNote !== undefined) setChatInput("");
        else setExtraNote("");
      }
    } catch (err) {
      setSendFeedback({ ok: false, text: err instanceof Error ? err.message : "봇 전달에 실패했습니다." });
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  }

  async function handleOpenDelivery(delivery: BotDelivery) {
    try {
      await openDeliveryChat(delivery.id);
    } catch (err) {
      setSendFeedback({ ok: false, text: err instanceof Error ? err.message : "봇 채팅을 열 수 없습니다." });
    }
  }

  async function handleReply(delivery: BotDelivery) {
    const text = (replyDrafts[delivery.id] ?? "").trim();
    if (!text) return;
    setReplyBusy((m) => ({ ...m, [delivery.id]: true }));
    try {
      await replyDelivery(delivery.id, text);
      setReplyDrafts((m) => ({ ...m, [delivery.id]: "" }));
    } catch (err) {
      setSendFeedback({ ok: false, text: err instanceof Error ? err.message : "회신 실패" });
    } finally {
      setReplyBusy((m) => ({ ...m, [delivery.id]: false }));
    }
  }

  const memoPicker = (
    <section className="bp-side-block bp-side-memos">
        <div className="bp-side-head bp-side-head-memos">
          <h3>메모 · 폴더 ({notesList.length})</h3>
        </div>
        <div className="bp-tree-search">
          <InputGroup>
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput
              value={memoSearch}
              onChange={(e) => setMemoSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape" && memoSearch) { e.stopPropagation(); setMemoSearch(""); } }}
              placeholder="메모·폴더 검색"
              aria-label="캔버스에 넣을 메모 검색"
              autoComplete="off"
              spellCheck={false}
              maxLength={200}
            />
            {memoSearch && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" aria-label="검색어 지우기" onClick={() => setMemoSearch("")}>
                  <X aria-hidden="true" />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="notes-side-tool"
            aria-label="폴더 모두 접기"
            title="폴더 모두 접기"
            disabled={!Object.keys(treeExpanded).length || Boolean(memoSearch.trim())}
            onClick={collapseAllTree}
          >
            <ListChevronsDownUp aria-hidden="true" />
          </Button>
        </div>
        <p className="bp-tree-attach-hint">
          {selectedAttachName
            ? <><strong>「{selectedAttachName}」</strong> 하위로 + 추가 · 빈 곳에 끌면 독립 배치</>
            : <>우클릭: 빈 그룹·빈 컨텍스트 · 끌어서 그룹에 연결</>}
        </p>
        {memoSearch.trim() ? (
          <BlueprintMemoSearch
            items={items}
            hits={memoHits}
            onAdd={addSidebarItem}
            onDragItem={(e, item) => {
              startDragPayload(e, { kind: item.kind, id: item.id });
              e.dataTransfer.setData("text/plain", labelOf(item));
            }}
          />
        ) : (
          <BlueprintMemoTree
            items={items}
            map={memoTree.map}
            counts={memoTree.counts}
            expanded={treeExpanded}
            onToggle={toggleTreeFolder}
            onAdd={addSidebarItem}
            onDragItem={(e, item) => {
              startDragPayload(e, { kind: item.kind, id: item.id });
              e.dataTransfer.setData("text/plain", labelOf(item));
            }}
          />
        )}
      </section>
  );

  const syncLabel = status === "loading" ? "불러오는 중" : status === "error" ? "연결 대기"
    : sync === "saving" ? "저장 중…" : sync === "offline" ? "오프라인 대기" : sync === "rejected" ? "저장 오류" : "저장됨";

  return (
    <Window
      id="blueprint"
      bodyClassName="bp-window-body"
      header={mobile ? undefined :
        <WindowTitleBar
          id="blueprint"
          icons={
            view === "canvas" ? (
              <div className="bp-title-tools" role="group" aria-label="블루프린트 도구">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="새 설계도" title="새 설계도" onClick={() => createBlueprint()}>
                  <Plus aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={!active} aria-label="그룹 추가" title="그룹 추가: 하위 메모와 그룹을 묶을 빈 그룹 (보드 우클릭으로도 가능)" onClick={() => active && addNode(active.id, "group")}>
                  <FolderTree aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={!outputNode} aria-label="필수 기준" title="필수 기준에 연결할 메모·폴더·세션 선택" onClick={() => openOutputPicker("must")}>
                  <ShieldCheck aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" disabled={!outputNode} aria-label="작업 세션" title="작업 세션에 연결할 세션 선택" onClick={() => openOutputPicker("sessions")}>
                  <Terminal aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="자동 정렬" title="자동 정렬"
                  disabled={!active} onClick={() => active && autoLayout(active.id)}>
                  <Sparkles aria-hidden="true" />
                </Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)"
                  disabled={!canUndo} onClick={() => active && undo(active.id)}>
                  <Undo2 aria-hidden="true" />
                </Button>
              </div>
            ) : undefined
          }
          right={
            view === "canvas" && ((active && taskProgress) || compiled) ? (
              <div className="bp-progress-tools">
                {active && taskProgress && (
                  <button
                    type="button"
                    className="bp-token-pill bp-task-pill"
                    data-done={taskProgress.done === taskProgress.total ? "" : undefined}
                    data-tooltip={`이 설계도에서 나온 Task ${taskProgress.total}개 — 업무 보드에서 보기`}
                    onClick={() => openBoard({ bundle: bundleKey("blueprint", active.id) })}
                  >
                    <KanbanSquare aria-hidden="true" />
                    <span>Task {taskProgress.done}/{taskProgress.total}</span>
                    {taskProgress.doing > 0 && <span className="bp-task-doing" aria-label={`진행 중 ${taskProgress.doing}개`} />}
                  </button>
                )}
                {compiled && (
                  <button
                    type="button"
                    className="bp-token-pill"
                    data-warn={compiled.warnings.length ? "" : undefined}
                    data-tooltip="조립 미리 보기 및 봇 전달 열기"
                    onClick={() => setInspectorTab("deliver")}
                  >
                    <span>약 {compiled.tokens.toLocaleString()} / {compiled.budget.toLocaleString()} tok</span>
                    {compiled.warnings.length > 0 && (
                      <span className="bp-token-warn"><AlertTriangle aria-hidden="true" />{compiled.warnings.length}</span>
                    )}
                  </button>
                )}
              </div>
            ) : undefined
          }
        >
          <div className="bp-mode-tabs" data-view={view} role="tablist" aria-label="블루프린트 화면 전환">
            <button
              type="button"
              role="tab"
              aria-selected={view === "canvas"}
              className="bp-mode-tab"
              data-active={view === "canvas" ? "" : undefined}
              onClick={() => setView("canvas")}
            >
              <LayoutGrid aria-hidden="true" />캔버스
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "bots"}
              className="bp-mode-tab"
              data-active={view === "bots" ? "" : undefined}
              onClick={() => { setView("bots"); void fetchBots(); }}
            >
              <Bot aria-hidden="true" />봇 목록
              <span className="bp-count-pill" data-tooltip={`전체 ${botItems.length}개 · 온라인 ${onlineBotsCount}개`}>{botItems.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "inbox"}
              className="bp-mode-tab"
              data-active={view === "inbox" ? "" : undefined}
              onClick={() => { setView("inbox"); void fetchInbox(); }}
            >
              <Inbox aria-hidden="true" />수신함
              {inboxUnread > 0
                ? <span className="bp-count-pill bp-count-pill-unread" data-tooltip={`안 읽은 응답 ${inboxUnread}건`}>{inboxUnread}</span>
                : inbox.length > 0 && <span className="bp-count-pill" data-tooltip={`전체 응답 ${inbox.length}건`}>{inbox.length}</span>}
            </button>
          </div>
        </WindowTitleBar>
      }
    >
      <AppAi app="blueprint" context={view === "canvas" && active ? {
        label: "설계도 · " + blueprintLabel(active), info: "선택한 블루프린트 ID " + active.id,
      } : undefined} />
      {mobile && <>
        <Heading title={view === "inbox" ? "수신함" : view === "bots" ? "봇 목록" : "블루프린트"} subtitle={view === "canvas" ? (active ? blueprintLabel(active) : "설계도 없음") : "블루프린트"} />
        <PanelSlot side="left"><BlueprintViews view={view} unread={inboxUnread} onView={(next) => {
          setView(next);
          if (next === "bots") void fetchBots(); else if (next === "inbox") void fetchInbox();
        }} /></PanelSlot>
      </>}
      {view === "bots" ? (
        <BlueprintBotsView />
      ) : view === "inbox" ? (
        <BlueprintInboxView
          copy={copy}
          onOpenBlueprint={(bpId) => {
            selectBlueprint(bpId);
            setView("canvas");
          }}
        />
      ) : (
        <SplitView
          name="blueprint"
          label="설계도·메모 목록"
          className="bp-split"
          defaultWidth={272}
          minWidth={200}
          maxWidth={560}
          minMain={340}
          mobile={{ title: "" }}
          side={mobile ? (
            <BlueprintLists
              blueprints={blueprints}
              active={active}
              rename={(bp) => renamingBpId === bp.id ? <BlueprintRenameField blueprint={bp} onCommit={(title) => { updateBlueprintMeta(bp.id, { title }); setRenamingBpId(null); }} onCancel={() => setRenamingBpId(null)} /> : null}
              onSelect={(id) => { selectBlueprint(id); closePanel(); }}
              onCreate={() => createBlueprint()}
              onRename={setRenamingBpId}
              onRemove={removeBlueprint}
              onAdd={(type) => { if (active) reveal(addNode(active.id, type, { autoWireToOutput: false, ...spotInView() })); }}
            >
              {memoPicker}
            </BlueprintLists>
          ) : (
            <aside className="bp-sidebar material-chrome" aria-label="설계도 및 메모 목록">
              <section className="bp-side-block">
                <div className="bp-side-head">
                  <h3>설계도 ({blueprints.length})</h3>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label="새 설계도 만들기" title="새 설계도 만들기" onClick={() => createBlueprint()}>
                    <Plus aria-hidden="true" />
                  </Button>
                </div>
                <div className="bp-bp-list" role="listbox" aria-label="블루프린트 목록">
                  {blueprints.map((bp) => {
                    const selected = bp.id === active?.id;
                    const renaming = renamingBpId === bp.id;
                    return (
                      <div
                        key={bp.id}
                        role="option"
                        aria-selected={selected}
                        className="bp-bp-row"
                        data-selected={selected ? "" : undefined}
                        onClick={() => selectBlueprint(bp.id)}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          selectBlueprint(bp.id);
                          setRenamingBpId(bp.id);
                        }}
                      >
                        <div className="bp-bp-row-main">
                          {renaming ? (
                            <BlueprintRenameField
                              blueprint={bp}
                              onCommit={(title) => {
                                updateBlueprintMeta(bp.id, { title });
                                setRenamingBpId(null);
                              }}
                              onCancel={() => setRenamingBpId(null)}
                            />
                          ) : (
                            <span className="bp-bp-row-title" data-tooltip="더블 클릭하여 이름 변경">{blueprintLabel(bp)}</span>
                          )}
                          <span className="bp-bp-row-sub">노드 {bp.graph.nodes.length} · 선 {bp.graph.edges.length}{bp.slug ? ` · ${bp.slug}` : ""}</span>
                        </div>
                        {!renaming && (
                          <button
                            type="button"
                            className="bp-row-del"
                            aria-label={`${blueprintLabel(bp)} 삭제`}
                            data-tooltip="설계도 삭제"
                            onClick={(e) => { e.stopPropagation(); removeBlueprint(bp.id); }}
                          >
                            <Trash2 aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!blueprints.length && (
                    <div className="bp-side-empty">
                      <p>설계도가 없습니다.</p>
                      <Button type="button" size="xs" onClick={() => createBlueprint()}>첫 설계도 만들기</Button>
                    </div>
                  )}
                </div>
              </section>

              {active && memoPicker}
              <div className="notes-footer">
                <span>설계도 {blueprints.length}개 · 메모 {notesList.length}개</span>
                <span className="notes-sync" data-sync={status === "ready" ? sync : status}>{syncLabel}</span>
              </div>
            </aside>
          )}
          main={
            active && compiled ? (
              <SplitView
                name="blueprint-inspector"
                label="속성·전달 패널"
                position="end"
                className="bp-split-inner"
                defaultWidth={316}
                minWidth={240}
                maxWidth={520}
                minMain={240}
                mobile={{ title: inspectorTab === "deliver" ? "조립 · 봇 전달" : selectedEdge ? "연결선" : selectedNode ? "노드" : "설계도 정보" }}
                main={
                  <section className="bp-center">
                    <BlueprintCanvas
                      key={active.id}
                      blueprint={active}
                      items={items}
                      sessions={sessionMap}
                      compiled={compiled}
                      onOpenNote={openNote}
                      onOpenPicker={setPicker}
                      onPreview={() => setPreview(true)}
                    />
                    {!mobile && <aside className="bp-floating-palette material-chrome" aria-label="노드 추가 팔레트">
                      <div className="bp-floating-palette-head">
                        <span>노드 추가</span>
                      </div>
                      <div className="bp-palette-list">
                        {PALETTE_NODES.map((type) => {
                          const meta = NODE_META[type];
                          return (
                            <button
                              key={type}
                              type="button"
                              className="bp-palette-btn"
                              style={{ ["--node-accent" as string]: meta.color }}
                              data-tooltip={`${meta.hint} (클릭 또는 드래그)`}
                              draggable
                              onDragStart={(e) => startDragPayload(e, { kind: "node", type })}
                              onClick={() => addNode(active.id, type, { autoWireToOutput: false })}
                            >
                              <span className="bp-palette-dot" />
                              <span>{meta.short}</span>
                            </button>
                          );
                        })}
                      </div>
                    </aside>}

                    {/* ── 캔버스 상단 중앙 봇 진행 상태 캡슐 ── */}
                    {activeDeliveries[0] && (() => {
                      const latest = activeDeliveries[0]!;
                      const latestInbox = inbox.find((m) => m.deliveryId === latest.id)
                        ?? (active ? inbox.find((m) => m.blueprintId === active.id) : undefined);
                      const botReply = [...latest.replies].reverse().find((r) => r.from === "bot");
                      const previewText = latest.error
                        || (latestInbox ? latestInbox.body.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim() : "")
                        || botReply?.text
                        || latest.summary
                        || deliveryFallbackSummary(latest);
                      return (
                        <div className="bp-chat-live bp-live-top material-menu" role="status" aria-label="봇 전달 진행 상태" data-state={latest.state}>
                          <span className="bp-chat-live-dot" data-state={latest.state} aria-hidden="true" />
                          <span className="bp-chat-live-state" data-state={latest.state}>
                            {DELIVERY_STATE_LABELS[latest.state]}
                          </span>
                          {latestInbox ? (
                            <button
                              type="button"
                              className="bp-chat-live-text bp-chat-live-open"
                              data-tooltip="수신함에서 전체 응답 보기"
                              onClick={() => void openInboxMessage(latestInbox.id)}
                            >
                              <strong>{latest.targetName}</strong>
                              {" · "}
                              {previewText}
                            </button>
                          ) : (
                            <span className="bp-chat-live-text" data-tooltip={previewText}>
                              <strong>{latest.targetName}</strong>
                              {" · "}
                              {previewText}
                            </span>
                          )}
                          <div className="bp-chat-live-actions">
                            {latestInbox && (
                              <button
                                type="button"
                                className="bp-chat-live-link bp-chat-live-inbox"
                                data-tooltip="수신함에서 전문 보기"
                                onClick={() => void openInboxMessage(latestInbox.id)}
                              >
                                <Inbox aria-hidden="true" />수신함
                              </button>
                            )}
                            {deliveryChatLabel(latest) && (
                              <button type="button" className="bp-chat-live-link" data-tooltip={latest.adapterId === "native" ? "이 전달의 채팅 열기" : "Orca에서 이 봇 채팅 열기"} onClick={() => void handleOpenDelivery(latest)}>
                                {latest.adapterId === "native" ? <MessagesSquare aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}{latest.adapterId === "native" ? "채팅" : "Orca"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="bp-chat-sync-btn"
                              aria-label="전달 상태 새로고침"
                              data-tooltip="전달 상태·응답 확인"
                              disabled={deliveriesLoading}
                              onClick={() => { void fetchDeliveries(undefined, true); void fetchInbox(); }}
                            >
                              <RefreshCw className={deliveriesLoading ? "bp-spin" : undefined} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {/* ── 캔버스 하단 글래스모피즘 대화형 전달 바 ── */}
                    {!mobile && <section className="bp-chat-dock" aria-label="대화형 설계도 전달">
                      {showAttachPreview && (
                        <div className="bp-chat-preview material-menu" role="region" aria-label="첨부된 설계도 미리 보기">
                          <div className="bp-chat-preview-head">
                            <span>첨부될 설계도 · 약 {compiled.tokens.toLocaleString()} tok</span>
                            <div className="bp-inline-actions">
                              <Button type="button" variant="ghost" size="icon-xs" aria-label="첨부 전문 복사" title="전문 복사" onClick={() => void copy(compiled.markdown)}>
                                <ClipboardCopy aria-hidden="true" />
                              </Button>
                              <Button type="button" variant="ghost" size="icon-xs" aria-label="미리 보기 닫기" onClick={() => setShowAttachPreview(false)}>
                                <X aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                          <pre className="bp-preview-md bp-chat-preview-body">{compiled.markdown}</pre>
                        </div>
                      )}

                      <form
                        className="bp-chat-card"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!selectedBot || sending) return;
                          void handleDeliver(chatInput);
                        }}
                      >
                        <textarea
                          className="bp-chat-textarea"
                          rows={2}
                          value={chatInput}
                          aria-label="봇에게 보낼 메시지"
                          placeholder={selectedBot ? `${selectedBot.name}에게 메시지 입력…` : "전달할 봇이 없습니다 (봇 목록 확인)"}
                          maxLength={2000}
                          disabled={!selectedBot || sending}
                          onChange={(e) => setChatInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              if (selectedBot && !sending) void handleDeliver(chatInput);
                            }
                          }}
                        />

                        <div className="bp-chat-footer">
                          <div className="bp-chat-attachments" aria-label="첨부된 설계도 컨텍스트">
                            <button
                              type="button"
                              className="bp-attach-chip bp-attach-chip-main"
                              data-open={showAttachPreview ? "" : undefined}
                              data-tooltip="클릭하여 첨부될 컴파일 설계도 미리 보기"
                              onClick={() => setShowAttachPreview((v) => !v)}
                            >
                              <Paperclip aria-hidden="true" />
                              <span>{blueprintLabel(active)}</span>
                              <span className="bp-attach-tok">{compiled.tokens.toLocaleString()} tok</span>
                            </button>
                            {compiled.directives.slice(0, 1).map((d, idx) => (
                              <button
                                key={`dir-${idx}`}
                                type="button"
                                className="bp-attach-chip"
                                data-kind="directive"
                                data-tooltip={d.text}
                                onClick={() => setShowAttachPreview((v) => !v)}
                              >
                                <MessageSquareText aria-hidden="true" />
                                <span>{d.title}</span>
                              </button>
                            ))}
                            {compiled.manifest.notes.slice(0, 1).map((n) => (
                              <button
                                key={`note-${n.id}`}
                                type="button"
                                className="bp-attach-chip"
                                data-kind="note"
                                data-tooltip={`${n.title} (${n.id})`}
                                onClick={() => setShowAttachPreview((v) => !v)}
                              >
                                <FileText aria-hidden="true" />
                                <span>{n.title}</span>
                              </button>
                            ))}
                            {(() => {
                              const total = compiled.directives.length + compiled.manifest.notes.length + compiled.manifest.sessions.length;
                              const shown = Math.min(1, compiled.directives.length) + Math.min(1, compiled.manifest.notes.length);
                              return total > shown ? (
                                <button type="button" className="bp-attach-chip" data-tooltip="첨부 항목 전체 미리 보기" onClick={() => setShowAttachPreview((v) => !v)}>
                                  +{total - shown}
                                </button>
                              ) : null;
                            })()}
                          </div>

                          <div className="bp-chat-controls">
                            <BpSelect
                              value={selectedBot?.id ?? ""}
                              onValueChange={(next) => setSelectedBotId(next || null)}
                              options={botItems.map((b) => ({ value: b.id, label: b.name }))}
                              placeholder="봇 없음"
                              ariaLabel="대화할 대상 봇"
                              className="bp-chat-bot-trigger"
                              disabled={!botItems.length}
                              prefix={<Bot className="bp-chat-bot-icon" aria-hidden="true" />}
                              side="top"
                            />
                            <button
                              type="submit"
                              className="bp-chat-send-btn"
                              aria-label="설계도와 메시지 전송"
                              data-tooltip={selectedBot ? `${selectedBot.name}에게 설계도와 메시지 전송 (Enter)` : "전달할 봇을 선택하세요"}
                              disabled={!selectedBot || sending}
                            >
                              <Send aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </form>
                    </section>}
                  </section>
                }
                side={
                  <aside className="bp-inspector material-chrome" aria-label="속성 및 봇 전달">
              <div className="bp-insp-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === "node"}
                  className="bp-insp-tab"
                  data-active={inspectorTab === "node" ? "" : undefined}
                  onClick={() => setInspectorTab("node")}
                >
                  노드 속성
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === "deliver"}
                  className="bp-insp-tab"
                  data-active={inspectorTab === "deliver" ? "" : undefined}
                  onClick={() => setInspectorTab("deliver")}
                >
                  조립 · 봇 전달
                </button>
              </div>

              <div className="bp-insp-scroll">
                {inspectorTab === "node" ? (<>
                  {mobile && (selectedEdge
                    ? <EdgeInfo edge={selectedEdge} {...panelContext(active)} />
                    : selectedNode ? <NodeSource node={selectedNode} {...panelContext(active)} />
                    : <BlueprintInfo blueprint={active} shortId={shortId} progress={taskProgress} undoable={canUndo} copy={copy}><FullscreenRow /></BlueprintInfo>)}
                  <NodeInspector
                    blueprint={active}
                    node={selectedNode}
                    items={items}
                    notes={notesList}
                    folders={foldersList}
                    sessions={sessionList}
                    onUpdateMeta={(patch) => updateBlueprintMeta(active.id, patch)}
                    onUpdateNode={(nodeId, patch) => updateNodeData(active.id, nodeId, patch)}
                    onRemoveNode={(nodeId) => removeNode(active.id, nodeId)}
                    onReorderEdge={(edgeId, delta) => reorderEdge(active.id, edgeId, delta)}
                    onRemoveEdge={(edgeId) => removeEdge(active.id, edgeId)}
                    onRetargetOutput={(nodeId, targetId, targetPort) => retargetNodeOutput(active.id, nodeId, targetId, targetPort)}
                    onSelectNode={(id) => (mobile ? pickNode(id) : selectNode(id))}
                    onOpenNote={openNote}
                    onOpenPicker={setPicker}
                  />
                  {mobile && selectedNode && <NodeActions node={selectedNode} {...panelContext(active)} />}
                </>) : (
                  <div className="bp-deliver-pane">
                    {/* ── 조립 요약 & 경고 ─────────────── */}
                    <section className="bp-insp-sec">
                      <div className="bp-insp-sec-head">
                        <h4>조립 결과</h4>
                        <code className="bp-hash">#{compiled.compiledHash.slice(0, 8)}</code>
                      </div>
                      <div className="bp-meter-wrap">
                        <div className="bp-meter-bar">
                          <div
                            className="bp-meter-fill"
                            data-over={compiled.tokens > compiled.budget ? "" : undefined}
                            style={{ width: `${Math.min(100, Math.round((compiled.tokens / Math.max(1, compiled.budget)) * 100))}%` }}
                          />
                        </div>
                        <div className="bp-meter-meta">
                          <span>메모 {compiled.manifest.notes.length} · 세션 {compiled.manifest.sessions.length} · 지시 {compiled.manifest.prompts} · 약 {compiled.tokens.toLocaleString()} / {compiled.budget.toLocaleString()} tok</span>
                        </div>
                      </div>

                      {compiled.warnings.length > 0 && (
                        <ul className="bp-warn-list">
                          {compiled.warnings.map((w, i) => (
                            <li key={i} className="bp-warn-item">
                              <AlertTriangle aria-hidden="true" />
                              <div className="bp-warn-body">
                                <span>{w.message}</span>
                                {w.code === "SUPERSEDED_NOTE" && w.nodeId && w.refId && (
                                  <button
                                    type="button"
                                    className="bp-warn-fix"
                                    onClick={() => updateNodeData(active.id, w.nodeId!, { noteId: w.refId })}
                                  >
                                    최신 문서로 교체
                                  </button>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}

                      <div className="bp-copy-row">
                        <Button type="button" variant="outline" size="xs" onClick={() => void copy(blueprintReference(active, shortId))}>
                          <Link2 aria-hidden="true" />참조 링크
                        </Button>
                        <Button type="button" variant="outline" size="xs" disabled={!compiled.treeText} onClick={() => void copy(compiled.treeText)}>
                          <FolderTree aria-hidden="true" />트리 복사
                        </Button>
                        <Button type="button" variant="outline" size="xs" onClick={() => void copy(blueprintCommand(active.slug || shortId))}>
                          <Code2 aria-hidden="true" />CLI 복사
                        </Button>
                        <Button type="button" variant="outline" size="xs" onClick={() => void copy(compiled.markdown)}>
                          <ClipboardCopy aria-hidden="true" />전문 복사
                        </Button>
                      </div>
                    </section>

                    {/* ── 봇 선택 & 전달 ───────────────── */}
                    <section className="bp-insp-sec bp-bot-send-box">
                      <div className="bp-insp-sec-head">
                        <h4>봇에게 전달</h4>
                        <div className="bp-inline-actions">
                          <Button type="button" variant="ghost" size="icon-xs" aria-label="봇 목록 새로고침" title="봇 목록 새로고침"
                            disabled={botsLoading} onClick={() => void fetchBots(true)}>
                            <RefreshCw className={botsLoading ? "bp-spin" : undefined} aria-hidden="true" />
                          </Button>
                          <button type="button" className="bp-link-btn" onClick={() => setView("bots")}>봇 목록 관리 →</button>
                        </div>
                      </div>

                      <div className="bp-field">
                        <span>대상 봇</span>
                        <BpSelect
                          ariaLabel="전달할 대상 봇"
                          value={selectedBot?.id ?? ""}
                          onValueChange={(next) => setSelectedBotId(next || null)}
                          placeholder="연결된 봇 없음 (봇 목록에서 확인)"
                          disabled={!botItems.length}
                          options={botItems.map((b) => ({
                            value: b.id,
                            label: `[${adapterLabels.get(b.adapterId) ?? b.adapterId}] ${b.name} (${BOT_STATUS_LABELS[b.status]})`,
                          }))}
                        />
                      </div>

                      {selectedBot?.adapterId === "orca" && (
                        <div className="bp-two-col">
                          <div className="bp-field">
                            <span>Orca 채팅</span>
                            <BpSelect
                              ariaLabel="Orca 채팅"
                              value={orcaChatMode}
                              onValueChange={setOrcaChatMode}
                              options={[
                                { value: "new", label: "새 채팅 시작" },
                                { value: "home", label: "Home 채팅" },
                                ...(selectedBot.chats ?? []).filter((c) => !c.closed && !c.home).map((c) => ({ value: c.id, label: c.title })),
                              ]}
                            />
                          </div>
                          <div className="bp-field">
                            <span>전달 성격</span>
                            <BpSelect
                              ariaLabel="전달 성격"
                              value={orcaKind}
                              onValueChange={(v) => setOrcaKind(v as "handoff" | "question")}
                              options={[
                                { value: "handoff", label: "작업 인계" },
                                { value: "question", label: "질문 · 협의" },
                              ]}
                            />
                          </div>
                        </div>
                      )}

                      <div className="bp-field">
                        <span>전달 방식</span>
                        <BpSelect
                          ariaLabel="전달 방식"
                          value={deliveryStyle}
                          onValueChange={(v) => setDeliveryStyle(v as DeliveryStyle)}
                          options={DELIVERY_STYLES.map((st) => ({ value: st, label: DELIVERY_STYLE_LABELS[st] }))}
                        />
                      </div>

                      <label className="bp-field">
                        <span>전달 제목 (비우면 설계도 이름)</span>
                        <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={blueprintLabel(active)} maxLength={200} />
                      </label>

                      <label className="bp-field">
                        <span>봇에게 덧붙일 한 마디 (선택)</span>
                        <Textarea value={extraNote} onChange={(e) => setExtraNote(e.target.value)} placeholder="예: 이 설계도대로 먼저 체크리스트를 정리해 주세요." rows={2} maxLength={2000} />
                      </label>

                      {sendFeedback && (
                        <div className={`bp-alert ${sendFeedback.ok ? "bp-alert-ok" : "bp-alert-err"}`} role="status">
                          {sendFeedback.ok ? <Check aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
                          <span>{sendFeedback.text}</span>
                        </div>
                      )}

                      <Button
                        type="button"
                        size="sm"
                        className="bp-send-btn"
                        disabled={!selectedBot || sending}
                        onClick={() => (mobile ? setConfirming(true) : void handleDeliver())}
                      >
                        <Send aria-hidden="true" />
                        {sending ? "전달 중…" : selectedBot ? `${selectedBot.name}에게 전달` : "전달할 봇을 선택하세요"}
                      </Button>
                    </section>

                    {/* ── 최근 전달 + 간단 회신 ─────────── */}
                    {activeDeliveries.length > 0 && (
                      <section className="bp-insp-sec">
                        <div className="bp-insp-sec-head">
                          <h4>이 설계도의 전달 기록</h4>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label="전달 기록 새로고침"
                            title="봇 진행 상태·응답 확인"
                            disabled={deliveriesLoading}
                            onClick={() => void fetchDeliveries(undefined, true)}
                          >
                            <RefreshCw className={deliveriesLoading ? "bp-spin" : undefined} aria-hidden="true" />
                          </Button>
                        </div>
                        <div className="bp-delivery-list bp-delivery-compact">
                          {activeDeliveries.map((d) => (
                            <article key={d.id} className="bp-delivery-card" data-state={d.state}>
                              <div className="bp-delivery-top">
                                <span className="bp-state-pill" data-state={d.state}>
                                  {(d.state === "sent" || d.state === "finished" || d.state === "waiting") && <CheckCircle2 aria-hidden="true" />}
                                  {DELIVERY_STATE_LABELS[d.state]}
                                </span>
                                <strong>{d.targetName}</strong>
                                <time className="bp-delivery-time">{timeFmt.format(d.updatedAt)}</time>
                              </div>
                              <p className="bp-delivery-summary">{d.summary || deliveryFallbackSummary(d)}</p>
                              {d.error && <p className="bp-delivery-error">{d.error}</p>}
                              {deliveryChatLabel(d) && (
                                <div className="bp-delivery-actions">
                                  <button type="button" className="bp-open-orca-btn" onClick={() => void handleOpenDelivery(d)}>
                                    {d.adapterId === "native" ? <MessagesSquare aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}{deliveryChatLabel(d)}
                                  </button>
                                </div>
                              )}
                              {d.replies.length > 0 && (
                                <ReplyThread replies={d.replies} botName={d.targetName} density="compact" />
                              )}
                              {(d.state === "sent" || d.state === "working" || d.state === "waiting" || d.state === "finished") && (
                                <form className="bp-reply-form" onSubmit={(e) => { e.preventDefault(); void handleReply(d); }}>
                                  <Input
                                    value={replyDrafts[d.id] ?? ""}
                                    onChange={(e) => setReplyDrafts((m) => ({ ...m, [d.id]: e.target.value }))}
                                    placeholder="간단 회신…"
                                  />
                                  <Button type="submit" size="xs" variant="outline" disabled={replyBusy[d.id] || !(replyDrafts[d.id] ?? "").trim()}>
                                    회신
                                  </Button>
                                </form>
                              )}
                            </article>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* ── 실시간 컴파일 Markdown 미리 보기 ── */}
                    <section className="bp-insp-sec">
                      <div className="bp-insp-sec-head">
                        <h4>컴파일된 설계도 미리 보기</h4>
                      </div>
                      <pre className="bp-preview-md">{compiled.markdown}</pre>
                    </section>
                  </div>
                )}
              </div>
                  </aside>
                }
              />
            ) : (
              <section className="bp-center">
                <div className="bp-empty-canvas">
                  <Sparkles aria-hidden="true" />
                  <h2>Relay Blueprint</h2>
                  <p>흩어진 메모·폴더·작업 세션·지시문을 노드로 엮어 하나의 설계도로 만들고, 원하는 봇에게 전달하세요.</p>
                  <div className="bp-empty-actions">
                    <Button type="button" size="sm" onClick={() => createBlueprint({ title: "새 작업 설계도" })}>
                      <Plus aria-hidden="true" />새 블루프린트 만들기
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => { setView("bots"); void fetchBots(); }}>
                      <Bot aria-hidden="true" />연결된 봇 목록 보기 ({botItems.length})
                    </Button>
                  </div>
                </div>
              </section>
            )
          }
        />
      )}
      {mobile && active && compiled && <>
        <OutputPreview open={preview} compiled={compiled} title={blueprintLabel(active)} copy={copy} onClose={() => setPreview(false)}
          onDeliver={() => { setPreview(false); setInspectorTab("deliver"); openPanel("right"); }} />
        <ConfirmDialog open={confirming} tone="plain" icon={<Send />} title={`${selectedBot?.name ?? "봇"}에게 전달할까요?`} confirmLabel="전달"
          description={<>「{blueprintLabel(active)}」을 보냅니다. 약 {compiled.tokens.toLocaleString()} tok{compiled.warnings.length ? `이고, 확인할 것이 ${compiled.warnings.length}개 있습니다.` : "입니다."}</>}
          onConfirm={() => void handleDeliver()} onClose={() => setConfirming(false)} onCloseFocus={() => document.getElementById("m-open-right")?.focus()} />
      </>}
      {active && (
        <BlueprintPickerDialog
          request={picker}
          blueprint={active}
          items={items}
          sessions={sessionList}
          onClose={() => setPicker(null)}
          onConfirm={handlePickerConfirm}
          onCreateBlankContext={handleCreateBlankContext}
        />
      )}
    </Window>
  );
}

/** 좌측 설계도 목록에서 더블 클릭해 설계도 이름을 바로 고치는 인라인 입력(Enter·포커스 이탈 저장, Esc 취소). */
function BlueprintRenameField({
  blueprint,
  onCommit,
  onCancel,
}: {
  blueprint: Blueprint;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    if (value === null) { onCancel(); return; }
    const trimmed = value.trim();
    if (trimmed && trimmed !== blueprint.title) onCommit(trimmed);
    else onCancel();
  };
  return (
    <input
      className="tree-rename bp-rename-input"
      defaultValue={blueprint.title}
      placeholder={blueprintLabel(blueprint)}
      aria-label="설계도 이름 변경"
      maxLength={200}
      autoFocus
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); finish(e.currentTarget.value); }
        else if (e.key === "Escape") { e.preventDefault(); finish(null); }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/** 메모 앱과 동일한 폴더·메모 계층 트리. 폴더를 펼쳐 개별 메모를 끌어다 놓거나, 폴더 자체를 통째로 끌어다 놓을 수 있다. */
function BlueprintMemoTree({
  items,
  map,
  counts,
  expanded,
  onToggle,
  onAdd,
  onDragItem,
}: {
  items: Items;
  map: Map<string | null, Item[]>;
  counts: Map<string, number>;
  expanded: Record<string, true>;
  onToggle: (id: string, open?: boolean) => void;
  onAdd: (item: Item) => void;
  onDragItem: (e: DragEvent, item: Item) => void;
}) {
  const rows = useMemo(() => visibleRows(items, expanded, map), [items, expanded, map]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);

  const visible = new Set(rows.map((r) => r.item.id));
  const tabbable = (focusedId && visible.has(focusedId) ? focusedId : rows[0]?.item.id) ?? null;

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-bp-tree-id="${CSS.escape(id)}"]`)?.focus());
  };

  function onKeyDown(e: KeyboardEvent<HTMLUListElement>) {
    const idx = rows.findIndex((r) => r.item.id === tabbable);
    const row = rows[idx];
    if (!row) return;
    if (e.key === "ArrowDown") { e.preventDefault(); focusRow(rows[Math.min(rows.length - 1, idx + 1)]?.item.id); }
    else if (e.key === "ArrowUp") { e.preventDefault(); focusRow(rows[Math.max(0, idx - 1)]?.item.id); }
    else if (e.key === "ArrowRight" && row.item.kind === "folder") {
      e.preventDefault();
      if (row.hasChildren && !expanded[row.item.id]) onToggle(row.item.id, true);
      else if (row.hasChildren) focusRow(rows[idx + 1]?.item.id);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (row.item.kind === "folder" && expanded[row.item.id]) onToggle(row.item.id, false);
      else if (row.item.parentId) focusRow(row.item.parentId);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (row.item.kind === "folder") onToggle(row.item.id);
      else onAdd(row.item);
    }
  }

  if (!rows.length) return <p className="bp-muted bp-pad-sm">표시할 메모나 폴더가 없습니다.</p>;

  return (
    <ul ref={treeRef} role="tree" aria-label="블루프린트 메모 트리" className="bp-memo-tree" onKeyDown={onKeyDown}>
      {rows.map((row) => {
        const { item, depth, hasChildren } = row;
        const open = item.kind === "folder" && Boolean(expanded[item.id]);
        const name = labelOf(item);
        const count = item.kind === "folder" ? (counts.get(item.id) ?? 0) : 0;
        return (
          <li
            key={item.id}
            role="treeitem"
            className="tree-item bp-tree-item"
            data-bp-tree-id={item.id}
            data-kind={item.kind}
            aria-label={name}
            aria-selected={item.id === focusedId}
            aria-level={depth + 1}
            aria-setsize={row.size}
            aria-posinset={row.index + 1}
            aria-expanded={item.kind === "folder" && hasChildren ? open : undefined}
            tabIndex={item.id === tabbable ? 0 : -1}
            draggable
            onDragStart={(e) => onDragItem(e, item)}
            onClick={() => {
              setFocusedId(item.id);
              if (item.kind === "folder") onToggle(item.id);
            }}
            onDoubleClick={() => {
              if (item.kind === "note") onAdd(item);
            }}
            style={{ "--depth": depth } as CSSProperties}
          >
            <div className="tree-row bp-tree-row">
              <span
                className="tree-chevron"
                aria-hidden="true"
                data-hidden={item.kind === "folder" && hasChildren ? undefined : ""}
                onClick={(e) => { e.stopPropagation(); if (hasChildren) onToggle(item.id); }}
              >
                <ChevronRight />
              </span>
              {item.kind === "folder"
                ? (open ? <FolderOpen className="tree-icon" aria-hidden="true" /> : <FolderIcon className="tree-icon" aria-hidden="true" />)
                : <FileText className="tree-icon" aria-hidden="true" />}
              <span className="tree-label" data-tooltip={name}>{name}</span>
              {item.kind === "folder" && count > 0 && <span className="tree-count bp-tree-count" aria-hidden="true">{count}</span>}
              <button
                type="button"
                className="bp-memo-add"
                aria-label={`${name} 노드로 추가`}
                data-tooltip={item.kind === "folder" ? "폴더 전체를 노드로 추가 (드래그 가능)" : "이 메모를 노드로 추가 (드래그 가능)"}
                onClick={(e) => { e.stopPropagation(); onAdd(item); }}
              >
                <Plus aria-hidden="true" />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 검색어에 맞은 폴더·메모를 상위 경로와 함께 보여 주며, 그대로 캔버스에 끌어 놓거나 추가할 수 있다. */
function BlueprintMemoSearch({
  items,
  hits,
  onAdd,
  onDragItem,
}: {
  items: Items;
  hits: Item[];
  onAdd: (item: Item) => void;
  onDragItem: (e: DragEvent, item: Item) => void;
}) {
  if (!hits.length) return <p className="bp-muted bp-pad-sm">검색 결과가 없습니다.</p>;
  const shown = hits.slice(0, 120);
  return (
    <div className="bp-search-results" role="list" aria-label="메모 검색 결과">
      <div className="bp-search-meta">검색 결과 {hits.length}건 · 캔버스로 드래그하거나 + 클릭</div>
      {shown.map((item) => {
        const name = labelOf(item);
        const crumb = pathOf(items, item.parentId).map((f) => f.name).join(" › ");
        return (
          <div
            key={item.id}
            role="listitem"
            className="bp-search-row"
            data-kind={item.kind}
            draggable
            onDragStart={(e) => onDragItem(e, item)}
            onDoubleClick={() => onAdd(item)}
          >
            {item.kind === "folder"
              ? <FolderIcon className="tree-icon" data-kind="folder" aria-hidden="true" />
              : <FileText className="tree-icon" aria-hidden="true" />}
            <div className="bp-search-row-text">
              <span className="bp-search-row-title" data-tooltip={name}>{name}</span>
              {crumb && <span className="bp-search-row-path" data-tooltip={crumb}>{crumb}</span>}
            </div>
            <button
              type="button"
              className="bp-memo-add"
              aria-label={`${name} 노드로 추가`}
              data-tooltip={item.kind === "folder" ? "폴더 전체를 노드로 추가" : "이 메모를 노드로 추가"}
              onClick={(e) => { e.stopPropagation(); onAdd(item); }}
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {hits.length > shown.length && <p className="bp-muted bp-pad-sm">외 {hits.length - shown.length}건 · 검색어를 더 좁혀 주세요.</p>}
    </div>
  );
}

function NodeInspector({
  blueprint,
  node,
  items,
  notes,
  folders,
  sessions,
  onUpdateMeta,
  onUpdateNode,
  onRemoveNode,
  onReorderEdge,
  onRemoveEdge,
  onRetargetOutput,
  onSelectNode,
  onOpenNote,
  onOpenPicker,
}: {
  blueprint: Blueprint;
  node: BlueprintNode | null;
  items: Items;
  notes: Note[];
  folders: Folder[];
  sessions: BriefSession[];
  onUpdateMeta: (patch: Partial<Pick<Blueprint, "title" | "slug" | "project" | "description">>) => void;
  onUpdateNode: (nodeId: string, patch: Record<string, unknown>) => void;
  onRemoveNode: (nodeId: string) => void;
  onReorderEdge: (edgeId: string, delta: -1 | 1) => void;
  onRemoveEdge: (edgeId: string) => void;
  onRetargetOutput: (nodeId: string, targetId: string | null, targetPort?: string) => { ok: boolean; reason?: string };
  onSelectNode: (nodeId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenPicker: (request: BlueprintPickerRequest) => void;
}) {
  const nodeMap = useMemo(() => new Map(blueprint.graph.nodes.map((n) => [n.id, n])), [blueprint.graph.nodes]);
  const incoming: BlueprintEdge[] = useMemo(() => {
    if (!node) return [];
    return blueprint.graph.edges
      .filter((e) => e.target === node.id)
      .sort((a, b) => a.targetPort.localeCompare(b.targetPort) || a.order - b.order);
  }, [blueprint.graph.edges, node]);
  const outgoing: BlueprintEdge[] = useMemo(() => {
    if (!node || node.type === "output") return [];
    return blueprint.graph.edges.filter((e) => e.source === node.id);
  }, [blueprint.graph.edges, node]);

  const nodeDisplayLabel = (n: BlueprintNode) => {
    if (n.type === "group") return `그룹: ${n.data.heading.trim() || "새 그룹"}`;
    if (n.type === "note") return `메모: ${n.data.noteId && items[n.data.noteId] ? labelOf(items[n.data.noteId]!) : "(미선택)"}`;
    if (n.type === "folder") {
      if (n.data.sourceKind === "tag") return `태그: ${n.data.target || "(미지정)"}`;
      return `폴더: ${n.data.target && items[n.data.target] ? labelOf(items[n.data.target]!) : "(미선택)"}`;
    }
    if (n.type === "prompt") return `${n.data.kind === "context" ? "컨텍스트" : "지시문"}: ${n.data.title.trim() || PROMPT_KIND_LABELS[n.data.kind]}`;
    if (n.type === "output") return "설계도 출력";
    return `${NODE_META[n.type].short} (${n.id.slice(0, 6)})`;
  };

  const edgeSourceLabel = (edge: BlueprintEdge) => {
    const src = nodeMap.get(edge.source);
    return src ? nodeDisplayLabel(src) : edge.source;
  };

  const edgeTargetLabel = (edge: BlueprintEdge) => {
    const dst = nodeMap.get(edge.target);
    if (!dst) return edge.target;
    if (dst.type === "output") {
      const p = NODE_PORTS.output.inputs.find((spec) => spec.id === edge.targetPort);
      return `출력 › ${p?.label ?? edge.targetPort}`;
    }
    return nodeDisplayLabel(dst);
  };

  const parentChoices = useMemo(() => {
    if (!node || node.type === "output") return [] as Array<{ value: string; label: string }>;
    const withoutOwn = blueprint.graph.edges.filter((e) => e.source !== node.id);
    const outPort = NODE_PORTS[node.type].outputs[0]?.id ?? "out";
    const opts: Array<{ value: string; label: string }> = [];
    const output = blueprint.graph.nodes.find((n) => n.type === "output");
    // 주제 박스를 먼저 보여 주어 계층 조립을 쉽게 한다.
    const candidates = blueprint.graph.nodes
      .filter((n) => n.id !== node.id && n.type !== "output")
      .sort((a, b) => (a.type === "group" ? -1 : 0) - (b.type === "group" ? -1 : 0));
    for (const cand of candidates) {
      const inPort = NODE_PORTS[cand.type].inputs[0]?.id;
      if (!inPort) continue;
      if (canConnect(blueprint.graph.nodes, withoutOwn, node.id, outPort, cand.id, inPort).ok) {
        opts.push({ value: `${cand.id}::${inPort}`, label: nodeDisplayLabel(cand) });
      }
    }
    if (output) {
      for (const port of NODE_PORTS.output.inputs) {
        if (canConnect(blueprint.graph.nodes, withoutOwn, node.id, outPort, output.id, port.id).ok) {
          opts.push({ value: `${output.id}::${port.id}`, label: `출력 › ${port.label}` });
        }
      }
    }
    return opts;
  }, [blueprint.graph.nodes, blueprint.graph.edges, node, items]);

  const currentParentValue = outgoing.length === 1 ? `${outgoing[0]!.target}::${outgoing[0]!.targetPort}` : "";

  return (
    <div className="bp-node-insp">
      {/* ── 설계도 기본 정보 ─────────────────────────── */}
      <section className="bp-insp-sec">
        <h4>설계도 정보</h4>
        <label className="bp-field">
          <span>제목</span>
          <Input value={blueprint.title} onChange={(e) => onUpdateMeta({ title: e.target.value })} placeholder="예: 배포 가이드 설계도" maxLength={200} />
        </label>
        <div className="bp-two-col">
          <label className="bp-field">
            <span>슬러그 (선택)</span>
            <Input
              value={blueprint.slug ?? ""}
              onChange={(e) => onUpdateMeta({ slug: e.target.value.trim() ? e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") : null })}
              placeholder="예: deploy-guide"
              maxLength={80}
            />
          </label>
          <label className="bp-field">
            <span>프로젝트</span>
            <Input value={blueprint.project} onChange={(e) => onUpdateMeta({ project: e.target.value })} placeholder="예: my-app" maxLength={120} />
          </label>
        </div>
        <label className="bp-field">
          <span>설명</span>
          <Textarea value={blueprint.description} onChange={(e) => onUpdateMeta({ description: e.target.value })} placeholder="이 설계도가 어떤 작업을 위한 것인지 적어 두세요." rows={2} maxLength={2000} />
        </label>
      </section>

      {/* ── 선택한 노드 편집기 ───────────────────────── */}
      {!node ? (
        <section className="bp-insp-sec">
          <p className="bp-muted">캔버스에서 노드를 클릭하면 세부 속성과 연결 순서를 편집할 수 있습니다.</p>
        </section>
      ) : (
        <section className="bp-insp-sec">
          <div className="bp-insp-sec-head">
            <h4>{NODE_META[node.type].label} 노드</h4>
            {node.type !== "output" && (
              <Button type="button" variant="ghost" size="xs" onClick={() => onRemoveNode(node.id)}>
                <Trash2 aria-hidden="true" />삭제
              </Button>
            )}
          </div>

          {node.type === "note" && (
            <>
              <div className="bp-field">
                <span>연결할 메모</span>
                <BpSelect
                  ariaLabel="연결할 메모"
                  value={node.data.noteId}
                  onValueChange={(v) => onUpdateNode(node.id, { noteId: v })}
                  allowEmptyLabel="메모를 고르세요…"
                  options={notes.map((n) => ({ value: n.id, label: labelOf(n) }))}
                />
              </div>
              {node.data.noteId && items[node.data.noteId] && (
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenNote(node.data.noteId)}>
                  <FileText aria-hidden="true" />메모 앱에서 열기
                </Button>
              )}
              <div className="bp-field">
                <span>포함 방식</span>
                <BpSelect
                  ariaLabel="포함 방식"
                  value={node.data.mode}
                  onValueChange={(v) => onUpdateNode(node.id, { mode: v })}
                  options={[
                    { value: "ref", label: "ID 참조만 (에이전트가 직접 조회 · 권장)" },
                    { value: "summary", label: "요약 (앞부분 / 의미 카드)" },
                    { value: "section", label: "특정 헤딩 섹션만" },
                    { value: "full", label: "본문 전체 (본문 포함 모드일 때)" },
                  ]}
                />
              </div>
              {node.data.mode === "section" && (
                <label className="bp-field">
                  <span>섹션 제목 (예: API 명세)</span>
                  <Input value={node.data.heading ?? ""} onChange={(e) => onUpdateNode(node.id, { heading: e.target.value })} placeholder="추출할 ## 헤딩 이름" />
                </label>
              )}
              <label className="bp-field">
                <span>역할 라벨 (선택)</span>
                <Input value={node.data.roleLabel ?? ""} onChange={(e) => onUpdateNode(node.id, { roleLabel: e.target.value })} placeholder="예: 기준 스펙, 참고 제약" maxLength={80} />
              </label>
            </>
          )}

          {node.type === "folder" && (
            <>
              <div className="bp-field">
                <span>대상 종류</span>
                <BpSelect
                  ariaLabel="대상 종류"
                  value={node.data.sourceKind}
                  onValueChange={(v) => onUpdateNode(node.id, { sourceKind: v, target: "" })}
                  options={[
                    { value: "folder", label: "폴더" },
                    { value: "tag", label: "#태그" },
                  ]}
                />
              </div>
              {node.data.sourceKind === "folder" ? (
                <div className="bp-field">
                  <span>폴더 선택</span>
                  <BpSelect
                    ariaLabel="폴더 선택"
                    value={node.data.target}
                    onValueChange={(v) => onUpdateNode(node.id, { target: v })}
                    allowEmptyLabel="폴더를 고르세요…"
                    options={folders.map((f) => ({ value: f.id, label: f.name }))}
                  />
                </div>
              ) : (
                <label className="bp-field">
                  <span>태그 이름</span>
                  <Input value={node.data.target} onChange={(e) => onUpdateNode(node.id, { target: e.target.value })} placeholder="#배포 또는 배포" />
                </label>
              )}
              <div className="bp-two-col">
                <label className="bp-field">
                  <span>최대 건수</span>
                  <Input type="number" min={1} max={100} value={node.data.maxNotes ?? 15} onChange={(e) => onUpdateNode(node.id, { maxNotes: Math.max(1, Math.min(100, Number(e.target.value) || 15)) })} />
                </label>
                <div className="bp-field">
                  <span>정렬</span>
                  <BpSelect
                    ariaLabel="정렬"
                    value={node.data.sortBy}
                    onValueChange={(v) => onUpdateNode(node.id, { sortBy: v })}
                    options={[
                      { value: "updated", label: "최근 수정 순" },
                      { value: "tree", label: "트리 순" },
                    ]}
                  />
                </div>
              </div>
              {node.data.sourceKind === "folder" && (
                <label className="bp-check">
                  <input type="checkbox" checked={node.data.recursive} onChange={(e) => onUpdateNode(node.id, { recursive: e.target.checked })} />
                  <span>하위 폴더 메모도 포함</span>
                </label>
              )}
            </>
          )}

          {node.type === "session" && (
            <>
              <Button type="button" variant="outline" size="xs" onClick={() => onOpenPicker({ kind: "assign-session", sessionNodeId: node.id })}>
                <Terminal aria-hidden="true" />세션 목록 다이얼로그에서 선택…
              </Button>
              <div className="bp-field">
                <span>작업 세션</span>
                <BpSelect
                  ariaLabel="작업 세션"
                  value={node.data.sessionId}
                  onValueChange={(v) => onUpdateNode(node.id, { sessionId: v })}
                  allowEmptyLabel="세션을 고르세요…"
                  options={sessions.map((s) => ({ value: s.id, label: `[${s.agent}] ${s.sessionName || s.providerSessionId.slice(0, 10)}` }))}
                />
              </div>
              <label className="bp-check">
                <input type="checkbox" checked={Boolean(node.data.includeHistory)} onChange={(e) => onUpdateNode(node.id, { includeHistory: e.target.checked })} />
                <span>진행 이력 포함</span>
              </label>
              <label className="bp-check">
                <input type="checkbox" checked={Boolean(node.data.includeChain)} onChange={(e) => onUpdateNode(node.id, { includeChain: e.target.checked })} />
                <span>이어받은 세션 체인 포함</span>
              </label>
            </>
          )}

          {node.type === "prompt" && (
            <>
              <div className="bp-field">
                <span>지시 종류</span>
                <BpSelect
                  ariaLabel="지시 종류"
                  value={node.data.kind}
                  onValueChange={(v) => onUpdateNode(node.id, { kind: v as PromptKind })}
                  options={PROMPT_KINDS.map((k) => ({ value: k, label: PROMPT_KIND_LABELS[k] }))}
                />
              </div>
              <label className="bp-field">
                <span>지시 제목</span>
                <Input value={node.data.title} onChange={(e) => onUpdateNode(node.id, { title: e.target.value })} placeholder="예: 작업 목표" maxLength={160} />
              </label>
              <label className="bp-field">
                <span>지시 내용</span>
                <Textarea value={node.data.text} onChange={(e) => onUpdateNode(node.id, { text: e.target.value })} placeholder="봇에게 전달할 목표·제약·완료 기준을 적으세요." rows={6} maxLength={50000} />
              </label>
            </>
          )}

          {node.type === "group" && (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onOpenPicker({ kind: "group", targetNodeId: node.id, targetLabel: node.data.heading.trim() || "새 그룹" })}
              >
                <Plus aria-hidden="true" />이 그룹에 메모·세션 선택해 넣기…
              </Button>
              <label className="bp-field">
                <span>주제 제목</span>
                <Input value={node.data.heading} onChange={(e) => onUpdateNode(node.id, { heading: e.target.value })} placeholder="예: 결제 시스템 개편" maxLength={160} />
              </label>
              <label className="bp-field">
                <span>주제 설명 · 지시 (선택)</span>
                <Textarea value={node.data.description ?? ""} onChange={(e) => onUpdateNode(node.id, { description: e.target.value })} placeholder="이 주제에 묶인 메모들을 어떻게 참고할지 한두 줄로 적으세요." rows={3} maxLength={1000} />
              </label>
              <div className="bp-two-col">
                <div className="bp-field">
                  <span>우선순위</span>
                  <BpSelect
                    ariaLabel="우선순위"
                    value={node.data.priority}
                    onValueChange={(v) => onUpdateNode(node.id, { priority: v as GroupPriority })}
                    options={GROUP_PRIORITIES.map((p) => ({ value: p, label: GROUP_PRIORITY_LABELS[p] }))}
                  />
                </div>
                <label className="bp-field">
                  <span>섹션 예산 (tok)</span>
                  <Input
                    type="number"
                    min={200}
                    max={32000}
                    value={node.data.budgetTokens ?? ""}
                    placeholder="자동"
                    onChange={(e) => onUpdateNode(node.id, { budgetTokens: e.target.value ? Number(e.target.value) : undefined })}
                  />
                </label>
              </div>
            </>
          )}

          {node.type === "filter" && (
            <>
              <label className="bp-check">
                <input type="checkbox" checked={Boolean(node.data.excludeSuperseded)} onChange={(e) => onUpdateNode(node.id, { excludeSuperseded: e.target.checked })} />
                <span>대체된(superseded) 문서 제외</span>
              </label>
              <label className="bp-field">
                <span>최근 N일 이내만 (비우면 전체)</span>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={node.data.recentDays ?? ""}
                  placeholder="전체 기간"
                  onChange={(e) => onUpdateNode(node.id, { recentDays: e.target.value ? Number(e.target.value) : undefined })}
                />
              </label>
            </>
          )}

          {node.type === "graph_expand" && (
            <>
              <div className="bp-two-col">
                <div className="bp-field">
                  <span>확장 깊이 (1~2)</span>
                  <BpSelect
                    ariaLabel="확장 깊이"
                    value={String(node.data.depth)}
                    onValueChange={(v) => onUpdateNode(node.id, { depth: Number(v) as 1 | 2 })}
                    options={[
                      { value: "1", label: "1단계 (직접 이웃)" },
                      { value: "2", label: "2단계 (이웃의 이웃)" },
                    ]}
                  />
                </div>
                <label className="bp-field">
                  <span>확장 예산 (tok)</span>
                  <Input type="number" min={400} max={16000} step={200} value={node.data.budgetTokens} onChange={(e) => onUpdateNode(node.id, { budgetTokens: Math.max(400, Math.min(16000, Number(e.target.value) || 3000)) })} />
                </label>
              </div>
              <label className="bp-check">
                <input type="checkbox" checked={node.data.semantic} onChange={(e) => onUpdateNode(node.id, { semantic: e.target.checked })} />
                <span>의미 연결 포함</span>
              </label>
            </>
          )}

          {node.type === "query" && (
            <>
              <label className="bp-field">
                <span>검색 질의</span>
                <Input value={node.data.query} onChange={(e) => onUpdateNode(node.id, { query: e.target.value })} placeholder="예: 인증 토큰 갱신" maxLength={500} />
              </label>
              <label className="bp-field">
                <span>최대 수집 수</span>
                <Input type="number" min={1} max={30} value={node.data.limit} onChange={(e) => onUpdateNode(node.id, { limit: Math.max(1, Math.min(30, Number(e.target.value) || 8)) })} />
              </label>
            </>
          )}

          {node.type === "output" && (
            <>
              <div className="bp-output-pickers">
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenPicker({ kind: "must", targetNodeId: node.id, targetPort: "must" })}>
                  <ShieldCheck aria-hidden="true" />필수 기준 선택…
                </Button>
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenPicker({ kind: "sessions", targetNodeId: node.id, targetPort: "sessions" })}>
                  <Terminal aria-hidden="true" />작업 세션 선택…
                </Button>
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenPicker({ kind: "context", targetNodeId: node.id, targetPort: "context" })}>
                  <Plus aria-hidden="true" />참고 컨텍스트 선택…
                </Button>
              </div>
              <div className="bp-field">
                <span>컴파일 방식</span>
                <BpSelect
                  ariaLabel="컴파일 방식"
                  value={node.data.contentMode ?? "tree"}
                  onValueChange={(v) => onUpdateNode(node.id, { contentMode: v as ContentMode })}
                  options={CONTENT_MODES.map((m) => ({ value: m, label: CONTENT_MODE_LABELS[m] }))}
                />
              </div>
              <div className="bp-field">
                <span>작업 절차</span>
                <BpSelect
                  ariaLabel="작업 절차"
                  value={node.data.workflow ?? "direct"}
                  onValueChange={(v) => onUpdateNode(node.id, { workflow: v as BlueprintWorkflow })}
                  options={BLUEPRINT_WORKFLOWS.map((key) => ({ value: key, label: BLUEPRINT_WORKFLOW_LABELS[key] }))}
                />
                <p className="bp-field-note">
                  {(node.data.workflow ?? "direct") === "plan"
                    ? "받은 에이전트가 설계 메모를 남기고 Task로 쪼개 업무 보드에 올린 뒤 하나씩 진행하도록 절차 문단을 붙입니다."
                    : "절차 문단 없이 지시사항과 설계도만 전달합니다."}
                </p>
              </div>
              <label className="bp-field">
                <span>토큰 예산 (600~32,000)</span>
                <Input
                  type="number"
                  min={600}
                  max={32000}
                  step={500}
                  value={node.data.budgetTokens}
                  onChange={(e) => onUpdateNode(node.id, { budgetTokens: Math.max(600, Math.min(32000, Number(e.target.value) || 8000)) })}
                />
              </label>
              <div className="bp-field">
                <span>기본 전달 방식</span>
                <BpSelect
                  ariaLabel="기본 전달 방식"
                  value={node.data.deliveryStyle}
                  onValueChange={(v) => onUpdateNode(node.id, { deliveryStyle: v as DeliveryStyle })}
                  options={DELIVERY_STYLES.map((st) => ({ value: st, label: DELIVERY_STYLE_LABELS[st] }))}
                />
              </div>
              <label className="bp-check">
                <input type="checkbox" checked={node.data.redactSecrets} onChange={(e) => onUpdateNode(node.id, { redactSecrets: e.target.checked })} />
                <span>토큰·비밀번호처럼 보이는 값 자동 가림</span>
              </label>
            </>
          )}

          {node.type !== "output" && (
            <div className="bp-incoming bp-outgoing">
              <h5>상위 연결 (어디에 붙일지)</h5>
              <BpSelect
                ariaLabel="상위 연결 변경"
                value={currentParentValue}
                allowEmptyLabel="(연결 안 함 — 독립 배치)"
                options={parentChoices}
                onValueChange={(val) => {
                  if (!val) { onRetargetOutput(node.id, null); return; }
                  const [targetId, targetPort] = val.split("::");
                  if (targetId) onRetargetOutput(node.id, targetId, targetPort);
                }}
              />
              {outgoing.length > 0 && (
                <ul>
                  {outgoing.map((edge) => (
                    <li key={edge.id}>
                      <button type="button" className="bp-incoming-name" onClick={() => onSelectNode(edge.target)}>
                        → {edgeTargetLabel(edge)}
                      </button>
                      <div className="bp-incoming-btns">
                        <button type="button" aria-label="상위 연결 끊기" data-tooltip="연결 끊기" onClick={() => onRemoveEdge(edge.id)}><Unlink aria-hidden="true" /></button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {incoming.length > 0 && (
            <div className="bp-incoming">
              <h5>하위 항목 순서 ({incoming.length})</h5>
              <ul>
                {incoming.map((edge) => (
                  <li key={edge.id}>
                    <button type="button" className="bp-incoming-name" onClick={() => onSelectNode(edge.source)}>
                      {edgeSourceLabel(edge)}
                    </button>
                    <div className="bp-incoming-btns">
                      <button type="button" aria-label="위로 이동" data-tooltip="위로" onClick={() => onReorderEdge(edge.id, -1)}><ArrowUp aria-hidden="true" /></button>
                      <button type="button" aria-label="아래로 이동" data-tooltip="아래로" onClick={() => onReorderEdge(edge.id, 1)}><ArrowDown aria-hidden="true" /></button>
                      <button type="button" aria-label="연결 끊기" data-tooltip="연결 끊기" onClick={() => onRemoveEdge(edge.id)}><Unlink aria-hidden="true" /></button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
