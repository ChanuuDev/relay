import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AlertTriangle, Bot, CalendarClock, ChevronDown, Folder, MessagesSquare, Plus, Puzzle, RefreshCw } from "lucide-react";
import { botScheduleRuleLabel, botScheduleTimeLabel, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_LEVEL_LABELS, type NativeBotEngine, type NativeBotEngineStatus } from "@relay/core";
import { AppIcon } from "../desktop/app-icons";
import { Button } from "../ui/button";
import { openApp } from "../../lib/app-intent";
import { WorkList, type BotsActivity } from "./bots-activity";
import { openWork } from "./office-bot-card";
import { useBotsApp } from "../../lib/bots-app";
import type { Catalog } from "../../../bots/native/inventory";
import { request, mainRows, percent, usageRows, useNativeBots, type BotScheduleView, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { BotProfile } from "./bot-profile";
import { useMobileApp } from "../../mobile/slots";

/* Bots를 열면 처음 보이는 화면. 봇 전부와 지금 상태, 다가오는 예약, 스킬 보관함, 에이전트의 남은 한도를 한자리에 보인다.
   봇을 고르면 그 봇의 설정으로 넘어가고(bots-window.tsx), 거기서 「모든 봇」으로 돌아온다. */

const SCHEDULES_EVERY = 30_000;
const SHOWN_SCHEDULES = 6;
const SHOWN_SKILLS = 6;

export const openBotChat = (bot: NativeBotView) => void openApp("chat", { bot: bot.id, name: bot.name, agent: NATIVE_BOT_ENGINE_LABELS[bot.engine] });

/** 켜 둔 예약을 먼저 올 순서로. 시각이 없는 것(일이 생기면 도는 예약)은 뒤에 둔다. */
const coming = (items: BotScheduleView[]) => items.filter((item) => item.enabled && (item.running || item.nextAt !== null || item.rule.kind === "event"))
  .sort((a, b) => Number(b.running) - Number(a.running) || (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity) || a.createdAt - b.createdAt);
const scheduleTime = (item: BotScheduleView) => (item.running ? "지금 도는 중" : item.nextAt !== null ? botScheduleTimeLabel(item.nextAt) : botScheduleRuleLabel(item.rule));

export function BotsHome({ scroll, activity }: { scroll: RefObject<number>; activity: BotsActivity }) {
  const mobile = useMobileApp() !== null;
  const skillsError = useNativeBots((state) => state.skillsError);
  const [scheduleError, setScheduleError] = useState(false);
  const [choose, setChoose] = useState(false);
  const items = useNativeBots((state) => state.items);
  const engines = useNativeBots((state) => state.engines);
  const skills = useNativeBots((state) => state.skills);
  const [catalog, setCatalog] = useState<Catalog>();
  useEffect(() => {
    let active = true;
    void request<{ state: Catalog }>("/api/v1/bots/native/inventory", { action: "list" }).then(data => { if (active) setCatalog(data.state); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const entries = catalog?.items.filter(i => !i.archived).map(i => i.versions.at(-1)!) ?? [];
  const loaded = engines !== null;
  const show = useBotsApp((state) => state.show);
  const [schedules, setSchedules] = useState<BotScheduleView[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ids = items.map((bot) => bot.id).join(",");

  const requested = useRef(0);
  const load = useCallback(async () => {
    const api = useNativeBots.getState(), turn = ++requested.current;
    const results = await Promise.allSettled(api.items.map((bot) => api.schedules(bot.id)));
    if (turn !== requested.current) return;
    setScheduleError(results.some((result) => result.status === "rejected"));
    setSchedules((last) => results.flatMap((result, i) => result.status === "fulfilled" ? result.value :
      last?.filter((row) => row.botId === api.items[i]!.id) ?? []));
  }, []);
  useEffect(() => {
    if (!loaded) return;
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, SCHEDULES_EVERY);
    return () => window.clearInterval(timer);
  }, [loaded, ids, load]);
  // 전체 현황에서는 봇을 아직 배정하지 않은 에이전트의 한도도 비교할 수 있다.
  const used = useMemo(() => mobile ? [...new Set(items.map((bot) => bot.engine))] : (engines ?? []).filter((item) => item.ok).map((item) => item.engine), [mobile, items, engines]);
  const usedKey = used.join(",");
  useEffect(() => { for (const engine of usedKey.split(",")) if (engine && engine !== "grok") void useNativeBots.getState().loadUsage(engine as NativeBotEngine); }, [usedKey]);

  async function refresh() {
    setRefreshing(true);
    const api = useNativeBots.getState();
    try { await Promise.all([api.refresh(), api.loadSkills(), activity.retry(), load(), ...used.filter((engine) => engine !== "grok").map((engine) => api.loadUsage(engine, { fresh: true }))]); } finally { setRefreshing(false); }
  }

  const list = useRef<HTMLUListElement>(null);
  const home = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (mobile) return;
    const node = home.current;
    if (!node) return;
    const last = useBotsApp.getState().last;
    node.scrollTop = scroll.current;
    if (last) list.current?.querySelector<HTMLElement>(`[data-bot="${CSS.escape(last)}"]`)?.focus({ preventScroll: true });
    return () => { scroll.current = node.scrollTop; };
  }, [scroll, mobile]);

  const broken = useMemo(() => new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine)), [engines]);
  const names = useMemo(() => new Map(items.map((bot) => [bot.id, bot])), [items]);
  const ahead = useMemo(() => coming((schedules ?? []).filter((item) => names.has(item.botId))), [schedules, names]);
  const nextOf = useMemo(() => { const map = new Map<string, BotScheduleView>(); for (const item of ahead) if (!map.has(item.botId)) map.set(item.botId, item); return map; }, [ahead]);
  const { writing, questions, expanded, expand, works, failed } = activity;
  const filters = { all: "전체", asking: "확인 필요", writing: "답하는 중" };
  const [filter, select] = useState<keyof typeof filters>("all");
  const selected = useRef<HTMLButtonElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  const visible = items.filter((bot) => filter === "all" || activity[filter].has(bot.id));
  const off = items.filter((bot) => !bot.enabled).length;
  useLayoutEffect(() => {
    if (expanded && (!visible.some((bot) => bot.id === expanded) || !works.get(expanded)?.length)) expand(null);
    if (focused.current && !focused.current.isConnected) {
      if (document.activeElement === document.body) selected.current?.focus();
      focused.current = null;
    }
  });
  const summary = questions.size ? `답변을 기다리는 대화가 ${questions.size}개 있습니다.`
    : [`봇 ${items.length}개`, writing.size ? `${writing.size}개가 답하는 중` : null, off ? `${off}개 꺼짐` : null].filter(Boolean).join(" · ");

  const emptyActions = <>
    <Button type="button" size="sm" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>
    <Button type="button" size="sm" variant="outline" onClick={() => void openApp("inventory")}><Puzzle aria-hidden="true" />Inventory</Button>
  </>;
  const empty = !mobile ? (
    <div className="bots-home-empty">
      <div className="start-hero">
        <AppIcon app="bots" size={72} />
        <h3>{loaded ? "아직 봇이 없습니다" : "봇을 찾는 중…"}</h3>
        {loaded && <>
          <p>봇마다 성격과 기억, 권한, 도구를 설정하고 채팅과 Messenger에서 불러 보세요.</p>
          <div className="start-actions">{emptyActions}</div>
        </>}
      </div>
    </div>
  ) : <div className="bots-home-empty bots-empty-side">
    <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
    <strong>{loaded ? "아직 봇이 없습니다" : "봇을 찾는 중…"}</strong>
    {loaded && <>
      <span>봇마다 성격과 기억, 권한, 스킬, 예약을 따로 둡니다. 만든 봇은 채팅과 Messenger에서 바로 부를 수 있습니다.</span>
      <span className="bots-home-empty-actions">{emptyActions}</span>
    </>}
  </div>;

  if (mobile && !items.length) return empty;
  const statusFilter = (
    <div className={mobile ? "bots-filters" : "planner-segment"} role="group" aria-label="봇 상태">
      {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => <button key={key} type="button" ref={filter === key ? selected : null}
        aria-pressed={filter === key} onClick={() => select(key)}>{filters[key]} {key === "all" ? items.length : activity[key].size}</button>)}
    </div>
  );
  return <div className="bots-home" ref={home}>
    <div className="bots-home-inner">
      <header className="bots-home-head">
        {!mobile && items.length > 0 && statusFilter}
        <div className="bots-summary">
          {mobile && <h2>전체 현황</h2>}
          {items.length > 0 && <p>{summary}</p>}
        </div>
        <button type="button" className="chat-icon-button" aria-label="새로 고침" title="새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
        {items.length > 0 && <Button type="button" size="sm" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>}
      </header>

      {!items.length ? empty : <>
      {mobile && <Button type="button" variant="outline" className="w-full min-h-11 mb-3" onClick={() => void openApp("inventory")}><Puzzle aria-hidden="true" />Inventory · 스킬 · MCP · CLI</Button>}
      {mobile && statusFilter}
      {failed && <p role="alert" className="bots-home-none">일부 대화를 불러오지 못했습니다. <button type="button" onClick={() => void activity.retry()}>다시 시도</button></p>}
      {!visible.length ? <p className="bots-home-none" role="status">이 상태의 봇이 없습니다.</p> : <div className="bots-table">
      {!mobile && <div className="bots-columns" aria-hidden="true"><span>봇</span><span>맡은 일</span><span>권한</span><span>상태</span></div>}
      <ul className="bots-cards" aria-label="봇" ref={list} onFocus={(event) => { focused.current = event.target; }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !expanded) return;
          event.preventDefault();
          expand(null);
          list.current?.querySelector<HTMLButtonElement>('.bots-toggle[aria-expanded="true"]')?.focus();
        }}>
        {visible.map((bot) => <BotCard key={bot.id} mobile={mobile} bot={bot} activity={activity} broken={broken.has(bot.engine)} next={nextOf.get(bot.id)} onOpen={() => show({ kind: "bot", id: bot.id })} />)}
      </ul></div>}</>}

      <div className="bots-home-more">
        <section aria-labelledby="bots-home-schedules">
          <div className="bots-home-title"><h3 id="bots-home-schedules"><CalendarClock aria-hidden="true" />다가오는 예약</h3>{ahead.length > SHOWN_SCHEDULES && <small>{ahead.length}개 중 먼저 올 {SHOWN_SCHEDULES}개</small>}</div>
          {scheduleError && <p className="bots-home-none" role="alert">일부 예약을 읽지 못했어요. <button type="button" onClick={() => void load()}>다시 시도</button></p>}
          {schedules === null ? <p className="bots-home-none">불러오는 중…</p> : ahead.length ? <ul className="bots-home-list">
            {ahead.slice(0, SHOWN_SCHEDULES).map((item) => { const bot = names.get(item.botId); return <li key={`${item.botId}:${item.id}`}>
              <button type="button" className="bots-home-row" data-schedule={item.id} title={item.lastError ? `지난번에 실패했습니다: ${item.lastError}` : item.title} onClick={() => show({ kind: "bot", id: item.botId, tab: "schedules" })}>
                <span className="bots-home-mark" data-tone={item.lastError ? "warn" : undefined} aria-hidden="true">{item.lastError ? <AlertTriangle /> : <CalendarClock />}</span>
                <span className="bots-home-text"><strong>{item.title}</strong><small>{[bot?.name, item.room ? `대화방 ${item.room.name}` : null, item.lastError ? "지난번에 실패" : null].filter(Boolean).join(" · ")}</small></span>
                <time className="bots-home-when" data-running={item.running ? "" : undefined}>{scheduleTime(item)}</time>
              </button>
            </li>; })}
          </ul> : !scheduleError && <p className="bots-home-none">예정된 실행이 없습니다.</p>}
          {!ahead.length && items.length > 0 && <button className="bots-action" type="button" aria-expanded={choose} onClick={() => setChoose(!choose)}>예약할 봇 선택</button>}
          {choose && !ahead.length && items.map((bot) => <button type="button" className="bots-home-row" key={bot.id} onClick={() => show({ kind: "bot", id: bot.id, tab: "schedules" })}>
            <BotProfile id={bot.id} engine={bot.engine} size={24} /><span className="bots-home-text"><strong>{bot.name}</strong></span></button>)}
        </section>

        <section aria-labelledby="bots-home-skills">
          <div className="bots-home-title"><h3 id="bots-home-skills"><Puzzle aria-hidden="true" />Inventory</h3><button type="button" onClick={() => void openApp("inventory")}>{"모두 보기"}</button></div>
          {catalog && <p className="bots-home-none">보관한 도구 {entries.length}개 · 검토 필요 {entries.filter(t => t.reason).length}개 · 직접 배정 {catalog.rules.filter(r=>r.action==="pin").length}건</p>}
          {skillsError && <p className="bots-home-none" role="alert">스킬을 읽지 못했어요. <button type="button" onClick={() => void useNativeBots.getState().loadSkills()}>다시 시도</button></p>}
          {skills === null ? skillsError ? null : <p className="bots-home-none">불러오는 중…</p> : skills.length ? <ul className="bots-home-list">
            {skills.slice(0, SHOWN_SKILLS).map((skill) => <li key={skill.name}><button type="button" className="bots-home-row" data-skill={skill.name} title={skill.description} onClick={() => show({ kind: "skills", name: skill.name })}>
              <span className="bots-home-mark" aria-hidden="true"><Puzzle /></span>
              <span className="bots-home-text"><strong>{skill.name}</strong><small>{skill.description}</small></span>
              <span className="bots-home-when">{skill.bots.length ? `봇 ${skill.bots.length}개` : "안 씀"}</span>
            </button></li>)}
          </ul> : !skillsError && <p className="bots-home-none">기존 스킬 보관함이 비어 있습니다.</p>}
        </section>

        {engines && <section aria-labelledby="bots-home-agents">
          <div className="bots-home-title"><h3 id="bots-home-agents">에이전트 사용량</h3><button type="button" onClick={() => void openApp("settings", { anchor: "agent-accounts" })}>계정 관리</button></div>
          <ul className="bots-home-list">{engines.map((engine) => <AgentLine key={engine.engine} engine={engine} bots={items.filter((bot) => bot.engine === engine.engine).length} />)}</ul>
        </section>}
      </div>
    </div>
  </div>;
}

const folderName = (value: string) => value.split(/[\\/]/).filter(Boolean).at(-1) ?? value;

function BotCard({ bot, broken, next, onOpen, mobile, activity }: { activity: BotsActivity; mobile: boolean; bot: NativeBotView; broken: boolean; next: BotScheduleView | undefined; onOpen: () => void }) {
  const id = useId(), first = useRef<HTMLDivElement>(null);
  const works = activity.works.get(bot.id) ?? [];
  const pending = works.filter((work) => work.state === "asking");
  const open = activity.expanded === bot.id && works.length > 0;
  function review() {
    if (pending.length === 1) return void openWork(pending[0]!);
    activity.expand(bot.id);
    requestAnimationFrame(() => first.current?.querySelector<HTMLButtonElement>('[data-state="asking"]')?.focus());
  }
  return <li className="bots-card" data-expanded={open || undefined} data-off={bot.enabled ? undefined : ""}>
    <button type="button" className="bots-card-open" title={[bot.name, bot.description, ...bot.projectPaths].filter(Boolean).join("\n")} data-bot={bot.id} aria-label={`${bot.name} 설정`} onClick={onOpen} />
    <div className="bots-card-head">
      <BotProfile id={bot.id} engine={bot.engine} size={mobile ? 34 : 32} />
      <span className="bots-card-name"><strong title={bot.name}>{bot.name}</strong><small>{NATIVE_BOT_ENGINE_LABELS[bot.engine]}<span className="bots-level"> · {NATIVE_BOT_LEVEL_LABELS[bot.level]}</span></small></span>
      <Button type="button" size="sm" variant="outline" className="bots-card-chat" aria-label={`${bot.name} 채팅`} title={!bot.enabled ? "꺼진 봇입니다" : broken ? "에이전트를 사용할 수 없습니다" : "채팅"} disabled={!bot.enabled || broken} onClick={() => openBotChat(bot)}><MessagesSquare aria-hidden="true" />채팅</Button>
    </div>
    <p className="bots-card-about" data-empty={bot.description ? undefined : ""}>{bot.description || "맡은 일을 적지 않았습니다"}</p>
    {!mobile && <span className="bots-permission">{NATIVE_BOT_LEVEL_LABELS[bot.level]}</span>}
    <div className="bots-card-foot">
      {pending.length ? <button type="button" className="bots-card-state bots-review" data-state="warn" onClick={review}><AlertTriangle aria-hidden="true" />확인 필요</button>
        : works.length ? <span className="bots-card-state" data-state="working"><i aria-hidden="true" />답하는 중</span>
        : bot.running > 0 ? <span className="bots-card-state">진행 위치 확인 중</span>
        : !bot.enabled ? <span className="bots-card-state" data-state="off">꺼짐</span>
        : broken ? <span className="bots-card-state" data-state="warn"><AlertTriangle aria-hidden="true" />쓸 수 없음</span>
        : <span className="bots-card-state" data-state="idle"><i aria-hidden="true" />대기 중</span>}
      {works.length > 0 && <button type="button" className="bots-toggle" aria-expanded={open} aria-controls={id}
        onClick={(event) => { activity.expand(open ? null : bot.id); event.currentTarget.focus(); }}>진행 중 {works.length}곳<ChevronDown aria-hidden="true" /></button>}
      {bot.projectPaths.length > 0 && <span className="bots-card-folder" title={bot.projectPaths.join("\n")}><Folder aria-hidden="true" /><span>{folderName(bot.projectPaths[0]!)}{bot.projectPaths.length > 1 && ` 외 ${bot.projectPaths.length - 1}`}</span></span>}
      {next && bot.enabled && <span className="bots-card-next" title={`${next.title} · ${scheduleTime(next)}`}><CalendarClock aria-hidden="true" />{scheduleTime(next)}</span>}
    </div>
    <div className="bots-work-panel" hidden={!open} ref={first} id={id}>
      {open && <WorkList works={works} titles={activity.titles} />}
    </div>
  </li>;
}

/** 에이전트 CLI 하나: 쓸 수 있는지와 구독 한도를 얼마나 썼는지. */
function AgentLine({ engine, bots }: { engine: NativeBotEngineStatus; bots: number }) {
  const usage = useNativeBots((state) => state.usage[engine.engine]);
  const rows = engine.ok ? mainRows(usageRows(usage), null) : [];
  const loading = engine.ok && engine.engine !== "grok" && !usage;
  const failed = useNativeBots((state) => state.usageErrors?.[engine.engine]);
  return <li className="bots-home-agent" data-engine={engine.engine} data-off={engine.ok ? undefined : ""}>
    <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine.engine])} alt="" width={28} height={28} draggable={false} decoding="async" />
    <span className="bots-home-text"><strong>{NATIVE_BOT_ENGINE_LABELS[engine.engine]}</strong><small title={engine.ok ? undefined : engine.reason}>{[engine.ok ? engine.version : engine.reason ?? "쓸 수 없습니다", bots ? `봇 ${bots}개` : "봇 없음"].filter(Boolean).join(" · ")}</small></span>
    {failed && <button type="button" className="bots-action" onClick={() => void useNativeBots.getState().loadUsage(engine.engine, { fresh: true })}>다시 시도</button>}
    {rows.length > 0 ? <span className="bots-home-usage">{rows.map((row) => <span key={row.label} data-tone={row.ratio >= 0.9 ? "high" : row.ratio >= 0.7 ? "warm" : undefined} title={row.resetsAt ? `${row.resetsAt}에 다시 시작` : undefined}>
      <small>{row.label}</small>
      <span role="meter" aria-label={`${NATIVE_BOT_ENGINE_LABELS[engine.engine]} ${row.label} 한도`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.ratio * 100)}><i style={{ width: `${Math.max(0, Math.min(100, row.ratio * 100))}%` }} /></span>
      <b>{percent(row.ratio)}</b>
    </span>)}</span> : <span className="bots-home-missing" title={usage?.reason}>{failed ? "갱신 실패" : loading ? "조회 중…" : "— 미제공"}</span>}
  </li>;
}
