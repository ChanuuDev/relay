import { useEffect, useMemo, useState } from "react";
import { Dialog } from "radix-ui";
import { Check, FileText, Folder as FolderIcon, Plus, Search, StickyNote, Terminal, X } from "lucide-react";
import { shortBlueprintRefs, STATUS_LABELS, type Blueprint, type Session, type SessionStatus } from "@relay/core";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import { labelOf, pathOf, previewOf, type Folder, type Items, type Note } from "../../lib/notes";
import { sizable } from "../desktop/panel-size";

export type BlueprintPickerRequest =
  | { kind: "must" | "context" | "sessions"; targetNodeId: string; targetPort: "must" | "context" | "sessions" }
  | { kind: "group"; targetNodeId: string; targetLabel: string }
  | { kind: "assign-session"; sessionNodeId: string };

export type BlueprintPickerResult = {
  notes: string[];
  folders: string[];
  sessions: string[];
  includeHistory: boolean;
  includeChain: boolean;
};

type PickerTab = "notes" | "sessions";

const dayFmt = new Intl.DateTimeFormat("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

export function BlueprintPickerDialog({
  request,
  blueprint,
  items,
  sessions,
  onClose,
  onConfirm,
  onCreateBlankContext,
}: {
  request: BlueprintPickerRequest | null;
  blueprint: Blueprint;
  items: Items;
  sessions: Session[];
  onClose: () => void;
  onConfirm: (request: BlueprintPickerRequest, result: BlueprintPickerResult) => void;
  onCreateBlankContext: (request: BlueprintPickerRequest) => void;
}) {
  const open = request !== null;
  const isAssignSession = request?.kind === "assign-session";
  const initialTab: PickerTab = request?.kind === "sessions" || isAssignSession ? "sessions" : "notes";

  const [tab, setTab] = useState<PickerTab>(initialTab);
  const [query, setQuery] = useState("");
  const [pickedNotes, setPickedNotes] = useState<string[]>([]);
  const [pickedFolders, setPickedFolders] = useState<string[]>([]);
  const [pickedSessions, setPickedSessions] = useState<string[]>([]);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [includeChain, setIncludeChain] = useState(false);

  useEffect(() => {
    if (!request) return;
    setTab(request.kind === "sessions" || request.kind === "assign-session" ? "sessions" : "notes");
    setQuery("");
    setPickedNotes([]);
    setPickedFolders([]);
    setPickedSessions([]);
    setIncludeHistory(false);
    setIncludeChain(false);
  }, [request]);

  const noteShorts = useMemo(() => shortBlueprintRefs(Object.keys(items)), [items]);

  // 대상 포트·그룹에 이미 연결된 메모/폴더/세션 ID를 표시한다.
  const existingRefs = useMemo(() => {
    const noteIds = new Set<string>();
    const folderIds = new Set<string>();
    const sessionIds = new Set<string>();
    if (!request) return { noteIds, folderIds, sessionIds };
    if (request.kind === "assign-session") {
      const node = blueprint.graph.nodes.find((n) => n.id === request.sessionNodeId);
      if (node?.type === "session" && node.data.sessionId) sessionIds.add(node.data.sessionId);
      return { noteIds, folderIds, sessionIds };
    }
    const targetPort = request.kind === "group" ? "in" : request.targetPort;
    const nodeMap = new Map(blueprint.graph.nodes.map((n) => [n.id, n]));
    for (const edge of blueprint.graph.edges) {
      if (edge.target !== request.targetNodeId || edge.targetPort !== targetPort) continue;
      const src = nodeMap.get(edge.source);
      if (!src) continue;
      if (src.type === "note" && src.data.noteId) noteIds.add(src.data.noteId);
      else if (src.type === "folder" && src.data.sourceKind === "folder" && src.data.target) folderIds.add(src.data.target);
      else if (src.type === "session" && src.data.sessionId) sessionIds.add(src.data.sessionId);
    }
    return { noteIds, folderIds, sessionIds };
  }, [request, blueprint.graph.nodes, blueprint.graph.edges]);

  const filteredNotesAndFolders = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = Object.values(items).filter((i): i is Note | Folder => i.kind === "note" || i.kind === "folder");
    const matched = all.filter((item) => {
      if (!words.length) return true;
      const crumb = pathOf(items, item.parentId).map((f) => f.name).join(" ");
      const hay = `${labelOf(item)} ${crumb} ${item.id} ${item.kind === "note" ? item.body : ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    matched.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "note" ? -1 : 1;
      const ua = a.kind === "note" ? a.updatedAt : a.createdAt;
      const ub = b.kind === "note" ? b.updatedAt : b.createdAt;
      return ub - ua;
    });
    return matched.slice(0, 180);
  }, [items, query]);

  const filteredSessions = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sessions
      .filter((s) => {
        if (!words.length) return true;
        const proj = s.workingDirectory.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
        const hay = `${s.sessionName} ${s.summary} ${s.agent} ${s.provider} ${proj} ${s.providerSessionId} ${s.id}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 120);
  }, [sessions, query]);

  const toggle = (list: string[], id: string, setList: (next: string[]) => void) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const totalPicked = pickedNotes.length + pickedFolders.length + pickedSessions.length;

  const title = !request ? ""
    : request.kind === "must" ? "필수 기준 선택"
    : request.kind === "sessions" ? "작업 세션 선택"
    : request.kind === "context" ? "참고 컨텍스트 선택"
    : request.kind === "assign-session" ? "작업 세션 지정"
    : request.kind === "group" ? `그룹 「${request.targetLabel}」에 넣을 항목 선택` : "";

  const subtitle = !request ? ""
    : request.kind === "must" ? "연결 위치: 출력 › 필수 기준 (여러 항목을 한 번에 고를 수 있습니다)"
    : request.kind === "sessions" ? "연결 위치: 출력 › 작업 세션 (선택한 세션이 작업 세션 핀에 연결됩니다)"
    : request.kind === "context" ? "연결 위치: 출력 › 참고 컨텍스트"
    : request.kind === "assign-session" ? "이 세션 노드가 가리킬 작업 세션을 선택하세요"
    : request.kind === "group" ? `연결 위치: 그룹 「${request.targetLabel}」 하위` : "";

  function handleConfirm() {
    if (!request || totalPicked === 0) return;
    onConfirm(request, {
      notes: pickedNotes,
      folders: pickedFolders,
      sessions: pickedSessions,
      includeHistory,
      includeChain,
    });
    onClose();
  }

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <div className="confirm-overlay planner-picker-overlay" aria-hidden="true" />
        <Dialog.Content {...sizable("blueprint-picker")} className="bp-picker-dialog material-menu" aria-describedby={undefined}>
          <div className="bp-picker-head">
            <div className="bp-picker-titles">
              <Dialog.Title className="properties-title">{title}</Dialog.Title>
              <p className="bp-picker-sub">{subtitle}</p>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="닫기">
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>

          {!isAssignSession && (
            <div className="bp-picker-tabs" role="tablist" aria-label="항목 종류">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "notes"}
                className="bp-picker-tab"
                data-active={tab === "notes" ? "" : undefined}
                onClick={() => setTab("notes")}
              >
                <FileText aria-hidden="true" />메모 · 폴더
                {(pickedNotes.length + pickedFolders.length) > 0 && (
                  <span className="bp-count-pill">{pickedNotes.length + pickedFolders.length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "sessions"}
                className="bp-picker-tab"
                data-active={tab === "sessions" ? "" : undefined}
                onClick={() => setTab("sessions")}
              >
                <Terminal aria-hidden="true" />작업 세션 ({sessions.length})
                {pickedSessions.length > 0 && <span className="bp-count-pill">{pickedSessions.length}</span>}
              </button>
            </div>
          )}

          <div className="bp-picker-search">
            <InputGroup>
              <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
              <InputGroupInput
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tab === "sessions" ? "세션 이름·에이전트·프로젝트·요약 검색…" : "메모 제목·폴더 경로·내용·ID 검색…"}
                aria-label="목록 검색"
                autoComplete="off"
                spellCheck={false}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="검색어 지우기" onClick={() => setQuery("")}>
                    <X aria-hidden="true" />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>

          {tab === "sessions" && !isAssignSession && (
            <div className="bp-picker-opts">
              <label className="bp-check">
                <input type="checkbox" checked={includeHistory} onChange={(e) => setIncludeHistory(e.target.checked)} />
                <span>진행 이력 포함</span>
              </label>
              <label className="bp-check">
                <input type="checkbox" checked={includeChain} onChange={(e) => setIncludeChain(e.target.checked)} />
                <span>이어받은 세션 체인 포함</span>
              </label>
            </div>
          )}

          <div className="bp-picker-list" role="listbox" aria-multiselectable={!isAssignSession} aria-label={title}>
            {tab === "notes" ? (
              filteredNotesAndFolders.length ? (
                filteredNotesAndFolders.map((item) => {
                  const isFolder = item.kind === "folder";
                  const selected = isFolder ? pickedFolders.includes(item.id) : pickedNotes.includes(item.id);
                  const already = isFolder ? existingRefs.folderIds.has(item.id) : existingRefs.noteIds.has(item.id);
                  const crumb = pathOf(items, item.parentId).map((f) => f.name).join(" › ");
                  const short = noteShorts.get(item.id) ?? item.id.slice(0, 8);
                  const excerpt = item.kind === "note" ? previewOf(item) : "";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className="bp-picker-row"
                      data-selected={selected ? "" : undefined}
                      onClick={() => (isFolder ? toggle(pickedFolders, item.id, setPickedFolders) : toggle(pickedNotes, item.id, setPickedNotes))}
                    >
                      <span className="bp-picker-check" data-checked={selected ? "" : undefined}>
                        {selected && <Check aria-hidden="true" />}
                      </span>
                      <span className="bp-picker-icon" data-kind={item.kind}>
                        {isFolder ? <FolderIcon aria-hidden="true" /> : <FileText aria-hidden="true" />}
                      </span>
                      <span className="bp-picker-body">
                        <span className="bp-picker-row-top">
                          <span className="bp-picker-label">{labelOf(item)}</span>
                          <span className="bp-node-badge">{short}</span>
                          {already && <span className="bp-picker-linked">연결됨</span>}
                        </span>
                        <span className="bp-picker-meta">
                          {[isFolder ? "폴더" : crumb || "최상위", item.kind === "note" ? dayFmt.format(item.updatedAt) : "", excerpt].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </button>
                  );
                })
              ) : (
                <p className="bp-picker-empty">{Object.keys(items).length ? "검색 결과가 없습니다." : "저장된 메모나 폴더가 없습니다."}</p>
              )
            ) : filteredSessions.length ? (
              filteredSessions.map((s) => {
                const selected = pickedSessions.includes(s.id);
                const already = existingRefs.sessionIds.has(s.id) || existingRefs.sessionIds.has(s.providerSessionId);
                const project = s.workingDirectory.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";
                const statusLabel = s.status ? (STATUS_LABELS[s.status as SessionStatus] ?? s.status) : "";
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="bp-picker-row"
                    data-selected={selected ? "" : undefined}
                    onClick={() => {
                      if (isAssignSession && request) {
                        onConfirm(request, { notes: [], folders: [], sessions: [s.id], includeHistory, includeChain });
                        onClose();
                        return;
                      }
                      toggle(pickedSessions, s.id, setPickedSessions);
                    }}
                  >
                    <span className="bp-picker-check" data-checked={selected || (isAssignSession && already) ? "" : undefined}>
                      {(selected || (isAssignSession && already)) && <Check aria-hidden="true" />}
                    </span>
                    <span className="bp-picker-icon" data-kind="session">
                      <Terminal aria-hidden="true" />
                    </span>
                    <span className="bp-picker-body">
                      <span className="bp-picker-row-top">
                        <span className="bp-picker-label">{s.sessionName || s.providerSessionId}</span>
                        <span className="bp-node-badge">{s.agent}</span>
                        {statusLabel && <span className="bp-node-badge">{statusLabel}</span>}
                        {already && <span className="bp-picker-linked">{isAssignSession ? "현재" : "연결됨"}</span>}
                      </span>
                      <span className="bp-picker-meta">
                        {[project, s.updatedAt.slice(0, 10), s.summary.replace(/\s+/g, " ").trim()].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                );
              })
            ) : (
              <p className="bp-picker-empty">{sessions.length ? "검색과 일치하는 작업 세션이 없습니다." : "기록된 작업 세션이 없습니다."}</p>
            )}
          </div>

          <div className="bp-picker-foot">
            <div className="bp-picker-foot-left">
              {request && request.kind !== "sessions" && request.kind !== "assign-session" && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => { onCreateBlankContext(request); onClose(); }}
                >
                  <StickyNote aria-hidden="true" />빈 컨텍스트 직접 작성
                </Button>
              )}
            </div>
            <div className="bp-picker-foot-right">
              <Button type="button" variant="ghost" size="xs" onClick={onClose}>닫기</Button>
              {!isAssignSession && (
                <Button type="button" size="xs" disabled={totalPicked === 0} onClick={handleConfirm}>
                  <Plus aria-hidden="true" />
                  {totalPicked > 0 ? `선택한 ${totalPicked}건 추가` : "항목을 선택하세요"}
                </Button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
