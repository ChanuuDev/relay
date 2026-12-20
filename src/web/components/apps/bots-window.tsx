import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bot, Check, ChevronLeft, CircleUserRound, LayoutDashboard, Menu, Search, Plus, Puzzle, RefreshCw, Save, Trash2 } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_LEVEL_LABELS, nativeBotSkillName, relativeTime } from "@relay/core";
import { Window } from "../desktop/window";
import { AppAi } from "./app-ai";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { openApp } from "../../lib/app-intent";
import { useBotsApp } from "../../lib/bots-app";
import { browserMode } from "../../lib/browser-mode";
import { errorText, isConflict, useNativeBots, type NativeBotSkill, type NativeBotView } from "../../lib/native-bots";
import { BotProfile } from "./bot-profile";
import { BotDraftBoundary, useBotDraft, useLeaveBot } from "./bot-draft";
import { Heading, useMobileApp } from "../../mobile/slots";
import { BotSettingsPane } from "./chat-bot-settings";
import { useBotsActivity, type BotsActivity } from "./bots-activity";
import { Inventory } from "./inventory";
import { BotsHome, openBotChat } from "./bots-home";
import { sizeText } from "./chat-bot-self";

/* Bots: 봇의 원본을 관리한다. 왼쪽 목록을 유지하고 오른쪽에 전체 현황이나 선택한 봇의 설정을 표시한다.
   채팅의 봇 설정 창과 같은 구성 요소를 그리므로 어느 쪽에서 고쳐도 같은 봇이 바뀐다. */

const REFRESH_EVERY = 8_000;

export function BotsWindow() {
  const view = useBotsApp((s) => s.view);
  const bot = useNativeBots((s) => view.kind === "bot" ? s.items.find((b) => b.id === view.id) : undefined);
  const inventory = view.kind === "skills" && view.name === undefined;
  return <Window id="bots" bodyClassName="bots-body">
    {!inventory && <AppAi app="bots" context={bot && { label: "대상 봇 · " + bot.name, info: "설정 대상 봇 ID " + bot.id }} />}
    <BotsApp />
  </Window>;
}

function BotsApp() {
  const available = useNativeBots((state) => state.available);
  const items = useNativeBots((state) => state.items);
  const loaded = useNativeBots((state) => state.engines !== null);
  const view = useBotsApp((state) => state.view);
  const show = useBotsApp((state) => state.show);
  const mobile = useMobileApp() !== null;
  const activity = useBotsActivity(items, view.kind === "none", mobile);
  const [drawer, setDrawer] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const scroll = useRef(0);
  const listError = useNativeBots((state) => state.listError);
  useEffect(() => { setDrawer(false); }, [view]);
  useEffect(() => {
    if (!drawer) return;
    toggle.current?.closest(".bots-body")?.querySelector<HTMLInputElement>(".bots-search input")?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) { setDrawer(false); toggle.current?.focus(); }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [drawer]);

  // 봇이 답하는 중인지와 봇이 스스로 등록한 스킬이 뒤따라 보이게 가끔 다시 읽는다.
  useEffect(() => {
    const read = () => { if (document.visibilityState === "visible") { void useNativeBots.getState().refresh(); void useNativeBots.getState().loadSkills(); } };
    read();
    const timer = window.setInterval(read, REFRESH_EVERY);
    return () => window.clearInterval(timer);
  }, []);
  // 창을 닫았다 다시 열면 메인부터 보인다. 휴대폰은 뒤로 가기가 보던 자리로 돌아오므로 그대로 둔다.
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (!mobile) queueMicrotask(() => { if (!alive.current) show({ kind: "none" }); }); };
  }, [mobile, show]);
  // 지워진 봇을 보고 있었으면 메인으로 돌아간다.
  useEffect(() => { if (loaded && view.kind === "bot" && !items.some((bot) => bot.id === view.id)) show({ kind: "none" }, true); }, [loaded, items, view, show]);

  const retry = <button type="button" onClick={() => void useNativeBots.getState().refresh()}>다시 시도</button>;
  if (listError && (!loaded || available === false)) return <div className="chat-empty chat-unavailable" role="alert">
    <strong>{available === false ? listError : "봇 목록을 불러오지 못했어요."}</strong>{retry}
  </div>;
  if (available === false) return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
    <strong>이 화면에서는 봇을 관리할 수 없습니다</strong>
    <span>{browserMode ? "원격 Relay 서버가 봇 설정을 이어 주지 못하는 옛 버전입니다. 서버를 새 버전으로 올려 주세요."
      : <>봇은 봇이 있는 PC의 Relay가 맡습니다. 그 PC에서 Relay 앱이나 <code>relay web</code>으로 연 화면에서 써 주세요.</>}</span>
  </div>;

  const main = view.kind === "none" ? <section className="bots-main" aria-label="모든 봇"><BotsHome key={activity.generation} scroll={scroll} activity={activity} /></section> : <BotsMain />;
  const split = <SplitView name="bots" label="봇과 스킬" className="bots-layout" defaultWidth={252} minWidth={204} maxWidth={380} minMain={440} mobile={{ title: "봇" }}
    data-drawer={drawer ? "" : undefined} side={<BotsSidebar activity={activity} />} main={main} />;
  const warning = listError && <div className="botset-notice" role="alert">봇 목록을 갱신하지 못했어요. {retry}</div>;
  if (mobile) return <>{warning}{split}</>;
  return <BotDraftBoundary pane>
    <button ref={toggle} type="button" className="bots-drawer-toggle bots-row" aria-expanded={drawer} aria-controls="bots-side" onClick={() => setDrawer(!drawer)}><Menu aria-hidden="true" />봇 목록</button>
    {drawer && <button type="button" className="bots-scrim" aria-label="목록 닫기" onClick={() => { setDrawer(false); toggle.current?.focus(); }} />}
    {warning}
    {split}
  </BotDraftBoundary>;
}

const levelLine = (bot: NativeBotView) => [NATIVE_BOT_ENGINE_LABELS[bot.engine], NATIVE_BOT_LEVEL_LABELS[bot.level]].join(" · ");

/** 봇 사이를 오가는 왼쪽 목록과 스킬 보관함으로 가는 줄. */
function BotsSidebar({ activity }: { activity: BotsActivity }) {
  const items = useNativeBots((state) => state.items);
  const skills = useNativeBots((state) => state.skills);
  const loaded = useNativeBots((state) => state.engines !== null);
  const engines = useNativeBots((state) => state.engines);
  const view = useBotsApp((state) => state.view);
  const show = useBotsApp((state) => state.show);
  const mobile = useMobileApp() !== null;
  const [query, setQuery] = useState("");
  const filtered = items.filter((bot) => [bot.name, NATIVE_BOT_ENGINE_LABELS[bot.engine], bot.description].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const [refreshing, setRefreshing] = useState(false);
  const broken = useMemo(() => new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine)), [engines]);

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useNativeBots.getState().refresh(), useNativeBots.getState().loadSkills()]); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar bots-sidebar material-chrome" aria-label="봇과 스킬">
    {!mobile && <>
      <div className="notes-search bots-search">
        <InputGroup>
          <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
          <InputGroupInput type="search" aria-label="봇 검색" placeholder="봇 검색" value={query} onChange={(event) => setQuery(event.target.value)} />
        </InputGroup>
      </div>
      <button type="button" className="bots-row bots-all" aria-current={view.kind === "none" ? "true" : undefined} onClick={() => show({ kind: "none" })}><LayoutDashboard aria-hidden="true" />전체 현황</button>
    </>}
    <div className="chat-sidebar-head">
      {mobile ? <button type="button" className="bots-back" aria-current={view.kind === "none" ? "true" : undefined} data-tooltip="모든 봇이 보이는 메인으로" onClick={() => show({ kind: "none" })}><ChevronLeft aria-hidden="true" />모든 봇</button> : <span>내 봇{loaded && ` · ${items.length}`}</span>}
      <div className="chat-sidebar-tools">
        <button type="button" className="chat-icon-button" aria-label={mobile ? "봇 만들기" : "내 봇 추가"} data-tooltip="Relay 봇 만들기" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" /></button>
        {(mobile || view.kind !== "none") && <button type="button" className="chat-icon-button" aria-label="봇 목록 새로 고침" data-tooltip="새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>}
      </div>
    </div>
    {items.length > 0 ? <ul className="bots-list" aria-label="봇">
      {!filtered.length && <li className="bots-home-none">검색 결과가 없습니다.</li>}
      {filtered.map((bot) => <li key={bot.id}>
        <button type="button" className="bots-row" data-bot={bot.id} aria-current={view.kind === "bot" && view.id === bot.id ? "true" : undefined} data-off={bot.enabled ? undefined : ""}
          data-tooltip={[bot.name, bot.description].filter(Boolean).join(" · ")} onClick={() => show({ kind: "bot", id: bot.id })}>
          <BotProfile id={bot.id} engine={bot.engine} size={mobile ? 28 : 34} />
          <span className="bots-row-text"><strong>{bot.name}</strong><small>{mobile ? levelLine(bot) : NATIVE_BOT_ENGINE_LABELS[bot.engine]}{bot.peer && ` · ${bot.peer.name}`}</small></span>
          {activity.asking.has(bot.id) ? <span className="chat-dot" data-state="asking" role="img" aria-label="확인 필요" />
            : activity.writing.has(bot.id) || bot.running > 0 ? <span className="chat-dot" data-state="working" role="img" aria-label="답하는 중" />
            : !bot.enabled ? <span className="chat-bot-tag">꺼짐</span>
            : (bot.peer ? !bot.peer.ready : broken.has(bot.engine)) && <span className="chat-bot-tag" data-tone="warn">쓸 수 없음</span>}
        </button>
      </li>)}
    </ul> : !mobile && view.kind === "none" ? <div className="bots-empty-side" /> : <div className="chat-empty chat-empty-side bots-empty-side">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{loaded ? "아직 봇이 없습니다" : "봇을 찾는 중…"}</strong>
    </div>}
    {mobile && <div className="chat-sidebar-head bots-shelf-head"><span>보관함</span></div>}
    <ul className="bots-list bots-shelf" aria-label="보관함">
      <li><button type="button" className="bots-row" data-shelf="skills" aria-current={view.kind === "skills" ? "true" : undefined} onClick={() => show({ kind: "skills" })}>
        <span className="bots-row-icon" aria-hidden="true"><Puzzle /></span>
        <span className="bots-row-text"><strong>Inventory</strong>{mobile && <small>스킬 · MCP · CLI</small>}</span>
      </button></li>
      {!mobile && <li><button type="button" className="bots-row" onClick={() => void openApp("settings", { anchor: "agent-accounts" })}>
        <span className="bots-row-icon" aria-hidden="true"><CircleUserRound /></span>계정 관리</button></li>}
    </ul>
    {mobile && <div className="notes-footer chat-footer">
      <span>봇 {items.length}개 · 스킬 {skills?.length ?? 0}개</span>
      <span className="chat-footer-dot" data-state={loaded ? "ok" : "warn"} aria-hidden="true" />
    </div>}
  </aside>;
}

function BotsMain() {
  const view = useBotsApp((state) => state.view);
  const show = useBotsApp((state) => state.show);
  const items = useNativeBots((state) => state.items);
  const bot = view.kind === "bot" ? items.find((item) => item.id === view.id) : undefined;

  /** 만들기를 그만두거나 봇을 지웠으면 메인으로 돌아간다. */
  const leave = () => show({ kind: "none" }, true);
  const events = {
    onChanged: (changed: NativeBotView, what: "created" | "removed") => { if (what === "created") show({ kind: "bot", id: changed.id }, true); else leave(); },
    onOpenChat: (thread: string) => void openApp("chat", { thread }),
    onSkills: () => show({ kind: "skills" }),
  };

  if (view.kind === "skills" && view.name === undefined) return <section className="bots-main" aria-label="Inventory"><Heading title="Inventory" subtitle="Bots" /><Inventory windowId="bots" edit={name=>show({kind:"skills",name:name??""})} /></section>;
  if (view.kind === "skills") return <section className="bots-main" aria-label="스킬 보관함"><Heading title="스킬 보관함" subtitle="Bots" /><SkillLibrary picked={view.name} /></section>;
  if (view.kind === "create") return <section className="bots-main" aria-label="새 봇"><Heading title="새 Relay 봇" subtitle="Bots" />
    <BotSettingsPane target={{ mode: "create" }} {...events} onClose={() => { if (useBotsApp.getState().view.kind === "create") leave(); }} />
  </section>;
  if (view.kind === "bot") return <section className="bots-main" aria-label={bot ? `${bot.name} 설정` : "봇 설정"}>{bot && <Heading title={bot.name} subtitle="Bots" />}
    <BotSettingsPane target={{ mode: "edit", id: view.id, ...(view.tab ? { tab: view.tab } : {}) }} {...events} onChat={openBotChat} onClose={() => undefined} />
  </section>;
  return null;
}

const skillDraft = (name: string) => `---\nname: ${name}\ndescription: 언제 이 스킬을 쓰는지 한 문장으로 적습니다.\n---\n\n# ${name}\n\n봇이 따를 절차를 적습니다.\n`;
const lf = (text: string) => text.replace(/\r\n?/g, "\n");

/** 스킬 보관함: 스킬(SKILL.md)의 원본을 만들고 고치고 지운다. 어느 봇이 쓰는지는 봇의 「스킬」 탭에서 켜고 끈다. */
function SkillLibrary({ picked }: { picked?: string }) {
  const skills = useNativeBots((state) => state.skills);
  const bots = useNativeBots((state) => state.items);
  const [name, setName] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [stored, setStored] = useState({ text: "", version: "" });
  const [fresh, setFresh] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [removing, setRemoving] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);
  const api = useNativeBots.getState();
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(false), 1800); return () => window.clearTimeout(timer); }, [saved]);

  async function open(skill: string) {
    const turn = ++asked.current;
    setProblem(null); setConflict(false);
    try { const value = await api.readSkill(skill); if (turn !== asked.current) return; setName(skill); setText(value.text); setStored(value); }
    catch (error) { if (turn === asked.current) setProblem(errorText(error)); }
  }
  // 처음 열 때와 다른 화면이 고른 스킬이 있을 때 그 스킬을 연다. 고른 것이 없으면 첫 스킬이다.
  const first = skills?.[0]?.name;
  useEffect(() => {
    if (!skills) return;
    const want = picked && skills.some((skill) => skill.name === picked) ? picked : name && skills.some((skill) => skill.name === name) ? null : first;
    if (want) void open(want);
    else if (name && !skills.some((skill) => skill.name === name) && lf(text) === stored.text) { setName(null); setText(""); setStored({ text: "", version: "" }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, first, skills === null]);

  const current = skills?.find((skill) => skill.name === name);
  const users = current ? bots.filter((bot) => current.bots.includes(bot.id)) : [];
  const dirty = name !== null && lf(text) !== stored.text;
  useBotDraft(dirty, busy);
  const leave = useLeaveBot();

  async function save(force = false) {
    if (!name) return;
    setBusy(true); setProblem(null);
    try { const value = await api.saveSkill(name, lf(text), force ? undefined : stored.version || undefined); setText(value.text); setStored(value); setConflict(false); setSaved(true); }
    catch (error) { if (isConflict(error)) { setSaved(false); setConflict(true); } else setProblem(errorText(error)); }
    finally { setBusy(false); }
  }
  async function create() {
    const wanted = fresh.trim().toLowerCase();
    if (!wanted) return;
    let skill: string;
    try { skill = nativeBotSkillName(wanted); } catch (error) { setProblem(errorText(error)); return; }
    if (skills?.some((item) => item.name === skill)) { setFresh(""); void open(skill); return; }
    setBusy(true); setProblem(null);
    try { const value = await api.saveSkill(skill, skillDraft(skill), "new"); asked.current += 1; setName(skill); setText(value.text); setStored(value); setFresh(""); setConflict(false); }
    catch (error) { setProblem(isConflict(error) ? "그 사이 같은 이름의 스킬이 생겼습니다." : errorText(error)); void api.loadSkills(); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!name) return;
    try {
      await api.removeSkill(name);
      const left = useNativeBots.getState().skills ?? [];
      setName(null); setText(""); setStored({ text: "", version: "" });
      if (left[0]) void open(left[0].name);
    } catch (error) { setProblem(errorText(error)); }
  }

  return <div className="botset botset-pane bots-skills">
    <div className="planner-dialog-head botset-head">
      <span className="bots-row-icon" aria-hidden="true"><Puzzle /></span>
      <h2 className="botset-title">스킬 보관함</h2>
      <Button type="button" variant="outline" size="sm" onClick={() => useBotsApp.getState().show({ kind: "skills" })}>Inventory</Button>
    </div>
    <div className="botset-body">
      <div className="botset-scroll">
        {conflict && <div className="botset-notice botset-conflict" data-tone="warn" role="alert"><AlertTriangle aria-hidden="true" />
          <span><b>그 사이 이 스킬이 바뀌었습니다.</b> 봇이 다시 등록했거나 다른 창에서 저장했습니다. 새 글을 불러오면 여기서 고친 것은 사라집니다.</span>
          <span className="botset-conflict-actions">
            <Button type="button" variant="outline" size="xs" onClick={() => { if (name) void open(name); }}>새 글 불러오기</Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => void save(true)}>내 글로 덮어쓰기</Button>
          </span>
        </div>}
        <section className="botset-card botset-memory" aria-label="스킬">
          <div className="botset-memory-split">
            <div className="botset-memory-side">
              {skills === null ? <p className="botset-line-empty">불러오는 중…</p> : skills.length > 0 && <ul className="botset-memory-list" aria-label="스킬 목록">
                {skills.map((skill) => <li key={skill.name}><button type="button" data-skill={skill.name} aria-current={skill.name === name ? "true" : undefined} data-tooltip={skill.description} onClick={() => leave(() => void open(skill.name))}>
                  <Puzzle aria-hidden="true" /><span className="botset-memory-name">{skill.name}</span>
                  <span className="botset-memory-meta">{skillLine(skill)}</span>
                </button></li>)}
              </ul>}
              <form className="botset-line-add" data-plain="" onSubmit={(event) => { event.preventDefault(); leave(() => void create()); }}>
                <Input value={fresh} placeholder="새 스킬 이름" data-tooltip="영문 소문자·숫자·하이픈 (예: weekly-report)" aria-label="새 스킬 이름" maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => { setFresh(event.target.value); setProblem(null); }} />
                <Button type="submit" variant="outline" size="sm" disabled={!fresh.trim() || busy} aria-label="스킬 만들기"><Plus aria-hidden="true" /></Button>
              </form>
            </div>
            <div className="botset-memory-main">
              {name ? <>
                <div className="botset-memory-head"><strong>{name}/SKILL.md</strong>
                  <button type="button" ref={removeRef} className="chat-icon-button" aria-label={`${name} 지우기`} data-tooltip="이 스킬 지우기" onClick={() => setRemoving(true)}><Trash2 aria-hidden="true" /></button></div>
                <Textarea className="botset-text bots-skill-text" value={text} spellCheck={false} aria-label={`${name} 지침`} onChange={(event) => { setText(event.target.value); setProblem(null); }} />
                <p className="bots-skill-users">{users.length ? <>쓰는 봇 {users.map((bot) => <button key={bot.id} type="button" onClick={() => useBotsApp.getState().show({ kind: "bot", id: bot.id, tab: "skills" })}>{bot.name}</button>)}</>
                  : "아직 이 스킬을 쓰는 봇이 없습니다. 봇의 「스킬」 탭에서 켜 주세요."}</p>
              </> : skills && <div className="botset-skills-empty">
                <span><Puzzle aria-hidden="true" /></span>
                <strong>{skills.length ? "왼쪽에서 스킬을 고르세요" : "아직 스킬이 없습니다"}</strong>
                {!skills.length && <p>스킬은 봇이 특정한 일을 할 때 꺼내 읽는 지침 묶음(SKILL.md)입니다. 왼쪽 아래에 이름을 적어 만들거나, 봇에게 「이 일을 스킬로 만들어 줘」라고 시키면 봇이 만들어 여기에 등록합니다.</p>}
              </div>}
            </div>
          </div>
        </section>
        {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
      </div>
      <div className="botset-foot">
        <span className="botset-foot-note">스크립트 같은 곁들인 파일이 있는 스킬은 <code>relay bot skill add &lt;폴더&gt;</code>로 넣습니다.</span>
        <span className="planner-dialog-spacer" />
        {saved && <span className="botset-saved" role="status"><Check aria-hidden="true" />저장했습니다</span>}
        <Button type="button" size="sm" disabled={!dirty || busy} onClick={() => void save()}><Save aria-hidden="true" />저장</Button>
      </div>
    </div>
    {name && <ConfirmDialog open={removing} title={`「${name}」 스킬을 지울까요?`} confirmLabel="지우기"
      description={<>보관함에서 스킬과 곁들인 파일을 지웁니다.{users.length > 0 && ` 이 스킬을 쓰던 봇 ${users.length}개에서도 빠집니다.`} 되돌릴 수 없습니다.</>}
      onConfirm={() => void remove()} onClose={() => setRemoving(false)} onCloseFocus={() => removeRef.current?.focus()} />}
  </div>;
}

const skillLine = (skill: NativeBotSkill) => [sizeText(skill.size), skill.files > 1 ? `파일 ${skill.files}개` : null, skill.bots.length ? `봇 ${skill.bots.length}개` : null, relativeTime(new Date(skill.updatedAt).toISOString())].filter(Boolean).join(" · ");
