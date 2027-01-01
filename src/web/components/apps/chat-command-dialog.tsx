import { useRef } from "react";
import { Dialog } from "radix-ui";
import { Check } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, NATIVE_BOT_LEVEL_LABELS, type ChatContext } from "@relay/core";
import type { ChatTune } from "../../lib/chat";
import { effectiveEffort, type TuneChoice } from "../../lib/chat-tune";
import { EFFORT_LABELS, effortsOf, modelsKey, useNativeBots, type NativeBotView } from "../../lib/native-bots";
import { Button } from "../ui/button";

export type CommandPanel = { pick: TuneChoice | "status"; task?: string };
const titles = { persistent: "지속 모드를 지원하는 모델", model: "모델 선택", effort: "추론 강도 선택", status: "채팅 상태" };

/** 좁은 화면과 스페이스에서도 같은 명령으로 이 채팅의 설정을 확인하고 고른다. */
export function ChatCommandDialog({ panel: current, bot, tune, context, onPick, onClose, onClosed }: {
  panel: CommandPanel | null; bot: NativeBotView; tune: ChatTune; context?: ChatContext;
  onPick: (next: ChatTune) => void; onClose: () => void; onClosed: () => void;
}) {
  const listed = useNativeBots(state => state.models[modelsKey(bot.engine, bot.peer?.id)]);
  // 닫히는 동안 제목과 선택지가 사라지면서 창의 높이가 튀지 않게 한다.
  const last = useRef<CommandPanel | null>(null);
  if (current) last.current = current;
  const panel = current ?? last.current;
  const model = tune.model ?? bot.model, effort = effectiveEffort(bot, tune);
  const label = listed?.models.find(item => item.id === model)?.label ?? model ?? listed?.base.label ?? "기본 모델";
  const options: { title: string; next: ChatTune }[] = [];
  if (panel?.pick === "effort") {
    options.push({ title: "기본", next: { model: tune.model, effort: null } });
    for (const value of effortsOf(listed, model)) options.push({ title: `${EFFORT_LABELS[value]} (${value})`, next: { model: tune.model, effort: value } });
  } else if (panel?.pick === "model" || panel?.pick === "persistent") {
    const persistent = panel.pick === "persistent";
    if (!persistent) options.push({ title: "봇 설정", next: { model: null, effort: null } });
    for (const item of listed?.models ?? []) {
      if (persistent && !item.efforts.includes("persistent")) continue;
      options.push({ title: item.label, next: { model: item.id, effort: persistent ? "persistent" : null } });
    }
  }
  return <Dialog.Root open={!!current} onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="chat-handoff material-menu" aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); onClosed(); }}>
        <div className="chat-handoff-head">
          <Dialog.Title className="chat-handoff-title">{panel && titles[panel.pick]}</Dialog.Title>
          <p className="chat-handoff-summary">{NATIVE_BOT_ENGINE_LABELS[bot.engine]} · {label}{panel?.pick === "persistent" && " · 모델을 선택하면 이 채팅에만 적용됩니다."}</p>
          {panel?.task && <p className="chat-handoff-summary">모델을 선택하면 입력한 요청을 보냅니다.</p>}
        </div>
        <div className="chat-handoff-body">
          {panel?.pick === "status" ? <div className="chat-handoff-card">
            <p className="chat-handoff-row"><span>추론 강도</span><b>{effort ? `${EFFORT_LABELS[effort]} (${effort})` : "기본"}</b></p>
            <p className="chat-handoff-row"><span>권한</span><b>{bot.level === "work" && bot.ask ? "승인 요청" : NATIVE_BOT_LEVEL_LABELS[bot.level]}</b></p>
            <p className="chat-handoff-row"><span>컨텍스트</span><b>{context ? `${context.used.toLocaleString()}${context.window ? " / " + context.window.toLocaleString() : ""} 토큰` : "사용량 정보 없음"}</b></p>
          </div> : <div className="chat-agent-list">
            {options.map(({ title, next }) => <button key={(panel?.pick === "effort" ? next.effort : next.model) ?? "base"} type="button" className="chat-agent-row" onClick={() => current && onPick(next)}>
              <span className="chat-agent-text"><strong>{title}</strong></span>
              {(panel?.pick === "effort" ? next.effort === tune.effort : next.model === tune.model) && <Check size={16} aria-label="선택됨" />}
            </button>)}
          </div>}
          {panel?.pick !== "status" && !options.length && <p className="chat-handoff-foot">선택할 수 있는 모델이 없습니다.</p>}
        </div>
        <div className="chat-handoff-actions chat-command-close"><Dialog.Close asChild><Button type="button" variant="outline">닫기</Button></Dialog.Close></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
