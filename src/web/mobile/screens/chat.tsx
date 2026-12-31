import { useMemo, useState } from "react";
import { Dialog, Tabs } from "radix-ui";
import { CalendarDays, ExternalLink, FolderInput, ListTodo, MessagesSquare, Monitor, Pencil, Pin, Plus, RefreshCw, Search, Settings2, SquarePen, Trash2, Users, X } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, type ChatSpace } from "@relay/core";
import { canMove, workDirText } from "../../components/apps/chat-spaces";
import { threadsOf, useSpaces } from "../../lib/chat-spaces";
import { workState } from "../../lib/chat-status";
import { agoOf, BotMark, openBotSettings, ThreadMark, useBotDialog, useBotTrouble, useListedBots, WorkBadges } from "../../components/apps/chat-bots";
import { SpaceAvatar } from "../../components/apps/space-avatar";
import { ATTACHMENT_ICONS, ATTACHMENT_LABELS, attachmentKey, openAttachment } from "../../components/apps/chat-attach";
import { ChatChangesRow } from "../../components/apps/git-links";
import { ConfirmDialog } from "../../components/desktop/confirm-dialog";
import { Button } from "../../components/ui/button";
import { openApp } from "../../lib/app-intent";
import { browserMode } from "../../lib/browser-mode";
import { groupThreads, useChat, type ChatBot, type ChatMessage, type ChatThread } from "../../lib/chat";
import { openEvent } from "../../lib/calendar-view";
import { withParticle } from "../../lib/format";
import { eventLabel, openTask, TASK_STATUS_LABELS, taskLabel, usePlanner } from "../../lib/planner";
import { canConfigureBots, NATIVE_ADAPTER, nativeBotId, useNativeBots } from "../../lib/native-bots";
import { linkedPlans } from "../bridge/linked-plans";
import { closePanel } from "../nav";
import { InfoFacts, InfoHead, InfoList, InfoRow, InfoSection } from "../panel";
import { Heading, PanelSlot } from "../slots";
import { eventWhen } from "./calendar";

/* 모바일 채팅. 대화와 입력부는 데스크톱 채팅 창과 공유하고, 여기서는 양쪽 패널과 새 대화 선택을 맡는다. */

const useBots = () => {
  const { listed, owned, engines } = useListedBots();
  const offline = useChat((state) => state.offline);
  const canMake = useNativeBots((state) => canConfigureBots && state.available === true && !offline);
  return { listed, canMake, broken: useBotTrouble(owned, engines) };
};
const makeBot = () => useBotDialog.getState().open({ mode: "create" });
/** 바로 말을 걸 수 있는 봇. */
const ready = (bot: ChatBot) => bot.status !== "paused" && bot.status !== "offline";

const botKey = (bot: ChatBot) => `${bot.adapterId}:${bot.id}`;

function BotLabel({ bot, missing }: { bot: ChatBot; missing?: boolean }) {
  const relayBot = bot.adapterId === NATIVE_ADAPTER && !missing;
  const state = missing ? "목록에 없는 봇" : bot.status === "paused" ? (relayBot ? "꺼짐" : "일시 중지") : relayBot && bot.status === "offline" ? "쓸 수 없음" : bot.agent ?? "봇";
  return <><BotMark id={bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null} agent={bot.agent} size={26} /><span>{bot.name}<small>{state}{bot.deviceName && ` · ${bot.deviceName}`}</small></span></>;
}

/** 봇 한 줄: 누르면 새 대화, 톱니는 봇 설정. */
function BotRow({ bot, missing }: { bot: ChatBot; missing?: boolean }) {
  return <li className="m-bot" data-status={bot.status}>
    <button type="button" className="m-row" disabled={missing} aria-label={`${withParticle(bot.name, "과", "와")} 새 채팅`} onClick={() => useChat.getState().draft(bot)}>
      <BotLabel bot={bot} missing={missing} />{!missing && <SquarePen className="m-row-go" aria-hidden="true" />}
    </button>
    {!missing && bot.adapterId === NATIVE_ADAPTER && canConfigureBots && <button type="button" className="m-icon" aria-label={`${bot.name} 설정`} data-tooltip="봇 설정" onClick={() => openBotSettings(bot.id)}><Settings2 aria-hidden="true" /></button>}
  </li>;
}

function SpaceLabel({ space, threads }: { space: ChatSpace; threads?: readonly ChatThread[] }) {
  const placed = space.bots.filter((bot) => !bot.missing).map((bot) => bot.name);
  return <><SpaceAvatar space={space} size={26} /><span>{space.name}<small>{threads && <WorkBadges threads={threads} />}{[space.workDirIssue ? "폴더 확인 필요" : space.workDirName, placed.length ? placed.join(" · ") : "배치된 봇 없음"].filter(Boolean).join(" · ")}</small></span></>;
}

/** 스페이스 한 줄: 누르면 그 스페이스에서 새 대화, 톱니는 스페이스 설정. */
function SpaceRow({ space }: { space: ChatSpace }) {
  const all = useChat((state) => state.threads), threads = useMemo(() => threadsOf(all, space.id), [all, space.id]);
  return <li className="m-bot" data-space={space.id} data-working={threads.some((thread) => workState(thread) === "working") || undefined}>
    <button type="button" className="m-row" aria-label={`${space.name} 스페이스에서 새 채팅`} onClick={() => useChat.getState().openSpace(space.id)}>
      <SpaceLabel space={space} threads={threads} /><SquarePen className="m-row-go" aria-hidden="true" />
    </button>
    <button type="button" className="m-icon" aria-label={`${space.name} 스페이스 설정`} data-tooltip="스페이스 설정" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}><Settings2 aria-hidden="true" /></button>
  </li>;
}

function SpacesEmpty() {
  const supported = useSpaces((state) => state.supported);
  return <p className="m-info-empty">{supported === null ? "스페이스를 불러오는 중입니다." : supported ? "아직 스페이스가 없습니다." : "이 저장소에서는 스페이스를 사용할 수 없습니다."}</p>;
}

/** 선택은 창 안에만 둔다. 확정할 때도 현재 목록에 남은 대상만 연다. */
function NewChatPicker({ initial, spaces, bots, loading }: { initial: string; spaces: ChatSpace[]; bots: ChatBot[]; loading: boolean }) {
  const [tab, setTab] = useState(initial);
  const [picked, setPicked] = useState("");
  const space = tab === "spaces" && spaces.find((item) => item.id === picked);
  const bot = tab === "bots" && bots.find((item) => botKey(item) === picked && ready(item));
  function start() {
    if (space) useChat.getState().openSpace(space.id);
    else if (bot) useChat.getState().draft(bot);
  }
  return <Tabs.Root className="m-list" value={tab} onValueChange={(next) => { setTab(next); setPicked(""); }}>
    <Tabs.List className="m-switch m-chat-tabs" aria-label="새 대화 대상">
      <Tabs.Trigger value="spaces">스페이스</Tabs.Trigger>
      <Tabs.Trigger value="bots">봇</Tabs.Trigger>
    </Tabs.List>
    <Tabs.Content value="spaces" className="m-sheet-scroll">
      {spaces.length ? <ul className="m-rows" aria-label="스페이스">{spaces.map((item) => <li className="m-bot" key={item.id}>
        <label className="m-row"><SpaceLabel space={item} /><input type="radio" name="chat-target" checked={picked === item.id} onChange={() => setPicked(item.id)} /></label>
      </li>)}</ul> : <SpacesEmpty />}
    </Tabs.Content>
    <Tabs.Content value="bots" className="m-sheet-scroll">
      {bots.length ? <ul className="m-rows" aria-label="봇">{bots.map((item) => <li className="m-bot" data-status={item.status} key={botKey(item)}>
        <label className="m-row"><BotLabel bot={item} /><input type="radio" name="chat-target" disabled={!ready(item)} checked={picked === botKey(item)} onChange={() => setPicked(botKey(item))} /></label>
      </li>)}</ul> : <p className="m-info-empty">{loading ? "봇을 찾는 중입니다." : "대화할 봇이 없습니다."}</p>}
    </Tabs.Content>
    <div className="m-sheet-foot"><Dialog.Close asChild>
      <button type="button" className="m-primary" disabled={!space && !bot} onClick={start}>새 대화</button>
    </Dialog.Close></div>
  </Tabs.Root>;
}

/** 왼쪽: 최근 대화, 스페이스, 봇 목록. */
export function ChatList() {
  const threads = useChat((state) => state.threads);
  const view = useChat((state) => state.view);
  const status = useChat((state) => state.status);
  const botsLoaded = useChat((state) => state.botsLoaded);
  const pc = useChat((state) => state.pc);
  const { listed, canMake, broken } = useBots();
  const [tab, setTab] = useState("recent");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const search = tab === "recent" ? "대화 검색" : tab === "spaces" ? "스페이스 검색" : "봇 검색";
  const needle = query.trim().toLowerCase();
  const loading = !botsLoaded || status === "loading";
  const agents = useMemo(() => new Map(listed.map((bot) => [bot.id, bot.agent])), [listed]);
  const supported = useSpaces((state) => state.supported);
  const spaces = useSpaces((state) => state.items);
  const spaceNames = useMemo(() => new Map(spaces.map((space) => [space.id, space.name])), [spaces]);
  const groups = useMemo(() => groupThreads(listed, threads, botsLoaded), [listed, threads, botsLoaded]);
  const ordered = useMemo(() => [...threads].sort((a, b) => b.lastMessageAt - a.lastMessageAt), [threads]);
  const recent = tab !== "recent" ? [] : needle ? ordered.filter((thread) => `${thread.title}\n${thread.targetName}\n${thread.preview}`.toLowerCase().includes(needle)) : ordered;
  const visibleSpaces = tab !== "spaces" ? [] : needle ? spaces.filter((space) => space.name.toLowerCase().includes(needle)) : spaces;
  const visibleBots = tab !== "bots" ? [] : needle ? groups.filter(({ bot }) => bot.name.toLowerCase().includes(needle)) : groups;

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useChat.getState().refreshBots(true), useChat.getState().refresh(), useNativeBots.getState().refresh()]); } finally { setRefreshing(false); }
  }

  return <Tabs.Root value={tab} onValueChange={(next) => { setTab(next); setQuery(""); }} asChild><nav className="m-list" aria-label="채팅 목록">
    <div className="m-find m-chat-tools">
      <Tabs.List className="m-chat-nav" aria-label="채팅 보기">
        <Tabs.Trigger value="recent">최근 대화</Tabs.Trigger>
        <Tabs.Trigger value="spaces">스페이스</Tabs.Trigger>
        <Tabs.Trigger value="bots">봇 목록</Tabs.Trigger>
      </Tabs.List>
      <Dialog.Root>
        <Dialog.Trigger asChild><button type="button" className="m-add" aria-label="새 대화"><SquarePen aria-hidden="true" /></button></Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="confirm-overlay" />
          <Dialog.Content className="m-sheet m-chat-new" aria-describedby={undefined}>
            <div className="m-sheet-head"><div><Dialog.Title>새 대화</Dialog.Title></div>
              <Dialog.Close asChild><button type="button" className="m-close" aria-label="새 대화 닫기"><X aria-hidden="true" /></button></Dialog.Close></div>
            <NewChatPicker initial={tab === "recent" ? (spaces.length ? "spaces" : "bots") : tab} spaces={spaces} bots={listed} loading={loading} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
    <div className="m-find">
      <label className="m-search"><input type="search" value={query} placeholder={search} aria-label={search} onChange={(event) => setQuery(event.target.value)} />
        {query ? <button type="button" aria-label="검색어 지우기" onClick={() => setQuery("")}><X aria-hidden="true" /></button> : <Search aria-hidden="true" />}</label>
    </div>
    <Tabs.Content value="recent" className="m-list-scroll">
      {recent.length ? <ul className="m-rows m-threads" aria-label="최근 대화">{recent.map((thread) => {
        const picked = view.kind === "thread" && view.id === thread.id;
        return <li key={thread.id}><button type="button" className="m-row" aria-current={picked ? "true" : undefined} data-state={thread.state} onClick={() => { if (picked) closePanel(); else void useChat.getState().select(thread.id); }}>
          <BotMark id={thread.adapterId === NATIVE_ADAPTER ? nativeBotId(thread.targetId) : null} agent={thread.agent ?? agents.get(thread.targetId)} size={26} /><span>{thread.title}<small>{[thread.spaceId ? spaceNames.get(thread.spaceId) : null, thread.targetName, agoOf(thread.lastMessageAt)].filter(Boolean).join(" · ")}</small></span>
          <ThreadMark thread={thread} />
        </button></li>;
      })}</ul> : <p className="m-info-empty">{needle ? "찾는 대화가 없습니다." : status === "loading" ? "대화를 불러오는 중입니다." : "아직 나눈 대화가 없습니다. 오른쪽 위의 새 대화 버튼을 눌러 시작하세요."}</p>}
    </Tabs.Content>
    <Tabs.Content value="spaces" className="m-list-scroll">
      {supported && <div className="m-info-label"><h3>스페이스</h3>
        <button type="button" className="m-icon" aria-label="새 스페이스" onClick={() => useSpaces.getState().show({ mode: "create" })}><Plus aria-hidden="true" /></button></div>}
      {visibleSpaces.length ? <ul className="m-rows" aria-label="스페이스">{visibleSpaces.map((space) => <SpaceRow key={space.id} space={space} />)}</ul>
        : needle ? <p className="m-info-empty">찾는 스페이스가 없습니다.</p> : <SpacesEmpty />}
    </Tabs.Content>
    <Tabs.Content value="bots" className="m-list-scroll">
      <div className="m-info-label"><h3>봇</h3>
        <button type="button" className="m-icon" aria-label="봇 목록 새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
        {canMake && <button type="button" className="m-icon" aria-label="봇 만들기" onClick={makeBot}><Plus aria-hidden="true" /></button>}</div>
      {visibleBots.length ? <ul className="m-rows" aria-label="봇">{visibleBots.map((group) => <BotRow key={botKey(group.bot)} bot={group.bot} missing={group.missing} />)}</ul>
        : needle ? <p className="m-info-empty">찾는 봇이 없습니다.</p> : <BotsEmpty loading={loading} canMake={canMake} pc={pc?.name} />}
      {pc && status === "ready" && <p className="m-info-empty m-pc"><Monitor aria-hidden="true" />{pc.name}의 봇</p>}
      {(status === "offline" || status === "away" || broken.length > 0) && <p className="m-info-empty" role="status">{status === "offline" ? "서버 연결을 기다리고 있습니다." : status === "away" ? "PC 연결을 기다리고 있습니다." : broken[0]}</p>}
    </Tabs.Content>
  </nav></Tabs.Root>;
}

function BotsEmpty({ loading, canMake, pc }: { loading: boolean; canMake: boolean; pc?: string }) {
  if (loading) return <p className="m-info-empty">봇을 찾는 중입니다.</p>;
  if (canMake) return <div className="m-info-empty"><p>Relay 봇을 만들면 다른 앱 없이 바로 채팅할 수 있습니다. Orca의 봇과 Webhook 봇도 여기에 나옵니다.</p><Button type="button" size="sm" onClick={makeBot}><Plus aria-hidden="true" />봇 만들기</Button></div>;
  if (browserMode) return <p className="m-info-empty">{pc ? `「${pc}」` : "PC"}와 연결되면 여기서 봇을 만들고 설정할 수 있습니다.</p>;
  return <div className="m-info-empty"><p>Orca에서 봇을 만들거나, 블루프린트의 봇 목록에서 Webhook 봇을 등록하면 여기에 나옵니다.</p><Button type="button" variant="outline" size="sm" onClick={() => openApp("blueprint")}>블루프린트 열기</Button></div>;
}

/** 아직 고른 대화가 없을 때의 본문. 봇을 바로 고를 수 있다. */
export function ChatStart() {
  const { listed, canMake } = useBots();
  const status = useChat((state) => state.status);
  const botsLoaded = useChat((state) => state.botsLoaded);
  return <div className="m-start">
    <span className="m-start-mark" aria-hidden="true"><MessagesSquare /></span>
    <h2>무엇을 맡길까요?</h2>
    <p>{listed.length ? "봇을 고르면 대화가 시작됩니다. 지난 대화는 왼쪽 메뉴에 있습니다." : "대화할 봇이 필요합니다."}</p>
    {listed.length ? <ul className="m-rows m-card" aria-label="대화할 봇">{listed.map((bot) => <BotRow key={botKey(bot)} bot={bot} />)}</ul> : <BotsEmpty loading={!botsLoaded || status === "loading"} canMake={canMake} />}
  </div>;
}

/** 상단 제목과 오른쪽의 대화 정보: 연결된 항목, 고정한 말, 대화 관리. */
export function ChatInfo({ thread, bot, messages, space }: { thread?: ChatThread; bot: Pick<ChatBot, "name" | "agent" | "adapterId" | "id">; messages: ChatMessage[]; /** 이 대화가 속한 스페이스. */ space?: ChatSpace }) {
  const movable = useSpaces((state) => canMove(thread, state.supported));
  const known = useNativeBots((state) => (canConfigureBots && bot.adapterId === NATIVE_ADAPTER ? state.items.find((item) => item.id === nativeBotId(bot.id)) : undefined));
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [confirming, setConfirming] = useState(false);
  const name = thread?.title ?? "새 대화";
  // 실제로 붙인 것만 보인다. 같은 것을 여러 번 붙였으면 한 번만, 최근에 붙인 것부터다.
  const linked = useMemo(() => {
    const seen = new Map<string, ChatMessage["attachments"][number]>();
    for (const message of messages) for (const item of message.attachments) { const key = attachmentKey(item); seen.delete(key); seen.set(key, item); }
    return [...seen.values()].reverse();
  }, [messages]);
  const pinned = messages.filter((message) => message.pinned);
  const tasks = usePlanner((state) => state.tasks), events = usePlanner((state) => state.events);
  const plans = useMemo(() => linkedPlans(linked, tasks, events), [linked, tasks, events]);
  // 붙인 자료, 그 자료가 걸린 일정, 그 자료로 하는 태스크의 차례.
  const rows = [
    ...linked.map((item) => () => <InfoRow icon={ATTACHMENT_ICONS[item.kind]} title={item.name} note={ATTACHMENT_LABELS[item.kind]} onClick={() => openAttachment(item)} />),
    ...plans.events.map((event) => () => <InfoRow icon={CalendarDays} title={eventLabel(event)} note={`일정 · ${eventWhen(event)}`} onClick={() => openEvent(event.id)} />),
    ...plans.tasks.map((task) => () => <InfoRow icon={ListTodo} title={taskLabel(task)} note={`태스크 · ${TASK_STATUS_LABELS[task.status]}`} onClick={() => openTask(task.id)} />),
  ];

  async function save() {
    const next = title.trim();
    if (!thread || !next || next === thread.title || await useChat.getState().rename(thread.id, next)) setEditing(false);
  }
  const show = (id: string) => { closePanel(); document.querySelector(`.m-app[data-app="chat"] [data-message-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center" }); };

  return <>
    <Heading title={name} subtitle={[space?.name, bot.name].filter(Boolean).join(" · ") || "채팅"} />
    <PanelSlot side="right" title="대화 정보">
      <InfoHead icon={<BotMark id={bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null} agent={bot.agent} size={26} />} title={name}>{bot.name}{bot.agent ? ` · ${bot.agent}` : ""}</InfoHead>
      <InfoSection title="연결된 항목"><InfoList items={rows} empty="이 대화에 붙인 메모나 파일이 없습니다." render={(row) => row()} /></InfoSection>
      {pinned.length > 0 && <InfoSection title="고정한 말"><InfoList items={pinned} render={(message) => <InfoRow icon={Pin} title={message.text.slice(0, 80) || "첨부"} note={message.role === "user" ? "내가 보낸 말" : "봇의 답"} onClick={() => show(message.id)} />} /></InfoSection>}
      {space && <InfoSection title="스페이스"><InfoFacts items={[
        ["이름", space.name], ["작업 디렉토리", workDirText(space) ?? "봇 기본 위치"], ["배치된 봇", space.bots.filter((item) => !item.missing).map((item) => item.name).join(" · ") || "없음"],
      ]} /><ul className="m-rows">
        <ChatChangesRow space={space} />
        <li><InfoRow icon={Users} title="봇 배치" note="이 스페이스에서 고를 수 있는 봇" onClick={() => { closePanel(); useSpaces.getState().show({ mode: "bots", id: space.id }); }} /></li>
        <li><InfoRow icon={Settings2} title="스페이스 설정" note="이름 · 작업 디렉토리" onClick={() => { closePanel(); useSpaces.getState().show({ mode: "edit", id: space.id }); }} /></li>
      </ul></InfoSection>}
      {thread && <InfoSection title="대화"><InfoFacts items={[
        ["에이전트", thread.activeEngine ? NATIVE_BOT_ENGINE_LABELS[thread.activeEngine] : bot.agent], ["모델", thread.model ?? known?.model ?? "기본 모델"], ["주고받은 말", `${thread.messageCount}개`],
        ["시작", new Date(thread.createdAt).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })], ["마지막", agoOf(thread.lastMessageAt)],
      ]} /></InfoSection>}
      {(thread || known) && <InfoSection title="대화 설정">
        {editing && thread ? <form className="m-edit" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <input value={title} autoFocus maxLength={120} aria-label="채팅 이름" onChange={(event) => setTitle(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(false); } }} />
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>취소</Button><Button type="submit" size="sm" disabled={!title.trim()}>저장</Button></form>
          : <ul className="m-rows">
            {known && <li><InfoRow icon={Settings2} title="봇 설정" note="권한 · 폴더 · 성격 · 기억 · 예약" onClick={() => openBotSettings(bot.id)} /></li>}
            {thread && <li><InfoRow icon={Pencil} title="이름 바꾸기" onClick={() => { setTitle(thread.title); setEditing(true); }} /></li>}
            {movable && thread && <li><InfoRow icon={FolderInput} title="스페이스로 옮기기" note={space ? space.name : "미분류"} onClick={() => { closePanel(); useSpaces.getState().show({ mode: "move", threadId: thread.id }); }} /></li>}
            {thread && !browserMode && thread.adapterId === "orca" && Boolean(thread.externalRef?.chatId) && <li><InfoRow icon={ExternalLink} title="Orca에서 열기" onClick={() => void useChat.getState().openInBot(thread.id)} /></li>}
            {thread && <li><InfoRow icon={Trash2} tone="danger" title="대화 지우기" onClick={() => setConfirming(true)} /></li>}
          </ul>}
      </InfoSection>}
      {thread && <ConfirmDialog open={confirming} title="이 채팅을 지울까요?" confirmLabel="지우기"
        description={<>「{thread.title}」의 대화 기록을 Relay에서 지웁니다. 되돌릴 수 없으며, 봇 쪽에 남은 채팅은 지워지지 않습니다.</>}
        onConfirm={() => void useChat.getState().remove(thread.id)} onClose={() => setConfirming(false)} onCloseFocus={() => document.getElementById("m-open-right")?.focus()} />}
    </PanelSlot>
  </>;
}
