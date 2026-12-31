import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Dialog } from "radix-ui";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Check, ChevronRight, Folder, FolderOpen, HardDrive, Search, X, type LucideIcon } from "lucide-react";
import { peerPaths } from "../../../remote/paths";
import { barePath, driveName, getJson, listUrl, peerPath, peerRef, useFiles, type Listing, type Places } from "../../lib/files";
import { Button } from "../ui/button";
import { favoritesOf, PLACE_ICONS } from "./files-tree";
import { sizable } from "../desktop/panel-size";

/** 원격 서버의 폴더(`remote:/…`)와 또 다른 PC의 폴더(`peer:…`)는 그 PC에서 도는 봇이 열 수 없으므로 고르지 않는다. */
const onSamePc = (target: string, pc?: string) => (pc ? peerPath(target)?.device === pc : !/^(?:remote|peer):/i.test(target));
const ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\|\/)/i;
const byName = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** 마지막으로 본 폴더와 PC. 창을 다시 열어도 같은 PC면 그 자리에서 시작한다. */
let lastFolder: string | null = null;
let lastPc: string | null = null;
/** 다른 PC의 폴더를 고를 때 PC마다 마지막으로 본 폴더. */
const lastAway = new Map<string, string>();

type Spot = { path: string; label: string; Icon: LucideIcon; tone: "place" | "folder" | "drive" };

/** 파일 탐색기 모양의 폴더 고르기 창. 한 번 누르면 고르고, 두 번 누르면 안으로 들어간다. 고른 폴더가 없으면 지금 보고 있는 폴더를 고른다.
 *  pc를 주면 그 PC의 폴더를 보이고, taken과 onPick은 그 PC에서 쓰는 경로 그대로다. */
export function FolderPickerDialog({ open, title, pc, taken, onPick, onClose, onCloseFocus }: {
  open: boolean; title: string; pc?: { id: string; name: string }; taken: string[]; onPick: (path: string) => void; onClose: () => void; onCloseFocus: () => void;
}) {
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="confirm-overlay planner-overlay planner-picker-overlay" />
      {/* 창이 열리면 목록에 초점을 두어 화살표로 바로 움직인다. 닫히면 부른 단추로 돌아간다. */}
      <Dialog.Content {...sizable("folder-picker")} className="folder-picker material-menu" aria-describedby={undefined} onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector<HTMLElement>(".folder-picker-list")?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); onCloseFocus(); }}>
        <FolderPicker title={title} pc={pc} taken={taken} onPick={(path) => { onPick(path); onClose(); }} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function FolderPicker({ title, pc, taken, onPick }: { title: string; pc?: { id: string; name: string }; taken: string[]; onPick: (path: string) => void }) {
  const away = pc?.id;
  const onThisPc = (target: string) => onSamePc(target, away);
  const [location, setLocation] = useState<string | null>(away ? lastAway.get(away) ?? null : lastFolder);
  const [picked, setPicked] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const favoritePaths = useFiles((state) => state.favorites);
  const listRef = useRef<HTMLDivElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  // 파일 탐색기 창과 같은 캐시를 쓴다.
  const places = useQuery({ queryKey: away ? ["files", "places", away] : ["files", "places"], retry: false, staleTime: 30_000, queryFn: async ({ signal }) => (away
    ? peerPaths(await getJson<Places>(`/api/v1/pcs/${encodeURIComponent(away)}/files/places`, signal), away) as Places : getJson<Places>("/api/v1/files/places", signal)) });
  const pcId = places.data?.pc?.id ?? null;
  const pcHome = places.data?.home && onThisPc(places.data.home) ? places.data.home : null;
  const samePc = pcId === null || lastPc === null || pcId === lastPc;
  const folder = (samePc ? location : null) ?? pcHome;
  const listing = useQuery({ queryKey: ["files", "list", folder], enabled: folder !== null, retry: false, staleTime: 2_000, queryFn: ({ signal }) => getJson<Listing>(listUrl(folder!), signal) });

  const go = (target: string) => { setLocation(target); setPicked(null); setFilter(""); };
  useEffect(() => {
    if (pcId !== null && lastPc !== null && pcId !== lastPc) { lastFolder = null; setLocation(null); setPicked(null); }
    if (pcId !== null) lastPc = pcId;
  }, [pcId]);
  useEffect(() => {
    if (!listing.data || !onThisPc(listing.data.path)) return;
    if (away) lastAway.set(away, listing.data.path); else lastFolder = listing.data.path;
  }, [listing.data]);
  // 폴더를 옮기면 목록의 처음부터 보이고, 경로는 끝(지금 폴더)이 보인다.
  useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
    const crumbs = crumbsRef.current;
    if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth;
  }, [listing.data?.path]);

  const spots = useMemo(() => {
    // 즐겨찾기는 이 화면의 PC에서 고른 것이다. 다른 PC에서는 그 PC의 사용자 폴더를 보인다.
    const favorites: Spot[] = favoritesOf(away ? null : favoritePaths, places.data).filter((item) => onThisPc(item.path))
      .map((item) => ({ path: item.path, label: item.label, Icon: item.place ? PLACE_ICONS[item.place] : Folder, tone: item.place ? "place" : "folder" }));
    const drives: Spot[] = (places.data?.drives ?? []).filter((drive) => onThisPc(drive.path)).map((drive) => ({ path: drive.path, label: driveName(drive), Icon: HardDrive, tone: "drive" }));
    return [{ id: "favorites", label: "즐겨찾기", items: favorites }, { id: "pc", label: pc?.name ?? "이 PC", items: drives }].filter((group) => group.items.length);
  }, [favoritePaths, places.data, away, pc?.name]);

  const typedPath = ABSOLUTE.test(filter.trim());
  const needle = typedPath ? "" : filter.trim().toLocaleLowerCase("ko-KR");
  const folders = useMemo(() => (listing.data?.entries ?? []).filter((entry) => entry.kind === "directory" && !entry.hidden && onThisPc(entry.path) && (!needle || entry.name.toLocaleLowerCase("ko-KR").includes(needle)))
    .sort((a, b) => byName.compare(a.name, b.name)), [listing.data, needle, away]);
  const selected = folders.find((entry) => entry.path === picked) ?? null;
  const target = selected ?? (listing.data ? { name: listing.data.name, path: listing.data.path } : null);
  const isTaken = (path: string) => taken.some((item) => samePath(item, barePath(path)));
  const blocked = !target || !onThisPc(target.path) || isTaken(target.path);
  const noPcFiles = Boolean(places.data && !pcHome && !spots.length);
  const reason = listing.isError ? listing.error.message : places.isError && folder === null ? places.error.message : null;
  const error = reason ? pc ? `${pc.name}의 폴더를 읽지 못했습니다. ${reason}` : reason : noPcFiles ? `${pc?.name ?? "이 PC"}의 파일 공유가 꺼져 있어 폴더를 고를 수 없습니다.` : null;

  function select(path: string | undefined) {
    if (!path) return;
    setPicked(path);
    document.getElementById(rowId(path))?.scrollIntoView({ block: "nearest" });
  }
  /** 위·아래·Home·End로 고르고, Enter·→로 들어가고, ←·Backspace로 위 폴더에 간다. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = folders.findIndex((entry) => entry.path === picked);
    const key = event.key;
    if (key === "ArrowDown") select(folders[Math.min(index + 1, folders.length - 1)]?.path);
    else if (key === "ArrowUp") select(folders[index < 0 ? folders.length - 1 : Math.max(index - 1, 0)]?.path);
    else if (key === "Home") select(folders[0]?.path);
    else if (key === "End") select(folders.at(-1)?.path);
    else if ((key === "Enter" || key === "ArrowRight") && selected) go(selected.path);
    else if ((key === "ArrowLeft" || key === "Backspace") && listing.data?.parent) go(listing.data.parent);
    else return;
    event.preventDefault();
  }
  /** 찾는 칸에서 Enter: 경로를 붙여 넣었으면 그리로 가고, 하나만 남았으면 그 폴더로 들어간다. */
  function onFind(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && folders.length) { event.preventDefault(); listRef.current?.focus(); select(folders[0]!.path); return; }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (typedPath) go(away ? peerRef(away, filter.trim()) : filter.trim());
    else if (folders.length === 1) go(folders[0]!.path);
  }

  return <>
    <div className="planner-picker-head folder-picker-head">
      <Dialog.Title className="folder-picker-title">{title}</Dialog.Title>
      <span className="planner-dialog-spacer" />
      <Dialog.Close asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="폴더 고르기 닫기"><X aria-hidden="true" /></Button></Dialog.Close>
    </div>
    <div className="folder-picker-body">
      <nav className="folder-picker-side" aria-label="위치">
        {spots.map((group) => <div key={group.id} role="group" aria-label={group.label}>
          <h3 aria-hidden="true">{group.label}</h3>
          {group.items.map(({ path, label, Icon, tone }) => <button key={path} type="button" data-tooltip={barePath(path)} aria-current={folder !== null && samePath(folder, path) ? "true" : undefined} onClick={() => go(path)}>
            <Icon aria-hidden="true" data-tone={tone} /><span>{label}</span></button>)}
        </div>)}
      </nav>
      <div className="folder-picker-main">
        <div className="folder-picker-bar">
          <button type="button" className="chat-icon-button" aria-label="위 폴더로" data-tooltip="위 폴더로" disabled={!listing.data?.parent} onClick={() => { if (listing.data?.parent) go(listing.data.parent); }}><ArrowUp aria-hidden="true" /></button>
          <nav ref={crumbsRef} className="folder-picker-crumbs" aria-label="지금 폴더">
            {(listing.data?.crumbs ?? []).map((crumb, index, all) => <span key={crumb.path}>
              {index > 0 && <ChevronRight aria-hidden="true" />}
              <button type="button" aria-current={index === all.length - 1 ? "location" : undefined} onClick={() => go(crumb.path)}>{crumb.name}</button>
            </span>)}
          </nav>
          <label className="folder-picker-find"><Search aria-hidden="true" />
            <input type="search" value={filter} placeholder="폴더 찾기" aria-label="폴더 찾기" spellCheck={false} autoComplete="off" onChange={(event) => setFilter(event.target.value)} onKeyDown={onFind} /></label>
        </div>
        <div ref={listRef} className="folder-picker-list" role="listbox" aria-label="폴더" tabIndex={0} aria-activedescendant={selected ? rowId(selected.path) : undefined} onKeyDown={onKeyDown}
          onClick={(event) => { if (event.target === event.currentTarget) setPicked(null); }}>
          {error ? <p className="folder-picker-empty" role="alert">{error}</p>
            : !listing.data ? <p className="folder-picker-empty">폴더를 읽는 중…</p>
            : folders.length === 0 && <p className="folder-picker-empty">{needle ? "찾는 폴더가 없습니다." : "안에 폴더가 없습니다. 이 폴더를 그대로 고를 수 있습니다."}</p>}
          {!error && folders.map((entry) => <div key={entry.path} id={rowId(entry.path)} className="folder-picker-row" role="option" aria-selected={entry.path === picked}
            onClick={() => setPicked(entry.path)} onDoubleClick={() => go(entry.path)}>
            <Folder aria-hidden="true" /><span data-tooltip={entry.name}>{entry.name}</span>
            {isTaken(entry.path) && <small><Check aria-hidden="true" />고름</small>}
            <button type="button" tabIndex={-1} aria-label={`${entry.name} 열기`} data-tooltip="열기" onClick={(event) => { event.stopPropagation(); go(entry.path); }}><ChevronRight aria-hidden="true" /></button>
          </div>)}
          {listing.data?.truncated && !error && <p className="folder-picker-empty">항목이 많아 앞부분만 보입니다.</p>}
        </div>
      </div>
    </div>
    <div className="planner-dialog-foot folder-picker-foot">
      <span className="folder-picker-target" aria-live="polite">{target && <><FolderOpen aria-hidden="true" /><code data-tooltip={barePath(target.path)}>{barePath(target.path)}</code></>}</span>
      <Dialog.Close asChild><Button type="button" variant="outline" size="sm">취소</Button></Dialog.Close>
      <Button type="button" size="sm" disabled={blocked} onClick={() => { if (target) onPick(barePath(target.path)); }}>{target && isTaken(target.path) ? "이미 고른 폴더" : "이 폴더 고르기"}</Button>
    </div>
  </>;
}

const rowId = (path: string) => `folder-pick-${encodeURIComponent(path)}`;
