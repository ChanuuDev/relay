import { useMemo, useRef, useState } from "react";
import { Check, FileText, Folder, Search } from "lucide-react";
import { Dialog } from "radix-ui";
import { labelOf, pathOf, targetFolder, useNotes, type Folder as NoteFolder, type Note } from "../../lib/notes";
import { blobUrl } from "../../lib/note-files";
import { drawingName, findDrawing, isDrawing } from "../../lib/sketch-drawing";
import { Button } from "../ui/button";

/** image·drawing은 이름과 폴더를 정해 저장하고, note는 첨부할 메모를, load는 불러올 도면을 고른다. */
export type SaveMode = "image" | "drawing" | "note" | "load";
const TEXT: Record<SaveMode, { title: string; find: string; list: string; run: string; busy: string; pick: string; none: string }> = {
  image: { title: "메모에 저장", find: "폴더 찾기", list: "메모 저장 경로", run: "저장", busy: "저장 중…", pick: "폴더를 다시 선택하세요", none: "" },
  drawing: { title: "도면으로 저장", find: "폴더 찾기", list: "도면 저장 경로", run: "저장", busy: "저장 중…", pick: "폴더를 다시 선택하세요", none: "" },
  note: { title: "메모에 첨부", find: "메모 찾기", list: "첨부할 메모", run: "첨부", busy: "첨부 중…", pick: "첨부할 메모를 선택하세요", none: "첨부할 메모가 없습니다." },
  load: { title: "도면 불러오기", find: "도면 찾기", list: "저장한 도면", run: "불러오기", busy: "불러오는 중…", pick: "불러올 도면을 선택하세요", none: "저장한 도면이 없습니다." },
};
/** 한 번에 보이는 메모·도면 수. 나머지는 찾기로 좁힌다. */
const MAX_ROWS = 200;
type Row = { id: string | null; path: string; note?: Note };

export function SketchSave({ mode, name, open, busy, error, onClose, onPick }: {
  mode: SaveMode; name: string; open: boolean; busy: boolean; error: string; onClose: () => void; onPick: (id: string | null, name: string) => void;
}) {
  const text = TEXT[mode];
  const folders = mode === "image" || mode === "drawing";
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  function resize(w: number, h: number) {
    const el = panel.current!;
    el.style.width = Math.max(0, w) + "px";
    el.style.height = Math.max(0, h) + "px";
  }
  const items = useNotes((s) => s.items);
  const status = useNotes((s) => s.status);
  const [chosenId, choose] = useState<string | null | undefined>(() => {
    const { selected } = useNotes.getState();
    if (!folders) return mode === "note" && selected ? selected : undefined;
    const here = targetFolder(items, selected);
    // 불러온 도면은 원래 있던 폴더에 다시 저장한다.
    const old = mode === "drawing" && !findDrawing(items, here, name) && findDrawing(items, undefined, name);
    return old ? old.parentId : here;
  });
  const [title, setTitle] = useState(name);
  const [search, setSearch] = useState("");
  const paths = useMemo((): Row[] => {
    if (!open) return [];
    const all = Object.values(items);
    if (folders) return [
      { id: null, path: "모든 메모" },
      ...all.filter((item): item is NoteFolder => item.kind === "folder")
        .map(({ id }) => ({ id, path: pathOf(items, id).map((f) => f.name).join(" › ") }))
        .sort((a, b) => a.path.localeCompare(b.path, "ko")),
    ];
    return all.filter((item): item is Note => item.kind === "note" && (mode === "load" ? isDrawing(item) : !item.file))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((note) => ({ id: note.id, note, path: [...pathOf(items, note.parentId).map((f) => f.name), mode === "load" ? drawingName(labelOf(note)) : labelOf(note)].join(" › ") }));
  }, [items, open, folders, mode]);
  const found = paths.filter(({ path }) => path.toLowerCase().includes(search.trim().toLowerCase()));
  const rows = folders ? found : found.slice(0, MAX_ROWS);
  const chosen = paths.find((row) => row.id === chosenId);
  const stem = title.trim().replace(/\.png$/i, "").trim();
  const ready = status === "ready" && !!chosen && (!folders || !!stem) && !busy;
  const replaces = mode === "drawing" && !!chosen && !!findDrawing(items, chosen.id, stem);
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="sketch-shade sketch-front" />
      <Dialog.Content ref={panel} className="sketch-save material-menu" aria-describedby={undefined} onKeyDown={(e) => e.stopPropagation()}>
        <Dialog.Title>{text.title}</Dialog.Title>
        {folders && <label className="sketch-field"><input aria-label={mode === "drawing" ? "도면 이름" : "파일 이름"} autoComplete="off" value={title} maxLength={196} disabled={busy}
          onFocus={(e) => e.target.select()} onChange={(e) => setTitle(e.target.value)} />{mode === "image" && ".png"}</label>}
        <label className="sketch-field"><Search size={16} /><input type="search" placeholder={text.find} aria-label={text.find} value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <div className="sketch-paths" role="group" aria-label={text.list}>
          {status !== "ready" ? <p>{status === "loading" ? "메모를 불러오는 중…" : "메모를 불러오지 못했습니다."}</p>
            : rows.length === 0 ? <p>{paths.length ? "찾는 항목이 없습니다." : text.none}</p> : rows.map(({ id, path, note }) =>
              <button key={id ?? ""} type="button" disabled={busy} aria-pressed={id === chosenId} onClick={() => choose(id)}>
                {!note ? <Folder size={16} /> : mode === "load" && note.file && note.file.format !== "text"
                  ? <img className="sketch-thumb" src={blobUrl(note.file)} alt="" loading="lazy" decoding="async" draggable={false} /> : <FileText size={16} />}
                <span>{path}</span>{id === chosenId && <Check size={16} />}
              </button>)}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer><span data-tooltip={chosen?.path}>{chosen?.path ?? text.pick}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>취소</Button>
          <Button type="button" size="sm" disabled={!ready} onClick={() => { if (chosen) onPick(chosen.id, stem); }}>{busy ? text.busy : replaces ? "덮어쓰기" : text.run}</Button>
        </footer>
        <button type="button" className="sketch-grip" aria-label="저장 창 크기 조절" data-tooltip="드래그하거나 방향키로 크기 조절"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, w: panel.current!.offsetWidth, h: panel.current!.offsetHeight };
          }}
          onPointerMove={(e) => {
            const from = drag.current;
            // 가운데 정렬한 창은 양쪽으로 커지므로 손잡이가 이동한 폭의 두 배로 늘린다.
            if (from && e.currentTarget.hasPointerCapture(e.pointerId)) resize(from.w + (e.clientX - from.x) * 2, from.h + (e.clientY - from.y) * 2);
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={(e) => {
            if (!e.key.startsWith("Arrow")) return;
            e.preventDefault();
            const el = panel.current!;
            resize(el.offsetWidth + (e.key === "ArrowRight" ? 24 : e.key === "ArrowLeft" ? -24 : 0),
              el.offsetHeight + (e.key === "ArrowDown" ? 24 : e.key === "ArrowUp" ? -24 : 0));
          }} />
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
