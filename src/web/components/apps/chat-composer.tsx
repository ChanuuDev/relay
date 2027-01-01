import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { create } from "zustand";
import { ArrowUp, FolderOpen, Square, TriangleAlert } from "lucide-react";
import { chatBuiltin, chatCommandName, chatGoalCommand, chatGoalError, type ChatCommandKind, type ChatGoal, type NativeBotEffort, chatCommandTokens, chatMentionTokens, chatTrigger, MAX_CHAT_ATTACHMENTS, NATIVE_BOT_ENGINE_LABELS, type ChatBotTarget, type ChatContext, type NativeBotEngine, type NativeBotLevel } from "@relay/core";
import { GoalBar } from "./chat-subagents";
import { touchScreen } from "../../lib/touch";
import { draftKeyOf, useChat, type ChatAttachment, type ChatThread, type ChatTune } from "../../lib/chat";
import { canConfigureBots, EFFORT_LABELS, effortsOf, errorText, modelsKey, NATIVE_ADAPTER, useNativeBots } from "../../lib/native-bots";
import { useSpaces } from "../../lib/chat-spaces";
import { commandTune, effectiveEffort } from "../../lib/chat-tune";
import { copyText, say } from "../../lib/feedback";
import { ChatCommandDialog, type CommandPanel } from "./chat-command-dialog";
import { commandToken, fileToken, folderToken, insertToken, rememberCommand, withoutMention } from "../../lib/chat-complete";
import { commandsKey, useChatCommands } from "../../lib/chat-commands";
import { readDrafts, touchDraft, type DroppedPath } from "../../lib/chat-drafts";
import { barePath } from "../../lib/files";
import { holdReload } from "../../lib/hold";
import { routeNow, useRoute, useRouteOf } from "../../lib/chat-route";
import { AgentSelect, DraftAgentSelect, ModeSelect, RouteStrip } from "./chat-agent-select";
import { BotSelect } from "./chat-bot-select";
import { AttachMenu, DraftAttachments, attachmentKey, uploadAttachments, uploadFilesOf } from "./chat-attach";
import { ChatComplete, type CompleteHandle, type CompletePick } from "./chat-complete";
import { ChatEditor, type ChatEditorHandle } from "./chat-editor";
import { ComposerMore, ContextRing, EffortSelect, ModelSelect, UsageMeter } from "./chat-meters";
import { tokensOf, useKnown } from "./chat-text";

/* 대화 위에 떠 있는 입력부: 첨부와 사용량, 다음 말을 받을 에이전트, 글 쓰는 칸과 그 아래의 도구. */

/** 보내지 않은 글은 채팅마다 기억한다. 다른 채팅을 보고 와도, 화면을 새로 열어도 남는다(chat-drafts.ts). */
const left = readDrafts();
const drafts = new Map(left.flatMap(([key, { text }]) => (text ? [[key, text] as const] : [])));
/** 글에 적은 `@경로`와 그것이 붙인 파일(채팅마다). 글에서 지우면 첨부도 빠지고, 첨부를 빼면 글에서도 지운다. */
const mentions = new Map(left.flatMap(([key, { links }]) => (links.length ? [[key, new Map(links)] as const] : [])));
const dropped = new Map(left.flatMap(([key, { paths }]) => paths ? [[key, paths] as const] : []));
const keep = (key: string) => touchDraft(key, () => ({ text: drafts.get(key) ?? "", files: useComposer.getState().attached[key] ?? [], links: [...(mentions.get(key) ?? [])], paths: dropped.get(key) }));

const NONE: ChatAttachment[] = [];
/** 적어 둔 글의 끝에 덧붙인다. kind를 주면 덧붙인 글이 경로라는 뜻이고, 입력창에는 아이콘과 이름으로 보인다. */
function addToDraft(key: string, text: string, kind?: DroppedPath["kind"]) {
  const before = drafts.get(key), start = before ? before.length + 2 : 0;
  drafts.set(key, before ? `${before}\n\n${text}` : text);
  if (kind) dropped.set(key, [...(dropped.get(key) ?? []), { start, end: start + text.length, kind }]);
  keep(key);
  window.dispatchEvent(new CustomEvent("relay-chat-draft", { detail: key }));
}
export const prefillRequest = (bot: string, request: string) => addToDraft("draft:native:" + bot, request);
export const addPath = (key: string, path: string) => addToDraft(key, path, "file");
export const addText = (key: string, text: string) => addToDraft(key, text);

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
  upload(key: string, files: File[]): Promise<boolean>;
};
/** 보내기 전의 첨부. 입력창의 `+`·붙여넣기와 대화 자리의 끌어 놓기가 함께 쓴다. */
export const useComposer = create<ComposerState>((set, get) => ({
  attached: Object.fromEntries(left.flatMap(([key, { files }]) => (files.length ? [[key, files] as const] : []))), uploading: {}, sent: {},
  toggle(key, item) {
    const current = get().attached[key] ?? NONE;
    const id = attachmentKey(item);
    const next = current.some((entry) => attachmentKey(entry) === id) ? current.filter((entry) => attachmentKey(entry) !== id) : [...current, item];
    set((state) => ({ attached: { ...state.attached, [key]: next } }));
    keep(key);
  },
  add(key, items) {
    if (!items.length) return;
    const current = get().attached[key] ?? NONE;
    const seen = new Set(current.map(attachmentKey));
    const fresh = items.filter((item) => !seen.has(attachmentKey(item)) && Boolean(seen.add(attachmentKey(item))));
    const room = Math.max(0, MAX_CHAT_ATTACHMENTS - current.length);
    if (fresh.length > room) useChat.getState().say(`한 번에 ${MAX_CHAT_ATTACHMENTS}개까지 붙일 수 있습니다.`);
    set((state) => ({ attached: { ...state.attached, [key]: [...current, ...fresh.slice(0, room)] } }));
    keep(key);
  },
  settle(key, text, attachments) {
    if ((drafts.get(key) ?? "") === text) { drafts.delete(key); mentions.delete(key); dropped.delete(key); }
    draftTunes.delete(key);
    const gone = new Set(attachments.map(attachmentKey));
    set((state) => ({ attached: { ...state.attached, [key]: (state.attached[key] ?? NONE).filter((item) => !gone.has(attachmentKey(item))) }, sent: { ...state.sent, [key]: { text } } }));
    keep(key);
  },
  async upload(key, files) {
    if (!files.length) return false;
    const bump = (delta: number) => set((state) => ({ uploading: { ...state.uploading, [key]: Math.max(0, (state.uploading[key] ?? 0) + delta) } }));
    bump(files.length);
    try {
      const items = await uploadAttachments(files);
      get().add(key, items);
      return items.length === files.length && items.every((item) => get().attached[key]?.some((entry) => attachmentKey(entry) === attachmentKey(item)));
    } finally { bump(-files.length); }
  },
}));

// 보내거나 올리는 중에 새로 고치면 받아들여졌는지 알 수 없게 된다.
holdReload(() => Object.values(useComposer.getState().uploading).some((count) => count > 0) ? "올리는 중인 파일이 있습니다" : (useChat.getState().posting || useRoute.getState().pending !== null) && "보내는 중인 채팅이 있습니다");

/** 파일을 끌어 올리는 동안 표시를 켜고, 놓으면 그 파일들을 넘긴다. 글이나 창 안의 다른 끌기는 건드리지 않는다. */
export function useFileDrop(onFiles: (files: File[]) => void) {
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

/** 새 채팅에서 고른 에이전트·모델·추론 강도. 첫 말에 실어 보내고 잊는다. */
type DraftTune = ChatTune & { engine: NativeBotEngine | null };
const draftTunes = new Map<string, DraftTune>();
/** 지속 모드를 끄면 이 화면에서 직전에 골랐던 강도로 돌아간다. */
const beforePersistent = new Map<string, { botId: string; model: string | null; effort: NativeBotEffort | null }>();
const PLAIN: DraftTune = { engine: null, model: null, effort: null };

/** 보내기를 눌러도 초점을 입력 칸에 두어, 이어 말할 때 휴대폰 키보드가 내려갔다 올라오지 않게 한다. */
const keepKeyboard = (event: MouseEvent) => event.preventDefault();

const noFocus = () => {};

/**
 * open은 봇이 답하는 중에도 말을 더할 수 있는 채팅이다(Relay 봇). relayBotId는 Relay 봇의 ID, agent는 봇을 돌리는 에이전트의 이름이다.
 * spaceId가 있으면 스페이스의 채팅이다. 질문마다 배치된 봇 가운데 하나를 골라 보낸다(relayBotId는 마지막으로 말을 맡긴 봇이고, 새 채팅에서는 고르기 전까지 null이다).
 */
export function ChatComposer({ editor, draftKey, botName: _botName, working, open, thread, relayBotId, spaceId, agent, model, effort, context, goal, unsure, children }: {
  children: ReactNode;
  goal?: ChatGoal;
  editor: RefObject<ChatEditorHandle | null>; draftKey: string; botName: string; working: boolean; open: boolean; thread?: ChatThread; relayBotId: string | null; spaceId?: string | null; agent?: string; context?: ChatContext;
  /** 앞의 답이 어떻게 끝났는지 몰라, 확인하기 전에는 보낼 수 없다. */
  unsure: boolean;
} & ChatTune) {
  const threadId = thread?.id;
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  const threadBot = useNativeBots((state) => (relayBotId ? state.items.find((item) => item.id === relayBotId) : undefined));
  const hosted = useChat((state) => state.hosted);
  // 다음 말을 받을 에이전트. 모델·강도·사용량·`/` 목록은 모두 그 에이전트를 기준으로 보인다.
  const route = useRouteOf(thread, threadBot), target = route?.target;
  // 스페이스의 채팅에서는 다음 말을 받을 봇도 고른다. 그 봇의 설정으로 모드·모델·명령 목록을 보인다.
  const botId = spaceId ? target?.botId ?? relayBotId : relayBotId;
  const ownBot = useNativeBots((state) => (botId ? state.items.find((item) => item.id === botId) : undefined));
  const space = useSpaces((state) => (spaceId ? state.items.find((item) => item.id === spaceId) : undefined));
  const pickedName = useChat((state) => (threadId && botId ? state.targets[threadId]?.data?.bots?.find((item) => item.botId === botId)?.name : undefined)) ?? ownBot?.name;
  const [draftTune, setDraftTune] = useState<DraftTune>(() => draftTunes.get(draftKey) ?? PLAIN);
  const draftEngine = !threadId && hosted && ownBot ? draftTune.engine ?? ownBot.engine : null;
  const chosenEngine = target?.engine ?? draftEngine ?? ownBot?.engine;
  const relayBot = useMemo(() => (ownBot && chosenEngine && chosenEngine !== ownBot.engine ? { ...ownBot, engine: chosenEngine, model: null, effort: null } : ownBot), [ownBot, chosenEngine]);
  const tune: ChatTune = target ? { model: target.model, effort: target.effort } : threadId ? { model, effort } : draftTune;
  const stoppable = Boolean(relayBotId);
  const activeGoal = working && stoppable && (goal?.status === "active" || goal?.status === "starting") ? goal : null;
  const [stopping, setStopping] = useState(false);
  async function stop() {
    if (!threadId || stopping) return;
    setStopping(true);
    try { await useChat.getState().stop(threadId); } finally { setStopping(false); }
  }
  const posting = useChat((state) => state.posting);
  const attachments = useComposer((state) => state.attached[draftKey] ?? NONE);
  const uploading = useComposer((state) => state.uploading[draftKey] ?? 0);
  const routing = useRoute((state) => state.pending !== null);
  const offline = useChat((state) => state.offline);
  // 답하는 중에는 그 에이전트에게만 말을 더할 수 있다. 다른 에이전트를 골라 두었으면 끝날 때까지 기다린다.
  const elsewhere = Boolean(route && working && ((thread?.pendingTurn?.engine ?? route.active) !== route.target.engine || (route.botId !== null && (thread?.pendingTurn?.botId ?? route.activeBot) !== route.botId)));
  const pending = thread?.pendingTurn;
  const liveEngine = pending?.engine && pending.engine !== "grok";
  const steering = open && !elsewhere && (!pending || pending.state === "accepted");
  const queue = working && !open && !liveEngine && !elsewhere && Boolean(thread?.pendingTurn && thread.routeVersion !== undefined);
  const [savingMode, setSavingMode] = useState(false);
  const [panel, setPanel] = useState<CommandPanel | null>(null);
  const permissions = useRef<HTMLButtonElement>(null), usage = useRef<HTMLButtonElement>(null);
  const [filter, setFilter] = useState<ChatCommandKind | null>(null);
  async function changeMode(level: NativeBotLevel, ask: boolean) {
    if (!ownBot || savingMode) return;
    setSavingMode(true);
    try {
      await useNativeBots.getState().update(ownBot.id, { level, ask });
      if (threadId) void useChat.getState().loadTargets(threadId, true);
    } catch (error) { useChat.getState().say(errorText(error)); }
    finally { setSavingMode(false); }
  }
  // 작업 디렉토리를 쓸 수 없으면 다른 폴더에서 돌리지 않고 보내기를 막는다. 스페이스에서는 보낼 봇을 골라야 한다.
  const blocked = Boolean(spaceId && (!botId || space?.workDirIssue));
  const ready = !savingMode && !posting && !routing && !unsure && !offline && !blocked && (!working || steering || queue) && !uploading && (text.trim().length > 0 || attachments.length > 0);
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
  const complete = useRef<CompleteHandle>(null);
  const listId = useId();
  const typing = useMemo(() => (caret === null ? null : chatTrigger(text, caret)), [text, caret]);
  const typingKey = typing && `${typing.kind}:${typing.start}`;
  const trigger = typing && typingKey !== dismissed && (typing.kind === "file" || relayBot) ? typing : null;
  useEffect(() => { if (dismissed && typingKey !== dismissed) setDismissed(null); }, [typingKey, dismissed]);
  useEffect(() => { if (!trigger) setFilter(null); }, [trigger]);
  // 그 봇의 스킬 이름을 미리 읽어 두면 `/`를 치자마자 뜬다.
  const commandKey = relayBot ? commandsKey(relayBot) : null;
  useEffect(() => { if (relayBot) void useChatCommands.getState().load(relayBot); }, [commandKey]);
  const known = useKnown(relayBot);
  // 쓰던 에이전트에는 있고 고른 에이전트에는 없는 명령. 그대로 보내면 글자로만 전해진다.
  const before = useMemo(() => (threadBot && route?.switching ? { ...threadBot, engine: route.active } : undefined), [threadBot, route?.switching, route?.active]);
  const knownBefore = useKnown(before);
  const listed = useChatCommands((state) => Boolean(commandKey && state.lists[commandKey]?.at && !state.lists[commandKey]?.error));
  const missing = useMemo(() => (before && listed ? [...new Set(chatCommandTokens(text).flatMap(({ value }) => { const name = chatCommandName(value, knownBefore); return name && !chatCommandName(value, known) ? [name] : []; }))] : []), [before, listed, text, knownBefore, known]);
  const paths = dropped.get(draftKey);
  const tokens = useMemo(() => tokensOf(text, attachments, known, paths), [text, attachments, known, paths]);

  const focusArea = () => { if (!touchScreen) editor.current?.focus(); };
  useEffect(focusArea, []);
  useEffect(() => {
    const load = (event: Event) => { if ((event as CustomEvent).detail === draftKey) setText(drafts.get(draftKey) ?? ""); };
    window.addEventListener("relay-chat-draft", load);
    return () => window.removeEventListener("relay-chat-draft", load);
  }, [draftKey]);

  function change(value: string, paths?: DroppedPath[]) {
    if (paths?.length) dropped.set(draftKey, paths); else dropped.delete(draftKey);
    setText(value);
    if (value) drafts.set(draftKey, value); else drafts.delete(draftKey);
    keep(draftKey);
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
  /** 글을 바꾸고 캐럿을 그 자리에 둔다. 글이 바뀐 것은 입력칸이 change로 알려 온다. */
  function rewrite(next: { text: string; caret: number }) {
    editor.current?.rewrite(next);
    setCaret(next.caret);
  }
  /** 첨부를 붙이거나 뺀다. 뺀 것을 글에서 `@`로 가리키고 있으면 그 글도 지운다. */
  function toggle(item: ChatAttachment) {
    const key = attachmentKey(item);
    const removing = attachments.some((entry) => attachmentKey(entry) === key);
    useComposer.getState().toggle(draftKey, item);
    if (!removing) return;
    const linked = mentions.get(draftKey);
    for (const [at, entry] of linked ?? []) if (attachmentKey(entry) === key) {
      linked!.delete(at);
      const next = withoutMention(text, at);
      rewrite({ text: next, caret: next.length });
    }
  }
  async function picked(pick: CompletePick) {
    if (!trigger) return;
    if (pick.kind === "file") {
      const { hit } = pick;
      if (pick.into) { rewrite(insertToken(text, trigger, folderToken(hit), false)); return; }
      const linked = mentions.get(draftKey) ?? new Map<string, ChatAttachment>();
      const item: ChatAttachment = { kind: hit.kind, name: hit.name, path: hit.path };
      if (!editor.current?.insertPath(barePath(hit.path), hit.kind, { ...trigger, raw: fileToken(hit) })) {
        useChat.getState().say("입력 길이를 초과해 경로를 넣지 못했습니다.");
        return;
      }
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
  async function post(message: string, config = draftTune) {
    const sent = { text, attachments };
    const trim = text.trimEnd().length - message.length;
    const ranges = paths?.map(({ start, end, kind }) => ({ start: start - trim, end: end - trim, kind }));
    const posted = route && threadId && !working ? useRoute.getState().start(threadId, { text: message, attachments, paths: ranges }) : useChat.getState().send(message, attachments, config, queue ? "queue" : "steer", ranges);
    if (await posted) {
      const next = useChat.getState().view, previous = beforePersistent.get(draftKey);
      if (!threadId && previous) {
        if (next.kind === "thread") beforePersistent.set(next.id, previous);
        beforePersistent.delete(draftKey);
      }
      useComposer.getState().settle(draftKey, sent.text, sent.attachments);
    }
    focusArea();
  }

  async function applyTune(next: ChatTune, task?: string) {
    if (!relayBot || !ready) return;
    setPanel(null);
    if (!await pickTune(next) || draftKeyOf(useChat.getState().view) !== draftKey) return;
    if (task) return post(task, { ...draftTune, model: next.model, effort: next.effort });
    if (drafts.get(draftKey) === text) rewrite({ text: "", caret: 0 });
    const effort = effectiveEffort(relayBot, next);
    say(`${next.model ?? relayBot.model ?? "기본 모델"} · ${effort ? EFFORT_LABELS[effort] : "기본 강도"}`, "done");
  }

  async function submit(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (!ready) return;
    const message = text.trim();
    if (relayBot && (relayBot.engine === "claude" || relayBot.engine === "antigravity") && /^\/persist(?:a|e)nt(?:\s|$)/i.test(message) && !known(message.split(/\s/)[0]!.slice(1))) {
      return say("지속 모드는 지원하는 GPT 모델에서만 쓸 수 있습니다. 이 에이전트에는 /goal로 목표를 지정할 수 있습니다.");
    }
    const command = relayBot && chatBuiltin(relayBot.engine, message);
    if (!command || !relayBot) return post(message);
    const { name, argument } = command;
    const chat = useChat.getState();
    const replace = (value = "") => { setDismissed(null); rewrite({ text: value, caret: value.length }); };
    if (name === "goal") {
      const request = chatGoalCommand(message)!;
      const error = chatGoalError(relayBot.engine, request, !!attachments.length);
      if (error) return say(error);
      if (request.action === "set") {
        if (working) return say("진행 중인 답을 멈추거나 마친 뒤 새 목표를 보내 주세요.");
        return post(message);
      }
      if (request.action === "get" && (working || !threadId || relayBot.engine === "antigravity")) {
        replace();
        return say(activeGoal ? `목표${activeGoal.status === "starting" ? " 준비 중" : ""}: ${activeGoal.objective}` : "진행 중인 목표가 없습니다.");
      }
      if (working && request.action === "clear") {
        if (!activeGoal) return say("중단할 목표가 없습니다.");
        replace();
        return stop();
      }
      if (!threadId || relayBot.engine === "antigravity") return say("진행 중인 목표가 없습니다.");
      if (working && (request.action !== "pause" || activeGoal?.status !== "active")) return say("진행 중인 목표만 일시정지할 수 있습니다.");
      return post(message);
    }
    if (working && !["status", "copy", "usage", "help", "skills", "mcp", "mention"].includes(name)) return say("답이 끝난 뒤 명령을 보내 주세요.");
    if (name === "model" || name === "effort" || name === "persistent") {
      const models = useNativeBots.getState().models[modelsKey(relayBot.engine, relayBot.peer?.id)];
      const last = beforePersistent.get(draftKey);
      const previous = last?.botId === relayBot.id && last.model === (tune.model ?? relayBot.model) ? last.effort : undefined;
      const choice = commandTune(name, argument, relayBot, tune, models, previous);
      if ("error" in choice) return say(choice.error);
      if ("pick" in choice) return setPanel(choice);
      return applyTune(choice.tune, choice.task);
    }
    if (name === "compact") {
      if (!canCompact || attachments.length) return say("이어 가는 채팅에서 첨부 없이 정리해 주세요.");
      if (argument && relayBot.engine !== "claude") return say("/compact만 입력해 주세요.");
      return post(argument ? message : "/compact");
    }
    if (["plan", "grill-me", "browser", "swarm"].includes(name) && !argument) {
      replace(`/${name} `);
      return say("명령 뒤에 할 일을 이어서 입력해 주세요.");
    }
    if (name === "review" && attachments.some(item => item.kind === "image")) return say("Codex 검토에는 그림을 첨부할 수 없습니다.");
    if (name === "rename") {
      if (!threadId || attachments.length) return say("기존 채팅에서 첨부 없이 제목을 입력해 주세요.");
      if (!argument) { replace("/rename "); return say("새 제목을 입력해 주세요."); }
      if (await chat.rename(threadId, argument) && drafts.get(draftKey) === text && draftKeyOf(useChat.getState().view) === draftKey) replace();
      return;
    }
    if (argument) {
      if (["status", "copy", "help", "skills", "mcp", "mention", "new", "permissions", "usage"].includes(name)) return say(`/${name}만 입력해 주세요.`);
      return post(message);
    }
    if (name === "skills" || name === "mcp" || name === "help") {
      const kind = name === "skills" ? "skill" : name === "help" ? "command" : "mcp";
      if (!commandKey || !useChatCommands.getState().lists[commandKey]?.items.some(item => item.kind === kind)) return say("이 봇에서 사용할 수 있는 항목이 없습니다.");
      setFilter(kind);
      return replace("/");
    }
    if (name === "mention") return replace("@");
    if (name === "status") { replace(); return setPanel({ pick: "status" }); }
    if (name === "usage" || name === "permissions") {
      const button = name === "usage" ? usage.current : permissions.current;
      if (!button || button.disabled) return say(name === "usage" ? "현재 사용량을 확인할 수 없습니다." : "지금은 권한 설정을 열 수 없습니다.");
      replace();
      return button.click();
    }
    if (name === "copy") {
      const last = threadId && chat.details[threadId]?.messages.findLast(item => item.role === "assistant" && item.state === "done" && item.text);
      if (!last) return say("복사할 답변이 없습니다.");
      replace();
      return copyText(last.text);
    }
    if (name === "new") {
      if (attachments.length) return say("첨부를 먼저 확인해 주세요.");
      const bot = chat.bots.find(item => item.id === `${NATIVE_ADAPTER}:${relayBot.id}`);
      if (!bot && !spaceId) return say("새 채팅을 시작할 봇을 찾지 못했습니다.");
      replace();
      return spaceId ? chat.openSpace(spaceId, bot) : chat.draft(bot!);
    }
    return post(message);
  }
  /** 팝오버가 떠 있으면 글쇠를 먼저 받는다. */
  function onKey(event: globalThis.KeyboardEvent): boolean {
    if (!trigger || !complete.current?.onKey(event)) return false;
    event.stopPropagation();
    return true;
  }
  /** 클립보드의 그림과 파일은 올려서 붙인다. 글은 평소처럼 입력 칸에 들어간다. */
  function onFiles(data: DataTransfer): boolean {
    const files = uploadFilesOf(data);
    if (files.length) void useComposer.getState().upload(draftKey, files);
    return files.length > 0;
  }

  async function pickTune(next: ChatTune): Promise<boolean> {
    if (!threadId) {
      const updated: DraftTune = { engine: draftTune.engine, model: next.model, effort: next.effort };
      draftTunes.set(draftKey, updated);
      setDraftTune(updated);
    } else if (target) {
      // 처음 보낸 말이 받아들여질 때 채팅에 남는다.
      useRoute.getState().choose(threadId, { target: { ...target, model: next.model, effort: next.effort } });
    } else {
      const chat = useChat.getState();
      if (next.model !== tune.model && !await chat.setModel(threadId, next.model)) return false;
      if (next.effort !== tune.effort && !await chat.setEffort(threadId, next.effort)) return false;
    }
    if (relayBot?.engine === "codex" && next.effort === "persistent" && effectiveEffort(relayBot, tune) !== "persistent") {
      beforePersistent.set(draftKey, { botId: relayBot.id, model: next.model ?? relayBot.model, effort: next.model === tune.model ? tune.effort : null });
    } else if (next.effort !== "persistent") beforePersistent.delete(draftKey);
    return true;
  }
  /** 새 채팅을 시작할 에이전트를 바꾼다. 모델과 추론 강도는 에이전트마다 다르므로 함께 비운다. */
  function pickDraftEngine(next: NativeBotEngine) {
    if (!ownBot || next === draftEngine) return;
    const updated: DraftTune = { engine: next === ownBot.engine ? null : next, model: null, effort: null };
    if (updated.engine || updated.model || updated.effort) draftTunes.set(draftKey, updated); else draftTunes.delete(draftKey);
    setDraftTune(updated);
  }
  /** 스페이스의 채팅에서 다음 말을 받을 봇을 고른다. 그 봇이 이 채팅에서 마지막으로 쓴 설정을 되살리고, 없으면 봇의 기본값으로 시작한다. */
  function pickBot(bot: ChatBotTarget) {
    if (threadId) {
      const now = routeNow(threadId);
      useRoute.getState().choose(threadId, { target: now && bot.botId === now.botId ? now : { botId: bot.botId, ...(bot.last ?? { engine: bot.defaults.engine, model: null, effort: null }) } });
      return;
    }
    if (!spaceId) return;
    draftTunes.delete(draftKey);
    setDraftTune(PLAIN);
    useChat.getState().openSpace(spaceId, { id: `${NATIVE_ADAPTER}:${bot.botId}`, adapterId: NATIVE_ADAPTER, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.defaults.engine], ...(bot.description ? { description: bot.description } : {}), status: "online" });
  }
  function pickBotEngine(next: NativeBotEngine, bot: ChatBotTarget) {
    if (!threadId) { pickDraftEngine(next); return; }
    const now = routeNow(threadId);
    useRoute.getState().choose(threadId, { target: now && bot.botId === now.botId && next === now.engine ? now : bot.last?.engine === next ? { botId: bot.botId, ...bot.last } : { botId: bot.botId, engine: next, model: null, effort: null } });
  }
  function restoreBot(bot: ChatBotTarget) {
    if (threadId) { useRoute.getState().choose(threadId, { target: { botId: bot.botId, engine: bot.defaults.engine, model: null, effort: null } }); return; }
    draftTunes.delete(draftKey);
    setDraftTune(PLAIN);
  }
  /** 모델을 바꾸면, 그 모델이 받지 않는 추론 강도는 풀어 둔다. */
  function pickModel(next: string | null) {
    const listed = relayBot && useNativeBots.getState().models[modelsKey(relayBot.engine, relayBot.peer?.id)];
    const kept = Boolean(tune.effort && listed && effortsOf(listed, next ?? relayBot.model).includes(tune.effort));
    void pickTune({ model: next, effort: kept ? tune.effort : null });
  }

  const placeholder = spaceId && !botId ? "Pick a bot, then ask anything..." : unsure ? "Check result above" : steering ? "Add a follow-up..." : queue ? "Queue next message..." : working && liveEngine && !elsewhere ? "Starting up..." : working ? "Waiting for reply..." : "Ask anything...";
  const measured = route && (route.switching || route.scope.mode !== "auto") ? undefined : context;
  // 정리는 현재 세션에만 보낸다. 쓰던 글과 첨부는 전송하거나 비우지 않는다.
  const canCompact = threadId && !working && !pending && !savingMode && !posting && !routing && !unsure && !offline && !blocked && !route?.switching && (!route || route.scope.mode === "auto");
  const meter = relayBot ? {
    context: measured,
    unavailable: chosenEngine === "antigravity" && Boolean(threadId) && !measured,
    onCompact: chosenEngine !== "codex" && chosenEngine !== "claude" && chosenEngine !== "antigravity" ? undefined : !canCompact ? null : () => {
      if (route) void useRoute.getState().start(threadId, { text: "/compact", attachments: [] });
      else void useChat.getState().send("/compact", []);
    },
  } : undefined;
  return <form className="chat-composer" onSubmit={(event) => void submit(event)}>
    <DraftAttachments items={attachments} pending={uploading} onRemove={toggle} draftKey={draftKey} />
    {space?.workDirIssue && <div className="chat-route chat-workdir-issue" role="alert">
      <p className="chat-route-warn"><TriangleAlert aria-hidden="true" /><span>{space.workDirIssue.message}</span></p>
      <button type="button" className="chat-route-scope" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}>스페이스 설정</button>
    </div>}
    {route && threadId && <RouteStrip threadId={threadId} route={route} waiting={elsewhere} missing={missing} botName={pickedName} onClose={focusArea} />}
    <GoalBar key={draftKey} goal={activeGoal} stopping={stopping} onStop={stop} />
    {children}
    {/* 위는 전체 폭의 본문, 아래는 도구다. 어떤 도구를 보이는지는 본문의 폭을 바꾸지 않는다. */}
    <div className="chat-input">
      {trigger && <ChatComplete ref={complete} key={trigger.kind + filter} initialFilter={filter} trigger={trigger} bot={relayBot} listId={listId} typed={() => trigger.end === text.length} onActive={setActiveId}
        onPick={(pick) => void picked(pick)} onClose={() => setDismissed(typingKey)} />}
      <ChatEditor ref={editor} value={text} label="보낼 말" placeholder={placeholder} marks={tokens} maxLength={100_000} onChange={change} onCaret={setCaret} onKey={onKey} onSubmit={() => void submit()} onFiles={onFiles}
        attributes={trigger ? { "aria-autocomplete": "list", "aria-controls": listId, "aria-expanded": "true", "aria-activedescendant": activeId ?? undefined } : undefined} />
      <div className="chat-tools">
        <AttachMenu threadId={threadId} attachments={attachments} onToggle={toggle} onUpload={(files) => useComposer.getState().upload(draftKey, files)} />
        {spaceId ? <BotSelect spaceId={spaceId} threadId={threadId} botId={botId} activeBotId={route?.activeBot ?? null} engine={chosenEngine ?? null} chosen={Boolean(route?.chosen)}
          tuned={Boolean(ownBot && (chosenEngine !== ownBot.engine || tune.model || tune.effort))} onPick={pickBot} onEngine={pickBotEngine} onRestore={restoreBot} onClose={focusArea}
          tuning={relayBot && <>
            <div className="chat-bot-tune-row"><span>모델</span><ModelSelect bot={relayBot} value={tune.model} onChange={pickModel} onClose={noFocus} /></div>
            <div className="chat-bot-tune-row"><span>Effort</span><EffortSelect bot={relayBot} model={tune.model} value={tune.effort} onChange={(next) => void pickTune({ ...tune, effort: next })} onClose={noFocus} /></div>
          </>} />
          : route && threadId ? <AgentSelect threadId={threadId} bot={ownBot} route={route} onClose={focusArea} /> : draftEngine && ownBot && <DraftAgentSelect bot={ownBot} engine={draftEngine} onPick={pickDraftEngine} onClose={focusArea} />}
        <div className="chat-tools-end">
          {relayBot && <>
            {!spaceId && <>
              <ModelSelect bot={relayBot} value={tune.model} onChange={pickModel} onClose={focusArea} />
              <EffortSelect bot={relayBot} model={tune.model} value={tune.effort} onChange={(next) => void pickTune({ ...tune, effort: next })} onClose={focusArea} />
            </>}
            {meter && <ContextRing {...meter} />}
          </>}
          <ComposerMore bot={relayBot} model={tune.model} effort={tune.effort} onEffort={(next) => void pickTune({ ...tune, effort: next })} context={meter} onFormat={(kind) => editor.current?.format(kind)} />
          {working && ready && <button type="submit" className="chat-send" aria-label={queue ? "대기열에 보내기" : "말 더하기"} onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
          {working && threadId
            ? <button type="button" className="chat-send" data-kind="stop" aria-label={stoppable ? "답 멈추기" : "기다리기 그만두기"}
              disabled={stopping} onClick={() => void stop()}><Square aria-hidden="true" /></button>
            : <button type="submit" className="chat-send" aria-label="보내기" disabled={!ready} data-busy={routing || undefined} onMouseDown={keepKeyboard}><ArrowUp aria-hidden="true" /></button>}
        </div>
      </div>
    </div>
    {/* 이 말이 어떤 조건으로 도는지: 봇의 권한 · 작업 폴더 · 남은 한도. 쓰는 동안 눈에 걸리지 않게 입력창 아래에 둔다. */}
    <div className="chat-composer-foot">
      {ownBot && canConfigureBots && <ModeSelect triggerRef={permissions} bot={ownBot} engine={chosenEngine ?? ownBot.engine} disabled={savingMode || working || posting || routing || unsure || offline} onChange={changeMode} onClose={focusArea} />}
      {space?.workDir && <span className="chat-workdir" data-tone={space.workDirIssue ? "warn" : undefined} data-tooltip={space.workDirIssue?.message ?? `작업 디렉토리: ${space.workDir.startsWith("relay-device://") ? space.workDirName ?? "" : space.workDir}`}>
        <FolderOpen aria-hidden="true" /><span>{space.workDirName ?? space.workDir}</span></span>}
      {(!botId || ownBot) && <UsageMeter triggerRef={usage} bot={ownBot} agent={chosenEngine ? NATIVE_BOT_ENGINE_LABELS[chosenEngine] : agent} model={tune.model ?? relayBot?.model ?? null} working={working} />}
    </div>
    {relayBot && <ChatCommandDialog panel={panel} bot={relayBot} tune={tune} context={measured} onPick={next => void applyTune(next, panel?.task)} onClose={() => setPanel(null)} onClosed={focusArea} />}
  </form>;
}
