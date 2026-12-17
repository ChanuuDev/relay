import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Bot, CalendarClock, Folder, MessagesSquare, Plus, Puzzle, RefreshCw } from "lucide-react";
import { botScheduleRuleLabel, botScheduleTimeLabel, NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_ENGINE_PROVIDERS, NATIVE_BOT_LEVEL_LABELS, type NativeBotEngine, type NativeBotEngineStatus } from "@relay/core";
import { Button } from "../ui/button";
import { openApp } from "../../lib/app-intent";
import { useBotsApp } from "../../lib/bots-app";
import { mainRows, percent, usageRows, useNativeBots, type BotScheduleView, type NativeBotView } from "../../lib/native-bots";
import { providerIcon } from "../../lib/planner";
import { everySchedule } from "../../lib/room-schedules";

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

export function BotsHome() {
  const items = useNativeBots((state) => state.items);
  const engines = useNativeBots((state) => state.engines);
  const skills = useNativeBots((state) => state.skills);
  const loaded = engines !== null;
  const show = useBotsApp((state) => state.show);
  const [schedules, setSchedules] = useState<BotScheduleView[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ids = items.map((bot) => bot.id).join(",");

  const load = useCallback(async () => setSchedules(await everySchedule()), []);
  useEffect(() => {
    if (!loaded) return;
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, SCHEDULES_EVERY);
    return () => window.clearInterval(timer);
  }, [loaded, ids, load]);
  // 쓰고 있는 에이전트의 한도만 읽는다. Grok은 한도를 알려 주지 않는다.
  const used = useMemo(() => [...new Set(items.map((bot) => bot.engine))], [items]);
  const usedKey = used.join(",");
  useEffect(() => { for (const engine of usedKey.split(",")) if (engine && engine !== "grok") void useNativeBots.getState().loadUsage(engine as NativeBotEngine); }, [usedKey]);

  async function refresh() {
    setRefreshing(true);
    const api = useNativeBots.getState();
    try { await Promise.all([api.refresh(), api.loadSkills(), load(), ...used.filter((engine) => engine !== "grok").map((engine) => api.loadUsage(engine, { fresh: true }))]); } finally { setRefreshing(false); }
  }

  // 상세에서 돌아오면 보던 봇의 카드로 초점을 돌려준다(초점을 잃었을 때만).
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const last = useBotsApp.getState().last;
    if (!last || (document.activeElement && document.activeElement !== document.body)) return;
    list.current?.querySelector<HTMLElement>(`[data-bot="${last}"]`)?.focus({ preventScroll: false });
  }, []);

  const broken = useMemo(() => new Set((engines ?? []).filter((item) => !item.ok).map((item) => item.engine)), [engines]);
  const ahead = useMemo(() => coming(schedules ?? []), [schedules]);
  const nextOf = useMemo(() => { const map = new Map<string, BotScheduleView>(); for (const item of ahead) if (!map.has(item.botId)) map.set(item.botId, item); return map; }, [ahead]);
  const names = useMemo(() => new Map(items.map((bot) => [bot.id, bot])), [items]);
  const running = items.filter((bot) => bot.running > 0).length, off = items.filter((bot) => !bot.enabled).length;

  if (!items.length) return <div className="bots-home-empty bots-empty-side">
    <span className="chat-empty-icon"><Bot aria-hidden="true" /></span>
    <strong>{loaded ? "아직 봇이 없습니다" : "봇을 찾는 중…"}</strong>
    {loaded && <>
      <span>봇마다 성격과 기억, 권한, 스킬, 예약을 따로 둡니다. 만든 봇은 채팅과 Messenger에서 바로 부를 수 있습니다.</span>
      <span className="bots-home-empty-actions">
        <Button type="button" size="sm" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => show({ kind: "skills" })}><Puzzle aria-hidden="true" />스킬 보관함</Button>
      </span>
    </>}
  </div>;

  return <div className="bots-home">
    <div className="bots-home-inner">
      <header className="bots-home-head">
        <div>
          <h2>모든 봇</h2>
          <p>{[`봇 ${items.length}개`, running ? `${running}개가 답하는 중` : null, off ? `${off}개 꺼짐` : null].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="chat-icon-button" aria-label="새로 고침" title="새로 고침" data-busy={refreshing ? "" : undefined} onClick={() => void refresh()}><RefreshCw aria-hidden="true" /></button>
        <Button type="button" size="sm" onClick={() => show({ kind: "create" })}><Plus aria-hidden="true" />봇 만들기</Button>
      </header>

      <ul className="bots-cards" aria-label="봇" ref={list}>
        {items.map((bot) => <BotCard key={bot.id} bot={bot} broken={broken.has(bot.engine)} next={nextOf.get(bot.id)} onOpen={() => show({ kind: "bot", id: bot.id })} />)}
      </ul>

      <div className="bots-home-more">
        <section aria-labelledby="bots-home-schedules">
          <div className="bots-home-title"><h3 id="bots-home-schedules">예약</h3>{ahead.length > SHOWN_SCHEDULES && <small>{ahead.length}개 중 먼저 올 {SHOWN_SCHEDULES}개</small>}</div>
          {schedules === null ? <p className="bots-home-none">불러오는 중…</p> : ahead.length ? <ul className="bots-home-list">
            {ahead.slice(0, SHOWN_SCHEDULES).map((item) => { const bot = names.get(item.botId); return <li key={`${item.botId}:${item.id}`}>
              <button type="button" className="bots-home-row" data-schedule={item.id} title={item.lastError ? `지난번에 실패했습니다: ${item.lastError}` : item.title} onClick={() => show({ kind: "bot", id: item.botId, tab: "schedules" })}>
                <span className="bots-home-mark" data-tone={item.lastError ? "warn" : undefined} aria-hidden="true">{item.lastError ? <AlertTriangle /> : <CalendarClock />}</span>
                <span className="bots-home-text"><strong>{item.title}</strong><small>{[bot?.name, item.room ? `대화방 ${item.room.name}` : null, item.lastError ? "지난번에 실패" : null].filter(Boolean).join(" · ")}</small></span>
                <time className="bots-home-when" data-running={item.running ? "" : undefined}>{scheduleTime(item)}</time>
              </button>
            </li>; })}
          </ul> : <p className="bots-home-none">켜 둔 예약이 없습니다. 봇의 「예약」에서 정한 때나 일이 생겼을 때 시키면 여기에 먼저 올 순서로 보입니다.</p>}
        </section>

        <section aria-labelledby="bots-home-skills">
          <div className="bots-home-title"><h3 id="bots-home-skills">스킬 보관함</h3><button type="button" onClick={() => show({ kind: "skills" })}>{skills?.length ? `${skills.length}개 모두 보기` : "열기"}</button></div>
          {skills === null ? <p className="bots-home-none">불러오는 중…</p> : skills.length ? <ul className="bots-home-list">
            {skills.slice(0, SHOWN_SKILLS).map((skill) => <li key={skill.name}><button type="button" className="bots-home-row" data-skill={skill.name} title={skill.description} onClick={() => show({ kind: "skills", name: skill.name })}>
              <span className="bots-home-mark" aria-hidden="true"><Puzzle /></span>
              <span className="bots-home-text"><strong>{skill.name}</strong><small>{skill.description}</small></span>
              <span className="bots-home-when">{skill.bots.length ? `봇 ${skill.bots.length}개` : "안 씀"}</span>
            </button></li>)}
          </ul> : <p className="bots-home-none">봇이 특정한 일을 할 때 꺼내 읽는 지침입니다. 직접 만들거나, 봇에게 「이 일을 스킬로 만들어 줘」라고 시키면 여기에 등록됩니다.</p>}
        </section>

        {engines && <section aria-labelledby="bots-home-agents">
          <div className="bots-home-title"><h3 id="bots-home-agents">에이전트</h3><button type="button" onClick={() => void openApp("settings", { anchor: "agent-accounts" })}>계정 관리</button></div>
          <ul className="bots-home-list">{engines.map((engine) => <AgentLine key={engine.engine} engine={engine} bots={items.filter((bot) => bot.engine === engine.engine).length} />)}</ul>
        </section>}
      </div>
    </div>
  </div>;
}

const folderName = (value: string) => value.split(/[\\/]/).filter(Boolean).at(-1) ?? value;

function BotCard({ bot, broken, next, onOpen }: { bot: NativeBotView; broken: boolean; next: BotScheduleView | undefined; onOpen: () => void }) {
  return <li className="bots-card" data-off={bot.enabled ? undefined : ""}>
    <button type="button" className="bots-card-open" data-bot={bot.id} aria-label={`${bot.name} 설정`} onClick={onOpen} />
    <div className="bots-card-head">
      <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[bot.engine])} alt="" width={34} height={34} draggable={false} decoding="async" />
      <span className="bots-card-name"><strong title={bot.name}>{bot.name}</strong><small>{NATIVE_BOT_ENGINE_LABELS[bot.engine]} · {NATIVE_BOT_LEVEL_LABELS[bot.level]}</small></span>
      <button type="button" className="chat-icon-button bots-card-chat" aria-label={`${bot.name} 채팅`} title="채팅" disabled={!bot.enabled} onClick={() => openBotChat(bot)}><MessagesSquare aria-hidden="true" /></button>
    </div>
    <p className="bots-card-about" data-empty={bot.description ? undefined : ""}>{bot.description || "맡은 일을 적지 않았습니다"}</p>
    <div className="bots-card-foot">
      {bot.running > 0 ? <span className="bots-card-state" data-state="working"><i aria-hidden="true" />답하는 중</span>
        : !bot.enabled ? <span className="bots-card-state" data-state="off">꺼짐</span>
        : broken ? <span className="bots-card-state" data-state="warn"><AlertTriangle aria-hidden="true" />쓸 수 없음</span>
        : bot.projectPaths.length > 0 && <span className="bots-card-folder" title={bot.projectPaths.join("\n")}><Folder aria-hidden="true" /><span>{folderName(bot.projectPaths[0]!)}{bot.projectPaths.length > 1 && ` 외 ${bot.projectPaths.length - 1}`}</span></span>}
      {next && bot.enabled && <span className="bots-card-next" title={`${next.title} · ${scheduleTime(next)}`}><CalendarClock aria-hidden="true" />{scheduleTime(next)}</span>}
    </div>
  </li>;
}

/** 에이전트 CLI 하나: 쓸 수 있는지와 구독 한도를 얼마나 썼는지. */
function AgentLine({ engine, bots }: { engine: NativeBotEngineStatus; bots: number }) {
  const usage = useNativeBots((state) => state.usage[engine.engine]);
  const rows = engine.ok ? mainRows(usageRows(usage), null).slice(0, 2) : [];
  return <li className="bots-home-agent" data-engine={engine.engine} data-off={engine.ok ? undefined : ""}>
    <img className="chat-mark" src={providerIcon(NATIVE_BOT_ENGINE_PROVIDERS[engine.engine])} alt="" width={28} height={28} draggable={false} decoding="async" />
    <span className="bots-home-text"><strong>{NATIVE_BOT_ENGINE_LABELS[engine.engine]}</strong><small title={engine.ok ? undefined : engine.reason}>{engine.ok ? [engine.version, bots ? `봇 ${bots}개` : "봇 없음"].filter(Boolean).join(" · ") : engine.reason ?? "쓸 수 없습니다"}</small></span>
    {rows.length > 0 && <span className="bots-home-usage">{rows.map((row) => <span key={row.label} data-tone={row.ratio >= 0.9 ? "high" : row.ratio >= 0.7 ? "warm" : undefined} title={row.resetsAt ? `${row.resetsAt}에 다시 시작` : undefined}>
      <small>{row.label}</small>
      <span role="meter" aria-label={`${NATIVE_BOT_ENGINE_LABELS[engine.engine]} ${row.label} 한도`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.ratio * 100)}><i style={{ width: `${Math.max(2, Math.min(100, row.ratio * 100))}%` }} /></span>
      <b>{percent(row.ratio)}</b>
    </span>)}</span>}
  </li>;
}
