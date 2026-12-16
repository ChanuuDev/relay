import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { AlertTriangle, Brain, CalendarClock, Check, ChevronRight, Eye, FileText, Folder, FolderOpen, Hammer, Info, Layers, Plus, Save, SlidersHorizontal, Sparkles, SquareTerminal, Trash2, X, Zap, type LucideIcon } from "lucide-react";
import {
  MAX_NATIVE_BOT_DESCRIPTION, MAX_NATIVE_BOT_NAME, MAX_NATIVE_BOT_PATHS, MAX_NATIVE_BOT_TOOLS, NATIVE_BOT_ENGINE_FEATURES, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_OBJECTS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES,
  DEFAULT_NATIVE_BOT_LEVEL, NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS,
  nativeBotCanAsk, nativeBotEngineNote, nativeBotMcpServers, relativeTime, type ChatSpace, type NativeBotEffort, type NativeBotEngine, type NativeBotLevel,
} from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { providerIcon } from "../../lib/planner";
import { EFFORT_LABELS, effortsOf, errorText, percent, rateUsage, useNativeBots, type NativeBotInput, type NativeBotMemoryFile, type NativeBotView } from "../../lib/native-bots";
import { ChatError } from "../../lib/chat";
import { useSpaces } from "../../lib/chat-spaces";
import { setStartup, useStartup } from "../../lib/startup";
import { SchedulePanel } from "./chat-bot-schedules";
import { FolderPickerDialog } from "./folder-picker";

/** 무엇을 여는지: 새 봇을 만들거나, 있는 봇을 고친다(tab은 처음 보일 탭). */
export type BotSettingsTarget = { mode: "create" } | { mode: "edit"; id: string; tab?: BotTab };
type BotTab = "settings" | "soul" | "memory" | "schedules";

type Draft = { engine: NativeBotEngine; name: string; description: string; level: NativeBotLevel; model: string; effort: NativeBotEffort | ""; projectPaths: string[]; allowedTools: string[]; mcp: string; ask: boolean; enabled: boolean };
const EMPTY: Draft = { engine: "claude", name: "", description: "", level: DEFAULT_NATIVE_BOT_LEVEL, model: "", effort: "", projectPaths: [], allowedTools: [], mcp: "", ask: false, enabled: true };
const draftOf = (bot: NativeBotView): Draft => ({
  engine: bot.engine, name: bot.name, description: bot.description, level: bot.level, model: bot.model ?? "", effort: bot.effort ?? "", projectPaths: bot.projectPaths, allowedTools: bot.allowedTools,
  mcp: bot.mcp, ask: bot.ask, enabled: bot.enabled,
});
const inputOf = (draft: Draft): Omit<NativeBotInput, "engine"> => ({
  name: draft.name.trim(), description: draft.description.trim(), level: draft.level, model: draft.model.trim() || null, effort: draft.effort || null,
  projectPaths: draft.projectPaths, allowedTools: draft.allowedTools, mcp: draft.mcp.trim(), ask: draft.ask, enabled: draft.enabled,
});
const same = (a: Draft, b: Draft) => JSON.stringify(inputOf(a)) === JSON.stringify(inputOf(b));

const LEVEL_ICONS: Record<NativeBotLevel, LucideIcon> = { read: Eye, work: Hammer, full: Zap };
const LEVEL_SHORT: Record<NativeBotLevel, string> = {
  read: "읽기 전용으로 조사하고 계획을 세웁니다",
  work: "허락한 폴더에서 고치고 실행합니다",
  full: "에이전트의 도구를 그대로 쓰고 승인 없이 실행합니다",
};

const TOOL_RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^()"'`]+\))?$/;

/** Relay 봇 만들기·설정 창. 설정(이름·권한·폴더·명령), 성격(SOUL.md), 기억을 한 창에서 다룬다. */
export function BotSettingsDialog({ target, onClose, onChanged, onOpenChat }: { target: BotSettingsTarget | null; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void; onOpenChat?: (threadId: string) => void }) {
  return <Dialog.Root open={Boolean(target)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="planner-dialog botset material-menu" aria-describedby={undefined} onOpenAutoFocus={(event) => { if (target?.mode === "edit") event.preventDefault(); }}>
        {target && <BotSettings key={target.mode === "edit" ? target.id : "create"} target={target} onClose={onClose} onChanged={onChanged} onOpenChat={onOpenChat} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function BotSettings({ target, onClose, onChanged, onOpenChat }: { target: BotSettingsTarget; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void; onOpenChat?: (threadId: string) => void }) {
  const editing = target.mode === "edit";
  const bot = useNativeBots((state) => (target.mode === "edit" ? state.items.find((item) => item.id === target.id) : undefined));
  const loaded = useNativeBots((state) => state.engines !== null);
  const [picked, setPicked] = useState<NativeBotEngine>(EMPTY.engine);
  const engine = bot?.engine ?? picked;
  const [tab, setTab] = useState<BotTab>(target.mode === "edit" ? target.tab ?? "settings" : "settings");
  useEffect(() => { void useNativeBots.getState().refresh(); }, []);
  // 새 봇을 만들 때는 에이전트를 바꿔 볼 수 있으니 모두 읽어 둔다.
  const known = bot?.engine;
  useEffect(() => { for (const item of editing ? (known ? [known] : []) : NATIVE_BOT_ENGINES) void useNativeBots.getState().loadModels(item); }, [editing, known]);

  const title = editing ? bot?.name ?? "봇 설정" : "새 Relay 봇";
  return <>
    <div className="planner-dialog-head botset-head">
      <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt={NATIVE_BOT_ENGINE_LABELS[engine]} title={NATIVE_BOT_ENGINE_LABELS[engine]} width={22} height={22} draggable={false} />
      <Dialog.Title className="botset-title">{title}</Dialog.Title>
      {bot && bot.running > 0 && <span className="botset-running"><i aria-hidden="true" />답하는 중</span>}
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    {editing && <div className="botset-tabs" role="tablist" aria-label="봇 설정">
      {([["settings", "설정", SlidersHorizontal], ["soul", "성격", Sparkles], ["memory", "기억", Brain], ["schedules", "예약", CalendarClock]] as const).map(([id, label, Icon]) =>
        <button key={id} type="button" role="tab" id={`botset-tab-${id}`} aria-selected={tab === id} aria-controls={`botset-panel-${id}`} tabIndex={tab === id ? 0 : -1}
          onClick={() => setTab(id)}><Icon aria-hidden="true" />{label}</button>)}
    </div>}
    <EngineNotice engine={engine} />
    {editing && !bot ? <div className="botset-body"><p className="botset-empty">{!loaded ? "불러오는 중…" : "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다."}</p></div>
      : tab === "settings" ? <SettingsPanel bot={bot} engine={engine} onEngine={setPicked} onClose={onClose} onChanged={onChanged} />
      : tab === "soul" ? <SoulPanel bot={bot!} /> : tab === "memory" ? <MemoryPanel bot={bot!} />
      : <SchedulePanel bot={bot!} onOpenChat={onOpenChat} />}
  </>;
}

/** 에이전트 CLI의 상태와 한도. 쓸 수 없거나 API 요금으로 나가면 먼저 알린다. */
function EngineNotice({ engine }: { engine: NativeBotEngine }) {
  const cli = useNativeBots((state) => state.engines?.find((item) => item.engine === engine));
  const rate = useNativeBots((state) => state.rate);
  const apiKeySource = useNativeBots((state) => state.apiKeySource);
  if (!cli) return null;
  if (!cli.ok) return <div className="botset-notice" data-tone="warn" role="status"><AlertTriangle aria-hidden="true" />
    <span><b>{NATIVE_BOT_ENGINE_OBJECTS[engine]} 쓸 수 없습니다.</b> {cli.reason ?? "설치했는지 확인해 주세요."}</span></div>;
  // 한도와 로그인 종류는 Claude Code만 알려 준다.
  if (engine !== "claude") return null;
  const paid = Boolean(apiKeySource && apiKeySource !== "none");
  const usage = rateUsage(rate);
  // Claude Code는 자주 올라오므로 끝자리만 다른 판은 알리지 않는다. 앞 두 자리가 다르면 줄 모양이 달라졌을 수 있다.
  const series = (version?: string | null) => version?.split(".").slice(0, 2).join(".");
  const drift = cli.version && cli.testedVersion && series(cli.version) !== series(cli.testedVersion);
  if (!paid && !usage.limited && !usage.windows.length && !drift) return null;
  return <>
    {(paid || usage.limited) && <div className="botset-notice" data-tone="warn" role="status"><AlertTriangle aria-hidden="true" />
      <span>{usage.limited ? <><b>Claude 사용 한도에 걸렸습니다.</b> {usage.resetsAt ? `${usage.resetsAt}에 풀립니다.` : "풀릴 때까지 봇이 답하지 못합니다."}</>
        : <><b>API 키로 로그인되어 있습니다.</b> 봇이 쓰는 만큼 API 요금으로 나갑니다.</>}</span></div>}
    {(usage.windows.length > 0 || drift) && <div className="botset-usage" role="group" aria-label="Claude 사용량">
      <div className="botset-usage-head"><SquareTerminal aria-hidden="true" /><strong>Claude Code{cli.version ? ` ${cli.version}` : ""}</strong>
        <span>{drift ? `Relay가 확인한 판은 ${cli.testedVersion}` : paid ? "API 키" : apiKeySource ? "구독으로 로그인" : ""}</span></div>
      {usage.windows.map((item) => <div key={item.label} className="botset-usage-row" data-tone={item.ratio >= 0.9 ? "high" : item.ratio >= 0.7 ? "warm" : undefined}>
        <span className="botset-usage-label">{item.label}</span>
        <span className="botset-usage-bar" role="meter" aria-label={`${item.label} 한도`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(item.ratio * 100)}><i style={{ width: `${Math.max(2, Math.min(100, item.ratio * 100))}%` }} /></span>
        <b>{percent(item.ratio)}</b>
        <small>{item.resetsAt ? `${item.resetsAt}에 다시 시작` : ""}</small>
      </div>)}
    </div>}
  </>;
}

export function Row({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return <div className="botset-row">
    <div className="botset-row-label">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}{hint && <small>{hint}</small>}</div>
    <div className="botset-row-field">{children}</div>
  </div>;
}

/** 공통 Select는 빈 값을 받지 않는다. 「기본」처럼 빈 값인 선택지는 이 값으로 바꿔 넘긴다. */
const BLANK = "\u0000blank";

/** 창 안의 선택 칸. 프로젝트의 공통 드롭다운(shadcn Select)을 쓴다. */
export function BotSelect({ id, label, value, options, disabled, className, onChange }: {
  id?: string; label?: string; value: string; options: ReadonlyArray<{ value: string; label: string }>; disabled?: boolean; className?: string; onChange: (value: string) => void;
}) {
  // 목록이 바뀌는 사이에 Radix가 빈 값을 알려 올 때가 있다. 사람이 고른 것이 아니므로 버린다.
  return <Select value={value || BLANK} disabled={disabled} onValueChange={(next) => { if (next) onChange(next === BLANK ? "" : next); }}>
    <SelectTrigger id={id} aria-label={label} className={className}><SelectValue /></SelectTrigger>
    <SelectContent position="popper" sideOffset={6} className="planner-select-content">
      {options.map((option) => <SelectItem key={option.value || BLANK} value={option.value || BLANK}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>;
}

/** 봇은 Relay가 켜져 있어야 일한다. 앱에서 열었으면 PC를 켤 때 함께 켜지게 할 수 있다(모든 봇에 같이 적용되고 저장을 누르지 않아도 된다). 브라우저에서는 켜고 끌 수 없으므로 보이지 않는다. */
function StartupCard() {
  const on = useStartup();
  if (on === null) return null;
  const label = "relayPreview" in window ? "시험 로그인 때 Relay 켜기" : "PC를 켤 때 Relay 켜기";
  return <section className="botset-card">
    <Row label={label}>
      <label className="planner-switch"><input type="checkbox" role="switch" checked={on} aria-label={label} onChange={(event) => setStartup(event.target.checked)} /><span aria-hidden="true" /></label>
    </Row>
  </section>;
}

/** 줄을 더하고 빼는 목록(프로젝트 폴더, 허락한 명령). */
function LineList({ id, items, onChange, placeholder, addLabel, max, check, icon: Icon }: {
  id: string; items: string[]; onChange: (items: string[]) => void; placeholder: string; addLabel: string; max: number; check: (value: string) => string | null; icon: LucideIcon;
}) {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  function add() {
    const next = value.trim();
    if (!next) return;
    const reason = check(next);
    if (reason) { setProblem(reason); return; }
    if (items.length >= max) { setProblem(`${max}개까지 넣을 수 있습니다.`); return; }
    if (!items.includes(next)) onChange([...items, next]);
    setValue(""); setProblem(null);
  }
  return <div className="botset-lines">
    {items.length > 0 && <ul className="botset-line-list" aria-label={addLabel}>
      {items.map((item) => <li key={item}><Icon aria-hidden="true" /><code title={item}>{item}</code>
        <button type="button" className="chat-icon-button" aria-label={`${item} 빼기`} title="빼기" onClick={() => onChange(items.filter((entry) => entry !== item))}><X aria-hidden="true" /></button></li>)}
    </ul>}
    <div className="botset-line-add">
      <Input id={id} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-invalid={problem ? true : undefined}
        onChange={(event) => { setValue(event.target.value); setProblem(null); }}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <Button type="button" variant="outline" size="sm" onClick={add} disabled={!value.trim()}><Plus aria-hidden="true" />추가</Button>
    </div>
    {problem && <p className="botset-problem" role="alert">{problem}</p>}
  </div>;
}

/** 봇에게 열어 줄 프로젝트 폴더. 경로를 적지 않고 파일 탐색기에서 고른다. */
function FolderList({ id, items, onChange }: { id: string; items: string[]; onChange: (items: string[]) => void }) {
  const [picking, setPicking] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const full = items.length >= MAX_NATIVE_BOT_PATHS;
  return <div className="botset-lines">
    {items.length > 0 && <ul className="botset-line-list" aria-label="프로젝트 폴더">
      {items.map((item) => <li key={item} className="botset-folder" title={item}><Folder aria-hidden="true" /><span><strong>{item.split(/[\\/]/).filter(Boolean).at(-1) ?? item}</strong><small>{item}</small></span>
        <button type="button" className="chat-icon-button" aria-label={`${item} 빼기`} title="빼기" onClick={() => onChange(items.filter((entry) => entry !== item))}><X aria-hidden="true" /></button></li>)}
    </ul>}
    <div className="botset-line-add">
      <Button ref={buttonRef} id={id} type="button" variant="outline" size="sm" disabled={full} onClick={() => setPicking(true)}><FolderOpen aria-hidden="true" />{items.length ? "폴더 더 고르기" : "폴더 고르기"}</Button>
      {full && <span className="botset-line-empty">{MAX_NATIVE_BOT_PATHS}개까지 고를 수 있습니다.</span>}
    </div>
    <FolderPickerDialog open={picking} title="프로젝트 폴더 고르기" taken={items} onPick={(path) => onChange([...items, path])} onClose={() => setPicking(false)} onCloseFocus={() => buttonRef.current?.focus()} />
  </div>;
}

/** 봇을 돌릴 에이전트. 만들 때만 고른다. 고른 에이전트의 모델과 추론 강도를 그 아래에 이어 고른다(children). */
/** 이 봇을 배치한 스페이스. 켜고 끄면 바로 그 스페이스의 배치를 바꾼다(아래 「저장」과는 따로다). 스페이스가 없는 저장소에서는 보이지 않는다. */
function PlacementCard({ bot }: { bot: NativeBotView }) {
  const supported = useSpaces((state) => state.supported);
  const spaces = useSpaces((state) => state.items);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { void useSpaces.getState().refresh(); }, []);
  if (supported !== true) return null;

  async function flip(space: ChatSpace) {
    if (busy) return;
    const ids = space.bots.map((item) => item.botId);
    setBusy(space.id); setProblem(null);
    try {
      await useSpaces.getState().update(space.id, { bots: ids.includes(bot.id) ? ids.filter((id) => id !== bot.id) : [...ids, bot.id], expectedVersion: space.version });
    } catch (error) {
      // 그 사이 다른 화면에서 바뀌었으면 새 배치를 읽어 보인다.
      if (error instanceof ChatError && error.code === "STALE_SPACE") void useSpaces.getState().refresh();
      setProblem(error instanceof Error ? error.message : "배치를 바꾸지 못했습니다.");
    } finally { setBusy(null); }
  }

  return <section className="botset-card botset-places" aria-labelledby="botset-places-label">
    <div className="botset-section-head"><h3 id="botset-places-label">배치된 스페이스</h3></div>
    {spaces.length > 0 ? <ul className="botset-line-list" aria-label="배치된 스페이스">
      {spaces.map((space) => {
        const on = space.bots.some((item) => item.botId === bot.id);
        return <li key={space.id} className="botset-place" data-space={space.id} data-placed={on || undefined}>
          <Layers aria-hidden="true" />
          <span className="botset-place-text"><strong>{space.name}</strong><small>{space.workDirName ? `작업 디렉토리 ${space.workDirName}` : "작업 디렉토리 없음"}</small></span>
          <label className="planner-switch"><input type="checkbox" role="switch" checked={on} disabled={busy !== null} aria-label={`${space.name}에 배치`} onChange={() => void flip(space)} /><span aria-hidden="true" /></label>
        </li>;
      })}
    </ul> : <p className="botset-places-note">아직 스페이스가 없습니다. Chat에서 「새 스페이스」를 만들면 여기에서 이 봇을 배치할 수 있습니다.</p>}
    <p className="botset-places-note">배치한 스페이스의 채팅에서 이 봇을 골라 질문할 수 있습니다. 여러 스페이스에 배치해도 지침과 기억은 하나입니다. 켜고 끄면 바로 적용됩니다.</p>
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
  </section>;
}

function EngineCards({ value, onChange, children }: { value: NativeBotEngine; onChange: (engine: NativeBotEngine) => void; children: ReactNode }) {
  const engines = useNativeBots((state) => state.engines);
  return <section className="botset-card" aria-labelledby="botset-engine-label">
    <div className="botset-section-head"><h3 id="botset-engine-label">에이전트</h3></div>
    <div className="botset-engines" role="radiogroup" aria-labelledby="botset-engine-label">
      {NATIVE_BOT_ENGINES.map((engine) => {
        const status = engines?.find((item) => item.engine === engine);
        const missing = status?.ok === false;
        return <button key={engine} type="button" role="radio" aria-checked={value === engine} disabled={missing} title={missing ? status.reason : NATIVE_BOT_ENGINE_LABELS[engine]} onClick={() => onChange(engine)}>
          <img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt="" width={30} height={30} draggable={false} />
          <strong>{NATIVE_BOT_ENGINE_LABELS[engine]}</strong>
          <span>{missing ? "쓸 수 없음" : status?.version ?? "확인하는 중…"}</span>
          <i aria-hidden="true"><Check /></i>
        </button>;
      })}
    </div>
    {children}
  </section>;
}

const CUSTOM = "\u0000custom";

/** 모델과 추론 강도. 고를 수 있는 것은 에이전트가 알려 준 목록이고, 추론 강도는 고른 모델이 받는 것만 보인다. */
function ModelFields({ engine, model, effort, onChange }: { engine: NativeBotEngine; model: string; effort: NativeBotEffort | ""; onChange: (patch: { model?: string; effort?: NativeBotEffort | "" }) => void }) {
  const listed = useNativeBots((state) => state.models[engine]);
  const loading = !listed;
  const [typing, setTyping] = useState(false);
  useEffect(() => setTyping(false), [engine]);
  const models = listed?.models ?? [];
  const known = models.find((item) => item.id === model);
  const effortsFor = (id: string) => effortsOf(listed, id);
  const efforts = effortsFor(model);
  const pick = (id: string) => onChange({ model: id, ...(effort && !effortsFor(id).includes(effort) ? { effort: "" as const } : {}) });
  const free = typing || (!loading && !models.length);
  const none = !loading && !efforts.length;
  return <>
    <div className="botset-grid">
      <div className="botset-field"><label htmlFor="botset-model">모델</label>
        {free ? <span className="botset-typed"><Input id="botset-model" value={model} placeholder="기본" maxLength={80} spellCheck={false} autoComplete="off" autoFocus={typing} onChange={(event) => pick(event.target.value)} />
            {models.length > 0 && <button type="button" className="chat-icon-button" aria-label="목록에서 고르기" title="목록에서 고르기" onClick={() => { setTyping(false); if (model && !known) pick(""); }}><X aria-hidden="true" /></button>}</span>
          : <BotSelect id="botset-model" value={model} disabled={loading && !model} onChange={(value) => { if (value === CUSTOM) setTyping(true); else pick(value); }} options={[
              { value: "", label: loading ? "불러오는 중…" : listed?.base.label ? `기본 (${listed.base.label})` : "기본" },
              ...models.map((item) => ({ value: item.id, label: item.label })),
              ...(model && !known ? [{ value: model, label: model }] : []),
              ...(loading ? [] : [{ value: CUSTOM, label: "직접 입력…" }]),
            ]} />}
      </div>
      <div className="botset-field"><label htmlFor="botset-effort">추론 강도</label>
        <BotSelect id="botset-effort" value={effort} disabled={none && !effort} onChange={(value) => onChange({ effort: value as NativeBotEffort | "" })} options={[
          { value: "", label: none ? (model ? "이 모델은 정할 수 없음" : "모델을 먼저 고르세요") : "기본" },
          ...[...efforts, ...(effort && !efforts.includes(effort) ? [effort] : [])].map((item) => ({ value: item, label: `${EFFORT_LABELS[item]} (${item})` })),
        ]} />
      </div>
    </div>
    {!loading && listed?.error && <p className="botset-model-note"><Info aria-hidden="true" />{listed.error} 모델 이름을 직접 적을 수 있습니다.</p>}
  </>;
}

const MCP_EXAMPLE = `{
  "mcpServers": {
    "docs": {
      "command": "npx",
      "args": ["-y", "@example/docs-mcp"],
      "env": { "DOCS_TOKEN": "\${DOCS_TOKEN}" }
    }
  }
}`;

/** 봇이 쓸 MCP 서버. 접어 두고, 적은 것이 있으면 이름을 보인다. */
function McpCard({ value, level, onChange }: { value: string; level: NativeBotLevel; onChange: (value: string) => void }) {
  const servers = nativeBotMcpServers(value);
  return <details className="botset-card botset-mcp">
    <summary><ChevronRight aria-hidden="true" /><strong>MCP 서버</strong><span>{servers.length ? servers.join(", ") : value.trim() ? "형식을 확인해 주세요" : level === "full" ? "Claude Code 설정 사용" : "없음"}</span></summary>
    <p>토큰 같은 비밀값은 환경 변수로 두고 <code>{"${DOCS_TOKEN}"}</code>처럼 적으세요.{level === "read" && " 읽기 권한에서는 붙이지 않습니다."}</p>
    <Textarea className="botset-text" value={value} spellCheck={false} aria-label="MCP 서버 설정(JSON)" placeholder={MCP_EXAMPLE} onChange={(event) => onChange(event.target.value)} />
  </details>;
}

function SettingsPanel({ bot, engine, onEngine, onClose, onChanged }: { bot?: NativeBotView; engine: NativeBotEngine; onEngine: (engine: NativeBotEngine) => void; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void }) {
  const initial = useMemo(() => (bot ? draftOf(bot) : EMPTY), [bot]);
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [purge, setPurge] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  // 다른 곳에서 봇이 바뀌었고(「이 명령 허락」 등) 여기서 고친 것이 없으면 새 값을 따른다.
  const lastInitial = useRef(initial);
  useEffect(() => {
    if (lastInitial.current !== initial) { if (same(draft, lastInitial.current)) setDraft(initial); lastInitial.current = initial; }
  }, [initial, draft]);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(false), 1800); return () => window.clearTimeout(timer); }, [saved]);

  const set = (patch: Partial<Draft>) => { setDraft((current) => ({ ...current, ...patch })); setProblem(null); };
  const dirty = !same(draft, initial);
  const status = useNativeBots((state) => state.engines?.find((item) => item.engine === engine));
  const firstUsable = useNativeBots((state) => state.engines?.find((item) => item.ok)?.engine);
  const ready = draft.name.trim().length > 0 && !saving && (bot ? dirty : status?.ok !== false);
  const features = NATIVE_BOT_ENGINE_FEATURES[engine];
  const note = nativeBotEngineNote(engine, draft.level);
  // 모델과 추론 강도는 에이전트마다 다르다. 에이전트를 바꾸면 기본값으로 돌린다.
  const pickEngine = (next: NativeBotEngine) => {
    if (next === engine) return;
    onEngine(next);
    set({ engine: next, model: "", effort: "", ...(NATIVE_BOT_ENGINE_FEATURES[next].ask ? {} : { ask: false }), ...(NATIVE_BOT_ENGINE_FEATURES[next].mcp ? {} : { mcp: "" }) });
  };
  // 처음 고른 에이전트를 이 PC에서 쓸 수 없으면 쓸 수 있는 것으로 시작한다.
  useEffect(() => { if (!bot && status?.ok === false && firstUsable) pickEngine(firstUsable); });

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!ready) return;
    setSaving(true); setProblem(null);
    try {
      if (bot) { await useNativeBots.getState().update(bot.id, inputOf(draft)); setSaved(true); }
      else { const created = await useNativeBots.getState().create({ ...inputOf(draft), engine }); onChanged?.(created, "created"); onClose(); }
    } catch (error) { setProblem(errorText(error)); } finally { setSaving(false); }
  }
  async function remove() {
    if (!bot) return;
    try { await useNativeBots.getState().remove(bot.id, purge); onChanged?.(bot, "removed"); onClose(); } catch (error) { setProblem(errorText(error)); }
  }

  const models = <ModelFields engine={engine} model={draft.model} effort={draft.effort} onChange={set} />;

  return <form className="botset-body" id="botset-panel-settings" role={bot ? "tabpanel" : undefined} aria-labelledby={bot ? "botset-tab-settings" : undefined} onSubmit={(event) => void submit(event)}>
    <div className="botset-scroll">
    {!bot && <EngineCards value={engine} onChange={pickEngine}>{models}</EngineCards>}
    <section className="botset-card">
      <Row label="이름" htmlFor="botset-name">
        <Input id="botset-name" value={draft.name} maxLength={MAX_NATIVE_BOT_NAME} placeholder="예: 코드 조수" autoFocus={!bot} autoComplete="off" required onChange={(event) => set({ name: event.target.value })} />
      </Row>
      <Row label="맡은 일" htmlFor="botset-description">
        <Input id="botset-description" value={draft.description} maxLength={MAX_NATIVE_BOT_DESCRIPTION} placeholder="예: Relay 저장소의 코드를 읽고 고친다" autoComplete="off" onChange={(event) => set({ description: event.target.value })} />
      </Row>
      {bot && <Row label="켜기">
        <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.enabled} aria-label="봇 켜기" onChange={(event) => set({ enabled: event.target.checked })} /><span aria-hidden="true" /></label>
      </Row>}
    </section>

    {bot && <section className="botset-card">{models}</section>}

    <section className="botset-card" aria-labelledby="botset-level-label">
      <div className="botset-section-head"><h3 id="botset-level-label">권한</h3></div>
      <div className="botset-levels" role="radiogroup" aria-labelledby="botset-level-label">
        {NATIVE_BOT_LEVELS.map((level) => {
          const Icon = LEVEL_ICONS[level];
          return <button key={level} type="button" role="radio" aria-checked={draft.level === level} data-level={level} title={NATIVE_BOT_LEVEL_HINTS[level]} onClick={() => set({ level })}>
            <Icon aria-hidden="true" /><strong>{NATIVE_BOT_LEVEL_LABELS[level]}</strong><span>{LEVEL_SHORT[level]}</span>
          </button>;
        })}
      </div>
      {draft.level === "full" && <p className="botset-level-hint"><AlertTriangle aria-hidden="true" />이 PC에서 내가 할 수 있는 일을 모두 할 수 있습니다. 믿고 맡길 일에만 쓰세요.</p>}
      {note && <p className="botset-engine-note"><Info aria-hidden="true" />{note}</p>}
      {draft.level !== "full" && nativeBotCanAsk(engine, draft.level) && <Row label="화면에서 허락받기" hint={engine === "codex" ? "샌드박스 밖에서 실행하려는 명령만 한 번씩 묻습니다" : undefined}>
        <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.ask} aria-label="화면에서 허락받기" onChange={(event) => set({ ask: event.target.checked })} /><span aria-hidden="true" /></label>
      </Row>}
      <Row label="프로젝트 폴더">
        <FolderList id="botset-folders" items={draft.projectPaths} onChange={(projectPaths) => set({ projectPaths })} />
      </Row>
      {draft.level === "work" && features.rules && <Row label="허락한 명령" hint="curl·powershell을 허락하면 「전체 액세스」와 같습니다" htmlFor="botset-tools">
        <LineList id="botset-tools" items={draft.allowedTools} onChange={(allowedTools) => set({ allowedTools })} placeholder="Bash(git status *)" addLabel="허락한 명령" max={MAX_NATIVE_BOT_TOOLS} icon={SquareTerminal}
          check={(value) => (TOOL_RULE.test(value) ? null : "Bash(git status *) 꼴로 적어 주세요.")} />
      </Row>}
    </section>

    {features.mcp && <McpCard value={draft.mcp} level={draft.level} onChange={(mcp) => set({ mcp })} />}

    {bot && <PlacementCard bot={bot} />}

    <StartupCard />
    {bot && <p className="botset-home" title={bot.home}><FolderOpen aria-hidden="true" /><span>집 폴더</span><code>{bot.home}</code></p>}
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>

    <div className="botset-foot">
      {bot && <Button type="button" ref={deleteRef} variant="ghost" size="sm" className="planner-danger" onClick={() => { setPurge(false); setRemoving(true); }}><Trash2 aria-hidden="true" />봇 지우기</Button>}
      <span className="planner-dialog-spacer" />
      {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다</span>}
      <Button type="button" variant="outline" size="sm" onClick={onClose}>{bot ? "닫기" : "취소"}</Button>
      <Button type="submit" size="sm" disabled={!ready}>{bot ? "저장" : "봇 만들기"}</Button>
    </div>
    {bot && <ConfirmDialog open={removing} title={`「${bot.name}」 봇을 지울까요?`} confirmLabel="지우기"
      description={<>
        <p>답하던 것은 멈추고, 봇과 실행 기록을 지웁니다. 지난 채팅은 Relay Chat에 남습니다.</p>
        <label className="botset-purge"><input type="checkbox" checked={purge} onChange={(event) => setPurge(event.target.checked)} />성격(SOUL.md)과 기억도 지우기</label>
      </>}
      onConfirm={() => void remove()} onClose={() => setRemoving(false)} onCloseFocus={() => deleteRef.current?.focus()} />}
  </form>;
}

/** 봇의 성격과 규칙(SOUL.md). 봇은 차례마다 이 글을 지침으로 읽는다. */
function SoulPanel({ bot }: { bot: NativeBotView }) {
  const [text, setText] = useState<string | null>(null);
  const [stored, setStored] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    useNativeBots.getState().readSoul(bot.id).then((value) => { if (alive) { setText(value); setStored(value); } }).catch((error) => { if (alive) { setText(""); setProblem(errorText(error)); } });
    return () => { alive = false; };
  }, [bot.id]);
  useEffect(() => { if (state !== "saved") return; const timer = window.setTimeout(() => setState("idle"), 1800); return () => window.clearTimeout(timer); }, [state]);

  async function save() {
    if (text === null) return;
    setState("saving"); setProblem(null);
    try { const value = await useNativeBots.getState().writeSoul(bot.id, text); setText(value); setStored(value); setState("saved"); }
    catch (error) { setProblem(errorText(error)); setState("idle"); }
  }
  return <div className="botset-body" id="botset-panel-soul" role="tabpanel" aria-labelledby="botset-tab-soul">
    <div className="botset-scroll">
    <section className="botset-card botset-editor">
      <div className="botset-section-head"><h3>SOUL.md</h3></div>
      <Textarea className="botset-text" value={text ?? ""} disabled={text === null} spellCheck={false} aria-label="SOUL.md" placeholder={text === null ? "불러오는 중…" : "- 한국어로 답합니다.\n- 코드를 고치기 전에 계획을 먼저 말합니다."}
        onChange={(event) => { setText(event.target.value); setProblem(null); }} />
    </section>
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      {state === "saved" && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다</span>}
      <Button type="button" size="sm" disabled={text === null || text === stored || state === "saving"} onClick={() => void save()}><Save aria-hidden="true" />저장</Button>
    </div>
  </div>;
}

const sizeText = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`);

/** 봇이 스스로 적는 기억(집 폴더의 memory/). 채팅이 달라도 같은 기억을 본다. 주인이 읽고 고치고 지울 수 있다. */
function MemoryPanel({ bot }: { bot: NativeBotView }) {
  const [files, setFiles] = useState<NativeBotMemoryFile[] | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [stored, setStored] = useState("");
  const [fresh, setFresh] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const api = useNativeBots.getState();

  async function open(file: string) {
    setProblem(null);
    try { const value = await api.readMemory(bot.id, file); setName(file); setText(value); setStored(value); }
    catch (error) { setProblem(errorText(error)); }
  }
  useEffect(() => {
    let alive = true;
    api.memory(bot.id).then((list) => { if (!alive) return; setFiles(list); if (list[0]) void open(list[0].name); }).catch((error) => { if (alive) { setFiles([]); setProblem(errorText(error)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bot.id]);

  async function save() {
    if (!name) return;
    setBusy(true); setProblem(null);
    try { setFiles(await api.writeMemory(bot.id, name, text)); setStored(text.replace(/\r\n?/g, "\n")); setText((value) => value.replace(/\r\n?/g, "\n")); }
    catch (error) { setProblem(errorText(error)); } finally { setBusy(false); }
  }
  async function create(event: { preventDefault(): void }) {
    event.preventDefault();
    const base = fresh.trim();
    if (!base) return;
    const file = /\.md$/i.test(base) ? base : `${base}.md`;
    setBusy(true); setProblem(null);
    try {
      if (files?.some((item) => item.name === file)) { await open(file); setFresh(""); return; }
      setFiles(await api.writeMemory(bot.id, file, ""));
      setName(file); setText(""); setStored(""); setFresh("");
    } catch (error) { setProblem(errorText(error)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!name) return;
    try {
      const left = await api.removeMemory(bot.id, name);
      setFiles(left); setName(null); setText(""); setStored("");
      if (left[0]) void open(left[0].name);
    } catch (error) { setProblem(errorText(error)); }
  }

  return <div className="botset-body" id="botset-panel-memory" role="tabpanel" aria-labelledby="botset-tab-memory">
    <div className="botset-scroll">
    <section className="botset-card botset-memory" aria-label="기억">
      <div className="botset-memory-split">
        <div className="botset-memory-side">
          {files === null ? <p className="botset-line-empty">불러오는 중…</p> : files.length > 0 && <ul className="botset-memory-list" aria-label="기억 파일">
            {files.map((file) => <li key={file.name}><button type="button" aria-current={file.name === name ? "true" : undefined} onClick={() => void open(file.name)}>
              <FileText aria-hidden="true" /><span className="botset-memory-name">{file.name}</span>
              <span className="botset-memory-meta">{sizeText(file.size)} · {relativeTime(new Date(file.updatedAt).toISOString())}</span>
            </button></li>)}
          </ul>}
          <form className="botset-line-add" data-plain="" onSubmit={(event) => void create(event)}>
            <Input value={fresh} placeholder="새 기억 이름" aria-label="새 기억 파일 이름" maxLength={110} autoComplete="off" spellCheck={false} onChange={(event) => setFresh(event.target.value)} />
            <Button type="submit" variant="outline" size="sm" disabled={!fresh.trim() || busy} aria-label="기억 파일 만들기"><Plus aria-hidden="true" /></Button>
          </form>
        </div>
        <div className="botset-memory-main">
          {name ? <>
            <div className="botset-memory-head"><strong>{name}</strong>
              <button type="button" ref={removeRef} className="chat-icon-button" aria-label={`${name} 지우기`} title="이 기억 지우기" onClick={() => setRemoving(true)}><Trash2 aria-hidden="true" /></button></div>
            <Textarea className="botset-text" value={text} spellCheck={false} aria-label={`${name} 내용`} onChange={(event) => { setText(event.target.value); setProblem(null); }} />
          </> : files && <p className="botset-empty">{files.length ? "왼쪽에서 기억을 고르세요" : "아직 기억이 없습니다"}</p>}
        </div>
      </div>
    </section>
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      <Button type="button" size="sm" disabled={!name || text === stored || busy} onClick={() => void save()}><Save aria-hidden="true" />저장</Button>
    </div>
    {name && <ConfirmDialog open={removing} title="이 기억을 지울까요?" confirmLabel="지우기" description={<>「{name}」을 봇의 기억에서 지웁니다. 되돌릴 수 없습니다.</>}
      onConfirm={() => void remove()} onClose={() => setRemoving(false)} onCloseFocus={() => removeRef.current?.focus()} />}
  </div>;
}
