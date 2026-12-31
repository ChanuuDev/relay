import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { AlertTriangle, Brain, CalendarClock, Check, ChevronRight, Eye, EyeOff, Folder, FolderOpen, Hammer, Info, Layers, MessagesSquare, Plug, Plus, Puzzle, SlidersHorizontal, Sparkles, SquareTerminal, Trash2, X, Zap, type LucideIcon } from "lucide-react";
import {
  MAX_NATIVE_BOT_DESCRIPTION, MAX_NATIVE_BOT_NAME, MAX_NATIVE_BOT_PATHS, MAX_NATIVE_BOT_TOOLS, NATIVE_BOT_ENGINE_FEATURES, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_OBJECTS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_ENGINES,
  DEFAULT_NATIVE_BOT_LEVEL, NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS,
  nativeBotCanAsk, nativeBotEngineNote, nativeBotMcpServers, type ChatSpace, type NativeBotEffort, type NativeBotEngine, type NativeBotLevel,
} from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { OptionSelect as BotSelect } from "../ui/select";
import { sizable } from "../desktop/panel-size";
export { BotSelect };
import { Textarea } from "../ui/textarea";
import { providerIcon } from "../../lib/planner";
import { EFFORT_LABELS, effortsOf, enginesOn, errorText, modelsKey, percent, rateUsage, useNativeBots, type NativeBotInput, type NativeBotView } from "../../lib/native-bots";
import { ChatError } from "../../lib/chat";
import { useSpaces } from "../../lib/chat-spaces";
import { setStartup, useStartup } from "../../lib/startup";
import { ConnectorsPanel } from "./chat-bot-connectors";
import { MaterialsPanel } from "./chat-bot-materials";
import { SchedulePanel } from "./chat-bot-schedules";
import { MemoryPanel, SkillsPanel, SoulPanel } from "./chat-bot-self";
import { say } from "../../lib/feedback";
import { useMobileApp } from "../../mobile/slots";
import { browserMode } from "../../lib/browser-mode";
import { BotAgentSummary } from "./bot-agent-summary";
import { BotProfile, ProfileEditor } from "./bot-profile";
import type { ProfileDraft } from "../../lib/native-bots";
import { BotDraftBoundary, useBotDraft, useLeaveBot } from "./bot-draft";
import { FolderPickerDialog } from "./folder-picker";

/** 무엇을 여는지: 새 봇을 만들거나, 있는 봇을 고친다(tab은 처음 보일 탭). */
export type BotSettingsTarget = { mode: "create" } | { mode: "edit"; id: string; tab?: BotTab };
import { BotTools, reviewSwitch } from "./inventory";

export type BotTab = "settings" | "soul" | "memory" | "skills" | "materials" | "connectors" | "schedules";
/** 창을 연 쪽이 받는 일: 봇이 생기거나 지워졌다, 예약이 연 채팅을 보인다, 스킬 보관함을 연다. */
type BotSettingsEvents = { onChanged?: (bot: NativeBotView, what: "created" | "removed") => void; onOpenChat?: (threadId: string) => void; onSkills?: () => void };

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
const same = (a: Draft, b: Draft) => a.engine === b.engine && JSON.stringify(inputOf(a)) === JSON.stringify(inputOf(b));

const LEVEL_ICONS: Record<NativeBotLevel, LucideIcon> = { read: Eye, work: Hammer, full: Zap };
const LEVEL_SHORT: Record<NativeBotLevel, string> = {
  read: "읽기 전용으로 조사하고 계획을 세웁니다",
  work: "허락한 폴더에서 고치고 실행합니다",
  full: "에이전트의 도구를 그대로 쓰고 승인 없이 실행합니다",
};

/** 봇이 도는 다른 PC. 이 화면이 보는 PC의 봇이면 없다. */
type Away = { id: string; name: string };

const TOOL_RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^()"'`]+\))?$/;

/** Relay 봇 만들기·설정 창. 설정(이름·권한·폴더·명령), 성격(SOUL.md), 기억, 스킬, 예약을 한 창에서 다룬다. */
export function BotSettingsDialog({ target, onClose, ...events }: { target: BotSettingsTarget | null; onClose: () => void } & BotSettingsEvents) {
  return <BotDraftBoundary><SettingsModal target={target} onClose={onClose} {...events} /></BotDraftBoundary>;
}

function SettingsModal({ target, onClose, ...events }: { target: BotSettingsTarget | null; onClose: () => void } & BotSettingsEvents) {
  const leave = useLeaveBot();
  const generation = useNativeBots((state) => state.generation);
  return <Dialog.Root open={Boolean(target)} onOpenChange={(next) => { if (!next) leave(onClose); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("bot-settings")} className="planner-dialog botset material-menu" aria-describedby={undefined} onOpenAutoFocus={(event) => { if (target?.mode === "edit") event.preventDefault(); }}>
        {target && <BotSettings key={generation + ":" + (target.mode === "edit" ? target.id : "create")} target={target} onClose={onClose} {...events} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 같은 설정을 창이 아닌 자리(Bots 앱의 오른쪽)에 그린다. 닫을 것이 없으므로 「닫기」가 없고, onChat을 주면 머리에 「채팅」이 나온다. */
export function BotSettingsPane({ target, onClose, onChat, ...events }: { target: BotSettingsTarget; onClose: () => void; onChat?: (bot: NativeBotView) => void } & BotSettingsEvents) {
  const generation = useNativeBots((state) => state.generation);
  return <div className="botset botset-pane" data-mode={target.mode}>
    <BotSettings key={generation + ":" + (target.mode === "edit" ? target.id : "create")} target={target} onClose={onClose} pane onChat={onChat} {...events} />
  </div>;
}

function BotSettings({ target, onClose, onChanged, onOpenChat, onSkills, pane = false, onChat }: { target: BotSettingsTarget; onClose: () => void; pane?: boolean; onChat?: (bot: NativeBotView) => void } & BotSettingsEvents) {
  const editing = target.mode === "edit";
  const desktop = useMobileApp() === null && pane;
  const [profile, setProfile] = useState<ProfileDraft>();
  const [saving, setSaving] = useState(false);
  const leave = useLeaveBot();
  const bot = useNativeBots((state) => (target.mode === "edit" ? state.items.find((item) => item.id === target.id) : undefined));
  const loaded = useNativeBots((state) => state.engines !== null);
  const [picked, setPicked] = useState<NativeBotEngine>(EMPTY.engine);
  const engine = bot?.engine ?? picked;
  // 있는 봇은 봇이 있는 PC, 새 봇은 고른 PC에서 돈다.
  const [place, setPlace] = useState<Away>();
  const away: Away | undefined = editing ? bot?.peer : place;
  const pc = away?.id;
  const broken = useNativeBots((state) => bot?.peer ? !bot.peer.ready : enginesOn(state, pc)?.find((item) => item.engine === engine)?.ok === false);
  const wanted = target.mode === "edit" ? target.tab : undefined;
  const [tab, setTab] = useState<BotTab>(wanted ?? "settings");
  function pick(tabId: BotTab) {
    if (tabId !== tab) leave(() => { setProfile(undefined); setTab(tabId); });
  }
  // 다른 화면이 같은 봇의 다른 탭을 열라고 하면 따른다.
  useEffect(() => { if (wanted) { setProfile(undefined); setTab(wanted); } }, [wanted]);
  useEffect(() => { if (!pane) void useNativeBots.getState().refresh(); }, [pane]);
  // 새 봇을 만들 때는 에이전트를 바꿔 볼 수 있으니 모두 읽어 둔다.
  const known = bot?.engine;
  useEffect(() => { for (const item of editing ? (known ? [known] : []) : NATIVE_BOT_ENGINES) void useNativeBots.getState().loadModels(item, pc); }, [editing, known, pc]);

  const title = editing ? bot?.name ?? "봇 설정" : "새 Relay 봇";
  return <>
    <div className="planner-dialog-head botset-head">
      {desktop && tab === "settings" && (bot || !editing) ?
        <ProfileEditor bot={bot} engine={engine} name={title} value={profile} onChange={setProfile} size={60} disabled={saving} /> :
        bot ? <BotProfile id={bot.id} engine={engine} size={desktop ? 60 : 28} /> : null}
      <div className="botset-identity">
      {pane ? <h2 className="botset-title" data-tooltip={title}>{title}</h2> : <Dialog.Title className="botset-title">{title}</Dialog.Title>}
      <div className="botset-byline">
        {!desktop && <img src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine])} alt={NATIVE_BOT_ENGINE_LABELS[engine]} width={14} height={14} />}
        {NATIVE_BOT_ENGINE_LABELS[engine]}{away && ` · ${away.name}`}
        {bot && (bot.running > 0 ? <span className="botset-running"><i aria-hidden="true" />답하는 중</span> :
          <span className="botset-off">{!bot.enabled ? "꺼짐" : broken ? "사용 불가" : "대기 중"}</span>)}
      </div></div>
      {pane ? bot && onChat && <Button type="button" variant="outline" size={desktop ? "icon-sm" : "icon-xs"} className="botset-chat" aria-label="채팅" disabled={!bot.enabled || broken} title={!bot.enabled ? "꺼진 봇입니다" : broken ? "에이전트를 사용할 수 없습니다" : "채팅"} onClick={() => onChat(bot)}><MessagesSquare aria-hidden="true" /></Button>
        : <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>}
    </div>
    {editing && <div className={desktop ? "planner-segment bots-tabs" : "botset-tabs"} role="tablist" aria-label="봇 설정" onKeyDown={(event) => {
      const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const index = tabs.indexOf(event.target as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
      if (next >= 0) { event.preventDefault(); tabs[next]?.focus(); tabs[next]?.click(); }
    }}>
      {([["settings", "설정", SlidersHorizontal], ["soul", "성격", Sparkles], ["memory", "기억", Brain], ["skills", "도구", Puzzle], ["materials", "자료", EyeOff], ["connectors", "계정", Plug], ["schedules", "예약", CalendarClock]] as const).map(([id, label, Icon]) =>
        <button key={id} type="button" role="tab" id={`botset-tab-${id}`} aria-selected={tab === id} aria-controls={`botset-panel-${id}`} tabIndex={tab === id ? 0 : -1}
          onClick={() => pick(id)}><Icon aria-hidden="true" />{label}</button>)}
    </div>}
    <EngineNotice engine={engine} pc={pc} compact={desktop && editing && tab === "settings"} />
    {editing && !bot ? <div className="botset-body"><p className="botset-empty">{!loaded ? "불러오는 중…" : "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다."}</p></div>
      : bot?.peer && (tab === "skills" || tab === "connectors") ? <div className="botset-body"><p className="botset-empty">{bot.peer.name}에서 사용하는 {tab === "skills" ? "도구는" : "계정은"} 해당 PC의 Bots에서 관리하세요.</p></div>
      : tab === "settings" ? <SettingsPanel bot={bot} engine={engine} onEngine={setPicked} away={away} onPlace={setPlace} onClose={onClose} onChanged={onChanged} pane={pane} desktop={desktop} profile={profile} setProfile={setProfile} saving={saving} setSaving={setSaving} pick={pick} />
      : tab === "soul" ? <SoulPanel bot={bot!} /> : tab === "memory" ? <MemoryPanel bot={bot!} /> : tab === "skills" ? <BotTools bot={bot!} manage={onSkills} legacy={<SkillsPanel bot={bot!} onManage={onSkills} />} />
      : tab === "materials" ? <MaterialsPanel bot={bot!} />
      : tab === "connectors" ? <ConnectorsPanel bot={bot!} />
      : <SchedulePanel bot={bot!} onOpenChat={onOpenChat} />}
  </>;
}

/** 에이전트 CLI의 상태와 한도. 쓸 수 없거나 API 요금으로 나가면 먼저 알린다. 다른 PC(pc)는 CLI 상태만 안다. */
function EngineNotice({ engine, pc, compact }: { engine: NativeBotEngine; pc?: string; compact: boolean }) {
  const cli = useNativeBots((state) => enginesOn(state, pc)?.find((item) => item.engine === engine));
  const rate = useNativeBots((state) => state.rate);
  const apiKeySource = useNativeBots((state) => state.apiKeySource);
  if (!cli) return null;
  if (!cli.ok) return <div className="botset-notice" data-tone="warn" role="status"><AlertTriangle aria-hidden="true" />
    <span><b>{NATIVE_BOT_ENGINE_OBJECTS[engine]} 쓸 수 없습니다.</b> {cli.reason ?? "설치했는지 확인해 주세요."}</span></div>;
  // 한도와 로그인 종류는 Claude Code만 알려 준다.
  if (pc || engine !== "claude") return null;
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
    {((!compact && usage.windows.length > 0) || drift) && <div className="botset-usage" role="group" aria-label="Claude 사용량">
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

/** 봇은 Relay가 켜져 있어야 일한다. 앱에서 열었으면 PC를 켤 때 함께 켜지게 할 수 있다(모든 봇에 같이 적용되고 저장을 누르지 않아도 된다). 브라우저에서는 켜고 끌 수 없으므로 보이지 않는다. */
function StartupCard() {
  const on = useStartup();
  if (on === null) return null;
  const label = "PC를 켤 때 Relay 켜기";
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
      {items.map((item) => <li key={item}><Icon aria-hidden="true" /><code data-tooltip={item}>{item}</code>
        <button type="button" className="chat-icon-button" aria-label={`${item} 빼기`} data-tooltip="빼기" onClick={() => onChange(items.filter((entry) => entry !== item))}><X aria-hidden="true" /></button></li>)}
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
function FolderList({ id, items, away, onChange }: { id: string; items: string[]; away?: Away; onChange: (items: string[]) => void }) {
  const [picking, setPicking] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const full = items.length >= MAX_NATIVE_BOT_PATHS;
  return <div className="botset-lines">
    {items.length > 0 && <ul className="botset-line-list" aria-label="프로젝트 폴더">
      {items.map((item) => <li key={item} className="botset-folder" data-tooltip={item}><Folder aria-hidden="true" /><span><strong>{item.split(/[\\/]/).filter(Boolean).at(-1) ?? item}</strong><small>{item}</small></span>
        <button type="button" className="chat-icon-button" aria-label={`${item} 빼기`} data-tooltip="빼기" onClick={() => onChange(items.filter((entry) => entry !== item))}><X aria-hidden="true" /></button></li>)}
    </ul>}
    <div className="botset-line-add">
      <Button ref={buttonRef} id={id} type="button" variant="outline" size="sm" disabled={full} onClick={() => setPicking(true)}><FolderOpen aria-hidden="true" />{items.length ? "폴더 더 고르기" : "폴더 고르기"}</Button>
      {full && <span className="botset-line-empty">{MAX_NATIVE_BOT_PATHS}개까지 고를 수 있습니다.</span>}
    </div>
    <FolderPickerDialog key={away?.id} open={picking} title={away ? `${away.name}의 프로젝트 폴더 고르기` : "프로젝트 폴더 고르기"} pc={away} taken={items} onPick={(path) => onChange([...items, path])} onClose={() => setPicking(false)} onCloseFocus={() => buttonRef.current?.focus()} />
  </div>;
}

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

/** 새 봇을 만들 PC. 함께 쓰는 PC가 연결돼 있을 때만 보인다. 봇의 기억과 폴더가 그 PC에 있으므로 만든 뒤에는 옮기지 못한다. */
function PlaceCard({ value, onChange }: { value?: Away; onChange: (place?: Away) => void }) {
  const pcs = useNativeBots((state) => state.pcs);
  const here = useNativeBots((state) => state.pcName);
  if (!pcs.length && !value) return null;
  const lost = value && !pcs.some((item) => item.id === value.id);
  return <section className="botset-card">
    <Row label="실행 PC" hint="봇이 일할 PC입니다. 만든 뒤에는 바꿀 수 없습니다" htmlFor="botset-pc">
      <BotSelect id="botset-pc" value={value?.id ?? ""} onChange={(id) => { const next = pcs.find((item) => item.id === id); onChange(next && { id: next.id, name: next.name }); }} options={[
        { value: "", label: browserMode ? here ?? "지금 보는 PC" : here ? `${here} (이 PC)` : "이 PC" },
        ...pcs.map((item) => ({ value: item.id, label: item.name })),
        ...(lost ? [{ value: value.id, label: `${value.name} · 연결 끊김`, disabled: true }] : []),
      ]} />
    </Row>
  </section>;
}

/** 봇을 돌릴 에이전트. 고른 에이전트의 모델과 추론 강도를 그 아래에 이어 고른다(children). 상태는 봇이 도는 PC(pc)의 것이다. */
function EngineCards({ value, pc, onChange, children }: { value: NativeBotEngine; pc?: string; onChange: (engine: NativeBotEngine) => void; children: ReactNode }) {
  const engines = useNativeBots((state) => enginesOn(state, pc));
  return <section className="botset-card" aria-labelledby="botset-engine-label">
    <div className="botset-section-head"><h3 id="botset-engine-label">에이전트</h3></div>
    <div className="botset-engines" role="radiogroup" aria-labelledby="botset-engine-label">
      {NATIVE_BOT_ENGINES.map((engine) => {
        const status = engines?.find((item) => item.engine === engine);
        const missing = status?.ok === false;
        return <button key={engine} type="button" role="radio" aria-checked={value === engine} disabled={missing} data-tooltip={missing ? status.reason : NATIVE_BOT_ENGINE_LABELS[engine]} onClick={() => onChange(engine)}>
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
function ModelFields({ engine, pc, model, effort, onChange }: { engine: NativeBotEngine; pc?: string; model: string; effort: NativeBotEffort | ""; onChange: (patch: { model?: string; effort?: NativeBotEffort | "" }) => void }) {
  const listed = useNativeBots((state) => state.models[modelsKey(engine, pc)]);
  const loading = !listed;
  const [typing, setTyping] = useState(false);
  useEffect(() => setTyping(false), [engine, pc]);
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
            {models.length > 0 && <button type="button" className="chat-icon-button" aria-label="목록에서 고르기" data-tooltip="목록에서 고르기" onClick={() => { setTyping(false); if (model && !known) pick(""); }}><X aria-hidden="true" /></button>}</span>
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
  return <Collapsible className="botset-card botset-mcp">
    <CollapsibleTrigger><ChevronRight aria-hidden="true" /><strong>MCP 서버</strong><span>{servers.length ? servers.join(", ") : value.trim() ? "형식을 확인해 주세요" : level === "full" ? "Claude Code 설정 사용" : "없음"}</span></CollapsibleTrigger>
    <CollapsibleContent>
      <p>토큰 같은 비밀값은 환경 변수로 두고 <code>{"${DOCS_TOKEN}"}</code>처럼 적으세요.{level === "read" && " 읽기 권한에서는 붙이지 않습니다."}</p>
      <Textarea className="botset-text" value={value} spellCheck={false} aria-label="MCP 서버 설정(JSON)" placeholder={MCP_EXAMPLE} onChange={(event) => onChange(event.target.value)} />
    </CollapsibleContent>
  </Collapsible>;
}

function SettingsPanel({ bot, engine: initialEngine, onEngine, away, onPlace, onClose, onChanged, pane, desktop, profile, setProfile, saving, setSaving, pick }: {
  desktop: boolean; profile?: ProfileDraft; setProfile(value?: ProfileDraft): void; saving: boolean; setSaving(value: boolean): void; pick(tab: BotTab): void;
  away?: Away; onPlace: (place?: Away) => void;
  bot?: NativeBotView; engine: NativeBotEngine; onEngine: (engine: NativeBotEngine) => void; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void; pane: boolean }) {
  const initial = useMemo(() => (bot ? draftOf(bot) : EMPTY), [bot]);
  const [draft, setDraft] = useState<Draft>(initial);
  const engine = bot ? draft.engine : initialEngine;
  const [base, setBase] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [purge, setPurge] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const dirty = !same(draft, base) || !!profile;
  const conflict = dirty && (!same(initial, base) || (profile && (bot?.profile ?? null) !== profile.base));
  useBotDraft(dirty, saving);
  // 사용자가 고친 값은 8초 간격의 목록 갱신에서 덮지 않는다.
  useEffect(() => {
    if (!dirty && initial !== base) { setBase(initial); setDraft(initial); }
  }, [initial, base, dirty]);
  function reset() { setProfile(undefined); setProblem(null); setBase(initial); setDraft(initial); setSaved(false); }
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(false), 1800); return () => window.clearTimeout(timer); }, [saved]);

  const set = (patch: Partial<Draft>) => { setDraft((current) => ({ ...current, ...patch })); setProblem(null); };

  const pc = away?.id;
  const status = useNativeBots((state) => enginesOn(state, pc)?.find((item) => item.engine === engine));
  const firstUsable = useNativeBots((state) => enginesOn(state, pc)?.find((item) => item.ok)?.engine);
  // 고른 PC의 연결이 끊기면 만들지 않는다. 이 PC에 대신 만들지도 않는다.
  const lost = useNativeBots((state) => Boolean(!bot && pc && !state.pcs.some((item) => item.id === pc)));
  const ready = draft.name.trim().length > 0 && !saving && !conflict && (bot ? dirty : !lost && status?.ok !== false);
  const features = NATIVE_BOT_ENGINE_FEATURES[engine];
  const note = nativeBotEngineNote(engine, draft.level);
  // 모델과 추론 강도는 에이전트마다 다르다. 에이전트를 바꾸면 기본값으로 돌린다.
  const pickEngine = async (next: NativeBotEngine) => {
    if (next === engine) return;
    if (bot && !await reviewSwitch(bot,engine,next,"봇 기본 설정")) return;
    void useNativeBots.getState().loadModels(next, pc);
    onEngine(next);
    set({ engine: next, model: "", effort: "", ...(NATIVE_BOT_ENGINE_FEATURES[next].ask ? {} : { ask: false }), ...(bot ? { allowedTools: [] } : {}) });
  };
  // 모델과 폴더는 PC마다 다르다. PC를 바꾸면 비우고 그 PC의 것으로 다시 고른다.
  const pickPlace = (next?: Away) => {
    if (next?.id === pc) return;
    onPlace(next);
    set({ model: "", effort: "", projectPaths: [] });
  };
  // 처음 고른 에이전트를 그 PC에서 쓸 수 없으면 쓸 수 있는 것으로 시작한다.
  useEffect(() => { if (!bot && status?.ok === false && firstUsable) pickEngine(firstUsable); });

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!ready) return;
    setSaving(true); setProblem(null);
    try {
      if (bot) {
        // 프로필 필드가 없는 옛 PC에는 기존 설정 형식만 보낸다.
        const patch = same(draft, initial) ? {} : { ...inputOf(draft), ...(engine !== bot.engine ? { switchEngine: engine } : {}), expectedUpdatedAt: bot.profile === undefined ? undefined : bot.updatedAt };
        const stored = await useNativeBots.getState().update(bot.id, { ...patch, profile });
        const next = draftOf(stored);
        setBase(next); setDraft(next); setProfile(undefined); setSaved(true);
      } else {
        const created = await useNativeBots.getState().create({ ...inputOf(draft), engine, profile }, pc);
        if (created.profileError) say(created.profileError);
        onChanged?.(created, "created"); onClose();
      }
    } catch (error) { setProblem(errorText(error)); } finally { setSaving(false); }
  }
  async function remove() {
    if (!bot) return;
    try { await useNativeBots.getState().remove(bot.id, purge); onChanged?.(bot, "removed"); onClose(); } catch (error) { setProblem(errorText(error)); }
  }

  const models = <ModelFields engine={engine} pc={pc} model={draft.model} effort={draft.effort} onChange={set} />;

  return <form className="botset-body" id="botset-panel-settings" role={bot ? "tabpanel" : undefined} aria-labelledby={bot ? "botset-tab-settings" : undefined} onSubmit={(event) => void submit(event)}>
    <div className="botset-scroll botset-config" inert={saving}>
    <div className="botset-fields">
    {!bot && <PlaceCard value={away} onChange={pickPlace} />}
    <EngineCards value={engine} pc={pc} onChange={pickEngine}>{models}</EngineCards>
    <section className="botset-card botset-basic">
      {desktop && <div className="botset-section-head"><h3>기본 정보</h3>
        {bot && <span className="bots-switch">{draft.enabled ? "사용 중" : "꺼짐"}<label className="planner-switch"><input type="checkbox" role="switch" checked={draft.enabled} aria-label="봇 켜기" onChange={(event) => set({ enabled: event.target.checked })} /><span aria-hidden="true" /></label></span>}
      </div>}
      {!desktop && <ProfileEditor bot={bot} name={draft.name || "새 봇"} engine={engine} value={profile} onChange={setProfile} size={60} disabled={saving} />}
      <Row label="이름" htmlFor="botset-name">
        <Input id="botset-name" value={draft.name} maxLength={MAX_NATIVE_BOT_NAME} placeholder="예: 코드 조수" autoFocus={!bot} autoComplete="off" required onChange={(event) => set({ name: event.target.value })} />
      </Row>
      <Row label="맡은 일" htmlFor="botset-description">
        <Input id="botset-description" value={draft.description} maxLength={MAX_NATIVE_BOT_DESCRIPTION} placeholder="예: Relay 저장소의 코드를 읽고 고친다" autoComplete="off" onChange={(event) => set({ description: event.target.value })} />
      </Row>
      {bot && !desktop && <Row label="켜기">
        <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.enabled} aria-label="봇 켜기" onChange={(event) => set({ enabled: event.target.checked })} /><span aria-hidden="true" /></label>
      </Row>}

    </section>

    <section className="botset-card" aria-labelledby="botset-level-label">
      <div className="botset-section-head"><h3 id="botset-level-label">권한</h3></div>
      <div className="botset-levels" role="radiogroup" aria-labelledby="botset-level-label">
        {NATIVE_BOT_LEVELS.map((level) => {
          const Icon = LEVEL_ICONS[level];
          return <button key={level} type="button" role="radio" aria-checked={draft.level === level} data-level={level} data-tooltip={NATIVE_BOT_LEVEL_HINTS[level]} onClick={() => set({ level })}>
            <Icon aria-hidden="true" /><strong>{NATIVE_BOT_LEVEL_LABELS[level]}</strong><span>{LEVEL_SHORT[level]}</span>
          </button>;
        })}
      </div>
      {desktop && <p className="botset-level-hint">{LEVEL_SHORT[draft.level]}</p>}
      {draft.level === "full" && <p className="botset-level-hint"><AlertTriangle aria-hidden="true" />{away?.name ?? "이 PC"}에서 내가 할 수 있는 일을 모두 할 수 있습니다. 믿고 맡길 일에만 쓰세요.</p>}
      {note && <p className="botset-engine-note"><Info aria-hidden="true" />{note}</p>}
      {draft.level !== "full" && nativeBotCanAsk(engine, draft.level) && <Row label="화면에서 허락받기" hint={engine === "codex" ? "샌드박스 밖에서 실행하려는 명령만 한 번씩 묻습니다" : undefined}>
        <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.ask} aria-label="화면에서 허락받기" onChange={(event) => set({ ask: event.target.checked })} /><span aria-hidden="true" /></label>
      </Row>}
      <Row label="프로젝트 폴더">
        <FolderList id="botset-folders" items={draft.projectPaths} away={away} onChange={(projectPaths) => set({ projectPaths })} />
      </Row>
      {draft.level === "work" && features.rules && <Row label="허락한 명령" hint="curl·powershell을 허락하면 「전체 액세스」와 같습니다" htmlFor="botset-tools">
        <LineList id="botset-tools" items={draft.allowedTools} onChange={(allowedTools) => set({ allowedTools })} placeholder="Bash(git status *)" addLabel="허락한 명령" max={MAX_NATIVE_BOT_TOOLS} icon={SquareTerminal}
          check={(value) => (TOOL_RULE.test(value) ? null : "Bash(git status *) 꼴로 적어 주세요.")} />
      </Row>}
    </section>

    {features.mcp && <McpCard value={draft.mcp} level={draft.level} onChange={(mcp) => set({ mcp })} />}

    {bot && <PlacementCard bot={bot} />}

    {!away && <StartupCard />}
    {bot && <p className="botset-home" data-tooltip={bot.home}><FolderOpen aria-hidden="true" /><span>집 폴더</span><code>{bot.home}</code></p>}
    </div>
    {bot && !bot.peer && desktop && <BotAgentSummary bot={bot} pick={pick} />}
    </div>
    {conflict && <div role="alert" className="botset-notice">다른 화면에서 설정이 바뀌었습니다. <button type="button" onClick={reset}>변경을 버리고 최신 설정 불러오기</button></div>}
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    <div className="botset-foot">
      {bot && <Button type="button" ref={deleteRef} disabled={saving} variant="ghost" size="sm" className="planner-danger" onClick={() => { setPurge(false); setRemoving(true); }}><Trash2 aria-hidden="true" />봇 지우기</Button>}
      <span className="planner-dialog-spacer" />
      {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다</span>}
      {desktop && bot && <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={reset}>취소</Button>}
      {!(pane && bot) && <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onClose}>{bot ? "닫기" : "취소"}</Button>}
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
