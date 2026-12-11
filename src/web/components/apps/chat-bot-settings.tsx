import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { AlertTriangle, Brain, Check, ChevronDown, Eye, FileText, FolderOpen, Hammer, Plus, Save, SlidersHorizontal, Sparkles, SquareTerminal, Trash2, X, Zap, type LucideIcon } from "lucide-react";
import {
  MAX_NATIVE_BOT_DESCRIPTION, MAX_NATIVE_BOT_NAME, MAX_NATIVE_BOT_PATHS, MAX_NATIVE_BOT_TOOLS, NATIVE_BOT_EFFORTS, NATIVE_BOT_LEVEL_HINTS, NATIVE_BOT_LEVEL_LABELS, NATIVE_BOT_LEVELS,
  relativeTime, type NativeBotEffort, type NativeBotLevel,
} from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { providerIcon } from "../../lib/planner";
import { errorText, percent, rateUsage, useNativeBots, type NativeBotInput, type NativeBotMemoryFile, type NativeBotView } from "../../lib/native-bots";
import { setStartup, useStartup } from "../../lib/startup";

/** 무엇을 여는지: 새 봇을 만들거나, 있는 봇을 고친다(tab은 처음 보일 탭). */
export type BotSettingsTarget = { mode: "create" } | { mode: "edit"; id: string; tab?: BotTab };
type BotTab = "settings" | "soul" | "memory";

type Draft = { name: string; description: string; level: NativeBotLevel; model: string; effort: NativeBotEffort | ""; projectPaths: string[]; allowedTools: string[]; budget: string; enabled: boolean };
const EMPTY: Draft = { name: "", description: "", level: "work", model: "", effort: "", projectPaths: [], allowedTools: [], budget: "", enabled: true };
const draftOf = (bot: NativeBotView): Draft => ({
  name: bot.name, description: bot.description, level: bot.level, model: bot.model ?? "", effort: bot.effort ?? "", projectPaths: bot.projectPaths, allowedTools: bot.allowedTools,
  budget: bot.budgetUsd === null ? "" : String(bot.budgetUsd), enabled: bot.enabled,
});
const inputOf = (draft: Draft): NativeBotInput => ({
  name: draft.name.trim(), description: draft.description.trim(), level: draft.level, model: draft.model.trim() || null, effort: draft.effort || null,
  projectPaths: draft.projectPaths, allowedTools: draft.allowedTools, budgetUsd: draft.budget.trim() ? Number(draft.budget) : null, enabled: draft.enabled,
});
const same = (a: Draft, b: Draft) => JSON.stringify(inputOf(a)) === JSON.stringify(inputOf(b));

const LEVEL_ICONS: Record<NativeBotLevel, LucideIcon> = { read: Eye, work: Hammer, full: Zap };
const LEVEL_SHORT: Record<NativeBotLevel, string> = {
  read: "읽고 찾기만 합니다",
  work: "허락한 폴더에서 고치고 실행합니다",
  full: "묻지 않고 모든 도구를 씁니다",
};

const ABSOLUTE = /^(\/|[A-Za-z]:[\\/])/;
const TOOL_RULE = /^[A-Za-z][A-Za-z0-9_]*(\([^()"'`]+\))?$/;

/** Relay 봇 만들기·설정 창. 설정(이름·권한·폴더·명령), 성격(SOUL.md), 기억을 한 창에서 다룬다. */
export function BotSettingsDialog({ target, onClose, onChanged }: { target: BotSettingsTarget | null; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void }) {
  return <Dialog.Root open={Boolean(target)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="planner-dialog botset material-menu" aria-describedby={undefined} onOpenAutoFocus={(event) => { if (target?.mode === "edit") event.preventDefault(); }}>
        {target && <BotSettings key={target.mode === "edit" ? target.id : "create"} target={target} onClose={onClose} onChanged={onChanged} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function BotSettings({ target, onClose, onChanged }: { target: BotSettingsTarget; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void }) {
  const editing = target.mode === "edit";
  const bot = useNativeBots((state) => (target.mode === "edit" ? state.items.find((item) => item.id === target.id) : undefined));
  const cli = useNativeBots((state) => state.cli);
  const [tab, setTab] = useState<BotTab>(target.mode === "edit" ? target.tab ?? "settings" : "settings");
  useEffect(() => { void useNativeBots.getState().refresh(); }, []);

  const title = editing ? bot?.name ?? "봇 설정" : "새 Relay 봇";
  return <>
    <div className="planner-dialog-head botset-head">
      <img className="chat-mark" src={providerIcon("anthropic")} alt="" width={22} height={22} draggable={false} />
      <div className="botset-heading">
        <Dialog.Title className="botset-title">{title}</Dialog.Title>
        <p className="botset-subtitle">{editing ? "Relay 봇 · Claude Code" : "Relay가 Claude Code를 직접 띄우는 봇입니다. 다른 앱을 켜 둘 필요가 없습니다."}</p>
      </div>
      {bot && bot.running > 0 && <span className="botset-running"><i aria-hidden="true" />답하는 중</span>}
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    {editing && <div className="botset-tabs" role="tablist" aria-label="봇 설정">
      {([["settings", "설정", SlidersHorizontal], ["soul", "성격", Sparkles], ["memory", "기억", Brain]] as const).map(([id, label, Icon]) =>
        <button key={id} type="button" role="tab" id={`botset-tab-${id}`} aria-selected={tab === id} aria-controls={`botset-panel-${id}`} tabIndex={tab === id ? 0 : -1}
          onClick={() => setTab(id)}><Icon aria-hidden="true" />{label}</button>)}
    </div>}
    <EngineNotice />
    {editing && !bot ? <div className="botset-body"><p className="botset-empty">{cli === null ? "불러오는 중…" : "이 봇을 찾을 수 없습니다. 지워졌을 수 있습니다."}</p></div>
      : tab === "settings" ? <SettingsPanel bot={bot} onClose={onClose} onChanged={onChanged} />
      : tab === "soul" ? <SoulPanel bot={bot!} /> : <MemoryPanel bot={bot!} />}
  </>;
}

/** 에이전트 CLI의 상태와 한도. 쓸 수 없거나 API 요금으로 나가면 먼저 알린다. */
function EngineNotice() {
  const cli = useNativeBots((state) => state.cli);
  const rate = useNativeBots((state) => state.rate);
  const apiKeySource = useNativeBots((state) => state.apiKeySource);
  if (!cli) return null;
  if (!cli.ok) return <div className="botset-notice" data-tone="warn" role="status"><AlertTriangle aria-hidden="true" />
    <span><b>Claude Code를 쓸 수 없습니다.</b> {cli.reason ?? "터미널에서 claude --version을 확인해 주세요."}</span></div>;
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

function Row({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return <div className="botset-row">
    <div className="botset-row-label">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}{hint && <small>{hint}</small>}</div>
    <div className="botset-row-field">{children}</div>
  </div>;
}

/** 봇은 Relay가 켜져 있어야 일한다. 앱에서 열었으면 PC를 켤 때 함께 켜지게 할 수 있다(모든 봇에 같이 적용되고 저장을 누르지 않아도 된다). */
function StartupCard() {
  const on = useStartup();
  return <section className="botset-card">
    <Row label="PC를 켤 때 Relay 켜기" hint="봇은 Relay가 켜져 있을 때만 일합니다. 모든 봇에 함께 적용됩니다">
      {on === null ? <p className="botset-startup-note">Relay Windows 앱에서 이 화면을 열면 켜고 끌 수 있습니다.</p>
        : <label className="planner-switch"><input type="checkbox" role="switch" checked={on} aria-label="PC를 켤 때 Relay 켜기" onChange={(event) => setStartup(event.target.checked)} /><span aria-hidden="true" /></label>}
    </Row>
  </section>;
}

/** 줄을 더하고 빼는 목록(프로젝트 폴더, 허락한 명령). */
function LineList({ id, items, onChange, placeholder, addLabel, max, check, icon: Icon, empty }: {
  id: string; items: string[]; onChange: (items: string[]) => void; placeholder: string; addLabel: string; max: number; check: (value: string) => string | null; icon: LucideIcon; empty: string;
}) {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  function add() {
    const next = value.trim().replace(/[\\/]+$/, (tail) => (id === "botset-folders" ? "" : tail));
    if (!next) return;
    const reason = check(next);
    if (reason) { setProblem(reason); return; }
    if (items.length >= max) { setProblem(`${max}개까지 넣을 수 있습니다.`); return; }
    if (!items.includes(next)) onChange([...items, next]);
    setValue(""); setProblem(null);
  }
  return <div className="botset-lines">
    {items.length ? <ul className="botset-line-list" aria-label={addLabel}>
      {items.map((item) => <li key={item}><Icon aria-hidden="true" /><code title={item}>{item}</code>
        <button type="button" className="chat-icon-button" aria-label={`${item} 빼기`} title="빼기" onClick={() => onChange(items.filter((entry) => entry !== item))}><X aria-hidden="true" /></button></li>)}
    </ul> : <p className="botset-line-empty">{empty}</p>}
    <div className="botset-line-add">
      <Input id={id} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" aria-invalid={problem ? true : undefined}
        onChange={(event) => { setValue(event.target.value); setProblem(null); }}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <Button type="button" variant="outline" size="sm" onClick={add} disabled={!value.trim()}><Plus aria-hidden="true" />추가</Button>
    </div>
    {problem && <p className="botset-problem" role="alert">{problem}</p>}
  </div>;
}

function SettingsPanel({ bot, onClose, onChanged }: { bot?: NativeBotView; onClose: () => void; onChanged?: (bot: NativeBotView, what: "created" | "removed") => void }) {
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
  const budgetBad = Boolean(draft.budget.trim()) && !(Number(draft.budget) > 0);
  const ready = draft.name.trim().length > 0 && !budgetBad && !saving && (bot ? dirty : true);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!ready) return;
    setSaving(true); setProblem(null);
    try {
      if (bot) { await useNativeBots.getState().update(bot.id, inputOf(draft)); setSaved(true); }
      else { const created = await useNativeBots.getState().create(inputOf(draft)); onChanged?.(created, "created"); onClose(); }
    } catch (error) { setProblem(errorText(error)); } finally { setSaving(false); }
  }
  async function remove() {
    if (!bot) return;
    try { await useNativeBots.getState().remove(bot.id, purge); onChanged?.(bot, "removed"); onClose(); } catch (error) { setProblem(errorText(error)); }
  }

  return <form className="botset-body" id="botset-panel-settings" role={bot ? "tabpanel" : undefined} aria-labelledby={bot ? "botset-tab-settings" : undefined} onSubmit={(event) => void submit(event)}>
    <div className="botset-scroll">
    <section className="botset-card">
      <Row label="이름" htmlFor="botset-name">
        <Input id="botset-name" value={draft.name} maxLength={MAX_NATIVE_BOT_NAME} placeholder="예: 코드 조수" autoFocus={!bot} autoComplete="off" required onChange={(event) => set({ name: event.target.value })} />
      </Row>
      <Row label="맡은 일" hint="봇 목록과 봇의 지침에 보입니다" htmlFor="botset-description">
        <Input id="botset-description" value={draft.description} maxLength={MAX_NATIVE_BOT_DESCRIPTION} placeholder="예: Relay 저장소의 코드를 읽고 고친다" autoComplete="off" onChange={(event) => set({ description: event.target.value })} />
      </Row>
      {bot && <Row label="켜기" hint="끄면 새 말을 받지 않고, 답하던 것은 멈춥니다">
        <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.enabled} aria-label="봇 켜기" onChange={(event) => set({ enabled: event.target.checked })} /><span aria-hidden="true" /></label>
      </Row>}
    </section>

    <section className="botset-card" aria-labelledby="botset-level-label">
      <div className="botset-section-head"><h3 id="botset-level-label">권한</h3><span>화면에는 권한을 묻는 창이 없습니다. 봇은 여기서 허락한 만큼만 합니다.</span></div>
      <div className="botset-levels" role="radiogroup" aria-labelledby="botset-level-label">
        {NATIVE_BOT_LEVELS.map((level) => {
          const Icon = LEVEL_ICONS[level];
          return <button key={level} type="button" role="radio" aria-checked={draft.level === level} data-level={level} title={NATIVE_BOT_LEVEL_HINTS[level]} onClick={() => set({ level })}>
            <Icon aria-hidden="true" /><strong>{NATIVE_BOT_LEVEL_LABELS[level]}</strong><span>{LEVEL_SHORT[level]}</span>
          </button>;
        })}
      </div>
      <p className="botset-level-hint" data-level={draft.level}>{draft.level === "full" && <AlertTriangle aria-hidden="true" />}{NATIVE_BOT_LEVEL_HINTS[draft.level]}
        {draft.level === "full" && " 믿고 맡길 일에만 쓰세요."}</p>
      <Row label="프로젝트 폴더" hint={draft.level === "read" ? "봇이 읽을 수 있는 폴더" : "봇이 읽고 고칠 수 있는 폴더"} htmlFor="botset-folders">
        <LineList id="botset-folders" items={draft.projectPaths} onChange={(projectPaths) => set({ projectPaths })} placeholder="C:\work\my-project" addLabel="프로젝트 폴더" max={MAX_NATIVE_BOT_PATHS} icon={FolderOpen}
          empty="없음 — 봇은 자기 집 폴더만 씁니다" check={(value) => (ABSOLUTE.test(value) ? null : "절대 경로를 적어 주세요. 예: C:\\work\\my-project")} />
      </Row>
      {draft.level === "work" && <Row label="허락한 명령" hint="Relay 명령은 이미 허락돼 있습니다. curl·powershell처럼 무엇이든 하는 명령을 허락하면 「전부」와 같습니다" htmlFor="botset-tools">
        <LineList id="botset-tools" items={draft.allowedTools} onChange={(allowedTools) => set({ allowedTools })} placeholder="Bash(git status *)" addLabel="허락한 명령" max={MAX_NATIVE_BOT_TOOLS} icon={SquareTerminal}
          empty="없음 — 거부된 명령은 답 아래에서 바로 허락할 수 있습니다" check={(value) => (TOOL_RULE.test(value) ? null : "Bash(git status *) 꼴로 적어 주세요.")} />
      </Row>}
    </section>

    <section className="botset-card">
      <div className="botset-section-head"><h3>모델</h3><span>비워 두면 Claude Code의 기본값을 씁니다.</span></div>
      <div className="botset-grid">
        <label className="botset-field"><span>모델</span>
          <Input value={draft.model} placeholder="기본" maxLength={80} spellCheck={false} autoComplete="off" onChange={(event) => set({ model: event.target.value })} /></label>
        <label className="botset-field"><span>추론 강도</span>
          <span className="botset-selectbox"><select className="botset-select" value={draft.effort} onChange={(event) => set({ effort: event.target.value as Draft["effort"] })}>
            <option value="">기본</option>{NATIVE_BOT_EFFORTS.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
          </select><ChevronDown aria-hidden="true" /></span></label>
        <label className="botset-field"><span>한 번에 쓸 비용 한도</span>
          <span className="botset-money"><i aria-hidden="true">$</i>
            <Input value={draft.budget} placeholder="없음" inputMode="decimal" aria-invalid={budgetBad || undefined} onChange={(event) => set({ budget: event.target.value.replace(/[^0-9.]/g, "") })} /></span></label>
      </div>
    </section>

    <StartupCard />
    {bot && <p className="botset-home" title={bot.home}><FolderOpen aria-hidden="true" /><span>집 폴더</span><code>{bot.home}</code></p>}
    {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>

    <div className="botset-foot">
      {bot && <Button type="button" ref={deleteRef} variant="ghost" size="sm" className="planner-danger" onClick={() => { setPurge(false); setRemoving(true); }}><Trash2 aria-hidden="true" />봇 지우기</Button>}
      <span className="planner-dialog-spacer" />
      {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다. 다음 말부터 적용됩니다.</span>}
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
      <div className="botset-section-head"><h3>SOUL.md</h3><span>이 봇의 성격·말투·맡은 일·지킬 규칙을 적습니다. 다음 말부터 봇이 지침으로 읽습니다.</span></div>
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
    <section className="botset-card botset-memory">
      <div className="botset-section-head"><h3>기억</h3><span>봇이 다음 대화에서도 알아야 할 것을 스스로 적어 두는 곳입니다. 채팅이 달라도 같은 기억을 봅니다.</span></div>
      <div className="botset-memory-split">
        <div className="botset-memory-side">
          {files === null ? <p className="botset-line-empty">불러오는 중…</p> : files.length ? <ul className="botset-memory-list" aria-label="기억 파일">
            {files.map((file) => <li key={file.name}><button type="button" aria-current={file.name === name ? "true" : undefined} onClick={() => void open(file.name)}>
              <FileText aria-hidden="true" /><span className="botset-memory-name">{file.name}</span>
              <span className="botset-memory-meta">{sizeText(file.size)} · {relativeTime(new Date(file.updatedAt).toISOString())}</span>
            </button></li>)}
          </ul> : <p className="botset-line-empty">아직 기억이 없습니다. 봇에게 「기억해 둬」라고 말하면 여기에 적습니다.</p>}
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
          </> : <p className="botset-empty">{files?.length ? "왼쪽에서 기억을 고르세요." : "기억 파일을 만들거나 봇이 적기를 기다립니다."}</p>}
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
