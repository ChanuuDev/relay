import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bot, Check, Plus, Puzzle, RefreshCw, Save, Trash2 } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_LEVEL_LABELS, nativeBotSkillName, relativeTime } from "@relay/core";
import { Window } from "../desktop/window";
import { SplitView } from "../desktop/split-view";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { openApp } from "../../lib/app-intent";
import { useBotsApp } from "../../lib/bots-app";
import { browserMode } from "../../lib/browser-mode";
import { errorText, isConflict, useNativeBots, type NativeBotSkill, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { Heading, useMobileApp } from "../../mobile/slots";
import { BotSettingsPane } from "./chat-bot-settings";
import { sizeText } from "./chat-bot-self";

/* Bots: 봇의 원본을 관리한다. 왼쪽에 봇과 스킬 보관함, 오른쪽에 고른 봇의 설정·성격·기억·스킬·예약.
   채팅의 봇 설정 창과 같은 구성 요소를 그리므로 어느 쪽에서 고쳐도 같은 봇이 바뀐다. */

const REFRESH_EVERY = 8_000;

export function BotsWindow() {
  return <Window id="bots" bodyClassName="bots-body">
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

  // 봇이 답하는 중인지와 봇이 스스로 등록한 스킬이 뒤따라 보이게 가끔 다시 읽는다.
  useEffect(() => {
    const read = () => { if (document.visibilityState === "visible") { void useNativeBots.getState().refresh(); void useNativeBots.getState().loadSkills(); } };
    read();
    const timer = window.setInterval(read, REFRESH_EVERY);
    return () => window.clearInterval(timer);
  }, []);
  // 넓은 화면에서는 빈 화면 대신 첫 봇을 보인다. 지워진 봇을 보고 있었으면 목록으로 돌아간다.
  useEffect(() => {
    if (!loaded) return;
    if (view.kind === "bot" && !items.some((bot) => bot.id === view.id)) show(!mobile && items[0] ? { kind: "bot", id: items[0].id } : { kind: "none" });
    else if (view.kind === "none" && !mobile && items[0]) show({ kind: "bot", id: items[0].id });
  }, [loaded, items, view, mobile, show]);

  if (available === false) return <div className="chat-empty chat-unavailable">
    <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
    <strong>이 화면에서는 봇을 관리할 수 없습니다</strong>
    <span>{browserMode ? "원격 Relay 서버가 봇 설정을 이어 주지 못하는 옛 버전입니다. 서버를 새 버전으로 올려 주세요."
      : <>봇은 봇이 있는 PC의 Relay가 맡습니다. 그 PC에서 Relay 앱이나 <code>relay web</code>으로 연 화면에서 써 주세요.</>}</span>
  </div>;

  const main = view.kind === "none" && mobile ? <BotsSidebar lead /> : <BotsMain />;
  return <SplitView name="bots" label="봇과 스킬" className="bots-layout" defaultWidth={252} minWidth={204} maxWidth={380} minMain={440} mobile={{ title: "봇" }}
    side={<BotsSidebar />} main={main} />;
}

const levelLine = (bot: NativeBotView) => [NATIVE_BOT_ENGINE_LABELS[bot.engine], NATIVE_BOT_LEVEL_LABELS[bot.level]].join(" · ");

/** 봇 목록과 스킬 보관함으로 가는 줄. lead는 이 목록이 화면의 본문일 때다(모바일의 첫 화면). 그때는 봇이 없으면 만드는 단추를 여기에 둔다. */
function BotsSidebar({ lead = false }: { lead?: boolean }) {
  const items = useNativeBots((state) => state.items);
  const skills = useNativeBots((state) => state.skills);
  const loaded = useNativeBots((state) => state.engines !== null);
  const engines = useNativeBots((state) => state.engines);
  const view = useBotsApp((state) => state.view);
  const show = useBotsApp((state) => state.show);
  const [refreshing, setRefreshing] = useState(false);
  const broken = useMemo(() => new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine)), [engines]);

  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([useNativeBots.getState().refresh(), useNativeBots.getState().loadSkills()]); } finally { setRefreshing(false); }
  }

  return <aside className="chat-sidebar bots-sidebar material-chrome" aria-label="봇과 스킬">
    <div className="chat-sidebar-head">
      <span>봇</span>
      <div className="chat-sidebar-tools">
        <button type="button" className="chat-icon-button" aria-label="봇 만들기" title="Relay 봇 만들기" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" /></button>
        <button type="button" className="chat-icon-button" aria-label="봇 목록 새로 고침" title="새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
      </div>
    </div>
    {items.length > 0 ? <ul className="bots-list" aria-label="봇">
      {items.map((bot) => <li key={bot.id}>
        <button type="button" className="bots-row" data-bot={bot.id} aria-current={view.kind === "bot" && view.id === bot.id ? "true" : undefined} data-off={bot.enabled ? undefined : ""}
          title={bot.description || bot.name} onClick={() => show({ kind: "bot", id: bot.id })}>
          <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[bot.engine])} alt="" width={28} height={28} draggable={false} decoding="async" />
          <span className="bots-row-text"><strong>{bot.name}</strong><small>{levelLine(bot)}</small></span>
          {bot.running > 0 ? <span className="chat-dot" data-state="working" role="img" aria-label="답하는 중" />
            : !bot.enabled ? <span className="chat-bot-tag">꺼짐</span>
            : broken.has(bot.engine) && <span className="chat-bot-tag" data-tone="warn">쓸 수 없음</span>}
        </button>
      </li>)}
    </ul> : <div className="chat-empty chat-empty-side bots-empty-side">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{loaded ? "아직 봇이 없습니다" : "봇을 찾는 중…"}</strong>
      {loaded && lead && <>
        <span>봇을 만들면 채팅과 스페이스에서 바로 부를 수 있습니다.</span>
        <Button type="button" size="xs" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>
      </>}
    </div>}
    <div className="chat-sidebar-head bots-shelf-head"><span>보관함</span></div>
    <ul className="bots-list bots-shelf" aria-label="보관함">
      <li><button type="button" className="bots-row" data-shelf="skills" aria-current={view.kind === "skills" ? "true" : undefined} onClick={() => show({ kind: "skills" })}>
        <span className="bots-row-icon" aria-hidden="true"><Puzzle /></span>
        <span className="bots-row-text"><strong>스킬 보관함</strong><small>{skills === null ? "불러오는 중…" : skills.length ? `스킬 ${skills.length}개` : "아직 스킬이 없습니다"}</small></span>
      </button></li>
    </ul>
    <div className="notes-footer chat-footer">
      <span>봇 {items.length}개 · 스킬 {skills?.length ?? 0}개</span>
      <span className="chat-footer-dot" data-state={loaded ? "ok" : "warn"} aria-hidden="true" />
    </div>
  </aside>;
}

function BotsMain() {
  const view = useBotsApp((state) => state.view);
  const show = useBotsApp((state) => state.show);
  const items = useNativeBots((state) => state.items);
  const loaded = useNativeBots((state) => state.engines !== null);
  const bot = view.kind === "bot" ? items.find((item) => item.id === view.id) : undefined;

  /** 만들기를 그만두거나 봇을 지웠으면 다른 봇을 보인다. */
  const leave = (gone?: string) => { const next = useNativeBots.getState().items.find((item) => item.id !== gone); useBotsApp.getState().show(next ? { kind: "bot", id: next.id } : { kind: "none" }); };
  const chat = (target: NativeBotView) => void openApp("chat", { bot: target.id, name: target.name, agent: NATIVE_BOT_ENGINE_LABELS[target.engine] });
  const events = {
    onChanged: (changed: NativeBotView, what: "created" | "removed") => { if (what === "created") show({ kind: "bot", id: changed.id }); else leave(changed.id); },
    onOpenChat: (thread: string) => void openApp("chat", { thread }),
    onSkills: () => show({ kind: "skills" }),
  };

  if (view.kind === "skills") return <section className="bots-main" aria-label="스킬 보관함"><Heading title="스킬 보관함" subtitle="Bots" /><SkillLibrary picked={view.name} /></section>;
  if (view.kind === "create") return <section className="bots-main" aria-label="새 봇"><Heading title="새 Relay 봇" subtitle="Bots" />
    <BotSettingsPane target={{ mode: "create" }} {...events} onClose={() => { if (useBotsApp.getState().view.kind === "create") leave(); }} />
  </section>;
  if (view.kind === "bot") return <section className="bots-main" aria-label={bot ? `${bot.name} 설정` : "봇 설정"}>{bot && <Heading title={bot.name} subtitle="Bots" />}
    <BotSettingsPane target={{ mode: "edit", id: view.id, ...(view.tab ? { tab: view.tab } : {}) }} {...events} onChat={chat} onClose={() => undefined} />
  </section>;
  return <section className="bots-main" aria-label="Bots">
    <div className="chat-empty">
      <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
      <strong>{loaded ? "봇을 고르거나 새로 만드세요" : "봇을 찾는 중…"}</strong>
      {loaded && <>
        <span>봇마다 성격(SOUL.md)과 기억, 권한, 스킬, 예약을 따로 둡니다. 여기서 만든 봇을 채팅과 스페이스에서 부릅니다.</span>
        <Button type="button" size="xs" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>
      </>}
    </div>
  </section>;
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

  async function save(force = false) {
    if (!name) return;
    setBusy(true); setProblem(null);
    try { const value = await api.saveSkill(name, lf(text), force ? undefined : stored.version || undefined); setText(value.text); setStored(value); setConflict(false); setSaved(true); }
    catch (error) { if (isConflict(error)) { setSaved(false); setConflict(true); } else setProblem(errorText(error)); }
    finally { setBusy(false); }
  }
  async function create(event: { preventDefault(): void }) {
    event.preventDefault();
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
                {skills.map((skill) => <li key={skill.name}><button type="button" data-skill={skill.name} aria-current={skill.name === name ? "true" : undefined} title={skill.description} onClick={() => void open(skill.name)}>
                  <Puzzle aria-hidden="true" /><span className="botset-memory-name">{skill.name}</span>
                  <span className="botset-memory-meta">{skillLine(skill)}</span>
                </button></li>)}
              </ul>}
              <form className="botset-line-add" data-plain="" onSubmit={(event) => void create(event)}>
                <Input value={fresh} placeholder="새 스킬 이름" title="영문 소문자·숫자·하이픈 (예: weekly-report)" aria-label="새 스킬 이름" maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => { setFresh(event.target.value); setProblem(null); }} />
                <Button type="submit" variant="outline" size="sm" disabled={!fresh.trim() || busy} aria-label="스킬 만들기"><Plus aria-hidden="true" /></Button>
              </form>
            </div>
            <div className="botset-memory-main">
              {name ? <>
                <div className="botset-memory-head"><strong>{name}/SKILL.md</strong>
                  <button type="button" ref={removeRef} className="chat-icon-button" aria-label={`${name} 지우기`} title="이 스킬 지우기" onClick={() => setRemoving(true)}><Trash2 aria-hidden="true" /></button></div>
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
