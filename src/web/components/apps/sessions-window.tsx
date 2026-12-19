import { useRef } from "react";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { FilterChips, FilterControls, SessionFiltersForm } from "../session-filters";
import { SessionList } from "../session-list";
import { SessionDetail } from "../session-detail";
import { useSessionActions } from "../session-actions";
import { Crossfade } from "../transitions";
import { SplitView } from "../desktop/split-view";
import { DetailPlaceholder } from "../detail-placeholder";
import { staggerIn } from "../../lib/motion";
import { closePanel } from "../../mobile/nav";
import { MobileSessionDetail, SessionsStart } from "../../mobile/screens/sessions";
import { PanelSlot, useMobileApp } from "../../mobile/slots";
import type { BriefSession, ChainData, DetailData, HealthData, HistoryData, ListData, QueryResult } from "../../lib/queries";

/** 상세 자리(패널 또는 플레이스홀더). 클론 오버레이는 제외한다. */
const DETAIL_SLOT = ":scope > .detail-panel:not(.detail-clone), :scope > .detail-placeholder:not(.detail-clone)";
const staggerHeader = (panel: HTMLElement) =>
  staggerIn(panel.querySelectorAll(".detail-header > *, .detail-actions"), { y: 6, duration: "fast", step: "tight" });

export function SessionsWindow({ list, detail, updates, relations, chain, health, params, selectedId, activeFilters, copy, onPage, successAt }: {
  list: QueryResult<ListData>; detail: QueryResult<DetailData>; updates: QueryResult<HistoryData>; relations: QueryResult<ListData<BriefSession>>;
  chain: QueryResult<ChainData>; health?: HealthData; params: URLSearchParams; selectedId?: string; activeFilters: string[];
  copy: (value: string) => void; onPage: (offset: number) => void; successAt: number;
}) {
  const total = list.data?.page.total;
  const session = detail.data?.session;
  const ai = <AppAi app="sessions" context={session && session.id === selectedId ? {
    label: "세션 · " + (session.sessionName || session.providerSessionId),
    info: `선택한 세션 ${session.provider} / ${session.providerSessionId}`,
  } : undefined} />;
  const bodyRef = useRef<HTMLDivElement>(null);
  const actions = useSessionActions({ storeDirectory: health?.dataDirectory, copy });
  // 모바일: 찾기·필터·목록은 왼쪽 패널에, 고른 세션의 정보와 관리는 오른쪽 패널에 놓인다.
  if (useMobileApp()) return <Window id="sessions" detail={Boolean(selectedId)} bodyClassName="sessions-shell">
    {ai}
    <PanelSlot side="left" title="세션 기록">
      {/* 보고 있는 세션을 다시 누르면 패널만 닫는다. */}
      <div className="m-sessions" onClick={(event) => { if ((event.target as HTMLElement).closest(".session-row.selected-row") && !(event.target as HTMLElement).closest("button")) closePanel(); }}>
        <SessionFiltersForm><div className="m-session-find"><FilterControls /></div></SessionFiltersForm>
        <FilterChips params={params} activeFilters={activeFilters} />
        <SessionList list={list} selectedId={selectedId} activeFilters={activeFilters} listKey={params.toString()}
          storeDirectory={health?.dataDirectory} copy={copy} onPage={onPage} menuId={actions.menuId} onMenu={actions.open} />
      </div>
    </PanelSlot>
    {selectedId ? <MobileSessionDetail key={selectedId} detail={detail} updates={updates} children={relations} chain={chain} storeDirectory={health?.dataDirectory} copy={copy} entries={actions.entries} />
      : <SessionsStart list={list} />}
    {actions.element}
  </Window>;
  return <Window id="sessions" detail={Boolean(selectedId)} bodyClassName="sessions-shell" header={
    <SessionFiltersForm>
      <WindowTitleBar id="sessions" title={<>
        <span className="title-list">세션 기록</span>
        <span className="title-detail">세션 상세</span></>}>
        <FilterControls />
      </WindowTitleBar>
    </SessionFiltersForm>}>
    <FilterChips params={params} activeFilters={activeFilters} />
    {ai}
    <div id="workspace" className="sessions-body" tabIndex={-1}>
      <SplitView name="sessions" label="세션 목록" defaultWidth={340} minWidth={260} maxWidth={640} minMain={360} side={
        <SessionList list={list} selectedId={selectedId} activeFilters={activeFilters} listKey={params.toString()}
          storeDirectory={health?.dataDirectory} copy={copy} onPage={onPage} menuId={actions.menuId} onMenu={actions.open} />} main={
        <div className="detail-slot" ref={bodyRef}>
          <Crossfade swapKey={selectedId ?? ""} container={bodyRef} select={DETAIL_SLOT} onEntered={staggerHeader}>
            {selectedId
              ? <SessionDetail key={selectedId} detail={detail} updates={updates} children={relations} chain={chain} storeDirectory={health?.dataDirectory} copy={copy} />
              : <DetailPlaceholder />}
          </Crossfade>
        </div>} />
    </div>
    <footer className="statusbar material-chrome">
      <span>총 {total?.toLocaleString() ?? "—"}건 · 최근 갱신순</span>
      <span id="database-path" data-tooltip={health?.mode === "remote" ? health.remote?.url : health?.databasePath}>{health?.mode === "remote" ? health.remote?.url : health?.databasePath ?? "저장소 확인 중…"}</span>
      <span className="statusbar-end"><span className="version">RELAY {health?.appVersion ? `v${health.appVersion}` : ""}</span>
        <span>{successAt ? `마지막 성공 조회 ${new Date(successAt).toLocaleTimeString("ko-KR")}` : "마지막 조회 —"} · 3초마다 자동 조회</span></span>
    </footer>
    {actions.element}
  </Window>;
}
