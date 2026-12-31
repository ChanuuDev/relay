import { useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { ArrowRight, ChevronDown, RefreshCw, TriangleAlert } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, type ChatExcluded, type ChatPreviewResponse, type NativeBotEngine } from "@relay/core";
import { Button } from "../ui/button";
import { useChat } from "../../lib/chat";
import { activeEngineOf, useRoute, type RouteReview } from "../../lib/chat-route";
import { nativeBotId, useNativeBots } from "../../lib/native-bots";
import { EngineMark, SCOPE_LABELS, ScopePicker } from "./chat-agent-select";
import { BotProfile } from "./bot-profile";
import { sizable } from "../desktop/panel-size";

/* 앞 대화를 새 에이전트(회사·계정)에 넘기기 전에 무엇이 넘어가는지 보여 주고 확인받는 창. 닫거나 취소하면 아무것도 보내지 않고 쓰던 글도 그대로 둔다. */

const count = (value: number) => value.toLocaleString("ko-KR");
export const excludedText = (items: readonly ChatExcluded[]) => items.map((item) => `${item.reason} ${count(item.count)}개`).join(" · ");

function summaryOf(preview: ChatPreviewResponse, label: string): string {
  if (!preview.fresh) return `${label}의 대화를 그대로 이어 갑니다. 새로 넘기는 말은 없습니다.`;
  if (!preview.includedCount) return `앞 대화를 넘기지 않고 ${label}에서 새로 시작합니다.`;
  return `이 채팅의 말 ${count(preview.includedCount)}개(${count(preview.charCount)}자)를 골라 ${label}에게 넘깁니다.`;
}

export function HandoffPreview({ onClosed }: { onClosed: () => void }) {
  const review = useRoute((state) => state.review);
  // 닫히는 동안에도 내용이 남아 있게 마지막 것을 들고 있는다.
  const last = useRef<RouteReview | null>(null);
  if (review) last.current = review;
  return <Dialog.Root open={Boolean(review)} onOpenChange={(open) => { if (!open) useRoute.getState().cancel(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      {last.current && <PreviewBody review={review ?? last.current} onClosed={onClosed} />}
    </Dialog.Portal>
  </Dialog.Root>;
}

function PreviewBody({ review, onClosed }: { review: RouteReview; onClosed: () => void }) {
  const { threadId, request, preview, busy, error } = review;
  const thread = useChat((state) => state.details[threadId]?.thread ?? state.threads.find((item) => item.id === threadId));
  const bot = useNativeBots((state) => state.items.find((item) => item.id === nativeBotId(thread?.targetId)));
  const [choosing, setChoosing] = useState(false);
  const [reading, setReading] = useState(false);
  const send = useRef<HTMLButtonElement>(null);
  // 창을 띄운 그 Enter가 이어서 눌려 곧바로 보내지지 않게, 잠깐 뒤부터 받는다.
  const armed = useRef(false);
  useEffect(() => { const timer = window.setTimeout(() => { armed.current = true; }, 300); return () => window.clearTimeout(timer); }, []);
  // 스페이스의 채팅에서 다른 봇에게 넘기면 에이전트가 같아도 상대가 바뀐다. 그때는 봇의 이름으로 묻는다.
  const nextId = request.target.botId, changing = Boolean(thread?.spaceId && nextId && nextId !== nativeBotId(thread.targetId));
  const nextName = useChat((state) => (changing ? state.targets[threadId]?.data?.bots?.find((item) => item.botId === nextId)?.name : undefined));
  const nextBot = useNativeBots((state) => (changing ? state.items.find((item) => item.id === nextId) : undefined));
  const from: NativeBotEngine = thread ? activeEngineOf(thread, bot) : request.target.engine, to = request.target.engine;
  const label = (changing && (nextName ?? nextBot?.name)) || NATIVE_BOT_ENGINE_LABELS[to];
  const switching = from !== to || changing;
  const left = preview?.fresh ? excludedText(preview.excludedReasons) : "";

  return <Dialog.Content {...sizable("chat-handoff")} className="chat-handoff material-menu" aria-describedby="chat-handoff-summary" aria-busy={busy ? true : undefined}
    onOpenAutoFocus={(event) => { event.preventDefault(); send.current?.focus(); }} onCloseAutoFocus={(event) => { event.preventDefault(); onClosed(); }}>
    <div className="chat-handoff-head">
      <div className="chat-handoff-marks" aria-hidden="true">{changing
        ? <><BotProfile id={bot?.id} engine={from} size={34} /><ArrowRight /><BotProfile id={nextId} engine={to} size={34} /></>
        : <>{switching && <><EngineMark engine={from} size={34} /><ArrowRight /></>}<EngineMark engine={to} size={34} /></>}</div>
      <Dialog.Title className="chat-handoff-title">{switching ? `${label}에게 이어서 맡길까요?` : "앞 대화를 다시 넘길까요?"}</Dialog.Title>
      <p id="chat-handoff-summary" className="chat-handoff-summary" role="status">{preview ? summaryOf(preview, label) : busy ? "넘길 내용을 고르는 중입니다…" : "넘길 내용을 만들지 못했습니다."}</p>
    </div>
    <div className="chat-handoff-body">
      {error && <p className="chat-handoff-warn" role="alert"><TriangleAlert aria-hidden="true" /><span>{error}</span></p>}
      {preview?.essentialClipped && <p className="chat-handoff-warn"><TriangleAlert aria-hidden="true" /><span>첫 요청이나 고정한 말이 길어 앞뒤만 남겼습니다. 빠지면 안 되는 조건은 이번 말에 다시 적어 주세요.</span></p>}
      <section className="chat-handoff-card">
        <button type="button" className="chat-handoff-row" aria-expanded={choosing} disabled={busy === "send"} onClick={() => setChoosing(!choosing)}><span>앞 대화</span><b>{SCOPE_LABELS[request.scope.mode]}</b><ChevronDown aria-hidden="true" /></button>
        {choosing && <ScopePicker threadId={threadId} value={request.scope} onChange={(scope) => void useRoute.getState().setScope(scope)} />}
        {preview && preview.excerpt && <>
          <button type="button" className="chat-handoff-row" aria-expanded={reading} onClick={() => setReading(!reading)}><span>넘기는 글</span><b>{reading ? "접기" : "읽어 보기"}</b><ChevronDown aria-hidden="true" /></button>
          {reading && <pre className="chat-handoff-excerpt" tabIndex={0} aria-label="넘기는 글">{preview.excerpt}</pre>}
        </>}
        <p className="chat-handoff-row" data-plain=""><span>넘기지 않는 것</span><em>첨부 원본과 도구 출력{left ? ` · ${left}` : ""}</em></p>
      </section>
      {Boolean(preview?.notes.length) && <section className="chat-handoff-notes"><h3>{label}에서 달라지는 점</h3><ul>{preview!.notes.map((note) => <li key={note}>{note}</li>)}</ul></section>}
      <p className="chat-handoff-foot">넘긴 글은 {label} 쪽에 전해지며 되돌려 받을 수 없습니다. 파일과 작업 폴더는 옮기지 않습니다.</p>
    </div>
    <div className="chat-handoff-actions">
      <Dialog.Close asChild><Button type="button" variant="outline" disabled={busy === "send"}>취소</Button></Dialog.Close>
      {preview || busy ? <Button ref={send} type="button" disabled={!preview || Boolean(busy)} onClick={() => { if (armed.current) void useRoute.getState().confirm(); }}>{busy === "send" ? "보내는 중…" : "보내기"}</Button>
        : <Button type="button" onClick={() => void useRoute.getState().setScope(request.scope)}><RefreshCw aria-hidden="true" />다시 만들기</Button>}
    </div>
  </Dialog.Content>;
}
