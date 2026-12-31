import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { AlertTriangle, CalendarClock, Crown, LoaderCircle, MapPinCheck, Pencil, Play, Plus, Trash2, X } from "lucide-react";
import { botScheduleAhead, botScheduleRuleLabel, MAX_BOT_SCHEDULES, relativeTime } from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import type { ChatRoom } from "../../lib/messenger";
import { errorText, useNativeBots, type BotScheduleView } from "../../lib/native-bots";
import { roomSchedules, scheduleMoved, scheduleRoom } from "../../lib/room-schedules";
import { BotSelect, Row } from "./chat-bot-settings";
import { draftOf, ruleOf, ScheduleFields, scheduleStateText, type ScheduleDraft } from "./chat-bot-schedules";
import { sizable } from "../desktop/panel-size";

/* 대화방 예약: 정한 때에 이 방의 매니저나 방의 한 봇에게 말을 보낸다. 답은 방에 쌓이고, 사용자가 자리에 없어도 허락된 범위에서 일한다. */

const HOST = "host";
const canReceive = (bot: ChatRoom["bots"][number]) => !bot.missing && !bot.unplaced && bot.enabled;

export function RoomSchedulesDialog({ room, open, onClose }: { room: ChatRoom; open: boolean; onClose: () => void }) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("room-schedules")} className="planner-dialog botset msgr-schedules material-menu" aria-describedby={undefined}>
        <div className="planner-dialog-head botset-head">
          <span className="chat-space-mark" aria-hidden="true"><CalendarClock /></span>
          <Dialog.Title className="properties-title">대화방 예약<small>{room.name}</small></Dialog.Title>
          <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
        </div>
        {open && <RoomSchedules room={room} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function RoomSchedules({ room }: { room: ChatRoom }) {
  const [items, setItems] = useState<BotScheduleView[] | null>(null);
  const [editing, setEditing] = useState<BotScheduleView | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<BotScheduleView | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const bots = useNativeBots((state) => state.items);
  const names = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots]);
  const host = room.bots.find((bot) => bot.host) ?? null;

  const load = useCallback(async () => {
    try { setItems(await roomSchedules(room.id)); } catch (error) { setItems((current) => current ?? []); setProblem(errorText(error)); }
  }, [room.id]);
  useEffect(() => {
    void useNativeBots.getState().refresh().then(load);
    // 열어 둔 동안 다음 시각과 「도는 중」이 바뀐다.
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 8_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function act(item: BotScheduleView, action: () => Promise<unknown>) {
    setBusy(item.id); setProblem(null);
    try { await action(); await load(); } catch (error) { setProblem(errorText(error)); } finally { setBusy(null); }
  }
  const api = useNativeBots.getState();
  const receiver = (item: BotScheduleView) => (item.room?.target === "host" ? `매니저${host ? ` ${host.name}` : ""}에게` : `${names.get(item.botId) ?? "봇"}에게`);

  if (editing) return <RoomScheduleForm room={room} schedule={editing === "new" ? undefined : editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />;

  return <div className="botset-body">
    <div className="botset-scroll">
      <section className="botset-card" aria-label="대화방 예약 목록">
        {items === null ? <p className="botset-empty">불러오는 중…</p>
          : items.length === 0 ? <div className="botset-schedule-empty"><span><CalendarClock aria-hidden="true" /></span><strong>아직 예약이 없습니다</strong>
            <span>정한 때나 정해 둔 일이 생겼을 때 매니저나 방의 한 봇에게 말을 보냅니다. 답은 이 방에 쌓입니다.</span></div>
          : items.map((item) => { const moved = scheduleMoved(item, room);
            return <article key={item.id} className="botset-schedule" data-off={item.enabled ? undefined : ""} data-schedule={item.id} aria-label={item.title}>
              <span className="botset-schedule-icon" aria-hidden="true">{item.room?.target === "host" ? <Crown /> : <CalendarClock />}</span>
              <div className="botset-schedule-main">
                <strong data-tooltip={item.title}>{item.title}</strong>
                <div className="botset-schedule-when"><b>{botScheduleRuleLabel(item.rule)}</b>
                  <span>{receiver(item)}</span>
                  <span>{scheduleStateText(item)}</span>
                  {item.lastAt !== null && !item.running && <span>마지막 {relativeTime(new Date(item.lastAt).toISOString())}</span>}</div>
                {item.text !== item.title && <p className="botset-schedule-said">{item.text}</p>}
                {moved ? <p className="botset-problem msgr-schedule-moved" role="status"><AlertTriangle aria-hidden="true" /><span>방의 스페이스나 작업 디렉토리가 바뀌었습니다. 지금 위치({room.space ? `${room.space.name}${room.space.workDirName ? ` / ${room.space.workDirName}` : ""}` : "스페이스 미지정"})에서 돌려도 되는지 확인해 주세요. 확인하기 전에는 돌지 않습니다.</span></p>
                  : item.lastError && <p className="botset-problem"><AlertTriangle aria-hidden="true" />{item.lastError}</p>}
              </div>
              <div className="botset-schedule-side">
                <label className="planner-switch"><input type="checkbox" role="switch" checked={item.enabled} disabled={busy === item.id} aria-label={`${item.title} 켜기`}
                  onChange={(event) => { const enabled = event.target.checked; void act(item, () => api.updateSchedule(item.botId, item.id, { enabled })); }} /><span aria-hidden="true" /></label>
              </div>
              <div className="botset-schedule-tools">
                {moved && <button type="button" data-primary="" disabled={busy === item.id} onClick={() => void act(item, () => api.updateSchedule(item.botId, item.id, { room: scheduleRoom(room, item.room!.target) }))}><MapPinCheck aria-hidden="true" />지금 위치로 확인</button>}
                <button type="button" disabled={busy === item.id || item.running || moved} onClick={() => void act(item, () => api.runSchedule(item.botId, item.id))}>
                  {item.running ? <LoaderCircle className="botset-spin" aria-hidden="true" /> : <Play aria-hidden="true" />}지금 실행</button>
                <button type="button" data-icon="" aria-label="고치기" data-tooltip="고치기" onClick={() => setEditing(item)}><Pencil aria-hidden="true" /></button>
                <button type="button" data-icon="" data-danger="" aria-label="지우기" data-tooltip="지우기" onClick={() => setRemoving(item)}><Trash2 aria-hidden="true" /></button>
              </div>
            </article>; })}
      </section>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="botset-foot-note">봇이 있는 PC의 Relay가 켜져 있을 때 돕니다</span>
      <span className="planner-dialog-spacer" />
      <Button type="button" ref={addRef} size="sm" disabled={items === null || !room.bots.some(canReceive)} onClick={() => setEditing("new")}><Plus aria-hidden="true" />새 예약</Button>
    </div>
    <ConfirmDialog open={Boolean(removing)} title="이 예약을 지울까요?" confirmLabel="지우기" description={<>「{removing?.title}」 예약을 지웁니다. 방에 쌓인 지난 답은 남습니다.</>}
      onConfirm={() => { const gone = removing; if (gone) void act(gone, () => api.removeSchedule(gone.botId, gone.id)); }} onClose={() => setRemoving(null)} onCloseFocus={() => addRef.current?.focus()} />
  </div>;
}

function RoomScheduleForm({ room, schedule, onCancel, onSaved }: { room: ChatRoom; schedule?: BotScheduleView; onCancel: () => void; onSaved: () => void }) {
  const host = room.bots.find((bot) => bot.host) ?? null;
  const [draft, setDraft] = useState<ScheduleDraft>(() => draftOf(schedule, { id: room.id, name: room.name }));
  // 받는 쪽: 매니저(그때의 매니저가 받는다)이거나 방의 한 봇.
  const [to, setTo] = useState<string>(() => (schedule ? (schedule.room?.target === "host" ? HOST : schedule.botId) : host && canReceive(host) ? HOST : room.bots.find(canReceive)?.botId ?? HOST));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<ScheduleDraft>) => { setDraft((current) => ({ ...current, ...patch })); setProblem(null); };
  const rule = useMemo(() => ruleOf(draft), [draft]);
  const options = [
    ...(host ? [{ value: HOST, label: `매니저 (${host.name})` }] : []),
    ...room.bots.filter((bot) => canReceive(bot) || bot.botId === to).map((bot) => ({ value: bot.botId, label: bot.host ? `${bot.name} (매니저가 바뀌어도 이 봇)` : bot.name })),
  ];
  const botId = to === HOST ? host?.botId ?? null : to;
  const ready = Boolean(draft.text.trim() && rule && botScheduleAhead(rule) && botId && !saving);

  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (!ready || !rule || !botId) return;
    setSaving(true); setProblem(null);
    const api = useNativeBots.getState();
    // 방의 세션은 늘 이어 가므로 이어 가기는 따로 고르지 않는다. 저장은 방의 지금 위치를 확인한 것으로 친다.
    const input = { title: draft.title.trim(), text: draft.text.trim(), rule, keep: true, room: scheduleRoom(room, to === HOST ? "host" : "bot") };
    try {
      if (!schedule) await api.createSchedule(botId, { ...input, enabled: true });
      else if (schedule.botId === botId) await api.updateSchedule(botId, schedule.id, { ...input, ...(schedule.enabled ? {} : { enabled: true }) });
      // 받는 봇을 바꾸면 예약을 그 봇의 것으로 새로 만들고 앞의 것을 지운다(예약은 봇마다 따로 있다).
      else { await api.createSchedule(botId, { ...input, enabled: true }); await api.removeSchedule(schedule.botId, schedule.id); }
      onSaved();
    } catch (error) { setProblem(errorText(error)); setSaving(false); }
  }

  return <form className="botset-body" onSubmit={(event) => void submit(event)}>
    <div className="botset-scroll">
      <section className="botset-card" aria-label={schedule ? "예약 고치기" : "새 예약"}>
        <Row label="받는 봇" hint="매니저는 직접 하거나 다른 봇에게 일을 나눕니다">
          {options.length ? <BotSelect label="받는 봇" value={to} options={options} onChange={(value) => { setTo(value); setProblem(null); }} /> : <span className="botset-empty-inline">이 방에 말을 받을 수 있는 봇이 없습니다.</span>}
        </Row>
        <ScheduleFields draft={draft} set={set} said="예: 밤사이 실패한 결제를 정리하고, 사람이 정할 것만 남겨 보고해 주세요" />
      </section>
      <p className="msgr-schedule-note">답은 「{room.name}」에 쌓입니다. 열린 주제가 있으면 그 주제에 잇고, 없으면 예약의 이름으로 주제를 엽니다. 스페이스나 작업 디렉토리를 바꾸면 다시 확인할 때까지 돌지 않습니다.</p>
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot">
      <span className="botset-foot-note">봇마다 {MAX_BOT_SCHEDULES}개까지</span>
      <span className="planner-dialog-spacer" />
      <Button type="button" variant="outline" size="sm" onClick={onCancel}>취소</Button>
      <Button type="submit" size="sm" disabled={!ready}>{schedule ? "저장" : "예약 만들기"}</Button>
    </div>
  </form>;
}
