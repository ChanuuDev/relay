import { FileText, FolderGit2, Layers, LogOut, MessageCircle, Pin, PinOff, Power, RotateCcw, SquareTerminal, Trash2, type LucideIcon } from "lucide-react";
import type { Session } from "../../../session/session.types";
import type { MenuEntry } from "../../components/desktop/menu";
import { useSessionRepo } from "../../components/apps/git-links";
import { ProviderAvatar } from "../../components/session-list";
import { Chain, PinMark, Relation, StaleBadge, StatusBadge, type SessionDetailProps } from "../../components/session-detail";
import { EmptyState, ErrorNotice, Loading, Pager } from "../../components/session-common";
import { SummaryText } from "../../components/summary-text";
import { compactionLabel, gitLabel, projectName, relativeTime, statusLabel, summaryBlocks, summaryLine, timestamp } from "../../lib/format";
import { handoffMarkdown } from "../../lib/handoff";
import type { ListData, QueryResult } from "../../lib/queries";
import { resumeCommand } from "../../lib/resume-command";
import { sessionCommand, sessionContext } from "../../lib/session-context";
import { navigate, sessionUrl, useUI } from "../../lib/store";
import { takeToChat } from "../bridge/to-chat";
import { pickApp } from "../nav";
import { InfoFacts, InfoHead, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";

/* 모바일 세션. 목록·필터·이력·흐름은 데스크톱 세션 기록 창과 같은 자료와 부품이고, 본문은 이어서 일하는 데 필요한 차례(다음 작업 → 요약 → 진행 기록)로 다시 놓는다.
   여기 보이는 요약은 Relay에 남긴 기록이지 원본 대화가 아니다. 원본은 오른쪽의 재개 명령으로 연다. */

const NEXT = /^(남은\s*일|다음(\s*(작업|할\s*일|일|단계))?|할\s*일|이어갈\s*(일|작업))$/;
/** 요약에서 다음에 할 일을 골라낸다(「- 남은 일: …」). */
const nextOf = (summary: string) => summaryBlocks(summary).flatMap((block) => (block.kind === "paragraph" ? [] : block.items.filter((item) => item.label !== null && NEXT.test(item.label.trim())).map((item) => item.text))).join("\n");
const clock = (iso: string) => {
  const at = new Date(iso), today = at.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat("ko-KR", today ? { hour: "numeric", minute: "2-digit" } : { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
};
/** 진행 기록의 제목: 요약의 첫 문단. 개조식만 있으면 첫 항목을 쓴다. */
const headline = (summary: string) => { const [first] = summaryBlocks(summary); return first?.kind === "paragraph" ? first.text : summaryLine(summary); };
const nameOf = (session: Pick<Session, "sessionName">) => session.sessionName ?? "이름 없는 세션";

/** 세션을 고르기 전: 최근에 갱신된 세션. */
export function SessionsStart({ list }: { list: QueryResult<ListData> }) {
  const items = list.data?.items.slice(0, 12) ?? [];
  return <div className="m-page">
    <Heading title="세션" subtitle={list.data ? `기록 ${list.data.page.total.toLocaleString("ko-KR")}건` : "기록을 불러오는 중"} />
    <ErrorNotice id="m-sessions-error" error={list.error} />
    <button type="button" className="m-pill" onClick={() => pickApp("activity")}>세션 활동 보기</button>
    {list.isPending ? <Loading /> : items.length ? <><h2 className="m-page-title">최근 세션</h2>
      <ul className="m-cards">{items.map((session) => <li key={session.id}><button type="button" className="m-card m-session" onClick={() => navigate(sessionUrl(session.id))}>
        <span className="m-session-top"><ProviderAvatar provider={session.provider} agent={session.agent} /><strong>{nameOf(session)}</strong><StatusBadge status={session.status} /></span>
        <span className="m-session-summary">{summaryLine(session.summary)}</span>
        <span className="m-session-meta">{projectName(session.workingDirectory)} · {relativeTime(session.updatedAt)}</span>
      </button></li>)}</ul></>
      : !list.error && <EmptyState title="저장된 세션이 없습니다." description="에이전트가 첫 작업을 기록하면 이곳에 보입니다." />}
  </div>;
}

const ICONS: Record<string, LucideIcon> = { end: Power, reopen: RotateCcw, pin: Pin, unpin: PinOff, copy: FileText, delete: Trash2 };

export function MobileSessionDetail({ detail, updates, children, chain, storeDirectory, copy, entries }: SessionDetailProps) {
  const shell = useUI((state) => state.shell);
  const setShell = useUI((state) => state.setShell);
  const session = detail.data?.session;
  if (detail.isPending) return <div className="m-page"><Heading title="세션" /><Loading /></div>;
  if (!session) return <div className="m-page"><Heading title="세션" /><ErrorNotice id="detail-error" error={detail.error} /><p className="m-info-empty">왼쪽 메뉴에서 다른 세션을 고르세요.</p></div>;
  const s = session, next = nextOf(s.summary), actions = entries?.(s) ?? [], resume = resumeCommand(s, shell);
  const handoff = () => handoffMarkdown({ session: s, parentSession: detail.data?.parentSession, children: children.data?.items,
    childrenTotal: children.data?.page.total, updates: updates.data?.items, updatesTotal: updates.data?.page.total, chain: chain.data?.items }, { shell, storeDirectory });
  return <div className="m-doc" aria-label="세션 상세">
    <Heading title="세션" subtitle={projectName(s.workingDirectory)} />
    <div className="m-page">
      <ErrorNotice id="detail-error" error={detail.error} />
      {(s.status || s.pinned || s.endedAt) && <p className="m-chips">{s.status && <span className="m-chip" data-status={s.status}>{statusLabel(s.status)}</span>}<StaleBadge session={s} />{s.endedAt && <span className="m-chip">종료됨</span>}<PinMark pinned={s.pinned} /></p>}
      <h2 className="m-page-title">{nameOf(s)}</h2>
      <p className="m-by"><ProviderAvatar provider={s.provider} agent={s.agent} /><span>{s.agent}</span><time dateTime={s.updatedAt} data-tooltip={timestamp(s.updatedAt)}>{clock(s.updatedAt)}</time></p>
      {next && <section className="m-card m-next" aria-label="다음 작업"><h3>다음 작업</h3><p>{next}</p></section>}
      <section className="m-part" aria-label="최근 작업 요약"><h3>요약</h3><div className="summary-text" data-testid="session-summary"><SummaryText text={s.summary} /></div></section>
      <section className="m-part" aria-label="진행 기록"><h3>진행 기록</h3>
        <ErrorNotice id="updates-error" error={updates.error} />
        {updates.isPending ? <Loading /> : <ol className="m-timeline">{updates.data?.items.map((update) => <li key={update.id} data-testid="history-entry">
          <details className="m-card"><summary><span><time dateTime={update.createdAt}>{clock(update.createdAt)}</time>{update.status && <em>{statusLabel(update.status)}</em>}</span><strong>{headline(update.summary)}</strong></summary>
            <div className="summary-text"><SummaryText text={update.summary} /></div></details></li>)}</ol>}
        {updates.data && updates.data.page.total > updates.data.page.limit && <Pager page={updates.data.page} queryKey="historyOffset" />}
      </section>
    </div>
    <div className="m-cta"><button type="button" className="m-primary" onClick={() => void takeToChat({ kind: "session", name: nameOf(s), id: s.providerSessionId, provider: s.provider })}><MessageCircle aria-hidden="true" />채팅에서 이어보기</button></div>

    <PanelSlot side="right" title="세션 정보">
      <InfoHead icon={<Layers />} title={nameOf(s)}>{s.agent} · {projectName(s.workingDirectory)}</InfoHead>
      <InfoSection title="이어서 하기"><ul className="m-rows">
        <li><InfoRow icon={FileText} title="세션 컨텍스트 복사" note="원본 대화를 찾아 읽고 이어 달라는 안내" go={false} onClick={() => copy(sessionContext(s, { shell, storeDirectory }))} /></li>
        <li><InfoRow icon={FileText} title="인계 문서 복사" go={false} onClick={() => copy(handoff())} /></li>
        <li><InfoRow icon={SquareTerminal} title="조회 명령 복사" go={false} onClick={() => copy(sessionCommand(s, storeDirectory, shell))} /></li>
        {resume && <li><InfoRow icon={RotateCcw} title="원본 세션 재개 명령 복사" go={false} onClick={() => copy(resume)} /></li>}</ul>
        <label className="m-field-row"><span>명령 셸</span><select value={shell} onChange={(event) => setShell(event.target.value as typeof shell)}><option value="powershell">PowerShell</option><option value="bash">Bash</option></select></label>
      </InfoSection>
      <SessionState entries={actions} status={s.status} pinned={s.pinned} />
      <InfoSection title="세션 흐름"><div className="m-relations"><ErrorNotice id="chain-error" error={chain.error} />{chain.isPending ? <Loading /> : chain.data ? <Chain items={chain.data.items} truncated={chain.data.truncated} /> : null}
        {detail.data?.parentSession && <><h4>이전 세션</h4><Relation session={detail.data.parentSession} /></>}
        {Boolean(children.data?.items.length) && <><h4>이어받은 세션 {children.data!.page.total.toLocaleString("ko-KR")}건</h4><ul className="relations">{children.data!.items.map((child) => <li key={child.id}><Relation session={child} /></li>)}</ul>
          {children.data!.page.total > children.data!.page.limit && <Pager page={children.data!.page} queryKey="childrenOffset" />}</>}</div></InfoSection>
      <InfoSection title="기록"><InfoFacts items={[
        ["회사 / 에이전트", `${s.provider} / ${s.agent}`], ["모델", s.model ?? "미기록"], ["작업 상태", s.status ? statusLabel(s.status) : "미기록"], ["Git", gitLabel(s.git)], ["컨텍스트 압축", compactionLabel(s.compaction)],
        ["작업 경로", s.workingDirectory], ["처음 기록", timestamp(s.createdAt)], ["마지막 갱신", timestamp(s.updatedAt)], s.endedAt ? ["종료", timestamp(s.endedAt)] : null, ["원본 세션 ID", s.providerSessionId],
      ]} />
        <SessionRepo session={s} />
        <button type="button" className="m-more" onClick={() => copy(s.providerSessionId)}>세션 ID 복사</button></InfoSection>
    </PanelSlot>
  </div>;
}

/** 저장소에서 일한 세션이면 그 폴더를 Git으로 연다. */
function SessionRepo({ session }: { session: Session }) {
  const openRepo = useSessionRepo(session);
  return openRepo && <ul className="m-rows"><li><InfoRow icon={FolderGit2} title="Git으로 열기" note="작업 경로의 저장소와 바뀐 파일" onClick={openRepo} /></li></ul>;
}

/** 작업 상태 바꾸기와 종료·고정·삭제. 목록의 우클릭 메뉴와 같은 항목이다. */
function SessionState({ entries, status, pinned }: { entries: MenuEntry[]; status: Session["status"]; pinned: boolean }) {
  const states = entries.filter((entry): entry is Extract<MenuEntry, { kind: "item" | "radio" }> => entry.kind === "radio");
  const rest = entries.filter((entry): entry is Extract<MenuEntry, { kind: "item" | "radio" }> => entry.kind === "item" && entry.id !== "copy");
  return <InfoSection title="세션 관리">
    <div className="m-segments" role="group" aria-label="작업 상태">{states.map((entry) => <button key={entry.id} type="button" aria-pressed={entry.id === `status-${status}`} onClick={entry.onSelect}>{entry.label}</button>)}</div>
    <ul className="m-rows">{rest.map((entry) => <li key={entry.id}><InfoRow icon={ICONS[entry.id === "pin" && pinned ? "unpin" : entry.id] ?? LogOut} title={entry.label} go={false} tone={entry.danger ? "danger" : undefined} onClick={entry.onSelect} /></li>)}</ul>
  </InfoSection>;
}
