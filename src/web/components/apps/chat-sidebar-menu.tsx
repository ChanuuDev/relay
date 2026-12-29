import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Dialog } from "radix-ui";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import type { MenuEntry } from "../desktop/menu";
import { browserMode } from "../../lib/browser-mode";
import { useChat, type ChatGroup, type ChatThread } from "../../lib/chat";
import { useSpaces, type ChatSpace } from "../../lib/chat-spaces";
import { canConfigureBots, NATIVE_ADAPTER } from "../../lib/native-bots";
import { openBotSettings } from "./chat-bots";
import { ChatContextMenu } from "./chat-context-menu";
import { canMove } from "./chat-spaces";

type Target = { thread: ChatThread } | { group: ChatGroup; open: boolean } | { space: ChatSpace; open: boolean };
type Popup = { target: Target; anchor: HTMLElement; left: number; top: number; serial: number };
export type SidebarMenu = ReturnType<typeof useChatSidebarMenu>["events"];

/** 목록에서 우클릭한 채팅을 관리한다. 열기를 누르기 전까지는 읽고 있던 대화를 바꾸지 않는다. */
export function useChatSidebarMenu() {
  const [popup, setPopup] = useState<Popup | null>(null);
  const [action, setAction] = useState<{ mode: "rename" | "remove"; id: string } | null>(null);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const anchor = useRef<HTMLElement | null>(null);
  const thread = useChat((state) => action && state.threads.find((item) => item.id === action.id));
  const offline = useChat((state) => state.offline);
  const supported = useSpaces((state) => state.supported);
  const events = (target: Target) => ({
    "aria-keyshortcuts": "Shift+F10",
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      const anchor = (event.target as HTMLElement).closest("button") ?? event.currentTarget.querySelector("button") ?? event.currentTarget;
      setPopup({ target, anchor, left: event.clientX, top: event.clientY, serial: ++serial.current });
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      event.stopPropagation();
      const anchor = event.target as HTMLElement;
      const box = anchor.getBoundingClientRect();
      setPopup({ target, anchor, left: box.left, top: box.bottom, serial: ++serial.current });
    },
  });

  function entries({ target, anchor: row }: Popup): MenuEntry[] {
    const label = "thread" in target ? target.thread.title || target.thread.targetName : "space" in target ? target.space.name : target.group.bot.name;
    const items: MenuEntry[] = [{ kind: "label", id: "target", label }];
    const item = (id: string, label: string, onSelect: () => void, disabled = false) => items.push({ kind: "item", id, label, onSelect, disabled });
    if ("thread" in target) {
      const { thread } = target;
      const manage = (mode: "rename" | "remove") => {
        anchor.current = row;
        setError("");
        setTitle(thread.title);
        setAction({ mode, id: thread.id });
      };
      item("open", "채팅 열기", () => useChat.getState().select(thread.id));
      if (!browserMode && thread.adapterId === "orca" && thread.externalRef?.chatId) item("orca", "Orca에서 열기", () => void useChat.getState().openInBot(thread.id), offline);
      item("rename", "이름 바꾸기", () => manage("rename"), offline);
      if (canMove(thread, supported)) item("move", "스페이스로 옮기기", () => useSpaces.getState().show({ mode: "move", threadId: thread.id }), offline);
      items.push({ kind: "separator", id: "line" },
        { kind: "item", id: "delete", label: "채팅 지우기", danger: true, disabled: offline, onSelect: () => manage("remove") });
    } else if ("space" in target) {
      const { id } = target.space;
      item("new", "새 채팅", () => useChat.getState().openSpace(id), offline);
      item("toggle", target.open ? "접기" : "펼치기", () => useSpaces.getState().toggle(id));
      item("bots", "봇 배치", () => useSpaces.getState().show({ mode: "bots", id }), offline);
      item("settings", "스페이스 설정", () => useSpaces.getState().show({ mode: "edit", id }), offline);
    } else {
      const { bot, missing } = target.group;
      if (!missing) item("new", "새 채팅", () => useChat.getState().draft(bot), offline);
      item("toggle", target.open ? "접기" : "펼치기", () => useChat.getState().toggle(bot.id));
      if (!missing && bot.adapterId === NATIVE_ADAPTER && canConfigureBots) item("settings", "봇 설정", () => openBotSettings(bot.id), offline);
    }
    return items;
  }

  const restore = () => anchor.current?.focus({ preventScroll: true });
  async function save() {
    const name = title.trim();
    if (saving || !thread || !name || offline) return;
    if (name === thread.title) { setAction(null); return; }
    setSaving(true);
    try {
      if (await useChat.getState().rename(thread.id, name)) setAction(null);
      else setError(useChat.getState().notice || "채팅 이름을 바꾸지 못했습니다.");
    } finally { setSaving(false); }
  }

  return { events, popup: <>
    {popup && <ChatContextMenu key={popup.serial} items={entries(popup)} position={popup} anchor={popup.anchor}
      close={() => setPopup((current) => current === popup ? null : current)} />}
    <Dialog.Root open={action?.mode === "rename" && Boolean(thread)} onOpenChange={(open) => { if (!open && !saving) setAction(null); }}>
      <Dialog.Portal>
        <div className="confirm-overlay planner-overlay" aria-hidden="true" />
        <Dialog.Content className="planner-dialog chat-space-dialog material-menu" aria-describedby={undefined}
          onCloseAutoFocus={(event) => { event.preventDefault(); restore(); }}>
          <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <div className="planner-dialog-head"><Dialog.Title className="properties-title">채팅 이름 바꾸기</Dialog.Title></div>
            <div className="chat-space-form planner-prop-card">
              <input className="chat-space-input" aria-label="채팅 이름" value={title} autoFocus required maxLength={120}
                onFocus={(event) => event.currentTarget.select()} onChange={(event) => setTitle(event.target.value)} />
              {error && <p className="chat-space-warn chat-space-error" role="alert">{error}</p>}
            </div>
            <div className="planner-dialog-foot">
              <span className="planner-dialog-spacer" />
              <Dialog.Close asChild><Button type="button" variant="outline" size="sm" disabled={saving}>취소</Button></Dialog.Close>
              <Button type="submit" size="sm" disabled={saving || !title.trim() || offline}>저장</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    <ConfirmDialog open={action?.mode === "remove" && Boolean(thread)} title="이 채팅을 지울까요?" confirmLabel="지우기" confirmDisabled={offline}
      description={<>「{thread?.title}」의 대화 기록을 Relay에서 지웁니다. 되돌릴 수 없으며, 봇 쪽에 남은 채팅은 지워지지 않습니다.</>}
      onConfirm={() => { if (thread) void useChat.getState().remove(thread.id); }} onClose={() => setAction(null)} onCloseFocus={restore} />
  </> };
}
