import { useEffect } from "react";
import { AGENDA_STATES, leadLabel, MAX_EVENT_LEAD_MINUTES, TASK_STATUS_LABELS, TASK_STATUSES, type AgendaState, type BotScheduleTrigger, type TaskStatus } from "@relay/core";
import { useMessenger } from "../../lib/messenger";
import { BotSelect } from "./chat-bot-settings";
import { useProjects } from "./planner-common";

/* 예약의 「일이 생기면」: 정한 시각이 아니라 Task의 칸 이동, 안건의 열림·끝남, 일정 시작 N분 전에 봇을 깨운다. 봇 설정의 예약과 대화방 예약이 함께 쓴다. */

/** 화면에서 고르는 중인 값. 종류를 바꿔도 앞서 고른 것이 남는다. */
export type TriggerDraft = { type: BotScheduleTrigger["type"]; statuses: TaskStatus[]; project: string | null; states: AgendaState[]; room: { id: string; name: string } | null; before: number };

export function triggerDraft(on?: BotScheduleTrigger, room: TriggerDraft["room"] = null): TriggerDraft {
  const base: TriggerDraft = { type: "task", statuses: ["review"], project: null, states: ["done"], room, before: 10 };
  if (!on) return base;
  if (on.type === "task") return { ...base, type: "task", statuses: on.statuses, project: on.project };
  if (on.type === "agenda") return { ...base, type: "agenda", states: on.states, room: on.room };
  return { ...base, type: "calendar", before: on.before };
}

/** 아직 다 고르지 않았으면 null이다. */
export function triggerOf(draft: TriggerDraft): BotScheduleTrigger | null {
  if (draft.type === "task") return draft.statuses.length ? { type: "task", statuses: TASK_STATUSES.filter((status) => draft.statuses.includes(status)), project: draft.project } : null;
  if (draft.type === "agenda") return draft.states.length ? { type: "agenda", states: AGENDA_STATES.filter((state) => draft.states.includes(state)), room: draft.room } : null;
  return draft.before >= 0 && draft.before <= MAX_EVENT_LEAD_MINUTES ? { type: "calendar", before: draft.before } : null;
}

const LEADS = [0, 5, 10, 15, 30, 60, 120, 1_440];
const leadText = (minutes: number) => (minutes ? `${leadLabel(minutes)} 전` : "시작할 때");
const STATE_LABELS: Record<AgendaState, string> = { open: "열릴 때", done: "끝날 때" };
const toggled = <T,>(list: readonly T[], item: T) => (list.includes(item) ? list.filter((one) => one !== item) : [...list, item]);

function Chips<T extends string>({ label, items, picked, text, onToggle }: { label: string; items: readonly T[]; picked: readonly T[]; text: Record<T, string>; onToggle: (item: T) => void }) {
  return <div className="botset-chips" role="group" aria-label={label}>
    {items.map((item) => <button key={item} type="button" aria-pressed={picked.includes(item)} onClick={() => onToggle(item)}>{text[item]}</button>)}
  </div>;
}

export function TriggerFields({ draft, set }: { draft: TriggerDraft; set: (patch: Partial<TriggerDraft>) => void }) {
  const rooms = useMessenger((state) => state.rooms), supported = useMessenger((state) => state.supported), projects = useProjects();
  useEffect(() => { void useMessenger.getState().refresh(); }, []);
  const types = [{ value: "task", label: "Task가 옮겨지면" }, ...(supported || draft.type === "agenda" ? [{ value: "agenda", label: "주제가 열리거나 끝나면" }] : []), { value: "calendar", label: "일정이 다가오면" }];
  const projectOptions = [{ value: "", label: "모든 프로젝트" }, ...[...new Set([...projects, ...(draft.project ? [draft.project] : [])])].map((name) => ({ value: name, label: name }))];
  const roomOptions = [{ value: "", label: "모든 대화방" }, ...rooms.map((room) => ({ value: room.id, label: room.name })), ...(draft.room && !rooms.some((room) => room.id === draft.room!.id) ? [{ value: draft.room.id, label: draft.room.name || "이름 없음" }] : [])];
  const leads = [...new Set([...LEADS, draft.before])].sort((a, b) => a - b).map((minutes) => ({ value: String(minutes), label: leadText(minutes) }));
  return <>
    <BotSelect label="어떤 일" className="botset-trigger-type" value={draft.type} options={types} onChange={(value) => set({ type: value as TriggerDraft["type"] })} />
    {draft.type === "task" ? <>
      <Chips label="옮겨진 칸" items={TASK_STATUSES} picked={draft.statuses} text={TASK_STATUS_LABELS} onToggle={(status) => set({ statuses: toggled(draft.statuses, status) })} />
      <BotSelect label="프로젝트" className="botset-trigger-scope" value={draft.project ?? ""} options={projectOptions} onChange={(value) => set({ project: value || null })} />
    </> : draft.type === "agenda" ? <>
      <Chips label="주제" items={AGENDA_STATES} picked={draft.states} text={STATE_LABELS} onToggle={(state) => set({ states: toggled(draft.states, state) })} />
      <BotSelect label="대화방" className="botset-trigger-scope" value={draft.room?.id ?? ""} options={roomOptions}
        onChange={(value) => set({ room: value ? { id: value, name: roomOptions.find((item) => item.value === value)?.label ?? "" } : null })} />
    </> : <BotSelect label="얼마 전에" className="botset-trigger-scope" value={String(draft.before)} options={leads} onChange={(value) => set({ before: Number(value) })} />}
  </>;
}
