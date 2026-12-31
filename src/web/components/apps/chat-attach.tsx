import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { openSketch } from "./sketch";
import { Popover } from "radix-ui";
import { ArrowLeft, Check, ChevronRight, File as FileIcon, FileText, Folder, FolderOpen, HardDrive, History, Image as ImageIcon, MessagesSquare, Paperclip, PencilRuler, Plus, Search, Star, Upload, Workflow, X, type LucideIcon } from "lucide-react";
import { sharedChatImage, chatUploadIdOf, MAX_CHAT_ATTACHMENTS, MAX_CHAT_UPLOAD_BYTES, relativeTime, STATUS_LABELS, type Session } from "@relay/core";
import { useBlueprints } from "../../lib/blueprint";
import { currentCredentials } from "../../lib/browser-mode";
import type { ListData } from "../../lib/queries";
import { getJson, listUrl, type FileEntry, type Listing, type Places } from "../../lib/files";
import { childMap, labelOf, pathOf, search, useNotes, visibleRows, type Item } from "../../lib/notes";
import { imageFilesOf } from "../../lib/note-images";
import { openBlueprint, openLocalFile, openLocalFolder, openMemo, openSession } from "../../lib/chat-open";
import { draftKeyOf, useChat, type ChatAttachment } from "../../lib/chat";
import { useImageMenu, useLightbox } from "../../lib/chat-lightbox";
import { AttachmentMenu } from "./chat-attachment-menu";
import { useAttachResize } from "./chat-attach-resize";
import { ChatContextMenu } from "./chat-context-menu";
import { touchScreen } from "../../lib/touch";
import { useMobileApp } from "../../mobile/slots";
import { sizable } from "../desktop/panel-size";

/** 같은 첨부인지 가리는 열쇠(메모·블루프린트·세션·채팅은 ID, 파일은 경로). */
export function attachmentKey(item: ChatAttachment): string {
  switch (item.kind) {
    case "note": case "folder": return `memo:${item.id}`;
    case "blueprint": return `blueprint:${item.id}`;
    case "session": return `session:${item.provider}:${item.id}`;
    case "chat": return `chat:${item.id}`;
    default: return `path:${item.path}`;
  }
}

const clip = (value: string, max = 200) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
export const ATTACHMENT_ICONS: Record<ChatAttachment["kind"], LucideIcon> = {
  note: FileText, folder: Folder, file: FileIcon, directory: FolderOpen, image: ImageIcon, upload: Paperclip, blueprint: Workflow, session: History, chat: MessagesSquare,
};
export const ATTACHMENT_LABELS: Record<ChatAttachment["kind"], string> = {
  note: "Relay 메모", folder: "Relay 메모 폴더", file: "파일", directory: "폴더", image: "그림", upload: "올린 파일", blueprint: "블루프린트", session: "Relay 세션", chat: "다른 채팅",
};

/** 붙여 넣거나 끌어 놓은 것 가운데 올릴 파일. 표처럼 글과 함께 온 그림은 글을 붙이도록 건너뛴다. */
export function uploadFilesOf(data: DataTransfer | null): File[] {
  if (!data) return [];
  const others = Array.from(data.files).filter((file) => !file.type.startsWith("image/"));
  return [...imageFilesOf(data), ...others];
}

/** 파일을 이 PC에 올려 첨부로 만든다. 못 올린 파일은 까닭을 알리고 건너뛴다. */
export async function uploadAttachments(files: File[]): Promise<ChatAttachment[]> {
  const result: ChatAttachment[] = [];
  for (const file of files) {
    if (file.size > MAX_CHAT_UPLOAD_BYTES) { useChat.getState().say(`「${file.name}」은 ${Math.floor(MAX_CHAT_UPLOAD_BYTES / 1024 / 1024)}MB를 넘어 올리지 못했습니다.`); continue; }
    try {
      const saved = await useChat.getState().upload(file);
      result.push({ kind: saved.image ? "image" : "upload", name: clip(saved.name), path: saved.path, size: saved.size, type: saved.type });
    } catch (error) {
      useChat.getState().say(error instanceof Error && error.message ? error.message : `「${file.name}」을 올리지 못했습니다.`);
    }
  }
  return result;
}

/** 채팅에 올린 그림의 주소. 다른 곳의 그림이면 null이다. */
function uploadUrl(item: ChatAttachment): string | null {
  const id = item.kind === "image" && item.path ? chatUploadIdOf(item.path) : null;
  const ref = sharedChatImage(item.path);
  return id ? `/api/v1/chats/uploads/${id}${ref ? "?device=" + ref.device : ""}` : null;
}

/** 첨부를 누르면: 올린 그림은 그 자리에서 크게, 메모는 메모 창에서, 파일은 뷰어 창에서, 블루프린트·세션은 그 창에서, 다른 채팅은 이 창에서 연다. */
export function openAttachment(item: ChatAttachment, draft?: string | null, deviceId?: string) {
  const say = useChat.getState().say;
  const picture = uploadUrl(item);
  if (picture) { useLightbox.getState().show({ src: picture, name: item.name, draft, path: item.path, deviceId }); return; }
  if (item.kind === "blueprint") {
    if (!item.id || !openBlueprint(item.id)) say("블루프린트를 찾지 못했습니다. 지워졌을 수 있습니다.");
    return;
  }
  if (item.kind === "session") {
    if (!item.id || !item.provider) return;
    void openSession(item.provider, item.id).then((opened) => { if (!opened) say("세션 기록을 찾지 못했습니다. 지워졌을 수 있습니다."); });
    return;
  }
  if (item.kind === "chat") {
    if (item.id && useChat.getState().threads.some((thread) => thread.id === item.id)) void useChat.getState().select(item.id);
    else say("그 채팅을 찾지 못했습니다. 지워졌을 수 있습니다.");
    return;
  }
  if (item.kind === "note" || item.kind === "folder") {
    if (!item.id || !openMemo(item.id)) useChat.getState().say("메모를 찾지 못했습니다. 지워졌을 수 있습니다.");
    return;
  }
  if (!item.path) return;
  if (item.kind === "directory") openLocalFolder(item.path); else openLocalFile(item.path, item.name, item.size ?? null);
}

/** 입력창의 첨부는 한 줄만 쓴다. 접힌 항목도 원래 폭을 유지해 창 크기나 글꼴이 바뀌면 다시 셀 수 있다. */
export function DraftAttachments({ items, pending, onRemove, draftKey }: {
  items: ChatAttachment[]; pending: number; onRemove: (item: ChatAttachment) => void; draftKey: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(items.length);
  const [open, setOpen] = useState(false);
  const extra = Math.max(0, items.length - visible);
  useLayoutEffect(() => {
    const box = row.current, button = more.current;
    if (!box || !button) return;
    const chips = Array.from(box.querySelectorAll<HTMLElement>(".chat-chip"));
    const uploading = pending ? chips.pop() : undefined;
    const width = (el: HTMLElement) => parseFloat(getComputedStyle(el).width);
    const measure = () => {
      const gap = parseFloat(getComputedStyle(box).columnGap);
      const room = width(box) - (uploading ? width(uploading) + gap : 0);
      const withMore = room - gap - width(button);
      let used = -gap;
      let count = 0;
      for (const chip of chips) {
        used += gap + width(chip);
        if (used <= withMore) count++;
      }
      setVisible(used <= room ? chips.length : Math.max(uploading ? 0 : 1, count));
    };
    measure();
    const watch = new ResizeObserver(measure);
    for (const el of [box, button, ...chips]) watch.observe(el);
    if (uploading) watch.observe(uploading);
    return () => watch.disconnect();
  }, [items, pending]);
  useLayoutEffect(() => { if (!extra) setOpen(false); }, [extra]);
  if (!items.length && !pending) return null;
  return <div ref={row} className="chat-composer-top">
    <AttachmentChips items={items} pending={pending} onRemove={onRemove} limit={visible} draftKey={draftKey} />
    <Popover.Root open={open && extra > 0} onOpenChange={setOpen}>
      <Popover.Trigger ref={more} type="button" className="chat-chip-more" data-folded={!extra || undefined}
        aria-label={`첨부 ${extra}개 더 보기`}>{extra}+</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content {...sizable("chat-chips")} className="chat-attach chat-chip-popover material-menu" aria-label="추가 첨부" side="top" align="end" sideOffset={8} collisionPadding={12}>
          <div className="chat-attach-panel">
            <div className="chat-attach-head">
              <strong>추가 첨부</strong><span className="chat-attach-count">{extra}개</span>
              <Popover.Close className="chat-pick-up" aria-label="첨부 목록 닫기"><X aria-hidden="true" /></Popover.Close>
            </div>
            <AttachmentChips items={items.slice(visible)} onRemove={onRemove} draftKey={draftKey} onOpen={() => setOpen(false)} />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}

/** 첨부 칩. onRemove가 있으면 보내기 전의 칩(빼기 단추), 없으면 보낸 말에 붙은 칩이다. */
export function AttachmentChips({ items, deviceId, onRemove, pending = 0, limit = items.length, draftKey, onOpen }: {
  items: ChatAttachment[]; deviceId?: string; onRemove?: (item: ChatAttachment) => void; pending?: number;
  limit?: number; draftKey?: string; onOpen?: () => void;
}): ReactNode {
  const [menu, setMenu] = useState<{ item: ChatAttachment; anchor: HTMLElement; left: number; top: number } | null>(null);
  if (!items.length && !pending) return null;
  const draft = (anchor: HTMLElement) => draftKey ?? (anchor.closest(".chat-layout") ? draftKeyOf(useChat.getState().view) : null);
  const open = (item: ChatAttachment, anchor: HTMLElement) => {
    onOpen?.();
    openAttachment(item, draft(anchor), deviceId);
  };
  return <ul className="chat-chips" aria-label="첨부">
    {items.map((item, index) => {
      const Icon = ATTACHMENT_ICONS[item.kind];
      const picture = uploadUrl(item);
      const detail = item.kind === "session" ? `${item.provider} · ${item.id}` : item.kind === "chat" ? item.name : item.path ?? item.id ?? item.name;
      const body = <>
        {picture ? <img className="chat-chip-thumb" src={picture} alt="" loading="lazy" /> : <Icon aria-hidden="true" />}
        <span className="chat-chip-name">{item.name}</span>
      </>;
      return <li key={attachmentKey(item)} className="chat-chip" data-kind={item.kind} data-folded={index >= limit || undefined}
        data-tooltip={onOpen ? undefined : `${ATTACHMENT_LABELS[item.kind]} · ${detail}`}>
        <button type="button" className="chat-chip-open" aria-label={`${ATTACHMENT_LABELS[item.kind]} ${item.name} ${picture ? "크게 보기" : "열기"}`}
          onClick={(e) => open(item, e.currentTarget)}
          onContextMenu={(event) => {
            if (document.documentElement.hasAttribute("data-mobile-shell")) return;
            event.preventDefault();
            event.stopPropagation();
            const anchor = event.currentTarget, box = anchor.getBoundingClientRect();
            const left = event.clientX || box.left, top = event.clientY || box.bottom;
            if (picture) {
              useImageMenu.getState().open({ picture: { src: picture, name: item.name, draft: draft(anchor), path: item.path, deviceId }, x: left, y: top });
            } else setMenu({ item, anchor, left, top });
          }}>{body}</button>
        {onRemove && <button type="button" className="chat-chip-remove" aria-label={`${item.name} 빼기`} onClick={() => onRemove(item)}><X aria-hidden="true" /></button>}
      </li>;
    })}
    {pending > 0 && <li className="chat-chip" data-kind="pending" role="status"><span className="chat-chip-spin" aria-hidden="true" /><span className="chat-chip-name">올리는 중{pending > 1 ? ` ${pending}개` : ""}</span></li>}
    {menu && <AttachmentMenu item={menu.item} anchor={menu.anchor} position={menu} deviceId={deviceId}
      open={() => open(menu.item, menu.anchor)} close={() => setMenu(null)} />}
  </ul>;
}

type PickerProps = { has: (item: ChatAttachment) => boolean; toggle: (item: ChatAttachment) => void };

/** 고른 표시가 붙는 줄 끝 단추. */
function Mark({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return <button type="button" className="chat-pick-mark" data-on={on || undefined} aria-pressed={on} aria-label={label} data-tooltip={label}
    onClick={(event) => { event.stopPropagation(); onClick(); }}>{on ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}</button>;
}

/** Relay 메모와 폴더를 고른다. 본문이 아니라 ID가 봇에게 간다. */
function NotePicker({ has, toggle }: PickerProps) {
  const items = useNotes((state) => state.items);
  const status = useNotes((state) => state.status);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const map = useMemo(() => childMap(items), [items]);
  const needle = query.trim();
  const rows = useMemo(() => (needle
    ? search(items, needle).slice(0, 100).map((item) => ({ item, depth: 0, hasChildren: false }))
    : visibleRows(items, expanded, map)), [items, needle, expanded, map]);
  const attachmentOf = (item: Item): ChatAttachment => ({ kind: item.kind, name: clip(labelOf(item)), id: item.id });
  const flip = (id: string) => setExpanded((current) => {
    const next = { ...current };
    if (next[id]) delete next[id]; else next[id] = true;
    return next;
  });

  return <>
    <label className="chat-pick-search"><Search aria-hidden="true" />
      <input type="search" value={query} placeholder="메모 찾기" aria-label="메모 찾기" autoFocus={!touchScreen} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="chat-pick-list" role="listbox" aria-label="Relay 메모" aria-multiselectable="true">
      {rows.length === 0 && <p className="chat-pick-empty">{status === "loading" ? "메모를 불러오는 중…" : needle ? "찾는 메모가 없습니다." : "메모가 없습니다."}</p>}
      {rows.map(({ item, depth, hasChildren }) => {
        const attachment = attachmentOf(item);
        const on = has(attachment);
        const where = needle ? pathOf(items, item.parentId).map((folder) => folder.name).join(" › ") : "";
        if (item.kind === "folder") {
          return <div key={item.id} className="chat-pick-row" data-kind="folder" style={{ paddingLeft: 6 + depth * 14 }}>
            <button type="button" className="chat-pick-main" aria-expanded={needle ? undefined : Boolean(expanded[item.id])} disabled={Boolean(needle) || !hasChildren} onClick={() => flip(item.id)}>
              <ChevronRight className="chat-pick-caret" data-open={expanded[item.id] || undefined} data-hidden={needle || !hasChildren ? "" : undefined} aria-hidden="true" />
              <Folder aria-hidden="true" /><span className="chat-pick-name">{labelOf(item)}</span>
              {where && <span className="chat-pick-where">{where}</span>}
            </button>
            <Mark on={on} label={on ? `${labelOf(item)} 폴더 빼기` : `${labelOf(item)} 폴더 붙이기`} onClick={() => toggle(attachment)} />
          </div>;
        }
        return <div key={item.id} className="chat-pick-row" data-kind="note" data-on={on || undefined} style={{ paddingLeft: 6 + depth * 14 }}>
          <button type="button" className="chat-pick-main" role="option" aria-selected={on} onClick={() => toggle(attachment)}>
            <span className="chat-pick-caret" data-hidden="" aria-hidden="true" />
            <FileText aria-hidden="true" /><span className="chat-pick-name">{labelOf(item)}</span>
            {where && <span className="chat-pick-where">{where}</span>}
          </button>
          {on && <Check className="chat-pick-check" aria-hidden="true" />}
        </div>;
      })}
    </div>
    <p className="chat-pick-foot">메모는 본문 대신 ID로 전합니다. 봇이 <code>relay memo --find</code>로 읽습니다.</p>
  </>;
}

/** 원격 서버의 파일(`remote:/…`)은 봇이 이 PC에서 읽을 수 없으므로 고르지 않는다. */
const onThisPc = (target: string) => !/^remote:/i.test(target);
const byName = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
/** 탐색기에서 마지막으로 본 폴더. 팝오버를 다시 열어도 그 자리에서 시작한다. */
let lastFolder: { pc: string; path: string | null } | null = null;

export type TreeEntry = Pick<FileEntry, "name" | "path" | "kind" | "size">;
export const fileAttachment = (entry: TreeEntry): ChatAttachment => ({
  kind: entry.kind === "directory" ? "directory" : "file", name: clip(entry.name || entry.path), path: entry.path, ...(entry.size !== null && entry.kind === "file" ? { size: entry.size } : {}),
});

/** 첨부용 즐겨찾기는 폴더 외에 파일도 담는다. 다른 PC에서는 해당 경로를 노출하지 않는다. */
function readFavorites(key: string): TreeEntry[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(items) ? items.filter((item) => item && typeof item.name === "string" &&
      typeof item.path === "string" && onThisPc(item.path) && (item.kind === "file" || item.kind === "directory")) : [];
  } catch { return []; }
}

/** 이 PC의 파일과 폴더를 고른다. 경로가 봇에게 간다. */
function FilePicker({ has, toggle, pc }: PickerProps & { pc: string }) {
  const [location, setLocation] = useState<string | null>(lastFolder?.pc === pc ? lastFolder.path : null);
  const [places, setPlaces] = useState<Places | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const storageKey = "relay-chat-favorites:" + pc;
  const [favorites, setFavorites] = useState(() => readFavorites(storageKey));
  const [menu, setMenu] = useState<{ entry: TreeEntry; anchor: HTMLElement; left: number; top: number } | null>(null);
  const pathKey = (path: string) => places?.platform === "win32" ? path.replaceAll("/", "\\").toLowerCase() : path;
  const pinned = new Set(favorites.map((entry) => pathKey(entry.path)));
  function context(event: MouseEvent<HTMLElement>, entry: TreeEntry) {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget.querySelector("button") ?? event.currentTarget;
    const box = anchor.getBoundingClientRect();
    setMenu({ entry, anchor, left: event.clientX || box.left, top: event.clientY || box.bottom });
  }
  function favorite({ name, kind, path }: TreeEntry) {
    const next = pinned.has(pathKey(path)) ? favorites.filter((item) => pathKey(item.path) !== pathKey(path))
      : [...favorites, { name, kind, path, size: null }];
    setFavorites(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { useChat.getState().say("즐겨찾기를 저장하지 못했습니다. 이 창에서만 유지됩니다."); }
  }
  const popup = menu && <ChatContextMenu key={menu.entry.path} anchor={menu.anchor} position={menu} close={() => setMenu((current) => current === menu ? null : current)}
    items={[{ kind: "item", id: "favorite", label: pinned.has(pathKey(menu.entry.path)) ? "즐겨찾기에서 제거" : "즐겨찾기에 추가",
      onSelect: () => favorite(menu.entry) }]} />;

  useEffect(() => {
    const controller = new AbortController();
    getJson<Places>("/api/v1/files/places", controller.signal).then(setPlaces).catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "파일을 볼 수 없습니다."); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    lastFolder = { pc, path: location };
    setFilter("");
    setError(null);
    if (location === null) { setListing(null); return; }
    const controller = new AbortController();
    getJson<Listing>(listUrl(location), controller.signal).then(setListing).catch((reason) => {
      if (controller.signal.aborted) return;
      setListing(null);
      setError(reason instanceof Error ? reason.message : "폴더를 읽지 못했습니다.");
    });
    return () => controller.abort();
  }, [location, pc]);

  /** 찾는 칸에 절대 경로를 붙여 넣고 Enter를 누르면 그 폴더로 간다. */
  const jump = (event: KeyboardEvent<HTMLInputElement>) => {
    const target = filter.trim().replace(/^"(.*)"$/, "$1");
    if (event.key !== "Enter" || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(target)) return;
    event.preventDefault();
    if (target === location) setFilter(""); else setLocation(target);
  };
  const finder = (placeholder: string) => <label className="chat-pick-search"><Search aria-hidden="true" />
    <input type="search" value={filter} placeholder={placeholder} aria-label={placeholder} autoFocus={!touchScreen} onChange={(event) => setFilter(event.target.value)} onKeyDown={jump} /></label>;

  function row(entry: TreeEntry, shortcut = false) {
    const attachment = fileAttachment(entry);
    const on = has(attachment), directory = entry.kind === "directory";
    const Icon = directory ? Folder : FileIcon;
    return <div key={entry.path} className="chat-pick-row" data-kind={entry.kind} data-on={on || undefined}
      data-tooltip={entry.path} onContextMenu={(event) => context(event, entry)}>
      <button type="button" className="chat-pick-main" role={directory ? undefined : "option"} aria-selected={directory ? undefined : on}
        onClick={() => directory ? setLocation(entry.path) : toggle(attachment)}>
        <Star className="chat-pick-caret chat-pick-star" data-pinned={!shortcut && pinned.has(pathKey(entry.path)) || undefined} aria-hidden="true" />
        <Icon aria-hidden="true" /><span className="chat-pick-name">{entry.name}</span>
        {shortcut && <span className="chat-pick-where" aria-hidden="true">{entry.path}</span>}
      </button>
      {directory ? <Mark on={on} label={on ? `${entry.name} 폴더 빼기` : `${entry.name} 폴더 붙이기`} onClick={() => toggle(attachment)} />
        : on && <Check className="chat-pick-check" aria-hidden="true" />}
    </div>;
  }

  if (location === null) {
    const starts = places ? [...places.places.map((place) => ({ key: `p:${place.path}`, label: place.label, path: place.path, Icon: Folder })),
      ...places.drives.filter((drive) => onThisPc(drive.path)).map((drive) => ({ key: `d:${drive.path}`, label: drive.label || drive.path, path: drive.path, Icon: HardDrive }))] : [];
    return <>
      {finder("경로를 붙여 넣고 Enter")}
      <div className="chat-pick-list" role="list" aria-label="이 PC의 위치">
        {favorites.length > 0 && <div role="listitem" className="chat-pick-favorites">
          <strong><Star aria-hidden="true" />즐겨찾기</strong>
          <div role="listbox" aria-label="즐겨찾기" aria-multiselectable="true">{favorites.map((entry) => row(entry, true))}</div>
        </div>}
        {!places && !error && <p className="chat-pick-empty">위치를 불러오는 중…</p>}
        {error && <p className="chat-pick-empty" role="alert">{error}</p>}
        {starts.map(({ key, label, path, Icon }) => <div key={key} className="chat-pick-row" data-kind="directory" role="listitem"
          onContextMenu={(event) => context(event, { path, name: label, kind: "directory", size: null })}>
          <button type="button" className="chat-pick-main" onClick={() => setLocation(path)}>
            <Star className="chat-pick-caret chat-pick-star" data-pinned={pinned.has(pathKey(path)) || undefined} aria-hidden="true" />
            <Icon aria-hidden="true" /><span className="chat-pick-name">{label}</span>
            <ChevronRight className="chat-pick-go" aria-hidden="true" />
          </button>
        </div>)}
      </div>
      {popup}
      <p className="chat-pick-foot">파일과 폴더는 이 PC의 경로로 전합니다. 봇이 직접 열어 봅니다.</p>
    </>;
  }

  const needle = /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(filter.trim()) ? "" : filter.trim().toLocaleLowerCase("ko-KR");
  const current = listing && listing.path === location ? listing : null;
  // 폴더 먼저, 이름 순(숫자는 크기대로).
  const entries = current ? current.entries.filter((entry) => !entry.hidden && onThisPc(entry.path) && (!needle || entry.name.toLocaleLowerCase("ko-KR").includes(needle)))
    .sort((a, b) => (a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : byName.compare(a.name, b.name))) : [];
  const folder: TreeEntry | null = current ? { name: current.name || current.path, path: current.path, kind: "directory", size: null } : null;
  const here = folder && fileAttachment(folder);
  return <>
    <div className="chat-pick-path" onContextMenu={(event) => { if (folder) context(event, folder); }}>
      <button type="button" className="chat-pick-up" aria-label={current?.parent ? "위 폴더로" : "위치 목록으로"} data-tooltip={current?.parent ? "위 폴더로" : "위치 목록으로"}
        onClick={() => setLocation(current?.parent && onThisPc(current.parent) ? current.parent : null)}><ArrowLeft aria-hidden="true" /></button>
      <button type="button" className="chat-pick-up" aria-label="즐겨찾기 및 위치 목록" data-tooltip="즐겨찾기 및 위치 목록"
        onClick={() => setLocation(null)}><Star className={pinned.has(pathKey(location)) ? "chat-pick-star" : undefined} aria-hidden="true" /></button>
      <span className="chat-pick-here" data-tooltip={current?.path ?? location}>{current?.name || location}</span>
      {here && <button type="button" className="chat-pick-this" data-on={has(here) || undefined} aria-pressed={has(here)} onClick={() => toggle(here)}>
        {has(here) ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}이 폴더</button>}
    </div>
    {finder("이 폴더에서 찾기 · 경로는 Enter")}
    <div className="chat-pick-list" role="listbox" aria-label="파일과 폴더" aria-multiselectable="true">
      {error && <p className="chat-pick-empty" role="alert">{error}</p>}
      {!error && !current && <p className="chat-pick-empty">폴더를 읽는 중…</p>}
      {current && entries.length === 0 && <p className="chat-pick-empty">{needle ? "찾는 항목이 없습니다." : "빈 폴더입니다."}</p>}
      {entries.map((entry) => row(entry))}
      {current?.truncated && <p className="chat-pick-empty">항목이 많아 앞부분만 보입니다. 이름으로 찾아 보세요.</p>}
    </div>
    {popup}
  </>;
}

const lower = (value: string) => value.toLocaleLowerCase("ko-KR");

/** Relay 블루프린트를 고른다. 설계도의 ID가 봇에게 간다. */
function BlueprintPicker({ has, toggle }: PickerProps) {
  const blueprints = useBlueprints((state) => state.blueprints);
  const status = useBlueprints((state) => state.status);
  const [query, setQuery] = useState("");
  const needle = lower(query.trim());
  const rows = useMemo(() => Object.values(blueprints)
    .filter((item) => !needle || [item.title, item.project, item.slug ?? "", item.id].some((value) => lower(value).includes(needle)))
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200), [blueprints, needle]);

  return <>
    <label className="chat-pick-search"><Search aria-hidden="true" />
      <input type="search" value={query} placeholder="블루프린트 찾기" aria-label="블루프린트 찾기" autoFocus={!touchScreen} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="chat-pick-list" role="listbox" aria-label="Relay 블루프린트" aria-multiselectable="true">
      {rows.length === 0 && <p className="chat-pick-empty">{status === "loading" ? "블루프린트를 불러오는 중…" : needle ? "찾는 블루프린트가 없습니다." : "블루프린트가 없습니다."}</p>}
      {rows.map((item) => {
        const name = item.title.trim() || "제목 없는 블루프린트";
        const attachment: ChatAttachment = { kind: "blueprint", name: clip(name), id: item.id };
        const on = has(attachment);
        const where = [item.project, item.slug].filter(Boolean).join(" · ");
        return <div key={item.id} className="chat-pick-row" data-kind="blueprint" data-on={on || undefined}>
          <button type="button" className="chat-pick-main" role="option" aria-selected={on} onClick={() => toggle(attachment)}>
            <Workflow aria-hidden="true" /><span className="chat-pick-name">{name}</span>
            {where && <span className="chat-pick-where">{where}</span>}
          </button>
          {on && <Check className="chat-pick-check" aria-hidden="true" />}
        </div>;
      })}
    </div>
    <p className="chat-pick-foot">블루프린트는 ID로 전합니다. 봇이 <code>relay blueprint</code>로 설계도를 읽습니다.</p>
  </>;
}

/** 명령에 그대로 적히는 세션 ID의 꼴. 서버(코어의 parseChatAttachment)와 같다. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/;

/** Relay에 기록된 세션을 고른다. 회사 식별자와 세션 ID가 봇에게 간다. */
function SessionPicker({ has, toggle }: PickerProps) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Session[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const needle = query.trim();

  useEffect(() => {
    const controller = new AbortController();
    // 글자를 칠 때마다 묻지 않도록 잠깐 기다렸다가 찾는다.
    const timer = window.setTimeout(() => {
      getJson<ListData>(`/api/v1/sessions?${new URLSearchParams({ limit: "60", ...(needle ? { q: needle } : {}) })}`, controller.signal)
        .then((data) => { setItems(data.items); setError(null); })
        .catch((reason) => { if (!controller.signal.aborted) { setItems([]); setError(reason instanceof Error ? reason.message : "세션을 불러오지 못했습니다."); } });
    }, needle ? 220 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [needle]);

  const rows = (items ?? []).filter((session) => SESSION_ID.test(session.providerSessionId));
  return <>
    <label className="chat-pick-search"><Search aria-hidden="true" />
      <input type="search" value={query} placeholder="세션 찾기 · 이름, 요약, 경로" aria-label="세션 찾기" autoFocus={!touchScreen} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="chat-pick-list" role="listbox" aria-label="Relay 세션" aria-multiselectable="true">
      {error && <p className="chat-pick-empty" role="alert">{error}</p>}
      {!error && items === null && <p className="chat-pick-empty">세션을 불러오는 중…</p>}
      {!error && items !== null && rows.length === 0 && <p className="chat-pick-empty">{needle ? "찾는 세션이 없습니다." : "기록된 세션이 없습니다."}</p>}
      {rows.map((session) => {
        const name = session.sessionName?.trim() || session.providerSessionId;
        const attachment: ChatAttachment = { kind: "session", name: clip(name), id: session.providerSessionId, provider: session.provider };
        const on = has(attachment);
        const where = [session.agent, session.status ? STATUS_LABELS[session.status] : "", relativeTime(session.updatedAt)].filter(Boolean).join(" · ");
        return <div key={session.id} className="chat-pick-row" data-kind="session" data-on={on || undefined} data-tooltip={session.summary.split("\n")[0]}>
          <button type="button" className="chat-pick-main" role="option" aria-selected={on} onClick={() => toggle(attachment)}>
            <History aria-hidden="true" /><span className="chat-pick-name">{name}</span>
            <span className="chat-pick-where">{where}</span>
          </button>
          {on && <Check className="chat-pick-check" aria-hidden="true" />}
        </div>;
      })}
    </div>
    <p className="chat-pick-foot">세션은 ID로 전합니다. 봇이 <code>relay show</code>로 요약과 이력을 읽습니다.</p>
  </>;
}

/** Relay Chat의 다른 채팅을 고른다. 보낼 때 그 대화를 기록 파일로 내보내 경로를 전한다. */
function ChatPicker({ has, toggle, current }: PickerProps & { current?: string }) {
  const threads = useChat((state) => state.threads);
  const [query, setQuery] = useState("");
  const needle = lower(query.trim());
  const rows = useMemo(() => threads
    .filter((thread) => thread.id !== current && (!needle || [thread.title, thread.targetName, thread.preview].some((value) => lower(value).includes(needle))))
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, 200), [threads, current, needle]);

  return <>
    <label className="chat-pick-search"><Search aria-hidden="true" />
      <input type="search" value={query} placeholder="채팅 찾기" aria-label="채팅 찾기" autoFocus={!touchScreen} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="chat-pick-list" role="listbox" aria-label="다른 채팅" aria-multiselectable="true">
      {rows.length === 0 && <p className="chat-pick-empty">{needle ? "찾는 채팅이 없습니다." : "붙일 다른 채팅이 없습니다."}</p>}
      {rows.map((thread) => {
        const attachment: ChatAttachment = { kind: "chat", name: clip(thread.title), id: thread.id };
        const on = has(attachment);
        return <div key={thread.id} className="chat-pick-row" data-kind="chat" data-on={on || undefined} data-tooltip={thread.preview}>
          <button type="button" className="chat-pick-main" role="option" aria-selected={on} onClick={() => toggle(attachment)}>
            <MessagesSquare aria-hidden="true" /><span className="chat-pick-name">{thread.title}</span>
            <span className="chat-pick-where">{thread.targetName} · {relativeTime(new Date(thread.lastMessageAt).toISOString())}</span>
          </button>
          {on && <Check className="chat-pick-check" aria-hidden="true" />}
        </div>;
      })}
    </div>
    <p className="chat-pick-foot">보내는 때의 대화를 기록 파일로 내보내 경로로 전합니다. 봇이 직접 열어 봅니다.</p>
  </>;
}

type View = "menu" | "notes" | "blueprints" | "sessions" | "chats" | "files";
const TITLES: Record<Exclude<View, "menu">, string> = { notes: "Relay 메모", blueprints: "블루프린트", sessions: "Relay 세션", chats: "다른 채팅", files: "파일 탐색기" };

/** 테두리를 끄는 동안 긴 파일·메모 목록을 다시 정렬하거나 그리지 않는다. */
const AttachPicker = memo(function AttachPicker({ view, attachments, onToggle, threadId }: {
  view: Exclude<View, "menu">; attachments: ChatAttachment[]; onToggle: (item: ChatAttachment) => void; threadId?: string;
}) {
  const pc = useChat((state) => currentCredentials()?.pc ?? state.pc?.id ?? "local");
  const keys = useMemo(() => new Set(attachments.map(attachmentKey)), [attachments]);
  const has = (item: ChatAttachment) => keys.has(attachmentKey(item));
  const toggle = (item: ChatAttachment) => {
    if (!has(item) && attachments.length >= MAX_CHAT_ATTACHMENTS) { useChat.getState().say(`한 번에 ${MAX_CHAT_ATTACHMENTS}개까지 붙일 수 있습니다.`); return; }
    onToggle(item);
  };
  if (view === "notes") return <NotePicker has={has} toggle={toggle} />;
  if (view === "blueprints") return <BlueprintPicker has={has} toggle={toggle} />;
  if (view === "sessions") return <SessionPicker has={has} toggle={toggle} />;
  if (view === "chats") return <ChatPicker has={has} toggle={toggle} current={threadId} />;
  return <FilePicker key={pc} pc={pc} has={has} toggle={toggle} />;
});

/** 입력창의 `+`. 누르면 위로 팝오버가 떠서 Relay 메모나 이 PC의 파일을 골라 붙인다. */
export function AttachMenu({ attachments, onToggle, onUpload, disabled, threadId }: {
  attachments: ChatAttachment[]; onToggle: (item: ChatAttachment) => void; onUpload: (files: File[]) => Promise<boolean>; disabled?: boolean;
  /** 지금 채팅. 「다른 채팅」에서 자신은 뺀다. */
  threadId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("menu");
  const picker = useRef<HTMLInputElement>(null);
  const mobile = useMobileApp() !== null;
  const resize = useAttachResize(open);
  const full = attachments.length >= MAX_CHAT_ATTACHMENTS;
  const choice = (next: Exclude<View, "menu">, Icon: LucideIcon, label: string, hint: string) =>
    <button type="button" className="chat-attach-choice" role="menuitem" onClick={() => { if (!mobile) resize.restore(); setView(next); }}>
      <span className="chat-attach-icon" data-kind={next}><Icon aria-hidden="true" /></span>
      <span className="chat-attach-text"><strong>{label}</strong><small>{hint}</small></span>
      <ChevronRight className="chat-pick-go" aria-hidden="true" />
    </button>;

  return <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) { resize.reset(); setView("menu"); } }}>
    <Popover.Anchor virtualRef={resize.anchor} />
    <Popover.Trigger asChild>
      <button ref={resize.trigger} type="button" className="chat-plus" data-open={open || undefined} aria-label="첨부" data-tooltip="메모·블루프린트·세션·채팅·파일·스케치 붙이기" disabled={disabled}><Plus aria-hidden="true" /></button>
    </Popover.Trigger>
    <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-hidden="true"
      onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) onUpload(files); }} />
    <Popover.Portal>
      <Popover.Content className="chat-attach material-menu" data-view={view} side="top" align="start" sideOffset={resize.box ? 0 : 10} alignOffset={resize.box ? 0 : -6} collisionPadding={12}
        avoidCollisions={!resize.box} data-sized={resize.box ? "" : undefined} style={resize.box ? { width: resize.box.width, height: resize.box.height } : undefined}
        onEscapeKeyDown={(event) => { if (event.target instanceof Element && event.target.closest(".chat-link-menu")) event.preventDefault(); }}
        aria-label={view === "menu" ? "붙일 것 고르기" : TITLES[view]}
        onCloseAutoFocus={(event) => { event.preventDefault(); if (!touchScreen && !document.querySelector('[data-window="sketch"][data-focused]')) document.querySelector<HTMLElement>(".chat-editor")?.focus({ preventScroll: true }); }}>
        {view === "menu" ? <div className="chat-attach-menu" role="menu" aria-label="붙일 것 고르기">
          {choice("notes", FileText, "Relay 메모", "메모나 폴더를 ID로 전합니다")}
          {choice("blueprints", Workflow, "블루프린트", "설계도를 ID로 전합니다")}
          {choice("sessions", History, "Relay 세션", "기록된 세션의 요약과 이력을 ID로 전합니다")}
          {choice("chats", MessagesSquare, "다른 채팅", "지난 대화를 기록 파일로 전합니다")}
          <hr className="chat-attach-rule" />
          <button type="button" className="chat-attach-choice" role="menuitem" disabled={full} onClick={() => {
            setOpen(false);
            openSketch({ attach: async (file) => {
              if (!await onUpload([file])) throw new Error("스케치를 첨부하지 못했습니다. 첨부 한도와 연결을 확인하세요.");
            } });
          }}>
            <span className="chat-attach-icon" data-kind="sketch"><PencilRuler aria-hidden="true" /></span>
            <span className="chat-attach-text"><strong>스케치 추가</strong><small>직접 그리거나 캡처한 그림 위에 표시합니다</small></span>
          </button>
          {choice("files", FolderOpen, "파일 탐색기", "이 PC의 파일·폴더를 경로로 전합니다")}
          <button type="button" className="chat-attach-choice" role="menuitem" onClick={() => { setOpen(false); picker.current?.click(); }}>
            <span className="chat-attach-icon" data-kind="upload"><Upload aria-hidden="true" /></span>
            <span className="chat-attach-text"><strong>그림·파일 올리기</strong><small>{mobile ? "이 기기의 사진과 파일을 골라 붙입니다" : "붙여 넣거나(Ctrl+V) 끌어 놓아도 됩니다"}</small></span>
          </button>
        </div> : <div className="chat-attach-panel">
          <div className="chat-attach-head">
            <button type="button" className="chat-pick-up" aria-label="붙일 것 고르기로 돌아가기" data-tooltip="뒤로" onClick={() => { resize.reset(); setView("menu"); }}><ArrowLeft aria-hidden="true" /></button>
            <strong>{TITLES[view]}</strong>
            <span className="chat-attach-count">{attachments.length ? `${attachments.length}개 붙임` : ""}</span>
            <button type="button" className="chat-attach-done" onClick={() => setOpen(false)}>완료</button>
          </div>
          <AttachPicker view={view} attachments={attachments} onToggle={onToggle} threadId={threadId} />
        </div>}
        {!mobile && view !== "menu" && resize.handles}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
