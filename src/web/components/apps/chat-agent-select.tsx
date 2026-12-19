import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Dialog, Popover } from "radix-ui";
import { Check, ChevronDown, ClipboardList, Hammer, ShieldQuestion, TriangleAlert, X, Zap } from "lucide-react";
import { nativeBotCanAsk, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_LEVEL_LABELS, nativeBotEngineNote, type NativeBotLevel, type ChatTargetOption, type HandoffMode, type HandoffScope, type NativeBotEngine } from "@relay/core";
import { Button } from "../ui/button";
import { useChat, type ChatMessage } from "../../lib/chat";
import { useRoute, type RouteView } from "../../lib/chat-route";
import { mainRows, percent, usageRows, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { BotProfile } from "./bot-profile";

/* 다음 말을 받을 에이전트와 넘길 앞 대화의 범위를 고른다. 고르기만 해서는 채팅도 세션도 바뀌지 않는다. */

export function EngineMark({ engine, size = 18 }: { engine: NativeBotEngine; size?: number }) {
  return <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={size} height={size} draggable={false} decoding="async" />;
}

const NARROW = "(max-width: 640px)";
const watchNarrow = (changed: () => void) => { const query = matchMedia(NARROW); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); };
export const useNarrow = () => useSyncExternalStore(watchNarrow, () => matchMedia(NARROW).matches);

/** 모드는 봇 설정과 같은 값을 사용한다. 다른 엔진으로 넘길 때는 실제로 적용되는 권한을 표시한다. */
export function ModeSelect({ bot, engine, disabled, onChange, onClose }: {
  bot: NativeBotView; engine: NativeBotEngine; disabled: boolean; onChange: (level: NativeBotLevel, ask: boolean) => void; onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  // 물을 수 있는지는 실행과 같은 판정으로 본다. 모드는 봇의 원래 에이전트에서만 바꾸고, 넘겨받은 에이전트에는 실제로 적용되는 것만 보인다.
  const asks = nativeBotCanAsk(engine, "work");
  const canAsk = engine === bot.engine && asks;
  const restricted = engine !== bot.engine && bot.ask && !nativeBotCanAsk(engine, bot.level);
  const modes = [
    { level: "full", ask: false, icon: Zap, label: NATIVE_BOT_LEVEL_LABELS.full, hint: "이 PC에서 승인 없이 모든 도구를 사용합니다." },
    { level: "work", ask: false, icon: Hammer, label: NATIVE_BOT_LEVEL_LABELS.work, hint: nativeBotEngineNote(engine, "work") ?? "허락한 폴더와 명령만 사용하고 나머지는 거절합니다." },
    { level: "work", ask: true, icon: ShieldQuestion, label: "승인 요청", hint: engine === "codex" ? "샌드박스 밖에서 실행하려는 명령은 실행 전에 묻습니다. 한 번 허락하거나 거절할 수 있습니다."
      : "허락하지 않은 도구는 실행 전에 묻습니다. 허락, 거절, 명령별 늘 허락을 선택할 수 있습니다." },
    { level: "read", ask: false, icon: ClipboardList, label: NATIVE_BOT_LEVEL_LABELS.read, hint: "읽기 전용으로 조사하고 변경할 내용과 검증 방법을 제안합니다." },
  ] as const;
  const current = modes.find((mode) => mode.level === (restricted && bot.level === "work" ? "read" : bot.level) && mode.ask === (bot.level === "work" && asks && bot.ask))!;
  return <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <button type="button" className="chat-mode" disabled={disabled} aria-label={`봇 모드: ${current.label}`} data-tooltip={`${current.label} · ${current.hint}`}>
        <current.icon aria-hidden="true" /><span>{current.label}</span><ChevronDown aria-hidden="true" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="chat-agent-menu material-menu" side="top" align="start" sideOffset={8} collisionPadding={12} aria-label="봇 모드" onOpenAutoFocus={focusChecked}
        onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-agent-title"><strong>봇 모드</strong><span>이 봇의 모든 채팅과 예약에 적용</span></div>
        <div className="chat-agent-list" role="radiogroup" aria-label="봇 모드" onKeyDown={roam}>
          {modes.filter((mode) => !mode.ask || canAsk || mode === current).map((mode) => <button key={mode.label} type="button" className="chat-agent-row" role="radio" aria-checked={mode === current} tabIndex={mode === current ? 0 : -1}
            onClick={() => { setOpen(false); if (mode.level !== bot.level || mode.ask !== bot.ask) onChange(mode.level, mode.ask); }}>
            <mode.icon size={18} aria-hidden="true" />
            <span className="chat-agent-text"><strong>{mode.label}</strong><small>{mode.hint}</small></span>
            <Check className="chat-agent-check" aria-hidden="true" />
          </button>)}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 한 묶음 안에서 화살표로 옮겨 다닌다. 고르는 것은 Enter·Space다(쓸 수 없는 것도 까닭을 읽을 수 있게 지나간다). */
export function roam(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
  if (!step && event.key !== "Home" && event.key !== "End") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(":scope > [role=radio]")), at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  event.stopPropagation();
  items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + step + items.length) % items.length]?.focus();
}
export const focusChecked = (event: Event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=radio][aria-checked=true]")?.focus({ preventScroll: true }); };

const ACCOUNT: Record<ChatTargetOption["accountStatus"], string> = { ready: "로그인 확인됨", unknown: "로그인 확인 안 됨", missing: "로그인 정보를 찾지 못함" };
/** 원래 에이전트와 견줘 좁아지는 권한. */
function limitOf(option: ChatTargetOption, bot: NativeBotView | undefined): string | null {
  if (!bot || bot.engine === option.engine || !bot.ask || option.canAsk || bot.level === "full") return null;
  return bot.level === "work" ? "읽기만 함" : "허락을 묻지 않음";
}

function AgentRow({ option, bot, active, checked, draft, onPick }: { option: ChatTargetOption; bot: NativeBotView | undefined; active: boolean; checked: boolean; draft?: boolean; onPick: () => void }) {
  const usage = useNativeBots((state) => state.usage[option.engine]);
  const main = mainRows(usageRows(usage), null)[0], limit = limitOf(option, bot);
  const facts = option.available ? [active ? (draft ? "봇 기본" : "지금 쓰는 중") : null, draft ? null : ACCOUNT[option.accountStatus], limit].filter(Boolean).join(" · ") : option.reason ?? "지금은 쓸 수 없습니다.";
  return <button type="button" role="radio" className="chat-agent-row" aria-checked={checked} aria-disabled={!option.available || undefined} tabIndex={checked ? 0 : -1} onClick={() => { if (option.available) onPick(); }}>
    <EngineMark engine={option.engine} size={26} />
    <span className="chat-agent-text"><strong>{NATIVE_BOT_ENGINE_LABELS[option.engine]}</strong>{facts && <small data-tone={!option.available ? "off" : limit || (!draft && option.accountStatus === "missing") ? "warn" : undefined}>{facts}</small>}</span>
    {option.available && main && <span className="chat-agent-usage" data-tone={main.ratio >= 0.9 ? "high" : main.ratio >= 0.7 ? "warm" : undefined} data-tooltip="구독 사용량">{main.label} {percent(main.ratio)}</span>}
    <Check className="chat-agent-check" aria-hidden="true" />
  </button>;
}

/** 고를 수 있는 에이전트 목록. 쓸 수 없는 것도 까닭과 함께 보인다. */
function AgentList({ threadId, bot, active, value, onPick }: { threadId: string; bot: NativeBotView | undefined; active: NativeBotEngine; value: NativeBotEngine; onPick: (engine: NativeBotEngine) => void }) {
  const targets = useChat((state) => state.targets[threadId]);
  const engines = targets?.data?.choices.filter((item) => item.available).map((item) => item.engine).join(",") ?? "";
  // Grok은 사용량을 알려 주지 않는다.
  useEffect(() => { for (const engine of engines.split(",")) if (engine && engine !== "grok") void useNativeBots.getState().loadUsage(engine as NativeBotEngine); }, [engines]);
  if (!targets?.data) return <div className="chat-agent-empty">{targets?.error
    ? <><span>{targets.error}</span><Button type="button" variant="outline" size="xs" onClick={() => void useChat.getState().loadTargets(threadId, true)}>다시 읽기</Button></>
    : <span>에이전트를 확인하는 중…</span>}</div>;
  const { choices } = targets.data;
  // 지금 고른 것이 목록에 없으면(PC가 알리지 않았으면) 첫 줄에 초점이 갈 수 있게 둔다.
  const shown = choices.some((item) => item.engine === value) ? value : choices[0]?.engine;
  return <div className="chat-agent-list" role="radiogroup" aria-label="에이전트" onKeyDown={roam}>
    {choices.map((option) => <AgentRow key={option.engine} option={option} bot={bot} active={option.engine === active} checked={option.engine === shown} onPick={() => onPick(option.engine)} />)}
  </div>;
}

export const SCOPE_LABELS: Record<HandoffMode, string> = { auto: "자동 발췌", recent: "최근 대화 3번만", from: "고른 말부터", none: "넘기지 않음" };
const SCOPE_NOTES: Record<HandoffMode, string> = {
  auto: "첫 요청과 고정한 말, 최근 대화를 골라 넘깁니다.", recent: "마지막으로 주고받은 세 번만 넘깁니다.", from: "고른 말과 그 뒤의 대화만 넘깁니다.", none: "앞 대화 없이 새로 시작합니다.",
};
const NO_MESSAGES: ChatMessage[] = [];
const headOf = (message: ChatMessage) => { const line = (message.text.trim() || message.attachments.map((item) => item.name).join(", ")).replace(/\s+/g, " "); return line.length > 70 ? `${line.slice(0, 70)}…` : line; };

/** 새 에이전트에게 넘길 앞 대화의 범위. */
export function ScopePicker({ threadId, value, onChange }: { threadId: string; value: HandoffScope; onChange: (scope: HandoffScope) => void }) {
  const messages = useChat((state) => state.details[threadId]?.messages ?? NO_MESSAGES);
  const asked = useMemo(() => messages.filter((message) => message.role === "user").reverse(), [messages]);
  const [listing, setListing] = useState(value.mode === "from");
  useEffect(() => { if (value.mode !== "from") setListing(false); }, [value.mode]);
  const mode = listing ? "from" : value.mode;
  return <div className="chat-scope">
    <div role="radiogroup" aria-label="앞 대화를 넘길 범위" className="chat-scope-list" onKeyDown={roam}>
      {(["auto", "recent", "from", "none"] as const).map((item) => <button key={item} type="button" role="radio" aria-checked={mode === item} tabIndex={mode === item ? 0 : -1} className="chat-scope-row"
        onClick={() => { if (item === "from") setListing(true); else { setListing(false); onChange({ mode: item }); } }}>
        <i aria-hidden="true" /><span><strong>{SCOPE_LABELS[item]}</strong><small>{SCOPE_NOTES[item]}</small></span>
      </button>)}
    </div>
    {listing && <div className="chat-scope-from"><p>어느 말부터 넘길까요?</p>
      <div role="radiogroup" aria-label="넘기기 시작할 말" onKeyDown={roam}>
        {asked.map((message, index) => { const on = value.mode === "from" && value.fromMessageId === message.id;
          return <button key={message.id} type="button" role="radio" aria-checked={on} tabIndex={on || (value.mode !== "from" && index === 0) ? 0 : -1} onClick={() => onChange({ mode: "from", fromMessageId: message.id })}>{headOf(message)}</button>; })}
      </div></div>}
    {mode !== "auto" && <p className="chat-scope-foot">고르지 않은 앞 대화는 이 채팅에서 다시 넘기지 않으며, 봇의 기억 파일도 쓰지 않습니다.</p>}
  </div>;
}

/** 새 채팅을 시작할 에이전트 목록. 아직 스레드가 없어 PC에 설치된 에이전트 상태를 그대로 보여 준다. */
function DraftAgentList({ bot, value, onPick }: { bot: NativeBotView; value: NativeBotEngine; onPick: (engine: NativeBotEngine) => void }) {
  const statuses = useNativeBots((state) => state.engines);
  const engines = statuses?.filter((item) => item.ok).map((item) => item.engine).join(",") ?? "";
  useEffect(() => { if (!statuses) void useNativeBots.getState().refresh(); }, [statuses]);
  useEffect(() => { for (const engine of engines.split(",")) if (engine && engine !== "grok") void useNativeBots.getState().loadUsage(engine as NativeBotEngine); }, [engines]);
  if (!statuses) return <div className="chat-agent-empty"><span>에이전트를 확인하는 중…</span></div>;
  const choices: ChatTargetOption[] = statuses.map((status) => ({
    engine: status.engine, available: status.ok, ...(status.ok ? {} : { reason: status.reason ?? `${NATIVE_BOT_ENGINE_LABELS[status.engine]} CLI를 찾지 못했습니다.` }),
    live: status.engine === "claude" || status.engine === "codex", canAsk: nativeBotCanAsk(status.engine, bot.level), accountStatus: "unknown",
  }));
  const shown = choices.some((item) => item.engine === value) ? value : choices[0]?.engine;
  return <div className="chat-agent-list" role="radiogroup" aria-label="에이전트" onKeyDown={roam}>
    {choices.map((option) => <AgentRow key={option.engine} option={option} bot={bot} active={option.engine === bot.engine} checked={option.engine === shown} draft onPick={() => onPick(option.engine)} />)}
  </div>;
}

/** 새 채팅을 시작하기 전에 에이전트를 고르는 선택기. 봇 설정의 에이전트가 기본이고, 다른 에이전트로 바로 시작할 수 있다. */
import { reviewSwitch } from "./inventory";

export function DraftAgentSelect({ bot, engine, onPick, onClose }: { bot: NativeBotView; engine: NativeBotEngine; onPick: (engine: NativeBotEngine) => void; onClose: () => void }) {
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(engine);
  useEffect(() => { if (open) setPicked(engine); }, [open, engine]);
  const label = NATIVE_BOT_ENGINE_LABELS[engine];
  const choose = async (next: NativeBotEngine) => { if(!await reviewSwitch(bot,engine,next,"이 대화만")) return; onPick(next); setOpen(false); };
  const trigger = <button type="button" className="chat-agent" data-chosen={engine !== bot.engine || undefined} aria-label={`시작할 에이전트: ${label}`} data-tooltip="이 채팅을 시작할 에이전트">
    <EngineMark engine={engine} size={17} /><span>{label}</span><ChevronDown aria-hidden="true" />
  </button>;
  if (narrow) return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="chat-sheet material-menu" aria-describedby={undefined} onOpenAutoFocus={focusChecked} onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-sheet-grip" aria-hidden="true" />
        <Dialog.Title className="chat-sheet-title">시작할 에이전트</Dialog.Title>
        <div className="chat-sheet-body"><DraftAgentList bot={bot} value={picked} onPick={setPicked} /></div>
        <div className="chat-sheet-foot"><Dialog.Close asChild><Button type="button" variant="outline">취소</Button></Dialog.Close><Button type="button" onClick={() => choose(picked)}>고르기</Button></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="chat-agent-menu material-menu" side="top" align="start" sideOffset={10} collisionPadding={12} aria-label="시작할 에이전트" onOpenAutoFocus={focusChecked}
        onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-agent-title"><strong>시작할 에이전트</strong><span>봇의 기본 설정 대신 이 에이전트로 시작합니다</span></div>
        <DraftAgentList bot={bot} value={engine} onPick={choose} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 입력창의 에이전트 선택기. 넓은 화면에서는 위로 뜨는 목록, 좁은 화면에서는 범위까지 함께 정하는 하단 시트다. */
export function AgentSelect({ threadId, bot, route, onClose }: { threadId: string; bot: NativeBotView | undefined; route: RouteView; onClose: () => void }) {
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const { engine } = route.target, label = NATIVE_BOT_ENGINE_LABELS[engine];
  useEffect(() => { void useChat.getState().loadTargets(threadId); }, [threadId, route.active]);
  useEffect(() => { if (open) void useChat.getState().loadTargets(threadId); }, [open, threadId]);
  const pick = async (next: NativeBotEngine) => { if(!await reviewSwitch(bot,engine,next,"이 대화만")) return; useRoute.getState().choose(threadId, { target: targetOf(threadId, next, route) }); setOpen(false); };
  const trigger = <button type="button" className="chat-agent" data-chosen={route.chosen || undefined} aria-label={`다음 말을 받을 에이전트: ${label}`} data-tooltip="다음 말을 받을 에이전트">
    <EngineMark engine={engine} size={17} /><span>{label}</span><ChevronDown aria-hidden="true" />
  </button>;
  if (narrow) return <AgentSheet open={open} onOpenChange={setOpen} trigger={trigger} threadId={threadId} bot={bot} route={route} onClose={onClose} />;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="chat-agent-menu material-menu" side="top" align="start" sideOffset={10} collisionPadding={12} aria-label="다음 말을 받을 에이전트" onOpenAutoFocus={focusChecked}
        onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-agent-title"><strong>다음 말을 받을 에이전트</strong><span>같은 채팅에서 이어집니다</span></div>
        <AgentList threadId={threadId} bot={bot} active={route.active} value={engine} onPick={pick} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 고른 에이전트의 대상. 지금 쓰는 에이전트로 돌아오면 채팅의 모델과 강도를 되찾고, 다른 에이전트면 그쪽의 기본값으로 시작한다. */
function targetOf(threadId: string, engine: NativeBotEngine, route: RouteView) {
  if (engine === route.target.engine) return route.target;
  const { details, threads } = useChat.getState(), thread = details[threadId]?.thread ?? threads.find((item) => item.id === threadId);
  return engine === route.active ? { engine, model: thread?.model ?? null, effort: thread?.effort ?? null } : { engine, model: null, effort: null };
}

function AgentSheet({ open, onOpenChange, trigger, threadId, bot, route, onClose }: { open: boolean; onOpenChange: (open: boolean) => void; trigger: ReactNode; threadId: string; bot: NativeBotView | undefined; route: RouteView; onClose: () => void }) {
  const [engine, setEngine] = useState(route.target.engine);
  const [scope, setScope] = useState(route.scope);
  useEffect(() => { if (open) { setEngine(route.target.engine); setScope(route.scope); } }, [open]);
  const done = async () => { if(!await reviewSwitch(bot,route.target.engine,engine,"이 대화만")) return; useRoute.getState().choose(threadId, { target: targetOf(threadId, engine, route), scope }); onOpenChange(false); };
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="chat-sheet material-menu" aria-describedby={undefined} onOpenAutoFocus={focusChecked} onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-sheet-grip" aria-hidden="true" />
        <Dialog.Title className="chat-sheet-title">다음 말을 받을 에이전트</Dialog.Title>
        <div className="chat-sheet-body">
          <AgentList threadId={threadId} bot={bot} active={route.active} value={engine} onPick={setEngine} />
          <h3>앞 대화</h3>
          <ScopePicker threadId={threadId} value={scope} onChange={setScope} />
        </div>
        <div className="chat-sheet-foot"><Dialog.Close asChild><Button type="button" variant="outline">취소</Button></Dialog.Close><Button type="button" onClick={done}>고르기</Button></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 입력창 위의 띠: 다음 말이 다른 곳으로 가거나 범위를 따로 정했을 때만 보인다. waiting이면 다른 에이전트가 아직 답하는 중이다. */
export function RouteStrip({ threadId, route, waiting, missing, botName, onClose }: { threadId: string; route: RouteView; waiting: boolean; missing: readonly string[]; /** 봇을 바꿔 보낼 때 그 봇의 이름. */ botName?: string; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  const label = route.changing && botName ? botName : NATIVE_BOT_ENGINE_LABELS[route.target.engine], closing = useRef(false);
  if (!route.chosen || (!route.switching && route.scope.mode === "auto")) return null;
  const pickScope = (scope: HandoffScope) => { useRoute.getState().choose(threadId, { scope }); if (scope.mode !== "from") setOpen(false); };
  return <div className="chat-route" role="group" aria-label={route.changing ? "다음 말을 받을 봇" : "다음 말을 받을 에이전트"}>
    <div className="chat-route-line">
      {route.changing ? <BotProfile id={route.botId} engine={route.target.engine} size={18} /> : <EngineMark engine={route.target.engine} size={18} />}
      <span className="chat-route-text" role="status">{waiting ? <>답이 끝나면 <b>{label}</b>에게 보낼 수 있습니다</> : route.switching ? <>다음 말은 <b>{label}</b>에게 보냅니다</> : <><b>{label}</b>에서 새로 이어 갑니다</>}</span>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild><button type="button" className="chat-route-scope" aria-label={`넘길 앞 대화: ${SCOPE_LABELS[route.scope.mode]}`} data-tooltip="넘길 앞 대화의 범위"><span>앞 대화</span>{SCOPE_LABELS[route.scope.mode]}<ChevronDown aria-hidden="true" /></button></Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className="chat-agent-menu chat-scope-menu material-menu" side="top" align="end" sideOffset={10} collisionPadding={12} aria-label="넘길 앞 대화" onOpenAutoFocus={focusChecked}
            onCloseAutoFocus={(event) => { event.preventDefault(); if (!closing.current) onClose(); }}>
            <div className="chat-agent-title"><strong>넘길 앞 대화</strong></div>
            <ScopePicker threadId={threadId} value={route.scope} onChange={pickScope} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button type="button" className="chat-icon-button" aria-label="선택 취소" data-tooltip={route.changing ? "선택 취소: 쓰던 봇에게 보냅니다" : "선택 취소: 쓰던 에이전트에게 보냅니다"} onClick={() => { closing.current = true; useRoute.getState().reset(threadId); onClose(); }}><X aria-hidden="true" /></button>
    </div>
    {missing.length > 0 && <p className="chat-route-warn" role="status"><TriangleAlert aria-hidden="true" /><span>{NATIVE_BOT_ENGINE_LABELS[route.target.engine]}에는 없는 명령입니다: {missing.map((name) => `/${name}`).join(", ")}. 그대로 보내면 글자로만 전해집니다.</span></p>}
  </div>;
}
