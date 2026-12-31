import { useBotDraft } from "./bot-draft";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, LoaderCircle, MessageSquare, MessagesSquare, Pencil, Play, Plus, Trash2 } from "lucide-react";
import {
  botScheduleAhead, botScheduleRuleLabel, botScheduleTimeLabel, MAX_EVENT_STARTS_PER_HOUR, MAX_BOT_SCHEDULE_MINUTES, MAX_BOT_SCHEDULE_TEXT, MAX_BOT_SCHEDULE_TITLE, MAX_BOT_SCHEDULES, MIN_BOT_SCHEDULE_MINUTES, nextBotScheduleTime,
  relativeTime, WEEKDAY_LABELS, type BotScheduleRule,
} from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { openApp } from "../../lib/app-intent";
import { errorText, useNativeBots, type BotScheduleView, type NativeBotView } from "../../lib/native-bots";
import { BotSelect, Row } from "./chat-bot-settings";
import { triggerDraft, TriggerFields, triggerOf, type TriggerDraft } from "./schedule-trigger";

type Kind = BotScheduleRule["kind"];
export type ScheduleDraft = Draft;
type Draft = { title: string; text: string; kind: Kind; time: string; days: number[]; amount: string; unit: 1 | 60 | 1440; at: string; on: TriggerDraft; keep: boolean };

const KINDS: ReadonlyArray<readonly [Kind, string]> = [["daily", "정한 시각"], ["every", "주기"], ["once", "한 번"], ["event", "일이 생기면"]];
const UNITS = [{ value: "1", label: "분마다" }, { value: "60", label: "시간마다" }, { value: "1440", label: "일마다" }];
/** 월요일부터 보인다. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];
const two = (value: number) => String(value).padStart(2, "0");
/** `datetime-local` 칸의 값(이 PC의 시간대). */
const localText = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`; };

/** room은 대화방 예약에서 안건을 살필 방의 기본값이다. */
export function draftOf(schedule?: BotScheduleView, room: TriggerDraft["room"] = null): Draft {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const base: Draft = { title: "", text: "", kind: "daily", time: "09:00", days: [], amount: "1", unit: 60, at: localText(tomorrow.getTime()), on: triggerDraft(undefined, room), keep: false };
  if (!schedule) return base;
  const { rule } = schedule;
  const said = { ...base, title: schedule.title, text: schedule.text, keep: schedule.keep, kind: rule.kind };
  if (rule.kind === "daily") return { ...said, time: rule.time, days: rule.days };
  if (rule.kind === "once") return { ...said, at: localText(rule.at) };
  if (rule.kind === "event") return { ...said, on: triggerDraft(rule.on, room) };
  const unit = rule.minutes % 1440 === 0 ? 1440 : rule.minutes % 60 === 0 ? 60 : 1;
  return { ...said, unit, amount: String(rule.minutes / unit) };
}

/** 화면에 적은 때를 규칙으로. 아직 다 적지 않았으면 null이다. */
export function ruleOf(draft: Draft): BotScheduleRule | null {
  if (draft.kind === "daily") return /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time) ? { kind: "daily", time: draft.time, days: [...draft.days].sort((a, b) => a - b) } : null;
  if (draft.kind === "once") { const at = new Date(draft.at).getTime(); return Number.isFinite(at) ? { kind: "once", at } : null; }
  if (draft.kind === "event") { const on = triggerOf(draft.on); return on && { kind: "event", on }; }
  const minutes = Number(draft.amount) * draft.unit;
  return Number.isInteger(minutes) && minutes >= MIN_BOT_SCHEDULE_MINUTES && minutes <= MAX_BOT_SCHEDULE_MINUTES ? { kind: "every", minutes } : null;
}

/** 일을 기다리는 예약의 지금 상태. 한도나 실패로 쉬고 있으면 언제 다시 시작하는지도 적는다. */
const waitingText = (item: BotScheduleView) => (!item.enabled ? "꺼짐" : !item.waiting?.count ? "기다리는 중" : `모인 일 ${item.waiting.count}건${item.waiting.resumeAt ? ` · ${botScheduleTimeLabel(item.waiting.resumeAt)}에 다시` : ""}`);
/** 예약 한 줄의 지금 상태: 도는 중, 다음 시각, 끝남, 꺼짐. */
export const scheduleStateText = (item: BotScheduleView) => (item.running ? "지금 답하는 중" : item.rule.kind === "event" ? waitingText(item) : item.nextAt !== null ? (item.rule.kind === "once" ? "기다리는 중" : `다음 ${botScheduleTimeLabel(item.nextAt)}`) : item.rule.kind === "once" && item.lastAt !== null ? "마침" : "꺼짐");

/** 봇 설정의 「예약」: 정한 때에 봇에게 말을 보낸다. 답은 예약마다 하나인 채팅에 쌓인다(대화방 예약은 그 방에 쌓인다). */
export function SchedulePanel({ bot, onOpenChat }: { bot: NativeBotView; onOpenChat?: (threadId: string) => void }) {
  const [items, setItems] = useState<BotScheduleView[] | null>(null);
  const [editing, setEditing] = useState<BotScheduleView | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<BotScheduleView | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const api = useNativeBots.getState();

  useEffect(() => {
    let alive = true;
    const load = () => api.schedules(bot.id).then((list) => { if (alive) setItems(list); }).catch((error) => { if (alive) { setItems((current) => current ?? []); setProblem(errorText(error)); } });
    void load();
    // 열어 둔 동안 다음 시각과 「도는 중」이 바뀐다.
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 5_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [api, bot.id]);

  async function act(id: string, action: () => Promise<BotScheduleView>) {
    setBusy(id); setProblem(null);
    try { const next = await action(); setItems((current) => current?.map((item) => (item.id === next.id ? next : item)) ?? null); }
    catch (error) { setProblem(errorText(error)); } finally { setBusy(null); }
  }
  async function remove() {
    if (!removing) return;
    try { setItems(await api.removeSchedule(bot.id, removing.id)); } catch (error) { setProblem(errorText(error)); }
  }

  if (editing) return <ScheduleForm bot={bot} schedule={editing === "new" ? undefined : editing} onCancel={() => setEditing(null)}
    onSaved={(saved) => { setItems((current) => (current?.some((item) => item.id === saved.id) ? current.map((item) => (item.id === saved.id ? saved : item)) : [...(current ?? []), saved])); setEditing(null); }} />;

  return <div className="botset-body" id="botset-panel-schedules" role="tabpanel" aria-labelledby="botset-tab-schedules">
    <div className="botset-scroll">
      <section className="botset-card" aria-label="예약 목록">
        {items === null ? <p className="botset-empty">불러오는 중…</p>
          : items.length === 0 ? <div className="botset-schedule-empty"><span><CalendarClock aria-hidden="true" /></span><strong>아직 예약이 없습니다</strong></div>
          : items.map((item) => <article key={item.id} className="botset-schedule" data-off={item.enabled ? undefined : ""} aria-label={item.title}>
            <span className="botset-schedule-icon" aria-hidden="true"><CalendarClock /></span>
            <div className="botset-schedule-main">
              <strong data-tooltip={item.title}>{item.title}</strong>
              <div className="botset-schedule-when"><b>{botScheduleRuleLabel(item.rule)}</b>
                <span>{scheduleStateText(item)}</span>
                {item.room && <span>대화방 「{item.room.name || "이름 없음"}」{item.room.target === "host" ? "의 매니저에게" : "에서"}</span>}
                {item.lastAt !== null && !item.running && <span>마지막 {relativeTime(new Date(item.lastAt).toISOString())}</span>}
                {item.keep && !item.room && <span>이어 가기</span>}</div>
              {item.text !== item.title && <p className="botset-schedule-said">{item.text}</p>}
              {item.lastError && <p className="botset-problem"><AlertTriangle aria-hidden="true" />{item.lastError}</p>}
            </div>
            <div className="botset-schedule-side">
              <label className="planner-switch"><input type="checkbox" role="switch" checked={item.enabled} disabled={busy === item.id} aria-label={`${item.title} 켜기`}
                onChange={(event) => { const enabled = event.target.checked; void act(item.id, () => api.updateSchedule(bot.id, item.id, { enabled })); }} /><span aria-hidden="true" /></label>
            </div>
            <div className="botset-schedule-tools">
              <Button type="button" size="xs" variant="ghost" disabled={busy === item.id || item.running || !bot.enabled} onClick={() => void act(item.id, () => api.runSchedule(bot.id, item.id))}>
                {item.running ? <LoaderCircle className="botset-spin" aria-hidden="true" /> : <Play aria-hidden="true" />}지금 실행</Button>
              {item.room ? <Button type="button" size="xs" variant="ghost" onClick={() => void openApp("messenger", { room: item.room!.id })}><MessagesSquare aria-hidden="true" />대화방 보기</Button>
                : item.threadId && onOpenChat && <Button type="button" size="xs" variant="ghost" onClick={() => onOpenChat(item.threadId!)}><MessageSquare aria-hidden="true" />채팅 보기</Button>}
              <Button type="button" size="icon-xs" variant="ghost" aria-label="고치기" title="고치기" onClick={() => setEditing(item)}><Pencil aria-hidden="true" /></Button>
              <Button type="button" size="icon-xs" variant="ghost" data-danger="" aria-label="지우기" title="지우기" onClick={() => setRemoving(item)}><Trash2 aria-hidden="true" /></Button>
            </div>
          </article>)}
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      <Button type="button" ref={addRef} size="sm" disabled={items === null || items.length >= MAX_BOT_SCHEDULES} onClick={() => setEditing("new")}><Plus aria-hidden="true" />새 예약</Button>
    </div>
    <ConfirmDialog open={Boolean(removing)} title="이 예약을 지울까요?" confirmLabel="지우기" description={<>「{removing?.title}」 예약을 지웁니다. 지난 답이 든 채팅은 남습니다.</>}
      onConfirm={() => void remove()} onClose={() => setRemoving(null)} onCloseFocus={() => addRef.current?.focus()} />
  </div>;
}

function ScheduleForm({ bot, schedule, onCancel, onSaved }: { bot: NativeBotView; schedule?: BotScheduleView; onCancel: () => void; onSaved: (schedule: BotScheduleView) => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(schedule));
  const [saving, setSaving] = useState(false);
  const initial = useRef(draft);
  useBotDraft(draft !== initial.current, saving);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<Draft>) => { setDraft((current) => ({ ...current, ...patch })); setProblem(null); };
  const rule = useMemo(() => ruleOf(draft), [draft]);
  const ready = Boolean(draft.text.trim() && rule && botScheduleAhead(rule) && !saving);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!ready || !rule) return;
    setSaving(true); setProblem(null);
    const input = { title: draft.title.trim(), text: draft.text.trim(), rule, keep: draft.keep };
    try {
      const api = useNativeBots.getState();
      // 끝난 예약(한 번)의 때를 고쳐 저장하면 다시 켠다.
      onSaved(schedule ? await api.updateSchedule(bot.id, schedule.id, { ...input, ...(schedule.enabled ? {} : { enabled: true }) }) : await api.createSchedule(bot.id, { ...input, enabled: true }));
    } catch (error) { setProblem(errorText(error)); setSaving(false); }
  }

  return <form className="botset-body" id="botset-panel-schedules" role="tabpanel" aria-labelledby="botset-tab-schedules" onSubmit={(event) => void submit(event)}>
    <div className="botset-scroll">
      <section className="botset-card" aria-label={schedule ? "예약 고치기" : "새 예약"}>
        <ScheduleFields draft={draft} set={set} />
        {!schedule?.room && <Row label="이어 가기">
          <label className="planner-switch"><input type="checkbox" role="switch" checked={draft.keep} aria-label="이어 가기" onChange={(event) => set({ keep: event.target.checked })} /><span aria-hidden="true" /></label>
        </Row>}
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="planner-dialog-spacer" />
      <Button type="button" variant="outline" size="sm" onClick={onCancel}>취소</Button>
      <Button type="submit" size="sm" disabled={!ready}>{schedule ? "저장" : "예약 만들기"}</Button>
    </div>
  </form>;
}

/** 예약의 칸들: 시킬 말, 이름, 언제. 봇 설정의 예약과 대화방 예약이 함께 쓴다. */
export function ScheduleFields({ draft, set, said = "예: 업무 보드를 보고 오늘 할 일 세 가지를 골라 까닭과 함께 알려 줘" }: { draft: Draft; set: (patch: Partial<Draft>) => void; said?: string }) {
  const rule = useMemo(() => ruleOf(draft), [draft]);
  const next = rule ? nextBotScheduleTime(rule, Date.now()) : null;
  return <>
        <Row label="시킬 말" htmlFor="botset-schedule-text">
          <Textarea id="botset-schedule-text" className="botset-said" value={draft.text} maxLength={MAX_BOT_SCHEDULE_TEXT} autoFocus required placeholder={said}
            onChange={(event) => set({ text: event.target.value })} />
        </Row>
        <Row label="이름" htmlFor="botset-schedule-title">
          <Input id="botset-schedule-title" value={draft.title} maxLength={MAX_BOT_SCHEDULE_TITLE} placeholder="예: 아침 정리" autoComplete="off" onChange={(event) => set({ title: event.target.value })} />
        </Row>
        <Row label="언제">
          <div className="botset-when">
            <div className="planner-segment planner-segment-fill" role="radiogroup" aria-label="언제">
              {KINDS.map(([kind, label]) => <button key={kind} type="button" role="radio" aria-checked={draft.kind === kind} onClick={() => set({ kind })}>{label}</button>)}
            </div>
            <div className="botset-when-row">
              {draft.kind === "daily" ? <>
                <Input type="time" aria-label="시각" value={draft.time} required onChange={(event) => set({ time: event.target.value })} />
                <div className="botset-days" role="group" aria-label="요일 (고르지 않으면 매일)">
                  {DAYS.map((day) => <button key={day} type="button" aria-pressed={draft.days.includes(day)} aria-label={`${WEEKDAY_LABELS[day]}요일`}
                    onClick={() => set({ days: draft.days.includes(day) ? draft.days.filter((item) => item !== day) : [...draft.days, day] })}>{WEEKDAY_LABELS[day]}</button>)}
                </div>
              </> : draft.kind === "every" ? <>
                <Input type="number" aria-label="간격" min={1} value={draft.amount} required onChange={(event) => set({ amount: event.target.value })} />
                <BotSelect label="간격의 단위" value={String(draft.unit)} options={UNITS} onChange={(value) => set({ unit: Number(value) as Draft["unit"] })} />
              </> : draft.kind === "event" ? <TriggerFields draft={draft.on} set={(patch) => set({ on: { ...draft.on, ...patch } })} />
                : <Input type="datetime-local" aria-label="날짜와 시각" value={draft.at} required onChange={(event) => set({ at: event.target.value })} />}
            </div>
            <p className="botset-when-next" data-tone={rule && botScheduleAhead(rule) ? undefined : "warn"} role="status">
              {!rule ? (draft.kind === "event" ? (draft.on.type === "agenda" ? "열릴 때와 끝날 때 가운데 하나 이상을 골라 주세요." : "칸을 하나 이상 골라 주세요.") : draft.kind === "every" ? `${MIN_BOT_SCHEDULE_MINUTES}분부터 7일까지로 정해 주세요.` : "때를 정해 주세요.") : rule.kind === "event" ? `${botScheduleRuleLabel(rule)} · 한 시간에 ${MAX_EVENT_STARTS_PER_HOUR}번까지, 그동안 모인 일은 한 번에 보냅니다.` : next === null ? "이미 지난 시각입니다."
                : `${rule.kind === "once" ? "" : `${botScheduleRuleLabel(rule)} · `}${rule.kind === "once" ? "" : "첫 실행 "}${botScheduleTimeLabel(next)}${rule.kind === "once" ? "에 한 번 실행" : ""}`}</p>
          </div>
        </Row>
  </>;
}
