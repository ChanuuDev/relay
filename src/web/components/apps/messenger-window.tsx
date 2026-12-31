import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog, Popover } from "radix-ui";
import { ArrowLeft, ArrowRight, ArrowUp, AtSign, CalendarClock, CalendarDays, Check, ChevronDown, CircleCheckBig, CircleDot, Crown, FileText, FolderOpen, Hand, History, Hourglass, Layers, ListTodo, MessageCircleQuestion, MessagesSquare, Plus, RefreshCw, Reply, ScrollText, Send, Settings2, Square, Trash2, TriangleAlert, Unlink, Upload, Users, X } from "lucide-react";
import { MAX_ROOM_AGENDA_TITLE, MAX_ROOM_BOTS, MAX_ROOM_NAME, MAX_ROOM_RESULT, MAX_ROOM_TARGETS, NATIVE_BOT_ENGINE_LABELS, roomMentions, type ChatRoomActor, type ChatRoomAgenda, type ChatRoomBot, type ChatRoomCallState, type ChatRoomLink, type ChatRoomNotice, type RoomPoll, type NativeBotEngine } from "@relay/core";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { openApp } from "../../lib/app-intent";
import { whileShown } from "../../lib/awake";
import { browserMode } from "../../lib/browser-mode";
import { ChatError, useChat, type ChatAttachment, type ChatMessage } from "../../lib/chat";
import { roomTimeline } from "../../lib/chat-progress";
import { useSpaces } from "../../lib/chat-spaces";
import { roomPieces, useRecent } from "../../lib/chat-recent";
import { useChatStage } from "../../lib/chat-stage";
import { useDesktop } from "../../lib/desktop-store";
import { withParticle } from "../../lib/format";
import { useMessenger, type ChatRoom, type ChatRoomDetail, type ChatRoomMessage } from "../../lib/messenger";
import { useNativeBots, type BotScheduleView } from "../../lib/native-bots";
import { dropRoomSchedules, roomSchedules, scheduleMoved } from "../../lib/room-schedules";
import { useSoleHost } from "../../lib/sole-host";
import { touchScreen } from "../../lib/touch";
import { Heading, useMobileApp } from "../../mobile/slots";
import { BotProfile } from "./bot-profile";
import { AttachMenu, AttachmentChips, DraftAttachments, uploadFilesOf } from "./chat-attach";
import { agoOf, useBotDialog } from "./chat-bots";
import { BotSettingsDialog } from "./chat-bot-settings";
import { useComposer, useFileDrop } from "./chat-composer";
import { ChatEditor, type ChatEditorHandle, type ChatMark } from "./chat-editor";
import { ChatPictures } from "./chat-lightbox";
import { SpaceDialogs, workDirText } from "./chat-spaces";
import { UserBubble } from "./chat-text";
import { ChatJump, EarlierLine, ReplyVia, RoomReply, type ReplyActions } from "./chat-window";
import { roomAgents, RoomAgentBar, RoomAgentLink } from "./chat-subagents";
import { RoomRulesDialog } from "./messenger-rules";
import { RoomSchedulesDialog } from "./messenger-schedules";
import { sizable } from "../desktop/panel-size";

/* Messenger: 매니저 봇과 참여 봇이 한 방에서 안건을 처리한다. 왼쪽에 대화방 목록, 오른쪽에 고른 방의 안건·대화·입력창.
   봇의 답은 채팅과 같은 구성 요소로 그린다(진행 과정·허락과 질문·본문). 수신자는 선택·호명·같은 주제의 대화 상대·대기 중인 봇 순으로 정한다. */

// 원격 서버와 PC를 거치는 화면(브라우저 모드)은 조금 천천히 묻는다.
const LIST_POLL_MS = browserMode ? 4_000 : 3_000;
const WORKING_POLL_MS = browserMode ? 1_800 : 1_200;
const IDLE_POLL_MS = browserMode ? 5_000 : 3_500;
const PARTS_POLL_MS = 20_000;

const NONE: ChatAttachment[] = [];
const NO_SPACE = "none";
const clock = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const timeOf = (at: number) => clock.format(new Date(at));
const textOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
const draftKey = (roomId: string) => `room:${roomId}`;
/** 보내지 않은 글은 방마다 기억한다. 다른 방을 보고 와도 남는다. */
const drafts = new Map<string, { text: string; to: string[]; agenda: string | null; route: string; stale: boolean }>();

/** 새 말을 받을 수 있는 봇. 지워졌거나 스페이스 배치가 풀렸거나 꺼 둔 봇은 받지 못한다. */
const canReceive = (bot: ChatRoomBot) => !bot.missing && !bot.unplaced && bot.enabled;
const hostOf = (room: ChatRoom) => room.bots.find((bot) => bot.host) ?? null;
const actorName = (actor: ChatRoomActor) => (actor.kind === "user" ? "나" : actor.kind === "schedule" ? `예약 「${actor.title}」` : actor.name);
/** 「내가」·「기획 봇이」처럼 주어로 쓴다. */
const actorDid = (actor: ChatRoomActor | null) => (!actor ? "누군가가" : actor.kind === "user" ? "내가" : actor.kind === "schedule" ? `예약 「${actor.title}」이` : withParticle(actor.name, "이", "가"));
/** 방 목록의 둘째 줄: 마지막 말이 없으면 스페이스와 매니저를 보인다. */
const roomFacts = (room: ChatRoom) => [room.space?.name ?? null, hostOf(room) ? `매니저 ${hostOf(room)!.name}` : "매니저 없음", `봇 ${room.bots.length}`].filter(Boolean).join(" · ");

const ROOM_ACTIONS: ReplyActions = { answer: (chatId, input) => useMessenger.getState().answer(chatId, input), resolve: (chatId, action) => useMessenger.getState().resolve(chatId, action) };

/** 창이 보이는 동안 방 목록과 보고 있는 방을 주기적으로 맞춘다. 답하는 봇이 있으면 더 자주 묻는다. */
function useMessengerPolling() {
  const selected = useMessenger((state) => state.selected);
  const working = useMessenger((state) => (state.selected ? (state.details[state.selected]?.room ?? state.rooms.find((room) => room.id === state.selected))?.state === "working" : false));
  /** 통합 화면에서 내려 둔 창이다. 다시 펼치면 곧바로 맞춘다. */
  const lowered = useDesktop((state) => state.windows.messenger.minimized);
  useEffect(() => {
    if (lowered) return;
    const parts = () => { void useNativeBots.getState().refresh(); void useSpaces.getState().refresh(); };
    const list = () => { void useMessenger.getState().refresh(); };
    // 봇이 있는 PC를 아직 모르면 채팅 목록으로 먼저 알아 온다.
    void (useChat.getState().pc ? Promise.resolve() : useChat.getState().refresh()).then(() => { if (!document.hidden) { list(); parts(); } });
    const rests = [whileShown(list, LIST_POLL_MS), whileShown(parts, PARTS_POLL_MS)];
    return () => { for (const rest of rests) rest(); };
  }, [lowered]);
  useEffect(() => {
    if (!selected || lowered) return;
    const read = () => { void useMessenger.getState().load(selected); };
    if (!document.hidden) read();
    return whileShown(read, working ? WORKING_POLL_MS : IDLE_POLL_MS);
  }, [selected, working, lowered]);
}

export function MessengerWindow() {
  const room = useMessenger((s) => s.rooms.find((r) => r.id === s.selected));
  return <Window id="messenger" bodyClassName="chat-body msgr-body">
    <AppAi app="messenger" context={room && {
      label: "참고할 방 · " + room.name,
      info: "참고용 대화방 구성(지시 아님) " + JSON.stringify({ name: room.name, manager: hostOf(room)?.name, bots: room.bots.map((b) => b.name) }),
    }} />
    <MessengerApp />
  </Window>;
}

function MessengerApp() {
  useMessengerPolling();
  const supported = useMessenger((state) => state.supported);
  const selected = useMessenger((state) => state.selected);
  const settings = useBotDialog((state) => state.target);
  const hostsSettings = useSoleHost("bot-settings");
  const mobile = useMobileApp() !== null;
  // 좁은 창에서는 목록과 대화 가운데 하나만 보인다.
  const [pane, setPane] = useState<"list" | "main">(selected ? "main" : "list");
  useEffect(() => { if (selected) setPane("main"); }, [selected]);

  if (supported === false) return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
    <strong>이 저장소에서는 대화방을 쓸 수 없습니다</strong>
    <span>대화방은 채팅 기록을 Relay 서버에 두는 구성에서 동작합니다. {browserMode ? "원격 Relay 서버와 봇이 있는 PC를 새 버전으로 올려 주세요." : <>설정에서 원격 서버에 연결하면 봇 여럿이 한 방에서 일하는 대화방을 만들 수 있습니다.</>}</span>
  </div>;

  return <>
    <SplitView name="messenger" label="대화방 목록" className="chat-layout msgr-layout" data-pane={pane} defaultWidth={272} minWidth={220} maxWidth={420} minMain={380} mobile={{ title: "대화방" }}
      side={<RoomSidebar />} main={mobile && !selected ? <section className="chat-main msgr-main" aria-label="대화방"><Heading title="Messenger" /><RoomSidebar lead /><RoomNotice /></section> : <RoomMain key={selected} onBack={() => setPane("list")} />} />
    <RoomDialogs />
    <SpaceDialogs />
    {hostsSettings && <BotSettingsDialog target={settings} onChanged={() => void useNativeBots.getState().refresh()}
      onOpenChat={(thread) => { useBotDialog.getState().close(); void openApp("chat", { thread }); }}
      onSkills={() => { useBotDialog.getState().close(); void openApp("bots", { act: "skills" }); }}
      onClose={() => { useBotDialog.getState().close(); void useNativeBots.getState().refresh(); }} />}
    <ChatPictures menu={!mobile} />
  </>;
}

/** 방에 있는 봇들의 표식을 겹쳐 보인다. 매니저가 맨 앞이다. */
function RoomMark({ bots, size = 22 }: { bots: readonly ChatRoomBot[]; size?: number }) {
  const shown = [...bots].sort((a, b) => Number(b.host) - Number(a.host)).slice(0, 3);
  return <span className="msgr-stack" data-count={shown.length} style={{ "--msgr-mark": `${size}px` } as React.CSSProperties} aria-hidden="true">
    {shown.length ? shown.map((bot) => <BotProfile key={bot.botId} id={bot.botId} engine={bot.engine} size={size} />) : <span className="msgr-stack-empty"><Users /></span>}
  </span>;
}

/** 대화방 목록. lead는 이 목록이 화면의 본문일 때다(모바일의 첫 화면). */
function RoomSidebar({ lead = false }: { lead?: boolean }) {
  const rooms = useMessenger((state) => state.rooms);
  const selected = useMessenger((state) => state.selected);
  const loaded = useMessenger((state) => state.loaded);
  const offline = useMessenger((state) => state.offline);
  const [refreshing, setRefreshing] = useState(false);
  const make = () => useMessenger.getState().show({ mode: "create" });
  async function refresh() {
    setRefreshing(true);
    try { useMessenger.setState({ listTag: null }); await useMessenger.getState().refresh(); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar msgr-sidebar material-chrome" data-lead={lead || undefined} aria-label="대화방 목록">
    <div className="chat-sidebar-head">
      <span>대화방</span>
      <div className="chat-sidebar-tools">
        <button type="button" className="chat-icon-button" aria-label="새 대화방" data-tooltip="새 대화방" onClick={make}><Plus aria-hidden="true" /></button>
        <button type="button" className="chat-icon-button" aria-label="대화방 목록 새로 고침" data-tooltip="새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
      </div>
    </div>
    {rooms.length > 0 ? <ul className="msgr-rooms" aria-label="대화방">
      {rooms.map((room) => <li key={room.id}>
        <button type="button" className="bots-row msgr-room" data-room={room.id} aria-current={selected === room.id ? "true" : undefined} data-tooltip={room.name} onClick={() => useMessenger.getState().select(room.id)}>
          <RoomMark bots={room.bots} />
          <span className="bots-row-text"><strong>{room.name}</strong><small>{room.preview || roomFacts(room)}</small></span>
          <span className="msgr-room-side">
            {room.messageCount > 0 && <time dateTime={new Date(room.lastMessageAt).toISOString()}>{agoOf(room.lastMessageAt)}</time>}
            {room.asking ? <span className="chat-bot-tag" data-tone="warn" data-tooltip="허락이나 답을 기다리는 봇이 있습니다">확인 필요</span>
              : room.state === "working" ? <span className="chat-dot" data-state="working" role="img" aria-label="답하는 중" />
              : room.hostIssue ? <span className="chat-bot-tag" data-tone="warn">매니저 확인</span>
              : room.openAgendas > 0 && <span className="msgr-count" data-tooltip={`열린 주제 ${room.openAgendas}개`} aria-label={`열린 주제 ${room.openAgendas}개`}>{room.openAgendas}</span>}
          </span>
        </button>
      </li>)}
    </ul> : <div className="chat-empty chat-empty-side msgr-empty-side">
      <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
      <strong>{loaded ? "아직 대화방이 없습니다" : "대화방을 찾는 중…"}</strong>
      {loaded && lead && <>
        <span>질문이나 업무 요청, 토론을 주제별로 이어 가세요.</span>
        <Button type="button" size="xs" onClick={make}><Plus aria-hidden="true" />새 대화방</Button>
      </>}
    </div>}
    <div className="notes-footer chat-footer">
      <span>대화방 {rooms.length}개{offline ? " · 연결 끊김" : ""}</span>
      <span className="chat-footer-dot" data-state={loaded && !offline ? "ok" : "warn"} aria-hidden="true" />
    </div>
  </aside>;
}

function RoomNotice() {
  const notice = useMessenger((state) => state.notice);
  if (!notice) return null;
  return <div className="chat-notice" role="alert"><TriangleAlert aria-hidden="true" /><span>{notice}</span>
    <button type="button" className="chat-icon-button" aria-label="알림 닫기" onClick={() => useMessenger.getState().say(null)}><X aria-hidden="true" /></button></div>;
}

function RoomMain({ onBack }: { onBack: () => void }) {
  const selected = useMessenger((state) => state.selected);
  const detail = useMessenger((state) => (state.selected ? state.details[state.selected] : undefined));
  const listed = useMessenger((state) => (state.selected ? state.rooms.find((room) => room.id === state.selected) : undefined));
  const loaded = useMessenger((state) => state.loaded);
  const mobile = useMobileApp() !== null;
  const room = detail?.room ?? listed;
  // 전체 대화로 돌아가도 작성 중이던 메시지의 주제는 유지한다.
  const [picked, setPicked] = useState<string | null>(() => selected ? drafts.get(draftKey(selected))?.agenda ?? null : null);
  const [topicId, viewTopic] = useState<string | null>(null);
  const failed = useMessenger((state) => Boolean(selected && state.failedRoom === selected));
  const agendas = detail?.agendas ?? [];
  const open = agendas.filter((agenda) => agenda.state === "open");
  const topic = agendas.find((item) => item.id === topicId);
  const current = open.find((agenda) => agenda.id === picked) ?? open[open.length - 1] ?? null;
  const [dropping, dropHandlers] = useFileDrop((files) => { if (selected && topic?.state !== "done") void useComposer.getState().upload(draftKey(selected), files); });
  // 이 방의 예약. 창을 닫을 때와 방의 위치가 바뀔 때 다시 읽어, 머리의 단추에 수와 확인이 필요한지를 보인다.
  const [scheduling, setScheduling] = useState(false);
  const [planned, setPlanned] = useState<BotScheduleView[]>([]);
  const place = room ? `${room.space?.id ?? ""}|${room.space?.workDir ?? ""}` : "";
  useEffect(() => {
    if (!selected || scheduling) return;
    let alive = true;
    setPlanned((current) => current.filter((item) => item.room?.id === selected));
    void roomSchedules(selected).then((items) => { if (alive) setPlanned(items); }).catch(() => undefined);
    return () => { alive = false; };
  }, [selected, scheduling, place]);
  // 방의 봇 모두가 함께 보는 공통 지침·결정사항. 모르는 옛 서버의 방에서는 단추를 보이지 않는다.
  const [ruling, setRuling] = useState(false);
  const rules = detail?.rules ? { count: detail.rules.filter((rule) => !rule.held).length, held: detail.rules.filter((rule) => rule.held).length, open: () => setRuling(true) } : null;
  const plans = { count: planned.length, warn: Boolean(room) && planned.some((item) => scheduleMoved(item, room!) || Boolean(item.lastError)), open: () => setScheduling(true) };

  if (!selected || !room) return <section className="chat-main msgr-main" aria-label="대화방">
    <div className="chat-empty">
      <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
      <strong>{selected && !loaded ? "대화방을 불러오는 중…" : "봇들과 한 방에서 일해 보세요"}</strong>
      {(!selected || loaded) && <>
        <span>대기 중인 봇들과 함께 이야기하거나 이름을 불러 한 봇과 대화하세요. 매니저는 의견을 모으고 결정이 필요할 때 묻습니다.</span>
        <Button type="button" size="xs" onClick={() => useMessenger.getState().show({ mode: "create" })}><Plus aria-hidden="true" />새 대화방</Button>
      </>}
      <Button type="button" variant="ghost" size="xs" className="chat-back" onClick={onBack}><ArrowLeft aria-hidden="true" />대화방 목록</Button>
    </div>
    <RoomNotice />
  </section>;

  return <section className="chat-main msgr-main" aria-label={`${room.name} 대화방`} data-room={room.id} data-dropping={dropping || undefined} {...dropHandlers}>
    {mobile ? <Heading title={room.name} subtitle={roomFacts(room)} /> : <RoomHead room={room} plans={plans} rules={rules} onBack={onBack} />}
    {failed && <div role="alert" className="botset-notice">방 내용을 갱신하지 못했어요. <button type="button" onClick={() => void useMessenger.getState().load(room.id)}>다시 시도</button></div>}
    {detail && <RoomBar room={room} agendas={agendas} current={topic ?? current} compact={mobile} plans={plans} rules={rules} topic={topic} onView={viewTopic} onPick={(id) => { setPicked(id); viewTopic(id); }} />}
    <ReplyVia.Provider value={ROOM_ACTIONS}>
      {topic && <div className="msgr-topic-filter">
        <strong>{topic.state === "done" ? "종료된 주제" : "이 주제만 보는 중"}</strong>
        <button type="button" onClick={() => viewTopic(null)}>전체 대화 보기</button>
      </div>}
      {!detail && failed ? null : <RoomStage room={room} detail={detail} topic={topic} agenda={current} failed={failed} />}
    </ReplyVia.Provider>
    {dropping && <div className="chat-drop" aria-hidden="true"><span><Upload />놓으면 이 말에 붙입니다</span></div>}
    <RoomSchedulesDialog room={room} open={scheduling} onClose={() => setScheduling(false)} />
    {detail?.rules && <RoomRulesDialog room={room} rules={detail.rules} open={ruling} onClose={() => setRuling(false)} />}
  </section>;
}

type Plans = { count: number; warn: boolean; open: () => void };
/** 대화방 예약을 여는 단추. 예약이 있으면 수를, 확인이 필요한 예약이 있으면 경고 빛을 보인다. */
function PlansButton({ plans }: { plans: Plans }) {
  const label = plans.warn ? "대화방 예약: 확인이 필요한 예약이 있습니다" : plans.count ? `대화방 예약 ${plans.count}개` : "대화방 예약";
  return <button type="button" className="chat-icon-button msgr-plans" data-count={plans.count || undefined} data-warn={plans.warn || undefined} aria-label={label} data-tooltip={label} onClick={plans.open}>
    <CalendarClock aria-hidden="true" />{plans.count > 0 && <i aria-hidden="true">{plans.count}</i>}
  </button>;
}

type Rules = { count: number; held: number; open: () => void };
/** 공통 지침·결정사항을 여는 단추. 스페이스를 바꿔 봇에게 건네지 않는 글이 있으면 경고 빛을 보인다. */
function RulesButton({ rules }: { rules: Rules }) {
  const label = rules.held ? `공통 지침·결정사항: 앞 스페이스에서 적은 글 ${rules.held}개는 봇에게 건네지 않습니다` : rules.count ? `공통 지침·결정사항 ${rules.count}개` : "공통 지침·결정사항";
  return <button type="button" className="chat-icon-button msgr-plans" data-count={rules.count || undefined} data-warn={rules.held > 0 || undefined} aria-label={label} data-tooltip={label} onClick={rules.open}>
    <ScrollText aria-hidden="true" />{rules.count + rules.held > 0 && <i aria-hidden="true">{rules.count + rules.held}</i>}
  </button>;
}

function RoomHead({ room, plans, rules, onBack }: { room: ChatRoom; plans: Plans; rules: Rules | null; onBack: () => void }) {
  const folder = room.space ? room.space.workDirName ?? null : null;
  return <header className="chat-head msgr-head">
    <Button type="button" variant="ghost" size="icon-xs" className="chat-back" aria-label="대화방 목록으로" onClick={onBack}><ArrowLeft aria-hidden="true" /></Button>
    <RoomMark bots={room.bots} size={26} />
    <div className="chat-head-text">
      <h2 className="chat-title" data-tooltip={room.name}>{room.name}</h2>
      <p className="chat-subtitle">{[room.space ? `${room.space.name}${folder ? ` / ${folder}` : ""}` : "스페이스 미지정", hostOf(room) ? `매니저 ${hostOf(room)!.name}` : "매니저 없음", `참여 봇 ${room.bots.filter((bot) => !bot.host).length}`].join(" · ")}</p>
    </div>
    <div className="chat-head-actions">
      {rules && <RulesButton rules={rules} />}
      <PlansButton plans={plans} />
      <button type="button" className="chat-icon-button" aria-label="대화방 설정" data-tooltip="대화방 설정" onClick={() => useMessenger.getState().show({ mode: "settings", id: room.id })}><Settings2 aria-hidden="true" /></button>
    </div>
  </header>;
}

const LINK_ICONS = { task: ListTodo, note: FileText, event: CalendarDays } as const;
const LINK_LABELS = { task: "Task", note: "메모", event: "일정" } as const;
function openLink(link: ChatRoomLink) {
  if (link.kind === "task") void openApp("tasks", { id: link.id });
  else if (link.kind === "note") void openApp("notes", { id: link.id });
  else void openApp("calendar", { id: link.id });
}
function LinkChip({ link }: { link: ChatRoomLink }) {
  const Icon = LINK_ICONS[link.kind];
  return <button type="button" className="msgr-link" data-kind={link.kind} data-tooltip={`${LINK_LABELS[link.kind]} 열기: ${link.title}${link.bot ? ` · 담당 ${link.bot.name}` : ""}`} onClick={() => openLink(link)}><Icon aria-hidden="true" /><span>{link.title || LINK_LABELS[link.kind]}</span>{link.bot && <small>{link.bot.name}</small>}</button>;
}

/** 대화 위의 띠: 지금 안건과 그 자료, 안건 목록, 방의 봇. compact는 머리 줄이 없는 화면(모바일)이라 설정 단추도 여기에 둔다. */
function RoomBar({ room, agendas, current, compact, plans, rules, topic, onView, onPick }: { topic?: ChatRoomAgenda; onView: (id: string | null) => void; room: ChatRoom; agendas: readonly ChatRoomAgenda[]; current: ChatRoomAgenda | null; compact: boolean; plans: Plans; rules: Rules | null; onPick: (id: string | null) => void }) {
  const [listing, setListing] = useState(false);
  const [closing, setClosing] = useState<ChatRoomAgenda | null>(null);
  const [adding, setAdding] = useState(false);
  const open = agendas.filter((agenda) => agenda.state === "open");
  const done = agendas.filter((agenda) => agenda.state === "done");
  return <div className="msgr-bar" role="group" aria-label="주제와 참여 봇">
    <div className="msgr-agenda" data-state={current?.state ?? "none"}>
      {current ? <>
        <CircleDot aria-hidden="true" className="msgr-agenda-mark" />
        <span className="msgr-agenda-no">주제 #{current.number}</span>
        <strong className="msgr-agenda-title" data-tooltip={current.title}>{current.title}</strong>
        {current.links.length > 0 && <span className="msgr-links" aria-label="이어 둔 자료">{current.links.slice(0, 3).map((link) => <LinkChip key={`${link.kind}:${link.id}`} link={link} />)}
          {current.links.length > 3 && <small>+{current.links.length - 3}</small>}</span>}
        {current.state === "open" && <button type="button" className="msgr-agenda-close" data-tooltip="이 주제를 끝냅니다. 방은 그대로 남습니다." onClick={() => setClosing(current)}><Check aria-hidden="true" />주제 종료</button>}
      </> : <>
        <CircleCheckBig aria-hidden="true" className="msgr-agenda-mark" />
        <span className="msgr-agenda-idle">열린 주제가 없습니다. 말을 보내면 새 주제가 열립니다.</span>
      </>}
    </div>
    <Popover.Root open={listing} onOpenChange={setListing}>
      <Popover.Trigger asChild><button type="button" className="msgr-bar-button" aria-label={`주제 목록: 열림 ${open.length}개, 끝남 ${done.length}개`} data-tooltip="주제 목록"><History aria-hidden="true" /><span>주제 {agendas.length}</span><ChevronDown aria-hidden="true" /></button></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content {...sizable("room-agendas")} className="chat-agent-menu msgr-agenda-menu material-menu" side="bottom" align="end" sideOffset={8} collisionPadding={12} aria-label="주제 목록">
          <div className="chat-agent-title"><strong>주제</strong><span>열림 {open.length} · 끝남 {done.length}</span></div>
          {agendas.length ? <ul className="msgr-agenda-list">
            {[...open].reverse().concat([...done].reverse()).map((agenda) => <li key={agenda.id} data-state={agenda.state} data-current={agenda.id === current?.id || undefined}>
              <div className="msgr-agenda-row">
                {agenda.state === "open" ? <CircleDot aria-hidden="true" /> : <CircleCheckBig aria-hidden="true" />}
                <span className="msgr-agenda-text"><strong>#{agenda.number} {agenda.title}</strong>
                  <small>{agenda.state === "open" ? `${actorDid(agenda.openedBy)} 엶 · ${agoOf(agenda.createdAt)}` : `${actorDid(agenda.closedBy)} 끝냄 · ${agoOf(agenda.closedAt ?? agenda.createdAt)}`}</small></span>
                <button type="button" className="msgr-agenda-pick" onClick={() => {
                  if (topic?.id === agenda.id) onView(null);
                  else if (agenda.state === "open") onPick(agenda.id);
                  else onView(agenda.id);
                  setListing(false);
                }}>{topic?.id === agenda.id ? "전체 대화 보기" : agenda.state === "done" || agenda.id === current?.id ? "주제만 보기" : "이 주제에 잇기"}</button>
              </div>
              {agenda.result && <p className="msgr-agenda-result">{agenda.result}</p>}
              {agenda.links.length > 0 && <div className="msgr-links">{agenda.links.map((link) => <LinkChip key={`${link.kind}:${link.id}`} link={link} />)}</div>}
            </li>)}
          </ul> : <div className="chat-agent-empty"><span>아직 주제가 없습니다. 첫 말을 보내면 그 말로 주제가 열립니다.</span></div>}
          <div className="chat-bot-foot"><span>주제별로 대화를 모아 볼 수 있습니다</span><button type="button" className="chat-bot-place" onClick={() => { setListing(false); setAdding(true); }}><Plus aria-hidden="true" />새 주제</button></div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    <ul className="msgr-members" aria-label="방의 봇">
      {room.bots.map((bot) => <li key={bot.botId} className="msgr-member" data-bot={bot.botId} data-host={bot.host || undefined} data-off={canReceive(bot) ? undefined : ""} data-busy={bot.busy || undefined} data-asking={bot.asking || undefined}
        data-tooltip={[bot.host ? "매니저" : "참여 봇", NATIVE_BOT_ENGINE_LABELS[bot.engine], bot.missing ? "실행 위치를 확인할 수 없는 봇" : bot.unplaced ? "스페이스 배치가 풀려 새 말을 받지 않습니다" : !bot.enabled ? "꺼 둔 봇" : bot.asking ? "허락이나 답을 기다리는 중" : bot.busy ? "답하는 중" : null, bot.description || null].filter(Boolean).join(" · ")}>
        <BotProfile id={bot.botId} engine={bot.engine} size={16} /><span>{bot.name}</span>{bot.host && <Crown aria-label="매니저" className="msgr-crown" />}
        {bot.asking ? <Hand role="img" aria-label="확인 필요" className="msgr-ask-mark" /> : bot.busy && <span className="chat-dot" data-state="working" role="img" aria-label="답하는 중" />}
      </li>)}
      {Boolean(room.queued) && <li className="msgr-queued" data-tooltip="받을 봇이 답하는 중이라 차례를 기다리는 호출입니다. 끝나는 대로 이어집니다."><Hourglass aria-hidden="true" />대기 {room.queued}</li>}
    </ul>
    {compact && rules && <RulesButton rules={rules} />}
    {compact && <PlansButton plans={plans} />}
    {compact && <button type="button" className="chat-icon-button" aria-label="대화방 설정" data-tooltip="대화방 설정" onClick={() => useMessenger.getState().show({ mode: "settings", id: room.id })}><Settings2 aria-hidden="true" /></button>}
    <AgendaCloseDialog roomId={room.id} next={open.findLast((item) => item.id !== closing?.id)} agenda={closing} onClose={() => setClosing(null)} />
    <AgendaOpenDialog roomId={room.id} open={adding} onOpened={(id) => onPick(id)} onClose={() => setAdding(false)} />
  </div>;
}

/** 안건을 끝낸다. 결과를 적어 두면 방에 남고 봇도 이어 읽는다. */
function AgendaCloseDialog({ roomId, agenda, next, onClose }: { roomId: string; next: ChatRoomAgenda | undefined; agenda: ChatRoomAgenda | null; onClose: () => void }) {
  const last = useRef(agenda);
  if (agenda) last.current = agenda;
  const shown = agenda ?? last.current;
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (agenda) setResult(""); }, [agenda?.id]);
  async function save() {
    if (!shown || busy) return;
    setBusy(true);
    try { if (await useMessenger.getState().closeAgenda(roomId, shown.id, result.trim() || null)) onClose(); } finally { setBusy(false); }
  }
  return <Dialog.Root open={Boolean(agenda)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("room-agenda-close")} className="planner-dialog chat-space-dialog msgr-dialog material-menu" aria-describedby="msgr-close-note">
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="planner-dialog-head">
            <span className="chat-space-mark" aria-hidden="true"><CircleCheckBig /></span>
            <Dialog.Title className="properties-title">주제 종료</Dialog.Title>
            <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
          </div>
          <div className="chat-space-form msgr-form-stack planner-prop-card">
            <p id="msgr-close-note" className="chat-space-hint">「#{shown?.number} {shown?.title}」을 끝냅니다. 방과 대화는 그대로 남습니다. {next ? `다음 말은 #${next.number} ${next.title}에 이어집니다.` : "다음 말은 새 주제로 열립니다."}</p>
            <label className="cal-form-label" htmlFor="msgr-close-result">결과<small>선택</small></label>
            <textarea id="msgr-close-result" className="chat-space-input msgr-textarea" rows={4} maxLength={MAX_ROOM_RESULT} value={result} autoFocus placeholder="정한 것, 남은 일을 한두 줄로 적어 둘 수 있습니다" onChange={(event) => setResult(event.target.value)} />
          </div>
          <div className="planner-dialog-foot">
            <span className="planner-dialog-spacer" />
            <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
            <Button type="submit" size="sm" disabled={busy}>주제 종료</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 말을 보내기 전에 안건부터 연다. 열어 둔 안건에 다음 말이 이어진다. */
function AgendaOpenDialog({ roomId, open, onOpened, onClose }: { roomId: string; open: boolean; onOpened: (id: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setTitle(""); }, [open]);
  async function save() {
    const name = title.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      if (!await useMessenger.getState().openAgenda(roomId, name)) return;
      const made = useMessenger.getState().details[roomId]?.agendas.findLast((agenda) => agenda.state === "open" && agenda.title === name);
      if (made) onOpened(made.id);
      onClose();
    } finally { setBusy(false); }
  }
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("room-agenda-open")} className="planner-dialog chat-space-dialog msgr-dialog material-menu" aria-describedby={undefined}>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="planner-dialog-head">
            <span className="chat-space-mark" aria-hidden="true"><CircleDot /></span>
            <Dialog.Title className="properties-title">새 주제</Dialog.Title>
            <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
          </div>
          <div className="chat-space-form planner-prop-card">
            <label className="cal-form-label" htmlFor="msgr-agenda-title">주제</label>
            <input id="msgr-agenda-title" className="chat-space-input" value={title} autoFocus maxLength={MAX_ROOM_AGENDA_TITLE} placeholder="예: 결제 흐름 검토" required onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div className="planner-dialog-foot">
            <span className="planner-dialog-spacer" />
            <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
            <Button type="submit" size="sm" disabled={busy || !title.trim()}>주제 열기</Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

const RULE_LABELS = { guide: "공통 지침", decision: "결정사항" } as const;
const RULE_CHANGES = { added: "추가", edited: "고침", removed: "뺌", carried: "이 스페이스로 넘김" } as const;
/** 방에서 일어난 일 한 줄(안건·스페이스·매니저·참여 봇·자료). */
function noticeText(notice: ChatRoomNotice): { icon: ReactNode; body: ReactNode; note?: string | null } | null {
  switch (notice.kind) {
    case "agenda-opened": return { icon: <CircleDot aria-hidden="true" />, body: <><b>주제 #{notice.number}</b><span>{notice.title}</span><small>{actorDid(notice.by)} 엶</small></> };
    case "agenda-closed": return { icon: <CircleCheckBig aria-hidden="true" />, body: <><b>주제 #{notice.number} 종료</b><span>{notice.title}</span><small>{actorDid(notice.by)} 끝냄</small></>, note: notice.result ?? null };
    case "space-changed": return { icon: <Layers aria-hidden="true" />, body: <><b>스페이스 변경</b><span>{notice.from ?? "미지정"} → {notice.to ?? "미지정"}</span><small>다음 말부터 새 세션으로 시작합니다</small></> };
    case "host-changed": return { icon: <Crown aria-hidden="true" />, body: <><b>매니저 변경</b><span>{notice.from ?? "없음"} → {notice.to ?? "없음"}</span></> };
    case "bots-changed": return { icon: <Users aria-hidden="true" />, body: <><b>참여 봇 변경</b><span>{[notice.joined.length ? `들어옴: ${notice.joined.join(", ")}` : null, notice.left.length ? `나감: ${notice.left.join(", ")}` : null].filter(Boolean).join(" · ")}</span>{notice.by && <small>{actorDid(notice.by)} 들임</small>}</> };
    case "calls-cancelled": return { icon: <Hourglass aria-hidden="true" />, body: <><b>기다리던 호출 {notice.count}건 취소</b><span>주제 #{notice.number}이 끝나 보내지 않았습니다</span></> };
    case "linked": return { icon: <FileText aria-hidden="true" />, body: <><b>{LINK_LABELS[notice.link.kind]} 연결</b><span>{notice.link.title}</span><small>주제 #{notice.number} · {actorName(notice.by)}</small></> };
    case "unlinked": return { icon: <Unlink aria-hidden="true" />, body: <><b>{LINK_LABELS[notice.link.kind]} 연결 해제</b><span>{notice.link.title}</span><small>주제 #{notice.number} · {actorName(notice.by)}</small></> };
    case "rule": return { icon: <ScrollText aria-hidden="true" />, body: <><b>{RULE_LABELS[notice.rule]} {RULE_CHANGES[notice.change]}</b><span>#{notice.number}</span><small>{actorName(notice.by)}</small></>, note: notice.text };
    // 더 새 저장소가 보낸 모르는 알림은 건너뛴다.
    default: return null;
  }
}
function PollLine({ room, id, agendaId, poll, latest }: { room: ChatRoom; id: string; agendaId: string; poll: RoomPoll; latest: boolean }) {
  const [open, setOpen] = useState(latest);
  const [choice, setChoice] = useState<number | null>(null);
  const [other, setOther] = useState("");
  const [error, setError] = useState<string | null>(null);
  const posting = useMessenger((state) => state.posting);
  const pending = !poll.answer && !poll.cancelled && room.hostBotId === poll.by.botId;
  const text = choice === null ? "" : poll.options[choice] ?? other.trim();
  const waiting = hostOf(room)?.busy;
  const blocked = !text || posting || waiting || Boolean(room.hostIssue) || !pending;
  async function answer() {
    if (blocked) return;
    setError(null);
    const store = useMessenger.getState();
    const sent = await store.send(room.id, { text, attachments: [], pollId: id, to: [poll.by.botId], agenda: { id: agendaId } });
    if (!sent) setError(useMessenger.getState().notice ?? "답변을 보내지 못했습니다.");
  }
  return <div className="msgr-notice" data-kind="poll" data-message-id={id}>
    <div className="chat-switch"><span className="chat-switch-body"><MessageCircleQuestion /><b>주제 #{poll.number} · {poll.by.name}</b>
      {pending ? <Button type="button" size="xs" variant="outline" onClick={() => setOpen(true)}>의결 요청 보기</Button> : <small>{poll.answer ? "답변 완료" : "의결 종료"}</small>}
    </span></div>
    <p className="msgr-notice-result">{poll.question}</p>
    {pending && <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <div className="confirm-overlay planner-overlay" aria-hidden="true" />
        <Dialog.Content {...sizable("room-poll")} className="planner-dialog chat-space-dialog msgr-dialog material-menu" aria-describedby={undefined}>
          <form onSubmit={(event) => { event.preventDefault(); void answer(); }}>
            <div className="planner-dialog-head">
              <span className="chat-space-mark" aria-hidden="true"><MessageCircleQuestion /></span>
              <Dialog.Title className="properties-title">어떻게 결정할까요?</Dialog.Title>
              <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
            </div>
            <div className="chat-space-form msgr-form-stack planner-prop-card">
              <p className="chat-space-hint">{room.name} · 주제 #{poll.number} · {poll.by.name}</p>
              <fieldset className="chat-question" disabled={posting}>
                <legend>{poll.question}</legend>
                {[...poll.options, "직접 입력"].map((option, index) => <label key={index} className="chat-question-option" data-picked={choice === index || undefined}>
                  <input type="radio" name={id} checked={choice === index} onChange={() => setChoice(index)} />
                  <span>{option}</span>
                </label>)}
                {choice === poll.options.length && <textarea className="chat-question-other" autoFocus aria-label="직접 입력한 답" rows={2} maxLength={2000} value={other} onChange={(event) => setOther(event.target.value)} />}
              </fieldset>
              {waiting && <p className="chat-space-hint">매니저의 답이 끝나면 보낼 수 있습니다.</p>}
              {(error || room.hostIssue) && <p role="alert">{error || room.hostIssue}</p>}
            </div>
            <div className="planner-dialog-foot"><span className="planner-dialog-spacer" />
              <Dialog.Close asChild><Button type="button" variant="outline" size="sm">나중에</Button></Dialog.Close>
              <Button type="submit" size="sm" disabled={blocked}>답변 보내기</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </div>;
}

function NoticeLine({ message }: { message: ChatRoomMessage }) {
  const told = message.notice && noticeText(message.notice);
  if (!message.notice || !told) return null;
  const { icon, body, note } = told;
  return <div className="msgr-notice" data-message-id={message.id} data-kind={message.notice.kind} role="note">
    <div className="chat-switch"><span className="chat-switch-body">{icon}{body}</span></div>
    {note && <p className="msgr-notice-result">{note}</p>}
    {message.notice.kind === "linked" && <div className="msgr-notice-link"><LinkChip link={message.notice.link} /></div>}
  </div>;
}

const CALL_KINDS = {
  assign: { label: "일 맡김", Icon: Send }, ask: { label: "질문·검토 요청", Icon: MessageCircleQuestion }, report: { label: "결과 전달", Icon: Reply }, schedule: { label: "예약", Icon: CalendarClock },
} as const;
const CALL_STATES: Partial<Record<ChatRoomCallState, string>> = { waiting: "차례를 기다리는 중", cancelled: "보내지 않음", failed: "끝내지 못함" };

/** 봇이 봇에게 건 말(맡긴 일, 질문·검토 요청)과 예약이 시킨 말. 사용자의 말과 구분해 보인다. 돌려준 결과는 답과 중복되므로 한 줄로만 남긴다. */
function CallLine({ message, agenda, children }: { message: ChatRoomMessage; agenda?: number; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const call = message.call;
  if (!call) return null;
  const { label, Icon } = CALL_KINDS[call.kind];
  const to = message.to?.map((bot) => bot.name).join(", ") || "봇";
  const from = call.kind === "schedule" ? `예약 「${call.title || "이름 없음"}」` : message.from?.name ?? "봇";
  const state = CALL_STATES[call.state];
  if (call.kind === "report") return <div className="msgr-notice" data-message-id={message.id} data-kind="report" data-state={call.state} role="note">
    <div className="chat-switch"><span className="chat-switch-body"><Icon aria-hidden="true" /><b>{from}</b><span>의 결과를 {to}에게 전달</span>{state && <small>{state}</small>}</span></div>
  </div>;
  return <article className="msgr-call" data-message-id={message.id} data-kind={call.kind} data-state={call.state} aria-label={`${from} → ${to}: ${label}`}>
    <button type="button" className="msgr-call-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="msgr-call-icon" aria-hidden="true"><Icon /></span>
      <b>{from}</b><ArrowRight aria-hidden="true" className="msgr-call-arrow" /><b>{to}</b>
      <span className="msgr-tag" data-kind={call.kind}>{label}</span>
      {agenda !== undefined && <span className="msgr-tag">주제 #{agenda}</span>}
      {state && <span className="msgr-tag" data-tone={call.state === "waiting" ? "wait" : "warn"}>{call.state === "waiting" && <Hourglass aria-hidden="true" />}{state}</span>}
      <time className="chat-msg-time" dateTime={new Date(message.createdAt).toISOString()}>{timeOf(message.createdAt)}</time>
      <ChevronDown className="chat-activity-caret" aria-hidden="true" />
    </button>
    {open && <>
      <p className="msgr-call-text">{message.text}</p>
      {children}
      {call.error && (call.state === "failed" || call.state === "cancelled") && <p className="msgr-call-error">{call.error}</p>}
    </>}
  </article>;
}

/** 방의 봇 답을 채팅의 답과 같은 꼴로 바꾼다. 물음과 멈추기는 그 봇의 이 방 실행 채팅(chatId)으로 간다. */
const replyOf = (message: ChatRoomMessage): ChatMessage => ({
  id: message.id, threadId: message.chatId ?? "", seq: message.seq, role: "assistant", state: message.state ?? "failed", text: message.text, attachments: message.attachments,
  activity: message.activity ?? null, error: message.error ?? null, createdAt: message.createdAt, updatedAt: message.updatedAt,
  ...(message.turnId ? { turnId: message.turnId } : {}), engine: message.engine ?? null, observedModel: message.observedModel ?? null, botId: message.botId ?? null, botName: message.botName ?? null,
});

function RoomStage({ room, detail, topic, agenda, failed }: { topic?: ChatRoomAgenda; room: ChatRoom; detail: ChatRoomDetail | undefined; agenda: ChatRoomAgenda | null; failed: boolean }) {
  const messages = useMemo(() => {
    const all = detail?.messages ?? [];
    return topic ? all.filter((message) => message.agendaId === topic.id) : all;
  }, [detail?.messages, topic]);
  const timeline = useMemo(() => roomTimeline(messages), [messages]);
  const { agents, current } = useMemo(() => roomAgents(messages), [messages]);
  const agentBar = <RoomAgentBar key={topic?.id ?? room.id} agents={current} />;
  const agendas = detail?.agendas ?? [];
  const numbers = useMemo(() => new Map(agendas.map((agenda) => [agenda.id, agenda.number])), [agendas]);
  const engines = useMemo(() => new Map(room.bots.map((bot) => [bot.botId, bot.engine])), [room.bots]);
  const hostId = room.hostBotId;
  const latestPoll = detail?.messages.findLast((line) => line.notice?.kind === "poll" && !line.notice.cancelled && !line.notice.answer);
  const replies = messages.filter((message) => message.role === "bot");
  const live = replies.filter((message) => message.state === "working");
  const last = replies[replies.length - 1];
  const asked = messages.findLast((message) => message.role === "user")?.id;
  const pieces = useMemo(() => roomPieces(timeline), [timeline]);
  const recent = useRecent(pieces, `${room.id}:${topic?.id ?? ""}`, asked), start = timeline.findIndex((line) => line.key === recent.row);
  const view = useChatStage({
    recent, asked,
    // 바뀐 것을 한 값으로: 말 수, 답하는 중인 답들과 마지막 답의 상태·길이·진행 과정.
    signature: `${topic?.id}:${messages.length}:${[...live, ...(last && !live.includes(last) ? [last] : [])].map((item) => `${item.id}.${item.state}.${item.text.length}.${item.activity?.tools ?? 0}.${item.activity?.notes.length ?? 0}.${item.activity?.steps?.length ?? 0}.${item.activity?.asks?.length ?? 0}`).join("|")}`,
    mark: `${replies.filter((message) => message.state !== "working").length}:${live.reduce((sum, item) => sum + (item.activity?.asks?.length ?? 0), 0)}`,
  });
  // 말마다, 바로 앞의 말과 안건이 다르면 어느 안건의 말인지 보인다(안건을 여럿 열어 번갈아 말할 때).
  let before: string | null | undefined;

  return <div className="chat-stage msgr-stage" ref={view.stage}>
    <div className="chat-scroll" ref={view.scroller} onScroll={view.onScroll} onFocus={view.onFocus} tabIndex={-1}>
      <div className="chat-column" role="log" aria-label="대화 내용" aria-live="polite">
        {recent.more && <EarlierLine />}
        {!detail ? <div className="chat-empty chat-empty-inline"><span>불러오는 중…</span></div>
          : topic && !messages.length ? <div className="chat-empty chat-empty-inline">이 주제에 아직 대화가 없습니다.</div>
          : !messages.length ? <div className="chat-welcome msgr-welcome">
            <RoomMark bots={room.bots} size={40} />
            <strong>{room.name}</strong>
            <span>첫 메시지는 대기 중인 봇들이 받습니다. <b>봇 이름</b>으로 말을 시작하면 그 봇과 이어집니다. 다시 함께 이야기하려면 <b>다들</b>로 시작하세요.</span>
            <ul className="chat-tips" aria-label="할 수 있는 일">
              <li><AtSign aria-hidden="true" />봇 지목하기</li>
              <li><Users aria-hidden="true" />여러 봇에게 한 번에</li>
              <li><CircleDot aria-hidden="true" />주제로 묶기</li>
              <li><Plus aria-hidden="true" />메모·파일 붙이기</li>
            </ul>
          </div>
          : timeline.map(({ message, steps, from, history, key, at }, index) => {
            if (message.role === "notice") {
              before = undefined;
              if (index < start) return null;
              if (message.notice?.kind === "poll" && message.agendaId) return <PollLine key={message.id} room={room} id={message.id} agendaId={message.agendaId} poll={message.notice} latest={message === latestPoll} />;
              return <NoticeLine key={message.id} message={message} />;
            }
            const agenda = message.agendaId !== before && before !== undefined && message.agendaId ? numbers.get(message.agendaId) : undefined;
            before = message.agendaId;
            if (index < start) return null;
            if (message.role === "call") {
              const agent = agents.get(message.id);
              return <CallLine key={message.id} message={message} agenda={agenda}>{agent && <RoomAgentLink agent={agent} />}</CallLine>;
            }
            if (message.role === "user") return <article key={message.id} className="chat-msg" data-message-id={message.id} data-role="user" aria-label="내가 보낸 말">
              <AttachmentChips items={message.attachments} />
              {message.text && <div className="chat-bubble-line"><UserBubble text={message.text} attachments={message.attachments} relayBotId={null} /></div>}
              <div className="chat-sent-meta msgr-sent-meta">
                {agenda !== undefined && <span className="msgr-sent-agenda">주제 #{agenda}</span>}
                {Boolean(message.to?.length) && <span className="msgr-sent-to" data-steered={message.steered || undefined}>{message.steered ? "하던 일에 더함 · " : ""}{message.to!.map((bot) => bot.name).join(", ")}에게</span>}
                <time className="chat-msg-time" dateTime={new Date(message.createdAt).toISOString()}>{timeOf(message.createdAt)}</time>
              </div>
            </article>;
            const pending = !history && message.state === "working";
            return <RoomReply key={key} steps={steps} from={from} historyAt={history ? at : undefined} message={replyOf(message)} name={message.botName ?? "봇"} unsure={message.pending?.state === "uncertain"} ownEngine={(message.botId && engines.get(message.botId)) || null}
              tag={<>{message.botId === hostId && <span className="msgr-tag" data-kind="host"><Crown aria-hidden="true" />매니저</span>}{agenda !== undefined && <span className="msgr-tag">주제 #{agenda}</span>}</>}
              actions={pending && message.chatId ? <button type="button" className="msgr-stop" data-tooltip="이 봇의 답을 멈춥니다. 지금까지 한 일은 남습니다." onClick={() => void useMessenger.getState().stop(message)}><Square aria-hidden="true" />멈추기</button> : undefined} />;
          })}
      </div>
    </div>
    <div className="chat-fade" aria-hidden="true"><i /><i /><i /></div>
    <ChatJump view={view} />
    <div className="chat-dock" ref={view.dock}>
      <RoomNotice />
      {topic?.state === "done" ? agentBar : <RoomComposer key={room.id} room={room} detail={detail} agenda={agenda} failed={failed}>{agentBar}</RoomComposer>}
    </div>
  </div>;
}

/** 캐럿 앞의 `@글자`. 봇을 지목하려고 적는 중이다. */
function mentionAt(text: string, caret: number | null): { start: number; query: string } | null {
  if (caret === null) return null;
  const found = /(?:^|\s)@([^\s@]{0,40})$/.exec(text.slice(0, caret));
  return found ? { start: caret - found[1]!.length - 1, query: found[1]! } : null;
}
/** 글에 적힌 `@봇 이름`의 자리. 긴 이름부터 찾아, 다른 이름을 품은 이름이 잘려 표시되지 않게 한다. */
function mentionMarks(text: string, bots: readonly ChatRoomBot[]): ChatMark[] {
  const marks: ChatMark[] = [];
  for (const bot of [...bots].sort((a, b) => b.name.length - a.name.length)) {
    const mark = `@${bot.name.trim()}`;
    if (mark.length < 2) continue;
    for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + mark.length)) {
      if (!marks.some((item) => at < item.end && at + mark.length > item.start)) marks.push({ start: at, end: at + mark.length, kind: "file" });
    }
  }
  return marks.sort((a, b) => a.start - b.start);
}

/** 보내기를 눌러도 초점을 입력 칸에 두어, 이어 말할 때 휴대폰 키보드가 내려갔다 올라오지 않게 한다. */
const keepKeyboard = (event: React.MouseEvent) => event.preventDefault();

function RoomComposer({ room, detail, agenda, failed, children }: { room: ChatRoom; detail: ChatRoomDetail | undefined; agenda: ChatRoomAgenda | null; failed: boolean; children: ReactNode }) {
  const key = draftKey(room.id);
  const [text, setText] = useState(() => drafts.get(key)?.text ?? "");
  const [chosen, setPicked] = useState<string[]>(() => drafts.get(key)?.to ?? []);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const editor = useRef<ChatEditorHandle>(null);
  const attachments = useComposer((state) => state.attached[key] ?? NONE);
  const uploading = useComposer((state) => state.uploading[key] ?? 0);
  const posting = useMessenger((state) => state.posting);
  const offline = useMessenger((state) => state.offline);
  const members = useMemo(() => room.bots.filter(canReceive), [room.bots]);
  const host = hostOf(room);
  const mentioned = useMemo(() => roomMentions(text, room.bots), [text, room.bots]);
  const previous = agenda && detail?.messages.findLast((line) => (line.role === "user" && line.agendaId === agenda.id)
    || line.notice?.kind === "space-changed" || line.notice?.kind === "host-changed")?.to;
  const group = /^(다들|모두|여러분|각자|전부|다같이|다 같이)(?:[\s,!?]|$)/.test(text.trimStart());
  const manager = /^매니저(?:님|봇| 봇)?(?:[\s,!?]|$)/.test(text.trimStart());
  const direct = chosen.length ? chosen : mentioned.length ? mentioned : manager && host ? [host.botId] : [];
  const follow = !direct.length && !group && previous?.length === 1 ? previous[0] : null;
  const floor = !direct.length && !follow;
  const targets = direct.length ? direct : follow ? [follow.botId] : members.filter((bot) => !bot.busy).map((bot) => bot.botId);
  const saved = drafts.get(key);
  const route = JSON.stringify([room.hostBotId, room.space?.id, targets]);
  const destination = JSON.stringify([agenda?.id, route]);
  const changed = saved && confirmed !== destination && (saved.stale || saved.agenda !== (agenda?.id ?? null)
    || (saved.text === text && saved.to === chosen && saved.route !== route));
  useEffect(() => {
    if (!text && !attachments.length) { drafts.delete(key); return; }
    if (!detail) return;
    drafts.set(key, { text, to: chosen, agenda: agenda?.id ?? null, route, stale: Boolean(changed) });
    if (confirmed) setConfirmed(null);
  }, [key, text, chosen, agenda?.id, route, changed, confirmed, attachments.length, detail]);
  const receivers = targets.map((id) => members.find((bot) => bot.botId === id)!).filter(Boolean);
  const blocked = !receivers.length;
  const working = room.state === "working";
  // 답하는 중인 봇에게는 말을 더한다. 그 답이 아직 말을 받을 준비가 되지 않았으면(막 시작했거나 말을 더 받지 못하는 에이전트) 기다린다.
  const busy = receivers.filter((bot) => bot.busy);
  const waiting = busy.some((bot) => {
    const reply = detail?.messages.findLast((message) => message.role === "bot" && message.botId === bot.botId && message.state === "working");
    return !reply?.activity?.open || (reply.pending != null && reply.pending.state !== "accepted");
  });
  const steering = busy.length > 0 && !waiting;
  const marks = useMemo(() => mentionMarks(text, members), [text, members]);
  const otherAgenda = busy.some((bot) => detail?.messages.findLast((m) => m.role === "bot" && m.botId === bot.botId && m.state === "working")?.agendaId !== agenda?.id);
  const problem = !chosen.length && !direct.length && (/^\s*@/.test(text) || manager) ? "부른 봇을 찾지 못했습니다. 받을 봇을 직접 골라 주세요."
    : !chosen.length && mentioned.length > 1 && !text.includes("@") ? "이름이 겹칩니다. 받을 봇을 직접 골라 주세요."
    : targets.length > MAX_ROOM_TARGETS ? `한 번에 ${MAX_ROOM_TARGETS}개 봇까지 보낼 수 있어요. 받을 봇을 골라 주세요.`
    : receivers.length !== targets.length ? "받을 수 없는 봇이 있어요. 지목을 해제하거나 다른 봇을 골라 주세요."
    : otherAgenda ? "다른 주제에 답하는 중입니다. 답이 끝난 뒤 보내 주세요."
    : changed ? "작성 중에 주제 또는 받을 봇이 바뀌었습니다." : null;
  const ready = Boolean(detail) && !failed && !problem && !posting && !offline && !blocked && !waiting && !uploading && (text.trim().length > 0 || attachments.length > 0);

  const typing = mentionAt(text, caret);
  const trigger = typing && typing.start !== dismissed ? typing : null;
  const options = useMemo(() => (trigger ? members.filter((bot) => bot.name.toLowerCase().includes(trigger.query.toLowerCase())) : []), [trigger?.query, trigger?.start, members]);
  useEffect(() => { setActive(0); }, [trigger?.query, trigger?.start]);
  useEffect(() => { if (dismissed !== null && typing?.start !== dismissed) setDismissed(null); }, [typing?.start, dismissed]);

  const focusArea = () => { if (!touchScreen) editor.current?.focus(); };
  useEffect(focusArea, []);
  function change(value: string) {
    setText(value);
  }
  function mention(bot: ChatRoomBot) {
    if (!trigger) return;
    const end = caret ?? text.length, insert = `@${bot.name} `;
    const next = text.slice(0, trigger.start) + insert + text.slice(end);
    editor.current?.rewrite({ text: next, caret: trigger.start + insert.length });
    setCaret(trigger.start + insert.length);
  }
  function onKey(event: globalThis.KeyboardEvent): boolean {
    if (!trigger || !options.length || event.isComposing) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setActive((index) => (index + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); return true; }
    if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); mention(options[active] ?? options[0]!); return true; }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDismissed(trigger.start); return true; }
    return false;
  }
  function toggle(item: ChatAttachment) { useComposer.getState().toggle(key, item); }
  function onFiles(data: DataTransfer): boolean {
    const files = uploadFilesOf(data);
    if (files.length) void useComposer.getState().upload(key, files);
    return files.length > 0;
  }
  async function submit(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (!ready) return;
    const sent = { text, attachments };
    const posted = await useMessenger.getState().send(room.id, { text: text.trim(), attachments, to: targets, ...(floor ? { floor: true } : {}), agenda: agenda ? { id: agenda.id } : { new: true } });
    if (posted) {
      useComposer.getState().settle(key, sent.text, sent.attachments);
      if (drafts.get(key)?.text === sent.text) drafts.delete(key);
      setConfirmed(null);
      setText((value) => (value === sent.text ? "" : value));
      setCaret(null);
      setPicked([]);
    }
    focusArea();
  }
  function stopAll() {
    for (const message of detail?.messages ?? []) if (message.role === "bot" && message.state === "working") void useMessenger.getState().stop(message);
  }
  const flip = (id: string) => setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : current.length >= MAX_ROOM_TARGETS ? current : [...current, id]));

  const label = blocked ? "받을 봇 선택" : floor && receivers.length > 1 ? `대기 봇 ${receivers.length}명`
    : receivers.length > 1 ? `${receivers[0]!.name} 외 ${receivers.length - 1}` : receivers[0]!.name;
  const placeholder = blocked ? "받을 봇을 골라 주세요" : waiting ? "답변을 기다리는 중…" : steering && !otherAgenda ? "하던 일에 말 더하기" : "방에 보낼 말";
  return <form className="chat-composer msgr-composer" onSubmit={(event) => void submit(event)}>
    <DraftAttachments items={attachments} pending={uploading} onRemove={toggle} draftKey={key} />
    {problem && <div role="alert" className="chat-notice"><TriangleAlert aria-hidden="true" /><span>{problem}</span>
      {changed && <button type="button" className="chat-route-scope" onClick={() => setConfirmed(destination)}>현재 대상으로 변경</button>}
    </div>}
    {room.hostIssue && <div className="chat-route chat-workdir-issue" role="alert">
      <p className="chat-route-warn"><TriangleAlert aria-hidden="true" /><span>{room.hostIssue} 지목한 봇에게는 보낼 수 있습니다.</span></p>
      <button type="button" className="chat-route-scope" onClick={() => useMessenger.getState().show({ mode: "settings", id: room.id })}>대화방 설정</button>
    </div>}
    {children}
    <div className="chat-input">
      {trigger && options.length > 0 && <div className="chat-complete msgr-mention material-menu" onMouseDown={(event) => event.preventDefault()}>
        <div className="chat-complete-head"><AtSign aria-hidden="true" /><strong>봇 지목</strong><span className="chat-complete-where">지목한 봇이 이 말을 받습니다</span></div>
        <div className="chat-complete-list" role="listbox" id="msgr-mention-list" aria-label="지목할 봇">
          {options.map((bot, index) => <div key={bot.botId} id={`msgr-mention-${bot.botId}`} className="chat-complete-row" role="option" aria-selected={index === active} data-active={index === active || undefined}
            onMouseEnter={() => setActive(index)} onClick={() => mention(bot)}>
            <BotProfile id={bot.botId} engine={bot.engine} size={26} />
            <span className="chat-complete-text"><span className="chat-complete-name">{bot.name}</span><span className="chat-complete-detail">{bot.description || NATIVE_BOT_ENGINE_LABELS[bot.engine]}</span></span>
            {bot.host ? <span className="chat-complete-tag">매니저</span> : bot.busy && <span className="chat-complete-tag">답하는 중</span>}
          </div>)}
        </div>
      </div>}
      <ChatEditor ref={editor} value={text} label="방에 보낼 말" placeholder={placeholder} marks={marks} maxLength={100_000} onChange={change} onCaret={setCaret} onKey={onKey} onSubmit={() => void submit()} onFiles={onFiles}
        attributes={trigger && options.length ? { "aria-autocomplete": "list", "aria-controls": "msgr-mention-list", "aria-expanded": "true", "aria-activedescendant": `msgr-mention-${(options[active] ?? options[0]!).botId}` } : undefined} />
      <div className="chat-tools">
        <AttachMenu attachments={attachments} onToggle={toggle} onUpload={(files) => useComposer.getState().upload(key, files)} />
        <Popover.Root open={choosing} onOpenChange={setChoosing}>
          <Popover.Trigger asChild><button type="button" className="chat-agent chat-bot-pick msgr-to" data-chosen={chosen.length > 0 || undefined} data-empty={blocked ? "" : undefined} aria-label={`이 말을 받을 봇: ${label}`} data-tooltip={receivers.map((bot) => bot.name).join(", ") || "이 말을 받을 봇"}>
            {receivers.length === 1 ? <BotProfile id={receivers[0]!.botId} engine={receivers[0]!.engine} size={17} /> : <Users aria-hidden="true" className="chat-bot-pick-icon" />}<span>{label}</span><ChevronDown aria-hidden="true" />
          </button></Popover.Trigger>
          <Popover.Portal>
            <Popover.Content {...sizable("room-bots")} className="chat-agent-menu chat-bot-menu material-menu" side="top" align="start" sideOffset={10} collisionPadding={12} aria-label="이 말을 받을 봇" onCloseAutoFocus={(event) => { event.preventDefault(); focusArea(); }}>
              <div className="chat-agent-title"><strong>이 말을 받을 봇</strong><span>최대 {MAX_ROOM_TARGETS}</span></div>
              <div className="chat-agent-list" role="group" aria-label="방의 봇">
                {room.bots.map((bot) => { const on = chosen.includes(bot.botId), usable = canReceive(bot);
                  return <button key={bot.botId} type="button" role="checkbox" className="chat-agent-row" aria-checked={on} aria-disabled={!usable || undefined} data-bot={bot.botId} onClick={() => { if (usable) flip(bot.botId); }}>
                    <BotProfile id={bot.botId} engine={bot.engine} size={26} />
                    <span className="chat-agent-text"><strong>{bot.name}{bot.host ? " · 매니저" : ""}</strong>
                      <small data-tone={usable ? undefined : "warn"}>{bot.missing ? "실행 위치를 확인할 수 없는 봇입니다." : bot.unplaced ? "스페이스 배치가 풀려 새 말을 받지 않습니다." : !bot.enabled ? "꺼 둔 봇입니다." : [targets.includes(bot.botId) ? "수신 예정" : null, bot.busy ? "답하는 중 · 말을 더합니다" : null, bot.description || NATIVE_BOT_ENGINE_LABELS[bot.engine]].filter(Boolean).join(" · ")}</small></span>
                    <Check className="chat-agent-check" aria-hidden="true" />
                  </button>; })}
              </div>
              <div className="chat-bot-foot"><span>이름으로 부르거나 ‘다들’로 시작하세요</span>{chosen.length > 0 && <button type="button" className="chat-bot-place" onClick={() => setPicked([])}>고른 것 풀기</button>}</div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        {agenda && <span className="msgr-composer-agenda" data-tooltip="이 주제에 이어 보냅니다">주제 #{agenda.number}</span>}
        <div className="chat-tools-end">
          {working && ready && steering && <button type="submit" className="chat-send" aria-label="말 더하기" onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
          {working && !problem && (!ready || steering)
            ? <button type="button" className="chat-send" data-kind="stop" aria-label="답하는 봇 모두 멈추기" onClick={stopAll}><Square aria-hidden="true" /></button>
            : <button type="submit" className="chat-send" aria-label="보내기" disabled={!ready} data-busy={posting || undefined} onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
        </div>
      </div>
    </div>
    <div className="chat-composer-foot">
      {room.space?.workDirName && <span className="chat-workdir" data-tooltip={`${room.space.name} 스페이스의 작업 디렉토리`}><FolderOpen aria-hidden="true" /><span>{room.space.workDirName}</span></span>}
    </div>
  </form>;
}

function RoomDialogs() {
  const dialog = useMessenger((state) => state.dialog);
  // 닫히는 동안에도 내용이 남아 있게 마지막 것을 들고 있는다.
  const last = useRef(dialog);
  if (dialog) last.current = dialog;
  const shown = dialog ?? last.current;
  const close = () => useMessenger.getState().show(null);
  return <Dialog.Root open={Boolean(dialog)} onOpenChange={(next) => { if (!next) close(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      {/* 위에 스페이스 창을 띄운 동안에는 그 창을 누른 것을 바깥을 누른 것으로 보지 않는다. */}
      <Dialog.Content {...sizable("room-form")} className="planner-dialog chat-space-dialog msgr-dialog msgr-room-dialog material-menu" aria-describedby={undefined} onPointerDownOutside={(event) => { if (useSpaces.getState().dialog) event.preventDefault(); }}
        onEscapeKeyDown={(event) => { if (useSpaces.getState().dialog) event.preventDefault(); }}>
        {shown && <RoomForm key={shown.mode === "settings" ? shown.id : "create"} target={shown} onClose={close} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

type Candidate = { botId: string; name: string; description: string; engine: NativeBotEngine; off: boolean };

/** 새 대화방과 대화방 설정. 스페이스를 고르면 그 스페이스에 배치된 봇 가운데에서, 미지정이면 이 PC의 봇 가운데에서 매니저와 참여 봇을 고른다. */
function RoomForm({ target, onClose }: { target: { mode: "create" } | { mode: "settings"; id: string }; onClose: () => void }) {
  const editing = target.mode === "settings";
  const room = useMessenger((state) => (target.mode === "settings" ? state.details[target.id]?.room ?? state.rooms.find((item) => item.id === target.id) : undefined));
  const spaces = useSpaces((state) => state.items);
  const spacesKnown = useSpaces((state) => state.supported);
  const owned = useNativeBots((state) => state.items);
  const pc = useChat((state) => state.pc);
  const [name, setName] = useState(room?.name ?? "");
  const [spaceId, setSpaceId] = useState<string | null>(room?.space?.id ?? null);
  const [hostId, setHostId] = useState<string | null>(room?.hostBotId ?? null);
  const [members, setMembers] = useState<string[]>(() => room?.bots.filter((bot) => !bot.host).map((bot) => bot.botId) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const remove = useRef<HTMLButtonElement>(null);
  useEffect(() => { void useSpaces.getState().refresh(); void useNativeBots.getState().refresh(); }, []);
  // 이 방의 예약. 스페이스를 바꾸면 새 위치에서 돌기 전에 다시 확인해야 하므로 무엇이 걸리는지 먼저 보인다.
  const [planned, setPlanned] = useState<BotScheduleView[]>([]);
  const roomId = room?.id;
  useEffect(() => { if (roomId) void roomSchedules(roomId).then(setPlanned).catch(() => undefined); }, [roomId]);

  // 「새 스페이스」로 만든 스페이스가 생기면 그것을 고른다.
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!known.current) return;
    const made = spaces.find((space) => !known.current!.has(space.id));
    if (made) { known.current = null; setSpaceId(made.id); }
  }, [spaces]);

  const space = spaceId ? spaces.find((item) => item.id === spaceId) ?? null : null;
  // 방에 지정된 스페이스가 목록에 아직 없을 수 있다(막 연 창). 그때는 방이 아는 이름으로 보인다.
  const spaceName = space?.name ?? (spaceId && room?.space?.id === spaceId ? room.space.name : null);
  const candidates: Candidate[] = useMemo(() => (spaceId
    ? (space?.bots ?? []).filter((bot) => !bot.missing).map((bot) => ({ botId: bot.botId, name: bot.name, description: bot.description, engine: bot.engine, off: !bot.enabled }))
    : owned.map((bot) => ({ botId: bot.id, name: bot.name, description: [bot.peer?.name, bot.description].filter(Boolean).join(" · "), engine: bot.engine, off: !bot.enabled }))), [spaceId, space, owned]);
  const usable = (id: string) => candidates.some((bot) => bot.botId === id);
  // 스페이스를 바꾸면 새 스페이스에 없는 봇은 빠진다. 무엇이 빠지는지 먼저 보인다.
  const dropped = room && spaceId !== (room.space?.id ?? null) && (spaceId === null || space) ? room.bots.filter((bot) => !usable(bot.botId)) : [];
  const manager = candidates.find((bot) => bot.botId === hostId);
  const host = manager?.botId ?? null;
  const joined = members.filter((id) => id !== host && usable(id));
  const full = joined.length + 1 >= MAX_ROOM_BOTS;
  const folder = space ? workDirText(space) : null;
  const moving = Boolean(room && (spaceId !== (room.space?.id ?? null)));
  const pickSpace = (value: string) => { setSpaceId(value === NO_SPACE ? null : value); setError(null); };
  const flip = (id: string) => setMembers((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  async function save() {
    const title = name.trim();
    if (!title || !host || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!editing) {
        await useMessenger.getState().create({ id: `room_${crypto.randomUUID()}`, name: title, spaceId, hostBotId: host, bots: joined });
        onClose();
        return;
      }
      if (!room) { onClose(); return; }
      const before = room.bots.filter((bot) => !bot.host).map((bot) => bot.botId);
      const sameBots = before.length === joined.length && before.every((id) => joined.includes(id));
      const patch = { ...(title !== room.name ? { name: title } : {}), ...(moving ? { spaceId } : {}), ...(host !== room.hostBotId || moving ? { hostBotId: host } : {}), ...(!sameBots || moving || host !== room.hostBotId ? { bots: joined } : {}) };
      if (Object.keys(patch).length) await useMessenger.getState().update(room.id, { ...patch, expectedVersion: room.version });
      onClose();
    } catch (reason) {
      if (reason instanceof ChatError && (reason.code === "STALE_ROOM" || reason.code === "ROOM_BOTS_UNPLACED")) { void useSpaces.getState().refresh(); if (room) void useMessenger.getState().load(room.id); }
      setError(textOf(reason));
    } finally { setBusy(false); }
  }

  return <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="planner-dialog-head">
      <span className="chat-space-mark" aria-hidden="true"><MessagesSquare /></span>
      <Dialog.Title className="properties-title">{editing ? "대화방 설정" : "새 대화방"}</Dialog.Title>
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    <div className="chat-space-form msgr-form planner-prop-card">
      <label className="cal-form-label" htmlFor="msgr-room-name">대화방 이름</label>
      <input id="msgr-room-name" className="chat-space-input" value={name} autoFocus={!editing} maxLength={MAX_ROOM_NAME} placeholder="예: 결제 기능 검토" required onChange={(event) => setName(event.target.value)} />

      <span className="cal-form-label" id="msgr-room-space-label">스페이스</span>
      <div className="msgr-field">
        <div className="msgr-field-line">
          <Select value={spaceId ?? NO_SPACE} onValueChange={(value) => { if (value) pickSpace(value as string); }}>
            <SelectTrigger className="msgr-select" aria-labelledby="msgr-room-space-label"><SelectValue>{spaceId ? spaceName ?? "지워진 스페이스" : "미지정"}</SelectValue></SelectTrigger>
            <SelectContent position="popper" sideOffset={6} className="planner-select-content">
              <SelectItem value={NO_SPACE}>미지정</SelectItem>
              {spaces.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {spacesKnown !== false && <Button type="button" size="sm" variant="outline" onClick={() => { known.current = new Set(spaces.map((item) => item.id)); useSpaces.getState().show({ mode: "create", stay: true }); }}><Plus aria-hidden="true" />새 스페이스</Button>}
        </div>
        {moving && <p className="chat-space-hint">스페이스를 바꾸면 앞의 대화와 결과는 방에 남고, 다음 말부터 봇마다 새 세션으로 시작합니다. 답하는 봇이 있으면 끝난 뒤에 바꿀 수 있습니다.</p>}
        {moving && planned.length > 0 && <p className="chat-space-warn" role="status"><TriangleAlert aria-hidden="true" /><span>이 방의 예약 {planned.length}개({planned.slice(0, 3).map((item) => item.title).join(", ")}{planned.length > 3 ? " 외" : ""})는 새 위치를 확인하기 전에는 돌지 않습니다. 저장한 뒤 대화방 예약에서 확인해 주세요.</span></p>}
      </div>

      <span className="cal-form-label">작업 디렉토리</span>
      <div className="msgr-field">
        <p className="msgr-workdir" data-tone={space?.workDirIssue ? "warn" : undefined}>
          {space ? <><FolderOpen aria-hidden="true" /><span>{folder ? `${space.name} / ${space.workDirName ?? folder}` : `${space.name} · 폴더 미지정 (봇마다의 기본 위치)`}</span>
            <button type="button" className="msgr-inline" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}>스페이스 설정</button></>
            : <span>스페이스를 지정하지 않으면 봇마다 제 기본 작업 환경에서 일합니다.</span>}
        </p>
        {space?.workDirIssue && <p className="chat-space-warn" role="status"><TriangleAlert aria-hidden="true" /><span>{space.workDirIssue.message}</span></p>}
        {editing && space?.workDir && pc && room?.deviceId === pc.id && <p className="chat-space-hint">실행 PC: {pc.name}</p>}
      </div>

      <span className="cal-form-label" id="msgr-room-host-label">매니저</span>
      <div className="msgr-field">
        {candidates.length ? <Select value={host ?? ""} onValueChange={(value) => { if (value) { setHostId(value as string); setError(null); } }}>
          <SelectTrigger className="msgr-select" aria-labelledby="msgr-room-host-label"><SelectValue>{manager ? <><BotProfile id={manager.botId} engine={manager.engine} size={18} />{manager.name}</> : "매니저를 골라 주세요"}</SelectValue></SelectTrigger>
          <SelectContent position="popper" sideOffset={6} className="planner-select-content">
            {candidates.map((bot) => <SelectItem key={bot.botId} value={bot.botId}><BotProfile id={bot.botId} engine={bot.engine} size={18} />{bot.name}{bot.off ? " · 꺼 둔 봇" : ""}</SelectItem>)}
          </SelectContent>
        </Select> : <div className="msgr-nobots">
          <span>{space ? "이 스페이스에 배치된 봇이 없습니다. 봇을 배치하면 매니저와 참여 봇으로 고를 수 있습니다." : spaceId ? "스페이스를 확인하는 중…" : "Relay 봇이 없습니다. Bots에서 봇을 먼저 만들어 주세요."}</span>
          {space ? <Button type="button" size="xs" onClick={() => useSpaces.getState().show({ mode: "bots", id: space.id })}><Users aria-hidden="true" />봇 배치</Button>
            : !spaceId && <Button type="button" size="xs" onClick={() => { onClose(); void openApp("bots"); }}>Bots 열기</Button>}
        </div>}
        <p className="chat-space-hint">매니저는 논의가 길어질 때 의견을 정리하고 필요한 결정을 묻습니다.</p>
      </div>

      <span className="cal-form-label">참여 봇<small>선택</small></span>
      <div className="msgr-field">
        {candidates.filter((bot) => bot.botId !== host).length ? <ul className="msgr-picks" aria-label="참여 봇">
          {candidates.filter((bot) => bot.botId !== host).map((bot) => { const on = joined.includes(bot.botId);
            return <li key={bot.botId}><button type="button" role="checkbox" aria-checked={on} className="msgr-pick" data-bot={bot.botId} disabled={busy || (!on && full)} data-tooltip={bot.description || NATIVE_BOT_ENGINE_LABELS[bot.engine]} onClick={() => flip(bot.botId)}>
              <span className="chat-space-check" aria-hidden="true">{on && <Check />}</span><BotProfile id={bot.botId} engine={bot.engine} size={18} /><span>{bot.name}</span>{bot.off && <small>꺼짐</small>}
            </button></li>; })}
        </ul> : <p className="chat-space-hint">{candidates.length ? "고를 수 있는 다른 봇이 없습니다." : "매니저로 고를 봇부터 준비해 주세요."}</p>}
        {space && candidates.length > 0 && <p className="chat-space-hint">「{space.name}」에 배치된 봇만 고를 수 있습니다. <button type="button" className="msgr-inline" onClick={() => useSpaces.getState().show({ mode: "bots", id: space.id })}>봇 배치</button></p>}
        {dropped.length > 0 && <p className="chat-space-warn" role="status"><TriangleAlert aria-hidden="true" /><span>{spaceName ? `「${spaceName}」에 배치되지 않아` : "지금 고를 수 없어"} 방에서 빠지는 봇: {dropped.map((bot) => bot.name).join(", ")}</span></p>}
      </div>
      {error && <p className="chat-space-warn chat-space-error msgr-form-error" role="alert"><TriangleAlert aria-hidden="true" /><span>{error}</span></p>}
    </div>
    <div className="planner-dialog-foot">
      {editing && room && <Button ref={remove} type="button" size="sm" variant="ghost" className="planner-danger" disabled={busy} onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" />대화방 지우기</Button>}
      <span className="planner-dialog-spacer" />
      <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
      <Button type="submit" size="sm" disabled={busy || !name.trim() || !host}>{editing ? "저장" : "대화방 만들기"}</Button>
    </div>
    {room && <ConfirmDialog open={confirming} title="이 대화방을 지울까요?" confirmLabel="지우기"
      description={<>「{room.name}」{planned.length ? `의 대화와 주제, 이 방의 예약 ${planned.length}개를` : "의 대화와 주제를"} Relay에서 지웁니다. 되돌릴 수 없습니다. 봇과 봇의 기억, 스페이스, 작업 디렉토리의 파일은 그대로 둡니다.</>}
      onConfirm={() => { void useMessenger.getState().remove(room.id).then((done) => { if (done) { void dropRoomSchedules(room.id); onClose(); } }); }} onClose={() => setConfirming(false)} onCloseFocus={() => remove.current?.focus()} />}
  </form>;
}
