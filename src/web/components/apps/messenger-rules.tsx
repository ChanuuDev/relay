import { useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { AlertTriangle, ArrowRightLeft, BookMarked, History, Pencil, Plus, RotateCcw, ScrollText, Trash2, X } from "lucide-react";
import { MAX_ROOM_RULE_TEXT, MAX_ROOM_RULES, type ChatRoomActor, type ChatRoomRule, type ChatRoomRuleKind } from "@relay/core";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useMessenger, type ChatRoom } from "../../lib/messenger";
import { agoOf } from "./chat-bots";
import { sizable } from "../desktop/panel-size";

/* 방의 봇 모두와 사용자가 함께 보는 글. 공통 지침은 사용자만, 결정사항은 봇도 적는다(`relay room decide`). 봇은 다음 차례의 말 앞에서 받는다.
   방의 스페이스를 바꾸면 앞에서 적은 글은 봇에게 건네지 않고, 여기서 「이 스페이스에서도 쓰기」로 넘긴 것만 건넨다. */

const KINDS: { kind: ChatRoomRuleKind; title: string; hint: string; placeholder: string; empty: string }[] = [
  { kind: "guide", title: "공통 지침", hint: "나만 고칩니다. 방의 모든 봇이 지킵니다.", placeholder: "예: 답은 한국어로 하고, 화면을 바꾸면 스크린샷으로 확인합니다", empty: "아직 공통 지침이 없습니다." },
  { kind: "decision", title: "결정사항", hint: "방에서 정해진 것입니다. 봇도 적습니다.", placeholder: "예: 결제 재시도는 세 번까지만 합니다", empty: "아직 정해진 것이 없습니다." },
];
const whoOf = (by: ChatRoomActor) => (by.kind === "user" ? "나" : by.kind === "bot" ? by.name : `예약 「${by.title}」`);
const textOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");

export function RoomRulesDialog({ room, rules, open, onClose }: { room: ChatRoom; rules: readonly ChatRoomRule[]; open: boolean; onClose: () => void }) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content {...sizable("room-rules")} className="planner-dialog botset msgr-schedules msgr-rules material-menu" aria-describedby={undefined}>
        <div className="planner-dialog-head botset-head">
          <span className="chat-space-mark" aria-hidden="true"><ScrollText /></span>
          <Dialog.Title className="properties-title">공통 지침·결정사항<small>{room.name}</small></Dialog.Title>
          <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
        </div>
        {open && <RoomRules room={room} rules={rules} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function RoomRules({ room, rules }: { room: ChatRoom; rules: readonly ChatRoomRule[] }) {
  const [editing, setEditing] = useState<{ id: string | null; kind: ChatRoomRuleKind; version?: number } | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ChatRoomRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const api = useMessenger.getState();
  const held = rules.filter((rule) => rule.held), full = rules.length >= MAX_ROOM_RULES;

  async function act(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true); setProblem(null);
    try { await action(); return true; } catch (error) { setProblem(textOf(error)); void api.load(room.id); return false; } finally { setBusy(false); }
  }
  async function save(text: string) {
    if (!editing) return;
    const { id, kind, version } = editing;
    if (await act(() => (id ? api.updateRule(room.id, id, { text, ...(version ? { expectedVersion: version } : {}) }) : api.addRule(room.id, { kind, text })))) setEditing(null);
  }

  const row = (rule: ChatRoomRule) => editing?.id === rule.id
    ? <li key={rule.id} className="msgr-rule" data-rule={rule.number}><RuleEditor label={`#${rule.number} 고치기`} value={rule.text} busy={busy} onSave={(text) => void save(text)} onCancel={() => setEditing(null)} /></li>
    : <li key={rule.id} className="msgr-rule" data-rule={rule.number} data-held={rule.held || undefined}>
      <p className="msgr-rule-text">{rule.text}</p>
      <p className="msgr-rule-meta"><span>#{rule.number}</span><span>{whoOf(rule.by)}</span>{rule.agenda !== null && <span>주제 #{rule.agenda}</span>}<span>{agoOf(rule.updatedAt)}{rule.history.length > 0 ? " 고침" : ""}</span></p>
      <div className="botset-schedule-tools">
        {rule.held && <button type="button" data-primary="" disabled={busy} onClick={() => void act(() => api.updateRule(room.id, rule.id, { carry: true, expectedVersion: rule.version }))}><ArrowRightLeft aria-hidden="true" />이 스페이스에서도 쓰기</button>}
        <button type="button" data-icon="" aria-label="고치기" data-tooltip="고치기" disabled={busy} onClick={() => { setEditing({ id: rule.id, kind: rule.kind, version: rule.version }); setProblem(null); }}><Pencil aria-hidden="true" /></button>
        {rule.history.length > 0 && <button type="button" aria-expanded={reading === rule.id} onClick={() => setReading((now) => (now === rule.id ? null : rule.id))}><History aria-hidden="true" />지난 글 {rule.history.length}</button>}
        <button type="button" data-icon="" data-danger="" aria-label="빼기" data-tooltip="빼기" disabled={busy} onClick={() => setRemoving(rule)}><Trash2 aria-hidden="true" /></button>
      </div>
      {reading === rule.id && <ul className="msgr-rule-history" aria-label={`#${rule.number}의 지난 글`}>
        {rule.history.map((item) => <li key={item.version}><p>{item.text}</p>
          <span>{whoOf(item.by)} · {agoOf(item.at)}</span>
          <button type="button" className="msgr-inline" disabled={busy} onClick={() => void act(() => api.updateRule(room.id, rule.id, { text: item.text, expectedVersion: rule.version })).then((ok) => { if (ok) setReading(null); })}><RotateCcw aria-hidden="true" />이 글로 되돌리기</button>
        </li>)}
      </ul>}
    </li>;

  return <div className="botset-body" ref={bodyRef} tabIndex={-1}>
    <div className="botset-scroll">
      {KINDS.map(({ kind, title, hint, placeholder, empty }) => {
        const shown = rules.filter((rule) => rule.kind === kind && !rule.held), adding = editing !== null && editing.id === null && editing.kind === kind;
        return <section key={kind} className="botset-card msgr-rule-card" data-kind={kind} aria-label={title}>
          <div className="botset-section-head msgr-rule-head">{kind === "guide" ? <ScrollText aria-hidden="true" /> : <BookMarked aria-hidden="true" />}<h3>{title}</h3><span>{hint}</span>
            <Button type="button" variant="ghost" size="xs" disabled={full || adding || busy} aria-label={`${title} 적기`} onClick={() => { setEditing({ id: null, kind }); setProblem(null); }}><Plus aria-hidden="true" />적기</Button></div>
          {adding && <RuleEditor label={`새 ${title}`} value="" placeholder={placeholder} busy={busy} onSave={(text) => void save(text)} onCancel={() => setEditing(null)} />}
          {shown.length > 0 ? <ul className="msgr-rule-list">{shown.map(row)}</ul> : !adding && <p className="msgr-rule-empty">{empty}</p>}
        </section>;
      })}
      {held.length > 0 && <section className="botset-card msgr-rule-card" data-kind="held" aria-label="앞 스페이스에서 적은 글">
        <div className="botset-section-head msgr-rule-head"><ArrowRightLeft aria-hidden="true" /><h3>앞 스페이스에서 적은 글</h3><span>지금은 봇에게 건네지 않습니다.</span></div>
        <ul className="msgr-rule-list">{held.map(row)}</ul>
      </section>}
      {problem && <p className="botset-problem" role="alert"><AlertTriangle aria-hidden="true" />{problem}</p>}
    </div>
    <div className="botset-foot"><span className="botset-foot-note">봇은 다음 차례부터 봅니다. 봇이 이 방에서 저마다 쌓은 기억은 Bots의 기억 탭에 있습니다.</span></div>
    <ConfirmDialog open={Boolean(removing)} title="이 글을 뺄까요?" confirmLabel="빼기" description={<>「{Array.from(removing?.text ?? "").slice(0, 60).join("")}」을(를) 뺍니다. 봇에게는 더는 따르지 않는다고 알립니다. 뺀 글은 방의 대화에 남습니다.</>}
      onConfirm={() => { const gone = removing; if (gone) void act(() => api.removeRule(room.id, gone.id, gone.version)); }} onClose={() => setRemoving(null)} onCloseFocus={() => bodyRef.current?.focus()} />
  </div>;
}

function RuleEditor({ label, value, placeholder, busy, onSave, onCancel }: { label: string; value: string; placeholder?: string; busy: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(value);
  const ready = Boolean(text.trim()) && text.trim() !== value && !busy;
  return <form className="msgr-rule-form" onSubmit={(event) => { event.preventDefault(); if (ready) onSave(text.trim()); }}>
    <Textarea autoFocus value={text} maxLength={MAX_ROOM_RULE_TEXT} rows={3} aria-label={label} placeholder={placeholder} onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && ready) { event.preventDefault(); onSave(text.trim()); } if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); onCancel(); } }} />
    <div><Button type="button" variant="outline" size="xs" onClick={onCancel}>취소</Button><Button type="submit" size="xs" disabled={!ready}>저장</Button></div>
  </form>;
}
