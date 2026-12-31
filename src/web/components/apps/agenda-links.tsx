import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Dialog } from "radix-ui";
import { ArrowLeft, Bot, Check, CircleCheckBig, CircleDot, MessagesSquare, Plus, X } from "lucide-react";
import type { ChatRoom, ChatRoomLinkKind, ChatRoomLinked } from "@relay/core";
import { Button } from "../ui/button";
import { PickerDialog, PlannerSelect } from "./planner-common";
import { openApp } from "../../lib/app-intent";
import { botNamesOf, useAgendaLinks, useAgendasOf, useAgendaWatch } from "../../lib/agenda-links";
import { useMessenger } from "../../lib/messenger";
import { sizable } from "../desktop/panel-size";

/* Task·메모·일정 화면에 함께 쓰는 「관련 안건」: 이 자료를 이은 Messenger 안건과 담당 봇을 보이고, 안건에 잇고 푼다. */

type Target = { kind: ChatRoomLinkKind; id: string; title: string };
const why = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
const NO_BOT = "없음";
/** 담당으로 고를 수 있는 봇. 지금 담당이 방에서 빠졌거나 지워졌어도 그 이름은 보인다. */
const botOptions = (room: ChatRoom | undefined, now?: { botId: string; name: string }) => {
  const bots = (room?.bots ?? []).filter((bot) => !bot.missing).map((bot) => ({ value: bot.botId, label: bot.name }));
  return [...bots, ...(now && !bots.some((bot) => bot.value === now.botId) ? [{ value: now.botId, label: now.name }] : [])];
};

/** 관련 안건의 목록과 「안건에 잇기」. 대화방이 없는 저장소에서는 frame이 두르는 이름표까지 그리지 않는다. */
export function AgendaField({ target, frame }: { target: Target; frame?: (field: ReactNode) => ReactNode }) {
  useAgendaWatch();
  const supported = useAgendaLinks((state) => state.supported);
  const linked = useAgendasOf(target.kind, target.id);
  const rooms = useMessenger((state) => state.rooms);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const some = linked.length > 0;
  // 담당을 고르려면 방의 봇을 알아야 한다.
  useEffect(() => { if (some) void useMessenger.getState().refresh(); }, [some]);
  if (!supported) return null;
  const act = async (work: () => Promise<void>) => { setBusy(true); setIssue(null); try { await work(); } catch (error) { setIssue(why(error)); } finally { setBusy(false); } };
  const field = <div className="agenda-links" data-busy={busy || undefined}>
    {some && <ul className="agenda-link-list" aria-label="관련 주제">
      {linked.map((item) => <li key={item.agenda.id} className="agenda-link" data-state={item.agenda.state}>
        <button type="button" className="agenda-link-open" data-tooltip={`Messenger에서 「${item.room.name}」 열기`} onClick={() => void openApp("messenger", { room: item.room.id })}>
          {item.agenda.state === "open" ? <CircleDot aria-hidden="true" /> : <CircleCheckBig aria-hidden="true" />}
          <span className="agenda-link-text"><strong>#{item.agenda.number} {item.agenda.title}</strong><small>{item.room.name}{item.agenda.state === "done" ? " · 끝남" : ""}</small></span>
        </button>
        <span className="agenda-link-role" aria-hidden="true">담당</span>
        <PlannerSelect className="agenda-link-bot" ariaLabel={`주제 #${item.agenda.number}에서 이 자료의 담당 봇`} allLabel={NO_BOT} value={item.link.bot?.botId ?? ""}
          options={botOptions(rooms.find((room) => room.id === item.room.id), item.link.bot)}
          onValueChange={(bot) => void act(() => useAgendaLinks.getState().link(item.room.id, item.agenda.id, { ...target, bot: bot || null }))} />
        <button type="button" className="agenda-link-remove" aria-label={`주제 #${item.agenda.number} ${item.agenda.title}에서 빼기`} data-tooltip="이 주제에서 빼기" disabled={busy}
          onClick={() => void act(() => useAgendaLinks.getState().unlink(item.room.id, item.agenda.id, { kind: target.kind, id: target.id }))}><X aria-hidden="true" /></button>
      </li>)}
    </ul>}
    <Button type="button" size="xs" variant="outline" className="planner-attach" onClick={() => { setIssue(null); setPicking(true); }}><MessagesSquare aria-hidden="true" />주제에 잇기</Button>
    {issue && <p className="cal-error" role="alert">{issue}</p>}
    <AgendaPicker open={picking} target={target} linked={linked} onClose={() => setPicking(false)} />
  </div>;
  return <>{frame ? frame(field) : field}</>;
}

/** 대화방을 고르고 그 방의 안건을 고른다. 방이 하나뿐이면 바로 안건부터 보인다. 이 자료의 이름으로 새 안건을 열어 이을 수도 있다. */
function AgendaPicker({ open, target, linked, onClose }: { open: boolean; target: Target; linked: readonly ChatRoomLinked[]; onClose: () => void }) {
  const rooms = useMessenger((state) => state.rooms);
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [bot, setBot] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  useEffect(() => { if (open) { setPicked(null); setQuery(""); setBot(""); setIssue(null); void useMessenger.getState().refresh(); } }, [open]);
  const id = picked ?? (rooms.length === 1 ? rooms[0]!.id : null), room = rooms.find((item) => item.id === id);
  const detail = useMessenger((state) => (id ? state.details[id] : undefined));
  useEffect(() => { if (open && id) void useMessenger.getState().load(id); }, [open, id]);
  const words = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const hit = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const tie = async (agenda: string) => useAgendaLinks.getState().link(id!, agenda, { ...target, bot: bot || null });
  const run = async (work: () => Promise<void>) => { setBusy(true); setIssue(null); try { await work(); onClose(); } catch (error) { setIssue(why(error)); } finally { setBusy(false); } };
  const start = async () => {
    const title = Array.from(target.title.replace(/\s+/g, " ").trim()).slice(0, 120).join("") || "새 주제";
    if (!await useMessenger.getState().openAgenda(id!, title)) {
      const reason = useMessenger.getState().notice;
      useMessenger.getState().say(null);
      throw new Error(reason ?? "주제를 열지 못했습니다.");
    }
    await tie(useMessenger.getState().details[id!]!.agendas.at(-1)!.id);
  };
  const agendas = [...(detail?.agendas ?? [])].sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || b.number - a.number).filter((agenda) => hit(`#${agenda.number} ${agenda.title}`));
  const shown = rooms.filter((item) => hit(`${item.name} ${item.space?.name ?? ""}`));
  return <PickerDialog open={open} title="주제에 잇기" placeholder={id ? "주제 검색" : "대화방 검색"} onClose={onClose} query={query} setQuery={setQuery} head={id && room ? <div className="agenda-picker-head">
    {rooms.length > 1 && <Button type="button" variant="ghost" size="icon-xs" aria-label="다른 대화방 고르기" onClick={() => { setPicked(null); setQuery(""); setBot(""); }}><ArrowLeft aria-hidden="true" /></Button>}
    <strong data-tooltip={room.name}>{room.name}</strong>
    <span className="agenda-link-role" aria-hidden="true">담당</span>
    <PlannerSelect ariaLabel="담당 봇" allLabel={NO_BOT} value={bot} options={botOptions(room)} onValueChange={setBot} />
    {issue && <p className="cal-error" role="alert">{issue}</p>}
  </div> : undefined}>
    {!id ? shown.length ? shown.map((item) => <button key={item.id} type="button" role="option" aria-selected={false} className="planner-picker-item" data-id={item.id} onClick={() => { setPicked(item.id); setQuery(""); }}>
      <MessagesSquare aria-hidden="true" />
      <span className="planner-picker-text"><span className="planner-picker-label">{item.name}</span><span className="planner-picker-meta">{[item.space?.name, `열린 주제 ${item.openAgendas}개`].filter(Boolean).join(" · ")}</span></span>
    </button>) : <p className="planner-picker-empty">{rooms.length ? "찾는 대화방이 없습니다." : "대화방이 없습니다. Messenger에서 먼저 만드세요."}</p>
    : <>
      {!words.length && <button type="button" role="option" aria-selected={false} className="planner-picker-item" disabled={busy || !detail} onClick={() => void run(start)}>
        <Plus aria-hidden="true" /><span className="planner-picker-text"><span className="planner-picker-label">새 주제를 열어 잇기</span><span className="planner-picker-meta">{target.title.trim() || "새 주제"}</span></span>
      </button>}
      {agendas.map((agenda) => {
        const already = linked.some((item) => item.agenda.id === agenda.id);
        return <button key={agenda.id} type="button" role="option" aria-selected={already} className="planner-picker-item" data-id={agenda.id} disabled={already || busy} onClick={() => void run(() => tie(agenda.id))}>
          {agenda.state === "open" ? <CircleDot aria-hidden="true" /> : <CircleCheckBig aria-hidden="true" />}
          <span className="planner-picker-text"><span className="planner-picker-label">#{agenda.number} {agenda.title}</span><span className="planner-picker-meta">{[agenda.state === "open" ? "진행 중" : "끝남", agenda.links.length ? `이은 자료 ${agenda.links.length}개` : ""].filter(Boolean).join(" · ")}</span></span>
          {already && <Check aria-hidden="true" className="planner-picker-check" />}
        </button>;
      })}
      {words.length > 0 && !agendas.length && <p className="planner-picker-empty">찾는 주제가 없습니다.</p>}
    </>}
  </PickerDialog>;
}

/** 목록을 보이는 화면이 열려 있는 동안 연결을 맞춘다(창의 내용 안에 둔다). */
export function AgendaWatch() { useAgendaWatch(); return null; }

/** 목록과 카드에 붙는 작은 표시: 담당 봇의 이름, 없으면 안건의 수. */
export function AgendaMark({ kind, id }: { kind: ChatRoomLinkKind; id: string }) {
  const linked = useAgendasOf(kind, id);
  if (!linked.length) return null;
  const names = botNamesOf(linked), Icon = names.length ? Bot : MessagesSquare;
  return <span className="agenda-mark" data-tooltip={linked.map((item) => `${item.room.name} 주제 #${item.agenda.number} ${item.agenda.title}${item.link.bot ? ` · 담당 ${item.link.bot.name}` : ""}`).join("\n")}>
    <Icon aria-hidden="true" /><span>{names.length ? `${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}` : ""}` : `주제 ${linked.length}`}</span></span>;
}

/** 메모 막대의 단추. 누르면 관련 안건을 작은 창으로 연다. */
export function AgendaButton({ target }: { target: Target }) {
  useAgendaWatch();
  const supported = useAgendaLinks((state) => state.supported);
  const linked = useAgendasOf(target.kind, target.id);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  const names = botNamesOf(linked);
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><Button type="button" variant="ghost" size="xs" className="notes-agenda" aria-label={`관련 주제 ${linked.length}개`} title="이 메모를 이은 Messenger 주제와 담당 봇">
      <MessagesSquare aria-hidden="true" /><span>{linked.length ? `주제 ${linked.length}${names.length ? ` · ${names.join(", ")}` : ""}` : "관련 주제"}</span>
    </Button></Dialog.Trigger>
    <Dialog.Portal>
      <div className="confirm-overlay planner-picker-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("agenda-links")} className="planner-picker agenda-dialog material-menu" aria-describedby={undefined}>
        <div className="planner-picker-head">
          <Dialog.Title className="properties-title">관련 주제</Dialog.Title>
          <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
        </div>
        {!linked.length && <p className="agenda-dialog-empty">이 메모를 이은 주제가 없습니다. 주제에 이으면 그 방의 봇이 이 메모를 함께 봅니다.</p>}
        <AgendaField target={target} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
