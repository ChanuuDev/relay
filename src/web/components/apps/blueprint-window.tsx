import { useEffect, useMemo, useState, type DragEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowDown, ArrowUp, Bot, Check, CheckCircle2, ClipboardCopy, Code2, FileText,
  Folder as FolderIcon, LayoutGrid, Link2, Plus, RefreshCw, Search, Send, Sparkles,
  Trash2, Undo2, Unlink,
} from "lucide-react";
import {
  blueprintCommand, blueprintLabel, blueprintReference, BOT_STATUS_LABELS, compileBlueprint,
  DELIVERY_STATE_LABELS, DELIVERY_STYLE_LABELS, DELIVERY_STYLES, GROUP_PRIORITIES, GROUP_PRIORITY_LABELS,
  PROMPT_KIND_LABELS, PROMPT_KINDS, shortBlueprintRefs,
  type Blueprint, type BlueprintEdge, type BlueprintNode, type BotDelivery, type CompiledBlueprint,
  type DeliveryStyle, type GroupPriority, type NoteItem, type PromptKind, type Session,
} from "@relay/core";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { useDesktop } from "../../lib/desktop-store";
import { labelOf, useNotes, type Folder, type Item, type Items, type Note } from "../../lib/notes";
import { resource, type BriefSession, type ListData } from "../../lib/queries";
import { NODE_META, PALETTE_NODES, useBlueprints } from "../../lib/blueprint";
import { BlueprintCanvas } from "./blueprint-canvas";
import { BlueprintBotsView } from "./blueprint-bots";

const timeFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

const toNoteItem = (item: Item): NoteItem => (item.kind === "note" ? item : { ...item, updatedAt: item.createdAt });

export function BlueprintWindow({ copy }: { copy: (value: string) => void | Promise<void> }) {
  const isOpen = useDesktop((s) => s.windows.blueprint.open);
  const openApp = useDesktop((s) => s.open);

  const blueprintsMap = useBlueprints((s) => s.blueprints);
  const status = useBlueprints((s) => s.status);
  const sync = useBlueprints((s) => s.sync);
  const selectedId = useBlueprints((s) => s.selectedId);
  const selectedNodeId = useBlueprints((s) => s.selectedNodeId);
  const view = useBlueprints((s) => s.view);
  const inspectorTab = useBlueprints((s) => s.inspectorTab);
  const selectedBotId = useBlueprints((s) => s.selectedBotId);
  const bots = useBlueprints((s) => s.bots);
  const botsLoading = useBlueprints((s) => s.botsLoading);
  const deliveries = useBlueprints((s) => s.deliveries);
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
  const reorderEdge = useBlueprints((s) => s.reorderEdge);
  const autoLayout = useBlueprints((s) => s.autoLayout);
  const undo = useBlueprints((s) => s.undo);
  const fetchBots = useBlueprints((s) => s.fetchBots);
  const fetchDeliveries = useBlueprints((s) => s.fetchDeliveries);
  const deliverBlueprint = useBlueprints((s) => s.deliverBlueprint);
  const replyDelivery = useBlueprints((s) => s.replyDelivery);

  const items = useNotes((s) => s.items);
  const sessionsQuery = useQuery(resource<ListData<Session>>("/api/v1/sessions?limit=80", isOpen));

  const [memoSearch, setMemoSearch] = useState("");
  const [deliveryStyle, setDeliveryStyle] = useState<DeliveryStyle>("hybrid");
  const [orcaChatMode, setOrcaChatMode] = useState<string>("new");
  const [orcaKind, setOrcaKind] = useState<"handoff" | "question">("handoff");
  const [subject, setSubject] = useState("");
  const [extraNote, setExtraNote] = useState("");
  const [sending, setSending] = useState(false);
  const [sendFeedback, setSendFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyBusy, setReplyBusy] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!isOpen) return;
    void fetchBots();
    void fetchDeliveries();
  }, [isOpen, fetchBots, fetchDeliveries]);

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

  const selectedNode = useMemo(
    () => active?.graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [active, selectedNodeId],
  );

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

  const filteredMemos = useMemo(() => {
    const q = memoSearch.trim().toLowerCase();
    const all = [...foldersList, ...notesList];
    if (!q) return all.slice(0, 40);
    return all.filter((item) => {
      const label = labelOf(item).toLowerCase();
      const body = item.kind === "note" ? item.body.toLowerCase() : "";
      return label.includes(q) || body.includes(q);
    }).slice(0, 40);
  }, [foldersList, notesList, memoSearch]);

  const botItems = bots?.items ?? [];
  const adapterLabels = useMemo(() => new Map((bots?.adapters ?? []).map((a) => [a.id, a.label])), [bots?.adapters]);
  const selectedBot = botItems.find((b) => b.id === selectedBotId) ?? botItems[0] ?? null;
  const activeDeliveries = useMemo(
    () => (active ? deliveries.filter((d) => d.blueprintId === active.id).slice(0, 6) : []),
    [deliveries, active],
  );

  const canUndo = Boolean(active && (undoStack[active.id]?.length ?? 0) > 0);
  const onlineBotsCount = botItems.filter((b) => b.status === "online").length;

  function openNoteInNotes(noteId: string) {
    useNotes.getState().select(noteId);
    openApp("notes");
  }

  function startDragPayload(e: DragEvent, payload: unknown) {
    e.dataTransfer.setData("application/x-relay-bp", JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "copy";
  }

  async function handleDeliver() {
    if (!active || !selectedBot) return;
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
        extraNote: extraNote.trim(),
        deliveryStyle,
        options,
      });
      if (delivery.state === "failed") {
        setSendFeedback({ ok: false, text: delivery.error || "전달에 실패했습니다." });
      } else {
        setSendFeedback({ ok: true, text: `${delivery.targetName}에게 전달했습니다 (${DELIVERY_STATE_LABELS[delivery.state]}).` });
        setExtraNote("");
      }
    } catch (err) {
      setSendFeedback({ ok: false, text: err instanceof Error ? err.message : "봇 전달에 실패했습니다." });
    } finally {
      setSending(false);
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

  const syncLabel = status === "loading" ? "불러오는 중" : status === "error" ? "연결 대기"
    : sync === "saving" ? "저장 중…" : sync === "offline" ? "오프라인 대기" : sync === "rejected" ? "저장 오류" : "저장됨";

  return (
    <Window
      id="blueprint"
      bodyClassName="bp-window-body"
      header={
        <WindowTitleBar
          id="blueprint"
          right={
            <div className="bp-title-tools" role="group" aria-label="블루프린트 도구">
              <div className="bp-mode-tabs" role="tablist" aria-label="블루프린트 화면 전환">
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
                  <span className="bp-count-pill" title={`전체 ${botItems.length}개 · 온라인 ${onlineBotsCount}개`}>{botItems.length}</span>
                </button>
              </div>

              {view === "canvas" && (
                <>
                  <Button type="button" variant="ghost" size="xs" onClick={() => createBlueprint()}>
                    <Plus aria-hidden="true" />새 설계도
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="자동 정렬" title="자동 정렬"
                    disabled={!active} onClick={() => active && autoLayout(active.id)}>
                    <Sparkles aria-hidden="true" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)"
                    disabled={!canUndo} onClick={() => active && undo(active.id)}>
                    <Undo2 aria-hidden="true" />
                  </Button>
                  {compiled && (
                    <button
                      type="button"
                      className="bp-token-pill"
                      data-warn={compiled.warnings.length ? "" : undefined}
                      title="조립 미리 보기 및 봇 전달 열기"
                      onClick={() => setInspectorTab("deliver")}
                    >
                      <span>약 {compiled.tokens.toLocaleString()} / {compiled.budget.toLocaleString()} tok</span>
                      {compiled.warnings.length > 0 && (
                        <span className="bp-token-warn"><AlertTriangle aria-hidden="true" />{compiled.warnings.length}</span>
                      )}
                    </button>
                  )}
                </>
              )}
              <span className="bp-sync-dot" data-sync={status === "ready" ? sync : status} title={syncLabel}>{syncLabel}</span>
            </div>
          }
        />
      }
    >
      {view === "bots" ? (
        <BlueprintBotsView />
      ) : (
        <div className="bp-workspace">
          {/* ── 좌측 팔레트 ────────────────────────────── */}
          <aside className="bp-sidebar material-chrome" aria-label="설계도 및 노드 팔레트">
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
                  return (
                    <div
                      key={bp.id}
                      role="option"
                      aria-selected={selected}
                      className="bp-bp-row"
                      data-selected={selected ? "" : undefined}
                      onClick={() => selectBlueprint(bp.id)}
                    >
                      <div className="bp-bp-row-main">
                        <span className="bp-bp-row-title">{blueprintLabel(bp)}</span>
                        <span className="bp-bp-row-sub">노드 {bp.graph.nodes.length} · 선 {bp.graph.edges.length}{bp.slug ? ` · ${bp.slug}` : ""}</span>
                      </div>
                      <button
                        type="button"
                        className="bp-row-del"
                        aria-label={`${blueprintLabel(bp)} 삭제`}
                        title="설계도 삭제"
                        onClick={(e) => { e.stopPropagation(); removeBlueprint(bp.id); }}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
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

            {active && (
              <>
                <section className="bp-side-block">
                  <div className="bp-side-head">
                    <h3>노드 추가</h3>
                    <span className="bp-muted">클릭·드래그</span>
                  </div>
                  <div className="bp-palette-grid">
                    {PALETTE_NODES.map((type) => {
                      const meta = NODE_META[type];
                      return (
                        <button
                          key={type}
                          type="button"
                          className="bp-palette-btn"
                          style={{ ["--node-accent" as string]: meta.color }}
                          title={meta.hint}
                          draggable
                          onDragStart={(e) => startDragPayload(e, { kind: "node", type })}
                          onClick={() => addNode(active.id, type, { autoWireToOutput: type === "note" || type === "folder" || type === "session" || type === "prompt" || type === "query" })}
                        >
                          <span className="bp-palette-dot" />
                          <span>{meta.short}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="bp-side-block bp-side-memos">
                  <div className="bp-side-head">
                    <h3>메모 · 폴더 ({notesList.length})</h3>
                  </div>
                  <div className="bp-search-wrap bp-search-compact">
                    <Search aria-hidden="true" />
                    <Input value={memoSearch} onChange={(e) => setMemoSearch(e.target.value)} placeholder="메모·폴더 검색 후 끌어 놓기" aria-label="캔버스에 넣을 메모 검색" />
                  </div>
                  <div className="bp-memo-list">
                    {filteredMemos.map((item) => (
                      <div
                        key={item.id}
                        className="bp-memo-chip"
                        draggable
                        onDragStart={(e) => startDragPayload(e, { kind: item.kind, id: item.id })}
                      >
                        <span className="bp-memo-icon">
                          {item.kind === "folder" ? <FolderIcon aria-hidden="true" /> : <FileText aria-hidden="true" />}
                        </span>
                        <span className="bp-memo-name" title={labelOf(item)}>{labelOf(item)}</span>
                        <button
                          type="button"
                          className="bp-memo-add"
                          aria-label={`${labelOf(item)} 노드로 추가`}
                          title="캔버스에 노드 추가 및 출력 연결"
                          onClick={() => {
                            if (item.kind === "note") {
                              addNode(active.id, "note", { data: { noteId: item.id, mode: "full" }, autoWireToOutput: true });
                            } else {
                              addNode(active.id, "folder", { data: { sourceKind: "folder", target: item.id, recursive: true, sortBy: "updated", maxNotes: 15 }, autoWireToOutput: true });
                            }
                          }}
                        >
                          <Plus aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                    {!filteredMemos.length && <p className="bp-muted bp-pad-sm">표시할 메모가 없습니다.</p>}
                  </div>
                </section>
              </>
            )}
          </aside>

          {/* ── 중앙 노드 캔버스 ───────────────────────── */}
          <section className="bp-center">
            {active && compiled ? (
              <BlueprintCanvas
                key={active.id}
                blueprint={active}
                items={items}
                sessions={sessionMap}
                compiled={compiled}
                onOpenNote={openNoteInNotes}
              />
            ) : (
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
            )}
          </section>

          {/* ── 우측 인스펙터 ──────────────────────────── */}
          {active && compiled && (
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
                {inspectorTab === "node" ? (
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
                    onSelectNode={(id) => selectNode(id)}
                    onOpenNote={openNoteInNotes}
                  />
                ) : (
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

                      <label className="bp-field">
                        <span>대상 봇</span>
                        <select
                          className="bp-select"
                          aria-label="전달할 대상 봇"
                          value={selectedBot?.id ?? ""}
                          onChange={(e) => setSelectedBotId(e.target.value || null)}
                        >
                          {!botItems.length && <option value="">연결된 봇 없음 (봇 목록에서 확인)</option>}
                          {botItems.map((b) => (
                            <option key={b.id} value={b.id}>
                              [{adapterLabels.get(b.adapterId) ?? b.adapterId}] {b.name} ({BOT_STATUS_LABELS[b.status]})
                            </option>
                          ))}
                        </select>
                      </label>

                      {selectedBot?.adapterId === "orca" && (
                        <div className="bp-two-col">
                          <label className="bp-field">
                            <span>Orca 채팅</span>
                            <select className="bp-select" value={orcaChatMode} onChange={(e) => setOrcaChatMode(e.target.value)}>
                              <option value="new">새 채팅 시작</option>
                              <option value="home">Home 채팅</option>
                              {(selectedBot.chats ?? []).filter((c) => !c.closed && !c.home).map((c) => (
                                <option key={c.id} value={c.id}>{c.title}</option>
                              ))}
                            </select>
                          </label>
                          <label className="bp-field">
                            <span>전달 성격</span>
                            <select className="bp-select" value={orcaKind} onChange={(e) => setOrcaKind(e.target.value as "handoff" | "question")}>
                              <option value="handoff">작업 인계</option>
                              <option value="question">질문 · 협의</option>
                            </select>
                          </label>
                        </div>
                      )}

                      <label className="bp-field">
                        <span>전달 방식</span>
                        <select className="bp-select" value={deliveryStyle} onChange={(e) => setDeliveryStyle(e.target.value as DeliveryStyle)}>
                          {DELIVERY_STYLES.map((st) => <option key={st} value={st}>{DELIVERY_STYLE_LABELS[st]}</option>)}
                        </select>
                      </label>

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
                        onClick={() => void handleDeliver()}
                      >
                        <Send aria-hidden="true" />
                        {sending ? "전달 중…" : selectedBot ? `${selectedBot.name}에게 전달` : "전달할 봇을 선택하세요"}
                      </Button>
                    </section>

                    {/* ── 최근 전달 + 간단 회신 ─────────── */}
                    {activeDeliveries.length > 0 && (
                      <section className="bp-insp-sec">
                        <h4>이 설계도의 전달 기록</h4>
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
                              {d.summary && <p className="bp-delivery-summary">{d.summary}</p>}
                              {d.error && <p className="bp-delivery-error">{d.error}</p>}
                              {d.replies.length > 0 && (
                                <ul className="bp-reply-thread">
                                  {d.replies.map((r, i) => (
                                    <li key={i} data-from={r.from}>
                                      <span>{r.from === "user" ? "나" : d.targetName}</span>
                                      <p>{r.text}</p>
                                    </li>
                                  ))}
                                </ul>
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
          )}
        </div>
      )}
    </Window>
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
  onSelectNode,
  onOpenNote,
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
  onSelectNode: (nodeId: string) => void;
  onOpenNote: (noteId: string) => void;
}) {
  const nodeMap = useMemo(() => new Map(blueprint.graph.nodes.map((n) => [n.id, n])), [blueprint.graph.nodes]);
  const incoming: BlueprintEdge[] = useMemo(() => {
    if (!node) return [];
    return blueprint.graph.edges
      .filter((e) => e.target === node.id)
      .sort((a, b) => a.targetPort.localeCompare(b.targetPort) || a.order - b.order);
  }, [blueprint.graph.edges, node]);

  const edgeSourceLabel = (edge: BlueprintEdge) => {
    const src = nodeMap.get(edge.source);
    if (!src) return edge.source;
    if (src.type === "note" && src.data.noteId && items[src.data.noteId]) return `메모: ${labelOf(items[src.data.noteId]!)}`;
    if (src.type === "prompt") return `지시문: ${src.data.title || PROMPT_KIND_LABELS[src.data.kind]}`;
    if (src.type === "group") return `섹션: ${src.data.heading || "병합"}`;
    return `${NODE_META[src.type].short} (${src.id.slice(0, 6)})`;
  };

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
              <label className="bp-field">
                <span>연결할 메모</span>
                <select className="bp-select" value={node.data.noteId} onChange={(e) => onUpdateNode(node.id, { noteId: e.target.value })}>
                  <option value="">메모를 고르세요…</option>
                  {notes.map((n) => <option key={n.id} value={n.id}>{labelOf(n)}</option>)}
                </select>
              </label>
              {node.data.noteId && items[node.data.noteId] && (
                <Button type="button" variant="outline" size="xs" onClick={() => onOpenNote(node.data.noteId)}>
                  <FileText aria-hidden="true" />메모 앱에서 열기
                </Button>
              )}
              <label className="bp-field">
                <span>포함 방식</span>
                <select className="bp-select" value={node.data.mode} onChange={(e) => onUpdateNode(node.id, { mode: e.target.value })}>
                  <option value="full">본문 전체</option>
                  <option value="summary">요약 (앞부분 / 의미 카드)</option>
                  <option value="section">특정 헤딩 섹션만</option>
                </select>
              </label>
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
              <label className="bp-field">
                <span>대상 종류</span>
                <select className="bp-select" value={node.data.sourceKind} onChange={(e) => onUpdateNode(node.id, { sourceKind: e.target.value, target: "" })}>
                  <option value="folder">폴더</option>
                  <option value="tag">#태그</option>
                </select>
              </label>
              {node.data.sourceKind === "folder" ? (
                <label className="bp-field">
                  <span>폴더 선택</span>
                  <select className="bp-select" value={node.data.target} onChange={(e) => onUpdateNode(node.id, { target: e.target.value })}>
                    <option value="">폴더를 고르세요…</option>
                    {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </label>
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
                <label className="bp-field">
                  <span>정렬</span>
                  <select className="bp-select" value={node.data.sortBy} onChange={(e) => onUpdateNode(node.id, { sortBy: e.target.value })}>
                    <option value="updated">최근 수정 순</option>
                    <option value="tree">트리 순</option>
                  </select>
                </label>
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
              <label className="bp-field">
                <span>작업 세션</span>
                <select className="bp-select" value={node.data.sessionId} onChange={(e) => onUpdateNode(node.id, { sessionId: e.target.value })}>
                  <option value="">세션을 고르세요…</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      [{s.agent}] {s.sessionName || s.providerSessionId.slice(0, 10)}
                    </option>
                  ))}
                </select>
              </label>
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
              <label className="bp-field">
                <span>지시 종류</span>
                <select className="bp-select" value={node.data.kind} onChange={(e) => onUpdateNode(node.id, { kind: e.target.value as PromptKind })}>
                  {PROMPT_KINDS.map((k) => <option key={k} value={k}>{PROMPT_KIND_LABELS[k]}</option>)}
                </select>
              </label>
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
              <label className="bp-field">
                <span>섹션 제목</span>
                <Input value={node.data.heading} onChange={(e) => onUpdateNode(node.id, { heading: e.target.value })} placeholder="예: 핵심 아키텍처" maxLength={160} />
              </label>
              <div className="bp-two-col">
                <label className="bp-field">
                  <span>우선순위</span>
                  <select className="bp-select" value={node.data.priority} onChange={(e) => onUpdateNode(node.id, { priority: e.target.value as GroupPriority })}>
                    {GROUP_PRIORITIES.map((p) => <option key={p} value={p}>{GROUP_PRIORITY_LABELS[p]}</option>)}
                  </select>
                </label>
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
                <label className="bp-field">
                  <span>확장 깊이 (1~2)</span>
                  <select className="bp-select" value={node.data.depth} onChange={(e) => onUpdateNode(node.id, { depth: Number(e.target.value) as 1 | 2 })}>
                    <option value={1}>1단계 (직접 이웃)</option>
                    <option value={2}>2단계 (이웃의 이웃)</option>
                  </select>
                </label>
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
              <label className="bp-field">
                <span>기본 전달 방식</span>
                <select className="bp-select" value={node.data.deliveryStyle} onChange={(e) => onUpdateNode(node.id, { deliveryStyle: e.target.value as DeliveryStyle })}>
                  {DELIVERY_STYLES.map((st) => <option key={st} value={st}>{DELIVERY_STYLE_LABELS[st]}</option>)}
                </select>
              </label>
              <label className="bp-check">
                <input type="checkbox" checked={node.data.redactSecrets} onChange={(e) => onUpdateNode(node.id, { redactSecrets: e.target.checked })} />
                <span>토큰·비밀번호처럼 보이는 값 자동 가림</span>
              </label>
            </>
          )}

          {incoming.length > 0 && (
            <div className="bp-incoming">
              <h5>들어오는 연결 순서 ({incoming.length})</h5>
              <ul>
                {incoming.map((edge) => (
                  <li key={edge.id}>
                    <button type="button" className="bp-incoming-name" onClick={() => onSelectNode(edge.source)}>
                      {edgeSourceLabel(edge)}
                    </button>
                    <div className="bp-incoming-btns">
                      <button type="button" aria-label="위로 이동" title="위로" onClick={() => onReorderEdge(edge.id, -1)}><ArrowUp aria-hidden="true" /></button>
                      <button type="button" aria-label="아래로 이동" title="아래로" onClick={() => onReorderEdge(edge.id, 1)}><ArrowDown aria-hidden="true" /></button>
                      <button type="button" aria-label="연결 끊기" title="연결 끊기" onClick={() => onRemoveEdge(edge.id)}><Unlink aria-hidden="true" /></button>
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
