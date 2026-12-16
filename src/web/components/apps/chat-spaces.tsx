import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { Check, ChevronDown, FolderInput, FolderOpen, Inbox, Layers, Plus, Settings2, SquarePen, Trash2, TriangleAlert, Users, X } from "lucide-react";
import { MAX_SPACE_NAME, NATIVE_BOT_ENGINE_LABELS, type ChatSpace } from "@relay/core";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../desktop/confirm-dialog";
import { browserMode } from "../../lib/browser-mode";
import { ChatError, useChat, type ChatThread } from "../../lib/chat";
import { threadsOf, useSpaces } from "../../lib/chat-spaces";
import { canSwitch } from "../../lib/chat-route";
import { canConfigureBots, useNativeBots } from "../../lib/native-bots";
import { useSoleHost } from "../../lib/sole-host";
import { agoOf, AskingMark, useBotDialog } from "./chat-bots";
import { EngineMark } from "./chat-agent-select";
import { FolderPickerDialog } from "./folder-picker";

/* 스페이스: 채팅을 묶는 자리. 왼쪽 목록의 스페이스 묶음, 대화 위의 스페이스 띠, 그리고 새 스페이스·봇 배치·채팅 옮기기 창. */

const textOf = (error: unknown) => (error instanceof Error ? error.message : "요청을 처리하지 못했습니다.");
/** 작업 디렉토리를 화면에 보일 글. 다른 기기에서는 경로를 모르므로 폴더 이름만 보인다. */
export const workDirText = (space: Pick<ChatSpace, "workDir" | "workDirName">) => (!space.workDir ? null : space.workDir.startsWith("relay-device://") ? space.workDirName ?? "폴더" : space.workDir);

/** 왼쪽 목록의 스페이스 묶음. 스페이스의 채팅은 봇으로 나누지 않고 최근 순으로 보인다. */
export function SpaceSection({ activeThread, activeSpace }: { activeThread: string | null; activeSpace: string | null }) {
  const items = useSpaces((state) => state.items);
  const closed = useSpaces((state) => state.closed);
  const threads = useChat((state) => state.threads);
  const offline = useChat((state) => state.offline);
  return <>
    <div className="chat-sidebar-head">
      <span>스페이스</span>
      <div className="chat-sidebar-tools">
        <button type="button" className="chat-icon-button" aria-label="새 스페이스" title="새 스페이스" disabled={offline} onClick={() => useSpaces.getState().show({ mode: "create" })}><Plus aria-hidden="true" /></button>
      </div>
    </div>
    {items.length ? <ul className="chat-bots chat-spaces" aria-label="스페이스">
      {items.map((space) => <SpaceGroup key={space.id} space={space} threads={threadsOf(threads, space.id)} open={!closed[space.id]} activeThread={activeThread} drafting={activeSpace === space.id} />)}
    </ul> : <p className="chat-spaces-empty">스페이스로 채팅을 묶고, 질문마다 배치한 봇을 골라 보냅니다.</p>}
  </>;
}

function SpaceGroup({ space, threads, open, activeThread, drafting }: { space: ChatSpace; threads: ChatThread[]; open: boolean; activeThread: string | null; drafting: boolean }) {
  const working = threads.some((thread) => thread.state === "working"), asking = threads.some((thread) => thread.asking);
  const listId = `chat-space-${space.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
  const folder = workDirText(space);
  return <li className="chat-bot chat-space" data-open={open ? "" : undefined} data-space={space.id}>
    <div className="chat-bot-row" data-active={drafting ? "" : undefined}>
      <button type="button" className="chat-bot-toggle" aria-expanded={open} aria-controls={listId} onClick={() => useSpaces.getState().toggle(space.id)}
        title={[space.name, folder ? `작업 디렉토리: ${folder}` : null, space.bots.length ? `배치된 봇: ${space.bots.map((bot) => bot.name).join(", ")}` : "배치된 봇 없음"].filter(Boolean).join("\n")}>
        <span className="chat-space-mark" aria-hidden="true"><Layers /></span>
        <span className="chat-bot-name">{space.name}</span>
        {asking ? <AskingMark /> : working && <span className="chat-dot" data-state="working" aria-label="답을 쓰는 중" />}
        {space.workDirIssue && <span className="chat-bot-tag" data-tone="warn" title={space.workDirIssue.message}>폴더 확인</span>}
        <ChevronDown className="chat-bot-chevron" aria-hidden="true" />
      </button>
      <button type="button" className="chat-icon-button chat-bot-gear" aria-label={`${space.name} 스페이스 설정`} title="스페이스 설정: 이름·작업 디렉토리" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}><Settings2 aria-hidden="true" /></button>
      <button type="button" className="chat-new" aria-label={`${space.name} 스페이스에서 새 채팅`} title="새 채팅" onClick={() => useChat.getState().openSpace(space.id)}>
        <SquarePen aria-hidden="true" /><span>새 채팅</span>
      </button>
    </div>
    {open && <ul className="chat-threads" id={listId} aria-label={`${space.name} 스페이스의 채팅`}>
      {threads.length ? threads.map((thread) => <li key={thread.id}>
        <button type="button" className="chat-thread" aria-current={thread.id === activeThread ? "true" : undefined} data-state={thread.state}
          onClick={() => useChat.getState().select(thread.id)} title={`${thread.preview || thread.title}\n${thread.targetName}`}>
          <span className="chat-thread-title">{thread.title}</span>
          {thread.state === "idle" ? <span className="chat-thread-time">{agoOf(thread.lastMessageAt)}</span>
            : thread.asking ? <AskingMark />
            : <span className="chat-dot" data-state={thread.state} aria-label={thread.state === "working" ? "답을 쓰는 중" : "실패"} />}
        </button>
      </li>) : <li className="chat-threads-empty">아직 채팅이 없습니다</li>}
    </ul>}
  </li>;
}

/** 대화 위의 스페이스 띠: 어느 스페이스인지, 어느 폴더에서 일하는지, 누가 배치돼 있는지. */
export function SpaceBar({ spaceId }: { spaceId: string }) {
  const space = useSpaces((state) => state.items.find((item) => item.id === spaceId));
  if (!space) return null;
  const folder = workDirText(space), placed = space.bots.filter((bot) => !bot.missing);
  return <div className="chat-space-bar" role="group" aria-label={`${space.name} 스페이스`}>
    <span className="chat-space-mark" aria-hidden="true"><Layers /></span>
    <strong className="chat-space-name">{space.name}</strong>
    {folder && <span className="chat-space-folder" data-tone={space.workDirIssue ? "warn" : undefined} title={space.workDirIssue?.message ?? `작업 디렉토리: ${folder}`}>
      {space.workDirIssue ? <TriangleAlert aria-hidden="true" /> : <FolderOpen aria-hidden="true" />}<span>{space.workDirName ?? folder}</span></span>}
    <span className="chat-space-bots" title={placed.map((bot) => bot.name).join(", ")}><small>배치된 봇</small>{placed.length ? placed.map((bot) => bot.name).join(" · ") : "없음"}</span>
    <button type="button" className="chat-space-place" onClick={() => useSpaces.getState().show({ mode: "bots", id: space.id })}><Users aria-hidden="true" />봇 배치</button>
    <button type="button" className="chat-icon-button" aria-label="스페이스 설정" title="스페이스 설정: 이름·작업 디렉토리" onClick={() => useSpaces.getState().show({ mode: "edit", id: space.id })}><Settings2 aria-hidden="true" /></button>
  </div>;
}

/** 스페이스 창들. 채팅 창과 Messenger 창이 함께 둔다. */
export function SpaceDialogs() {
  const dialog = useSpaces((state) => state.dialog);
  // 채팅과 Messenger가 함께 열려 있어도 창은 한 곳에만 뜬다.
  const mine = useSoleHost("space-dialogs");
  const close = () => useSpaces.getState().show(null);
  if (!mine) return null;
  return <>
    <SpaceForm target={dialog?.mode === "create" || dialog?.mode === "edit" ? dialog : null} onClose={close} />
    <SpaceBots spaceId={dialog?.mode === "bots" ? dialog.id : null} onClose={close} />
    <SpaceMove threadId={dialog?.mode === "move" ? dialog.threadId : null} onClose={close} />
  </>;
}

/** 새 스페이스와 스페이스 설정. 이름과 작업 디렉토리만 정한다(봇은 배치 창에서). */
function SpaceForm({ target, onClose }: { target: { mode: "create"; stay?: boolean } | { mode: "edit"; id: string } | null; onClose: () => void }) {
  // 닫히는 동안에도 내용이 남아 있게 마지막 것을 들고 있는다.
  const last = useRef(target);
  if (target) last.current = target;
  const shown = target ?? last.current;
  return <Dialog.Root open={Boolean(target)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="planner-dialog chat-space-dialog material-menu" aria-describedby={undefined}>
        {shown && <SpaceFormBody key={shown.mode === "edit" ? shown.id : "create"} target={shown} onClose={onClose} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function SpaceFormBody({ target, onClose }: { target: { mode: "create"; stay?: boolean } | { mode: "edit"; id: string }; onClose: () => void }) {
  const space = useSpaces((state) => (target.mode === "edit" ? state.items.find((item) => item.id === target.id) : undefined));
  const count = useChat((state) => (space ? state.threads.filter((thread) => thread.spaceId === space.id).length : 0));
  const [name, setName] = useState(space?.name ?? "");
  // 다른 기기에서는 경로를 모른다. 그때는 폴더 이름만 보이고, 새 경로를 적어야 바뀐다.
  const hidden = Boolean(space?.workDir?.startsWith("relay-device://"));
  const [folder, setFolder] = useState(hidden ? "" : space?.workDir ?? "");
  const [cleared, setCleared] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const browse = useRef<HTMLButtonElement>(null), remove = useRef<HTMLButtonElement>(null);
  const kept = hidden && !cleared && !folder.trim();
  const editing = target.mode === "edit";

  async function save() {
    const title = name.trim(), path = folder.trim();
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!editing) {
        const made = await useSpaces.getState().create({ id: `spc_${crypto.randomUUID()}`, name: title, workDir: path || null, workDirName: null, bots: [] });
        onClose();
        // 만든 스페이스에서 바로 시작한다. 배치한 봇이 아직 없으니 배치 창부터 연다.
        if (!target.stay) useChat.getState().openSpace(made.id);
        useSpaces.getState().show({ mode: "bots", id: made.id });
        return;
      }
      if (!space) { onClose(); return; }
      const patch = { ...(title !== space.name ? { name: title } : {}), ...(kept ? {} : (path || null) !== (hidden ? undefined : space.workDir) ? { workDir: path || null } : {}) };
      if (Object.keys(patch).length) await useSpaces.getState().update(space.id, { ...patch, expectedVersion: space.version });
      onClose();
    } catch (reason) {
      if (reason instanceof ChatError && reason.code === "STALE_SPACE") void useSpaces.getState().refresh();
      setError(textOf(reason));
    } finally { setBusy(false); }
  }

  return <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="planner-dialog-head">
      <span className="chat-space-mark" aria-hidden="true"><Layers /></span>
      <Dialog.Title className="properties-title">{editing ? "스페이스 설정" : "새 스페이스"}</Dialog.Title>
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    <div className="chat-space-form planner-prop-card">
      <label className="cal-form-label" htmlFor="chat-space-name">이름</label>
      <input id="chat-space-name" className="chat-space-input" value={name} autoFocus maxLength={MAX_SPACE_NAME} placeholder="예: 웹 개편" required onChange={(event) => setName(event.target.value)} />
      <label className="cal-form-label" htmlFor="chat-space-folder">작업 디렉토리<small>선택</small></label>
      <div className="chat-space-folder-field">
        <div className="chat-space-folder-line">
          <input id="chat-space-folder" className="chat-space-input" value={folder} spellCheck={false} autoComplete="off" aria-describedby="chat-space-folder-hint"
            placeholder={kept ? `${space?.workDirName ?? "폴더"} (그 PC의 폴더)` : "폴더의 전체 경로"} onChange={(event) => { setFolder(event.target.value); setCleared(false); }} />
          {!browserMode && <Button ref={browse} type="button" size="sm" variant="outline" onClick={() => setPicking(true)}><FolderOpen aria-hidden="true" />찾아보기</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={!folder.trim() && !kept} onClick={() => { setFolder(""); setCleared(true); }}>해제</Button>
        </div>
        <p id="chat-space-folder-hint" className="chat-space-hint">{kept ? "지금 폴더를 그대로 둡니다. 바꾸려면 그 PC의 폴더 경로를 적어 주세요."
          : "비워 두면 봇 기본 설정을 사용합니다. 정하면 이 스페이스의 채팅은 어느 봇이든 이 폴더에서 시작합니다(봇의 지침과 기억은 그대로 봇의 것입니다)."}</p>
        {space?.workDirIssue && !cleared && (kept || folder.trim() === space.workDir) && <p className="chat-space-warn" role="status"><TriangleAlert aria-hidden="true" /><span>{space.workDirIssue.message}</span></p>}
      </div>
      {error && <p className="chat-space-warn chat-space-error" role="alert"><TriangleAlert aria-hidden="true" /><span>{error}</span></p>}
    </div>
    <div className="planner-dialog-foot">
      {editing && space && <Button ref={remove} type="button" size="sm" variant="ghost" className="planner-danger" disabled={busy} onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" />스페이스 지우기</Button>}
      <span className="planner-dialog-spacer" />
      <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
      <Button type="submit" size="sm" disabled={busy || !name.trim()}>{editing ? "저장" : "만들기"}</Button>
    </div>
    <FolderPickerDialog open={picking} title="작업 디렉토리 고르기" taken={[]} onPick={(path) => { setFolder(path); setCleared(false); }} onClose={() => setPicking(false)} onCloseFocus={() => browse.current?.focus()} />
    {space && <ConfirmDialog open={confirming} title="이 스페이스를 지울까요?" confirmLabel="지우기"
      description={<>「{space.name}」 스페이스를 지웁니다. {count ? `안의 채팅 ${count}개는 지워지지 않고 미분류로 돌아갑니다.` : "안에 채팅은 없습니다."} 봇과 봇의 기억, 작업 디렉토리의 파일은 그대로 둡니다.</>}
      onConfirm={() => { void useSpaces.getState().remove(space.id).then((done) => { if (done) onClose(); }); }} onClose={() => setConfirming(false)} onCloseFocus={() => remove.current?.focus()} />}
  </form>;
}

/** 봇 배치: 이 스페이스의 채팅에서 고를 수 있는 봇을 정한다. */
function SpaceBots({ spaceId, onClose }: { spaceId: string | null; onClose: () => void }) {
  const last = useRef(spaceId);
  if (spaceId) last.current = spaceId;
  const shown = spaceId ?? last.current;
  return <Dialog.Root open={Boolean(spaceId)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="planner-dialog chat-space-dialog material-menu" aria-describedby="chat-space-bots-note">
        {shown && <SpaceBotsBody key={shown} spaceId={shown} onClose={onClose} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function SpaceBotsBody({ spaceId, onClose }: { spaceId: string; onClose: () => void }) {
  const space = useSpaces((state) => state.items.find((item) => item.id === spaceId));
  const owned = useNativeBots((state) => state.items);
  const offline = useChat((state) => state.offline);
  const canMake = useNativeBots((state) => canConfigureBots && state.available === true && !offline);
  const [picked, setPicked] = useState<string[]>(() => space?.bots.map((bot) => bot.botId) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void useNativeBots.getState().refresh(); }, []);
  // 이 PC의 봇을 먼저, 그 뒤에 배치는 돼 있지만 지금 목록에 없는 봇(지워졌거나 다른 PC의 봇)을 보인다.
  const rows = useMemo(() => {
    const known = new Set(owned.map((bot) => bot.id));
    return [
      ...owned.map((bot) => ({ id: bot.id, name: bot.name, note: bot.description, engine: bot.engine, off: !bot.enabled, gone: false })),
      ...(space?.bots.filter((bot) => !known.has(bot.botId)) ?? []).map((bot) => ({ id: bot.botId, name: bot.name, note: bot.description, engine: bot.engine, off: !bot.enabled, gone: true })),
    ];
  }, [owned, space]);
  if (!space) return <div className="chat-space-form"><p className="chat-space-hint">스페이스를 찾지 못했습니다.</p></div>;
  const before = space.bots.map((bot) => bot.botId), changed = before.length !== picked.length || before.some((id, index) => id !== picked[index]);
  const flip = (id: string) => setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  async function save() {
    if (!space || busy) return;
    if (!changed) { onClose(); return; }
    setBusy(true);
    setError(null);
    try {
      await useSpaces.getState().update(space.id, { bots: picked, expectedVersion: space.version });
      void useSpaces.getState().loadTargets(space.id, true);
      onClose();
    } catch (reason) {
      if (reason instanceof ChatError && reason.code === "STALE_SPACE") void useSpaces.getState().refresh();
      setError(textOf(reason));
    } finally { setBusy(false); }
  }

  return <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="planner-dialog-head">
      <span className="chat-space-mark" aria-hidden="true"><Users /></span>
      <Dialog.Title className="properties-title">{space.name} · 봇 배치</Dialog.Title>
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    <div className="chat-space-form chat-space-placing planner-prop-card">
      <p id="chat-space-bots-note" className="chat-space-hint">배치한 봇은 이 스페이스의 채팅에서 질문마다 골라 보낼 수 있습니다. 봇의 지침과 기억은 봇의 것이라, 같은 봇은 어느 스페이스에서든 같은 기억을 씁니다.</p>
      {rows.length ? <ul className="chat-space-botlist" aria-label="배치할 봇">
        {rows.map((bot) => { const on = picked.includes(bot.id);
          return <li key={bot.id}><button type="button" role="checkbox" aria-checked={on} className="chat-agent-row" data-bot={bot.id} disabled={busy || (bot.gone && !on)} onClick={() => flip(bot.id)}>
            <EngineMark engine={bot.engine} size={26} />
            <span className="chat-agent-text"><strong>{bot.name}</strong>
              <small data-tone={bot.gone || bot.off ? "warn" : undefined}>{bot.gone ? "지워졌거나 이 PC에 없는 봇입니다. 빼면 다시 넣을 수 없습니다." : [bot.off ? "꺼 둔 봇" : null, NATIVE_BOT_ENGINE_LABELS[bot.engine], bot.note || null].filter(Boolean).join(" · ")}</small></span>
            <span className="chat-space-check" aria-hidden="true">{on && <Check />}</span>
          </button></li>; })}
      </ul> : <p className="chat-space-hint">배치할 Relay 봇이 없습니다. 봇을 먼저 만들어 주세요.</p>}
      {error && <p className="chat-space-warn chat-space-error" role="alert"><TriangleAlert aria-hidden="true" /><span>{error}</span></p>}
    </div>
    <div className="planner-dialog-foot">
      {canMake && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { onClose(); useBotDialog.getState().open({ mode: "create" }); }}><Plus aria-hidden="true" />봇 만들기</Button>}
      <span className="planner-dialog-spacer" />
      <Dialog.Close asChild><Button type="button" size="sm" variant="outline">취소</Button></Dialog.Close>
      <Button type="submit" size="sm" disabled={busy}>{busy ? "저장 중…" : `배치 저장 (${picked.length})`}</Button>
    </div>
  </form>;
}

/** 채팅을 다른 스페이스나 미분류로 옮긴다. 옮기면 작업 자리가 달라지므로 다음 질문은 새 세션에서 시작한다. */
function SpaceMove({ threadId, onClose }: { threadId: string | null; onClose: () => void }) {
  const thread = useChat((state) => (threadId ? state.details[threadId]?.thread ?? state.threads.find((item) => item.id === threadId) : undefined));
  const items = useSpaces((state) => state.items);
  const [busy, setBusy] = useState(false);
  const here = thread?.spaceId ?? null;
  async function move(spaceId: string | null) {
    if (!threadId || busy || spaceId === here) { onClose(); return; }
    setBusy(true);
    try { if (await useSpaces.getState().move(threadId, spaceId)) onClose(); } finally { setBusy(false); }
  }
  return <Dialog.Root open={Boolean(threadId)} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <div className="confirm-overlay planner-overlay" aria-hidden="true" />
      <Dialog.Content className="planner-dialog chat-space-dialog material-menu" aria-describedby="chat-space-move-note">
        <div className="planner-dialog-head">
          <span className="chat-space-mark" aria-hidden="true"><FolderInput /></span>
          <Dialog.Title className="properties-title">채팅 옮기기</Dialog.Title>
          <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="닫기"><X aria-hidden="true" /></Button></Dialog.Close>
        </div>
        <div className="chat-space-form chat-space-placing planner-prop-card">
          <p id="chat-space-move-note" className="chat-space-hint">{thread ? `「${thread.title}」을 옮길 곳을 고르세요. ` : ""}옮기면 다음 질문은 그 스페이스의 작업 디렉토리에서 새 세션으로 시작합니다. 채팅의 봇이 그 스페이스에 없으면 함께 배치합니다.</p>
          <ul className="chat-space-botlist" role="radiogroup" aria-label="옮길 곳">
            {items.map((space) => <li key={space.id}><button type="button" role="radio" aria-checked={space.id === here} className="chat-agent-row" data-space={space.id} disabled={busy} onClick={() => void move(space.id)}>
              <span className="chat-space-mark" aria-hidden="true"><Layers /></span>
              <span className="chat-agent-text"><strong>{space.name}</strong><small>{[workDirText(space) ? space.workDirName ?? workDirText(space) : "봇 기본 위치", `봇 ${space.bots.length}개`].join(" · ")}</small></span>
              <Check className="chat-agent-check" aria-hidden="true" />
            </button></li>)}
            <li><button type="button" role="radio" aria-checked={here === null} className="chat-agent-row" disabled={busy} onClick={() => void move(null)}>
              <span className="chat-space-mark" aria-hidden="true"><Inbox /></span>
              <span className="chat-agent-text"><strong>미분류</strong><small>스페이스 없이 봇의 기본 위치에서 이어 갑니다</small></span>
              <Check className="chat-agent-check" aria-hidden="true" />
            </button></li>
          </ul>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

/** 스페이스로 옮길 수 있는 채팅인지(사용자가 Relay 봇과 직접 연 채팅). */
export const canMove = (thread: ChatThread | undefined, supported: boolean | null): thread is ChatThread => supported === true && canSwitch(thread) && thread.adapterId === "native";
