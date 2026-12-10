import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover } from "radix-ui";
import { ArrowLeft, Check, ChevronRight, File as FileIcon, FileText, Folder, FolderOpen, HardDrive, Image as ImageIcon, Paperclip, Plus, Search, Upload, X, type LucideIcon } from "lucide-react";
import { chatUploadIdOf, MAX_CHAT_ATTACHMENTS, MAX_CHAT_UPLOAD_BYTES } from "@relay/core";
import { getJson, listUrl, type FileEntry, type Listing, type Places } from "../../lib/files";
import { childMap, labelOf, pathOf, search, useNotes, visibleRows, type Item } from "../../lib/notes";
import { imageFilesOf } from "../../lib/note-images";
import { openLocalFile, openLocalFolder, openMemo } from "../../lib/chat-open";
import { popoutApp } from "../../lib/popout";
import { useChat, type ChatAttachment } from "../../lib/chat";

/** 같은 첨부인지 가리는 열쇠(메모는 ID, 파일은 경로). */
export const attachmentKey = (item: ChatAttachment) => `${item.kind === "note" || item.kind === "folder" ? "memo" : "path"}:${item.id ?? item.path}`;

const clip = (value: string, max = 200) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const ICONS: Record<ChatAttachment["kind"], LucideIcon> = { note: FileText, folder: Folder, file: FileIcon, directory: FolderOpen, image: ImageIcon, upload: Paperclip };
const KIND_LABEL: Record<ChatAttachment["kind"], string> = { note: "Relay 메모", folder: "Relay 메모 폴더", file: "파일", directory: "폴더", image: "그림", upload: "올린 파일" };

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

/** 첨부를 누르면: 메모는 메모 창에서, 파일과 그림은 뷰어 창에서 연다. */
function openAttachment(item: ChatAttachment) {
  if (item.kind === "note" || item.kind === "folder") {
    if (!item.id || !openMemo(item.id)) useChat.getState().say("메모를 찾지 못했습니다. 지워졌을 수 있습니다.");
    return;
  }
  if (!item.path) return;
  if (item.kind === "directory") openLocalFolder(item.path); else openLocalFile(item.path, item.name, item.size ?? null);
}

/** 첨부 칩. onRemove가 있으면 보내기 전의 칩(빼기 단추), 없으면 보낸 말에 붙은 칩이다. */
export function AttachmentChips({ items, onRemove, pending = 0 }: { items: ChatAttachment[]; onRemove?: (item: ChatAttachment) => void; pending?: number }): ReactNode {
  if (!items.length && !pending) return null;
  return <ul className="chat-chips" aria-label="첨부">
    {items.map((item) => {
      const Icon = ICONS[item.kind];
      const uploadId = item.kind === "image" && item.path ? chatUploadIdOf(item.path) : null;
      // 별도 창에는 파일 탐색기가 없어 폴더는 열지 않는다.
      const opens = item.kind !== "directory" || !popoutApp;
      const body = <>
        {uploadId ? <img className="chat-chip-thumb" src={`/api/v1/chats/uploads/${uploadId}`} alt="" loading="lazy" /> : <Icon aria-hidden="true" />}
        <span className="chat-chip-name">{item.name}</span>
      </>;
      return <li key={attachmentKey(item)} className="chat-chip" data-kind={item.kind} title={`${KIND_LABEL[item.kind]} · ${item.path ?? item.name}`}>
        {opens ? <button type="button" className="chat-chip-open" aria-label={`${KIND_LABEL[item.kind]} ${item.name} 열기`} onClick={() => openAttachment(item)}>{body}</button> : <span className="chat-chip-open">{body}</span>}
        {onRemove && <button type="button" className="chat-chip-remove" aria-label={`${item.name} 빼기`} onClick={() => onRemove(item)}><X aria-hidden="true" /></button>}
      </li>;
    })}
    {pending > 0 && <li className="chat-chip" data-kind="pending" role="status"><span className="chat-chip-spin" aria-hidden="true" /><span className="chat-chip-name">올리는 중{pending > 1 ? ` ${pending}개` : ""}</span></li>}
  </ul>;
}

type PickerProps = { has: (item: ChatAttachment) => boolean; toggle: (item: ChatAttachment) => void };

/** 고른 표시가 붙는 줄 끝 단추. */
function Mark({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return <button type="button" className="chat-pick-mark" data-on={on || undefined} aria-pressed={on} aria-label={label} title={label}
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
      <input type="search" value={query} placeholder="메모 찾기" aria-label="메모 찾기" autoFocus onChange={(event) => setQuery(event.target.value)} /></label>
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
let lastFolder: string | null = null;

/** 이 PC의 파일과 폴더를 고른다. 경로가 봇에게 간다. */
function FilePicker({ has, toggle }: PickerProps) {
  const [location, setLocation] = useState<string | null>(lastFolder);
  const [places, setPlaces] = useState<Places | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    getJson<Places>("/api/v1/files/places", controller.signal).then(setPlaces).catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "파일을 볼 수 없습니다."); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    lastFolder = location;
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
  }, [location]);

  /** 찾는 칸에 절대 경로를 붙여 넣고 Enter를 누르면 그 폴더로 간다. */
  const jump = (event: KeyboardEvent<HTMLInputElement>) => {
    const target = filter.trim().replace(/^"(.*)"$/, "$1");
    if (event.key !== "Enter" || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(target)) return;
    event.preventDefault();
    if (target === location) setFilter(""); else setLocation(target);
  };
  const finder = (placeholder: string) => <label className="chat-pick-search"><Search aria-hidden="true" />
    <input type="search" value={filter} placeholder={placeholder} aria-label={placeholder} autoFocus onChange={(event) => setFilter(event.target.value)} onKeyDown={jump} /></label>;
  const attachmentOf = (entry: Pick<FileEntry, "name" | "path" | "kind" | "size">): ChatAttachment => ({
    kind: entry.kind === "directory" ? "directory" : "file", name: clip(entry.name || entry.path), path: entry.path, ...(entry.size !== null && entry.kind === "file" ? { size: entry.size } : {}),
  });

  if (location === null) {
    const starts = places ? [...places.places.map((place) => ({ key: `p:${place.path}`, label: place.label, path: place.path, Icon: Folder })),
      ...places.drives.filter((drive) => onThisPc(drive.path)).map((drive) => ({ key: `d:${drive.path}`, label: drive.label || drive.path, path: drive.path, Icon: HardDrive }))] : [];
    return <>
      {finder("경로를 붙여 넣고 Enter")}
      <div className="chat-pick-list" role="list" aria-label="이 PC의 위치">
        {!places && !error && <p className="chat-pick-empty">위치를 불러오는 중…</p>}
        {error && <p className="chat-pick-empty" role="alert">{error}</p>}
        {starts.map(({ key, label, path, Icon }) => <div key={key} className="chat-pick-row" data-kind="directory" role="listitem">
          <button type="button" className="chat-pick-main" onClick={() => setLocation(path)}>
            <span className="chat-pick-caret" data-hidden="" aria-hidden="true" /><Icon aria-hidden="true" /><span className="chat-pick-name">{label}</span>
            <ChevronRight className="chat-pick-go" aria-hidden="true" />
          </button>
        </div>)}
      </div>
      <p className="chat-pick-foot">파일과 폴더는 이 PC의 경로로 전합니다. 봇이 직접 열어 봅니다.</p>
    </>;
  }

  const needle = /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(filter.trim()) ? "" : filter.trim().toLocaleLowerCase("ko-KR");
  const current = listing && listing.path === location ? listing : null;
  // 폴더 먼저, 이름 순(숫자는 크기대로).
  const entries = current ? current.entries.filter((entry) => !entry.hidden && onThisPc(entry.path) && (!needle || entry.name.toLocaleLowerCase("ko-KR").includes(needle)))
    .sort((a, b) => (a.kind !== b.kind ? (a.kind === "directory" ? -1 : 1) : byName.compare(a.name, b.name))) : [];
  const here: ChatAttachment | null = current ? attachmentOf({ name: current.name, path: current.path, kind: "directory", size: null }) : null;
  return <>
    <div className="chat-pick-path">
      <button type="button" className="chat-pick-up" aria-label={current?.parent ? "위 폴더로" : "위치 목록으로"} title={current?.parent ? "위 폴더로" : "위치 목록으로"}
        onClick={() => setLocation(current?.parent && onThisPc(current.parent) ? current.parent : null)}><ArrowLeft aria-hidden="true" /></button>
      <span className="chat-pick-here" title={current?.path ?? location}>{current?.name || location}</span>
      {here && <button type="button" className="chat-pick-this" data-on={has(here) || undefined} aria-pressed={has(here)} onClick={() => toggle(here)}>
        {has(here) ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}이 폴더</button>}
    </div>
    {finder("이 폴더에서 찾기 · 경로는 Enter")}
    <div className="chat-pick-list" role="listbox" aria-label="파일과 폴더" aria-multiselectable="true">
      {error && <p className="chat-pick-empty" role="alert">{error}</p>}
      {!error && !current && <p className="chat-pick-empty">폴더를 읽는 중…</p>}
      {current && entries.length === 0 && <p className="chat-pick-empty">{needle ? "찾는 항목이 없습니다." : "빈 폴더입니다."}</p>}
      {entries.map((entry) => {
        const attachment = attachmentOf(entry);
        const on = has(attachment);
        if (entry.kind === "directory") {
          return <div key={entry.path} className="chat-pick-row" data-kind="directory">
            <button type="button" className="chat-pick-main" onClick={() => setLocation(entry.path)}>
              <span className="chat-pick-caret" data-hidden="" aria-hidden="true" /><Folder aria-hidden="true" /><span className="chat-pick-name">{entry.name}</span>
            </button>
            <Mark on={on} label={on ? `${entry.name} 폴더 빼기` : `${entry.name} 폴더 붙이기`} onClick={() => toggle(attachment)} />
          </div>;
        }
        return <div key={entry.path} className="chat-pick-row" data-kind="file" data-on={on || undefined}>
          <button type="button" className="chat-pick-main" role="option" aria-selected={on} onClick={() => toggle(attachment)}>
            <span className="chat-pick-caret" data-hidden="" aria-hidden="true" /><FileIcon aria-hidden="true" /><span className="chat-pick-name">{entry.name}</span>
          </button>
          {on && <Check className="chat-pick-check" aria-hidden="true" />}
        </div>;
      })}
      {current?.truncated && <p className="chat-pick-empty">항목이 많아 앞부분만 보입니다. 이름으로 찾아 보세요.</p>}
    </div>
  </>;
}

type View = "menu" | "notes" | "files";
const TITLES: Record<Exclude<View, "menu">, string> = { notes: "Relay 메모", files: "파일 탐색기" };

/** 입력창의 `+`. 누르면 위로 팝오버가 떠서 Relay 메모나 이 PC의 파일을 골라 붙인다. */
export function AttachMenu({ attachments, onToggle, onUpload, disabled }: {
  attachments: ChatAttachment[]; onToggle: (item: ChatAttachment) => void; onUpload: (files: File[]) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("menu");
  const picker = useRef<HTMLInputElement>(null);
  const keys = useMemo(() => new Set(attachments.map(attachmentKey)), [attachments]);
  const full = attachments.length >= MAX_CHAT_ATTACHMENTS;
  const has = (item: ChatAttachment) => keys.has(attachmentKey(item));
  const toggle = (item: ChatAttachment) => {
    if (!has(item) && full) { useChat.getState().say(`한 번에 ${MAX_CHAT_ATTACHMENTS}개까지 붙일 수 있습니다.`); return; }
    onToggle(item);
  };
  const choice = (next: Exclude<View, "menu">, Icon: LucideIcon, label: string, hint: string) =>
    <button type="button" className="chat-attach-choice" role="menuitem" onClick={() => setView(next)}>
      <span className="chat-attach-icon" data-kind={next}><Icon aria-hidden="true" /></span>
      <span className="chat-attach-text"><strong>{label}</strong><small>{hint}</small></span>
      <ChevronRight className="chat-pick-go" aria-hidden="true" />
    </button>;

  return <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (next) setView("menu"); }}>
    <Popover.Trigger asChild>
      <button type="button" className="chat-plus" data-open={open || undefined} aria-label="첨부" title="메모·파일 붙이기" disabled={disabled}><Plus aria-hidden="true" /></button>
    </Popover.Trigger>
    <input ref={picker} type="file" multiple hidden tabIndex={-1} aria-hidden="true"
      onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) onUpload(files); }} />
    <Popover.Portal>
      <Popover.Content className="chat-attach material-menu" data-view={view} side="top" align="start" sideOffset={10} alignOffset={-6} collisionPadding={12}
        aria-label={view === "menu" ? "붙일 것 고르기" : TITLES[view]}
        onCloseAutoFocus={(event) => { event.preventDefault(); document.querySelector<HTMLTextAreaElement>(".chat-textarea")?.focus({ preventScroll: true }); }}>
        {view === "menu" ? <div className="chat-attach-menu" role="menu" aria-label="붙일 것 고르기">
          {choice("notes", FileText, "Relay 메모", "메모나 폴더를 ID로 전합니다")}
          {choice("files", FolderOpen, "파일 탐색기", "이 PC의 파일·폴더를 경로로 전합니다")}
          <button type="button" className="chat-attach-choice" role="menuitem" onClick={() => { setOpen(false); picker.current?.click(); }}>
            <span className="chat-attach-icon" data-kind="upload"><Upload aria-hidden="true" /></span>
            <span className="chat-attach-text"><strong>그림·파일 올리기</strong><small>붙여 넣거나(Ctrl+V) 끌어 놓아도 됩니다</small></span>
          </button>
        </div> : <div className="chat-attach-panel">
          <div className="chat-attach-head">
            <button type="button" className="chat-pick-up" aria-label="붙일 것 고르기로 돌아가기" title="뒤로" onClick={() => setView("menu")}><ArrowLeft aria-hidden="true" /></button>
            <strong>{TITLES[view]}</strong>
            <span className="chat-attach-count">{attachments.length ? `${attachments.length}개 붙임` : ""}</span>
            <button type="button" className="chat-attach-done" onClick={() => setOpen(false)}>완료</button>
          </div>
          {view === "notes" ? <NotePicker has={has} toggle={toggle} /> : <FilePicker has={has} toggle={toggle} />}
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
