import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Calculator, CalendarDays, ClipboardCopy, Copy, ExternalLink, Eraser, FileImage, FileText, FolderOpen, FolderPlus, House, Info, Layers, ListChecks, ListVideo, MessageCircle,
  Pencil, Power, RefreshCw, RotateCcw, RotateCw, Scissors, SquareArrowOutUpRight, SquarePlay, SquareTerminal, Star, StarOff, Trash2, type LucideIcon,
} from "lucide-react";
import type { ActivityDay, ActivityDayResult } from "@relay/core";
import type { Session } from "../../../session/session.types";
import { ProviderMark } from "../../components/apps/planner-common";
import type { MenuEntry } from "../../components/desktop/menu";
import { useDesktop } from "../../lib/desktop-store";
import { systemLinked, useFiles, type FileEntry, type Listing, type SortKey } from "../../lib/files";
import { projectName, relativeTime, statusLabel } from "../../lib/format";
import { openSession, parseDate, PROVIDER_ORDER } from "../../lib/planner";
import { resource, type HistoryData, type ListData } from "../../lib/queries";
import { navigate, sessionUrl, useUI } from "../../lib/store";
import { useViewer, type ViewerDoc } from "../../lib/viewer";
import { canonicalUrl, displayUrl, keyOf, type Page, type Recent, type Target } from "../../lib/youtube";
import { takeToChat } from "../bridge/to-chat";
import { closePanel } from "../nav";
import { InfoFacts, InfoHead, InfoList, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";
import { MenuRows } from "./notes";

/* 잔디·사무실·명령·파일 탐색기·뷰어·계산기·YouTube의 좌우 패널. 본문과 동작은 데스크톱 창과 같은 구성 요소이고,
   여기서는 왼쪽의 목록(찾아 갈 것)과 오른쪽의 상세(고른 것과 할 수 있는 일)만 놓는다. */

type Provider = Parameters<typeof ProviderMark>[0]["provider"];
const markOf = (provider: string): Provider => ((PROVIDER_ORDER as string[]).includes(provider) ? provider as Provider : null);
const nameOf = (session: Pick<Session, "sessionName">) => session.sessionName ?? "이름 없는 세션";
/** 패널 안의 긴 목록. 줄은 왼쪽 패널의 다른 목록과 같은 모양이다. */
const Rows = ({ label, children }: { label: string; children: ReactNode }) => <div className="m-list"><div className="m-list-scroll"><ul className="m-rows" aria-label={label}>{children}</ul></div></div>;
const Pick = ({ icon: Icon, mark, title, note, current, onClick, disabled }: { icon?: LucideIcon; mark?: ReactNode; title: ReactNode; note?: ReactNode; current?: boolean; onClick(): void; disabled?: boolean }) =>
  <li><button type="button" className="m-row" aria-current={current || undefined} disabled={disabled} onClick={onClick}>{mark ?? (Icon && <Icon aria-hidden="true" />)}<span>{title}{note && <small>{note}</small>}</span></button></li>;

// ── 잔디 ────────────────────────────────────────────

const longDay = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
const shortDay = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "short" });

export function ActivityPanels({ period, days, selected, sessions, facts, onSelect }: {
  period: string; days: ActivityDay[]; selected: string; sessions: ActivityDayResult["sessions"]; facts: Array<[string, ReactNode]>; onSelect(date: string): void;
}) {
  const recent = days.filter((day) => day.count > 0).slice(-60).reverse(), detail = days.find((day) => day.date === selected);
  return <>
    <Heading title="잔디" subtitle={period} />
    <PanelSlot side="left" title="기록한 날"><Rows label="기록한 날">
      {recent.map((day) => <Pick key={day.date} icon={CalendarDays} title={shortDay.format(parseDate(day.date))} note={`기록 ${day.count}회 · 세션 ${day.sessions}개`} current={day.date === selected} onClick={() => { onSelect(day.date); closePanel(); }} />)}
      {!recent.length && <li><p className="m-info-empty">이 기간에는 기록한 날이 없습니다.</p></li>}
    </Rows></PanelSlot>
    <PanelSlot side="right" title="고른 날">
      <InfoHead icon={<CalendarDays />} title={longDay.format(parseDate(selected))}>{detail ? `기록 ${detail.count}회 · 세션 ${detail.sessions}개` : "기록 없음"}</InfoHead>
      <InfoSection title="이날 기록한 세션"><InfoList items={sessions} empty="이날 남긴 세션 기록이 없습니다." render={(session) => <InfoRow mark={<span aria-hidden="true"><ProviderMark provider={markOf(session.provider)} size={22} /></span>}
        title={session.deleted ? "지워진 세션" : nameOf(session)} note={session.deleted ? "보관 기간이 지났습니다" : `기록 ${session.count}회`} disabled={session.deleted} onClick={() => openSession(session.id)} />} /></InfoSection>
      <InfoSection title={period}><InfoFacts items={facts} /></InfoSection>
    </PanelSlot>
  </>;
}

// ── 사무실 ───────────────────────────────────────────

export type OfficeRow = Pick<Session, "id" | "agent" | "provider" | "sessionName" | "status" | "endedAt" | "updatedAt">;
export function OfficePanels({ roster, picked, entries, zones, zoneOf, active, onPick }: {
  roster: OfficeRow[]; picked: OfficeRow | null; entries: MenuEntry[]; zones: Array<[string, ReactNode]>; zoneOf(session: OfficeRow): string; active: boolean; onPick(id: string): void;
}) {
  const history = useQuery(resource<HistoryData>(`/api/v1/sessions/${encodeURIComponent(picked?.id ?? "")}/updates?limit=3`, Boolean(picked) && active));
  const mark = (session: OfficeRow, size: number) => <span aria-hidden="true"><ProviderMark provider={markOf(session.provider)} size={size} /></span>;
  return <>
    <Heading title="사무실" subtitle={picked ? nameOf(picked) : `자리에 있는 세션 ${roster.length}개`} />
    <PanelSlot side="left" title="자리에 있는 세션"><Rows label="자리에 있는 세션">
      {roster.map((session) => <Pick key={session.id} mark={mark(session, 22)} title={nameOf(session)} note={`${zoneOf(session)} · ${relativeTime(session.updatedAt)}`} current={session.id === picked?.id} onClick={() => { onPick(session.id); closePanel(); }} />)}
      {!roster.length && <li><p className="m-info-empty">자리에 있는 세션이 없습니다.</p></li>}
    </Rows></PanelSlot>
    <PanelSlot side="right" title={picked ? "세션 정보" : "사무실 정보"}>
      {picked ? <>
        <InfoHead icon={<ProviderMark provider={markOf(picked.provider)} size={24} />} title={nameOf(picked)}>{picked.agent} · {picked.status ? statusLabel(picked.status) : "상태 없음"}{picked.endedAt ? " · 종료됨" : ""}</InfoHead>
        <InfoSection title="작업 상태"><div className="m-segments" role="group" aria-label="작업 상태">
          {entries.map((entry) => entry.kind === "radio" && <button key={entry.id} type="button" aria-pressed={entry.checked} onClick={entry.onSelect}>{entry.label}</button>)}</div></InfoSection>
        <InfoSection title="최근 기록"><InfoList items={history.data?.items ?? []} empty={history.isPending ? "불러오는 중…" : "남긴 기록이 없습니다."} render={(update) => <p className="m-log"><time>{relativeTime(update.createdAt)}</time>{update.summary}</p>} /></InfoSection>
        <InfoSection title="할 수 있는 일"><MenuRows entries={entries.filter((entry) => entry.kind === "item")} icons={{ home: Power, detail: Layers }} /></InfoSection>
      </> : <><p className="m-info-empty">사무실에서 캐릭터를 누르거나 왼쪽 목록에서 세션을 고르면 상태를 바꿀 수 있습니다.</p>
        <InfoSection title="구역별 세션"><InfoFacts items={zones} /></InfoSection></>}
    </PanelSlot>
  </>;
}

// ── 명령 ────────────────────────────────────────────

export function CommandPanels({ session, rows }: { session: Session | undefined; rows: Array<{ id: string; title: string; note?: string; onClick(): void }> }) {
  const shell = useUI((state) => state.shell), setShell = useUI((state) => state.setShell);
  const shown = useDesktop((state) => state.focused === "command");
  const list = useQuery(resource<ListData>("/api/v1/sessions?limit=40", shown));
  return <>
    <Heading title="명령" subtitle={session ? nameOf(session) : "세션을 고르지 않음"} />
    <PanelSlot side="left" title="최근 세션"><Rows label="최근 세션">
      {list.data?.items.map((item) => <Pick key={item.id} mark={<span aria-hidden="true"><ProviderMark provider={markOf(item.provider)} size={22} /></span>} title={nameOf(item)} note={`${projectName(item.workingDirectory)} · ${relativeTime(item.updatedAt)}`}
        current={item.id === session?.id} onClick={() => { if (item.id === session?.id) closePanel(); else navigate(sessionUrl(item.id)); }} />)}
      {list.data && !list.data.items.length && <li><p className="m-info-empty">저장된 세션이 없습니다.</p></li>}
    </Rows></PanelSlot>
    <PanelSlot side="right" title="명령 정보">
      <InfoHead icon={<SquareTerminal />} title={session ? nameOf(session) : "고른 세션 없음"}>{session ? `${session.agent} · ${projectName(session.workingDirectory)}` : "왼쪽 목록에서 세션을 고르면 조회·재개 명령이 나옵니다."}</InfoHead>
      {session && <InfoSection title="복사"><ul className="m-rows">{rows.map((row) => <li key={row.id}><InfoRow icon={row.id === "resume" ? RotateCcw : row.id === "context" ? FileText : SquareTerminal} title={row.title} note={row.note} go={false} onClick={row.onClick} /></li>)}
        <li><InfoRow icon={Layers} title="세션 상세 열기" onClick={() => openSession(session.id)} /></li></ul></InfoSection>}
      <InfoSection title="명령 셸"><div className="m-segments" role="group" aria-label="명령 셸">
        <button type="button" aria-pressed={shell === "powershell"} onClick={() => setShell("powershell")}>PowerShell</button>
        <button type="button" aria-pressed={shell === "bash"} onClick={() => setShell("bash")}>Bash</button></div></InfoSection>
    </PanelSlot>
  </>;
}

// ── 파일 탐색기 ─────────────────────────────────────────

const FILE_ICONS: Record<string, LucideIcon> = {
  refresh: RefreshCw, "new-folder": FolderPlus, paste: ClipboardCopy, explorer: SquareArrowOutUpRight, pin: Star, unpin: StarOff, list: FileText, grid: FileImage, hidden: Info, properties: Info,
  cut: Scissors, copy: Copy, rename: Pencil, delete: Trash2, clear: Eraser, path: Copy, check: ListChecks, open: FolderOpen,
};
/** 미리 보기(PreviewPane)가 이미 단추로 두는 일. */
const IN_PREVIEW = new Set(["open", "system", "reveal", "download", "path", "properties", "explorer", "clear"]);
/** 패널을 닫고 하는 일. 이름 바꾸기는 본문의 이름 칸에서 하고, 확인창은 본문 위에 뜬다. */
const closing = (entries: MenuEntry[]) => entries.map((entry): MenuEntry => ("onSelect" in entry ? { ...entry, onSelect: () => { closePanel(); entry.onSelect(); } } : entry));

/** 오른쪽의 미리 보기 아래: 고른 항목과 지금 폴더에서 할 수 있는 일. */
export function FilesInfo({ title, status, entry, many, entries, folder, columns, onAll }: {
  title: string; status: string; entry: FileEntry | null; many: number; entries: MenuEntry[]; folder: MenuEntry[]; columns: ReadonlyArray<{ key: SortKey; label: string }>; onAll: (() => void) | null;
}) {
  const index = useFiles((state) => state.index), length = useFiles((state) => state.history.length), sort = useFiles((state) => state.sort);
  return <>
    <Heading title={title} subtitle={status} />
    <PanelSlot side="right" title={many > 1 ? `고른 항목 ${many}개` : entry ? "항목 정보" : "폴더 정보"}><div className="m-after">
      {(entry || many > 1) && <InfoSection title="할 수 있는 일"><MenuRows entries={closing(entries.filter((item) => item.kind === "item" && !IN_PREVIEW.has(item.id)))} icons={FILE_ICONS} /></InfoSection>}
      <InfoSection title="이 폴더"><ul className="m-rows">
        <li><InfoRow icon={ArrowLeft} title="앞서 보던 폴더" go={false} disabled={index <= 0} onClick={() => useFiles.getState().back()} /></li>
        <li><InfoRow icon={ArrowRight} title="다음 폴더" go={false} disabled={index >= length - 1} onClick={() => useFiles.getState().forward()} /></li></ul>
        <MenuRows entries={closing(folder.filter((item) => item.kind !== "radio" && !IN_PREVIEW.has(item.id)))} icons={FILE_ICONS} />
        {onAll && <ul className="m-rows"><li><InfoRow icon={ListChecks} title="모두 고르기" go={false} onClick={() => { closePanel(); onAll(); }} /></li></ul>}</InfoSection>
      {/* 데스크톱은 목록의 머리글을 눌러 정렬한다. 고른 것을 다시 누르면 차례가 뒤집힌다. */}
      <InfoSection title="정렬"><div className="m-segments" role="group" aria-label="정렬">
        {columns.map((column) => { const on = sort.key === column.key; return <button key={column.key} type="button" aria-pressed={on} aria-label={on ? `${column.label}, ${sort.desc ? "내림차순" : "오름차순"}` : column.label}
          onClick={() => useFiles.getState().sortBy(column.key)}>{column.label}{on && (sort.desc ? <ArrowDown aria-hidden="true" /> : <ArrowUp aria-hidden="true" />)}</button>; })}</div></InfoSection>
      <InfoSection title="보기"><div className="m-segments" role="group" aria-label="보기">
        {folder.map((item) => item.kind === "radio" && <button key={item.id} type="button" aria-pressed={item.checked} onClick={item.onSelect}>{item.label}</button>)}</div></InfoSection>
    </div></PanelSlot>
  </>;
}
export const folderTitle = (listing: Listing | undefined, location: string | null) => (location === null ? "이 PC" : listing?.name || location.split(/[\\/]/).filter(Boolean).at(-1) || location);

// ── 뷰어 ────────────────────────────────────────────

export function ViewerPanels({ doc, siblings, facts, onSystem, onCopy }: { doc: ViewerDoc | null; siblings: ViewerDoc[]; facts: Array<[string, ReactNode]>; onSystem(action: "open" | "reveal"): void; onCopy(value: string): void }) {
  // 이전·다음과 같은 묶음이다: 같은 폴더에서 같은 종류(그림끼리, 글끼리)만 잇는다.
  const beside = doc ? `같은 폴더의 ${doc.kind === "image" ? "그림" : "글"}` : "파일";
  return <>
    <Heading title={doc?.name ?? "뷰어"} subtitle={doc && siblings.length > 1 ? `${siblings.findIndex((item) => item.path === doc.path) + 1} / ${siblings.length}` : undefined} />
    <PanelSlot side="left" title={beside}><Rows label={beside}>
      {siblings.map((item) => <Pick key={item.path} icon={item.kind === "image" ? FileImage : FileText} title={item.name} current={item.path === doc?.path} onClick={() => {
        closePanel();
        const step = siblings.indexOf(item) - siblings.findIndex((other) => other.path === doc?.path);
        if (step) useViewer.getState().step(step);
      }} />)}
      <Pick icon={FolderOpen} title="파일 탐색기 열기" onClick={() => useDesktop.getState().open("files")} />
    </Rows></PanelSlot>
    <PanelSlot side="right" title="파일 정보">{doc ? <>
      <InfoHead icon={doc.kind === "image" ? <FileImage /> : <FileText />} title={doc.name}>{doc.path}</InfoHead>
      <InfoSection title="정보"><InfoFacts items={facts} /></InfoSection>
      <InfoSection title="할 수 있는 일"><ul className="m-rows">
        <li><InfoRow icon={MessageCircle} title="채팅에 첨부" note="이 파일의 경로를 전합니다" onClick={() => void takeToChat({ kind: "file", name: doc.name, path: doc.path })} /></li>
        <li><InfoRow icon={Copy} title="경로 복사" go={false} onClick={() => onCopy(doc.path)} /></li>
        {systemLinked(doc.path) && <><li><InfoRow icon={SquareArrowOutUpRight} title="기본 앱으로 열기" go={false} onClick={() => onSystem("open")} /></li>
          <li><InfoRow icon={FolderOpen} title="탐색기에서 보기" go={false} onClick={() => onSystem("reveal")} /></li></>}
      </ul></InfoSection>
    </> : <p className="m-info-empty">파일 탐색기에서 그림이나 글을 고르면 여기에 정보가 나옵니다.</p>}</PanelSlot>
  </>;
}

/** 뷰어의 글 보기 도구. 좁은 상단에는 옮겨 가기와 편집만 두고 나머지를 여기에 놓는다. */
export function TextTools({ wrap, wrappable, onWrap, smaller, larger, onSize, onCopy }: { wrap: boolean; wrappable: boolean; onWrap(): void; smaller: boolean; larger: boolean; onSize(step: 1 | -1): void; onCopy?: () => void }) {
  return <InfoSection title="글 보기">
    <div className="m-segments" role="group" aria-label="글자 크기">
      <button type="button" disabled={!smaller} onClick={() => onSize(-1)}>글자 작게</button>
      <button type="button" disabled={!larger} onClick={() => onSize(1)}>글자 크게</button>
      {wrappable && <button type="button" aria-pressed={wrap} onClick={onWrap}>줄 바꿈</button>}</div>
    <ul className="m-rows"><li><InfoRow icon={Copy} title="내용 복사" go={false} disabled={!onCopy} onClick={() => onCopy?.()} /></li></ul>
  </InfoSection>;
}

// ── 계산기 ───────────────────────────────────────────

export function CalculatorInfo({ value, expression, onCopy }: { value: string; expression: string; onCopy(value: string): void }) {
  return <PanelSlot side="right" title="지금 계산">
    <InfoHead icon={<Calculator />} title={value}>{expression || "입력한 식이 없습니다."}</InfoHead>
    <InfoSection title="복사"><ul className="m-rows">
      <li><InfoRow icon={Copy} title="결과 복사" go={false} onClick={() => onCopy(value)} /></li>
      <li><InfoRow icon={Copy} title="식과 결과 복사" go={false} disabled={!expression} onClick={() => onCopy(`${expression} = ${value}`)} /></li>
    </ul></InfoSection>
  </PanelSlot>;
}

// ── YouTube ─────────────────────────────────────────

export function YouTubePanels({ page, recent, label, onOpen, onHome, onReload, onExternal, onRemove, onClear }: {
  page: Page; recent: Recent[]; label(entry: Recent): string; onOpen(target: Target): void; onHome(): void; onReload(): void; onExternal(url: string): void; onRemove(target: Target): void; onClear(): void;
}) {
  const now = page.kind === "home" ? null : recent.find((entry) => keyOf(entry.target) === keyOf(page)) ?? { target: page, at: 0 };
  return <>
    <Heading title={now ? label(now) : "YouTube"} subtitle={now ? "YouTube" : undefined} />
    <PanelSlot side="left" title="최근 본 항목"><Rows label="최근 본 항목">
      {recent.map((entry) => <Pick key={keyOf(entry.target)} icon={entry.target.kind === "playlist" ? ListVideo : SquarePlay} title={label(entry)} current={now ? keyOf(entry.target) === keyOf(now.target) : false} onClick={() => { closePanel(); onOpen(entry.target); }} />)}
      {recent.length ? <Pick icon={Trash2} title="모두 지우기" onClick={onClear} /> : <li><p className="m-info-empty">주소창에 영상 주소를 넣으면 본 항목이 여기에 모입니다.</p></li>}
    </Rows></PanelSlot>
    <PanelSlot side="right" title="영상 정보">{now ? <>
      <InfoHead icon={now.target.kind === "playlist" ? <ListVideo /> : <SquarePlay />} title={label(now)}>{displayUrl(now.target)}</InfoHead>
      <InfoSection title="할 수 있는 일"><ul className="m-rows">
        <li><InfoRow icon={ExternalLink} title="YouTube에서 열기" onClick={() => onExternal(canonicalUrl(now.target))} /></li>
        <li><InfoRow icon={RotateCw} title="새로 고침" go={false} onClick={() => { closePanel(); onReload(); }} /></li>
        <li><InfoRow icon={House} title="시작 페이지로" go={false} onClick={() => { closePanel(); onHome(); }} /></li>
        <li><InfoRow icon={Trash2} title="최근 본 항목에서 지우기" go={false} onClick={() => onRemove(now.target)} /></li>
      </ul></InfoSection>
    </> : <p className="m-info-empty">보고 있는 영상이 없습니다.</p>}</PanelSlot>
  </>;
}
