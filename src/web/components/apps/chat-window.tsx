import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EditorContent, NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import { AlertTriangle, ArrowDown, ArrowRight, AtSign, Bot, Check, ChevronDown, CircleHelp, CircleStop, Clock, ExternalLink, FileText, FolderInput, Globe, Image as ImageIcon, MessageCircleQuestionMark, MessageSquareDot, MonitorOff, PanelLeft, PanelRight, Pin, Plus, Table2, MessagesSquare, Pencil, RefreshCw, RotateCcw, Search, Settings2, ShieldAlert, ShieldQuestion, Slash, Sparkles, SquarePen, SquareTerminal, Trash2, Upload, User, Wrench, type LucideIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, chatSwitches, MAX_CHAT_ASK_OTHER, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINES, type ChatAnswer, type ChatAnswerInput, type ChatAsk, type ChatQuestionAnswer, type ChatRateLimitWait, type ChatStep, type ChatStepState, type ChatSwitch, type NativeBotEngine } from "@relay/core";
import { Window } from "../desktop/window";
import { CHAT_TREE_DRAG, ChatFiles } from "./chat-files";
import { ChatChanges, ReplyChanges } from "./git-links";
import { ChatSections, useChatOrder, type ChatDrag } from "./chat-sections";
import { useChatSidebarMenu, type SidebarMenu } from "./chat-sidebar-menu";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";
import { onIntent, openApp } from "../../lib/app-intent";
import { browserMode } from "../../lib/browser-mode";
import { touchScreen } from "../../lib/touch";
import { openLocalFile } from "../../lib/chat-open";
import { barePath, peerPath } from "../../lib/files";
import { localPathOfUrl, memoLinkOf, reservedMemoLink, resolveLocalPaths } from "../../lib/chat-markdown";
import { checkNoteLink, openNote } from "../../lib/notes";
import { markdownExtensions } from "./markdown";
import { AttachmentChips, fileAttachment, type TreeEntry } from "./chat-attach";
import type { ChatEditorHandle } from "./chat-editor";
import { chatProgress, progressSegments, stepRuns, type Segment, type StepRun, type ToolRun } from "../../lib/chat-progress";
import { draftKeyOf, groupThreads, pathsOf, useChat, type ChatBot, type ChatGroup, type ChatMessage, type ChatThread } from "../../lib/chat";
import { useSpaces, type ChatSpace } from "../../lib/chat-spaces";
import { canMove, SpaceDialogs, SpaceSection } from "./chat-spaces";
import { canConfigureBots, costText, durationText, errorText, NATIVE_ADAPTER, nativeBotId, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { chatPieces, plainNote, useRecent } from "../../lib/chat-recent";
import { useChatStage } from "../../lib/chat-stage";
import { enter, exit } from "../../lib/motion";
import { usePresence } from "../../lib/presence";
import { canSwitch, useRoute } from "../../lib/chat-route";
import { EngineMark, SCOPE_LABELS } from "./chat-agent-select";
import { withParticle } from "../../lib/format";
import { agoOf, BotMark, openBotSettings, ThreadMark, useBotDialog, useListedBots, WorkBadges } from "./chat-bots";
import { excludedText, HandoffPreview } from "./chat-handoff-preview";
import { ChatComposer, prefillRequest, useComposer, useFileDrop } from "./chat-composer";
import { SubagentBar, SubagentLink } from "./chat-subagents";
import { BotSettingsDialog } from "./chat-bot-settings";
import { ChatPictures } from "./chat-lightbox";
import { useImageMenu, useLightbox } from "../../lib/chat-lightbox";
import { useMessageMenu } from "./chat-link-menu";
import { useSoleHost } from "../../lib/sole-host";
import { useChatPanel } from "../../lib/chat-panel";
import { whileShown } from "../../lib/awake";
import { useDesktop } from "../../lib/desktop-store";
import { CopyMessage, UserBubble } from "./chat-text";
import { attachHere, tellHere } from "../../mobile/bridge/to-chat";
import { ChatInfo, ChatList, ChatStart } from "../../mobile/screens/chat";
import { useMobileApp } from "../../mobile/slots";
import { sizable } from "../desktop/panel-size";

// 원격 서버와 PC를 거치는 화면(브라우저 모드)은 조금 천천히 묻는다.
const LIST_POLL_MS = browserMode ? 4_000 : 3_000;
const WORKING_POLL_MS = browserMode ? 1_800 : 1_200;
const BOTS_POLL_MS = 20_000;
const SPACES_POLL_MS = browserMode ? 8_000 : 5_000;

/** 창이 보이는 동안 목록·봇·보고 있는 채팅을 주기적으로 맞춘다. 답을 기다리는 채팅이 있으면 더 자주 묻는다. */
function useChatPolling() {
  useEffect(() => {
    let stopped = false;
    let busy = false;
    let askingBots = false;
    let listAt = 0;
    let botsAt = 0;
    let spacesAt = 0;
    let detailAt = 0;
    let lost = false;
    let pc: string | undefined;
    const tick = async () => {
      // 통합 화면에서 내려 둔 창도 숨은 창처럼 쉰다.
      if (stopped || busy || document.hidden || useDesktop.getState().windows.chat.minimized) return;
      busy = true;
      try {
        const now = Date.now();
        const state = useChat.getState();
        const jobs: Array<Promise<void>> = [];
        const waiting = state.threads.some((thread) => thread.state === "working");
        const apart = state.status === "unavailable" || state.status === "away";
        // 봇이 있는 PC가 꺼져 있어도 중앙 서버에 남은 기록은 읽을 수 있다.
        const unreadable = apart && !state.offline;
        // 다시 이어졌거나 다른 PC로 바뀌었으면 봇 목록을 기다리지 않고 바로 새로 읽는다.
        if (state.status === "ready" && (lost || (pc !== undefined && state.pc?.id !== pc))) { botsAt = 0; spacesAt = 0; }
        lost = state.status !== "ready" && state.status !== "loading";
        pc = state.pc?.id ?? pc;
        if (now - listAt >= (state.status === "unavailable" ? 15_000 : waiting && !apart ? WORKING_POLL_MS : LIST_POLL_MS)) { listAt = now; jobs.push(state.refresh()); }
        // 스페이스는 채팅을 PostgreSQL에 둔 PC에만 있다. 없다고 답한 PC에는 드물게만 다시 묻는다.
        if (!unreadable && state.status !== "unavailable" && now - spacesAt >= (useSpaces.getState().supported === false ? 60_000 : SPACES_POLL_MS)) { spacesAt = now; jobs.push(useSpaces.getState().refresh()); }
        if (!apart && !askingBots && now - botsAt >= BOTS_POLL_MS) {
          // 봇 목록은 다른 앱(Orca)까지 물어보느라 수십 초 걸리기도 한다. 그동안에도 답과 허락 물음은 제때 보이게 기다리지 않는다.
          botsAt = now; askingBots = true;
          void Promise.all([state.refreshBots(), useNativeBots.getState().refresh()]).finally(() => { askingBots = false; });
        }
        if (state.view.kind === "thread" && !unreadable) {
          const id = state.view.id;
          const detail = state.details[id];
          const listed = state.threads.find((thread) => thread.id === id);
          const working = (detail?.thread.state ?? listed?.state) === "working";
          // 목록의 채팅이 상세보다 새로우면(다른 창에서 말을 보냈다) 상세를 다시 읽는다.
          const stale = Boolean(detail && listed && (listed.updatedAt !== detail.thread.updatedAt || listed.messageCount !== detail.thread.messageCount || listed.state !== detail.thread.state));
          if (!detail || stale || (working && now - detailAt >= WORKING_POLL_MS)) { detailAt = now; jobs.push(state.load(id, working && !apart)); }
        }
        await Promise.all(jobs);
      } finally { busy = false; }
    };
    void tick();
    const rest = whileShown(() => void tick(), 400);
    return () => { stopped = true; rest(); };
  }, []);
}

/** 1초마다 다시 그리게 한다(기다린 시간 표시). */
function useSeconds(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (active) return whileShown(() => setTick((value) => value + 1), 1_000);
  }, [active]);
}

const clock = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const timeOf = (at: number) => clock.format(new Date(at));
function elapsed(since: number) {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

// 다른 앱이 막 시작한 채팅이면 목록에 아직 없다. 목록을 받고 고른다.
onIntent("chat", async (intent) => {
  // 별도 창에서도 초안은 채팅을 받는 창에 넣는다.
  if ("attach" in intent) { await attachHere(intent.attach); return; }
  if ("text" in intent) { await tellHere(intent.text); return; }
  if ("bot" in intent) {
    if (intent.request) prefillRequest(intent.bot, intent.request);
    useChat.getState().draft({ id: `native:${intent.bot}`, adapterId: "native", name: intent.name, agent: intent.agent, status: "online" });
    void useChat.getState().refreshBots();
    return;
  }
  await useChat.getState().refresh();
  useChat.getState().select(intent.thread);
});

/** 봇을 만들었으면 그 봇과 새 채팅을 열고, 지웠으면 목록에서 뺀다. */
async function botChanged(bot: NativeBotView, what: "created" | "removed") {
  // 봇 목록은 다른 앱(Orca)까지 물어보느라 몇 초 걸릴 수 있다. 새 채팅부터 열고 목록은 뒤따라 새로 고친다.
  if (what === "created") useChat.getState().draft({ id: `${NATIVE_ADAPTER}:${bot.id}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], status: "online" });
  await useChat.getState().refreshBots();
}

/** Relay Chat: 봇과 채팅하듯 말을 주고받는다. 왼쪽에 접고 펼치는 패널(봇과 지난 채팅), 오른쪽에 대화와 입력창. */
export function ChatWindow() {
  return <Window id="chat" bodyClassName="chat-body">
    <ChatApp />
  </Window>;
}

function ChatApp() {
  useChatPolling();
  const status = useChat((state) => state.status);
  const loaded = useChat((state) => state.listRevision !== null || state.threads.length > 0);
  const view = useChat((state) => state.view);
  const settings = useBotDialog((state) => state.target);
  // 봇 설정 창은 Messenger도 연다. 둘 다 열려 있으면 먼저 놓인 쪽에만 뜬다.
  const hostsSettings = useSoleHost("bot-settings");
  const mobile = useMobileApp() !== null;
  // 아직 대화를 고르지 않았으면 고를 수 있게 늘 펼쳐 둔다. 좁은 창에서는 그때 목록이 창을 채운다.
  const blank = view.kind === "none";
  const { open, drawer } = useChatPanel();
  useEffect(() => { useChatPanel.getState().tuck(); }, [view]);
  useChatPanelWidth();

  if (status === "unavailable") return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
    <strong>이 화면에서는 채팅을 쓸 수 없습니다</strong>
    <span>{browserMode ? "원격 Relay 서버가 채팅을 이어 주지 못하는 옛 버전입니다. 서버를 새 버전으로 올려 주세요."
      : <>채팅은 봇이 있는 PC의 Relay가 맡습니다. 그 PC에서 Relay 앱이나 <code>relay web</code>으로 연 화면에서 써 주세요.</>}</span>
  </div>;
  const away = status === "away" && !loaded;
  if (away && !mobile) return <ChatAway />;

  return <>
    <SplitView name="chat" label="봇 목록" className="chat-layout" data-pane={blank ? "list" : "main"} data-drawer={drawer && !blank ? "" : undefined} collapsed={!blank && !open} defaultWidth={272} minWidth={220} maxWidth={420} minMain={360} mobile={{ title: "채팅" }}
      side={mobile ? <ChatList /> : <ChatSidebar />} main={away ? <ChatAway /> : <ChatMain />} />
    {hostsSettings && <BotSettingsDialog target={settings} onChanged={(bot, what) => void botChanged(bot, what)}
      onOpenChat={(id) => { useBotDialog.getState().close(); useChat.getState().select(id); }}
      onSkills={() => { useBotDialog.getState().close(); void openApp("bots", { act: "skills" }); }}
      onClose={() => { useBotDialog.getState().close(); void useChat.getState().refreshBots(); }} />}
    <SpaceDialogs />
    <ChatPictures menu={!mobile} />
  </>;
}

/** 창이 좁아 패널이 서랍이 되는지 보고, 서랍이 나와 있는 동안 Esc로 넣게 한다. 좁은지는 styles.css의 컨테이너 쿼리(--chat-narrow)가 정한다. */
function useChatPanelWidth() {
  const mobile = useMobileApp() !== null;
  const drawer = useChatPanel((state) => state.drawer);
  useEffect(() => {
    const layout = mobile ? null : document.getElementById("chat-side")?.parentElement;
    if (!layout) return;
    const watch = new ResizeObserver(() => useChatPanel.getState().measure(getComputedStyle(layout).getPropertyValue("--chat-narrow").trim() === "1"));
    watch.observe(layout);
    return () => watch.disconnect();
  }, [mobile]);
  useEffect(() => {
    if (!drawer) return;
    document.querySelector<HTMLElement>(".chat-sidebar")?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("[role=dialog], [role=menu]")) return;
      event.preventDefault(); event.stopPropagation();
      useChatPanel.getState().tuck();
      document.querySelector<HTMLElement>(".chat-panel-button")?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [drawer]);
}

/** 대화 제목 왼쪽의 패널 단추. 접혀 있는 동안 다른 채팅이 답을 기다리면 점으로 알린다. */
function PanelButton() {
  const shown = useChatPanel((state) => (state.narrow ? state.drawer : state.open));
  const asking = useChat((state) => state.threads.some((thread) => thread.asking && !(state.view.kind === "thread" && state.view.id === thread.id)));
  const label = shown ? "봇 목록 접기" : "봇 목록 펼치기", waiting = asking && !shown;
  return <button type="button" className="chat-icon-button chat-panel-button" aria-label={waiting ? `${label} · 답을 기다리는 채팅이 있습니다` : label} data-tooltip={label}
    aria-expanded={shown} aria-controls="chat-side" data-asking={waiting ? "" : undefined} onClick={() => useChatPanel.getState().toggle()}><PanelLeft aria-hidden="true" /></button>;
}

/** 봇이 있는 PC에 닿지 않는다(브라우저 모드). 몇 초마다 다시 물어, PC가 켜지면 저절로 이어진다. */
function ChatAway() {
  const reason = useChat((state) => state.away);
  return <div className="chat-empty chat-unavailable" role="status">
    <span className="chat-empty-icon"><MonitorOff aria-hidden="true" /></span>
    <strong>봇이 있는 PC를 기다리고 있습니다</strong>
    <span>{reason}</span>
    <span>PC의 Relay와 이어지면 이 화면이 저절로 바뀝니다.</span>
    <Button type="button" variant="outline" size="sm" onClick={() => openApp("settings", { anchor: "settings-pc" })}>PC 고르기</Button>
  </div>;
}

/** 대화하던 PC와 끊겼다는 띠. 글은 그대로 쓸 수 있고, 다시 이어지면 사라진다. */
function ChatAwayBar() {
  const status = useChat((state) => state.status);
  const name = useChat((state) => state.pc?.name);
  const notice = useChat((state) => state.notice);
  const offline = useChat((state) => state.offline);
  if (status !== "away" || notice) return null;
  if (offline) return <div className="chat-notice chat-away" data-still="" role="status"><MonitorOff aria-hidden="true" /><span>{name ? `「${name}」` : "PC"}가 꺼져 있어 저장된 기록만 보입니다. 켜지면 저절로 이어집니다.</span></div>;
  return <div className="chat-notice chat-away" role="status"><RefreshCw aria-hidden="true" /><span>{name ? `「${name}」` : "PC"}와 다시 연결하는 중입니다. 이어지면 보낼 수 있습니다.</span></div>;
}

function ChatSidebar() {
  const menu = useChatSidebarMenu();
  const botsLoaded = useChat((state) => state.botsLoaded);
  const threads = useChat((state) => state.threads);
  const expanded = useChat((state) => state.expanded);
  const view = useChat((state) => state.view);
  const status = useChat((state) => state.status);
  const pc = useChat((state) => state.pc);
  const offline = useChat((state) => state.offline);
  const [refreshing, setRefreshing] = useState(false);
  const canMake = useNativeBots((state) => canConfigureBots && state.available === true && !offline);
  const { listed } = useListedBots();
  // 스페이스가 있는 저장소에서는 스페이스에 넣지 않은 채팅만 봇별로 보인다(미분류).
  const spaced = useSpaces((state) => state.supported === true);
  const spaces = useSpaces((state) => state.items);
  const spaceNames = useMemo(() => new Map(spaces.map((space) => [space.id, space.name])), [spaces]);
  const loose = useMemo(() => (spaced ? threads.filter((thread) => !thread.spaceId) : threads), [threads, spaced]);
  const groups = useMemo(() => groupThreads(listed, loose, botsLoaded), [listed, loose, botsLoaded]);
  const ordered = useChatOrder("bots", groups, ({ bot }) => `${bot.adapterId}:${bot.id}`);
  const recent = useMemo(() => [...threads].sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, 30), [threads]);
  const make = () => useBotDialog.getState().open({ mode: "create" });
  const troubled = status === "offline" || status === "away";

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useChat.getState().refreshBots(true), useChat.getState().refresh(), useNativeBots.getState().refresh()]); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar material-chrome" aria-label="봇과 지난 채팅" tabIndex={-1}>
    <ChatSections spaces={spaced && <SpaceSection menu={menu.events} activeThread={view.kind === "thread" ? view.id : null} activeSpace={view.kind === "space" ? view.id : null} />}
    spaceTools={<button type="button" className="chat-icon-button" aria-label="새 스페이스" data-tooltip="새 스페이스" disabled={offline} onClick={() => useSpaces.getState().show({ mode: "create" })}><Plus aria-hidden="true" /></button>}
    botTools={<>
        {canMake && <button type="button" className="chat-icon-button" aria-label="봇 만들기" data-tooltip="Relay 봇 만들기" onClick={make}><Plus aria-hidden="true" /></button>}
        <button type="button" className="chat-icon-button" aria-label="봇 목록 새로 고침" data-tooltip="봇 목록 새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
    </>}
    bots={groups.length ? <ul className="chat-bots" aria-label="봇">
      {ordered.map(({ id, item: group, drag }) => <BotGroup key={id} menu={menu.events} drag={drag} group={group} open={Boolean(expanded[group.bot.id])}
        activeThread={view.kind === "thread" ? view.id : null} drafting={view.kind === "draft" && view.bot.id === group.bot.id} />)}
    </ul> : <div className="chat-empty chat-empty-side">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{!botsLoaded || status === "loading" ? "봇을 찾는 중…" : "채팅할 봇이 없습니다"}</strong>
      {botsLoaded && status !== "loading" && (canMake ? <>
        <span>Relay 봇을 만들면 다른 앱 없이 바로 채팅할 수 있습니다. Orca의 봇과 Webhook 봇도 여기에 나옵니다.</span>
        <Button type="button" size="xs" onClick={make}><Plus aria-hidden="true" />봇 만들기</Button>
      </> : browserMode ? <span>{pc ? `「${pc.name}」` : "PC"}와 연결되면 여기서 봇을 만들고 설정할 수 있습니다.</span> : <>
        <span>Orca에서 봇을 만들거나, 블루프린트의 봇 목록에서 Webhook 봇을 등록하면 여기에 나옵니다.</span>
        <Button type="button" variant="outline" size="xs" onClick={() => openApp("blueprint")}>블루프린트 열기</Button>
      </>)}
    </div>}
    recent={
      <ul className="chat-recent" aria-label="최근 대화">
        {recent.map((thread) => <li key={thread.id}>
          <button type="button" className="chat-thread" {...menu.events({ thread })} aria-current={view.kind === "thread" && thread.id === view.id ? "true" : undefined}
            data-tooltip={`${[thread.spaceId && spaceNames.get(thread.spaceId), thread.targetName].filter(Boolean).join(" · ")}\n${thread.preview || thread.title}`} onClick={() => useChat.getState().select(thread.id)}>
            <span className="chat-thread-title">{thread.title || thread.targetName}</span>
            <ThreadMark thread={thread} />
            {thread.state === "idle" && <span className="chat-thread-time">{agoOf(thread.lastMessageAt)}</span>}
          </button>
        </li>)}
        {!recent.length && <li className="chat-threads-empty">아직 대화가 없습니다</li>}
      </ul>
    } />
    <div className="notes-footer chat-footer">
      <span>{status === "offline" ? "서버 연결 대기" : status === "away" ? "PC 연결 대기" : `${pc ? `${pc.name} · ` : ""}봇 ${listed.length}개 · 채팅 ${threads.length}개`}</span>
      <span className="chat-footer-dot" data-state={troubled ? "warn" : "ok"} aria-hidden="true" />
    </div>
    {menu.popup}
  </aside>;
}

function BotGroup({ group, open, activeThread, drafting, drag, menu }: { group: ChatGroup; open: boolean; activeThread: string | null; drafting: boolean; drag: ChatDrag; menu: SidebarMenu }) {
  const { bot, threads, missing } = group;
  const relayBot = bot.adapterId === NATIVE_ADAPTER && !missing;
  return <Collapsible asChild open={open} onOpenChange={() => useChat.getState().toggle(bot.id)}>
    <li className="chat-bot" data-missing={missing ? "" : undefined} data-status={bot.status}>
      <div className="chat-bot-row" data-active={drafting ? "" : undefined} {...drag.row} {...menu({ group, open })}>
        <CollapsibleTrigger className="chat-bot-toggle" {...drag.handle}
          data-tooltip={missing ? "봇 목록에 없는 봇입니다. 지난 채팅은 볼 수 있습니다." : bot.description || bot.name}>
          <BotMark id={bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null} agent={bot.agent} size={22} />
          <span className="chat-bot-main">
            <span className="chat-bot-name">{bot.name}{bot.deviceName && <small className="chat-device" data-tooltip={bot.deviceName}>{bot.deviceName}</small>}</span>
            <WorkBadges threads={threads} />
          </span>
          {bot.status === "paused" && <span className="chat-bot-tag">{relayBot ? "꺼짐" : "일시 중지"}</span>}
          {(missing || bot.status === "offline") && <span className="chat-dot" data-state="warn" role="img" aria-label="에이전트 연결 확인" data-tooltip={missing ? "봇을 찾을 수 없습니다" : `${bot.agent || bot.name} 실행 상태를 확인하세요`} />}
          <ChevronDown className="chat-bot-chevron" aria-hidden="true" />
        </CollapsibleTrigger>
        {relayBot && canConfigureBots && <button type="button" className="chat-icon-button chat-bot-gear" aria-label={`${bot.name} 설정`} data-tooltip="봇 설정" onClick={() => openBotSettings(bot.id)}><Settings2 aria-hidden="true" /></button>}
        {!missing && <button type="button" className="chat-icon-button chat-new" aria-label={`${withParticle(bot.name, "과", "와")} 새 채팅`} data-tooltip="새 채팅" onClick={() => useChat.getState().draft(bot)}>
          <SquarePen aria-hidden="true" />
        </button>}
      </div>
      <CollapsibleContent>
        <ul className="chat-threads" aria-label={`${withParticle(bot.name, "과", "와")}의 지난 채팅`}>
          {threads.length ? threads.map((thread) => <li key={thread.id}>
            <button type="button" className="chat-thread" {...menu({ thread })} aria-current={thread.id === activeThread ? "true" : undefined} data-state={thread.state}
              onClick={() => useChat.getState().select(thread.id)} data-tooltip={thread.preview || thread.title}>
              <span className="chat-thread-title">{thread.title}</span>
              <ThreadMark thread={thread} />
              {thread.state === "idle" && <span className="chat-thread-time">{agoOf(thread.lastMessageAt)}</span>}
            </button>
          </li>) : <li className="chat-threads-empty">아직 채팅이 없습니다</li>}
        </ul>
      </CollapsibleContent>
    </li>
  </Collapsible>;
}

/** 하려던 일이 되지 않은 까닭. 채팅을 고르지 않았을 때도 보인다. */
function ChatNotice() {
  const notice = useChat((state) => state.notice);
  if (!notice) return null;
  return <div className="chat-notice" role="alert"><AlertTriangle aria-hidden="true" /><span>{notice}</span>
    <button type="button" className="chat-icon-button" aria-label="알림 닫기" onClick={() => useChat.getState().say(null)}>×</button></div>;
}

function ChatMain() {
  const view = useChat((state) => state.view);
  const detail = useChat((state) => (state.view.kind === "thread" ? state.details[state.view.id] : undefined));
  const listed = useChat((state) => (state.view.kind === "thread" ? state.threads.find((thread) => thread.id === (state.view as { id: string }).id) : undefined));
  const bots = useChat((state) => state.bots);
  const mobile = useMobileApp() !== null;
  const dropKey = draftKeyOf(view);
  const editor = useRef<ChatEditorHandle>(null);
  const [treeDrag, setTreeDrag] = useState<TreeEntry[] | null>(null);
  useEffect(() => setTreeDrag(null), [dropKey]);
  const workarea = useRef<HTMLDivElement>(null);
  const [workWidth, setWorkWidth] = useState(0);
  const wide = workWidth >= 810;
  const [filesPreference, setFilesPreference] = useState<boolean | null>(() => {
    try { const value = localStorage.getItem("relay-chat-files"); return value === null ? null : value === "open"; }
    catch { return null; }
  });
  const [overlay, setOverlay] = useState(false);
  const empty = view.kind === "none";
  useEffect(() => {
    if (!workarea.current || mobile) return;
    const observer = new ResizeObserver(([entry]) => setWorkWidth(entry!.contentRect.width));
    observer.observe(workarea.current);
    return () => observer.disconnect();
  }, [empty, mobile]);
  useEffect(() => setOverlay(false), [dropKey, wide]);
  const spacesKnown = useSpaces((state) => state.supported !== null);
  const spaces = useSpaces((state) => state.items);
  // 보던 스페이스가 지워졌으면(다른 화면에서 지웠거나 PC가 바뀌었으면) 빈 화면으로 돌아간다.
  const lostSpace = view.kind === "space" && spacesKnown && !spaces.some((item) => item.id === view.id);
  useEffect(() => { if (lostSpace) useChat.setState({ view: { kind: "none" } }); }, [lostSpace]);
  const [dropping, dropHandlers] = useFileDrop((files) => { if (dropKey) void useComposer.getState().upload(dropKey, files); });

  if (view.kind === "none") return mobile ? <section className="chat-main" aria-label="대화"><ChatStart /><ChatNotice /></section> : <section className="chat-main" aria-label="대화">
    <div className="chat-empty">
      <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
      <strong>봇과 채팅하며 일해 보세요</strong>
      <span>왼쪽 봇 이름 옆의 <b>새 채팅</b> 아이콘을 누르면 대화가 시작됩니다. 봇 이름을 누르면 지난 채팅이 펼쳐집니다.</span>
    </div>
    <ChatNotice />
  </section>;

  const thread: ChatThread | undefined = view.kind === "thread" ? detail?.thread ?? listed : undefined;
  // 스페이스에서 여는 새 채팅은 봇을 입력창에서 고른다. 고르기 전에는 봇이 없다.
  const bot: Pick<ChatBot, "name" | "agent" | "adapterId" | "id"> = view.kind === "draft" ? view.bot : view.kind === "space" ? view.bot ?? { id: "", name: "", adapterId: NATIVE_ADAPTER }
    : { id: thread?.targetId ?? "", name: thread?.targetName ?? "", agent: thread?.agent ?? bots.find((item) => item.id === thread?.targetId)?.agent, adapterId: thread?.adapterId ?? "" };
  // Relay 봇이면 그 봇의 ID다. 멈춤이 실제로 멈추고, 거부된 명령을 답 아래에서 허락할 수 있다.
  const relayBotId = bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null;
  const key = draftKeyOf(view)!;
  const fresh = view.kind !== "thread";
  const space = view.kind === "space" ? spaces.find((item) => item.id === view.id) : thread?.spaceId ? spaces.find((item) => item.id === thread.spaceId) : undefined;
  const filesOpen = Boolean(space && !mobile && (wide ? filesPreference ?? Boolean(space.workDir && !space.workDirIssue) : overlay));
  function toggleFiles() {
    if (!wide) { setOverlay(!filesOpen); return; }
    setFilesPreference(!filesOpen);
    try { localStorage.setItem("relay-chat-files", filesOpen ? "closed" : "open"); } catch { /* 이 창에서만 유지한다. */ }
  }
  const spaceId = view.kind === "space" ? view.id : space?.id ?? null;
  function dropEntries(entries: TreeEntry[]) {
    setTreeDrag(null);
    // 다른 PC의 파일은 이 PC에서 읽어 붙일 수 없다. 그 PC의 봇이 바로 여는 경로를 넣는다.
    const files: TreeEntry[] = [];
    for (const entry of entries) {
      if (entry.kind === "file" && !peerPath(entry.path)) files.push(entry);
      else if (!editor.current?.insertPath(barePath(entry.path), entry.kind)) {
        useChat.getState().say("입력 길이를 초과해 경로를 넣지 못했습니다.");
        break;
      }
    }
    if (files.length) useComposer.getState().add(key, files.map(fileAttachment));
    editor.current?.focus();
    if (!wide) setOverlay(false);
  }
  const messages = view.kind === "thread" ? detail?.messages ?? [] : [];
  const working = thread?.state === "working";
  const liveActivity = working ? messages.findLast(message => message.role === "assistant" && message.state === "working")?.activity : null;
  const pending = thread?.pendingTurn ?? null;
  // 마지막으로 새 세션을 시작한 답부터가 지금 세션이다. 그 앞의 컨텍스트 크기는 다른 세션의 것이다.
  const session = canSwitch(thread) ? messages.slice(Math.max(0, messages.findLastIndex((message) => Boolean(message.switchedFrom || message.handoff)))) : messages;
  // 정리 후 새 사용량이 오기 전에는 정리 전 수치를 다시 표시하지 않는다.
  const context = session.findLast((message, index) => message.activity?.context ||
    (message.role === "assistant" && message.state === "done" && session[index - 1]?.text.trim() === "/compact"))?.activity?.context;

  return <section className="chat-main" aria-label="대화" data-dropping={dropping || undefined} {...dropHandlers}>
    {mobile ? <ChatInfo key={`info:${key}`} thread={thread} bot={bot} messages={messages} space={space} />
      : <ChatHead key={`head:${key}`} thread={thread} bot={bot} draft={fresh} space={space} working={working} filesOpen={filesOpen} toggleFiles={toggleFiles} />}
    <div className={mobile ? "contents" : "chat-workarea"} ref={workarea}>
      <ChatStage key={`stage:${key}`} treeDrag={treeDrag} onTreeDrop={dropEntries} messages={messages} bot={bot} loading={view.kind === "thread" && !detail} draft={fresh} thread={thread} relayBotId={canConfigureBots ? relayBotId : null} space={view.kind === "space" ? space?.name ?? "스페이스" : undefined}>
        <ChatNotice />
        <ChatAwayBar />
        <ChatComposer editor={editor} draftKey={key} botName={bot.name} working={working} open={Boolean(liveActivity?.open)} goal={liveActivity?.goal} thread={thread} relayBotId={relayBotId} spaceId={spaceId}
          agent={bot.agent} model={thread?.model ?? null} effort={thread?.effort ?? null} unsure={pending?.state === "uncertain"} context={context}>
          <SubagentBar messages={messages} />
        </ChatComposer>
      </ChatStage>
      {space && !mobile && <ChatFiles key={space.id + ":" + space.workDir} space={space} onTreeDrag={setTreeDrag} open={filesOpen} available={workWidth} overlay={!wide} onClose={toggleFiles} />}
    </div>
    <HandoffPreview onClosed={() => { if (!touchScreen) document.querySelector<HTMLElement>(".chat-main .chat-editor")?.focus({ preventScroll: true }); }} />
    {!mobile && <div className="chat-scrim" aria-hidden="true" onClick={() => useChatPanel.getState().tuck()} />}
    {dropping && <div className="chat-drop" aria-hidden="true"><span><Upload />놓으면 이 말에 붙입니다</span></div>}
  </section>;
}

function ChatHead({ thread, bot, draft, space, working, filesOpen, toggleFiles }: { filesOpen: boolean; toggleFiles: () => void; thread?: ChatThread; bot: Pick<ChatBot, "name" | "agent" | "adapterId" | "id">; draft: boolean; /** 이 채팅이 속한 스페이스. */ space?: ChatSpace; working: boolean }) {
  const known = useNativeBots((state) => (canConfigureBots && bot.adapterId === NATIVE_ADAPTER ? state.items.some((item) => item.id === nativeBotId(bot.id)) : false));
  const movable = useSpaces((state) => canMove(thread, state.supported));
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(thread?.title ?? "");
  const [confirming, setConfirming] = useState(false);
  const renameRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!editing) setTitle(thread?.title ?? ""); }, [thread?.title, editing]);

  async function save() {
    const next = title.trim();
    if (!thread || !next || next === thread.title) { setEditing(false); return; }
    if (await useChat.getState().rename(thread.id, next)) setEditing(false);
  }

  return <header className="chat-head">
    <PanelButton />
    <BotMark id={bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null} agent={bot.agent} size={26} />
    <div className="chat-head-text">
      {editing && thread ? <input className="chat-title-input" value={title} autoFocus maxLength={120} aria-label="채팅 이름"
        onChange={(event) => setTitle(event.target.value)} onBlur={() => void save()}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } else if (event.key === "Escape") { event.stopPropagation(); setEditing(false); } }} />
        : <h2 className="chat-title" data-tooltip={thread?.title}>{draft ? "새 채팅" : thread?.title ?? "불러오는 중…"}</h2>}
      <p className="chat-subtitle">{[space?.name, bot.name, bot.agent].filter(Boolean).join(" · ") || "봇을 골라 시작하세요"}</p>
    </div>
    {(thread || known || space) && <div className="chat-head-actions">
      {known && <button type="button" className="chat-icon-button" aria-label="봇 설정" data-tooltip="봇 설정" onClick={() => openBotSettings(bot.id)}><Settings2 aria-hidden="true" /></button>}
      {thread && <>
      {!browserMode && thread.adapterId === "orca" && Boolean(thread.externalRef?.chatId) && <button type="button" className="chat-icon-button" aria-label="Orca에서 열기" data-tooltip="Orca에서 이 채팅 열기"
        onClick={() => void useChat.getState().openInBot(thread.id)}><ExternalLink aria-hidden="true" /></button>}
      {movable && <button type="button" className="chat-icon-button" aria-label="스페이스로 옮기기" data-tooltip="다른 스페이스나 미분류로 옮기기" onClick={() => useSpaces.getState().show({ mode: "move", threadId: thread.id })}><FolderInput aria-hidden="true" /></button>}
      <button type="button" ref={renameRef} className="chat-icon-button" aria-label="이름 바꾸기" data-tooltip="이름 바꾸기" onClick={() => setEditing(true)}><Pencil aria-hidden="true" /></button>
      <button type="button" className="chat-icon-button" aria-label="채팅 지우기" data-tooltip="채팅 지우기" onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" /></button>
      </>}
      {space && <ChatChanges space={space} working={working} />}
      {space && <button type="button" className="chat-icon-button" aria-label="스페이스 파일" aria-expanded={filesOpen} aria-controls="chat-files"
        data-tooltip={filesOpen ? "파일 트리 닫기" : "파일 트리 열기"} onClick={toggleFiles}><PanelRight aria-hidden="true" /></button>}
    </div>}
    {thread && <ConfirmDialog open={confirming} title="이 채팅을 지울까요?" confirmLabel="지우기"
      description={<>「{thread.title}」의 대화 기록을 Relay에서 지웁니다. 되돌릴 수 없으며, 봇 쪽에 남은 채팅은 지워지지 않습니다.</>}
      onConfirm={() => void useChat.getState().remove(thread.id)} onClose={() => setConfirming(false)} onCloseFocus={() => renameRef.current?.focus()} />}
  </header>;
}

/** 채팅을 보고 있는 동안 에이전트가 바뀌면 화면 읽기 프로그램에 한 번 알린다. 채팅을 열 때 이미 있던 전환은 읽지 않는다. */
function SwitchStatus({ switches }: { switches: readonly ChatSwitch[] }) {
  const last = switches[switches.length - 1];
  const seen = useRef(last?.replyId);
  const [text, setText] = useState("");
  useEffect(() => { if (!last || last.replyId === seen.current) return; seen.current = last.replyId; setText(last.fromBot ? `봇을 ${last.fromBot}에서 ${last.toBot}로 바꿨습니다.` : `에이전트를 ${NATIVE_BOT_ENGINE_LABELS[last.from]}에서 ${NATIVE_BOT_ENGINE_LABELS[last.to]}로 바꿨습니다.`); }, [last]);
  return <p className="sr-only" role="status">{text}</p>;
}

const NO_SWITCHES: ChatSwitch[] = [];
/** 에이전트가 바뀐 자리. 「전달 내역」을 누르면 그때 앞 대화를 얼마나 넘겼는지 보인다. */
function SwitchLine({ item, reply }: { item: ChatSwitch; reply?: ChatMessage }) {
  // 봇이 바뀐 자리는 봇의 이름으로 보인다(에이전트는 같을 수도 있다).
  const { handoff } = reply ?? {}, from = item.fromBot ?? NATIVE_BOT_ENGINE_LABELS[item.from], to = item.fromBot ? item.toBot || "다른 봇" : NATIVE_BOT_ENGINE_LABELS[item.to];
  const left = handoff ? excludedText(handoff.excluded) : "";
  return <div className="chat-switch" role="separator" data-kind={item.fromBot ? "bot" : undefined} aria-label={`여기서 ${item.fromBot ? "봇이" : "에이전트가"} ${from}에서 ${to}로 바뀌었습니다`}>
    <span className="chat-switch-body"><EngineMark engine={item.from} size={15} /><span>{from}</span><ArrowRight aria-hidden="true" /><EngineMark engine={item.to} size={15} /><b>{to}</b>
      {handoff && <Popover.Root>
        <Popover.Trigger asChild><button type="button" className="chat-switch-more">전달 내역</button></Popover.Trigger>
        <Popover.Portal><Popover.Content {...sizable("chat-switch-note")} className="chat-meter chat-switch-note material-menu" side="bottom" align="center" sideOffset={8} collisionPadding={12} aria-label="전달 내역">
          <strong>{handoff.included ? `앞 대화의 말 ${handoff.included}개를 넘겼습니다` : "앞 대화를 넘기지 않았습니다"}</strong>
          <dl><dt>범위</dt><dd>{SCOPE_LABELS[handoff.mode]}</dd>{handoff.included > 0 && <><dt>분량</dt><dd>{handoff.chars.toLocaleString("ko-KR")}자</dd></>}{left && <><dt>넘기지 않은 것</dt><dd>{left}</dd></>}</dl>
          <small>넘긴 글 자체는 저장하지 않고 수만 남깁니다.</small>
        </Popover.Content></Popover.Portal>
      </Popover.Root>}
    </span>
  </div>;
}

/** 대화와 그 위에 떠 있는 입력부(children). 대화는 헤더 아래부터 채팅 칸의 맨 아래까지 하나로 구르고, 입력부 둘레에서 서서히 흐려진다. */
function ChatStage({ messages, bot, loading, draft, thread, relayBotId, space, treeDrag, onTreeDrop, children }: { treeDrag: TreeEntry[] | null; onTreeDrop: (entries: TreeEntry[]) => void; messages: ChatMessage[]; bot: Pick<ChatBot, "name" | "agent">; loading: boolean; draft: boolean; thread?: ChatThread; relayBotId: string | null; /** 스페이스에서 여는 새 채팅이면 그 스페이스의 이름. */ space?: string; children: ReactNode }) {
  const segments = useMemo(() => progressSegments(messages), [messages]);
  const switches = useMemo(() => (canSwitch(thread) ? chatSwitches(messages) : NO_SWITCHES), [messages, thread]);
  const last = messages.findLast((message) => message.role === "assistant");
  const asked = messages.findLast((message) => message.role === "user")?.id;
  const pieces = useMemo(() => chatPieces(messages, segments), [messages, segments]);
  const recent = useRecent(pieces, thread?.id ?? "", asked), start = Math.max(0, messages.findIndex((message) => message.id === recent.row));
  const view = useChatStage({
    recent, asked,
    // 바뀐 것을 한 값으로: 말 수, 마지막 말의 상태·길이·진행 과정.
    signature: `${messages.length}:${last?.state}:${last?.text.length}:${last?.activity?.tools}:${last?.activity?.notes.length}:${last?.activity?.steps?.length}:${last?.activity?.stepOffset ?? 0}:${last?.activity?.asks?.length}:${last?.activity?.rateLimit?.since ?? ""}:${last?.activity?.rateLimit?.resetsAt ?? ""}`,
    mark: `${messages.filter((message) => message.role === "assistant" && message.state !== "working").length}:${last?.activity?.asks?.length ?? 0}:${last?.activity?.rateLimit ? 1 : 0}`,
  });

  // 편집기가 자체 드롭을 처리하기 전에 이 창의 트리에서 시작한 끌기만 받는다.
  return <div className="chat-stage" ref={view.stage}
    onDragOverCapture={(event) => {
      if (!treeDrag || !event.dataTransfer.types.includes(CHAT_TREE_DRAG)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
    }}
    onDropCapture={(event) => {
      if (!treeDrag || !event.dataTransfer.types.includes(CHAT_TREE_DRAG)) return;
      event.preventDefault();
      event.stopPropagation();
      onTreeDrop(treeDrag);
    }}>
    <div className="chat-scroll" ref={view.scroller} onScroll={view.onScroll} onFocus={view.onFocus} tabIndex={-1}>
      <div className="chat-column" role="log" aria-label="대화 내용" aria-live="polite">
        {recent.more && <EarlierLine />}
        {loading ? <div className="chat-empty chat-empty-inline"><span>불러오는 중…</span></div>
          : draft ? <div className="chat-welcome">
            <BotMark id={relayBotId} agent={bot.agent} size={44} />
            <strong>{bot.name ? `${bot.name}에게 무엇을 맡길까요?` : `${space ?? "스페이스"}에서 무엇을 할까요?`}</strong>
            <span>{space && !bot.name ? "아래에서 보낼 봇을 고른 뒤 할 말을 적어 보내면 새 채팅이 시작됩니다." : space ? `${space} 스페이스의 새 채팅입니다. 아래에 할 말을 적어 보내면 시작됩니다.` : "아래에 할 말을 적어 보내면 새 채팅이 시작됩니다."}</span>
            <ul className="chat-tips" aria-label="할 수 있는 일">
              {relayBotId && <li><Slash aria-hidden="true" />스킬·명령 부르기</li>}
              <li><AtSign aria-hidden="true" />파일 가리키기</li>
              <li><Plus aria-hidden="true" />메모·파일 붙이기</li>
              <li><ImageIcon aria-hidden="true" />그림 붙여 넣기</li>
              <li><Table2 aria-hidden="true" />표·다이어그램으로 답</li>
            </ul>
          </div>
          : messages.slice(start).map((message, index) => {
            const segment = segments.get(message.id), since = index ? undefined : recent.since;
            const line = switches.find((item) => item.messageId === message.id);
            return <Fragment key={message.id}>
              {line && <SwitchLine item={line} reply={messages.find((item) => item.id === line.replyId)} />}
              {segment && message.role === "user" && stepsSince(segment.steps, segment.from, since).steps.length > 0 && <div className="chat-activity chat-before-steer">
                <div className="chat-msg-head"><BotMark id={replyBotId(thread, segment.reply)} engine={segment.reply.engine} agent={bot.agent} size={30} />
                  <span className="chat-msg-name">{segment.reply.botName ?? (thread?.spaceId ? "봇" : bot.name)}</span>
                  {segment.reply.engine && <span className="chat-msg-engine">{NATIVE_BOT_ENGINE_LABELS[segment.reply.engine]}</span>}
                </div>
                <ActivitySteps steps={segment.steps} saved={segment.saved} from={segment.from} since={since} deviceId={segment.reply.deviceId ?? thread?.deviceId} />
              </div>}
              <MessageView segment={segment} since={since} message={message} bot={bot} last={message === last} thread={thread} relayBotId={relayBotId} />
            </Fragment>;
          })}
      </div>
      {!loading && <SwitchStatus switches={switches} />}
    </div>
    <div className="chat-fade" aria-hidden="true"><i /><i /><i /></div>
    <ChatJump view={view} />
    <div className="chat-dock" ref={view.dock}>{children}</div>
    {treeDrag && <div className="chat-drop chat-tree-drop" aria-hidden="true"><span><Upload />{treeDrag.length > 1 ? `선택한 항목 ${treeDrag.length}개 넣기` : treeDrag[0]!.kind === "directory" ? "폴더 경로 넣기" : peerPath(treeDrag[0]!.path) ? "파일 경로 넣기" : "파일 첨부하기"}</span></div>}
  </div>;
}

/** 앞의 대화가 더 있음을 알린다. 가까이 오면 저절로 이어 그리므로 누를 것은 없다. */
export const EarlierLine = () => <div className="chat-earlier" aria-hidden="true">이전 대화를 불러오는 중…</div>;

export function ChatJump({ view }: { view: ReturnType<typeof useChatStage> }) {
  const { box, value: fresh, leaving } = usePresence(view.away || view.fresh ? view.fresh : null, enter, exit);
  if (fresh === null) return null;
  const label = fresh ? "새 답 보기" : "맨 아래로";
  return <div className="chat-jump-wrap" ref={box} inert={leaving}>
    <button type="button" className="chat-jump material-control" data-fresh={fresh || undefined} aria-label={label} data-tooltip={label} onClick={view.toEnd}>
      <MessageSquareDot className="chat-jump-reply" aria-hidden="true" /><ArrowDown aria-hidden="true" />
    </button>
  </div>;
}

/** 내부 주소는 답변 본문에서 처리한다. 이 PC의 파일만 뷰어로 넘긴다. */
function openReplyLink(url: string) {
  if (reservedMemoLink(url)) return;
  const filePath = localPathOfUrl(url);
  if (filePath) openLocalFile(filePath);
}

function ReplyCodeBlock({ node }: NodeViewProps) {
  return <NodeViewWrapper className="chat-code-block">
    <NodeViewContent<"pre"> as="pre" data-language={node.attrs.language || undefined} />
    <CopyMessage text={node.textContent} kind="code" />
  </NodeViewWrapper>;
}

// 답은 메모 창과 같은 서식으로 그린다(표·코드 강조·mermaid·수식·알림 상자·그림). 상대 주소의 그림은 어디를 가리키는지 알 수 없어 그리지 않는다.
const replyExtensions = () => markdownExtensions({
  codeBlockView: ReactNodeViewRenderer(ReplyCodeBlock, { contentDOMElementTag: "code" }),
  resolve: (url, kind) => (kind === "link" ? url : null), openLink: openReplyLink,
  internalLink: (url) => reservedMemoLink(url) ? (memoLinkOf(url)?.kind === "folder" ? "폴더 열기" : "메모 열기") : null,
}, "");

/** 봇의 답 한 편. 글이 같으면 다시 그리지 않는다(목록이 1초마다 새로 그려져도 그림과 펼친 접기가 유지된다). */
const ReplyBody = memo(function ReplyBody({ text, deviceId }: { text: string; deviceId?: string }) {
  const content = useMemo(() => resolveLocalPaths(text, deviceId), [text, deviceId]);
  const context = useMessageMenu(text, deviceId, follow);
  const [failure, setFailure] = useState<{ url: string; retry: boolean } | null>(null);
  const pending = useRef<{ url: string } | null>(null);
  useEffect(() => () => { pending.current = null; }, [content]);
  // 편집기마다 새 확장 묶음을 쓴다. 나눠 쓰면 편집기를 만들 때마다 문법 규칙이 한곳에 쌓여, 오래 볼수록 느려지고 메모리가 는다.
  const extensions = useMemo(replyExtensions, [content]);
  const editor = useEditor({
    extensions, content, contentType: "markdown", editable: false, injectCSS: false, immediatelyRender: true, shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: "note-prose chat-prose" } },
  }, [content]);
  // 코드 블록은 React 포털에서 그려져 EditorContent의 합성 이벤트를 거치지 않는다.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const root = editor.view.dom;
    const show = (event: MouseEvent) => context.openAt(event, root);
    root.addEventListener("contextmenu", show, true);
    return () => root.removeEventListener("contextmenu", show, true);
  }, [editor, context.openAt]);
  async function follow(url: string) {
    if (pending.current?.url === url) return;
    const request = pending.current = { url };
    const view = useChat.getState().view;
    setFailure(null);
    const target = memoLinkOf(url);
    const result = target ? await checkNoteLink(target.id, target.kind) : "missing";
    if (pending.current !== request) return;
    pending.current = null;
    if (view !== useChat.getState().view || !editor || editor.isDestroyed || !editor.view.dom.getClientRects().length) return;
    if (target && result === "ok") openNote(target.id);
    else setFailure({ url, retry: result === "offline" });
  }
  return <>
    <EditorContent editor={editor} className="chat-reply" onClick={context.enlarge}
      onClickCapture={(event) => {
        const url = (event.target as Element).closest<HTMLAnchorElement>("a[data-internal-link]")?.dataset.internalLink;
        if (url) { event.preventDefault(); event.stopPropagation(); void follow(url); }
      }} />
    {context.menu}
    {failure && <div className="chat-link-failure" role="status">
      {failure.retry ? <>연결을 확인한 뒤 다시 시도해 주세요.<button type="button" onClick={() => void follow(failure.url)}>다시 시도</button></> : "이 메모를 열 수 없어요."}
    </div>}
  </>;
});

/** 도구 이름으로 고르는 작은 그림. 이름은 봇을 돌리는 에이전트마다 다르므로 머리 낱말로 가린다. */
const TOOL_ICONS: Array<[RegExp, LucideIcon]> = [
  [/^(bash|shell|terminal|exec|powershell|run|command)/i, SquareTerminal],
  [/^(write|edit|multiedit|apply|patch|notebook|create|str_replace)/i, Pencil],
  [/^(read|view|cat|open)/i, FileText],
  [/^(grep|glob|search|find|ls|list|toolsearch)/i, Search],
  [/^(web|fetch|browser|http)/i, Globe],
  [/^(task|agent|skill|workflow)/i, Sparkles],
];
const toolIcon = (name: string) => TOOL_ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? Wrench;

const TOOL_STATE: Record<ChatStepState, string> = { running: "실행 중", done: "끝남", failed: "실패" };

function PlainStepNote({ text, deviceId }: { text: string; deviceId?: string }) {
  const context = useMessageMenu(text, deviceId);
  return <div className="chat-step-note chat-plain-note" onContextMenu={event => context.openAt(event, event.currentTarget)}>{text}{context.menu}</div>;
}

/** 긴 대화에서 한 줄짜리 설명마다 편집기를 만들지 않는다. 서식이나 경로가 있으면 답과 같은 Markdown으로 그린다. */
const StepNote = memo(function StepNote({ text, deviceId }: { text: string; deviceId?: string }) {
  if (plainNote(text)) return <PlainStepNote text={text} deviceId={deviceId} />;
  return <div className="chat-step-note"><ReplyBody text={text} deviceId={deviceId} /></div>;
});

/** since번 걸음부터만 남긴다. 없으면 그대로다. */
function stepsSince(steps: readonly ChatStep[], from: number, since: number | undefined) {
  if (since === undefined) return { steps, from };
  const skip = steps.findIndex((step, index) => (step.index ?? from + index) >= since);
  return skip < 0 ? { steps: [], from: since } : { steps: steps.slice(skip), from: from + skip };
}

/** 도구 호출과 중간 글을 일어난 순서대로 보인다. from은 첫 걸음이 처음부터 몇 번째인지다. since가 있으면 그 앞의 걸음은 아직 그리지 않는다. */
function ActivitySteps({ steps: all, saved: kept, from: begin, since, deviceId }: { steps: readonly ChatStep[]; saved?: string[]; from: number; since?: number; deviceId: string | undefined }) {
  const { steps, from } = useMemo(() => stepsSince(all, begin, since), [all, begin, since]), saved = since === undefined ? kept : undefined;
  const drawn = useRef<StepRun[]>([]);
  const runs = useMemo(() => (drawn.current = stepRuns(steps, from, drawn.current)), [steps, from]);
  return <ol className="chat-steps" aria-label="진행 과정">
    {saved?.length ? <li className="chat-step">이전 버전에 남은 설명 · 질문과의 순서는 기록되지 않았습니다.</li> : null}
    {saved?.map((text, i) => <li key={`saved-${i}`} className="chat-step" data-kind="note"><StepNote text={text} deviceId={deviceId} /></li>)}
    {runs.map((run) => run.kind === "images"
      ? <li key={run.key} className="chat-step" data-kind="images"><ViewedImages ids={run.ids} action={run.action} deviceId={deviceId} /></li>
      : run.kind === "tools"
      ? <li key={run.key} className="chat-step" data-kind="tools"><ToolSteps items={run.items} /></li>
      : run.kind === "note"
        ? <li key={run.key} className="chat-step" data-kind="note"><StepNote text={run.text} deviceId={deviceId} /></li>
        : <li key={run.key} className="chat-step" data-kind="error">{run.text}</li>)}
  </ol>;
}

function ViewedImages({ ids, action, deviceId }: { ids: string[]; action: string; deviceId?: string }) {
  return <details className="chat-tool-group chat-viewed" open>
    <summary><ImageIcon aria-hidden="true" />이미지 {ids.length}개 {action}함<ChevronDown aria-hidden="true" /></summary>
    <div className="chat-viewed-list">
      {ids.map((id, index) => <ViewedImage key={`${id}-${index}`} id={id} name={`${action}한 이미지 ${index + 1}`} deviceId={deviceId} />)}
    </div>
  </details>;
}

function ViewedImage({ id, name, deviceId }: { id: string; name: string; deviceId?: string }) {
  const [failed, setFailed] = useState(false);
  const src = `/api/v1/chats/uploads/${id}` + (deviceId ? `?device=${encodeURIComponent(deviceId)}` : "");
  const picture = { src, name, deviceId };
  return <button type="button" className="chat-viewed-image" aria-label={`${picture.name} ${failed ? "다시 불러오기" : "크게 보기"}`}
    data-tooltip={failed ? "다시 불러오기" : "크게 보기"}
    onClick={() => failed ? setFailed(false) : useLightbox.getState().show(picture)}
    onContextMenu={event => {
      if (failed) return;
      event.preventDefault();
      event.stopPropagation();
      useImageMenu.getState().open({ picture, x: event.clientX, y: event.clientY });
    }}>
    {failed ? <><RefreshCw size={15} aria-hidden="true" />다시 불러오기</> : <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />}
  </button>;
}

/** 연속한 도구만 접는다. 새 걸음이 추가돼도 사용자가 펼친 묶음은 그대로 둔다. */
function ToolSteps({ items }: { items: ToolRun[] }) {
  const count = items.reduce((sum, item) => sum + item.count, 0);
  const failed = items.filter((item) => item.state === "failed").reduce((sum, item) => sum + item.count, 0);
  const running = items.some((item) => item.state === "running");
  return <details className="chat-tool-group">
    <summary>
      <ChevronDown aria-hidden="true" />도구 {count}회
      {running && <span className="chat-tool-spin" role="img" aria-label="실행 중" />}
      {failed > 0 && <span className="chat-tool-failed">실패 {failed}회</span>}
    </summary>
    <div className="chat-tool-items" data-detailed={items.some((tool) => tool.detail) || undefined}>
      {items.map((tool, at) => {
        const Icon = toolIcon(tool.name);
        const chip = <span key={at} className="chat-tool" data-state={tool.state} data-tooltip={tool.state ? `${tool.name} · ${TOOL_STATE[tool.state]}` : tool.name}>
          <Icon aria-hidden="true" /><span className="chat-tool-name">{tool.name}</span>
          {tool.count > 1 && <span className="chat-tool-count">×{tool.count}</span>}
          {tool.state === "running" && <span className="chat-tool-spin" role="img" aria-label="실행 중" />}
          {tool.state === "failed" && <span className="chat-tool-failed">실패</span>}
        </span>;
        return tool.detail ? <span key={at} className="chat-tool-line">{chip}<code className="chat-tool-detail" data-tooltip={tool.detail}>{tool.detail}</code></span> : chip;
      })}
    </div>
  </details>;
}

function Thinking() {
  return <span>생각 중<span className="chat-typing"><i>.</i><i>.</i><i>.</i></span></span>;
}

/** 공개한 글은 답변 본문과 함께 남긴다. 도구 그룹만 개별로 접을 수 있다. */
function Activity({ message, pending, segment, since, deviceId }: { message: ChatMessage; pending: boolean; segment?: Segment; since?: number; deviceId: string | undefined }) {
  const activity = message.activity;
  const { steps, saved } = useMemo(() => segment ?? chatProgress(activity), [activity, segment]);
  const from = segment?.from ?? activity?.stepOffset ?? 0;
  if (!pending && !steps.length && !saved && (segment || !activity?.tools)) return null;

  const queued = pending && Boolean(activity?.queued);
  const asks = activity?.asks ?? [];
  const label = activity?.rateLimit ? "사용량 한도 대기 중 · 자동 재시작 대기" : queued ? "차례를 기다리는 중"
    : asks.some((ask) => ask.kind === "question") ? "답변을 기다리는 중" : asks.length ? "허락을 기다리는 중"
    : activity?.tools ? `작업 중 · 도구 ${activity.tools}회${activity.lastTool ? ` (${activity.lastTool})` : ""}` : <Thinking />;

  return <div className={pending ? "chat-activity chat-pending" : "chat-activity"} data-queued={queued || undefined}>
    {(steps.length > 0 || saved) && <ActivitySteps steps={steps} saved={saved} from={from} since={since} deviceId={deviceId} />}
    {pending ? <>
      <div className="chat-status">
        <span className="chat-activity-label">{label}</span>
        <span aria-hidden="true">· {elapsed(message.createdAt)}</span>
      </div>
      {queued && activity?.waiting && <p className="chat-pending-note">{activity.waiting}</p>}
      {activity?.guide && <p className="chat-pending-note">
        기본 스킬 전달 · {activity.guide.memory
          ? `봇 기억 ${activity.guide.bot}건 · 프로젝트 ${activity.guide.project}건 · 대화방 ${activity.guide.room}건`
          : "기억 끔"}
        {activity.guide.incomplete && " · 일부 기억을 읽지 못했습니다"}
      </p>}
    </> : !steps.length && <span>도구 {activity?.tools}회</span>}
  </div>;
}

/** 물음의 답과 끝을 모르는 답의 확인을 보내는 길. 채팅은 제 스토어로 보내고, 대화방은 그 봇의 이 방 실행 채팅으로 보낸다(messenger-window.tsx). */
export type ReplyActions = { answer(threadId: string, input: ChatAnswerInput): Promise<boolean>; resolve(threadId: string, action: "recheck" | "acknowledge"): Promise<boolean> };
const CHAT_ACTIONS: ReplyActions = { answer: (id, input) => useChat.getState().answer(id, input), resolve: (id, action) => useChat.getState().resolve(id, action) };
export const ReplyVia = createContext<ReplyActions>(CHAT_ACTIONS);

const ANSWER_LABEL: Record<ChatAnswer, string> = { allow: "허락", always: "늘 허락", deny: "거절" };

/** 물음이 저절로 닫히기까지 남은 시간. 닫힐 때를 모르는 물음(옛 실행)에는 보이지 않는다. */
function AskLeft({ ask }: { ask: ChatAsk }) {
  useSeconds(ask.expiresAt !== undefined);
  if (ask.expiresAt === undefined) return null;
  const seconds = Math.max(0, Math.ceil((ask.expiresAt - Date.now()) / 1000));
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <span className="chat-ask-left" data-soon={seconds <= 60 || undefined} data-tooltip={ask.kind === "question" ? "이 시간이 지나면 답 없이 넘어갑니다." : "이 시간이 지나면 거절한 것으로 넘어갑니다."}>
    <Clock aria-hidden="true" />{seconds > 0 ? <>남은 시간 <time>{text}</time></> : "시간이 지났습니다"}</span>;
}

/** 봇이 허락을 묻는 도구 호출 하나. 무엇을 하려는지 보이고, 허락하거나 거절하면 봇이 이어서 한다. */
function AskCard({ ask, threadId, engine, always }: { ask: ChatAsk; threadId: string; engine: NativeBotEngine | null; always: boolean }) {
  const [busy, setBusy] = useState<ChatAnswer | null>(null);
  const via = useContext(ReplyVia);
  const Icon = toolIcon(ask.tool);
  // Codex의 허락은 그 명령 한 번에만 통한다. 허락하면 샌드박스 밖에서 실행되므로 그 뜻을 카드에 적는다.
  const once = engine === "codex";
  const answer = async (value: ChatAnswer) => {
    setBusy(value);
    if (!await via.answer(threadId, { ask: ask.id, answer: value })) setBusy(null);
  };
  return <li className="chat-ask" data-kind="approval">
    <div className="chat-ask-head"><ShieldQuestion aria-hidden="true" /><strong>{engine ? `${NATIVE_BOT_ENGINE_LABELS[engine]}에 허락이 필요합니다` : "허락이 필요합니다"}</strong>
      <span className="chat-tool"><Icon aria-hidden="true" /><span className="chat-tool-name">{ask.tool}</span></span></div>
    {ask.reason && <p className="chat-ask-reason"><span>봇의 설명</span>{ask.reason}</p>}
    {ask.detail && <pre className="chat-ask-detail" tabIndex={0} aria-label="하려는 일">{ask.detail}</pre>}
    {once && <p className="chat-ask-note">허락하면 이 명령을 샌드박스 밖에서 한 번 실행합니다. 샌드박스 안에서 할 수 있는 일은 묻지 않고 진행합니다.</p>}
    <div className="chat-ask-actions">
      {always && ask.rule && <Button type="button" variant="outline" size="sm" className="chat-ask-always" disabled={Boolean(busy)} title={`봇 설정의 허락한 명령에 ${ask.rule} 을 더합니다.`} onClick={() => void answer("always")}><span>늘 허락</span><code>{ask.rule}</code></Button>}
      <AskLeft ask={ask} />
      <span className="chat-ask-spacer" />
      <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void answer("deny")}>{ANSWER_LABEL.deny}</Button>
      <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void answer("allow")}>{once ? "한 번 허락" : ANSWER_LABEL.allow}</Button>
    </div>
  </li>;
}

const OTHER = "other";

/** 봇이 묻는 질문 하나. 선택지 하나를 고르거나 직접 적어 보내고, 답하지 않으려면 건너뛴다. 건너뛰면 봇은 지금 아는 것으로 이어 간다. */
function QuestionCard({ ask, threadId, engine }: { ask: ChatAsk; threadId: string; engine: NativeBotEngine | null }) {
  const question = ask.questions?.[0];
  const [picked, setPicked] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState<"send" | "skip" | null>(null);
  const via = useContext(ReplyVia);
  if (!question) return null;
  const free = question.allowOther || !question.options.length;
  const typed = other.trim();
  // 선택지가 없으면 적는 칸뿐이다. 따로 고르지 않아도 적은 글이 답이다.
  const writing = free && (picked === OTHER || !question.options.length);
  const chosen: ChatQuestionAnswer | null = writing ? (typed ? { optionIds: [], other: typed } : null) : picked ? { optionIds: [picked] } : null;
  const act = async (kind: "send" | "skip") => {
    if (kind === "send" && !chosen) return;
    setBusy(kind);
    const sent = await via.answer(threadId, kind === "skip" ? { ask: ask.id, kind: "question", cancelled: true } : { ask: ask.id, kind: "question", answers: { [question.id]: chosen! } });
    if (!sent) setBusy(null);
  };
  const name = `${ask.id}-${question.id}`;
  return <li className="chat-ask" data-kind="question">
    <form onSubmit={(event) => { event.preventDefault(); void act("send"); }}>
      <div className="chat-ask-head"><MessageCircleQuestionMark aria-hidden="true" /><strong>{engine ? `${withParticle(NATIVE_BOT_ENGINE_LABELS[engine], "이", "가")} 확인을 요청했습니다` : "확인을 요청했습니다"}</strong>
        {question.header && <span className="chat-question-tag">{question.header}</span>}</div>
      <fieldset className="chat-question" disabled={Boolean(busy)}>
        <legend>{question.question}</legend>
        {question.options.map((option) => <label key={option.id} className="chat-question-option" data-picked={picked === option.id || undefined}>
          <input type="radio" name={name} value={option.id} checked={picked === option.id} onChange={() => setPicked(option.id)} />
          <span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span>
        </label>)}
        {free && question.options.length > 0 && <label className="chat-question-option" data-picked={picked === OTHER || undefined}>
          <input type="radio" name={name} value={OTHER} checked={picked === OTHER} onChange={() => setPicked(OTHER)} />
          <span><b>직접 입력</b></span>
        </label>}
        {writing && <textarea className="chat-question-other" rows={2} maxLength={MAX_CHAT_ASK_OTHER} autoFocus={question.options.length > 0} value={other} placeholder="답을 적어 주세요"
          aria-label="직접 입력한 답" onChange={(event) => setOther(event.target.value)} />}
      </fieldset>
      <div className="chat-ask-actions">
        <AskLeft ask={ask} />
        <span className="chat-ask-spacer" />
        <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} title="답하지 않고 넘어갑니다. 봇은 지금 아는 것으로 이어 갑니다." onClick={() => void act("skip")}>건너뛰기</Button>
        <Button type="submit" size="sm" disabled={Boolean(busy) || !chosen}>답변 보내기</Button>
      </div>
    </form>
  </li>;
}

/** 거부된 명령을 그 봇의 허락 목록에 더하는 단추. 이미 허락했으면 그렇게 보인다. */
function AllowRule({ botId, rule }: { botId: string; rule: string }) {
  const allowed = useNativeBots((state) => state.items.find((item) => item.id === botId)?.allowedTools.includes(rule) ?? false);
  const [busy, setBusy] = useState(false);
  if (allowed) return <span className="chat-allowed"><Check aria-hidden="true" />허락함</span>;
  const allow = async () => {
    setBusy(true);
    try { await useNativeBots.getState().allow(botId, rule); } catch (error) { useChat.getState().say(errorText(error)); } finally { setBusy(false); }
  };
  return <Button type="button" variant="outline" size="xs" disabled={busy} title={`봇 설정의 허락한 명령에 ${rule} 을 더합니다. 다음 말부터 적용됩니다.`} onClick={() => void allow()}>이 명령 허락</Button>;
}

function MissedSteers({ message }: { message: ChatMessage }) {
  const missed = message.activity?.missedSteers ?? 0;
  if (!missed) return null;
  return <div className="chat-error" role="alert" data-tone="warn">
    <AlertTriangle aria-hidden="true" />
    <span>{missed > 1 ? `추가 메시지 ${missed}건을` : "추가 메시지를"} 전달하지 못했습니다. 작업이 끝났거나 입력이 거절되었으니 다시 보내 주세요.</span>
  </div>;
}

/** 끝난 답 아래: 권한이 없어 거부된 것(바로 허락할 수 있다)과 그 차례의 수치. */
function RunFooter({ message, relayBotId, shown }: { message: ChatMessage; relayBotId: string | null; shown: boolean }) {
  // 봇 설정의 허락한 명령은 봇의 원래 에이전트에서만 쓴다. 다른 에이전트가 거부당한 것을 거기에 더하지 않는다.
  const own = useNativeBots((state) => !message.engine || state.items.find((item) => item.id === relayBotId)?.engine === message.engine);
  const stats = message.activity?.stats;
  const denials = useMemo(() => {
    const seen = new Set<string>();
    return (message.activity?.denials ?? []).filter((item) => { const key = `${item.tool}\n${item.detail ?? ""}\n${item.rule ?? ""}`; if (seen.has(key)) return false; seen.add(key); return true; });
  }, [message.activity?.denials]);
  const cost = costText(stats?.costUsd);
  const facts = stats ? [stats.turns ? `차례 ${stats.turns}회` : null, cost ? `추정 ${cost}` : null, durationText(stats.durationMs), shown ? null : stats.model ?? null].filter(Boolean) : [];
  if (!denials.length && !facts.length) return null;
  return <>
    {denials.length > 0 && <div className="chat-denials" role="group" aria-label="이번에 거부된 것">
      <div className="chat-denials-head"><ShieldAlert aria-hidden="true" /><strong>이번에 거부된 것</strong><span>허락되지 않아 하지 못했습니다.</span>
        {relayBotId && <button type="button" className="chat-denials-link" onClick={() => useBotDialog.getState().open({ mode: "edit", id: relayBotId })}>봇 설정</button>}</div>
      <ul>{denials.map((item, index) => {
        const Icon = toolIcon(item.tool);
        return <li key={index}><span className="chat-tool" data-state="failed"><Icon aria-hidden="true" /><span className="chat-tool-name">{item.tool}</span></span>
          {item.detail && <code className="chat-tool-detail" data-tooltip={item.detail}>{item.detail}</code>}
          {item.rule && relayBotId && own && <AllowRule botId={relayBotId} rule={item.rule} />}</li>;
      })}</ul>
    </div>}
    {facts.length > 0 && <p className="chat-stats" data-tooltip="이 답을 만드는 데 든 것. 비용은 에이전트가 어림한 값입니다.">{facts.join(" · ")}</p>}
  </>;
}

/** 다음에 에이전트를 바꿀 때 꼭 넘길 말로 고정한다. 넘길 자리가 모자라도 고정한 말은 먼저 담긴다. */
function PinButton({ threadId, message, busy }: { threadId: string; message: ChatMessage; busy: boolean }) {
  const pinned = Boolean(message.pinned), [posting, setPosting] = useState(false);
  const toggle = async () => { setPosting(true); try { await useChat.getState().pin(threadId, message.id, !pinned); } finally { setPosting(false); } };
  return <Button type="button" variant="ghost" size="icon-xs" className="chat-copy chat-pin" aria-pressed={pinned} disabled={busy || posting} aria-label={pinned ? "고정 풀기" : "꼭 넘길 말로 고정"}
    title={busy ? "답이 끝난 뒤에 고정할 수 있습니다" : pinned ? "고정 풀기" : "꼭 넘길 말로 고정"} onClick={() => void toggle()}><Pin aria-hidden="true" /></Button>;
}

/** 사용량 한도 도달 시 자동 대기 상태와 계정 전환·다른 에이전트 인계 질의 카드. */
function RateLimitCard({ rateLimit, thread }: { rateLimit: ChatRateLimitWait; thread: ChatThread }) {
  const threadId = thread.id;
  const threadTitle = thread.title;
  const switchable = canSwitch(thread);
  const accountsView = useNativeBots((state) => state.accounts[rateLimit.engine]);
  const engines = useNativeBots((state) => state.engines);
  const nativeBots = useNativeBots((state) => state.items);
  const targets = useChat((state) => state.targets[threadId]?.data);
  const [busy, setBusy] = useState<string | null>(null);
  useSeconds(true);

  useEffect(() => {
    void useNativeBots.getState().loadAccounts(rateLimit.engine);
    if (switchable) void useChat.getState().loadTargets(threadId);
  }, [rateLimit.engine, switchable, threadId]);

  const otherAccounts = (accountsView?.accounts ?? []).filter((item) => !item.active && item.signedIn);
  const otherEngines: NativeBotEngine[] = switchable
    ? (targets?.choices ?? []).filter((item) => item.available && item.engine !== rateLimit.engine).map((item) => item.engine)
    : NATIVE_BOT_ENGINES.filter((engine) => engine !== rateLimit.engine && (engines?.find((s) => s.engine === engine)?.ok ?? false) && nativeBots.some((b) => b.enabled && b.engine === engine));

  const remainText = (() => {
    if (!rateLimit.resetsAt) return null;
    const ms = rateLimit.resetsAt * 1_000 - Date.now();
    if (ms <= 0) return "곧 재시작";
    const mins = Math.ceil(ms / 60_000);
    return mins < 60 ? `약 ${mins}분 남음` : `약 ${Math.floor(mins / 60)}시간 ${mins % 60}분 남음`;
  })();
  const resetAtText = rateLimit.resetsAt ? timeOf(rateLimit.resetsAt * 1_000) : null;

  async function switchAccount(accountId: string) {
    setBusy(`acc:${accountId}`);
    try {
      await useNativeBots.getState().selectAccount(rateLimit.engine, accountId, true);
      await useChat.getState().load(threadId, true);
    } catch (error) { useChat.getState().say(errorText(error)); }
    finally { setBusy(null); }
  }

  async function handoffTo(nextEngine: NativeBotEngine) {
    setBusy(`eng:${nextEngine}`);
    try {
      const before = useChat.getState().details[threadId]?.messages ?? [];
      await useChat.getState().stop(threadId);
      if (switchable) {
        await useChat.getState().load(threadId);
        const stopped = useChat.getState().details[threadId]?.messages.findLast((item) => item.role === "assistant");
        useRoute.getState().choose(threadId, { target: { engine: nextEngine, model: null, effort: null }, scope: { mode: "auto" } });
        if (stopped?.turnId) await useRoute.getState().retry(threadId, stopped);
        return;
      }
      const targetNative = nativeBots.find((b) => b.enabled && b.engine === nextEngine);
      const targetChatBot = targetNative && useChat.getState().bots.find((b) => b.id === `${NATIVE_ADAPTER}:${targetNative.id}`);
      if (!targetChatBot) { useChat.getState().say(`${NATIVE_BOT_ENGINE_LABELS[nextEngine]} 봇이 없습니다. 먼저 봇을 만들어 주세요.`); return; }
      const lastUser = before.findLast((item) => item.role === "user");
      useChat.getState().draft(targetChatBot);
      await useChat.getState().send(
        lastUser?.text || "이전 대화에서 이어서 작업을 계속해 주세요.",
        [{ kind: "chat", id: threadId, name: threadTitle }],
      );
    } catch (error) { useChat.getState().say(errorText(error)); }
    finally { setBusy(null); }
  }

  async function retryNow() {
    setBusy("retry");
    try {
      await useNativeBots.getState().resumeRateLimit({ threadId });
      await useChat.getState().load(threadId, true);
    } catch (error) { useChat.getState().say(errorText(error)); }
    finally { setBusy(null); }
  }

  return <div className="chat-ratelimit" role="region" aria-label="사용량 한도 대기">
    <div className="chat-ratelimit-head">
      <Clock aria-hidden="true" />
      <strong>사용량 한도에 도달했습니다. 다른 에이전트에게 작업을 인계할까요?</strong>
    </div>
    <p className="chat-ratelimit-status">
      {resetAtText
        ? `기본 동작: ${resetAtText}에 토큰이 충전되면 자동으로 재시작합니다${remainText ? ` (${remainText})` : ""}.`
        : "기본 동작: 토큰이 충전되면 자동으로 재시작합니다 (2분마다 자동 확인)."}
      {rateLimit.accountLabel ? ` · 현재 계정: ${rateLimit.accountLabel}` : ""}
    </p>
    {otherAccounts.length > 0 && <div className="chat-ratelimit-group">
      <span>같은 에이전트 다른 계정으로 전환 후 즉시 재시작</span>
      <div className="chat-ratelimit-buttons">
        {otherAccounts.map((acc) => <Button key={acc.id} type="button" variant="outline" size="xs" disabled={Boolean(busy)}
          onClick={() => void switchAccount(acc.id)}><User aria-hidden="true" />{acc.label}</Button>)}
      </div>
    </div>}
    {otherEngines.length > 0 && <div className="chat-ratelimit-group">
      <span>다른 에이전트에게 작업 인계</span>
      <div className="chat-ratelimit-buttons">
        {otherEngines.map((engine) => <Button key={engine} type="button" variant="outline" size="xs" disabled={Boolean(busy)}
          onClick={() => void handoffTo(engine)}><EngineMark engine={engine} size={14} />{NATIVE_BOT_ENGINE_LABELS[engine]}에 인계</Button>)}
      </div>
    </div>}
    <div className="chat-ratelimit-foot">
      <Button type="button" variant="outline" size="xs" disabled={Boolean(busy)} onClick={() => void retryNow()}><RefreshCw aria-hidden="true" />지금 다시 시도</Button>
      <Button type="button" variant="ghost" size="xs" disabled={Boolean(busy)} onClick={() => openApp("settings", { anchor: "agent-accounts" })}>계정 설정…</Button>
      <span className="chat-ask-spacer" />
      <Button type="button" variant="ghost" size="xs" disabled={Boolean(busy)} onClick={() => void useChat.getState().stop(threadId)}>대기 취소</Button>
    </div>
  </div>;
}

/** 답이 어떻게 끝났는지 알 수 없다. 저절로 다시 실행하지 않고, 사람이 확인해야 이어서 보낼 수 있다. */
function UnsureCard({ threadId, text }: { threadId: string; text: string | null }) {
  const [busy, setBusy] = useState<"recheck" | "acknowledge" | null>(null);
  const via = useContext(ReplyVia);
  const act = async (action: "recheck" | "acknowledge") => { setBusy(action); try { await via.resolve(threadId, action); } finally { setBusy(null); } };
  return <div className="chat-unsure" role="alert">
    <CircleHelp aria-hidden="true" />
    <div><strong>결과를 확인해 주세요</strong><p>{text || "답이 어떻게 끝났는지 알 수 없습니다. 파일이 바뀌었을 수 있습니다."}</p>
      <div className="chat-unsure-actions"><Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} title="봇이 있는 PC에 다시 물어봅니다" onClick={() => void act("recheck")}><RefreshCw aria-hidden="true" />다시 확인</Button>
        <Button type="button" size="sm" disabled={Boolean(busy)} title="바뀐 것을 확인했으면 이어서 보낼 수 있게 풉니다. 다시 실행하지는 않습니다." onClick={() => void act("acknowledge")}>확인했습니다</Button></div></div>
  </div>;
}

/** 메신저 대화방에서는 봇별 진행 구간을 따로 펼친다. */
function RoomActivity({ message, steps, from, pending, history }: { message: ChatMessage; steps: ChatStep[]; from: number; pending: boolean; history: boolean }) {
  const [open, setOpen] = useState(false);
  const activity = message.activity;
  const footer = !pending && !history && Boolean(activity?.stats || activity?.denials?.length);
  const expandable = steps.length > 0 || footer;
  if (!pending && !expandable) return null;
  return <div className={pending ? "chat-activity chat-pending" : "chat-activity"} data-open={open || undefined}>
    <button type="button" className="chat-activity-toggle" aria-expanded={open} disabled={!expandable} onClick={() => setOpen(!open)}>
      {pending ? activity?.rateLimit ? "사용량 한도 대기 중" : <Thinking /> : "진행 과정"}
      <ChevronDown className="chat-activity-caret" aria-hidden="true" />
    </button>
    {open && steps.length > 0 && <ActivitySteps steps={steps} from={from} deviceId={message.deviceId} />}
    {open && footer && <RunFooter message={message} relayBotId={message.botId ?? null} shown={Boolean(message.engine)} />}
  </div>;
}

/**
 * 대화방의 봇 답 또는 다른 말 앞에서 나뉜 진행 기록. 멈추기와 물음은 실제 답에만 둔다.
 * 답한 봇의 이름과 그때의 에이전트·모델을 머리에 보이고, tag에는 매니저 표시 같은 것을 둔다. 허락과 답은 ReplyVia가 정한 길로 간다.
 */
export function RoomReply({ message, steps, from, historyAt, name, tag, actions, unsure, ownEngine }: { steps: ChatStep[]; /** 첫 걸음이 처음부터 몇 번째인지 */ from: number; historyAt?: number; message: ChatMessage; name: string; tag?: ReactNode; /** 머리 줄 끝에 두는 단추(멈추기). */ actions?: ReactNode; /** 이 답이 어떻게 끝났는지 모른다. */ unsure: boolean; /** 그 봇의 지금 에이전트. */ ownEngine: NativeBotEngine | null }) {
  const history = historyAt !== undefined;
  const pending = !history && message.state === "working";
  const engine = message.engine ?? null, askEngine = engine ?? ownEngine;
  const halted = message.error === CHAT_HALTED_TEXT || message.error === CHAT_GAVE_UP_TEXT;
  const threadId = message.threadId || null, relayBotId = message.botId ?? null;
  const at = historyAt ?? message.updatedAt;
  return <article className="chat-msg" data-message-id={history ? undefined : message.id} data-role={history ? "progress" : "assistant"} data-state={message.state} data-bot={relayBotId ?? undefined} aria-label={`${name}의 ${history ? "진행 과정" : "답"}`} aria-busy={pending || undefined}>
    <div className="chat-msg-head"><BotMark id={relayBotId} engine={askEngine} size={30} /><span className="chat-msg-name">{name}</span>
      {tag}
      {engine && <span className="chat-msg-model">{NATIVE_BOT_ENGINE_LABELS[engine]}</span>}
      {engine && !pending && !history && <span className="chat-msg-model">{message.observedModel ?? message.activity?.stats?.model ?? "기본 모델 · 확인 안 됨"}</span>}
      {!pending && <time className="chat-msg-time" dateTime={new Date(at).toISOString()}>{timeOf(at)}</time>}
      {!history && !pending && message.text && <CopyMessage text={message.text} />}
      {actions}</div>
    <RoomActivity key={pending ? "live" : "after"} message={message} steps={steps} from={from} pending={pending} history={history} />
    {!history && <SubagentLink message={message} />}
    {pending && threadId && Boolean(message.activity?.asks?.length) && <ul className="chat-asks" aria-label={message.activity!.asks!.some((ask) => ask.kind === "question") ? "답을 기다리는 물음" : "허락을 기다리는 일"}>
      {message.activity!.asks!.map((ask) => ask.kind === "question" ? <QuestionCard key={ask.id} ask={ask} threadId={threadId} engine={askEngine} />
        : <AskCard key={ask.id} ask={ask} threadId={threadId} engine={askEngine} always={!engine || !ownEngine || engine === ownEngine} />)}</ul>}
    {!history && unsure && threadId && <UnsureCard threadId={threadId} text={message.error} />}
    {!history && !pending && <>
      {message.text ? <ReplyBody text={message.text} deviceId={message.deviceId} /> : message.state === "done" ? <p className="chat-silent">봇이 답을 남기지 않았습니다.</p> : null}
      <AttachmentChips items={message.attachments} deviceId={message.deviceId} />
      {message.state === "failed" && <div className="chat-error" role={halted ? "status" : "alert"} data-tone={halted ? "stopped" : undefined}>
        {halted ? <CircleStop aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
        <span>{message.error || "답을 받지 못했습니다."}</span>
      </div>}
      <MissedSteers message={message} />
      {message.activity?.changes && <ReplyChanges message={message} deviceId={message.deviceId} />}
    </>}
  </article>;
}

// 스페이스를 옮긴 후에도 답에 적힌 봇을 우선한다. 발화자가 모호하면 에이전트만 표시한다.
function replyBotId(thread: ChatThread | undefined, reply: ChatMessage) {
  if (thread?.adapterId !== NATIVE_ADAPTER) return null;
  return reply.botId ?? (thread.spaceId ? null : nativeBotId(thread.targetId));
}

function MessageView({ message, bot, last, thread, relayBotId, segment, since }: { segment?: Segment; /** 아직 앞의 걸음을 그리지 않았으면 처음 보일 걸음의 번호. */ since?: number; message: ChatMessage; bot: Pick<ChatBot, "name" | "agent">; last: boolean; thread?: ChatThread; relayBotId: string | null }) {
  const threadId = thread?.id, switchable = canSwitch(thread), busy = Boolean(thread?.pendingTurn);
  // 답한 에이전트와 모델은 그때의 값이다. 채팅이나 봇의 지금 설정으로 바꿔 보이지 않는다.
  const engine = switchable ? message.engine ?? null : null;
  const ownEngine = useNativeBots((state) => state.items.find((item) => item.id === nativeBotId(thread?.targetId))?.engine);
  // 물음 카드는 지금 도는 에이전트의 말로 적는다. 에이전트를 바꿀 수 없는 채팅은 답에 에이전트가 적히지 않으므로 봇의 에이전트를 쓴다(Codex의 허락은 한 번만 통한다).
  const askEngine = engine ?? ownEngine ?? null;
  const unsure = message.role === "assistant" && thread?.pendingTurn?.state === "uncertain" && thread.pendingTurn.turnId === message.turnId;
  const sending = useRoute((state) => state.pending !== null);
  const pending = message.role === "assistant" && message.state === "working";
  // 사람이 멈춘 답은 오류가 아니다. 붉은 경고 대신 차분한 줄로 보인다.
  const halted = message.error === CHAT_HALTED_TEXT || message.error === CHAT_GAVE_UP_TEXT;
  useSeconds(pending);

  if (message.role === "user") return <article className="chat-msg" data-message-id={message.id} data-role="user" aria-label="내가 보낸 말">
    <AttachmentChips items={message.attachments} deviceId={message.deviceId ?? thread?.deviceId} />
    {message.text && <div className="chat-bubble-line"><CopyMessage text={message.text} kind="sent" /><UserBubble text={message.text} deviceId={message.deviceId ?? thread?.deviceId} attachments={message.attachments} paths={pathsOf(message)} relayBotId={relayBotId} /></div>}
    {message.state === "working" && <span className="chat-send-state" role="status">전송 대기 · 현재 작업이 끝나면 전달됩니다</span>}
    {message.state === "failed" && <span className="chat-send-state" role="alert">미전송 · {message.error}</span>}
    {message.state === "done" && message.delivered === false && message.error && <span className="chat-send-state" data-tone="warn" role="status">전달 미확인 · {message.error}</span>}
    <div className="chat-sent-meta">
      <time className="chat-msg-time" dateTime={new Date(message.createdAt).toISOString()}>{timeOf(message.createdAt)}</time>
    </div>
  </article>;

  // 스페이스의 채팅은 답마다 봇이 다를 수 있다. 그때 답한 봇의 이름을 앞에, 에이전트는 그 뒤에 보인다.
  const spoke = message.botName ?? (thread?.spaceId ? "봇" : bot.name);
  // 복사·인용에는 합친 답을 쓰고 채팅에는 앞에서 읽은 답과 이어지는 부분만 그린다.
  const answer = message.text.slice(message.activity?.shownReplyChars ?? 0);
  return <article className="chat-msg" data-message-id={message.id} data-role="assistant" data-state={message.state} aria-label={`${spoke}의 답`} aria-busy={pending || undefined}>
    <div className="chat-msg-head"><BotMark id={replyBotId(thread, message)} engine={engine} agent={bot.agent} size={30} /><span className="chat-msg-name">{spoke}</span>
      {engine && <span className="chat-msg-engine">{NATIVE_BOT_ENGINE_LABELS[engine]}</span>}
      {engine && !pending && <span className="chat-msg-model">{message.observedModel ?? message.activity?.stats?.model ?? "기본 모델 · 확인 안 됨"}</span>}
      {!pending && <time className="chat-msg-time" dateTime={new Date(message.updatedAt).toISOString()}>{timeOf(message.updatedAt)}</time>}
      {!pending && message.text && <CopyMessage text={message.text} />}
      {switchable && threadId && message.state === "done" && message.text && <PinButton threadId={threadId} message={message} busy={busy} />}</div>
    <Activity message={message} pending={pending} segment={segment} since={since} deviceId={message.deviceId ?? thread?.deviceId} />
    {!last && <SubagentLink message={message} />}
    {pending && thread && message.activity?.rateLimit && <RateLimitCard rateLimit={message.activity.rateLimit} thread={thread} />}
    {pending && threadId && Boolean(message.activity?.asks?.length) && <ul className="chat-asks" aria-label={message.activity!.asks!.some((ask) => ask.kind === "question") ? "답을 기다리는 물음" : "허락을 기다리는 일"}>
      {message.activity!.asks!.map((ask) => ask.kind === "question" ? <QuestionCard key={ask.id} ask={ask} threadId={threadId} engine={askEngine} />
        : <AskCard key={ask.id} ask={ask} threadId={threadId} engine={askEngine} always={!engine || !ownEngine || engine === ownEngine} />)}</ul>}
    {!pending && <>
      {answer ? <ReplyBody text={answer} deviceId={message.deviceId ?? thread?.deviceId} /> : !message.text && message.state === "done" ? <p className="chat-silent">봇이 답을 남기지 않았습니다.</p> : null}
      {unsure && threadId ? <UnsureCard threadId={threadId} text={message.error} /> : message.state === "failed" && <div className="chat-error" role={halted ? "status" : "alert"} data-tone={halted ? "stopped" : undefined}>
        {halted ? <CircleStop aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
        <span>{message.error || "답을 받지 못했습니다."}</span>
        {last && threadId && <Button type="button" variant="outline" size="xs" disabled={sending} onClick={() => void (switchable ? useRoute.getState().retry(threadId, message) : useChat.getState().retry(threadId))}><RotateCcw aria-hidden="true" />다시 보내기</Button>}
      </div>}
      <MissedSteers message={message} />
      {message.activity?.changes && <ReplyChanges message={message} deviceId={message.deviceId ?? thread?.deviceId} />}
      <RunFooter message={message} relayBotId={relayBotId} shown={Boolean(engine)} />
    </>}
  </article>;
}
