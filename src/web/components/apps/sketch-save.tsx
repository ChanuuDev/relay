import { useMemo, useRef, useState } from "react";
import { Check, Folder, Search } from "lucide-react";
import { Dialog } from "radix-ui";
import { pathOf, targetFolder, useNotes, type Folder as NoteFolder } from "../../lib/notes";
import { Button } from "../ui/button";

export function SketchSave({ name, open, busy, error, onClose, onSave }: {
  name: string; open: boolean; busy: boolean; error: string; onClose: () => void; onSave: (folder: string | null, name: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  function resize(w: number, h: number) {
    const el = panel.current!;
    el.style.width = Math.max(0, w) + "px";
    el.style.height = Math.max(0, h) + "px";
  }
  const items = useNotes((s) => s.items);
  const status = useNotes((s) => s.status);
  const [folder, setFolder] = useState(() => targetFolder(items, useNotes.getState().selected));
  const [title, setTitle] = useState(name);
  const [search, setSearch] = useState("");
  const paths = useMemo(() => !open ? [] : [
    { id: null, path: "모든 메모" },
    ...Object.values(items).filter((item): item is NoteFolder => item.kind === "folder")
      .map(({ id }) => ({ id, path: pathOf(items, id).map((f) => f.name).join(" › ") }))
      .sort((a, b) => a.path.localeCompare(b.path, "ko")),
  ], [items, open]);
  const rows = paths.filter(({ path }) => path.toLowerCase().includes(search.trim().toLowerCase()));
  const chosen = paths.find((row) => row.id === folder);
  const stem = title.trim().replace(/\.png$/i, "").trim();
  const ready = status === "ready" && !!chosen && !!stem && !busy;
  return <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="sketch-shade sketch-front" />
      <Dialog.Content ref={panel} className="sketch-save material-menu" aria-describedby={undefined} onKeyDown={(e) => e.stopPropagation()}>
        <Dialog.Title>메모에 저장</Dialog.Title>
        <label className="sketch-field"><input aria-label="파일 이름" autoComplete="off" value={title} maxLength={196} disabled={busy}
          onFocus={(e) => e.target.select()} onChange={(e) => setTitle(e.target.value)} />.png</label>
        <label className="sketch-field"><Search size={16} /><input type="search" placeholder="폴더 찾기" aria-label="폴더 찾기" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <div className="sketch-paths" role="group" aria-label="메모 저장 경로">
          {status !== "ready" ? <p>{status === "loading" ? "메모를 불러오는 중…" : "메모를 불러오지 못했습니다."}</p>
            : rows.length === 0 ? <p>일치하는 폴더가 없습니다.</p> : rows.map(({ id, path }) =>
              <button key={id ?? ""} type="button" disabled={busy} aria-pressed={id === folder} onClick={() => setFolder(id)}>
                <Folder size={16} /><span>{path}</span>{id === folder && <Check size={16} />}
              </button>)}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer><span data-tooltip={chosen?.path}>{chosen?.path ?? "폴더를 다시 선택하세요"}</span>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>취소</Button>
          <Button type="button" size="sm" disabled={!ready} onClick={() => onSave(folder, stem)}>{busy ? "저장 중…" : "저장"}</Button>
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
