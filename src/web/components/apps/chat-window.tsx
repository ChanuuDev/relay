import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { create } from "zustand";
import { EditorContent, useEditor } from "@tiptap/react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, Bot, Check, ChevronDown, Copy, ExternalLink, FileText, Globe, Image as ImageIcon, Plus, Table2, MessagesSquare, Pencil, RefreshCw, RotateCcw, Search, Sparkles, Square, SquareArrowOutUpRight, SquarePen, SquareTerminal, Trash2, Upload, Wrench, type LucideIcon } from "lucide-react";
import { chatStepsOf, MAX_CHAT_ATTACHMENTS, relativeTime, type ChatStep, type ChatStepState } from "@relay/core";
import { Window } from "../desktop/window";
import { WindowTitleBar } from "../desktop/window-title-bar";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { useDesktop } from "../../lib/desktop-store";
import { providerIcon } from "../../lib/planner";
import { popoutApp } from "../../lib/popout";
import { popOut } from "../../lib/popout-open";
import { openLocalFile } from "../../lib/chat-open";
import { localPathOfUrl, resolveLocalPaths } from "../../lib/chat-markdown";
import { markdownExtensions } from "./markdown";
import { AttachMenu, AttachmentChips, attachmentKey, uploadAttachments, uploadFilesOf } from "./chat-attach";
import { agentProvider, groupThreads, useChat, type ChatAttachment, type ChatBot, type ChatGroup, type ChatMessage, type ChatThread } from "../../lib/chat";

const LIST_POLL_MS = 3_000;
const WORKING_POLL_MS = 1_200;
const BOTS_POLL_MS = 20_000;

/** 창이 열려 있는 동안 목록·봇·보고 있는 채팅을 주기적으로 맞춘다. 답을 기다리는 채팅이 있으면 더 자주 묻는다. */
function useChatPolling() {
  useEffect(() => {
    let stopped = false;
    let busy = false;
    let listAt = 0;
    let botsAt = 0;
    let detailAt = 0;
    const tick = async () => {
      if (stopped || busy || document.hidden) return;
      busy = true;
      try {
        const now = Date.now();
        const state = useChat.getState();
        const jobs: Array<Promise<void>> = [];
        const waiting = state.threads.some((thread) => thread.state === "working");
        if (now - listAt >= (state.status === "unavailable" ? 15_000 : waiting ? WORKING_POLL_MS : LIST_POLL_MS)) { listAt = now; jobs.push(state.refresh()); }
        if (state.status !== "unavailable" && now - botsAt >= BOTS_POLL_MS) { botsAt = now; jobs.push(state.refreshBots()); }
        if (state.view.kind === "thread" && state.status !== "unavailable") {
          const id = state.view.id;
          const detail = state.details[id];
          const listed = state.threads.find((thread) => thread.id === id);
          const working = (detail?.thread.state ?? listed?.state) === "working";
          // 목록의 채팅이 상세보다 새로우면(다른 창에서 말을 보냈다) 상세를 다시 읽는다.
          const stale = Boolean(detail && listed && (listed.updatedAt !== detail.thread.updatedAt || listed.messageCount !== detail.thread.messageCount || listed.state !== detail.thread.state));
          if (!detail || stale || (working && now - detailAt >= WORKING_POLL_MS)) { detailAt = now; jobs.push(state.load(id, working)); }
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

/** 봇의 얼굴: 봇을 돌리는 에이전트의 표식. 모르는 에이전트는 봇 그림이다. */
export function BotMark({ agent, size = 20 }: { agent?: string | null; size?: number }) {
  const provider = agentProvider(agent);
  return provider
    ? <img className="chat-mark" src={providerIcon(provider)} alt="" width={size} height={size} draggable={false} decoding="async" />
    : <span className="chat-mark chat-mark-plain" style={{ width: size, height: size }} aria-hidden="true"><Bot /></span>;
}

/** Relay Chat: 봇과 채팅하듯 말을 주고받는다. 왼쪽에 봇과 지난 채팅, 오른쪽에 대화와 입력창. */
export function ChatWindow() {
  // 별도 창에서는 이 단추가 없다(이미 운영체제 창이다).
  const tools = popoutApp ? undefined : <div className="chat-tools" role="group" aria-label="채팅 도구">
    <Button type="button" variant="ghost" size="icon-sm" id="chat-popout" aria-label="새 창으로 열기" title="새 창으로 열기: 다른 모니터로 옮길 수 있는 별도 창에 채팅을 엽니다"
      onClick={() => popOut("chat")}><SquareArrowOutUpRight aria-hidden="true" /></Button>
  </div>;
  return <Window id="chat" bodyClassName="chat-body" header={<WindowTitleBar id="chat" right={tools} />}>
    <ChatApp />
  </Window>;
}

function ChatApp() {
  useChatPolling();
  const status = useChat((state) => state.status);
  const view = useChat((state) => state.view);
  // 좁은 창에서는 목록과 대화 가운데 하나만 보인다.
  const [pane, setPane] = useState<"list" | "main">(view.kind === "none" ? "list" : "main");
  useEffect(() => { if (view.kind !== "none") setPane("main"); }, [view]);

  if (status === "unavailable") return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
    <strong>이 화면에서는 채팅을 쓸 수 없습니다</strong>
    <span>채팅은 봇이 있는 PC의 Relay가 맡습니다. 그 PC에서 Relay 앱이나 <code>relay web</code>으로 연 화면에서 써 주세요.</span>
  </div>;

  return <SplitView name="chat" label="봇 목록" className="chat-layout" data-pane={pane} defaultWidth={272} minWidth={220} maxWidth={420} minMain={360}
    side={<ChatSidebar />} main={<ChatMain onBack={() => setPane("list")} />} />;
}

function ChatSidebar() {
  const bots = useChat((state) => state.bots);
  const adapters = useChat((state) => state.adapters);
  const botsLoaded = useChat((state) => state.botsLoaded);
  const threads = useChat((state) => state.threads);
  const expanded = useChat((state) => state.expanded);
  const view = useChat((state) => state.view);
  const status = useChat((state) => state.status);
  const [refreshing, setRefreshing] = useState(false);
  const groups = useMemo(() => groupThreads(bots, threads, botsLoaded), [bots, threads, botsLoaded]);
  const broken = adapters.filter((adapter) => !adapter.ok && adapter.reason && adapter.id === "orca");

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useChat.getState().refreshBots(true), useChat.getState().refresh()]); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar material-chrome" aria-label="봇과 지난 채팅">
    <div className="chat-sidebar-head">
      <span>봇</span>
      <button type="button" className="chat-icon-button" aria-label="봇 목록 새로 고침" title="봇 목록 새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
    </div>
    {groups.length ? <ul className="chat-bots" aria-label="봇">
      {groups.map((group) => <BotGroup key={`${group.bot.adapterId}:${group.bot.id}`} group={group} open={Boolean(expanded[group.bot.id])}
        activeThread={view.kind === "thread" ? view.id : null} drafting={view.kind === "draft" && view.bot.id === group.bot.id} />)}
    </ul> : <div className="chat-empty chat-empty-side">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{!botsLoaded || status === "loading" ? "봇을 찾는 중…" : "채팅할 봇이 없습니다"}</strong>
      {botsLoaded && status !== "loading" && <>
        <span>Orca에서 봇을 만들거나, 블루프린트의 봇 목록에서 Webhook 봇을 등록하면 여기에 나옵니다.</span>
        <Button type="button" variant="outline" size="xs" onClick={() => useDesktop.getState().open("blueprint")}>블루프린트 열기</Button>
      </>}
    </div>}
    <div className="notes-footer chat-footer">
      <span>{status === "offline" ? "서버 연결 대기" : broken.length ? broken[0]!.reason : `봇 ${bots.length}개 · 채팅 ${threads.length}개`}</span>
      <span className="chat-footer-dot" data-state={status === "offline" || broken.length ? "warn" : "ok"} aria-hidden="true" />
    </div>
  </aside>;
}

function BotGroup({ group, open, activeThread, drafting }: { group: ChatGroup; open: boolean; activeThread: string | null; drafting: boolean }) {
  const { bot, threads, missing } = group;
  const working = threads.some((thread) => thread.state === "working");
  const listId = `chat-threads-${bot.adapterId}-${bot.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
  return <li className="chat-bot" data-open={open ? "" : undefined} data-missing={missing ? "" : undefined} data-status={bot.status}>
    <div className="chat-bot-row" data-active={drafting ? "" : undefined}>
      <button type="button" className="chat-bot-toggle" aria-expanded={open} aria-controls={listId} onClick={() => useChat.getState().toggle(bot.id)}
        title={missing ? "봇 목록에 없는 봇입니다. 지난 채팅은 볼 수 있습니다." : bot.description || bot.name}>
        <BotMark agent={bot.agent} size={22} />
        <span className="chat-bot-name">{bot.name}</span>
        {working && <span className="chat-dot" data-state="working" aria-label="답을 쓰는 중" />}
        {bot.status === "paused" && <span className="chat-bot-tag">일시 중지</span>}
        <ChevronDown className="chat-bot-chevron" aria-hidden="true" />
      </button>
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
            : <span className="chat-dot" data-state={thread.state} aria-label={thread.state === "working" ? "답을 쓰는 중" : "실패"} />}
        </button>
      </li>) : <li className="chat-threads-empty">아직 채팅이 없습니다</li>}
    </ul>}
  </li>;
}

function ChatMain({ onBack }: { onBack: () => void }) {
  const view = useChat((state) => state.view);
  const detail = useChat((state) => (state.view.kind === "thread" ? state.details[state.view.id] : undefined));
  const listed = useChat((state) => (state.view.kind === "thread" ? state.threads.find((thread) => thread.id === (state.view as { id: string }).id) : undefined));
  const bots = useChat((state) => state.bots);
  const notice = useChat((state) => state.notice);
  const dropKey = view.kind === "thread" ? view.id : view.kind === "draft" ? `draft:${view.bot.id}` : null;
  const [dropping, dropHandlers] = useFileDrop((files) => { if (dropKey) void useComposer.getState().upload(dropKey, files); });

  if (view.kind === "none") return <section className="chat-main" aria-label="대화">
    <div className="chat-empty">
      <span className="chat-empty-icon"><MessagesSquare aria-hidden="true" /></span>
      <strong>봇과 채팅하며 일해 보세요</strong>
      <span>왼쪽에서 봇의 <b>새 채팅</b>을 누르면 대화가 시작됩니다. 봇 이름을 누르면 지난 채팅이 펼쳐집니다.</span>
      <Button type="button" variant="ghost" size="xs" className="chat-back" onClick={onBack}><ArrowLeft aria-hidden="true" />봇 목록</Button>
    </div>
  </section>;

  const thread: ChatThread | undefined = view.kind === "thread" ? detail?.thread ?? listed : undefined;
  const bot: Pick<ChatBot, "name" | "agent" | "adapterId"> = view.kind === "draft" ? view.bot
    : { name: thread?.targetName ?? "", agent: thread?.agent ?? bots.find((item) => item.id === thread?.targetId)?.agent, adapterId: thread?.adapterId ?? "" };
  const key = view.kind === "thread" ? view.id : `draft:${view.bot.id}`;
  const messages = view.kind === "thread" ? detail?.messages ?? [] : [];
  const working = thread?.state === "working";

  return <section className="chat-main" aria-label="대화" data-dropping={dropping || undefined} {...dropHandlers}>
    <ChatHead key={`head:${key}`} thread={thread} bot={bot} draft={view.kind === "draft"} onBack={onBack} />
    <ChatScroll key={`scroll:${key}`} messages={messages} bot={bot} loading={view.kind === "thread" && !detail} draft={view.kind === "draft"} threadId={thread?.id} />
    {notice && <div className="chat-notice" role="alert"><AlertTriangle aria-hidden="true" /><span>{notice}</span>
      <button type="button" className="chat-icon-button" aria-label="알림 닫기" onClick={() => useChat.getState().say(null)}>×</button></div>}
    <ChatComposer key={`composer:${key}`} draftKey={key} botName={bot.name} working={working} threadId={thread?.id} />
    {dropping && <div className="chat-drop" aria-hidden="true"><span><Upload />놓으면 이 말에 붙입니다</span></div>}
  </section>;
}

function ChatHead({ thread, bot, draft, onBack }: { thread?: ChatThread; bot: Pick<ChatBot, "name" | "agent" | "adapterId">; draft: boolean; onBack: () => void }) {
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
    {thread && <div className="chat-head-actions">
      {thread.adapterId === "orca" && Boolean(thread.externalRef?.chatId) && <button type="button" className="chat-icon-button" aria-label="Orca에서 열기" title="Orca에서 이 채팅 열기"
        onClick={() => void useChat.getState().openInBot(thread.id)}><ExternalLink aria-hidden="true" /></button>}
      <button type="button" ref={renameRef} className="chat-icon-button" aria-label="이름 바꾸기" title="이름 바꾸기" onClick={() => setEditing(true)}><Pencil aria-hidden="true" /></button>
      <button type="button" className="chat-icon-button" aria-label="채팅 지우기" title="채팅 지우기" onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" /></button>
    </div>}
    {thread && <ConfirmDialog open={confirming} title="이 채팅을 지울까요?" confirmLabel="지우기"
      description={<>「{thread.title}」의 대화 기록을 Relay에서 지웁니다. 되돌릴 수 없으며, 봇 쪽에 남은 채팅은 지워지지 않습니다.</>}
      onConfirm={() => void useChat.getState().remove(thread.id)} onClose={() => setConfirming(false)} onCloseFocus={() => renameRef.current?.focus()} />}
  </header>;
}

function ChatScroll({ messages, bot, loading, draft, threadId }: { messages: ChatMessage[]; bot: Pick<ChatBot, "name" | "agent">; loading: boolean; draft: boolean; threadId?: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const last = messages[messages.length - 1];
  // 바뀐 것을 한 값으로: 말 수, 마지막 말의 상태·길이·진행 과정.
  const signature = `${messages.length}:${last?.state}:${last?.text.length}:${last?.activity?.tools}:${last?.activity?.notes.length}`;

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
    pinned.current = distance < 80;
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
              <li><Plus aria-hidden="true" />메모·파일 붙이기</li>
              <li><ImageIcon aria-hidden="true" />그림 붙여 넣기</li>
              <li><Table2 aria-hidden="true" />표·다이어그램으로 답</li>
            </ul>
          </div>
          : messages.map((message, index) => <MessageView key={message.id} message={message} bot={bot} last={index === messages.length - 1} threadId={threadId} />)}
      </div>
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
  return <EditorContent editor={editor} className="chat-reply" />;
});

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

type ToolRun = { name: string; count: number; state?: ChatStepState };
type StepRun = { kind: "tools"; items: ToolRun[] } | { kind: "note"; text: string } | { kind: "error"; text: string };

/** 걸음을 보이는 묶음으로 바꾼다: 잇달아 쓴 도구는 한 줄에 모으고, 같은 도구를 같은 상태로 거듭 쓴 것은 횟수로 줄인다. */
function runsOf(steps: readonly ChatStep[]): StepRun[] {
  const runs: StepRun[] = [];
  for (const step of steps) {
    if (step.kind !== "tool") { runs.push(step); continue; }
    let run = runs[runs.length - 1];
    if (!run || run.kind !== "tools") { run = { kind: "tools", items: [] }; runs.push(run); }
    const before = run.items[run.items.length - 1];
    if (before && before.name === step.name && before.state === step.state) before.count += 1;
    else run.items.push({ name: step.name, count: 1, ...(step.state ? { state: step.state } : {}) });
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
      ? <li key={index} className="chat-step" data-kind="tools">
        {run.items.map((tool, at) => {
          const Icon = toolIcon(tool.name);
          return <span key={at} className="chat-tool" data-state={tool.state} title={tool.state ? `${tool.name} · ${TOOL_STATE[tool.state]}` : tool.name}>
            <Icon aria-hidden="true" /><span className="chat-tool-name">{tool.name}</span>
            {tool.count > 1 && <span className="chat-tool-count">×{tool.count}</span>}
            {tool.state === "running" && <span className="chat-tool-spin" role="img" aria-label="실행 중" />}
            {tool.state === "failed" && <span className="chat-tool-failed">실패</span>}
          </span>;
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
  const label = pending
    ? `${activity?.tools ? `작업 중 · 도구 ${activity.tools}회${activity.lastTool ? ` (${activity.lastTool})` : ""}` : "답을 쓰는 중"} · ${elapsed(message.createdAt)}`
    : `진행 과정${activity?.tools ? ` · 도구 ${activity.tools}회` : ""}${notes.length ? ` · 중간 글 ${notes.length}개` : ""}`;
  const lastNote = pending && !open ? notes[notes.length - 1] : undefined;

  return <div className={pending ? "chat-activity chat-pending" : "chat-activity"} data-open={open || undefined}>
    <button type="button" className="chat-activity-toggle" aria-expanded={steps.length ? open : undefined} disabled={!steps.length}
      title={steps.length ? (open ? "진행 과정 접기" : "진행 과정 펼치기") : undefined} onClick={toggle}>
      {pending && <span className="chat-typing" aria-hidden="true"><i /><i /><i /></span>}
      <span className="chat-activity-label">{label}</span>
      {steps.length > 0 && <ChevronDown className="chat-activity-caret" aria-hidden="true" />}
    </button>
    {lastNote?.kind === "note" && <p className="chat-pending-note">{lastNote.text}</p>}
    {open && <ActivitySteps steps={steps} />}
  </div>;
}

function MessageView({ message, bot, last, threadId }: { message: ChatMessage; bot: Pick<ChatBot, "name" | "agent">; last: boolean; threadId?: string }) {
  const pending = message.role === "assistant" && message.state === "working";
  useSeconds(pending);

  if (message.role === "user") return <article className="chat-msg" data-role="user" aria-label="내가 보낸 말">
    <AttachmentChips items={message.attachments} />
    {message.text && <div className="chat-bubble">{message.text}</div>}
    <time className="chat-msg-time" dateTime={new Date(message.createdAt).toISOString()}>{timeOf(message.createdAt)}</time>
  </article>;

  return <article className="chat-msg" data-role="assistant" data-state={message.state} aria-label={`${bot.name}의 답`} aria-busy={pending || undefined}>
    <div className="chat-msg-head"><BotMark agent={bot.agent} size={18} /><span className="chat-msg-name">{bot.name}</span>
      {!pending && <time className="chat-msg-time" dateTime={new Date(message.updatedAt).toISOString()}>{timeOf(message.updatedAt)}</time>}
      {!pending && message.text && <CopyReply text={message.text} />}</div>
    <Activity message={message} pending={pending} />
    {!pending && <>
      {message.text ? <ReplyBody text={message.text} /> : message.state === "done" ? <p className="chat-silent">봇이 답을 남기지 않았습니다.</p> : null}
      {message.state === "failed" && <div className="chat-error" role="alert">
        <AlertTriangle aria-hidden="true" />
        <span>{message.error || "답을 받지 못했습니다."}</span>
        {last && threadId && <Button type="button" variant="outline" size="xs" onClick={() => void useChat.getState().retry(threadId)}><RotateCcw aria-hidden="true" />다시 보내기</Button>}
      </div>}
    </>}
  </article>;
}

/** 보내지 않은 글은 채팅마다 기억한다(다른 채팅을 보고 와도 남는다). */
const drafts = new Map<string, string>();

const NONE: ChatAttachment[] = [];
type ComposerState = {
  /** 채팅마다 아직 보내지 않은 첨부. */
  attached: Record<string, ChatAttachment[]>;
  /** 채팅마다 올리는 중인 파일 수. */
  uploading: Record<string, number>;
  toggle(key: string, item: ChatAttachment): void;
  add(key: string, items: ChatAttachment[]): void;
  clear(key: string): void;
  upload(key: string, files: File[]): Promise<void>;
};
/** 보내기 전의 첨부. 입력창의 `+`·붙여넣기와 대화 자리의 끌어 놓기가 함께 쓴다. */
const useComposer = create<ComposerState>((set, get) => ({
  attached: {}, uploading: {},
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
  clear(key) { set((state) => ({ attached: { ...state.attached, [key]: NONE } })); },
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

function ChatComposer({ draftKey, botName, working, threadId }: { draftKey: string; botName: string; working: boolean; threadId?: string }) {
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  const posting = useChat((state) => state.posting);
  const area = useRef<HTMLTextAreaElement>(null);
  const attachments = useComposer((state) => state.attached[draftKey] ?? NONE);
  const uploading = useComposer((state) => state.uploading[draftKey] ?? 0);
  const ready = !posting && !working && !uploading && (text.trim().length > 0 || attachments.length > 0);

  // 글 높이에 맞춰 입력 칸을 키운다(여덟 줄쯤까지).
  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text]);
  useEffect(() => { area.current?.focus({ preventScroll: true }); }, []);

  function change(value: string) {
    setText(value);
    if (value) drafts.set(draftKey, value); else drafts.delete(draftKey);
  }
  async function submit(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (!ready) return;
    const sent = text;
    if (await useChat.getState().send(sent.trim(), attachments)) {
      drafts.delete(draftKey);
      useComposer.getState().clear(draftKey);
      setText("");
    }
    area.current?.focus({ preventScroll: true });
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 한글 조합 중의 Enter는 글자를 확정하는 것이므로 보내지 않는다.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
  }

  /** 클립보드의 그림과 파일은 올려서 붙인다. 글은 평소처럼 입력 칸에 들어간다. */
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = uploadFilesOf(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void useComposer.getState().upload(draftKey, files);
  }

  return <form className="chat-composer" onSubmit={(event) => void submit(event)}>
    <AttachmentChips items={attachments} pending={uploading} onRemove={(item) => useComposer.getState().toggle(draftKey, item)} />
    <div className="chat-input">
      <AttachMenu threadId={threadId} attachments={attachments} onToggle={(item) => useComposer.getState().toggle(draftKey, item)} onUpload={(files) => void useComposer.getState().upload(draftKey, files)} />
      <textarea ref={area} className="chat-textarea" rows={1} value={text} placeholder={working ? "답이 끝나면 이어서 보낼 수 있습니다" : `${botName}에게 보낼 말`}
        aria-label="보낼 말" maxLength={100_000} onChange={(event) => change(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
      {working && threadId
        ? <button type="button" className="chat-send" data-kind="stop" aria-label="기다리기 그만두기" title="기다리기 그만두기 (봇은 멈추지 않습니다)" onClick={() => void useChat.getState().stop(threadId)}><Square aria-hidden="true" /></button>
        : <button type="submit" className="chat-send" aria-label="보내기" title="보내기 (Enter)" disabled={!ready}><ArrowUp aria-hidden="true" /></button>}
    </div>
    <p className="chat-hint">Enter로 보내고 Shift+Enter로 줄을 바꿉니다 · 그림과 파일은 붙여 넣거나 끌어 놓습니다</p>
  </form>;
}
