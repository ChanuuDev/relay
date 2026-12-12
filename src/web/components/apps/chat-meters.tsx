import { useEffect, useRef, useState, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { Bold, Code, Ellipsis, Gauge, List, ListOrdered, SquareCode, Strikethrough, TextQuote, type LucideIcon } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES, type ChatContext } from "@relay/core";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { agentProvider } from "../../lib/chat";
import { EFFORT_LABELS, effortsOf, mainRows, percent, usageRows, useNativeBots, type NativeBotEffort, type NativeBotEngine, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { browserMode } from "../../lib/browser-mode";
import type { ChatFormatKind } from "./chat-editor";

/* 채팅 입력창의 작은 계기들: 모델, 추론 강도, 컨텍스트 윈도우를 얼마나 썼는지, 구독 한도를 얼마나 썼는지. */

/** 얼마나 찼는지에 따른 색. 70%부터 주황, 90%부터 빨강이다. */
const toneOf = (ratio: number) => (ratio >= 0.9 ? "high" : ratio >= 0.7 ? "warm" : undefined);

/** 공통 Select는 빈 값을 받지 않는다. 「봇 설정을 따름」을 이 값으로 바꿔 넘긴다(모델 이름이 될 수 없는 글자다). */
const BASE = "*";

/** 그 에이전트가 쓸 수 있는 모델. 아직 모르면 읽어 온다. */
function useModels(engine: NativeBotEngine) {
  const listed = useNativeBots((state) => state.models[engine]);
  useEffect(() => { if (!useNativeBots.getState().models[engine]) void useNativeBots.getState().loadModels(engine); }, [engine]);
  return listed;
}

/** 이 채팅의 모델. 그 에이전트가 쓸 수 있는 것만 고를 수 있고, 목록을 모르면 보이지 않는다. null은 봇 설정을 따른다. */
export function ModelSelect({ bot, value, onChange, onClose }: { bot: NativeBotView; value: string | null; onChange: (value: string | null) => void; onClose: () => void }) {
  const listed = useModels(bot.engine);
  const models = listed?.models ?? [];
  if (!models.length && !value) return null;
  const nameOf = (id: string) => models.find((item) => item.id === id)?.label ?? id;
  const base = bot.model ? nameOf(bot.model) : listed?.base.label ?? null;
  const label = value ? nameOf(value) : base ?? "기본 모델";
  return <Select value={value ?? BASE} onValueChange={(next) => { if (next) onChange(next === BASE ? null : next); }}>
    <SelectTrigger className="chat-model" aria-label={`모델: ${label}`} title="모델: 이 채팅에서 다음 말부터 적용됩니다"><SelectValue>{label}</SelectValue></SelectTrigger>
    <SelectContent position="popper" side="top" align="end" sideOffset={8} className="planner-select-content chat-effort-list" onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
      <SelectItem value={BASE}>{!base ? "기본 모델" : `${bot.model ? "봇 설정" : "기본"} (${base})`}</SelectItem>
      {[...models.map((item) => item.id), ...(value && !models.some((item) => item.id === value) ? [value] : [])].map((id) => <SelectItem key={id} value={id}>{nameOf(id)}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 이 채팅의 추론 강도. 이 채팅의 모델이 받는 것만 고를 수 있고, 받는 것이 없으면 보이지 않는다. null은 봇 설정(봇과 다른 모델이면 그 모델의 기본값)을 따른다. */
export function EffortSelect({ bot, model, value, onChange, onClose }: { bot: NativeBotView; model: string | null; value: NativeBotEffort | null; onChange: (value: NativeBotEffort | null) => void; onClose: () => void }) {
  const listed = useModels(bot.engine);
  const own = model ?? bot.model;
  const efforts = listed ? effortsOf(listed, own) : [];
  if (!efforts.length && !value) return null;
  const base = own === bot.model ? bot.effort : null;
  const shown = value ?? base;
  const label = shown ? EFFORT_LABELS[shown] : "기본";
  return <Select value={value ?? BASE} onValueChange={(next) => { if (next) onChange(next === BASE ? null : next as NativeBotEffort); }}>
    <SelectTrigger className="chat-effort" aria-label={`추론 강도: ${label}`} title="추론 강도: 이 채팅에서 다음 말부터 적용됩니다"><SelectValue>{label}</SelectValue></SelectTrigger>
    <SelectContent position="popper" side="top" align="end" sideOffset={8} className="planner-select-content chat-effort-list" onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
      <SelectItem value={BASE}>{base ? `봇 설정 (${EFFORT_LABELS[base]})` : "기본"}</SelectItem>
      {[...efforts, ...(value && !efforts.includes(value) ? [value] : [])].map((item) => <SelectItem key={item} value={item}>{EFFORT_LABELS[item]}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 계기를 누르면 위로 뜨는 유리 카드. */
function MeterCard({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <Popover.Portal>
    <Popover.Content className={`chat-meter material-menu${className ? ` ${className}` : ""}`} side="top" align="end" sideOffset={10} collisionPadding={12} aria-label={label}
      onOpenAutoFocus={(event) => event.preventDefault()}>{children}</Popover.Content>
  </Popover.Portal>;
}

function Bar({ ratio, label }: { ratio: number; label: string }) {
  const value = Math.round(ratio * 100);
  return <span className="chat-meter-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}><i style={{ width: `${ratio > 0 ? Math.max(2, value) : 0}%` }} /></span>;
}

const count = (value: number) => value.toLocaleString("ko-KR");

/** 컨텍스트 윈도우를 얼마나 썼는지 보이는 링. 아직 답이 없어 모르면 빈 링이다. */
export function ContextRing({ context }: { context?: ChatContext }) {
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null;
  const text = !context ? "첫 답이 오면 보입니다" : ratio === null ? `${count(context.used)}토큰` : `${percent(ratio)} 사용 (${count(context.used)} / ${count(context.window!)}토큰)`;
  return <Popover.Root>
    <Popover.Trigger asChild>
      <button type="button" className="chat-ring" data-tone={ratio === null ? undefined : toneOf(ratio)} data-unknown={ratio === null || undefined} aria-label={`컨텍스트 윈도우: ${text}`} title={`컨텍스트 윈도우: ${text}`}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" />
          {ratio !== null && ratio > 0 && <circle className="chat-ring-value" cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={`${Math.max(1, ratio * 100)} 100`} />}
        </svg>
      </button>
    </Popover.Trigger>
    <MeterCard label="컨텍스트 윈도우" className="chat-meter-context"><ContextRow context={context} /></MeterCard>
  </Popover.Root>;
}

function ContextRow({ context }: { context?: ChatContext }) {
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null;
  return <div className="chat-meter-row" data-tone={ratio === null ? undefined : toneOf(ratio)}>
    <span className="chat-meter-line"><strong>컨텍스트 윈도우</strong>{ratio !== null && <b>{percent(ratio)}</b>}</span>
    {ratio !== null && <Bar ratio={ratio} label="컨텍스트 윈도우" />}
    <small>{!context ? "첫 답이 오면 이 대화가 얼마나 찼는지 보입니다." : ratio === null ? `${count(context.used)}토큰을 썼습니다.` : `${count(context.window!)}토큰 중 ${count(context.used)}토큰`}</small>
  </div>;
}

const FORMATS: ReadonlyArray<[ChatFormatKind, string, LucideIcon]> = [["bold", "굵게", Bold], ["strike", "취소선", Strikethrough], ["code", "코드", Code], ["fence", "코드 블록", SquareCode], ["bullet", "글머리 목록", List], ["number", "번호 목록", ListOrdered], ["quote", "인용", TextQuote]];

/** 더보기: 좁은 입력창에서 도구 줄에 다 놓지 못한 것(추론 강도·컨텍스트)과 서식. 화면 키보드에서 치기 어려운 기호를 단추로 넣는다. */
export function ComposerMore({ bot, model, effort, onEffort, context, onFormat }: {
  bot?: NativeBotView; model: string | null; effort: NativeBotEffort | null; onEffort: (value: NativeBotEffort | null) => void;
  /** 컨텍스트를 알려 주는 에이전트면 그 값(아직 답이 없으면 value가 없다). */
  context?: { value?: ChatContext };
  onFormat: (kind: ChatFormatKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const formatting = useRef(false);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><button type="button" className="chat-more" aria-label="도구 더 보기" title="도구 더 보기: 서식과 설정" onMouseDown={(event) => event.preventDefault()}><Ellipsis aria-hidden="true" /></button></Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="chat-meter chat-more-card material-menu" side="top" align="end" sideOffset={10} collisionPadding={12} aria-label="도구 더 보기"
        onOpenAutoFocus={(event) => event.preventDefault()} onCloseAutoFocus={(event) => { if (formatting.current) event.preventDefault(); formatting.current = false; }}>
        <div className="chat-more-formats" role="group" aria-label="서식">
          {FORMATS.map(([kind, label, Icon]) => <button key={kind} type="button" aria-label={label} title={label} onMouseDown={(event) => event.preventDefault()} onClick={() => { formatting.current = true; setOpen(false); onFormat(kind); }}><Icon aria-hidden="true" /></button>)}
        </div>
        {bot && <EffortRow bot={bot} model={model} value={effort} onChange={onEffort} />}
        {context && <ContextRow context={context.value} />}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/** 더보기 안의 추론 강도. 한눈에 보고 누르는 단추 한 줄이다. */
function EffortRow({ bot, model, value, onChange }: { bot: NativeBotView; model: string | null; value: NativeBotEffort | null; onChange: (value: NativeBotEffort | null) => void }) {
  const listed = useModels(bot.engine), own = model ?? bot.model;
  const efforts = listed ? effortsOf(listed, own) : [];
  if (!efforts.length && !value) return null;
  const base = own === bot.model ? bot.effort : null;
  return <div className="chat-more-effort"><strong id="chat-more-effort">추론 강도</strong>
    <div role="radiogroup" aria-labelledby="chat-more-effort">
      {[null, ...efforts, ...(value && !efforts.includes(value) ? [value] : [])].map((item) => <button key={item ?? BASE} type="button" role="radio" aria-checked={value === item} onClick={() => onChange(item)}>{item ? EFFORT_LABELS[item] : base ? `봇 설정 (${EFFORT_LABELS[base]})` : "기본"}</button>)}
    </div>
  </div>;
}

const USAGE_POLL_MS = 3 * 60_000;

/** 봇을 돌리는 에이전트의 이름에서 구독 사용량을 물어볼 에이전트를 고른다. Grok은 사용량을 알려 주지 않는다. */
function usageEngine(agent: string | null | undefined): NativeBotEngine | null {
  const provider = agentProvider(agent);
  return NATIVE_BOT_ENGINES.find((engine) => engine !== "grok" && NATIVE_BOT_ENGINE_PROVIDERS[engine] === provider) ?? null;
}

const planText = (plan: string | undefined) => (plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null);

/** 이 PC에 로그인한 구독을 얼마나 썼는지. 알 수 없는 에이전트(Grok 등)나 한도가 없는 계정이면 보이지 않는다. */
export function UsageMeter({ agent, model, working }: { agent?: string; model: string | null; working: boolean }) {
  const engine = usageEngine(agent);
  const on = useNativeBots((state) => state.available === true);
  const usage = useNativeBots((state) => (engine ? state.usage[engine] : undefined));
  // 답이 시작되고 끝날 때, 그리고 보고 있는 동안 3분마다 다시 읽는다.
  useEffect(() => {
    if (!engine || !on) return;
    const load = () => { if (!document.hidden) void useNativeBots.getState().loadUsage(engine); };
    load();
    const timer = window.setInterval(load, USAGE_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [engine, on, working]);

  if (!engine) return null;
  const rows = usageRows(usage);
  const main = mainRows(rows, model);
  if (!main.length) return null;
  const name = NATIVE_BOT_ENGINE_LABELS[engine];
  const plan = planText(usage?.plan);
  const sections = [...new Set(rows.map((row) => row.group))];

  return <Popover.Root onOpenChange={(next) => { if (next) void useNativeBots.getState().loadUsage(engine); }}>
    <Popover.Trigger asChild>
      <button type="button" className="chat-usage" aria-label={`${name} 구독 사용량: ${main.map((row) => `${row.label} ${percent(row.ratio)}`).join(", ")}`} title={`${name} 구독 사용량`}>
        {main.map((row) => <span key={row.label} className="chat-usage-item" data-tone={toneOf(row.ratio)}>
          <span>{row.label}</span><span className="chat-usage-bar" aria-hidden="true"><i style={{ width: `${Math.round(row.ratio * 100)}%` }} /></span><b>{percent(row.ratio)}</b>
        </span>)}
      </button>
    </Popover.Trigger>
    <MeterCard label={`${name} 구독 사용량`}>
      <div className="chat-meter-head"><img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={20} height={20} draggable={false} /><strong>{name} 구독 사용량</strong>{plan && <span>{plan}</span>}</div>
      {sections.map((group) => <div key={group ?? ""} className="chat-meter-group">
        {group && <h4>{group}</h4>}
        {rows.filter((row) => row.group === group).map((row) => <div key={row.label} className="chat-meter-row" data-tone={toneOf(row.ratio)}>
          <span className="chat-meter-line"><span>{row.label}</span><b>{percent(row.ratio)}</b></span>
          <Bar ratio={row.ratio} label={`${group ? `${group} ` : ""}${row.label} 한도`} />
          {row.resetsAt && <small>{row.resetsAt}에 다시 시작</small>}
        </div>)}
      </div>)}
      <p className="chat-meter-foot"><Gauge aria-hidden="true" />{usage?.reason ? "지금은 읽지 못해 앞서 읽은 값입니다." : `${browserMode ? "봇이 있는" : "이"} PC에 로그인한 ${name} 계정 기준입니다.`}</p>
    </MeterCard>
  </Popover.Root>;
}
