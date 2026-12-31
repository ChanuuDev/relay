import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, Popover } from "radix-ui";
import { Check, ChevronDown, RotateCcw, Users } from "lucide-react";
import { NATIVE_BOT_ENGINE_LABELS, type ChatBotTarget, type NativeBotEngine } from "@relay/core";
import { Button } from "../ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { useChat } from "../../lib/chat";
import { useSpaces } from "../../lib/chat-spaces";
import { BotProfile } from "./bot-profile";
import { focusChecked, roam, useNarrow } from "./chat-agent-select";
import { sizable } from "../desktop/panel-size";

/* 스페이스의 채팅에서 다음 말을 받을 봇을 고른다. 고른 봇의 줄이 펼쳐져 프로바이더·모델·Effort를 이 채팅에서만 바꿀 수 있다.
   고르기만 해서는 아무것도 보내지 않는다. 넓은 화면에서는 입력창 위로 뜨고, 좁은 화면에서는 아래에서 올라오는 시트다. */

export type BotSelectProps = {
  spaceId: string;
  /** 이미 있는 채팅이면 그 채팅이 고를 수 있는 봇을, 새 채팅이면 스페이스에 배치된 봇을 읽는다. */
  threadId?: string;
  /** 다음 말을 받을 봇. 새 채팅에서 아직 고르지 않았으면 null이다. */
  botId: string | null;
  /** 이 채팅이 마지막으로 말을 맡긴 봇. */
  activeBotId: string | null;
  engine: NativeBotEngine | null;
  /** 쓰던 것과 다르게 골라 두었다. */
  chosen: boolean;
  /** 봇의 기본값과 다른 설정을 골라 두었다(복원할 것이 있다). */
  tuned: boolean;
  /** 고른 봇의 모델·Effort 선택기. 입력창이 그 봇에 맞춰 만들어 넘긴다. */
  tuning: ReactNode;
  onPick(bot: ChatBotTarget): void;
  onEngine(engine: NativeBotEngine, bot: ChatBotTarget): void;
  onRestore(bot: ChatBotTarget): void;
  onClose(): void;
};

function useBots(spaceId: string, threadId: string | undefined) {
  const held = useChat((state) => (threadId ? state.targets[threadId] : undefined));
  const fresh = useSpaces((state) => (threadId ? undefined : state.targets[spaceId]));
  const targets = threadId ? held : fresh;
  const reload = (force = false) => (threadId ? useChat.getState().loadTargets(threadId, force) : useSpaces.getState().loadTargets(spaceId, force));
  return { bots: targets?.data?.bots ?? null, error: targets?.error ?? null, reload };
}

function BotList({ props, bots, error, reload, close }: { props: BotSelectProps; bots: ChatBotTarget[] | null; error: string | null; reload(force?: boolean): Promise<void>; close(): void }) {
  const { spaceId, botId, activeBotId, engine, tuned, tuning, onPick, onEngine, onRestore } = props;
  const place = () => { close(); useSpaces.getState().show({ mode: "bots", id: spaceId }); };
  if (!bots) return <div className="chat-agent-empty">{error
    ? <><span>{error}</span><Button type="button" variant="outline" size="xs" onClick={() => void reload(true)}>다시 읽기</Button></>
    : <span>배치된 봇을 확인하는 중…</span>}</div>;
  if (!bots.length) return <div className="chat-agent-empty"><span>이 스페이스에 배치된 봇이 없습니다. 봇을 배치하면 여기서 골라 보낼 수 있습니다.</span>
    <Button type="button" size="xs" onClick={place}><Users aria-hidden="true" />봇 배치</Button></div>;
  // 고른 봇이 목록에 없으면(배치에서 뺐으면) 첫 줄에 초점이 갈 수 있게 둔다.
  const focusable = bots.some((bot) => bot.botId === botId) ? botId : bots[0]!.botId;
  return <>
    <div className="chat-agent-list chat-bot-list" role="radiogroup" aria-label="배치된 봇" onKeyDown={roam}>
      {bots.map((bot) => {
        const checked = bot.botId === botId, shown = checked && engine ? engine : (bot.last ?? bot.defaults).engine;
        const facts = !bot.available ? bot.reason ?? "지금은 보낼 수 없습니다." : [bot.botId === activeBotId ? "지금 쓰는 중" : null, bot.description || null].filter(Boolean).join(" · ");
        return [
          <button key={bot.botId} type="button" role="radio" className="chat-agent-row" aria-checked={checked} aria-disabled={!bot.available || undefined} tabIndex={bot.botId === focusable ? 0 : -1}
            data-bot={bot.botId} onClick={() => { if (bot.available && !checked) onPick(bot); }}>
            <BotProfile id={bot.botId} engine={shown} size={26} />
            <span className="chat-agent-text"><strong>{bot.name}</strong>{facts && <small data-tone={bot.available ? undefined : "off"}>{facts}</small>}</span>
            <Check className="chat-agent-check" aria-hidden="true" />
          </button>,
          checked && bot.available && <div key={`${bot.botId}:tune`} className="chat-bot-tune" role="group" aria-label={`${bot.name} 설정`}>
            <div className="chat-bot-tune-row"><span>프로바이더</span>
              <Select value={shown} onValueChange={(next) => { if (next && next !== shown) onEngine(next as NativeBotEngine, bot); }}>
                <SelectTrigger className="chat-model" aria-label={`프로바이더: ${NATIVE_BOT_ENGINE_LABELS[shown]}`}><SelectValue>{NATIVE_BOT_ENGINE_LABELS[shown]}</SelectValue></SelectTrigger>
                <SelectContent position="popper" side="top" align="end" sideOffset={8} className="planner-select-content chat-effort-list">
                  {bot.choices.map((option) => <SelectItem key={option.engine} value={option.engine} disabled={!option.available} data-tooltip={option.available ? undefined : option.reason}>
                    {NATIVE_BOT_ENGINE_LABELS[option.engine]}{option.engine === bot.defaults.engine ? " (봇 기본)" : ""}{option.available ? "" : " · 쓸 수 없음"}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {tuning}
            <button type="button" className="chat-bot-restore" disabled={!tuned} onClick={() => onRestore(bot)}><RotateCcw aria-hidden="true" />봇 기본값으로 복원</button>
          </div>,
        ];
      })}
    </div>
    <div className="chat-bot-foot"><span>고르기만 해서는 보내지 않습니다</span><button type="button" className="chat-bot-place" onClick={place}><Users aria-hidden="true" />봇 배치</button></div>
  </>;
}

export function BotSelect(props: BotSelectProps) {
  const { spaceId, threadId, botId, engine, chosen, onClose } = props;
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const space = useSpaces((state) => state.items.find((item) => item.id === spaceId));
  const { bots, error, reload } = useBots(spaceId, threadId);
  const version = space?.version;
  useEffect(() => { void reload(); }, [spaceId, threadId, version]);
  useEffect(() => { if (open) void reload(); }, [open]);
  const picked = bots?.find((bot) => bot.botId === botId);
  // 배치에서 뺀 봇이 채팅에 남아 있을 수 있다. 그때는 채팅이 아는 이름으로 보인다.
  const fallback = useChat((state) => (threadId && botId ? (state.details[threadId]?.thread ?? state.threads.find((thread) => thread.id === threadId))?.targetName : undefined));
  const label = picked?.name ?? (botId ? fallback ?? "봇" : null);
  const title = `${space?.name ?? "스페이스"}에 배치된 봇`;
  const panel = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  const trigger = <button type="button" className="chat-agent chat-bot-pick" data-chosen={chosen || undefined} data-empty={label ? undefined : ""} aria-label={label ? `다음 말을 받을 봇: ${label}` : "보낼 봇 고르기"} data-tooltip="다음 말을 받을 봇">
    {engine && label ? <BotProfile id={botId} engine={engine} size={17} /> : <Users aria-hidden="true" className="chat-bot-pick-icon" />}<span>{label ?? "봇 선택"}</span><ChevronDown aria-hidden="true" />
  </button>;
  const list = <div ref={panel}><BotList props={props} bots={bots} error={error} reload={reload} close={close} /></div>;
  if (narrow) return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="chat-sheet chat-bot-sheet material-menu" aria-describedby={undefined} onOpenAutoFocus={focusChecked} onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-sheet-grip" aria-hidden="true" />
        <Dialog.Title className="chat-sheet-title">{title}</Dialog.Title>
        <div className="chat-sheet-body">{list}</div>
        <div className="chat-sheet-foot" data-single=""><Dialog.Close asChild><Button type="button">완료</Button></Dialog.Close></div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content {...sizable("chat-bot")} className="chat-agent-menu chat-bot-menu material-menu" side="top" align="start" sideOffset={10} collisionPadding={12} aria-label={title} onOpenAutoFocus={focusChecked}
        onCloseAutoFocus={(event) => { event.preventDefault(); onClose(); }}>
        <div className="chat-agent-title"><strong>{title}</strong></div>
        {list}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
