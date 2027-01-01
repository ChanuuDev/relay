import { useEffect, useRef, useState, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { Bold, Check, Code, Ellipsis, Gauge, List, ListOrdered, Minimize2, SquareCode, Strikethrough, TextQuote, User, type LucideIcon } from "lucide-react";
import { Button } from "../ui/button";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES, SYSTEM_ACCOUNT_ID, type ChatContext } from "@relay/core";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { openApp } from "../../lib/app-intent";
import { useChatUsage } from "../../lib/chat-usage";
import { agentProvider, useChat } from "../../lib/chat";
import { EFFORT_LABELS, effortsOf, errorText, mainRows, modelsKey, percent, usageRows, useNativeBots, type EngineAccountsView, type NativeBotEffort, type NativeBotEngine, type NativeBotView, type UsageRow } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { browserMode } from "../../lib/browser-mode";
import type { ChatFormatKind } from "./chat-editor";
import { sizable } from "../desktop/panel-size";

/* 채팅 입력창의 작은 계기들: 모델, 추론 강도, 컨텍스트 윈도우를 얼마나 썼는지, 구독 한도를 얼마나 썼는지. */

/** 얼마나 찼는지에 따른 색. 70%부터 주황, 90%부터 빨강이다. */
const toneOf = (ratio: number) => (ratio >= 0.9 ? "high" : ratio >= 0.7 ? "warm" : undefined);

/** 공통 Select는 빈 값을 받지 않는다. 「봇 설정을 따름」을 이 값으로 바꿔 넘긴다(모델 이름이 될 수 없는 글자다). */
const BASE = "*";

/** 그 봇이 있는 PC에서 그 에이전트가 쓸 수 있는 모델. 아직 모르거나 앞서 읽지 못했으면 읽어 온다. */
function useModels({ engine, peer }: NativeBotView) {
  const pc = peer?.id, key = modelsKey(engine, pc);
  const listed = useNativeBots((state) => state.models[key]);
  useEffect(() => {
    const held = useNativeBots.getState().models[key];
    if (!held || held.error) void useNativeBots.getState().loadModels(engine, pc);
  }, [key]);
  return listed;
}

/** 이 채팅의 모델. 그 에이전트가 쓸 수 있는 것만 고를 수 있고, 목록을 모르면 보이지 않는다. null은 봇 설정을 따른다. */
export function ModelSelect({ bot, value, onChange, onClose }: { bot: NativeBotView; value: string | null; onChange: (value: string | null) => void; onClose: () => void }) {
  const listed = useModels(bot);
  const models = listed?.models ?? [];
  if (!models.length && !value) return null;
  const nameOf = (id: string) => models.find((item) => item.id === id)?.label ?? id;
  const base = bot.model ? nameOf(bot.model) : listed?.base.label ?? null;
  const label = value ? nameOf(value) : base ?? "기본 모델";
  return <Select value={value ?? BASE} onValueChange={(next) => { if (next) onChange(next === BASE ? null : next); }}>
    <SelectTrigger className="chat-model" aria-label={`모델: ${label}`} data-tooltip="모델: 이 채팅에서 다음 말부터 적용됩니다"><SelectValue>{label}</SelectValue></SelectTrigger>
    <SelectContent position="popper" side="top" align="end" sideOffset={8} className="planner-select-content chat-effort-list" onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
      <SelectItem value={BASE}>{!base ? "기본 모델" : `${bot.model ? "봇 설정" : "기본"} (${base})`}</SelectItem>
      {[...models.map((item) => item.id), ...(value && !models.some((item) => item.id === value) ? [value] : [])].map((id) => <SelectItem key={id} value={id}>{nameOf(id)}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 이 채팅의 추론 강도. 이 채팅의 모델이 받는 것만 고를 수 있고, 받는 것이 없으면 보이지 않는다. null은 봇 설정(봇과 다른 모델이면 그 모델의 기본값)을 따른다. */
export function EffortSelect({ bot, model, value, onChange, onClose }: { bot: NativeBotView; model: string | null; value: NativeBotEffort | null; onChange: (value: NativeBotEffort | null) => void; onClose: () => void }) {
  const listed = useModels(bot);
  const own = model ?? bot.model;
  const efforts = listed ? effortsOf(listed, own) : [];
  if (!efforts.length && !value) return null;
  const base = own === bot.model ? bot.effort : null;
  const shown = value ?? base;
  const label = shown ? EFFORT_LABELS[shown] : "기본";
  return <Select value={value ?? BASE} onValueChange={(next) => { if (next) onChange(next === BASE ? null : next as NativeBotEffort); }}>
    <SelectTrigger className="chat-effort" aria-label={`추론 강도: ${label}`} data-tooltip="추론 강도: 이 채팅에서 다음 말부터 적용됩니다"><SelectValue>{label}</SelectValue></SelectTrigger>
    <SelectContent position="popper" side="top" align="end" sideOffset={8} className="planner-select-content chat-effort-list" onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
      <SelectItem value={BASE}>{base ? `봇 설정 (${EFFORT_LABELS[base]})` : "기본"}</SelectItem>
      {[...efforts, ...(value && !efforts.includes(value) ? [value] : [])].map((item) => <SelectItem key={item} value={item}>{EFFORT_LABELS[item]}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 계기를 누르면 위로 뜨는 유리 카드. */
function MeterCard({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <Popover.Portal>
    <Popover.Content {...sizable(className ?? "chat-meter")} className={`chat-meter material-menu${className ? ` ${className}` : ""}`} side="top" align="end" sideOffset={10} collisionPadding={12} aria-label={label}
      onOpenAutoFocus={(event) => event.preventDefault()}>{children}</Popover.Content>
  </Popover.Portal>;
}

function Bar({ ratio, label }: { ratio: number; label: string }) {
  const value = Math.round(ratio * 100);
  return <span className="chat-meter-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}><i style={{ width: `${ratio > 0 ? Math.max(2, value) : 0}%` }} /></span>;
}

const count = (value: number) => value.toLocaleString("ko-KR");

type ContextMeter = { context?: ChatContext; onCompact?: (() => void) | null; unavailable?: boolean };

/** 컨텍스트 윈도우를 얼마나 썼는지 보이는 링. 아직 답이 없어 모르면 빈 링이다. */
export function ContextRing(props: ContextMeter) {
  const { context, unavailable } = props;
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null;
  const text = unavailable ? "사용량 정보 없음" : !context ? "첫 답이 오면 보입니다" : ratio === null ? `${count(context.used)}토큰` : `${percent(ratio)} 사용 (${count(context.used)} / ${count(context.window!)}토큰)`;
  return <Popover.Root>
    <Popover.Trigger asChild>
      <button type="button" className="chat-ring" data-tone={ratio === null ? undefined : toneOf(ratio)} data-unknown={ratio === null || undefined} aria-label={`컨텍스트 윈도우: ${text}`} data-tooltip={`컨텍스트 윈도우: ${text}`}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" />
          {ratio !== null && ratio > 0 && <circle className="chat-ring-value" cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={`${Math.max(1, ratio * 100)} 100`} />}
        </svg>
      </button>
    </Popover.Trigger>
    <MeterCard label="컨텍스트 윈도우" className="chat-meter-context"><ContextRow {...props} /></MeterCard>
  </Popover.Root>;
}

function ContextRow({ context, onCompact, unavailable }: ContextMeter) {
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null;
  return <div className="chat-meter-row" data-tone={ratio === null ? undefined : toneOf(ratio)}>
    <span className="chat-meter-line"><strong>컨텍스트 윈도우</strong>{ratio !== null && <b>{percent(ratio)}</b>}</span>
    {ratio !== null && <Bar ratio={ratio} label="컨텍스트 윈도우" />}
    <small>{unavailable ? "현재 사용량을 확인할 수 없습니다." : !context ? "첫 답이 오면 이 대화가 얼마나 찼는지 보입니다." : ratio === null ? `${count(context.used)}토큰을 썼습니다.` : `${count(context.window!)}토큰 중 ${count(context.used)}토큰`}</small>
    {onCompact !== undefined && <Popover.Close asChild>
      <Button type="button" variant="outline" size="sm" className="chat-compact" disabled={!onCompact} onClick={onCompact ?? undefined}>
        <Minimize2 aria-hidden="true" />컨텍스트 정리
      </Button>
    </Popover.Close>}
  </div>;
}

const FORMATS: ReadonlyArray<[ChatFormatKind, string, LucideIcon]> = [["bold", "굵게", Bold], ["strike", "취소선", Strikethrough], ["code", "코드", Code], ["fence", "코드 블록", SquareCode], ["bullet", "글머리 목록", List], ["number", "번호 목록", ListOrdered], ["quote", "인용", TextQuote]];

/** 더보기: 좁은 입력창에서 도구 줄에 다 놓지 못한 것(추론 강도·컨텍스트)과 서식. 화면 키보드에서 치기 어려운 기호를 단추로 넣는다. */
export function ComposerMore({ bot, model, effort, onEffort, context, onFormat }: {
  bot?: NativeBotView; model: string | null; effort: NativeBotEffort | null; onEffort: (value: NativeBotEffort | null) => void;
  /** 컨텍스트를 알려 주는 에이전트면 그 값(아직 답이 없으면 value가 없다). */
  context?: ContextMeter;
  onFormat: (kind: ChatFormatKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const formatting = useRef(false);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><button type="button" className="chat-more" aria-label="도구 더 보기" data-tooltip="도구 더 보기" onMouseDown={(event) => event.preventDefault()}><Ellipsis aria-hidden="true" /></button></Popover.Trigger>
    <Popover.Portal>
      <Popover.Content {...sizable("chat-more")} className="chat-meter chat-more-card material-menu" side="top" align="end" sideOffset={10} collisionPadding={12} aria-label="도구 더 보기"
        onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => { if (formatting.current) event.preventDefault(); formatting.current = false; }}>
        <div className="chat-more-formats" role="group" aria-label="서식">
          {FORMATS.map(([kind, label, Icon]) => <button key={kind} type="button" aria-label={label} data-tooltip={label} onMouseDown={(event) => event.preventDefault()} onClick={() => { formatting.current = true; setOpen(false); onFormat(kind); }}><Icon aria-hidden="true" /></button>)}
        </div>
        {bot && <EffortRow bot={bot} model={model} value={effort} onChange={onEffort} />}
        {context && <ContextRow {...context} />}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 더보기 안의 추론 강도. 한눈에 보고 누르는 단추 한 줄이다. */
function EffortRow({ bot, model, value, onChange }: { bot: NativeBotView; model: string | null; value: NativeBotEffort | null; onChange: (value: NativeBotEffort | null) => void }) {
  const listed = useModels(bot), own = model ?? bot.model;
  const efforts = listed ? effortsOf(listed, own) : [];
  if (!efforts.length && !value) return null;
  const base = own === bot.model ? bot.effort : null;
  return <div className="chat-more-effort"><strong id="chat-more-effort">추론 강도</strong>
    <div role="radiogroup" aria-labelledby="chat-more-effort">
      {[null, ...efforts, ...(value && !efforts.includes(value) ? [value] : [])].map((item) => <button key={item ?? BASE} type="button" role="radio" aria-checked={value === item} onClick={() => onChange(item)}>{item ? EFFORT_LABELS[item] : base ? `봇 설정 (${EFFORT_LABELS[base]})` : "기본"}</button>)}
    </div>
  </div>;
}

/** 봇을 돌리는 에이전트의 이름에서 에이전트 식별자를 고른다(4종 모두 포함). */
function agentEngineOf(agent: string | null | undefined): NativeBotEngine | null {
  const provider = agentProvider(agent);
  return NATIVE_BOT_ENGINES.find((engine) => NATIVE_BOT_ENGINE_PROVIDERS[engine] === provider) ?? null;
}

const planText = (plan: string | undefined) => (plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null);

/** 팝오버 안의 빠른 계정 전환 블록. 한도에 닿았을 때 바로 다른 계정으로 바꿀 수 있다. */
function AccountQuickSwitch({ engine, view }: { engine: NativeBotEngine; view?: EngineAccountsView }) {
  const [switching, setSwitching] = useState(false);
  const items = view?.accounts ?? [];
  const hasManaged = items.some((item) => !item.system);

  async function pick(id: string) {
    if (switching || view?.selectedId === id) return;
    setSwitching(true);
    try { await useNativeBots.getState().selectAccount(engine, id); }
    catch (error) { useChat.getState().say(errorText(error)); }
    finally { setSwitching(false); }
  }

  return <div className="chat-meter-accounts">
    <div className="chat-meter-accounts-head">
      <strong>활성 계정</strong>
      <button type="button" className="chat-meter-manage" onClick={() => openApp("settings", { anchor: "agent-accounts" })}>계정 관리…</button>
    </div>
    {hasManaged ? <div className="chat-meter-account-list" role="radiogroup" aria-label={`${NATIVE_BOT_ENGINE_LABELS[engine]} 계정 전환`}>
      {items.map((account) => <button key={account.id} type="button" role="radio" aria-checked={account.active} disabled={switching} className="chat-meter-account-row"
        onClick={() => void pick(account.id)}>
        <span className="chat-meter-account-name">
          <b>{account.label}</b>
          {account.email && account.email !== account.label && <small>{account.email}</small>}
        </span>
        {account.active && <Check aria-hidden="true" />}
      </button>)}
    </div> : <p className="chat-meter-account-empty">
      {items[0]?.email ? `${items[0].label} (${items[0].email})` : "시스템 기본 계정을 쓰고 있습니다."}
    </p>}
    {view?.globalSwitch && hasManaged && <small className="chat-meter-account-note">전환 시 이 PC의 Antigravity 전역 로그인이 바뀝니다.</small>}
  </div>;
}

/** 봇이 실행되는 PC의 구독 사용량. 계정 전환은 이 PC의 봇에만 제공한다. */
export function UsageMeter({ bot, agent, model, working, triggerRef }: { triggerRef?: React.Ref<HTMLButtonElement>; bot?: NativeBotView; agent?: string; model: string | null; working: boolean }) {
  const engine = agentEngineOf(agent);
  const on = useNativeBots((state) => state.available === true);
  const peer = bot?.peer;
  const { usage, refresh } = useChatUsage(bot, on ? engine : null, working);
  const accountsView = useNativeBots((state) => (engine && !peer ? state.accounts[engine] : undefined));
  const supportsUsage = Boolean(engine && engine !== "grok");

  useEffect(() => {
    if (engine && on && !peer) void useNativeBots.getState().loadAccounts(engine);
  }, [engine, on, working, peer?.id]);

  if (!engine) return null;
  const rows = supportsUsage ? usageRows(usage) : [];
  const main = mainRows(rows, model);
  const activeAccount = accountsView?.accounts.find((item) => item.active);
  const hasManaged = Boolean(accountsView?.accounts.some((item) => !item.system));
  const missing = engine === "claude" && on && !main.length;
  if (!main.length && !hasManaged && !missing) return null;

  const name = NATIVE_BOT_ENGINE_LABELS[engine];
  const plan = planText(usage?.plan ?? activeAccount?.plan);
  // 모두 같은 묶음이면 구간만, 모델에 따로 둔 한도가 섞이면 그 모델의 이름으로 적는다.
  const shortName = (row: UsageRow) => (row.group && main.some((item) => item.group === null) ? row.group : row.label);
  const accountBadge = activeAccount && activeAccount.id !== SYSTEM_ACCOUNT_ID ? activeAccount.label : null;
  const title = main.length || missing ? `${name} 구독 사용량` : `${name} 계정`;

  return <Popover.Root onOpenChange={(next) => {
    if (!next) return;
    if (!peer) void useNativeBots.getState().loadAccounts(engine);
    if (supportsUsage) refresh();
  }}>
    <Popover.Trigger asChild>
      <button ref={triggerRef} type="button" className="chat-usage" aria-label={main.length ? `${title}: ${main.map((row) => `${shortName(row)} ${percent(row.ratio)}`).join(", ")}${accountBadge ? ` · 계정 ${accountBadge}` : ""}` : missing ? `${title} 확인` : `${title}: ${activeAccount?.label ?? "시스템 기본"}`} data-tooltip={peer ? `${peer.name} · ${title}` : missing ? `${title} 확인` : main.length ? `${title} 및 계정 전환` : `${title} 전환`}>
        {(accountBadge || (!main.length && !missing)) && <span className="chat-usage-account"><User aria-hidden="true" /><span>{activeAccount?.label ?? "시스템 기본"}</span></span>}
        {missing && <span className="chat-usage-item">사용량 확인</span>}
        {main.map((row) => <span key={shortName(row)} className="chat-usage-item" data-tone={toneOf(row.ratio)}>
          <span>{shortName(row)}</span><span className="chat-usage-bar" aria-hidden="true"><i style={{ width: `${Math.round(row.ratio * 100)}%` }} /></span><b>{percent(row.ratio)}</b>
        </span>)}
      </button>
    </Popover.Trigger>
    <MeterCard label={title} className="chat-meter-usage">
      <div className="chat-meter-head"><img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={20} height={20} draggable={false} /><strong>{title}</strong>{plan && <span>{plan}</span>}</div>
      {missing && <p className="chat-meter-foot"><Gauge aria-hidden="true" />{usage?.reason ?? "아직 사용량을 확인하지 못했습니다."}</p>}
      {rows.map((row) => {
        const label = [row.group, row.label].filter(Boolean).join(" · ");
        return <div key={label} className="chat-meter-row" data-tone={toneOf(row.ratio)}>
          <span className="chat-meter-line"><span data-tooltip={row.resetsAt ? `${row.resetsAt}에 다시 시작` : undefined}>{label}{row.left && <small> · {row.left} 후 초기화</small>}</span><b>{percent(row.ratio)}</b></span>
          <Bar ratio={row.ratio} label={`${label} 한도`} />
        </div>;
      })}
      {!peer && <AccountQuickSwitch engine={engine} view={accountsView} />}
      {main.length > 0 && <p className="chat-meter-foot"><Gauge aria-hidden="true" />{usage?.reason ? "지금은 읽지 못해 앞서 읽은 값입니다." : peer ? `${peer.name}의 ${usage?.accountLabel ?? "활성"} 계정 기준입니다.` : `${browserMode ? "봇이 있는" : "이"} PC의 ${activeAccount?.label ?? "시스템 기본"} 계정 기준입니다.`}</p>}
    </MeterCard>
  </Popover.Root>;
}
