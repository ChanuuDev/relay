import { Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent, type SyntheticEvent } from "react";
import { create } from "zustand";
import { EditorContent, useEditor } from "@tiptap/react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, AtSign, Bot, Check, ChevronDown, CircleHelp, CircleStop, Copy, ExternalLink, FileText, Globe, Image as ImageIcon, MonitorOff, Pin, Plus, Table2, MessagesSquare, Pencil, RefreshCw, RotateCcw, Search, Settings2, ShieldAlert, ShieldQuestion, Slash, Sparkles, Square, SquarePen, SquareTerminal, Trash2, Upload, Wrench, type LucideIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { CHAT_GAVE_UP_TEXT, CHAT_HALTED_TEXT, chatCommandName, chatCommandTokens, chatMentionTokens, chatStepsOf, chatSwitches, chatTrigger, MAX_CHAT_ATTACHMENTS, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_OBJECTS, relativeTime, type ChatAnswer, type ChatAsk, type ChatContext, type ChatStep, type ChatStepState, type ChatSwitch, type NativeBotEngine } from "@relay/core";
import { Window } from "../desktop/window";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { providerIcon } from "../../lib/planner";
import { openApp } from "../../lib/app-intent";
import { browserMode } from "../../lib/browser-mode";
import { touchScreen } from "../../lib/touch";
import { openLocalFile } from "../../lib/chat-open";
import { localPathOfUrl, resolveLocalPaths } from "../../lib/chat-markdown";
import { pictureName, useLightbox } from "../../lib/chat-lightbox";
import { markdownExtensions } from "./markdown";
import { AttachMenu, AttachmentChips, attachmentKey, uploadAttachments, uploadFilesOf } from "./chat-attach";
import { agentProvider, groupThreads, useChat, type ChatAttachment, type ChatBot, type ChatGroup, type ChatMessage, type ChatThread, type ChatTune } from "../../lib/chat";
import { canConfigureBots, costText, durationText, effortsOf, errorText, NATIVE_ADAPTER, nativeBotId, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { commandToken, fileToken, folderToken, insertToken, rememberCommand, withoutMention } from "../../lib/chat-complete";
import { commandsKey, useChatCommands, type CommandOwner } from "../../lib/chat-commands";
import { canSwitch, useRoute, useRouteOf } from "../../lib/chat-route";
import { AgentSelect, EngineMark, RouteStrip, SCOPE_LABELS } from "./chat-agent-select";
import { excludedText, HandoffPreview } from "./chat-handoff-preview";
import { ChatComplete, type CompleteHandle, type CompletePick } from "./chat-complete";
import { BotSettingsDialog, type BotSettingsTarget } from "./chat-bot-settings";
import { ChatLightbox } from "./chat-lightbox";
import { ContextRing, EffortSelect, ModelSelect, UsageMeter } from "./chat-meters";

// 원격 서버와 PC를 거치는 화면(브라우저 모드)은 조금 천천히 묻는다.
const LIST_POLL_MS = browserMode ? 4_000 : 3_000;
const WORKING_POLL_MS = browserMode ? 1_800 : 1_200;
const BOTS_POLL_MS = 20_000;

/** 창이 열려 있는 동안 목록·봇·보고 있는 채팅을 주기적으로 맞춘다. 답을 기다리는 채팅이 있으면 더 자주 묻는다. */
function useChatPolling() {
  useEffect(() => {
    let stopped = false;
    let busy = false;
    let askingBots = false;
    let listAt = 0;
    let botsAt = 0;
    let detailAt = 0;
    let lost = false;
    let pc: string | undefined;
    const tick = async () => {
      if (stopped || busy || document.hidden) return;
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
        if (state.status === "ready" && (lost || (pc !== undefined && state.pc?.id !== pc))) botsAt = 0;
        lost = state.status !== "ready" && state.status !== "loading";
        pc = state.pc?.id ?? pc;
        if (now - listAt >= (state.status === "unavailable" ? 15_000 : waiting && !apart ? WORKING_POLL_MS : LIST_POLL_MS)) { listAt = now; jobs.push(state.refresh()); }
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
    const timer = setInterval(() => void tick(), 400);
    const wake = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", wake);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener("visibilitychange", wake); };
  }, []);
}

/** 1초마다 다시 그리게 한다(기다린 시간 표시). */
function useSeconds(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((value) => value + 1), 1_000);
    return () => clearInterval(timer);
  }, [active]);
}

const clock = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const timeOf = (at: number) => clock.format(new Date(at));
const agoOf = (at: number) => relativeTime(new Date(at).toISOString());
function elapsed(since: number) {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

/** Relay 봇 만들기·설정 창. 사이드바, 대화 머리, 거부된 것 안내가 함께 연다. */
const useBotDialog = create<{ target: BotSettingsTarget | null; open(target: BotSettingsTarget): void; close(): void }>((set) => ({
  target: null,
  open(target) { set({ target }); },
  close() { set({ target: null }); },
}));
const openBotSettings = (targetId: string) => { const id = nativeBotId(targetId); if (id) useBotDialog.getState().open({ mode: "edit", id }); };

/** 봇을 만들었으면 그 봇과 새 채팅을 열고, 지웠으면 목록에서 뺀다. */
async function botChanged(bot: NativeBotView, what: "created" | "removed") {
  // 봇 목록은 다른 앱(Orca)까지 물어보느라 몇 초 걸릴 수 있다. 새 채팅부터 열고 목록은 뒤따라 새로 고친다.
  if (what === "created") useChat.getState().draft({ id: `${NATIVE_ADAPTER}:${bot.id}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], status: "online" });
  await useChat.getState().refreshBots();
}

/** 봇의 얼굴: 봇을 돌리는 에이전트의 표식. 모르는 에이전트는 봇 그림이다. */
export function BotMark({ agent, size = 20 }: { agent?: string | null; size?: number }) {
  const provider = agentProvider(agent);
  return provider
    ? <img className="chat-mark" src={providerIcon(provider)} alt="" width={size} height={size} draggable={false} decoding="async" />
    : <span className="chat-mark chat-mark-plain" style={{ width: size, height: size }} aria-hidden="true"><Bot /></span>;
}

/** Relay Chat: 봇과 채팅하듯 말을 주고받는다. 왼쪽에 봇과 지난 채팅, 오른쪽에 대화와 입력창. */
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
  // 좁은 창에서는 목록과 대화 가운데 하나만 보인다.
  const [pane, setPane] = useState<"list" | "main">(view.kind === "none" ? "list" : "main");
  useEffect(() => { if (view.kind !== "none") setPane("main"); }, [view]);

  if (status === "unavailable") return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
    <strong>이 화면에서는 채팅을 쓸 수 없습니다</strong>
    <span>{browserMode ? "원격 Relay 서버가 채팅을 이어 주지 못하는 옛 버전입니다. 서버를 새 버전으로 올려 주세요."
      : <>채팅은 봇이 있는 PC의 Relay가 맡습니다. 그 PC에서 Relay 앱이나 <code>relay web</code>으로 연 화면에서 써 주세요.</>}</span>
  </div>;
  if (status === "away" && !loaded) return <ChatAway />;

  return <>
    <SplitView name="chat" label="봇 목록" className="chat-layout" data-pane={pane} defaultWidth={272} minWidth={220} maxWidth={420} minMain={360}
      side={<ChatSidebar />} main={<ChatMain onBack={() => setPane("list")} />} />
    <BotSettingsDialog target={settings} onChanged={(bot, what) => void botChanged(bot, what)}
      onOpenChat={(id) => { useBotDialog.getState().close(); useChat.getState().select(id); }}
      onClose={() => { useBotDialog.getState().close(); void useChat.getState().refreshBots(); }} />
    <ChatLightbox />
  </>;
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
  const bots = useChat((state) => state.bots);
  const adapters = useChat((state) => state.adapters);
  const botsLoaded = useChat((state) => state.botsLoaded);
  const threads = useChat((state) => state.threads);
  const expanded = useChat((state) => state.expanded);
  const view = useChat((state) => state.view);
  const status = useChat((state) => state.status);
  const pc = useChat((state) => state.pc);
  const [refreshing, setRefreshing] = useState(false);
  const canMake = useNativeBots((state) => canConfigureBots && state.available === true);
  const owned = useNativeBots((state) => state.items);
  const engines = useNativeBots((state) => state.engines);
  // 에이전트 CLI를 쓸 수 없으면 서버가 Relay 봇을 채팅 목록에서 빼고, 다른 앱의 봇을 찾는 동안에는 목록이 늦게 온다.
  // 설정을 고치고 바로 채팅할 수 있게 여기서 다시 보인다.
  const listed = useMemo(() => {
    const unusable = new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine));
    const known = new Set(bots.filter((bot) => bot.adapterId === NATIVE_ADAPTER).map((bot) => bot.id));
    const hidden = owned.filter((bot) => !known.has(`${NATIVE_ADAPTER}:${bot.id}`)).map((bot): ChatBot => ({
      id: `${NATIVE_ADAPTER}:${bot.id}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine], ...(bot.description ? { description: bot.description } : {}), status: !bot.enabled ? "paused" : unusable.has(bot.engine) ? "offline" : "online",
    }));
    return hidden.length ? [...hidden, ...bots] : bots;
  }, [bots, owned, engines]);
  const groups = useMemo(() => groupThreads(listed, threads, botsLoaded), [listed, threads, botsLoaded]);
  const broken = adapters.filter((adapter) => !adapter.ok && adapter.reason && adapter.id === "orca").map((adapter) => adapter.reason!);
  const idle = (engines ?? []).find((item) => !item.ok && owned.some((bot) => bot.engine === item.engine && bot.enabled));
  if (idle) broken.unshift(idle.reason ?? `${NATIVE_BOT_ENGINE_OBJECTS[idle.engine]} 쓸 수 없습니다.`);
  const make = () => useBotDialog.getState().open({ mode: "create" });
  const troubled = status === "offline" || status === "away" || broken.length > 0;

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useChat.getState().refreshBots(true), useChat.getState().refresh(), useNativeBots.getState().refresh()]); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar material-chrome" aria-label="봇과 지난 채팅">
    <div className="chat-sidebar-head">
      <span>봇</span>
      <div className="chat-sidebar-tools">
        {canMake && <button type="button" className="chat-icon-button" aria-label="봇 만들기" title="Relay 봇 만들기" onClick={make}><Plus aria-hidden="true" /></button>}
        <button type="button" className="chat-icon-button" aria-label="봇 목록 새로 고침" title="봇 목록 새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
      </div>
    </div>
    {groups.length ? <ul className="chat-bots" aria-label="봇">
      {groups.map((group) => <BotGroup key={`${group.bot.adapterId}:${group.bot.id}`} group={group} open={Boolean(expanded[group.bot.id])}
        activeThread={view.kind === "thread" ? view.id : null} drafting={view.kind === "draft" && view.bot.id === group.bot.id} />)}
    </ul> : <div className="chat-empty chat-empty-side">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{!botsLoaded || status === "loading" ? "봇을 찾는 중…" : "채팅할 봇이 없습니다"}</strong>
      {botsLoaded && status !== "loading" && (canMake ? <>
        <span>Relay 봇을 만들면 다른 앱 없이 바로 채팅할 수 있습니다. Orca의 봇과 Webhook 봇도 여기에 나옵니다.</span>
        <Button type="button" size="xs" onClick={make}><Plus aria-hidden="true" />봇 만들기</Button>
      </> : browserMode ? <span>{pc ? `「${pc.name}」의` : "PC의"} Relay에서 봇을 만들면 여기에 나옵니다.</span> : <>
        <span>Orca에서 봇을 만들거나, 블루프린트의 봇 목록에서 Webhook 봇을 등록하면 여기에 나옵니다.</span>
        <Button type="button" variant="outline" size="xs" onClick={() => openApp("blueprint")}>블루프린트 열기</Button>
      </>)}
    </div>}
    <div className="notes-footer chat-footer">
      <span title={broken[0]}>{status === "offline" ? "서버 연결 대기" : status === "away" ? "PC 연결 대기" : broken.length ? broken[0] : `${pc ? `${pc.name} · ` : ""}봇 ${listed.length}개 · 채팅 ${threads.length}개`}</span>
      <span className="chat-footer-dot" data-state={troubled ? "warn" : "ok"} aria-hidden="true" />
    </div>
  </aside>;
}

/** 봇이 화면의 허락을 기다린다는 표시. */
const AskingMark = () => <span className="chat-asking" role="img" aria-label="허락을 기다리는 중" title="허락을 기다리는 중"><ShieldQuestion aria-hidden="true" /></span>;

function BotGroup({ group, open, activeThread, drafting }: { group: ChatGroup; open: boolean; activeThread: string | null; drafting: boolean }) {
  const { bot, threads, missing } = group;
  const working = threads.some((thread) => thread.state === "working");
  const asking = threads.some((thread) => thread.asking);
  const relayBot = bot.adapterId === NATIVE_ADAPTER && !missing;
  const listId = `chat-threads-${bot.adapterId}-${bot.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
  return <li className="chat-bot" data-open={open ? "" : undefined} data-missing={missing ? "" : undefined} data-status={bot.status}>
    <div className="chat-bot-row" data-active={drafting ? "" : undefined}>
      <button type="button" className="chat-bot-toggle" aria-expanded={open} aria-controls={listId} onClick={() => useChat.getState().toggle(bot.id)}
        title={missing ? "봇 목록에 없는 봇입니다. 지난 채팅은 볼 수 있습니다." : bot.description || bot.name}>
        <BotMark agent={bot.agent} size={22} />
        <span className="chat-bot-name">{bot.name}</span>
        {asking ? <AskingMark /> : working && <span className="chat-dot" data-state="working" aria-label="답을 쓰는 중" />}
        {bot.status === "paused" && <span className="chat-bot-tag">{relayBot ? "꺼짐" : "일시 중지"}</span>}
        {relayBot && bot.status === "offline" && <span className="chat-bot-tag" data-tone="warn">쓸 수 없음</span>}
        <ChevronDown className="chat-bot-chevron" aria-hidden="true" />
      </button>
      {relayBot && canConfigureBots && <button type="button" className="chat-icon-button chat-bot-gear" aria-label={`${bot.name} 설정`} title="봇 설정: 권한·폴더·성격·기억·예약" onClick={() => openBotSettings(bot.id)}><Settings2 aria-hidden="true" /></button>}
      {!missing && <button type="button" className="chat-new" aria-label={`${bot.name}와 새 채팅`} title="새 채팅" onClick={() => useChat.getState().draft(bot)}>
        <SquarePen aria-hidden="true" /><span>새 채팅</span>
      </button>}
    </div>
    {open && <ul className="chat-threads" id={listId} aria-label={`${bot.name}와의 지난 채팅`}>
      {threads.length ? threads.map((thread) => <li key={thread.id}>
        <button type="button" className="chat-thread" aria-current={thread.id === activeThread ? "true" : undefined} data-state={thread.state}
          onClick={() => useChat.getState().select(thread.id)} title={thread.preview || thread.title}>
          <span className="chat-thread-title">{thread.title}</span>
          {thread.state === "idle" ? <span className="chat-thread-time">{agoOf(thread.lastMessageAt)}</span>
            : thread.asking ? <AskingMark />
            : <span className="chat-dot" data-state={thread.state} aria-label={thread.state === "working" ? "답을 쓰는 중" : "실패"} />}
        </button>
      </li>) : <li className="chat-threads-empty">아직 채팅이 없습니다</li>}
    </ul>}
  </li>;
}

/** 하려던 일이 되지 않은 까닭. 채팅을 고르지 않았을 때도 보인다. */
function ChatNotice() {
  const notice = useChat((state) => state.notice);
  if (!notice) return null;
  return <div className="chat-notice" role="alert"><AlertTriangle aria-hidden="true" /><span>{notice}</span>
    <button type="button" className="chat-icon-button" aria-label="알림 닫기" onClick={() => useChat.getState().say(null)}>×</button></div>;
}

function ChatMain({ onBack }: { onBack: () => void }) {
  const view = useChat((state) => state.view);
  const detail = useChat((state) => (state.view.kind === "thread" ? state.details[state.view.id] : undefined));
  const listed = useChat((state) => (state.view.kind === "thread" ? state.threads.find((thread) => thread.id === (state.view as { id: string }).id) : undefined));
  const bots = useChat((state) => state.bots);
  const dropKey = view.kind === "thread" ? view.id : view.kind === "draft" ? `draft:${view.bot.id}` : null;
  const [dropping, dropHandlers] = useFileDrop((files) => { if (dropKey) void useComposer.getState().upload(dropKey, files); });

  if (view.kind === "none") return <section className="chat-main" aria-label="대화">
    <div className="chat-empty">
      <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
      <strong>봇과 채팅하며 일해 보세요</strong>
      <span>왼쪽에서 봇의 <b>새 채팅</b>을 누르면 대화가 시작됩니다. 봇 이름을 누르면 지난 채팅이 펼쳐집니다.</span>
      <Button type="button" variant="ghost" size="xs" className="chat-back" onClick={onBack}><ArrowLeft aria-hidden="true" />봇 목록</Button>
    </div>
    <ChatNotice />
  </section>;

  const thread: ChatThread | undefined = view.kind === "thread" ? detail?.thread ?? listed : undefined;
  const bot: Pick<ChatBot, "name" | "agent" | "adapterId" | "id"> = view.kind === "draft" ? view.bot
    : { id: thread?.targetId ?? "", name: thread?.targetName ?? "", agent: thread?.agent ?? bots.find((item) => item.id === thread?.targetId)?.agent, adapterId: thread?.adapterId ?? "" };
  // Relay 봇이면 그 봇의 ID다. 멈춤이 실제로 멈추고, 거부된 명령을 답 아래에서 허락할 수 있다.
  const relayBotId = bot.adapterId === NATIVE_ADAPTER ? nativeBotId(bot.id) : null;
  const key = view.kind === "thread" ? view.id : `draft:${view.bot.id}`;
  const messages = view.kind === "thread" ? detail?.messages ?? [] : [];
  const working = thread?.state === "working";
  const pending = thread?.pendingTurn ?? null;
  // 마지막으로 새 세션을 시작한 답부터가 지금 세션이다. 그 앞의 컨텍스트 크기는 다른 세션의 것이다.
  const session = canSwitch(thread) ? messages.slice(Math.max(0, messages.findLastIndex((message) => Boolean(message.switchedFrom || message.handoff)))) : messages;

  return <section className="chat-main" aria-label="대화" data-dropping={dropping || undefined} {...dropHandlers}>
    <ChatHead key={`head:${key}`} thread={thread} bot={bot} draft={view.kind === "draft"} onBack={onBack} />
    <ChatScroll key={`scroll:${key}`} messages={messages} bot={bot} loading={view.kind === "thread" && !detail} draft={view.kind === "draft"} thread={thread} relayBotId={canConfigureBots ? relayBotId : null} />
    <ChatNotice />
    <ChatAwayBar />
    <ChatComposer key={`composer:${key}`} draftKey={key} botName={bot.name} working={working} open={working && Boolean(messages[messages.length - 1]?.activity?.open)} thread={thread} relayBotId={relayBotId}
      agent={bot.agent} model={thread?.model ?? null} effort={thread?.effort ?? null} unsure={pending?.state === "uncertain"} context={session.findLast((message) => message.activity?.context)?.activity?.context} />
    <HandoffPreview onClosed={() => { if (!touchScreen) document.querySelector<HTMLTextAreaElement>(".chat-main .chat-textarea")?.focus({ preventScroll: true }); }} />
    {dropping && <div className="chat-drop" aria-hidden="true"><span><Upload />놓으면 이 말에 붙입니다</span></div>}
  </section>;
}

function ChatHead({ thread, bot, draft, onBack }: { thread?: ChatThread; bot: Pick<ChatBot, "name" | "agent" | "adapterId" | "id">; draft: boolean; onBack: () => void }) {
  const known = useNativeBots((state) => (canConfigureBots && bot.adapterId === NATIVE_ADAPTER ? state.items.some((item) => item.id === nativeBotId(bot.id)) : false));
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
    <Button type="button" variant="ghost" size="icon-xs" className="chat-back" aria-label="봇 목록으로" onClick={onBack}><ArrowLeft aria-hidden="true" /></Button>
    <BotMark agent={bot.agent} size={26} />
    <div className="chat-head-text">
      {editing && thread ? <input className="chat-title-input" value={title} autoFocus maxLength={120} aria-label="채팅 이름"
        onChange={(event) => setTitle(event.target.value)} onBlur={() => void save()}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } else if (event.key === "Escape") { event.stopPropagation(); setEditing(false); } }} />
        : <h2 className="chat-title" title={thread?.title}>{draft ? "새 채팅" : thread?.title ?? "불러오는 중…"}</h2>}
      <p className="chat-subtitle">{bot.name}{bot.agent ? ` · ${bot.agent}` : ""}</p>
    </div>
    {(thread || known) && <div className="chat-head-actions">
      {known && <button type="button" className="chat-icon-button" aria-label="봇 설정" title="봇 설정: 권한·폴더·성격·기억·예약" onClick={() => openBotSettings(bot.id)}><Settings2 aria-hidden="true" /></button>}
      {thread && <>
      {!browserMode && thread.adapterId === "orca" && Boolean(thread.externalRef?.chatId) && <button type="button" className="chat-icon-button" aria-label="Orca에서 열기" title="Orca에서 이 채팅 열기"
        onClick={() => void useChat.getState().openInBot(thread.id)}><ExternalLink aria-hidden="true" /></button>}
      <button type="button" ref={renameRef} className="chat-icon-button" aria-label="이름 바꾸기" title="이름 바꾸기" onClick={() => setEditing(true)}><Pencil aria-hidden="true" /></button>
      <button type="button" className="chat-icon-button" aria-label="채팅 지우기" title="채팅 지우기" onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" /></button>
      </>}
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
  useEffect(() => { if (!last || last.replyId === seen.current) return; seen.current = last.replyId; setText(`에이전트를 ${NATIVE_BOT_ENGINE_LABELS[last.from]}에서 ${NATIVE_BOT_ENGINE_LABELS[last.to]}로 바꿨습니다.`); }, [last]);
  return <p className="sr-only" role="status">{text}</p>;
}

const NO_SWITCHES: ChatSwitch[] = [];
/** 에이전트가 바뀐 자리. 「전달 내역」을 누르면 그때 앞 대화를 얼마나 넘겼는지 보인다. */
function SwitchLine({ item, reply }: { item: ChatSwitch; reply?: ChatMessage }) {
  const { handoff } = reply ?? {}, from = NATIVE_BOT_ENGINE_LABELS[item.from], to = NATIVE_BOT_ENGINE_LABELS[item.to];
  const left = handoff ? excludedText(handoff.excluded) : "";
  return <div className="chat-switch" role="separator" aria-label={`여기서 에이전트가 ${from}에서 ${to}로 바뀌었습니다`}>
    <span className="chat-switch-body"><EngineMark engine={item.from} size={15} /><span>{from}</span><ArrowRight aria-hidden="true" /><EngineMark engine={item.to} size={15} /><b>{to}</b>
      {handoff && <Popover.Root>
        <Popover.Trigger asChild><button type="button" className="chat-switch-more">전달 내역</button></Popover.Trigger>
        <Popover.Portal><Popover.Content className="chat-meter chat-switch-note material-menu" side="bottom" align="center" sideOffset={8} collisionPadding={12} aria-label="전달 내역">
          <strong>{handoff.included ? `앞 대화의 말 ${handoff.included}개를 넘겼습니다` : "앞 대화를 넘기지 않았습니다"}</strong>
          <dl><dt>범위</dt><dd>{SCOPE_LABELS[handoff.mode]}</dd>{handoff.included > 0 && <><dt>분량</dt><dd>{handoff.chars.toLocaleString("ko-KR")}자</dd></>}{left && <><dt>넘기지 않은 것</dt><dd>{left}</dd></>}</dl>
          <small>넘긴 글 자체는 저장하지 않고 수만 남깁니다.</small>
        </Popover.Content></Popover.Portal>
      </Popover.Root>}
    </span>
  </div>;
}

function ChatScroll({ messages, bot, loading, draft, thread, relayBotId }: { messages: ChatMessage[]; bot: Pick<ChatBot, "name" | "agent">; loading: boolean; draft: boolean; thread?: ChatThread; relayBotId: string | null }) {
  const switches = useMemo(() => (canSwitch(thread) ? chatSwitches(messages) : NO_SWITCHES), [messages, thread]);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);
  const last = messages[messages.length - 1];
  // 바뀐 것을 한 값으로: 말 수, 마지막 말의 상태·길이·진행 과정.
  const signature = `${messages.length}:${last?.state}:${last?.text.length}:${last?.activity?.tools}:${last?.activity?.notes.length}:${last?.activity?.steps?.length}:${last?.activity?.asks?.length}`;

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [signature]);
  // 다이어그램·그림은 나중에 그려져 답이 길어지고, 첨부 칩이 붙으면 대화 자리가 줄어든다. 맨 아래를 보고 있었으면 계속 맨 아래를 보인다.
  useEffect(() => {
    const element = scroller.current;
    const column = element?.firstElementChild;
    if (!element || !column || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (pinned.current) element.scrollTop = element.scrollHeight; });
    observer.observe(column);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function onScroll() {
    const element = scroller.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    // 다이어그램이 그려져 답이 길어진 것은 위로 올린 것이 아니다. 실제로 위로 올렸을 때만 따라가기를 멈춘다.
    if (distance < 80) pinned.current = true;
    else if (element.scrollTop < lastTop.current - 1) pinned.current = false;
    lastTop.current = element.scrollTop;
    setAway(distance > 240);
  }

  return <div className="chat-scroll-wrap">
    <div className="chat-scroll" ref={scroller} onScroll={onScroll} tabIndex={-1}>
      <div className="chat-column" role="log" aria-label="대화 내용" aria-live="polite">
        {loading ? <div className="chat-empty chat-empty-inline"><span>불러오는 중…</span></div>
          : draft ? <div className="chat-welcome">
            <BotMark agent={bot.agent} size={44} />
            <strong>{bot.name}에게 무엇을 맡길까요?</strong>
            <span>아래에 할 말을 적어 보내면 새 채팅이 시작됩니다.</span>
            <ul className="chat-tips" aria-label="할 수 있는 일">
              {relayBotId && <li><Slash aria-hidden="true" />스킬·명령 부르기</li>}
              <li><AtSign aria-hidden="true" />파일 가리키기</li>
              <li><Plus aria-hidden="true" />메모·파일 붙이기</li>
              <li><ImageIcon aria-hidden="true" />그림 붙여 넣기</li>
              <li><Table2 aria-hidden="true" />표·다이어그램으로 답</li>
            </ul>
          </div>
          : messages.map((message, index) => {
            const line = switches.find((item) => item.messageId === message.id);
            return <Fragment key={message.id}>
              {line && <SwitchLine item={line} reply={messages.find((item) => item.id === line.replyId)} />}
              <MessageView message={message} bot={bot} last={index === messages.length - 1} thread={thread} relayBotId={relayBotId} />
            </Fragment>;
          })}
      </div>
      {!loading && <SwitchStatus switches={switches} />}
    </div>
    {away && <button type="button" className="chat-jump material-control" aria-label="맨 아래로" title="맨 아래로"
      onClick={() => { const element = scroller.current; if (element) { pinned.current = true; element.scrollTo({ top: element.scrollHeight, behavior: "smooth" }); } }}><ArrowDown aria-hidden="true" /></button>}
  </div>;
}

/** 봇의 답 본문. 지금은 글 그대로 보인다. */
/** 답 안의 링크를 누르면: 이 PC의 파일은 뷰어 창으로 열고, 그 밖의 상대 주소는 가리키는 곳을 알 수 없으므로 열지 않는다. */
function openReplyLink(url: string) {
  const filePath = localPathOfUrl(url);
  if (filePath) openLocalFile(filePath);
}

// 답은 메모 창과 같은 서식으로 그린다(표·코드 강조·mermaid·수식·알림 상자·그림). 상대 주소의 그림은 어디를 가리키는지 알 수 없어 그리지 않는다.
const replyExtensions = markdownExtensions({ resolve: (url, kind) => (kind === "link" ? url : null), openLink: openReplyLink }, "");

/** 봇의 답 한 편. 글이 같으면 다시 그리지 않는다(목록이 1초마다 새로 그려져도 그림과 펼친 접기가 유지된다). */
const ReplyBody = memo(function ReplyBody({ text }: { text: string }) {
  const content = useMemo(() => resolveLocalPaths(text), [text]);
  const editor = useEditor({
    extensions: replyExtensions, content, contentType: "markdown", editable: false, injectCSS: false, immediatelyRender: true, shouldRerenderOnTransaction: false,
    editorProps: { attributes: { class: "note-prose chat-prose" } },
  }, [content]);
  return <EditorContent editor={editor} className="chat-reply" onClick={enlarge} />;
});

/** 답 속의 그림을 누르면 크게 본다. 링크를 건 그림은 링크를 따라가고, 읽지 못한 그림은 그대로 둔다. */
function enlarge(event: MouseEvent<HTMLElement>) {
  const image = event.target as HTMLElement;
  if (!(image instanceof HTMLImageElement) || !image.naturalWidth || image.closest("a")) return;
  useLightbox.getState().show({ src: image.currentSrc || image.src, name: image.alt.trim() || pictureName(image.src) });
}

/** 답의 Markdown 원문을 복사한다. */
function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); }
    catch { useChat.getState().say("클립보드에 복사하지 못했습니다."); }
  };
  return <Button type="button" variant="ghost" size="icon-xs" className="chat-copy" aria-label={copied ? "복사했습니다" : "답 복사"} title="답 복사(Markdown 원문)" onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </Button>;
}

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

type ToolRun = { name: string; count: number; state?: ChatStepState; detail?: string };
type StepRun = { kind: "tools"; items: ToolRun[] } | { kind: "note"; text: string } | { kind: "error"; text: string };

/** 걸음을 보이는 묶음으로 바꾼다: 잇달아 쓴 도구는 한 줄에 모으고, 같은 도구를 같은 상태로 거듭 쓴 것은 횟수로 줄인다. */
function runsOf(steps: readonly ChatStep[]): StepRun[] {
  const runs: StepRun[] = [];
  for (const step of steps) {
    if (step.kind !== "tool") { runs.push(step); continue; }
    let run = runs[runs.length - 1];
    if (!run || run.kind !== "tools") { run = { kind: "tools", items: [] }; runs.push(run); }
    const before = run.items[run.items.length - 1];
    // 무엇을 했는지 아는 걸음(실행한 명령, 읽은 파일)은 줄이지 않고 하나씩 보인다.
    if (before && !before.detail && !step.detail && before.name === step.name && before.state === step.state) before.count += 1;
    else run.items.push({ name: step.name, count: 1, ...(step.state ? { state: step.state } : {}), ...(step.detail ? { detail: step.detail } : {}) });
  }
  return runs;
}

const TOOL_STATE: Record<ChatStepState, string> = { running: "실행 중", done: "끝남", failed: "실패" };

/** 진행 과정의 중간 글. 답과 같은 Markdown으로 그린다. */
const StepNote = memo(function StepNote({ text }: { text: string }) {
  return <div className="chat-step-note"><ReplyBody text={text} /></div>;
});

/** 펼친 진행 과정: 도구 호출과 중간 글을 일어난 순서대로 보인다. */
function ActivitySteps({ steps }: { steps: readonly ChatStep[] }) {
  const runs = useMemo(() => runsOf(steps), [steps]);
  return <ol className="chat-steps" aria-label="진행 과정">
    {runs.map((run, index) => run.kind === "tools"
      ? <li key={index} className="chat-step" data-kind="tools" data-detailed={run.items.some((tool) => tool.detail) || undefined}>
        {run.items.map((tool, at) => {
          const Icon = toolIcon(tool.name);
          const chip = <span key={at} className="chat-tool" data-state={tool.state} title={tool.state ? `${tool.name} · ${TOOL_STATE[tool.state]}` : tool.name}>
            <Icon aria-hidden="true" /><span className="chat-tool-name">{tool.name}</span>
            {tool.count > 1 && <span className="chat-tool-count">×{tool.count}</span>}
            {tool.state === "running" && <span className="chat-tool-spin" role="img" aria-label="실행 중" />}
            {tool.state === "failed" && <span className="chat-tool-failed">실패</span>}
          </span>;
          return tool.detail ? <span key={at} className="chat-tool-line">{chip}<code className="chat-tool-detail" title={tool.detail}>{tool.detail}</code></span> : chip;
        })}
      </li>
      : run.kind === "note"
        ? <li key={index} className="chat-step" data-kind="note"><StepNote text={run.text} /></li>
        : <li key={index} className="chat-step" data-kind="error">{run.text}</li>)}
  </ol>;
}

const ACTIVITY_PREF = "relay.chat.activity-open";
/** 기다리는 동안 진행 과정을 펼쳐 둘지. 한 번 펼치면 다음 답을 기다릴 때도 펼쳐 둔다. */
function readActivityPref(): boolean {
  try { return localStorage.getItem(ACTIVITY_PREF) === "1"; } catch { return false; }
}
function writeActivityPref(open: boolean) {
  try { if (open) localStorage.setItem(ACTIVITY_PREF, "1"); else localStorage.removeItem(ACTIVITY_PREF); } catch { /* 기억하지 못해도 화면은 그대로다. */ }
}

/**
 * 봇이 답을 만들며 한 일. 기다리는 동안에는 「작업 중 · 도구 N회」 한 줄로, 답이 온 뒤에는 「진행 과정」 한 줄로 보이고,
 * 누르면 도구 호출과 중간 글이 순서대로 펼쳐진다. 기다리는 동안 펼친 것은 다음에도 펼쳐 두고, 답이 오면 접는다.
 */
function Activity({ message, pending }: { message: ChatMessage; pending: boolean }) {
  const activity = message.activity;
  const steps = useMemo(() => chatStepsOf(activity), [activity]);
  const [live, setLive] = useState(readActivityPref);
  const [after, setAfter] = useState(false);
  if (!pending && !(activity && (steps.length > 0 || activity.tools > 0))) return null;

  const open = (pending ? live : after) && steps.length > 0;
  const notes = steps.filter((step) => step.kind === "note");
  const toggle = () => {
    if (pending) { setLive(!live); writeActivityPref(!live); } else setAfter(!after);
  };
  const queued = pending && Boolean(activity?.queued);
  const asks = pending ? activity?.asks ?? [] : [];
  const label = pending
    ? `${queued ? "차례를 기다리는 중" : asks.length ? "허락을 기다리는 중" : activity?.tools ? `작업 중 · 도구 ${activity.tools}회${activity.lastTool ? ` (${activity.lastTool})` : ""}` : "답을 쓰는 중"} · ${elapsed(message.createdAt)}`
    : `진행 과정${activity?.tools ? ` · 도구 ${activity.tools}회` : ""}${notes.length ? ` · 중간 글 ${notes.length}개` : ""}`;
  const lastNote = pending && !open && !asks.length ? notes[notes.length - 1] : undefined;
  // 접어 둔 동안에는 지금 하는 일 한 줄을 보인다(실행 중인 명령, 읽는 파일).
  const lastStep = steps[steps.length - 1];
  const doing = pending && !open && !asks.length && lastStep?.kind === "tool" && lastStep.state === "running" && lastStep.detail ? lastStep : undefined;

  return <div className={pending ? "chat-activity chat-pending" : "chat-activity"} data-open={open || undefined} data-queued={queued || undefined}>
    <button type="button" className="chat-activity-toggle" aria-expanded={steps.length ? open : undefined} disabled={!steps.length}
      title={steps.length ? (open ? "진행 과정 접기" : "진행 과정 펼치기") : undefined} onClick={toggle}>
      {pending && <span className="chat-typing" aria-hidden="true"><i /><i /><i /></span>}
      <span className="chat-activity-label">{label}</span>
      {steps.length > 0 && <ChevronDown className="chat-activity-caret" aria-hidden="true" />}
    </button>
    {queued && activity?.waiting ? <p className="chat-pending-note">{activity.waiting}</p> : doing ? <p className="chat-pending-note chat-pending-doing"><b>{doing.name}</b><code>{doing.detail}</code></p>
      : lastNote?.kind === "note" && <p className="chat-pending-note">{lastNote.text}</p>}
    {open && <ActivitySteps steps={steps} />}
  </div>;
}

const ANSWER_LABEL: Record<ChatAnswer, string> = { allow: "허락", always: "늘 허락", deny: "거절" };

/** 봇이 허락을 묻는 도구 호출 하나. 무엇을 하려는지 보이고, 허락하거나 거절하면 봇이 이어서 한다. */
function AskCard({ ask, threadId, engine, always }: { ask: ChatAsk; threadId: string; engine: NativeBotEngine | null; always: boolean }) {
  const [busy, setBusy] = useState<ChatAnswer | null>(null);
  const Icon = toolIcon(ask.tool);
  const answer = async (value: ChatAnswer) => {
    setBusy(value);
    if (!await useChat.getState().answer(threadId, ask.id, value)) setBusy(null);
  };
  return <li className="chat-ask">
    <div className="chat-ask-head"><ShieldQuestion aria-hidden="true" /><strong>{engine ? `${NATIVE_BOT_ENGINE_LABELS[engine]}에 허락이 필요합니다` : "허락이 필요합니다"}</strong>
      <span className="chat-tool"><Icon aria-hidden="true" /><span className="chat-tool-name">{ask.tool}</span></span></div>
    {ask.reason && <p className="chat-ask-reason"><span>봇의 설명</span>{ask.reason}</p>}
    {ask.detail && <pre className="chat-ask-detail" tabIndex={0} aria-label="하려는 일">{ask.detail}</pre>}
    <div className="chat-ask-actions">
      {always && ask.rule && <Button type="button" variant="outline" size="sm" className="chat-ask-always" disabled={Boolean(busy)} title={`봇 설정의 허락한 명령에 ${ask.rule} 을 더합니다.`} onClick={() => void answer("always")}><span>늘 허락</span><code>{ask.rule}</code></Button>}
      <span className="chat-ask-spacer" />
      <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void answer("deny")}>{ANSWER_LABEL.deny}</Button>
      <Button type="button" size="sm" disabled={Boolean(busy)} onClick={() => void answer("allow")}>{ANSWER_LABEL.allow}</Button>
    </div>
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
          {item.detail && <code className="chat-tool-detail" title={item.detail}>{item.detail}</code>}
          {item.rule && relayBotId && own && <AllowRule botId={relayBotId} rule={item.rule} />}</li>;
      })}</ul>
    </div>}
    {facts.length > 0 && <p className="chat-stats" title="이 답을 만드는 데 든 것. 비용은 에이전트가 어림한 값입니다.">{facts.join(" · ")}</p>}
  </>;
}

/** 이만큼을 넘는 말(블루프린트 전달 지시문 등)은 접어 두고 누르면 펼친다. */
const LONG_TEXT = 900;
const LONG_LINES = 16;

/** 글 가운데 봇이 알아듣는 `/스킬`과 붙인 파일을 가리키는 `@경로`의 자리. */
function tokensOf(text: string, attachments: readonly ChatAttachment[], known: (name: string) => boolean): Array<{ start: number; end: number; kind: "command" | "file" }> {
  const commands = chatCommandTokens(text).flatMap(({ start, value }) => {
    const name = chatCommandName(value, known);
    return name ? [{ start, end: start + 1 + name.length, kind: "command" as const }] : [];
  });
  const names = new Set(attachments.flatMap((item) => (item.kind === "file" || item.kind === "directory" ? [item.name] : [])));
  const files = chatMentionTokens(text).filter(({ value }) => names.has(value.replace(/\/+$/, "").split("/").pop() ?? "")).map(({ start, end }) => ({ start, end, kind: "file" as const }));
  return [...commands, ...files].sort((a, b) => a.start - b.start);
}

/** 글을 토막마다 나눠 그린다. 표시할 것이 없으면 글 그대로다. */
function TokenText({ text, tokens }: { text: string; tokens: ReturnType<typeof tokensOf> }) {
  if (!tokens.length) return <>{text}</>;
  let at = 0;
  const parts = tokens.flatMap(({ start, end, kind }) => { const before = text.slice(at, start); at = end; return [before, <mark key={start} className="chat-token" data-kind={kind}>{text.slice(start, end)}</mark>]; });
  return <>{parts}{text.slice(at)}</>;
}

const NO_COMMANDS: never[] = [];
/** 그 봇이 아는 스킬·명령의 이름인지. 목록을 아직 읽지 않았으면 모른다고 본다. */
function useKnown(bot: CommandOwner | undefined) {
  const key = bot ? commandsKey(bot) : null;
  const items = useChatCommands((state) => (key ? state.lists[key]?.items : undefined)) ?? NO_COMMANDS;
  return useMemo(() => { const names = new Set(items.flatMap((item) => (item.off ? [] : [item.name, ...(item.aliases ?? [])]))); return (name: string) => names.has(name); }, [items]);
}

function UserBubble({ text, attachments, relayBotId }: { text: string; attachments: readonly ChatAttachment[]; relayBotId: string | null }) {
  const long = text.length > LONG_TEXT || text.split("\n").length > LONG_LINES;
  const [open, setOpen] = useState(false);
  const known = useKnown(useNativeBots((state) => (relayBotId ? state.items.find((item) => item.id === relayBotId) : undefined)));
  const body = useMemo(() => <TokenText text={text} tokens={tokensOf(text, attachments, known)} />, [text, attachments, known]);
  if (!long) return <div className="chat-bubble">{body}</div>;
  return <div className="chat-bubble chat-bubble-long" data-open={open || undefined}>
    <div className="chat-bubble-text">{body}</div>
    <button type="button" className="chat-bubble-more" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "접기" : "모두 보기"}<ChevronDown aria-hidden="true" /></button>
  </div>;
}

/** 다음에 에이전트를 바꿀 때 꼭 넘길 말로 고정한다. 넘길 자리가 모자라도 고정한 말은 먼저 담긴다. */
function PinButton({ threadId, message, busy }: { threadId: string; message: ChatMessage; busy: boolean }) {
  const pinned = Boolean(message.pinned), [posting, setPosting] = useState(false);
  const toggle = async () => { setPosting(true); try { await useChat.getState().pin(threadId, message.id, !pinned); } finally { setPosting(false); } };
  return <Button type="button" variant="ghost" size="icon-xs" className="chat-copy chat-pin" aria-pressed={pinned} disabled={busy || posting} aria-label={pinned ? "고정 풀기" : "꼭 넘길 말로 고정"}
    title={busy ? "답이 끝난 뒤에 고정할 수 있습니다" : pinned ? "고정 풀기" : "고정: 에이전트를 바꿀 때 이 말을 꼭 넘깁니다"} onClick={() => void toggle()}><Pin aria-hidden="true" /></Button>;
}

/** 답이 어떻게 끝났는지 알 수 없다. 저절로 다시 실행하지 않고, 사람이 확인해야 이어서 보낼 수 있다. */
function UnsureCard({ threadId, text }: { threadId: string; text: string | null }) {
  const [busy, setBusy] = useState<"recheck" | "acknowledge" | null>(null);
  const act = async (action: "recheck" | "acknowledge") => { setBusy(action); try { await useChat.getState().resolve(threadId, action); } finally { setBusy(null); } };
  return <div className="chat-unsure" role="alert">
    <CircleHelp aria-hidden="true" />
    <div><strong>결과를 확인해 주세요</strong><p>{text || "답이 어떻게 끝났는지 알 수 없습니다. 파일이 바뀌었을 수 있습니다."}</p>
      <div className="chat-unsure-actions"><Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} title="봇이 있는 PC에 다시 물어봅니다" onClick={() => void act("recheck")}><RefreshCw aria-hidden="true" />다시 확인</Button>
        <Button type="button" size="sm" disabled={Boolean(busy)} title="바뀐 것을 확인했으면 이어서 보낼 수 있게 풉니다. 다시 실행하지는 않습니다." onClick={() => void act("acknowledge")}>확인했습니다</Button></div></div>
  </div>;
}

function MessageView({ message, bot, last, thread, relayBotId }: { message: ChatMessage; bot: Pick<ChatBot, "name" | "agent">; last: boolean; thread?: ChatThread; relayBotId: string | null }) {
  const threadId = thread?.id, switchable = canSwitch(thread), busy = Boolean(thread?.pendingTurn);
  // 답한 에이전트와 모델은 그때의 값이다. 채팅이나 봇의 지금 설정으로 바꿔 보이지 않는다.
  const engine = switchable ? message.engine ?? null : null;
  const ownEngine = useNativeBots((state) => state.items.find((item) => item.id === nativeBotId(thread?.targetId))?.engine);
  const unsure = message.role === "assistant" && thread?.pendingTurn?.state === "uncertain" && thread.pendingTurn.turnId === message.turnId;
  const sending = useRoute((state) => state.pending !== null);
  const pending = message.role === "assistant" && message.state === "working";
  // 사람이 멈춘 답은 오류가 아니다. 붉은 경고 대신 차분한 줄로 보인다.
  const halted = message.error === CHAT_HALTED_TEXT || message.error === CHAT_GAVE_UP_TEXT;
  useSeconds(pending);

  if (message.role === "user") return <article className="chat-msg" data-role="user" aria-label="내가 보낸 말">
    <AttachmentChips items={message.attachments} />
    {switchable && threadId ? <div className="chat-bubble-line"><PinButton threadId={threadId} message={message} busy={busy} />{message.text && <UserBubble text={message.text} attachments={message.attachments} relayBotId={relayBotId} />}</div>
      : message.text && <UserBubble text={message.text} attachments={message.attachments} relayBotId={relayBotId} />}
    <time className="chat-msg-time" dateTime={new Date(message.createdAt).toISOString()}>{timeOf(message.createdAt)}</time>
  </article>;

  return <article className="chat-msg" data-role="assistant" data-state={message.state} aria-label={`${bot.name}의 답`} aria-busy={pending || undefined}>
    <div className="chat-msg-head">{engine ? <EngineMark engine={engine} size={18} /> : <BotMark agent={bot.agent} size={18} />}<span className="chat-msg-name">{engine ? NATIVE_BOT_ENGINE_LABELS[engine] : bot.name}</span>
      {engine && !pending && <span className="chat-msg-model">{message.observedModel ?? message.activity?.stats?.model ?? "기본 모델 · 확인 안 됨"}</span>}
      {!pending && <time className="chat-msg-time" dateTime={new Date(message.updatedAt).toISOString()}>{timeOf(message.updatedAt)}</time>}
      {!pending && message.text && <CopyReply text={message.text} />}
      {switchable && threadId && message.state === "done" && message.text && <PinButton threadId={threadId} message={message} busy={busy} />}</div>
    <Activity message={message} pending={pending} />
    {pending && threadId && Boolean(message.activity?.asks?.length) && <ul className="chat-asks" aria-label="허락을 기다리는 일">
      {message.activity!.asks!.map((ask) => <AskCard key={ask.id} ask={ask} threadId={threadId} engine={engine} always={!engine || !ownEngine || engine === ownEngine} />)}</ul>}
    {!pending && <>
      {message.text ? <ReplyBody text={message.text} /> : message.state === "done" ? <p className="chat-silent">봇이 답을 남기지 않았습니다.</p> : null}
      {unsure && threadId ? <UnsureCard threadId={threadId} text={message.error} /> : message.state === "failed" && <div className="chat-error" role={halted ? "status" : "alert"} data-tone={halted ? "stopped" : undefined}>
        {halted ? <CircleStop aria-hidden="true" /> : <AlertTriangle aria-hidden="true" />}
        <span>{message.error || "답을 받지 못했습니다."}</span>
        {last && threadId && <Button type="button" variant="outline" size="xs" disabled={sending} onClick={() => void (switchable ? useRoute.getState().retry(threadId, message) : useChat.getState().retry(threadId))}><RotateCcw aria-hidden="true" />다시 보내기</Button>}
      </div>}
      <RunFooter message={message} relayBotId={relayBotId} shown={Boolean(engine)} />
    </>}
  </article>;
}

/** 보내지 않은 글은 채팅마다 기억한다(다른 채팅을 보고 와도 남는다). */
const drafts = new Map<string, string>();
/** 글에 적은 `@경로`와 그것이 붙인 파일(채팅마다). 글에서 지우면 첨부도 빠지고, 첨부를 빼면 글에서도 지운다. */
const mentions = new Map<string, Map<string, ChatAttachment>>();

const NONE: ChatAttachment[] = [];
type ComposerState = {
  /** 채팅마다 아직 보내지 않은 첨부. */
  attached: Record<string, ChatAttachment[]>;
  /** 채팅마다 올리는 중인 파일 수. */
  uploading: Record<string, number>;
  /** 채팅마다 마지막으로 보낸 글. 보내는 동안 다른 채팅을 보고 온 입력 칸도 이것을 보고 비운다. */
  sent: Record<string, { text: string }>;
  toggle(key: string, item: ChatAttachment): void;
  add(key: string, items: ChatAttachment[]): void;
  /** 보낸 글과 첨부만 걷는다. 보내는 동안 고쳐 쓴 글과 새로 붙인 것은 남긴다. */
  settle(key: string, text: string, attachments: readonly ChatAttachment[]): void;
  upload(key: string, files: File[]): Promise<void>;
};
/** 보내기 전의 첨부. 입력창의 `+`·붙여넣기와 대화 자리의 끌어 놓기가 함께 쓴다. */
const useComposer = create<ComposerState>((set, get) => ({
  attached: {}, uploading: {}, sent: {},
  toggle(key, item) {
    const current = get().attached[key] ?? NONE;
    const id = attachmentKey(item);
    const next = current.some((entry) => attachmentKey(entry) === id) ? current.filter((entry) => attachmentKey(entry) !== id) : [...current, item];
    set((state) => ({ attached: { ...state.attached, [key]: next } }));
  },
  add(key, items) {
    if (!items.length) return;
    const current = get().attached[key] ?? NONE;
    const seen = new Set(current.map(attachmentKey));
    const fresh = items.filter((item) => !seen.has(attachmentKey(item)) && Boolean(seen.add(attachmentKey(item))));
    const room = Math.max(0, MAX_CHAT_ATTACHMENTS - current.length);
    if (fresh.length > room) useChat.getState().say(`한 번에 ${MAX_CHAT_ATTACHMENTS}개까지 붙일 수 있습니다.`);
    set((state) => ({ attached: { ...state.attached, [key]: [...current, ...fresh.slice(0, room)] } }));
  },
  settle(key, text, attachments) {
    if ((drafts.get(key) ?? "") === text) { drafts.delete(key); mentions.delete(key); }
    draftTunes.delete(key);
    const gone = new Set(attachments.map(attachmentKey));
    set((state) => ({ attached: { ...state.attached, [key]: (state.attached[key] ?? NONE).filter((item) => !gone.has(attachmentKey(item))) }, sent: { ...state.sent, [key]: { text } } }));
  },
  async upload(key, files) {
    if (!files.length) return;
    const bump = (delta: number) => set((state) => ({ uploading: { ...state.uploading, [key]: Math.max(0, (state.uploading[key] ?? 0) + delta) } }));
    bump(files.length);
    try { get().add(key, await uploadAttachments(files)); } finally { bump(-files.length); }
  },
}));

/** 파일을 끌어 올리는 동안 표시를 켜고, 놓으면 그 파일들을 넘긴다. 글이나 창 안의 다른 끌기는 건드리지 않는다. */
function useFileDrop(onFiles: (files: File[]) => void) {
  const [dropping, setDropping] = useState(false);
  const depth = useRef(0);
  const carries = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
  const handlers = {
    onDragEnter: (event: DragEvent) => { if (!carries(event)) return; event.preventDefault(); depth.current += 1; setDropping(true); },
    onDragOver: (event: DragEvent) => { if (!carries(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; },
    onDragLeave: (event: DragEvent) => { if (!carries(event)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setDropping(false); },
    onDrop: (event: DragEvent) => {
      if (!carries(event)) return;
      event.preventDefault();
      depth.current = 0;
      setDropping(false);
      const files = Array.from(event.dataTransfer.files);
      if (files.length) onFiles(files);
    },
  };
  return [dropping, handlers] as const;
}

/** 새 채팅에서 고른 모델과 추론 강도. 첫 말에 실어 보내고 잊는다. */
const draftTunes = new Map<string, ChatTune>();
const PLAIN: ChatTune = { model: null, effort: null };

/** 보내기를 눌러도 초점을 입력 칸에 두어, 이어 말할 때 휴대폰 키보드가 내려갔다 올라오지 않게 한다. */
const keepKeyboard = (event: MouseEvent) => event.preventDefault();

/** open은 봇이 답하는 중에도 말을 더할 수 있는 채팅이다(Relay 봇). relayBotId는 Relay 봇의 ID, agent는 봇을 돌리는 에이전트의 이름이다. */
function ChatComposer({ draftKey, botName, working, open, thread, relayBotId, agent, model, effort, context, unsure }: {
  draftKey: string; botName: string; working: boolean; open: boolean; thread?: ChatThread; relayBotId: string | null; agent?: string; context?: ChatContext;
  /** 앞의 답이 어떻게 끝났는지 몰라, 확인하기 전에는 보낼 수 없다. */
  unsure: boolean;
} & ChatTune) {
  const threadId = thread?.id;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  const ownBot = useNativeBots((state) => (relayBotId ? state.items.find((item) => item.id === relayBotId) : undefined));
  // 다음 말을 받을 에이전트. 모델·강도·사용량·`/` 목록은 모두 그 에이전트를 기준으로 보인다.
  const route = useRouteOf(thread, ownBot), target = route?.target;
  const relayBot = useMemo(() => (ownBot && target && target.engine !== ownBot.engine ? { ...ownBot, engine: target.engine, model: null, effort: null } : ownBot), [ownBot, target?.engine]);
  const [draftTune, setDraftTune] = useState(() => draftTunes.get(draftKey) ?? PLAIN);
  const tune: ChatTune = target ? { model: target.model, effort: target.effort } : threadId ? { model, effort } : draftTune;
  const stoppable = Boolean(relayBotId);
  const posting = useChat((state) => state.posting);
  const area = useRef<HTMLTextAreaElement>(null);
  const attachments = useComposer((state) => state.attached[draftKey] ?? NONE);
  const uploading = useComposer((state) => state.uploading[draftKey] ?? 0);
  const routing = useRoute((state) => state.pending !== null);
  const offline = useChat((state) => state.offline);
  // 답하는 중에는 그 에이전트에게만 말을 더할 수 있다. 다른 에이전트를 골라 두었으면 끝날 때까지 기다린다.
  const elsewhere = Boolean(route && working && (thread?.pendingTurn?.engine ?? route.active) !== route.target.engine);
  const steering = open && !elsewhere;
  const ready = !posting && !routing && !unsure && !offline && (!working || steering) && !uploading && (text.trim().length > 0 || attachments.length > 0);
  const cleared = useComposer((state) => state.sent[draftKey]);
  const seen = useRef(cleared);
  useEffect(() => {
    if (!cleared || cleared === seen.current) return;
    seen.current = cleared;
    setText((value) => (value === cleared.text ? "" : value));
    setCaret(null);
  }, [cleared]);

  // `/`·`@` 팝오버. 캐럿이 그 토막 안에 있는 동안만 뜨고, Esc로 닫으면 그 토막에서는 다시 뜨지 않는다.
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tall, setTall] = useState(false);
  const complete = useRef<CompleteHandle>(null);
  const nextCaret = useRef<number | null>(null);
  const listId = useId();
  const typing = useMemo(() => (caret === null ? null : chatTrigger(text, caret)), [text, caret]);
  const typingKey = typing && `${typing.kind}:${typing.start}`;
  const trigger = typing && typingKey !== dismissed && (typing.kind === "file" || relayBot) ? typing : null;
  useEffect(() => { if (dismissed && typingKey !== dismissed) setDismissed(null); }, [typingKey, dismissed]);
  // 그 봇의 스킬 이름을 미리 읽어 두면 `/`를 치자마자 뜬다.
  const commandKey = relayBot ? commandsKey(relayBot) : null;
  useEffect(() => { if (relayBot) void useChatCommands.getState().load(relayBot); }, [commandKey]);
  const known = useKnown(relayBot);
  // 쓰던 에이전트에는 있고 고른 에이전트에는 없는 명령. 그대로 보내면 글자로만 전해진다.
  const before = useMemo(() => (ownBot && route?.switching ? { ...ownBot, engine: route.active } : undefined), [ownBot, route?.switching, route?.active]);
  const knownBefore = useKnown(before);
  const listed = useChatCommands((state) => Boolean(commandKey && state.lists[commandKey]?.at && !state.lists[commandKey]?.error));
  const missing = useMemo(() => (before && listed ? [...new Set(chatCommandTokens(text).flatMap(({ value }) => { const name = chatCommandName(value, knownBefore); return name && !chatCommandName(value, known) ? [name] : []; }))] : []), [before, listed, text, knownBefore, known]);
  const tokens = useMemo(() => tokensOf(text, attachments, known), [text, attachments, known]);

  // 글 높이에 맞춰 입력 칸을 키운다(여덟 줄쯤까지).
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
    setTall(element.scrollHeight > 200);
    if (nextCaret.current !== null) { element.setSelectionRange(nextCaret.current, nextCaret.current); nextCaret.current = null; }
  }, [text]);
  const focusArea = () => { if (!touchScreen) area.current?.focus({ preventScroll: true }); };
  useEffect(focusArea, []);

  function change(value: string) {
    setText(value);
    if (value) drafts.set(draftKey, value); else drafts.delete(draftKey);
    // 글에서 지운 `@파일`은 첨부에서도 뺀다.
    const linked = mentions.get(draftKey);
    if (!linked?.size) return;
    const kept = new Set(chatMentionTokens(value).map((token) => token.value));
    for (const [at, item] of linked) {
      if (kept.has(at)) continue;
      linked.delete(at);
      if (useComposer.getState().attached[draftKey]?.some((entry) => attachmentKey(entry) === attachmentKey(item))) useComposer.getState().toggle(draftKey, item);
    }
  }
  /** 글을 바꾸고 캐럿을 그 자리에 둔다. */
  function rewrite(next: { text: string; caret: number }) {
    nextCaret.current = next.caret;
    change(next.text);
    setCaret(next.caret);
    area.current?.focus({ preventScroll: true });
    // 글이 그대로면 다시 그리지 않으므로 여기서 옮긴다.
    if (next.text === text) { area.current?.setSelectionRange(next.caret, next.caret); nextCaret.current = null; }
  }
  function follow(event: SyntheticEvent<HTMLTextAreaElement>) {
    const { selectionStart, selectionEnd } = event.currentTarget;
    setCaret(selectionStart === selectionEnd ? selectionStart : null);
  }
  /** 첨부를 붙이거나 뺀다. 뺀 것을 글에서 `@`로 가리키고 있으면 그 글도 지운다. */
  function toggle(item: ChatAttachment) {
    const key = attachmentKey(item);
    const removing = attachments.some((entry) => attachmentKey(entry) === key);
    useComposer.getState().toggle(draftKey, item);
    if (!removing) return;
    const linked = mentions.get(draftKey);
    for (const [at, entry] of linked ?? []) if (attachmentKey(entry) === key) { linked!.delete(at); change(withoutMention(text, at)); }
  }
  async function picked(pick: CompletePick) {
    if (!trigger) return;
    if (pick.kind === "file") {
      const { hit } = pick;
      if (pick.into) { rewrite(insertToken(text, trigger, folderToken(hit), false)); return; }
      const linked = mentions.get(draftKey) ?? new Map<string, ChatAttachment>();
      const item: ChatAttachment = { kind: hit.kind, name: hit.name, path: hit.path };
      rewrite(insertToken(text, trigger, fileToken(hit)));
      linked.set(hit.at.replaceAll("\"", ""), item);
      mentions.set(draftKey, linked);
      useComposer.getState().add(draftKey, [item]);
      return;
    }
    const { item } = pick;
    if (item.off && relayBot) {
      try {
        await useChatCommands.getState().enable(relayBot.id, item.name.replace(/^mcp:/, ""));
        useChat.getState().say(`「${item.name.replace(/^mcp:/, "")}」 MCP 서버를 이 봇에 켰습니다.`);
      } catch (error) { useChat.getState().say(errorText(error)); return; }
    }
    if (relayBot) rememberCommand(relayBot.engine, item.name);
    rewrite(insertToken(text, trigger, commandToken(item)));
  }
  async function submit(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (!ready) return;
    const sent = { text, attachments };
    const posted = route && threadId && !working ? useRoute.getState().start(threadId, { text: text.trim(), attachments }) : useChat.getState().send(text.trim(), attachments, draftTune);
    if (await posted) useComposer.getState().settle(draftKey, sent.text, sent.attachments);
    focusArea();
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (trigger && complete.current?.onKey(event)) { event.preventDefault(); event.stopPropagation(); return; }
    // 한글 조합 중의 Enter는 글자를 확정하는 것이므로 보내지 않는다. 화면 키보드에는 Shift+Enter가 없으므로 Enter로 줄을 바꾸고 단추로 보낸다.
    if (event.key === "Enter" && !touchScreen && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
  }

  /** 클립보드의 그림과 파일은 올려서 붙인다. 글은 평소처럼 입력 칸에 들어간다. */
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = uploadFilesOf(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void useComposer.getState().upload(draftKey, files);
  }

  async function pickTune(next: ChatTune) {
    if (!threadId) { draftTunes.set(draftKey, next); setDraftTune(next); return; }
    // 에이전트를 바꿀 수 있는 채팅에서는 고르기만 하고, 보낸 말이 받아들여질 때 채팅에 남는다.
    if (target) { useRoute.getState().choose(threadId, { target: { ...target, ...next } }); return; }
    const chat = useChat.getState();
    if (next.model !== tune.model && !await chat.setModel(threadId, next.model)) return;
    if (next.effort !== tune.effort) await chat.setEffort(threadId, next.effort);
  }
  /** 모델을 바꾸면, 그 모델이 받지 않는 추론 강도는 풀어 둔다. */
  function pickModel(next: string | null) {
    const listed = relayBot && useNativeBots.getState().models[relayBot.engine];
    const kept = Boolean(tune.effort && listed && effortsOf(listed, next ?? relayBot.model).includes(tune.effort));
    void pickTune({ model: next, effort: kept ? tune.effort : null });
  }

  return <form className="chat-composer" onSubmit={(event) => void submit(event)}>
    <div className="chat-composer-top">
      <AttachmentChips items={attachments} pending={uploading} onRemove={toggle} />
      <UsageMeter agent={target ? NATIVE_BOT_ENGINE_LABELS[target.engine] : agent} model={tune.model ?? relayBot?.model ?? null} working={working} />
    </div>
    {route && threadId && <RouteStrip threadId={threadId} route={route} waiting={elsewhere} missing={missing} onClose={focusArea} />}
    <div className="chat-input" data-routed={route ? "" : undefined}>
      {trigger && <ChatComplete ref={complete} key={trigger.kind} trigger={trigger} bot={relayBot} listId={listId} typed={() => trigger.end === text.length} onActive={setActiveId}
        onPick={(pick) => void picked(pick)} onClose={() => setDismissed(typingKey)} />}
      <AttachMenu threadId={threadId} attachments={attachments} onToggle={toggle} onUpload={(files) => void useComposer.getState().upload(draftKey, files)} />
      <div className="chat-field">
        {tokens.length > 0 && !tall && <div className="chat-field-tint" aria-hidden="true"><TokenText text={text} tokens={tokens} /></div>}
        <textarea ref={area} className="chat-textarea" rows={1} value={text} placeholder={unsure ? "먼저 위의 결과를 확인해 주세요" : steering ? "하는 일에 말을 더할 수 있습니다" : working ? "답이 끝나면 이어서 보낼 수 있습니다" : `${route?.switching && target ? NATIVE_BOT_ENGINE_LABELS[target.engine] : botName}에게 보낼 말`}
          aria-label="보낼 말" maxLength={100_000} onChange={(event) => { change(event.target.value); follow(event); }} onSelect={follow} onBlur={() => setCaret(null)} onKeyDown={onKeyDown} onPaste={onPaste}
          {...(trigger ? { "aria-autocomplete": "list" as const, "aria-controls": listId, "aria-expanded": true, ...(activeId ? { "aria-activedescendant": activeId } : {}) } : {})} />
      </div>
      {route && threadId && <AgentSelect threadId={threadId} bot={ownBot} route={route} onClose={focusArea} />}
      {relayBot && <div className="chat-input-tools">
        <ModelSelect bot={relayBot} value={tune.model} onChange={pickModel} onClose={focusArea} />
        <EffortSelect bot={relayBot} model={tune.model} value={tune.effort} onChange={(next) => void pickTune({ ...tune, effort: next })} onClose={focusArea} />
        {relayBot.engine !== "antigravity" && <ContextRing context={route && (route.switching || route.scope.mode !== "auto") ? undefined : context} />}
      </div>}
      {working && steering && ready && <button type="submit" className="chat-send" aria-label="말 더하기" title="하고 있는 일에 말을 더합니다 (Enter)" onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
      {working && threadId
        ? <button type="button" className="chat-send" data-kind="stop" aria-label={stoppable ? "답 멈추기" : "기다리기 그만두기"}
          title={stoppable ? "답 멈추기 (지금까지 한 일은 남고, 다시 보내면 같은 대화에서 이어집니다)" : "기다리기 그만두기 (봇은 멈추지 않습니다)"} onClick={() => void useChat.getState().stop(threadId)}><Square aria-hidden="true" /></button>
        : <button type="submit" className="chat-send" aria-label="보내기" title="보내기 (Enter)" disabled={!ready} data-busy={routing || undefined} onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
    </div>
    <p className="chat-hint">Enter로 보내고 Shift+Enter로 줄을 바꿉니다 · {relayBot && <><kbd>/</kbd>로 스킬과 명령을 부르고 </>}<kbd>@</kbd>로 파일을 가리킵니다</p>
  </form>;
}
